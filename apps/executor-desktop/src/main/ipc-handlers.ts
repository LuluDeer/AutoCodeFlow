// F-37（DEEP_REVIEW 0ef3bbe）：fs/path/os/net/https 等模块统一在模块顶层 import，
// 不再在各 handler 函数体内 require（main 进程无打包懒加载收益，纯历史遗留噪音）。
// SEC-IPC-SENDER（R86-A1 轴 1）：electron 的 ipcMain 必须以**别名**导入，本文件里
// 的 `ipcMain` 由下方 createGuardedIpcMain 产出（所有 handle/on 一律过 sender 闸）。
// 直接按原名导入会让 43 个 handler 全部绕过闸——ipc-sender-guard.selftest.ts 有源码钉子。
import { app, dialog, ipcMain as electronIpcMain, shell, BrowserWindow, clipboard } from 'electron';
import * as http from 'http';
import * as https from 'https';
import * as path from 'path';
import * as fs from 'fs';
import * as os from 'os';
// R396 DL-08/09/22：历史游标分页、损坏 meta 错误行与清空副作用统一在纯 Node
// helper 中实现（本文件非注释已满，handler 只做 workDir 取值与二次确认）。
import { clearHistoryArtifacts, emptyHistoryPage, readHistoryPage, type HistoryPageOptions } from './history-paging';
// 用户报障（执行器应用显示不对）：应用清单必须按执行器**真实**的
// apps/<appId>/releases/<version>-<deploymentId>/ 布局解析，而不是把
// appRoot 的直接子目录（releases/tmp/current）当成部署。见该模块头注。
// P2-2：apps:log:read 的文件名白名单谓词（与 resolveAppLogPath 的产物同源）。
import { isAllowedAppLogBasename, listDeployedApps } from './app-inventory';
// 用户报障（列表里全是 UUID）：旧部署没有 app.json，本机唯一的名字线索是
// 执行器自己日志里的 `Current release for <appName> now points to <key>`。
import { collectReleaseAppNames, applyRecoveredAppNames } from './app-name-recovery';
// 用户报障（无法撤销部署）：卸载必须走 executor 路由以先停 daemon——见该模块头注。
import {
  uninstallApp,
  resolveReleaseDir,
  canDeleteRelease,
  resolveDeploymentIdForRelease,
  readCurrentReleaseKey,
  deleteReleaseDir,
  resolveOpenableAppDirectory,
  resolveOpenableReleaseDirectory,
} from './app-uninstall';
// 轮 #7（桌面轴）：uv PATH 探测与「工作目录可写性」判定的真实现抽到
// diag-probes.ts——零 electron 依赖，selftest 才能直接驱动真行为；本文件只做接线。
import { createUvPathProbe, probeWorkDirWritable } from './diag-probes';
import { configStore, executorProcess, fileWatchTriggerManager, getAgentHostStatus, getSafeDialogParentWindow, heartbeat, notifier, quitGuard, syncAgentHostWithConfig, syncNotifierWithConfig, trayManager, windowManager } from './index';
import { normalizeNotifierFocusMode } from './notifier';
import { registerBackupVaultIpcHandlers } from './backup-vault-ipc';
import { registerFileWatchTriggerIpcHandlers } from './local-triggers/file-watch-triggers-ipc';
import { runLocalWorkstationDoctor } from './local-doctor';
import { localAgentService } from './local-agent/service';
import { activeEmployeeStreamCount } from './acf-console/employee-stream';
import type { AppConfig } from './config-store';
import { registerLocalAgentIpcHandlers } from './local-agent/ipc';
// A-BRIDGE：连接中台高级操作 12 通道注册在独立文件（size-caps 只减不增）。
import { registerAcfConsoleIpcHandlers } from './acf-console/ipc';
import { registerPersonalNodeIpcHandlers } from './personal-node/ipc';
import { EXECUTOR_RESTART_REQUIRED_FIELDS } from './config-restart';
import { decryptToken } from './token-crypto';
import { setAutoLaunchEnabled, getAutoLaunchEnabled } from './autolaunch';
import {
  checkForUpdatesUserInitiated,
  cancelDownload,
  downloadUpdate,
  readDarwinSignature,
  quitAndInstall,
  resolveUpdaterCheckSupport,
} from './updater';
import {
  checkPathWithinDomains,
  hasAllowedLogExtension,
  isValidExecutionId,
} from './path-domain';
// P3：主进程侧 IPC 入参的最后一道类型/长度闸（preload 归一不保护非正常桥路径）。
import { validateBooleanArg, validateClipboardText } from './ipc-input-guards';
import { sanitizeLogPath } from './ipc-error-sanitize';
// P3：日志日期分片的 realpath containment（todayDir 可能是符号链接）。
import { resolveTaskLogDir } from './path-safety';
// F-22（UIUX 审计 2026-10-25）：log:read / apps:log:read 首读的尾窗扫描——
// 纯 Node 模块（log-tail.selftest 直接驱动真实现），与游标口径的对齐论证
// 见该模块头注。
import { scanLogTail, splitConsumableBytes, readTailBytes, recordStableTailCandidate, commitStableTail } from './log-tail-scan';
import { logReadFailureResult } from './log-read-classify';
// executor-runtime 审计 2026-12-01 发现 8：增量单次读上限与首读窗口同源，常量
// 由 log-tail-scan.ts 导出（不在这里复制数字）。刻意另起一行 import 而不是
// 合并进上一行：log-tail.selftest.ts 的 SYNC GUARD 逐字钉住上一行的形态，
// 合并会让守卫在行为毫无变化的情况下变红。
import { LOG_INCREMENTAL_MAX_BYTES } from './log-tail-scan';
// python_task_multiversion：设置页的「Python 运行环境」诊断面需要与
// executor-process 完全同源地解析 uv / 解释器池路径（否则诊断结果会与实际
// 下发给子进程的值不一致，比没有诊断更误导）。这里刻意复用 executor-process
// 已注入 Electron 上下文的包装函数，而不是直接调 uv-paths 的纯函数。
import { resolveBundledUvPath, resolveInterpretersDir } from './executor-process';
import { classifyUvResolution } from './uv-paths';
import { listLocalIPv4s } from './network-util';
import { sanitizeConfigInput } from './config-sanitize';
import { evaluateConfigWritePolicy } from './config-write-policy';
import { testAdminApiConnection } from './connection-probe';
import { parseThemeMode, registerThemeHandlers } from './theme-bridge';
import { setQuickAskResolvedTheme } from './quick-ask-window';
import { setWorkbenchResolvedTheme } from './workbench-window';
// P3-5：config:save 的 workDir 落盘前校验（纯决策层，注入 fs 可自检）。
import { validateWorkDirForSave } from './config-recovery';
// 拓展包「配置导入/导出 + 执行日志导出」：纯函数层（文件名/导入解析/掩码
// 契约/大小阈值）抽离自 ipc-handlers——本文件顶层 import electron，裸 node
// 加载即崩，行为回归闸由 export-flows.selftest.ts 直接驱动该模块。
import {
  CONFIG_IMPORT_MAX_BYTES,
  EXPORT_TEXT_MAX_BYTES,
  LOG_EXPORT_MAX_BYTES,
  buildConfigExportPayload,
  buildDiagnosticReport,
  collectDiagnosticKnownSecrets,
  configExportFileName,
  diagnosticReportFileName,
  execLogExportFileName,
  exportTextTooLarge,
  logExportTooLarge,
  parseImportedConfig,
  sanitizeExportFilename,
} from './export-flows';
import type { DiagnosticInputs, DiagnosticWorkDirInfo } from './export-flows';
// PLAN-EXECUTOR-DESKTOP-UX 5.1：健康面板只投影诊断报告的三段（纯函数，
// 零 electron 依赖，行为由 health-panel.selftest.ts 驱动）。
import { projectHealthInputs } from './health-panel';
// B-9/B-11：向导完成面的启动结果反馈——健康等待与注册预检（纯 Node 原语）。
import { fetchAdminRegistration, probeHealthLive, waitForExecutorHealthy } from './port-probe';
// UX-DSK-PORT：向导预检用的端口归一化（与 HeartbeatMonitor 同一实现）。
import { normalizeHeartbeatPort } from './heartbeat';
// B-13：releases 保留期自动清扫（纯 Node 模块，决策在 release-retention.ts）。
import { sweepAppReleases } from './release-retention';
import log, { applyLogLevel } from './logger';
// SEC-IPC-SENDER（R86-A1 轴 1）：渲染层 → 主进程 IPC 的 sender 白名单闸。
import { createGuardedIpcMain } from './ipc-sender-guard';
import { createExecutorHealthRuntimeDeps, registerExecutorHealthIpcHandlers } from './executor-health-ipc';
import { createCredentialVaultRuntimeDeps, registerCredentialVaultIpc } from './credential-vault/ipc';
// R89：连接探测实现已外提 connection-probe.ts（含目标白名单与不回显
// err.message 的防 oracle 逻辑，size-caps 只减不增）。
// R105：破坏性通道的主进程二次确认（渲染层的 ConfirmBar 拦不住注入脚本）。
// F-27：确认文案双语——zh/en 同源存放在 destructive-actions 的 policy 上。
import { CONFIRM_CANCELED, confirmDestructive } from './destructive-actions';
import type { DestructiveChannel, DestructivePolicy } from './destructive-actions';
// F-27（UIUX 审计 2026-10-25）：主进程原生对话框（R105 确认 / 重启征询 /
// 导出导入标题）文案随界面语言走——判定与托盘/渲染层同一来源（ui-language.ts），
// 文案表在 ui-texts.ts（zh/en 键位对齐由 ui-texts.selftest 钉住）。
import { resolveUiLanguage } from './ui-language';
import type { UiLocale } from './ui-language';
import { uiText } from './ui-texts';
// SEC-IPC-TYPE（R86-A1 轴 1）：config:check-port 的参数闸 + 探测实现（纯 Node）。
import { checkPortAvailable } from './port-check';
// B-BRIDGE retryable 贯通（Round 9 · task-38）：启停编排抽到 local-app-control.ts
// ——该文件顶在 size-caps 基线上限，且本模块 import electron 无法裸 node 驱动。
// 字段契约（503 停机拒绝才带 `retryable: true`）在该模块头注，行为由
// local-app-control.selftest.ts 用真分支驱动。
import { controlDeployedApp as controlApp } from './local-app-control';
import type { AppControlResult } from './local-app-control';
// sender 白名单的 file: 锚点必须与 loadFile 的入口页同源（window-manager 唯一真值源）。
import { resolveRendererIndex } from './window-manager';
// DL-21：配置落盘后刷新独立工作台的导航白名单（不重建窗口），广播走既有通道。
import { refreshWorkbenchConfig } from './workbench-window';
/**
 * SEC-IPC-SENDER（R86-A1 轴 1）：**本文件唯一的 ipcMain 注册入口**。
 *
 * 43 个 handler 的历史签名一律是 `(_event, ...args)`——事件对象被显式丢弃，
 * 于是主进程对"谁在调我"零判断：任何跑在本应用 webContents 里的执行上下文
 * （渲染层注入点、被 devtools 附加的会话、将来新增的窗口/子 frame）都能直接
 * 驱动 `executor:stop` / `apps:uninstall` / `updater:install` / `config:save`
 * 这类带主进程能力（shell / spawn / 文件读写 / 退出安装）的通道。
 *
 * 这里把 electron 的 ipcMain 换成本地 `ipcMain`（别名导入见文件头）：
 * 所有 handle/on 注册都先过 ipc-sender-guard 的 sender 闸——
 *  · 生产（packaged）：只接受 `<renderer 目录>/index.html` 这族的 file: 页；
 *  · 开发：只接受与 `VITE_DEV_SERVER_URL` **同源**（origin 全等）的页；
 *  · 且必须来自**主 frame**（iframe / 已销毁 frame 一律拒绝）；
 *  · 不可信来源：handle 抛错（invoke 侧 rejected），on 静默丢弃 + 落 warn。
 *
 * 为什么不逐个 handler 加参数：43 处各写一遍必然漂移（本仓库已有"加了参数但
 * 大部分调用点没跟上"的 F-3 教训）；收敛成单一注册入口后，**没有"忘了校验"
 * 的可能**——想绕过必须显式再 import 一个 electron 的 ipcMain，TS 会因重复
 * 声明直接报错，selftest 的源码锚点也会变红。
 */
/**
 * R105：原生模态确认的适配器。modal 到发起窗口，渲染层无法自证「用户已同意」。
 * 窗口取不到时仍弹（无父窗口），但绝不静默放行。
 *
 * F-27（UIUX 审计 2026-10-25）：按钮/标题/正文随界面语言走——动作名与后果
 * 说明的 en 文案同源存放在 destructive-actions 的 policy（labelEn/detailEn，
 * 本表即 R105 文案唯一事实源），按钮与问句模板在 ui-texts 表。
 */
async function confirmViaNativeDialog(
  policy: DestructivePolicy & { channel: DestructiveChannel },
): Promise<boolean> {
  const locale = currentUiLocale();
  const action = locale === 'en' ? policy.labelEn : policy.label;
  const detail = locale === 'en' ? policy.detailEn : policy.detail;
  const win = getSafeDialogParentWindow();
  const options = {
    type: 'warning' as const,
    buttons: [uiText(locale, 'dialog.confirm.cancel'), uiText(locale, 'dialog.confirm.continue')],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
    title: action,
    message: uiText(locale, 'dialog.confirm.message', { action }),
    detail,
  };
  const result = win
    ? await dialog.showMessageBox(win, options)
    : await dialog.showMessageBox(options);
  return result.response === 1;
}

/**
 * F-27：主进程原生对话框的界面语言判定——与托盘（tray-texts）/渲染层
 * （renderer i18n）共用 ui-language.ts 的同一份规则：显式设置 'zh'/'en'
 * 优先、'auto'/未设置跟随 app.getLocale()、非法值默认英文。每次弹框实时
 * 判定（与托盘 rebuildMenu 同口径），保存语言设置后无需重启应用。
 */
function currentUiLocale(): UiLocale {
  return resolveUiLanguage(() => app.getLocale(), configStore.get('uiLanguage'));
}

const ipcMain = createGuardedIpcMain(electronIpcMain, {
  // 每次调用重新取策略：dev/packaged 切换、窗口重建后仍然正确。
  policy: () => ({
    // 仅接受 Vite dev server 同源页面；生产为 null。
    devServerUrl: process.env.VITE_DEV_SERVER_URL ?? null,
    // 与 window-manager.loadFile 的入口页**同源**（单一真值源，避免两处漂移）。
    rendererIndexPath: resolveRendererIndex(),
  }),
  log,
});

/**
 * R13: the only directories renderer-supplied log paths may live under.
 * Roots mirror where files are actually written:
 *  - workDir/logs  — executor-node task logs (file-logger.ts)
 *  - workDir/apps  — deployed app logs (routes/deploy.ts → <deployDir>/app.log)
 *  - userData/logs — electron-log daily files executor-YYYY-MM-DD.log (logger.ts)
 */
function getAllowedLogDomains(): string[] {
  const domains: string[] = [];
  const workDir = configStore.get('workDir') as string | undefined;
  if (workDir) {
    domains.push(path.join(workDir, 'logs'), path.join(workDir, 'apps'));
  }
  domains.push(path.join(app.getPath('userData'), 'logs'));
  return domains;
}

