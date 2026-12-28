/**
 * C12：脱敏诊断包导出的 IPC 接线（字面量 channel `acfConsole:diagnosticsExportBundle`）。
 *
 * 调用点（由 lead 在 acf-console/ipc.ts 的 registerAcfConsoleIpcHandlers 末尾加一行）：
 *   registerDiagnosticsBundleIpcHandlers(acfIpc);
 * 复用 acfConsole 那套已包好 sender URL 闸的 GuardedIpcMain（策略与主窗口同源），
 * 不新增裸 ipcMain 注册面。
 *
 * 入参：无（或空对象）——不接收渲染层任何路径/内容，避免成为写入任意文件的面。
 * 出参：`{ok:true,data:{saved:boolean,fileName?,bytes?}} | {ok:false,error}`。
 *      · 取消 → `{ok:true,data:{saved:false}}`（不落盘）
 *      · 成功 → `fileName` 只有 basename，**绝不回传绝对路径**
 *      · 失败 → `error` 走既有 IPC 错误脱敏（绝对路径 → [path]，≤300 字）
 *
 * 采集纪律：只读本地状态（配置/进程状态/文件系统/日志尾），**不做任何网络请求**。
 * 依赖探针的 health 行（adminApi / localHealthLive / adminRegistration）如实为
 * unknown（unknown = 未取到，不代表失败）；`health.json` 里 `networkProbes:"skipped"`
 * 写明这条口径。
 */
import { app, dialog } from 'electron';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { GuardedIpcMain } from './ipc-sender-guard';
import {
  DIAGNOSTICS_LOG_MAX_LINES,
  exportDiagnosticsBundle,
  type DiagnosticsBundleHealthCollection,
  type DiagnosticsRuntimeSummary,
  type ExportDiagnosticsBundleDeps,
} from './diagnostics-bundle';
import { collectDiagnosticKnownSecrets, formatBytesHuman } from './export-flows';
import type { DiagnosticWorkDirInfo } from './export-flows';
import {
  buildHealthPanel,
  type HealthPanelPythonEnv,
  type HealthPanelReport,
} from './health-panel';
import { createUvPathProbe, probeWorkDirWritable } from './diag-probes';
import { classifyUvResolution } from './uv-paths';
import { resolveBundledUvPath, resolveInterpretersDir } from './executor-process';
import { normalizeHeartbeatPort } from './heartbeat';
import { scanLogTail } from './log-tail-scan';
import { decryptToken } from './token-crypto';
import { sanitizeIpcError } from './ipc-error-sanitize';
import { resolveUiLanguage } from './ui-language';
import { configStore, executorProcess } from './index';
import type { AppConfig } from './config-store';
import log from './logger';

/** 字面量 channel（invoke；无入参）。 */
export const DIAGNOSTICS_BUNDLE_CHANNEL = 'acfConsole:diagnosticsExportBundle' as const;

/** 与既有 ipc-handlers 的 uv PATH 探测同一实现（带 60s TTL 缓存）。 */
const uvPathProbe = createUvPathProbe();

