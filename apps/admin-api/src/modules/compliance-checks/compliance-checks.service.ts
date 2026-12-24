import { randomUUID } from "node:crypto";
import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { DataSource, Repository, type FindOptionsWhere } from "typeorm";

import {
  clampPage,
  clampPageSize,
} from "../../common/utils/pagination-bounds.util";
import { isUniqueViolation } from "../../common/utils/pg-unique-violation.util";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { AuditService } from "../audit/audit.service";
import { UserRole } from "../users/entities/user.entity";
import {
  COMPLIANCE_CHECK_DESCRIPTION_MAX,
  COMPLIANCE_CHECK_CATEGORY_MAX,
  COMPLIANCE_CHECK_ITEMS_MAX,
  COMPLIANCE_CHECK_ITEM_DESCRIPTION_MAX,
  COMPLIANCE_CHECK_ITEM_KEY_MAX,
  COMPLIANCE_CHECK_ITEM_TITLE_MAX,
  COMPLIANCE_CHECK_NAME_MAX,
  COMPLIANCE_CHECK_SEVERITIES,
  COMPLIANCE_CHECK_STATS_RECENT_LIMIT,
  type ComplianceCheckRunStatus,
  type ComplianceCheckSeverity,
} from "./compliance-checks.constants";
import { ComplianceChecksError } from "./compliance-checks.errors";
import {
  ComplianceCheckTemplate,
  type ComplianceCheckTemplateItem,
} from "./entities/compliance-check-template.entity";
import { ComplianceCheckRun } from "./entities/compliance-check-run.entity";
import { ComplianceCheckResult } from "./entities/compliance-check-result.entity";
import type {
  CreateComplianceCheckTemplateDto,
  ListComplianceCheckTemplatesQueryDto,
  UpdateComplianceCheckTemplateDto,
} from "./dto/compliance-check-template.dto";
import type {
  CreateComplianceCheckRunDto,
  ListComplianceCheckRunsQueryDto,
  PatchComplianceCheckResultDto,
} from "./dto/compliance-check-run.dto";
import type {
  ComplianceCheckResultViewDto,
  ComplianceCheckRunDetailDto,
  ComplianceCheckRunListDto,
  ComplianceCheckRunSummaryDto,
  ComplianceCheckRunViewDto,
  ComplianceCheckTemplateListDto,
  ComplianceCheckTemplateStatsDto,
  ComplianceCheckTemplateViewDto,
} from "./dto/compliance-check-view.dto";

/** 模板检查项入参（DTO 或已落库 jsonb 元素都满足）。 */
interface TemplateItemInput {
  key: string;
  title: string;
  description?: string | null;
  severity: string;
}

/**
 * W7-9 合规巡检服务。
 *
 * ## 边界
 *
 * - **模板**：读面登录即可（ADMIN 可 includeDisabled 看全量，其他用户只看
 *   `enabled = true`；已停用模板按不存在 404）；写面 ADMIN-only（controller
 *   @Roles + service assertAdmin 双保险）。
 * - **运行**：登录用户可发起（模板必须存在且启用），创建运行的同时按模板
 *   `items` 快照生成结果行；可见性 / 写权限 = 发起人或 ADMIN。读越权与不存在
 *   同形 404，写越权显式 403。
 * - **结果填写**：运行必须 `in_progress`（终态 409）；结果项必须属于该运行
 *   （否则 404）。每次提交重算 passedItems / failedItems；全部结果项均非
 *   null 时自动完成（条件 UPDATE `status='in_progress'` → `completed`），
 *   complete 端点可在全部填写后手动收口，重复完成 / 终态写入一律 409。
 * - **删除模板**：历史运行保留 `templateName` 快照，因此模板删除不做引用阻塞。
 *
 * ## 并发与审计
 *
 * 结果填写在事务内先对运行行加 `pessimistic_write` 锁，串行化同一运行的并发
 * 提交；运行状态流转一律走带 `status` 谓词的条件 UPDATE（ADR-026）。
 * 审计走 `@Optional()` AuditService，fail-open（失败只 warn）。
 */
