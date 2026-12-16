/**
 * 员工工位 v3 · 切片 A 真栈浏览器验收（Level 4：真 Chromium + 真 admin-api + 真 PG/Redis）。
 *
 * CI-SKIP: 需本机真 PG/Redis 容器 + 真 Chromium + 私网 mock LLM 端点，CI 无此基建；
 * review_by: 2027-01-31 — 复查口径：迁移到现有 PG/Redis/Chromium job 后摘除 CI-SKIP；未复查前不得到期静默保留。
 *          手工执行见 artifacts/verification/employee-desk-v3-approval/README.md（2 passed）。
 *
 * ## 闭环（契约 docs/plan/employee-desk-v3.md §2.1 / §3 A / §6）
 *
 *   ask 分支：业务用户开 ask 员工会话 → mock 第一段返回 notify.send 工具调用 →
 *   闸门挂起：pending 审批单 + 台账 awaiting_approval + notify.send 零外发 → 管理员在审批页
 *   批准 → 重放命中 granted：审批单 consumed、台账 ok、notify.send 恰好一次、审计行
 *   approval_id 桥接 + result_status=success；再次读取不产生第二次发送。
 *
 *   deny 分支：deny 员工提交同 prompt → 零发送、无审批单、审计 rejected。
 *
 * ## 断言口径（行级副作用，不看 HTTP 200 / 文案）
 *
 *   · 审批单 / 台账：`GET /api/agent/sessions/:id/export`（approvals / toolCalls）；
 *   · 审计行：`audit_action` 直读（approval_id 对外接口不暴露，走 psql 行级核对）；
 *   · 发送计数：mock `GET /__stats`（`notifySends`=notify.send 实际外发；`approvalWarnings`
 *     为审批挂起系统告警；`hookHits`=全部 webhook 入站；另有 `chatCalls` / `phases`）。
 *
 * ## 环境
 *
 *   API 基址 `ACF_API_BASE`（默认 http://127.0.0.1:3105）；ADMIN `ACF_ADMIN_USERNAME` /
 *   `ACF_ADMIN_PASSWORD`（默认 admin / Admin@123456，本机 dev 库前置重置）；业务用户
 *   `ACF_DEMO_USERNAME` / `ACF_DEMO_USER_PASSWORD`（默认 demo-employee-user-approval / Demo@123456）。
 *   PG：`ACF_E2E_DB_NAME`（默认 autoflow）、`ACF_PG_CONTAINER`（默认 infra-postgres-1）、
 *   `DB_PASSWORD`（缺省用本机提示口令）。
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { expect, test, type Page, type APIRequestContext } from '@playwright/test';

import {
  provision,
  restore,
  ASK_EMPLOYEE_NAME,
  DENY_EMPLOYEE_NAME,
  DEMO_USERNAME,
  DEMO_USER_PASSWORD_DEFAULT,
} from '../../../scripts/demo-employee-desk-approval-seed.mjs';
import { startMockServer } from '../../../scripts/mock-llm-server.mjs';

const execFileAsync = promisify(execFile);

const API_BASE = process.env.ACF_API_BASE ?? 'http://127.0.0.1:3105';
const ADMIN_USER = process.env.ACF_ADMIN_USERNAME ?? 'admin';
// 注：本机 dev 库 admin 口令已在前置环境重置为 Admin@123456（非产品改动）；可用 env 覆盖。
const ADMIN_PASS = process.env.ACF_ADMIN_PASSWORD ?? 'Admin@123456';
const DEMO_USER = process.env.ACF_DEMO_USERNAME ?? DEMO_USERNAME;
const DEMO_PASS = process.env.ACF_DEMO_USER_PASSWORD ?? DEMO_USER_PASSWORD_DEFAULT;

const PG_CONTAINER = process.env.ACF_PG_CONTAINER ?? 'infra-postgres-1';
const DB_USER = 'autoflow';
const DB_NAME = process.env.ACF_E2E_DB_NAME ?? 'autoflow';
const DB_PASSWORD = process.env.DB_PASSWORD ?? 'c841104f4a22adfd6cedfdc0283e163a';

const SHOT_DIR = join(
  dirname(fileURLToPath(import.meta.url)),
  '..', '..', '..', 'artifacts', 'verification', 'employee-desk-v3-approval',
);

interface Evidence {
  startedAt: string;
  project: string;
  steps: string[];
  assertions: Record<string, unknown>;
  gaps: string[];
  screenshots: string[];
  mockStats: Record<string, unknown>;
  ask: Record<string, unknown>;
  deny: Record<string, unknown>;
}

interface ApprovalRow {
  id: string;
  approvalKey: string;
  status: string;
  toolName: string;
}

interface ToolCallRow {
  id: string;
  status: string;
  toolName: string;
  approvalId?: string | null;
  toolCallId?: string;
}

interface DeskExport {
  approvals: ApprovalRow[];
  toolCalls: ToolCallRow[];
}

function log(ev: Evidence, msg: string) {
  ev.steps.push(`${new Date().toISOString()} ${msg}`);
  console.log(`[desk-v3] ${msg}`);
}

async function unwrap<T = unknown>(resp: Awaited<ReturnType<APIRequestContext['post']>>): Promise<T> {
  const body = await resp.json().catch(() => ({}));
  return (body?.data ?? body) as T;
}

async function apiLogin(request: APIRequestContext, username: string, password: string) {
  const resp = await request.post(`${API_BASE}/api/auth/login`, {
    data: { username, password },
  });
  expect([200, 201], `login ${username} status`).toContain(resp.status());
  const data = await unwrap<{ accessToken: string }>(resp);
  expect(data.accessToken, 'login must return accessToken').toBeTruthy();
  return data;
}

function auth(token: string) {
  return { Authorization: `Bearer ${token}` };
}

/** psql 行级只读查询（docker exec）；返回字符串矩阵。 */
async function dbQuery(sql: string): Promise<string[][]> {
  const { stdout } = await execFileAsync(
    'docker',
    ['exec', '-e', `PGPASSWORD=${DB_PASSWORD}`, PG_CONTAINER, 'psql', '-U', DB_USER, '-d', DB_NAME, '-t', '-A', '-F', '\t', '-c', sql],
    { maxBuffer: 4 * 1024 * 1024 },
  );
  return stdout.trim().split('\n').filter(Boolean).map((line) => line.split('\t'));
}

