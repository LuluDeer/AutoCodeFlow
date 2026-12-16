/**
 * ALLOW: R359 真栈双视口旅程（铃铛未读/收件箱/已读/审批送达）的 provider 夹具与
 * 断言行内联在单文件，非注释行 1122 > 阈值 900；拆分属独立任务，先在文件头登记豁免。
 *
 * 站内通知中心 v1 · 真栈浏览器 L4 旅程（R359 切片 D）。
 * Level 4：真 Chromium + 真 admin-api dist + 真 PG/Redis；不启动 LLM/执行器。
 *
 * CI-SKIP：需本机真 PG/Redis + 真 Chromium。手工执行：
 * review_by: 2027-01-31 — 复查口径：迁移到现有 PG/Redis/Chromium job 后摘除 CI-SKIP；未复查前不得到期静默保留。
 *   cd apps/admin-api && npm run build          # dist 需含迁移 227 收件箱 API
 *   # 迁移 227 由 A/lead 在 dev 库应用；本 spec 启动时会断言表存在
 *   set -a; . /tmp/acf-notify-admin.env; set +a  # 临时 ADMIN / 业务用户口令
 *   node artifacts/verification/notification-inbox-v1/browser/temp-users.mjs create
 *   cd apps/admin-web && npx playwright test \
 *     -c scripts/playwright.notification-inbox.config.ts
 *   node .../notification-inbox-v1/browser/temp-users.mjs delete
 *
 * ## 旅程（契约 docs/plan/notification-inbox-v1.md §2.4）
 *   D0 前置：迁移 227 已应用（user_notification 可回读）；临时 ADMIN / 业务用户 A
 *      由库外 bcrypt 脚本创建；真 API 前置能力 → 员工 → 草稿版本 → 发布。
 *   D1 A 真 UI 申请员工授权（发现员工抽屉），行变「待审批」；截图。
 *   D2 ADMIN 真 UI 批准（员工列表 → 授权申请抽屉 → 批准 → 确认）；截图。
 *   D3 真 PG 回读 user_notification：1 行 kind=employee.grant.request.approved、
 *      payload.requestId/employeeId/grantId/decidedBy 正确、read_at IS NULL；
 *      收件箱 API unread-count=1。
 *   D4 A 刷新后顶栏铃铛 UnreadBadge=1 → 点铃铛打开 Dropdown → 看到「授权已批准」
 *      → 点单条「标记已读」→ 计数即刻 0、read_at 非 NULL；刷新后仍 0；截图 ≤3。
 *   双视口 desktop/narrow 各跑一遍；每视口截图 ≤3（合计 ≤6）+ evidence JSON。
 *
 * ## 反假绿（契约 §2.4）
 *   把 D4 的 `markReadViaUi`（真 UI 调用 read API）临时替换为 `markReadLocalHide`
 *   （只把列表项本地 display:none、不调 API），「反假绿锚点：铃铛计数应归零 /
 *   已读响应应带 readAt / 刷新后未读数应为 0」断言必须转红；cp 逐字还原、
 *   sha256 一致后复跑双视口必须 2 passed。产物见 browser/anti-false-green.json。
 *
 * ## 边界
 *   不启动执行器/LLM：只证明 UI 申请→UI 批准→通知落库→铃铛可见→单条已读计数归零；
 *   不证明真实 LLM 会话、拒绝路径 UI（由 A/C 切片覆盖）、跨浏览器。
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import {
  ADMIN_PASS,
  ADMIN_USER,
  APPLY_REASON,
  APPROVED_TOAST,
  API_BASE,
  type Evidence,
  KIND_APPROVED,
  RUN_TAG,
  SHOT_DIR,
  USER_NAME,
  USER_PASS,
  WEB_BASE,
  adminSummary,
  applyViaDirectory,
  approveRequestViaUi,
  browserLogin,
  dbAuditRows,
  dbEmployee,
  dbGrantRequest,
  dbGrantRows,
  dbMigration227,
  dbNotifications,
  dbUser,
  dbUserByUsername,
  dbVersion,
  directoryItem,
  ensureDirectoryRow,
  grantRequestRow,
  log,
  markReadLocalHide,
  markReadViaUi,
  openDiscoverDrawer,
  provisionAsAdmin,
  resetUserState,
  shot,
  slug,
  unreadCount,
} from "./notification-inbox-real-stack.helpers";

// 反假绿脚本按名字把 `markReadViaUi` 替换成 `markReadLocalHide`；保留 spec 的导出面。
export { markReadLocalHide };

test("站内通知中心 v1 真栈 L4：A UI 申请 → ADMIN UI 批准 → 铃铛 unread=1 → 打开 → 标记已读 count=0", async ({
  page,
  browser,
  request,
}, testInfo) => {
  const ev: Evidence = {
    startedAt: new Date().toISOString(),
    project: testInfo.project.name,
    runTag: `${RUN_TAG}-${slug(testInfo.project.name)}-${Math.random().toString(36).slice(2, 6)}`,
    level: "L4-browser-real-stack",
    steps: [],
    apiAssertions: {},
    dbAssertions: {},
    employeeId: "",
    employeeName: "",
    versionId: "",
    capabilityKey: "",
    username: USER_NAME,
    userId: 0,
    adminUsername: ADMIN_USER,
    adminUserId: null,
    requestId: "",
    grantId: "",
    notificationId: "",
    unreadBefore: -1,
    unreadAfterApprove: -1,
    unreadAfterMarkRead: -1,
    unreadAfterReload: -1,
    pageTexts: {},
    gaps: [],
    screenshots: [],
    pageErrors: [],
  };
  const pageErrors: Error[] = [];
  page.on("pageerror", (e) => pageErrors.push(e));
  await page.addInitScript(() => {
    localStorage.setItem("autoflow-lang", "zh");
  });

  // ── D0 前置：迁移 227 + 真 API 就位 ────────────────────────────────────────
  const mig = await dbMigration227();
  expect(mig.tableName, "迁移 227 应已在 dev 库创建 user_notification").toMatch(
    /(?:^|\.)user_notification$/,
  );
  expect(mig.migrations, "migrations 表应有 227 记录").toBeGreaterThanOrEqual(
    1,
  );
  const p = await provisionAsAdmin(request, ev, ev.runTag);
  ev.employeeId = p.employeeId;
  ev.employeeName = p.employeeName;
  ev.versionId = p.versionId;
  ev.capabilityKey = p.capabilityKey;
  ev.userId = p.userId;
  ev.adminUserId = p.adminUserId;

  // 多轮复用同一临时用户：先清掉上一视口/变异轮留下的本用户行，保证初始 0 未读。
  await resetUserState(p.userId);
  const employeeDb = await dbEmployee(p.employeeId);
  const versionDb = await dbVersion(p.versionId);
  expect(employeeDb?.status, "真 PG 员工应为 published").toBe("published");
  expect(
    employeeDb?.currentVersionId,
    "真 PG currentVersion 应为发布版本",
  ).toBe(p.versionId);
  expect(versionDb?.status, "真 PG 当前版本应为 published").toBe("published");
  expect(versionDb?.capabilitySet, "版本能力集含验收能力").toContain(
    p.capabilityKey,
  );
  const grantBefore = await dbGrantRows(p.employeeId, p.userId);
  expect(grantBefore.length, "D0 A 不应有 grant").toBe(0);
  const dirBefore = await directoryItem(request, p.userToken, p.employeeId);
  expect(dirBefore?.grantState, "D0 目录 grantState 应为 none").toBe("none");
  ev.unreadBefore = await unreadCount(request, p.userToken);
  expect(ev.unreadBefore, "D0 业务用户 A 初始未读数应为 0").toBe(0);
  const notificationsBefore = await dbNotifications(p.userId);
  expect(notificationsBefore.length, "D0 A 收件箱应为空").toBe(0);
  ev.dbAssertions.afterProvision = {
    migration227: mig,
    employee: employeeDb,
    version: versionDb,
    user: await dbUser(p.userId),
    admin: await dbUserByUsername(ADMIN_USER),
    grants: grantBefore,
    notifications: notificationsBefore,
  };
  log(
    ev,
    `D0 ready: employee=${p.employeeId}, user=${p.userId}, unread=${ev.unreadBefore}`,
  );

  // ── D1 A 真 UI：登录 → 工作台 → 发现员工 → 申请 ─────────────────────────────
  await browserLogin(page, p.username, USER_PASS);
  await page.goto("/workbench");
  await openDiscoverDrawer(page);
  const e1Row = await ensureDirectoryRow(page, p.employeeName);
  await expect(
    e1Row.getByTestId("employee-directory-status"),
    "E1 初始应为可申请",
  ).toHaveAttribute("data-grant-state", "none");
  const applied = await applyViaDirectory(
    page,
    p.employeeId,
    p.employeeName,
    ev,
  );
  p.requestId = applied.id;
  ev.requestId = applied.id;
  const pendingDb = await dbGrantRequest(applied.id);
  expect(pendingDb?.status, "D1 真 DB 申请应为 pending").toBe("pending");
  expect(pendingDb?.reason, "D1 真 DB reason 逐字一致").toBe(APPLY_REASON);
  const createAudits = await dbAuditRows(
    "employee.grant.request.create",
    applied.id,
  );
  expect(createAudits.length, "D1 真审计 create 应 1 行").toBe(1);
  const dirE1 = await directoryItem(request, p.userToken, p.employeeId);
  expect(dirE1?.grantState, "D1 目录 E1 grantState 应为 pending").toBe(
    "pending",
  );
  ev.dbAssertions.afterApply = {
    request: pendingDb,
    audit: createAudits,
    directory: dirE1,
  };
  await (
    await ensureDirectoryRow(page, p.employeeName)
  ).scrollIntoViewIfNeeded();
  await page.waitForTimeout(300);
  await shot(page, ev, "1-directory-pending");
  log(ev, "D1 done: A 从发现员工提交申请，行变待审批 + toast");

  // ── D2 ADMIN 真 UI：员工列表 → 授权申请抽屉 → 批准 ───────────────────────────
  const adminContext = await browser.newContext({
    baseURL: WEB_BASE,
    viewport: page.viewportSize() ?? undefined,
  });
  const adminPage = await adminContext.newPage();
  const adminPageErrors: Error[] = [];
  adminPage.on("pageerror", (e) => adminPageErrors.push(e));
  try {
    await adminPage.addInitScript(() => {
      localStorage.setItem("autoflow-lang", "zh");
    });
    await browserLogin(adminPage, ADMIN_USER, ADMIN_PASS);
    await openGrantRequestsDrawer(adminPage);
    const trigger = adminPage.getByTestId("employee-grant-requests-trigger");
    await expect(trigger, "A 申请后授权申请角标应显示非 0").toContainText(
      /授权申请 \(\d+\)/,
    );
    const adminRow = grantRequestRow(adminPage, p.employeeName, p.username);
    await expect(adminRow, "ADMIN 抽屉应出现 pending 行").toBeVisible({
      timeout: 20_000,
    });
    await expect(adminRow).toHaveAttribute("data-status", "pending");
    await expect(adminRow.getByTestId("grant-request-reason")).toContainText(
      APPLY_REASON,
    );
    ev.pageTexts.adminPending = (
      await adminPage.getByTestId("employee-grant-requests-drawer").innerText()
    ).slice(0, 1600);
    await shot(adminPage, ev, "2-admin-pending");
    log(ev, "D2a done: ADMIN 抽屉 pending 行 A/E1/理由可见");

    const summaryAfterApply = await adminSummary(request, p.adminToken);
    expect(
      summaryAfterApply,
      "A 申请后 summary.pending 至少 +1",
    ).toBeGreaterThanOrEqual(1);
    const approval = await approveRequestViaUi(adminPage, p, ev);
    expect(approval.status, "批准响应 approved").toBe("approved");
    expect(approval.grantId, "批准响应 grantId 非空").toBeTruthy();
    ev.grantId = approval.grantId ?? "";
    await expect(
      adminPage
        .locator(".ant-message-notice")
        .filter({ hasText: APPROVED_TOAST })
        .first(),
      "批准成功 toast 应出现",
    ).toBeVisible({ timeout: 15_000 });
    await expect(adminRow, "pending 行批准后应消失").toBeHidden({
      timeout: 20_000,
    });

    // ── D3 真 PG + 真 API：通知副作用 ─────────────────────────────────────────
    const approvedDb = await dbGrantRequest(ev.requestId);
    expect(approvedDb?.status, "D3 真 DB 申请应为 approved").toBe("approved");
    expect(approvedDb?.grantId, "D3 申请 grantId 与响应一致").toBe(
      approval.grantId,
    );
    const grantsAfterApprove = await dbGrantRows(p.employeeId, p.userId);
    expect(grantsAfterApprove.length, "D3 真 DB 应新增 1 条 grant").toBe(1);
    expect(grantsAfterApprove[0].status, "D3 真 DB grant 应 active").toBe(
      "active",
    );
    const approveAudits = await dbAuditRows(
      "employee.grant.request.approve",
      ev.requestId,
    );
    expect(approveAudits.length, "D3 真审计 approve 应 1 行").toBe(1);
    const notifications = await pollUntil(
      () => dbNotifications(p.userId),
      (rows) => rows.length >= 1,
    );
    expect(notifications.length, "D3 真 PG 应新增 1 条用户通知").toBe(1);
    const notice = notifications[0];
    expect(notice.kind, "通知 kind 应为 approved").toBe(KIND_APPROVED);
    expect(notice.payload.requestId, "payload.requestId").toBe(ev.requestId);
    expect(notice.payload.employeeId, "payload.employeeId").toBe(p.employeeId);
    expect(notice.payload.grantId, "payload.grantId").toBe(approval.grantId);
    expect(notice.payload.decidedBy, "payload.decidedBy").toBe(ADMIN_USER);
    expect(notice.readAt, "通知初始 read_at 应为 NULL").toBeNull();
    ev.notificationId = notice.id;
    ev.unreadAfterApprove = await pollUntil(
      () => unreadCount(request, p.userToken),
      (n) => n === 1,
    );
    expect(ev.unreadAfterApprove, "D3 批准后 A 未读数应为 1").toBe(1);
    const listed = await request.get(
      `${API_BASE}/api/user-notifications?page=1&pageSize=20`,
      {
        headers: { Authorization: `Bearer ${p.userToken}` },
      },
    );
    expect(
      listed.status(),
      `inbox list: ${await listed.text().catch(() => "")}`,
    ).toBe(200);
    const listedBody = await unwrap<{
      data: NotificationRowDto[];
      total: number;
    }>(listed);
    expect(
      listedBody.data.some(
        (row) => row.id === notice.id && row.kind === KIND_APPROVED,
      ),
      "D3 收件箱 API 应列出该通知",
    ).toBe(true);
    ev.apiAssertions.approveNotification = {
      unread: ev.unreadAfterApprove,
      list: listedBody,
    };
    ev.dbAssertions.afterApprove = {
      request: approvedDb,
      grants: grantsAfterApprove,
      audit: approveAudits,
      notifications,
    };
    ev.pageTexts.adminApproved = (
      await adminPage
        .getByTestId("employee-grant-requests-drawer")
        .innerText()
        .catch(() => "")
    ).slice(0, 1600);
    log(
      ev,
      `D3 done: notification=${notice.id}, kind=${notice.kind}, unread=${ev.unreadAfterApprove}`,
    );
  } finally {
    await adminContext.close().catch(() => undefined);
  }

  // ── D4 A 真 UI：刷新 → 铃铛 unread=1 → Dropdown →「授权已批准」→ 已读 ────────
  await page.reload();
  await page.getByTestId("notify-bell").waitFor({ timeout: 20_000 });
  const badge = page.getByTestId("notification-unread-badge");
  await expect(badge, "D4 A 刷新后顶栏铃铛应显示未读 1").toHaveText("1", {
    timeout: 15_000,
  });
  await page.getByTestId("notify-bell").click();
  const dropdown = page.getByTestId("notification-dropdown");
  await expect(dropdown, "D4 铃铛 Dropdown 应打开").toBeVisible({
    timeout: 15_000,
  });
  const item = dropdown
    .getByTestId("notification-item")
    .filter({ hasText: APPROVED_TITLE })
    .first();
  await expect(item, "D4 Dropdown 应显示「授权已批准」").toBeVisible({
    timeout: 15_000,
  });
  await expect(
    item.getByTestId("notification-item-title"),
    "通知标题逐字",
  ).toContainText(APPROVED_TITLE);
  await expect(
    item.getByTestId("notification-item-subject"),
    "通知主体应含员工标识",
  ).toContainText(p.employeeId);
  await expect(
    item.getByTestId("notification-mark-read"),
    "通知项应有「标记已读」按钮",
  ).toBeVisible({ timeout: 10_000 });
  ev.pageTexts.bellDropdown = (await dropdown.innerText()).slice(0, 1600);
  // antd Dropdown 有入场动画：等动画结束再截图，否则面板可能在透明帧里拍不到。
  await page.waitForTimeout(700);
  await shot(page, ev, "3-bell-unread-open", false);
  log(ev, "D4a done: 铃铛 unread=1，Dropdown 显示「授权已批准」");

  // ── UI-MARK-READ-BEGIN（反假绿变异锚点见 anti-false-green.mjs）──────────────
  await markReadViaUi(page, p, ev);
  // ── UI-MARK-READ-END ──

  await expect(badge, "反假绿锚点：铃铛计数应归零").toBeHidden({
    timeout: 15_000,
  });
  ev.unreadAfterMarkRead = await unreadCount(request, p.userToken);
  expect(ev.unreadAfterMarkRead, "反假绿锚点：标记已读后未读数应为 0").toBe(0);
  const readRows = await pollUntil(
    () => dbNotifications(p.userId),
    (rows) => rows.length === 1 && rows[0].readAt !== null,
  );
  expect(
    readRows[0]?.readAt,
    "反假绿锚点：真 PG read_at 应被写入",
  ).toBeTruthy();
  ev.pageTexts.afterMarkRead = (await page.locator("body").innerText()).slice(
    0,
    1200,
  );

  // 刷新后仍归零：仅本地隐藏不调 API 的变异会在此处转红。
  await page.reload();
  await page.getByTestId("notify-bell").waitFor({ timeout: 20_000 });
  await expect(
    page.getByTestId("notification-unread-badge"),
    "反假绿锚点：刷新后铃铛不应显示未读",
  ).toBeHidden({ timeout: 15_000 });
  ev.unreadAfterReload = await unreadCount(request, p.userToken);
  expect(ev.unreadAfterReload, "反假绿锚点：刷新后未读数应为 0").toBe(0);
  const reloadRows = await dbNotifications(p.userId);
  expect(reloadRows.length, "刷新后仍只有 1 条通知").toBe(1);
  expect(reloadRows[0].readAt, "刷新后 read_at 仍非 NULL").toBeTruthy();
  ev.dbAssertions.afterMarkRead = { rows: reloadRows };
  log(ev, "D4b done: 单条已读后计数 0，刷新后仍 0，真 PG read_at 已写入");

  // ── 证据收尾 ─────────────────────────────────────────────────────────────
  ev.gaps.push(
    "本旅程未启动执行器/LLM：只证明业务用户真 UI 申请、ADMIN 真 UI 批准、批准后 " +
      "user_notification 落库、A 顶栏铃铛 unread=1 → Dropdown 「授权已批准」 → " +
      "单条已读后计数 0 且刷新后仍 0；不证明批准后的真实 LLM 会话（契约 §5 非目标）。" +
      "能力/员工/版本为真 API 前置创建，业务用户 A 与临时 ADMIN 为库外 bcrypt 一次性账号；" +
      "批准/拒绝的拒绝路径由 A/C 切片覆盖，本切片截图 ≤3/视口（合计 ≤6）。",
  );
  ev.pageErrors = [...pageErrors, ...adminPageErrors].map((e) => String(e));
  expect(ev.pageErrors, ev.pageErrors.join("\n")).toEqual([]);
  expect(
    ev.screenshots.length,
    "每视口截图 ≤3（双视口合计 ≤6）",
  ).toBeLessThanOrEqual(3);
  ev.finishedAt = new Date().toISOString();
  mkdirSync(SHOT_DIR, { recursive: true });
  writeFileSync(
    join(SHOT_DIR, `evidence-${slug(testInfo.project.name)}.json`),
    JSON.stringify(ev, null, 2),
  );
});
