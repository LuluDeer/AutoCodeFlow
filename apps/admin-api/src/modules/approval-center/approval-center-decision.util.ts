import type { Logger } from "@nestjs/common";
import type { ConfigService } from "@nestjs/config";
import type { ModuleRef } from "@nestjs/core";
import type { DataSource } from "typeorm";

import {
  guardDistinctApprover,
  resolveSodSelfApprovalPolicy,
} from "../../common/authz/sod.util";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import type { AuditService } from "../audit/audit.service";
import type { EmployeeGrantRequestService } from "../employee/employee-grant-request.service";
import { UserRole } from "../users/entities/user.entity";
import {
  ApprovalDelegationService,
  type EffectiveDelegationRecord,
} from "../approval-delegation/approval-delegation.service";
import {
  assertCanDecide,
  resolveApprovalDecisionAuthz,
  type ApprovalDecisionBasis,
} from "./approval-decide-authz.util";
import { cosignError } from "./approval-cosign.errors";
import type {
  ApprovalCenterSource,
  ApprovalDecision,
} from "./approval-center.constants";
import type { ModifiedArgsAuditDetail } from "./approval-modified-args.util";

/** 惰性解析审批外出委托服务（W41 A-2；缺席按无委托 fail-closed）。 */
export function resolveApprovalDelegationService(
  moduleRef?: ModuleRef | null,
): ApprovalDelegationService | null {
  try {
    return moduleRef?.get(ApprovalDelegationService, { strict: false }) ?? null;
  } catch {
    return null;
  }
}

/** 解析某用户当前生效委托；服务缺席 / 异常按无委托 fail-closed，不向上抛。 */
export async function resolveEffectiveDelegationsFor(opts: {
  moduleRef?: ModuleRef | null;
  userId: number | string;
  at: Date;
  logger?: Logger;
}): Promise<EffectiveDelegationRecord[]> {
  const { moduleRef, userId, at, logger } = opts;
  const svc = resolveApprovalDelegationService(moduleRef);
  if (!svc) return [];
  try {
    return await svc.effectiveFor(userId, at);
  } catch (err: unknown) {
    logger?.warn(
      `resolve effective delegations failed (fail-closed) userId=${userId}: ` +
        (err instanceof Error ? err.message : String(err)),
    );
    return [];
  }
}

/** 回查会话原始 createdBy（服务层鉴权回退用；失败不抛）。 */
export async function resolveSessionCreatedBy(
  dataSource: DataSource,
  sessionId: string,
): Promise<string | null> {
  try {
    const rows = await dataSource.query(
      `SELECT "createdBy" FROM "agent_sessions" WHERE "id" = $1 LIMIT 1`,
      [sessionId],
    );
    const createdBy = rows?.[0]?.createdBy;
    return typeof createdBy === "string" && createdBy.trim() !== ""
      ? createdBy
      : null;
  } catch {
    return null;
  }
}

/** 回查会话创建者（纯数字 id 才作为个人自动化归属；失败不抛）。 */
export async function resolveSessionOwner(
  dataSource: DataSource,
  sessionId: string,
): Promise<string | null> {
  try {
    const rows = await dataSource.query(
      `SELECT "createdBy" FROM "agent_sessions" WHERE "id" = $1 LIMIT 1`,
      [sessionId],
    );
    const createdBy = rows?.[0]?.createdBy;
    return typeof createdBy === "string" && /^\d+$/.test(createdBy)
      ? createdBy
      : null;
  } catch {
    return null;
  }
}

/**
 * 读员工授权申请的申请人 userId（审批中心 SoD 前置校验用）。
 * 查询失败返回 null，交给底层 EmployeeGrantRequestService 的权威校验兜底。
 */
export async function findGrantRequestRequesterUserId(
  dataSource: DataSource,
  id: string,
): Promise<string | number | null> {
  try {
    const rows = await dataSource.query(
      `SELECT "user_id" AS "userId" FROM "employee_grant_request" WHERE "id" = $1 LIMIT 1`,
      [id],
    );
    const row = Array.isArray(rows)
      ? (rows[0] as { userId?: unknown } | undefined)
      : undefined;
    const value = row?.userId;
    return typeof value === "number" || typeof value === "string"
      ? value
      : null;
  } catch {
    return null;
  }
}

/** 单条审批决策审计 detail 的纯构造器（E-2：授权依据 + 渠道）。 */
export function buildDecisionAuditDetail(input: {
  source: ApprovalCenterSource;
  id: string;
  decision: ApprovalDecision;
  basis: ApprovalDecisionBasis;
  onBehalfOf?: number | string | null;
  channel: string;
  pendingSecond?: boolean;
  /** W59-A2：拒批规范化后的 reason（已脱敏 / 截断）与原因分类。 */
  reason?: string | null;
  reasonTruncated?: boolean;
  reasonCategory?: string | null;
  /** W59-A2：改参批准审计（before/after 脱敏摘要 + 审批人）。 */
  modifiedArgs?: ModifiedArgsAuditDetail | null;
}): Record<string, unknown> {
  return {
    scope: "item",
    source: input.source,
    id: input.id,
    decision: input.decision,
    basis: input.basis,
    onBehalfOf: input.onBehalfOf ?? null,
    channel: input.channel,
    ...(input.pendingSecond ? { pendingSecond: true } : {}),
    ...(input.reasonCategory ? { reasonCategory: input.reasonCategory } : {}),
    ...(input.reason !== undefined
      ? {
          reason: input.reason,
          reasonTruncated: input.reasonTruncated === true,
        }
      : {}),
    ...(input.modifiedArgs ? { modifiedArgs: input.modifiedArgs } : {}),
  };
}

