/**
 * 会话切换必须清掉上一个会话的页级提示。
 *
 * 反证（修复前）：`terminalNotice` 只由 handleNew / handleStarter 清空，
 * 左栏 restore 另一个运行中的会话时仍走 `aggregatedError = terminalNotice ?? …`，
 * 新会话顶部挂着「会话已结束，请新建会话」——下面断言在旧实现上必红。
 *
 * 验收级别：单测 / 内存替身（api/workbench 全 mock，不触网）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { setLanguage } from '../i18n';
import WorkbenchPage from '../pages/WorkbenchPage';
import { renderWorkbench } from './workbench-legacy-helper';
import { getWorkbenchSession, listWorkbenchSessions } from '../api/workbench';
import { useAuthStore } from '../store/auth';
import type { WorkbenchSessionDetail } from '../pages/workbench/types-public';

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

const FINISHED_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const RUNNING_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

function detail(sessionId: string, status: string): WorkbenchSessionDetail {
  return {
    sessionId,
    kind: 'chat',
    status,
    stepCount: 1,
    steps: [{ seq: 1, role: 'assistant', content: 'done' }],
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
  window.history.replaceState({}, '', `/workbench?session=${FINISHED_ID}`);
  window.localStorage.setItem('workbench.sessionId', FINISHED_ID);
  useAuthStore.setState({ user: { id: 42, username: 'alice', role: 'user' } });
  vi.mocked(getWorkbenchSession).mockReset().mockImplementation(async (id) => (
    detail(id, id === FINISHED_ID ? 'succeeded' : 'running') as never
  ));
  vi.mocked(listWorkbenchSessions).mockReset().mockResolvedValue({
    items: [{ sessionId: RUNNING_ID, title: '运行中的会话', status: 'running', createdAt: null }],
    total: 1,
  });
});

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  window.history.replaceState({}, '', '/');
});

describe('工作台终态提示的会话生命周期', () => {
  it('切到另一个运行中会话后，不残留上一个会话的终态错误横幅', async () => {
    renderWorkbench(<WorkbenchPage />);
    const input = await screen.findByTestId('workbench-composer-input');
    fireEvent.change(input, { target: { value: '再补一句' } });
    fireEvent.click(screen.getByTestId('workbench-send'));

    expect(await screen.findByText('会话已结束，请新建会话')).toBeTruthy();

    fireEvent.click(screen.getByTestId('workbench-rail-session'));
    await waitFor(() => expect(getWorkbenchSession).toHaveBeenCalledWith(RUNNING_ID));

    await waitFor(() => expect(screen.queryByText('会话已结束，请新建会话')).toBeNull());
  });
});
