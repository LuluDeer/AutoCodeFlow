/**
 * MOBILE-CARD-01 · 执行对比（ExecutionCompareModal）移动端卡片视图。
 *
 * ## 必要性（为什么不是桌面专属）
 *
 * CodeGraph 查得：`ExecutionCompare`（default export）0 调用，是兼容保留的孤儿入口；
 * 真正被使用的是 `ExecutionCompareModal` —— `ExecutionsPage.tsx:1152` 渲染它，
 * 触发按钮在 `ExecutionsPage.tsx:962-981` 的批量操作条里，该条**没有** `isMobile`
 * 门禁（同页 `!isMobile` 只作用于列设置入口）。因此 390px 下用户可选两条执行并
 * 打开对比弹窗，而弹窗内表格 `scroll={{ x: 140 + n*200 }}`（n≥2 即 ≥540px）必然横向滚动。
 *
 * ## 反证（旧代码必红）
 *
 * 改动前组件没有 `useIsMobile` 分支：390px 下仍渲染桌面 `<Table>`，也没有
 * `execution-compare-mobile` 节点。本文件把 matchMedia 桩设为只命中
 * `(max-width: 768px)`，第一条断言即失败；桌面反例用例钉住「桌面 Table 逐字节不变」。
 *
 * ## 复用口径
 *
 * 卡片每格调用 `cols` 中对应执行列的 `render`（状态 Tag、失败分类标签、时长格式化、
 * 差异高亮全在同一处），不是复制格式化逻辑；桌面用例断言 `.ant-table` 仍在。
 * 状态 Tag 的文案走 `execs.status.*` 静态键（见组件内 EXEC_STATUS_LABELS），测试基线
 * 语言为 zh：success/failed 应显示「成功 / 失败」，不再是枚举裸 token。
 * 顶部汇总卡 Statistic 与对比表共用 statusTag：文案同源、颜色同取 EXECUTION_TAG_COLOR
 * （不含 success/failed ternary）；触发方式列复用 triggerLabel（manual → 手动）。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, within } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { ExecutionCompareModal } from '../components/ExecutionCompare';

// jsdom 缺失 antd 依赖的浏览器 API（对齐既有先例）
const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) {
  g.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

const originalMatchMedia = window.matchMedia;

/**
 * 只让 `useIsMobile` 的 `(max-width: 768px)` 查询命中，其余 antd 响应式查询保持
 * false——否则会把 antd 的 xs/md 断点一起打乱（对齐 executor-detail-mobile 先例）。
 */
