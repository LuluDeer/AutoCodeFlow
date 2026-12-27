// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1476 > 900、CompactionPreviewModal@L381 函数体 1177 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * 上下文压缩预览与步骤固定（Step-Pin）弹窗。
 *
 * 允许操作员在执行会话上下文压缩前：
 * - 直观对比压缩前 / 压缩后的预估 Token 预算与节省比例；
 * - 拖动 `keepRecentSteps`（2..24，默认 8）实时重算压缩预览；
 * - 按处置策略或关键词筛选步骤，一键固定（Pin）/ 取消固定关键步骤并立即刷新预览；
 * - 在确认摘要后执行真实压缩（`dryRun: false`），完成后通知工作台刷新上下文状态。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Button,
  Empty,
  Input,
  InputNumber,
  Modal,
  Popconfirm,
  Slider,
  Spin,
  Tag,
  Tooltip,
  Typography,
  type ButtonProps,
} from 'antd';
import {
  CheckCircleOutlined,
  ClearOutlined,
  CompressOutlined,
  DeleteOutlined,
  InfoCircleOutlined,
  PushpinFilled,
  PushpinOutlined,
  ReloadOutlined,
  SearchOutlined,
  ThunderboltOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import {
  applySessionCompaction,
  clampKeepRecentSteps,
  fetchCompactionPreview,
  updateCompactionPins,
} from '../../api/compactionPreview';
import {
  COMPACTION_DISPOSITIONS,
  COMPACTION_KEEP_RECENT_DEFAULT,
  COMPACTION_KEEP_RECENT_MAX,
  COMPACTION_KEEP_RECENT_MIN,
  type ApplyCompactionResponse,
  type CompactionPreviewModalProps,
  type CompactionPreviewResponse,
  type CompactionStepDisposition,
  type CompactionStepFilter,
} from './compactionPreviewTypes';
import { getErrMsg, showApiError } from '../../utils/error';
import { groupDigits } from '../../utils/number-format';
import { prefersReducedMotion } from '../../utils/scroll-reduced';
import { formatDateTime } from '../../utils/timeFormat';
import { message } from '../../utils/toast';

export type {
  ApplyCompactionResponse,
  CompactionPreviewModalProps,
  CompactionPreviewResponse,
  CompactionStepDisposition,
  CompactionStepFilter,
};

const { Text } = Typography;

const SLIDER_DEBOUNCE_MS = 120;

interface CompactionModalCopy {
  modalTitle: string;
  noSessionWarning: string;
  budgetTitle: string;
  refreshTooltip: string;
  beforeLabel: string;
  afterLabel: string;
  savingsPill: (pct: string, savedCompact: string) => string;
  noSavingsPill: string;
  savingsExactTip: (before: string, after: string, saved: string) => string;
  keepRecentLabel: string;
  keepRecentHint: (n: number) => string;
  keepRecentAria: string;
  filterAll: string;
  dispositions: Record<CompactionStepDisposition, string>;
  roles: Record<string, string>;
  searchPlaceholder: string;
  clearPinsBtn: string;
  clearPinsSuccess: string;
  pinBtn: string;
  unpinBtn: string;
  pinnedToast: (seq: number) => string;
  unpinnedToast: (seq: number) => string;
  pinFailed: string;
  emptyStepPreview: string;
  emptySteps: string;
  emptyFilteredSteps: string;
  loadErrorFallback: string;
  retryBtn: string;
  runningBanner: string;
  footerSummary: (compactable: number, kept: number, pinned: number) => string;
  footerNothingToCompact: string;
  closeBtn: string;
  compactCta: string;
  compactingCta: string;
  compactDisabledRunningTip: string;
  compactDisabledNoSavingsTip: string;
  confirmTitle: string;
  confirmDesc: (
    compactable: number,
    kept: number,
    pinned: number,
    savedCompact: string,
    pct: string,
  ) => string;
  confirmOk: string;
  confirmCancel: string;
  applySuccessToast: (summarized: number, savedCompact: string) => string;
  applySuccessBannerTitle: string;
  applySuccessBannerDesc: (
    summarized: number,
    kept: number,
    savedExact: string,
    completedAt: string,
    summaryStepId: string | null,
  ) => string;
  applyFailed: string;
  tokensUnit: (formatted: string) => string;
  approxTokensUnit: (formatted: string) => string;
  stepsCountLabel: (visible: number, total: number) => string;
}

const ZH_COPY: CompactionModalCopy = {
  modalTitle: '上下文压缩预览与步骤固定',
  noSessionWarning: '当前未选中有效会话，无法预览或执行上下文压缩。',
  budgetTitle: 'Token 预算对比',
  refreshTooltip: '重新计算压缩预览',
  beforeLabel: '压缩前',
  afterLabel: '压缩后',
  savingsPill: (pct, savedCompact) => `-${pct}% · 预计节省 ~${savedCompact} tokens`,
  noSavingsPill: '当前策略无需压缩（0% 节省）',
  savingsExactTip: (before, after, saved) =>
    `压缩前 ${before} tokens → 压缩后 ${after} tokens（预计节省 ${saved} tokens）`,
  keepRecentLabel: '保留最近步数',
  keepRecentHint: (n) => `最近 ${n} 步将原样保留，不被摘要`,
  keepRecentAria: '保留最近步数数值输入',
  filterAll: '全部',
  dispositions: {
    keep_pinned: '已固定',
    keep_recent: '保留近期',
    summarize: '将被摘要',
    drop_redundant: '丢弃冗余',
  },
  roles: {
    user: '用户',
    assistant: '助手',
    tool: '工具',
    system: '系统',
  },
  searchPlaceholder: '搜索步骤序号、角色或内容预览...',
  clearPinsBtn: '清空固定',
  clearPinsSuccess: '已清空所有固定步骤',
  pinBtn: '固定',
  unpinBtn: '取消固定',
  pinnedToast: (seq) => `已固定步骤 #${seq}，压缩时将原样保留`,
  unpinnedToast: (seq) => `已取消固定步骤 #${seq}`,
  pinFailed: '更新固定步骤失败',
  emptyStepPreview: '（无文本预览内容）',
  emptySteps: '当前会话暂无可预览的步骤。',
  emptyFilteredSteps: '没有符合当前筛选条件的步骤。',
  loadErrorFallback: '加载上下文压缩预览失败',
  retryBtn: '重试',
  runningBanner: '当前回合仍在执行中：可预览并调整固定步骤，需等待回合结束后再执行压缩。',
  footerSummary: (compactable, kept, pinned) =>
    `将压缩 ${compactable} 步 · 保留 ${kept} 步（含 ${pinned} 步固定）`,
  footerNothingToCompact: '当前配置下没有需要摘要或丢弃的步骤',
  closeBtn: '关闭',
  compactCta: '执行压缩',
  compactingCta: '压缩中...',
  compactDisabledRunningTip: '当前回合执行中，请待结束后再执行压缩',
  compactDisabledNoSavingsTip: '当前所有步骤均已保留，可调小「保留最近步数」或取消部分固定',
  confirmTitle: '确认执行上下文压缩？',
  confirmDesc: (compactable, kept, pinned, savedCompact, pct) =>
    `本次将对 ${compactable} 步执行摘要/清理，保留 ${kept} 步（含 ${pinned} 步已固定步骤），预计节省 ~${savedCompact} tokens（-${pct}%）。`,
  confirmOk: '确认执行',
  confirmCancel: '取消',
  applySuccessToast: (summarized, savedCompact) =>
    `上下文压缩已完成：摘要 ${summarized} 步，节省约 ${savedCompact} tokens`,
  applySuccessBannerTitle: '上下文压缩已生效',
  applySuccessBannerDesc: (summarized, kept, savedExact, completedAt, summaryStepId) =>
    `已摘要 ${summarized} 步、保留 ${kept} 步，预计节省 ${savedExact} tokens（完成时间：${completedAt}${summaryStepId ? `，摘要步骤：${summaryStepId}` : ''}）。`,
  applyFailed: '执行上下文压缩失败',
  tokensUnit: (formatted) => `${formatted} tokens`,
  approxTokensUnit: (formatted) => `~${formatted} tokens`,
  stepsCountLabel: (visible, total) => `显示 ${visible} / ${total} 步`,
};

const EN_COPY: CompactionModalCopy = {
  modalTitle: 'Context Compaction Preview & Step Pinning',
  noSessionWarning: 'No active session selected. Unable to preview or apply compaction.',
  budgetTitle: 'Token Budget Comparison',
  refreshTooltip: 'Recalculate compaction preview',
  beforeLabel: 'Before',
  afterLabel: 'After',
  savingsPill: (pct, savedCompact) => `-${pct}% / ~${savedCompact} tokens saved`,
  noSavingsPill: 'Nothing to compact (0% saved)',
  savingsExactTip: (before, after, saved) =>
    `${before} tokens before -> ${after} tokens after (${saved} tokens saved)`,
  keepRecentLabel: 'Keep recent steps',
  keepRecentHint: (n) => `Keep the latest ${n} steps verbatim`,
  keepRecentAria: 'Keep recent steps count',
  filterAll: 'All',
  dispositions: {
    keep_pinned: 'Pinned',
    keep_recent: 'Keep Recent',
    summarize: 'Will Summarize',
    drop_redundant: 'Drop Redundant',
  },
  roles: {
    user: 'User',
    assistant: 'Assistant',
    tool: 'Tool',
    system: 'System',
  },
  searchPlaceholder: 'Filter by #seq, role, kind, or preview...',
  clearPinsBtn: 'Clear pins',
  clearPinsSuccess: 'Cleared all pinned steps',
  pinBtn: 'Pin',
  unpinBtn: 'Unpin',
  pinnedToast: (seq) => `Pinned step #${seq} to preserve during compaction`,
  unpinnedToast: (seq) => `Unpinned step #${seq}`,
  pinFailed: 'Failed to update pinned steps',
  emptyStepPreview: '(No text preview)',
  emptySteps: 'No steps available to preview in this session.',
  emptyFilteredSteps: 'No steps match the current filter.',
  loadErrorFallback: 'Failed to load compaction preview',
  retryBtn: 'Retry',
  runningBanner:
    'Turn is currently running: you can inspect preview and adjust pins, then compact once finished.',
  footerSummary: (compactable, kept, pinned) =>
    `${compactable} to compact · ${kept} kept (${pinned} pinned)`,
  footerNothingToCompact: 'No steps eligible for summarization or dropping under current settings',
  closeBtn: 'Close',
  compactCta: 'Compact Now',
  compactingCta: 'Compacting...',
  compactDisabledRunningTip: 'Wait for the running turn to finish before compacting',
  compactDisabledNoSavingsTip:
    'All steps are currently kept. Reduce keep-recent steps or unpin steps to save tokens.',
  confirmTitle: 'Apply context compaction now?',
  confirmDesc: (compactable, kept, pinned, savedCompact, pct) =>
    `This will compact ${compactable} steps and keep ${kept} steps (${pinned} pinned), saving ~${savedCompact} tokens (-${pct}%).`,
  confirmOk: 'Confirm Compact',
  confirmCancel: 'Cancel',
  applySuccessToast: (summarized, savedCompact) =>
    `Compaction applied: ${summarized} steps summarized, ~${savedCompact} tokens saved`,
  applySuccessBannerTitle: 'Context compaction applied',
  applySuccessBannerDesc: (summarized, kept, savedExact, completedAt, summaryStepId) =>
    `Summarized ${summarized} steps, kept ${kept} steps, saved ~${savedExact} tokens (completed at ${completedAt}${summaryStepId ? `, summary step ${summaryStepId}` : ''}).`,
  applyFailed: 'Failed to apply context compaction',
  tokensUnit: (formatted) => `${formatted} tokens`,
  approxTokensUnit: (formatted) => `~${formatted} tokens`,
  stepsCountLabel: (visible, total) => `Showing ${visible} / ${total} steps`,
};

function isAbortLikeError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const rec = err as { name?: unknown; code?: unknown };
  return (
    rec.name === 'AbortError' ||
    rec.name === 'CanceledError' ||
    rec.code === 'ERR_CANCELED'
  );
}

