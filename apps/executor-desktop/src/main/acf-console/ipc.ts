/**
 * A-BRIDGE：连接中台高级操作（用户 JWT 管理面）ipcMain 注册段。
 *
 * 独立成文件的原因与 local-agent/ipc.ts / workbench-ipc.ts 相同：
 * `ipc-handlers.ts` 是 size-caps「只减不增」的棘轮文件，新增 12 个 handler
 * 会把非注释行基线顶穿。接线只在 registerIpcHandlers() 里加一行
 * `registerAcfConsoleIpcHandlers()`。
 *
 * 安全纪律：
 *  1. 所有 channel 过 createGuardedIpcMain 的 sender URL 闸（策略与
 *     ipc-handlers.ts 同源：Vite dev server + renderer/index.html），
 *     独立 partition 的 workbench 窗口发来的 acfConsole:* 一律被拒。
 *  2. 本文件**从不接触 token**：登录/刷新/用户 Bearer 全在 auth.ts 内存态
 *     + safeStorage 落盘；operations.ts 从那里取 session 发请求。
 *  3. 渲染层的 login payload 只收 username/password；**刻意忽略 baseUrl**
 *     ——所有请求 URL 只能来自 ConfigStore.adminApiUrl（A 契约硬约束），
 *     防止页面把凭据导向任意 host。
 *  4. 每个 handler 返回统一包络 {ok:true,data} | {ok:false,error}；错误串
 *     经 scrubError 脱敏（Bearer/JWT/密码键值对一律替换成稳定占位），
 *     任何异常都不把原始 Error.message 透给渲染层。
 *  5. getSession 的 data 再过一次字段白名单，恒只有
 *     username/role/expiresAt/authenticated，绝无 token 原文。
 */
import { ipcMain as electronIpcMain } from 'electron';
import { createGuardedIpcMain } from '../ipc-sender-guard';
import { resolveRendererIndex } from '../window-manager';
import { duringWorkbenchConsoleAuthTransition } from '../workbench-ipc';
import log from '../logger';
import { login, logout, getSessionView } from './auth';
import { notifyPersonalNodeLogin, notifyPersonalNodeLogout } from '../personal-node/manager';
import type { AcfResult, AcfSessionView } from './types';
import {
  listPendingApprovals,
  decideApproval,
  listSopDrafts,
  publishSop,
  assignSop,
  listExecutors,
  listProjects,
  getSystemConfig,
  testConnection,
  registerForUser,
  listMyExecutors,
  listMyNodes,
  requestBinding,
} from './operations';
import { registerEmployeeIpcHandlers } from './employee-ipc';
import { registerEmployeeArtifactIpcHandlers } from './employee-artifact-ipc';
import { registerEmployeeAttentionIpcHandlers } from './employee-attention-wiring';
import { registerEmployeeStreamIpcHandlers } from './employee-stream-ipc';
import { registerEmployeeLocalFileAccessIpcHandlers } from './employee-local-file-access';
import { registerEmployeeLocalFileExcerptIpcHandlers } from './employee-local-file-excerpt';
import { registerEmployeeLocalDirectoryAccessIpcHandlers } from './employee-local-directory-access';
import { registerEmployeeSessionSearchIpcHandlers } from './employee-session-search';
import { registerEmployeeSessionArchiveIpcHandlers } from './employee-session-archive';
import { registerEmployeeSessionApprovalsIpcHandlers } from './employee-session-approvals';
import { registerEmployeeSessionTitleIpcHandlers } from './employee-session-title';
import { registerEmployeeWindowIpcHandlers } from './employee-window-ipc';
import { registerEmployeeSessionFactsIpcHandlers } from './employee-session-facts';
import { registerEmployeeNotificationSeenIpcHandlers } from './employee-notification-seen-ipc';
import { getEmployeeWindowOpener } from './deps';
import { registerEmployeeAuditIpcHandlers } from './employee-audit';
import { registerEmployeeWorkScheduleIpcHandlers } from './employee-work-schedule';
import { registerDiagnosticsBundleIpcHandlers } from '../diagnostics-ipc';
import { registerEmployeeNotificationFeedIpcHandlers } from './employee-notification-feed';
import { registerEmployeeTaskBoardWriteIpcHandlers } from './employee-taskboard-write';
import { registerGlobalShortcutIpcHandlers } from '../global-shortcut-ipc';
import { registerEmployeeLocalExecutionIpcHandlers } from './employee-local-execution';
import { registerEmployeeSessionCacheIpcHandlers } from './employee-session-cache';
import { registerKbFolderSyncIpc } from './kb-folder-sync-ipc';
import { stopAllEmployeeStreamSubscriptions } from './employee-stream';

