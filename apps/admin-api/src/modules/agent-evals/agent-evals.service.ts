import { randomUUID } from "node:crypto";
import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { DataSource, In, Repository, type FindOptionsWhere } from "typeorm";

import { AppError } from "../../common/errors/app-error";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import {
  clampPage,
  clampPageSize,
} from "../../common/utils/pagination-bounds.util";
import { isUniqueViolation } from "../../common/utils/pg-unique-violation.util";
import { AuditService } from "../audit/audit.service";
import { UserRole } from "../users/entities/user.entity";
import { EvalCase } from "./entities/eval-case.entity";
import { EvalCaseResult } from "./entities/eval-case-result.entity";
import { EvalDataset } from "./entities/eval-dataset.entity";
import { EvalJudgeResult } from "./entities/eval-judge-result.entity";
import { EvalRun } from "./entities/eval-run.entity";
import { AgentEvalsError } from "./agent-evals.errors";
import { EvalJudgeService } from "./eval-judge.service";
import {
  buildFailureTaxonomyReport,
  EVAL_FAILURE_TAXONOMY_CATALOG,
  extractExpectedToolsFromRubric,
  type EvalTaxonomySourceItem,
} from "./eval-failure-taxonomy.util";
import type {
  EvalFailureTaxonomyCatalogDto,
  EvalRunFailureTaxonomyDto,
} from "./dto/eval-taxonomy-harvester.dto";
import type {
  CreateEvalDatasetDto,
  ListEvalDatasetsQueryDto,
  UpdateEvalDatasetDto,
} from "./dto/eval-dataset.dto";
import type { CreateEvalCaseDto, UpdateEvalCaseDto } from "./dto/eval-case.dto";
import type {
  CreateEvalRunDto,
  EvalDatasetStatsQueryDto,
  ListEvalRunsQueryDto,
  SubmitEvalResultDto,
} from "./dto/eval-run.dto";
import type {
  EvalCaseListDto,
  EvalCaseResultViewDto,
  EvalCaseViewDto,
  EvalDatasetListDto,
  EvalDatasetStatsDto,
  EvalDatasetViewDto,
  EvalRunDetailDto,
  EvalRunListDto,
  EvalRunViewDto,
} from "./dto/eval-view.dto";

/** 趋势统计默认返回的最近已完成运行数。 */
const DEFAULT_STATS_LIMIT = 20;
const MAX_STATS_LIMIT = 100;

/** 运行结果聚合（加权口径）。 */
interface RunAggregate {
  settledCases: number;
  passedCases: number;
  failedCases: number;
  passRate: number | null;
}

/**
 * 数字员工评测集与回归运行服务（W7-4）。
 *
 * ## 可见性与写权限
 * - `scope='team'` 评测集对所有登录用户可见/可读；
 * - `scope='private'` 评测集仅创建者与 ADMIN 可见/可读；
 * - 写操作（改 / 删评测集、维护用例、发起运行）限评测集创建者或 ADMIN；
 * - 运行结果提交 / 取消限运行创建者或 ADMIN；
 * - 不可见一律 404（不泄露存在性）；可见但无权写给 403。
 *
 * ## 运行与聚合
 * - 发起运行要求评测集至少有一条用例，否则 400 `AGENT_EVAL_EMPTY_DATASET`；
 * - 创建运行时把全部用例快照进 `eval_case_results`，之后用例改动不影响历史；
 * - 人工提交结果（manual 模式）后按权重重算：
 *   `passRate = 已结算 passed 权重和 / 已结算权重和 × 100`，保留两位小数；
 * - 全部结果结算后条件 UPDATE 运行 `running → completed` 并写 `completedAt`；
 * - 运行终态（completed / cancelled）不可再提交结果或重复取消（409）。
 * - 状态写入均使用带状态谓词的 `update`（ADR-026）；提交结果在事务内对运行行
 *   加写锁，避免并发提交/取消产生重复完成或丢失聚合。
 */
@Injectable()
export class AgentEvalsService {
  private readonly logger = new Logger(AgentEvalsService.name);

