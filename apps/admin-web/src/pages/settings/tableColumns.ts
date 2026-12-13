/**
 * 设置页表格列集合工具（AR-389-01）。
 *
 * 断点判定复用 `useListTableCompact`（<1440）/ `useListTableNarrow`（<1024）；
 * 列集合本身是纯数组，必须**整列不渲染**才能在 rc-table 的 colgroup 里真正
 * 释放宽度——只挂 CSS `display:none` 时 `<col style="width">` 仍占位，实测
 * 1024 下 api-keys 的 scrollWidth 仍是 1036。本模块只提供两个纯函数：
 * 按列键收列、按列键覆盖宽度。
 */
import type { ColumnsType } from 'antd/es/table';

/** 列键统一取 `key`，没有时回退 `dataIndex`（设置页两套写法都有）。 */
export function columnKey<T>(column: ColumnsType<T>[number]): string | undefined {
  const key = column.key ?? ('dataIndex' in column ? column.dataIndex : undefined);
  return key === undefined || key === null ? undefined : String(key);
}

/** 收掉指定列键；未登记的列原样保留。 */
export function omitColumns<T>(columns: ColumnsType<T>, keys: readonly string[]): ColumnsType<T> {
  const hidden = new Set(keys);
  return columns.filter((column) => {
    const key = columnKey(column);
    return key === undefined || !hidden.has(key);
  });
}

/** 覆盖指定列键的宽度；未登记的列原样保留。 */
export function resizeColumns<T>(columns: ColumnsType<T>, widths: Record<string, number>): ColumnsType<T> {
  return columns.map((column) => {
    const key = columnKey(column);
    const width = key === undefined ? undefined : widths[key];
    return width === undefined ? column : { ...column, width };
  });
}
