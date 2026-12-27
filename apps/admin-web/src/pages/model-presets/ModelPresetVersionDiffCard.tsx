/**
 * Side-by-side "Compare vs Current" version diff card for ModelPresetVersionsDrawer.
 *
 * Pure `computePresetVersionDiff(current, candidate)` computes field-level changes
 * across `baseModelRef`, `systemPromptPrefix`, `params` (`temperature`, `topP`,
 * `maxTokens`, `reasoningEffort`, `lockedParams`), and `accessGrants` with
 * Added / Removed / Changed badges before restoring a historical preset version.
 */
import { useMemo, useState } from 'react';
import {
  CheckCircleOutlined,
  DiffOutlined,
  RollbackOutlined,
  SwapRightOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { groupDigits } from '../../utils/number-format';
import { formatDateTime } from '../../utils/timeFormat';
import type { ModelPresetAccessGrants, ModelPresetParams } from './types';
import '../../components/markdown/ux-polish-wave57.css';

export type PresetDiffStatus = 'added' | 'removed' | 'changed' | 'unchanged';
export type PresetDiffSection = 'model' | 'prompt' | 'params' | 'accessGrants';

export interface DiffablePresetParams extends ModelPresetParams {
  topP?: number | null;
}

export interface DiffablePresetSnapshot {
  baseModelRef?: string | null;
  systemPromptPrefix?: string | null;
  params?: DiffablePresetParams | null;
  accessGrants?: ModelPresetAccessGrants | null;
}

export type AccessGrantListKey =
  | 'allowRoles'
  | 'allowProjectIds'
  | 'allowGroupIds'
  | 'allowUserIds'
  | 'denyRoles'
  | 'denyUserIds';

export interface PresetGrantDelta {
  field: keyof ModelPresetAccessGrants;
  status: PresetDiffStatus;
  added: string[];
  removed: string[];
  currentBool?: boolean;
  candidateBool?: boolean;
}

export type PresetDiffValue = string | number | boolean | string[] | null;

export interface PresetDiffFieldItem {
  key: string;
  section: PresetDiffSection;
  status: PresetDiffStatus;
  currentValue: PresetDiffValue;
  candidateValue: PresetDiffValue;
  addedItems?: string[];
  removedItems?: string[];
}

export interface PresetVersionDiffSummary {
  total: number;
  added: number;
  removed: number;
  changed: number;
  unchanged: number;
}

export interface PresetVersionDiffResult {
  fields: PresetDiffFieldItem[];
  changedFields: PresetDiffFieldItem[];
  hasChanges: boolean;
  summary: PresetVersionDiffSummary;
  grantDeltas: PresetGrantDelta[];
}

const ACCESS_GRANT_LIST_KEYS: readonly AccessGrantListKey[] = [
  'allowRoles',
  'allowProjectIds',
  'allowGroupIds',
  'allowUserIds',
  'denyRoles',
  'denyUserIds',
];

function normalizeOptionalString(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  return raw.length > 0 ? raw : null;
}

function normalizeOptionalNumber(raw: unknown): number | null {
  return typeof raw === 'number' && Number.isFinite(raw) ? raw : null;
}

function normalizeStringList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    const trimmed = String(item ?? '').trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out.sort((a, b) => a.localeCompare(b));
}

function diffScalar(
  currentVal: string | number | null,
  candidateVal: string | number | null,
): PresetDiffStatus {
  if (currentVal === candidateVal) return 'unchanged';
  if (currentVal === null && candidateVal !== null) return 'added';
  if (currentVal !== null && candidateVal === null) return 'removed';
  return 'changed';
}

function diffStringList(
  currentList: readonly string[],
  candidateList: readonly string[],
): { status: PresetDiffStatus; addedItems: string[]; removedItems: string[] } {
  const currSet = new Set(currentList);
  const candSet = new Set(candidateList);
  const addedItems = candidateList.filter((item) => !currSet.has(item));
  const removedItems = currentList.filter((item) => !candSet.has(item));

  if (addedItems.length === 0 && removedItems.length === 0) {
    return { status: 'unchanged', addedItems, removedItems };
  }
  if (currentList.length === 0 && candidateList.length > 0) {
    return { status: 'added', addedItems, removedItems };
  }
  if (currentList.length > 0 && candidateList.length === 0) {
    return { status: 'removed', addedItems, removedItems };
  }
  return { status: 'changed', addedItems, removedItems };
}

