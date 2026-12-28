/**
 * 第 72 轮 · 发布审批 → 四眼红线 → 主管批准 → 待办消失 · 真浏览器 e2e
 *
 * 业务故事（2026-12-01 单流程收口后的现行验收路径）：
 *   业务人员（role=user）在工作台 Composer 里提一句业务语言 → 该会话时间线里出现的
 *   发布审批单**只读**可见（审批单锚点逐字透出、状态「待审批」、处置按钮一个都没有；
 *   R31 起允许卡内只读的 preview/digest/command 复制按钮，它们不是处置动作）
 *   → 主管（role=admin）在 /inbox「待我审批」看到发布审批卡（被批对象 + 四眼红线）
 *   → 主管批准 → 该待办从列表消失。
 *
 * ## 2026-12-01 变更（本 spec 前两例的改写依据）
 *
 * LegacyFlow（goal 输入框 / 频率下拉 /「预览方案」/「确认方案」/
 * `workbench-commit-success` / `workbench-commit-approval` / `workbench-approval-key`）
 * 已随 `apps/admin-web/src/pages/workbench/LegacyFlow.tsx` 删除而下线。承载
 * 「已提交四眼审批」状态块的 `WorkbenchSubmitSection` 仍留在仓库里，但
 * **WorkbenchPage 不再渲染它**（`src/` 内零生产挂载），因此业务人员侧的
 * 「提交方案卡 → 看到已提交四眼审批」这一跳在浏览器里已无入口。
 * 前两例因此收敛为现行主路径上仍可达的等价断言：
 *   · 审批单锚点在**会话时间线**（`workbench-approval-card[data-approval-key]`）
 *     与检查面板（`workbench-inspector-approval`）里逐字可见；
 *   · 业务人员侧零批准/授权按钮、零 grant/decide 请求（四眼红线的前半段）；
 * 每例用 `test.info().annotations` 记 `coverage-gap`，说明被下线的具体断言。
 * 「已提交四眼审批」这段状态文案本身仍由
 * `src/__tests__/workbench-approval-status.test.tsx`（直接渲染该展示组件）覆盖。
 *
 * ⚠️ 验收口径（诚实标注，绝不假装真后端）：
 *   - 真浏览器 DOM：真实 Chromium 渲染真实 SPA（/workbench 与 /inbox 均为
 *     PrivateRoute 内路由，非 RequireAdmin），所有断言走 DOM innerText / role /
 *     data-testid，不用快照。
 *   - 传输层 mock：page.route 全量拦截但只处理 fetch/xhr，按 pathname **后缀**分派
 *     并返回契约形状 fixture（会话详情对齐 `WorkbenchSessionDetail`，
 *     pending 行对齐 admin-api `AgentPendingApprovalItemDto`，grant 对齐
 *     AgentApprovalDecision）。匹配与 VITE_API_URL_* 形态无关（'/api' 或绝对 URL
 *     都能命中）；**切勿覆盖 VITE_API_URL_\* 环境变量**——改了 baseURL，后缀匹配会假绿。
 *   - 本 e2e 环境不提供真后端（PG/JWT/真发布副作用），故传输层造假：
 *     **验收级别 = 浏览器（传输层 mock）。本 spec 不证明后端真跑**，
 *     也不证明系统代理真的发布了 SOP。
 *
 * 登录策略：沿用 e2e/ 既有 seedAuth 约定——localStorage('autoflow-auth') 注入会话
 *   （PrivateRoute 按 refreshToken 判定会话，故 token 与 refreshToken 一并注入）。
 * 语言：localStorage('autoflow-lang')='zh'（既有 config 已钉 zh-CN，本 spec 不改 config）。
 * config：playwright.config.ts（testDir './e2e'，baseURL 默认 http://localhost:5176）。
 */
import { test, expect, type Page, type Route } from '@playwright/test';
import {
  selectWorkbenchCadence,
  sendWorkbenchGoal,
  waitForWorkbench,
  waitForWorkbenchSession,
} from './workbench-legacy.helper';

