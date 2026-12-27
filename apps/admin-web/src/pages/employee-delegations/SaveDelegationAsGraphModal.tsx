// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1914 > 900、SaveDelegationAsGraphModal@L895 函数体 1179 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Badge,
  Button,
  Card,
  Descriptions,
  Divider,
  Empty,
  Form,
  Input,
  Modal,
  Result,
  Select,
  Space,
  Tabs,
  Tag,
  Tooltip,
  Typography,
  theme,
} from 'antd';
import {
  ApartmentOutlined,
  ArrowDownOutlined,
  ArrowRightOutlined,
  BranchesOutlined,
  CheckCircleOutlined,
  CodeOutlined,
  DownOutlined,
  EditOutlined,
  FileTextOutlined,
  LinkOutlined,
  NodeIndexOutlined,
  PaperClipOutlined,
  ReloadOutlined,
  SaveOutlined,
  UpOutlined,
  UserOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import {
  GRAPH_DESCRIPTION_MAX_LENGTH,
  GRAPH_NAME_MAX_LENGTH,
  MAX_DELIVERABLE_IDS,
  MAX_DELIVERABLE_ID_LENGTH,
  MAX_STRUCTURED_CONTEXT_BYTES,
  attachDelegationHandoff,
  formatByteSize,
  isValidUuidShape,
  normalizeDeliverableIdsInput,
  parseStructuredContextJson,
  previewDelegationGraph,
  saveDelegationChainAsGraph,
  summarizePromptTemplate,
  type DelegationChainStepSummary,
  type DelegationGraphEdgePreview,
  type DelegationGraphNodePreview,
  type DelegationGraphPreview,
  type DelegationHandoffState,
  type SavedDelegationGraph,
} from '../../api/delegationHandoff';
import LoadingState from '../../components/LoadingState';
import StateError from '../../components/StateError';
import { isAdminUser, useAuthStore } from '../../store/auth';
import { showApiError } from '../../utils/error';
import { useRaceGuard } from '../../utils/raceGuard';
import { message } from '../../utils/toast';
import { statusTagColor } from './statusMeta';
import type { DelegationStatus } from './types';
import '../../i18n';

const { Paragraph, Text } = Typography;

const MONO_FONT =
  "'Fira Code', ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace";

const ORCHESTRATION_GRAPHS_ROUTE = '/orchestration-graphs';

// ─── 内置中英双语词典（自适应全局 i18n.language，不侵入共享 locale 文件）──────

const ZH_TEXT = {
  modalTitle: '将委派链固化为多数字员工编排图',
  modalSubtitle: '预览跨员工委派拓扑、补充交接交付物，并一键保存为可复用编排模板',

  // Tab 标签
  tabPreviewAndSave: '编排图拓扑预览与固化',
  tabHandoffDeliverables: '交接交付物与上下文',

  // 加载与异常
  loadingPreview: '正在解析委派链拓扑结构…',
  previewErrorTitle: '加载委派链编排图预览失败',
  emptyRoot: '未指定有效的委派链，请选择一条委派记录后重试',
  emptyTopology: '当前委派链暂无可映射的数字员工节点',
  refreshPreview: '刷新预览',

  // 已固化横幅
  alreadySavedTitle: '该委派链已固化为编排图模板',
  alreadySavedDesc:
    '编排图 ID：{{graphId}}。重复触发固化操作会自动保持幂等，不会创建重复编排图。',
  openSavedGraphDetail: '查看该编排图',
  goToOrchestrationGraphs: '前往编排图列表',
  alreadySavedFormHint:
    '该委派链已关联至编排图 {{graphId}}，无需重复创建；可直接前往编排图页面查看或运行模板。',
  alreadySavedFormHintNonAdmin:
    '该委派链已关联至编排图 {{graphId}}，无需重复创建；编排图管理页仅管理员可访问，请复制上方编排图 ID 交由管理员查看或运行。',
  nonAdminOrchestrationHint:
    '编排图列表与详情页仅管理员可访问，请复制编排图 ID 交由管理员查看、编辑或运行该模板。',
  nonAdminResultHintTitle: '编排图已保存（编排图页面仅管理员可访问）',
  nonAdminResultHintDesc:
    '当前账号无权直接访问编排图列表或详情页，请复制下方编排图 ID 交由管理员查看或运行该模板。',

  // 统计条
  statNodes: '员工节点',
  statEdges: '交接边',
  statDelegations: '委派步骤',
  statDeliverables: '关联交付物',
  unitCount: '{{count}}',

  // 拓扑卡片流
  topologyCardTitle: '委派链拓扑预览',
  topologyCardHint: '按委派步骤自动映射为数字员工编排节点与上游交接边',
  flowOverviewLabel: '协作链路：',
  branchHint: '含 {{count}} 处并行/分支委派',
  stepBadge: '步骤 {{order}}',
  roleInitiator: '流程起点 · 发起员工',
  roleDelegatee: '承接员工',
  nodeTypeEmployee: '员工节点',
  promptSummaryLabel: '节点 Prompt 模板摘要',
  expandPrompt: '展开完整 Prompt',
  collapsePrompt: '收起',
  handoffEdgeLabel: '交接边说明',
  branchTag: '分支 {{key}}',
  deliverablesLabel: '交付物引用（{{count}}）',
  contextKeysLabel: '结构化上下文（{{count}} 个键）',
  viewContextJson: '查看上下文 JSON',
  hideContextJson: '收起 JSON',
  editStepHandoff: '编辑交接交付物',

  // 委派状态标签
  statusPending: '待接受',
  statusAccepted: '进行中',
  statusCompleted: '已完成',
  statusRejected: '已拒绝',
  statusCancelled: '已撤回',

  // 固化表单
  saveFormTitle: '编排图模板信息',
  fieldGraphName: '编排图名称',
  fieldGraphNamePlaceholder: '留空将使用建议名称：{{suggested}}',
  fieldGraphNameMax: '编排图名称最多 {{max}} 个字符',
  fieldGraphDesc: '模板说明（可选）',
  fieldGraphDescPlaceholder:
    '补充适用场景、触发条件或预期交付物，便于团队成员在编排图列表中复用…',
  fieldGraphDescMax: '模板说明最多 {{max}} 个字符',
  saveButton: '一键固化为编排模板',
  saveSuccessToast: '已固化为编排图模板「{{name}}」',
  saveAlreadyExistedToast: '该委派链此前已固化，已定位至既有编排图「{{name}}」',
  saveFailFallback: '固化为编排图失败',
  cancel: '取消',
  close: '关闭',

  // 固化成功结果页
  resultCreatedTitle: '编排图模板固化成功',
  resultAlreadySavedTitle: '已关联既有编排图模板',
  resultCreatedSubTitle:
    '已将当前跨员工委派链（{{nodeCount}} 个节点、{{edgeCount}} 条交接边）固化为可复用编排图。',
  resultAlreadySavedSubTitle:
    '检测到该委派链此前已完成固化，已幂等返回既有编排图（{{nodeCount}} 个节点、{{edgeCount}} 条交接边）。',
  resultGraphId: '编排图 ID',
  resultGraphName: '编排图名称',
  resultGraphVersion: '版本',
  resultTopologyScale: '拓扑规模',
  resultScaleDetail: '{{nodeCount}} 个员工节点 · {{edgeCount}} 条交接边',
  openNewGraphDetail: '直达编排图详情',
  backToPreview: '返回查看拓扑预览',

  // 交接交付物面板
  handoffPanelTitle: '跨员工委派交接交付物与结构化上下文',
  handoffPanelDesc:
    '为委派步骤挂载交付物 ID、结构化 JSON 上下文及源会话 ID；保存后会实时同步至节点 Prompt 模板与编排图交接边。',
  handoffStepSelectLabel: '选择委派步骤',
  handoffStepOptionMeta: '深度 {{depth}} · {{count}} 项交付物',
  handoffNoDelegations: '当前委派链暂无可编辑的委派单',
  handoffReadOnlyTerminalTitle: '当前委派已处于终态（{{status}}）',
  handoffReadOnlyTerminalDesc:
    '已拒绝或已撤回的委派不允许再修改交接交付物与结构化上下文。',
  handoffDeliverablesLabel: '交付物 ID 列表',
  handoffDeliverablesHint:
    '输入或粘贴交付物 ID（支持回车、逗号或换行分隔，自动去重，上限 {{max}} 项、单项 ≤ {{maxLen}} 字符）',
  handoffDeliverablesPlaceholder: '例如：artifact-spec-001、doc-report-v2…',
  handoffDeliverablesCount: '{{count}} / {{max}} 项',
  handoffDeliverablesTooLong:
    '已忽略 {{count}} 个超过 {{maxLen}} 字符的交付物 ID',
  handoffDeliverablesTruncated: '最多保留前 {{max}} 项交付物 ID',
  handoffClearDeliverables: '清空列表',
  handoffContextLabel: '结构化 JSON 交接上下文',
  handoffContextHint:
    '供下游数字员工节点通过 {{upstream.structuredContext}} 消费，必须为 JSON 对象且 ≤ 64 KB',
  handoffContextPlaceholder: '{\n  "ticketId": "INC-2026-01",\n  "priority": "high"\n}',
  handoffFormatJson: '格式化 JSON',
  handoffResetJson: '清空为 {}',
  handoffContextSize: '{{size}} / {{max}}',
  handoffContextInvalidJson: 'JSON 格式不合法，请检查括号、引号与逗号',
  handoffContextNotObject: '结构化上下文必须为 JSON 对象（例如 {"key": "value"}），不能是数组或基本类型',
  handoffContextTooLarge: '结构化上下文体积 {{size}} 超过 64 KB 上限',
  handoffSessionLabel: '源会话 ID（可选）',
  handoffSessionPlaceholder: '输入发起该委派的会话 UUID，留空表示清空关联',
  handoffSessionInvalidUuid: '请输入合法的 UUID 格式（如 550e8400-e29b-41d4-a716-446655440000）',
  handoffSaveBtn: '保存交接配置',
  handoffSaveSuccess: '交接交付物与上下文已保存',
  handoffSaveFail: '保存交接交付物失败',
  handoffBackToSaveTab: '返回预览并固化编排图',
} as const;

type TextKey = keyof typeof ZH_TEXT;

const EN_TEXT: Record<TextKey, string> = {
  modalTitle: 'Save Delegation Chain as Orchestration Graph',
  modalSubtitle:
    'Preview the multi-employee topology, enrich handoff deliverables, and save as a reusable template',

  tabPreviewAndSave: 'Topology Preview & Save',
  tabHandoffDeliverables: 'Handoff Deliverables & Context',

  loadingPreview: 'Loading delegation chain graph preview…',
  previewErrorTitle: 'Failed to load delegation graph preview',
  emptyRoot: 'No valid delegation chain selected. Please pick a delegation and try again.',
  emptyTopology: 'No digital employee nodes can be mapped from this delegation chain.',
  refreshPreview: 'Refresh',

  alreadySavedTitle: 'Already Saved as an Orchestration Graph',
  alreadySavedDesc:
    'Graph ID: {{graphId}}. Saving again is idempotent and will not create duplicate graphs.',
  openSavedGraphDetail: 'Open Saved Graph',
  goToOrchestrationGraphs: 'Go to Orchestration Graphs',
  alreadySavedFormHint:
    'This delegation chain is already linked to graph {{graphId}}. Open the orchestration graphs page to inspect or run it.',
  alreadySavedFormHintNonAdmin:
    'This delegation chain is already linked to graph {{graphId}}. Orchestration graph pages require admin access; copy the Graph ID above and share it with an administrator to inspect or run it.',
  nonAdminOrchestrationHint:
    'Orchestration graph pages are restricted to administrators. Copy the Graph ID above and share it with an administrator to view, edit, or run this template.',
  nonAdminResultHintTitle: 'Graph saved (admin access required to open)',
  nonAdminResultHintDesc:
    'Your account cannot open orchestration graph pages directly. Copy the Graph ID below and share it with an administrator to inspect or run this template.',

  statNodes: 'Employee Nodes',
  statEdges: 'Handoff Edges',
  statDelegations: 'Delegation Steps',
  statDeliverables: 'Deliverables',
  unitCount: '{{count}}',

  topologyCardTitle: 'Delegation Chain Topology Preview',
  topologyCardHint:
    'Automatically mapped into employee nodes and upstream handoff edges',
  flowOverviewLabel: 'Flow:',
  branchHint: '{{count}} branched handoff(s)',
  stepBadge: 'Step {{order}}',
  roleInitiator: 'Entry · Initiator',
  roleDelegatee: 'Delegatee',
  nodeTypeEmployee: 'Employee Node',
  promptSummaryLabel: 'Node Prompt Template Summary',
  expandPrompt: 'Show Full Prompt',
  collapsePrompt: 'Collapse',
  handoffEdgeLabel: 'Handoff Edge',
  branchTag: 'Branch {{key}}',
  deliverablesLabel: 'Deliverables ({{count}})',
  contextKeysLabel: 'Structured Context ({{count}} keys)',
  viewContextJson: 'Inspect JSON',
  hideContextJson: 'Hide JSON',
  editStepHandoff: 'Edit Handoff',

  statusPending: 'Pending',
  statusAccepted: 'In Progress',
  statusCompleted: 'Completed',
  statusRejected: 'Rejected',
  statusCancelled: 'Cancelled',

  saveFormTitle: 'Orchestration Template Settings',
  fieldGraphName: 'Graph Name',
  fieldGraphNamePlaceholder: 'Leave empty to use suggested name: {{suggested}}',
  fieldGraphNameMax: 'Graph name cannot exceed {{max}} characters',
  fieldGraphDesc: 'Description (optional)',
  fieldGraphDescPlaceholder:
    'Describe when to reuse this template, trigger conditions, or expected deliverables…',
  fieldGraphDescMax: 'Description cannot exceed {{max}} characters',
  saveButton: 'Save as Orchestration Template',
  saveSuccessToast: 'Saved as orchestration template "{{name}}"',
  saveAlreadyExistedToast:
    'This chain was already saved; linked to existing graph "{{name}}"',
  saveFailFallback: 'Failed to save delegation chain as orchestration graph',
  cancel: 'Cancel',
  close: 'Close',

  resultCreatedTitle: 'Orchestration Template Saved',
  resultAlreadySavedTitle: 'Linked to Existing Orchestration Template',
  resultCreatedSubTitle:
    'Saved this multi-employee delegation chain ({{nodeCount}} nodes, {{edgeCount}} handoff edges) as a reusable orchestration graph.',
  resultAlreadySavedSubTitle:
    'This delegation chain was previously saved; returned the existing graph idempotently ({{nodeCount}} nodes, {{edgeCount}} handoff edges).',
  resultGraphId: 'Graph ID',
  resultGraphName: 'Graph Name',
  resultGraphVersion: 'Version',
  resultTopologyScale: 'Topology Size',
  resultScaleDetail: '{{nodeCount}} employee nodes · {{edgeCount}} handoff edges',
  openNewGraphDetail: 'Open Graph Detail',
  backToPreview: 'Back to Topology Preview',

  handoffPanelTitle: 'Handoff Deliverables & Structured Context',
  handoffPanelDesc:
    'Attach deliverable IDs, structured JSON handoff context, and source session ID to any delegation step. Updates immediately refresh node prompt templates and handoff edges.',
  handoffStepSelectLabel: 'Delegation Step',
  handoffStepOptionMeta: 'Depth {{depth}} · {{count}} deliverables',
  handoffNoDelegations: 'No editable delegations found in this chain',
  handoffReadOnlyTerminalTitle: 'Delegation is in terminal state ({{status}})',
  handoffReadOnlyTerminalDesc:
    'Rejected or cancelled delegations cannot update handoff deliverables or structured context.',
  handoffDeliverablesLabel: 'Deliverable IDs',
  handoffDeliverablesHint:
    'Enter or paste deliverable IDs (press Enter, comma, or newline to split; deduplicated; max {{max}} items, ≤ {{maxLen}} chars each)',
  handoffDeliverablesPlaceholder: 'e.g., artifact-spec-001, doc-report-v2…',
  handoffDeliverablesCount: '{{count}} / {{max}}',
  handoffDeliverablesTooLong:
    'Ignored {{count}} deliverable ID(s) longer than {{maxLen}} characters',
  handoffDeliverablesTruncated: 'Kept the first {{max}} deliverable IDs',
  handoffClearDeliverables: 'Clear',
  handoffContextLabel: 'Structured JSON Context',
  handoffContextHint:
    'Consumed downstream via {{upstream.structuredContext}}; must be a plain JSON object ≤ 64 KB',
  handoffContextPlaceholder: '{\n  "ticketId": "INC-2026-01",\n  "priority": "high"\n}',
  handoffFormatJson: 'Format JSON',
  handoffResetJson: 'Reset to {}',
  handoffContextSize: '{{size}} / {{max}}',
  handoffContextInvalidJson: 'Invalid JSON syntax. Please check braces, quotes, and commas.',
  handoffContextNotObject:
    'Structured context must be a plain JSON object (e.g. {"key": "value"}), not an array or primitive.',
  handoffContextTooLarge: 'Structured context size ({{size}}) exceeds the 64 KB limit.',
  handoffSessionLabel: 'Source Session ID (optional)',
  handoffSessionPlaceholder: 'UUID of the originating session; leave blank to clear',
  handoffSessionInvalidUuid:
    'Please enter a valid UUID (e.g. 550e8400-e29b-41d4-a716-446655440000)',
  handoffSaveBtn: 'Save Handoff Contract',
  handoffSaveSuccess: 'Handoff deliverables and context updated',
  handoffSaveFail: 'Failed to update handoff deliverables',
  handoffBackToSaveTab: 'Back to Preview & Save Graph',
};

type TextParams = Record<string, string | number>;
type TextFn = (key: TextKey, params?: TextParams) => string;

function interpolate(template: string, params?: TextParams): string {
  if (!params) return template;
  return template.replace(/\{\{(\w+)\}\}/g, (_match, key: string) =>
    key in params ? String(params[key]) : `{{${key}}}`,
  );
}

function useHandoffText(): { isZh: boolean; tx: TextFn } {
  const { i18n } = useTranslation();
  const isZh = (i18n.language || 'zh').toLowerCase().startsWith('zh');
  const tx = useCallback<TextFn>(
    (key, params) => {
      const dict = isZh ? ZH_TEXT : EN_TEXT;
      return interpolate(dict[key], params);
    },
    [isZh],
  );
  return { isZh, tx };
}

// ─── 内部展示辅助函数（不导出，保持 react-refresh 边界洁净）──────────────────

function shortId(id: string): string {
  if (id.length <= 12) return id;
  return `${id.slice(0, 8)}…`;
}

function displayEmployeeName(
  name: string | null | undefined,
  employeeId: string,
): string {
  const trimmed = name?.trim();
  return trimmed ? trimmed : shortId(employeeId);
}

function localizedStatusLabel(status: DelegationStatus, tx: TextFn): string {
  switch (status) {
    case 'pending':
      return tx('statusPending');
    case 'accepted':
      return tx('statusAccepted');
    case 'completed':
      return tx('statusCompleted');
    case 'rejected':
      return tx('statusRejected');
    case 'cancelled':
      return tx('statusCancelled');
    default:
      return status;
  }
}

function extractSourceSessionId(
  node: DelegationGraphNodePreview | undefined,
): string | null {
  if (!node?.config || typeof node.config !== 'object') return null;
  const raw = node.config['sourceSessionId'];
  return typeof raw === 'string' && raw.trim() ? raw.trim() : null;
}

function formatContextForEditor(context: Record<string, unknown> | undefined): string {
  if (!context || Object.keys(context).length === 0) {
    return '{}';
  }
  try {
    return JSON.stringify(context, null, 2);
  } catch {
    return '{}';
  }
}

function getStructuredContextErrorMessage(
  result: ReturnType<typeof parseStructuredContextJson>,
  tx: TextFn,
): string | null {
  if (result.ok) return null;
  switch (result.code) {
    case 'invalid_json':
      return tx('handoffContextInvalidJson');
    case 'not_object':
      return tx('handoffContextNotObject');
    case 'too_large':
      return tx('handoffContextTooLarge', {
        size: formatByteSize(result.byteLength ?? MAX_STRUCTURED_CONTEXT_BYTES),
      });
  }
}

// ─── 子面板：跨员工委派交接交付物与结构化上下文面板（可独立复用）────────────

export interface DelegationHandoffDeliverablesPanelProps {
  /** 预览数据中的委派步骤列表 */
  delegations: DelegationChainStepSummary[];
  /** 预览数据中的节点列表（用于读取当前已挂载的交付物、结构化上下文与源会话 ID） */
  nodes: DelegationGraphNodePreview[];
  /** 当前受控选中的委派单 ID（可选） */
  selectedDelegationId?: string | null;
  /** 切换委派步骤回调 */
  onSelectDelegation?: (delegationId: string) => void;
  /** 交接配置保存成功后回调 */
  onUpdated?: (state: DelegationHandoffState) => void;
  /** 可选：返回拓扑预览 Tab 的快捷按钮回调 */
  onBackToPreview?: () => void;
}

export function DelegationHandoffDeliverablesPanel({
  delegations,
  nodes,
  selectedDelegationId,
  onSelectDelegation,
  onUpdated,
  onBackToPreview,
}: DelegationHandoffDeliverablesPanelProps): React.JSX.Element {
  const { tx } = useHandoffText();
  const { token } = theme.useToken();

  const employeeNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const node of nodes) {
      if (node.employeeName?.trim()) {
        map.set(node.employeeId, node.employeeName.trim());
      }
    }
    return map;
  }, [nodes]);

  const nodeByDelegationId = useMemo(() => {
    const map = new Map<string, DelegationGraphNodePreview>();
    for (const node of nodes) {
      if (node.delegationId) {
        map.set(node.delegationId, node);
      }
    }
    return map;
  }, [nodes]);

  const [internalSelectedId, setInternalSelectedId] = useState<string | null>(
    () => selectedDelegationId ?? delegations[0]?.delegationId ?? null,
  );

  const activeId = useMemo(() => {
    const preferred = selectedDelegationId ?? internalSelectedId;
    if (preferred && delegations.some((d) => d.delegationId === preferred)) {
      return preferred;
    }
    return delegations[0]?.delegationId ?? null;
  }, [delegations, internalSelectedId, selectedDelegationId]);

  const activeDelegation = useMemo(
    () => delegations.find((d) => d.delegationId === activeId) ?? null,
    [delegations, activeId],
  );

  const activeNode = useMemo(
    () => (activeId ? nodeByDelegationId.get(activeId) : undefined),
    [activeId, nodeByDelegationId],
  );

  const [deliverableIds, setDeliverableIds] = useState<string[]>([]);
  const [contextJson, setContextJson] = useState<string>('{}');
  const [sourceSessionId, setSourceSessionId] = useState<string>('');
  const [saving, setSaving] = useState(false);

  // 每次切换委派步骤或刷新预览数据时，同步该步骤当前的交接状态
  useEffect(() => {
    if (!activeDelegation) {
      setDeliverableIds([]);
      setContextJson('{}');
      setSourceSessionId('');
      return;
    }
    const initialIds =
      activeNode?.deliverableIds ?? activeDelegation.deliverableIds ?? [];
    setDeliverableIds(initialIds);
    setContextJson(formatContextForEditor(activeNode?.structuredContext));
    setSourceSessionId(extractSourceSessionId(activeNode) ?? '');
  }, [activeDelegation, activeNode]);

  const isTerminal =
    activeDelegation?.status === 'rejected' ||
    activeDelegation?.status === 'cancelled';

  const contextParse = useMemo(
    () => parseStructuredContextJson(contextJson),
    [contextJson],
  );
  const contextError = useMemo(
    () => getStructuredContextErrorMessage(contextParse, tx),
    [contextParse, tx],
  );

  const trimmedSessionId = sourceSessionId.trim();
  const sessionError =
    trimmedSessionId.length > 0 && !isValidUuidShape(trimmedSessionId)
      ? tx('handoffSessionInvalidUuid')
      : null;

  const handleSelectChange = (nextId: string) => {
    setInternalSelectedId(nextId);
    onSelectDelegation?.(nextId);
  };

  const handleDeliverablesChange = (rawValues: string[]) => {
    const { ids, tooLongIds, truncated } = normalizeDeliverableIdsInput(rawValues);
    if (tooLongIds.length > 0) {
      message.warning(
        tx('handoffDeliverablesTooLong', {
          count: tooLongIds.length,
          maxLen: MAX_DELIVERABLE_ID_LENGTH,
        }),
      );
    }
    if (truncated) {
      message.warning(
        tx('handoffDeliverablesTruncated', { max: MAX_DELIVERABLE_IDS }),
      );
    }
    setDeliverableIds(ids);
  };

  const handleFormatJson = () => {
    const parsed = parseStructuredContextJson(contextJson);
    if (!parsed.ok) {
      const errMsg = getStructuredContextErrorMessage(parsed, tx);
      if (errMsg) message.warning(errMsg);
      return;
    }
    setContextJson(JSON.stringify(parsed.value, null, 2));
  };

  const handleSaveHandoff = async () => {
    if (!activeDelegation || isTerminal) return;
    const parsed = parseStructuredContextJson(contextJson);
    if (!parsed.ok) {
      const errMsg = getStructuredContextErrorMessage(parsed, tx);
      if (errMsg) message.error(errMsg);
      return;
    }
    if (trimmedSessionId.length > 0 && !isValidUuidShape(trimmedSessionId)) {
      message.error(tx('handoffSessionInvalidUuid'));
      return;
    }

    setSaving(true);
    try {
      const updated = await attachDelegationHandoff(
        activeDelegation.delegationId,
        {
          deliverableIds,
          structuredContext: parsed.value,
          sourceSessionId: trimmedSessionId || null,
        },
      );
      message.success(tx('handoffSaveSuccess'));
      onUpdated?.(updated);
    } catch (err: unknown) {
      showApiError(err, tx('handoffSaveFail'));
    } finally {
      setSaving(false);
    }
  };

  if (delegations.length === 0) {
    return (
      <Empty
        image={Empty.PRESENTED_IMAGE_SIMPLE}
        description={tx('handoffNoDelegations')}
      />
    );
  }

  const contextBytes = contextParse.ok
    ? contextParse.byteLength
    : (contextParse.byteLength ?? 0);

  return (
    <Space
      orientation="vertical"
      size={16}
      style={{ width: '100%' }}
      data-testid="delegation-handoff-deliverables-panel"
    >
      <Alert
        type="info"
        showIcon
        icon={<PaperClipOutlined />}
        title={tx('handoffPanelTitle')}
        description={tx('handoffPanelDesc')}
      />

      <div>
        <Text strong style={{ display: 'block', marginBottom: 6 }}>
          {tx('handoffStepSelectLabel')}
        </Text>
        <Select
          style={{ width: '100%' }}
          value={activeId ?? undefined}
          onChange={handleSelectChange}
          data-testid="handoff-delegation-selector"
          options={delegations.map((step, idx) => {
            const fromLabel = displayEmployeeName(
              employeeNameById.get(step.fromEmployeeId),
              step.fromEmployeeId,
            );
            const toLabel = displayEmployeeName(
              employeeNameById.get(step.toEmployeeId),
              step.toEmployeeId,
            );
            return {
              value: step.delegationId,
              label: (
                <Space size={8} wrap>
                  <Tag color="blue" style={{ marginInlineEnd: 0 }}>
                    {`#${idx + 1}`}
                  </Tag>
                  <Text strong>{`${fromLabel} → ${toLabel}`}</Text>
                  <Text type="secondary" ellipsis style={{ maxWidth: 220 }}>
                    {step.title}
                  </Text>
                  <Tag
                    color={statusTagColor(step.status)}
                    style={{ marginInlineEnd: 0 }}
                  >
                    {localizedStatusLabel(step.status, tx)}
                  </Tag>
                  <Text type="secondary" style={{ fontSize: 12 }}>
                    {tx('handoffStepOptionMeta', {
                      depth: step.depth,
                      count: step.deliverableIds.length,
                    })}
                  </Text>
                </Space>
              ),
            };
          })}
        />
      </div>

      {isTerminal && activeDelegation && (
        <Alert
          type="warning"
          showIcon
          title={tx('handoffReadOnlyTerminalTitle', {
            status: localizedStatusLabel(activeDelegation.status, tx),
          })}
          description={tx('handoffReadOnlyTerminalDesc')}
        />
      )}

      {/* 交付物 ID 列表 */}
      <Card
        size="small"
        variant="outlined"
        style={{ borderColor: token.colorBorderSecondary }}
        title={
          <Space size={8}>
            <PaperClipOutlined style={{ color: token.colorPrimary }} />
            <span>{tx('handoffDeliverablesLabel')}</span>
            <Tag color={deliverableIds.length > 0 ? 'blue' : 'default'}>
              {tx('handoffDeliverablesCount', {
                count: deliverableIds.length,
                max: MAX_DELIVERABLE_IDS,
              })}
            </Tag>
          </Space>
        }
        extra={
          deliverableIds.length > 0 && !isTerminal ? (
            <Button
              size="small"
              type="link"
              onClick={() => setDeliverableIds([])}
            >
              {tx('handoffClearDeliverables')}
            </Button>
          ) : null
        }
      >
        <Space orientation="vertical" size={6} style={{ width: '100%' }}>
          <Select
            mode="tags"
            style={{ width: '100%' }}
            value={deliverableIds}
            disabled={isTerminal || saving}
            tokenSeparators={[',', ';', '，', '；', '\n']}
            placeholder={tx('handoffDeliverablesPlaceholder')}
            onChange={handleDeliverablesChange}
            open={false}
            suffixIcon={null}
            data-testid="handoff-deliverable-ids-input"
          />
          <Text type="secondary" style={{ fontSize: 12 }}>
            {tx('handoffDeliverablesHint', {
              max: MAX_DELIVERABLE_IDS,
              maxLen: MAX_DELIVERABLE_ID_LENGTH,
            })}
          </Text>
        </Space>
      </Card>

      {/* 结构化 JSON 交接上下文 */}
      <Card
        size="small"
        variant="outlined"
        style={{ borderColor: token.colorBorderSecondary }}
        title={
          <Space size={8}>
            <CodeOutlined style={{ color: token.colorPrimary }} />
            <span>{tx('handoffContextLabel')}</span>
            <Tag
              color={
                contextError
                  ? 'error'
                  : contextBytes > MAX_STRUCTURED_CONTEXT_BYTES * 0.8
                    ? 'warning'
                    : 'default'
              }
            >
              {tx('handoffContextSize', {
                size: formatByteSize(contextBytes),
                max: formatByteSize(MAX_STRUCTURED_CONTEXT_BYTES),
              })}
            </Tag>
          </Space>
        }
        extra={
          !isTerminal ? (
            <Space size={4}>
              <Button size="small" type="link" onClick={handleFormatJson}>
                {tx('handoffFormatJson')}
              </Button>
              <Button
                size="small"
                type="link"
                onClick={() => setContextJson('{}')}
              >
                {tx('handoffResetJson')}
              </Button>
            </Space>
          ) : null
        }
      >
        <Space orientation="vertical" size={6} style={{ width: '100%' }}>
          <Input.TextArea
            rows={5}
            value={contextJson}
            disabled={isTerminal || saving}
            status={contextError ? 'error' : undefined}
            placeholder={tx('handoffContextPlaceholder')}
            onChange={(e) => setContextJson(e.target.value)}
            style={{ fontFamily: MONO_FONT, fontSize: 12 }}
            data-testid="handoff-structured-context-input"
          />
          {contextError ? (
            <Text type="danger" style={{ fontSize: 12 }}>
              {contextError}
            </Text>
          ) : (
            <Text type="secondary" style={{ fontSize: 12 }}>
              {tx('handoffContextHint')}
            </Text>
          )}
        </Space>
      </Card>

      {/* 源会话 ID */}
      <div>
        <Space size={6} style={{ marginBottom: 6 }}>
          <LinkOutlined style={{ color: token.colorTextSecondary }} />
          <Text strong>{tx('handoffSessionLabel')}</Text>
        </Space>
        <Input
          allowClear
          value={sourceSessionId}
          disabled={isTerminal || saving}
          status={sessionError ? 'error' : undefined}
          placeholder={tx('handoffSessionPlaceholder')}
          onChange={(e) => setSourceSessionId(e.target.value)}
          style={{ fontFamily: MONO_FONT }}
          data-testid="handoff-source-session-input"
        />
        {sessionError && (
          <Text type="danger" style={{ fontSize: 12, display: 'block', marginTop: 4 }}>
            {sessionError}
          </Text>
        )}
      </div>

      {/* 操作栏 */}
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: 8,
        }}
      >
        {onBackToPreview ? (
          <Button onClick={onBackToPreview}>{tx('handoffBackToSaveTab')}</Button>
        ) : (
          <span />
        )}
        <Button
          type="primary"
          icon={<SaveOutlined />}
          loading={saving}
          disabled={isTerminal || Boolean(contextError) || Boolean(sessionError)}
          onClick={() => void handleSaveHandoff()}
          data-testid="handoff-save-btn"
        >
          {tx('handoffSaveBtn')}
        </Button>
      </div>
    </Space>
  );
}

