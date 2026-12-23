/** provider 自检：safeStorage 加密、脱敏、OpenAI 兼容归一化、错误/超时。 */
import * as assert from 'node:assert/strict';
// eslint-disable-next-line @typescript-eslint/no-var-requires
const electronLog = require('electron-log') as { transports?: any; default?: any };
{
  const lg = electronLog.default ?? electronLog;
  lg.transports.file.resolvePathFn = () => '/tmp/acf-local-provider-selftest.log';
  lg.transports.file.level = false;
  lg.transports.console.level = false;
}
import {
  chatCompletionsUrl,
  getProviderViews,
  isSameProviderOrigin,
  maskBaseUrl,
  providerBaseUrlOrigin,
  providerKeyIsEncrypted,
  reasoningRequestBodyFor,
  resolveProviderLlm,
  saveLocalProvider,
  testLocalProvider,
  type LocalAgentProviderRecord,
  type LocalProviderConfigStore,
  type ProviderTestDnsLookup,
} from './provider';
import { setSafeStorageLoader, decryptToken, type SafeStorageLike } from '../token-crypto';
import type { LocalProviderConfig } from './types';
import {
  assertWritableProviderHeaders,
  cleanProviderApiFormat,
  cleanProviderEffort,
  sanitizeProviderHeaders,
  sanitizeProviderModelConfigs,
  sanitizeProviderModels,
  sanitizeProviderTimeoutMs,
} from './r23-provider-fields';
import {
  mergeProviderRequestHeaders,
  providerApiFormatBlockReason,
  resolveProviderTimeoutMs,
} from './r29-provider-request';
import { classifyLocalFailure } from './runner';

function adapter(): SafeStorageLike {
  return {
    isEncryptionAvailable: () => true,
    encryptString: (plain) => Buffer.from(`enc:${plain}`, 'utf8'),
    decryptString: (buf) => {
      const s = buf.toString('utf8');
      if (!s.startsWith('enc:')) throw new Error('bad');
      return s.slice(4);
    },
  };
}

function memoryStore(): LocalProviderConfigStore & { rows: LocalAgentProviderRecord[] } {
  const rows: LocalAgentProviderRecord[] = [];
  return {
    rows,
    getLocalAgentProviders: () => rows.map((r) => ({ ...r })),
    setLocalAgentProviders: (next) => { rows.splice(0, rows.length, ...next.map((r) => ({ ...r }))); },
  };
}

function response(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(body),
  } as Response;
}

/** 直接驱动真实 resolveProviderLlm().chat()，捕获实际发出的请求体。 */
async function chatBodyFor(
  record: LocalAgentProviderRecord,
  opts: { reasoningEffortOverride?: string } = {},
): Promise<Record<string, any>> {
  const store = memoryStore();
  store.rows.push(record);
  let sent = '';
  const llm = resolveProviderLlm(record.id, store, {
    ...opts,
    fetchImpl: (async (_url, init) => {
      sent = String(init?.body ?? '');
      return response({ choices: [{ message: { content: 'ok' } }] });
    }) as typeof fetch,
  });
  const out = await llm.chat({ messages: [{ role: 'user', content: 'hi' }] });
  assert.equal(out.ok, true, `chat 应成功：${out.error ?? ''}`);
  return JSON.parse(sent) as Record<string, any>;
}

/**
 * R29：anthropic-messages / openai-responses 在 wire 层已 fail-closed，
 * 思考字段的纯函数语义改由 reasoningRequestBodyFor 直测（逻辑本身不变）。
 */
function reasoningBodyFor(
  record: LocalAgentProviderRecord,
  override?: string,
): Record<string, any> {
  return reasoningRequestBodyFor(record, record.model, override) as Record<string, any>;
}

