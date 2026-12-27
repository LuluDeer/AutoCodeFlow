import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import WorkbenchInspector from '../components/workbench/WorkbenchInspector';
import { InspectorDismiss } from '../components/workbench/inspector/InspectorDismiss';
import i18n, { setLanguage } from '../i18n';
import type { WorkbenchSessionDetail } from '../pages/workbench/types-public';

function inspector(over: Partial<WorkbenchSessionDetail> = {}) {
  const detail: WorkbenchSessionDetail = {
    sessionId: 'demo-02', kind: 'chat', status: 'succeeded',
    steps: [], toolCalls: [], approvalItems: [], artifacts: [], ...over,
  };
  return <MemoryRouter><WorkbenchInspector detail={detail} /></MemoryRouter>;
}

beforeEach(async () => {
  await setLanguage('zh');
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('检查栏信息密度', () => {
  it('壳层收起释放面板，不继承旧版仅折叠内容的空栏偏好', () => {
    const dismiss = vi.fn();
    const key = 'acf.wb.inspector.userCollapsed.demo-02';
    localStorage.setItem(key, '1');
    try {
      render(<InspectorDismiss.Provider value={dismiss}>{inspector()}</InspectorDismiss.Provider>);
      expect(screen.getByTestId('workbench-inspector-facts')).toBeTruthy();
      fireEvent.click(screen.getByTestId('workbench-inspector-collapse'));
      expect(dismiss).toHaveBeenCalledOnce();
      expect(screen.queryByTestId('workbench-inspector-collapsed')).toBeNull();
    } finally {
      localStorage.removeItem(key);
    }
  });

  it('等待原因引用待审批单时合并到审批区；无对应审批单仍保留独立说明', () => {
    const state = { waitingFor: 'approval:req-44', status: 'running', phase: 'running' };
    const { rerender } = render(inspector({
      ...state, approvalItems: [{ approvalKey: 'req-44', toolName: 'apply', status: 'pending' }],
    }));
    const facts = within(screen.getByTestId('workbench-inspector-facts'));
    expect(facts.getByText('req-44')).toBeTruthy();
    expect(facts.queryByText('approval:req-44')).toBeNull();
    expect(facts.queryByText(i18n.t('workbench.inspector.plan'))).toBeNull();
    expect(facts.getByText(i18n.t('workbench.session.status.running'))).toBeTruthy();
    rerender(inspector(state));
    expect(facts.getByText(i18n.t('workbench.inspector.awaitingApproval'))).toBeTruthy();
    expect(facts.getByText('req-44')).toBeTruthy();
  });

  it.each(['zh', 'en'] as const)('%s：空会话只有一条提示，不把未知用量当成 0', async (lang) => {
    await setLanguage(lang);
    render(inspector());
    const pane = screen.getByTestId('workbench-inspector-facts');
    const facts = within(pane);
    expect(facts.getByTestId('workbench-inspector-empty-facts').textContent).toBe(i18n.t('workbench.inspector.emptyFacts'));
    expect(pane.querySelector('.cxwb-stat-grid, .cxwb-section-count, .cxwb-section-empty')).toBeNull();
    expect(facts.getByText('demo-02').querySelector('.ant-typography-copy')).toBeTruthy();
    expect(facts.getByTestId('workbench-context-usage-missing').textContent).toBe(i18n.t('workbench.contextUsage.missing'));
    expect(facts.queryByRole('progressbar')).toBeNull();
  });

  it('仅有计划结论时不会误报为空，即使结论为 false', () => {
    render(inspector({ conclusion: false }));
    const facts = within(screen.getByTestId('workbench-inspector-facts'));
    expect(facts.getByText(i18n.t('workbench.inspector.plan'))).toBeTruthy();
    expect(facts.getByText('false')).toBeTruthy();
    expect(facts.queryByTestId('workbench-inspector-empty-facts')).toBeNull();
  });

  it('只出现已处置审批时保留跳转，不出现待审批、计划、产物或合并空态', () => {
    render(inspector({ approvalItems: [{ approvalKey: 'old', toolName: 'read', status: 'granted' }] }));
    const facts = within(screen.getByTestId('workbench-inspector-facts'));
    expect(facts.getByText(i18n.t('workbench.inspector.decidedApprovals'))).toBeTruthy();
    expect(facts.getByTestId('workbench-inspector-approval').textContent).toContain('read');
    expect(facts.getByTestId('workbench-inspector-approval-jump')).toBeTruthy();
    expect(facts.queryByText(i18n.t('workbench.v2.pendingApprovals'))).toBeNull();
    expect(facts.queryByText(i18n.t('workbench.inspector.plan'))).toBeNull();
    expect(facts.queryByText(i18n.t('workbench.inspector.artifacts'))).toBeNull();
    expect(facts.queryByTestId('workbench-inspector-empty-facts')).toBeNull();
  });

  it('待审批不折叠，产物和已处置审批可分别展开，切换会话时收起', () => {
    const approvals = (status: string) => Array.from({ length: 4 }, (_, index) => ({
      approvalKey: `${status}-${index}`, toolName: `tool-${status}-${index}`, status,
    }));
    const detail = {
      approvalItems: [...approvals('granted'), ...approvals('pending')],
      artifacts: Array.from({ length: 4 }, (_, index) => ({
        id: `a-${index}`, name: `${index}.txt`, size: 256, createdAt: null,
        downloadUrl: `/tasks/executions/exec-1/artifacts/${index}.txt`,
        previewUrl: `/tasks/executions/exec-1/artifacts/${index}.txt/preview`,
      })),
      phase: 'verify', waitingFor: 'review', conclusion: { ok: true },
    };
    const { rerender } = render(inspector(detail));
    const pane = screen.getByTestId('workbench-inspector-facts');
    const facts = within(pane);
    const headings = facts.getAllByRole('heading').map((node) => node.textContent);
    expect(headings.slice(0, 4)).toEqual(['待审批4', '产物4', '计划', '已处置审批4']);
    expect(facts.getByText('verify')).toBeTruthy();
    expect(facts.getByText('review')).toBeTruthy();
    expect(facts.getByText(/"ok": true/)).toBeTruthy();
    expect(facts.getAllByText(/^tool-pending-/)).toHaveLength(4);
    for (const item of facts.getAllByText(/^tool-pending-/)) expect(item.closest('details')).toBeNull();
    const moreFiles = facts.getByText('3.txt').closest('details')!;
    const moreDecisions = facts.getByText('tool-granted-3').closest('details')!;
    expect(moreFiles.open).toBe(false);
    fireEvent.click(moreFiles.querySelector('summary')!);
    expect(moreFiles.open).toBe(true);
    expect(within(moreFiles).getByTestId('workbench-artifact-preview')).toBeTruthy();
    expect(within(moreFiles).getByTestId('workbench-artifact-download')).toBeTruthy();
    expect(moreDecisions.open).toBe(false);
    fireEvent.click(moreDecisions.querySelector('summary')!);
    expect(moreDecisions.open).toBe(true);
    rerender(inspector({ ...detail, sessionId: 'demo-03' }));
    expect(screen.getByText('3.txt').closest('details')?.open).toBe(false);
    expect(screen.getByText('tool-granted-3').closest('details')?.open).toBe(false);
  });
});
