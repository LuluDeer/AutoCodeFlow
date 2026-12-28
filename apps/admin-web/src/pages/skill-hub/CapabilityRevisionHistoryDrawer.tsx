// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1312 > 900、CapabilityRevisionHistoryDrawer@L759 函数体 628 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * UI-14：能力 / 技能包安装版本历史、配置 Diff 对比与一键回滚抽屉（对接 W44-11）。
 *
 * 功能：
 * - 以清晰时间线展示每次安装 / 升级 / 配置更新 / 回滚修订（#N、版本、彩色动作标签、备注、操作人、时间）；
 * - 支持勾选任意两个修订号一键查看结构化配置 Diff（新增绿 / 修改黄 / 删除红，服务端脱敏的 `[REDACTED]` 敏感项附锁形图标）；
 * - 对非当前生效的历史修订提供「回滚至此版本」弹窗（可填回滚原因），成功后刷新时间线并触发 `onRolledBack` 通知父列表刷新；
 * - 内置中英双语自适应（跟随 `react-i18next` 当前语言切换），适配明/暗主题 token。
 */
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  Alert,
  Button,
  Checkbox,
  Drawer,
  Empty,
  Input,
  Modal,
  Skeleton,
  Space,
  Spin,
  Tag,
  Timeline,
  Tooltip,
  Typography,
  theme,
} from 'antd';
import type { TimelineProps } from 'antd';
import {
  ArrowUpOutlined,
  ClockCircleOutlined,
  CloseOutlined,
  CodeOutlined,
  DiffOutlined,
  DownOutlined,
  HistoryOutlined,
  LockOutlined,
  PlusCircleOutlined,
  ReloadOutlined,
  RollbackOutlined,
  SettingOutlined,
  SwapOutlined,
  UpOutlined,
  UserOutlined,
} from '@ant-design/icons';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import {
  REDACTED_VALUE,
  capabilityRevisionKeys,
  capabilityRevisionsApi,
  type CapabilityInstallationRevision,
  type CapabilityInstallationRevisionDiff,
  type CapabilityInstallationRollbackResult,
  type CapabilityRevisionAction,
  type RevisionConfigAddedEntry,
  type RevisionConfigModifiedEntry,
  type RevisionConfigRemovedEntry,
} from '../../api/capabilityRevisions';
import { formatDateTime } from '../../utils/timeFormat';
import { message } from '../../utils/toast';
import { showApiError } from '../../utils/error';

const { Text, Paragraph } = Typography;
const { TextArea } = Input;

type TimelineItem = NonNullable<TimelineProps['items']>[number];

export interface CapabilityRevisionInstallationRef {
  id: string;
  capabilityKey?: string;
  capabilityLabel?: string;
  version?: string;
}

export interface CapabilityRevisionHistoryDrawerProps {
  /** 安装行 UUID；传空值且未传 `installation` 时关闭抽屉。 */
  installationId?: string | null;
  /** 便捷透传安装行对象（如 `InstallationItem`），自动提取 id / label / key / version。 */
  installation?: CapabilityRevisionInstallationRef | null;
  /** 能力展示名（优先于 `installation.capabilityLabel`）。 */
  capabilityLabel?: string;
  /** 能力唯一键（优先于 `installation.capabilityKey`）。 */
  capabilityKey?: string;
  /** 显式开关；缺省按是否存在有效 installationId 自动决定。 */
  open?: boolean;
  /** 关闭抽屉回调。 */
  onClose: () => void;
  /** 回滚成功后回调，通知父级安装列表刷新。 */
  onRolledBack?: (result: CapabilityInstallationRollbackResult) => void;
}

interface CopyBundle {
  drawerTitle: string;
  refresh: string;
  currentVersion: string;
  currentBadge: string;
  totalRevisions: (count: number) => string;
  loadError: string;
  retry: string;
  emptyTitle: string;
  emptyDesc: string;
  compareHintNone: string;
  compareHintOne: (revNo: number) => string;
  compareReady: (from: number, to: number) => string;
  compareBtn: string;
  compareLatestBtn: string;
  clearSelection: string;
  swapDirection: string;
  maxTwoHint: string;
  fromBadge: string;
  toBadge: string;
  actions: Record<CapabilityRevisionAction, string>;
  actorSystem: string;
  actorPrefix: string;
  snapshotShow: (count: number) => string;
  snapshotHide: string;
  snapshotEmpty: string;
  rollbackBtn: string;
  diffPanelTitle: (from: number, to: number) => string;
  diffLoadError: string;
  diffNoChanges: string;
  diffVersionChanged: string;
  diffVersionUnchanged: string;
  diffAdded: string;
  diffModified: string;
  diffRemoved: string;
  diffBefore: string;
  diffAfter: string;
  diffAddedCount: (n: number) => string;
  diffModifiedCount: (n: number) => string;
  diffRemovedCount: (n: number) => string;
  sensitiveTag: string;
  sensitiveTooltip: string;
  sensitiveModifiedNote: string;
  closeDiff: string;
  rollbackModalTitle: (revNo: number) => string;
  rollbackAlertTitle: string;
  rollbackAlertDesc: (currentVer: string, targetVer: string, targetRev: number) => string;
  rollbackReasonLabel: string;
  rollbackReasonPlaceholder: string;
  rollbackConfirm: string;
  rollbackCancel: string;
  rollbackSuccess: (version: string, revNo: number) => string;
  rollbackFailed: string;
}

