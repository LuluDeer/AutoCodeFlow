import { useEffect, useState } from 'react';
import type {
  LocalModelConfig,
  LocalProviderView,
  ProviderApiFormat,
} from '../../local-agent/types';
import { nextProviderId } from '../config/local-model-form';
import {
  BUILTIN_REASONING_VALUES,
  REASONING_EFFORT_OPTIONS,
  isLocalEndpoint,
  type ProviderPreset,
} from './provider-presets';
import type { ConfigState } from './use-config-state';

export type DetailMode = 'edit' | 'picker' | 'add' | 'probe';

export interface ModelDraft {
  contextWindow: string;
  maxTokens: string;
  temperature: string;
  reasoningEffort: string;
  thinkingBudget: string;
  supportsVision: boolean;
  supportsTools: boolean;
  supportsJsonSchema: boolean;
  supportsWebSearch: boolean;
}

export interface ProviderDraft {
  id: string;
  label: string;
  baseUrl: string;
  apiFormat: ProviderApiFormat;
  apiKey: string;
  model: string;
  models: string[];
  modelConfigs: Record<string, ModelDraft>;
  timeoutMs: string;
  headersText: string;
}

export interface ProviderNavGroup {
  id: 'cloud' | 'local';
  label: string;
  items: LocalProviderView[];
}

export function defaultModelDraft(overrides?: Partial<LocalModelConfig>): ModelDraft {
  return {
    contextWindow: overrides?.contextWindow ? String(overrides.contextWindow) : '131072',
    maxTokens: overrides?.maxTokens ? String(overrides.maxTokens) : '8192',
    temperature: overrides?.temperature !== undefined ? String(overrides.temperature) : '',
    reasoningEffort: overrides?.reasoningEffort ?? 'off',
    thinkingBudget: overrides?.thinkingBudget ? String(overrides.thinkingBudget) : '',
    supportsVision: overrides?.supportsVision === true,
    supportsTools: overrides?.supportsTools !== false,
    supportsJsonSchema: overrides?.supportsJsonSchema === true,
    supportsWebSearch: overrides?.supportsWebSearch === true,
  };
}

export function serializeModelDraft(draft: ModelDraft): LocalModelConfig {
  const out: LocalModelConfig = {
    reasoningEffort: draft.reasoningEffort.trim() || 'off',
    supportsVision: draft.supportsVision,
    supportsTools: draft.supportsTools,
    supportsJsonSchema: draft.supportsJsonSchema,
    supportsWebSearch: draft.supportsWebSearch,
  };
  const cw = Number(draft.contextWindow);
  if (draft.contextWindow.trim() && Number.isFinite(cw) && cw >= 1024) out.contextWindow = Math.floor(cw);
  const mt = Number(draft.maxTokens);
  if (draft.maxTokens.trim() && Number.isFinite(mt) && mt >= 1) out.maxTokens = Math.floor(mt);
  const temp = Number(draft.temperature);
  if (draft.temperature.trim() && Number.isFinite(temp) && temp >= 0 && temp <= 2) out.temperature = temp;
  const tb = Number(draft.thinkingBudget);
  if (draft.thinkingBudget.trim() && Number.isFinite(tb) && tb >= 1) out.thinkingBudget = Math.floor(tb);
  return out;
}

export function headersToText(headers?: Record<string, string>): string {
  if (!headers) return '';
  return Object.entries(headers).map(([k, v]) => `${k}: ${v}`).join('\n');
}