/** 过 IPC 的统一包络（与 A-CORE 的 AcfResult 同形，但错误串额外脱敏）。 */
type AcfIpcResult<T> = { ok: true; data: T } | { ok: false; error: string };

/** 敏感串一律替换为稳定占位，长度封顶 300——错误文案不得成为 token 泄露面。 */
function scrubError(value: unknown): string {
  const raw =
    value instanceof Error
      ? value.message
      : typeof value === 'string'
        ? value
        : 'acf_console_failed';
  const scrubbed = raw
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, '$1[redacted]')
    .replace(/eyJ[A-Za-z0-9._~+/=-]{8,}/g, '[redacted]')
    .replace(
      /(password|passwd|secret|token|refresh[_-]?token|access[_-]?key|api[_-]?key|authorization)\s*[:=]\s*[^\s,;}]+/gi,
      '$1=[redacted]',
    )
    .slice(0, 300);
  return scrubbed || 'acf_console_failed';
}

function acfRecord(input: unknown): Record<string, unknown> {
  return input !== null && typeof input === 'object' && !Array.isArray(input)
    ? (input as Record<string, unknown>)
    : {};
}

function acfText(value: unknown, max = 256): string {
  return typeof value === 'string' && value.length > 0 && value.length <= max
    ? value
    : '';
}

/** 字符串数组白名单：限条数 + 逐项 acfText + 去空。 */
function acfStringArray(value: unknown, maxItems: number, maxLen: number): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value.slice(0, maxItems)) {
    const clean = acfText(item, maxLen);
    if (clean) out.push(clean);
  }
  return out;
}

/** 把 AcfResult 归一到 IPC 包络——错误串二次脱敏，异常一律 fail-closed。 */
async function acfCall<T>(fn: () => Promise<AcfResult<T>>): Promise<AcfIpcResult<T>> {
  try {
    const result = await fn();
    return result.ok
      ? { ok: true, data: result.data }
      : { ok: false, error: scrubError(result.error) };
  } catch (err) {
    return { ok: false, error: scrubError(err) };
  }
}

/** void 型门面（logout）走这条，返回 data:null 保持包络同形。 */
async function acfVoid(fn: () => Promise<void>): Promise<AcfIpcResult<null>> {
  try {
    await fn();
    return { ok: true, data: null };
  } catch (err) {
    return { ok: false, error: scrubError(err) };
  }
}

/** 会话字段白名单：即使 auth.ts 未来多挂字段，过桥的恒只有这四枚。 */
function projectSession(raw: AcfSessionView | null): AcfSessionView | null {
  if (raw === null) return null;
  return {
    username: acfText(raw.username, 256),
    role: acfText(raw.role, 128),
    expiresAt:
      typeof raw.expiresAt === 'number' && Number.isFinite(raw.expiresAt)
        ? raw.expiresAt
        : 0,
    authenticated: raw.authenticated === true,
  };
}

