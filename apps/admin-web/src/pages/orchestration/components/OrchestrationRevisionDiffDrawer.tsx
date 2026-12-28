// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 2108 > 900、OrchestrationRevisionDiffDrawer@L848 函数体 1398 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Badge,
  Button,
  Drawer,
  Empty,
  Input,
  Popconfirm,
  Segmented,
  Select,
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
  ApartmentOutlined,
  ArrowRightOutlined,
  BranchesOutlined,
  CameraOutlined,
  CheckCircleOutlined,
  ClockCircleOutlined,
  DiffOutlined,
  ExclamationCircleFilled,
  HistoryOutlined,
  InfoCircleFilled,
  MinusCircleOutlined,
  PlusCircleOutlined,
  ReloadOutlined,
  RollbackOutlined,
  SwapOutlined,
  UserOutlined,
  WarningFilled,
} from '@ant-design/icons';
import { isCancel } from 'axios';
import { useTranslation } from 'react-i18next';
import {
  createOrchestrationRevisionSnapshot,
  getOrchestrationRevisionDiff,
  listOrchestrationRevisions,
  rollbackOrchestrationRevision,
} from '../../../api/orchestrationRevisions';
import StateError from '../../../components/StateError';
import { FONT_STACKS } from '../../../theme/tokens';
import { getErrMsg } from '../../../utils/error';
import { formatDateTime } from '../../../utils/timeFormat';
import { message } from '../../../utils/toast';

const { Text, Paragraph } = Typography;

type TimelineItem = NonNullable<TimelineProps['items']>[number];

// ============================================================================
// Exported contract types (single source of truth; re-exported by api/orchestrationRevisions)
// ============================================================================

export interface OrchestrationRevisionRequestOptions {
  signal?: AbortSignal;
  skipGlobalToast?: boolean;
}

export interface OrchestrationGraphRevisionItem {
  id: string;
  graphId: string;
  version: number;
  changeNote: string | null;
  actorUserId: number | null;
  nodeCount: number;
  edgeCount: number;
  createdAt: string;
}

export interface OrchestrationGraphRevisionListResponse {
  graphId: string;
  currentVersion: number;
  items: OrchestrationGraphRevisionItem[];
}

export interface OrchestrationGraphRevisionListRawResponse {
  graphId?: string;
  currentVersion?: number;
  items?: OrchestrationGraphRevisionItem[];
  revisions?: OrchestrationGraphRevisionItem[];
}

export interface CreateOrchestrationRevisionSnapshotPayload {
  changeNote?: string;
}

export interface OrchestrationRevisionDiffParams {
  from: number;
  to: number;
}

export type OrchestrationDiffRiskSeverity = 'high' | 'medium' | 'info';

export interface OrchestrationDiffRiskAlert {
  severity: OrchestrationDiffRiskSeverity;
  code: string;
  messageZh: string;
  messageEn: string;
}

export interface OrchestrationDiffFieldChange {
  field: string;
  before: unknown;
  after: unknown;
}

export interface OrchestrationDiffNodeSnapshot {
  nodeKey: string;
  label?: string;
  kind?: string;
  config?: Record<string, unknown>;
}

export interface OrchestrationDiffModifiedNode {
  nodeKey: string;
  label?: string;
  fieldChanges: OrchestrationDiffFieldChange[];
}

export interface OrchestrationDiffEdgeSnapshot {
  edgeKey: string;
  fromNodeKey: string;
  toNodeKey: string;
  condition?: unknown;
  inputMapping?: unknown;
}

export interface OrchestrationDiffModifiedEdge {
  edgeKey: string;
  fromNodeKey?: string;
  toNodeKey?: string;
  fieldChanges: OrchestrationDiffFieldChange[];
}

export interface OrchestrationGraphRevisionDiffResponse {
  graphId: string;
  fromVersion: number;
  toVersion: number;
  hasChanges: boolean;
  riskAlerts: OrchestrationDiffRiskAlert[];
  addedNodes: OrchestrationDiffNodeSnapshot[];
  removedNodes: OrchestrationDiffNodeSnapshot[];
  modifiedNodes: OrchestrationDiffModifiedNode[];
  addedEdges: OrchestrationDiffEdgeSnapshot[];
  removedEdges: OrchestrationDiffEdgeSnapshot[];
  modifiedEdges: OrchestrationDiffModifiedEdge[];
}

export interface RollbackOrchestrationRevisionPayload {
  changeNote?: string;
}

export interface OrchestrationGraphRevisionRollbackResponse {
  graphId: string;
  previousVersion: number;
  rolledBackToVersion: number;
  newVersion: number;
  revisionId: string;
  restoredNodeCount: number;
  restoredEdgeCount: number;
  createdAt: string;
}

export type OrchestrationDiffFilterScope = 'all' | 'nodes' | 'edges';

export interface OrchestrationRevisionDiffDrawerProps {
  /** Whether the revision history & diff drawer is open. */
  open: boolean;
  /** Target orchestration graph UUID. */
  graphId: string | null | undefined;
  /** Optional graph display name shown in the drawer header. */
  graphName?: string | null;
  /** Optional current graph version hint displayed before revisions finish loading. */
  currentVersion?: number | null;
  /** Close drawer callback. */
  onClose: () => void;
  /** Callback fired after a safe rollback creates a new graph version. */
  onRolledBack?: (result: OrchestrationGraphRevisionRollbackResponse) => void;
  /** Optional callback fired after saving a manual revision snapshot. */
  onSnapshotCreated?: (revision: OrchestrationGraphRevisionItem) => void;
}

// ============================================================================
// Built-in bilingual dictionary (zero unregistered global i18n keys)
// ============================================================================

interface CopyBundle {
  drawerTitle: string;
  currentVersionTag: (version: number) => string;
  refreshBtn: string;
  snapshotInputPlaceholder: string;
  saveSnapshotBtn: string;
  snapshotSuccess: (version: number) => string;
  snapshotFailed: string;
  timelineTitle: string;
  totalRevisions: (count: number) => string;
  currentBadge: string;
  baseRoleBadge: string;
  targetRoleBadge: string;
  setAsBaseBtn: string;
  setAsTargetBtn: string;
  noChangeNote: string;
  actorUser: (userId: number) => string;
  actorSystem: string;
  topologyCounts: (nodes: number, edges: number) => string;
  timelineEmptyTitle: string;
  timelineEmptyDesc: string;
  createFirstSnapshotBtn: string;
  listLoadErrorTitle: string;
  diffLoadErrorTitle: string;
  compareBarTitle: string;
  baseVersionLabel: string;
  targetVersionLabel: string;
  selectVersionPlaceholder: string;
  swapVersionsTip: string;
  compareLatestBtn: string;
  needTwoRevisionsTitle: string;
  needTwoRevisionsDesc: string;
  sameVersionTitle: (version: number) => string;
  sameVersionDesc: string;
  noDiffTitle: (from: number, to: number) => string;
  noDiffDesc: string;
  riskAlertsTitle: (count: number) => string;
  riskSeverityLabel: Record<OrchestrationDiffRiskSeverity, string>;
  filterAll: string;
  filterNodes: string;
  filterEdges: string;
  summaryNodesLabel: string;
  summaryEdgesLabel: string;
  nodeSectionTitle: string;
  edgeSectionTitle: string;
  noNodeChanges: string;
  noEdgeChanges: string;
  addedNodeBadge: string;
  modifiedNodeBadge: string;
  removedNodeBadge: string;
  addedEdgeBadge: string;
  modifiedEdgeBadge: string;
  removedEdgeBadge: string;
  nodeConfigLabel: string;
  edgeConditionLabel: string;
  edgeInputMappingLabel: string;
  fieldBeforeLabel: string;
  fieldAfterLabel: string;
  emptyValueLabel: string;
  booleanTrue: string;
  booleanFalse: string;
  rollbackBtn: string;
  rollbackToVersionBtn: (version: number) => string;
  rollbackConfirmTitle: (version: number) => string;
  rollbackConfirmSafetyDesc: (version: number) => string;
  rollbackNotePlaceholder: string;
  rollbackOkText: string;
  rollbackCancelText: string;
  rollbackSuccess: (targetVersion: number, newVersion: number, nodes: number, edges: number) => string;
  rollbackFailed: string;
  nodeKindLabels: Record<string, string>;
  fieldLabels: {
    approvalGate: string;
    timeoutSla: string;
    assignedEmployee: string;
    maxAttempts: string;
    joinPolicy: string;
    nodeType: string;
    label: string;
    condition: string;
    inputMapping: string;
    branchKey: string;
    config: string;
  };
}