/**
 * EXP-03（本轮体验审查）：**唯一的**心跳启动入口。
 *
 * 缺陷：F-3 给 `HeartbeatMonitor.start()` 加了第二个参数 `adminApiUrl`，用于
 * 「本地 /health/live + 中台 /api/health 直达探针」的 **AND** 逻辑——后者的
 * 存在意义正是"executor-node 子进程活着、但它与中台的链路断了"这种情形
 * （VPN 断裂等）。而全仓 5 处调用点里**只有 1 处**（index.ts 的托盘启动路径）
 * 传了这个参数，另外 4 处都写成 `heartbeat.start(configStore.get('executorPort'))`：
 *   · ipc-handlers 的配置保存后 reload
 *   · ipc-handlers 的向导保存并关闭
 *   · ipc-handlers 的 executor:start IPC
 *   · index.ts 的开机自启（autoStartExecutor）路径
 *
 * 后果：**用户实际最常走的路径恰好是漏传的那些**——开机自启、点「启动执行器」、
 * 改完配置保存。于是中台直达探针形同虚设，断连时托盘仍显示"在线"，用户对
 * 中台断连无感知（这正是 F-3 要修的问题，只在托盘路径上被修好了）。
 * 这类"加了参数但大部分调用点没跟上"的缺陷不会报错、不会让测试变红，
 * 只会让功能静默退化成它修复前的样子。
 *
 * 修法：收敛为单一入口，端口与 adminApiUrl 一律从**同一份已消毒落盘配置**读，
 * 从根上消除"某个调用点少传一个参数"的可能。
 */
export function startHeartbeat(): void {
  heartbeat.start(
    configStore.get('executorPort'),
    // 与 index.ts 托盘路径同源：adminApiUrl 可能为空（尚未配置中台），
    // HeartbeatMonitor 内部 normalizeAdminProbeUrl 会收敛为 null 并跳过该探针。
    configStore.get('adminApiUrl') || undefined,
  );
}

/**
 * 打开任务日志所在的**日期分片目录**（用户常要一次看当天所有执行）。
 * V4 审计 P2：自 history:open-log-folder handler 抽出的模块级实现——托盘
 * 「打开日志文件夹」与本 IPC 共用同一逻辑（托盘侧经 TrayManager 回调注入）。
 * 打开**今天**的分片；没有今天的就退回 logs 根（今天还没跑过任务）。
 */
export async function openTaskLogFolder(): Promise<{ ok: boolean; path?: string; error?: string }> {
  const workDir = configStore.get('workDir') as string | undefined;
  if (!workDir) return { ok: false, error: '未配置工作目录' };
  const logsBase = path.join(workDir, 'logs');
  const check = checkPathWithinDomains(logsBase, getAllowedLogDomains());
  if (!check.ok) return { ok: false, error: check.error };
  if (!fs.existsSync(logsBase)) {
    return { ok: false, error: '日志目录尚不存在（还没有执行过任务）' };
  }
  // P3：只校验 logsBase 不够——`logs/<日期>` 若被换成指向 `.app` 的符号链接，
  // shell.openPath 会直接启动应用包。resolveTaskLogDir 对 todayDir 做
  // lstat().isDirectory() + realpath containment，不满足则回落 logsBase。
  const target = resolveTaskLogDir(logsBase);
  const err = await shell.openPath(target);
  return { ok: !err, path: target, error: err || undefined };
}

/**
 * 判断两次**已落盘**配置之间是否存在"必须重启执行器才生效"的字段变化。
 *
 * 字段清单见 config-restart.ts（渲染层同源 import，避免"改语言也提示会重启"
 * 这类两套判据漂移）；本函数只额外处理 executorToken 的密文差异。
 *
 * 为什么需要：旧 config:save 只要执行器在跑就无条件 stop+start——改一个通知
 * 开关也会杀掉正在运行的任务。其余字段（notifyEnabled / logLevel / autoStart /
 * agent* 档位等）要么由桌面主进程热同步（syncNotifierWithConfig /
 * syncAgentHostWithConfig / applyLogLevel），要么根本不进子进程，保存后无需重启。
 *
 * executorToken 比较的是**解密后的明文**：safeStorage 每次加密产生不同密文，
 * 直接比较信封会把"重输同一个 token"误判成变化。
 */
export function restartRequiredFieldsChanged(before: AppConfig, after: AppConfig): boolean {
  for (const key of EXECUTOR_RESTART_REQUIRED_FIELDS) {
    if (key === 'executorToken') {
      if (decryptToken(before.executorToken) !== decryptToken(after.executorToken)) {
        return true;
      }
      continue;
    }
    if (before[key] !== after[key]) return true;
  }
  return false;
}

/**
 * 确需重启且执行器正在运行时，先征得用户同意——重启会中断正在运行的任务。
 * 取消只意味着"暂不重启"：配置本身已落盘成功，下次手动启动执行器 / 应用
 * 重启时自然生效。
 * F-27：按钮/标题/正文随界面语言走（文案在 ui-texts 表，zh 值与原硬编码逐字一致）。
 */
async function confirmExecutorRestart(): Promise<boolean> {
  const locale = currentUiLocale();
  const { response } = await dialog.showMessageBox({
    type: 'question',
    buttons: [uiText(locale, 'dialog.restart.accept'), uiText(locale, 'dialog.restart.defer')],
    defaultId: 0,
    cancelId: 1,
    noLink: true,
    message: uiText(locale, 'dialog.restart.message'),
    detail: uiText(locale, 'dialog.restart.detail'),
  });
  return response === 0;
}

/**
 * PERF-DSK-01：日志增量读取。
 *
 * 原实现每次轮询都 readFileSync 整个文件 + split('\n') 全量重建行数组，
 * 再 slice(fromLine) 丢掉已发过的前缀——渲染层在任务运行期每 1.5s 轮询一次，
 * 于是一个持续输出的大日志会呈平方级 I/O 增长（主进程同时承载 UI，直接卡界面）。
 *
 * 改为按字节偏移增量读：缓存「文件 → 已读字节数 + 已发总行数」，只读新增
 * 区间，未读完的半行留到下次（避免把被截断的一行当成完整行发出去）。
 * 缓存以 path 为键并做容量上限，防止长跑进程无限增长。
 *
 * executor-runtime 审计 2026-12-01 发现 8（P2-2）：本函数两个缺口——
 *  ① 首读/重建分支仍全量扫描（见下 scanLogTail 的按字节有界尾读）；
 *  ② 增量分支 `Buffer.allocUnsafe(size - offset)` 无上界（一次轮询间隔内
 *     app.log 暴涨几十 MB 就瞬时分配同等 buffer + 字符串副本），且
 *     `lastNl === -1`（尾部是尚未落盘的超长单行）时既不前进也不短路 ⇒ 每个
 *     轮询周期把同一段重新 alloc + 读 + 解码后丢弃。
 * 现在：单次读取上限 LOG_INCREMENTAL_MAX_BYTES（4MB），按「实际可读长度」
 * = min(待读, 上限) 分配；尾部无换行时记下「已探测位置」（peekedBytes），
 * 文件没长就直接返回（offset 不前进、一次读都不发生）；单行超过上限时改为
 * 单调推进 offset（进度不得停摆），并以 truncated 让查看器如实提示。
 */
interface LogCursor {
  /** 已消费到的字节偏移（永远停在一行结尾之后） */
  offset: number;
  /** 已产出的总行数（= 下次请求的 fromLine 基准） */
  totalLines: number;
  /**
   * 已探测（读过、但尚未形成完整行）的字节位置。仅用于「无新数据短路」：
   * `peekedBytes >= size` 且 `> offset` ⇒ 尾部是尚未落盘的超长单行，本轮不必
   * 再读一遍。offset 仍是唯一的消费水位，peekedBytes 不参与行号换算。
   */
  peekedBytes?: number;
  /** DL-11：已探测但未交付的稳定候选尾行（无换行），以及探测时的 size/mtime。 */
  peekedText?: string;
  peekedSize?: number;
  peekedMtimeMs?: number;
}
const logCursors = new Map<string, LogCursor>();
const LOG_CURSOR_LIMIT = 64;

/** P3-6：log:list-files 的返回条目总量上限（超出截断 + 日志，见 handler 内注）。 */
const LOG_LIST_MAX_ENTRIES = 500;

function readLogIncremental(
  filePath: string,
  fromLine: number,
): {
  lines: string[];
  totalLines: number;
  /** DL-13：totalLines 是否按平均行长推算（尾窗首读/重建时为 true）。 */
  totalLinesEstimated?: boolean;
  truncated?: boolean;
  /** 本次读取只覆盖了文件尾部：值为实际扫描起点（绝对字节偏移），UI 据此提示。 */
  truncatedFrom?: number;
  error?: string;
  /** DL-12：结构化失败原因（ENOENT→missing，EACCES/EPERM→permission）。 */
  reason?: 'missing' | 'permission';
  missing?: boolean;
} {
  try {
    const { size, mtimeMs } = fs.statSync(filePath);
    let cursor = logCursors.get(filePath);
    // F-22：本次调用是否新建/重建了游标（首读判据之一，见下方尾窗分支）。
    let freshCursor = false;

    // 文件被截断/轮转（大小回退），或调用方要求的起点落后于缓存 → 重建游标
    if (!cursor || size < cursor.offset) {
      cursor = { offset: 0, totalLines: 0 };
      logCursors.set(filePath, cursor);
      freshCursor = true;
    }

    // 调用方要求从头读（刷新按钮），或游标超前于请求 → 从头重建
    if (fromLine === 0 && cursor.totalLines !== 0) {
      cursor = { offset: 0, totalLines: 0 };
      logCursors.set(filePath, cursor);
      freshCursor = true;
    }

    // F-22（UIUX 审计 2026-10-25）：首读（fromLine=0 且游标新建，或游标从未
    // 交付过任何行）改为**尾窗扫描**——原实现 readFileSync 整个文件并把全部
    // 行送过桥，而渲染层只留最后 1500/2400 行：10MB+ 日志一次 IPC 全量传输 +
    // 主进程内存尖峰。同族问题在 logs:getToday 已由 readLastLines 尾窗修过
    // （NETOPT-2⑥），任务/应用日志两条查看器路径此前漏了同处置。尾窗行数
    // 上限与游标口径的对齐论证见 log-tail-scan.ts 头注；游标按扫描结果直接
    // 落到「最后完整行」，后续增量读从文件尾无缝续上。返回值带 truncated
    // 口径，查看器的「已载入/文件共」汇总据此如实降级。扫描失败（文件此刻
    // 消失等）→ 落回下方既有路径由 catch 兜底，行为不劣化。
    // 发现 8：scanLogTail 现在只扫文件末尾 LOG_TAIL_SCAN_MAX_BYTES（8MB），
    // 因此 truncated 还覆盖「按字节截断」这一形态，truncatedFrom 回报实际
    // 扫描起点（新增的可选字段，渲染层调用契约不变）。
    if (fromLine === 0 && (freshCursor || cursor.totalLines === 0)) {
      const scan = scanLogTail(filePath);
      if (scan) {
        cursor.offset = scan.consumedBytes;
        cursor.totalLines = scan.totalLines;
        // DL-11：尾窗扣下的未终结末行记为候选，下一轮稳定后交付（纯函数）。
        recordStableTailCandidate(cursor, readTailBytes(filePath, scan.consumedBytes, size), size, mtimeMs);
        return {
          lines: scan.lines,
          totalLines: scan.totalLines,
          totalLinesEstimated: scan.totalLinesEstimated ?? false,
          truncated: scan.truncated,
          ...(scan.truncated ? { truncatedFrom: scan.scannedFromBytes } : {}),
        };
      }
    }

    // 请求起点超前于缓存已知行数（如游标被 LRU 驱逐后 UI 又从旧行号续读）→
    // 无法用偏移定位。P3-1：旧实现退回 readFileSync 整文件 + 全量 split——
    // 大日志一次主进程内存尖峰，正是 F-22 在首读分支修掉的那类形态。改走
    // scanLogTail 尾窗重建：单遍顺序扫描、内存与文件大小无关（发现 8 起扫描
    // 字节数也有界），游标直接落到「最后完整行」，后续增量读无缝续上；返回行
    // 按 fromLine 对齐（全局行号 = totalLines - lines.length，与渲染层换算口径
    // 一致），更早的行受尾窗上限截断（truncated 如实上报——渲染层缓冲本就只留
    // 最后 1500/2400 行）。
    if (fromLine > cursor.totalLines) {
      const scan = scanLogTail(filePath);
      if (!scan) {
        // 文件此刻打不开等 I/O 异常（DL-12：scanLogTail 内部吞掉了错误码，
        // 此处按 stat 复判：ENOENT 才是 missing，权限/其他一律 permission）。
        let reasonErr: unknown = new Error('scan failed');
        try { fs.statSync(filePath); } catch (err) { reasonErr = err; }
        return logReadFailureResult(reasonErr);
      }
      cursor.offset = scan.consumedBytes;
      // 有界尾读的 totalLines 是按平均行长推算的估算值，重建后可能与旧水位
      // 略有出入：对同一游标只允许单调前进——回退会被渲染层 classifyLogRead
      // 判成「日志轮转」而清空已有缓冲（真轮转走上面 size < offset 的重建）。
      const total = Math.max(cursor.totalLines, scan.totalLines);
      cursor.totalLines = total;
      cursor.peekedBytes = scan.consumedBytes;
      const skip = Math.max(0, fromLine - (scan.totalLines - scan.lines.length));
      return {
        lines: scan.lines.slice(skip),
        totalLines: total,
        totalLinesEstimated: scan.totalLinesEstimated ?? false,
        truncated: scan.truncated,
        ...(scan.truncated ? { truncatedFrom: scan.scannedFromBytes } : {}),
      };
    }

    // 只需读 offset..size 区间。发现 8：单次读取有上限——按**实际可读长度**
    // （min(待读, LOG_INCREMENTAL_MAX_BYTES)）分配，绝不按「待读字节」直接
    // allocUnsafe（原实现 size - offset 可达几十 MB，一次轮询即瞬时堆尖峰）。
    // 超出上限的部分留给下一次轮询逐窗口消费：行仍是逐行完整交付，不丢行。
    const pending = size - cursor.offset;
    if (pending <= 0) {
      return { lines: [], totalLines: cursor.totalLines };
    }
    // 无进展短路：上一轮已把 offset..size 整段读过却没遇到换行（尾部是正在写、
    // 尚未落盘的超长单行），文件没有继续长大就直接返回——offset 不前进，也不
    // 重复 alloc/读/解码。原实现每轮把同一段重读一遍再丢弃（N=50MB 时单次
    // 150–200MB 瞬时堆增长，且每 1.5–2s 一次）。
    const peeked = cursor.peekedBytes ?? 0;
    if (peeked >= size && peeked > cursor.offset) {
      // DL-11：文件稳定后交付扣下的末行（纯函数，游标同步在其中完成）。
      const stableTail = commitStableTail(cursor, size, mtimeMs);
      if (stableTail) {
        cursor.totalLines += stableTail.deltaLines;
        return { lines: stableTail.lines, totalLines: cursor.totalLines };
      }
      return { lines: [], totalLines: cursor.totalLines };
    }
    const length = Math.min(pending, LOG_INCREMENTAL_MAX_BYTES);
    const fd = fs.openSync(filePath, 'r');
    let chunkBytes: Buffer;
    let readBytes: number;
    try {
      const buf = Buffer.allocUnsafe(length);
      const read = fs.readSync(fd, buf, 0, length, cursor.offset);
      chunkBytes = buf;
      readBytes = read;
    } finally {
      fs.closeSync(fd);
    }
    // DL-14：只消费到最后一个 '\n' 的**字节**下标（含换行符），游标推进不
    // 经过「解码 → 重编码」，多字节边界/坏字节不会造成重复或漏读。
    const consumable = splitConsumableBytes(chunkBytes, readBytes);
    const chunk = consumable.text;

    // 只消费到最后一个换行符：尾部半行留待下次（避免发半行 + 重复计数）
    if (consumable.byteCount === 0) {
      if (length < pending) {
        // 窗口已满（= 4MB）仍无换行 ⇒ 单行超过单次上限。既不能把几十 MB 的行
        // 攒在内存里等它写完，也不能无限期把同一窗口重读下去：把已读的这段当
        // 作该超长行的中段丢弃并推进 offset（进度单调，下一轮只读新字节），
        // 用 truncated 让查看器如实提示。该行最终落盘时只交付尾部（超长行
        // 本就不可能完整过桥），其后的行不受影响。
        cursor.offset += readBytes;
        cursor.peekedBytes = cursor.offset;
        return { lines: [], totalLines: cursor.totalLines, truncated: true }; // mutation-residue-ok: 超长单行满窗口的确定性返回，非变异体
      }
      // 窗口未满：尾部半行记为候选，下一轮稳定后交付（纯函数）。
      recordStableTailCandidate(cursor, chunkBytes.subarray(0, readBytes), size, mtimeMs);
      return { lines: [], totalLines: cursor.totalLines };
    }
    const newLines = chunk.split('\n').filter((l) => l.length > 0);

    cursor.offset += consumable.byteCount;
    cursor.totalLines += newLines.length;
    cursor.peekedBytes = cursor.offset;

    // 返回给调用方的行 = 本次新增中，调用方尚未见过的那部分
    const skip = Math.max(0, fromLine - (cursor.totalLines - newLines.length));
    return { lines: newLines.slice(skip), totalLines: cursor.totalLines };
  } catch (err) {
    // P2-1：statSync/openSync 等读失败（文件被删/盘故障/权限）→ 明确 reason
    // （DL-12：ENOENT=missing；EACCES/EPERM/其他=permission，不再一律 missing）。
    return logReadFailureResult(err);
  } finally {
    // 8-2（audit-r4）：LRU 裁剪由 O(n) 的 Array.from+slice 改为 Map 插入序
    // O(1) 淘汰。Map 按插入顺序迭代：超限时从最旧（队首）删到只剩最近
    // LOG_CURSOR_LIMIT 条；被删条目下次访问会重建游标（见 readLogIncremental
    // 顶部），语义不变。
    while (logCursors.size > LOG_CURSOR_LIMIT) {
      const oldest = logCursors.keys().next();
      if (oldest.done) break;
      logCursors.delete(oldest.value);
    }
  }
}

