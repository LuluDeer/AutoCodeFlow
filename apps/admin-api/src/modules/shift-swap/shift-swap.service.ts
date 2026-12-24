import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { randomUUID } from "node:crypto";
import { DataSource, In, Repository, type FindOptionsWhere } from "typeorm";

import {
  clampPage,
  clampPageSize,
} from "../../common/utils/pagination-bounds.util";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { AuditService } from "../audit/audit.service";
import { OncallService } from "../oncall/oncall.service";
import { OncallOverride } from "../oncall/entities/oncall-override.entity";
import { User, UserRole } from "../users/entities/user.entity";
import { ShiftSwap, type ShiftSwapStatus } from "./entities/shift-swap.entity";
import { ShiftSwapError } from "./shift-swap.errors";
import { CreateShiftSwapDto } from "./dto/create-shift-swap.dto";
import { DecideShiftSwapDto } from "./dto/decide-shift-swap.dto";
import {
  ListShiftSwapsQueryDto,
  type ShiftSwapScope,
} from "./dto/list-shift-swaps-query.dto";
import { ShiftSwapListDto, ShiftSwapViewDto } from "./dto/shift-swap-view.dto";

/** oncall_overrides.reason 列宽（varchar(255)）。 */
const OVERRIDE_REASON_MAX = 255;

/**
 * W7-5：换班申请与审批服务。
 *
 * 状态机（全部迁移走条件 UPDATE，并发重复操作只有一方成功）：
 *   pending_peer --accept--> pending_admin --approve--> approved
 *   pending_peer --reject--> rejected
 *   pending_peer|pending_admin --cancel--> cancelled
 *   pending_admin --admin_reject--> rejected
 *
 * 归属口径：
 *  - 可见（详情）= 申请人 / 目标人 / ADMIN；不可见与不存在同形 404；
 *  - accept / reject 仅目标人本人（非目标人 403）；
 *  - cancel 仅申请人本人（非申请人 403）；
 *  - decide 仅 ADMIN（控制器 @Roles + 服务层二次校验）。
 *
 * 管理员批准时在同一事务内：先条件 UPDATE `pending_admin → approved`（命中
 * 0 行即 409），再插入一条 `oncall_overrides` 并回填 `overrideId`；覆盖行写入
 * 失败整笔回滚并抛 `SHIFT_SWAP_OVERRIDE_FAILED`。
 *
 * 审计走 @Optional() AuditService（fail-open，缺席不阻断主链）。
 */
@Injectable()
export class ShiftSwapService {
  private readonly logger = new Logger(ShiftSwapService.name);

  constructor(
    @InjectRepository(ShiftSwap)
    private readonly swaps: Repository<ShiftSwap>,
    @InjectRepository(User)
    private readonly users: Repository<User>,
    private readonly dataSource: DataSource,
    @Optional()
    private readonly oncall?: OncallService | null,
    @Optional()
    private readonly audit?: AuditService | null,
  ) {}

  // ── 读面 ────────────────────────────────────────────────────────────────

