/**
 * R104-R1 · 工作台会话切换/恢复的每轮 WorkspaceScope 接线（R103-Q2 模型 → 生产调用点）。
 *
 * 接到 WorkbenchPage 的会话切换/恢复路径（handleRestore 与员工会话 onStarted 的 restoreSession）：
 *   - channel：admin-web 工作台表面固定为 `web`（`WORKBENCH_SCOPE_CHANNEL`）；
 *   - 工作区上下文：沿用 R103-Q1 的 `tabsWorkspacePath`（`/projects/<id>`），无项目上下文时回退默认命名空间 `/workbench`；
 *   - 每轮（每次切换）经 `resolveTurnWorkspaceScope` 派生新的不可变 scope：同一上下文继承上一轮（turn+1、新 scopeId），
 *     上下文变化不跨上下文继承（重新起 turn=1 的显式 scope）；
 *   - 归属校验 `assertWorkspaceOwnership`：claim 与 scope 任一不匹配（或解析失败）即 fail-closed 返回 `{ ok: false }`，
 *     调用方不得执行切换。
 */
import {
  MAX_SCOPE_TURN,
  assertWorkspaceOwnership,
  normalizeWorkspaceChannel,
  resolveTurnWorkspaceScope,
  type WorkspaceOwnershipClaim,
  type WorkspaceScope,
} from '../../lib/workspace-scope';
import { computeWorkspaceContextKey } from '../../lib/workspace-switch';

/** admin-web 工作台表面渠道（scope 的 channel 维度）。 */
export const WORKBENCH_SCOPE_CHANNEL = 'web';
/** 无项目上下文（all / default / 缺省）时工作台使用的默认命名空间。 */
export const WORKBENCH_DEFAULT_WORKSPACE_PATH = '/workbench';

export interface WorkbenchSessionSwitchScopeInput {
  /** 上一轮已签发的 scope（同一工作区上下文才继承）。 */
  readonly previous?: WorkspaceScope | null;
  /** R103-Q1 的项目工作区路径（`/projects/<id>`）；缺省走默认命名空间。 */
  readonly workspacePath?: string | null;
  readonly sessionId: string;
  readonly channel?: string;
}

export type WorkbenchSessionSwitchScopeResult =
  | {
      readonly ok: true;
      readonly scope: WorkspaceScope;
      readonly turn: number;
      readonly claim: WorkspaceOwnershipClaim;
    }
  | { readonly ok: false; readonly reason: string };

export function resolveWorkbenchSessionSwitchScope(
  input: WorkbenchSessionSwitchScopeInput,
): WorkbenchSessionSwitchScopeResult {
  if (!input || typeof input.sessionId !== 'string' || input.sessionId.length === 0) {
    return { ok: false, reason: 'invalid-session' };
  }
  const channel = normalizeWorkspaceChannel(input.channel ?? WORKBENCH_SCOPE_CHANNEL);
  if (channel === null) return { ok: false, reason: 'invalid-channel' };
  const path = input.workspacePath ?? WORKBENCH_DEFAULT_WORKSPACE_PATH;
  const contextKey = computeWorkspaceContextKey(path);
  if (contextKey === null) return { ok: false, reason: 'invalid-context' };
  const previous = input.previous ?? null;
  const canInherit =
    previous !== null &&
    previous.channel === channel &&
    previous.contextKey === contextKey &&
    previous.turn < MAX_SCOPE_TURN;
  const resolution = canInherit
    ? resolveTurnWorkspaceScope({ channel, inherited: previous, sessionIds: [input.sessionId] })
    : resolveTurnWorkspaceScope({ channel, path, sessionIds: [input.sessionId] });
  if (!resolution.ok) return { ok: false, reason: resolution.reason };
  const scope = resolution.scope;
  if (scope.contextKey !== contextKey) return { ok: false, reason: 'context-mismatch' };
  const claim: WorkspaceOwnershipClaim = {
    scopeId: scope.scopeId,
    contextKey: scope.contextKey,
    channel: scope.channel,
    turn: scope.turn,
    sessionId: input.sessionId,
  };
  try {
    assertWorkspaceOwnership(scope, claim);
  } catch {
    return { ok: false, reason: 'ownership-rejected' };
  }
  return { ok: true, scope, turn: scope.turn, claim };
}
