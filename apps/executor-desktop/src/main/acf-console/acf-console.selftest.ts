/**
 * A-CORE acf-console 轻量自检（无 jest / 无 tsc / 无真网）。
 * 运行方式：随 tsconfig.selftest.json 编译后 `node dist-selftest/acf-console/*.selftest.js`。
 * 所有 HTTP 走注入的假 fetchImpl；所有加密走注入的 mock safeStorage。
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import * as path from 'node:path';
import { setSafeStorageLoader } from '../token-crypto';
import { getAcfFetchImpl, setAcfConsoleStore, setAcfFetchImpl } from './deps';
import type { AcfConsoleStore } from './deps';
import type { AcfSession } from './types';
import {
  acfFetch, buildAcfUrl, detailFromErrorBody, normalizeBaseUrl, sanitizeText, unwrapAcfEnvelope,
} from './client';
import {
  getSession, getSessionView, invalidateSession, login, logout, refreshAccessToken,
} from './auth';
import {
  assignSop,
  decideApproval,
  getSystemConfig,
  listExecutors,
  listPendingApprovals,
  listProjects,
  listSopDrafts,
  publishSop,
  testConnection,
  registerForUser,
  listMyExecutors,
  requestBinding,
} from './operations';

const BASE = 'http://admin.local';
const ACCESS = 'eyJhbGciOi.access.sig';
const REFRESH = 'eyJhbGciOi.refresh.sig';
const NEW_ACCESS = 'eyJhbGciOi.NEWACCESS.sig';
const NEW_REFRESH = 'eyJhbGciOi.NEWREFRESH.sig';

const envelope = (data: unknown, code = 200, message = 'success') =>
  JSON.stringify({ code, message, data });

function jsonRes(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
  } as unknown as Response;
}

interface Call {
  url: string;
  method: string;
  body: unknown;
  authorization?: string;
}

function makeStore(url = BASE): AcfConsoleStore & { raw(): AcfSession | undefined } {
  let session: AcfSession | undefined;
  return {
    getAcfConsoleSession: () => (session ? { ...session, user: { ...session.user } } : undefined),
    setAcfConsoleSession: (s: AcfSession) => {
      session = { ...s, user: { ...s.user } };
    },
    clearAcfConsoleSession: () => {
      session = undefined;
    },
    getAdminApiUrl: () => url,
    raw: () => session,
  };
}

let store: ReturnType<typeof makeStore>;
let calls: Call[];

function recorder(handler: (call: Call) => Response): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const call: Call = {
      url,
      method: (init?.method as string) ?? 'GET',
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
      authorization: (init?.headers as Record<string, string> | undefined)?.authorization,
    };
    calls.push(call);
    return handler(call);
  }) as typeof fetch;
}

/** 向上定位仓库根，加载 QA-07 共享契约向量（单一事实源，不在桌面端复制一份）。 */
function findContract(): Record<string, any> {
  let dir = __dirname;
  for (let i = 0; i < 12; i++) {
    const candidate = path.join(dir, 'packages', 'contract-fixtures', 'contract.json');
    if (existsSync(candidate)) {
      return JSON.parse(readFileSync(candidate, 'utf-8')) as Record<string, any>;
    }
    dir = path.dirname(dir);
  }
  throw new Error(`contract-fixtures/contract.json not found above ${__dirname}`);
}

async function loginFixture(): Promise<void> {
  await logout();
  calls = [];
  setAcfFetchImpl(
    recorder((call) => {
      if (call.url === `${BASE}/api/auth/login`) {
        return jsonRes(200, {
          code: 200,
          message: 'success',
          data: {
            accessToken: ACCESS,
            refreshToken: REFRESH,
            user: { id: 'u-1', username: 'alice', role: 'admin' },
          },
        });
      }
      return jsonRes(404, { code: 404, message: 'unknown', data: null });
    }),
  );
}

/**
 * Round16 回归：refresh 失败即失效会话（消除「假已登录」）。
 * 从 run() 拆出，保持单函数体 < 300 行（check-size-caps 硬闸）。
 */
