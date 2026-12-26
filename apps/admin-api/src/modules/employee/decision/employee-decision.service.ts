import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { createHash } from "node:crypto";
import { IsNull, LessThanOrEqual, Repository } from "typeorm";

import { AppError } from "../../../common/errors/app-error";
import { ErrorCode } from "../../../common/errors/error-codes";
import { isUuidShape } from "../../../common/decorators/is-uuid-shape.decorator";
import {
  isUniqueViolation,
  uniqueConstraintName,
} from "../../../common/utils/pg-unique-violation.util";
import { AuditService } from "../../audit/audit.service";
import { AgentSessionService } from "../../agent/runtime/agent-session.service";
import { AgentSession } from "../../agent/entities/agent-session.entity";
import { AgentThread } from "../entities/agent-thread.entity";
import { AuditAction } from "../entities/audit-action.entity";
import { Employee } from "../entities/employee.entity";
import { EmployeeDecision } from "../entities/employee-decision.entity";
import { WorkItemService } from "../objects/work-item.service";
import {
  EmployeeDecisionKind,
  EmployeeDecisionOption,
  EmployeeDecisionPayload,
} from "../entities/employee-decision.entity";
import {
  EmployeeDecisionListQueryDto,
  EmployeeDecisionResponseDto,
  ResolveEmployeeDecisionDto,
  normalizeDecisionPayload,
  toEmployeeDecisionDto,
} from "./dto/employee-decision.dto";
import {
  deriveAskMessage,
  formatAskStepContent,
} from "../employee-desk.service";

/** 任务书 §3.3：sla_at = 创建时刻 + 30min。 */
export const DECISION_SLA_MS = 30 * 60 * 1000;

/** 升级链：单轮最多升级多少条（积压时一轮不许把工作项表打爆）。 */
export const ESCALATION_BATCH_LIMIT = 50;

/**
 * 升级链：「待裁决」工作项的 dedupeKey 前缀。
 *
 * 幂等的**第二道闸**（第一道是 `escalated_at IS NULL` 条件写）：`work_item` 在
 * `(employee_id, dedupe_key)` 上有部分唯一索引，同一份请示对同一个主管只会
 * 有一条工作项。前缀 + decision.id 是稳定键，重跑 sweep 不会造出第二条。
 */
export const ESCALATION_DEDUPE_PREFIX = "employee_decision.escalation:";

/**
 * 升级链审计的 principal：升级由 sweep 触发，不是某个会话发起的。
 *
 * `audit_action.principal_id` 是 varchar(64)，"system:..." 前缀在本仓只用于
 * 无人类/无会话主体的系统动作。
 */
export const ESCALATION_PRINCIPAL_ID = "system:employee_decision_escalation";

/** 升级链：`escalateOverdue` 的返回（两个计数分开报，sweep 日志才看得出卡在哪）。 */
export interface EscalationSweepResult {
  /** 已升级到主管（条件写赢得竞态）的条数。 */
  escalated: number;
  /** 没有主管、落到人工（needs_human=true）的条数。 */
  needsHuman: number;
}

/** raise_decision 的工具参数（模型可控，全部在服务层重新校验）。 */
export interface RaiseDecisionArgs {
  kind?: unknown;
  subjectType?: unknown;
  subjectId?: unknown;
  question?: unknown;
  options?: unknown;
  evidence?: unknown;
}

interface ValidatedRaise {
  kind: EmployeeDecisionKind;
  subjectType: string;
  subjectId: string;
  question: string;
  options: EmployeeDecisionOption[];
  evidence: string[];
}

/** P2-C：工具资源租约冲突 → 聊天 ask 的输入（由 ToolResourceLeaseCoordinator 旁路回调传入）。 */
export interface LeaseConflictAskInput {
  sessionId?: string;
  resourceKey: string;
  holderRunId: string;
  expiresAt: string;
}

/** P3-B：`resolve_subordinate_decision` 的工具参数（模型可控，服务层重新校验）。 */
export interface ResolveSubordinateDecisionArgs {
  decisionId?: unknown;
  chosen?: unknown;
  rationale?: unknown;
}

/** P3-B：审计行可覆盖的归因列（manager 裁决用）。 */
interface AuditWriteOverrides {
  principalId?: string;
  managerEmployeeId?: string | null;
  reasonCode?: string | null;
}

/** P2-C：租约冲突请示的 subjectType（同时是幂等键的一部分）。 */
const LEASE_CONFLICT_SUBJECT_TYPE = "resource_lease";

/** P3-B：迁移 236 的 partial unique index 名（并发双建回读的唯一判据）。 */
const LEASE_CONFLICT_UNIQUE_INDEX = "uq_employee_decision_lease_proposed";

/** P2-C：租约冲突 ask 的固定选项；key 是 resolve 契约的一部分，不可改名。 */
function leaseConflictOptions(): EmployeeDecisionOption[] {
  return [
    {
      key: "wait",
      label: "等待并重试",
      impact: "保持现状，待租约到期或持有者释放后重试本次操作",
    },
    {
      key: "take_over",
      label: "强制接管（需管理员）",
      impact: "由管理员确认后接管租约，可能中断持有者正在进行的写入",
    },
    {
      key: "cancel",
      label: "放弃本次操作",
      impact: "本次工具调用不执行，资源保持现状",
    },
  ];
}

