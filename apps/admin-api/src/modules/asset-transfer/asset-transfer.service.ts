import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { DataSource, Repository } from "typeorm";

import { AuditService } from "../audit/audit.service";
import { User, UserRole } from "../users/entities/user.entity";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { recordOwnershipAssertion } from "../../common/guards/ownership-assertion.store";
import {
  type AssetTransferItem,
  type AssetTransferResultEntry,
  AssetTransferReport,
} from "./entities/asset-transfer-report.entity";
import {
  ASSET_KINDS,
  PREVIEW_LABEL_LIMIT,
  findAssetKind,
} from "./asset-transfer.registry";
import { AssetTransferError } from "./asset-transfer.errors";
import type {
  CreateTransferDto,
  ListTransfersQueryDto,
  PreviewTransferDto,
} from "./dto/asset-transfer.dto";

@Injectable()
export class AssetTransferService {
  private readonly logger = new Logger(AssetTransferService.name);

  constructor(
    @InjectRepository(AssetTransferReport)
    private readonly repo: Repository<AssetTransferReport>,
    @InjectRepository(User)
    private readonly userRepo: Repository<User>,
    private readonly dataSource: DataSource,
    @Optional() private readonly audit: AuditService | null = null,
  ) {}

  // ---------------------------------------------------------------- 读面

  /** 盘点预览：只统计原持有人名下白名单业务资产，不落库。 */
  async preview(actor: AuthUser, dto: PreviewTransferDto) {
    this.assertInitiatePermission(actor, dto.fromUserId);
    const items = await this.snapshotItems(dto.fromUserId);
    return { items };
  }

  /** 移交记录分页：非管理员只能看与自己相关（发起人 / 原持有人 / 接收人）的报告。 */
  async list(actor: AuthUser, query: ListTransfersQueryDto) {
    const qb = this.repo.createQueryBuilder("r");
    if (actor.role !== UserRole.ADMIN) {
      qb.where(
        "r.fromUserId = :me OR r.toUserId = :me OR r.initiatorId = :me",
        { me: actor.id },
      );
    } else if (query.role && query.role !== "all") {
      const col = query.role === "from" ? "r.fromUserId" : "r.toUserId";
      qb.where(`${col} = :me`, { me: actor.id });
    }

    if (query.role === "from") {
      qb.andWhere("r.fromUserId = :me", { me: actor.id });
    } else if (query.role === "to") {
      qb.andWhere("r.toUserId = :me", { me: actor.id });
    }

    qb.orderBy("r.createdAt", "DESC")
      .skip((query.page - 1) * query.pageSize)
      .take(query.pageSize);
    const [rows, total] = await qb.getManyAndCount();
    return {
      list: rows.map((row) => this.toDto(row)),
      items: rows.map((row) => this.toDto(row)),
      total,
      page: query.page,
      pageSize: query.pageSize,
      totalPages: Math.ceil(total / query.pageSize),
    };
  }

  /** 报告详情：越权枚举拦截（非管理员只能读与自己相关的报告）。 */
  async getOne(actor: AuthUser, id: string) {
    const report = await this.repo.findOne({ where: { id } });
    if (!report) {
      throw new AssetTransferError("ASSET_TRANSFER_NOT_FOUND", { id });
    }
    if (!this.isRelated(actor, report) && actor.role !== UserRole.ADMIN) {
      throw new AssetTransferError("ASSET_TRANSFER_FORBIDDEN");
    }
    return this.toDto(report);
  }

  // ---------------------------------------------------------------- 发起

  /** 发起移交：盘点快照落库，资产归属尚未改变。 */
  async create(actor: AuthUser, dto: CreateTransferDto) {
    this.assertInitiatePermission(actor, dto.fromUserId);
    if (dto.fromUserId === dto.toUserId) {
      throw new AssetTransferError("ASSET_TRANSFER_SELF_TRANSFER");
    }
    const receiver = await this.userRepo.findOne({
      where: { id: dto.toUserId },
    });
    if (!receiver || !receiver.isActive) {
      throw new AssetTransferError("ASSET_TRANSFER_TARGET_INVALID");
    }

    const pending = await this.repo.findOne({
      where: { fromUserId: dto.fromUserId, status: "pending_confirmation" },
    });
    if (pending) {
      throw new AssetTransferError("ASSET_TRANSFER_PENDING_EXISTS");
    }

    const items = await this.snapshotItems(dto.fromUserId);
    const report = this.repo.create({
      fromUserId: dto.fromUserId,
      toUserId: dto.toUserId,
      initiatorId: actor.id,
      status: "pending_confirmation",
      reason: dto.reason?.trim() || null,
      items,
    });
    // adr-026-exempt: 新建实体首次落库 INSERT（新主键，不覆盖既有行状态）
    await this.repo.save(report);
    await this.writeAudit("asset_transfer.create", actor, report);
    return this.toDto(report);
  }

