import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { parse } from 'dotenv';
import { expect, type APIRequestContext, type Page, type Response } from '@playwright/test';
import { record, writeJson, type Evidence, type Json } from './r13-evidence.helper';

/**
 * R16 真栈 helper（语义沿用 r10-stack.helper.ts）：独立真 PostgreSQL 库 +
 * docker Redis + **真 admin-api dist** + 当前 src 的 vite 生产构建 + vite preview
 * + Playwright 自带 Chromium。
 *
 * 与 r10 的两处差异，都是为了「验收的是 HEAD 这一批交付」：
 *
 *  1. **api dist 来源可切换**：默认跑 /tmp/acf-r16-api/apps/admin-api/dist/main.js
 *     —— 那是用 "git archive HEAD apps/admin-api" 快照 + 符号链接本仓 node_modules
 *     构建出来的 dist。理由：验收进行时工作树里可能有并行 agent 的半成品改动
 *     （实测 2026-12-15 在本仓跑 npm run build 会因 dispatch/node-runtime.service.ts
 *     的在途编辑而失败），而验收对象是 HEAD 这一批交付。可用 ACF_R16_API_DIST_DIR
 *     指到别的 dist 目录，或设 ACF_R16_API_DIST_DIR=repo 强制用本仓 dist。
 *  2. **stack.json 记 HEAD / git status 快照 / 构建耗时**：证据要能回答「这份绿是
 *     在哪个 commit、哪个工作树状态下跑出来的」。
 */

const webDir = fileURLToPath(new URL('../', import.meta.url));
const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));
const repoApiDir = fileURLToPath(new URL('../../admin-api', import.meta.url));
const apiRequire = createRequire(join(repoApiDir, 'package.json'));
const { Client } = apiRequire('pg');
const exec = promisify(execFile);
const databaseEnvPath = join(repoApiDir, '.env');

/** HEAD 快照 dist（见文件头注释）。 */
export const HEAD_SNAPSHOT_API_DIR = '/tmp/acf-r16-api/apps/admin-api';

export interface StackGitMeta {
  head: string;
  branch: string;
  status: string[];
  dirty: boolean;
}

export interface R16Stack {
  temp: string;
  apiUrl: string;
  webUrl: string;
  database: string;
  adminPassword: string;
  /** 实跑的真 admin-api dist 目录（进程 cwd 与该目录下的 dist/main.js）。 */
  apiDistDir: string;
  apiDistSource: 'head-snapshot' | 'repo-dist' | 'override';
  apiDistBuiltAt: string;
  webBuildMs: number;
  git: StackGitMeta;
  startupAt: string;
  cleanup: () => Promise<void>;
}

function postgresConnectionEnv() {
  const source = existsSync(databaseEnvPath) ? parse(readFileSync(databaseEnvPath)) : {};
  return {
    DB_HOST: process.env.DB_HOST ?? source.DB_HOST ?? '127.0.0.1',
    DB_PORT: process.env.DB_PORT ?? source.DB_PORT ?? '5432',
    DB_USERNAME: process.env.DB_USERNAME ?? source.DB_USERNAME ?? 'postgres',
    DB_PASSWORD: process.env.DB_PASSWORD ?? source.DB_PASSWORD,
  };
}

async function clientDatabaseRows<T>(database: string, sql: string, params?: unknown[]): Promise<T[]> {
  const env = postgresConnectionEnv();
  const client = new Client({
    host: env.DB_HOST,
    port: Number(env.DB_PORT),
    user: env.DB_USERNAME,
    password: env.DB_PASSWORD,
    database,
    connectionTimeoutMillis: 5_000,
  });
  await client.connect();
  try {
    const result = (await client.query(sql, params)) as unknown as { rows: T[] };
    return result.rows;
  } finally {
    await client.end();
  }
}

