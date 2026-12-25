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
 *  - `expiresAt`：源单的时效由服务端判定，客户端拿到只会误读成「还能用多久」；
 *  - `revokedAt` / `revokedBy`：只属于派生的会话级授权行，而 `listForSession`
 *    只列 `scope='once'` 源单（两列恒 NULL）；
 *  - `requiredApprovers` / `cosignStatus`：会签管理面，读面在 approval-center
 *    的专用端点。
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
 * 一行审批 → 员工侧读面投影。
 *
 * `sessionGrantEligible` 是派生值（该工具名是否支持「本会话免审」），由调用方注入，
 * 保持本函数对审批服务的零依赖。
 */
export function projectApprovalHistoryRow<T extends ApprovalHistorySourceRow>(
  row: T,
  sessionGrantEligible: boolean,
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
    sessionGrantEligible,
  };
}