/** R23 切片 A：思考字段进入请求体（apiFormat 分流 / 覆盖与回落 / fail-closed）。 */
async function reasoningRequestBodyCases(): Promise<void> {
  const base: LocalAgentProviderRecord = {
    id: 'thinking', label: 'thinking', baseUrl: 'http://127.0.0.1:1/v1', model: 'm', enabled: true,
  };

  // 8a. openai high ⇒ reasoning_effort；不臆造 thinking_budget。
  const high = await chatBodyFor({ ...base, apiFormat: 'openai-completions', reasoningEffort: 'high' });
  assert.equal(high.reasoning_effort, 'high');
  assert.equal('thinking' in high, false, 'openai 不得发送 thinking_budget');
  const responses = reasoningBodyFor({
    ...base, apiFormat: 'openai-responses', modelConfigs: { m: { reasoningEffort: 'Medium' } },
  });
  assert.equal(responses.reasoning_effort, 'Medium', 'openai-responses 同语义');

  // 8b. off（大小写不敏感）/ 空 / 空白 / 非法 ⇒ 一个字段都不发。
  for (const effort of ['off', 'OFF', ' Off ', '', '   ', 'bad value!', '中文']) {
    const b = await chatBodyFor({ ...base, apiFormat: 'openai-completions', reasoningEffort: effort });
    assert.equal('reasoning_effort' in b, false, `effort=${JSON.stringify(effort)} 不得发送`);
  }

  // 8c. anthropic 有限正预算 ⇒ thinking.budget_tokens（整数），effort 不混入。
  const anth = reasoningBodyFor({
    ...base, apiFormat: 'anthropic-messages',
    modelConfigs: { m: { thinkingBudget: 2048.7, reasoningEffort: 'high' } },
  });
  assert.deepEqual(anth.thinking, { type: 'enabled', budget_tokens: 2048 });
  assert.equal('reasoning_effort' in anth, false, 'anthropic 不得把 effort 当请求字段');

  // 8d. anthropic 无预算（缺失 / 0 / 负 / NaN / Infinity）⇒ 不发 thinking。
  for (const budget of [undefined, 0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
    const b = reasoningBodyFor({
      ...base,
      apiFormat: 'anthropic-messages',
      modelConfigs: budget === undefined ? {} : { m: { thinkingBudget: budget } },
    });
    assert.equal('thinking' in b, false, `budget=${String(budget)} 不得发送 thinking`);
  }

  // 8e. modelConfigs 覆盖当前 model + 顶层回落。
  const override = await chatBodyFor({
    ...base, apiFormat: 'openai-completions', reasoningEffort: 'low',
    modelConfigs: { m: { reasoningEffort: 'high' }, other: { reasoningEffort: 'medium' } },
  });
  assert.equal(override.reasoning_effort, 'high', '当前 model 的 modelConfigs 覆盖顶层');
  const fallback = await chatBodyFor({
    ...base, apiFormat: 'openai-completions', reasoningEffort: 'low',
    modelConfigs: { other: { reasoningEffort: 'medium' } },
  });
  assert.equal(fallback.reasoning_effort, 'low', '当前 model 无配置时回落顶层');

  // 8e2. R27 会话级 override：openai 覆盖模型级配置；'off' 显式清空。
  const sessionHigh = await chatBodyFor(
    { ...base, apiFormat: 'openai-completions', reasoningEffort: 'low' },
    { reasoningEffortOverride: 'high' },
  );
  assert.equal(sessionHigh.reasoning_effort, 'high', '会话 override 必须覆盖模型级配置');
  const sessionOff = await chatBodyFor(
    {
      ...base,
      apiFormat: 'openai-completions',
      reasoningEffort: 'high',
      modelConfigs: { m: { reasoningEffort: 'high', thinkingBudget: 2048 } },
    },
    { reasoningEffortOverride: 'off' },
  );
  assert.equal('reasoning_effort' in sessionOff, false, "override='off' 必须移除 reasoning_effort");
  assert.equal('thinking' in sessionOff, false, "override='off' 必须移除 thinking");

  // 8e3. anthropic：override 不把 effort 猜成 budget；'off' 关闭既有 thinking。
  const sessionAnthropic = reasoningBodyFor(
    {
      ...base,
      apiFormat: 'anthropic-messages',
      modelConfigs: { m: { thinkingBudget: 2048, reasoningEffort: 'high' } },
    },
    'max',
  );
  assert.deepEqual(sessionAnthropic.thinking, { type: 'enabled', budget_tokens: 2048 });
  assert.equal('reasoning_effort' in sessionAnthropic, false, 'anthropic 不得把 override 当请求字段');
  const sessionAnthropicOff = reasoningBodyFor(
    { ...base, apiFormat: 'anthropic-messages', modelConfigs: { m: { thinkingBudget: 2048 } } },
    'off',
  );
  assert.equal('thinking' in sessionAnthropicOff, false, "anthropic override='off' 必须关闭 thinking");
  assert.equal('reasoning_effort' in sessionAnthropicOff, false);

  // 8e4. 非法 override 回落模型级配置（fail-closed，不写脏值）。
  const invalidOverride = await chatBodyFor(
    { ...base, apiFormat: 'openai-completions', reasoningEffort: 'low' },
    { reasoningEffortOverride: 'bad value!' },
  );
  assert.equal(invalidOverride.reasoning_effort, 'low', '非法 override 不得污染请求体');

  // 8f. 无配置 ⇒ 请求体与现状逐字节一致（键集/键序不变，无 undefined 键）。
  const plain = await chatBodyFor({ ...base, temperature: 0.3, maxTokens: 77 });
  assert.deepEqual(Object.keys(plain), ['model', 'messages', 'temperature', 'max_tokens']);
  assert.equal(plain.temperature, 0.3);
  assert.equal(plain.max_tokens, 77);
  assert.equal(JSON.stringify(plain).includes('undefined'), false);

  // 8g. 未知 apiFormat ⇒ fail-closed，一个思考字段都不发。
  const unknown = await chatBodyFor({
    ...base, apiFormat: 'mystery' as any, reasoningEffort: 'high',
    modelConfigs: { m: { thinkingBudget: 1024 } },
  });
  assert.equal('reasoning_effort' in unknown, false);
  assert.equal('thinking' in unknown, false);

  // 8h. 纯函数不改入参（冻结对象上任何写入都会抛错）。
  const immutable: LocalAgentProviderRecord = {
    ...base, apiFormat: 'openai-completions', reasoningEffort: 'high',
    modelConfigs: { m: { reasoningEffort: 'high' } },
  };
  Object.freeze(immutable);
  Object.freeze(immutable.modelConfigs);
  Object.freeze(immutable.modelConfigs?.m);
  const snapshot = JSON.stringify(immutable);
  assert.deepEqual(reasoningRequestBodyFor(immutable, 'm'), { reasoning_effort: 'high' });
  assert.deepEqual(reasoningRequestBodyFor(immutable, 'm', 'off'), {}, "纯函数 override='off' 清空");
  assert.deepEqual(reasoningRequestBodyFor(immutable, 'm', 'max'), { reasoning_effort: 'max' });
  assert.equal(JSON.stringify(immutable), snapshot, '纯函数不得修改 provider 入参');
}

/** R23 切片 A：ConfigStore 落盘白名单消毒（纯函数断言 + 源码接线守卫）。 */
async function configStoreSanitizeCases(): Promise<void> {
  assert.deepEqual(sanitizeProviderModels([' a ', 'b', 'a', '', 3, 'c']), ['a', 'b', 'c']);
  assert.equal(sanitizeProviderModels(Array.from({ length: 60 }, (_, i) => `m${i}`))?.length, 50);
  assert.equal(sanitizeProviderModels('not-an-array'), undefined);

  assert.equal(cleanProviderEffort('  high  '), 'high');
  assert.equal(cleanProviderEffort('bad value!'), undefined);
  assert.equal(cleanProviderApiFormat(' anthropic-messages '), 'anthropic-messages');
  assert.equal(cleanProviderApiFormat('mystery'), undefined);

  const cfg = sanitizeProviderModelConfigs({
    m: {
      contextWindow: 8_000_000, maxTokens: 999_999, temperature: 5,
      reasoningEffort: ' high ', thinkingBudget: 2048.9,
      supportsVision: 1, supportsTools: true, supportsJsonSchema: false,
    },
    bad: { reasoningEffort: '!!', thinkingBudget: -1 },
    zero: { thinkingBudget: 0 },
    nope: 'not-an-object',
  });
  assert.deepEqual(cfg, {
    m: {
      contextWindow: 4_000_000, maxTokens: 256_000, temperature: 2,
      reasoningEffort: 'high', thinkingBudget: 2048,
      supportsTools: true, supportsJsonSchema: false,
    },
  }, '坏值被拒、好值有界保留');
  const many = sanitizeProviderModelConfigs(Object.fromEntries(
    Array.from({ length: 60 }, (_, i) => [`m${i}`, { reasoningEffort: 'high' }]),
  ));
  assert.equal(Object.keys(many ?? {}).length, 50, 'modelConfigs 最多 50 键');

  assert.deepEqual(
    sanitizeProviderHeaders({ 'X-Custom': ' abc ', bad_key: 'v', '': 'x', n: 3 }),
    { 'X-Custom': 'abc' },
  );
  assert.deepEqual(
    sanitizeProviderHeaders({ Authorization: 'Bearer legacy', 'x-api-key': 'legacy', Cookie: 'sid=x', 'X-Custom': 'ok' }),
    { 'X-Custom': 'ok' },
    'R30: 读面消毒剔除认证类头，保留普通自定义头',
  );
  assert.throws(
    () => assertWritableProviderHeaders({ 'X-Goog-Api-Key': 'legacy' }),
    /请使用 API Key 字段/,
    'R30: 写入闸拒绝认证类头并给出 API Key 提示',
  );
  assert.equal(sanitizeProviderTimeoutMs(5), 5);
  assert.equal(sanitizeProviderTimeoutMs(999_999_999), 600_000);
  assert.equal(sanitizeProviderTimeoutMs(0), 1, 'timeoutMs 钳到 1..600000');
  assert.equal(sanitizeProviderTimeoutMs(Number.NaN), undefined);

  // 源码守卫：纯函数必须真的接进 ConfigStore 的落盘白名单（否则端到端仍断链）。
  const fs = await import('node:fs');
  const path = await import('node:path');
  const src = fs.readFileSync(
    path.join(__dirname, '..', '..', 'src', 'main', 'config-store.ts'),
    'utf-8',
  );
  for (const anchor of [
    'sanitizeProviderModels(p.models)',
    'sanitizeProviderModelConfigs(p.modelConfigs)',
    'cleanProviderApiFormat(p.apiFormat)',
    'cleanProviderEffort(p.reasoningEffort)',
    'sanitizeProviderTimeoutMs(p.timeoutMs)',
    'sanitizeProviderHeaders(p.headers)',
  ]) {
    assert.ok(src.includes(anchor), `config-store 落盘白名单必须接线 ${anchor}`);
  }
}

/** R29：请求头大小写不敏感读取（测试辅助）。 */
function headerOf(headers: Record<string, string>, name: string): string | undefined {
  const target = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === target) return value;
  }
  return undefined;
}

