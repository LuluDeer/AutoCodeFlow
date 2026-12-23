/**
 * R31 新增通道注册（从 ipc.ts 拆出，避免该文件越过 size-cap）：
 *   localAgent:gitWorktree / localAgent:openWorkspaceFileExternal /
 *   settings:storageUsage / settings:clearCache
 *
 * 仍由 ipc.ts 把 createGuardedIpcMain 产出的 GuardedIpcMain 传入；信任根、
 * 写开关与统一信封沿用 ipc.ts 注入的同一份实现（不新增第二套语义）。
 */
import * as path from 'node:path';
import { shell } from 'electron';
import type { GuardedIpcMain } from '../ipc-sender-guard';
import log from '../logger';
import { ConfigStore } from '../config-store';
import { resolveInterpretersDir } from '../uv-paths';
import { GitWriteError } from './git-write';
import { gitWorktreeFromIpc, type GitWorktreeAudit } from './git-worktree';
import { cleanLocalStorageCache, scanLocalStorageUsage, type StorageUsageDeps } from './storage-usage';
import { openWorkspaceFileExternal } from './workspace-open-external';
import { localAgentService } from './service';
import type { SettingsBridgeEnvelope } from './settings-resources';

type LocalAgentResponse<T> = { ok: true; data: T } | { ok: false; error: string };

export interface R31IpcDeps {
  resolveWorkspaceRoot: (sessionId: string) => Promise<string>;
  isWriteEnabled: () => boolean;
  bridgeEvents: () => void;
  localAgentCall: <T>(channel: string, fn: () => Promise<T> | T) => Promise<LocalAgentResponse<T>>;
  settingsCall: <T>(channel: string, fn: () => Promise<SettingsBridgeEnvelope<T>>) => Promise<SettingsBridgeEnvelope<T>>;
  errorText: (error: unknown) => string;
}

/**
 * R31：本地数据占用 / 缓存清理 deps。路径事实源与 ConfigStore / uv-paths 对齐：
 * userDataDir 取 ConfigStore.configFilePath() 的 dirname；workDir / interpretersDir
 * 读当前配置（缺省由 storage-usage.ts 回落）。配置读取失败返回 null → settings_unavailable。
 */
function storageUsageDeps(): StorageUsageDeps | null {
  try {
    const cfg = new ConfigStore();
    const userDataDir = path.dirname(ConfigStore.configFilePath());
    const workDir = typeof cfg.get('workDir') === 'string' ? String(cfg.get('workDir')).trim() : '';
    return {
      userDataDir,
      ...(workDir ? { workDir } : {}),
      interpretersDir: resolveInterpretersDir(cfg.get('uvPythonInstallDir'), userDataDir),
    };
  } catch { return null; }
}

/**
 * R31：service.ts 的 recordGitWorktreeAudit 由 lead 单独落盘（本轮并行 lane 正在
 * 编辑该文件，本切片不得触碰）。方法未就绪时抛错，由 git-worktree.ts 记
 * auditOk=false（git 已成功不回滚）；补丁应用后自动走真实审计。
 */
async function recordGitWorktreeAudit(sessionId: string, audit: GitWorktreeAudit): Promise<{ stepId: string; seq?: number }> {
  const service = localAgentService as typeof localAgentService & {
    recordGitWorktreeAudit?: (id: string, audit: GitWorktreeAudit) => Promise<{ stepId: string; seq?: number }>;
  };
  if (typeof service.recordGitWorktreeAudit !== 'function') throw new Error('Git worktree 审计服务未就绪');
  return service.recordGitWorktreeAudit(sessionId, audit);
}

/**
 * R31：Git worktree（list / create / remove）。与 gitWrite 同构：信任根只由
 * resolveIpcWorkspaceRoot({sessionId}) 取；输入不接受 renderer 自报 root。
 */
function registerGitWorktreeIpcHandler(ipcMain: GuardedIpcMain, deps: R31IpcDeps): void {
  ipcMain.handle('localAgent:gitWorktree', async (_event, input: unknown) => {
    deps.bridgeEvents();
    try {
      return {
        ok: true as const,
        data: await gitWorktreeFromIpc(input, {
          resolveWorkspaceRoot: (sessionId) => deps.resolveWorkspaceRoot(sessionId),
          recordAudit: (sessionId, audit) => recordGitWorktreeAudit(sessionId, audit),
          isWriteEnabled: () => deps.isWriteEnabled(),
          log: (message) => log.warn(`localAgent:gitWorktree ${message}`),
        }),
      };
    } catch (error) {
      const message = error instanceof GitWriteError ? error.clientMessage : deps.errorText(error);
      log.warn(`localAgent:gitWorktree failed: ${message}`);
      return { ok: false as const, error: message };
    }
  });
}

/** R31：本地数据占用扫描（只读）与明确缓存目录清理（仅 caches）。 */
function registerStorageUsageIpcHandlers(ipcMain: GuardedIpcMain, deps: R31IpcDeps): void {
  ipcMain.handle('settings:storageUsage', () => deps.settingsCall('storageUsage', async () => {
    const usageDeps = storageUsageDeps();
    return usageDeps
      ? { ok: true as const, data: await scanLocalStorageUsage(usageDeps) }
      : { ok: false as const, error: 'settings_unavailable' };
  }));
  ipcMain.handle('settings:clearCache', () => deps.settingsCall('clearCache', async () => {
    const usageDeps = storageUsageDeps();
    return usageDeps
      ? { ok: true as const, data: await cleanLocalStorageCache(usageDeps) }
      : { ok: false as const, error: 'settings_unavailable' };
  }));
}

export function registerR31IpcHandlers(ipcMain: GuardedIpcMain, deps: R31IpcDeps): void {
  registerGitWorktreeIpcHandler(ipcMain, deps);
  registerStorageUsageIpcHandlers(ipcMain, deps);
  // R31：用系统默认应用打开工作区普通文件。只传 sessionId + 相对路径；
  // containment / 后缀黑名单 / realpath 全在 workspace-open-external.ts。
  ipcMain.handle('localAgent:openWorkspaceFileExternal', (_event, input: unknown) =>
    deps.localAgentCall('openWorkspaceFileExternal', () => openWorkspaceFileExternal(input, {
      resolveWorkspaceRoot: deps.resolveWorkspaceRoot,
      openPath: (target) => shell.openPath(target),
      log: (message) => log.warn(message),
    })),
  );
}
