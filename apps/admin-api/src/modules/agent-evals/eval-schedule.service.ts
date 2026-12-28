import { randomUUID } from "node:crypto";
import { Injectable, Logger, Optional } from "@nestjs/common";
import { Cron } from "@nestjs/schedule";
import { InjectRepository } from "@nestjs/typeorm";
import { In, Repository, type FindOptionsWhere } from "typeorm";

import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { LeaderGateService } from "../../common/leader-gate/leader-gate.service";
import { guardedCron } from "../../common/utils/cron-guard.util";
import {
  clampPage,
  clampPageSize,
} from "../../common/utils/pagination-bounds.util";
import { AuditService } from "../audit/audit.service";
import {
  computeNextCronRun,
  isValidCron5Field,
} from "../personal-automations/personal-automation-schedule.cron";
import { UserRole } from "../users/entities/user.entity";
import { AgentEvalsError } from "./agent-evals.errors";
import { EvalAutomationError } from "./eval-automation.errors";
import { EvalJudgeService } from "./eval-judge.service";
import { EvalCaseResult } from "./entities/eval-case-result.entity";
import { EvalCase } from "./entities/eval-case.entity";
import { EvalDataset } from "./entities/eval-dataset.entity";
import { EvalRun } from "./entities/eval-run.entity";
import { EvalSchedule } from "./entities/eval-schedule.entity";
import type {
  CreateEvalScheduleDto,
  EvalScheduleListDto,
  EvalScheduleViewDto,
  ListEvalSchedulesQueryDto,
  UpdateEvalScheduleDto,
} from "./dto/eval-automation.dto";

/** 自动运行创建者标识（系统身份，不是真实用户 id）。 */
export const EVAL_SCHEDULE_SYSTEM_ACTOR = "system:eval_schedule";

/**
 * 评测定时计划服务（Wave 19）。
 *
 * CRUD 的可见性/写权限沿用 agent-evals 口径：team 评测集全员可读；
 * private 仅创建者或 ADMIN 可见；写操作限评测集创建者或 ADMIN。
 *
 * `runDue(now)` 是不依赖真实调度器的公开入口（单测直接传 now）：
 * 取 enabled 且 `nextRunAt <= now` 的计划 → 原子推进 nextRunAt → 为该
 * 评测集创建 `mode=auto` 的运行（快照用例生成 eval_case_results）→ 调
 * EvalJudgeService.judgeRun 自动评分（含告警评估）→ 写 lastRunAt。
 */
@Injectable()
export class EvalScheduleService {
  private readonly logger = new Logger(EvalScheduleService.name);

  constructor(
    @InjectRepository(EvalSchedule)
    private readonly schedules: Repository<EvalSchedule>,
    @InjectRepository(EvalDataset)
    private readonly datasets: Repository<EvalDataset>,
    @InjectRepository(EvalCase)
    private readonly cases: Repository<EvalCase>,
    @InjectRepository(EvalRun)
    private readonly runs: Repository<EvalRun>,
    @InjectRepository(EvalCaseResult)
    private readonly results: Repository<EvalCaseResult>,
    private readonly evalJudge: EvalJudgeService,
    @Optional()
    private readonly audit: AuditService | null = null,
    // LeaderGateModule 为 @Global()；standalone 单测缺席时按 Leader 行为跑（幂等认领）。
    @Optional()
    private readonly leaderGate: LeaderGateService | null = null,
  ) {}

  // ── CRUD ──────────────────────────────────────────────────────────────

  async list(
    user: AuthUser,
    query: ListEvalSchedulesQueryDto,
  ): Promise<EvalScheduleListDto> {
    const page = clampPage(query.page);
    const pageSize = clampPageSize(query.pageSize);
    const visible = await this.visibleDatasetIds(user);
    if (query.datasetId) {
      await this.loadVisibleDataset(user, query.datasetId);
      visible.splice(0, visible.length, query.datasetId);
    }
    if (visible.length === 0) {
      return { items: [], total: 0, page, pageSize, totalPages: 0 };
    }
    const where: FindOptionsWhere<EvalSchedule> = { datasetId: In(visible) };
    const [rows, total] = await this.schedules.findAndCount({
      where,
      order: { createdAt: "DESC", id: "DESC" },
      skip: (page - 1) * pageSize,
      take: pageSize,
    });
    return {
      items: rows.map((row) => this.toView(row)),
      total,
      page,
      pageSize,
      totalPages: Math.ceil(total / pageSize),
    };
  }

  async create(
    user: AuthUser,
    dto: CreateEvalScheduleDto,
  ): Promise<EvalScheduleViewDto> {
    const dataset = await this.loadVisibleDataset(user, dto.datasetId);
    this.assertManageable(user, dataset);
    const cron = this.validateCron(dto.cron);
    const now = new Date();
    const enabled = dto.enabled ?? true;
    const row = this.schedules.create({
      id: randomUUID(),
      datasetId: dataset.id,
      cron,
      enabled,
      lastRunAt: null,
      nextRunAt: enabled ? computeNextCronRun(cron, now) : null,
      createdAt: now,
      updatedAt: now,
    });
    await this.schedules.insert(row);
    await this.writeAudit(user, "agent_eval.schedule_create", row.id, {
      datasetId: dataset.id,
      cron: row.cron,
      enabled: row.enabled,
    });
    return this.toView(row);
  }