/** R30：认证类 header 写入拒绝、视图/请求脱敏、普通头与 apiKey 不回归。 */
async function providerHeaderSecretCases(): Promise<void> {
  setSafeStorageLoader(adapter);
  const store = memoryStore();
  const config: LocalProviderConfig = {
    kind: 'openai-compatible', baseUrl: 'https://headers.example.com/v1', model: 'm',
    apiKey: 'sk-header-secret', headers: { 'X-Tenant': 'acme' },
  };
  assert.deepEqual(saveLocalProvider(store, { id: 'header-safe', config }), { saved: true });
  assert.deepEqual(store.rows[0].headers, { 'X-Tenant': 'acme' }, 'R30: 非认证头正常落盘');
  assert.equal(providerKeyIsEncrypted(store.rows[0]), true, 'R30: apiKey 加密逻辑不回归');

  for (const headerName of [
    'Authorization', 'x-api-key', 'Proxy-Authorization', 'Cookie', 'X-Goog-Api-Key',
    'X-Token', 'x-rapidapi-key', 'X-Amz-Security-Token',
  ]) {
    assert.throws(
      () => saveLocalProvider(memoryStore(), {
        id: 'header-reject',
        config: { kind: 'openai-compatible', baseUrl: 'https://x/v1', model: 'm', headers: { [headerName]: 'sk-legacy-secret' } },
      }),
      /请使用 API Key 字段/,
      `R30: ${headerName} 写入必须拒绝`,
    );
  }
  assert.equal(store.rows.length, 1, 'R30: 被拒的写入不得污染 provider 列表');

  // 存量记录（绕过写入闸的历史数据）在读面与请求面都不得回显认证头明文。
  const legacy = memoryStore();
  legacy.rows.push({
    id: 'legacy', label: 'legacy', baseUrl: 'https://legacy.example.com/v1', model: 'm',
    enabled: true, apiKeyEnc: 'sk-legacy-bearer',
    headers: { Authorization: 'Bearer sk-legacy-header-secret', 'X-Tenant': 'acme' },
  });
  const views = getProviderViews(legacy);
  assert.deepEqual(views[0].headers, { 'X-Tenant': 'acme' }, 'R30: provider 视图剔除认证头');
  assert.equal(JSON.stringify(views).includes('sk-legacy-header-secret'), false, 'R30: 视图无认证头明文');
  let sentHeaders: Record<string, string> | undefined;
  const llm = resolveProviderLlm('legacy', legacy, {
    fetchImpl: (async (_url, init) => {
      sentHeaders = init?.headers as Record<string, string>;
      return response({ choices: [{ message: { content: 'ok' } }] });
    }) as typeof fetch,
  });
  assert.deepEqual(await llm.chat({ messages: [{ role: 'user', content: 'hi' }] }), { ok: true, content: 'ok' });
  assert.equal(headerOf(sentHeaders!, 'authorization'), 'Bearer sk-legacy-bearer');
  assert.equal(JSON.stringify(sentHeaders).includes('sk-legacy-header-secret'), false,
    'R30: 请求头不得携带存量认证头明文');
}

/** R29：捕获 chat 请求真正传给 setTimeout 的超时值（不等待真实时钟）。 */
async function captureSetTimeoutDelays(run: () => Promise<void>): Promise<number[]> {
  const original = globalThis.setTimeout;
  const delays: number[] = [];
  (globalThis as unknown as { setTimeout: typeof setTimeout }).setTimeout = ((
    callback: (...args: any[]) => void,
    ms?: number,
    ...args: any[]
  ) => {
    delays.push(Number(ms));
    return original(callback, 0, ...args);
  }) as typeof setTimeout;
  try {
    await run();
  } finally {
    (globalThis as unknown as { setTimeout: typeof setTimeout }).setTimeout = original;
  }
  return delays;
}

