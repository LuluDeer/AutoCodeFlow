import {
  isApiKeyUser,
  type RequestUser,
} from "../../common/interfaces/auth-user.interface";
import { UserRole } from "../users/entities/user.entity";

/**
 * E-02（D-33 / D-34）：执行日志读面作用域开关的**纯决策层**。
 *
 * ## 背景（第 279 轮真栈验收）
 *
 * 真 PG + 真 Nest + 真 HTTP 实测：非属主用户的 JWT 读取他人任务的执行日志
 * 返回 **200**（`ExecutionRead.findExecution` 只按 `(id, taskId)` 查行，读面
 * 没有任何主体判定）。同轮拍板 D-33：加开关式收紧，**默认 `compat`**
 * （逐字节保留现状），`owner` 档只允许 ADMIN / 任务属主 / 项目 editor 及以上；
 * D-34 要求 compat 档必须带跨主体读取埋点 + SUNSET 截止配置，防 compat 永久化。
 *
 * ## 为什么把判定做成纯函数
 *
 * 读面收紧的判定矩阵是安全语义（ADMIN / 属主 / editor / viewer / 非成员 /
 * API-Key / 判定不可用 503 / 存量无主行），而它分散在三条 HTTP 路径
 * （REST、compat alias、SSE）与三种主体形态里。若判定直接长在服务方法里，
 * 每条路径各写一遍 `if`，任何一条漏判都是静默越权。这里只做**纯决策**
 * （输入全是已解析的事实，无 IO、无时钟、无日志），矩阵由单测逐格钉死；
 * 取数/埋点/抛错留在 `ExecutionLogRead` 协作者。
 *
 * ## 关键语义（与 D-33 拍板逐条对齐）
 *
 * - `compat`（默认）：**恒放行**（现状不变）。仅当「非 ADMIN 且非属主且非项目
 *   editor+」时标记 `crossSubject: true`，供调用方埋点 + 结构化 warn。
 *   项目角色判定 `unavailable` 在 compat 下**不**升 503（读面宽容是既有语义），
 *   按「无法证明是 editor」计入跨主体（宁可多报，不可漏报）。
 * - `owner`：ADMIN → 放行；属主 → 放行；项目 editor/admin → 放行；
 *   viewer / 非成员 / 无主体 → 拒绝；角色判定 `unavailable` → `unavailable:true`
 *   （调用方转 503 PROJECT_ROLE_UNAVAILABLE，可重试，而不是误导成 403）。
 * - `ownerUserId` 为 NULL 的存量行：**不是**任何人的属主（仅 ADMIN / 项目
 *   editor+ 可读）——保守方向，与 `assertCanWrite` 的「无主行仅 ADMIN」同姿态，
 *   但读面额外允许项目 editor+（团队协作语义，见 `canOperateAsOwner`）。
 * - API-Key 主体：`user.id` 即 key 属主的 `userId`（A-6 归一），**不享受 ADMIN
 *   短路**（机器凭据没有 role）；其属主/项目角色判定与 JWT 用户同口径。
 */

/** 读面档位：`compat` = 现状放行（默认），`owner` = 收紧到属主口径。 */
export type TaskLogReadMode = "compat" | "owner";

/** 决策命中的放行来源（用于日志/测试断言，不参与指标标签）。 */
export type TaskLogReadGrant =
  "admin" | "owner" | "project_editor" | "compat" | "none";

/**
 * 项目角色判定三态的结构化投影。
 *
 * 刻意**不** import `ProjectRoleResolution`：本文件是纯决策层，不应把
 * `project-access.service`（连带其 TypeORM 依赖）拖进任何 import 图；结构
 * 兼容即可（`ProjectRole` 是 `"viewer" | "editor" | "admin"` 的闭集）。
 */
export type TaskLogReadRoleState =
  | { readonly status: "role"; readonly role: string }
  | { readonly status: "none" }
  | { readonly status: "unavailable" };

/** 归一后的主体（JWT 会话 / API-Key 统一形态）。 */
export interface TaskLogReadActor {
  /** JWT 的 user.id；API-Key 的 key 属主 userId。 */
  readonly id: number;
  /** 仅 JWT 且 role=ADMIN 时为 true；API-Key **恒** false。 */
  readonly isAdmin: boolean;
  /** 审计/日志维度：`jwt` | `apiKey`。 */
  readonly actorType: "jwt" | "apiKey";
}

/** 决策输入——全部是已解析事实，纯函数不读 env/DB。 */
export interface TaskLogReadScopeInput {
  readonly mode: TaskLogReadMode;
  readonly isAdmin: boolean;
  readonly isOwner: boolean;
  readonly roleState: TaskLogReadRoleState;
}

