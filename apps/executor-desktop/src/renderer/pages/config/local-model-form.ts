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

// ── 「历史页 → 通用配置分区」深链（LG-25：相关设置直达 Python / 网络）──────
// 与上面两种深链同构：打标 + 事件；事件早于配置页挂载时由 pending 标记补跳。
// 只接受明确的分区白名单，避免把任意外部字符串当成 SectionId 用。
export const CONFIG_SECTION_EVENT = 'acf:open-config-section';
const CONFIG_SECTION_PENDING_KEY = '__acfOpenConfigSectionPending';
export type ConfigDeepLinkSection = 'python' | 'network';
const CONFIG_SECTION_IDS: readonly string[] = ['python', 'network'];

export function isConfigDeepLinkSection(value: unknown): value is ConfigDeepLinkSection {
  return typeof value === 'string' && CONFIG_SECTION_IDS.includes(value);
}

export function configSectionEvent(section: ConfigDeepLinkSection): CustomEvent<ConfigDeepLinkSection> {
  return new CustomEvent(CONFIG_SECTION_EVENT, { detail: section });
}

export function markConfigSectionRequested(target: Record<string, unknown>, section: ConfigDeepLinkSection): void {
  target[CONFIG_SECTION_PENDING_KEY] = section;
}

export function consumeConfigSectionRequested(target: Record<string, unknown>): ConfigDeepLinkSection | null {
  const raw = target[CONFIG_SECTION_PENDING_KEY];
  delete target[CONFIG_SECTION_PENDING_KEY];
  return isConfigDeepLinkSection(raw) ? raw : null;
}

// ── 本机 OpenAI 兼容端点自动探测 ────────────────────────────────────────
// 主进程 probeLocalProviders() 是首选通道（lead 若接了 localAgent:probeLocalProviders
// 桥，UI 走它）；本文件是缺桥时的降级实现：CSP connect-src 已放行 loopback http，
// 只 GET /v1/models、绝不构造任何认证头，也不把 key 交给 renderer。

export type LocalProbeSource = 'ollama' | 'lm-studio' | 'configured';
export type LocalProbeReason =
  | 'connection-refused' | 'timeout' | 'cancelled'
  | 'no-models' | 'http-error' | 'invalid-response'
  | 'cors_or_network';

export interface LocalProbeCandidate {
  id: string;
  baseUrl: string;
  model: string;
  source: LocalProbeSource;
}

export interface LocalProbeFailure {
  baseUrl: string;
  reason: LocalProbeReason;
  detail: string;
}

export interface LocalProbeResult {
  candidates: LocalProbeCandidate[];
  failures: LocalProbeFailure[];
}

export interface LocalProbeOptions {
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  baseUrls?: string[];
  maxModels?: number;
}

/** 默认探测端点 + 表单 inline 示例（两处同源，不各写一遍）。 */
export const LOCAL_PROBE_ENDPOINTS: ReadonlyArray<{
  id: string; source: LocalProbeSource; baseUrl: string; label: string;
}> = [
  { id: 'ollama', source: 'ollama', baseUrl: 'http://127.0.0.1:11434/v1', label: 'Ollama' },
  { id: 'lm-studio', source: 'lm-studio', baseUrl: 'http://127.0.0.1:1234/v1', label: 'LM Studio' },
];

export const LOCAL_MODEL_EXAMPLES = {
  baseUrl: LOCAL_PROBE_ENDPOINTS.map((e) => `${e.label}: ${e.baseUrl}`).join('；'),
  model: 'qwen2.5:7b / llama3',
} as const;

/** 自持双语（i18n.ts 是棘轮零余额文件，不新增键）。 */
interface AutodetectText {
  button: string; busy: string; retry: string; found: string; none: string; use: string;
  source: Record<LocalProbeSource, string>;
  failTitle: string; manual: string; corsFallback: string;
  reason: Record<LocalProbeReason, string>;
  autoScan: string; autoNone: string;
}

