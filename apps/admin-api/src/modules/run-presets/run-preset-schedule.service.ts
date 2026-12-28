import { Injectable, Logger, Optional } from "@nestjs/common";
import { Cron } from "@nestjs/schedule";
import { InjectRepository } from "@nestjs/typeorm";
import { In, LessThanOrEqual, type Repository } from "typeorm";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { UserRole } from "../users/entities/user.entity";
import { AuditService } from "../audit/audit.service";
import { LeaderGateService } from "../../common/leader-gate/leader-gate.service";
import { recordOwnershipAssertion } from "../../common/guards/ownership-assertion.store";
import { guardedCron } from "../../common/utils/cron-guard.util";
import { isValidCronExpression } from "../task/dto/cron-expression.constraint";
import { computeNextCronFirePoint } from "../task/fire-point.util";
import { RunPreset } from "./entities/run-preset.entity";
import { RunPresetSchedule } from "./entities/run-preset-schedule.entity";
import { RunPresetsService } from "./run-presets.service";
import { RunPresetsError } from "./run-presets.errors";
import type {
  CreateRunPresetScheduleDto,
  ListRunPresetSchedulesQueryDto,
  UpdateRunPresetScheduleDto,
} from "./dto/run-preset-schedule.dto";

/** 单轮扫描拾取上限（防御计划堆积）。 */
const SCHEDULE_SCAN_LIMIT = 50;
/** 失败信息安全截断长度（不回显参数原值）。 */
const LAST_ERROR_MAX = 500;

/** 计划视图（对外面，字段与实体对齐）。 */
export interface RunPresetScheduleView {
  id: string;
  presetId: string;
  cronExpression: string;
  enabled: boolean;
  nextRunAt: string | null;
  lastRunAt: string | null;
  lastStatus: string | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
}

/**
 * W5-7：运行预设的周期定时触发计划服务。
 *
 * - 写面：计划挂在预设上，权限跟随预设——仅预设属主或 ADMIN 可建 / 改 / 启停 / 删。
 * - 运行：runner 每分钟扫描 `enabled=true AND nextRunAt<=now()`，原子认领后复用
 *   预设参数触发一次真实工单 / 任务；执行失败也推进 `nextRunAt`，避免重试风暴。
 * - 多副本：@Cron 方法体先过 leader 门禁；认领靠 PG 区间谓词 UPDATE
 *   （`id + enabled + nextRunAt<=now()`）的 affectedRows 兜底，行锁串行化后并发
 *   第二拍谓词为 false 让位，同一到期计划只触发一次。
 */
@Injectable()
export class RunPresetScheduleService {
  private readonly logger = new Logger(RunPresetScheduleService.name);

  constructor(
    @InjectRepository(RunPresetSchedule)
    private readonly scheduleRepo: Repository<RunPresetSchedule>,
    @InjectRepository(RunPreset)
    private readonly presetRepo: Repository<RunPreset>,
    private readonly presetService: RunPresetsService,
    // 审计旁路：裁剪装配没有 AuditModule 时为 null；失败不阻断业务写。
    @Optional()
    private readonly audit: AuditService | null = null,
    // ARCH-31 §5：多实例下仅 cron Leader 执行；@Global 恒提供，@Optional 兼容单测直装。
    @Optional()
    private readonly leaderGate: LeaderGateService | null = null,
  ) {}

  // ── 读面 ──────────────────────────────────────────────────────────────

  /** 列出当前用户可见预设下的计划（按下次触发时刻升序）。 */
  async list(
    user: AuthUser,
    query: ListRunPresetSchedulesQueryDto,
  ): Promise<{ items: RunPresetScheduleView[]; total: number }> {
    let presetIds: string[];
    if (query.presetId) {
      // 校验调用者对该预设可见；不可见统一抛 404。
      await this.presetService.getVisible(user, query.presetId);
      presetIds = [query.presetId];
    } else {
      const presets = await this.presetRepo.find({
        where: [{ visibility: "team" }, { ownerUserId: user.id }],
      });
      presetIds = presets.map((p) => p.id);
    }

    const rows = await this.scheduleRepo.find({
      where: presetIds.length ? { presetId: In(presetIds) } : {},
      order: { nextRunAt: "ASC" },
    });
    return { items: rows.map(this.toView), total: rows.length };
  }

  // ── 写面 ──────────────────────────────────────────────────────────────

