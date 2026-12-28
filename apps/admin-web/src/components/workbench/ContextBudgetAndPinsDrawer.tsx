// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1322 > 900、ContextBudgetAndPinsDrawer@L442 函数体 964 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * Wave 56 工作台「上下文预算拆解与固定上下文」抽屉（对齐 BE-7 `/api/agent/context-pins`）。
 *
 * 核心能力：
 * 1. Stale-session 安全：抽屉打开期间 `sessionId` 变化时，立即中止在途请求并清空旧会话状态；
 * 2. 8 层 Token 预算可视化条（systemPrompt / workspaceRules / toolSchemas / pinnedContext /
 *    kbRag / conversationHistory / toolOutputs / reservedOutput）及精确数值与占比；
 * 3. 多窗口（32k / 64k / 128k / 200k）存活模拟器，调用 `POST /agent/context-pins/pack-preview`
 *    对比存活/截断/驱逐条目与剩余余量（支持未保存固定项干跑预览）；
 * 4. 固定上下文管理器（最多 20 条，支持 file/fact/step/url/rule 与 critical/high/normal），
 *    通过 `PUT /agent/context-pins/sessions/:sessionId/pins` 原子落库。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Button,
  Drawer,
  Empty,
  Input,
  Select,
  Space,
  Spin,
  Tooltip,
  Typography,
} from 'antd';
import {
  CheckCircleOutlined,
  DeleteOutlined,
  EditOutlined,
  ExclamationCircleOutlined,
  ExperimentOutlined,
  FileTextOutlined,
  InfoCircleOutlined,
  LinkOutlined,
  OrderedListOutlined,
  PlusOutlined,
  PushpinOutlined,
  ReloadOutlined,
  SafetyOutlined,
  SaveOutlined,
  ThunderboltOutlined,
} from '@ant-design/icons';
import { isCancel } from 'axios';
import { useTranslation } from 'react-i18next';
import {
  fetchSessionContextBreakdown,
  previewContextPack,
  updateSessionContextPins,
} from '../../api/contextPinsSandbox';
import { useIsMobile } from '../../hooks/useIsMobile';
import { getErrMsg } from '../../utils/error';
import { groupDigits } from '../../utils/number-format';
import { formatDateTime } from '../../utils/timeFormat';
import { message } from '../../utils/toast';
import {
  CONTEXT_LAYER_KEYS,
  CONTEXT_PINS_MAX_ITEMS,
  CONTEXT_PIN_CONTENT_MAX_CHARS,
  CONTEXT_PIN_LABEL_MAX_CHARS,
  CONTEXT_WINDOW_PRESETS,
  PINNED_CONTEXT_KINDS,
  PINNED_CONTEXT_PRIORITIES,
  RESERVED_OUTPUT_TOKENS_DEFAULT,
  computeLayerShares,
  estimatePinTokens,
  formatWindowLabel,
  type ContextBudgetAndPinsDrawerProps,
  type ContextLayerKey,
  type ContextPackItemDecision,
  type ContextPackTier,
  type ContextPackingWindowResult,
  type PackItemStatus,
  type PackPreviewResponseDto,
  type PinnedContextItem,
  type PinnedContextItemInputDto,
  type PinnedContextKind,
  type PinnedContextPriority,
  type SessionBreakdownResponseDto,
} from './contextPinsSandboxTypes';
import './context-pins-sandbox.css';

export type { ContextBudgetAndPinsDrawerProps };

const { Text } = Typography;

type SurvivalFilter = 'all' | PackItemStatus;

const LAYER_CSS_VAR: Record<ContextLayerKey, string> = {
  systemPrompt: 'var(--acf-cps-layer-system)',
  workspaceRules: 'var(--acf-cps-layer-rules)',
  toolSchemas: 'var(--acf-cps-layer-tools)',
  pinnedContext: 'var(--acf-cps-layer-pins)',
  kbRag: 'var(--acf-cps-layer-kb)',
  conversationHistory: 'var(--acf-cps-layer-history)',
  toolOutputs: 'var(--acf-cps-layer-outputs)',
  reservedOutput: 'var(--acf-cps-layer-reserved)',
};

function isAbortLikeError(err: unknown): boolean {
  if (isCancel(err)) return true;
  if (err instanceof DOMException && err.name === 'AbortError') return true;
  if (err && typeof err === 'object') {
    const rec = err as { name?: unknown; code?: unknown };
    if (rec.name === 'AbortError' || rec.name === 'CanceledError' || rec.code === 'ERR_CANCELED') {
      return true;
    }
  }
  return false;
}

function toPinInputs(items: readonly PinnedContextItem[]): PinnedContextItemInputDto[] {
  return items.map((item) => ({
    id: item.id,
    kind: item.kind,
    label: item.label,
    content: item.content,
    priority: item.priority,
  }));
}

function renderKindIcon(kind: PinnedContextKind) {
  switch (kind) {
    case 'file':
      return <FileTextOutlined aria-hidden />;
    case 'url':
      return <LinkOutlined aria-hidden />;
    case 'step':
      return <OrderedListOutlined aria-hidden />;
    case 'rule':
      return <SafetyOutlined aria-hidden />;
    case 'fact':
    default:
      return <InfoCircleOutlined aria-hidden />;
  }
}

function priorityPillClass(priority: PinnedContextPriority): string {
  if (priority === 'critical') return 'acf-cps-pill acf-cps-pill--danger';
  if (priority === 'high') return 'acf-cps-pill acf-cps-pill--warn';
  return 'acf-cps-pill acf-cps-pill--neutral';
}

function statusPillClass(status: PackItemStatus): string {
  if (status === 'survive') return 'acf-cps-pill acf-cps-pill--ok';
  if (status === 'truncated') return 'acf-cps-pill acf-cps-pill--warn';
  return 'acf-cps-pill acf-cps-pill--danger';
}

