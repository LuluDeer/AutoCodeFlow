/** AcfConsole 登录区：凭据输入、提交门禁、原位错误与登录中状态。 */
import React from 'react';
import { Eye, EyeOff, Lock, LogIn } from 'lucide-react';
import { getRendererLocale } from '../../i18n';
import { Button, Card, Field, Input } from '../../ui';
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
const USERNAME_INPUT_ID = 'acfc-login-username';
const PASSWORD_INPUT_ID = 'acfc-login-password';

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
  const [showPassword, setShowPassword] = React.useState(false);
  const usernameRef = React.useRef<HTMLInputElement | null>(null);
  const passwordRef = React.useRef<HTMLInputElement | null>(null);
  const initialFocusedRef = React.useRef(false);

  React.useEffect(() => {
    if (initialFocusedRef.current || sessionLoading) return;
    initialFocusedRef.current = true;
    if (username.trim()) {
      passwordRef.current?.focus();
    } else {
      usernameRef.current?.focus();
    }
  }, [sessionLoading, username]);

  const isEn = getRendererLocale() === 'en';
  const passwordToggleLabel = showPassword
    ? (isEn ? 'Hide password' : '隐藏密码')
    : (isEn ? 'Show password' : '显示密码');

  return (
    <Card elevated className="p-6 shadow-sm">
      <form
        onSubmit={(e) => { e.preventDefault(); onSubmit(); }}
        aria-busy={sessionLoading || submitting}
        className="space-y-4"
      >
        <div className="flex items-center gap-2.5 pb-1">
          <span className="flex size-8 items-center justify-center rounded-lg border border-border-subtle bg-subtle/70 text-fg-secondary" aria-hidden="true">
            <Lock className="size-4" />
          </span>
          <h2 className="text-sm font-semibold tracking-tight text-fg-primary">{t('acfConsole.login.title')}</h2>
        </div>

        <Field label={t('acfConsole.login.username')} htmlFor={USERNAME_INPUT_ID}>
          <Input
            id={USERNAME_INPUT_ID}
            ref={usernameRef}
            autoComplete="username"
            value={username}
            placeholder={t('acfConsole.login.usernamePlaceholder')}
            onChange={(e) => onUsernameChange(e.target.value)}
            disabled={submitting}
          />
        </Field>

        <Field label={t('acfConsole.login.password')} htmlFor={PASSWORD_INPUT_ID}>
          <div className="relative">
            <Input
              id={PASSWORD_INPUT_ID}
              ref={passwordRef}
              type={showPassword ? 'text' : 'password'}
              autoComplete="current-password"
              value={password}
              placeholder={t('acfConsole.login.passwordPlaceholder')}
              onChange={(e) => onPasswordChange(e.target.value)}
              disabled={submitting}
              className="pr-8"
            />
            <button
              type="button"
              data-testid="acfc-password-toggle"
              aria-label={passwordToggleLabel}
              aria-pressed={showPassword}
              title={passwordToggleLabel}
              disabled={submitting}
              onClick={() => setShowPassword((prev) => !prev)}
              className="absolute right-1.5 top-1/2 -translate-y-1/2 inline-flex size-6 items-center justify-center rounded-sm text-fg-muted hover:bg-subtle hover:text-fg-primary transition-colors cursor-pointer disabled:pointer-events-none disabled:opacity-40"
            >
              {showPassword
                ? <EyeOff className="size-3.5" aria-hidden="true" />
                : <Eye className="size-3.5" aria-hidden="true" />}
            </button>
          </div>
        </Field>

        <label className="inline-flex items-center gap-2 text-xs text-fg-secondary cursor-pointer select-none">
          <input
            type="checkbox"
            data-testid="acfc-remember-username"
            checked={rememberUsername}
            onChange={(e) => onRememberChange(e.target.checked)}
            disabled={submitting}
            className="size-3.5 rounded border-border-default accent-accent cursor-pointer"
          />
          <span>{rememberLabel}</span>
        </label>

        <ErrorBar message={error} onRetry={error ? onRetry : undefined} />

        <Button
          type="submit"
          variant="primary"
          size="md"
          className="w-full"
          loading={submitting}
          disabled={submitting || sessionLoading || !username.trim() || !password}
        >
          {!submitting && <LogIn className="size-3.5" />}
          <span>{submitting ? t('acfConsole.action.loggingIn') : t('acfConsole.action.login')}</span>
        </Button>

        <p className="text-xs leading-relaxed text-fg-muted">{t('acfConsole.login.hint')}</p>
      </form>
    </Card>
  );
}
