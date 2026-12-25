/**
 * C9：会话审批历史的**白名单投影**（普通用户只读面）。
 *
 * 背景：`GET /api/agent/sessions/:id/approvals` 此前是类级 `@Roles(ADMIN)`，且
 * 直接把仓储整行 `...row` 透出。放行会话所有者后，原本只在管理面流动的列会
 * 成为员工侧读面，因此这里改为逐字段取，并把「取哪几列、为什么不取」集中在一处
 * （控制器只负责鉴权与调用，行形状不散落在 controller 里）。
 *
 * 出域（管理面，员工侧无可读信息）：
 *  - `policyFingerprint`：批准这份授权时所依据策略的内容摘要（sha256）；
 *  - `revokedAt` / `revokedBy`：只属于派生的会话级授权行，而 `listForSession`
 *    只列 `scope='once'` 源单（两列恒 NULL）；
 *  - `requiredApprovers` / `cosignStatus`：会签管理面，读面在 approval-center
 *    的专用端点。
 *
 * ## C8：`expiresAt` 从「出域」改成「下发服务端算好的绝对值」
 *
 * 上一轮把 `expiresAt` 剔出去的理由是「客户端拿到只会误读成『还能用多久』」。
 * 这条理由今天仍然成立，但它针对的是**把口径交给客户端**，不是**给绝对值**：
 *
 *  · 口径在服务端（`AGENT_APPROVAL_TTL_MS`，可配置、可缩窄）。客户端若拿
 *    `createdAt + 7 天` 自己算，口径一变它就**静默算错**，而且没有任何一处会
 *    报错——这才是「误读成还能用多久」的真实形态；
 *  · 干脆不给时间，则走向另一个极端：7 天没人点 ⇒ 扫成 `expired` ⇒ 会话
 *    `failed`，员工侧只看到「审批单不见了 + 会话失败」，无从判断是「还能再等」
 *    还是「早就关了」。
 *
 * 所以这里下发 `createdAt + approvalTtlMs` 这个**绝对时刻**（由调用方注入服务端
 * 同一份 TTL 常量算出），客户端只做倒计时展示、**不自己加天数**；期限口径本身
 * 仍然不出域。`status='expired'` 时再给 `expiredAt`（= `decidedAt`，由
 * `expireStalePending` 写入）——「系统已关闭（超时）」与关闭时刻都成为事实，
 * 而不是让前端按 status 猜。
 *
 * 保留：`preview` / `argsDigest` 是 admin-web 审批「入参」列（`ApprovalArgsCell`）
 * 的依赖，且已通过 `GET /agent/approvals/pending`（同为 USER 可读、同一份「脱敏 +
 * 截断」实现）对会话所有者可见 ⇒ 本投影不新增泄密面。
 *
 * 纯函数：不读时间、不读仓储、不抛错，便于单测逐列核对。
 */

/** 投影需要的行形状（仓储行的一个结构子集；避免 util 依赖实体类型）。 */
export interface ApprovalHistorySourceRow {
  readonly id: string;
  readonly approvalKey: string;
  readonly sessionId: string;
  readonly toolName: string;
  readonly reason: string | null;
  readonly status: string;
  readonly scope: string | null;
  readonly argsDigest: string | null;
  readonly preview: string | null;
  readonly decidedBy: string | null;
  readonly decidedAt: Date | null;
  readonly consumedAt: Date | null;
  readonly createdAt: Date;
}

/**
 * `createdAt + ttl` 的**唯一**算法（本文件内只此一处）。
 *
 * 只做加法、不读时钟 ⇒ 同一行在任何时刻投影出同一个到期时刻（可重放、可逐值断言）。
 * 非 Date / 无效 Date ⇒ null（坏列降级，不抛错、不拿当前时间兜底）。
 */
function deriveExpiresAt(createdAt: unknown, ttlMs: number): Date | null {
  if (!(createdAt instanceof Date)) return null;
  const base = createdAt.getTime();
  if (!Number.isFinite(base) || !Number.isFinite(ttlMs)) return null;
  return new Date(base + ttlMs);
}

/**
 * 一行审批 → 员工侧读面投影。
 *
 * `sessionGrantEligible` 是派生值（该工具名是否支持「本会话免审」），由调用方注入，
 * 保持本函数对审批服务的零依赖。
 */
export function projectApprovalHistoryRow<T extends ApprovalHistorySourceRow>(
  row: T,
  sessionGrantEligible: boolean,
  /**
   * 服务端审批 TTL（`AGENT_APPROVAL_TTL_MS`）。由调用方注入而不是本文件 import：
   * 本函数是纯函数（不读时间、不读仓储），而 TTL 是**口径**，口径必须只有一个
   * 来源（录入 pending 面 (`agent-inbox.service`) 与清扫 (`expireStalePending`) 的
   * 也是同一份常量）。
   */
  approvalTtlMs: number,
): {
  id: string;
  approvalKey: string;
  sessionId: string;
  toolName: string;
  reason: string | null;
  status: string;
  scope: string | null;
  argsDigest: string | null;
  preview: string | null;
  decidedBy: string | null;
  decidedAt: Date | null;
  consumedAt: Date | null;
  createdAt: Date;
  /**
   * 到期时刻（= `createdAt + approvalTtlMs`，服务端算好的绝对值）。
   *
   * `createdAt` 不是有效 Date 时给 null —— 不是「没有时效」，是「这次读不出时效」；
   * 本函数**不抛错**（列级降级，与其它坏列同口径），客户端按 `unknown` 展示。
   */
  expiresAt: Date | null;
  /**
   * 系统收口的时刻：仅 `status='expired'` 时非空（= `decidedAt`）。
   * 其它状态恒 null——「没被系统关掉」与「不知道」不能混为一谈。
   */
  expiredAt: Date | null;
  sessionGrantEligible: boolean;
} {
  return {
    id: row.id,
    approvalKey: row.approvalKey,
    sessionId: row.sessionId,
    toolName: row.toolName,
    reason: row.reason,
    status: row.status,
    scope: row.scope,
    argsDigest: row.argsDigest,
    preview: row.preview,
    decidedBy: row.decidedBy,
    decidedAt: row.decidedAt,
    consumedAt: row.consumedAt,
    createdAt: row.createdAt,
    expiresAt: deriveExpiresAt(row.createdAt, approvalTtlMs),
    expiredAt: row.status === "expired" ? row.decidedAt : null,
    sessionGrantEligible,
  };
}
