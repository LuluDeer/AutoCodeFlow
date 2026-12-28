// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1030 > 900、SessionStepMinimap@L457 函数体 651 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type FocusEvent as ReactFocusEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from 'react';
import { theme } from 'antd';
import {
  BulbOutlined,
  CheckCircleOutlined,
  ExclamationCircleOutlined,
  PushpinFilled,
  PushpinOutlined,
  RobotOutlined,
  SafetyCertificateOutlined,
  SettingOutlined,
  ToolOutlined,
  UserOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import type { WorkbenchStep } from '../../pages/workbench/types-public';
import { stripActorPrefix } from '../../pages/workbench/format';
import { prefersReducedMotion } from '../../utils/scroll-reduced';
import { selectResolvedTheme, useThemeStore } from '../../theme/store';
import { DARK_TOKENS, FONT_STACKS, LIGHT_TOKENS } from '../../theme/tokens';

/** Minimum step count required before displaying the minimap rail (keeps short sessions noise-free). */
export const MIN_STEPS_TO_SHOW = 3;

/** Maximum preview character length rendered in the hover outline overlay. */
export const PREVIEW_MAX_CHARS = 40;

const SAFE_TRANSITION_PROPERTIES =
  'opacity, transform, background-color, border-color, box-shadow, color';

export type StepMinimapKind =
  | 'user'
  | 'tool'
  | 'approval'
  | 'error'
  | 'answer'
  | 'process';

export type StepMinimapFilter = 'all' | 'qa';

export interface StepMinimapItem {
  step: WorkbenchStep;
  seq: number;
  kind: StepMinimapKind;
  preview: string;
  isEmpty: boolean;
}

export interface SessionStepMinimapProps {
  /** Session steps to project onto the vertical minimap rail. */
  steps: readonly WorkbenchStep[];
  /** Currently active / focused step sequence number (optional; controlled when defined). */
  activeStepSeq?: number | null;
  /** Invoked when a user clicks any minimap node or outline row. */
  onJumpToStep: (seq: number) => void;
  /** Compact density for narrow containers or split panes. */
  compact?: boolean;
  className?: string;
  style?: CSSProperties;
}

interface MinimapCopy {
  navAriaLabel: string;
  outlineTitle: string;
  filterGroupAriaLabel: string;
  filterAll: string;
  filterQa: string;
  emptyPreview: string;
  emptyFiltered: string;
  resetFilter: string;
  pinOutline: string;
  unpinOutline: string;
  currentStepBadge: string;
  stepCount: (visible: number, total: number) => string;
  stepNodeAria: (seq: number, roleLabel: string, preview: string, isActive: boolean) => string;
  kindLabels: Record<StepMinimapKind, string>;
  reasoningLabel: string;
  systemLabel: string;
}

const ZH_COPY: MinimapCopy = {
  navAriaLabel: '会话步骤迷你导航',
  outlineTitle: '步骤大纲',
  filterGroupAriaLabel: '步骤视图筛选',
  filterAll: '全部步骤',
  filterQa: '仅看提问与最终回答',
  emptyPreview: '暂无摘要',
  emptyFiltered: '当前会话暂无提问或最终回答',
  resetFilter: '查看全部步骤',
  pinOutline: '固定大纲',
  unpinOutline: '取消固定',
  currentStepBadge: '当前',
  stepCount: (visible, total) => (visible === total ? `${total} 步` : `${visible}/${total} 步`),
  stepNodeAria: (seq, roleLabel, preview, isActive) =>
    `#${seq} · ${roleLabel}${isActive ? ' · 当前位置' : ''}${preview ? ` · ${preview}` : ''}`,
  kindLabels: {
    user: '用户提问',
    tool: '工具调用',
    approval: '人工审批',
    error: '错误',
    answer: '最终回答',
    process: '过程步骤',
  },
  reasoningLabel: '思考过程',
  systemLabel: '系统消息',
};

const EN_COPY: MinimapCopy = {
  navAriaLabel: 'Session step minimap',
  outlineTitle: 'Step Outline',
  filterGroupAriaLabel: 'Filter step view',
  filterAll: 'All steps',
  filterQa: 'Q&A only',
  emptyPreview: 'No preview',
  emptyFiltered: 'No questions or final answers in this session yet',
  resetFilter: 'Show all steps',
  pinOutline: 'Pin outline',
  unpinOutline: 'Unpin outline',
  currentStepBadge: 'Current',
  stepCount: (visible, total) => (visible === total ? `${total} steps` : `${visible}/${total} steps`),
  stepNodeAria: (seq, roleLabel, preview, isActive) =>
    `#${seq} · ${roleLabel}${isActive ? ' · Current' : ''}${preview ? ` · ${preview}` : ''}`,
  kindLabels: {
    user: 'Question',
    tool: 'Tool call',
    approval: 'Approval',
    error: 'Error',
    answer: 'Final answer',
    process: 'Process',
  },
  reasoningLabel: 'Reasoning',
  systemLabel: 'System',
};

function isZhLanguage(language?: string): boolean {
  return (language ?? 'zh').toLowerCase().startsWith('zh');
}

/** Classifies a `WorkbenchStep` into a minimap semantic visual kind. */
// eslint-disable-next-line react-refresh/only-export-components -- pure helper exported alongside component within 2-file boundary
export function classifyStepKind(step: Pick<WorkbenchStep, 'role'>): StepMinimapKind {
  const role = (step.role ?? '').trim().toLowerCase();
  if (role === 'user') return 'user';
  if (
    role === 'error'
    || role === 'failed'
    || role === 'failure'
    || role === 'exception'
    || role.includes('error')
    || role.includes('fail')
  ) {
    return 'error';
  }
  if (
    role === 'approval'
    || role === 'human_approval'
    || role === 'waiting_approval'
    || role.includes('approval')
  ) {
    return 'approval';
  }
  if (
    role === 'tool'
    || role === 'tool_call'
    || role === 'tool_result'
    || role === 'function'
  ) {
    return 'tool';
  }
  if (
    role === 'assistant'
    || role === 'final'
    || role === 'answer'
    || role === 'conclusion'
  ) {
    return 'answer';
  }
  return 'process';
}

/** Produces a clean single-line preview up to `maxChars` code points (default 40). */
// eslint-disable-next-line react-refresh/only-export-components -- pure helper exported alongside component within 2-file boundary
export function summarizeStepPreview(
  step: Pick<WorkbenchStep, 'role' | 'content' | 'contentPreview'>,
  maxChars = PREVIEW_MAX_CHARS,
): string {
  const raw = step.content || step.contentPreview || '';
  const cleaned = stripActorPrefix(step.role, raw)
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return '';
  const chars = Array.from(cleaned);
  if (chars.length <= maxChars) return cleaned;
  return `${chars.slice(0, maxChars).join('')}…`;
}

/**
 * Scrolls a workbench timeline container to the `[data-step-seq="<seq>"]` step node,
 * respecting `prefers-reduced-motion` via `prefersReducedMotion`.
 */
// eslint-disable-next-line react-refresh/only-export-components -- imperative scroll helper exported alongside component for 3-line timeline wiring
export function scrollToWorkbenchStep(
  container: ParentNode | null | undefined,
  seq: number,
  view?: Window | null,
): boolean {
  if (!container || !Number.isFinite(seq)) return false;
  const target = container.querySelector<HTMLElement>(`[data-step-seq="${Math.trunc(seq)}"]`);
  if (!target) return false;
  const behavior: ScrollBehavior = prefersReducedMotion(view) ? 'auto' : 'smooth';
  if (typeof target.scrollIntoView === 'function') {
    target.scrollIntoView({ behavior, block: 'center', inline: 'nearest' });
  }
  return true;
}

function isDarkHexOrRgb(color?: string): boolean {
  if (!color) return false;
  const trimmed = color.trim();
  const hexMatch = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(trimmed);
  if (hexMatch) {
    const raw = hexMatch[1];
    const full = raw.length === 3
      ? `${raw[0]}${raw[0]}${raw[1]}${raw[1]}${raw[2]}${raw[2]}`
      : raw;
    const r = parseInt(full.slice(0, 2), 16);
    const g = parseInt(full.slice(2, 4), 16);
    const b = parseInt(full.slice(4, 6), 16);
    return (0.299 * r + 0.587 * g + 0.114 * b) < 110;
  }
  const rgbMatch = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i.exec(trimmed);
  if (rgbMatch) {
    const r = Number(rgbMatch[1]);
    const g = Number(rgbMatch[2]);
    const b = Number(rgbMatch[3]);
    return (0.299 * r + 0.587 * g + 0.114 * b) < 110;
  }
  return false;
}

function useReducedMotionPreference(): boolean {
  const [reduced, setReduced] = useState<boolean>(() => prefersReducedMotion());

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return undefined;
    }
    const mql = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onChange = () => setReduced(prefersReducedMotion());
    if (typeof mql.addEventListener === 'function') {
      mql.addEventListener('change', onChange);
      return () => mql.removeEventListener('change', onChange);
    }
    const legacy = mql as MediaQueryList & {
      addListener?: (cb: () => void) => void;
      removeListener?: (cb: () => void) => void;
    };
    legacy.addListener?.(onChange);
    return () => legacy.removeListener?.(onChange);
  }, []);

  return reduced;
}

