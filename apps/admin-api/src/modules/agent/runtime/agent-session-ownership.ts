/**
 * 会话归属判定（切片 C：客户端数字员工一期，普通 USER 放行本人会话）。
 *
 * 口径与 approvals/pending 的 GCO §5 视域过滤完全同源：归属列是
 * `AgentSession.createdBy`，取值形如 `user:<username>`（agent 直建）/
 * `user:<数字 id>`（employee-desk / workbench 建单），兼容历史裸值。
 * 本文件是该口径的唯一构造点，inbox 视域与会话面放行共用，避免两套语义漂移。
 *
 * 判定语义：
 * · ADMIN ⇒ 全量（行为不变）；
 * · USER ⇒ 仅 `createdBy` 命中本人 token 集的会话；
 * · viewer 为 undefined ⇒ 内部可信调用（生产 HTTP 面经 JwtAuthGuard +
 *   RolesGuard 必有 viewer，无 viewer 先被 RolesGuard 拒；undefined 只发生在
 *   内部调用/单测装配），不做归属拦截；viewer 为 null ⇒ 显式无主体，拒绝；
 * · `createdBy` 为空（存量行）⇒ USER 不可达（fail-closed，无法归属即不放行）。
 */
import { AppError } from "../../../common/errors/app-error";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../users/entities/user.entity";

/** 会话归属列的既有取值形如 `user:<username>`，兼容历史 `user:<id>` / 裸值。 */
export function viewerOwnerTokens(viewer: AuthUser): string[] {
  const tokens = new Set<string>();
  const username =
    typeof viewer.username === "string" ? viewer.username.trim() : "";
  if (username) {
    tokens.add(username);
    tokens.add(`user:${username}`);
  }
  if (viewer.id !== undefined && viewer.id !== null) {
    const id = String(viewer.id);
    tokens.add(id);
    tokens.add(`user:${id}`);
  }
  return [...tokens];
}

/** viewer 是否可操作该会话：ADMIN 全量，USER 仅本人，缺席为内部可信调用。 */
export function canAccessAgentSession(
  viewer: AuthUser | null | undefined,
  session: { createdBy?: string | null },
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
 * 归属拦截：非本人会话与不存在同形返回 `AGENT_SESSION_NOT_FOUND`，
 * 不泄露会话存在性（与 requireById 的不存在口径逐字一致）。
 */
export function assertAgentSessionAccess(
  viewer: AuthUser | null | undefined,
  session: { id: string; createdBy?: string | null },
): void {
  if (!canAccessAgentSession(viewer, session)) {
    throw new AppError("AGENT_SESSION_NOT_FOUND", { sessionId: session.id });
  }
}