@Injectable()
export class ComplianceChecksService {
  private readonly logger = new Logger(ComplianceChecksService.name);

  constructor(
    @InjectRepository(ComplianceCheckTemplate)
    private readonly templates: Repository<ComplianceCheckTemplate>,
    @InjectRepository(ComplianceCheckRun)
    private readonly runs: Repository<ComplianceCheckRun>,
    @InjectRepository(ComplianceCheckResult)
    private readonly results: Repository<ComplianceCheckResult>,
    private readonly dataSource: DataSource,
    @Optional()
    private readonly audit: AuditService | null = null,
  ) {}

  // ── 模板 ────────────────────────────────────────────────────────────────

  /** 模板列表：非管理员只看启用行；ADMIN 传 includeDisabled=true 看全部。 */
  async listTemplates(
    user: AuthUser,
    query: ListComplianceCheckTemplatesQueryDto = {},
  ): Promise<ComplianceCheckTemplateListDto> {
    const includeDisabled =
      user.role === UserRole.ADMIN && query.includeDisabled === true;
    const where: FindOptionsWhere<ComplianceCheckTemplate> = includeDisabled
      ? {}
      : { enabled: true };
    const rows = await this.templates.find({
      where,
      order: { createdAt: "DESC", id: "DESC" },
    });
    return { items: rows.map((row) => this.toTemplateView(row)) };
  }

  /** 读取模板；非管理员读停用模板与不存在同形 404。 */
  async getTemplate(
    user: AuthUser,
    id: string,
  ): Promise<ComplianceCheckTemplateViewDto> {
    return this.toTemplateView(await this.loadTemplateVisible(user, id));
  }

