import { AppError } from "../../common/errors/app-error";
import type { ErrorCode } from "../../common/errors/error-codes";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { UserRole } from "../users/entities/user.entity";
import type { ApprovalDelegationSource } from "../approval-delegation/entities/approval-delegation.entity";
import {
  APPROVAL_CENTER_SOURCES,
  type ApprovalCenterSource,
} from "./approval-center.constants";

/** 审批处置授权依据：管理员 / 会话发起人本人 / 生效委托代办。 */
export type ApprovalDecisionBasis = "admin" | "owner" | "delegation";

/** 授权判定通过后的结构化结果（供审计与响应 DTO 消费）。 */
export interface ApprovalDecisionAuthzResult {
  basis: ApprovalDecisionBasis;
  onBehalfOf?: number | string;
  onBehalfOfUsername?: string | null;
  delegationId?: string;
}

/** 生效委托的最小读面契约（兼容实体、EffectiveDelegationRecord 与单测替身）。 */
export interface ActiveDelegationLike {
  id?: string;
  delegatorUserId: string;
  delegatorUsername?: string | null;
  delegatorRole?: UserRole | string | null;
  delegateUserId: string;
  sourceScope: ApprovalDelegationSource;
  startsAt: Date | string;
  endsAt: Date | string;
  enabled: boolean;
}

export interface ApprovalDecisionAuthzInput {
  actor: Pick<AuthUser, "id" | "username" | "role">;
  source: ApprovalCenterSource;
  /** `agent_approval` 所属会话的 `createdBy`（如 `user:<username>` / `user:<id>`）。 */
  sessionCreatedBy?: string | null;
  /** actor 当前有效的委托列表（来自 `ApprovalDelegationService.effectiveFor`）。 */
  delegations?: readonly ActiveDelegationLike[];
  /** 判定时刻（默认当前时间）。 */
  now?: Date;
}

/**
 * 构造一个用户在 `agent_sessions.createdBy` 列可能出现的全部身份串：
 * `user:<username>` / `user:<id>` / `<username>` / `<id>`。
 */
export function buildOwnerIdentityCandidates(
  userId: number | string,
  username?: string | null,
): string[] {
  const out = new Set<string>();
  const idStr = String(userId).trim();
  if (idStr) {
    out.add(idStr);
    out.add(`user:${idStr}`);
  }
  const uname = typeof username === "string" ? username.trim() : "";
  if (uname) {
    out.add(uname);
    out.add(`user:${uname}`);
  }
  return [...out];
}

/** 判定 `session.createdBy` 是否归属指定用户。 */
export function matchesSessionOwner(
  createdBy: string | null | undefined,
  userId: number | string,
  username?: string | null,
): boolean {
  if (!createdBy) return false;
  const trimmed = createdBy.trim();
  if (!trimmed) return false;
  return buildOwnerIdentityCandidates(userId, username).includes(trimmed);
}

function toTimestamp(value: Date | string): number {
  return value instanceof Date ? value.getTime() : new Date(value).getTime();
}

function isWindowActive(d: ActiveDelegationLike, nowMs: number): boolean {
  if (!d.enabled) return false;
  const startMs = toTimestamp(d.startsAt);
  const endMs = toTimestamp(d.endsAt);
  if (Number.isNaN(startMs) || Number.isNaN(endMs)) return false;
  return startMs <= nowMs && nowMs < endMs;
}

function coversSource(
  scope: ApprovalDelegationSource,
  source: ApprovalCenterSource,
): boolean {
  return scope === "all" || scope === source;
}

/**
 * 反越权约束：普通用户不能把「自己本来就没有的 ADMIN 审批权」委托给另一名普通用户。
 *
 * - `delegatorRole` 为 ADMIN，或未提供（单测最小替身）：可覆盖 `sourceScope` 内全部单据；
 * - `delegatorRole` 显式为非 ADMIN（如 USER）：仅可代办该委托人本人会话的 `agent_approval`。
 */
function delegatorCoversItem(
  d: ActiveDelegationLike,
  source: ApprovalCenterSource,
  sessionCreatedBy?: string | null,
): boolean {
  if (d.delegatorRole == null || d.delegatorRole === UserRole.ADMIN) {
    return true;
  }
  if (source !== "agent_approval") {
    return false;
  }
  return matchesSessionOwner(
    sessionCreatedBy,
    d.delegatorUserId,
    d.delegatorUsername,
  );
}

/**
 * 解析审批处置授权依据（纯函数，无 IO）。
 *
 * 规则优先级：
 *  1. `ADMIN` → `{ basis: "admin" }`；
 *  2. `source === "agent_approval"` 且会话归属 actor → `{ basis: "owner" }`；
 *  3. 存在命中 `(actor, source, now)` 且委托人有权覆盖该单的生效委托 →
 *     `{ basis: "delegation", onBehalfOf: delegatorUserId, ... }`；
 *  4. 其余 → `null`。
 */