function startService(args: string[], cwd: string, env: NodeJS.ProcessEnv) {
  const child = spawn(process.execPath, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let tail = '';
  const append = (chunk: Buffer) => {
    tail = (tail + chunk.toString()).slice(-4_000);
  };
  child.stdout.on('data', append);
  child.stderr.on('data', append);
  child.on('error', (error) => append(Buffer.from(error.message)));
  return { child, log: () => tail };
}

async function stopService(child: ChildProcess) {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
  const closed = new Promise<void>((resolve) => child.once('exit', () => resolve()));
  child.kill('SIGTERM');
  const timer = setTimeout(() => child.kill('SIGKILL'), 12_000);
  try {
    await closed;
  } finally {
    clearTimeout(timer);
  }
}

async function waitHttp(url: string, service: ReturnType<typeof startService>) {
  const until = Date.now() + 90_000;
  let last = '';
  while (Date.now() < until && service.child.exitCode === null && service.child.signalCode === null) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(2_000) });
      if (response.ok) return;
      last = 'HTTP ' + response.status;
    } catch (error) {
      last = error instanceof Error ? error.message : String(error);
    }
    await delay(250);
  }
  throw new Error('真栈服务未就绪 ' + url + '\n' + last + '\n' + service.log());
}

/** HEAD / 分支 / 工作树快照：证据要说明「这次绿是在哪个工作树状态下跑出来的」。 */
export async function readGitMeta(): Promise<StackGitMeta> {
  const run = async (args: string[]): Promise<string> => {
    try {
      const { stdout } = await exec('git', args, { cwd: repoRoot, timeout: 15_000 });
      return stdout;
    } catch {
      return '';
    }
  };
  const head = (await run(['rev-parse', 'HEAD'])).trim();
  const branch = (await run(['rev-parse', '--abbrev-ref', 'HEAD'])).trim();
  const status = (await run(['status', '--porcelain']))
    .split('\n')
    .map((line) => line.trimEnd())
    .filter(Boolean);
  return { head, branch, status, dirty: status.length > 0 };
}

function resolveApiDistDir(): { dir: string; source: R16Stack['apiDistSource'] } {
  const override = process.env.ACF_R16_API_DIST_DIR ?? '';
  if (override === 'repo') return { dir: repoApiDir, source: 'repo-dist' };
  if (override) return { dir: override, source: 'override' };
  if (existsSync(join(HEAD_SNAPSHOT_API_DIR, 'dist/main.js'))) {
    return { dir: HEAD_SNAPSHOT_API_DIR, source: 'head-snapshot' };
  }
  return { dir: repoApiDir, source: 'repo-dist' };
}

