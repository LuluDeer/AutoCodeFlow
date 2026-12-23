/** AcfConsole 员工会话入口：employeeId + prompt + 可选 title；失败终态错误条，无重试。 */
import React, { useRef, useState } from 'react';
import { ArrowUp, Bot, CheckCircle2, Clock } from 'lucide-react';
import * as api from '../api';
import { Button, Card, Field, Input, StatusDot, Textarea, cn } from '../../ui';
import { ErrorBar, shortId, t } from './shared';

interface RecentDispatch {
  sessionId: string;
  employeeId: string;
  title: string;
  prompt: string;
}

/**
 * 从后端回执里只投影会话 ID（不把整包业务字段渲染出来）。
 * 兼容 {sessionId} / {id} / 裸字符串 / 一层 {data}，其它形状返回空串。
 */
export function employeeSessionIdOf(data: unknown): string {
  if (typeof data === 'string') return data.trim().slice(0, 128);
  if (data && typeof data === 'object') {
    const record = data as Record<string, unknown>;
    for (const key of ['sessionId', 'id']) {
      const value = record[key];
      if (typeof value === 'string' && value.trim()) return value.trim().slice(0, 128);
    }
    if (record.data !== undefined) return employeeSessionIdOf(record.data);
  }
  return '';
}

export default function EmployeeSessionPanel(): React.JSX.Element {
  const [employeeId, setEmployeeId] = useState('');
  const [prompt, setPrompt] = useState('');
  const [title, setTitle] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [recentDispatches, setRecentDispatches] = useState<RecentDispatch[]>([]);
  const submitRef = useRef(false);

  async function submit(): Promise<void> {
    if (submitRef.current) return;
    const id = employeeId.trim();
    const text = prompt.trim();
    const cleanTitle = title.trim();
    if (!id || !text) {
      setError(t('acfConsole.error.requiredField'));
      return;
    }
    submitRef.current = true;
    setSubmitting(true);
    setError(null);
    setSessionId(null);
    try {
      const result = await api.startEmployeeSession({
        employeeId: id,
        prompt: text,
        title: cleanTitle,
      });
      const resolvedId = employeeSessionIdOf(result);
      setSessionId(resolvedId);
      setRecentDispatches((prev) => [
        { sessionId: resolvedId, employeeId: id, title: cleanTitle, prompt: text },
        ...prev.filter((item) => item.sessionId !== resolvedId || item.employeeId !== id),
      ].slice(0, 5));
    } catch (err: unknown) {
      setError(api.employeeSessionErrorMessage(err));
    } finally {
      submitRef.current = false;
      setSubmitting(false);
    }
  }

  return (
    <Card
      className="overflow-hidden rounded-card border border-border-subtle bg-card/70 shadow-none"
      data-testid="employee-session-panel"
      aria-busy={submitting}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border-subtle bg-sidebar/40 px-4 py-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <span
            className="flex size-7 shrink-0 items-center justify-center rounded-lg border border-border-subtle bg-panel text-fg-secondary"
            aria-hidden="true"
          >
            <Bot className="size-3.5" />
          </span>
          <div className="min-w-0">
            <h3 className="text-ui-sm font-semibold text-fg-primary tracking-tight">
              {t('acfConsole.employeeSession.title')}
            </h3>
            <p className="mt-0.5 text-ui-xs text-fg-muted leading-snug">
              {t('acfConsole.employeeSession.desc')}
            </p>
          </div>
        </div>
        <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-border-subtle bg-panel px-2.5 py-0.5 text-ui-xs text-fg-secondary">
          <StatusDot tone={submitting ? 'info' : 'success'} pulse={submitting} />
          <span>
            {submitting
              ? t('acfConsole.employeeSession.action.submitting')
              : t('acfConsole.status.online')}
          </span>
        </span>
      </div>

      <form
        className="p-4 space-y-3.5"
        data-testid="employee-session-form"
        onSubmit={(e) => { e.preventDefault(); void submit(); }}
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={t('acfConsole.employeeSession.employeeId')} required>
            <Input
              inputSize="sm"
              className="h-8 rounded-lg font-mono text-ui-xs"
              data-testid="employee-session-employee-id"
              value={employeeId}
              placeholder={t('acfConsole.employeeSession.employeeIdPlaceholder')}
              onChange={(e) => setEmployeeId(e.target.value)}
              disabled={submitting}
            />
          </Field>

          <Field label={t('acfConsole.employeeSession.sessionTitle')}>
            <Input
              inputSize="sm"
              className="h-8 rounded-lg text-ui-xs"
              data-testid="employee-session-title"
              value={title}
              placeholder={t('acfConsole.employeeSession.sessionTitlePlaceholder')}
              onChange={(e) => setTitle(e.target.value)}
              disabled={submitting}
            />
          </Field>
        </div>

        {/* 与本地工作台 Composer 对齐的派活输入区 */}
        <div className="rounded-2xl border border-border-default bg-panel p-3 shadow-xs transition-shadow focus-within:border-accent/60 focus-within:ring-2 focus-within:ring-focus-ring">
          <div className="mb-1.5 flex items-center justify-between gap-2 px-1">
            <span className="text-ui-xs font-medium text-fg-secondary">
              {t('acfConsole.employeeSession.prompt')}
              <span className="ml-0.5 text-danger" aria-hidden="true">*</span>
            </span>
          </div>
          <Textarea
            data-testid="employee-session-prompt"
            className="min-h-[76px] w-full resize-none border-0 bg-transparent px-1 py-0.5 text-ui-sm leading-relaxed text-fg-primary shadow-none focus-visible:ring-0 focus:outline-none"
            value={prompt}
            placeholder={t('acfConsole.employeeSession.promptPlaceholder')}
            onChange={(e) => setPrompt(e.target.value)}
            disabled={submitting}
            rows={3}
          />
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-border-subtle pt-2.5">
            <p className="text-ui-xs text-fg-muted">{t('acfConsole.employeeSession.hint')}</p>
            <Button
              type="submit"
              variant="primary"
              size="sm"
              className="h-7 rounded-lg px-3 text-ui-xs"
              data-testid="employee-session-submit"
              disabled={submitting}
              loading={submitting}
            >
              {!submitting && <ArrowUp className="size-3.5" />}
              <span>
                {submitting
                  ? t('acfConsole.employeeSession.action.submitting')
                  : t('acfConsole.employeeSession.action.start')}
              </span>
            </Button>
          </div>
        </div>

        {/* 故意不传 onRetry：403/429/bridgeMissing 都是终态，错误条上不挂重试按钮。 */}
        <ErrorBar message={error} />

        {sessionId !== null ? (
          <div
            role="status"
            data-testid="employee-session-success"
            className="flex flex-wrap items-center gap-2 rounded-card border border-success/25 bg-success-soft/40 px-3.5 py-2.5 text-ui-xs text-fg-primary"
          >
            <CheckCircle2 className="size-3.5 shrink-0 text-success" aria-hidden="true" />
            <span>{t('acfConsole.employeeSession.success')}</span>
            {sessionId ? (
              <code
                data-testid="employee-session-id"
                className="rounded-md border border-border-subtle bg-panel px-1.5 py-0.5 font-mono text-ui-xs tabular-nums text-fg-primary"
              >
                {sessionId}
              </code>
            ) : null}
          </div>
        ) : null}

        {recentDispatches.length > 0 ? (
          <div className="rounded-card border border-border-subtle bg-sidebar/40 p-1.5 space-y-1">
            {recentDispatches.map((item) => {
              const selected = item.employeeId === employeeId.trim();
              return (
                <button
                  key={`${item.employeeId}-${item.sessionId || item.prompt}`}
                  type="button"
                  onClick={() => setEmployeeId(item.employeeId)}
                  className={cn(
                    'flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left transition-colors hover:bg-menu-hover',
                    selected && 'bg-card-selected',
                  )}
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <StatusDot tone="success" />
                    <span className="shrink-0 font-mono text-ui-xs font-medium text-fg-primary">
                      {item.employeeId}
                    </span>
                    <span className="truncate text-ui-xs text-fg-muted">
                      {item.title || item.prompt}
                    </span>
                  </span>
                  {item.sessionId ? (
                    <span className="inline-flex shrink-0 items-center gap-1 font-mono text-ui-xs tabular-nums text-fg-subtle">
                      <Clock className="size-3" aria-hidden="true" />
                      {shortId(item.sessionId)}
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>
        ) : null}
      </form>
    </Card>
  );
}
