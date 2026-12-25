import { Injectable, Logger, Optional } from "@nestjs/common";
import { ModuleRef } from "@nestjs/core";
import { ConfigService } from "@nestjs/config";
import { InjectRepository } from "@nestjs/typeorm";
import { getQueueToken } from "@nestjs/bullmq";
import type { Queue } from "bullmq";
import { DataSource, Repository } from "typeorm";

import { AppError } from "../../common/errors/app-error";
import { ErrorCode } from "../../common/errors/error-codes";
import {
  guardDistinctApprover,
  resolveSodSelfApprovalPolicy,
} from "../../common/authz/sod.util";
import { AuthUser } from "../../common/interfaces/auth-user.interface";
import {
  clampPage,
  clampPageSize,
} from "../../common/utils/pagination-bounds.util";
import { AuditService } from "../audit/audit.service";
import { DOMAIN_EVENTS } from "../../common/events/domain-events";
import type { ApprovalDecidedEventPayload } from "../../common/events/domain-events";
import { DomainEventBus } from "../../common/services/domain-event-bus.service";
import { AgentSessionService } from "../agent/runtime/agent-session.service";
import { AgentApprovalsService } from "../agent/runtime/agent-approvals.service";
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
  APPROVAL_CENTER_SOURCES,
  APPROVAL_DECISIONS,
  BATCH_DECISION_MAX_ITEMS,
  SOURCE_ORIGIN_PATH,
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
  ApprovalItemDto,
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

  private resolveGrantRequest(): EmployeeGrantRequestService | null {
    return (
      this.moduleRef?.get(EmployeeGrantRequestService, { strict: false }) ??
      null
    );
  }

  /**
   * W17-1：读员工授权申请的申请人 userId（审批中心 SoD 前置校验用）。
   * 查询失败返回 null，交给底层 EmployeeGrantRequestService 的权威校验兜底。
   */
  private async findGrantRequestRequesterUserId(
    id: string,
  ): Promise<string | number | null> {
    try {
      const rows = await this.dataSource.query(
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
   * 跨源 pending 待办聚合：数据库层 UNION ALL + 排序 +  LIMIT/OFFSET 分页，
   * 不在内存里 slice 全表。
   */
  async listItems(query: {
    source?: string;
    keyword?: string;
    minAgeMinutes?: number;
    page?: number;
    pageSize?: number;
  }): Promise<ApprovalItemListDto> {
    const page = clampPage(query.page);
    const pageSize = clampPageSize(query.pageSize, 20);
    const sourceFilter =
      query.source &&
      query.source !== "all" &&
      APPROVAL_CENTER_SOURCES.includes(query.source as ApprovalCenterSource)
        ? query.source
        : null;
    const cutoff =
      typeof query.minAgeMinutes === "number" &&
      Number.isFinite(query.minAgeMinutes)
        ? new Date(Date.now() - query.minAgeMinutes * 60_000)
        : null;

    const like =
      query.keyword && query.keyword.trim() !== ""
        ? `%${escapeLike(query.keyword.trim())}%`
        : null;

    const union = `
      SELECT 'agent_approval' AS source,
             a."approvalKey" AS id,
             a."id" AS "entityId",
             a."toolName" AS title,
             left(coalesce(a."reason", ''), 200) AS summary,
             s."createdBy" AS "requesterId",
             CAST(NULL AS varchar) AS "employeeId",
             a."createdAt" AS "createdAt",
             a."expiresAt" AS "expiresAt"
      FROM agent_approvals a
      LEFT JOIN agent_sessions s ON s.id = a."sessionId"
      WHERE a.status = 'pending'
      UNION ALL
      SELECT 'employee_grant_request' AS source,
             r.id::varchar,
             r.id,
             coalesce(e.name, r.employee_id::varchar),
             left(coalesce(r.reason, ''), 200),
             u.username,
             r.employee_id::varchar,
             r.requested_at,
             CAST(NULL AS timestamptz)
      FROM employee_grant_request r
      LEFT JOIN employee e ON e.id = r.employee_id
      LEFT JOIN users u ON u.id = r.user_id
      WHERE r.status = 'pending'
    `;

    const where = `
      ($1::varchar IS NULL OR x.source = $1)
      AND ($2::timestamptz IS NULL OR x."createdAt" <= $2)
      AND ($3::varchar IS NULL OR x.title ILIKE $4 ESCAPE '\\' OR x.summary ILIKE $4 ESCAPE '\\')
    `;
    const whereParams = [sourceFilter, cutoff, like, like];

    const countRows = await this.dataSource.query(
      `WITH "items" AS (${union}) SELECT COUNT(*) AS "total" FROM "items" x WHERE ${where}`,
      whereParams,
    );
    const total = Number(countRows?.[0]?.total ?? 0);

    const offset = (page - 1) * pageSize;
    const rows = (await this.dataSource.query(
      `WITH "items" AS (${union})
       SELECT x.*,
         (SELECT COUNT(*) FROM approval_escalation_events ev
           WHERE ev.source = x.source AND ev."targetId" = x.id) AS "escalationCount",
         COALESCE(EXTRACT(EPOCH FROM now() - x."createdAt"), 0)::bigint AS "ageSeconds"
       FROM "items" x
       WHERE ${where}
       ORDER BY x."createdAt" DESC
       LIMIT $5 OFFSET $6`,
      [...whereParams, pageSize, offset],
    )) as ApprovalItemRow[];

    const items: ApprovalItemDto[] = rows.map((row) => ({
      source: row.source as ApprovalCenterSource,
      id: row.id,
      entityId: row.entityId ?? null,
      title: row.title,
      summary: row.summary ?? null,
      requesterId: row.requesterId ?? null,
      employeeId: row.employeeId ?? null,
      createdAt: row.createdAt,
      expiresAt: row.expiresAt ?? null,
      escalationCount: Number(row.escalationCount ?? 0),
      ageSeconds: Number(row.ageSeconds ?? 0),
      originPath: SOURCE_ORIGIN_PATH[row.source as ApprovalCenterSource],
    }));

    return { items, total, page, pageSize };
  }

  // ── 批量处置 ─────────────────────────────────────────────────────────────

  /**
   * 批量批准 / 拒绝：逐条走底层审批 service，独立 try/catch，单条失败不阻断后续；
   * 并发上限 5。返回逐条结果 + 成功 / 失败计数，整体 best-effort 写一条汇总审计。
   */
  async batchDecide(
    user: AuthUser,
    dto: BatchDecisionDto,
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

    const results = await this.runPool(items, 5, (item) =>
      this.decideOne(user, item.source, item.id, decision, dto.reason),
    );

    const succeeded = results.filter((r) => r.ok).length;
    const failed = results.length - succeeded;

    await this.writeAudit({
      user,
      action: "approval_center.batch_decision",
      resourceId: null,
      detail: {
        decision,
        total: items.length,
        succeeded,
        failed,
        results: results.map((r) => ({
          source: r.source,
          id: r.id,
          ok: r.ok,
          errorCode: r.errorCode ?? null,
        })),
      },
    });

    return { total: items.length, succeeded, failed, results };
  }

  /** 并发池：固定并发上限，结果保持输入顺序；worker 内部必须自吞异常。 */
  private async runPool<T, R>(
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

  /** 单条处置：底层 service 缺席 → 如实降级为 UNSUPPORTED_SOURCE；其余错误逐条捕获。 */
  /** 回查会话创建者（纯数字 id 才作为个人自动化归属；失败不抛）。 */
  private async resolveSessionOwner(sessionId: string): Promise<string | null> {
    try {
      const rows = await this.dataSource.query(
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

  private async decideOne(
    user: AuthUser,
    source: ApprovalCenterSource,
    id: string,
    decision: ApprovalDecision,
    reason?: string,
  ): Promise<
    BatchDecisionItemResultDto & {
      resumeWarning?: string;
      pendingSecond?: boolean;
      approvalProgress?: { approved: number; required: number };
    }
  > {
    const base = { source, id };
    try {
      if (source === "agent_approval") {
        const approvals = this.resolveAgentApprovals();
        if (!approvals) {
          return this.unsupported(source, id);
        }
        const approval = await approvals.findByKey(id);
        if (!approval) {
          throw new AppError(ErrorCode.AGENT_APPROVAL_NOT_FOUND, {
            approvalKey: id,
          });
        }
        // 四眼原则：批准前复刻 controller 口径（deny 不涉及自批放行）。
        if (decision === "approve") {
          const sessions = this.resolveAgentSessions();
          const session = sessions
            ? await sessions.findById(approval.sessionId)
            : null;
          if (
            isApprovalSelfDecision({
              createdBy: session?.createdBy,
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
        }
        // W16-4 会签分支：requiredApprovers >= 2 且尚未 complete 时改走逐人轨迹；
        // 默认 requiredApprovers = 1 的存量单不进入本分支，行为逐字节不变。
        const requiredApprovers = Number(approval.requiredApprovers ?? 1);
        const cosignStatus = String(approval.cosignStatus ?? "none");
        const inCosign =
          requiredApprovers >= 2 &&
          String(approval.status ?? "pending") === "pending" &&
          cosignStatus !== "complete";
        if (inCosign && decision === "approve") {
          const cosign = await this.applyCosignDecision(
            user,
            approval,
            "approve",
            reason,
          );
          if (!cosign.reached) {
            return {
              ...base,
              ok: true,
              pendingSecond: true,
              approvalProgress: {
                approved: cosign.approvedCount,
                required: cosign.requiredApprovers,
              },
            };
          }
        } else if (inCosign && decision === "deny") {
          await this.applyCosignDecision(user, approval, "reject", reason);
          await this.writeAudit({
            user,
            action: "approval_center.cosign_rejected",
            resourceId: id,
            detail: {
              approvalKey: id,
              rejectedBy: user.username,
              requiredApprovers,
              cosignStatus,
            },
          });
        }
        // 只放行本次（once）：不派生会话级免审授权，与最安全口径一致。
        const row = await approvals.decide(
          id,
          decision === "approve" ? "granted" : "denied",
          user.username,
          undefined,
          { deriveSessionGrant: false },
        );
        if (!row) {
          throw new AppError(ErrorCode.AGENT_APPROVAL_NOT_FOUND, {
            approvalKey: id,
          });
        }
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
                ? { owner: await this.resolveSessionOwner(approval.sessionId) }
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
          ...(resumeWarning ? { resumeWarning } : {}),
        };
      }

      if (source === "employee_grant_request") {
        const grantSvc = this.resolveGrantRequest();
        if (!grantSvc) {
          return this.unsupported(source, id);
        }
        const dto = { note: reason };
        if (decision === "approve") {
          // W17-1：审批中心入口先过统一 SoD 自批拦截；底层 approve 已有同一
          // 校验，用 sodChecked 告知以免重复审计。
          const requesterUserId =
            await this.findGrantRequestRequesterUserId(id);
          const sodChecked = requesterUserId !== null;
          if (sodChecked) {
            await guardDistinctApprover({
              actorUserId: user.id,
              requesterUserId,
              actorRole: user.role,
              policy: resolveSodSelfApprovalPolicy(
                this.config,
                "employee_grant_request",
              ),
              resourceId: id,
              writeAudit: (action, detail) =>
                this.writeAudit({ user, action, resourceId: id, detail }),
            });
          }
          await grantSvc.approve(id, dto, user, { sodChecked });
        } else {
          await grantSvc.reject(id, dto, user);
        }
        return { ...base, ok: true };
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

  /** 读面可见性：ADMIN / 会话创建人 / 已投票审批人，其余 403。 */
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
    const createdBy = session?.createdBy;
    const candidates = [
      `user:${user.username}`,
      `user:${String(user.id)}`,
      user.username,
      String(user.id),
    ];
    if (createdBy && candidates.includes(createdBy)) return;
    throw cosignError("APPROVAL_COSIGN_FORBIDDEN");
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
    await this.writeAudit({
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
    await this.writeAudit({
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

  private async writeAudit(payload: {
    user: AuthUser;
    action: string;
    resourceId: string | null;
    detail: Record<string, unknown>;
  }): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log({
        userId: payload.user.id,
        username: payload.user.username,
        action: payload.action,
        resource: "approval_center",
        resourceId: payload.resourceId ?? undefined,
        detail: payload.detail,
      });
    } catch (err: unknown) {
      this.logger.warn(
        `Audit write failed for ${payload.action}: ` +
          (err instanceof Error ? err.message : String(err)),
      );
    }
  }
}

/** LIKE 关键词转义：反斜杠 / % / _ 必须转义，避免用户输入被当通配符。 */
function escapeLike(keyword: string): string {
  return keyword.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

/** dataSource.query 回读行（与 SELECT 列一一对应）。 */
interface ApprovalItemRow {
  source: string;
  id: string;
  entityId: string | null;
  title: string;
  summary: string | null;
  requesterId: string | null;
  employeeId: string | null;
  createdAt: Date;
  expiresAt: Date | null;
  escalationCount: number | string;
  ageSeconds: number | string;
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
