/**
 * Dev-only stateful, schema-accurate browser preview mock for `window.electronAPI`.
 * Only loaded when `import.meta.env.DEV && !window.electronAPI` (dead-code eliminated in prod).
 */

import type { Listener, MockSession } from './dev-mock/mock-data';
import type { SessionPermissionMode } from './local-agent/types';
import { createMockData } from './dev-mock/mock-data';
import { createMockChannels } from './dev-mock/mock-channels';
import { readMockWorkspaceGitStatus } from './dev-mock/local-agent-channels';
import { parseThemeMode } from './theme/theme-mode';

export function installDevMockElectronApi(): void {
  if (typeof window === 'undefined' || window.electronAPI) return;

  const agentListeners = new Set<Listener<unknown>>();
  const statusListeners = new Set<Listener<unknown>>();
  const logListeners = new Set<Listener<string>>();
  const historyListeners = new Set<Listener<unknown>>();
  const configListeners = new Set<Listener<unknown>>();

  const emitAgent = (ev: unknown) => {
    for (const cb of agentListeners) cb(ev);
  };
  const emitStatus = (st: unknown) => {
    for (const cb of statusListeners) cb(st);
  };

  const now = Date.now();
  const iso = (offsetMs: number) => new Date(now + offsetMs).toISOString();

  const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v));
  const toSummary = (s: MockSession) => ({
    id: s.id,
    title: s.title,
    goal: s.goal,
    workspaceRoot: s.workspaceRoot,
    workspaceHash: s.workspaceHash,
    status: s.status,
    createdAt: s.createdAt,
    updatedAt: s.updatedAt,
    deletedAt: s.deletedAt,
    permissionMode: (s as MockSession & { permissionMode?: SessionPermissionMode }).permissionMode,
    model: s.model,
    error: s.error,
  });

  const state = createMockData(now, iso);

  const mock = createMockChannels({
    state,
    listeners: {
      agent: agentListeners,
      status: statusListeners,
      log: logListeners,
      history: historyListeners,
      config: configListeners,
    },
    emitAgent,
    emitStatus,
    now,
    iso,
    clone,
    toSummary,
  });

  // P3 首帧防闪：dev 预览与 preload 同形暴露 bootTheme 快照（非法 / 缺失回落 system）。
  mock.bootTheme = parseThemeMode(state.configState.theme);

  mock.setSessionPermissionMode = async (input: {
    id: string;
    permissionMode: SessionPermissionMode;
  }) => {
    const s = state.sessions[input?.id] as (MockSession & { permissionMode?: SessionPermissionMode }) | undefined;
    if (!s) return { ok: false, error: 'Session not found' };
    if (
      input.permissionMode !== 'guarded' &&
      input.permissionMode !== 'plan' &&
      input.permissionMode !== 'full_access'
    ) {
      return { ok: false, error: 'Invalid permission mode' };
    }
    s.permissionMode = input.permissionMode;
    s.updatedAt = new Date().toISOString();
    const snapshot = clone(s);
    emitAgent({ sessionId: s.id, type: 'status', session: snapshot });
    return { ok: true, data: snapshot };
  };

  // R27：按会话思考档位（本地 provider 生效；relay 由 controller 禁用）。
  // position 参数与 preload 桥一致：setSessionThoughtLevel(id, level?)。
  mock.setSessionThoughtLevel = async (id: string, level?: string) => {
    const sid = typeof id === 'string' ? id.trim() : '';
    const s = state.sessions[sid] as (MockSession & { thoughtLevel?: string }) | undefined;
    if (!s) return { ok: false, error: 'Session not found' };
    const clean = typeof level === 'string' ? level.trim().slice(0, 32) : '';
    if (clean) s.thoughtLevel = clean;
    else delete s.thoughtLevel;
    s.updatedAt = new Date().toISOString();
    const snapshot = clone(s);
    emitAgent({ sessionId: s.id, type: 'status', session: snapshot });
    return { ok: true, data: snapshot };
  };

  // Git 状态来自 local-agent-channels 的 per-session 内存表（与 gitWrite 同一状态源）；
  // 缺 session / 非 git 仓库沿用错误信封，api 层会降级为空状态或抛出可读 Error。
  mock.getWorkspaceGitStatus = async (input?: { workspaceRoot?: string; sessionId?: string }) => {
    const sessionId = typeof input?.sessionId === 'string' ? input.sessionId.trim() : '';
    if (sessionId && !state.sessions[sessionId]) return { ok: false, error: '会话不存在' };
    return readMockWorkspaceGitStatus(input);
  };

  mock.getWorkspaceGitDiff = async (input: { sessionId?: string; path: string; staged?: boolean }) => ({
    ok: true,
    data: {
      path: input.path,
      diff: [
        `diff --git a/${input.path} b/${input.path}`,
        `--- a/${input.path}`,
        `+++ b/${input.path}`,
        '@@ -1,3 +1,4 @@',
        ' context line',
        '-old value',
        '+new value',
        '+added line',
      ].join('\n'),
      truncated: false,
      totalLines: 7,
    },
  });

  (window as unknown as { electronAPI: unknown }).electronAPI = new Proxy(mock, {
    get(target, prop: string) {
      if (prop in target) return target[prop];
      if (prop.startsWith('on')) return () => () => {};
      return async () => ({ ok: true, data: null });
    },
  });
}