function formatCompactTokens(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return '0';
  if (tokens >= 1_000_000) {
    const m = tokens / 1_000_000;
    return `${m >= 10 ? m.toFixed(0) : m.toFixed(1).replace(/\.0$/, '')}M`;
  }
  if (tokens >= 1_000) {
    const k = tokens / 1_000;
    return `${k >= 100 ? k.toFixed(0) : k.toFixed(1).replace(/\.0$/, '')}k`;
  }
  return groupDigits(Math.round(tokens));
}

function formatSavingsPct(pct: number): string {
  if (!Number.isFinite(pct) || pct <= 0) return '0';
  const rounded = Math.round(pct * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

function useReducedMotionPref(): boolean {
  const [reduced, setReduced] = useState<boolean>(() => prefersReducedMotion());

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return undefined;
    }
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const sync = () => setReduced(mq.matches);
    sync();
    if (typeof mq.addEventListener === 'function') {
      mq.addEventListener('change', sync);
      return () => mq.removeEventListener('change', sync);
    }
    return undefined;
  }, []);

  return reduced;
}

interface DispositionVisual {
  bg: string;
  border: string;
  text: string;
  dot: string;
}

const DISPOSITION_VISUALS: Record<CompactionStepDisposition, DispositionVisual> = {
  keep_pinned: {
    bg: 'var(--acf-color-info-bg)',
    border: 'var(--acf-color-info-border)',
    text: 'var(--acf-color-info-text)',
    dot: 'var(--acf-color-info)',
  },
  keep_recent: {
    bg: 'var(--acf-color-success-bg)',
    border: 'var(--acf-color-success-border)',
    text: 'var(--acf-color-success-text)',
    dot: 'var(--acf-color-success)',
  },
  summarize: {
    bg: 'var(--acf-color-warning-bg)',
    border: 'var(--acf-color-warning-border)',
    text: 'var(--acf-color-warning-text)',
    dot: 'var(--acf-color-warning)',
  },
  drop_redundant: {
    bg: 'var(--acf-color-danger-bg)',
    border: 'var(--acf-color-danger-border)',
    text: 'var(--acf-color-danger-text)',
    dot: 'var(--acf-color-danger)',
  },
};

