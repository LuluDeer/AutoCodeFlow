/**
 * R31 提问卡（归一化后的 AskIntervention 的呈现 + 提交/拒绝/超时态）。
 *
 * 纯展示 + 本地草稿状态；唯一出口是上层注入的 `onResolve(payload)` —— 本仓桌面
 * 本地桥当前没有 ask 的 resolve IPC，缺省（不传 onResolve）时只读呈现并显示去工作台
 * 裁决的提示，绝不伪造提交成功。
 *
 * 接线点：ConversationPane.tsx 的 `if (meta.displayKind === 'ask')` 分支（现渲
 * ConversationAskCard 的位置）换成：
 *   const intervention = normalizeAskIntervention(step, meta);
 *   <AskUserCard key={key} intervention={intervention} onResolve={...}
 *     busy={Boolean(actingKey)} error={...} deepLinkPath={decisionDeepLink(intervention.decisionId)}
 *     onOpenDecision={openDecisionDeepLink} />
 */
import React from 'react';
import { AlertTriangle, ExternalLink, ShieldAlert } from 'lucide-react';
import { Badge, Button, Textarea, cn } from '../../ui';
import {
  buildAskResolvePayload,
  createInterventionState,
  effectiveInterventionStatus,
  interventionReducer,
  type AskIntervention,
  type InterventionResolvePayload,
  type InterventionStatus,
} from '../conversation/intervention';
import {
  interventionStatusText,
  interventionT,
  interventionTerminalHint,
} from '../conversation/intervention-texts';

export interface AskUserCardProps {
  /** normalizeAskIntervention(step, meta) 的结果（kind 必须为 'ask'）。 */
  intervention: AskIntervention;
  /**
   * 唯一 resolve 出口（上传统一载荷）。本仓当前没有 ask resolve IPC：缺省 = 只读呈现，
   * 输入/选项/提交/拒绝全部 disabled，并显示「请前往工作台裁决」提示。
   */
  onResolve?: (payload: InterventionResolvePayload) => void | Promise<void>;
  /** 外部在途态（如上层已有提交在途）；与组件内部在途锁取或，均禁用全部控件。 */
  busy?: boolean;
  /** 外部错误（提交失败 / 超时等），显示在卡内 role="alert"。 */
  error?: string | null;
  /** 既有「去工作台裁决」深链路径（decisionDeepLink(decisionId)）。 */
  deepLinkPath?: string;
  onOpenDecision?: (decisionId: string, href: string) => void;
  /** 本地时钟（毫秒），用于和 slaAt 比较派生 timed_out；测试可注入。 */
  now?: number;
}

const STATUS_TONE: Record<InterventionStatus, 'warning' | 'success' | 'danger' | 'neutral'> = {
  pending: 'warning',
  answered: 'success',
  declined: 'danger',
  timed_out: 'warning',
  withdrawn: 'neutral',
  unavailable: 'neutral',
};

function errorMessageOf(err: unknown): string {
  if (err instanceof Error && err.message.trim() !== '') return err.message.trim();
  if (typeof err === 'string' && err.trim() !== '') return err.trim();
  return interventionT('intervention.ask.failedUnknown');
}