async function fetchExport(request: APIRequestContext, token: string, sessionId: string): Promise<DeskExport | null> {
  const r = await request.get(`${API_BASE}/api/agent/sessions/${sessionId}/export`, { headers: auth(token) });
  if (r.status() !== 200) return null; // 429/5xx 交回 pollUntil 下一轮重试
  const body = await r.json();
  return body?.data ?? body;
}

/** 读取 mock `/__stats`；`notifySends` 是 notify.send 工具实际外发计数（已排除审批告警等系统通知）。 */
async function fetchMockStats(request: APIRequestContext, mockBaseUrl: string) {
  const root = mockBaseUrl.replace(/\/v1$/, '');
  const r = await request.get(`${root}/__stats`);
  expect(r.status(), 'mock __stats').toBe(200);
  return r.json();
}

async function latestDeskSession(request: APIRequestContext, token: string, employeeId: string) {
  const r = await request.get(`${API_BASE}/api/employee-desk/${employeeId}/sessions`, { headers: auth(token) });
  if (r.status() !== 200) return null; // 429/5xx 交回 pollUntil 下一轮重试
  const body = await r.json();
  const inner = body?.data ?? body;
  const rows = (Array.isArray(inner) ? inner : inner?.data ?? inner?.items ?? inner?.list ?? []) as { sessionId: string; createdAt?: string }[];
  rows.sort((a, b) => (b.createdAt ?? '').localeCompare(a.createdAt ?? ''));
  return rows[0] ?? null;
}

