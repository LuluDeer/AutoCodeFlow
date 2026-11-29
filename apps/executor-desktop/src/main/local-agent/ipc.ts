/**
 * L-BRIDGE：本地 Agent 工作台 ipcMain 注册（契约 §2 全 10 通道 + 单向事件）。
 *
 * 为什么独立成文件：`ipc-handlers.ts` 是 size-caps 基线里「只减不增」的巨型文件，
 * 把 localAgent 的辅助函数 + 10 个 handler 塞进去会让非注释行/最长函数体越界。
 * 这里收拢全部本地 agent 通道，由 `registerIpcHandlers()` 调一行接入。
 *
 * 安全纪律：
 *  - 主进程是唯一能拿完整 workspaceRoot / apiKey 的地方；返回 renderer 前由
 *    preload 再做字段白名单投影，这里只保证错误信息不携带凭据/绝对路径。
 *  - 错误文案一旦命中敏感模式即回落稳定错误码，绝不赌脱敏残留。
 */
import * as path from 'node:path';
import { dialog, ipcMain, BrowserWindow } from 'electron';
import log from '../logger';
import { localAgentService } from './service';
import { connectionService } from './connection';
import { listWorkspaceFiles, readWorkspaceFile } from './workspace';

type LocalAgentResponse<T> = { ok: true; data: T } | { ok: false; error: string };
type LocalAgentProviderConfigLike = {
  kind: 'openai-compatible';
  baseUrl: string;
  apiKey?: string;
  model: string;
  temperature?: number;
  maxTokens?: number;
};

let localAgentEventsBridged = false;

function bridgeLocalAgentEvents(): void {
  if (localAgentEventsBridged) return;
  localAgentEventsBridged = true;
  localAgentService.subscribe((event) => {
    const payload = { sessionId: event.sessionId, type: event.type, session: event.session };
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) win.webContents.send('localAgent:event', payload);
    }
  });
}

function localAgentErrorText(error: unknown): string {
  const raw = typeof error === 'string' ? error : error instanceof Error ? error.message : '';
  if (!raw) return 'local_agent_failed';
  const redacted = raw
    .replace(/(api[_-]?key|token|secret|password|authorization|credential|path|file|workspace|cwd)\s*[:=]?\s*[^\s,;}]+/gi, '$1=[redacted]')
    .replace(/(sk-|ghp_|github_pat_|eyJ)[A-Za-z0-9._~+/=-]{8,}/gi, '[redacted]')
    .split(/(\s+)/)
    .map((part) => (
      part.startsWith('/') ||
      (part.length >= 3 && part[1] === ':' && (part[2] === '/' || part[2] === '\\'))
        ? '[path]'
        : part
    ))
    .join('');
  return redacted === raw ? redacted.slice(0, 240) : 'local_agent_failed';
}

function localAgentString(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 1024 * 1024) {
    throw new Error(`invalid ${field}`);
  }
  return value;
}

function localAgentRecord(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('invalid input');
  }
  return value as Record<string, unknown>;
}

/**
 * workspaceRoot 解析：优先会话记录（权威），renderer 可传 root/workspaceRoot
 * 但必须 resolve 后一致；无 sessionId 时直接用传入的绝对路径（bridge 形状）。
 */
async function resolveIpcWorkspaceRoot(value: unknown): Promise<string> {
  const input: Record<string, unknown> = typeof value === 'string'
    ? { workspaceRoot: value }
    : localAgentRecord(value);
  const sessionId = typeof input.sessionId === 'string' && input.sessionId ? input.sessionId : '';
  const rawRoot = [input.workspaceRoot, input.root]
    .find((v): v is string => typeof v === 'string' && v.trim().length > 0);
  if (sessionId) {
    const session = await localAgentService.getSession(sessionId);
    if (!session?.workspaceRoot) throw new Error('invalid session');
    if (rawRoot && path.resolve(rawRoot) !== path.resolve(session.workspaceRoot)) {
      throw new Error('workspaceRoot mismatch');
    }
    return session.workspaceRoot;
  }
  if (!rawRoot) throw new Error('invalid workspaceRoot');
  return rawRoot;
}

