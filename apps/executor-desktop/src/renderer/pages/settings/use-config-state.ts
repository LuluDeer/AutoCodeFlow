import {
  useCallback, useEffect, useMemo, useRef, useState,
  type Dispatch, type SetStateAction,
} from 'react';
import {
  EXECUTOR_PORT,
  displayNumber,
} from '../../number-input';
import { resolveRendererLocale, type RendererLocale } from '../../i18n';
import { ipcErrorMessage } from '../../ipc-error';
import { restartRequiredFieldsDiffer } from '../../../main/config-restart';
import { prefersReducedMotion } from '../../utils/scroll-reduced';
import { getProviders } from '../../local-agent/api';
import { subscribeThemeModeChanged, type ThemeMode } from '../../theme/theme-mode';
import { applyUiFontSizeDom, readStoredUiFontSize } from '../../theme/ui-font-size';
import { changedEntriesOf, dirtySectionsOf } from '../config/dirty';
import { classifyConnectionTest, shouldPromptRetestAfterSave } from '../config/connection-test-view';
import { type NumRule, commitFromDraft, draftOrDisplay, settleDraft, withoutKey } from '../config/num-draft';
import { normalizeSearchTerm, searchResultsOf } from '../config/search-index';
import { FIELD_SEARCH_KEYWORDS } from '../config/search-config';
import { useConfigSource } from '../config/use-config-source';
import { useConfigWriter } from '../config/use-config-writer';
import { useLocalModelDeepLink, useConnectionDeepLink, useConfigSectionDeepLink } from '../config/use-local-model-deeplink';
import type { AgentStatus, PythonEnvStatus } from '../config/config-section-types';
import { createSettingsTexts } from './texts';
import {
  DIRTY_VIEW_FIELD_KEYS,
  EXPLICIT_SAVE_FIELD_KEYS,
  FIELD_LABEL_KEYS,
  VIEWS,
  VIEW_FIELD_KEYS,
} from './model';
import { initialView, languageChangeReloadsUi, languageReloadScrollTop, setActiveViewForReload } from './view-state';
import { applyThemeMode as applyThemeModeEffect, initialThemeMode, agentValueLabel, parseListText } from './utils';
import { useConfigIoState } from './use-config-io-state';
import { useClampNotice } from './use-clamp-notice';
import { createConnectionTester, createDiscardChanges, createFieldValidators } from './use-config-state-parts';
import type { ConfigRecord, Translate, ViewId } from './types';

interface InstantSaveDeps {
  t: Translate;
  savedFormRef: { current: ConfigRecord };
  setForm: Dispatch<SetStateAction<ConfigRecord>>;
  setSavedForm: (next: ConfigRecord) => void;
  setSaved: (value: boolean) => void;
  setAutoSaveToast: (value: boolean) => void;
}

/**
 * 偏好类即时保存的状态机（从 useConfigState 外提以守住单函数体 300 行上限）：
 * 写盘成功才推进 savedForm 并提示「已自动保存」；缺桥 / {ok:false} / reject
 * 三类失败一律回滚本次 patch 的字段（form === savedForm 的已落盘基线），
 * 清掉成功提示，留下错误文案与可重试的 patch（重试会真的再次调用 saveConfig）。
 */
