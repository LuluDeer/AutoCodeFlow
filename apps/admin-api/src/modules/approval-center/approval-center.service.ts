// ALLOW: Wave 59 审批行内改参/拒批引导与 4 类来源统一决策集中本服务（非注释行 1128 > 900、decideOne 函数体 395 > 300），拆分另立重构任务，先登记行内豁免。
import { Injectable, Logger, Optional } from "@nestjs/common";
import { ModuleRef } from "@nestjs/core";
import { ConfigService } from "@nestjs/config";
import { InjectRepository } from "@nestjs/typeorm";
import { getQueueToken } from "@nestjs/bullmq";
import type { Queue } from "bullmq";
import { DataSource, Repository } from "typeorm";

import { AppError } from "../../common/errors/app-error";
import { ErrorCode } from "../../common/errors/error-codes";
import { AuthUser } from "../../common/interfaces/auth-user.interface";
import { AuditService } from "../audit/audit.service";
import { DOMAIN_EVENTS } from "../../common/events/domain-events";
import type { ApprovalDecidedEventPayload } from "../../common/events/domain-events";
import { DomainEventBus } from "../../common/services/domain-event-bus.service";
import { AgentSessionService } from "../agent/runtime/agent-session.service";
import {
  AgentApprovalsService,
  computeApprovalArgsDigest,
} from "../agent/runtime/agent-approvals.service";
import { AgentBoundaryService } from "../agent/boundary/agent-boundary.service";
import { ToolPolicyGateCollaborator } from "../agent/boundary/tool-policy-gate.collaborator";
import {
  AgentApprovalWakeupService,
  appendToolCallStatusChangedEvent,
  isApprovalSelfDecision,
} from "../agent/runtime/agent-approval-wakeup.service";
import { maybeResumeAfterDeny } from "../agent/runtime/agent-deny-resume.collaborator";
import {
  AGENT_QUEUE_NAME,
  type AgentJobData,
} from "../agent/runtime/agent.processor";
import { manualResumeJobOptions } from "../agent/runtime/agent-job-options";
import type { AgentSession } from "../agent/entities/agent-session.entity";
import { UserRole } from "../users/entities/user.entity";
import { EmployeeGrantRequestService } from "../employee/employee-grant-request.service";
import { AppDeploymentService } from "../application/app-deployment.service";
import type { EffectiveDelegationRecord } from "../approval-delegation/approval-delegation.service";
import {
  assertCanDecide,
  type ApprovalDecisionBasis,
} from "./approval-decide-authz.util";
import { listApprovalItemsPage } from "./approval-center-list.util";
import {
  APPROVAL_DENY_REASON_GUIDANCE,
  normalizeApprovalDecisionReason,
  prepareModifiedArgsApproval,
  validateApprovalModifiedArgs,
  type ApprovalDenyReasonCategory,
  type ApprovalDenyReasonGuidance,
  type ModifiedArgsAuditDetail,
} from "./approval-modified-args.util";
import {
  assertCosignReadableWithAuthz,
  buildDecisionAuditDetail,
  executeGrantRequestDecision,
  resolveEffectiveDelegationsFor,
  resolveSessionCreatedBy,
  resolveSessionOwner,
  runWithConcurrency,
  writeApprovalAudit,
} from "./approval-center-decision.util";
import { cosignError } from "./approval-cosign.errors";
import {
  insertCosignDecision,
  readCosignDecisions,
  returningRows,
  toCosignDecisionDto,
  transitionCosignStatus,
  type CosignDecisionRow,
} from "./approval-cosign.collaborator";
import {
  APPROVAL_DECISIONS,
  BATCH_DECISION_MAX_ITEMS,
  type ApprovalCenterSource,
  type ApprovalDecision,
} from "./approval-center.constants";
import { ApprovalPolicySnapshotService } from "./approval-policy-snapshot.service";
import {
  ApprovalCosignDetailDto,
  RequireCosignDto,
  RequireCosignResultDto,
} from "./dto/approval-cosign.dto";
import { ApprovalSlaRule } from "./entities/approval-sla-rule.entity";
import {
  ApprovalItemListDto,
  BatchDecisionDto,
  BatchDecisionItemResultDto,
  BatchDecisionResultDto,
  SlaRuleDto,
  SlaRuleListDto,
  UpdateSlaRuleDto,
  CreateSlaRuleDto,
} from "./dto/approval-center.dto";

/**
 * 跨源统一待办读面 + 批量处置编排（R40-W2）。
 *
 * ## 跨模块复用纪律（与任务书 §3 对齐）
 *
 * 本模块**不 imports** `AgentModule` / `EmployeeModule`（避免循环依赖）；跨模块的
 * 底层审批 service / 会话 service / 通知服务一律经 `ModuleRef.get(..., { strict:false })`
 * 在调用时惰性解析，缺席则降级：
 *   · 读面：走参数化 SQL（`dataSource.query`）直接聚合各来源 pending 行；
 *   · 批量处置：只对解析到真实底层 service 的来源放行；其余来源在结果里如实返回
 *     `APPROVAL_CENTER_UNSUPPORTED_SOURCE`，**绝不**手写 UPDATE 绕过行锁 / 一次性
 *     token / 审计 / 唤醒队列。
 *
 * ## 鉴权口径
 *
 * 两个底层审批管理面均为 ADMIN-only（员工授权申请控制器全部 `@Roles(ADMIN)`；
 * Agent 会话处置端点类级 ADMIN、方法级放宽 ADMIN+USER 仅限本人会话）。统一中心聚合
 * 了他人待办的敏感摘要，按最严口径整个控制器收口为 ADMIN（见 controller）。
 */
