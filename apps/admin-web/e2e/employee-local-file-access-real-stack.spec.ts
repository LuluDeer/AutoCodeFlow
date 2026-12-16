/**
 * R364 C3. Real Nest/PG/Redis, production web assets, fake model transport and Electron.
 * CI-SKIP: requires local PostgreSQL with CREATEDB, Docker, a private IPv4, Chromium and Electron dist.
 * review_by: 2027-01-31 — 复查口径：迁移到现有 PG/Redis/Chromium job 后摘除 CI-SKIP；未复查前不得到期静默保留。
 * Build admin-api and executor-desktop, then run playwright.employee-local-file-access.config.ts.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron, expect, test, type APIRequestContext, type APIResponse, type ElectronApplication, type Page } from '@playwright/test';
import { apiPath, clientDatabaseRows, closeEmployeeStackElectron, responseData } from '../scripts/playwright.employee-stack';
import { fixtureModelReply, localFileCapability, localFileFixtureLogin, type FixtureModelEvent, type FixtureUser, type LocalFileFixture } from '../scripts/playwright.employee-local-file-access.setup';

const desktopDir = fileURLToPath(new URL('../../executor-desktop/', import.meta.url));
const desktopRequire = createRequire(join(desktopDir, 'package.json'));
const resource = '/employee-desk/local-file-access';
const fileQuestion = '请读取这个测试片段，C3_FIXTURE_QUESTION_CHECKONE。';
const fileText = '这是合成样本，C3_FIXTURE_CONTENT_TESTFILE。';
const expectedAnswer = '模型看到了片段 TESTFILE，并回答问题标记 CHECKONE。';

type Login = { Authorization: string };
type NodeFixture = { id: string; token: string; fingerprint: string };
type Started = { sessionId: string; threadId: string; kind: string };
type Ticket = { requestId: string; expiresAt: string };
type TicketRow = {
  id: string; state: string; employee_id: string; user_id: number; thread_id: string;
  session_id: string; web_sid: string; console_sid: string | null; node_id: string | null;
  node_token_hash: string | null;
};
type AuditRow = {
  employee_id: string; principal_id: string; capability_id: string; node_id: string;
  thread_id: string; args_hash: string; decision: string; reason_code: string;
};
type Observation = { name: 'pick' | 'confirm'; parent: string; title?: string; detail?: string; message?: string; properties?: string[]; buttons?: string[]; defaultId?: number; cancelId?: number };
type DialogParent = { webContents: { getURL(): string } };

let fixture: LocalFileFixture;

test.beforeAll(async () => {
  const path = process.env.ACF_C3_FIXTURE_PATH;
  if (!path) throw new Error('Run using playwright.employee-local-file-access.config.ts.');
  fixture = JSON.parse(await readFile(path, 'utf8')) as LocalFileFixture;
});

function db<T>(sql: string, params?: unknown[]) {
  return clientDatabaseRows<T>(fixture.database, sql, params);
}

async function modelFileEvents(): Promise<FixtureModelEvent[]> {
  const lines = (await readFile(fixture.modelEventsPath, 'utf8')).trim();
  return lines ? lines.split('\n').map((line) => JSON.parse(line) as FixtureModelEvent).filter((event) => event.fileMarker !== null) : [];
}

function answerModelEvent(): FixtureModelEvent {
  return { stream: false, fileMarker: 'TESTFILE', questionMarker: 'CHECKONE', tools: 0, filePartKeys: ['fileText', 'question'] };
}

function sha256(value: string) {
  return createHash('sha256').update(value).digest('hex');
}

function sid(login: Login) {
  const payload = login.Authorization.split('.')[1];
  const data: { sid: string } = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  return data.sid;
}

function login(api: APIRequestContext, user: FixtureUser) {
  return localFileFixtureLogin(api, fixture, user.username, fixture.userPassword);
}

async function newDevice(api: APIRequestContext, consoleLogin: Login, fingerprint = `c3-test-${randomUUID()}`): Promise<NodeFixture> {
  const token = randomBytes(32).toString('hex');
  const response = await api.post(apiPath(fixture, '/nodes/register'), {
    headers: consoleLogin,
    data: { deviceFingerprint: fingerprint, machineToken: token, clientVersion: 'c3-acceptance' },
  });
  const body = await responseData<{ id: string }>(response, 201);
  return { id: body.id, token, fingerprint };
}

async function startEmployeeChat(api: APIRequestContext, web: Login, user: FixtureUser) {
  const response = await api.post(apiPath(fixture, `/employee-desk/${fixture.employee.id}/sessions`), {
    headers: web, data: { prompt: '请用一句话确认员工会话。' },
  });
  const chat = await responseData<Started>(response, 201);
  expect(chat.kind).toBe('employee_chat');
  await expectCompletedChat(chat.sessionId, user);
  return chat;
}

async function expectCompletedChat(sessionId: string, user: FixtureUser) {
  await expect.poll(async () => db<{ status: string }>(`
    SELECT status FROM agent_sessions WHERE id=$1 AND "createdBy"=$2 AND kind='employee_chat'
  `, [sessionId, `user:${user.id}`])).toEqual([{ status: 'succeeded' }]);
  const assistantSteps = await db(`SELECT content FROM agent_steps WHERE "sessionId"=$1 AND role='assistant'`, [sessionId]);
  expect(assistantSteps).toContainEqual({ content: fixtureModelReply });
}

async function requestTicket(api: APIRequestContext, sessionId: string, web: Login, status = 201) {
  const response = await api.post(apiPath(fixture, `${resource}/sessions/${sessionId}`), { headers: web });
  if (status !== 201) {
    await expectStatus(response, status);
    return '';
  }
  const ticket = await responseData<Ticket>(response, 201);
  expect(ticket.requestId).toMatch(/^[a-f0-9-]{36}$/);
  expect(Date.parse(ticket.expiresAt)).toBeGreaterThan(Date.now());
  expect(Object.keys(ticket).sort()).toEqual(['expiresAt', 'requestId']);
  return ticket.requestId;
}

function advance(api: APIRequestContext, ticket: string, action: string, auth: Login, node: NodeFixture, body: object = {}) {
  return api.post(apiPath(fixture, `${resource}/${ticket}/${action}`), {
    headers: { ...auth, 'x-acf-node-token': node.token }, data: { nodeId: node.id, ...body },
  });
}

async function expectStatus(response: APIResponse, status: number) {
  expect(response.status(), `${new URL(response.url()).pathname} status`).toBe(status);
}

async function bind(api: APIRequestContext, id: string, auth: Login, node: NodeFixture, sessionId: string) {
  const bound = await responseData(await advance(api, id, 'bind', auth, node), 200);
  expect(bound).toEqual({ employeeName: fixture.employee.name, sessionId });
}

async function decide(api: APIRequestContext, id: string, auth: Login, node: NodeFixture, decision: 'approve' | 'deny') {
  return advance(api, id, 'decision', auth, node, { decision });
}

function ticketState(id: string) {
  return db<TicketRow>(`SELECT id,state,employee_id,user_id,thread_id,session_id,web_sid,console_sid,node_id,node_token_hash
    FROM employee_local_file_access WHERE id=$1`, [id]);
}

function auditFor(ticketId: string) {
  return db<AuditRow>(`SELECT employee_id,principal_id,capability_id,node_id,thread_id,args_hash,decision,reason_code
    FROM audit_action WHERE args_hash=$1 AND capability_id=$2`, [sha256(ticketId), localFileCapability]);
}

function auditProjection(user: FixtureUser, threadId: string, nodeId: string, ticketId: string, approved: boolean): AuditRow {
  return {
    employee_id: fixture.employee.id, principal_id: `user:${user.id}`, capability_id: localFileCapability,
    node_id: nodeId, thread_id: threadId, args_hash: sha256(ticketId),
    decision: approved ? 'allow' : 'deny', reason_code: approved ? 'LOCAL_FILE_APPROVED' : 'LOCAL_FILE_DENIED',
  };
}

async function expectPrivateDataAbsent(sessionId: string, ticketId: string, privateValues: string[]) {
  const data = await db<{ stored: string }>(`
    SELECT to_jsonb(p)::text AS stored FROM employee_local_file_access p WHERE p.id=$1
    UNION ALL SELECT to_jsonb(a)::text FROM audit_action a WHERE a.args_hash=$2
    UNION ALL SELECT to_jsonb(s)::text FROM agent_sessions s WHERE s.id=$3
    UNION ALL SELECT to_jsonb(st)::text FROM agent_steps st WHERE st."sessionId"=$3
  `, [ticketId, sha256(ticketId), sessionId]);
  expect(data.length).toBeGreaterThan(2);
  const flattened = data.map(({ stored }) => stored).join('\n');
  for (const value of privateValues) expect(flattened.includes(value), 'synthetic private value persisted in session, ticket or audit').toBe(false);
}

async function getDualLogin(api: APIRequestContext, user: FixtureUser) {
  const [web, consoleLogin] = await Promise.all([login(api, user), login(api, user)]);
  expect(sid(web)).not.toBe(sid(consoleLogin));
  return { web, consoleLogin };
}

test('真栈同账号与在线节点门控，批准并发只记一次，问答只消耗一次且不持久化正文', async ({ request }) => {
  const { owner, foreignUser } = fixture;
  const { web, consoleLogin } = await getDualLogin(request, owner);
  const foreign = await login(request, foreignUser);
  const node = await newDevice(request, consoleLogin);
  const chat = await startEmployeeChat(request, web, owner);
  // A succeeded chat's retained thread may already have been closed by the sweep.
  const [thread] = await db<{ status: string }>(`UPDATE agent_thread SET status='closed', closed_at=now() WHERE id=$1 RETURNING status`, [chat.threadId]);
  expect(thread).toEqual({ status: 'closed' });

  await requestTicket(request, chat.sessionId, foreign, 403);
  const id = await requestTicket(request, chat.sessionId, web);
  await expectStatus(await advance(request, id, 'bind', foreign, node), 403);
  await expectStatus(await advance(request, id, 'bind', consoleLogin, { ...node, token: randomBytes(32).toString('hex') }), 403);
  expect(await ticketState(id)).toEqual([expect.objectContaining({ state: 'created', node_id: null, console_sid: null })]);
  expect(await auditFor(id)).toEqual([]);
  await bind(request, id, consoleLogin, node, chat.sessionId);
  await expectStatus(await advance(request, id, 'answer', consoleLogin, node, { question: fileQuestion, text: fileText }), 409);
  const decisions = await Promise.all([
    decide(request, id, consoleLogin, node, 'approve'),
    decide(request, id, consoleLogin, node, 'approve'),
  ]);
  expect(decisions.map((response) => response.status()).sort()).toEqual([200, 409]);
  const approved = decisions.find((response) => response.status() === 200)!;
  expect(await responseData(approved, 200)).toEqual({ state: 'approved' });
  expect(await auditFor(id)).toEqual([auditProjection(owner, chat.threadId, node.id, id, true)]);

  const beforeAnswer = await modelFileEvents();
  const answers = await Promise.all([
    advance(request, id, 'answer', consoleLogin, node, { question: fileQuestion, text: fileText }),
    advance(request, id, 'answer', consoleLogin, node, { question: fileQuestion, text: fileText }),
  ]);
  expect(answers.map((response) => response.status()).sort()).toEqual([200, 409]);
  const answer = answers.find((response) => response.status() === 200)!;
  expect(await responseData(answer, 200)).toEqual({ answer: expectedAnswer });
  await expectStatus(await advance(request, id, 'answer', consoleLogin, node, { question: fileQuestion, text: fileText }), 409);
  expect(await modelFileEvents()).toEqual([...beforeAnswer, answerModelEvent()]);
  expect(await ticketState(id)).toEqual([{
    id, state: 'consumed', employee_id: fixture.employee.id, user_id: owner.id,
    thread_id: chat.threadId, session_id: chat.sessionId, web_sid: sid(web), console_sid: sid(consoleLogin), node_id: node.id,
    node_token_hash: sha256(node.token),
  }]);
  expect(await auditFor(id)).toEqual([auditProjection(owner, chat.threadId, node.id, id, true)]);
  await expectPrivateDataAbsent(chat.sessionId, id, [fileQuestion, fileText, expectedAnswer, node.token, web.Authorization, consoleLogin.Authorization]);

  const deniedId = await requestTicket(request, chat.sessionId, web);
  await bind(request, deniedId, consoleLogin, node, chat.sessionId);
  expect(await responseData(await decide(request, deniedId, consoleLogin, node, 'deny'), 200)).toEqual({ state: 'denied' });
  await expectStatus(await advance(request, deniedId, 'answer', consoleLogin, node, { question: fileQuestion, text: fileText }), 409);
  expect(await modelFileEvents()).toEqual([...beforeAnswer, answerModelEvent()]);
  expect(await auditFor(deniedId)).toEqual([auditProjection(owner, chat.threadId, node.id, deniedId, false)]);
  expect(await ticketState(deniedId)).toEqual([expect.objectContaining({ state: 'denied' })]);
});

test('离线、票据过期、单会话撤销和全部退出都阻止批准且留零决策审计', async ({ request }) => {
  const { owner } = fixture;
  let { web, consoleLogin } = await getDualLogin(request, owner);
  const node = await newDevice(request, consoleLogin);
  const chat = await startEmployeeChat(request, web, owner);
  async function newBoundTicket() {
    const id = await requestTicket(request, chat.sessionId, web);
    await bind(request, id, consoleLogin, node, chat.sessionId);
    return id;
  }
  async function assertNoDecision(id: string) {
    expect(await auditFor(id)).toEqual([]);
    expect(await ticketState(id)).toEqual([expect.objectContaining({ state: 'bound' })]);
  }

  const offline = await newBoundTicket();
  await expectStatus(await request.post(apiPath(fixture, `/nodes/${node.id}/offline`), { headers: consoleLogin }), 200);
  await expectStatus(await decide(request, offline, consoleLogin, node, 'approve'), 403);
  await assertNoDecision(offline);
  await expectStatus(await request.post(apiPath(fixture, `/nodes/${node.id}/heartbeat`), { headers: consoleLogin }), 200);

  const expired = await newBoundTicket();
  await db(`UPDATE employee_local_file_access SET expires_at=now()-interval '1 minute' WHERE id=$1`, [expired]);
  await expectStatus(await decide(request, expired, consoleLogin, node, 'approve'), 409);
  await assertNoDecision(expired);

  const revoked = await newBoundTicket();
  const sessions = await responseData<{ id: number; jti: string }[]>(await request.get(apiPath(fixture, '/auth/sessions'), { headers: consoleLogin }), 200);
  const revokedSession = sessions.find((item) => item.jti === sid(web))!;
  expect(revokedSession).toBeDefined();
  await expectStatus(await request.delete(apiPath(fixture, `/auth/sessions/${revokedSession.id}`), { headers: consoleLogin }), 200);
  await expectStatus(await decide(request, revoked, consoleLogin, node, 'approve'), 403);
  await assertNoDecision(revoked);

  ({ web, consoleLogin } = await getDualLogin(request, owner));
  const loggedOut = await newBoundTicket();
  expect([200, 201]).toContain((await request.post(apiPath(fixture, '/auth/logout'), { headers: web })).status());
  await expectStatus(await decide(request, loggedOut, consoleLogin, node, 'approve'), 401);
  await assertNoDecision(loggedOut);
});

test('批准以后撤销员工授权会阻断问答，模型不收到文件', async ({ request }) => {
  const { owner } = fixture;
  const { web, consoleLogin } = await getDualLogin(request, owner);
  const node = await newDevice(request, consoleLogin);
  const chat = await startEmployeeChat(request, web, owner);
  const id = await requestTicket(request, chat.sessionId, web);
  await bind(request, id, consoleLogin, node, chat.sessionId);
  expect(await responseData(await decide(request, id, consoleLogin, node, 'approve'), 200)).toEqual({ state: 'approved' });
  const [grant] = await db<{ id: string }>(`SELECT grant_id AS id FROM employee_local_file_access WHERE id=$1`, [id]);
  const admin = await localFileFixtureLogin(request, fixture, 'admin', fixture.adminPassword);
  const beforeAnswer = await modelFileEvents();
  try {
    await expectStatus(await request.post(apiPath(fixture, `/employees/${fixture.employee.id}/grants/${grant.id}/revoke`), { headers: admin }), 201);
    await expectStatus(await advance(request, id, 'answer', consoleLogin, node, { question: fileQuestion, text: fileText }), 403);
    expect(await modelFileEvents()).toEqual(beforeAnswer);
    expect(await ticketState(id)).toEqual([expect.objectContaining({ state: 'approved' })]);
    expect(await auditFor(id)).toEqual([auditProjection(owner, chat.threadId, node.id, id, true)]);
  } finally {
    // Only the isolated fixture's own grant is restored for independent invocations of the other cases.
    await db(`UPDATE employee_grant SET status='active', revoked_at=NULL WHERE id=$1`, [grant.id]);
  }
});

test('批准以后同一设备轮换凭据，旧票不能发送，新票可用新凭据', async ({ request }) => {
  const { owner } = fixture;
  const { web, consoleLogin } = await getDualLogin(request, owner);
  const node = await newDevice(request, consoleLogin);
  const chat = await startEmployeeChat(request, web, owner);
  const approved = await requestTicket(request, chat.sessionId, web);
  await bind(request, approved, consoleLogin, node, chat.sessionId);
  expect(await responseData(await decide(request, approved, consoleLogin, node, 'approve'), 200)).toEqual({ state: 'approved' });

  const rotated = await newDevice(request, consoleLogin, node.fingerprint);
  expect(rotated.id).toBe(node.id);
  expect(rotated.token).not.toBe(node.token);
  expect(await db(`SELECT machine_token_hash FROM node WHERE id=$1`, [node.id])).toEqual([{ machine_token_hash: sha256(rotated.token) }]);
  const before = await modelFileEvents();
  for (const credentials of [node, rotated]) {
    await expectStatus(await advance(request, approved, 'answer', consoleLogin, credentials, { question: fileQuestion, text: fileText }), 403);
  }
  expect(await modelFileEvents()).toEqual(before);
  expect(await ticketState(approved)).toEqual([expect.objectContaining({ state: 'approved', node_token_hash: sha256(node.token) })]);
  expect(await auditFor(approved)).toEqual([auditProjection(owner, chat.threadId, node.id, approved, true)]);

  const fresh = await requestTicket(request, chat.sessionId, web);
  await bind(request, fresh, consoleLogin, rotated, chat.sessionId);
  expect(await responseData(await decide(request, fresh, consoleLogin, rotated, 'approve'), 200)).toEqual({ state: 'approved' });
  expect(await responseData(await advance(request, fresh, 'answer', consoleLogin, rotated, { question: fileQuestion, text: fileText }), 200)).toEqual({ answer: expectedAnswer });
  expect(await modelFileEvents()).toEqual([...before, answerModelEvent()]);
  expect(await ticketState(fresh)).toEqual([expect.objectContaining({ state: 'consumed', node_token_hash: sha256(rotated.token) })]);
});

async function installDialogFixture(app: ElectronApplication, filePath: string, response: number) {
  // The real Electron app, BrowserWindows, preload and guarded IPC run unchanged. Only OS dialog responses are supplied.
  await app.evaluate(({ dialog }, choice) => {
    let state = Reflect.get(dialog, '__c3DialogFixture') as { observations: Observation[]; choice: typeof choice } | undefined;
    if (state) { state.choice = choice; return; }
    state = { observations: [], choice };
    Reflect.set(dialog, '__c3DialogFixture', state);
    const fixtureState = state;
    dialog.showOpenDialog = (async (parent: DialogParent, options: { properties?: string[]; title?: string }) => {
      fixtureState.observations.push({ name: 'pick', parent: parent.webContents.getURL(), properties: options.properties, title: options.title });
      return { canceled: false, filePaths: [fixtureState.choice.filePath] };
    }) as typeof dialog.showOpenDialog;
    dialog.showMessageBox = (async (parent: DialogParent, options: Omit<Observation, 'name' | 'parent' | 'properties'>) => {
      fixtureState.observations.push({ name: 'confirm', parent: parent.webContents.getURL(), title: options.title,
        message: options.message, detail: options.detail, buttons: options.buttons, defaultId: options.defaultId, cancelId: options.cancelId });
      if (fixtureState.choice.response === 0) {
        // The selection existed during metadata capture but cannot be opened after the denial.
        await process.getBuiltinModule('node:fs/promises').rm(fixtureState.choice.filePath);
      }
      return { response: fixtureState.choice.response, checkboxChecked: false };
    }) as typeof dialog.showMessageBox;
  }, { filePath, response });
}

function dialogObservations(app: ElectronApplication): Promise<Observation[]> {
  return app.evaluate(({ dialog }) => Reflect.get(dialog, '__c3DialogFixture').observations);
}

async function loginWebUi(page: Page, user: FixtureUser) {
  await page.waitForURL(/\/login(?:\?|$)/);
  await page.locator('input[autocomplete="username"]').fill(user.username);
  await page.locator('input[autocomplete="current-password"]').fill(fixture.userPassword);
  await page.locator('form button[type="submit"]').click();
  await expect(page.getByTestId('workbench-shell')).toBeVisible();
}

async function enterWorkbench(app: ElectronApplication) {
  const main = await app.firstWindow();
  await main.getByRole('tab', { name: '中台操作' }).click();
  await main.getByPlaceholder('输入中台用户名').fill(fixture.desktopUser.username);
  await main.getByPlaceholder('输入密码').fill(fixture.userPassword);
  await main.getByRole('button', { name: '登录', exact: true }).click();
  await expect(main.getByTestId('personal-node-card').getByText('在线').first()).toBeVisible();
  await main.locator('#status-tab').click();
  const entry = main.getByRole('region', { name: /^(执行器状态|Executor Status)$/ })
    .getByRole('button', { name: /^(打开中台网页版|Open platform web app)$/ });
  const [workbench] = await Promise.all([app.waitForEvent('window'), entry.click()]);
  await loginWebUi(workbench, fixture.desktopUser);
  return workbench;
}

async function submitLocalFileQuestion(workbench: Page, sessionId: string) {
  const question = workbench.getByTestId('workbench-employee-file-access-question');
  if (!await question.isVisible()) await workbench.getByTestId('workbench-employee-file-access-toggle').click();
  await question.fill(fileQuestion);
  const created = workbench.waitForResponse((response) => response.request().method() === 'POST'
    && new URL(response.url()).pathname === `/api${resource}/sessions/${sessionId}`);
  await workbench.getByTestId('workbench-request-employee-file-access').click();
  return responseData<Ticket>(await created, 201);
}

test('真 Electron 双登录通过本地文件问答；拒绝不读所选文件，允许后答案可见且不留原文', async ({ baseURL, page }) => {
  test.setTimeout(90_000);
  const user = fixture.desktopUser;
  const temp = await mkdtemp(join(tmpdir(), 'acf-c3-electron-'));
  const userData = join(temp, 'profile');
  const deniedPath = join(temp, 'removed-during-confirmation.txt');
  const realPath = join(temp, 'permission-fixture.txt');
  try {
    await writeFile(realPath, fileText, 'utf8');
    await writeFile(deniedPath, '这份测试内容不应解析。', 'utf8');
    await mkdir(userData);
    await writeFile(join(userData, 'config.json'), JSON.stringify({ configured: false, adminApiUrl: baseURL }));
    const app = await electron.launch({
      executablePath: desktopRequire('electron') as string,
      args: ['--lang=zh-CN', join(desktopDir, 'dist/main/index.js')],
      env: { ...process.env, ELECTRON_USER_DATA_DIR: userData },
    });
    try {
      const workbench = await enterWorkbench(app);
      const pageErrors: string[] = [];
      workbench.on('pageerror', (error) => pageErrors.push(error.message));
      const desk = workbench.getByTestId('workbench-rail-employee').filter({ hasText: fixture.employee.name });
      await desk.click();
      await expect(workbench.getByTestId('workbench-employee-chip')).toContainText(fixture.employee.name);
      await workbench.getByTestId('workbench-composer-input').fill('请确认桌面会话已经建立。');
      const created = workbench.waitForResponse((response) => response.request().method() === 'POST'
        && new URL(response.url()).pathname === `/api/employee-desk/${fixture.employee.id}/sessions`);
      await workbench.getByTestId('workbench-send').click();
      const chat = await responseData<Started>(await created, 201);
      await expectCompletedChat(chat.sessionId, user);
      await expect(workbench.getByTestId('workbench-center-timeline')).toContainText(fixtureModelReply);

      const [node] = await db<{ id: string; status: string; capability_profile: string; machine_token_hash: string }>(`
        SELECT id,status,capability_profile,machine_token_hash FROM node WHERE owner_user_id=$1`, [user.id]);
      expect(node).toEqual(expect.objectContaining({ status: 'online', capability_profile: 'personal', machine_token_hash: expect.stringMatching(/^[a-f0-9]{64}$/) }));
      const result = workbench.getByTestId('workbench-employee-file-access-result');

      const beforeQuestions = await modelFileEvents();
      await installDialogFixture(app, deniedPath, 0);
      const denied = await submitLocalFileQuestion(workbench, chat.sessionId);
      await expect(result).toHaveAttribute('data-status', 'denied');
      expect(await ticketState(denied.requestId)).toEqual([expect.objectContaining({ state: 'denied', node_id: node.id })]);
      expect(await auditFor(denied.requestId)).toEqual([auditProjection(user, chat.threadId, node.id, denied.requestId, false)]);
      expect(await modelFileEvents()).toEqual(beforeQuestions);
      await workbench.screenshot({ path: test.info().outputPath('employee-local-file-denied.png') });

      await installDialogFixture(app, realPath, 1);
      const allowed = await submitLocalFileQuestion(workbench, chat.sessionId);
      await expect(result).toHaveAttribute('data-status', 'answered');
      const answer = workbench.getByTestId('workbench-employee-file-access-answer');
      await expect(answer).toContainText(expectedAnswer);
      expect(await modelFileEvents()).toEqual([...beforeQuestions, answerModelEvent()]);
      expect(await auditFor(allowed.requestId)).toEqual([auditProjection(user, chat.threadId, node.id, allowed.requestId, true)]);
      const [ticket] = await ticketState(allowed.requestId);
      expect(ticket).toEqual(expect.objectContaining({
        state: 'consumed', node_id: node.id, user_id: user.id, session_id: chat.sessionId,
        node_token_hash: node.machine_token_hash,
      }));
      expect(ticket.web_sid).not.toBe(ticket.console_sid);
      expect(await db(`SELECT count(*)::int AS active FROM refresh_tokens WHERE "userId"=$1 AND revoked=false AND jti IN ($2,$3)`,
        [user.id, ticket.web_sid, ticket.console_sid])).toEqual([{ active: 2 }]);

      const dialogs = await dialogObservations(app);
      expect(dialogs.map((dialog) => dialog.name)).toEqual(['pick', 'confirm', 'pick', 'confirm']);
      for (const dialog of dialogs) expect(dialog.parent).toBe(workbench.url());
      for (const picker of dialogs.filter(({ name }) => name === 'pick')) expect(picker.properties).toEqual(['openFile', 'noResolveAliases']);
      for (const confirm of dialogs.filter(({ name }) => name === 'confirm')) {
        expect(confirm).toEqual(expect.objectContaining({
          title: '允许本地文件访问？', defaultId: 0, cancelId: 0,
          message: expect.stringContaining(fixture.employee.name),
        }));
        expect(confirm.buttons).toEqual(['拒绝', '允许并提问']);
        expect(confirm.detail).toContain('模型');
      }
      expect(JSON.stringify(dialogs)).toContain('permission-fixture.txt');
      expect(JSON.stringify(dialogs)).not.toContain(realPath);
      expect(await workbench.getByTestId('workbench-shell').innerHTML()).not.toContain(realPath);
      expect(pageErrors).toEqual([]);
      await expectPrivateDataAbsent(chat.sessionId, allowed.requestId, [realPath, fileQuestion, fileText, expectedAnswer]);
      await workbench.screenshot({ path: test.info().outputPath('employee-local-file-answer.png') });

      const toggle = workbench.getByTestId('workbench-employee-file-access-toggle');
      const question = workbench.getByTestId('workbench-employee-file-access-question');
      await expect(toggle).toHaveAttribute('aria-disabled', 'false');
      await toggle.click();
      await expect(question).toBeHidden();
      await expect(answer).toHaveCount(0);
      await toggle.click();
      await expect(question).toBeVisible();
      await expect(question).toHaveValue('');
      await expect(answer).toHaveCount(0);
      await expect(result).toHaveCount(0);
      await workbench.screenshot({ path: test.info().outputPath('employee-local-file-panel-cleared.png') });

      await page.goto('/login');
      await loginWebUi(page, user);
      await page.goto(`/workbench?session=${chat.sessionId}`);
      await expect(page.getByTestId('workbench-center-timeline')).toContainText(fixtureModelReply);
      await expect(page.getByTestId('workbench-employee-file-access-toggle')).toHaveCount(0);
      await expect(page.getByTestId('workbench-employee-file-access-answer')).toHaveCount(0);
    } finally {
      if (await closeEmployeeStackElectron(app)) {
        test.info().annotations.push({ type: 'electron-teardown', description: 'Graceful close did not finish. Stopped this test Electron process.' });
      }
    }
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});
