/**
 * R32 refs #8 + Wave 42 DESK-4：模型选择器的分组 / 可用性 / 混合模型纯函数（无 IPC、无 React）。
 *
 * 数据契约（types.ts LocalProviderView）：
 *  - `id` / `label` / `model`：供应商标识、展示名、主模型；`enabled` 决定是否可用。
 *  - `models?` / `modelConfigs?`：该供应商声明的其它模型名与模型级配置。
 *  - DESK-4 解锁次模型：主模型选择值仍为 `provider.id`（兼容存量状态），
 *    次模型选择值为 `providerId/modelName`；main 的 resolveProviderLlm 会按
 *    provider.model / models / modelConfigs 并集解析并把精确目标模型发往端点。
 *  - 混合模型分组由 hybrid-models-ipc 快照驱动：
 *      Enterprise Cloud Relay（`__relay__` + `__relay_model__|<provider/model>`）
 *      Local On-Device · Zero-Egress（本机已配置 provider）
 *      Discovered Local Models（`__discovered__|<id>|<baseUrl>|<model>` 一键注册）
 */
import type { LocalProviderView } from './types';
import type {
  HybridConfiguredLocalModel,
  HybridDiscoveredLocalModel,
  HybridModelsSnapshot,
} from './hybrid-models-api';

export type ModelPickerReasonCode =
  | 'provider-disabled'
  | 'missing-enabled'
  | 'missing-id'
  | 'missing-model'
  | 'missing-primary-model'
  | 'model-unavailable'
  | 'current-unavailable'
  | 'relay-offline'
  | 'embedding-only'
  | 'discovered-invalid';

export type ModelPickerLocale = 'zh' | 'en';

export interface ModelPickerGroupItem {
  /** React key，稳定且同组内唯一。 */
  key: string;
  /** 传给 onModelChange 的值：主模型 provider.id；次模型 `${providerId}/${model}`；不可用为空串。 */
  value: string;
  /** 模型名（主模型或候选名）。 */
  label: string;
  providerId: string;
  providerLabel: string;
  /** 是否为 provider.model 主模型。 */
  primary: boolean;
  available: boolean;
  selected: boolean;
  reason?: ModelPickerReasonCode;
  reasonText?: string;
  capabilityBadges?: string[];
  latencyMs?: number;
  contextWindow?: number;
}

export interface ModelPickerGroup {
  /** React key：`provider:${id}` / `label:${label}` / `current:${model}`。 */
  key: string;
  /** 分组展示名（provider.label 或 provider.id）。 */
  label: string;
  providerId: string;
  enabled: boolean;
  reason?: ModelPickerReasonCode;
  reasonText?: string;
  items: ModelPickerGroupItem[];
}

export type HybridPickerSectionKey = 'enterprise' | 'local' | 'discovered';

export interface HybridPickerOption {
  key: string;
  /** 传给 onModelChange 的选择值；不可用时为空串。 */
  value: string;
  label: string;
  sublabel?: string;
  providerId?: string;
  providerLabel?: string;
  selected: boolean;
  available: boolean;
  reason?: ModelPickerReasonCode;
  reasonText?: string;
  /** 能力 / 来源徽标（已按 locale 本地化）。 */
  badges: string[];
  latencyMs?: number;
  primary?: boolean;
  kind: 'relay-default' | 'relay-model' | 'local' | 'discovered';
  searchText: string;
  discovered?: HybridDiscoveredLocalModel;
}

export interface HybridPickerSection {
  key: HybridPickerSectionKey;
  title: string;
  subtitle?: string;
  options: HybridPickerOption[];
}

export interface BuildHybridPickerInput {
  models: readonly LocalProviderView[];
  currentModel: LocalProviderView | string | null | undefined;
  relayReady: boolean;
  locale?: ModelPickerLocale;
  hybrid?: HybridModelsSnapshot | null;
  /** 企业默认中继选项文案（由调用方按现有 text 键传入）。 */
  relayDefaultLabel?: string;
}

export const RELAY_MODEL_VALUE = '__relay__';
export const RELAY_MODEL_PREFIX = '__relay_model__|';
export const DISCOVERED_MODEL_PREFIX = '__discovered__|';

