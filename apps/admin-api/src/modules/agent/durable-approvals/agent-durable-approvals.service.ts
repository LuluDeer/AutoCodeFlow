// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 938 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { Injectable, Logger, Optional } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { InjectRepository } from "@nestjs/typeorm";
import { DataSource, Repository } from "typeorm";

import { randomUUID } from "node:crypto";
import { AppError } from "../../../common/errors/app-error";
import { recordOwnershipAssertion } from "../../../common/guards/ownership-assertion.store";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import {
  clampPage,
  clampPageSize,
} from "../../../common/utils/pagination-bounds.util";
import { sanitizeSecrets } from "../../../common/utils/sanitize-secrets.util";
import { AuditService } from "../../audit/audit.service";
import { UserRole } from "../../users/entities/user.entity";
import { AgentBoundaryService } from "../boundary/agent-boundary.service";
import type { AgentToolTier } from "../entities/agent-tool-call.entity";
import { isApprovalSelfDecision } from "../runtime/agent-approval-wakeup.service";
import {
  computeApprovalPolicyFingerprint,
  SESSION_SCOPE_EXCLUDED_TOOLS,
} from "../runtime/agent-approvals.service";
import {
  canOperateAgentSession,
  resolveViewerUserId,
  viewerOwnerTokens,
} from "../runtime/agent-session-ownership";
import { AgentSessionService } from "../runtime/agent-session.service";
import {
  recordPostAuditReceipt,
  recordPreAuditReceipt,
} from "../runtime/audit-receipt";
import { AGENT_TOOL_BY_NAME, type AgentToolSpec } from "../tools/tool-registry";
import {
  buildDurableApprovalPattern,
  isDurableApprovalPatternError,
  isSha256Hex,
  isUuidShape,
} from "./durable-approval-pattern.util";
import {
  type DurableApprovalListResponseDto,
  type DurableApprovalViewDto,
  type GrantDurableApprovalDto,
  type ListDurableApprovalsQueryDto,
  type RevokeDurableApprovalResponseDto,
} from "./dto/durable-approval.dto";
import {
  AgentDurableApproval,
  DURABLE_APPROVAL_SCOPE_TYPES,
  type DurableApprovalScopeType,
  type DurableApprovalStatus,
} from "./entities/agent-durable-approval.entity";

export const DURABLE_APPROVAL_DEFAULT_MAX_USES = 20;
export const DURABLE_APPROVAL_MAX_USES_LIMIT = 100;
export const DURABLE_APPROVAL_DEFAULT_TTL_SECONDS = 3_600;
export const DURABLE_APPROVAL_MAX_TTL_SECONDS = 24 * 60 * 60;
export const DURABLE_APPROVAL_MAX_TTL_MS =
  DURABLE_APPROVAL_MAX_TTL_SECONDS * 1000;

export const DURABLE_APPROVAL_AUDIT_RESOURCE = "agent_durable_approval";
export const DURABLE_APPROVAL_GRANT_AUDIT_ACTION =
  "agent.durable_approval.grant";
export const DURABLE_APPROVAL_CONSUME_AUDIT_ACTION =
  "agent.durable_approval.consume";
export const DURABLE_APPROVAL_REVOKE_AUDIT_ACTION =
  "agent.durable_approval.revoke";
export const DURABLE_APPROVAL_OWNERSHIP_RESOURCE = "agent-durable-approvals";

/** 运行时工具调用尝试匹配并原子消费持久化审批票据的上下文。 */
export interface TryConsumeDurableApprovalContext {
  sessionId: string;
  employeeId?: string | null;
  projectId?: string | null;
  toolName: string;
  /** 可选由执行器边界透传的工具分级（仅允许收紧为 session-only，绝不降级未知或 dangerous 工具）。 */
  toolTier?: AgentToolTier | null;
  args?: Record<string, unknown> | null;
  policyFingerprint?: string | null;
  /** 为 true 时严禁消费跨会话（employee / project）票据。 */
  isSubagent?: boolean;
  /** 可选触发人信息，写入消费审计。 */
  actorUserId?: number | null;
  actorUsername?: string | null;
}

export type DurableApprovalConsumeDenialReason =
  | "unsafe_pattern"
  | "hard_disabled_tool"
  | "ineligible_tool"
  | "cosign_required"
  | "policy_fingerprint_unreadable"
  | "subagent_cross_session_blocked"
  | "no_active_match";

export interface DurableApprovalConsumeResult {
  matched: boolean;
  approval?: DurableApprovalViewDto;
  deniedReason?: DurableApprovalConsumeDenialReason;
  message?: string;
}