function useInstantSave({
  t, savedFormRef, setForm, setSavedForm, setSaved, setAutoSaveToast,
}: InstantSaveDeps) {
  const [instantSaveError, setInstantSaveError] = useState<string | null>(null);
  const [instantSaveRetrying, setInstantSaveRetrying] = useState(false);
  const autoSaveTimerRef = useRef<number | null>(null);
  const queueRef = useRef<ConfigRecord | null>(null);
  const retryPatchRef = useRef<ConfigRecord | null>(null);
  const runningRef = useRef(false);

  useEffect(() => {
    return () => {
      if (autoSaveTimerRef.current !== null) window.clearTimeout(autoSaveTimerRef.current);
    };
  }, []);

  const attempt = useCallback(async (patch: ConfigRecord): Promise<boolean> => {
    const prevSaved = savedFormRef.current;
    const nextSaved = { ...prevSaved, ...patch };
    setForm((prev) => ({ ...prev, ...patch }));
    try {
      const bridge = window.electronAPI;
      if (typeof bridge?.saveConfig !== 'function') {
        throw new Error(t('settings.general.autoSaveBridgeMissing'));
      }
      const result = await bridge.saveConfig(nextSaved);
      if (result && typeof result === 'object' && (result as { ok?: unknown }).ok === false) {
        const detail = (result as { error?: unknown }).error;
        throw new Error(
          typeof detail === 'string' && detail.trim()
            ? detail
            : t('settings.general.autoSaveRejected'),
        );
      }
      savedFormRef.current = nextSaved;
      setSavedForm(nextSaved);
      setInstantSaveError(null);
      retryPatchRef.current = null;
      if ('uiLanguage' in patch && languageChangeReloadsUi(prevSaved.uiLanguage, patch.uiLanguage)) {
        window.location.reload();
        return true;
      }
      setAutoSaveToast(true);
      if (autoSaveTimerRef.current !== null) window.clearTimeout(autoSaveTimerRef.current);
      autoSaveTimerRef.current = window.setTimeout(() => setAutoSaveToast(false), 1800);
      return true;
    } catch (err) {
      // 写盘失败：把本次 patch 的字段回滚到最近一次已落盘基线，
      // 不推进 savedForm，避免 UI 看起来已保存而磁盘未写。
      setForm((prev) => {
        const reverted = { ...prev };
        for (const key of Object.keys(patch)) {
          if (Object.prototype.hasOwnProperty.call(prevSaved, key)) reverted[key] = prevSaved[key];
          else delete reverted[key];
        }
        return reverted;
      });
      setSaved(false);
      setAutoSaveToast(false);
      if (autoSaveTimerRef.current !== null) {
        window.clearTimeout(autoSaveTimerRef.current);
        autoSaveTimerRef.current = null;
      }
      const detail = ipcErrorMessage(err).trim() || t('settings.general.autoSaveUnknownError');
      setInstantSaveError(detail);
      retryPatchRef.current = patch;
      return false;
    }
  }, [t, savedFormRef, setForm, setSavedForm, setSaved, setAutoSaveToast]);

  /** 串行排空即时保存队列：同一时刻只有一次 saveConfig 在飞，连续修改不互相覆盖基线。 */
  const drain = useCallback(async (first: ConfigRecord | null): Promise<void> => {
    if (runningRef.current) return;
    runningRef.current = true;
    try {
      let patch = first;
      while (patch !== null) {
        await attempt(patch);
        patch = queueRef.current;
        queueRef.current = null;
      }
    } finally {
      runningRef.current = false;
    }
  }, [attempt]);

  const instantSave = useCallback(async (patch: ConfigRecord): Promise<void> => {
    setForm((prev) => ({ ...prev, ...patch }));
    if (runningRef.current) {
      queueRef.current = { ...(queueRef.current ?? {}), ...patch };
      return;
    }
    await drain(patch);
  }, [drain, setForm]);

  /** 重试最近一次失败的即时保存：重新用原 patch 调用 saveConfig，成功后清错误并提示已保存。 */
  const retryInstantSave = useCallback(async (): Promise<void> => {
    const patch = retryPatchRef.current;
    if (patch === null || runningRef.current) return;
    setInstantSaveRetrying(true);
    try {
      await drain(patch);
    } finally {
      setInstantSaveRetrying(false);
    }
  }, [drain]);

  return { instantSave, retryInstantSave, instantSaveError, instantSaveRetrying };
}