/** R29：provider 已存 timeoutMs/headers 真正进入本地模型请求；不支持的 apiFormat fail-closed。 */
async function providerRequestCases(): Promise<void> {
  // 10a. 请求头合并（纯函数）：内置为底、用户覆盖、大小写不敏感去重、
  //      禁止 Host/Content-Length、空值/非法值丢弃、不改入参。
  const merged = mergeProviderRequestHeaders('sk-merge-secret', {
    'X-Tenant': ' acme ',
    'Content-Type': 'application/vnd.acf+json',
    Authorization: 'Token override',
    'X-Case': 'one',
    'x-case': 'two',
    Host: 'evil.example',
    'content-length': '999',
    'X-Empty': '',
    'X-Blank': '   ',
    'Bad Name': 'x',
    'X-Number': 7,
  });
  assert.equal(headerOf(merged, 'content-type'), 'application/vnd.acf+json', '用户 Content-Type 覆盖内置');
  assert.equal(headerOf(merged, 'authorization'), 'Token override', '用户 Authorization 覆盖内置');
  assert.equal(headerOf(merged, 'x-tenant'), 'acme', 'header 值 trim');
  assert.equal(headerOf(merged, 'x-case'), 'two', '同名 header 大小写不敏感，后者覆盖');
  assert.equal(headerOf(merged, 'host'), undefined, 'Host 不得被用户注入');
  assert.equal(headerOf(merged, 'content-length'), undefined, 'Content-Length 不得被用户注入');
  assert.equal(headerOf(merged, 'x-empty'), undefined, '空值不写入');
  assert.equal(headerOf(merged, 'x-blank'), undefined, '空白值不写入');
  assert.equal(headerOf(merged, 'x-number'), undefined, '非字符串值不写入');
  assert.equal(
    Object.keys(merged).filter((k) => k.toLowerCase() === 'content-type').length,
    1,
    'content-type 大小写不敏感去重后只剩一个',
  );
  assert.equal(Object.keys(merged).length, 4, '仅保留 content-type / authorization / x-tenant / x-case');

  // 空值不得覆盖内置头。
  const emptyOverride = mergeProviderRequestHeaders('sk-keep', { 'Content-Type': '  ', Authorization: '' });
  assert.equal(headerOf(emptyOverride, 'content-type'), 'application/json');
  assert.equal(headerOf(emptyOverride, 'authorization'), 'Bearer sk-keep');

  // 无 key / 无用户 headers 的基线。
  assert.deepEqual(mergeProviderRequestHeaders(undefined, undefined), { 'content-type': 'application/json' });
  assert.deepEqual(
    mergeProviderRequestHeaders('sk-bearer', undefined),
    { 'content-type': 'application/json', authorization: 'Bearer sk-bearer' },
  );
  const frozenHeaders = Object.freeze({ 'X-Frozen': 'ok' });
  assert.equal(mergeProviderRequestHeaders('k', frozenHeaders)['X-Frozen'], 'ok');
  assert.deepEqual(frozenHeaders, { 'X-Frozen': 'ok' }, '合并不得改调用方入参');

  // 10b0. 保存 → 读取 → 请求：经 saveLocalProvider 落盘的 timeoutMs/headers 真正生效。
  const savedStore = memoryStore();
  assert.deepEqual(saveLocalProvider(savedStore, {
    id: 'r29-saved',
    config: {
      kind: 'openai-compatible',
      baseUrl: 'https://r29.example.com/v1',
      model: 'r29-saved-model',
      apiKey: 'sk-r29-saved-secret',
      timeoutMs: 4321,
      headers: { 'X-Saved': 'yes' },
    },
  }), { saved: true });
  assert.equal(savedStore.rows[0].timeoutMs, 4321, 'timeoutMs 已落盘');
  assert.equal(savedStore.rows[0].headers?.['X-Saved'], 'yes', 'headers 已落盘');
  let savedHeaders: Record<string, string> | undefined;
  const savedDelays = await captureSetTimeoutDelays(async () => {
    const llm = resolveProviderLlm('r29-saved', savedStore, {
      fetchImpl: (async (_url, init) => {
        savedHeaders = init?.headers as Record<string, string>;
        return response({ choices: [{ message: { content: 'ok' } }] });
      }) as typeof fetch,
    });
    assert.deepEqual(
      await llm.chat({ messages: [{ role: 'user', content: 'hi' }] }),
      { ok: true, content: 'ok' },
    );
  });
  assert.deepEqual(savedDelays, [4321], '已存 timeoutMs 进入请求定时器');
  assert.equal(headerOf(savedHeaders!, 'x-saved'), 'yes', '已存 headers 进入请求');
  assert.equal(headerOf(savedHeaders!, 'authorization'), 'Bearer sk-r29-saved-secret');

  // 10b. wire：真实 resolveProviderLlm().chat() 带出合并后的 headers。
  let sentHeaders: Record<string, string> | undefined;
  let sentUrl = '';
  const headerStore = memoryStore();
  headerStore.rows.push({
    id: 'r29-headers', label: 'r29-headers', baseUrl: 'https://r29.example.com/v1',
    model: 'r29-model', enabled: true, apiKeyEnc: 'sk-r29-wire-secret',
    headers: {
      'X-Tenant': 'acme',
      'Content-Type': 'application/vnd.acf+json',
      Authorization: 'Token r29-override',
      Host: 'evil.example',
      'Content-Length': '42',
      'X-Empty': '',
    },
  });
  const headerLlm = resolveProviderLlm('r29-headers', headerStore, {
    fetchImpl: (async (url, init) => {
      sentUrl = String(url);
      sentHeaders = init?.headers as Record<string, string>;
      return response({ choices: [{ message: { content: 'ok' } }] });
    }) as typeof fetch,
  });
  assert.deepEqual(
    await headerLlm.chat({ messages: [{ role: 'user', content: 'hi' }] }),
    { ok: true, content: 'ok' },
  );
  assert.equal(sentUrl, 'https://r29.example.com/v1/chat/completions');
  assert.ok(sentHeaders, '必须发出 headers');
  assert.equal(headerOf(sentHeaders!, 'content-type'), 'application/vnd.acf+json');
  assert.equal(headerOf(sentHeaders!, 'authorization'), 'Bearer sk-r29-wire-secret',
    'R30: 存量 Authorization 头不得覆盖 API Key 派生的 Bearer');
  assert.equal(JSON.stringify(sentHeaders).includes('Token r29-override'), false,
    'R30: 存量认证头明文不得进入请求');
  assert.equal(headerOf(sentHeaders!, 'x-tenant'), 'acme');
  assert.equal(headerOf(sentHeaders!, 'host'), undefined, 'wire 请求不得带用户 Host');
  assert.equal(headerOf(sentHeaders!, 'content-length'), undefined, 'wire 请求不得带用户 Content-Length');
  assert.equal(headerOf(sentHeaders!, 'x-empty'), undefined);
  assert.ok(JSON.stringify(sentHeaders).includes('sk-r29-wire-secret'), 'API Key 派生的 Bearer 正常发送');
  const lowerNames = Object.keys(sentHeaders!).map((k) => k.toLowerCase());
  assert.equal(new Set(lowerNames).size, lowerNames.length, 'wire 请求头名大小写不敏感去重');

  // 10c. timeout 优先级（纯函数）：opts > provider > 默认；provider 钳到 1..600000。
  assert.equal(resolveProviderTimeoutMs(undefined, undefined), 60_000);
  assert.equal(resolveProviderTimeoutMs(undefined, 12_345), 12_345);
  assert.equal(resolveProviderTimeoutMs(undefined, 0), 60_000, 'provider.timeoutMs 非正数回落默认');
  assert.equal(resolveProviderTimeoutMs(undefined, -1), 60_000);
  assert.equal(resolveProviderTimeoutMs(undefined, Number.NaN), 60_000);
  assert.equal(resolveProviderTimeoutMs(undefined, Number.POSITIVE_INFINITY), 60_000);
  assert.equal(resolveProviderTimeoutMs(undefined, 1e9), 600_000, 'provider.timeoutMs 钳到 600000');
  assert.equal(resolveProviderTimeoutMs(undefined, 0.5), 1, '正小数钳到 1ms');
  assert.equal(resolveProviderTimeoutMs(undefined, 5000.9), 5000, '向下取整');
  assert.equal(resolveProviderTimeoutMs(5, 12_345), 5, 'opts.timeoutMs 最高优先');
  assert.equal(resolveProviderTimeoutMs(0, 12_345), 12_345, '非法 opts 回落 provider.timeoutMs');
  assert.equal(resolveProviderTimeoutMs(Number.NaN, 12_345), 12_345);

  // 10d. wire：实际传给 setTimeout 的延迟 = provider.timeoutMs；opts 覆盖它。
  const delayStore = memoryStore();
  delayStore.rows.push({
    id: 'r29-timeout', label: 'r29-timeout', baseUrl: 'http://127.0.0.1:1/v1',
    model: 'r29-timeout-model', enabled: true, timeoutMs: 12_345,
  });
  const providerDelays = await captureSetTimeoutDelays(async () => {
    const llm = resolveProviderLlm('r29-timeout', delayStore, {
      fetchImpl: (async () => response({ choices: [{ message: { content: 'ok' } }] })) as typeof fetch,
    });
    const out = await llm.chat({ messages: [{ role: 'user', content: 'hi' }] });
    assert.deepEqual(out, { ok: true, content: 'ok' });
  });
  assert.deepEqual(providerDelays, [12_345], 'provider.timeoutMs 必须进入请求定时器');
  const optsDelays = await captureSetTimeoutDelays(async () => {
    const llm = resolveProviderLlm('r29-timeout', delayStore, {
      timeoutMs: 77,
      fetchImpl: (async () => response({ choices: [{ message: { content: 'ok' } }] })) as typeof fetch,
    });
    const out = await llm.chat({ messages: [{ role: 'user', content: 'hi' }] });
    assert.deepEqual(out, { ok: true, content: 'ok' });
  });
  assert.deepEqual(optsDelays, [77], 'opts.timeoutMs 必须覆盖 provider.timeoutMs');

  // 10e. wire：provider.timeoutMs 到期真的 abort（不是只改变量）。
  const abortStore = memoryStore();
  abortStore.rows.push({
    id: 'r29-abort', label: 'r29-abort', baseUrl: 'http://127.0.0.1:1/v1',
    model: 'r29-abort-model', enabled: true, timeoutMs: 20,
  });
  const abortLlm = resolveProviderLlm('r29-abort', abortStore, {
    fetchImpl: (async (_url, init) => new Promise<Response>((_resolve, reject) => {
      (init?.signal as AbortSignal).addEventListener('abort', () => reject(new Error('aborted')));
    })) as typeof fetch,
  });
  const abortStartedAt = Date.now();
  const aborted = await abortLlm.chat({ messages: [{ role: 'user', content: 'hi' }] });
  assert.equal(aborted.ok, false);
  assert.match(aborted.error ?? '', /超时/);
  assert.ok(Date.now() - abortStartedAt < 2000, 'provider.timeoutMs=20 必须很快超时（不得回落 60s 默认）');

  // 10f. apiFormat 无实现 ⇒ fail-closed：零 fetch、可读错误、不回显 key/headers。
  assert.equal(providerApiFormatBlockReason('openai-completions'), null);
  assert.equal(providerApiFormatBlockReason(undefined), null);
  for (const apiFormat of ['anthropic-messages', 'openai-responses'] as const) {
    let fetchCalls = 0;
    const gateStore = memoryStore();
    gateStore.rows.push({
      id: `r29-${apiFormat}`, label: apiFormat, baseUrl: 'https://r29.example.com/v1', model: 'm',
      enabled: true, apiFormat, apiKeyEnc: 'sk-r29-gate-secret',
      headers: { 'X-Gate-Marker': 'gate-secret-header' },
      modelConfigs: { m: { thinkingBudget: 2048, reasoningEffort: 'high' } },
    });
    const gateLlm = resolveProviderLlm(`r29-${apiFormat}`, gateStore, {
      fetchImpl: (async () => {
        fetchCalls += 1;
        return response({ choices: [{ message: { content: 'wrong protocol' } }] });
      }) as typeof fetch,
    });
    const gateOut = await gateLlm.chat({ messages: [{ role: 'user', content: 'hi' }] });
    assert.equal(gateOut.ok, false, `${apiFormat} 必须 fail-closed`);
    assert.equal(gateOut.content, '');
    assert.ok((gateOut.error ?? '').includes(apiFormat), '错误必须点明不支持的 apiFormat');
    assert.match(gateOut.error ?? '', /chat\/completions/);
    // R31：apiFormat fail-closed 文案含「已拒绝发送」，不能被 classifyLocalFailure 误判成审批拒绝。
    const gateFailure = classifyLocalFailure(new Error(gateOut.error ?? ''));
    assert.notEqual(gateFailure.code, 'approval_denied', `${apiFormat} 阻断不得落 approval_denied`);
    assert.equal(gateFailure.code, 'llm_unauthorized', `${apiFormat} 阻断应归模型配置错误`);
    assert.equal(gateFailure.retryable, false);
    assert.doesNotMatch(gateFailure.hint, /审批/);
    assert.equal(fetchCalls, 0, `${apiFormat} 不得按 chat/completions 发出请求`);
    assert.equal((gateOut.error ?? '').includes('sk-r29-gate-secret'), false, '错误不得回显 apiKey');
    assert.equal((gateOut.error ?? '').includes('gate-secret-header'), false, '错误不得回显用户 header 值');
  }

  // 10g. 错误文本不得回显 apiKey（服务端/传输层把 Authorization 带进消息时也要抹掉）。
  const leakStore = memoryStore();
  leakStore.rows.push({
    id: 'r29-leak', label: 'r29-leak', baseUrl: 'https://r29.example.com/v1', model: 'm',
    enabled: true, apiKeyEnc: 'sk-r29-leak-secret', headers: { 'X-Leak': 'header-secret' },
  });
  const leakHttp = resolveProviderLlm('r29-leak', leakStore, {
    fetchImpl: (async () => response({ error: { message: 'bad auth sk-r29-leak-secret' } }, 401)) as typeof fetch,
  });
  const leakHttpOut = await leakHttp.chat({ messages: [{ role: 'user', content: 'hi' }] });
  assert.equal(leakHttpOut.ok, false);
  assert.equal((leakHttpOut.error ?? '').includes('sk-r29-leak-secret'), false, 'HTTP 错误不得回显 apiKey');
  assert.equal((leakHttpOut.error ?? '').includes('header-secret'), false, 'HTTP 错误不得回显用户 header');
  const leakThrow = resolveProviderLlm('r29-leak', leakStore, {
    fetchImpl: (async () => { throw new Error('transport echoed sk-r29-leak-secret'); }) as typeof fetch,
  });
  const leakThrowOut = await leakThrow.chat({ messages: [{ role: 'user', content: 'hi' }] });
  assert.equal(leakThrowOut.ok, false);
  assert.equal((leakThrowOut.error ?? '').includes('sk-r29-leak-secret'), false, '传输错误不得回显 apiKey');
}