const GOAL = '每月 5 号导出销售报表';
const SOP_ID = 'sop-e2e-0072';
const CARD_HASH = 'a1b2c3d4e5f60718';
/** preview 返回的策略代际（16 hex）：preview fixture 必须与契约形状一致。 */
const POLICY_GENERATION = '0f1e2d3c4b5a6978';
/** 发布审批单的幂等键（fixture 权威值；页面必须逐字回显）。 */
const APPROVAL_KEY = 'apr-ses-e2e-0072-0123456789abcdef';
const SESSION_ID = 'ses-e2e-0072';
const AT = '2026-11-30T01:00:00.000Z';
const ARGS_DIGEST = CARD_HASH.repeat(4).slice(0, 64);

/**
 * 现行工作台检查面板入口：WorkbenchPage.tsx:986 传 compactHeader，WorkbenchShell.tsx:403
 * 不再渲染含旧 `workbench-inspector-toggle` 的顶栏；改由中栏会话头的「检查面板」按钮
 * （WorkbenchCenter.tsx:956 `workbench-center-inspector-toggle`）按需展开
 * （WorkbenchPage.tsx:488 handleToggleInspectorFromCenter：宽屏停靠第三栏，窄屏走抽屉）。
 */
async function openWorkbenchInspector(page: Page, timeout = 30_000): Promise<void> {
  const inspector = page.getByTestId('workbench-inspector');
  if (await inspector.isVisible().catch(() => false)) return;
  await page.getByTestId('workbench-center-inspector-toggle').click({ timeout });
  await expect(inspector, 'workbench inspector must be visible').toBeVisible({ timeout });
}

/**
 * `GET /workbench/sessions/:id` 的会话详情 fixture（对齐 `WorkbenchSessionDetail`）。
 *
 * 业务人员侧唯一的审批锚点出口是**会话时间线**与**检查面板**（审批处置只在主时间线）。
 *
 * status 刻意取终态 `succeeded`：`useWorkbenchLiveSession` 对终态会话不建 SSE、不轮询，
 * 断言因此不依赖任何计时器（换 viewport/机器都可复现）。驱动审批卡的是 approvalItems
 * 里每张单自己的 `status`，与会话状态无关。
 */
function sessionDetailFixture(canDecide: boolean) {
  return {
    sessionId: SESSION_ID,
    title: '方案卡发布审批',
    kind: 'chat',
    status: 'succeeded',
    steps: [{ seq: 1, role: 'user', content: GOAL, createdAt: AT }],
    toolCalls: [],
    approvalItems: [
      {
        approvalKey: APPROVAL_KEY,
        toolName: 'sop_publish',
        status: 'pending',
        reason: '方案卡确认落草稿后申请发布（四眼）',
        argsDigest: ARGS_DIGEST,
        decidedBy: null,
        createdAt: AT,
        canDecide,
        canWithdraw: false,
        reviewUrl: null,
      },
    ],
    artifacts: [],
  };
}

/**
 * `GET /agent/approvals/pending` 的单行契约（逐字对齐 admin-api
 * `AgentPendingApprovalItemDto`：preview 是**人类可读字符串**或 null）。
 *
 * 发布卡的 preview 用「既是合法 JSON、又肉眼可读」的串：实现若 JSON.parse 能取到
 * sopId/cardHash；若直接渲染原文，文本里同样含 sopId/cardHash 与「发布」字样。
 */
interface PendingRow {
  approvalKey: string;
  sessionId: string;
  sessionTitle: string | null;
  toolName: string;
  reason: string | null;
  createdAt: string;
  preview: string | null;
  argsDigest: string | null;
}

