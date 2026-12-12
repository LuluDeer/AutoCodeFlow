/**
 * 任务列表 `scroll.x` 的**唯一推导口**。
 *
 * R16 把 `scroll.x` 写死成 956（当时缺省列宽合计 760 + 名称列最小 196）。
 * 写死数字的问题是：任何一列 `width` 调整后 956 就不再等于列宽合计，
 * 而静态守卫只认 `scroll={{ x: 956 }}`，列宽漂移不会被发现（R17 task-68）。
 *
 * 现在由本函数从**当前可见列**的声明宽度现算：
 *
 *   scroll.x = Σ(可见列 width) + 名称列最小宽 + 勾选列宽
 *
 * - 名称列没有 `width`（`table-layout: fixed` 下吸收剩余空间），故补它的下限；
 * - 勾选列不在 columns 里，由 `rowSelection.columnWidth` 提供，TaskListPage
 *   与本模块共用 `TASK_LIST_SELECTION_COLUMN_WIDTH` 一个事实源；
 * - 隐藏列不参与（它们不在 DOM/布局里）；用户恢复辅助列时下一帧自动变宽。
 */
export const TASK_LIST_NAME_MIN_WIDTH = 196;

/** 紧凑档名称列下限：1024 内容宽 762 下，750 的 scroll.x 留 12px 余量。 */
export const TASK_LIST_COMPACT_NAME_MIN_WIDTH = 176;

/**
 * 窄屏档（<1024）名称列下限：769 起桌面表（768 及以下走移动卡片）最窄内容区
 * 647px，固定列合计 574，名称下限取 72 ⇒ scroll.x 646，整个 769–1023 区间不内滚；
 * 820 内容宽 698 时表格按 min-width:100% 铺满，名称列实际仍有 124px。
 * 任务列集合不藏列，保留「上次执行」值班信息。
 */
export const TASK_LIST_NARROW_NAME_MIN_WIDTH = 72;

/** 勾选列宽（`TaskListPage` 的 `rowSelection.columnWidth` 与推导共用）。 */
export const TASK_LIST_SELECTION_COLUMN_WIDTH = 32;

/** 只关心数值型 width；百分比/auto 列不参与固有宽合计（与 antd 固定布局口径一致）。 */
export interface TaskListWidthColumn {
  width?: number | string;
}

/**
 * 计算任务列表的 `scroll.x`（像素）。
 *
 * 纯函数：列宽改动会直接反映到结果，因此守卫不需要、也不允许再写死任何快照数字。
 */
export function computeTaskListScrollX(
  columns: readonly TaskListWidthColumn[],
  selectionColumnWidth: number = TASK_LIST_SELECTION_COLUMN_WIDTH,
  nameMinWidth: number = TASK_LIST_NAME_MIN_WIDTH,
): number {
  return columns.reduce(
    (sum, column) => sum + (typeof column.width === 'number' ? column.width : 0),
    nameMinWidth + selectionColumnWidth,
  );
}