/**
 * Pure field-level diff between the live current preset (`current`) and a
 * historical snapshot being previewed/restored (`candidate`).
 */
export function computePresetVersionDiff(
  current: DiffablePresetSnapshot | null | undefined,
  candidate: DiffablePresetSnapshot | null | undefined,
): PresetVersionDiffResult {
  const curr = current ?? {};
  const cand = candidate ?? {};
  const currParams = curr.params ?? {};
  const candParams = cand.params ?? {};
  const currGrants = curr.accessGrants ?? {};
  const candGrants = cand.accessGrants ?? {};

  const fields: PresetDiffFieldItem[] = [];

  // 1. baseModelRef
  const currModel = normalizeOptionalString(curr.baseModelRef);
  const candModel = normalizeOptionalString(cand.baseModelRef);
  fields.push({
    key: 'baseModelRef',
    section: 'model',
    status: diffScalar(currModel, candModel),
    currentValue: currModel,
    candidateValue: candModel,
  });

  // 2. systemPromptPrefix
  const currPrompt = normalizeOptionalString(curr.systemPromptPrefix);
  const candPrompt = normalizeOptionalString(cand.systemPromptPrefix);
  fields.push({
    key: 'systemPromptPrefix',
    section: 'prompt',
    status: diffScalar(currPrompt, candPrompt),
    currentValue: currPrompt,
    candidateValue: candPrompt,
  });

  // 3. params (temperature, topP, maxTokens, reasoningEffort, optional lockedParams)
  const currTemp = normalizeOptionalNumber(currParams.temperature);
  const candTemp = normalizeOptionalNumber(candParams.temperature);
  fields.push({
    key: 'params.temperature',
    section: 'params',
    status: diffScalar(currTemp, candTemp),
    currentValue: currTemp,
    candidateValue: candTemp,
  });

  const currTopP = normalizeOptionalNumber(currParams.topP);
  const candTopP = normalizeOptionalNumber(candParams.topP);
  fields.push({
    key: 'params.topP',
    section: 'params',
    status: diffScalar(currTopP, candTopP),
    currentValue: currTopP,
    candidateValue: candTopP,
  });

  const currMaxTokens = normalizeOptionalNumber(currParams.maxTokens);
  const candMaxTokens = normalizeOptionalNumber(candParams.maxTokens);
  fields.push({
    key: 'params.maxTokens',
    section: 'params',
    status: diffScalar(currMaxTokens, candMaxTokens),
    currentValue: currMaxTokens,
    candidateValue: candMaxTokens,
  });

  const currEffort = normalizeOptionalString(currParams.reasoningEffort);
  const candEffort = normalizeOptionalString(candParams.reasoningEffort);
  fields.push({
    key: 'params.reasoningEffort',
    section: 'params',
    status: diffScalar(currEffort, candEffort),
    currentValue: currEffort,
    candidateValue: candEffort,
  });

  const currLocked = normalizeStringList(currParams.lockedParams);
  const candLocked = normalizeStringList(candParams.lockedParams);
  if (currLocked.length > 0 || candLocked.length > 0) {
    const lockedDiff = diffStringList(currLocked, candLocked);
    fields.push({
      key: 'params.lockedParams',
      section: 'params',
      status: lockedDiff.status,
      currentValue: currLocked,
      candidateValue: candLocked,
      addedItems: lockedDiff.addedItems,
      removedItems: lockedDiff.removedItems,
    });
  }

  // 4. accessGrants (publicToOrg + RBAC allow/deny lists)
  const grantDeltas: PresetGrantDelta[] = [];
  const currPublic = Boolean(currGrants.publicToOrg);
  const candPublic = Boolean(candGrants.publicToOrg);
  const publicStatus: PresetDiffStatus =
    currPublic === candPublic
      ? 'unchanged'
      : candPublic
        ? 'added'
        : 'removed';
  if (currPublic || candPublic || publicStatus !== 'unchanged') {
    grantDeltas.push({
      field: 'publicToOrg',
      status: publicStatus,
      added: candPublic && !currPublic ? ['publicToOrg'] : [],
      removed: currPublic && !candPublic ? ['publicToOrg'] : [],
      currentBool: currPublic,
      candidateBool: candPublic,
    });
    fields.push({
      key: 'accessGrants.publicToOrg',
      section: 'accessGrants',
      status: publicStatus,
      currentValue: currPublic,
      candidateValue: candPublic,
    });
  }

  let hasAnyGrantField = currPublic || candPublic;
  for (const grantKey of ACCESS_GRANT_LIST_KEYS) {
    const currList = normalizeStringList(currGrants[grantKey]);
    const candList = normalizeStringList(candGrants[grantKey]);
    if (currList.length === 0 && candList.length === 0) continue;
    hasAnyGrantField = true;
    const listDiff = diffStringList(currList, candList);
    grantDeltas.push({
      field: grantKey,
      status: listDiff.status,
      added: listDiff.addedItems,
      removed: listDiff.removedItems,
    });
    fields.push({
      key: `accessGrants.${grantKey}`,
      section: 'accessGrants',
      status: listDiff.status,
      currentValue: currList,
      candidateValue: candList,
      addedItems: listDiff.addedItems,
      removedItems: listDiff.removedItems,
    });
  }

  if (!hasAnyGrantField) {
    fields.push({
      key: 'accessGrants',
      section: 'accessGrants',
      status: 'unchanged',
      currentValue: null,
      candidateValue: null,
    });
  }

  let added = 0;
  let removed = 0;
  let changed = 0;
  let unchanged = 0;
  const changedFields: PresetDiffFieldItem[] = [];

  for (const field of fields) {
    if (field.status === 'added') {
      added += 1;
      changedFields.push(field);
    } else if (field.status === 'removed') {
      removed += 1;
      changedFields.push(field);
    } else if (field.status === 'changed') {
      changed += 1;
      changedFields.push(field);
    } else {
      unchanged += 1;
    }
  }

  return {
    fields,
    changedFields,
    hasChanges: changedFields.length > 0,
    summary: {
      total: fields.length,
      added,
      removed,
      changed,
      unchanged,
    },
    grantDeltas,
  };
}