/**
 * R32 P2-8 + R33 P2-12：testLocalProvider SSRF 闸自检。
 * 危险段/未保存私网/rebinding 解析拒绝且零 fetch；loopback 与已保存同源私网放行；
 * 公网域名 DNS 预检通过后正常连通，不回归；测试请求禁止跟随 3xx 重定向。
 */
async function providerSsrfCases(): Promise<void> {
  async function runGate(opts: {
    store?: LocalProviderConfigStore;
    baseUrl: string;
    id?: string;
    dns?: { addresses: Array<{ address: string; family: number }>; failCode?: string };
  }) {
    const store = opts.store ?? memoryStore();
    const fetchCalls: string[] = [];
    const fetchInits: Array<RequestInit | undefined> = [];
    const dnsCalls: string[] = [];
    const dnsLookup: ProviderTestDnsLookup = async (hostname) => {
      dnsCalls.push(hostname);
      if (opts.dns?.failCode) {
        const err = new Error(`dns ${opts.dns.failCode}`) as NodeJS.ErrnoException;
        err.code = opts.dns.failCode;
        throw err;
      }
      return opts.dns?.addresses ?? [];
    };
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      fetchCalls.push(url);
      fetchInits.push(init);
      const body = [{ id: 'gpt-4o-mini' }, { id: 'bge-m3' }];
      return {
        ok: true,
        status: 200,
        json: async () => body,
        text: async () => JSON.stringify(body),
      } as Response;
    }) as typeof fetch;
    const result = await testLocalProvider(
      store,
      { id: opts.id, baseUrl: opts.baseUrl },
      { fetchImpl, dnsLookup },
    );
    return { result, fetchCalls, fetchInits, dnsCalls };
  }

  // 1. 元数据/链路本地/未指定/多播/保留字面量 ⇒ 拒绝，零 fetch 零 DNS。
  for (const blocked of [
    'http://169.254.169.254/v1',
    'http://169.254.1.5/v1',
    'http://0.0.0.0/v1',
    'http://224.0.0.1/v1',
    'http://255.255.255.255/v1',
  ]) {
    const r = await runGate({ baseUrl: blocked });
    assert.equal(r.result.ok, false, `${blocked} 必须被拒绝`);
    assert.equal(r.fetchCalls.length, 0, `${blocked} 不得发起 fetch`);
    assert.equal(r.dnsCalls.length, 0, `${blocked} 不得做 DNS 解析`);
  }

  // 2. 未保存草稿指向 RFC1918 / CGNAT 私网 ⇒ 拒绝，零 fetch。
  for (const priv of ['http://192.168.1.10/v1', 'http://10.0.0.8/v1', 'http://172.16.3.4/v1']) {
    const r = await runGate({ baseUrl: priv });
    assert.equal(r.result.ok, false, `${priv} 未保存必须拒绝`);
    assert.equal(r.fetchCalls.length, 0, `${priv} 不得发起 fetch`);
  }

  // 3. loopback 在未保存状态下仍可测通（本机 LM Studio / Ollama 接入 UX 不可破坏）。
  for (const loop of ['http://127.0.0.1:1234/v1', 'http://localhost:11434/v1', 'http://[::1]:1234/v1']) {
    const r = await runGate({ baseUrl: loop });
    assert.equal(r.result.ok, true, `${loop} 应放行并测通：${r.result.message}`);
    assert.equal(r.fetchCalls.length, 1, `${loop} 应发起一次 fetch`);
    assert.equal(r.fetchInits[0]?.redirect, 'error', `${loop} 测试请求必须带 redirect:'error'`);
    assert.deepEqual(r.result.models, ['gpt-4o-mini', 'bge-m3']);
  }

  // 4. 已保存同源私网放行；不同源私网仍拒绝。
  const savedStore = memoryStore();
  saveLocalProvider(savedStore, {
    id: 'lan-llm',
    config: { kind: 'openai-compatible', baseUrl: 'http://192.168.1.50:11434/v1', model: 'm' },
  });
  const same = await runGate({ store: savedStore, baseUrl: 'http://192.168.1.50:11434/v1' });
  assert.equal(same.result.ok, true, '已保存同源私网应放行');
  assert.equal(same.fetchCalls.length, 1);
  const other = await runGate({ store: savedStore, baseUrl: 'http://192.168.1.99:11434/v1' });
  assert.equal(other.result.ok, false, '不同源私网必须拒绝');
  assert.equal(other.fetchCalls.length, 0);

  // 5. 域名 DNS 预检：解析到私网/loopback/链路本地 ⇒ 拒绝，零 fetch。
  const reboundCases: Array<[string, Array<{ address: string; family: number }>]> = [
    ['http://rebind.example/v1', [{ address: '192.168.1.10', family: 4 }]],
    ['http://rebind2.example/v1', [{ address: '127.0.0.1', family: 4 }]],
    ['http://rebind3.example/v1', [{ address: '169.254.1.5', family: 4 }]],
  ];
  for (const [url, addrs] of reboundCases) {
    const r = await runGate({ baseUrl: url, dns: { addresses: addrs } });
    assert.equal(r.result.ok, false, `${url} 解析到内网必须拒绝`);
    assert.equal(r.fetchCalls.length, 0);
  }

  // 6. DNS 解析失败 ⇒ 拒绝，文案稳定且不回显解析结果。
  const nx = await runGate({
    baseUrl: 'http://nohost.example/v1',
    dns: { addresses: [], failCode: 'ENOTFOUND' },
  });
  assert.equal(nx.result.ok, false);
  assert.equal(nx.fetchCalls.length, 0);
  assert.notEqual(nx.result.message, '');

  // 7. 公网域名解析到公网 IP ⇒ 正常流程不回归。
  const pub = await runGate({
    baseUrl: 'https://api.example.com/v1',
    dns: { addresses: [{ address: '93.184.216.34', family: 4 }] },
  });
  assert.equal(pub.result.ok, true, `公网应测通：${pub.result.message}`);
  assert.equal(pub.fetchCalls.length, 1);

  // 8. 非 http(s) 协议 / 非法 URL ⇒ 拒绝。
  const ftp = await runGate({ baseUrl: 'ftp://127.0.0.1/v1' });
  assert.equal(ftp.result.ok, false);
  assert.match(ftp.result.message, /不支持的协议/);
  const bad = await runGate({ baseUrl: 'not a url' });
  assert.equal(bad.result.ok, false);
  assert.equal(bad.fetchCalls.length, 0);

  // 9. R33 P2-12：fetch 必须禁用重定向，防止 302 到 metadata/内网绕过只校验初始 URL 的 SSRF 闸。
  assert.equal(pub.fetchInits[0]?.redirect, 'error', '公网域名测试请求必须带 redirect:error');
  assert.equal(same.fetchInits[0]?.redirect, 'error', '已保存同源私网测试请求也必须带 redirect:error');

  // 9a. 遵循 fetch 语义的替身：redirect:'error' 遇 3xx 以 TypeError 拒绝；漏选项（默认 follow）会访问 metadata。
  const redirectBase = 'https://public-redirect.example/v1';
  const metadataUrl = 'http://169.254.169.254/latest/meta-data/';
  let fetchAttempts = 0;
  let metadataHits = 0;
  const redirectingFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const target = String(input);
    fetchAttempts += 1;
    if (target === metadataUrl) {
      metadataHits += 1;
      return { ok: true, status: 200, json: async () => [{ id: 'metadata-leak' }] } as Response;
    }
    assert.equal(target, `${redirectBase}/models`, '首次请求应指向测试基址的 /models');
    const mode = init?.redirect ?? 'follow'; // fetch 未指定 redirect 时默认为 follow
    if (mode === 'error') throw new TypeError('fetch failed'); // 3xx + redirect:'error' 被拒绝
    if (mode === 'manual') {
      return {
        ok: false,
        status: 302,
        headers: new Headers({ location: metadataUrl }),
        json: async () => { throw new Error('302 响应不得解析 body'); },
      } as unknown as Response;
    }
    // 默认 follow：3xx 被自动跟随到 Location，内网/元数据地址被访问。
    metadataHits += 1;
    return { ok: true, status: 200, json: async () => [{ id: 'metadata-leak' }] } as Response;
  }) as typeof fetch;
  const redirected = await testLocalProvider(
    memoryStore(),
    { baseUrl: redirectBase, apiKey: 'sk-redirect-secret' },
    {
      fetchImpl: redirectingFetch,
      dnsLookup: async () => [{ address: '93.184.216.34', family: 4 }],
    },
  );
  assert.equal(redirected.ok, false, '重定向必须 fail-closed');
  assert.equal(fetchAttempts, 1, '只允许对初始 URL 发起一次 fetch，不得跟随');
  assert.equal(metadataHits, 0, '不得访问 Location 指向的 metadata 地址');
  assert.equal(redirected.models, undefined, '重定向不得产出 models');
  assert.equal(redirected.message.includes('169.254.169.254'), false, '错误文案不得回显内网地址');
  assert.equal(redirected.message.includes('sk-redirect-secret'), false, '错误文案不得回显 apiKey');

  // 9b. fetchImpl 直接交出 302（ok:false）时同样判失败、不解析 body、不再发起第二次请求。
  let manualCalls = 0;
  const returned302 = await testLocalProvider(
    memoryStore(),
    { baseUrl: redirectBase },
    {
      fetchImpl: (async () => {
        manualCalls += 1;
        return {
          ok: false,
          status: 302,
          headers: new Headers({ location: metadataUrl }),
          json: async () => { throw new Error('302 响应不得解析 body'); },
          text: async () => '',
        } as unknown as Response;
      }) as typeof fetch,
      dnsLookup: async () => [{ address: '93.184.216.34', family: 4 }],
    },
  );
  assert.equal(returned302.ok, false, '302 响应不得视为连通成功');
  assert.match(returned302.message, /302/, '302 应走 HTTP 错误分支');
  assert.equal(manualCalls, 1, '仅一次 fetch');
  assert.equal(returned302.models, undefined);
}

