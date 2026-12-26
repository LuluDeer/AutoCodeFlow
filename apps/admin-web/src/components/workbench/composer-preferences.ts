/**
 * Workbench Composer user preferences (`acf.workbench.prefs.v1`), submit-key
 * guard, workbench reading typography CSS variable bridge, and bilingual copy.
 */
import { useCallback, useEffect, useState } from 'react';
import { isImeComposingEvent, type MaybeImeEvent } from './composer-triggers';
import type { SecretFindingKind } from './composer-smart-paste.util';

export const WORKBENCH_PREFS_STORAGE_KEY = 'acf.workbench.prefs.v1';
const WORKBENCH_PREFS_SYNC_EVENT = 'acf:workbench-prefs-changed';
const ERGO_STYLE_ELEMENT_ID = 'acf-wb-composer-ergo-styles';

export type ComposerSubmitKey = 'enter' | 'mod+enter';
export type WorkbenchProseFontSize = 13 | 14 | 15 | 16 | 18;
export type WorkbenchReadingWidth = 'comfortable' | 'wide';

export const WORKBENCH_PROSE_FONT_SIZES: readonly WorkbenchProseFontSize[] = [
  13, 14, 15, 16, 18,
];

export interface WorkbenchComposerPreferences {
  submitKey: ComposerSubmitKey;
  proseFontSize: WorkbenchProseFontSize;
  readingWidth: WorkbenchReadingWidth;
}

export const DEFAULT_WORKBENCH_COMPOSER_PREFS: WorkbenchComposerPreferences = {
  submitKey: 'enter',
  proseFontSize: 14,
  readingWidth: 'comfortable',
};

const VALID_FONT_SIZES = new Set<number>(WORKBENCH_PROSE_FONT_SIZES);

export function sanitizeWorkbenchPreferences(
  raw: unknown,
): WorkbenchComposerPreferences {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_WORKBENCH_COMPOSER_PREFS };
  }
  const obj = raw as Record<string, unknown>;
  const submitKey: ComposerSubmitKey =
    obj.submitKey === 'mod+enter' ? 'mod+enter' : 'enter';
  const proseFontSize: WorkbenchProseFontSize =
    typeof obj.proseFontSize === 'number' &&
    VALID_FONT_SIZES.has(obj.proseFontSize)
      ? (obj.proseFontSize as WorkbenchProseFontSize)
      : DEFAULT_WORKBENCH_COMPOSER_PREFS.proseFontSize;
  const readingWidth: WorkbenchReadingWidth =
    obj.readingWidth === 'wide' ? 'wide' : 'comfortable';
  return { submitKey, proseFontSize, readingWidth };
}

export function readWorkbenchPreferences(): WorkbenchComposerPreferences {
  if (typeof window === 'undefined') {
    return { ...DEFAULT_WORKBENCH_COMPOSER_PREFS };
  }
  try {
    const raw = window.localStorage.getItem(WORKBENCH_PREFS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_WORKBENCH_COMPOSER_PREFS };
    return sanitizeWorkbenchPreferences(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_WORKBENCH_COMPOSER_PREFS };
  }
}

export function writeWorkbenchPreferences(
  prefs: WorkbenchComposerPreferences,
): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(
      WORKBENCH_PREFS_STORAGE_KEY,
      JSON.stringify(prefs),
    );
  } catch {
    // Ignore private-mode / quota errors; in-memory state still updates.
  }
  try {
    window.dispatchEvent(
      new CustomEvent<WorkbenchComposerPreferences>(
        WORKBENCH_PREFS_SYNC_EVENT,
        { detail: prefs },
      ),
    );
  } catch {
    // Ignore environments without CustomEvent support.
  }
}

export function applyWorkbenchTypographyVars(
  prefs: WorkbenchComposerPreferences,
): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  const colWidth = prefs.readingWidth === 'wide' ? '1120px' : '800px';
  root.style.setProperty('--wb-prose-font-size', `${prefs.proseFontSize}px`);
  root.style.setProperty('--wb-reading-width', colWidth);
  root.dataset.wbReadingWidth = prefs.readingWidth;
  root.dataset.wbProseSize = String(prefs.proseFontSize);
}