const COPY: Record<'zh' | 'en', CopyBundle> = {
  zh: {
    drawerTitle: '编排图版本对比与安全回滚',
    currentVersionTag: (version) => `当前 v${version}`,
    refreshBtn: '刷新',
    snapshotInputPlaceholder: '可选变更备注（例如：上线审批闸门前基线）',
    saveSnapshotBtn: '保存当前快照',
    snapshotSuccess: (version) => `已保存编排图快照 v${version}`,
    snapshotFailed: '保存编排图快照失败',
    timelineTitle: '修订历史时间线',
    totalRevisions: (count) => `共 ${count} 个版本`,
    currentBadge: '当前版本',
    baseRoleBadge: '版本 A',
    targetRoleBadge: '版本 B',
    setAsBaseBtn: '设为 A',
    setAsTargetBtn: '设为 B',
    noChangeNote: '无变更备注',
    actorUser: (userId) => `操作人 #${userId}`,
    actorSystem: '系统自动快照',
    topologyCounts: (nodes, edges) => `${nodes} 节点 · ${edges} 边`,
    timelineEmptyTitle: '暂无修订快照',
    timelineEmptyDesc: '保存当前编排图快照后，即可随时对比历史拓扑变更并执行一键安全回滚。',
    createFirstSnapshotBtn: '立即保存首个快照',
    listLoadErrorTitle: '加载修订历史失败',
    diffLoadErrorTitle: '加载版本差异失败',
    compareBarTitle: '版本对比',
    baseVersionLabel: '版本 A（基线）',
    targetVersionLabel: '版本 B（目标）',
    selectVersionPlaceholder: '选择版本号',
    swapVersionsTip: '交换版本 A / B 方向',
    compareLatestBtn: '对比最新两版',
    needTwoRevisionsTitle: '至少需要两个修订版本才能对比差异',
    needTwoRevisionsDesc: '修改编排图并保存新快照后，可在此查看节点与连线的语义级字段差异。',
    sameVersionTitle: (version) => `版本 A 与版本 B 均为 v${version}`,
    sameVersionDesc: '请选择两个不同的版本号以查看语义图差异。',
    noDiffTitle: (from, to) => `v${from} 与 v${to} 无语义差异`,
    noDiffDesc: '两个版本的节点定义、配置参数及连线条件与交接映射完全一致。',
    riskAlertsTitle: (count) => `治理与安全风险提示（${count}）`,
    riskSeverityLabel: {
      high: '高风险',
      medium: '中风险',
      info: '提示',
    },
    filterAll: '全部差异',
    filterNodes: '仅看节点',
    filterEdges: '仅看边',
    summaryNodesLabel: '节点变更',
    summaryEdgesLabel: '连线变更',
    nodeSectionTitle: '节点语义差异',
    edgeSectionTitle: '边与数据交接差异',
    noNodeChanges: '无节点新增、修改或删除',
    noEdgeChanges: '无连线新增、修改或删除',
    addedNodeBadge: '新增节点',
    modifiedNodeBadge: '变更节点',
    removedNodeBadge: '删除节点',
    addedEdgeBadge: '新增边',
    modifiedEdgeBadge: '变更边',
    removedEdgeBadge: '删除边',
    nodeConfigLabel: '节点配置',
    edgeConditionLabel: '路由条件',
    edgeInputMappingLabel: '入参交接映射 (inputMapping)',
    fieldBeforeLabel: '变更前',
    fieldAfterLabel: '变更后',
    emptyValueLabel: '未设置',
    booleanTrue: '开启 (true)',
    booleanFalse: '关闭 (false)',
    rollbackBtn: '安全回滚',
    rollbackToVersionBtn: (version) => `安全回滚至 v${version}`,
    rollbackConfirmTitle: (version) => `确认回滚至 v${version}？`,
    rollbackConfirmSafetyDesc: (version) =>
      `将基于 v${version} 快照生成新版本号回滚，不影响在途历史运行实例。`,
    rollbackNotePlaceholder: '可选回滚备注（例如：恢复审批闸门配置）',
    rollbackOkText: '确认安全回滚',
    rollbackCancelText: '取消',
    rollbackSuccess: (targetVersion, newVersion, nodes, edges) =>
      `已安全回滚至 v${targetVersion}，生成新版本 v${newVersion}（恢复 ${nodes} 节点 / ${edges} 边）`,
    rollbackFailed: '编排图版本回滚失败',
    nodeKindLabels: {
      script: '脚本节点',
      sop: 'SOP 节点',
      agent_run: 'Agent 执行',
      employee_node: '数字员工节点',
      human_approval: '人工审批闸门',
      wait_event: '事件等待',
      merge_decision: '汇合决策',
    },
    fieldLabels: {
      approvalGate: '审批闸门',
      timeoutSla: '超时 / SLA',
      assignedEmployee: '分配员工',
      maxAttempts: '最大重试次数',
      joinPolicy: '汇合策略',
      nodeType: '节点类型',
      label: '节点名称',
      condition: '边路由条件',
      inputMapping: '入参映射 (inputMapping)',
      branchKey: '分支键',
      config: '节点配置',
    },
  },
  en: {
    drawerTitle: 'Orchestration Revision Diff & Safe Rollback',
    currentVersionTag: (version) => `Current v${version}`,
    refreshBtn: 'Refresh',
    snapshotInputPlaceholder: 'Optional change note (e.g. Pre-release baseline)',
    saveSnapshotBtn: 'Save Current Snapshot',
    snapshotSuccess: (version) => `Saved orchestration graph snapshot v${version}`,
    snapshotFailed: 'Failed to save orchestration graph snapshot',
    timelineTitle: 'Revision Timeline',
    totalRevisions: (count) => `${count} revisions`,
    currentBadge: 'Current',
    baseRoleBadge: 'Version A',
    targetRoleBadge: 'Version B',
    setAsBaseBtn: 'Set A',
    setAsTargetBtn: 'Set B',
    noChangeNote: 'No change note',
    actorUser: (userId) => `User #${userId}`,
    actorSystem: 'System snapshot',
    topologyCounts: (nodes, edges) => `${nodes} nodes · ${edges} edges`,
    timelineEmptyTitle: 'No revision snapshots yet',
    timelineEmptyDesc:
      'Save a snapshot of the current graph to compare historical changes and safely roll back at any time.',
    createFirstSnapshotBtn: 'Save First Snapshot',
    listLoadErrorTitle: 'Failed to load revision history',
    diffLoadErrorTitle: 'Failed to load revision diff',
    compareBarTitle: 'Compare Versions',
    baseVersionLabel: 'Version A (Base)',
    targetVersionLabel: 'Version B (Target)',
    selectVersionPlaceholder: 'Select version',
    swapVersionsTip: 'Swap Version A / B',
    compareLatestBtn: 'Compare Latest Two',
    needTwoRevisionsTitle: 'At least two revisions are required to compare',
    needTwoRevisionsDesc:
      'Edit the graph and save another snapshot to inspect semantic node and edge differences.',
    sameVersionTitle: (version) => `Version A and Version B are both v${version}`,
    sameVersionDesc: 'Pick two different versions to inspect semantic graph differences.',
    noDiffTitle: (from, to) => `No semantic changes between v${from} and v${to}`,
    noDiffDesc:
      'Nodes, configurations, edge conditions, and input mappings are identical across both revisions.',
    riskAlertsTitle: (count) => `Governance & Safety Alerts (${count})`,
    riskSeverityLabel: {
      high: 'High Risk',
      medium: 'Medium Risk',
      info: 'Info',
    },
    filterAll: 'All Changes',
    filterNodes: 'Nodes Only',
    filterEdges: 'Edges Only',
    summaryNodesLabel: 'Node Changes',
    summaryEdgesLabel: 'Edge Changes',
    nodeSectionTitle: 'Semantic Node Diffs',
    edgeSectionTitle: 'Edge & Handoff Diffs',
    noNodeChanges: 'No added, modified, or removed nodes',
    noEdgeChanges: 'No added, modified, or removed edges',
    addedNodeBadge: 'Added Node',
    modifiedNodeBadge: 'Modified Node',
    removedNodeBadge: 'Removed Node',
    addedEdgeBadge: 'Added Edge',
    modifiedEdgeBadge: 'Modified Edge',
    removedEdgeBadge: 'Removed Edge',
    nodeConfigLabel: 'Node Config',
    edgeConditionLabel: 'Condition',
    edgeInputMappingLabel: 'Input Mapping',
    fieldBeforeLabel: 'Before',
    fieldAfterLabel: 'After',
    emptyValueLabel: 'Unset',
    booleanTrue: 'Enabled (true)',
    booleanFalse: 'Disabled (false)',
    rollbackBtn: 'Safe Rollback',
    rollbackToVersionBtn: (version) => `Rollback to v${version}`,
    rollbackConfirmTitle: (version) => `Roll back safely to v${version}?`,
    rollbackConfirmSafetyDesc: (version) =>
      `Creates a new graph version from the v${version} snapshot without affecting in-flight historical runs.`,
    rollbackNotePlaceholder: 'Optional rollback note (e.g. Restore approval gate)',
    rollbackOkText: 'Confirm Safe Rollback',
    rollbackCancelText: 'Cancel',
    rollbackSuccess: (targetVersion, newVersion, nodes, edges) =>
      `Safely rolled back to v${targetVersion} as new v${newVersion} (${nodes} nodes / ${edges} edges restored)`,
    rollbackFailed: 'Failed to roll back orchestration graph revision',
    nodeKindLabels: {
      script: 'Script',
      sop: 'SOP',
      agent_run: 'Agent Run',
      employee_node: 'Employee Node',
      human_approval: 'Human Approval Gate',
      wait_event: 'Wait Event',
      merge_decision: 'Merge Decision',
    },
    fieldLabels: {
      approvalGate: 'Approval Gate',
      timeoutSla: 'Timeout / SLA',
      assignedEmployee: 'Assigned Employee',
      maxAttempts: 'Max Attempts',
      joinPolicy: 'Join Policy',
      nodeType: 'Node Type',
      label: 'Node Label',
      condition: 'Edge Condition',
      inputMapping: 'Input Mapping',
      branchKey: 'Branch Key',
      config: 'Node Config',
    },
  },
};