interface DiffCardCopy {
  title: string;
  currentCol: (v?: number) => string;
  candidateCol: (v?: number) => string;
  fieldCol: string;
  filterChanges: string;
  filterAll: string;
  statusLabels: Record<PresetDiffStatus, string>;
  summaryAdded: (n: number) => string;
  summaryChanged: (n: number) => string;
  summaryRemoved: (n: number) => string;
  identicalNotice: string;
  unsetLabel: string;
  adminOnlyLabel: string;
  boolEnabled: string;
  boolDisabled: string;
  restoreCta: (v?: number) => string;
  snapshotTime: (ts: string) => string;
  fieldLabels: Record<string, string>;
}

const EN_COPY: DiffCardCopy = {
  title: 'Compare vs Current',
  currentCol: (v) => (v !== undefined ? `Current (v${v})` : 'Current'),
  candidateCol: (v) => (v !== undefined ? `Target (v${v})` : 'Target Version'),
  fieldCol: 'Field',
  filterChanges: 'Changes only',
  filterAll: 'All fields',
  statusLabels: {
    added: 'Added',
    removed: 'Removed',
    changed: 'Changed',
    unchanged: 'Unchanged',
  },
  summaryAdded: (n) => `+${n} Added`,
  summaryChanged: (n) => `~${n} Changed`,
  summaryRemoved: (n) => `-${n} Removed`,
  identicalNotice: 'Identical to the current live preset — no field differences.',
  unsetLabel: 'Not set',
  adminOnlyLabel: 'Admin only (no grants)',
  boolEnabled: 'Enabled',
  boolDisabled: 'Disabled',
  restoreCta: (v) => (v !== undefined ? `Restore v${v}` : 'Restore version'),
  snapshotTime: (ts) => `Snapshot ${ts}`,
  fieldLabels: {
    baseModelRef: 'Base Model',
    systemPromptPrefix: 'System Prompt Prefix',
    'params.temperature': 'Temperature',
    'params.topP': 'Top P',
    'params.maxTokens': 'Max Tokens',
    'params.reasoningEffort': 'Reasoning Effort',
    'params.lockedParams': 'Locked Params',
    accessGrants: 'Access Grants',
    'accessGrants.publicToOrg': 'Org-wide Public Access',
    'accessGrants.allowRoles': 'Allowed Roles',
    'accessGrants.allowProjectIds': 'Allowed Projects',
    'accessGrants.allowGroupIds': 'Allowed SCIM Groups',
    'accessGrants.allowUserIds': 'Allowed Users',
    'accessGrants.denyRoles': 'Denied Roles',
    'accessGrants.denyUserIds': 'Denied Users',
  },
};

