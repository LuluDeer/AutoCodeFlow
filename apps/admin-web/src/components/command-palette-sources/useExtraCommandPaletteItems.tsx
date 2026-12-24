/**
 * W4-10 命令面板快捷条目数据源 hook。
 *
 * 返回类型直接复用 `palette-sections` 的 `StaticAction`（key/id/title/description/to/
 * adminOnly/icon），由 lead 并入 CommandPalette 的 `pageNavActions`（见切片报告）。
 * 导航经 `to` 字段交回 CommandPalette 的 `runStaticAction` 统一跳转，本 hook 不
 * 自造条目结构。中英文 / 拼音关键词写进 `description`，与现有搜索索引口径一致。
 */
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import {
  DashboardOutlined,
  HistoryOutlined,
  MailOutlined,
  SafetyCertificateOutlined,
  SwapOutlined,
} from '@ant-design/icons';

import type { StaticAction } from '../palette-sections';

export interface ExtraCommandPaletteOptions {
  /** 预留导航覆盖位；条目实际跳转由 `to` 字段交回 CommandPalette 统一处理。 */
  navigate?: (to: string) => void;
}

export function useExtraCommandPaletteItems(): StaticAction[] {
  const { t } = useTranslation();

  return useMemo<StaticAction[]>(
    () => [
      {
        key: 'wave4-todo',
        id: 'wave4-todo',
        title: t('nav.myTodo'),
        description: t('palette.pageNav.myTodoDesc'),
        to: '/me/todo',
        icon: <MailOutlined />,
      },
      {
        key: 'wave4-transfer',
        id: 'wave4-transfer',
        title: t('nav.assetTransfers'),
        description: t('palette.pageNav.assetTransfersDesc'),
        to: '/asset-transfers',
        icon: <SwapOutlined />,
      },
      {
        key: 'wave4-ledger',
        id: 'wave4-ledger',
        title: t('nav.changeLedger'),
        description: t('palette.pageNav.changeLedgerDesc'),
        to: '/change-ledger',
        icon: <HistoryOutlined />,
      },
      {
        key: 'wave4-duty',
        id: 'wave4-duty',
        title: t('nav.employeeDuty'),
        description: t('palette.pageNav.employeeDutyDesc'),
        to: '/employee-duty',
        icon: <SafetyCertificateOutlined />,
      },
      {
        key: 'wave4-presets',
        id: 'wave4-presets',
        title: t('nav.runPresets'),
        description: t('palette.pageNav.runPresetsDesc'),
        to: '/run-presets',
        icon: <DashboardOutlined />,
      },
    ],
    [t],
  );
}
