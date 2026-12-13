/**
 * Round10「本地模型配置 UI」闭环的**真行为断言**。
 *
 * 通道：Node ≥22.6 原生解析 TS，`await import('./local-model-form.ts')` 直接跑真模块。
 * 覆盖：表单校验 / apiKey 留空不传 / 掩码 placeholder / payload 形状 / bridge 守卫 /
 * 删除=enabled:false 的保留掩码语义 / 深链事件与 pending 标记 / zh-en 文案键对齐 /
 * controller 与 ConfigPage 的接线锚点。
 *
 * 独立入口：`node src/renderer/pages/config/local-model-form.selftest.mjs`
 *（不接进 renderer.selftest.mjs——该文件不在本切片文件边界内，接线由验收命令直接跑）。
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));
const m = await import('./local-model-form.ts');

let checked = 0;
const check = (cond, msg) => {
  checked += 1;
  if (!cond) throw new Error(`本地模型配置: ${msg}`);
};
const eq = (got, want, msg) => {
  checked += 1;
  const a = JSON.stringify(got);
  const b = JSON.stringify(want);
  if (a !== b) throw new Error(`本地模型配置: ${msg}（得到 ${a}，期望 ${b}）`);
};

const f = (over = {}) => ({
  id: 'local-1', label: 'ollama', baseUrl: ' http://127.0.0.1:11434/v1 ', model: ' qwen2.5:7b ',
  apiKey: '', temperature: '', maxTokens: '', enabled: true, ...over,
});

// ── 1. 表单校验：必填 + 范围 ─────────────────────────────────────────
eq(m.validateLocalModelForm(f()), {}, '完整表单无错');
eq(m.validateLocalModelForm(f({ baseUrl: '  ' })), { baseUrl: 'required' }, 'baseUrl 必填（空白也不行）');
eq(m.validateLocalModelForm(f({ model: '' })), { model: 'required' }, 'model 必填');
eq(m.validateLocalModelForm(f({ temperature: '3' })), { temperature: 'range' }, 'temperature 上限 2');
eq(m.validateLocalModelForm(f({ temperature: '-0.1' })), { temperature: 'range' }, 'temperature 下限 0');
eq(m.validateLocalModelForm(f({ temperature: 'abc' })), { temperature: 'range' }, '非数字 temperature 判越界');
eq(m.validateLocalModelForm(f({ temperature: '1.2', maxTokens: '4096' })), {}, '范围内小数温度与 maxTokens 合法');
eq(m.validateLocalModelForm(f({ maxTokens: '0' })), { maxTokens: 'range' }, 'maxTokens 下限 1');
eq(m.validateLocalModelForm(f({ maxTokens: '128001' })), { maxTokens: 'range' }, 'maxTokens 上限 128000');

// ── 2. 可选数值解析 ──────────────────────────────────────────────────
eq(m.parseOptionalNumber(''), null, '空串 = 未提供（不写字段）');
eq(m.parseOptionalNumber('   '), null, '纯空白 = 未提供');
eq(m.parseOptionalNumber('2'), 2, '合法数字解析');
eq(m.parseOptionalNumber('NaN'), null, 'NaN 字符串不进 payload');
eq(m.parseOptionalNumber('Infinity'), null, 'Infinity 不进 payload');

// ── 3. apiKey 掩码语义 + payload 形状 ────────────────────────────────
eq(m.apiKeyPlaceholder(true), 'keep', '已配置密钥 → placeholder=留空保留');
eq(m.apiKeyPlaceholder(false), 'new', '新建 → placeholder=可选');
const blankKey = m.buildSavePayload(f());
check(!Object.prototype.hasOwnProperty.call(blankKey.config, 'apiKey'), 'apiKey 留空绝不进 payload（空串会覆盖存量密钥）');
eq(blankKey, {
  id: 'local-1',
  config: { kind: 'openai-compatible', baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen2.5:7b' },
}, '提交 payload 形状：id + openai-compatible config，trim 后地址/模型');
eq(m.buildSavePayload(f({ apiKey: ' sk-1 ', temperature: '0.7', maxTokens: '2048.9' })), {
  id: 'local-1',
  config: {
    kind: 'openai-compatible', baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen2.5:7b',
    apiKey: 'sk-1', temperature: 0.7, maxTokens: 2048,
  },
}, '非空 apiKey / 数值 optional 字段按形状写入（maxTokens 取整）');

// ── 4. 编辑预填：掩码地址绝不回写成可保存明文 ────────────────────────
eq(m.formFromProvider({ id: 'local-2', label: 'vllm', model: 'm', enabled: false }), {
  id: 'local-2', label: 'vllm', baseUrl: '', model: 'm', apiKey: '',
  temperature: '', maxTokens: '', enabled: false,
}, '编辑预填只带视图明文；baseUrl/apiKey 留空，enabled 继承视图');

// ── 5. bridge 守卫 ───────────────────────────────────────────────────
const fn = () => Promise.resolve({ ok: true, data: [] });
eq(m.providerBridgeReady(null), false, '无 electronAPI → 不可用');
eq(m.providerBridgeReady(42), false, '非对象 → 不可用');
eq(m.providerBridgeReady({}), false, '缺两方法 → 不可用');
eq(m.providerBridgeReady({ getProviders: fn }), false, '只缺 saveProvider → 不可用');
eq(m.providerBridgeReady({ getProviders: fn, saveProvider: fn }), true, '两方法齐备 → 可用');

// ── 6. 新 id 生成 ────────────────────────────────────────────────────
eq(m.nextProviderId([]), 'local-1', '空列表 → local-1');
eq(m.nextProviderId(['local-1']), 'local-2', '避让已占用 id');
eq(m.nextProviderId(['local-1', 'local-3']), 'local-2', '跳过空洞取第一个可用 id');

// ── 7. 删除 = 停用（config:save 回写保留掩码/明文）───────────────────
const records = [
  { id: 'local-1', label: 'a', baseUrl: 'http://a/v1', model: 'm1', apiKeyEnc: '******', enabled: true },
  { id: 'local-2', label: 'b', baseUrl: 'http://b/v1', model: 'm2', enabled: true, temperature: 0.5 },
  null,
];
eq(m.withProviderDisabled(records, 'local-1'), [
  { id: 'local-1', label: 'a', baseUrl: 'http://a/v1', model: 'm1', apiKeyEnc: '******', enabled: false },
  { id: 'local-2', label: 'b', baseUrl: 'http://b/v1', model: 'm2', enabled: true, temperature: 0.5 },
], '只翻目标 enabled；baseUrl 明文、apiKeyEnc=TOKEN_MASK、其它条目原样保留');
eq(m.withProviderDisabled(records, 'missing').map((r) => r.enabled), [true, true], '不存在的 id 不改变任何条目');
eq(m.withProviderDisabled(undefined, 'local-1'), [], '非数组输入 → 空表（不吞错，调用方会报错）');

// ── 8. 深链事件 + pending 标记 ───────────────────────────────────────
check(m.LOCAL_MODEL_CONFIG_EVENT === 'acf:open-local-model-config', '事件名与 controller/配置页契约一致');
const ev = m.localModelConfigEvent();
eq(ev.type, m.LOCAL_MODEL_CONFIG_EVENT, '事件构造器产出正确 type');
const target = {};
eq(m.consumeLocalModelConfigRequested(target), false, '未打标时不跳分区');
m.markLocalModelConfigRequested(target);
eq(m.consumeLocalModelConfigRequested(target), true, '打标后首次消费 → 跳');
eq(m.consumeLocalModelConfigRequested(target), false, '标记一次性消费，不会重复跳');

// ── 9. zh / en 键对齐（本切片新增键逐条检查）─────────────────────────
const i18nSrc = readFileSync(`${here}../../i18n.ts`, 'utf8');
const zhStart = i18nSrc.indexOf('  zh: {');
const enStart = i18nSrc.indexOf('  en: {');
check(zhStart >= 0 && enStart >= 0, 'i18n.ts 的 zh/en 表定位成功');
const zhBlock = i18nSrc.slice(zhStart, enStart);
const enBlock = i18nSrc.slice(enStart);
const keysOf = (block) => [...block.matchAll(/'(cfg\.(?:section\.)?localModel[A-Za-z0-9.]*)':/g)].map((hit) => hit[1]);
const zhKeys = keysOf(zhBlock);
const enKeys = keysOf(enBlock);
check(zhKeys.length >= 40, `zh 新增键数 ${zhKeys.length} ≥ 40`);
eq([...zhKeys].sort(), [...enKeys].sort(), 'zh/en 新增键集合完全一致');
for (const key of zhKeys) {
  const literal = new RegExp(`'${key}':\\s*(?:'[^']+'|\\([^)]*\\)\\s*=>)`);
  check(literal.test(zhBlock), `zh 键 ${key} 有非空文案`);
  check(literal.test(enBlock), `en 键 ${key} 有非空文案`);
}
for (const key of ['cfg.localModel.validation.required', 'cfg.localModel.validation.range']) {
  check(zhKeys.includes(key) && enKeys.includes(key), `校验键双语文案齐备：${key}`);
}

// ── 10. 接线锚点（controller 发事件 / ConfigPage 监听并挂载）─────────
const controller = readFileSync(`${here}../../local-agent/components/useLocalWorkbenchController.ts`, 'utf8');
const openConfigBody = controller.slice(controller.indexOf('function openConfig()'), controller.indexOf('function selectSession('));
check(openConfigBody.includes("requestTabSwitch('config')"), 'openConfig 先切到 config tab');
check(openConfigBody.includes('markLocalModelConfigRequested('), 'openConfig 同步打标（挂载晚于事件时兜底）');
check(openConfigBody.includes('localModelConfigEvent()'), 'openConfig 发出本地模型深链事件');
const configPage = readFileSync(`${here}../ConfigPage.tsx`, 'utf8');
check(configPage.includes("type SectionId = 'connection' | 'network' | 'python' | 'agent' | 'localModel' | 'about'"), 'SectionId 已登记 localModel');
check(configPage.includes("labelKey: 'cfg.section.localModel'"), 'SECTIONS 已登记 localModel');
check(configPage.includes('localModel: []'), 'SECTION_KEYS 已登记 localModel');
check(configPage.includes("sections: ['python', 'agent', 'localModel']"), 'NAV_GROUPS 运行时组已含 localModel');
check(configPage.includes('useLocalModelDeepLink('), 'ConfigPage 接了深链监听 hook');
check(/<LocalModelSection t=\{t\} onProvidersChanged=\{loadConfig\} fromWorkbench=\{localModelFromWorkbench\} \/>/.test(configPage), 'ConfigPage 挂载了 LocalModelSection 并传入工作台深链来源');
check(configPage.includes('const localModelFromWorkbench = useLocalModelDeepLink('), 'ConfigPage 消费深链来源（FV-04 返回 CTA）');

// ── 11. 明文密钥警告：UI 判据（只信主进程布尔）+ zh/en 自持文案 ────────
eq(m.keyStoredPlaintext({ apiKeyPlaintext: true }), true, '主进程明文=true → 显示警告');
eq(m.keyStoredPlaintext({ apiKeyPlaintext: false }), false, '加密 key=false → 不显示');
eq(m.keyStoredPlaintext({}), false, '字段缺失 → 不显示（UI 不自行推断）');
eq(m.keyStoredPlaintext(null), false, '空 provider → 不显示');
eq(m.keyStoredPlaintext(undefined), false, 'undefined → 不显示');
eq(m.keyStoredPlaintext({ apiKeyPlaintext: 'true' }), false, '真值字符串不认（防污染）');
eq(m.keyStoredPlaintext({ apiKeyPlaintext: 1 }), false, '数字 1 不认');
eq(m.keyStoredPlaintext({ apiKeyMasked: true }), false, '只报"已配置"不推断明文');
eq(m.keyStoredPlaintext({ apiKeyPlaintext: true, apiKeyMasked: false }), true, '只认布尔，不被其它字段翻转');
const zhWarn = m.plaintextWarningText('zh');
const enWarn = m.plaintextWarningText('en');
check(zhWarn.tag.length > 0 && zhWarn.hint.length > 0, 'zh 警告 tag / 说明文案非空');
check(enWarn.tag.length > 0 && enWarn.hint.length > 0, 'en 警告 tag / 说明文案非空');
check(zhWarn.tag !== enWarn.tag && zhWarn.hint !== enWarn.hint, 'zh/en 文案成对且各自落地');
eq(m.plaintextWarningText('xx'), zhWarn, '未知 locale 回落 zh 基线');

// ── 12. preload 投影判据：只信主进程布尔，不自己推断 ───────────────────
const preload = readFileSync(`${here}../../../preload/index.ts`, 'utf8');
check(preload.includes('apiKeyPlaintext: raw.apiKeyPlaintext === true'), 'preload 只透传主进程布尔');
check(!/apiKeyPlaintext:[^\n]*apiKey\s*===/.test(preload), 'preload 不从 apiKey 原文推断明文态');

// ── 13. UI 接线：列表与编辑表单两处都显示警告 ─────────────────────────
const section = readFileSync(`${here}LocalModelSection.tsx`, 'utf8');
check(/keyStoredPlaintext\((?:p|provider)\)/.test(section), '列表按 provider 明文态显示警告');
check(section.includes('formKeyPlaintext'), '编辑表单按明文态显示警告');
check(section.includes('plaintextWarningText(getRendererLocale())'), '警告文案按当前 locale 选 zh/en');
check((section.match(/info-banner warn/g) || []).length >= 2, '列表与表单各有一处黄色 info-banner.warn 警告');

// ── 14. CORS / 网络错误 → 明确原因码 + 可操作 UI 文案 ──────────────────
const CORS_HINT = '浏览器直连受限，请通过主进程探测（推荐）或配置允许跨域';
eq(m.classifyFetchError(new TypeError('Failed to fetch')), 'cors_or_network', '浏览器 CORS/网络 TypeError → cors_or_network');
eq(m.classifyFetchError(new Error('NetworkError when attempting to fetch resource.')), 'cors_or_network', 'NetworkError 文案 → cors_or_network');
eq(m.classifyFetchError(new Error('fetch failed')), 'cors_or_network', 'Node fetch failed → cors_or_network');
eq(m.classifyFetchError(new Error('boom')), 'connection-refused', '未知异常保留 connection-refused 兜底');
eq(m.classifyFetchError(Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } })),
  'connection-refused', '带 ECONNREFUSED cause 的精确网络拒绝仍判 connection-refused');

// 真行为：降级探测的假 fetch 抛 TypeError，必须产出 cors_or_network 而非 connection-refused。
const corsProbe = await m.probeLocalModels({
  fetchImpl: async () => { throw new TypeError('Failed to fetch'); },
  baseUrls: ['http://127.0.0.1:59999/v1'],
});
check(corsProbe.candidates.length === 0, 'CORS 失败无候选');
check(corsProbe.failures.length >= 1, 'CORS 失败有失败项');
check(corsProbe.failures.every((f) => f.reason === 'cors_or_network'), '所有失败项原因码为 cors_or_network');
check(corsProbe.failures.some((f) => f.detail.includes(CORS_HINT)), '中文 detail 带可操作引导文案');

eq(m.localAutodetectText('zh').reason.cors_or_network, CORS_HINT, '中文 UI 提示文案精确匹配');
check(m.localAutodetectText('en').reason.cors_or_network.includes('CORS'), '英文 UI 提示含 CORS');
check(m.probeFailureText({ baseUrl: 'http://127.0.0.1:11434/v1', reason: 'cors_or_network', detail: CORS_HINT }, 'en').includes('CORS'), '英文失败上屏文案含 CORS');
check(m.localAutodetectText('zh').corsFallback.includes('手动填写'), '中文兜底提示指向手动填写');
check(m.localAutodetectText('en').corsFallback.includes('fill Base URL'), '英文兜底提示指向手动填写');
const fromBridge = m.normalizeProbeResult({ ok: true, data: {
  failures: [{ baseUrl: 'http://127.0.0.1:11434/v1', reason: 'cors_or_network', detail: 'x' }],
} });
eq(fromBridge.failures.map((f) => f.reason), ['cors_or_network'], '桥返回值消毒接受 cors_or_network 原因码');

// data-testid 锚点（与 e2e 契约一致）。
for (const anchor of [
  'config-local-model-section', 'config-local-model-probe',
  'config-probe-candidate-${c.id}', 'config-probe-use-${c.id}', 'config-probe-cors-fallback',
]) {
  check(section.includes(anchor), `LocalModelSection 含 data-testid 锚点 ${anchor}`);
}

// ── LG-25：历史页「相关设置」→ 通用配置分区深链（python / network）────────
// 与既有连接深链同构；白名单拒绝任意字符串；事件 detail 与 pending 标记一致。
check(m.isConfigDeepLinkSection('python'), 'python 是合法深链分区');
check(m.isConfigDeepLinkSection('network'), 'network 是合法深链分区');
check(!m.isConfigDeepLinkSection('about'), '未列入白名单的分区不被接受');
check(!m.isConfigDeepLinkSection('../../evil'), '路径形状的非法值不被接受');
{
  const target = {};
  m.markConfigSectionRequested(target, 'python');
  eq(m.consumeConfigSectionRequested(target), 'python', 'pending 标记给出分区 id');
  eq(m.consumeConfigSectionRequested(target), null, 'pending 只消费一次');
  m.markConfigSectionRequested(target, 'not-a-section');
  eq(m.consumeConfigSectionRequested(target), null, '非法 pending 值不泄漏给消费方');
}
eq(m.configSectionEvent('network').detail, 'network', '事件 detail 携带分区 id');

console.log(`local-model-form selftest: ${checked} checks passed`);
