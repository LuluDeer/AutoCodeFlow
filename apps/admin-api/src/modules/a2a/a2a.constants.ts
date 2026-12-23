/**
 * A2A 对外协议最小可行面的**协议常量**（R38 · P0-1 / P0-3）。
 *
 * ## 为什么全部集中在这里
 *
 * 对外协议一旦发布，改动的代价是「外部集成方全部改代码」，所以每个对外的名字
 * （路径、头名、能力词、状态词、版本号）都必须只有一个真值源：卡片（`GET
 * .well-known/agent-card.json`）、控制器路由、鉴权词表、错误映射全部从这里取值。
 * 一旦分散到各文件，卡片与实际路由必然漂移——而这恰恰是「外部要靠猜」的根因
 * （`docs/plan/r38/gap-a2a-collab.md` §5.1）。
 *
 * ## 与内部实现的分界（**不要越界**）
 *
 * 本文件只放**对外承诺**。内部路由清单、工具名、能力全集一律不出现在这里，
 * 也不出现在卡片响应里（§P0-3 风险条：能力清单本身就是攻击面）。
 */

/** 当前实例实现的协议版本（出站/入站同号）。 */
export const A2A_PROTOCOL_VERSION = "1";

/**
 * 可协商的协议版本集合。
 *
 * 入站版本经 `A2A-Version` 头声明（P2-1 的落地形态，先做「不匹配就明确拒绝」，
 * 不做区间协商）：不在本集合内 → 400 `A2A_UNSUPPORTED_PROTOCOL_VERSION` 并回
 * `supported` 列表，调用方据此降级，而不是收到一个含糊的 400。
 */
export const A2A_SUPPORTED_PROTOCOL_VERSIONS: readonly string[] = [
  A2A_PROTOCOL_VERSION,
];

/** 入站版本声明头（小写，HTTP 头名大小写不敏感）。 */
export const A2A_VERSION_HEADER = "a2a-version";

/**
 * 事件信封版本——与 `outbound-event-dispatcher` 的 `EVENT_SCHEMA_VERSION` 对齐。
 *
 * 只**声明**不消费：P0-1 阶段外部靠轮询，订阅（webhook）属 P0-2 切片。把版本号
 * 先写进卡片，外部可以在拿到 webhook 能力之前就按同一信封写解析代码。
 */
export const A2A_EVENT_ENVELOPE_VERSION = 1;

/**
 * 能力词（`api_keys.scopes` 空格分隔词表的扩展域）。
 *
 * 与 `task:trigger` / `task:logs` 同款「窄域名」做法：**不新增令牌类型、不改
 * scope 三档矩阵**。为什么不用既有 `manage` 粗桶：manage 覆盖了全部写端点，
 * 一个只该派活的 CI 系统不该顺手拿到「删任务 / 改执行器」的能力（§5.2）。
 */
export const A2A_WORDS = {
  create: "a2a:task:create",
  read: "a2a:task:read",
  cancel: "a2a:task:cancel",
} as const;

export type A2aWord = (typeof A2A_WORDS)[keyof typeof A2A_WORDS];

/** 对外端点（卡片里逐字给出，外部不需要读 OpenAPI）。 */
export const A2A_ENDPOINTS = {
  discovery: "/api/.well-known/agent-card.json",
  agentCard: "/api/a2a/agents/{employeeId}/card",
  createTask: "/api/a2a/tasks",
  getTask: "/api/a2a/tasks/{taskId}",
  cancelTask: "/api/a2a/tasks/{taskId}/cancel",
} as const;

/** 轮询/取消链接的模板前缀（响应里回给调用方）。 */
export const A2A_POLL_PREFIX = "/api/a2a/tasks";

/**
 * 机器面 `@WriteGuard(scope:'token')` 的理由文案（四个 handler 共用一份）。
 *
 * 抽成常量只为「一处措辞、四处一致」：这条 reason 会进 route-authz-matrix 的
 * 判定与人工复核，四处各写一份迟早漂移成四种说法。
 */
export const A2A_TOKEN_GUARD_REASON =
  "A2A 机器面：只接受 acf_ API Key（bearer）+ api_keys.scopes 能力词，由 A2aAuthGuard 承担鉴权；JWT 属人工面，两条面不互相借道";

/**
 * 认证方案声明。
 *
 * 只有一种：`acf_` API Key（bearer）。**不列 JWT**——人工面与机器面不互相借道
 * （与 P4-E `GateMachineReportGuard` 同一条边界）。
 */
export const A2A_AUTH_SCHEMES: readonly {
  scheme: string;
  credential: string;
  words: readonly string[];
}[] = [
  {
    scheme: "bearer-api-key",
    credential: "acf_<64 hex>",
    words: [A2A_WORDS.create, A2A_WORDS.read, A2A_WORDS.cancel],
  },
];

/** 入站长度上限（DTO 与服务层共用，避免两处各写一个数字）。 */
export const A2A_LIMITS = {
  objectiveMaxLength: 4000,
  idempotencyKeyMaxLength: 200,
  skillMaxLength: 128,
  /** `inputs` 的序列化上限（字节）——外部系统塞整份文件进来会撑爆上下文。 */
  inputsMaxBytes: 32 * 1024,
  slaMinMs: 1_000,
  slaMaxMs: 86_400_000,
} as const;