function localAgentStringList(
  value: unknown,
  field: string,
  maxItems = 50,
  maxLength = 20_000,
): string[] {
  if (!Array.isArray(value)) throw new Error(`invalid ${field}`);
  return value.slice(0, maxItems).map((item) => localAgentString(item, field).slice(0, maxLength));
}

function localAgentProviderConfig(value: unknown): LocalAgentProviderConfigLike {
  const cfg = localAgentRecord(value);
  const config: LocalAgentProviderConfigLike = {
    kind: 'openai-compatible',
    baseUrl: localAgentString(cfg.baseUrl, 'baseUrl'),
    model: localAgentString(cfg.model, 'model'),
  };
  if (typeof cfg.apiKey === 'string' && cfg.apiKey.length <= 4096) config.apiKey = cfg.apiKey;
  if (typeof cfg.temperature === 'number' && Number.isFinite(cfg.temperature)) config.temperature = cfg.temperature;
  if (typeof cfg.maxTokens === 'number' && Number.isFinite(cfg.maxTokens)) config.maxTokens = cfg.maxTokens;
  return config;
}

async function localAgentCall<T>(
  channel: string,
  fn: () => Promise<T> | T,
): Promise<LocalAgentResponse<T>> {
  try {
    // 惰性订阅：首次用到 localAgent 能力时才实例化 service/ConfigStore，
    // 订阅先于 fn，首轮事件不丢。
    bridgeLocalAgentEvents();
    return { ok: true, data: await fn() };
  } catch (error) {
    const message = localAgentErrorText(error);
    log.warn(`localAgent:${channel} failed: ${message}`);
    return { ok: false, error: message };
  }
}