const ZH_COPY: DiffCardCopy = {
  title: '与当前版本对比',
  currentCol: (v) => (v !== undefined ? `当前生效 (v${v})` : '当前生效'),
  candidateCol: (v) => (v !== undefined ? `待恢复版本 (v${v})` : '待恢复版本'),
  fieldCol: '字段',
  filterChanges: '仅看变更',
  filterAll: '全部字段',
  statusLabels: {
    added: '新增',
    removed: '移除',
    changed: '变更',
    unchanged: '未变',
  },
  summaryAdded: (n) => `+${n} 新增`,
  summaryChanged: (n) => `~${n} 变更`,
  summaryRemoved: (n) => `-${n} 移除`,
  identicalNotice: '与当前生效版本完全一致，无字段差异。',
  unsetLabel: '未配置',
  adminOnlyLabel: '仅管理员（无授权规则）',
  boolEnabled: '已开启',
  boolDisabled: '未开启',
  restoreCta: (v) => (v !== undefined ? `恢复至 v${v}` : '恢复该版本'),
  snapshotTime: (ts) => `快照时间 ${ts}`,
  fieldLabels: {
    baseModelRef: '基础模型',
    systemPromptPrefix: '系统提示词前缀',
    'params.temperature': 'Temperature',
    'params.topP': 'Top P',
    'params.maxTokens': 'Max Tokens',
    'params.reasoningEffort': '推理强度',
    'params.lockedParams': '锁定参数',
    accessGrants: 'RBAC 访问授权',
    'accessGrants.publicToOrg': '全组织公开访问',
    'accessGrants.allowRoles': '允许角色',
    'accessGrants.allowProjectIds': '允许项目',
    'accessGrants.allowGroupIds': '允许 SCIM 组',
    'accessGrants.allowUserIds': '允许用户',
    'accessGrants.denyRoles': '拒绝角色',
    'accessGrants.denyUserIds': '拒绝用户',
  },
};

function renderPromptComparison(
  text: string | null,
  otherText: string | null,
  side: 'current' | 'candidate',
  unsetLabel: string,
) {
  if (text === null) {
    return <span className="acf-w57-diff-cell--empty">{unsetLabel}</span>;
  }
  const otherLines = new Set((otherText ?? '').split('\n'));
  const lines = text.split('\n');
  return (
    <>
      {lines.map((line, idx) => {
        const isUnique = otherText !== null && !otherLines.has(line);
        const lineCls = isUnique
          ? side === 'current'
            ? 'acf-w57-diff-prompt-line acf-w57-diff-prompt-line--removed'
            : 'acf-w57-diff-prompt-line acf-w57-diff-prompt-line--added'
          : 'acf-w57-diff-prompt-line';
        return (
          <span key={idx} className={lineCls}>
            {line || ' '}
          </span>
        );
      })}
    </>
  );
}

