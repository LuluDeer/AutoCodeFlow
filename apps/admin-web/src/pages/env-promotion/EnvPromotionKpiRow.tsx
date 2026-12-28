import { Col, Row, theme } from 'antd';
import {
  CheckCircleOutlined,
  ClockCircleOutlined,
  DeploymentUnitOutlined,
  SafetyCertificateOutlined,
} from '@ant-design/icons';

import { MetricTile } from '../../components/ui/page-kit';
import type { EnvPromotionCopy } from './locales';
import type { PromotionPipelineOverviewStats } from './types';

interface EnvPromotionKpiRowProps {
  stats: PromotionPipelineOverviewStats;
  loading: boolean;
  copy: EnvPromotionCopy;
}

export default function EnvPromotionKpiRow({
  stats,
  loading,
  copy,
}: EnvPromotionKpiRowProps) {
  const { token } = theme.useToken();
  const display = (n: number) => (loading ? '—' : n);

  return (
    <Row gutter={[16, 16]} data-testid="env-promotion-kpi-row">
      <Col xs={24} sm={12} lg={6}>
        <MetricTile
          testId="env-promotion-kpi-total"
          label={copy.kpi.totalLabel}
          value={display(stats.total)}
          hint={copy.kpi.totalHint}
          icon={<DeploymentUnitOutlined style={{ color: token.colorPrimary }} />}
        />
      </Col>
      <Col xs={24} sm={12} lg={6}>
        <MetricTile
          testId="env-promotion-kpi-pending"
          label={copy.kpi.pendingLabel}
          value={display(stats.pendingApproval)}
          hint={copy.kpi.pendingHint}
          valueColor={stats.pendingApproval > 0 ? token.colorWarning : undefined}
          icon={<ClockCircleOutlined style={{ color: token.colorWarning }} />}
        />
      </Col>
      <Col xs={24} sm={12} lg={6}>
        <MetricTile
          testId="env-promotion-kpi-approved"
          label={copy.kpi.approvedLabel}
          value={display(stats.approved)}
          hint={copy.kpi.approvedHint}
          valueColor={token.colorInfo}
          icon={<SafetyCertificateOutlined style={{ color: token.colorInfo }} />}
        />
      </Col>
      <Col xs={24} sm={12} lg={6}>
        <MetricTile
          testId="env-promotion-kpi-applied"
          label={copy.kpi.appliedLabel}
          value={display(stats.applied)}
          hint={copy.kpi.appliedHint(stats.prodTargets)}
          valueColor={token.colorSuccess}
          icon={<CheckCircleOutlined style={{ color: token.colorSuccess }} />}
        />
      </Col>
    </Row>
  );
}