@Injectable()
export class ApprovalCenterService {
  private readonly logger = new Logger(ApprovalCenterService.name);

  constructor(
    @InjectRepository(ApprovalSlaRule)
    private readonly ruleRepo: Repository<ApprovalSlaRule>,
    private readonly dataSource: DataSource,
    @Optional()
    private readonly audit?: AuditService | null,
    @Optional()
    private readonly config?: ConfigService | null,
    private readonly moduleRef?: ModuleRef,
    @Optional()
    private readonly eventBus?: DomainEventBus | null,
    @Optional()
    private readonly policySnapshots?: ApprovalPolicySnapshotService | null,
    @Optional()
    private readonly appDeploymentService?: AppDeploymentService | null,
  ) {}

  // ── 跨模块服务惰性解析 ────────────────────────────────────────────────────

  private resolveAgentApprovals(): AgentApprovalsService | null {
    return (
      this.moduleRef?.get(AgentApprovalsService, { strict: false }) ?? null
    );
  }

  private resolveAgentSessions(): AgentSessionService | null {
    return this.moduleRef?.get(AgentSessionService, { strict: false }) ?? null;
  }

  /** W59-A2：行内改参复验用的安全边界（与执行体同一份 AgentBoundaryService）。 */
  private resolveAgentBoundary(): AgentBoundaryService | null {
    return this.moduleRef?.get(AgentBoundaryService, { strict: false }) ?? null;
  }

  /** W59-A2：工具权限规则 / 员工 approvalPolicy 三态闸门（未装配则跳过，执行体仍会重跑）。 */
  private resolveToolPolicyGate(): ToolPolicyGateCollaborator | null {
    return (
      this.moduleRef?.get(ToolPolicyGateCollaborator, { strict: false }) ?? null
    );
  }

  private resolveGrantRequest(): EmployeeGrantRequestService | null {
    return (
      this.moduleRef?.get(EmployeeGrantRequestService, { strict: false }) ??
      null
    );
  }

  /** 惰性解析部署审批服务（构造器注入优先，兼容单测的 ModuleRef 替身）。 */
  private resolveAppDeployment(): AppDeploymentService | null {
    return (
      this.appDeploymentService ??
      this.moduleRef?.get(AppDeploymentService, { strict: false }) ??
      null
    );
  }

  /**
   * 部署审批的设备归属校验（与 `ExecutorOwnershipGuard` 同口径，fail-closed）：
   * ADMIN 短路；其余主体必须有 `actor.id`、部署行有 `executorId`，且在
   * `executor_user_bindings` 中存在绑定；否则一律拒绝（不泄露资源存在性）。
   */
  private async assertDeploymentOwner(
    user: AuthUser,
    id: string,
  ): Promise<void> {
    if (user.role === UserRole.ADMIN) return;
    if (typeof user.id !== "number" || !Number.isFinite(user.id)) {
      throw new AppError("BULK_OPS_ITEM_FORBIDDEN" as ErrorCode);
    }
    const rows = (await this.dataSource.query(
      `SELECT "executorId" FROM app_deployments
        WHERE id = $1 AND "approvalStatus" = 'pending_approval'`,
      [id],
    )) as Array<{ executorId?: string | null }>;
    const executorId = rows?.[0]?.executorId;
    if (!executorId) {
      throw new AppError("EXECUTOR_NOT_FOUND" as ErrorCode);
    }
    const bound = await this.dataSource.query(
      `SELECT 1 FROM executor_user_bindings
        WHERE "executorId" = $1 AND "userId" = $2::int LIMIT 1`,
      [executorId, user.id],
    );
    if (!Array.isArray(bound) || bound.length === 0) {
      throw new AppError("BULK_OPS_ITEM_FORBIDDEN" as ErrorCode);
    }
  }

  /** 惰性解析审批外出委托服务（W41 A-2；缺席按无委托 fail-closed）。 */
  private resolveEffectiveDelegations(
    userId: number | string,
    at: Date = new Date(),
  ): Promise<EffectiveDelegationRecord[]> {
    return resolveEffectiveDelegationsFor({
      moduleRef: this.moduleRef,
      userId,
      at,
      logger: this.logger,
    });
  }

  /** 惰性解析 agent-jobs 队列（W3-4：审批批量决策后显式恢复入队）。 */
  private resolveAgentQueue(): Queue<AgentJobData> | null {
    return (
      this.moduleRef?.get<Queue<AgentJobData>>(
        getQueueToken(AGENT_QUEUE_NAME),
        { strict: false },
      ) ?? null
    );
  }

  /** 惰性解析审批唤醒补偿服务（显式恢复入队失败时的兜底 probe）。 */
  private resolveWakeupProbe(): AgentApprovalWakeupService | null {
    return (
      this.moduleRef?.get(AgentApprovalWakeupService, { strict: false }) ?? null
    );
  }