function renderFieldCellContent(
  field: PresetDiffFieldItem,
  side: 'current' | 'candidate',
  copy: DiffCardCopy,
) {
  const value = side === 'current' ? field.currentValue : field.candidateValue;

  if (field.key === 'accessGrants' && value === null) {
    return <span className="acf-w57-diff-cell--empty">{copy.adminOnlyLabel}</span>;
  }

  if (field.key === 'systemPromptPrefix') {
    return renderPromptComparison(
      typeof value === 'string' ? value : null,
      typeof (side === 'current' ? field.candidateValue : field.currentValue) === 'string'
        ? ((side === 'current' ? field.candidateValue : field.currentValue) as string)
        : null,
      side,
      copy.unsetLabel,
    );
  }

  if (Array.isArray(value)) {
    if (value.length === 0) {
      return <span className="acf-w57-diff-cell--empty">{copy.unsetLabel}</span>;
    }
    const addedSet = new Set(field.addedItems ?? []);
    const removedSet = new Set(field.removedItems ?? []);
    return (
      <div className="acf-w57-diff-chip-list">
        {value.map((item) => {
          const isRemovedOnCurrent = side === 'current' && removedSet.has(item);
          const isAddedOnCandidate = side === 'candidate' && addedSet.has(item);
          const chipCls = isRemovedOnCurrent
            ? 'acf-w57-diff-chip acf-w57-diff-chip--removed'
            : isAddedOnCandidate
              ? 'acf-w57-diff-chip acf-w57-diff-chip--added'
              : 'acf-w57-diff-chip';
          const prefix = isRemovedOnCurrent ? '- ' : isAddedOnCandidate ? '+ ' : '';
          return (
            <span key={item} className={chipCls}>
              {prefix}
              {item}
            </span>
          );
        })}
      </div>
    );
  }

  if (typeof value === 'boolean') {
    return <span>{value ? copy.boolEnabled : copy.boolDisabled}</span>;
  }

  if (typeof value === 'number') {
    return (
      <span>
        {field.key === 'params.maxTokens' ? groupDigits(value) : String(value)}
      </span>
    );
  }

  if (value === null || value === '') {
    return <span className="acf-w57-diff-cell--empty">{copy.unsetLabel}</span>;
  }

  return <span>{value}</span>;
}

export interface ModelPresetVersionDiffCardProps {
  /** Currently active live preset snapshot */
  current: DiffablePresetSnapshot;
  /** Historical version snapshot being inspected or restored */
  candidate: DiffablePresetSnapshot;
  currentVersion?: number;
  candidateVersion?: number;
  /** Optional ISO timestamp of candidate snapshot (formatted via utils/timeFormat) */
  candidateCreatedAt?: string | null;
  defaultFilter?: 'changes' | 'all';
  onRestore?: () => void;
  restoring?: boolean;
  locale?: 'zh' | 'en';
  className?: string;
}