  constructor(
    @InjectRepository(EvalDataset)
    private readonly datasets: Repository<EvalDataset>,
    @InjectRepository(EvalCase)
    private readonly cases: Repository<EvalCase>,
    @InjectRepository(EvalRun)
    private readonly runs: Repository<EvalRun>,
    @InjectRepository(EvalCaseResult)
    private readonly results: Repository<EvalCaseResult>,
    private readonly dataSource: DataSource,
    @Optional()
    private readonly audit: AuditService | null = null,
    @Optional()
    private readonly evalJudge: EvalJudgeService | null = null,
    @Optional()
    @InjectRepository(EvalJudgeResult)
    private readonly judgeResults: Repository<EvalJudgeResult> | null = null,
  ) {}

  // ── 评测集 ────────────────────────────────────────────────────────────

  /** 分页列出可见评测集（team 全可见 + private 仅创建者/ADMIN）。 */
  async listDatasets(
    user: AuthUser,
    query: ListEvalDatasetsQueryDto,
  ): Promise<EvalDatasetListDto> {
    const page = clampPage(query.page);
    const pageSize = clampPageSize(query.pageSize);
    const uid = String(user.id);
    const isAdmin = user.role === UserRole.ADMIN;

    let where: FindOptionsWhere<EvalDataset> | FindOptionsWhere<EvalDataset>[];
    if (isAdmin) {
      where = query.scope ? { scope: query.scope } : {};
    } else if (query.scope === "private") {
      where = { scope: "private", createdByUserId: uid };
    } else if (query.scope === "team") {
      where = { scope: "team" };
    } else {
      where = [{ scope: "team" }, { createdByUserId: uid }];
    }

    const [rows, total] = await this.datasets.findAndCount({
      where,
      order: { updatedAt: "DESC", id: "DESC" },
      skip: (page - 1) * pageSize,
      take: pageSize,
    });
    const items = await Promise.all(rows.map((row) => this.toDatasetView(row)));
    return {
      items,
      total,
      page,
      pageSize,
      totalPages: Math.ceil(total / pageSize),
    };
  }

  /** 读取可见评测集详情（含用例数与最近运行摘要）。 */
  async getDataset(user: AuthUser, id: string): Promise<EvalDatasetViewDto> {
    const row = await this.loadVisibleDataset(user, id);
    return this.toDatasetView(row);
  }

  /** 新建评测集（名称全局唯一；默认 team 可见）。 */
  async createDataset(
    user: AuthUser,
    dto: CreateEvalDatasetDto,
  ): Promise<EvalDatasetViewDto> {
    const uid = String(user.id);
    const name = this.requireText(dto.name);
    const existing = await this.datasets.findOne({ where: { name } });
    if (existing) {
      throw new AgentEvalsError("AGENT_EVAL_DUPLICATE_NAME");
    }

    const now = new Date();
    const row = this.datasets.create({
      id: randomUUID(),
      name,
      description: this.normalizeOptionalText(dto.description),
      scope: dto.scope ?? "team",
      createdByUserId: uid,
      createdAt: now,
      updatedAt: now,
    });
    try {
      await this.datasets.insert(row);
    } catch (err: unknown) {
      if (isUniqueViolation(err)) {
        throw new AgentEvalsError("AGENT_EVAL_DUPLICATE_NAME");
      }
      throw err;
    }
    const saved =
      (await this.datasets.findOne({ where: { id: row.id } })) ?? row;
    await this.writeAudit(user, "agent_eval.dataset_create", saved.id, {
      name: saved.name,
      scope: saved.scope,
    });
    return this.buildDatasetView(saved, 0, null);
  }

  /** 更新评测集（创建者或 ADMIN；名称唯一约束冲突 409）。 */
  async updateDataset(
    user: AuthUser,
    id: string,
    dto: UpdateEvalDatasetDto,
  ): Promise<EvalDatasetViewDto> {
    const row = await this.loadVisibleDataset(user, id);
    this.assertManageable(user, row);

    const patch: Partial<EvalDataset> = {};
    if (dto.name !== undefined) {
      const name = this.requireText(dto.name);
      if (name !== row.name) {
        const duplicate = await this.datasets.findOne({ where: { name } });
        if (duplicate && duplicate.id !== row.id) {
          throw new AgentEvalsError("AGENT_EVAL_DUPLICATE_NAME");
        }
        patch.name = name;
      }
    }
    if (dto.description !== undefined) {
      patch.description = this.normalizeOptionalText(dto.description);
    }
    if (dto.scope !== undefined) patch.scope = dto.scope;

    if (Object.keys(patch).length > 0) {
      patch.updatedAt = new Date();
      try {
        await this.datasets.update(
          { id: row.id, createdByUserId: row.createdByUserId },
          patch,
        );
      } catch (err: unknown) {
        if (isUniqueViolation(err)) {
          throw new AgentEvalsError("AGENT_EVAL_DUPLICATE_NAME");
        }
        throw err;
      }
    }
    const updated = (await this.datasets.findOne({
      where: { id: row.id },
    })) ?? {
      ...row,
      ...patch,
    };
    await this.writeAudit(user, "agent_eval.dataset_update", updated.id, {
      fields: Object.keys(dto),
      name: updated.name,
      scope: updated.scope,
    });
    return this.toDatasetView(updated);
  }

