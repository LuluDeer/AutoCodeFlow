import { HttpException } from "@nestjs/common";

import {
  PROJECT_ROLE_RANK,
  isProjectRole,
} from "../project/entities/project-member.entity";
import { UserRole } from "../users/entities/user.entity";
import type { ApprovalDelegationSource } from "./entities/approval-delegation.entity";

/**
 * 审批委托的「汇报线 / 越级」最小约束（可证伪口径）。
 *
 * ## 事实边界
 *
 * 本仓 `users` 表**没有**组织树 / 汇报线 / 直属主管字段（只有 `department`
 * 部门文本、平台角色 `admin|user` 与 `isActive`）。因此本文件不臆造汇报线：
 * 只使用既有的两类可比事实——
 *
 *  1. **平台角色**：`UserRole.ADMIN` > `UserRole.USER`；
 *  2. **项目角色**：`project_members.role`（`viewer < editor < admin`，
 *     见 `PROJECT_ROLE_RANK`），仅在**双方共同项目**上比较。
 *
 * 比较结果是三态（`higher` / `equal` / `lower` / `incomparable`）：只要一侧
 * 角色缺失（旧数据 / 测试替身没有 role 字段）、或共同项目上强弱方向不一致，
 * 就返回 `incomparable` —— 不拦截（不制造假阳性），但也不声称已比较。
 * 禁止的只有「委托人确定高于受托人」这一种可证伪的情形：
 * `ADMIN` 把审批委托给 `USER`，或同一平台上项目角色高于对方仍向对方委托。
 *
 * 另一条约束是**委托环**：新增 A→B 时，若在「启用 + 时间窗相交 + 来源相交」
 * 的既有委托里已存在从 B 回到 A 的路径（B→…→A），则拒绝。过期 / 停用 /
 * 来源不相交的委托不参与成环判定（它们不生效，不应误伤）。
 */

/** 一条委托记录的最小事实源（`ApprovalDelegation` 实体子集，纯函数不依赖仓储）。 */
export interface DelegationEdgeLike {
  id: string;
  delegatorUserId: string;
  delegateUserId: string;
  sourceScope: ApprovalDelegationSource;
  startsAt: Date;
  endsAt: Date;
  enabled: boolean;
}

/** 单条项目角色事实（用于共同项目比较）。 */
export interface DelegationProjectRole {
  projectId: string;
  role: string;
}

/** 一方主体的权限快照（缺失字段表示「不可比」，不臆造）。 */
export interface DelegationAuthoritySnapshot {
  userId: string;
  role: UserRole | null | undefined;
  projectRoles?: readonly DelegationProjectRole[] | null;
}

export type DelegationAuthorityRelation =
  "higher" | "equal" | "lower" | "incomparable";

const PLATFORM_ROLE_RANK: Record<string, number> = {
  [UserRole.USER]: 1,
  [UserRole.ADMIN]: 2,
};

/** 拒绝原因（结构化，写进错误 params 与审计日志，不进用户可见文案）。 */
export type DelegationReportingLineReason =
  "DELEGATION_AUTHORITY_DOWNGRADE" | "DELEGATION_CHAIN_CYCLE";

/**
 * 汇报线约束错误：错误码复用既有 `APPROVAL_DELEGATION_FORBIDDEN`（403），
 * 不改 `common/errors/catalog`（本切片文件边界之外），具体原因放在
 * `params.reason` 里，便于调用方 / 审计按结构化字段区分。
 */
export class DelegationReportingLineError extends HttpException {
  readonly errorCode = "APPROVAL_DELEGATION_FORBIDDEN";
  readonly params: Record<string, unknown>;

  constructor(
    readonly reason: DelegationReportingLineReason,
    params: Record<string, unknown> = {},
  ) {
    const message =
      reason === "DELEGATION_AUTHORITY_DOWNGRADE"
        ? "不能把高于自身的审批权限委托给下级（平台角色 / 共同项目角色更高）"
        : "该委托会形成审批委托环（受托人已直接或间接把审批委托回委托人）";
    super(
      {
        errorCode: "APPROVAL_DELEGATION_FORBIDDEN",
        message,
        params: { reason, ...params },
      },
      403,
    );
    this.params = { reason, ...params };
  }
}

function maxProjectRoleRank(
  roles: readonly DelegationProjectRole[] | null | undefined,
): Map<string, number> {
  const out = new Map<string, number>();
  if (!Array.isArray(roles)) return out;
  for (const entry of roles) {
    if (!entry || typeof entry !== "object") continue;
    const projectId =
      typeof entry.projectId === "string" ? entry.projectId.trim() : "";
    if (!projectId) continue;
    const role = entry.role;
    if (!isProjectRole(role)) continue;
    const rank = PROJECT_ROLE_RANK[role];
    const prev = out.get(projectId);
    if (prev === undefined || rank > prev) out.set(projectId, rank);
  }
  return out;
}

/**
 * 比较委托人与受托人的审批权限强弱。
 *
 * - 平台角色不同：ADMIN > USER 直接给出 higher / lower；
 * - 平台角色相同：仅在**共同项目**上比较项目角色；没有共同项目或任一侧
 *   角色缺失 → incomparable；共同项目方向一致才给出 higher / lower，混合
 *   方向按 incomparable（不猜）。
 */
