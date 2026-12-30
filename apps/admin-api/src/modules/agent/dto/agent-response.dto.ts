import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
  CANCEL_REASONS,
  type CancelReason,
} from "../../../common/utils/cancel-attribution";
import {
  AGENT_SESSION_KINDS,
  AGENT_SESSION_STATUSES,
  AgentSessionStatus,
} from "../entities/agent-session.entity";
import type {
  AgentBudget,
  AgentContextFoldLedgerEntry,
} from "../entities/agent-session.entity";
import { AGENT_STEP_ROLES, AgentStepRole } from "../entities/agent-step.entity";
import {
  AGENT_TOOL_CALL_STATUSES,
  AGENT_TOOL_TIERS,
  AgentToolCallStatus,
  AgentToolTier,
} from "../entities/agent-tool-call.entity";

/**
 * ARCH-23 / N-12：Agent HTTP 面（tag "Agent"，全部 ADMIN-only）的响应体
 * DTO——此前 0/5 有 schema。字段与 service 实际返回逐一对齐；POST 无
 * @HttpCode 的端点实际状态 201（create/resume）。
 */

/** agent_sessions 行（运行/挂起/终态全生命周期字段）。 */
export class AgentSessionDto {
  @ApiProperty({ format: "uuid" })
  id: string;

  @ApiProperty({ enum: AGENT_SESSION_KINDS as unknown as string[] })
  kind: string;

  @ApiProperty({ enum: AGENT_SESSION_STATUSES as unknown as string[] })
  status: AgentSessionStatus;
  @ApiProperty({ nullable: true })
  title: string | null;

  @ApiProperty({
    description: "'user:<id>' / 'cron:<name>' / 'event:<type>'（触发来源）",
  })
  triggerSource: string;

  @ApiProperty({
    nullable: true,
    description:
      "发起人（G4 四眼原则的数据基础）：'user:<username>' / 'system:<cron|event>'；" +
      "存量行 null = 未知",
  })
  createdBy: string | null;

  @ApiProperty({
    nullable: true,
    type: Number,
    description:
      "会话交接接收人用户编号（只读可见，写与 steer 仍限原发起人与管理员）；null = 未交接",
  })
  assignedToUserId: number | null;

  @ApiProperty({
    nullable: true,
    format: "uuid",
    description: "子会话血缘（sop_review 会话在此串联）",
  })
  parentSessionId: string | null;

  @ApiProperty({
    nullable: true,
    additionalProperties: true,
    description: "会话目标/上下文对象",
  })
  contextJson: Record<string, unknown> | null;

  @ApiProperty({
    nullable: true,
    additionalProperties: true,
    description: "资源范围约束（03 §5.3）；为空 = 无资源访问权限",
  })
  scopeJson: Record<string, unknown> | null;

  @ApiProperty({
    nullable: true,
    type: "object",
    properties: {
      maxSteps: { type: "number" },
      maxTokens: { type: "number" },
      wallClockMs: { type: "number" },
      maxToolCalls: { type: "number" },
    },
    description: "入队时取的预算快照（审计看到的是当时被允许的额度）",
  })
  budgetJson: AgentBudget | null;

  @ApiProperty({
    nullable: true,
    additionalProperties: true,
    description: "成功时的最终结构化结果",
  })
  resultJson: Record<string, unknown> | null;

  @ApiProperty({
    nullable: true,
    description: "由 LLM 撰写的收尾摘要",
  })
  summary: string | null;

  @ApiProperty({ nullable: true })
  errorMessage: string | null;

