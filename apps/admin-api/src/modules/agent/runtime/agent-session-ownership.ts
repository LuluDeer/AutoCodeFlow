/**
 * 会话归属判定（切片 C：客户端数字员工一期；Wave 41 r77 B-1：会话只读交接）。
 *
 * 口径与 approvals/pending 的 GCO §5 视域过滤完全同源：原归属列是
 * `AgentSession.createdBy`，取值形如 `user:<username>`（agent 直建）/
 * `user:<数字 id>`（employee-desk / workbench 建单），兼容历史裸值；
 * 交接接收列是 `AgentSession.assignedToUserId`（`users.id`，可空）。
 * 本文件是该口径的唯一构造点，inbox 视域、检索视域与会话面放行共用，避免语义漂移。
 *
 * 判定语义：
 * · ADMIN ⇒ 读/写全量（行为不变）；
 * · USER 读面（默认 `mode="read"`）⇒ `createdBy` 命中本人 token 集，**或**
 *   `assignedToUserId === Number(viewer.id)`（交接接收人可只读浏览详情/历史/产出物）；
 * · USER 写面（`canOperateAgentSession` / `mode="write"`）⇒ **仅** `createdBy`
 *   命中本人 token 集（交接接收人不得 steer / 审批 / 改派，防止两人并发操控同一会话）；
 * · viewer 为 undefined ⇒ 内部可信调用（生产 HTTP 面经 JwtAuthGuard +
 *   RolesGuard 必有 viewer，无 viewer 先被 RolesGuard 拒；undefined 只发生在
 *   内部调用/单测装配），不做归属拦截；viewer 为 null ⇒ 显式无主体，拒绝；
 * · `createdBy` 与 `assignedToUserId` 均为空（存量行）⇒ USER 不可达（fail-closed）。
 */
import { AppError } from "../../../common/errors/app-error";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../users/entities/user.entity";

/** 会话访问模式：`read` 放行发起人与交接接收人；`write` 仅放行发起人与管理员。 */
export type AgentSessionAccessMode = "read" | "write";

/** 归属判定所需的最小会话投影。 */
export interface AgentSessionOwnershipTarget {
  createdBy?: string | null;
  assignedToUserId?: number | string | null;
}

export interface AgentSessionAccessOptions {
  mode?: AgentSessionAccessMode;
}

/** 从 viewer 提取正整数用户 id（兼容 AuthUser.id 与 ApiKeyUser/替身 userId 及字符串形态）。 */
export function resolveViewerUserId(
  viewer:
    | (Pick<AuthUser, "id"> & { userId?: number | string | null })
    | { id?: number | string | null; userId?: number | string | null }
    | null
    | undefined,
): number | null {
  if (!viewer) return null;
  const raw =
    viewer.id !== undefined && viewer.id !== null
      ? viewer.id
      : (viewer as { userId?: number | string | null }).userId;
  if (raw === undefined || raw === null || raw === "") return null;
  const numeric = Number(raw);
  return Number.isSafeInteger(numeric) && numeric > 0 ? numeric : null;
}

/** 判断该会话是否已交接给当前 viewer（字符串/数字 id 统一按正安全整数比对）。 */
export function isAssignedToViewer(
  viewer: AuthUser | null | undefined,
  session: Pick<AgentSessionOwnershipTarget, "assignedToUserId">,
): boolean {
  const viewerId = resolveViewerUserId(viewer);
  if (viewerId === null) return false;
  const raw = session.assignedToUserId;
  if (raw === undefined || raw === null || raw === "") return false;
  const assignedId = Number(raw);
  return (
    Number.isSafeInteger(assignedId) &&
    assignedId > 0 &&
    assignedId === viewerId
  );
}

/** 会话归属列的既有取值形如 `user:<username>`，兼容历史 `user:<id>` / 裸值。 */
export function viewerOwnerTokens(viewer: AuthUser): string[] {
  const tokens = new Set<string>();
  const username =
    typeof viewer.username === "string" ? viewer.username.trim() : "";
  if (username) {
    tokens.add(username);
    tokens.add(`user:${username}`);
  }
  const numericId = resolveViewerUserId(viewer);
  if (numericId !== null) {
    const id = String(numericId);
    tokens.add(id);
    tokens.add(`user:${id}`);
  } else if (viewer.id !== undefined && viewer.id !== null) {
    const id = String(viewer.id);
    tokens.add(id);
    tokens.add(`user:${id}`);
  }
  return [...tokens];
}

/**
 * 写/操控判定（steer / 审批 / 交接）：ADMIN 全量，USER 仅原发起人（`createdBy`），
 * 交接接收人不具备写/操控权限；viewer 为 undefined 视为内部可信调用。
 */
export function canOperateAgentSession(
  viewer: AuthUser | null | undefined,
  session: Pick<AgentSessionOwnershipTarget, "createdBy">,
): boolean {
  if (viewer === undefined) return true;
  if (!viewer) return false;
  if (viewer.role === UserRole.ADMIN) return true;
  const createdBy =
    typeof session.createdBy === "string" ? session.createdBy.trim() : "";
  if (!createdBy) return false;
  return viewerOwnerTokens(viewer).includes(createdBy);
}

/**
 * viewer 是否可访问该会话：
 * · 默认 `mode="read"`：ADMIN、原发起人（createdBy）、或交接接收人（assignedToUserId）；
 * · `mode="write"`：仅 ADMIN 或原发起人（等价于 `canOperateAgentSession`）；
 * · 缺席（undefined）为内部可信调用，null 显式拒绝。
 */
export function canAccessAgentSession(
  viewer: AuthUser | null | undefined,
  session: AgentSessionOwnershipTarget,
  options?: AgentSessionAccessOptions,
): boolean {
  if (canOperateAgentSession(viewer, session)) return true;
  if (options?.mode === "write") return false;
  return isAssignedToViewer(viewer, session);
}

/**
 * 归属拦截：无权访问与不存在同形返回 `AGENT_SESSION_NOT_FOUND`，
 * 不泄露会话存在性（与 requireById 的不存在口径逐字一致）。
 */
export function assertAgentSessionAccess(
  viewer: AuthUser | null | undefined,
  session: { id: string } & AgentSessionOwnershipTarget,
  options?: AgentSessionAccessOptions,
): void {
  if (!canAccessAgentSession(viewer, session, options)) {
    throw new AppError("AGENT_SESSION_NOT_FOUND", { sessionId: session.id });
  }
}

/** 写面归属拦截：仅允许原发起人或管理员操作，交接接收人与他人均同形 404。 */
export function assertAgentSessionOperate(
  viewer: AuthUser | null | undefined,
  session: { id: string } & AgentSessionOwnershipTarget,
): void {
  assertAgentSessionAccess(viewer, session, { mode: "write" });
}