  /**
   * 审批决策落地后的会话恢复入队（W3-4）：复刻 agent controller 单人口径——
   *  · granted：重读会话，waiting_input 且无其它 pending 单 → 入队 `resume:approval`；
   *  · denied：先按 approvalKey settle 台账行（命中才补状态事件），再按同一保守
   *    判据决定是否入队 `resume:approval_denied`。
   *
   * 恢复是旁路：任何异常都不改变已落库的决定，只记录 warn / resumeWarning；
   * 最后由 wakeup probe 兜底。返回是否入队及未恢复原因。
   */
  private async resumeAfterAgentDecision(input: {
    approvalKey: string;
    sessionId: string;
    decision: "granted" | "denied";
    decidedBy: string;
  }): Promise<{ resumed: boolean; reason?: string }> {
    const { approvalKey, sessionId, decision, decidedBy } = input;
    const sessions = this.resolveAgentSessions();
    const approvals = this.resolveAgentApprovals();
    if (!sessions || !approvals) {
      return { resumed: false, reason: "会话 / 审批服务未装配" };
    }

    const enqueue = async (session: AgentSession, reason: string) => {
      const queue = this.resolveAgentQueue();
      if (!queue) throw new Error("agent-jobs 队列未装配");
      await queue.add(
        "run",
        {
          sessionId: session.id,
          reason,
          expectTotalSteps: session.totalSteps,
        } satisfies AgentJobData,
        manualResumeJobOptions(
          session.id,
          session.totalSteps,
          session.status === "failed",
        ),
      );
    };

    if (decision === "denied") {
      const settled = await sessions.settleToolCallByApprovalId(
        approvalKey,
        "denied",
        `已被 ${decidedBy} 人工拒绝（审批单 ${approvalKey}）——不得重试同一调用`,
      );
      if (settled > 0) {
        await appendToolCallStatusChangedEvent(
          sessions,
          this.logger,
          sessionId,
          approvalKey,
        );
      }
      const snapshot = await sessions.findById(sessionId);
      return maybeResumeAfterDeny(
        sessions,
        approvals,
        enqueue,
        sessionId,
        snapshot as AgentSession,
      );
    }

    let session: AgentSession | null = null;
    try {
      session = await sessions.findById(sessionId);
    } catch {
      session = null;
    }
    if (
      session &&
      session.status === "waiting_input" &&
      !(await approvals.hasPendingForSession(sessionId))
    ) {
      await enqueue(session, "resume:approval");
      return { resumed: true };
    }
    return {
      resumed: false,
      reason: "会话未挂起 waiting_input 或仍有 pending 审批单",
    };
  }

  // ── 统一待读列表 ──────────────────────────────────────────────────────────

  /**
   * 跨源 pending 待办聚合：数据库层 UNION ALL + 排序 + LIMIT/OFFSET 分页，
   * 不在内存里 slice 全表。
   *
   * W41 A-2：当传入非 ADMIN `user` 时，在 SQL 层按本人会话 + 生效委托范围收口，
   * 并标注 `decisionBasis` / `onBehalfOfUserId` / `onBehalfOfUsername`。
   */
  async listItems(
    query: {
      source?: string;
      keyword?: string;
      minAgeMinutes?: number;
      page?: number;
      pageSize?: number;
    },
    user?: AuthUser,
  ): Promise<ApprovalItemListDto> {
    const now = new Date();
    const delegations =
      user && user.role !== UserRole.ADMIN
        ? await this.resolveEffectiveDelegations(user.id, now)
        : [];
    return listApprovalItemsPage({
      dataSource: this.dataSource,
      query,
      user,
      delegations,
      now,
    });
  }

  // ── 批量处置 ─────────────────────────────────────────────────────────────

  /**
   * 批量批准 / 拒绝：逐条服务层鉴权 + 底层审批 service，独立 try/catch，单条失败
   * 不阻断后续；并发上限 5。每条成功均落逐条授权依据审计（E-2），整体写汇总审计。
   */
  async batchDecide(
    user: AuthUser,
    dto: BatchDecisionDto,
    options?: { channel?: string },
  ): Promise<BatchDecisionResultDto> {
    const decision: ApprovalDecision = dto.decision;
    if (![...APPROVAL_DECISIONS].includes(decision)) {
      throw new AppError(ErrorCode.APPROVAL_CENTER_INVALID_DECISION);
    }

    // 按 `source:id` 去重，保持请求顺序。
    const seen = new Set<string>();
    const items: BatchDecisionDto["items"] = [];
    for (const item of dto.items ?? []) {
      const key = `${item.source}:${item.id}`;
      if (!seen.has(key)) {
        seen.add(key);
        items.push(item);
      }
    }

    if (items.length === 0) {
      throw new AppError(ErrorCode.APPROVAL_CENTER_BATCH_EMPTY);
    }
    if (items.length > BATCH_DECISION_MAX_ITEMS) {
      throw new AppError(ErrorCode.APPROVAL_CENTER_BATCH_TOO_MANY, {
        max: BATCH_DECISION_MAX_ITEMS,
        count: items.length,
      });
    }

    // W59-A2：行内改参（modifiedArgs）只支持「单条 agent_approval 的批准」。
    // 结构校验在此做（HTTP 入口层仍是 200 信封，但批量级非法用法直接 4xx）。
    let modifiedArgs: Record<string, unknown> | undefined;
    if (dto.modifiedArgs !== undefined) {
      if (decision !== "approve") {
        throw new AppError(
          ErrorCode.APPROVAL_CENTER_MODIFIED_ARGS_NOT_ALLOWED,
          {
            detail: "modifiedArgs 仅支持在批准（approve）时使用",
          },
        );
      }
      if (items.length !== 1 || items[0].source !== "agent_approval") {
        throw new AppError(
          ErrorCode.APPROVAL_CENTER_MODIFIED_ARGS_NOT_ALLOWED,
          {
            detail: "modifiedArgs 仅支持单条 agent_approval 审批单",
          },
        );
      }
      const checked = validateApprovalModifiedArgs(dto.modifiedArgs);
      if (!checked.ok) {
        throw new AppError(ErrorCode.APPROVAL_CENTER_MODIFIED_ARGS_INVALID, {
          detail: checked.message,
        });
      }
      modifiedArgs = checked.value;
    }
    if (dto.reasonCategory !== undefined && decision !== "deny") {
      throw new AppError(ErrorCode.APPROVAL_CENTER_DENY_CATEGORY_NOT_ALLOWED);
    }
    // 拒批 reason 规范化（脱敏 + 长度上限）；批准保持原样透传（未改参时逐字一致）。
    const denyReason =
      decision === "deny" ? normalizeApprovalDecisionReason(dto.reason) : null;
    const effectiveReason = denyReason
      ? (denyReason.text ?? undefined)
      : dto.reason;

    const now = new Date();
    const channel = options?.channel ?? "web";
    const delegations =
      user.role === UserRole.ADMIN
        ? []
        : await this.resolveEffectiveDelegations(user.id, now);

    const results = await runWithConcurrency(items, 5, (item) =>
      this.decideOne(user, item.source, item.id, decision, effectiveReason, {
        delegations,
        channel,
        now,
        modifiedArgs,
        reasonCategory: dto.reasonCategory,
        reasonTruncated: denyReason?.truncated === true,
      }),
    );

    const succeeded = results.filter((r) => r.ok).length;
    const failed = results.length - succeeded;

    await writeApprovalAudit(this.audit, this.logger, {
      user,
      action: "approval_center.batch_decision",
      resourceId: null,
      detail: {
        decision,
        channel,
        total: items.length,
        succeeded,
        failed,
        ...(dto.reasonCategory ? { reasonCategory: dto.reasonCategory } : {}),
        ...(modifiedArgs
          ? { modifiedArgsDigest: computeApprovalArgsDigest(modifiedArgs) }
          : {}),
        results: results.map((r) => ({
          source: r.source,
          id: r.id,
          ok: r.ok,
          basis: r.basis ?? null,
          onBehalfOf: r.onBehalfOf ?? null,
          errorCode: r.errorCode ?? null,
        })),
      },
    });

    return { total: items.length, succeeded, failed, results };
  }

