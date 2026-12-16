/**
 * 用户批量导入 v1 · 真栈浏览器 L4 旅程（切片 D）。
 * Level 4：真 Chromium + 真 admin-api dist + 真 PG/Redis；不启动 LLM/执行器。
 *
 * CI-SKIP：需本机真 PG/Redis + 真 Chromium。手工执行：
 * review_by: 2027-01-31 — 复查口径：迁移到现有 PG/Redis/Chromium job 后摘除 CI-SKIP；未复查前不得到期静默保留。
 *   cd apps/admin-api && npm run build          # dist 需含 POST /api/users/import
 *   export ACF_ADMIN_USERNAME='acf-userimport-admin-...'
 *   export ACF_ADMIN_PASSWORD='<一次性临时 ADMIN 口令>'
 *   node artifacts/verification/user-import-v1/browser/temp-admin.mjs create
 *   cd apps/admin-web && npx playwright test \
 *     -c scripts/playwright.user-import.config.ts
 *   node artifacts/verification/user-import-v1/browser/temp-admin.mjs delete
 *
 * ## 旅程（契约 docs/plan/user-import-v1.md §2.4）
 *   D1 ADMIN 真 UI 登录 → 用户管理页 →「批量导入」弹窗。
 *   D2 `setInputFiles` 上传含 2 行 `username,email` 的 CSV → 预览显示 2 行 →
 *      点「导入 2 个用户」。
 *   D3 成功结果表显示 2 个初始口令；点击「下载初始口令 CSV」
 *      （`page.waitForEvent('download')`）校验文件名/表头/2 行；截图。
 *   D4 真 DB users 2 行 active；用结果表第一个口令真实 `POST /auth/login` 成功；
 *      真 `audit_logs` `user.import` 1 行且 detail 无口令；截图。
 *   D5 重复上传同 CSV → 409 `USER_IMPORT_CONFLICT` 提示，用户行数不变；截图。
 *   双视口 desktop/narrow；每视口截图 ≤3（合计 ≤6）+ evidence JSON。
 *
 * ## 反假绿（契约 §4）
 *   把 D2/D3 的「UI 提交」临时改成 API 直提交（见 `UI-SUBMIT-D2` 标记块），
 *   「结果表应显示 2 个初始口令」断言必须转红；`cp` 逐字还原、sha256 一致后
 *   复跑双视口必须全绿。产物见 browser/anti-false-green.json。
 *
 * ## 边界
 *   本程只证明 ADMIN 通过真 UI 完成「上传 CSV → 预览 → 导入 → 初始口令结果/
 *   下载 → 重复冲突」并产生真 PG users / audit_logs 副作用、初始口令可真实登录。
 *   不证明邮件/短信分发、>50 行/同批重复/事务回滚（由切片 A 单测 + C 真 PG
 *   覆盖）、企微/钉钉/LDAP、强制首次改密（契约 §5 非目标）。
 */
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  expect, test, type Page, type APIRequestContext,
} from '@playwright/test';

const API_BASE = process.env.ACF_API_BASE ?? 'http://127.0.0.1:3116';
// 本机 dev 库 admin 口令与 .env 历史不一致：口令由进程 env 注入，临时 ADMIN 由
// run 脚本（browser/temp-admin.mjs）在库外一次性创建/删除，不写进仓库。
const ADMIN_USER = process.env.ACF_ADMIN_USERNAME ?? 'admin';
const ADMIN_PASS = process.env.ACF_ADMIN_PASSWORD
  ?? process.env.E2E_INITIAL_ADMIN_PASSWORD
  ?? 'admin123';

