import type { components } from '../types/generated/api-types';
import { client } from './client';
import { parseCollectionResponse, parsePageResponse, type PageEnvelope } from './pagination';

/**
 * P2 遗留补齐：Agent 会话查看面（对齐 admin-api agent.controller.ts，全
 * ADMIN-only）。会话/步骤/工具调用是中台 Agent 的全部行为留痕——没有这个
 * 视图，运维只能查库才能回答「中台 Agent 刚才做了什么、烧了多少令牌」。
 * resume 是唯一的写动作，走与服务端相同的终态守卫。
 *
 * A1 审批闭环（审计轮 #11 → 实施轮 #12 前端半边）：审批单的列出与处置
 * （grant/deny）。服务端条件写钉住 pending——并发处置撞上时后到者收 409
 * （AGENT_APPROVAL_ALREADY_DECIDED，错误词条已生成进 locales/generated）。
 */

export const AGENT_SESSION_STATUSES = [
  'pending',
  'running',
  'waiting_input',
  'succeeded',
  'failed',
  'aborted',
  'budget_exceeded',
] as const;
export type AgentSessionStatus = (typeof AGENT_SESSION_STATUSES)[number];

export interface AgentBudget {
  maxSteps: number;
  maxTokens: number;
  wallClockMs: number;
  maxToolCalls: number;
}