function publishRow(overrides: Partial<PendingRow> = {}): PendingRow {
  return {
    approvalKey: APPROVAL_KEY,
    sessionId: SESSION_ID,
    sessionTitle: '方案卡发布审批',
    toolName: 'sop_publish',
    reason: '方案卡确认落草稿后申请发布（四眼）',
    createdAt: '2026-11-27T01:00:00.000Z',
    preview: JSON.stringify({
      sopId: SOP_ID,
      cardHash: CARD_HASH,
      summary: `发布方案卡「${GOAL}」`,
    }),
    argsDigest: ARGS_DIGEST,
    ...overrides,
  };
}

/** 非发布审批行：必须仍是通用行，不得渲染发布卡。 */
function updateTaskRow(): PendingRow {
  return {
    approvalKey: 'apr-ses-e2e-0072-ffffffffffffffff',
    sessionId: 'ses-e2e-0072-other',
    sessionTitle: '任务更新审批',
    toolName: 'update_task',
    reason: '更新任务触发时间',
    createdAt: '2026-11-27T00:30:00.000Z',
    preview: 'taskId=task-e2e-0072; cron=0 5 * * *',
    argsDigest: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
  };
}

interface SeedOptions {
  /** 会话身份（业务人员 / 主管）。 */
  role: 'user' | 'admin';
  /** 初始待审批行。 */
  rows: PendingRow[];
  /**
   * Composer 发送后会话详情里的审批单 `canDecide`。
   * true = 后端认为当前身份可处置（主管），false = 只能看（业务人员）。
   */
  canDecide?: boolean;
}

/**
 * 传输层 mock：与 baseURL 形态完全无关。
 * 全部用「resourceType ∈ {fetch,xhr} + pathname 后缀」判定，绝不用 startsWith('/api/')。
 * 静态资源 / document 导航一律 continue，避免把 SPA 自身 mock 掉。
 * reply 统一走前端 client 的 { code, data } 信封（interceptor 自动解包 data）。
 */