// ============================================================================
// Pure helpers (module-private to preserve React Fast Refresh boundaries)
// ============================================================================

const SEVERITY_RANK: Record<OrchestrationDiffRiskSeverity, number> = {
  high: 0,
  medium: 1,
  info: 2,
};

function isAbortError(err: unknown): boolean {
  if (isCancel(err)) return true;
  if (err && typeof err === 'object') {
    const rec = err as { name?: unknown; code?: unknown };
    if (rec.name === 'AbortError' || rec.name === 'CanceledError' || rec.code === 'ERR_CANCELED') {
      return true;
    }
  }
  return false;
}

function sortRevisionsDesc(
  items: readonly OrchestrationGraphRevisionItem[],
): OrchestrationGraphRevisionItem[] {
  return [...items].sort((a, b) => {
    if (b.version !== a.version) return b.version - a.version;
    return Date.parse(b.createdAt) - Date.parse(a.createdAt);
  });
}

function hasNonEmptyValue(value: unknown): boolean {
  if (value === null || value === undefined) return false;
  if (typeof value === 'string') return value.trim().length > 0;
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === 'object') return Object.keys(value as Record<string, unknown>).length > 0;
  return true;
}

function formatDiffValue(value: unknown, copy: CopyBundle): { text: string; multiline: boolean } {
  if (value === null || value === undefined || value === '') {
    return { text: copy.emptyValueLabel, multiline: false };
  }
  if (typeof value === 'boolean') {
    return { text: value ? copy.booleanTrue : copy.booleanFalse, multiline: false };
  }
  if (typeof value === 'number') {
    return { text: String(value), multiline: false };
  }
  if (typeof value === 'string') {
    return { text: value, multiline: value.includes('\n') || value.length > 68 };
  }
  try {
    const serialized = JSON.stringify(value, null, 2);
    if (serialized.length <= 72 && !serialized.includes('\n')) {
      return { text: serialized, multiline: false };
    }
    return { text: serialized, multiline: true };
  } catch {
    return { text: String(value), multiline: false };
  }
}

function resolveSemanticFieldLabel(field: string, copy: CopyBundle): string | null {
  const normalized = field.toLowerCase();
  if (normalized.includes('approval') || normalized.includes('gate')) {
    return copy.fieldLabels.approvalGate;
  }
  if (normalized.includes('sla') || normalized.includes('timeout')) {
    return copy.fieldLabels.timeoutSla;
  }
  if (normalized.includes('employee')) {
    return copy.fieldLabels.assignedEmployee;
  }
  if (normalized.includes('maxattempt') || normalized.includes('retry')) {
    return copy.fieldLabels.maxAttempts;
  }
  if (normalized.includes('joinpolicy') || normalized.includes('join_policy')) {
    return copy.fieldLabels.joinPolicy;
  }
  if (normalized === 'kind' || normalized === 'nodetype' || normalized === 'node_type') {
    return copy.fieldLabels.nodeType;
  }
  if (normalized === 'label' || normalized === 'name') {
    return copy.fieldLabels.label;
  }
  if (normalized.includes('inputmapping') || normalized.includes('input_mapping')) {
    return copy.fieldLabels.inputMapping;
  }
  if (normalized.includes('condition')) {
    return copy.fieldLabels.condition;
  }
  if (normalized.includes('branchkey') || normalized.includes('branch_key')) {
    return copy.fieldLabels.branchKey;
  }
  if (normalized === 'config') {
    return copy.fieldLabels.config;
  }
  return null;
}

function resolveEdgeEndpoints(edge: {
  edgeKey: string;
  fromNodeKey?: string;
  toNodeKey?: string;
}): { from: string | null; to: string | null } {
  if (edge.fromNodeKey && edge.toNodeKey) {
    return { from: edge.fromNodeKey, to: edge.toNodeKey };
  }
  const arrowParts = edge.edgeKey.split(/\s*(?:->|→)\s*/);
  if (arrowParts.length >= 2 && arrowParts[0] && arrowParts[1]) {
    return { from: arrowParts[0], to: arrowParts[1] };
  }
  return { from: edge.fromNodeKey ?? null, to: edge.toNodeKey ?? null };
}

// ============================================================================
// Sub-components (light/dark adaptive via Ant Design 6 theme tokens)
// ============================================================================

function ValueChip({
  value,
  tone,
  strikethrough = false,
  copy,
}: {
  value: unknown;
  tone: 'neutral' | 'before' | 'after';
  strikethrough?: boolean;
  copy: CopyBundle;
}) {
  const { token } = theme.useToken();
  const { text, multiline } = formatDiffValue(value, copy);
  const isEmpty = value === null || value === undefined || value === '';

  const bg =
    tone === 'before'
      ? token.colorErrorBg
      : tone === 'after'
        ? token.colorSuccessBg
        : token.colorBgContainer;
  const borderColor =
    tone === 'before'
      ? token.colorErrorBorder
      : tone === 'after'
        ? token.colorSuccessBorder
        : token.colorBorderSecondary;
  const textColor = isEmpty ? token.colorTextTertiary : token.colorText;

  if (multiline) {
    return (
      <pre
        style={{
          margin: 0,
          padding: '6px 8px',
          borderRadius: token.borderRadiusSM,
          background: bg,
          border: `1px solid ${borderColor}`,
          fontFamily: FONT_STACKS.mono,
          fontSize: 12,
          lineHeight: 1.45,
          whiteSpace: 'pre-wrap',
          wordBreak: 'break-word',
          color: textColor,
          textDecoration: strikethrough ? 'line-through' : undefined,
        }}
      >
        {text}
      </pre>
    );
  }

  return (
    <code
      style={{
        display: 'inline-block',
        padding: '2px 6px',
        borderRadius: token.borderRadiusSM,
        background: bg,
        border: `1px solid ${borderColor}`,
        fontFamily: FONT_STACKS.mono,
        fontSize: 12,
        wordBreak: 'break-all',
        color: textColor,
        fontStyle: isEmpty ? 'italic' : 'normal',
        textDecoration: strikethrough ? 'line-through' : undefined,
      }}
    >
      {text}
    </code>
  );
}

function FieldChangeList({
  changes,
  copy,
  testIdPrefix,
}: {
  changes: readonly OrchestrationDiffFieldChange[];
  copy: CopyBundle;
  testIdPrefix: string;
}) {
  const { token } = theme.useToken();

  if (changes.length === 0) return null;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      {changes.map((change, idx) => {
        const semanticLabel = resolveSemanticFieldLabel(change.field, copy);
        return (
          <div
            key={`${change.field}-${idx}`}
            data-testid={`${testIdPrefix}-field-${change.field}`}
            style={{
              padding: '8px 10px',
              borderRadius: token.borderRadiusSM,
              background: token.colorBgContainer,
              border: `1px solid ${token.colorBorderSecondary}`,
              display: 'flex',
              flexDirection: 'column',
              gap: 6,
            }}
          >
            <Space size={6} wrap align="center">
              {semanticLabel ? (
                <Tag color="gold" style={{ marginInlineEnd: 0, fontSize: 11 }}>
                  {semanticLabel}
                </Tag>
              ) : null}
              <Text
                strong
                style={{
                  fontFamily: FONT_STACKS.mono,
                  fontSize: 12,
                  color: token.colorText,
                }}
              >
                {change.field}
              </Text>
            </Space>
            <div
              style={{
                display: 'flex',
                alignItems: 'flex-start',
                gap: 8,
                flexWrap: 'wrap',
              }}
            >
              <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
                <Text type="secondary" style={{ fontSize: 11 }}>
                  {copy.fieldBeforeLabel}
                </Text>
                <ValueChip value={change.before} tone="before" strikethrough copy={copy} />
              </div>
              <ArrowRightOutlined
                style={{
                  marginTop: 22,
                  color: token.colorTextTertiary,
                  fontSize: 12,
                  flexShrink: 0,
                }}
              />
              <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
                <Text type="secondary" style={{ fontSize: 11 }}>
                  {copy.fieldAfterLabel}
                </Text>
                <ValueChip value={change.after} tone="after" copy={copy} />
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}

function RollbackConfirmAction({
  version,
  busy,
  copy,
  label,
  size = 'small',
  type = 'default',
  testId,
  onConfirm,
}: {
  version: number;
  busy: boolean;
  copy: CopyBundle;
  label: string;
  size?: 'small' | 'middle';
  type?: 'default' | 'primary';
  testId: string;
  onConfirm: (version: number, note?: string) => Promise<void>;
}) {
  const [note, setNote] = useState('');

  return (
    <Popconfirm
      title={copy.rollbackConfirmTitle(version)}
      description={
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
            maxWidth: 320,
            marginTop: 4,
          }}
          onClick={(event) => event.stopPropagation()}
        >
          <Text style={{ fontSize: 12 }}>{copy.rollbackConfirmSafetyDesc(version)}</Text>
          <Input
            size="small"
            value={note}
            onChange={(event) => setNote(event.target.value)}
            placeholder={copy.rollbackNotePlaceholder}
            maxLength={200}
            data-testid={`orch-rev-rollback-note-v${version}`}
          />
        </div>
      }
      okText={copy.rollbackOkText}
      cancelText={copy.rollbackCancelText}
      okButtonProps={{
        danger: true,
        loading: busy,
        'data-testid': `orch-rev-rollback-confirm-v${version}`,
      }}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) setNote('');
      }}
      onConfirm={() => {
        const trimmed = note.trim();
        return onConfirm(version, trimmed || undefined);
      }}
    >
      <Button
        size={size}
        type={type}
        icon={<RollbackOutlined />}
        loading={busy}
        data-testid={testId}
      >
        {label}
      </Button>
    </Popconfirm>
  );
}