/**
 * NETOPT-2⑥：logs:getToday 的尾部窗口读。
 *
 * 原实现 readFileSync 整读当天日志后再 split + slice(-500)——本 handler 跑在
 * Electron 主进程，executor-node 子进程一天可写数 MB～数十 MB 日志，状态窗口
 * 每次打开都整读一遍，主进程直接被卡住。PERF-DSK-01 的增量游标只修了
 * log:read 的任务日志路径，本路径漏了。
 *
 * 改为只读文件尾部 256KB 窗口再取尾 500 行：
 * - 文件小于窗口 → start=0 全读，split/slice 语义与旧实现完全一致（含尾部
 *   空 list 元素——旧实现 content.split('\n') 的尾随 '' 也会进结果，保持不变）；
 * - 窗口起点可能落在一行中间（半行）：读 start-1 处一个字节判定首行完整性，
 *   非换行符则丢弃首元素。选择「丢弃半行」而非「向前扩读一次」：UI 只展示
 *   最近活动概览，少一行半行无害，且实现单遍、行为确定可测；
 * - 单行超长导致窗口内行数不足 500 → 接受近似（同样只影响展示完整性）。
 * 独立实现而不复用 readLogIncremental：那是带跨调用游标缓存的增量读（键为
 * path），本 handler 是无状态的一次性取尾——复用会污染游标缓存语义。
 */
const LOG_TAIL_WINDOW_BYTES = 256 * 1024;

export function readLastLines(
  filePath: string,
  maxLines: number = 500,
  windowBytes: number = LOG_TAIL_WINDOW_BYTES,
): string[] {
  let fd: number | undefined;
  try {
    fd = fs.openSync(filePath, 'r');
    const size = fs.fstatSync(fd).size;
    if (size === 0) return [];
    const start = Math.max(0, size - windowBytes);
    const length = size - start;
    const buf = Buffer.allocUnsafe(length);
    const read = fs.readSync(fd, buf, 0, length, start);
    const text = buf.subarray(0, read).toString('utf-8');
    // CRLF 剥离：Windows 落盘是 \r\n，按 \n 切分后每行残留尾部 \r。
    // 渲染层 normalizeLogLine 的 OUTER_LOG_RE 以 (.*)$ 收尾，而 JS 的 . 不匹配
    // \r，$ 又锚定串尾——残留 \r 会让正则对整行失配，历史日志全部退化为
    // 关键词猜测的原始双时间戳显示（2026-10-04 截图打样时发现的真回归）。
    const lines = text.split('\n').map((line) => (line.endsWith('\r') ? line.slice(0, -1) : line));
    // 窗口起点不在行首时，首元素是被截断的半行——丢弃。
    if (start > 0) {
      const boundary = Buffer.allocUnsafe(1);
      fs.readSync(fd, boundary, 0, 1, start - 1);
      if (boundary[0] !== 0x0a) {
        lines.shift();
      }
    }
    return lines.slice(-maxLines);
  } catch {
    return [];
  } finally {
    if (fd !== undefined) {
      fs.closeSync(fd);
    }
  }
}

/**
 * F-25（UIUX 审计 2026-10-25）：执行器重启的**共享收口**——config:save /
 * config:import（finalizeConfigSave）与向导保存（config:save-and-close-wizard）
 * 共用同一份「执行器在跑 && 需重启字段变更 → 征询 → stop+start」判据与征询
 * 文案。此前向导保存只调 executorProcess.start()（对运行中进程是 no-op，
 * 见 executor-process.ts start() 头部直接 return），与 config:save 的
 * finalizeConfigSave 判据不同源：重跑向导改端口/token 后新配置落盘却不生效
 * （启动判定探的还是旧进程），改端口的报错误导（提示「手动启动」仍是 no-op）。
 *
 * restartConfirmed：调用方已就「重启会中断任务」征得用户同意（config:save 的
 * 渲染层 ConfirmBar 路径）。此时不能再弹一次原生确认框——2026-10 真机 E2E
 * 实测：渲染层 ConfirmBar 确认后主进程又弹 `dialog.showMessageBox`，同一个
 * 问题问两遍，且原生框在自动化/远程桌面下会额外阻塞保存。config:import /
 * 向导没有渲染层确认面，走 confirmExecutorRestart 原生征询（文案与
 * config:save 影响确认条同口径）。
 *
 * 返回值：
 *  · restarted：本次是否真的执行了 stop+start（向导路径据此决定是否等启动判定）；
 *  · reloadError：执行器热重载失败——它已停留在停止态；
 *  · restartDeferred：用户选择暂不重启——下次启动执行器时生效。
 */
async function reloadExecutorAfterConfigSave(
  configBefore: AppConfig,
  options: { restartConfirmed?: boolean } = {},
): Promise<{ restarted: boolean; reloadError?: string; restartDeferred?: boolean }> {
  // 如果执行器正在运行：只有"必须重启子进程才生效"的字段（workDir、端口、
  // token、adminApiUrl、并发数、uv 组等）变化时才热重载——旧实现只要在跑
  // 就无条件 stop+start，改一个通知开关也会杀掉正在运行的任务。
  if (!executorProcess.isRunning()) return { restarted: false };
  if (!restartRequiredFieldsChanged(configBefore, configStore.getAll())) {
    log.info(
      'Config saved; no restart-required fields changed — executor left running',
    );
    return { restarted: false };
  }
  if (!(options.restartConfirmed || (await confirmExecutorRestart()))) {
    // 用户选择暂不重启：配置已落盘，下次启动执行器时生效。
    log.info(
      'Config saved; executor restart deferred by user — takes effect on next start',
    );
    return { restarted: false, restartDeferred: true };
  }
  try {
    heartbeat.stop();
    await executorProcess.stop();
    await executorProcess.start(configStore.getAll());
    // EXP-03（本轮体验审查）：改走 startHeartbeat()，把 adminApiUrl 一并传入。
    startHeartbeat();
    log.info('Executor reloaded with new config');
    return { restarted: true };
  } catch (err: unknown) {
    const reloadError = err instanceof Error ? err.message : String(err);
    log.error('Failed to reload executor after config save:', reloadError);
    // 重启失败时心跳必须保持停止，避免对一个未运行的执行器报 online
    heartbeat.stop();
    return { restarted: false, reloadError };
  }
}

/**
 * 配置写入后的共同收尾——config:save 与 config:import（拓展包）共用同一实现。
 * 两处各写一遍必然漂移（EXP-03 同教训），因此热同步与"是否需要重启执行器"
 * 的全部副作用收敛在这里（重启判据本体在 reloadExecutorAfterConfigSave，
 * F-25 起向导保存同源复用）；调用方只负责把补丁交给 ConfigStore.save。
 *
 * 返回值供 UI 如实呈现（配置本身均已落盘成功）：
 *  · reloadError：执行器热重载失败——它已停留在停止态；
 *  · restartDeferred：用户选择暂不重启——下次启动执行器时生效。
 */
async function finalizeConfigSave(
  configBefore: AppConfig,
  options: { restartConfirmed?: boolean } = {},
): Promise<{ reloadError?: string; restartDeferred?: boolean }> {
  // P3-1：logLevel 不再是死字段——保存后立即作用于桌面端自身的文件日志。
  applyLogLevel(configStore.get('logLevel'));
  log.info('Config saved via IPC');
  // DL-21：config:save / config:import 落盘后同步工作台只读配置；
  // 订阅方只重读、不回写，故不会触发递归保存。
  refreshWorkbenchConfig();
  for (const win of BrowserWindow.getAllWindows()) if (!win.isDestroyed()) win.webContents.send('config:changed');
  trayManager.rebuildMenu();
  // DSK-04：通知开关 / workDir 可能被改——热同步通知器（开关 + meta 轮询目录）
  syncNotifierWithConfig();
  // P7b：agentEnabled / 档位 / 中台地址可能被改——热同步 Agent 托管
  // （内部自行读最新配置，启停轮询不销毁 host；失败仅记日志不阻塞保存）
  syncAgentHostWithConfig();
  // 热重载决策与执行收敛到共享收口（判据见其头注）：配置本身已落盘成功，
  // 但"热重载"是用户可感知的副作用——若重启失败（端口被占 / token 失效等），
  // 执行器会停留在停止态。原实现只写日志却仍返回 ok:true，渲染层于是显示
  // "已保存，配置已生效"，而执行器其实已经死了且无任何提示。现改为把 reload
  // 结果一并回传，让 UI 如实呈现。
  const { reloadError, restartDeferred } = await reloadExecutorAfterConfigSave(configBefore, options);
  if (reloadError) return { reloadError };
  return restartDeferred ? { restartDeferred: true } : {};
}

/**
 * uv PATH 探测的进程级缓存（60s）。
 *
 * 放模块级而不是 handler 内：设置页与健康面板挂载各打一次
 * `config:python-env-status`，缓存必须跨调用共享才有效；TTL/合流/失败即结论
 * 的语义见 diag-probes.ts（失败也是结论：未解析到 uv ≠ 抛错）。
 */
const uvPathProbe = createUvPathProbe();

const isPlainConfig = (cfg: unknown): cfg is Record<string, unknown> =>
  cfg !== null && typeof cfg === 'object' && !Array.isArray(cfg);

/** P2-2：config:save 的完整写路径（消毒 → 语义闸 → workDir 校验 → 落盘 → 收尾）。 */
async function handleConfigSave(cfg: unknown): Promise<Record<string, unknown>> {

  if (!isPlainConfig(cfg)) {
    return { ok: false, error: 'invalid config payload' };
  }
  // 字段 diff 基线：保存**前**的已落盘配置。只有"必须重启子进程才生效"的
  // 字段真正变化时才考虑重启执行器（见 EXECUTOR_RESTART_REQUIRED_FIELDS）。
  const configBefore = configStore.getAll();
  // UX-DSK-NUM：写入前消毒。渲染层的 number input 清空后会送来 NaN（IPC
  // 序列化成 null），直接进 electron-store 会撞 ajv 的 `must be number`
  // 校验并**整次抛出**——此时同批次的其它修改已部分写入，UI 却只显示一句
  // "保存失败"，用户无从判断哪些存了。消毒后再写：非法值回落默认，
  // 越界值钳制，保存必定完整成功。
  const safeCfg = sanitizeConfigInput(cfg);
  // P2-2：adminApiUrl / uvPath 的语义闸（类型对了也不能直接收）。
  // 拒绝时任何键都不落盘；origin 变更没有确认通道，按 policy 的 warnings 记日志。
  const policy = applyConfigWritePolicy(safeCfg, configBefore);
  if (!policy.ok) {
    log.warn(`config:save rejected: ${policy.error}`);
    return { ok: false, error: policy.error };
  }
  // P3-5：workDir **变化**时落盘前校验（绝对路径 + 存在/可写，不存在则
  // 尽力创建）。只在变化时校验：存量坏目录不该把用户改其它字段的保存一并
  // 堵死（那类问题由执行器自身日志暴露）；不合格以 400 形态回 IPC，
  // 渲染层显示 saveRejected 错误行，任何键都不落盘。
  if ('workDir' in safeCfg && safeCfg.workDir !== configBefore.workDir) {
    const verdict = validateWorkDirForSave(safeCfg.workDir);
    if (!verdict.ok) {
      log.warn(`config:save rejected workDir: ${verdict.error}`);
      return { ok: false, error: verdict.error };
    }
  }
  configStore.save(policy.patch);
  // 热同步 / 重启征询等收尾与 config:import 共用同一实现（见
  // finalizeConfigSave 注——两处各写一遍必然漂移）。
  // 渲染层在调用本通道前已用 ConfirmBar 确认过「会重启执行器」；
  // 不再二次弹原生对话框（见 finalizeConfigSave 的 options 注释）。
  const outcome = await finalizeConfigSave(configBefore, { restartConfirmed: true });
  if (outcome.reloadError) return { ok: true, reloadError: outcome.reloadError };
  return outcome.restartDeferred ? { ok: true, restartDeferred: true } : { ok: true };
}

/**
 * P2-2：所有配置写路径（config:save / 向导 / 配置导入）共用的语义闸收口。
 * 失败时调用方必须**不落盘**；origin 变更的 warning 由这里统一写日志
 * （现有 IPC 返回契约没有「二次确认」通道，见 config-write-policy.ts 头注）。
 */
function applyConfigWritePolicy(
  patch: Record<string, unknown>,
  before: AppConfig,
): { ok: true; patch: Record<string, unknown> } | { ok: false; error: string } {
  const policy = evaluateConfigWritePolicy({ patch, before });
  for (const warning of policy.warnings) log.warn(warning);
  return policy.ok ? { ok: true, patch: policy.patch } : { ok: false, error: policy.error };
}

/**
 * R381 LV-02：通用「保存文本」通道实现（外提以控制 registerIpcHandlers 函数体量）。
 * 只收 content + 建议文件名；落盘路径一律来自用户原生 saveDialog，5MB 超限结构化失败。
 */