async function seedApi(page: Page, opts: SeedOptions) {
  /**
   * 旧双轨「确认方案」链路的端点记账。
   *
   * Composer 发送会并行跑一次 `POST /workbench/preview`（提问即出规则草案），所以
   * preview 必须接住；但 `POST /workbench/commit` 在现行主路径已**没有任何前端调用者**
   * ——保留这个计数是把它当反证：一旦页面又开始发 commit，说明旧双轨被重新接回。
   */
  const commitCalls: Array<{ goal?: string; cadence?: string }> = [];
  /** 工作台的审批处置端点（`/workbench/sessions/:id/approvals/:key/decide`）。 */
  const decideCalls: Array<{ sessionId: string; approvalKey: string; decision?: string }> = [];
  const grantCalls: Array<{ sessionId: string; approvalKey: string }> = [];
  /** 已被批准的 approvalKey：批准后的 pending 列表不再返回该行（服务端条件写语义）。 */
  const decided = new Set<string>();

  const reply = (route: Route, data: unknown, status = 200) =>
    route.fulfill({ status, contentType: 'application/json', body: JSON.stringify({ code: 0, data }) });

  const pendingPayload = () => {
    const items = opts.rows.filter((r) => !decided.has(r.approvalKey));
    return {
      items,
      total: items.length,
      sessionTotal: new Set(items.map((r) => r.sessionId)).size,
      returned: items.length,
      truncated: false,
      degraded: false,
    };
  };

  await page.route('**/*', async (route) => {
    const req = route.request();
    const rt = req.resourceType();
    // 仅拦 API 调用；script/stylesheet/image/document（含 SPA 导航、vite 模块）全部放行。
    if (rt !== 'fetch' && rt !== 'xhr') return route.continue();
    const path = new URL(req.url()).pathname;

    // Composer 发送时并行触发的两条端点：preview（提问即出规则草案）与会话创建。
    // 两者都必须给出契约形状，否则页面会带着错误态进入本用例要断言的审批区块。
    if (path.endsWith('/workbench/preview')) {
      if (req.method() !== 'POST') return route.continue();
      return reply(route, {
        eligible: true,
        card: {
          title: `方案卡：${GOAL}`,
          triggerText: '每月 N 日',
          capabilityHints: ['browser'],
          acceptanceText: `完成「${GOAL}」并留存可复核结果。`,
          budget: { maxTurns: 10 },
        },
        checks: [{ field: 'goal', status: 'ok', message: '目标已登记' }],
        cardHash: CARD_HASH,
        policyGeneration: POLICY_GENERATION,
      });
    }
    if (path.endsWith('/workbench/chat-sessions')) {
      if (req.method() !== 'POST') return route.continue();
      return reply(route, {
        sessionId: SESSION_ID,
        status: 'pending',
        kind: 'chat',
        initialStepPersisted: true,
      });
    }
    // 旧链路端点：绝不回 commit 结果（只记账，证明零调用）。
    if (path.endsWith('/workbench/commit')) {
      if (req.method() !== 'POST') return route.continue();
      commitCalls.push(req.postDataJSON());
      return reply(route, { sopId: SOP_ID, slug: 'workbench-a1b2c3d4', status: 'draft' });
    }
    if (path.endsWith(`/workbench/sessions/${SESSION_ID}`)) {
      return reply(route, sessionDetailFixture(opts.canDecide ?? false));
    }
    // 工作台审批处置：必须先于 /workbench/sessions 判定（pathname 更长）。
    if (path.includes('/approvals/') && path.endsWith('/decide')) {
      if (req.method() !== 'POST') return route.continue();
      const m = /\/workbench\/sessions\/([^/]+)\/approvals\/([^/]+)\/decide$/.exec(path);
      decideCalls.push({
        sessionId: m?.[1] ?? '',
        approvalKey: m?.[2] ?? '',
        ...(req.postDataJSON() as { decision?: string }),
      });
      return reply(route, { ok: true, resumed: false });
    }
    // 处置端点（grant / deny）必须先于 /agent/sessions 判定：它们的 pathname 更长。
    if (path.includes('/approvals/') && path.endsWith('/grant')) {
      if (req.method() !== 'POST') return route.continue();
      const m = /\/sessions\/([^/]+)\/approvals\/([^/]+)\/grant$/.exec(path);
      const sessionId = m?.[1] ?? '';
      const approvalKey = m?.[2] ?? '';
      grantCalls.push({ sessionId, approvalKey });
      decided.add(approvalKey);
      return reply(route, {
        ok: true,
        approval: {
          approvalKey,
          status: 'granted',
          decidedBy: 'admin',
          decidedAt: new Date().toISOString(),
          consumedAt: null,
        },
        resumed: false,
      });
    }
    if (path.endsWith('/agent/approvals/pending')) return reply(route, pendingPayload());
    // NotificationBell（MainLayout 顶栏）对 /metrics/failures 的 data 直接 .filter()：
    // 必须是数组，不能用兜底的 {items,total}——否则被 RouteErrorBoundary 拦截成
    // 「list.filter is not a function」，页面根本渲染不出来（与 workbench-preview 同口径）。
    if (path.endsWith('/metrics/failures')) return reply(route, []);
    if (path.endsWith('/projects')) return reply(route, []);
    if (path.endsWith('/auth/profile')) {
      return reply(route, {
        id: opts.role === 'admin' ? 1 : 2,
        username: opts.role === 'admin' ? 'admin' : 'alice',
        role: opts.role,
      });
    }
    if (path.endsWith('/agent/inbox/counts')) {
      const pending = opts.rows.filter((r) => !decided.has(r.approvalKey)).length;
      return reply(route, {
        pendingApprovals: pending,
        waitingSessions: 0,
        stalled: 0,
        backlogged: 0,
        backlogTruncated: false,
        deployments: 0,
        queueStall: 0,
        failedSessions: 0,
        failedWindowHours: 24,
        degraded: false,
      });
    }
    if (path.endsWith('/app-deployments/approvals/pending')) return reply(route, { data: [], total: 0 });
    if (path.endsWith('/sop/clarifications/pending') || path.endsWith('/sop/assignments/lagging')) {
      return reply(route, { items: [], data: [], total: 0, returned: 0, truncated: false, degraded: false });
    }
    if (path.endsWith('/agent/budget')) {
      return reply(route, { maxSteps: 12, maxTokens: 4000, maxToolCalls: 6, wallClockMs: 60_000 });
    }
    if (path.endsWith('/agent/sessions/queue-stall') || path.endsWith('/agent/sessions/backlogged')) {
      return reply(route, { items: [], total: 0, returned: 0, truncated: false, degraded: false });
    }
    // 其余未知 API：安全空集合兜底（数组消费者上面已逐一点名）。
    return reply(route, { items: [], total: 0 });
  });

  return { commitCalls, decideCalls, grantCalls, decided };
}

