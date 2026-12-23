/**
 * Agent Grants · 移动端卡片列表（≤768px 结构级降级，AR-389-03）。
 *
 * 桌面表 7 列定宽 1100，375 下只有会话列首屏可见。卡片逐列复用桌面
 * `columns` 的 `render`（会话 / 发起人 / 工具 / 策略状态 / 到期时间 /
 * 批准人 / 操作），不复制权限判断或链接生成逻辑。
 *
 * R34：每卡加一个 Checkbox 支持批量选择；仅 grantRevokeBlockReason(row)===null
 * 的行可选，禁用行用 title 给出既有原因文案（与桌面 rowSelection 同口径）。
 */
import { Fragment, type ReactNode } from 'react';
import { Card, Checkbox, Empty } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { useTranslation } from 'react-i18next';
import type { AgentGrantInventoryItem } from '../../api/agent';
import PageSkeleton from '../../components/PageSkeleton';
import { grantRevokeBlockReason, grantRevokeBlockedTitle } from './shared';

export interface AgentGrantsMobileSelection {
  selectedKeys: ReadonlySet<string>;
  onToggle: (approvalKey: string, checked: boolean) => void;
  /** 批量执行中禁用勾选（防并发改选择）。 */
  disabled?: boolean;
}

export interface AgentGrantsMobileListProps {
  rows: AgentGrantInventoryItem[];
  columns: ColumnsType<AgentGrantInventoryItem>;
  loading: boolean;
  emptyText: ReactNode;
  /** R34：批量选择；缺省不渲染勾选框（保持旧调用方 / 只读场景）。 */
  selection?: AgentGrantsMobileSelection;
}

type DataIndex = string | number | readonly (string | number)[];

function readDataIndex(row: AgentGrantInventoryItem, dataIndex: DataIndex | undefined): unknown {
  if (dataIndex === undefined || dataIndex === null) return undefined;
  const keys = Array.isArray(dataIndex) ? dataIndex : [dataIndex];
  let current: unknown = row;
  for (const key of keys) {
    if (current === null || current === undefined) return undefined;
    current = (current as Record<string | number, unknown>)[key as string | number];
  }
  return current;
}

export default function AgentGrantsMobileList({
  rows,
  columns,
  loading,
  emptyText,
  selection,
}: AgentGrantsMobileListProps) {
  const { t } = useTranslation();

  if (loading && rows.length === 0) {
    return (
      <div data-testid="grant-mobile-list">
        <PageSkeleton variant="cards" />
      </div>
    );
  }

  return (
    <div
      data-testid="grant-mobile-list"
      style={{ display: 'flex', flexDirection: 'column', gap: 8 }}
    >
      {rows.length === 0 ? (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={emptyText} />
      ) : (
        rows.map((row, index) => {
          const blockReason = grantRevokeBlockReason(row);
          return (
            <Card
              key={row.approvalKey}
              size="small"
              data-testid={`grant-mobile-card-${row.approvalKey}`}
            >
              {selection && (
                <Checkbox
                  data-testid={`grant-mobile-select-${row.approvalKey}`}
                  checked={selection.selectedKeys.has(row.approvalKey)}
                  disabled={Boolean(selection.disabled) || blockReason !== null}
                  title={blockReason ? grantRevokeBlockedTitle(t, blockReason) : undefined}
                  aria-label={t('agents.grantBatch.selectRowAria', { tool: row.toolName })}
                  onChange={(event) => selection.onToggle(row.approvalKey, event.target.checked)}
                  style={{ marginBottom: 6 }}
                />
              )}
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'minmax(64px, auto) 1fr',
                  gap: '4px 10px',
                  fontSize: 12,
                }}
              >
                {columns.map((column, columnIndex) => {
                  const dataIndex = ('dataIndex' in column
                    ? column.dataIndex
                    : undefined) as DataIndex | undefined;
                  const value = readDataIndex(row, dataIndex);
                  const title = typeof column.title === 'function'
                    ? (column.title as (props: Record<string, never>) => ReactNode)({})
                    : (column.title as ReactNode);
                  const rendered = column.render
                    ? (column.render(value, row, index) as ReactNode)
                    : (value as ReactNode);
                  const key = column.key
                    ?? (Array.isArray(dataIndex)
                      ? dataIndex.join('.')
                      : String(dataIndex ?? columnIndex));
                  return (
                    <Fragment key={key}>
                      <span style={{ color: 'var(--chart-axis-text)', whiteSpace: 'nowrap' }}>{title}</span>
                      <span style={{ minWidth: 0, overflowWrap: 'anywhere' }}>{rendered}</span>
                    </Fragment>
                  );
                })}
              </div>
            </Card>
          );
        })
      )}
    </div>
  );
}
