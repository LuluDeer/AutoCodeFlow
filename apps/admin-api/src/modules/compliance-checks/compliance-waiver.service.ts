import { randomUUID } from "node:crypto";
import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import {
  In,
  LessThanOrEqual,
  Repository,
  type FindOptionsWhere,
} from "typeorm";

import { AppError } from "../../common/errors/app-error";
import { ErrorCode } from "../../common/errors/error-codes";
import {
  clampPage,
  clampPageSize,
} from "../../common/utils/pagination-bounds.util";
import { isUniqueViolation } from "../../common/utils/pg-unique-violation.util";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { AuditService } from "../audit/audit.service";
import { UserRole } from "../users/entities/user.entity";
import {
  COMPLIANCE_WAIVER_DECISION_NOTE_MAX,
  COMPLIANCE_WAIVER_REASON_MAX,
} from "./compliance-checks.constants";
import { ComplianceCheckResult } from "./entities/compliance-check-result.entity";
import { ComplianceCheckRun } from "./entities/compliance-check-run.entity";
import {
  ComplianceCheckWaiver,
  type ComplianceWaiverEffectiveStatus,
} from "./entities/compliance-check-waiver.entity";
import type {
  ComplianceWaiverListDto,
  ComplianceWaiverViewDto,
  CreateComplianceWaiverDto,
  DecideComplianceWaiverDto,
  ListComplianceWaiversQueryDto,
} from "./dto/compliance-waiver.dto";

/**
 * W15-3 合规巡检风险接受 / 豁免服务。
 *
 * ## 状态机
 * - `pending` → `approved` / `rejected`（仅 ADMIN，条件写 `status='pending'`）；
 * - `pending` → `cancelled`（申请人或 ADMIN）；
 * - `approved` 且 `expiresAt <= now` 在每次写前 / 读前由条件 UPDATE 收敛为
 *   `expired`，释放 approved 部分唯一索引槽位（同一 result 仅一个 pending 与
 *   一个未过期 approved）。
 * - 读面 `effectiveStatus`：approved 且过期 → expired（双保险，不依赖懒更新）。
 *
 * ## 权限与可见性
 * - 申请：结果所属运行发起人或 ADMIN；结果必须 `passed=false`；有效期必须未来。
 * - 列表：ADMIN 看全部；普通用户只看「自己发起的运行下的单」或「自己申请的单」。
 * - 批准 / 驳回：仅 ADMIN（controller @Roles + service assert 双保险）。
 * - 取消：申请人或 ADMIN。
 *
 * ## 并发与审计
 * 状态流转一律带 `status` 谓词的条件 UPDATE；申请并发由两条部分唯一索引兜底
 * （23505 映射 `COMPLIANCE_WAIVER_ALREADY_ACTIVE`）。审计走 `@Optional()`
 * AuditService，fail-open；detail 只放 id / resultId / status / expiresAt，
 * 不放申请理由原文。
 */
@Injectable()
export class ComplianceWaiverService {
  private readonly logger = new Logger(ComplianceWaiverService.name);

  constructor(
    @InjectRepository(ComplianceCheckWaiver)
    private readonly waivers: Repository<ComplianceCheckWaiver>,
    @InjectRepository(ComplianceCheckResult)
    private readonly results: Repository<ComplianceCheckResult>,
    @InjectRepository(ComplianceCheckRun)
    private readonly runs: Repository<ComplianceCheckRun>,
    @Optional()
    private readonly audit: AuditService | null = null,
  ) {}