export function registerAcfConsoleIpcHandlers(): void {
  // 与 ipc-handlers.ts::ipcMain 完全同源的 sender 策略；独立 wrapper 只绑
  // acfConsole:*，不重复包裹那边的 43 个 channel。
  const acfIpc = createGuardedIpcMain(electronIpcMain, {
    policy: () => {
      try {
        return {
          devServerUrl: process.env.VITE_DEV_SERVER_URL ?? null,
          rendererIndexPath: resolveRendererIndex(),
        };
      } catch {
        return {}; // fail-closed：拿不到策略时不放行任何 sender
      }
    },
    log,
  });

  acfIpc.handle('acfConsole:login', async (_event, input: unknown) => {
    const value = acfRecord(input);
    const username = acfText(value.username, 256);
    const password = acfText(value.password, 1024);
    if (!username || !password) {
      return { ok: false, error: 'invalid login payload' };
    }
    // baseUrl 刻意不取渲染层值：URL 只能来自 ConfigStore.adminApiUrl。
    const result = await duringWorkbenchConsoleAuthTransition(() => acfCall(() => login({ username, password })));
    // C1：登录成功后确保本机注册为 personal 节点并开始心跳。生命周期内部
    // 吞掉所有异常——节点绑定失败绝不能让「登录成功」变成失败。
    if (result.ok) void notifyPersonalNodeLogin();
    return result;
  });

  acfIpc.handle('acfConsole:logout', async () => {
    return duringWorkbenchConsoleAuthTransition(async () => {
      stopAllEmployeeStreamSubscriptions();
      // C1：先下线本机节点（best-effort），再清会话；下线请求仍需要 Bearer。
      await notifyPersonalNodeLogout();
      return acfVoid(() => logout());
    });
  });

  acfIpc.handle('acfConsole:getSession', async () => {
    try {
      return { ok: true, data: projectSession(await getSessionView()) };
    } catch (err) {
      return { ok: false, error: scrubError(err) };
    }
  });

  acfIpc.handle('acfConsole:listPendingApprovals', async (_event, limit: unknown) => {
    const parsed =
      typeof limit === 'number' && Number.isFinite(limit)
        ? Math.min(200, Math.max(1, Math.trunc(limit)))
        : undefined;
    return acfCall(() => listPendingApprovals(parsed));
  });

  acfIpc.handle('acfConsole:decideApproval', async (_event, input: unknown) => {
    const value = acfRecord(input);
    const sessionId = acfText(value.sessionId, 256);
    const key = acfText(value.key, 256);
    const decision =
      value.decision === 'grant' || value.decision === 'deny' ? value.decision : null;
    if (!sessionId || !key || !decision) {
      return { ok: false, error: 'invalid approval payload' };
    }
    // lead 裁决：reason 随 deny POST body 落库，A-CORE 已补第 4 参数。
    const reason = acfText(value.reason, 2048) || undefined;
    return acfCall(() => decideApproval(sessionId, key, decision, reason));
  });

  acfIpc.handle('acfConsole:listSopDrafts', () => acfCall(() => listSopDrafts()));

  acfIpc.handle('acfConsole:publishSop', async (_event, input: unknown) => {
    const value = acfRecord(input);
    const id = acfText(value.id, 256);
    if (!id) return { ok: false, error: 'invalid sop id' };
    const bump =
      value.bump === true || value.bump === false
        ? value.bump
        : value.bump === 'patch' || value.bump === 'minor' || value.bump === 'major'
          ? value.bump
          : undefined;
    const changelog =
      value.changelog === undefined ? undefined : acfText(value.changelog, 4096);
    return acfCall(() => publishSop(id, bump, changelog));
  });

  acfIpc.handle('acfConsole:assignSop', async (_event, input: unknown) => {
    const value = acfRecord(input);
    const id = acfText(value.id, 256);
    if (!id) return { ok: false, error: 'invalid sop id' };
    const payload: {
      version?: string;
      executorId?: string;
      executorAddress?: string;
    } = {};
    const version = acfText(value.version, 128);
    const executorId = acfText(value.executorId, 256);
    const executorAddress = acfText(value.executorAddress, 512);
    if (version) payload.version = version;
    if (executorId) payload.executorId = executorId;
    if (executorAddress) payload.executorAddress = executorAddress;
    return acfCall(() => assignSop(id, payload));
  });

  acfIpc.handle('acfConsole:listExecutors', () => acfCall(() => listExecutors()));

  acfIpc.handle('acfConsole:listProjects', () => acfCall(() => listProjects()));

  acfIpc.handle('acfConsole:getSystemConfig', async (_event, key: unknown) => {
    const configKey = acfText(key, 256);
    if (!configKey) return { ok: false, error: 'invalid config key' };
    return acfCall(() => getSystemConfig(configKey));
  });

  acfIpc.handle('acfConsole:testConnection', () => acfCall(() => testConnection()));

  // D3 设备能力：三个字面量 channel（R102 要求 channel 字面量，禁用通用 call 转发）。
  acfIpc.handle('acfConsole:registerForUser', async (_event, input: unknown) => {
    const value = acfRecord(input);
    // source 刻意不取渲染层值：登录注册恒为 login，绑定语义由服务端决定。
    const payload: {
      appName: string;
      address: string;
      deviceFingerprint?: string;
      type?: string;
      version?: string;
      capabilities?: string[];
      runtime?: string[];
    } = {
      appName: acfText(value.appName, 200),
      address: acfText(value.address, 500),
    };
    if (!payload.appName || !payload.address) {
      return { ok: false, error: 'invalid register-for-user payload' };
    }
    const fingerprint = acfText(value.deviceFingerprint, 200);
    if (fingerprint) payload.deviceFingerprint = fingerprint;
    const type = acfText(value.type, 120);
    if (type) payload.type = type;
    const version = acfText(value.version, 120);
    if (version) payload.version = version;
    const capabilities = acfStringArray(value.capabilities, 40, 120);
    if (capabilities.length) payload.capabilities = capabilities;
    const runtime = acfStringArray(value.runtime, 40, 120);
    if (runtime.length) payload.runtime = runtime;
    return acfCall(() => registerForUser(payload));
  });

  acfIpc.handle('acfConsole:listMyExecutors', () => acfCall(() => listMyExecutors()));
  acfIpc.handle('acfConsole:listMyNodes', () => acfCall(() => listMyNodes()));

  acfIpc.handle('acfConsole:requestBinding', async (_event, input: unknown) => {
    const value = acfRecord(input);
    const executorId = acfText(value.executorId, 120);
    if (!executorId) return { ok: false, error: 'invalid executor id' };
    return acfCall(() => requestBinding(executorId));
  });

  // 员工相关 channel（startEmployeeSession + 数字员工数据面）抽到
  // employee-ipc.ts：同一 guarded ipcMain（sender guard 不变）、同一
  // acfCall/acfRecord/acfText 归一与脱敏包络，字面量 channel 名不变。
  registerEmployeeIpcHandlers(acfIpc, { acfCall, acfRecord, acfText });
  registerEmployeeArtifactIpcHandlers(acfIpc);
  registerEmployeeAttentionIpcHandlers(acfIpc);
  registerEmployeeStreamIpcHandlers(acfIpc);
  registerEmployeeLocalFileAccessIpcHandlers(acfIpc);
  registerEmployeeLocalFileExcerptIpcHandlers(acfIpc);
  registerEmployeeLocalDirectoryAccessIpcHandlers(acfIpc);
  registerEmployeeSessionSearchIpcHandlers(acfIpc);
  registerEmployeeSessionArchiveIpcHandlers(acfIpc);
  registerEmployeeSessionApprovalsIpcHandlers(acfIpc);
  registerEmployeeSessionTitleIpcHandlers(acfIpc);
  // W32：会话三条只读事实（队列成因 / 折叠账本 / 交付物分组）。
  registerEmployeeSessionFactsIpcHandlers(acfIpc);
  // C12：独立窗口入口（窗口层从 deps 注入缝取，不反向 import window-manager）。
  registerEmployeeWindowIpcHandlers(acfIpc, {
    openEmployeeSessionWindow: (input: unknown) =>
      getEmployeeWindowOpener()?.(input) ?? { action: 'rejected', reason: 'create-failed' },
  });
  // C8：通知已读水位（主进程单一存储 + 变更广播，两窗口同水位）。
  registerEmployeeNotificationSeenIpcHandlers(acfIpc);
  registerEmployeeAuditIpcHandlers(acfIpc);
  registerEmployeeWorkScheduleIpcHandlers(acfIpc);
  registerDiagnosticsBundleIpcHandlers(acfIpc);
  registerEmployeeNotificationFeedIpcHandlers(acfIpc);
  registerEmployeeTaskBoardWriteIpcHandlers(acfIpc);
  registerGlobalShortcutIpcHandlers(acfIpc);
  registerEmployeeLocalExecutionIpcHandlers(acfIpc);
  registerEmployeeSessionCacheIpcHandlers(acfIpc);
  // W42 DESK-3：本机文件夹 → 知识库同步（5 条 acfConsole:kbSync* channel）。
  registerKbFolderSyncIpc(acfIpc);
}