  /** 新建模板（ADMIN）：name 唯一、items 非空且 key 唯一、severity 白名单。 */
  async createTemplate(
    user: AuthUser,
    dto: CreateComplianceCheckTemplateDto,
  ): Promise<ComplianceCheckTemplateViewDto> {
    this.assertAdmin(user);
    const name = this.requireName(dto.name);
    const items = this.normalizeItems(dto.items);

    const existing = await this.templates.findOne({ where: { name } });
    if (existing) {
      throw new ComplianceChecksError("COMPLIANCE_CHECK_DUPLICATE_TEMPLATE");
    }

    const entity = this.templates.create({
      id: randomUUID(),
      name,
      description: this.normalizeOptionalText(
        dto.description,
        COMPLIANCE_CHECK_DESCRIPTION_MAX,
      ),
      category: this.normalizeOptionalText(
        dto.category,
        COMPLIANCE_CHECK_CATEGORY_MAX,
      ),
      items,
      enabled: dto.enabled ?? true,
      createdByUserId: String(user.id),
    });
    try {
      await this.templates.insert(entity);
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new ComplianceChecksError("COMPLIANCE_CHECK_DUPLICATE_TEMPLATE");
      }
      throw err;
    }
    const saved = await this.templates.findOneOrFail({
      where: { id: entity.id },
    });
    await this.writeAudit(user, "compliance_check.template_create", saved.id, {
      name: saved.name,
      itemCount: saved.items.length,
      enabled: saved.enabled,
    });
    return this.toTemplateView(saved);
  }

  /** 更新模板（ADMIN）：字段级可选；传 items 即整组替换。 */
  async updateTemplate(
    user: AuthUser,
    id: string,
    dto: UpdateComplianceCheckTemplateDto,
  ): Promise<ComplianceCheckTemplateViewDto> {
    this.assertAdmin(user);
    const row = await this.templates.findOne({ where: { id } });
    if (!row) {
      throw new ComplianceChecksError("COMPLIANCE_CHECK_TEMPLATE_NOT_FOUND");
    }

    const patch: Partial<ComplianceCheckTemplate> = {};
    if (dto.name !== undefined) {
      const name = this.requireName(dto.name);
      if (name !== row.name) {
        const duplicate = await this.templates.findOne({ where: { name } });
        if (duplicate && duplicate.id !== id) {
          throw new ComplianceChecksError(
            "COMPLIANCE_CHECK_DUPLICATE_TEMPLATE",
          );
        }
      }
      patch.name = name;
    }
    if (dto.description !== undefined) {
      patch.description = this.normalizeOptionalText(
        dto.description,
        COMPLIANCE_CHECK_DESCRIPTION_MAX,
      );
    }
    if (dto.category !== undefined) {
      patch.category = this.normalizeOptionalText(
        dto.category,
        COMPLIANCE_CHECK_CATEGORY_MAX,
      );
    }
    if (dto.items !== undefined) {
      patch.items = this.normalizeItems(dto.items);
    }
    if (dto.enabled !== undefined) patch.enabled = dto.enabled;

    if (Object.keys(patch).length > 0) {
      // 模板没有状态机列；带上旧 name 作为多键条件（避免单键 update），
      // 并发编辑被抢先时重读一次当前行再写，语义仍是「后写生效」。
      try {
        const written = await this.templates.update(
          { id, name: row.name },
          patch,
        );
        if (!written.affected) {
          const current = await this.templates.findOne({ where: { id } });
          if (!current) {
            throw new ComplianceChecksError(
              "COMPLIANCE_CHECK_TEMPLATE_NOT_FOUND",
            );
          }
          await this.templates.update({ id, name: current.name }, patch);
        }
      } catch (err) {
        if (isUniqueViolation(err)) {
          throw new ComplianceChecksError(
            "COMPLIANCE_CHECK_DUPLICATE_TEMPLATE",
          );
        }
        throw err;
      }
    }

    const saved = await this.templates.findOneOrFail({ where: { id } });
    await this.writeAudit(user, "compliance_check.template_update", id, {
      fields: Object.keys(patch),
    });
    return this.toTemplateView(saved);
  }

  /**
   * 删除模板（ADMIN）：历史运行保留 templateName 快照，因此不做引用阻塞。
   * 模板行直接删除，后续统计 / 读取模板返回 404，但已有运行仍可查看与填写。
   */
  async removeTemplate(user: AuthUser, id: string): Promise<void> {
    this.assertAdmin(user);
    const row = await this.templates.findOne({ where: { id } });
    if (!row) {
      throw new ComplianceChecksError("COMPLIANCE_CHECK_TEMPLATE_NOT_FOUND");
    }
    await this.templates.delete({ id: row.id });
    await this.writeAudit(user, "compliance_check.template_delete", id, {
      name: row.name,
    });
  }

  /** 模板统计：最近 20 次已完成运行的通过率 + 累计运行数 + 最近一次结果。 */
  async getTemplateStats(
    user: AuthUser,
    id: string,
  ): Promise<ComplianceCheckTemplateStatsDto> {
    await this.loadTemplateVisible(user, id);

    const [totalRuns, completedRuns, recentRows, lastRow] = await Promise.all([
      this.runs.count({ where: { templateId: id } }),
      this.runs.count({ where: { templateId: id, status: "completed" } }),
      this.runs.find({
        where: { templateId: id, status: "completed" },
        order: { completedAt: "DESC", createdAt: "DESC" },
        take: COMPLIANCE_CHECK_STATS_RECENT_LIMIT,
      }),
      this.runs.findOne({
        where: { templateId: id },
        order: { createdAt: "DESC", startedAt: "DESC" },
      }),
    ]);

    return {
      templateId: id,
      totalRuns,
      completedRuns,
      recentRuns: recentRows.map((row) => this.toRunSummary(row)),
      lastRun: lastRow ? this.toRunSummary(lastRow) : null,
    };
  }

  // ── 巡检运行 ────────────────────────────────────────────────────────────

  /** 运行列表（分页）：ADMIN 看全部，其他用户只看自己发起的；可状态 / 模板过滤。 */
  async listRuns(
    user: AuthUser,
    query: Partial<ListComplianceCheckRunsQueryDto> = {},
  ): Promise<ComplianceCheckRunListDto> {
    const page = clampPage(query.page);
    const pageSize = clampPageSize(query.pageSize);

    const base: FindOptionsWhere<ComplianceCheckRun> = {};
    if (query.status) base.status = query.status;
    if (query.templateId) base.templateId = query.templateId;

    const where: FindOptionsWhere<ComplianceCheckRun> =
      user.role === UserRole.ADMIN
        ? base
        : { ...base, startedByUserId: String(user.id) };

    const [rows, total] = await this.runs.findAndCount({
      where,
      order: { createdAt: "DESC", id: "DESC" },
      skip: (page - 1) * pageSize,
      take: pageSize,
    });

    return {
      items: rows.map((row) => this.toRunView(row)),
      total,
      page,
      pageSize,
      totalPages: Math.ceil(total / pageSize),
    };
  }

  /**
   * 按模板发起一次巡检：模板必须存在且启用；事务内创建运行 + 按 items 快照
   * 生成结果行（passed 初始 null），totalItems = items.length。
   */
  async startRun(
    user: AuthUser,
    dto: CreateComplianceCheckRunDto,
  ): Promise<ComplianceCheckRunDetailDto> {
    const template = await this.templates.findOne({
      where: { id: dto.templateId },
    });
    if (!template) {
      throw new ComplianceChecksError("COMPLIANCE_CHECK_TEMPLATE_NOT_FOUND");
    }
    if (!template.enabled) {
      throw new ComplianceChecksError("COMPLIANCE_CHECK_TEMPLATE_DISABLED");
    }
    const items = this.normalizeItems(template.items ?? []);

    const now = new Date();
    const runId = randomUUID();
    const started = await this.dataSource.transaction(async (manager) => {
      const runRepo = manager.getRepository(ComplianceCheckRun);
      const resultRepo = manager.getRepository(ComplianceCheckResult);

      const runEntity = runRepo.create({
        id: runId,
        templateId: template.id,
        templateName: template.name,
        status: "in_progress" as ComplianceCheckRunStatus,
        totalItems: items.length,
        passedItems: 0,
        failedItems: 0,
        startedByUserId: String(user.id),
        startedAt: now,
        completedAt: null,
      });
      await runRepo.insert(runEntity);

      const resultEntities = items.map((item) =>
        resultRepo.create({
          id: randomUUID(),
          runId,
          itemKey: item.key,
          title: item.title,
          description: item.description,
          severity: item.severity,
          passed: null,
          note: null,
          evidence: null,
          checkedByUserId: null,
          checkedAt: null,
        }),
      );
      if (resultEntities.length > 0) {
        await resultRepo.insert(resultEntities);
      }

      const run = await runRepo.findOneOrFail({ where: { id: runId } });
      const results = await resultRepo.find({
        where: { runId },
        order: { itemKey: "ASC" },
      });
      return { run, results };
    });

    await this.writeAudit(user, "compliance_check.run_start", started.run.id, {
      templateId: template.id,
      templateName: template.name,
      totalItems: items.length,
    });
    return this.toRunDetail(started.run, started.results);
  }

  /** 运行详情：发起人或 ADMIN 可见，其余与不存在同形 404。 */
  async getRun(
    user: AuthUser,
    id: string,
  ): Promise<ComplianceCheckRunDetailDto> {
    const run = await this.runs.findOne({ where: { id } });
    if (!run || !this.isRunViewable(user, run)) {
      throw new ComplianceChecksError("COMPLIANCE_CHECK_RUN_NOT_FOUND");
    }
    const results = await this.results.find({
      where: { runId: id },
      order: { itemKey: "ASC" },
    });
    return this.toRunDetail(run, results);
  }

  /**
   * 提交单项巡检结果。
   *
   * 事务内对运行行加写锁，串行化同一运行的并发填写；运行必须 in_progress，
   * 结果项必须属于该运行；更新后重算 passed/failed 计数，若所有结果项均已
   * 填写（passed 非 null）则自动条件 UPDATE 为 completed + completedAt。
   */
  async patchResult(
    user: AuthUser,
    runId: string,
    resultId: string,
    dto: PatchComplianceCheckResultDto,
  ): Promise<ComplianceCheckRunDetailDto> {
    const outcome = await this.dataSource.transaction(async (manager) => {
      const runRepo = manager.getRepository(ComplianceCheckRun);
      const resultRepo = manager.getRepository(ComplianceCheckResult);

      const run = await runRepo.findOne({
        where: { id: runId },
        lock: { mode: "pessimistic_write" },
      });
      if (!run) {
        throw new ComplianceChecksError("COMPLIANCE_CHECK_RUN_NOT_FOUND");
      }
      this.assertRunWritable(user, run);
      if (run.status !== "in_progress") {
        throw new ComplianceChecksError("COMPLIANCE_CHECK_INVALID_STATE", {
          status: run.status,
        });
      }

      const result = await resultRepo.findOne({ where: { id: resultId } });
      if (!result || result.runId !== runId) {
        throw new ComplianceChecksError("COMPLIANCE_CHECK_RESULT_NOT_FOUND");
      }

      const patch: Partial<ComplianceCheckResult> = {
        passed: dto.passed,
        checkedByUserId: String(user.id),
        checkedAt: new Date(),
      };
      if (dto.note !== undefined) {
        patch.note = this.normalizeOptionalText(dto.note);
      }
      if (dto.evidence !== undefined) {
        patch.evidence = this.normalizeOptionalText(dto.evidence);
      }
      // 多键条件（id + runId）避免单键 update；结果行本身无状态机列。
      await resultRepo.update({ id: result.id, runId }, patch);

      const results = await resultRepo.find({
        where: { runId },
        order: { itemKey: "ASC" },
      });
      const passedItems = results.filter((row) => row.passed === true).length;
      const failedItems = results.filter((row) => row.passed === false).length;
      const unfilled = results.filter(
        (row) => row.passed === null || row.passed === undefined,
      ).length;
      const allFilled = results.length > 0 && unfilled === 0;

      const runPatch: Partial<ComplianceCheckRun> = {
        totalItems: results.length,
        passedItems,
        failedItems,
      };
      if (allFilled) {
        runPatch.status = "completed";
        runPatch.completedAt = new Date();
      }
      const written = await runRepo.update(
        { id: runId, status: "in_progress" },
        runPatch,
      );
      if (!written.affected) {
        throw new ComplianceChecksError("COMPLIANCE_CHECK_INVALID_STATE", {
          status: run.status,
        });
      }

      const savedRun = await runRepo.findOneOrFail({ where: { id: runId } });
      return { run: savedRun, results, completedNow: allFilled };
    });

    await this.writeAudit(
      user,
      "compliance_check.result_update",
      outcome.run.id,
      {
        runId: outcome.run.id,
        resultId,
        passed: dto.passed,
        completed: outcome.completedNow,
      },
    );
    if (outcome.completedNow) {
      await this.writeAudit(
        user,
        "compliance_check.run_complete",
        outcome.run.id,
        {
          runId: outcome.run.id,
          auto: true,
          passedItems: outcome.run.passedItems,
          failedItems: outcome.run.failedItems,
          totalItems: outcome.run.totalItems,
        },
      );
    }
    return this.toRunDetail(outcome.run, outcome.results);
  }

  /**
   * 手动完成巡检（发起人或 ADMIN）：要求所有结果项均已填写，否则 409；
   * 条件 UPDATE in_progress → completed，重复完成 / 终态同样 409。
   */
  async completeRun(
    user: AuthUser,
    id: string,
  ): Promise<ComplianceCheckRunDetailDto> {
    const run = await this.runs.findOne({ where: { id } });
    if (!run) {
      throw new ComplianceChecksError("COMPLIANCE_CHECK_RUN_NOT_FOUND");
    }
    this.assertRunWritable(user, run);
    if (run.status !== "in_progress") {
      throw new ComplianceChecksError("COMPLIANCE_CHECK_INVALID_STATE", {
        status: run.status,
      });
    }

    const results = await this.results.find({
      where: { runId: id },
      order: { itemKey: "ASC" },
    });
    const unfilled = results.filter(
      (row) => row.passed === null || row.passed === undefined,
    ).length;
    if (results.length === 0 || unfilled > 0) {
      throw new ComplianceChecksError("COMPLIANCE_CHECK_INVALID_STATE", {
        status: run.status,
      });
    }

    const passedItems = results.filter((row) => row.passed === true).length;
    const failedItems = results.filter((row) => row.passed === false).length;
    const written = await this.runs.update(
      { id, status: "in_progress" },
      {
        status: "completed",
        completedAt: new Date(),
        totalItems: results.length,
        passedItems,
        failedItems,
      },
    );
    if (!written.affected) {
      throw new ComplianceChecksError("COMPLIANCE_CHECK_INVALID_STATE", {
        status: run.status,
      });
    }

    const saved = await this.runs.findOneOrFail({ where: { id } });
    await this.writeAudit(user, "compliance_check.run_complete", id, {
      runId: id,
      auto: false,
      passedItems,
      failedItems,
      totalItems: results.length,
    });
    return this.toRunDetail(saved, results);
  }

  // ── 内部工具 ────────────────────────────────────────────────────────────

  private async loadTemplateVisible(
    user: AuthUser,
    id: string,
  ): Promise<ComplianceCheckTemplate> {
    const row = await this.templates.findOne({ where: { id } });
    if (!row) {
      throw new ComplianceChecksError("COMPLIANCE_CHECK_TEMPLATE_NOT_FOUND");
    }
    if (user.role !== UserRole.ADMIN && !row.enabled) {
      // 非管理员读停用模板：与不存在同形，不泄露存在性。
      throw new ComplianceChecksError("COMPLIANCE_CHECK_TEMPLATE_NOT_FOUND");
    }
    return row;
  }

  private assertAdmin(user: AuthUser): void {
    if (user.role !== UserRole.ADMIN) {
      throw new ComplianceChecksError("COMPLIANCE_CHECK_FORBIDDEN");
    }
  }

  private isRunViewable(user: AuthUser, run: ComplianceCheckRun): boolean {
    if (user.role === UserRole.ADMIN) return true;
    return run.startedByUserId === String(user.id);
  }

  private assertRunWritable(user: AuthUser, run: ComplianceCheckRun): void {
    if (user.role === UserRole.ADMIN) return;
    if (run.startedByUserId === String(user.id)) return;
    throw new ComplianceChecksError("COMPLIANCE_CHECK_FORBIDDEN");
  }

  private requireName(raw: string): string {
    const name = (raw ?? "").trim();
    if (!name || name.length > COMPLIANCE_CHECK_NAME_MAX) {
      throw new ComplianceChecksError("COMPLIANCE_CHECK_INVALID_TEMPLATE");
    }
    return name;
  }

  private normalizeOptionalText(
    raw: string | null | undefined,
    maxLength?: number,
  ): string | null {
    if (raw === null || raw === undefined) return null;
    const text = raw.trim();
    if (!text) return null;
    if (maxLength !== undefined && text.length > maxLength) {
      throw new ComplianceChecksError("COMPLIANCE_CHECK_INVALID_TEMPLATE");
    }
    return text;
  }

  /**
   * 模板检查项规范化：非空 / 上限、key 唯一、severity 白名单。
   * 任一项不合法统一抛 COMPLIANCE_CHECK_INVALID_TEMPLATE（400）。
   */
  private normalizeItems(
    raw: ReadonlyArray<TemplateItemInput> | null | undefined,
  ): ComplianceCheckTemplateItem[] {
    if (!Array.isArray(raw) || raw.length === 0) {
      throw new ComplianceChecksError("COMPLIANCE_CHECK_INVALID_TEMPLATE");
    }
    if (raw.length > COMPLIANCE_CHECK_ITEMS_MAX) {
      throw new ComplianceChecksError("COMPLIANCE_CHECK_INVALID_TEMPLATE");
    }

    const seen = new Set<string>();
    const out: ComplianceCheckTemplateItem[] = [];
    for (const item of raw) {
      if (
        !item ||
        typeof item.key !== "string" ||
        typeof item.title !== "string"
      ) {
        throw new ComplianceChecksError("COMPLIANCE_CHECK_INVALID_TEMPLATE");
      }
      if (typeof item.severity !== "string") {
        throw new ComplianceChecksError("COMPLIANCE_CHECK_INVALID_TEMPLATE");
      }
      const key = item.key.trim();
      const title = item.title.trim();
      const severity = item.severity.trim();
      if (
        !key ||
        !title ||
        key.length > COMPLIANCE_CHECK_ITEM_KEY_MAX ||
        title.length > COMPLIANCE_CHECK_ITEM_TITLE_MAX
      ) {
        throw new ComplianceChecksError("COMPLIANCE_CHECK_INVALID_TEMPLATE");
      }
      if (
        !(COMPLIANCE_CHECK_SEVERITIES as readonly string[]).includes(severity)
      ) {
        throw new ComplianceChecksError("COMPLIANCE_CHECK_INVALID_TEMPLATE");
      }
      if (seen.has(key)) {
        throw new ComplianceChecksError("COMPLIANCE_CHECK_INVALID_TEMPLATE");
      }
      seen.add(key);

      let description: string | null = null;
      if (item.description !== undefined && item.description !== null) {
        if (typeof item.description !== "string") {
          throw new ComplianceChecksError("COMPLIANCE_CHECK_INVALID_TEMPLATE");
        }
        const text = item.description.trim();
        if (text.length > COMPLIANCE_CHECK_ITEM_DESCRIPTION_MAX) {
          throw new ComplianceChecksError("COMPLIANCE_CHECK_INVALID_TEMPLATE");
        }
        description = text || null;
      }

      out.push({
        key,
        title,
        description,
        severity: severity as ComplianceCheckSeverity,
      });
    }
    return out;
  }

  private computePassRate(passedItems: number, totalItems: number): number {
    if (!Number.isFinite(totalItems) || totalItems <= 0) return 0;
    if (!Number.isFinite(passedItems)) return 0;
    return Math.round((passedItems / totalItems) * 10000) / 100;
  }

  private toTemplateView(
    row: ComplianceCheckTemplate,
  ): ComplianceCheckTemplateViewDto {
    return {
      id: row.id,
      name: row.name,
      description: row.description ?? null,
      category: row.category ?? null,
      items: (row.items ?? []).map((item) => ({
        key: item.key,
        title: item.title,
        description: item.description ?? null,
        severity: item.severity,
      })),
      enabled: row.enabled,
      createdByUserId: row.createdByUserId,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  private toRunView(row: ComplianceCheckRun): ComplianceCheckRunViewDto {
    return {
      id: row.id,
      templateId: row.templateId,
      templateName: row.templateName,
      status: row.status,
      totalItems: row.totalItems,
      passedItems: row.passedItems,
      failedItems: row.failedItems,
      startedByUserId: row.startedByUserId,
      startedAt: row.startedAt,
      completedAt: row.completedAt ?? null,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  private toResultView(
    row: ComplianceCheckResult,
  ): ComplianceCheckResultViewDto {
    return {
      id: row.id,
      runId: row.runId,
      itemKey: row.itemKey,
      title: row.title,
      description: row.description ?? null,
      severity: row.severity,
      passed: row.passed ?? null,
      note: row.note ?? null,
      evidence: row.evidence ?? null,
      checkedByUserId: row.checkedByUserId ?? null,
      checkedAt: row.checkedAt ?? null,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  private toRunDetail(
    run: ComplianceCheckRun,
    results: ComplianceCheckResult[],
  ): ComplianceCheckRunDetailDto {
    return {
      ...this.toRunView(run),
      results: results.map((row) => this.toResultView(row)),
    };
  }

  private toRunSummary(row: ComplianceCheckRun): ComplianceCheckRunSummaryDto {
    return {
      runId: row.id,
      status: row.status,
      startedAt: row.startedAt,
      completedAt: row.completedAt ?? null,
      passedItems: row.passedItems,
      failedItems: row.failedItems,
      totalItems: row.totalItems,
      passRate: this.computePassRate(row.passedItems, row.totalItems),
    };
  }

  private async writeAudit(
    user: AuthUser,
    action: string,
    resourceId: string,
    detail: Record<string, unknown>,
  ): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log({
        action,
        resource: "compliance_check",
        resourceId,
        userId: user.id,
        username: user.username,
        detail,
      });
    } catch (err) {
      this.logger.warn(
        "audit " + action + " failed (fail-open): " + String(err),
      );
    }
  }
}