  /** 单条处置：底层 service 缺席 → 如实降级为 UNSUPPORTED_SOURCE；其余错误逐条捕获。 */
  /** E-2：单条审批决策成功后的逐条授权依据审计（复用已登记的 approval_center.batch_decision）。 */
  private async recordDecisionAudit(
    user: AuthUser,
    input: {
      source: ApprovalCenterSource;
      id: string;
      decision: ApprovalDecision;
      basis: ApprovalDecisionBasis;
      onBehalfOf?: number | string | null;
      channel: string;
      pendingSecond?: boolean;
      reason?: string | null;
      reasonTruncated?: boolean;
      reasonCategory?: ApprovalDenyReasonCategory;
      modifiedArgs?: ModifiedArgsAuditDetail;
    },
  ): Promise<void> {
    await writeApprovalAudit(this.audit, this.logger, {
      user,
      action: "approval_center.batch_decision",
      resourceId: input.id,
      detail: buildDecisionAuditDetail(input),
    });
  }

  private async decideOne(
    user: AuthUser,
    source: ApprovalCenterSource,
    id: string,
    decision: ApprovalDecision,
    reason: string | undefined,
    ctx: {
      delegations: EffectiveDelegationRecord[];
      channel: string;
      now: Date;
      modifiedArgs?: Record<string, unknown>;
      reasonCategory?: ApprovalDenyReasonCategory;
      reasonTruncated?: boolean;
    },
  ): Promise<
    BatchDecisionItemResultDto & {
      resumeWarning?: string;
      pendingSecond?: boolean;
      approvalProgress?: { approved: number; required: number };
      modifiedArgsApplied?: boolean;
      modifiedArgsDigest?: string;
      reasonCategory?: ApprovalDenyReasonCategory;
      denyGuidance?: ApprovalDenyReasonGuidance;
    }
  > {
    const base = { source, id };
    const denyGuidance =
      decision === "deny" && ctx.reasonCategory
        ? APPROVAL_DENY_REASON_GUIDANCE[ctx.reasonCategory]
        : undefined;
    const denyResult = denyGuidance
      ? {
          reasonCategory: denyGuidance.category,
          denyGuidance,
        }
      : {};
    try {
      if (source === "agent_approval") {
        const approvals = this.resolveAgentApprovals();
        if (!approvals) {
          assertCanDecide({
            actor: user,
            source,
            delegations: ctx.delegations,
            now: ctx.now,
          });
          return this.unsupported(source, id);
        }
        const approval = await approvals.findByKey(id);
        if (!approval) {
          assertCanDecide({
            actor: user,
            source,
            delegations: ctx.delegations,
            now: ctx.now,
          });
          throw new AppError(ErrorCode.AGENT_APPROVAL_NOT_FOUND, {
            approvalKey: id,
          });
        }
        const sessions = this.resolveAgentSessions();
        const session = sessions
          ? await sessions.findById(approval.sessionId)
          : null;
        const sessionCreatedBy =
          session?.createdBy ??
          (await resolveSessionCreatedBy(this.dataSource, approval.sessionId));
        // W41 A-1：服务层强制鉴权（覆盖 HTTP 与 IM 回调等全部入口）。
        const authz = assertCanDecide({
          actor: user,
          source,
          sessionCreatedBy,
          delegations: ctx.delegations,
          now: ctx.now,
        });
        const onBehalfOf =
          authz.onBehalfOf !== undefined ? String(authz.onBehalfOf) : null;
        // 四眼原则：批准前复刻 controller 口径（deny 不涉及自批放行）。
        if (
          decision === "approve" &&
          isApprovalSelfDecision({
            createdBy: sessionCreatedBy,
            username: user.username,
            userId: user.id,
            toolName: approval.toolName,
            config: this.config,
          })
        ) {
          throw new AppError(ErrorCode.AGENT_APPROVAL_SELF_DENIED, {
            approvalKey: id,
          });
        }
        // W16-4 会签分支：requiredApprovers >= 2 且尚未 complete 时改走逐人轨迹；
        // 默认 requiredApprovers = 1 的存量单不进入本分支，行为逐字节不变。
        const requiredApprovers = Number(approval.requiredApprovers ?? 1);
        const cosignStatus = String(approval.cosignStatus ?? "none");
        const inCosign =
          requiredApprovers >= 2 &&
          String(approval.status ?? "pending") === "pending" &&
          cosignStatus !== "complete";
        // 纵深防御：待批行上出现「本次请求未提交」的 modifiedArgs ⇒ 非授权改参，
        // 直接拒批（fail-closed），避免批准后在重放时被当作生效参数执行。
        if (
          decision === "approve" &&
          ctx.modifiedArgs === undefined &&
          approval.modifiedArgs != null
        ) {
          throw new AppError(ErrorCode.APPROVAL_CENTER_MODIFIED_ARGS_REJECTED, {
            reason: "unexpected_modified_args",
            detail:
              "审批单存在未授权的改参（modifiedArgs 非空），按 fail-closed 拒绝批准",
          });
        }
        // W59-A2：行内改参（modifiedArgs）——只在 approve 且显式传入时进入。
        // 先过「谁有资格改」的规则闸（会签/第二人规则、委托代办一律不允许改参），
        // 再按生效参数重跑边界闸、工具策略闸与策略指纹（与执行体同一份口径）。
        let appliedModifiedArgs: Record<string, unknown> | undefined;
        let modifiedAudit: ModifiedArgsAuditDetail | undefined;
        if (decision === "approve" && ctx.modifiedArgs !== undefined) {
          const prepared = await prepareModifiedArgsApproval({
            approval: {
              approvalKey: approval.approvalKey ?? id,
              toolName: approval.toolName,
              status: approval.status,
              requiredApprovers,
              policyFingerprint: approval.policyFingerprint ?? null,
              preview: approval.preview,
              argsDigest: approval.argsDigest,
            },
            session,
            basis: authz.basis,
            modifiedArgs: ctx.modifiedArgs,
            boundary: this.resolveAgentBoundary(),
            policyGate: this.resolveToolPolicyGate(),
            approver: user.username,
          });
          if (prepared.kind === "reject") {
            throw new AppError(prepared.errorCode, prepared.params);
          }
          appliedModifiedArgs = prepared.modifiedArgs;
          modifiedAudit = prepared.audit;
        }
        if (inCosign && decision === "approve") {
          const cosign = await this.applyCosignDecision(
            user,
            approval,
            "approve",
            reason,
          );
          if (!cosign.reached) {
            await this.recordDecisionAudit(user, {
              source,
              id,
              decision,
              basis: authz.basis,
              onBehalfOf,
              channel: ctx.channel,
              pendingSecond: true,
            });
            return {
              ...base,
              ok: true,
              basis: authz.basis,
              ...(onBehalfOf ? { onBehalfOf } : {}),
              pendingSecond: true,
              approvalProgress: {
                approved: cosign.approvedCount,
                required: cosign.requiredApprovers,
              },
            };
          }
        } else if (inCosign && decision === "deny") {
          await this.applyCosignDecision(user, approval, "reject", reason);
          await writeApprovalAudit(this.audit, this.logger, {
            user,
            action: "approval_center.cosign_rejected",
            resourceId: id,
            detail: {
              approvalKey: id,
              rejectedBy: user.username,
              requiredApprovers,
              cosignStatus,
              basis: authz.basis,
              onBehalfOf,
              channel: ctx.channel,
              ...(ctx.reasonCategory
                ? { reasonCategory: ctx.reasonCategory }
                : {}),
            },
          });
        }
        // 只放行本次（once）：不派生会话级免审授权，与最安全口径一致。
        const row = await approvals.decide(
          id,
          decision === "approve" ? "granted" : "denied",
          user.username,
          undefined,
          {
            deriveSessionGrant: false,
            ...(appliedModifiedArgs !== undefined
              ? { modifiedArgs: appliedModifiedArgs }
              : {}),
          },
        );
        if (!row) {
          throw new AppError(ErrorCode.AGENT_APPROVAL_NOT_FOUND, {
            approvalKey: id,
          });
        }
        await this.recordDecisionAudit(user, {
          source,
          id,
          decision,
          basis: authz.basis,
          onBehalfOf,
          channel: ctx.channel,
          ...(decision === "deny"
            ? {
                reason: reason ?? null,
                reasonTruncated: ctx.reasonTruncated === true,
                ...(ctx.reasonCategory
                  ? { reasonCategory: ctx.reasonCategory }
                  : {}),
              }
            : {}),
          ...(modifiedAudit ? { modifiedArgs: modifiedAudit } : {}),
        });
        // R44-W8：审批裁决既成事实 → 领域事件（个人自动化 approval_pending 等订阅方消费）。
        // 只带标识与状态，不带审批理由与参数预览；fail-open。
        try {
          this.eventBus?.emit<ApprovalDecidedEventPayload>(
            DOMAIN_EVENTS.APPROVAL_DECIDED,
            {
              approvalKey: id,
              status: decision === "approve" ? "granted" : "denied",
              decidedBy: user.username,
              occurredAt: new Date().toISOString(),
              ...(approval.sessionId
                ? {
                    owner: await resolveSessionOwner(
                      this.dataSource,
                      approval.sessionId,
                    ),
                  }
                : {}),
            },
          );
        } catch {
          /* fail-open：事件总线异常不影响已落库的审批决定 */
        }

        // W11-2：审批决定落库后记录生效策略指纹（纯旁路、fail-open）；
        // 不改变既有领域事件与审计。
        try {
          await this.policySnapshots?.record(
            id,
            {
              policyFingerprint: approval.policyFingerprint,
              scope: approval.scope,
              toolName: approval.toolName,
              argsDigest: approval.argsDigest,
            },
            String(user.id),
            user,
          );
        } catch (err: unknown) {
          this.logger.warn(
            `policy snapshot failed (fail-open) approval=${id}: ` +
              (err instanceof Error ? err.message : String(err)),
          );
        }

        // W3-4：复刻单人审批的会话恢复入队（granted / denied 两条路径）。
        // 恢复是旁路：入队失败不推翻已落库的决定，只记 resumeWarning + warn，
        // 再由 wakeup probe 兜底回读一次。
        let resumeWarning: string | undefined;
        try {
          await this.resumeAfterAgentDecision({
            approvalKey: id,
            sessionId: approval.sessionId,
            decision: decision === "approve" ? "granted" : "denied",
            decidedBy: user.username,
          });
        } catch (err: unknown) {
          resumeWarning = err instanceof Error ? err.message : String(err);
          this.logger.warn(
            `resume enqueue failed approval=${id}: ${resumeWarning}`,
          );
          try {
            await this.resolveWakeupProbe()?.probe(approval.sessionId);
          } catch (probeErr: unknown) {
            this.logger.warn(
              `wakeup probe fallback failed approval=${id}: ` +
                (probeErr instanceof Error
                  ? probeErr.message
                  : String(probeErr)),
            );
          }
        }
        return {
          ...base,
          ok: true,
          basis: authz.basis,
          ...(onBehalfOf ? { onBehalfOf } : {}),
          ...denyResult,
          ...(appliedModifiedArgs !== undefined
            ? {
                modifiedArgsApplied: true,
                modifiedArgsDigest:
                  computeApprovalArgsDigest(appliedModifiedArgs),
              }
            : {}),
          ...(resumeWarning ? { resumeWarning } : {}),
        };
      }

      if (source === "employee_grant_request") {
        const outcome = await executeGrantRequestDecision({
          user,
          source,
          id,
          decision,
          reason,
          delegations: ctx.delegations,
          now: ctx.now,
          config: this.config,
          dataSource: this.dataSource,
          grantSvc: this.resolveGrantRequest(),
          writeAudit: (payload) =>
            writeApprovalAudit(this.audit, this.logger, payload),
        });
        if (outcome.kind === "unsupported") {
          return this.unsupported(source, id);
        }
        await this.recordDecisionAudit(user, {
          source,
          id,
          decision,
          basis: outcome.basis,
          onBehalfOf: outcome.onBehalfOf,
          channel: ctx.channel,
          ...(decision === "deny"
            ? {
                reason: reason ?? null,
                reasonTruncated: ctx.reasonTruncated === true,
                ...(ctx.reasonCategory
                  ? { reasonCategory: ctx.reasonCategory }
                  : {}),
              }
            : {}),
        });
        return {
          ...base,
          ok: true,
          basis: outcome.basis,
          ...(outcome.onBehalfOf ? { onBehalfOf: outcome.onBehalfOf } : {}),
          ...denyResult,
        };
      }

      if (source === "employee_decision") {
        assertCanDecide({
          actor: user,
          source,
          delegations: ctx.delegations,
          now: ctx.now,
        });
        return this.unsupported(source, id);
      }

      if (source === "app_deployment") {
        const deploySvc = this.resolveAppDeployment();
        if (!deploySvc) {
          return this.unsupported(source, id);
        }
        // 设备属主 / ADMIN 校验；第二人规则与 CAS 幂等由 AppDeploymentService 兜底。
        await this.assertDeploymentOwner(user, id);
        const approverKind = user.role === UserRole.ADMIN ? "admin" : "owner";
        const actor = { id: user.id ?? null, name: user.username ?? null };
        if (decision === "approve") {
          await deploySvc.approveDeployment(
            id,
            actor,
            reason,
            undefined,
            approverKind,
          );
        } else {
          await deploySvc.rejectDeployment(id, actor, reason, approverKind);
        }
        await this.recordDecisionAudit(user, {
          source,
          id,
          decision,
          basis: approverKind,
          channel: ctx.channel,
          ...(decision === "deny"
            ? {
                reason: reason ?? null,
                reasonTruncated: ctx.reasonTruncated === true,
                ...(ctx.reasonCategory
                  ? { reasonCategory: ctx.reasonCategory }
                  : {}),
              }
            : {}),
        });
        return { ...base, ok: true, basis: approverKind, ...denyResult };
      }

      throw new AppError(ErrorCode.APPROVAL_CENTER_INVALID_SOURCE, { source });
    } catch (err: unknown) {
      const errorCode =
        err instanceof Error && "errorCode" in err
          ? String((err as { errorCode?: unknown }).errorCode)
          : undefined;
      const message = err instanceof Error ? err.message : String(err);
      return { ...base, ok: false, errorCode, message };
    }
  }

