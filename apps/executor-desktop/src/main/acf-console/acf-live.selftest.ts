/**
 * Round18 真链路固化（测试质量）：把 /tmp/verify-acf-live.cjs 变成持续守卫。
 * 真 HTTP stub（listen(0) 随机端口 + 真 fetch）模拟 admin-api 的登录/刷新/审批端点，
 * 验证 login → 401 单飞刷新 → pending approvals → deny reason → logout 全链。
 * 运行：node dist-selftest/acf-console/acf-live.selftest.js
 */
import assert from 'node:assert/strict';
import * as http from 'node:http';
import { setSafeStorageLoader } from '../token-crypto';
import { setAcfFetchImpl, setAcfConsoleStore } from './deps';
import { login, getSessionView, logout } from './auth';
import { listPendingApprovals, decideApproval } from './operations';

const TIMEOUT_MS = 20_000;

function armWatchdog(label: string): NodeJS.Timeout {
  const timer = setTimeout(() => {
    console.error(`[${label}] TIMEOUT after ${TIMEOUT_MS}ms`);
    process.exitCode = 1;
    process.exit(1);
  }, TIMEOUT_MS);
  timer.unref();
  return timer;
}

/** AcfResult 是判别联合，失败分支才有 error；这里安全读取以便失败时给出可读信息。 */
function resultError(result: unknown): string {
  if (result && typeof result === 'object' && 'error' in result) {
    const value = (result as { error?: unknown }).error;
    return typeof value === 'string' ? value : '';
  }
  return '';
}

async function main(): Promise<void> {
  const watchdog = armWatchdog('acf-live');
  let refreshCount = 0;
  let approvalCalls = 0;
  let denyBody: any = null;
  const pendingAuth: string[] = [];
  const stub = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += String(chunk); });
    req.on('end', () => {
      const send = (payload: unknown, status = 200): void => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(payload));
      };
      const url = req.url ?? '';
      if (url === '/api/auth/login') {
        return send({
          code: 0,
          data: {
            accessToken: 'access-1', refreshToken: 'refresh-1',
            user: { id: 1, username: 'tester', role: 'ADMIN' },
          },
        });
      }
      if (url === '/api/auth/refresh') {
        refreshCount += 1;
        return send({ code: 0, data: { accessToken: 'access-2', refreshToken: 'refresh-2' } });
      }
      if (url.startsWith('/api/agent/approvals/pending')) {
        const auth = String(req.headers.authorization ?? '');
        pendingAuth.push(auth);
        if (!auth.includes('access-2')) return send({ code: 401, message: 'expired' }, 401);
        return send({ code: 0, data: [{ id: 'a1', key: 'k1' }] });
      }
      if (url === '/api/agent/sessions/s1/approvals/k1/deny') {
        approvalCalls += 1;
        denyBody = JSON.parse(body || '{}');
        return send({ code: 0, data: { ok: true } });
      }
      return send({ code: 404, message: `unmatched ${req.method} ${url}` }, 404);
    });
  });
  try {
    setSafeStorageLoader(() => ({
      isEncryptionAvailable: () => true,
      encryptString: (p: any) => Buffer.from('enc:' + String(p), 'utf8'),
      decryptString: (b: any) => String(b).replace(/^enc:/, ''),
    }));
    await new Promise<void>((resolve, reject) => {
      stub.once('error', reject);
      stub.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = stub.address();
    const port = addr && typeof addr === 'object' ? addr.port : 0;
    const base = `http://127.0.0.1:${port}`;

    setAcfFetchImpl((input, init) => {
      const target = String(input);
      return fetch(target.startsWith('/') ? base + target : target, init);
    });
    let stored: any = null;
    setAcfConsoleStore({
      getAcfConsoleSession: () => stored,
      setAcfConsoleSession: (session) => { stored = session; },
      clearAcfConsoleSession: () => { stored = null; },
      getAdminApiUrl: () => base,
    });

    const loginRes = await login({ username: 'tester', password: 'pw', baseUrl: base });
    assert.ok(loginRes.ok, `login ok: ${resultError(loginRes)}`);
    const view = await getSessionView();
    assert.equal(view?.username, 'tester', `view username: ${JSON.stringify(view)}`);

    // 第一次 pending 用 access-1 → 401 → 单飞刷新到 access-2 → 重试成功。
    const pending = await listPendingApprovals();
    assert.ok(pending.ok, `pending after refresh: ${resultError(pending)}`);
    assert.equal(refreshCount, 1, `one refresh, got ${refreshCount}`);
    const pendingRows = pending.ok ? pending.data : [];
    assert.equal((pendingRows as unknown[]).length, 1, 'one pending approval');
    assert.equal(pendingAuth.length, 2, `401 retry, got ${pendingAuth.length} pending calls`);
    assert.ok(pendingAuth[0].includes('access-1'), `first call uses access-1: ${pendingAuth[0]}`);
    assert.ok(pendingAuth[1].includes('access-2'), `retry uses access-2: ${pendingAuth[1]}`);

    const decided = await decideApproval('s1', 'k1', 'deny', '风险太高');
    assert.ok(decided.ok, `deny ok: ${resultError(decided)}`);
    assert.equal(approvalCalls, 1, `deny endpoint called once, got ${approvalCalls}`);
    assert.equal(denyBody?.reason, '风险太高', `deny reason: ${JSON.stringify(denyBody)}`);

    await logout();
    assert.equal(await getSessionView(), null, 'session cleared after logout');

    console.log('acf-console live selftest ok', JSON.stringify({
      refreshCount, approvalCalls, denyReason: denyBody?.reason, pendingAuthCalls: pendingAuth.length,
    }));
    process.exitCode = 0;
  } catch (err) {
    console.error('acf-console live selftest FAIL:', (err as Error)?.message ?? err, {
      refreshCount, approvalCalls, denyBody, pendingAuth,
    });
    process.exitCode = 1;
  } finally {
    await new Promise<void>((resolve) => {
      try {
        stub.close(() => resolve());
      } catch {
        resolve();
      }
    });
    clearTimeout(watchdog);
  }
}

void main();