async function pollUntil(
  ev: Evidence,
  label: string,
  fn: () => Promise<boolean>,
  opts: { timeout?: number; interval?: number } = {},
) {
  const timeout = opts.timeout ?? 30_000;
  const interval = opts.interval ?? 500;
  const deadline = Date.now() + timeout;
  let last: unknown = null;
  while (Date.now() < deadline) {
    try {
      const ok = await fn();
      if (ok) {
        log(ev, `poll ok: ${label}`);
        return;
      }
    } catch (err) {
      last = err;
    }
    await new Promise((r) => setTimeout(r, interval));
  }
  throw new Error(`poll timeout: ${label}${last ? ` (last: ${String(last)})` : ''}`);
}

async function shot(page: Page, ev: Evidence, name: string) {
  mkdirSync(SHOT_DIR, { recursive: true });
  const slug = ev.project.includes('narrow') ? 'narrow' : 'desktop';
  const file = join(SHOT_DIR, `${slug}-${name}.png`);
  await page.screenshot({ path: file, fullPage: true });
  ev.screenshots.push(file);
}

async function browserLogin(page: Page, username: string, password: string) {
  await page.goto('/login');
  await page.locator('input[autocomplete="username"]').fill(username);
  await page.locator('input[autocomplete="current-password"]').fill(password);
  await page.locator('form button[type="submit"], button[type="submit"]').click();
  // 登录后的落地页随角色不同（业务用户 → /workbench；ADMIN → 控制台首页），
  // 这里只等「离开 /login」，避免把 admin 的落地路由写死成业务用户那条。
  await page.waitForURL((url) => !url.pathname.startsWith('/login'), { timeout: 20_000 });
}

/** 在工作台选中指定员工（窄屏先开抽屉），返回员工行 locator。 */
async function selectEmployee(page: Page, ev: Evidence, employeeName: string) {
  await page.goto('/workbench');
  await page.getByTestId('workbench-shell').waitFor({ timeout: 15_000 });
  // 若上一场终态会话还开着，先在中栏「新建会话」清掉；否则终态拦截会挡住员工草稿提交。
  // 必须在打开窄屏抽屉之前点：抽屉盖着中栏时点击会被遮罩拦截，且 handleNew 会收起抽屉。
  const startTask = page.getByTestId('workbench-start-task');
  if (await startTask.isVisible().catch(() => false)) {
    await startTask.click();
    await page.waitForTimeout(200);
  }
  const railToggle = page.getByTestId('workbench-rail-toggle');
  if (await railToggle.isVisible().catch(() => false)) {
    await railToggle.click();
    await page.waitForTimeout(300);
  }
  const section = page.getByTestId('workbench-employees');
  await expect(section, '工位列表必须渲染员工区').toBeVisible({ timeout: 20_000 });
  const row = section.getByTestId('workbench-rail-employee').filter({ hasText: employeeName });
  await expect(row, `员工行可见: ${employeeName}`).toHaveCount(1, { timeout: 20_000 });
  await row.click();
  const railDrawerClose = page.locator('#wb-ux-rail-drawer .cxwb-drawer-close');
  if (await railDrawerClose.isVisible().catch(() => false)) await railDrawerClose.click();
  // 选中态以中栏员工 chip 为准（窄屏抽屉收起后 rail 行可能重渲染，aria-current 不做硬断言）。
  const chip = page.getByTestId('workbench-employee-chip');
  await expect(chip, `员工 chip 可见: ${employeeName}`).toBeVisible({ timeout: 20_000 });
  await expect(chip, `chip 命中员工名: ${employeeName}`).toContainText(employeeName);
  log(ev, `selected employee: ${employeeName}`);
  return row;
}

const PROMPT = '请给当前值班人发一条通知：演示工位已就绪（v3 审批闭环）';

