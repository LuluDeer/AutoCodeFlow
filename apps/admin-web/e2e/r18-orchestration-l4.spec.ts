/**
 * CI-SKIP: 需本机真 PG/Redis 容器 + 真 Chromium + 工作树 dist（P4-E 路由未提交），CI 无此基建；
 * review_by: 2027-01-31 — 复查口径：迁移到现有 PG/Redis/Chromium job 后摘除 CI-SKIP；未复查前不得到期静默保留。
 * 手工执行命令见下方「跑法」。
 *
 * R18 · 编排域三条用户可验收路径的 L4（真浏览器）验收。
 *
 * 覆盖（每条都落在真 API + 真渲染 + 真 PG 事实上，无 page.route、无 mock）：
 *   ① run 级动作：整体 pause → resume → cancel（含二次确认、状态徽标、按钮门控）；
 *   ② 成本只读报表：run 层级 RU 事件在 /employee-cost-report 的汇总与列表展示（zh/en）；
 *   ③ 升级待处置：待处置面板 → 深链高亮行接管 → 图详情抽屉取消 / 恢复
 *      → 节点状态、待处置计数、只读端点同步（zh/en 成对）。
 *
 * 与前一批（r16）的分工：r16 已把 run 级动作与成本报表的细分支跑过一遍；本 spec 是
 * **按用户路径收口**的那一份，并补上 e2e 目录此前完全没有覆盖的升级处置闭环
 * （r16 及更早的 spec 里没有任何 escalated / escalation-disposition 用例）。
 *
 * ## 跑法（真栈 + 工作树 dist）
 *
 * P4-E（升级处置 / 待处置视图）在本批是**未提交改动**，HEAD 快照 dist 不含这两条
 * 路由；必须先用手头工作树构建一份 dist：
 *
 *   rm -rf /tmp/acf-r18-api && mkdir -p /tmp/acf-r18-api/apps/admin-api
 *   rsync -a --exclude node_modules --exclude dist --exclude coverage \
 *     apps/admin-api/ /tmp/acf-r18-api/apps/admin-api/
 *   ln -s "$PWD/apps/admin-api/node_modules" /tmp/acf-r18-api/apps/admin-api/node_modules
 *   (cd /tmp/acf-r18-api/apps/admin-api && npx nest build -p tsconfig.build.json)
 *   cd apps/admin-web
 *   ACF_R16_API_DIST_DIR=/tmp/acf-r18-api/apps/admin-api \
 *     npx playwright test --config=playwright.r18-orchestration.config.ts
 *
 * 反假绿（必须 RED，退出码非零）：
 *   ACF_R18_FALSE_GREEN=tautology npx playwright test --config=playwright.r18-orchestration.config.ts
 *
 * 造数口径见 e2e/r18-l4.helper.ts 文件头（escalated 行与成本事件行直连真 PG，因为仓内
 * 没有「把节点升级」与「写成本事件」的公开 API；其余全部走真 API）。
 */
import { expect, test, type Locator, type Page } from '@playwright/test';

import {
  apiCall,
  browserLoginAs,
  createEvidence,
  dbCount,
  freePort,
  mark,
  startR16Stack,
  waitPost,
  type R16Stack,
} from './r16-stack.helper';
import { mkdir, push, record, shot, writeJson, type Evidence, type Json } from './r13-evidence.helper';
import {
  cleanupFixtures,
  countLease,
  emptySeed,
  readDispositionSpans,
  readInterventions,
  readNodeRuns,
  readReserved,
  readRun,
  seedFixtures,
  type SeedIds,
} from './r18-l4.helper';

const RUN_DIR = process.env.ACF_R18_RUN_DIR ?? '/tmp/acf-browser-r18';
/**
 * 反假绿开关。同时认 R18 专用变量与 r16 helper 的共用变量（后者是仓库既有约定），
 * 只在本 spec 里判读：r16-stack.helper 的 TAUTOLOGY_PROBE 只认 ACF_R16_FALSE_GREEN，
 * 直接复用它会让本 spec 的开关静默失效（实测过一次「恒真模式下依然全绿」）。
 */
const FALSE_GREEN_ENV = process.env.ACF_R18_FALSE_GREEN ?? process.env.ACF_R16_FALSE_GREEN ?? '';
const TAUTOLOGY_PROBE = FALSE_GREEN_ENV === 'tautology';
const TAG = Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6);
const CJK = /[\u4e00-\u9fff]/;