async function handleFileExportText(input: unknown) {
  const rec = (input !== null && typeof input === 'object' && !Array.isArray(input) ? input : {}) as Record<string, unknown>;
  const content = typeof rec.content === 'string' ? rec.content : '';
  if (exportTextTooLarge(content)) {
    return { ok: false, tooLarge: true, error: `导出内容超过 ${Math.round(EXPORT_TEXT_MAX_BYTES / 1024 / 1024)} MB` };
  }
  const filename = sanitizeExportFilename(rec.suggestedFilename);
  const result = await dialog.showSaveDialog({
    title: uiText(currentUiLocale(), 'dialog.exportExecLog.title'),
    defaultPath: path.join(app.getPath('downloads'), filename),
    filters: [{ name: '日志文件', extensions: ['log', 'txt'] }, { name: '所有文件', extensions: ['*'] }],
  });
  if (result.canceled || !result.filePath) return { ok: false, canceled: true };
  try {
    await fs.promises.writeFile(result.filePath, content, 'utf8');
    log.info(`text exported -> ${result.filePath}`);
    return { ok: true, path: result.filePath };
  } catch (err: unknown) {
    log.warn(`text export failed: ${(err instanceof Error ? err.message : undefined) ?? err}`);
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export function registerIpcHandlers(): void {
  // W31-C1/C2/C3：本机执行器 /health 的只读投影（诊断通道；渲染层不自己发 HTTP）。
  registerExecutorHealthIpcHandlers(ipcMain, createExecutorHealthRuntimeDeps()); registerCredentialVaultIpc(ipcMain, createCredentialVaultRuntimeDeps());
  // ⑤ 主题双通道（apply 运行中镜像 / save 后端落盘）外提至 theme-bridge；
  // 扇出到主窗/向导（windowManager）、独立工作台（workbench-window）与 Quick-Ask 浮窗。
  registerThemeHandlers(ipcMain, {
    setResolvedTheme: (t) => {
      windowManager.setResolvedTheme(t);
      setWorkbenchResolvedTheme(t);
      setQuickAskResolvedTheme(t);
    },
    saveThemeConfig: (t) => configStore.save({ theme: t }),
  });

  // P3 首帧防闪：preload 在页面脚本执行前**同步**取一次 config.theme 快照。
  // 只读三态、零参数、经 parseThemeMode 归一——不把整份 config（含 token 掩码等）
  // 过桥；走已包 sender 闸的 ipcMain.on，与其余通道同一套来源校验。
  // theme-init 把该值作为 localStorage 缺失时的 fallback，main.tsx 的 applyTheme
  // 保持不变（两处 fallback 同源，不会在首帧后再翻一次色）。
  ipcMain.on('theme:boot-snapshot', (event) => {
    event.returnValue = parseThemeMode(configStore.get('theme'));
  });

  // ── 剪贴板 ────────────────────────────────────────────
  // 复制统一走主进程 Electron clipboard：sandboxed renderer 的
  // navigator.clipboard 在非安全上下文 / 权限受限时可能为 undefined 或
  // writeText reject（静默失败），而 Electron clipboard 永远可用。
  ipcMain.handle('clipboard:write-text', (_event, text: unknown) => {
    // P3：主进程自己再判一次类型/上限——preload 的 1 MiB 只保护正常桥路径，
    // 超长或非字符串直接拒绝（不截断、不 String() 强转）。
    const verdict = validateClipboardText(text);
    if (!verdict.ok) return { ok: false, error: verdict.error };
    clipboard.writeText(verdict.value);
    return { ok: true };
  });

  // ── 配置 ──────────────────────────────────────────────
  // SEC-NEW-1: the token is never returned over IPC — the renderer gets a
  // `******` mask (or '') and sends the mask back on save, which config-store
  // maps to "keep the stored token".
  ipcMain.handle('config:get', () => configStore.getAllMasked());

  // P7b：Agent 托管状态（设置页 Agent 组的状态行；只读、无敏感字段）
  ipcMain.handle('agent:get-status', () => getAgentHostStatus());
  // TR-08：系统通知不可用降级提示的只读取数（reason/time，无原始错误串）。
  ipcMain.handle('notifier:get-last-failure', () => notifier.getLastFailure());
  // P1 #8：主进程专注/勿扰模式（读/写同步 Notifier 抑制策略与托盘菜单勾选态）。
  ipcMain.handle('notifier:get-focus-mode', () => {
    const state = notifier.getFocusMode();
    return { ok: true, mode: state.mode, untilMs: state.untilMs };
  });
  ipcMain.handle('notifier:set-focus-mode', (_event, input: unknown) => {
    const normalized = normalizeNotifierFocusMode(input);
    if (!normalized) {
      return { ok: false, error: 'invalid focus mode payload' };
    }
    const state = notifier.setFocusMode(normalized);
    trayManager.setFocusMode(state);
    return { ok: true, mode: state.mode, untilMs: state.untilMs };
  });
  registerBackupVaultIpcHandlers(ipcMain, {
    getSafeDialogParentWindow,
    currentUiLocale,
    getMaskedConfig: () => buildConfigExportPayload(configStore.getAllMasked()).config,
    applyImportedConfig: async (rawConfig) => {
      const parsed = parseImportedConfig(rawConfig);
      if (!parsed.ok) return { ok: false, error: parsed.error };
      const configBefore = configStore.getAll();
      const policy = applyConfigWritePolicy(sanitizeConfigInput(parsed.payload), configBefore);
      if (!policy.ok) return { ok: false, error: policy.error };
      configStore.save(policy.patch);
      const outcome = await finalizeConfigSave(configBefore);
      return {
        ok: true,
        ...(outcome.reloadError ? { reloadError: outcome.reloadError } : {}),
        ...(outcome.restartDeferred ? { restartDeferred: outcome.restartDeferred } : {}),
      };
    },
    log,
  });
  registerFileWatchTriggerIpcHandlers(ipcMain, {
    manager: fileWatchTriggerManager,
    getStorageFilePath: () => path.join(app.getPath('userData'), 'file-watch-triggers.json'),
    getSafeDialogParentWindow,
    currentUiLocale,
    log,
  });

  // BUG-12: the save face only accepts plain-object string|number|boolean
  // values. An array (or nested object carrying getters) would otherwise
  // reach electron-store's dot-notation setter and throw deep inside the
  // store — reject the shape up front.
  ipcMain.handle('config:save', (_event, cfg) => handleConfigSave(cfg));

  ipcMain.handle('config:save-and-close-wizard', async (_event, cfg) => {
    if (!isPlainConfig(cfg)) {
      return { ok: false, error: 'invalid config payload' };
    }
    // F-25：字段 diff 基线——保存**前**的已落盘配置（与 config:save 同一
    // 口径，供 reloadExecutorAfterConfigSave 判定"需重启字段是否变化"）。
    const configBefore = configStore.getAll();
    // 与 config:save 同一个消毒通道（向导的端口输入框同样可能被清空）。
    const safeCfg = sanitizeConfigInput(cfg);
    // P2-2：向导同样要过 adminApiUrl / uvPath 语义闸——否则首设链路可绕过
    // config:save 的校验，把执行器 token 指向任意中台。
    const wizardPolicy = applyConfigWritePolicy(safeCfg, configBefore);
    if (!wizardPolicy.ok) {
      log.warn(`config:save-and-close-wizard rejected: ${wizardPolicy.error}`);
      return { ok: false, error: wizardPolicy.error };
    }
    configStore.save({ ...wizardPolicy.patch, configured: true });
    applyLogLevel(configStore.get('logLevel'));
    log.info('Wizard complete, config saved');
    // P1-1：向导改写配置后广播 config:changed —— 主窗（配置页常驻挂载、
    // 仅挂载时读过一次配置）据此重取配置合并表单基线。否则重跑向导保存后，
    // 主窗 form/savedForm 仍是旧值，用户再点「保存配置」会把整份旧表单写回，
    // 向导刚保存的端口/对外地址/名称/并发数被静默回退（渲染层审计 P1-1）。
    // 对齐 history:changed 的广播先例（index.ts broadcastHistoryChanged）。
    for (const win of BrowserWindow.getAllWindows()) if (!win.isDestroyed()) win.webContents.send('config:changed');
    refreshWorkbenchConfig();
    // UX-DSK-AUTOLAUNCH：向导的「开机自动启动」此前只**落盘**了
    // `autoStart`，却从未真正写系统自启动项。而托盘菜单的勾选态读的正是
    // config.autoStart（tray.getAutoLaunch）——于是用户看到"已勾选"、
    // 重启后却没起来，且设置页的自启动开关走的是另一条 IPC（即时生效），
    // 两处行为不一致。首设走向导的用户 100% 踩到。
    if (safeCfg.autoStart === true) {
      // DEV-AUTOLAUNCH：同样的返回值校验——写入被拒（开发模式）时必须把
      // 刚落盘的 autoStart 回写为 false，否则向导关闭后托盘菜单的
      // getAutoLaunch（读 config.autoStart）会误显示「已开启」。
      if (!(await setAutoLaunchEnabled(true))) {
        configStore.save({ autoStart: false });
      }
    } else {
      // F-23（UIUX 审计 2026-10-25）：与 true 分支**对称**关闭——此前只有
      // enable 分支，autoStart true→false 时 OS 自启项（设置页/托盘此前写入
      // 的）不被清除：托盘勾选态读 config（未勾选）、设置页开关读 OS 真值
      // （已开启），同一开关两处 UI 呈现相反状态，下次开机应用仍自启。重跑
      // 向导预填当前值（Wizard 侧 autolaunch:get）后「未触碰 = 原值」，此
      // 分支只在用户显式关掉（或预填到 false）时才走到。
      if (!(await setAutoLaunchEnabled(false))) {
        // 打包态 disable 失败（注册表/.desktop 删除被拒）：config 已是
        // false，托盘（读 config）如实显示未勾选，但设置页（读 OS 真值）
        // 可能仍显示已开启——主进程侧无法进一步收敛，记日志供排障。
        log.warn('Wizard: setAutoLaunchEnabled(false) failed; OS autostart entry may remain');
      }
    }
    // B-9：start() 是"同步必成功"的假象——spawn 成功不等于执行器能起来
    // （端口被占/秒退/注册被拒都只落日志），而旧实现**先关窗再启动**，向导
    // 已关、错误无人看见。现在先等启动判定（首个健康信号，至多
    // WIZARD_START_HEALTH_TIMEOUT_MS），失败时**保持向导打开**并把错误经
    // 返回结构的 error 字段带回页内展示；成功才关窗开状态页。
    // B-11：判定里带注册预检——/health/admin-status 明确报 registration
    // failed（典型：密钥与平台 EXECUTOR_SECRET 不一致）时也回流导页内报错，
    // 不再让用户带着坏 Token 完成配置。
    //
    // F-25（UIUX 审计 2026-10-25）：重启决策与 config:save **同源**——收敛到
    // reloadExecutorAfterConfigSave（「在跑 && 需重启字段变更 → 原生征询 →
    // stop+start」）。旧实现只调 executorProcess.start()，对运行中进程是
    // no-op（executor-process.ts start() 头部直接 return）：重跑向导改端口/
    // token 后新配置落盘却不生效，改端口的启动判定还报错误导（探的是旧进程
    // 之外的**新**端口，提示「手动启动」按下去仍是 no-op，用户唯一出路是托盘
    // 先停再启）。未变更字段不触发重启——判据只看 EXECUTOR_RESTART_REQUIRED_
    // FIELDS 的 diff，与 F-23 的「未触碰 = 原样回传」预填协同。
    let startError: string | null = null;
    const wasRunning = executorProcess.isRunning();
    const reload = wasRunning
      ? await reloadExecutorAfterConfigSave(configBefore)
      : { restarted: false, reloadError: undefined, restartDeferred: undefined };
    if (reload.reloadError) {
      // 重启失败（端口被占等）：执行器已停在停止态，错误回流导页内展示，
      // 配置本身已落盘（与 config:save 的 reloadError 呈现同口径）。
      startError = reload.reloadError;
    } else if (reload.restarted) {
      // 刚完成 stop+start：新进程的启动判定照旧把关（B-9/B-11）。
      startError = await waitForWizardStartVerdict();
    } else if (!wasRunning && safeCfg.autoStartExecutor === true) {
      // 首启路径（原 autoStartExecutor 分支原样保留）：spawn + 心跳 + 判定。
      try {
        await executorProcess.start(configStore.getAll());
        // 用**已消毒落盘**的端口，而不是渲染层原始值（NaN 端口会让心跳抛
        // ERR_INVALID_URL，见 heartbeat.normalizeHeartbeatPort 注释）。
        // EXP-03：改走 startHeartbeat()——它读的是同一处已消毒配置，并额外带上
        // adminApiUrl 以启用中台直达探针。
        startHeartbeat();
        startError = await waitForWizardStartVerdict();
      } catch (err: unknown) {
        // 启动失败（端口被非本执行器占用等）：心跳必须保持停止，避免对
        // 一个未运行的执行器报 online。
        heartbeat.stop();
        startError = err instanceof Error ? err.message : String(err);
      }
    } else if (wasRunning && safeCfg.autoStartExecutor === true && !reload.restartDeferred) {
      // 在跑且未触发重启（重跑向导、需重启字段未变）：沿用 B-9 健康判定——
      // 旧链路此处调 start()（对运行中进程本就是 no-op）后 verdict 探既有
      // 进程；用户选择「暂不重启」时跳过（配置下次启动生效，旧进程照跑）。
      startError = await waitForWizardStartVerdict();
    }
    trayManager.rebuildMenu();
    // DSK-04：向导可能首设 workDir / notifyEnabled——同步通知器
    syncNotifierWithConfig();
    if (startError) {
      log.warn(`Wizard start verification failed: ${startError}`);
      // 配置本身已落盘成功（configured=true），用户可在向导内修改后重试，
      // 或直接关窗稍后在设置页/托盘处理。
      return { ok: true, error: startError };
    }
    // 重跑向导流：主窗可能只是被 hide 让位（未销毁）——必须走
    // focusOrOpenStatus（已有窗口 show+focus），不能调 openStatus：
    // 它无条件 new BrowserWindow，会在旧窗之外再开一个重复状态窗
    // （2026-10-13 真机报障）。首次启动无主窗时它才走新建分支。
    windowManager.closeWizard();
    windowManager.focusOrOpenStatus();
    return { ok: true };
  });

  // ── 重新运行初始化向导（配置页入口，2026-10-13 用户需求）──────────────
  // 向导只在首次启动（!configured）出现，配置过一次的机器没有再走引导的
  // 入口。这里暴露 openWizard：配置页「重新运行初始化向导」直接唤出向导
  // 窗口；向导 finish 走既有 save-and-close-wizard 链路（configured 语义
  // 不变，B-9 启动判定照常把关），未保存前关闭窗口不改动任何配置。
  ipcMain.handle('config:open-wizard', () => {
    windowManager.openWizard();
    return { ok: true };
  });

  // ── 配置导出 / 导入（审计确认的低成本高价值项）────────────────────────
  // R396 / DL-01~04：导出取 getAllMasked()（统一读面投影——类型钳制、密钥
  // 掩码、未知字段/用户视图/本机绝对路径不跨桥），buildConfigExportPayload
  // 钉住"喂进明文就炸"并封装 format/version/exportedAt 信封；导入经
  // parseImportedConfig 先校验信封与版本（未知/不支持版本拒绝并回显错误），
  // 再做白名单过滤 + 掩码/空 token 剥离，最后走同一条 sanitizeConfigInput →
  // save 保存链路。旧无信封文件仅显式兼容并迁移。
  ipcMain.handle('config:export', async () => {
    const result = await dialog.showSaveDialog({
      // F-27：标题随界面语言走（下同——导入/诊断/执行日志导出对话框）。
      title: uiText(currentUiLocale(), 'dialog.exportConfig.title'),
      defaultPath: path.join(app.getPath('downloads'), configExportFileName(new Date())),
      filters: [{ name: 'JSON', extensions: ['json'] }],
    });
    if (result.canceled || !result.filePath) return { ok: false, canceled: true };
    try {
      const payload = buildConfigExportPayload(configStore.getAllMasked());
      await fs.promises.writeFile(result.filePath, `${JSON.stringify(payload, null, 2)}\n`, 'utf-8');
      log.info(`config exported to ${result.filePath}`);
      return { ok: true, path: result.filePath };
    } catch (err: unknown) {
      log.warn(`config export failed: ${(err instanceof Error ? err.message : undefined) ?? err}`);
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });

  ipcMain.handle('config:import', async () => {
    const result = await dialog.showOpenDialog({
      title: uiText(currentUiLocale(), 'dialog.importConfig.title'),
      filters: [{ name: 'JSON', extensions: ['json'] }],
      properties: ['openFile'],
    });
    if (result.canceled || result.filePaths.length === 0) return { ok: false, canceled: true };
    const filePath = result.filePaths[0];
    try {
      // 配置是 KB 级 JSON；超限几乎必然是拿错了文件，不值得整读进内存。
      const stat = await fs.promises.stat(filePath);
      if (stat.size > CONFIG_IMPORT_MAX_BYTES) {
        return { ok: false, error: `配置文件过大（${stat.size} 字节），不是有效的配置导出文件` };
      }
      // 坏 JSON 在这里抛出，由下方 catch 统一转成用户可见错误。
      const raw = JSON.parse(await fs.promises.readFile(filePath, 'utf-8'));
      const parsed = parseImportedConfig(raw);
      if (!parsed.ok) return { ok: false, error: parsed.error };
      const configBefore = configStore.getAll();
      // 与「保存配置」同链路：既有消毒通道 → ConfigStore.save（掩码/空
      // token 已在 parseImportedConfig 剥离；真实 token 经 save 的加密分支
      // 落盘）；热同步/重启征询走共享的 finalizeConfigSave。
      // P2-2：导入文件是任意外部内容，同样要过 adminApiUrl / uvPath 语义闸。
      const importPolicy = applyConfigWritePolicy(
        sanitizeConfigInput(parsed.payload),
        configBefore,
      );
      if (!importPolicy.ok) return { ok: false, error: importPolicy.error };
      configStore.save(importPolicy.patch);
      log.info(`config imported from ${filePath}`);
      const outcome = await finalizeConfigSave(configBefore);
      if (outcome.reloadError) return { ok: true, reloadError: outcome.reloadError };
      if (outcome.restartDeferred) return { ok: true, restartDeferred: true };
      return { ok: true };
    } catch (err: unknown) {
      // 坏 JSON / 读文件失败 / 存储写入异常——错误必须可见地回流渲染层
      // （ConfigPage 的 ioMsg 错误行），绝不静默。
      log.warn(`config import failed: ${(err instanceof Error ? err.message : undefined) ?? err}`);
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });

  ipcMain.handle('config:test-connection', async (_event, url: string) =>
    // P2-1：除协议外还要过目标白名单（已保存 origin 豁免私网；未保存目标
    // 拒绝 loopback/私网/link-local/元数据）。绝不回显 err.message。
    testAdminApiConnection(
      url,
      configStore.get('adminApiUrl') as string | undefined,
      currentUiLocale(),
    ),
  );

  // ── PLAN-EXECUTOR-DESKTOP-UX 5.2：诊断报告导出 ────────────────────────
  // 报障时的第一句话永远是「把日志发我」——但日志里没有版本、没有配置、
  // 没有工作目录状态，运维还得追问四五轮。本 handler 把现场一次收齐，
  // 组装逻辑全在纯函数 buildDiagnosticReport()（export-flows.ts，零 electron
  // 依赖，行为由 export-flows.selftest.ts 直接驱动）。
  //
  // 与 config:export 的**刻意差异**：那边拿错真值源要抛错（宁可失败也不写
  // 错文件），这边**绝不失败**——诊断是排障的最后手段。因此：
  //   · 配置一律走 getAllMasked()（第一层脱敏），且 buildDiagnosticReport 内部
  //     还会对凭据键强制掩码 + 对已知真值做子串抹除（第二、三层）；
  //   · 探针/statfs 任何异常都降级为 null，不阻断报告生成。
  ipcMain.handle('diagnostics:export', async () => {
    const now = new Date();
    const result = await dialog.showSaveDialog({
      title: uiText(currentUiLocale(), 'dialog.exportDiagnostics.title'),
      defaultPath: path.join(app.getPath('downloads'), diagnosticReportFileName(now)),
      filters: [{ name: 'JSON', extensions: ['json'] }],
    });
    if (result.canceled || !result.filePath) return { ok: false, canceled: true };
    try {
      const report = buildDiagnosticReport(await collectDiagnosticInputs(now));
      await fs.promises.writeFile(
        result.filePath,
        `${JSON.stringify(report, null, 2)}\n`,
        'utf-8',
      );
      log.info(`diagnostic report exported to ${result.filePath}`);
      return { ok: true, path: result.filePath };
    } catch (err: unknown) {
      log.warn(`diagnostic report export failed: ${(err instanceof Error ? err.message : undefined) ?? err}`);
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });

  // ── PLAN-EXECUTOR-DESKTOP-UX 5.1：健康检查面板的**只读**取数通道 ──────
  // 面板是纯展示层（计划原文），因此这里**不新增任何采集逻辑**：
  //   · 现场仍由既有的 collectDiagnosticInputs() 收（探针/statfs/日志都在那里）；
  //   · 组装仍交给既有的纯函数 buildDiagnosticReport()（三层脱敏随之生效）；
  //   · 只把面板需要的三段投影出去（projectHealthInputs），**不带** config 段
  //     与 recentLogs 段——那两段过了桥就是白给的额外暴露面，面板也用不到。
  // 与 diagnostics:export 的关系是「同一条真值源的两种出口」：导出走文件，
  // 面板走 IPC。渲染层因此永远不需要自己探 /health 或 statfs（第二套真值源）。
  ipcMain.handle('diagnostics:health-panel', async () => {
    try {
      const report = buildDiagnosticReport(await collectDiagnosticInputs(new Date()));
      return { ok: true, report: projectHealthInputs(report) };
    } catch (err: unknown) {
      // 面板失败必须页内可见（桌面端无 toast 体系），因此不吞错。
      log.warn(`health panel collection failed: ${(err instanceof Error ? err.message : undefined) ?? err}`);
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });

  // Wave 56 DESKTOP-1: 7 项本地工作站环境体检（Node / Python-uv / Git / WorkDir /
  // Sandbox / Control Plane / Executor Health）。只读探测 + 脱敏输出，绝不泄漏凭据。
  ipcMain.handle('diagnostics:local-doctor', async () => {
    try {
      const cfg = configStore.getAll();
      const port = normalizeHeartbeatPort(cfg.executorPort);
      const localWork = localAgentService.getActiveWorkCounts();
      const activeWorkCount =
        localWork.activeRuns +
        localWork.queuedRuns +
        activeEmployeeStreamCount() +
        fileWatchTriggerManager.getTotalPendingDebounceCount();
      const hasExecutorToken =
        typeof cfg.executorToken === 'string' && cfg.executorToken.trim().length > 0;
      const report = await runLocalWorkstationDoctor({
        appVersion: app.getVersion(),
        configuredUvPath: cfg.uvPath || null,
        bundledUvPath: resolveBundledUvPath(),
        workDir: cfg.workDir || null,
        controlPlane: {
          adminApiUrl: cfg.adminApiUrl || null,
          hasExecutorToken,
        },
        executor: {
          status: executorProcess.getStatus(),
          running: executorProcess.isRunning(),
          activeWorkCount,
          executorPort: Number.isFinite(port) ? port : null,
        },
        knownSecrets: collectDiagnosticKnownSecrets(cfg, decryptToken),
      });
      return { ok: true, report };
    } catch (err: unknown) {
      log.warn(`local workstation doctor failed: ${err instanceof Error ? err.message : String(err)}`);
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });

  // ── 解释器下载源连通性探测（首启向导「下载源」步）────────────────────
  // 把「官方源 vs 国内镜像」的选择交给用户前，先给实测数据：GitHub 直连在
  // 部分国内网络会超时/重置（desktop v1.8.1 真机实证，uv 下载 CPython 直接
  // download_failed），而 npmmirror 镜像稳定。探测语义刻意宽松：**收到任何
  // HTTP 应答（含 3xx/4xx）即算可达**——要区分的是「能不能连上」（超时/重置），
  // 不是「路径对不对」：具体 tarball URL 由 uv 版本决定且会随版本漂移，这里
  // 不追，运行期真失败仍由 executor-node 的结构化报错兜底。
  ipcMain.handle('config:test-interpreter-source', async () => {
    const [official, mirror] = await Promise.all([
      probeInterpreterSource(INTERPRETER_SOURCE_OFFICIAL_URL),
      probeInterpreterSource(INTERPRETER_SOURCE_MIRROR_URL),
    ]);
    return { official, mirror };
  });

  /**
   * python_task_multiversion：回报**实际生效**的 uv 与解释器池路径。
   *
   * 为什么需要：Python 环境的失败模式几乎全是"配置看起来对、实际没生效"
   * （uvPath 写了但指到不存在的文件、自带 uv 没打进包、池目录被配到
   * WORK_DIR 里被 TTL 清掉）。让运维在设置页直接看到"当前用的是哪个 uv、
   * 池在哪、池里有哪些版本"，比让他去翻日志或猜要快得多。
   *
   * 纯读操作、不 spawn 进程（否则每次打开设置页都会拉长响应）。
   */
  // 轮 #7：handler 改为 async——探测在下方 await，主线程不再被同步子进程冻住。
  ipcMain.handle('config:python-env-status', async () => {
    const cfg = configStore.getAll();
    const bundled = resolveBundledUvPath();
    const configured = (cfg.uvPath || '').trim();
    const interpretersDir = resolveInterpretersDir(cfg);

    // UX-DSK-UV：诊断必须与 executor-node 的 uv 解析链**同真值**。
    // 旧实现把"没显式配置 + 没自带"直接判成"未找到 uv"，而 executor-node
    // 在这之后还有 UV_BIN 与 PATH 两级兜底（interpreters.ts resolveUvBin），
    // 于是"uv 装在 PATH 上、任务完全能跑"的机器也会显示假的致命告警。
    // 反方向同理：uvPath 指到不存在的文件时旧实现仍显示"（来自 uvPath 配置）"，
    // 把"配错路径"粉饰成"已生效"。
    // 存在性判定用 stat 而非 spawn（诊断须保持纯读、低成本）。
    const configuredUsable = configured
      ? (() => {
          try {
            return fs.existsSync(configured) && fs.statSync(configured).isFile();
          } catch {
            return false;
          }
        })()
      : false;
    // 6-2（audit-r4）：系统 UV_BIN 是否真的可执行——此前一律视为"已确认可用"，
    // 与运行时 resolveUvBin 的 isExecutable 判定脱节（指向坏路径时诊断误报可用）。
    const systemEnvUvBin = (process.env.UV_BIN || '').trim();
    const systemEnvUvBinUsable = systemEnvUvBin
      ? (() => {
          try {
            return fs.existsSync(systemEnvUvBin) && fs.statSync(systemEnvUvBin).isFile();
          } catch {
            return false;
          }
        })()
      : false;
    // 6-2：PATH 兜底探测只在**静态无法确认**的分支发生（`uv --version` 实跑，
    // 与 resolveUvBin 同款判据）——这是唯一可能误报"未找到 uv"的分支。
    //
    // 轮 #7：这里原本是同步 spawnSync（超时上限 5s）。调用方是设置页/健康面板
    // 挂载时的 IPC，主线程被冻住的这几秒里心跳、托盘、全部 IPC、executor 子进程
    // stdout 解析全停（没装 uv 的机器每次打开设置页都要踩一次）。改为**先 await
    // 异步探测、再交给纯判定**：classifyUvResolution 仍是纯函数，只是把探测
    // 结果作为值注入，而不是让它自己 spawn。判据与 60s 缓存见 diag-probes.ts。
    //
    // 门条件取 `!configured && !bundled && !systemEnvUvBin`（= 纯判定函数里唯一会
    // 读 pathProbe 的第 4 分支可达性），而不是旧实现的 `!configuredUsable && …`：
    // uvPath 配了但文件不可用时走的是第 1 分支，探了也不会被读，白白多一次 spawn。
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

    // 池内已就绪的版本目录名（仅目录名，不解析内容——保持纯读且低成本）。
    let poolEntries: string[] = [];
    let poolReadable = true;
    try {
      poolEntries = fs.existsSync(interpretersDir)
        ? fs.readdirSync(interpretersDir).filter((n) => n.startsWith('cpython-'))
        : [];
    } catch {
      poolReadable = false;
    }

    return {
      uvPath: uv.uvPath,
      uvSource: uv.uvSource,
      uvFromSystemEnv: uv.uvFromSystemEnv,
      // 新增：让渲染层能如实区分「已确认可用 / 配错路径 / 只能运行时兜底」。
      uvConfiguredButMissing: uv.uvConfiguredButMissing,
      uvStaticallyConfirmed: uv.uvStaticallyConfirmed,
      interpretersDir,
      poolEntries,
      poolReadable,
      mirrorConfigured: Boolean((cfg.uvPythonInstallMirror || '').trim()),
      pypiConfigured: Boolean((cfg.pypiRegistryUrl || '').trim()),
    };
  });

  ipcMain.handle('config:check-port', async (_event, port: unknown, host?: unknown) => {
    // B-8：检测监听 host 必须与执行器**实际 bind** 的 executorHost 同源
    // （此前固定 0.0.0.0，与可配 127.0.0.1 的真实 bind 判定相反的场景见
    // normalizeListenHost 注释）。host 由渲染层按其表单值传入。
    //
    // SEC-IPC-TYPE（R86-A1 轴 1）：参数类型/边界校验收在 port-check.ts（唯一
    // 真值源）。渲染层送来的值**不可信**：Node 的 net.Server.listen 对任意
    // 字符串走「管道路径」分支、对 null 绑 0 号端口后回报"可用"（清空端口
    // 输入框 → NaN → IPC 序列化成 null → 预检永远显示可用，实测复现）。
    return checkPortAvailable(port, host);
  });

  // ── 执行器控制 ────────────────────────────────────────
  ipcMain.handle('executor:start', async () => {
    await executorProcess.start(configStore.getAll());
    // EXP-03：改走 startHeartbeat()（带上 adminApiUrl 启用中台直达探针）。
    startHeartbeat();
    return { ok: true };
  });

  ipcMain.handle('executor:stop', async () => {
    heartbeat.stop();
    await executorProcess.stop();
    return { ok: true };
  });

  // SEC-NEW-1: status payload returns the masked config for the same reason
  // as config:get — the renderer must not receive the stored token.
  // 载荷形状是**对渲染层的契约**，e2e/desktop-smoke.spec.js 用 toEqual 逐键钉住
  // （「注册」用例）。V2 曾在此追加 pid/startedAt/version/lastHeartbeatAt 四个
  // 增量字段，V2 回退后 V1 渲染层对这四键零消费，故随回退一并撤除——保留它们
  // 会让契约闸恒红，而放宽断言等于拆掉「新增字段必须同步契约」的守卫。
  ipcMain.handle('executor:status', () => ({
    running: executorProcess.isRunning(),
    status: executorProcess.getStatus(),
    config: configStore.getAllMasked(),
  }));

  // ── 开机自启 ──────────────────────────────────────────
  ipcMain.handle('autolaunch:get', async () => getAutoLaunchEnabled());

  ipcMain.handle('autolaunch:set', async (_event, enable: unknown) => {
    // P3：运行时只认严格 boolean——`"false"` / 1 这类真值串绝不能把自启打开。
    const verdict = validateBooleanArg(enable, 'autolaunch:set');
    if (!verdict.ok) return { ok: false, error: verdict.error };
    // DEV-AUTOLAUNCH：返回是否真实生效。开发模式拒绝写入（返回 false），
    // 配置与 IPC 结果必须一致——否则设置页开关会停留在「已开启」，
    // 重启后却弹出 Electron 帮助页（裸 electron.exe 自启）。
    const applied = await setAutoLaunchEnabled(verdict.value);
    if (applied) configStore.save({ autoStart: verdict.value });
    trayManager.rebuildMenu();
    return { ok: applied };
  });

  // ── 自动更新（DSK-03）─────────────────────────────────
  // renderer 主动触发一次检查（设置页「检查更新」按钮）。未打包模式 updater
  // 未初始化：旧实现走静默 no-op 却回 ok:true；现在先过 resolveUpdaterCheckSupport
  // 如实回 ok:false + 稳定哨兵 + development:true，渲染层据此提示「开发模式不支持
  // 自更新检查」。Linux 非 AppImage / macOS 未签名哨兵继续按安装形态分流。
  ipcMain.handle('updater:check', async () => {
    // 未打包模式：updater 未初始化，旧实现仍 await 静默 no-op 再回 ok:true，
    // 用户看到"已发起检查"却永远等不到结果。先过纯函数闸门，如实回稳定哨兵。
    // development 标记只用于渲染层中文分支，error 仍是稳定哨兵字面量。
    const signature = readDarwinSignature();
    const support = resolveUpdaterCheckSupport(
      app.isPackaged,
      process.platform,
      process.env.APPIMAGE,
      signature,
    );
    if (!support.ok) return support;
    // NETOPT-C P3: 用户主动检查——错误显性化（后台定时检查保持静默）
    // TR-05：把结构化终态原样回传（无更新/有更新/失败），渲染层不再停在
    // 「已发起检查」；不支持形态已在上面的统一闸门提前返回。
    return checkForUpdatesUserInitiated();
  });

  // 只读：当前安装形态是否支持应用内自更新（设置页据此禁用「检查更新」按钮并
  // 展示持久降级提示，同 notifier:get-last-failure 的只读快照先例）。
  ipcMain.handle('updater:support', async () => {
    const signature = readDarwinSignature();
    return resolveUpdaterCheckSupport(
      app.isPackaged,
      process.platform,
      process.env.APPIMAGE,
      signature,
    );
  });

  // 用户确认升级第一步：下载新版本。autoDownload=false 时 electron-updater
  // 不会自行下载，必须由渲染层显式触发；进度经 updater:progress 通道回推。
  ipcMain.handle('updater:download', async () => {
    await downloadUpdate();
    return { ok: true };
  });

  // F-37（UIUX 审计）：取消在途下载（渲染层 downloading 态的「取消下载」钮）。
  // electron-updater 原生 CancellationToken 实现；无在途下载时 canceled:false
  // （竞态安全，渲染层无需处理）。
  ipcMain.handle('updater:cancel-download', async () => {
    return cancelDownload();
  });

  // 用户确认升级：下载完成后退出并安装（AppImage/deb 均由 electron-updater
  // 按 resources/package-type 分派对应安装器）
  ipcMain.handle('updater:install', async () => {
    // R105：安装更新会退出应用并中断在跑的任务 —— 必须主进程自己再问一次。
    if (!(await confirmDestructive('updater:install', confirmViaNativeDialog))) {
      return CONFIRM_CANCELED;
    }
    // F-37（UIUX 审计）：无可安装更新时旧实现仍返回 ok:true（quitAndInstall
    // 对该情形是 no-op）——语义不实。现在如实回传，error 为稳定哨兵字符串，
    // 渲染层映射双语提示。
    const installResult = quitAndInstall();
    if (installResult.ok) {
      quitGuard.markConfirmed();
    }
    return installResult;
  });

  // ── 历史记录 & 日志 ────────────────────────────────────
  ipcMain.handle('history:get', async (_event, options?: HistoryPageOptions) => {
    const workDir = configStore.get('workDir') as string | undefined;
    if (!workDir) return options ? emptyHistoryPage() : [];
    return options
      ? readHistoryPage(path.join(workDir, 'meta'), options)
      : readHistoryPage(path.join(workDir, 'meta'));
  });

  // 读取主进程当天的历史日志（用于主窗口启动时加载历史）
  ipcMain.handle('logs:getToday', () => {
    const logDir = path.join(app.getPath('userData'), 'logs');
    if (!fs.existsSync(logDir)) return { lines: [], date: '' };

    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, '0');
    const d = String(now.getDate()).padStart(2, '0');
    const fileName = `executor-${y}-${m}-${d}.log`;
    const filePath = path.join(logDir, fileName);

    if (!fs.existsSync(filePath)) return { lines: [], date: fileName };

    // NETOPT-2⑥: 尾部窗口读替代整读（readLastLines 头注有完整分析）——
    // 大日志（一天数 MB～数十 MB）下不再整读卡主进程。
    const lines = readLastLines(filePath, 500);
    return { lines, date: fileName };
  });

  // P3-2：此处曾注册 logs:listAll / logs:readFile 两个 handler，但 preload
  // 从未暴露、渲染层零调用，是不可达的死端点（历史日志查看 UI 从未落地）。
  // 已删除；需要该功能时连同 preload 通道与 UI 一起加回（git 历史可找回实现，
  // readFile 的路径遍历守卫需一并恢复）。

  ipcMain.handle('history:clear', async () => {
    // R105：删除本机历史条目，不可撤销。
    if (!(await confirmDestructive('history:clear', confirmViaNativeDialog))) {
      return CONFIRM_CANCELED;
    }
    const workDir = configStore.get('workDir') as string | undefined;
    if (!workDir) return { ok: false };
    return clearHistoryArtifacts(path.join(workDir, 'meta'), workDir);
  });

  ipcMain.handle('log:read', (_event, executionId: string, fromLine: number = 0) => {
    // R13: executionId is renderer-supplied — whitelist its charset first
    // (same ^[A-Za-z0-9_-]+$ rule as admin-api heartbeat sanitization) so it
    // can never carry ../ traversal, then domain-check the final path.
    const target = resolveExecutionLogFile(executionId);
    // P2-1：目标不存在/ID 非法/workDir 未配置 → 明确 missing 标记（渲染层
    // 据此区分「首读未落盘=合法空态」与「读着读着文件没了=错误态」，不再
    // 把成功形态的空结果冒充「暂无日志」）。既有成功形态字段不变（向后兼容）。
    if (!target) return { lines: [], totalLines: 0, missing: true };
    return readLogIncremental(target, fromLine);
  });

  // 在文件管理器中定位某次执行的日志文件（用户报障：历史执行记录体验差——
  // 此前只能看/复制 executionId，日志到底落在哪个文件、能不能拿到手都无从得知）。
  ipcMain.handle('history:reveal-log', (_event, executionId: string) => {
    const target = resolveExecutionLogFile(executionId);
    if (!target) {
      // 区分「id 非法」与「日志已被清理」——两者对用户的下一步动作完全不同。
      return {
        ok: false,
        error: isValidExecutionId(executionId)
          ? '该次执行的日志文件已不存在（可能已被保留期清理）'
          : '执行 ID 非法',
      };
    }
    // showItemInFolder 只定位不执行，且路径已过白名单+域校验。
    shell.showItemInFolder(target);
    return { ok: true, path: target };
  });

  // 打开任务日志所在的**日期分片目录**（用户常要一次看当天所有执行）。
  // V4 审计 P2：实现抽到模块级 openTaskLogFolder()——托盘「打开日志文件夹」
  // 与本 handler 共用同一实现（托盘侧经回调注入，见 tray.ts / index.ts）。
  ipcMain.handle('history:open-log-folder', () => openTaskLogFolder());

  // 拓展包：历史页查看器「导出日志」——把该次执行的日志文件 copyFile 到用户
  // 选择的路径（原文件不动）。文件解析复用 resolveExecutionLogFile（R13
  // 白名单 + 域校验的唯一真值源，与 log:read / reveal-log 同一实现）。大文件
  // （>200MB）不做主进程复制：一次数百 MB 的 copyFile 会长时间占住主进程
  // （同时承载 UI）且无进度反馈，改为引导用户走「打开日志文件夹」手动复制。
  ipcMain.handle('history:export-log', async (_event, executionId: string) => {
    const target = resolveExecutionLogFile(executionId);
    if (!target) {
      // 与 history:reveal-log 同款双分支错误：id 非法 vs 日志已被保留期清理，
      // 两者的下一步动作完全不同。
      return {
        ok: false,
        error: isValidExecutionId(executionId)
          ? '该次执行的日志文件已不存在（可能已被保留期清理）'
          : '执行 ID 非法',
      };
    }
    let sizeBytes: number;
    try {
      sizeBytes = (await fs.promises.stat(target)).size;
    } catch (err: unknown) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
    if (logExportTooLarge(sizeBytes)) {
      return {
        ok: false,
        tooLarge: true,
        sizeBytes,
        error: `日志文件超过 ${Math.round(LOG_EXPORT_MAX_BYTES / 1024 / 1024)} MB，请通过「日志目录」打开文件夹手动复制`,
      };
    }
    const result = await dialog.showSaveDialog({
      title: uiText(currentUiLocale(), 'dialog.exportExecLog.title'),
      defaultPath: path.join(app.getPath('downloads'), execLogExportFileName(executionId, new Date())),
      filters: [
        { name: '日志文件', extensions: ['log', 'txt'] },
        { name: '所有文件', extensions: ['*'] },
      ],
    });
    if (result.canceled || !result.filePath) return { ok: false, canceled: true };
    try {
      await fs.promises.copyFile(target, result.filePath);
      log.info(`exec log exported: ${executionId} -> ${result.filePath}`);
      return { ok: true, path: result.filePath };
    } catch (err: unknown) {
      log.warn(`exec log export failed: ${(err instanceof Error ? err.message : undefined) ?? err}`);
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });

  ipcMain.handle('file:export-text', (_event, input: unknown) => handleFileExportText(input));

  // ── 日志文件管理 ───────────────────────────────────────
  // 列出过往日志文件（桌面端自身日志 + 任务日志）
  ipcMain.handle('log:list-files', () => {
    const result: Array<{ label: string; path: string; date: string }> = [];

    // EXP-05（本轮体验审查）：此前这里读的是 `logs/main.log`，而 logger.ts:15
    // 实际落盘名是 `executor-YYYY-MM-DD.log`——因 existsSync 守卫，该条目
    // **永不出现**，且整个 userData/logs 域在面板里再无其他条目。后果是
    // `logs:getToday` 只读**今天**、只喂主日志区，于是**昨天的桌面端日志从 UI
    // 完全不可达**：排查「昨天执行器为什么没起来」时用户拿不到任何材料。
    // 改为按 logger.ts 的命名遍历（与 logger.ts:57 的 startsWith('executor-')
    // 判据同源），日期倒序。
    const desktopLogDir = path.join(app.getPath('userData'), 'logs');
    if (fs.existsSync(desktopLogDir)) {
      const desktopLogs = fs
        .readdirSync(desktopLogDir)
        .filter((f: string) => /^executor-\d{4}-\d{2}-\d{2}\.log$/.test(f))
        .sort()
        .reverse()
        .slice(0, 30); // 最近 30 天（与任务日志同口径）
      for (const f of desktopLogs) {
        const date = f.replace(/^executor-/, '').replace(/\.log$/, '');
        result.push({
          label: currentUiLocale() === 'en' ? `Desktop log (${date})` : `桌面端日志 (${date})`,
          path: path.join(desktopLogDir, f),
          date,
        });
      }
    }

    // 任务日志：workDir/logs/YYYY-MM-DD/
    let truncatedByCap = false;
    const workDir = configStore.get('workDir') as string | undefined;
    if (workDir) {
      const logsDir = path.join(workDir, 'logs');
      if (fs.existsSync(logsDir)) {
        const days = fs.readdirSync(logsDir)
          .filter((d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d))
          .sort()
          .reverse()
          .slice(0, 30); // 最近 30 天
        for (const day of days) {
          const dayDir = path.join(logsDir, day);
          const files = fs.readdirSync(dayDir).filter((f: string) => f.endsWith('.log'));
          for (const f of files) {
            // P3-6：总量封顶（桌面端自身日志 30 条 + 每天每任务一条，长跑机器
            // 上无界）。超限截断并落日志——返回结构是数组（渲染层契约
            // StatusWindow 的 listLogFiles 签名钉住），没有地方放 truncated
            // 标志，故只截断 + 日志。日期与文件都按倒序排过，截掉的只是
            // 最旧的条目。
            if (result.length >= LOG_LIST_MAX_ENTRIES) {
              truncatedByCap = true;
              break;
            }
            result.push({ label: `${day} / ${f}`, path: path.join(dayDir, f), date: day });
          }
          if (result.length >= LOG_LIST_MAX_ENTRIES) {
            truncatedByCap = true;
            break;
          }
        }
      }
    }
    if (result.length > LOG_LIST_MAX_ENTRIES) {
      // 兜保险（上游遍历规则变化时仍然不超发）。
      result.length = LOG_LIST_MAX_ENTRIES;
      truncatedByCap = true;
    }
    if (truncatedByCap) {
      log.warn(`log:list-files truncated to ${LOG_LIST_MAX_ENTRIES} entries`);
    }
    return result;
  });

  // P0 #2：按路径只读历史日志文件（复用 log:open-file 同源域校验 + 仅允许 .log 扩展名），
  // 走 readLogIncremental 尾窗/增量读，供 LogsPage 直接加载历史日志文件。
  ipcMain.handle('log:read-file', (_event, filePath: string, fromLine: number = 0) => {
    const check = checkPathWithinDomains(filePath, getAllowedLogDomains());
    if (!check.ok) {
      log.warn(`log:read-file rejected: ${sanitizeLogPath(filePath)} (${check.error})`);
      return { lines: [], totalLines: 0, missing: true, error: check.error };
    }
    const target = check.resolvedPath!;
    if (!hasAllowedLogExtension(target) || path.extname(target).toLowerCase() !== '.log') {
      log.warn(`log:read-file rejected non-log file: ${sanitizeLogPath(filePath)}`);
      return { lines: [], totalLines: 0, missing: true, error: '仅允许读取 .log 文件' };
    }
    let stat: fs.Stats;
    try {
      stat = fs.statSync(target);
    } catch {
      return { lines: [], totalLines: 0, missing: true };
    }
    if (!stat.isFile()) {
      return { lines: [], totalLines: 0, missing: true, error: '目标不是普通日志文件' };
    }
    const safeFromLine =
      typeof fromLine === 'number' && Number.isFinite(fromLine) && fromLine >= 0
        ? Math.floor(fromLine)
        : 0;
    return readLogIncremental(target, safeFromLine);
  });

  // 用系统默认程序打开指定日志文件
  ipcMain.handle('log:open-file', async (_event, filePath: string) => {
    // R13: shell.openPath on Windows *executes* .bat/.lnk/.exe — the path
    // must be inside an allowed log domain AND be a plain-text log file.
    const check = checkPathWithinDomains(filePath, getAllowedLogDomains());
    if (!check.ok) {
      log.warn(`log:open-file rejected: ${sanitizeLogPath(filePath)} (${check.error})`);
      return { ok: false, error: check.error };
    }
    const target = check.resolvedPath!;
    if (!hasAllowedLogExtension(target)) {
      return { ok: false, error: '仅允许打开 .log/.txt 文件' };
    }
    const err = await shell.openPath(target);
    return { ok: !err, error: err || undefined };
  });

  // ── 已部署应用 ─────────────────────────────────────────
  // 列出本地所有已部署的应用。真实布局是
  //   <workDir>/apps/<appId>/releases/<version>-<deploymentId>/app.log
  // （外加 current 软链、tmp 暂存）——不是 apps/<appId>/<deploymentId>/。
  // 原实现按后者逐层下钻，于是把 releases/tmp/current 当成「部署」列出（假
  // 条目、版本号丢失），且真实 app.log 永不匹配 → 每行都显示「无日志」。
  // 解析逻辑收敛到 app-inventory.ts（纯函数，可被 selftest 直接覆盖）。
  // V4 后续优化（1）：扫描全异步化（fs/promises）——AppsPage 每 10s 轮询本
  // handler，同步 readdir/stat 在 release 多时阻塞主线程（NETOPT-E 同教训）。
  ipcMain.handle('apps:list', async () => {
    const workDir = configStore.get('workDir') as string | undefined;
    // D 修正：目录级失败向上抛出（IPC reject → 渲染层错误条），不冒充
    // 「暂无已部署应用」；单条目 stat 失败仍只跳过该条目（正常目录竞争）。
    const entries = await listDeployedApps(workDir);
    // 用户报障（看不出是哪个应用）：app.json 是权威来源，但旧部署没有它。
    // 用执行器日志里的 releaseKey→appName 映射补齐（只读、带签名缓存，
    // 不覆盖 app.json 已有的值）。回溯不到就保持 null，由 UI 如实显示。
    const recovered = collectReleaseAppNames(
      path.join(app.getPath('userData'), 'logs'),
    );
    return applyRecoveredAppNames(entries, recovered);
  });

  // 打开应用目录（用户报障：客户端本地无法查看部署的应用文件夹）
  ipcMain.handle('apps:open-folder', async (_event, appId: string) => {
    // 渲染层传的是 apps:list 里的 appId，但仍须走同一套白名单+containment
    // 校验（R13 姿态）：绝不把渲染层给的字符串直接交给 shell。
    // P2-3：解析器额外要求 lstat().isDirectory() + realpath containment，
    // 且 appId 已拒绝 .app/.exe/.bat/.cmd/.lnk 后缀；再用 showItemInFolder
    // （只定位、不执行）而不是 openPath——即使目录被替换为 .app bundle 也不会启动。
    const resolved = resolveOpenableAppDirectory(
      configStore.get('workDir') as string | undefined,
      appId,
    );
    if (!resolved.ok) {
      log.warn(`apps:open-folder rejected: ${String(appId)} (${resolved.error})`);
      return { ok: false, error: resolved.error };
    }
    shell.showItemInFolder(resolved.path);
    return { ok: true };
  });

  // 打开某个 release 目录（用户想直接看部署进去的文件/日志）
  ipcMain.handle(
    'apps:open-release-folder',
    async (_event, appId: string, releaseKey: string) => {
      const resolved = resolveOpenableReleaseDirectory(
        configStore.get('workDir') as string | undefined,
        appId,
        releaseKey,
      );
      if (!resolved.ok) {
        log.warn(
          `apps:open-release-folder rejected: ${String(appId)}/${String(releaseKey)} (${resolved.error})`,
        );
        return { ok: false, error: resolved.error };
      }
      shell.showItemInFolder(resolved.path);
      return { ok: true };
    },
  );

  // 卸载整个应用（用户报障：无法撤销部署(删除)）
  ipcMain.handle('apps:uninstall', async (_event, appId: string) => {
    // R105：删除本地发布目录与运行配置，不可撤销。
    if (!(await confirmDestructive('apps:uninstall', confirmViaNativeDialog))) {
      return CONFIRM_CANCELED;
    }
    const workDir = configStore.get('workDir') as string | undefined;
    const outcome = await uninstallApp({
      workDir,
      appId,
      post: (routePath, body, timeoutMs) =>
        postToLocalExecutor(routePath, body, timeoutMs),
    });
    if (outcome.ok) {
      log.info(
        `apps:uninstall ${appId} ok (mode=${outcome.mode}, stopped=${outcome.stopped?.length ?? 0})`,
      );
    } else {
      log.warn(`apps:uninstall ${appId} failed (mode=${outcome.mode}): ${outcome.error}`);
    }
    return outcome;
  });

  // 删除单个历史版本（当前生效版本 / 运行中的版本会被拒绝）
  ipcMain.handle(
    'apps:delete-release',
    async (_event, appId: string, releaseKey: string, _rendererDeploymentId: string) => {
      // SEC: 渲染层入参 deploymentId 不可信（陈旧列表/重放可传"别的版本"的 id）。
      // 拿它查 /api/app-status 会让 running 落空、canDeleteRelease 放行，
      // 实际删掉正在跑的版本；故只按 appId+releaseKey 从权威清单求真实 id。
      if (!(await confirmDestructive('apps:delete-release', confirmViaNativeDialog))) {
        return CONFIRM_CANCELED;
      }
      const workDir = configStore.get('workDir') as string | undefined;
      const resolved = resolveReleaseDir(workDir, appId, releaseKey);
      if (!resolved.ok) {
        log.warn(`apps:delete-release rejected: ${resolved.error}`);
        return { ok: false, error: resolved.error };
      }
      let deployedApps: Awaited<ReturnType<typeof listDeployedApps>>;
      try { deployedApps = await listDeployedApps(workDir); }
      catch (err) { log.warn(`apps:delete-release ${releaseKey}: listDeployedApps failed (${String(err)}) — refusing to delete`); return { ok: false, error: '无法读取已部署应用清单（拒绝删除）' }; }
      const authoritativeDeploymentId = resolveDeploymentIdForRelease(deployedApps, appId, releaseKey);
      if (!authoritativeDeploymentId) {
        log.warn(`apps:delete-release ${releaseKey}: 权威清单中找不到该 app/release — refusing to delete`);
        return { ok: false, error: '应用清单里找不到该版本，无法确认运行状态，已拒绝删除' };
      }
      // 运行中的 daemon 只登记在 executor 进程内 → 回环问 /api/app-status。
      // 拿不到答案就按"在运行"处理（保守拒绝）：误删会让 POSIX 进程变孤儿
      // 并指向半删目录，误拒只是让用户先去中台停一下。
      const status = await postToLocalExecutor('/api/app-status', {}, 5_000, 'GET');
      if (!status.reached || !status.ok) {
        log.warn(`apps:delete-release ${releaseKey}: executor status unknown (${status.error ?? 'no answer'}) — refusing to delete`);
        return { ok: false, error: '无法确认该版本是否正在运行（执行器未响应）。请先在中台停止应用，或稍后重试' };
      }
      const table = (status.body ?? {}) as Record<string, { running?: boolean }>;
      const hit = Object.entries(table).find(
        ([id, v]) => id === authoritativeDeploymentId && v?.running,
      );
      const gate = canDeleteRelease({
        releaseKey,
        currentKey: readCurrentReleaseKey(resolved.appRoot),
        runningDeploymentId: hit ? hit[0] : null,
        deploymentId: authoritativeDeploymentId,
      });
      if (!gate.ok) return { ok: false, error: gate.reason };
      if (!fs.existsSync(resolved.releaseDir)) return { ok: true }; // 幂等
      const del = deleteReleaseDir(resolved.releaseDir);
      if (!del.ok) log.warn(`apps:delete-release ${releaseKey} failed: ${del.error}`);
      else log.info(`apps:delete-release removed ${appId}/releases/${releaseKey}`);
      return del;
    },
  );

  // B-BRIDGE：应用启停。deploymentId 只从权威清单（listDeployedApps +
  // app.json）按 appId+releaseKey 反查，渲染层传来的 deploymentId 一概不信
  // ——与 apps:delete-release 同一防伪造姿态（见上方 resolveDeploymentIdForRelease）。
  // B-BACKEND 的 /api/app-start 若尚未落盘，此处先按契约写调用，集成阶段对齐。
  ipcMain.handle('apps:start', (_event, appId: string, releaseKey: string) =>
    controlDeployedApp('/api/app-start', appId, releaseKey),
  );
  ipcMain.handle('apps:stop', (_event, appId: string, releaseKey: string) =>
    controlDeployedApp('/api/app-stop', appId, releaseKey),
  );

  // 列出本应用名下正在运行的 daemon（deploymentId → pid），供 UI 显示
  // 「运行中」并阻止删除正在跑的版本。
  ipcMain.handle('apps:running', async () => {
    const res = await postToLocalExecutor('/api/app-status', {}, 5_000, 'GET');
    if (!res.reached || !res.ok) return {};
    return (res.body ?? {}) as Record<string, { pid?: number; running?: boolean }>;
  });

  // 读取应用日志（支持分页，从 fromLine 开始）
  ipcMain.handle('apps:log:read', (_event, logPath: string, fromLine: number = 0) => {
    // R13: logPath is renderer-supplied — constrain it to the allowed
    // domains (legitimate values come from apps:list: workDir/apps/...).
    const check = checkPathWithinDomains(logPath, getAllowedLogDomains());
    if (!check.ok) {
      log.warn(`apps:log:read rejected: ${sanitizeLogPath(logPath)} (${check.error})`);
      return { lines: [], totalLines: 0, error: check.error };
    }
    const target = check.resolvedPath!;
    // P2-2：域内文件名白名单。getAllowedLogDomains 把 workDir/apps 整树放开
    // 只证明**落点**合法，域内还有 manifest.yaml/.env/业务源码——全部可读就
    // 超出了「读应用日志」的授权面。合法可读文件与 resolveAppLogPath 的产物
    // 同源（app.log 及轮转副本，见 app-inventory.isAllowedAppLogBasename），
    // 对照 log:open-file 的 .log/.txt 白名单姿态。
    if (!isAllowedAppLogBasename(path.basename(target))) {
      log.warn(`apps:log:read rejected non-log file: ${sanitizeLogPath(logPath)}`);
      return { lines: [], totalLines: 0, error: '仅允许读取应用日志（app.log 及轮转副本）' };
    }
    if (!fs.existsSync(target)) return { lines: [], totalLines: 0, missing: true };
    // PERF-DSK-01：与 log:read 同因——AppsPage 每 2s 轮询，全量重读同样是
    // 平方级 I/O。复用同一套增量游标实现。
    return readLogIncremental(target, fromLine);
  });

  // 网络工具 ──────────────────────────────────────────
  // 无边框窗口控制
  ipcMain.handle('window:minimize', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    win?.minimize();
  });
  ipcMain.handle('window:get-state', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    return { maximized: win?.isMaximized() === true };
  });
  ipcMain.handle('window:toggle-maximize', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || !win.isResizable()) return { maximized: false };
    if (win.isMaximized()) win.unmaximize();
    else win.maximize();
    return { maximized: win.isMaximized() };
  });
  ipcMain.handle('window:close', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    win?.close();
  });


  // 与 executor-process 构造子进程 env 时的对外地址兜底同源（network-util），
  // 避免一处改了网卡筛选规则、另一处漂移。
  ipcMain.handle('network:local-ips', () => listLocalIPv4s());

  // L-BRIDGE：本地 Agent 工作台通道注册在独立文件；SEC-IPC-SENDER：必须传闸产物 ipcMain。
  registerLocalAgentIpcHandlers(ipcMain);

  // A-BRIDGE：连接中台高级操作 12 通道注册在独立文件（size-caps 只减不增）。
  registerAcfConsoleIpcHandlers();
  // C1（R361）：本机 personal 节点状态 / 重连（独立模块，避免棘轮文件加行）。
  registerPersonalNodeIpcHandlers();

}

/**
 * 回环调用本地 executor-node 的路由（用户报障：无法撤销部署）。
 *
 * 为什么必须经 executor 而不是桌面端直接删目录：`/api/app-uninstall` 会先停
 * 掉本应用名下的全部 daemon（同时扫 runningAppRoots 与 daemonSpecs），再删目录。
 * 缺这一步会导致「删了还在跑」或退避中的 daemon 被定时器重新拉起指向已删除
 * 的目录（见 executor-node/src/routes/deploy.ts::app-uninstall 注释）。
 *
 * 鉴权：executor-node 的 /api/* 走 verifyToken，需要 Bearer 令牌。桌面端持有
 * 的就是下发给孩子进程的那个共享令牌（与 executor-process 同源，走
 * getDecryptedToken —— 仅主进程可用，绝不过 IPC）。
 *
 * `reached=false` 专指「连不上/超时」（executor 没在监听），调用方据此判定
 * 可以安全回落本地删除；拿到 4xx/5xx 应答则**不**回落（executor 明确拒绝了）。
 */
/**
 * B-BRIDGE：应用启停的权威 deploymentId 解析 + executor 回环调用。
 *
 * 渲染层只能给出 appId+releaseKey（apps:list 的行标识）；真正的 deploymentId
 * 从磁盘权威清单反查，杜绝陈旧列表/重放停在"别的应用"上。先经 resolveReleaseDir
 * 做白名单+containment 校验，再经 resolveDeploymentIdForRelease 取 id（多条
 * 记录 id 不一致时该函数返回 null，fail-closed）。本地 token 只经
 * postToLocalExecutor 的 Bearer 头，绝不过 IPC。
 */
async function controlDeployedApp(
  routePath: '/api/app-start' | '/api/app-stop',
  appId: unknown,
  releaseKey: unknown,
): Promise<AppControlResult> {
  return controlApp({
    workDir: configStore.get('workDir') as string | undefined,
    listDeployedApps,
    resolveReleaseDir,
    resolveDeploymentIdForRelease,
    post: postToLocalExecutor,
    log,
  }, routePath, appId, releaseKey);
}

function postToLocalExecutor(
  routePath: string,
  body: unknown,
  timeoutMs: number,
  method: 'POST' | 'GET' = 'POST',
): Promise<{ ok: boolean; reached: boolean; status?: number; body?: unknown; error?: string }> {
  return new Promise((resolve) => {
    const port = configStore.get('executorPort') as number | undefined;
    if (!port || !Number.isFinite(port)) {
      resolve({ ok: false, reached: false, error: '未配置执行器端口' });
      return;
    }
    let token = '';
    try {
      token = configStore.getDecryptedToken();
    } catch {
      token = ''; // 解密失败：仍尝试无令牌请求，由 executor 侧 503/401 如实回报
    }
    const payload = method === 'GET' ? undefined : Buffer.from(JSON.stringify(body ?? {}), 'utf-8');
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: routePath,
        method,
        timeout: timeoutMs,
        headers: {
          ...(payload
            ? { 'Content-Type': 'application/json', 'Content-Length': String(payload.length) }
            : {}),
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
      },
      (res) => {
        let raw = '';
        res.setEncoding('utf-8');
        res.on('data', (chunk: string) => {
          // 上限防御：本地路由的应答体是诊断信息，不该有 MB 级响应。
          if (raw.length < 64 * 1024) raw += chunk;
        });
        res.on('end', () => {
          const status = res.statusCode ?? 0;
          let parsed: unknown = raw;
          try {
            parsed = JSON.parse(raw);
          } catch {
            /* 非 JSON 应答（如反代错误页）：原样返回文本 */
          }
          const ok = status >= 200 && status < 300;
          const errText =
            !ok && parsed && typeof parsed === 'object'
              ? ((parsed as { error?: string; message?: string }).error ??
                (parsed as { message?: string }).message)
              : undefined;
          resolve({
            ok,
            reached: true,
            status,
            body: parsed,
            error: ok ? undefined : (errText ?? `HTTP ${status}`),
          });
        });
      },
    );
    req.on('error', (err) => resolve({ ok: false, reached: false, error: err.message }));
    req.on('timeout', () => {
      req.destroy();
      // 超时算「没拿到应答」：executor 可能卡死，但**不**据此回落本地删除——
      // 卡死的 executor 里可能仍有活着的 daemon，绕过它会孤儿化进程。
      resolve({ ok: false, reached: true, error: `请求超时 (${timeoutMs}ms)` });
    });
    if (payload) req.write(payload);
    req.end();
  });
}

/**
 * 解析某次执行的日志文件绝对路径；找不到/不合法时返回 null。
 *
 * 从 `log:read` 抽出（本轮新增 `history:reveal-log` 复用同一套解析）——两处
 * 各写一遍必然漂移，而"日志在哪个文件"是**唯一事实**，漂移的后果是
 * 「能读到的日志定位不到、定位到的文件读不出」。
 *
 * 解析规则（原实现语义，逐条保留）：
 * · executionId 先过 `^[A-Za-z0-9_-]+$` 白名单（R13：渲染层可控，绝不允许
 *   携带 `../` 遍历）；
 * · NETOPT-C P2-2：不猜"今天+昨天"——执行器把日志钉死在**启动日**分片后，
 *   跨天长任务落在 logs/<启动日>/<id>.log，两天窗口必落空。故扫全部日期分片
 *   newest-first；
 * · NETOPT-D P2-2：只扫 `YYYY-MM-DD` 分片——flat 残留文件（UUID 类 id 半数
 *   以 a-f 开头）字典序倒排全排在日期之前，不过滤会让扫描窗被 flat 吃光、
 *   0 个日期分片被扫到（日志静默空白）；flat 由兜底路径单独负责；
 * · NETOPT-D P3-1：不设扫描条数上限（与 /api/logs 无截断口径对齐）——
 *   保留期调大后长任务日志仍可读；
 * · NETOPT-D P3-4：单候选域校验失败只跳过该候选，不让其他分片静默不可达；
 * · NETOPT-D P3-5：域校验在候选层逐次做（符号链接逃逸在命中文件上仍被拦下）。
 */
function resolveExecutionLogFile(executionId: string): string | null {
  if (!isValidExecutionId(executionId)) {
    log.warn(`log path rejected invalid executionId: ${JSON.stringify(executionId)}`);
    return null;
  }
  const workDir = configStore.get('workDir') as string | undefined;
  if (!workDir) return null;
  const logsBase = path.join(workDir, 'logs');
  if (!fs.existsSync(logsBase)) return null;

  const logDomains = getAllowedLogDomains();
  const dateDirs = (fs.readdirSync(logsBase) as string[])
    .filter((n: string) => /^\d{4}-\d{2}-\d{2}$/.test(n))
    .sort()
    .reverse();
  for (const dateDir of dateDirs) {
    const logFile = path.join(logsBase, dateDir, `${executionId}.log`);
    if (!fs.existsSync(logFile)) continue;
    const check = checkPathWithinDomains(logFile, logDomains);
    if (!check.ok) {
      log.warn(`log domain check failed, skipping candidate: ${logFile} (${check.error})`);
      continue;
    }
    return check.resolvedPath!;
  }

  const flat = path.join(logsBase, `${executionId}.log`);
  if (fs.existsSync(flat)) {
    const check = checkPathWithinDomains(flat, logDomains);
    if (check.ok) return check.resolvedPath!;
    log.warn(`log flat domain check failed: ${flat} (${check.error})`);
  }
  return null;
}

// ── 解释器下载源探测（ipc 'config:test-interpreter-source'）──────────────
// 与 Wizard.tsx 的 MIRROR_PYTHON_SOURCE 字面量保持一致（两侧各持一份，改动
// 必须同步）：渲染层选中「国内镜像」时把它写进 config.uvPythonInstallMirror，
// 这里用它做连通性探测。官方侧探测 releases 页（稳定、不随 uv 版本漂移）。
const INTERPRETER_SOURCE_OFFICIAL_URL =
  'https://github.com/astral-sh/python-build-standalone/releases/latest';
const INTERPRETER_SOURCE_MIRROR_URL =
  'https://registry.npmmirror.com/-/binary/python-build-standalone/';
const INTERPRETER_SOURCE_PROBE_TIMEOUT_MS = 6_000;

interface InterpreterSourceProbe {
  ok: boolean;
  ms: number;
  detail: string;
}

function probeInterpreterSource(url: string): Promise<InterpreterSourceProbe> {
  return new Promise((resolve) => {
    const startedAt = Date.now();
    const done = (ok: boolean, detail: string) =>
      resolve({ ok, ms: Date.now() - startedAt, detail });
    try {
      const parsed = new URL(url);
      const isHttps = parsed.protocol === 'https:';
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        done(false, `不支持的协议: ${parsed.protocol}`);
        return;
      }
      const transport = (isHttps ? https : http) as typeof http;
      const req = transport.get(
        {
          hostname: parsed.hostname,
          port: parsed.port || (isHttps ? 443 : 80),
          path: `${parsed.pathname}${parsed.search}`,
          timeout: INTERPRETER_SOURCE_PROBE_TIMEOUT_MS,
        },
        (res) => {
          // 任何 HTTP 应答（含 3xx/4xx）都证明「能连上」——本探测只回答
          // 连通性，不校验路径正确性（见 ipc 注册处的语义注释）。
          res.resume();
          done(true, `HTTP ${res.statusCode}`);
        },
      );
      req.on('error', (err) => done(false, err.message));
      req.on('timeout', () => {
        req.destroy();
        done(false, '连接超时');
      });
    } catch (err: unknown) {
      done(false, err instanceof Error ? err.message : String(err));
    }
  });
}