  async update(
    user: AuthUser,
    id: string,
    dto: UpdateEvalScheduleDto,
  ): Promise<EvalScheduleViewDto> {
    const row = await this.loadSchedule(id);
    const dataset = await this.loadVisibleDataset(user, row.datasetId);
    this.assertManageable(user, dataset);

    const patch: Partial<EvalSchedule> = {};
    if (dto.cron !== undefined) patch.cron = this.validateCron(dto.cron);
    if (dto.enabled !== undefined) patch.enabled = dto.enabled;
    const enabled = patch.enabled ?? row.enabled;
    const cron = patch.cron ?? row.cron;
    if (dto.enabled !== undefined || dto.cron !== undefined) {
      patch.nextRunAt = enabled ? computeNextCronRun(cron, new Date()) : null;
      patch.updatedAt = new Date();
    }
    if (Object.keys(patch).length > 0) {
      // adr-026-exempt: 计划更新按主键写刚读到的同一行，无状态机并发
      await this.schedules.update({ id: row.id }, patch);
    }
    const updated = (await this.schedules.findOne({
      where: { id: row.id },
    })) ?? {
      ...row,
      ...patch,
    };
    await this.writeAudit(user, "agent_eval.schedule_update", updated.id, {
      datasetId: updated.datasetId,
      fields: Object.keys(dto),
    });
    return this.toView(updated);
  }

  async remove(user: AuthUser, id: string): Promise<void> {
    const row = await this.loadSchedule(id);
    const dataset = await this.loadVisibleDataset(user, row.datasetId);
    this.assertManageable(user, dataset);
    await this.schedules.delete({ id: row.id });
    await this.writeAudit(user, "agent_eval.schedule_delete", row.id, {
      datasetId: row.datasetId,
    });
  }

  // ── 到期执行（无真实调度器也可直接调用） ─────────────────────────────

  /** 每分钟一拍：Leader 门禁 + guardedCron 异常闸包住。 */
  @Cron("* * * * *")
  async scheduledTick(): Promise<void> {
    if (this.leaderGate && !this.leaderGate.isLeader) {
      this.logger.debug("eval schedule tick skipped: not the cron leader");
      return;
    }
    await guardedCron("eval-schedule.tick", this.logger, () =>
      this.runDue(new Date()),
    );
  }

  /**
   * 执行所有到期计划（`enabled && nextRunAt <= now`），返回本轮处理条数。
   * 单条失败只 warn，不影响其余计划。
   */
  async runDue(now: Date = new Date()): Promise<number> {
    const all = await this.schedules.find({
      where: { enabled: true },
      order: { nextRunAt: "ASC", id: "ASC" },
    });
    const due = all.filter((row) => {
      if (!row.nextRunAt) return false;
      return new Date(row.nextRunAt).getTime() <= now.getTime();
    });
    let executed = 0;
    for (const schedule of due) {
      try {
        const done = await this.executeOne(schedule, now);
        if (done) executed += 1;
      } catch (err: unknown) {
        this.logger.warn(
          `eval schedule ${schedule.id} runDue failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
    return executed;
  }

  /** 执行单条到期计划：先原子推进落点（防并发重复），再建 auto run 并评分。 */
  private async executeOne(
    schedule: EvalSchedule,
    now: Date,
  ): Promise<boolean> {
    const next = computeNextCronRun(schedule.cron, now);
    const claimed = await this.schedules.update(
      { id: schedule.id, enabled: true, nextRunAt: schedule.nextRunAt },
      { lastRunAt: now, nextRunAt: next, updatedAt: now },
    );
    if ((claimed.affected ?? 0) === 0) return false;

    const run = await this.createAutoRun(schedule.datasetId, now);
    if (!run) return true;
    await this.evalJudge.judgeRun(run.id);
    return true;
  }

  private async createAutoRun(
    datasetId: string,
    now: Date,
  ): Promise<EvalRun | null> {
    const caseRows = await this.cases.find({
      where: { datasetId },
      order: { orderIndex: "ASC", createdAt: "ASC", id: "ASC" },
    });
    if (caseRows.length === 0) return null;
    const runId = randomUUID();
    const run = this.runs.create({
      id: runId,
      datasetId,
      status: "running",
      mode: "auto",
      totalCases: caseRows.length,
      settledCases: 0,
      passedCases: 0,
      failedCases: 0,
      passRate: null,
      note: "scheduled",
      createdByUserId: EVAL_SCHEDULE_SYSTEM_ACTOR,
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
    await this.runs.insert(run);
    await this.results.insert(resultRows);
    return run;
  }

  // ── 内部 ──────────────────────────────────────────────────────────────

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

  private async loadSchedule(id: string): Promise<EvalSchedule> {
    const row = await this.schedules.findOne({ where: { id } });
    if (!row)
      throw new EvalAutomationError("EVAL_AUTOMATION_SCHEDULE_NOT_FOUND");
    return row;
  }

  private async visibleDatasetIds(user: AuthUser): Promise<string[]> {
    if (this.isAdmin(user)) {
      const all = await this.datasets.find({});
      return all.map((row) => row.id);
    }
    const rows = await this.datasets.find({
      where: [{ scope: "team" }, { createdByUserId: String(user.id) }],
    });
    return rows.map((row) => row.id);
  }

  private validateCron(raw: string): string {
    const cron = (raw ?? "").trim();
    if (!cron || cron.length > 64 || !isValidCron5Field(cron)) {
      throw new EvalAutomationError("EVAL_AUTOMATION_INVALID_CRON");
    }
    return cron;
  }

  private toView(row: EvalSchedule): EvalScheduleViewDto {
    return {
      id: row.id,
      datasetId: row.datasetId,
      cron: row.cron,
      enabled: row.enabled,
      lastRunAt: row.lastRunAt ?? null,
      nextRunAt: row.nextRunAt ?? null,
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
