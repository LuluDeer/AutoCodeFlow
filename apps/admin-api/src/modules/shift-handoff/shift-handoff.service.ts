import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { DataSource, In, Repository } from "typeorm";

import { AuditService } from "../audit/audit.service";
import { AGENT_TERMINAL_STATUSES } from "../agent/entities/agent-session.entity";
import { OncallService } from "../oncall/oncall.service";
import { User, UserRole } from "../users/entities/user.entity";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { recordOwnershipAssertion } from "../../common/guards/ownership-assertion.store";
import { ShiftHandoffError } from "./shift-handoff.errors";
import {
  SHIFT_HANDOFF_OPEN_TASK_LIMIT,
  ShiftHandoff,
  type ShiftHandoffContext,
  type ShiftHandoffOpenTaskRef,
  type ShiftHandoffStatus,
} from "./entities/shift-handoff.entity";
import type {
  CreateShiftHandoffDto,
  CurrentShiftHandoffsQueryDto,
  ListShiftHandoffsQueryDto,
  UpdateShiftHandoffDto,
} from "./dto/shift-handoff.dto";

/** GET /shift-handoffs/current 单次返回上限（当前待接收交接单）。 */
const CURRENT_LIMIT = 20;

/** 终态集合的字面量片段（值来自实体常量，避免与状态机漂移）。 */
const TERMINAL_STATUS_SQL = AGENT_TERMINAL_STATUSES.map(
  (status) => `'${status}'`,
).join(", ");

/**
 * W6-2 班次交接服务。
 *
 * 归属口径：`fromUserId` / `toUserId` 均为用户标识字符串（本表 varchar(64)），
 * 服务层统一落 `String(user.id)`，因此「是不是交班人 / 接班人」是一次字符串
 * 等值比较。读 / 改一律按当前 JWT 用户隔离：非管理员只能看见自己交班或接班的
 * 交接单，越权读 / 改返回 404（不暴露存在性）；ack 是唯一按 403 拒绝的写面
 * （语义是「你不是这张单的接班人」，前端需要能区分）。
 *
 * 状态机：draft --publish--> published --ack--> acknowledged；ack 也接受
 * 直接从 draft 接收（值班现场常有「建单即交接」）。所有迁移走条件 UPDATE
 * （ADR-026），并发重复 ack 只有一方 affected=1，另一方拿到 ALREADY_ACK。
 *
 * 快照采集（buildContext）全部只读：单个分区失败只把分区名记进 `degraded`
 * 并降级为 0 / 空列表，绝不阻断建单，也绝不把失败伪装成「真的没有」。
 */
@Injectable()
export class ShiftHandoffService {
  private readonly logger = new Logger(ShiftHandoffService.name);

  constructor(
    @InjectRepository(ShiftHandoff)
    private readonly repo: Repository<ShiftHandoff>,
    @InjectRepository(User)
    private readonly users: Repository<User>,
    private readonly dataSource: DataSource,
    @Optional()
    private readonly oncall?: OncallService | null,
    @Optional()
    private readonly audit?: AuditService | null,
  ) {}

  // ── 读面 ────────────────────────────────────────────────────────────────

  /** 交接单分页：非管理员恒按「我交班 / 我接班」收窄；管理员可看全量。 */
  async list(user: AuthUser, query: ListShiftHandoffsQueryDto) {
    const qb = this.repo.createQueryBuilder("h");
    const selfScoped = user.role !== UserRole.ADMIN || query.mine === true;
    if (selfScoped) {
      qb.where("(h.fromUserId = :me OR h.toUserId = :me)", {
        me: String(user.id),
      });
    }
    if (query.status) {
      qb.andWhere("h.status = :status", { status: query.status });
    }
    if (query.teamKey) {
      qb.andWhere("h.teamKey = :teamKey", { teamKey: query.teamKey });
    }
    qb.orderBy("h.handoffAt", "DESC")
      .addOrderBy("h.createdAt", "DESC")
      .skip((query.page - 1) * query.pageSize)
      .take(query.pageSize);
    const [rows, total] = await qb.getManyAndCount();
    const items = rows.map((row) => this.toView(row));
    return {
      list: items,
      items,
      total,
      page: query.page,
      pageSize: query.pageSize,
      totalPages: Math.ceil(total / query.pageSize),
    };
  }

  /**
   * 当前待接收交接单（published，按 `handoffAt` 倒序，最多 20 条）。
   * 非管理员只看接班人是自己的；管理员可加 `teamKey` 看某团队的待接收队列。
   */
  async getCurrent(user: AuthUser, query: CurrentShiftHandoffsQueryDto) {
    const qb = this.repo.createQueryBuilder("h").where("h.status = :status", {
      status: "published",
    });
    if (user.role !== UserRole.ADMIN) {
      qb.andWhere("h.toUserId = :me", { me: String(user.id) });
    }
    if (query.teamKey) {
      qb.andWhere("h.teamKey = :teamKey", { teamKey: query.teamKey });
    }
    qb.orderBy("h.handoffAt", "DESC").take(CURRENT_LIMIT);
    const rows = await qb.getMany();
    return { items: rows.map((row) => this.toView(row)) };
  }