/** 文案真值取 src/locales/groups/orchestration.{zh,en}.ts 与 costReport.{zh,en}.ts（成对断言）。 */
const ZH = {
  pause: '暂停 run',
  effectPause: '暂停该 run 全部在途节点并释放租约',
  effectResume: '批量恢复该 run 全部 blocked 节点',
  effectCancel: '取消整 run 并释放预算切片',
  confirm: '确认执行',
  disabled: '当前 run 状态不允许该操作',
  paused: '已暂停',
  running: '运行中',
  cancelled: '已取消',
  blocked: '已阻塞',
  queued: '已入队',
  escalated: '已升级',
  takenOver: '已接管',
  panelTitle: '升级待处置',
  readonly: '当前状态不允许人工干预',
  escalationTakeoverEffect: '旧的执行者（holder）租约被强制收回',
  escalationCancelEffect: '强制收口该节点及其 fork 子树',
  escalationResumeEffect: '判定安全后重新排队该节点',
};

const EN = {
  panelTotal: 'node(s) awaiting disposition',
  takeover: 'Take over',
  cancelNode: 'Cancel node',
  resumeNode: 'Resume',
  totalRu: 'Total RU',
};

let stack: R16Stack | undefined;
let ev: Evidence;
let token = '';
let fx: SeedIds = emptySeed();

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ request }) => {
  mkdir(RUN_DIR);
  let lastError: unknown;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const apiPort = process.env.ACF_R18_API_PORT ?? String(await freePort());
    const webPort = process.env.ACF_R18_WEB_PORT ?? String(await freePort());
    try {
      stack = await startR16Stack({ apiPort, webPort, runDir: RUN_DIR, stackJsonName: 'stack-r18.json' });
      lastError = undefined;
      break;
    } catch (error) {
      lastError = error;
      if (!String((error as Error)?.message ?? '').includes('已占用')) break;
    }
  }
  if (!stack) {
    const message = lastError instanceof Error ? lastError.message : String(lastError);
    writeJson(RUN_DIR, 'stack-error.json', { at: new Date().toISOString(), error: message });
    throw lastError ?? new Error('stack undefined: ' + message);
  }
  ev = createEvidence(stack, 'evidence-r18.json', 'R18 编排域三条用户路径真浏览器验收');
  ev.url = stack.webUrl;
  ev.gaps.push(
    '真栈 = 独立随机库(真 PostgreSQL) + docker Redis + 真 admin-api dist（工作树构建，含 P4-E 路由）+ 当前 src 的 vite 生产构建 + vite preview + Playwright 自带 Chromium；无 page.route / 无 mock。',
  );
  ev.gaps.push(
    'escalated 节点行、其 resource_lease 与两行 employee_cost_event 直连真 PG 插入：仓内没有「把节点升级」与「写成本事件」的公开 API（前者由 orchestration-sla-timeout.e2e-spec 在进程内覆盖）。其后的处置/取消/恢复副作用全部走真 HTTP + 真点击。',
  );
  ev.gaps.push('仅 Chromium（Desktop Chrome 1440x900）；无 Firefox/WebKit。');

  const login = await apiCall<{ accessToken?: string }>(stack, request, 'POST', '/auth/login', undefined, {
    username: 'admin',
    password: stack.adminPassword,
  });
  token = login.body?.accessToken ?? '';
  if (!token) throw new Error('ADMIN 真登录失败：HTTP ' + login.status);

  fx = await seedFixtures(stack, request, token, TAG);

  const pending = await apiCall<{ total?: number }>(stack, request, 'GET', '/orchestration/escalations/pending', token);
  if (pending.status !== 200 || Number(pending.body?.total ?? 0) !== 3) {
    throw new Error(
      '前置条件不成立：GET /orchestration/escalations/pending → HTTP ' + pending.status +
        '，total=' + String(pending.body?.total) +
        '（期望 200 / 3）。请确认 ACF_R16_API_DIST_DIR 指向**工作树构建**的 admin-api dist：HEAD 快照不含 P4-E 路由。',
    );
  }
  record(ev, '前置：待处置只读端点返回 3 个 escalated 节点', true, { status: pending.status, total: pending.body?.total });
});

test.afterEach(async ({ page }, testInfo) => {
  if (testInfo.status === testInfo.expectedStatus) return;
  const name = 'fail-' + testInfo.title.replace(/[^a-zA-Z0-9]+/g, '-').slice(0, 60);
  try {
    const text = await page.locator('body').innerText();
    writeJson(RUN_DIR, name + '.dom.json', { at: new Date().toISOString(), url: page.url(), text: text.slice(0, 12_000) });
    if (ev) await shot(RUN_DIR, page, ev, name);
  } catch {
    /* 失败兜底本身失败不再抛，避免掩盖原始断言错误 */
  }
});