interface DrawerCopy {
  title: string;
  refreshBtn: string;
  noSessionTitle: string;
  noSessionDesc: string;
  loadErrorFallback: string;
  previewErrorFallback: string;
  saveErrorFallback: string;
  retryBtn: string;
  breakdownTitle: string;
  totalEstimated: (tokens: string) => string;
  stepCountMeta: (steps: number, kind: string) => string;
  unsavedPreviewTag: string;
  barAriaLabel: (total: string) => string;
  simulatorTitle: string;
  recommendedWindow: (label: string) => string;
  simulateBtn: string;
  simulatingBtn: string;
  tabFits: string;
  tabOverflow: (evicted: number, truncated: number) => string;
  metricAvailable: string;
  metricUsed: string;
  metricHeadroom: string;
  metricSurvival: string;
  pinsSurvivedHint: (survived: number, total: number) => string;
  filterAll: string;
  filterSurvive: string;
  filterTruncated: string;
  filterEvicted: string;
  emptyItems: string;
  emptyFilteredItems: string;
  allocatedRatio: (allocated: string, estimated: string) => string;
  truncatedDelta: (truncated: string) => string;
  pinsTitle: string;
  pinsQuota: (count: number, max: number) => string;
  addPinBtn: string;
  maxPinsReachedTip: (max: number) => string;
  editorNewTitle: string;
  editorEditTitle: string;
  fieldKind: string;
  fieldPriority: string;
  fieldLabel: string;
  fieldLabelPlaceholder: string;
  fieldContent: string;
  fieldContentPlaceholder: string;
  editorCancelBtn: string;
  editorApplyBtn: string;
  editorValidationLabelRequired: string;
  editorValidationContentRequired: string;
  editorValidationMaxReached: (max: number) => string;
  estTokensTag: (tokens: string) => string;
  charCounter: (len: number, max: number) => string;
  emptyPins: string;
  editPinBtn: string;
  removePinBtn: string;
  unsavedBanner: string;
  previewUnsavedBtn: string;
  discardBtn: string;
  savePinsBtn: string;
  savingPinsBtn: string;
  savedToast: (count: number) => string;
  savedAtLabel: (time: string) => string;
  closeBtn: string;
  layerLabels: Record<ContextLayerKey, string>;
  kindLabels: Record<PinnedContextKind, string>;
  priorityLabels: Record<PinnedContextPriority, string>;
  tierLabels: Record<ContextPackTier, string>;
  statusLabels: Record<PackItemStatus, string>;
  evictionReasons: Record<string, string>;
}

const ZH_COPY: DrawerCopy = {
  title: '上下文预算与固定项',
  refreshBtn: '刷新',
  noSessionTitle: '未选择会话',
  noSessionDesc: '请选择一个有效工作台会话后，再查看上下文预算拆解与固定项。',
  loadErrorFallback: '加载上下文预算拆解失败',
  previewErrorFallback: '多窗口存活模拟失败',
  saveErrorFallback: '保存固定上下文失败',
  retryBtn: '重试',
  breakdownTitle: '8 层上下文 Token 拆解',
  totalEstimated: (tokens) => `总计 ~${tokens} tokens`,
  stepCountMeta: (steps, kind) => `${steps} 步 · ${kind}`,
  unsavedPreviewTag: '含未保存固定项预演',
  barAriaLabel: (total) => `8 层上下文预算分布条，总计约 ${total} tokens`,
  simulatorTitle: '多窗口存活模拟器',
  recommendedWindow: (label) => `建议窗口 >= ${label}`,
  simulateBtn: '重新模拟',
  simulatingBtn: '模拟中…',
  tabFits: '完整装入',
  tabOverflow: (evicted, truncated) => `驱逐 ${evicted} · 截断 ${truncated}`,
  metricAvailable: '可用输入预算',
  metricUsed: '预计占用',
  metricHeadroom: '剩余余量',
  metricSurvival: '条目存活',
  pinsSurvivedHint: (survived, total) => `固定项存活 ${survived}/${total}`,
  filterAll: '全部',
  filterSurvive: '存活',
  filterTruncated: '截断',
  filterEvicted: '驱逐',
  emptyItems: '当前窗口暂无可打包条目。',
  emptyFilteredItems: '该筛选条件下无匹配条目。',
  allocatedRatio: (allocated, estimated) => `${allocated} / ${estimated} tokens`,
  truncatedDelta: (truncated) => `截断 -${truncated}`,
  pinsTitle: '固定上下文管理',
  pinsQuota: (count, max) => `${count} / ${max}`,
  addPinBtn: '新增固定项',
  maxPinsReachedTip: (max) => `已达固定项上限（最多 ${max} 条）`,
  editorNewTitle: '新增固定上下文',
  editorEditTitle: '编辑固定上下文',
  fieldKind: '类型',
  fieldPriority: '优先级',
  fieldLabel: '标题',
  fieldLabelPlaceholder: '例如：支付超时 SLA 约束 / 关键配置文件路径',
  fieldContent: '固定内容',
  fieldContentPlaceholder: '输入需要在长对话中优先保留的事实、规则、文件片段或步骤摘要…',
  editorCancelBtn: '取消',
  editorApplyBtn: '暂存到列表',
  editorValidationLabelRequired: '请填写固定项标题。',
  editorValidationContentRequired: '请填写固定项内容。',
  editorValidationMaxReached: (max) => `最多只能固定 ${max} 条上下文。`,
  estTokensTag: (tokens) => `~${tokens} tokens`,
  charCounter: (len, max) => `${len} / ${max} 字符`,
  emptyPins: '暂无固定上下文。添加关键文件、规则或事实可在上下文窗口紧张时优先保留。',
  editPinBtn: '编辑',
  removePinBtn: '移除',
  unsavedBanner: '固定项存在未保存修改。你可以先点击「预演影响」查看多窗口变化，再保存落库。',
  previewUnsavedBtn: '预演影响',
  discardBtn: '撤销修改',
  savePinsBtn: '保存固定项',
  savingPinsBtn: '保存中…',
  savedToast: (count) => `已保存 ${count} 条固定上下文`,
  savedAtLabel: (time) => `最近保存：${time}`,
  closeBtn: '关闭',
  layerLabels: {
    systemPrompt: '系统提示词',
    workspaceRules: '工作区规则',
    toolSchemas: '工具定义',
    pinnedContext: '固定上下文',
    kbRag: '知识库检索',
    conversationHistory: '对话历史',
    toolOutputs: '工具输出',
    reservedOutput: '输出预留',
  },
  kindLabels: {
    file: '文件',
    fact: '事实',
    step: '步骤',
    url: '链接',
    rule: '规则',
  },
  priorityLabels: {
    critical: '极高',
    high: '高',
    normal: '普通',
  },
  tierLabels: {
    pinned: '固定层',
    system: '系统层',
    recent_turns: '近期对话',
    kb_rag: '知识库',
    old_tool_outputs: '历史工具输出',
  },
  statusLabels: {
    survive: '存活',
    truncated: '截断',
    evicted: '驱逐',
  },
  evictionReasons: {
    window_budget_truncated: '窗口预算不足，尾部截断',
    pinned_budget_truncated: '固定层超出窗口预算，部分截断',
    window_budget_exhausted: '窗口预算耗尽，整条驱逐',
    pinned_exceeds_window: '固定项体积超过窗口容量',
    system_exceeds_window: '系统指令超出窗口容量',
    below_min_truncation_threshold: '剩余预算低于最小截断阈值',
    non_truncatable_overflow: '不可截断条目溢出窗口',
  },
};

