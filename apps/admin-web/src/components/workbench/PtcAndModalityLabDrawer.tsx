// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1696 > 900、PtcAndModalityLabDrawer@L433 函数体 1374 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * Wave 57 Workbench Lab Drawer:
 *   1. Code-Mode PTC Batch Sandbox (BE-6: POST /agent/ptc/dry-run)
 *   2. Modality Degradation & Image Offload Preview (BE-7: POST /ai/modality-sanitizer/preview)
 *   3. Conditional Deep-Recall Active Memory Preview (BE-10: POST /memory/active-recall/preview)
 *
 * All three labs are zero-side-effect dry-run diagnostics with bilingual ZH/EN copy,
 * light/dark WCAG AA tokens, and full reduced-motion support.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Button,
  Drawer,
  Input,
  Select,
  Slider,
  Space,
  Switch,
  Tabs,
  Tag,
  Typography,
} from 'antd';
import {
  CheckCircleOutlined,
  CodeOutlined,
  CopyOutlined,
  DownOutlined,
  ExperimentOutlined,
  FileImageOutlined,
  HistoryOutlined,
  PlayCircleOutlined,
  RightOutlined,
  SafetyOutlined,
  StopOutlined,
  ThunderboltOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import { isCancel } from 'axios';
import { useTranslation } from 'react-i18next';
import {
  previewActiveMemoryRecall,
  previewModalitySanitizer,
  runPtcBatchDryRun,
} from '../../api/ptcModalityRecall';
import { useIsMobile } from '../../hooks/useIsMobile';
import { copyText } from '../../utils/clipboard';
import { getErrMsg } from '../../utils/error';
import { groupDigits } from '../../utils/number-format';
import { formatDateTime } from '../../utils/timeFormat';
import { message } from '../../utils/toast';
import {
  DEFAULT_LENGTH_RECOVERY_SAMPLE,
  MODALITY_MODEL_OPTIONS,
  MODALITY_SAMPLE_PRESETS,
  PTC_DEFAULT_INNER_CALLS,
  PTC_DEFAULT_TIMEOUT_MS,
  PTC_MAX_INNER_CALLS,
  PTC_MAX_TIMEOUT_MS,
  PTC_MIN_INNER_CALLS,
  PTC_MIN_TIMEOUT_MS,
  PTC_STARTER_PRESETS,
  RECALL_SAMPLE_PRESETS,
  RECALL_TURN_KINDS,
  formatBytesShort,
  formatModalityDegradedPill,
  formatPtcBatchSummaryChip,
  type ActiveMemoryRecallPreviewResponse,
  type ActiveMemoryRecallReason,
  type ActiveMemoryRecallSource,
  type ActiveMemoryRecallTurnKind,
  type ModalityPreviewMessage,
  type ModalitySanitizerPreviewResponse,
  type PtcAndModalityLabDrawerProps,
  type PtcDryRunResponse,
  type PtcModalityRecallTabKey,
} from './ptcModalityRecallTypes';
import './ptc-modality-recall.css';

const { Text } = Typography;

interface DrawerCopy {
  title: string;
  subtitle: string;
  zeroSideEffect: string;
  closeBtn: string;
  copySuccess: string;
  copyFailed: string;
  requestErrorFallback: string;
  tabs: {
    ptc: string;
    modality: string;
    recall: string;
  };
  ptc: {
    presetsTitle: string;
    editorTitle: string;
    editorHint: string;
    maxInnerCallsLabel: string;
    timeoutLabel: string;
    runBtn: string;
    emptyScriptError: string;
    escapeAlertTitle: string;
    escapeBlockedTokenLabel: string;
    errorAlertTitle: string;
    expandTraceLabel: string;
    collapseTraceLabel: string;
    innerCallsTitle: string;
    noInnerCalls: string;
    consoleTitle: string;
    consoleEmpty: string;
    returnValueTitle: string;
    copyValueBtn: string;
    truncatedNotice: string;
    availableToolsLabel: string;
  };
  modality: {
    modelLabel: string;
    presetsTitle: string;
    messagesJsonLabel: string;
    invalidJsonError: string;
    offloadToggleLabel: string;
    keepRecentLabel: string;
    lengthToggleLabel: string;
    lengthReplyLabel: string;
    lengthSampleContinuationLabel: string;
    runBtn: string;
    degradationTitle: string;
    catalogMatched: string;
    catalogFallback: string;
    capVision: string;
    capVideo: string;
    capTools: string;
    capReasoning: string;
    effortClampedPrefix: string;
    offloadTitle: string;
    offloadedImagesLabel: string;
    keptImagesLabel: string;
    visionTokensSavedLabel: string;
    offloadedRefsTitle: string;
    noOffloadedImages: string;
    lengthTitle: string;
    lengthWillContinue: string;
    lengthSkipped: string;
    lengthAttemptLabel: string;
    lengthAnchoredTailLabel: string;
    lengthPromptLabel: string;
    lengthStitchedLabel: string;
    lengthTruncatedToolsLabel: string;
    sanitizedPayloadTitle: string;
    copySanitizedBtn: string;
  };
  recall: {
    presetsTitle: string;
    messageLabel: string;
    messagePlaceholder: string;
    emptyMessageError: string;
    overlapScoreLabel: string;
    thresholdLabel: string;
    turnKindLabel: string;
    runBtn: string;
    decisionTitle: string;
    escalateLabel: string;
    skipLabel: string;
    latencyLabel: string;
    capsuleBudgetLabel: string;
    signalsTitle: string;
    noSignalsDetected: string;
    degradedSourcesTitle: string;
    capsuleTitle: string;
    copyCapsuleBtn: string;
    capsuleEmptySkipped: string;
    capsuleEmptyNoHits: string;
    citationsTitle: string;
    noCitations: string;
    redactedBadge: string;
    updatedAtPrefix: string;
    reasonLabels: Record<ActiveMemoryRecallReason, string>;
    sourceLabels: Record<ActiveMemoryRecallSource, string>;
  };
}

const ZH_COPY: DrawerCopy = {
  title: '执行器工程实验室（PTC / 模态降级 / 深度记忆召回）',
  subtitle: '零副作用干跑面板：验证批量脚本隔离、多模态降级与图片卸载、条件深度记忆召回。',
  zeroSideEffect: '零副作用 Dry-Run',
  closeBtn: '关闭',
  copySuccess: '已复制到剪贴板',
  copyFailed: '复制失败，请手动复制',
  requestErrorFallback: '预览请求失败，请检查控制面连接后重试',
  tabs: {
    ptc: 'Code-Mode PTC 批处理沙箱',
    modality: '模态降级与图片卸载',
    recall: '条件深度记忆召回',
  },
  ptc: {
    presetsTitle: '示例脚本模板',
    editorTitle: '批处理脚本（仅开放只读 tools.* 与 console.log）',
    editorHint: '支持 async/await，严禁访问 process / require / Function / constructor 等宿主全局。',
    maxInnerCallsLabel: '最大内部工具调用数 (maxInnerCalls)',
    timeoutLabel: '总体超时阈值 (timeoutMs)',
    runBtn: '运行 PTC 干跑',
    emptyScriptError: '请输入需要验证的批处理脚本内容',
    escapeAlertTitle: '沙箱逃逸拦截：脚本包含被禁止的宿主逃逸符号',
    escapeBlockedTokenLabel: '拦截符号',
    errorAlertTitle: 'PTC 沙箱执行受阻或失败',
    expandTraceLabel: '展开调用追踪',
    collapseTraceLabel: '收起调用追踪',
    innerCallsTitle: '内部只读调用追踪',
    noInnerCalls: '本次执行未产生内部只读工具调用。',
    consoleTitle: 'Console 脱敏输出',
    consoleEmpty: '（无 console.log 输出）',
    returnValueTitle: '脚本返回值 (JSON)',
    copyValueBtn: '复制结果',
    truncatedNotice: '输出已按安全上限自动截断',
    availableToolsLabel: '沙箱只读工具白名单',
  },
  modality: {
    modelLabel: '目标模型 (targetModel)',
    presetsTitle: '多模态样例消息',
    messagesJsonLabel: '消息列表 JSON（支持 text / image_url / video_url）',
    invalidJsonError: '消息列表必须是合法的 JSON 数组',
    offloadToggleLabel: '启用 Stage-1 历史图片卸载 (imageOffload)',
    keepRecentLabel: '保留最近图片数量 (keepRecentImages)',
    lengthToggleLabel: '模拟 finishReason:"length" 自动续写恢复',
    lengthReplyLabel: '被长度截断的半成品回复 (replyContent)',
    lengthSampleContinuationLabel: '样例续写片段（用于预览无缝拼接结果）',
    runBtn: '预览模态清洗与卸载',
    degradationTitle: '目标模型能力与降级判定',
    catalogMatched: '命中内置目录',
    catalogFallback: '使用保守兜底能力',
    capVision: '视觉',
    capVideo: '视频',
    capTools: '工具调用',
    capReasoning: '推理思考',
    effortClampedPrefix: 'reasoning_effort 已收敛',
    offloadTitle: '历史图片卸载与 Token 节省估算',
    offloadedImagesLabel: '已卸载历史图',
    keptImagesLabel: '保留近期图',
    visionTokensSavedLabel: '预计节省视觉 Token',
    offloadedRefsTitle: '已替换为轻量化引用的历史图片',
    noOffloadedImages: '当前图片数量在保留窗口内，未触发历史卸载。',
    lengthTitle: 'finishReason:"length" 自动续写恢复预览',
    lengthWillContinue: '计划自动续写',
    lengthSkipped: '跳过续写',
    lengthAttemptLabel: '续写轮次',
    lengthAnchoredTailLabel: '尾部锚点 (anchoredTail)',
    lengthPromptLabel: '续写提示词 (continuationPrompt)',
    lengthStitchedLabel: '拼接后完整回复 (stitchedReply)',
    lengthTruncatedToolsLabel: '检测到截断的工具调用',
    sanitizedPayloadTitle: '清洗后的出站消息与参数预览',
    copySanitizedBtn: '复制清洗载荷',
  },
  recall: {
    presetsTitle: '测试语料快捷模板',
    messageLabel: '测试用户消息 (userMessage)',
    messagePlaceholder: '输入包含时间回溯、既往决策或历史事故线索的提问...',
    emptyMessageError: '请输入测试用户消息',
    overlapScoreLabel: '浅层记忆重叠分 (flatOverlapScore)',
    thresholdLabel: '升级召回阈值 (overlapThreshold)',
    turnKindLabel: '回合类型 (turnKind)',
    runBtn: '运行召回门控预览',
    decisionTitle: '门控决策与耗时',
    escalateLabel: '升级深度召回 (escalate)',
    skipLabel: '跳过深度召回 (skip)',
    latencyLabel: '检测耗时',
    capsuleBudgetLabel: '胶囊 Token 预算',
    signalsTitle: '命中的中英文时间 / 情景信号 (intentSignals)',
    noSignalsDetected: '未命中时间回溯或历史决策信号。',
    degradedSourcesTitle: '部分召回数据源已降级跳过 (fail-open)',
    capsuleTitle: '<active-memory-capsule> 注入片段',
    copyCapsuleBtn: '复制胶囊 XML',
    capsuleEmptySkipped: '当前门控判定为 skip，零数据库查询，未生成记忆胶囊。',
    capsuleEmptyNoHits: '已触发 escalate，但未检索到高于相关性阈值的记忆条目。',
    citationsTitle: '召回引用明细 (citations)',
    noCitations: '暂无召回引用条目。',
    redactedBadge: '机密脱敏',
    updatedAtPrefix: '更新于',
    reasonLabels: {
      deep_recall_triggered: '触发深度召回 (deep_recall_triggered)',
      non_interactive_turn: '非交互回合跳过 (non_interactive_turn)',
      no_recall_intent_signals: '无历史回溯信号 (no_recall_intent_signals)',
      flat_overlap_sufficient: '浅层重叠已足够 (flat_overlap_sufficient)',
      empty_message: '空消息跳过 (empty_message)',
    },
    sourceLabels: {
      memory: '长期记忆 (memory)',
      agent_sessions: '历史会话 (agent_sessions)',
      kb_docs: '知识库 (kb_docs)',
    },
  },
};

const EN_COPY: DrawerCopy = {
  title: 'Runtime Engineering Lab (PTC / Modality / Active Recall)',
  subtitle:
    'Zero-side-effect dry-run labs for batch script isolation, modality fallback with image offload, and conditional deep memory recall.',
  zeroSideEffect: 'Zero-Side-Effect Dry-Run',
  closeBtn: 'Close',
  copySuccess: 'Copied to clipboard',
  copyFailed: 'Copy failed. Please copy manually.',
  requestErrorFallback: 'Preview request failed. Please retry.',
  tabs: {
    ptc: 'Code-Mode PTC Batch',
    modality: 'Modality & Image Offload',
    recall: 'Active Memory Recall',
  },
  ptc: {
    presetsTitle: 'Starter Examples',
    editorTitle: 'Batch Script (read-only tools.* and console.log only)',
    editorHint:
      'Supports async/await. Host escape symbols (process, require, Function, constructor) are hard-blocked.',
    maxInnerCallsLabel: 'Max Inner Calls (maxInnerCalls)',
    timeoutLabel: 'Overall Timeout (timeoutMs)',
    runBtn: 'Run PTC Dry-Run',
    emptyScriptError: 'Please enter a batch script to evaluate.',
    escapeAlertTitle: 'Sandbox Escape Blocked: forbidden host escape symbol detected',
    escapeBlockedTokenLabel: 'Blocked Token',
    errorAlertTitle: 'PTC Sandbox Blocked or Failed',
    expandTraceLabel: 'Expand Trace',
    collapseTraceLabel: 'Collapse Trace',
    innerCallsTitle: 'Inner Read-Only Call Trace',
    noInnerCalls: 'No inner read-only tool calls were executed.',
    consoleTitle: 'Scrubbed Console Output',
    consoleEmpty: '(No console.log output)',
    returnValueTitle: 'Return Value (JSON)',
    copyValueBtn: 'Copy Value',
    truncatedNotice: 'Output was truncated to stay within safety byte bounds.',
    availableToolsLabel: 'Read-Only Tool Allowlist',
  },
  modality: {
    modelLabel: 'Target Model (targetModel)',
    presetsTitle: 'Multimodal Message Presets',
    messagesJsonLabel: 'Messages JSON (text / image_url / video_url)',
    invalidJsonError: 'Messages payload must be a valid JSON array.',
    offloadToggleLabel: 'Enable Stage-1 Historical Image Offload (imageOffload)',
    keepRecentLabel: 'Keep Recent Images (keepRecentImages)',
    lengthToggleLabel: 'Simulate finishReason:"length" Auto-Continuation',
    lengthReplyLabel: 'Truncated Assistant Reply (replyContent)',
    lengthSampleContinuationLabel: 'Sample Continuation Text (for stitch preview)',
    runBtn: 'Preview Modality & Offload',
    degradationTitle: 'Resolved Target Capabilities & Degradation',
    catalogMatched: 'Catalog Matched',
    catalogFallback: 'Conservative Fallback',
    capVision: 'Vision',
    capVideo: 'Video',
    capTools: 'Tool Calling',
    capReasoning: 'Reasoning',
    effortClampedPrefix: 'reasoning_effort clamped',
    offloadTitle: 'Historical Image Offload & Vision Token Savings',
    offloadedImagesLabel: 'Offloaded Images',
    keptImagesLabel: 'Kept Recent Images',
    visionTokensSavedLabel: 'Est. Vision Tokens Saved',
    offloadedRefsTitle: 'Offloaded Historical Image References',
    noOffloadedImages: 'All images fit within the recent keep window; none offloaded.',
    lengthTitle: 'finishReason:"length" Continuation Preview',
    lengthWillContinue: 'Auto-Continue Planned',
    lengthSkipped: 'Continuation Skipped',
    lengthAttemptLabel: 'Attempt',
    lengthAnchoredTailLabel: 'Anchored Tail (anchoredTail)',
    lengthPromptLabel: 'Continuation Prompt (continuationPrompt)',
    lengthStitchedLabel: 'Stitched Reply Preview (stitchedReply)',
    lengthTruncatedToolsLabel: 'Truncated Tool Calls Detected',
    sanitizedPayloadTitle: 'Sanitized Outbound Messages & Request Params',
    copySanitizedBtn: 'Copy Sanitized JSON',
  },
  recall: {
    presetsTitle: 'Quick Test Prompts',
    messageLabel: 'Test User Message (userMessage)',
    messagePlaceholder:
      'Enter a prompt mentioning temporal references, prior decisions, or past incidents...',
    emptyMessageError: 'Please enter a test user message.',
    overlapScoreLabel: 'Flat Overlap Score (flatOverlapScore)',
    thresholdLabel: 'Escalation Threshold (overlapThreshold)',
    turnKindLabel: 'Turn Kind (turnKind)',
    runBtn: 'Preview Recall Gate',
    decisionTitle: 'Gate Decision & Latency',
    escalateLabel: 'Escalate Deep Recall (escalate)',
    skipLabel: 'Skip Deep Recall (skip)',
    latencyLabel: 'Latency',
    capsuleBudgetLabel: 'Capsule Token Budget',
    signalsTitle: 'Detected CJK/EN Temporal & Episodic Signals (intentSignals)',
    noSignalsDetected: 'No temporal or episodic recall signals detected.',
    degradedSourcesTitle: 'Degraded recall sources skipped (fail-open)',
    capsuleTitle: '<active-memory-capsule> Output',
    copyCapsuleBtn: 'Copy Capsule XML',
    capsuleEmptySkipped:
      'Decision is skip; zero DB queries were executed and no capsule was generated.',
    capsuleEmptyNoHits:
      'Decision escalated, but no matching citations passed the relevance cutoff.',
    citationsTitle: 'Memory Capsule Citations',
    noCitations: 'No citations returned.',
    redactedBadge: 'Redacted',
    updatedAtPrefix: 'Updated',
    reasonLabels: {
      deep_recall_triggered: 'deep_recall_triggered',
      non_interactive_turn: 'non_interactive_turn',
      no_recall_intent_signals: 'no_recall_intent_signals',
      flat_overlap_sufficient: 'flat_overlap_sufficient',
      empty_message: 'empty_message',
    },
    sourceLabels: {
      memory: 'Long-Term Memory (memory)',
      agent_sessions: 'Agent Sessions (agent_sessions)',
      kb_docs: 'Knowledge Base (kb_docs)',
    },
  },
};

function isAbortLikeError(err: unknown): boolean {
  if (isCancel(err)) return true;
  if (err instanceof DOMException && err.name === 'AbortError') return true;
  if (err && typeof err === 'object' && 'code' in err && (err as { code?: unknown }).code === 'ERR_CANCELED') {
    return true;
  }
  return false;
}

function parseMessagesJsonArray(raw: string): ModalityPreviewMessage[] | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return null;
    return parsed as ModalityPreviewMessage[];
  } catch {
    return null;
  }
}