function renderDispositionIcon(disposition: CompactionStepDisposition) {
  switch (disposition) {
    case 'keep_pinned':
      return <PushpinFilled aria-hidden style={{ fontSize: 11 }} />;
    case 'keep_recent':
      return <CheckCircleOutlined aria-hidden style={{ fontSize: 11 }} />;
    case 'summarize':
      return <CompressOutlined aria-hidden style={{ fontSize: 11 }} />;
    case 'drop_redundant':
      return <DeleteOutlined aria-hidden style={{ fontSize: 11 }} />;
  }
}

function resolveRoleTagColor(role: string): string {
  const norm = role.trim().toLowerCase();
  if (norm === 'user') return 'blue';
  if (norm === 'assistant') return 'green';
  if (norm === 'tool') return 'purple';
  if (norm === 'system') return 'gold';
  return 'default';
}

export function CompactionPreviewModal({
  open,
  sessionId,
  sessionTitle = null,
  running = false,
  defaultKeepRecentSteps = COMPACTION_KEEP_RECENT_DEFAULT,
  onClose,
  onCompacted,
}: CompactionPreviewModalProps) {
  const { i18n } = useTranslation();
  const isEn = (i18n.resolvedLanguage ?? i18n.language ?? 'zh')
    .toLowerCase()
    .startsWith('en');
  const copy = isEn ? EN_COPY : ZH_COPY;
  const reducedMotion = useReducedMotionPref();

  const trimmedSessionId = sessionId?.trim() || '';
  const initialKeepRecent = clampKeepRecentSteps(defaultKeepRecentSteps);

  const [keepRecentSteps, setKeepRecentSteps] = useState<number>(initialKeepRecent);
  const [preview, setPreview] = useState<CompactionPreviewResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [filter, setFilter] = useState<CompactionStepFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [pinningStepId, setPinningStepId] = useState<string | null>(null);
  const [clearingPins, setClearingPins] = useState(false);
  const [applying, setApplying] = useState(false);
  const [lastApplied, setLastApplied] = useState<{
    result: ApplyCompactionResponse;
    completedAt: string;
  } | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const reqSeqRef = useRef(0);
  const debounceTimerRef = useRef<number | null>(null);
  const lastRequestedKeepRef = useRef<number | null>(null);

  const clearDebounce = useCallback(() => {
    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
  }, []);

  const loadPreview = useCallback(
    async (sid: string, keepRecent: number) => {
      if (!sid) {
        setPreview(null);
        setErrorMsg(null);
        return;
      }
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      const seq = ++reqSeqRef.current;
      lastRequestedKeepRef.current = keepRecent;

      setLoading(true);
      setErrorMsg(null);
      try {
        const res = await fetchCompactionPreview(
          sid,
          { keepRecentSteps: keepRecent },
          controller.signal,
        );
        if (controller.signal.aborted || seq !== reqSeqRef.current) return;
        setPreview(res);
      } catch (err: unknown) {
        if (controller.signal.aborted || isAbortLikeError(err)) return;
        if (seq !== reqSeqRef.current) return;
        setErrorMsg(getErrMsg(err, copy.loadErrorFallback));
      } finally {
        if (!controller.signal.aborted && seq === reqSeqRef.current) {
          setLoading(false);
        }
      }
    },
    [copy.loadErrorFallback],
  );

  // 打开弹窗或切换会话时重置局部筛选态并立即加载最新预览
  useEffect(() => {
    clearDebounce();
    if (!open) {
      abortRef.current?.abort();
      return;
    }
    const nextKeep = clampKeepRecentSteps(defaultKeepRecentSteps);
    setKeepRecentSteps(nextKeep);
    setFilter('all');
    setSearchQuery('');
    setLastApplied(null);
    setPinningStepId(null);
    setClearingPins(false);
    setApplying(false);

    if (trimmedSessionId) {
      setPreview((prev) => (prev?.sessionId === trimmedSessionId ? prev : null));
      setErrorMsg(null);
      void loadPreview(trimmedSessionId, nextKeep);
    } else {
      setPreview(null);
      setErrorMsg(null);
    }

    return () => {
      clearDebounce();
      abortRef.current?.abort();
    };
  }, [open, trimmedSessionId, defaultKeepRecentSteps, loadPreview, clearDebounce]);

  const schedulePreviewFetch = useCallback(
    (nextValue: number, immediate: boolean) => {
      if (!trimmedSessionId) return;
      clearDebounce();
      if (immediate) {
        void loadPreview(trimmedSessionId, nextValue);
        return;
      }
      debounceTimerRef.current = window.setTimeout(() => {
        debounceTimerRef.current = null;
        void loadPreview(trimmedSessionId, nextValue);
      }, SLIDER_DEBOUNCE_MS);
    },
    [clearDebounce, loadPreview, trimmedSessionId],
  );

  const handleSliderChange = useCallback(
    (value: number) => {
      const clamped = clampKeepRecentSteps(value);
      setKeepRecentSteps(clamped);
      schedulePreviewFetch(clamped, false);
    },
    [schedulePreviewFetch],
  );

  const handleSliderComplete = useCallback(
    (value: number) => {
      const clamped = clampKeepRecentSteps(value);
      setKeepRecentSteps(clamped);
      if (lastRequestedKeepRef.current !== clamped || debounceTimerRef.current !== null) {
        schedulePreviewFetch(clamped, true);
      }
    },
    [schedulePreviewFetch],
  );

  const handleInputNumberChange = useCallback(
    (value: number | null) => {
      if (value === null || !Number.isFinite(value)) return;
      const clamped = clampKeepRecentSteps(value);
      setKeepRecentSteps(clamped);
      schedulePreviewFetch(clamped, true);
    },
    [schedulePreviewFetch],
  );

  const handleTogglePin = useCallback(
    async (stepId: string, stepSeq: number, currentlyPinned: boolean) => {
      if (
        !trimmedSessionId ||
        !preview ||
        preview.sessionId !== trimmedSessionId ||
        loading ||
        pinningStepId ||
        clearingPins ||
        applying
      ) {
        return;
      }
      const baseSet = new Set(preview.pinnedStepIds);
      if (currentlyPinned) {
        baseSet.delete(stepId);
      } else {
        baseSet.add(stepId);
      }
      const nextPinnedIds = Array.from(baseSet);

      setPinningStepId(stepId);
      try {
        await updateCompactionPins(trimmedSessionId, nextPinnedIds);
        message.success(
          currentlyPinned ? copy.unpinnedToast(stepSeq) : copy.pinnedToast(stepSeq),
        );
        await loadPreview(trimmedSessionId, keepRecentSteps);
      } catch (err: unknown) {
        showApiError(err, copy.pinFailed);
      } finally {
        setPinningStepId(null);
      }
    },
    [
      applying,
      clearingPins,
      copy,
      keepRecentSteps,
      loadPreview,
      loading,
      pinningStepId,
      preview,
      trimmedSessionId,
    ],
  );

  const handleClearAllPins = useCallback(async () => {
    if (
      !trimmedSessionId ||
      !preview ||
      preview.sessionId !== trimmedSessionId ||
      loading ||
      preview.pinnedStepIds.length === 0 ||
      pinningStepId ||
      clearingPins ||
      applying
    ) {
      return;
    }
    setClearingPins(true);
    try {
      await updateCompactionPins(trimmedSessionId, []);
      message.success(copy.clearPinsSuccess);
      await loadPreview(trimmedSessionId, keepRecentSteps);
    } catch (err: unknown) {
      showApiError(err, copy.pinFailed);
    } finally {
      setClearingPins(false);
    }
  }, [
    applying,
    clearingPins,
    copy.clearPinsSuccess,
    copy.pinFailed,
    keepRecentSteps,
    loadPreview,
    loading,
    pinningStepId,
    preview,
    trimmedSessionId,
  ]);

  const handleApplyCompaction = useCallback(async () => {
    if (
      !trimmedSessionId ||
      !preview ||
      preview.sessionId !== trimmedSessionId ||
      loading ||
      applying ||
      running
    ) {
      return;
    }
    setApplying(true);
    try {
      const result = await applySessionCompaction(trimmedSessionId, {
        keepRecentSteps,
        dryRun: false,
      });
      setLastApplied({
        result,
        completedAt: new Date().toISOString(),
      });
      message.success(
        copy.applySuccessToast(
          result.summarizedStepCount,
          formatCompactTokens(result.estimatedSavedTokens),
        ),
      );
      onCompacted?.(result);
      await loadPreview(trimmedSessionId, keepRecentSteps);
    } catch (err: unknown) {
      showApiError(err, copy.applyFailed);
    } finally {
      setApplying(false);
    }
  }, [
    applying,
    copy,
    keepRecentSteps,
    loadPreview,
    loading,
    onCompacted,
    preview,
    running,
    trimmedSessionId,
  ]);

  const stats = useMemo(() => {
    const counts: Record<CompactionStepDisposition, number> = {
      keep_pinned: 0,
      keep_recent: 0,
      summarize: 0,
      drop_redundant: 0,
    };
    const tokens: Record<CompactionStepDisposition, number> = {
      keep_pinned: 0,
      keep_recent: 0,
      summarize: 0,
      drop_redundant: 0,
    };
    const steps = preview?.steps ?? [];
    for (const step of steps) {
      counts[step.disposition] += 1;
      tokens[step.disposition] += step.estimatedTokens;
    }
    const compactableCount = counts.summarize + counts.drop_redundant;
    const keptCount = counts.keep_pinned + counts.keep_recent;
    return {
      counts,
      tokens,
      compactableCount,
      keptCount,
      pinnedCount: counts.keep_pinned,
    };
  }, [preview?.steps]);

  const filteredSteps = useMemo(() => {
    const steps = preview?.steps ?? [];
    const q = searchQuery.trim().toLowerCase();
    return steps.filter((step) => {
      if (filter !== 'all' && step.disposition !== filter) return false;
      if (!q) return true;
      const seqStr = `#${step.seq}`;
      return (
        seqStr.includes(q) ||
        String(step.seq).includes(q) ||
        step.role.toLowerCase().includes(q) ||
        step.kind.toLowerCase().includes(q) ||
        step.preview.toLowerCase().includes(q)
      );
    });
  }, [filter, preview?.steps, searchQuery]);

  const tokensBefore = preview?.estimatedTokensBefore ?? 0;
  const tokensAfter = preview?.estimatedTokensAfter ?? 0;
  const savedTokens = preview?.estimatedSavedTokens ?? 0;
  const savingsPct = preview?.estimatedSavingsPct ?? 0;
  const savingsPctStr = formatSavingsPct(savingsPct);
  const savedCompactStr = formatCompactTokens(savedTokens);

  const afterBarPct =
    tokensBefore > 0
      ? Math.min(100, Math.max(0, Math.round((tokensAfter / tokensBefore) * 1000) / 10))
      : 0;
  const savedBarPct =
    tokensBefore > 0
      ? Math.min(100 - afterBarPct, Math.max(0, Math.round((savedTokens / tokensBefore) * 1000) / 10))
      : 0;

  const hasSavingsOrCompactable = stats.compactableCount > 0 || savedTokens > 0;
  const isPreviewStale = !preview || preview.sessionId !== trimmedSessionId;
  const compactDisabled =
    !trimmedSessionId ||
    isPreviewStale ||
    loading ||
    running ||
    applying ||
    Boolean(pinningStepId) ||
    clearingPins ||
    !hasSavingsOrCompactable;

  const compactDisabledTip = running
    ? copy.compactDisabledRunningTip
    : !hasSavingsOrCompactable && preview
      ? copy.compactDisabledNoSavingsTip
      : undefined;

  const barTransition = reducedMotion
    ? 'none'
    : 'width var(--acf-dur-normal) var(--acf-ease), background-color var(--acf-dur-fast) var(--acf-ease)';
  const rowTransition = reducedMotion
    ? 'none'
    : 'border-color var(--acf-dur-fast) var(--acf-ease), background-color var(--acf-dur-fast) var(--acf-ease)';

  const sliderMarks = useMemo(
    () => ({
      [COMPACTION_KEEP_RECENT_MIN]: String(COMPACTION_KEEP_RECENT_MIN),
      [COMPACTION_KEEP_RECENT_DEFAULT]: String(COMPACTION_KEEP_RECENT_DEFAULT),
      16: '16',
      [COMPACTION_KEEP_RECENT_MAX]: String(COMPACTION_KEEP_RECENT_MAX),
    }),
    [],
  );

  const primaryCtaButton = (
    <Button
      type="primary"
      icon={<CompressOutlined aria-hidden />}
      loading={applying}
      disabled={compactDisabled}
      data-testid="compaction-apply-btn"
    >
      {applying ? copy.compactingCta : copy.compactCta}
    </Button>
  );

  return (
    <Modal
      open={open}
      onCancel={onClose}
      width={760}
      destroyOnHidden
      title={
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <span
            style={{
              width: 32,
              height: 32,
              borderRadius: 'var(--acf-radius-sm)',
              background: 'var(--acf-color-accent-soft)',
              color: 'var(--acf-color-primary)',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              flexShrink: 0,
            }}
          >
            <CompressOutlined aria-hidden />
          </span>
          <div style={{ minWidth: 0 }}>
            <div
              style={{
                fontWeight: 600,
                fontSize: 15,
                lineHeight: 1.3,
                color: 'var(--acf-color-text)',
              }}
            >
              {copy.modalTitle}
            </div>
            {sessionTitle?.trim() ? (
              <Text
                ellipsis={{ tooltip: sessionTitle.trim() }}
                style={{
                  fontSize: 12,
                  display: 'block',
                  maxWidth: 560,
                  color: 'var(--acf-color-text-secondary)',
                }}
              >
                {sessionTitle.trim()}
              </Text>
            ) : null}
          </div>
        </div>
      }
      footer={
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 10,
          }}
        >
          <span
            data-testid="compaction-footer-summary"
            style={{
              fontSize: 12,
              color: 'var(--acf-color-text-secondary)',
              fontVariantNumeric: 'tabular-nums',
            }}
          >
            {preview
              ? hasSavingsOrCompactable
                ? copy.footerSummary(
                    stats.compactableCount,
                    stats.keptCount,
                    stats.pinnedCount,
                  )
                : copy.footerNothingToCompact
              : null}
          </span>
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
            <Button onClick={onClose} data-testid="compaction-close-btn">
              {copy.closeBtn}
            </Button>
            {compactDisabled ? (
              <Tooltip title={compactDisabledTip}>{primaryCtaButton}</Tooltip>
            ) : (
              <Popconfirm
                title={copy.confirmTitle}
                description={
                  <span
                    data-testid="compaction-confirm-summary"
                    style={{ display: 'inline-block', maxWidth: 320 }}
                  >
                    {copy.confirmDesc(
                      stats.compactableCount,
                      stats.keptCount,
                      stats.pinnedCount,
                      savedCompactStr,
                      savingsPctStr,
                    )}
                  </span>
                }
                okText={copy.confirmOk}
                cancelText={copy.confirmCancel}
                okButtonProps={
                  {
                    loading: applying,
                    'data-testid': 'compaction-confirm-ok-btn',
                  } as ButtonProps
                }
                onConfirm={() => void handleApplyCompaction()}
              >
                {primaryCtaButton}
              </Popconfirm>
            )}
          </div>
        </div>
      }
      styles={{
        body: { paddingTop: 12, maxHeight: '74vh', overflowY: 'auto' },
      }}
    >
      {!trimmedSessionId ? (
        <Alert type="warning" showIcon title={copy.noSessionWarning} />
      ) : (
        <div
          data-testid="compaction-preview-modal-body"
          style={{ display: 'flex', flexDirection: 'column', gap: 14 }}
        >
          {running ? (
            <Alert
              type="info"
              showIcon
              icon={<InfoCircleOutlined aria-hidden />}
              title={copy.runningBanner}
              data-testid="compaction-running-banner"
            />
          ) : null}

          {lastApplied ? (
            <Alert
              type="success"
              showIcon
              closable
              onClose={() => setLastApplied(null)}
              title={copy.applySuccessBannerTitle}
              description={copy.applySuccessBannerDesc(
                lastApplied.result.summarizedStepCount,
                lastApplied.result.keptStepCount,
                groupDigits(lastApplied.result.estimatedSavedTokens),
                formatDateTime(lastApplied.completedAt),
                lastApplied.result.summaryStepId,
              )}
              data-testid="compaction-apply-success"
            />
          ) : null}

          {errorMsg ? (
            <Alert
              type="error"
              showIcon
              title={errorMsg}
              data-testid="compaction-preview-error"
              action={
                <Button
                  size="small"
                  onClick={() => void loadPreview(trimmedSessionId, keepRecentSteps)}
                  data-testid="compaction-retry-btn"
                >
                  {copy.retryBtn}
                </Button>
              }
            />
          ) : null}

          {/* Before vs After Token Budget Visual Card */}
          <section
            aria-label={copy.budgetTitle}
            data-testid="compaction-budget-card"
            style={{
              background: 'var(--acf-color-surface-raised)',
              border: '1px solid var(--acf-color-border)',
              borderRadius: 'var(--acf-radius-md)',
              padding: 14,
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
                flexWrap: 'wrap',
                gap: 8,
              }}
            >
              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <Text
                  strong
                  style={{ fontSize: 13, color: 'var(--acf-color-text)' }}
                >
                  {copy.budgetTitle}
                </Text>
                <Tooltip title={copy.refreshTooltip}>
                  <Button
                    type="text"
                    size="small"
                    icon={<ReloadOutlined aria-hidden />}
                    loading={loading}
                    onClick={() => void loadPreview(trimmedSessionId, keepRecentSteps)}
                    aria-label={copy.refreshTooltip}
                    data-testid="compaction-refresh-btn"
                  />
                </Tooltip>
              </div>

              <Tooltip
                title={
                  preview
                    ? copy.savingsExactTip(
                        groupDigits(tokensBefore),
                        groupDigits(tokensAfter),
                        groupDigits(savedTokens),
                      )
                    : undefined
                }
              >
                <span
                  data-testid="compaction-savings-pill"
                  role="status"
                  aria-live="polite"
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 5,
                    padding: '3px 10px',
                    borderRadius: 999,
                    fontSize: 12,
                    fontWeight: 600,
                    fontVariantNumeric: 'tabular-nums',
                    background:
                      savedTokens > 0
                        ? 'var(--acf-color-success-bg)'
                        : 'var(--acf-color-neutral-bg)',
                    border: `1px solid ${
                      savedTokens > 0
                        ? 'var(--acf-color-success-border)'
                        : 'var(--acf-color-neutral-border)'
                    }`,
                    color:
                      savedTokens > 0
                        ? 'var(--acf-color-success-text)'
                        : 'var(--acf-color-neutral-text)',
                    transition: rowTransition,
                  }}
                >
                  <ThunderboltOutlined aria-hidden style={{ fontSize: 12 }} />
                  <span>
                    {savedTokens > 0
                      ? copy.savingsPill(savingsPctStr, savedCompactStr)
                      : copy.noSavingsPill}
                  </span>
                </span>
              </Tooltip>
            </div>

            {/* Dual Horizontal Comparison Bars */}
            <div
              data-testid="compaction-budget-bars"
              style={{ display: 'flex', flexDirection: 'column', gap: 8 }}
            >
              {/* Before Bar */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    fontSize: 12,
                  }}
                >
                  <span style={{ color: 'var(--acf-color-text-secondary)' }}>
                    {copy.beforeLabel}
                  </span>
                  <span
                    data-testid="compaction-tokens-before"
                    style={{
                      fontWeight: 600,
                      color: 'var(--acf-color-text)',
                      fontVariantNumeric: 'tabular-nums',
                      fontFamily: 'var(--acf-font-family-mono)',
                    }}
                  >
                    {copy.tokensUnit(groupDigits(tokensBefore))}
                  </span>
                </div>
                <div
                  style={{
                    height: 10,
                    borderRadius: 999,
                    overflow: 'hidden',
                    background: 'var(--acf-color-border)',
                  }}
                >
                  <div
                    data-testid="compaction-before-bar-fill"
                    style={{
                      height: '100%',
                      width: tokensBefore > 0 ? '100%' : '0%',
                      borderRadius: 999,
                      background:
                        savedTokens > 0
                          ? 'var(--acf-color-warning)'
                          : 'var(--acf-color-info)',
                      transition: barTransition,
                    }}
                  />
                </div>
              </div>

              {/* After Bar + Saved Delta Track */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    fontSize: 12,
                  }}
                >
                  <span style={{ color: 'var(--acf-color-text-secondary)' }}>
                    {copy.afterLabel}
                  </span>
                  <span
                    data-testid="compaction-tokens-after"
                    style={{
                      fontWeight: 600,
                      color:
                        savedTokens > 0
                          ? 'var(--acf-color-success-text)'
                          : 'var(--acf-color-text)',
                      fontVariantNumeric: 'tabular-nums',
                      fontFamily: 'var(--acf-font-family-mono)',
                    }}
                  >
                    {copy.tokensUnit(groupDigits(tokensAfter))}
                  </span>
                </div>
                <div
                  style={{
                    height: 10,
                    borderRadius: 999,
                    overflow: 'hidden',
                    background: 'var(--acf-color-border)',
                    display: 'flex',
                  }}
                >
                  <div
                    data-testid="compaction-after-bar-fill"
                    style={{
                      height: '100%',
                      width: `${afterBarPct}%`,
                      background: 'var(--acf-color-success)',
                      transition: barTransition,
                    }}
                  />
                  {savedBarPct > 0 ? (
                    <div
                      data-testid="compaction-saved-bar-delta"
                      style={{
                        height: '100%',
                        width: `${savedBarPct}%`,
                        background: 'var(--acf-color-success-bg)',
                        borderLeft: '1px dashed var(--acf-color-success-border)',
                        transition: barTransition,
                      }}
                    />
                  ) : null}
                </div>
              </div>
            </div>

            {/* Disposition Summary Strip */}
            <div
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                gap: 6,
                paddingTop: 2,
              }}
            >
              {COMPACTION_DISPOSITIONS.map((disp) => {
                const visual = DISPOSITION_VISUALS[disp];
                return (
                  <span
                    key={disp}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 5,
                      padding: '2px 8px',
                      borderRadius: 999,
                      fontSize: 11,
                      fontVariantNumeric: 'tabular-nums',
                      background: visual.bg,
                      border: `1px solid ${visual.border}`,
                      color: visual.text,
                    }}
                  >
                    <span
                      aria-hidden="true"
                      style={{
                        width: 6,
                        height: 6,
                        borderRadius: '50%',
                        background: visual.dot,
                        flexShrink: 0,
                      }}
                    />
                    <span>{copy.dispositions[disp]}</span>
                    <strong>{stats.counts[disp]}</strong>
                    <span style={{ opacity: 0.85 }}>
                      ({formatCompactTokens(stats.tokens[disp])})
                    </span>
                  </span>
                );
              })}
            </div>
          </section>

          {/* keepRecentSteps Slider Control (2..24, default 8) */}
          <div
            data-testid="compaction-keep-recent-control"
            style={{
              background: 'var(--acf-color-surface)',
              border: '1px solid var(--acf-color-border)',
              borderRadius: 'var(--acf-radius-md)',
              padding: '10px 14px',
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
                flexWrap: 'wrap',
                gap: 8,
              }}
            >
              <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                <Text strong style={{ fontSize: 13, color: 'var(--acf-color-text)' }}>
                  {copy.keepRecentLabel}
                </Text>
                <span style={{ fontSize: 12, color: 'var(--acf-color-text-secondary)' }}>
                  {copy.keepRecentHint(keepRecentSteps)}
                </span>
              </div>
              <InputNumber
                min={COMPACTION_KEEP_RECENT_MIN}
                max={COMPACTION_KEEP_RECENT_MAX}
                step={1}
                size="small"
                value={keepRecentSteps}
                onChange={handleInputNumberChange}
                aria-label={copy.keepRecentAria}
                data-testid="compaction-keep-recent-input"
                style={{ width: 72 }}
              />
            </div>
            <Slider
              min={COMPACTION_KEEP_RECENT_MIN}
              max={COMPACTION_KEEP_RECENT_MAX}
              step={1}
              marks={sliderMarks}
              value={keepRecentSteps}
              onChange={handleSliderChange}
              onChangeComplete={handleSliderComplete}
              tooltip={{ formatter: (v) => (v !== undefined ? String(v) : '') }}
              aria-label={copy.keepRecentLabel}
            />
          </div>

          {/* Filter Chips & Search Bar */}
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: 8,
            }}
          >
            <div
              role="group"
              aria-label={copy.modalTitle}
              style={{ display: 'inline-flex', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}
            >
              {(
                ['all', ...COMPACTION_DISPOSITIONS] as readonly CompactionStepFilter[]
              ).map((option) => {
                const active = filter === option;
                const count =
                  option === 'all'
                    ? (preview?.steps.length ?? 0)
                    : stats.counts[option];
                const label =
                  option === 'all' ? copy.filterAll : copy.dispositions[option];
                return (
                  <button
                    key={option}
                    type="button"
                    aria-pressed={active}
                    data-testid={`compaction-filter-${option}`}
                    onClick={() => setFilter(option)}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 5,
                      padding: '3px 10px',
                      borderRadius: 999,
                      fontSize: 12,
                      fontWeight: active ? 600 : 500,
                      cursor: 'pointer',
                      fontVariantNumeric: 'tabular-nums',
                      background: active
                        ? 'var(--acf-color-accent-soft)'
                        : 'var(--acf-color-surface)',
                      border: `1px solid ${
                        active
                          ? 'var(--acf-color-accent-line)'
                          : 'var(--acf-color-border)'
                      }`,
                      color: active
                        ? 'var(--acf-color-primary)'
                        : 'var(--acf-color-text-secondary)',
                      transition: rowTransition,
                    }}
                  >
                    <span>{label}</span>
                    <span>({count})</span>
                  </button>
                );
              })}
            </div>

            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              {preview && preview.pinnedStepIds.length > 0 ? (
                <Button
                  size="small"
                  type="text"
                  icon={<ClearOutlined aria-hidden />}
                  loading={clearingPins}
                  disabled={loading || isPreviewStale || Boolean(pinningStepId) || applying}
                  onClick={() => void handleClearAllPins()}
                  data-testid="compaction-clear-pins-btn"
                >
                  {copy.clearPinsBtn}
                </Button>
              ) : null}
              <Input
                size="small"
                allowClear
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                prefix={<SearchOutlined aria-hidden style={{ color: 'var(--acf-color-text-tertiary)' }} />}
                placeholder={copy.searchPlaceholder}
                data-testid="compaction-step-search"
                style={{ width: 210 }}
              />
            </div>
          </div>

          {/* Step List */}
          <Spin spinning={loading}>
            <div
              data-testid="compaction-step-list"
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
                minHeight: 120,
              }}
            >
              {preview && preview.steps.length > 0 ? (
                <div
                  style={{
                    fontSize: 11,
                    color: 'var(--acf-color-text-tertiary)',
                    fontVariantNumeric: 'tabular-nums',
                  }}
                >
                  {copy.stepsCountLabel(filteredSteps.length, preview.steps.length)}
                </div>
              ) : null}

              {!loading && (!preview || preview.steps.length === 0) ? (
                <Empty
                  image={Empty.PRESENTED_IMAGE_SIMPLE}
                  description={copy.emptySteps}
                />
              ) : !loading && filteredSteps.length === 0 ? (
                <Empty
                  image={Empty.PRESENTED_IMAGE_SIMPLE}
                  description={copy.emptyFilteredSteps}
                />
              ) : (
                filteredSteps.map((step) => {
                  const visual = DISPOSITION_VISUALS[step.disposition];
                  const isPinningThis = pinningStepId === step.stepId;
                  const roleLabel =
                    copy.roles[step.role.trim().toLowerCase()] ?? step.role;
                  const showKind =
                    Boolean(step.kind) &&
                    step.kind.trim().toLowerCase() !== step.role.trim().toLowerCase();

                  return (
                    <div
                      key={step.stepId}
                      data-testid={`compaction-step-row-${step.stepId}`}
                      style={{
                        background: step.pinned
                          ? 'var(--acf-color-info-bg)'
                          : 'var(--acf-color-surface)',
                        border: `1px solid ${
                          step.pinned
                            ? 'var(--acf-color-info-border)'
                            : 'var(--acf-color-border)'
                        }`,
                        borderRadius: 'var(--acf-radius-sm)',
                        padding: '10px 12px',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 6,
                        transition: rowTransition,
                      }}
                    >
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          flexWrap: 'wrap',
                          gap: 8,
                        }}
                      >
                        <div
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            flexWrap: 'wrap',
                            gap: 6,
                            minWidth: 0,
                          }}
                        >
                          <span
                            data-testid={`compaction-step-seq-${step.stepId}`}
                            style={{
                              fontFamily: 'var(--acf-font-family-mono)',
                              fontVariantNumeric: 'tabular-nums',
                              fontSize: 12,
                              fontWeight: 600,
                              padding: '1px 6px',
                              borderRadius: 'var(--acf-radius-sm)',
                              background: 'var(--acf-color-surface-raised)',
                              border: '1px solid var(--acf-color-border)',
                              color: 'var(--acf-color-text)',
                            }}
                          >
                            #{step.seq}
                          </span>

                          <Tag
                            color={resolveRoleTagColor(step.role)}
                            style={{ marginInlineEnd: 0, fontSize: 11 }}
                          >
                            {roleLabel}
                          </Tag>

                          {showKind ? (
                            <span
                              style={{
                                fontSize: 11,
                                color: 'var(--acf-color-text-tertiary)',
                                fontFamily: 'var(--acf-font-family-mono)',
                              }}
                            >
                              {step.kind}
                            </span>
                          ) : null}

                          <span
                            data-testid={`compaction-step-tokens-${step.stepId}`}
                            style={{
                              fontSize: 11,
                              fontVariantNumeric: 'tabular-nums',
                              fontFamily: 'var(--acf-font-family-mono)',
                              padding: '1px 7px',
                              borderRadius: 999,
                              background: 'var(--acf-color-neutral-bg)',
                              border: '1px solid var(--acf-color-neutral-border)',
                              color: 'var(--acf-color-neutral-text)',
                            }}
                          >
                            {copy.approxTokensUnit(groupDigits(step.estimatedTokens))}
                          </span>

                          <span
                            data-testid={`compaction-step-disposition-${step.stepId}`}
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 4,
                              fontSize: 11,
                              fontWeight: 600,
                              padding: '1px 8px',
                              borderRadius: 999,
                              background: visual.bg,
                              border: `1px solid ${visual.border}`,
                              color: visual.text,
                            }}
                          >
                            {renderDispositionIcon(step.disposition)}
                            <span>{copy.dispositions[step.disposition]}</span>
                          </span>
                        </div>

                        <Button
                          size="small"
                          type={step.pinned ? 'primary' : 'default'}
                          ghost={step.pinned}
                          icon={
                            step.pinned ? (
                              <PushpinFilled aria-hidden />
                            ) : (
                              <PushpinOutlined aria-hidden />
                            )
                          }
                          loading={isPinningThis}
                          disabled={
                            loading ||
                            isPreviewStale ||
                            (Boolean(pinningStepId) && !isPinningThis) ||
                            clearingPins ||
                            applying
                          }
                          aria-pressed={step.pinned}
                          data-testid={`compaction-pin-btn-${step.stepId}`}
                          onClick={() =>
                            void handleTogglePin(step.stepId, step.seq, step.pinned)
                          }
                        >
                          {step.pinned ? copy.unpinBtn : copy.pinBtn}
                        </Button>
                      </div>

                      <div
                        data-testid={`compaction-step-preview-${step.stepId}`}
                        title={step.preview || undefined}
                        style={{
                          fontSize: 12,
                          lineHeight: 1.5,
                          color: step.preview
                            ? 'var(--acf-color-text-secondary)'
                            : 'var(--acf-color-text-tertiary)',
                          fontStyle: step.preview ? 'normal' : 'italic',
                          display: '-webkit-box',
                          WebkitLineClamp: 2,
                          WebkitBoxOrient: 'vertical',
                          overflow: 'hidden',
                          wordBreak: 'break-word',
                        }}
                      >
                        {step.preview || copy.emptyStepPreview}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </Spin>
        </div>
      )}
    </Modal>
  );
}

export default CompactionPreviewModal;
