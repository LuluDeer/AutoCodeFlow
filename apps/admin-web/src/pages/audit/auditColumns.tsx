/**
 * 审计列表 · 列定义（从 audit/index.tsx 外提）。
 *
 * 外提原因有两个，都是硬约束：
 *   · audit/index.tsx 的非注释行已贴住 600 高水位，compact 列集合不能再内联；
 *   · 列定义是纯声明，只依赖 `t` 与「查看详情」回调，适合独立成模块。
 *
 * 1440 宽档逐列宽度与改动前一致；`compact=true`（<1440）收掉 ID / 资源类型
 * 两个低优先列并收紧其余列宽，保证 1024/820 无表内横滚、操作列可见。
 */
import { Button, Space, Tag, Tooltip, Typography } from 'antd';
import { EyeOutlined } from '@ant-design/icons';
import { Link } from 'react-router-dom';
import type { ColumnsType } from 'antd/es/table';
import type { TFunction } from 'i18next';
import type { AuditLog } from '../../api/audit';
import { formatDateTime } from '../../utils/timeFormat';
import { auditActionLabel, formatAuditIp, formatAuditResource } from './resourceOptions';
import { RESULT_COLOR, RESULT_LABELS, operatorText, resourceIdHref } from './auditMeta';

export interface AuditColumnsDeps {
  /** 查看 detail JSON 弹窗（页面 state 仍留在 index.tsx）。 */
  onViewDetail: (detail: Record<string, unknown>, action: string) => void;
}

/**
 * 构建审计表列集合。
 *
 * `compact=false`（≥1440）逐列宽度与改动前完全一致；`compact=true` 收掉
 * ID / 资源类型两列——前者是内部主键，后者与可点击的资源 ID 重复——并把
 * 剩余列宽收紧到 680，确保 820 的 698px 内容区也放得下。
 */
export function buildAuditColumns(
  t: TFunction,
  compact: boolean,
  { onViewDetail }: AuditColumnsDeps,
): ColumnsType<AuditLog> {
  const resultLabels = RESULT_LABELS(t);
  const columns: ColumnsType<AuditLog> = [
    { title: 'ID', dataIndex: 'id', key: 'id', width: compact ? 0 : 70 },
    {
      title: t('audit.col.operator'),
      dataIndex: 'username',
      key: 'username',
      width: compact ? 120 : 120,
      render: (_v: string, r: AuditLog) => {
        const operator = operatorText(r);
        return (
          <Space orientation="vertical" size={0}>
            {operator ? <Typography.Text strong>{operator}</Typography.Text> : <Tag>{t('audit.operator.system')}</Tag>}
            {r.ip && <Tooltip title={r.ip}><Typography.Text type="secondary" style={{ fontSize: 12 }}>{formatAuditIp(r.ip)}</Typography.Text></Tooltip>}
          </Space>
        );
      },
    },
    {
      title: t('audit.col.action'),
      dataIndex: 'action',
      key: 'action',
      width: compact ? 160 : 180,
      ellipsis: true,
      render: (v: string) => {
        const { label, known } = auditActionLabel(v, t);
        return known ? (
          <Typography.Text>{label}</Typography.Text>
        ) : (
          <Typography.Text code style={{ fontSize: 12 }}>{v}</Typography.Text>
        );
      },
    },
    { title: t('audit.col.resource'), dataIndex: 'resource', key: 'resource', width: compact ? 0 : 120, ellipsis: true, render: (v: string) => formatAuditResource(v, t) },
    {
      title: t('audit.col.resourceId'),
      dataIndex: 'resourceId',
      key: 'resourceId',
      width: compact ? 100 : 120,
      onHeaderCell: () => ({ style: { whiteSpace: 'nowrap' } }),
      render: (v: string, r: AuditLog) => {
        if (!v) return '—';
        const href = resourceIdHref(r.resource, v, r.detail);
        const content = (
          <Typography.Text style={{ fontFamily: 'monospace', fontSize: 12 }}>
            {v.length > 8 ? v.slice(0, 8) + '…' : v}
          </Typography.Text>
        );
        return (
          <Tooltip title={href ? t('audit.resourceId.openHint', { id: v }) : v}>
            {href ? <Link to={href}>{content}</Link> : content}
          </Tooltip>
        );
      },
    },
    {
      title: t('audit.col.result'),
      dataIndex: 'result',
      key: 'result',
      width: compact ? 80 : 96,
      render: (v: string) => (
        <Tag color={RESULT_COLOR[v] ?? 'default'}>{resultLabels[v] ?? v}</Tag>
      ),
    },
    {
      title: t('audit.col.detail'),
      dataIndex: 'detail',
      key: 'detail',
      width: compact ? 70 : 80,
      render: (v: Record<string, unknown>, r: AuditLog) => v && Object.keys(v).length > 0 ? (
        <Button
          type="link"
          size="small"
          icon={<EyeOutlined />}
          onClick={() => onViewDetail(v, r.action)}
        >
          {t('audit.action.view')}
        </Button>
      ) : '—',
    },
    {
      title: t('audit.col.time'),
      dataIndex: 'createdAt',
      key: 'createdAt',
      width: compact ? 150 : 180,
      render: (v: string) => formatDateTime(v),
    },
  ];
  if (!compact) return columns;
  return columns.filter((column) => column.key !== 'id' && column.key !== 'resource');
}