function safeMotionStyle(reducedMotion: boolean, durationMs = 150): CSSProperties {
  if (reducedMotion) {
    return {
      transitionProperty: 'none',
      transitionDuration: '0ms',
    };
  }
  return {
    transitionProperty: SAFE_TRANSITION_PROPERTIES,
    transitionDuration: `${durationMs}ms`,
    transitionTimingFunction: 'cubic-bezier(0.2, 0, 0, 1)',
  };
}

function resolveKindColor(
  kind: StepMinimapKind,
  isDark: boolean,
  token: ReturnType<typeof theme.useToken>['token'],
): string {
  switch (kind) {
    case 'user':
      return isDark
        ? (isDarkHexOrRgb(token.colorPrimary) ? '#60A5FA' : token.colorPrimary)
        : token.colorPrimary;
    case 'tool':
      return isDark ? '#22D3EE' : '#0891B2';
    case 'approval':
      return isDark ? '#FB923C' : '#EA580C';
    case 'error':
      return isDark ? '#F87171' : token.colorError;
    case 'answer':
      return isDark ? '#4ADE80' : '#16A34A';
    case 'process':
    default:
      return isDark ? '#94A3B8' : '#94A3B8';
  }
}

function resolveKindIcon(kind: StepMinimapKind, rawRole: string): ReactNode {
  switch (kind) {
    case 'user':
      return <UserOutlined aria-hidden="true" />;
    case 'tool':
      return <ToolOutlined aria-hidden="true" />;
    case 'approval':
      return <SafetyCertificateOutlined aria-hidden="true" />;
    case 'error':
      return <ExclamationCircleOutlined aria-hidden="true" />;
    case 'answer':
      return <CheckCircleOutlined aria-hidden="true" />;
    case 'process':
    default: {
      const normalized = rawRole.trim().toLowerCase();
      if (normalized === 'reasoning') return <BulbOutlined aria-hidden="true" />;
      if (normalized === 'system') return <SettingOutlined aria-hidden="true" />;
      return <RobotOutlined aria-hidden="true" />;
    }
  }
}

