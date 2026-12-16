/**
 * 员工工位 v2 · 真栈浏览器旅程（切片 F，Level 4：真浏览器 + 真 admin-api + 真 PG/Redis）。
 *
 * CI-SKIP: 需本机真 PG/Redis 容器 + 真 Chromium，CI 无此基建；手工执行见
 * review_by: 2027-01-31 — 复查口径：迁移到现有 PG/Redis/Chromium job 后摘除 CI-SKIP；未复查前不得到期静默保留。
 *          artifacts/verification/employee-desk-v2/README.md。
 *
 * ## 旅程（用户可验收路径，与 docs/plan/employee-desk-v2.md §2.7 对齐）
 *   1. ADMIN 经真实 API 幂等就位：能力 notify.send(+只读) → 员工 → 已发布版本 →
 *      业务用户 → 授权（与 scripts/demo-employee-desk-seed.mjs 同一套端点/口径）；
 *   2. 业务用户真实 UI 登录 → /workbench 「我的员工」可见该行；
 *   3. 点行进草稿 chip → 提交提示词 → 命中 POST /employee-desk/:id/sessions，
 *      时间线接管；API 回读该员工会话历史 ≥1；
 *   4. ADMIN 收件箱待审批（条件性）：若运行时产出 notify.send 审批单 → 进详情批准；
 *      无执行器/LLM 时本步如实记缺口，不假绿；
 *   5. ADMIN 审计页可见 `employee.session.start`（工具审计行按实际产出条件断言）。
 *
 * ## 验收级别（诚实标注）
 *   - 浏览器级：真 vite dev 产物 + 真 Chromium；断言走 DOM text / data-testid / 真实 HTTP。
 *   - 不证明：未启动执行器/真实 LLM 时，会话不会走到工具调用与审批闭环；该段在
 *     证据里记为缺口，不以 stub 顶替。
 *
 * ## 环境
 *   - API 基址：`ACF_API_BASE`（默认 http://127.0.0.1:3105）
 *   - ADMIN：`ACF_ADMIN_USERNAME` / `ACF_ADMIN_PASSWORD`（默认 admin / admin123）
 *   - 演示业务用户：`ACF_DEMO_USERNAME` / `ACF_DEMO_USER_PASSWORD`
 *     （默认 demo-employee-user-1 / Demo@123456，与种子脚本一致）
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page, type APIRequestContext } from '@playwright/test';

const API_BASE = process.env.ACF_API_BASE ?? 'http://127.0.0.1:3105';
const ADMIN_USER = process.env.ACF_ADMIN_USERNAME ?? 'admin';
const ADMIN_PASS = process.env.ACF_ADMIN_PASSWORD ?? 'admin123';
const DEMO_USER = process.env.ACF_DEMO_USERNAME ?? 'demo-employee-user-1';
const DEMO_PASS = process.env.ACF_DEMO_USER_PASSWORD ?? 'Demo@123456';

const EMPLOYEE_NAME = 'demo-employee-notify-desk';
const EMPLOYEE_TITLE = '演示通知工位';
const NOTIFY_KEY = 'notify.send';
const READONLY_KEY = 'report.daily';

const SHOT_DIR = join(
  dirname(fileURLToPath(import.meta.url)),
  '..', '..', '..', 'artifacts', 'verification', 'employee-desk-v2-browser',
);

interface Evidence {
  startedAt: string;
  project: string;
  steps: string[];
  apiAssertions: Record<string, unknown>;
  gaps: string[];
  screenshots: string[];
}

function log(ev: Evidence, msg: string) {
  ev.steps.push(`${new Date().toISOString()} ${msg}`);
  console.log(`[desk-v2] ${msg}`);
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

function listRows(raw: unknown): unknown[] {
  const outer = (raw && typeof raw === 'object' && 'data' in raw ? (raw as { data?: unknown }).data : raw) as unknown;
  const inner = outer && typeof outer === 'object' && 'data' in outer ? (outer as { data?: unknown }).data : outer;
  const rows = Array.isArray(inner) ? inner : (outer as { items?: unknown[]; list?: unknown[] })?.items
    ?? (outer as { list?: unknown[] })?.list;
  return Array.isArray(rows) ? rows : [];
}

/** 幂等就位：能力 → 员工 → 版本发布 → 业务用户 → 授权（口径同种子脚本）。 */
async function provisionAsAdmin(request: APIRequestContext, ev: Evidence) {
  const admin = await apiLogin(request, ADMIN_USER, ADMIN_PASS);
  const hdr = { Authorization: `Bearer ${admin.accessToken}` };

  // 1) 能力：已有复用，缺失创建。
  const capsResp = await request.get(`${API_BASE}/api/capabilities`, { headers: hdr });
  expect(capsResp.status()).toBe(200);
  const caps = listRows(await capsResp.json());
  const capKeys = new Set(caps.map((c) => (c as { key?: string }).key));
  const createdCaps: string[] = [];
  for (const def of [
    { key: NOTIFY_KEY, kind: 'skill', label: '通知发送', visibility: 'global', manifest: { name: NOTIFY_KEY, description: '受控通知外发能力' } },
    { key: READONLY_KEY, kind: 'skill', label: '日报生成', visibility: 'global', manifest: { name: READONLY_KEY, description: '只读日报能力' } },
  ]) {
    if (capKeys.has(def.key)) continue;
    const r = await request.post(`${API_BASE}/api/capabilities`, { headers: hdr, data: def });
    expect(r.status(), `create capability ${def.key}: ${await r.text().catch(() => '')}`).toBe(201);
    createdCaps.push(def.key);
  }
  log(ev, `capabilities ready (created: ${createdCaps.join(',') || 'reused'})`);

  // 2) 员工：按 name 复用。
  const empResp = await request.get(`${API_BASE}/api/employees`, { headers: hdr });
  expect(empResp.status()).toBe(200);
  const emps = listRows(await empResp.json());
  let employee = emps.find(
    (e) => (e as { name?: string; status?: string }).name === EMPLOYEE_NAME && (e as { status?: string }).status !== 'archived',
  ) as
    | { id: string; name: string }
    | undefined;
  if (!employee) {
    const r = await request.post(`${API_BASE}/api/employees`, {
      headers: hdr,
      data: { name: EMPLOYEE_NAME, title: EMPLOYEE_TITLE },
    });
    expect(r.status(), `create employee: ${await r.text().catch(() => '')}`).toBe(201);
    employee = (await unwrap(r)) as { id: string; name: string };
    log(ev, `employee created: ${employee.id}`);
  } else {
    log(ev, `employee reused: ${employee.id}`);
  }

  // 3) 版本：已有已发布版本复用；否则建草稿并发布。
  const verResp = await request.get(`${API_BASE}/api/employees/${employee.id}/versions`, { headers: hdr });
  expect(verResp.status()).toBe(200);
  const versions = listRows(await verResp.json()) as { id: string; status: string; capabilitySet?: string[] }[];
  let published = versions.find((v) => v.status === 'published');
  if (!published) {
    const draft = await request.post(`${API_BASE}/api/employees/${employee.id}/versions`, {
      headers: hdr,
      data: {
        personaPrompt: '[demo] 你是演示工位员工，按授权能力范围发送受控通知。',
        capabilitySet: [NOTIFY_KEY, READONLY_KEY],
        changelog: 'demo seed 初版',
      },
    });
    expect(draft.status(), `create draft: ${await draft.text().catch(() => '')}`).toBe(201);
    const draftRow = (await unwrap(draft)) as { id: string };
    const pub = await request.post(`${API_BASE}/api/employees/${employee.id}/versions/${draftRow.id}/publish`, {
      headers: hdr,
      data: { changelog: 'demo seed 发布' },
    });
    expect(pub.status(), `publish: ${await pub.text().catch(() => '')}`).toBe(201);
    published = (await unwrap(pub)) as { id: string; status: string };
    log(ev, `version published: ${published.id}`);
  } else {
    log(ev, `version reused: ${published.id}`);
  }
  expect(published.capabilitySet ?? []).toContain(NOTIFY_KEY);

  // 4) 业务用户：复用对齐口令（ADMIN 可直改），缺失创建。
  const usersResp = await request.get(`${API_BASE}/api/users`, { headers: hdr });
  expect(usersResp.status()).toBe(200);
  const users = listRows(await usersResp.json()) as { id: number; username: string }[];
  let demoUser = users.find((u) => u.username === DEMO_USER);
  if (!demoUser) {
    const r = await request.post(`${API_BASE}/api/users`, {
      headers: hdr,
      data: {
        username: DEMO_USER,
        email: 'demo-employee-user-1@autoflow.local',
        password: DEMO_PASS,
        role: 'user',
      },
    });
    expect(r.status(), `create demo user: ${await r.text().catch(() => '')}`).toBe(201);
    demoUser = (await unwrap(r)) as { id: number; username: string };
    log(ev, `demo user created: ${demoUser.id}`);
  } else {
    await request.patch(`${API_BASE}/api/users/${demoUser.id}`, { headers: hdr, data: { password: DEMO_PASS } });
    log(ev, `demo user reused: ${demoUser.id}`);
  }

  // 5) 授权：active user grant，subset 空 = 不额外收窄。
  const grantsResp = await request.get(`${API_BASE}/api/employees/${employee.id}/grants`, { headers: hdr });
  expect(grantsResp.status()).toBe(200);
  const grants = listRows(await grantsResp.json()) as { id: string; userId: number; principalKind: string; status: string }[];
  let grant = grants.find((g) => g.principalKind === 'user' && Number(g.userId) === demoUser!.id && g.status === 'active');
  if (!grant) {
    const r = await request.post(`${API_BASE}/api/employees/${employee.id}/grants`, {
      headers: hdr,
      data: { principalKind: 'user', userId: demoUser!.id, capabilitySubset: [] },
    });
    expect(r.status(), `create grant: ${await r.text().catch(() => '')}`).toBe(201);
    grant = (await unwrap(r)) as { id: string };
    log(ev, `grant created: ${grant.id}`);
  } else {
    log(ev, `grant reused: ${grant.id}`);
  }

  // 业务用户自身登录（回读会话历史必须用其身份，admin 视角看不到他的会话）。
  const demoLogin = await apiLogin(request, DEMO_USER, DEMO_PASS);
  ev.apiAssertions.provision = {
    employeeId: employee.id,
    versionId: published.id,
    userId: demoUser.id,
    grantId: grant.id,
    capabilityKey: NOTIFY_KEY,
  };
  return { employeeId: employee.id, adminToken: admin.accessToken, userToken: demoLogin.accessToken };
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
  const slug = ev.project.includes('narrow') ? 'narrow' : 'desktop';
  const file = join(SHOT_DIR, `${slug}-${name}.png`);
  await page.screenshot({ path: file, fullPage: true });
  ev.screenshots.push(file);
}