export function relayModelValue(id: string): string {
  return `${RELAY_MODEL_PREFIX}${clean(id)}`;
}

export function isRelayModelValue(value: unknown): boolean {
  const raw = clean(value);
  return raw === RELAY_MODEL_VALUE || raw.startsWith(RELAY_MODEL_PREFIX);
}

export function relayModelIdFromValue(value: unknown): string {
  const raw = clean(value);
  if (raw.startsWith(RELAY_MODEL_PREFIX)) return raw.slice(RELAY_MODEL_PREFIX.length);
  return raw === RELAY_MODEL_VALUE ? RELAY_MODEL_VALUE : '';
}

export function discoveredModelValue(candidate: {
  providerId?: string;
  id?: string;
  baseUrl: string;
  model: string;
}): string {
  const providerId = clean(candidate.providerId) || clean(candidate.id);
  return `${DISCOVERED_MODEL_PREFIX}${encodeURIComponent(providerId)}|${encodeURIComponent(clean(candidate.baseUrl))}|${encodeURIComponent(clean(candidate.model))}`;
}

export function parseDiscoveredModelValue(
  value: unknown,
): { providerId: string; baseUrl: string; model: string } | null {
  const raw = clean(value);
  if (!raw.startsWith(DISCOVERED_MODEL_PREFIX)) return null;
  const payload = raw.slice(DISCOVERED_MODEL_PREFIX.length);
  const parts = payload.split('|');
  if (parts.length !== 3) return null;
  try {
    const providerId = decodeURIComponent(parts[0]).trim().slice(0, 128);
    const baseUrl = decodeURIComponent(parts[1]).trim().slice(0, 400);
    const model = decodeURIComponent(parts[2]).trim().slice(0, 200);
    if (!providerId || !baseUrl || !model) return null;
    if (!/^https?:\/\//i.test(baseUrl)) return null;
    return { providerId, baseUrl, model };
  } catch {
    return null;
  }
}

export function isHybridSpecialValue(value: unknown): boolean {
  const raw = clean(value);
  return isRelayModelValue(raw) || raw.startsWith(DISCOVERED_MODEL_PREFIX);
}

const REASON_TEXT: Record<ModelPickerReasonCode, Record<ModelPickerLocale, string>> = {
  'provider-disabled': { zh: '供应商已禁用', en: 'Provider disabled' },
  'missing-enabled': { zh: '供应商状态缺失', en: 'Provider status missing' },
  'missing-id': { zh: '供应商标识缺失', en: 'Provider id missing' },
  'missing-model': { zh: '模型未配置', en: 'Model not configured' },
  'missing-primary-model': { zh: '主模型未配置', en: 'Primary model not configured' },
  'model-unavailable': { zh: '模型不可用', en: 'Model unavailable' },
  'current-unavailable': { zh: '当前模型不可用', en: 'Current model unavailable' },
  'relay-offline': { zh: '中台未连接或未登录', en: 'Enterprise relay offline' },
  'embedding-only': { zh: '仅向量 / 重排模型，不支持对话', en: 'Embedding/rerank model — chat unavailable' },
  'discovered-invalid': { zh: '探测结果缺少可注册字段', en: 'Discovered entry missing fields' },
};

export function modelPickerReasonText(
  reason: ModelPickerReasonCode | undefined,
  locale: ModelPickerLocale = 'zh',
): string | undefined {
  return reason ? (REASON_TEXT[reason]?.[locale] ?? REASON_TEXT[reason].zh) : undefined;
}

function clean(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function cleanLimit(value: unknown, max: number): string {
  return clean(value).slice(0, max);
}

/** provider.model → provider.models → modelConfigs keys，去重保序。 */
function modelNamesOf(provider: LocalProviderView): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (raw: unknown): void => {
    const name = clean(raw);
    if (!name || seen.has(name)) return;
    seen.add(name);
    out.push(name);
  };
  add(provider?.model);
  if (Array.isArray(provider?.models)) {
    for (const item of provider.models) add(item);
  }
  if (provider?.modelConfigs && typeof provider.modelConfigs === 'object') {
    for (const key of Object.keys(provider.modelConfigs)) add(key);
  }
  return out;
}

function providerIdentityOf(provider: LocalProviderView): { id: string; label: string; key: string } {
  const id = clean(provider?.id);
  const name = clean(provider?.label);
  return {
    id,
    label: name || id || '—',
    key: id ? `provider:${id}` : name ? `label:${name}` : 'provider:unknown',
  };
}

function currentKeyOf(currentModel: LocalProviderView | string | null | undefined): string {
  if (typeof currentModel === 'string') return clean(currentModel);
  if (currentModel && typeof currentModel === 'object') return clean(currentModel.id) || clean(currentModel.model);
  return '';
}

function capabilityBadges(
  capability: { supportsVision?: boolean; supportsTools?: boolean; contextWindow?: number },
  locale: ModelPickerLocale,
  extra: string[] = [],
): string[] {
  const out: string[] = [...extra];
  if (capability.supportsVision) out.push(locale === 'zh' ? '视觉' : 'Vision');
  if (capability.supportsTools) out.push(locale === 'zh' ? '工具' : 'Tools');
  if (typeof capability.contextWindow === 'number' && Number.isFinite(capability.contextWindow) && capability.contextWindow > 0) {
    const ctx = Math.round(capability.contextWindow);
    out.push(ctx >= 1000 ? `${Math.round(ctx / 1000)}k ctx` : `${ctx} ctx`);
  }
  return out;
}

function localCapabilityOf(
  provider: LocalProviderView,
  modelName: string,
  hybridConfigured?: HybridConfiguredLocalModel,
): { supportsVision: boolean; supportsTools: boolean; contextWindow?: number } {
  const configs = provider?.modelConfigs;
  const modelConfig = configs && typeof configs === 'object'
    ? (configs as Record<string, { supportsVision?: boolean; supportsTools?: boolean; contextWindow?: number }>)[modelName]
    : undefined;
  const supportsVision = typeof modelConfig?.supportsVision === 'boolean'
    ? modelConfig.supportsVision
    : typeof provider?.supportsVision === 'boolean'
      ? provider.supportsVision
      : hybridConfigured?.supportsVision === true;
  const supportsTools = typeof modelConfig?.supportsTools === 'boolean'
    ? modelConfig.supportsTools
    : typeof provider?.supportsTools === 'boolean'
      ? provider.supportsTools
      : hybridConfigured?.supportsTools === true;
  const contextWindow = typeof modelConfig?.contextWindow === 'number'
    ? modelConfig.contextWindow
    : typeof provider?.contextWindow === 'number'
      ? provider.contextWindow
      : hybridConfigured?.contextWindow;
  return { supportsVision, supportsTools, contextWindow };
}

/**
 * 按供应商分组列出模型候选并标注可用性。
 *  - `currentModel` 接受当前选中的 provider.id、`providerId/modelName`、LocalProviderView 或 null；
 *    当前模型不在列表中的旧值会追加「当前模型不可用」分组，保留可见与选中态。
 *  - DESK-4：已启用且字段完整的供应商下，**任意**已声明次模型均可选（值 `providerId/modelName`），
 *    不再被「仅支持供应商主模型」锁定。
 */
export function modelPickerGroups(
  models: readonly LocalProviderView[],
  currentModel: LocalProviderView | string | null | undefined,
  locale: ModelPickerLocale = 'zh',
): ModelPickerGroup[] {
  const groups: ModelPickerGroup[] = [];
  if (!Array.isArray(models)) return groups;
  const currentKey = currentKeyOf(currentModel);
  const matchedKeys = new Set<string>();

  for (const provider of models) {
    if (!provider || typeof provider !== 'object') continue;
    const identity = providerIdentityOf(provider);
    const enabledFlag = provider.enabled;
    const providerReason: ModelPickerReasonCode | undefined = enabledFlag === false
      ? 'provider-disabled'
      : enabledFlag !== true ? 'missing-enabled' : undefined;
    const names = modelNamesOf(provider);
    const primary = clean(provider.model);
    const items: ModelPickerGroupItem[] = [];

    if (names.length === 0) {
      items.push({
        key: `${identity.key}:missing`,
        value: '',
        label: '—',
        providerId: identity.id,
        providerLabel: identity.label,
        primary: false,
        available: false,
        selected: identity.id !== '' && identity.id === currentKey,
        reason: 'missing-model',
        reasonText: modelPickerReasonText('missing-model', locale),
      });
    } else {
      for (const name of names) {
        const isPrimary = name === primary;
        const reason: ModelPickerReasonCode | undefined = providerReason
          ?? (identity.id === '' ? 'missing-id' : undefined)
          ?? (primary === '' ? 'missing-primary-model' : undefined);
        const available = reason === undefined && identity.id !== '';
        const value = available ? (isPrimary ? identity.id : `${identity.id}/${name}`) : '';
        const secondaryValue = `${identity.id}/${name}`;
        const selected = available
          ? currentKey === secondaryValue || (isPrimary && currentKey === identity.id)
          : identity.id !== '' && identity.id === currentKey && isPrimary;
        if (selected) matchedKeys.add(currentKey);
        if (available) matchedKeys.add(value);
        items.push({
          key: `${identity.key}:${name}`,
          value,
          label: name,
          providerId: identity.id,
          providerLabel: identity.label,
          primary: isPrimary,
          available,
          selected,
          reason,
          reasonText: modelPickerReasonText(reason, locale),
        });
      }
    }

    groups.push({
      key: identity.key,
      label: identity.label,
      providerId: identity.id,
      enabled: enabledFlag === true,
      reason: providerReason,
      reasonText: modelPickerReasonText(providerReason, locale),
      items,
    });
  }

  // 当前模型不在列表里也必须保留可见（标不可用），否则用户看不到「已选但已失效」的事实。
  const skipCurrentGroup = !currentKey
    || currentKey === RELAY_MODEL_VALUE
    || isHybridSpecialValue(currentKey)
    || matchedKeys.has(currentKey);
  if (!skipCurrentGroup) {
    const view = typeof currentModel === 'object' && currentModel ? currentModel : null;
    const label = clean(view?.label) || currentKey;
    const modelName = clean(view?.model) || currentKey;
    groups.push({
      key: `current:${currentKey}`,
      label,
      providerId: currentKey,
      enabled: false,
      reason: 'current-unavailable',
      reasonText: modelPickerReasonText('current-unavailable', locale),
      items: [{
        key: `current:${currentKey}:${modelName}`,
        value: '',
        label: modelName,
        providerId: currentKey,
        providerLabel: label,
        primary: false,
        available: false,
        selected: true,
        reason: 'current-unavailable',
        reasonText: modelPickerReasonText('current-unavailable', locale),
      }],
    });
  }

  return groups;
}

function sectionCopy(section: HybridPickerSectionKey, locale: ModelPickerLocale): { title: string; subtitle?: string } {
  if (section === 'enterprise') {
    return locale === 'zh'
      ? { title: '企业云端中继', subtitle: '连接中台 Provider，能力由中台路由与配额管控' }
      : { title: 'Enterprise Cloud Relay', subtitle: 'Routed through Enterprise Provider with central policy' };
  }
  if (section === 'local') {
    return locale === 'zh'
      ? { title: '本机直连 · 零出域', subtitle: 'Ollama / LM Studio / llama.cpp / vLLM — 数据不出本机' }
      : { title: 'Local On-Device · Zero-Egress', subtitle: 'Ollama / LM Studio / llama.cpp / vLLM — no data leaves this machine' };
  }
  return locale === 'zh'
    ? { title: '已探测到的本机模型', subtitle: 'Live probe 发现，选择后自动注册为本地 Provider' }
    : { title: 'Discovered Local Models', subtitle: 'Found by live probe — selecting registers a local provider' };
}

/** 构造分组后的混合模型选择器数据（纯函数，ModelPicker 直接渲染）。 */
export function buildHybridPickerSections(input: BuildHybridPickerInput): HybridPickerSection[] {
  const locale: ModelPickerLocale = input?.locale === 'en' ? 'en' : 'zh';
  const currentKey = currentKeyOf(input?.currentModel);
  const relayReady = input?.relayReady === true;
  const hybrid = input?.hybrid ?? null;
  const configuredHybrid = new Map<string, HybridConfiguredLocalModel>();
  for (const entry of hybrid?.localConfigured ?? []) {
    if (entry?.id) configuredHybrid.set(entry.id, entry);
  }

  const sections: HybridPickerSection[] = [];

  // 1) Enterprise Cloud Relay：默认中继 + 中台只读模型清单。
  const enterpriseOptions: HybridPickerOption[] = [];
  const relayDefaultSelected = currentKey === RELAY_MODEL_VALUE;
  if (relayReady || relayDefaultSelected) {
    const label = clean(input?.relayDefaultLabel) || (
      locale === 'zh' ? '中台默认路由（__relay__）' : 'Enterprise default relay (__relay__)'
    );
    const reason: ModelPickerReasonCode | undefined = relayReady ? undefined : 'relay-offline';
    enterpriseOptions.push({
      key: 'relay:__relay__',
      value: relayReady ? RELAY_MODEL_VALUE : '',
      label,
      sublabel: locale === 'zh' ? '企业云端中继' : 'Enterprise Cloud Relay',
      providerId: '__relay__',
      providerLabel: locale === 'zh' ? '企业云端中继' : 'Enterprise Cloud Relay',
      selected: relayDefaultSelected,
      available: relayReady,
      reason,
      reasonText: modelPickerReasonText(reason, locale),
      badges: ['Relay'],
      kind: 'relay-default',
      searchText: `${label} __relay__ relay 企业 云端 中继 enterprise cloud`.toLowerCase(),
    });
  }
  for (const model of hybrid?.enterpriseRelayModels ?? []) {
    const id = cleanLimit(model?.id, 220);
    if (!id) continue;
    const value = relayModelValue(id);
    const label = cleanLimit(model?.label, 200) || id;
    const providerLabel = cleanLimit(model?.provider, 64) || id.split('/')[0] || 'Enterprise';
    const selected = currentKey === value || currentKey === id;
    const reason: ModelPickerReasonCode | undefined = relayReady ? undefined : 'relay-offline';
    const badges = capabilityBadges({
      supportsVision: model?.supportsVision === true,
      supportsTools: model?.supportsTools === true,
      contextWindow: model?.contextWindow,
    }, locale, [locale === 'zh' ? '云端' : 'Cloud']);
    enterpriseOptions.push({
      key: `relay:${id}`,
      value: relayReady ? value : '',
      label,
      sublabel: id,
      providerId: cleanLimit(model?.provider, 64),
      providerLabel,
      selected,
      available: relayReady,
      reason,
      reasonText: modelPickerReasonText(reason, locale),
      badges,
      kind: 'relay-model',
      searchText: `${label} ${id} ${providerLabel} ${badges.join(' ')} enterprise relay cloud 企业 云端 中继`.toLowerCase(),
    });
  }
  if (enterpriseOptions.length > 0) {
    sections.push({
      key: 'enterprise',
      ...sectionCopy('enterprise', locale),
      options: enterpriseOptions,
    });
  }

  // 2) Local On-Device · Zero-Egress：已配置 provider 的全部模型（含次模型解锁）。
  const localOptions: HybridPickerOption[] = [];
  const localGroups = modelPickerGroups(input?.models ?? [], input?.currentModel, locale);
  const providerById = new Map<string, LocalProviderView>();
  for (const provider of input?.models ?? []) {
    const id = clean(provider?.id);
    if (id) providerById.set(id, provider);
  }
  for (const group of localGroups) {
    const provider = providerById.get(group.providerId);
    for (const item of group.items) {
      const hybridEntry = configuredHybrid.get(`${item.providerId}/${item.label}`)
        ?? configuredHybrid.get(item.providerId);
      const capability = provider
        ? localCapabilityOf(provider, item.label, hybridEntry)
        : {
          supportsVision: hybridEntry?.supportsVision === true,
          supportsTools: hybridEntry?.supportsTools === true,
          contextWindow: hybridEntry?.contextWindow,
        };
      const badges = capabilityBadges(capability, locale, item.primary
        ? [locale === 'zh' ? '主模型' : 'Primary']
        : []);
      localOptions.push({
        key: `local:${group.key}:${item.label}`,
        value: item.value,
        label: item.label,
        sublabel: group.label,
        providerId: item.providerId,
        providerLabel: item.providerLabel,
        selected: item.selected,
        available: item.available,
        reason: item.reason,
        reasonText: item.reasonText,
        badges,
        latencyMs: typeof hybridEntry?.latencyMs === 'number' && Number.isFinite(hybridEntry.latencyMs)
          ? Math.max(1, Math.round(hybridEntry.latencyMs))
          : undefined,
        primary: item.primary,
        kind: 'local',
        searchText: `${item.label} ${group.label} ${item.providerId} ${badges.join(' ')} local zero egress 本机 零出域`.toLowerCase(),
      });
    }
  }
  if (localOptions.length > 0) {
    sections.push({
      key: 'local',
      ...sectionCopy('local', locale),
      options: localOptions,
    });
  }

  // 3) Discovered Local Models：实时探测到的候选（embedding 仅展示不可选）。
  const discoveredOptions: HybridPickerOption[] = [];
  for (const candidate of hybrid?.localDiscovered ?? []) {
    const providerId = cleanLimit(candidate?.providerId || candidate?.id, 128);
    const model = cleanLimit(candidate?.model, 200);
    const baseUrl = cleanLimit(candidate?.baseUrl, 400);
    const sourceLabel = cleanLimit(candidate?.providerLabel, 80) || providerId || 'Local';
    const isValid = !!providerId && !!model && /^https?:\/\//i.test(baseUrl);
    const isEmbedding = candidate?.capability === 'embedding';
    const reason: ModelPickerReasonCode | undefined = !isValid
      ? 'discovered-invalid'
      : isEmbedding ? 'embedding-only' : undefined;
    const available = reason === undefined;
    const value = available
      ? discoveredModelValue({ providerId, baseUrl, model })
      : '';
    const badges = capabilityBadges({
      supportsVision: candidate?.supportsVision === true,
      supportsTools: candidate?.supportsTools === true,
      contextWindow: candidate?.contextWindow,
    }, locale, [
      sourceLabel,
      ...(isEmbedding ? [locale === 'zh' ? '向量' : 'Embedding'] : []),
    ]);
    discoveredOptions.push({
      key: `discovered:${providerId}:${baseUrl}:${model}`,
      value,
      label: model || '—',
      sublabel: sourceLabel,
      providerId,
      providerLabel: sourceLabel,
      selected: available && currentKey === value,
      available,
      reason,
      reasonText: modelPickerReasonText(reason, locale),
      badges,
      latencyMs: typeof candidate?.latencyMs === 'number' && Number.isFinite(candidate.latencyMs)
        ? Math.max(1, Math.round(candidate.latencyMs))
        : undefined,
      kind: 'discovered',
      searchText: `${model} ${sourceLabel} ${candidate?.source ?? ''} ${badges.join(' ')} discovered local 探测`.toLowerCase(),
      discovered: candidate,
    });
  }
  if (discoveredOptions.length > 0) {
    sections.push({
      key: 'discovered',
      ...sectionCopy('discovered', locale),
      options: discoveredOptions,
    });
  }

  return sections;
}

/** 搜索框过滤：大小写不敏感，命中 label / provider / 能力徽标 / section 标题。 */
export function filterHybridPickerSections(
  sections: readonly HybridPickerSection[],
  query: string,
): HybridPickerSection[] {
  const needle = clean(query).toLowerCase();
  if (!needle) return [...sections];
  const out: HybridPickerSection[] = [];
  for (const section of sections) {
    const sectionHit = `${section.title} ${section.subtitle ?? ''}`.toLowerCase().includes(needle);
    const matched = sectionHit
      ? [...section.options]
      : section.options.filter((option) => option.searchText.includes(needle)
        || option.label.toLowerCase().includes(needle)
        || (option.sublabel ?? '').toLowerCase().includes(needle));
    if (matched.length > 0) out.push({ ...section, options: matched });
  }
  return out;
}

export function flattenHybridPickerOptions(sections: readonly HybridPickerSection[]): HybridPickerOption[] {
  return sections.flatMap((section) => section.options);
}