export async function startR16Stack(options: {
  apiPort: string;
  webPort: string;
  /** 证据目录：写 stack.json（首写）与 stack-<name>.json。 */
  runDir: string;
  stackJsonName?: string;
}): Promise<R16Stack> {
  const { apiPort, webPort } = options;
  const { dir: apiDistDir, source: apiDistSource } = resolveApiDistDir();
  const apiMain = join(apiDistDir, 'dist/main.js');
  if (!existsSync(apiMain)) {
    throw new Error(
      '缺少真 admin-api dist：' + apiMain + '\n先构建（HEAD 快照）：' +
        'git archive HEAD apps/admin-api | tar -x -C /tmp/acf-r16-api && ' +
        'ln -s <repo>/apps/admin-api/node_modules /tmp/acf-r16-api/apps/admin-api/node_modules && ' +
        'cd /tmp/acf-r16-api/apps/admin-api && npx nest build -p tsconfig.build.json',
    );
  }
  const suffix = randomBytes(6).toString('hex');
  const database = 'autoflow_r16_' + suffix + '_test';
  const redis = 'acf-r16-' + suffix;
  const temp = mkdtempSync(join(tmpdir(), 'acf-r16-'));
  const webUrl = 'http://127.0.0.1:' + webPort;
  const apiUrl = 'http://127.0.0.1:' + apiPort;
  const adminPassword = 'Acf!8' + randomBytes(16).toString('hex');
  const children: ChildProcess[] = [];
  let databaseCreated = false;
  let redisCreated = false;

  // 已显式提供 REDIS_HOST/REDIS_PORT（CI PG/Redis services）时复用既有 Redis，
  // 不再 docker 起一次性容器；缺省才回落本机 docker 路径。
  const redisHost = process.env.REDIS_HOST || '127.0.0.1';
  let redisPort = process.env.REDIS_PORT || '';

  const cleanup = async () => {
    await Promise.all(children.map(stopService));
    try {
      if (redisCreated) await exec('docker', ['rm', '-f', redis], { timeout: 20_000 });
    } finally {
      try {
        if (databaseCreated) {
          await clientDatabaseRows('postgres', 'DROP DATABASE "' + database + '" WITH (FORCE)');
        }
      } finally {
        rmSync(temp, { recursive: true, force: true });
      }
    }
  };

  try {
    for (const url of [apiUrl, webUrl]) {
      const existing = await fetch(url, { signal: AbortSignal.timeout(1_000) }).catch(() => null);
      if (existing) throw new Error('测试端口已占用：' + url);
    }
    await clientDatabaseRows('postgres', 'CREATE DATABASE "' + database + '"');
    databaseCreated = true;
    if (!redisPort) {
      await exec('docker', ['run', '--rm', '-d', '--name', redis, '-p', '127.0.0.1::6379', 'redis:7-alpine'], {
        timeout: 30_000,
      });
      redisCreated = true;
      const { stdout: publishedRedis } = await exec('docker', ['port', redis, '6379/tcp'], { timeout: 5_000 });
      redisPort = /127\.0\.0\.1:(\d+)/.exec(publishedRedis)?.[1] || '';
      if (!redisPort) throw new Error('无法解析 docker Redis 端口');
    }

    const api = startService([apiMain], apiDistDir, {
      PATH: process.env.PATH,
      NODE_ENV: 'production',
      SELFTEST_SKIP_ENV_FILE: '1',
      PORT: apiPort,
      ...postgresConnectionEnv(),
      DB_DATABASE: database,
      DB_POOL_SIZE: '5',
      REDIS_HOST: redisHost,
      REDIS_PORT: redisPort,
      CORS_ALLOWED_ORIGINS: webUrl,
      ALLOW_LOOPBACK_CORS: 'true',
      JWT_SECRET: randomBytes(32).toString('hex'),
      JWT_REFRESH_SECRET: randomBytes(32).toString('hex'),
      EXECUTOR_SECRET: randomBytes(32).toString('hex'),
      INITIAL_ADMIN_PASSWORD: adminPassword,
      INITIAL_ADMIN_EMAIL: 'r16-admin@autoflow.local',
      AI_PROVIDER: 'disabled',
      LOG_LEVEL: 'warn',
    });
    children.push(api.child);

    const vite = join(webDir, 'node_modules/vite/bin/vite.js');
    const viteEnv = {
      ...process.env,
      VITE_API_URL_INTERNAL: '/api',
      VITE_API_URL_EXTERNAL: '',
      VITE_API_PROXY_TARGET: apiUrl,
      VITE_API_PROXY_ORIGIN_REWRITE: webUrl,
    };
    const outDir = join(temp, 'web');
    mkdirSync(outDir, { recursive: true }); // 规避 precompress-assets 的 outDir readdir 竞态
    const buildStart = Date.now();
    await exec(process.execPath, [vite, 'build', '--outDir', outDir], {
      cwd: webDir,
      env: viteEnv,
      timeout: 240_000,
    });
    const webBuildMs = Date.now() - buildStart;
    const web = startService(
      [vite, 'preview', '--outDir', outDir, '--host', '127.0.0.1', '--port', webPort, '--strictPort'],
      webDir,
      viteEnv,
    );
    children.push(web.child);
    const [git] = await Promise.all([
      readGitMeta(),
      waitHttp(apiUrl + '/api/health/live', api),
      waitHttp(webUrl, web),
    ]);
    expect(existsSync(join(outDir, 'index.html')), 'vite 生产包必须产出 index.html').toBe(true);
    const statOut = (await exec('stat', ['-f', '%m', apiMain], { timeout: 5_000 })).stdout.trim();
    const stack: R16Stack = {
      temp,
      apiUrl,
      webUrl,
      database,
      adminPassword,
      apiDistDir,
      apiDistSource,
      apiDistBuiltAt: new Date(Number(statOut) * 1_000).toISOString(),
      webBuildMs,
      git,
      startupAt: new Date().toISOString(),
      cleanup,
    };
    const stackJson = {
      at: new Date().toISOString(),
      apiUrl,
      webUrl,
      database,
      apiPort,
      webPort,
      git: { head: git.head, branch: git.branch, dirty: git.dirty, status: git.status },
      apiDist: { dir: apiDistDir, source: apiDistSource, builtAt: stack.apiDistBuiltAt },
      webBuild: {
        outDir,
        builtAt: new Date(Date.now() - webBuildMs).toISOString(),
        buildMs: webBuildMs,
        vite: 'vite build (production) + vite preview',
      },
      redis: { container: redis, image: 'redis:7-alpine' },
      browser: 'Playwright bundled Chromium (real browser; no page.route / no mock)',
      note:
        '独立随机库(真 PostgreSQL) + docker Redis + 真 admin-api dist + 当前 src 的 vite 生产构建 + vite preview + Playwright Chromium；端口为 OS 临时端口',
    };
    const name = options.stackJsonName ?? 'stack.json';
    writeJson(options.runDir, name, stackJson);
    if (name !== 'stack.json' && !existsSync(join(options.runDir, 'stack.json'))) {
      writeJson(options.runDir, 'stack.json', { ...stackJson, firstWrittenBy: name });
    }
    return stack;
  } catch (error) {
    await cleanup();
    throw error;
  }
}

