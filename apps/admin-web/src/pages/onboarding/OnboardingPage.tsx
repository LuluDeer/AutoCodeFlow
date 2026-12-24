/**
 * W6-3 入职清单页面（薄页面壳）。
 *
 * 两个 Tab：「入职清单」（我的 / 我管理的实例，勾选与完成）与「入职模板」
 * （模板表格 + 编辑弹窗，写面 ADMIN-only，后端收口）。只做页头 + Tab 挂载，
 * 数据拉取与错误处理在各自 Tab 内。路由 /onboarding 由 lead 收口时注册。
 */
import { useState } from 'react';
import { Tabs } from 'antd';
import { useTranslation } from 'react-i18next';

import PageHeader from '../../components/PageHeader';
import RunsTab from './RunsTab';
import TemplatesTab from './TemplatesTab';

export default function OnboardingPage() {
  const { t } = useTranslation();
  const [active, setActive] = useState('runs');

  return (
    <div>
      <PageHeader title={t('onboarding.page.title')} description={t('onboarding.page.subtitle')} />
      <Tabs
        activeKey={active}
        onChange={setActive}
        items={[
          { key: 'runs', label: t('onboarding.tab.runs'), children: <RunsTab /> },
          { key: 'templates', label: t('onboarding.tab.templates'), children: <TemplatesTab /> },
        ]}
      />
    </div>
  );
}
