import { Button, Input, Select, Space } from 'antd';
import { ReloadOutlined, SearchOutlined } from '@ant-design/icons';

import type { EvidencePacksCopy } from './locales';
import {
  EVIDENCE_PACK_SCOPE_TYPES,
  EVIDENCE_PACK_STATUSES,
  type EvidencePackScopeType,
  type EvidencePackStatus,
} from './types';

export interface EvidencePackFilterDraft {
  scopeType?: EvidencePackScopeType;
  scopeId: string;
  status?: EvidencePackStatus;
  keyword: string;
}

interface EvidencePackFilterBarProps {
  draft: EvidencePackFilterDraft;
  loading: boolean;
  copy: EvidencePacksCopy;
  onChange: (next: EvidencePackFilterDraft) => void;
  onApply: () => void;
  onReset: () => void;
  onRefresh: () => void;
}

export default function EvidencePackFilterBar({
  draft,
  loading,
  copy,
  onChange,
  onApply,
  onReset,
  onRefresh,
}: EvidencePackFilterBarProps) {
  const patch = (partial: Partial<EvidencePackFilterDraft>) => {
    onChange({ ...draft, ...partial });
  };

  return (
    <Space
      wrap
      size="small"
      style={{ width: '100%', marginBottom: 16 }}
      data-testid="evidence-packs-filter-bar"
    >
      <Select<EvidencePackScopeType>
        allowClear
        data-testid="evidence-packs-filter-scope-type"
        style={{ width: 156 }}
        placeholder={copy.filters.scopeTypePlaceholder}
        value={draft.scopeType}
        options={EVIDENCE_PACK_SCOPE_TYPES.map((value) => ({
          value,
          label: copy.scope[value],
        }))}
        onChange={(value) => patch({ scopeType: value })}
      />

      <Select<EvidencePackStatus>
        allowClear
        data-testid="evidence-packs-filter-status"
        style={{ width: 140 }}
        placeholder={copy.filters.statusPlaceholder}
        value={draft.status}
        options={EVIDENCE_PACK_STATUSES.map((value) => ({
          value,
          label: copy.status[value],
        }))}
        onChange={(value) => patch({ status: value })}
      />

      <Input
        allowClear
        data-testid="evidence-packs-filter-scope-id"
        style={{ width: 220 }}
        placeholder={copy.filters.scopeIdPlaceholder}
        value={draft.scopeId}
        onChange={(e) => patch({ scopeId: e.target.value })}
        onPressEnter={onApply}
      />

      <Input
        allowClear
        data-testid="evidence-packs-filter-keyword"
        prefix={<SearchOutlined />}
        style={{ width: 240 }}
        placeholder={copy.filters.keywordPlaceholder}
        value={draft.keyword}
        onChange={(e) => patch({ keyword: e.target.value })}
        onPressEnter={onApply}
      />

      <Button
        type="primary"
        icon={<SearchOutlined />}
        loading={loading}
        data-testid="evidence-packs-filter-apply"
        onClick={onApply}
      >
        {copy.actions.search}
      </Button>

      <Button data-testid="evidence-packs-filter-reset" onClick={onReset}>
        {copy.actions.reset}
      </Button>

      <Button
        icon={<ReloadOutlined />}
        loading={loading}
        data-testid="evidence-packs-filter-refresh"
        onClick={onRefresh}
      >
        {copy.actions.refresh}
      </Button>
    </Space>
  );
}