  /** 删除评测集（创建者或 ADMIN）：事务内级联删结果 / 运行 / 用例 / 评测集。 */
  async removeDataset(user: AuthUser, id: string): Promise<void> {
    const row = await this.loadVisibleDataset(user, id);
    this.assertManageable(user, row);

    await this.dataSource.transaction(async (manager) => {
      const runRepo = manager.getRepository(EvalRun);
      const resultRepo = manager.getRepository(EvalCaseResult);
      const caseRepo = manager.getRepository(EvalCase);
      const datasetRepo = manager.getRepository(EvalDataset);
      const runRows = await runRepo.find({ where: { datasetId: row.id } });
      const runIds = runRows.map((item) => item.id);
      if (runIds.length > 0) {
        await resultRepo.delete({ runId: In(runIds) });
      }
      await runRepo.delete({ datasetId: row.id });
      await caseRepo.delete({ datasetId: row.id });
      await datasetRepo.delete({ id: row.id });
    });
    await this.writeAudit(user, "agent_eval.dataset_delete", row.id, {
      name: row.name,
    });
  }

  // ── 评测用例 ──────────────────────────────────────────────────────────

  /** 列出评测集下的全部用例（按 orderIndex 升序）。 */
  async listCases(user: AuthUser, datasetId: string): Promise<EvalCaseListDto> {
    const dataset = await this.loadVisibleDataset(user, datasetId);
    const rows = await this.cases.find({
      where: { datasetId: dataset.id },
      order: { orderIndex: "ASC", createdAt: "ASC", id: "ASC" },
    });
    return {
      items: rows.map((row) => this.toCaseView(row)),
      total: rows.length,
    };
  }

  /** 新建用例（评测集创建者或 ADMIN；orderIndex 缺省追加到末尾）。 */
  async createCase(
    user: AuthUser,
    datasetId: string,
    dto: CreateEvalCaseDto,
  ): Promise<EvalCaseViewDto> {
    const dataset = await this.loadVisibleDataset(user, datasetId);
    this.assertManageable(user, dataset);

    let orderIndex = dto.orderIndex;
    if (orderIndex === undefined) {
      const last = await this.cases.findOne({
        where: { datasetId: dataset.id },
        order: { orderIndex: "DESC", createdAt: "DESC", id: "DESC" },
      });
      orderIndex = last ? last.orderIndex + 1 : 0;
    }

    const now = new Date();
    const row = this.cases.create({
      id: randomUUID(),
      datasetId: dataset.id,
      input: this.requireText(dto.input),
      expectedOutput: this.normalizeOptionalText(dto.expectedOutput),
      rubric: this.normalizeOptionalText(dto.rubric),
      weight: dto.weight ?? 1,
      orderIndex,
      createdAt: now,
      updatedAt: now,
    });
    await this.cases.insert(row);
    const saved = (await this.cases.findOne({ where: { id: row.id } })) ?? row;
    await this.writeAudit(user, "agent_eval.case_create", saved.id, {
      datasetId: dataset.id,
      orderIndex: saved.orderIndex,
      weight: saved.weight,
    });
    return this.toCaseView(saved);
  }

