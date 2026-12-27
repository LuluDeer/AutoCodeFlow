import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test as base, expect, type Route } from '@playwright/test';
import type {
  AgentApproval, AgentGrantInventoryItem, AgentSession, AgentSessionGrant,
  AgentSessionGrantRevocation, AgentStep,
} from '../src/api/agent';

const AT = '2026-10-12T08:30:00.000Z';
const ACCESS = 'journey-offline-access';
const LIST = '/api/agent/sessions';
const CHAT_ID = 'a190c45c-14c8-4756-a28c-4ca674a8d7a9';
const QUESTION = '昨天的日报为什么晚了十分钟？请用一句话说明。';
const CONCLUSION = '日报在等待上游归档，归档完成后已正常送达。';
/** R307：批量撤销确认框里填写的固定原因串（同时用于断言 POST body 与历史展示）。 */
const REVOKE_REASON = '浏览器验收：策略收紧';
const LIST_TITLE = '已结束的归档故障';
const SHARED_TITLE = '夜班任务变更';
// R313 验收截图（/artifacts/ 已 gitignore，不入库）。spec 在 apps/admin-web/e2e/，三层上溯到仓根。
const SCREENSHOT_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../artifacts/verification',
);

function session(id: string, title: string | null, status: string, fields: Partial<AgentSession> = {}): AgentSession {
  return {
    id, title, status, kind: 'incident', createdBy: 'system:event', triggerSource: 'system:event',
    parentSessionId: null, contextJson: null, scopeJson: {}, budgetJson: null, resultJson: null,
    summary: null, errorMessage: null, totalSteps: 0, totalTokensIn: 0, totalTokensOut: 0,
    totalToolCalls: 0, waitingFor: null, createdAt: AT, startedAt: AT, updatedAt: AT, finishedAt: null,
    ...fields,
  };
}

const archived = session('f95ca46b-1ce1-49a5-84f9-a15271645eb0', LIST_TITLE, 'failed', { finishedAt: AT });
const first = session('c7bfce9b-1c52-4954-9757-3b330c086f5c', SHARED_TITLE, 'waiting_input');
const second = session('1fc134d6-5223-4b92-b199-82a8f138daa7', SHARED_TITLE, 'waiting_input');
const stalled = session('b557ac53-212f-41c5-b0ca-b8d401ef3a15', '卡住的指标采集', 'running');
// 新对话永不出现在列表；只在创建成功后通过其 UUID 返回结果。
const listed = [archived, first, second, stalled];
const chat = session(CHAT_ID, null, 'succeeded', {
  kind: 'chat', createdBy: 'user:值班员', triggerSource: 'user:值班员', finishedAt: AT,
  contextJson: { question: QUESTION }, summary: '已定位日报延迟原因。', resultJson: { conclusion: CONCLUSION },
  totalSteps: 1, totalTokensIn: 36, totalTokensOut: 18,
});
const answerStep: AgentStep = {
  id: '225b67f5-9fa0-405e-a08a-f2cb7b55fa11', sessionId: CHAT_ID, seq: 1, role: 'assistant',
  content: CONCLUSION, summary: null, reasoning: null, toolCallsJson: null, toolCallId: null,
  tokensIn: chat.totalTokensIn, tokensOut: chat.totalTokensOut, latencyMs: 120, provider: 'fixture', model: 'demo', createdAt: AT,
};

function approval(owner: AgentSession, id: string, reason: string, taskId: string) {
  const args = JSON.stringify({ taskId });
  const digest = (s: string) => createHash('sha256').update(s).digest('hex');
  return {
    id, sessionId: owner.id, reason, toolName: 'pause_task', status: 'pending',
    approvalKey: `apr-${owner.id}-${digest(`pause_task|${args}`).slice(0, 16)}`,
    argsDigest: digest(args), preview: JSON.stringify({ truncated: false, args }),
    decidedBy: null, decidedAt: null, consumedAt: null, createdAt: AT,
  } satisfies AgentApproval & { preview: string; argsDigest: string };
}

const OTHER_TASK = '0a73b18a-bfbb-4bd6-aee8-6c0a8546d2f8';
const SIBLING_TASK = '2cf1556e-c550-455a-bdc9-25482053bd36';
const TARGET_TASK = '2cb06097-8d57-4c8a-bd83-de61ab980b23';
const target = approval(second, 'fe2653ea-1a06-4f62-8195-c4c5c1c8edfb', '请核对东区日报', TARGET_TASK);
const approvals = [
  approval(first, '66ed3e52-2286-47a7-9d2f-b8fcb7e133d8', '请核对西区日报', OTHER_TASK),
  approval(second, 'bc57c089-b35e-4415-b1cd-e6d1c4e0553f', '请核对东区周报', SIBLING_TASK),
  target,
];

// ── R305：会话级免审授权 / 撤销历史 / 批量撤销的离线夹具 ──────────────────
// 三个业务键刻意用不同工具名，让「stale 行消失、current 行保留」在**文本层**可断言
// （同一工具名两行时，断言只能数行数，读不出是哪一行被撤）。
const EXPIRES_AT = '2026-10-12T09:30:00.000Z';
/** 批量撤销的落库时刻：审计 detail.revokedAt 与撤销历史的 revokedAt/recordedAt 同源。 */
const REVOKED_AT = '2026-10-12T08:45:00.000Z';
const CURRENT_GRANT_KEY = `aprs-${second.id}-current`;
const STALE_GRANT_KEY = `aprs-${second.id}-stale`;
/** 撤销前既已存在的历史行（证明历史面板不是只显示本次新增）。 */
const HISTORY_GRANT_KEY = `aprs-${second.id}-history`;
const CURRENT_TOOL = 'rollback_task_version';
const STALE_TOOL = 'stop_deployment';
const HISTORY_TOOL = 'upgrade_deployment';
/** 面板把审批键渲染成「前 8 位 + …」短码（SessionGrantsPanel/RevocationsPanel 同口径）。 */
const shortKey = (key: string) => `${key.slice(0, 8)}…`;

/** 授权行：`sessionId` 只在本夹具内存态里用于筛选，HTTP 响应体按 DTO 白名单投影掉。 */
type GrantFixture = AgentSessionGrant & { sessionId: string };

const currentGrant: GrantFixture = {
  sessionId: second.id, approvalKey: CURRENT_GRANT_KEY, toolName: CURRENT_TOOL,
  argsDigest: createHash('sha256').update(CURRENT_TOOL).digest('hex'),
  decidedBy: '值班员', decidedAt: AT, expiresAt: EXPIRES_AT, createdAt: AT,
  reason: '回滚到已发布版本', policyState: 'current', usable: true,
};
const staleGrant: GrantFixture = {
  sessionId: second.id, approvalKey: STALE_GRANT_KEY, toolName: STALE_TOOL,
  argsDigest: createHash('sha256').update(STALE_TOOL).digest('hex'),
  decidedBy: '值班员', decidedAt: AT, expiresAt: EXPIRES_AT, createdAt: AT,
  reason: '停止在跑的部署', policyState: 'stale', usable: false,
};
const historyRevocation: AgentSessionGrantRevocation = {
  auditId: 910001, approvalKey: HISTORY_GRANT_KEY, toolName: HISTORY_TOOL,
  originalDecidedBy: '值班员', revokedBy: 'admin', revokedAt: AT, recordedAt: AT,
  reason: null,
};

function reply(route: Route, data: unknown, status = 200) {
  return route.fulfill({ status, headers: { 'access-control-allow-origin': '*' },
    json: { code: status, message: 'success', data } });
}

/**
 * 导出 CSV 表头列序（逐字复制后端
 * `apps/admin-api/src/modules/agent/runtime/agent-grant-inventory-csv.ts` 的
 * `GRANT_INVENTORY_CSV_HEADER`；前端不能跨 app import，故在此逐字镜像。
 * 后端 spec 钉住同一字面量，两处改动必须同步。
 */
const GRANT_INVENTORY_CSV_HEADER = [
  'sessionId', 'sessionTitle', 'sessionCreatedBy', 'approvalKey', 'toolName',
  'decidedBy', 'decidedAt', 'expiresAt', 'createdAt', 'policyState', 'usable',
] as const;

/**
 * CSV 单元格转义（与后端 `common/utils/csv-export.util.ts#escapeCsvCell` 同口径）：
 * 公式前缀字符（= + - @ \t \r）先补单引号，再按 RFC 4180 包裹引号。
 */
function escapeCsvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  let s = String(value);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  if (s.includes(',') || s.includes('"') || s.includes('\n') || s.includes('\r')) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

