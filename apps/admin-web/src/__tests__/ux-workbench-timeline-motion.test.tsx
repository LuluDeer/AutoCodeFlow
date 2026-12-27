/**
 * UX-OPT-1：工作台时间线微交互与流式动效回归单测。
 *
 * 验收级别：单测 / 内存替身（jsdom + fake timers + 静态 CSS 契约自检）。
 * 覆盖：
 *  1. StreamingReasoningPanel（单行动态摘要头、grid-template-rows 展开/折叠、正文开始后自动收敛、用户手动展开锁定、持久化 reasoning step、流式光标）；
 *  2. ToolElapsedBadge（running/queued 100ms 跳表、reduced-motion 1s 降频、运行态转终态 450ms 边框高亮）；
 *  3. TimelineScrollPill（follow=false 累计未读步骤/工具/审批、smooth/auto 降级滚动并清零、新审批 warning 边框与轻弹提示）；
 *  4. ApprovalCardFeedback（聚焦渐显 Y/N 键帽、>10m 琥珀 / >30m 危险等待时长感知、键盘裁决 260ms 缩放确认）；
 *  5. ux-workbench-timeline.css 静态守卫（零 transition: all、亮暗双主题 token、完整 reduced-motion 降级）。
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLanguage } from '../i18n';
import WorkbenchTimeline from '../components/workbench/WorkbenchTimeline';
import { extractLatestReasoningLine } from '../components/workbench/StreamingReasoningPanel';
import { TOOL_TERMINAL_FLASH_MS } from '../components/workbench/ToolElapsedBadge';
import { APPROVAL_KBD_CONFIRM_MS } from '../components/workbench/ApprovalCardFeedback';
import type { WorkbenchLiveTextDetail } from '../pages/workbench/stream';
import type {
  WorkbenchApprovalItem,
  WorkbenchToolCall,
} from '../pages/workbench/types-public';

const originalMatchMedia = Object.getOwnPropertyDescriptor(window, 'matchMedia');

function mockReducedMotion(reduced: boolean) {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    configurable: true,
    value: (query: string) =>
      ({
        matches: reduced && query.includes('prefers-reduced-motion'),
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
      }) as unknown as MediaQueryList,
  });
}

function makeDetail(overrides: Partial<WorkbenchLiveTextDetail> = {}): WorkbenchLiveTextDetail {
  return {
    sessionId: 's-motion-1',
    kind: 'chat',
    status: 'running',
    steps: [{ seq: 1, role: 'user', content: '帮我巡检环境' }],
    toolCalls: [],
    approvalItems: [],
    artifacts: [],
    ...overrides,
  };
}

function makeToolCall(overrides: Partial<WorkbenchToolCall> = {}): WorkbenchToolCall {
  return {
    id: 'tc-1',
    toolName: 'terminal_run',
    status: 'running',
    argsPreview: 'uptime',
    outputPreview: '',
    ...overrides,
  };
}

function makeApproval(overrides: Partial<WorkbenchApprovalItem> = {}): WorkbenchApprovalItem {
  return {
    approvalKey: 'ap-ux-1',
    toolName: 'terminal_send',
    status: 'pending',
    canDecide: true,
    canWithdraw: false,
    sessionGrantEligible: false,
    ...overrides,
  };
}

function openProcessFold() {
  const header = document.querySelector('.cxwb-process-fold .ant-collapse-header');
  if (header) fireEvent.click(header);
}

beforeEach(async () => {
  mockReducedMotion(false);
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  await setLanguage('zh');
});

afterEach(async () => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  if (originalMatchMedia) {
    Object.defineProperty(window, 'matchMedia', originalMatchMedia);
  } else {
    Reflect.deleteProperty(window, 'matchMedia');
  }
  await setLanguage('zh');
});

describe('1. StreamingReasoningPanel 与流式脉动光标', () => {
  it('extractLatestReasoningLine 抽取末尾非空行并清理 markdown 前缀与截断超长文本', () => {
    expect(extractLatestReasoningLine('第一行\n\n- 正在检查端口状态\n   \n')).toBe('正在检查端口状态');
    const longLine = 'A'.repeat(90);
    const preview = extractLatestReasoningLine(longLine, 20);
    expect(preview).toBe(`${'A'.repeat(20)}…`);
  });

  it('流式思考期展示单行摘要头与实时耗时，正文开始输出且未手动展开时自动收敛折叠，并挂脉动光标', () => {
    vi.useFakeTimers();
    const base = new Date('2026-12-26T10:00:00.000Z').getTime();
    vi.setSystemTime(base);

    const initialDetail = makeDetail({
      liveReasoningText: '步骤一：收集依赖\n步骤二：校验集群健康度',
    });

    const { rerender } = render(
      <WorkbenchTimeline
        detail={initialDetail}
        live
        actingKey={null}
        hideError
        onDecide={vi.fn()}
        onRetry={vi.fn()}
      />,
    );

    const reasoning = screen.getByTestId('workbench-live-draft-reasoning');
    expect(reasoning.getAttribute('data-streaming')).toBe('true');
    expect(reasoning.getAttribute('data-expanded')).toBe('true');
    expect(reasoning.textContent).toContain('正在思考');
    expect(screen.getByTestId('workbench-reasoning-preview').textContent).toBe('步骤二：校验集群健康度');
    expect(screen.queryByTestId('workbench-stream-cursor')).toBeNull();

    act(() => {
      vi.advanceTimersByTime(1400);
    });
    expect(screen.getByTestId('workbench-reasoning-elapsed').textContent).toBe('1.4s');

    // 正文开始流式输出：未手动展开时自动收敛折叠，且正文末尾挂脉动光标
    rerender(
      <WorkbenchTimeline
        detail={makeDetail({
          liveReasoningText: '步骤一：收集依赖\n步骤二：校验集群健康度',
          liveStreamText: '已完成环境检查，结果如下：',
        })}
        live
        actingKey={null}
        hideError
        onDecide={vi.fn()}
        onRetry={vi.fn()}
      />,
    );

    const collapsed = screen.getByTestId('workbench-live-draft-reasoning');
    expect(collapsed.getAttribute('data-streaming')).toBe('false');
    expect(collapsed.getAttribute('data-expanded')).toBe('false');
    expect(collapsed.textContent).toContain('已思考');
    expect(screen.getByTestId('workbench-reasoning-elapsed').textContent).toBe('1.4s');
    expect(screen.getByTestId('workbench-stream-cursor')).toBeTruthy();

    // 点击摘要头可平滑展开/折叠
    const toggleBtn = within(collapsed).getByRole('button');
    fireEvent.click(toggleBtn);
    expect(collapsed.getAttribute('data-expanded')).toBe('true');
    expect(toggleBtn.getAttribute('aria-expanded')).toBe('true');

    // 手动展开后，后续正文增量更新不得把面板强制折叠回去
    rerender(
      <WorkbenchTimeline
        detail={makeDetail({
          liveReasoningText: '步骤一：收集依赖\n步骤二：校验集群健康度',
          liveStreamText: '已完成环境检查，结果如下：\n1. CPU 正常',
        })}
        live
        actingKey={null}
        hideError
        onDecide={vi.fn()}
        onRetry={vi.fn()}
      />,
    );
    expect(screen.getByTestId('workbench-live-draft-reasoning').getAttribute('data-expanded')).toBe('true');

    // live=false 时不再显示流式脉动光标
    rerender(
      <WorkbenchTimeline
        detail={makeDetail({
          liveStreamText: '已完成环境检查',
        })}
        live={false}
        actingKey={null}
        hideError
        onDecide={vi.fn()}
        onRetry={vi.fn()}
      />,
    );
    expect(screen.queryByTestId('workbench-stream-cursor')).toBeNull();
  });

  it('持久化 role=reasoning 步骤使用 StreamingReasoningPanel 默认折叠且支持英文化', async () => {
    await setLanguage('en');
    render(
      <WorkbenchTimeline
        detail={makeDetail({
          status: 'succeeded',
          steps: [
            { seq: 1, role: 'user', content: 'Check logs' },
            { seq: 2, role: 'reasoning', content: 'Inspecting log tail\nNo error found' },
            { seq: 3, role: 'assistant', content: 'All clear.' },
          ],
        })}
        live={false}
        actingKey={null}
        hideError
        onDecide={vi.fn()}
        onRetry={vi.fn()}
      />,
    );

    openProcessFold();
    const step = document.querySelector('[data-testid="workbench-step"][data-role="reasoning"]') as HTMLElement;
    expect(step).not.toBeNull();
    const panel = within(step).getByTestId('workbench-reasoning-panel');
    expect(panel.getAttribute('data-expanded')).toBe('false');
    expect(panel.getAttribute('data-streaming')).toBe('false');
    expect(panel.textContent).toContain('Thought');
    expect(within(panel).getByTestId('workbench-reasoning-preview').textContent).toBe('No error found');
    expect(within(panel).queryByTestId('workbench-reasoning-elapsed')).toBeNull();

    fireEvent.click(within(panel).getByRole('button'));
    expect(panel.getAttribute('data-expanded')).toBe('true');
  });
});

describe('2. ToolElapsedBadge 实时跳表与运行态转终态 450ms 高亮', () => {
  it('running / queued 工具按 createdAt 每 100ms 跳表显示 1.2s，卸载严格 clearInterval', () => {
    vi.useFakeTimers();
    const base = new Date('2026-12-26T10:00:00.000Z').getTime();
    vi.setSystemTime(base);

    const setIntervalSpy = vi.spyOn(window, 'setInterval');
    const clearIntervalSpy = vi.spyOn(window, 'clearInterval');

    const { unmount } = render(
      <WorkbenchTimeline
        detail={makeDetail({
          toolCalls: [
            makeToolCall({ id: 'tc-run', status: 'running', createdAt: new Date(base).toISOString() }),
            makeToolCall({ id: 'tc-queue', toolName: 'queue_job', status: 'queued', createdAt: new Date(base).toISOString() }),
          ],
        })}
        live
        actingKey={null}
        hideError
        onDecide={vi.fn()}
        onRetry={vi.fn()}
      />,
    );

    openProcessFold();
    const badges = screen.getAllByTestId('workbench-tool-elapsed');
    expect(badges).toHaveLength(2);
    expect(badges[0].textContent).toBe('0.0s');
    expect(badges[0].getAttribute('data-live')).toBe('true');
    expect(setIntervalSpy).toHaveBeenCalledWith(expect.any(Function), 100);

    act(() => {
      vi.advanceTimersByTime(1200);
    });
    expect(badges[0].textContent).toBe('1.2s');
    expect(badges[1].textContent).toBe('1.2s');

    unmount();
    expect(clearIntervalSpy).toHaveBeenCalled();
  });

  it('prefersReducedMotion 下跳表降频至 1000ms，缺少 createdAt 不伪造耗时', () => {
    mockReducedMotion(true);
    vi.useFakeTimers();
    const base = new Date('2026-12-26T10:00:00.000Z').getTime();
    vi.setSystemTime(base);

    const setIntervalSpy = vi.spyOn(window, 'setInterval');

    render(
      <WorkbenchTimeline
        detail={makeDetail({
          toolCalls: [
            makeToolCall({ id: 'tc-rm', status: 'running', createdAt: new Date(base).toISOString() }),
            makeToolCall({ id: 'tc-no-ts', toolName: 'no_ts', status: 'running', createdAt: null }),
          ],
        })}
        live
        actingKey={null}
        hideError
        onDecide={vi.fn()}
        onRetry={vi.fn()}
      />,
    );

    openProcessFold();
    const badges = screen.getAllByTestId('workbench-tool-elapsed');
    expect(badges).toHaveLength(1);
    expect(setIntervalSpy).toHaveBeenCalledWith(expect.any(Function), 1000);

    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(badges[0].textContent).toBe('0.0s');

    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(badges[0].textContent).toBe('1.0s');
  });

  it('运行态转终态时触发一次 450ms 状态边框轻高亮过渡', () => {
    vi.useFakeTimers();
    const base = new Date('2026-12-26T10:00:00.000Z').getTime();
    vi.setSystemTime(base);

    const { rerender } = render(
      <WorkbenchTimeline
        detail={makeDetail({
          toolCalls: [
            makeToolCall({ id: 'tc-flash', status: 'running', createdAt: new Date(base).toISOString() }),
          ],
        })}
        live
        actingKey={null}
        hideError
        onDecide={vi.fn()}
        onRetry={vi.fn()}
      />,
    );

    openProcessFold();
    const fold = document.querySelector('[data-testid="workbench-tool-card"] .cxwb-msg-fold') as HTMLElement;
    expect(fold.getAttribute('data-terminal-flash')).toBeNull();

    // 转入成功终态
    rerender(
      <WorkbenchTimeline
        detail={makeDetail({
          toolCalls: [
            makeToolCall({
              id: 'tc-flash',
              status: 'succeeded',
              createdAt: new Date(base).toISOString(),
              stateChangedAt: new Date(base + 800).toISOString(),
            }),
          ],
        })}
        live
        actingKey={null}
        hideError
        onDecide={vi.fn()}
        onRetry={vi.fn()}
      />,
    );

    expect(fold.getAttribute('data-terminal-flash')).toBe('success');
    expect(fold.className).toContain('wb-ux-tool-fold--flash-success');

    act(() => {
      vi.advanceTimersByTime(TOOL_TERMINAL_FLASH_MS);
    });
    expect(fold.getAttribute('data-terminal-flash')).toBeNull();
    expect(fold.className).not.toContain('wb-ux-tool-fold--flash-success');
  });
});

describe('3. TimelineScrollPill 未读计数胶囊与新审批轻弹', () => {
  function scrollUp(scrollEl: HTMLElement) {
    Object.defineProperty(scrollEl, 'scrollHeight', { value: 1200, configurable: true });
    Object.defineProperty(scrollEl, 'clientHeight', { value: 400, configurable: true });
    Object.defineProperty(scrollEl, 'scrollTop', { value: 100, writable: true, configurable: true });
    fireEvent.scroll(scrollEl);
  }

  it('follow=false 累计新增步骤/工具/审批，新审批切 warning 边框与轻弹，点击走 smooth/auto 滚动并清零', () => {
    vi.useFakeTimers();
    const initial = makeDetail({
      steps: [{ seq: 1, role: 'user', content: '第一句' }],
      toolCalls: [],
      approvalItems: [],
    });

    const { rerender } = render(
      <WorkbenchTimeline
        detail={initial}
        live
        actingKey={null}
        hideError
        onDecide={vi.fn()}
        onRetry={vi.fn()}
      />,
    );

    expect(screen.queryByTestId('workbench-timeline-back-latest')).toBeNull();

    const scrollEl = document.querySelector('.cxwb-timeline-scroll') as HTMLDivElement;
    const scrollToSpy = vi.fn();
    scrollEl.scrollTo = scrollToSpy;

    // 向上滚动离开底部
    scrollUp(scrollEl);
    const pill = screen.getByTestId('workbench-timeline-back-latest');
    expect(pill.className).toContain('cxwb-back-latest');
    expect(pill.className).toContain('wb-ux-back-latest');
    expect(pill.textContent).toContain('回到底部');
    expect(pill.getAttribute('data-unread-count')).toBe('0');

    // 新增 1 个步骤 + 1 个工具调用 => 2 条新动态
    rerender(
      <WorkbenchTimeline
        detail={makeDetail({
          steps: [
            { seq: 1, role: 'user', content: '第一句' },
            { seq: 2, role: 'assistant', content: '处理中' },
          ],
          toolCalls: [makeToolCall({ id: 'tc-new' })],
          approvalItems: [],
        })}
        live
        actingKey={null}
        hideError
        onDecide={vi.fn()}
        onRetry={vi.fn()}
      />,
    );

    const pillWithUnread = screen.getByTestId('workbench-timeline-back-latest');
    expect(pillWithUnread.getAttribute('data-unread-count')).toBe('2');
    expect(pillWithUnread.textContent).toContain('回到底部 · 2 条新动态');
    expect(pillWithUnread.getAttribute('data-has-new-approval')).toBe('false');

    // 新审批到达：总未读 3，切换 warning 边框与轻弹提示
    rerender(
      <WorkbenchTimeline
        detail={makeDetail({
          steps: [
            { seq: 1, role: 'user', content: '第一句' },
            { seq: 2, role: 'assistant', content: '处理中' },
          ],
          toolCalls: [makeToolCall({ id: 'tc-new' })],
          approvalItems: [makeApproval({ approvalKey: 'ap-new-1' })],
        })}
        live
        actingKey={null}
        hideError
        onDecide={vi.fn()}
        onRetry={vi.fn()}
      />,
    );

    const pillApproval = screen.getByTestId('workbench-timeline-back-latest');
    expect(pillApproval.getAttribute('data-unread-count')).toBe('3');
    expect(pillApproval.getAttribute('data-has-new-approval')).toBe('true');
    expect(pillApproval.getAttribute('data-approval-nudge')).toBe('true');
    expect(pillApproval.className).toContain('wb-ux-scroll-pill--warning');
    expect(pillApproval.className).toContain('wb-ux-scroll-pill--nudge');
    expect(pillApproval.textContent).toContain('回到底部 · 3 条新动态');

    // 点击回到底部：smooth 滚动并清零未读、隐藏胶囊
    fireEvent.click(pillApproval);
    expect(scrollToSpy).toHaveBeenCalledWith({ top: 1200, behavior: 'smooth' });
    expect(screen.queryByTestId('workbench-timeline-back-latest')).toBeNull();

    // prefers-reduced-motion=true 下再次离心并点击：behavior 降级为 auto
    mockReducedMotion(true);
    scrollUp(scrollEl);
    const pillReduced = screen.getByTestId('workbench-timeline-back-latest');
    expect(pillReduced.getAttribute('data-unread-count')).toBe('0');
    expect(pillReduced.getAttribute('data-has-new-approval')).toBe('false');
    fireEvent.click(pillReduced);
    expect(scrollToSpy).toHaveBeenLastCalledWith({ top: 1200, behavior: 'auto' });
  });
});

describe('4. ApprovalCardFeedback 键帽渐显、等待时长分级与 260ms 缩放确认', () => {
  it('聚焦待审批卡时渐显 Y/N 键帽，键盘裁决触发 260ms 缩放确认微反馈', () => {
    vi.useFakeTimers();
    const base = new Date('2026-12-26T10:00:00.000Z').getTime();
    vi.setSystemTime(base);
    const onDecide = vi.fn();

    render(
      <WorkbenchTimeline
        detail={makeDetail({
          status: 'waiting_approval',
          approvalItems: [
            makeApproval({ createdAt: new Date(base - 3 * 60_000).toISOString() }),
          ],
        })}
        live={false}
        actingKey={null}
        hideError
        onDecide={onDecide}
        onRetry={vi.fn()}
      />,
    );

    const card = screen.getByTestId('workbench-approval-card');
    const kbdGrant = screen.getByTestId('workbench-approval-kbd-grant');
    const kbdDeny = screen.getByTestId('workbench-approval-kbd-deny');

    // 未聚焦时键帽隐藏
    expect(kbdGrant.getAttribute('data-visible')).toBe('false');
    expect(kbdDeny.getAttribute('data-visible')).toBe('false');
    expect(kbdGrant.textContent).toBe('Y');
    expect(kbdDeny.textContent).toBe('N');

    // 聚焦待审批卡：键帽渐显
    fireEvent.focus(card);
    expect(card.getAttribute('data-card-focused')).toBe('true');
    expect(kbdGrant.getAttribute('data-visible')).toBe('true');
    expect(kbdDeny.getAttribute('data-visible')).toBe('true');

    // 按 Y 键裁决：触发回调与 260ms 缩放微反馈
    fireEvent.keyDown(card, { key: 'y' });
    expect(onDecide).toHaveBeenCalledExactlyOnceWith('ap-ux-1', 'grant');
    expect(card.getAttribute('data-kbd-confirm')).toBe('grant');
    expect(card.className).toContain('wb-ux-approval-card--kbd-confirm');

    act(() => {
      vi.advanceTimersByTime(APPROVAL_KBD_CONFIRM_MS);
    });
    expect(card.getAttribute('data-kbd-confirm')).toBeNull();

    // 失焦后键帽收敛隐藏
    fireEvent.blur(card, { relatedTarget: document.body });
    expect(card.getAttribute('data-card-focused')).toBe('false');
    expect(kbdGrant.getAttribute('data-visible')).toBe('false');
  });

  it('等待时长感知：<=10m 常规、>10m 琥珀色、>30m 危险色，且已决卡不展示', () => {
    vi.useFakeTimers();
    const now = new Date('2026-12-26T11:00:00.000Z').getTime();
    vi.setSystemTime(now);

    render(
      <WorkbenchTimeline
        detail={makeDetail({
          status: 'waiting_approval',
          approvalItems: [
            makeApproval({ approvalKey: 'ap-normal', createdAt: new Date(now - 5 * 60_000).toISOString() }),
            makeApproval({ approvalKey: 'ap-warn', createdAt: new Date(now - 15 * 60_000).toISOString() }),
            makeApproval({ approvalKey: 'ap-danger', createdAt: new Date(now - 35 * 60_000).toISOString() }),
            makeApproval({ approvalKey: 'ap-done', status: 'granted', createdAt: new Date(now - 40 * 60_000).toISOString() }),
          ],
        })}
        live={false}
        actingKey={null}
        hideError
        onDecide={vi.fn()}
        onRetry={vi.fn()}
      />,
    );

    const waits = screen.getAllByTestId('workbench-approval-wait');
    // 只有 3 张 pending 卡展示等待时长，已决卡不展示
    expect(waits).toHaveLength(3);

    expect(waits[0].getAttribute('data-wait-urgency')).toBe('normal');
    expect(waits[0].textContent).toContain('5m');

    expect(waits[1].getAttribute('data-wait-urgency')).toBe('warning');
    expect(waits[1].className).toContain('wb-ux-approval-wait--warning');
    expect(waits[1].textContent).toContain('15m');

    expect(waits[2].getAttribute('data-wait-urgency')).toBe('danger');
    expect(waits[2].className).toContain('wb-ux-approval-wait--danger');
    expect(waits[2].textContent).toContain('35m');
  });
});

describe('5. ux-workbench-timeline.css 静态守卫（零 transition: all / 双主题 / reduced-motion）', () => {
  const cssPath = join(__dirname, '..', 'styles', 'ux-workbench-timeline.css');
  const rawCss = readFileSync(cssPath, 'utf-8');
  const cssNoComments = rawCss.replace(/\/\*[\s\S]*?\*\//g, '');

  it('禁止 transition: all 与硬编码 hex 色值', () => {
    expect(cssNoComments).not.toMatch(/transition(?:-property)?\s*:[^;]*\ball\b/i);
    expect(cssNoComments).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });

  it('包含显式 GPU 合成（opacity, transform）过渡、零 grid-template-rows 布局过渡、亮暗双主题 token 与完整 reduced-motion 降级', () => {
    expect(cssNoComments).toContain('opacity, transform');
    expect(cssNoComments).not.toMatch(/transition(?:-property)?\s*:[^;]*\bgrid-template-rows\b/i);
    expect(cssNoComments).toMatch(/:root\s*\{/);
    expect(cssNoComments).toMatch(/html\[data-theme='dark'\]/);
    expect(cssNoComments).toContain('@media (prefers-reduced-motion: reduce)');
    const reducedBlock = cssNoComments.split('@media (prefers-reduced-motion: reduce)')[1] ?? '';
    expect(reducedBlock).toContain('.wb-ux-stream-cursor');
    expect(reducedBlock).toContain('animation: none');
    expect(reducedBlock).toContain('transition-duration: 0.001ms');
  });
});