  /** 更新用例（所属评测集创建者或 ADMIN）。 */
  async updateCase(
    user: AuthUser,
    caseId: string,
    dto: UpdateEvalCaseDto,
  ): Promise<EvalCaseViewDto> {
    const { row, dataset } = await this.loadVisibleCase(user, caseId);
    this.assertManageable(user, dataset);

    const patch: Partial<EvalCase> = {};
    if (dto.input !== undefined) patch.input = this.requireText(dto.input);
    if (dto.expectedOutput !== undefined) {
      patch.expectedOutput = this.normalizeOptionalText(dto.expectedOutput);
    }
    if (dto.rubric !== undefined) {
      patch.rubric = this.normalizeOptionalText(dto.rubric);
    }
    if (dto.weight !== undefined) patch.weight = dto.weight;
    if (dto.orderIndex !== undefined) patch.orderIndex = dto.orderIndex;

    if (Object.keys(patch).length > 0) {
      patch.updatedAt = new Date();
      await this.cases.update({ id: row.id, datasetId: row.datasetId }, patch);
    }
    const updated = (await this.cases.findOne({ where: { id: row.id } })) ?? {
      ...row,
      ...patch,
    };
    await this.writeAudit(user, "agent_eval.case_update", updated.id, {
      datasetId: updated.datasetId,
      fields: Object.keys(dto),
    });
    return this.toCaseView(updated);
  }

  /** 删除用例（所属评测集创建者或 ADMIN）；历史运行快照不受影响。 */
  async removeCase(user: AuthUser, caseId: string): Promise<void> {
    const { row, dataset } = await this.loadVisibleCase(user, caseId);
    this.assertManageable(user, dataset);
    await this.cases.delete({ id: row.id, datasetId: row.datasetId });
    await this.writeAudit(user, "agent_eval.case_delete", row.id, {
      datasetId: row.datasetId,
    });
  }

  // ── 评测运行 ──────────────────────────────────────────────────────────

  /**
   * 发起评测运行（评测集创建者或 ADMIN）。
   *
   * 空评测集 400 `AGENT_EVAL_EMPTY_DATASET`；事务内插入运行与全部用例快照
   * 结果行，返回运行详情（含结果列表）。
   */
  async createRun(
    user: AuthUser,
    datasetId: string,
    dto: CreateEvalRunDto,
  ): Promise<EvalRunDetailDto> {
    const dataset = await this.loadVisibleDataset(user, datasetId);
    this.assertManageable(user, dataset);

    const caseRows = await this.cases.find({
      where: { datasetId: dataset.id },
      order: { orderIndex: "ASC", createdAt: "ASC", id: "ASC" },
    });
    if (caseRows.length === 0) {
      throw new AgentEvalsError("AGENT_EVAL_EMPTY_DATASET");
    }

    const uid = String(user.id);
    const now = new Date();
    const runId = randomUUID();
    const run = this.runs.create({
      id: runId,
      datasetId: dataset.id,
      status: "running",
      mode: "manual",
      totalCases: caseRows.length,
      settledCases: 0,
      passedCases: 0,
      failedCases: 0,
      passRate: null,
      note: this.normalizeOptionalText(dto.note),
      createdByUserId: uid,
      startedAt: now,
      completedAt: null,
      createdAt: now,
      updatedAt: now,
    });
    const resultRows = caseRows.map((item) =>
      this.results.create({
        id: randomUUID(),
        runId,
        caseId: item.id,
        inputSnapshot: item.input,
        expectedSnapshot: item.expectedOutput ?? null,
        rubricSnapshot: item.rubric ?? null,
        weight: item.weight,
        actualOutput: null,
        passed: null,
        score: null,
        note: null,
        settledAt: null,
        createdAt: now,
        updatedAt: now,
      }),
    );

    await this.dataSource.transaction(async (manager) => {
      await manager.getRepository(EvalRun).insert(run);
      await manager.getRepository(EvalCaseResult).insert(resultRows);
    });
    await this.writeAudit(user, "agent_eval.run_create", run.id, {
      datasetId: dataset.id,
      totalCases: run.totalCases,
      note: run.note,
    });
    return {
      ...this.toRunView(run),
      results: resultRows.map((row) => this.toResultView(row)),
    };
  }

