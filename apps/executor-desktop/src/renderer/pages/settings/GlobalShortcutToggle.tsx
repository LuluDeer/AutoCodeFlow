/**
 * C10：设置页「系统级热键」开关。
 *
 * Wave 42 DESK-1：扩展为双槽位（focusMain + quickAsk），各自独立读取/切换/回报状态：
 *  · focusMain → acfConsole:globalShortcutStatus / globalShortcutSet（既有通道）
 *  · quickAsk  → acfConsole:quickAskShortcutStatus / quickAskShortcutSet（新通道）
 * 缺桥 → 不可用；启用失败 → 显示原因（主进程已回滚为关闭），另一槽位不受影响。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Switch } from '../../ui';
import type { RendererLocale } from '../../i18n';
import {
  describeGlobalShortcutStatus,
  globalShortcutReasonText,
  globalShortcutText,
  parseGlobalShortcutSetResponse,
  parseGlobalShortcutStatusResponse,
  resolveGlobalShortcutBridge,
  type GlobalShortcutStatusView,
} from '../../shortcuts/global-shortcut-bridge';

type Phase = 'loading' | 'ready' | 'unavailable';
type SlotKey = 'focusMain' | 'quickAsk';

interface SlotState {
  phase: Phase;
  status: GlobalShortcutStatusView | null;
  pending: boolean;
  error: string | null;
  notice: string | null;
}

interface SlotBridge {
  globalShortcutStatus: () => Promise<unknown>;
  globalShortcutSet: (input: { enabled: boolean }) => Promise<unknown>;
}

interface QuickAskShortcutHost {
  electronAPI?: {
    acfConsole?: {
      quickAskShortcutStatus?: unknown;
      quickAskShortcutSet?: unknown;
    };
  };
}

const EMPTY_SLOT: SlotState = {
  phase: 'loading',
  status: null,
  pending: false,
  error: null,
  notice: null,
};

const SLOT_TEXTS: Record<SlotKey, Record<RendererLocale, { sectionTitle: string; label: string; desc: string }>> = {
  focusMain: {
    zh: { sectionTitle: '系统级热键', label: '系统级热键', desc: '' },
    en: { sectionTitle: 'System-wide hotkey', label: 'System-wide hotkey', desc: '' },
  },
  quickAsk: {
    zh: {
      sectionTitle: '系统级热键',
      label: '启用 Quick-Ask 悬浮启动器',
      desc: '按 CommandOrControl+Shift+Space 唤起或隐藏 Spotlight 快速提问窗口，与主窗口热键互相独立。',
    },
    en: {
      sectionTitle: 'System-wide hotkey',
      label: 'Enable Quick-Ask spotlight launcher',
      desc: 'Toggles the floating Quick-Ask window with CommandOrControl+Shift+Space, independently from the main-window hotkey.',
    },
  },
};

/** quickAsk 槽位桥（与 focusMain 同一信封形状；缺方法返回 null → 不可用）。 */
function resolveQuickAskShortcutBridge(host: unknown): SlotBridge | null {
  if (!host || typeof host !== 'object') return null;
  const acf = (host as QuickAskShortcutHost).electronAPI?.acfConsole;
  if (!acf) return null;
  const statusFn = acf.quickAskShortcutStatus;
  const setFn = acf.quickAskShortcutSet;
  if (typeof statusFn !== 'function' || typeof setFn !== 'function') return null;
  return {
    globalShortcutStatus: () => Promise.resolve(statusFn.call(acf) as Promise<unknown>),
    globalShortcutSet: (input) => Promise.resolve(setFn.call(acf, input) as Promise<unknown>),
  };
}

function slotBridgeOf(slot: SlotKey): SlotBridge | null {
  if (slot === 'quickAsk') return resolveQuickAskShortcutBridge(window);
  return resolveGlobalShortcutBridge(window) as SlotBridge | null;
}

function testIdPrefix(slot: SlotKey): string {
  return slot === 'quickAsk' ? 'quick-ask-shortcut' : 'global-shortcut';
}

