import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { networkInterfaces, tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, request, type APIRequestContext } from '@playwright/test';
import { apiPath, responseData, startIsolatedEmployeeStack } from './playwright.employee-stack';

type Stack = Pick<Awaited<ReturnType<typeof startIsolatedEmployeeStack>>, 'apiUrl' | 'database' | 'adminPassword' | 'userPassword'>;
type AuthHeaders = { Authorization: string };
export const localFileCapability = 'local.file.read';
export const fixtureModelReply = '本地许可验收模型回复。';

export interface FixtureUser { id: number; username: string }

export interface LocalFileFixture extends Stack {
  employee: { id: string; name: string };
  owner: FixtureUser;
  foreignUser: FixtureUser;
  desktopUser: FixtureUser;
  modelEventsPath: string;
}

export interface FixtureModelEvent {
  stream: boolean;
  fileMarker: string | null;
  questionMarker: string | null;
  tools: number;
  filePartKeys: string[];
}

export async function localFileFixtureLogin(api: APIRequestContext, stack: Pick<Stack, 'apiUrl'>, username: string, password: string) {
  const response = await api.post(apiPath(stack, '/auth/login'), { data: { username, password } });
  expect([200, 201]).toContain(response.status());
  const { accessToken } = await responseData<{ accessToken: string }>(response, response.status());
  expect(accessToken).toBeTruthy();
  return { Authorization: `Bearer ${accessToken}` };
}

async function provision(api: APIRequestContext, stack: Stack, modelEventsPath: string): Promise<LocalFileFixture> {
  const admin = await localFileFixtureLogin(api, stack, 'admin', stack.adminPassword);

  async function create<T>(path: string, headers: AuthHeaders, data: object) {
    return responseData<T>(await api.post(apiPath(stack, path), { headers, data }), 201);
  }

  function newUser(username: string) {
    return create<FixtureUser>('/users', admin, {
      username, password: stack.userPassword, email: `${username}@autoflow.local`, role: 'user',
    });
  }

  const owner = await newUser('c3-owner');
  const foreignUser = await newUser('c3-other');
  const desktopUser = await newUser('c3-desktop');
  await create('/capabilities', admin, {
    key: localFileCapability, kind: 'skill', label: '本地文件访问验收', visibility: 'global',
    scope: { mode: 'supervised', guidance: 'L2' }, manifest: { name: localFileCapability }, enabled: true,
  });
  const name = 'C3 文件许可验收员工';
  const employee = await create<{ id: string }>('/employees', admin, { name, title: '本地授权' });
  const version = await create<{ id: string }>(`/employees/${employee.id}/versions`, admin, {
    personaPrompt: '你负责核对本地文件访问许可。', capabilitySet: [localFileCapability], changelog: 'C3 fixture',
  });
  await create(`/employees/${employee.id}/versions/${version.id}/publish`, admin, { changelog: 'C3 fixture' });
  for (const user of [owner, desktopUser]) {
    await create(`/employees/${employee.id}/grants`, admin, {
      principalKind: 'user', userId: user.id, capabilitySubset: [localFileCapability],
    });
  }
  return { ...stack, employee: { id: employee.id, name }, owner, foreignUser, desktopUser, modelEventsPath };
}

async function startFixtureModel(eventsPath: string) {
  // The production transport permits RFC1918 addresses with its existing private-network option.
  const host = Object.values(networkInterfaces()).flat().find((network) => network?.family === 'IPv4'
    && !network.internal && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(network.address))?.address;
  if (!host) throw new Error('The C3 fixture model needs a local private IPv4 interface.');
  const name = 'c3-acceptance-model';
  const server = createServer((req, res) => {
    if (req.method !== 'POST' || req.url !== '/v1/chat/completions' || req.socket.remoteAddress !== host) {
      req.resume();
      res.writeHead(404).end();
      return;
    }
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.once('end', () => {
      let body: { stream?: boolean; messages?: { content?: unknown }[]; tools?: unknown[] };
      try {
        body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch {
        res.writeHead(400).end();
        return;
      }
      const usage = { prompt_tokens: 12, completion_tokens: 6 };
      const prompt = (body.messages ?? []).map((item) => typeof item.content === 'string' ? item.content : '').join('\n');
      const fileEvidence = /C3_FIXTURE_CONTENT_([A-Z0-9]+)/.exec(prompt)?.[1];
      const questionEvidence = /C3_FIXTURE_QUESTION_([A-Z0-9]+)/.exec(prompt)?.[1];
      let filePartKeys: string[] = [];
      if (fileEvidence && questionEvidence) {
        try {
          filePartKeys = Object.keys(JSON.parse(body.messages?.at(-1)?.content as string)).sort();
        } catch {
          // Preserve the absence of the expected structured file prompt for the assertion.
        }
      }
      const event: FixtureModelEvent = {
        stream: Boolean(body.stream), fileMarker: fileEvidence ?? null, questionMarker: questionEvidence ?? null,
        tools: body.tools?.length ?? 0, filePartKeys,
      };
      appendFileSync(eventsPath, `${JSON.stringify(event)}\n`);
      const content = fileEvidence && questionEvidence
        ? `模型看到了片段 ${fileEvidence}，并回答问题标记 ${questionEvidence}。`
        : fixtureModelReply;
      if (!body.stream) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }], usage, model: name }));
        return;
      }
      const chunk = { choices: [{ delta: { content }, finish_reason: 'stop' }], usage, model: name };
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
      res.end(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`);
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, host, resolve);
  });
  const { port } = server.address() as { port: number };
  return {
    host: `http://${host}:${port}`, name,
    close: () => new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
      server.closeAllConnections();
    }),
  };
}

export default async function setup() {
  const modelTemp = mkdtempSync(join(tmpdir(), 'acf-c3-model-'));
  const modelEventsPath = join(modelTemp, 'requests.jsonl');
  writeFileSync(modelEventsPath, '', { mode: 0o600 });
  let model: Awaited<ReturnType<typeof startFixtureModel>> | undefined;
  let stack: Awaited<ReturnType<typeof startIsolatedEmployeeStack>> | undefined;
  const cleanup = async () => {
    try {
      await stack?.cleanup();
    } finally {
      try {
        await model?.close();
      } finally {
        rmSync(modelTemp, { recursive: true, force: true });
      }
    }
  };
  try {
    model = await startFixtureModel(modelEventsPath);
    stack = await startIsolatedEmployeeStack({
      suite: 'c3',
      apiPort: process.env.ACF_C3_API_PORT || '3134',
      webPort: process.env.ACF_C3_WEB_PORT || '5195',
      dev: process.env.ACF_C3_DEV === '1',
      model,
    });
    const api = await request.newContext();
    try {
      const { apiUrl, database, adminPassword, userPassword } = stack;
      const fixture = await provision(api, { apiUrl, database, adminPassword, userPassword }, modelEventsPath);
      const fixturePath = join(stack.temp, 'fixtures.json');
      writeFileSync(fixturePath, JSON.stringify(fixture), { mode: 0o600 });
      process.env.ACF_C3_FIXTURE_PATH = fixturePath;
    } finally {
      await api.dispose();
    }
    return cleanup;
  } catch (error) {
    await cleanup();
    throw error;
  }
}
