/**
 * 本机 provider 自动探测自检：真 HTTP stub（node:http）走完整探测 → 注册路径。
 * 断言四类失败原因、URL 消毒，以及 key / 敏感头绝不进候选或落盘。
 */
import * as assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  getProviderViews,
  normalizeProbeBaseUrl,
  probeModelCapability,
  probeLocalProviders,
  registerProbeCandidate,
  type LocalAgentProviderRecord,
  type LocalProviderConfigStore,
  type ProbeFailureReason,
} from './provider';

const SECRET = 'sk-selftest-secret-never-leak';
const KNOWN_REASONS: ProbeFailureReason[] = [
  'connection-refused', 'timeout', 'cancelled', 'no-models', 'http-error', 'invalid-response',
];

interface Stub {
  url: string;
  headers: Record<string, string | string[] | undefined>[];
  close: () => Promise<void>;
}

function listen(handler: (req: IncomingMessage, res: ServerResponse) => void): Promise<Stub> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string | string[] | undefined>[] = [];
    const server: Server = createServer((req, res) => {
      headers.push(req.headers);
      handler(req, res);
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const port = (server.address() as AddressInfo).port;
      resolve({
        url: `http://127.0.0.1:${port}/v1`,
        headers,
        close: () => new Promise<void>((done) => {
          server.closeAllConnections?.();
          server.close(() => done());
        }),
      });
    });
  });
}

function memoryStore(): LocalProviderConfigStore & { rows: LocalAgentProviderRecord[] } {
  const rows: LocalAgentProviderRecord[] = [];
  return {
    rows,
    getLocalAgentProviders: () => rows.map((r) => ({ ...r })),
    setLocalAgentProviders: (next) => { rows.splice(0, rows.length, ...next.map((r) => ({ ...r }))); },
  };
}

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