function registerRefreshInvalidationCases(
  test: (name: string, fn: () => Promise<void> | void) => void,
): void {
  // ── Round16：refresh 失败即失效会话（消除「假已登录」）──────────────

  test('19 refresh 401 → getSessionView null 且落盘被清', async () => {
    await loginFixture();
    assert.equal((await login({ username: 'alice', password: 'pw' })).ok, true);
    assert.ok(await getSessionView());
    assert.ok(store.raw());
    calls = [];
    setAcfFetchImpl(
      recorder((call) => {
        if (call.url === `${BASE}/api/auth/refresh`) {
          return jsonRes(401, { code: 401, message: 'session revoked', data: null });
        }
        return jsonRes(404, { code: 404, message: 'unknown', data: null });
      }),
    );
    assert.equal(await refreshAccessToken(), null);
    assert.equal(await getSessionView(), null, 'refresh 401 后不得再报已登录');
    assert.equal(store.raw(), undefined, 'refresh 401 后落盘会话键必须清除');
    assert.equal(calls.filter((c) => c.url === `${BASE}/api/auth/refresh`).length, 1);
  });

  test('20 refresh 网络错误 → getSessionView null 且落盘被清', async () => {
    await loginFixture();
    assert.equal((await login({ username: 'alice', password: 'pw' })).ok, true);
    assert.ok(await getSessionView());
    setAcfFetchImpl((async () => {
      throw new Error(' network down ');
    }) as typeof fetch);
    assert.equal(await refreshAccessToken(), null);
    assert.equal(await getSessionView(), null, '网络错误后不得再报已登录');
    assert.equal(store.raw(), undefined, '网络错误后落盘会话键必须清除');
  });

  test('21 refresh 成功 → 保持登录态并轮换落盘 token', async () => {
    await loginFixture();
    assert.equal((await login({ username: 'alice', password: 'pw' })).ok, true);
    calls = [];
    setAcfFetchImpl(
      recorder((call) => {
        if (call.url === `${BASE}/api/auth/refresh`) {
          return jsonRes(200, {
            code: 200,
            message: 'success',
            data: { accessToken: NEW_ACCESS, refreshToken: NEW_REFRESH },
          });
        }
        return jsonRes(404, { code: 404, message: 'unknown', data: null });
      }),
    );
    assert.equal(await refreshAccessToken(), NEW_ACCESS);
    const view = await getSessionView();
    assert.ok(view, 'refresh 成功不得把会话误清');
    assert.equal(view.authenticated, true);
    assert.ok(store.raw()?.accessEnc.includes(Buffer.from(`MOCK:${NEW_ACCESS}`).toString('base64')));
    assert.equal(JSON.stringify(store.raw()).includes(NEW_ACCESS), false, '新 token 明文不得落盘');
  });

  test('22 refresh 响应缺 accessToken → getSessionView null 且落盘被清', async () => {
    await loginFixture();
    assert.equal((await login({ username: 'alice', password: 'pw' })).ok, true);
    setAcfFetchImpl(
      recorder((call) => {
        if (call.url === `${BASE}/api/auth/refresh`) {
          return jsonRes(200, { code: 200, message: 'success', data: {} });
        }
        return jsonRes(404, { code: 404, message: 'unknown', data: null });
      }),
    );
    assert.equal(await refreshAccessToken(), null);
    assert.equal(await getSessionView(), null);
    assert.equal(store.raw(), undefined);
  });

  test('23 refresh 失败单飞：并发只发一次，失效后不再重发（无无限重试）', async () => {
    await loginFixture();
    assert.equal((await login({ username: 'alice', password: 'pw' })).ok, true);
    calls = [];
    let refreshCount = 0;
    setAcfFetchImpl(
      recorder((call) => {
        if (call.url === `${BASE}/api/auth/refresh`) {
          refreshCount += 1;
          return jsonRes(401, { code: 401, message: 'revoked', data: null });
        }
        return jsonRes(404, { code: 404, message: 'unknown', data: null });
      }),
    );
    const results = await Promise.all(Array.from({ length: 8 }, () => refreshAccessToken()));
    assert.ok(results.every((token) => token === null));
    assert.equal(refreshCount, 1, '并发失败刷新只应发一次请求');
    assert.equal(await getSessionView(), null);
    assert.equal(await refreshAccessToken(), null, '失效后再刷新应直接返回 null');
    assert.equal(refreshCount, 1, '失效后不得再次发请求（杜绝无限重试）');
  });

  test('24 导出 invalidateSession 供 operations 401 联动', async () => {
    await loginFixture();
    assert.equal((await login({ username: 'alice', password: 'pw' })).ok, true);
    assert.ok(await getSessionView());
    assert.ok(store.raw());
    invalidateSession();
    assert.equal(await getSessionView(), null);
    assert.equal(store.raw(), undefined);
    // 幂等：重复调用不应抛错。
    invalidateSession();
    assert.equal(await getSessionView(), null);
  });
}

