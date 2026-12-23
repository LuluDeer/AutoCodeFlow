import { Injectable, Logger, Optional } from "@nestjs/common";
import { ModuleRef } from "@nestjs/core";
import { ConfigService } from "@nestjs/config";
import { InjectRepository } from "@nestjs/typeorm";
import { DataSource, Repository } from "typeorm";

import { AppError } from "../../common/errors/app-error";
import { ErrorCode } from "../../common/errors/error-codes";
import { AuthUser } from "../../common/interfaces/auth-user.interface";
import {
  clampPage,
  clampPageSize,
} from "../../common/utils/pagination-bounds.util";
import { AuditService } from "../audit/audit.service";
import { AgentSessionService } from "../agent/runtime/agent-session.service";
import { AgentApprovalsService } from "../agent/runtime/agent-approvals.service";
import { isApprovalSelfDecision } from "../agent/runtime/agent-approval-wakeup.service";
import { EmployeeGrantRequestService } from "../employee/employee-grant-request.service";
import {
  APPROVAL_CENTER_SOURCES,
  APPROVAL_DECISIONS,
  BATCH_DECISION_MAX_ITEMS,
  SOURCE_ORIGIN_PATH,
  type ApprovalCenterSource,
  type ApprovalDecision,
} from "./approval-center.constants";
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
  private async decideOne(
    user: AuthUser,
    source: ApprovalCenterSource,
    id: string,
    decision: ApprovalDecision,
    reason?: string,
  ): Promise<BatchDecisionItemResultDto> {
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
        return { ...base, ok: true };
      }

      if (source === "employee_grant_request") {
        const grantSvc = this.resolveGrantRequest();
        if (!grantSvc) {
          return this.unsupported(source, id);
        }
        const dto = { note: reason };
        if (decision === "approve") {
          await grantSvc.approve(id, dto, user);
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