async function seedAuth(page: Page, role: 'user' | 'admin') {
  await page.goto('/login');
  await page.evaluate(
    ({ role: r }) => {
      localStorage.setItem('autoflow-lang', 'zh');
      localStorage.setItem(
        'autoflow-auth',
        JSON.stringify({
          state: {
            token: `e2e-${r}-access`,
            refreshToken: `e2e-${r}-refresh`,
            user: {
              id: r === 'admin' ? 1 : 2,
              username: r === 'admin' ? 'admin' : 'alice',
              role: r,
            },
          },
          version: 0,
        }),
      );
    },
    { role },
  );
}

/**
 * 业务人员路径（现行主路径）：Composer 填一句业务语言 + 选「每月」→ 发送。
 *
 * LegacyFlow 的 goal 输入框 / 频率下拉 /「预览方案」/「确认方案」/
 * `workbench-commit-success` 已随该文件删除而下线（`src/` 内零生产渲染），
 * 这里改用 `workbench-legacy.helper` 的语义化入口驱动 Composer。
 */
async function submitCard(page: Page): Promise<void> {
  await selectWorkbenchCadence(page, '每月');
  await sendWorkbenchGoal(page, GOAL);
  await waitForWorkbenchSession(page);
}

/**
 * 处置动作按钮的可访问名匹配器。
 *
 * antd `Button` 对**两个汉字**的默认按钮会在文本里插入空格（`autoInsertSpace`
 * 默认 true，`拒绝` → `拒 绝`），所以按名字找按钮的正则必须容忍中间空白；
 * 而 `PublishApprovalCard` 的「批准 / 拒绝」显式关掉了该行为，两种形态都要能命中。
 */
const APPROVAL_ACTION_NAME = /批\s*准|同\s*意|授\s*权|拒\s*绝|撤\s*回|approve|grant/i;

/** 时间线上的发布审批卡（按 approvalKey 精确定位，避免命中别的单）。 */
function approvalCard(page: Page) {
  return page.locator(
    `[data-testid="workbench-approval-card"][data-approval-key="${APPROVAL_KEY}"]`,
  );
}

/**
 * 在发布卡内点「批准」：卡内按钮文案由实现切片决定，故按「批准/同意/approve/grant」
 * 找，找不到再退回卡内最后一个按钮；若实现走二次确认弹窗，补点弹窗主按钮。
 * 名字匹配复用 `APPROVAL_ACTION_NAME`（容忍 antd 两个汉字间插入的空白）。
 */
async function approveFromCard(page: Page) {
  const card = page.getByTestId('inbox-publish-card');
  const named = card.getByRole('button', { name: APPROVAL_ACTION_NAME });
  if ((await named.count()) > 0) {
    await named.first().click();
  } else {
    await card.locator('button').last().click();
  }
  const confirmPrimary = page
    .locator('.ant-modal-confirm .ant-btn-primary, .ant-modal-wrap .ant-btn-primary')
    .first();
  if (await confirmPrimary.isVisible().catch(() => false)) {
    await confirmPrimary.click();
  }
}