  /** 为某条预设新建计划；仅预设属主或 ADMIN。 */
  async create(
    user: AuthUser,
    dto: CreateRunPresetScheduleDto,
  ): Promise<RunPresetScheduleView> {
    const preset = await this.presetService.getVisible(user, dto.presetId);
    this.assertOwnerOrAdmin(user, preset);

    const cron = this.validateCron(dto.cronExpression);
    const enabled = dto.enabled ?? true;
    const nextRunAt = enabled ? computeNextCronFirePoint(cron) : null;
    if (enabled && !nextRunAt) {
      throw new RunPresetsError("RUN_PRESET_INVALID_PARAMS", {
        detail: "cron 表达式无可预测的下次落点",
      });
    }

    const row = this.scheduleRepo.create({
      presetId: preset.id,
      cronExpression: cron,
      enabled,
      nextRunAt,
      lastRunAt: null,
      lastStatus: null,
      lastError: null,
      createdBy: `user:${user.id}`,
    });
    // adr-026-exempt: 新建实体首次落库 INSERT（新主键，不覆盖既有行状态）。
    const saved = await this.scheduleRepo.save(row);
    await this.recordAudit("run_preset.schedule_create", saved.id, {
      presetId: preset.id,
    });
    return this.toView(saved);
  }

  /** 局部更新 cron / 启停；仅属主或 ADMIN。 */
  async update(
    user: AuthUser,
    id: string,
    dto: UpdateRunPresetScheduleDto,
  ): Promise<RunPresetScheduleView> {
    const row = await this.getOwnedOrThrow(user, id);

    let cron = row.cronExpression;
    if (dto.cronExpression !== undefined) {
      cron = this.validateCron(dto.cronExpression);
    }
    const enabled = dto.enabled ?? row.enabled;
    const nextRunAt = enabled ? computeNextCronFirePoint(cron) : null;

    // 条件谓词带 presetId：更新命中本属主预设下的计划行。
    await this.scheduleRepo.update(
      { id, presetId: row.presetId },
      { cronExpression: cron, enabled, nextRunAt },
    );
    const updated = await this.scheduleRepo.findOne({ where: { id } });
    await this.recordAudit("run_preset.schedule_update", id, {
      fields: Object.keys(dto ?? {}),
    });
    return this.toView(updated ?? row);
  }

  /** 启停翻转；重新算下次落点。仅属主或 ADMIN。 */
  async toggle(user: AuthUser, id: string): Promise<RunPresetScheduleView> {
    const row = await this.getOwnedOrThrow(user, id);
    const enabled = !row.enabled;
    const nextRunAt = enabled
      ? computeNextCronFirePoint(row.cronExpression)
      : null;

    await this.scheduleRepo.update(
      { id, presetId: row.presetId },
      { enabled, nextRunAt },
    );
    const updated = await this.scheduleRepo.findOne({ where: { id } });
    await this.recordAudit("run_preset.schedule_toggle", id, { enabled });
    return this.toView(updated ?? row);
  }

  /** 删除计划；仅属主或 ADMIN。 */
  async remove(user: AuthUser, id: string): Promise<void> {
    const row = await this.getOwnedOrThrow(user, id);
    // 条件谓词带 presetId：删除仅命中本属主预设下的计划行。
    await this.scheduleRepo.delete({ id, presetId: row.presetId });
    await this.recordAudit("run_preset.schedule_delete", id, {
      presetId: row.presetId,
    });
  }

  // ── 定时扫描（runner）──────────────────────────────────────────────────

  /** 每分钟扫描到期计划；leader 门禁 + guardedCron 异常闸。 */
  @Cron("* * * * *")
  async scanDue(): Promise<void> {
    if (this.leaderGate && !this.leaderGate.isLeader) {
      this.logger.debug("run preset schedule scanDue skipped: not the leader");
      return;
    }
    await guardedCron("runPreset.schedule.scanDue", this.logger, () =>
      this.scanDueBody(),
    );
  }

  /** scanDue 的函数体（与 @Cron 方法分开：可测 + 被异常闸包裹）。 */
  async scanDueBody(now: Date = new Date()): Promise<void> {
    const due = await this.scheduleRepo.find({
      where: { enabled: true, nextRunAt: LessThanOrEqual(now) },
      order: { nextRunAt: "ASC" },
      take: SCHEDULE_SCAN_LIMIT,
    });
    for (const schedule of due) {
      await this.processOne(schedule, now);
    }
  }

