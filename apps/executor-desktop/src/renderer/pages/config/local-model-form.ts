/**
 * 本地模型配置分区的**纯逻辑**（无 DOM / 无 IPC / 无 React）。
 *
 * 为什么单独一层：设置页这一层的历史缺陷全是「静默变化」——apiKey 留空被当成
 * 空串覆盖存量密钥、温度填 3 被后端悄悄钳到 2、bridge 缺方法直接 TypeError
 * 把整棵树卸掉。这些判据必须能被 node 真执行断言，而不是靠源码文本猜测。
 *
 * 依赖边界：只产出普通对象/字符串，UI 组件负责把它接到 `api.saveProvider`
 * 与 `window.electronAPI.saveConfig`（删除=enabled:false，config:save 是既有通道）。
 */

/** 工作台「去配置本地模型」深链事件名；controller 发，配置页监听。 */
export const LOCAL_MODEL_CONFIG_EVENT = 'acf:open-local-model-config';
const PENDING_KEY = '__acfOpenLocalModelConfigPending';

/** 新建 id 的前缀（与 provider.ts 的 ID_PATTERN 同源，小写字母开头）。 */
const ID_PREFIX = 'local-';

export interface LocalModelFormState {
  id: string;
  label: string;
  baseUrl: string;
  model: string;
  apiKey: string;
  temperature: string;
  maxTokens: string;
  enabled: boolean;
}

export interface LocalSavePayload {
  id: string;
  config: {
    kind: 'openai-compatible';
    baseUrl: string;
    model: string;
    apiKey?: string;
    temperature?: number;
    maxTokens?: number;
  };
}

/** 后端 ConfigStore.setLocalAgentProviders 的逐字段消毒形状（回写必须原样带掩码）。 */
export interface ProviderRecordLike {
  id: string;
  label?: string;
  baseUrl: string;
  model: string;
  apiKeyEnc?: string;
  temperature?: number;
  maxTokens?: number;
  enabled?: boolean;
}

export function emptyLocalModelForm(id = ''): LocalModelFormState {
  return { id, label: '', baseUrl: '', model: '', apiKey: '', temperature: '', maxTokens: '', enabled: true };
}

/**
 * 编辑预填：视图只回 label/model/id（baseUrl 是掩码、temperature/maxTokens 不回），
 * 因此 baseUrl 一律留空让用户输入——绝不把掩码串当成可保存的明文地址。
 */
export function formFromProvider(view: { id: string; label: string; model: string; enabled?: boolean }): LocalModelFormState {
  return {
    id: view.id,
    label: view.label,
    baseUrl: '',
    model: view.model,
    apiKey: '',
    temperature: '',
    maxTokens: '',
    enabled: view.enabled !== false,
  };
}

export function parseOptionalNumber(raw: string): number | null {
  const text = typeof raw === 'string' ? raw.trim() : '';
  if (text === '') return null;
  const n = Number(text);
  return Number.isFinite(n) ? n : null;
}

/** 校验结果用的稳定码；UI 侧映射到 cfg.localModel.validation.* 双语键。 */
export type ValidationCode = 'required' | 'range';

export function validateLocalModelForm(form: LocalModelFormState): Record<string, ValidationCode> {
  const errors: Record<string, ValidationCode> = {};
  if (!form.baseUrl.trim()) errors.baseUrl = 'required';
  if (!form.model.trim()) errors.model = 'required';
  const temperature = parseOptionalNumber(form.temperature);
  if (form.temperature.trim() !== '' && (temperature === null || temperature < 0 || temperature > 2)) errors.temperature = 'range';
  const maxTokens = parseOptionalNumber(form.maxTokens);
  if (form.maxTokens.trim() !== '' && (maxTokens === null || maxTokens < 1 || maxTokens > 128_000)) errors.maxTokens = 'range';
  return errors;
}

/** 掩码语义：已配置密钥的输入框提示「留空保留」；新建提示「可选」。 */
export function apiKeyPlaceholder(apiKeyMasked: boolean): 'keep' | 'new' {
  return apiKeyMasked ? 'keep' : 'new';
}

/**
 * 明文密钥警告文案（zh/en 成对自持）。
 *
 * 不进 i18n.ts：该文件非注释行已顶到 size-caps 棘轮基线满额（1734 行），
 * 新增键必然顶破上限。本模块是纯逻辑层，常量不占 i18n 预算；
 * 由 LocalModelSection 按 getRendererLocale() 选文案，缺 locale 回落 zh。
 */
export const PLAINTEXT_WARNING_TEXT = {
  zh: {
    tag: '密钥明文存储',
    hint: '密钥以明文存储，建议配置系统钥匙串或开启严格加密模式',
  },
  en: {
    tag: 'Key stored in plaintext',
    hint: 'Key is stored in plaintext. Configure a system keychain or enable strict encryption mode.',
  },
} as const;

