/**
 * 审计日志 · 移动端卡片列表（≤768px，MOBILE-CARD-01）。
 *
 * 从 audit/index.tsx 外提：页面非注释行/分支密度都贴住体量基线，卡片块是
 * 纯展示。卡片按首查信息组织：操作+结果 / 操作人·IP / 资源+资源ID / 时间 /
 * 详情；分页仍由页面底部的自绘 pager 承担。
 */
import type { ReactNode } from 'react';
import { Button, Card, Tag, Tooltip, Typography } from 'antd';
import { EyeOutlined } from '@ant-design/icons';
import { Link } from 'react-router-dom';
import type { TFunction } from 'i18next';
import type { AuditLog } from '../../api/audit';
import { formatDateTime } from '../../utils/timeFormat';
import { auditActionLabel, formatAuditIp, formatAuditResource } from './resourceOptions';
import { RESULT_COLOR, RESULT_LABELS, operatorText, resourceIdHref } from './auditMeta';

export interface AuditMobileListProps {
  rows: AuditLog[];
  emptyNode: ReactNode;
  onViewDetail: (detail: Record<string, unknown>, action: string) => void;
  t: TFunction;
}

export default function AuditMobileList({
  rows,
  emptyNode,
  onViewDetail,
  t,
}: AuditMobileListProps) {
  const resultLabels = RESULT_LABELS(t);
  if (rows.length === 0) return <>{emptyNode}</>;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      {rows.map((r) => {
        const { label, known } = auditActionLabel(r.action, t);
        const href = resourceIdHref(r.resource, r.resourceId, r.detail);
        return (
          <Card key={r.id} size="small">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
              {known ? (
                <Typography.Text strong style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{label}</Typography.Text>
              ) : (
                <Typography.Text code style={{ fontSize: 12, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{r.action}</Typography.Text>
              )}
              <Tag color={RESULT_COLOR[r.result] ?? 'default'} style={{ marginInlineEnd: 0 }}>{resultLabels[r.result] ?? r.result}</Tag>
            </div>
            <div style={{ marginTop: 6, fontSize: 12, color: 'var(--chart-axis-text)' }}>
              {operatorText(r) || t('audit.operator.system')}
              {r.ip ? <Tooltip title={r.ip}><span>{` · ${formatAuditIp(r.ip)}`}</span></Tooltip> : ''}
            </div>
            <div style={{ marginTop: 4, fontSize: 12, color: 'var(--chart-axis-text)' }}>
              {formatAuditResource(r.resource, t)}
              {r.resourceId ? (
                <>
                  {' · '}
                  {href ? <Link to={href}>{r.resourceId.slice(0, 8)}…</Link> : r.resourceId.slice(0, 8) + '…'}
                </>
              ) : null}
            </div>
            <div style={{ marginTop: 6, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                {formatDateTime(r.createdAt)}
              </Typography.Text>
              {r.detail && Object.keys(r.detail).length > 0 && (
                <Button
                  type="link"
                  size="small"
                  icon={<EyeOutlined />}
                  onClick={() => onViewDetail(r.detail ?? {}, r.action)}
                >
                  {t('audit.action.view')}
                </Button>
              )}
            </div>
          </Card>
        );
      })}
    </div>
  );
}