const COPY: Record<'zh' | 'en', CopyBundle> = {
  zh: {
    drawerTitle: '版本历史与回滚',
    refresh: '刷新',
    currentVersion: '当前版本',
    currentBadge: '当前生效',
    totalRevisions: (count) => `共 ${count} 条修订`,
    loadError: '加载版本历史失败',
    retry: '重试',
    emptyTitle: '暂无版本修订记录',
    emptyDesc: '安装、升级、更新配置或回滚时，系统会自动记录不可变修订快照。',
    compareHintNone: '勾选任意两条修订记录，一键对比版本与配置差异',
    compareHintOne: (revNo) => `已勾选 #${revNo}，请再勾选一条修订记录进行对比`,
    compareReady: (from, to) => `已选对比：#${from} → #${to}`,
    compareBtn: '查看配置 Diff',
    compareLatestBtn: '对比最近两次',
    clearSelection: '清除选择',
    swapDirection: '互换对比方向',
    maxTwoHint: '最多同时勾选两条修订记录',
    fromBadge: '对比起点',
    toBadge: '对比终点',
    actions: {
      install: '安装',
      upgrade: '升级',
      config_update: '配置更新',
      rollback: '回滚',
    },
    actorSystem: '系统',
    actorPrefix: '操作人',
    snapshotShow: (count) => `配置快照 (${count})`,
    snapshotHide: '收起快照',
    snapshotEmpty: '空配置快照',
    rollbackBtn: '回滚至此版本',
    diffPanelTitle: (from, to) => `结构化配置 Diff：#${from} → #${to}`,
    diffLoadError: '加载配置 Diff 失败',
    diffNoChanges: '两个修订的版本号与配置快照完全一致，无变更项。',
    diffVersionChanged: '版本变更',
    diffVersionUnchanged: '版本一致',
    diffAdded: '新增',
    diffModified: '修改',
    diffRemoved: '删除',
    diffBefore: '变更前',
    diffAfter: '变更后',
    diffAddedCount: (n) => `+${n} 新增`,
    diffModifiedCount: (n) => `~${n} 修改`,
    diffRemovedCount: (n) => `-${n} 删除`,
    sensitiveTag: '敏感已脱敏',
    sensitiveTooltip:
      '该字段命中敏感凭据脱敏规则：后端已按原始值完成精准比对，展示时统一脱敏为 [REDACTED]',
    sensitiveModifiedNote: '敏感凭据值已发生变更（变更前后均已脱敏隐藏）',
    closeDiff: '关闭对比',
    rollbackModalTitle: (revNo) => `确认回滚至修订 #${revNo}`,
    rollbackAlertTitle: '将恢复目标修订的版本号与配置快照',
    rollbackAlertDesc: (currentVer, targetVer, targetRev) =>
      `当前版本 ${currentVer} 将回滚至修订 #${targetRev}（${targetVer}），同时追加一条新的回滚修订记录与审计日志，不会删除任何历史记录。`,
    rollbackReasonLabel: '回滚原因（可选）',
    rollbackReasonPlaceholder: '例如：v2.0.0 超时参数异常，回退至稳定版本',
    rollbackConfirm: '确认回滚',
    rollbackCancel: '取消',
    rollbackSuccess: (version, revNo) => `已回滚至 ${version}（生成修订 #${revNo}）`,
    rollbackFailed: '回滚失败，请稍后重试',
  },
  en: {
    drawerTitle: 'Version History & Rollback',
    refresh: 'Refresh',
    currentVersion: 'Current Version',
    currentBadge: 'Active',
    totalRevisions: (count) => `${count} ${count === 1 ? 'revision' : 'revisions'}`,
    loadError: 'Failed to load revision history',
    retry: 'Retry',
    emptyTitle: 'No revision history yet',
    emptyDesc:
      'Immutable revision snapshots are recorded automatically on install, upgrade, config update, or rollback.',
    compareHintNone: 'Select any two revisions to compare version and config diff',
    compareHintOne: (revNo) => `Selected #${revNo}. Pick one more revision to compare`,
    compareReady: (from, to) => `Selected: #${from} → #${to}`,
    compareBtn: 'View Config Diff',
    compareLatestBtn: 'Compare Latest 2',
    clearSelection: 'Clear',
    swapDirection: 'Swap direction',
    maxTwoHint: 'Select at most two revisions to compare',
    fromBadge: 'From',
    toBadge: 'To',
    actions: {
      install: 'Install',
      upgrade: 'Upgrade',
      config_update: 'Config Update',
      rollback: 'Rollback',
    },
    actorSystem: 'System',
    actorPrefix: 'Actor',
    snapshotShow: (count) => `Config Snapshot (${count})`,
    snapshotHide: 'Hide Snapshot',
    snapshotEmpty: 'Empty config snapshot',
    rollbackBtn: 'Rollback here',
    diffPanelTitle: (from, to) => `Configuration Diff: #${from} → #${to}`,
    diffLoadError: 'Failed to load configuration diff',
    diffNoChanges: 'No version or configuration differences between these two revisions.',
    diffVersionChanged: 'Version Changed',
    diffVersionUnchanged: 'Version Unchanged',
    diffAdded: 'Added',
    diffModified: 'Modified',
    diffRemoved: 'Removed',
    diffBefore: 'Before',
    diffAfter: 'After',
    diffAddedCount: (n) => `+${n} added`,
    diffModifiedCount: (n) => `~${n} modified`,
    diffRemovedCount: (n) => `-${n} removed`,
    sensitiveTag: 'Sensitive · Redacted',
    sensitiveTooltip:
      'Sensitive credential field: compared server-side on raw values and redacted as [REDACTED] for display',
    sensitiveModifiedNote: 'Secret value changed (before & after values are redacted)',
    closeDiff: 'Close',
    rollbackModalTitle: (revNo) => `Confirm Rollback to Revision #${revNo}`,
    rollbackAlertTitle: 'Restores target revision version and config snapshot',
    rollbackAlertDesc: (currentVer, targetVer, targetRev) =>
      `Current version ${currentVer} will roll back to revision #${targetRev} (${targetVer}). A new rollback revision and audit entry will be appended without deleting history.`,
    rollbackReasonLabel: 'Rollback Reason (optional)',
    rollbackReasonPlaceholder: 'e.g. Regression in v2.0.0 timeout handling; reverting to stable version',
    rollbackConfirm: 'Confirm Rollback',
    rollbackCancel: 'Cancel',
    rollbackSuccess: (version, revNo) => `Rolled back to ${version} (revision #${revNo})`,
    rollbackFailed: 'Rollback failed. Please try again.',
  },
};