  /** 交接单详情；非本人相关且非管理员一律 404（不暴露存在性）。 */
  async getOne(user: AuthUser, id: string) {
    const row = await this.getEntity(id);
    if (!this.canRead(user, row)) {
      throw new ShiftHandoffError("SHIFT_HANDOFF_NOT_FOUND", { id });
    }
    return this.toView(row);
  }

  /** 预览本次交班的自动快照（不落库；与建单同一采集口径）。 */
  async previewContext(user: AuthUser): Promise<ShiftHandoffContext> {
    return this.buildContext(String(user.id), user);
  }

  // ── 写面 ────────────────────────────────────────────────────────────────

  /** 建交接单：缺省 draft，交班人恒为当前用户，快照由 buildContext 自动采集。 */
  async create(user: AuthUser, dto: CreateShiftHandoffDto) {
    const fromUserId = String(user.id);
    const toUserId = dto.toUserId
      ? await this.resolveReceiver(dto.toUserId)
      : null;
    const context = await this.buildContext(fromUserId, user);
    const handoffAt = dto.handoffAt ? new Date(dto.handoffAt) : new Date();

    const entity = this.repo.create({
      teamKey: dto.teamKey?.trim() || null,
      shiftLabel: dto.shiftLabel.trim(),
      fromUserId,
      toUserId,
      status: "draft",
      summary: dto.summary?.trim() ?? "",
      context,
      handoffAt,
      publishedAt: null,
      acknowledgedAt: null,
    });
    await this.repo.insert(entity);
    const saved = await this.repo.findOneOrFail({ where: { id: entity.id } });
    await this.writeAudit(user, "shift_handoff.create", saved.id, {
      status: saved.status,
      toUserId: saved.toUserId,
      degraded: saved.context?.degraded ?? [],
    });
    return this.toView(saved);
  }

  /** 仅 draft 阶段可改 summary / teamKey / toUserId；非交班人本人（且非管理员）404。 */
  async update(user: AuthUser, id: string, dto: UpdateShiftHandoffDto) {
    const row = await this.getEntity(id);
    if (!this.isSenderOrAdmin(user, row)) {
      throw new ShiftHandoffError("SHIFT_HANDOFF_NOT_FOUND", { id });
    }
    // 资源串必须是字面量：write-guard-coverage 的落证扫描只认 `recordOwnershipAssertion("<resource>", …)`。
    recordOwnershipAssertion("shift-handoff", "write");
    if (row.status !== "draft") {
      throw new ShiftHandoffError("SHIFT_HANDOFF_INVALID_STATE", {
        status: row.status,
      });
    }

    const patch: Partial<ShiftHandoff> = {};
    if (dto.summary !== undefined) patch.summary = dto.summary.trim();
    if (dto.teamKey !== undefined) patch.teamKey = dto.teamKey.trim() || null;
    if (dto.toUserId !== undefined) {
      patch.toUserId = dto.toUserId.trim()
        ? await this.resolveReceiver(dto.toUserId)
        : null;
    }

    const res = await this.repo.update({ id, status: "draft" }, patch);
    if ((res.affected ?? 0) === 0) {
      throw new ShiftHandoffError("SHIFT_HANDOFF_INVALID_STATE", {
        status: row.status,
      });
    }
    const saved = await this.repo.findOneOrFail({ where: { id } });
    await this.writeAudit(user, "shift_handoff.update", id, {
      fields: Object.keys(patch),
      toUserId: saved.toUserId,
    });
    return this.toView(saved);
  }

  /** draft → published：必须已指定且仍有效的接班人。 */
  async publish(user: AuthUser, id: string) {
    const row = await this.getEntity(id);
    if (!this.isSenderOrAdmin(user, row)) {
      throw new ShiftHandoffError("SHIFT_HANDOFF_NOT_FOUND", { id });
    }
    // 资源串必须是字面量：write-guard-coverage 的落证扫描只认 `recordOwnershipAssertion("<resource>", …)`。
    recordOwnershipAssertion("shift-handoff", "write");
    if (row.status !== "draft") {
      throw new ShiftHandoffError(
        row.status === "acknowledged"
          ? "SHIFT_HANDOFF_ALREADY_ACK"
          : "SHIFT_HANDOFF_INVALID_STATE",
        row.status === "acknowledged" ? { id } : { status: row.status },
      );
    }
    if (!row.toUserId) {
      throw new ShiftHandoffError("SHIFT_HANDOFF_RECEIVER_REQUIRED");
    }
    await this.assertReceiverActive(row.toUserId);

    const res = await this.repo.update(
      { id, status: "draft" },
      { status: "published", publishedAt: new Date() },
    );
    if ((res.affected ?? 0) === 0) {
      const latest = await this.getEntity(id);
      throw new ShiftHandoffError(
        latest.status === "acknowledged"
          ? "SHIFT_HANDOFF_ALREADY_ACK"
          : "SHIFT_HANDOFF_INVALID_STATE",
        latest.status === "acknowledged" ? { id } : { status: latest.status },
      );
    }
    const saved = await this.repo.findOneOrFail({ where: { id } });
    await this.writeAudit(user, "shift_handoff.publish", id, {
      toUserId: saved.toUserId,
    });
    return this.toView(saved);
  }

