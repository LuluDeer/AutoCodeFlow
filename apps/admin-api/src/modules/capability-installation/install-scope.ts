/**
 * R38 / P0-4：安装作用域的**可达性判定**——纯判定 + 端口，零 I/O。
 *
 * ## 为什么把判据抽出来
 *
 * "能不能往这个项目/这个数字员工装"这件事有两个来源：项目成员表（`project_member`）
 * 与员工行（`employee.created_by` / `employee.project_id`）。前者已有唯一口径
 * （`ProjectAccessService.hasProjectRole`，本模块不重写），后者是本模块新增的判定。
 * 纯函数化的好处与 `capability-activation/activation-ownership.port.ts` 同款：
 * 内存单测可直接构造替身，不需要 Nest、不需要 PG。
 *
 * ## 越权一律 404（不是 403）
 *
 * 项目/员工标识本身携带"存在性"信息：403 等于告诉调用者"这个 id 确实存在，只是你
 * 没权限"，一次即可枚举。因此目标不存在与无权访问共用
 * `CAPABILITY_INSTALL_SCOPE_DENIED`（404）。
 */
import {
  isApiKeyUser,
  type RequestUser,
} from "../../common/interfaces/auth-user.interface";
import { UserRole } from "../users/entities/user.entity";

/** 安装写面/读面归一后的主体（JWT 会话或 API Key；与 capability-activation 同口径）。 */
export interface InstallationActor {
  /** JWT: user.id；API Key: user.userId。 */
  readonly userId: number;
  /** JWT: user.username；API Key 无用户名字段 → null。 */
  readonly username: string | null;
  /** 仅 JWT ADMIN 为 true；API Key 无 role，恒为 false。 */
  readonly isAdmin: boolean;
  readonly via: "jwt" | "apiKey";
}

/** 员工行的**最小**可见性输入（不依赖 employee 模块的实体，避免跨模块耦合）。 */
export interface EmployeeScopeRow {
  createdBy: string | null;
  projectId: string | null;
}

/** 作用域可达性端口（生产装配见 install-scope.adapter.ts，内存单测直接给替身）。 */
export const INSTALL_SCOPE_PORT = Symbol("INSTALL_SCOPE_PORT");

export interface InstallScopePort {
  /** 项目可达性：复用 `ProjectAccessService.hasProjectRole(userId, projectId, "viewer")`。 */
  canAccessProject(userId: number, projectId: string): Promise<boolean>;
  /** 员工行（不存在或标识非法 → null）。 */
  findEmployee(employeeId: string): Promise<EmployeeScopeRow | null>;
}

const UUID_SHAPE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuidShape(value: unknown): value is string {
  return typeof value === "string" && UUID_SHAPE.test(value);
}

/**
 * 属主键判定：`user:<id>|` 前缀（id 权威，不受改名影响）+ 历史裸 username / 裸 id。
 *
 * 与 `capability-visibility.ownerMatches` 同口径——本仓的 `created_by` 长期存在
 * `user:<id>|<username>` 与裸 username 两种写法，只认一种会漏判自己的历史行。
 */
export function matchesOwnerKey(
  value: unknown,
  actor: InstallationActor,
): boolean {
  if (typeof value !== "string" || value.length === 0) return false;
  if (value.startsWith(`user:${actor.userId}|`)) return true;
  if (value === String(actor.userId)) return true;
  if (actor.username && value === actor.username) return true;
  if (actor.username && value === `user:${actor.username}`) return true;
  return false;
}

/** 安装人身份键（`user:<id>|<username>`，与 `capabilities.createdBy` 同口径）。 */
export function installedByKey(actor: InstallationActor): string {
  const raw = `user:${actor.userId}|${actor.username ?? ""}`;
  return raw.length > 64 ? raw.slice(0, 64) : raw;
}

/**
 * 请求主体 → 安装主体（唯一归一入口）。
 *
 * JWT 会话有 id/username/role；API Key 主体只有 userId 且**没有 role** ⇒ 按普通主体
 * 处理（`isAdmin=false`，不因机器凭据而放宽）。主体缺失时返回 null，入口按 401 处理。
 */
export function actorOfRequest(
  user: RequestUser | null | undefined,
): InstallationActor | null {
  if (!user) return null;
  if (isApiKeyUser(user)) {
    return {
      userId: user.userId,
      username: null,
      isAdmin: false,
      via: "apiKey",
    };
  }
  return {
    userId: user.id,
    username: user.username ?? null,
    isAdmin: user.role === UserRole.ADMIN,
    via: "jwt",
  };
}

/** 该员工对调用者是否可见：ADMIN 短路 → 属主命中 → 员工所属项目可达。 */
export async function canAccessEmployee(
  employee: EmployeeScopeRow | null,
  actor: InstallationActor,
  projectAccess: (projectId: string) => Promise<boolean>,
): Promise<boolean> {
  if (!employee) return false;
  if (actor.isAdmin) return true;
  if (matchesOwnerKey(employee.createdBy, actor)) return true;
  if (
    typeof employee.projectId === "string" &&
    isUuidShape(employee.projectId)
  ) {
    return projectAccess(employee.projectId);
  }
  return false;
}

/** 可见性谓词用的 viewer 形状（与 `capability-visibility.CapabilityViewer` 逐键同源）。 */
export function viewerOf(actor: InstallationActor): {
  id: number;
  username?: string;
  role?: UserRole | string;
} {
  return {
    id: actor.userId,
    ...(actor.username ? { username: actor.username } : {}),
    ...(actor.isAdmin ? { role: UserRole.ADMIN } : {}),
  };
}

/** 校验调用者对目标安装作用域的可达性（读面、写面与版本历史共用同一判据）。 */
export async function isScopeAccessible(
  scope: InstallScopePort,
  scopeType: string,
  scopeId: string,
  actor: InstallationActor,
): Promise<boolean> {
  if (scopeType === "user") {
    return scopeId === String(actor.userId) || actor.isAdmin;
  }
  if (actor.isAdmin) return true;
  if (scopeType === "project") {
    return scope.canAccessProject(actor.userId, scopeId);
  }
  const employee = await scope.findEmployee(scopeId);
  return canAccessEmployee(employee, actor, (projectId) =>
    scope.canAccessProject(actor.userId, projectId),
  );
}