/**
 * PLAN-EXECUTOR-DESKTOP-UX 5.2：把**当前进程的现场**收成 buildDiagnosticReport
 * 的注入面。
 *
 * 与 buildDiagnosticReport 的分工是本文件的一贯口径（同 export-flows 的
 * 「纯函数层 / electron 接线层」划分）：所有碰 electron / process / fs 的读取
 * 都在这里，纯函数只管拼装与脱敏。因此 selftest 能直接驱动纯函数而不需要
 * 拉起 Electron。
 *
 * 三条降级纪律（诊断报告**绝不**因为某项读不到而失败）：
 *  · 探针（/health/live、admin-status）超时/拒绝 → 字段置 null，不抛；
 *  · statfs 在 Windows 某些盘符/网络盘会失败 → freeBytes/totalBytes 置 null；
 *  · 日志读取失败 → recentLogs 空数组。
 */
async function collectDiagnosticInputs(now: Date): Promise<DiagnosticInputs> {
  const cfg = configStore.getAll();
  const masked = configStore.getAllMasked() as unknown as Record<string, unknown>;
  const port = normalizeHeartbeatPort(cfg.executorPort);

  // ── 健康快照 ─────────────────────────────────────────────────────────
  // 本地 /health/live 是一次 2s 上限的实探（同 probeHealthLive 的既有口径）；
  // 中台注册判定走 fetchAdminRegistration（'unknown' = 旧 bundle 无该端点，
  // 不得据此断言失败，与 B-11 的向导预检同一语义）。
  const [localHealthLive, adminRegistration] = await Promise.all([
    executorProcess.isRunning() ? probeHealthLive(port, 2_000) : Promise.resolve(null),
    executorProcess.isRunning() ? fetchAdminRegistration(port, 2_000) : Promise.resolve('unknown'),
  ]);

  // ── 工作目录可写性 + 剩余空间 ────────────────────────────────────────
  const workDirPath = (cfg.workDir || '').trim();
  const workDir = workDirPath ? await probeWorkDir(workDirPath) : {};

  // ── 最近日志（桌面端自身当天日志的尾部）───────────────────────────────
  // 与 logs:getToday 同一真值源（userData/logs/executor-YYYY-MM-DD.log），
  // 但上限更小：报告是给人读的，200 行足够看出"最近在干什么"。
  let recentLogs: string[] = [];
  try {
    const logDir = path.join(app.getPath('userData'), 'logs');
    const fileName = `executor-${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}.log`;
    const filePath = path.join(logDir, fileName);
    if (fs.existsSync(filePath)) recentLogs = readLastLines(filePath, 200);
  } catch {
    /* 日志读不到不影响报告（诊断不能因为一个可选项失败而失败） */
  }

  return {
    now,
    runtime: {
      appVersion: app.getVersion(),
      electronVersion: process.versions.electron ?? '',
      nodeVersion: process.versions.node ?? '',
      chromeVersion: process.versions.chrome ?? '',
      osVersion: `${os.type()} ${os.version()}`.trim(),
      platform: process.platform,
      arch: process.arch,
      osRelease: os.release(),
      packaged: app.isPackaged,
      locale: app.getLocale(),
    },
    // 掩码读面（第一层脱敏）；buildDiagnosticReport 内部还有两层。
    config: masked,
    health: {
      executorStatus: executorProcess.getStatus(),
      executorRunning: executorProcess.isRunning(),
      // 未运行时不探测（避免给用户一个"离线"的假告警——执行器本来就没开）
      localHealthLive: localHealthLive ?? undefined,
      adminRegistration: adminRegistration ?? 'unknown',
      executorPort: port,
      adminApiUrl: cfg.adminApiUrl || undefined,
    },
    workDir,
    recentLogs,
    // 已知凭据真值：让自由文本（日志行/错误消息）里的 token 与 provider
    // apiKey 也被抹掉。P2-5：必须传**解密后**的明文——getAll() 的
    // executorToken 通常是 enc:ss: 信封，直接当 knownSecret 匹配不到日志里的
    // 明文；localAgentProviders[].apiKeyEnc 同理。解密失败由 helper 跳过。
    knownSecrets: collectDiagnosticKnownSecrets(cfg, decryptToken),
  };
}