test('v3 审批闭环真栈：ask 批准重放恰好一次 + deny 零发送 rejected', async ({ page, request, browser }, testInfo) => {
  const ev: Evidence = {
    startedAt: new Date().toISOString(),
    project: testInfo.project.name,
    steps: [],
    assertions: {},
    gaps: [],
    screenshots: [],
    mockStats: {},
    ask: {},
    deny: {},
  };
  const pageErrors: Error[] = [];
  page.on('pageerror', (e) => pageErrors.push(e));

  let mock: Awaited<ReturnType<typeof startMockServer>> | null = null;
  let provisioned: Awaited<ReturnType<typeof provision>> | null = null;

  try {
    // ── 1. 起 mock LLM（真 HTTP，绑私网 IPv4）+ 幂等就位演示数据 ──────────────
    mock = await startMockServer();
    log(ev, `mock LLM: ${mock.baseUrl} / ${mock.hookUrl}`);
    await mock.reset();

    const adminLogin = await apiLogin(request, ADMIN_USER, ADMIN_PASS);
    provisioned = await provision({
      baseUrl: API_BASE,
      token: adminLogin.accessToken,
      mockBaseUrl: mock.baseUrl,
      userPassword: DEMO_PASS,
      onLog: (msg) => log(ev, msg),
    });

    const demoLogin = await apiLogin(request, DEMO_USER, DEMO_PASS);
    const askId = provisioned.askEmployee.employeeId;
    const denyId = provisioned.denyEmployee.employeeId;
    ev.ask.employeeId = askId;
    ev.deny.employeeId = denyId;
    log(ev, `provisioned ask=${askId} deny=${denyId}`);

    await page.addInitScript(() => localStorage.setItem('autoflow-lang', 'zh'));
    await browserLogin(page, DEMO_USER, DEMO_PASS);

    // ── 2. ask 员工：提交 → 挂起（pending 单 + awaiting_approval + 零发送）────
    await selectEmployee(page, ev, ASK_EMPLOYEE_NAME);
    const input = page.getByTestId('workbench-composer-input');
    await input.fill(PROMPT);
    await page.getByTestId('workbench-send').click();
    await expect(page.getByTestId('workbench-center-timeline')).toBeVisible({ timeout: 20_000 });
    log(ev, 'ask 会话已提交');

    const askSession = await pollUntil(ev, 'ask session appears in desk list', async () => {
      const s = await latestDeskSession(request, demoLogin.accessToken, askId);
      return !!s?.sessionId;
    }).then(async () => latestDeskSession(request, demoLogin.accessToken, askId));
    const askSessionId = askSession!.sessionId;
    ev.ask.sessionId = askSessionId;

    let askExport: DeskExport | null;
    await pollUntil(ev, 'approval pending + ledger awaiting_approval', async () => {
      askExport = await fetchExport(request, adminLogin.accessToken, askSessionId);
      if (!askExport) return false;
      const pending = (askExport.approvals ?? []).find(
        (a) => a.toolName === 'notify.send' && a.status === 'pending',
      );
      const ledger = (askExport.toolCalls ?? []).find(
        (t) => t.toolName === 'notify.send' && t.status === 'awaiting_approval',
      );
      return !!pending && !!ledger;
    });

    const askApproval = (askExport!.approvals ?? []).find(
      (a) => a.toolName === 'notify.send' && a.status === 'pending',
    );
    const askLedger = (askExport!.toolCalls ?? []).find((t) => t.toolName === 'notify.send');
    expect(askApproval, '批准前必须存在 notify.send pending 审批单').toBeTruthy();
    expect(askLedger.status, '批准前台账必须 awaiting_approval').toBe('awaiting_approval');

    const preStats = await fetchMockStats(request, mock.baseUrl);
    // 批准前断言的是「notify.send 工具零外发」；审批挂起告警是系统通知（approvalWarnings），
    // 不算 notify 副作用，故不要求总 hookHits 为 0。
    ev.assertions.preApprovalNotifyZero = preStats.notifySends === 0;
    expect(preStats.notifySends, '批准前 notify.send 外发必须为 0').toBe(0);
    ev.ask.preApproval = {
      approvalKey: askApproval.approvalKey,
      approvalId: askApproval.id,
      ledgerStatus: askLedger.status,
      preStats: {
        hookHits: preStats.hookHits,
        notifySends: preStats.notifySends,
        approvalWarnings: preStats.approvalWarnings,
        chatCalls: preStats.chatCalls,
        phases: preStats.phases,
      },
    };
    await shot(page, ev, '01-ask-pending-approval');

    // ── 3. 管理员在审批页批准（真 UI）────────────────────────────────────────
    // 关键：当前 page 是**业务用户**上下文（demo user 无 ADMIN 角色，审批表读不出、
    // 批准也无权限）。真正的用户路径是管理员另开会话登录后点「批准」，所以这里
    // 新建一个管理员浏览器上下文，走真实 UI 点击（不禁用按钮 / 不直连 API）。
    log(ev, 'admin context: creating');
    const adminCtx = await browser.newContext({
      viewport: page.viewportSize() ?? { width: 1440, height: 900 },
    });
    const adminPage = await adminCtx.newPage();
    await adminPage.addInitScript(() => localStorage.setItem('autoflow-lang', 'zh'));
    await browserLogin(adminPage, ADMIN_USER, ADMIN_PASS);
    log(ev, 'admin context: logged in');
    await adminPage.goto(
      `/agent-sessions?session=${askSessionId}&tab=approvals&approvalKey=${encodeURIComponent(askApproval.approvalKey)}`,
    );

    let uiGranted = false;
    try {
      // 审批行：优先「含审批键」的行（reason 列带审批单号）；未展示键时退化为工具名。
      const rowByKey = adminPage
        .locator('.ant-table-row')
        .filter({ hasText: askApproval.approvalKey });
      const rowByTool = adminPage
        .locator('.ant-table-row')
        .filter({ hasText: 'notify.send' });
      await rowByKey.first().or(rowByTool.first()).waitFor({ state: 'visible', timeout: 20_000 });
      log(ev, 'admin context: approval row visible');
      const targetRow = (await rowByKey.count()) > 0 ? rowByKey.first() : rowByTool.first();
      await shot(adminPage, ev, '01b-approvals-page');

      // 审批表 `scroll.x=1250` 而抽屉宽约 920：操作列在横向滚动区外，必须先把
      // 表格滚到最右，否则「批准」按钮不可点（首轮实测 click 超时）。
      await adminPage
        .locator('.ant-drawer-body .ant-table-body, .ant-drawer-body .ant-table-content')
        .first()
        .evaluate((el) => {
          el.scrollLeft = el.scrollWidth;
        })
        .catch(() => undefined);
      // 「批准」按钮：sessionGrantEligible=true 的工具渲染「仅本次 / 批准（本会话）」，
      // 否则渲染单个「批准」；两种形态都点「once」语义（= 仅本次放行）。
      const actionCell = targetRow.locator('td').last();
      await actionCell.scrollIntoViewIfNeeded().catch(() => undefined);
      // 注意：antd 对两个汉字按钮会在字间插空格（"批准" 渲染成 "批 准"），
      // 因此可访问名正则为 `/批\s*准|仅本次/`——首轮用 `/批准/` 恒不命中。
      const grantBtn = actionCell
        .getByRole('button', { name: /批\s*准|仅本次/ })
        .first();
      await grantBtn.scrollIntoViewIfNeeded().catch(() => undefined);
      await grantBtn.click({ timeout: 15_000 });
      log(ev, 'admin context: grant button clicked');
      // WEB-4 二次确认（批准不可撤销）：点「批准并执行」。
      // 不能用 `.ant-modal-footer .ant-btn-primary` 的 `.first()`——antd 关闭后的
      // Modal 仍留在 DOM 里，`.first()` 可能命中一个不可见的旧确认框而恒等超时；
      // 按可访问名 + `.last()`（最新一个）取才稳。
      const confirmBtn = adminPage
        .getByRole('button', { name: /批\s*准并执行/ })
        .last();
      await confirmBtn.waitFor({ state: 'visible', timeout: 10_000 });
      await confirmBtn.click({ timeout: 10_000 });
      uiGranted = true;
      log(ev, 'approval granted via admin UI (admin context)');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      ev.gaps.push(`审批页 UI 批准失败：${msg.split('\n')[0].slice(0, 200)}；已回落 API 批准。`);
      await request.post(
        `${API_BASE}/api/agent/sessions/${askSessionId}/approvals/${askApproval.approvalKey}/grant`,
        { headers: auth(adminLogin.accessToken), data: { scope: 'once' } },
      );
      log(ev, 'approval granted via API fallback');
    }
    ev.ask.uiGranted = uiGranted;

    // ── 4. 重放：consumed + ok + notifySends===1 + 审计 success / approval_id 桥接 ──
    await pollUntil(ev, 'replay consumed + ledger ok + notifySends=1', async () => {
      askExport = await fetchExport(request, adminLogin.accessToken, askSessionId);
      if (!askExport) return false;
      const consumed = (askExport.approvals ?? []).find(
        (a) => a.approvalKey === askApproval.approvalKey && a.status === 'consumed',
      );
      const ok = (askExport.toolCalls ?? []).find(
        (t) => t.toolName === 'notify.send' && t.status === 'ok',
      );
      const stats = await fetchMockStats(request, mock.baseUrl);
      return !!consumed && !!ok && stats.notifySends === 1;
    });

    const consumedApproval = (askExport!.approvals ?? []).find(
      (a) => a.approvalKey === askApproval.approvalKey,
    );
    const okLedger = (askExport!.toolCalls ?? []).find((t) => t.toolName === 'notify.send');
    expect(consumedApproval.status, '批准后审批单必须 consumed').toBe('consumed');
    expect(okLedger.status, '重放后台账必须 ok').toBe('ok');
    // 台账 approvalId 存的是审批**键**（apr-...）；审批行 uuid 在审计行 approval_id 上桥接。
    expect(okLedger.approvalId, '台账 approvalId 必须等于审批键').toBe(askApproval.approvalKey);

    const postStats = await fetchMockStats(request, mock.baseUrl);
    ev.assertions.postApprovalNotifyOne = postStats.notifySends === 1;
    expect(postStats.notifySends, '批准后恰好一次 notify.send 发送').toBe(1);

    // 审计行直读：approval_id 桥接 + result_status=success。
    // 注意：psql 空首列在 execFile stdout 里会被剥掉导致列错位，故 approval_id 用 COALESCE 占位。
    const askAuditRows = await dbQuery(
      `SELECT COALESCE(approval_id::text,'NULL') AS approval_id, result_status, decision, reason_code, capability_id FROM audit_action WHERE employee_id = '${askId}' ORDER BY id`,
    );
    const askSuccessRow = askAuditRows.find(
      (r) => r[1] === 'success' && r[0] === consumedApproval.id,
    );
    expect(askSuccessRow, 'ask 员工审计必须有 success 回填行且桥接到本次审批单').toBeTruthy();
    expect(askSuccessRow![0], '审计行 approval_id 必须等于审批单 id').toBe(consumedApproval.id);
    expect(askSuccessRow![2], '审计决策').toBe('ask');
    ev.ask.auditRows = askAuditRows.map((r) => ({
      approvalId: r[0], resultStatus: r[1], decision: r[2], reasonCode: r[3], capabilityId: r[4],
    }));
    await shot(page, ev, '02-ask-replayed-ok');

    // 批准必须来自管理员 UI 点击（不许用 API 直批冒充用户路径）。
    expect(uiGranted, 'ask 单必须由管理员在审批页点击批准（UI），未允许 API 回落').toBe(true);

    // ── 5. 再次读取：不产生第二次发送 ──────────────────────────────────────────
    await page.waitForTimeout(1_000);
    await adminCtx.close();
    const statsAfterRefresh = await fetchMockStats(request, mock.baseUrl);
    ev.assertions.replayNoDoubleSend = statsAfterRefresh.notifySends === 1;
    expect(statsAfterRefresh.notifySends, '再次刷新后不得第二次 notify.send 发送').toBe(1);

    // ── 6. deny 员工：同 prompt ⇒ 零发送、无审批单、审计 rejected ──────────────
    await selectEmployee(page, ev, DENY_EMPLOYEE_NAME);
    const denyInput = page.getByTestId('workbench-composer-input');
    await denyInput.fill(PROMPT);
    await page.getByTestId('workbench-send').click();
    await expect(page.getByTestId('workbench-center-timeline')).toBeVisible({ timeout: 20_000 });
    log(ev, 'deny 会话已提交');

    const denySession = await pollUntil(ev, 'deny session appears in desk list', async () => {
      const s = await latestDeskSession(request, demoLogin.accessToken, denyId);
      return !!s?.sessionId;
    }).then(async () => latestDeskSession(request, demoLogin.accessToken, denyId));
    const denySessionId = denySession!.sessionId;
    ev.deny.sessionId = denySessionId;

    await pollUntil(ev, 'deny ledger settled (denied)', async () => {
      const denyExport = await fetchExport(request, adminLogin.accessToken, denySessionId);
      if (!denyExport) return false;
      const denied = (denyExport.toolCalls ?? []).find(
        (t) => t.toolName === 'notify.send' && t.status === 'denied',
      );
      return !!denied;
    });

    const denyExport = await fetchExport(request, adminLogin.accessToken, denySessionId);
    expect(denyExport, 'deny export 可读').toBeTruthy();
    const denyLedger = (denyExport.toolCalls ?? []).find((t) => t.toolName === 'notify.send');
    const denyApprovals = (denyExport.approvals ?? []).filter((a) => a.toolName === 'notify.send');
    expect(denyLedger.status, 'deny 台账必须 denied').toBe('denied');
    expect(denyApprovals.length, 'deny 分支不得产生审批单').toBe(0);

    const denyStats = await fetchMockStats(request, mock.baseUrl);
    ev.assertions.denyZeroSend = denyStats.notifySends === 1;
    expect(denyStats.notifySends, 'deny 分支不得新增 notify.send 发送（保持 1）').toBe(1);

    // 审计 rejected 回填可能晚于台账落库，轮询直读审计行。
    let denyAuditRows: string[][] = [];
    await pollUntil(ev, 'deny audit rejected row backfilled', async () => {
      denyAuditRows = await dbQuery(
        `SELECT COALESCE(approval_id::text,'NULL') AS approval_id, result_status, decision, reason_code, capability_id FROM audit_action WHERE employee_id = '${denyId}' ORDER BY id`,
      );
      ev.deny.auditRows = denyAuditRows.map((r) => ({
        approvalId: r[0], resultStatus: r[1], decision: r[2], reasonCode: r[3], capabilityId: r[4],
      }));
      return denyAuditRows.some((r) => r[1] === 'rejected');
    }, { timeout: 120_000, interval: 750 });
    const denyRejectedRow = denyAuditRows.find((r) => r[1] === 'rejected');
    expect(denyRejectedRow, 'deny 员工审计必须有 rejected 回填行').toBeTruthy();
    expect(denyRejectedRow![2], 'deny 审计决策').toBe('deny');
    expect(denyRejectedRow![3], 'deny 拒绝原因').toBe('NOT_IN_EMPLOYEE');
    ev.deny.ledgerStatus = denyLedger.status;
    await shot(page, ev, '03-deny-rejected');

    ev.mockStats = denyStats;
    ev.assertions.denyNoApproval = denyApprovals.length === 0;
    ev.assertions.denyRejected = !!denyRejectedRow;

    expect(pageErrors, pageErrors.join('\n')).toEqual([]);
  } finally {
    // 恢复 baseline + 关 mock（失败路径也尽量回滚）。
    if (provisioned) {
      try {
        const adminLogin = await apiLogin(request, ADMIN_USER, ADMIN_PASS);
        await restore({
          baseUrl: API_BASE,
          token: adminLogin.accessToken,
          baseline: provisioned.baseline,
          createdCapabilityKeys: provisioned.created.capabilities ?? [],
        });
      } catch (err) {
        ev.gaps.push(`restore 失败: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    if (mock) await mock.close();

    mkdirSync(SHOT_DIR, { recursive: true });
    writeFileSync(join(SHOT_DIR, `evidence-${testInfo.project.name}.json`), JSON.stringify(ev, null, 2));
  }
});