  @ApiPropertyOptional({
    nullable: true,
    maxLength: 128,
    description: "Structured canceller identity",
  })
  cancelledBy?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    enum: [...CANCEL_REASONS, null],
    description: "Structured cancellation reason",
  })
  cancelReason?: CancelReason | null;

  @ApiPropertyOptional({
    nullable: true,
    description: "Optional cancellation reason detail",
  })
  cancelReasonDetail?: string | null;

  @ApiProperty()
  totalSteps: number;

  @ApiProperty()
  totalTokensIn: number;

  @ApiProperty()
  totalTokensOut: number;

  @ApiProperty()
  totalToolCalls: number;

  @ApiProperty({
    nullable: true,
    description: "会话当前等待的事项（审批/澄清/...）",
  })
  waitingFor: string | null;

  @ApiProperty({ nullable: true })
  startedAt: Date | null;

  @ApiProperty({ nullable: true })
  finishedAt: Date | null;

  @ApiProperty()
  createdAt: Date;

  @ApiProperty()
  updatedAt: Date;

  // ── R68-C1（Wave 32）：运行时早已回传、Schema 漏登记的 8 列 ────────────────
  //
  // `toSessionReadView` 只剥 `reviewKey`（唯一防止去重键出网的闸，见 controller），
  // 其余**实体整行**出网；而本 DTO 此前只声明 22 列 ⇒ 运行时会回
  // `autoResumeCount`/`contextFoldLedger` 等，生成类型（admin-web `api-types.ts`）
  // 与客户端白名单却拿不到。以下按实体列逐条补登记，语义与实体列注一致。
  //
  // 契约对拍单测钉住：实体列集合 ⊆ 本类声明列 ∪ {reviewKey}，新增列未登记即红
  // （`__tests__/agent-session-dto-contract.spec.ts`）。

  @ApiProperty({
    nullable: true,
    enum: ["auto", "fallback", "user"],
    description:
      "标题来源：auto=模型生成 / fallback=首条用户文本截断 / user=用户手工命名" +
      "（钉住，自动标题不再覆盖）；null = 尚未生成或存量行",
  })
  titleSource: string | null;

  @ApiProperty({
    nullable: true,
    type: String,
    format: "date-time",
    description:
      "最近一次自动生成标题的时间（RFC3339）；用户手工命名后清空 ⇒ null",
  })
  titleGeneratedAt: Date | null;

  @ApiProperty({
    type: [Number],
    description:
      "生成标题所采纳的首轮消息序号列表；[] = 有标题但没有可核对的消息序号",
  })
  titleMessageSeqs: number[];

  @ApiProperty({
    description:
      "自动续跑次数（LLM 瞬态耗尽后的延迟补跑，服务端每会话最多自动补 1 次）；" +
      "0 = 未用过。与 backlogReenqueueCount 语义不同，不要合并读数",
  })
  autoResumeCount: number;

  @ApiProperty({
    nullable: true,
    description:
      "自动补入队次数（会话 pending 却无队列 job 时的自动修复）；0 = 未用过。" +
      "列可空（存量行），读数按 0 处理",
  })
  backlogReenqueueCount: number | null;

  @ApiProperty({
    description:
      "连续「上下文折叠了但仍超窗」的轮数；0 = 无历史。" +
      "⚠️ 0 不等于「没压缩过」——本轮是否折过看 contextFoldLedger",
  })
  contextFoldStreak: number;

  @ApiProperty({
    nullable: true,
    type: "array",
    description:
      "上下文折叠账本（最近若干轮，写入侧已封顶）。null = 无历史；" +
      "[] = 有历史但一轮都没折过。口径：只落派生，不参与重建",
    items: {
      type: "object",
      properties: {
        turnSeq: {
          type: "number",
          description: "第几轮（对应 agent_steps.seq）",
        },
        tokensBefore: {
          type: "number",
          description: "折叠前的上下文 token 数",
        },
        tokensAfter: { type: "number", description: "折叠后的上下文 token 数" },
        foldedMessages: {
          type: "number",
          description: "本轮折掉的消息条数（0 = 折叠静默 no-op）",
        },
        foldedToolCallIds: {
          type: "array",
          items: { type: "string" },
          description: "被折进摘要的工具调用 id 列表",
        },
        digestHash: {
          type: "string",
          description: "摘要全文的 sha256（全文不落库，可由同输入重算）",
        },
        maxTokens: {
          type: "number",
          description: "当时的窗口上限（判据是相对配置的）",
        },
        streakAfter: {
          type: "number",
          description: "本行落库后会话的连续不收敛计数",
        },
      },
    },
  })
  contextFoldLedger: AgentContextFoldLedgerEntry[] | null;

  @ApiProperty({
    nullable: true,
    type: String,
    format: "date-time",
    description: "子代理超时截止时刻（RFC3339）；null = 不设超时",
  })
  subagentTimeoutAt: Date | null;

  // ── R68-C2（Wave 32）：`waitingFor` 的**服务端派生**读面 ──────────────────
  //
  // 客户端此前只能原样打印 `waitingFor`（桌面 `等待：auto_resume`），把「系统 60 秒
  // 后自己重试」渲染成「卡住等你说句话」。分类与到期时刻都在服务端派生：
  // 前缀字面量只存在于 `runtime/agent-approval-waiting.ts`，客户端不再猜。

  @ApiProperty({
    enum: ["approval", "auto_resume", "other"],
    description:
      "在等什么（由 waitingFor 服务端派生）：approval=等人批（有 approvalKey）/" +
      "auto_resume=系统 60 秒后自动重试（**不需要人**）/ other=其它或未知",
  })
  waitingKind: "approval" | "auto_resume" | "other";

  @ApiProperty({
    nullable: true,
    type: String,
    format: "date-time",
    description:
      "自动续跑的预定恢复时刻（updatedAt + 60s，RFC3339）。" +
      "**仅 waitingKind=auto_resume 时非 null**；只用于「还有几秒」倒计时，" +
      "不承诺 job 的精确触发时刻（入队早于挂起数毫秒）",
  })
  resumeAt: Date | null;
}

