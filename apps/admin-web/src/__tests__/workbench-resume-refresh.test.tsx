/**
 * 工作台刷新恢复（单一流程）：URL query/localStorage 优先恢复会话时间线 +
 * 「会话列表」显式重连。验收级别：单测 / 内存替身（api/workbench 全 mock，不触网）。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { renderWorkbench } from './workbench-legacy-helper';
import { setLanguage } from '../i18n';
import WorkbenchPage from '../pages/WorkbenchPage';
import { getWorkbenchSession, listWorkbenchSessions } from '../api/workbench';

vi.mock('../api/workbench', () => ({
  previewPlan: vi.fn(),
  commitPlan: vi.fn(),
  createWorkbenchSession: vi.fn(),
  getWorkbenchSession: vi.fn(),
  listWorkbenchSessions: vi.fn(),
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

const SESSION_ID = '22222222-2222-4222-8222-222222222222';
const OTHER_SESSION_ID = '99999999-9999-4999-8999-999999999999';

const detail = {
  sessionId: SESSION_ID,
  kind: 'sop_authoring',
  status: 'running',
  stepCount: 1,
  steps: [{ seq: 1, role: 'assistant', contentPreview: 'draft step' }],
  toolCallCount: 1,
  toolCalls: [],
  approvals: {},
  approvalItems: [],
  artifacts: [],
};

beforeEach(async () => {
  await setLanguage('zh');
  window.localStorage.clear();
  window.history.replaceState({}, '', '/workbench');
  vi.mocked(getWorkbenchSession).mockReset().mockResolvedValue(detail as never);
  vi.mocked(listWorkbenchSessions).mockReset().mockResolvedValue({ items: [], total: 0 });
});

afterEach(async () => {
  cleanup();
  window.localStorage.clear();
  window.history.replaceState({}, '', '/');
  await setLanguage('zh');
});

describe('workbench resume - refresh（单一流程）', () => {
  it('URL query 优先：即使 localStorage 指向别的会话也按 URL 重连', async () => {
    window.localStorage.setItem('workbench.sessionId', OTHER_SESSION_ID);
    window.history.replaceState({}, '', `/workbench?session=${SESSION_ID}`);

    renderWorkbench(<WorkbenchPage />);

    await screen.findByTestId('workbench-center-timeline');
    expect(getWorkbenchSession).toHaveBeenCalledWith(SESSION_ID);
    expect(getWorkbenchSession).not.toHaveBeenCalledWith(OTHER_SESSION_ID);
    expect(screen.getAllByText(/22222222/).length).toBeGreaterThan(0);
  });

  it('URL 丢失时从 localStorage 恢复时间线', async () => {
    window.localStorage.setItem('workbench.sessionId', SESSION_ID);

    renderWorkbench(<WorkbenchPage />);

    await screen.findByTestId('workbench-center-timeline');
    expect(getWorkbenchSession).toHaveBeenCalledWith(SESSION_ID);
  });

  it('URL/localStorage 都丢时可从「会话列表」显式恢复', async () => {
    vi.mocked(listWorkbenchSessions).mockResolvedValue({
      items: [{
        sessionId: SESSION_ID,
        status: 'running',
        title: 'workbench draft',
      }],
      total: 1,
    });

    renderWorkbench(<WorkbenchPage />);

    const restore = await screen.findByTestId('workbench-rail-session');
    fireEvent.click(restore);

    await waitFor(() => expect(getWorkbenchSession).toHaveBeenCalledWith(SESSION_ID));
    expect(new URL(window.location.href).searchParams.get('session')).toBe(SESSION_ID);
  });
});
