/**
 * R104-R1 — 工作台会话切换/恢复的 WorkspaceScope 归属校验接线（level 2：jsdom + 内存替身）。
 *
 * 覆盖：
 *  1. 归属匹配 → 点击会话栏行正常切换（URL/localStorage 更新、拉取新会话）；
 *  2. 归属被拒（ownership-rejected）→ fail-closed 不切换；
 *  3. 非法 sessionId（下划线不在 scope 会话 id 形状内）→ 真实 helper fail-closed 不切换；
 *  4. `?project=<uuid>` 的工作区上下文原样传给 scope 解析（/projects/<id>）。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { renderWorkbench } from './workbench-legacy-helper';
import { setLanguage } from '../i18n';
import WorkbenchPage from '../pages/WorkbenchPage';
import { getWorkbenchSession, listWorkbenchSessions } from '../api/workbench';
import { resolveWorkbenchSessionSwitchScope } from '../pages/workbench/session-switch-scope';

const { createSseClientMock } = vi.hoisted(() => ({ createSseClientMock: vi.fn() }));

vi.mock('../api/sse-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/sse-client')>();
  return { ...actual, createSseClient: createSseClientMock };
});

vi.mock('../api/workbench', () => ({
  previewPlan: vi.fn(),
  commitPlan: vi.fn(),
  createWorkbenchSession: vi.fn(),
  getWorkbenchSession: vi.fn(),
  listWorkbenchSessions: vi.fn(),
  createWorkbenchChatSession: vi.fn(),
  postWorkbenchMessage: vi.fn(),
  cancelWorkbenchSession: vi.fn(),
  decideWorkbenchApproval: vi.fn(),
  convertSessionToSop: vi.fn(),
}));

vi.mock('../pages/workbench/session-switch-scope', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../pages/workbench/session-switch-scope')>();
  return {
    ...actual,
    resolveWorkbenchSessionSwitchScope: vi.fn((input: Parameters<typeof actual.resolveWorkbenchSessionSwitchScope>[0]) => {
      if (input.sessionId === 'sess-mismatch') return { ok: false as const, reason: 'ownership-rejected' };
      return actual.resolveWorkbenchSessionSwitchScope(input);
    }),
  };
});

const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) {
  g.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}
if (!window.matchMedia) {
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

const SESSION_A = '11111111-1111-4111-8111-111111111111';
const SESSION_B = '22222222-2222-4222-8222-222222222222';
const PROJECT_ID = '33333333-3333-4333-8333-333333333333';

function detail(sessionId: string) {
  return {
    sessionId,
    kind: 'chat',
    status: 'running',
    stepCount: 0,
    steps: [],
    toolCallCount: 0,
    toolCalls: [],
    approvals: {},
    approvalItems: [],
    artifacts: [],
  };
}

beforeEach(async () => {
  await setLanguage('zh');
  window.localStorage.clear();
  window.sessionStorage.clear();
  window.history.replaceState({}, '', `/workbench?session=${SESSION_A}`);
  window.localStorage.setItem('workbench.sessionId', SESSION_A);
  createSseClientMock.mockReset().mockImplementation(() => ({ close: vi.fn() }));
  vi.mocked(getWorkbenchSession).mockReset().mockImplementation(async (id: string) => detail(id) as never);
  vi.mocked(listWorkbenchSessions).mockReset().mockResolvedValue({
    items: [
      { sessionId: SESSION_A, status: 'running', title: '会话甲' },
      { sessionId: SESSION_B, status: 'running', title: '会话乙' },
    ],
    total: 2,
  });
  vi.mocked(resolveWorkbenchSessionSwitchScope).mockClear();
});

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  window.sessionStorage.clear();
  window.history.replaceState({}, '', '/');
  vi.restoreAllMocks();
});

async function findRowByTitle(title: string): Promise<HTMLElement> {
  const rows = await screen.findAllByTestId('workbench-rail-session');
  const match = rows.find((row) => (row.getAttribute('title') ?? row.textContent ?? '').includes(title));
  if (!match) throw new Error(`row not found: ${title}`);
  return match;
}

describe('R104-R1 workbench session switch workspace scope', () => {
  it('switches to a session when ownership matches', async () => {
    renderWorkbench(<WorkbenchPage />);
    await screen.findByTestId('workbench-center-timeline');
    const row = await findRowByTitle('会话乙');
    fireEvent.click(row);
    await waitFor(() => expect(getWorkbenchSession).toHaveBeenCalledWith(SESSION_B));
    expect(new URL(window.location.href).searchParams.get('session')).toBe(SESSION_B);
    const calls = vi.mocked(resolveWorkbenchSessionSwitchScope).mock.calls;
    expect(calls.some(([input]) => input.sessionId === SESSION_B)).toBe(true);
  });

  it('fails closed (no switch) when ownership is rejected', async () => {
    vi.mocked(listWorkbenchSessions).mockResolvedValue({
      items: [
        { sessionId: SESSION_A, status: 'running', title: '会话甲' },
        { sessionId: 'sess-mismatch', status: 'running', title: '被拒会话' },
      ],
      total: 2,
    });
    renderWorkbench(<WorkbenchPage />);
    await screen.findByTestId('workbench-center-timeline');
    const row = await findRowByTitle('被拒会话');
    fireEvent.click(row);
    await waitFor(() => {
      const calls = vi.mocked(resolveWorkbenchSessionSwitchScope).mock.calls;
      expect(calls.some(([input]) => input.sessionId === 'sess-mismatch')).toBe(true);
    });
    expect(getWorkbenchSession).not.toHaveBeenCalledWith('sess-mismatch');
    expect(new URL(window.location.href).searchParams.get('session')).toBe(SESSION_A);
    expect(window.localStorage.getItem('workbench.sessionId')).toBe(SESSION_A);
  });

  it('fails closed for a session id outside the scope session shape (125 chars)', async () => {
    // isSessionId 允许最多 128 字符；workspace-scope 的会话 id 形状上限 120 → 真实 helper fail-closed。
    const tooLong = 'a'.repeat(125);
    vi.mocked(listWorkbenchSessions).mockResolvedValue({
      items: [
        { sessionId: SESSION_A, status: 'running', title: '会话甲' },
        { sessionId: tooLong, status: 'running', title: '超长会话' },
      ],
      total: 2,
    });
    renderWorkbench(<WorkbenchPage />);
    await screen.findByTestId('workbench-center-timeline');
    const row = await findRowByTitle('超长会话');
    fireEvent.click(row);
    await waitFor(() => {
      const calls = vi.mocked(resolveWorkbenchSessionSwitchScope).mock.calls;
      expect(calls.some(([input]) => input.sessionId === tooLong)).toBe(true);
    });
    expect(getWorkbenchSession).not.toHaveBeenCalledWith(tooLong);
    expect(new URL(window.location.href).searchParams.get('session')).toBe(SESSION_A);
  });

  it('passes the project workspace path (/projects/<id>) into the scope resolution', async () => {
    render(
      <MemoryRouter initialEntries={[`/workbench?session=${SESSION_A}&project=${PROJECT_ID}`]}>
        <WorkbenchPage />
      </MemoryRouter>,
    );
    await screen.findByTestId('workbench-center-timeline');
    const row = await findRowByTitle('会话乙');
    fireEvent.click(row);
    await waitFor(() => expect(getWorkbenchSession).toHaveBeenCalledWith(SESSION_B));
    const calls = vi.mocked(resolveWorkbenchSessionSwitchScope).mock.calls;
    const target = calls.find(([input]) => input.sessionId === SESSION_B);
    expect(target?.[0].workspacePath).toBe(`/projects/${PROJECT_ID}`);
  });
});