const ACTION_STYLE: Record<
  CapabilityRevisionAction,
  { tagColor: string; dotColor: string; icon: ReactNode }
> = {
  install: {
    tagColor: 'green',
    dotColor: 'green',
    icon: <PlusCircleOutlined />,
  },
  upgrade: {
    tagColor: 'blue',
    dotColor: 'blue',
    icon: <ArrowUpOutlined />,
  },
  config_update: {
    tagColor: 'gold',
    dotColor: 'orange',
    icon: <SettingOutlined />,
  },
  rollback: {
    tagColor: 'purple',
    dotColor: 'purple',
    icon: <RollbackOutlined />,
  },
};

function formatVersion(version: string | undefined | null): string {
  if (!version) return '—';
  const trimmed = version.trim();
  if (!trimmed) return '—';
  return /^v/i.test(trimmed) ? trimmed : `v${trimmed}`;
}

function containsRedacted(value: unknown): boolean {
  if (value === REDACTED_VALUE) return true;
  if (typeof value === 'string') return value.includes(REDACTED_VALUE);
  if (Array.isArray(value)) return value.some(containsRedacted);
  if (value !== null && typeof value === 'object') {
    return Object.values(value as Record<string, unknown>).some(containsRedacted);
  }
  return false;
}

function formatConfigValue(value: unknown): string {
  if (value === undefined) return '—';
  if (value === null) return 'null';
  if (typeof value === 'string') return value === '' ? '""' : value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  try {
    const compact = JSON.stringify(value);
    if (compact && compact.length <= 72) return compact;
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function isMultilineValue(formatted: string): boolean {
  return formatted.includes('\n') || formatted.length > 72;
}

function flattenSnapshotEntries(
  snapshot: Record<string, unknown>,
  prefix = '',
): Array<{ path: string; value: unknown; redacted: boolean }> {
  const out: Array<{ path: string; value: unknown; redacted: boolean }> = [];
  for (const key of Object.keys(snapshot).sort()) {
    const val = snapshot[key];
    const path = prefix ? `${prefix}.${key}` : key;
    if (val !== null && typeof val === 'object' && !Array.isArray(val)) {
      const nested = val as Record<string, unknown>;
      if (Object.keys(nested).length > 0) {
        out.push(...flattenSnapshotEntries(nested, path));
        continue;
      }
    }
    out.push({ path, value: val, redacted: containsRedacted(val) });
  }
  return out;
}

interface DiffValueChipProps {
  value: unknown;
  sensitive: boolean;
  copy: CopyBundle;
  muted?: boolean;
  strikethrough?: boolean;
}

function DiffValueChip({
  value,
  sensitive,
  copy,
  muted = false,
  strikethrough = false,
}: DiffValueChipProps) {
  const { token } = theme.useToken();
  const formatted = formatConfigValue(value);
  const redacted = value === REDACTED_VALUE || containsRedacted(value);

  if (redacted) {
    return (
      <Tooltip title={copy.sensitiveTooltip}>
        <Tag
          icon={<LockOutlined />}
          color="magenta"
          style={{
            marginInlineEnd: 0,
            fontFamily: 'var(--font-mono)',
            fontSize: 12,
          }}
        >
          {formatted}
        </Tag>
      </Tooltip>
    );
  }

  if (isMultilineValue(formatted)) {
    return (
      <pre
        style={{
          margin: 0,
          padding: '4px 8px',
          borderRadius: token.borderRadiusSM,
          background: token.colorBgContainer,
          border: `1px solid ${token.colorBorderSecondary}`,
          fontFamily: 'var(--font-mono)',
          fontSize: 12,
          lineHeight: 1.45,
          whiteSpace: 'pre-wrap',
          wordBreak: 'break-word',
          color: muted ? token.colorTextSecondary : token.colorText,
          textDecoration: strikethrough ? 'line-through' : undefined,
        }}
      >
        {formatted}
      </pre>
    );
  }

  return (
    <code
      style={{
        display: 'inline-block',
        padding: '1px 6px',
        borderRadius: token.borderRadiusSM,
        background: token.colorBgContainer,
        border: `1px solid ${sensitive ? token.colorWarningBorder : token.colorBorderSecondary}`,
        fontFamily: 'var(--font-mono)',
        fontSize: 12,
        wordBreak: 'break-all',
        color: muted ? token.colorTextSecondary : token.colorText,
        textDecoration: strikethrough ? 'line-through' : undefined,
      }}
    >
      {formatted}
    </code>
  );
}

interface StructuredDiffPanelProps {
  diffPair: { from: number; to: number };
  diff?: CapabilityInstallationRevisionDiff;
  isLoading: boolean;
  error: unknown;
  copy: CopyBundle;
  onSwap: () => void;
  onRetry: () => void;
  onClose: () => void;
}

function StructuredDiffPanel({
  diffPair,
  diff,
  isLoading,
  error,
  copy,
  onSwap,
  onRetry,
  onClose,
}: StructuredDiffPanelProps) {
  const { token } = theme.useToken();

  const renderSensitiveBadge = (sensitive: boolean) => {
    if (!sensitive) return null;
    return (
      <Tooltip title={copy.sensitiveTooltip}>
        <Tag
          icon={<LockOutlined />}
          color="magenta"
          style={{ marginInlineEnd: 0, fontSize: 11 }}
        >
          {copy.sensitiveTag}
        </Tag>
      </Tooltip>
    );
  };

  const renderAddedRow = (entry: RevisionConfigAddedEntry) => {
    const isSensitive = entry.sensitive || containsRedacted(entry.value);
    return (
      <div
        key={`add-${entry.path}`}
        data-testid={`revision-diff-added-${entry.path}`}
        style={{
          padding: '8px 10px',
          borderRadius: token.borderRadiusSM,
          background: token.colorSuccessBg,
          border: `1px solid ${token.colorSuccessBorder}`,
          borderLeft: `3px solid ${token.colorSuccess}`,
          display: 'flex',
          flexDirection: 'column',
          gap: 6,
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            flexWrap: 'wrap',
          }}
        >
          <Space size={6} wrap>
            <Tag color="green" style={{ marginInlineEnd: 0 }}>
              + {copy.diffAdded}
            </Tag>
            <Text strong style={{ fontFamily: 'var(--font-mono)', fontSize: 12 }}>
              {entry.path}
            </Text>
          </Space>
          {renderSensitiveBadge(isSensitive)}
        </div>
        <div>
          <DiffValueChip value={entry.value} sensitive={isSensitive} copy={copy} />
        </div>
      </div>
    );
  };

  const renderModifiedRow = (entry: RevisionConfigModifiedEntry) => {
    const isSensitive =
      entry.sensitive ||
      containsRedacted(entry.before) ||
      containsRedacted(entry.after);
    const bothRedacted =
      entry.before === REDACTED_VALUE && entry.after === REDACTED_VALUE;
    return (
      <div
        key={`mod-${entry.path}`}
        data-testid={`revision-diff-modified-${entry.path}`}
        style={{
          padding: '8px 10px',
          borderRadius: token.borderRadiusSM,
          background: token.colorWarningBg,
          border: `1px solid ${token.colorWarningBorder}`,
          borderLeft: `3px solid ${token.colorWarning}`,
          display: 'flex',
          flexDirection: 'column',
          gap: 6,
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            flexWrap: 'wrap',
          }}
        >
          <Space size={6} wrap>
            <Tag color="gold" style={{ marginInlineEnd: 0 }}>
              ~ {copy.diffModified}
            </Tag>
            <Text strong style={{ fontFamily: 'var(--font-mono)', fontSize: 12 }}>
              {entry.path}
            </Text>
          </Space>
          {renderSensitiveBadge(isSensitive)}
        </div>
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
            gap: 8,
            alignItems: 'start',
          }}
        >
          <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
            <Text type="secondary" style={{ fontSize: 11 }}>
              {copy.diffBefore}
            </Text>
            <DiffValueChip
              value={entry.before}
              sensitive={isSensitive}
              copy={copy}
              muted
              strikethrough={!bothRedacted}
            />
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
            <Text type="secondary" style={{ fontSize: 11 }}>
              {copy.diffAfter}
            </Text>
            <DiffValueChip value={entry.after} sensitive={isSensitive} copy={copy} />
          </div>
        </div>
        {bothRedacted ? (
          <Text type="secondary" style={{ fontSize: 11 }}>
            <LockOutlined style={{ marginInlineEnd: 4 }} />
            {copy.sensitiveModifiedNote}
          </Text>
        ) : null}
      </div>
    );
  };

  const renderRemovedRow = (entry: RevisionConfigRemovedEntry) => {
    const isSensitive = entry.sensitive || containsRedacted(entry.value);
    return (
      <div
        key={`rem-${entry.path}`}
        data-testid={`revision-diff-removed-${entry.path}`}
        style={{
          padding: '8px 10px',
          borderRadius: token.borderRadiusSM,
          background: token.colorErrorBg,
          border: `1px solid ${token.colorErrorBorder}`,
          borderLeft: `3px solid ${token.colorError}`,
          display: 'flex',
          flexDirection: 'column',
          gap: 6,
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            flexWrap: 'wrap',
          }}
        >
          <Space size={6} wrap>
            <Tag color="red" style={{ marginInlineEnd: 0 }}>
              - {copy.diffRemoved}
            </Tag>
            <Text strong style={{ fontFamily: 'var(--font-mono)', fontSize: 12 }}>
              {entry.path}
            </Text>
          </Space>
          {renderSensitiveBadge(isSensitive)}
        </div>
        <div>
          <DiffValueChip
            value={entry.value}
            sensitive={isSensitive}
            copy={copy}
            muted
            strikethrough={entry.value !== REDACTED_VALUE}
          />
        </div>
      </div>
    );
  };

  return (
    <div
      data-testid="capability-revision-diff-panel"
      style={{
        padding: 12,
        borderRadius: token.borderRadius,
        border: `1px solid ${token.colorBorderSecondary}`,
        background: token.colorFillAlter,
        display: 'flex',
        flexDirection: 'column',
        gap: 10,
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          flexWrap: 'wrap',
        }}
      >
        <Space size={6} wrap>
          <DiffOutlined style={{ color: token.colorPrimary }} />
          <Text strong>{copy.diffPanelTitle(diffPair.from, diffPair.to)}</Text>
        </Space>
        <Space size={4}>
          <Tooltip title={copy.swapDirection}>
            <Button
              size="small"
              type="text"
              icon={<SwapOutlined />}
              onClick={onSwap}
              data-testid="capability-revision-diff-swap"
            />
          </Tooltip>
          <Tooltip title={copy.closeDiff}>
            <Button
              size="small"
              type="text"
              icon={<CloseOutlined />}
              onClick={onClose}
              data-testid="capability-revision-diff-close"
            />
          </Tooltip>
        </Space>
      </div>

      {isLoading ? (
        <div style={{ padding: '16px 0', textAlign: 'center' }}>
          <Spin />
        </div>
      ) : error ? (
        <Alert
          type="error"
          showIcon
          title={copy.diffLoadError}
          action={
            <Button size="small" onClick={onRetry}>
              {copy.retry}
            </Button>
          }
        />
      ) : diff ? (
        <>
          <Space size={6} wrap>
            {diff.version.changed ? (
              <Tag color="blue" style={{ marginInlineEnd: 0, fontFamily: 'var(--font-mono)' }}>
                {copy.diffVersionChanged}: {formatVersion(diff.version.from)} →{' '}
                {formatVersion(diff.version.to)}
              </Tag>
            ) : (
              <Tag style={{ marginInlineEnd: 0, fontFamily: 'var(--font-mono)' }}>
                {copy.diffVersionUnchanged}: {formatVersion(diff.version.to)}
              </Tag>
            )}
            <Tag color={diff.summary.addedCount > 0 ? 'green' : 'default'} style={{ marginInlineEnd: 0 }}>
              {copy.diffAddedCount(diff.summary.addedCount)}
            </Tag>
            <Tag
              color={diff.summary.modifiedCount > 0 ? 'gold' : 'default'}
              style={{ marginInlineEnd: 0 }}
            >
              {copy.diffModifiedCount(diff.summary.modifiedCount)}
            </Tag>
            <Tag
              color={diff.summary.removedCount > 0 ? 'red' : 'default'}
              style={{ marginInlineEnd: 0 }}
            >
              {copy.diffRemovedCount(diff.summary.removedCount)}
            </Tag>
          </Space>

          {!diff.hasChanges ? (
            <Alert type="info" showIcon title={copy.diffNoChanges} />
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {diff.configDiff.added.map(renderAddedRow)}
              {diff.configDiff.modified.map(renderModifiedRow)}
              {diff.configDiff.removed.map(renderRemovedRow)}
            </div>
          )}
        </>
      ) : null}
    </div>
  );
}

