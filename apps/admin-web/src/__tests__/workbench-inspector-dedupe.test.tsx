/**
 * R5 Inspector 近重复列表收口：产物与「文件上下文」同源于 detail.artifacts，
 * 只保留一处；信息、审批热点定位与抽屉焦点交接契约不得回退。
 * 验收级别：单测 / 内存替身（jsdom），不触网，不构成浏览器级验收。
 */
import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import i18n, { setLanguage } from '../i18n';
import WorkbenchInspector from '../components/workbench/WorkbenchInspector';
import { InspectorNavigation } from '../pages/workbench/inspector-navigation';
import type { WorkbenchArtifact, WorkbenchSessionDetail } from '../pages/workbench/types-public';

const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) {
  g.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}
if (!window.matchMedia) {
  window.matchMedia = ((q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

const extraNodes: HTMLElement[] = [];

function artifact(over: Partial<WorkbenchArtifact> = {}): WorkbenchArtifact {
  return {
    id: 'a-1',
    name: 'report.txt',
    size: 128,
    createdAt: '2026-12-20T01:02:03.000Z',
    downloadUrl: '/tasks/executions/exec-1/artifacts/report.txt',
    previewUrl: '/tasks/executions/exec-1/artifacts/report.txt/preview',
    ...over,
  };
}

function session(over: Partial<WorkbenchSessionDetail> = {}): WorkbenchSessionDetail {
  return {
    sessionId: 'session-1',
    kind: 'chat',
    status: 'succeeded',
    steps: [],
    toolCalls: [],
    approvalItems: [],
    artifacts: [],
    ...over,
  };
}

function renderInspector(
  detail: WorkbenchSessionDetail | null,
  wrap?: (node: ReactNode) => ReactNode,
) {
  const node = <WorkbenchInspector detail={detail} />;
  return render(<MemoryRouter>{wrap ? wrap(node) : node}</MemoryRouter>);
}

function factsPane(): HTMLElement {
  return screen.getByTestId('workbench-inspector-facts');
}

beforeEach(async () => {
  await setLanguage('zh');
});

afterEach(() => {
  cleanup();
  extraNodes.splice(0).forEach((node) => node.remove());
});

describe('Inspector 产物列表去重（R5）', () => {
  it('同一事实源只渲染一处：文件名/大小/预览/下载入口全部保留，重复标题消失', () => {
    const items = [
      artifact({ id: 'a1', name: 'report.txt', size: 2048 }),
      artifact({ id: 'a2', name: 'chart.png', size: 512 }),
    ];
    renderInspector(session({ artifacts: items }));
    const pane = factsPane();

    expect(within(pane).getAllByTestId('workbench-artifact')).toHaveLength(2);
    expect(within(pane).getAllByTestId('workbench-artifact-preview')).toHaveLength(2);
    expect(within(pane).getAllByTestId('workbench-artifact-download')).toHaveLength(2);
    for (const item of items) {
      expect(within(pane).getAllByText(item.name)).toHaveLength(1);
    }

    // 「文件上下文」标题与空态都不得再作为第二列表出现。
    expect(within(pane).queryByText(String(i18n.t('workbench.v2.fileContext')))).toBeNull();
    expect(within(pane).queryByText(String(i18n.t('workbench.v2.noFileContext')))).toBeNull();
  });

  it('缺字段显示占位符，不伪造预览/下载入口', () => {
    const broken = artifact({
      id: 'a3',
      name: 'broken.bin',
      size: Number.NaN,
      createdAt: null,
      downloadUrl: null,
      previewUrl: null,
    });
    renderInspector(session({ artifacts: [broken] }));
    const row = screen.getByTestId('workbench-artifact');

    expect(row.querySelector('.cxwb-artifact-meta')?.textContent).toBe('- · -');
    expect(within(row).getByText('broken.bin')).toBeTruthy();
    expect(within(row).queryAllByTestId('workbench-artifact-preview')).toHaveLength(0);
    expect(within(row).queryAllByTestId('workbench-artifact-download')).toHaveLength(0);
  });

  it('没有计划、审批或产物时只保留一条合并提示', () => {
    renderInspector(session({ artifacts: [] }));
    const pane = factsPane();
    expect(within(pane).getByText(String(i18n.t('workbench.inspector.emptyFacts')))).toBeTruthy();
    expect(within(pane).queryByText(String(i18n.t('workbench.inspector.artifacts')))).toBeNull();
    expect(within(pane).queryByText(String(i18n.t('workbench.v2.noFileContext')))).toBeNull();
  });
});

describe('Inspector 审批热点定位契约不回退', () => {
  it('点击审批行：展开收起的分组、滚动并聚焦对应时间线卡', () => {
    const card = document.createElement('div');
    card.setAttribute('data-testid', 'workbench-approval-card');
    card.setAttribute('data-approval-key', 'ap-1');
    card.tabIndex = -1;
    card.scrollIntoView = vi.fn();
    const group = document.createElement('details');
    group.appendChild(card);
    extraNodes.push(group);
    document.body.appendChild(group);

    renderInspector(session({
      approvalItems: [{ approvalKey: 'ap-1', toolName: 'terminal', status: 'pending', canDecide: true }],
    }));
    const rows = screen.getAllByTestId('workbench-inspector-approval');
    expect(rows).toHaveLength(1);
    fireEvent.click(rows[0]);

    expect(group.open).toBe(true);
    expect(card.scrollIntoView).toHaveBeenCalledWith({ block: 'center', behavior: 'smooth' });
    expect(document.activeElement).toBe(card);
    expect(screen.getByTestId('workbench-inspector-approval-jump')).toBeTruthy();
  });

  it('抽屉场景经 InspectorNavigation 转交；卡片缺失时回退聚焦时间线', () => {
    const timeline = document.createElement('div');
    timeline.id = 'wb-ux-center-timeline';
    timeline.tabIndex = -1;
    timeline.scrollIntoView = vi.fn();
    extraNodes.push(timeline);
    document.body.appendChild(timeline);

    const queued: Array<() => void> = [];
    renderInspector(session({
      approvalItems: [{ approvalKey: 'ap-missing', toolName: 'terminal', status: 'pending' }],
    }), (node) => (
      <InspectorNavigation.Provider value={(navigate) => { queued.push(navigate); }}>
        {node}
      </InspectorNavigation.Provider>
    ));

    fireEvent.click(screen.getAllByTestId('workbench-inspector-approval')[0]);
    expect(queued).toHaveLength(1);
    expect(document.activeElement).not.toBe(timeline);

    act(() => { queued[0](); });
    expect(document.activeElement).toBe(timeline);
    expect(timeline.scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' });
  });
});
