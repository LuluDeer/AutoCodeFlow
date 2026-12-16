/**
 * 配额层管理 · 移动端卡片（≤768px 结构级降级，R12 四档视口）。
 *
 * 桌面表在 375 需要 900px 内部横滚，层级/范围标识之外的规则列首屏不可见。
 * 卡片按首查信息组织：层级 + 范围标识 / 三条规则摘要 / 更新时间 / 操作
 * （编辑、删除与桌面共用同两个回调，不复制写操作）。
 */
import { Button, Tag } from 'antd';
import { useTranslation } from 'react-i18next';
import { formatDateTime } from '../../utils/timeFormat';
import type { components } from '../../types/generated/api-types';

type QuotaLayer = components['schemas']['EmployeeQuotaLayerDto'];
type QuotaScope = QuotaLayer['scope'];

export interface QuotaLayerMobileCardsProps {
  rows: QuotaLayer[];
  scopeLabels: Record<QuotaScope, string>;
  onEdit: (row: QuotaLayer) => void;
  onDelete: (row: QuotaLayer) => void;
}

export default function QuotaLayerMobileCards({
  rows,
  scopeLabels,
  onEdit,
  onDelete,
}: QuotaLayerMobileCardsProps) {
  const { t } = useTranslation();
  return (
    <div className="acf-table-cards-mobile" data-testid="quota-mobile-cards">
      {rows.map((row) => (
        <div className="acf-table-card" data-testid={`quota-mobile-card-${row.id}`} key={row.id}>
          <div className="acf-table-card-header">
            <div className="acf-table-card-title" style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
              <Tag style={{ marginInlineEnd: 0 }}>{scopeLabels[row.scope] ?? row.scope}</Tag>
              <span
                title={row.scopeId}
                style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
              >
                {row.scopeId}
              </span>
            </div>
          </div>
          <div className="acf-table-card-body">
            <div className="acf-table-card-row">
              <span className="acf-table-card-value">
                {t('quotaLayers.column.dailyRuns')} {row.rules?.dailyRuns ?? '—'}
                {' · '}
                {t('quotaLayers.column.monthlyRuns')} {row.rules?.monthlyRuns ?? '—'}
                {' · '}
                {t('quotaLayers.column.maxActive')} {row.rules?.maxActive ?? '—'}
              </span>
            </div>
            <div className="acf-table-card-row">
              <span className="acf-table-card-label">{t('quotaLayers.column.updatedAt')}</span>
              <span className="acf-table-card-value">{formatDateTime(row.updatedAt)}</span>
            </div>
          </div>
          <div className="acf-table-card-actions">
            <Button
              type="link"
              size="small"
              data-testid={`quota-edit-${row.id}`}
              onClick={() => onEdit(row)}
            >
              {t('quotaLayers.action.edit')}
            </Button>
            <Button
              type="link"
              size="small"
              danger
              data-testid={`quota-delete-${row.id}`}
              onClick={() => onDelete(row)}
            >
              {t('quotaLayers.action.delete')}
            </Button>
          </div>
        </div>
      ))}
    </div>
  );
}