test('业务人员侧发布审批单在时间线与检查面板逐字可见（证伪：approvalKey 不逐字 / 缺卡片 / 偷偷发处置请求即红）', async ({
  page,
}) => {
  test.info().annotations.push({
    type: 'coverage-gap',
    description:
      '旧「提交方案卡成功 → 出现『已提交四眼审批』状态块（workbench-commit-approval / '
      + 'workbench-approval-status / workbench-approval-key / workbench-approval-link）」入口已于 2026-12-01 下线：'
      + 'LegacyFlow 删除后 WorkbenchPage 不再渲染 WorkbenchSubmitSection，前端零路径发起 POST /workbench/commit。'
      + '本用例因此改到新主路径上仍可达的等价位置断言审批单锚点：会话时间线的 '
      + 'workbench-approval-card[data-approval-key]（含「待审批」状态）与检查面板的 workbench-inspector-approval，'
      + '并保留「不得偷偷发处置请求」这条硬约束。'
      + '「已提交四眼审批」这段状态文案本身由单测 workbench-approval-status.test.tsx 直接渲染该展示组件覆盖。',
  });

  const pageErrors: Error[] = [];
  page.on('pageerror', (e) => pageErrors.push(e));
  const { commitCalls, decideCalls, grantCalls } = await seedApi(page, {
    role: 'user',
    rows: [],
    // 业务人员不得处置：后端把 canDecide 置 false，页面据此只读。
    canDecide: false,
  });
  await seedAuth(page, 'user');

  await page.goto('/workbench');
  await waitForWorkbench(page);
  await submitCard(page);

  // 时间线里的发布审批卡：approvalKey 逐字（运营拿它去「待我审批」对账）。
  // 先用**不带属性过滤**的定位器断言 key 本身，避免「按 key 找卡再断言 key」的空转。
  const allCards = page.locator('[data-testid="workbench-approval-card"]');
  await expect(allCards).toHaveCount(1);
  await expect(allCards.first()).toHaveAttribute('data-approval-key', APPROVAL_KEY);
  const card = approvalCard(page);
  await expect(card).toBeVisible();
  await expect(card).toContainText('sop_publish');
  // 审批单状态必须说清「待审批」——业务人员要能看懂自己没批、也还没发布。
  await expect(card).toContainText('待审批');
  // 理由文案原样透出（四眼语义由收件箱卡承担，这里只要不吞掉审批语境）。
  await expect(card).toContainText('四眼');

  // 检查面板的审批摘要行：同一 approvalKey 的被批对象也在右栏可见（宽屏常驻）。
  await openWorkbenchInspector(page);
  await expect(
    page.locator('[data-testid="workbench-inspector-approval"]').filter({ hasText: 'sop_publish' }),
  ).toHaveCount(1);

  // 业务人员没有处置入口（canDecide=false ⇒ 卡内只读并给出「当前无需你处置」），也没偷偷发请求。
  // 注意：只按**处置动作**的名字断言——卡内的「参数摘要」折叠头本身也是 role=button，
  // 用 `card.getByRole('button')` 计数会把装饰性折叠头算进来（假红）。
  await expect(card.getByRole('button', { name: APPROVAL_ACTION_NAME })).toHaveCount(0);
  await expect(card).toContainText('当前无需你处置');
  expect(decideCalls).toHaveLength(0);
  expect(grantCalls).toHaveLength(0);
  // 旧链路反证：现行主路径不再发起 commit。
  expect(commitCalls, '旧「确认方案」链路已下线，前端不应再发 commit').toHaveLength(0);

  expect(pageErrors.map((e) => e.message)).toEqual([]);
});

