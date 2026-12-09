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
import { displayCreator, policyLabelMap, within24h } from './shared';

const { Text } = Typography;

export function buildGrantColumns(t: TFunction): ColumnsType<AgentGrantInventoryItem> {
  const policyLabel = policyLabelMap(t);
  return [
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
      width: 180,
      render: (toolName: string) => <Text code>{toolName}</Text>,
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
      width: 180,
      render: (value: string | null) => {
        if (!value) return <Text type="secondary">—</Text>;
        return <Text type={within24h(value) ? 'warning' : undefined}>{formatDateTime(value)}</Text>;
      },
    },
    {
      title: t('agents.grantInventory.col.decidedBy'),
      dataIndex: 'decidedBy',
      width: 140,
      render: (value: string | null) => value ?? '—',
    },
    {
      title: t('agents.grantInventory.col.action'),
      key: 'action',
      width: 110,
      render: (_, row) => (
        <Link to={agentSessionUrl(row.sessionId, { tab: 'approvals' })}>
          {t('agents.grantInventory.viewSession')}
        </Link>
      ),
    },
  ];
}