export function plaintextWarningText(locale: 'zh' | 'en'): { tag: string; hint: string } {
  return locale === 'en' ? PLAINTEXT_WARNING_TEXT.en : PLAINTEXT_WARNING_TEXT.zh;
}

/**
 * 是否显示明文警告：只认主进程布尔 apiKeyPlaintext === true。
 * 空态 / 无 key / 加密 key / 字段缺失 / 真值字符串一律 false —— 不自行推断，
 * 与 preload「只信主进程布尔」同一口径，防止上游污染造成误报或漏报。
 */
export function keyStoredPlaintext(view: unknown): boolean {
  return !!view && typeof view === 'object'
    && (view as { apiKeyPlaintext?: unknown }).apiKeyPlaintext === true;
}

/**
 * 提交载荷：留空的 apiKey **不进 payload**（后端 TOKEN_MASK 保留存量；传空串会
 * 清空密钥，这是本仓反复踩过的静默覆盖）。可选数值只在填了且合法时写入。
 */
export function buildSavePayload(form: LocalModelFormState): LocalSavePayload {
  const config: LocalSavePayload['config'] = {
    kind: 'openai-compatible',
    baseUrl: form.baseUrl.trim(),
    model: form.model.trim(),
  };
  const apiKey = form.apiKey.trim();
  if (apiKey !== '') config.apiKey = apiKey;
  const temperature = parseOptionalNumber(form.temperature);
  if (temperature !== null) config.temperature = temperature;
  const maxTokens = parseOptionalNumber(form.maxTokens);
  if (maxTokens !== null) config.maxTokens = Math.floor(maxTokens);
  return { id: form.id.trim(), config };
}

/** 渲染侧 bridge 守卫（与 api.ts 的 typeof 纪律同口径，缺方法给错误条而非白屏）。 */
export function providerBridgeReady(api: unknown): boolean {
  if (api === null || typeof api !== 'object') return false;
  const record = api as Record<string, unknown>;
  return typeof record.getProviders === 'function' && typeof record.saveProvider === 'function';
}

export function nextProviderId(existingIds: string[]): string {
  const used = new Set(Array.isArray(existingIds) ? existingIds : []);
  let n = 1;
  while (used.has(`${ID_PREFIX}${n}`)) n += 1;
  return `${ID_PREFIX}${n}`;
}

/**
 * 删除 = 停用（IPC 面没有 deleteProvider）：只翻 enabled，baseUrl 明文、
 * apiKeyEnc=TOKEN_MASK 全部原样保留，交给 config:save 的专用 setter 落盘。
 */
export function withProviderDisabled(records: unknown[], id: string): ProviderRecordLike[] {
  const list = Array.isArray(records) ? records : [];
  return list
    .filter((rec): rec is ProviderRecordLike => !!rec && typeof rec === 'object' && typeof (rec as ProviderRecordLike).id === 'string')
    .map((rec) => (rec.id === id ? { ...rec, enabled: false } : { ...rec }));
}

/** 事件构造器（controller 发、配置页听，两侧共用同一常量，不各写一遍字面量）。 */
export function localModelConfigEvent(): CustomEvent {
  return new CustomEvent(LOCAL_MODEL_CONFIG_EVENT);
}

/**
 * 跨挂载时序兜底标记：requestTabSwitch('config') 后 ConfigPage 可能还没挂载，
 * 同步 dispatch 的事件会丢。controller 同步打标，ConfigPage 挂载 effect 消费。
 */
export function markLocalModelConfigRequested(target: Record<string, unknown>): void {
  target[PENDING_KEY] = true;
}

export function consumeLocalModelConfigRequested(target: Record<string, unknown>): boolean {
  if (target[PENDING_KEY] !== true) return false;
  delete target[PENDING_KEY];
  return true;
}

// ── 「中台操作台 → 连接与身份分区」深链（与 localModel 深链同构）──────────
// 放在本文件是因为 ConfigPage 的深链接收 hook 已在此消费，两边共用同一常量。
export const CONNECTION_CONFIG_EVENT = 'acf:open-connection-config';
const CONNECTION_PENDING_KEY = '__acfOpenConnectionConfigPending';

export function connectionConfigEvent(): CustomEvent {
  return new CustomEvent(CONNECTION_CONFIG_EVENT);
}
export function markConnectionConfigRequested(target: Record<string, unknown>): void {
  target[CONNECTION_PENDING_KEY] = true;
}
export function consumeConnectionConfigRequested(target: Record<string, unknown>): boolean {
  if (target[CONNECTION_PENDING_KEY] !== true) return false;
  delete target[CONNECTION_PENDING_KEY];
  return true;
}
