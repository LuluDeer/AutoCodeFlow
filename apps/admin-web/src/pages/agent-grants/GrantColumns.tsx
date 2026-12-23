/**
 * R310/R311 · 免审授权盘点表的列定义（从 AgentGrantsPage.tsx 外提）。
 *
 * 列数组是纯声明、无 state/effect，依赖只有 `t`；外提后主页面只留一行
 * `buildGrantColumns(t)`（先例：`pages/agent-sessions/ToolColumns.tsx`）。
 */
import { Link } from 'react-router-dom';
import { Space, Tag, Tooltip, Typography } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import type { TFunction } from 'i18next';
import type { AgentGrantInventoryItem } from '../../api/agent';
import { agentSessionUrl } from '../../utils/agentSessionUrl';
import { formatDateTime } from '../../utils/timeFormat';
import GrantRevokeButton from './GrantRevokeButton';
import {
  displayCreator,
  grantRevokeBlockReason,
  grantRevokeBlockedTitle,
  policyLabelMap,
  within24h,
} from './shared';

const { Text } = Typography;

export interface GrantColumnsOptions {
  /** AR-389-02：<1440 收掉发起人/批准人两列并收紧其余列宽。 */
  compact?: boolean;
  /** R31：行内撤销回调；缺省（只检查列声明的纯函数调用方）保持旧的只读链接。 */
  onRevoke?: (row: AgentGrantInventoryItem, reason?: string) => void | Promise<void>;
  /** R31：撤销在途的 approvalKey 集合（逐行 busy 防重）。 */
  revokingKeys?: ReadonlySet<string>;
}

export function buildGrantColumns(
  t: TFunction,
  { compact = false, onRevoke, revokingKeys }: GrantColumnsOptions = {},
): ColumnsType<AgentGrantInventoryItem> {
  const policyLabel = policyLabelMap(t);
  const columns: ColumnsType<AgentGrantInventoryItem> = [
    {
      title: t('agents.grantInventory.col.session'),
      key: 'session',
      width: 240,
      render: (_, row) => {
        const title = row.sessionTitle?.trim() || row.sessionId.slice(0, 8);
        const href = agentSessionUrl(row.sessionId, { tab: 'approvals' });
        return (
          <Link to={href}>
            <div style={{ minWidth: 0 }}>
              <Text ellipsis={{ tooltip: row.sessionTitle || undefined }} style={{ display: 'block' }}>
                {title}
              </Text>
              <Text type="secondary" style={{ fontSize: 11 }}>{row.sessionId.slice(0, 8)}</Text>
            </div>
          </Link>
        );
      },
    },
    {
      title: t('agents.grantInventory.col.createdBy'),
      dataIndex: 'sessionCreatedBy',
      key: 'createdBy',
      width: 160,
      render: (value: string | null) => {
        const { display, raw } = displayCreator(value);
        if (!raw) return <Text type="secondary">—</Text>;
        return <Tooltip title={raw}><Text>{display}</Text></Tooltip>;
      },
    },
    {
      title: t('agents.grantInventory.col.tool'),
      dataIndex: 'toolName',
      key: 'tool',
      width: 200,
      // 工具名是短码标识符，不得在词中断成两行；列宽不足时原生 title 兜底，不引新依赖。
      render: (toolName: string) => (
        <Text code style={{ whiteSpace: 'nowrap' }} title={toolName}>{toolName}</Text>
      ),
    },
    {
      title: t('agents.grantInventory.col.policyState'),
      key: 'policyState',
      width: 170,
      render: (_, row) => {
        const state = row.policyState;
        const tone = state === 'current' ? 'green' : state === 'stale' ? 'orange' : 'default';
        return (
          <Space size={4} wrap>
            <Tag color={tone}>{policyLabel[state]}</Tag>
            {row.usable === false && <Tag>{t('agents.grantInventory.usableFalse')}</Tag>}
          </Space>
        );
      },
    },
    {
      title: t('agents.grantInventory.col.expiresAt'),
      dataIndex: 'expiresAt',
      key: 'expiresAt',
      width: 180,
      render: (value: string | null) => {
        if (!value) return <Text type="secondary">—</Text>;
        return <Text type={within24h(value) ? 'warning' : undefined}>{formatDateTime(value)}</Text>;
      },
    },
    {
      title: t('agents.grantInventory.col.decidedBy'),
      dataIndex: 'decidedBy',
      key: 'decidedBy',
      width: 140,
      render: (value: string | null) => value ?? '—',
    },
    {
      title: t('agents.grantInventory.col.action'),
      key: 'action',
      width: 150,
      render: (_, row) => {
        // 操作列链接文本只有「查看会话」，两行易雷同；aria-label 带上会话标题（空则短码），
        // 与会话格里的展示口径一致，便于辅助技术区分。会话格那个标题链接自身文本已够，不再重复加。
        const sessionTitle = row.sessionTitle?.trim() || row.sessionId.slice(0, 8);
        const blockReason = grantRevokeBlockReason(row);
        return (
          <Space size={8} wrap>
            <Link
              to={agentSessionUrl(row.sessionId, { tab: 'approvals' })}
              aria-label={`${t('agents.grantInventory.viewSession')} ${sessionTitle}`}
            >
              {t('agents.grantInventory.viewSession')}
            </Link>
            {onRevoke && (
              <GrantRevokeButton
                row={row}
                revoking={revokingKeys?.has(row.approvalKey) ?? false}
                disabledReason={blockReason ? grantRevokeBlockedTitle(t, blockReason) : null}
                onRevoke={onRevoke}
              />
            )}
          </Space>
        );
      },
    },
  ];
  if (!compact) return columns;
  const widths: Record<string, number> = {
    session: 180,
    tool: 140,
    policyState: 120,
    expiresAt: 140,
    action: 120,
  };
  return columns
    .filter((column) => column.key !== 'createdBy' && column.key !== 'decidedBy')
    .map((column) => {
      const width = widths[String(column.key)];
      return width === undefined ? column : { ...column, width };
    });
}
