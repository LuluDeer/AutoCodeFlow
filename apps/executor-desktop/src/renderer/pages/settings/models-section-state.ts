import { useState } from 'react';
import type { FormEvent } from 'react';
import * as localAgentApi from '../../local-agent/api';
import type {
  LocalModelConfig,
  LocalProviderTestResult,
  LocalProviderView,
} from '../../local-agent/types';
import { useLocalModelSection } from '../config/use-local-model-section';
import { plaintextWarningText } from '../config/local-model-form';
import { PROVIDER_PRESETS, isLocalEndpoint } from './provider-presets';
import {
  buildProviderNavGroups,
  defaultModelDraft,
  parseHeadersText,
  serializeModelDraft,
  useModelsSectionDraft,
  type DetailMode,
  type ProviderDraft,
} from './models-section-draft';
import type { ConfigState } from './use-config-state';

function buildSavePayload({
  draft,
  active,
  mode,
  selectedKey,
  t,
}: {
  draft: ProviderDraft;
  active: LocalProviderView | undefined;
  mode: DetailMode;
  selectedKey: string | null;
  t: ConfigState['t'];
}) {
  const effectiveBaseUrl = draft.baseUrl.trim() || active?.baseUrlMasked || '';
  const primaryModel = draft.model.trim() || draft.models[0] || '';
  if (!effectiveBaseUrl || !primaryModel) {
    return { ok: false as const, error: t('cfg.localModel.validation.required') };
  }

  const timeoutMs = Number(draft.timeoutMs);
  const models = draft.models.includes(primaryModel)
    ? draft.models
    : [primaryModel, ...draft.models];
  const serializedConfigs: Record<string, LocalModelConfig> = {};
  for (const m of models) {
    serializedConfigs[m] = serializeModelDraft(draft.modelConfigs[m] ?? defaultModelDraft());
  }
  const primaryCfg = serializedConfigs[primaryModel];
  return {
    ok: true as const,
    id: draft.id,
    config: {
      kind: 'openai-compatible' as const,
      label: draft.label.trim() || draft.id,
      baseUrl: effectiveBaseUrl,
      model: primaryModel,
      models,
      modelConfigs: serializedConfigs,
      apiFormat: draft.apiFormat,
      ...(draft.apiKey.trim()
        ? { apiKey: draft.apiKey.trim() }
        : active?.apiKeyMasked
          ? { apiKey: '******' }
          : {}),
      // 主模型参数同步镜像到顶层，兼容尚未迁移至 modelConfigs 的读取方
      ...(primaryCfg?.contextWindow ? { contextWindow: primaryCfg.contextWindow } : {}),
      ...(primaryCfg?.maxTokens ? { maxTokens: primaryCfg.maxTokens } : {}),
      ...(primaryCfg?.temperature !== undefined ? { temperature: primaryCfg.temperature } : {}),
      ...(primaryCfg?.reasoningEffort ? { reasoningEffort: primaryCfg.reasoningEffort } : {}),
      ...(primaryCfg?.supportsVision !== undefined ? { supportsVision: primaryCfg.supportsVision } : {}),
      ...(primaryCfg?.supportsTools !== undefined ? { supportsTools: primaryCfg.supportsTools } : {}),
      ...(draft.timeoutMs.trim() && Number.isFinite(timeoutMs) ? { timeoutMs } : {}),
      headers: parseHeadersText(draft.headersText),
    },
    savedLabel: draft.label.trim() || draft.id,
    shouldSwitchToEdit: mode === 'add',
    selectedKey,
  };
}