export default function GlobalShortcutToggle({
  locale,
}: {
  locale: RendererLocale;
}): React.JSX.Element {
  const t = useMemo(
    () => (key: Parameters<typeof globalShortcutText>[1], ...args: (string | number)[]) =>
      globalShortcutText(locale, key, ...args),
    [locale],
  );
  const [focusSlot, setFocusSlot] = useState<SlotState>(EMPTY_SLOT);
  const [quickAskSlot, setQuickAskSlot] = useState<SlotState>(EMPTY_SLOT);

  const updateSlot = useCallback(
    (slot: SlotKey, updater: (prev: SlotState) => SlotState): void => {
      const setter = slot === 'quickAsk' ? setQuickAskSlot : setFocusSlot;
      setter(updater);
    },
    [],
  );
  const readSlot = useCallback(
    (slot: SlotKey): SlotState => (slot === 'quickAsk' ? quickAskSlot : focusSlot),
    [focusSlot, quickAskSlot],
  );

  const refreshSlot = useCallback(
    async (slot: SlotKey): Promise<void> => {
      const bridge = slotBridgeOf(slot);
      if (!bridge) {
        updateSlot(slot, () => ({ ...EMPTY_SLOT, phase: 'unavailable' }));
        return;
      }
      try {
        const parsed = parseGlobalShortcutStatusResponse(await bridge.globalShortcutStatus());
        updateSlot(slot, (prev) => ({
          ...prev,
          phase: 'ready',
          status: parsed.status,
          error: parsed.ok ? null : t('readFailed', parsed.error ?? ''),
        }));
      } catch (err: unknown) {
        updateSlot(slot, (prev) => ({
          ...prev,
          phase: 'ready',
          status: null,
          error: t('readFailed', err instanceof Error ? err.message : String(err)),
        }));
      }
    },
    [t, updateSlot],
  );

  useEffect(() => {
    void refreshSlot('focusMain');
    void refreshSlot('quickAsk');
  }, [refreshSlot]);

  const onSlotCheckedChange = useCallback(
    (slot: SlotKey, next: boolean): void => {
      if (readSlot(slot).pending) return;
      const bridge = slotBridgeOf(slot);
      if (!bridge) {
        updateSlot(slot, () => ({ ...EMPTY_SLOT, phase: 'unavailable' }));
        return;
      }
      updateSlot(slot, (prev) => ({ ...prev, pending: true, notice: null }));
      void bridge
        .globalShortcutSet({ enabled: next })
        .then((response) => {
          const parsed = parseGlobalShortcutSetResponse(response);
          if (parsed.status) {
            updateSlot(slot, (prev) => ({ ...prev, status: parsed.status }));
          }
          if (!parsed.ok) {
            const detail = parsed.reason
              ? globalShortcutReasonText(parsed.reason, locale)
              : (parsed.error ?? '');
            updateSlot(slot, (prev) => ({ ...prev, error: t('setFailed', detail) }));
            if (!parsed.status) void refreshSlot(slot);
            return;
          }
          updateSlot(slot, (prev) => ({
            ...prev,
            error: null,
            notice: t(next ? 'enableSuccess' : 'disableSuccess'),
          }));
          if (!parsed.status) void refreshSlot(slot);
        })
        .catch((err: unknown) => {
          updateSlot(slot, (prev) => ({
            ...prev,
            error: t('setFailed', err instanceof Error ? err.message : String(err)),
          }));
          void refreshSlot(slot);
        })
        .finally(() => {
          updateSlot(slot, (prev) => ({ ...prev, pending: false }));
        });
    },
    [locale, readSlot, refreshSlot, t, updateSlot],
  );

  const slotRows: Array<{
    slot: SlotKey;
    state: SlotState;
    label: string;
    desc: string;
  }> = [
    {
      slot: 'focusMain',
      state: focusSlot,
      label: t('label'),
      desc: t('desc'),
    },
    {
      slot: 'quickAsk',
      state: quickAskSlot,
      label: SLOT_TEXTS.quickAsk[locale].label,
      desc: SLOT_TEXTS.quickAsk[locale].desc,
    },
  ];

  return (
    <section className="space-y-2.5" data-testid="global-shortcut-section">
      <h2 className="px-0.5 text-ui-xs font-semibold uppercase tracking-wider text-fg-subtle">
        {t('title')}
      </h2>
      <div className="space-y-3 rounded-xl border border-border-subtle bg-surface p-4">
        {slotRows.map((row, index) => {
          const prefix = testIdPrefix(row.slot);
          const description = row.state.status
            ? describeGlobalShortcutStatus(row.state.status, locale)
            : null;
          const statusToneClass = description?.tone === 'success'
            ? 'text-success'
            : description?.tone === 'error'
              ? 'text-danger'
              : 'text-fg-muted';
          const inputId = row.slot === 'quickAsk' ? 'quick-ask-shortcut-enabled' : 'global-shortcut-enabled';
          return (
            <div
              key={row.slot}
              data-testid={row.slot === 'quickAsk' ? 'quick-ask-shortcut-section' : 'global-shortcut-focus-main'}
              className={index > 0 ? 'space-y-3 border-t border-border-subtle pt-3' : 'space-y-3'}
            >
              <div className="flex items-start justify-between gap-4">
                <div className="min-w-0 space-y-1">
                  <label htmlFor={inputId} className="text-ui-sm font-medium text-fg-primary">
                    {row.label}
                  </label>
                  <p className="text-ui-xs text-fg-muted">{row.desc}</p>
                </div>
                <span data-testid={`${prefix}-toggle`} className="shrink-0">
                  <Switch
                    id={inputId}
                    aria-label={row.label}
                    checked={row.state.status?.enabled === true}
                    disabled={row.state.phase !== 'ready' || row.state.pending}
                    onCheckedChange={(next: boolean) => onSlotCheckedChange(row.slot, next)}
                  />
                </span>
              </div>

              {row.state.phase === 'loading' ? (
                <p data-testid={`${prefix}-status`} className="text-ui-xs text-fg-muted">
                  {t('loading')}
                </p>
              ) : null}
              {row.state.phase === 'unavailable' ? (
                <p role="status" data-testid={`${prefix}-status`} className="text-ui-xs text-fg-muted">
                  {t('unavailable')}
                </p>
              ) : null}
              {row.state.phase === 'ready' && description ? (
                <p
                  role="status"
                  aria-live="polite"
                  data-testid={`${prefix}-status`}
                  className={`text-ui-xs ${statusToneClass}`}
                >
                  {description.text}
                </p>
              ) : null}
              {row.state.phase === 'ready' && row.state.pending ? (
                <p className="text-ui-xs text-fg-muted">{t('pending')}</p>
              ) : null}
              {row.state.phase === 'ready' && row.state.error ? (
                <p role="alert" data-testid={`${prefix}-error`} className="text-ui-xs text-danger">
                  {row.state.error}
                </p>
              ) : null}
              {row.state.notice ? (
                <p role="status" data-testid={`${prefix}-notice`} className="text-ui-xs text-success">
                  {row.state.notice}
                </p>
              ) : null}
              {row.state.status?.detail ? (
                <p className="break-words text-ui-xs text-fg-subtle">{row.state.status.detail}</p>
              ) : null}
            </div>
          );
        })}

        <p
          data-testid="global-shortcut-warning"
          className="border-t border-border-subtle pt-3 text-ui-xs text-warning"
        >
          {t('warning')}
        </p>
      </div>
    </section>
  );
}