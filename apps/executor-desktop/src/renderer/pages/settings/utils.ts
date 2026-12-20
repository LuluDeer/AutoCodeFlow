import { ipcErrorMessage } from '../../ipc-error';
import {
  applyThemeAttribute,
  parseThemeMode,
  readStoredModeOrFallback,
  resolveTheme,
  writeStoredMode,
  type ThemeMode,
} from '../../theme/theme-mode';
import { DOMAIN_RE, AGENT_VALUE_LABEL_KEYS } from './model';
import type { Translate } from './types';

export function safeThemeStorage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function initialThemeMode(): ThemeMode {
  return readStoredModeOrFallback(safeThemeStorage(), parseThemeMode(window.electronAPI?.bootTheme));
}

export function applyThemeMode(mode: ThemeMode): void {
  writeStoredMode(mode, safeThemeStorage());
  const resolved = resolveTheme(mode, window.matchMedia('(prefers-color-scheme: dark)').matches);
  applyThemeAttribute(document.documentElement, resolved);
  window.electronAPI?.applyTheme?.(resolved);
  window.electronAPI?.saveTheme?.(mode);
}

export function formatDiffValue(t: Translate, key: string, value: unknown): string {
  if (key === 'executorToken') return value ? t('cfg.footer.valueMasked') : t('cfg.footer.valueEmpty');
  let text: string;
  if (Array.isArray(value)) text = value.length > 0 ? value.join('、') : t('cfg.footer.valueEmpty');
  else if (value === '' || value === undefined || value === null) text = t('cfg.footer.valueEmpty');
  else text = String(value);
  return text.length > 60 ? `${text.slice(0, 60)}…` : text;
}

export function parseListText(value: string): string[] {
  return value.split(/[\n,]/).map((entry) => entry.trim()).filter(Boolean);
}

export function agentValueLabel(t: Translate, value: unknown, fallback = ''): string {
  const raw = String(value ?? '') || fallback;
  const key = AGENT_VALUE_LABEL_KEYS[raw];
  return key ? t(key) : raw;
}

export function validateDomainList(raw: string): string | null {
  const invalid = parseListText(raw).some((entry) => entry.length > 253 || !DOMAIN_RE.test(entry));
  return invalid ? 'cfgx.validation.domain' : null;
}

export function safeErrorMessage(err: unknown): string {
  return ipcErrorMessage(err);
}
