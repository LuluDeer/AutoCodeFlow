import { Inject, Injectable, Logger, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { type EntityManager, IsNull, type Repository } from "typeorm";
import { AppError } from "../../common/errors/app-error";
import { ErrorCode } from "../../common/errors/error-codes";
import { uniqueConstraintName } from "../../common/utils/pg-unique-violation.util";
import { AuditService } from "../audit/audit.service";
import type {
  CapabilityInstallationRevisionDiffDto,
  CapabilityInstallationRevisionDto,
  CapabilityInstallationRevisionListDto,
  CapabilityInstallationRollbackResultDto,
} from "./dto/capability-version-history.dto";
import {
  CapabilityInstallationRevision,
  type CapabilityRevisionAction,
} from "./entities/capability-installation-revision.entity";
import { CapabilityInstallation } from "./entities/capability-installation.entity";
import {
  INSTALL_SCOPE_PORT,
  isScopeAccessible,
  type InstallationActor,
  type InstallScopePort,
} from "./install-scope";
import {
  computeConfigDiff,
  computeRevisionDiff,
  normalizeConfigSnapshot,
  redactConfigSnapshot,
} from "./revision-diff.util";

/** `(installation_id, revision_no)` 唯一索引名（并发写入修订号时的重试仲裁点）。 */
const REVISION_UNIQUE_CONSTRAINT =
  "uq_capability_installation_revisions_inst_rev";

const CHANGE_NOTE_MAX_LENGTH = 500;
const MAX_REVISION_INSERT_RETRIES = 5;

const invalid: (detail: string) => never = (detail: string): never => {
  throw new AppError("VALIDATION_FAILED", { detail });
};

export interface RecordCapabilityRevisionInput {
  installationId: string;
  capabilityId: string;
  version: string;
  action: CapabilityRevisionAction;
  configSnapshot?: Record<string, unknown> | null;
  changeNote?: string | null;
  actor?: InstallationActor | null;
}

export interface EnsureBaselineRevisionInput {
  installationId: string;
  capabilityId: string;
  version: string;
  configSnapshot?: Record<string, unknown> | null;
  actor?: InstallationActor | null;
}

interface RevisionTxRepos {
  revisions: Repository<CapabilityInstallationRevision>;
  installations: Repository<CapabilityInstallation>;
}

/**
 * W44-11（r78 K2）：能力 / 技能包安装版本历史、配置变更对比与一键回滚服务。
 *
 * ## 职责边界
 *
 * - **修订账本（append-only）**：每次安装、升级、配置更新与回滚都追加一行不可变快照
 *   （`(installation_id, revision_no)` 单调递增），从不覆盖或删除历史修订。
 * - **字段级对比与脱敏**：`diffRevisions` 先按原始配置值做深等比对（避免不同密钥都被
 *   脱敏成 `[REDACTED]` 后漏报变更），再对输出的 `value`/`before`/`after` 统一脱敏。
 * - **原子回滚与审计**：`rollbackToRevision` 在事务内对 `capability_installations` 执行
 *   带前置条件（`version` + `uninstalledAt IS NULL`，ADR-026）的原子 UPDATE，恢复目标
 *   修订的 `version` 与 `configSnapshot`，追加一条 `action='rollback'` 修订，并通过
 *   `@Optional() AuditService` 落审计日志（fail-open，不外泄敏感配置原文）。
 */
@Injectable()
export class CapabilityVersionHistoryService {
  private readonly logger = new Logger(CapabilityVersionHistoryService.name);

  constructor(
    @InjectRepository(CapabilityInstallationRevision)
    private readonly revisionRepo: Repository<CapabilityInstallationRevision>,
    @InjectRepository(CapabilityInstallation)
    private readonly installationRepo: Repository<CapabilityInstallation>,
    @Inject(INSTALL_SCOPE_PORT)
    private readonly scope: InstallScopePort,
    @Optional()
    private readonly audit: AuditService | null = null,
  ) {}

  /** 追加一条安装修订快照（并发撞修订号时自动重试）。 */
  async recordRevision(
    input: RecordCapabilityRevisionInput,
  ): Promise<CapabilityInstallationRevision> {
    return this.insertRevisionWithRetry(this.revisionRepo, input);
  }

  /**
   * 为迁移 389 前已存在的存量安装补写基线修订 #1（幂等）。
   *
   * 仅当该安装尚无任何修订记录时才写入，确保首次升级后立刻具备「旧版本 → 新版本」
   * 的可对比与可回滚基线。
   */
  async ensureBaselineRevision(
    input: EnsureBaselineRevisionInput,
  ): Promise<void> {
    const existing = await this.revisionRepo.findOne({
      where: { installationId: input.installationId },
      order: { revisionNo: "DESC" },
    });
    if (existing) return;

    const draft = this.revisionRepo.create({
      installationId: input.installationId,
      capabilityId: input.capabilityId,
      revisionNo: 1,
      version: input.version,
      action: "install",
      configSnapshot: normalizeConfigSnapshot(input.configSnapshot),
      changeNote: "Baseline snapshot captured prior to update",
      actorUserId: this.actorUserIdOf(input.actor),
    });
    try {
      // adr-026-exempt: append-only 修订表首条基线插入，并发由唯一索引仲裁
      await this.revisionRepo.save(draft);
    } catch (err) {
      if (uniqueConstraintName(err) === REVISION_UNIQUE_CONSTRAINT) {
        return;
      }
      throw err;
    }
  }

  /** 按 `revision_no DESC` 列出指定安装的版本历史（敏感配置值已脱敏）。 */
  async listRevisions(
    installationId: string,
    actor?: InstallationActor,
  ): Promise<CapabilityInstallationRevisionListDto> {
    this.assertNonEmptyId(installationId);
    const installation = await this.requireAccessibleInstallation(
      installationId,
      actor,
    );
    const rows = await this.revisionRepo.find({
      where: { installationId: installation.id },
      order: { revisionNo: "DESC" },
    });
    const items = rows.map((row) => this.toRevisionView(row));
    return {
      installationId: installation.id,
      currentVersion: installation.version,
      items,
      list: items,
      total: items.length,
    };
  }

  /**
   * 对比同一安装实例的两个修订版本，返回结构化字段级 diff（版本号变化 +
   * `configSnapshot` 新增/修改/删除键，所有敏感值均已脱敏）。
   */
  async diffRevisions(
    installationId: string,
    fromRevision: number,
    toRevision: number,
    actor?: InstallationActor,
  ): Promise<CapabilityInstallationRevisionDiffDto> {
    this.assertNonEmptyId(installationId);
    this.assertRevisionNo(fromRevision, "from");
    this.assertRevisionNo(toRevision, "to");

    const installation = await this.requireAccessibleInstallation(
      installationId,
      actor,
    );

    const fromRow = await this.revisionRepo.findOne({
      where: { installationId: installation.id, revisionNo: fromRevision },
    });
    if (!fromRow) {
      throw new AppError(ErrorCode.CAPABILITY_VERSION_NOT_FOUND);
    }

    const toRow =
      toRevision === fromRevision
        ? fromRow
        : await this.revisionRepo.findOne({
            where: { installationId: installation.id, revisionNo: toRevision },
          });
    if (!toRow) {
      throw new AppError(ErrorCode.CAPABILITY_VERSION_NOT_FOUND);
    }

    return computeRevisionDiff(fromRow, toRow);
  }

  /**
   * 一键回滚安装实例到指定历史修订：
   * 1. 校验安装存在、在装、且调用者对所属作用域有权限；
   * 2. 原子更新安装行的 `version` 与 `configSnapshot`（带版本与在装前置条件）；
   * 3. 追加一条 `action = 'rollback'` 的新修订记录；
   * 4. 通过 `@Optional() AuditService` 写入审计日志（fail-open）。
   */
  async rollbackToRevision(
    installationId: string,
    targetRevision: number,
    actor: InstallationActor,
    reason?: string,
  ): Promise<CapabilityInstallationRollbackResultDto> {
    this.assertNonEmptyId(installationId);
    this.assertRevisionNo(targetRevision, "targetRevision");
    const cleanReason = this.flattenNote(reason, "reason");

    const installation = await this.requireAccessibleInstallation(
      installationId,
      actor,
    );
    if (installation.uninstalledAt) {
      throw new AppError(ErrorCode.CAPABILITY_ROLLBACK_CONFLICT);
    }

    const target = await this.revisionRepo.findOne({
      where: { installationId: installation.id, revisionNo: targetRevision },
    });
    if (!target) {
      throw new AppError(ErrorCode.CAPABILITY_VERSION_NOT_FOUND);
    }

    const previousVersion = installation.version;
    const previousConfig = normalizeConfigSnapshot(installation.configSnapshot);
    const targetConfig = normalizeConfigSnapshot(target.configSnapshot);
    const baseNote = `Rollback to revision #${target.revisionNo} (${target.version})`;
    const changeNote = this.flattenNote(
      cleanReason ? `${baseNote}: ${cleanReason}` : baseNote,
      "changeNote",
    );

    const newRevision = await this.withTx(
      async ({ installations, revisions }) => {
        // ADR-026：回滚改写带「读到的版本 + 仍在装」前置条件；命中 0 行说明并发被升级/回滚/卸载。
        const res = await installations.update(
          {
            id: installation.id,
            version: previousVersion,
            uninstalledAt: IsNull(),
          },
          {
            version: target.version,
            configSnapshot: targetConfig,
          },
        );
        if (!res.affected) {
          throw new AppError(ErrorCode.CAPABILITY_ROLLBACK_CONFLICT);
        }

        const latest = await revisions.findOne({
          where: { installationId: installation.id },
          order: { revisionNo: "DESC" },
        });
        const draft = revisions.create({
          installationId: installation.id,
          capabilityId: installation.capabilityId,
          revisionNo: (latest?.revisionNo ?? 0) + 1,
          version: target.version,
          action: "rollback",
          configSnapshot: targetConfig,
          changeNote,
          actorUserId: this.actorUserIdOf(actor),
        });
        // adr-026-exempt: append-only 修订表新建插入（同一事务中已由上行 UPDATE 锁定安装行）
        return revisions.save(draft);
      },
    );

    const configDiff = computeConfigDiff(previousConfig, targetConfig);
    await this.writeAudit(
      "capability.installation.rollback",
      installation,
      {
        capabilityId: installation.capabilityId,
        fromVersion: previousVersion,
        toVersion: target.version,
        targetRevision: target.revisionNo,
        newRevisionNo: newRevision.revisionNo,
        reason: cleanReason,
        configDiffSummary: {
          addedCount: configDiff.added.length,
          modifiedCount: configDiff.modified.length,
          removedCount: configDiff.removed.length,
        },
      },
      actor,
    );

    return {
      installationId: installation.id,
      capabilityId: installation.capabilityId,
      previousVersion,
      version: target.version,
      configSnapshot: redactConfigSnapshot(targetConfig),
      rolledBackToRevision: target.revisionNo,
      revision: this.toRevisionView(newRevision),
    };
  }

  private async insertRevisionWithRetry(
    repo: Repository<CapabilityInstallationRevision>,
    input: RecordCapabilityRevisionInput,
  ): Promise<CapabilityInstallationRevision> {
    const normalizedConfig = normalizeConfigSnapshot(input.configSnapshot);
    const cleanNote = this.flattenNote(input.changeNote, "changeNote");
    const actorUserId = this.actorUserIdOf(input.actor);

    for (let attempt = 0; attempt < MAX_REVISION_INSERT_RETRIES; attempt += 1) {
      const latest = await repo.findOne({
        where: { installationId: input.installationId },
        order: { revisionNo: "DESC" },
      });
      const draft = repo.create({
        installationId: input.installationId,
        capabilityId: input.capabilityId,
        revisionNo: (latest?.revisionNo ?? 0) + 1,
        version: input.version,
        action: input.action,
        configSnapshot: normalizedConfig,
        changeNote: cleanNote,
        actorUserId,
      });
      try {
        // adr-026-exempt: append-only 修订表新建插入，冲突通过唯一索引重试
        return await repo.save(draft);
      } catch (err) {
        if (
          uniqueConstraintName(err) === REVISION_UNIQUE_CONSTRAINT &&
          attempt + 1 < MAX_REVISION_INSERT_RETRIES
        ) {
          continue;
        }
        throw err;
      }
    }
    throw new AppError(ErrorCode.CAPABILITY_ROLLBACK_CONFLICT);
  }

  private async requireAccessibleInstallation(
    installationId: string,
    actor?: InstallationActor,
  ): Promise<CapabilityInstallation> {
    const row = await this.installationRepo.findOne({
      where: { id: installationId },
    });
    if (!row) {
      throw new AppError(ErrorCode.CAPABILITY_INSTALLATION_NOT_FOUND);
    }
    if (actor) {
      const ok = await isScopeAccessible(
        this.scope,
        row.scopeType,
        row.scopeId,
        actor,
      );
      if (!ok) {
        // 目标不可达统一 404，不向无权主体暴露安装行存在性。
        throw new AppError(ErrorCode.CAPABILITY_INSTALL_SCOPE_DENIED);
      }
    }
    return row;
  }

  private assertNonEmptyId(id: string): void {
    if (typeof id !== "string" || id.trim().length === 0) {
      invalid("installationId must be a non-empty string");
    }
  }

  private assertRevisionNo(value: number, label: string): void {
    if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
      invalid(`${label} must be a positive integer`);
    }
  }

  private flattenNote(raw: unknown, label: string): string | null {
    if (raw === undefined || raw === null) return null;
    if (typeof raw !== "string") invalid(`${label} must be a string`);
    const flattened = raw
      .replace(/[\r\n\t]+/g, " ")
      .replace(/ +/g, " ")
      .trim();
    return flattened.length === 0
      ? null
      : flattened.slice(0, CHANGE_NOTE_MAX_LENGTH);
  }

  private actorUserIdOf(actor?: InstallationActor | null): string | null {
    if (!actor || actor.userId === undefined || actor.userId === null) {
      return null;
    }
    return String(actor.userId).slice(0, 64);
  }

  private toRevisionView(
    row: CapabilityInstallationRevision,
  ): CapabilityInstallationRevisionDto {
    return {
      id: row.id,
      installationId: row.installationId,
      capabilityId: row.capabilityId,
      revisionNo: row.revisionNo,
      version: row.version,
      action: row.action,
      configSnapshot: redactConfigSnapshot(row.configSnapshot),
      changeNote: row.changeNote ?? null,
      actorUserId: row.actorUserId ?? null,
      createdAt: row.createdAt,
    };
  }

  /**
   * 事务边界：真 TypeORM 仓储走 `manager.transaction` 保证安装回滚与新修订原子落库；
   * 内存单测替身无 `manager.transaction` 时退回直调，不强迫单测伪造 EntityManager。
   */
  private async withTx<T>(
    work: (tx: RevisionTxRepos) => Promise<T>,
  ): Promise<T> {
    const manager: EntityManager | undefined = this.revisionRepo.manager;
    if (!manager || typeof manager.transaction !== "function") {
      return work({
        revisions: this.revisionRepo,
        installations: this.installationRepo,
      });
    }
    return manager.transaction(async (em: EntityManager) =>
      work({
        revisions: em.getRepository(CapabilityInstallationRevision),
        installations: em.getRepository(CapabilityInstallation),
      }),
    );
  }

  /** 审计 fail-open：写失败只 warn，不改变已落库的回滚结果。 */
  private async writeAudit(
    action: string,
    row: CapabilityInstallation,
    detail: Record<string, unknown>,
    actor: InstallationActor,
  ): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log({
        userId: actor.userId,
        username: actor.username ?? undefined,
        action,
        resource: "capability-installation",
        resourceId: row.id,
        detail: {
          scopeType: row.scopeType,
          scopeId: row.scopeId,
          ...detail,
        },
      });
    } catch (err) {
      this.logger.warn(
        `[CapabilityVersionHistoryService] audit write failed for ${action}: ` +
          (err instanceof Error ? err.message : String(err)),
      );
    }
  }
}