const MAX_SUBJECT_TYPE = 32;
const MAX_SUBJECT_ID = 128;
const MAX_QUESTION = 4000;
const MAX_OPTIONS = 20;
const MAX_EVIDENCE = 20;
const MAX_EVIDENCE_CHARS = 2000;

function bad(detail: string): AppError {
  return new AppError(ErrorCode.VALIDATION_FAILED, { detail });
}

/** P3-B：裁决已不是 proposed（含并发条件写 0 行）。 */
function notPending(decisionId: string): AppError {
  return new AppError(ErrorCode.EMPLOYEE_DECISION_NOT_PENDING, { decisionId });
}

/** P3-B：manager 权限校验统一投影（不存在/非 L2/已归档/非直接主管）。 */
function managerForbidden(
  decisionId: string,
  managerEmployeeId: string,
): AppError {
  return new AppError(ErrorCode.EMPLOYEE_DECISION_MANAGER_FORBIDDEN, {
    decisionId,
    managerEmployeeId,
  });
}

/**
 * P1 S2 · 裁决事实源与工具执行体。
 *
 * - `raiseFromSession` 是 `raise_decision` 工具的执行体：会话上下文（employeeId /
 *   cloneId）**只从服务端写入的 session.contextJson 读**，模型参数只能带业务字段；
 * - 工具只创建 proposed 行 + 追加一条 ask 展示 step + 审计，**不挂起会话**；
 * - `resolve` 人工裁决；`override` 保留旧行为 superseded 并写一条新 decided 行；
 * - `resolveByManager` / `resolveByManagerFromSession`：P3-B 的 L2 主管裁决
 *   （仅直接下属，manager 身份只从会话快照读）；
 *   BrainDecisionService 通过 `applyBrain` / `markNeedsHuman` 收敛 AI 结果。
 */
@Injectable()
export class EmployeeDecisionService {
  private readonly logger = new Logger(EmployeeDecisionService.name);

  constructor(
    @InjectRepository(EmployeeDecision)
    private readonly decisions: Repository<EmployeeDecision>,
    @InjectRepository(AgentThread)
    private readonly threads: Repository<AgentThread>,
    @InjectRepository(AuditAction)
    private readonly auditActions: Repository<AuditAction>,
    @Optional()
    private readonly sessionService: AgentSessionService | null = null,
    @Optional()
    private readonly audit: AuditService | null = null,
    // P3-B：主管裁决要读 employee.manager_id / grade / status。
    // @Optional 保持既有按位置装配的单测兼容（未传时 manager 路径 fail-closed）。
    @Optional()
    @InjectRepository(Employee)
    private readonly employees: Repository<Employee> | null = null,
    // 升级链：超时请示要建「待裁决」工作项（复用工作项服务的 dedupeKey 幂等）。
    // @Optional 同理——未装配时升级只写库、不建单（并 log.warn，不假装成功）。
    @Optional()
    private readonly workItems: WorkItemService | null = null,
  ) {}

  // ── 工具入口 ────────────────────────────────────────────────────────────

  /**
   * `raise_decision` 执行体。任何校验失败都抛 AppError（AgentApiClient 会把
   * message 原样回给模型），但**零写入**：没有半条 decision / step / 审计。
   */
  async raiseFromSession(
    raw: RaiseDecisionArgs | null | undefined,
    sessionId?: string,
  ): Promise<EmployeeDecisionResponseDto> {
    const input = this.validateRaiseArgs(raw);
    if (!sessionId) {
      throw bad("raise_decision: 缺少服务端会话上下文（sessionId）");
    }
    if (!this.sessionService) {
      throw bad("raise_decision: 会话服务未装配（内部装配错误）");
    }
    const session = await this.sessionService.findById(sessionId);
    if (!session) {
      throw bad("raise_decision: 会话不存在或已销毁");
    }
    const context = (session.contextJson ?? {}) as Record<string, unknown>;
    const employeeId =
      typeof context.employeeId === "string" ? context.employeeId.trim() : "";
    if (!employeeId) {
      throw bad("raise_decision: 会话上下文缺少 employeeId");
    }
    const thread = await this.threads.findOne({
      where: { sessionId },
    });
    const cloneId =
      (typeof context.cloneId === "string" && context.cloneId.trim()) ||
      thread?.cloneId ||
      null;

    const now = new Date();
    const row = this.decisions.create({
      employeeId,
      cloneId,
      threadId: thread?.id ?? null,
      kind: input.kind,
      subjectType: input.subjectType,
      subjectId: input.subjectId,
      question: input.question,
      options: this.encodePayload(input.options, input.evidence),
      chosen: null,
      rationale: null,
      policyVersion: null,
      status: "proposed",
      decidedBy: null,
      needsHuman: false,
      slaAt: new Date(now.getTime() + DECISION_SLA_MS),
      decidedAt: null,
    });
    // adr-026-exempt: 新建实体首次落库插入（非读取既有行后回写），不覆盖并发写入的既有状态
    const saved = await this.decisions.save(row);

    // ask 展示 step：appendStep 自己写 step_appended 事件，不 resume / 不入队。
    // 失败不能回滚已创建的 decision（事实已落库），只记 warn。
    try {
      const view = deriveAskMessage({
        id: saved.id,
        question: saved.question,
        options: input.options,
        status: "proposed",
        slaAt: saved.slaAt ? saved.slaAt.toISOString() : null,
      });
      await this.sessionService.appendStep(sessionId, {
        role: "assistant",
        content: formatAskStepContent(view),
      });
    } catch (err) {
      this.logger.warn(
        `decision.ask step append failed (${saved.id}): ${this.errText(err)}`,
      );
    }

    await this.writeAudit(
      "decision.raise",
      saved,
      {
        kind: saved.kind,
        subjectType: saved.subjectType,
        subjectId: saved.subjectId,
        optionKeys: input.options.map((o) => o.key),
        evidenceCount: input.evidence.length,
        cloneId: saved.cloneId,
      },
      session,
    );
    return toEmployeeDecisionDto(saved);
  }