  /** 单条计划：原子认领 → 派发 → 回写结果；失败也推进落点，不阻塞同轮其它计划。 */
  private async processOne(
    schedule: RunPresetSchedule,
    now: Date,
  ): Promise<void> {
    const nextRunAt = computeNextCronFirePoint(schedule.cronExpression);
    if (!nextRunAt) {
      // 无可预测落点：认领后置 skipped，后续不再拾取。
      await this.scheduleRepo.update(
        { id: schedule.id, enabled: true },
        { nextRunAt: null, lastStatus: "skipped", lastRunAt: now },
      );
      return;
    }

    // 原子认领：SQL 侧区间谓词 `nextRunAt <= now()`。PG 行锁串行化后，第二个并发
    // 事务重评 WHERE 时该计划落点已是未来值 ⇒ 谓词为 false ⇒ affectedRows=0 让位；
    // 不把 JS Date 绑回 timestamptz 做 `=` 等值比较（驱动序列化差异会导致不命中）。
    const claimed = await this.scheduleRepo
      .createQueryBuilder()
      .update(RunPresetSchedule)
      .set({ nextRunAt, lastRunAt: now, lastError: null })
      .where('"id" = :id', { id: schedule.id })
      .andWhere('"enabled" = true')
      .andWhere('"nextRunAt" <= now()')
      .execute();
    if (claimed.affected !== 1) return;

    const preset = await this.presetRepo.findOne({
      where: { id: schedule.presetId },
    });
    if (!preset) {
      await this.markFailed(schedule, "目标预设不存在");
      return;
    }

    const actor: AuthUser = {
      id: preset.ownerUserId,
      username: `user:${preset.ownerUserId}`,
      email: "",
      role: UserRole.USER,
      isActive: true,
    };

    try {
      await this.presetService.runById(actor, preset.id, {});
      // 条件谓词带 presetId：状态回写命中本预设下的计划行，非单键 id 状态写。
      await this.scheduleRepo.update(
        { id: schedule.id, presetId: schedule.presetId },
        { lastStatus: "triggered", lastError: null },
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      await this.markFailed(schedule, message);
      this.logger.warn(`run preset schedule ${schedule.id} failed: ${message}`);
    }
  }

  private async markFailed(
    schedule: RunPresetSchedule,
    message: string,
  ): Promise<void> {
    const safe = message.slice(0, LAST_ERROR_MAX);
    await this.scheduleRepo.update(
      { id: schedule.id, presetId: schedule.presetId },
      { lastStatus: "failed", lastError: safe },
    );
  }

  // ── 内部谓词与校验 ────────────────────────────────────────────────────

  /** 读取计划并校验属主 / ADMIN；不存在或无权统一 404，越权 403。 */
  private async getOwnedOrThrow(
    user: AuthUser,
    id: string,
  ): Promise<RunPresetSchedule> {
    const row = await this.scheduleRepo.findOne({ where: { id } });
    if (!row) throw new RunPresetsError("RUN_PRESET_NOT_FOUND");
    const preset = await this.presetService.getVisible(user, row.presetId);
    this.assertOwnerOrAdmin(user, preset);
    return row;
  }

  private assertOwnerOrAdmin(user: AuthUser, preset: RunPreset): void {
    if (preset.ownerUserId === user.id || user.role === UserRole.ADMIN) {
      recordOwnershipAssertion("run-preset", "write");
      return;
    }
    throw new RunPresetsError("RUN_PRESET_FORBIDDEN");
  }

  private validateCron(raw: string): string {
    const expr = raw.trim();
    if (!isValidCronExpression(expr)) {
      throw new RunPresetsError("RUN_PRESET_INVALID_PARAMS", {
        detail: "cron 表达式不合法（需 5 段纯数字）",
      });
    }
    return expr;
  }

  private async recordAudit(
    action: string,
    resourceId: string,
    detail: Record<string, unknown>,
  ): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log({
        action,
        resource: "run_preset",
        resourceId,
        detail,
      });
    } catch (err) {
      // 审计旁路 fail-open：留痕失败不回滚业务写。
      this.logger.warn(`audit ${action} failed (fail-open): ${String(err)}`);
    }
  }

  private toView(row: RunPresetSchedule): RunPresetScheduleView {
    return {
      id: row.id,
      presetId: row.presetId,
      cronExpression: row.cronExpression,
      enabled: row.enabled,
      nextRunAt: row.nextRunAt ? row.nextRunAt.toISOString() : null,
      lastRunAt: row.lastRunAt ? row.lastRunAt.toISOString() : null,
      lastStatus: row.lastStatus,
      lastError: row.lastError,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }
}
