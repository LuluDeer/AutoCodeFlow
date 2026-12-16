/** AcfConsole 登录区：凭据输入、提交门禁、原位错误与登录中状态。 */
import React from 'react';
import { ErrorBar, t } from './shared';

/** CN-01：只记住用户名的白名单键；密码永不落盘，任何键都不存密码。 */
export const REMEMBERED_USERNAME_KEY = 'acfConsole.rememberedUsername';
const MAX_REMEMBERED_USERNAME_LENGTH = 128;
const CONTROL_CHAR = /[\u0000-\u001f\u007f]/;

/** 非字符串 / 超长 / 含控制字符的值一律拒绝，绝不带入输入框。 */
export function sanitizeRememberedUsername(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const value = raw.trim();
  if (!value || value.length > MAX_REMEMBERED_USERNAME_LENGTH) return '';
  if (CONTROL_CHAR.test(value)) return '';
  return value;
}

function localStore(): Storage | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

export function readRememberedUsername(store?: Storage | null): string {
  try {
    return sanitizeRememberedUsername((store ?? localStore())?.getItem(REMEMBERED_USERNAME_KEY));
  } catch {
    return '';
  }
}

export function writeRememberedUsername(value: string, remember: boolean, store?: Storage | null): void {
  try {
    const target = store ?? localStore();
    if (!target) return;
    const safe = remember ? sanitizeRememberedUsername(value) : '';
    if (safe) target.setItem(REMEMBERED_USERNAME_KEY, safe);
    else target.removeItem(REMEMBERED_USERNAME_KEY);
  } catch {
    // 隐私模式 / 配额失败：静默降级为「不记住」，不影响登录本身。
  }
}

const rememberLabel = t('acfConsole.login.rememberUsername');

export interface LoginPanelProps {
  username: string;
  password: string;
  rememberUsername: boolean;
  submitting: boolean;
  sessionLoading: boolean;
  error: string | null;
  onUsernameChange: (value: string) => void;
  onPasswordChange: (value: string) => void;
  onRememberChange: (checked: boolean) => void;
  onSubmit: () => void;
  onRetry: () => void;
}

export default function LoginPanel({
  username,
  password,
  rememberUsername,
  submitting,
  sessionLoading,
  error,
  onUsernameChange,
  onPasswordChange,
  onRememberChange,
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
      <label className="acfc-field acfc-remember">
        <input
          type="checkbox"
          className="acfc-remember-checkbox"
          data-testid="acfc-remember-username"
          checked={rememberUsername}
          onChange={(e) => onRememberChange(e.target.checked)}
          disabled={submitting}
        />
        <span>{rememberLabel}</span>
      </label>
      <ErrorBar message={error} onRetry={error ? onRetry : undefined} />
      <button
        type="submit"
        className="acfc-btn acfc-btn-primary"
        // 会话读取（bootstrap/重试）进行中不允许并发提交登录，避免与在途 getSession 竞争。
        disabled={submitting || sessionLoading || !username.trim() || !password}
      >
        {submitting ? t('acfConsole.action.loggingIn') : t('acfConsole.action.login')}
      </button>
      <p className="acfc-hint">{t('acfConsole.login.hint')}</p>
    </form>
  );
}