  /**
   * P2-C：工具资源租约冲突 → 聊天 ask 请示。
   *
   * - 只在 `employee_chat` 生成；session 缺失/不存在/`employee_run` 等其它
   *   kind 一律返回 null，保持原有结构化失败语义；
   * - 复用 `raiseFromSession` 创建 `kind='strategy'` 行（含 ask 展示 step 与
   *   `decision.raise` 审计）；
   * - 幂等：同 employee + clone + subjectType + subjectId 已有 proposed 行时
   *   直接返回既有行，不重复创建/appendStep。
   */
  async raiseLeaseConflictAsk(
    input: LeaseConflictAskInput,
  ): Promise<EmployeeDecisionResponseDto | null> {
    const sessionId =
      typeof input?.sessionId === "string" ? input.sessionId.trim() : "";
    if (!sessionId) return null;
    if (!this.sessionService) return null;
    const session = await this.sessionService.findById(sessionId);
    if (!session) return null;
    if (session.kind !== "employee_chat") return null;

    const context = (session.contextJson ?? {}) as Record<string, unknown>;
    const employeeId =
      typeof context.employeeId === "string" ? context.employeeId.trim() : "";
    if (!employeeId) return null;
    const thread = await this.threads.findOne({ where: { sessionId } });
    const cloneId =
      (typeof context.cloneId === "string" && context.cloneId.trim()) ||
      thread?.cloneId ||
      null;

    const resourceKey =
      typeof input.resourceKey === "string" ? input.resourceKey.trim() : "";
    const holderRunId =
      typeof input.holderRunId === "string" ? input.holderRunId.trim() : "";
    if (!resourceKey || !holderRunId) return null;
    const expiresAt =
      typeof input.expiresAt === "string" && input.expiresAt.trim()
        ? input.expiresAt.trim()
        : "unknown";
    const subjectId = resourceKey.slice(0, MAX_SUBJECT_ID);

    // 顺序幂等：同 employee+clone+resourceKey 已有 proposed 行时直接返回。
    const existing = await this.findProposedLeaseConflict(
      employeeId,
      cloneId,
      subjectId,
    );
    if (existing) return toEmployeeDecisionDto(existing);

    try {
      return await this.raiseFromSession(
        {
          kind: "strategy",
          subjectType: LEASE_CONFLICT_SUBJECT_TYPE,
          subjectId,
          question:
            `资源「${resourceKey}」正被运行 ${holderRunId} 占用` +
            `（租约到期 ${expiresAt}），本次操作请选择处理方式`,
          options: leaseConflictOptions(),
          evidence: [
            `resourceKey=${resourceKey}`,
            `holderRunId=${holderRunId}`,
            `expiresAt=${expiresAt}`,
          ],
        },
        sessionId,
      );
    } catch (err) {
      // P3-B：并发窗口下两个请求可能都通过顺序幂等检查；数据库 partial
      // unique index 让后到者拿到 23505。只认本索引名，回读赢家返回——
      // 不重复 appendStep / 审计。其它 23505 与所有非唯一错误照抛。
      if (
        isUniqueViolation(err) &&
        uniqueConstraintName(err) === LEASE_CONFLICT_UNIQUE_INDEX
      ) {
        const raced = await this.findProposedLeaseConflict(
          employeeId,
          cloneId,
          subjectId,
        );
        if (raced) return toEmployeeDecisionDto(raced);
      }
      throw err;
    }
  }

  /** 同 employee + clone + resourceKey 的既有 proposed 租约请示（顺序幂等/并发回读共用）。 */
  private async findProposedLeaseConflict(
    employeeId: string,
    cloneId: string | null,
    subjectId: string,
  ): Promise<EmployeeDecision | null> {
    return this.decisions.findOne({
      where: {
        employeeId,
        cloneId: cloneId === null ? IsNull() : cloneId,
        subjectType: LEASE_CONFLICT_SUBJECT_TYPE,
        subjectId,
        status: "proposed",
      },
    });
  }

  // ── 读面 ────────────────────────────────────────────────────────────────

  async getEntity(id: string): Promise<EmployeeDecision> {
    const row = await this.decisions.findOne({ where: { id } });
    if (!row) {
      throw new AppError(ErrorCode.EMPLOYEE_DECISION_NOT_FOUND, {
        decisionId: id,
      });
    }
    return row;
  }

  async get(id: string): Promise<EmployeeDecisionResponseDto> {
    return toEmployeeDecisionDto(await this.getEntity(id));
  }

