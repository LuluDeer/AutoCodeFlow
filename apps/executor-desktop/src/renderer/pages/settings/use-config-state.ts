import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  EXECUTOR_PORT,
  displayNumber,
} from '../../number-input';
import { resolveRendererLocale, type RendererLocale } from '../../i18n';
import { ipcErrorMessage } from '../../ipc-error';
import { restartRequiredFieldsDiffer } from '../../../main/config-restart';
import { prefersReducedMotion } from '../../utils/scroll-reduced';
import { getProviders } from '../../local-agent/api';
import type { ThemeMode } from '../../theme/theme-mode';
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
import type { ConfigRecord, ViewId } from './types';

const UI_FONT_SIZE_KEY = 'acf-ui-font-size';
const DEFAULT_UI_FONT_SIZE = 14;

function readStoredFontSize(): number {
  try {
    const raw = window.localStorage.getItem(UI_FONT_SIZE_KEY);
    const parsed = Number(raw);
    if (Number.isFinite(parsed) && parsed >= 12 && parsed <= 18) return Math.round(parsed);
  } catch {
    /* ignore */
  }
  return DEFAULT_UI_FONT_SIZE;
}

function applyUiFontSizeDom(px: number): void {
  const clamped = Math.min(18, Math.max(12, Math.round(px)));
  document.documentElement.style.setProperty('--ui-font-size', `${clamped}px`);
  try {
    window.localStorage.setItem(UI_FONT_SIZE_KEY, String(clamped));
  } catch {
    /* ignore */
  }
}

/** 设置页统一配置状态：偏好类支持即时自动落盘，运维/网络/校验类走显式底部保存。 */
export function useConfigState() {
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
  const [uiFontSize, setUiFontSizeState] = useState<number>(readStoredFontSize);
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
  const autoSaveTimerRef = useRef<number | null>(null);

  useEffect(() => {
    applyUiFontSizeDom(uiFontSize);
  }, [uiFontSize]);

  useEffect(() => {
    return () => {
      if (autoSaveTimerRef.current !== null) window.clearTimeout(autoSaveTimerRef.current);
    };
  }, []);

  const applyThemeMode = useCallback((mode: ThemeMode) => {
    setThemeMode(mode);
    applyThemeModeEffect(mode);
  }, []);

  const applyUiFontSize = useCallback((px: number) => {
    const clamped = Math.min(18, Math.max(12, Math.round(px)));
    setUiFontSizeState(clamped);
    applyUiFontSizeDom(clamped);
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

  /**
   * 偏好类即时自动保存：直接更新本地表单并静默写盘，不触发底部显式保存横幅。
   * 若写入语言变更导致 UI 语言切换，按既有机制自动重载页面并保留当前视图。
   */
  const instantSave = useCallback(async (patch: ConfigRecord): Promise<void> => {
    const prevSaved = savedFormRef.current;
    const nextSaved = { ...prevSaved, ...patch };
    setForm((prev) => ({ ...prev, ...patch }));
    setSavedForm(nextSaved);
    try {
      if (typeof window.electronAPI?.saveConfig === 'function') {
        await window.electronAPI.saveConfig(nextSaved);
      }
      if ('uiLanguage' in patch && languageChangeReloadsUi(prevSaved.uiLanguage, patch.uiLanguage)) {
        window.location.reload();
        return;
      }
      setAutoSaveToast(true);
      if (autoSaveTimerRef.current !== null) window.clearTimeout(autoSaveTimerRef.current);
      autoSaveTimerRef.current = window.setTimeout(() => setAutoSaveToast(false), 1800);
    } catch {
      // 写盘失败时回退基线，让用户看到实际未保存或重试
      setSavedForm(prevSaved);
    }
  }, []);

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
    const target = document.querySelector(`[data-cfgx-field="${field}"]`);
    if (target instanceof HTMLElement) {
      target.scrollIntoView({ block: 'center', behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
      target.querySelector<HTMLElement>('input, select, textarea, button')?.focus({ preventScroll: true });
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
    saved, autoSaveToast, testing, testResult, testLatency, searchQuery, setSearchQuery, pendingField,
    fieldErrors, active, setActive, autoLaunch, themeMode, setThemeMode, uiFontSize, applyUiFontSize,
    showDiff, setShowDiff, numDrafts, clampNotice: clamp.notice, pyEnv, pyEnvError, agentStatus,
    loaded, loadError, localIPs, externalSyncMsg, loadConfig, enabledProviderCount, refreshProviderCount,
    set, instantSave, setFieldError, clearFieldError, applyThemeMode, validateAdminApiUrl,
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