const COMPOSER_ERGO_CSS = `
html[data-wb-reading-width='wide'] .cxwb {
  --wb-col-max: var(--wb-reading-width, 1120px);
}
html[data-wb-reading-width='comfortable'] .cxwb {
  --wb-col-max: var(--wb-reading-width, 800px);
}
html[data-wb-prose-size] .cxwb-msg--assistant .cxwb-msg-body,
html[data-wb-prose-size] .cxwb-msg--user .cxwb-msg-body {
  font-size: var(--wb-prose-font-size, 14px);
}

.cxwb-composer {
  position: relative;
}
.cxwb-composer[data-dragging='true'] {
  border: 1.5px dashed var(--wb-focus, var(--acf-color-primary)) !important;
  background-color: color-mix(
    in srgb,
    var(--wb-focus, var(--acf-color-primary)) 6%,
    var(--surface-card, var(--cx-surface, var(--acf-color-surface)))
  ) !important;
  box-shadow: 0 0 0 3px
    color-mix(
      in srgb,
      var(--wb-focus, var(--acf-color-primary)) 16%,
      transparent
    ) !important;
  transition-property: border-color, box-shadow, background-color !important;
  transition-duration: 140ms !important;
  transition-timing-function: ease-out !important;
}
.cxwb-drop-overlay {
  position: absolute;
  inset: 6px;
  z-index: 4;
  display: flex;
  align-items: center;
  justify-content: center;
  pointer-events: none;
  border-radius: 10px;
  background-color: color-mix(
    in srgb,
    var(--surface-card, var(--cx-surface, var(--acf-color-surface))) 84%,
    transparent
  );
  backdrop-filter: blur(2px);
}
.cxwb-drop-overlay__pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 6px 14px;
  border: 1px dashed var(--wb-focus, var(--acf-color-primary));
  border-radius: 999px;
  background-color: var(--surface-card, var(--cx-surface, var(--acf-color-surface)));
  color: var(--cx-accent-ink, var(--acf-color-primary));
  font-size: 12.5px;
  font-weight: 600;
}

.cxwb-ergo-banners {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px 10px 2px;
}
.cxwb-ergo-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
  padding: 5px 10px;
  border-radius: 8px;
  font-size: 12px;
  line-height: 1.4;
}
.cxwb-ergo-banner--draft {
  border: 1px solid
    color-mix(
      in srgb,
      var(--cx-accent, var(--acf-color-primary)) 32%,
      var(--cx-border, var(--acf-color-border))
    );
  background-color: color-mix(
    in srgb,
    var(--cx-accent-soft, var(--acf-color-accent-soft)) 64%,
    var(--cx-surface, var(--acf-color-surface))
  );
  color: var(--cx-ink, var(--acf-color-text));
}
.cxwb-ergo-banner--secret {
  border: 1px solid
    color-mix(
      in srgb,
      var(--acf-color-warning) 44%,
      var(--cx-border, var(--acf-color-border))
    );
  background-color: color-mix(
    in srgb,
    var(--acf-color-warning) 10%,
    var(--cx-surface, var(--acf-color-surface))
  );
  color: var(--cx-ink, var(--acf-color-text));
}
.cxwb-ergo-banner__main {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  flex: 1 1 auto;
}
.cxwb-ergo-banner__icon {
  flex: 0 0 auto;
  font-size: 13px;
}
.cxwb-ergo-banner--draft .cxwb-ergo-banner__icon {
  color: var(--cx-accent-ink, var(--acf-color-primary));
}
.cxwb-ergo-banner--secret .cxwb-ergo-banner__icon {
  color: var(--acf-color-warning);
}
.cxwb-ergo-banner__preview {
  color: var(--cx-ink-2, var(--acf-color-text-secondary));
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 260px;
}
.cxwb-ergo-banner__actions {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex: 0 0 auto;
}
.cxwb-ergo-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 22px;
  padding: 0 8px;
  border-radius: 6px;
  border: 1px solid transparent;
  font-size: 11.5px;
  font-weight: 500;
  line-height: 1;
  cursor: pointer;
  background-color: transparent;
  color: var(--cx-ink-2, var(--acf-color-text-secondary));
  transition-property: background-color, border-color, color !important;
  transition-duration: 140ms !important;
  transition-timing-function: ease-out !important;
}
.cxwb-ergo-btn:hover {
  background-color: color-mix(
    in srgb,
    var(--cx-ink, var(--acf-color-text)) 7%,
    transparent
  );
  color: var(--cx-ink, var(--acf-color-text));
}
.cxwb-ergo-btn--primary {
  border-color: color-mix(
    in srgb,
    var(--cx-accent, var(--acf-color-primary)) 36%,
    transparent
  );
  background-color: color-mix(
    in srgb,
    var(--cx-accent, var(--acf-color-primary)) 12%,
    var(--cx-surface, var(--acf-color-surface))
  );
  color: var(--cx-accent-ink, var(--acf-color-primary));
  font-weight: 600;
}
.cxwb-ergo-btn--primary:hover {
  background-color: color-mix(
    in srgb,
    var(--cx-accent, var(--acf-color-primary)) 20%,
    var(--cx-surface, var(--acf-color-surface))
  );
}
.cxwb-ergo-btn--warn {
  border-color: color-mix(in srgb, var(--acf-color-warning) 50%, transparent);
  background-color: color-mix(
    in srgb,
    var(--acf-color-warning) 18%,
    var(--cx-surface, var(--acf-color-surface))
  );
  color: var(--acf-color-warning);
  font-weight: 600;
}
.cxwb-ergo-btn--warn:hover {
  background-color: color-mix(
    in srgb,
    var(--acf-color-warning) 28%,
    var(--cx-surface, var(--acf-color-surface))
  );
}

.cxwb-snippet-tag {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}
.cxwb-snippet-meta {
  font-size: 11px;
  opacity: 0.72;
  font-variant-numeric: tabular-nums;
}
.cxwb-snippet-inline-btn {
  display: inline-flex;
  align-items: center;
  padding: 0 5px;
  height: 17px;
  border-radius: 4px;
  border: 1px solid
    color-mix(
      in srgb,
      var(--cx-accent, var(--acf-color-primary)) 36%,
      transparent
    );
  background-color: color-mix(
    in srgb,
    var(--cx-accent, var(--acf-color-primary)) 10%,
    transparent
  );
  color: var(--cx-accent-ink, var(--acf-color-primary));
  font-size: 10.5px;
  font-weight: 600;
  line-height: 1;
  cursor: pointer;
  transition-property: background-color, border-color, color !important;
  transition-duration: 140ms !important;
  transition-timing-function: ease-out !important;
}
.cxwb-snippet-inline-btn:hover {
  background-color: color-mix(
    in srgb,
    var(--cx-accent, var(--acf-color-primary)) 20%,
    transparent
  );
}

.cxwb-prefs-popover {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 224px;
}
.cxwb-prefs-section {
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.cxwb-prefs-label {
  font-size: 11.5px;
  font-weight: 600;
  color: var(--cx-ink-2, var(--acf-color-text-secondary));
}
.cxwb-prefs-pills {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}
.cxwb-prefs-pill {
  height: 24px;
  padding: 0 8px;
  border-radius: 6px;
  border: 1px solid var(--cx-border, var(--acf-color-border));
  background-color: var(--cx-surface, var(--acf-color-surface));
  color: var(--cx-ink-2, var(--acf-color-text-secondary));
  font-size: 11.5px;
  font-weight: 500;
  cursor: pointer;
  transition-property: background-color, border-color, color !important;
  transition-duration: 140ms !important;
  transition-timing-function: ease-out !important;
}
.cxwb-prefs-pill:hover {
  border-color: var(--cx-border-strong, var(--acf-color-border-strong));
  color: var(--cx-ink, var(--acf-color-text));
}
.cxwb-prefs-pill[data-active='true'] {
  border-color: var(--cx-accent, var(--acf-color-primary));
  background-color: color-mix(
    in srgb,
    var(--cx-accent, var(--acf-color-primary)) 14%,
    var(--cx-surface, var(--acf-color-surface))
  );
  color: var(--cx-accent-ink, var(--acf-color-primary));
  font-weight: 600;
}

@media (prefers-reduced-motion: reduce) {
  .cxwb-composer[data-dragging='true'],
  .cxwb-ergo-btn,
  .cxwb-snippet-inline-btn,
  .cxwb-prefs-pill {
    transition-duration: 0.01ms !important;
  }
}
`;

