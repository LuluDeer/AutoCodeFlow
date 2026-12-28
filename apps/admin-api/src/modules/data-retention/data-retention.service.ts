import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { randomUUID } from "node:crypto";
import { DataSource, Repository } from "typeorm";

import { AuditService } from "../audit/audit.service";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { UserRole } from "../users/entities/user.entity";
import { DataRetentionErrors } from "./data-retention.errors";
import {
  buildChildCleanupSql,
  buildDeleteSql,
  buildSweepCandidatesSql,
  groupActiveHolds,
  RETENTION_DATA_CLASSES,
  returningRows,
} from "./data-retention.sweep-sql";
import { CreateLegalHoldDto } from "./dto/create-legal-hold.dto";
import {
  LegalHoldViewDto,
  RetentionPolicyViewDto,
  RetentionSweepClassResultDto,
  RetentionSweepResultDto,
} from "./dto/retention-view.dto";
import { SweepDto } from "./dto/sweep.dto";
import { UpsertRetentionPolicyDto } from "./dto/upsert-retention-policy.dto";
import { LegalHold } from "./entities/legal-hold.entity";
import { RetentionPolicy } from "./entities/retention-policy.entity";

/** W16-1：可配置数据保留期 + 法律保留服务（仅 ADMIN）。 */
@Injectable()
export class DataRetentionService {
  private readonly logger = new Logger(DataRetentionService.name);

  constructor(
    @InjectRepository(RetentionPolicy)
    private readonly policies: Repository<RetentionPolicy>,
    @InjectRepository(LegalHold)
    private readonly holds: Repository<LegalHold>,
    private readonly dataSource: DataSource,
    @Optional()
    private readonly audit: AuditService | null = null,
  ) {}

  /** 列出全部保留策略（按 dataClass 升序）。 */
  async listPolicies(): Promise<RetentionPolicyViewDto[]> {
    const rows = await this.policies.find({ order: { dataClass: "ASC" } });
    return rows.map((row) => this.toPolicyView(row));
  }

  /** 新建或覆盖某数据类的保留策略。 */
  async upsertPolicy(
    user: AuthUser,
    dataClass: string,
    dto: UpsertRetentionPolicyDto,
  ): Promise<RetentionPolicyViewDto> {
    this.assertAdmin(user);
    if (!RETENTION_DATA_CLASSES.some((spec) => spec.dataClass === dataClass)) {
      DataRetentionErrors.invalidPolicy(`unsupported dataClass: ${dataClass}`);
    }

    const now = new Date();
    const patch = {
      retentionDays: dto.retentionDays,
      maxBytes: dto.maxBytes ?? null,
      truncateColumns: Array.isArray(dto.truncateColumns)
        ? dto.truncateColumns
        : [],
      enabled: dto.enabled ?? true,
      updatedAt: now,
    };
    await this.policies.upsert(
      { dataClass, ...patch, createdAt: now, updatedAt: now },
      ["dataClass"],
    );
    const saved = await this.policies.findOneByOrFail({ dataClass });

    await this.writeAudit({
      user,
      action: "data_retention.policy_update",
      resourceId: saved.id,
      detail: {
        dataClass,
        retentionDays: saved.retentionDays,
        enabled: saved.enabled,
      },
    });
    return this.toPolicyView(saved);
  }

  /** 列出法律保留单（active 优先，createdAt 倒序）。 */
  async listHolds(): Promise<LegalHoldViewDto[]> {
    const rows = await this.holds.find({
      order: { status: "ASC", createdAt: "DESC", id: "DESC" },
    });
    return rows.map((row) => this.toHoldView(row));
  }

