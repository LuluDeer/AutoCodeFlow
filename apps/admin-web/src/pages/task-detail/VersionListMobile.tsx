/**
 * 任务详情 · 版本历史「版本列表」移动端卡片列表（≤768px 结构级降级）。
 *
 * 桌面 `<Table rowSelection + columns={versionColumns}>` 在 390px 抽屉里必须横向
 * 滚动才能读到版本号/时间/创建者/回滚按钮。本组件把同一份 `versionColumns` 的
 * 行渲染铺成竖向卡片：不复制任何列 render / 值格式化，桌面 Table 与本列表共用
 * 同一列定义（与 VersionDiffMobile 同形态）。原 `rowSelection` 的勾选对比在卡片
 * 里逐行复刻，并保留表头全选：DOM 顺序 (全选, 行1, 行2, …) 与桌面一致——
 * compare 的 from/to 顺序由勾选先后决定，不能被移动端改变。
 *
 * 空态口径同桌面 Table 的 locale.emptyText（由调用方传入）。
 */
import { Fragment, type ReactNode } from 'react';
import { Card, Checkbox, Empty, Space, Typography } from 'antd';
import type { ColumnType, ColumnsType } from 'antd/es/table';
import type { TaskVersion } from '../../api/tasks';

const { Text } = Typography;

type DataIndex = string | number | readonly (string | number)[];

function readDataIndex(row: TaskVersion, dataIndex: DataIndex | undefined): unknown {
  if (dataIndex === undefined || dataIndex === null) return undefined;
  const keys = Array.isArray(dataIndex) ? dataIndex : [dataIndex];
  let current: unknown = row;
  for (const key of keys) {
    if (current === null || current === undefined) return undefined;
    current = (current as Record<string | number, unknown>)[key as string | number];
  }
  return current;
}

export interface VersionListMobileProps {
  versions: TaskVersion[];
  columns: ColumnsType<TaskVersion>;
  selectedRowKeys: string[];
  selectDisabled: boolean;
  onSelectChange: (ids: string[]) => void;
  emptyText: ReactNode;
  compareHint: string;
}

export default function VersionListMobile({
  versions,
  columns,
  selectedRowKeys,
  selectDisabled,
  onSelectChange,
  emptyText,
  compareHint,
}: VersionListMobileProps) {
  // 畸形数据防御：后端 versions 偶发含 null 元素（异常形状）；直接读 row.id /
  // row.version 会抛错 ⇒ 整页白屏。先滤掉空元素，再沿用原有勾选/渲染口径。
  const rows = versions.filter((v): v is TaskVersion => v != null);
  const toggle = (id: string, checked: boolean) => {
    onSelectChange(checked
      ? [...selectedRowKeys, id]
      : selectedRowKeys.filter((key) => key !== id));
  };
  const allChecked = rows.length > 0 && selectedRowKeys.length === rows.length;

  return (
    <div data-testid="version-list-mobile" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      {rows.length === 0 ? (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={emptyText} />
      ) : (
        <>
          {/* 与原 Table 表头全选同形：boxes[0]=全选、boxes[1..]=版本行。 */}
          <Space size={8}>
            <Checkbox
              checked={allChecked}
              indeterminate={selectedRowKeys.length > 0 && !allChecked}
              disabled={selectDisabled}
              onChange={(e) => onSelectChange(e.target.checked ? rows.map((v) => v.id) : [])}
              aria-label={compareHint}
            />
            <Text type="secondary" style={{ fontSize: 12 }}>{compareHint}</Text>
          </Space>
          {rows.map((row, index) => (
            <Card key={row.id} size="small" data-testid={`version-list-mobile-${row.id}`}>
              <div style={{ display: 'flex', gap: 10, alignItems: 'flex-start' }}>
                <Checkbox
                  checked={selectedRowKeys.includes(row.id)}
                  disabled={selectDisabled}
                  onChange={(e) => toggle(row.id, e.target.checked)}
                  aria-label={`${compareHint} ${row.version}`}
                />
                <div style={{
                  display: 'grid', gridTemplateColumns: 'minmax(56px, auto) 1fr',
                  gap: '4px 10px', fontSize: 12, flex: 1, minWidth: 0,
                }}
                >
                  {columns.map((column, columnIndex) => {
                    const col = column as ColumnType<TaskVersion>;
                    const dataIndex = col.dataIndex as DataIndex | undefined;
                    const value = readDataIndex(row, dataIndex);
                    const title = typeof col.title === 'function'
                      ? (col.title as (props: Record<string, never>) => ReactNode)({})
                      : (col.title as ReactNode);
                    const rendered = col.render
                      ? (col.render(value, row, index) as ReactNode)
                      : (value as ReactNode);
                    const key = col.key
                      ?? (Array.isArray(dataIndex) ? dataIndex.join('.') : String(dataIndex ?? columnIndex));
                    return (
                      <Fragment key={key}>
                        <span style={{ color: 'var(--chart-axis-text)', whiteSpace: 'nowrap' }}>
                          {title}
                        </span>
                        <span style={{ minWidth: 0, overflowWrap: 'anywhere' }}>{rendered}</span>
                      </Fragment>
                    );
                  })}
                </div>
              </div>
            </Card>
          ))}
        </>
      )}
    </div>
  );
}