const EN_COPY: DrawerCopy = {
  title: 'Context Budget & Pinned Context',
  refreshBtn: 'Refresh',
  noSessionTitle: 'No active session',
  noSessionDesc: 'Select a valid workbench session to inspect context budget layers and pinned items.',
  loadErrorFallback: 'Failed to load context budget breakdown',
  previewErrorFallback: 'Failed to run multi-window survival preview',
  saveErrorFallback: 'Failed to save pinned context items',
  retryBtn: 'Retry',
  breakdownTitle: '8-Layer Token Breakdown',
  totalEstimated: (tokens) => `Total ~${tokens} tokens`,
  stepCountMeta: (steps, kind) => `${steps} steps - ${kind}`,
  unsavedPreviewTag: 'Dry-run with unsaved pins',
  barAriaLabel: (total) => `8-layer context token distribution bar totaling ~${total} tokens`,
  simulatorTitle: 'Multi-Window Survival Simulator',
  recommendedWindow: (label) => `Recommended >= ${label}`,
  simulateBtn: 'Re-simulate',
  simulatingBtn: 'Simulating...',
  tabFits: 'Fits completely',
  tabOverflow: (evicted, truncated) => `${evicted} evicted, ${truncated} truncated`,
  metricAvailable: 'Available Input Budget',
  metricUsed: 'Total Used',
  metricHeadroom: 'Remaining Headroom',
  metricSurvival: 'Item Survival',
  pinsSurvivedHint: (survived, total) => `Pins survived ${survived}/${total}`,
  filterAll: 'All',
  filterSurvive: 'Survive',
  filterTruncated: 'Truncated',
  filterEvicted: 'Evicted',
  emptyItems: 'No packable context items in this window.',
  emptyFilteredItems: 'No items match this status filter.',
  allocatedRatio: (allocated, estimated) => `${allocated} / ${estimated} tokens`,
  truncatedDelta: (truncated) => `-${truncated} trimmed`,
  pinsTitle: 'Pinned Context Manager',
  pinsQuota: (count, max) => `${count} / ${max}`,
  addPinBtn: 'Add Pin',
  maxPinsReachedTip: (max) => `Maximum of ${max} pinned items reached`,
  editorNewTitle: 'Add Pinned Context Item',
  editorEditTitle: 'Edit Pinned Context Item',
  fieldKind: 'Kind',
  fieldPriority: 'Priority',
  fieldLabel: 'Label',
  fieldLabelPlaceholder: 'e.g. Payment SLA constraint or key config file path',
  fieldContent: 'Content',
  fieldContentPlaceholder: 'Enter facts, rules, file excerpts, or step summaries to keep across turns...',
  editorCancelBtn: 'Cancel',
  editorApplyBtn: 'Stage Item',
  editorValidationLabelRequired: 'Please enter a label for this pinned item.',
  editorValidationContentRequired: 'Please enter content for this pinned item.',
  editorValidationMaxReached: (max) => `You can pin at most ${max} items per session.`,
  estTokensTag: (tokens) => `~${tokens} tokens`,
  charCounter: (len, max) => `${len} / ${max} chars`,
  emptyPins: 'No pinned context items yet. Pin key files, rules, or facts so they survive tight context windows.',
  editPinBtn: 'Edit',
  removePinBtn: 'Remove',
  unsavedBanner: 'You have unsaved pin changes. Preview their multi-window survival impact or save to persist.',
  previewUnsavedBtn: 'Preview Impact',
  discardBtn: 'Discard',
  savePinsBtn: 'Save Pins',
  savingPinsBtn: 'Saving...',
  savedToast: (count) => `Saved ${count} pinned context items`,
  savedAtLabel: (time) => `Last saved: ${time}`,
  closeBtn: 'Close',
  layerLabels: {
    systemPrompt: 'System Prompt',
    workspaceRules: 'Workspace Rules',
    toolSchemas: 'Tool Schemas',
    pinnedContext: 'Pinned Context',
    kbRag: 'KB / RAG',
    conversationHistory: 'Conversation History',
    toolOutputs: 'Tool Outputs',
    reservedOutput: 'Reserved Output',
  },
  kindLabels: {
    file: 'File',
    fact: 'Fact',
    step: 'Step',
    url: 'URL',
    rule: 'Rule',
  },
  priorityLabels: {
    critical: 'Critical',
    high: 'High',
    normal: 'Normal',
  },
  tierLabels: {
    pinned: 'Pinned',
    system: 'System',
    recent_turns: 'Recent Turns',
    kb_rag: 'KB / RAG',
    old_tool_outputs: 'Old Tool Outputs',
  },
  statusLabels: {
    survive: 'Survive',
    truncated: 'Truncated',
    evicted: 'Evicted',
  },
  evictionReasons: {
    window_budget_truncated: 'Truncated to fit window budget',
    pinned_budget_truncated: 'Pinned layer exceeded window and was trimmed',
    window_budget_exhausted: 'Evicted because window budget was exhausted',
    pinned_exceeds_window: 'Pinned item exceeds window capacity',
    system_exceeds_window: 'System prompt exceeds window capacity',
    below_min_truncation_threshold: 'Remaining budget below minimum truncation threshold',
    non_truncatable_overflow: 'Non-truncatable item overflowed budget',
  },
};