  /** 对未通过的巡检结果申请风险接受。 */
  async request(
    user: AuthUser,
    dto: CreateComplianceWaiverDto,
  ): Promise<ComplianceWaiverViewDto> {
    const now = new Date();
    await this.expireStaleApproved(now);

    const reason = this.normalizeReason(dto.reason);
    const expiresAt = this.parseExpiresAt(dto.expiresAt, now);

    const result = await this.results.findOne({
      where: { id: dto.resultId },
    });
    if (!result) {
      throw new AppError(ErrorCode.COMPLIANCE_CHECK_RESULT_NOT_FOUND);
    }
    const run = await this.runs.findOne({ where: { id: result.runId } });
    if (!run) {
      throw new AppError(ErrorCode.COMPLIANCE_CHECK_RUN_NOT_FOUND);
    }
    if (!this.canRequestOnRun(user, run)) {
      throw new AppError(ErrorCode.COMPLIANCE_CHECK_FORBIDDEN);
    }
    if (result.passed !== false) {
      throw new AppError(ErrorCode.COMPLIANCE_WAIVER_RESULT_NOT_FAILED);
    }

    const active = await this.waivers.findOne({
      where: [
        { resultId: result.id, status: "pending" },
        { resultId: result.id, status: "approved" },
      ],
    });
    if (active) {
      throw new AppError(ErrorCode.COMPLIANCE_WAIVER_ALREADY_ACTIVE);
    }

    const entity = this.waivers.create({
      id: randomUUID(),
      resultId: result.id,
      runId: run.id,
      templateId: run.templateId ?? null,
      status: "pending",
      reason,
      requestedByUserId: String(user.id),
      requestedByUsername: user.username,
      decidedByUserId: null,
      decidedByUsername: null,
      decidedAt: null,
      decisionNote: null,
      expiresAt,
    });
    try {
      await this.waivers.insert(entity);
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new AppError(ErrorCode.COMPLIANCE_WAIVER_ALREADY_ACTIVE);
      }
      throw err;
    }