  private unsupported(
    source: ApprovalCenterSource,
    id: string,
  ): BatchDecisionItemResultDto {
    return {
      source,
      id,
      ok: false,
      errorCode: ErrorCode.APPROVAL_CENTER_UNSUPPORTED_SOURCE,
      message: "该来源当前仅支持查看，批量处置请前往原页面处理",
    };
  }

  // ── W16-4 会签读面 / 门槛设置 / 逐人裁决 ───────────────────────────────────

  private async resolveCosignApproval(approvalKey: string): Promise<{
    approvalKey: string;
    status: string;
    sessionId: string;
    toolName: string;
    requiredApprovers?: number | null;
    cosignStatus?: string | null;
  } | null> {
    const approvals = this.resolveAgentApprovals();
    if (!approvals) return null;
    const approval = await approvals.findByKey(approvalKey);
    if (!approval) return null;
    return {
      approvalKey: approval.approvalKey ?? approvalKey,
      status: String(approval.status ?? "pending"),
      sessionId: approval.sessionId,
      toolName: approval.toolName,
      requiredApprovers: approval.requiredApprovers ?? 1,
      cosignStatus: approval.cosignStatus ?? "none",
    };
  }

  /** 读面可见性：ADMIN / 会话创建人 / 已投票审批人 / 生效受托人，其余 403。 */
  private async assertCosignReadable(
    user: AuthUser,
    approval: { sessionId: string },
    decisions: CosignDecisionRow[],
  ): Promise<void> {
    if (user.role === UserRole.ADMIN) return;
    if (decisions.some((row) => row.userId === user.id)) return;
    const sessions = this.resolveAgentSessions();
    const session = sessions
      ? await sessions.findById(approval.sessionId)
      : null;
    const createdBy =
      session?.createdBy ??
      (await resolveSessionCreatedBy(this.dataSource, approval.sessionId));
    const delegations = await this.resolveEffectiveDelegations(user.id);
    assertCosignReadableWithAuthz({
      user,
      sessionCreatedBy: createdBy,
      delegations,
    });
  }

