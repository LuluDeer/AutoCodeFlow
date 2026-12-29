import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { randomUUID } from "node:crypto";
import { DataSource, IsNull, Repository } from "typeorm";

import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { AuditService } from "../../audit/audit.service";
import { UserRole } from "../../users/entities/user.entity";
import { DataRetentionErrors } from "../data-retention.errors";
import {
  CLOSURE_KINDS,
  CLOSURE_SUBJECT_TYPES,
  closureRetainedItemNames,
  closureStepsFor,
  markClosureStepDone,
  markClosureStepFailed,
  markClosureStepInProgress,
  nextClosureStep,
  normalizeClosureCheckpoints,
  type ClosureCheckpoints,
  type ClosureSubjectType,
  type ClosureSummary,
} from "./closure-checkpoint";
import { ClosureOperation } from "./closure-operation.entity";
import {
  buildClosureChildDeleteSql,
  buildClosureCountSql,
  buildClosureDeleteSql,
  closurePurgeTargetsFor,
  isValidClosureSubjectKey,
} from "./closure-purge-plan";
import { AdvanceClosureDto } from "./dto/advance-closure.dto";
import { ClosureOperationViewDto } from "./dto/closure-view.dto";
import { StartClosureDto } from "./dto/start-closure.dto";

function isUniqueViolation(err: unknown): boolean {
  const e = err as { code?: unknown; driverError?: { code?: unknown } } | null;
  return e?.code === "23505" || e?.driverError?.code === "23505";
}

function errorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  return raw.length > 240 ? `${raw.slice(0, 240)}…` : raw;
}

function rowsOf(raw: unknown): Array<Record<string, unknown>> {
  return Array.isArray(raw) ? (raw as Array<Record<string, unknown>>) : [];
}

function countOf(raw: unknown): number {
  const row = rowsOf(raw)[0];
  const n = row?.count;
  if (typeof n === "number" && Number.isFinite(n)) return Math.trunc(n);
  if (typeof n === "string" && /^\d+$/.test(n)) return Number(n);
  return 0;
}

/**
 * Wave 60 / R16 净室借鉴：受控数据导出/销毁（closure）操作编排（仅 ADMIN）。
 *
 * - 每个操作绑定一个主体 + 一条检查点链，按步幂等推进；
 * - 删除前先完成首份备份占位（backupRef 条件写一次，之后绝不覆盖）；
 * - 失败只把当前步标未完成并记 lastError，下一次 advance 沿原操作重试该步；
 * - 完成用 doneAt IS NULL 的条件 UPDATE 原子落定（重复 finalize 不产生第二次终态）；
 * - 审计只记操作 id / 主体类型 / 固定项名计数，不记数据正文。
 */
@Injectable()
export class ClosureOperationService {
  private readonly logger = new Logger(ClosureOperationService.name);

  constructor(
    @InjectRepository(ClosureOperation)
    private readonly ops: Repository<ClosureOperation>,
    private readonly dataSource: DataSource,
    @Optional()
    private readonly audit: AuditService | null = null,
  ) {}