/** 审批中心审计写入（best-effort fail-open：审计不可用 / 抛错只 warn）。 */
export async function writeApprovalAudit(
  audit: AuditService | null | undefined,
  logger: Logger,
  payload: {
    user: AuthUser;
    action: string;
    resourceId: string | null;
    detail: Record<string, unknown>;
  },
): Promise<void> {
  if (!audit) return;
  try {
    await audit.log({
      userId: payload.user.id,
      username: payload.user.username,
      action: payload.action,
      resource: "approval_center",
      resourceId: payload.resourceId ?? undefined,
      detail: payload.detail,
    });
  } catch (err: unknown) {
    logger.warn(
      `Audit write failed for ${payload.action}: ` +
        (err instanceof Error ? err.message : String(err)),
    );
  }
}

/** 固定并发池：结果保持输入顺序；worker 内部须自吞异常。 */
export async function runWithConcurrency<T, R>(
  inputs: T[],
  concurrency: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(inputs.length);
  let cursor = 0;
  const workers = Array.from(
    { length: Math.min(concurrency, inputs.length) },
    async () => {
      while (true) {
        const i = cursor++;
        if (i >= inputs.length) break;
        results[i] = await worker(inputs[i]);
      }
    },
  );
  await Promise.all(workers);
  return results;
}

/** 会签读面可见性判定：非 ADMIN 且非已投票人时，仅会话创建人 / 生效受托人可读。 */
export function assertCosignReadableWithAuthz(input: {
  user: AuthUser;
  sessionCreatedBy: string | null | undefined;
  delegations: readonly EffectiveDelegationRecord[];
}): void {
  if (input.user.role === UserRole.ADMIN) return;
  if (
    resolveApprovalDecisionAuthz({
      actor: input.user,
      source: "agent_approval",
      sessionCreatedBy: input.sessionCreatedBy,
      delegations: input.delegations,
    })
  ) {
    return;
  }
  throw cosignError("APPROVAL_COSIGN_FORBIDDEN");
}

export type GrantDecisionOutcome =
  | { kind: "unsupported" }
  | {
      kind: "decided";
      basis: ApprovalDecisionBasis;
      onBehalfOf: string | null;
    };

/**
 * W41 A-1 / A-2 / E-2：`employee_grant_request` 单条决策流程。
 *
 * - 先过服务层鉴权（ADMIN 或覆盖本来源的生效委托受托人），再检查底层 service 是否装配；
 * - 批准前过统一 SoD 自批拦截（受托人同样不得批准自己发起的申请）；
 * - 底层成功后的逐条审计由调用方负责落（带 basis / onBehalfOf / channel）。
 */
export async function executeGrantRequestDecision(opts: {
  user: AuthUser;
  source: ApprovalCenterSource;
  id: string;
  decision: ApprovalDecision;
  reason: string | undefined;
  delegations: readonly EffectiveDelegationRecord[];
  now: Date;
  config?: ConfigService | null;
  dataSource: DataSource;
  grantSvc: EmployeeGrantRequestService | null;
  writeAudit: (payload: {
    user: AuthUser;
    action: string;
    resourceId: string | null;
    detail: Record<string, unknown>;
  }) => Promise<void>;
}): Promise<GrantDecisionOutcome> {
  const authz = assertCanDecide({
    actor: opts.user,
    source: opts.source,
    delegations: opts.delegations,
    now: opts.now,
  });
  if (!opts.grantSvc) return { kind: "unsupported" };
  const onBehalfOf =
    authz.onBehalfOf !== undefined ? String(authz.onBehalfOf) : null;
  const dto = { note: opts.reason };
  if (opts.decision === "approve") {
    const requesterUserId = await findGrantRequestRequesterUserId(
      opts.dataSource,
      opts.id,
    );
    const sodChecked = requesterUserId !== null;
    if (sodChecked) {
      await guardDistinctApprover({
        actorUserId: opts.user.id,
        requesterUserId,
        actorRole: opts.user.role,
        policy: resolveSodSelfApprovalPolicy(
          opts.config,
          "employee_grant_request",
        ),
        resourceId: opts.id,
        writeAudit: (action, detail) =>
          opts.writeAudit({
            user: opts.user,
            action,
            resourceId: opts.id,
            detail,
          }),
      });
    }
    await opts.grantSvc.approve(opts.id, dto, opts.user, { sodChecked });
  } else {
    await opts.grantSvc.reject(opts.id, dto, opts.user);
  }
  return { kind: "decided", basis: authz.basis, onBehalfOf };
}
