/**
 * 执行总览页的**快捷入口区**（三行动作 + 首启引导 CTA）—— 从 `DashboardPage` 外提。
 *
 * 为什么单独成文件：`DashboardPage` 的主函数体越过 300 行函数体上限（探测器按
 * **最长函数体**计，页内 `const quickSection = (...)` 这层局部片段**不减少任何行**）。
 * 本区只消费 3 个深链字符串 + 引导态判据与两个回调，无自身状态、无请求。
 *
 * 纯搬移：`data-testid`（quick-tasks / quick-executions / quick-workbench /
 * dashboard-empty-guide）、引导致动按钮的 `data-testid={guideCta.testId}`、
 * 类名（`dash5-quick-row` / `cx-action-*` / `dash5-guide`）、三个图标与 i18n key
 * 逐字保留。
 */
import { Button } from 'antd';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
  HistoryOutlined,
  RightOutlined,
  RocketOutlined,
  UnorderedListOutlined,
} from '@ant-design/icons';

export interface DashboardQuickLinksProps {
  /** 任务列表深链（含项目上下文） */
  tasksHref: string;
  /** 执行列表深链（含项目上下文） */
  executionsHref: string;
  /** 首启引导是否处于可展示态 */
  guideActive: boolean;
  guideCta: { label: string; hint: string; go: () => void; testId: string };
  onDismissGuide: () => void;
}

export default function DashboardQuickLinks({
  tasksHref,
  executionsHref,
  guideActive,
  guideCta,
  onDismissGuide,
}: DashboardQuickLinksProps) {
  const { t } = useTranslation();

  return (
    <section className="cx-card cx-col-4" aria-label={t('dashboard.quick.title')}>
      <div className="cx-card-head">
        <div>
          <h2 className="cx-card-title">{t('dashboard.quick.title')}</h2>
        </div>
      </div>
      <div className="cx-card-body">
        <div className="cx-action-list dash5-quick-list">
          <Link className="cx-action-row dash5-quick-row" data-testid="quick-tasks" to={tasksHref}>
            <span className="cx-action-icon"><UnorderedListOutlined /></span>
            <span className="cx-action-main">
              <span className="cx-action-title">{t('nav.tasks')}</span>
            </span>
            <span className="cx-chevron"><RightOutlined /></span>
          </Link>
          <Link className="cx-action-row dash5-quick-row" data-testid="quick-executions" to={executionsHref}>
            <span className="cx-action-icon"><HistoryOutlined /></span>
            <span className="cx-action-main">
              <span className="cx-action-title">{t('nav.executions')}</span>
            </span>
            <span className="cx-chevron"><RightOutlined /></span>
          </Link>
          <Link className="cx-action-row dash5-quick-row" data-testid="quick-workbench" to="/workbench">
            <span className="cx-action-icon"><RocketOutlined /></span>
            <span className="cx-action-main">
              <span className="cx-action-title">{t('dashboard.openWorkbench')}</span>
            </span>
            <span className="cx-chevron"><RightOutlined /></span>
          </Link>
        </div>

        {guideActive ? (
          <div className="dash5-guide" data-testid="dashboard-empty-guide">
            <span className="cx-card-sub">{guideCta.hint}</span>
            <div className="dash5-guide-actions">
              <Button type="primary" size="small" data-testid={guideCta.testId} onClick={guideCta.go}>
                {guideCta.label}
              </Button>
              <Button type="text" size="small" aria-label={t('onboarding.dismiss')} onClick={onDismissGuide}>
                ×
              </Button>
            </div>
          </div>
        ) : null}
      </div>
    </section>
  );
}
