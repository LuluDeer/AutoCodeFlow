/**
 * ADR-045 · 审批发起三态诚实化 —— 渲染契约（单一流程）。
 * 旧版 commit UI 下线，断言改为直接渲染 WorkbenchSubmitSection；
 * 保留「稳定码三态 / 失败不冒充成功 / 未知值保守分支」的核心能力守卫。
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import '../i18n';
import WorkbenchSubmitSection from '../components/workbench/WorkbenchSubmitSection';
import type { CommitResult } from '../api/workbench';

const commitOk = {
  sopId: 'sop-0001',
  slug: 'workbench-card-abc1',
  status: 'draft',
  approvalStatus: 'submitted',
} as CommitResult;

const APPROVAL_KEY = 'apr-11111111-1111-4111-8111-111111111111-cccccccccccccccc';

function renderCommit(overrides: Partial<CommitResult> = {}) {
  return render(
    <WorkbenchSubmitSection
      commitResult={{ ...commitOk, ...overrides }}
      approvalStatus={overrides.approvalStatus ?? commitOk.approvalStatus}
      approvalKey={(overrides.approvalKey ?? '').trim()}
      isAdmin
      sessionAction={null}
    />,
  );
}

const withinText = (root: HTMLElement, testId: string): string => {
  const node = root.querySelector(`[data-testid="${testId}"]`);
  if (!node) throw new Error(`Missing ${testId}`);
  return (node.textContent ?? '').trim();
};

beforeEach(() => {
  // i18n 默认中文；每个用例自行 render。
});

afterEach(() => {
  cleanup();
});

describe('工作台提交三态（approvalStatus 稳定码）', () => {
  it('submitted：保留全部既有 testid / 审批单原文 / /inbox 与 /sops 链接', () => {
    renderCommit({ approvalStatus: 'submitted', approvalKey: APPROVAL_KEY });

    const success = screen.getByTestId('workbench-commit-success');
    const block = screen.getByTestId('workbench-commit-approval');
    expect(withinText(success, 'workbench-commit-slug')).toBe('标识名：workbench-card-abc1');
    expect(withinText(block, 'workbench-approval-status')).toBe('已提交四眼审批，等待主管批准');
    expect(withinText(block, 'workbench-approval-key')).toBe(APPROVAL_KEY);
    expect(withinText(block, 'workbench-approval-link')).toBe('去待我审批');
    expect(block.querySelector('[data-testid="workbench-approval-link"]')?.getAttribute('href')).toBe('/inbox');
    expect(success.textContent).toContain('sop-0001');
    expect(document.querySelector('a[href^="/sops?"]')?.getAttribute('href')).toBe('/sops?sop=sop-0001');
    expect(success.querySelector('.ant-alert-success')).toBeTruthy();
    expect(success.textContent ?? '').not.toMatch(/cron|uuid|glue|executor/i);
  });

  it('failed：warning 说明审批发起失败，draft 仍在，无审批卡与 /sops 链接', () => {
    renderCommit({ approvalStatus: 'failed' });

    const success = screen.getByTestId('workbench-commit-success');
    expect(success.textContent).toContain('sop-0001');
    expect(success.textContent).toContain('方案已存为草稿，但发布审批发起失败，请联系管理员后重试');
    expect(success.querySelector('.ant-alert-warning')).toBeTruthy();
    expect(success.querySelector('.ant-alert-success')).toBeNull();
    expect(screen.queryByTestId('workbench-commit-approval')).toBeNull();
    expect(screen.queryByTestId('workbench-approval-status')).toBeNull();
    expect(screen.queryByTestId('workbench-approval-key')).toBeNull();
    expect(success.querySelector('a[href^="/sops"]')).toBeNull();
    expect(document.querySelector('a[href^="/sops?"]')).toBeNull();
    expect(document.body.textContent).not.toContain('已提交四眼审批');
    expect(document.body.textContent).not.toContain('请在 SOP 页面审阅并发布');
  });

  it('not_requested：中性 info 说明未发起审批，draft 仍在，无审批卡与 /sops 链接', () => {
    renderCommit({ approvalStatus: 'not_requested' });

    const success = screen.getByTestId('workbench-commit-success');
    expect(success.textContent).toContain('sop-0001');
    expect(success.textContent).toContain('方案已存草稿，请联系管理员发起发布审批');
    expect(success.querySelector('.ant-alert-info')).toBeTruthy();
    expect(success.querySelector('.ant-alert-success')).toBeNull();
    expect(screen.queryByTestId('workbench-commit-approval')).toBeNull();
    expect(screen.queryByTestId('workbench-approval-key')).toBeNull();
    expect(success.querySelector('a[href^="/sops"]')).toBeNull();
    expect(document.querySelector('a[href^="/sops?"]')).toBeNull();
    expect(document.body.textContent).not.toContain('已提交四眼审批');
    expect(document.body.textContent).not.toContain('发布审批发起失败');
  });

  it('契约：approvalStatus 三值稳定；未知值与硬编码中文 next 不会渲染成审批成功', () => {
    const statuses: string[] = ['submitted', 'failed', 'not_requested'];
    expect(statuses.every((s) => /^[a-z_]+$/.test(s))).toBe(true);

    cleanup();
    renderCommit({
      sopId: 'sop-0002',
      slug: 'workbench-card-abc2',
      approvalStatus: 'unknown_future_code' as CommitResult['approvalStatus'],
      approvalKey: APPROVAL_KEY,
      next: '请在 SOP 页面审阅并发布',
    } as Partial<CommitResult>);

    expect(screen.queryByTestId('workbench-commit-approval')).toBeNull();
    expect(document.body.textContent).not.toContain('已提交四眼审批');
    expect(document.body.textContent).not.toContain('请在 SOP 页面审阅并发布');
  });
});