type Role = 'admin' | 'user';
/** 撤销写请求留痕：`raw` 为原始请求 body（null = 完全无 body）；`reason` 为解析后的可选原因。 */
type RevokePostTrace = { raw: string | null; reason: string | null };
type Traffic = {
  creates: unknown[];
  agentRequests: string[];
  grantRevokePosts: number;
  revokeStalePosts: RevokePostTrace[];
  singleRevokePosts: { raw: string | null }[];
  /** R310：免审授权盘点读面请求留痕（含 query 串），用于断言过滤键真的进了 URL。 */
  inventoryReads: string[];
  /** R314：盘点 CSV 导出请求留痕（含 query 串），用于断言筛选进 URL、不带 page/pageSize。 */
  inventoryExports: string[];
};
// 普通用户收件箱只读渲染会读到的端点。counts / approvals/pending 后端方法级
// @Roles(ADMIN, USER) 明确放行（agent.controller.ts:1063、1093）；另三条是已知
// 前端越权读缺口：InboxPage 对 USER 仍会请求，后端类级 @Roles(ADMIN) 的真实防线
// 是 403。本用例只验 UI 路径不验后端权限：记 403、不计入 agentRequests、不阻断，
// 也绝不给成功空数据假装有权。
const USER_AGENT_READS: ReadonlySet<string> = new Set([
  '/api/agent/kill-switch/active',
  '/api/agent/inbox/counts',
  '/api/agent/approvals/pending',
  '/api/agent/sessions',
  '/api/agent/sessions/backlogged',
  '/api/agent/sessions/queue-stall',
]);
const USER_AGENT_ADMIN_ONLY_READS: ReadonlySet<string> = new Set([
  '/api/agent/sessions',
  '/api/agent/sessions/backlogged',
  '/api/agent/sessions/queue-stall',
]);
const test = base.extend<{ accountRole: Role; api: Traffic }>({
  accountRole: ['admin', { option: true }],
  // Playwright 每例一个 BrowserContext，sessionStorage 自然为空。只在新上下文建种子；
  // 刷新不重复写 storage，以便真实验证 profile 补齐、路由及详情的冷启动。
  storageState: async ({ baseURL }, provide) => {
    await provide({ cookies: [], origins: [{ origin: new URL(baseURL!).origin, localStorage: [
      { name: 'autoflow-lang', value: 'zh' },
      { name: 'autoflow-auth', value: JSON.stringify({
        state: { token: ACCESS, refreshToken: 'journey-offline-refresh', user: null }, version: 0,
      }) },
    ] }] });
  },
  api: [async ({ context, baseURL, accountRole }, use) => {
    const origin = new URL(baseURL!).origin;
    const traffic: Traffic = {
      creates: [], agentRequests: [], grantRevokePosts: 0,
      revokeStalePosts: [], singleRevokePosts: [], inventoryReads: [], inventoryExports: [],
    };
    // R305：授权面内存态。批量撤销必须**改这份状态**，否则撤销后的重拉会读到
    // 旧的 stale 行，「列表已收口」的断言就变成假绿（页面看起来没变化也能过）。
    const grants: GrantFixture[] = [{ ...currentGrant }, { ...staleGrant }];
    const revocations: AgentSessionGrantRevocation[] = [{ ...historyRevocation }];
    // R310：全局免审授权盘点内存态。3 行：2 行 current（alice，不同业务键）、
    // 1 行 stale/不可用（bob）。到期时间用相对当前时间的动态值，避免静态过期时间
    // 让「到期时间」列读起来像缺陷。
    const inventoryNow = Date.now();
    const inventory: AgentGrantInventoryItem[] = [
      {
        sessionId: second.id, sessionTitle: SHARED_TITLE, sessionCreatedBy: 'user:alice',
        approvalKey: 'aprs-inv-alice-rollback', toolName: 'rollback_task_version',
        decidedBy: '值班员', decidedAt: AT, expiresAt: new Date(inventoryNow + 6 * 3600e3).toISOString(),
        createdAt: AT, policyState: 'current', usable: true,
      },
      {
        sessionId: first.id, sessionTitle: SHARED_TITLE, sessionCreatedBy: 'user:alice',
        approvalKey: 'aprs-inv-alice-pause', toolName: 'pause_task',
        decidedBy: '值班员', decidedAt: AT, expiresAt: new Date(inventoryNow + 3 * 24 * 3600e3).toISOString(),
        createdAt: AT, policyState: 'current', usable: true,
      },
      {
        sessionId: second.id, sessionTitle: LIST_TITLE, sessionCreatedBy: 'user:bob',
        approvalKey: 'aprs-inv-bob-stop', toolName: 'stop_deployment',
        decidedBy: '值班员', decidedAt: AT, expiresAt: new Date(inventoryNow + 8 * 24 * 3600e3).toISOString(),
        createdAt: AT, policyState: 'stale', usable: false,
      },
    ];
    // R314：导出 CSV 的独立内存态，与列表 `inventory` 解耦。页面表格保持干净，
    // 导出响应里放一个公式注入脏值（sessionTitle），证明导出内容由服务端组装、
    // 不是前端自己拼的。三态 usable：true / false / 空串（null）；decidedAt null → 空串。
    const exportInventory = [
      {
        sessionId: second.id, sessionTitle: SHARED_TITLE, sessionCreatedBy: 'user:alice',
        approvalKey: 'aprs-inv-alice-rollback', toolName: 'rollback_task_version',
        decidedBy: '值班员', decidedAt: AT, expiresAt: new Date(inventoryNow + 6 * 3600e3).toISOString(),
        createdAt: AT, policyState: 'current' as const, usable: true,
      },
      {
        sessionId: first.id, sessionTitle: '=HYPERLINK("http://evil","x")', sessionCreatedBy: 'user:alice',
        approvalKey: 'aprs-inv-alice-pause', toolName: 'pause_task',
        decidedBy: '值班员', decidedAt: AT, expiresAt: new Date(inventoryNow + 3 * 24 * 3600e3).toISOString(),
        createdAt: AT, policyState: 'current' as const, usable: false,
      },
      {
        sessionId: second.id, sessionTitle: LIST_TITLE, sessionCreatedBy: 'user:bob',
        approvalKey: 'aprs-inv-bob-stop', toolName: 'stop_deployment',
        decidedBy: '值班员', decidedAt: null, expiresAt: new Date(inventoryNow + 8 * 24 * 3600e3).toISOString(),
        createdAt: AT, policyState: 'stale' as const, usable: null,
      },
    ];
    const unexpected: string[] = [];
    await context.routeWebSocket(/.*/, () => { /* 不连接上游，包括开发服务器的 HMR。 */ });
    await context.route('**/*', async (route) => {
      const req = route.request();
      const { origin: host, pathname: path, searchParams: q } = new URL(req.url());
      const method = req.method();
      const block = (why: string) => {
        unexpected.push(`${method} ${path}: ${why}`);
        return route.abort('blockedbyclient');
      };
      // 仅页面及同源静态资源直通（包括 Vite 开发模式的 module preload）。
      // 不能用 **/api/** 匹配开发资源 /src/api/*.ts，也不放行未列出的 API 或模型请求。
      if (!path.startsWith('/api/')) {
        const document = req.isNavigationRequest() && ['/agent-sessions', '/agent-grants', '/inbox', '/login'].includes(path);
        const asset = path === '/acf-fox.svg' // 品牌组件也会以 fetch 读取同一静态 SVG
          || /^\/(?:@vite\/|@id\/|@fs\/|@react-refresh$|src\/|assets\/|node_modules\/|favicon\.ico$)/.test(path);
        return host === origin && method === 'GET' && (document || asset)
          ? route.continue() : block('非前端资源');
      }
      if (method === 'OPTIONS') return route.fulfill({ status: 204, headers: {
        'access-control-allow-origin': origin, 'access-control-allow-methods': 'GET,POST,OPTIONS',
        'access-control-allow-headers': 'authorization,content-type',
      } });
      // SSE/EventSource 不能设置 Authorization 头：产品用 ?ticket= 短效票据建流，
      // 这与 POST /auth/sse-ticket 配套（30 秒有效、仅 /stream 路由读取）。
      const viaTicket = method === 'GET' && path.endsWith('/stream') && q.has('ticket');
      if (req.headers().authorization !== `Bearer ${ACCESS}` && !viaTicket) return block('缺少测试会话的认证头');
      // agentRequests 只记录普通用户无权访问的 ADMIN-only Agent 数据；
      // USER 可读端点不计入、不阻断（后端 @Roles(ADMIN, USER) 明确放行）。
      if (path.startsWith('/api/agent/')) {
        const userRead = accountRole !== 'admin' && USER_AGENT_READS.has(path);
        if (!userRead) traffic.agentRequests.push(`${method} ${path}`);
        if (accountRole !== 'admin' && !userRead) {
          return block('普通用户请求了 ADMIN-only Agent API');
        }
        // 已知前端越权读缺口的真实后端防线：类级 ADMIN-only 端点对 USER 返回 403，
        // 让 InboxPage 走 error 态承接；不在这里发 200 空数据伪装成有权。
        if (userRead && USER_AGENT_ADMIN_ONLY_READS.has(path)) {
          return route.fulfill({ status: 403, headers: {
            'access-control-allow-origin': '*',
          }, json: { code: 403, message: 'Forbidden', data: null } });
        }
      }
      if (method === 'POST' && path === LIST) {
        traffic.creates.push(req.postDataJSON());
        return reply(route, { id: CHAT_ID, status: 'pending' }, 201);
      }
      // SSE 日志流建连前先换 ticket（产品 R438：/api/execution-logs/stream 只认
      // ticket，REST 日志端点仍拒绝）。这是只读流的前置写操作，不是越权写。
      if (method === 'POST' && path === '/api/auth/sse-ticket') {
        return reply(route, { ticket: 'journey-offline-sse-ticket', expiresAt: new Date(Date.now() + 30_000).toISOString() }, 201);
      }
      // R305：会话级免审授权读面 / 撤销历史读面 / 批量撤销写面。
      // 写面必须走真实 POST：这是本项目「浏览器验收也要断言副作用」的要求，不能
      // 用「面板看起来消失了」代替。未声明的写操作仍会被下面的兜底拦截判红。
      const grantsPath = /^\/api\/agent\/sessions\/([^/]+)\/(grants|grant-revocations)$/.exec(path);
      if (method === 'GET' && grantsPath) {
        const sid = grantsPath[1];
        if (grantsPath[2] === 'grants') {
          // 按 DTO 白名单显式投影：`sessionId` 只在本夹具内存里用于筛选，不出现
          // 在响应体里（与后端 10 键投影同形，避免夹具偷偷多给字段掩盖缺陷）。
          return reply(route, grants.filter((g) => g.sessionId === sid).map((g) => ({
            approvalKey: g.approvalKey, toolName: g.toolName, argsDigest: g.argsDigest,
            decidedBy: g.decidedBy, decidedAt: g.decidedAt, expiresAt: g.expiresAt,
            createdAt: g.createdAt, reason: g.reason,
            policyState: g.policyState, usable: g.usable,
          })));
        }
        // R307：每行第 8 键 `reason: string | null`；旧审计行无原因 ⇒ null（前端渲染 —）。
        return reply(route, revocations.map((row) => ({ ...row, reason: row.reason ?? null })));
      }
      // R310/R311：全局免审授权盘点读面（只读）。未传的过滤键不进 query；summary 按
      // username/toolName 过滤后的全集统计、**不受 policyState 影响**（KPI 数字稳定），
      // items 与 total 才受 policyState 过滤；unknown 恒 0，避免误触 warning 条。
      if (method === 'GET' && path === '/api/agent/grants') {
        traffic.inventoryReads.push(req.url());
        const username = q.get('username')?.trim() ?? '';
        const toolName = q.get('toolName')?.trim() ?? '';
        const policyState = q.get('policyState')?.trim() ?? '';
        const base = inventory.filter((r) =>
          (!username || r.sessionCreatedBy === `user:${username}`)
          && (!toolName || r.toolName === toolName));
        const filtered = policyState
          ? base.filter((r) => r.policyState === policyState) : base;
        const page = Math.max(1, Number(q.get('page') || 1));
        const pageSize = Number(q.get('pageSize') || 20);
        const within24h = (iso: string | null): boolean => {
          if (!iso) return false;
          const diff = Date.parse(iso) - Date.now();
          return diff >= 0 && diff <= 24 * 3600e3;
        };
        const summary = {
          total: base.length,
          current: base.filter((r) => r.policyState === 'current').length,
          stale: base.filter((r) => r.policyState === 'stale').length,
          unknown: 0,
          expiringSoon: base.filter((r) => within24h(r.expiresAt)).length,
        };
        const items = filtered.slice((page - 1) * pageSize, page * pageSize).map((r) => ({ ...r }));
        return reply(route, { items, total: filtered.length, page, pageSize, summary });
      }
      // R314：盘点 CSV 导出（离线夹具）。只带已应用的 username/toolName/policyState，
      // 不带 page/pageSize；BOM / 11 列表头 / `\n` 换行 / 末尾保留一个换行 / 公式注入前缀
      // 与后端 `agent-grant-inventory-csv.ts` 逐字对齐；响应头与控制器 exportGrantsCsv 一致。
      if (method === 'GET' && path === '/api/agent/grants/export') {
        traffic.inventoryExports.push(req.url());
        const username = q.get('username')?.trim() ?? '';
        const toolName = q.get('toolName')?.trim() ?? '';
        const policyState = q.get('policyState')?.trim() ?? '';
        const base = exportInventory.filter((r) =>
          (!username || r.sessionCreatedBy === `user:${username}`)
          && (!toolName || r.toolName === toolName));
        const filtered = policyState ? base.filter((r) => r.policyState === policyState) : base;
        const usableCell = (v: boolean | null) => (v === null ? '' : v ? 'true' : 'false');
        const rowOf = (r: (typeof exportInventory)[number]) => [
          r.sessionId, r.sessionTitle, r.sessionCreatedBy, r.approvalKey, r.toolName,
          r.decidedBy, r.decidedAt ?? '', r.expiresAt, r.createdAt, r.policyState, usableCell(r.usable),
        ];
        const lines = [
          [...GRANT_INVENTORY_CSV_HEADER].join(','),
          ...filtered.map((r) => rowOf(r).map(escapeCsvCell).join(',')),
        ];
        const csv = `\uFEFF${lines.join('\n')}\n`;
        return route.fulfill({
          status: 200,
          headers: {
            'access-control-allow-origin': '*',
            'access-control-expose-headers': 'x-result-truncated, x-result-limit',
            'content-type': 'text/csv; charset=utf-8',
            'content-disposition': 'attachment; filename="agent-session-grants.csv"',
            'cache-control': 'no-store',
            // R315：与后端控制器同款截断/上限/审计头；CORS 已 expose 前两个。
            'x-result-truncated': '0',
            'x-result-limit': '10000',
            'x-audit-recorded': '1',
          },
          body: Buffer.from(csv, 'utf8'),
        });
      }
      const revokeStalePath = /^\/api\/agent\/sessions\/([^/]+)\/grants\/revoke-stale$/.exec(path);
      if (method === 'POST' && revokeStalePath) {
        traffic.grantRevokePosts += 1;
        const sid = revokeStalePath[1];
        // R307：留痕实际发出的 body——未填原因时前端不发 body（postData 为 null），
        // 填了才发 `{ reason }`。与页面对等的 trim 口径：空串视为未填。
        const raw = req.postData();
        const parsed = raw ? req.postDataJSON() : null;
        const reason = parsed && typeof parsed.reason === 'string' && parsed.reason.trim()
          ? parsed.reason.trim() : null;
        traffic.revokeStalePosts.push({ raw, reason });
        const doomed = grants.filter((g) => g.sessionId === sid && (g.policyState ?? 'unknown') === 'stale');
        for (let i = grants.length - 1; i >= 0; i -= 1) {
          if (doomed.includes(grants[i])) grants.splice(i, 1);
        }
        const revoked = doomed.map((g) => ({
          approvalKey: g.approvalKey, toolName: g.toolName,
          revokedBy: 'admin', revokedAt: REVOKED_AT,
        }));
        revoked.forEach((row, index) => revocations.unshift({
          auditId: 910100 + index, approvalKey: row.approvalKey, toolName: row.toolName,
          originalDecidedBy: '值班员', revokedBy: row.revokedBy,
          revokedAt: row.revokedAt, recordedAt: row.revokedAt, reason,
        }));
        return reply(route, {
          revokedCount: revoked.length, skippedCount: 0, revoked, skipped: [],
          auditRecorded: true, auditFailures: [],
        }, 201);
      }
      // R307 对照证据：单行撤销（不填原因时与改造前一致——无 body POST）。
      const revokeOnePath = /^\/api\/agent\/sessions\/([^/]+)\/grants\/([^/]+)\/revoke$/.exec(path);
      if (method === 'POST' && revokeOnePath) {
        const [, sid, approvalKey] = revokeOnePath;
        const rawOne = req.postData();
        traffic.singleRevokePosts.push({ raw: rawOne });
        const idx = grants.findIndex((g) => g.sessionId === sid && g.approvalKey === approvalKey);
        const revokedOne = idx >= 0 ? grants.splice(idx, 1)[0] : undefined;
        if (revokedOne) {
          revocations.unshift({
            auditId: 910200, approvalKey: revokedOne.approvalKey, toolName: revokedOne.toolName,
            originalDecidedBy: '值班员', revokedBy: 'admin',
            revokedAt: REVOKED_AT, recordedAt: REVOKED_AT, reason: null,
          });
        }
        return reply(route, { ok: true, approvalKey }, 201);
      }
      if (method !== 'GET') return block('意外的写操作');
      // 会话事件流：EventSource 带 ?ticket= 建连，离线夹具返回一条注释帧即可，
      // 不能让未登记的流请求把用例判红（审批深链/窄屏都会触发订阅）。
      if (method === 'GET' && /^\/api\/agent\/sessions\/[^/]+\/stream$/.test(path)) {
        return route.fulfill({ status: 200, headers: {
          'access-control-allow-origin': '*', 'content-type': 'text/event-stream',
        }, body: ': offline\n\n' });
      }
      switch (path) {
        case '/api/auth/profile': return reply(route, { id: 7, username: '值班员', role: accountRole });
        case '/api/projects': case '/api/metrics/failures': return reply(route, []);
        // 收件箱主动汇报面板的员工下拉：ADMIN / USER 均可读，USER 仅见 id/name/status。
        // 只登记下拉请求的第一页；空名册不触发默认选中员工后的汇报、静音查询。
        case '/api/employees':
          if (q.size !== 2 || q.get('page') !== '1' || q.get('pageSize') !== '100') return block('意外的员工列表查询');
          return reply(route, { data: [], total: 0, page: 1, pageSize: 100 });
        case '/api/app-deployments/approvals/pending': return reply(route, { data: [], total: 0 });
        // R278：顶栏徽标唯一计数源（AgentInboxCountsResponseDto，扁平、非 {counts} 包裹）。
        // 全 0 是安全空值；failedWindowHours 必须正数（0 会退化成默认窗口的运动量）。
        case '/api/agent/inbox/counts': return reply(route, {
          pendingApprovals: 0, waitingSessions: 0, stalled: 0, backlogged: 0, backlogTruncated: false,
          deployments: 0, queueStall: 0, failedSessions: 0, failedWindowHours: 24, degraded: false,
        });
        // R280：升级澄清总数（readSopClarificationTotal 读 total；D3 口径 0=已读过且确认为零）。
        case '/api/sop/clarifications/pending': return reply(route, {
          items: [], data: [], total: 0, returned: 0, truncated: false, degraded: false,
        });
        // R286：阻塞工单总数（readSopBlockedTotal 读 total；DTO 无 count 字段，不能写 count）。
        case '/api/sop/assignments/lagging': return reply(route, {
          items: [], data: [], total: 0, returned: 0, truncated: false, degraded: false,
        });
        // R278：收件箱 agentApprovals 行来自本路由的 items（不是 app-deployments 那条）。
        // 必须带齐 3 张 fixture 审批单，窄屏用例 :191 才能按 reason 精确命中 target。
        case '/api/agent/approvals/pending': return reply(route, {
          items: approvals.map((a) => ({
            approvalKey: a.approvalKey, sessionId: a.sessionId,
            sessionTitle: listed.find(s => s.id === a.sessionId)?.title ?? null,
            toolName: a.toolName, reason: a.reason, createdAt: a.createdAt,
            preview: a.preview, argsDigest: a.argsDigest,
          })),
          total: approvals.length, sessionTotal: new Set(approvals.map(a => a.sessionId)).size,
          returned: approvals.length, truncated: false, degraded: false,
        });
        case '/api/agent/budget': return reply(route, { maxSteps: 12, maxTokens: 4000, maxToolCalls: 6, wallClockMs: 60_000 });
        // R359：顶栏通知铃挂载即拉未读计数、展开才拉列表。离线桩给安全空值：
        // 不登记这两条会让「未登记请求」判红（run 48632468920：10 例全挂在
        // afterEach 的 unexpected 断言上，而非业务断言）。
        // 全站壳层挂件：停火开关摘要与运行公告。两者对所有登录角色只读；
        // 离线桩给安全空值，避免布局挂载时的未登记请求把用例判红。
        case '/api/agent/kill-switch/active': return reply(route, {
          anyActive: false, globalPaused: false, global: null,
          activeProjects: [], activeProjectCount: 0, checkedAt: new Date().toISOString(),
        });
        case '/api/runtime-ops/banners/active': return reply(route, []);
        case '/api/user-notifications/unread-count': return reply(route, { count: 0 });
        case '/api/user-notifications': return reply(route, { data: [], total: 0, page: 1, pageSize: 10 });
        case `${LIST}/backlogged`: return reply(route, { sessionIds: [], count: 0, probed: 0, truncated: false });
        case `${LIST}/queue-stall`: return reply(route, {
          stalled: false, reason: null, pendingJobs: 0, degraded: false, degradedCounts: false, workersKnown: true,
        });
        case `${LIST}/queue-idle`: return reply(route, {
          idleStuck: false, oldestAgeMs: 0, thresholdMs: 120_000, waitingCount: 0, retried: false,
          suppressedBy: null, degraded: false,
        });
        case LIST: {
          const rows = listed.filter(s => (!q.has('kind') || s.kind === q.get('kind'))
            && (!q.has('status') || s.status === q.get('status')) && (q.get('stalled') !== '1' || s.id === stalled.id));
          const size = Number(q.get('pageSize') || 20);
          const start = (Number(q.get('page') || 1) - 1) * size;
          return reply(route, { items: rows.slice(start, start + size), total: rows.length });
        }
      }
      const match = /^\/api\/agent\/sessions\/([^/]+)(\/approvals)?$/.exec(path);
      if (match) {
        const s = match[1] === CHAT_ID && traffic.creates.length ? chat : listed.find(row => row.id === match[1]);
        if (s) return reply(route, match[2] ? approvals.filter(a => a.sessionId === s.id)
          : { session: s, steps: s.id === CHAT_ID ? [answerStep] : [], toolCalls: [], children: [] });
      }
      return block('没有对应的离线响应');
    });
    await use(traffic);
    expect(unexpected, '未登记请求均已拦截，没有转发给后端').toEqual([]);
  }, { auto: true }],
});