  async list(query: EmployeeDecisionListQueryDto): Promise<{
    data: EmployeeDecisionResponseDto[];
    total: number;
    page: number;
    pageSize: number;
  }> {
    const page = Math.max(1, Math.trunc(Number(query.page) || 1));
    const pageSize = Math.min(
      100,
      Math.max(1, Math.trunc(Number(query.pageSize) || 20)),
    );
    const where: Record<string, unknown> = {};
    if (query.employeeId) where.employeeId = query.employeeId;
    if (query.cloneId) where.cloneId = query.cloneId;
    if (query.status) where.status = query.status;
    const [rows, total] = await this.decisions.findAndCount({
      where,
      order: { createdAt: "DESC", id: "DESC" },
      skip: (page - 1) * pageSize,
      take: pageSize,
    });
    return {
      data: rows.map(toEmployeeDecisionDto),
      total,
      page,
      pageSize,
    };
  }

  // ── 收敛面 ──────────────────────────────────────────────────────────────

  /**
   * 人工裁决（proposed → decided，decided_by=human）。
   *
   * P3-B 加固：收敛写走 `UPDATE ... WHERE id AND status='proposed'` 条件写
   * （0 行 → 409 `EMPLOYEE_DECISION_NOT_PENDING`），与 manager 裁决并发时
   * 恰好一方生效，绝不覆盖已终态。
   */
  async resolve(
    id: string,
    dto: ResolveEmployeeDecisionDto,
  ): Promise<EmployeeDecisionResponseDto> {
    const row = await this.getEntity(id);
    if (row.status !== "proposed") {
      throw notPending(id);
    }
    const { chosen, rationale } = this.validateChoice(row, dto);
    const result = await this.decisions.update(
      { id, status: "proposed" },
      {
        chosen,
        rationale,
        status: "decided",
        decidedBy: "human",
        needsHuman: false,
        decidedAt: new Date(),
      },
    );
    if (!result.affected) throw notPending(id);
    const updated = await this.getEntity(id);
    await this.writeAudit("decision.resolve", updated, {
      chosen,
      rationale,
      decisionBy: "human",
      cloneId: updated.cloneId,
    });
    return toEmployeeDecisionDto(updated);
  }

  /**
   * P3-B：L2 主管替**直接下属** L1 裁决（proposed → decided，decided_by=manager）。
   *
   * 全部 fail-closed：
   *   1. decision 存在且 proposed（否则 409 `EMPLOYEE_DECISION_NOT_PENDING`）；
   *   2. 操作者员工存在、`grade='L2'`、`status != 'archived'`（否则 403
   *      `EMPLOYEE_DECISION_MANAGER_FORBIDDEN`）；
   *   3. decision.employeeId 的直接主管必须是该 manager（否则 403 同上）；
   *   4. chosen ∈ options[].key、rationale 非空（复用 `validateChoice`）。
   *
   * 成功审计：`audit_action.manager_employee_id=manager.id`、
   * `principal_id='employee:<managerId>'`、`reason_code='MANAGER_APPROVED'`，
   * detail 含 `decisionBy:'manager'` / `managerEmployeeId`；audit_logs 同步。
   */
  async resolveByManager(
    decisionId: string,
    managerEmployeeId: string,
    dto: ResolveEmployeeDecisionDto,
  ): Promise<EmployeeDecisionResponseDto> {
    const row = await this.getEntity(decisionId);
    if (row.status !== "proposed") throw notPending(decisionId);

    const manager = await this.loadManager(managerEmployeeId, decisionId);
    const target = await this.loadEmployee(row.employeeId);
    if (!target || target.managerId !== manager.id) {
      throw managerForbidden(decisionId, managerEmployeeId);
    }

    const { chosen, rationale } = this.validateChoice(row, dto);
    const result = await this.decisions.update(
      { id: decisionId, status: "proposed" },
      {
        chosen,
        rationale,
        status: "decided",
        decidedBy: "manager",
        needsHuman: false,
        decidedAt: new Date(),
      },
    );
    if (!result.affected) throw notPending(decisionId);
    const updated = await this.getEntity(decisionId);
    await this.writeAudit(
      "decision.resolve",
      updated,
      {
        chosen,
        rationale,
        decisionBy: "manager",
        managerEmployeeId: manager.id,
        cloneId: updated.cloneId,
      },
      undefined,
      {
        principalId: `employee:${manager.id}`,
        managerEmployeeId: manager.id,
        reasonCode: "MANAGER_APPROVED",
      },
    );
    return toEmployeeDecisionDto(updated);
  }

