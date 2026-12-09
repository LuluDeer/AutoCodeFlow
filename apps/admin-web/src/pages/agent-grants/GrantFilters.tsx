/**
 * R310/R311 · 免审授权盘点筛选区：发起人/工具名草稿输入、查询/重置、策略态筛选 Tag。
 *
 * 草稿键入不直接进 URL；查询 / 回车才提交。策略态 Tag 可关闭，关闭即清除 state 回全部。
 */
import { Button, Input, Tag } from 'antd';
import { useTranslation } from 'react-i18next';
import { type PolicyState, policyLabelMap } from './shared';

interface GrantFiltersProps {
  usernameDraft: string;
  toolNameDraft: string;
  onUsernameDraft: (value: string) => void;
  onToolNameDraft: (value: string) => void;
  onSearch: () => void;
  onReset: () => void;
  policyState: PolicyState | undefined;
  onClearPolicy: () => void;
}

export default function GrantFilters({
  usernameDraft,
  toolNameDraft,
  onUsernameDraft,
  onToolNameDraft,
  onSearch,
  onReset,
  policyState,
  onClearPolicy,
}: GrantFiltersProps) {
  const { t } = useTranslation();
  const policyLabel = policyLabelMap(t);

  return (
    <>
      {policyState && (
        <Tag closable onClose={onClearPolicy} style={{ marginTop: 12 }}>
          {t('agents.grantInventory.filter.policyTag', { label: policyLabel[policyState] })}
        </Tag>
      )}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          onSearch();
        }}
      >
        <div className="cx-toolbar-row" style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <Input
            aria-label={t('agents.grantInventory.col.createdBy')}
            placeholder={t('agents.grantInventory.filter.usernamePlaceholder')}
            value={usernameDraft}
            allowClear
            style={{ width: 220, maxWidth: '100%' }}
            onChange={(e) => onUsernameDraft(e.target.value)}
          />
          <Input
            aria-label={t('agents.grantInventory.col.tool')}
            placeholder={t('agents.grantInventory.filter.toolNamePlaceholder')}
            value={toolNameDraft}
            allowClear
            style={{ width: 220, maxWidth: '100%' }}
            onChange={(e) => onToolNameDraft(e.target.value)}
          />
          <Button type="primary" htmlType="submit">{t('agents.grantInventory.filter.search')}</Button>
          <Button onClick={onReset}>{t('agents.grantInventory.filter.reset')}</Button>
        </div>
      </form>
    </>
  );
}