const E2E_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(E2E_DIR, '..', '..', '..');
const API_DIR = join(REPO_ROOT, 'apps', 'admin-api');
const SHOT_DIR = join(
  REPO_ROOT, 'artifacts', 'verification', 'user-import-v1', 'browser',
);
const RUN_TAG = process.env.ACF_USERIMPORT_RUN_TAG ??
  `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

// ── 真 UI 文案（users.zh.ts 的 users.import.*）────────────────────────────────
const IMPORT_TRIGGER = '批量导入';
const IMPORT_SUBMIT_LABEL = (count: number) => `导入 ${count} 个用户`;
const CSV_HEADER = '用户名,邮箱,初始口令';
const ACTIVE_TAG = '正常';

// ── 真 PG 只读断言（连接参数取根 .env；host 固定 127.0.0.1）────────────────────
const requireFromApi = createRequire(join(API_DIR, 'package.json'));
interface PgClientLike {
  connect(): Promise<void>;
  query(sql: string, values?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>;
  end(): Promise<void>;
}
const { Client: PgClient } = requireFromApi('pg') as {
  Client: new (cfg: Record<string, unknown>) => PgClientLike;
};
function readEnvValue(file: string, key: string): string | undefined {
  try {
    const line = readFileSync(file, 'utf8')
      .split(/\r?\n/)
      .find((row) => row.startsWith(`${key}=`));
    return line ? line.slice(key.length + 1).trim() : undefined;
  } catch {
    return undefined;
  }
}
const ROOT_ENV = join(REPO_ROOT, '.env');
const DB_CONFIG = {
  host: process.env.ACF_DB_HOST ?? '127.0.0.1',
  port: Number(process.env.ACF_DB_PORT ?? 5432),
  user: process.env.DB_USERNAME ?? readEnvValue(ROOT_ENV, 'DB_USERNAME') ?? 'autoflow',
  password: process.env.DB_PASSWORD ?? readEnvValue(ROOT_ENV, 'DB_PASSWORD') ?? '',
  database: process.env.DB_DATABASE ?? readEnvValue(ROOT_ENV, 'DB_DATABASE') ?? 'autoflow',
};
async function dbQuery<T = Record<string, unknown>>(
  sql: string, values: unknown[] = [],
): Promise<T[]> {
  const client = new PgClient(DB_CONFIG);
  await client.connect();
  try {
    const result = await client.query(sql, values);
    return result.rows as unknown as T[];
  } finally {
    await client.end().catch(() => undefined);
  }
}

interface DbUserRow {
  id: number;
  username: string;
  email: string;
  role: string;
  isActive: boolean;
  password: string;
}
interface DbAuditRow {
  id: number;
  action: string;
  resource: string | null;
  resourceId: string | null;
  detail: Record<string, unknown> | null;
  userId: number | null;
  username: string | null;
  result: string;
}
async function dbUsers(usernames: string[]): Promise<DbUserRow[]> {
  return dbQuery<DbUserRow>(
    `SELECT "id", "username", "email", "role", "isActive", "password"
       FROM "users" WHERE "username" = ANY($1::text[]) ORDER BY "id" ASC`,
    [usernames],
  );
}
async function dbUserCount(usernames: string[]): Promise<number> {
  const rows = await dbQuery<{ count: string }>(
    `SELECT count(*)::text AS "count" FROM "users"
      WHERE "username" = ANY($1::text[])`,
    [usernames],
  );
  return Number(rows[0]?.count ?? -1);
}
async function dbImportAudits(usernames: string[]): Promise<DbAuditRow[]> {
  // 不依赖 JSON 操作符的兼容性：取最近 50 条 user.import，按 detail.usernames
  // 精确过滤本 run（同库可能有其它验收留下的 user.import 行）。
  const rows = await dbQuery<DbAuditRow>(
    `SELECT "id", "action", "resource", "resourceId", "detail", "userId",
            "username", "result"
       FROM "audit_logs"
      WHERE "action" = 'user.import'
      ORDER BY "id" DESC LIMIT 50`,
  );
  const wanted = [...usernames].sort();
  return rows.filter((row) => {
    const list = (row.detail as { usernames?: unknown } | null)?.usernames;
    return Array.isArray(list)
      && [...list].map(String).sort().join('\u0000') === wanted.join('\u0000');
  });
}

// ── 证据 ────────────────────────────────────────────────────────────────────
interface ImportedUser {
  id: number;
  username: string;
  email: string;
  initialPassword: string;
}
interface ImportResponse {
  count: number;
  users: ImportedUser[];
}
interface Evidence {
  startedAt: string;
  finishedAt?: string;
  project: string;
  runTag: string;
  level: 'L4-browser-real-stack';
  steps: string[];
  gaps: string[];
  pageErrors: string[];
  apiAssertions: Record<string, unknown>;
  dbAssertions: Record<string, unknown>;
  usernames: string[];
  userIds: number[];
  auditIds: number[];
  screenshots: string[];
  pageTexts: Record<string, string>;
}

function log(ev: Evidence, msg: string) {
  ev.steps.push(`${new Date().toISOString()} ${msg}`);
  console.log(`[user-import-v1] ${msg}`);
}
function slug(project: string): string {
  return project.includes('narrow') ? 'narrow' : 'desktop';
}
async function unwrap<T = unknown>(resp: { json(): Promise<unknown> }): Promise<T> {
  const body = await resp.json().catch(() => ({}));
  return ((body as { data?: unknown })?.data ?? body) as T;
}
async function apiLogin(request: APIRequestContext, username: string, password: string) {
  const resp = await request.post(`${API_BASE}/api/auth/login`, {
    data: { username, password },
  });
  expect([200, 201], `login ${username} status: ${await resp.text().catch(() => '')}`)
    .toContain(resp.status());
  const data = await unwrap<{ accessToken: string; refreshToken?: string }>(resp);
  expect(data.accessToken, 'login must return accessToken').toBeTruthy();
  return { ...data, status: resp.status() };
}
/** 从 accessToken 的 JWT payload 读身份（auth 响应契约只返回 token，不含 user 对象）。 */
function decodeJwtPayload(token: string): Record<string, unknown> {
  const part = token.split('.')[1] ?? '';
  return JSON.parse(Buffer.from(part, 'base64url').toString('utf8')) as Record<string, unknown>;
}
async function browserLogin(page: Page, username: string, password: string) {
  await page.goto('/login');
  await page.locator('input[autocomplete="username"]').fill(username);
  await page.locator('input[autocomplete="current-password"]').fill(password);
  await page.locator('form button[type="submit"], button[type="submit"]').click();
  await page.waitForURL(/\/workbench(?:\?|$)/, { timeout: 20_000 });
}
async function shot(page: Page, ev: Evidence, name: string) {
  mkdirSync(SHOT_DIR, { recursive: true });
  const file = join(SHOT_DIR, `${slug(ev.project)}-${name}.png`);
  // narrow 的移动卡片列表会让 fullPage 截图拉到数千像素、把弹窗证据淹没在
  // 页面列表里；narrow 只截视口，desktop 保留 fullPage（与离职切片同口径）。
  await page.screenshot({ path: file, fullPage: !isNarrow(page) });
  ev.screenshots.push(file);
}
function isNarrow(page: Page): boolean {
  return (page.viewportSize()?.width ?? 1440) <= 768;
}
function userRow(page: Page, username: string) {
  return isNarrow(page)
    ? page.locator('.ant-card').filter({ hasText: username }).first()
    : page.locator('.ant-table-row').filter({ hasText: username }).first();
}

// ── CSV 构造/解析 ───────────────────────────────────────────────────────────
function buildCsv(usernames: string[]): string {
  return [
    'username,email',
    ...usernames.map((u) => `${u},${u}@autoflow.local`),
    '',
  ].join('\n');
}
/** RFC4180 最小解析（支持双引号转义/逗号/换行），用于校验下载的初始口令 CSV。 */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') { cell += '"'; i += 1; } else { inQuotes = false; }
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(cell); cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i += 1;
      row.push(cell); cell = '';
      if (row.some((v) => v !== '')) rows.push(row);
      row = [];
    } else {
      cell += ch;
    }
  }
  row.push(cell);
  if (row.some((v) => v !== '')) rows.push(row);
  return rows;
}
function assertStrongPassword(password: string, where: string) {
  expect(password, `${where} 应为 16 位初始口令`).toHaveLength(16);
  expect(password, `${where} 应含大写`).toMatch(/[A-Z]/);
  expect(password, `${where} 应含小写`).toMatch(/[a-z]/);
  expect(password, `${where} 应含数字`).toMatch(/\d/);
  expect(password, `${where} 应含符号`).toMatch(/[!@#$%^&*]/);
}

// ── UI 动作 ─────────────────────────────────────────────────────────────────
async function openImportModal(page: Page): Promise<ReturnType<Page['locator']>> {
  const trigger = page.getByRole('button', { name: /批量导入/ });
  await expect(trigger, '用户管理页应有「批量导入」入口').toBeVisible({ timeout: 20_000 });
  await trigger.click();
  const modal = page.locator('.ant-modal:visible').filter({ hasText: '批量导入用户' }).first();
  await expect(modal, '批量导入弹窗应打开').toBeVisible({ timeout: 15_000 });
  await page.waitForTimeout(300);
  return modal;
}
async function uploadCsv(
  page: Page, modal: ReturnType<Page['locator']>, fileName: string, csv: string,
) {
  const input = modal.locator('[data-testid="user-import-file"]');
  await expect(input, '批量导入弹窗应有 CSV 文件输入').toHaveCount(1, { timeout: 10_000 });
  await input.setInputFiles({
    name: fileName,
    mimeType: 'text/csv',
    buffer: Buffer.from(csv, 'utf8'),
  });
  // 选择文件后进入「预览」步（向导显式按钮，不自动跳步）。
  const previewButton = modal.locator('[data-testid="user-import-preview-button"]');
  await expect(previewButton, '确认文件后应可点「预览」').toBeEnabled({ timeout: 15_000 });
  await previewButton.click();
  // 预览：计数「共 2 行」+ 源文件第 2/3 行（表头是第 1 行）各一条。
  await expect(modal.locator('[data-testid="user-import-preview"]'),
    '上传后应出现预览区').toBeVisible({ timeout: 20_000 });
  await expect(modal.locator('[data-testid="user-import-preview-count"]'),
    '预览计数应为「共 2 行」').toHaveText(/共\s*2\s*行/, { timeout: 20_000 });
  await expect(modal.locator('[data-testid="user-import-preview-row-2"]')).toHaveCount(1);
  await expect(modal.locator('[data-testid="user-import-preview-row-3"]')).toHaveCount(1);
  const previewText = await modal.innerText();
  await expect(modal, '预览应包含两个用户名').toContainText(/uimp-[\w-]+-a/);
  await expect(modal, '预览应包含两个邮箱').toContainText(/@autoflow\.local/);
  return previewText;
}
/** 反假绿变异锚点：正常路径绝不调用这个函数。 */
export async function apiImportDirect(
  request: APIRequestContext,
  rows: Array<{ username: string; email: string }>,
  ev: Evidence,
): Promise<ImportResponse> {
  const admin = await apiLogin(request, ADMIN_USER, ADMIN_PASS);
  const resp = await request.post(`${API_BASE}/api/users/import`, {
    headers: { Authorization: `Bearer ${admin.accessToken}` },
    data: { users: rows },
  });
  expect(resp.status(), `mutant import: ${await resp.text().catch(() => '')}`).toBe(201);
  log(ev, 'ANTI-FALSE-GREEN MUTANT: D2/D3 直提交 API，绕过批量导入弹窗 UI 提交');
  return unwrap<ImportResponse>(resp);
}
async function submitImportViaUi(
  page: Page, modal: ReturnType<Page['locator']>, ev: Evidence,
): Promise<ImportResponse> {
  const postImport = page.waitForResponse(
    (r) => r.url().includes('/api/users/import') && r.request().method() === 'POST',
    { timeout: 60_000 },
  );
  const submit = modal.locator('[data-testid="user-import-submit"]');
  await expect(submit, '提交按钮文案应为「导入 2 个用户」')
    .toHaveText(IMPORT_SUBMIT_LABEL(2), { timeout: 15_000 });
  await expect(submit, '预览后应出现「导入 2 个用户」按钮').toBeVisible({ timeout: 15_000 });
  await submit.click();
  const resp = await postImport;
  expect(resp.status(), `UI 导入应 201：${await resp.text().catch(() => '')}`).toBe(201);
  const body = await unwrap<ImportResponse>(resp);
  const posted = JSON.parse(resp.request().postData() ?? '{}') as {
    users?: Array<{ username?: string; email?: string }>;
  };
  ev.apiAssertions.import = {
    status: resp.status(),
    requestRowCount: posted.users?.length ?? null,
    request: posted,
    response: body,
  };
  return body;
}

test('用户批量导入 v1 真栈 L4：ADMIN UI 上传 CSV → 预览 → 导入 → 初始口令下载 → 真库/登录/审计 → 重复冲突', async (
  { page, request }, testInfo,
) => {
  const ev: Evidence = {
    startedAt: new Date().toISOString(),
    project: testInfo.project.name,
    runTag: `${RUN_TAG}-${slug(testInfo.project.name)}`,
    level: 'L4-browser-real-stack',
    steps: [],
    gaps: [],
    pageErrors: [],
    apiAssertions: {},
    dbAssertions: {},
    usernames: [],
    userIds: [],
    auditIds: [],
    screenshots: [],
    pageTexts: {},
  };
  const pageErrors: Error[] = [];
  page.on('pageerror', (e) => pageErrors.push(e));
  await page.addInitScript(() => {
    localStorage.setItem('autoflow-lang', 'zh');
  });

  const label = slug(testInfo.project.name);
  const usernames = [
    `uimp-${label}-${RUN_TAG}-a`,
    `uimp-${label}-${RUN_TAG}-b`,
  ];
  const emails = usernames.map((u) => `${u}@autoflow.local`);
  const rows = usernames.map((u, i) => ({ username: u, email: emails[i] }));
  expect(rows, 'CSV 数据行应为 2 行').toHaveLength(2);
  const csv = buildCsv(usernames);
  ev.usernames = usernames;
  const preexisting = await dbUserCount(usernames);
  expect(preexisting, 'D1 前置：本 run 用户名不应已存在').toBe(0);

  // ── D1 ADMIN 真 UI 登录 → 用户管理页 →「批量导入」──────────────────────────
  await browserLogin(page, ADMIN_USER, ADMIN_PASS);
  await page.goto('/users');
  const search = page.getByPlaceholder('搜索用户名或邮箱');
  await expect(search, '用户管理页搜索框应渲染').toBeVisible({ timeout: 20_000 });
  const modal = await openImportModal(page);
  ev.pageTexts.modalInitial = (await modal.innerText()).slice(0, 1600);
  log(ev, `D1 done: ADMIN 真 UI 登录并打开「${IMPORT_TRIGGER}」弹窗`);

  // ── D2 setInputFiles 上传 CSV → 预览 2 行 → 点「导入 2 个用户」────────────
  ev.pageTexts.preview = await uploadCsv(page, modal, `user-import-${label}.csv`, csv);
  log(ev, `D2a done: setInputFiles 上传 2 行 CSV，预览表 2 行`);

  // ── UI-SUBMIT-D2-BEGIN ──
  const imported = await submitImportViaUi(page, modal, ev);
  // ── UI-SUBMIT-D2-END ──
  expect(imported.count, '导入响应 count=2').toBe(2);
  expect(imported.users, '导入响应应返回 2 个用户').toHaveLength(2);
  expect(imported.users.map((u) => u.username).sort()).toEqual([...usernames].sort());
  for (const u of imported.users) {
    assertStrongPassword(u.initialPassword, `响应用户 ${u.username} 的 initialPassword`);
    expect(u.email, `响应用户 ${u.username} 邮箱`).toBe(`${u.username}@autoflow.local`);
  }
  const passwordById = new Map(imported.users.map((u) => [u.username, u.initialPassword]));
  log(ev, `D2b done: UI 提交返回 201，count=${imported.count}，2 个 16 位口令`);

  // ── D3 结果表 2 个初始口令 + 下载初始口令 CSV ──────────────────────────────
  const resultRows = modal.locator('[data-testid^="user-import-result-row-"]');
  await expect(resultRows, '结果表应显示 2 个初始口令（反假绿锚点）')
    .toHaveCount(2, { timeout: 20_000 });
  await expect(modal.locator('[data-testid="user-import-result"]'),
    '导入成功后应出现结果表').toBeVisible({ timeout: 20_000 });
  await expect(modal, '结果页应显示「成功导入 2 个用户」').toContainText(/成功导入\s*2\s*个用户/);
  const tableView: Array<{ username: string; email: string; password: string }> = [];
  for (const username of usernames) {
    const row = resultRows.filter({ hasText: username }).first();
    await expect(row, `结果表应显示用户 ${username}`).toBeVisible({ timeout: 15_000 });
    const cells = (await row.locator('td').allInnerTexts()).map((s) => s.trim());
    const password = cells[cells.length - 1];
    assertStrongPassword(password, `结果表 ${username} 的初始口令`);
    expect(password, `结果表 ${username} 口令应与响应一致`).toBe(passwordById.get(username));
    expect(cells.join(' '), `结果表 ${username} 应显示邮箱`).toContain(`${username}@autoflow.local`);
    tableView.push({ username, email: `${username}@autoflow.local`, password });
  }
  const resultText = await modal.innerText();
  for (const row of tableView) {
    expect(resultText, `结果表 DOM 文本应包含 ${row.username} 的口令（反假绿锚点）`)
      .toContain(row.password);
  }
  ev.pageTexts.result = resultText.slice(0, 2000);
  ev.apiAssertions.resultTable = tableView;
  log(ev, 'D3a done: 结果表显示 2 个初始口令');

  const downloadPromise = page.waitForEvent('download', { timeout: 30_000 });
  const downloadButton = modal.locator('[data-testid="user-import-download"]');
  await expect(downloadButton, '结果页应有「下载初始口令 CSV」按钮').toBeVisible({ timeout: 15_000 });
  await downloadButton.click();
  const download = await downloadPromise;
  const downloadName = download.suggestedFilename();
  expect(downloadName, '下载文件名应为 user-import-credentials.csv')
    .toMatch(/^user-import-credentials\.csv$/);
  const downloadPath = await download.path();
  expect(downloadPath, '下载应落临时文件').toBeTruthy();
  const downloadContent = readFileSync(downloadPath as string, 'utf8').replace(/^\uFEFF/, '');
  const csvRows = parseCsv(downloadContent);
  expect(csvRows, '初始口令 CSV 应有表头 + 2 行数据').toHaveLength(3);
  expect(csvRows[0], '初始口令 CSV 表头').toEqual(CSV_HEADER.split(','));
  const byUsername = new Map(tableView.map((r) => [r.username, r.password]));
  for (const dataRow of csvRows.slice(1)) {
    expect(dataRow, '初始口令 CSV 数据行应为 3 列').toHaveLength(3);
    const [, email, password] = dataRow;
    expect(password, `CSV 口令应满足强度（${dataRow[0]}）`).toHaveLength(16);
    expect(byUsername.get(dataRow[0]), `CSV 用户名 ${dataRow[0]} 应对应结果表`).toBe(password);
    expect(email, 'CSV 邮箱应与上传一致').toBe(`${dataRow[0]}@autoflow.local`);
  }
  await download.saveAs(join(SHOT_DIR, `${label}-initial-passwords.csv`));
  ev.apiAssertions.download = {
    suggestedFilename: downloadName,
    savedAs: join(SHOT_DIR, `${label}-initial-passwords.csv`),
    header: csvRows[0],
    dataRowCount: csvRows.length - 1,
    content: downloadContent,
  };
  await shot(page, ev, '1-import-result');
  log(ev, `D3 done: 下载 ${downloadName}，表头/2 行校验通过并截图`);

  // 关闭弹窗（成功后「完成」），进入 D4。
  const done = modal.locator('[data-testid="user-import-done"]');
  // antd 会对两个汉字的按钮自动插入空格（「完 成」），用归一化文本断言。
  await expect(done).toHaveText(/完\s*成/);
  await expect(done, '结果页应有「完成」按钮').toBeVisible({ timeout: 10_000 });
  await done.click();
  await expect(modal, '点击完成后弹窗应关闭').toBeHidden({ timeout: 15_000 });

  // ── D4 真 DB 2 行 active + 第一个口令真实登录 + user.import 审计 1 行 ──────
  const usersInDb = await dbUsers(usernames);
  expect(usersInDb, 'D4 真 DB 应有 2 行导入用户').toHaveLength(2);
  for (const row of usersInDb) {
    expect(row.role, `真 DB ${row.username} 角色应固定 user`).toBe('user');
    expect(row.isActive, `真 DB ${row.username} 应 active`).toBe(true);
    expect(row.password, `真 DB ${row.username} 密码应为 bcrypt 哈希`)
      .toMatch(/^\$2[aby]\$\d{2}\$/);
    expect(row.password, `真 DB ${row.username} 不得存明文`).not.toBe(byUsername.get(row.username));
  }
  ev.dbAssertions.users = usersInDb;
  ev.userIds = usersInDb.map((u) => Number(u.id));

  // 真 UI 回读：搜索本 run 前缀 → 两行均显示「正常」。
  await page.goto('/users');
  const searchResp = page.waitForResponse(
    (r) => r.url().includes('/api/users?') && r.url().includes('search='),
    { timeout: 20_000 },
  );
  await page.getByPlaceholder('搜索用户名或邮箱').fill(`uimp-${label}-${RUN_TAG}`);
  await searchResp;
  await page.waitForTimeout(300);
  for (const username of usernames) {
    const row = userRow(page, username);
    await expect(row, `D4 用户管理页应出现 ${username}`).toBeVisible({ timeout: 20_000 });
    await expect(row, `D4 ${username} 状态应为正常`).toContainText(ACTIVE_TAG);
  }
  await shot(page, ev, '2-imported-users');
  log(ev, 'D4a done: 真 DB 2 行 active + 用户管理页两行可见并截图');

  const firstUsername = imported.users[0].username;
  const firstPassword = imported.users[0].initialPassword;
  const login = await apiLogin(request, firstUsername, firstPassword);
  const jwt = decodeJwtPayload(login.accessToken);
  expect(jwt.username, '首个导入用户真实登录身份（JWT username）').toBe(firstUsername);
  expect(String(jwt.sub), '首个导入用户真实登录身份（JWT sub=user id）')
    .toBe(String(imported.users[0].id));
  ev.apiAssertions.login = {
    username: firstUsername,
    status: login.status,
    jwt: { sub: jwt.sub, username: jwt.username, type: jwt.type ?? null },
    tokenIssued: true,
  };
  log(ev, `D4b done: 用结果表第一个口令真实 POST /auth/login 成功（${firstUsername}）`);

  const audits = await dbImportAudits(usernames);
  expect(audits.length, 'D4 真审计 user.import 应恰好 1 行').toBe(1);
  const audit = audits[0];
  const detail = audit.detail ?? {};
  expect(audit.action).toBe('user.import');
  expect(audit.resource, '审计 resource 应为 user').toBe('user');
  expect(Number(detail.count), '审计 detail.count').toBe(2);
  const detailUserIds = Array.isArray(detail.userIds) ? detail.userIds.map(Number) : [];
  const detailUsernames = Array.isArray(detail.usernames)
    ? detail.usernames.map(String) : [];
  expect(detailUserIds.sort()).toEqual([...ev.userIds].sort());
  expect(detailUsernames.sort()).toEqual([...usernames].sort());
  const auditJson = JSON.stringify(detail);
  for (const u of imported.users) {
    expect(auditJson, `审计 detail 不得含明文口令（${u.username}）`)
      .not.toContain(u.initialPassword);
  }
  expect(auditJson, '审计 detail 不得含 initialPassword 字段名').not.toContain('initialPassword');
  expect(detail).not.toHaveProperty('initialPassword');
  expect(detail).not.toHaveProperty('password');
  ev.dbAssertions.importAudit = audits;
  ev.auditIds = audits.map((a) => Number(a.id));
  log(ev, 'D4c done: user.import 审计 1 行，detail count/userIds/usernames，无口令');

  // ── D5 重复上传同 CSV → 409 USER_IMPORT_CONFLICT，用户行数不变 ────────────
  const modal2 = await openImportModal(page);
  await uploadCsv(page, modal2, `user-import-${label}.csv`, csv);
  const conflictResp = page.waitForResponse(
    (r) => r.url().includes('/api/users/import') && r.request().method() === 'POST',
    { timeout: 60_000 },
  );
  await modal2.locator('[data-testid="user-import-submit"]').click();
  const conflict = await conflictResp;
  expect(conflict.status(), `重复导入应 409：${await conflict.text().catch(() => '')}`).toBe(409);
  const conflictBody = await conflict.json().catch(() => ({})) as {
    errorCode?: string; message?: string;
  };
  expect(conflictBody.errorCode, '重复导入错误码').toBe('USER_IMPORT_CONFLICT');
  // UI 错误提示：antd message 或弹窗内 Alert 均可，文案必须体现冲突。
  const conflictNotice = page.locator('.ant-message-notice, .ant-alert-error')
    .filter({ hasText: /已存在|重复|冲突/ }).first();
  await expect(conflictNotice, '重复导入应显示 409 冲突提示').toBeVisible({ timeout: 20_000 });
  const postConflictText = `${await modal2.innerText()}\n${await conflictNotice.innerText()}`;
  expect(postConflictText, '冲突提示应提及用户名/邮箱已存在').toMatch(/用户名|邮箱|已存在|冲突/);
  const countAfterConflict = await dbUserCount(usernames);
  expect(countAfterConflict, 'D5 重复导入后用户行数不变').toBe(2);
  ev.apiAssertions.conflict = {
    status: conflict.status(),
    errorCode: conflictBody.errorCode,
    message: conflictBody.message ?? null,
    uiText: postConflictText.slice(0, 1200),
  };
  ev.dbAssertions.userCountAfterConflict = countAfterConflict;
  ev.pageTexts.conflict = postConflictText.slice(0, 1600);
  // toast 有滑入动画：等动画稳定并回到页顶再截图，避免提示被视口边缘截断。
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(600);
  await shot(page, ev, '3-import-conflict');
  log(ev, `D5 done: 409 ${conflictBody.errorCode}，用户行数仍为 ${countAfterConflict} 并截图`);

  // ── 证据收尾 ─────────────────────────────────────────────────────────────
  ev.gaps.push(
    '本旅程不启动执行器/LLM，只证明 ADMIN 通过真 UI 完成批量导入与重复冲突路径，'
    + '并产生真 PG users / audit_logs 副作用、初始口令可真实登录；不证明邮件/短信'
    + '分发、>50 行/同批重复/事务回滚（切片 A 单测 + 切片 C 真 PG 覆盖）、'
    + '企微/钉钉/LDAP 与强制首次改密（契约 §5 非目标）。',
  );
  if (pageErrors.length > 0) ev.gaps.push(`页面异常：${pageErrors.join('; ')}`);
  ev.pageErrors = pageErrors.map((e) => String(e));
  expect(pageErrors, pageErrors.join('\n')).toEqual([]);
  expect(ev.screenshots.length, '每视口截图 ≤3（双视口合计 ≤6）').toBeLessThanOrEqual(3);
  ev.finishedAt = new Date().toISOString();
  mkdirSync(SHOT_DIR, { recursive: true });
  writeFileSync(
    join(SHOT_DIR, `evidence-${label}.json`),
    JSON.stringify(ev, null, 2),
  );
});