  /**
   * P3-B：`resolve_subordinate_decision` 工具执行体。
   *
   * managerEmployeeId **只从服务端写入的 session.contextJson 读**（模型参数
   * 只能带 decisionId/chosen/rationale）；缺 session/上下文一律 AppError，
   * 不静默放行。
   */
  async resolveByManagerFromSession(
    sessionId: string | undefined,
    rawArgs: ResolveSubordinateDecisionArgs | null | undefined,
  ): Promise<EmployeeDecisionResponseDto> {
    const decisionId =
      typeof rawArgs?.decisionId === "string" ? rawArgs.decisionId.trim() : "";
    if (!decisionId || !isUuidShape(decisionId)) {
      throw bad("resolve_subordinate_decision: decisionId 必须是 uuid");
    }
    if (!sessionId) {
      throw bad(
        "resolve_subordinate_decision: 缺少服务端会话上下文（sessionId）",
      );
    }
    if (!this.sessionService) {
      throw bad("resolve_subordinate_decision: 会话服务未装配（内部装配错误）");
    }
    const session = await this.sessionService.findById(sessionId);
    if (!session) {
      throw bad("resolve_subordinate_decision: 会话不存在或已销毁");
    }
    const context = (session.contextJson ?? {}) as Record<string, unknown>;
    const managerEmployeeId =
      typeof context.employeeId === "string" ? context.employeeId.trim() : "";
    if (!managerEmployeeId) {
      throw bad("resolve_subordinate_decision: 会话上下文缺少 employeeId");
    }
    return this.resolveByManager(decisionId, managerEmployeeId, {
      chosen: typeof rawArgs?.chosen === "string" ? rawArgs.chosen : "",
      rationale:
        typeof rawArgs?.rationale === "string" ? rawArgs.rationale : "",
    });
  }

  /**
   * 人工覆盖：原行置 superseded，另写一条新 decided 行（decided_by=human）。
   * 选「新行」而不是就地改写，是为了让旧裁决仍是历史事实、可审计追溯。
   */
  async override(
    id: string,
    dto: ResolveEmployeeDecisionDto,
  ): Promise<EmployeeDecisionResponseDto> {
    const row = await this.getEntity(id);
    if (row.status === "superseded") {
      throw bad("decision.override: 已被覆盖的裁决不可再次覆盖");
    }
    const { chosen, rationale } = this.validateChoice(row, dto);
    const now = new Date();
    const superseded = await this.decisions.save({
      ...row,
      status: "superseded",
    });
    const replacement = this.decisions.create({
      employeeId: row.employeeId,
      cloneId: row.cloneId,
      threadId: row.threadId,
      kind: row.kind,
      subjectType: row.subjectType,
      subjectId: row.subjectId,
      question: row.question,
      options: row.options,
      chosen,
      rationale,
      policyVersion: row.policyVersion,
      status: "decided",
      decidedBy: "human",
      needsHuman: false,
      slaAt: null,
      decidedAt: now,
    });
    // adr-026-exempt: 新建实体首次落库插入（非读取既有行后回写），不覆盖并发写入的既有状态
    const saved = await this.decisions.save(replacement);
    await this.writeAudit("decision.override", superseded, {
      supersededId: superseded.id,
      replacementId: saved.id,
      chosen,
      rationale,
      decisionBy: "human",
      cloneId: saved.cloneId,
    });
    return toEmployeeDecisionDto(saved);
  }

  /** 主脑裁决成功：decided / decided_by=brain / policy_version。 */
  async applyBrain(
    id: string,
    input: {
      chosen: string;
      rationale: string;
      policyVersion: string;
      brainVersion: string;
    },
  ): Promise<EmployeeDecisionResponseDto> {
    const row = await this.getEntity(id);
    if (row.status !== "proposed") return toEmployeeDecisionDto(row);
    const updated = await this.decisions.save({
      ...row,
      chosen: input.chosen,
      rationale: input.rationale,
      policyVersion: input.policyVersion,
      status: "decided",
      decidedBy: "brain",
      needsHuman: false,
      decidedAt: new Date(),
    });
    await this.writeAudit("decision.resolve", updated, {
      chosen: input.chosen,
      rationale: input.rationale,
      decisionBy: "brain",
      brainVersion: input.brainVersion,
      policyVersion: input.policyVersion,
      cloneId: updated.cloneId,
    });
    return toEmployeeDecisionDto(updated);
  }

  /**
   * fail-closed 收敛：保持 proposed、置 needsHuman=true，绝不写 chosen/decided_by。
   * 重复调用幂等（already true 时不重写）。
   */
  async markNeedsHuman(
    id: string,
    reason: string,
  ): Promise<EmployeeDecisionResponseDto> {
    const row = await this.getEntity(id);
    if (row.status !== "proposed") return toEmployeeDecisionDto(row);
    if (!row.needsHuman) {
      await this.decisions.save({ ...row, needsHuman: true });
    }
    await this.writeAudit("decision.resolve", row, {
      decisionBy: null,
      needsHuman: true,
      reason,
      cloneId: row.cloneId,
    });
    return this.get(id);
  }

  // ── 升级链（无人值守侧）───────────────────────────────────────────────────