test('员工工位 v2 真栈旅程：admin 就位 → 业务用户开会话 → 审批/审计可见', async ({ page, request }, testInfo) => {
  const ev: Evidence = {
    startedAt: new Date().toISOString(),
    project: testInfo.project.name,
    steps: [],
    apiAssertions: {},
    gaps: [],
    screenshots: [],
  };
  const pageErrors: Error[] = [];
  page.on('pageerror', (e) => pageErrors.push(e));

  await page.addInitScript(() => {
    localStorage.setItem('autoflow-lang', 'zh');
  });

  // ── 1. ADMIN 经真实 API 幂等就位 ──────────────────────────────────────────
  const provisioned = await provisionAsAdmin(request, ev);

  // ── 2. 业务用户真实 UI 登录 ──────────────────────────────────────────────
  log(ev, `browser login as ${DEMO_USER}`);
  await browserLogin(page, DEMO_USER, DEMO_PASS);
  await expect.poll(async () => (await page.evaluate(() => localStorage.getItem('autoflow-auth'))), {
    timeout: 20_000,
  }).toBeTruthy();

  // ── 3. 工作台「我的员工」可见 ───────────────────────────────────────────
  await page.goto('/workbench');
  // 等壳层水合完成再操作抽屉开关（早点击会落在未接线的按钮上，抽屉打不开）。
  await page.getByTestId('workbench-shell').waitFor({ timeout: 15_000 });
  // 窄屏下会话/员工栏是抽屉：先打开 rail 抽屉再断言员工区。
  // 桌面端该按钮被 CSS 隐藏，count 可能为 1 但不可见——以 isVisible 为准。
  const railToggle = page.getByTestId('workbench-rail-toggle');
  if (await railToggle.isVisible().catch(() => false)) {
    await railToggle.click();
    await page.waitForTimeout(300);
  }
  const section = page.getByTestId('workbench-employees');
  await expect(section, '非空工位列表必须渲染员工区').toBeVisible({ timeout: 20_000 });
  const row = section.getByTestId('workbench-rail-employee');
  await expect(row).toContainText(EMPLOYEE_NAME);
  await expect(row).toContainText(EMPLOYEE_TITLE);
  await expect(row.getByTestId('workbench-employee-capabilities')).toBeVisible();
  await shot(page, ev, '01-workbench-employee-row');
  log(ev, 'workbench 我的员工行可见');

  // ── 4. 点行进草稿 chip → 提交 → 会话时间线接管 ──────────────────────────
  await row.click();
  // 窄屏抽屉选完员工后仍盖着中栏：header 开关只负责打开，走抽屉关闭钮收起。
  const railDrawerClose = page.locator('#wb-ux-rail-drawer .cxwb-drawer-close');
  if (await railDrawerClose.isVisible().catch(() => false)) await railDrawerClose.click();
  const chip = page.getByTestId('workbench-employee-chip');
  await expect(chip).toBeVisible();
  await expect(chip).toContainText(EMPLOYEE_NAME);
  await shot(page, ev, '02-employee-chip');

  const input = page.getByTestId('workbench-composer-input');
  await input.fill('请给当前值班人发一条通知：演示工位已就绪');
  await page.getByTestId('workbench-send').click();

  await expect(page.getByTestId('workbench-center-timeline')).toBeVisible({ timeout: 20_000 });
  await shot(page, ev, '03-after-session');
  log(ev, '会话已提交，时间线接管');

  // API 回读：该员工会话历史 ≥1（业务用户身份）。
  const sessResp = await request.get(`${API_BASE}/api/employee-desk/${provisioned.employeeId}/sessions`, {
    headers: { Authorization: `Bearer ${provisioned.userToken}` },
  });
  expect(sessResp.status()).toBe(200);
  const sessions = listRows(await sessResp.json()) as { sessionId: string; kind?: string; title?: string }[];
  expect(sessions.length, '业务用户应能回读到刚开的员工会话').toBeGreaterThan(0);
  ev.apiAssertions.sessions = sessions.slice(0, 5);

  // ── 5. 审批闭环（条件性：无执行器/LLM 时不会产出审批单）────────────────
  const approvalsResp = await request.get(`${API_BASE}/agent/approvals/pending`, {
    headers: { Authorization: `Bearer ${provisioned.token}` },
  });
  const approvalsBody = await approvalsResp.json().catch(() => ({}));
  const pending = listRows(approvalsBody) as { approvalKey?: string; sessionId?: string; toolName?: string }[];
  const notifyApproval = pending.find((a) => (a.toolName ?? '').includes('notify.send'));

  if (notifyApproval) {
    log(ev, `pending approval found: ${notifyApproval.approvalKey}`);
    // 进会话详情批准（前端审批入口：AgentSessionsPage 详情 grant 按钮）。
    await page.goto(`/agent-sessions?session=${notifyApproval.sessionId}&tab=approvals&approvalKey=${notifyApproval.approvalKey}`);
    const grantBtn = page.locator('button').filter({ hasText: /批\s*准|Grant/ }).first();
    if (await grantBtn.count()) {
      await grantBtn.click();
      await page.locator('.ant-modal button').filter({ hasText: /确\s*定|Confirm/ }).first().click().catch(() => undefined);
      log(ev, 'approval granted via UI');
    } else {
      ev.gaps.push('审批详情页未定位到批准按钮（选择器待对齐）');
    }
  } else {
    ev.gaps.push('未产出 notify.send 待审批单：本机未启动执行器/LLM，会话未走到工具调用；审批 UI 与重放闭环未在本旅程验证。');
    log(ev, 'gap: no pending approval (no executor/LLM in this run)');
  }

  // ── 6. 审计页：employee.session.start 可见（ADMIN）──────────────────────
  await browserLogin(page, ADMIN_USER, ADMIN_PASS);
  await page.goto('/audit');
  await expect(page.locator('body')).toContainText('发起员工会话', { timeout: 20_000 });
  await shot(page, ev, '04-audit-employee-session');
  log(ev, '审计页可见 employee.session.start 记录');

  // 工具审计行（notify.send 决策）：仅在求值审计落库后可见，条件断言。
  const auditText = await page.locator('body').innerText();
  if (auditText.includes('notify.send')) {
    ev.apiAssertions.toolAuditVisible = true;
  } else {
    ev.gaps.push('审计页未见 notify.send 工具审计行（求值审计未产出或筛选未命中）。');
  }

  expect(pageErrors, pageErrors.join('\n')).toEqual([]);

  mkdirSync(SHOT_DIR, { recursive: true });
  writeFileSync(join(SHOT_DIR, `evidence-${testInfo.project.name}.json`), JSON.stringify(ev, null, 2));
});