  /** 分页列出运行（按数据集可见性过滤；可按 datasetId / status 收窄）。 */
  async listRuns(
    user: AuthUser,
    query: ListEvalRunsQueryDto,
  ): Promise<EvalRunListDto> {
    const page = clampPage(query.page);
    const pageSize = clampPageSize(query.pageSize);
    const uid = String(user.id);
    const isAdmin = user.role === UserRole.ADMIN;

    let datasetIds: string[] | null = null;
    if (query.datasetId) {
      const dataset = await this.loadVisibleDataset(user, query.datasetId);
      datasetIds = [dataset.id];
    } else if (!isAdmin) {
      const visibleDatasets = await this.datasets.find({
        where: [{ scope: "team" }, { createdByUserId: uid }],
      });
      datasetIds = visibleDatasets.map((item) => item.id);
      if (datasetIds.length === 0) {
        return { items: [], total: 0, page, pageSize, totalPages: 0 };
      }
    }

    const where: FindOptionsWhere<EvalRun> = {};
    if (query.status) where.status = query.status;
    if (datasetIds) where.datasetId = In(datasetIds);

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

  /** 读取运行详情（含逐条结果）；不可见 / 不存在一律 404。 */
  async getRun(user: AuthUser, id: string): Promise<EvalRunDetailDto> {
    const { run } = await this.loadVisibleRun(user, id);
    const resultRows = await this.results.find({
      where: { runId: run.id },
      order: { createdAt: "ASC", id: "ASC" },
    });
    return {
      ...this.toRunView(run),
      results: resultRows.map((row) => this.toResultView(row)),
    };
  }

  /**
   * 提交单条评测结果（运行创建者或 ADMIN）。
   *
   * 事务内对运行行加写锁：
   *  - 运行非 running → 409 `AGENT_EVAL_INVALID_STATE`；
   *  - 结果不存在或不属于该运行 → 404 `AGENT_EVAL_RESULT_NOT_FOUND`；
   *  - 更新结果（允许在运行未完成前覆盖提交）→ 重算加权聚合 →
   *    若全部结果已结算则条件 UPDATE `running → completed` + `completedAt`。
   */
  async submitResult(
    user: AuthUser,
    runId: string,
    resultId: string,
    dto: SubmitEvalResultDto,
  ): Promise<EvalRunDetailDto> {
    const now = new Date();
    const outcome = await this.dataSource.transaction(async (manager) => {
      const runRepo = manager.getRepository(EvalRun);
      const resultRepo = manager.getRepository(EvalCaseResult);
      const datasetRepo = manager.getRepository(EvalDataset);

      const run = await runRepo.findOne({
        where: { id: runId },
        lock: { mode: "pessimistic_write" },
      });
      if (!run) {
        throw new AgentEvalsError("AGENT_EVAL_RUN_NOT_FOUND");
      }
      const dataset = await datasetRepo.findOne({
        where: { id: run.datasetId },
      });
      if (!dataset || !this.canViewDataset(user, dataset)) {
        throw new AgentEvalsError("AGENT_EVAL_RUN_NOT_FOUND");
      }
      this.assertCanManageRun(user, run);
      if (run.status !== "running") {
        throw new AgentEvalsError("AGENT_EVAL_INVALID_STATE", {
          status: run.status,
        });
      }

      const result = await resultRepo.findOne({
        where: { id: resultId, runId: run.id },
      });
      if (!result) {
        throw new AgentEvalsError("AGENT_EVAL_RESULT_NOT_FOUND");
      }

      const patch: Partial<EvalCaseResult> = {
        passed: dto.passed,
        settledAt: now,
        updatedAt: now,
      };
      if (dto.actualOutput !== undefined) {
        patch.actualOutput = this.normalizeOptionalText(dto.actualOutput);
      }
      if (dto.score !== undefined) {
        patch.score = dto.score ?? null;
      }
      if (dto.note !== undefined) {
        patch.note = this.normalizeOptionalText(dto.note);
      }
      await resultRepo.update({ id: result.id, runId: run.id }, patch);

      const all = await resultRepo.find({ where: { runId: run.id } });
      const aggregate = this.aggregateResults(all);
      const complete =
        run.totalCases > 0 && aggregate.settledCases === run.totalCases;

      const runPatch: Partial<EvalRun> = {
        settledCases: aggregate.settledCases,
        passedCases: aggregate.passedCases,
        failedCases: aggregate.failedCases,
        passRate: aggregate.passRate,
        updatedAt: now,
      };
      if (complete) {
        runPatch.status = "completed";
        runPatch.completedAt = now;
      }
      const updated = await runRepo.update(
        { id: run.id, status: "running" },
        runPatch,
      );
      if ((updated.affected ?? 0) === 0) {
        const current = await runRepo.findOne({ where: { id: run.id } });
        throw new AgentEvalsError("AGENT_EVAL_INVALID_STATE", {
          status: current?.status ?? "unknown",
        });
      }

      const refreshedRun = (await runRepo.findOne({
        where: { id: run.id },
      })) ?? {
        ...run,
        ...runPatch,
      };
      const refreshedResults = all.map((item) =>
        item.id === result.id ? { ...item, ...patch } : item,
      );
      return { run: refreshedRun, results: refreshedResults, complete };
    });

    await this.writeAudit(user, "agent_eval.result_submit", outcome.run.id, {
      runId: outcome.run.id,
      resultId,
      passed: dto.passed,
      score: dto.score ?? null,
    });
    if (outcome.complete) {
      await this.writeAudit(user, "agent_eval.run_complete", outcome.run.id, {
        runId: outcome.run.id,
        passRate: outcome.run.passRate,
        totalCases: outcome.run.totalCases,
        passedCases: outcome.run.passedCases,
      });
      // 运行完成即评估阈值告警（Wave 19）：失败 fail-open，不影响结果提交。
      if (this.evalJudge) {
        try {
          await this.evalJudge.evaluateAlerts(outcome.run);
        } catch (err: unknown) {
          this.logger.warn(
            `eval alert evaluation failed (fail-open): ${String(err)}`,
          );
        }
      }
    }
    return {
      ...this.toRunView(outcome.run),
      results: outcome.results.map((row) => this.toResultView(row)),
    };
  }

  /** 取消运行（运行创建者或 ADMIN；running → cancelled 条件写，重复 409）。 */
  async cancelRun(user: AuthUser, runId: string): Promise<EvalRunViewDto> {
    const { run } = await this.loadVisibleRun(user, runId);
    this.assertCanManageRun(user, run);
    if (run.status !== "running") {
      throw new AgentEvalsError("AGENT_EVAL_INVALID_STATE", {
        status: run.status,
      });
    }
    const now = new Date();
    const updated = await this.runs.update(
      { id: run.id, status: "running" },
      { status: "cancelled", updatedAt: now },
    );
    if ((updated.affected ?? 0) === 0) {
      const current = await this.runs.findOne({ where: { id: run.id } });
      throw new AgentEvalsError("AGENT_EVAL_INVALID_STATE", {
        status: current?.status ?? "unknown",
      });
    }
    const refreshed = (await this.runs.findOne({ where: { id: run.id } })) ?? {
      ...run,
      status: "cancelled" as const,
      updatedAt: now,
    };
    await this.writeAudit(user, "agent_eval.run_cancel", refreshed.id, {
      datasetId: refreshed.datasetId,
    });
    return this.toRunView(refreshed);
  }

  // ── 统计 ──────────────────────────────────────────────────────────────

  /** 最近 N 次已完成运行的通过率趋势（时间升序，供前端趋势图）。 */
  async getDatasetStats(
    user: AuthUser,
    datasetId: string,
    query: EvalDatasetStatsQueryDto,
  ): Promise<EvalDatasetStatsDto> {
    const dataset = await this.loadVisibleDataset(user, datasetId);
    const rawLimit = query?.limit ?? DEFAULT_STATS_LIMIT;
    const limit = Math.min(
      MAX_STATS_LIMIT,
      Math.max(
        1,
        Number.isFinite(rawLimit) ? Math.trunc(rawLimit) : DEFAULT_STATS_LIMIT,
      ),
    );
    const rows = await this.runs.find({
      where: { datasetId: dataset.id, status: "completed" },
      order: { completedAt: "DESC", createdAt: "DESC", id: "DESC" },
      take: limit,
    });
    const chronological = [...rows].reverse();
    return {
      datasetId: dataset.id,
      items: chronological.map((row) => ({
        runId: row.id,
        completedAt: row.completedAt ?? null,
        passRate: this.normalizePassRate(row.passRate),
        passedCases: row.passedCases,
        totalCases: row.totalCases,
      })),
    };
  }

  // ── 失败根因分类与 Pareto 分析 ────────────────────────────────────────

  /** 返回标准 8 类失败根因桶（含 `other`）目录与对应修复建议。 */
  getFailureTaxonomyCatalog(): EvalFailureTaxonomyCatalogDto {
    return {
      categories: EVAL_FAILURE_TAXONOMY_CATALOG.map((item) => ({
        ...item,
        typicalSignals: [...item.typicalSignals],
      })),
    };
  }

  /**
   * 对指定评测运行执行纯确定性失败根因归类与 Pareto 聚合（零 LLM 成本）。
   * 合并 `eval_case_results` 与历史 `eval_judge_results` 裁决依据，按数据集可见性鉴权。
   */
  async getRunFailureTaxonomy(
    user: AuthUser,
    runId: string,
  ): Promise<EvalRunFailureTaxonomyDto> {
    const { run } = await this.loadVisibleRun(user, runId);
    const resultRows = await this.results.find({
      where: { runId: run.id },
      order: { createdAt: "ASC", id: "ASC" },
    });

    let judgeRows: EvalJudgeResult[] = [];
    if (this.judgeResults) {
      judgeRows = await this.judgeResults.find({ where: { runId: run.id } });
    } else if (typeof this.dataSource?.getRepository === "function") {
      judgeRows = await this.dataSource
        .getRepository(EvalJudgeResult)
        .find({ where: { runId: run.id } });
    }
    const judgeByCaseResultId = new Map(
      judgeRows.map((row) => [row.caseResultId, row]),
    );

    const items: EvalTaxonomySourceItem[] = resultRows.map((row) => {
      const judge = judgeByCaseResultId.get(row.id);
      const reasonParts: string[] = [];
      if (judge?.reason?.trim()) reasonParts.push(judge.reason.trim());
      if (row.note?.trim() && !reasonParts.includes(row.note.trim())) {
        reasonParts.push(row.note.trim());
      }
      const expectedTools = extractExpectedToolsFromRubric(row.rubricSnapshot);
      return {
        caseId: row.caseId,
        caseResultId: row.id,
        weight: row.weight,
        passed: row.passed ?? judge?.passed ?? null,
        reason: reasonParts.length > 0 ? reasonParts.join("\n") : null,
        expectedTools: expectedTools.length > 0 ? expectedTools : null,
        errorText: judge?.evidenceQuote ?? null,
        outputText: row.actualOutput ?? null,
        rubricText: row.rubricSnapshot ?? null,
      };
    });

    const report = buildFailureTaxonomyReport(items);
    return {
      runId: run.id,
      datasetId: run.datasetId,
      runStatus: run.status,
      passRate: this.normalizePassRate(run.passRate),
      ...report,
    };
  }

  // ── 内部：权限与载入 ──────────────────────────────────────────────────

  private isAdmin(user: AuthUser): boolean {
    return user.role === UserRole.ADMIN;
  }

  private canViewDataset(user: AuthUser, dataset: EvalDataset): boolean {
    if (this.isAdmin(user)) return true;
    if (dataset.scope === "team") return true;
    return dataset.createdByUserId === String(user.id);
  }

  private canManageDataset(user: AuthUser, dataset: EvalDataset): boolean {
    return this.isAdmin(user) || dataset.createdByUserId === String(user.id);
  }

  private assertManageable(user: AuthUser, dataset: EvalDataset): void {
    if (!this.canManageDataset(user, dataset)) {
      throw new AgentEvalsError("AGENT_EVAL_FORBIDDEN");
    }
  }

  private canManageRun(user: AuthUser, run: EvalRun): boolean {
    return this.isAdmin(user) || run.createdByUserId === String(user.id);
  }

  private assertCanManageRun(user: AuthUser, run: EvalRun): void {
    if (!this.canManageRun(user, run)) {
      throw new AgentEvalsError("AGENT_EVAL_FORBIDDEN");
    }
  }

  private async loadVisibleDataset(
    user: AuthUser,
    id: string,
  ): Promise<EvalDataset> {
    const row = await this.datasets.findOne({ where: { id } });
    if (!row || !this.canViewDataset(user, row)) {
      throw new AgentEvalsError("AGENT_EVAL_DATASET_NOT_FOUND");
    }
    return row;
  }

  private async loadVisibleCase(
    user: AuthUser,
    caseId: string,
  ): Promise<{ row: EvalCase; dataset: EvalDataset }> {
    const row = await this.cases.findOne({ where: { id: caseId } });
    if (!row) {
      throw new AgentEvalsError("AGENT_EVAL_CASE_NOT_FOUND");
    }
    const dataset = await this.datasets.findOne({
      where: { id: row.datasetId },
    });
    if (!dataset || !this.canViewDataset(user, dataset)) {
      throw new AgentEvalsError("AGENT_EVAL_CASE_NOT_FOUND");
    }
    return { row, dataset };
  }

  private async loadVisibleRun(
    user: AuthUser,
    runId: string,
  ): Promise<{ run: EvalRun; dataset: EvalDataset }> {
    const run = await this.runs.findOne({ where: { id: runId } });
    if (!run) {
      throw new AgentEvalsError("AGENT_EVAL_RUN_NOT_FOUND");
    }
    const dataset = await this.datasets.findOne({
      where: { id: run.datasetId },
    });
    if (!dataset || !this.canViewDataset(user, dataset)) {
      throw new AgentEvalsError("AGENT_EVAL_RUN_NOT_FOUND");
    }
    return { run, dataset };
  }

  // ── 内部：归一化与视图 ────────────────────────────────────────────────

  private requireText(raw: string): string {
    const text = (raw ?? "").trim();
    if (!text) throw new AppError("INVALID_VALUE_FORMAT");
    return text;
  }

  private normalizeOptionalText(raw: string | null | undefined): string | null {
    if (raw === null || raw === undefined) return null;
    const text = raw.trim();
    return text ? text : null;
  }

  private normalizePassRate(raw: unknown): number | null {
    if (raw === null || raw === undefined) return null;
    const value = typeof raw === "number" ? raw : Number(raw);
    if (!Number.isFinite(value)) return null;
    return Math.round(value * 100) / 100;
  }

  /** 加权聚合：仅统计已结算（passed 非空）的结果。 */
  private aggregateResults(rows: EvalCaseResult[]): RunAggregate {
    let settledCases = 0;
    let passedCases = 0;
    let failedCases = 0;
    let settledWeight = 0;
    let passedWeight = 0;
    for (const row of rows) {
      if (row.passed === null || row.passed === undefined) continue;
      settledCases += 1;
      settledWeight += row.weight;
      if (row.passed) {
        passedCases += 1;
        passedWeight += row.weight;
      } else {
        failedCases += 1;
      }
    }
    const passRate =
      settledWeight > 0
        ? Math.round((passedWeight / settledWeight) * 10000) / 100
        : null;
    return { settledCases, passedCases, failedCases, passRate };
  }

  private async toDatasetView(row: EvalDataset): Promise<EvalDatasetViewDto> {
    const [caseCount, latestRun] = await Promise.all([
      this.cases.count({ where: { datasetId: row.id } }),
      this.runs.findOne({
        where: { datasetId: row.id },
        order: { createdAt: "DESC", id: "DESC" },
      }),
    ]);
    return this.buildDatasetView(row, caseCount, latestRun);
  }

  private buildDatasetView(
    row: EvalDataset,
    caseCount: number,
    latestRun: EvalRun | null,
  ): EvalDatasetViewDto {
    return {
      id: row.id,
      name: row.name,
      description: row.description ?? null,
      scope: row.scope,
      createdByUserId: row.createdByUserId,
      caseCount,
      latestRun: latestRun ? this.toRunView(latestRun) : null,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  private toCaseView(row: EvalCase): EvalCaseViewDto {
    return {
      id: row.id,
      datasetId: row.datasetId,
      input: row.input,
      expectedOutput: row.expectedOutput ?? null,
      rubric: row.rubric ?? null,
      weight: row.weight,
      orderIndex: row.orderIndex,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  private toRunView(row: EvalRun): EvalRunViewDto {
    return {
      id: row.id,
      datasetId: row.datasetId,
      status: row.status,
      mode: row.mode,
      totalCases: row.totalCases,
      settledCases: row.settledCases,
      passedCases: row.passedCases,
      failedCases: row.failedCases,
      passRate: this.normalizePassRate(row.passRate),
      note: row.note ?? null,
      createdByUserId: row.createdByUserId,
      startedAt: row.startedAt,
      completedAt: row.completedAt ?? null,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  private toResultView(row: EvalCaseResult): EvalCaseResultViewDto {
    return {
      id: row.id,
      runId: row.runId,
      caseId: row.caseId,
      inputSnapshot: row.inputSnapshot,
      expectedSnapshot: row.expectedSnapshot ?? null,
      rubricSnapshot: row.rubricSnapshot ?? null,
      weight: row.weight,
      actualOutput: row.actualOutput ?? null,
      passed: row.passed ?? null,
      score: row.score ?? null,
      note: row.note ?? null,
      settledAt: row.settledAt ?? null,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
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
        resource: "agent_eval",
        resourceId,
        userId: user.id,
        username: user.username,
        detail,
      });
    } catch (err: unknown) {
      this.logger.warn(`audit ${action} failed (fail-open): ${String(err)}`);
    }
  }
}