/** agent_steps 行（推理轨迹逐帧）。 */
export class AgentStepDto {
  @ApiProperty({ format: "uuid" })
  id: string;

  @ApiProperty({ format: "uuid" })
  sessionId: string;

  @ApiProperty({ description: "会话内从 1 开始的序号" })
  seq: number;

  @ApiProperty({ enum: AGENT_STEP_ROLES as unknown as string[] })
  role: AgentStepRole;

  @ApiProperty({ nullable: true })
  content: string | null;

  @ApiProperty({
    nullable: true,
    description: "提供方暴露的推理通道内容",
  })
  reasoning: string | null;

  @ApiProperty({
    nullable: true,
    type: "array",
    items: { type: "object", additionalProperties: true },
    description: "助手工具调用请求原文",
  })
  toolCallsJson: unknown[] | null;

  @ApiProperty({ nullable: true })
  toolCallId: string | null;

  @ApiProperty()
  tokensIn: number;

  @ApiProperty()
  tokensOut: number;

  @ApiProperty()
  latencyMs: number;

  @ApiProperty({ nullable: true })
  provider: string | null;

  @ApiProperty({ nullable: true })
  model: string | null;

  @ApiProperty({
    nullable: true,
    description:
      "本步 LLM 成本（微美元整数，写入时按当次单价算）。NULL = 未记录：" +
      "存量行 / 查不到单价 / 非模型步——读面必须显示「未记录」，绝不当 0 展示",
  })
  costMicroUsd: number | null;

  @ApiProperty({
    nullable: true,
    description:
      "本步所用 system prompt 的版本标识。NULL = 未记录（存量行）；" +
      "unversioned = 记了但当次没有版本标识",
  })
  promptVersion: string | null;

  @ApiProperty({
    nullable: true,
    description: "压缩后的步骤摘要（保留分级）",
  })
  summary: string | null;

  @ApiProperty()
  createdAt: Date;
}

/** agent_tool_calls 行（工具面全审计）。 */
export class AgentToolCallDto {
  @ApiProperty({ format: "uuid" })
  id: string;

  @ApiProperty({ format: "uuid" })
  sessionId: string;

  @ApiProperty({ nullable: true, format: "uuid" })
  stepId: string | null;

  @ApiProperty()
  toolName: string;

  @ApiProperty({ enum: AGENT_TOOL_TIERS })
  tier: AgentToolTier;

  @ApiProperty({ nullable: true, additionalProperties: true })
  argsJson: Record<string, unknown> | null;

  @ApiProperty({
    nullable: true,
    additionalProperties: true,
    description: "resultTruncated 为真时被单次调用大小上限截断",
  })
  resultJson: Record<string, unknown> | null;

  @ApiProperty()
  resultTruncated: boolean;

