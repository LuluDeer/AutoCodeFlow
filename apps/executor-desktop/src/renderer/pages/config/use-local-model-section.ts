/**
 * 本地模型分区的状态与处理器收口（R2 体积瘦身）：加载/探测/保存/停用/编辑/取消，
 * 状态形状、IPC 口径、testid 行为不变。展示层见 local-model-list / local-model-probe /
 * local-model-form-panel。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import * as api from '../../local-agent/api';
import type { LocalProviderView } from '../../local-agent/types';
import { getRendererLocale } from '../../i18n';
import {
  buildSavePayload,
  candidateSavePayload,
  emptyLocalModelForm,
  formFromProvider,
  keyStoredPlaintext,
  LOCAL_MODEL_EXAMPLES,
  localAutodetectText,
  nextProviderId,
  normalizeProbeResult,
  plaintextWarningText,
  probeLocalModels,
  providerBridgeReady,
  validateLocalModelForm,
  withProviderDisabled,
  type LocalModelFormState,
  type LocalProbeCandidate,
  type LocalProbeFailure,
  type LocalProbeResult,
} from './local-model-form';
import {
  useLocalModelAutoProbe,
  probeCandidateCapability,
  splitProbeCandidates,
  PROBE_CAPABILITY_TEXT,
  type ProbeCandidateCapability,
} from './use-local-model-deeplink';

type T = (key: string, ...args: (string | number | boolean)[]) => string;
export type ProbeCandidate = LocalProbeCandidate & { capability: ProbeCandidateCapability };

function errorText(err: unknown, fallback: string): string {
  return err instanceof Error ? (err.message || fallback) : String(err) || fallback;
}

export function useLocalModelSection({
  t,
  onProvidersChanged,
  fromWorkbench = false,
}: {
  t: T;
  onProvidersChanged?: () => void;
  fromWorkbench?: boolean;
}) {
  const [providers, setProviders] = useState<LocalProviderView[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState<LocalModelFormState>(() => emptyLocalModelForm());
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [candidates, setCandidates] = useState<ProbeCandidate[]>([]);
  const [probeFailures, setProbeFailures] = useState<LocalProbeFailure[]>([]);
  const [probing, setProbing] = useState(false);
  const [hasProbed, setHasProbed] = useState(false);
  const [autoHint, setAutoHint] = useState<string | null>(null);
  const [savedForWorkbench, setSavedForWorkbench] = useState(false);
  const formRef = useRef<HTMLFormElement | null>(null);
  const addButtonRef = useRef<HTMLButtonElement | null>(null);
  const restoreAddFocusRef = useRef(false);

  const locale = getRendererLocale();
  const probeText = localAutodetectText(locale);
  const bridgeReady = providerBridgeReady(typeof window === 'undefined' ? null : window.electronAPI);
  const hasProbeBridge = typeof (typeof window === 'undefined' ? null
    : window.electronAPI as unknown as { probeLocalProviders?: unknown } | null)?.probeLocalProviders === 'function';

  const load = useCallback(async () => {
    if (!providerBridgeReady(typeof window === 'undefined' ? null : window.electronAPI)) {
      setLoadError(t('cfg.localModel.bridgeMissing'));
      return;
    }
    setLoading(true);
    setLoadError(null);
    try {
      setProviders(await api.getProviders());
    } catch (err) {
      setLoadError(errorText(err, t('cfg.localModel.loadError')));
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => { void load(); }, [load]);

  useEffect(() => {
    if (!editing) {
      if (restoreAddFocusRef.current) {
        restoreAddFocusRef.current = false;
        addButtonRef.current?.focus();
      }
      return;
    }
    const frame = requestAnimationFrame(() => {
      const formEl = formRef.current;
      if (!formEl) return;
      formEl.scrollIntoView({ block: 'start' });
      formEl.querySelector<HTMLInputElement>('input[data-autofocus]')?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [editing]);

  const runProbe = useCallback(async (): Promise<LocalProbeResult> => {
    if (probing) return { candidates: [], failures: [] };
    setProbing(true);
    setHasProbed(true);
    setActionError(null);
    setNotice(null);
    setAutoHint(null);
    try {
      const bridge = typeof window === 'undefined' ? null
        : window.electronAPI as unknown as { probeLocalProviders?: () => Promise<unknown> } | null;
      let raw: unknown;
      if (typeof bridge?.probeLocalProviders === 'function') {
        raw = await bridge.probeLocalProviders();
      } else {
        let baseUrls: string[] = [];
        try {
          const cfg = await window.electronAPI.getConfig?.();
          const saved = (cfg as Record<string, unknown> | undefined)?.localAgentProviders;
          if (Array.isArray(saved)) {
            baseUrls = saved.flatMap((rec): string[] => {
              if (!rec || typeof rec !== 'object') return [];
              const value = (rec as { baseUrl?: unknown }).baseUrl;
              return typeof value === 'string' ? [value] : [];
            });
          }
        } catch { /* ignore */ }
        raw = await probeLocalModels({ baseUrls });
      }
      const normalized = normalizeProbeResult(raw);
      const result = {
        ...normalized,
        candidates: normalized.candidates.map((candidate) => ({
          ...candidate,
          capability: probeCandidateCapability(candidate.model),
        })),
      };
      setCandidates(result.candidates);
      setProbeFailures(result.failures);
      return result;
    } catch (err) {
      const failure: LocalProbeFailure = {
        baseUrl: '',
        reason: 'connection-refused',
        detail: errorText(err, t('cfg.localModel.loadError')),
      };
      setCandidates([]);
      setProbeFailures([failure]);
      return { candidates: [], failures: [failure] };
    } finally {
      setProbing(false);
    }
  }, [probing, t]);

  useLocalModelAutoProbe({
    ready: !loading && !loadError,
    empty: providers.length === 0,
    locale,
    onProbe: runProbe,
    onHint: setAutoHint,
  });

  async function useCandidate(candidate: LocalProbeCandidate): Promise<void> {
    if (busy) return;
    setBusy(true);
    setActionError(null);
    setNotice(null);
    try {
      const payload = candidateSavePayload(candidate);
      const result = await api.saveProvider(payload);
      if (!result.saved) throw new Error(t('cfg.localModel.saveRejected'));
      setNotice(t('cfg.localModel.saved', payload.id));
      setCandidates([]);
      setProbeFailures([]);
      setAutoHint(null);
      setHasProbed(false);
      if (fromWorkbench) setSavedForWorkbench(true);
      await load();
      onProvidersChanged?.();
    } catch (err) {
      setActionError(errorText(err, t('cfg.localModel.saveError')));
    } finally {
      setBusy(false);
    }
  }

  function set<K extends keyof LocalModelFormState>(key: K, value: LocalModelFormState[K]): void {
    setForm((prev) => ({ ...prev, [key]: value }));
    setErrors((prev) => {
      if (!(key in prev)) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
  }

  function add(): void {
    setEditing(true);
    setActionError(null);
    setNotice(null);
    setErrors({});
    setForm(emptyLocalModelForm(nextProviderId(providers.map((p) => p.id))));
  }

  function edit(view: LocalProviderView): void {
    setEditing(true);
    setActionError(null);
    setNotice(null);
    setErrors({});
    setForm(formFromProvider(view));
  }

  function cancel(): void {
    restoreAddFocusRef.current = true;
    setEditing(false);
    setForm(emptyLocalModelForm());
    setErrors({});
  }

  async function submit(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    if (busy) return;
    const found = validateLocalModelForm(form);
    setErrors(Object.fromEntries(Object.entries(found).map(([key, code]) => [key, t(`cfg.localModel.validation.${code}`)])));
    if (Object.keys(found).length > 0) return;
    setBusy(true);
    setActionError(null);
    setNotice(null);
    try {
      const payload = buildSavePayload(form);
      const result = await api.saveProvider(payload);
      if (!result.saved) throw new Error(t('cfg.localModel.saveRejected'));
      restoreAddFocusRef.current = true;
      setEditing(false);
      setForm(emptyLocalModelForm());
      setNotice(t('cfg.localModel.saved', payload.id));
      if (fromWorkbench) setSavedForWorkbench(true);
      await load();
      onProvidersChanged?.();
    } catch (err) {
      setActionError(errorText(err, t('cfg.localModel.saveError')));
    } finally {
      setBusy(false);
    }
  }

  async function remove(view: LocalProviderView): Promise<void> {
    if (busy) return;
    setBusy(true);
    setActionError(null);
    setNotice(null);
    try {
      const raw = await window.electronAPI.getConfig();
      const saved = raw?.localAgentProviders;
      const records = withProviderDisabled(Array.isArray(saved) ? saved : [], view.id);
      if (records.length === 0) throw new Error(t('cfg.localModel.loadError'));
      const result = await window.electronAPI.saveConfig({ localAgentProviders: records });
      if (result && typeof result === 'object' && result.ok === false) {
        throw new Error(String(result.error ?? t('cfg.localModel.saveRejected')));
      }
      setNotice(t('cfg.localModel.disabledDone', view.label));
      await load();
      onProvidersChanged?.();
    } catch (err) {
      setActionError(errorText(err, t('cfg.localModel.saveError')));
    } finally {
      setBusy(false);
    }
  }

  const editingProvider = providers.find((p) => p.id === form.id);
  const keyMasked = editingProvider?.apiKeyMasked === true;
  const formKeyPlaintext = keyStoredPlaintext(editingProvider);
  const plaintextWarn = plaintextWarningText(locale);
  const { chat: chatCandidates, embedding: vectorCandidates } = splitProbeCandidates(candidates);
  const capabilityText = PROBE_CAPABILITY_TEXT[locale === 'en' ? 'en' : 'zh'];

  return {
    t,
    locale,
    probeText,
    bridgeReady,
    hasProbeBridge,
    providers,
    loadError,
    actionError,
    notice,
    loading,
    busy,
    editing,
    form,
    errors,
    candidates,
    probeFailures,
    probing,
    hasProbed,
    autoHint,
    savedForWorkbench,
    formRef,
    addButtonRef,
    keyMasked,
    formKeyPlaintext,
    plaintextWarn,
    chatCandidates,
    vectorCandidates,
    capabilityText,
    setSavedForWorkbench,
    load,
    runProbe,
    useCandidate,
    set,
    add,
    edit,
    cancel,
    submit,
    remove,
    examples: LOCAL_MODEL_EXAMPLES,
  };
}

export type LocalModelSectionApi = ReturnType<typeof useLocalModelSection>;