export function ensureComposerErgonomicsStyles(): void {
  if (typeof document === 'undefined') return;
  if (document.getElementById(ERGO_STYLE_ELEMENT_ID)) return;
  const style = document.createElement('style');
  style.id = ERGO_STYLE_ELEMENT_ID;
  style.textContent = COMPOSER_ERGO_CSS;
  document.head.appendChild(style);
}

export interface UseWorkbenchComposerPreferencesResult {
  prefs: WorkbenchComposerPreferences;
  setSubmitKey: (submitKey: ComposerSubmitKey) => void;
  setProseFontSize: (proseFontSize: WorkbenchProseFontSize) => void;
  setReadingWidth: (readingWidth: WorkbenchReadingWidth) => void;
  resetPrefs: () => void;
}

export function useWorkbenchComposerPreferences(): UseWorkbenchComposerPreferencesResult {
  const [prefs, setPrefs] = useState<WorkbenchComposerPreferences>(() =>
    readWorkbenchPreferences(),
  );

  useEffect(() => {
    ensureComposerErgonomicsStyles();
    applyWorkbenchTypographyVars(prefs);
  }, [prefs]);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const handleStorage = (event: StorageEvent) => {
      if (event.key !== WORKBENCH_PREFS_STORAGE_KEY) return;
      setPrefs(readWorkbenchPreferences());
    };
    const handleLocalSync = (event: Event) => {
      const custom = event as CustomEvent<WorkbenchComposerPreferences>;
      if (custom.detail) {
        setPrefs(sanitizeWorkbenchPreferences(custom.detail));
      }
    };
    window.addEventListener('storage', handleStorage);
    window.addEventListener(WORKBENCH_PREFS_SYNC_EVENT, handleLocalSync);
    return () => {
      window.removeEventListener('storage', handleStorage);
      window.removeEventListener(WORKBENCH_PREFS_SYNC_EVENT, handleLocalSync);
    };
  }, []);

  const patchPrefs = useCallback(
    (patch: Partial<WorkbenchComposerPreferences>) => {
      setPrefs((prev) => {
        const next = sanitizeWorkbenchPreferences({ ...prev, ...patch });
        writeWorkbenchPreferences(next);
        return next;
      });
    },
    [],
  );

  const setSubmitKey = useCallback(
    (submitKey: ComposerSubmitKey) => patchPrefs({ submitKey }),
    [patchPrefs],
  );
  const setProseFontSize = useCallback(
    (proseFontSize: WorkbenchProseFontSize) => patchPrefs({ proseFontSize }),
    [patchPrefs],
  );
  const setReadingWidth = useCallback(
    (readingWidth: WorkbenchReadingWidth) => patchPrefs({ readingWidth }),
    [patchPrefs],
  );
  const resetPrefs = useCallback(() => {
    const next = { ...DEFAULT_WORKBENCH_COMPOSER_PREFS };
    setPrefs(next);
    writeWorkbenchPreferences(next);
  }, []);

  return { prefs, setSubmitKey, setProseFontSize, setReadingWidth, resetPrefs };
}

