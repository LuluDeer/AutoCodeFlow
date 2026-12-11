import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { expect, type APIResponse, type ElectronApplication } from '@playwright/test';
import { parse } from 'dotenv';

const webDir = fileURLToPath(new URL('../', import.meta.url));
const apiDir = fileURLToPath(new URL('../../admin-api/', import.meta.url));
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

export async function clientDatabaseRows<T>(database: string, sql: string, params?: unknown[]): Promise<T[]> {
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

export async function responseData<T>(response: Pick<APIResponse, 'status' | 'url' | 'json'>, status: number): Promise<T> {
  expect(response.status(), `${new URL(response.url()).pathname} status`).toBe(status);
  const body = await response.json();
  return (body.data ?? body) as T;
}

export function apiPath(fixture: { apiUrl: string }, path: string) {
  return `${fixture.apiUrl}/api${path}`;
}

function startService(args: string[], cwd: string, env: NodeJS.ProcessEnv) {
  const child = spawn(process.execPath, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let tail = '';
  const append = (chunk: Buffer) => { tail = (tail + chunk.toString()).slice(-3_000); };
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
  while (Date.now() < until && service.child.exitCode === null && service.child.signalCode === null) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(2_000) });
      if (response.ok) return;
    } catch {
      // Migration and compiler startup may precede the HTTP listener.
    }
    await delay(250);
  }
  throw new Error(`Test service did not become ready at ${url}\n${service.log()}`);
}

export async function startIsolatedEmployeeStack(options: {
  suite: 'c2' | 'c3';
  apiPort: string;
  webPort: string;
  dev: boolean;
  model?: { host: string; name: string };
}) {
  const apiMain = join(apiDir, 'dist/main.js');
  if (!existsSync(apiMain)) throw new Error('Build admin-api with npm run build before the employee acceptance suite.');
  const { suite, apiPort, webPort, dev, model } = options;
  const suffix = randomBytes(6).toString('hex');
  const database = `autoflow_${suite}_${suffix}_test`;
  const redis = `acf-${suite}-${suffix}`;
  const temp = mkdtempSync(join(tmpdir(), `acf-${suite}-`));
  const webUrl = `http://127.0.0.1:${webPort}`;
  const apiUrl = `http://127.0.0.1:${apiPort}`;
  const adminPassword = `Acf!8${randomBytes(16).toString('hex')}`;
  const userPassword = `${suite.toUpperCase()}!8${randomBytes(16).toString('hex')}`;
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
      if (existing) throw new Error(`Test port already serves HTTP: ${url}`);
    }
    await clientDatabaseRows('postgres', `CREATE DATABASE "${database}"`);
    databaseCreated = true;
    await exec('docker', ['run', '--rm', '-d', '--name', redis, '-p', '127.0.0.1::6379', 'redis:7-alpine'], { timeout: 30_000 });
    redisCreated = true;
    const { stdout: publishedRedis } = await exec('docker', ['port', redis, '6379/tcp'], { timeout: 5_000 });
    const redisPort = /127\.0\.0\.1:(\d+)/.exec(publishedRedis)?.[1];
    if (!redisPort) throw new Error('Could not resolve the isolated Redis port.');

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
      INITIAL_ADMIN_PASSWORD: adminPassword,
      INITIAL_ADMIN_EMAIL: `${suite}-admin@autoflow.local`,
      ...(model ? {
        AI_PROVIDER: 'ollama',
        OLLAMA_HOST: model.host,
        OLLAMA_MODEL: model.name,
        AI_ALLOW_PRIVATE_NETWORK: 'true',
      } : { AI_PROVIDER: 'disabled' }),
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
    if (!dev) await exec(process.execPath, [vite, 'build', '--outDir', outDir], { cwd: webDir, env: viteEnv, timeout: 150_000 });
    const serve = dev ? [vite] : [vite, 'preview', '--outDir', outDir];
    const web = startService([...serve, '--host', '127.0.0.1', '--port', webPort, '--strictPort'], webDir, viteEnv);
    children.push(web.child);
    await Promise.all([waitHttp(`${apiUrl}/api/health/live`, api), waitHttp(webUrl, web)]);

    return { temp, apiUrl, webUrl, database, adminPassword, userPassword, cleanup };
  } catch (error) {
    await cleanup();
    throw error;
  }
}

/** Returns true when the suite had to stop its own Electron process after the quit deadline. */
export async function closeEmployeeStackElectron(app: ElectronApplication) {
  const child = app.process();
  if (child.exitCode !== null || child.signalCode !== null) return false;
  const exited = new Promise<true>((resolve) => child.once('exit', () => resolve(true)));
  const closing = app.evaluate(({ BrowserWindow }) => {
    for (const window of BrowserWindow.getAllWindows()) window.destroy();
  }).catch(() => undefined).then(() => app.close());
  const closed = await Promise.race([
    Promise.all([closing, exited]).then(() => true, () => false),
    delay(10_000, false, { ref: false }),
  ]);
  if (closed) return false;

  if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  expect(await Promise.race([exited, delay(5_000, false, { ref: false })]), 'test Electron process exited').toBe(true);
  return true;
}