export interface AgentSession {
  id: string;
  kind: string;
  status: AgentSessionStatus | string;
  title: string | null;
  triggerSource: string;
  /** G4 发起人：'user:<username>' / 'system:<cron|event>'；null = 存量未知。 */
  createdBy: string | null;
  parentSessionId: string | null;
  contextJson: Record<string, unknown> | null;
  scopeJson: Record<string, unknown> | null;
  budgetJson: AgentBudget | null;
  resultJson: Record<string, unknown> | null;
  summary: string | null;
  errorMessage: string | null;
  /** R115-C2 / migration 1790000000465: structured cancellation attribution. */
  cancelledBy?: string | null;
  cancelReason?:
    | 'user_cancel'
    | 'admin_kill'
    | 'timeout'
    | 'budget_exceeded'
    | 'supervisor_cancel'
    | null;
  cancelReasonDetail?: string | null;
  totalSteps: number;
  totalTokensIn: number;
  totalTokensOut: number;
  totalToolCalls: number;
  waitingFor: string | null;
  /** W32：服务端派生的等待分类（approval / auto_resume / other）；客户端据此决定显示「在等我」还是「系统会自动重试」。 */
  waitingKind?: 'approval' | 'auto_resume' | 'other' | null;
  /** W32：自动续跑的预定恢复时刻（RFC3339），仅 waitingKind=auto_resume 时非 null。 */
  resumeAt?: string | null;
  /** W32：标题来源 auto/fallback/user（user = 手工命名钉住）。 */
  titleSource?: 'auto' | 'fallback' | 'user' | null;
  /** W32：最近一次自动生成标题的时间（RFC3339）。 */
  titleGeneratedAt?: string | null;
  /** W32：生成标题采纳的首轮消息序号。 */
  titleMessageSeqs?: number[] | null;
  /** W32：自动续跑次数（与自动补入队不同）。 */
  autoResumeCount?: number | null;
  /** W32：自动补入队次数（pending 却无 job 时的自愈）。 */
  backlogReenqueueCount?: number | null;
  /** W32：连续「折叠了但仍超窗」的轮数。 */
  contextFoldStreak?: number | null;
  /** W32：上下文折叠账本（只落派生，不参与重建）。 */
  contextFoldLedger?: Array<Record<string, unknown>> | null;
  /** W32：子代理超时截止时刻（RFC3339）。 */
  subagentTimeoutAt?: string | null;
  /** W41-B 会话只读交接：当前指派接收人（null = 未指派）。 */
  assignedToUserId?: number | null;
  startedAt: string | null;
  finishedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AgentStep {
  id: string;
  sessionId: string;
  seq: number;
  role: string;
  content: string | null;
  reasoning: string | null;
  toolCallsJson: unknown[] | null;
  toolCallId: string | null;
  tokensIn: number;
  tokensOut: number;
  latencyMs: number;
  provider: string | null;
  model: string | null;
  summary: string | null;
  /**
   * W40-6：本步 LLM 成本（微美元整数，写入时按当次单价算）。
   * `null` = 未记录（存量行 / 查不到单价 / 非模型步）——展示「未记录」，不是 0。
   * 标成可选是为了兼容既有测试桩（后端恒返回该字段）。
   */
  costMicroUsd?: number | null;
  /** W40-6：本步所用 system prompt 的版本标识；`null` = 未记录。 */
  promptVersion?: string | null;
  createdAt: string;
}

export interface AgentToolCall {
  id: string;
  sessionId: string;
  stepId: string | null;
  toolName: string;
  tier: string;
  argsJson: Record<string, unknown> | null;
  resultJson: Record<string, unknown> | null;
  resultTruncated: boolean;
  status: string;
  errorMessage: string | null;
  approvalId: string | null;
  durationMs: number;
  createdAt: string;
}

/** 审批单状态（admin-api agent-approval.entity.ts 的 AGENT_APPROVAL_STATUSES）。 */
export const AGENT_APPROVAL_STATUSES = [
  'pending',
  'granted',
  'consumed',
  'denied',
  // PK-19：超过 TTL 未处置的单由维护扫描标 expired（与 denied 区分「谁关的」）
  'expired',
] as const;
export type AgentApprovalStatus = (typeof AGENT_APPROVAL_STATUSES)[number];

/** 审批单（agent_approvals 行；字段对齐 admin-api AgentApproval 实体）。 */
export interface AgentApproval {
  id: string;
  /** 申请幂等键（= agent_tool_calls.approvalId，`apr-<sessionId>-<ts>`）。 */
  approvalKey: string;
  sessionId: string;
  toolName: string;
  /** 边界闸门给出的审批理由（原样透传给审批人）。 */
  reason: string;
  status: AgentApprovalStatus | string;
  /** 处置人。null = 尚未处置。 */
  decidedBy: string | null;
  decidedAt: string | null;
  /** 领取（副作用真的开始执行）时刻。null = 未执行，或该列上线前的历史行。 */
  consumedAt: string | null;
  createdAt: string;
  /**
   * ADR-045：审批单**自带**的参数预览（写入侧已脱敏 + 已截断的 JSON 信封
   * `{ truncated, args }`）；`null` = 本列上线前的旧单，或本次调用没有参数。
   *
   * 与后端 DTO 同源：`apps/admin-api/src/modules/agent/dto/agent-inbox.dto.ts`
   * 的 `AgentPendingApprovalItemDto.preview`（`GET /agent/approvals/pending` 透出，
   * 不新增序列化面）。**`null` 不是「没有参数」**，是「不知道」——渲染侧必须降级
   * 文案而不是留白（留白会被读成「这次调用没带参数」）。
   *
   * ⚠️ 声明为**可选 + 可空**（而不是必填 `string | null`）：灰度期旧后端 / 旧响应
   * 里这两列可能整个缺席，必填会让「按旧契约构造审批单」的调用点被迫编造一个
   * `null`（那正是本仓要消灭的假事实）。收件箱装配路径 `pendingApprovalOf` 恒
   * 显式填 `?? null`，所以**页面侧读到的永远是 `string | null`**。
   */
  preview?: string | null;
  /**
   * ADR-045：被批参数的完整摘要 `sha256(canonicalJson(args))`（64 位 hex）；
   * `null` = 本列上线前的旧单（可选语义同上）。
   *
   * 与后端 DTO 同源：`AgentPendingApprovalItemDto.argsDigest`。审批键只留 16 位
   * 前缀，不足以做「批的就是这次调用」的对账，摘要才是校验锚点。
   */
  argsDigest?: string | null;
  /**
   * R295：后端列表投影标记。`true` = 该工具批准时会派生「本会话同参免审」
   * （会话级 grant）；前端据此在操作列暴露「仅本次 / 批准（本会话）」两个入口。
   * 旧后端 / 旧响应不带此字段（undefined）⇒ 页面维持旧的单个「批准」行为。
   */
  sessionGrantEligible?: boolean;
  /**
   * R92-F3：审批范围（`agent_approvals.scope`）。`once` = 仅本次放行；
   * `session` = 本会话同参免审（派生授权行）。后端 `listApprovals` 的白名单
   * 投影一直带这一列（`projectApprovalHistoryRow`），只是前端类型此前没声明；
   * 旧单 / 旧响应可为 null 或缺失 ⇒ 摘要函数按「未知」返回 null，不猜 `once`。
   */
  scope?: string | null;
}

/**
 * R296：本会话当前**生效**的免审授权（scope=session + granted + 未过期的派生行）。
 * 契约派生自生成合同 `AgentSessionGrantDto`（日期字段 ISO 字符串、可空）；
 * 不含 preview / 策略指纹 / 状态 / 作用域。只读展示，前端不提供撤销入口。
 */
export type AgentSessionGrant = components['schemas']['AgentSessionGrantDto'];

/** R298：撤销会话级免审授权的响应（成功快照 + ok 标记；契约派生，不手写 interface）。 */
export type AgentSessionGrantRevokeResponse =
  components['schemas']['AgentSessionGrantRevokeResponseDto'];

/**
 * R303：批量撤销策略已失效（stale）授权的响应。契约派生自生成合同
 * `AgentSessionGrantRevokeStaleResponseDto`（不手写顶层 interface）；
 * `skipped` = 并发输家 / 已被 TTL 收口的行，属正常结果而非失败。
 */
export type AgentSessionGrantRevokeStale =
  components['schemas']['AgentSessionGrantRevokeStaleResponseDto'];

/**
 * R302：会话内「撤销会话级免审授权」的审计历史行。契约派生自生成合同
 * `AgentSessionGrantRevocationDto`（与 `AgentSessionGrant` 同一棘轮口径，不手写
 * 顶层 interface）；`toolName` / `originalDecidedBy` / `revokedBy` / `revokedAt`
 * 可空，`recordedAt` 为审计落库时刻。只读展示，前端不提供恢复 / 重新授权入口。
 */
export type AgentSessionGrantRevocation =
  components['schemas']['AgentSessionGrantRevocationDto'];

/** R310：全局免审授权盘点行。契约派生自生成合同 `AgentGrantInventoryItemDto`。 */
export type AgentGrantInventoryItem =
  components['schemas']['AgentGrantInventoryItemDto'];

/** R310：盘点策略态汇总。契约派生自生成合同 `AgentGrantInventorySummaryDto`。 */
export type AgentGrantInventorySummary =
  components['schemas']['AgentGrantInventorySummaryDto'];

/** R310：盘点响应（非 PageEnvelope 信封：items/total/page/pageSize/summary 平铺）。 */
export type AgentGrantInventoryResponse =
  components['schemas']['AgentGrantInventoryResponseDto'];

/** 审批单处置响应（agent.controller decideApproval）。 */
export type AgentApprovalDecision =
  components['schemas']['AgentApprovalDecisionResponseDto'];

/** 取消会话响应（agent-interaction.controller cancel，契约派生）。 */
export type AgentCancelResponse = components['schemas']['AgentCancelResponseDto'];

/** 追加消息并续跑响应（agent-interaction.controller postMessage，契约派生）。 */
export type AgentMessageResponse = components['schemas']['AgentMessageResponseDto'];

/**
 * R315：读响应头。共享 `client` 的响应拦截器把 `AxiosResponse` 拆成 `data`，
 * 头只在 per-request `transformResponse` 里还能看到（与 applications/tasks 同源）。
 */
function readResponseHeader(headers: unknown, name: string): string | undefined {
  if (!headers || typeof headers !== 'object') return undefined;
  const rec = headers as Record<string, unknown> & { get?: (n: string) => unknown };
  const value = typeof rec.get === 'function' ? rec.get(name) : rec[name];
  return typeof value === 'string' && value ? value : undefined;
}

export const agentApi = {
  list: (params?: {
    kind?: string;
    status?: string;
    page?: number;
    pageSize?: number;
    stalled?: number | string;
    stalledMinutes?: number | string;
  }, signal?: AbortSignal): Promise<PageEnvelope<AgentSession>> =>
    client.get('/agent/sessions', { params, ...(signal ? { signal } : {}) })
      .then((body: unknown) => parsePageResponse<AgentSession>(body, {
        module: 'agent.list',
        endpoint: '/agent/sessions',
      })),
  /**
   * R198：**待接管数**（`waiting_input` 会话的全量计数）。
   *
   * ⚠️ 为什么单独一个方法、而不在调用处写 `list({ status:'waiting_input', pageSize:1 })`：
   * ① 语义独立（「待接管数」是一个**运营指标**，不是一次列表查询）；
   * ② **不污染 `list` 的调用计数** —— 既有若干测试断言「`agentApi.list` 被调了几次」，
   *    复用 `list` 会让那些断言被一个**用途完全不同**的请求打乱（R198 实测：
   *    3 个 agent-sessions 用例从绿变红，报 `called 2 times, but got 5 times`）。
   *    ⇒ 一个用途一个方法，调用计数才有意义。
   * ③ 走同一个后端端点（`pageSize: 1` 只取 `total`），**不需要后端改动**。
   */
  /**
   * R199：**卡住数**（`running` 且最近一步 step 已超过阈值的会话计数）。
   *
   * 判据见 `docs/observability/agent-stalled-criterion.md`（先定判据再写代码）。
   * ⚠️ 与 `pendingTakeoverCount` 同款理由：**独立方法**，不混进 `list` 的调用计数。
   */
  /**
   * R203：**调度积压数**（`pending` 却永远不会被执行 —— `queue.add` 失败 / job 已终结）。
   *
   * 判据见 `docs/observability/agent-backlog-criterion.md`；后端端点 R202 落地。
   * ⚠️ 与 `stalledCount` / `pendingTakeoverCount` 同款理由：**独立方法**（R386）——
   * 不混进 `list` 的调用计数，否则会静默打乱既有断言。
   *
   * ⚠️ **必须把 `truncated` 一起返回**（R395）：对账有上限（后端 200 条），
   * 若截断了却只给 `count`，调用方看到「3」会以为「一共就 3 条」——
   * 而实际可能有几百条。⇒ 这是「同一符号两个语义」，必须显式区分。
   */
  /**
   * R205：**队列是否停摆**（有活排队但结构上没人能消费）。
   *
   * 判据见 `docs/observability/agent-queue-stall-criterion.md`；后端端点 R205 落地。
   * ⚠️ `degraded` 必须一起拿：某个观测量读失败时后端会返回 `stalled: false`，
   * 但那个判定**不完整** ⇒ 前端要显示「未知」而不是「正常」（防假事实）。
   */
  queueStall: (signal?: AbortSignal) =>
    client.get('/agent/sessions/queue-stall', signal ? { signal } : undefined) as Promise<{
      stalled: boolean;
      reason: string | null;
      /** 仅 ADMIN 返回；非 ADMIN 有意省略/可为 null（与 `QueueStallSnapshot` 对齐）。 */
      pendingJobs?: number | null;
      /** ⚠️ R211：**可能误报**（结构性量读失败）⇒ 前端显示「未知」，既不敢报也不敢说正常。 */
      degraded: boolean;
      /** ⚠️ R211：**可能漏报**（计数类读失败）⇒ 不改变结论，只在已报停摆时补一句。 */
      degradedCounts: boolean;
      /** ⚠️ R211：`workers === 0` 是否**是事实**（false ⇒ 那只是回落值）。 */
      workersKnown: boolean;
    }>,
  /**
   * R207：**队列是否空转**（worker 在册却不再消费新 job）。
   *
   * 判据见 `docs/observability/agent-queue-idle-criterion.md`；后端端点 R207 落地。
   * ⚠️ 与 `queueStall` **互补**（不是重复）：停摆问「有没有人能消费」，空转问
   * 「有人、却不再消费」。判定顺序上停摆优先 ⇒ `suppressedBy === 'queue-stall'`
   * 时本徽标**必须不显示**（否则同一现象会点亮两个徽标，运营的注意力是稀缺资源）。
   * ⚠️ `degraded` 必须一起拿：读失败时后端返回 `idleStuck: false`，但那是
   * **不完整的判定** ⇒ 前端要显示「未知」而不是「正常」。
   */
  queueIdle: () =>
    client.get('/agent/sessions/queue-idle') as Promise<{
      idleStuck: boolean;
      oldestAgeMs: number;
      thresholdMs: number;
      waitingCount: number;
      retried: boolean;
      suppressedBy: 'queue-stall' | null;
      degraded: boolean;
    }>,
  backloggedCount: (signal?: AbortSignal) =>
    client.get('/agent/sessions/backlogged', signal ? { signal } : undefined) as Promise<{
      sessionIds: string[];
      count: number;
      probed: number;
      truncated: boolean;
    }>,
  stalledCount: (minutes?: number) =>
    client
      .get('/agent/sessions', {
        params: {
          stalled: 1,
          ...(minutes ? { stalledMinutes: minutes } : {}),
          page: 1,
          pageSize: 1,
        },
      })
      .then((r) => (r as { total: number }).total),
  pendingTakeoverCount: () =>
    client
      .get('/agent/sessions', { params: { status: 'waiting_input', page: 1, pageSize: 1 } })
      .then((r) => (r as { total: number }).total),
  detail: (id: string) =>
    client.get(`/agent/sessions/${id}`) as Promise<{
      session: AgentSession;
      steps: AgentStep[];
      toolCalls: AgentToolCall[];
      children: AgentSession[];
    }>,
  /**
   * 新建一个 Agent 会话（POST /agent/sessions）。
   *
   * 观测审计 P2：设计文档一直把「人工触发 = Admin Web 对话」列为已实现，
   * 而客户端此前没有 create——`chat` 类型只能 curl/脚本创建、其指标恒 0。
   * 这里补上最小必要入口（kind + title + 可选 context 对象）。
   */
  create: (body: {
    kind: string;
    title?: string;
    context?: Record<string, unknown>;
    scope?: Record<string, unknown>;
  }) =>
    client.post('/agent/sessions', body) as Promise<{ id: string; status: string }>,
  /** 恢复挂起/失败会话（服务端终态守卫：succeeded/aborted 不可恢复）。 */
  /** G5 排障：导出会话完整转录（会话 + 步骤 + 工具调用 + 审批单）。 */
  exportSession: (id: string) =>
    client.get(`/agent/sessions/${id}/export`) as Promise<Record<string, unknown>>,
  resume: (id: string) =>
    client.post(`/agent/sessions/${id}/resume`) as Promise<{ ok: boolean; reason?: string }>,
  /**
   * 取消（中止）会话：POST /agent/sessions/:id/cancel。
   * 幂等：非终态 → aborted=true 且 status=aborted；此前已终态 → aborted=false，
   * status 保持原终态（不覆盖既有结论）。调用方必须按 aborted 如实区分两种结果。
   */
  cancelSession: (id: string) =>
    client.post(`/agent/sessions/${id}/cancel`) as Promise<AgentCancelResponse>,
  /**
   * 向 waiting_input 会话追加 steer 意图：POST /agent/sessions/:id/steer。
   * 仅 waiting_input 入队；其它状态服务端 200 回 `{ok:false,reason}`（不入队）。
   * content 1..4000 字符；空串服务端 400，调用方先 trim 并禁用空内容。
   */
  steerSession: (id: string, content: string) =>
    client.post(`/agent/sessions/${id}/steer`, { content }) as Promise<{
      ok: boolean;
      parked: boolean;
      wake: boolean;
      intentId: string | null;
      reason?: string;
    }>,
  /**
   * 追加用户消息并续跑：POST /agent/sessions/:id/messages。
   * mode=followup（默认，重新入队）| steer（运行中步边界注入）；终态拒绝时
   * action=rejected_terminal 且 stepSeq=0（消息未写入，不得当成功处理）。
   */
  sendSessionMessage: (id: string, content: string, mode?: 'followup' | 'steer') => {
    const body: components['schemas']['AgentMessageDto'] = mode ? { content, mode } : { content };
    return client.post(`/agent/sessions/${id}/messages`, body) as Promise<AgentMessageResponse>;
  },
  /** 会话的全部审批单（按 createdAt 升序）。 */
  listApprovals: (id: string) =>
    client.get(`/agent/sessions/${id}/approvals`) as Promise<AgentApproval[]>,
  /** 本会话当前生效的免审授权（按 expiresAt 升序，服务端上限 100；只读展示）。 */
  listSessionGrants: (id: string) =>
    client.get(`/agent/sessions/${id}/grants`) as Promise<AgentSessionGrant[]>,
  /**
   * 撤销会话级免审授权：只回收「下一次同参免审」的准入，**不影响正在执行的调用**。
   * 撤销人取 JWT 用户，不接受前端自报；`reason` 为可选审计留痕：trim 后非空才随
   * 请求体发送 `{ reason }`，留空时保持旧的无 body POST（不发 `{}`）。
   * body 类型派生自生成合同 `AgentSessionGrantRevokeDto`（不手写顶层类型）。
   */
  revokeSessionGrant: (id: string, approvalKey: string, reason?: string) => {
    const trimmed = reason?.trim() ?? '';
    if (!trimmed) {
      return client.post(`/agent/sessions/${id}/grants/${approvalKey}/revoke`) as Promise<AgentSessionGrantRevokeResponse>;
    }
    const body: components['schemas']['AgentSessionGrantRevokeDto'] = { reason: trimmed };
    return client.post(
      `/agent/sessions/${id}/grants/${approvalKey}/revoke`,
      body,
    ) as Promise<AgentSessionGrantRevokeResponse>;
  },
  /**
   * R303：批量撤销会话内策略已变更（stale）的免审授权。撤销人取 JWT；`reason` 同
   * 单行：trim 后非空才发 body，留空保持旧的无 body POST。
   * 只撤 stale 行，当前策略有效的行不动；`skipped` 为并发输家 / 已被 TTL 收口的行，
   * 属正常结果而非失败。策略快照不可用时端点 503，前端 catch 走失败提示并 reload。
   * body 类型派生自生成合同 `AgentSessionGrantRevokeStaleRequestDto`。
   */
  revokeStaleSessionGrants: (id: string, reason?: string) => {
    const trimmed = reason?.trim() ?? '';
    if (!trimmed) {
      return client.post(`/agent/sessions/${id}/grants/revoke-stale`) as Promise<AgentSessionGrantRevokeStale>;
    }
    const body: components['schemas']['AgentSessionGrantRevokeStaleRequestDto'] = { reason: trimmed };
    return client.post(`/agent/sessions/${id}/grants/revoke-stale`, body) as Promise<AgentSessionGrantRevokeStale>;
  },
  /**
   * R302：本会话撤销会话级免审授权的审计历史（只读，ADMIN-only）。
   *
   * 事实源是 append-only 审计表，**不随审批行保留期清理**；审计服务缺席 / 查询
   * 失败 ⇒ 后端 503 `DEPENDENCY_UNAVAILABLE`，前端 catch 后走错误态，**不当空态**
   * （读不到 ≠ 没有撤销）。`limit` 服务端钳制 1..50、缺省 20，本端不做合法性校验。
   */
  listSessionGrantRevocations: (id: string, limit?: number) =>
    client.get(`/agent/sessions/${id}/grant-revocations`, {
      params: limit !== undefined ? { limit } : undefined,
    }) as Promise<AgentSessionGrantRevocation[]>,
  /**
   * R310：**全局**会话级免审授权盘点（GET /agent/grants，ADMIN 只读）。
   *
   * query 只有 `page / pageSize / username / toolName` 四个键；未传（undefined /
   * 空串）的过滤键**整个不进 query**——不拼 `username=` 空值（对齐后端
   * QueryDto 的可选校验口径）。响应契约派生自生成合同
   * `AgentGrantInventoryResponseDto`（平铺结构，不是 PageEnvelope 信封）。
   */
  getAgentGrantInventory: (params?: {
    page?: number;
    pageSize?: number;
    username?: string;
    toolName?: string;
    policyState?: 'current' | 'stale' | 'unknown';
  }): Promise<AgentGrantInventoryResponse> => {
    const query: Record<string, string | number> = {};
    if (params?.page !== undefined) query.page = params.page;
    if (params?.pageSize !== undefined) query.pageSize = params.pageSize;
    if (params?.username) query.username = params.username;
    if (params?.toolName) query.toolName = params.toolName;
    if (params?.policyState) query.policyState = params.policyState;
    return client.get('/agent/grants', Object.keys(query).length > 0 ? { params: query } : undefined) as Promise<AgentGrantInventoryResponse>;
  },
  /**
   * R314：导出当前已应用筛选下的免审授权 CSV（不带 page/pageSize）。
   * blob 下载：BOM/表头/行由后端生成，浏览器承接下载，不跳页不改 URL。
   */
  downloadGrantInventoryCsv: (params?: {
    username?: string;
    toolName?: string;
    policyState?: 'current' | 'stale' | 'unknown';
  }): Promise<{ truncated: boolean; limit: number | null }> => {
    const query: Record<string, string> = {};
    if (params?.username) query.username = params.username;
    if (params?.toolName) query.toolName = params.toolName;
    if (params?.policyState) query.policyState = params.policyState;
    const qs = new URLSearchParams(query).toString();
    let truncatedHeader: string | undefined;
    let limitHeader: string | undefined;
    return client
      .get<Blob>(`/agent/grants/export${qs ? `?${qs}` : ''}`, {
        responseType: 'blob',
        // R315：后端复用 X-Result-Truncated / X-Result-Limit（main.ts 已 expose）；
        // 旧后端/反代吞头时回落 false/null，不误报截断。
        transformResponse: [
          (data: unknown, headers: unknown) => {
            truncatedHeader = readResponseHeader(headers, 'x-result-truncated');
            limitHeader = readResponseHeader(headers, 'x-result-limit');
            return data;
          },
        ],
      })
      .then((blob) => {
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = 'agent-session-grants.csv';
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
        const parsed = limitHeader ? Number(limitHeader) : NaN;
        return {
          truncated: truncatedHeader === '1',
          limit: Number.isFinite(parsed) ? parsed : null,
        };
      });
  },
  /**
   * 批准审批单（会话挂起在 waiting_input 时服务端自动恢复）。
   *
   * R295：`scope` 缺省 = `session`（派生本会话同参免审，与改造前逐字等价）；
   * `once` = 仅放行这一次、不派生会话级免审。**无 scope 时保持两参**
   * `client.post(url)` 调用，不向后端发空 body。
   */
  grantApproval: (id: string, approvalKey: string, scope?: 'once' | 'session') =>
    scope === undefined
      ? client.post(`/agent/sessions/${id}/approvals/${approvalKey}/grant`) as Promise<AgentApprovalDecision>
      : client.post(`/agent/sessions/${id}/approvals/${approvalKey}/grant`, { scope }) as Promise<AgentApprovalDecision>,
  /** 拒绝审批单。 */
  denyApproval: (id: string, approvalKey: string) =>
    client.post(`/agent/sessions/${id}/approvals/${approvalKey}/deny`) as Promise<AgentApprovalDecision>,
  budget: () => client.get('/agent/budget') as Promise<AgentBudget>,
  /**
   * R278/U1：**全库待审批单**（一次请求，取代「先拉 50 个会话再逐个 listApprovals」）。
   *
   * ⚠️ 与 `stalledCount` / `pendingTakeoverCount` / `backloggedCount` 同款理由：
   * **独立方法**，不混进 `list` / `listApprovals` 的调用计数——既有测试断言那两个
   * 方法被调了几次，复用会让断言被一个用途完全不同的请求打乱。
   *
   * ⚠️ 契约（admin-api `agent-inbox.service`，brief §四）：
   * - `total` / `sessionTotal` 为 `null` = **读不到（未知）**，绝不等于 0；
   * - `truncated` = `returned < total`；**`total` 未知时为 `false`**——「是否截断」
   *   本身不可知，那件事由 `degraded` 表达（两者各自只说自己的事，不互相顶替）；
   * - `degraded` = 任一子查询失败（HTTP 仍 200）；整体不可用时后端给 503。
   */
  listPendingApprovals: async (limit?: number, signal?: AbortSignal): Promise<AgentPendingApprovalsResponse> => {
    const body: unknown = await client.get('/agent/approvals/pending', {
      params: limit ? { limit } : undefined,
      ...(signal ? { signal } : {}),
    });
    return parseCollectionResponse<AgentPendingApprovalRow>(body, {
      module: 'agent.listPendingApprovals',
      endpoint: '/agent/approvals/pending',
    }) as AgentPendingApprovalsResponse;
  },
  /**
   * R278/U1：**收件箱计数一次拿全**（取代 5 个分散请求：deployments / waiting /
   * stalled / backlogged / queue-stall 各发一次）。
   *
   * ⚠️ 失败语义：单字段 `null` = 该计数读不到（未知），**不是 0**；
   * `degraded: true` = 至少一个子查询失败。整体不可用时后端给 503，前端走 catch ⇒
   * 该小节计数为 `null`，仍不伪装成 0。
   */
  inboxCounts: (signal?: AbortSignal) =>
    client.get('/agent/inbox/counts', signal ? { signal } : undefined) as Promise<AgentInboxCountsResponse>,
  /**
   * R279：**窗口内的失败会话行**（收件箱「Agent 会话失败」小节的数据源）。
   *
   * ⚠️ `status=failed` **刻意只取 `failed`**：`budget_exceeded` 的处置路径不同
   * （要改预算/换模型再重跑，不是「看看错在哪」），所以不进本小节的**行**；
   * 但它**计入** `inbox/counts.failedSessions`（运营先要知道「有几条要处理」）。
   * 两侧口径的这个差异是设计决定，不是遗漏 —— 改单边会让「计数 5、列表 3」
   * 变成两个都不解释的数字。把对齐冲动写在这里，比写在提交信息里活得久。
   *
   * ⚠️ 与 `stalledCount` / `pendingTakeoverCount` / `backloggedCount` 同款理由：
   * **独立方法**，不混进 `list` 的调用计数（既有测试断言那个方法被调了几次）。
   *
   * ⚠️ `since` 是后端新增的**可选** query：缺省 = 不筛（旧行为不变）；本模块总是显式传，
   * 因为收件箱只关心「今天要处理的」窗口，窗口外的东西在会话列表里查得到。
   */
  listFailedSessions: async (params?: { since?: string; page?: number; pageSize?: number }, signal?: AbortSignal): Promise<PageEnvelope<AgentSession>> => {
    const body: unknown = await client.get('/agent/sessions', {
      params: { status: 'failed', ...(params ?? {}) },
      ...(signal ? { signal } : {}),
    });
    return parsePageResponse<AgentSession>(body, {
      module: 'agent.listFailedSessions',
      endpoint: '/agent/sessions',
    });
  },
  /**
   * R311：TTFV 授权写入（POST /agent/telemetry/consent）。
   *
   * source 固定传 'admin-ui'：后端把它与 API 调用区分开，界面操作必须可追溯。
   * 这里刻意用**内联类型**而不是新增顶格 interface —— 仓库的
   * `check:web-type-drift` 棘轮冻结 `src/api/*.ts` 的顶层手写声明，
   * 新增具名类型必须走生成合同或基线登记（两者都不在本次写域）。
   * 字段与 admin-api `AgentTelemetryConsentResultDto` 逐字对齐；
   * 组件侧的同形 local interface 在 TelemetrySettings.tsx 内定义。
   */
  telemetryConsent: (body: { optIn: boolean; source?: 'admin-ui' }) =>
    client.post('/agent/telemetry/consent', body) as Promise<{
      systemEnabled: boolean;
      optedIn: boolean;
      installIds: string[];
      count: number;
      source: string;
    }>,
  /** R311：TTFV 授权状态（GET /agent/telemetry/status）。 */
  telemetryStatus: () =>
    client.get('/agent/telemetry/status') as Promise<{
      systemEnabled: boolean;
      count: number;
      /** R329：已知执行器总数（切片①契约），用于授权覆盖率展示。 */
      knownExecutorCount: number;
      /** R329：覆盖状态（切片①契约）。 */
      coverage: 'no_executors' | 'partial' | 'full' | 'gate_off';
      latestOptedAt: string | null;
      installs: Array<{
        installId: string;
        optIn: boolean;
        optedAt: string | null;
        userIdHash: string | null;
        source: string;
      }>;
    }>,
  /**
   * Agent 触发器配置（GET /agent/trigger-config）。
   *
   * 读面返回当前开关值与真实来源：database = 中台配置优先，environment = 环境变量默认值。
   * 这里用内联返回类型而不是新增顶层接口，保持 src/api/*.ts 手写类型棘轮不增。
   */
  getTriggerConfig: (signal?: AbortSignal) =>
    client.get<{
      cronEnabled: boolean;
      source: 'database' | 'environment';
      cron: string;
    }>('/agent/trigger-config', signal ? { signal } : undefined),
  /** Agent 触发器配置写入（PUT /agent/trigger-config，ADMIN only）。 */
  saveTriggerConfig: (cronEnabled: boolean) =>
    client.put<{ ok: true; cronEnabled: boolean }>('/agent/trigger-config', { cronEnabled }),
};

/**
 * R278 收件箱聚合的两个**合同派生**类型。
 *
 * 为什么不再手写：`scripts/check-web-type-drift.mjs` 是「手写 API 类型只减不增」
 * 的棘轮——手写副本与生成物同名同义却互不约束，后端改字段名时 tsc 照样绿、
 * 前端静默读到 `undefined`。这三个 DTO 已由 admin-api 的 `@ApiOkResponse` 导出进
 * `openapi.json` ⇒ 一律 `components['schemas'][…]` 派生（按定义不算手写）。
 *
 * 字段语义以**生成物**为准（与 `agent-inbox.dto.ts` 逐字一致）：
 * - `total` / `sessionTotal` = `number | null`，`null` 是**读不到**，绝不等于 0；
 * - `truncated = returned < total`；**`total === null` 时为 `false`**——
 *   「是否截断」本身不可知，那件事由 `degraded` 表达（brief §四 裁决）；
 * - `degraded` = 任一子查询失败，HTTP 仍 200。
 */
export type AgentPendingApprovalRow = components['schemas']['AgentPendingApprovalItemDto'];
export type AgentPendingApprovalsResponse = components['schemas']['AgentPendingApprovalsResponseDto'];
export type AgentInboxCountsResponse = components['schemas']['AgentInboxCountsResponseDto'];
