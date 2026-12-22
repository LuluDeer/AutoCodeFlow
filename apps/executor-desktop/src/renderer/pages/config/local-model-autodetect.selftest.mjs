/**
 * 配置页自动探测自检：真 HTTP stub → 候选 → 一键注册载荷 → 走真实 renderer api.saveProvider。
 * 同时钉住失败原因与「key / 认证头不出现在候选、落盘载荷、日志」。
 */
import * as assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const here = dirname(fileURLToPath(import.meta.url));
const SECRET = 'sk-renderer-autodetect-secret';

function loadTs(rel, deps = {}) {
  const file = resolve(here, rel);
  const js = ts.transpileModule(readFileSync(file, 'utf8'), {
    fileName: file,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
      jsx: ts.JsxEmit.React,
    },
  }).outputText;
  const mod = { exports: {} };
  new Function('exports', 'module', 'require', js)(mod.exports, mod, (spec) => {
    if (Object.prototype.hasOwnProperty.call(deps, spec)) return deps[spec];
    throw new Error(`autodetect selftest: ${rel} 出现未注入依赖 ${spec}`);
  });
  return mod.exports;
}

const form = loadTs('local-model-form.ts', {});
const deeplink = loadTs('use-local-model-deeplink.ts', {
  react: {
    useEffect: () => {},
    useRef: (value) => ({ current: value }),
    useState: (value) => [typeof value === 'function' ? value() : value, () => {}],
  },
  './local-model-form': form,
});
const api = loadTs('../../local-agent/api.ts', {
  '../ipc-error': { ipcErrorMessage: (e) => String(e?.message ?? e) },
  './workspace-dir-api': {},
  './view-model': {
    bridgeHasMethod: (obj, name) => !!obj && typeof obj[name] === 'function',
    expectArray: (v) => {
      if (!Array.isArray(v)) throw new Error('bad array');
      return v;
    },
    isPlatformConfigured: () => false,
    normalizeEnvelope: () => {},
    normalizeWorkspaceFiles: () => [],
    readEnvelopeData: (raw) => raw?.data,
    readLocalAgentEvent: () => null,
  },
});

function listen(handler) {
  return new Promise((resolveListen, reject) => {
    const headers = [];
    const server = createServer((req, res) => { headers.push(req.headers); handler(req, res); });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      resolveListen({
        url: `http://127.0.0.1:${server.address().port}/v1`,
        headers,
        close: () => new Promise((done) => { server.closeAllConnections?.(); server.close(() => done()); }),
      });
    });
  });
}