/**
 * QA-07（EXEC-01/EXEC-05）契约向量用例：信封判据、passthrough 透传、errorBody
 * 三段提取。向量来自 contract.json SSOT，不在桌面端复制一份；外提到本注册函数，
 * 保持 `run()` 函数体 ≤ size-caps 300 行。
 */
function registerContractVectorCases(
  test: (name: string, fn: () => Promise<void> | void) => void,
): void {
  test('25 QA-07 envelope/passthrough 向量：data 键 + number code 拆包，字符串 code 透传', () => {
    const contract = findContract();
    for (const [name, v] of Object.entries(contract.envelope) as [string, any][]) {
      const r = unwrapAcfEnvelope(JSON.stringify(v.raw));
      assert.equal(r.ok, true, `envelope.${name} 应拆包成功`);
      assert.deepEqual(r.data, v.unwrapped, `envelope.${name} 拆包数据`);
    }
    for (const [name, v] of Object.entries(contract.passthrough) as [string, any][]) {
      const r = unwrapAcfEnvelope(JSON.stringify(v.raw));
      assert.equal(r.ok, true, `passthrough.${name} 不应判失败`);
      assert.deepEqual(r.data, v.unwrapped, `passthrough.${name} 必须原样透传`);
    }
    // knownHeuristicEdge：完整信封形态（code+message+data）与其它端一致拆包。
    const edge = contract.knownHeuristicEdge;
    const er = unwrapAcfEnvelope(JSON.stringify(edge.raw));
    assert.equal(er.ok, true);
    assert.deepEqual(er.data, edge.unwrapped);
  });

  test('26 QA-07 errorBody 向量：message → message[] → error 三段提取，无细节留空', () => {
    const contract = findContract();
    for (const v of contract.errorBody as any[]) {
      const detail = detailFromErrorBody(v.raw);
      assert.equal(detail, v.detail, `errorBody「${v.name}」detail 提取`);
    }
  });

  test('27 QA-07 非 2xx 路径：errorBody detail 进入响应 error，无细节保留 HTTP 状态', async () => {
    setAcfFetchImpl(recorder(() => jsonRes(404, {
      statusCode: 404,
      message: 'Execution not found',
      error: 'Not Found',
    })));
    const r404 = await acfFetch(BASE, '/api/x', { fetchImpl: getAcfFetchImpl() });
    assert.equal(r404.ok, false);
    assert.equal(r404.error, 'Execution not found');

    setAcfFetchImpl(recorder(() => jsonRes(400, {
      statusCode: 400,
      message: ['executionId must be a UUID', 'status must be one of the following values'],
      error: 'Bad Request',
    })));
    const r400 = await acfFetch(BASE, '/api/x', { fetchImpl: getAcfFetchImpl() });
    assert.equal(r400.ok, false);
    assert.equal(r400.error, 'executionId must be a UUID; status must be one of the following values');

    setAcfFetchImpl(recorder(() => jsonRes(502, { statusCode: 502 })));
    const r502 = await acfFetch(BASE, '/api/x', { fetchImpl: getAcfFetchImpl() });
    assert.equal(r502.ok, false);
    assert.equal(r502.error, 'HTTP 502');
  });
}

