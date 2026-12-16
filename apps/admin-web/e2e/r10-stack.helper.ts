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
import { expect } from '@playwright/test';

/**
 * W11 专用真栈 helper：语义等同 apps/admin-web/scripts/playwright.employee-stack.ts，
 * 唯一差异是**预建 vite build 的 outDir**——本机 vite.config.ts 的
 * precompress-assets 插件 closeBundle 直接 readdir(outDir)，outDir 不存在会
 * 把一次正常构建误报成 ENOENT。该缺陷属业务配置，本切片不改，只在 e2e 侧规避。
 */
const webDir = fileURLToPath(new URL('../', import.meta.url));
const apiDir = fileURLToPath(new URL('../../admin-api', import.meta.url));
const apiRequire = createRequire(join(apiDir, 'package.json'));
const { Client } = apiRequire('pg');
const exec = promisify(execFile);
const databaseEnvPath = join(apiDir, '.env');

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
    const result: { rows: T[] } = await client.query(sql, params);
    return result.rows;
  } finally {
    await client.end();
  }
}

function startService(args: string[], cwd: string, env: NodeJS.ProcessEnv) {
  const child = spawn(process.execPath, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let tail = '';
  const append = (chunk: Buffer) => { tail = `${tail}${chunk.toString()}`.slice(-3_000); };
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
  const until = Date.now() + 75_000;
  let last = '';
  while (Date.now() < until && service.child.exitCode === null && service.child.signalCode === null) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(2_000) });
      if (response.ok) return;
    } catch (error) {
      last = error instanceof Error ? error.message : String(error);
    }
    await delay(250);
  }
  throw new Error(`真栈服务未就绪 ${url}\n${last}\n${service.log()}`);
}

export async function startR10Stack(options: {
  apiPort: string;
  webPort: string;
}) {
  const apiMain = join(apiDir, 'dist/main.js');
  if (!existsSync(apiMain)) throw new Error('请先在 apps/admin-api 执行 npm run build');
  const { apiPort, webPort } = options;
  const suffix = randomBytes(6).toString('hex');
  const database = `autoflow_r10_${suffix}_test`;
  const redis = `acf-r10-${suffix}`;
  const temp = mkdtempSync(join(tmpdir(), 'acf-r10-'));
  const webUrl = `http://127.0.0.1:${webPort}`;
  const apiUrl = `http://127.0.0.1:${apiPort}`;
  const adminPassword = `Acf!8${randomBytes(16).toString('hex')}`;
  const children: ChildProcess[] = [];
  let databaseCreated = false;
  let redisCreated = false;

  const cleanup = async () => {
    await Promise.all(children.map(stopService));
    try {
      if (redisCreated) await exec('docker', ['rm', '-f', redis], { timeout: 20_000 });
    } finally {
      try {
        if (databaseCreated) await clientDatabaseRows('postgres', `DROP DATABASE "${database}" WITH (FORCE)`);
      } finally {
        rmSync(temp, { recursive: true, force: true });
      }
    }
  };

  try {
    for (const url of [apiUrl, webUrl]) {
      const existing = await fetch(url, { signal: AbortSignal.timeout(1_000) }).catch(() => null);
      if (existing) throw new Error(`测试端口已占用：${url}`);
    }
    await clientDatabaseRows('postgres', `CREATE DATABASE "${database}"`);
    databaseCreated = true;
    await exec('docker', ['run', '--rm', '-d', '--name', redis, '-p', '127.0.0.1::6379', 'redis:7-alpine'], { timeout: 30_000 });
    redisCreated = true;
    const { stdout: publishedRedis } = await exec('docker', ['port', redis, '6379/tcp'], { timeout: 5_000 });
    const redisPort = /127\.0\.0\.1:(\d+)/.exec(publishedRedis)?.[1];
    if (!redisPort) throw new Error('无法解析 docker Redis 端口');

    const api = startService([apiMain], apiDir, {
      PATH: process.env.PATH,
      NODE_ENV: 'production',
      SELFTEST_SKIP_ENV_FILE: '1',
      PORT: apiPort,
      ...postgresConnectionEnv(),
      DB_DATABASE: database,
      DB_POOL_SIZE: '5',
      REDIS_HOST: '127.0.0.1',
      REDIS_PORT: redisPort,
      CORS_ALLOWED_ORIGINS: webUrl,
      ALLOW_LOOPBACK_CORS: 'true',
      JWT_SECRET: randomBytes(32).toString('hex'),
      JWT_REFRESH_SECRET: randomBytes(32).toString('hex'),
      EXECUTOR_SECRET: randomBytes(32).toString('hex'),
      // 生产形态（NODE_ENV=production）下 configuration.ts 强制要求该键，
      // 否则任务 secrets / webhookSecret / AI apiKey 会被明文落库并直接拒绝启动。
      SEC_SECRETS_KEY: randomBytes(32).toString('hex'),
      INITIAL_ADMIN_PASSWORD: adminPassword,
      INITIAL_ADMIN_EMAIL: `r10-admin@autoflow.local`,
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
    await exec(process.execPath, [vite, 'build', '--outDir', outDir], {
      cwd: webDir,
      env: viteEnv,
      timeout: 180_000,
    });
    const web = startService(
      [vite, 'preview', '--outDir', outDir, '--host', '127.0.0.1', '--port', webPort, '--strictPort'],
      webDir,
      viteEnv,
    );
    children.push(web.child);
    await Promise.all([
      waitHttp(`${apiUrl}/api/health/live`, api),
      waitHttp(webUrl, web),
    ]);
    expect(existsSync(join(outDir, 'index.html')), 'vite 生产包必须产出 index.html').toBe(true);
    return { temp, apiUrl, webUrl, database, adminPassword, cleanup };
  } catch (error) {
    await cleanup();
    throw error;
  }
}
