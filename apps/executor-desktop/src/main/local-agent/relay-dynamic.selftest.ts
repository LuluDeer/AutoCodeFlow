/**
 * P0 回归：relay 在构造时无配置、向导随后写配置 → 会话必须成功。
 * 真 HTTP stub（node:http）替代 fetch 上游，覆盖四元组重读/换 URL 失效/缺 token 报错。
 */
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { RELAY_MODEL_LITERAL } from './relay-llm';
import { LocalSessionStore } from './session-store';
import { LocalWorkbenchService, type LocalServiceConfigStore } from './service';
import type { LocalAgentProviderRecord } from './provider';

type RelayValues = Record<string, unknown>;

/** 内存版 ConfigStore：get() 与 getDecryptedToken() 语义与生产一致。 */
function memoryConfig(): LocalServiceConfigStore & {
  values: RelayValues;
  getDecryptedToken: () => string;
} {
  const values: RelayValues = {};
  const providers: LocalAgentProviderRecord[] = [];
  return {
    values,
    get: (key: string) => values[key],
    getDecryptedToken: () => (typeof values.executorToken === 'string' ? values.executorToken : ''),
    getLocalAgentProviders: () => providers.map((p) => ({ ...p })),
    setLocalAgentProviders: (next) => {
      providers.splice(0, providers.length, ...next.map((p) => ({ ...p })));
    },
  };
}

interface RelayStub {
  baseUrl: string;
  requests: Array<{ url: string; authorization: string; body: unknown }>;
  close: () => Promise<void>;
}

/** 真 HTTP 服务：返回 runner 可执行的 SOP plan，并记下 relay 请求形状。 */
async function startRelayStub(marker: string): Promise<RelayStub> {
  const requests: RelayStub['requests'] = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      requests.push({
        url: req.url ?? '',
        authorization: String(req.headers.authorization ?? ''),
        body: JSON.parse(raw || '{}') as unknown,
      });
      const plan = JSON.stringify({
        files: [{
          path: 'run.js',
          content: `require('fs').writeFileSync('out.txt', ${JSON.stringify(marker)});`,
        }],
        entry: { interpreter: 'node', path: 'run.js' },
        notes: `relay stub ${marker}`,
      });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ code: 200, message: 'ok', data: { content: plan } }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    requests,
    close: () => new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    }),
  };
}

function planConfig(values: RelayValues, url: string, token: string, workDir: string): void {
  values.adminApiUrl = url;
  values.executorToken = token;
  values.executorAddressPublic = '127.0.0.1:8002';
  values.workDir = workDir;
}

async function main(): Promise<void> {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-dynamic-selftest-'));
  const token = 'relay-token-do-not-leak';
  const stubA = await startRelayStub('A');
  const stubB = await startRelayStub('B');
  try {
    const config = memoryConfig();
    const store = new LocalSessionStore(base);
    const service = new LocalWorkbenchService({
      store, configStore: config, approvalRequired: false,
    });

    // ① 构造时无配置：relay 会话必须显式 failed，且报出缺失的四元组。
    assert.equal(service.relayReady(), false);
    const first = await service.createSession({
      goal: '未配置 relay', workspaceRoot: base, model: RELAY_MODEL_LITERAL,
    });
    assert.equal(first.status, 'failed');
    assert.match(first.error ?? '', /缺少 adminApiUrl\/executorToken\/address\/workDir/);

    // ② 启动后写入配置：下一次 llmFor 现读成功，真 HTTP 产出结论与文件。
    const wsA = fs.mkdtempSync(path.join(base, 'ws-a-'));
    planConfig(config.values, stubA.baseUrl, token, wsA);
    assert.equal(service.relayReady(), true);
    const second = await service.createSession({
      goal: '配置后 relay', workspaceRoot: wsA, model: RELAY_MODEL_LITERAL,
    });
    const doneA = await service.waitForRun(second.id);
    assert.equal(doneA.status, 'succeeded', doneA.error ?? '');
    assert.equal(doneA.steps.some((s) => s.kind === 'assistant'), true, '会话须产出结论');
    assert.equal(fs.readFileSync(path.join(wsA, 'out.txt'), 'utf8'), 'A');
    assert.ok(stubA.requests.length > 0, 'relay 请求须真打到 HTTP stub');
    assert.equal(stubA.requests.every((r) => r.url === '/api/agent-collab/llm'), true);
    assert.equal(stubA.requests.every((r) => r.authorization === `Bearer ${token}`), true);
    const aAfterSecond = stubA.requests.length;

    // ③ 换 URL（不重启应用、不显式 refresh）：指纹变化令 factory 重建并打到新 stub。
    const wsB = fs.mkdtempSync(path.join(base, 'ws-b-'));
    planConfig(config.values, stubB.baseUrl, token, wsB);
    assert.equal(service.relayReady(), true);
    // 不调 refreshRelay：只靠 llmFor 每次按配置指纹重建 factory。
    const third = await service.createSession({
      goal: '换 URL 后 relay', workspaceRoot: wsB, model: RELAY_MODEL_LITERAL,
    });
    const doneB = await service.waitForRun(third.id);
    assert.equal(doneB.status, 'succeeded', doneB.error ?? '');
    assert.equal(fs.readFileSync(path.join(wsB, 'out.txt'), 'utf8'), 'B');
    assert.ok(stubB.requests.length > 0, '换 URL 后请求须打到新 stub');
    assert.equal(stubA.requests.length, aAfterSecond, '换 URL 后不得再打旧地址');
    const bAfterThird = stubB.requests.length;

    // ④ 缺 token：明确报错，且不再发请求。
    delete config.values.executorToken;
    assert.equal(service.relayReady(), false);
    assert.deepEqual(service.refreshRelay(), { ready: false });
    const fourth = await service.createSession({
      goal: '缺 token relay', workspaceRoot: wsB, model: RELAY_MODEL_LITERAL,
    });
    assert.equal(fourth.status, 'failed');
    assert.match(fourth.error ?? '', /缺少 executorToken/);
    assert.equal(stubB.requests.length, bAfterThird, '缺 token 后不得再发请求');
    assert.equal(stubA.requests.length, aAfterSecond, '缺 token 后不得打旧地址');

    console.log('local-agent/relay-dynamic selftest ok (4 cases)');
  } finally {
    await Promise.all([stubA.close(), stubB.close()]);
    fs.rmSync(base, { recursive: true, force: true });
  }
}

main().catch((err) => { console.error(err); process.exitCode = 1; });