// ─── 主组件：委派链一键固化为多数字员工编排图弹窗 ────────────────────────────

export interface SaveDelegationAsGraphModalProps {
  /** 是否打开弹窗 */
  open: boolean;
  /** 委派链根委派单 ID（传链上任意委派单 ID 时后端也会自动追溯至根单） */
  rootDelegationId: string | null;
  /** 可选：打开后交接交付物面板默认定位的委派单 ID */
  activeDelegationId?: string | null;
  /** 关闭弹窗回调 */
  onClose: () => void;
  /** 固化编排图成功后的回调（便于列表/详情抽屉刷新） */
  onSaved?: (result: SavedDelegationGraph) => void;
  /** 交接交付物更新成功后的回调 */
  onHandoffUpdated?: (state: DelegationHandoffState) => void;
}

type ModalTabKey = 'preview' | 'handoff';

export function SaveDelegationAsGraphModal({
  open,
  rootDelegationId,
  activeDelegationId = null,
  onClose,
  onSaved,
  onHandoffUpdated,
}: SaveDelegationAsGraphModalProps): React.JSX.Element {
  const { tx } = useHandoffText();
  const { token } = theme.useToken();
  const navigate = useNavigate();
  const currentUser = useAuthStore((s) => s.user);
  const canOpenOrchestrationGraphs = isAdminUser(currentUser);

  const previewGuard = useRaceGuard();
  const previewAbortRef = useRef<AbortController | null>(null);
  const nameInitializedForRootRef = useRef<string | null>(null);

  const [preview, setPreview] = useState<DelegationGraphPreview | null>(null);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [previewError, setPreviewError] = useState<unknown>(null);

  const [graphName, setGraphName] = useState('');
  const [graphDescription, setGraphDescription] = useState('');
  const [graphNameError, setGraphNameError] = useState<string | null>(null);
  const [graphDescError, setGraphDescError] = useState<string | null>(null);

  const [activeTab, setActiveTab] = useState<ModalTabKey>('preview');
  const [focusedDelegationId, setFocusedDelegationId] = useState<string | null>(
    activeDelegationId,
  );

  const [expandedPromptKeys, setExpandedPromptKeys] = useState<
    Record<string, boolean>
  >({});
  const [expandedContextKeys, setExpandedContextKeys] = useState<
    Record<string, boolean>
  >({});

  const [savingGraph, setSavingGraph] = useState(false);
  const [savedResult, setSavedResult] = useState<SavedDelegationGraph | null>(
    null,
  );

  const hasPreviewRef = useRef(false);
  hasPreviewRef.current = preview !== null;

  const loadPreview = useCallback(
    async (targetRootId: string) => {
      previewAbortRef.current?.abort();
      const controller = new AbortController();
      previewAbortRef.current = controller;
      const seq = previewGuard.next();

      setLoadingPreview(true);
      setPreviewError(null);
      try {
        const data = await previewDelegationGraph(
          targetRootId,
          controller.signal,
        );
        if (!previewGuard.isLatest(seq) || controller.signal.aborted) return;
        setPreview(data);

        // 仅在首次加载当前委派链时用 suggestedName 预填名称，不覆盖用户已输入的内容
        if (nameInitializedForRootRef.current !== data.rootDelegationId) {
          nameInitializedForRootRef.current = data.rootDelegationId;
          setGraphName(data.suggestedName);
          setGraphDescription('');
          setGraphNameError(null);
          setGraphDescError(null);
        }
      } catch (err: unknown) {
        if (!previewGuard.isLatest(seq) || controller.signal.aborted) return;
        setPreviewError(err);
        if (hasPreviewRef.current) {
          showApiError(err, tx('previewErrorTitle'));
        }
      } finally {
        if (previewGuard.isLatest(seq) && !controller.signal.aborted) {
          setLoadingPreview(false);
        }
      }
    },
    [previewGuard, tx],
  );

  // 打开弹窗自动拉取 graph-preview，关闭时中止在途请求并重置临时态
  useEffect(() => {
    if (!open) {
      previewAbortRef.current?.abort();
      previewAbortRef.current = null;
      return;
    }
    setActiveTab('preview');
    setSavedResult(null);
    setExpandedPromptKeys({});
    setExpandedContextKeys({});
    setFocusedDelegationId(activeDelegationId ?? rootDelegationId);
    setGraphName('');
    setGraphDescription('');
    setGraphNameError(null);
    setGraphDescError(null);
    nameInitializedForRootRef.current = null;

    if (!rootDelegationId) {
      setPreview(null);
      setPreviewError(null);
      setLoadingPreview(false);
      return;
    }
    setPreview(null);
    void loadPreview(rootDelegationId);

    return () => {
      previewAbortRef.current?.abort();
    };
  }, [open, rootDelegationId, activeDelegationId, loadPreview]);

  // 节点与边拓扑索引（按 stepOrder 排序）
  const topology = useMemo(() => {
    if (!preview) {
      return {
        sortedNodes: [] as DelegationGraphNodePreview[],
        nodeByKey: new Map<string, DelegationGraphNodePreview>(),
        incomingEdgesByNodeKey: new Map<string, DelegationGraphEdgePreview[]>(),
        delegationById: new Map<string, DelegationChainStepSummary>(),
        branchEdgeCount: 0,
        totalUniqueDeliverables: 0,
      };
    }

    const sortedNodes = [...preview.nodes].sort(
      (a, b) => a.stepOrder - b.stepOrder,
    );
    const nodeByKey = new Map<string, DelegationGraphNodePreview>();
    const nodeIndexByKey = new Map<string, number>();
    sortedNodes.forEach((node, idx) => {
      nodeByKey.set(node.nodeKey, node);
      nodeIndexByKey.set(node.nodeKey, idx);
    });

    const incomingEdgesByNodeKey = new Map<
      string,
      DelegationGraphEdgePreview[]
    >();
    const outgoingCountByNodeKey = new Map<string, number>();
    for (const edge of preview.edges) {
      const list = incomingEdgesByNodeKey.get(edge.toNodeKey) ?? [];
      list.push(edge);
      incomingEdgesByNodeKey.set(edge.toNodeKey, list);
      outgoingCountByNodeKey.set(
        edge.fromNodeKey,
        (outgoingCountByNodeKey.get(edge.fromNodeKey) ?? 0) + 1,
      );
    }

    let branchEdgeCount = 0;
    for (const count of outgoingCountByNodeKey.values()) {
      if (count > 1) branchEdgeCount += count - 1;
    }

    const delegationById = new Map<string, DelegationChainStepSummary>();
    const uniqueDeliverables = new Set<string>();
    for (const d of preview.delegations) {
      delegationById.set(d.delegationId, d);
      for (const id of d.deliverableIds) uniqueDeliverables.add(id);
    }
    for (const n of sortedNodes) {
      for (const id of n.deliverableIds) uniqueDeliverables.add(id);
    }
    for (const e of preview.edges) {
      for (const id of e.deliverableIds) uniqueDeliverables.add(id);
    }

    return {
      sortedNodes,
      nodeByKey,
      incomingEdgesByNodeKey,
      delegationById,
      branchEdgeCount,
      totalUniqueDeliverables: uniqueDeliverables.size,
    };
  }, [preview]);

  const effectiveSavedGraphId =
    savedResult?.graphId ?? preview?.savedGraphId ?? null;

  const goToGraphsList = () => {
    if (!canOpenOrchestrationGraphs) return;
    onClose();
    navigate(ORCHESTRATION_GRAPHS_ROUTE);
  };

  const goToGraphDetail = (graphId: string) => {
    if (!canOpenOrchestrationGraphs) return;
    onClose();
    navigate(`${ORCHESTRATION_GRAPHS_ROUTE}/${encodeURIComponent(graphId)}`);
  };

  const togglePromptExpand = (nodeKey: string) => {
    setExpandedPromptKeys((prev) => ({ ...prev, [nodeKey]: !prev[nodeKey] }));
  };

  const toggleContextExpand = (nodeKey: string) => {
    setExpandedContextKeys((prev) => ({ ...prev, [nodeKey]: !prev[nodeKey] }));
  };

  const handleOpenStepHandoff = (delegationId: string) => {
    setFocusedDelegationId(delegationId);
    setActiveTab('handoff');
  };

  const handleSaveAsGraph = async () => {
    const targetRootId = preview?.rootDelegationId ?? rootDelegationId;
    if (!targetRootId) return;

    const trimmedName = graphName.trim();
    const trimmedDesc = graphDescription.trim();
    let hasValidationError = false;
    if (trimmedName.length > GRAPH_NAME_MAX_LENGTH) {
      setGraphNameError(tx('fieldGraphNameMax', { max: GRAPH_NAME_MAX_LENGTH }));
      hasValidationError = true;
    } else {
      setGraphNameError(null);
    }
    if (trimmedDesc.length > GRAPH_DESCRIPTION_MAX_LENGTH) {
      setGraphDescError(
        tx('fieldGraphDescMax', { max: GRAPH_DESCRIPTION_MAX_LENGTH }),
      );
      hasValidationError = true;
    } else {
      setGraphDescError(null);
    }
    if (hasValidationError) return;

    setSavingGraph(true);
    try {
      const res = await saveDelegationChainAsGraph(targetRootId, {
        ...(trimmedName ? { name: trimmedName } : {}),
        ...(trimmedDesc ? { description: trimmedDesc } : {}),
      });
      setSavedResult(res);
      setPreview((prev) =>
        prev ? { ...prev, savedGraphId: res.graphId } : prev,
      );
      message.success(
        res.alreadySaved
          ? tx('saveAlreadyExistedToast', { name: res.name })
          : tx('saveSuccessToast', { name: res.name }),
      );
      onSaved?.(res);
    } catch (err: unknown) {
      showApiError(err, tx('saveFailFallback'));
    } finally {
      setSavingGraph(false);
    }
  };

  const handleHandoffUpdated = (state: DelegationHandoffState) => {
    onHandoffUpdated?.(state);
    const targetRootId = preview?.rootDelegationId ?? rootDelegationId;
    if (targetRootId) {
      void loadPreview(targetRootId);
    }
  };

  // 渲染弹窗底部按钮
  const renderFooter = () => {
    if (savedResult) {
      if (!canOpenOrchestrationGraphs) {
        return (
          <Button type="primary" onClick={onClose}>
            {tx('close')}
          </Button>
        );
      }
      return (
        <Space wrap>
          <Button onClick={onClose}>{tx('close')}</Button>
          <Button onClick={goToGraphsList}>
            {tx('goToOrchestrationGraphs')}
          </Button>
          <Button
            type="primary"
            icon={<ArrowRightOutlined />}
            onClick={() => goToGraphDetail(savedResult.graphId)}
            data-testid="saved-graph-open-detail-btn"
          >
            {tx('openNewGraphDetail')}
          </Button>
        </Space>
      );
    }

    if (!preview || loadingPreview || previewError || activeTab === 'handoff') {
      return <Button onClick={onClose}>{tx('close')}</Button>;
    }

    if (preview.savedGraphId) {
      const existingId = preview.savedGraphId;
      if (!canOpenOrchestrationGraphs) {
        return (
          <Button type="primary" onClick={onClose}>
            {tx('close')}
          </Button>
        );
      }
      return (
        <Space wrap>
          <Button onClick={onClose}>{tx('close')}</Button>
          <Button
            onClick={goToGraphsList}
            data-testid="already-saved-go-list-footer-btn"
          >
            {tx('goToOrchestrationGraphs')}
          </Button>
          <Button
            type="primary"
            icon={<ArrowRightOutlined />}
            onClick={() => goToGraphDetail(existingId)}
            data-testid="already-saved-open-detail-footer-btn"
          >
            {tx('openSavedGraphDetail')}
          </Button>
        </Space>
      );
    }

    return (
      <Space wrap>
        <Button onClick={onClose} disabled={savingGraph}>
          {tx('cancel')}
        </Button>
        <Button
          type="primary"
          icon={<BranchesOutlined />}
          loading={savingGraph}
          disabled={topology.sortedNodes.length === 0}
          onClick={() => void handleSaveAsGraph()}
          data-testid="save-delegation-as-graph-submit-btn"
        >
          {tx('saveButton')}
        </Button>
      </Space>
    );
  };

  // 渲染单个节点卡片与上游交接边
  const renderNodeItem = (node: DelegationGraphNodePreview) => {
    const incomingEdges = topology.incomingEdgesByNodeKey.get(node.nodeKey) ?? [];
    const delegationStep = node.delegationId
      ? topology.delegationById.get(node.delegationId)
      : undefined;
    const isInitiator = node.delegationId === null || node.stepOrder === 1;
    const nodeName = displayEmployeeName(node.employeeName, node.employeeId);
    const { summary: promptSummary, truncated: promptTruncated } =
      summarizePromptTemplate(node.promptTemplate, 180);
    const isPromptExpanded = Boolean(expandedPromptKeys[node.nodeKey]);
    const isContextExpanded = Boolean(expandedContextKeys[node.nodeKey]);
    const contextKeys = Object.keys(node.structuredContext ?? {});
    const canEditHandoff =
      Boolean(node.delegationId) &&
      delegationStep?.status !== 'rejected' &&
      delegationStep?.status !== 'cancelled';

    return (
      <div key={node.nodeKey} data-testid={`graph-preview-node-${node.stepOrder}`}>
        {/* 上游交接边说明（链首发起节点无入边） */}
        {incomingEdges.map((edge) => {
          const fromNode = topology.nodeByKey.get(edge.fromNodeKey);
          const fromDisplay = fromNode
            ? displayEmployeeName(fromNode.employeeName, fromNode.employeeId)
            : edge.fromNodeKey;
          return (
            <div
              key={`${edge.fromNodeKey}-${edge.toNodeKey}-${edge.delegationId}`}
              style={{
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                margin: '6px 0',
              }}
              data-testid={`graph-preview-edge-${edge.fromNodeKey}-${edge.toNodeKey}`}
            >
              <div
                style={{
                  width: 2,
                  height: 10,
                  background: token.colorPrimaryBorder,
                }}
              />
              <div
                style={{
                  width: '94%',
                  padding: '8px 12px',
                  borderRadius: token.borderRadius,
                  border: `1px dashed ${token.colorPrimaryBorder}`,
                  background: token.colorPrimaryBg,
                }}
              >
                <Space
                  orientation="vertical"
                  size={4}
                  style={{ width: '100%' }}
                >
                  <Space size={6} wrap>
                    <ArrowDownOutlined
                      style={{ color: token.colorPrimary, fontSize: 12 }}
                    />
                    <Text
                      strong
                      style={{ fontSize: 12, color: token.colorPrimaryText }}
                    >
                      {`${fromDisplay} → ${nodeName}`}
                    </Text>
                    <Tag
                      color="blue"
                      style={{ fontSize: 11, marginInlineEnd: 0 }}
                    >
                      {tx('handoffEdgeLabel')}
                    </Tag>
                    {edge.branchKey && (
                      <Tag
                        style={{
                          fontSize: 11,
                          fontFamily: MONO_FONT,
                          marginInlineEnd: 0,
                        }}
                      >
                        {tx('branchTag', { key: edge.branchKey })}
                      </Tag>
                    )}
                  </Space>
                  <Paragraph
                    style={{
                      marginBottom: 0,
                      fontSize: 12,
                      color: token.colorTextSecondary,
                      whiteSpace: 'pre-wrap',
                    }}
                    ellipsis={{ rows: 2, expandable: true }}
                  >
                    {edge.handoffSummary}
                  </Paragraph>
                  {edge.deliverableIds.length > 0 && (
                    <Space size={4} wrap>
                      <PaperClipOutlined
                        style={{ fontSize: 11, color: token.colorTextSecondary }}
                      />
                      {edge.deliverableIds.slice(0, 6).map((id) => (
                        <Tag
                          key={id}
                          style={{
                            fontSize: 11,
                            fontFamily: MONO_FONT,
                            marginInlineEnd: 0,
                          }}
                        >
                          {id}
                        </Tag>
                      ))}
                      {edge.deliverableIds.length > 6 && (
                        <Text type="secondary" style={{ fontSize: 11 }}>
                          {`+${edge.deliverableIds.length - 6}`}
                        </Text>
                      )}
                    </Space>
                  )}
                </Space>
              </div>
              <div
                style={{
                  width: 2,
                  height: 10,
                  background: token.colorPrimaryBorder,
                }}
              />
            </div>
          );
        })}

        {/* 数字员工节点卡片 */}
        <div
          style={{
            padding: '12px 14px',
            borderRadius: token.borderRadiusLG,
            border: `1px solid ${isInitiator ? token.colorPrimaryBorder : token.colorBorderSecondary}`,
            borderLeft: `4px solid ${isInitiator ? token.colorPrimary : token.colorInfo}`,
            background: token.colorBgContainer,
          }}
        >
          <Space orientation="vertical" size={8} style={{ width: '100%' }}>
            {/* 节点头部：序号、员工名、角色/状态、nodeKey、快捷编辑 */}
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'flex-start',
                flexWrap: 'wrap',
                gap: 8,
              }}
            >
              <Space size={8} wrap>
                <Badge
                  count={node.stepOrder}
                  style={{
                    backgroundColor: isInitiator
                      ? token.colorPrimary
                      : token.colorInfo,
                  }}
                />
                <UserOutlined
                  style={{
                    color: isInitiator ? token.colorPrimary : token.colorInfo,
                  }}
                />
                <Tooltip title={node.employeeId}>
                  <Text strong style={{ fontSize: 14 }}>
                    {nodeName}
                  </Text>
                </Tooltip>
                <Tag
                  color={isInitiator ? 'processing' : 'cyan'}
                  style={{ marginInlineEnd: 0 }}
                >
                  {isInitiator ? tx('roleInitiator') : tx('roleDelegatee')}
                </Tag>
                {delegationStep && (
                  <Tag
                    color={statusTagColor(delegationStep.status)}
                    style={{ marginInlineEnd: 0 }}
                  >
                    {localizedStatusLabel(delegationStep.status, tx)}
                  </Tag>
                )}
              </Space>

              <Space size={6} wrap>
                <Tooltip title={node.nodeType}>
                  <Tag
                    style={{
                      fontFamily: MONO_FONT,
                      fontSize: 11,
                      marginInlineEnd: 0,
                    }}
                  >
                    {node.nodeKey}
                  </Tag>
                </Tooltip>
                {canEditHandoff && node.delegationId && (
                  <Button
                    size="small"
                    type="link"
                    icon={<EditOutlined />}
                    style={{ paddingInline: 4 }}
                    onClick={() => handleOpenStepHandoff(node.delegationId!)}
                  >
                    {tx('editStepHandoff')}
                  </Button>
                )}
              </Space>
            </div>

            {/* 节点 Prompt 模板摘要 / 展开全文 */}
            <div
              style={{
                padding: '8px 10px',
                borderRadius: token.borderRadius,
                background: token.colorFillAlter,
                border: `1px solid ${token.colorBorderSecondary}`,
              }}
            >
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  marginBottom: 4,
                  gap: 8,
                }}
              >
                <Space size={6}>
                  <FileTextOutlined
                    style={{ fontSize: 12, color: token.colorTextSecondary }}
                  />
                  <Text type="secondary" style={{ fontSize: 12 }}>
                    {tx('promptSummaryLabel')}
                  </Text>
                </Space>
                {(promptTruncated || node.promptTemplate.includes('\n')) && (
                  <Button
                    size="small"
                    type="link"
                    style={{ padding: 0, height: 'auto', fontSize: 12 }}
                    icon={isPromptExpanded ? <UpOutlined /> : <DownOutlined />}
                    onClick={() => togglePromptExpand(node.nodeKey)}
                  >
                    {isPromptExpanded ? tx('collapsePrompt') : tx('expandPrompt')}
                  </Button>
                )}
              </div>
              <div
                style={{
                  fontSize: 12,
                  color: token.colorText,
                  whiteSpace: isPromptExpanded ? 'pre-wrap' : 'normal',
                  fontFamily: isPromptExpanded ? MONO_FONT : undefined,
                  lineHeight: 1.55,
                  wordBreak: 'break-word',
                }}
              >
                {isPromptExpanded ? node.promptTemplate : promptSummary}
              </div>
            </div>

            {/* 节点交付物引用与结构化上下文标签 */}
            {(node.deliverableIds.length > 0 || contextKeys.length > 0) && (
              <Space orientation="vertical" size={6} style={{ width: '100%' }}>
                <Space size={6} wrap>
                  {node.deliverableIds.length > 0 && (
                    <>
                      <Tag
                        icon={<PaperClipOutlined />}
                        color="blue"
                        style={{ marginInlineEnd: 0 }}
                      >
                        {tx('deliverablesLabel', {
                          count: node.deliverableIds.length,
                        })}
                      </Tag>
                      {node.deliverableIds.slice(0, 5).map((id) => (
                        <Tag
                          key={id}
                          style={{
                            fontFamily: MONO_FONT,
                            fontSize: 11,
                            marginInlineEnd: 0,
                          }}
                        >
                          {id}
                        </Tag>
                      ))}
                      {node.deliverableIds.length > 5 && (
                        <Text type="secondary" style={{ fontSize: 11 }}>
                          {`+${node.deliverableIds.length - 5}`}
                        </Text>
                      )}
                    </>
                  )}

                  {contextKeys.length > 0 && (
                    <Space size={4}>
                      <Tag
                        icon={<CodeOutlined />}
                        color="purple"
                        style={{ marginInlineEnd: 0 }}
                      >
                        {tx('contextKeysLabel', { count: contextKeys.length })}
                      </Tag>
                      <Button
                        size="small"
                        type="link"
                        style={{ padding: 0, height: 'auto', fontSize: 12 }}
                        onClick={() => toggleContextExpand(node.nodeKey)}
                      >
                        {isContextExpanded
                          ? tx('hideContextJson')
                          : tx('viewContextJson')}
                      </Button>
                    </Space>
                  )}
                </Space>

                {isContextExpanded && contextKeys.length > 0 && (
                  <pre
                    style={{
                      margin: 0,
                      padding: '8px 10px',
                      borderRadius: token.borderRadius,
                      background: token.colorFillQuaternary,
                      border: `1px solid ${token.colorBorderSecondary}`,
                      fontFamily: MONO_FONT,
                      fontSize: 11,
                      maxHeight: 160,
                      overflow: 'auto',
                    }}
                  >
                    {formatContextForEditor(node.structuredContext)}
                  </pre>
                )}
              </Space>
            )}
          </Space>
        </div>
      </div>
    );
  };

  // 渲染成功结果视图
  const renderSavedResult = (result: SavedDelegationGraph) => (
    <div data-testid="delegation-graph-saved-result">
      <Result
        status="success"
        icon={<CheckCircleOutlined />}
        title={
          result.alreadySaved
            ? tx('resultAlreadySavedTitle')
            : tx('resultCreatedTitle')
        }
        subTitle={
          result.alreadySaved
            ? tx('resultAlreadySavedSubTitle', {
                nodeCount: result.nodeCount,
                edgeCount: result.edgeCount,
              })
            : tx('resultCreatedSubTitle', {
                nodeCount: result.nodeCount,
                edgeCount: result.edgeCount,
              })
        }
        extra={
          <Space wrap>
            {canOpenOrchestrationGraphs && (
              <>
                <Button
                  type="primary"
                  icon={<ArrowRightOutlined />}
                  onClick={() => goToGraphDetail(result.graphId)}
                  data-testid="result-open-graph-detail-btn"
                >
                  {tx('openNewGraphDetail')}
                </Button>
                <Button
                  onClick={goToGraphsList}
                  data-testid="result-go-graphs-list-btn"
                >
                  {tx('goToOrchestrationGraphs')}
                </Button>
              </>
            )}
            <Button type="link" onClick={() => setSavedResult(null)}>
              {tx('backToPreview')}
            </Button>
          </Space>
        }
      >
        <Space orientation="vertical" size={12} style={{ width: '100%' }}>
          {!canOpenOrchestrationGraphs && (
            <Alert
              type="info"
              showIcon
              data-testid="saved-graph-non-admin-hint"
              title={tx('nonAdminResultHintTitle')}
              description={tx('nonAdminResultHintDesc')}
            />
          )}
          <Descriptions size="small" column={2} bordered>
            <Descriptions.Item label={tx('resultGraphName')} span={2}>
              <Text strong>{result.name}</Text>
            </Descriptions.Item>
            <Descriptions.Item label={tx('resultGraphId')} span={2}>
              <Text
                code
                copyable
                style={{ fontFamily: MONO_FONT }}
                data-testid="saved-graph-id-copyable"
              >
                {result.graphId}
              </Text>
            </Descriptions.Item>
            <Descriptions.Item label={tx('resultGraphVersion')}>
              <Tag color="blue">{`v${result.version}`}</Tag>
            </Descriptions.Item>
            <Descriptions.Item label={tx('resultTopologyScale')}>
              {tx('resultScaleDetail', {
                nodeCount: result.nodeCount,
                edgeCount: result.edgeCount,
              })}
            </Descriptions.Item>
          </Descriptions>
        </Space>
      </Result>
    </div>
  );

  // 渲染预览与固化主体（Tab 1）
  const renderPreviewTab = () => {
    if (!preview) return null;

    return (
      <Space orientation="vertical" size={16} style={{ width: '100%' }}>
        {/* 已固化醒目提示与一键跳转 */}
        {effectiveSavedGraphId && (
          <Alert
            type="success"
            showIcon
            icon={<CheckCircleOutlined />}
            data-testid="delegation-graph-already-saved-banner"
            title={tx('alreadySavedTitle')}
            description={
              <Space orientation="vertical" size={8} style={{ width: '100%' }}>
                <span>
                  {tx('alreadySavedDesc', { graphId: effectiveSavedGraphId })}
                </span>
                {canOpenOrchestrationGraphs ? (
                  <Space size={8} wrap>
                    <Button
                      size="small"
                      type="primary"
                      icon={<ArrowRightOutlined />}
                      onClick={() => goToGraphDetail(effectiveSavedGraphId)}
                      data-testid="already-saved-open-detail-btn"
                    >
                      {tx('openSavedGraphDetail')}
                    </Button>
                    <Button
                      size="small"
                      onClick={goToGraphsList}
                      data-testid="already-saved-go-list-btn"
                    >
                      {tx('goToOrchestrationGraphs')}
                    </Button>
                  </Space>
                ) : (
                  <Space
                    orientation="vertical"
                    size={4}
                    style={{ width: '100%' }}
                    data-testid="already-saved-non-admin-hint"
                  >
                    <Space size={6} wrap align="center">
                      <Text type="secondary">{tx('resultGraphId')}</Text>
                      <Text
                        code
                        copyable
                        style={{ fontFamily: MONO_FONT }}
                        data-testid="already-saved-graph-id-copyable"
                      >
                        {effectiveSavedGraphId}
                      </Text>
                    </Space>
                    <Text type="secondary" style={{ fontSize: 12 }}>
                      {tx('nonAdminOrchestrationHint')}
                    </Text>
                  </Space>
                )}
              </Space>
            }
          />
        )}

        {/* 统计概览条 */}
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: 12,
            padding: '10px 14px',
            borderRadius: token.borderRadiusLG,
            background: token.colorFillAlter,
            border: `1px solid ${token.colorBorderSecondary}`,
          }}
          data-testid="delegation-graph-stats-bar"
        >
          <Space size={16} wrap>
            <Space size={6}>
              <ApartmentOutlined style={{ color: token.colorPrimary }} />
              <Text type="secondary">{tx('statNodes')}</Text>
              <Tag color="blue" style={{ marginInlineEnd: 0, fontWeight: 600 }}>
                {tx('unitCount', { count: preview.nodeCount })}
              </Tag>
            </Space>
            <Space size={6}>
              <NodeIndexOutlined style={{ color: token.colorInfo }} />
              <Text type="secondary">{tx('statEdges')}</Text>
              <Tag color="cyan" style={{ marginInlineEnd: 0, fontWeight: 600 }}>
                {tx('unitCount', { count: preview.edgeCount })}
              </Tag>
            </Space>
            <Space size={6}>
              <BranchesOutlined style={{ color: token.colorTextSecondary }} />
              <Text type="secondary">{tx('statDelegations')}</Text>
              <Tag style={{ marginInlineEnd: 0 }}>
                {tx('unitCount', { count: preview.delegations.length })}
              </Tag>
            </Space>
            <Space size={6}>
              <PaperClipOutlined style={{ color: token.colorTextSecondary }} />
              <Text type="secondary">{tx('statDeliverables')}</Text>
              <Tag
                color={
                  topology.totalUniqueDeliverables > 0 ? 'geekblue' : 'default'
                }
                style={{ marginInlineEnd: 0 }}
              >
                {tx('unitCount', { count: topology.totalUniqueDeliverables })}
              </Tag>
            </Space>
          </Space>

          <Button
            size="small"
            icon={<ReloadOutlined />}
            loading={loadingPreview}
            onClick={() => void loadPreview(preview.rootDelegationId)}
            data-testid="delegation-graph-refresh-btn"
          >
            {tx('refreshPreview')}
          </Button>
        </div>

        {/* 拓扑预览卡片 */}
        <Card
          size="small"
          variant="outlined"
          style={{ borderColor: token.colorBorderSecondary }}
          title={
            <Space size={8} wrap>
              <ApartmentOutlined style={{ color: token.colorPrimary }} />
              <span>{tx('topologyCardTitle')}</span>
              <Text type="secondary" style={{ fontSize: 12, fontWeight: 400 }}>
                {tx('topologyCardHint')}
              </Text>
            </Space>
          }
          extra={
            topology.branchEdgeCount > 0 ? (
              <Tag color="purple">
                {tx('branchHint', { count: topology.branchEdgeCount })}
              </Tag>
            ) : null
          }
        >
          {topology.sortedNodes.length === 0 ? (
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={tx('emptyTopology')}
            />
          ) : (
            <Space orientation="vertical" size={12} style={{ width: '100%' }}>
              {/* 顶部紧凑链路总览：员工 A → 员工 B → 员工 C */}
              <div
                style={{
                  padding: '8px 12px',
                  borderRadius: token.borderRadius,
                  background: token.colorFillQuaternary,
                  border: `1px solid ${token.colorBorderSecondary}`,
                  display: 'flex',
                  alignItems: 'center',
                  flexWrap: 'wrap',
                  gap: 6,
                }}
                data-testid="delegation-graph-flow-strip"
              >
                <Text
                  type="secondary"
                  style={{ fontSize: 12, marginInlineEnd: 4 }}
                >
                  {tx('flowOverviewLabel')}
                </Text>
                {topology.sortedNodes.map((node, index) => (
                  <Space key={node.nodeKey} size={6}>
                    <Tag
                      color={node.stepOrder === 1 ? 'blue' : 'default'}
                      style={{ marginInlineEnd: 0 }}
                    >
                      {`${node.stepOrder}. ${displayEmployeeName(
                        node.employeeName,
                        node.employeeId,
                      )}`}
                    </Tag>
                    {index < topology.sortedNodes.length - 1 && (
                      <ArrowRightOutlined
                        style={{
                          fontSize: 11,
                          color: token.colorTextTertiary,
                        }}
                      />
                    )}
                  </Space>
                ))}
              </div>

              {/* 详细节点卡片流与交接边 */}
              <div
                style={{
                  maxHeight: 340,
                  overflowY: 'auto',
                  paddingInlineEnd: 4,
                }}
              >
                <Space
                  orientation="vertical"
                  size={4}
                  style={{ width: '100%' }}
                >
                  {topology.sortedNodes.map(renderNodeItem)}
                </Space>
              </div>
            </Space>
          )}
        </Card>

        {/* 固化配置表单（未固化时可自定义名称与描述；已固化时给出清晰说明避免误解） */}
        <Divider style={{ margin: '4px 0' }} />
        {preview.savedGraphId ? (
          <Text type="secondary" style={{ fontSize: 13 }}>
            {tx(
              canOpenOrchestrationGraphs
                ? 'alreadySavedFormHint'
                : 'alreadySavedFormHintNonAdmin',
              { graphId: preview.savedGraphId },
            )}
          </Text>
        ) : (
          <div>
            <Text strong style={{ display: 'block', marginBottom: 10 }}>
              {tx('saveFormTitle')}
            </Text>
            <Form layout="vertical">
              <Form.Item
                label={tx('fieldGraphName')}
                validateStatus={graphNameError ? 'error' : undefined}
                help={graphNameError ?? undefined}
              >
                <Input
                  value={graphName}
                  onChange={(e) => {
                    const next = e.target.value;
                    setGraphName(next);
                    if (next.trim().length <= GRAPH_NAME_MAX_LENGTH) {
                      setGraphNameError(null);
                    }
                  }}
                  disabled={savingGraph}
                  maxLength={GRAPH_NAME_MAX_LENGTH}
                  showCount
                  placeholder={tx('fieldGraphNamePlaceholder', {
                    suggested: preview.suggestedName,
                  })}
                  data-testid="save-graph-name-input"
                />
              </Form.Item>

              <Form.Item
                label={tx('fieldGraphDesc')}
                style={{ marginBottom: 0 }}
                validateStatus={graphDescError ? 'error' : undefined}
                help={graphDescError ?? undefined}
              >
                <Input.TextArea
                  rows={2}
                  value={graphDescription}
                  onChange={(e) => {
                    const next = e.target.value;
                    setGraphDescription(next);
                    if (next.trim().length <= GRAPH_DESCRIPTION_MAX_LENGTH) {
                      setGraphDescError(null);
                    }
                  }}
                  disabled={savingGraph}
                  maxLength={GRAPH_DESCRIPTION_MAX_LENGTH}
                  showCount
                  placeholder={tx('fieldGraphDescPlaceholder')}
                  data-testid="save-graph-desc-input"
                />
              </Form.Item>
            </Form>
          </div>
        )}
      </Space>
    );
  };

  // 渲染弹窗主体内容
  const renderBody = () => {
    if (!rootDelegationId) {
      return (
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={tx('emptyRoot')}
        />
      );
    }

    if (loadingPreview && !preview) {
      return <LoadingState tip={tx('loadingPreview')} />;
    }

    if (previewError && !preview) {
      return (
        <StateError
          error={previewError}
          title={tx('previewErrorTitle')}
          onRetry={() => void loadPreview(rootDelegationId)}
        />
      );
    }

    if (savedResult) {
      return renderSavedResult(savedResult);
    }

    if (!preview) {
      return (
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={tx('emptyTopology')}
        />
      );
    }

    return (
      <Tabs
        activeKey={activeTab}
        onChange={(key) => setActiveTab(key as ModalTabKey)}
        items={[
          {
            key: 'preview',
            label: (
              <Space size={6}>
                <ApartmentOutlined />
                <span>{tx('tabPreviewAndSave')}</span>
              </Space>
            ),
            children: renderPreviewTab(),
          },
          {
            key: 'handoff',
            label: (
              <Space size={6}>
                <PaperClipOutlined />
                <span>{tx('tabHandoffDeliverables')}</span>
                {topology.totalUniqueDeliverables > 0 && (
                  <Badge
                    count={topology.totalUniqueDeliverables}
                    size="small"
                    color={token.colorPrimary}
                  />
                )}
              </Space>
            ),
            children: (
              <DelegationHandoffDeliverablesPanel
                delegations={preview.delegations}
                nodes={preview.nodes}
                selectedDelegationId={focusedDelegationId}
                onSelectDelegation={setFocusedDelegationId}
                onUpdated={handleHandoffUpdated}
                onBackToPreview={() => setActiveTab('preview')}
              />
            ),
          },
        ]}
      />
    );
  };

  return (
    <Modal
      open={open}
      onCancel={onClose}
      footer={renderFooter()}
      width={780}
      destroyOnHidden
      styles={{ body: { paddingTop: 8 } }}
      title={
        <Space orientation="vertical" size={2}>
          <Space size={8}>
            <BranchesOutlined style={{ color: token.colorPrimary }} />
            <span>{tx('modalTitle')}</span>
          </Space>
          <Text type="secondary" style={{ fontSize: 12, fontWeight: 400 }}>
            {tx('modalSubtitle')}
          </Text>
        </Space>
      }
      data-testid="save-delegation-as-graph-modal"
    >
      {renderBody()}
    </Modal>
  );
}

export default SaveDelegationAsGraphModal;
