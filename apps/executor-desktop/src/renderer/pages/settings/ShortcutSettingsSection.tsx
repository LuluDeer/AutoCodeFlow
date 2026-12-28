/**
 * 设置页「快捷键」分区：真实动作表格 + 改键捕获 + 冲突检测 + 恢复默认。
 * 键位持久化与冲突判定全部走 renderer/shortcuts 的纯模块，不新增 IPC 通道。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Kbd } from '../../ui';
import { primaryModifier } from '../../shortcuts/platform';
import {
  DEFAULT_SHORTCUT_BINDINGS,
  findShortcutConflicts,
  loadShortcutBindings,
  normalizeShortcutBinding,
  resetShortcutBindings,
  saveShortcutBindings,
  SHORTCUT_ACTIONS,
  SHORTCUT_CHANGED_EVENT,
  type ShortcutBindings,
} from '../../shortcuts/shortcut-preferences';
import type { GlobalShortcutAction } from '../../shortcuts/workbench-shortcuts';
import {
  createShortcutSettingsTexts,
  shortcutActionLabel,
} from './shortcut-settings-texts';
import GlobalShortcutToggle from './GlobalShortcutToggle';
import type { ConfigState } from './use-config-state';

type Notice = { tone: 'success' | 'error'; text: string };

function displayKey(binding: string | undefined): string {
  return binding ? `${primaryModifier()}${binding}` : '—';
}

export default function ShortcutSettingsSection({ state }: { state: ConfigState }) {
  const t = useMemo(() => createShortcutSettingsTexts(state.locale), [state.locale]);
  const [bindings, setBindings] = useState<ShortcutBindings>(() => loadShortcutBindings());
  const [capturing, setCapturing] = useState<GlobalShortcutAction | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const captureTriggerRef = useRef<HTMLButtonElement | null>(null);

  const syncFromStorage = useCallback(() => {
    setBindings(loadShortcutBindings());
  }, []);

  useEffect(() => {
    window.addEventListener('storage', syncFromStorage);
    window.addEventListener(SHORTCUT_CHANGED_EVENT, syncFromStorage);
    return () => {
      window.removeEventListener('storage', syncFromStorage);
      window.removeEventListener(SHORTCUT_CHANGED_EVENT, syncFromStorage);
    };
  }, [syncFromStorage]);

  // 捕获阶段独占 window keydown：按下合法组合即保存，Esc 取消。
  useEffect(() => {
    if (!capturing) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        setCapturing(null);
        setNotice({ tone: 'success', text: t('shortcuts.cancel') });
        // Esc 取消后把焦点还给触发改键的按钮，键盘用户不会掉到 body。
        captureTriggerRef.current?.focus();
        return;
      }
      // Tab/Shift+Tab 放行并退出捕获态：不 preventDefault，焦点交给浏览器按
      // 默认顺序移动；同时必须撤掉 window capture 监听，否则焦点虽离开，
      // 下一个控件上的 Enter/Space/输入仍会被这里 preventDefault 吞掉。
      if (event.key === 'Tab') {
        setCapturing(null);
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      // 捕获阶段同样拒绝 Alt/Shift/IME：绑定只能由主修饰 + 单键组成。
      if (event.altKey || event.shiftKey || event.isComposing || event.keyCode === 229
        || (!event.ctrlKey && !event.metaKey)) {
        setNotice({ tone: 'error', text: t('shortcuts.error.invalid') });
        return;
      }
      const key = normalizeShortcutBinding(event.key);
      if (!key) {
        setNotice({ tone: 'error', text: t('shortcuts.error.invalid') });
        return;
      }
      const next: ShortcutBindings = { ...bindings, [capturing]: key };
      const conflicts = findShortcutConflicts(next);
      const owner = conflicts.find((c) => c.first === capturing || c.second === capturing);
      if (owner) {
        const other = owner.first === capturing ? owner.second : owner.first;
        setNotice({
          tone: 'error',
          text: t('shortcuts.error.conflict', shortcutActionLabel(other, state.locale)),
        });
        return;
      }
      const saved = saveShortcutBindings(next);
      setBindings(saved);
      setCapturing(null);
      setNotice({ tone: 'success', text: t('shortcuts.saved') });
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [capturing, bindings, state.locale, t]);

  function beginCapture(action: GlobalShortcutAction, trigger: HTMLButtonElement | null): void {
    captureTriggerRef.current = trigger;
    setCapturing(action);
    setNotice(null);
  }

  function reset(): void {
    setBindings(resetShortcutBindings());
    setCapturing(null);
    setNotice({ tone: 'success', text: t('shortcuts.saved') });
  }

  const isDefault = SHORTCUT_ACTIONS.every(
    (action) => bindings[action] === DEFAULT_SHORTCUT_BINDINGS[action],
  );

  return (
    <div className="cfg-section space-y-4" data-testid="shortcut-settings-section">
      <section className="space-y-2.5">
        <h2 className="px-0.5 text-ui-xs font-semibold uppercase tracking-wider text-fg-subtle">
          {t('shortcuts.group.bindings')}
        </h2>
        <div className="overflow-hidden rounded-xl border border-border-subtle bg-surface">
          <table className="w-full text-left text-ui-sm">
            <thead className="border-b border-border-subtle text-ui-xs uppercase tracking-wider text-fg-subtle">
              <tr>
                <th className="px-4 py-2.5 font-semibold">{t('shortcuts.col.action')}</th>
                <th className="px-4 py-2.5 font-semibold">{t('shortcuts.col.binding')}</th>
                <th className="px-4 py-2.5 text-right font-semibold">{t('shortcuts.col.operation')}</th>
              </tr>
            </thead>
            <tbody>
              {SHORTCUT_ACTIONS.map((action) => (
                <tr
                  key={action}
                  className="border-b border-border-subtle last:border-b-0"
                  data-testid={`shortcut-row-${action}`}
                >
                  <td className="px-4 py-2.5 text-fg-primary">
                    {shortcutActionLabel(action, state.locale)}
                  </td>
                  <td className="px-4 py-2.5">
                    <Kbd>{displayKey(bindings[action])}</Kbd>
                  </td>
                  <td className="px-4 py-2.5 text-right">
                    <button
                      type="button"
                      data-testid={`shortcut-change-${action}`}
                      onClick={(event) => beginCapture(action, event.currentTarget)}
                      disabled={capturing !== null && capturing !== action}
                      className="rounded-lg border border-border-default px-2.5 py-1 text-ui-xs text-fg-secondary transition-colors hover:border-border-strong hover:text-fg-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer"
                    >
                      {capturing === action ? t('shortcuts.changing') : t('shortcuts.change')}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {capturing && (
          <p role="status" aria-live="polite" className="text-ui-xs text-fg-muted">
            {t('shortcuts.captureHint')}
          </p>
        )}
        {notice && (
          <p
            role="alert"
            data-testid="shortcut-settings-notice"
            className={`text-ui-xs ${notice.tone === 'error' ? 'text-danger' : 'text-success'}`}
          >
            {notice.text}
          </p>
        )}

        <div className="flex items-center justify-between gap-3">
          <p className="text-ui-xs text-fg-subtle">{t('shortcuts.note')}</p>
          <button
            type="button"
            data-testid="shortcut-reset-defaults"
            onClick={reset}
            disabled={isDefault}
            className="shrink-0 rounded-lg border border-border-default px-2.5 py-1 text-ui-xs text-fg-secondary transition-colors hover:border-border-strong hover:text-fg-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer"
          >
            {t('shortcuts.reset')}
          </button>
        </div>
      </section>
      <GlobalShortcutToggle locale={state.locale} />
    </div>
  );
}