  /** 分页列表：按 createdAt 倒序；scope 缺省 mine。 */
  async list(
    user: AuthUser,
    query: ListShiftSwapsQueryDto,
  ): Promise<ShiftSwapListDto> {
    const page = clampPage(query.page);
    const pageSize = clampPageSize(query.pageSize);
    const scope: ShiftSwapScope = query.scope ?? "mine";
    if (scope === "all" && user.role !== UserRole.ADMIN) {
      throw new ShiftSwapError("SHIFT_SWAP_FORBIDDEN");
    }

    let where: FindOptionsWhere<ShiftSwap> | FindOptionsWhere<ShiftSwap>[];
    if (scope === "all") {
      where = {};
    } else if (scope === "to_review") {
      where = { targetUserId: user.id, status: "pending_peer" };
    } else {
      where = [{ requesterUserId: user.id }, { targetUserId: user.id }];
    }

    const [rows, total] = await this.swaps.findAndCount({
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

  /** 详情：仅申请人 / 目标人 / ADMIN 可见，其他 404（不泄露存在性）。 */
  async get(user: AuthUser, id: string): Promise<ShiftSwapViewDto> {
    const row = await this.swaps.findOne({ where: { id } });
    if (!row || !this.canView(user, row)) {
      throw new ShiftSwapError("SHIFT_SWAP_NOT_FOUND");
    }
    return this.toView(row);
  }

  // ── 写面 ────────────────────────────────────────────────────────────────

  /** 发起换班申请：目标人不能是自己，窗口合法，值班表与目标用户存在。 */
  async create(
    user: AuthUser,
    dto: CreateShiftSwapDto,
  ): Promise<ShiftSwapViewDto> {
    if (dto.targetUserId === user.id) {
      throw new ShiftSwapError("SHIFT_SWAP_SELF_TARGET");
    }

    const startsAt = new Date(dto.startsAt);
    const endsAt = new Date(dto.endsAt);
    if (
      Number.isNaN(startsAt.getTime()) ||
      Number.isNaN(endsAt.getTime()) ||
      endsAt.getTime() <= startsAt.getTime()
    ) {
      throw new ShiftSwapError("SHIFT_SWAP_INVALID_WINDOW");
    }

    if (this.oncall) {
      try {
        await this.oncall.getSchedule(dto.scheduleId);
      } catch (err: unknown) {
        this.logger.warn(
          `shift-swap schedule check failed (${dto.scheduleId}): ${this.errText(err)}`,
        );
        throw new ShiftSwapError("SHIFT_SWAP_SCHEDULE_NOT_FOUND", {
          scheduleId: dto.scheduleId,
        });
      }
    }

    const target = await this.users.findOne({
      where: { id: dto.targetUserId },
    });
    if (!target || !target.isActive) {
      throw new ShiftSwapError("SHIFT_SWAP_TARGET_NOT_FOUND", {
        targetUserId: dto.targetUserId,
      });
    }

    const id = randomUUID();
    const entity = this.swaps.create({
      id,
      scheduleId: dto.scheduleId,
      requesterUserId: user.id,
      targetUserId: dto.targetUserId,
      startsAt,
      endsAt,
      reason: this.normalizeText(dto.reason),
      status: "pending_peer",
      peerRespondedAt: null,
      adminDecidedByUserId: null,
      adminDecidedAt: null,
      adminNote: null,
      overrideId: null,
    });
    await this.swaps.insert(entity);
    const saved = await this.swaps.findOneOrFail({ where: { id } });
    await this.writeAudit(user, "shift_swap.create", saved.id, {
      scheduleId: saved.scheduleId,
      targetUserId: saved.targetUserId,
      startsAt: saved.startsAt,
      endsAt: saved.endsAt,
    });
    return this.toView(saved);
  }

  /** 目标人同意：pending_peer → pending_admin，写 peerRespondedAt。 */
  async accept(user: AuthUser, id: string): Promise<ShiftSwapViewDto> {
    const row = await this.load(id);
    if (row.targetUserId !== user.id) {
      throw new ShiftSwapError("SHIFT_SWAP_FORBIDDEN");
    }
    const res = await this.swaps.update(
      { id, status: "pending_peer" },
      { status: "pending_admin", peerRespondedAt: new Date() },
    );
    if ((res.affected ?? 0) === 0) {
      throw new ShiftSwapError("SHIFT_SWAP_INVALID_STATE", {
        status: await this.latestStatus(id, row.status),
      });
    }
    const saved = await this.swaps.findOneOrFail({ where: { id } });
    await this.writeAudit(user, "shift_swap.accept", id, {
      scheduleId: saved.scheduleId,
      requesterUserId: saved.requesterUserId,
    });
    return this.toView(saved);
  }

  /** 目标人拒绝：pending_peer → rejected，写 peerRespondedAt。 */
  async reject(user: AuthUser, id: string): Promise<ShiftSwapViewDto> {
    const row = await this.load(id);
    if (row.targetUserId !== user.id) {
      throw new ShiftSwapError("SHIFT_SWAP_FORBIDDEN");
    }
    const res = await this.swaps.update(
      { id, status: "pending_peer" },
      { status: "rejected", peerRespondedAt: new Date() },
    );
    if ((res.affected ?? 0) === 0) {
      throw new ShiftSwapError("SHIFT_SWAP_INVALID_STATE", {
        status: await this.latestStatus(id, row.status),
      });
    }
    const saved = await this.swaps.findOneOrFail({ where: { id } });
    await this.writeAudit(user, "shift_swap.reject", id, {
      scheduleId: saved.scheduleId,
      requesterUserId: saved.requesterUserId,
    });
    return this.toView(saved);
  }

  /** 申请人撤销：pending_peer | pending_admin → cancelled。 */
  async cancel(user: AuthUser, id: string): Promise<ShiftSwapViewDto> {
    const row = await this.load(id);
    if (row.requesterUserId !== user.id) {
      throw new ShiftSwapError("SHIFT_SWAP_FORBIDDEN");
    }
    const res = await this.swaps.update(
      {
        id,
        status: In<ShiftSwapStatus>(["pending_peer", "pending_admin"]),
      },
      { status: "cancelled" },
    );
    if ((res.affected ?? 0) === 0) {
      throw new ShiftSwapError("SHIFT_SWAP_INVALID_STATE", {
        status: await this.latestStatus(id, row.status),
      });
    }
    const saved = await this.swaps.findOneOrFail({ where: { id } });
    await this.writeAudit(user, "shift_swap.cancel", id, {
      scheduleId: saved.scheduleId,
      targetUserId: saved.targetUserId,
    });
    return this.toView(saved);
  }

  /**
   * 管理员审批：approve 同事务条件写 + 落值班覆盖 + 回填 overrideId；
   * reject 仅条件写状态与审批字段。重复 / 非 pending_admin 一律 409。
   */
  async decide(
    user: AuthUser,
    id: string,
    dto: DecideShiftSwapDto,
  ): Promise<ShiftSwapViewDto> {
    if (user.role !== UserRole.ADMIN) {
      throw new ShiftSwapError("SHIFT_SWAP_FORBIDDEN");
    }
    const row = await this.load(id);
    const note = this.normalizeText(dto.note);
    const decidedAt = new Date();

    if (dto.decision === "approve") {
      const overrideId = randomUUID();
      try {
        await this.dataSource.transaction(async (manager) => {
          const swapRepo = manager.getRepository(ShiftSwap);
          const res = await swapRepo.update(
            { id, status: "pending_admin" },
            {
              status: "approved",
              adminDecidedByUserId: user.id,
              adminDecidedAt: decidedAt,
              adminNote: note,
              overrideId,
            },
          );
          if ((res.affected ?? 0) === 0) {
            const latest = await swapRepo.findOne({ where: { id } });
            throw new ShiftSwapError("SHIFT_SWAP_INVALID_STATE", {
              status: latest?.status ?? row.status,
            });
          }
          const overrideRepo = manager.getRepository(OncallOverride);
          await overrideRepo.insert({
            id: overrideId,
            scheduleId: row.scheduleId,
            userId: row.targetUserId,
            startsAt: row.startsAt,
            endsAt: row.endsAt,
            reason: this.buildOverrideReason(row),
          });
        });
      } catch (err: unknown) {
        if (err instanceof ShiftSwapError) throw err;
        this.logger.warn(
          `shift-swap approve override failed (${id}): ${this.errText(err)}`,
        );
        throw new ShiftSwapError("SHIFT_SWAP_OVERRIDE_FAILED");
      }
      const saved = await this.swaps.findOneOrFail({ where: { id } });
      await this.writeAudit(user, "shift_swap.approve", id, {
        scheduleId: saved.scheduleId,
        targetUserId: saved.targetUserId,
        overrideId,
      });
      return this.toView(saved);
    }

    const res = await this.swaps.update(
      { id, status: "pending_admin" },
      {
        status: "rejected",
        adminDecidedByUserId: user.id,
        adminDecidedAt: decidedAt,
        adminNote: note,
      },
    );
    if ((res.affected ?? 0) === 0) {
      throw new ShiftSwapError("SHIFT_SWAP_INVALID_STATE", {
        status: await this.latestStatus(id, row.status),
      });
    }
    const saved = await this.swaps.findOneOrFail({ where: { id } });
    await this.writeAudit(user, "shift_swap.admin_reject", id, {
      scheduleId: saved.scheduleId,
      targetUserId: saved.targetUserId,
    });
    return this.toView(saved);
  }

  // ── 内部辅助 ────────────────────────────────────────────────────────────

  private async load(id: string): Promise<ShiftSwap> {
    const row = await this.swaps.findOne({ where: { id } });
    if (!row) throw new ShiftSwapError("SHIFT_SWAP_NOT_FOUND", { id });
    return row;
  }

  private canView(user: AuthUser, row: ShiftSwap): boolean {
    if (user.role === UserRole.ADMIN) return true;
    return row.requesterUserId === user.id || row.targetUserId === user.id;
  }

  /** 条件写落空后回读最新状态，用于 409 文案参数（读不到则回落旧快照）。 */
  private async latestStatus(
    id: string,
    fallback: ShiftSwapStatus,
  ): Promise<ShiftSwapStatus> {
    const latest = await this.swaps.findOne({ where: { id } });
    return latest?.status ?? fallback;
  }

  private normalizeText(raw: string | null | undefined): string | null {
    if (raw === null || raw === undefined) return null;
    const text = raw.trim();
    return text ? text : null;
  }

  /** 值班覆盖原因：`换班：#申请人 → #目标人`，有原原因时追加并截断到列宽。 */
  private buildOverrideReason(row: ShiftSwap): string {
    const base = `换班：#${row.requesterUserId} → #${row.targetUserId}`;
    const full = row.reason ? `${base}：${row.reason}` : base;
    return full.slice(0, OVERRIDE_REASON_MAX);
  }

  private errText(err: unknown): string {
    return err instanceof Error ? err.message : String(err);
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
        resource: "shift_swap",
        resourceId,
        userId: user.id,
        username: user.username,
        detail,
      });
    } catch (err: unknown) {
      this.logger.warn(
        `audit ${action} failed (fail-open): ${this.errText(err)}`,
      );
    }
  }

  private toView(row: ShiftSwap): ShiftSwapViewDto {
    return {
      id: row.id,
      scheduleId: row.scheduleId,
      requesterUserId: row.requesterUserId,
      targetUserId: row.targetUserId,
      startsAt: row.startsAt,
      endsAt: row.endsAt,
      reason: row.reason,
      status: row.status,
      peerRespondedAt: row.peerRespondedAt,
      adminDecidedByUserId: row.adminDecidedByUserId,
      adminDecidedAt: row.adminDecidedAt,
      adminNote: row.adminNote,
      overrideId: row.overrideId,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }
}