  /**
   * 升级链：把超过 SLA 仍挂着的请示从「自动裁决链」里摘出来，交给能裁决的人。
   *
   * ## 为什么需要它（权限倒挂的另一半）
   *
   * `raise_decision` 只在 `employee_chat` 暴露（`EMPLOYEE_CHAT_ONLY_TOOLS` 刻意把
   * 它排除在通用只读集之外），而主管恰恰是在 **`employee_run`** 里用
   * `resolve_subordinate_decision` 裁决。于是下属在无人值守会话里提出的请示只有
   * 「有人恰好看到」这一条路：主管既不被通知、也不被指派。本方法补的就是这一段——
   * 超时后由**服务端**把请示移交给 `employee.manager_id` 指向的主管，并落一条
   * 「待裁决」工作项到主管的工作队列。
   *
   * ## 扫描口径
   *
   * `status='proposed' AND sla_at <= now AND escalated_at IS NULL`（正好命中迁移
   * 1790000000365 的部分索引），按 `sla_at` 升序取 `ESCALATION_BATCH_LIMIT` 条：
   * 最老的请示先升级，积压时一轮只处理一批，下一轮接着来。
   *
   * ## 两个分支
   *
   *  - 有**可裁决**的主管（存在、`grade='L2'`、未归档——与 `resolveByManager`
   *    的授权谓词同口径）⇒ 条件写 `escalated_to_employee_id + escalated_at`，
   *    并给主管建「待裁决」工作项；
   *  - 否则 ⇒ 条件写 `escalated_at + needs_human=true`，人工接管。
   *    主管已归档/降级也走这条路：升给一个按 `resolveByManager` 必然 403 的人，
   *    等于把卡点换个队列继续躺着。
   *
   * ## 幂等（三道）
   *
   *  ① 扫描谓词带 `escalated_at IS NULL`；
   *  ② 条件写带同一个谓词（0 行 ⇒ 别的副本刚升过，本轮跳过）；
   *  ③ 工作项 `dedupeKey`（`work_item` 的 `(employee_id, dedupe_key)` 部分唯一索引）。
   *
   * 因此每 10 分钟一轮、多副本并发都安全：重复调用不重复升级、不重复建单。
   *
   * ## 为什么先建单、后落升级事实
   *
   * 反过来的顺序（先写 `escalated_at` 再建单）在两步之间崩掉就永久丢单：下一轮的
   * 扫描谓词已经把该行排除。先建单则两个落库点各自幂等——建单命中 `dedupeKey`
   * 直接返回既有行，升级事实按条件写补上。
   */
  async escalateOverdue(
    now: Date = new Date(),
  ): Promise<EscalationSweepResult> {
    const overdue = await this.decisions.find({
      where: {
        status: "proposed",
        slaAt: LessThanOrEqual(now),
        escalatedAt: IsNull(),
      },
      order: { slaAt: "ASC", id: "ASC" },
      take: ESCALATION_BATCH_LIMIT,
    });

    let escalated = 0;
    let needsHuman = 0;
    for (const row of overdue) {
      // 主管归属只看 `employee.manager_id` 这一处事实（与 resolveByManager 同源）。
      const target = await this.loadEmployee(row.employeeId);
      const managerId = target?.managerId ?? null;
      const manager = managerId
        ? await this.findEscalationManager(managerId)
        : null;
      const canDecide =
        !!manager && manager.grade === "L2" && manager.status !== "archived";

      if (manager && canDecide) {
        try {
          await this.ensureEscalationWorkItem(row, manager.id, now);
        } catch (err) {
          // 建单失败**不落升级事实**（下一轮重试，不产生「已升级但没人知道」）。
          this.logger.warn(
            `decision.escalate work item failed (${row.id} → ${manager.id}): ${this.errText(err)}`,
          );
          continue;
        }
        const result = await this.decisions.update(
          { id: row.id, status: "proposed", escalatedAt: IsNull() },
          { escalatedToEmployeeId: manager.id, escalatedAt: now },
        );
        if (!result.affected) continue;
        escalated += 1;
        await this.writeEscalationAudit(row, {
          escalatedToEmployeeId: manager.id,
          reason: "manager_takeover",
        });
        continue;
      }

      // 没有可裁决的主管：落到人工。needs_human 是 fail-closed 标记，
      // 只能由人工 resolve/override 收敛（与 markNeedsHuman 同一语义）。
      const result = await this.decisions.update(
        { id: row.id, status: "proposed", escalatedAt: IsNull() },
        { escalatedToEmployeeId: null, escalatedAt: now, needsHuman: true },
      );
      if (!result.affected) continue;
      needsHuman += 1;
      await this.writeEscalationAudit(row, {
        escalatedToEmployeeId: null,
        reason: managerId ? "manager_unavailable" : "no_manager",
      });
    }
    return { escalated, needsHuman };
  }

  /**
   * 升级链：员工归档时把它名下**仍 proposed** 的请示交给人工（归档切片调用）。
   *
   * 归档的员工不会再醒来裁决，它留下的请示必须立刻脱离自动链：`needs_human=true`
   * 并写 `escalated_at`（同一个幂等闸，之后 `escalateOverdue` 不会再把它们升给
   * 别人）。返回受影响行数。
   *
   * 刻意**不**清空 `escalated_to_employee_id`：那一列是「曾经升给谁」的历史，
   * 归档后谁该管它由 `needs_human` 决定，抹掉历史只会让审计链断掉。
   *
   * 审计由归档切片自己记一条（这里逐行写会把一次归档放大成 N 条流水）。
   */
  async escalateOnArchive(
    employeeId: string,
    now: Date = new Date(),
  ): Promise<number> {
    if (!isUuidShape(employeeId)) return 0;
    const result = await this.decisions.update(
      { employeeId, status: "proposed" },
      { needsHuman: true, escalatedAt: now },
    );
    return result.affected ?? 0;
  }

