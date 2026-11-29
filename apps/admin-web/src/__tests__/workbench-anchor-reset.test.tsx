/**
 * P2 过期恢复卡：锚点清理必须同步刷新页面内存态，否则 LegacyFlow 仍按
 * 挂载时的 restoredAnchor 渲染旧恢复卡。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { setLanguage } from '../i18n';
import WorkbenchPage from '../pages/WorkbenchPage';
import { renderWorkbenchWithLegacy } from './workbench-legacy-helper';
import { getWorkbenchSession, listWorkbenchSessions, previewPlan } from '../api/workbench';
import { useAuthStore } from '../store/auth';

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

const PREVIEW = {
  card: {
    title: 'weekly report',
    triggerText: 'every monday',
    capabilityHints: ['read projects'],
    acceptanceText: 'report contains blockers',
    budget: { maxTurns: 12 },
  },
  checks: [{ field: 'goal', status: 'ok', message: 'clear' }],
  eligible: true,
  cardHash: 'abcdef0123456789',
  policyGeneration: '0123456789abcdef',
};

beforeEach(async () => {
  await setLanguage('zh');
  window.localStorage.clear();
  window.history.replaceState({}, '', '/workbench');
  useAuthStore.setState({ user: { id: 42, username: 'alice', role: 'user' } });
  vi.mocked(previewPlan).mockReset().mockResolvedValue(PREVIEW as never);
  vi.mocked(getWorkbenchSession).mockReset();
  vi.mocked(listWorkbenchSessions).mockReset().mockResolvedValue({ items: [], total: 0 });
});

afterEach(async () => {
  cleanup();
  window.localStorage.clear();
  window.history.replaceState({}, '', '/');
  await setLanguage('zh');
});

describe('工作台过期恢复卡', () => {
  it('新预览清理锚点后，页面内存态同步清空恢复卡', async () => {
    window.localStorage.setItem('workbench.anchor', JSON.stringify({
      sopId: '11111111-1111-4111-8111-111111111111',
      goal: '旧草稿',
      expectedCardHash: 'deadbeefdeadbeef',
    }));

    renderWorkbenchWithLegacy(<WorkbenchPage />);
    expect(await screen.findByTestId('workbench-session-restore-card')).toBeTruthy();

    fireEvent.change(screen.getByPlaceholderText('例如：每周汇总项目状态并生成报告'), {
      target: { value: 'weekly report' },
    });
    fireEvent.click(screen.getByText('预览方案').closest('button') as HTMLButtonElement);

    await waitFor(() => expect(screen.queryByTestId('workbench-session-restore-card')).toBeNull());
    expect(window.localStorage.getItem('workbench.anchor')).toBeNull();
    expect(screen.getByText(PREVIEW.card.title)).toBeTruthy();
  });
});