  @ApiProperty({ enum: AGENT_TOOL_CALL_STATUSES })
  status: AgentToolCallStatus;

  @ApiProperty({ nullable: true })
  errorMessage: string | null;

  @ApiProperty({
    nullable: true,
    type: String,
    maxLength: 128,
    description: "关联的审批业务键；历史 UUID 原样保留",
  })
  approvalId: string | null;

  @ApiProperty()
  durationMs: number;

  /**
   * 本行 status 最后一次变更的时刻（迁移 083 / C2）。
   *
   * 存量行（迁移前写入的记录）是 NULL——那是「不知道」，不是「没变过」；
   * 消费方不要拿 createdAt 替它，也不要按非空用：崩溃点判定正是建立在这条
   * 事实的诚实性上。
   *
   * 语义只留在这里（JSDoc），**没有写进 `@ApiProperty` 的 description**：
   * 本仓 API-I18N 纪律是「源码只写中文，英文集中在
   * `scripts/api-i18n/data/openapi-en-map.json`，以中文原文为键」。缺映射时
   * `swagger:export` 的注入步骤会整步失败、CI 的 check:api-i18n 变红。要把这段
   * 语义送上文档面时，请连同英文映射一起补。
   */
  @ApiProperty({ nullable: true })
  stateChangedAt: Date | null;

  @ApiProperty()
  createdAt: Date;
}

/** GET /agent/sessions —— 裸分页 {items,total}（与 /sop 同形态，无页元数据）。 */
export class AgentSessionListResponseDto {
  @ApiProperty({ type: [AgentSessionDto] })
  items: AgentSessionDto[];

  @ApiProperty()
  total: number;
}

/** GET /agent/sessions/:id —— 详情四合一。 */
export class AgentSessionDetailResponseDto {
  @ApiProperty({ type: AgentSessionDto })
  session: AgentSessionDto;

  @ApiProperty({
    type: [AgentStepDto],
    description: "按 seq 排序的推理轨迹",
  })
  steps: AgentStepDto[];

  @ApiProperty({ type: [AgentToolCallDto] })
  toolCalls: AgentToolCallDto[];

  @ApiProperty({
    type: [AgentSessionDto],
    description: "子会话（parentSessionId = 本会话）",
  })
  children: AgentSessionDto[];
}

/** POST /agent/sessions —— 入队回执（会话本体经轮询/详情消费）。 */
export class AgentSessionCreateResponseDto {
  @ApiProperty({ format: "uuid" })
  id: string;

  @ApiProperty({ description: "创建时恒为 'pending'" })
  status: AgentSessionStatus;
}

/**
 * POST /agent/sessions/:id/resume —— 恢复回执。**soft-fail 形态**：终态会话
 * 不抛错，返回 {ok:false, reason}（200）；running 会话才 409（B-8 双跑拒绝）。
 */
export class AgentSessionResumeResponseDto {
  @ApiProperty({ description: "false = 会话已终态，应新建一个会话" })
  ok: boolean;

  @ApiPropertyOptional({ description: "ok=false 时出现" })
  reason?: string;
}

/** GET /agent/budget —— 当前生效预算（config 可覆盖，缺省回退内建值）。 */
export class AgentBudgetResponseDto {
  @ApiProperty()
  maxSteps: number;

  @ApiProperty()
  maxTokens: number;

  @ApiProperty()
  wallClockMs: number;

  @ApiProperty()
  maxToolCalls: number;
}

/**
 * R211：`GET /agent/sessions/queue-stall` 的响应契约。
 *
 * ⚠️ 这三个"不完整"位**各有方向**（判据文档 §3.5），不能合并：
 * · `degraded`        —— 可能**误报**（结构性量读失败）⇒ 前端显示「未知」；
 * · `degradedCounts`  —— 可能**漏报**（计数类读失败）⇒ 不改变结论，只是「数字可能更大」；
 * · `workersKnown`    —— `workers === 0` **是不是事实**（false ⇒ 那只是回落值）。
 *
 * 在此之前该端点**没有任何 response schema**（`openapi.json` 里只有 `{"200":{"description":""}}`）
 * ⇒ 前端只能手写类型、且新增字段在契约面**完全不可见**。这里补上即消除该盲区。
 */