/** 设置页统一配置状态：偏好类支持即时自动落盘，运维/网络/校验类走显式底部保存。 */
export function useConfigState(pageActive = true) {
  const locale: RendererLocale = resolveRendererLocale(() => navigator.language);
  const t = createSettingsTexts(locale);
  const [form, setForm] = useState<ConfigRecord>({});
  const [savedForm, setSavedForm] = useState<ConfigRecord>({});
  const [allowedAppsText, setAllowedAppsText] = useState('');
  const [allowedDomainsText, setAllowedDomainsText] = useState('');
  const [saved, setSaved] = useState(false);
  const [autoSaveToast, setAutoSaveToast] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [retestPending, setRetestPending] = useState<{ testedUrl: string; savedBefore: string } | null>(null);
  const [testLatency, setTestLatency] = useState<number | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [pendingField, setPendingField] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [active, setActive] = useState<ViewId>(initialView);
  setActiveViewForReload(active);
  const [autoLaunch, setAutoLaunchRaw] = useState(false);
  const setAutoLaunch = useCallback((value: unknown) => {
    if (typeof value === 'object' && value !== null && 'enabled' in value) {
      setAutoLaunchRaw(Boolean((value as { enabled?: unknown }).enabled));
    } else {
      setAutoLaunchRaw(Boolean(value));
    }
  }, []);
  const [themeMode, setThemeMode] = useState<ThemeMode>(initialThemeMode);
  const [uiFontSize, setUiFontSizeState] = useState<number>(() => readStoredUiFontSize());
  const [showDiff, setShowDiff] = useState(false);
  const [numDrafts, setNumDrafts] = useState<Record<string, string>>({});
  const clamp = useClampNotice();
  const [pyEnv, setPyEnv] = useState<PythonEnvStatus | null>(null);
  const [pyEnvError, setPyEnvError] = useState<string | null>(null);
  const [agentStatus, setAgentStatus] = useState<AgentStatus | null>(null);
  const [enabledProviderCount, setEnabledProviderCount] = useState<number | null>(null);
  const formRef = useRef(form);
  formRef.current = form;
  const savedFormRef = useRef(savedForm);
  savedFormRef.current = savedForm;
  const requestSaveRef = useRef<() => Promise<void>>(async () => {});
  const saveButtonRef = useRef<HTMLButtonElement>(null);
  const viewChangesRef = useRef<HTMLButtonElement>(null);
  const confirmOpenRef = useRef(false);
  const scrollRestoredRef = useRef(false);

  const { instantSave, retryInstantSave, instantSaveError, instantSaveRetrying } = useInstantSave({
    t, savedFormRef, setForm, setSavedForm, setSaved, setAutoSaveToast,
  });

  useEffect(() => {
    applyUiFontSizeDom(uiFontSize);
  }, [uiFontSize]);

  // R28：设置页常驻挂载时，侧栏 cycleTheme 派发的同窗事件也要同步这里的标签。
  useEffect(() => subscribeThemeModeChanged((mode) => setThemeMode(mode)), []);

  const applyThemeMode = useCallback((mode: ThemeMode) => {
    setThemeMode(mode);
    applyThemeModeEffect(mode);
  }, []);

  const applyUiFontSize = useCallback((px: number) => {
    setUiFontSizeState(applyUiFontSizeDom(px));
  }, []);

  function clearFieldError(key: string): void {
    setFieldErrors((prev) => withoutKey(prev, key));
  }

  function set(key: string, value: unknown): void {
    setForm((f) => ({ ...f, [key]: value }));
    setSaved(false);
    if (key === 'adminApiUrl') {
      setTestResult(null);
      setRetestPending(null);
      setTestLatency(null);
    }
    clearFieldError(key);
  }

  function setFieldError(key: string, message: string): void {
    setFieldErrors((prev) => (prev[key] === message ? prev : { ...prev, [key]: message }));
  }

  function numValue(key: string, value: unknown, fallback: number): string {
    return draftOrDisplay(numDrafts, key, value, fallback);
  }

  function numChange(key: string, rule: NumRule, raw: string): void {
    setNumDrafts((d) => ({ ...d, [key]: raw }));
    clearFieldError(key);
    const commit = commitFromDraft(rule, raw);
    if (commit !== null) set(key, commit);
  }

  function numBlur(key: string, rule: NumRule, raw: string): { parsed: number; clamped: boolean } {
    setNumDrafts((d) => withoutKey(d, key));
    const settled = settleDraft(rule, raw);
    if (settled.clamped) clamp.report(key, settled.parsed);
    set(key, settled.parsed);
    return settled;
  }

  const { validateAdminApiUrl, validateRequired, validatePortRange, validateDomains } =
    createFieldValidators(t, setFieldError, clearFieldError);

  // 仅统计需要显式保存的运维/网络/校验类字段
  const explicitFieldLabelKeys = useMemo(
    () => FIELD_LABEL_KEYS.filter(([key]) => EXPLICIT_SAVE_FIELD_KEYS.has(key)),
    [],
  );
  const changedEntries = useMemo(
    () => changedEntriesOf(form, savedForm, explicitFieldLabelKeys),
    [form, savedForm, explicitFieldLabelKeys],
  );
  const dirtySections = dirtySectionsOf(form, savedForm, VIEWS, DIRTY_VIEW_FIELD_KEYS);
  const isDirty = dirtySections.size > 0;

  const { loaded, loadError, localIPs, externalSyncMsg, loadConfig } = useConfigSource({
    t, locale, form, savedForm, setForm, setSavedForm, setAllowedAppsText, setAllowedDomainsText, setAutoLaunch,
  });

  const refreshPyEnv = useCallback(() => {
    if (typeof window.electronAPI.getPythonEnvStatus !== 'function') return () => {};
    let cancelled = false;
    setPyEnvError(null);
    window.electronAPI.getPythonEnvStatus()
      .then((status) => { if (!cancelled) setPyEnv(status); })
      .catch((err) => { if (!cancelled) setPyEnvError(ipcErrorMessage(err)); });
    return () => { cancelled = true; };
  }, []);

  const refreshProviderCount = useCallback(() => {
    void getProviders()
      .then((list) => {
        if (Array.isArray(list)) {
          setEnabledProviderCount(list.filter((item) => item?.enabled !== false).length);
        }
      })
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    refreshProviderCount();
  }, [refreshProviderCount, active]);

  useEffect(() => {
    if (active !== 'system') return;
    return refreshPyEnv();
  }, [active, refreshPyEnv]);

  useEffect(() => {
    if (active !== 'agent') return;
    const api = window as unknown as {
      electronAPI?: { getAgentStatus?: () => Promise<AgentStatus> };
    };
    if (typeof api.electronAPI?.getAgentStatus !== 'function') return;
    let cancelled = false;
    api.electronAPI.getAgentStatus()
      .then((status) => { if (!cancelled) setAgentStatus(status); })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, [active, saved, savedForm.agentEnabled]);

  useEffect(() => {
    if (!pendingField) return;
    const field = pendingField;
    setPendingField(null);
    // 静默时段未开启时，起止时间尚不存在，只定位开关，不自动修改偏好。
    const target = document.querySelector(`[data-cfgx-field="${field}"]`)
      ?? (field === 'notifyQuietStart' || field === 'notifyQuietEnd'
        ? document.querySelector('[data-cfgx-field="notifyQuietHoursEnabled"]') : null);
    if (target instanceof HTMLElement) {
      target.scrollIntoView({ block: 'center', behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
      const control = target.matches('input, select, textarea, button') ? target
        : target.querySelector<HTMLElement>(':is(input,select,textarea,button):not(:disabled):not([tabindex="-1"])');
      if (!control) target.tabIndex = -1;
      (control ?? target).focus({ preventScroll: true });
      target.classList.add('bg-accent-soft/60');
      window.setTimeout(() => target.classList.remove('bg-accent-soft/60'), 1400);
    }
  }, [pendingField, active]);

  const onSwitchSection = useCallback((index: number) => {
    setActive(VIEWS[index]?.id ?? 'general');
  }, []);

  const localModelFromWorkbench = useLocalModelDeepLink(useCallback(() => setActive('models'), []));
  useConnectionDeepLink(useCallback(() => setActive('connection'), []));
  useConfigSectionDeepLink(useCallback((section) => setActive(section === 'python' ? 'system' : 'connection'), []));

  const writer = useConfigWriter({
    active: pageActive,
    t, form, savedForm, isDirty, confirmOpenRef, setSavedForm, setSaved, refreshPyEnv,
    requestSaveRef, languageChangeReloadsUi, onSwitchSection,
  });
  confirmOpenRef.current = writer.saveImpact !== null;
  requestSaveRef.current = writer.requestSave;

  const testConnectionReady = typeof window.electronAPI?.testConnection === 'function';

  const test = createConnectionTester({
    testConnectionReady, form, formRef, savedForm, setTesting, setTestResult, setTestLatency, setRetestPending,
  });

  const discardChanges = createDiscardChanges({
    savedForm, setForm, setAllowedAppsText, setAllowedDomainsText, setNumDrafts, setFieldErrors,
    clampClear: clamp.clear, setTestResult, setRetestPending, setTestLatency, setShowDiff, writer,
  });

  const io = useConfigIoState({
    locale, t, languageChanges: languageChangeReloadsUi, setAutoLaunch, refreshPyEnv, setForm, setSavedForm,
    setAllowedAppsText, setAllowedDomainsText, setFieldErrors,
    setClampNotice: () => clamp.clear(), setTestResult,
    savedUiLanguage: savedForm.uiLanguage,
    onReload: () => window.location.reload(),
  });

  const searchTerm = normalizeSearchTerm(searchQuery);
  const searchResults = searchResultsOf({
    query: searchTerm,
    sections: VIEWS.map((view) => ({ id: view.id, labelKey: view.labelKey, descriptionKey: view.descKey })),
    sectionKeys: VIEW_FIELD_KEYS,
    fieldLabelKeys: FIELD_LABEL_KEYS,
    fieldKeywords: FIELD_SEARCH_KEYWORDS,
    t,
  });

  function pickSearchResult(result: { kind: 'section' | 'field'; id: string; section: ViewId }): void {
    setActive(result.section);
    setSearchQuery('');
    if (result.kind === 'field') setPendingField(result.id);
  }

  const effectiveRestartDirty = restartRequiredFieldsDiffer(savedForm, form);
  const blockedResult = testResult !== null && classifyConnectionTest(testResult).needsSave;
  const blockedAddressSaved = retestPending !== null
    && String(savedForm.adminApiUrl ?? '').trim() === retestPending.testedUrl;
  const needsSaveNotice = blockedResult && !blockedAddressSaved;
  const effectiveResult = blockedResult ? null : testResult;
  const promptRetest = retestPending !== null
    && shouldPromptRetestAfterSave({
      pendingRetest: true,
      testedUrl: retestPending.testedUrl,
      savedBefore: retestPending.savedBefore,
      savedAfter: savedForm.adminApiUrl,
    })
    && !isDirty;

  return {
    locale, t, form, savedForm, allowedAppsText, allowedDomainsText,
    saved, autoSaveToast, instantSaveError, instantSaveRetrying, testing, testResult, testLatency, searchQuery, setSearchQuery, pendingField,
    fieldErrors, active, setActive, autoLaunch, themeMode, setThemeMode, uiFontSize, applyUiFontSize,
    showDiff, setShowDiff, numDrafts, clampNotice: clamp.notice, pyEnv, pyEnvError, agentStatus,
    loaded, loadError, localIPs, externalSyncMsg, loadConfig, enabledProviderCount, refreshProviderCount,
    set, instantSave, retryInstantSave, setFieldError, clearFieldError, applyThemeMode, validateAdminApiUrl,
    validateRequired, validatePortRange, validateDomains, numValue, numChange, numBlur,
    changedEntries, dirtySections, isDirty, writer, test, testConnectionReady,
    discardChanges, io, searchTerm, searchResults, pickSearchResult,
    saveButtonRef, viewChangesRef,
    refreshPyEnv, setAllowedAppsText, setAllowedDomainsText, parseListText,
    scrollRestoredRef, languageReloadScrollTop: languageReloadScrollTop(),
    agentLabelFor: (value: unknown, fallback = '') => agentValueLabel(t, value, fallback),
    agentLabel: agentValueLabel(t, savedForm.agentPermissionProfile, 'minimal'),
    effectiveRestartDirty,
    needsSaveNotice, effectiveResult, promptRetest, localModelFromWorkbench,
    port: displayNumber(form.executorPort, EXECUTOR_PORT.fallback),
  };
}

export type ConfigState = ReturnType<typeof useConfigState>;