async function main(): Promise<void> {
  // 1) URL 消毒：userinfo / query / fragment 一律拒绝；三种写法归一到 /v1。
  assert.equal(normalizeProbeBaseUrl('http://127.0.0.1:11434'), 'http://127.0.0.1:11434/v1');
  assert.equal(normalizeProbeBaseUrl('http://127.0.0.1:11434/v1/'), 'http://127.0.0.1:11434/v1');
  assert.equal(normalizeProbeBaseUrl('http://127.0.0.1:11434/v1/chat/completions'), 'http://127.0.0.1:11434/v1');
  assert.equal(normalizeProbeBaseUrl(`http://u:p@127.0.0.1:11434/v1?key=${SECRET}`), '');
  assert.equal(normalizeProbeBaseUrl('file:///etc/passwd'), '');
  console.log('ok - 探针对 baseUrl 消毒：无 userinfo/query/fragment，统一 /v1');

  // 2) 真 HTTP stub：拿到模型候选 + 一键注册；响应里的 note 是假 secret，不得泄漏。
  const live = await listen((_req, res) => {
    res.setHeader('x-echo-secret', SECRET);
    json(res, 200, { data: [{ id: 'qwen2.5:7b' }, { id: 'llama3' }], note: SECRET });
  });
  const ok = await probeLocalProviders({ baseUrls: [live.url], timeoutMs: 300, maxModels: 3 });
  const found = ok.candidates.filter((c) => c.source === 'configured');
  assert.equal(found.length, 2, 'stub 返回两个模型 ⇒ 两条候选');
  assert.equal(found[0].model, 'qwen2.5:7b');
  assert.equal(found[1].id, 'configured-1-2');
  assert.deepEqual(Object.keys(found[0]).sort(), ['baseUrl', 'capability', 'id', 'model', 'source']);
  assert.equal(found[0].capability, 'chat', 'qwen2.5 是可对话模型');
  assert.equal(found[0].baseUrl, live.url);
  assert.equal(JSON.stringify(ok).includes(SECRET), false, '候选/失败里不得出现响应体 secret');
  assert.equal(live.headers.every((h) => !h.authorization && !h['api-key'] && !h['x-api-key']), true,
    '探测请求不得携带任何认证头');
  assert.equal(ok.failures.every((f) => KNOWN_REASONS.includes(f.reason) && !!f.detail), true,
    '每个失败都必须带明确原因与可读 detail');
  console.log('ok - 真 HTTP stub 探测出候选；无认证头；无 secret 泄漏；默认端点失败有明确原因');

  const store = memoryStore();
  assert.deepEqual(registerProbeCandidate(store, found[0]), { saved: true });
  assert.equal(store.rows.length, 1);
  assert.equal(store.rows[0].model, 'qwen2.5:7b');
  assert.equal(store.rows[0].baseUrl, live.url);
  assert.equal(store.rows[0].apiKeyEnc, undefined, '一键注册绝不落 apiKey');
  assert.equal(JSON.stringify(store.rows).includes(SECRET), false);
  assert.equal(getProviderViews(store)[0].apiKeyMasked, false);
  console.log('ok - 候选一键注册成功：落盘无 key，脱敏视图可显示');
  await live.close();

  // 2b) FV-07：embedding/rerank 模型识别 + chat 优先排序（即使向量模型先返回）。
  for (const name of ['text-embedding-3-small', 'nomic-embed-text-v1.5', 'bge-m3', 'bge-reranker-v2-m3', 'mxbai-embed-large', 'all-minilm']) {
    assert.equal(probeModelCapability(name), 'embedding', `${name} 应识别为向量/重排模型`);
  }
  for (const name of ['stub-model', 'qwen2.5:7b', 'llama3', 'gpt-4o-mini']) {
    assert.equal(probeModelCapability(name), 'chat', `${name} 应识别为聊天模型`);
  }
  const mixed = await listen((_req, res) => json(res, 200, {
    data: [
      { id: 'text-embedding-3-small' },
      { id: 'text-embedding-3-large' },
      { id: 'nomic-embed-text-v1.5' },
      { id: 'stub-chat-model' },
    ],
  }));
  const mixedResult = await probeLocalProviders({ baseUrls: [mixed.url], timeoutMs: 300, maxModels: 3 });
  const mixedFound = mixedResult.candidates.filter((c) => c.source === 'configured');
  assert.equal(mixedFound.length, 4, '4 个候选都要保留供 UI 标注');
  assert.equal(mixedFound.filter((c) => c.capability === 'chat').length, 1);
  assert.equal(mixedFound[0].model, 'stub-chat-model', 'chat 候选必须排第一，不能被前 N 个 embedding 挤掉');
  assert.equal(mixedFound.filter((c) => c.capability === 'embedding').length, 3);
  const onlyEmbedding = await listen((_req, res) => json(res, 200, {
    data: [{ id: 'text-embedding-3-small' }, { id: 'bge-m3' }],
  }));
  const onlyResult = await probeLocalProviders({ baseUrls: [onlyEmbedding.url], timeoutMs: 300, maxModels: 3 });
  const onlyFound = onlyResult.candidates.filter((c) => c.source === 'configured');
  assert.equal(onlyFound.length, 2);
  assert.equal(onlyFound.every((c) => c.capability === 'embedding'), true);
  assert.equal(onlyFound.some((c) => c.capability === 'chat'), false, '只有 embedding 时没有可用聊天模型');
  await mixed.close();
  await onlyEmbedding.close();
  console.log('ok - FV-07：embedding/rerank 识别、chat 优先、仅 embedding 时无聊天候选');

  // 3) 可达但无模型 ⇒ no-models（不是静默空候选）。
  const empty = await listen((_req, res) => json(res, 200, { data: [] }));
  const emptyResult = await probeLocalProviders({ baseUrls: [empty.url], timeoutMs: 300 });
  assert.equal(emptyResult.failures.some((f) => f.reason === 'no-models'), true);
  await empty.close();
  console.log('ok - 空 models 列表 ⇒ no-models 明确原因');

  // 4) HTTP 错误 ⇒ http-error，detail 带 status 且不回响应体。
  const bad = await listen((_req, res) => json(res, 503, { error: SECRET }));
  const badResult = await probeLocalProviders({ baseUrls: [bad.url], timeoutMs: 300 });
  assert.equal(badResult.failures.some((f) => f.reason === 'http-error' && /503/.test(f.detail)), true);
  assert.equal(JSON.stringify(badResult).includes(SECRET), false);
  await bad.close();
  console.log('ok - HTTP 503 ⇒ http-error（带 status，不回 body）');

  // 5) 端点 hang ⇒ timeout（≤2s 硬上限生效，detail 带毫秒数）。
  const hang = await listen(() => { /* 故意不响应 */ });
  const timed = await probeLocalProviders({ baseUrls: [hang.url], timeoutMs: 120 });
  assert.equal(timed.failures.some((f) => f.reason === 'timeout' && /120ms/.test(f.detail)), true);
  console.log('ok - 端点挂起 ⇒ timeout（带超时毫秒）');

  // 6) 外部取消优先于内部超时 ⇒ cancelled。
  const controller = new AbortController();
  setTimeout(() => controller.abort(), 10);
  const cancelled = await probeLocalProviders({ baseUrls: [hang.url], timeoutMs: 2000, signal: controller.signal });
  assert.equal(cancelled.failures.some((f) => f.reason === 'cancelled'), true);
  await hang.close();
  console.log('ok - AbortSignal 取消 ⇒ cancelled（中途取消立即返回）');

  // 7) 不可达端口 ⇒ connection-refused，不静默。
  const dead = await listen(() => {});
  const deadUrl = dead.url;
  await dead.close();
  const refused = await probeLocalProviders({ baseUrls: [deadUrl], timeoutMs: 300 });
  assert.equal(refused.failures.some((f) => f.reason === 'connection-refused'), true);
  console.log('ok - 端点不可达 ⇒ connection-refused 明确原因');
}

main().then(() => console.log('provider-autodetect selftest: all passed'), (err) => {
  console.error(err);
  process.exitCode = 1;
});