  /**
   * 接收：只有接班人本人或管理员可做；CAS `draft|published → acknowledged`，
   * 并发重复 ack 只有一次成功，后到者拿到 ALREADY_ACK。
   */
  async ack(user: AuthUser, id: string) {
    const row = await this.getEntity(id);
    if (!this.isReceiverOrAdmin(user, row)) {
      throw new ShiftHandoffError("SHIFT_HANDOFF_FORBIDDEN", { id });
    }
    // 资源串必须是字面量：write-guard-coverage 的落证扫描只认 `recordOwnershipAssertion("<resource>", …)`。
    recordOwnershipAssertion("shift-handoff", "write");

    const res = await this.repo.update(
      { id, status: In<ShiftHandoffStatus>(["draft", "published"]) },
      { status: "acknowledged", acknowledgedAt: new Date() },
    );
    if ((res.affected ?? 0) === 0) {
      const latest = await this.getEntity(id);
      throw new ShiftHandoffError(
        latest.status === "acknowledged"
          ? "SHIFT_HANDOFF_ALREADY_ACK"
          : "SHIFT_HANDOFF_INVALID_STATE",
        latest.status === "acknowledged" ? { id } : { status: latest.status },
      );
    }
    const saved = await this.repo.findOneOrFail({ where: { id } });
    await this.writeAudit(user, "shift_handoff.ack", id, {
      fromUserId: saved.fromUserId,
    });
    return this.toView(saved);
  }

  // ── 快照采集 ────────────────────────────────────────────────────────────

  /**
   * 自动采集交接快照（全部只读、逐分区降级）。
   *
   * 可见性：未结任务只取 `ownerUserId = fromUserId` 的任务；待审批 / 活跃会话
   * 对管理员统计全量，对普通用户只统计其名下（`agent_sessions.createdBy =
   * user:<username>`）的数据——不把全组织的审批与运行态数字透给普通账号。
   */
  async buildContext(
    fromUserId: string,
    viewer: AuthUser,
  ): Promise<ShiftHandoffContext> {
    const degraded: string[] = [];
    const context: ShiftHandoffContext = {
      openTasks: { count: 0, items: [] },
      pendingApprovals: { count: 0 },
      activeSessions: { count: 0 },
      oncall: [],
      collectedAt: new Date().toISOString(),
      degraded,
    };

    const ownerId = Number(fromUserId);
    if (Number.isInteger(ownerId) && ownerId > 0) {
      try {
        const [countRows, itemRows] = await Promise.all([
          this.dataSource.query(
            `SELECT count(*)::int AS count FROM "tasks"
              WHERE "ownerUserId" = $1 AND status <> 'deleted'`,
            [ownerId],
          ) as Promise<Array<Record<string, unknown>>>,
          this.dataSource.query(
            `SELECT id, name, status FROM "tasks"
              WHERE "ownerUserId" = $1 AND status <> 'deleted'
              ORDER BY COALESCE("lastTriggerTime", "createdAt") DESC
              LIMIT $2`,
            [ownerId, SHIFT_HANDOFF_OPEN_TASK_LIMIT],
          ) as Promise<Array<Record<string, unknown>>>,
        ]);
        context.openTasks = {
          count: this.toCount(countRows),
          items: itemRows.map((row): ShiftHandoffOpenTaskRef => ({
            id: String(row.id),
            name: String(row.name ?? ""),
            status: String(row.status ?? ""),
          })),
        };
      } catch (err: unknown) {
        degraded.push("openTasks");
        this.warnDegraded("openTasks", err);
      }
    }

    const scoped = viewer.role !== UserRole.ADMIN;
    try {
      const rows = (await this.dataSource.query(
        scoped
          ? `SELECT count(*)::int AS count FROM "agent_approvals" a
              JOIN "agent_sessions" s ON s.id = a."sessionId"
              WHERE a.status = 'pending' AND s."createdBy" IN ($1, $2)`
          : `SELECT count(*)::int AS count FROM "agent_approvals" WHERE status = 'pending'`,
        scoped ? [`user:${viewer.username}`, `user:${viewer.id}`] : [],
      )) as Array<Record<string, unknown>>;
      context.pendingApprovals = { count: this.toCount(rows) };
    } catch (err: unknown) {
      degraded.push("pendingApprovals");
      this.warnDegraded("pendingApprovals", err);
    }

    try {
      const rows = (await this.dataSource.query(
        scoped
          ? `SELECT count(*)::int AS count FROM "agent_sessions"
              WHERE status NOT IN (${TERMINAL_STATUS_SQL})
                AND "createdBy" IN ($1, $2)`
          : `SELECT count(*)::int AS count FROM "agent_sessions"
              WHERE status NOT IN (${TERMINAL_STATUS_SQL})`,
        scoped ? [`user:${viewer.username}`, `user:${viewer.id}`] : [],
      )) as Array<Record<string, unknown>>;
      context.activeSessions = { count: this.toCount(rows) };
    } catch (err: unknown) {
      degraded.push("activeSessions");
      this.warnDegraded("activeSessions", err);
    }

    if (this.oncall) {
      try {
        const current = await this.oncall.getCurrent();
        context.oncall = current.map((row) => ({
          scheduleId: row.scheduleId,
          name: row.name,
          userId: row.userId,
          via: row.via,
        }));
      } catch (err: unknown) {
        degraded.push("oncall");
        this.warnDegraded("oncall", err);
      }
    }
    return context;
  }