  /** 升级链：读主管行（不存在/非 uuid 返回 null，由调用方判「不可裁决」）。 */
  private async findEscalationManager(
    managerEmployeeId: string,
  ): Promise<Employee | null> {
    if (!this.employees) {
      throw bad("decision.escalate: 员工仓储未装配（内部装配错误）");
    }
    return isUuidShape(managerEmployeeId)
      ? this.employees.findOne({ where: { id: managerEmployeeId } })
      : null;
  }

  /**
   * 升级链：给主管建一条「待裁决」工作项（重复调用只命中 `dedupeKey`）。
   *
   * - 归属**主管**而不是下属：待办要落在能裁决的人的队列里，落在下属队列只是把
   *   同一个卡点换个地方显示；
   * - 业务对象用 `internal + employee:<managerId>`：`work_item.business_object_id`
   *   必填，而内部待办不该为一条请示新建业务对象；
   * - `source='trigger'`：这条待办由 sweep 触发产生（不是人建的）；
   * - `slaAt` 从升级时刻重新起算（`DECISION_SLA_MS`）：主管拿到的是一个**新**的
   *   时限，而不是接手一个已经逾期的单；
   * - 失败向上抛：调用方据此**不写**升级事实，下一轮重试。
   */
  private async ensureEscalationWorkItem(
    row: EmployeeDecision,
    managerId: string,
    now: Date,
  ): Promise<void> {
    if (!this.workItems) {
      throw bad("decision.escalate: 工作项服务未装配（内部装配错误）");
    }
    await this.workItems.create({
      employeeId: managerId,
      cloneId: null,
      objectType: "internal",
      externalRef: `employee:${managerId}`,
      source: "trigger",
      dedupeKey: `${ESCALATION_DEDUPE_PREFIX}${row.id}`,
      // 契约是 ISO 字符串（`CreateWorkItemDto.slaAt?: string | null`）。
      slaAt: new Date(now.getTime() + DECISION_SLA_MS).toISOString(),
      acceptanceCriteria: {
        decisionId: row.id,
        question: row.question,
        kind: row.kind,
        subjectType: row.subjectType,
        subjectId: row.subjectId,
        raisedByEmployeeId: row.employeeId,
        escalatedAt: now.toISOString(),
      },
    });
  }

  /** 升级链的审计：升给主管记 `MANAGER_ESCALATED`，落人工记 `NEEDS_HUMAN`。 */
  private async writeEscalationAudit(
    row: EmployeeDecision,
    detail: { escalatedToEmployeeId: string | null; reason: string },
  ): Promise<void> {
    const toManager = detail.escalatedToEmployeeId !== null;
    await this.writeAudit(
      "decision.escalate",
      row,
      {
        escalatedToEmployeeId: detail.escalatedToEmployeeId,
        escalationReason: detail.reason,
        decisionBy: null,
        needsHuman: !toManager,
        reason: detail.reason,
        cloneId: row.cloneId,
      },
      undefined,
      {
        principalId: ESCALATION_PRINCIPAL_ID,
        managerEmployeeId: detail.escalatedToEmployeeId,
        reasonCode: toManager ? "MANAGER_ESCALATED" : "NEEDS_HUMAN",
      },
    );
  }

  // ── 校验 / 审计 ─────────────────────────────────────────────────────────

  private validateRaiseArgs(
    raw: RaiseDecisionArgs | null | undefined,
  ): ValidatedRaise {
    if (!raw || typeof raw !== "object") {
      throw bad("raise_decision: 参数必须是 JSON object");
    }
    const kind = raw.kind;
    if (kind !== "fact" && kind !== "strategy") {
      throw bad("raise_decision: kind 只能是 fact | strategy");
    }
    const subjectType = this.text(
      raw.subjectType,
      "subjectType",
      MAX_SUBJECT_TYPE,
    );
    const subjectId = this.text(raw.subjectId, "subjectId", MAX_SUBJECT_ID);
    const question = this.text(raw.question, "question", MAX_QUESTION);
    if (!Array.isArray(raw.options)) {
      throw bad("raise_decision: options 必须是数组");
    }
    if (raw.options.length < 2 || raw.options.length > MAX_OPTIONS) {
      throw bad(`raise_decision: options 至少 2 项、最多 ${MAX_OPTIONS} 项`);
    }
    const seen = new Set<string>();
    const options: EmployeeDecisionOption[] = [];
    for (const candidate of raw.options) {
      if (!candidate || typeof candidate !== "object") {
        throw bad("raise_decision: 每个 option 必须是 JSON object");
      }
      const item = candidate as Record<string, unknown>;
      const key = this.text(item.key, "option.key", MAX_SUBJECT_ID);
      if (seen.has(key)) {
        throw bad(`raise_decision: option key 重复（${key}）`);
      }
      seen.add(key);
      options.push({
        key,
        label: this.text(item.label, "option.label", MAX_QUESTION),
        impact:
          typeof item.impact === "string"
            ? item.impact.slice(0, MAX_QUESTION)
            : "",
      });
    }
    const evidence: string[] = [];
    if (raw.evidence !== undefined && raw.evidence !== null) {
      if (!Array.isArray(raw.evidence)) {
        throw bad("raise_decision: evidence 必须是字符串数组");
      }
      if (raw.evidence.length > MAX_EVIDENCE) {
        throw bad(`raise_decision: evidence 最多 ${MAX_EVIDENCE} 项`);
      }
      for (const item of raw.evidence) {
        if (typeof item !== "string") {
          throw bad("raise_decision: evidence 每项必须是字符串");
        }
        evidence.push(item.slice(0, MAX_EVIDENCE_CHARS));
      }
    }
    return { kind, subjectType, subjectId, question, options, evidence };
  }

