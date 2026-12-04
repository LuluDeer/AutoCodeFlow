/**
 * ADR-045 · 发布审批三态诚实反馈的渲染契约。
 * 单一流程下线了旧版 commit UI；这些断言改为直接渲染展示组件 WorkbenchSubmitSection，
 * 保留「审批三态 / 权限深链 / 不冒充成功」的核心能力守卫，不再依赖 legacy toggle。
 * 验收级别：单测 / 内存替身（不触网）。
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { setLanguage } from '../i18n';
import WorkbenchSubmitSection from '../components/workbench/WorkbenchSubmitSection';
import type { CommitResult } from '../api/workbench';

const commitOk: CommitResult = {
  sopId: 'sop-0001',
  slug: 'workbench-card-abc1',
  status: 'draft',
  approvalStatus: 'submitted',
  // 废弃字段刻意留在 fixture：前端若仍渲染它，下面「无硬编码中文」断言会红。
  next: '请在 SOP 页面审阅并发布',
};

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

beforeEach(async () => {
  await setLanguage('zh');
});

afterEach(async () => {
  cleanup();
  await setLanguage('zh');
});

describe('ADR-045 发布审批状态', () => {
  it('submitted：success Alert + 状态文案 + 审批单标识原文 + /inbox + 既有 /sops 深链', () => {
    renderCommit({ approvalKey: APPROVAL_KEY });

    const block = screen.getByTestId('workbench-commit-approval');
    expect(withinText(block, 'workbench-approval-status')).toBe('已提交四眼审批，等待主管批准');
    expect(withinText(block, 'workbench-approval-key')).toBe(APPROVAL_KEY);
    expect(withinText(block, 'workbench-approval-link')).toBe('去待我审批');
    expect(block.querySelector('[data-testid="workbench-approval-link"]')?.getAttribute('href')).toBe('/inbox');
    const card = screen.getByTestId('workbench-commit-success');
    expect(card.querySelector('.ant-alert-success')).not.toBeNull();
    expect(card.textContent).toContain('sop-0001');
    expect(card.textContent).toContain('workbench-card-abc1');
    expect(card.textContent).toContain('后续步骤：方案卡已提交发布审批，待主管四眼批准');
    expect(screen.getByRole('link', { name: '去 SOP 页审阅' }).getAttribute('href')).toBe('/sops?sop=sop-0001');
    expect(card.textContent ?? '').not.toMatch(/cron|uuid|glue|executor/i);
  });

  it('failed（审批发起异常）：warning Alert + 草稿保留 + 无 /sops 链接 + 无审批卡', () => {
    renderCommit({ approvalStatus: 'failed' });

    const card = screen.getByTestId('workbench-commit-success');
    expect(card.querySelector('.ant-alert-warning')).not.toBeNull();
    expect(card.querySelector('.ant-alert-success')).toBeNull();
    expect(card.textContent).toContain('方案已存为草稿，但发布审批发起失败，请联系管理员后重试');
    expect(card.textContent).toContain('草稿');
    expect(card.textContent).toContain('sop-0001');
    expect(card.textContent).toContain('workbench-card-abc1');
    expect(screen.queryByTestId('workbench-commit-approval')).toBeNull();
    expect(screen.queryByTestId('workbench-approval-status')).toBeNull();
    expect(screen.queryByTestId('workbench-approval-key')).toBeNull();
    expect(screen.queryByTestId('workbench-approval-link')).toBeNull();
    expect(card.querySelector('a[href^="/sops"]')).toBeNull();
    expect(screen.queryByRole('link', { name: '去 SOP 页审阅' })).toBeNull();
    expect(card.textContent).toContain('发布审批发起失败，请勿直接前往 SOP 页；待管理员处理后重试');
    expect(card.textContent).not.toContain('请在 SOP 页面审阅并发布');
    expect(document.body.textContent).not.toContain('已提交四眼审批');
  });

  it('not_requested（端口缺席/非 USER 上下文）：中性 Alert + 无 /sops 链接 + 无审批卡', () => {
    renderCommit({ approvalStatus: 'not_requested' });

    const card = screen.getByTestId('workbench-commit-success');
    expect(card.querySelector('.ant-alert-info')).not.toBeNull();
    expect(card.querySelector('.ant-alert-success')).toBeNull();
    expect(card.querySelector('.ant-alert-warning')).toBeNull();
    expect(card.textContent).toContain('方案已存草稿，请联系管理员发起发布审批');
    expect(card.textContent).toContain('sop-0001');
    expect(screen.queryByTestId('workbench-commit-approval')).toBeNull();
    expect(card.querySelector('a[href^="/sops"]')).toBeNull();
    expect(card.textContent).not.toContain('请在 SOP 页面审阅并发布');
  });

  it('submitted 但 approvalKey 为空白 ⇒ 不渲染空壳审批卡', () => {
    renderCommit({ approvalKey: '   ' });

    expect(screen.queryByTestId('workbench-commit-approval')).toBeNull();
    expect(document.body.textContent).not.toContain('已提交四眼审批');
  });

  it('英文界面 failed 态无硬编码中文：三态文案全走 i18n', async () => {
    await setLanguage('en');
    renderCommit({ approvalStatus: 'failed' });

    const card = screen.getByTestId('workbench-commit-success');
    expect(card.textContent).toContain('release approval request failed');
    expect(card.textContent).not.toMatch(/[\u4e00-\u9fa5]/);
    expect(card.querySelector('a[href^="/sops"]')).toBeNull();
    expect(screen.queryByTestId('workbench-commit-approval')).toBeNull();
  });
});
