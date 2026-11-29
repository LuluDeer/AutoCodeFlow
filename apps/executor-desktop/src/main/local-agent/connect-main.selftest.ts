import assert from 'node:assert/strict';
import {
  createConnectionService,
  normalizeConnectionStatus,
  RELAY_FORWARD_HINT,
  type ConnectionConfig,
  type ProbeResponseLike,
} from './connection';
import { createRelayLlmFactory, RELAY_MODEL_LITERAL } from './relay-llm';

const CONFIG: ConnectionConfig = {
  adminApiUrl: 'http://10.0.0.9:3105',
  executorName: 'Office-PC',
  executorHost: '0.0.0.0',
  executorPort: 8002,
  executorAddressPublic: '10.0.0.5:8002',
  executorToken: 'secret-token-do-not-leak',
  platformExpectedVersion: '2.0.0',
};

function res(status: number, opts: {
  ok?: boolean;
  body?: unknown;
  headers?: Record<string, string>;
} = {}): ProbeResponseLike {
  return {
    ok: opts.ok ?? (status >= 200 && status < 300),
    status,
    headers: { get: (name: string) => opts.headers?.[name.toLowerCase()] ?? null },
    text: async () => JSON.stringify({ code: status, message: 'ok', data: opts.body ?? {} }),
  };
}

async function main(): Promise<void> {
  // 1. 五态归一：配置存在不再自动 connected
  for (const state of ['unconfigured', 'connecting', 'connected', 'unreachable', 'auth_invalid'] as const) {
    assert.equal(normalizeConnectionStatus({ state }).state, state);
  }
  assert.equal(normalizeConnectionStatus({ state: 'connected', reason: 'network' }).reason, 'ok');
  assert.equal(normalizeConnectionStatus({ state: 'auth_invalid', reason: 'network' }).reason, 'unauthorized');

  // 2. 未探活时只是 connecting，不是 connected
  {
    const svc = createConnectionService({ readConfig: () => CONFIG });
    const initial = await svc.getStatus();
    assert.equal(initial.state, 'connecting');
    assert.equal(initial.reason, 'not_probed');
    assert.equal(initial.baseUrlMasked, 'http://10.0.0.9:3105');
  }

  // 3. 401 → auth_invalid，且不泄露凭据
  {
    const svc = createConnectionService({
      readConfig: () => CONFIG,
      fetchImpl: async () => res(401, { ok: false }),
    });
    const status = await svc.probe();
    assert.equal(status.state, 'auth_invalid');
    assert.equal(status.reason, 'unauthorized');
    assert.match(status.message, /401/);
    assert.equal(JSON.stringify(status).includes('secret-token-do-not-leak'), false);
  }

  // 4. 探活失败可重试：首次网络失败，二次成功
  {
    let calls = 0;
    const svc = createConnectionService({
      readConfig: () => CONFIG,
      fetchImpl: async () => {
        calls += 1;
        if (calls === 1) throw new Error('ECONNREFUSED 10.0.0.9:3105');
        return res(200, { body: { version: '2.1.0' } });
      },
    });
    const first = await svc.probe();
    assert.equal(first.state, 'unreachable');
    assert.equal(first.reason, 'network');
    const second = await svc.probe();
    assert.equal(second.state, 'connected');
    assert.equal(second.version, '2.1.0');
    assert.equal(calls, 2);
  }

  // 5. 超时与版本不兼容归一
  {
    const timeoutErr = new Error('aborted') as Error & { name: string };
    timeoutErr.name = 'AbortError';
    const svc = createConnectionService({
      readConfig: () => CONFIG,
      fetchImpl: async () => { throw timeoutErr; },
    });
    const status = await svc.probe();
    assert.equal(status.state, 'unreachable');
    assert.equal(status.reason, 'timeout');
  }
  {
    const svc = createConnectionService({
      readConfig: () => CONFIG,
      fetchImpl: async () => res(200, {
        body: {},
        headers: { 'x-acf-version': '1.9.0' },
      }),
    });
    const status = await svc.probe();
    assert.equal(status.state, 'unreachable');
    assert.equal(status.reason, 'version');
    assert.match(status.message, /版本不兼容/);
  }

  // 6. 只读本机程序列表：替身数据非空且按本机身份过滤
  {
    const svc = createConnectionService({
      readConfig: () => CONFIG,
      listPlatformPrograms: async () => ({
        ok: true,
        data: [
          { id: 'e-1', appName: 'Office-PC', address: '10.0.0.5:8002', status: 'ONLINE' },
          { id: 'e-2', appName: 'Other-Box', address: '10.9.9.9:8002', status: 'ONLINE' },
        ],
      }),
    });
    const programs = await svc.listPrograms();
    assert.equal(programs.length, 1);
    assert.equal(programs[0].name, 'Office-PC');
    assert.equal(programs[0].status, 'ONLINE');
    assert.equal(programs[0].address, '10.0.0.5:8002');
  }

  // 7. relay 透传用户选择的 model；__relay__ 保持中台默认语义
  {
    let body = '';
    const deps = {
      adminApiUrl: 'http://10.0.0.9:3105',
      executorToken: CONFIG.executorToken!,
      address: '10.0.0.5:8002',
      workDir: 'C:/tasks',
      fetchImpl: async (_url: string, init: { body: string }) => {
        body = init.body;
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ data: { content: 'answer' } }),
        };
      },
    };
    const named = await createRelayLlmFactory(deps)('local-model-qwen').chat({
      messages: [{ role: 'user', content: 'hi' }],
    });
    assert.equal(named.ok, true);
    assert.equal(JSON.parse(body).model, 'local-model-qwen');
    await createRelayLlmFactory(deps)(RELAY_MODEL_LITERAL).chat({
      messages: [{ role: 'user', content: 'hi' }],
    });
    assert.equal('model' in JSON.parse(body), false);
  }

  assert.equal(RELAY_FORWARD_HINT, '经中台转发');
  console.log('connect-main selftest ok (7 cases)');
}

main().catch((err) => { console.error(err); process.exitCode = 1; });
