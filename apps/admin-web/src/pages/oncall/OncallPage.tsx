import { useState } from 'react';
import { Tabs } from 'antd';
import { useTranslation } from 'react-i18next';
import PageHeader from '../../components/PageHeader';
import { SchedulesTab } from './SchedulesTab';
import { RulesTab } from './RulesTab';
import { AlertsTab } from './AlertsTab';

/**
 * W3-5 值班与告警路由页面（ADMIN-only，路由挂载由 lead 包 `<RequireAdmin>`）。
 *
 * · Tab「值班表」：值班表 CRUD、覆盖窗口、当前值班人查询；
 * · Tab「告警路由」：分级路由规则 CRUD 与启停；
 * · Tab「告警处理」：手动触发测试告警、查看路由结果并确认 ack。
 *
 * 鉴权口径全部由后端收口（OncallController 类级 `@Roles(ADMIN)`）；本组件不另做角色判断。
 */
export default function OncallPage() {
  const { t } = useTranslation();
  const [activeTab, setActiveTab] = useState('schedules');

  return (
    <div>
      <PageHeader title={t('oncall.title')} description={t('oncall.subtitle')} />
      <Tabs
        activeKey={activeTab}
        onChange={setActiveTab}
        items={[
          { key: 'schedules', label: t('oncall.tab.schedules'), children: <SchedulesTab /> },
          { key: 'rules', label: t('oncall.tab.rules'), children: <RulesTab /> },
          { key: 'alerts', label: t('oncall.tab.alerts'), children: <AlertsTab /> },
        ]}
      />
    </div>
  );
}
