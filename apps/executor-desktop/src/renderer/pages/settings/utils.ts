import { ipcErrorMessage } from '../../ipc-error';
import {
  commitThemeMode,
  readBootTheme,
  readStoredModeOrFallback,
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
  let bootTheme: ThemeMode = 'system';
  try {
    bootTheme = readBootTheme(window.electronAPI);
  } catch {
    bootTheme = 'system';
  }
  return readStoredModeOrFallback(safeThemeStorage(), bootTheme);
}

export function applyThemeMode(mode: ThemeMode): void {
  commitThemeMode(mode, {
    storage: safeThemeStorage(),
    prefersDark: window.matchMedia('(prefers-color-scheme: dark)').matches,
    root: document.documentElement,
    applyResolvedTheme: (resolved) => window.electronAPI?.applyTheme?.(resolved),
    saveThemeMode: (next) => window.electronAPI?.saveTheme?.(next),
  });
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