export function ContextBudgetAndPinsDrawer({
  open,
  sessionId,
  onClose,
  sessionTitle = null,
  onPinsSaved,
}: ContextBudgetAndPinsDrawerProps) {
  const { i18n } = useTranslation();
  const isEn = (i18n.resolvedLanguage ?? i18n.language ?? 'zh').toLowerCase().startsWith('en');
  const copy = isEn ? EN_COPY : ZH_COPY;
  const isMobile = useIsMobile();

  const trimmedSessionId = sessionId?.trim() || '';

  const [breakdownData, setBreakdownData] = useState<SessionBreakdownResponseDto | null>(null);
  const [packPreview, setPackPreview] = useState<PackPreviewResponseDto | null>(null);
  const [loading, setLoading] = useState(false);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [previewErrorMsg, setPreviewErrorMsg] = useState<string | null>(null);

  const [activeWindow, setActiveWindow] = useState<number>(CONTEXT_WINDOW_PRESETS[2]);
  const [survivalFilter, setSurvivalFilter] = useState<SurvivalFilter>('all');

  const [draftPins, setDraftPins] = useState<PinnedContextItem[]>([]);
  const [dirty, setDirty] = useState(false);
  const [lastSavedAt, setLastSavedAt] = useState<string | null>(null);

  // Pin inline editor state
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingPinId, setEditingPinId] = useState<string | null>(null);
  const [formKind, setFormKind] = useState<PinnedContextKind>('fact');
  const [formPriority, setFormPriority] = useState<PinnedContextPriority>('high');
  const [formLabel, setFormLabel] = useState('');
  const [formContent, setFormContent] = useState('');
  const [formError, setFormError] = useState<string | null>(null);

  const breakdownAbortRef = useRef<AbortController | null>(null);
  const previewAbortRef = useRef<AbortController | null>(null);
  const saveAbortRef = useRef<AbortController | null>(null);
  const breakdownSeqRef = useRef(0);
  const previewSeqRef = useRef(0);
  const saveSeqRef = useRef(0);
  const localPinCounterRef = useRef(0);

  const abortAllInFlight = useCallback(() => {
    breakdownAbortRef.current?.abort();
    breakdownAbortRef.current = null;
    previewAbortRef.current?.abort();
    previewAbortRef.current = null;
    saveAbortRef.current?.abort();
    saveAbortRef.current = null;
  }, []);

  const resetAllSessionState = useCallback(() => {
    setBreakdownData(null);
    setPackPreview(null);
    setLoading(false);
    setPreviewLoading(false);
    setSaving(false);
    setErrorMsg(null);
    setPreviewErrorMsg(null);
    setActiveWindow(CONTEXT_WINDOW_PRESETS[2]);
    setSurvivalFilter('all');
    setDraftPins([]);
    setDirty(false);
    setLastSavedAt(null);
    setEditorOpen(false);
    setEditingPinId(null);
    setFormKind('fact');
    setFormPriority('high');
    setFormLabel('');
    setFormContent('');
    setFormError(null);
  }, []);

  const loadBreakdown = useCallback(
    async (sid: string) => {
      if (!sid) return;
      breakdownAbortRef.current?.abort();
      const controller = new AbortController();
      breakdownAbortRef.current = controller;
      const seq = ++breakdownSeqRef.current;

      setLoading(true);
      setErrorMsg(null);
      try {
        const res = await fetchSessionContextBreakdown(
          sid,
          { reservedOutputTokens: RESERVED_OUTPUT_TOKENS_DEFAULT },
          controller.signal,
        );
        if (controller.signal.aborted || seq !== breakdownSeqRef.current) return;
        setBreakdownData(res);
        setDraftPins(res.pinnedItems);
        setDirty(false);
        setPackPreview(null);
        setPreviewErrorMsg(null);
      } catch (err: unknown) {
        if (controller.signal.aborted || isAbortLikeError(err)) return;
        if (seq !== breakdownSeqRef.current) return;
        setErrorMsg(getErrMsg(err, copy.loadErrorFallback));
      } finally {
        if (!controller.signal.aborted && seq === breakdownSeqRef.current) {
          setLoading(false);
        }
      }
    },
    [copy.loadErrorFallback],
  );

  const runPackPreview = useCallback(
    async (
      sid: string,
      options?: { pinsOverride?: PinnedContextItem[]; selectedWindow?: number },
    ) => {
      if (!sid) return;
      previewAbortRef.current?.abort();
      const controller = new AbortController();
      previewAbortRef.current = controller;
      const seq = ++previewSeqRef.current;

      setPreviewLoading(true);
      setPreviewErrorMsg(null);
      try {
        const res = await previewContextPack(
          {
            sessionId: sid,
            targetWindows: [...CONTEXT_WINDOW_PRESETS],
            reservedOutputTokens: RESERVED_OUTPUT_TOKENS_DEFAULT,
            ...(options?.pinsOverride !== undefined
              ? { pinsOverride: toPinInputs(options.pinsOverride) }
              : {}),
          },
          controller.signal,
        );
        if (controller.signal.aborted || seq !== previewSeqRef.current) return;
        setPackPreview(res);
        if (options?.selectedWindow) {
          setActiveWindow(options.selectedWindow);
        }
      } catch (err: unknown) {
        if (controller.signal.aborted || isAbortLikeError(err)) return;
        if (seq !== previewSeqRef.current) return;
        setPreviewErrorMsg(getErrMsg(err, copy.previewErrorFallback));
      } finally {
        if (!controller.signal.aborted && seq === previewSeqRef.current) {
          setPreviewLoading(false);
        }
      }
    },
    [copy.previewErrorFallback],
  );

  // Stale-session safety: whenever sessionId changes while open (or drawer closes),
  // abort all in-flight calls, bump sequence tokens, and synchronously wipe state.
  useEffect(() => {
    abortAllInFlight();
    breakdownSeqRef.current += 1;
    previewSeqRef.current += 1;
    saveSeqRef.current += 1;
    resetAllSessionState();

    if (open && trimmedSessionId) {
      void loadBreakdown(trimmedSessionId);
    }

    return () => {
      abortAllInFlight();
      breakdownSeqRef.current += 1;
      previewSeqRef.current += 1;
      saveSeqRef.current += 1;
    };
  }, [open, trimmedSessionId, abortAllInFlight, resetAllSessionState, loadBreakdown]);

  const maxPinnedItems = breakdownData?.maxPinnedItems ?? CONTEXT_PINS_MAX_ITEMS;
  const maxPinnedContentChars =
    breakdownData?.maxPinnedContentChars ?? CONTEXT_PIN_CONTENT_MAX_CHARS;

  const effectiveBreakdown = packPreview?.breakdown ?? breakdownData?.breakdown ?? null;
  const effectiveWindows = useMemo(
    () => packPreview?.windows ?? breakdownData?.windows ?? [],
    [packPreview?.windows, breakdownData?.windows],
  );
  const recommendedMinWindow =
    packPreview?.recommendedMinWindowTokens ?? breakdownData?.recommendedMinWindowTokens ?? null;

  const layerShares = useMemo(
    () => computeLayerShares(effectiveBreakdown),
    [effectiveBreakdown],
  );

  const windowMap = useMemo(() => {
    const map = new Map<number, ContextPackingWindowResult>();
    for (const w of effectiveWindows) {
      map.set(w.targetWindowTokens, w);
    }
    return map;
  }, [effectiveWindows]);

  const selectedWindowResult = useMemo<ContextPackingWindowResult | null>(() => {
    return windowMap.get(activeWindow) ?? effectiveWindows[0] ?? null;
  }, [windowMap, activeWindow, effectiveWindows]);

  const filteredDecisions = useMemo<ContextPackItemDecision[]>(() => {
    const list = selectedWindowResult?.items ?? [];
    if (survivalFilter === 'all') return list;
    return list.filter((item) => item.status === survivalFilter);
  }, [selectedWindowResult, survivalFilter]);

  const handleSelectWindow = (windowTokens: number) => {
    setActiveWindow(windowTokens);
    if (!trimmedSessionId) return;
    void runPackPreview(trimmedSessionId, {
      selectedWindow: windowTokens,
      ...(dirty ? { pinsOverride: draftPins } : {}),
    });
  };

  const handleManualSimulate = () => {
    if (!trimmedSessionId) return;
    void runPackPreview(trimmedSessionId, {
      selectedWindow: activeWindow,
      ...(dirty ? { pinsOverride: draftPins } : {}),
    });
  };

  const openAddPinEditor = () => {
    setEditingPinId(null);
    setFormKind('fact');
    setFormPriority('high');
    setFormLabel('');
    setFormContent('');
    setFormError(null);
    setEditorOpen(true);
  };

  const openEditPinEditor = (pin: PinnedContextItem) => {
    setEditingPinId(pin.id);
    setFormKind(pin.kind);
    setFormPriority(pin.priority);
    setFormLabel(pin.label);
    setFormContent(pin.content);
    setFormError(null);
    setEditorOpen(true);
  };

  const closePinEditor = () => {
    setEditorOpen(false);
    setEditingPinId(null);
    setFormError(null);
  };

  const handleStagePin = () => {
    const trimmedLabel = formLabel.trim();
    const trimmedContent = formContent.trim();
    if (!trimmedLabel) {
      setFormError(copy.editorValidationLabelRequired);
      return;
    }
    if (!trimmedContent) {
      setFormError(copy.editorValidationContentRequired);
      return;
    }

    if (editingPinId) {
      setDraftPins((prev) =>
        prev.map((item) =>
          item.id === editingPinId
            ? {
                ...item,
                kind: formKind,
                priority: formPriority,
                label: trimmedLabel.slice(0, CONTEXT_PIN_LABEL_MAX_CHARS),
                content: formContent.slice(0, maxPinnedContentChars),
                estimatedTokens: estimatePinTokens(trimmedLabel, formContent),
              }
            : item,
        ),
      );
    } else {
      if (draftPins.length >= maxPinnedItems) {
        setFormError(copy.editorValidationMaxReached(maxPinnedItems));
        return;
      }
      localPinCounterRef.current += 1;
      const existingIds = new Set(draftPins.map((p) => p.id));
      let nextId = `pin-${Date.now()}-${localPinCounterRef.current}`;
      while (existingIds.has(nextId)) {
        localPinCounterRef.current += 1;
        nextId = `pin-${Date.now()}-${localPinCounterRef.current}`;
      }
      const nextPin: PinnedContextItem = {
        id: nextId,
        kind: formKind,
        priority: formPriority,
        label: trimmedLabel.slice(0, CONTEXT_PIN_LABEL_MAX_CHARS),
        content: formContent.slice(0, maxPinnedContentChars),
        estimatedTokens: estimatePinTokens(trimmedLabel, formContent),
      };
      setDraftPins((prev) => [...prev, nextPin]);
    }

    setDirty(true);
    closePinEditor();
  };

  const handleRemovePin = (pinId: string) => {
    setDraftPins((prev) => prev.filter((item) => item.id !== pinId));
    setDirty(true);
    if (editingPinId === pinId) {
      closePinEditor();
    }
  };

  const handleDiscardDraft = () => {
    setDraftPins(breakdownData?.pinnedItems ?? []);
    setDirty(false);
    setPackPreview(null);
    closePinEditor();
  };

  const handleSavePins = async () => {
    if (!trimmedSessionId || saving) return;
    saveAbortRef.current?.abort();
    const controller = new AbortController();
    saveAbortRef.current = controller;
    const seq = ++saveSeqRef.current;

    setSaving(true);
    setErrorMsg(null);
    try {
      const res = await updateSessionContextPins(
        trimmedSessionId,
        {
          items: toPinInputs(draftPins),
          reservedOutputTokens: RESERVED_OUTPUT_TOKENS_DEFAULT,
        },
        controller.signal,
      );
      if (controller.signal.aborted || seq !== saveSeqRef.current) return;
      setBreakdownData(res);
      setDraftPins(res.pinnedItems);
      setDirty(false);
      setPackPreview(null);
      setPreviewErrorMsg(null);
      setLastSavedAt(res.updatedAt || null);
      message.success(copy.savedToast(res.pinnedItems.length));
      onPinsSaved?.(res);
    } catch (err: unknown) {
      if (controller.signal.aborted || isAbortLikeError(err)) return;
      if (seq !== saveSeqRef.current) return;
      const errText = getErrMsg(err, copy.saveErrorFallback);
      setErrorMsg(errText);
      message.error(errText);
    } finally {
      if (!controller.signal.aborted && seq === saveSeqRef.current) {
        setSaving(false);
      }
    }
  };

  const headroomToneClass = (headroom: number) => {
    if (headroom < 0) return 'acf-cps-pill acf-cps-pill--danger';
    if (headroom < 4_000) return 'acf-cps-pill acf-cps-pill--warn';
    return 'acf-cps-pill acf-cps-pill--ok';
  };

  const formatEvictionReason = (reason: string | null): string => {
    if (!reason) return '';
    return copy.evictionReasons[reason] ?? reason;
  };

  return (
    <Drawer
      open={open}
      onClose={onClose}
      size={isMobile ? '100%' : 700}
      destroyOnHidden={false}
      title={
        <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
          <Space size={8}>
            <PushpinOutlined style={{ color: 'var(--acf-color-primary)' }} aria-hidden />
            <span>{copy.title}</span>
          </Space>
          {sessionTitle?.trim() ? (
            <Text type="secondary" ellipsis style={{ fontSize: 12, maxWidth: 460 }}>
              {sessionTitle.trim()}
            </Text>
          ) : null}
        </div>
      }
      extra={
        <Button
          size="small"
          icon={<ReloadOutlined aria-hidden />}
          disabled={!trimmedSessionId}
          loading={loading}
          data-testid="context-drawer-refresh"
          onClick={() => trimmedSessionId && void loadBreakdown(trimmedSessionId)}
        >
          {copy.refreshBtn}
        </Button>
      }
      footer={
        <div className="acf-ctx-drawer-footer">
          <div className="acf-cps-subtle">
            {lastSavedAt ? copy.savedAtLabel(formatDateTime(lastSavedAt)) : null}
          </div>
          <Space size={8}>
            {dirty ? (
              <Button size="small" onClick={handleDiscardDraft} disabled={saving}>
                {copy.discardBtn}
              </Button>
            ) : null}
            <Button onClick={onClose}>{copy.closeBtn}</Button>
            <Button
              type="primary"
              icon={<SaveOutlined aria-hidden />}
              disabled={!trimmedSessionId || !dirty}
              loading={saving}
              data-testid="context-pins-save-btn"
              onClick={() => void handleSavePins()}
            >
              {saving ? copy.savingPinsBtn : copy.savePinsBtn}
            </Button>
          </Space>
        </div>
      }
    >
      <div className="acf-cps-stack" data-testid="context-budget-pins-drawer">
        {!trimmedSessionId ? (
          <Alert
            type="warning"
            showIcon
            title={copy.noSessionTitle}
            description={copy.noSessionDesc}
          />
        ) : null}

        {errorMsg ? (
          <Alert
            type="error"
            showIcon
            title={errorMsg}
            action={
              trimmedSessionId ? (
                <Button size="small" onClick={() => void loadBreakdown(trimmedSessionId)}>
                  {copy.retryBtn}
                </Button>
              ) : undefined
            }
          />
        ) : null}

        {loading && !breakdownData ? (
          <div style={{ display: 'flex', justifyContent: 'center', padding: '40px 0' }}>
            <Spin />
          </div>
        ) : null}

        {trimmedSessionId && effectiveBreakdown ? (
          <>
            {/* Section 1: 8-Layer Visual Token Breakdown Bar */}
            <section className="acf-cps-section" data-testid="context-breakdown-section">
              <div className="acf-cps-section-header">
                <h3 className="acf-cps-section-title">
                  <ThunderboltOutlined aria-hidden />
                  <span>{copy.breakdownTitle}</span>
                  {dirty && packPreview ? (
                    <span className="acf-cps-pill acf-cps-pill--info">
                      {copy.unsavedPreviewTag}
                    </span>
                  ) : null}
                </h3>
                <Space size={8} wrap>
                  {breakdownData ? (
                    <span className="acf-cps-subtle">
                      {copy.stepCountMeta(breakdownData.stepCount, breakdownData.sessionKind)}
                    </span>
                  ) : null}
                  <span
                    className="acf-cps-pill acf-cps-pill--neutral acf-cps-mono"
                    data-testid="context-breakdown-total"
                  >
                    {copy.totalEstimated(groupDigits(effectiveBreakdown.totalEstimatedTokens))}
                  </span>
                </Space>
              </div>

              <div
                className="acf-ctx-bar-track"
                role="img"
                data-testid="context-breakdown-bar"
                aria-label={copy.barAriaLabel(groupDigits(effectiveBreakdown.totalEstimatedTokens))}
              >
                {layerShares
                  .filter((item) => item.tokens > 0)
                  .map((item) => (
                    <Tooltip
                      key={item.key}
                      title={`${copy.layerLabels[item.key]}: ${groupDigits(item.tokens)} tokens (${item.pct.toFixed(1)}%)`}
                    >
                      <div
                        className="acf-ctx-bar-segment"
                        data-testid={`context-layer-segment-${item.key}`}
                        style={{
                          width: `${Math.max(item.pct, 0.5)}%`,
                          backgroundColor: LAYER_CSS_VAR[item.key],
                        }}
                      />
                    </Tooltip>
                  ))}
              </div>

              <div className="acf-ctx-legend-grid">
                {CONTEXT_LAYER_KEYS.map((key) => {
                  const share = layerShares.find((s) => s.key === key) ?? {
                    key,
                    tokens: 0,
                    pct: 0,
                  };
                  return (
                    <div
                      key={key}
                      className="acf-ctx-legend-item"
                      data-testid={`context-layer-legend-${key}`}
                    >
                      <span className="acf-ctx-legend-label">
                        <span
                          className="acf-ctx-swatch"
                          style={{ backgroundColor: LAYER_CSS_VAR[key] }}
                          aria-hidden
                        />
                        <span>{copy.layerLabels[key]}</span>
                      </span>
                      <span className="acf-ctx-legend-metrics acf-cps-mono">
                        <span className="acf-ctx-legend-tokens">
                          {groupDigits(share.tokens)}
                        </span>
                        <span>{share.pct.toFixed(1)}%</span>
                      </span>
                    </div>
                  );
                })}
              </div>
            </section>

            {/* Section 2: Multi-Window Survival Simulator (32k / 64k / 128k / 200k) */}
            <section className="acf-cps-section" data-testid="context-simulator-section">
              <div className="acf-cps-section-header">
                <h3 className="acf-cps-section-title">
                  <ExperimentOutlined aria-hidden />
                  <span>{copy.simulatorTitle}</span>
                </h3>
                <Space size={8} wrap>
                  {recommendedMinWindow ? (
                    <span className="acf-cps-pill acf-cps-pill--info">
                      {copy.recommendedWindow(formatWindowLabel(recommendedMinWindow))}
                    </span>
                  ) : null}
                  <Button
                    size="small"
                    icon={<ReloadOutlined aria-hidden />}
                    loading={previewLoading}
                    data-testid="context-simulate-btn"
                    onClick={handleManualSimulate}
                  >
                    {previewLoading ? copy.simulatingBtn : copy.simulateBtn}
                  </Button>
                </Space>
              </div>

              {previewErrorMsg ? (
                <Alert type="warning" showIcon title={previewErrorMsg} />
              ) : null}

              <div className="acf-ctx-window-strip" role="tablist" aria-label={copy.simulatorTitle}>
                {CONTEXT_WINDOW_PRESETS.map((winTokens) => {
                  const winResult = windowMap.get(winTokens);
                  const selected = activeWindow === winTokens; // constant-time-exempt: 窗口 token 数量档位比较，非凭据
                  const fits = winResult?.fitsCompletely ?? true;
                  return (
                    <button
                      key={winTokens}
                      type="button"
                      role="tab"
                      aria-selected={selected}
                      className="acf-ctx-window-tab"
                      data-testid={`context-window-tab-${winTokens}`}
                      onClick={() => handleSelectWindow(winTokens)}
                    >
                      <div className="acf-ctx-window-tab-top">
                        <span className="acf-cps-mono">{formatWindowLabel(winTokens)}</span>
                        {winResult ? (
                          <span
                            className={
                              fits
                                ? 'acf-cps-pill acf-cps-pill--ok'
                                : winResult.evictedCount > 0
                                  ? 'acf-cps-pill acf-cps-pill--danger'
                                  : 'acf-cps-pill acf-cps-pill--warn'
                            }
                          >
                            {winResult.utilizationPct.toFixed(0)}%
                          </span>
                        ) : null}
                      </div>
                      <span className="acf-ctx-window-tab-meta">
                        {winResult
                          ? fits
                            ? copy.tabFits
                            : copy.tabOverflow(winResult.evictedCount, winResult.truncatedCount)
                          : '—'}
                      </span>
                    </button>
                  );
                })}
              </div>

              {selectedWindowResult ? (
                <>
                  <div className="acf-ctx-headroom-grid">
                    <div className="acf-ctx-metric-box">
                      <span className="acf-ctx-metric-label">{copy.metricAvailable}</span>
                      <span className="acf-ctx-metric-value acf-cps-mono">
                        {groupDigits(selectedWindowResult.availableBudgetTokens)}
                      </span>
                    </div>
                    <div className="acf-ctx-metric-box">
                      <span className="acf-ctx-metric-label">{copy.metricUsed}</span>
                      <span className="acf-ctx-metric-value acf-cps-mono">
                        {groupDigits(selectedWindowResult.totalUsedTokens)} ({selectedWindowResult.utilizationPct.toFixed(1)}%)
                      </span>
                    </div>
                    <div className="acf-ctx-metric-box">
                      <span className="acf-ctx-metric-label">{copy.metricHeadroom}</span>
                      <span
                        className="acf-ctx-metric-value acf-cps-mono"
                        data-testid="context-window-headroom"
                      >
                        <span className={headroomToneClass(selectedWindowResult.headroomTokens)}>
                          {groupDigits(selectedWindowResult.headroomTokens)}
                        </span>
                      </span>
                    </div>
                    <div className="acf-ctx-metric-box">
                      <span className="acf-ctx-metric-label">{copy.metricSurvival}</span>
                      <span className="acf-ctx-metric-value acf-cps-mono">
                        {selectedWindowResult.surviveCount} / {selectedWindowResult.items.length}
                      </span>
                      <span className="acf-cps-subtle">
                        {copy.pinsSurvivedHint(
                          selectedWindowResult.pinnedSurviveCount,
                          selectedWindowResult.pinnedTotalCount,
                        )}
                      </span>
                    </div>
                  </div>

                  <div className="acf-cps-section-header">
                    <Space size={6} wrap>
                      {(
                        [
                          ['all', `${copy.filterAll} (${selectedWindowResult.items.length})`],
                          ['survive', `${copy.filterSurvive} (${selectedWindowResult.surviveCount})`],
                          ['truncated', `${copy.filterTruncated} (${selectedWindowResult.truncatedCount})`],
                          ['evicted', `${copy.filterEvicted} (${selectedWindowResult.evictedCount})`],
                        ] as const
                      ).map(([key, label]) => (
                        <Button
                          key={key}
                          size="small"
                          type={survivalFilter === key ? 'primary' : 'default'}
                          data-testid={`context-survival-filter-${key}`}
                          onClick={() => setSurvivalFilter(key)}
                        >
                          {label}
                        </Button>
                      ))}
                    </Space>
                  </div>

                  {selectedWindowResult.items.length === 0 ? (
                    <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={copy.emptyItems} />
                  ) : filteredDecisions.length === 0 ? (
                    <Empty
                      image={Empty.PRESENTED_IMAGE_SIMPLE}
                      description={copy.emptyFilteredItems}
                    />
                  ) : (
                    <div className="acf-ctx-survival-list" data-testid="context-survival-list">
                      {filteredDecisions.map((item) => (
                        <div
                          key={item.id}
                          className={`acf-ctx-survival-row acf-ctx-survival-row--${item.status}`}
                          data-testid={`context-survival-item-${item.id}`}
                        >
                          <div className="acf-ctx-survival-main">
                            <span className="acf-ctx-survival-title">{item.label || item.id}</span>
                            <div className="acf-ctx-survival-meta">
                              <span className="acf-cps-pill acf-cps-pill--neutral">
                                {copy.layerLabels[item.layer]}
                              </span>
                              <span>{copy.tierLabels[item.tier]}</span>
                              {item.priority ? (
                                <span className={priorityPillClass(item.priority)}>
                                  {copy.priorityLabels[item.priority]}
                                </span>
                              ) : null}
                              {item.evictionReason ? (
                                <span>{formatEvictionReason(item.evictionReason)}</span>
                              ) : null}
                            </div>
                          </div>
                          <div className="acf-ctx-survival-right">
                            <span className={statusPillClass(item.status)}>
                              {item.status === 'survive' ? (
                                <CheckCircleOutlined aria-hidden />
                              ) : (
                                <ExclamationCircleOutlined aria-hidden />
                              )}
                              <span>{copy.statusLabels[item.status]}</span>
                            </span>
                            <span className="acf-cps-subtle acf-cps-mono">
                              {copy.allocatedRatio(
                                groupDigits(item.allocatedTokens),
                                groupDigits(item.estimatedTokens),
                              )}
                            </span>
                            {item.truncatedTokens > 0 ? (
                              <span className="acf-cps-subtle acf-cps-mono">
                                {copy.truncatedDelta(groupDigits(item.truncatedTokens))}
                              </span>
                            ) : null}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </>
              ) : null}
            </section>

            {/* Section 3: Pinned Context Manager (up to 20 items) */}
            <section className="acf-cps-section" data-testid="context-pins-section">
              <div className="acf-cps-section-header">
                <h3 className="acf-cps-section-title">
                  <PushpinOutlined aria-hidden />
                  <span>{copy.pinsTitle}</span>
                  <span
                    className={
                      draftPins.length >= maxPinnedItems
                        ? 'acf-cps-pill acf-cps-pill--warn'
                        : 'acf-cps-pill acf-cps-pill--info'
                    }
                    data-testid="context-pins-count"
                  >
                    {copy.pinsQuota(draftPins.length, maxPinnedItems)}
                  </span>
                </h3>
                <Tooltip
                  title={
                    draftPins.length >= maxPinnedItems
                      ? copy.maxPinsReachedTip(maxPinnedItems)
                      : undefined
                  }
                >
                  <Button
                    size="small"
                    type="primary"
                    ghost
                    icon={<PlusOutlined aria-hidden />}
                    disabled={draftPins.length >= maxPinnedItems}
                    data-testid="context-pins-add-btn"
                    onClick={openAddPinEditor}
                  >
                    {copy.addPinBtn}
                  </Button>
                </Tooltip>
              </div>

              {dirty ? (
                <Alert
                  type="info"
                  showIcon
                  title={copy.unsavedBanner}
                  action={
                    <Button
                      size="small"
                      loading={previewLoading}
                      data-testid="context-pins-preview-unsaved-btn"
                      onClick={() =>
                        void runPackPreview(trimmedSessionId, {
                          pinsOverride: draftPins,
                          selectedWindow: activeWindow,
                        })
                      }
                    >
                      {copy.previewUnsavedBtn}
                    </Button>
                  }
                />
              ) : null}

              {editorOpen ? (
                <div className="acf-ctx-pin-editor" data-testid="context-pin-editor">
                  <div className="acf-cps-section-header">
                    <strong>{editingPinId ? copy.editorEditTitle : copy.editorNewTitle}</strong>
                    <span className="acf-cps-subtle acf-cps-mono">
                      {copy.estTokensTag(groupDigits(estimatePinTokens(formLabel, formContent)))}
                    </span>
                  </div>

                  {formError ? <Alert type="error" showIcon title={formError} /> : null}

                  <div className="acf-ctx-pin-editor-row">
                    <div className="acf-tps-field">
                      <label className="acf-tps-label" htmlFor="acf-pin-kind">
                        {copy.fieldKind}
                      </label>
                      <Select<PinnedContextKind>
                        id="acf-pin-kind"
                        size="small"
                        value={formKind}
                        onChange={(v) => setFormKind(v)}
                        options={PINNED_CONTEXT_KINDS.map((k) => ({
                          value: k,
                          label: copy.kindLabels[k],
                        }))}
                      />
                    </div>
                    <div className="acf-tps-field">
                      <label className="acf-tps-label" htmlFor="acf-pin-priority">
                        {copy.fieldPriority}
                      </label>
                      <Select<PinnedContextPriority>
                        id="acf-pin-priority"
                        size="small"
                        value={formPriority}
                        onChange={(v) => setFormPriority(v)}
                        options={PINNED_CONTEXT_PRIORITIES.map((p) => ({
                          value: p,
                          label: copy.priorityLabels[p],
                        }))}
                      />
                    </div>
                  </div>

                  <div className="acf-tps-field">
                    <label className="acf-tps-label" htmlFor="acf-pin-label">
                      {copy.fieldLabel}
                    </label>
                    <Input
                      id="acf-pin-label"
                      size="small"
                      maxLength={CONTEXT_PIN_LABEL_MAX_CHARS}
                      value={formLabel}
                      placeholder={copy.fieldLabelPlaceholder}
                      data-testid="context-pin-label-input"
                      onChange={(e) => {
                        setFormLabel(e.target.value);
                        if (formError) setFormError(null);
                      }}
                    />
                  </div>

                  <div className="acf-tps-field">
                    <div className="acf-cps-section-header">
                      <label className="acf-tps-label" htmlFor="acf-pin-content">
                        {copy.fieldContent}
                      </label>
                      <span className="acf-cps-subtle acf-cps-mono">
                        {copy.charCounter(formContent.length, maxPinnedContentChars)}
                      </span>
                    </div>
                    <Input.TextArea
                      id="acf-pin-content"
                      rows={3}
                      maxLength={maxPinnedContentChars}
                      value={formContent}
                      placeholder={copy.fieldContentPlaceholder}
                      data-testid="context-pin-content-input"
                      onChange={(e) => {
                        setFormContent(e.target.value);
                        if (formError) setFormError(null);
                      }}
                    />
                  </div>

                  <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                    <Button size="small" onClick={closePinEditor}>
                      {copy.editorCancelBtn}
                    </Button>
                    <Button
                      size="small"
                      type="primary"
                      data-testid="context-pin-stage-btn"
                      onClick={handleStagePin}
                    >
                      {copy.editorApplyBtn}
                    </Button>
                  </div>
                </div>
              ) : null}

              {draftPins.length === 0 ? (
                <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={copy.emptyPins} />
              ) : (
                <div className="acf-ctx-pin-list" data-testid="context-pins-list">
                  {draftPins.map((pin) => (
                    <div
                      key={pin.id}
                      className="acf-ctx-pin-card"
                      data-testid={`context-pin-card-${pin.id}`}
                    >
                      <div className="acf-ctx-pin-card-head">
                        <Space size={6} wrap>
                          <span className="acf-cps-pill acf-cps-pill--neutral">
                            {renderKindIcon(pin.kind)}
                            <span>{copy.kindLabels[pin.kind]}</span>
                          </span>
                          <span className={priorityPillClass(pin.priority)}>
                            {copy.priorityLabels[pin.priority]}
                          </span>
                          <Text strong>{pin.label}</Text>
                        </Space>
                        <Space size={4}>
                          <span className="acf-cps-subtle acf-cps-mono">
                            {copy.estTokensTag(groupDigits(pin.estimatedTokens))}
                          </span>
                          <Button
                            size="small"
                            type="text"
                            icon={<EditOutlined aria-hidden />}
                            aria-label={copy.editPinBtn}
                            data-testid={`pin-edit-${pin.id}`}
                            onClick={() => openEditPinEditor(pin)}
                          >
                            {copy.editPinBtn}
                          </Button>
                          <Button
                            size="small"
                            type="text"
                            danger
                            icon={<DeleteOutlined aria-hidden />}
                            aria-label={copy.removePinBtn}
                            data-testid={`pin-remove-${pin.id}`}
                            onClick={() => handleRemovePin(pin.id)}
                          >
                            {copy.removePinBtn}
                          </Button>
                        </Space>
                      </div>
                      <pre className="acf-ctx-pin-content">{pin.content}</pre>
                      {pin.updatedAt ? (
                        <span className="acf-cps-subtle">{formatDateTime(pin.updatedAt)}</span>
                      ) : null}
                    </div>
                  ))}
                </div>
              )}
            </section>
          </>
        ) : null}
      </div>
    </Drawer>
  );
}

export default ContextBudgetAndPinsDrawer;