function setViewportMobile(matches: boolean) {
  window.matchMedia = ((query: string) => ({
    matches: matches && query.includes('max-width: 768px'),
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

/** 最小执行行（只填对比面板会读到的字段）。 */
const exec = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  status: 'success',
  triggerType: 'manual',
  taskVersion: 'v1',
  retryCount: 0,
  startTime: '2026-11-08T00:00:00.000Z',
  endTime: '2026-11-08T00:01:00.000Z',
  duration: 60000,
  params: {},
  exitCode: 0,
  failureReason: null,
  errorMessage: null,
  ...over,
});

const renderModal = (executions: unknown[], compareIds: string[]) =>
  render(
    <ExecutionCompareModal
      open
      onClose={() => {}}
      executions={executions as never}
      compareIds={compareIds}
    />,
  );

beforeEach(() => vi.clearAllMocks());
afterEach(() => {
  cleanup();
  window.matchMedia = originalMatchMedia;
});

describe('执行对比移动端卡片视图（390/768，MOBILE-CARD-01）', () => {
  it('① 移动断点：渲染 execution-compare-mobile，无 .ant-table，关键值可见', () => {
    setViewportMobile(true);
    renderModal([exec('e1'), exec('e2', { status: 'failed' })], ['e1', 'e2']);

    const list = screen.getByTestId('execution-compare-mobile');
    expect(list).toBeTruthy();
    // 反证：旧实现（无 mobile 分支）在 390 仍渲染桌面 Table —— 本断言即失败点。
    expect(document.querySelector('.ant-table')).toBeNull();

    // 关键值：两张执行卡都在，状态 Tag 走 cols 原 render，文案取自 execs.status.*
    // （测试基线语言 zh：success→成功、failed→失败）。
    expect(within(list).getAllByText('成功').length).toBe(1);
    expect(within(list).getAllByText('失败').length).toBe(1);
    // 反证（ENUM-LABEL）：任一处 Tag 改回裸 String(val)/v，上面两条立即变红；
    // 再显式钉死裸 token 不得出现在卡片列表里（顶部 Statistic 不在 list 范围内）。
    expect(within(list).queryByText('success')).toBeNull();
    expect(within(list).queryByText('failed')).toBeNull();
    // 触发方式同样来自 cols 的 render（triggerLabel 唯一事实源）：manual → 手动。
    // 反证：若把 render 去掉/改回裸 String(val)，这里立即变红。
    expect(within(list).getAllByText('手动').length).toBe(2);
    expect(within(list).queryByText('manual')).toBeNull();
  });

  it('② 桌面断点（>768）：桌面 Table 原样，不渲染移动列表', () => {
    setViewportMobile(false);
    renderModal([exec('e1'), exec('e2')], ['e1', 'e2']);

    expect(document.querySelector('.ant-table')).toBeTruthy();
    expect(screen.queryByTestId('execution-compare-mobile')).toBeNull();
  });
});

describe('顶部汇总卡：状态文案与颜色唯一事实源', () => {
  it('① Statistic 状态走 execs.status.* + EXECUTION_TAG_COLOR，不再裸 token / ternary', () => {
    setViewportMobile(false);
    // waiting 是旧 ternary 的盲点：它只认 success/failed，其余一律落 colorPrimary。
    renderModal(
      [exec('e1', { status: 'success' }), exec('e2', { status: 'waiting' })],
      ['e1', 'e2'],
    );

    const statusStats = Array.from(document.querySelectorAll('.ant-statistic')).filter(
      (node) => node.querySelector('.ant-statistic-title')?.textContent === '状态',
    );
    expect(statusStats.length).toBe(2);
    const contentOf = (node: Element) => node.querySelector('.ant-statistic-content')?.textContent ?? '';

    // 文案：成功 / 互斥排队中（execs.status.* 静态键），裸 token 不得出现。
    expect(contentOf(statusStats[0])).toContain('成功');
    expect(contentOf(statusStats[1])).toContain('互斥排队中');
    expect(contentOf(statusStats[0])).not.toContain('success');
    expect(contentOf(statusStats[1])).not.toContain('waiting');

    // 颜色：Tag class 直接取自 EXECUTION_TAG_COLOR（success→green、waiting→orange）。
    // 旧实现写 style color 的 ternary，没有 ant-tag-* 类；waiting 还会错误地落主色 ⇒ 反证红点。
    expect(statusStats[0].querySelector('.ant-tag-green')).toBeTruthy();
    expect(statusStats[1].querySelector('.ant-tag-orange')).toBeTruthy();
  });
});

describe('畸形数据防御：后端 items 含 null 元素不白屏', () => {
  it('executions 含 null 元素时跳过空元素，正常执行仍可对比', () => {
    setViewportMobile(false);
    // 反证：修复前 `executions.filter(e => compareIds.includes(e.id))` 在 null 元素上
    // 抛 TypeError: Cannot read properties of null (reading 'id') ⇒ 整页白屏。
    // 本断言在原代码必红；修复后空元素被跳过，有效行照常渲染。
    expect(() => renderModal([null, exec('e1'), exec('e2', { status: 'failed' })], ['e1', 'e2'])).not.toThrow();
    expect(document.querySelector('.ant-table')).toBeTruthy();
    // 顶部汇总卡也渲染状态 Tag，需限定在对比表内断言（同既有 mobile 用例口径）
    const table = document.querySelector('.ant-table') as HTMLElement;
    expect(within(table).getAllByText('成功').length).toBe(1);
    expect(within(table).getAllByText('失败').length).toBe(1);
  });
});

describe('源码层反证：裸 token 不得回潮', () => {
  const SRC = readFileSync(join(__dirname, '../components/ExecutionCompare.tsx'), 'utf-8');

  it('① Statistic 不再裸渲染 value、triggerType 复用 triggerLabel 唯一事实源', () => {
    // antd 会把非 formatter 的 value 直接 String() 化 ⇒ 富文本必须走 formatter。
    expect(SRC).toContain('formatter={(value) => statusTag(value, statusLabels)}');
    // 旧形态：`value={exec.status}` 裸 token + `exec.status === 'success' ? 绿 : ...` ternary。
    expect(SRC).not.toMatch(/exec\.status === '(success|failed)'/);
    expect(SRC).toContain("from '../utils/trigger-label'");
    expect(SRC).toContain('triggerLabel(v, t)');
    expect(SRC).toContain('EXECUTION_TAG_COLOR[key]');
  });
});
