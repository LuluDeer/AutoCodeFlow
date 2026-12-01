/**
 * WorkbenchPage 契约（单一流程）：SSE 截断提示 + 取消二次确认。
 * 旧版草稿卡的时间戳断言随双轨 UI 一并下线。
 * Level: 单测 / 内存替身（API 与 SSE 全 mock）。
 */
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLanguage } from '../i18n';
import WorkbenchPage from '../pages/WorkbenchPage';
import { renderWorkbench } from './workbench-legacy-helper';
import {
  cancelWorkbenchSession,
  getWorkbenchSession,
  listWorkbenchSessions,
} from '../api/workbench';
import { useAuthStore } from '../store/auth';
import type { WorkbenchSessionDetail } from '../pages/workbench/types-public';

const { createSseClientMock } = vi.hoisted(() => ({
  createSseClientMock: vi.fn(),
}));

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

const SESSION_ID = '33333333-3333-4333-8333-333333333333';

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

type CapturedOptions = {
  events: Record<string, (e: { data: string }) => void>;
  onStatus?: (status: string) => void;
};

function captured(): CapturedOptions {
  return createSseClientMock.mock.calls[0]?.[0] as CapturedOptions;
}

function detail(): WorkbenchSessionDetail {
  return {
    sessionId: SESSION_ID,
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
  window.history.replaceState({}, '', `/workbench?session=${SESSION_ID}`);
  window.localStorage.setItem('workbench.sessionId', SESSION_ID);
  useAuthStore.setState({ user: { id: 42, username: 'alice', role: 'user' } });
  vi.stubGlobal('EventSource', class FakeEventSource {});
  createSseClientMock.mockReset().mockImplementation((options: CapturedOptions) => {
    options.onStatus?.('live');
    return { close: vi.fn() };
  });
  vi.mocked(getWorkbenchSession).mockReset().mockResolvedValue(detail() as never);
  vi.mocked(listWorkbenchSessions).mockReset().mockResolvedValue({ items: [], total: 0 });
  vi.mocked(cancelWorkbenchSession).mockReset().mockResolvedValue({ ok: true } as never);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.localStorage.clear();
  window.history.replaceState({}, '', '/');
});

describe('WorkbenchPage 契约修复', () => {
  it('synced.truncated=true 在页面顶部显示历史截断提示', async () => {
    renderWorkbench(<WorkbenchPage />);
    await waitFor(() => expect(createSseClientMock).toHaveBeenCalled());

    await act(async () => {
      captured().events.synced({
        data: JSON.stringify({
          sessionId: SESSION_ID,
          lastSeq: 5000,
          status: 'running',
          activeStream: false,
          hasMore: true,
          truncated: true,
        }),
      });
    });

    expect(await screen.findByTestId('workbench-history-truncated')).toBeTruthy();
  });

  it('取消运行任务必须经 Popconfirm 二次确认', async () => {
    renderWorkbench(<WorkbenchPage />);
    const stop = await screen.findByTestId('workbench-stop');
    fireEvent.click(stop);
    expect(cancelWorkbenchSession).not.toHaveBeenCalled();

    const ok = await screen.findByTestId('workbench-cancel-confirm-ok');
    fireEvent.click(ok);
    await waitFor(() => expect(cancelWorkbenchSession).toHaveBeenCalledWith(SESSION_ID));
  });
});