/** 从 registerIpcHandlers() 调用一次。无副作用直到首个 localAgent:* 调用到达。 */
export function registerLocalAgentIpcHandlers(): void {
  ipcMain.handle('localAgent:listSessions', () =>
    localAgentCall('listSessions', () => localAgentService.listSessions()),
  );

  ipcMain.handle('localAgent:listSessionsWithDeleted', (_event, includeDeleted: unknown) =>
    localAgentCall('listSessionsWithDeleted', () =>
      localAgentService.listSessions({ includeDeleted: includeDeleted === true }),
    ),
  );

  ipcMain.handle('localAgent:getSession', (_event, id: unknown) =>
    localAgentCall('getSession', () => localAgentService.getSession(localAgentString(id, 'id'))),
  );

  ipcMain.handle('localAgent:createSession', (_event, input: unknown) => {
    const value = localAgentRecord(input);
    return localAgentCall('createSession', () =>
      localAgentService.createSession({
        goal: localAgentString(value.goal, 'goal'),
        workspaceRoot: localAgentString(value.workspaceRoot, 'workspaceRoot'),
        model: localAgentString(value.model, 'model'),
      }),
    );
  });

  ipcMain.handle('localAgent:sendMessage', (_event, input: unknown) => {
    const value = localAgentRecord(input);
    return localAgentCall('sendMessage', () =>
      localAgentService.sendMessage({
        id: localAgentString(value.id, 'id'),
        message: localAgentString(value.message, 'message'),
        ...(value.injectedMessages !== undefined
          ? { injectedMessages: localAgentStringList(value.injectedMessages, 'injectedMessages') }
          : {}),
      }),
    );
  });

  ipcMain.handle('localAgent:cancel', (_event, id: unknown) =>
    localAgentCall('cancel', () => localAgentService.cancel(localAgentString(id, 'id'))),
  );

  ipcMain.handle('localAgent:decideApproval', (_event, input: unknown) => {
    const value = localAgentRecord(input);
    const decision = value.decision === 'grant' || value.decision === 'deny' ? value.decision : 'deny';
    const scope = value.scope === 'once' || value.scope === 'session' || value.scope === 'workspace'
      ? value.scope
      : undefined;
    return localAgentCall('decideApproval', () =>
      localAgentService.decideApproval({
        id: localAgentString(value.id, 'id'),
        key: localAgentString(value.key, 'key'),
        decision,
        ...(scope ? { scope } : {}),
        ...(typeof value.reason === 'string' ? { reason: value.reason.slice(0, 2_000) } : {}),
      }),
    );
  });

  ipcMain.handle('localAgent:deleteSession', (_event, id: unknown) =>
    localAgentCall('deleteSession', () => localAgentService.deleteSession(localAgentString(id, 'id'))),
  );

  // 会话生命周期：重命名 / 软删 / 恢复 / 彻底删除 / 导出备份。
  ipcMain.handle('localAgent:renameSession', (_event, input: unknown) => {
    const value = localAgentRecord(input);
    return localAgentCall('renameSession', () =>
      localAgentService.renameSession(localAgentString(value.id, 'id'), localAgentString(value.title, 'title').slice(0, 200)),
    );
  });
  ipcMain.handle('localAgent:softDeleteSession', (_event, id: unknown) =>
    localAgentCall('softDeleteSession', () => localAgentService.softDeleteSession(localAgentString(id, 'id'))),
  );
  ipcMain.handle('localAgent:restoreSession', (_event, id: unknown) =>
    localAgentCall('restoreSession', () => localAgentService.restoreSession(localAgentString(id, 'id'))),
  );
  ipcMain.handle('localAgent:purgeSession', (_event, id: unknown) =>
    localAgentCall('purgeSession', () => localAgentService.purgeSession(localAgentString(id, 'id'))),
  );
  ipcMain.handle('localAgent:exportSession', (_event, id: unknown) =>
    localAgentCall('exportSession', () => localAgentService.exportSession(localAgentString(id, 'id'))),
  );

  ipcMain.handle('localAgent:getProviders', () =>
    localAgentCall('getProviders', () => localAgentService.getProviders()),
  );

  ipcMain.handle('localAgent:saveProvider', (_event, input: unknown) => {
    const value = localAgentRecord(input);
    return localAgentCall('saveProvider', () =>
      localAgentService.saveProvider({
        id: localAgentString(value.id, 'id'),
        config: localAgentProviderConfig(value.config),
      }),
    );
  });

  ipcMain.handle('localAgent:listWorkspaceFiles', (_event, input: unknown) =>
    localAgentCall('listWorkspaceFiles', async () => {
      const root = await resolveIpcWorkspaceRoot(input);
      return listWorkspaceFiles(root);
    }),
  );

  ipcMain.handle('localAgent:readWorkspaceFile', (_event, input: unknown) =>
    localAgentCall('readWorkspaceFile', async () => {
      const value = localAgentRecord(input);
      const root = await resolveIpcWorkspaceRoot(value);
      const relPath = value.relPath ?? value.path;
      return readWorkspaceFile(root, localAgentString(relPath, 'relPath'));
    }),
  );

  ipcMain.handle('localAgent:pickWorkspace', () =>
    localAgentCall('pickWorkspace', async () => {
      const parent = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0] ?? null;
      const options = { title: '选择本地工作目录', properties: ['openDirectory' as const] };
      const result = parent
        ? await dialog.showOpenDialog(parent, options)
        : await dialog.showOpenDialog(options);
      return {
        path: result.canceled || result.filePaths.length === 0 ? null : result.filePaths[0],
      };
    }),
  );

  // 中台连接：真实探活 / 断连原因 / 本机程序只读列举。
  ipcMain.handle('localAgent:getConnectionStatus', () =>
    localAgentCall('getConnectionStatus', () => connectionService().getStatus()),
  );

  ipcMain.handle('localAgent:probeConnection', () =>
    localAgentCall('probeConnection', () => connectionService().probe()),
  );

  ipcMain.handle('localAgent:listLocalPrograms', () =>
    localAgentCall('listLocalPrograms', () => connectionService().listPrograms()),
  );
}