test.use({ locale: 'zh-CN', serviceWorkers: 'block' });
function sessionUrl(params: Record<string, string | null>) {
  return (url: URL) => url.pathname === '/agent-sessions'
    && Object.entries(params).every(([key, value]) => url.searchParams.get(key) === value);
}

test.describe('Agent 会话交付', { tag: '@agent-journey' }, () => {
  test('提交普通文字，直接读新会话；刷新仍能查看，关闭回到原筛选', { tag: '@desktop' }, async ({ page, api }) => {
    const filters = { kind: 'incident', status: 'failed' };
    await page.goto('/agent-sessions?kind=incident&status=failed');
    await expect(page.getByText(LIST_TITLE, { exact: true })).toBeVisible();
    await page.getByRole('button', { name: '新建会话' }).click();
    const form = page.getByRole('dialog', { name: /新建.*会话/ });
    await form.getByLabel(/问题|目标/).fill(QUESTION);
    await form.getByRole('button', { name: '新建会话' }).click();
    await expect.poll(() => api.creates).toEqual([expect.objectContaining({
      kind: 'chat', context: expect.objectContaining({ question: QUESTION }),
    })]);
    await expect(page).toHaveURL(sessionUrl({ ...filters, session: CHAT_ID }));
    await expect(form).toBeHidden();
    const drawer = page.getByRole('dialog');
    await expect(drawer.getByRole('region', { name: '本次问题' }).getByText(QUESTION, { exact: true })).toBeVisible();
    await expect(drawer.getByRole('region', { name: 'Agent 答复' }).getByText(CONCLUSION, { exact: true })).toBeVisible();
    await drawer.getByRole('tab', { name: '上下文与结论' }).click();
    const result = drawer.getByRole('tabpanel', { name: '上下文与结论' });
    await expect(result).toContainText(QUESTION);
    await expect(result).toContainText(CONCLUSION);

    await page.reload();
    await expect(page).toHaveURL(sessionUrl({ ...filters, session: CHAT_ID, tab: 'meta' }));
    await expect(result).toContainText(CONCLUSION);
    await drawer.getByRole('button', { name: /关闭|close/i }).click();
    await expect(drawer).toBeHidden();
    await expect(page).toHaveURL(sessionUrl({ ...filters, session: null, tab: null }));
    await expect(page.getByText(LIST_TITLE, { exact: true })).toBeVisible();
    await expect(page.getByText(SHARED_TITLE, { exact: true })).toHaveCount(0);
    expect(api.creates).toHaveLength(1); // 刷新/关闭不能重放创建
  });

  test('批量撤销策略失效授权：面板确认 → 列表收口 → 历史面板留痕', { tag: '@desktop' }, async ({ page, api }) => {
    await page.goto(`/agent-sessions?session=${second.id}&tab=approvals`);
    const drawer = page.getByRole('dialog');
    // 等授权面板真正装配完（标题 + 两行策略状态）：否则下面的「stale 消失」可能
    // 只是面板还没加载完的假绿。
    await expect(drawer.getByText('本会话生效的免审授权', { exact: true })).toBeVisible();
    await expect(drawer.getByText('策略已变更，需重新审批', { exact: true })).toBeVisible();
    await expect(drawer.getByText('当前策略有效', { exact: true })).toBeVisible();
    // R306：授权治理是次级信息，面板必须在审批表**下方**。这条断言钉住信息层级——
    // R305 的窄屏回归根因就是授权面板压在审批表上方，390px 首屏被它占满、审批行被挤出。
    const approvalsTable = drawer.getByRole('table').first();
    const tableBox = await approvalsTable.boundingBox();
    const grantsTitleBox = await drawer.getByText('本会话生效的免审授权', { exact: true }).boundingBox();
    expect(tableBox, '审批表应已渲染').not.toBeNull();
    expect(grantsTitleBox, '授权面板标题应已渲染').not.toBeNull();
    expect(grantsTitleBox!.y).toBeGreaterThan(tableBox!.y);
    // R303 入口只数 stale：stale 1 条 ⇒ 按钮文案带 (1)。
    const bulk = drawer.getByRole('button', { name: '撤销全部已失效（1）' });
    await expect(bulk).toBeVisible();
    // 撤销前不得有写请求（任何未登记的 POST 会被夹具拦截并计入 unexpected）。
    expect(api.grantRevokePosts).toBe(0);

    await bulk.click();
    // 二次确认：正文必须写清「只撤失效的、有效的保持不动、在跑的不受影响」。
    const confirm = page.locator('.ant-modal-confirm');
    // 标题在 DOM 里出现两次（`role=dialog` 的 id 标题 + 可见的 confirm 标题），
    // 用类名收敛到那一个，避免 strict mode 双命中。
    await expect(confirm.locator('.ant-modal-confirm-title'))
      .toHaveText('撤销全部已失效授权？');
    await expect(confirm).toContainText('只撤销策略已变更的授权');
    await expect(confirm).toContainText('当前策略仍有效的授权保持不动');
    await expect(confirm).toContainText('正在执行的调用不受影响');

    // R307：先在确认框里填原因，再点确认（命令式 Modal.confirm 的 content 是独立渲染树，
    // 受控 state 经 ref 回写 onOk；顺序不能反，点完再填读不到）。
    const reasonInput = confirm.getByLabel('撤销原因');
    await expect(reasonInput).toBeVisible();
    await reasonInput.fill(REVOKE_REASON);
    // 抓取真实发出的请求对象断言 body JSON；既有夹具路由保留响应改写，不另断链。
    const bulkRequestPromise = page.waitForRequest((req) =>
      req.method() === 'POST' && /\/grants\/revoke-stale$/.test(req.url()));
    await confirm.getByRole('button', { name: '撤销全部' }).click();
    const bulkRequest = await bulkRequestPromise;
    const bulkBody = bulkRequest.postDataJSON();
    expect(bulkBody, '批量撤销 body 应只带填写的原因').toEqual({ reason: REVOKE_REASON });

    // 真实 POST 只发生一次（防重入：按钮在途 loading+disabled）。poll 等到路由
    // handler 真正跑完，再读夹具侧留痕（waitForRequest 先于 handler 体 resolve，
    // 直接读数组会撞竞态）。
    await expect.poll(() => api.grantRevokePosts).toBe(1);
    // 夹具侧留痕与请求对象对等：原始 body 非空，解析出的 reason 与输入一致。
    expect(api.revokeStalePosts).toHaveLength(1);
    expect(api.revokeStalePosts[0].reason).toBe(REVOKE_REASON);
    expect(api.revokeStalePosts[0].raw, '填了原因才发 body').not.toBeNull();
    // toast 如实报数，不是「看起来成功」。
    await expect(page.getByText('已撤销 1 条授权，跳过 0 条')).toBeVisible();

    // 列表自动收口：stale 行从**授权表**消失、current 行仍在、批量入口消失（staleCount 归零）。
    // R308：撤销历史现在会立即刷新，被撤工具名会同时出现在下方历史表里 ⇒「消失」必须
    // 限定在授权表内（按「策略状态」列头定位），否则会把自己刚写进历史的行当成残留。
    const grantsTable = drawer.getByRole('table').filter({ hasText: '策略状态' }).first();
    await expect(grantsTable).toBeVisible();
    await expect(grantsTable.getByText('策略已变更，需重新审批')).toHaveCount(0);
    await expect(grantsTable.getByText('当前策略有效', { exact: true })).toBeVisible();
    await expect(grantsTable.getByText(STALE_TOOL, { exact: true })).toHaveCount(0);
    await expect(grantsTable.getByText(CURRENT_TOOL, { exact: true })).toBeVisible();
    await expect(drawer.getByRole('button', { name: /撤销全部已失效/ })).toHaveCount(0);

    // ── R308 撤销历史自动刷新（不再整页重载）────────────────────────────
    // 历史面板挂在审批 tab 里、antd 非激活页签**保持挂载**：撤销成功后面板靠页面的
    // `revocationRefreshToken` 就地重拉，切走再切回只是重新显示（不会重挂载、不会
    // 重新发请求）。这里**不用 page.reload()**——整页重载也能让数据出现，但那是
    // 「刷新就有了」，证明不了 token 生效；切 tab 回来即出现才是本轮要的证据。
    await drawer.getByRole('tab', { name: /推理步骤/ }).click();
    await expect(drawer.getByRole('tab', { name: /推理步骤/ })).toHaveAttribute('aria-selected', 'true');
    await drawer.getByRole('tab', { name: /审批单/ }).click();
    await expect(drawer.getByRole('tabpanel', { name: /审批单/ })).toBeVisible();
    await expect(drawer.getByText('撤销授权历史', { exact: true })).toBeVisible();
    // 三个业务键共享 `aprs-1fc…` 前 8 位短码，单行定位必须再用工具名消歧。
    const staleRow = drawer.getByRole('row')
      .filter({ hasText: shortKey(STALE_GRANT_KEY) })
      .filter({ hasText: STALE_TOOL });
    await expect(staleRow).toBeVisible();
    await expect(staleRow).toContainText('admin');
    // R307：原因列（第 5 列）展示本次填写的原因；ellipsis 单元格按单元格文本收敛，
    // 不放大到全文（Tooltip / title 属性可能重复出现长文本）。
    const staleReasonCell = staleRow.getByRole('cell').nth(4);
    await expect(staleReasonCell).toHaveText(REVOKE_REASON);
    // 撤销前的历史行仍在（历史是追加，不是被本次结果覆盖）；同样按工具名与短码消歧。
    const historyRow = drawer.getByRole('row')
      .filter({ hasText: shortKey(HISTORY_GRANT_KEY) })
      .filter({ hasText: HISTORY_TOOL });
    await expect(historyRow).toBeVisible();

    // ── R307 对照证据：单行撤销不填原因 ─────────────────────────────────
    // 批量收口后仅剩 current 行；走该行「撤销」入口，确认框里不输入任何内容就确认。
    // antd autoInsertSpaceInButton 会给两字按钮插空格（可访问名为「撤 销」），用正则收敛。
    const singleButton = drawer.getByRole('button', { name: /撤\s*销/ });
    await expect(singleButton).toBeVisible();
    const singleRequestPromise = page.waitForRequest((req) =>
      req.method() === 'POST' && /\/grants\/[^/]+\/revoke$/.test(req.url()));
    await singleButton.click();
    const singleConfirm = page.locator('.ant-modal-confirm');
    await expect(singleConfirm.locator('.ant-modal-confirm-title'))
      .toHaveText('撤销该免审授权');
    // 不填原因：原因输入框保持空值。
    await expect(singleConfirm.getByLabel('撤销原因')).toHaveValue('');
    await singleConfirm.getByRole('button', { name: /确\s*认/ }).click();
    const singleRequest = await singleRequestPromise;
    // 未填原因 ⇒ 前端不发 body（与改造前一致）；请求对象侧断言无 body。
    expect(singleRequest.postData(), '无原因时 POST 不得带 body').toBeNull();
    // 夹具侧留痕同样为 null（poll 等到 handler 跑完，避开 waitForRequest 竞态）。
    await expect.poll(() => api.singleRevokePosts).toEqual([{ raw: null }]);

    // R308：同样不重载——单行撤销成功后 token 再 bump 一次，历史面板就地重拉；
    // 切走再切回让表格可见。无原因的单行撤销在原因列渲染占位符 —。
    await drawer.getByRole('tab', { name: /推理步骤/ }).click();
    await drawer.getByRole('tab', { name: /审批单/ }).click();
    await expect(drawer.getByText('撤销授权历史', { exact: true })).toBeVisible();
    const currentRow = drawer.getByRole('row')
      .filter({ hasText: shortKey(CURRENT_GRANT_KEY) })
      .filter({ hasText: CURRENT_TOOL });
    await expect(currentRow).toBeVisible();
    const currentReasonCell = currentRow.getByRole('cell').nth(4);
    await expect(currentReasonCell).toHaveText('—');
    // 批量撤销的原因行仍在（历史是追加，不是被覆盖）。
    const staleRowAfterReload = drawer.getByRole('row')
      .filter({ hasText: shortKey(STALE_GRANT_KEY) })
      .filter({ hasText: STALE_TOOL });
    await expect(staleRowAfterReload).toBeVisible();
    expect(api.grantRevokePosts).toBe(1); // 切 tab / 重拉不得重放写请求
  });

  test.describe('免审授权总览', { tag: '@desktop' }, () => {
    test('从侧栏进入盘点页：KPI 汇总、表格状态、会话链接、发起人过滤均接通，且无写请求',
      async ({ page, api }) => {
        // 先落在会话列表页，再从侧栏点「免审授权」进入（不直接 goto，验路由与侧栏接线）。
        await page.goto('/agent-sessions');
        // 新 IA 把免审授权归入「质量与安全」子菜单；桌面侧栏默认展开分组，
        // 兼容折叠态：点击分组标题展开后再找菜单项。
        const grantsItem = page.locator('.ant-menu-item').filter({ hasText: /免\s*审\s*授权/ });
        if (!(await grantsItem.first().isVisible().catch(() => false))) {
          await page.locator('.ant-menu-submenu-title').filter({ hasText: /质量与安全/ }).first().click();
        }
        await expect(grantsItem.first()).toBeVisible();
        await grantsItem.first().click();
        await expect(page).toHaveURL(/\/agent-grants/);

        // 页面头（PageHeader）视觉统一后，操作组与整个标题+描述块垂直居中
        // （.acf-page-header-row 的 align-items:center）；导出/刷新按钮在视口内。
        const descBox = await page.getByTestId('grant-toolbar-desc').boundingBox();
        const actionsBox = await page.getByTestId('grant-toolbar-actions').boundingBox();
        const headingBox = await page.locator('.acf-page-header-row .acf-page-heading').boundingBox();
        expect(descBox, '描述块已渲染').not.toBeNull();
        expect(actionsBox, '按钮组已渲染').not.toBeNull();
        expect(headingBox, '标题块已渲染').not.toBeNull();
        const actionsCenter = actionsBox!.y + actionsBox!.height / 2;
        const headingCenter = headingBox!.y + headingBox!.height / 2;
        expect(Math.abs(actionsCenter - headingCenter)).toBeLessThanOrEqual(4);
        const exportBtn = page.getByRole('button', { name: /导\s*出\s*CSV/ });
        const refreshBtn = page.getByRole('button', { name: /刷\s*新/ });
        await expect(exportBtn).toBeInViewport();
        await expect(refreshBtn).toBeInViewport();

        // 统计卡：按标签作用域取数，不用全局 getByText('3')（分页「共 3 条」等同名数字会串）。
        const kpi = (label: string) => page.locator('.cx-kpi').filter({ hasText: label });
        await expect(kpi('生效授权').locator('.cx-kpi-value')).toHaveText('3');
        await expect(kpi('策略一致').locator('.cx-kpi-value')).toHaveText('2');
        await expect(kpi('策略已失效').locator('.cx-kpi-value')).toHaveText('1');
        await expect(kpi('24h 内到期').locator('.cx-kpi-value')).toHaveText('1');

        // R311 视觉口径：原生 <button> 卡不得吃到 UA 居中样式。四张卡（含 readonly div 卡）
        // 同行等高、等宽、左内边距一致，文本左对齐；用计算样式与矩形尺寸断言，不靠肉眼。
        const kpiCards = page.locator('.cx-kpi');
        const cardBoxes = await kpiCards.evaluateAll((els) => els.map((el) => {
          const cs = getComputedStyle(el);
          const r = el.getBoundingClientRect();
          return { textAlign: cs.textAlign, paddingLeft: cs.paddingLeft, width: r.width, height: r.height };
        }));
        expect(cardBoxes).toHaveLength(4);
        for (const box of cardBoxes) {
          // 计算样式会把 `left` 序列化为 `start`（LTR 等价）；只要不是居中/右对齐即可。
          expect(['left', 'start'], 'KPI 卡文本应左对齐').toContain(box.textAlign);
          expect(box.textAlign, '不得吃到按钮默认居中').not.toBe('center');
          expect(Number.parseFloat(box.paddingLeft), '左内边距应与 div 卡一致').toBeGreaterThan(0);
        }
        const widths = cardBoxes.map((b) => Math.round(b.width));
        const heights = cardBoxes.map((b) => Math.round(b.height));
        expect(new Set(widths).size, '四张卡应等宽').toBe(1);
        expect(new Set(heights).size, '四张卡应同行等高').toBe(1);

        // 表格：三行工具名均可见；状态 Tag 一致 ×2、已失效 ×1；stale 行另带「不可用」。
        for (const tool of ['rollback_task_version', 'pause_task', 'stop_deployment']) {
          await expect(page.getByText(tool, { exact: true })).toBeVisible();
        }
        // 工具名是短码标识符：代码单元不得在词中断两行（nowrap），文本完整不被截断。
        const rollbackCode = page.getByText('rollback_task_version', { exact: true });
        expect(await rollbackCode.evaluate((el) => getComputedStyle(el).whiteSpace)).toBe('nowrap');
        expect(await rollbackCode.textContent()).toBe('rollback_task_version');
        await expect(page.getByText('一致', { exact: true })).toHaveCount(2);
        await expect(page.getByText('已失效', { exact: true })).toHaveCount(1);
        const staleRow = page.getByRole('row').filter({ hasText: 'stop_deployment' });
        await expect(staleRow.getByText('不可用', { exact: true })).toBeVisible();

        // 会话链接：第一行「查看会话」href 带 session= 与 tab=approvals（不真跳，避免再拉审批 tab 夹具）。
        const firstRow = page.getByRole('row').filter({ hasText: 'rollback_task_version' });
        const sessionLink = firstRow.getByRole('link', { name: '查看会话' });
        await expect(sessionLink).toHaveAttribute('href', /session=/);
        await expect(sessionLink).toHaveAttribute('href', /tab=approvals/);

        // ── R311：KPI 卡作为策略态筛选入口 ───────────────────────────────
        // 点「策略已失效」卡 ⇒ 真实请求带 policyState=stale；表格只剩 stale 行、共 1 条；
        // summary 按全集算，KPI 数字前后不变（3/2/1/1）。卡本身就是真 <button>，带 aria-pressed。
        const staleCard = kpi('策略已失效');
        await expect(staleCard).toHaveAttribute('aria-pressed', 'false');
        await staleCard.click();
        await expect.poll(() =>
          api.inventoryReads.some((u) => u.includes('policyState=stale'))).toBe(true);
        await expect(staleCard).toHaveAttribute('aria-pressed', 'true');
        await expect(page.getByText('stop_deployment', { exact: true })).toBeVisible();
        await expect(page.getByText('rollback_task_version', { exact: true })).toHaveCount(0);
        await expect(page.getByText('pause_task', { exact: true })).toHaveCount(0);
        await expect(page.getByText('共 1 条')).toBeVisible();
        // 筛选后 KPI 仍按全集口径：数字不变。
        await expect(kpi('生效授权').locator('.cx-kpi-value')).toHaveText('3');
        await expect(kpi('策略一致').locator('.cx-kpi-value')).toHaveText('2');
        await expect(kpi('策略已失效').locator('.cx-kpi-value')).toHaveText('1');
        await expect(kpi('24h 内到期').locator('.cx-kpi-value')).toHaveText('1');

        // 筛选 Tag 可见；点关闭按钮 ⇒ 最新请求不带 policyState，三行工具名回来、共 3 条。
        const policyTag = page.locator('.ant-tag').filter({ hasText: /策\s*略\s*状态：已\s*失效/ });
        await expect(policyTag).toBeVisible();
        const readsBeforeClose = api.inventoryReads.length;
        await policyTag.locator('.ant-tag-close-icon').click();
        await expect.poll(() => api.inventoryReads.length).toBeGreaterThan(readsBeforeClose);
        const lastInventoryUrl = api.inventoryReads[api.inventoryReads.length - 1];
        expect(lastInventoryUrl, '关闭 Tag 后请求不得再带 policyState').not.toContain('policyState=');
        await expect(page.getByText('rollback_task_version', { exact: true })).toBeVisible();
        await expect(page.getByText('pause_task', { exact: true })).toBeVisible();
        await expect(page.getByText('stop_deployment', { exact: true })).toBeVisible();
        await expect(page.getByText('共 3 条')).toBeVisible();
        await expect(policyTag).toHaveCount(0);

        // 过滤：发起人输入框回车提交，断言真实 GET /api/agent/grants 的 URL 带 username=alice。
        const userInput = page.getByPlaceholder('按发起人过滤，如 alice');
        await userInput.fill('alice');
        await userInput.press('Enter');
        await expect.poll(() =>
          api.inventoryReads.some((u) => u.includes('username=alice'))).toBe(true);

        // 过滤后只剩 2 行 alice：stop_deployment 消失，分页总数变「共 2 条」。
        await expect(page.getByText('stop_deployment', { exact: true })).toHaveCount(0);
        await expect(page.getByText('rollback_task_version', { exact: true })).toBeVisible();
        await expect(page.getByText('pause_task', { exact: true })).toBeVisible();
        await expect(page.getByText('共 2 条')).toBeVisible();

        // 本页只读：用例内不得有任何写请求打到 /api/（未登记写操作由 teardown unexpected 判红）。
        const writes = api.agentRequests.filter((r) => /^(POST|PUT|PATCH|DELETE)/.test(r));
        expect(writes, '免审授权总览页不得发起写请求').toEqual([]);
      });

      // R313 纯键盘：KPI 卡 Enter/Space 切换，aria-label 定位筛选输入。
      test('免审授权：键盘操作 KPI 卡与 aria-label 筛选输入', async ({ page, api }) => {
        await page.goto('/agent-grants');
        const staleCard = page.locator('.cx-kpi').filter({ hasText: /策\s*略\s*已\s*失效/ });

        // Enter 激活 stale：aria-pressed=true、URL 与请求都带 policyState=stale。
        await staleCard.focus();
        await staleCard.press('Enter');
        await expect(staleCard).toHaveAttribute('aria-pressed', 'true');
        await expect(page).toHaveURL(/policyState=stale/);
        await expect.poll(() =>
          api.inventoryReads.some((u) => u.includes('policyState=stale'))).toBe(true);

        // Space 再点 = 取消回全部：aria-pressed=false，最新请求不带 policyState。
        await staleCard.press('Space');
        await expect(staleCard).toHaveAttribute('aria-pressed', 'false');
        await expect.poll(() => {
          const last = api.inventoryReads[api.inventoryReads.length - 1];
          return !last.includes('policyState=');
        }).toBe(true);

        // aria-label 定位输入：发起人 alice、工具名 pause_task，分别回车提交。
        const creatorInput = page.getByLabel('发起人');
        const toolInput = page.getByLabel('工具');
        await creatorInput.fill('alice');
        await creatorInput.press('Enter');
        await expect.poll(() =>
          api.inventoryReads.some((u) => u.includes('username=alice'))).toBe(true);
        await toolInput.fill('pause_task');
        await toolInput.press('Enter');
        await expect.poll(() =>
          api.inventoryReads.some((u) => u.includes('toolName=pause_task'))).toBe(true);

        // 重置回到三行，再截桌面 fullPage 图。
        await page.getByRole('button', { name: /重\s*置/ }).click();
        await expect(page.getByText('rollback_task_version', { exact: true })).toBeVisible();
        await expect(page.getByText('pause_task', { exact: true })).toBeVisible();
        await expect(page.getByText('stop_deployment', { exact: true })).toBeVisible();
        fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
        await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'r313-agent-grants-desktop.png'), fullPage: true });
      });

      // R314：导出 CSV 走浏览器下载；请求带已应用筛选、不带 page/pageSize；字节断言 BOM/表头/行数/公式前缀。
      test('导出 CSV：筛选进请求、浏览器下载承接，字节含 BOM/表头/行数/公式前缀', async ({ page, api }) => {
        await page.goto('/agent-grants');

        // 应用筛选：发起人 alice、工具 pause_task。
        const creatorInput = page.getByLabel('发起人');
        const toolInput = page.getByLabel('工具');
        await creatorInput.fill('alice');
        await creatorInput.press('Enter');
        await expect.poll(() => api.inventoryReads.some((u) => u.includes('username=alice'))).toBe(true);
        await toolInput.fill('pause_task');
        await toolInput.press('Enter');
        await expect.poll(() => api.inventoryReads.some((u) => u.includes('toolName=pause_task'))).toBe(true);

        // 点导出：浏览器承接下载，不跳页、不改 URL。
        const downloadPromise = page.waitForEvent('download');
        await page.getByRole('button', { name: /导\s*出\s*CSV/ }).click();
        const download = await downloadPromise;
        expect(download.suggestedFilename()).toBe('agent-session-grants.csv');

        // 请求 query 带已应用筛选、无 page/pageSize。
        await expect.poll(() => api.inventoryExports.length).toBeGreaterThan(0);
        const exportUrl = api.inventoryExports[api.inventoryExports.length - 1];
        expect(exportUrl).toContain('username=alice');
        expect(exportUrl).toContain('toolName=pause_task');
        expect(exportUrl).not.toContain('page=');
        expect(exportUrl).not.toContain('pageSize=');
        await expect(page).toHaveURL(/\/agent-grants/);

        // 下载字节：BOM、11 列表头、数据行数（alice + pause_task = 1 行）、公式注入脏值已转义。
        // Playwright 1.65 Download 无 read()，走 path() 读落盘文件。
        const bytes = fs.readFileSync(await download.path());
        const text = bytes.toString('utf8');
        expect(text.charCodeAt(0)).toBe(0xfeff);
        const body = text.replace(/^\uFEFF/, '');
        const lines = body.split('\n');
        // 末尾保留一个 \n ⇒ 末元素为空串；数据行数 = 非空行 - 表头。
        expect(lines[lines.length - 1]).toBe('');
        const contentLines = lines.slice(0, -1);
        expect(contentLines[0]).toBe([...GRANT_INVENTORY_CSV_HEADER].join(','));
        expect(contentLines.length).toBe(2); // 表头 + 1 行命中（脏值不额外增加行）
        expect(contentLines[1]).toContain('pause_task');
        expect(contentLines[1]).toContain('user:alice');
        // 公式注入脏值：前缀单引号已加，单元格按 RFC 4180 包裹、内部引号翻倍。
        expect(text).toContain("'=HYPERLINK");
        expect(text).toContain("\"'=HYPERLINK(\"\"http://evil\"\",\"\"x\"\")\"");
      });

      // R315：后端回 X-Result-Truncated=1 时，页面必须明确提示「仅前 N 行」，
      // 不能把 10 000 行截断文件伪装成全量。此例用独立 route 覆盖响应头。
      test('导出截断响应头：页面提示仅前 10000 行，下载仍承接', async ({ page }) => {
        await page.route('**/api/agent/grants/export*', async (route) => {
          await route.fulfill({
            status: 200,
            headers: {
              'access-control-allow-origin': '*',
              'access-control-expose-headers': 'x-result-truncated, x-result-limit',
              'content-type': 'text/csv; charset=utf-8',
              'content-disposition': 'attachment; filename="agent-session-grants.csv"',
              'cache-control': 'no-store',
              'x-result-truncated': '1',
              'x-result-limit': '10000',
            },
            body: Buffer.from('\uFEFFsessionId\n', 'utf8'),
          });
        });
        await page.goto('/agent-grants');
        const downloadPromise = page.waitForEvent('download');
        await page.getByRole('button', { name: /导\s*出\s*CSV/ }).click();
        const download = await downloadPromise;
        expect(download.suggestedFilename()).toBe('agent-session-grants.csv');
        await expect(page.getByText(/导出已截断/)).toBeVisible();
        await expect(page.getByText(/10000/)).toBeVisible();
      });
  });

  test.describe('免审授权 · 窄屏', { tag: '@narrow' }, () => {
    test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

    test('KPI 单列铺满、页面无横向滚动、窄屏走卡片列表（无表格）', async ({ page }) => {
      await page.goto('/agent-grants');
      const cards = page.locator('.cx-kpi');
      await expect(cards).toHaveCount(4);

      const boxes = await cards.evaluateAll((els) => els.map((el) => {
        const r = el.getBoundingClientRect();
        return { x: r.x, y: r.y, width: r.width, height: r.height };
      }));
      for (const b of boxes) expect(b.width).toBeGreaterThanOrEqual(320);
      // 同一列纵向排列：x 基本相等、y 递增。
      const x0 = boxes[0].x;
      for (const b of boxes) expect(Math.abs(b.x - x0)).toBeLessThanOrEqual(2);
      for (let i = 1; i < boxes.length; i += 1) {
        expect(boxes[i].y).toBeGreaterThan(boxes[i - 1].y);
      }

      // 页面级无横向滚动：文档 scrollWidth 不得超过 clientWidth（容差 2px）。
      const doc = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth,
      }));
      expect(doc.scrollWidth).toBeLessThanOrEqual(doc.clientWidth + 2);

      // AR-389-03：≤768 结构级降级为卡片列表（全列），不再渲染 antd Table。
      // 旧断言「表格在自身容器内横滚」的产品前提已不存在；改为卡片不出视口 +
      // 表格确实不存在，避免用「表格没渲染」冒充「表格滚得好」。
      await expect(page.getByTestId('grant-mobile-list')).toBeVisible();
      await expect(page.locator('.ant-table-content')).toHaveCount(0);
      const mobileCards = page.locator('[data-testid^="grant-mobile-card-"]');
      await expect(mobileCards).toHaveCount(3);
      const cardBoxes = await mobileCards.evaluateAll((els) => els.map((el) => {
        const r = el.getBoundingClientRect();
        return { left: r.left, right: r.right };
      }));
      for (const b of cardBoxes) {
        expect(b.left).toBeGreaterThanOrEqual(-1);
        expect(b.right).toBeLessThanOrEqual(doc.clientWidth + 1);
      }

      // 筛选输入/按钮可见可点（aria-label 定位）。
      await expect(page.getByLabel('发起人')).toBeVisible();
      await expect(page.getByLabel('工具')).toBeVisible();
      await expect(page.getByRole('button', { name: /查\s*询/ })).toBeVisible();
      await expect(page.getByRole('button', { name: /重\s*置/ })).toBeVisible();

      fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
      await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'r313-agent-grants-narrow.png'), fullPage: true });
    });
  });

  test.describe('窄屏收件箱', { tag: '@narrow' }, () => {
    test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

    test('按同名记录的审批理由进入指定会话和审批单，而非第一条', async ({ page, api }) => {
      await page.goto('/inbox');
      const rows = page.getByTestId('inbox-row-agentApprovals').filter({ hasText: SHARED_TITLE });
      await expect(rows).toHaveCount(3); // 两个同名会话；目标会话还有另一张同工具的待审批单。
      const row = rows.filter({ hasText: target.reason });
      await row.getByRole('link', { name: '查看审批' }).click();
      await expect(page).toHaveURL(sessionUrl({ session: second.id, tab: 'approvals', approvalKey: target.approvalKey }));
      const drawer = page.getByRole('dialog');
      await expect(drawer.getByRole('tab', { name: /审批单/ })).toHaveAttribute('aria-selected', 'true');
      const panel = drawer.getByRole('tabpanel', { name: /审批单/ });
      const entry = panel.getByRole('row').filter({ hasText: target.reason });
      await expect(entry.getByText('taskId', { exact: true })).toBeVisible();
      const resource = entry.getByText(TARGET_TASK, { exact: true });
      await resource.scrollIntoViewIfNeeded(); // 窄屏审批表可横向滚动到参数列
      await expect(resource).toBeInViewport();
      await expect(panel.getByText(OTHER_TASK, { exact: true })).toHaveCount(0);
      await expect(panel.getByText(SIBLING_TASK, { exact: true })).toHaveCount(0);
      expect(api.creates).toHaveLength(0);
    });

    test('卡住的运行中会话仅可查看，收件箱及详情均无恢复动作', async ({ page, api }) => {
      await page.goto('/inbox');
      // 390 下收件箱按三大组折叠，默认只展开「第一个有行的组」（本夹具是审批组）。
      // stalled 落在 signals（「异常与队列」）组，默认收起；点分组开关展开后再断言，
      // 避免把「已加载但折叠」误判成「行缺失」。
      await page.getByTestId('inbox-group-toggle-signals').click();
      const row = page.getByTestId('inbox-row-stalled').filter({ hasText: stalled.title! });
      await expect(row).toBeVisible();
      const writeAction = /接管|恢\s*复|批\s*准|授\s*予|拒\s*绝/;
      await expect(row.getByRole('button', { name: writeAction })).toHaveCount(0);
      await row.getByRole('link', { name: '查看会话' }).click();
      await expect(page).toHaveURL(sessionUrl({ session: stalled.id, stalled: '1' }));
      const drawer = page.getByRole('dialog');
      await expect(drawer.getByText(stalled.title!, { exact: true })).toBeVisible();
      // 两次 GET 都已返回（计数从未知变为 0）再查负断言，避免「尚未加载」假绿。
      await expect(drawer.getByRole('tab', { name: '推理步骤（0）' })).toBeVisible();
      await expect(drawer.getByText('尚未记录推理步骤。', { exact: true })).toBeVisible();
      await expect(drawer.getByRole('tab', { name: '审批单（0）' })).toBeVisible();
      await expect(drawer.getByRole('button', { name: writeAction })).toHaveCount(0);
      expect(api.creates).toHaveLength(0);
    });
  });

  test.describe('普通用户', { tag: '@permissions' }, () => {
    test.use({ accountRole: 'user' });
    test('直接打开审批深链或收件箱得到 403，且不请求 Agent 数据', async ({ page, api }) => {
      // ADMIN-only 深链：RequireAdmin 仍是 Result status="403"，但标题/副标题已换成
      // i18n 人话（requireAdmin.title「无权访问该页面」zh.ts:4731、subTitle zh.ts:3529），
      // 页面不再渲染字面 "403"；断言无权限语义的真实可见文案，且无会话抽屉。
      await page.goto(`/agent-sessions?session=${second.id}&tab=approvals`);
      await expect(page.getByText('无权访问该页面', { exact: true })).toBeVisible();
      await expect(page.getByText(/此页面仅管理员可见/)).toBeVisible();
      await expect(page.getByRole('dialog')).toHaveCount(0);

      // /inbox 对 USER 开放只读（router.tsx:121 无 RequireAdmin；route-registry.ts:58
      // adminOnly:false）：页面标题与只读引导可见，写动作按钮渲染但全部禁用。
      await page.goto('/inbox');
      await expect(page.getByTestId('inbox-page').getByText('待办收件箱', { exact: true })).toBeVisible();
      await expect(page.getByTestId('inbox-user-actions')).toBeVisible();
      // 后端 403 必须由页内 error 态承接（不是 200 空数据假装有权）。
      await expect(page.getByTestId('inbox-page').getByTestId('state-error').first()).toBeVisible();
      const writeActions = page.getByTestId('inbox-page')
        .getByRole('button', { name: /批\s*准|拒\s*绝|授\s*予|恢\s*复|接\s*管/ });
      // 先确认行已装配（否则「零个启用按钮」只是页面没加载完的假绿），再查禁用态。
      await expect.poll(async () => (await writeActions.all()).length).toBeGreaterThan(0);
      await expect.poll(async () => {
        const buttons = await writeActions.all();
        return (await Promise.all(buttons.map((b) => b.isEnabled()))).filter(Boolean).length;
      }).toBe(0);

      // 字面不动：agentRequests 只记普通用户无权拿到的数据；counts / approvals/pending
      // 与三条类级 ADMIN-only 小节端点（fixture 已用 403 承接）均不计入。
      expect(api.agentRequests).toEqual([]);
    });
  });
});