  // ---------------------------------------------------------------- 确认 / 拒绝 / 取消

  /** 接收人（或管理员）确认接收：事务内先认领状态，再按快照 ids 逐项过户。 */
  async confirm(actor: AuthUser, id: string) {
    const report = await this.repo.findOne({ where: { id } });
    if (!report) {
      throw new AssetTransferError("ASSET_TRANSFER_NOT_FOUND", { id });
    }
    if (actor.id !== report.toUserId && actor.role !== UserRole.ADMIN) {
      throw new AssetTransferError("ASSET_TRANSFER_FORBIDDEN");
    }
    recordOwnershipAssertion("asset-transfer", "write");
    if (report.status !== "pending_confirmation") {
      if (report.status === "confirmed") return this.toDto(report);
      throw new AssetTransferError("ASSET_TRANSFER_ALREADY_PROCESSED");
    }

    const receiver = await this.userRepo.findOne({
      where: { id: report.toUserId },
    });
    if (!receiver || !receiver.isActive) {
      throw new AssetTransferError("ASSET_TRANSFER_TARGET_INVALID");
    }

    const outcome = await this.dataSource.transaction(async (manager) => {
      const locked = await manager.getRepository(AssetTransferReport).findOne({
        where: { id },
        lock: { mode: "pessimistic_write" },
      });
      if (!locked) {
        throw new AssetTransferError("ASSET_TRANSFER_NOT_FOUND", { id });
      }
      if (locked.status !== "pending_confirmation") {
        if (locked.status === "confirmed") {
          return { idempotent: true, report: locked };
        }
        throw new AssetTransferError("ASSET_TRANSFER_ALREADY_PROCESSED");
      }
      if (actor.id !== locked.toUserId && actor.role !== UserRole.ADMIN) {
        throw new AssetTransferError("ASSET_TRANSFER_FORBIDDEN");
      }

      // ① 先认领 CAS：状态条件 UPDATE 成功才进入资产过户分支。
      const claim = await manager.query(
        `UPDATE "asset_transfer_reports"
           SET status = 'confirmed', "confirmedBy" = $2, "confirmedAt" = now(), "updatedAt" = now()
         WHERE id = $1 AND status = 'pending_confirmation'`,
        [id, actor.id],
      );
      if (this.affectedRows(claim) !== 1) {
        throw new AssetTransferError("ASSET_TRANSFER_ALREADY_PROCESSED");
      }

      // ② 按快照 ids 逐项过户；任一 UPDATE 抛错 → 整事务回滚，报告保持待确认。
      const summary: AssetTransferResultEntry[] = [];
      for (const item of locked.items) {
        const def = findAssetKind(item.kind);
        const transfer = def.buildTransfer(
          item.ids,
          locked.fromUserId,
          receiver,
        );
        const res = await manager.query(transfer.sql, transfer.params);
        summary.push({
          kind: item.kind,
          count: item.ids.length,
          ids: item.ids,
          affected: this.affectedRows(res),
        });
      }

      // ③ 结果快照落库（条件谓词带 status，避免整行回写）。
      await manager.query(
        `UPDATE "asset_transfer_reports"
           SET "resultSummary" = $2::jsonb, "updatedAt" = now()
         WHERE id = $1 AND status = 'confirmed'`,
        [id, JSON.stringify(summary)],
      );
      locked.resultSummary = summary;
      locked.confirmedBy = actor.id;
      locked.confirmedAt = new Date();
      locked.status = "confirmed";
      return { idempotent: false, report: locked };
    });

    if (!outcome.idempotent) {
      await this.writeAudit("asset_transfer.confirm", actor, outcome.report);
    }
    return this.toDto(outcome.report);
  }

  /** 接收人（或管理员）拒绝接收：报告终态为 cancelled，资产零过户。 */
  async reject(actor: AuthUser, id: string) {
    const report = await this.getOwnedOrThrow(id);
    if (actor.id !== report.toUserId && actor.role !== UserRole.ADMIN) {
      throw new AssetTransferError("ASSET_TRANSFER_FORBIDDEN");
    }
    recordOwnershipAssertion("asset-transfer", "write");
    await this.cancelByActor(actor, report, "asset_transfer.reject");
    return this.toDto(report);
  }

