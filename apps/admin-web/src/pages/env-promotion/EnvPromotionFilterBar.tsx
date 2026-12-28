import { Button, Input, Select, Space } from 'antd';
import { ArrowRightOutlined, ReloadOutlined, SearchOutlined } from '@ant-design/icons';

import type { EnvPromotionCopy } from './locales';
import {
  PROMOTION_BUNDLE_STATUSES,
  PROMOTION_ENVIRONMENTS,
  type EnvPromotionFilterDraft,
  type PromotionBundleStatus,
  type PromotionEnvironment,
} from './types';

interface EnvPromotionFilterBarProps {
  draft: EnvPromotionFilterDraft;
  loading: boolean;
  copy: EnvPromotionCopy;
  onChange: (next: EnvPromotionFilterDraft) => void;
  onQuickRoute: (
    sourceEnv?: PromotionEnvironment,
    targetEnv?: PromotionEnvironment,
  ) => void;
  onApply: () => void;
  onReset: () => void;
  onRefresh: () => void;
}

const ROUTE_SHORTCUTS: ReadonlyArray<{
  key: string;
  sourceEnv?: PromotionEnvironment;
  targetEnv?: PromotionEnvironment;
}> = [
  { key: 'all' },
  { key: 'dev-staging', sourceEnv: 'dev', targetEnv: 'staging' },
  { key: 'staging-prod', sourceEnv: 'staging', targetEnv: 'prod' },
  { key: 'dev-prod', sourceEnv: 'dev', targetEnv: 'prod' },
];

export default function EnvPromotionFilterBar({
  draft,
  loading,
  copy,
  onChange,
  onQuickRoute,
  onApply,
  onReset,
  onRefresh,
}: EnvPromotionFilterBarProps) {
  const patch = (partial: Partial<EnvPromotionFilterDraft>) => {
    onChange({ ...draft, ...partial });
  };

  return (
    <div data-testid="env-promotion-filter-bar">
      {/* Quick dev -> staging -> prod pipeline pills */}
      <div className="acf-promo-pipeline-strip">
        <div className="acf-promo-route-shortcuts" role="group" aria-label={copy.table.routeCol}>
          {ROUTE_SHORTCUTS.map((route) => {
            const active =
              draft.sourceEnv === route.sourceEnv && draft.targetEnv === route.targetEnv;
            return (
              <button
                key={route.key}
                type="button"
                data-testid={`env-promotion-route-${route.key}`}
                className={`acf-promo-route-chip${active ? ' acf-promo-route-chip--active' : ''}`}
                onClick={() => onQuickRoute(route.sourceEnv, route.targetEnv)}
              >
                {route.sourceEnv && route.targetEnv ? (
                  <>
                    <span>{copy.env[route.sourceEnv]}</span>
                    <ArrowRightOutlined aria-hidden="true" />
                    <span>{copy.env[route.targetEnv]}</span>
                  </>
                ) : (
                  <span>{copy.filters.allRoutes}</span>
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* Detailed selectors + keyword */}
      <Space wrap size="small" style={{ width: '100%', marginBottom: 16 }}>
        <Select<PromotionEnvironment>
          allowClear
          data-testid="env-promotion-filter-source"
          style={{ width: 152 }}
          placeholder={copy.filters.sourceEnvPlaceholder}
          value={draft.sourceEnv}
          options={PROMOTION_ENVIRONMENTS.map((env) => ({
            value: env,
            label: copy.env[env],
          }))}
          onChange={(value) => patch({ sourceEnv: value })}
        />

        <Select<PromotionEnvironment>
          allowClear
          data-testid="env-promotion-filter-target"
          style={{ width: 152 }}
          placeholder={copy.filters.targetEnvPlaceholder}
          value={draft.targetEnv}
          options={PROMOTION_ENVIRONMENTS.map((env) => ({
            value: env,
            label: copy.env[env],
          }))}
          onChange={(value) => patch({ targetEnv: value })}
        />

        <Select<PromotionBundleStatus>
          allowClear
          data-testid="env-promotion-filter-status"
          style={{ width: 160 }}
          placeholder={copy.filters.statusPlaceholder}
          value={draft.status}
          options={PROMOTION_BUNDLE_STATUSES.map((status) => ({
            value: status,
            label: copy.status[status],
          }))}
          onChange={(value) => patch({ status: value })}
        />

        <Input
          allowClear
          data-testid="env-promotion-filter-keyword"
          prefix={<SearchOutlined />}
          style={{ width: 260 }}
          placeholder={copy.filters.keywordPlaceholder}
          value={draft.keyword}
          onChange={(e) => patch({ keyword: e.target.value })}
          onPressEnter={onApply}
        />

        <Button
          type="primary"
          icon={<SearchOutlined />}
          loading={loading}
          data-testid="env-promotion-filter-apply"
          onClick={onApply}
        >
          {copy.actions.search}
        </Button>

        <Button data-testid="env-promotion-filter-reset" onClick={onReset}>
          {copy.actions.reset}
        </Button>

        <Button
          icon={<ReloadOutlined />}
          loading={loading}
          data-testid="env-promotion-filter-refresh"
          onClick={onRefresh}
        >
          {copy.actions.refresh}
        </Button>
      </Space>
    </div>
  );
}
