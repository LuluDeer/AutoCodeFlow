import type { ErrorCodeDef } from "../error-code-def";

/**
 * R40-S4 · 内部委派域错误码分片（租户内员工间委派，与对外 A2A 协议无关）。
 *
 * 文案要求：`zh` 自足（裸 API / CLI / MCP / 日志直接消费）；`en` 供前端生成词条；
 * 两侧 `{{param}}` 占位符集合必须一致。
 */
export const DELEGATION_CODES = {
  /** 按 id 寻址不到委派单（或不在当前可见范围，二者同形，避免存在性枚举）。 */
  DELEGATION_NOT_FOUND: {
    status: 404,
    zh: "委派单 {{delegationId}} 不存在",
    en: "Delegation {{delegationId}} not found",
  },
  /** 无权发起 / 接收 / 裁决该委派单（无有效 grant 且非 ADMIN）。 */
  DELEGATION_FORBIDDEN: {
    status: 403,
    zh: "无权操作该委派单",
    en: "Not permitted to operate on this delegation",
  },
  /** 当前状态不允许该动作（如重复 accept、对 rejected 单再 complete）。 */
  DELEGATION_INVALID_STATE: {
    status: 409,
    zh: "委派单当前状态（{{status}}）不允许该操作",
    en: "Delegation in status {{status}} does not allow this action",
  },
  /** 不能委派给同一员工自身。 */
  DELEGATION_SAME_EMPLOYEE: {
    status: 400,
    zh: "不能委派给同一员工自身",
    en: "Cannot delegate to the same employee",
  },
  /** 拒绝 / 退回必须填写原因。 */
  DELEGATION_REASON_REQUIRED: {
    status: 400,
    zh: "拒绝原因不能为空",
    en: "Rejection reason is required",
  },
  /**
   * 委派链层级超限（R71）：超过 `MAX_DELEGATION_DEPTH`（3）层。
   *
   * 409 而不是 400：这不是请求格式错，而是**当前链路状态**不允许再往下派生一层
   * （同一条请求换一条更浅的链就能过），与 `DELEGATION_INVALID_STATE` 同类语义。
   */
  DELEGATION_CHAIN_DEPTH_EXCEEDED: {
    status: 409,
    zh: "委派链层级超限：最多 {{maxDepth}} 层，链根 {{chainRootId}} 下会派生出第 {{depth}} 层",
    en: "Delegation chain too deep: at most {{maxDepth}} levels, this would be level {{depth}} under root {{chainRootId}}",
  },
  /**
   * 链内回环（R71）：同一条链里同一 `(from,to)` 已存在，或父指针本身成环。
   *
   * 与 `loop-guard` 的 `LOOP_GUARD_SUPPRESSED`（429，速率判据）分开：这里是**链路
   * 判据**，与节奏无关——放慢也不会放行，属于请求在结构上就不该成立（409）。
   */
  DELEGATION_CHAIN_CYCLE: {
    status: 409,
    zh: "委派链 {{chainRootId}} 内出现回环，已拒绝本次委派",
    en: "Delegation chain cycle detected under root {{chainRootId}}",
  },
  /**
   * 在办委派背压闸（X-7）：同一发起方在办（open）委派数已达上限。
   *
   * 429 而非 409：这是**资源公平性**约束，不是请求结构或当前链路状态错——
   * 完成 / 撤回若干在办单后即可放行，客户端可按 429 语义稍后重试。与
   * `LOOP_GUARD_SUPPRESSED` 的速率限流不同，本闸判据是存量在办数，与节奏无关。
   */
  DELEGATION_BACKLOG_FULL: {
    status: 429,
    zh: "在办委派已达上限（{{limit}} 条，当前 {{count}} 条），请先完成或撤回部分委派后再发起",
    en: "Open delegations reached the limit ({{limit}}; currently {{count}}); complete or cancel some before proposing more",
  },
} as const satisfies Record<string, ErrorCodeDef>;
