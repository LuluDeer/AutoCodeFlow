// @vitest-environment jsdom
/**
 * R16 · 工具组折叠态「正在运行什么」摘要预览与有界窗口。
 *
 * 验收级别：单测 / 内存替身。
 * 覆盖：
 *  · 有 running/waiting 调用时只预览进行中项；空闲时预览每组末尾调用；
 *  · 高度估算把嵌套缩进（depth）计入；只有估算超过有界高度才判定截断；
 *  · 折叠态渲染预览容器（maxHeight 有界、内部滚动），截断时才显示展开箭头；
 *  · 未截断的小工具组不显示箭头；展开后预览隐藏、明细 body 出现。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { setLanguage } from '../i18n';
import {
  TurnToolGroupCard,
  groupConsecutiveToolCalls,
  type TurnToolCallItem,
} from '../components/workbench/TurnToolGroupCard';
import {
  TOOL_PREVIEW_INDENT_PX,
  TOOL_PREVIEW_MAX_HEIGHT_PX,
  TOOL_PREVIEW_ROW_HEIGHT_PX,
  buildToolGroupPreview,
  estimateToolPreviewHeight,
  isToolPreviewTruncated,
} from '../components/workbench/timeline/toolGroupPreview';

const VERB_LABELS = { Search: '检索', Read: '读取', Run: '执行', MCP: 'MCP', Other: '其他' };
const classify = (status: string) => {
  const lower = status.toLowerCase();
  if (['failed', 'error', 'timeout', 'denied', 'circuit_open'].includes(lower)) return 'failed' as const;
  if (['running', 'pending', 'in_flight'].includes(lower)) return 'running' as const;
  if (['awaiting_approval', 'waiting_approval', 'waiting_input'].includes(lower)) return 'waiting' as const;
  if (['ok', 'success', 'succeeded', 'completed'].includes(lower)) return 'ok' as const;
  return 'other' as const;
};

function call(over: Partial<TurnToolCallItem> = {}): TurnToolCallItem {
  return {
    id: 'c1',
    toolName: 'search_docs',
    status: 'ok',
    createdAt: '2026-12-21T00:00:00.000Z',
    stateChangedAt: '2026-12-21T00:00:01.000Z',
    ...over,
  };
}

const MANY_CALLS: TurnToolCallItem[] = [
  call({ id: 'c1', toolName: 'search_docs', status: 'ok' }),
  call({ id: 'c2', toolName: 'search_docs', status: 'ok' }),
  call({ id: 'c3', toolName: 'read_file', status: 'running', argsPreview: 'src/app.ts' }),
  call({ id: 'c4', toolName: 'read_file', status: 'ok' }),
  call({ id: 'c5', toolName: 'run_terminal', status: 'failed', errorSummary: 'release: not found' }),
];
const IDLE_CALLS: TurnToolCallItem[] = MANY_CALLS.map((item) => ({ ...item, status: 'ok' }));
const RUNNING_CALLS: TurnToolCallItem[] = Array.from({ length: 6 }, (_, idx) =>
  call({
    id: `r${idx + 1}`,
    toolName: 'read_file',
    status: 'running',
    argsPreview: `src/file-${idx + 1}.ts`,
  }),
);

beforeEach(async () => {
  await setLanguage('zh');
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
});

afterEach(async () => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await setLanguage('zh');
});

describe('R16 工具组折叠预览 · 纯逻辑', () => {
  it('有进行中调用时只预览 running/waiting 项，并带所属分组头', () => {
    const groups = groupConsecutiveToolCalls(MANY_CALLS);
    const rows = buildToolGroupPreview(groups, { verbLabels: VERB_LABELS, classify });
    const calls = rows.filter((row) => row.kind === 'call');
    expect(calls).toHaveLength(1);
    expect(calls[0].label).toBe('read_file');
    expect(calls[0].active).toBe(true);
    expect(calls[0].depth).toBe(1);
    const cluster = rows.find((row) => row.kind === 'cluster');
    expect(cluster?.depth).toBe(0);
    expect(cluster?.label).toContain('1/2');
  });

  it('全部空闲时预览每组末尾调用（默认 2 条）', () => {
    const idle: TurnToolCallItem[] = [
      call({ id: 'a1', toolName: 'read_file', status: 'ok' }),
      call({ id: 'a2', toolName: 'read_file', status: 'ok' }),
      call({ id: 'a3', toolName: 'read_file', status: 'ok' }),
    ];
    const groups = groupConsecutiveToolCalls(idle);
    const rows = buildToolGroupPreview(groups, { verbLabels: VERB_LABELS, classify });
    const calls = rows.filter((row) => row.kind === 'call');
    expect(calls.map((row) => row.label)).toEqual(['read_file', 'read_file']);
    expect(calls.every((row) => row.active === false)).toBe(true);
  });

  it('高度估算把嵌套缩进计入：depth=1 行 = 基础行高 + 缩进', () => {
    const rows = [0, 1, 2, 3, 4].map((depth) => ({
      key: `k${depth}`,
      depth,
      kind: depth === 0 ? ('cluster' as const) : ('call' as const),
      verb: 'Run' as const,
      label: `x${depth}`,
    }));
    expect(estimateToolPreviewHeight(rows)).toBe(
      rows.reduce((sum, row) => sum + TOOL_PREVIEW_ROW_HEIGHT_PX + row.depth * TOOL_PREVIEW_INDENT_PX, 0),
    );
    // 嵌套缩进必须真实影响截断判定（去掉缩进权重就不到上限）。
    expect(TOOL_PREVIEW_ROW_HEIGHT_PX * rows.length <= TOOL_PREVIEW_MAX_HEIGHT_PX).toBe(true);
    expect(estimateToolPreviewHeight(rows) <= TOOL_PREVIEW_MAX_HEIGHT_PX).toBe(false);
    expect(isToolPreviewTruncated(rows)).toBe(true);
    expect(isToolPreviewTruncated(rows.slice(0, 1))).toBe(false);
  });

  it('5 条调用分两组 → 超有界高度判定截断；单条调用不截断', () => {
    const many = buildToolGroupPreview(groupConsecutiveToolCalls(IDLE_CALLS), {
      verbLabels: VERB_LABELS,
      classify,
    });
    expect(isToolPreviewTruncated(many)).toBe(true);
    const one = buildToolGroupPreview(groupConsecutiveToolCalls([call()]), {
      verbLabels: VERB_LABELS,
      classify,
    });
    expect(isToolPreviewTruncated(one)).toBe(false);
  });
});

describe('R16 工具组折叠预览 · 渲染', () => {
  it('截断时有界预览可见、内部滚动且显示展开箭头', () => {
    render(<TurnToolGroupCard calls={RUNNING_CALLS} />);
    const card = screen.getByTestId('turn-tool-group-card');
    expect(card.getAttribute('data-expanded')).toBe('false');
    expect(card.getAttribute('data-truncated')).toBe('true');

    const preview = screen.getByTestId('turn-tool-group-preview');
    expect(preview.getAttribute('data-truncated')).toBe('true');
    expect(preview.style.maxHeight).toBe(`${TOOL_PREVIEW_MAX_HEIGHT_PX}px`);
    expect(preview.className).toContain('acf-r16-toolgroup-preview');
    expect(preview.getAttribute('tabindex')).toBe('0');

    // 进行中项（read_file）在折叠预览中可见。
    const rows = within(preview).getAllByTestId(/^turn-tool-preview-row-/);
    const activeRows = rows.filter((row) => row.getAttribute('data-active') === 'true');
    expect(activeRows).toHaveLength(6);
    const activeRow = activeRows[0];
    expect(activeRow?.textContent).toContain('read_file');
    expect(activeRow?.getAttribute('data-depth')).toBe('1');
    expect(activeRow?.style.paddingLeft).toBe(`${8 + TOOL_PREVIEW_INDENT_PX}px`);
    const clusterRow = rows.find((row) => row.getAttribute('data-kind') === 'cluster');
    expect(clusterRow?.style.paddingLeft).toBe('8px');

    // 有界高度：预览容器可滚动。
    expect(card.querySelector('.acf-w57-toolgroup-chevron')).not.toBeNull();

    fireEvent.click(screen.getByTestId('turn-tool-group-trigger'));
    expect(screen.queryByTestId('turn-tool-group-preview')).toBeNull();
    expect(screen.getByTestId('turn-tool-group-body')).toBeTruthy();
  });

  it('未截断的小工具组：预览可见但不显示展开箭头', () => {
    render(<TurnToolGroupCard calls={[call()]} />);
    const card = screen.getByTestId('turn-tool-group-card');
    expect(card.getAttribute('data-truncated')).toBe('false');
    const preview = screen.getByTestId('turn-tool-group-preview');
    expect(preview.getAttribute('data-truncated')).toBe('false');
    expect(preview.getAttribute('tabindex')).toBeNull();
    expect(card.querySelector('.acf-w57-toolgroup-chevron')).toBeNull();
    // 折叠摘要文案仍保留，既有契约不变。
    expect(screen.getByTestId('turn-tool-group-summary').textContent).toContain('检索');
  });
});
