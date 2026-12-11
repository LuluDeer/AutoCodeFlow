/**
 * C1（R361）真栈验收（L4）：设备绑定 + personal 节点全链路。
 *
 * 与既有 e2e 的分工：n10 / desktop-smoke 全部离线、零 admin 依赖；本文件
 * **真 admin-api dist + 真 PG/Redis + 真 Electron**，钉住契约 §2.4 的四条断言：
 *   ① 登录后：PG `node` 行 = capability_profile personal、status online、
 *      owner_user_id=当前用户；UI「本机节点」显示在线；
 *   ② 退出登录：同一行转 offline（不是删除、不是新建）；
 *   ③ 同一 userData 重启：node id 不变、行数仍为 1（指纹幂等）；
 *   ④ 指纹只以尾段出现在 UI（全量指纹不出主进程）。
 *
 * 运行（需先 build admin-api dist 与 desktop dist）：
 *   cd apps/executor-desktop
 *   npx playwright test --config=e2e/playwright.personal-node.config.js
 *
 * 隔离手段：每次运行重建独立数据库（默认 autoflow_r361_e2e）、独立端口
 * （默认 3131，避开 3124/3125）与独立 ELECTRON_USER_DATA_DIR；绝不触碰
 * 开发者日常库、真实 ~/Library 与单实例锁。
 */
const { test, expect, _electron: electron } = require('@playwright/test');
const { spawn, spawnSync } = require('child_process');
const path = require('path');
const os = require('os');
const fs = require('fs');

const DESKTOP = path.join(__dirname, '..');
const ADMIN_API = path.join(DESKTOP, '..', 'admin-api');
const APP_ENTRY = path.join(DESKTOP, 'dist', 'main', 'index.js');
const PORT = Number(process.env.R361_API_PORT || 3131);
const DB_NAME = process.env.R361_DB_NAME || 'autoflow_r361_e2e';
const ADMIN_USER = 'admin';
const ADMIN_PASSWORD = process.env.INITIAL_ADMIN_PASSWORD || 'R361-e2e-Passw0rd!';
const BASE_URL = `http://127.0.0.1:${PORT}`;
const NODE_BIN = fs.existsSync('/opt/homebrew/bin/node') ? '/opt/homebrew/bin/node' : process.execPath;

function readEnvFile() {
  const envPath = path.join(ADMIN_API, '.env');
  const out = {};
  if (!fs.existsSync(envPath)) return out;
  for (const line of fs.readFileSync(envPath, 'utf8').split('\n')) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
    if (m) out[m[1]] = m[2];
  }
  return out;
}

const baseEnv = readEnvFile();
const pg = require(path.join(ADMIN_API, 'node_modules', 'pg'));