const AUTODETECT_TEXT: { zh: AutodetectText; en: AutodetectText } = {
  zh: {
    button: '自动探测', busy: '探测中…', retry: '重新探测',
    found: '探测到本机端点（选择后一键注册）', none: '没有探测到可用端点，可手动填写',
    use: '使用', source: { ollama: 'Ollama', 'lm-studio': 'LM Studio', configured: '已有地址' },
    failTitle: '探测失败原因', manual: '探测失败不影响手动配置，可直接填写 Base URL 与模型名。',
    corsFallback: '当前为浏览器直连降级探测；若主进程探测不可用，请在本页手动填写 Base URL 与模型名完成配置。',
    reason: {
      'connection-refused': '连接被拒绝', timeout: '探测超时', cancelled: '探测已取消',
      'no-models': '端点可达但没有模型', 'http-error': '端点返回错误状态',
      'invalid-response': '模型列表格式无法解析',
      'cors_or_network': '浏览器直连受限，请通过主进程探测（推荐）或配置允许跨域',
    },
    autoScan: '已自动探测本机模型端点', autoNone: '自动探测未发现可用端点，可手动配置或点击「自动探测」重试',
  },
  en: {
    button: 'Auto-detect', busy: 'Detecting…', retry: 'Detect again',
    found: 'Local endpoints detected (pick one to register)', none: 'No endpoint detected — fill the form manually',
    use: 'Use', source: { ollama: 'Ollama', 'lm-studio': 'LM Studio', configured: 'Existing URL' },
    failTitle: 'Detection failures', manual: 'Failed detection does not block manual setup — fill Base URL and model name directly.',
    corsFallback: 'Direct browser probing is limited; if main-process probing is unavailable, fill Base URL and model name on this page to finish setup.',
    reason: {
      'connection-refused': 'Connection refused', timeout: 'Probe timed out', cancelled: 'Probe cancelled',
      'no-models': 'Endpoint reachable but no models', 'http-error': 'Endpoint returned an error status',
      'invalid-response': 'Model list could not be parsed',
      'cors_or_network': 'Browser direct access is restricted — use main-process probing (recommended) or allow CORS',
    },
    autoScan: 'Scanned local model endpoints automatically', autoNone: 'Auto-detection found nothing; configure manually or click Auto-detect to retry',
  },
};

export function localAutodetectText(locale: 'zh' | 'en'): AutodetectText {
  return locale === 'en' ? AUTODETECT_TEXT.en : AUTODETECT_TEXT.zh;
}

export function normalizeLocalProbeBaseUrl(raw: unknown): string {
  const text = typeof raw === 'string' ? raw.trim().replace(/\/+$/, '') : '';
  if (!text) return '';
  try {
    const u = new URL(text);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
    if (u.username || u.password || u.search || u.hash) return '';
    let path = u.pathname.replace(/\/+$/, '');
    if (path.endsWith('/chat/completions')) path = path.slice(0, -'/chat/completions'.length);
    if (path.endsWith('/v1')) path = path.slice(0, -'/v1'.length);
    return `${u.protocol}//${u.host}${path}/v1`;
  } catch {
    return '';
  }
}

/**
 * fetch 抛错归类（纯函数，selftest 直接驱动）。
 *
 * 浏览器在 CORS 被拒 / 网络不可达时抛 TypeError（"Failed to fetch" / "Load failed"
 * / "NetworkError"），Node fetch 抛 "fetch failed"。旧实现一律塌缩成
 * connection-refused，用户只看到「端点不可达」，误以为本机没模型可用。
 * 这里把 CORS / 网络类错误单独归到 cors_or_network，UI 才能给出可操作的引导。
 * 非 fetch 类未知异常仍保留 connection-refused 兜底。
 */
export function classifyFetchError(err: unknown): LocalProbeReason {
  // Node/undici fetch 把网络层失败挂在 cause.code（ECONNREFUSED 等）上——
  // 这是可精确判定的「端点不可达」，保留 connection-refused（与既有判据兼容）。
  const cause = err && typeof err === 'object' ? (err as { cause?: unknown }).cause : null;
  const code = cause && typeof cause === 'object'
    ? String((cause as { code?: unknown }).code ?? '') : '';
  if (/^(ECONNREFUSED|ECONNRESET|ENOTFOUND|EHOSTUNREACH|ENETUNREACH|ETIMEDOUT|EAI_AGAIN)$/.test(code)) {
    return 'connection-refused';
  }
  if (err instanceof TypeError) return 'cors_or_network';
  const message = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
  if (/failed to fetch|load failed|networkerror|network error|fetch failed|cors|blocked by/i.test(message)) {
    return 'cors_or_network';
  }
  return 'connection-refused';
}

