import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { expect, request, type APIRequestContext, type APIResponse } from '@playwright/test';
import { parse } from 'dotenv';

const webDir = fileURLToPath(new URL('../', import.meta.url));
const apiDir = fileURLToPath(new URL('../../admin-api/', import.meta.url));
const apiRequire = createRequire(join(apiDir, 'package.json'));
const { Client } = apiRequire('pg');
const exec = promisify(execFile);
const databaseEnvPath = join(apiDir, '.env');

interface UserFixture {
  id: number;
  username: string;
  headers: { Authorization: string };
}

export interface NodeFixture { id: string; deviceFingerprint: string; ownerUserId: number; assetOwnership: string }

export interface Fixtures {
  apiUrl: string;
  database: string;
  admin: UserFixture['headers'];
  adminPassword: string;
  userPassword: string;
  owner: UserFixture;
  other: UserFixture;
  desktopUser: UserFixture;
  employee: { id: string; versionId: string; name: string };
  ownerNode: NodeFixture;
  otherNode: NodeFixture;
  sharedNode: NodeFixture;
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
  throw new Error(`C2 test service did not become ready at ${url}\n${service.log()}`);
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

export async function responseData<T>(response: Pick<APIResponse, 'status' | 'url' | 'json'>, status: number): Promise<T> {
  expect(response.status(), `${new URL(response.url()).pathname} status`).toBe(status);
  const body = await response.json();
  return (body.data ?? body) as T;
}

export function apiPath(fixture: Pick<Fixtures, 'apiUrl'>, path: string) {
  return `${fixture.apiUrl}/api${path}`;
}

async function provision(api: APIRequestContext, base: Pick<Fixtures, 'apiUrl' | 'database' | 'adminPassword' | 'userPassword'>): Promise<Fixtures> {
  async function login(username: string, password: string) {
    const response = await api.post(apiPath(base, '/auth/login'), { data: { username, password } });
    expect([200, 201]).toContain(response.status());
    const body = await responseData<{ accessToken: string }>(response, response.status());
    expect(body.accessToken).toBeTruthy();
    return { Authorization: `Bearer ${body.accessToken}` };
  }

  async function create<T>(path: string, headers: UserFixture['headers'], data: object) {
    return responseData<T>(await api.post(apiPath(base, path), { headers, data }), 201);
  }

  const admin = await login('admin', base.adminPassword);
  async function addUser(username: string): Promise<UserFixture> {
    const { id } = await create<{ id: number }>('/users', admin, {
      username, password: base.userPassword, email: `${username}@autoflow.local`, role: 'user',
    });
    return { id, username, headers: await login(username, base.userPassword) };
  }

  const owner = await addUser('c2-owner');
  const other = await addUser('c2-other');
  const desktopUser = await addUser('c2-desktop');
  const name = 'C2 验收员工';
  const key = 'c2.read-status';
  await create('/capabilities', admin, {
    key, kind: 'skill', label: '验收读状态', visibility: 'global', manifest: { name: key },
  });
  const { id } = await create<{ id: string }>('/employees', admin, { name, title: '会话验收' });
  const version = await create<{ id: string }>(`/employees/${id}/versions`, admin, {
    personaPrompt: '你负责核对会话记录。', capabilitySet: [key], changelog: 'C2 fixture',
  });
  await create(`/employees/${id}/versions/${version.id}/publish`, admin, { changelog: 'C2 fixture' });
  for (const user of [owner, desktopUser]) {
    await create(`/employees/${id}/grants`, admin, { principalKind: 'user', userId: user.id, capabilitySubset: [] });
  }

  function registerAccountDevice(user: UserFixture, clientVersion: string) {
    return create<NodeFixture>('/nodes/register', user.headers, {
      deviceFingerprint: `c2-${user.username}-${randomBytes(16).toString('hex')}`,
      machineToken: randomBytes(32).toString('hex'),
      clientVersion,
    });
  }

  const [ownerNode, otherNode] = await Promise.all([
    registerAccountDevice(owner, '2.7.1'),
    registerAccountDevice(other, '2.7.2'),
  ]);
  await responseData(await api.post(apiPath(base, `/nodes/${otherNode.id}/orphaned`), { headers: admin }), 200);
  // The personal registration API cannot create a shared row. Seed that control directly.
  const [sharedNode] = await clientDatabaseRows<NodeFixture>(base.database, `
    INSERT INTO node (id, device_fingerprint, machine_token_hash, owner_user_id, capability_profile, asset_ownership, status)
    VALUES ($1, $2, $3, $4, 'shared', 'shared_workstation', 'online')
    RETURNING id, device_fingerprint AS "deviceFingerprint", owner_user_id AS "ownerUserId",
              asset_ownership AS "assetOwnership"
  `, [randomUUID(), `c2-shared-${randomBytes(16).toString('hex')}`, randomBytes(32).toString('hex'), owner.id]);

  return { ...base, admin, owner, other, desktopUser, employee: { id, versionId: version.id, name }, ownerNode, otherNode, sharedNode };
}

export default async function setup() {
  const apiMain = join(apiDir, 'dist/main.js');
  if (!existsSync(apiMain)) throw new Error('Build admin-api with npm run build before the C2 acceptance suite.');
  const suffix = randomBytes(6).toString('hex');
  const database = `autoflow_c2_${suffix}_test`;
  const redis = `acf-c2-${suffix}`;
  const temp = mkdtempSync(join(tmpdir(), 'acf-c2-'));
  const webPort = process.env.ACF_C2_WEB_PORT || '5193';
  const apiPort = process.env.ACF_C2_API_PORT || '3132';
  const webUrl = `http://127.0.0.1:${webPort}`;
  const apiUrl = `http://127.0.0.1:${apiPort}`;
  const adminPassword = `Acf!8${randomBytes(16).toString('hex')}`;
  const fixturePassword = `C2!8${randomBytes(16).toString('hex')}`;
  const children: ChildProcess[] = [];
  let databaseCreated = false;
  let redisCreated = false;
  const cleanup = async () => {
    await Promise.all(children.map(stopService));
    try {
      if (redisCreated) await exec('docker', ['rm', '-f', redis], { timeout: 20_000 });
    } finally {
      try {
        if (databaseCreated) {
          await clientDatabaseRows('postgres', `DROP DATABASE "${database}" WITH (FORCE)`);
        }
      } finally {
        rmSync(temp, { recursive: true, force: true });
      }
    }
  };

  try {
    // Refuse an existing listener before creating resources, even if that listener is healthy.
    for (const url of [apiUrl, webUrl]) {
      const existing = await fetch(url, { signal: AbortSignal.timeout(1_000) }).catch(() => null);
      if (existing) throw new Error(`C2 test port already serves HTTP: ${url}`);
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
      INITIAL_ADMIN_EMAIL: 'c2-admin@autoflow.local',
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
    const dev = process.env.ACF_C2_DEV === '1';
    if (!dev) await exec(process.execPath, [vite, 'build', '--outDir', outDir], { cwd: webDir, env: viteEnv, timeout: 150_000 });
    const serve = dev ? [vite] : [vite, 'preview', '--outDir', outDir];
    const web = startService([...serve, '--host', '127.0.0.1', '--port', webPort, '--strictPort'], webDir, viteEnv);
    children.push(web.child);
    await Promise.all([waitHttp(`${apiUrl}/api/health/live`, api), waitHttp(webUrl, web)]);

    const apiRequest = await request.newContext();
    try {
      const fixture = await provision(apiRequest, { apiUrl, database, adminPassword, userPassword: fixturePassword });
      const fixturePath = join(temp, 'fixtures.json');
      writeFileSync(fixturePath, JSON.stringify(fixture), { mode: 0o600 });
      process.env.ACF_C2_FIXTURE_PATH = fixturePath;
    } finally {
      await apiRequest.dispose();
    }
    return cleanup;
  } catch (error) {
    await cleanup();
    throw error;
  }
}