export function resolveApprovalDecisionAuthz(
  input: ApprovalDecisionAuthzInput,
): ApprovalDecisionAuthzResult | null {
  const { actor, source, sessionCreatedBy, delegations = [] } = input;
  if (actor.role === UserRole.ADMIN) {
    return { basis: "admin" };
  }

  // 部署审批的授权依据是 executor_user_bindings 设备归属，不能由委托代办绕过；
  // 列表的 owner 依据由 listApprovalItemsPage 在 SQL 归属过滤后单独标注。
  if (source === "app_deployment") {
    return null;
  }

  if (
    source === "agent_approval" &&
    matchesSessionOwner(sessionCreatedBy, actor.id, actor.username)
  ) {
    return { basis: "owner" };
  }

  const nowMs = (input.now ?? new Date()).getTime();
  const actorIdStr = String(actor.id).trim();
  for (const d of delegations) {
    if (String(d.delegateUserId).trim() !== actorIdStr) continue;
    if (!isWindowActive(d, nowMs)) continue;
    if (!coversSource(d.sourceScope, source)) continue;
    if (!delegatorCoversItem(d, source, sessionCreatedBy)) continue;
    return {
      basis: "delegation",
      onBehalfOf: d.delegatorUserId,
      ...(d.delegatorUsername !== undefined
        ? { onBehalfOfUsername: d.delegatorUsername }
        : {}),
      ...(d.id ? { delegationId: d.id } : {}),
    };
  }

  return null;
}

/**
 * 既有权（从）操作被拒码：`common/errors/catalog/bulk-ops-codes.ts` 中已定义
 * `status: 403` / zh「无权操作该条目」/ en「Not authorized to operate on this item」，
 * 运行时已并入 ERROR_CATALOG 与前端 error-codes 词条。
 *
 * 该分片声明为 `Record<string, ErrorCodeDef>`，键未进入 `ErrorCode` 字面量联合；
 * 按既有码字符串引用即可复用 403 `ForbiddenException` 语义，且无需改 error-codes.ts。
 */
const DECISION_FORBIDDEN_CODE = "BULK_OPS_ITEM_FORBIDDEN" as ErrorCode;

/**
 * 断言 actor 有权处置该审批单；无权时抛 403 Forbidden（`AppError` 挂 `ForbiddenException` 原型）。
 */
export function assertCanDecide(
  input: ApprovalDecisionAuthzInput,
): ApprovalDecisionAuthzResult {
  const authz = resolveApprovalDecisionAuthz(input);
  if (!authz) {
    throw new AppError(DECISION_FORBIDDEN_CODE);
  }
  return authz;
}

/** 非 ADMIN 用户在 `listItems` SQL 层可见性过滤参数（全参数化，避免内存切表）。 */
export interface NonAdminVisibilityParams {
  /** actor 本人会话标识（`agent_approval`）。 */
  ownerCandidates: string[];
  /** 由 ADMIN 级委托覆盖的全部来源（整来源可见）。 */
  delegatedFullSources: ApprovalCenterSource[];
  /** 由非 ADMIN 委托人转交的 `agent_approval` 会话归属标识。 */
  delegatedAgentOwnerCandidates: string[];
}

/**
 * 为非 ADMIN 用户构造统一待办列表的 SQL 可见性参数：
 * 仅可见本人发起的 `agent_approval` + 生效委托覆盖范围内的待办。
 */
export function buildNonAdminVisibilityParams(
  actor: Pick<AuthUser, "id" | "username">,
  delegations: readonly ActiveDelegationLike[],
  now: Date = new Date(),
): NonAdminVisibilityParams {
  const nowMs = now.getTime();
  const actorIdStr = String(actor.id).trim();
  const ownerCandidates = buildOwnerIdentityCandidates(
    actor.id,
    actor.username,
  );
  const fullSources = new Set<ApprovalCenterSource>();
  const delegatedOwners = new Set<string>();

  for (const d of delegations) {
    if (String(d.delegateUserId).trim() !== actorIdStr) continue;
    if (!isWindowActive(d, nowMs)) continue;
    const isAdminBacked =
      d.delegatorRole == null || d.delegatorRole === UserRole.ADMIN;
    if (isAdminBacked) {
      if (d.sourceScope === "all") {
        for (const src of APPROVAL_CENTER_SOURCES) {
          // 部署审批仅按绑定设备放行，整来源委托不得扩大其可见范围。
          if (src !== "app_deployment") fullSources.add(src);
        }
      } else if (
        APPROVAL_CENTER_SOURCES.includes(d.sourceScope as ApprovalCenterSource)
      ) {
        fullSources.add(d.sourceScope as ApprovalCenterSource);
      }
    } else if (d.sourceScope === "all" || d.sourceScope === "agent_approval") {
      for (const cand of buildOwnerIdentityCandidates(
        d.delegatorUserId,
        d.delegatorUsername,
      )) {
        delegatedOwners.add(cand);
      }
    }
  }

  return {
    ownerCandidates,
    delegatedFullSources: [...fullSources],
    delegatedAgentOwnerCandidates: [...delegatedOwners],
  };
}