/** OS 临时端口：并发 agent 各自拿不同端口，不抢固定端口。 */
export async function freePort(): Promise<number> {
  const { createServer } = await import('node:net');
  return await new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

export interface ApiResult<T = Json> {
  status: number;
  body: T;
  raw: Json;
  url: string;
}

export async function apiCall<T = Json>(
  stack: R16Stack,
  request: APIRequestContext,
  method: 'GET' | 'POST',
  path: string,
  token?: string,
  data?: Json,
): Promise<ApiResult<T>> {
  const url = stack.apiUrl + '/api' + path;
  const headers: Record<string, string> = token ? { Authorization: 'Bearer ' + token } : {};
  const options = { headers, ...(data === undefined ? {} : { data }) };
  const resp = method === 'GET' ? await request.get(url, options) : await request.post(url, options);
  const text = await resp.text().catch(() => '');
  let parsed: Json;
  try {
    parsed = text ? JSON.parse(text) : {};
  } catch {
    parsed = { parseError: text.slice(0, 300) };
  }
  return { status: resp.status(), body: (parsed?.data ?? parsed) as T, raw: parsed, url: resp.url() };
}

function newPgClient(stack: R16Stack) {
  const env = postgresConnectionEnv();
  return new Client({
    host: env.DB_HOST,
    port: Number(env.DB_PORT),
    user: env.DB_USERNAME,
    password: env.DB_PASSWORD,
    database: stack.database,
    connectionTimeoutMillis: 5_000,
  });
}

/** 直连真 PG（连接参数取 apps/admin-api/.env，库名是本次 stack 的随机库）。 */
export async function dbQuery<T extends Json = Json>(
  stack: R16Stack,
  sql: string,
  params: unknown[] = [],
): Promise<T[]> {
  const client = newPgClient(stack);
  await client.connect();
  try {
    const result = (await client.query(sql, params)) as unknown as { rows: T[] };
    return result.rows;
  } finally {
    await client.end();
  }
}

export async function dbCount(stack: R16Stack, sql: string, params: unknown[] = []): Promise<number> {
  const rows = await dbQuery<{ n: string | number }>(stack, sql, params);
  return Number(rows[0]?.n ?? 0);
}

/** 只认方法 + 路径的响应等待器（真实网络，无拦截）。 */
export function waitPost(page: Page, pathname: string): Promise<Response> {
  return page.waitForResponse(
    (r) => {
      if (r.request().method() !== 'POST') return false;
      try {
        return new URL(r.url()).pathname === pathname;
      } catch {
        return false;
      }
    },
    { timeout: 30_000 },
  );
}

/** 真浏览器登录：走登录页表单，断言 localStorage 落 auth（不注入 token、不假登录）。 */
export async function browserLoginAs(
  page: Page,
  stack: R16Stack,
  ev: Evidence,
  username: string,
  password: string,
  expectedRole: RegExp,
  lang: 'zh' | 'en' = 'zh',
): Promise<string> {
  await page.addInitScript((value: string) => {
    localStorage.setItem('autoflow-lang', value);
  }, lang);
  const zh = lang === 'zh';
  await page.goto(stack.webUrl + '/login');
  await page.getByRole('textbox', { name: zh ? '用户名' : /username/i }).fill(username);
  await page.getByRole('textbox', { name: zh ? '密码' : /password/i }).fill(password);
  await page.locator('form button[type="submit"]').click();
  await expect.poll(() => page.url(), { timeout: 30_000 }).not.toContain('/login');
  await expect
    .poll(async () => page.evaluate(() => localStorage.getItem('autoflow-auth')), { timeout: 30_000 })
    .toBeTruthy();
  const readRole = async (): Promise<string> => {
    const raw = await page.evaluate(() => localStorage.getItem('autoflow-auth'));
    try {
      return String(JSON.parse(raw ?? '{}')?.state?.user?.role ?? '');
    } catch {
      return '';
    }
  };
  await expect.poll(readRole, { timeout: 30_000 }).toMatch(expectedRole);
  const role = await readRole();
  const authRaw = await page.evaluate(() => localStorage.getItem('autoflow-auth'));
  record(ev, '浏览器真实登录 ' + username + '（role=' + role + ', lang=' + lang + '）', expectedRole.test(role) && !!authRaw, {
    url: page.url(),
    role,
    lang,
    hasToken: !!authRaw,
  });
  return role;
}

export function createEvidence(stack: R16Stack | undefined, file: string, title: string): Evidence {
  return {
    file,
    path: title,
    url: stack?.webUrl ?? '',
    apiUrl: stack?.apiUrl ?? '',
    webUrl: stack?.webUrl ?? '',
    database: stack?.database ?? '',
    browser: 'Playwright bundled Chromium (real browser, no page.route/mock)',
    startedAt: new Date().toISOString(),
    assertions: [],
    clickSequence: [],
    apiStatus: [],
    dbAssertions: [],
    screenshots: [],
    gaps: [],
  };
}

/**
 * 每个 spec 写自己的 cleanup-<spec>.json，并把全部 per-spec 结果汇总成 cleanup.json。
 * 两个 spec 共用同一个证据目录，谁后跑谁负责汇总（不静默覆盖对方的残留结论）。
 */
export function writeCleanup(runDir: string, spec: string, payload: Json): void {
  writeJson(runDir, 'cleanup-' + spec + '.json', payload);
  const specs: Json[] = [];
  for (const name of ['r16-cost-report', 'r16-orchestration-run-actions']) {
    try {
      const parsed = JSON.parse(readFileSync(join(runDir, 'cleanup-' + name + '.json'), 'utf8')) as Json;
      specs.push({ spec: name, allZero: parsed.allZero, residue: parsed.residue });
    } catch {
      /* 该 spec 还没跑过：不登记，不猜 */
    }
  }
  writeJson(runDir, 'cleanup.json', {
    at: new Date().toISOString(),
    writtenBy: spec,
    allZero: specs.length > 0 && specs.every((entry) => entry.allZero === true),
    specs,
  });
}

export function mark(message: string): void {
  console.log('[r16 ' + new Date().toISOString() + '] ' + message);
}

/**
 * 反假绿开关：ACF_R16_FALSE_GREEN=tautology 时把一条关键断言改成恒真，
 * 随后由 falseGreenGuard 强制转红（退出码必须非零）。
 */
export const FALSE_GREEN_MODE = process.env.ACF_R16_FALSE_GREEN ?? '';
export const TAUTOLOGY_PROBE = FALSE_GREEN_MODE === 'tautology';

export function falseGreenGuard(ev: Evidence, runDir: string, changed: string): void {
  if (!TAUTOLOGY_PROBE) return;
  writeJson(runDir, 'anti-false-green.json', {
    at: new Date().toISOString(),
    mode: FALSE_GREEN_MODE,
    changedAssertion: changed,
    changedTo: 'TAUTOLOGY_PROBE || (<原断言>)',
    expected: 'RED（非零退出）',
    observed: 'RED（恒真断言之后由 fail-closed 守卫强制转红）',
    tautologyAssertionRecorded: 'PASS（vacuous）',
    note: '恒真开关触发 fail-closed 守卫：断言被改成恒真后仍必须转红，禁止假绿。',
  });
  record(ev, '反假绿 fail-closed：恒真模式下必须非零退出', false, { mode: FALSE_GREEN_MODE, changed });
}
