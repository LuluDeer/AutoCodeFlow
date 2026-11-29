import { useState, type ReactNode } from 'react';
import { Col, Row, Typography, Button } from 'antd';
import { DownOutlined, UpOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import ApprovalQueueCard from '../components/dashboard/ApprovalQueueCard';
import NorthStarCard from '../components/dashboard/NorthStarCard';
import '../i18n';

const { Text } = Typography;

/**
 * Dashboard 的「执行与审批概览」分区。
 *
 * Round4-P1 业务定位重述：首屏只放审批卡（业务用户都能处理）；
 * 北极星卡（仅 ADMIN，data-testid=north-star-card 不可改）不删除，
 * 与父页面传入的 KPI / 趋势 / 失败榜一起归入「运行监控」折叠区，默认收起——
 * 业务人员首屏不再撞见 D/A 口径术语和运维数字墙。
 *
 * 折叠用受控状态 + display 切换：收起时内容仍在 DOM（display:none），
 * 所有既有 data-testid 与读失败/0% 断言继续有效；只切换可见性，不卸载组件。
 *
 * 历史约束保留：CostPostureCard / TtfvCard 不再由本分区渲染
 * （TtfvCard 已删除，cost 卡 testid 不出现在 boss-cockpit 内）。
 */
export function ExecutiveCockpitSection({ isAdmin, children }: { isAdmin: boolean; children?: ReactNode }) {
  const { t } = useTranslation();
  const [monitorOpen, setMonitorOpen] = useState(false);
  return (
    <section data-testid="boss-cockpit" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <Text strong style={{ fontSize: 15 }}>{t('dashboard.cockpit.title')}</Text>
      <Row gutter={[16, 16]} align="stretch">
        {/* UX 走查 2026-11-29：首屏只剩审批卡一张，md 半宽会在右侧留整片空白；
            独占整行让队列行有完整阅读宽度（IA 不变：仍只有审批卡常驻首屏）。 */}
        <Col xs={24}><ApprovalQueueCard /></Col>
      </Row>
      <div data-testid="dashboard-monitor-collapse">
        <Button
          type="text"
          data-testid="dashboard-monitor-toggle"
          aria-expanded={monitorOpen}
          icon={monitorOpen ? <UpOutlined /> : <DownOutlined />}
          onClick={() => setMonitorOpen(open => !open)}
        >
          <Text strong style={{ fontSize: 14 }}>{t('dashboard.monitor.title')}</Text>
        </Button>
        <div
          data-testid="dashboard-monitor-panel"
          style={{ display: monitorOpen ? 'flex' : 'none', flexDirection: 'column', gap: 16 }}
        >
          {isAdmin && <NorthStarCard />}
          {children}
        </div>
      </div>
    </section>
  );
}