/**
 * 工作目录探测：存在性 + 可写性 + 剩余空间。
 *
 * 可写性**不落盘**：委托 diag-probes.probeWorkDirWritable（access(W_OK) + isDirectory
 * 判定）。旧实现往用户 workDir 写 `.acf-diag-<pid>-<ts>.tmp` 再 unlink——每次刷新
 * 健康面板/导出诊断都在用户目录产生一次写事件（同步盘触发上传、审计目录留痕），
 * unlink 失败还留垃圾，与面板"纯展示、不新增采集"的声明相反。取舍（含 Windows
 * ACL 形态的已知误报方向）见该模块注释。任何异常都转成 probeError 文本回流，绝不抛。
 */
async function probeWorkDir(dir: string): Promise<DiagnosticWorkDirInfo> {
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
    // 不存在就是"不可写"——不是"未知"。用户要看到的是"目录不存在"。
    out.writable = false;
  }
  // statfs：Windows 上对非根盘/网络盘可能抛，失败保持 undefined（→ null）。
  try {
    const stats = await fs.promises.statfs(dir);
    // bavail = 非特权进程真正可用的块数（同 admin-api checkDisk 的口径）；
    // 用 bfree 会在保留块上系统性低估可用空间。
    out.freeBytes = Number(stats.bavail) * Number(stats.bsize);
    out.totalBytes = Number(stats.blocks) * Number(stats.bsize);
    if (!Number.isFinite(out.freeBytes) || out.freeBytes < 0) delete out.freeBytes;
    if (!Number.isFinite(out.totalBytes) || out.totalBytes <= 0) delete out.totalBytes;
  } catch {
    /* 空间读不到：字段留空（报告里显示 null），不影响其余段 */
  }
  return out;
}