export interface SubmitKeyEventLike extends MaybeImeEvent {
  key: string;
  shiftKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
}

/**
 * Evaluates whether a textarea keydown should submit under the active submit-key
 * preference while strictly preserving CJK IME composition safety.
 */
export function shouldSubmitOnKeyDown(
  event: SubmitKeyEventLike,
  submitKey: ComposerSubmitKey,
): boolean {
  if (isImeComposingEvent(event)) return false;
  if (event.key !== 'Enter') return false;
  if (submitKey === 'mod+enter') {
    return (event.metaKey || event.ctrlKey) && !event.altKey;
  }
  return !event.shiftKey;
}

export function detectMacOs(): boolean {
  if (typeof navigator === 'undefined') return false;
  const platform = navigator.platform ?? '';
  const ua = navigator.userAgent ?? '';
  return /Mac|iPhone|iPad|iPod/i.test(platform) || /Macintosh|Mac OS/i.test(ua);
}

export interface ComposerErgoCopy {
  prefsTriggerAria: string;
  prefsTriggerTooltip: string;
  prefsPopoverTitle: string;
  prefsSendKeyLabel: string;
  prefsSendKeyEnter: string;
  prefsSendKeyModEnter: (isMac: boolean) => string;
  prefsFontSizeLabel: string;
  prefsReadingWidthLabel: string;
  prefsWidthComfortable: string;
  prefsWidthWide: string;
  modEnterHint: (isMac: boolean) => string;
  modEnterPlaceholderSuffix: (isMac: boolean) => string;
  dropHint: string;
  tableConverted: string;
  snippetCollapsed: string;
  snippetInlineAction: string;
  snippetPreviewTitle: string;
  draftBannerLabel: string;
  draftRestore: string;
  draftDismiss: string;
  secretBannerLabel: (count: number, kindSummary: string) => string;
  secretMaskAction: string;
  secretDismiss: string;
  secretMaskedToast: (count: number) => string;
  secretKinds: Record<SecretFindingKind, string>;
}

