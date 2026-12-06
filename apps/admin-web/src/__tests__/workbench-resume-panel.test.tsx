/**
 * 工作台会话面板明细：工具名/状态/错误、审批入口、产物下载入口。
 * 验收级别：单测 / 内存替身（直接喂视图对象，不触网）。
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import { setLanguage } from '../i18n';
import WorkbenchSessionPanel, { type WorkbenchSessionView, safeSessionHref } from '../components/workbench/WorkbenchSessionPanel';

const SESSION_ID = '22222222-2222-4222-8222-222222222222';
const APPROVAL_KEY = `apr-${SESSION_ID}-abcdef0123456789`;
const DOWNLOAD_URL = '/api/tasks/executions/44444444-4444-4444-8444-444444444444/artifacts/report.md';

const session: WorkbenchSessionView = {
  sessionId: SESSION_ID,
  kind: 'sop_authoring',
  status: 'waiting_input',
  stepCount: 1,
  steps: [{ seq: 1, role: 'assistant', contentPreview: 'draft step' }],
  toolCallCount: 1,
  toolCalls: [{
    toolName: 'sop_get',
    status: 'error',
    errorSummary: 'target not found',
  }],
  approvals: { pending: 1 },
  approvalItems: [{
    approvalKey: APPROVAL_KEY,
    toolName: 'sop_publish',
    status: 'pending',
    reason: 'release gate',
    reviewUrl: `/agent-sessions?session=${SESSION_ID}&tab=approvals&approvalKey=${APPROVAL_KEY}`,
  }],
  artifacts: [{
    id: '33333333-3333-4333-8333-333333333333',
    name: 'report.md',
    size: 12,
    downloadUrl: DOWNLOAD_URL,
  }],
};

beforeEach(async () => {
  await setLanguage('zh');
});

afterEach(async () => {
  cleanup();
  await setLanguage('zh');
});

describe('workbench resume - panel details', () => {
  it('工具调用至少展示工具名/状态/错误摘要', () => {
    render(<WorkbenchSessionPanel session={session} />);

    const call = screen.getByTestId('workbench-session-tool-call');
    expect(call.textContent).toContain('sop_get');
    expect(call.textContent).toContain('error');
    expect(screen.getByTestId('workbench-session-tool-error').textContent).toBe('target not found');
  });

  it('审批项展示业务键与管理员入口，产物名可点击下载', () => {
    render(<WorkbenchSessionPanel session={session} />);

    const item = screen.getByTestId('workbench-session-approval-item');
    expect(item.textContent).toContain(APPROVAL_KEY);
    expect(screen.getByTestId('workbench-session-approval-link').getAttribute('href')).toContain(APPROVAL_KEY);
    const artifact = screen.getByTestId('workbench-session-artifact-link');
    expect(artifact.textContent).toContain('report.md');
    expect(artifact.getAttribute('href')).toBe(DOWNLOAD_URL);
  });

  it('普通用户没有审批处置入口时只展示状态，不伪造链接', () => {
    render(<WorkbenchSessionPanel session={{
      ...session,
      approvalItems: [{ ...session.approvalItems![0], reviewUrl: null }],
    }} />);

    expect(screen.queryByTestId('workbench-session-approval-link')).toBeNull();
    expect(screen.getByTestId('workbench-session-approval-item').textContent).toContain(APPROVAL_KEY);
  });
});

/**
 * 反证基线（audit-open-redirect 残留）：
 *   恢复 `href={item.reviewUrl}` / `href={a.downloadUrl}` 的裸用法 ⇒
 *   下列用例全部失败（旧实现把任意真值字符串当 href 渲染）。
 */
describe('workbench resume - 面板 URL 纵深防御（反证）', () => {
  it('纯函数只放行站内相对路径，拒绝危险 scheme / 协议相对外链 / 反斜杠 / 控制符', () => {
    expect(safeSessionHref(DOWNLOAD_URL)).toBe(DOWNLOAD_URL);
    const safeReview = `/agent-sessions?session=${SESSION_ID}&tab=approvals`;
    expect(safeSessionHref(safeReview)).toBe(safeReview);

    for (const bad of [
      'javascript:alert(document.domain)',
      'JaVaScRiPt:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'vbscript:msgbox(1)',
      'mailto:attacker@evil.example',
      'https://evil.example/phish',
      '//evil.example/phish',
      '/\\evil.example/phish',
      '/agent-\nsessions',
      '/\t/evil.example',
    ]) {
      expect(safeSessionHref(bad), bad).toBeUndefined();
    }
    expect(safeSessionHref(null)).toBeUndefined();
    expect(safeSessionHref(undefined)).toBeUndefined();
    expect(safeSessionHref('')).toBeUndefined();
    expect(safeSessionHref('   ')).toBeUndefined();
  });

  it('反证：reviewUrl 被污染时审批入口不渲染为可点链接', () => {
    render(<WorkbenchSessionPanel session={{
      ...session,
      approvalItems: [{ ...session.approvalItems![0], reviewUrl: 'javascript:alert(document.domain)' }],
    }} />);

    expect(screen.queryByTestId('workbench-session-approval-link')).toBeNull();
    expect(screen.getByTestId('workbench-session-approval-item').textContent).toContain(APPROVAL_KEY);
  });

  it('反证：downloadUrl 被污染时产物名降级为纯文本', () => {
    render(<WorkbenchSessionPanel session={{
      ...session,
      artifacts: [{ ...session.artifacts![0], downloadUrl: 'data:text/html,<script>alert(1)</script>' }],
    }} />);

    expect(screen.queryByTestId('workbench-session-artifact-link')).toBeNull();
    expect(screen.getByTestId('workbench-session-artifacts').textContent).toContain('report.md');
  });

  it('反证：协议相对外链 //evil.example 不产生 href，合法相对路径仍可点', () => {
    const evil = '//evil.example/phish';
    const { container, unmount } = render(<WorkbenchSessionPanel session={{
      ...session,
      approvalItems: [{ ...session.approvalItems![0], reviewUrl: evil }],
      artifacts: [{ ...session.artifacts![0], downloadUrl: evil }],
    }} />);
    expect(screen.queryByTestId('workbench-session-approval-link')).toBeNull();
    expect(screen.queryByTestId('workbench-session-artifact-link')).toBeNull();
    expect(container.innerHTML).not.toContain('evil.example');
    unmount();

    render(<WorkbenchSessionPanel session={session} />);
    expect(screen.getByTestId('workbench-session-approval-link').getAttribute('href')).toContain(APPROVAL_KEY);
    expect(screen.getByTestId('workbench-session-artifact-link').getAttribute('href')).toBe(DOWNLOAD_URL);
  });

  it('新标签页不变量：一旦带 target=_blank，必须同时带 noopener 与 noreferrer', () => {
    const { container } = render(<WorkbenchSessionPanel session={session} />);
    for (const id of ['workbench-session-approval-link', 'workbench-session-artifact-link']) {
      const el = screen.getByTestId(id);
      if (el.getAttribute('target') === '_blank') {
        const rel = el.getAttribute('rel') ?? '';
        expect(rel, id).toContain('noopener');
        expect(rel, id).toContain('noreferrer');
      }
    }
    // 当前两处均未开新标签页；antd Typography.Link 在 target=_blank 时自动补
    // rel="noopener noreferrer"（node_modules/antd/es/typography/Link.js:22）。
    expect(container.querySelectorAll('a[target="_blank"]').length).toBe(0);
  });
});
