/**
 * R16 派生子会话内联入口：只负责「输入目标 → 调 api.createSubsession → 回真实会话」。
 * 不伪造进度/数量；bridge 缺失或在途只给出禁用原因与真实错误。
 */
import React, { useEffect, useRef, useState } from 'react';
import * as api from '../api';
import type { LocalSession, LocalStep } from '../types';
import { subagentOriginStepLabel, validateSubagentGoal } from '../conversation/subagents';
import { subagentsT } from '../conversation/subagents-texts';

export interface SubagentLauncherProps {
  /** 父会话 id；主进程按它解析可信 workspaceRoot / model / 权限。 */
  parentId: string;
  onCreated: (session: LocalSession) => void;
  busy?: boolean;
  bridgeReady?: boolean;
  /** 父会话步骤；只在有真实 user stepId 时显示来源步骤下拉，缺省保持旧行为。 */
  steps?: readonly LocalStep[];
}

export default function SubagentLauncher({
  parentId,
  onCreated,
  busy = false,
  bridgeReady = true,
  steps,
}: SubagentLauncherProps): React.JSX.Element {
  const originSteps = (Array.isArray(steps) ? steps : [])
    .filter((step): step is LocalStep & { stepId: string } => Boolean(
      step && step.kind === 'user' && typeof step.stepId === 'string' && step.stepId.trim(),
    ))
    .slice(-20);
  const defaultOriginStepId = originSteps[originSteps.length - 1]?.stepId ?? '';
  const [open, setOpen] = useState(false);
  const [goal, setGoal] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [originStepId, setOriginStepId] = useState(defaultOriginStepId);
  const launchRef = useRef<HTMLButtonElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const selectedOriginStepId = originSteps.some((step) => step.stepId === originStepId)
    ? originStepId
    : defaultOriginStepId;

  const inFlight = busy || submitting;
  const canSubmit = open && !inFlight && bridgeReady && Boolean(typeof parentId === 'string' && parentId.trim());

  function returnFocus(): void {
    const target = launchRef.current;
    if (target && typeof target.focus === 'function') target.focus();
  }

  function close(): void {
    setOpen(false);
    setError(null);
    returnFocus();
  }

  useEffect(() => {
    if (open && inputRef.current && typeof inputRef.current.focus === 'function') inputRef.current.focus();
  }, [open]);

  function handleKeyDown(event: React.KeyboardEvent<HTMLElement>): void {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    close();
  }

  async function submit(): Promise<void> {
    if (!canSubmit) return;
    const checked = validateSubagentGoal(goal);
    if (!checked.ok) {
      setError(subagentsT(checked.issue === 'tooLong' ? 'subagent.error.tooLong' : 'subagent.error.empty'));
      return;
    }
    setError(null);
    setSubmitting(true);
    try {
      const session = await api.createSubsession({
        parentId: parentId.trim(),
        goal: checked.goal,
        ...(selectedOriginStepId ? { originStepId: selectedOriginStepId } : {}),
      });
      setGoal('');
      setOpen(false);
      onCreated(session);
      returnFocus();
    } catch (err) {
      setError(err instanceof Error && err.message
        ? err.message
        : subagentsT('subagent.error.failed'));
    } finally {
      setSubmitting(false);
    }
  }

  const guardError = inFlight
    ? subagentsT('subagent.error.busy')
    : !bridgeReady
      ? subagentsT('subagent.error.noBridge')
      : null;

  if (!open) {
    return (
      <div className="shrink-0 border-b border-border-subtle bg-subtle/25 px-5 py-1.5">
        <button
          ref={launchRef}
          type="button"
          className="rounded-control px-1 text-ui-xs text-fg-secondary outline-none hover:text-fg-primary focus-visible:ring-1 focus-visible:ring-focus-ring"
          data-testid="wb-subagent-launch"
          aria-label={subagentsT('subagent.launchAria')}
          onClick={() => { setError(null); setOpen(true); }}
        >
          {subagentsT('subagent.launch')}
        </button>
      </div>
    );
  }

  return (
    <section
      className="shrink-0 border-b border-border-subtle bg-subtle/25 px-5 py-2"
      data-testid="wb-subagent-form"
      role="group"
      aria-label={subagentsT('subagent.title')}
      onKeyDown={handleKeyDown}
    >
      <label className="block text-ui-xs font-medium text-fg-secondary" htmlFor="wb-subagent-goal">
        {subagentsT('subagent.goalLabel')}
      </label>
      <textarea
        ref={inputRef}
        id="wb-subagent-goal"
        data-testid="wb-subagent-goal"
        className="mt-1 w-full resize-y rounded-control border border-border-default bg-surface px-2 py-1 text-ui-xs text-fg-primary outline-none focus:ring-1 focus:ring-focus-ring"
        rows={2}
        value={goal}
        placeholder={subagentsT('subagent.goalPlaceholder')}
        onChange={(event) => {
          setGoal(event.target.value);
          if (error) setError(null);
        }}
      />
      {originSteps.length > 0 ? (
        <select
          id="wb-subagent-origin-step"
          data-testid="wb-subagent-origin-step"
          className="mt-1 w-full rounded-control border border-border-default bg-surface px-2 py-1 text-ui-xs text-fg-primary outline-none focus:ring-1 focus:ring-focus-ring"
          aria-label={subagentsT('subagent.originStep.label')}
          value={selectedOriginStepId}
          onChange={(event) => {
            setOriginStepId(event.target.value);
            if (error) setError(null);
          }}
        >
          {originSteps.map((step) => (
            <option key={step.stepId} value={step.stepId}>
              {subagentOriginStepLabel(step.stepId, [step], subagentsT)}
            </option>
          ))}
        </select>
      ) : null}
      <p className="mt-1 text-ui-xs text-fg-muted">{subagentsT('subagent.hint')}</p>
      {error || guardError ? (
        <p
          className="mt-1 text-ui-xs text-danger"
          data-testid="wb-subagent-error"
          role="alert"
        >
          {error || guardError}
        </p>
      ) : null}
      <div className="mt-2 flex items-center gap-2">
        <button
          type="button"
          className="rounded-control bg-accent px-2 py-1 text-ui-xs text-accent-fg disabled:opacity-45"
          data-testid="wb-subagent-submit"
          disabled={!canSubmit}
          onClick={() => { void submit(); }}
        >
          {subagentsT('subagent.submit')}
        </button>
        <button
          type="button"
          className="rounded-control px-2 py-1 text-ui-xs text-fg-secondary hover:text-fg-primary"
          data-testid="wb-subagent-cancel"
          onClick={close}
        >
          {subagentsT('subagent.cancel')}
        </button>
      </div>
    </section>
  );
}