const COPY_ZH: ComposerErgoCopy = {
  prefsTriggerAria: '输入与阅读偏好',
  prefsTriggerTooltip: '发送键与阅读排版偏好',
  prefsPopoverTitle: '输入与阅读偏好',
  prefsSendKeyLabel: '发送快捷键',
  prefsSendKeyEnter: 'Enter 发送',
  prefsSendKeyModEnter: (isMac) => (isMac ? '⌘+Enter 发送' : 'Ctrl+Enter 发送'),
  prefsFontSizeLabel: '正文字号',
  prefsReadingWidthLabel: '阅读宽度',
  prefsWidthComfortable: '舒适',
  prefsWidthWide: '宽屏',
  modEnterHint: (isMac) =>
    isMac ? '⌘+Enter 发送 · Enter 换行' : 'Ctrl+Enter 发送 · Enter 换行',
  modEnterPlaceholderSuffix: (isMac) =>
    isMac ? '（⌘+Enter 发送）' : '（Ctrl+Enter 发送）',
  dropHint: '松开鼠标即可添加为附件',
  tableConverted: '已将粘贴表格转为 Markdown',
  snippetCollapsed: '长文本已折叠为附件，可点「展开为正文」',
  snippetInlineAction: '展开为正文',
  snippetPreviewTitle: '已折叠的长文本片段',
  draftBannerLabel: '检测到未发送草稿',
  draftRestore: '恢复',
  draftDismiss: '忽略',
  secretBannerLabel: (count, kindSummary) =>
    `检测到疑似敏感凭据（${count} 处：${kindSummary}），建议发送前脱敏`,
  secretMaskAction: '一键脱敏',
  secretDismiss: '忽略',
  secretMaskedToast: (count) => `已在本地脱敏 ${count} 处凭据`,
  secretKinds: {
    api_key: 'API Key',
    bearer_token: 'Bearer Token',
    jwt: 'JWT',
    pem_private_key: 'PEM 私钥',
    db_url_password: '数据库连接密码',
  },
};

const COPY_EN: ComposerErgoCopy = {
  prefsTriggerAria: 'Composer & reading preferences',
  prefsTriggerTooltip: 'Send shortcut & reading typography',
  prefsPopoverTitle: 'Input & Reading',
  prefsSendKeyLabel: 'Send shortcut',
  prefsSendKeyEnter: 'Enter',
  prefsSendKeyModEnter: (isMac) => (isMac ? '⌘+Enter' : 'Ctrl+Enter'),
  prefsFontSizeLabel: 'Font size',
  prefsReadingWidthLabel: 'Reading width',
  prefsWidthComfortable: 'Comfortable',
  prefsWidthWide: 'Wide',
  modEnterHint: (isMac) =>
    isMac
      ? '⌘+Enter to send · Enter for newline'
      : 'Ctrl+Enter to send · Enter for newline',
  modEnterPlaceholderSuffix: (isMac) =>
    isMac ? ' (⌘+Enter to send)' : ' (Ctrl+Enter to send)',
  dropHint: 'Drop files to attach',
  tableConverted: 'Converted pasted table to Markdown',
  snippetCollapsed: 'Long paste collapsed into attachment — click Inline to expand',
  snippetInlineAction: 'Inline',
  snippetPreviewTitle: 'Collapsed pasted snippet',
  draftBannerLabel: 'Unsent draft found',
  draftRestore: 'Restore',
  draftDismiss: 'Dismiss',
  secretBannerLabel: (count, kindSummary) =>
    `Possible secret detected (${count}: ${kindSummary}) — mask before sending`,
  secretMaskAction: 'Mask Secrets',
  secretDismiss: 'Dismiss',
  secretMaskedToast: (count) => `Masked ${count} secret(s) locally`,
  secretKinds: {
    api_key: 'API Key',
    bearer_token: 'Bearer Token',
    jwt: 'JWT',
    pem_private_key: 'PEM Private Key',
    db_url_password: 'DB URL Password',
  },
};

export function getComposerErgoCopy(language?: string): ComposerErgoCopy {
  const normalized = (language ?? 'zh').toLowerCase();
  return normalized.startsWith('en') ? COPY_EN : COPY_ZH;
}