export function compareDelegationAuthority(
  delegator: DelegationAuthoritySnapshot,
  delegate: DelegationAuthoritySnapshot,
): DelegationAuthorityRelation {
  const delegatorRank = PLATFORM_ROLE_RANK[String(delegator.role ?? "")];
  const delegateRank = PLATFORM_ROLE_RANK[String(delegate.role ?? "")];
  if (delegatorRank === undefined || delegateRank === undefined) {
    return "incomparable";
  }
  if (delegatorRank > delegateRank) return "higher";
  if (delegatorRank < delegateRank) return "lower";

  const delegatorProjects = maxProjectRoleRank(delegator.projectRoles);
  const delegateProjects = maxProjectRoleRank(delegate.projectRoles);
  let sawHigher = false;
  let sawLower = false;
  for (const [projectId, dRank] of delegatorProjects) {
    const tRank = delegateProjects.get(projectId);
    if (tRank === undefined) continue;
    if (dRank > tRank) sawHigher = true;
    else if (dRank < tRank) sawLower = true;
  }
  if (!sawHigher && !sawLower) return "incomparable";
  if (sawHigher && sawLower) return "incomparable";
  return sawHigher ? "higher" : "lower";
}

/**
 * 禁止把高于自身的审批权限委托给下级（仅当角色可比且确定更高时拒绝）。
 * 返回比较结果供调用方审计 / 单测断言。
 */
export function assertNoDelegationAuthorityDowngrade(input: {
  delegator: DelegationAuthoritySnapshot;
  delegate: DelegationAuthoritySnapshot;
}): DelegationAuthorityRelation {
  const relation = compareDelegationAuthority(input.delegator, input.delegate);
  if (relation === "higher") {
    throw new DelegationReportingLineError("DELEGATION_AUTHORITY_DOWNGRADE", {
      delegatorUserId: input.delegator.userId,
      delegateUserId: input.delegate.userId,
      delegatorRole: input.delegator.role ?? null,
      delegateRole: input.delegate.role ?? null,
    });
  }
  return relation;
}

/** 来源是否相交：`all` 覆盖全部具体来源。 */
export function delegationSourceOverlaps(
  a: ApprovalDelegationSource,
  b: ApprovalDelegationSource,
): boolean {
  return a === b || a === "all" || b === "all";
}

/** 时间窗是否相交（首尾相接不算）。 */
export function delegationWindowOverlaps(
  a: { startsAt: Date; endsAt: Date },
  b: { startsAt: Date; endsAt: Date },
): boolean {
  return (
    a.startsAt.getTime() < b.endsAt.getTime() &&
    a.endsAt.getTime() > b.startsAt.getTime()
  );
}

/**
 * 一行委托在 `at` 时刻是否生效：`enabled === true && startsAt <= at < endsAt`。
 * 过期 / 未开始 / 已停用的行**不进入** `EffectiveDelegationRecord`。
 */
export function isDelegationEffectiveAt(
  row: Pick<DelegationEdgeLike, "enabled" | "startsAt" | "endsAt">,
  at: Date,
): boolean {
  if (!row || row.enabled !== true) return false;
  const start =
    row.startsAt instanceof Date ? row.startsAt : new Date(row.startsAt);
  const end = row.endsAt instanceof Date ? row.endsAt : new Date(row.endsAt);
  const atMs = at.getTime();
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()))
    return false;
  return start.getTime() <= atMs && atMs < end.getTime();
}

const MAX_CYCLE_WALK_STEPS = 512;

/**
 * 委托环检测：新增（或更新为）`delegatorUserId → delegateUserId` 这条边后，
 * 若从 `delegateUserId` 出发能沿既有生效边回到 `delegatorUserId`，即存在环。
 *
 * 参与判定的既有边必须同时满足：`enabled === true`、时间窗与候选窗相交、
 * 来源与候选来源相交；`excludeId` 用于更新场景排除自身。超过步数上限按环
 * fail-closed（脏数据兜底，不让一条坏链绕过检查）。
 */
export function assertNoDelegationCycle(input: {
  delegatorUserId: string;
  delegateUserId: string;
  sourceScope: ApprovalDelegationSource;
  startsAt: Date;
  endsAt: Date;
  edges: readonly DelegationEdgeLike[];
  excludeId?: string;
  maxSteps?: number;
}): void {
  const maxSteps = input.maxSteps ?? MAX_CYCLE_WALK_STEPS;
  const candidate = {
    startsAt: input.startsAt,
    endsAt: input.endsAt,
  };
  const eligible = input.edges.filter(
    (edge) =>
      edge.id !== input.excludeId &&
      edge.enabled === true &&
      delegationWindowOverlaps(candidate, edge) &&
      delegationSourceOverlaps(input.sourceScope, edge.sourceScope),
  );
  const outgoing = new Map<string, string[]>();
  for (const edge of eligible) {
    const list = outgoing.get(edge.delegatorUserId);
    if (list) list.push(edge.delegateUserId);
    else outgoing.set(edge.delegatorUserId, [edge.delegateUserId]);
  }

  const queue: string[] = [input.delegateUserId];
  const visited = new Set<string>([input.delegateUserId]);
  let steps = 0;
  while (queue.length > 0) {
    const current = queue.shift() as string;
    const next = outgoing.get(current) ?? [];
    for (const target of next) {
      if (target === input.delegatorUserId) {
        throw new DelegationReportingLineError("DELEGATION_CHAIN_CYCLE", {
          delegatorUserId: input.delegatorUserId,
          delegateUserId: input.delegateUserId,
        });
      }
      if (visited.has(target)) continue;
      steps += 1;
      if (steps > maxSteps) {
        // 脏数据兜底：走不完的图按环 fail-closed。
        throw new DelegationReportingLineError("DELEGATION_CHAIN_CYCLE", {
          delegatorUserId: input.delegatorUserId,
          delegateUserId: input.delegateUserId,
          steps: maxSteps,
        });
      }
      visited.add(target);
      queue.push(target);
    }
  }
}