  /** 新建法律保留单（active）。 */
  async createHold(
    user: AuthUser,
    dto: CreateLegalHoldDto,
  ): Promise<LegalHoldViewDto> {
    this.assertAdmin(user);
    const now = new Date();
    const row = this.holds.create({
      id: randomUUID(),
      subjectType: dto.subjectType,
      subjectId: dto.subjectId.trim(),
      reason: dto.reason.trim(),
      status: "active",
      createdByUserId: String(user.id),
      releasedAt: null,
      createdAt: now,
      updatedAt: now,
    });
    await this.holds.insert(row);

    await this.writeAudit({
      user,
      action: "data_retention.hold_create",
      resourceId: row.id,
      detail: { subjectType: row.subjectType, subjectId: row.subjectId },
    });
    return this.toHoldView(row);
  }

  /** 解除法律保留：active → released（条件写，重复解除 409）。 */
  async releaseHold(user: AuthUser, id: string): Promise<LegalHoldViewDto> {
    this.assertAdmin(user);
    const existing = await this.holds.findOne({ where: { id } });
    if (!existing) DataRetentionErrors.notFound();
    if (existing.status !== "active") {
      DataRetentionErrors.invalidState(existing.status);
    }

    const now = new Date();
    const updated = await this.holds.update(
      { id, status: "active" },
      { status: "released", releasedAt: now, updatedAt: now },
    );
    if (!updated.affected) {
      const current = await this.holds.findOne({ where: { id } });
      if (!current) DataRetentionErrors.notFound();
      DataRetentionErrors.invalidState(current.status);
    }

    const saved = (await this.holds.findOne({ where: { id } })) ?? {
      ...existing,
      status: "released" as const,
      releasedAt: now,
      updatedAt: now,
    };

    await this.writeAudit({
      user,
      action: "data_retention.hold_release",
      resourceId: id,
      detail: { subjectType: saved.subjectType, subjectId: saved.subjectId },
    });
    return this.toHoldView(saved);
  }

  /**
   * 按保留策略分批清理过期数据；生效法律保留优先级高于一切删除。
   *
   * 每类每轮最多取 500 条过期候选：受法律保留保护的行计数 `skippedByHold`
   * 且绝不删除，其余行按主键删除（dryRun 时只计预计删除数）。
   */
  async sweep(
    user: AuthUser,
    dto: SweepDto = {},
  ): Promise<RetentionSweepResultDto> {
    this.assertAdmin(user);
    const dryRun = dto?.dryRun === true;
    const ranAt = new Date();

    const [policies, activeHolds] = await Promise.all([
      this.policies.find(),
      this.holds.find({ where: { status: "active" } }),
    ]);
    const policyByClass = new Map(policies.map((p) => [p.dataClass, p]));
    const grouped = groupActiveHolds(activeHolds);

    const results: RetentionSweepClassResultDto[] = [];
    for (const spec of RETENTION_DATA_CLASSES) {
      const policy = policyByClass.get(spec.dataClass);
      if (!policy || !policy.enabled) {
        results.push({
          dataClass: spec.dataClass,
          deleted: 0,
          skippedByHold: 0,
          enabled: false,
          retentionDays: policy?.retentionDays ?? null,
          cutoff: null,
        });
        continue;
      }

      const cutoff = new Date(
        ranAt.getTime() - policy.retentionDays * 24 * 60 * 60 * 1000,
      );
      const dataClassHolds = grouped.data_class.filter(
        (subjectId) => subjectId === spec.dataClass,
      );
      const candidateSql = buildSweepCandidatesSql(spec);
      // 固定 5 个槽位 ($1 cut-off / $2 data_class / $3 user / $4 task / $5 employee)。
      // buildSweepCandidatesSql 已用「类型锚定」谓词让所有 5 个占位符都出现在 SQL 里
      // （否则 PG 会报 bind message 数量不符 / could not determine data type of parameter）。
      const args = [
        cutoff,
        dataClassHolds,
        grouped.user,
        grouped.task,
        grouped.employee,
      ];
      const candidates = returningRows<{ id: string; protected: boolean }>(
        await this.dataSourceQuery(candidateSql, args),
      );
      const skipped = candidates.filter((row) => Boolean(row.protected));
      const deletable = candidates.filter((row) => !row.protected);

      let deleted = 0;
      if (!dryRun && deletable.length > 0) {
        const ids = deletable.map((row) =>
          spec.idType === "int" ? Number(row.id) : row.id,
        );
        const deleteSql = buildDeleteSql(spec);
        const deleteParams = [cutoff, ids];
        const rawDeleted =
          spec.dataClass === "audit_logs"
            ? await this.runAuditBypassDelete(deleteSql, deleteParams)
            : await this.dataSourceQuery(deleteSql, deleteParams);
        deleted = returningRows(rawDeleted).length;

        // 无 FK 级联的派生子表（血缘 / 分块）随主行连带清理；有 FK CASCADE 的
        // 版本表由 DB 级联，不在此列。
        const childSql = buildChildCleanupSql(spec);
        if (childSql) {
          await this.dataSourceQuery(childSql, [ids]);
        }
      }
      results.push({
        dataClass: spec.dataClass,
        deleted: dryRun ? deletable.length : deleted,
        skippedByHold: skipped.length,
        enabled: true,
        retentionDays: policy.retentionDays,
        cutoff: cutoff.toISOString(),
      });
    }

    // 审计只记数据类与计数，绝不记录任何数据正文或删除行内容。
    await this.writeAudit({
      user,
      action: "data_retention.sweep",
      resourceId: "retention-sweep",
      detail: {
        dryRun,
        classes: results.map((r) => ({
          dataClass: r.dataClass,
          deleted: r.deleted,
          skippedByHold: r.skippedByHold,
        })),
      },
    });

    return {
      dryRun,
      ranAt: ranAt.toISOString(),
      results,
      totalDeleted: results.reduce((sum, r) => sum + r.deleted, 0),
      totalSkippedByHold: results.reduce((sum, r) => sum + r.skippedByHold, 0),
    };
  }

