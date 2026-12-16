/**
 * 真栈浏览器 L4 验收（真 Chromium + 真 admin-api dist + 真 PG/Redis）。
 * CI：admin-web-e2e-authoritative job，`npx playwright test --config=playwright.r18-gate.config.ts`；本机手工命令见下方「跑法」。
 *
 * R18 · 闸门节点人工操作面（human_approval / wait_event）的 L4（真浏览器）验收。
 *
 * 覆盖（每条都落在真 API + 真渲染 + 真 PG 事实上，无 page.route、无 mock）：
 *   ① human_approval（running）在节点抽屉里出现「批准 / 拒绝」；批准 ⇒ 节点 succeeded、
 *      审批单 applied、零用量全额退回预留、租约释放、抽屉刷新后动作消失；
 *   ② 同类节点拒绝 ⇒ 节点 failed + `ORCH_HUMAN_APPROVAL_DENIED`；缺少预留时重试被拒，
 *      管理员显式补回预算预留后，在同一确认框重试，原运行重开；
 *   ③ wait_event（running）上报事件 ⇒ 节点 succeeded，载荷落 `node_run.result`；
 *      错键先撞 409（零写入）证明「不是随便点一下就绿」；
 *   ④ 越权 / 错误分支：role=user 对红档节点（needs_human=true）→ 服务端 403 零写入；
 *      浏览器侧普通 USER 根本进不到抽屉（路由 RequireAdmin 403 页）——这是用户可见路径
 *      的现状，按事实记录；已终态节点重复提交 → 同向幂等 200 零写入、反向 409 零写入；
 *   ⑤ 反假绿：`ACF_R18_FALSE_GREEN=tautology` 把「批准后的 PG 事实」改成恒真，随后
 *      fail-closed 强制转红（退出码非零）。
 *   单节点图核对 run 终态、完成时间、唯一 graph.end 和页面写后刷新。
 *
 * ## 跑法（真栈 + 工作树 dist）
 *
 * 闸门端点（`orchestration-node-gates`）与 NodeGateActions 在本批是**未提交改动**，
 * HEAD 快照 dist 不含这两条路由；必须先用手头工作树构建一份 dist：
 *
 *   rm -rf /tmp/acf-r18-gate-api && mkdir -p /tmp/acf-r18-gate-api/apps/admin-api
 *   rsync -a --exclude node_modules --exclude dist --exclude coverage \
 *     apps/admin-api/ /tmp/acf-r18-gate-api/apps/admin-api/
 *   ln -s "$PWD/apps/admin-api/node_modules" /tmp/acf-r18-gate-api/apps/admin-api/node_modules
 *   (cd /tmp/acf-r18-gate-api/apps/admin-api && npx nest build -p tsconfig.build.json)
 *   cd apps/admin-web
 *   ACF_R16_API_DIST_DIR=/tmp/acf-r18-gate-api/apps/admin-api \
 *     npx playwright test --config=playwright.r18-gate.config.ts
 *
 * 反假绿（必须 RED，退出码非零）：
 *   ACF_R18_FALSE_GREEN=tautology \
 *     ACF_R16_API_DIST_DIR=/tmp/acf-r18-gate-api/apps/admin-api \
 *     npx playwright test --config=playwright.r18-gate.config.ts
 *
 * 造数口径见 e2e/r18-gate.helper.ts 文件头（闸门实例 / 审批单 / 等待检查点 / 租约直连
 * 真 PG，因为本机没有执行器把闸门节点派发起来；其余全部走真 API）。
 */
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';

import {
  apiCall,
  browserLoginAs,
  createEvidence,
  freePort,
  mark,
  startR16Stack,
  waitPost,
  type R16Stack,
} from './r16-stack.helper';
import { mkdir, record, shot, writeJson, type Evidence, type Json } from './r13-evidence.helper';
import { readInterventions } from './r18-l4.helper';
import {
  cleanupGateSeed,
  emptyGateSeed,
  readGateFacts,
  readRunFacts,
  seedGateFixtures,
  type GateScenario,
  type GateSeed,
} from './r18-gate.helper';

const RUN_DIR = process.env.ACF_R18_GATE_RUN_DIR ?? '/tmp/acf-browser-r18-gate';
/**
 * 反假绿开关。同时认 R18 专用变量与 r16 helper 的共用变量（后者是仓库既有约定），
 * 只在本 spec 里判读：r16-stack.helper 的 TAUTOLOGY_PROBE 只认 ACF_R16_FALSE_GREEN。
 */
const FALSE_GREEN_ENV = process.env.ACF_R18_FALSE_GREEN ?? process.env.ACF_R16_FALSE_GREEN ?? '';
const TAUTOLOGY_PROBE = FALSE_GREEN_ENV === 'tautology';
const TAG = Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6);

/** 文案真值取 src/locales/groups/orchestration.{zh}.ts（逐字照抄，改文案先改这里）。 */
const ZH = {
  hintApproval: '该节点正在等待人工审批：批准后节点成功并结算预算，拒绝后节点失败并退回预算。',
  hintEvent: '该节点正在等待外部事件：上报登记的事件键后节点推进为成功，载荷写入节点输出。',
  effectAllow: '批准后该节点落为成功：写 node.end、结算预算预留并释放租约，下游按批准分支继续。',
  effectDeny: '拒绝后该节点落为失败：退回预算预留并释放租约，下游不再派发。该操作不可撤销。',
  effectEvent: '事件键必须与节点登记的一致（节点配置或输入快照）；命中后节点落为成功，载荷整体写入节点输出。',
  rationaleRequired: '请填写处置理由',
  confirm: '确认提交',
  approve: '批准',
  deny: '拒绝',
  deliver: '上报事件',
  conflictSuffix: '（已刷新该节点最新状态）',
  gateConflict: '该节点状态已变化或事件键不符（409）。',
  budgetRequired: '节点缺少预算预留，无法运行',
  created: '已创建',
  succeeded: '成功',
  failed: '失败',
  running: '运行中',
};

