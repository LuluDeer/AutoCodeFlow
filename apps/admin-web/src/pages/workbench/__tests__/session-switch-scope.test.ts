/**
 * R104-R1 — 工作台会话切换/恢复的每轮 WorkspaceScope 接线（level 2：纯 TS 单测）。
 *
 * 覆盖：
 *  1. 首次切换派生 turn=1 的显式 scope（项目路径 / 默认命名空间）；
 *  2. 同一上下文每次切换派生新 turn scope（turn 递增、scopeId 变化）；
 *  3. 上下文变化不跨上下文继承（重新起 turn=1）；跨渠道 scope 不继承；
 *  4. turn 达上限回退新的显式 scope（不会永久卡死）；
 *  5. 非法 sessionId / 非法路径 / 非法 channel / 伪造 previous → fail-closed；
 *  6. claim 与 scope 字段一致且可通过 assertWorkspaceOwnership。
 */
import { describe, expect, it } from 'vitest';
import {
  MAX_SCOPE_TURN,
  assertWorkspaceOwnership,
  createWorkspaceScope,
  type WorkspaceScope,
} from '../../../lib/workspace-scope';
import { computeWorkspaceContextKey } from '../../../lib/workspace-switch';
import {
  WORKBENCH_DEFAULT_WORKSPACE_PATH,
  WORKBENCH_SCOPE_CHANNEL,
  resolveWorkbenchSessionSwitchScope,
} from '../session-switch-scope';

const PROJECT_A = '/projects/11111111-1111-4111-8111-111111111111';
const PROJECT_B = '/projects/22222222-2222-4222-8222-222222222222';

function switchOk(result: ReturnType<typeof resolveWorkbenchSessionSwitchScope>) {
  if (!result.ok) throw new Error(`expected ok, got ${result.reason}`);
  return result;
}

