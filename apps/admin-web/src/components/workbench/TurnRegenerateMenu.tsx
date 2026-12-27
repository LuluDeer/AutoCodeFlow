/**
 * Inline split regenerate popover for assistant turns (inspired by R8 #3).
 *
 * - Primary button: immediate one-click "Retry with current model";
 * - Split chevron popover:
 *   1. Explicit "Retry with current model" row showing active model & effort;
 *   2. Reasoning effort 3-way selector (`low` / `medium` / `high`) with keyboard
 *      ArrowLeft/ArrowRight navigation;
 *   3. Quick model tier overrides (`fast` / `balanced` / `reasoning`);
 *   4. Specific model override list with search (when > 5 models), context window
 *      badges (`tabular-nums`), and health indicators.
 */
import {
  memo,
  useCallback,
  useMemo,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from 'react';
import { Input, Popover, Tooltip } from 'antd';
import type { TooltipPlacement } from 'antd/es/tooltip';
import {
  BulbOutlined,
  ControlOutlined,
  DownOutlined,
  LoadingOutlined,
  RedoOutlined,
  SearchOutlined,
  ThunderboltOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import {
  formatContextWindow,
  type SessionModelAlias,
} from '../../api/sessionModelPref';
import { prefersReducedMotion } from '../../utils/scroll-reduced';

export type TurnReasoningEffort = 'low' | 'medium' | 'high';

export interface TurnRegenerateModelOption {
  /** Model identifier (e.g. `claude-sonnet-4-5`, `gpt-5`). */
  model: string;
  /** Optional provider slug. */
  provider?: string | null;
  /** Human-readable display label (defaults to `model`). */
  label?: string | null;
  /** Provider display label. */
  providerLabel?: string | null;
  /** Optional tier category. */
  tier?: SessionModelAlias | null;
  /** Optional context window token size (formatted via `formatContextWindow`). */
  contextWindow?: number | null;
  /** Health availability (defaults to true). */
  healthy?: boolean;
}

export interface TurnRegenerateTierOption {
  alias: SessionModelAlias;
  label?: string | null;
  description?: string | null;
  targetModel?: string | null;
  configured?: boolean;
  healthy?: boolean;
}

export interface TurnRegeneratePayload {
  mode: 'current' | 'tier' | 'model';
  alias?: SessionModelAlias;
  provider?: string | null;
  model?: string | null;
  reasoningEffort: TurnReasoningEffort;
  stepSeq?: number;
}

export interface TurnRegenerateMenuProps {
  /** Assistant turn step sequence number. */
  stepSeq?: number;
  /** Current model label displayed on the primary retry action. */
  currentModelLabel?: string | null;
  /** Current model alias tier if session uses an alias. */
  currentAlias?: SessionModelAlias | null;
  /** Initial reasoning effort selection (defaults to `medium`). */
  defaultReasoningEffort?: TurnReasoningEffort;
  /** Optional quick tier overrides (defaults to fast / balanced / reasoning). */
  tiers?: readonly TurnRegenerateTierOption[];
  /** Optional specific model overrides. */
  models?: readonly TurnRegenerateModelOption[];
  /** Invoked when user triggers retry or selects a tier/model override. */
  onRegenerate: (payload: TurnRegeneratePayload) => void | Promise<void>;
  /** Disable interactions (e.g. while session is running). */
  disabled?: boolean;
  /** Loading spinner state while regeneration request is in flight. */
  loading?: boolean;
  /** Compact height aligned with StepCard inline action toolbar (default true). */
  compact?: boolean;
  /** Ant Design Popover placement (default `bottomRight`). */
  placement?: TooltipPlacement;
  className?: string;
}

const EFFORT_ORDER: readonly TurnReasoningEffort[] = ['low', 'medium', 'high'];

interface RegenerateCopy {
  primaryTooltip: (model: string | null) => string;
  triggerTooltip: string;
  primaryAria: string;
  triggerAria: string;
  popoverTitle: string;
  retryCurrentTitle: string;
  retryCurrentFallbackModel: string;
  effortHeading: string;
  effortAria: string;
  efforts: Record<TurnReasoningEffort, { label: string; hint: string }>;
  tiersHeading: string;
  modelsHeading: string;
  searchPlaceholder: string;
  noMatchingModels: string;
  unavailableBadge: string;
  tierDefaults: Record<SessionModelAlias, { title: string; description: string }>;
}

const EN_COPY: RegenerateCopy = {
  primaryTooltip: (model) =>
    model ? `Retry with current model (${model})` : 'Retry with current model',
  triggerTooltip: 'Retry options: switch model or reasoning effort',
  primaryAria: 'Retry with current model',
  triggerAria: 'Open regenerate options',
  popoverTitle: 'Regenerate response',
  retryCurrentTitle: 'Retry with current model',
  retryCurrentFallbackModel: 'Session default',
  effortHeading: 'Reasoning effort',
  effortAria: 'Select reasoning effort',
  efforts: {
    low: { label: 'Low', hint: 'Fastest, minimal reasoning' },
    medium: { label: 'Medium', hint: 'Balanced depth and latency' },
    high: { label: 'High', hint: 'Deep step-by-step analysis' },
  },
  tiersHeading: 'Switch tier',
  modelsHeading: 'Specific models',
  searchPlaceholder: 'Filter models...',
  noMatchingModels: 'No matching models',
  unavailableBadge: 'Unavailable',
  tierDefaults: {
    fast: { title: 'Fast', description: 'Low latency, cost-efficient' },
    balanced: { title: 'Balanced', description: 'Everyday coding & analysis' },
    reasoning: { title: 'Deep reasoning', description: 'Complex architecture & debugging' },
  },
};

const ZH_COPY: RegenerateCopy = {
  primaryTooltip: (model) =>
    model ? `使用当前模型重试（${model}）` : '使用当前模型重试',
  triggerTooltip: '更多重试选项：切换模型或推理深度',
  primaryAria: '使用当前模型重试',
  triggerAria: '展开重新生成选项',
  popoverTitle: '重新生成回复',
  retryCurrentTitle: '使用当前模型重试',
  retryCurrentFallbackModel: '会话默认模型',
  effortHeading: '推理深度',
  effortAria: '选择推理深度',
  efforts: {
    low: { label: '低', hint: '快速响应、轻量思考' },
    medium: { label: '中', hint: '速度与深度均衡' },
    high: { label: '高', hint: '复杂问题深度推理' },
  },
  tiersHeading: '切换快捷档位',
  modelsHeading: '指定模型重试',
  searchPlaceholder: '筛选提供商或模型名称...',
  noMatchingModels: '未找到匹配的模型',
  unavailableBadge: '暂不可用',
  tierDefaults: {
    fast: { title: '快速省成本', description: '低延迟、经济高效' },
    balanced: { title: '均衡通用', description: '日常研发与分析默认档' },
    reasoning: { title: '深度推理', description: '复杂架构与根因定位' },
  },
};

const DEFAULT_TIERS: readonly TurnRegenerateTierOption[] = [
  { alias: 'fast', configured: true, healthy: true },
  { alias: 'balanced', configured: true, healthy: true },
  { alias: 'reasoning', configured: true, healthy: true },
];

const EXPLICIT_TRANSITION =
  'background-color var(--acf-dur-fast, 140ms) var(--acf-ease, cubic-bezier(0.22, 1, 0.36, 1)), ' +
  'border-color var(--acf-dur-fast, 140ms) var(--acf-ease, cubic-bezier(0.22, 1, 0.36, 1)), ' +
  'color var(--acf-dur-fast, 140ms) var(--acf-ease, cubic-bezier(0.22, 1, 0.36, 1)), ' +
  'opacity var(--acf-dur-fast, 140ms) var(--acf-ease, cubic-bezier(0.22, 1, 0.36, 1)), ' +
  'transform var(--acf-dur-fast, 140ms) var(--acf-ease, cubic-bezier(0.22, 1, 0.36, 1))';

function tierIcon(alias: SessionModelAlias): ReactNode {
  if (alias === 'fast') return <ThunderboltOutlined aria-hidden="true" />;
  if (alias === 'reasoning') return <BulbOutlined aria-hidden="true" />;
  return <ControlOutlined aria-hidden="true" />;
}

export const TurnRegenerateMenu = memo(function TurnRegenerateMenu({
  stepSeq,
  currentModelLabel = null,
  currentAlias = null,
  defaultReasoningEffort = 'medium',
  tiers = DEFAULT_TIERS,
  models = [],
  onRegenerate,
  disabled = false,
  loading = false,
  compact = true,
  placement = 'bottomRight',
  className,
}: TurnRegenerateMenuProps) {
  const { i18n } = useTranslation();
  const isEn = i18n.language?.toLowerCase().startsWith('en') ?? false;
  const copy = isEn ? EN_COPY : ZH_COPY;
  const reducedMotion = prefersReducedMotion();

  const [open, setOpen] = useState(false);
  const [effort, setEffort] = useState<TurnReasoningEffort>(defaultReasoningEffort);
  const [search, setSearch] = useState('');
  const [hoveredPart, setHoveredPart] = useState<'primary' | 'trigger' | null>(null);

  const isBusy = disabled || loading;
  const transitionStyle = reducedMotion ? 'none' : EXPLICIT_TRANSITION;

  const filteredModels = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return models;
    return models.filter((item) => {
      const haystack = `${item.label ?? ''} ${item.model} ${item.providerLabel ?? ''} ${item.provider ?? ''}`.toLowerCase();
      return haystack.includes(q);
    });
  }, [models, search]);

  const emitRegenerate = useCallback(
    (payload: TurnRegeneratePayload) => {
      if (isBusy) return;
      setOpen(false);
      void onRegenerate(payload);
    },
    [isBusy, onRegenerate],
  );

  const handleRetryCurrent = useCallback(() => {
    emitRegenerate({
      mode: 'current',
      alias: currentAlias ?? undefined,
      model: currentModelLabel ?? null,
      reasoningEffort: effort,
      stepSeq,
    });
  }, [currentAlias, currentModelLabel, effort, emitRegenerate, stepSeq]);

  const handleEffortKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>) => {
      const idx = EFFORT_ORDER.indexOf(effort);
      if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
        event.preventDefault();
        setEffort(EFFORT_ORDER[(idx + 1) % EFFORT_ORDER.length]);
      } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
        event.preventDefault();
        setEffort(EFFORT_ORDER[(idx - 1 + EFFORT_ORDER.length) % EFFORT_ORDER.length]);
      }
    },
    [effort],
  );

  const btnHeight = compact ? 24 : 28;
  const displayCurrentModel = currentModelLabel?.trim() || copy.retryCurrentFallbackModel;

  const baseTriggerBtnStyle = (part: 'primary' | 'trigger'): CSSProperties => ({
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    height: btnHeight,
    padding: part === 'primary' ? (compact ? '0 7px' : '0 10px') : '0 5px',
    border: 'none',
    backgroundColor:
      !isBusy && (hoveredPart === part || (part === 'trigger' && open))
        ? 'var(--cx-surface-3, var(--acf-color-neutral-bg))'
        : 'transparent',
    color: isBusy
      ? 'var(--acf-disabled-ink, var(--cx-ink-3))'
      : hoveredPart === part || (part === 'trigger' && open)
        ? 'var(--cx-ink, var(--acf-color-text))'
        : 'var(--cx-ink-2, var(--acf-color-text-secondary))',
    cursor: isBusy ? 'not-allowed' : 'pointer',
    opacity: isBusy ? 0.55 : 1,
    fontSize: compact ? 11 : 12,
    lineHeight: 1,
    transition: transitionStyle,
  });

  const popoverContent = (
    <div
      data-testid="turn-regenerate-popover"
      style={{
        width: 304,
        display: 'flex',
        flexDirection: 'column',
        gap: 10,
      }}
    >
      {/* Header */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
        }}
      >
        <span
          style={{
            fontSize: 12,
            fontWeight: 600,
            color: 'var(--cx-ink, var(--acf-color-text))',
          }}
        >
          {copy.popoverTitle}
        </span>
        {typeof stepSeq === 'number' ? (
          <span
            style={{
              fontSize: 11,
              fontVariantNumeric: 'tabular-nums',
              color: 'var(--cx-ink-3, var(--acf-color-text-tertiary))',
              backgroundColor: 'var(--cx-surface-2, var(--acf-color-surface-raised))',
              border: '1px solid var(--cx-border, var(--acf-color-border))',
              borderRadius: 'var(--acf-radius-sm, 6px)',
              padding: '1px 6px',
            }}
          >
            #{stepSeq}
          </span>
        ) : null}
      </div>

      {/* Primary retry with current model */}
      <button
        type="button"
        data-testid="turn-regenerate-current-item"
        disabled={isBusy}
        onClick={handleRetryCurrent}
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          width: '100%',
          padding: '8px 10px',
          borderRadius: 'var(--acf-radius-sm, 6px)',
          border: '1px solid var(--cx-accent-line, var(--acf-color-accent-line))',
          backgroundColor: 'var(--cx-accent-soft, var(--acf-color-accent-soft))',
          color: 'var(--cx-ink, var(--acf-color-text))',
          cursor: isBusy ? 'not-allowed' : 'pointer',
          textAlign: 'left',
          transition: transitionStyle,
        }}
      >
        <span style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
          <RedoOutlined
            aria-hidden="true"
            style={{ color: 'var(--cx-accent-ink, var(--acf-color-link))', flexShrink: 0 }}
          />
          <span style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
            <span style={{ fontSize: 12, fontWeight: 600 }}>{copy.retryCurrentTitle}</span>
            <span
              style={{
                fontSize: 11,
                color: 'var(--cx-ink-2, var(--acf-color-text-secondary))',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
            >
              {displayCurrentModel}
            </span>
          </span>
        </span>
        <span
          style={{
            fontSize: 10,
            fontWeight: 600,
            color: 'var(--cx-accent-ink, var(--acf-color-link))',
            backgroundColor: 'var(--cx-surface, var(--acf-color-surface))',
            border: '1px solid var(--cx-accent-line, var(--acf-color-accent-line))',
            borderRadius: 999,
            padding: '2px 7px',
            flexShrink: 0,
          }}
        >
          {copy.efforts[effort].label}
        </span>
      </button>

      {/* Reasoning effort selector */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            fontSize: 11,
            color: 'var(--cx-ink-3, var(--acf-color-text-tertiary))',
          }}
        >
          <span>{copy.effortHeading}</span>
          <span>{copy.efforts[effort].hint}</span>
        </div>
        <div
          role="radiogroup"
          aria-label={copy.effortAria}
          data-testid="turn-regenerate-effort-group"
          onKeyDown={handleEffortKeyDown}
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
            gap: 4,
            padding: 3,
            borderRadius: 'var(--acf-radius-sm, 6px)',
            border: '1px solid var(--cx-border, var(--acf-color-border))',
            backgroundColor: 'var(--cx-surface-2, var(--acf-color-surface-raised))',
          }}
        >
          {EFFORT_ORDER.map((level) => {
            const active = effort === level;
            return (
              <button
                key={level}
                type="button"
                role="radio"
                aria-checked={active}
                data-testid={`turn-regenerate-effort-${level}`}
                disabled={isBusy}
                onClick={() => setEffort(level)}
                style={{
                  height: 26,
                  borderRadius: 'var(--acf-radius-sm, 6px)',
                  border: active
                    ? '1px solid var(--cx-accent-line, var(--acf-color-accent-line))'
                    : '1px solid transparent',
                  backgroundColor: active
                    ? 'var(--cx-surface, var(--acf-color-surface))'
                    : 'transparent',
                  color: active
                    ? 'var(--cx-ink, var(--acf-color-text))'
                    : 'var(--cx-ink-2, var(--acf-color-text-secondary))',
                  fontSize: 11,
                  fontWeight: active ? 600 : 500,
                  cursor: isBusy ? 'not-allowed' : 'pointer',
                  boxShadow: active ? 'var(--acf-shadow-1)' : 'none',
                  transition: transitionStyle,
                }}
              >
                {copy.efforts[level].label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Quick tiers */}
      {tiers.length > 0 ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <div
            style={{
              fontSize: 11,
              fontWeight: 600,
              color: 'var(--cx-ink-3, var(--acf-color-text-tertiary))',
            }}
          >
            {copy.tiersHeading}
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
            {tiers.map((tier) => {
              const unavailable = tier.configured === false || tier.healthy === false;
              const fallback = copy.tierDefaults[tier.alias];
              const title = tier.label?.trim() || fallback.title;
              const desc = tier.targetModel?.trim() || tier.description?.trim() || fallback.description;
              return (
                <button
                  key={tier.alias}
                  type="button"
                  data-testid={`turn-regenerate-tier-${tier.alias}`}
                  disabled={isBusy || unavailable}
                  onClick={() =>
                    emitRegenerate({
                      mode: 'tier',
                      alias: tier.alias,
                      model: tier.targetModel ?? null,
                      reasoningEffort: effort,
                      stepSeq,
                    })
                  }
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                    width: '100%',
                    padding: '6px 8px',
                    borderRadius: 'var(--acf-radius-sm, 6px)',
                    border: '1px solid var(--cx-border, var(--acf-color-border))',
                    backgroundColor: 'var(--cx-surface, var(--acf-color-surface))',
                    color: unavailable
                      ? 'var(--acf-disabled-ink, var(--cx-ink-3))'
                      : 'var(--cx-ink, var(--acf-color-text))',
                    opacity: unavailable ? 0.6 : 1,
                    cursor: isBusy || unavailable ? 'not-allowed' : 'pointer',
                    textAlign: 'left',
                    transition: transitionStyle,
                  }}
                >
                  <span style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
                    <span style={{ color: 'var(--cx-ink-2, var(--acf-color-text-secondary))' }}>
                      {tierIcon(tier.alias)}
                    </span>
                    <span style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
                      <span style={{ fontSize: 12, fontWeight: 500 }}>{title}</span>
                      <span
                        style={{
                          fontSize: 11,
                          color: 'var(--cx-ink-3, var(--acf-color-text-tertiary))',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {desc}
                      </span>
                    </span>
                  </span>
                  {unavailable ? (
                    <span
                      style={{
                        fontSize: 10,
                        color: 'var(--cx-warn, var(--acf-color-warning))',
                        flexShrink: 0,
                      }}
                    >
                      {copy.unavailableBadge}
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>
        </div>
      ) : null}

      {/* Specific models list */}
      {models.length > 0 ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
          <div
            style={{
              fontSize: 11,
              fontWeight: 600,
              color: 'var(--cx-ink-3, var(--acf-color-text-tertiary))',
            }}
          >
            {copy.modelsHeading}
          </div>
          {models.length > 5 ? (
            <Input
              size="small"
              allowClear
              prefix={<SearchOutlined aria-hidden="true" />}
              placeholder={copy.searchPlaceholder}
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              data-testid="turn-regenerate-model-search"
            />
          ) : null}
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 3,
              maxHeight: 176,
              overflowY: 'auto',
            }}
          >
            {filteredModels.length === 0 ? (
              <div
                style={{
                  fontSize: 11,
                  color: 'var(--cx-ink-3, var(--acf-color-text-tertiary))',
                  padding: '8px 4px',
                  textAlign: 'center',
                }}
              >
                {copy.noMatchingModels}
              </div>
            ) : (
              filteredModels.map((item) => {
                const key = `${item.provider ?? 'default'}:${item.model}`;
                const healthy = item.healthy !== false;
                const ctx = formatContextWindow(item.contextWindow);
                return (
                  <button
                    key={key}
                    type="button"
                    data-testid={`turn-regenerate-model-${item.model}`}
                    disabled={isBusy || !healthy}
                    onClick={() =>
                      emitRegenerate({
                        mode: 'model',
                        provider: item.provider ?? null,
                        model: item.model,
                        reasoningEffort: effort,
                        stepSeq,
                      })
                    }
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 8,
                      width: '100%',
                      padding: '6px 8px',
                      borderRadius: 'var(--acf-radius-sm, 6px)',
                      border: '1px solid transparent',
                      backgroundColor: 'var(--cx-surface-2, var(--acf-color-surface-raised))',
                      color: healthy
                        ? 'var(--cx-ink, var(--acf-color-text))'
                        : 'var(--acf-disabled-ink, var(--cx-ink-3))',
                      opacity: healthy ? 1 : 0.58,
                      cursor: isBusy || !healthy ? 'not-allowed' : 'pointer',
                      textAlign: 'left',
                      transition: transitionStyle,
                    }}
                  >
                    <span style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                      <span
                        aria-hidden="true"
                        style={{
                          width: 6,
                          height: 6,
                          borderRadius: '50%',
                          flexShrink: 0,
                          backgroundColor: healthy
                            ? 'var(--cx-success, var(--acf-color-success))'
                            : 'var(--cx-danger, var(--acf-color-danger))',
                        }}
                      />
                      <span style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
                        <span
                          style={{
                            fontSize: 12,
                            fontWeight: 500,
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {item.label?.trim() || item.model}
                        </span>
                        {item.providerLabel || item.provider ? (
                          <span
                            style={{
                              fontSize: 10,
                              color: 'var(--cx-ink-3, var(--acf-color-text-tertiary))',
                            }}
                          >
                            {item.providerLabel || item.provider}
                          </span>
                        ) : null}
                      </span>
                    </span>
                    {ctx ? (
                      <span
                        style={{
                          fontSize: 10,
                          fontVariantNumeric: 'tabular-nums',
                          color: 'var(--cx-ink-3, var(--acf-color-text-tertiary))',
                          flexShrink: 0,
                        }}
                      >
                        {ctx}
                      </span>
                    ) : null}
                  </button>
                );
              })
            )}
          </div>
        </div>
      ) : null}
    </div>
  );

  return (
    <div
      data-testid="turn-regenerate-menu"
      data-step-seq={stepSeq}
      data-selection-quote-ignore="true"
      className={className}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        borderRadius: 'var(--acf-radius-sm, 6px)',
        border: '1px solid var(--cx-border, var(--acf-color-border))',
        backgroundColor: 'var(--cx-surface, var(--acf-color-surface))',
        overflow: 'hidden',
      }}
    >
      <Tooltip title={copy.primaryTooltip(currentModelLabel)} placement="top">
        <button
          type="button"
          data-testid="turn-regenerate-primary"
          aria-label={copy.primaryAria}
          disabled={isBusy}
          onClick={handleRetryCurrent}
          onMouseEnter={() => setHoveredPart('primary')}
          onMouseLeave={() => setHoveredPart((p) => (p === 'primary' ? null : p))}
          style={baseTriggerBtnStyle('primary')}
        >
          {loading ? (
            <LoadingOutlined aria-hidden="true" />
          ) : (
            <RedoOutlined aria-hidden="true" />
          )}
        </button>
      </Tooltip>

      <span
        aria-hidden="true"
        style={{
          width: 1,
          height: compact ? 14 : 16,
          backgroundColor: 'var(--cx-border, var(--acf-color-border))',
          flexShrink: 0,
        }}
      />

      <Popover
        trigger="click"
        placement={placement}
        open={open && !isBusy}
        onOpenChange={(nextOpen) => {
          if (!isBusy) {
            setOpen(nextOpen);
            if (!nextOpen) setSearch('');
          }
        }}
        content={popoverContent}
      >
        <Tooltip title={open ? null : copy.triggerTooltip} placement="top">
          <button
            type="button"
            data-testid="turn-regenerate-trigger"
            aria-label={copy.triggerAria}
            aria-haspopup="dialog"
            aria-expanded={open}
            disabled={isBusy}
            onMouseEnter={() => setHoveredPart('trigger')}
            onMouseLeave={() => setHoveredPart((p) => (p === 'trigger' ? null : p))}
            style={baseTriggerBtnStyle('trigger')}
          >
            <DownOutlined
              aria-hidden="true"
              style={{
                fontSize: 9,
                transform: open ? 'rotate(180deg)' : 'rotate(0deg)',
                transition: transitionStyle,
              }}
            />
          </button>
        </Tooltip>
      </Popover>
    </div>
  );
});

TurnRegenerateMenu.displayName = 'TurnRegenerateMenu';

export default TurnRegenerateMenu;
