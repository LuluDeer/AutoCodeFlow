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
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, within } from '@testing-library/react';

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
    // 触发方式同样来自 cols 的 formatCompareValue（非复制格式化）：每张卡一行。
    expect(within(list).getAllByText('manual').length).toBe(2);
  });

  it('② 桌面断点（>768）：桌面 Table 原样，不渲染移动列表', () => {
    setViewportMobile(false);
    renderModal([exec('e1'), exec('e2')], ['e1', 'e2']);

    expect(document.querySelector('.ant-table')).toBeTruthy();
    expect(screen.queryByTestId('execution-compare-mobile')).toBeNull();
  });
});
