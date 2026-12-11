import { randomBytes, randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, request, type APIRequestContext } from '@playwright/test';
import { apiPath, clientDatabaseRows, responseData, startIsolatedEmployeeStack } from './playwright.employee-stack';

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
  const stack = await startIsolatedEmployeeStack({
    suite: 'c2',
    apiPort: process.env.ACF_C2_API_PORT || '3132',
    webPort: process.env.ACF_C2_WEB_PORT || '5193',
    dev: process.env.ACF_C2_DEV === '1',
  });
  try {
    const apiRequest = await request.newContext();
    try {
      const { apiUrl, database, adminPassword, userPassword } = stack;
      const fixture = await provision(apiRequest, { apiUrl, database, adminPassword, userPassword });
      const fixturePath = join(stack.temp, 'fixtures.json');
      writeFileSync(fixturePath, JSON.stringify(fixture), { mode: 0o600 });
      process.env.ACF_C2_FIXTURE_PATH = fixturePath;
    } finally {
      await apiRequest.dispose();
    }
    return stack.cleanup;
  } catch (error) {
    await stack.cleanup();
    throw error;
  }
}
