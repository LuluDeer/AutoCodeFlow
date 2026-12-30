import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { DataSource, IsNull, Not, Repository } from "typeorm";
import { randomUUID } from "node:crypto";

import { AuditService } from "../audit/audit.service";
import { KbDocService } from "../knowledge-base/kb-doc.service";
import { KbDoc } from "../knowledge-base/entities/kb-doc.entity";
import type { KbDocVisibility } from "../knowledge-base/entities/kb-doc.entity";
import { SystemConfigService } from "../config/config.service";
import { SystemConfig } from "../config/entities/system-config.entity";
import { UserRole } from "../users/entities/user.entity";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { AppError } from "../../common/errors/app-error";

import {
  ChangeLedgerEntry,
  type ChangeLedgerAction,
  type ChangeLedgerAssetType,
} from "./entities/change-ledger-entry.entity";
import {
  diffSnapshots,
  isSensitiveKey,
  redactSnapshot,
} from "./change-diff.util";
import type {
  ListLedgerQueryDto,
  RollbackLedgerDto,
} from "./dto/change-ledger.dto";

const KB_ARTICLE: ChangeLedgerAssetType = "kb_article";
const SYSTEM_CONFIG: ChangeLedgerAssetType = "system_config";

/** `recordChange` 入参（供拦截器 / 其它模块旁路调用）。 */
export interface RecordChangeInput {
  assetType: ChangeLedgerAssetType;
  assetId: string;
  action: ChangeLedgerAction;
  before?: Record<string, unknown> | null;
  after?: Record<string, unknown> | null;
  actorId?: number | null;
  reason?: string | null;
  rollbackOfId?: string | null;
}

/** 回滚审计动作字面量。 */
export const CHANGE_LEDGER_ROLLBACK_AUDIT_ACTION = "change_ledger.rollback";

/**
 * W4-9：变更账本服务。
 *
 * 职责：
 *  - `recordChange`：记录一次资产写入事件（快照 / diff 落库前统一脱敏）；
 *  - 查询：列表 / 单资产时间线 / 详情；非管理员不可见系统配置类条目；
 *  - 回滚：漂移保护 + 敏感键白名单 + 条件更新原子抢占 + 回滚条目留痕。
 *
 * 跨模块依赖（KB / 配置 service）均 `@Optional()`：standalone 单测 / 裁剪装配
 * 缺席时走 DataSource 条件写兜底；生产由 `ChangeLedgerModule` 装配公开模块。
 */
@Injectable()
export class ChangeLedgerService {
  private readonly logger = new Logger(ChangeLedgerService.name);

  constructor(
    @InjectRepository(ChangeLedgerEntry)
    private readonly repo: Repository<ChangeLedgerEntry>,
    private readonly dataSource: DataSource,
    @Optional() private readonly audit: AuditService | null = null,
    @Optional() private readonly kbDoc: KbDocService | null = null,
    @Optional() private readonly config: SystemConfigService | null = null,
  ) {}

  // ─────────────────────────── 写入 ───────────────────────────

  /**
   * 记录一条变更账本条目。快照与 diff 在落库前脱敏；无 before 的创建事件记 `{}`。
   */
  async recordChange(input: RecordChangeInput): Promise<ChangeLedgerEntry> {
    // diff 先在原始快照上计算（保留敏感键的变化事实），快照落库前再脱敏。
    const diffFields = diffSnapshots(input.before, input.after);
    const before = input.before ? redactSnapshot(input.before) : null;
    const after = input.after ? redactSnapshot(input.after) : null;

    const latest = await this.repo.findOne({
      where: { assetType: input.assetType, assetId: input.assetId },
      order: { assetVersion: "DESC" },
    });

    const entity = this.repo.create({
      id: randomUUID(),
      assetType: input.assetType,
      assetId: input.assetId,
      assetVersion: (latest?.assetVersion ?? 0) + 1,
      action: input.action,
      beforeSnapshot: before,
      afterSnapshot: after,
      diffFields,
      actorId: input.actorId ?? null,
      reason: input.reason ?? null,
      rollbackOfId: input.rollbackOfId ?? null,
    });
    // 新建账本走 INSERT（ADR-026：无前置状态可断言，不用整行 save 回写）。
    await this.repo.insert(entity);
    return entity;
  }

  // ─────────────────────────── 查询 ───────────────────────────