async function withPg(database, fn) {
  const client = new pg.Client({
    host: baseEnv.DB_HOST || 'localhost',
    port: Number(baseEnv.DB_PORT || 5432),
    user: baseEnv.DB_USERNAME,
    password: baseEnv.DB_PASSWORD,
    database,
  });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

async function recreateDatabase() {
  await withPg('postgres', async (client) => {
    await client.query(`DROP DATABASE IF EXISTS ${DB_NAME} WITH (FORCE)`);
    await client.query(`CREATE DATABASE ${DB_NAME}`);
  });
}

async function waitForHttp(url, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return true;
    } catch {
      /* 端口未就绪，继续等 */
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  return false;
}

function tmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

async function readNodeRows() {
  return withPg(DB_NAME, async (client) => {
    const res = await client.query(
      `SELECT id, device_fingerprint, capability_profile, status, owner_user_id
         FROM node WHERE device_fingerprint LIKE 'desk-%' ORDER BY created_at`,
    );
    return res.rows;
  });
}

async function waitNodeStatus(expected, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  let rows = [];
  while (Date.now() < deadline) {
    rows = await readNodeRows();
    if (rows.length === 1 && rows[0].status === expected) return rows[0];
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`node 未在 ${timeoutMs}ms 内进入 ${expected}；当前 ${JSON.stringify(rows)}`);
}

async function launchDesktop(userData) {
  const app = await electron.launch({
    executablePath: require('electron'),
    args: ['--lang=zh-CN', APP_ENTRY],
    env: { ...process.env, ELECTRON_USER_DATA_DIR: userData },
  });
  const win = await app.firstWindow();
  await win.waitForLoadState('domcontentloaded');
  return { app, win };
}

async function openConsoleTab(win) {
  // 走真实用户路径点页签（localStorage 预置会被卸载时的持久化覆盖，曾有
  // 「页面存在但 hidden」的假绿风险）。页签名来自 workbench-texts 的 tab.console。
  const tab = win.getByRole('tab', { name: '中台操作' });
  await expect(tab).toBeVisible({ timeout: 30000 });
  await tab.click();
  await expect(win.getByTestId('personal-node-card')).toBeVisible({ timeout: 30000 });
}

async function loginThroughUi(win) {
  await win.getByPlaceholder('输入中台用户名').fill(ADMIN_USER);
  await win.getByPlaceholder('输入密码').fill(ADMIN_PASSWORD);
  await win.getByRole('button', { name: '登录', exact: true }).click();
  await expect(win.getByText('本机节点').first()).toBeVisible({ timeout: 30000 });
  await expect(win.getByTestId('personal-node-card').getByText('在线').first()).toBeVisible({
    timeout: 30000,
  });
}

test.describe.serial('R361 设备绑定 + personal 节点真栈', () => {
  let server;
  let serverLog = '';
  let userData;
  let app;
  let win;

  test.beforeAll(async () => {
    expect(fs.existsSync(APP_ENTRY), 'desktop dist 缺失：先 npm run build:main && npm run build:renderer').toBe(true);
    expect(fs.existsSync(path.join(ADMIN_API, 'dist', 'main.js')), 'admin-api dist 缺失：先 npm run build').toBe(true);
    await recreateDatabase();
    server = spawn(NODE_BIN, ['dist/main.js'], {
      cwd: ADMIN_API,
      env: {
        ...process.env,
        ...baseEnv,
        NODE_ENV: 'production',
        // 生产姿态默认拒绝回环 CORS；本地真栈验收走官方显式开关。
        ALLOW_LOOPBACK_CORS: 'true',
        PORT: String(PORT),
        DB_DATABASE: DB_NAME,
        REDIS_DB: '15',
        INITIAL_ADMIN_PASSWORD: ADMIN_PASSWORD,
        INITIAL_ADMIN_EMAIL: 'r361-e2e@autoflow.local',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    server.stdout.on('data', (d) => { serverLog += d.toString(); });
    server.stderr.on('data', (d) => { serverLog += d.toString(); });
    const ready = await waitForHttp(`${BASE_URL}/api/health/live`, 180000);
    if (!ready) throw new Error(`admin-api 未就绪（${BASE_URL}）\n${serverLog.slice(-4000)}`);
    userData = tmpDir('r361-userdata-');
    fs.writeFileSync(
      path.join(userData, 'config.json'),
      // configured:true 会走「托盘常驻、不建窗」的 status 分支（startupWindowMode）；
      // e2e 需要窗口，所以用未配置态启动（向导只由 #wizard / ACF_FORCE_WIZARD 触发）。
      JSON.stringify({ configured: false, adminApiUrl: BASE_URL }),
      'utf8',
    );
  });

  test.afterAll(async () => {
    if (win && !win.isClosed()) await win.close().catch(() => undefined);
    if (app) await app.close().catch(() => undefined);
    if (server) server.kill('SIGTERM');
  });

  test('① 登录 → PG 行 personal/online/owner 正确、UI 在线且只露指纹尾段', async () => {
    ({ app, win } = await launchDesktop(userData));
    await openConsoleTab(win);
    await loginThroughUi(win);

    const row = await waitNodeStatus('online');
    expect(row.capability_profile).toBe('personal');
    expect(row.owner_user_id).toBeGreaterThan(0);
    expect(row.device_fingerprint).toMatch(/^desk-[0-9a-f]{32}$/);

    // 全量指纹与令牌绝不跨桥：卡片里只出现末 8 位。
    const cardText = await win.getByTestId('personal-node-card').innerText();
    expect(cardText).toContain(`…${row.device_fingerprint.slice(-8)}`);
    expect(cardText).not.toContain(row.device_fingerprint);
    expect(cardText.toLowerCase()).not.toContain('token');
    expect(await win.getByTestId('personal-node-card').getByText(row.id.slice(0, 8)).count()).toBeGreaterThan(0);

    const users = await withPg(DB_NAME, (c) => c.query('SELECT id FROM users WHERE username=$1', [ADMIN_USER]));
    expect(row.owner_user_id).toBe(users.rows[0].id);
  });

  test('② 退出登录 → 同一行转 offline（不删行、不换 id）', async () => {
    const before = (await readNodeRows())[0];
    await win.getByRole('button', { name: '退出登录', exact: true }).click();
    const after = await waitNodeStatus('offline');
    expect(after.id).toBe(before.id);
    expect((await readNodeRows()).length).toBe(1);
  });

  test('③ 同一 userData 重启 → 复用同一 node（指纹幂等、不新增行）', async () => {
    const before = (await readNodeRows())[0];
    await app.close();
    ({ app, win } = await launchDesktop(userData));
    await openConsoleTab(win);
    // 会话由 safeStorage 懒恢复：可能需要再登录一次才回到 ready。
    const loggedIn = await win.getByRole('button', { name: '退出登录', exact: true }).isVisible().catch(() => false);
    if (!loggedIn) await loginThroughUi(win);
    await waitNodeStatus('online');
    const rows = await readNodeRows();
    expect(rows.length).toBe(1);
    expect(rows[0].id).toBe(before.id);
  });
});