  /** 启动一次受控导出/销毁；相同 idempotencyKey + 相同内容返回同一操作。 */
  async start(
    user: AuthUser,
    dto: StartClosureDto,
  ): Promise<ClosureOperationViewDto> {
    this.assertAdmin(user);
    const kind = dto?.kind;
    const subjectType = dto?.subjectType;
    const subjectKey =
      typeof dto?.subjectKey === "string" ? dto.subjectKey.trim() : "";
    const idempotencyKey =
      typeof dto?.idempotencyKey === "string" ? dto.idempotencyKey.trim() : "";

    if (!(CLOSURE_KINDS as readonly string[]).includes(String(kind))) {
      DataRetentionErrors.invalidPolicy(
        `unsupported closure kind: ${String(kind)}`,
      );
    }
    if (
      !(CLOSURE_SUBJECT_TYPES as readonly string[]).includes(
        String(subjectType),
      )
    ) {
      DataRetentionErrors.invalidPolicy(
        `unsupported closure subjectType: ${String(subjectType)}`,
      );
    }
    if (!idempotencyKey) {
      DataRetentionErrors.invalidPolicy("idempotencyKey is required");
    }
    if (!isValidClosureSubjectKey(subjectType, subjectKey)) {
      DataRetentionErrors.invalidPolicy(
        `invalid subjectKey for ${subjectType}`,
      );
    }

    const existing = await this.ops.findOne({ where: { idempotencyKey } });
    if (existing) {
      if (
        existing.kind === kind &&
        existing.subjectType === subjectType &&
        existing.subjectKey === subjectKey
      ) {
        return this.toView(existing);
      }
      DataRetentionErrors.invalidPolicy(
        "idempotencyKey already used with a different closure request",
      );
    }

    if (kind === "delete") {
      const running = await this.ops.findOne({
        where: { kind: "delete", subjectType, subjectKey, state: "running" },
      });
      const failed = await this.ops.findOne({
        where: { kind: "delete", subjectType, subjectKey, state: "failed" },
      });
      if (running || failed) {
        DataRetentionErrors.invalidState("closure_in_progress");
      }
      const completed = await this.ops.findOne({
        where: { kind: "delete", subjectType, subjectKey, state: "completed" },
      });
      if (completed) {
        DataRetentionErrors.invalidState("subject_already_closed");
      }
    }

    const now = new Date();
    const row = this.ops.create({
      id: randomUUID(),
      kind,
      subjectType,
      subjectKey,
      state: "running",
      checkpoints: { steps: {} },
      backupRef: null,
      idempotencyKey,
      summary: null,
      generation: 1,
      doneAt: null,
      createdBy: typeof user.id === "number" ? user.id : null,
      createdAt: now,
      updatedAt: now,
    });
    try {
      await this.ops.insert(row);
    } catch (err) {
      if (isUniqueViolation(err)) {
        const dup = await this.ops.findOne({ where: { idempotencyKey } });
        if (
          dup &&
          dup.kind === kind &&
          dup.subjectType === subjectType &&
          dup.subjectKey === subjectKey
        ) {
          return this.toView(dup);
        }
        DataRetentionErrors.invalidPolicy(
          "idempotencyKey already used with a different closure request",
        );
      }
      throw err;
    }

    await this.writeAudit({
      user,
      action: "data_retention.closure_start",
      resourceId: row.id,
      detail: { kind, subjectType, subjectKey, idempotencyKey },
    });
    return this.toView(row);
  }

  /** 读取单个操作（不存在 404）。 */
  async get(user: AuthUser, id: string): Promise<ClosureOperationViewDto> {
    this.assertAdmin(user);
    const row = await this.ops.findOne({ where: { id } });
    if (!row) DataRetentionErrors.notFound();
    return this.toView(row);
  }

  /**
   * 幂等推进一步：只在下一个尚未完成的步骤上执行；已完成 / 已落定则原样返回。
   * 步骤失败会把该步标未完成并写 lastError，之后再次 advance 沿原操作重试。
   */
  async advance(
    user: AuthUser,
    id: string,
    dto: AdvanceClosureDto = {},
  ): Promise<ClosureOperationViewDto> {
    this.assertAdmin(user);
    const current = await this.ops.findOne({ where: { id } });
    if (!current) DataRetentionErrors.notFound();
    if (current.doneAt !== null && current.doneAt !== undefined) {
      return this.toView(current);
    }
    if (
      dto?.expectedGeneration !== undefined &&
      dto.expectedGeneration !== current.generation
    ) {
      DataRetentionErrors.invalidState("generation_mismatch");
    }

    const checkpoints = normalizeClosureCheckpoints(current.checkpoints);
    const step = nextClosureStep(checkpoints, current.kind);
    if (!step) return this.toView(current);

    try {
      let result: ClosureOperationViewDto;
      if (step === "backup") {
        result = await this.runBackupStep(current, checkpoints);
      } else if (step === "purge") {
        result = await this.runPurgeStep(current, checkpoints);
      } else if (step === "collect") {
        result = await this.runCollectStep(current, checkpoints);
      } else if (step === "verify") {
        result = await this.runVerifyStep(current, checkpoints);
      } else {
        result = await this.runFinalizeStep(current, checkpoints);
      }
      await this.writeAudit({
        user,
        action: "data_retention.closure_advance",
        resourceId: current.id,
        detail: {
          step,
          state: result.state,
          kind: current.kind,
          subjectType: current.subjectType,
          counts: result.summary?.counts ?? null,
        },
      });
      return result;
    } catch (err) {
      // 以最新落库的检查点为准再标失败：purge 步骤逐表落进度计数，若用进入
      // advance 时的旧快照覆盖会把已删表的计数抹掉（恢复时重复计数）。
      const latest = await this.ops
        .findOne({ where: { id: current.id } })
        .catch((): ClosureOperation | null => null);
      const latestCheckpoints = latest
        ? normalizeClosureCheckpoints(latest.checkpoints)
        : checkpoints;
      await this.recordFailure(
        current.id,
        latestCheckpoints,
        step,
        errorMessage(err),
      );
      throw err;
    }
  }