  /** 分页列表；非管理员自动剔除系统配置类条目。 */
  async list(actor: AuthUser, query: ListLedgerQueryDto) {
    const qb = this.repo.createQueryBuilder("e");
    let assetType = query.assetType;

    if (actor.role !== UserRole.ADMIN) {
      if (assetType === SYSTEM_CONFIG) {
        throw new AppError("CHANGE_LEDGER_FORBIDDEN");
      }
      assetType = KB_ARTICLE;
      qb.where("e.assetType = :at", { at: KB_ARTICLE });
    }
    if (assetType) {
      qb.andWhere("e.assetType = :at", { at: assetType });
    }
    if (query.assetId) {
      qb.andWhere("e.assetId = :aid", { aid: query.assetId });
    }
    if (query.action) {
      qb.andWhere("e.action = :act", { act: query.action });
    }

    qb.orderBy("e.createdAt", "DESC")
      .skip((query.page - 1) * query.pageSize)
      .take(query.pageSize);

    const [rows, total] = await qb.getManyAndCount();
    return {
      items: rows.map((row) => this.toDto(row)),
      total,
      page: query.page,
      pageSize: query.pageSize,
    };
  }

  /** 单资产变更时间线（时间升序，前端可直接渲染时间线）。 */
  async listTimeline(
    actor: AuthUser,
    assetType: ChangeLedgerAssetType,
    assetId: string,
  ) {
    this.assertConfigReadable(actor, assetType);
    const rows = await this.repo.find({
      where: { assetType, assetId },
      order: { createdAt: "ASC" },
    });
    return rows.map((row) => this.toDto(row));
  }

  /** 条目详情；非管理员不可见系统配置类条目。 */
  async getOne(actor: AuthUser, id: string): Promise<ChangeLedgerEntry> {
    const row = await this.repo.findOne({ where: { id } });
    if (!row) {
      throw new AppError("CHANGE_LEDGER_NOT_FOUND", { id });
    }
    this.assertConfigReadable(actor, row.assetType);
    return row;
  }

  // ─────────────────────────── 回滚 ───────────────────────────