function probeFailure(baseUrl: string, reason: LocalProbeReason, timeoutMs: number, status?: number): LocalProbeFailure {
  const shown = normalizeLocalProbeBaseUrl(baseUrl) || '[invalid-url]';
  const detail = reason === 'connection-refused' ? `连接被拒绝：${shown}`
    : reason === 'timeout' ? `探测超时（${timeoutMs}ms）：${shown}`
    : reason === 'cancelled' ? `探测已取消：${shown}`
    : reason === 'no-models' ? `端点可达但没有模型：${shown}`
    : reason === 'http-error' ? `端点返回 HTTP ${status ?? '未知'}：${shown}`
    : reason === 'cors_or_network'
      ? `${localAutodetectText('zh').reason.cors_or_network}：${shown}`
      : `模型列表格式无法解析：${shown}`;
  return { baseUrl: shown, reason, detail };
}

function firstModels(raw: unknown, max: number): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const item of raw) {
    const name = typeof item === 'string' ? item
      : item && typeof item === 'object' ? (item as { id?: unknown }).id : '';
    if (typeof name !== 'string') continue;
    const model = name.trim().slice(0, 200);
    if (model && !out.includes(model)) out.push(model);
    if (out.length >= max) break;
  }
  return out;
}

/** 缺桥降级探测：并发、≤2s、可取消；只 GET /v1/models，不回任何敏感字段。 */
export async function probeLocalModels(options: LocalProbeOptions = {}): Promise<LocalProbeResult> {
  const rawTimeout = options.timeoutMs;
  const timeoutMs = Math.min(2000, Math.max(50,
    typeof rawTimeout === 'number' && Number.isFinite(rawTimeout) ? rawTimeout : 1500));
  const maxModels = Math.min(8, Math.max(1,
    typeof options.maxModels === 'number' && Number.isFinite(options.maxModels) ? options.maxModels : 3));
  const fetchImpl = options.fetchImpl ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
  const seen = new Set<string>();
  const endpoints: Array<{ id: string; source: LocalProbeSource; baseUrl: string }> = [];
  for (const ep of LOCAL_PROBE_ENDPOINTS) {
    const baseUrl = normalizeLocalProbeBaseUrl(ep.baseUrl);
    if (baseUrl && !seen.has(baseUrl)) { seen.add(baseUrl); endpoints.push({ id: ep.id, source: ep.source, baseUrl }); }
  }
  (Array.isArray(options.baseUrls) ? options.baseUrls : []).forEach((raw, index) => {
    const baseUrl = normalizeLocalProbeBaseUrl(raw);
    if (baseUrl && !seen.has(baseUrl)) {
      seen.add(baseUrl);
      endpoints.push({ id: `configured-${index + 1}`, source: 'configured', baseUrl });
    }
  });

  const settled = await Promise.all(endpoints.map(async (ep) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const onOuterAbort = (): void => controller.abort();
    options.signal?.addEventListener('abort', onOuterAbort, { once: true });
    try {
      const res = await fetchImpl(`${ep.baseUrl}/models`, {
        method: 'GET', headers: { accept: 'application/json' }, signal: controller.signal,
      });
      if (!res.ok) return { candidates: [], failure: probeFailure(ep.baseUrl, 'http-error', timeoutMs, res.status) };
      let body: unknown;
      try { body = JSON.parse(await res.text()); }
      catch { return { candidates: [], failure: probeFailure(ep.baseUrl, 'invalid-response', timeoutMs) }; }
      const rec = body && typeof body === 'object' ? body as Record<string, unknown> : {};
      const models = firstModels(rec.data ?? rec.models, maxModels);
      if (models.length === 0) return { candidates: [], failure: probeFailure(ep.baseUrl, 'no-models', timeoutMs) };
      return {
        candidates: models.map((model, i) => ({
          id: i === 0 ? ep.id : `${ep.id}-${i + 1}`, baseUrl: ep.baseUrl, model, source: ep.source,
        })) as LocalProbeCandidate[],
        failure: null,
      };
    } catch (err) {
      if (options.signal?.aborted) return { candidates: [], failure: probeFailure(ep.baseUrl, 'cancelled', timeoutMs) };
      if (controller.signal.aborted) return { candidates: [], failure: probeFailure(ep.baseUrl, 'timeout', timeoutMs) };
      // CORS / 网络错误不再静默判「端点不可达」：归类为独立原因码，UI 给可操作引导。
      return { candidates: [], failure: probeFailure(ep.baseUrl, classifyFetchError(err), timeoutMs) };
    } finally {
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onOuterAbort);
    }
  }));
  return {
    candidates: settled.flatMap((r) => r.candidates),
    failures: settled.flatMap((r) => (r.failure ? [r.failure] : [])),
  };
}