    const saved = await this.waivers.findOneOrFail({
      where: { id: entity.id },
    });
    await this.writeAudit(
      user,
      "compliance_check.waiver_requested",
      saved.id,
      saved,
    );
    return this.toView(saved, result, run, now);
  }

  /** 风险接受单分页列表（ADMIN 全部；普通用户按运行归属 / 申请人可见性过滤）。 */
  async list(
    user: AuthUser,
    query: Partial<ListComplianceWaiversQueryDto> = {},
  ): Promise<ComplianceWaiverListDto> {
    const now = new Date();
    await this.expireStaleApproved(now);
    const page = clampPage(query.page);
    const pageSize = clampPageSize(query.pageSize);

    const base: FindOptionsWhere<ComplianceCheckWaiver> = {};
    if (query.status) base.status = query.status;
    if (query.runId) base.runId = query.runId;

    let where:
      | FindOptionsWhere<ComplianceCheckWaiver>
      | FindOptionsWhere<ComplianceCheckWaiver>[];
    if (user.role === UserRole.ADMIN) {
      where = base;
    } else {
      const uid = String(user.id);
      const started = await this.runs.find({
        where: { startedByUserId: uid },
      });
      const startedIds = started.map((row) => row.id);
      const clauses: FindOptionsWhere<ComplianceCheckWaiver>[] = [
        { ...base, requestedByUserId: uid },
      ];
      if (startedIds.length > 0) {
        if (!query.runId) {
          clauses.push({ ...base, runId: In(startedIds) });
        } else if (startedIds.includes(query.runId)) {
          clauses.push({ ...base, runId: query.runId });
        }
      }
      where = clauses;
    }

    const [rows, total] = await this.waivers.findAndCount({
      where,
      order: { createdAt: "DESC", id: "DESC" },
      skip: (page - 1) * pageSize,
      take: pageSize,
    });

    const resultIds = [...new Set(rows.map((row) => row.resultId))];
    const runIds = [...new Set(rows.map((row) => row.runId))];
    const [results, runs] = await Promise.all([
      resultIds.length > 0
        ? this.results.find({ where: { id: In(resultIds) } })
        : Promise.resolve([] as ComplianceCheckResult[]),
      runIds.length > 0
        ? this.runs.find({ where: { id: In(runIds) } })
        : Promise.resolve([] as ComplianceCheckRun[]),
    ]);
    const resultById = new Map(results.map((row) => [row.id, row]));
    const runById = new Map(runs.map((row) => [row.id, row]));

    return {
      items: rows.map((row) =>
        this.toView(
          row,
          resultById.get(row.resultId) ?? null,
          runById.get(row.runId) ?? null,
          now,
        ),
      ),
      total,
      page,
      pageSize,
      totalPages: Math.ceil(total / pageSize),
    };
  }

  /** ADMIN 批准 pending 单（有效期必须仍晚于当前时间）。 */
  async approve(
    user: AuthUser,
    id: string,
    dto: DecideComplianceWaiverDto = {},
  ): Promise<ComplianceWaiverViewDto> {
    return this.decide(user, id, "approved", dto);
  }

  /** ADMIN 驳回 pending 单。 */
  async reject(
    user: AuthUser,
    id: string,
    dto: DecideComplianceWaiverDto = {},
  ): Promise<ComplianceWaiverViewDto> {
    return this.decide(user, id, "rejected", dto);
  }

  /** 申请人或 ADMIN 取消 pending 单。 */
  async cancel(user: AuthUser, id: string): Promise<ComplianceWaiverViewDto> {
    const now = new Date();
    await this.expireStaleApproved(now);

    const row = await this.waivers.findOne({ where: { id } });
    if (!row) {
      throw new AppError(ErrorCode.COMPLIANCE_WAIVER_NOT_FOUND);
    }
    const uid = String(user.id);
    if (user.role !== UserRole.ADMIN && row.requestedByUserId !== uid) {
      throw new AppError(ErrorCode.COMPLIANCE_CHECK_FORBIDDEN);
    }
    if (row.status !== "pending") {
      throw new AppError(ErrorCode.COMPLIANCE_WAIVER_INVALID_STATE, {
        status: row.status,
      });
    }

    const written = await this.waivers.update(
      { id, status: "pending" },
      { status: "cancelled" },
    );
    if (!written.affected) {
      const current = await this.waivers.findOne({ where: { id } });
      if (!current) {
        throw new AppError(ErrorCode.COMPLIANCE_WAIVER_NOT_FOUND);
      }
      throw new AppError(ErrorCode.COMPLIANCE_WAIVER_INVALID_STATE, {
        status: current.status,
      });
    }

    const saved = await this.waivers.findOneOrFail({ where: { id } });
    await this.writeAudit(
      user,
      "compliance_check.waiver_cancelled",
      saved.id,
      saved,
    );
    return this.viewWithRefs(saved, now);
  }

  // ── 内部工具 ────────────────────────────────────────────────────────────

  private async decide(
    user: AuthUser,
    id: string,
    target: "approved" | "rejected",
    dto: DecideComplianceWaiverDto | undefined,
  ): Promise<ComplianceWaiverViewDto> {
    if (user.role !== UserRole.ADMIN) {
      throw new AppError(ErrorCode.COMPLIANCE_WAIVER_FORBIDDEN);
    }
    const now = new Date();
    await this.expireStaleApproved(now);

    const row = await this.waivers.findOne({ where: { id } });
    if (!row) {
      throw new AppError(ErrorCode.COMPLIANCE_WAIVER_NOT_FOUND);
    }
    this.assertDecidable(row, now);

    const decisionNote = this.normalizeDecisionNote(dto?.decisionNote);
    let affected = 0;
    try {
      const written = await this.waivers.update(
        { id, status: "pending" },
        {
          status: target,
          decidedByUserId: String(user.id),
          decidedByUsername: user.username,
          decidedAt: now,
          decisionNote,
        },
      );
      affected = written.affected ?? 0;
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new AppError(ErrorCode.COMPLIANCE_WAIVER_ALREADY_ACTIVE);
      }
      throw err;
    }
    if (!affected) {
      const current = await this.waivers.findOne({ where: { id } });
      if (!current) {
        throw new AppError(ErrorCode.COMPLIANCE_WAIVER_NOT_FOUND);
      }
      this.throwDecideStateError(current, now);
    }

    const saved = await this.waivers.findOneOrFail({ where: { id } });
    await this.writeAudit(
      user,
      target === "approved"
        ? "compliance_check.waiver_approved"
        : "compliance_check.waiver_rejected",
      saved.id,
      saved,
    );
    return this.viewWithRefs(saved, now);
  }

  private assertDecidable(row: ComplianceCheckWaiver, now: Date): void {
    if (row.status === "expired") {
      throw new AppError(ErrorCode.COMPLIANCE_WAIVER_EXPIRED);
    }
    if (row.status === "approved" && isPast(row.expiresAt, now)) {
      throw new AppError(ErrorCode.COMPLIANCE_WAIVER_EXPIRED);
    }
    if (row.status !== "pending") {
      throw new AppError(ErrorCode.COMPLIANCE_WAIVER_INVALID_STATE, {
        status: row.status,
      });
    }
    if (isPast(row.expiresAt, now)) {
      throw new AppError(ErrorCode.COMPLIANCE_WAIVER_EXPIRED);
    }
  }

  private throwDecideStateError(row: ComplianceCheckWaiver, now: Date): never {
    if (
      row.status === "expired" ||
      (row.status === "approved" && isPast(row.expiresAt, now)) ||
      (row.status === "pending" && isPast(row.expiresAt, now))
    ) {
      throw new AppError(ErrorCode.COMPLIANCE_WAIVER_EXPIRED);
    }
    throw new AppError(ErrorCode.COMPLIANCE_WAIVER_INVALID_STATE, {
      status: row.status,
    });
  }

  /** 写前 / 读前懒过期：释放 approved 部分唯一索引槽位。 */
  private async expireStaleApproved(now: Date): Promise<void> {
    await this.waivers.update(
      { status: "approved", expiresAt: LessThanOrEqual(now) },
      { status: "expired" },
    );
  }

  private canRequestOnRun(user: AuthUser, run: ComplianceCheckRun): boolean {
    if (user.role === UserRole.ADMIN) return true;
    return run.startedByUserId === String(user.id);
  }

  private normalizeReason(raw: string | null | undefined): string {
    const text = (raw ?? "").trim();
    if (!text || text.length > COMPLIANCE_WAIVER_REASON_MAX) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, { detail: "reason" });
    }
    return text;
  }

  private normalizeDecisionNote(raw: string | null | undefined): string | null {
    if (raw === null || raw === undefined) return null;
    const text = raw.trim();
    if (!text) return null;
    if (text.length > COMPLIANCE_WAIVER_DECISION_NOTE_MAX) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: "decisionNote",
      });
    }
    return text;
  }

  private parseExpiresAt(raw: string, now: Date): Date {
    const parsed = new Date(raw ?? "");
    if (Number.isNaN(parsed.getTime())) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, { detail: "expiresAt" });
    }
    if (parsed.getTime() <= now.getTime()) {
      throw new AppError(ErrorCode.COMPLIANCE_WAIVER_EXPIRED);
    }
    return parsed;
  }

  private async viewWithRefs(
    row: ComplianceCheckWaiver,
    now: Date,
  ): Promise<ComplianceWaiverViewDto> {
    const [result, run] = await Promise.all([
      this.results.findOne({ where: { id: row.resultId } }),
      this.runs.findOne({ where: { id: row.runId } }),
    ]);
    return this.toView(row, result, run, now);
  }

  private toView(
    row: ComplianceCheckWaiver,
    result: ComplianceCheckResult | null,
    run: ComplianceCheckRun | null,
    now: Date,
  ): ComplianceWaiverViewDto {
    const expiresAt = toDate(row.expiresAt);
    const effectiveStatus: ComplianceWaiverEffectiveStatus =
      row.status === "approved" && expiresAt.getTime() <= now.getTime()
        ? "expired"
        : row.status;
    return {
      id: row.id,
      resultId: row.resultId,
      runId: row.runId,
      templateId: row.templateId ?? null,
      status: row.status,
      effectiveStatus,
      reason: row.reason,
      requestedByUserId: row.requestedByUserId,
      requestedByUsername: row.requestedByUsername ?? null,
      decidedByUsername: row.decidedByUsername ?? null,
      decidedAt: row.decidedAt ?? null,
      decisionNote: row.decisionNote ?? null,
      expiresAt,
      resultTitle: result?.title ?? null,
      resultSeverity: result?.severity ?? null,
      runStatus: run?.status ?? null,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  private async writeAudit(
    user: AuthUser,
    action: string,
    resourceId: string,
    row: ComplianceCheckWaiver,
  ): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log({
        action,
        resource: "compliance_check_waiver",
        resourceId,
        userId: user.id,
        username: user.username,
        detail: {
          id: row.id,
          resultId: row.resultId,
          status: row.status,
          expiresAt: toDate(row.expiresAt).toISOString(),
        },
      });
    } catch (err) {
      this.logger.warn(
        "audit " + action + " failed (fail-open): " + String(err),
      );
    }
  }
}

function toDate(value: Date | string): Date {
  return value instanceof Date ? value : new Date(value);
}

function isPast(value: Date | string, now: Date): boolean {
  return toDate(value).getTime() <= now.getTime();
}
