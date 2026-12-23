/**
 * SessionPane 的子组件（从 SessionPane.tsx 拆出，函数体上限）：
 * 消息列表（含工具调用折叠/运行指示）、审批卡区、输入区（含 steer）。
 * 纯渲染 + 回调转发，状态与轮询仍归 SessionPane，行为/UI 不变。
 */
import React from 'react';
import { Check, ChevronRight, Send, Wrench, X } from 'lucide-react';
import { formatLocaleDateTime } from '../i18n';
import { Button, Input, Textarea } from '../ui';
import * as api from './api';
import EmployeeAvatar from './Avatar';
import type { PendingApprovalView, SessionDetailView } from './model';
import { tEmployee } from './texts';

/** SessionPane 的动作执行器：busy 闸 + 成功后 refresh + 错误落 state。 */
export type SessionRunAction = (
  key: string,
  action: () => Promise<void>,
) => Promise<boolean>;

function timeText(value: string | null): string {
  if (!value) return '';
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '';
  return formatLocaleDateTime(date, {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export interface SessionMessageListProps {
  detail: SessionDetailView | null;
  status: string | null;
  employeeName?: string;
  employeeAvatar?: string | null;
}

export function SessionMessageList({
  detail,
  status,
  employeeName,
  employeeAvatar,
}: SessionMessageListProps): React.JSX.Element {
  return (
    <div className="mx-auto w-full max-w-3xl space-y-5">
      {detail?.steps.map((step) => {
        const body = step.content ?? step.summary;
        if (!body || step.role === 'system') return null;
        if (step.role === 'user') {
          return (
            <div key={step.id} className="flex justify-end">
              <div className="max-w-[80%] rounded-2xl rounded-br-md bg-accent-soft px-4 py-2.5">
                <p className="whitespace-pre-wrap break-words text-ui-sm leading-relaxed text-fg-primary">
                  {body}
                </p>
              </div>
            </div>
          );
        }
        return (
          <div key={step.id} className="flex gap-2.5">
            {employeeName ? (
              <EmployeeAvatar name={employeeName} avatar={employeeAvatar} size="sm" />
            ) : null}
            <div className="min-w-0 flex-1">
              {employeeName ? (
                <p className="mb-0.5 text-ui-xs font-medium text-fg-secondary">{employeeName}</p>
              ) : null}
            <p className="whitespace-pre-wrap break-words text-ui-sm leading-7 text-fg-primary">
              {body}
            </p>
            {step.createdAt ? (
              <p className="mt-1 text-ui-xs tabular-nums text-fg-subtle">
                {timeText(step.createdAt)}
              </p>
            ) : null}
            </div>
          </div>
        );
      })}

      {detail && detail.toolCalls.length > 0 ? (
        <details className="group">
          <summary className="flex w-fit cursor-pointer select-none items-center gap-1.5 rounded-md px-1 py-0.5 text-ui-xs text-fg-muted hover:text-fg-primary">
            <ChevronRight
              className="size-3 transition-transform group-open:rotate-90"
              aria-hidden="true"
            />
            <Wrench className="size-3" aria-hidden="true" />
            {tEmployee('employee.session.toolCalls', detail.toolCalls.length)}
          </summary>
          <ul className="mt-1.5 space-y-1 border-l border-border-subtle pl-4">
            {detail.toolCalls.map((call) => (
              <li key={call.id} className="flex flex-wrap items-center gap-2 text-ui-xs text-fg-muted">
                <code className="font-mono text-fg-secondary">{call.toolName}</code>
                <span>{call.status}</span>
                {call.durationMs !== null ? (
                  <span className="tabular-nums text-fg-subtle">
                    {(call.durationMs / 1000).toFixed(1)}s
                  </span>
                ) : null}
                {call.errorMessage ? <span className="text-danger">{call.errorMessage}</span> : null}
              </li>
            ))}
          </ul>
        </details>
      ) : null}

      {status === 'running' || status === 'pending' ? (
        <p className="flex items-center gap-2 text-ui-xs text-fg-muted" role="status">
          <span className="size-1.5 animate-pulse rounded-full bg-accent" aria-hidden="true" />
          {employeeName ? tEmployee('employee.session.workingOnIt', employeeName) : tEmployee('employee.session.running')}
        </p>
      ) : null}
    </div>
  );
}

export interface SessionApprovalSectionProps {
  sessionId: string;
  approvals: PendingApprovalView[];
  approvalError: string | null;
  busy: string | null;
  scope: 'once' | 'session';
  onScopeChange: (scope: 'once' | 'session') => void;
  denyReasons: Record<string, string>;
  onDenyReasonsChange: React.Dispatch<React.SetStateAction<Record<string, string>>>;
  phrases: Record<string, string>;
  onPhrasesChange: React.Dispatch<React.SetStateAction<Record<string, string>>>;
  run: SessionRunAction;
}

export function SessionApprovalSection({
  sessionId,
  approvals,
  approvalError,
  busy,
  scope,
  onScopeChange,
  denyReasons,
  onDenyReasonsChange,
  phrases,
  onPhrasesChange,
  run,
}: SessionApprovalSectionProps): React.JSX.Element {
  const setScope = onScopeChange;
  const setDenyReasons = onDenyReasonsChange;
  const setPhrases = onPhrasesChange;
  return (
    <section aria-label={tEmployee('employee.approval.title')} className="mx-auto w-full max-w-3xl space-y-2">
      {approvals.length > 0 ? (
        <h4 className="text-ui-xs font-semibold text-fg-secondary">
          {tEmployee('employee.approval.title')}
        </h4>
      ) : null}
      {approvalError ? (
        <p role="alert" className="text-ui-xs text-danger">
          {approvalError}
        </p>
      ) : approvals.length === 0 ? null : (
        approvals.map((item) => (
          <div
            key={item.approvalKey}
            className="space-y-2 rounded-card border border-warning/30 bg-warning-soft/30 px-3 py-2.5"
          >
            <div className="flex flex-wrap items-center gap-2 text-ui-xs">
              <code className="font-mono font-medium text-fg-primary">{item.toolName}</code>
              {item.createdAt ? (
                <span className="tabular-nums text-fg-subtle">{timeText(item.createdAt)}</span>
              ) : null}
            </div>
            <p className="text-ui-xs leading-relaxed text-fg-secondary">{tEmployee('employee.approval.impact')}</p>
            {item.reason ? <p className="text-ui-xs text-fg-secondary">{item.reason}</p> : null}
            {item.preview ? (
              <p className="break-words text-ui-xs text-fg-muted">
                {tEmployee('employee.approval.preview')}：{item.preview}
              </p>
            ) : null}
            <div className="flex flex-wrap items-center gap-2">
              <label className="flex items-center gap-1 text-ui-xs text-fg-secondary">
                <input
                  type="radio"
                  name={`scope-${item.approvalKey}`}
                  checked={scope === 'once'}
                  onChange={() => setScope('once')}
                />
                {tEmployee('employee.approval.scopeOnce')}
              </label>
              <label className="flex items-center gap-1 text-ui-xs text-fg-secondary">
                <input
                  type="radio"
                  name={`scope-${item.approvalKey}`}
                  checked={scope === 'session'}
                  onChange={() => setScope('session')}
                />
                {tEmployee('employee.approval.scopeSession')}
              </label>
              <Button
                type="button"
                variant="primary"
                size="xs"
                disabled={busy !== null}
                onClick={() =>
                  void run(`grant-${item.approvalKey}`, () =>
                    api.decideApproval({
                      sessionId,
                      key: item.approvalKey,
                      decision: 'grant',
                      scope,
                    }),
                  )
                }
              >
                <Check className="size-3" aria-hidden="true" />
                {tEmployee('employee.approval.grant')}
              </Button>
              <Input
                value={denyReasons[item.approvalKey] ?? ''}
                onChange={(e) =>
                  setDenyReasons((prev) => ({ ...prev, [item.approvalKey]: e.target.value }))
                }
                placeholder={tEmployee('employee.approval.denyReasonPlaceholder')}
                className="h-7 w-40 text-ui-xs"
              />
              <Button
                type="button"
                variant="danger-subtle"
                size="xs"
                disabled={busy !== null}
                onClick={() =>
                  void run(`deny-${item.approvalKey}`, () =>
                    api.decideApproval({
                      sessionId,
                      key: item.approvalKey,
                      decision: 'deny',
                      reason: denyReasons[item.approvalKey]?.trim() || undefined,
                    }),
                  )
                }
              >
                <X className="size-3" aria-hidden="true" />
                {tEmployee('employee.approval.deny')}
              </Button>
            </div>
            <details>
              <summary className="w-fit cursor-pointer select-none text-ui-xs text-fg-muted hover:text-fg-primary">
                {tEmployee('employee.approval.phraseToggle')}
              </summary>
              <div className="mt-2 flex flex-wrap items-center gap-2">
              <Input
                value={phrases[item.approvalKey] ?? ''}
                onChange={(e) =>
                  setPhrases((prev) => ({ ...prev, [item.approvalKey]: e.target.value }))
                }
                placeholder={tEmployee('employee.approval.phrasePlaceholder')}
                className="h-7 w-40 text-ui-xs"
              />
              <Button
                type="button"
                variant="secondary"
                size="xs"
                disabled={busy !== null || !(phrases[item.approvalKey] ?? '').trim()}
                onClick={() =>
                  void run(`phrase-${item.approvalKey}`, () =>
                    api.decideApprovalByPhrase(
                      sessionId,
                      item.approvalKey,
                      (phrases[item.approvalKey] ?? '').trim(),
                    ),
                  )
                }
              >
                {tEmployee('employee.approval.phraseSubmit')}
              </Button>
              </div>
            </details>
          </div>
        ))
      )}
    </section>
  );
}

export interface SessionComposerProps {
  sessionId: string;
  employeeName?: string;
  terminal: boolean;
  busy: string | null;
  draft: string;
  onDraftChange: (value: string) => void;
  steerDraft: string;
  onSteerDraftChange: (value: string) => void;
  run: SessionRunAction;
}

export function SessionComposer({
  sessionId,
  employeeName,
  terminal,
  busy,
  draft,
  onDraftChange,
  steerDraft,
  onSteerDraftChange,
  run,
}: SessionComposerProps): React.JSX.Element {
  const setDraft = onDraftChange;
  const setSteerDraft = onSteerDraftChange;
  return (
    <div className="shrink-0 space-y-2 border-t border-border-subtle px-4 py-3"><div className="mx-auto w-full max-w-3xl space-y-2">
      <div className="flex items-end gap-2">
        <Textarea
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              if (draft.trim() && busy === null) {
                void run('send', () => api.sendMessage(sessionId, draft.trim())).then((ok) => {
                  if (ok) setDraft('');
                });
              }
            }
          }}
          placeholder={employeeName ? tEmployee('employee.composer.for', employeeName) : tEmployee('employee.composer.placeholder')}
          rows={2}
          maxLength={4000}
          className="min-h-0 flex-1 text-ui-sm"
        />
        <Button
          type="button"
          variant="primary"
          size="sm"
          disabled={busy !== null || !draft.trim()}
          onClick={() =>
            void run('send', () => api.sendMessage(sessionId, draft.trim())).then((ok) => {
              if (ok) setDraft('');
            })
          }
        >
          <Send className="size-3.5" aria-hidden="true" />
          {tEmployee('employee.composer.send')}
        </Button>
      </div>
      <div className="flex items-center justify-between text-ui-xs text-fg-subtle">
        <span>{tEmployee('employee.composer.hint')}</span>
        <span className="tabular-nums">{draft.length}/4000</span>
      </div>
      {!terminal ? (
        <div className="flex items-center gap-2">
          <Input
            value={steerDraft}
            onChange={(e) => setSteerDraft(e.target.value)}
            placeholder={tEmployee('employee.composer.steerPlaceholder')}
            maxLength={4000}
            className="h-7 flex-1 text-ui-xs"
          />
          <Button
            type="button"
            variant="secondary"
            size="xs"
            disabled={busy !== null || !steerDraft.trim()}
            onClick={() =>
              void run('steer', () => api.steerSession(sessionId, steerDraft.trim())).then(
                (ok) => {
                  if (ok) setSteerDraft('');
                },
              )
            }
          >
            {tEmployee('employee.composer.steer')}
          </Button>
        </div>
      ) : null}
    </div></div>
  );
}