export function useModelsSectionState(state: ConfigState) {
  const { t, loadConfig, localModelFromWorkbench, refreshProviderCount } = state;
  const api = useLocalModelSection({
    t,
    onProvidersChanged: () => {
      loadConfig();
      refreshProviderCount();
    },
    fromWorkbench: localModelFromWorkbench,
  });
  const {
    locale,
    bridgeReady,
    loading,
    loadError,
    providers,
    addButtonRef,
    savedForWorkbench,
    setSavedForWorkbench,
    probeText,
    probing,
    hasProbed,
    candidates,
    chatCandidates,
    vectorCandidates,
    capabilityText,
    probeFailures,
    hasProbeBridge,
    remove,
    load,
    runProbe,
    useCandidate,
  } = api;

  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<LocalProviderTestResult | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const draftCtl = useModelsSectionDraft({
    providers,
    loading,
    runProbe,
    resetTestResult: () => setTestResult(null),
    resetActionError: () => setActionError(null),
  });
  const {
    selectedKey,
    setSelectedKey,
    mode,
    setMode,
    draft,
    expandedModel,
    setExpandedModel,
    newModelInput,
    setNewModelInput,
    showApiKey,
    setShowApiKey,
    showConnAdvanced,
    setShowConnAdvanced,
    copiedModelId,
    setCopiedModelId,
    selectProvider,
    openTemplatePicker,
    openProbeView,
    returnToSelectedProvider,
    applyPreset,
    patchDraft,
    patchModelConfig,
    addModelToList,
    removeModelFromList,
    importDiscoveredModels,
    copyModelId,
  } = draftCtl;

  async function handleTestConnection(): Promise<void> {
    setTesting(true);
    setTestResult(null);
    setActionError(null);
    try {
      const res = await localAgentApi.testProvider({
        id: mode === 'edit' ? draft.id : undefined,
        baseUrl: draft.baseUrl.trim() || undefined,
        apiKey: draft.apiKey.trim() || undefined,
        apiFormat: draft.apiFormat,
        headers: parseHeadersText(draft.headersText),
      });
      setTestResult(res);
    } catch (err) {
      setTestResult({
        ok: false,
        latencyMs: 0,
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setTesting(false);
    }
  }

  async function handleSave(event: FormEvent): Promise<void> {
    event.preventDefault();
    const active = mode === 'edit' ? providers.find((p) => p.id === selectedKey) : undefined;
    const payload = buildSavePayload({ draft, active, mode, selectedKey, t });
    if (!payload.ok) {
      setActionError(payload.error);
      return;
    }

    setSaving(true);
    setActionError(null);
    setNotice(null);
    try {
      const res = await localAgentApi.saveProvider({ id: payload.id, config: payload.config });
      if (!res.saved) {
        setActionError(t('cfg.localModel.saveRejected'));
        return;
      }
      setNotice(t('cfg.localModel.saved', payload.savedLabel));
      await load();
      loadConfig();
      refreshProviderCount();
      if (payload.shouldSwitchToEdit) {
        setMode('edit');
        setSelectedKey(payload.selectedKey);
      }
      if (localModelFromWorkbench) setSavedForWorkbench(true);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : t('cfg.localModel.saveError'));
    } finally {
      setSaving(false);
    }
  }

  const isAddingMode = mode === 'add';
  const activeProvider = mode === 'edit' ? (providers.find((p) => p.id === selectedKey) ?? null) : null;
  const currentUrlForKind = isAddingMode ? draft.baseUrl : (draft.baseUrl || activeProvider?.baseUrlMasked);
  const isLocal = isLocalEndpoint(currentUrlForKind);
  const plaintextWarn = plaintextWarningText(locale);
  const keyMasked = Boolean(activeProvider?.apiKeyMasked);
  const navGroups = buildProviderNavGroups(providers, t);
  const cloudPresets = PROVIDER_PRESETS.filter((p) => p.group === 'cloud');
  const localPresets = PROVIDER_PRESETS.filter((p) => p.group === 'local');

  return {
    t,
    locale,
    localModelFromWorkbench,
    bridgeReady,
    loading,
    loadError,
    providers,
    addButtonRef,
    savedForWorkbench,
    setSavedForWorkbench,
    probeText,
    probing,
    hasProbed,
    candidates,
    chatCandidates,
    vectorCandidates,
    capabilityText,
    probeFailures,
    hasProbeBridge,
    remove,
    load,
    runProbe,
    useCandidate,
    selectedKey,
    mode,
    draft,
    expandedModel,
    setExpandedModel,
    newModelInput,
    setNewModelInput,
    showApiKey,
    setShowApiKey,
    showConnAdvanced,
    setShowConnAdvanced,
    copiedModelId,
    setCopiedModelId,
    saving,
    testing,
    testResult,
    notice,
    actionError,
    selectProvider,
    openTemplatePicker,
    openProbeView,
    returnToSelectedProvider,
    applyPreset,
    patchDraft,
    patchModelConfig,
    addModelToList,
    removeModelFromList,
    importDiscoveredModels,
    copyModelId,
    handleTestConnection,
    handleSave,
    isAddingMode,
    activeProvider,
    isLocal,
    plaintextWarn,
    keyMasked,
    navGroups,
    cloudPresets,
    localPresets,
  };
}

export type ModelsSectionController = ReturnType<typeof useModelsSectionState>;