interface RawDurableApprovalRow {
  id: string;
  scope_type?: DurableApprovalScopeType;
  scopeType?: DurableApprovalScopeType;
  scope_id?: string;
  scopeId?: string;
  tool_name?: string;
  toolName?: string;
  pattern_digest?: string;
  patternDigest?: string;
  pattern_preview?: string;
  patternPreview?: string;
  policy_fingerprint?: string | null;
  policyFingerprint?: string | null;
  max_uses?: number | string;
  maxUses?: number | string;
  used_count?: number | string;
  usedCount?: number | string;
  expires_at?: Date | string;
  expiresAt?: Date | string;
  granted_by?: number | string;
  grantedBy?: number | string;
  revoked_at?: Date | string | null;
  revokedAt?: Date | string | null;
  revoked_by?: number | string | null;
  revokedBy?: number | string | null;
  reason?: string | null;
  created_at?: Date | string;
  createdAt?: Date | string;
}

/** TypeORM 0.3 PG 驱动对 `UPDATE ... RETURNING` 可能返回 `[rows, count]` 或 `rows`。 */
function extractReturningRows<T>(raw: unknown): T[] {
  if (!Array.isArray(raw)) return [];
  if (
    raw.length === 2 &&
    Array.isArray(raw[0]) &&
    (typeof raw[1] === "number" || raw[1] === null || raw[1] === undefined)
  ) {
    return raw[0] as T[];
  }
  return raw as T[];
}

function toIso(value: Date | string): string {
  const date = value instanceof Date ? value : new Date(value);
  return date.toISOString();
}

function toNullableIso(value: Date | string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  return toIso(value);
}

function toInt(value: number | string | null | undefined): number {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? Math.trunc(n) : 0;
}

function toNullableInt(
  value: number | string | null | undefined,
): number | null {
  if (value === null || value === undefined) return null;
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? Math.trunc(n) : null;
}

function computeStatus(
  row: {
    revokedAt: string | null;
    expiresAt: string;
    usedCount: number;
    maxUses: number;
  },
  nowMs: number,
): DurableApprovalStatus {
  if (row.revokedAt !== null) return "revoked";
  const expiresMs = Date.parse(row.expiresAt);
  if (!Number.isFinite(expiresMs) || expiresMs <= nowMs) return "expired";
  if (row.usedCount >= row.maxUses) return "exhausted";
  return "active";
}

function toView(
  raw: AgentDurableApproval | RawDurableApprovalRow,
  nowMs = Date.now(),
): DurableApprovalViewDto {
  const row = raw as RawDurableApprovalRow;
  const maxUses = toInt(row.maxUses ?? row.max_uses);
  const usedCount = toInt(row.usedCount ?? row.used_count);
  const expiresAt = toIso((row.expiresAt ?? row.expires_at) as Date | string);
  const revokedAt = toNullableIso(row.revokedAt ?? row.revoked_at);
  const createdAt = toIso((row.createdAt ?? row.created_at) as Date | string);

  return {
    id: row.id,
    scopeType: (row.scopeType ?? row.scope_type) as DurableApprovalScopeType,
    scopeId: (row.scopeId ?? row.scope_id) as string,
    toolName: (row.toolName ?? row.tool_name) as string,
    patternDigest: (row.patternDigest ?? row.pattern_digest) as string,
    patternPreview: (row.patternPreview ?? row.pattern_preview) as string,
    policyFingerprint:
      row.policyFingerprint !== undefined
        ? row.policyFingerprint
        : (row.policy_fingerprint ?? null),
    maxUses,
    usedCount,
    remainingUses: Math.max(0, maxUses - usedCount),
    status: computeStatus({ revokedAt, expiresAt, usedCount, maxUses }, nowMs),
    expiresAt,
    grantedBy: toInt(row.grantedBy ?? row.granted_by),
    revokedAt,
    revokedBy: toNullableInt(row.revokedBy ?? row.revoked_by),
    reason: row.reason ?? null,
    createdAt,
  };
}

/**
 * W45-7（F4-b）：持久化作用域审批服务。
 *
 * 核心不变量：
 *  1. 有界签发：最长 TTL 24 小时、最大可用次数 100、禁止对 `dangerous` 工具签发跨会话票据；
 *  2. 模式安全：经 `buildDurableApprovalPattern` 拒绝 shell 元字符/管道/重定向/命令替换/包装参数；
 *  3. 子代理隔离：`isSubagent=true` 时严禁消费跨会话（`employee`/`project`）票据；
 *  4. 原子并发消费：条件 `UPDATE ... SET used_count = used_count + 1 WHERE ... AND used_count < max_uses AND revoked_at IS NULL AND expires_at > NOW()` 防止竞态超额；
 *  5. 策略漂移失效：`policy_fingerprint IS NOT DISTINCT FROM $fp`，策略变更后旧票据自动不命中；
 *  6. 全链路审计：签发、消费、撤销均写入 `audit_logs`。
 */
@Injectable()
export class AgentDurableApprovalsService {
  private readonly logger = new Logger(AgentDurableApprovalsService.name);

  constructor(
    @InjectRepository(AgentDurableApproval)
    private readonly repo: Repository<AgentDurableApproval>,
    @Optional()
    private readonly dataSource?: DataSource | null,
    @Optional()
    private readonly sessions?: AgentSessionService | null,
    @Optional()
    private readonly boundary?: AgentBoundaryService | null,
    @Optional()
    private readonly audit?: AuditService | null,
    @Optional()
    private readonly config?: ConfigService | null,
  ) {}