  /** 发起人 / 原持有人 / 管理员取消：报告终态为 cancelled，资产零过户。 */
  async cancel(actor: AuthUser, id: string) {
    const report = await this.getOwnedOrThrow(id);
    const canCancel =
      actor.id === report.initiatorId ||
      actor.id === report.fromUserId ||
      actor.role === UserRole.ADMIN;
    if (!canCancel) {
      throw new AssetTransferError("ASSET_TRANSFER_FORBIDDEN");
    }
    recordOwnershipAssertion("asset-transfer", "write");
    await this.cancelByActor(actor, report, "asset_transfer.cancel");
    return this.toDto(report);
  }

  // ---------------------------------------------------------------- 内部

  /** 盘点原持有人名下白名单业务资产（预览 / 发起共用同一份快照口径）。 */
  private async snapshotItems(
    fromUserId: number,
  ): Promise<AssetTransferItem[]> {
    const items: AssetTransferItem[] = [];
    for (const def of ASSET_KINDS) {
      const { sql, params } = def.buildPreview(fromUserId);
      const rows = await this.dataSource.query<{ id: string; label: string }[]>(
        sql,
        params,
      );
      if (rows.length === 0) continue;
      items.push({
        kind: def.kind,
        count: rows.length,
        ids: rows.map((row) => row.id),
        labels: rows.slice(0, PREVIEW_LABEL_LIMIT).map((row) => row.label),
      });
    }
    return items;
  }

  private async cancelByActor(
    actor: AuthUser,
    report: AssetTransferReport,
    action: string,
  ): Promise<void> {
    if (report.status !== "pending_confirmation") {
      throw new AssetTransferError("ASSET_TRANSFER_ALREADY_PROCESSED");
    }
    await this.dataSource.transaction(async (manager) => {
      const locked = await manager.getRepository(AssetTransferReport).findOne({
        where: { id: report.id },
        lock: { mode: "pessimistic_write" },
      });
      if (!locked) {
        throw new AssetTransferError("ASSET_TRANSFER_NOT_FOUND", {
          id: report.id,
        });
      }
      if (locked.status !== "pending_confirmation") {
        throw new AssetTransferError("ASSET_TRANSFER_ALREADY_PROCESSED");
      }
      const claim = await manager.query(
        `UPDATE "asset_transfer_reports"
           SET status = 'cancelled', "updatedAt" = now()
         WHERE id = $1 AND status = 'pending_confirmation'`,
        [report.id],
      );
      if (this.affectedRows(claim) !== 1) {
        throw new AssetTransferError("ASSET_TRANSFER_ALREADY_PROCESSED");
      }
      locked.status = "cancelled";
    });
    report.status = "cancelled";
    await this.writeAudit(action, actor, report);
  }

  private async getOwnedOrThrow(id: string): Promise<AssetTransferReport> {
    const report = await this.repo.findOne({ where: { id } });
    if (!report) {
      throw new AssetTransferError("ASSET_TRANSFER_NOT_FOUND", { id });
    }
    return report;
  }

  private assertInitiatePermission(actor: AuthUser, fromUserId: number): void {
    if (actor.id !== fromUserId && actor.role !== UserRole.ADMIN) {
      throw new AssetTransferError("ASSET_TRANSFER_FORBIDDEN");
    }
    recordOwnershipAssertion("asset-transfer", "write");
  }

  private isRelated(actor: AuthUser, report: AssetTransferReport): boolean {
    return (
      report.fromUserId === actor.id ||
      report.toUserId === actor.id ||
      report.initiatorId === actor.id
    );
  }

  /** PG / TypeORM 返回形态兼容：`[rows, rowCount]` 二元组或 `{ rowCount, affected }` 对象。 */
  private affectedRows(result: unknown): number {
    if (Array.isArray(result)) return Number(result[1] ?? 0);
    const r = result as { rowCount?: number; affected?: number };
    return Number(r.rowCount ?? r.affected ?? 0);
  }

  private async writeAudit(
    action: string,
    actor: AuthUser,
    report: AssetTransferReport,
  ): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log({
        userId: actor.id,
        username: actor.username,
        action,
        resource: "asset_transfer_report",
        resourceId: report.id,
        detail: {
          fromUserId: report.fromUserId,
          toUserId: report.toUserId,
          status: report.status,
          kinds: report.items.map((item) => item.kind),
        },
      });
    } catch (err: unknown) {
      this.logger.warn(
        `审计写入失败（不阻断业务） action=${action} id=${report.id}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  private toDto(report: AssetTransferReport) {
    return {
      id: report.id,
      fromUserId: report.fromUserId,
      toUserId: report.toUserId,
      initiatorId: report.initiatorId,
      status: report.status,
      reason: report.reason,
      items: report.items,
      resultSummary: report.resultSummary,
      confirmedBy: report.confirmedBy,
      confirmedAt: report.confirmedAt,
      createdAt: report.createdAt,
      updatedAt: report.updatedAt,
    };
  }
}
