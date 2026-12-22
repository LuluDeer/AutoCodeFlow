/**
 * R31 P8 Inspector 步骤锚点 + 共享空态接入。
 *
 * 验收级别：单测 / 内存替身（jsdom），不触网、不启浏览器。
 * 覆盖：
 *  · 「历史 / 最近步骤」行是按钮，带 testid / data-step-seq / jumpToStep aria-label；
 *  · 点击后滚动并聚焦主时间线里的 `[data-testid="workbench-timeline"] [data-step-seq]`；
 *  · 临时 tabIndex=-1 在失焦后还原，目标缺失（折叠 / 截断 / 未渲染）时不抛错；
 *  · 抽屉场景经 InspectorNavigation 转交，关闭后才聚焦；
 *  · 真实 WorkbenchTimeline 的 StepCard 根节点确有 data-step-seq 锚点；
 *  · 无会话空态接入 WorkbenchEmptyState 且既有 testid / 文案键 / 列表保留。
 */
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import i18n, { setLanguage } from '../i18n';
import WorkbenchInspector from '../components/workbench/WorkbenchInspector';
import WorkbenchTimeline from '../components/workbench/WorkbenchTimeline';
import { InspectorNavigation } from '../pages/workbench/inspector-navigation';
import type { WorkbenchSessionDetail, WorkbenchStep } from '../pages/workbench/types-public';

const extraNodes: HTMLElement[] = [];

function step(seq: number, over: Partial<WorkbenchStep> = {}): WorkbenchStep {
  return {
    seq,
    role: seq % 2 === 0 ? 'assistant' : 'user',
    content: `step-${seq} content`,
    createdAt: '2026-12-20T01:02:03.000Z',
    ...over,
  };
}

function session(over: Partial<WorkbenchSessionDetail> = {}): WorkbenchSessionDetail {
  return {
    sessionId: 'session-r31',
    kind: 'chat',
    status: 'succeeded',
    steps: [],
    toolCalls: [],
    approvalItems: [],
    artifacts: [],
    ...over,
  };
}

function renderInspector(detail: WorkbenchSessionDetail | null) {
  return render(
    <MemoryRouter>
      <WorkbenchInspector detail={detail} />
    </MemoryRouter>,
  );
}

function mountTimelineFixture(sequences: number[]): { timeline: HTMLElement; steps: Map<number, HTMLElement> } {
  const timeline = document.createElement('div');
  timeline.setAttribute('data-testid', 'workbench-timeline');
  const steps = new Map<number, HTMLElement>();
  for (const seq of sequences) {
    const card = document.createElement('div');
    card.setAttribute('data-testid', 'workbench-step');
    card.setAttribute('data-step-seq', String(seq));
    card.scrollIntoView = vi.fn();
    timeline.appendChild(card);
    steps.set(seq, card);
  }
  extraNodes.push(timeline);
  document.body.appendChild(timeline);
  return { timeline, steps };
}

beforeEach(async () => {
  await setLanguage('zh');
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => window.setTimeout(() => cb(0), 0));
  vi.stubGlobal('cancelAnimationFrame', (id: number) => window.clearTimeout(id));
});

