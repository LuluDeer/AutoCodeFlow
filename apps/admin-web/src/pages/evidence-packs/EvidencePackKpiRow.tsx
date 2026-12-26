import { Col, Row, theme } from 'antd';
import {
  FileProtectOutlined,
  LockOutlined,
  SafetyCertificateOutlined,
} from '@ant-design/icons';

import { MetricTile } from '../../components/ui/page-kit';
import type { EvidencePacksCopy } from './locales';
import type { EvidencePackOverviewStats } from './types';

interface EvidencePackKpiRowProps {
  stats: EvidencePackOverviewStats;
  loading: boolean;
  copy: EvidencePacksCopy;
}

export default function EvidencePackKpiRow({
  stats,
  loading,
  copy,
}: EvidencePackKpiRowProps) {
  const { token } = theme.useToken();
  const displayValue = (n: number, capped = false) =>
    loading ? '—' : capped ? `${n}+` : n;

  return (
    <Row gutter={[16, 16]} data-testid="evidence-packs-kpi-row">
      <Col xs={24} sm={8}>
        <MetricTile
          testId="evidence-packs-kpi-total"
          label={copy.kpi.totalLabel}
          value={displayValue(stats.total)}
          hint={copy.kpi.totalHint}
          icon={<FileProtectOutlined style={{ color: token.colorPrimary }} />}
        />
      </Col>
      <Col xs={24} sm={8}>
        <MetricTile
          testId="evidence-packs-kpi-sealed"
          label={copy.kpi.sealedLabel}
          value={displayValue(stats.sealed)}
          hint={copy.kpi.sealedHint}
          valueColor={token.colorSuccess}
          icon={<LockOutlined style={{ color: token.colorSuccess }} />}
        />
      </Col>
      <Col xs={24} sm={8}>
        <MetricTile
          testId="evidence-packs-kpi-retention"
          label={copy.kpi.retentionLabel}
          value={displayValue(stats.retentionActive, stats.retentionSampleCapped)}
          hint={
            stats.retentionSampleCapped
              ? copy.kpi.retentionCappedHint
              : copy.kpi.retentionHint
          }
          valueColor={token.colorInfo}
          icon={<SafetyCertificateOutlined style={{ color: token.colorInfo }} />}
        />
      </Col>
    </Row>
  );
}