function existsFile(filePath: string): boolean {
  try {
    return fs.existsSync(filePath) && fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

/**
 * python-env 的面板子集：与 ipc-handlers 的 `config:python-env-status` 同源判据
 * （classifyUvResolution + 池目录 readdir），只是不把 interpretersDir 等绝对路径
 * 带进面板行——`buildHealthPanel` 对 uvPath 也只会取末两段。
 */
async function collectDiagnosticsPythonEnv(cfg: AppConfig): Promise<HealthPanelPythonEnv> {
  const bundled = resolveBundledUvPath();
  const configured = (cfg.uvPath || '').trim();
  const interpretersDir = resolveInterpretersDir(cfg);
  const configuredUsable = configured ? existsFile(configured) : false;
  const systemEnvUvBin = (process.env.UV_BIN || '').trim();
  const systemEnvUvBinUsable = systemEnvUvBin ? existsFile(systemEnvUvBin) : false;
  const needsPathProbe = !configured && !bundled && !systemEnvUvBin;
  const uvOnPath = needsPathProbe ? await uvPathProbe.available() : false;
  const uv = classifyUvResolution({
    configured,
    bundled,
    systemEnvUvBin,
    configuredUsable,
    systemEnvUvBinUsable,
    pathProbe: needsPathProbe ? () => uvOnPath : undefined,
  });

  let poolEntries: string[] = [];
  let poolReadable = true;
  try {
    poolEntries = fs.existsSync(interpretersDir)
      ? fs.readdirSync(interpretersDir).filter((name) => name.startsWith('cpython-'))
      : [];
  } catch {
    poolReadable = false;
  }

  return {
    uvPath: uv.uvPath,
    uvSource: uv.uvSource,
    uvFromSystemEnv: uv.uvFromSystemEnv,
    uvConfiguredButMissing: uv.uvConfiguredButMissing,
    uvStaticallyConfirmed: uv.uvStaticallyConfirmed,
    poolEntries,
    poolReadable,
  };
}

/** 工作目录可写性 + 空间（只读探针；不写任何文件）。 */
async function probeDiagnosticsWorkDir(dir: string): Promise<DiagnosticWorkDirInfo> {
  const out: DiagnosticWorkDirInfo = { path: dir };
  try {
    out.exists = fs.existsSync(dir);
  } catch {
    out.exists = false;
  }
  if (out.exists) {
    const probe = await probeWorkDirWritable(dir);
    out.writable = probe.writable;
    if (probe.probeError) out.probeError = probe.probeError;
  } else {
    out.writable = false;
  }
  try {
    const stats = await fs.promises.statfs(dir);
    const freeBytes = Number(stats.bavail) * Number(stats.bsize);
    const totalBytes = Number(stats.blocks) * Number(stats.bsize);
    if (Number.isFinite(freeBytes) && freeBytes >= 0) out.freeBytes = freeBytes;
    if (Number.isFinite(totalBytes) && totalBytes > 0) out.totalBytes = totalBytes;
  } catch {
    /* 磁盘信息不可得时降级（freeBytes/freeHuman 为 null） */
  }
  return out;
}

/** 面板的 health 行/摘要：与渲染层 `buildHealthPanel` 同一纯函数，不另造判定。 */
async function collectDiagnosticsHealth(): Promise<DiagnosticsBundleHealthCollection> {
  const cfg = configStore.getAll();
  const port = normalizeHeartbeatPort(cfg.executorPort);
  const runtime: DiagnosticsRuntimeSummary = {
    appVersion: app.getVersion(),
    electronVersion: process.versions.electron ?? '',
    nodeVersion: process.versions.node ?? '',
    platform: process.platform,
    arch: process.arch,
  };

  const workDirPath = (cfg.workDir || '').trim();
  const workDir = workDirPath ? await probeDiagnosticsWorkDir(workDirPath) : {};

  let pythonEnv: HealthPanelPythonEnv | null = null;
  try {
    pythonEnv = await collectDiagnosticsPythonEnv(cfg);
  } catch {
    pythonEnv = null; // 诊断不能因为一个可选项失败而失败
  }

  const report: HealthPanelReport = {
    sections: {
      runtime,
      health: {
        executorStatus: executorProcess.getStatus(),
        executorRunning: executorProcess.isRunning(),
        // 硬约束：导出链路不发任何网络请求 ⇒ 依赖探针的字段如实为 null（→ unknown 行）。
        localHealthLive: null,
        adminRegistration: null,
        heartbeatStatus: null,
        executorPort: Number.isFinite(port) ? port : null,
      },
      workDir: {
        path: workDir.path ?? null,
        exists: workDir.exists ?? null,
        writable: workDir.writable ?? null,
        probeError: workDir.probeError ?? null,
        freeBytes: workDir.freeBytes ?? null,
        totalBytes: workDir.totalBytes ?? null,
        freeHuman: formatBytesHuman(workDir.freeBytes),
      },
    },
  };

  return { panel: buildHealthPanel(report, pythonEnv, null), runtime };
}

/** 当天桌面端主日志的尾部（与 logs:getToday / 既有诊断报告同一文件，只是 500 行）。 */
function collectDiagnosticsLogs(now: Date): string[] {
  try {
    const logDir = path.join(app.getPath('userData'), 'logs');
    const fileName = `executor-${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}.log`;
    const filePath = path.join(logDir, fileName);
    if (!fs.existsSync(filePath)) return [];
    const scan = scanLogTail(filePath, DIAGNOSTICS_LOG_MAX_LINES);
    return scan ? scan.lines : [];
  } catch {
    return []; // 日志读不到不影响导出（诊断不能因为一个可选项失败而失败）
  }
}

function diagnosticsDialogTitle(): string {
  try {
    const locale = resolveUiLanguage(() => app.getLocale(), configStore.get('uiLanguage'));
    return locale === 'en' ? 'Export diagnostic bundle' : '导出诊断包';
  } catch {
    return '导出诊断包';
  }
}

function createDiagnosticsBundleExportDeps(): ExportDiagnosticsBundleDeps {
  const now = new Date();
  return {
    now: () => now,
    collectHealth: () => collectDiagnosticsHealth(),
    collectLogs: () => collectDiagnosticsLogs(now),
    // 诊断不能因为一个可选项失败而失败：读配置异常 → 空对象（projectConfigForRead 仍会
    // 产出安全投影）；knownSecrets 异常 → 空集合（逐值脱敏的其它层仍然生效）。
    collectConfig: () => {
      try {
        return configStore.getAll();
      } catch {
        return {};
      }
    },
    // 与既有诊断报告同一层：解密后的真实凭据做子串级抹除（buildDiagnosticsBundle 内）。
    collectKnownSecrets: () => {
      try {
        return collectDiagnosticKnownSecrets(configStore.getAll(), decryptToken);
      } catch {
        return [];
      }
    },
    showSaveDialog: (options) => dialog.showSaveDialog(options),
    downloadsDir: app.getPath('downloads'),
    dialogTitle: diagnosticsDialogTitle(),
    log: (message) => log.info(message),
  };
}

/**
 * 注册诊断包导出 channel。调用点：acf-console/ipc.ts 的
 * registerAcfConsoleIpcHandlers() 末尾，把已包 sender 闸的 acfIpc 传进来。
 */
export function registerDiagnosticsBundleIpcHandlers(acfIpc: GuardedIpcMain): void {
  acfIpc.handle(DIAGNOSTICS_BUNDLE_CHANNEL, async () => {
    try {
      const data = await exportDiagnosticsBundle(createDiagnosticsBundleExportDeps());
      return { ok: true as const, data };
    } catch (err: unknown) {
      const safe = sanitizeIpcError(err, '导出诊断包失败');
      log.warn(`diagnostics bundle export failed: ${safe}`);
      return { ok: false as const, error: safe };
    }
  });
}