export function AskUserCard({
  intervention,
  onResolve,
  busy = false,
  error = null,
  deepLinkPath,
  onOpenDecision,
  now,
}: AskUserCardProps): React.JSX.Element {
  const [state, dispatch] = React.useReducer(interventionReducer, intervention, createInterventionState);
  const [answer, setAnswer] = React.useState('');
  const [optionKey, setOptionKey] = React.useState<string | null>(null);
  const [localError, setLocalError] = React.useState<string | null>(null);
  const lockRef = React.useRef(false);

  React.useEffect(() => {
    dispatch({ type: 'sync', intervention: { id: intervention.id, status: intervention.status } });
  }, [intervention.id, intervention.status]);

  const status = effectiveInterventionStatus(intervention, state, now);
  const stateMatches = state.id === intervention.id;
  const inFlight = stateMatches && status === 'pending' ? state.inFlight : null;
  const externalBusy = Boolean(busy);
  const hasChannel = typeof onResolve === 'function';
  const answerable = status === 'pending';
  const controlsDisabled = !answerable || externalBusy || inFlight !== null || !hasChannel;
  const ariaBusy = externalBusy || inFlight !== null;

  const stateError = stateMatches ? state.error : null;
  const externalError = typeof error === 'string' ? error.trim() : '';
  const displayError = localError || stateError || externalError;
  const terminalHint = answerable ? '' : interventionTerminalHint(status);
  const noChannelHint = answerable && !hasChannel ? interventionT('intervention.ask.noChannel') : '';

  const submitDecision = (decision: 'answer' | 'decline'): void => {
    if (lockRef.current) return;
    if (controlsDisabled || !onResolve) return;
    const payload = buildAskResolvePayload(intervention, {
      decision,
      answer,
      optionKey: optionKey ?? undefined,
    });
    if (!payload) {
      setLocalError(interventionT('intervention.ask.answerRequired'));
      return;
    }
    lockRef.current = true;
    setLocalError(null);
    dispatch({ type: 'begin', decision });
    let result: void | Promise<void>;
    try {
      result = onResolve(payload);
    } catch (err) {
      lockRef.current = false;
      dispatch({ type: 'failed', error: errorMessageOf(err) });
      return;
    }
    Promise.resolve(result).then(
      () => {
        lockRef.current = false;
        dispatch({ type: 'settled' });
      },
      (err: unknown) => {
        lockRef.current = false;
        dispatch({ type: 'failed', error: errorMessageOf(err) });
      },
    );
  };

  const question = intervention.question || interventionT('intervention.ask.questionFallback');
  const decisionId = intervention.decisionId;
  const href = deepLinkPath || '';
  const options = Array.isArray(intervention.options) ? intervention.options : [];

  return (
    <div
      className="wb-msg is-assistant flex items-start gap-2.5"
      data-testid="wb-ask-intervention"
      data-kind="ask"
      data-status={status}
      data-decision-id={decisionId || undefined}
      aria-busy={ariaBusy || undefined}
    >
      <span
        className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-md border border-border-subtle bg-subtle text-warning"
        aria-hidden="true"
      >
        <ShieldAlert className="size-3" />
      </span>
      <div className="min-w-0 flex-1 space-y-1.5">
        <div className="flex flex-wrap items-center gap-2 text-ui-xs">
          <strong className="font-medium text-fg-primary">{interventionT('intervention.ask.title')}</strong>
          <Badge tone={STATUS_TONE[status]} size="sm" data-testid="wb-ask-status">
            {interventionStatusText(status)}
          </Badge>
          {ariaBusy ? (
            <span className="text-ui-xs text-fg-muted" data-testid="wb-ask-busy">
              {interventionT('intervention.ask.busy')}
            </span>
          ) : null}
        </div>
        <div className="space-y-2.5 rounded-xl border border-border-subtle bg-card/70 px-4 py-3 text-ui-sm">
          <p className="text-ui-base font-medium leading-relaxed text-fg-primary" data-testid="wb-ask-question">
            {question}
          </p>
          {options.length > 0 ? (
            <ul
              className="space-y-1.5"
              data-testid="wb-ask-options"
              aria-label={interventionT('intervention.ask.optionsLabel')}
            >
              {options.map((option, index) => {
                const selected = optionKey === option.key;
                return (
                  <li key={`${option.key}-${index}`}>
                    <button
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      aria-label={`${option.key}. ${option.label}`}
                      disabled={controlsDisabled}
                      data-testid={`wb-ask-option-${option.key}`}
                      onClick={() => {
                        setLocalError(null);
                        setOptionKey((prev) => (prev === option.key ? null : option.key));
                      }}
                      className={cn(
                        'flex w-full cursor-pointer items-start gap-2 rounded-lg border px-2.5 py-1.5 text-left text-ui-sm transition-colors',
                        'disabled:cursor-not-allowed disabled:opacity-55',
                        selected
                          ? 'border-accent bg-accent-soft text-fg-primary'
                          : 'border-border-subtle bg-subtle/40 text-fg-primary hover:bg-subtle',
                      )}
                    >
                      <span className="font-mono font-semibold text-accent">{option.key}.</span>
                      <span className="text-fg-primary">{option.label}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          ) : null}
          <Textarea
            data-testid="wb-ask-answer"
            aria-label={interventionT('intervention.ask.answerLabel')}
            placeholder={interventionT('intervention.ask.answerPlaceholder')}
            value={answer}
            rows={2}
            disabled={controlsDisabled}
            onChange={(event: React.ChangeEvent<HTMLTextAreaElement>) => {
              setLocalError(null);
              setAnswer(event.target.value);
            }}
          />
          {displayError ? (
            <p role="alert" data-testid="wb-ask-error" className="flex items-start gap-1.5 text-ui-xs text-danger">
              <AlertTriangle className="mt-0.5 size-3 shrink-0" aria-hidden="true" />
              <span>{displayError}</span>
            </p>
          ) : null}
          {terminalHint ? (
            <p data-testid="wb-ask-terminal" className="text-ui-xs text-fg-muted">
              {terminalHint}
            </p>
          ) : null}
          {noChannelHint ? (
            <p data-testid="wb-ask-hint" className="text-ui-xs text-fg-muted">
              {noChannelHint}
            </p>
          ) : null}
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border-subtle/70 pt-2">
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                data-testid="wb-ask-decline"
                disabled={controlsDisabled}
                loading={inFlight === 'decline'}
                onClick={() => submitDecision('decline')}
              >
                {interventionT('intervention.ask.decline')}
              </Button>
              <Button
                type="button"
                variant="primary"
                size="sm"
                data-testid="wb-ask-submit"
                disabled={controlsDisabled}
                loading={inFlight === 'answer'}
                onClick={() => submitDecision('answer')}
              >
                {inFlight === 'answer'
                  ? interventionT('intervention.ask.submitting')
                  : interventionT('intervention.ask.submit')}
              </Button>
            </div>
            {decisionId && href ? (
              <Button
                type="button"
                variant="secondary"
                size="xs"
                data-testid="wb-ask-open-decision"
                data-url={href}
                title={href}
                onClick={() => onOpenDecision?.(decisionId, href)}
              >
                <ExternalLink className="size-3" />
                {interventionT('intervention.ask.openDecision')}
              </Button>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
}

export default AskUserCard;