  /**
   * 回滚一条普通变更条目。
   *
   * 流程：存在性 / 状态校验 → 漂移比对 → 条件更新原子抢占（`rolledBackAt IS NULL`）
   * → 执行资产回写 → 写入回滚条目（`rollbackOfId` 指回原条目）→ 回写原条目
   * `rolledBackById` → 审计留痕。
   */
  async rollback(
    actor: AuthUser,
    id: string,
    dto: RollbackLedgerDto,
  ): Promise<ChangeLedgerEntry> {
    const original = await this.repo.findOne({ where: { id } });
    if (!original) {
      throw new AppError("CHANGE_LEDGER_NOT_FOUND", { id });
    }
    if (original.action === "rollback") {
      throw new AppError("CHANGE_LEDGER_ROLLBACK_NOT_ALLOWED");
    }
    if (original.rolledBackAt) {
      throw new AppError("CHANGE_LEDGER_ALREADY_ROLLED_BACK");
    }
    this.assertConfigReadable(actor, original.assetType);
    if (
      original.assetType !== KB_ARTICLE &&
      original.assetType !== SYSTEM_CONFIG
    ) {
      throw new AppError("CHANGE_LEDGER_UNSUPPORTED_ASSET");
    }
    if (original.assetType === SYSTEM_CONFIG) {
      this.assertConfigRollbackable(original);
    }

    const currentSnapshot = await this.readSnapshot(
      original.assetType,
      original.assetId,
    );
    if (!currentSnapshot) {
      throw new AppError("CHANGE_LEDGER_ROLLBACK_FAILED", {
        assetId: original.assetId,
      });
    }

    // 状态漂移保护：当前实时快照与账本 afterSnapshot 比对，有后续修改且未显式放行 → 409。
    const diverged =
      diffSnapshots(original.afterSnapshot, currentSnapshot).length > 0;
    if (diverged && !dto.allowDiverged) {
      const latestLedger = await this.repo.findOne({
        where: { assetType: original.assetType, assetId: original.assetId },
        order: { assetVersion: "DESC" },
      });
      throw new AppError(
        "CHANGE_LEDGER_STATE_DIVERGED",
        this.buildDivergedParams(original, currentSnapshot, latestLedger),
      );
    }

    // 原子抢占：事务内条件更新置 `rolledBackAt`；affected=0 说明并发请求已抢先。
    const claimed = await this.dataSource.transaction(async (em) => {
      const res = await em
        .createQueryBuilder()
        .update(ChangeLedgerEntry)
        .set({ rolledBackAt: () => "now()" })
        .where('id = :id AND "rolledBackAt" IS NULL', { id: original.id })
        .execute();
      return (res.affected ?? 0) > 0;
    });
    if (!claimed) {
      throw new AppError("CHANGE_LEDGER_ALREADY_ROLLED_BACK");
    }

    let restoredSnapshot: Record<string, unknown> | null;
    try {
      restoredSnapshot = await this.restoreAsset(
        original,
        original.beforeSnapshot,
        actor,
      );
    } catch (err) {
      // 补偿：释放抢占标记，避免账本卡在半回滚态；失败一起回滚。
      await this.repo.update(
        { id: original.id, rolledBackAt: IsNull() },
        { rolledBackAt: null },
      );
      if (err instanceof AppError) throw err;
      this.logger.warn(
        `change-ledger rollback restore failed: ${original.id} — ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      throw new AppError("CHANGE_LEDGER_ROLLBACK_FAILED");
    }

    // 回滚事件另写一条账本条目；部分唯一索引兜底「一条原条目最多回滚一次」。
    const rollbackEntry = await this.recordChange({
      assetType: original.assetType,
      assetId: original.assetId,
      action: "rollback",
      before: currentSnapshot,
      after: restoredSnapshot,
      actorId: actor.id,
      reason: dto.reason ?? null,
      rollbackOfId: original.id,
    });

    // 回写原条目指向回滚条目（条件：原条目已被回滚）。
    await this.repo.update(
      { id: original.id, rolledBackAt: Not(IsNull()) },
      { rolledBackById: rollbackEntry.id },
    );

    this.writeAudit({
      action: CHANGE_LEDGER_ROLLBACK_AUDIT_ACTION,
      resource: "change-ledger",
      resourceId: original.id,
      detail: {
        assetType: original.assetType,
        assetId: original.assetId,
        rollbackEntryId: rollbackEntry.id,
        reason: dto.reason ?? null,
      },
    });

    return rollbackEntry;
  }

  // ─────────────────────────── 快照读取 ───────────────────────────

  /** 按资产类型读取当前实时快照（拦截器 / 漂移比对共用）。 */
  async readSnapshot(
    assetType: ChangeLedgerAssetType,
    assetId: string,
  ): Promise<Record<string, unknown> | null> {
    if (assetType === KB_ARTICLE) return this.readKbDocSnapshot(assetId);
    if (assetType === SYSTEM_CONFIG) return this.readConfigSnapshot(assetId);
    return null;
  }

  /** 知识库文章快照（脱敏前的库内行，字段级 diff 前由 recordChange 统一脱敏）。 */
  async readKbDocSnapshot(id: string): Promise<Record<string, unknown> | null> {
    const rows = (await this.dataSource.query(
      `SELECT title, content, folder, tags, visibility, "projectId", "aclUserIds", version
         FROM kb_docs WHERE id = $1`,
      [id],
    )) as Record<string, unknown>[];
    const row = rows?.[0];
    return row ? { ...row } : null;
  }

  /** 系统配置快照（库内行）。 */
  async readConfigSnapshot(
    key: string,
  ): Promise<Record<string, unknown> | null> {
    const rows = (await this.dataSource.query(
      `SELECT key, value, description, "valueType", "isSecret"
         FROM system_configs WHERE key = $1`,
      [key],
    )) as Record<string, unknown>[];
    const row = rows?.[0];
    return row ? { ...row } : null;
  }

  // ─────────────────────────── 内部工具 ───────────────────────────

  /**
   * 409 漂移冲突的安全参数：只含元数据（版本/时间/标识），
   * 绝不含资产正文、配置值、diff 或回滚原因，避免经错误载荷泄露凭据。
   */
  private buildDivergedParams(
    original: ChangeLedgerEntry,
    currentSnapshot: Record<string, unknown>,
    latestLedger: ChangeLedgerEntry | null,
  ): Record<string, unknown> {
    const finiteNumber = (value: unknown): number | null =>
      typeof value === "number" && Number.isFinite(value) ? value : null;
    const isoString = (value: unknown): string | null => {
      if (value instanceof Date) {
        return Number.isNaN(value.getTime()) ? null : value.toISOString();
      }
      return typeof value === "string" && value.trim() ? value : null;
    };
    return {
      ledgerId: original.id,
      assetId: original.assetId,
      currentAssetVersion: finiteNumber(currentSnapshot.version),
      targetAssetVersion: finiteNumber(original.beforeSnapshot?.version),
      currentLedgerVersion: finiteNumber(latestLedger?.assetVersion),
      currentUpdatedAt:
        isoString(currentSnapshot.updatedAt) ??
        isoString(latestLedger?.createdAt),
      currentRolledBackAt: isoString(latestLedger?.rolledBackAt),
    };
  }

  private assertConfigReadable(actor: AuthUser, assetType: string): void {
    if (assetType === SYSTEM_CONFIG && actor.role !== UserRole.ADMIN) {
      throw new AppError("CHANGE_LEDGER_FORBIDDEN");
    }
  }

  /** 配置回滚白名单：敏感键 / 已标记 secret / 值非基础可序列化类型一律拒绝。 */
  private assertConfigRollbackable(entry: ChangeLedgerEntry): void {
    if (isSensitiveKey(entry.assetId)) {
      throw new AppError("CHANGE_LEDGER_SECRET_KEY_FORBIDDEN");
    }
    const snap = entry.afterSnapshot ?? entry.beforeSnapshot;
    if (snap?.isSecret === true) {
      throw new AppError("CHANGE_LEDGER_SECRET_KEY_FORBIDDEN");
    }
    const value = snap?.value;
    const basic =
      value === null ||
      value === undefined ||
      typeof value === "string" ||
      typeof value === "number" ||
      typeof value === "boolean";
    if (!basic) {
      throw new AppError("CHANGE_LEDGER_SECRET_KEY_FORBIDDEN");
    }
  }

  private async restoreAsset(
    entry: ChangeLedgerEntry,
    before: Record<string, unknown> | null,
    actor: AuthUser,
  ): Promise<Record<string, unknown> | null> {
    if (entry.assetType === KB_ARTICLE) {
      return this.restoreKbDoc(entry, before, actor);
    }
    return this.restoreConfig(entry, before, actor);
  }

  private async restoreKbDoc(
    entry: ChangeLedgerEntry,
    before: Record<string, unknown> | null,
    actor: AuthUser,
  ): Promise<Record<string, unknown> | null> {
    const current = await this.readKbDocSnapshot(entry.assetId);
    if (!current) {
      throw new AppError("CHANGE_LEDGER_NOT_FOUND", {
        id: entry.assetId,
      });
    }
    const title = String(before?.title ?? current.title);
    const content = String(before?.content ?? current.content);
    const folder = String(before?.folder ?? current.folder);
    const tags = (before?.tags as string[]) ?? (current.tags as string[]);
    const visibility =
      (before?.visibility as KbDocVisibility | undefined) ??
      (current.visibility as KbDocVisibility);
    const projectId =
      (before?.projectId as string | null | undefined) ??
      (current.projectId as string | null);
    const aclUserIds =
      (before?.aclUserIds as number[] | undefined) ??
      (current.aclUserIds as number[]);

    if (this.kbDoc) {
      // 优先走 KB 公开更新方法：自身生成新版本快照，保留 KB 版本追踪语义。
      await this.kbDoc.update(
        entry.assetId,
        {
          title,
          content,
          folder,
          tags,
          visibility,
          projectId,
          aclUserIds,
          version: Number(current.version),
        },
        { id: actor.id, username: "change-ledger", role: UserRole.ADMIN },
      );
    } else {
      // 裁剪装配兜底：条件写内容字段并递增版本号，不整行回写。
      await this.dataSource
        .createQueryBuilder()
        .update(KbDoc)
        .set({
          title,
          content,
          folder,
          tags,
          visibility,
          projectId,
          aclUserIds,
          version: () => '"version" + 1',
          updatedByUserId: actor.id ?? null,
        })
        .where('id = :id AND "archivedAt" IS NULL', { id: entry.assetId })
        .execute();
    }
    return this.readKbDocSnapshot(entry.assetId);
  }

  private async restoreConfig(
    entry: ChangeLedgerEntry,
    before: Record<string, unknown> | null,
    actor: AuthUser,
  ): Promise<Record<string, unknown> | null> {
    const key = entry.assetId;
    const rawValue = before?.value;
    const value = rawValue == null ? undefined : String(rawValue);
    const description =
      before?.description == null ? undefined : String(before.description);
    const valueType =
      before?.valueType == null ? undefined : String(before.valueType);

    if (this.config) {
      // 走配置公开 upsert：写配置历史并广播缓存失效，不直写脏库。
      await this.config.upsert(
        { key, value, description, valueType, isSecret: false },
        { userId: actor.id, username: "change-ledger" },
      );
    } else {
      await this.dataSource
        .createQueryBuilder()
        .update(SystemConfig)
        .set({
          value: rawValue == null ? null : String(rawValue),
          description,
          valueType,
        })
        .where("key = :key", { key })
        .execute();
    }
    return this.readConfigSnapshot(key);
  }

  private writeAudit(payload: {
    action: string;
    resource: string;
    resourceId: string;
    detail: Record<string, unknown>;
  }): void {
    if (!this.audit) return;
    void Promise.resolve(this.audit.log(payload)).catch((err: unknown) => {
      this.logger.warn(
        `change-ledger audit append failed: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    });
  }

  private toDto(row: ChangeLedgerEntry): ChangeLedgerEntry {
    return row;
  }
}