  /** backup：首份备份占位只写一次（backupRef IS NULL 条件写）；同时留存快照计数。 */
  private async runBackupStep(
    row: ClosureOperation,
    checkpoints: ClosureCheckpoints,
  ): Promise<ClosureOperationViewDto> {
    const counts = await this.countTargets(row.subjectType, row.subjectKey);
    const at = new Date();
    let backupRef = row.backupRef ?? null;
    if (!backupRef) {
      const candidate = `closure-backup://${row.id}/first`;
      const res = await this.ops.update(
        { id: row.id, backupRef: IsNull() },
        { backupRef: candidate, updatedAt: at },
      );
      if (res.affected) {
        backupRef = candidate;
      } else {
        const fresh = await this.ops.findOne({ where: { id: row.id } });
        backupRef = fresh?.backupRef ?? candidate;
      }
    }
    const next = markClosureStepDone(checkpoints, "backup", {
      at: at.toISOString(),
      counts,
    });
    await this.ops.update(
      { id: row.id },
      { checkpoints: next, state: "running", updatedAt: at },
    );
    void backupRef;
    return this.toView(await this.reload(row.id));
  }

  /**
   * purge：按固定项名逐表删除主体行；每完成一张表就落一次进度计数（失败恢复时
   * 不重复计数已删掉的量）。重复执行 DELETE 自然返回 0 行（幂等、不重复删除）。
   */
  private async runPurgeStep(
    row: ClosureOperation,
    checkpoints: ClosureCheckpoints,
  ): Promise<ClosureOperationViewDto> {
    const targets = closurePurgeTargetsFor(row.subjectType);
    let cp = checkpoints;
    const counts: Record<string, number> = {
      ...(cp.steps.purge?.counts ?? {}),
    };
    const at = new Date();
    for (const target of targets) {
      const deleted = rowsOf(
        await this.dataSource.query(buildClosureDeleteSql(target), [
          row.subjectKey,
        ]),
      );
      const ids = deleted
        .map((r) => (typeof r.id === "string" ? r.id : ""))
        .filter((v) => v.length > 0);
      counts[target.itemName] = (counts[target.itemName] ?? 0) + ids.length;
      if (ids.length > 0 && target.childCleanup) {
        await this.dataSource.query(
          buildClosureChildDeleteSql(target.childCleanup),
          [ids],
        );
      }
      cp = markClosureStepInProgress(cp, "purge", counts, at.toISOString());
      await this.ops.update(
        { id: row.id },
        { checkpoints: cp, state: "running", updatedAt: at },
      );
    }
    const next = markClosureStepDone(cp, "purge", {
      at: at.toISOString(),
      counts,
    });
    await this.ops.update(
      { id: row.id },
      { checkpoints: next, state: "running", updatedAt: at },
    );
    return this.toView(await this.reload(row.id));
  }

  /** collect（export）：只统计不改数据。 */
  private async runCollectStep(
    row: ClosureOperation,
    checkpoints: ClosureCheckpoints,
  ): Promise<ClosureOperationViewDto> {
    const counts = await this.countTargets(row.subjectType, row.subjectKey);
    const at = new Date();
    const next = markClosureStepDone(checkpoints, "collect", {
      at: at.toISOString(),
      counts,
    });
    await this.ops.update(
      { id: row.id },
      { checkpoints: next, state: "running", updatedAt: at },
    );
    return this.toView(await this.reload(row.id));
  }

  /**
   * verify：清理目标必须全部为 0；仍有残留时把该步标失败并记录固定项名计数
   * （不抛异常，调用方从返回的 state=failed + lastError 读取；再次 advance 会重试）。
   */
  private async runVerifyStep(
    row: ClosureOperation,
    checkpoints: ClosureCheckpoints,
  ): Promise<ClosureOperationViewDto> {
    const remaining = await this.countTargets(row.subjectType, row.subjectKey);
    const leftover = Object.entries(remaining).filter(([, n]) => n > 0);
    const at = new Date();
    if (leftover.length > 0) {
      const message = `verify_incomplete:${leftover
        .map(([k, n]) => `${k}=${n}`)
        .join(",")}`;
      const failed = markClosureStepFailed(checkpoints, "verify", message);
      // 重新打开 purge 步骤：校验发现残留说明清理窗口内又有写入（例如并发写入
      // 抢在完成栅栏之前），下一次 advance 从 purge 重跑（幂等删除），直到 verify 清 0。
      const reopened: ClosureCheckpoints = {
        steps: {
          ...failed.steps,
          purge: { ...(failed.steps.purge ?? { done: false }), done: false },
        },
        ...(failed.lastError ? { lastError: failed.lastError } : {}),
      };
      await this.ops.update(
        { id: row.id },
        { checkpoints: reopened, state: "failed", updatedAt: at },
      );
      return this.toView(await this.reload(row.id));
    }
    const next = markClosureStepDone(checkpoints, "verify", {
      at: at.toISOString(),
    });
    await this.ops.update(
      { id: row.id },
      { checkpoints: next, state: "running", updatedAt: at },
    );
    return this.toView(await this.reload(row.id));
  }