  private text(value: unknown, field: string, max: number): string {
    if (typeof value !== "string") {
      throw bad(`raise_decision: ${field} 必须是非空字符串`);
    }
    const trimmed = value.trim();
    if (!trimmed) throw bad(`raise_decision: ${field} 不能为空`);
    return trimmed.slice(0, max);
  }

  /** P3-B：manager 员工必须存在、L2、未归档；否则 403（不泄露具体原因）。 */
  private async loadManager(
    managerEmployeeId: string,
    decisionId: string,
  ): Promise<Employee> {
    if (!this.employees) {
      throw bad("decision.resolve: 员工仓储未装配（内部装配错误）");
    }
    const manager = isUuidShape(managerEmployeeId)
      ? await this.employees.findOne({ where: { id: managerEmployeeId } })
      : null;
    if (!manager || manager.grade !== "L2" || manager.status === "archived") {
      throw managerForbidden(decisionId, managerEmployeeId);
    }
    return manager;
  }

  /** P3-B：按 id 读员工（不存在返回 null，由调用方统一 fail-closed）。 */
  private async loadEmployee(employeeId: string): Promise<Employee | null> {
    if (!this.employees) {
      throw bad("decision.resolve: 员工仓储未装配（内部装配错误）");
    }
    return isUuidShape(employeeId)
      ? this.employees.findOne({ where: { id: employeeId } })
      : null;
  }

  /** 请求体形状校验（不查库）：resolve 兜底路径在调 AI 之前就要守住。 */
  assertResolvable(dto: ResolveEmployeeDecisionDto): void {
    if (typeof dto?.chosen !== "string" || !dto.chosen.trim()) {
      throw bad("decision.resolve: chosen 不能为空");
    }
    if (typeof dto?.rationale !== "string" || !dto.rationale.trim()) {
      throw bad("decision.resolve: rationale 不能为空");
    }
  }

  private validateChoice(
    row: EmployeeDecision,
    dto: ResolveEmployeeDecisionDto,
  ): { chosen: string; rationale: string } {
    const { options } = normalizeDecisionPayload(row.options);
    const chosen = typeof dto?.chosen === "string" ? dto.chosen.trim() : "";
    const rationale =
      typeof dto?.rationale === "string" ? dto.rationale.trim() : "";
    if (!chosen || !options.some((o) => o.key === chosen)) {
      throw bad(
        `decision: chosen 必须是 options[].key 之一（当前 ${chosen || "空"}）`,
      );
    }
    if (!rationale) throw bad("decision: rationale 不能为空");
    return { chosen, rationale: rationale.slice(0, 4000) };
  }

  private encodePayload(
    options: EmployeeDecisionOption[],
    evidence: string[],
  ): EmployeeDecisionOption[] | EmployeeDecisionPayload {
    return evidence.length > 0 ? { v: 1, options, evidence } : options;
  }

  private errText(err: unknown): string {
    return err instanceof Error ? err.message : String(err);
  }

  private async writeAudit(
    action:
      | "decision.raise"
      | "decision.resolve"
      | "decision.override"
      | "decision.escalate",
    row: EmployeeDecision,
    detail: Record<string, unknown>,
    session?: AgentSession,
    overrides: AuditWriteOverrides = {},
  ): Promise<void> {
    // audit_action：D-27 三元组 + P1 S1 的 clone_id / brain_version 桥接列。
    try {
      const principal =
        overrides.principalId ??
        (typeof session?.createdBy === "string" && session.createdBy.trim()
          ? session.createdBy.trim()
          : "agent:employee_chat");
      await this.auditActions.save({
        employeeId: row.employeeId,
        principalId: principal.slice(0, 64),
        capabilityId: action,
        nodeId: null,
        threadId: row.threadId,
        cloneId: row.cloneId,
        brainVersion:
          typeof detail.brainVersion === "string" ? detail.brainVersion : null,
        managerEmployeeId: overrides.managerEmployeeId ?? null,
        humanOwner: null,
        argsHash: createHash("sha256")
          .update(JSON.stringify(detail ?? {}))
          .digest("hex"),
        decision: "allow",
        reasonCode:
          overrides.reasonCode !== undefined
            ? overrides.reasonCode
            : typeof detail.reason === "string"
              ? detail.reason.slice(0, 64)
              : detail.needsHuman === true
                ? "NEEDS_HUMAN"
                : null,
        resultStatus: null,
        approvalId: null,
      });
    } catch (err) {
      this.logger.warn(`audit_action ${action} failed: ${this.errText(err)}`);
    }
    // audit_logs：人类可读的操作流水（含 policy_version 等审计三字段）。
    if (!this.audit) return;
    try {
      await this.audit.log({
        action,
        resource: "employee_decision",
        resourceId: row.id,
        detail: { ...detail, decisionId: row.id, cloneId: row.cloneId ?? null },
      });
    } catch (err) {
      this.logger.warn(`audit_log ${action} failed: ${this.errText(err)}`);
    }
  }
}
