/**
 * Wave 57 FE-7 — TurnFollowUpChips (from `R8` + `R10`).
 *
 * Zero-LLM deterministic post-turn contextual action strip:
 * - Pure `deriveTurnFollowUpChips({ hasFailedTool, hasArtifactOrCode,
 *   contextUtilizationPct, hasApprovalBlocked })` computes prioritized action
 *   chips (`"Diagnose failed tool"`, `"Crystallize as SOP"`,
 *   `"Open Live Canvas"`, `"Preview Compaction"`, `"Review pending approval"`).
 * - Renders inside a single-row horizontally scrollable container with
 *   ArrowLeft/ArrowRight keyboard navigation and `onAction(chip)` callback.
 */
import {
  memo,
  useCallback,
  useMemo,
  useRef,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from 'react';
import {
  BugOutlined,
  CodeOutlined,
  CompressOutlined,
  PartitionOutlined,
  SafetyCertificateOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import './workbench-streaming-wave57.css';

export type TurnFollowUpChipId =
  | 'review_blocked_approval'
  | 'diagnose_failed_tool'
  | 'open_live_canvas'
  | 'crystallize_sop'
  | 'preview_compaction';

export type TurnFollowUpChipActionKind = 'prompt' | 'panel' | 'modal';

export type TurnFollowUpChipTone = 'danger' | 'warning' | 'info' | 'accent' | 'neutral';

export interface BilingualText {
  readonly zh: string;
  readonly en: string;
}

export interface TurnFollowUpChip {
  readonly id: TurnFollowUpChipId;
  readonly actionKind: TurnFollowUpChipActionKind;
  readonly tone: TurnFollowUpChipTone;
  readonly priority: number;
  readonly label: BilingualText;
  readonly description: BilingualText;
  /** Optional zero-LLM follow-up prompt payload for prompt-driven actions. */
  readonly prompt?: BilingualText;
  /** Optional short tabular badge (e.g. context utilization percentage). */
  readonly badge?: string;
}

export interface DeriveTurnFollowUpChipsInput {
  /** At least one tool call failed / timed out / was denied in this turn. */
  readonly hasFailedTool?: boolean;
  /** The turn produced an artifact, diff, structured table, or code block. */
  readonly hasArtifactOrCode?: boolean;
  /** Context window utilization percentage (`0..100`). */
  readonly contextUtilizationPct?: number | null;
  /** Execution is paused or blocked on a pending human approval card. */
  readonly hasApprovalBlocked?: boolean;
  /** Optional flag indicating a repeatable multi-step run suitable for SOP crystallization. */
  readonly hasCompletedWorkflow?: boolean;
  /** Context utilization threshold (%) that surfaces `"Preview Compaction"` (default 75). */
  readonly compactionThresholdPct?: number;
  /** Maximum number of chips returned (default 5). */
  readonly maxChips?: number;
}

export interface TurnFollowUpChipsProps extends DeriveTurnFollowUpChipsInput {
  /** Invoked when the operator activates a follow-up chip. */
  onAction: (chip: TurnFollowUpChip) => void;
  /** Optional pre-derived or custom chips overriding `deriveTurnFollowUpChips`. */
  chips?: readonly TurnFollowUpChip[];
  /** Disable interactions (e.g. while a new turn is streaming). */
  disabled?: boolean;
  /** Optional explicit locale override (`'zh' | 'en'`). */
  locale?: 'zh' | 'en';
  className?: string;
  style?: CSSProperties;
}

export const DEFAULT_COMPACTION_THRESHOLD_PCT = 75;
export const DEFAULT_MAX_FOLLOWUP_CHIPS = 5;

/**
 * Pure zero-LLM derivation of contextual post-turn follow-up chips.
 * Returns an empty array when no contextual action is warranted so trivial
 * turns stay uncluttered.
 */
// eslint-disable-next-line react-refresh/only-export-components
export function deriveTurnFollowUpChips(
  input: DeriveTurnFollowUpChipsInput,
): TurnFollowUpChip[] {
  const {
    hasFailedTool = false,
    hasArtifactOrCode = false,
    contextUtilizationPct = null,
    hasApprovalBlocked = false,
    hasCompletedWorkflow = false,
    compactionThresholdPct = DEFAULT_COMPACTION_THRESHOLD_PCT,
    maxChips = DEFAULT_MAX_FOLLOWUP_CHIPS,
  } = input;

  if (maxChips <= 0) return [];

  const chips: TurnFollowUpChip[] = [];

  if (hasApprovalBlocked) {
    chips.push({
      id: 'review_blocked_approval',
      actionKind: 'panel',
      tone: 'warning',
      priority: 10,
      label: {
        zh: '处理待审批项',
        en: 'Review pending approval',
      },
      description: {
        zh: '定位至阻塞执行的审批单并评估风险与操作范围',
        en: 'Jump to the blocked approval card to review risk scope and decide',
      },
      prompt: {
        zh: '请总结当前待审批操作的影响范围、潜在风险以及更安全的替代方案。',
        en: 'Summarize the pending approval action, its risk scope, and safer alternatives.',
      },
    });
  }

  if (hasFailedTool) {
    chips.push({
      id: 'diagnose_failed_tool',
      actionKind: 'prompt',
      tone: 'danger',
      priority: 20,
      label: {
        zh: '诊断失败工具',
        en: 'Diagnose failed tool',
      },
      description: {
        zh: '分析上方失败的工具调用输出并给出安全恢复方案',
        en: 'Inspect the failed tool error above and propose a safe recovery step',
      },
      prompt: {
        zh: '请诊断本轮失败的工具调用，定位根因并给出安全的下一步恢复建议。',
        en: 'Diagnose the failed tool call in this turn, explain the root cause, and propose a safe recovery step.',
      },
    });
  }

  if (hasArtifactOrCode) {
    chips.push({
      id: 'open_live_canvas',
      actionKind: 'panel',
      tone: 'info',
      priority: 30,
      label: {
        zh: '打开实时画布',
        en: 'Open Live Canvas',
      },
      description: {
        zh: '在实时画布中并排审阅生成的代码或产物',
        en: 'Inspect generated code or artifact side-by-side in Live Canvas',
      },
    });
  }

  if (hasArtifactOrCode || hasCompletedWorkflow) {
    chips.push({
      id: 'crystallize_sop',
      actionKind: 'modal',
      tone: 'accent',
      priority: 40,
      label: {
        zh: '沉淀为 SOP',
        en: 'Crystallize as SOP',
      },
      description: {
        zh: '将本轮已验证的步骤与脚本固化为可复用 SOP 资产',
        en: 'Turn these verified steps into a reusable SOP workflow asset',
      },
      prompt: {
        zh: '请将本轮已验证的操作流程沉淀为结构化 SOP 草案，包含前置条件、执行步骤与回滚方案。',
        en: 'Crystallize the verified steps from this turn into a structured SOP draft with preconditions, steps, and rollback.',
      },
    });
  }

  if (
    typeof contextUtilizationPct === 'number' &&
    Number.isFinite(contextUtilizationPct) &&
    contextUtilizationPct >= compactionThresholdPct
  ) {
    const pct = Math.min(100, Math.max(0, Math.round(contextUtilizationPct)));
    chips.push({
      id: 'preview_compaction',
      actionKind: 'modal',
      tone: pct >= 90 ? 'danger' : 'warning',
      priority: 50,
      label: {
        zh: '预览上下文压缩',
        en: 'Preview Compaction',
      },
      description: {
        zh: '查看上下文压缩将折叠的轮次与保留的关键约束',
        en: 'Preview which turns will be folded and which constraints are preserved',
      },
      badge: `${pct}%`,
    });
  }

  chips.sort((a, b) => a.priority - b.priority);
  return chips.slice(0, maxChips);
}

function renderChipIcon(id: TurnFollowUpChipId): ReactNode {
  switch (id) {
    case 'review_blocked_approval':
      return <SafetyCertificateOutlined aria-hidden="true" />;
    case 'diagnose_failed_tool':
      return <BugOutlined aria-hidden="true" />;
    case 'open_live_canvas':
      return <CodeOutlined aria-hidden="true" />;
    case 'crystallize_sop':
      return <PartitionOutlined aria-hidden="true" />;
    case 'preview_compaction':
      return <CompressOutlined aria-hidden="true" />;
  }
}

export const TurnFollowUpChips = memo(function TurnFollowUpChips({
  hasFailedTool,
  hasArtifactOrCode,
  contextUtilizationPct,
  hasApprovalBlocked,
  hasCompletedWorkflow,
  compactionThresholdPct,
  maxChips,
  chips: customChips,
  onAction,
  disabled = false,
  locale,
  className,
  style,
}: TurnFollowUpChipsProps) {
  const { i18n } = useTranslation();
  const resolvedLocale: 'zh' | 'en' =
    locale ?? (i18n.language?.toLowerCase().startsWith('zh') ? 'zh' : 'en');

  const buttonRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const resolvedChips = useMemo(
    () =>
      customChips ??
      deriveTurnFollowUpChips({
        hasFailedTool,
        hasArtifactOrCode,
        contextUtilizationPct,
        hasApprovalBlocked,
        hasCompletedWorkflow,
        compactionThresholdPct,
        maxChips,
      }),
    [
      customChips,
      hasFailedTool,
      hasArtifactOrCode,
      contextUtilizationPct,
      hasApprovalBlocked,
      hasCompletedWorkflow,
      compactionThresholdPct,
      maxChips,
    ],
  );

  const handleKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLButtonElement>, index: number) => {
      const total = resolvedChips.length;
      if (total <= 1) return;

      let targetIndex: number | null = null;
      if (event.key === 'ArrowRight') {
        targetIndex = (index + 1) % total;
      } else if (event.key === 'ArrowLeft') {
        targetIndex = (index - 1 + total) % total;
      } else if (event.key === 'Home') {
        targetIndex = 0;
      } else if (event.key === 'End') {
        targetIndex = total - 1;
      }

      if (targetIndex !== null) {
        event.preventDefault();
        buttonRefs.current[targetIndex]?.focus();
      }
    },
    [resolvedChips.length],
  );

  if (resolvedChips.length === 0) return null;

  const groupLabel =
    resolvedLocale === 'zh' ? '推荐后续操作' : 'Suggested follow-up actions';

  return (
    <div
      role="group"
      aria-label={groupLabel}
      className={['acf-w57-followups', className ?? ''].filter(Boolean).join(' ')}
      style={style}
      data-testid="turn-followup-chips"
    >
      {resolvedChips.map((chip, idx) => {
        const labelText = chip.label[resolvedLocale];
        const descText = chip.description[resolvedLocale];
        return (
          <button
            key={chip.id}
            ref={(el) => {
              buttonRefs.current[idx] = el;
            }}
            type="button"
            disabled={disabled}
            title={descText}
            data-testid={`turn-followup-chip-${chip.id}`}
            data-tone={chip.tone}
            data-action-kind={chip.actionKind}
            className={`acf-w57-followup-chip acf-w57-followup-chip--${chip.tone}`}
            onClick={() => onAction(chip)}
            onKeyDown={(e) => handleKeyDown(e, idx)}
          >
            <span className="acf-w57-followup-chip-icon">{renderChipIcon(chip.id)}</span>
            <span>{labelText}</span>
            {chip.badge ? (
              <span
                className="acf-w57-followup-chip-badge"
                data-testid={`turn-followup-chip-badge-${chip.id}`}
              >
                {chip.badge}
              </span>
            ) : null}
          </button>
        );
      })}
    </div>
  );
});

export default TurnFollowUpChips;