export function PtcAndModalityLabDrawer({
  open,
  onClose,
  defaultTab = 'ptc',
}: PtcAndModalityLabDrawerProps) {
  const { i18n } = useTranslation();
  const isEn = (i18n.resolvedLanguage ?? i18n.language ?? 'zh').toLowerCase().startsWith('en');
  const copy = isEn ? EN_COPY : ZH_COPY;
  const isMobile = useIsMobile();

  const [activeTab, setActiveTab] = useState<PtcModalityRecallTabKey>(defaultTab);

  // ── Tab 1: Code-Mode PTC Batch Sandbox (BE-6) ────────────────────────────
  const [activePtcPresetId, setActivePtcPresetId] = useState<string>(PTC_STARTER_PRESETS[0].id);
  const [ptcScript, setPtcScript] = useState<string>(PTC_STARTER_PRESETS[0].script);
  const [maxInnerCalls, setMaxInnerCalls] = useState<number>(PTC_DEFAULT_INNER_CALLS);
  const [timeoutMs, setTimeoutMs] = useState<number>(PTC_DEFAULT_TIMEOUT_MS);
  const [ptcLoading, setPtcLoading] = useState(false);
  const [ptcError, setPtcError] = useState<string | null>(null);
  const [ptcResult, setPtcResult] = useState<PtcDryRunResponse | null>(null);
  const [ptcBatchExpanded, setPtcBatchExpanded] = useState(true);

  // ── Tab 2: Modality Degradation & Image Offload (BE-7) ───────────────────
  const [targetModel, setTargetModel] = useState<string>('deepseek-chat');
  const [activeModalityPresetId, setActiveModalityPresetId] = useState<string>(
    MODALITY_SAMPLE_PRESETS[0].id,
  );
  const [modalityMessagesJson, setModalityMessagesJson] = useState<string>(() =>
    JSON.stringify(MODALITY_SAMPLE_PRESETS[0].messages, null, 2),
  );
  const [modalityRequestParams, setModalityRequestParams] = useState<Record<string, unknown>>(
    MODALITY_SAMPLE_PRESETS[0].requestParams,
  );
  const [imageOffloadEnabled, setImageOffloadEnabled] = useState<boolean>(true);
  const [keepRecentImages, setKeepRecentImages] = useState<number>(2);
  const [lengthRecoveryEnabled, setLengthRecoveryEnabled] = useState<boolean>(true);
  const [lengthReplyContent, setLengthReplyContent] = useState<string>(
    DEFAULT_LENGTH_RECOVERY_SAMPLE.replyContent ?? '',
  );
  const [lengthContinuationSample, setLengthContinuationSample] = useState<string>(
    DEFAULT_LENGTH_RECOVERY_SAMPLE.sampleContinuationText ?? '',
  );
  const [modalityLoading, setModalityLoading] = useState(false);
  const [modalityError, setModalityError] = useState<string | null>(null);
  const [modalityResult, setModalityResult] = useState<ModalitySanitizerPreviewResponse | null>(
    null,
  );

  // ── Tab 3: Conditional Deep-Recall Active Memory (BE-10) ─────────────────
  const [activeRecallPresetId, setActiveRecallPresetId] = useState<string>(
    RECALL_SAMPLE_PRESETS[0].id,
  );
  const [recallMessage, setRecallMessage] = useState<string>(RECALL_SAMPLE_PRESETS[0].userMessage);
  const [flatOverlapScore, setFlatOverlapScore] = useState<number>(
    RECALL_SAMPLE_PRESETS[0].flatOverlapScore,
  );
  const [overlapThreshold, setOverlapThreshold] = useState<number>(0.35);
  const [turnKind, setTurnKind] = useState<ActiveMemoryRecallTurnKind>(
    RECALL_SAMPLE_PRESETS[0].turnKind,
  );
  const [recallLoading, setRecallLoading] = useState(false);
  const [recallError, setRecallError] = useState<string | null>(null);
  const [recallResult, setRecallResult] = useState<ActiveMemoryRecallPreviewResponse | null>(null);

  // AbortControllers + sequence guards to prevent stale-response races
  const ptcAbortRef = useRef<AbortController | null>(null);
  const modalityAbortRef = useRef<AbortController | null>(null);
  const recallAbortRef = useRef<AbortController | null>(null);
  const ptcSeqRef = useRef(0);
  const modalitySeqRef = useRef(0);
  const recallSeqRef = useRef(0);

  const abortAllInFlight = useCallback(() => {
    ptcAbortRef.current?.abort();
    ptcAbortRef.current = null;
    modalityAbortRef.current?.abort();
    modalityAbortRef.current = null;
    recallAbortRef.current?.abort();
    recallAbortRef.current = null;
  }, []);

  useEffect(() => {
    if (open) {
      setActiveTab(defaultTab);
    } else {
      abortAllInFlight();
    }
  }, [open, defaultTab, abortAllInFlight]);

  useEffect(() => {
    return () => {
      abortAllInFlight();
    };
  }, [abortAllInFlight]);

  // ── Tab 1 Handlers ───────────────────────────────────────────────────────
  const handleSelectPtcPreset = (presetId: string) => {
    const found = PTC_STARTER_PRESETS.find((item) => item.id === presetId);
    if (!found) return;
    setActivePtcPresetId(found.id);
    setPtcScript(found.script);
    setPtcError(null);
  };

  const handleRunPtcDryRun = useCallback(async () => {
    const trimmed = ptcScript.trim();
    if (!trimmed) {
      setPtcError(copy.ptc.emptyScriptError);
      return;
    }
    ptcAbortRef.current?.abort();
    const controller = new AbortController();
    ptcAbortRef.current = controller;
    const seq = ++ptcSeqRef.current;

    setPtcLoading(true);
    setPtcError(null);
    try {
      const res = await runPtcBatchDryRun(
        {
          script: trimmed,
          maxInnerCalls,
          timeoutMs,
        },
        controller.signal,
      );
      if (controller.signal.aborted || seq !== ptcSeqRef.current) return;
      setPtcResult(res);
      setPtcBatchExpanded(true);
    } catch (err: unknown) {
      if (controller.signal.aborted || isAbortLikeError(err)) return;
      if (seq !== ptcSeqRef.current) return;
      setPtcError(getErrMsg(err, copy.requestErrorFallback));
    } finally {
      if (!controller.signal.aborted && seq === ptcSeqRef.current) {
        setPtcLoading(false);
      }
    }
  }, [ptcScript, maxInnerCalls, timeoutMs, copy.ptc.emptyScriptError, copy.requestErrorFallback]);

  // ── Tab 2 Handlers ───────────────────────────────────────────────────────
  const parsedModalityMessages = useMemo(
    () => parseMessagesJsonArray(modalityMessagesJson),
    [modalityMessagesJson],
  );

  const handleSelectModalityPreset = (presetId: string) => {
    const found = MODALITY_SAMPLE_PRESETS.find((item) => item.id === presetId);
    if (!found) return;
    setActiveModalityPresetId(found.id);
    setModalityMessagesJson(JSON.stringify(found.messages, null, 2));
    setModalityRequestParams(found.requestParams);
    setModalityError(null);
  };

  const handleRunModalityPreview = useCallback(async () => {
    if (!parsedModalityMessages) {
      setModalityError(copy.modality.invalidJsonError);
      return;
    }
    modalityAbortRef.current?.abort();
    const controller = new AbortController();
    modalityAbortRef.current = controller;
    const seq = ++modalitySeqRef.current;

    setModalityLoading(true);
    setModalityError(null);
    try {
      const res = await previewModalitySanitizer(
        {
          targetModel,
          messages: parsedModalityMessages,
          requestParams: modalityRequestParams,
          imageOffload: {
            enabled: imageOffloadEnabled,
            keepRecentImages,
          },
          ...(lengthRecoveryEnabled
            ? {
                lengthRecovery: {
                  ...DEFAULT_LENGTH_RECOVERY_SAMPLE,
                  finishReason: 'length',
                  replyContent: lengthReplyContent,
                  ...(lengthContinuationSample.trim()
                    ? { sampleContinuationText: lengthContinuationSample }
                    : {}),
                },
              }
            : {}),
        },
        controller.signal,
      );
      if (controller.signal.aborted || seq !== modalitySeqRef.current) return;
      setModalityResult(res);
    } catch (err: unknown) {
      if (controller.signal.aborted || isAbortLikeError(err)) return;
      if (seq !== modalitySeqRef.current) return;
      setModalityError(getErrMsg(err, copy.requestErrorFallback));
    } finally {
      if (!controller.signal.aborted && seq === modalitySeqRef.current) {
        setModalityLoading(false);
      }
    }
  }, [
    parsedModalityMessages,
    targetModel,
    modalityRequestParams,
    imageOffloadEnabled,
    keepRecentImages,
    lengthRecoveryEnabled,
    lengthReplyContent,
    lengthContinuationSample,
    copy.modality.invalidJsonError,
    copy.requestErrorFallback,
  ]);

  // ── Tab 3 Handlers ───────────────────────────────────────────────────────
  const handleSelectRecallPreset = (presetId: string) => {
    const found = RECALL_SAMPLE_PRESETS.find((item) => item.id === presetId);
    if (!found) return;
    setActiveRecallPresetId(found.id);
    setRecallMessage(found.userMessage);
    setFlatOverlapScore(found.flatOverlapScore);
    setTurnKind(found.turnKind);
    setRecallError(null);
  };

  const handleRunRecallPreview = useCallback(async () => {
    const trimmed = recallMessage.trim();
    if (!trimmed) {
      setRecallError(copy.recall.emptyMessageError);
      return;
    }
    recallAbortRef.current?.abort();
    const controller = new AbortController();
    recallAbortRef.current = controller;
    const seq = ++recallSeqRef.current;

    setRecallLoading(true);
    setRecallError(null);
    try {
      const res = await previewActiveMemoryRecall(
        {
          userMessage: trimmed,
          flatOverlapScore,
          overlapThreshold,
          turnKind,
        },
        controller.signal,
      );
      if (controller.signal.aborted || seq !== recallSeqRef.current) return;
      setRecallResult(res);
    } catch (err: unknown) {
      if (controller.signal.aborted || isAbortLikeError(err)) return;
      if (seq !== recallSeqRef.current) return;
      setRecallError(getErrMsg(err, copy.requestErrorFallback));
    } finally {
      if (!controller.signal.aborted && seq === recallSeqRef.current) {
        setRecallLoading(false);
      }
    }
  }, [
    recallMessage,
    flatOverlapScore,
    overlapThreshold,
    turnKind,
    copy.recall.emptyMessageError,
    copy.requestErrorFallback,
  ]);

  const handleCopyString = useCallback(
    async (text: string) => {
      if (!text) return;
      const ok = await copyText(text);
      if (ok) {
        message.success(copy.copySuccess);
      } else {
        message.error(copy.copyFailed);
      }
    },
    [copy.copySuccess, copy.copyFailed],
  );

  // ── Memoized formatted strings ───────────────────────────────────────────
  const ptcValueJson = useMemo(() => {
    if (!ptcResult || ptcResult.value === undefined) return '';
    try {
      return JSON.stringify(ptcResult.value, null, 2);
    } catch {
      return String(ptcResult.value);
    }
  }, [ptcResult]);

  const modalitySanitizedJson = useMemo(() => {
    if (!modalityResult) return '';
    return JSON.stringify(
      {
        messages: modalityResult.sanitization.messages,
        requestParams: modalityResult.sanitization.requestParams,
      },
      null,
      2,
    );
  }, [modalityResult]);

  // ── Tab 1 Render: Code-Mode PTC Batch Sandbox ────────────────────────────
  const renderPtcTab = () => {
    const isEscapeBlocked = ptcResult?.errorCode === 'PTC_ESCAPE_BLOCKED';
    const batchChipClass = !ptcResult
      ? 'acf-pmr-batch-chip'
      : isEscapeBlocked || !ptcResult.ok
        ? 'acf-pmr-batch-chip acf-pmr-batch-chip--blocked'
        : ptcResult.innerCalls.some((c) => c.status !== 'ok')
          ? 'acf-pmr-batch-chip acf-pmr-batch-chip--warn'
          : 'acf-pmr-batch-chip';

    return (
      <div className="acf-pmr-stack" data-testid="ptc-lab-tab-panel">
        <div className="acf-pmr-card">
          <div className="acf-pmr-row-between">
            <h4 className="acf-pmr-section-title">
              <CodeOutlined aria-hidden />
              {copy.ptc.presetsTitle}
            </h4>
            <span className="acf-pmr-subtle">POST /agent/ptc/dry-run</span>
          </div>

          <div className="acf-pmr-preset-strip">
            {PTC_STARTER_PRESETS.map((preset) => {
              const active = activePtcPresetId === preset.id;
              return (
                <button
                  key={preset.id}
                  type="button"
                  data-testid={`ptc-preset-${preset.id}`}
                  className={[
                    'acf-pmr-preset-btn',
                    active ? 'acf-pmr-preset-btn--active' : '',
                    preset.isSecurityProbe ? 'acf-pmr-preset-btn--danger' : '',
                  ]
                    .filter(Boolean)
                    .join(' ')}
                  onClick={() => handleSelectPtcPreset(preset.id)}
                  title={isEn ? preset.descriptionEn : preset.descriptionZh}
                >
                  {preset.isSecurityProbe ? (
                    <StopOutlined aria-hidden />
                  ) : (
                    <ThunderboltOutlined aria-hidden />
                  )}
                  <span>{isEn ? preset.labelEn : preset.labelZh}</span>
                </button>
              );
            })}
          </div>

          <div>
            <div className="acf-pmr-row-between" style={{ marginBottom: 6 }}>
              <Text strong style={{ fontSize: 12 }}>
                {copy.ptc.editorTitle}
              </Text>
              <span className="acf-pmr-subtle">{copy.ptc.editorHint}</span>
            </div>
            <Input.TextArea
              data-testid="ptc-script-editor"
              className="acf-pmr-code-textarea"
              value={ptcScript}
              onChange={(e) => {
                setPtcScript(e.target.value);
                setPtcError(null);
              }}
              autoSize={{ minRows: 7, maxRows: 14 }}
              spellCheck={false}
              aria-label={copy.ptc.editorTitle}
            />
          </div>

          <div className="acf-pmr-controls-grid">
            <div className="acf-pmr-slider-box">
              <div className="acf-pmr-slider-label">
                <span>{copy.ptc.maxInnerCallsLabel}</span>
                <span className="acf-pmr-slider-value" data-testid="ptc-max-calls-value">
                  {maxInnerCalls}
                </span>
              </div>
              <Slider
                min={PTC_MIN_INNER_CALLS}
                max={PTC_MAX_INNER_CALLS}
                step={1}
                value={maxInnerCalls}
                onChange={(val) => setMaxInnerCalls(val)}
                aria-label={copy.ptc.maxInnerCallsLabel}
              />
            </div>

            <div className="acf-pmr-slider-box">
              <div className="acf-pmr-slider-label">
                <span>{copy.ptc.timeoutLabel}</span>
                <span className="acf-pmr-slider-value" data-testid="ptc-timeout-value">
                  {groupDigits(timeoutMs)}ms
                </span>
              </div>
              <Slider
                min={PTC_MIN_TIMEOUT_MS}
                max={PTC_MAX_TIMEOUT_MS}
                step={500}
                value={timeoutMs}
                onChange={(val) => setTimeoutMs(val)}
                aria-label={copy.ptc.timeoutLabel}
              />
            </div>
          </div>

          <div className="acf-pmr-row-between">
            <span className="acf-pmr-subtle">
              {copy.ptc.availableToolsLabel}:{' '}
              <span className="acf-pmr-mono">
                {(ptcResult?.availableTools.length
                  ? ptcResult.availableTools
                  : ['list_tasks', 'get_execution_summary', 'search_kb', 'get_fleet_clashes']
                ).join(', ')}
              </span>
            </span>
            <Button
              type="primary"
              icon={<PlayCircleOutlined aria-hidden />}
              loading={ptcLoading}
              disabled={!ptcScript.trim()}
              data-testid="ptc-run-btn"
              onClick={() => void handleRunPtcDryRun()}
            >
              {copy.ptc.runBtn}
            </Button>
          </div>
        </div>

        {ptcError ? (
          <Alert type="error" showIcon title={ptcError} data-testid="ptc-request-error" />
        ) : null}

        {ptcResult ? (
          <div className="acf-pmr-card" data-testid="ptc-result-card">
            {isEscapeBlocked ? (
              <Alert
                type="error"
                showIcon
                icon={<StopOutlined aria-hidden />}
                data-testid="ptc-escape-alert"
                title={copy.ptc.escapeAlertTitle}
                description={
                  <Space orientation="vertical" size={4}>
                    {ptcResult.blockedToken ? (
                      <span>
                        {copy.ptc.escapeBlockedTokenLabel}:{' '}
                        <Tag color="red" className="acf-pmr-mono">
                          {ptcResult.blockedToken}
                        </Tag>
                        <Tag color="volcano" className="acf-pmr-mono">
                          {ptcResult.errorCode}
                        </Tag>
                      </span>
                    ) : null}
                    {ptcResult.error ? <span>{ptcResult.error}</span> : null}
                  </Space>
                }
              />
            ) : !ptcResult.ok ? (
              <Alert
                type="warning"
                showIcon
                data-testid="ptc-error-alert"
                title={
                  <Space size={6} wrap>
                    <span>{copy.ptc.errorAlertTitle}</span>
                    {ptcResult.errorCode ? (
                      <Tag color="orange" className="acf-pmr-mono">
                        {ptcResult.errorCode}
                      </Tag>
                    ) : null}
                  </Space>
                }
                description={ptcResult.error}
              />
            ) : null}

            <button
              type="button"
              className={batchChipClass}
              aria-expanded={ptcBatchExpanded}
              data-testid="ptc-batch-summary-chip"
              onClick={() => setPtcBatchExpanded((prev) => !prev)}
            >
              <span className="acf-pmr-batch-chip-main">
                {ptcBatchExpanded ? (
                  <DownOutlined aria-hidden />
                ) : (
                  <RightOutlined aria-hidden />
                )}
                <span>{formatPtcBatchSummaryChip(ptcResult, isEn)}</span>
              </span>
              <span style={{ fontSize: 11, fontWeight: 500 }}>
                {ptcBatchExpanded ? copy.ptc.collapseTraceLabel : copy.ptc.expandTraceLabel}
              </span>
            </button>

            {ptcBatchExpanded ? (
              <div className="acf-pmr-stack" data-testid="ptc-batch-details">
                <div>
                  <div className="acf-pmr-row-between" style={{ marginBottom: 8 }}>
                    <Text strong style={{ fontSize: 12 }}>
                      {copy.ptc.innerCallsTitle}
                    </Text>
                    <span className="acf-pmr-subtle acf-pmr-num">
                      {ptcResult.innerCalls.length} / {maxInnerCalls}
                    </span>
                  </div>
                  {ptcResult.innerCalls.length > 0 ? (
                    <div className="acf-pmr-trace-pills" data-testid="ptc-inner-calls">
                      {ptcResult.innerCalls.map((call) => {
                        const tone =
                          call.status === 'ok'
                            ? 'acf-pmr-trace-pill--ok'
                            : 'acf-pmr-trace-pill--error';
                        return (
                          <span
                            key={`${call.seq}-${call.tool}`}
                            className={`acf-pmr-trace-pill ${tone}`}
                            data-testid={`ptc-inner-call-${call.seq}`}
                          >
                            <span className="acf-pmr-mono">#{call.seq}</span>
                            <strong className="acf-pmr-mono">{call.tool}</strong>
                            <span>· {call.status}</span>
                            <span>· {call.durationMs}ms</span>
                            <span>· {formatBytesShort(call.summaryBytes)}</span>
                          </span>
                        );
                      })}
                    </div>
                  ) : (
                    <span className="acf-pmr-subtle">{copy.ptc.noInnerCalls}</span>
                  )}
                </div>

                <div>
                  <Text strong style={{ fontSize: 12, display: 'block', marginBottom: 6 }}>
                    {copy.ptc.consoleTitle}
                  </Text>
                  <pre className="acf-pmr-code-block" data-testid="ptc-console-output">
                    {ptcResult.consoleTail.length > 0
                      ? ptcResult.consoleTail.join('\n')
                      : copy.ptc.consoleEmpty}
                  </pre>
                </div>

                <div>
                  <div className="acf-pmr-row-between" style={{ marginBottom: 6 }}>
                    <Space size={8}>
                      <Text strong style={{ fontSize: 12 }}>
                        {copy.ptc.returnValueTitle}
                      </Text>
                      {ptcResult.truncated ? (
                        <Tag color="gold">{copy.ptc.truncatedNotice}</Tag>
                      ) : null}
                    </Space>
                    {ptcValueJson ? (
                      <Button
                        size="small"
                        icon={<CopyOutlined aria-hidden />}
                        data-testid="ptc-copy-value-btn"
                        onClick={() => void handleCopyString(ptcValueJson)}
                      >
                        {copy.ptc.copyValueBtn}
                      </Button>
                    ) : null}
                  </div>
                  <pre className="acf-pmr-code-block" data-testid="ptc-return-value">
                    {ptcValueJson || 'null'}
                  </pre>
                </div>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    );
  };

  // ── Tab 2 Render: Modality Degradation & Image Offload ───────────────────
  const renderModalityTab = () => {
    const offloadStats = modalityResult?.imageOffload;
    const totalConsideredImages = offloadStats
      ? offloadStats.offloadedCount + offloadStats.keptCount
      : 0;
    const offloadRatio =
      totalConsideredImages > 0 && offloadStats
        ? Math.min(
            1,
            Math.max(0, Number((offloadStats.offloadedCount / totalConsideredImages).toFixed(4))),
          )
        : 0;

    return (
      <div className="acf-pmr-stack" data-testid="modality-lab-tab-panel">
        <div className="acf-pmr-card">
          <div className="acf-pmr-row-between">
            <h4 className="acf-pmr-section-title">
              <FileImageOutlined aria-hidden />
              {copy.modality.presetsTitle}
            </h4>
            <span className="acf-pmr-subtle">POST /ai/modality-sanitizer/preview</span>
          </div>

          <div className="acf-pmr-controls-grid">
            <div>
              <Text strong style={{ fontSize: 12, display: 'block', marginBottom: 6 }}>
                {copy.modality.modelLabel}
              </Text>
              <Select
                data-testid="modality-model-select"
                style={{ width: '100%' }}
                value={targetModel}
                onChange={(val) => setTargetModel(val)}
                options={MODALITY_MODEL_OPTIONS.map((opt) => ({
                  value: opt.value,
                  label: isEn ? opt.labelEn : opt.labelZh,
                }))}
              />
            </div>

            <div className="acf-pmr-slider-box">
              <div className="acf-pmr-slider-label">
                <span>{copy.modality.offloadToggleLabel}</span>
                <Switch
                  size="small"
                  checked={imageOffloadEnabled}
                  data-testid="modality-offload-switch"
                  onChange={(checked) => setImageOffloadEnabled(checked)}
                />
              </div>
              <div className="acf-pmr-slider-label" style={{ marginTop: 4 }}>
                <span>{copy.modality.keepRecentLabel}</span>
                <span className="acf-pmr-slider-value" data-testid="modality-keep-images-value">
                  {keepRecentImages}
                </span>
              </div>
              <Slider
                min={0}
                max={10}
                step={1}
                disabled={!imageOffloadEnabled}
                value={keepRecentImages}
                onChange={(val) => setKeepRecentImages(val)}
                aria-label={copy.modality.keepRecentLabel}
              />
            </div>
          </div>

          <div className="acf-pmr-preset-strip">
            {MODALITY_SAMPLE_PRESETS.map((preset) => {
              const active = activeModalityPresetId === preset.id;
              return (
                <button
                  key={preset.id}
                  type="button"
                  data-testid={`modality-preset-${preset.id}`}
                  className={`acf-pmr-preset-btn ${active ? 'acf-pmr-preset-btn--active' : ''}`}
                  onClick={() => handleSelectModalityPreset(preset.id)}
                >
                  <FileImageOutlined aria-hidden />
                  <span>{isEn ? preset.labelEn : preset.labelZh}</span>
                </button>
              );
            })}
          </div>

          <div>
            <Text strong style={{ fontSize: 12, display: 'block', marginBottom: 6 }}>
              {copy.modality.messagesJsonLabel}
            </Text>
            <Input.TextArea
              data-testid="modality-messages-input"
              className="acf-pmr-code-textarea"
              value={modalityMessagesJson}
              onChange={(e) => {
                setModalityMessagesJson(e.target.value);
                setModalityError(null);
              }}
              autoSize={{ minRows: 5, maxRows: 10 }}
              spellCheck={false}
              aria-label={copy.modality.messagesJsonLabel}
            />
            {!parsedModalityMessages ? (
              <Text type="danger" style={{ fontSize: 12 }}>
                {copy.modality.invalidJsonError}
              </Text>
            ) : null}
          </div>

          <div className="acf-pmr-card-raised">
            <div className="acf-pmr-row-between">
              <Text strong style={{ fontSize: 12 }}>
                {copy.modality.lengthToggleLabel}
              </Text>
              <Switch
                size="small"
                checked={lengthRecoveryEnabled}
                data-testid="modality-length-switch"
                onChange={(checked) => setLengthRecoveryEnabled(checked)}
              />
            </div>
            {lengthRecoveryEnabled ? (
              <div className="acf-pmr-controls-grid">
                <div>
                  <span className="acf-pmr-subtle" style={{ display: 'block', marginBottom: 4 }}>
                    {copy.modality.lengthReplyLabel}
                  </span>
                  <Input.TextArea
                    data-testid="modality-length-reply-input"
                    value={lengthReplyContent}
                    onChange={(e) => setLengthReplyContent(e.target.value)}
                    autoSize={{ minRows: 2, maxRows: 4 }}
                  />
                </div>
                <div>
                  <span className="acf-pmr-subtle" style={{ display: 'block', marginBottom: 4 }}>
                    {copy.modality.lengthSampleContinuationLabel}
                  </span>
                  <Input.TextArea
                    data-testid="modality-length-continuation-input"
                    value={lengthContinuationSample}
                    onChange={(e) => setLengthContinuationSample(e.target.value)}
                    autoSize={{ minRows: 2, maxRows: 4 }}
                  />
                </div>
              </div>
            ) : null}
          </div>

          <div className="acf-pmr-row-between">
            <span className="acf-pmr-subtle">
              {targetModel} · {parsedModalityMessages ? parsedModalityMessages.length : 0} msgs
            </span>
            <Button
              type="primary"
              icon={<PlayCircleOutlined aria-hidden />}
              loading={modalityLoading}
              disabled={!parsedModalityMessages}
              data-testid="modality-run-btn"
              onClick={() => void handleRunModalityPreview()}
            >
              {copy.modality.runBtn}
            </Button>
          </div>
        </div>

        {modalityError ? (
          <Alert type="error" showIcon title={modalityError} data-testid="modality-request-error" />
        ) : null}

        {modalityResult ? (
          <>
            <div className="acf-pmr-card" data-testid="modality-degradation-card">
              <div className="acf-pmr-row-between">
                <h4 className="acf-pmr-section-title">
                  <SafetyOutlined aria-hidden />
                  {copy.modality.degradationTitle}
                </h4>
                <Space size={6} wrap>
                  <Tag className="acf-pmr-mono">{modalityResult.targetModel}</Tag>
                  <Tag color={modalityResult.catalogMatched ? 'blue' : 'default'}>
                    {modalityResult.catalogMatched
                      ? copy.modality.catalogMatched
                      : copy.modality.catalogFallback}
                  </Tag>
                </Space>
              </div>

              <div className="acf-pmr-row-between">
                <span
                  data-testid="modality-degraded-pill"
                  className={`acf-pmr-status-pill ${
                    modalityResult.sanitization.stats.degraded
                      ? 'acf-pmr-status-pill--warn'
                      : 'acf-pmr-status-pill--ok'
                  }`}
                >
                  {modalityResult.sanitization.stats.degraded ? (
                    <WarningOutlined aria-hidden />
                  ) : (
                    <CheckCircleOutlined aria-hidden />
                  )}
                  <span>{formatModalityDegradedPill(modalityResult.sanitization.stats, isEn)}</span>
                </span>

                <Space size={4} wrap>
                  <Tag color={modalityResult.resolvedCapabilities.visionSupported ? 'green' : 'default'}>
                    {copy.modality.capVision}:{' '}
                    {modalityResult.resolvedCapabilities.visionSupported ? 'ON' : 'OFF'}
                  </Tag>
                  <Tag color={modalityResult.resolvedCapabilities.videoSupported ? 'green' : 'default'}>
                    {copy.modality.capVideo}:{' '}
                    {modalityResult.resolvedCapabilities.videoSupported ? 'ON' : 'OFF'}
                  </Tag>
                  <Tag color={modalityResult.resolvedCapabilities.toolCallingSupported ? 'green' : 'default'}>
                    {copy.modality.capTools}:{' '}
                    {modalityResult.resolvedCapabilities.toolCallingSupported ? 'ON' : 'OFF'}
                  </Tag>
                  <Tag color={modalityResult.resolvedCapabilities.reasoningSupported ? 'blue' : 'default'}>
                    {copy.modality.capReasoning}:{' '}
                    {modalityResult.resolvedCapabilities.reasoningSupported ? 'ON' : 'OFF'}
                  </Tag>
                </Space>
              </div>

              {modalityResult.sanitization.stats.effortClampedFrom &&
              modalityResult.sanitization.stats.effortClampedTo ? (
                <Alert
                  type="info"
                  showIcon
                  data-testid="modality-effort-clamp-alert"
                  title={`${copy.modality.effortClampedPrefix}: ${modalityResult.sanitization.stats.effortClampedFrom} -> ${modalityResult.sanitization.stats.effortClampedTo}`}
                />
              ) : null}

              {modalityResult.sanitization.stats.warnings.length > 0 ? (
                <Space orientation="vertical" size={4} style={{ width: '100%' }}>
                  {modalityResult.sanitization.stats.warnings.map((warn, idx) => (
                    <Alert
                      key={`${idx}-${warn}`}
                      type="warning"
                      showIcon
                      title={warn}
                      data-testid={`modality-warning-${idx}`}
                    />
                  ))}
                </Space>
              ) : null}
            </div>

            <div className="acf-pmr-card" data-testid="modality-offload-card">
              <div className="acf-pmr-row-between">
                <h4 className="acf-pmr-section-title">
                  <ThunderboltOutlined aria-hidden />
                  {copy.modality.offloadTitle}
                </h4>
                <span className="acf-pmr-subtle acf-pmr-num">
                  keepRecentImages = {modalityResult.imageOffload.keepRecentImages}
                </span>
              </div>

              <div className="acf-pmr-metrics-grid">
                <div className="acf-pmr-metric-tile">
                  <span className="acf-pmr-metric-label">
                    {copy.modality.offloadedImagesLabel}
                  </span>
                  <span className="acf-pmr-metric-value" data-testid="modality-offloaded-count">
                    {groupDigits(modalityResult.imageOffload.offloadedCount)}
                  </span>
                </div>
                <div className="acf-pmr-metric-tile">
                  <span className="acf-pmr-metric-label">{copy.modality.keptImagesLabel}</span>
                  <span className="acf-pmr-metric-value" data-testid="modality-kept-count">
                    {groupDigits(modalityResult.imageOffload.keptCount)}
                  </span>
                </div>
                <div className="acf-pmr-metric-tile">
                  <span className="acf-pmr-metric-label">
                    {copy.modality.visionTokensSavedLabel}
                  </span>
                  <span className="acf-pmr-metric-value" data-testid="modality-tokens-saved">
                    ~{groupDigits(modalityResult.imageOffload.estimatedVisionTokensSaved)}
                  </span>
                </div>
              </div>

              <div className="acf-pmr-savings-bar-track" aria-hidden>
                <div
                  className="acf-pmr-savings-bar-fill"
                  data-testid="modality-savings-bar-fill"
                  style={{ transform: `scaleX(${offloadRatio})` }}
                />
              </div>

              {modalityResult.imageOffload.offloadedRefs.length > 0 ? (
                <div>
                  <Text strong style={{ fontSize: 12, display: 'block', marginBottom: 6 }}>
                    {copy.modality.offloadedRefsTitle}
                  </Text>
                  <div className="acf-pmr-trace-pills" data-testid="modality-offloaded-refs">
                    {modalityResult.imageOffload.offloadedRefs.map((item, idx) => (
                      <span
                        key={`${item.messageIndex}-${item.partIndex}-${item.ref}`}
                        className="acf-pmr-trace-pill acf-pmr-trace-pill--cached"
                        data-testid={`modality-offloaded-ref-${idx}`}
                      >
                        <span className="acf-pmr-mono">
                          msg[{item.messageIndex}].part[{item.partIndex}]
                        </span>
                        <span className="acf-pmr-mono">ref={item.ref}</span>
                        <span>~{groupDigits(item.estimatedTokensSaved)} tok</span>
                      </span>
                    ))}
                  </div>
                </div>
              ) : (
                <span className="acf-pmr-subtle">{copy.modality.noOffloadedImages}</span>
              )}
            </div>

            {modalityResult.lengthRecovery ? (
              <div className="acf-pmr-card" data-testid="modality-length-recovery-card">
                <div className="acf-pmr-row-between">
                  <h4 className="acf-pmr-section-title">
                    <ExperimentOutlined aria-hidden />
                    {copy.modality.lengthTitle}
                  </h4>
                  <Space size={6} wrap>
                    <span
                      data-testid="modality-length-decision-pill"
                      className={`acf-pmr-status-pill ${
                        modalityResult.lengthRecovery.shouldContinue
                          ? 'acf-pmr-status-pill--info'
                          : 'acf-pmr-status-pill--neutral'
                      }`}
                    >
                      {modalityResult.lengthRecovery.shouldContinue
                        ? copy.modality.lengthWillContinue
                        : copy.modality.lengthSkipped}
                    </span>
                    {modalityResult.lengthRecovery.mode ? (
                      <Tag color="geekblue" className="acf-pmr-mono">
                        {modalityResult.lengthRecovery.mode}
                      </Tag>
                    ) : null}
                    {modalityResult.lengthRecovery.skipReason ? (
                      <Tag className="acf-pmr-mono">
                        {modalityResult.lengthRecovery.skipReason}
                      </Tag>
                    ) : null}
                    <Tag className="acf-pmr-num">
                      {copy.modality.lengthAttemptLabel}:{' '}
                      {modalityResult.lengthRecovery.continuationAttempt} /{' '}
                      {modalityResult.lengthRecovery.maxContinuations}
                    </Tag>
                  </Space>
                </div>

                {modalityResult.lengthRecovery.anchoredTail ? (
                  <div>
                    <Text strong style={{ fontSize: 12, display: 'block', marginBottom: 4 }}>
                      {copy.modality.lengthAnchoredTailLabel}
                    </Text>
                    <pre className="acf-pmr-code-block" data-testid="modality-anchored-tail">
                      {modalityResult.lengthRecovery.anchoredTail}
                    </pre>
                  </div>
                ) : null}

                {modalityResult.lengthRecovery.continuationPrompt ? (
                  <div>
                    <Text strong style={{ fontSize: 12, display: 'block', marginBottom: 4 }}>
                      {copy.modality.lengthPromptLabel}
                    </Text>
                    <pre className="acf-pmr-code-block" data-testid="modality-continuation-prompt">
                      {modalityResult.lengthRecovery.continuationPrompt}
                    </pre>
                  </div>
                ) : null}

                {modalityResult.lengthRecovery.stitchedReply ? (
                  <div>
                    <Text strong style={{ fontSize: 12, display: 'block', marginBottom: 4 }}>
                      {copy.modality.lengthStitchedLabel}
                    </Text>
                    <pre className="acf-pmr-code-block" data-testid="modality-stitched-reply">
                      {modalityResult.lengthRecovery.stitchedReply}
                    </pre>
                  </div>
                ) : null}

                {modalityResult.lengthRecovery.truncatedToolCalls.length > 0 ? (
                  <div>
                    <Text strong style={{ fontSize: 12, display: 'block', marginBottom: 6 }}>
                      {copy.modality.lengthTruncatedToolsLabel}
                    </Text>
                    <div className="acf-pmr-trace-pills">
                      {modalityResult.lengthRecovery.truncatedToolCalls.map((tc) => (
                        <span
                          key={`${tc.index}-${tc.name}`}
                          className="acf-pmr-trace-pill acf-pmr-trace-pill--error"
                        >
                          <strong className="acf-pmr-mono">{tc.name}</strong>
                          <span>· {tc.reason}</span>
                          <span>· {groupDigits(tc.argumentsChars)} chars</span>
                        </span>
                      ))}
                    </div>
                  </div>
                ) : null}
              </div>
            ) : null}

            <div className="acf-pmr-card">
              <div className="acf-pmr-row-between">
                <Text strong style={{ fontSize: 12 }}>
                  {copy.modality.sanitizedPayloadTitle}
                </Text>
                <Button
                  size="small"
                  icon={<CopyOutlined aria-hidden />}
                  data-testid="modality-copy-sanitized-btn"
                  onClick={() => void handleCopyString(modalitySanitizedJson)}
                >
                  {copy.modality.copySanitizedBtn}
                </Button>
              </div>
              <pre className="acf-pmr-code-block" data-testid="modality-sanitized-preview">
                {modalitySanitizedJson}
              </pre>
            </div>
          </>
        ) : null}
      </div>
    );
  };

  // ── Tab 3 Render: Conditional Deep-Recall Active Memory ──────────────────
  const renderRecallTab = () => {
    const isEscalate = recallResult?.decision === 'escalate';

    return (
      <div className="acf-pmr-stack" data-testid="recall-lab-tab-panel">
        <div className="acf-pmr-card">
          <div className="acf-pmr-row-between">
            <h4 className="acf-pmr-section-title">
              <HistoryOutlined aria-hidden />
              {copy.recall.presetsTitle}
            </h4>
            <span className="acf-pmr-subtle">POST /memory/active-recall/preview</span>
          </div>

          <div className="acf-pmr-preset-strip">
            {RECALL_SAMPLE_PRESETS.map((preset) => {
              const active = activeRecallPresetId === preset.id;
              return (
                <button
                  key={preset.id}
                  type="button"
                  data-testid={`recall-preset-${preset.id}`}
                  className={`acf-pmr-preset-btn ${active ? 'acf-pmr-preset-btn--active' : ''}`}
                  onClick={() => handleSelectRecallPreset(preset.id)}
                >
                  <HistoryOutlined aria-hidden />
                  <span>{isEn ? preset.labelEn : preset.labelZh}</span>
                </button>
              );
            })}
          </div>

          <div>
            <Text strong style={{ fontSize: 12, display: 'block', marginBottom: 6 }}>
              {copy.recall.messageLabel}
            </Text>
            <Input.TextArea
              data-testid="recall-message-input"
              value={recallMessage}
              onChange={(e) => {
                setRecallMessage(e.target.value);
                setRecallError(null);
              }}
              placeholder={copy.recall.messagePlaceholder}
              autoSize={{ minRows: 3, maxRows: 6 }}
              aria-label={copy.recall.messageLabel}
            />
          </div>

          <div className="acf-pmr-controls-grid">
            <div className="acf-pmr-slider-box">
              <div className="acf-pmr-slider-label">
                <span>{copy.recall.overlapScoreLabel}</span>
                <span className="acf-pmr-slider-value" data-testid="recall-overlap-value">
                  {flatOverlapScore.toFixed(2)}
                </span>
              </div>
              <Slider
                min={0}
                max={1}
                step={0.05}
                value={flatOverlapScore}
                onChange={(val) => setFlatOverlapScore(val)}
                aria-label={copy.recall.overlapScoreLabel}
              />
            </div>

            <div className="acf-pmr-slider-box">
              <div className="acf-pmr-slider-label">
                <span>{copy.recall.thresholdLabel}</span>
                <span className="acf-pmr-slider-value" data-testid="recall-threshold-value">
                  {overlapThreshold.toFixed(2)}
                </span>
              </div>
              <Slider
                min={0.05}
                max={0.95}
                step={0.05}
                value={overlapThreshold}
                onChange={(val) => setOverlapThreshold(val)}
                aria-label={copy.recall.thresholdLabel}
              />
            </div>
          </div>

          <div className="acf-pmr-row-between">
            <Space size={8} wrap>
              <Text strong style={{ fontSize: 12 }}>
                {copy.recall.turnKindLabel}:
              </Text>
              <Select
                data-testid="recall-turn-kind-select"
                style={{ width: 170 }}
                size="small"
                value={turnKind}
                onChange={(val) => setTurnKind(val as ActiveMemoryRecallTurnKind)}
                options={RECALL_TURN_KINDS.map((kind) => ({
                  value: kind,
                  label: kind,
                }))}
              />
            </Space>
            <Button
              type="primary"
              icon={<PlayCircleOutlined aria-hidden />}
              loading={recallLoading}
              disabled={!recallMessage.trim()}
              data-testid="recall-run-btn"
              onClick={() => void handleRunRecallPreview()}
            >
              {copy.recall.runBtn}
            </Button>
          </div>
        </div>

        {recallError ? (
          <Alert type="error" showIcon title={recallError} data-testid="recall-request-error" />
        ) : null}

        {recallResult ? (
          <>
            <div className="acf-pmr-card" data-testid="recall-decision-card">
              <div className="acf-pmr-row-between">
                <h4 className="acf-pmr-section-title">{copy.recall.decisionTitle}</h4>
                <Space size={8} wrap>
                  <span
                    data-testid="recall-latency-pill"
                    className="acf-pmr-status-pill acf-pmr-status-pill--neutral"
                  >
                    {copy.recall.latencyLabel}: {recallResult.latencyMs}ms
                  </span>
                  <span
                    data-testid="recall-budget-pill"
                    className="acf-pmr-status-pill acf-pmr-status-pill--info"
                  >
                    {copy.recall.capsuleBudgetLabel}: {groupDigits(recallResult.capsuleTokens)} /{' '}
                    {groupDigits(recallResult.maxCapsuleTokens)}
                  </span>
                </Space>
              </div>

              <div className="acf-pmr-row-between">
                <span
                  data-testid="recall-decision-chip"
                  className={`acf-pmr-status-pill ${
                    isEscalate ? 'acf-pmr-status-pill--ok' : 'acf-pmr-status-pill--neutral'
                  }`}
                >
                  {isEscalate ? (
                    <ThunderboltOutlined aria-hidden />
                  ) : (
                    <CheckCircleOutlined aria-hidden />
                  )}
                  <span>{isEscalate ? copy.recall.escalateLabel : copy.recall.skipLabel}</span>
                </span>

                <Space size={6} wrap>
                  <Tag
                    color={isEscalate ? 'green' : 'default'}
                    className="acf-pmr-mono"
                    data-testid="recall-reason-badge"
                  >
                    {copy.recall.reasonLabels[recallResult.reason]}
                  </Tag>
                  <Tag className="acf-pmr-mono acf-pmr-num">
                    overlap {recallResult.flatOverlapScore.toFixed(2)} /{' '}
                    {recallResult.overlapThreshold.toFixed(2)}
                  </Tag>
                </Space>
              </div>

              <div data-testid="recall-signals-section">
                <Text strong style={{ fontSize: 12, display: 'block', marginBottom: 6 }}>
                  {copy.recall.signalsTitle}
                </Text>
                {recallResult.intentSignals.length > 0 ? (
                  <div className="acf-pmr-signal-strip">
                    {recallResult.intentSignals.map((sig, idx) => (
                      <span
                        key={`${idx}-${sig}`}
                        className="acf-pmr-signal-chip"
                        data-testid={`recall-signal-${idx}`}
                      >
                        {sig}
                      </span>
                    ))}
                  </div>
                ) : (
                  <span className="acf-pmr-subtle">{copy.recall.noSignalsDetected}</span>
                )}
              </div>

              {recallResult.degradedSources.length > 0 ? (
                <Alert
                  type="warning"
                  showIcon
                  data-testid="recall-degraded-sources-alert"
                  title={copy.recall.degradedSourcesTitle}
                  description={recallResult.degradedSources.join(', ')}
                />
              ) : null}
            </div>

            <div className="acf-pmr-card" data-testid="recall-capsule-card">
              <div className="acf-pmr-row-between">
                <h4 className="acf-pmr-section-title acf-pmr-mono">{copy.recall.capsuleTitle}</h4>
                {recallResult.capsuleText ? (
                  <Button
                    size="small"
                    icon={<CopyOutlined aria-hidden />}
                    data-testid="recall-copy-capsule-btn"
                    onClick={() => void handleCopyString(recallResult.capsuleText)}
                  >
                    {copy.recall.copyCapsuleBtn}
                  </Button>
                ) : null}
              </div>

              {recallResult.capsuleText ? (
                <pre className="acf-pmr-code-block" data-testid="recall-capsule-block">
                  {recallResult.capsuleText}
                </pre>
              ) : (
                <span className="acf-pmr-subtle" data-testid="recall-capsule-empty">
                  {isEscalate ? copy.recall.capsuleEmptyNoHits : copy.recall.capsuleEmptySkipped}
                </span>
              )}
            </div>

            <div className="acf-pmr-card" data-testid="recall-citations-card">
              <div className="acf-pmr-row-between">
                <h4 className="acf-pmr-section-title">{copy.recall.citationsTitle}</h4>
                <span className="acf-pmr-subtle acf-pmr-num">
                  {recallResult.citations.length}
                </span>
              </div>

              {recallResult.citations.length > 0 ? (
                <div className="acf-pmr-citation-list" data-testid="recall-citations-list">
                  {recallResult.citations.map((cit, idx) => (
                    <div
                      key={`${cit.source}-${cit.id}-${idx}`}
                      data-testid={`recall-citation-${idx}`}
                      className={`acf-pmr-citation-card ${
                        cit.redacted ? 'acf-pmr-citation-card--redacted' : ''
                      }`}
                    >
                      <div className="acf-pmr-row-between">
                        <Space size={6} wrap>
                          <Tag color="blue" className="acf-pmr-mono">
                            {copy.recall.sourceLabels[cit.source]}
                          </Tag>
                          <Text strong style={{ fontSize: 13 }}>
                            {cit.title}
                          </Text>
                          {cit.redacted ? (
                            <Tag color="orange" data-testid={`recall-citation-redacted-${idx}`}>
                              {copy.recall.redactedBadge}
                            </Tag>
                          ) : null}
                        </Space>
                        <Space size={8} wrap>
                          <Tag className="acf-pmr-num">
                            {Math.round(cit.score * 100)}%
                          </Tag>
                          {cit.updatedAt ? (
                            <span className="acf-pmr-subtle acf-pmr-num">
                              {copy.recall.updatedAtPrefix} {formatDateTime(cit.updatedAt)}
                            </span>
                          ) : null}
                        </Space>
                      </div>
                      <p className="acf-pmr-citation-snippet">{cit.snippet}</p>
                    </div>
                  ))}
                </div>
              ) : (
                <span className="acf-pmr-subtle" data-testid="recall-citations-empty">
                  {copy.recall.noCitations}
                </span>
              )}
            </div>
          </>
        ) : null}
      </div>
    );
  };

  return (
    <Drawer
      open={open}
      onClose={onClose}
      size={isMobile ? '100%' : 820}
      destroyOnHidden
      data-testid="ptc-modality-recall-lab-drawer"
      title={
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <Space size={8} wrap>
            <ExperimentOutlined style={{ color: 'var(--acf-color-primary)' }} aria-hidden />
            <span>{copy.title}</span>
            <span className="acf-pmr-zero-side-effect-badge">{copy.zeroSideEffect}</span>
          </Space>
          <Text type="secondary" style={{ fontSize: 12, fontWeight: 400 }}>
            {copy.subtitle}
          </Text>
        </div>
      }
      footer={
        <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
          <Button onClick={onClose} data-testid="ptc-lab-close-btn">
            {copy.closeBtn}
          </Button>
        </div>
      }
    >
      <Tabs
        activeKey={activeTab}
        onChange={(key) => setActiveTab(key as PtcModalityRecallTabKey)}
        items={[
          {
            key: 'ptc',
            label: (
              <span data-testid="ptc-lab-tab-trigger">
                <CodeOutlined aria-hidden /> {copy.tabs.ptc}
              </span>
            ),
            children: renderPtcTab(),
          },
          {
            key: 'modality',
            label: (
              <span data-testid="modality-lab-tab-trigger">
                <FileImageOutlined aria-hidden /> {copy.tabs.modality}
              </span>
            ),
            children: renderModalityTab(),
          },
          {
            key: 'recall',
            label: (
              <span data-testid="recall-lab-tab-trigger">
                <HistoryOutlined aria-hidden /> {copy.tabs.recall}
              </span>
            ),
            children: renderRecallTab(),
          },
        ]}
      />
    </Drawer>
  );
}

export default PtcAndModalityLabDrawer;