async function run(): Promise<void> {
  // mock safeStorage：可逆的假信封，验证「落盘是 enc:ss:、明文不落盘」。
  setSafeStorageLoader(() => ({
    isEncryptionAvailable: () => true,
    encryptString: (plain: string) => Buffer.from(`MOCK:${plain}`, 'utf-8'),
    decryptString: (buf: Buffer) => buf.toString('utf-8').slice('MOCK:'.length),
  }));
  store = makeStore();
  setAcfConsoleStore(store);

  const cases: Array<[string, () => Promise<void> | void]> = [];
  const test = (name: string, fn: () => Promise<void> | void) => cases.push([name, fn]);

  test('01 登录包络解析 + baseUrl 回退 ConfigStore', async () => {
    await loginFixture();
    const r = await login({ username: 'alice', password: 'pw' });
    assert.equal(r.ok, true);
    assert.deepEqual(
      r.ok ? r.data : null,
      { username: 'alice', role: 'admin', expiresAt: (r.ok ? r.data.expiresAt : 0), authenticated: true },
    );
    assert.equal(calls[0].url, `${BASE}/api/auth/login`);
    assert.equal(calls[0].method, 'POST');
    assert.deepEqual(calls[0].body, { username: 'alice', password: 'pw' });
  });

  test('02 位置参数登录 + 显式 baseUrl 去尾斜杠', async () => {
    await loginFixture();
    const r = await login('alice', 'pw', `${BASE}///`);
    assert.equal(r.ok, true);
    assert.equal(calls[0].url, `${BASE}/api/auth/login`);
  });

  test('03 加密落盘 / 脱敏读（无 token 外泄）', async () => {
    await loginFixture();
    const r = await login({ username: 'alice', password: 'pw' });
    assert.equal(r.ok, true);
    const saved = store.raw();
    assert.ok(saved);
    assert.ok(saved.accessEnc.startsWith('enc:ss:'));
    assert.ok(saved.refreshEnc.startsWith('enc:ss:'));
    const dump = JSON.stringify(saved);
    assert.ok(!dump.includes(ACCESS), '落盘不得含 access token 明文');
    assert.ok(!dump.includes(REFRESH), '落盘不得含 refresh token 明文');
    const view = await getSessionView();
    assert.ok(view);
    assert.deepEqual(Object.keys(view).sort(), ['authenticated', 'expiresAt', 'role', 'username']);
    assert.equal(JSON.stringify(view).includes('token'), false);
    assert.deepEqual(await getSession(), view);
  });

  test('04 未登录 getSession 返回 null', async () => {
    await logout();
    assert.equal(await getSessionView(), null);
  });

  test('05 URL 拼接防注入', () => {
    assert.equal(normalizeBaseUrl(`${BASE}///`), BASE);
    assert.equal(buildAcfUrl(`${BASE}/`, '/api/sop'), `${BASE}/api/sop`);
    for (const bad of ['//evil.com/x', 'http://evil.com', `${BASE}@evil.com`, 'api/sop', '/a\r\nb']) {
      assert.throws(() => buildAcfUrl(BASE, bad), `应拒绝 ${bad}`);
    }
  });

  test('06 401 刷新单飞 + 一次重试', async () => {
    await loginFixture();
    const r = await login({ username: 'alice', password: 'pw' });
    assert.equal(r.ok, true);
    calls = [];
    let refreshCount = 0;
    setAcfFetchImpl(
      recorder((call) => {
        if (call.url === `${BASE}/api/auth/refresh`) {
          refreshCount += 1;
          return jsonRes(200, {
            code: 200,
            message: 'success',
            data: { accessToken: NEW_ACCESS, refreshToken: NEW_REFRESH },
          });
        }
        if (call.url.startsWith(`${BASE}/api/agent/approvals/pending`)) {
          if (call.authorization === `Bearer ${ACCESS}`) return jsonRes(401, { code: 401, message: 'expired', data: null });
          return jsonRes(200, envelope({ items: [], total: 0 }));
        }
        return jsonRes(404, { code: 404, message: 'unknown', data: null });
      }),
    );
    const results = await Promise.all(Array.from({ length: 8 }, () => listPendingApprovals()));
    assert.ok(results.every((x) => x.ok));
    assert.equal(refreshCount, 1, '并发 401 只刷新一次');
    const pending = calls.filter((c) => c.url.startsWith(`${BASE}/api/agent/approvals/pending`));
    assert.equal(pending.length, 16, '8 首请求 + 8 重试');
    assert.ok(pending.filter((c) => c.authorization === `Bearer ${NEW_ACCESS}`).length === 8);
    assert.ok(store.raw()?.accessEnc.includes(Buffer.from(`MOCK:${NEW_ACCESS}`).toString('base64')));
  });

  test('07 listPendingApprovals method/path/limit', async () => {
    await loginFixture();
    await login({ username: 'alice', password: 'pw' });
    calls = [];
    setAcfFetchImpl(recorder(() => jsonRes(200, envelope({ items: [] }))));
    const r = await listPendingApprovals(999);
    assert.equal(r.ok, true);
    assert.equal(calls[0].method, 'GET');
    assert.equal(calls[0].url, `${BASE}/api/agent/approvals/pending?limit=200`);
    assert.equal(calls[0].authorization, `Bearer ${ACCESS}`);
  });

  test('08 decideApproval grant 路径 + body', async () => {
    await loginFixture();
    await login({ username: 'alice', password: 'pw' });
    calls = [];
    setAcfFetchImpl(recorder(() => jsonRes(200, envelope(null))));
    const r = await decideApproval('s-1', 'k-1', 'grant', '应忽略');
    assert.equal(r.ok, true);
    assert.equal(calls[0].method, 'POST');
    assert.equal(calls[0].url, `${BASE}/api/agent/sessions/s-1/approvals/k-1/grant`);
    assert.deepEqual(calls[0].body, {});
  });

  test('09 decideApproval deny 携带 reason', async () => {
    await loginFixture();
    await login({ username: 'alice', password: 'pw' });
    calls = [];
    setAcfFetchImpl(recorder(() => jsonRes(200, envelope(null))));
    const r = await decideApproval('s-2', 'k/2', 'deny', '危险工具');
    assert.equal(r.ok, true);
    assert.equal(calls[0].url, `${BASE}/api/agent/sessions/s-2/approvals/k%2F2/deny`);
    assert.deepEqual(calls[0].body, { reason: '危险工具' });
  });

  test('10 SOP 三操作 method/path/body', async () => {
    await loginFixture();
    await login({ username: 'alice', password: 'pw' });
    calls = [];
    setAcfFetchImpl(recorder(() => jsonRes(200, envelope({ items: [] }))));
    assert.equal((await listSopDrafts()).ok, true);
    assert.equal(calls[0].method, 'GET');
    assert.equal(calls[0].url, `${BASE}/api/sop`);
    assert.equal((await publishSop('sop-1', 'minor', '变更')).ok, true);
    assert.equal(calls[1].method, 'POST');
    assert.equal(calls[1].url, `${BASE}/api/sop/sop-1/publish`);
    assert.deepEqual(calls[1].body, { bump: 'minor', changelog: '变更' });
    assert.equal(
      (await assignSop('sop-1', { version: '1.2.0', executorId: 'ex-1', executorAddress: '127.0.0.1:19090' })).ok,
      true,
    );
    assert.equal(calls[2].method, 'POST');
    assert.equal(calls[2].url, `${BASE}/api/sop/sop-1/assign`);
    assert.deepEqual(calls[2].body, { version: '1.2.0', executorId: 'ex-1', executorAddress: '127.0.0.1:19090' });
  });

  test('11 只读三操作 + testConnection', async () => {
    await loginFixture();
    await login({ username: 'alice', password: 'pw' });
    calls = [];
    setAcfFetchImpl(recorder((call) => jsonRes(200, envelope(call.url.endsWith('/api/health') ? { status: 'ok' } : []))));
    assert.equal((await listExecutors()).ok, true);
    assert.equal(calls[0].url, `${BASE}/api/executors`);
    assert.equal((await listProjects()).ok, true);
    assert.equal(calls[1].url, `${BASE}/api/projects`);
    assert.equal((await getSystemConfig('agent/timeout')).ok, true);
    assert.equal(calls[2].url, `${BASE}/api/config/agent%2Ftimeout`);
    const tc = await testConnection();
    assert.deepEqual(tc.ok ? tc.data : null, { connected: true, authenticated: true });
    assert.equal(calls[3].url, `${BASE}/api/health`);
  });

  test('12 错误归一化不泄漏 token', async () => {
    await loginFixture();
    await login({ username: 'alice', password: 'pw' });
    setAcfFetchImpl((async () => {
      throw new Error(` boom Bearer ${ACCESS} ${ACCESS}`);
    }) as typeof fetch);
    const r = await listProjects();
    assert.equal(r.ok, false);
    if (!r.ok) {
      assert.ok(!r.error.includes(ACCESS), 'error 不得含 token 原文');
      assert.ok(r.error.includes('Bearer ***'));
    }
    setAcfFetchImpl(recorder(() => jsonRes(400, { code: 400, message: `bad Bearer ${REFRESH}`, data: null })));
    const r2 = await getSystemConfig('k');
    assert.equal(r2.ok, false);
    if (!r2.ok) assert.ok(!r2.error.includes(REFRESH));
  });

  test('13 参数白名单拒绝注入', async () => {
    await loginFixture();
    await login({ username: 'alice', password: 'pw' });
    calls = [];
    setAcfFetchImpl(recorder(() => jsonRes(200, envelope(null))));
    assert.equal((await getSystemConfig('../etc/passwd')).ok, false);
    assert.equal((await decideApproval('s', 'k', 'approve' as 'grant')).ok, false);
    assert.equal((await publishSop('../../x')).ok, false);
    assert.equal(calls.length, 0, '非法参数不应发请求');
  });

  test('14 sanitizeText 直接校验', () => {
    assert.equal(sanitizeText(`Bearer ${ACCESS}`), 'Bearer ***');
    assert.equal(sanitizeText('x'.repeat(900)).length, 500);
  });

  test('15 envelope 成功码：业务码 0 与 HTTP 2xx 均成功，其它码失败', () => {
    // admin-api 登录/管理面普遍用 code=0 表示成功；曾误判为失败（真 HTTP 联调暴露）。
    const ok0 = unwrapAcfEnvelope<{ token: string }>(JSON.stringify({ code: 0, message: 'ok', data: { token: 't' } }));
    assert.equal(ok0.ok, true);
    assert.equal(ok0.data?.token, 't');
    const ok200 = unwrapAcfEnvelope(JSON.stringify({ code: 200, message: 'ok', data: [1] }));
    assert.equal(ok200.ok, true);
    const bad = unwrapAcfEnvelope(JSON.stringify({ code: 1, message: '业务失败', data: null }));
    assert.equal(bad.ok, false);
  });

  test('16 D3 registerForUser：method/path/body 白名单 + source 恒 login', async () => {
    await loginFixture();
    await login({ username: 'alice', password: 'pw' });
    calls = [];
    setAcfFetchImpl(recorder(() => jsonRes(200, envelope({ executor: { id: 'd-1' } }))));
    const r = await registerForUser({
      appName: '  acf-desktop-executor  ',
      address: ' 127.0.0.1:19090 ',
      deviceFingerprint: ' ab12 ',
      capabilities: ['docker', '', 'shell'],
      runtime: 'not-array',
      source: 'direct', // 渲染层伪造 source 也必须被钉死为 login
    });
    assert.equal(r.ok, true);
    assert.equal(calls[0].method, 'POST');
    assert.equal(calls[0].url, `${BASE}/api/executors/register-for-user`);
    assert.equal(calls[0].authorization, `Bearer ${ACCESS}`);
    assert.deepEqual(calls[0].body, {
      appName: 'acf-desktop-executor',
      address: '127.0.0.1:19090',
      source: 'login',
      deviceFingerprint: 'ab12',
      capabilities: ['docker', 'shell'],
    });
  });

  test('17 D3 listMyExecutors + requestBinding：method/path 与参数白名单', async () => {
    await loginFixture();
    await login({ username: 'alice', password: 'pw' });
    calls = [];
    setAcfFetchImpl(recorder(() => jsonRes(200, envelope([]))));
    assert.equal((await listMyExecutors()).ok, true);
    assert.equal(calls[0].method, 'GET');
    assert.equal(calls[0].url, `${BASE}/api/executors/mine`);
    assert.equal((await requestBinding('d-1')).ok, true);
    assert.equal(calls[1].method, 'POST');
    assert.equal(calls[1].url, `${BASE}/api/executors/d-1/binding-request`);
    assert.deepEqual(calls[1].body, {});
    const rejected = await requestBinding('../etc/passwd');
    assert.equal(rejected.ok, false);
    assert.equal(calls.length, 2, '非法 executorId 不应发请求');
  });

  test('18 D3 三个新门面错误脱敏不泄漏 token', async () => {
    await loginFixture();
    await login({ username: 'alice', password: 'pw' });
    setAcfFetchImpl((async () => { throw new Error(` boom Bearer ${ACCESS} ${REFRESH}`); }) as typeof fetch);
    for (const r of [
      await registerForUser({ appName: 'x', address: 'y' }),
      await listMyExecutors(),
      await requestBinding('d-1'),
    ]) {
      assert.equal(r.ok, false);
      if (!r.ok) {
        assert.ok(!r.error.includes(ACCESS), 'error 不得含 access token 原文');
        assert.ok(!r.error.includes(REFRESH), 'error 不得含 refresh token 原文');
      }
    }
  });

  registerRefreshInvalidationCases(test);
  registerContractVectorCases(test);

  let failed = 0;
  for (const [name, fn] of cases) {
    try {
      await fn();
      console.log(`PASS ${name}`);
    } catch (err: unknown) {
      failed += 1;
      console.error(`FAIL ${name}: ${err instanceof Error ? err.stack : String(err)}`);
    }
  }
  console.log(`acf-console selftest: ${cases.length - failed}/${cases.length} passed`);
  if (failed > 0) process.exitCode = 1;
}

void run();