function resolveRoleLabel(item: StepMinimapItem, copy: MinimapCopy): string {
  if (item.kind === 'process') {
    const normalized = (item.step.role ?? '').trim().toLowerCase();
    if (normalized === 'reasoning') return copy.reasoningLabel;
    if (normalized === 'system') return copy.systemLabel;
  }
  return copy.kindLabels[item.kind];
}

function renderRailGlyph(
  kind: StepMinimapKind,
  color: string,
  active: boolean,
  ringSurface: string,
  reducedMotion: boolean,
  compact: boolean,
): ReactNode {
  const motion = safeMotionStyle(reducedMotion, 140);
  const ringShadow = active
    ? `0 0 0 2px ${ringSurface}, 0 0 0 3.5px ${color}`
    : 'none';

  if (kind === 'tool') {
    const width = compact ? 9 : 12;
    const height = compact ? 2.5 : 3;
    return (
      <span
        data-glyph="dash"
        aria-hidden="true"
        style={{
          display: 'block',
          width,
          height,
          borderRadius: 999,
          backgroundColor: color,
          boxShadow: ringShadow,
          transform: active && !reducedMotion ? 'scaleX(1.25)' : 'none',
          opacity: active ? 1 : 0.86,
          ...motion,
        }}
      />
    );
  }

  if (kind === 'approval') {
    const size = compact ? 6 : 7;
    return (
      <span
        data-glyph="diamond"
        aria-hidden="true"
        style={{
          display: 'block',
          width: size,
          height: size,
          borderRadius: 1.5,
          backgroundColor: color,
          boxShadow: ringShadow,
          transform: active && !reducedMotion ? 'rotate(45deg) scale(1.22)' : 'rotate(45deg)',
          opacity: active ? 1 : 0.92,
          ...motion,
        }}
      />
    );
  }

  if (kind === 'process') {
    const width = compact ? 6 : 8;
    const height = 2.5;
    return (
      <span
        data-glyph="muted-dash"
        aria-hidden="true"
        style={{
          display: 'block',
          width,
          height,
          borderRadius: 999,
          backgroundColor: color,
          boxShadow: ringShadow,
          opacity: active ? 1 : 0.6,
          ...motion,
        }}
      />
    );
  }

  // user (primary dot), error (red dot), answer (green dot)
  const size = compact ? 6.5 : 8;
  return (
    <span
      data-glyph="dot"
      aria-hidden="true"
      style={{
        display: 'block',
        width: size,
        height: size,
        borderRadius: '50%',
        backgroundColor: color,
        boxShadow: ringShadow,
        transform: active && !reducedMotion ? 'scale(1.22)' : 'none',
        opacity: active ? 1 : 0.92,
        ...motion,
      }}
    />
  );
}