export class AgentQueueStallResponseDto {
  @ApiProperty({ description: "是否停摆（有活排队但结构上没人能消费）" })
  stalled: boolean;

  @ApiProperty({
    nullable: true,
    enum: ["paused", "no-worker"],
    description:
      "成因；不停摆时为 null。两者的处置不同（前者 resume，后者查进程）",
  })
  reason: string | null;

  @ApiPropertyOptional({
    nullable: true,
    description:
      "在排队等消费的 job 数（waiting + delayed + prioritized，不含 active）。仅全量视角（ADMIN）返回；普通用户视角有意省略（隐私口径，见 stallForViewer）",
  })
  pendingJobs?: number | null;

  @ApiProperty({
    description:
      "是否有**可能导致误报**的观测失败（active/workers/paused 读失败）——前端据此显示「未知」，既不敢报也不敢说正常",
  })
  degraded: boolean;

  @ApiProperty({
    description:
      "是否有**可能导致漏报**的计数类观测失败（waiting/delayed/prioritized）——**不改变结论**，只在已报停摆时说明「在排队数可能更大」",
  })
  degradedCounts: boolean;

  @ApiProperty({
    description:
      "workers 是否读到了。false 时 snapshot 里的 workers=0 **不是事实**，只是回落值",
  })
  workersKnown: boolean;
}

/**
 * R211：`GET /agent/sessions/queue-idle` 的响应契约（同上：此前无 response schema）。
 */
export class AgentQueueIdleResponseDto {
  @ApiProperty({ description: "是否空转（worker 在册却不再消费新 job）" })
  idleStuck: boolean;

  @ApiProperty({
    description: "最老 waiting job 的年龄（毫秒）；无 job 或读失败时为 0",
  })
  oldestAgeMs: number;

  @ApiProperty({
    description: "判定用的阈值（毫秒）—— 由墙钟预算 × 并发槽位数 + 一拍推导",
  })
  thresholdMs: number;

  @ApiProperty({
    description: "当前 waiting 计数（读失败时为 0 且 degraded 为 true）",
  })
  waitingCount: number;

  @ApiProperty({ description: "最老 job 是否「曾开始过又回到 waiting」" })
  retried: boolean;

  @ApiProperty({
    nullable: true,
    enum: ["queue-stall"],
    description:
      "本条判据让位给别的判据时说明成因；null = 本判据是这一格的最终结论",
  })
  suppressedBy: string | null;

  @ApiProperty({
    description:
      "是否读不到观测量——此时 idleStuck 恒 false（**不完整的判定**）",
  })
  degraded: boolean;

  @ApiProperty({
    description: "阈值推导依据（运营问「这个数哪来的」时的答案）",
    type: "object",
    properties: {
      wallClockMs: { type: "number" },
      concurrency: { type: "number" },
      tickMs: { type: "number" },
      thresholdMs: { type: "number" },
      formula: { type: "string" },
    },
  })
  basis: {
    wallClockMs: number;
    concurrency: number;
    tickMs: number;
    thresholdMs: number;
    formula: string;
  };
}

/**
 * R221：`GET /agent/sessions/backlogged` 的响应契约。
 *
 * 此前该端点**没有 response schema**（`openapi.json` 里只有 `{"200":{"description":""}}`）
 * ⇒ 前端只能手写类型、且新增字段在契约面完全不可见。与 R211 补的 stall/idle 同款盲区。
 */
export class AgentBacklogResponseDto {
  @ApiProperty({
    type: [String],
    description:
      "判定为「积压」的会话 id（pending 但队列里没有任何指向它的 job）",
  })
  sessionIds: string[];

  @ApiProperty({ description: "积压条数（= sessionIds.length）" })
  count: number;

  @ApiProperty({
    description:
      "本次实际对账了多少条 pending 会话（诊断用：为 0 说明没有 pending）",
  })
  probed: number;

  @ApiProperty({
    description:
      "是否因上限截断（pending 会话数 > BACKLOG_PROBE_LIMIT 或预算耗尽）。⚠️ 截断时数字带「下界」语义：实际可能更多",
  })
  truncated: boolean;
}