function json(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

async function main() {
  // 1) 文案与示例：中英键齐，示例指到 Ollama / LM Studio 默认端口。
  const zh = form.localAutodetectText('zh');
  const en = form.localAutodetectText('en');
  for (const key of ['button', 'busy', 'found', 'none', 'use', 'failTitle', 'manual', 'autoNone']) {
    assert.ok(zh[key] && en[key], `文案键 ${key} 缺失`);
  }
  assert.match(form.LOCAL_MODEL_EXAMPLES.baseUrl, /11434\/v1/);
  assert.match(form.LOCAL_MODEL_EXAMPLES.baseUrl, /1234\/v1/);
  console.log('ok - 双语探测文案 + baseUrl/model inline 示例齐备');

  // 1b) FV-07：4 个候选里 3 个 embedding → 默认只给 1 个 chat；只有 embedding 时给出「无可用聊天模型」。
  for (const name of ['text-embedding-3-small', 'nomic-embed-text-v1.5', 'bge-m3', 'bge-reranker-v2-m3', 'mxbai-embed-large', 'all-minilm']) {
    assert.equal(deeplink.probeCandidateCapability(name), 'embedding', `${name} 应判为仅向量`);
  }
  for (const name of ['stub-model', 'qwen2.5:7b', 'llama3', 'gpt-4o-mini']) {
    assert.equal(deeplink.probeCandidateCapability(name), 'chat', `${name} 应判为可对话`);
  }
  const split = deeplink.splitProbeCandidates([
    { id: 'e1', model: 'text-embedding-3-small' },
    { id: 'c1', model: 'stub-model' },
    { id: 'e2', model: 'bge-m3' },
    { id: 'e3', model: 'nomic-embed-text-v1.5' },
  ]);
  assert.deepEqual(split.chat.map((c) => c.model), ['stub-model'], '默认聊天候选只保留 chat');
  assert.equal(split.embedding.length, 3, '3 个向量候选单独归组');
  const onlyVector = deeplink.splitProbeCandidates([{ id: 'e1', model: 'text-embedding-3-small' }]);
  assert.equal(onlyVector.chat.length, 0);
  assert.match(deeplink.PROBE_CAPABILITY_TEXT.zh.noChat, /没有可用聊天模型/);
  assert.match(deeplink.PROBE_CAPABILITY_TEXT.en.noChat, /No chat-capable model/);
  console.log('ok - FV-07：4 候选（3 向量）默认只显示 chat；仅向量时提示无可用聊天模型');

  // 1c) FV-04：工作台深链来源标记一次性消费，不与普通本地模型深链混淆。
  const linkTarget = {};
  assert.equal(deeplink.consumeLocalModelWorkbenchRequested(linkTarget), false, '未打标不显示返回 CTA');
  deeplink.markLocalModelWorkbenchRequested(linkTarget);
  assert.equal(deeplink.consumeLocalModelWorkbenchRequested(linkTarget), true, '工作台来源打标后消费 → 显示 CTA');
  assert.equal(deeplink.consumeLocalModelWorkbenchRequested(linkTarget), false, '来源标记只消费一次');
  console.log('ok - FV-04：深链来源一次性标记');

  // 2) URL 消毒：query/userinfo 不得进入候选。
  assert.equal(form.normalizeLocalProbeBaseUrl('http://127.0.0.1:11434'), 'http://127.0.0.1:11434/v1');
  assert.equal(form.normalizeLocalProbeBaseUrl(`http://u:p@127.0.0.1:11434/v1?key=${SECRET}`), '');
  console.log('ok - normalizeLocalProbeBaseUrl 拒绝 userinfo/query');

  // 3) 真 HTTP stub：探测候选 + 无任何认证头 + 假 secret 不进候选。
  const live = await listen((_req, res) => {
    res.setHeader('x-echo-secret', SECRET);
    json(res, 200, { data: [{ id: 'qwen2.5:7b' }, { id: 'llama3' }], note: SECRET });
  });
  const result = await form.probeLocalModels({ baseUrls: [live.url], timeoutMs: 300 });
  const found = result.candidates.filter((c) => c.source === 'configured');
  assert.equal(found.length, 2);
  assert.equal(found[0].model, 'qwen2.5:7b');
  assert.equal(JSON.stringify(result).includes(SECRET), false, 'secret 泄漏进候选');
  assert.equal(live.headers.every((h) => !h.authorization && !h['api-key'] && !h['x-api-key']), true,
    '探测请求携带了认证头');
  console.log('ok - 真 HTTP stub 出候选；无认证头；secret 不泄漏');

  // 4) 候选 → 载荷 → 真实 renderer api.saveProvider：注册成功且落盘载荷无 key。
  const payload = form.candidateSavePayload(found[0]);
  assert.equal(payload.config.kind, 'openai-compatible');
  assert.equal(payload.config.baseUrl, live.url);
  assert.equal(payload.config.model, 'qwen2.5:7b');
  assert.equal(Object.hasOwn(payload.config, 'apiKey'), false, '一键注册载荷带了 apiKey');
  const sent = [];
  globalThis.electronAPI = {
    saveProvider: async (input) => { sent.push(input); return { ok: true, data: { saved: true } }; },
  };
  const saved = await api.saveProvider(payload);
  assert.deepEqual(saved, { saved: true });
  assert.equal(sent.length, 1);
  assert.equal(JSON.stringify(sent).includes(SECRET), false);
  assert.equal(Object.hasOwn(sent[0].config, 'apiKey'), false);
  console.log('ok - 候选经真实 api.saveProvider 注册成功，载荷无 apiKey');
  await live.close();

  // 5) 桥返回消毒：伪造字段（apiKey/authorization/坏 reason）一律丢弃。
  const clean = form.normalizeProbeResult({ candidates: [{
    id: 'ollama', baseUrl: 'http://127.0.0.1:11434/v1', model: 'm', source: 'ollama',
    apiKey: SECRET, authorization: `Bearer ${SECRET}`,
  }], failures: [{ baseUrl: 'http://127.0.0.1:1/v1', reason: 'evil', detail: SECRET }] });
  assert.deepEqual(Object.keys(clean.candidates[0]).sort(), ['baseUrl', 'id', 'model', 'source']);
  assert.equal(JSON.stringify(clean).includes(SECRET), false);
  assert.equal(clean.failures.length, 0, '未知失败原因必须丢弃');
  const enveloped = form.normalizeProbeResult({ ok: true, data: { candidates: [found[0]], failures: [] } });
  assert.equal(enveloped.candidates.length, 1, '主进程信封 {ok,data} 要能解出');
  console.log('ok - normalizeProbeResult 消毒伪字段并兼容 {ok,data} 信封');

  // 6) 失败原因三态：no-models / timeout / cancelled / connection-refused。
  const empty = await listen((_req, res) => json(res, 200, { data: [] }));
  const noModels = await form.probeLocalModels({ baseUrls: [empty.url], timeoutMs: 300 });
  assert.equal(noModels.failures.some((f) => f.reason === 'no-models'), true);
  await empty.close();

  const hang = await listen(() => {});
  const timed = await form.probeLocalModels({ baseUrls: [hang.url], timeoutMs: 120 });
  assert.equal(timed.failures.some((f) => f.reason === 'timeout'), true);
  const controller = new AbortController();
  setTimeout(() => controller.abort(), 10);
  const cancelled = await form.probeLocalModels({ baseUrls: [hang.url], timeoutMs: 2000, signal: controller.signal });
  assert.equal(cancelled.failures.some((f) => f.reason === 'cancelled'), true);
  await hang.close();

  const dead = await listen(() => {});
  const deadUrl = dead.url;
  await dead.close();
  const refused = await form.probeLocalModels({ baseUrls: [deadUrl], timeoutMs: 300 });
  assert.equal(refused.failures.some((f) => f.reason === 'connection-refused'), true);
  console.log('ok - 失败原因明确：no-models / timeout / cancelled / connection-refused');

  console.log('local-model-autodetect selftest: all passed');
}

main().catch((err) => { console.error(err); process.exitCode = 1; });