/** 桥返回值消毒：只认四个字段，缺一即丢弃；失败原因只允许已知集合。 */
export function normalizeProbeResult(raw: unknown): LocalProbeResult {
  const envelope = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
  // 桥按 localAgent 信封返回 {ok:true,data:{...}}；裸返回也兼容。
  if (envelope.ok === false) {
    const detail = typeof envelope.error === 'string' && envelope.error.trim()
      ? envelope.error.slice(0, 500) : '自动探测桥返回失败';
    return { candidates: [], failures: [{ baseUrl: '', reason: 'connection-refused', detail }] };
  }
  const inner = envelope.data && typeof envelope.data === 'object'
    ? envelope.data as Record<string, unknown> : envelope;
  const rec = inner.ok === false ? {} : inner;
  const reasons: readonly LocalProbeReason[] = [
    'connection-refused', 'timeout', 'cancelled', 'no-models', 'http-error', 'invalid-response',
    'cors_or_network',
  ];
  const sources: readonly LocalProbeSource[] = ['ollama', 'lm-studio', 'configured'];
  const candidates: LocalProbeCandidate[] = Array.isArray(rec.candidates) ? rec.candidates.flatMap((item) => {
    if (!item || typeof item !== 'object') return [];
    const x = item as Record<string, unknown>;
    const id = typeof x.id === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/.test(x.id) ? x.id : '';
    const baseUrl = normalizeLocalProbeBaseUrl(x.baseUrl);
    const model = typeof x.model === 'string' ? x.model.trim().slice(0, 200) : '';
    const source = sources.find((s) => s === x.source);
    return id && baseUrl && model && source ? [{ id, baseUrl, model, source }] : [];
  }) : [];
  const failures: LocalProbeFailure[] = Array.isArray(rec.failures) ? rec.failures.flatMap((item) => {
    if (!item || typeof item !== 'object') return [];
    const x = item as Record<string, unknown>;
    const reason = reasons.find((r) => r === x.reason);
    if (!reason) return [];
    return [{
      baseUrl: normalizeLocalProbeBaseUrl(x.baseUrl) || '[invalid-url]',
      reason,
      detail: typeof x.detail === 'string' && x.detail.trim() ? x.detail.slice(0, 500) : reason,
    }];
  }) : [];
  return { candidates, failures };
}

/** 一键注册载荷：刻意不放 apiKey（本机空 key 端点直接可用，key 不经过 renderer）。 */
export function candidateSavePayload(candidate: LocalProbeCandidate): LocalSavePayload {
  return {
    id: candidate.id.trim(),
    config: {
      kind: 'openai-compatible',
      baseUrl: normalizeLocalProbeBaseUrl(candidate.baseUrl),
      model: candidate.model.trim(),
    },
  };
}

/** 失败上屏：英文用稳定原因键，中文用带地址的 detail。 */
export function probeFailureText(failure: LocalProbeFailure, locale: 'zh' | 'en'): string {
  if (locale === 'zh') return failure.detail;
  return `${localAutodetectText('en').reason[failure.reason]} — ${failure.baseUrl}`;
}
