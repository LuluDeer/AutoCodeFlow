/**
 * 子单计数入口（X-6 fan-in 读面）：列表行若有直接子单，展示子单数并点击
 * 跳转到该父单的子委派列表；无子单显示占位符。
 *
 * 文案全部走 i18n；计数占位符 `{{count}}` 与后端汇总 `childSummary.total` 对齐。
 */
import { Button } from 'antd';
import { useTranslation } from 'react-i18next';

import type { Delegation } from './types';

interface DelegationChildrenBadgeProps {
  row: Delegation;
  onOpenChildren: (row: Delegation) => void;
}

export function DelegationChildrenBadge({
  row,
  onOpenChildren,
}: DelegationChildrenBadgeProps) {
  const { t } = useTranslation();
  const total = row.childSummary?.total ?? 0;

  if (total <= 0) return <span>—</span>;

  return (
    <Button
      type="link"
      size="small"
      style={{ padding: 0, height: 'auto' }}
      onClick={(event) => {
        // 阻止冒泡到行点击（行点击打开详情抽屉）。
        event.stopPropagation();
        onOpenChildren(row);
      }}
    >
      {t('delegations.childrenCount', { count: total })}
    </Button>
  );
}

export default DelegationChildrenBadge;