/**
 * B-9/B-11：向导完成后的启动判定——等待"首个健康信号"，并做一次带共享令牌
 * 语义的注册预检。返回 null = 判定通过；字符串 = 回流导页内展示的错误。
 *
 * 判定口径：
 *  1) 本地 /health/live 至多等 WIZARD_START_HEALTH_TIMEOUT_MS（8s）——子进程
 *     秒退/端口被占时探针永远不会 200，超时即报"未通过健康检查"；
 *  2) 健康后再读一次 /health/admin-status：registration/heartbeatStatus 明确
 *     为 failed（executor-node 已被中台拒绝注册——典型是密钥不一致）时报错。
 *     'unknown'（旧 bundle 无该端点 / 中台尚未应答）不报错——预检只在拿到
 *     **确定性失败**时拦截，绝不因"暂时没消息"误伤慢启动的部署。
 */
const WIZARD_START_HEALTH_TIMEOUT_MS = 8_000;

async function waitForWizardStartVerdict(): Promise<string | null> {
  const port = normalizeHeartbeatPort(configStore.get('executorPort'));
  const healthy = await waitForExecutorHealthy(port, WIZARD_START_HEALTH_TIMEOUT_MS);
  if (!healthy) {
    return (
      `执行器在 ${Math.round(WIZARD_START_HEALTH_TIMEOUT_MS / 1000)} 秒内未通过本地健康检查（端口 ${port}）。` +
      '请检查端口是否被占用、工作目录是否可写；配置已保存，可稍后在状态页查看日志并手动启动'
    );
  }
  const registration = await fetchAdminRegistration(port, 5_000);
  if (registration === 'failed') {
    return (
      '执行器已启动，但注册预检未通过：中台拒绝了注册（常见原因：执行器密钥与平台 EXECUTOR_SECRET 不一致，' +
      '或平台地址不可达）。配置已保存，请修改后重试'
    );
  }
  return null;
}