describe('resolveWorkbenchSessionSwitchScope', () => {
  it('first switch creates a turn=1 explicit scope for the project workspace path', () => {
    const result = switchOk(resolveWorkbenchSessionSwitchScope({
      previous: null,
      workspacePath: PROJECT_A,
      sessionId: 'sess-1',
    }));
    expect(result.turn).toBe(1);
    expect(result.scope.channel).toBe(WORKBENCH_SCOPE_CHANNEL);
    expect(result.scope.contextKey).toBe(computeWorkspaceContextKey(PROJECT_A));
    expect(result.scope.projectPath).toBe(PROJECT_A);
    expect(result.scope.sessionIds).toEqual(['sess-1']);
  });

  it('falls back to the default workbench namespace when no project context exists', () => {
    for (const workspacePath of [undefined, null]) {
      const result = switchOk(resolveWorkbenchSessionSwitchScope({
        previous: null,
        workspacePath,
        sessionId: 'sess-1',
      }));
      expect(result.scope.contextKey).toBe(computeWorkspaceContextKey(WORKBENCH_DEFAULT_WORKSPACE_PATH));
      expect(result.scope.projectPath).toBe(WORKBENCH_DEFAULT_WORKSPACE_PATH);
    }
  });

  it('derives a fresh turn scope on every switch within the same workspace context', () => {
    const first = switchOk(resolveWorkbenchSessionSwitchScope({
      previous: null,
      workspacePath: PROJECT_A,
      sessionId: 'sess-1',
    }));
    const second = switchOk(resolveWorkbenchSessionSwitchScope({
      previous: first.scope,
      workspacePath: PROJECT_A,
      sessionId: 'sess-2',
    }));
    const third = switchOk(resolveWorkbenchSessionSwitchScope({
      previous: second.scope,
      workspacePath: PROJECT_A,
      sessionId: 'sess-3',
    }));
    expect([first.turn, second.turn, third.turn]).toEqual([1, 2, 3]);
    expect(new Set([first.scope.scopeId, second.scope.scopeId, third.scope.scopeId]).size).toBe(3);
    expect(second.scope.contextKey).toBe(first.scope.contextKey);
    expect(third.scope.sessionIds).toEqual(['sess-3']);
  });

  it('does not inherit across a workspace context change (restarts at turn 1)', () => {
    const first = switchOk(resolveWorkbenchSessionSwitchScope({
      previous: null,
      workspacePath: PROJECT_A,
      sessionId: 'sess-1',
    }));
    const moved = switchOk(resolveWorkbenchSessionSwitchScope({
      previous: first.scope,
      workspacePath: PROJECT_B,
      sessionId: 'sess-2',
    }));
    expect(moved.turn).toBe(1);
    expect(moved.scope.contextKey).toBe(computeWorkspaceContextKey(PROJECT_B));
    expect(moved.scope.contextKey).not.toBe(first.scope.contextKey);
  });

  it('never inherits a scope from another channel', () => {
    const desktop = createWorkspaceScope({ channel: 'desktop', path: PROJECT_A, sessionIds: ['sess-1'] });
    expect(desktop).not.toBeNull();
    const result = switchOk(resolveWorkbenchSessionSwitchScope({
      previous: desktop,
      workspacePath: PROJECT_A,
      sessionId: 'sess-2',
    }));
    expect(result.scope.channel).toBe(WORKBENCH_SCOPE_CHANNEL);
    expect(result.turn).toBe(1);
  });

  it('restarts from a fresh explicit scope when the previous turn hit the cap', () => {
    const capped: WorkspaceScope | null = createWorkspaceScope({
      channel: WORKBENCH_SCOPE_CHANNEL,
      path: PROJECT_A,
      turn: MAX_SCOPE_TURN,
      sessionIds: ['sess-1'],
    });
    expect(capped).not.toBeNull();
    const result = switchOk(resolveWorkbenchSessionSwitchScope({
      previous: capped,
      workspacePath: PROJECT_A,
      sessionId: 'sess-2',
    }));
    expect(result.turn).toBe(1);
    expect(result.scope.sessionIds).toEqual(['sess-2']);
  });

  it('fails closed on invalid session ids, paths and channels', () => {
    expect(resolveWorkbenchSessionSwitchScope({ previous: null, workspacePath: PROJECT_A, sessionId: '' }))
      .toEqual({ ok: false, reason: 'invalid-session' });
    expect(resolveWorkbenchSessionSwitchScope({ previous: null, workspacePath: PROJECT_A, sessionId: 'bad id' }).ok)
      .toBe(false);
    expect(resolveWorkbenchSessionSwitchScope({ previous: null, workspacePath: 'relative/path', sessionId: 'sess-1' }))
      .toEqual({ ok: false, reason: 'invalid-context' });
    expect(resolveWorkbenchSessionSwitchScope({ previous: null, workspacePath: PROJECT_A, sessionId: 'sess-1', channel: 'bad channel' }))
      .toEqual({ ok: false, reason: 'invalid-channel' });
  });

  it('fails closed when the previous scope is not a known (issued) scope', () => {
    const issued = createWorkspaceScope({ channel: WORKBENCH_SCOPE_CHANNEL, path: PROJECT_A, sessionIds: ['sess-1'] });
    expect(issued).not.toBeNull();
    const forged = { ...(issued as WorkspaceScope) };
    const result = resolveWorkbenchSessionSwitchScope({
      previous: forged as WorkspaceScope,
      workspacePath: PROJECT_A,
      sessionId: 'sess-2',
    });
    expect(result).toEqual({ ok: false, reason: 'unknown-inherited-scope' });
  });

  it('builds a claim that matches the issued scope and passes ownership assertion', () => {
    const result = switchOk(resolveWorkbenchSessionSwitchScope({
      previous: null,
      workspacePath: PROJECT_A,
      sessionId: 'sess-1',
    }));
    expect(result.claim).toEqual({
      scopeId: result.scope.scopeId,
      contextKey: result.scope.contextKey,
      channel: result.scope.channel,
      turn: result.scope.turn,
      sessionId: 'sess-1',
    });
    expect(() => assertWorkspaceOwnership(result.scope, result.claim)).not.toThrow();
    expect(result.scope.sessionIds).toContain(result.claim.sessionId);
  });
});
