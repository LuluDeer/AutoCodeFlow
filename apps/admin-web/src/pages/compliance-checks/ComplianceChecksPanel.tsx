/**
 * W7-9 合规巡检面板：三个 Tab（巡检运行 / 巡检模板 / 风险接受）。
 *
 * 数据拉取与错误处理在各自 Tab 内；所有文案走 i18n（unit `complianceChecks`）。
 */
import { useState } from 'react';
import { Tabs } from 'antd';
import { useTranslation } from 'react-i18next';

import RunsTab from './RunsTab';
import TemplatesTab from './TemplatesTab';
import WaiversTab from './WaiversTab';

export default function ComplianceChecksPanel() {
  const { t } = useTranslation();
  const [active, setActive] = useState('runs');

  return (
    <Tabs
      activeKey={active}
      onChange={setActive}
      items={[
        { key: 'runs', label: t('complianceChecks.tab.runs'), children: <RunsTab /> },
        { key: 'templates', label: t('complianceChecks.tab.templates'), children: <TemplatesTab /> },
        { key: 'waivers', label: t('complianceChecks.tab.waivers'), children: <WaiversTab /> },
      ]}
    />
  );
}