test.afterAll(async () => {
  const steps: Json[] = [];
  let allZero = false;
  let residue: Json = {};
  try {
    if (stack && fx.graphId && ev) {
      const result = await cleanupFixtures(stack, fx);
      steps.push(...result.steps);
      residue = result.residue;
      allZero = result.allZero;
      push(ev, '清理复查：零残留', allZero ? 'PASS' : 'FAIL', residue);
    }
  } finally {
    writeJson(RUN_DIR, 'cleanup-r18.json', {
      at: new Date().toISOString(),
      ids: { graphId: fx.graphId, runP: fx.runP, runE: fx.runE, nodeRunP: fx.nodeRunP, nodeRunE: fx.nodeRunE, allocChain: fx.allocChain },
      steps,
      residue,
      allZero,
    });
    if (ev) {
      ev.finishedAt = new Date().toISOString();
      writeJson(RUN_DIR, ev.file, ev);
    }
    try {
      await stack?.cleanup();
    } catch (error) {
      writeJson(RUN_DIR, 'stack-cleanup-error.json', {
        at: new Date().toISOString(),
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
});

/* ── 页面级小工具：只认用户语义（可见可点、徽标文案、列表行出现与消失） ── */

function runUrl(runId: string): string {
  return stack!.webUrl + '/orchestration-runs/' + runId;
}

function graphUrl(runId: string): string {
  return stack!.webUrl + '/orchestration-graphs/' + fx.graphId + '?runId=' + runId;
}

const listUrl = (): string => stack!.webUrl + '/orchestration-graphs';

async function openZh(page: Page): Promise<void> {
  page.setDefaultTimeout(25_000);
  await browserLoginAs(page, stack!, ev, 'admin', stack!.adminPassword, /^(admin|ADMIN)$/, 'zh');
}

async function runState(page: Page): Promise<string> {
  const bar = page.getByTestId('orch-run-actions');
  await expect(bar).toBeVisible({ timeout: 25_000 });
  return (await bar.getAttribute('data-run-state')) ?? '';
}

async function nodeRunTexts(page: Page): Promise<string[]> {
  return await page.locator('[data-testid="orch-run-node"]').evaluateAll((els) =>
    els.map((el) => (el.textContent ?? '').replace(/\s+/g, ' ').trim()),
  );
}

async function panelTotal(page: Page): Promise<string> {
  const total = page.getByTestId('orch-escalation-pending-total');
  await expect(total).toBeVisible({ timeout: 20_000 });
  return (await total.innerText()).replace(/\s+/g, ' ').trim();
}

async function panelNodeKeys(page: Page): Promise<string[]> {
  const keys = await page.locator('[data-testid="orch-escalation-open"]').evaluateAll((els) =>
    els.map((el) => (el.textContent ?? '').trim()),
  );
  return keys.sort();
}

/** run 级动作：点按钮 → 二次确认（读副作用文案）→ 填理由 → 确认，并等真实写请求返回。 */
async function runAction(page: Page, action: 'pause' | 'resume' | 'cancel', effect: string): Promise<number> {
  const responsePromise = waitPost(page, '/api/orchestration/runs/' + fx.runP + '/' + action);
  await page.getByTestId('orch-run-act-' + action).click();
  const dialog = page.getByTestId('orch-run-action-dialog');
  await expect(dialog).toBeVisible();
  await expect(page.getByTestId('orch-run-action-effect')).toContainText(effect);
  await page.getByTestId('orch-run-action-reason').fill('R18 L4 验收：' + action);
  await dialog.getByRole('button', { name: ZH.confirm }).click();
  const response = await responsePromise;
  await expect(dialog).toHaveCount(0);
  return response.status();
}

/** 图详情 → 点 DAG 节点 → 抽屉里只剩该节点的实例行。 */
async function openDrawer(page: Page, nodeKey: string): Promise<void> {
  await page.goto(graphUrl(fx.runE));
  const node = page.locator('[data-testid="orch-node"][data-node-key="' + nodeKey + '"]');
  await expect(node).toBeVisible({ timeout: 25_000 });
  await node.click();
  await expect(page.getByTestId('orch-node-drawer')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('orch-node-runs')).toBeVisible();
}

/** 升级处置：点动作 → 二次确认（读升级专属副作用文案）→ 填理由 → 确认，等真实写请求返回。 */
async function dispose(
  page: Page,
  nodeRunId: string,
  action: 'takeover' | 'cancel' | 'resume',
  effect: string,
  scope: Locator = page.getByTestId('orch-node-drawer'),
): Promise<void> {
  await scope.getByTestId('orch-act-' + action).click();
  const dialog = page.getByTestId('orch-intervention-dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByTestId('orch-intervention-effect')).toContainText(effect);
  const confirm = dialog.getByRole('button', { name: ZH.confirm });
  await expect(confirm).toBeDisabled();
  const reason = 'R18 L4 升级处置：' + action;
  await dialog.getByTestId('orch-intervention-reason').fill(reason);
  const [response] = await Promise.all([
    waitPost(page, '/api/orchestration/nodes/' + nodeRunId + '/escalation-disposition'),
    confirm.click(),
  ]);
  const body = response.request().postDataJSON();
  record(
    ev,
    `API：POST escalation-disposition(action=${action}) → 200，runId、动作与确认理由一致`,
    response.status() === 200 && body.runId === fx.runE && body.action === action && body.reason === reason,
    { url: response.url(), status: response.status(), runId: body.runId, action: body.action, reason: body.reason },
  );
  await expect(dialog).toHaveCount(0);
}

const nodeLevel = async (action: string) =>
  (await readInterventions(stack!, [fx.runP])).filter((row) => row.action === action && row.node_run_id !== null);
const runLevel = async (action: string) =>
  (await readInterventions(stack!, [fx.runP])).filter((row) => row.action === action && row.node_run_id === null);

/* ───────────────────────── ① run 级动作 ───────────────────────── */

test('R18-1 run 级动作：pause → resume → cancel 的确认、徽标与 PG 副作用三者对齐', async ({ page }) => {
  mark('R18-1 开始：run 级 pause / resume / cancel');
  await openZh(page);
  await page.goto(runUrl(fx.runP));
  expect(await runState(page)).toBe('created');
  await expect(page.getByTestId('orch-run-act-pause')).toBeEnabled();
  await expect(page.getByTestId('orch-run-act-resume')).toBeDisabled();
  await expect(page.getByTestId('orch-run-act-resume')).toHaveAttribute('title', ZH.disabled);
  record(ev, 'UI 门控（run=created）：暂停/取消可点，恢复置灰且 title 说明原因', true, { state: 'created' });

  const pauseStatus = await runAction(page, 'pause', ZH.effectPause);
  record(ev, 'API：POST /orchestration/runs/:id/pause → 200', pauseStatus === 200, { status: pauseStatus });
  await expect(page.getByTestId('orch-run-actions')).toHaveAttribute('data-run-state', 'paused', { timeout: 25_000 });
  await expect(page.getByTestId('orch-run-node-create-open')).toBeVisible();
  await expect(page.locator('[data-testid="orch-run-item"]').first()).toContainText(ZH.paused);
  const pausedTexts = await nodeRunTexts(page);
  expect(pausedTexts).toHaveLength(2);
  for (const text of pausedTexts) expect(text).toContain(ZH.blocked);
  const pausedRun = await readRun(stack!, fx.runP);
  const pausedNodes = await readNodeRuns(stack!, fx.runP);
  const pausedLeases = await countLease(stack!, fx.nodeRunP.a);
  record(
    ev,
    'PG：pause 后 run=paused、两个在途节点都落 blocked、根节点租约被释放、只写 1 条 run 级干预行',
    pausedRun?.state === 'paused' &&
      pausedRun.finished === null &&
      pausedRun.graphEnd === 0 &&
      pausedNodes.length === 2 &&
      pausedNodes.every((row) => row.state === 'blocked') &&
      pausedLeases === 0 &&
      (await runLevel('pause')).length === 1 &&
      (await nodeLevel('pause')).length === 0,
    { run: pausedRun, nodes: pausedNodes, leasesA: pausedLeases, interventions: await readInterventions(stack!, [fx.runP]) },
  );
  await shot(RUN_DIR, page, ev, 'r18-01-run-paused');

  const resumeStatus = await runAction(page, 'resume', ZH.effectResume);
  record(ev, 'API：POST /orchestration/runs/:id/resume → 200', resumeStatus === 200, { status: resumeStatus });
  await expect(page.getByTestId('orch-run-actions')).toHaveAttribute('data-run-state', 'running', { timeout: 25_000 });
  await expect(page.locator('[data-testid="orch-run-item"]').first()).toContainText(ZH.running);
  const resumedTexts = await nodeRunTexts(page);
  expect(resumedTexts).toHaveLength(2);
  for (const text of resumedTexts) expect(text).toContain(ZH.queued);
  const resumedRun = await readRun(stack!, fx.runP);
  const resumedNodes = await readNodeRuns(stack!, fx.runP);
  record(
    ev,
    'PG：resume 后 run=running、两个节点回 queued 且各自重新持有租约、干预行 = run 级 1 + 节点级 2',
    resumedRun?.state === 'running' &&
      resumedRun.finished === null &&
      resumedRun.graphEnd === 0 &&
      resumedNodes.length === 2 &&
      resumedNodes.every((row) => row.state === 'queued' && Number(row.leases) === 1) &&
      (await runLevel('resume')).length === 1 &&
      (await nodeLevel('resume')).length === 2,
    {
      run: resumedRun,
      nodes: resumedNodes,
      runLevelResume: await runLevel('resume'),
      nodeLevelResume: await nodeLevel('resume'),
    },
  );

  // 夹具卫生：真栈 admin-api 自带 dispatch cron（每分钟扫 queued）。合成实例没有执行器，
  // 被派发会立刻落 failed，与下一拍「run 级 cancel」抢跑。清空 assigned_employee_id 后
  // 派发按 employee_missing 跳过；被验收的 cancel 语义不看该列。
  const cleared = await dbCount(
    stack!,
    'WITH u AS (UPDATE "orchestration_node_run" SET "assigned_employee_id" = NULL WHERE "run_id" = $1::uuid RETURNING 1) SELECT count(*)::int AS "n" FROM u',
    [fx.runP],
  );
  record(ev, '夹具卫生：清空 run P 两个实例的 assigned_employee_id，避免 dispatch cron 抢跑', cleared === 2, { cleared });

  const cancelStatus = await runAction(page, 'cancel', ZH.effectCancel);
  record(ev, 'API：POST /orchestration/runs/:id/cancel → 200', cancelStatus === 200, { status: cancelStatus });
  await expect(page.getByTestId('orch-run-actions')).toHaveAttribute('data-run-state', 'cancelled', { timeout: 25_000 });
  await expect(page.getByTestId('orch-run-node-create-open')).toHaveCount(0);
  await expect(page.locator('[data-testid="orch-run-item"]').first()).toContainText(ZH.cancelled);
  const cancelledTexts = await nodeRunTexts(page);
  expect(cancelledTexts).toHaveLength(2);
  for (const text of cancelledTexts) expect(text).toContain(ZH.cancelled);
  for (const action of ['pause', 'resume', 'cancel'] as const) {
    await expect(page.getByTestId('orch-run-act-' + action)).toBeDisabled();
  }
  const cancelledRun = await readRun(stack!, fx.runP);
  const cancelledNodes = await readNodeRuns(stack!, fx.runP);
  const reservedAfter = await readReserved(stack!, fx.allocRunP);
  record(
    ev,
    'PG：cancel 后 run=cancelled、有完成时刻且仅一条 graph.end、两个节点 cancelled、租约全释放、run 预算 reserved 归零、只多 1 条 run 级干预行',
    cancelledRun?.state === 'cancelled' &&
      !!cancelledRun?.finished &&
      cancelledRun.graphEnd === 1 &&
      cancelledNodes.length === 2 &&
      cancelledNodes.every((row) => row.state === 'cancelled' && Number(row.leases) === 0) &&
      (reservedAfter?.reserved ?? -1) === 0 &&
      (await runLevel('cancel')).length === 1,
    { run: cancelledRun, nodes: cancelledNodes, reserved: reservedAfter },
  );
  await shot(RUN_DIR, page, ev, 'r18-02-run-cancelled');

  // 反假绿 fail-closed：恒真模式下必须留下一条 FAIL 并让退出码非零。
  if (TAUTOLOGY_PROBE) {
    writeJson(RUN_DIR, 'anti-false-green.json', {
      at: new Date().toISOString(),
      mode: FALSE_GREEN_ENV,
      changedAssertion: 'cancel 后两个节点 cancelled 且 reserved 归零',
      expected: 'RED（非零退出）',
      observed: 'RED（恒真模式下强制 FAIL）',
    });
    record(ev, '反假绿 fail-closed：恒真模式下必须非零退出', false, { mode: FALSE_GREEN_ENV });
  }
});

/* ───────────────────────── ② 成本只读报表 ───────────────────────── */

async function openCostReport(page: Page): Promise<void> {
  await page.goto(stack!.webUrl + '/employee-cost-report');
  await expect(page.getByTestId('employee-cost-report-page')).toBeVisible({ timeout: 25_000 });
  // 汇总和列表由两个并发请求填充，分别等到金额渲染再读取正文。
  await expect(page.getByTestId('cost-summary-total')).toContainText('20.0000');
  const table = page.getByTestId('cost-event-table');
  await expect(table).toContainText('12.5000');
  await expect(table).toContainText('7.5000');
}

test('R18-2 成本报表：run 层级 RU 事件在汇总卡与列表上如实展示（API / PG / UI 三方对账）', async ({ page, request, browser }) => {
  mark('R18-2 开始：成本报表');
  const list = await apiCall<{ data?: Json[]; total?: number }>(
    stack!,
    request,
    'GET',
    '/employee-cost-events?scope=run&scopeId=' + fx.runE,
    token,
  );
  const summary = await apiCall<Json>(stack!, request, 'GET', '/employee-cost-events/summary?scope=run&scopeId=' + fx.runE, token);
  const dbRows = await dbCount(stack!, 'SELECT count(*)::int AS "n" FROM "employee_cost_event" WHERE "scope_id" = $1::uuid', [fx.runE]);
  const totalRu = Number(summary.body?.totalRu ?? -1);
  record(
    ev,
    'API/PG：run 层级 2 条事件、总额 20.0000（列表 total、汇总 totalRu、PG count 三处一致）',
    Number(list.body?.total ?? -1) === 2 &&
      (list.body?.data ?? []).length === 2 &&
      dbRows === 2 &&
      Math.abs(totalRu - 20) < 1e-9 &&
      Number(summary.body?.count) === 2,
    { listTotal: list.body?.total, rows: (list.body?.data ?? []).length, dbRows, summary: summary.body },
  );

  await openZh(page);
  await openCostReport(page);
  const totalText = (await page.getByTestId('cost-summary-total').innerText()).replace(/\s+/g, ' ');
  const countText = (await page.getByTestId('cost-summary-count').innerText()).replace(/\s+/g, ' ');
  const scopeText = (await page.getByTestId('cost-summary-by-scope').innerText()).replace(/\s+/g, ' ');
  record(
    ev,
    'UI（zh）：汇总卡显示总 RU 20.0000、事件条数 2、按层级出现「运行 20.0000」',
    totalText.includes('20.0000') &&
      /(^|\D)2(\D|$)/.test(countText) &&
      scopeText.includes('运行') &&
      scopeText.includes('20.0000'),
    { totalText, countText, scopeText },
  );
  // antd 6 的 Table 在 tbody 里也渲染一行表头（滚动/度量用），只保留真正的数据行。
  const rowTexts = (
    await page.locator('[data-testid="cost-event-table"] tbody tr').evaluateAll((els) =>
      els.map((el) => (el.textContent ?? '').replace(/\s+/g, ' ').trim()),
    )
  ).filter((text) => text.includes('运行'));
  record(
    ev,
    'UI（zh）：列表 2 行，金额逐行显示 12.5000 / 7.5000，层级标签为「运行」',
    rowTexts.length === 2 &&
      rowTexts.some((text) => text.includes('12.5000') && text.includes('运行')) &&
      rowTexts.some((text) => text.includes('7.5000') && text.includes('运行')),
    { rowTexts },
  );
  await shot(RUN_DIR, page, ev, 'r18-03-cost-report-zh');

  const enContext = await browser.newContext({ locale: 'en-US', viewport: { width: 1440, height: 900 } });
  try {
    const enPage = await enContext.newPage();
    enPage.setDefaultTimeout(25_000);
    await browserLoginAs(enPage, stack!, ev, 'admin', stack!.adminPassword, /^(admin|ADMIN)$/, 'en');
    await openCostReport(enPage);
    const enBody = (await enPage.locator('body').innerText()).replace(/\s+/g, ' ');
    record(
      ev,
      'i18n（en）：成本页显示 "Total RU"、金额与条目同一批数字，且页面无 CJK 泄漏',
      enBody.includes(EN.totalRu) && enBody.includes('20.0000') && enBody.includes('12.5000') && !CJK.test(enBody),
      { head: enBody.slice(0, 600) },
    );
    await shot(RUN_DIR, enPage, ev, 'r18-04-cost-report-en');
  } finally {
    await enContext.close();
  }
});

/* ───────────────────────── ③ 升级待处置闭环 ───────────────────────── */

test('R18-3 升级待处置：面板 → 深链行内接管 → 抽屉取消/恢复 → 状态/计数/只读端点同步（zh/en 成对）', async ({ page, browser }) => {
  mark('R18-3 开始：升级待处置');
  const expectedKeys = [fx.nodeKeys.e1, fx.nodeKeys.e2, fx.nodeKeys.e3].sort();

  await openZh(page);
  await page.goto(listUrl());
  const zhTotal = await panelTotal(page);
  record(ev, 'UI（zh）：待处置面板可见，计数文案为「共 3 个节点待处置」', zhTotal.includes('共 3 个节点待处置'), { zhTotal });
  const keysBefore = await panelNodeKeys(page);
  record(ev, 'UI（zh）：面板列出三个 escalated 节点，节点名与造数一致', JSON.stringify(keysBefore) === JSON.stringify(expectedKeys), {
    keysBefore,
    expectedKeys,
  });

  // 按造数的节点名点击，不依赖同批升级节点的排列顺序。
  const deepLink = runUrl(fx.runE) + '?nodeRunId=' + fx.nodeRunE.takeover;
  await page.getByTestId('orch-escalation-open').filter({ hasText: fx.nodeKeys.e1 }).click();
  await expect(page).toHaveURL(deepLink, { timeout: 20_000 });
  const highlighted = page.locator('[data-testid="orch-run-node"][data-highlighted="true"]');
  await expect(highlighted).toBeVisible({ timeout: 20_000 });
  await expect(highlighted).toHaveAttribute('data-node-run-id', fx.nodeRunE.takeover);
  await expect(highlighted).toContainText(ZH.escalated);
  await expect(page.getByTestId('orch-intervention-actions')).toHaveCount(1);
  await expect(highlighted.getByTestId('orch-act-takeover')).toBeEnabled();
  const order = await highlighted.locator('[data-testid^="orch-act-"]').evaluateAll((els) => els.map((el) => el.getAttribute('data-testid')));
  record(
    ev,
    'UI：面板深链高亮目标实例，仅目标行依次提供 takeover/cancel/resume',
    JSON.stringify(order) === JSON.stringify(['orch-act-takeover', 'orch-act-cancel', 'orch-act-resume']),
    { url: page.url(), nodeRunId: fx.nodeRunE.takeover, order },
  );
  await shot(RUN_DIR, page, ev, 'r18-05-pending-deeplink-runpage');

  // i18n 成对：en 下同一面板与抽屉
  const enContext = await browser.newContext({ locale: 'en-US', viewport: { width: 1440, height: 900 } });
  try {
    const enPage = await enContext.newPage();
    enPage.setDefaultTimeout(25_000);
    await browserLoginAs(enPage, stack!, ev, 'admin', stack!.adminPassword, /^(admin|ADMIN)$/, 'en');
    await enPage.goto(listUrl());
    const enTotal = (await enPage.getByTestId('orch-escalation-pending-total').innerText()).replace(/\s+/g, ' ');
    const enPanelBody = (await enPage.getByTestId('orch-escalation-pending').innerText()).replace(/\s+/g, ' ');
    await enPage.goto(graphUrl(fx.runE));
    await enPage.locator('[data-testid="orch-node"][data-node-key="' + fx.nodeKeys.e1 + '"]').click();
    const drawer = enPage.getByTestId('orch-node-drawer');
    await expect(drawer).toBeVisible({ timeout: 20_000 });
    const enDrawer = (await drawer.innerText()).replace(/\s+/g, ' ');
    record(
      ev,
      'i18n（en）：面板计数与抽屉三动作全为英文且无 CJK 泄漏',
      enTotal.includes(EN.panelTotal) &&
        !CJK.test(enPanelBody) &&
        enDrawer.includes(EN.takeover) &&
        enDrawer.includes(EN.cancelNode) &&
        enDrawer.includes(EN.resumeNode) &&
        !CJK.test(enDrawer),
      { enTotal, drawerHead: enDrawer.slice(0, 600) },
    );
    await shot(RUN_DIR, enPage, ev, 'r18-06-escalation-en');
  } finally {
    await enContext.close();
  }

  // 处置一：留在原深链，从高亮行直接接管，不借道图详情。
  await dispose(page, fx.nodeRunE.takeover, 'takeover', ZH.escalationTakeoverEffect, highlighted);
  await expect(highlighted).toContainText(ZH.takenOver, { timeout: 25_000 });
  await expect(highlighted).toHaveAttribute('data-node-run-id', fx.nodeRunE.takeover);
  await expect(highlighted.getByTestId('orch-intervention-actions')).toHaveCount(0);
  await expect(page.getByTestId('orch-takeover-unavailable')).toBeVisible();
  await expect(page).toHaveURL(deepLink);
  const takeoverFacts = await readNodeRuns(stack!, fx.runE);
  const audits = await readInterventions(stack!, [fx.runE]);
  const spans = await readDispositionSpans(stack!, [fx.traceE]);
  record(
    ev,
    'UI/PG：深链目标行显示「已接管」且动作消失；租约释放、唯一干预行 escalated→taken_over、span 记录 escalation_disposed',
    takeoverFacts.some((row) => row.id === fx.nodeRunE.takeover && row.state === 'taken_over' && row.leases === 0) &&
      audits.length === 1 && audits[0].node_run_id === fx.nodeRunE.takeover && audits[0].action === 'takeover' &&
      audits[0].before === 'escalated' && audits[0].after === 'taken_over' &&
      spans.length === 1 && spans[0].kind === 'intervention' && spans[0].action === 'takeover',
    { url: page.url(), nodes: takeoverFacts, audits, spans },
  );
  await shot(RUN_DIR, page, ev, 'r18-07-takeover');

  await page.getByTestId('orch-run-back').click();
  await expect(page).toHaveURL(listUrl());
  await expect(page.getByTestId('orch-escalation-pending-total')).toContainText('共 2 个节点待处置', { timeout: 20_000 });
  const remainingKeys = await panelNodeKeys(page);
  record(ev, 'UI：回到图列表，待处置计数 3 → 2，仅余取消和恢复目标',
    JSON.stringify(remainingKeys) === JSON.stringify([fx.nodeKeys.e2, fx.nodeKeys.e3].sort()),
    { total: await panelTotal(page), remainingKeys });

  // 处置二：cancel（预算切片应真被退回）
  await openDrawer(page, fx.nodeKeys.e2);
  const reservedBefore = await readReserved(stack!, fx.allocRunE);
  await dispose(page, fx.nodeRunE.cancel, 'cancel', ZH.escalationCancelEffect);
  await expect(page.getByTestId('orch-node-runs')).toContainText(ZH.cancelled, { timeout: 25_000 });
  await expect(page.getByTestId('orch-node-drawer').getByTestId('orch-intervention-readonly')).toContainText(ZH.readonly);
  const reservedAfter = await readReserved(stack!, fx.allocRunE);
  record(
    ev,
    'UI/PG：cancel → 抽屉显示「已取消」；state=cancelled、租约释放、run 预算 reserved 下降 5 RU、干预行 escalated→cancelled',
    (await readNodeRuns(stack!, fx.runE)).some((row) => row.id === fx.nodeRunE.cancel && row.state === 'cancelled') &&
      (await countLease(stack!, fx.nodeRunE.cancel)) === 0 &&
      (reservedAfter?.reserved ?? 0) === (reservedBefore?.reserved ?? 0) - 5 &&
      (await readInterventions(stack!, [fx.runE])).some((row) => row.action === 'cancel' && row.before === 'escalated' && row.after === 'cancelled'),
    { reservedBefore, reservedAfter },
  );

  await page.goto(listUrl());
  await expect(page.getByTestId('orch-escalation-pending-total')).toContainText('共 1 个节点待处置', { timeout: 20_000 });
  record(ev, 'UI：待处置计数 2 → 1', true, { total: await panelTotal(page) });

  // 处置三：resume（判定安全后回队列，SLA 重计时 + 换发新 token）
  await openDrawer(page, fx.nodeKeys.e3);
  await dispose(page, fx.nodeRunE.resume, 'resume', ZH.escalationResumeEffect);
  await expect(page.getByTestId('orch-node-runs')).toContainText(ZH.queued, { timeout: 25_000 });
  const resumeRow = (await readNodeRuns(stack!, fx.runE)).find((row) => row.id === fx.nodeRunE.resume);
  const newLease = await dbCount(
    stack!,
    'SELECT count(*)::int AS "n" FROM "resource_lease" WHERE "resource_key" = $1 AND "fencing_token" <> 7',
    ['node:' + fx.nodeRunE.resume],
  );
  record(
    ev,
    'UI/PG：resume → 抽屉显示「已入队」；state=queued、sla_at 清空、租约换发新 token、干预行 escalated→queued',
    resumeRow?.state === 'queued' &&
      resumeRow?.sla_at === null &&
      newLease === 1 &&
      (await readInterventions(stack!, [fx.runE])).some((row) => row.action === 'resume' && row.before === 'escalated' && row.after === 'queued'),
    { resumeRow, newLease },
  );

  // 必须等列表的真实只读响应，避免把加载期间尚未挂载的面板判为「归零」。
  const [pending] = await Promise.all([
    page.waitForResponse((r) => r.request().method() === 'GET' && new URL(r.url()).pathname === '/api/orchestration/escalations/pending' && r.status() === 200),
    page.goto(listUrl()),
  ]);
  const result = await pending.json();
  const total = result.data?.total ?? result.total;
  await expect(page.getByTestId('orch-escalation-pending')).toHaveCount(0, { timeout: 20_000 });
  await expect(page.getByTestId('orch-escalation-pending-error')).toHaveCount(0);
  const remaining = await dbCount(
    stack!,
    'SELECT count(*)::int AS "n" FROM "orchestration_node_run" WHERE "run_id" = $1::uuid AND "state" = \'escalated\'',
    [fx.runE],
  );
  record(ev, 'UI/API/PG：三个节点处置完毕后面板消失，只读端点与 escalated 行归零', total === 0 && remaining === 0, { total, remaining });
  await shot(RUN_DIR, page, ev, 'r18-08-all-disposed');
});