async function main(): Promise<void> {
  setSafeStorageLoader(adapter);
  const store = memoryStore();
  const config: LocalProviderConfig = {
    kind: 'openai-compatible',
    baseUrl: 'http://127.0.0.1:11434/v1/',
    apiKey: 'sk-selftest-secret',
    model: 'qwen2.5:7b',
    temperature: 0.2,
    maxTokens: 512,
  };

  // 1. URL 归一化与掩码
  assert.equal(chatCompletionsUrl(config.baseUrl), 'http://127.0.0.1:11434/v1/chat/completions');
  assert.equal(chatCompletionsUrl('http://x/v1/chat/completions'), 'http://x/v1/chat/completions');
  assert.equal(maskBaseUrl(config.baseUrl).includes('11434'), true);
  assert.equal(maskBaseUrl(config.baseUrl).includes('sk-'), false);

  // 2. 保存加密 + 列表脱敏
  assert.deepEqual(saveLocalProvider(store, { id: 'local-1', config }), { saved: true });
  assert.equal(providerKeyIsEncrypted(store.rows[0]), true);
  assert.equal(JSON.stringify(store.rows).includes('sk-selftest-secret'), false);
  const views = getProviderViews(store);
  assert.equal(views.length, 1);
  assert.equal(views[0].apiKeyMasked, true);
  assert.equal(views[0].apiKeyPlaintext, false, '加密信封的 key 不报明文');
  assert.equal(views[0].model, 'qwen2.5:7b');
  assert.equal(JSON.stringify(views).includes('sk-selftest-secret'), false);

  // 3. fetch 直连成功 + 认证头 + 按 model 字符串解析 provider
  let seen: RequestInit | null = null;
  const llm = resolveProviderLlm('qwen2.5:7b', store, {
    fetchImpl: (async (_url, init) => {
      seen = init ?? null;
      return response({ choices: [{ message: { content: '{"ok":true}' } }] });
    }) as typeof fetch,
  });
  const out = await llm.chat({ messages: [{ role: 'user', content: 'hi' }] });
  assert.deepEqual(out, { ok: true, content: '{"ok":true}' });
  assert.equal((seen as any).method, 'POST');
  assert.equal((seen as any).headers.authorization, 'Bearer sk-selftest-secret');
  const body = JSON.parse(String((seen as any).body));
  assert.equal(body.model, 'qwen2.5:7b');
  assert.equal(body.max_tokens, 512);

  // 4. 错误归一化（HTTP 500）
  const failed = resolveProviderLlm('local-1', store, {
    fetchImpl: (async () => response({ error: { message: 'boom' } }, 500)) as typeof fetch,
  });
  const err = await failed.chat({ messages: [{ role: 'user', content: 'x' }] });
  assert.equal(err.ok, false);
  assert.equal(err.content, '');
  assert.match(err.error ?? '', /500/);
  assert.match(err.error ?? '', /boom/);

  // 5. 超时归一化 + 空 provider 明确报错
  const slow = resolveProviderLlm('local-1', store, {
    timeoutMs: 5,
    fetchImpl: (async (_url, init) => new Promise<Response>((_resolve, reject) => {
      (init?.signal as AbortSignal).addEventListener('abort', () => reject(new Error('aborted')));
    })) as typeof fetch,
  });
  const timeout = await slow.chat({ messages: [{ role: 'user', content: 'x' }] });
  assert.equal(timeout.ok, false);
  assert.match(timeout.error ?? '', /超时/);
  assert.throws(() => resolveProviderLlm('missing', memoryStore()), /请先配置本地模型/);

  // 6. ADR-012 兼容降级：无 keyring 时带 key 的 provider 仍能保存（明文 + warn），
  //    严格模式（EXECUTOR_REQUIRE_ENCRYPTED_TOKEN）才 fail-closed。
  setSafeStorageLoader(null);
  const noKeyring = memoryStore();
  const savedPlain = saveLocalProvider(noKeyring, {
    id: 'no-keyring',
    config: { kind: 'openai-compatible', baseUrl: 'http://127.0.0.1:1/v1', model: 'm', apiKey: 'sk-plain' },
  });
  assert.deepEqual(savedPlain, { saved: true }, '默认兼容模式必须能保存（离线起步不卡死）');
  assert.equal(noKeyring.rows[0].apiKeyEnc, 'sk-plain', '无 keyring 存明文');
  assert.equal(providerKeyIsEncrypted(noKeyring.rows[0]), false, '如实标记未加密');
  assert.equal(decryptToken(noKeyring.rows[0].apiKeyEnc), 'sk-plain', '明文路径可读回');
  const plainViews = getProviderViews(noKeyring);
  assert.equal(plainViews[0].apiKeyMasked, true, '明文 key 仍然只报"已配置"');
  assert.equal(plainViews[0].apiKeyPlaintext, true, '明文 key 必须如实报 apiKeyPlaintext=true');
  // 无 key / 空态一律 false：警告不得在空态或"未配置密钥"的 provider 上出现。
  const emptyKeyring = memoryStore();
  emptyKeyring.rows.push({ id: 'no-key', label: 'no-key', baseUrl: 'http://x/v1', model: 'm', enabled: true });
  const emptyViews = getProviderViews(emptyKeyring);
  assert.equal(emptyViews[0].apiKeyMasked, false);
  assert.equal(emptyViews[0].apiKeyPlaintext, false, '无 key 的 provider 不报明文');
  assert.equal(getProviderViews(memoryStore()).length, 0, '空态列表无 provider');
  process.env.EXECUTOR_REQUIRE_ENCRYPTED_TOKEN = '1';
  try {
    assert.throws(
      () => saveLocalProvider(memoryStore(), {
        id: 'strict', config: { kind: 'openai-compatible', baseUrl: 'http://x/v1', model: 'm', apiKey: 'sk-x' },
      }),
      /严格模式/,
    );
  } finally {
    delete process.env.EXECUTOR_REQUIRE_ENCRYPTED_TOKEN;
  }

  // 7. P2-A：baseUrl origin 变更时，掩码/未提供的 apiKey 不得复用旧 key。
  //    旧实现只按 `key === '******'` 保留旧 apiKeyEnc，baseUrl 可任意改写 ⇒
  //    下一次请求会把 Bearer key 发到攻击者 host。
  setSafeStorageLoader(adapter);
  {
    const originStore = memoryStore();
    const originConfig: LocalProviderConfig = {
      kind: 'openai-compatible',
      baseUrl: 'https://api.example.com/v1',
      model: 'origin-model',
      apiKey: 'sk-origin-secret',
    };
    saveLocalProvider(originStore, { id: 'origin-guard', config: originConfig });
    const originalRecord = { ...originStore.rows[0] };

    // 7a. 未提供 apiKey + 换到攻击者 origin ⇒ 拒绝且旧配置原样保留（不静默丢 key）。
    assert.throws(
      () => saveLocalProvider(originStore, {
        id: 'origin-guard',
        config: { kind: 'openai-compatible', baseUrl: 'https://evil.example.com/v1', model: 'origin-model' },
      }),
      /baseUrl 变更后需重新输入 API Key/,
    );
    assert.equal(originStore.rows[0].baseUrl, originalRecord.baseUrl, '拒绝保存不得写入新 baseUrl');
    assert.equal(originStore.rows[0].apiKeyEnc, originalRecord.apiKeyEnc, '拒绝保存不得丢/迁旧 key');

    // 拒绝后下一次请求仍只发往旧 origin、只带旧 key（不产生向 evil 的请求）。
    let seenUrl = '';
    let seenAuth = '';
    const guardedLlm = resolveProviderLlm('origin-guard', originStore, {
      fetchImpl: (async (url, init) => {
        seenUrl = String(url);
        seenAuth = String((init?.headers as Record<string, string> | undefined)?.authorization ?? '');
        return response({ choices: [{ message: { content: 'ok' } }] });
      }) as typeof fetch,
    });
    assert.deepEqual(await guardedLlm.chat({ messages: [{ role: 'user', content: 'x' }] }), { ok: true, content: 'ok' });
    assert.equal(seenUrl, 'https://api.example.com/v1/chat/completions');
    assert.equal(seenAuth, 'Bearer sk-origin-secret');

    // 7b. 掩码哨兵同样不得跨 origin 复用。
    assert.throws(
      () => saveLocalProvider(originStore, {
        id: 'origin-guard',
        config: { kind: 'openai-compatible', baseUrl: 'https://evil.example.com/v1', model: 'origin-model', apiKey: '******' },
      }),
      /baseUrl 变更后/,
    );

    // 7c. 同 origin：默认端口归一（443 省略）与路径变化 ⇒ 允许，旧 key 保留。
    assert.equal(providerBaseUrlOrigin('https://api.example.com/v1'), 'https://api.example.com');
    assert.equal(providerBaseUrlOrigin('https://api.example.com:443/v2'), 'https://api.example.com');
    assert.equal(isSameProviderOrigin('https://api.example.com', 'https://api.example.com:443'), true);
    assert.equal(isSameProviderOrigin('http://api.example.com', 'http://api.example.com:80'), true);
    assert.equal(isSameProviderOrigin('https://API.example.com/v1', 'https://api.example.com/v2'), true,
      'host 大小写归一且路径不参与 origin');
    assert.equal(isSameProviderOrigin('https://api.example.com', 'http://api.example.com'), false, 'scheme 变化算变更');
    assert.equal(isSameProviderOrigin('https://api.example.com', 'https://api.example.com:8443'), false, '非默认端口算变更');
    assert.equal(isSameProviderOrigin('not a url', 'https://api.example.com'), false, '非法 URL fail-closed');
    assert.deepEqual(
      saveLocalProvider(originStore, {
        id: 'origin-guard',
        config: { kind: 'openai-compatible', baseUrl: 'https://api.example.com:443/v2', model: 'origin-model-2' },
      }),
      { saved: true },
    );
    assert.equal(originStore.rows[0].apiKeyEnc, originalRecord.apiKeyEnc, '同 origin 掩码复用旧 key');
    assert.equal(originStore.rows[0].baseUrl, 'https://api.example.com:443/v2');

    // 7d. 换 origin 但显式提供新 key ⇒ 允许并用新 key。
    assert.deepEqual(
      saveLocalProvider(originStore, {
        id: 'origin-guard',
        config: { kind: 'openai-compatible', baseUrl: 'https://new.example.com/v1', model: 'origin-model', apiKey: 'sk-new-secret' },
      }),
      { saved: true },
    );
    assert.equal(decryptToken(originStore.rows[0].apiKeyEnc), 'sk-new-secret');

    // 7e. 换 origin 且显式传空串（清空 key）⇒ 允许，不残留旧 key。
    assert.deepEqual(
      saveLocalProvider(originStore, {
        id: 'origin-guard',
        config: { kind: 'openai-compatible', baseUrl: 'https://new2.example.com/v1', model: 'origin-model', apiKey: '' },
      }),
      { saved: true },
    );
    assert.equal(originStore.rows[0].apiKeyEnc, undefined, '显式清空后不得复用旧 key');

    // 7f. 旧 provider 本来就没有 key：换 origin 不拦截（无泄露面）。
    const keylessStore = memoryStore();
    saveLocalProvider(keylessStore, {
      id: 'keyless',
      config: { kind: 'openai-compatible', baseUrl: 'http://a.example.com/v1', model: 'm' },
    });
    assert.deepEqual(saveLocalProvider(keylessStore, {
      id: 'keyless',
      config: { kind: 'openai-compatible', baseUrl: 'http://b.example.com/v1', model: 'm' },
    }), { saved: true });
    assert.equal(keylessStore.rows[0].baseUrl, 'http://b.example.com/v1');
  }

  // 8/9. R23：思考字段请求体 + ConfigStore 落盘消毒（拆到顶层函数以守住 main 体量上限）
  await reasoningRequestBodyCases();
  await configStoreSanitizeCases();
  await providerHeaderSecretCases();

  // 10. R29：已存 timeoutMs/headers 进入请求 + 不支持的 apiFormat fail-closed。
  await providerRequestCases();

  // 11. R32 P2-8：testLocalProvider SSRF 闸。
  await providerSsrfCases();

  console.log('local-agent/provider selftest ok (11 cases)');
}

main().catch((err) => { console.error(err); process.exitCode = 1; });
