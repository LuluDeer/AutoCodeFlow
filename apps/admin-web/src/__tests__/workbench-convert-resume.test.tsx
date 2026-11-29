/**
 * P1 刷新后转换能力恢复：commitResult / preview result / submittedInput 都在
 * 刷新前落盘，刷新后 convert CTA 必须重新出现并可点击。
 * 验收级别：单测 / 内存替身（api/workbench 全 mock，不触网）。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { cleanup, fireEvent, screen } from '@testing-library/react';
import { setLanguage } from '../i18n';
import WorkbenchPage from '../pages/WorkbenchPage';
import { renderWorkbenchWithLegacy } from './workbench-legacy-helper';
import {
  getWorkbenchSession,
  listWorkbenchSessions,
  convertSessionToSop,
} from '../api/workbench';
import { useAuthStore } from '../store/auth';

vi.mock('../api/workbench', () => ({
  previewPlan: vi.fn(),
  commitPlan: vi.fn(),
  createWorkbenchSession: vi.fn(),
  getWorkbenchSession: vi.fn(),
  listWorkbenchSessions: vi.fn(),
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

const SESSION_ID = '22222222-2222-4222-8222-222222222222';
const CARD_HASH = 'abcdef0123456789';
const COMMIT = {
  sopId: '11111111-1111-4111-8111-111111111111',
  slug: 'workbench-abcdef01',
  status: 'draft' as const,
  approvalStatus: 'submitted' as const,
  approvalKey: `apr-${SESSION_ID}-${CARD_HASH}`,
};
const DETAIL = {
  sessionId: SESSION_ID,
  kind: 'sop_authoring',
  status: 'running',
  stepCount: 0,
  steps: [],
  toolCallCount: 0,
  toolCalls: [],
  approvals: {},
  approvalItems: [],
  artifacts: [],
};

beforeEach(async () => {
  await setLanguage('zh');
  window.localStorage.clear();
  window.history.replaceState({}, '', '/workbench');
  useAuthStore.setState({ user: { id: 42, username: 'alice', role: 'user' } });
  vi.mocked(getWorkbenchSession).mockReset().mockResolvedValue(DETAIL as never);
  vi.mocked(listWorkbenchSessions).mockReset().mockResolvedValue({ items: [], total: 0 });
  vi.mocked(convertSessionToSop).mockReset().mockResolvedValue({
    slug: 'weekly-report-sop',
    sopId: '55555555-5555-4555-8555-555555555555',
    status: 'draft',
    published: false,
    deeplink: '/sops?sop=55555555-5555-4555-8555-555555555555',
  });

  window.localStorage.setItem('workbench.commitResult', JSON.stringify(COMMIT));
  window.localStorage.setItem('workbench.sessionId', SESSION_ID);
  window.localStorage.setItem('workbench.previewSnapshot', JSON.stringify({
    cardHash: CARD_HASH,
    result: {
      card: {
        title: 'weekly report',
        triggerText: 'every monday',
        capabilityHints: ['read projects'],
        acceptanceText: 'report contains blockers',
        budget: { maxTurns: 12 },
      },
      checks: [{ field: 'goal', status: 'ok', message: 'clear' }],
      eligible: true,
      cardHash: CARD_HASH,
      policyGeneration: '0123456789abcdef',
    },
    submittedInput: {
      goal: 'weekly report',
      cadence: 'daily',
      params: { projectId: 'acf' },
    },
  }));
});

afterEach(async () => {
  cleanup();
  window.localStorage.clear();
  window.history.replaceState({}, '', '/');
  await setLanguage('zh');
});

describe('工作台刷新恢复：转换能力', () => {
  it('commit + preview 快照同时恢复 ⇒ convert CTA 重新出现，点击按原输入调用', async () => {
    renderWorkbenchWithLegacy(<WorkbenchPage />);

    const cta = await screen.findByTestId('workbench-convert-cta');
    expect(cta.textContent).toContain('转为 SOP 草稿并指派');
    fireEvent.click(cta);

    await screen.findByTestId('workbench-convert-result');
    expect(convertSessionToSop).toHaveBeenCalledWith(SESSION_ID, {
      cadence: 'daily',
      params: { projectId: 'acf' },
    });
  });
});
