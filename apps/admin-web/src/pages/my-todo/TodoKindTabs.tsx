/**
 * W4-2 待办分类汇总条：全部 + 各分类计数，点击切换过滤 Tab。
 */
import { Tabs } from 'antd';
import { useTranslation } from 'react-i18next';

import { KIND_LABEL_KEYS } from './meta';
import type { MyTodoKind } from './types';

export type TodoTabKey = 'all' | MyTodoKind;

const KIND_ORDER: MyTodoKind[] = [
  'approval',
  'delegation',
  'work_item',
  'credential_expiry',
  'subscription_dead_letter',
  'transfer',
];

interface TodoKindTabsProps {
  counts: Partial<Record<MyTodoKind, number>>;
  active: TodoTabKey;
  onChange: (key: TodoTabKey) => void;
}

export default function TodoKindTabs({ counts, active, onChange }: TodoKindTabsProps) {
  const { t } = useTranslation();
  const total = KIND_ORDER.reduce((sum, kind) => sum + (counts[kind] ?? 0), 0);

  const items = [
    { key: 'all', label: `${t('myTodo.tabAll')} ${total}` },
    ...KIND_ORDER.map((kind) => ({
      key: kind,
      label: `${t(KIND_LABEL_KEYS[kind])} ${counts[kind] ?? 0}`,
    })),
  ];

  return <Tabs activeKey={active} items={items} onChange={(key) => onChange(key as TodoTabKey)} />;
}