  // ── 内部辅助 ────────────────────────────────────────────────────────────

  private async getEntity(id: string): Promise<ShiftHandoff> {
    const row = await this.repo.findOne({ where: { id } });
    if (!row) throw new ShiftHandoffError("SHIFT_HANDOFF_NOT_FOUND", { id });
    return row;
  }

  private isSenderOrAdmin(user: AuthUser, row: ShiftHandoff): boolean {
    return user.role === UserRole.ADMIN || row.fromUserId === String(user.id);
  }

  private isReceiverOrAdmin(user: AuthUser, row: ShiftHandoff): boolean {
    return user.role === UserRole.ADMIN || row.toUserId === String(user.id);
  }

  private canRead(user: AuthUser, row: ShiftHandoff): boolean {
    if (user.role === UserRole.ADMIN) return true;
    const me = String(user.id);
    return row.fromUserId === me || row.toUserId === me;
  }

  /**
   * 接班人归一化：支持 `users.id`（数字或数字串）与用户名。
   * 不存在 / 已停用一律 400（建单阶段就挡掉，避免发布时才发现）。
   */
  private async resolveReceiver(raw: string): Promise<string> {
    const value = raw.trim();
    if (!value) {
      throw new ShiftHandoffError("SHIFT_HANDOFF_RECEIVER_INVALID", {
        toUserId: value,
      });
    }
    const numeric = Number(value);
    const where = Number.isInteger(numeric)
      ? [{ id: numeric }, { username: value }]
      : [{ username: value }];
    const found = await this.users.findOne({ where });
    if (!found || !found.isActive) {
      throw new ShiftHandoffError("SHIFT_HANDOFF_RECEIVER_INVALID", {
        toUserId: value,
      });
    }
    return String(found.id);
  }

  /** 发布前复核：接班人账号仍存在且启用。 */
  private async assertReceiverActive(toUserId: string): Promise<void> {
    const numeric = Number(toUserId);
    const found = Number.isInteger(numeric)
      ? await this.users.findOne({ where: { id: numeric } })
      : null;
    if (!found || !found.isActive) {
      throw new ShiftHandoffError("SHIFT_HANDOFF_RECEIVER_INVALID", {
        toUserId,
      });
    }
  }

  private toCount(rows: Array<Record<string, unknown>>): number {
    const value = Number(rows[0]?.count ?? 0);
    return Number.isFinite(value) ? value : 0;
  }

  private warnDegraded(section: string, err: unknown): void {
    const reason = err instanceof Error ? err.message : String(err);
    this.logger.warn(`shift-handoff context ${section} degraded: ${reason}`);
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
        resource: "shift_handoff",
        resourceId,
        userId: user.id,
        username: user.username,
        detail,
      });
    } catch (err) {
      this.logger.warn(`audit ${action} failed (fail-open): ${String(err)}`);
    }
  }

  private toView(row: ShiftHandoff) {
    return {
      id: row.id,
      teamKey: row.teamKey,
      shiftLabel: row.shiftLabel,
      fromUserId: row.fromUserId,
      toUserId: row.toUserId,
      status: row.status,
      summary: row.summary,
      context: row.context,
      handoffAt: row.handoffAt,
      publishedAt: row.publishedAt,
      acknowledgedAt: row.acknowledgedAt,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }
}