// ============================================================================
// Main Drawer Component
// ============================================================================

export function OrchestrationRevisionDiffDrawer({
  open,
  graphId,
  graphName,
  currentVersion: currentVersionProp,
  onClose,
  onRolledBack,
  onSnapshotCreated,
}: OrchestrationRevisionDiffDrawerProps) {
  const { token } = theme.useToken();
  const { i18n } = useTranslation();
  const lang: 'zh' | 'en' = i18n.language?.toLowerCase().startsWith('en') ? 'en' : 'zh';
  const copy = COPY[lang];

  const isOpen = Boolean(open && graphId);

  const [revisions, setRevisions] = useState<OrchestrationGraphRevisionItem[]>([]);
  const [currentVersion, setCurrentVersion] = useState<number | null>(currentVersionProp ?? null);
  const [listLoading, setListLoading] = useState(false);
  const [listError, setListError] = useState<unknown>(null);

  const [fromVersion, setFromVersion] = useState<number | null>(null);
  const [toVersion, setToVersion] = useState<number | null>(null);
  const [filterScope, setFilterScope] = useState<OrchestrationDiffFilterScope>('all');

  const [diff, setDiff] = useState<OrchestrationGraphRevisionDiffResponse | null>(null);
  const [diffLoading, setDiffLoading] = useState(false);
  const [diffError, setDiffError] = useState<unknown>(null);

  const [snapshotNote, setSnapshotNote] = useState('');
  const [savingSnapshot, setSavingSnapshot] = useState(false);
  const [rollingBackVersion, setRollingBackVersion] = useState<number | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const listSeqRef = useRef(0);
  const diffSeqRef = useRef(0);
  const listAbortRef = useRef<AbortController | null>(null);
  const diffAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    if (typeof currentVersionProp === 'number') {
      setCurrentVersion((prev) => prev ?? currentVersionProp);
    }
  }, [currentVersionProp]);

  const sortedRevisions = useMemo(() => sortRevisionsDesc(revisions), [revisions]);

  const effectiveCurrentVersion = useMemo(() => {
    if (typeof currentVersion === 'number' && currentVersion > 0) return currentVersion;
    if (typeof currentVersionProp === 'number' && currentVersionProp > 0) return currentVersionProp;
    return sortedRevisions[0]?.version ?? null;
  }, [currentVersion, currentVersionProp, sortedRevisions]);

  const loadRevisions = useCallback(
    async (preferredPair?: { from: number | null; to: number | null }) => {
      if (!graphId) return;
      listAbortRef.current?.abort();
      const controller = new AbortController();
      listAbortRef.current = controller;
      const seq = ++listSeqRef.current;

      setListLoading(true);
      setListError(null);

      try {
        const res = await listOrchestrationRevisions(graphId, {
          signal: controller.signal,
          skipGlobalToast: true,
        });
        if (seq !== listSeqRef.current) return;

        const ordered = sortRevisionsDesc(res.items ?? []);
        setRevisions(ordered);
        setCurrentVersion(res.currentVersion);

        const versionSet = new Set(ordered.map((item) => item.version));
        if (preferredPair) {
          setFromVersion(
            preferredPair.from !== null && versionSet.has(preferredPair.from)
              ? preferredPair.from
              : ordered[1]?.version ?? ordered[0]?.version ?? null,
          );
          setToVersion(
            preferredPair.to !== null && versionSet.has(preferredPair.to)
              ? preferredPair.to
              : ordered[0]?.version ?? null,
          );
        } else {
          setFromVersion((prev) => {
            if (prev !== null && versionSet.has(prev)) return prev;
            return ordered[1]?.version ?? ordered[0]?.version ?? null;
          });
          setToVersion((prev) => {
            if (prev !== null && versionSet.has(prev)) return prev;
            return ordered[0]?.version ?? null;
          });
        }
      } catch (err) {
        if (seq !== listSeqRef.current || isAbortError(err)) return;
        setListError(err);
      } finally {
        if (seq === listSeqRef.current) {
          setListLoading(false);
        }
      }
    },
    [graphId],
  );

  const lastGraphIdRef = useRef<string | null | undefined>(graphId);

  // Coordinate graph-switch reset and revision load in a single effect
  useEffect(() => {
    const graphChanged = lastGraphIdRef.current !== graphId;
    lastGraphIdRef.current = graphId;

    if (graphChanged) {
      setRevisions([]);
      setCurrentVersion(currentVersionProp ?? null);
      setFromVersion(null);
      setToVersion(null);
      setDiff(null);
      setDiffError(null);
      setListError(null);
      setActionError(null);
      setSnapshotNote('');
      setFilterScope('all');
    }

    if (!isOpen || !graphId) {
      listAbortRef.current?.abort();
      diffAbortRef.current?.abort();
      return;
    }

    setActionError(null);
    setDiff(null);
    setDiffError(null);
    void loadRevisions();

    return () => {
      listAbortRef.current?.abort();
      diffAbortRef.current?.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, graphId, loadRevisions]);

  const loadDiff = useCallback(
    async (from: number, to: number) => {
      if (!graphId) return;
      diffAbortRef.current?.abort();
      const controller = new AbortController();
      diffAbortRef.current = controller;
      const seq = ++diffSeqRef.current;

      setDiffLoading(true);
      setDiffError(null);

      try {
        const res = await getOrchestrationRevisionDiff(
          graphId,
          { from, to },
          { signal: controller.signal, skipGlobalToast: true },
        );
        if (seq !== diffSeqRef.current) return;
        setDiff(res);
      } catch (err) {
        if (seq !== diffSeqRef.current || isAbortError(err)) return;
        setDiff(null);
        setDiffError(err);
      } finally {
        if (seq === diffSeqRef.current) {
          setDiffLoading(false);
        }
      }
    },
    [graphId],
  );

  useEffect(() => {
    if (!isOpen || !graphId) return;
    if (fromVersion === null || toVersion === null) {
      setDiff(null);
      setDiffError(null);
      return;
    }
    if (fromVersion === toVersion) {
      diffAbortRef.current?.abort();
      setDiff(null);
      setDiffError(null);
      setDiffLoading(false);
      return;
    }
    void loadDiff(fromVersion, toVersion);
  }, [isOpen, graphId, fromVersion, toVersion, loadDiff]);

  const handleSaveSnapshot = async () => {
    if (!graphId || savingSnapshot) return;
    setSavingSnapshot(true);
    setActionError(null);
    const trimmedNote = snapshotNote.trim();
    const prevLatestVersion = sortedRevisions[0]?.version ?? null;

    try {
      const created = await createOrchestrationRevisionSnapshot(
        graphId,
        trimmedNote ? { changeNote: trimmedNote } : undefined,
        { skipGlobalToast: true },
      );
      setSnapshotNote('');
      message.success(copy.snapshotSuccess(created.version));
      onSnapshotCreated?.(created);
      await loadRevisions({
        from:
          prevLatestVersion !== null && prevLatestVersion !== created.version
            ? prevLatestVersion
            : created.version,
        to: created.version,
      });
    } catch (err) {
      const errText = getErrMsg(err, copy.snapshotFailed);
      setActionError(errText);
      message.error(errText);
    } finally {
      setSavingSnapshot(false);
    }
  };

  const handleRollback = async (targetVersion: number, changeNote?: string) => {
    if (!graphId || rollingBackVersion !== null) return;
    setRollingBackVersion(targetVersion);
    setActionError(null);

    try {
      const result = await rollbackOrchestrationRevision(
        graphId,
        targetVersion,
        changeNote ? { changeNote } : undefined,
        { skipGlobalToast: true },
      );
      message.success(
        copy.rollbackSuccess(
          result.rolledBackToVersion,
          result.newVersion,
          result.restoredNodeCount,
          result.restoredEdgeCount,
        ),
      );
      setCurrentVersion(result.newVersion);
      onRolledBack?.(result);
      await loadRevisions({
        from: result.previousVersion,
        to: result.newVersion,
      });
    } catch (err) {
      const errText = getErrMsg(err, copy.rollbackFailed);
      setActionError(errText);
      message.error(errText);
    } finally {
      setRollingBackVersion(null);
    }
  };

  const handleSwapVersions = () => {
    if (fromVersion === null || toVersion === null) return;
    setFromVersion(toVersion);
    setToVersion(fromVersion);
  };

  const handleCompareLatestTwo = () => {
    if (sortedRevisions.length < 2) return;
    setFromVersion(sortedRevisions[1].version);
    setToVersion(sortedRevisions[0].version);
  };

  const selectOptions = useMemo(
    () =>
      sortedRevisions.map((item) => {
        const isCurrent = item.version === effectiveCurrentVersion;
        const notePreview = item.changeNote?.trim()
          ? item.changeNote.trim().slice(0, 32)
          : copy.noChangeNote;
        return {
          value: item.version,
          label: `v${item.version}${isCurrent ? ` · ${copy.currentBadge}` : ''} — ${notePreview}`,
        };
      }),
    [sortedRevisions, effectiveCurrentVersion, copy.currentBadge, copy.noChangeNote],
  );

  const sortedRiskAlerts = useMemo(() => {
    if (!diff?.riskAlerts?.length) return [];
    return [...diff.riskAlerts].sort(
      (a, b) => (SEVERITY_RANK[a.severity] ?? 9) - (SEVERITY_RANK[b.severity] ?? 9),
    );
  }, [diff]);

  const diffCounts = useMemo(() => {
    if (!diff) {
      return {
        addedNodes: 0,
        modifiedNodes: 0,
        removedNodes: 0,
        addedEdges: 0,
        modifiedEdges: 0,
        removedEdges: 0,
        totalNodes: 0,
        totalEdges: 0,
      };
    }
    const addedNodes = diff.addedNodes?.length ?? 0;
    const modifiedNodes = diff.modifiedNodes?.length ?? 0;
    const removedNodes = diff.removedNodes?.length ?? 0;
    const addedEdges = diff.addedEdges?.length ?? 0;
    const modifiedEdges = diff.modifiedEdges?.length ?? 0;
    const removedEdges = diff.removedEdges?.length ?? 0;
    return {
      addedNodes,
      modifiedNodes,
      removedNodes,
      addedEdges,
      modifiedEdges,
      removedEdges,
      totalNodes: addedNodes + modifiedNodes + removedNodes,
      totalEdges: addedEdges + modifiedEdges + removedEdges,
    };
  }, [diff]);

  const hasSemanticChanges =
    Boolean(diff?.hasChanges) || diffCounts.totalNodes > 0 || diffCounts.totalEdges > 0;

  const headerRollbackTarget = useMemo(() => {
    if (fromVersion !== null && fromVersion !== effectiveCurrentVersion) return fromVersion;
    if (toVersion !== null && toVersion !== effectiveCurrentVersion) return toVersion;
    return null;
  }, [fromVersion, toVersion, effectiveCurrentVersion]);

  const timelineItems: TimelineItem[] = useMemo(
    () =>
      sortedRevisions.map((rev) => {
        const isCurrent = rev.version === effectiveCurrentVersion;
        const isBase = rev.version === fromVersion;
        const isTarget = rev.version === toVersion;
        const isHighlighted = isBase || isTarget;

        return {
          key: rev.id,
          color: isCurrent ? 'blue' : isHighlighted ? 'green' : 'gray',
          content: (
            <div
              data-testid={`orch-rev-item-v${rev.version}`}
              style={{
                padding: '10px 12px',
                borderRadius: token.borderRadius,
                background: isHighlighted ? token.colorPrimaryBg : token.colorBgContainer,
                border: `1px solid ${
                  isHighlighted ? token.colorPrimaryBorder : token.colorBorderSecondary
                }`,
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
                transition: 'border-color 150ms ease, background-color 150ms ease',
              }}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 6,
                  flexWrap: 'wrap',
                }}
              >
                <Space size={6} wrap align="center">
                  <Tag
                    color={isCurrent ? 'blue' : 'default'}
                    style={{
                      marginInlineEnd: 0,
                      fontFamily: FONT_STACKS.mono,
                      fontWeight: 600,
                    }}
                  >
                    v{rev.version}
                  </Tag>
                  {isCurrent ? (
                    <Tag color="processing" style={{ marginInlineEnd: 0, fontSize: 11 }}>
                      {copy.currentBadge}
                    </Tag>
                  ) : null}
                  {isBase ? (
                    <Tag color="purple" style={{ marginInlineEnd: 0, fontSize: 11 }}>
                      {copy.baseRoleBadge}
                    </Tag>
                  ) : null}
                  {isTarget ? (
                    <Tag color="cyan" style={{ marginInlineEnd: 0, fontSize: 11 }}>
                      {copy.targetRoleBadge}
                    </Tag>
                  ) : null}
                </Space>

                {!isCurrent ? (
                  <RollbackConfirmAction
                    version={rev.version}
                    busy={rollingBackVersion === rev.version}
                    copy={copy}
                    label={copy.rollbackBtn}
                    testId={`orch-rev-rollback-btn-v${rev.version}`}
                    onConfirm={handleRollback}
                  />
                ) : null}
              </div>

              <Paragraph
                style={{
                  margin: 0,
                  fontSize: 12,
                  color: rev.changeNote ? token.colorText : token.colorTextTertiary,
                }}
                ellipsis={{ rows: 2, tooltip: rev.changeNote ?? undefined }}
              >
                {rev.changeNote?.trim() || copy.noChangeNote}
              </Paragraph>

              <Space size={10} wrap style={{ fontSize: 11, color: token.colorTextSecondary }}>
                <span>
                  <ApartmentOutlined style={{ marginInlineEnd: 4 }} />
                  {copy.topologyCounts(rev.nodeCount, rev.edgeCount)}
                </span>
                <span>
                  <UserOutlined style={{ marginInlineEnd: 4 }} />
                  {rev.actorUserId != null ? copy.actorUser(rev.actorUserId) : copy.actorSystem}
                </span>
              </Space>

              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 6,
                  flexWrap: 'wrap',
                }}
              >
                <Text type="secondary" style={{ fontSize: 11 }}>
                  <ClockCircleOutlined style={{ marginInlineEnd: 4 }} />
                  {formatDateTime(rev.createdAt)}
                </Text>

                {sortedRevisions.length >= 2 ? (
                  <Space size={4}>
                    <Button
                      size="small"
                      type={isBase ? 'primary' : 'text'}
                      ghost={isBase}
                      onClick={() => setFromVersion(rev.version)}
                      data-testid={`orch-rev-set-base-v${rev.version}`}
                    >
                      {copy.setAsBaseBtn}
                    </Button>
                    <Button
                      size="small"
                      type={isTarget ? 'primary' : 'text'}
                      ghost={isTarget}
                      onClick={() => setToVersion(rev.version)}
                      data-testid={`orch-rev-set-target-v${rev.version}`}
                    >
                      {copy.setAsTargetBtn}
                    </Button>
                  </Space>
                ) : null}
              </div>
            </div>
          ),
        };
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      sortedRevisions,
      effectiveCurrentVersion,
      fromVersion,
      toVersion,
      rollingBackVersion,
      copy,
      token,
    ],
  );

  const showNodes = filterScope === 'all' || filterScope === 'nodes';
  const showEdges = filterScope === 'all' || filterScope === 'edges';

  const renderNodeKindBadge = (kind?: string) => {
    if (!kind) return null;
    const label = copy.nodeKindLabels[kind] ?? kind;
    const isApproval = kind === 'human_approval';
    return (
      <Tag color={isApproval ? 'volcano' : 'geekblue'} style={{ marginInlineEnd: 0, fontSize: 11 }}>
        {label}
      </Tag>
    );
  };

  return (
    <Drawer
      open={isOpen}
      onClose={onClose}
      size={1040}
      destroyOnHidden
      data-testid="orch-revision-diff-drawer"
      title={
        <Space size={8} wrap align="center">
          <HistoryOutlined style={{ color: token.colorPrimary }} />
          <span>{copy.drawerTitle}</span>
          {graphName ? (
            <Text type="secondary" style={{ fontWeight: 400, fontSize: 13 }}>
              · {graphName}
            </Text>
          ) : null}
          {effectiveCurrentVersion !== null ? (
            <Tag
              color="blue"
              style={{
                marginInlineEnd: 0,
                fontFamily: FONT_STACKS.mono,
                fontWeight: 500,
              }}
              data-testid="orch-rev-current-version"
            >
              {copy.currentVersionTag(effectiveCurrentVersion)}
            </Tag>
          ) : null}
        </Space>
      }
      extra={
        <Button
          size="small"
          icon={<ReloadOutlined />}
          loading={listLoading}
          onClick={() => void loadRevisions()}
          data-testid="orch-rev-refresh-btn"
        >
          {copy.refreshBtn}
        </Button>
      }
      styles={{
        body: {
          padding: 16,
          background: token.colorBgLayout,
        },
      }}
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        {/* Action error banner */}
        {actionError ? (
          <Alert
            type="error"
            showIcon
            closable
            onClose={() => setActionError(null)}
            title={actionError}
            data-testid="orch-rev-action-error"
          />
        ) : null}

        {/* Top snapshot creation strip */}
        <div
          style={{
            padding: '12px 14px',
            borderRadius: token.borderRadiusLG,
            background: token.colorBgContainer,
            border: `1px solid ${token.colorBorderSecondary}`,
            display: 'flex',
            alignItems: 'center',
            gap: 10,
            flexWrap: 'wrap',
          }}
        >
          <Input
            value={snapshotNote}
            onChange={(event) => setSnapshotNote(event.target.value)}
            placeholder={copy.snapshotInputPlaceholder}
            maxLength={240}
            style={{ flex: '1 1 280px', minWidth: 200 }}
            onPressEnter={() => void handleSaveSnapshot()}
            data-testid="orch-rev-snapshot-note-input"
          />
          <Button
            type="primary"
            icon={<CameraOutlined />}
            loading={savingSnapshot}
            onClick={() => void handleSaveSnapshot()}
            data-testid="orch-rev-save-snapshot-btn"
          >
            {copy.saveSnapshotBtn}
          </Button>
        </div>

        {/* Main 2-column responsive layout: Timeline (left) + Semantic Diff (right) */}
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'flex-start',
            gap: 16,
          }}
        >
          {/* Left Panel: Revision History Timeline */}
          <section
            data-testid="orch-rev-timeline-panel"
            style={{
              flex: '0 1 320px',
              minWidth: 270,
              padding: 14,
              borderRadius: token.borderRadiusLG,
              background: token.colorBgContainer,
              border: `1px solid ${token.colorBorderSecondary}`,
              display: 'flex',
              flexDirection: 'column',
              gap: 12,
            }}
          >
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
              }}
            >
              <Text strong style={{ fontSize: 14 }}>
                {copy.timelineTitle}
              </Text>
              <Tag style={{ marginInlineEnd: 0, fontSize: 11 }}>
                {copy.totalRevisions(sortedRevisions.length)}
              </Tag>
            </div>

            {listError ? (
              <StateError
                error={listError}
                title={copy.listLoadErrorTitle}
                onRetry={() => void loadRevisions()}
              />
            ) : listLoading && sortedRevisions.length === 0 ? (
              <Skeleton active paragraph={{ rows: 6 }} />
            ) : sortedRevisions.length === 0 ? (
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description={
                  <Space orientation="vertical" size={4}>
                    <Text strong>{copy.timelineEmptyTitle}</Text>
                    <Text type="secondary" style={{ fontSize: 12 }}>
                      {copy.timelineEmptyDesc}
                    </Text>
                  </Space>
                }
              >
                <Button
                  type="primary"
                  size="small"
                  icon={<CameraOutlined />}
                  loading={savingSnapshot}
                  onClick={() => void handleSaveSnapshot()}
                  data-testid="orch-rev-empty-snapshot-btn"
                >
                  {copy.createFirstSnapshotBtn}
                </Button>
              </Empty>
            ) : (
              <div style={{ maxHeight: 'calc(100vh - 280px)', overflowY: 'auto', paddingInlineEnd: 4 }}>
                <Timeline items={timelineItems} />
              </div>
            )}
          </section>

          {/* Right Panel: Semantic Graph Diff View */}
          <section
            data-testid="orch-rev-diff-panel"
            style={{
              flex: '1 1 520px',
              minWidth: 0,
              display: 'flex',
              flexDirection: 'column',
              gap: 12,
            }}
          >
            {/* Version A / B selector bar */}
            <div
              style={{
                padding: 14,
                borderRadius: token.borderRadiusLG,
                background: token.colorBgContainer,
                border: `1px solid ${token.colorBorderSecondary}`,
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
                <Space size={6} align="center">
                  <DiffOutlined style={{ color: token.colorPrimary }} />
                  <Text strong style={{ fontSize: 14 }}>
                    {copy.compareBarTitle}
                  </Text>
                </Space>

                <Space size={8} wrap>
                  {sortedRevisions.length >= 2 ? (
                    <Button
                      size="small"
                      onClick={handleCompareLatestTwo}
                      data-testid="orch-rev-compare-latest-btn"
                    >
                      {copy.compareLatestBtn}
                    </Button>
                  ) : null}
                  {headerRollbackTarget !== null ? (
                    <RollbackConfirmAction
                      version={headerRollbackTarget}
                      busy={rollingBackVersion === headerRollbackTarget}
                      copy={copy}
                      label={copy.rollbackToVersionBtn(headerRollbackTarget)}
                      type="default"
                      testId="orch-rev-header-rollback-btn"
                      onConfirm={handleRollback}
                    />
                  ) : null}
                </Space>
              </div>

              <div
                style={{
                  display: 'flex',
                  alignItems: 'flex-end',
                  gap: 8,
                  flexWrap: 'wrap',
                }}
              >
                <div style={{ flex: '1 1 200px', minWidth: 160 }}>
                  <Text
                    type="secondary"
                    style={{ display: 'block', fontSize: 12, marginBottom: 4 }}
                  >
                    {copy.baseVersionLabel}
                  </Text>
                  <Select
                    style={{ width: '100%' }}
                    value={fromVersion ?? undefined}
                    options={selectOptions}
                    placeholder={copy.selectVersionPlaceholder}
                    disabled={sortedRevisions.length === 0}
                    onChange={(val) => setFromVersion(val)}
                    data-testid="orch-rev-from-select"
                  />
                </div>

                <Tooltip title={copy.swapVersionsTip}>
                  <Button
                    icon={<SwapOutlined />}
                    onClick={handleSwapVersions}
                    disabled={fromVersion === null || toVersion === null}
                    aria-label={copy.swapVersionsTip}
                    data-testid="orch-rev-swap-btn"
                  />
                </Tooltip>

                <div style={{ flex: '1 1 200px', minWidth: 160 }}>
                  <Text
                    type="secondary"
                    style={{ display: 'block', fontSize: 12, marginBottom: 4 }}
                  >
                    {copy.targetVersionLabel}
                  </Text>
                  <Select
                    style={{ width: '100%' }}
                    value={toVersion ?? undefined}
                    options={selectOptions}
                    placeholder={copy.selectVersionPlaceholder}
                    disabled={sortedRevisions.length === 0}
                    onChange={(val) => setToVersion(val)}
                    data-testid="orch-rev-to-select"
                  />
                </div>
              </div>
            </div>

            {/* Diff body states */}
            {sortedRevisions.length < 2 && !listLoading ? (
              <div
                style={{
                  padding: 24,
                  borderRadius: token.borderRadiusLG,
                  background: token.colorBgContainer,
                  border: `1px solid ${token.colorBorderSecondary}`,
                }}
                data-testid="orch-rev-need-two"
              >
                <Empty
                  image={Empty.PRESENTED_IMAGE_SIMPLE}
                  description={
                    <Space orientation="vertical" size={4}>
                      <Text strong>{copy.needTwoRevisionsTitle}</Text>
                      <Text type="secondary" style={{ fontSize: 12 }}>
                        {copy.needTwoRevisionsDesc}
                      </Text>
                    </Space>
                  }
                />
              </div>
            ) : fromVersion !== null && toVersion !== null && fromVersion === toVersion ? (
              <Alert
                type="info"
                showIcon
                title={copy.sameVersionTitle(fromVersion)}
                description={copy.sameVersionDesc}
                data-testid="orch-rev-same-version"
              />
            ) : diffError ? (
              <div
                style={{
                  padding: 14,
                  borderRadius: token.borderRadiusLG,
                  background: token.colorBgContainer,
                  border: `1px solid ${token.colorBorderSecondary}`,
                }}
              >
                <StateError
                  error={diffError}
                  title={copy.diffLoadErrorTitle}
                  onRetry={() => {
                    if (fromVersion !== null && toVersion !== null) {
                      void loadDiff(fromVersion, toVersion);
                    }
                  }}
                />
              </div>
            ) : diffLoading ? (
              <div
                style={{
                  padding: 40,
                  borderRadius: token.borderRadiusLG,
                  background: token.colorBgContainer,
                  border: `1px solid ${token.colorBorderSecondary}`,
                  textAlign: 'center',
                }}
                data-testid="orch-rev-diff-loading"
              >
                <Spin />
              </div>
            ) : diff ? (
              <>
                {/* Governance / safety risk alerts */}
                {sortedRiskAlerts.length > 0 ? (
                  <div
                    data-testid="orch-rev-risk-alerts"
                    style={{ display: 'flex', flexDirection: 'column', gap: 8 }}
                  >
                    <Text strong style={{ fontSize: 13 }}>
                      {copy.riskAlertsTitle(sortedRiskAlerts.length)}
                    </Text>
                    {sortedRiskAlerts.map((alert, idx) => {
                      const alertType =
                        alert.severity === 'high'
                          ? 'error'
                          : alert.severity === 'medium'
                            ? 'warning'
                            : 'info';
                      const severityIcon =
                        alert.severity === 'high' ? (
                          <ExclamationCircleFilled />
                        ) : alert.severity === 'medium' ? (
                          <WarningFilled />
                        ) : (
                          <InfoCircleFilled />
                        );
                      return (
                        <Alert
                          key={`${alert.code}-${idx}`}
                          type={alertType}
                          showIcon
                          icon={severityIcon}
                          data-testid={`orch-rev-risk-${alert.severity}-${alert.code}`}
                          title={
                            <Space size={6} wrap align="center">
                              <Tag
                                color={
                                  alert.severity === 'high'
                                    ? 'red'
                                    : alert.severity === 'medium'
                                      ? 'orange'
                                      : 'blue'
                                }
                                style={{ marginInlineEnd: 0, fontSize: 11 }}
                              >
                                {copy.riskSeverityLabel[alert.severity]}
                              </Tag>
                              <span>{lang === 'en' ? alert.messageEn : alert.messageZh}</span>
                              <Text
                                type="secondary"
                                style={{ fontFamily: FONT_STACKS.mono, fontSize: 11 }}
                              >
                                [{alert.code}]
                              </Text>
                            </Space>
                          }
                        />
                      );
                    })}
                  </div>
                ) : null}

                {/* Summary strip + scope filter */}
                <div
                  style={{
                    padding: '10px 14px',
                    borderRadius: token.borderRadiusLG,
                    background: token.colorBgContainer,
                    border: `1px solid ${token.colorBorderSecondary}`,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 10,
                    flexWrap: 'wrap',
                  }}
                >
                  <Space size={12} wrap>
                    <Space size={6}>
                      <Text type="secondary" style={{ fontSize: 12 }}>
                        {copy.summaryNodesLabel}
                      </Text>
                      <Tag color="green" style={{ marginInlineEnd: 0 }}>
                        +{diffCounts.addedNodes}
                      </Tag>
                      <Tag color="gold" style={{ marginInlineEnd: 0 }}>
                        ~{diffCounts.modifiedNodes}
                      </Tag>
                      <Tag color="red" style={{ marginInlineEnd: 0 }}>
                        -{diffCounts.removedNodes}
                      </Tag>
                    </Space>
                    <Space size={6}>
                      <Text type="secondary" style={{ fontSize: 12 }}>
                        {copy.summaryEdgesLabel}
                      </Text>
                      <Tag color="green" style={{ marginInlineEnd: 0 }}>
                        +{diffCounts.addedEdges}
                      </Tag>
                      <Tag color="gold" style={{ marginInlineEnd: 0 }}>
                        ~{diffCounts.modifiedEdges}
                      </Tag>
                      <Tag color="red" style={{ marginInlineEnd: 0 }}>
                        -{diffCounts.removedEdges}
                      </Tag>
                    </Space>
                  </Space>

                  <Segmented
                    size="small"
                    value={filterScope}
                    onChange={(val) => setFilterScope(val as OrchestrationDiffFilterScope)}
                    options={[
                      { label: copy.filterAll, value: 'all' },
                      { label: copy.filterNodes, value: 'nodes' },
                      { label: copy.filterEdges, value: 'edges' },
                    ]}
                    data-testid="orch-rev-diff-filter"
                  />
                </div>

                {!hasSemanticChanges ? (
                  <Alert
                    type="success"
                    showIcon
                    icon={<CheckCircleOutlined />}
                    title={copy.noDiffTitle(diff.fromVersion, diff.toVersion)}
                    description={copy.noDiffDesc}
                    data-testid="orch-rev-no-changes"
                  />
                ) : (
                  <>
                    {/* Semantic Node Diff Cards */}
                    {showNodes ? (
                      <div
                        data-testid="orch-rev-nodes-section"
                        style={{
                          padding: 14,
                          borderRadius: token.borderRadiusLG,
                          background: token.colorBgContainer,
                          border: `1px solid ${token.colorBorderSecondary}`,
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 10,
                        }}
                      >
                        <Space size={8} align="center">
                          <ApartmentOutlined style={{ color: token.colorPrimary }} />
                          <Text strong style={{ fontSize: 14 }}>
                            {copy.nodeSectionTitle}
                          </Text>
                          <Badge count={diffCounts.totalNodes} showZero color={token.colorPrimary} />
                        </Space>

                        {diffCounts.totalNodes === 0 ? (
                          <Text type="secondary" style={{ fontSize: 12 }}>
                            {copy.noNodeChanges}
                          </Text>
                        ) : (
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                            {/* Added nodes */}
                            {diff.addedNodes.map((node) => (
                              <div
                                key={`add-node-${node.nodeKey}`}
                                data-testid={`orch-diff-node-added-${node.nodeKey}`}
                                style={{
                                  padding: '10px 12px',
                                  borderRadius: token.borderRadius,
                                  background: token.colorSuccessBg,
                                  border: `1px solid ${token.colorSuccessBorder}`,
                                  borderLeft: `4px solid ${token.colorSuccess}`,
                                  display: 'flex',
                                  flexDirection: 'column',
                                  gap: 8,
                                }}
                              >
                                <Space size={8} wrap align="center">
                                  <Tag
                                    icon={<PlusCircleOutlined />}
                                    color="green"
                                    style={{ marginInlineEnd: 0 }}
                                  >
                                    {copy.addedNodeBadge}
                                  </Tag>
                                  <Text strong style={{ fontFamily: FONT_STACKS.mono, fontSize: 13 }}>
                                    {node.nodeKey}
                                  </Text>
                                  {node.label ? <Text>{node.label}</Text> : null}
                                  {renderNodeKindBadge(node.kind)}
                                </Space>
                                {hasNonEmptyValue(node.config) ? (
                                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                                    <Text type="secondary" style={{ fontSize: 11 }}>
                                      {copy.nodeConfigLabel}
                                    </Text>
                                    <ValueChip value={node.config} tone="neutral" copy={copy} />
                                  </div>
                                ) : null}
                              </div>
                            ))}

                            {/* Modified nodes */}
                            {diff.modifiedNodes.map((node) => (
                              <div
                                key={`mod-node-${node.nodeKey}`}
                                data-testid={`orch-diff-node-modified-${node.nodeKey}`}
                                style={{
                                  padding: '10px 12px',
                                  borderRadius: token.borderRadius,
                                  background: token.colorWarningBg,
                                  border: `1px solid ${token.colorWarningBorder}`,
                                  borderLeft: `4px solid ${token.colorWarning}`,
                                  display: 'flex',
                                  flexDirection: 'column',
                                  gap: 8,
                                }}
                              >
                                <Space size={8} wrap align="center">
                                  <Tag
                                    icon={<DiffOutlined />}
                                    color="gold"
                                    style={{ marginInlineEnd: 0 }}
                                  >
                                    {copy.modifiedNodeBadge}
                                  </Tag>
                                  <Text strong style={{ fontFamily: FONT_STACKS.mono, fontSize: 13 }}>
                                    {node.nodeKey}
                                  </Text>
                                  {node.label ? <Text>{node.label}</Text> : null}
                                </Space>
                                <FieldChangeList
                                  changes={node.fieldChanges}
                                  copy={copy}
                                  testIdPrefix={`orch-diff-node-${node.nodeKey}`}
                                />
                              </div>
                            ))}

                            {/* Removed nodes */}
                            {diff.removedNodes.map((node) => (
                              <div
                                key={`rem-node-${node.nodeKey}`}
                                data-testid={`orch-diff-node-removed-${node.nodeKey}`}
                                style={{
                                  padding: '10px 12px',
                                  borderRadius: token.borderRadius,
                                  background: token.colorErrorBg,
                                  border: `1px solid ${token.colorErrorBorder}`,
                                  borderLeft: `4px solid ${token.colorError}`,
                                  display: 'flex',
                                  flexDirection: 'column',
                                  gap: 8,
                                }}
                              >
                                <Space size={8} wrap align="center">
                                  <Tag
                                    icon={<MinusCircleOutlined />}
                                    color="red"
                                    style={{ marginInlineEnd: 0 }}
                                  >
                                    {copy.removedNodeBadge}
                                  </Tag>
                                  <Text
                                    strong
                                    delete
                                    style={{ fontFamily: FONT_STACKS.mono, fontSize: 13 }}
                                  >
                                    {node.nodeKey}
                                  </Text>
                                  {node.label ? <Text delete>{node.label}</Text> : null}
                                  {renderNodeKindBadge(node.kind)}
                                </Space>
                                {hasNonEmptyValue(node.config) ? (
                                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                                    <Text type="secondary" style={{ fontSize: 11 }}>
                                      {copy.nodeConfigLabel}
                                    </Text>
                                    <ValueChip
                                      value={node.config}
                                      tone="neutral"
                                      strikethrough
                                      copy={copy}
                                    />
                                  </div>
                                ) : null}
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    ) : null}

                    {/* Semantic Edge Diff Cards */}
                    {showEdges ? (
                      <div
                        data-testid="orch-rev-edges-section"
                        style={{
                          padding: 14,
                          borderRadius: token.borderRadiusLG,
                          background: token.colorBgContainer,
                          border: `1px solid ${token.colorBorderSecondary}`,
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 10,
                        }}
                      >
                        <Space size={8} align="center">
                          <BranchesOutlined style={{ color: token.colorPrimary }} />
                          <Text strong style={{ fontSize: 14 }}>
                            {copy.edgeSectionTitle}
                          </Text>
                          <Badge count={diffCounts.totalEdges} showZero color={token.colorPrimary} />
                        </Space>

                        {diffCounts.totalEdges === 0 ? (
                          <Text type="secondary" style={{ fontSize: 12 }}>
                            {copy.noEdgeChanges}
                          </Text>
                        ) : (
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                            {/* Added edges */}
                            {diff.addedEdges.map((edge) => (
                              <div
                                key={`add-edge-${edge.edgeKey}`}
                                data-testid={`orch-diff-edge-added-${edge.edgeKey}`}
                                style={{
                                  padding: '10px 12px',
                                  borderRadius: token.borderRadius,
                                  background: token.colorSuccessBg,
                                  border: `1px solid ${token.colorSuccessBorder}`,
                                  borderLeft: `4px solid ${token.colorSuccess}`,
                                  display: 'flex',
                                  flexDirection: 'column',
                                  gap: 8,
                                }}
                              >
                                <Space size={6} wrap align="center">
                                  <Tag
                                    icon={<PlusCircleOutlined />}
                                    color="green"
                                    style={{ marginInlineEnd: 0 }}
                                  >
                                    {copy.addedEdgeBadge}
                                  </Tag>
                                  <Tag
                                    style={{ marginInlineEnd: 0, fontFamily: FONT_STACKS.mono }}
                                  >
                                    {edge.fromNodeKey}
                                  </Tag>
                                  <ArrowRightOutlined style={{ fontSize: 11 }} />
                                  <Tag
                                    style={{ marginInlineEnd: 0, fontFamily: FONT_STACKS.mono }}
                                  >
                                    {edge.toNodeKey}
                                  </Tag>
                                  <Text
                                    type="secondary"
                                    style={{ fontFamily: FONT_STACKS.mono, fontSize: 11 }}
                                  >
                                    {edge.edgeKey}
                                  </Text>
                                </Space>

                                {hasNonEmptyValue(edge.condition) ? (
                                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                                    <Text type="secondary" style={{ fontSize: 11 }}>
                                      {copy.edgeConditionLabel}
                                    </Text>
                                    <ValueChip value={edge.condition} tone="after" copy={copy} />
                                  </div>
                                ) : null}

                                {hasNonEmptyValue(edge.inputMapping) ? (
                                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                                    <Text type="secondary" style={{ fontSize: 11 }}>
                                      {copy.edgeInputMappingLabel}
                                    </Text>
                                    <ValueChip value={edge.inputMapping} tone="after" copy={copy} />
                                  </div>
                                ) : null}
                              </div>
                            ))}

                            {/* Modified edges */}
                            {diff.modifiedEdges.map((edge) => {
                              const endpoints = resolveEdgeEndpoints(edge);
                              return (
                                <div
                                  key={`mod-edge-${edge.edgeKey}`}
                                  data-testid={`orch-diff-edge-modified-${edge.edgeKey}`}
                                  style={{
                                    padding: '10px 12px',
                                    borderRadius: token.borderRadius,
                                    background: token.colorWarningBg,
                                    border: `1px solid ${token.colorWarningBorder}`,
                                    borderLeft: `4px solid ${token.colorWarning}`,
                                    display: 'flex',
                                    flexDirection: 'column',
                                    gap: 8,
                                  }}
                                >
                                  <Space size={6} wrap align="center">
                                    <Tag
                                      icon={<DiffOutlined />}
                                      color="gold"
                                      style={{ marginInlineEnd: 0 }}
                                    >
                                      {copy.modifiedEdgeBadge}
                                    </Tag>
                                    {endpoints.from && endpoints.to ? (
                                      <>
                                        <Tag
                                          style={{
                                            marginInlineEnd: 0,
                                            fontFamily: FONT_STACKS.mono,
                                          }}
                                        >
                                          {endpoints.from}
                                        </Tag>
                                        <ArrowRightOutlined style={{ fontSize: 11 }} />
                                        <Tag
                                          style={{
                                            marginInlineEnd: 0,
                                            fontFamily: FONT_STACKS.mono,
                                          }}
                                        >
                                          {endpoints.to}
                                        </Tag>
                                      </>
                                    ) : (
                                      <Text
                                        strong
                                        style={{ fontFamily: FONT_STACKS.mono, fontSize: 13 }}
                                      >
                                        {edge.edgeKey}
                                      </Text>
                                    )}
                                    {endpoints.from && endpoints.to ? (
                                      <Text
                                        type="secondary"
                                        style={{ fontFamily: FONT_STACKS.mono, fontSize: 11 }}
                                      >
                                        {edge.edgeKey}
                                      </Text>
                                    ) : null}
                                  </Space>
                                  <FieldChangeList
                                    changes={edge.fieldChanges}
                                    copy={copy}
                                    testIdPrefix={`orch-diff-edge-${edge.edgeKey}`}
                                  />
                                </div>
                              );
                            })}

                            {/* Removed edges */}
                            {diff.removedEdges.map((edge) => (
                              <div
                                key={`rem-edge-${edge.edgeKey}`}
                                data-testid={`orch-diff-edge-removed-${edge.edgeKey}`}
                                style={{
                                  padding: '10px 12px',
                                  borderRadius: token.borderRadius,
                                  background: token.colorErrorBg,
                                  border: `1px solid ${token.colorErrorBorder}`,
                                  borderLeft: `4px solid ${token.colorError}`,
                                  display: 'flex',
                                  flexDirection: 'column',
                                  gap: 8,
                                }}
                              >
                                <Space size={6} wrap align="center">
                                  <Tag
                                    icon={<MinusCircleOutlined />}
                                    color="red"
                                    style={{ marginInlineEnd: 0 }}
                                  >
                                    {copy.removedEdgeBadge}
                                  </Tag>
                                  <Tag
                                    style={{
                                      marginInlineEnd: 0,
                                      fontFamily: FONT_STACKS.mono,
                                      textDecoration: 'line-through',
                                    }}
                                  >
                                    {edge.fromNodeKey}
                                  </Tag>
                                  <ArrowRightOutlined style={{ fontSize: 11 }} />
                                  <Tag
                                    style={{
                                      marginInlineEnd: 0,
                                      fontFamily: FONT_STACKS.mono,
                                      textDecoration: 'line-through',
                                    }}
                                  >
                                    {edge.toNodeKey}
                                  </Tag>
                                  <Text
                                    type="secondary"
                                    delete
                                    style={{ fontFamily: FONT_STACKS.mono, fontSize: 11 }}
                                  >
                                    {edge.edgeKey}
                                  </Text>
                                </Space>

                                {hasNonEmptyValue(edge.condition) ? (
                                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                                    <Text type="secondary" style={{ fontSize: 11 }}>
                                      {copy.edgeConditionLabel}
                                    </Text>
                                    <ValueChip
                                      value={edge.condition}
                                      tone="before"
                                      strikethrough
                                      copy={copy}
                                    />
                                  </div>
                                ) : null}

                                {hasNonEmptyValue(edge.inputMapping) ? (
                                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                                    <Text type="secondary" style={{ fontSize: 11 }}>
                                      {copy.edgeInputMappingLabel}
                                    </Text>
                                    <ValueChip
                                      value={edge.inputMapping}
                                      tone="before"
                                      strikethrough
                                      copy={copy}
                                    />
                                  </div>
                                ) : null}
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    ) : null}
                  </>
                )}
              </>
            ) : null}
          </section>
        </div>
      </div>
    </Drawer>
  );
}

export default OrchestrationRevisionDiffDrawer;