export default function ModelPresetVersionDiffCard({
  current,
  candidate,
  currentVersion,
  candidateVersion,
  candidateCreatedAt,
  defaultFilter = 'changes',
  onRestore,
  restoring = false,
  locale,
  className,
}: ModelPresetVersionDiffCardProps) {
  const { i18n } = useTranslation();
  const isEn = locale ? locale === 'en' : i18n.language.toLowerCase().startsWith('en');
  const copy = isEn ? EN_COPY : ZH_COPY;

  const [filter, setFilter] = useState<'changes' | 'all'>(defaultFilter);

  const diff = useMemo(
    () => computePresetVersionDiff(current, candidate),
    [current, candidate],
  );

  const visibleFields =
    filter === 'changes' && diff.hasChanges ? diff.changedFields : diff.fields;
  const formattedCreatedAt = candidateCreatedAt
    ? formatDateTime(candidateCreatedAt)
    : null;

  return (
    <section
      className={`acf-w57-diff-card${className ? ` ${className}` : ''}`}
      data-testid="preset-version-diff-card"
      data-has-changes={diff.hasChanges ? 'true' : 'false'}
      aria-label={copy.title}
    >
      <div className="acf-w57-diff-header">
        <div className="acf-w57-diff-title-row">
          <DiffOutlined
            style={{ color: 'var(--acf-color-primary)' }}
            aria-hidden="true"
          />
          <h4 className="acf-w57-diff-title">{copy.title}</h4>
          {(currentVersion !== undefined || candidateVersion !== undefined) && (
            <span className="acf-w57-version-arrow" data-testid="preset-diff-versions">
              <span>{currentVersion !== undefined ? `v${currentVersion}` : '—'}</span>
              <SwapRightOutlined aria-hidden="true" />
              <span>{candidateVersion !== undefined ? `v${candidateVersion}` : '—'}</span>
            </span>
          )}
          {formattedCreatedAt && formattedCreatedAt !== '—' && (
            <span className="acf-w57-heatmap-subtitle">
              {copy.snapshotTime(formattedCreatedAt)}
            </span>
          )}
        </div>

        <div className="acf-w57-chart-actions">
          <div className="acf-w57-segmented" role="group">
            <button
              type="button"
              className="acf-w57-segmented-btn"
              aria-pressed={filter === 'changes'}
              data-testid="preset-diff-filter-changes"
              onClick={() => setFilter('changes')}
            >
              {copy.filterChanges}
            </button>
            <button
              type="button"
              className="acf-w57-segmented-btn"
              aria-pressed={filter === 'all'}
              data-testid="preset-diff-filter-all"
              onClick={() => setFilter('all')}
            >
              {copy.filterAll}
            </button>
          </div>

          {onRestore && diff.hasChanges && (
            <button
              type="button"
              className="acf-w57-action-btn"
              data-active="true"
              data-testid="preset-diff-restore-btn"
              disabled={restoring}
              onClick={onRestore}
            >
              <RollbackOutlined aria-hidden="true" />
              <span>{copy.restoreCta(candidateVersion)}</span>
            </button>
          )}
        </div>
      </div>

      {/* Summary counts bar */}
      <div className="acf-w57-diff-summary-bar" data-testid="preset-diff-summary">
        <div className="acf-w57-diff-badges">
          {diff.summary.added > 0 && (
            <span
              className="acf-w57-diff-badge"
              data-status="added"
              data-testid="preset-diff-count-added"
            >
              {copy.summaryAdded(diff.summary.added)}
            </span>
          )}
          {diff.summary.changed > 0 && (
            <span
              className="acf-w57-diff-badge"
              data-status="changed"
              data-testid="preset-diff-count-changed"
            >
              {copy.summaryChanged(diff.summary.changed)}
            </span>
          )}
          {diff.summary.removed > 0 && (
            <span
              className="acf-w57-diff-badge"
              data-status="removed"
              data-testid="preset-diff-count-removed"
            >
              {copy.summaryRemoved(diff.summary.removed)}
            </span>
          )}
          {!diff.hasChanges && (
            <span className="acf-w57-diff-badge" data-status="unchanged">
              {copy.statusLabels.unchanged}
            </span>
          )}
        </div>
      </div>

      {!diff.hasChanges && filter === 'changes' ? (
        <div className="acf-w57-diff-identical" data-testid="preset-diff-identical">
          <CheckCircleOutlined style={{ marginInlineEnd: 6 }} aria-hidden="true" />
          {copy.identicalNotice}
        </div>
      ) : (
        <>
          <div className="acf-w57-diff-col-head" aria-hidden="true">
            <span>{copy.fieldCol}</span>
            <span>{copy.currentCol(currentVersion)}</span>
            <span>{copy.candidateCol(candidateVersion)}</span>
          </div>

          <div className="acf-w57-diff-rows">
            {visibleFields.map((field) => {
              const isMono =
                field.key === 'baseModelRef' ||
                field.key === 'systemPromptPrefix' ||
                field.section === 'params';
              const currentTone =
                field.status === 'removed' || field.status === 'changed'
                  ? ' acf-w57-diff-cell--current-changed'
                  : '';
              const candidateTone =
                field.status === 'added'
                  ? ' acf-w57-diff-cell--candidate-added'
                  : field.status === 'changed'
                    ? ' acf-w57-diff-cell--candidate-changed'
                    : '';

              return (
                <div
                  key={field.key}
                  className="acf-w57-diff-row"
                  data-testid={`preset-diff-row-${field.key}`}
                  data-diff-status={field.status}
                >
                  <div className="acf-w57-diff-field-meta">
                    <span className="acf-w57-diff-field-name">
                      {copy.fieldLabels[field.key] ?? field.key}
                    </span>
                    <span
                      className="acf-w57-diff-badge"
                      data-status={field.status}
                      data-testid={`preset-diff-badge-${field.key}`}
                    >
                      {copy.statusLabels[field.status]}
                    </span>
                  </div>

                  <div
                    className={`acf-w57-diff-cell${isMono ? ' acf-w57-diff-cell--mono' : ''}${currentTone}`}
                    data-testid={`preset-diff-current-${field.key}`}
                  >
                    {renderFieldCellContent(field, 'current', copy)}
                  </div>

                  <div
                    className={`acf-w57-diff-cell${isMono ? ' acf-w57-diff-cell--mono' : ''}${candidateTone}`}
                    data-testid={`preset-diff-candidate-${field.key}`}
                  >
                    {renderFieldCellContent(field, 'candidate', copy)}
                  </div>
                </div>
              );
            })}
          </div>
        </>
      )}
    </section>
  );
}