test('业务人员在工作台视图里没有任何批准/授权按钮（证伪：出现 grant 类按钮即红）', async ({ page }) => {
  test.info().annotations.push({
    type: 'coverage-gap',
    description:
      '旧覆盖点 `workbench-commit-approval`（WorkbenchSubmitSection 内的审批状态块）已被下线，'
      + 'WorkbenchPage 不再渲染该组件。本用例的**业务规则本身**（发布权不在业务人员手上）仍完整可达，'
      + '只是断言位置从状态块换成：整页零批准/授权按钮 + 审批卡内仅允许只读复制按钮 + 零 decide/grant 请求。'
      + '规则因此未降级，仅换了承载 DOM。',
  });

  const pageErrors: Error[] = [];
  page.on('pageerror', (e) => pageErrors.push(e));
  const { decideCalls, grantCalls } = await seedApi(page, { role: 'user', rows: [], canDecide: false });
  await seedAuth(page, 'user');

  await page.goto('/workbench');
  await waitForWorkbench(page);
  await submitCard(page);

  // 发布权不在业务人员手上：整页不得出现任何批准/授权按钮。
  await expect(page.getByRole('button', { name: APPROVAL_ACTION_NAME })).toHaveCount(0);
  // 审批卡在、但卡内没有处置按钮（canDecide=false + canWithdraw=false ⇒ 只读）。
  // 用 `locator('button')` 而不是 `getByRole('button')`：antd Collapse 的折叠头本身是
  // div[role=button]（「参数摘要」），那不是可点动作，计数它会把只读态判成假红。
  // R31 起 ApprovalCopy 增加只读复制按钮（preview/digest/command），只复制文本、不触发裁决，
  // 故按 data-testid 精确排除这两类复制按钮；**其余任何真实 `<button>` 仍必须为 0**（收紧而非放宽）。
  const card = approvalCard(page);
  await expect(card).toBeVisible();
  await expect(
    card.locator(
      'button:not([data-testid="workbench-approval-preview-copy"]):not([data-testid="workbench-approval-copy"])',
    ),
  ).toHaveCount(0);
  // 处置按钮（deny / grant-once / grant-session / withdraw）按前缀逐一钉死为 0：
  // 即便未来新增带「处置」语义的按钮，只要落在决策命名空间下就会立即转红。
  await expect(card.locator('[data-testid^="workbench-approval-decision-"]')).toHaveCount(0);
  await expect(card.getByRole('button', { name: APPROVAL_ACTION_NAME })).toHaveCount(0);
  // 也没有偷偷发出处置请求。
  expect(decideCalls).toHaveLength(0);
  expect(grantCalls).toHaveLength(0);

  expect(pageErrors.map((e) => e.message)).toEqual([]);
});

test('主管 /inbox 看到发布审批卡：被批对象摘要 + 四眼红线 + 复核链接，且卡内无「直接发布」（证伪：卡缺失或出现直接发布即红）', async ({
  page,
}) => {
  const pageErrors: Error[] = [];
  page.on('pageerror', (e) => pageErrors.push(e));
  await seedApi(page, { role: 'admin', rows: [publishRow()] });
  await seedAuth(page, 'admin');

  await page.goto('/inbox');
  await expect(page.getByTestId('inbox-page')).toBeVisible();

  const card = page.getByTestId('inbox-publish-card');
  await expect(card).toBeVisible();

  // 被批对象：sopId 与 cardHash 摘要必须可见（主管要知道自己在批哪张卡）。
  const preview = card.getByTestId('inbox-publish-preview');
  await expect(preview).toBeVisible();
  await expect(preview).toContainText(SOP_ID);
  await expect(preview).toContainText(CARD_HASH);

  // 四眼红线：批准之后由系统代理发布，不是主管自己发布。
  await expect(card.getByTestId('inbox-publish-four-eyes')).toContainText('系统代理');

  // 复核入口深链回该审批单（href 带 approvalKey）。
  await expect(card.getByTestId('inbox-publish-review')).toHaveAttribute('href', new RegExp(APPROVAL_KEY));

  // 卡内绝不出现「直接发布」——发布权=指令注入权。
  await expect(card.getByRole('button', { name: /直接发布/ })).toHaveCount(0);
  await expect(card.getByText(/直接发布/)).toHaveCount(0);

  expect(pageErrors.map((e) => e.message)).toEqual([]);
});