  /** GET /approval-center/cosign/:approvalKey —— 决策轨迹与进度。 */
  async getCosignDetail(
    user: AuthUser,
    approvalKey: string,
  ): Promise<ApprovalCosignDetailDto> {
    const approval = await this.resolveCosignApproval(approvalKey);
    if (!approval) {
      throw cosignError("APPROVAL_COSIGN_NOT_FOUND", { approvalKey });
    }
    const decisions = await readCosignDecisions(this.dataSource, approvalKey);
    await this.assertCosignReadable(user, approval, decisions);
    const required = Number(approval.requiredApprovers ?? 1);
    const approved = decisions.filter((row) => row.decision === "approve");
    const cosignStatus = String(approval.cosignStatus ?? "none");
    return {
      approvalKey,
      status: approval.status,
      sessionId: approval.sessionId,
      toolName: approval.toolName,
      requiredApprovers: required,
      cosignStatus,
      approvedCount: approved.length,
      approvalProgress: { approved: approved.length, required },
      pendingSecond:
        required >= 2 &&
        approval.status === "pending" &&
        cosignStatus !== "complete",
      approvedBy: approved.map((row) => row.username),
      decisions: decisions.map(toCosignDecisionDto),
    };
  }

  /** POST /approval-center/cosign/:approvalKey/require —— ADMIN 设置 2..5 人会签。 */
  async requireCosign(
    user: AuthUser,
    approvalKey: string,
    dto: RequireCosignDto,
  ): Promise<RequireCosignResultDto> {
    if (user.role !== UserRole.ADMIN) {
      throw cosignError("APPROVAL_COSIGN_FORBIDDEN");
    }
    const approval = await this.resolveCosignApproval(approvalKey);
    if (!approval) {
      throw cosignError("APPROVAL_COSIGN_NOT_FOUND", { approvalKey });
    }
    const decisions = await readCosignDecisions(this.dataSource, approvalKey);
    const currentStatus = String(approval.cosignStatus ?? approval.status);
    if (
      approval.status !== "pending" ||
      decisions.length > 0 ||
      String(approval.cosignStatus ?? "none") !== "none"
    ) {
      throw cosignError("APPROVAL_COSIGN_INVALID_STATE", {
        status: currentStatus,
      });
    }
    const rows = await this.dataSource.query(
      `UPDATE "agent_approvals"
          SET "requiredApprovers" = $1
        WHERE "approvalKey" = $2
          AND "status" = 'pending'
          AND "cosignStatus" = 'none'
          AND NOT EXISTS (
            SELECT 1 FROM "agent_approval_decisions" WHERE "approvalKey" = $2
          )
        RETURNING "requiredApprovers", "cosignStatus"`,
      [dto.requiredApprovers, approvalKey],
    );
    const updated = returningRows<{
      requiredApprovers: number;
      cosignStatus: string;
    }>(rows)[0];
    if (!updated) {
      throw cosignError("APPROVAL_COSIGN_INVALID_STATE", {
        status: currentStatus,
      });
    }
    await writeApprovalAudit(this.audit, this.logger, {
      user,
      action: "approval_center.cosign_required",
      resourceId: approvalKey,
      detail: {
        approvalKey,
        requiredApprovers: Number(updated.requiredApprovers),
        cosignStatus: String(updated.cosignStatus),
      },
    });
    return {
      approvalKey,
      requiredApprovers: Number(updated.requiredApprovers),
      cosignStatus: String(updated.cosignStatus),
    };
  }

