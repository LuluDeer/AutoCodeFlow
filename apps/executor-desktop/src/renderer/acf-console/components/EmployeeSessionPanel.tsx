/** AcfConsole 员工会话入口：employeeId + prompt + 可选 title；失败终态错误条，无重试。 */
import React, { useRef, useState } from 'react';
import * as api from '../api';
import { ErrorBar, t } from './shared';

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
  /** null = 尚未成功发起；字符串（可为空）= 成功回执里的会话 ID。 */
  const [sessionId, setSessionId] = useState<string | null>(null);
  const submitRef = useRef(false);

  async function submit(): Promise<void> {
    // 连点/重复提交只放一行：403/429/bridgeMissing 是终态，自动重试一律禁止。
    if (submitRef.current) return;
    const id = employeeId.trim();
    const text = prompt.trim();
    if (!id || !text) {
      setError(t('acfConsole.error.requiredField'));
      return;
    }
    submitRef.current = true;
    setSubmitting(true);
    setError(null);
    setSessionId(null);
    try {
      // 恰好三字段：nodeId / token / 设备指纹全由主进程注入，渲染层不可见、不可传。
      const result = await api.startEmployeeSession({
        employeeId: id,
        prompt: text,
        title: title.trim(),
      });
      setSessionId(employeeSessionIdOf(result));
    } catch (err: unknown) {
      // 403/429 收敛文案、bridgeMissing 原位错误条；不重试、不去掉 nodeId 重发。
      setError(api.employeeSessionErrorMessage(err));
    } finally {
      submitRef.current = false;
      setSubmitting(false);
    }
  }

  return (
    <section className="acfc-card" data-testid="employee-session-panel" aria-busy={submitting}>
      <div className="acfc-card-head">
        <div>
          <h3>{t('acfConsole.employeeSession.title')}</h3>
          <p className="acfc-card-desc">{t('acfConsole.employeeSession.desc')}</p>
        </div>
      </div>
      <form
        className="acfc-employee-session"
        data-testid="employee-session-form"
        onSubmit={(e) => { e.preventDefault(); void submit(); }}
      >
        <label className="acfc-field">
          <span>{t('acfConsole.employeeSession.employeeId')}</span>
          <input
            className="acfc-input"
            data-testid="employee-session-employee-id"
            value={employeeId}
            placeholder={t('acfConsole.employeeSession.employeeIdPlaceholder')}
            onChange={(e) => setEmployeeId(e.target.value)}
            disabled={submitting}
          />
        </label>
        <label className="acfc-field">
          <span>{t('acfConsole.employeeSession.prompt')}</span>
          <textarea
            className="acfc-input"
            data-testid="employee-session-prompt"
            value={prompt}
            placeholder={t('acfConsole.employeeSession.promptPlaceholder')}
            onChange={(e) => setPrompt(e.target.value)}
            disabled={submitting}
            rows={3}
          />
        </label>
        <label className="acfc-field">
          <span>{t('acfConsole.employeeSession.sessionTitle')}</span>
          <input
            className="acfc-input"
            data-testid="employee-session-title"
            value={title}
            placeholder={t('acfConsole.employeeSession.sessionTitlePlaceholder')}
            onChange={(e) => setTitle(e.target.value)}
            disabled={submitting}
          />
        </label>
        {/* 故意不传 onRetry：403/429/bridgeMissing 都是终态，错误条上不挂重试按钮。 */}
        <ErrorBar message={error} />
        {sessionId !== null ? (
          <p className="acfc-notice" role="status" data-testid="employee-session-success">
            {t('acfConsole.employeeSession.success')}
            {sessionId ? <code data-testid="employee-session-id">{sessionId}</code> : null}
          </p>
        ) : null}
        <button
          type="submit"
          className="acfc-btn acfc-btn-primary"
          data-testid="employee-session-submit"
          disabled={submitting}
        >
          {submitting
            ? t('acfConsole.employeeSession.action.submitting')
            : t('acfConsole.employeeSession.action.start')}
        </button>
        <p className="acfc-hint">{t('acfConsole.employeeSession.hint')}</p>
      </form>
    </section>
  );
}
