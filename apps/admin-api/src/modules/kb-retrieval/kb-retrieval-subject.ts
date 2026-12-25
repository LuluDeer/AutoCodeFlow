import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { UserRole } from "../users/entities/user.entity";

/**
 * C04 · 知识库检索的**主体抽象**。
 *
 * ## 为什么需要它
 *
 * 改造前 `KbRetrievalService` 的读面签名是 `query(user: AuthUser, dto)`：可见性
 * 完全由「登录用户」决定。而数字员工的无值守会话没有用户主体（同一口径见
 * `modules/memory/private-memory-context.ts`：`system:schedule` / `system:*` /
 * `user:unknown` 一律零注入），于是「员工查知识」只有两条路：要么拿不到 user
 * 直接不可用，要么借一个管理员身份去查——后者是最坏的一种实现（用管理员权限
 * 替员工读全库）。
 *
 * ## 本文件只做什么
 *
 * 只定义主体形状与三条**纯判定**（构造、身份解析、审计身份），**不含任何 SQL**。
 * 可见性收口仍留在 service 内，且口径逐字不变：
 *
 *  - `user` 主体：`role === ADMIN` ⇒ 全库；否则 owner / ACL / authenticated /
 *    project 成员（旧行为原样保留）；
 *  - `employee` 主体：只按服务端解析出的 `ownerUserId` 名下可见性收敛，
 *    **永不**升级为 ADMIN（这里不查 `users.role`，也不读会话里自述的 owner）；
 *    无 owner（或非法 owner）⇒ 调用方返回空 + 可读 reason（fail-closed）。
 *
 * 「不因为 employee 就放大到全库」是本轮唯一的可见性新规则，由
 * `__tests__/kb-retrieval-subject.spec.ts` 的反证用例钉住。
 */

/**
 * 可见性只需要用户主体的两个字段：id 与 role。
 *
 * 为什么不用整个 AuthUser：主体会从**工具调用上下文**（审批注入的 ctx.actor）
 * 构造，那里的操作人只有 { id, role, username? }——为了凑 AuthUser 而编造
 * email / isActive 是假数据。AuthUser 结构上满足本类型，故旧调用方不受影响。
 */
export interface RetrievalPrincipal {
  id: number;
  role: UserRole;
  username?: string;
}

/** 检索主体：登录用户，或（无人值守会话里的）数字员工。 */
export type RetrievalSubject =
  | { kind: "user"; user: RetrievalPrincipal }
  | { kind: "employee"; employeeId: string; ownerUserId: number | null };

/**
 * 员工主体没有可证明 owner 时的可读原因。
 *
 * 文案面向**模型**而不是终端用户：说明「不是没命中，而是这次检索被主体闸门
 * 按 fail-closed 挡下了」，避免模型把空结果当成「知识库里没有这份资料」而
 * 编造答案或盲目重试。
 */
export const EMPLOYEE_NO_OWNER_REASON =
  "employee subject has no provable owner (ownerUserId missing): fail-closed, " +
  "no document was read. Ask the operator to bind this employee to an owner " +
  "account, or run the query from an owner session.";

/** 登录用户主体（旧签名的等价包装）。 */
export function userSubject(user: RetrievalPrincipal): RetrievalSubject {
  return { kind: "user", user };
}

/**
 * 从工具调用上下文的 operator（`ToolInvokeContext.actor`）构造用户主体。
 *
 * `actor.role` 的取值域与 `UserRole` 逐字相同（"admin" | "user"），因此这里
 * 是**映射**而不是猜测：只有真管理员才算 ADMIN，其它一律按普通用户收敛。
 */
export function actorSubject(actor: {
  id: number;
  role: "admin" | "user";
  username?: string;
}): RetrievalSubject {
  return userSubject({
    id: actor.id,
    role: actor.role === "admin" ? UserRole.ADMIN : UserRole.USER,
    username: actor.username,
  });
}

/**
 * 员工主体。
 *
 * `ownerUserId` 只接受**正整数**：非整数/0/负数/NaN 一律收敛为 null（fail-closed），
 * 而不是抛错——主体构造发生在工具接线路径上，构造期抛错会变成会话崩溃；而
 * 「owner 不可证明」本来就是一种合法的空结果，不是异常。
 */
export function employeeSubject(
  employeeId: string,
  ownerUserId: number | null | undefined,
): RetrievalSubject {
  const id = typeof employeeId === "string" ? employeeId.trim() : "";
  const owner = ownerUserId;
  const provableOwner =
    typeof owner === "number" && Number.isInteger(owner) && owner > 0
      ? owner
      : null;
  // 员工 id 不可证明时同样不放大可见性：owner 也一并作废。
  return {
    kind: "employee",
    employeeId: id,
    ownerUserId: id ? provableOwner : null,
  };
}

/** 运行时判据：区分「已抽象的主体」与「旧的 AuthUser 入参」。 */
export function isRetrievalSubject(value: unknown): value is RetrievalSubject {
  if (!value || typeof value !== "object") return false;
  const kind = (value as { kind?: unknown }).kind;
  if (kind === "user") {
    const user = (value as { user?: unknown }).user;
    return (
      !!user &&
      typeof user === "object" &&
      typeof (user as { id?: unknown }).id === "number"
    );
  }
  if (kind === "employee") {
    const subject = value as {
      employeeId?: unknown;
      ownerUserId?: unknown;
    };
    return (
      typeof subject.employeeId === "string" &&
      (subject.ownerUserId === null || typeof subject.ownerUserId === "number")
    );
  }
  return false;
}

/**
 * 兼容壳：旧签名 `query(user: AuthUser, dto)` 的 AuthUser 入参自动包成
 * `{ kind: "user" }`，于是现有 controller / 单测 / 调用方**零改动**且行为不变。
 */
export function toRetrievalSubject(
  subjectOrUser: AuthUser | RetrievalSubject,
): RetrievalSubject {
  return isRetrievalSubject(subjectOrUser)
    ? subjectOrUser
    : userSubject(subjectOrUser);
}

/**
 * 主体在可见性 SQL 里代表谁。
 *
 * 员工主体恒等于其 owner 的 id（不是员工自己的 id——员工不是 users 行）；
 * 无 owner ⇒ null（调用方必须据此 fail-closed）。
 */
export function subjectUserId(subject: RetrievalSubject): number | null {
  if (subject.kind === "user") return subject.user.id;
  const owner = subject.ownerUserId;
  return typeof owner === "number" && Number.isInteger(owner) && owner > 0
    ? owner
    : null;
}

/**
 * 主体是否以 ADMIN 口径查库。
 *
 * **员工主体恒 false**：这是「不因为 employee 就放大到全库」的直接实现点。
 */
export function subjectIsAdmin(subject: RetrievalSubject): boolean {
  return subject.kind === "user" && subject.user.role === UserRole.ADMIN;
}

/**
 * 审计身份：user 主体逐字沿用旧的 `user.id` / `user.username`；
 * 员工主体落 owner 的 id（若无 owner 则不写 id），用户名记 `employee:<id>`，
 * 便于从审计里区分「谁读的」与「代谁读的」。
 */
export function subjectAuditIdentity(subject: RetrievalSubject): {
  userId?: number;
  username?: string;
} {
  if (subject.kind === "user") {
    return { userId: subject.user.id, username: subject.user.username };
  }
  return {
    userId: subject.ownerUserId ?? undefined,
    username: subject.employeeId ? `employee:${subject.employeeId}` : undefined,
  };
}
