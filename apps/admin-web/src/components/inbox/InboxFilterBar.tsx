/**
 * QP-V5：收件箱视图分段（全部 / 需处理 / 只读关注）。
 *
 * 版式由 `cx-toolbar` 承载（父级负责 padding / 底边 / 折行），本组件只输出分段本身，
 * 不再自带 `marginBottom` —— 此前那 16px 让分段与下方的搜索框隔成两套筛选体系。
 * `data-testid` 与三个取值保持不变（页面按 `InboxFilterMode` 过滤的逻辑一行未动）。
 */
import { Segmented } from 'antd';
import { useTranslation } from 'react-i18next';

export type InboxFilterMode = 'all' | 'actionable' | 'readonly';

export interface InboxFilterBarProps {
  value: InboxFilterMode;
  onChange: (mode: InboxFilterMode) => void;
}

export default function InboxFilterBar({ value, onChange }: InboxFilterBarProps) {
  const { t } = useTranslation();
  return (
    <Segmented<InboxFilterMode>
      data-testid="inbox-filter-bar"
      className="qp-filterbar"
      size="small"
      value={value}
      onChange={(next) => onChange(next)}
      options={[
        { value: 'all', label: t('inbox.filter.all') },
        { value: 'actionable', label: t('inbox.filter.actionable') },
        { value: 'readonly', label: t('inbox.filter.readonly') },
      ]}
    />
  );
}
