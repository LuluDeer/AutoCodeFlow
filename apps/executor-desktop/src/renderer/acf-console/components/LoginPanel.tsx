/** AcfConsole 登录区：凭据输入、提交门禁、原位错误与登录中状态。 */
import React from 'react';
import { ErrorBar, t } from './shared';

export interface LoginPanelProps {
  username: string;
  password: string;
  submitting: boolean;
  sessionLoading: boolean;
  error: string | null;
  onUsernameChange: (value: string) => void;
  onPasswordChange: (value: string) => void;
  onSubmit: () => void;
  onRetry: () => void;
}

export default function LoginPanel({
  username,
  password,
  submitting,
  sessionLoading,
  error,
  onUsernameChange,
  onPasswordChange,
  onSubmit,
  onRetry,
}: LoginPanelProps): React.JSX.Element {
  return (
    <form
      className="acfc-login"
      onSubmit={(e) => { e.preventDefault(); onSubmit(); }}
      aria-busy={sessionLoading || submitting}
    >
      <h3>{t('acfConsole.login.title')}</h3>
      <label className="acfc-field">
        <span>{t('acfConsole.login.username')}</span>
        <input
          className="acfc-input"
          autoComplete="username"
          value={username}
          placeholder={t('acfConsole.login.usernamePlaceholder')}
          onChange={(e) => onUsernameChange(e.target.value)}
          disabled={submitting}
        />
      </label>
      <label className="acfc-field">
        <span>{t('acfConsole.login.password')}</span>
        <input
          className="acfc-input"
          type="password"
          autoComplete="current-password"
          value={password}
          placeholder={t('acfConsole.login.passwordPlaceholder')}
          onChange={(e) => onPasswordChange(e.target.value)}
          disabled={submitting}
        />
      </label>
      <ErrorBar message={error} onRetry={error ? onRetry : undefined} />
      <button
        type="submit"
        className="acfc-btn acfc-btn-primary"
        disabled={submitting || !username.trim() || !password}
      >
        {submitting ? t('acfConsole.action.loggingIn') : t('acfConsole.action.login')}
      </button>
      <p className="acfc-hint">{t('acfConsole.login.hint')}</p>
    </form>
  );
}