test('主管批准后该待办从列表消失且页面不崩（证伪：grant 未发出或卡仍在即红）', async ({ page }) => {
  const pageErrors: Error[] = [];
  page.on('pageerror', (e) => pageErrors.push(e));
  const { grantCalls } = await seedApi(page, { role: 'admin', rows: [publishRow()] });
  await seedAuth(page, 'admin');

  await page.goto('/inbox');
  await expect(page.getByTestId('inbox-page')).toBeVisible();
  await expect(page.getByTestId('inbox-publish-card')).toBeVisible();

  await approveFromCard(page);

  // 批准真的打到了 grant 端点，且定位到这张单。
  await expect.poll(() => grantCalls.length).toBe(1);
  expect(grantCalls[0]).toMatchObject({ sessionId: SESSION_ID, approvalKey: APPROVAL_KEY });

  // 刷新后的 pending 列表已不含该 approvalKey ⇒ 卡与行一起消失。
  await expect(page.getByTestId('inbox-publish-card')).toHaveCount(0, { timeout: 15_000 });
  await expect(page.locator('[data-testid="inbox-row-agentApprovals"]')).toHaveCount(0);
  // 页面不崩：外壳仍在，且没有未捕获异常。
  await expect(page.getByTestId('inbox-page')).toBeVisible();
  expect(pageErrors.map((e) => e.message)).toEqual([]);
});

test('非 sop_publish 的审批行（toolName=update_task）仍是通用行、不渲染发布卡（证伪：该行出现发布卡即红）', async ({
  page,
}) => {
  const pageErrors: Error[] = [];
  page.on('pageerror', (e) => pageErrors.push(e));
  await seedApi(page, { role: 'admin', rows: [publishRow(), updateTaskRow()] });
  await seedAuth(page, 'admin');

  await page.goto('/inbox');
  await expect(page.getByTestId('inbox-page')).toBeVisible();

  // 两行都在，且只有一行是发布卡。
  await expect(page.locator('[data-testid="inbox-row-agentApprovals"]')).toHaveCount(2);
  await expect(page.getByTestId('inbox-publish-card')).toHaveCount(1);

  const genericRow = page.locator('[data-testid="inbox-row-agentApprovals"]').filter({ hasText: 'update_task' });
  await expect(genericRow).toHaveCount(1);
  await expect(genericRow.getByTestId('inbox-publish-card')).toHaveCount(0);
  await expect(genericRow.getByTestId('inbox-publish-preview')).toHaveCount(0);

  expect(pageErrors.map((e) => e.message)).toEqual([]);
});

test('approval.preview 为 null 时发布卡显示降级文案而不是空白/原始 null（证伪：空白或渲染 null 即红）', async ({
  page,
}) => {
  const pageErrors: Error[] = [];
  page.on('pageerror', (e) => pageErrors.push(e));
  await seedApi(page, { role: 'admin', rows: [publishRow({ preview: null })] });
  await seedAuth(page, 'admin');

  await page.goto('/inbox');
  await expect(page.getByTestId('inbox-page')).toBeVisible();

  const card = page.getByTestId('inbox-publish-card');
  await expect(card).toBeVisible();
  const preview = card.getByTestId('inbox-publish-preview');
  await expect(preview).toBeVisible();

  const text = (await preview.innerText()).trim();
  expect(text.length, '降级文案不得为空').toBeGreaterThan(0);
  expect(text).not.toContain('null');
  expect(text).not.toContain('undefined');
  // 仍然是一张可用的审批卡：四眼红线与复核入口不因缺预览而消失。
  await expect(card.getByTestId('inbox-publish-four-eyes')).toContainText('系统代理');
  await expect(card.getByTestId('inbox-publish-review')).toHaveAttribute('href', new RegExp(APPROVAL_KEY));

  expect(pageErrors.map((e) => e.message)).toEqual([]);
});
