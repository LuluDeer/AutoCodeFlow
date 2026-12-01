/**
 * 老板驾驶舱壳（V5）：只负责把五个纵向区块装进一个 `boss-cockpit` 容器，
 * 不再自带 Row/Col、不再自己 import 北极星卡——布局由页面用 `.cx-grid` 表达，
 * 北极星节点由 DashboardPage 直接注入（静态健康检查脚本认页面里的
 * `import NorthStarCard` + `<NorthStarCard />`）。
 */
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import '../../i18n';

export interface DashboardCockpitSectionProps {
  /** 区1：4 张 KPI 卡（`.cx-grid`）。 */
  kpi: ReactNode;
  /** 区2：趋势 + 行动中心（`.cx-grid.dash5-main`）。 */
  main: ReactNode;
  /** 区3：老板北极星（仅 ADMIN；`.cx-grid` 内的 `.cx-col-12`）。 */
  northStar?: ReactNode;
  /** 区4：失败 Top / 执行器热力 / 调度延迟（`.cx-grid`）。 */
  analysis: ReactNode;
  /** 区5：最近执行 + 快捷入口（`.cx-grid`）。 */
  tail: ReactNode;
}

export default function DashboardCockpitSection({
  kpi,
  main,
  northStar,
  analysis,
  tail,
}: DashboardCockpitSectionProps) {
  const { t } = useTranslation();
  return (
    <section className="dash5-cockpit" data-testid="boss-cockpit">
      <span className="dash-v2-sr-only">{t('dashboard.cockpit.title')}</span>
      {kpi}
      {main}
      {northStar}
      {analysis}
      {tail}
    </section>
  );
}