/**
 * B-13：releases 保留期清扫的当前配置版入口（index.ts 启动后与部署成功的
 * 日志钩子都会调用）。在飞守卫避免部署日志连发行触发并发清扫；执行器不可达
 * /状态未知时 sweepAppReleases 内部保守放弃，失败只落日志——绝不影响主链。
 */
let sweepInFlight = false;

export async function sweepReleasesWithCurrentConfig(): Promise<void> {
  if (sweepInFlight) return;
  sweepInFlight = true;
  try {
    const workDir = configStore.get('workDir') as string | undefined;
    if (!workDir) return;
    const outcome = await sweepAppReleases({
      workDir,
      fetchRunningDeploymentIds: async () => {
        // 与 apps:delete-release 同一真值源：/api/app-status 的
        // `{deploymentId: {running}}` 视图；拿不到应答返回 null = 状态未知。
        const res = await postToLocalExecutor('/api/app-status', {}, 5_000, 'GET');
        if (!res.reached || !res.ok) return null;
        const table = (res.body ?? {}) as Record<string, { running?: boolean }>;
        return new Set(
          Object.entries(table)
            .filter(([, v]) => v?.running === true)
            .map(([id]) => id),
        );
      },
    });
    const deleted = outcome.apps.flatMap((a) => a.deleted);
    for (const a of outcome.apps) {
      for (const skipped of a.skipped) {
        log.info(`release retention: kept ${a.appId}/${skipped}`);
      }
    }
    if (deleted.length > 0) {
      log.info(`release retention: removed ${deleted.length} old release(s): ${deleted.join(', ')}`);
    }
    for (const err of outcome.errors) {
      log.warn(`release retention: ${err}`);
    }
  } catch (err) {
    log.warn(`release retention sweep failed: ${err instanceof Error ? err.message : String(err)}`);
  } finally {
    sweepInFlight = false;
  }
}