/** 决策输出。 */
export interface TaskLogReadScopeDecision {
  /** 是否放行本次读取。 */
  readonly allowed: boolean;
  /**
   * compat 档下「非 ADMIN 且非属主且非项目 editor+」的跨主体读取。
   * owner 档恒 false（拒绝由 `allowed:false` 表达）。
   */
  readonly crossSubject: boolean;
  /** owner 档下项目角色判定没做完 ⇒ 调用方应转 503 而不是 403。 */
  readonly unavailable: boolean;
  /** 命中的放行来源（拒绝时为 `none`）。 */
  readonly grantedBy: TaskLogReadGrant;
}

/**
 * 配置值 → 档位（**唯一归一入口**）。
 *
 * 只认字面量 `"owner"`；其余（未设置 / 空串 / 拼错 / 非字符串）一律回落
 * `"compat"`。这与 `configuration.ts` 的归一逐字同构，单测两处都钉住，
 * 防止「配置层归一成 compat、消费层又自己判一遍」出现两套事实源。
 */
export function resolveTaskLogReadMode(raw: unknown): TaskLogReadMode {
  return raw === "owner" ? "owner" : "compat";
}

/** 项目 editor 及以上（viewer / 非成员 / 非法角色 / 判定不可用均不算）。 */
function isProjectEditorOrAbove(roleState: TaskLogReadRoleState): boolean {
  return (
    roleState.status === "role" &&
    (roleState.role === "editor" || roleState.role === "admin")
  );
}

/**
 * 纯决策：给定档位 + 主体 + 归属事实 + 项目角色三态，回答「放不放行 / 是否
 * 跨主体 / 是否该 503」。
 *
 * 判定顺序（**owner 档**）：ADMIN → 属主 → 项目 editor+；角色判定 `unavailable`
 * 只在「既不是 ADMIN 也不是属主」时才影响结论（ADMIN/属主的放行不依赖项目表，
 * 不能因为权限表抖动把合法主体打成 503）。
 */
export function decideTaskLogReadScope(
  input: TaskLogReadScopeInput,
): TaskLogReadScopeDecision {
  const { mode, isAdmin, isOwner, roleState } = input;
  const isEditor = isProjectEditorOrAbove(roleState);

  if (mode === "compat") {
    const grantedBy: TaskLogReadGrant = isAdmin
      ? "admin"
      : isOwner
        ? "owner"
        : isEditor
          ? "project_editor"
          : "compat";
    return {
      allowed: true,
      // 只有「compat」这一档是跨主体：ADMIN/属主/editor 都是合法主体。
      crossSubject: grantedBy === "compat",
      unavailable: false,
      grantedBy,
    };
  }

  if (isAdmin) {
    return {
      allowed: true,
      crossSubject: false,
      unavailable: false,
      grantedBy: "admin",
    };
  }
  if (isOwner) {
    return {
      allowed: true,
      crossSubject: false,
      unavailable: false,
      grantedBy: "owner",
    };
  }
  if (roleState.status === "unavailable") {
    // 判定没做完 ≠ 没有权限关系 ⇒ 503（可重试），不是 403。
    return {
      allowed: false,
      crossSubject: false,
      unavailable: true,
      grantedBy: "none",
    };
  }
  if (isEditor) {
    return {
      allowed: true,
      crossSubject: false,
      unavailable: false,
      grantedBy: "project_editor",
    };
  }
  return {
    allowed: false,
    crossSubject: false,
    unavailable: false,
    grantedBy: "none",
  };
}

/**
 * 请求主体 → 归一 actor（**API-Key 的 id 归一在此收口**）。
 *
 * A-6 的教训（`assertCanOperate` 注释）：`ApiKeyUser` 只有 `userId` 没有
 * `id`，任何直接读 `user.id` 的属主判定都会把它当成「无主体」而旁路掉。
 * 这里显式分流：
 * - API-Key：`id = userId`，`isAdmin = false`（机器凭据没有 role，不享受
 *   ADMIN 短路），`actorType = "apiKey"`；
 * - JWT：`id = user.id`，`isAdmin = role === ADMIN`，`actorType = "jwt"`；
 * - 无主体 / id 非法（NaN）：返回 null（owner 档由决策层拒绝）。
 */
export function resolveTaskLogReadActor(
  user: RequestUser | null | undefined,
): TaskLogReadActor | null {
  if (!user) return null;
  if (isApiKeyUser(user)) {
    const id = Number(user.userId);
    return Number.isFinite(id)
      ? { id, isAdmin: false, actorType: "apiKey" }
      : null;
  }
  const id = Number((user as { id?: unknown }).id);
  if (!Number.isFinite(id)) return null;
  return {
    id,
    isAdmin: (user as { role?: UserRole }).role === UserRole.ADMIN,
    actorType: "jwt",
  };
}
