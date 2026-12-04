// 真实进程级验证：vite dev proxy -> admin-api -> PG/Redis
import fs from 'node:fs';
import { createRequire } from 'node:module';
const require_ = createRequire('/Users/zou/project/AutoCodeFlow/apps/admin-api/package.json');
const dotenv = require_('dotenv');

import fs0 from 'node:fs';
fs0.mkdirSync('/tmp/acf-verify', { recursive: true });
const root = '/Users/zou/project/AutoCodeFlow';
const appEnv = dotenv.parse(fs.readFileSync(`${root}/apps/admin-api/.env`));
const pw = appEnv.INITIAL_ADMIN_PASSWORD;
const email = 'admin'; // 种子账号 username=admin；登录仅按 username 查（邮箱不可登录）

const WEB = 'http://localhost:5176';
const API = 'http://localhost:3105';
const out = { steps: [] };
function ok(name, cond, detail) {
  out.steps.push({ name, pass: !!cond, detail });
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? '  :: ' + JSON.stringify(detail) : ''}`);
}

async function login(base, password) {
  const res = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: email, password }),
  });
  const json = await res.json().catch(() => null);
  return { status: res.status, json };
}

// ① 经 vite dev proxy 登录（浏览器实际走的路径：同源 /api）
const viaProxy = await login(WEB, pw);
ok('vite proxy /api/auth/login 2xx', viaProxy.status === 200 || viaProxy.status === 201, { status: viaProxy.status });
const token = viaProxy.json?.data?.accessToken;
ok('响应含 accessToken', typeof token === 'string' && token.length > 20, { tokenLen: token?.length ?? 0 });
ok('响应含 refreshToken', typeof viaProxy.json?.data?.refreshToken === 'string', { refreshTokenLen: viaProxy.json?.data?.refreshToken?.length ?? 0 });

// ② 直连 admin-api 校验 token 可续用
const me = await fetch(`${API}/api/auth/profile`, { headers: { authorization: `Bearer ${token}` } });
const meJson = await me.json().catch(() => null);
const meData = meJson?.data ?? meJson;
ok('/api/auth/profile 200 且身份一致', me.status === 200 && meData?.username === 'admin', {
  status: me.status,
  username: meData?.username,
  email: meData?.email,
  role: meData?.role,
});

// ③ 任务列表接口（工作台依赖）
const tasks = await fetch(`${API}/api/tasks?page=1&pageSize=5`, {
  headers: { authorization: `Bearer ${token}` },
});
const tasksJson = await tasks.json().catch(() => null);
const tData = tasksJson?.data ?? tasksJson;
const items = tData?.items ?? tData?.list ?? tData?.data ?? tData;
ok('/api/tasks 200 且返回列表结构', tasks.status === 200 && (Array.isArray(items) || typeof tData?.total === 'number'), {
  status: tasks.status,
  total: tData?.total ?? tData?.pagination?.total ?? 'n/a',
  itemCount: Array.isArray(items) ? items.length : 'n/a',
});

// ④ 错误口令负向断言（证明登录不是无脑放行）
const bad = await login(API, 'definitely-wrong-password-123!');
ok('错误口令被拒 401', bad.status === 401, { status: bad.status });

fs.writeFileSync('/tmp/acf-verify/http-check.json', JSON.stringify(out, null, 2));
const failed = out.steps.filter((s) => !s.pass);
console.log(`\n${out.steps.length - failed.length}/${out.steps.length} passed`);
process.exit(failed.length ? 1 : 0);
