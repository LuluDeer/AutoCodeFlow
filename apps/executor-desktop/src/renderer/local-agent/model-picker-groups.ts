/**
 * R32 refs #8：模型选择器的供应商分组与可用性标注（纯函数，无 IPC / 无 React 依赖）。
 *
 * 数据契约（types.ts LocalProviderView）：
 *  - `id` / `label` / `model`：供应商标识、展示名、主模型；`enabled` 决定是否可用。
 *  - `models?` / `modelConfigs?`：该供应商声明的其它模型名与模型级配置。
 *  - 控制器 `model` 状态取 provider.id，创建会话时 IPC 传 `selectedProvider.model`
 *    （主模型）；main 的 resolveProviderLlm 虽支持 `id/model` 查 provider，但请求体
 *    始终发 `provider.model`。因此只有 provider 主模型能经既有 onModelChange 真正切换，
 *    其余候选列为可见但不可用，避免「选了却不生效」的假 UI。
 */
import type { LocalProviderView } from './types';

export type ModelPickerReasonCode =
  | 'provider-disabled'
  | 'missing-enabled'
  | 'missing-id'
  | 'missing-model'
  | 'missing-primary-model'
  | 'model-unavailable'
  | 'current-unavailable';

export type ModelPickerLocale = 'zh' | 'en';

export interface ModelPickerGroupItem {
  /** React key，稳定且同组内唯一。 */
  key: string;
  /** 传给既有 onModelChange 的值（provider.id）；不可用时为空串。 */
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

const REASON_TEXT: Record<ModelPickerReasonCode, Record<ModelPickerLocale, string>> = {
  'provider-disabled': { zh: '供应商已禁用', en: 'Provider disabled' },
  'missing-enabled': { zh: '供应商状态缺失', en: 'Provider status missing' },
  'missing-id': { zh: '供应商标识缺失', en: 'Provider id missing' },
  'missing-model': { zh: '模型未配置', en: 'Model not configured' },
  'missing-primary-model': { zh: '主模型未配置', en: 'Primary model not configured' },
  'model-unavailable': { zh: '仅支持供应商主模型', en: 'Only provider primary model is selectable' },
  'current-unavailable': { zh: '当前模型不可用', en: 'Current model unavailable' },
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

/**
 * 按供应商分组列出模型候选并标注可用性。
 *  - `currentModel` 接受当前选中的 provider.id 字符串、LocalProviderView 或 null；
 *    不在列表中的当前模型会追加一个「当前模型不可用」分组，保留可见与选中态。
 *  - 禁用/缺字段的供应商与模型仅可见、不可选，带稳定 reason 与展示文案。
 */
export function modelPickerGroups(
  models: readonly LocalProviderView[],
  currentModel: LocalProviderView | string | null | undefined,
  locale: ModelPickerLocale = 'zh',
): ModelPickerGroup[] {
  const groups: ModelPickerGroup[] = [];
  if (!Array.isArray(models)) return groups;
  const currentKey = currentKeyOf(currentModel);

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
      for (const [nameIndex, name] of names.entries()) {
        const isPrimary = name === primary;
        const reason: ModelPickerReasonCode | undefined = providerReason
          ?? (identity.id === '' ? 'missing-id' : undefined)
          ?? (primary === '' ? 'missing-primary-model' : isPrimary ? undefined : 'model-unavailable');
        items.push({
          key: `${identity.key}:${name}`,
          value: !reason && identity.id ? identity.id : '',
          label: name,
          providerId: identity.id,
          providerLabel: identity.label,
          primary: isPrimary,
          available: reason === undefined && identity.id !== '',
          selected: identity.id !== '' && identity.id === currentKey
            && (isPrimary || (primary === '' && nameIndex === 0)),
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
  if (currentKey && currentKey !== '__relay__' && !groups.some((g) => g.providerId === currentKey)) {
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