export function CapabilityRevisionHistoryDrawer({
  installationId,
  installation,
  capabilityLabel,
  capabilityKey,
  open,
  onClose,
  onRolledBack,
}: CapabilityRevisionHistoryDrawerProps) {
  const { i18n } = useTranslation();
  const { token } = theme.useToken();
  const queryClient = useQueryClient();

  const lang: 'zh' | 'en' = (i18n.resolvedLanguage ?? i18n.language ?? 'zh')
    .toLowerCase()
    .startsWith('zh')
    ? 'zh'
    : 'en';
  const copy = COPY[lang];

  const effectiveInstallationId = installationId ?? installation?.id ?? null;
  const isOpen = (open ?? Boolean(effectiveInstallationId)) && Boolean(effectiveInstallationId);
  const displayLabel = capabilityLabel ?? installation?.capabilityLabel;
  const displayKey = capabilityKey ?? installation?.capabilityKey;

  const [selectedRevs, setSelectedRevs] = useState<number[]>([]);
  const [reversed, setReversed] = useState(false);
  const [activeDiffPair, setActiveDiffPair] = useState<{
    from: number;
    to: number;
  } | null>(null);
  const [expandedSnapshots, setExpandedSnapshots] = useState<Record<number, boolean>>({});
  const [rollbackTarget, setRollbackTarget] =
    useState<CapabilityInstallationRevision | null>(null);
  const [rollbackReason, setRollbackReason] = useState('');

  useEffect(() => {
    setSelectedRevs([]);
    setReversed(false);
    setActiveDiffPair(null);
    setExpandedSnapshots({});
    setRollbackTarget(null);
    setRollbackReason('');
  }, [effectiveInstallationId, isOpen]);

  const revisionsQuery = useQuery({
    queryKey: capabilityRevisionKeys.list(effectiveInstallationId ?? ''),
    enabled: isOpen && Boolean(effectiveInstallationId),
    queryFn: ({ signal }) =>
      capabilityRevisionsApi.listRevisions(effectiveInstallationId as string, signal),
  });

  const diffQuery = useQuery({
    queryKey: capabilityRevisionKeys.diff(
      effectiveInstallationId ?? '',
      activeDiffPair?.from ?? 0,
      activeDiffPair?.to ?? 0,
    ),
    enabled: isOpen && Boolean(effectiveInstallationId) && activeDiffPair !== null,
    queryFn: ({ signal }) =>
      capabilityRevisionsApi.diffRevisions(
        effectiveInstallationId as string,
        activeDiffPair!.from,
        activeDiffPair!.to,
        signal,
      ),
  });

  const rollbackMutation = useMutation({
    mutationFn: ({
      targetRevision,
      reason,
    }: {
      targetRevision: number;
      reason?: string;
    }) =>
      capabilityRevisionsApi.rollback(effectiveInstallationId as string, {
        targetRevision,
        reason,
      }),
    onSuccess: (result) => {
      message.success(
        copy.rollbackSuccess(formatVersion(result.version), result.revision.revisionNo),
      );
      setRollbackTarget(null);
      setRollbackReason('');
      setSelectedRevs([]);
      setReversed(false);
      setActiveDiffPair(null);
      if (effectiveInstallationId) {
        void queryClient.invalidateQueries({
          queryKey: capabilityRevisionKeys.list(effectiveInstallationId),
        });
      }
      onRolledBack?.(result);
    },
    onError: (err) => showApiError(err, copy.rollbackFailed),
  });

  const revisions = useMemo(
    () => revisionsQuery.data?.items ?? [],
    [revisionsQuery.data],
  );
  const currentVersion =
    revisionsQuery.data?.currentVersion || installation?.version || '';
  const latestRevisionNo = useMemo(
    () =>
      revisions.reduce(
        (max, item) => (item.revisionNo > max ? item.revisionNo : max),
        0,
      ),
    [revisions],
  );

  const selectedPair = useMemo<{ from: number; to: number } | null>(() => {
    if (selectedRevs.length !== 2) return null;
    const [a, b] = selectedRevs;
    const low = Math.min(a, b);
    const high = Math.max(a, b);
    return reversed ? { from: high, to: low } : { from: low, to: high };
  }, [selectedRevs, reversed]);

  const toggleSelectRevision = (revNo: number, checked: boolean) => {
    setReversed(false);
    setSelectedRevs((prev) => {
      if (checked) {
        if (prev.includes(revNo) || prev.length >= 2) return prev;
        return [...prev, revNo];
      }
      return prev.filter((item) => item !== revNo);
    });
  };

  const handleOpenDiff = () => {
    if (!selectedPair) return;
    setActiveDiffPair(selectedPair);
  };

  const handleCompareLatestTwo = () => {
    if (revisions.length < 2) return;
    const newest = revisions[0].revisionNo;
    const previous = revisions[1].revisionNo;
    const low = Math.min(previous, newest);
    const high = Math.max(previous, newest);
    setSelectedRevs([low, high]);
    setReversed(false);
    setActiveDiffPair({ from: low, to: high });
  };

  const handleSwapDirection = () => {
    setReversed((prev) => !prev);
    setActiveDiffPair((prev) =>
      prev ? { from: prev.to, to: prev.from } : null,
    );
  };

  const handleClearSelection = () => {
    setSelectedRevs([]);
    setReversed(false);
    setActiveDiffPair(null);
  };

  const toggleSnapshot = (revNo: number) => {
    setExpandedSnapshots((prev) => ({ ...prev, [revNo]: !prev[revNo] }));
  };

  const timelineItems: TimelineItem[] = useMemo(() => {
    return revisions.map((rev) => {
      const actionMeta = ACTION_STYLE[rev.action] ?? {
        tagColor: 'default',
        dotColor: 'gray',
        icon: <HistoryOutlined />,
      };
      const actionText = copy.actions[rev.action] ?? rev.action;
      const isCurrentRevision = rev.revisionNo === latestRevisionNo;
      const isSelected = selectedRevs.includes(rev.revisionNo);
      const isCheckboxDisabled = !isSelected && selectedRevs.length >= 2;
      const snapshotEntries = flattenSnapshotEntries(rev.configSnapshot ?? {});
      const isSnapshotExpanded = Boolean(expandedSnapshots[rev.revisionNo]);
      const roleTag =
        selectedPair?.from === rev.revisionNo
          ? copy.fromBadge
          : selectedPair?.to === rev.revisionNo
            ? copy.toBadge
            : null;

      return {
        key: rev.id,
        color: actionMeta.dotColor,
        icon: actionMeta.icon,
        content: (
          <div
            data-testid={`capability-revision-item-${rev.revisionNo}`}
            style={{
              padding: '10px 12px',
              marginBottom: 4,
              borderRadius: token.borderRadius,
              border: `1px solid ${
                isSelected ? token.colorPrimaryBorder : token.colorBorderSecondary
              }`,
              background: isSelected ? token.colorPrimaryBg : token.colorBgContainer,
              transition: 'border-color 0.2s, background-color 0.2s',
              display: 'flex',
              flexDirection: 'column',
              gap: 6,
            }}
          >
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
                flexWrap: 'wrap',
              }}
            >
              <Space size={6} wrap align="center">
                <Tooltip title={isCheckboxDisabled ? copy.maxTwoHint : undefined}>
                  <Checkbox
                    checked={isSelected}
                    disabled={isCheckboxDisabled}
                    onChange={(e) =>
                      toggleSelectRevision(rev.revisionNo, e.target.checked)
                    }
                    data-testid={`capability-revision-check-${rev.revisionNo}`}
                  />
                </Tooltip>
                <Text
                  strong
                  style={{ fontFamily: 'var(--font-mono)', fontSize: 13 }}
                >
                  #{rev.revisionNo}
                </Text>
                <Tag
                  style={{
                    marginInlineEnd: 0,
                    fontFamily: 'var(--font-mono)',
                  }}
                >
                  {formatVersion(rev.version)}
                </Tag>
                <Tag color={actionMeta.tagColor} style={{ marginInlineEnd: 0 }}>
                  {actionText}
                </Tag>
                {isCurrentRevision ? (
                  <Tag color="processing" style={{ marginInlineEnd: 0 }}>
                    {copy.currentBadge}
                  </Tag>
                ) : null}
                {roleTag ? (
                  <Tag color="geekblue" style={{ marginInlineEnd: 0 }}>
                    {roleTag}
                  </Tag>
                ) : null}
              </Space>

              <Space size={4}>
                <Button
                  type="text"
                  size="small"
                  icon={<CodeOutlined />}
                  onClick={() => toggleSnapshot(rev.revisionNo)}
                  data-testid={`capability-revision-snapshot-toggle-${rev.revisionNo}`}
                >
                  {isSnapshotExpanded
                    ? copy.snapshotHide
                    : copy.snapshotShow(snapshotEntries.length)}
                  {isSnapshotExpanded ? (
                    <UpOutlined style={{ fontSize: 10, marginInlineStart: 4 }} />
                  ) : (
                    <DownOutlined style={{ fontSize: 10, marginInlineStart: 4 }} />
                  )}
                </Button>
                {!isCurrentRevision ? (
                  <Button
                    size="small"
                    icon={<RollbackOutlined />}
                    onClick={() => {
                      setRollbackReason('');
                      setRollbackTarget(rev);
                    }}
                    data-testid={`capability-revision-rollback-${rev.revisionNo}`}
                  >
                    {copy.rollbackBtn}
                  </Button>
                ) : null}
              </Space>
            </div>

            {rev.changeNote ? (
              <Paragraph
                style={{
                  margin: 0,
                  fontSize: 13,
                  color: token.colorText,
                  whiteSpace: 'pre-wrap',
                }}
              >
                {rev.changeNote}
              </Paragraph>
            ) : null}

            <Space size={14} wrap style={{ fontSize: 12 }}>
              <Text type="secondary" style={{ fontSize: 12 }}>
                <ClockCircleOutlined style={{ marginInlineEnd: 4 }} />
                {formatDateTime(rev.createdAt)}
              </Text>
              <Text type="secondary" style={{ fontSize: 12 }}>
                <UserOutlined style={{ marginInlineEnd: 4 }} />
                {rev.actorUserId
                  ? `${copy.actorPrefix}: ${rev.actorUserId}`
                  : copy.actorSystem}
              </Text>
            </Space>

            {isSnapshotExpanded ? (
              <div
                data-testid={`capability-revision-snapshot-${rev.revisionNo}`}
                style={{
                  marginTop: 4,
                  padding: '8px 10px',
                  borderRadius: token.borderRadiusSM,
                  background: token.colorFillAlter,
                  border: `1px solid ${token.colorBorderSecondary}`,
                }}
              >
                {snapshotEntries.length === 0 ? (
                  <Text type="secondary" style={{ fontSize: 12 }}>
                    {copy.snapshotEmpty}
                  </Text>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    {snapshotEntries.map((item) => (
                      <div
                        key={item.path}
                        style={{
                          display: 'flex',
                          alignItems: 'flex-start',
                          justifyContent: 'space-between',
                          gap: 10,
                          flexWrap: 'wrap',
                        }}
                      >
                        <Text
                          type="secondary"
                          style={{
                            fontFamily: 'var(--font-mono)',
                            fontSize: 12,
                          }}
                        >
                          {item.path}
                        </Text>
                        <DiffValueChip
                          value={item.value}
                          sensitive={item.redacted}
                          copy={copy}
                        />
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ) : null}
          </div>
        ),
      };
    });
  }, [
    revisions,
    latestRevisionNo,
    selectedRevs,
    selectedPair,
    expandedSnapshots,
    copy,
    token,
  ]);

  const handleCloseRollbackModal = () => {
    if (rollbackMutation.isPending) return;
    setRollbackTarget(null);
    setRollbackReason('');
  };

  const handleConfirmRollback = () => {
    if (!rollbackTarget) return;
    rollbackMutation.mutate({
      targetRevision: rollbackTarget.revisionNo,
      reason: rollbackReason.trim() || undefined,
    });
  };

  return (
    <>
      <Drawer
        open={isOpen}
        onClose={onClose}
        size={680}
        destroyOnHidden
        data-testid="capability-revision-history-drawer"
        title={
          <Space size={8} wrap align="center">
            <HistoryOutlined style={{ color: token.colorPrimary }} />
            <span>{copy.drawerTitle}</span>
            {displayLabel ? (
              <Text type="secondary" style={{ fontWeight: 400, fontSize: 13 }}>
                · {displayLabel}
              </Text>
            ) : null}
            {displayKey ? (
              <Tag
                style={{
                  marginInlineEnd: 0,
                  fontFamily: 'var(--font-mono)',
                  fontWeight: 400,
                }}
              >
                {displayKey}
              </Tag>
            ) : null}
          </Space>
        }
        extra={
          <Button
            size="small"
            icon={<ReloadOutlined />}
            loading={revisionsQuery.isFetching}
            onClick={() => void revisionsQuery.refetch()}
            data-testid="capability-revision-refresh"
          >
            {copy.refresh}
          </Button>
        }
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          {revisionsQuery.error ? (
            <Alert
              type="error"
              showIcon
              title={copy.loadError}
              action={
                <Button size="small" onClick={() => void revisionsQuery.refetch()}>
                  {copy.retry}
                </Button>
              }
            />
          ) : null}

          {revisionsQuery.isLoading ? (
            <Skeleton active paragraph={{ rows: 6 }} />
          ) : revisions.length === 0 && !revisionsQuery.error ? (
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={
                <Space orientation="vertical" size={4}>
                  <Text strong>{copy.emptyTitle}</Text>
                  <Text type="secondary" style={{ fontSize: 12 }}>
                    {copy.emptyDesc}
                  </Text>
                </Space>
              }
            />
          ) : (
            <>
              <div
                style={{
                  padding: '10px 12px',
                  borderRadius: token.borderRadius,
                  background: token.colorFillAlter,
                  border: `1px solid ${token.colorBorderSecondary}`,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 8,
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                    flexWrap: 'wrap',
                  }}
                >
                  <Space size={8} wrap>
                    <Text type="secondary" style={{ fontSize: 12 }}>
                      {copy.currentVersion}:
                    </Text>
                    <Tag
                      color="blue"
                      style={{
                        marginInlineEnd: 0,
                        fontFamily: 'var(--font-mono)',
                      }}
                    >
                      {formatVersion(currentVersion)}
                    </Tag>
                    <Text type="secondary" style={{ fontSize: 12 }}>
                      {copy.totalRevisions(revisionsQuery.data?.total ?? revisions.length)}
                    </Text>
                  </Space>

                  {revisions.length >= 2 && selectedRevs.length === 0 ? (
                    <Button
                      size="small"
                      icon={<DiffOutlined />}
                      onClick={handleCompareLatestTwo}
                      data-testid="capability-revision-compare-latest"
                    >
                      {copy.compareLatestBtn}
                    </Button>
                  ) : null}
                </div>

                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                    flexWrap: 'wrap',
                  }}
                >
                  <Text type="secondary" style={{ fontSize: 12 }}>
                    {selectedPair
                      ? copy.compareReady(selectedPair.from, selectedPair.to)
                      : selectedRevs.length === 1
                        ? copy.compareHintOne(selectedRevs[0])
                        : copy.compareHintNone}
                  </Text>

                  {selectedRevs.length > 0 ? (
                    <Space size={6}>
                      {selectedPair ? (
                        <>
                          <Tooltip title={copy.swapDirection}>
                            <Button
                              size="small"
                              icon={<SwapOutlined />}
                              onClick={handleSwapDirection}
                              data-testid="capability-revision-swap"
                            />
                          </Tooltip>
                          <Button
                            size="small"
                            type="primary"
                            icon={<DiffOutlined />}
                            onClick={handleOpenDiff}
                            data-testid="capability-revision-compare-btn"
                          >
                            {copy.compareBtn}
                          </Button>
                        </>
                      ) : null}
                      <Button
                        size="small"
                        onClick={handleClearSelection}
                        data-testid="capability-revision-clear-selection"
                      >
                        {copy.clearSelection}
                      </Button>
                    </Space>
                  ) : null}
                </div>
              </div>

              {activeDiffPair ? (
                <StructuredDiffPanel
                  diffPair={activeDiffPair}
                  diff={diffQuery.data}
                  isLoading={diffQuery.isFetching}
                  error={diffQuery.error}
                  copy={copy}
                  onSwap={handleSwapDirection}
                  onRetry={() => void diffQuery.refetch()}
                  onClose={() => setActiveDiffPair(null)}
                />
              ) : null}

              <Timeline items={timelineItems} style={{ marginTop: 4 }} />
            </>
          )}
        </div>
      </Drawer>

      <Modal
        open={rollbackTarget !== null}
        title={
          rollbackTarget
            ? copy.rollbackModalTitle(rollbackTarget.revisionNo)
            : copy.rollbackConfirm
        }
        onCancel={handleCloseRollbackModal}
        onOk={handleConfirmRollback}
        okText={copy.rollbackConfirm}
        cancelText={copy.rollbackCancel}
        confirmLoading={rollbackMutation.isPending}
        cancelButtonProps={{ disabled: rollbackMutation.isPending }}
        okButtonProps={{ danger: true }}
        destroyOnHidden
        data-testid="capability-revision-rollback-modal"
      >
        {rollbackTarget ? (
          <Space orientation="vertical" size={12} style={{ width: '100%' }}>
            <Alert
              type="warning"
              showIcon
              title={copy.rollbackAlertTitle}
              description={copy.rollbackAlertDesc(
                formatVersion(currentVersion),
                formatVersion(rollbackTarget.version),
                rollbackTarget.revisionNo,
              )}
            />
            <div>
              <Text
                strong
                style={{ display: 'block', marginBottom: 6, fontSize: 13 }}
              >
                {copy.rollbackReasonLabel}
              </Text>
              <TextArea
                value={rollbackReason}
                onChange={(e) => setRollbackReason(e.target.value)}
                placeholder={copy.rollbackReasonPlaceholder}
                rows={3}
                maxLength={500}
                showCount
                data-testid="capability-revision-rollback-reason"
              />
            </div>
          </Space>
        ) : null}
      </Modal>
    </>
  );
}

export default CapabilityRevisionHistoryDrawer;