  /** 签发一张有界的同类持久化审批票据。 */
  async grant(
    dto: GrantDurableApprovalDto,
    actor: AuthUser,
  ): Promise<DurableApprovalViewDto> {
    const actorId = this.requireActorId(actor);

    if (
      !dto ||
      !(DURABLE_APPROVAL_SCOPE_TYPES as readonly string[]).includes(
        dto.scopeType,
      )
    ) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "scopeType 必须为 session、employee 或 project",
      });
    }
    if (!isUuidShape(dto.scopeId)) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "scopeId 必须为合法 UUID 格式",
      });
    }
    const scopeId = dto.scopeId.trim();

    // 1. 确定性模式归一化 + 防 shell/包装逃逸体检
    const pattern = buildDurableApprovalPattern(dto.toolName, dto.args ?? {});
    if (isDurableApprovalPatternError(pattern)) {
      throw new AppError("STATUS_BAD_REQUEST", { detail: pattern.reason });
    }

    // 2. 工具分级与风险边界校验
    const spec = AGENT_TOOL_BY_NAME.get(pattern.toolName);
    if (spec?.hardDisabled) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `工具 ${pattern.toolName} 已被永久禁用，禁止签发持久化审批票据`,
      });
    }
    const ineligibleReason = this.getIneligibleToolReason(
      pattern.toolName,
      spec,
    );
    if (ineligibleReason) {
      throw new AppError("STATUS_BAD_REQUEST", { detail: ineligibleReason });
    }
    // 未知/外部/MCP 工具一律按 session-only 对待，绝不信任调用方传入的 dto.toolTier 降级放宽
    if (!spec && dto.scopeType !== "session") {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `未知或外部/MCP 工具（${pattern.toolName}）仅允许签发 session 作用域持久化审批票据，禁止跨会话（${dto.scopeType}）签发`,
      });
    }
    const isDangerous = spec?.tier === "dangerous";
    if (isDangerous && dto.scopeType !== "session") {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `禁止对 dangerous 级别工具（${pattern.toolName}）签发跨会话（${dto.scopeType}）持久化审批票据`,
      });
    }

    // 3. 有界次数与最长 24 小时 TTL 校验
    const maxUses = this.resolveMaxUses(dto.maxUses);
    const expiresAt = this.resolveExpiresAt(dto.ttlSeconds, dto.expiresAt);

    // 4. 策略指纹校验 / 自动快照
    const policyFingerprint = this.resolveGrantPolicyFingerprint(
      dto.policyFingerprint,
    );

    // 5. 属主 / 管理员权限收窄校验
    await this.assertCanManageScope(dto.scopeType, scopeId, actor);

    // 6. 四眼原则（blockSelfApproval / isApprovalSelfDecision）与多人会签（requiredApprovers >= 2）防护
    await this.assertGrantFourEyesAndCosign(
      dto.scopeType,
      scopeId,
      pattern.toolName,
      actor,
      actorId,
    );
    recordOwnershipAssertion(DURABLE_APPROVAL_OWNERSHIP_RESOURCE, "write");

    const sanitizedReason = this.sanitizeReason(dto.reason);

    const entity = this.repo.create({
      scopeType: dto.scopeType,
      scopeId,
      toolName: pattern.toolName,
      patternDigest: pattern.patternDigest,
      patternPreview: pattern.patternPreview,
      policyFingerprint,
      maxUses,
      usedCount: 0,
      expiresAt,
      grantedBy: actorId,
      revokedAt: null,
      revokedBy: null,
      reason: sanitizedReason,
    });
    // R16 审计收据（治理要点 3）：签发是副作用——落库之前先写前置收据。
    // 审计已装配但写入失败 => failed_pre，阻断签发（0 次 save）；审计未装配
    // （@Optional，测试/精简装配）保持既有旁路语义。
    if (!entity.id) {
      entity.id = randomUUID();
    }
    const audit = this.audit;
    if (audit) {
      const receipt = await recordPreAuditReceipt(
        (payload) => audit.log(payload),
        this.logger,
        {
          userId: actor.id,
          username: actor.username,
          action: DURABLE_APPROVAL_GRANT_AUDIT_ACTION,
          resource: DURABLE_APPROVAL_AUDIT_RESOURCE,
          resourceId: entity.id,
          detail: {
            scopeType: entity.scopeType,
            scopeId: entity.scopeId,
            toolName: entity.toolName,
            patternDigest: entity.patternDigest,
            patternPreview: entity.patternPreview,
            policyFingerprint: entity.policyFingerprint,
            maxUses: entity.maxUses,
            expiresAt: toIso(entity.expiresAt),
            reason: entity.reason,
          },
          result: "success" as const,
        },
        "Durable approval audit receipt failed",
      );
      if (receipt.outcome !== "recorded") {
        throw new AppError("STATUS_SERVICE_UNAVAILABLE", {
          detail: "持久化审批审计收据写入失败，已阻断签发",
        });
      }
    }
    const saved = await this.repo.save(entity);
    const view = toView(saved);
    return view;
  }

  /**
   * 尝试按当前调用上下文匹配并原子领取一次持久化放行额度。
   *
   * 匹配优先级：从最窄作用域到最宽作用域（`session` → `employee` → `project`）。
   * 若 `isSubagent=true` 或工具为 `dangerous`，仅检查 `session` 作用域，绝不消费跨会话票据。
   */
  async tryConsumeMatch(
    ctx: TryConsumeDurableApprovalContext,
  ): Promise<DurableApprovalConsumeResult> {
    if (!ctx || !isUuidShape(ctx.sessionId)) {
      return { matched: false, deniedReason: "no_active_match" };
    }

    const trimmedTool =
      typeof ctx.toolName === "string" ? ctx.toolName.trim() : "";
    const spec = AGENT_TOOL_BY_NAME.get(trimmedTool);
    if (spec?.hardDisabled) {
      return {
        matched: false,
        deniedReason: "hard_disabled_tool",
        message: `工具 ${trimmedTool} 已被永久禁用`,
      };
    }
    const earlyIneligible = this.getIneligibleToolReason(trimmedTool, spec);
    if (earlyIneligible) {
      return {
        matched: false,
        deniedReason: "ineligible_tool",
        message: earlyIneligible,
      };
    }

    const pattern = buildDurableApprovalPattern(ctx.toolName, ctx.args ?? {});
    if (isDurableApprovalPatternError(pattern)) {
      return {
        matched: false,
        deniedReason: "unsafe_pattern",
        message: pattern.reason,
      };
    }

    const patternSpec = AGENT_TOOL_BY_NAME.get(pattern.toolName);
    if (patternSpec?.hardDisabled) {
      return {
        matched: false,
        deniedReason: "hard_disabled_tool",
        message: `工具 ${pattern.toolName} 已被永久禁用`,
      };
    }
    const patternIneligible = this.getIneligibleToolReason(
      pattern.toolName,
      patternSpec,
    );
    if (patternIneligible) {
      return {
        matched: false,
        deniedReason: "ineligible_tool",
        message: patternIneligible,
      };
    }

    // 解析策略指纹：传入非法值或运行时 boundary 无法读出快照时一律 fail-closed
    let effectiveFingerprint: string | null;
    if (ctx.policyFingerprint !== undefined) {
      if (ctx.policyFingerprint === null) {
        effectiveFingerprint = null;
      } else if (isSha256Hex(ctx.policyFingerprint)) {
        effectiveFingerprint = ctx.policyFingerprint;
      } else {
        return {
          matched: false,
          deniedReason: "policy_fingerprint_unreadable",
          message: "policyFingerprint 格式非法，按 fail-closed 拒绝放行",
        };
      }
    } else if (this.boundary) {
      effectiveFingerprint = this.readCurrentPolicyFingerprint();
      if (!effectiveFingerprint) {
        return {
          matched: false,
          deniedReason: "policy_fingerprint_unreadable",
          message: "当前审批策略指纹不可读，按 fail-closed 拒绝消费持久化票据",
        };
      }
    } else {
      effectiveFingerprint = null;
    }

    // 多人会签闸（requiredApprovers >= 2）：存在待会签审批单时，禁止消费任何作用域的持久化票据
    const sessionId = ctx.sessionId.trim();
    if (await this.hasPendingCosignApproval(sessionId, pattern.toolName)) {
      return {
        matched: false,
        deniedReason: "cosign_required",
        message:
          "该会话存在需多人会签（requiredApprovers >= 2）的待审批单，禁止消费持久化审批票据",
      };
    }

    const isSubagent = Boolean(ctx.isSubagent);
    const isUnknownTool = !patternSpec;
    const isDangerous =
      patternSpec?.tier === "dangerous" || ctx.toolTier === "dangerous";

    const scopes: Array<{
      scopeType: DurableApprovalScopeType;
      scopeId: string;
    }> = [{ scopeType: "session", scopeId: sessionId }];

    const hasCrossSessionContext =
      isUuidShape(ctx.employeeId) || isUuidShape(ctx.projectId);

    if (!isSubagent && !isUnknownTool && !isDangerous) {
      if (isUuidShape(ctx.employeeId)) {
        scopes.push({
          scopeType: "employee",
          scopeId: ctx.employeeId.trim(),
        });
      }
      if (isUuidShape(ctx.projectId)) {
        scopes.push({
          scopeType: "project",
          scopeId: ctx.projectId.trim(),
        });
      }
    }

    for (const candidateScope of scopes) {
      const consumedRow = await this.atomicClaimOne(
        candidateScope.scopeType,
        candidateScope.scopeId,
        pattern.toolName,
        pattern.patternDigest,
        effectiveFingerprint,
      );
      if (!consumedRow) continue;

      const view = toView(consumedRow);
      await this.writeAudit(
        DURABLE_APPROVAL_CONSUME_AUDIT_ACTION,
        view.id,
        {
          approvalId: view.id,
          scopeType: view.scopeType,
          scopeId: view.scopeId,
          sessionId: ctx.sessionId.trim(),
          employeeId: isUuidShape(ctx.employeeId)
            ? ctx.employeeId.trim()
            : null,
          projectId: isUuidShape(ctx.projectId) ? ctx.projectId.trim() : null,
          toolName: view.toolName,
          patternDigest: view.patternDigest,
          patternPreview: view.patternPreview,
          policyFingerprint: view.policyFingerprint,
          usedCount: view.usedCount,
          maxUses: view.maxUses,
          remainingUses: view.remainingUses,
          isSubagent,
        },
        ctx.actorUserId
          ? {
              id: ctx.actorUserId,
              username: ctx.actorUsername ?? undefined,
            }
          : undefined,
      );
      return { matched: true, approval: view };
    }

    if (isSubagent && hasCrossSessionContext) {
      return {
        matched: false,
        deniedReason: "subagent_cross_session_blocked",
        message: "子代理禁止消费跨会话（employee / project）持久化审批票据",
      };
    }

    return { matched: false, deniedReason: "no_active_match" };
  }

  /** 按属主 / 管理员权限收窄列出持久化审批票据。 */
  async list(
    query: Partial<ListDurableApprovalsQueryDto>,
    actor: AuthUser,
  ): Promise<DurableApprovalListResponseDto> {
    const actorId = this.requireActorId(actor);
    const page = clampPage(query?.page);
    const pageSize = clampPageSize(query?.pageSize, 20);
    const isAdmin = actor.role === UserRole.ADMIN;

    if (
      !isAdmin &&
      query?.grantedBy !== undefined &&
      query.grantedBy !== actorId
    ) {
      throw new AppError("STATUS_FORBIDDEN", {
        detail: "仅管理员可按其他签发人筛选持久化审批票据",
      });
    }

    const qb = this.repo.createQueryBuilder("a");

    if (query?.scopeType) {
      qb.andWhere("a.scopeType = :scopeType", { scopeType: query.scopeType });
    }
    if (query?.scopeId) {
      if (!isUuidShape(query.scopeId)) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: "scopeId 必须为合法 UUID 格式",
        });
      }
      qb.andWhere("a.scopeId = :scopeId", { scopeId: query.scopeId.trim() });
    }
    if (query?.toolName?.trim()) {
      qb.andWhere("a.toolName = :toolName", {
        toolName: query.toolName.trim(),
      });
    }

    if (query?.status) {
      this.applyStatusFilter(qb, query.status);
    }

    if (isAdmin) {
      if (query?.grantedBy !== undefined) {
        qb.andWhere("a.grantedBy = :grantedBy", { grantedBy: query.grantedBy });
      }
    } else {
      const canSeeScopedTarget =
        Boolean(
          query?.scopeType && query?.scopeId && isUuidShape(query.scopeId),
        ) &&
        (await this.canManageScope(
          query!.scopeType!,
          query!.scopeId!.trim(),
          actor,
        ));
      if (!canSeeScopedTarget) {
        qb.andWhere("a.grantedBy = :actorId", { actorId });
      }
    }

    qb.orderBy("a.createdAt", "DESC")
      .addOrderBy("a.id", "DESC")
      .skip((page - 1) * pageSize)
      .take(pageSize);

    const [rows, total] = await qb.getManyAndCount();
    const nowMs = Date.now();
    return {
      items: rows.map((row) => toView(row, nowMs)),
      total,
      page,
      pageSize,
    };
  }

  /** 撤销单张持久化审批票据（属主、签发人或 ADMIN 可撤销；幂等）。 */
  async revoke(
    id: string,
    actor: AuthUser,
    reason?: string | null,
  ): Promise<RevokeDurableApprovalResponseDto> {
    const actorId = this.requireActorId(actor);
    if (!isUuidShape(id)) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "票据 id 必须为合法 UUID 格式",
      });
    }
    const targetId = id.trim();

    const existing = await this.repo.findOne({ where: { id: targetId } });
    if (!existing) {
      throw new AppError("STATUS_NOT_FOUND", {
        detail: "持久化审批票据不存在",
      });
    }

    const allowed =
      actor.role === UserRole.ADMIN ||
      existing.grantedBy === actorId ||
      (await this.canManageScope(existing.scopeType, existing.scopeId, actor));
    if (!allowed) {
      throw new AppError("STATUS_FORBIDDEN", {
        detail: "无权撤销该持久化审批票据",
      });
    }
    recordOwnershipAssertion(DURABLE_APPROVAL_OWNERSHIP_RESOURCE, "write");

    if (existing.revokedAt !== null) {
      return {
        revoked: true,
        alreadyRevoked: true,
        approval: toView(existing),
      };
    }

    const sanitizedReason = this.sanitizeReason(reason);
    const raw: unknown = await this.repo.query(
      `UPDATE "agent_durable_approvals"
       SET "revoked_at" = NOW(),
           "revoked_by" = $2,
           "reason" = COALESCE($3, "reason")
       WHERE "id" = $1
         AND "revoked_at" IS NULL
       RETURNING *`,
      [targetId, actorId, sanitizedReason],
    );
    const updatedRows = extractReturningRows<RawDurableApprovalRow>(raw);

    if (updatedRows.length === 0) {
      const latest = await this.repo.findOne({ where: { id: targetId } });
      if (!latest) {
        throw new AppError("STATUS_NOT_FOUND", {
          detail: "持久化审批票据不存在",
        });
      }
      return {
        revoked: true,
        alreadyRevoked: true,
        approval: toView(latest),
      };
    }

    const view = toView(updatedRows[0]);
    await this.writeAudit(
      DURABLE_APPROVAL_REVOKE_AUDIT_ACTION,
      view.id,
      {
        scopeType: view.scopeType,
        scopeId: view.scopeId,
        toolName: view.toolName,
        patternDigest: view.patternDigest,
        usedCount: view.usedCount,
        maxUses: view.maxUses,
        reason: sanitizedReason,
      },
      actor,
    );

    return {
      revoked: true,
      alreadyRevoked: false,
      approval: view,
    };
  }

  /**
   * 原子条件 UPDATE 领取单张最早到期的有效票据：
   *  - `used_count < max_uses`
   *  - `revoked_at IS NULL`
   *  - `expires_at > NOW()`
   *  - `policy_fingerprint IS NOT DISTINCT FROM $5`
   *  - `FOR UPDATE SKIP LOCKED` 避免并发竞态超额放行
   */
  private async atomicClaimOne(
    scopeType: DurableApprovalScopeType,
    scopeId: string,
    toolName: string,
    patternDigest: string,
    policyFingerprint: string | null,
  ): Promise<RawDurableApprovalRow | null> {
    const raw: unknown = await this.repo.query(
      `WITH candidate AS (
         SELECT "id"
         FROM "agent_durable_approvals"
         WHERE "scope_type" = $1
           AND "scope_id" = $2
           AND "tool_name" = $3
           AND "pattern_digest" = $4
           AND "policy_fingerprint" IS NOT DISTINCT FROM $5
           AND "revoked_at" IS NULL
           AND "expires_at" > NOW()
           AND "used_count" < "max_uses"
         ORDER BY "expires_at" ASC, "created_at" ASC, "id" ASC
         LIMIT 1
         FOR UPDATE SKIP LOCKED
       )
       UPDATE "agent_durable_approvals" AS target
       SET "used_count" = target."used_count" + 1
       FROM candidate
       WHERE target."id" = candidate."id"
         AND target."used_count" < target."max_uses"
         AND target."revoked_at" IS NULL
         AND target."expires_at" > NOW()
       RETURNING target.*`,
      [scopeType, scopeId, toolName, patternDigest, policyFingerprint],
    );

    const rows = extractReturningRows<RawDurableApprovalRow>(raw);
    return rows.length > 0 ? rows[0] : null;
  }

  private applyStatusFilter(
    qb: ReturnType<Repository<AgentDurableApproval>["createQueryBuilder"]>,
    status: DurableApprovalStatus,
  ): void {
    switch (status) {
      case "active":
        qb.andWhere("a.revokedAt IS NULL")
          .andWhere("a.expiresAt > NOW()")
          .andWhere("a.usedCount < a.maxUses");
        break;
      case "revoked":
        qb.andWhere("a.revokedAt IS NOT NULL");
        break;
      case "expired":
        qb.andWhere("a.revokedAt IS NULL").andWhere("a.expiresAt <= NOW()");
        break;
      case "exhausted":
        qb.andWhere("a.revokedAt IS NULL")
          .andWhere("a.expiresAt > NOW()")
          .andWhere("a.usedCount >= a.maxUses");
        break;
    }
  }

  private resolveMaxUses(raw: number | undefined): number {
    if (raw === undefined) return DURABLE_APPROVAL_DEFAULT_MAX_USES;
    if (
      typeof raw !== "number" ||
      !Number.isInteger(raw) ||
      raw < 1 ||
      raw > DURABLE_APPROVAL_MAX_USES_LIMIT
    ) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `maxUses 必须为 1 到 ${DURABLE_APPROVAL_MAX_USES_LIMIT} 之间的整数`,
      });
    }
    return raw;
  }

  private resolveExpiresAt(
    ttlSeconds: number | undefined,
    expiresAtRaw: string | undefined,
  ): Date {
    if (ttlSeconds !== undefined && expiresAtRaw !== undefined) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "ttlSeconds 与 expiresAt 不可同时指定",
      });
    }

    const nowMs = Date.now();
    if (ttlSeconds !== undefined) {
      if (
        typeof ttlSeconds !== "number" ||
        !Number.isInteger(ttlSeconds) ||
        ttlSeconds < 1 ||
        ttlSeconds > DURABLE_APPROVAL_MAX_TTL_SECONDS
      ) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: `ttlSeconds 必须为 1 到 ${DURABLE_APPROVAL_MAX_TTL_SECONDS}（24 小时）之间的整数`,
        });
      }
      return new Date(nowMs + ttlSeconds * 1000);
    }

    if (expiresAtRaw !== undefined) {
      const parsedMs = Date.parse(expiresAtRaw);
      if (!Number.isFinite(parsedMs)) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: "expiresAt 必须为合法 ISO-8601 时间",
        });
      }
      if (parsedMs <= nowMs) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: "expiresAt 必须晚于当前时间",
        });
      }
      if (parsedMs - nowMs > DURABLE_APPROVAL_MAX_TTL_MS) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: "持久化审批票据最长有效期不得超过 24 小时",
        });
      }
      return new Date(parsedMs);
    }

    return new Date(nowMs + DURABLE_APPROVAL_DEFAULT_TTL_SECONDS * 1000);
  }

  private resolveGrantPolicyFingerprint(
    explicit: string | null | undefined,
  ): string | null {
    if (explicit !== undefined) {
      if (explicit === null) return null;
      if (!isSha256Hex(explicit)) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: "policyFingerprint 必须为 64 位小写十六进制 SHA-256",
        });
      }
      return explicit;
    }
    return this.readCurrentPolicyFingerprint();
  }

  private readCurrentPolicyFingerprint(): string | null {
    if (!this.boundary) return null;
    try {
      const policy = this.boundary.resolveApprovalPolicy();
      return computeApprovalPolicyFingerprint({
        writeRequiresApproval: policy.writeRequiresApproval,
        dangerousRequiresApproval: policy.dangerousRequiresApproval,
        allowDangerous: policy.allowDangerous,
        executableSourceGate: this.boundary.resolveExecutableSourceGate(),
      });
    } catch (err: unknown) {
      this.logger.warn(
        `Durable approval policy fingerprint unreadable: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return null;
    }
  }

  private requireActorId(actor: AuthUser | null | undefined): number {
    const id = resolveViewerUserId(actor);
    if (id === null) {
      throw new AppError("STATUS_FORBIDDEN", {
        detail: "缺少有效的登录主体身份",
      });
    }
    return id;
  }

  private sanitizeReason(reason: string | null | undefined): string | null {
    if (typeof reason !== "string") return null;
    const trimmed = reason.trim();
    if (!trimmed) return null;
    return sanitizeSecrets(trimmed, { maxLength: 300 }).slice(0, 300);
  }

  private getIneligibleToolReason(
    toolName: string,
    spec: AgentToolSpec | undefined,
  ): string | null {
    if (SESSION_SCOPE_EXCLUDED_TOOLS.has(toolName)) {
      return `工具 ${toolName} 在显式排除清单中，禁止签发或消费持久化审批票据`;
    }
    if (spec?.approvalRequired === true) {
      return `工具 ${toolName} 声明了逐工具人工审批闸（approvalRequired），禁止签发或消费持久化审批票据`;
    }
    if (spec?.effectBound === "persisted") {
      return `工具 ${toolName} 具有持久化副作用（effectBound=persisted），禁止签发或消费持久化审批票据`;
    }
    return null;
  }

  private async loadSessionCreatedBy(
    sessionId: string,
  ): Promise<string | null> {
    if (this.sessions) {
      const session = await this.sessions.findById(sessionId);
      return session?.createdBy ?? null;
    }
    if (!this.dataSource) return null;
    const rows = (await this.dataSource.query(
      `SELECT "createdBy" FROM "agent_sessions" WHERE "id" = $1 LIMIT 1`,
      [sessionId],
    )) as Array<{ createdBy?: string | null }>;
    return rows.length > 0 ? (rows[0].createdBy ?? null) : null;
  }

  private async hasPendingCosignApproval(
    sessionId: string,
    toolName: string,
  ): Promise<boolean> {
    if (!this.dataSource) return false;
    try {
      const rows = (await this.dataSource.query(
        `SELECT 1
         FROM "agent_approvals"
         WHERE "sessionId" = $1
           AND "toolName" = $2
           AND "status" = 'pending'
           AND "requiredApprovers" >= 2
         LIMIT 1`,
        [sessionId, toolName],
      )) as unknown[];
      return Array.isArray(rows) && rows.length > 0;
    } catch (err: unknown) {
      this.logger.warn(
        `Pending cosign approval check failed (sessionId=${sessionId}, tool=${toolName}), failing closed: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return true;
    }
  }

  private async assertGrantFourEyesAndCosign(
    scopeType: DurableApprovalScopeType,
    scopeId: string,
    toolName: string,
    actor: AuthUser,
    actorId: number,
  ): Promise<void> {
    const blockSelfApproval =
      this.config?.get<boolean>("agent.policy.blockSelfApproval") === true;

    if (scopeType === "session") {
      const sessionCreatedBy = await this.loadSessionCreatedBy(scopeId);
      if (
        isApprovalSelfDecision({
          createdBy: sessionCreatedBy,
          username: actor.username,
          userId: actorId,
          toolName,
          config: this.config,
        })
      ) {
        throw new AppError("STATUS_FORBIDDEN", {
          detail: "四眼原则生效期间，禁止会话发起人自行签发会话持久化审批票据",
        });
      }
      if (
        blockSelfApproval &&
        actor.role !== UserRole.ADMIN &&
        !sessionCreatedBy
      ) {
        throw new AppError("STATUS_FORBIDDEN", {
          detail:
            "已启用四眼原则（blockSelfApproval），无法确认会话发起人身份时禁止非管理员签发会话持久化审批票据",
        });
      }
      if (await this.hasPendingCosignApproval(scopeId, toolName)) {
        throw new AppError("STATUS_FORBIDDEN", {
          detail:
            "该会话存在需多人会签（requiredApprovers >= 2）的待审批单，禁止签发单人持久化审批票据绕过会签",
        });
      }
      return;
    }

    if (blockSelfApproval && actor.role !== UserRole.ADMIN) {
      throw new AppError("STATUS_FORBIDDEN", {
        detail:
          "已启用四眼原则（blockSelfApproval），非管理员禁止自行签发跨会话持久化审批票据",
      });
    }
  }

  private async assertCanManageScope(
    scopeType: DurableApprovalScopeType,
    scopeId: string,
    actor: AuthUser,
  ): Promise<void> {
    if (actor.role === UserRole.ADMIN) return;
    const allowed = await this.canManageScope(scopeType, scopeId, actor);
    if (!allowed) {
      throw new AppError("STATUS_FORBIDDEN", {
        detail: `无权对作用域 ${scopeType}:${scopeId} 签发或管理持久化审批票据`,
      });
    }
  }

  /**
   * 判定非 ADMIN 主体是否拥有目标作用域的管理/签发权（缺依赖一律 fail-closed）：
   *  - `session`  ：必须是会话发起人（`canOperateAgentSession`，不含只读交接接收人）；
   *  - `employee` ：必须是员工创建人，或员工所属项目的 `admin`/`editor`；
   *  - `project`  ：必须是目标项目的 `admin`/`editor`。
   */
  private async canManageScope(
    scopeType: DurableApprovalScopeType,
    scopeId: string,
    actor: AuthUser,
  ): Promise<boolean> {
    if (actor.role === UserRole.ADMIN) return true;
    const actorId = resolveViewerUserId(actor);
    if (actorId === null) return false;

    if (scopeType === "session") {
      if (this.sessions) {
        const session = await this.sessions.findById(scopeId);
        return session ? canOperateAgentSession(actor, session) : false;
      }
      if (!this.dataSource) return false;
      const rows = (await this.dataSource.query(
        `SELECT "createdBy" FROM "agent_sessions" WHERE "id" = $1 LIMIT 1`,
        [scopeId],
      )) as Array<{
        createdBy?: string | null;
      }>;
      if (rows.length === 0) return false;
      return canOperateAgentSession(actor, {
        createdBy: rows[0].createdBy ?? null,
      });
    }

    if (!this.dataSource) return false;

    if (scopeType === "project") {
      return this.isProjectWriter(scopeId, actorId);
    }

    if (scopeType === "employee") {
      const rows = (await this.dataSource.query(
        `SELECT "created_by" AS "createdBy", "project_id" AS "projectId"
         FROM "employee"
         WHERE "id" = $1
         LIMIT 1`,
        [scopeId],
      )) as Array<{ createdBy?: string | null; projectId?: string | null }>;
      if (rows.length === 0) return false;

      const createdBy = rows[0].createdBy?.trim();
      if (createdBy && viewerOwnerTokens(actor).includes(createdBy)) {
        return true;
      }
      if (isUuidShape(rows[0].projectId)) {
        return this.isProjectWriter(rows[0].projectId, actorId);
      }
      return false;
    }

    return false;
  }

  private async isProjectWriter(
    projectId: string,
    userId: number,
  ): Promise<boolean> {
    if (!this.dataSource) return false;
    const rows = (await this.dataSource.query(
      `SELECT "role"
       FROM "project_members"
       WHERE "projectId" = $1 AND "userId" = $2
       LIMIT 1`,
      [projectId, userId],
    )) as Array<{ role?: string | null }>;
    if (rows.length === 0) return false;
    const role = rows[0].role;
    return role === "admin" || role === "editor";
  }

  private async writeAudit(
    action: string,
    resourceId: string,
    detail: Record<string, unknown>,
    actor?: { id?: number; username?: string },
  ): Promise<void> {
    const audit = this.audit;
    if (!audit) return;
    // 消费/撤销是「副作用已发生」之后的后置收据：失败只 warn 并显式标注
    // uncertain（不伪装成功、不自动重试）；返回值供后续 API 面标注使用。
    await recordPostAuditReceipt(
      (payload) => audit.log(payload),
      this.logger,
      {
        userId: actor?.id,
        username: actor?.username,
        action,
        resource: DURABLE_APPROVAL_AUDIT_RESOURCE,
        resourceId,
        detail,
        result: "success" as const,
      },
      "Durable approval audit log failed",
    );
  }
}