/**
 * INNOV-23 · Session Step Minimap & Outline Rail.
 *
 * Projects long multi-turn agent sessions (30–60+ steps) into an unobtrusive
 * vertical minimap rail that expands on hover/focus into a compact outline
 * overlay with step numbers, role icons, 40-char previews, Q&A filtering,
 * and active step tracking. Automatically hides when fewer than 3 steps exist.
 */
export function SessionStepMinimap({
  steps,
  activeStepSeq,
  onJumpToStep,
  compact = false,
  className,
  style,
}: SessionStepMinimapProps) {
  const { i18n } = useTranslation();
  const { token } = theme.useToken();
  const resolvedTheme = useThemeStore(selectResolvedTheme);
  const reducedMotion = useReducedMotionPreference();

  const [filter, setFilter] = useState<StepMinimapFilter>('all');
  const [hovered, setHovered] = useState(false);
  const [focusWithin, setFocusWithin] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [hoveredRowSeq, setHoveredRowSeq] = useState<number | null>(null);
  const [selectedSeq, setSelectedSeq] = useState<number | null>(null);

  const outlineListRef = useRef<HTMLDivElement | null>(null);

  const isZh = isZhLanguage(i18n.resolvedLanguage || i18n.language);
  const copy = isZh ? ZH_COPY : EN_COPY;
  const isDark = resolvedTheme === 'dark' || isDarkHexOrRgb(token.colorBgContainer);

  const allItems = useMemo<StepMinimapItem[]>(() => {
    const indexed = steps.map((step, index) => ({ step, index }));
    indexed.sort((a, b) => (a.step.seq - b.step.seq) || (a.index - b.index));
    return indexed.map(({ step }) => {
      const preview = summarizeStepPreview(step, PREVIEW_MAX_CHARS);
      return {
        step,
        seq: step.seq,
        kind: classifyStepKind(step),
        preview,
        isEmpty: preview.length === 0,
      };
    });
  }, [steps]);

  const qaItems = useMemo(
    () => allItems.filter((item) => item.kind === 'user' || item.kind === 'answer'),
    [allItems],
  );

  const visibleItems = filter === 'qa' ? qaItems : allItems;

  const summaryCounts = useMemo(() => {
    let errors = 0;
    let approvals = 0;
    let tools = 0;
    for (const item of allItems) {
      if (item.kind === 'error') errors += 1;
      else if (item.kind === 'approval') approvals += 1;
      else if (item.kind === 'tool') tools += 1;
    }
    return { errors, approvals, tools };
  }, [allItems]);

  const resolvedActiveSeq = useMemo<number | null>(() => {
    if (activeStepSeq !== undefined) {
      return activeStepSeq;
    }
    if (selectedSeq !== null && allItems.some((item) => item.seq === selectedSeq)) {
      return selectedSeq;
    }
    return null;
  }, [activeStepSeq, selectedSeq, allItems]);

  const expanded = hovered || focusWithin || pinned;

  useEffect(() => {
    if (!expanded || resolvedActiveSeq === null) return;
    const listNode = outlineListRef.current;
    if (!listNode) return;
    const activeRow = listNode.querySelector<HTMLElement>('[data-active="true"]');
    if (activeRow && typeof activeRow.scrollIntoView === 'function') {
      activeRow.scrollIntoView({
        block: 'nearest',
        behavior: prefersReducedMotion() ? 'auto' : 'smooth',
      });
    }
  }, [expanded, resolvedActiveSeq, filter]);

  const handleJump = useCallback((seq: number) => {
    setSelectedSeq(seq);
    onJumpToStep(seq);
  }, [onJumpToStep]);

  const handleBlur = useCallback((event: ReactFocusEvent<HTMLElement>) => {
    const next = event.relatedTarget as Node | null;
    if (!next || !event.currentTarget.contains(next)) {
      setFocusWithin(false);
    }
  }, []);

  const handleKeyDown = useCallback((event: ReactKeyboardEvent<HTMLElement>) => {
    if (event.key === 'Escape') {
      setHovered(false);
      setFocusWithin(false);
      setPinned(false);
    }
  }, []);

  if (steps.length < MIN_STEPS_TO_SHOW) {
    return null;
  }

  const railBg = isDark ? 'rgba(26, 30, 47, 0.88)' : 'rgba(255, 255, 255, 0.92)';
  const outlineBg = isDark ? 'rgba(26, 30, 47, 0.96)' : 'rgba(255, 255, 255, 0.98)';
  const borderColor = isDark ? DARK_TOKENS.border : LIGHT_TOKENS.border;
  const textPrimary = isDark ? DARK_TOKENS.text : LIGHT_TOKENS.text;
  const textSecondary = isDark ? DARK_TOKENS.textSecondary : LIGHT_TOKENS.textSecondary;
  const mutedBg = isDark ? DARK_TOKENS.muted : LIGHT_TOKENS.muted;
  const ringSurface = isDark ? DARK_TOKENS.container : LIGHT_TOKENS.container;
  const activeBg = isDark ? 'rgba(59, 130, 246, 0.20)' : 'rgba(23, 92, 211, 0.08)';
  const hoverBg = isDark ? 'rgba(148, 163, 184, 0.14)' : 'rgba(15, 23, 42, 0.045)';
  const panelShadow = isDark
    ? '0 12px 30px rgba(0, 0, 0, 0.48)'
    : '0 10px 26px rgba(15, 23, 42, 0.11)';
  const primaryAccent = resolveKindColor('user', isDark, token);
  const denseRail = visibleItems.length > 24;
  const nodeHeight = compact ? (denseRail ? 10 : 13) : (denseRail ? 12 : 16);
  const motion = safeMotionStyle(reducedMotion, 150);

  return (
    <nav
      aria-label={copy.navAriaLabel}
      data-testid="session-step-minimap"
      data-theme-mode={isDark ? 'dark' : 'light'}
      data-compact={compact ? 'true' : 'false'}
      data-filter={filter}
      data-expanded={expanded ? 'true' : 'false'}
      data-reduced-motion={reducedMotion ? 'true' : 'false'}
      className={className}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => {
        setHovered(false);
        setHoveredRowSeq(null);
      }}
      onFocus={() => setFocusWithin(true)}
      onBlur={handleBlur}
      onKeyDown={handleKeyDown}
      style={{
        position: 'absolute',
        top: compact ? 8 : 12,
        right: compact ? 6 : 10,
        zIndex: 20,
        display: 'flex',
        alignItems: 'flex-start',
        maxHeight: 'calc(100% - 56px)',
        fontFamily: FONT_STACKS.body,
        ...style,
      }}
    >
      {expanded ? (
        <div
          style={{
            position: 'absolute',
            top: 0,
            right: '100%',
            paddingRight: 8,
            zIndex: 21,
          }}
        >
          <div
            role="region"
            aria-label={copy.outlineTitle}
            data-testid="session-step-minimap-outline"
            style={{
              width: compact ? 272 : 324,
              maxHeight: compact ? 340 : 420,
              display: 'flex',
              flexDirection: 'column',
              borderRadius: 12,
              border: `1px solid ${borderColor}`,
              backgroundColor: outlineBg,
              backdropFilter: 'blur(12px)',
              boxShadow: panelShadow,
              color: textPrimary,
              overflow: 'hidden',
              ...motion,
            }}
          >
            {/* Header */}
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
                padding: compact ? '8px 10px 6px' : '10px 12px 8px',
                borderBottom: `1px solid ${borderColor}`,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                <span
                  style={{
                    fontSize: compact ? 12 : 13,
                    fontWeight: 600,
                    color: textPrimary,
                    whiteSpace: 'nowrap',
                  }}
                >
                  {copy.outlineTitle}
                </span>
                <span
                  data-testid="step-minimap-count"
                  style={{
                    fontSize: 11,
                    fontFamily: FONT_STACKS.mono,
                    fontVariantNumeric: 'tabular-nums',
                    color: textSecondary,
                    backgroundColor: mutedBg,
                    padding: '1px 6px',
                    borderRadius: 999,
                    whiteSpace: 'nowrap',
                  }}
                >
                  {copy.stepCount(visibleItems.length, allItems.length)}
                </span>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                {!compact && summaryCounts.errors > 0 ? (
                  <span
                    data-testid="step-minimap-error-badge"
                    title={copy.kindLabels.error}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 3,
                      fontSize: 11,
                      fontFamily: FONT_STACKS.mono,
                      color: resolveKindColor('error', isDark, token),
                    }}
                  >
                    <ExclamationCircleOutlined aria-hidden="true" style={{ fontSize: 11 }} />
                    {summaryCounts.errors}
                  </span>
                ) : null}
                {!compact && summaryCounts.approvals > 0 ? (
                  <span
                    data-testid="step-minimap-approval-badge"
                    title={copy.kindLabels.approval}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 3,
                      fontSize: 11,
                      fontFamily: FONT_STACKS.mono,
                      color: resolveKindColor('approval', isDark, token),
                    }}
                  >
                    <SafetyCertificateOutlined aria-hidden="true" style={{ fontSize: 11 }} />
                    {summaryCounts.approvals}
                  </span>
                ) : null}
                <button
                  type="button"
                  data-testid="step-minimap-pin"
                  aria-label={pinned ? copy.unpinOutline : copy.pinOutline}
                  aria-pressed={pinned}
                  title={pinned ? copy.unpinOutline : copy.pinOutline}
                  onClick={() => setPinned((prev) => !prev)}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    width: 22,
                    height: 22,
                    padding: 0,
                    border: 'none',
                    borderRadius: 6,
                    cursor: 'pointer',
                    backgroundColor: pinned ? activeBg : 'transparent',
                    color: pinned ? primaryAccent : textSecondary,
                    ...motion,
                  }}
                >
                  {pinned
                    ? <PushpinFilled aria-hidden="true" style={{ fontSize: 12 }} />
                    : <PushpinOutlined aria-hidden="true" style={{ fontSize: 12 }} />}
                </button>
              </div>
            </div>

            {/* Filter segmented switch */}
            <div
              role="group"
              aria-label={copy.filterGroupAriaLabel}
              style={{
                display: 'flex',
                gap: 4,
                padding: compact ? '6px 8px' : '7px 10px',
                borderBottom: `1px solid ${borderColor}`,
                backgroundColor: mutedBg,
              }}
            >
              <button
                type="button"
                data-testid="step-minimap-filter-all"
                aria-pressed={filter === 'all'}
                onClick={() => setFilter('all')}
                style={{
                  flex: '0 0 auto',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 4,
                  padding: compact ? '3px 7px' : '4px 9px',
                  borderRadius: 7,
                  border: `1px solid ${filter === 'all' ? borderColor : 'transparent'}`,
                  backgroundColor: filter === 'all' ? ringSurface : 'transparent',
                  color: filter === 'all' ? textPrimary : textSecondary,
                  fontSize: 11.5,
                  fontWeight: filter === 'all' ? 600 : 500,
                  cursor: 'pointer',
                  whiteSpace: 'nowrap',
                  ...motion,
                }}
              >
                <span>{copy.filterAll}</span>
                <span
                  style={{
                    fontFamily: FONT_STACKS.mono,
                    fontSize: 10.5,
                    opacity: 0.75,
                  }}
                >
                  {allItems.length}
                </span>
              </button>

              <button
                type="button"
                data-testid="step-minimap-filter-qa"
                aria-pressed={filter === 'qa'}
                onClick={() => setFilter('qa')}
                style={{
                  flex: '1 1 auto',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 4,
                  padding: compact ? '3px 7px' : '4px 9px',
                  borderRadius: 7,
                  border: `1px solid ${filter === 'qa' ? borderColor : 'transparent'}`,
                  backgroundColor: filter === 'qa' ? ringSurface : 'transparent',
                  color: filter === 'qa' ? primaryAccent : textSecondary,
                  fontSize: 11.5,
                  fontWeight: filter === 'qa' ? 600 : 500,
                  cursor: 'pointer',
                  whiteSpace: 'nowrap',
                  ...motion,
                }}
              >
                <span>{copy.filterQa}</span>
                <span
                  style={{
                    fontFamily: FONT_STACKS.mono,
                    fontSize: 10.5,
                    opacity: 0.78,
                  }}
                >
                  {qaItems.length}
                </span>
              </button>
            </div>

            {/* Outline step list */}
            <div
              ref={outlineListRef}
              data-testid="step-minimap-outline-list"
              style={{
                flex: '1 1 auto',
                overflowY: 'auto',
                padding: compact ? '5px 6px' : '6px 8px',
                display: 'flex',
                flexDirection: 'column',
                gap: 2,
              }}
            >
              {visibleItems.length === 0 ? (
                <div
                  data-testid="step-minimap-empty-filtered"
                  style={{
                    padding: '18px 12px',
                    textAlign: 'center',
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    gap: 8,
                    color: textSecondary,
                    fontSize: 12,
                  }}
                >
                  <span>{copy.emptyFiltered}</span>
                  <button
                    type="button"
                    data-testid="step-minimap-reset-filter"
                    onClick={() => setFilter('all')}
                    style={{
                      padding: '4px 10px',
                      borderRadius: 6,
                      border: `1px solid ${borderColor}`,
                      backgroundColor: ringSurface,
                      color: primaryAccent,
                      fontSize: 12,
                      fontWeight: 500,
                      cursor: 'pointer',
                      ...motion,
                    }}
                  >
                    {copy.resetFilter}
                  </button>
                </div>
              ) : (
                visibleItems.map((item, idx) => {
                  const isActive = resolvedActiveSeq === item.seq;
                  const isRowHovered = hoveredRowSeq === item.seq;
                  const kindColor = resolveKindColor(item.kind, isDark, token);
                  const roleLabel = resolveRoleLabel(item, copy);
                  const previewText = item.isEmpty ? copy.emptyPreview : item.preview;

                  return (
                    <button
                      key={`outline-${item.seq}-${idx}`}
                      type="button"
                      data-testid={`step-minimap-outline-item-${item.seq}`}
                      data-step-seq={item.seq}
                      data-step-kind={item.kind}
                      data-active={isActive ? 'true' : 'false'}
                      aria-current={isActive ? 'step' : undefined}
                      aria-label={copy.stepNodeAria(item.seq, roleLabel, previewText, isActive)}
                      onClick={() => handleJump(item.seq)}
                      onMouseEnter={() => setHoveredRowSeq(item.seq)}
                      onMouseLeave={() => setHoveredRowSeq((cur) => (cur === item.seq ? null : cur))}
                      style={{
                        display: 'flex',
                        alignItems: 'flex-start',
                        gap: 8,
                        width: '100%',
                        padding: compact ? '5px 7px' : '6px 8px',
                        border: 'none',
                        borderLeft: `3px solid ${isActive ? kindColor : 'transparent'}`,
                        borderRadius: 7,
                        backgroundColor: isActive
                          ? activeBg
                          : isRowHovered
                            ? hoverBg
                            : 'transparent',
                        color: textPrimary,
                        textAlign: 'left',
                        cursor: 'pointer',
                        ...motion,
                      }}
                    >
                      <span
                        style={{
                          flex: '0 0 auto',
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          width: 20,
                          height: 20,
                          marginTop: 1,
                          borderRadius: 6,
                          backgroundColor: isDark
                            ? 'rgba(255, 255, 255, 0.06)'
                            : 'rgba(15, 23, 42, 0.045)',
                          color: kindColor,
                          fontSize: 12,
                        }}
                      >
                        {resolveKindIcon(item.kind, item.step.role)}
                      </span>

                      <div style={{ flex: '1 1 auto', minWidth: 0 }}>
                        <div
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: 5,
                            lineHeight: 1.35,
                          }}
                        >
                          <span
                            data-testid={`step-minimap-seq-${item.seq}`}
                            style={{
                              fontFamily: FONT_STACKS.mono,
                              fontVariantNumeric: 'tabular-nums',
                              fontSize: 11,
                              fontWeight: 600,
                              color: isActive ? kindColor : textSecondary,
                            }}
                          >
                            #{item.seq}
                          </span>
                          <span
                            style={{
                              fontSize: 11,
                              fontWeight: 500,
                              color: kindColor,
                              whiteSpace: 'nowrap',
                            }}
                          >
                            {roleLabel}
                          </span>
                          {isActive ? (
                            <span
                              data-testid="step-minimap-outline-active-badge"
                              style={{
                                marginLeft: 'auto',
                                fontSize: 10,
                                fontWeight: 600,
                                padding: '0 5px',
                                borderRadius: 999,
                                backgroundColor: primaryAccent,
                                color: '#FFFFFF',
                                lineHeight: '16px',
                                whiteSpace: 'nowrap',
                              }}
                            >
                              {copy.currentStepBadge}
                            </span>
                          ) : null}
                        </div>

                        <div
                          data-testid={`step-minimap-preview-${item.seq}`}
                          style={{
                            marginTop: 2,
                            fontSize: 12,
                            lineHeight: 1.4,
                            color: item.isEmpty ? textSecondary : textPrimary,
                            fontStyle: item.isEmpty ? 'italic' : 'normal',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {previewText}
                        </div>
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </div>
        </div>
      ) : null}

      {/* Minimalist vertical minimap rail */}
      <div
        data-testid="session-step-minimap-rail"
        style={{
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          gap: denseRail ? 2 : 3,
          width: compact ? 20 : 26,
          minHeight: compact ? 24 : 32,
          maxHeight: '100%',
          overflowY: 'auto',
          padding: compact ? '6px 2px' : '8px 3px',
          borderRadius: 999,
          border: `1px solid ${expanded ? primaryAccent : borderColor}`,
          backgroundColor: railBg,
          backdropFilter: 'blur(10px)',
          boxShadow: panelShadow,
          ...motion,
        }}
      >
        {filter === 'qa' ? (
          <span
            data-testid="step-minimap-filter-active-dot"
            title={copy.filterQa}
            aria-hidden="true"
            style={{
              display: 'block',
              width: compact ? 10 : 12,
              height: 2,
              borderRadius: 999,
              backgroundColor: primaryAccent,
              marginBottom: 2,
              flexShrink: 0,
            }}
          />
        ) : null}

        {visibleItems.map((item, idx) => {
          const isActive = resolvedActiveSeq === item.seq;
          const kindColor = resolveKindColor(item.kind, isDark, token);
          const roleLabel = resolveRoleLabel(item, copy);
          const previewText = item.isEmpty ? copy.emptyPreview : item.preview;

          return (
            <button
              key={`rail-${item.seq}-${idx}`}
              type="button"
              data-testid={`step-minimap-node-${item.seq}`}
              data-step-seq={item.seq}
              data-step-kind={item.kind}
              data-active={isActive ? 'true' : 'false'}
              aria-current={isActive ? 'step' : undefined}
              aria-label={copy.stepNodeAria(item.seq, roleLabel, previewText, isActive)}
              title={`#${item.seq} ${roleLabel}${previewText ? ` · ${previewText}` : ''}`}
              onClick={() => handleJump(item.seq)}
              style={{
                position: 'relative',
                flex: '0 0 auto',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                width: '100%',
                height: nodeHeight,
                padding: 0,
                border: 'none',
                borderRadius: 6,
                backgroundColor: isActive ? activeBg : 'transparent',
                cursor: 'pointer',
                ...motion,
              }}
            >
              {isActive ? (
                <span
                  data-testid="step-minimap-active-indicator"
                  aria-hidden="true"
                  style={{
                    position: 'absolute',
                    left: 0,
                    top: '50%',
                    width: 2.5,
                    height: Math.max(8, nodeHeight - 4),
                    transform: 'translateY(-50%)',
                    borderRadius: 999,
                    backgroundColor: kindColor,
                  }}
                />
              ) : null}
              {renderRailGlyph(
                item.kind,
                kindColor,
                isActive,
                ringSurface,
                reducedMotion,
                compact,
              )}
            </button>
          );
        })}
      </div>
    </nav>
  );
}

export default SessionStepMinimap;