  /**
   * 会签逐人落票：唯一约束兜重投、CAS 条件写推进 cosignStatus。
   * 首票（未达门槛）只写轨迹与审计；达到门槛才交回 decideOne 走既有裁决链路。
   */
  private async applyCosignDecision(
    user: AuthUser,
    approval: {
      approvalKey: string;
      status: string;
      cosignStatus?: string | null;
      requiredApprovers?: number | null;
    },
    decision: "approve" | "reject",
    reason?: string,
  ): Promise<{
    reached: boolean;
    cosignStatus: string;
    approvedCount: number;
    requiredApprovers: number;
    decisions: CosignDecisionRow[];
  }> {
    const key = approval.approvalKey;
    const requiredApprovers = Number(approval.requiredApprovers ?? 1);
    const status = String(approval.status ?? "pending");
    const cosignStatus = String(approval.cosignStatus ?? "none");
    let rows = await readCosignDecisions(this.dataSource, key);
    const mine = rows.find((row) => row.userId === user.id);
    if (mine) {
      // reject 幂等重试：上一次「已落拒绝票但 deny 链路失败」时可补完 deny，
      // 不因自己那一票而永久卡死在 DUPLICATE。
      if (mine.decision === "reject" && decision === "reject") {
        return {
          reached: true,
          cosignStatus,
          approvedCount: rows.filter((row) => row.decision === "approve")
            .length,
          requiredApprovers,
          decisions: rows,
        };
      }
      if (mine.decision === "approve" && decision === "approve") {
        throw cosignError("APPROVAL_COSIGN_DUPLICATE", {
          approvalKey: key,
          username: user.username,
        });
      }
      throw cosignError("APPROVAL_COSIGN_INVALID_STATE", {
        status: cosignStatus,
      });
    }
    if (status !== "pending" || cosignStatus === "complete") {
      throw cosignError("APPROVAL_COSIGN_INVALID_STATE", {
        status: cosignStatus === "complete" ? "complete" : status,
      });
    }
    const approvedBefore = rows.filter(
      (row) => row.decision === "approve",
    ).length;
    const expectedStatus = approvedBefore > 0 ? "pending_second" : "none";
    if (cosignStatus !== expectedStatus) {
      throw cosignError("APPROVAL_COSIGN_INVALID_STATE", {
        status: cosignStatus,
      });
    }
    await insertCosignDecision(this.dataSource, {
      approvalKey: key,
      userId: user.id,
      username: user.username,
      decision,
      note: reason,
    });
    rows = await readCosignDecisions(this.dataSource, key);
    if (
      !rows.some((row) => row.userId === user.id && row.decision === decision)
    ) {
      throw decision === "approve"
        ? cosignError("APPROVAL_COSIGN_DUPLICATE", {
            approvalKey: key,
            username: user.username,
          })
        : cosignError("APPROVAL_COSIGN_INVALID_STATE", {
            status: cosignStatus,
          });
    }
    const approvedCount = rows.filter(
      (row) => row.decision === "approve",
    ).length;
    if (decision === "reject") {
      // reject 不改 cosignStatus（CHECK 只有 none/pending_second/complete）；
      // 终止语义由 approvals.decide(denied) 落的 status='denied' 表达。
      return {
        reached: true,
        cosignStatus,
        approvedCount,
        requiredApprovers,
        decisions: rows,
      };
    }
    const reached = approvedCount >= requiredApprovers;
    const nextStatus = reached ? "complete" : "pending_second";
    const transitioned = await transitionCosignStatus(
      this.dataSource,
      key,
      expectedStatus,
      nextStatus,
    );
    if (!transitioned) {
      throw cosignError("APPROVAL_COSIGN_INVALID_STATE", {
        status: cosignStatus,
      });
    }
    await writeApprovalAudit(this.audit, this.logger, {
      user,
      action: reached
        ? "approval_center.cosign_complete"
        : "approval_center.cosign_first",
      resourceId: key,
      detail: {
        approvalKey: key,
        approved: approvedCount,
        required: requiredApprovers,
        cosignStatus: nextStatus,
        ...(reason ? { note: reason.slice(0, 1000) } : {}),
      },
    });
    return {
      reached,
      cosignStatus: nextStatus,
      approvedCount,
      requiredApprovers,
      decisions: rows,
    };
  }