afterEach(() => {
  cleanup();
  extraNodes.splice(0).forEach((node) => node.remove());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Inspector 历史步骤跳转（P8）', () => {
  it('历史行是按钮：保留原文本并带 testid / data-step-seq / jumpToStep aria-label', () => {
    renderInspector(session({ steps: [step(1), step(2, { content: '最新的步骤正文' })] }));
    const rows = screen.getAllByTestId('workbench-history-jump');
    expect(rows).toHaveLength(2);
    // 仍是「倒序取最近」的既有口径：最新一步在前。
    expect(rows[0].tagName).toBe('BUTTON');
    expect(rows[0].getAttribute('type')).toBe('button');
    expect(rows[0].getAttribute('data-step-seq')).toBe('2');
    expect(rows[0].getAttribute('aria-label')).toBe('跳到第 2 步');
    expect(rows[0].getAttribute('title')).toBe('跳到第 2 步');
    expect(rows[0].textContent).toContain('#2');
    expect(rows[0].textContent).toContain('最新的步骤正文');
    expect(rows[1].getAttribute('data-step-seq')).toBe('1');
    expect(rows[1].getAttribute('aria-label')).toBe('跳到第 1 步');
    expect(rows[1].textContent).toContain('#1');
    expect(rows[1].textContent).toContain('step-1 content');
  });

  it('英文下 aria-label 走同一 locale 键', async () => {
    await setLanguage('en');
    renderInspector(session({ steps: [step(2)] }));
    expect(screen.getByTestId('workbench-history-jump').getAttribute('aria-label')).toBe('Jump to step 2');
  });

  it('点击历史行：滚动到时间线对应步骤并聚焦，失焦后还原临时 tabIndex', () => {
    const { steps } = mountTimelineFixture([1, 2]);
    const target = steps.get(2)!;
    renderInspector(session({ steps: [step(1), step(2)] }));

    fireEvent.click(screen.getAllByTestId('workbench-history-jump')[0]);

    expect(target.scrollIntoView).toHaveBeenCalledWith({ block: 'center', behavior: 'smooth' });
    expect(document.activeElement).toBe(target);
    expect(target.getAttribute('tabindex')).toBe('-1');

    fireEvent.blur(target);
    expect(target.hasAttribute('tabindex')).toBe(false);
  });

  it('目标已有 tabIndex 时保持原语义，不添 blur 清理', () => {
    const { steps } = mountTimelineFixture([2]);
    const target = steps.get(2)!;
    target.setAttribute('tabindex', '0');
    renderInspector(session({ steps: [step(2)] }));

    fireEvent.click(screen.getByTestId('workbench-history-jump'));
    expect(document.activeElement).toBe(target);
    fireEvent.blur(target);
    expect(target.getAttribute('tabindex')).toBe('0');
  });

  it('抽屉场景经 InspectorNavigation 转交：关闭后才滚动并聚焦', () => {
    const { steps } = mountTimelineFixture([2]);
    const target = steps.get(2)!;
    const queued: Array<() => void> = [];
    render(
      <MemoryRouter>
        <InspectorNavigation.Provider value={(navigate) => { queued.push(navigate); }}>
          <WorkbenchInspector detail={session({ steps: [step(2)] })} />
        </InspectorNavigation.Provider>
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByTestId('workbench-history-jump'));
    expect(queued).toHaveLength(1);
    expect(document.activeElement).not.toBe(target);
    expect(target.scrollIntoView).not.toHaveBeenCalled();

    act(() => { queued[0](); });
    expect(document.activeElement).toBe(target);
    expect(target.scrollIntoView).toHaveBeenCalledWith({ block: 'center', behavior: 'smooth' });
  });

  it('缺目标（折叠 / 截断 / 未渲染）时不抛错，也不误聚焦历史行自身', () => {
    renderInspector(session({ steps: [step(2)] }));
    const row = screen.getByTestId('workbench-history-jump');
    const focusSpy = vi.spyOn(row, 'focus');

    expect(() => fireEvent.click(row)).not.toThrow();
    // 历史行自己也带 data-step-seq；锚点查询限定在 workbench-timeline 内，
    // 不能退化成把历史行按钮当目标而聚焦它 / 改它的 tabIndex。
    expect(focusSpy).not.toHaveBeenCalled();
    expect(document.activeElement).not.toBe(row);
    expect(row.hasAttribute('tabindex')).toBe(false);
  });

  it('时间线存在但无该 seq 步骤时安全回落聚焦时间线壳层', () => {
    mountTimelineFixture([1]);
    const shell = document.createElement('div');
    shell.id = 'wb-ux-center-timeline';
    shell.tabIndex = -1;
    shell.scrollIntoView = vi.fn();
    extraNodes.push(shell);
    document.body.appendChild(shell);
    renderInspector(session({ steps: [step(2)] }));
    const row = screen.getByTestId('workbench-history-jump');
    expect(() => fireEvent.click(row)).not.toThrow();
    expect(document.activeElement).toBe(shell);
    expect(shell.scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' });
    expect(row.hasAttribute('tabindex')).toBe(false);
  });
});

describe('WorkbenchTimeline 步骤锚点契约（消费 impl-consume-approval-r31）', () => {
  it('真实 StepCard 根节点带 data-testid="workbench-step" 与 data-step-seq', () => {
    const detail = session({ steps: [step(1), step(2)] });
    render(
      <WorkbenchTimeline
        detail={detail}
        live={false}
        actingKey={null}
        hideError
        onDecide={vi.fn()}
        onRetry={vi.fn()}
      />,
    );
    const timeline = screen.getByTestId('workbench-timeline');
    const anchors = Array.from(timeline.querySelectorAll<HTMLElement>('[data-step-seq]'));
    expect(anchors.map((node) => node.getAttribute('data-step-seq'))).toEqual(['1', '2']);
    expect(anchors.every((node) => node.getAttribute('data-testid') === 'workbench-step')).toBe(true);
  });

  it('真实时间线 + Inspector：点击历史行聚焦对应的 StepCard', () => {
    const detail = session({ steps: [step(1), step(2)] });
    render(
      <MemoryRouter>
        <WorkbenchTimeline
          detail={detail}
          live={false}
          actingKey={null}
          hideError
          onDecide={vi.fn()}
          onRetry={vi.fn()}
        />
        <WorkbenchInspector detail={detail} />
      </MemoryRouter>,
    );
    const target = document.querySelector<HTMLElement>(
      '[data-testid="workbench-timeline"] [data-step-seq="1"]',
    )!;
    target.scrollIntoView = vi.fn();
    const rows = screen.getAllByTestId('workbench-history-jump');
    // 历史行倒序（2 在前），点第 1 步那一行。
    fireEvent.click(rows[1]);

    expect(target.scrollIntoView).toHaveBeenCalledWith({ block: 'center', behavior: 'smooth' });
    expect(document.activeElement).toBe(target);
  });
});

describe('Inspector 无会话空态接入共享 WorkbenchEmptyState', () => {
  it('保留 data-testid、既有文案键与引导列表，同时使用共享空态槽位', () => {
    renderInspector(null);
    const facts = screen.getByTestId('workbench-inspector-facts');
    const zero = within(facts).getByTestId('workbench-inspector-zero');

    expect(zero.getAttribute('data-slot')).toBe('wb-empty-state');
    expect(zero.classList.contains('wb-empty-state')).toBe(true);
    expect(zero.classList.contains('cxwb-inspector-zero')).toBe(true);
    expect(within(zero).getByText(String(i18n.t('console.wb.inspectorEmpty')))).toBeTruthy();
    expect(within(zero).getByText(String(i18n.t('console.wb.inspectorEmptyDesc')))).toBeTruthy();
    expect(zero.querySelectorAll('.cxwb-intro-list.cxwb-inspector-zero-list li')).toHaveLength(3);
    expect(zero.querySelector('[data-slot="wb-empty-state-icon"]')?.getAttribute('aria-hidden')).toBe('true');
    expect(zero.querySelector('[data-slot="wb-empty-state-title"]')?.textContent)
      .toBe(String(i18n.t('console.wb.inspectorEmpty')));
    expect(zero.querySelector('[data-slot="wb-empty-state-description"]')?.textContent)
      .toBe(String(i18n.t('console.wb.inspectorEmptyDesc')));
    // R30 去重不回退：事实页无「文件上下文」二级空态。
    expect(within(facts).queryByText(String(i18n.t('workbench.v2.noFileContext')))).toBeNull();
  });
});