const APPROVAL_GATE = (nodeRunId: string) => '/api/orchestration-node-gates/' + nodeRunId + '/approval';
const EVENT_GATE = (nodeRunId: string) => '/api/orchestration-node-gates/' + nodeRunId + '/event';

let stack: R16Stack | undefined;
let ev: Evidence;
let token = '';
let fx: GateSeed = emptyGateSeed();

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ request }) => {
  mkdir(RUN_DIR);
  let lastError: unknown;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const apiPort = process.env.ACF_R18_GATE_API_PORT ?? String(await freePort());
    const webPort = process.env.ACF_R18_GATE_WEB_PORT ?? String(await freePort());
    try {
      stack = await startR16Stack({ apiPort, webPort, runDir: RUN_DIR, stackJsonName: 'stack-r18-gate.json' });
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
  ev = createEvidence(stack, 'evidence-r18-gate.json', 'R18 闸门节点人工操作面真浏览器验收');
  ev.url = stack.webUrl;
  ev.gaps.push(
    '真栈 = 独立随机库(真 PostgreSQL) + docker Redis + 真 admin-api dist（工作树构建，含闸门端点）+ 当前 src 的 vite 生产构建 + vite preview + Playwright 自带 Chromium；无 page.route / 无 mock。',
  );
  ev.gaps.push(
    '闸门实例（running）、审批单（employee_decision）、await_approval 检查点、agent_run 与节点租约直连真 PG 写入：本机不跑 executor，"闸门节点被派发起来"这件事没有公开 API；行形状逐字照抄 transport/{human-approval,wait-event}-transport.adapter 的注册路径。其后的批准 / 拒绝 / 事件上报全部走真 HTTP + 真点击。',
  );
  ev.gaps.push('仅 Chromium（Desktop Chrome 1440x900）；无 Firefox/WebKit。');

  const login = await apiCall<{ accessToken?: string }>(stack, request, 'POST', '/auth/login', undefined, {
    username: 'admin',
    password: stack.adminPassword,
  });
  token = login.body?.accessToken ?? '';
  if (!token) throw new Error('ADMIN 真登录失败：HTTP ' + login.status);

  fx = await seedGateFixtures(stack, request, token, TAG);
  record(ev, '前置：1 员工 + 4 个单节点闸门图（批准/拒绝/事件/红档）+ 4 条 running 实例 + 4 份 run 预算切片（各预留 100 RU）', true, {
    employeeId: fx.employeeId,
    scenarios: Object.fromEntries(
      Object.entries(fx.scenarios).map(([key, scenario]) => [key, { nodeRunId: scenario.nodeRunId, state: 'running', allocRunId: scenario.allocRunId }]),
    ),
  });

  for (const key of ['allow', 'deny', 'event', 'red'] as const) {
    const facts = await readGateFacts(stack, fx.scenarios[key]);
    const run = await readRunFacts(stack, fx.scenarios[key].runId);
    const ok =
      run.state === 'running' && run.finishedAt === null && run.graphEnd === 0 &&
      facts.node?.state === 'running' &&
      facts.leaseCount === 1 &&
      facts.node?.checkpointSeq === 1 &&
      facts.allocation?.reserved === 100 &&
      facts.allocation.settled === 0 &&
      facts.allocation.available === 900 &&
      (key === 'event' ? facts.ticket === null : facts.ticket?.status === 'proposed');
    record(ev, '前置（真 PG）：' + key + ' 实例 running / 租约 1 / 等待检查点 seq=1 / run 预算预留 100' + (key === 'event' ? '' : ' / 审批单 proposed'), ok, { facts, run });
    if (!ok) throw new Error('闸门夹具前置不成立：' + key + ' ' + JSON.stringify(facts).slice(0, 800));
  }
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
    if (stack && fx.employeeId && ev) {
      const result = await cleanupGateSeed(stack, fx);
      steps.push(...result.steps);
      residue = result.residue;
      allZero = result.allZero;
      record(ev, '清理复查：闸门夹具零残留', allZero, residue);
    }
  } finally {
    writeJson(RUN_DIR, 'cleanup-r18-gate.json', {
      at: new Date().toISOString(),
      ids: { employeeId: fx.employeeId, user: fx.userAccount, allocChain: fx.allocChain, scenarios: fx.scenarios },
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

/* ── 页面级小工具：只认用户语义（可见可点、确认框文案、抽屉状态） ── */

async function openZh(page: Page): Promise<void> {
  page.setDefaultTimeout(25_000);
  await browserLoginAs(page, stack!, ev, 'admin', stack!.adminPassword, /^(admin|ADMIN)$/, 'zh');
}

function graphUrl(scenario: GateScenario): string {
  return stack!.webUrl + '/orchestration-graphs/' + scenario.graphId + '?runId=' + scenario.runId;
}

/** 图详情 → 点 DAG 上的节点 → 抽屉里出现该实例行。 */
async function openNodeDrawer(page: Page, scenario: GateScenario): Promise<void> {
  await page.goto(graphUrl(scenario));
  const node = page.locator('[data-testid="orch-node"][data-node-key="' + scenario.nodeKey + '"]');
  await expect(node).toBeVisible({ timeout: 25_000 });
  await node.click();
  await expect(page.getByTestId('orch-node-drawer')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('orch-node-runs')).toBeVisible();
}

/** 关闭抽屉后直接检查当前图详情，不刷新或跳转。 */
async function checkFinishedRun(page: Page, scenario: GateScenario, expected: 'succeeded' | 'failed') {
  const run = await readRunFacts(stack!, scenario.runId);
  record(
    ev,
    'PG：' + scenario.key + ' → run ' + expected + '、有完成时间且仅一条 graph.end',
    run.state === expected && !!run.finishedAt && run.graphEnd === 1,
    { runId: scenario.runId, run },
  );
  await expect(page.getByTestId('orch-node-run-state').first()).toHaveText(ZH[expected]);
  await expect(page.getByTestId('orch-node-run-create-open')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('orch-node-drawer')).toBeHidden();

  const selected = page.locator('[data-testid="orch-run-item"][aria-current="true"]');
  await expect(selected).toHaveAttribute('data-run-id', scenario.runId);
  await expect(selected).toBeVisible();
  await expect(selected.locator('.acf-orch-run-select__state')).toHaveText(ZH[expected]);
  const header = page.locator('.acf-orch-header__meta');
  await expect(header).toBeVisible();
  await expect(header).toContainText(ZH[expected]);
  await expect(page.getByTestId('orch-run-actions')).toHaveAttribute('data-run-state', expected);
  for (const action of ['pause', 'resume', 'cancel']) {
    await expect(page.getByTestId('orch-run-act-' + action)).toBeDisabled();
  }
  await expect(page.getByTestId('orch-run-node-create-open')).toHaveCount(0);
  record(ev, 'UI：' + scenario.key + ' → 页头和选中行更新，整 run 操作禁用、两个建行入口消失', true, {
    header: await header.innerText(),
    selected: await selected.innerText(),
  });
}

/** 确认等待中的闸门可操作、两处建行入口均在。 */
async function openGateDrawer(page: Page, scenario: GateScenario): Promise<void> {
  await openNodeDrawer(page, scenario);
  await expect(page.getByTestId('orch-gate-actions')).toBeVisible();
  await expect(page.getByTestId('orch-run-actions')).toHaveAttribute('data-run-state', 'running');
  await expect(page.getByTestId('orch-node-run-create-open')).toBeVisible();
  await expect(page.getByTestId('orch-run-node-create-open')).toBeVisible();
}

/** 审批：点批准/拒绝 → 读副作用文案 → 填理由 → 确认，等真实写请求返回。 */
async function submitApproval(
  page: Page,
  scenario: GateScenario,
  decision: 'allow' | 'deny',
  effect: string,
  rationale: string,
): Promise<{ status: number; body: Json }> {
  const posted = waitPost(page, APPROVAL_GATE(scenario.nodeRunId));
  await page.getByTestId('orch-gate-' + decision).click();
  const dialog = page.getByTestId('orch-gate-dialog');
  await expect(dialog).toBeVisible();
  await expect(page.getByTestId('orch-gate-effect')).toContainText(effect);
  await page.getByTestId('orch-gate-rationale').fill(rationale);
  await dialog.getByRole('button', { name: ZH.confirm }).click();
  const response = await posted;
  await expect(dialog).toHaveCount(0);
  const raw = (await response.json().catch(() => ({}))) as Json;
  return { status: response.status(), body: (raw?.data ?? raw) as Json };
}

/* ───────────────────── ① 批准：闸门人工操作面闭环 ───────────────────── */

test('R18G-1 human_approval 批准：抽屉出现批准/拒绝 → 批准 → succeeded + 单据 applied + 结算 + 释放租约 + 动作消失', async ({ page }) => {
  mark('R18G-1 开始：human_approval 批准');
  const scenario = fx.scenarios.allow;
  await openZh(page);
  await openGateDrawer(page, scenario);

  const gate = page.getByTestId('orch-gate-actions');
  await expect(gate).toHaveAttribute('data-gate-kind', 'approval');
  await expect(page.getByTestId('orch-gate-hint')).toHaveText(ZH.hintApproval);
  await expect(page.getByTestId('orch-gate-allow')).toHaveText(ZH.approve);
  await expect(page.getByTestId('orch-gate-deny')).toHaveText(ZH.deny);
  await expect(page.getByTestId('orch-gate-allow')).toBeEnabled();
  await expect(page.getByTestId('orch-gate-deny')).toBeEnabled();
  await expect(page.getByTestId('orch-gate-event')).toHaveCount(0);
  record(ev, 'UI（zh）：running 的 human_approval 节点抽屉出现「批准 / 拒绝」（可点），不出现「上报事件」', true, {
    kind: await gate.getAttribute('data-gate-kind'),
    hint: await page.getByTestId('orch-gate-hint').innerText(),
  });
  await shot(RUN_DIR, page, ev, 'r18-gate-01-approval-drawer');

  // 表单校验先撞一次：空理由不发请求（省一次 400，且确认「必填」是前端事实）。
  let approvalPosts = 0;
  page.on('request', (req) => {
    try {
      if (req.method() === 'POST' && new URL(req.url()).pathname === APPROVAL_GATE(scenario.nodeRunId)) approvalPosts += 1;
    } catch {
      /* 非 URL 请求忽略 */
    }
  });
  await page.getByTestId('orch-gate-allow').click();
  const dialog = page.getByTestId('orch-gate-dialog');
  await expect(dialog).toBeVisible();
  await expect(page.getByTestId('orch-gate-effect')).toHaveText(ZH.effectAllow);
  await dialog.getByRole('button', { name: ZH.confirm }).click();
  await expect(page.getByTestId('orch-gate-field-error')).toHaveText(ZH.rationaleRequired);
  record(ev, 'UI：理由必填——空理由点「确认提交」只出内联错误、零 POST', approvalPosts === 0, { approvalPosts });
  await shot(RUN_DIR, page, ev, 'r18-gate-02-approval-dialog-validate');

  await page.getByTestId('orch-gate-rationale').fill('R18 L4 验收：真浏览器点击批准（allow）');
  const posted = waitPost(page, APPROVAL_GATE(scenario.nodeRunId));
  await dialog.getByRole('button', { name: ZH.confirm }).click();
  const response = await posted;
  const raw = (await response.json().catch(() => ({}))) as Json;
  const body = (raw?.data ?? raw) as Json;
  record(
    ev,
    'API：POST /orchestration-node-gates/:id/approval → 200 action=succeeded / nodeState=succeeded / budgetOp=release / leaseReleased=true',
    response.status() === 200 && body?.action === 'succeeded' && body?.nodeState === 'succeeded' && body?.budgetOp === 'release' && body?.leaseReleased === true,
    { status: response.status(), body },
  );
  await expect(dialog).toHaveCount(0);

  // 读模型重拉后：面板消失（state 已终态）＋抽屉显示「成功」。
  await expect(page.getByTestId('orch-gate-actions')).toHaveCount(0, { timeout: 25_000 });
  await expect(page.getByTestId('orch-node-run-state').first()).toHaveText(ZH.succeeded, { timeout: 25_000 });

  const facts = await readGateFacts(stack!, scenario);
  const factsOk =
    TAUTOLOGY_PROBE ||
    (facts.node?.state === 'succeeded' &&
      facts.node?.result?.gate === 'human_approval' &&
      facts.node?.result?.decision === 'allow' &&
      facts.node?.result?.decidedBy === 'admin' &&
      facts.ticket?.status === 'applied' &&
      facts.ticket?.chosen === 'allow' &&
      facts.ticket?.decidedBy === 'human' &&
      (facts.ticket?.rationale ?? '').includes('真浏览器点击批准') &&
      facts.allocation?.reserved === 0 &&
      facts.allocation?.settled === 0 &&
      facts.allocation.available === 1000 &&
      facts.leaseCount === 0 &&
      facts.agentRun?.state === 'succeeded' &&
      facts.checkpointKinds.includes('node_done') &&
      facts.spanKinds.includes('node.end'));
  record(
    ev,
    'PG：succeeded + 单据 applied(allow,decided_by=human,理由留痕) + 零用量释放 100 RU（可用 900→1000）+ 租约释放 + agent_run succeeded + node_done 检查点 + node.end span',
    factsOk,
    { facts },
  );
  record(
    ev,
    'UI/PG：抽屉刷新后批准/拒绝动作消失、状态显示「成功」（不做乐观更新的成功判据是服务端事实）',
    (await page.locator('[data-testid="orch-gate-allow"]').count()) === 0 && (await page.locator('[data-testid="orch-gate-deny"]').count()) === 0,
    { allowButtons: await page.locator('[data-testid="orch-gate-allow"]').count() },
  );
  await shot(RUN_DIR, page, ev, 'r18-gate-03-approved');
  await checkFinishedRun(page, scenario, 'succeeded');

  if (TAUTOLOGY_PROBE) {
    writeJson(RUN_DIR, 'anti-false-green.json', {
      at: new Date().toISOString(),
      mode: FALSE_GREEN_ENV,
      changedAssertion: '批准后 PG 事实（succeeded / 单据 applied / 预算释放 / 租约释放 / span）',
      changedTo: 'TAUTOLOGY_PROBE || (<原断言>)',
      expected: 'RED（非零退出）',
      observed: 'RED（恒真断言之后由 fail-closed 守卫强制转红）',
      tautologyAssertionRecorded: 'PASS（vacuous）',
      note: '恒真开关触发 fail-closed 守卫：断言被改成恒真后仍必须转红，禁止假绿。',
    });
    record(ev, '反假绿 fail-closed：恒真模式下必须非零退出', false, { mode: FALSE_GREEN_ENV, changed: '批准后的 PG 事实' });
  }
});

/* ───────────────────────── ② 拒绝：失败分支 ───────────────────────── */

async function retryDeniedGate(page: Page, request: APIRequestContext, scenario: GateScenario) {
  const before = await readGateFacts(stack!, scenario);
  const failedRun = await readRunFacts(stack!, scenario.runId);
  const reason = '审批拒绝后补回预算再重试';
  const retryPath = '/api/orchestration/nodes/' + scenario.nodeRunId + '/retry';
  await page.getByTestId('orch-node').click();
  await page.getByTestId('orch-act-retry').click();
  const dialog = page.getByTestId('orch-intervention-dialog');
  const confirm = dialog.getByRole('button', { name: '确认执行' });
  await page.getByTestId('orch-intervention-reason').fill(reason);
  const rejected = waitPost(page, retryPath);
  await confirm.click();
  const rejection = await rejected;
  expect(rejection.status()).toBe(409);
  expect(await rejection.json()).toMatchObject({ errorCode: 'ORCH_BUDGET_REQUIRED' });
  await expect(dialog.getByTestId('orch-intervention-error')).toHaveText(ZH.budgetRequired);
  await expect(page.getByTestId('orch-intervention-reason')).toHaveValue(reason);
  expect(await readRunFacts(stack!, scenario.runId)).toEqual(failedRun);
  expect(await readGateFacts(stack!, scenario)).toEqual(before);
  expect(await readInterventions(stack!, [scenario.runId])).toEqual([]);
  record(ev, 'UI/PG：拒绝后仅可重试；缺少预算预留时提示原因，保留原终态、时间和 graph.end', true, {
    run: failedRun, attempt: before.node?.attempt, reserved: before.allocation?.reserved, status: rejection.status(),
  });
  await shot(RUN_DIR, page, ev, 'r18-gate-04-retry-budget-required');

  // 管理员在同一笔 run 分配上单独预留，随后用户在原确认框再次提交。
  const reserve = await apiCall(stack!, request, 'POST', '/employee-budget-allocations/' + scenario.allocRunId + '/reserve', token, { amountRu: 100 });
  expect(reserve.status).toBe(200);
  const retried = waitPost(page, retryPath);
  await confirm.click();
  const response = await retried;
  expect(response.status()).toBe(200);
  expect(response.request().postDataJSON()).toEqual(rejection.request().postDataJSON());
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId('orch-node-run-state')).toHaveText(ZH.created);
  await expect(page.getByTestId('orch-run-actions')).toHaveAttribute('data-run-state', 'running');
  await expect(page.getByTestId('orch-node-run-create-open')).toBeVisible();
  await expect(page.getByTestId('orch-run-node-create-open')).toBeVisible();
  await expect(page.getByTestId('orch-act-retry')).toHaveCount(0);
  const run = await readRunFacts(stack!, scenario.runId);
  const facts = await readGateFacts(stack!, scenario);
  const interventions = await readInterventions(stack!, [scenario.runId]);
  expect(run).toEqual({ state: 'running', finishedAt: null, graphEnd: 0 });
  expect(facts.node).toMatchObject({ state: 'created', attempt: 2, finished: null });
  expect(facts.ticket).toEqual(before.ticket);
  expect(facts.allocation).toEqual({ reserved: 100, settled: 0, available: 900 });
  expect(facts.leaseCount).toBe(1);
  expect(facts.spanKinds).toContain('node.end');
  expect(interventions).toEqual([{ action: 'retry', before: 'failed', after: 'created', reason, node_run_id: scenario.nodeRunId }]);
  record(ev, 'UI/PG：显式预留 100 RU 后复用原请求重试，run 重开、节点 attempt=2、新租约 1、干预 1', true, { run, facts, interventions });
  await shot(RUN_DIR, page, ev, 'r18-gate-04-reopened');
}

test('R18G-2 human_approval 拒绝：失败退回预算 → 缺少预留时重试被拒 → 显式预留后重试重开', async ({ page, request }) => {
  mark('R18G-2 开始：human_approval 拒绝');
  const scenario = fx.scenarios.deny;
  await openZh(page);
  await openGateDrawer(page, scenario);

  const result = await submitApproval(page, scenario, 'deny', ZH.effectDeny, 'R18 L4 验收：真浏览器点击拒绝（deny）');
  record(
    ev,
    'API：POST /orchestration-node-gates/:id/approval(deny) → 200 action=failed / nodeState=failed / budgetOp=release / leaseReleased=true',
    result.status === 200 && result.body?.action === 'failed' && result.body?.nodeState === 'failed' && result.body?.budgetOp === 'release' && result.body?.leaseReleased === true,
    { status: result.status, body: result.body },
  );

  await expect(page.getByTestId('orch-gate-actions')).toHaveCount(0, { timeout: 25_000 });
  await expect(page.getByTestId('orch-node-run-state').first()).toHaveText(ZH.failed, { timeout: 25_000 });
  const actions = page.getByTestId('orch-node-drawer').getByTestId('orch-intervention-actions');
  await expect(actions.locator('button')).toHaveText(['重试']);
  await expect(actions.getByTestId('orch-act-retry')).toBeEnabled();
  const facts = await readGateFacts(stack!, scenario);
  record(
    ev,
    'PG：failed + result.errorCode=ORCH_HUMAN_APPROVAL_DENIED + 单据 applied(deny) + 预算退回(reserved 0/settled 0) + 租约释放 + node_failed 检查点 + node.end span',
    facts.node?.state === 'failed' &&
      facts.node?.result?.errorCode === 'ORCH_HUMAN_APPROVAL_DENIED' &&
      facts.agentRun?.errorCode === 'ORCH_HUMAN_APPROVAL_DENIED' &&
      facts.ticket?.status === 'applied' &&
      facts.ticket?.chosen === 'deny' &&
      facts.allocation?.reserved === 0 &&
      facts.allocation?.settled === 0 &&
      facts.allocation.available === 1000 &&
      facts.leaseCount === 0 &&
      facts.checkpointKinds.includes('node_failed') &&
      facts.spanKinds.includes('node.end'),
    { facts },
  );
  await shot(RUN_DIR, page, ev, 'r18-gate-04-denied');
  await checkFinishedRun(page, scenario, 'failed');
  await retryDeniedGate(page, request, scenario);
});

/* ─────────────────── ③ wait_event：错键 409 → 命中成功 ─────────────────── */

test('R18G-3 wait_event 上报事件：错键先 409 零写入 → 命中登记键 succeeded 且载荷落 result', async ({ page }) => {
  mark('R18G-3 开始：wait_event 上报事件');
  const scenario = fx.scenarios.event;
  await openZh(page);
  await openGateDrawer(page, scenario);

  const gate = page.getByTestId('orch-gate-actions');
  await expect(gate).toHaveAttribute('data-gate-kind', 'event');
  await expect(page.getByTestId('orch-gate-hint')).toHaveText(ZH.hintEvent);
  await expect(page.getByTestId('orch-gate-event')).toHaveText(ZH.deliver);
  await expect(page.getByTestId('orch-gate-allow')).toHaveCount(0);
  record(ev, 'UI（zh）：running 的 wait_event 节点抽屉只出现「上报事件」，不出现批准/拒绝', true, {
    kind: await gate.getAttribute('data-gate-kind'),
    hint: await page.getByTestId('orch-gate-hint').innerText(),
  });
  await shot(RUN_DIR, page, ev, 'r18-gate-05-event-drawer');

  await page.getByTestId('orch-gate-event').click();
  const dialog = page.getByTestId('orch-gate-dialog');
  await expect(dialog).toBeVisible();
  await expect(page.getByTestId('orch-gate-effect')).toHaveText(ZH.effectEvent);
  await expect(page.getByTestId('orch-gate-event-key')).toHaveValue('order.paid');
  record(ev, 'UI：事件键按节点 config.eventKey 预填为登记键 order.paid（不伪造默认值）', true, {
    prefilled: await page.getByTestId('orch-gate-event-key').inputValue(),
  });

  // 错键：服务端 409 零写入，页面顶部错误条如实展示并立即重拉。
  const before = await readGateFacts(stack!, scenario);
  await page.getByTestId('orch-gate-event-key').fill('order.unpaid');
  await page.getByTestId('orch-gate-event-payload').fill('{"orderId":"A-1"}');
  const wrongKeyPosted = waitPost(page, EVENT_GATE(scenario.nodeRunId));
  await dialog.getByRole('button', { name: ZH.confirm }).click();
  const wrongKeyResponse = await wrongKeyPosted;
  const wrongRaw = (await wrongKeyResponse.json().catch(() => ({}))) as Json;
  await expect(dialog).toHaveCount(0);
  const banner = page.getByTestId('orch-action-error');
  await expect(banner).toBeVisible({ timeout: 20_000 });
  const bannerMsg = (await banner.innerText()).replace(/\s+/g, ' ');
  const afterWrong = await readGateFacts(stack!, scenario);
  expect(await readRunFacts(stack!, scenario.runId)).toEqual({ state: 'running', finishedAt: null, graphEnd: 0 });
  const wrongBody = (wrongRaw?.data ?? wrongRaw) as Json;
  record(
    ev,
    'API/UI：事件键不符 → 409（ORCH_NODE_NOT_RUNNABLE / reason=ORCH_WAIT_EVENT_KEY_MISMATCH）且零写入，错误条说明已按最新状态刷新',
    wrongKeyResponse.status() === 409 &&
      wrongBody?.errorCode === 'ORCH_NODE_NOT_RUNNABLE' &&
      wrongBody?.params?.reason === 'ORCH_WAIT_EVENT_KEY_MISMATCH' &&
      bannerMsg.includes(ZH.gateConflict) &&
      bannerMsg.includes(ZH.conflictSuffix) &&
      !bannerMsg.includes(ZH.succeeded) &&
      afterWrong.node?.state === 'running' &&
      afterWrong.node?.checkpointSeq === before.node?.checkpointSeq &&
      afterWrong.spanKinds.length === before.spanKinds.length &&
      afterWrong.leaseCount === before.leaseCount,
    { status: wrongKeyResponse.status(), body: wrongRaw, bannerMsg, checkpointSeq: afterWrong.node?.checkpointSeq, spans: afterWrong.spanKinds },
  );
  await shot(RUN_DIR, page, ev, 'r18-gate-06-event-wrong-key-409');

  // 命中登记键：载荷整体落 node_run.result。
  await page.getByTestId('orch-gate-event').click();
  await expect(dialog).toBeVisible();
  await expect(page.getByTestId('orch-gate-event-key')).toHaveValue('order.paid');
  await page.getByTestId('orch-gate-event-payload').fill('{"orderId":"A-1","paidRu":12.5}');
  const posted = waitPost(page, EVENT_GATE(scenario.nodeRunId));
  await dialog.getByRole('button', { name: ZH.confirm }).click();
  const response = await posted;
  const raw = (await response.json().catch(() => ({}))) as Json;
  const body = (raw?.data ?? raw) as Json;
  record(
    ev,
    'API：POST /orchestration-node-gates/:id/event（命中登记键）→ 200 action=succeeded / budgetOp=release / leaseReleased=true',
    response.status() === 200 && body?.action === 'succeeded' && body?.nodeState === 'succeeded' && body?.budgetOp === 'release' && body?.leaseReleased === true,
    { status: response.status(), body },
  );
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId('orch-gate-actions')).toHaveCount(0, { timeout: 25_000 });
  await expect(page.getByTestId('orch-node-run-state').first()).toHaveText(ZH.succeeded, { timeout: 25_000 });

  const facts = await readGateFacts(stack!, scenario);
  record(
    ev,
    'PG：succeeded + result.gate=wait_event / eventKey=order.paid / eventPayload.orderId=A-1 + 零用量释放 100 RU（可用 900→1000）+ 租约释放 + node_done 检查点',
    facts.node?.state === 'succeeded' &&
      facts.node?.result?.gate === 'wait_event' &&
      facts.node?.result?.eventKey === 'order.paid' &&
      (facts.node?.result?.eventPayload as Json | undefined)?.orderId === 'A-1' &&
      (facts.node?.result?.eventPayload as Json | undefined)?.paidRu === 12.5 &&
      facts.allocation?.reserved === 0 &&
      facts.allocation?.settled === 0 &&
      facts.allocation.available === 1000 &&
      facts.leaseCount === 0 &&
      facts.checkpointKinds.includes('node_done'),
    { facts },
  );
  await shot(RUN_DIR, page, ev, 'r18-gate-07-event-succeeded');
  await checkFinishedRun(page, scenario, 'succeeded');
});

/* ───────────── ④ 越权与错误分支：红档 USER 403 / 普通 USER 进不到抽屉 ───────────── */

test('R18G-4 越权：role=user 对红档节点 403 零写入；浏览器侧 USER 被 RequireAdmin 挡在 403 页（抽屉不可达）', async ({ page, request, browser }) => {
  mark('R18G-4 开始：红档 + 非授权 USER');
  const scenario = fx.scenarios.red;
  const before = await readGateFacts(stack!, scenario);

  const userLogin = await apiCall<{ accessToken?: string }>(stack!, request, 'POST', '/auth/login', undefined, {
    username: fx.userAccount.username,
    password: fx.userAccount.password,
  });
  const userToken = userLogin.body?.accessToken ?? '';
  record(
    ev,
    'API：真 API 造的 role=user 账号可真登录（拿到 token）',
    (userLogin.status === 200 || userLogin.status === 201) && !!userToken,
    { status: userLogin.status, username: fx.userAccount.username, hasToken: !!userToken },
  );

  const forbidden = await apiCall<Json>(stack!, request, 'POST', '/orchestration-node-gates/' + scenario.nodeRunId + '/approval', userToken, {
    decision: 'allow',
    rationale: 'R18 L4 越权验证：普通 USER 试图批准红档节点',
  });
  const forbiddenCode = forbidden.raw?.errorCode ?? forbidden.body?.errorCode;
  const afterDenied = await readGateFacts(stack!, scenario);
  expect(await readRunFacts(stack!, scenario.runId)).toEqual({ state: 'running', finishedAt: null, graphEnd: 0 });
  record(
    ev,
    'API 级 403：普通 USER 批准红档节点 → 403 ORCH_INTERVENTION_UNAUTHORIZED，且节点/单据/检查点/span/租约/预算零变化',
    forbidden.status === 403 &&
      forbiddenCode === 'ORCH_INTERVENTION_UNAUTHORIZED' &&
      afterDenied.node?.state === 'running' &&
      afterDenied.ticket?.status === 'proposed' &&
      afterDenied.ticket?.chosen === null &&
      afterDenied.node?.checkpointSeq === before.node?.checkpointSeq &&
      afterDenied.spanKinds.length === before.spanKinds.length &&
      afterDenied.leaseCount === 1 &&
      afterDenied.allocation?.reserved === before.allocation?.reserved &&
      afterDenied.allocation?.settled === 0,
    { status: forbidden.status, errorCode: forbiddenCode, raw: forbidden.raw, before, afterDenied },
  );

  // 浏览器侧：普通 USER 打不开抽屉（/orchestration-graphs 整页 RequireAdmin）。
  const userContext = await browser.newContext({ locale: 'zh-CN', viewport: { width: 1440, height: 900 } });
  try {
    const userPage = await userContext.newPage();
    userPage.setDefaultTimeout(25_000);
    await browserLoginAs(userPage, stack!, ev, fx.userAccount.username, fx.userAccount.password, /^(user|USER)$/, 'zh');
    await userPage.goto(graphUrl(scenario));
    const forbiddenPage = userPage.getByTestId('require-admin-forbidden');
    await expect(forbiddenPage).toBeVisible({ timeout: 25_000 });
    const gatesOnUserPage = await userPage.locator('[data-testid="orch-gate-actions"]').count();
    const nodesOnUserPage = await userPage.locator('[data-testid="orch-node"]').count();
    record(
      ev,
      'UI（zh, role=user）：直达图详情 URL 被 RequireAdmin 拦成 403 页；DAG 与闸门动作都不渲染（「禁用态按钮」这条 UI 分支对 USER 不可达）',
      gatesOnUserPage === 0 && nodesOnUserPage === 0,
      { url: userPage.url(), gatesOnUserPage, nodesOnUserPage, bodyHead: (await forbiddenPage.innerText()).replace(/\s+/g, ' ').slice(0, 200) },
    );
    ev.gaps.push(
      '用户可见路径现状：/orchestration-graphs（含抽屉里的闸门动作）整页被 RequireAdmin 门控，role=user 只能看到 403 页，因此 gates.ts 的「红档仅 ADMIN / 无权限」禁用态与提示文案对 USER 不可达；红档的权威判定仍在服务端（403 零写入，本用例已验）。',
    );
    await shot(RUN_DIR, userPage, ev, 'r18-gate-08-user-forbidden');
  } finally {
    await userContext.close();
  }

  // ADMIN 侧：红档节点的面板可用（红档只收紧「谁能处置」，不隐藏入口）。
  await openZh(page);
  await openGateDrawer(page, scenario);
  const gate = page.getByTestId('orch-gate-actions');
  await expect(gate).toHaveAttribute('data-gate-kind', 'approval');
  await expect(page.getByTestId('orch-gate-hint')).toHaveText(ZH.hintApproval);
  await expect(page.getByTestId('orch-gate-allow')).toBeEnabled();
  const adminResult = await submitApproval(page, scenario, 'allow', ZH.effectAllow, 'R18 L4 验收：ADMIN 批准红档节点（needsHuman=true）');
  const adminFacts = await readGateFacts(stack!, scenario);
  record(
    ev,
    'API/PG：ADMIN 批准红档节点 → 200 succeeded，单据 applied 且 result.redGrade=true',
    adminResult.status === 200 &&
      adminResult.body?.action === 'succeeded' &&
      adminFacts.node?.state === 'succeeded' &&
      adminFacts.node?.result?.redGrade === true &&
      adminFacts.ticket?.status === 'applied' &&
      adminFacts.leaseCount === 0,
    { status: adminResult.status, body: adminResult.body, facts: adminFacts },
  );
  await shot(RUN_DIR, page, ev, 'r18-gate-09-red-admin-approved');
  await checkFinishedRun(page, scenario, 'succeeded');
});

/* ───────────── ⑤ 已终态节点重复提交：同向幂等 200 / 反向 409，均零写入 ───────────── */

test('R18G-5 已终态重复提交：同向 200 幂等、反向 409，两者都零写入且页面不显示动作', async ({ page, request }) => {
  mark('R18G-5 开始：已终态节点重复提交');
  const scenario = fx.scenarios.allow;
  const before = await readGateFacts(stack!, scenario);
  const runBefore = await readRunFacts(stack!, scenario.runId);

  const again = await apiCall<Json>(stack!, request, 'POST', '/orchestration-node-gates/' + scenario.nodeRunId + '/approval', token, {
    decision: 'allow',
    rationale: 'R18 L4 重复提交（同向）',
  });
  const againBody = (again.raw?.data ?? again.body) as Json;
  const afterAgain = await readGateFacts(stack!, scenario);
  expect(await readRunFacts(stack!, scenario.runId)).toEqual(runBefore);
  expect(afterAgain.allocation).toEqual(before.allocation);
  record(
    ev,
    'API：已 succeeded 的节点再次 allow → 200 action=idempotent_terminal（budgetOp=null/leaseReleased=false），零新增检查点/span、不二次结算、理由不被覆盖',
    again.status === 200 &&
      againBody?.action === 'idempotent_terminal' &&
      againBody?.budgetOp === null &&
      againBody?.leaseReleased === false &&
      afterAgain.node?.checkpointSeq === before.node?.checkpointSeq &&
      afterAgain.spanKinds.length === before.spanKinds.length &&
      afterAgain.ticket?.rationale === before.ticket?.rationale,
    { status: again.status, body: againBody, before, afterAgain },
  );

  const reverse = await apiCall<Json>(stack!, request, 'POST', '/orchestration-node-gates/' + scenario.nodeRunId + '/approval', token, {
    decision: 'deny',
    rationale: 'R18 L4 重复提交（反向）',
  });
  const reverseCode = reverse.raw?.errorCode ?? reverse.body?.errorCode;
  const afterReverse = await readGateFacts(stack!, scenario);
  expect(await readRunFacts(stack!, scenario.runId)).toEqual(runBefore);
  expect(afterReverse.allocation).toEqual(before.allocation);
  record(
    ev,
    'API：已 succeeded 的节点反向 deny → 409 ORCH_INTERVENTION_ALREADY_RESOLVED，节点仍 succeeded、单据仍 applied(allow)、零写入',
    reverse.status === 409 &&
      reverseCode === 'ORCH_INTERVENTION_ALREADY_RESOLVED' &&
      afterReverse.node?.state === 'succeeded' &&
      afterReverse.ticket?.status === 'applied' &&
      afterReverse.ticket?.chosen === 'allow' &&
      afterReverse.spanKinds.length === before.spanKinds.length,
    { status: reverse.status, errorCode: reverseCode, raw: reverse.raw, afterReverse },
  );

  await openZh(page);
  await openNodeDrawer(page, scenario);
  await expect(page.getByTestId('orch-gate-actions')).toHaveCount(0);
  await expect(page.getByTestId('orch-node-run-state').first()).toHaveText(ZH.succeeded);
  record(
    ev,
    'UI：终态节点的抽屉里没有任何闸门动作（入口按 state 收口，不给一条必然 409 的路）',
    (await page.locator('[data-testid="orch-gate-allow"]').count()) === 0 &&
      (await page.locator('[data-testid="orch-gate-actions"]').count()) === 0,
    { url: page.url() },
  );
  await shot(RUN_DIR, page, ev, 'r18-gate-10-terminal-no-actions');
});