  /** 原生 SQL 出口；单测可覆写本方法以避免装配完整 DataSource。 */
  protected dataSourceQuery(sql: string, params: unknown[]): Promise<unknown> {
    return this.dataSource.query(sql, params);
  }

  /**
   * D01（W17-10 真 PG 抓出）：audit_logs 有 append-only 触发器，裸 DELETE 被拒。
   * 唯一放行点是同事务内 `SET LOCAL app.bypass_audit_guard = 'on'`（同 AuditService
   * retentionDelete 的既有口径）。无 transaction 的测试替身回退 dataSourceQuery。
   */
  private async runAuditBypassDelete(
    sql: string,
    params: unknown[],
  ): Promise<unknown> {
    const ds = this.dataSource as unknown as {
      transaction?: (
        cb: (em: {
          query: (q: string, p?: unknown[]) => Promise<unknown>;
        }) => Promise<unknown>,
      ) => Promise<unknown>;
    };
    if (typeof ds.transaction === "function") {
      return ds.transaction(async (em) => {
        await em.query("SET LOCAL app.bypass_audit_guard = 'on'");
        return em.query(sql, params);
      });
    }
    return this.dataSourceQuery(sql, params);
  }

  private assertAdmin(user: AuthUser): void {
    if (!user || user.role !== UserRole.ADMIN) {
      DataRetentionErrors.forbidden();
    }
  }

  private toPolicyView(row: RetentionPolicy): RetentionPolicyViewDto {
    return {
      id: row.id,
      dataClass: row.dataClass,
      retentionDays: row.retentionDays,
      maxBytes: row.maxBytes ?? null,
      truncateColumns: Array.isArray(row.truncateColumns)
        ? row.truncateColumns
        : [],
      enabled: row.enabled,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  private toHoldView(row: LegalHold): LegalHoldViewDto {
    return {
      id: row.id,
      subjectType: row.subjectType,
      subjectId: row.subjectId,
      reason: row.reason,
      status: row.status,
      createdByUserId: row.createdByUserId,
      releasedAt: row.releasedAt ?? null,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  /** 审计 fail-open：业务已提交，审计失败只 warn（不改变端点成功语义）。 */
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
        `Audit write failed for ${payload.action}: ` +
          (err instanceof Error ? err.message : String(err)),
      );
    }
  }
}