  // ── SLA 规则 CRUD ─────────────────────────────────────────────────────────

  async listRules(): Promise<SlaRuleListDto> {
    const rows = await this.ruleRepo.find({ order: { createdAt: "DESC" } });
    return { items: rows.map(toRuleDto) };
  }

  async createRule(user: AuthUser, dto: CreateSlaRuleDto): Promise<SlaRuleDto> {
    const rule = await this.ruleRepo.save({
      name: dto.name.trim(),
      source: dto.source,
      minAgeMinutes: dto.minAgeMinutes,
      remindAgainMinutes: dto.remindAgainMinutes,
      enabled: dto.enabled ?? true,
      createdByUserId: user.username,
    });
    return toRuleDto(rule);
  }

  async updateRule(id: string, dto: UpdateSlaRuleDto): Promise<SlaRuleDto> {
    const rule = await this.ruleRepo.findOne({ where: { id } });
    if (!rule) {
      throw new AppError(ErrorCode.APPROVAL_CENTER_RULE_NOT_FOUND, {
        ruleId: id,
      });
    }
    const updated = await this.ruleRepo.save({
      ...rule,
      ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
      ...(dto.source !== undefined ? { source: dto.source } : {}),
      ...(dto.minAgeMinutes !== undefined
        ? { minAgeMinutes: dto.minAgeMinutes }
        : {}),
      ...(dto.remindAgainMinutes !== undefined
        ? { remindAgainMinutes: dto.remindAgainMinutes }
        : {}),
      ...(dto.enabled !== undefined ? { enabled: dto.enabled } : {}),
    });
    return toRuleDto(updated);
  }

  async deleteRule(id: string): Promise<void> {
    const rule = await this.ruleRepo.findOne({ where: { id } });
    if (!rule) {
      throw new AppError(ErrorCode.APPROVAL_CENTER_RULE_NOT_FOUND, {
        ruleId: id,
      });
    }
    await this.ruleRepo.delete({ id });
  }

  // ── 审计（best-effort）────────────────────────────────────────────────────
}

/** 实体 → 视图 DTO。 */
function toRuleDto(rule: ApprovalSlaRule): SlaRuleDto {
  return {
    id: rule.id,
    name: rule.name,
    source: rule.source,
    minAgeMinutes: rule.minAgeMinutes,
    remindAgainMinutes: rule.remindAgainMinutes,
    enabled: rule.enabled,
    createdByUserId: rule.createdByUserId,
    createdAt: rule.createdAt,
    updatedAt: rule.updatedAt,
  };
}
