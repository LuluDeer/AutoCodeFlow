import dayjs from 'dayjs';
import { Button, DatePicker, Input, Select } from 'antd';
import { ReloadOutlined, SearchOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';

import type { CostEventScope } from '../../api/employee-cost-events';
import {
  COST_EVENT_SCOPES,
  type CostFilterDraft,
} from './costReportFormat';
import './cost-report-page.css';

/**
 * 筛选面板子组件：scope / scopeId / workItemId / 时间范围 + 查询/重置/刷新。
 *
 * 所有输入都是**受控草稿态**：页面在「查询」时才把它们并进实际请求参数，
 * 避免每敲一个字符就打一次后端（报表页的过滤条件是精确 ID，逐字触发毫无意义）。
 * 单独的「刷新」按钮重放当前**已生效**的参数，与草稿态解耦。
 *
 * 版式：字段走 `.cost-filter-fields` 栅格（桌面一行四列 → 平板两列 → 手机单列），
 * 操作组独立成行 `.cost-filter-actions`，避免日期控件把查询钮挤成半宽。
 */
export interface CostFilterBarProps {
  draft: CostFilterDraft;
  onChange: (next: CostFilterDraft) => void;
  onApply: () => void;
  onReset: () => void;
  onRefresh: () => void;
  loading: boolean;
}

export default function CostFilterBar({
  draft,
  onChange,
  onApply,
  onReset,
  onRefresh,
  loading,
}: CostFilterBarProps) {
  const { t } = useTranslation();
  const patch = (next: Partial<CostFilterDraft>) => onChange({ ...draft, ...next });
  // antd v6 的 DatePicker 只接受 Dayjs 值：把「字符串草稿」直接塞进 value 会让
  // 面板在点开日历/选日时对它调 `.year()` ⇒ TypeError，整页被错误边界接住
  // （2026-12-15 L4 实测：r16-13 截图即「页面出错了」）。这里在渲染边界做一次
  // 转换，草稿态仍是 `YYYY-MM-DD` 字符串（下发给后端的口径不变）。
  const fromValue = draft.from ? dayjs(draft.from) : null;
  const toValue = draft.to ? dayjs(draft.to) : null;
  return (
    <div className="cost-filter-bar" data-testid="cost-filters">
      <div className="cost-filter-fields">
        <Select<CostEventScope>
          allowClear
          aria-label={t('costReport.field.scope')}
          data-testid="cost-filter-scope"
          placeholder={t('costReport.filter.scopePlaceholder')}
          value={draft.scope}
          options={COST_EVENT_SCOPES.map((value) => ({
            value,
            label: t(`costReport.scope.${value}`),
          }))}
          onChange={(value) => patch({ scope: value })}
        />
        <Input
          allowClear
          aria-label={t('costReport.field.scopeId')}
          data-testid="cost-filter-scopeId"
          placeholder={t('costReport.filter.scopeIdPlaceholder')}
          value={draft.scopeId}
          onChange={(event) => patch({ scopeId: event.target.value })}
        />
        <Input
          allowClear
          aria-label={t('costReport.field.workItemId')}
          data-testid="cost-filter-workItemId"
          placeholder={t('costReport.filter.workItemIdPlaceholder')}
          value={draft.workItemId}
          onChange={(event) => patch({ workItemId: event.target.value })}
        />
        <div className="cost-filter-range">
          <DatePicker
            aria-label={t('costReport.field.from')}
            data-testid="cost-filter-from"
            placeholder={t('costReport.field.from')}
            value={fromValue}
            onChange={(date) => patch({ from: date ? date.format('YYYY-MM-DD') : '' })}
          />
          <DatePicker
            aria-label={t('costReport.field.to')}
            data-testid="cost-filter-to"
            placeholder={t('costReport.field.to')}
            value={toValue}
            onChange={(date) => patch({ to: date ? date.format('YYYY-MM-DD') : '' })}
          />
        </div>
      </div>
      <div className="cost-filter-actions">
        <Button
          type="primary"
          icon={<SearchOutlined />}
          data-testid="cost-filter-apply"
          loading={loading}
          onClick={onApply}
        >
          {t('costReport.filter.apply')}
        </Button>
        <Button data-testid="cost-filter-reset" onClick={onReset}>
          {t('costReport.filter.reset')}
        </Button>
        <Button icon={<ReloadOutlined />} data-testid="cost-filter-refresh" onClick={onRefresh}>
          {t('costReport.filter.refresh')}
        </Button>
      </div>
    </div>
  );
}