  /** finalize：写摘要 + doneAt IS NULL 条件更新原子落定。 */
  private async runFinalizeStep(
    row: ClosureOperation,
    checkpoints: ClosureCheckpoints,
  ): Promise<ClosureOperationViewDto> {
    const at = new Date();
    const counts =
      row.kind === "delete"
        ? (checkpoints.steps.purge?.counts ?? {})
        : (checkpoints.steps.collect?.counts ?? {});
    const snapshot = checkpoints.steps.backup?.counts ?? {};
    const summary: ClosureSummary = {
      action: row.kind === "delete" ? "deleted" : "exported",
      counts: { ...counts },
      retainedItems: closureRetainedItemNames(row.kind),
      snapshot: { ...snapshot },
    };
    const next = markClosureStepDone(checkpoints, "finalize", {
      at: at.toISOString(),
    });
    await this.ops.update(
      { id: row.id, doneAt: IsNull() },
      {
        state: "completed",
        doneAt: at,
        summary,
        checkpoints: next,
        updatedAt: at,
      },
    );
    return this.toView(await this.reload(row.id));
  }

  private async countTargets(
    subjectType: ClosureSubjectType,
    subjectKey: string,
  ): Promise<Record<string, number>> {
    const counts: Record<string, number> = {};
    for (const target of closurePurgeTargetsFor(subjectType)) {
      const raw = await this.dataSource.query(buildClosureCountSql(target), [
        subjectKey,
      ]);
      counts[target.itemName] = (counts[target.itemName] ?? 0) + countOf(raw);
    }
    return counts;
  }

  private async reload(id: string): Promise<ClosureOperation> {
    const row = await this.ops.findOne({ where: { id } });
    if (!row) DataRetentionErrors.notFound();
    return row;
  }

  private async recordFailure(
    id: string,
    checkpoints: ClosureCheckpoints,
    step: string,
    message: string,
  ): Promise<void> {
    const next = markClosureStepFailed(checkpoints, step, message);
    try {
      await this.ops.update(
        { id },
        { checkpoints: next, state: "failed", updatedAt: new Date() },
      );
    } catch (err) {
      this.logger.warn(
        `closure failure checkpoint write failed: ${errorMessage(err)}`,
      );
    }
  }

  private toView(row: ClosureOperation): ClosureOperationViewDto {
    const checkpoints = normalizeClosureCheckpoints(row.checkpoints);
    const done = row.doneAt !== null && row.doneAt !== undefined;
    return {
      id: row.id,
      kind: row.kind,
      subjectType: row.subjectType,
      subjectKey: row.subjectKey,
      state: row.state,
      generation: row.generation,
      steps: [...closureStepsFor(row.kind)],
      nextStep: done ? null : nextClosureStep(checkpoints, row.kind),
      backupRef: row.backupRef ?? null,
      checkpoints,
      summary: row.summary ?? null,
      retainedItems: closureRetainedItemNames(row.kind),
      doneAt: row.doneAt ?? null,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  private assertAdmin(user: AuthUser): void {
    if (!user || user.role !== UserRole.ADMIN) {
      DataRetentionErrors.forbidden();
    }
  }

  /** 审计 fail-open：业务已提交，审计失败只 warn。 */
  private async writeAudit(payload: {
    user: AuthUser;
    action: string;
    resourceId: string;
    detail: Record<string, unknown>;
  }): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log({
        userId: payload.user?.id,
        username: payload.user?.username,
        action: payload.action,
        resource: "data_retention",
        resourceId: payload.resourceId,
        detail: payload.detail,
      });
    } catch (err: unknown) {
      this.logger.warn(
        `Audit write failed for ${payload.action}: ${errorMessage(err)}`,
      );
    }
  }
}
