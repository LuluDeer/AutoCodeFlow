import { Card, Empty } from 'antd';
import { useTranslation } from 'react-i18next';
import type { CapabilityDump } from '../../api/capabilities';
import { formatValue } from './options';

interface CapabilitiesDumpMobileListProps {
  rows: CapabilityDump['dump'];
}

/**
 * MOBILE-CARD-01（dump）：≤768px 配置审计只读卡片列表。
 *
 * 桌面 5 列表格（字段/分层/生效值/来源/规则）在 390px 下互相挤压；本组件把每个
 * 字段组织成一张小卡：字段名（mono）→ 各层来源值 → 生效值/来源/规则。
 * 与桌面 Table 共用 `formatValue`，并保留 `dump-layer-${name}` testid 语义。
 * 只读，不承载任何操作按钮。
 */
export default function CapabilitiesDumpMobileList({ rows }: CapabilitiesDumpMobileListProps) {
  const { t } = useTranslation();

  if (rows.length === 0) {
    return (
      <div data-testid="cap-dump-mobile-list" style={{ marginTop: 14 }}>
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} />
      </div>
    );
  }

  return (
    <div
      data-testid="cap-dump-mobile-list"
      style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 14 }}
    >
      {rows.map((row) => (
        <Card key={row.field} size="small" data-testid={`cap-dump-mobile-card-${row.field}`}>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, minWidth: 0 }}>
            <span style={{ flexShrink: 0, fontSize: 12, color: 'var(--chart-axis-text)' }}>
              {t('capabilities.dump.col.field')}
            </span>
            <span
              className="sys-mono"
              style={{ fontWeight: 600, minWidth: 0, overflowWrap: 'anywhere' }}
            >
              {row.field}
            </span>
          </div>

          <div style={{ marginTop: 8 }}>
            <div style={{ fontSize: 12, color: 'var(--chart-axis-text)' }}>
              {t('capabilities.dump.col.layers')}
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 2, marginTop: 2 }}>
              {row.layers.map((layer) => (
                <span
                  className="sys-mono"
                  key={layer.name}
                  data-testid={`dump-layer-${layer.name}`}
                  style={{ fontSize: 12, overflowWrap: 'anywhere' }}
                >
                  {layer.name}：{formatValue(layer.value)}
                </span>
              ))}
            </div>
          </div>

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'minmax(64px, auto) 1fr',
              gap: '4px 10px',
              marginTop: 8,
              fontSize: 12,
            }}
          >
            <span style={{ color: 'var(--chart-axis-text)' }}>
              {t('capabilities.dump.col.effective')}
            </span>
            <span className="sys-mono" style={{ overflowWrap: 'anywhere' }}>
              {formatValue(row.effective)}
            </span>
            <span style={{ color: 'var(--chart-axis-text)' }}>
              {t('capabilities.dump.col.source')}
            </span>
            <span style={{ overflowWrap: 'anywhere' }}>{row.source}</span>
            <span style={{ color: 'var(--chart-axis-text)' }}>
              {t('capabilities.dump.col.rule')}
            </span>
            <span style={{ overflowWrap: 'anywhere' }}>{row.rule}</span>
          </div>
        </Card>
      ))}
    </div>
  );
}