export function parseHeadersText(text: string): Record<string, string> | undefined {
  const out: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const idx = line.indexOf(':');
    if (idx <= 0) continue;
    const key = line.slice(0, idx).trim();
    const val = line.slice(idx + 1).trim();
    if (key && val && /^[A-Za-z0-9-]+$/.test(key)) out[key] = val;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

export function draftFromView(view: LocalProviderView): ProviderDraft {
  const models = Array.isArray(view.models) && view.models.length > 0
    ? view.models
    : (view.model ? [view.model] : []);
  const modelConfigs: Record<string, ModelDraft> = {};
  for (const m of models) {
    const saved = view.modelConfigs?.[m];
    if (saved) {
      modelConfigs[m] = defaultModelDraft(saved);
    } else if (m === view.model) {
      // 兼容旧版未拆模型级配置的数据：仅回落到主模型
      modelConfigs[m] = defaultModelDraft({
        contextWindow: view.contextWindow,
        maxTokens: view.maxTokens,
        temperature: view.temperature,
        reasoningEffort: view.reasoningEffort,
        supportsVision: view.supportsVision,
        supportsTools: view.supportsTools,
      });
    } else {
      modelConfigs[m] = defaultModelDraft();
    }
  }
  return {
    id: view.id,
    label: view.label,
    baseUrl: '',
    apiFormat: view.apiFormat ?? 'openai-completions',
    apiKey: '',
    model: view.model,
    models,
    modelConfigs,
    timeoutMs: view.timeoutMs ? String(view.timeoutMs) : '',
    headersText: headersToText(view.headers),
  };
}

export function draftFromPreset(preset: ProviderPreset | null, existingIds: string[]): ProviderDraft {
  const id = nextProviderId(existingIds);
  if (!preset) {
    return {
      id,
      label: '',
      baseUrl: '',
      apiFormat: 'openai-completions',
      apiKey: '',
      model: '',
      models: [],
      modelConfigs: {},
      timeoutMs: '60000',
      headersText: '',
    };
  }
  const modelConfigs: Record<string, ModelDraft> = {};
  for (const m of preset.models) {
    modelConfigs[m] = defaultModelDraft(preset.modelConfigs[m]);
  }
  return {
    id,
    label: preset.label,
    baseUrl: preset.baseUrl,
    apiFormat: preset.apiFormat,
    apiKey: '',
    model: preset.defaultModel,
    models: [...preset.models],
    modelConfigs,
    timeoutMs: preset.group === 'local' ? '120000' : '60000',
    headersText: '',
  };
}

export function formatReasoningLabel(t: ConfigState['t'], effort?: string): string {
  if (!effort || effort === 'off') return '';
  const match = REASONING_EFFORT_OPTIONS.find((item) => item.value === effort);
  return match ? t(match.labelKey) : effort;
}

export function isCustomReasoningEffort(effort: string): boolean {
  return Boolean(effort && !BUILTIN_REASONING_VALUES.has(effort));
}

export function buildProviderNavGroups(
  providers: LocalProviderView[],
  t: ConfigState['t'],
): ProviderNavGroup[] {
  const groups: ProviderNavGroup[] = [
    { id: 'cloud', label: t('settings.models.groupCloud'), items: providers.filter((p) => !isLocalEndpoint(p.baseUrlMasked)) },
    { id: 'local', label: t('settings.models.groupLocal'), items: providers.filter((p) => isLocalEndpoint(p.baseUrlMasked)) },
  ];
  return groups.filter((group) => group.items.length > 0);
}

export function useModelsSectionDraft({
  providers,
  loading,
  runProbe,
  resetTestResult,
  resetActionError,
}: {
  providers: LocalProviderView[];
  loading: boolean;
  runProbe: () => Promise<unknown>;
  resetTestResult: () => void;
  resetActionError: () => void;
}) {
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [mode, setMode] = useState<DetailMode>('edit');
  const [initialized, setInitialized] = useState(false);
  const [draft, setDraft] = useState<ProviderDraft>(() => draftFromPreset(null, []));
  const [expandedModel, setExpandedModel] = useState<string | null>(null);
  const [newModelInput, setNewModelInput] = useState('');
  const [showApiKey, setShowApiKey] = useState(false);
  const [showConnAdvanced, setShowConnAdvanced] = useState(false);
  const [copiedModelId, setCopiedModelId] = useState<string | null>(null);

  useEffect(() => {
    if (loading) return;
    if (mode !== 'edit') return;
    if (providers.length > 0) {
      const stillExists = providers.some((p) => p.id === selectedKey);
      if (!initialized || !stillExists) {
        const target = stillExists ? providers.find((p) => p.id === selectedKey)! : providers[0];
        const next = draftFromView(target);
        setSelectedKey(target.id);
        setDraft(next);
        setExpandedModel(next.model || next.models[0] || null);
        setInitialized(true);
      }
    } else if (initialized) {
      setMode('picker');
    }
  }, [loading, providers, mode, selectedKey, initialized]);

  function selectProvider(provider: LocalProviderView): void {
    const next = draftFromView(provider);
    setMode('edit');
    setSelectedKey(provider.id);
    setDraft(next);
    setExpandedModel(next.model || next.models[0] || null);
    setNewModelInput('');
    setShowApiKey(false);
    resetTestResult();
    resetActionError();
  }

  function openTemplatePicker(): void {
    setMode('picker');
    resetTestResult();
    resetActionError();
  }

  function openProbeView(): void {
    setMode('probe');
    resetTestResult();
    void runProbe();
  }

  function returnToSelectedProvider(): void {
    if (providers.length > 0) {
      const target = providers.find((p) => p.id === selectedKey) ?? providers[0];
      selectProvider(target);
    } else {
      setMode('picker');
    }
  }

  function applyPreset(preset: ProviderPreset | null): void {
    const next = draftFromPreset(preset, providers.map((p) => p.id));
    setMode('add');
    setDraft(next);
    setExpandedModel(next.model || next.models[0] || null);
    setNewModelInput('');
    setShowApiKey(false);
    resetTestResult();
    resetActionError();
  }

  function patchDraft<K extends keyof ProviderDraft>(key: K, value: ProviderDraft[K]): void {
    setDraft((prev) => ({ ...prev, [key]: value }));
    resetActionError();
  }

  function patchModelConfig<K extends keyof ModelDraft>(
    modelId: string,
    key: K,
    value: ModelDraft[K],
  ): void {
    setDraft((prev) => {
      const current = prev.modelConfigs[modelId] ?? defaultModelDraft();
      return {
        ...prev,
        modelConfigs: {
          ...prev.modelConfigs,
          [modelId]: { ...current, [key]: value },
        },
      };
    });
    resetActionError();
  }

  function addModelToList(raw?: string): void {
    const id = (raw ?? newModelInput).trim();
    if (!id) return;
    setDraft((prev) => {
      const nextModels = prev.models.includes(id) ? prev.models : [...prev.models, id];
      const nextConfigs = prev.modelConfigs[id]
        ? prev.modelConfigs
        : { ...prev.modelConfigs, [id]: defaultModelDraft() };
      return {
        ...prev,
        models: nextModels,
        model: prev.model || id,
        modelConfigs: nextConfigs,
      };
    });
    setExpandedModel(id);
    if (!raw) setNewModelInput('');
  }

  function removeModelFromList(target: string): void {
    setDraft((prev) => {
      const nextModels = prev.models.filter((m) => m !== target);
      const nextPrimary = prev.model === target ? (nextModels[0] ?? '') : prev.model;
      const nextConfigs = { ...prev.modelConfigs };
      delete nextConfigs[target];
      return { ...prev, models: nextModels, model: nextPrimary, modelConfigs: nextConfigs };
    });
    if (expandedModel === target) setExpandedModel(null);
  }

  function importDiscoveredModels(models: string[]): void {
    setDraft((prev) => {
      const merged = [...prev.models];
      const nextConfigs = { ...prev.modelConfigs };
      for (const m of models) {
        if (m && !merged.includes(m)) {
          merged.push(m);
          if (!nextConfigs[m]) nextConfigs[m] = defaultModelDraft();
        }
      }
      return {
        ...prev,
        models: merged.slice(0, 64),
        model: prev.model || merged[0] || '',
        modelConfigs: nextConfigs,
      };
    });
  }

  function copyModelId(modelId: string): void {
    if (!modelId || !navigator.clipboard) return;
    void navigator.clipboard.writeText(modelId).then(() => {
      setCopiedModelId(modelId);
      window.setTimeout(() => setCopiedModelId((curr) => (curr === modelId ? null : curr)), 1500);
    }).catch(() => undefined);
  }

  return {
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
  };
}
