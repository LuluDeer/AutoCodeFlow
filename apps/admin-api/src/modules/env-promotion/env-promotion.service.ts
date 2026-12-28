// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1002 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectDataSource, InjectRepository } from "@nestjs/typeorm";
import { DataSource, Repository } from "typeorm";

import { AppError } from "../../common/errors/app-error";
import { isUuidShape } from "../../common/decorators/is-uuid-shape.decorator";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import {
  clampPage,
  clampPageSize,
} from "../../common/utils/pagination-bounds.util";
import { AuditService } from "../audit/audit.service";
import { UserRole } from "../users/entities/user.entity";
import {
  ApplyPromotionBundleDto,
  ApplyPromotionResponseDto,
  ApprovePromotionBundleDto,
  CreatePromotionBundleDto,
  ImportPreviewDto,
  ImportPromotionBundleDto,
  ListPromotionBundlesQueryDto,
  PreflightPromotionBundleDto,
  PreflightReportDto,
  PromotionBundleDetailDto,
  PromotionBundleListDto,
  PromotionBundleListItemDto,
  PromotionExportResponseDto,
  RejectPromotionBundleDto,
  RollbackPromotionBundleDto,
  RollbackPromotionResponseDto,
} from "./dto/env-promotion.dto";
import { ConfigPromotionBundle } from "./entities/config-promotion-bundle.entity";
import {
  applyPromotionManifestInTx,
  rollbackPromotionInTx,
} from "./env-promotion-applier.util";
import {
  type AssetSelection,
  collectLocalComparisonState,
  snapshotAssetsFromDatabase,
} from "./env-promotion-collector.util";
import {
  computeManifestHash,
  sha256TimingSafeEqual,
} from "./env-promotion-crypto.util";
import { buildPreflightReport } from "./env-promotion-diff.util";
import {
  assertNoSecretMaterialInManifest,
  sanitizePromotionText,
} from "./env-promotion-sanitizer.util";
import {
  PROMOTION_ASSET_TYPES,
  PROMOTION_ENVIRONMENTS,
  PROMOTION_MANIFEST_SCHEMA_VERSION,
  type PromotionAssetType,
  type PromotionBundleItem,
  type PromotionEnvironment,
  type PromotionManifest,
  type PromotionManifestSummary,
} from "./env-promotion.types";

const MAX_ASSETS_PER_BUNDLE = 100;

function escapeLike(keyword: string): string {
  return keyword.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

function resolveActorId(actor: Pick<AuthUser, "id" | "username">): string {
  if (actor.id !== undefined && actor.id !== null) {
    return String(actor.id);
  }
  return actor.username ? `user:${actor.username}` : "system";
}

function resolveNumericActorId(actor: Pick<AuthUser, "id">): number | null {
  if (typeof actor.id === "number" && Number.isFinite(actor.id)) {
    return actor.id;
  }
  return null;
}

function isSameActor(
  createdBy: string,
  actor: Pick<AuthUser, "id" | "username">,
): boolean {
  const actorId = resolveActorId(actor);
  if (createdBy === actorId) return true;
  if (actor.username && createdBy === `user:${actor.username}`) return true;
  return false;
}

function buildManifestSummary(
  items: PromotionBundleItem[],
): PromotionManifestSummary {
  const byType: Record<PromotionAssetType, number> = {
    task: 0,
    sop: 0,
    employee_version: 0,
    orchestration_graph: 0,
  };
  let strippedSecretCount = 0;
  const allCredRefs = new Set<string>();

  for (const item of items) {
    byType[item.assetType] += 1;
    strippedSecretCount += item.strippedSecretFields.length;
    for (const ref of item.credentialRefs) allCredRefs.add(ref);
  }

  return {
    totalItems: items.length,
    byType,
    strippedSecretCount,
    credentialRefCount: allCredRefs.size,
  };
}

/**
 * 可审计跨环境配置晋升服务（Dev → Staging → Prod）。
 *
 * 核心能力：
 *  1. 资产快照与强制脱敏（剥离 `tasks.secrets`、`tasks.webhookSecret`、`user_credentials.payloadEnc` 等密文与敏感键，仅保留 `credential_ref` 名称）；
 *  2. 规范化 SHA-256 `contentHash` 签名与常数时间验签；
 *  3. 字段级结构差异、缺失依赖告警与低/中/高风险分级预检（支持包内与外部导入预览）；
 *  4. 职责分离审批（目标为 `prod` 时默认禁止创建者自批）、事务级应用前快照采集与干净回滚。
 */
@Injectable()
export class EnvPromotionService {
  private readonly logger = new Logger(EnvPromotionService.name);

  constructor(
    @InjectRepository(ConfigPromotionBundle)
    private readonly bundleRepo: Repository<ConfigPromotionBundle>,
    @InjectDataSource()
    private readonly dataSource: DataSource,
    @Optional()
    private readonly audit: AuditService | null = null,
  ) {}

  /** 创建晋升包：采集本地选中资产 → 脱敏 → 防泄漏校验 → 计算 SHA-256 → 落库。 */
  async createBundle(
    dto: CreatePromotionBundleDto,
    actor: AuthUser,
  ): Promise<PromotionBundleDetailDto> {
    this.assertAdmin(actor);

    const title = (dto.title ?? "").trim();
    if (!title || title.length > 160) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "title must be 1..160 characters",
      });
    }
    this.validateEnvironments(dto.sourceEnv, dto.targetEnv);

    const selections = this.collectAssetSelections(dto);
    if (selections.length === 0) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail:
          "At least one asset must be selected (via assets, taskIds, sopIds, employeeVersionIds, or orchestrationGraphIds)",
      });
    }
    if (selections.length > MAX_ASSETS_PER_BUNDLE) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `A promotion bundle cannot exceed ${MAX_ASSETS_PER_BUNDLE} assets`,
      });
    }

    const items = await snapshotAssetsFromDatabase(this.dataSource, selections);
    const sanitizedTitle = sanitizePromotionText(title, 160) ?? title;
    const sanitizedNotes = dto.changeNotes
      ? sanitizePromotionText(dto.changeNotes, 4000)
      : null;

    const manifest: PromotionManifest = {
      schemaVersion: PROMOTION_MANIFEST_SCHEMA_VERSION,
      title: sanitizedTitle,
      sourceEnv: dto.sourceEnv,
      targetEnv: dto.targetEnv,
      changeNotes: sanitizedNotes,
      items,
      summary: buildManifestSummary(items),
    };

    // fail-closed 防泄漏红线：入库前确认零明文/密文凭据残留
    assertNoSecretMaterialInManifest(manifest);

    const { contentHash, sizeBytes } = computeManifestHash(manifest);
    const requireDualControl =
      dto.requireDualControl !== undefined
        ? dto.requireDualControl
        : dto.targetEnv === "prod";
    const initialStatus = dto.submitForApproval ? "pending_approval" : "draft";

    const entity = this.bundleRepo.create({
      title: sanitizedTitle,
      sourceEnv: dto.sourceEnv,
      targetEnv: dto.targetEnv,
      status: initialStatus,
      schemaVersion: PROMOTION_MANIFEST_SCHEMA_VERSION,
      contentHash,
      sizeBytes,
      itemCount: items.length,
      changeNotes: sanitizedNotes,
      requireDualControl,
      bundleJson: manifest,
      preflightJson: null,
      rollbackSnapshotJson: null,
      applyResultJson: null,
      rollbackResultJson: null,
      createdBy: resolveActorId(actor),
      createdByUsername: actor.username
        ? sanitizePromotionText(actor.username, 128)
        : null,
      approvedBy: null,
      approvedByUsername: null,
      approvedAt: null,
      approvalComment: null,
      rejectedBy: null,
      rejectedByUsername: null,
      rejectedAt: null,
      rejectionReason: null,
      appliedBy: null,
      appliedByUsername: null,
      appliedAt: null,
      rolledBackBy: null,
      rolledBackByUsername: null,
      rolledBackAt: null,
      rollbackReason: null,
    });

    const saved = await this.bundleRepo.save(entity);
    await this.writeAuditFailOpen(
      "env_promotion.bundle.create",
      saved.id,
      actor,
      {
        title: saved.title,
        sourceEnv: saved.sourceEnv,
        targetEnv: saved.targetEnv,
        status: saved.status,
        itemCount: saved.itemCount,
        contentHash: saved.contentHash,
        requireDualControl: saved.requireDualControl,
      },
    );

    return this.toDetailDto(saved);
  }

  /** 分页查询晋升包列表（轻量投影，不含大 JSON 载荷）。 */
  async listBundles(
    query: ListPromotionBundlesQueryDto = {},
  ): Promise<PromotionBundleListDto> {
    const page = clampPage(query.page);
    const pageSize = clampPageSize(query.pageSize, 20);

    const qb = this.bundleRepo
      .createQueryBuilder("b")
      .select([
        "b.id",
        "b.title",
        "b.sourceEnv",
        "b.targetEnv",
        "b.status",
        "b.schemaVersion",
        "b.contentHash",
        "b.sizeBytes",
        "b.itemCount",
        "b.changeNotes",
        "b.requireDualControl",
        "b.createdBy",
        "b.createdByUsername",
        "b.approvedBy",
        "b.approvedByUsername",
        "b.approvedAt",
        "b.appliedBy",
        "b.appliedByUsername",
        "b.appliedAt",
        "b.rolledBackBy",
        "b.rolledBackAt",
        "b.createdAt",
        "b.updatedAt",
      ]);

    if (query.sourceEnv) {
      qb.andWhere("b.sourceEnv = :sourceEnv", { sourceEnv: query.sourceEnv });
    }
    if (query.targetEnv) {
      qb.andWhere("b.targetEnv = :targetEnv", { targetEnv: query.targetEnv });
    }
    if (query.status) {
      qb.andWhere("b.status = :status", { status: query.status });
    }
    if (query.keyword && query.keyword.trim()) {
      const kw = `%${escapeLike(query.keyword.trim())}%`;
      qb.andWhere(
        `(b.title ILIKE :kw ESCAPE '\\' OR COALESCE(b.changeNotes, '') ILIKE :kw ESCAPE '\\')`,
        { kw },
      );
    }

    qb.orderBy("b.createdAt", "DESC")
      .addOrderBy("b.id", "DESC")
      .skip((page - 1) * pageSize)
      .take(pageSize);

    const [rows, total] = await qb.getManyAndCount();
    return {
      items: rows.map((row) => this.toListItemDto(row)),
      total,
      page,
      pageSize,
    };
  }

  /** 读取单份晋升包完整详情（实时校验 SHA-256 完整性）。 */
  async getBundle(id: string): Promise<PromotionBundleDetailDto> {
    const bundle = await this.findByIdOrThrow(id);
    return this.toDetailDto(bundle);
  }

  /** 导出可移植、可独立验签的 JSON 清单信封（导出前强制完整性与防泄漏复核）。 */
  async exportBundle(id: string): Promise<PromotionExportResponseDto> {
    const bundle = await this.findByIdOrThrow(id);
    this.assertBundleIntegrity(bundle);
    assertNoSecretMaterialInManifest(bundle.bundleJson);

    return {
      schemaVersion: bundle.schemaVersion,
      bundleId: bundle.id,
      exportedAt: new Date().toISOString(),
      contentHash: bundle.contentHash,
      manifest: bundle.bundleJson,
    };
  }

  /** 将 `draft` 晋升包显式提交为 `pending_approval`。 */
  async submitForApproval(
    id: string,
    actor: AuthUser,
  ): Promise<PromotionBundleDetailDto> {
    this.assertAdmin(actor);
    const bundle = await this.findByIdOrThrow(id);
    if (bundle.status !== "draft") {
      throw new AppError("STATUS_CONFLICT", {
        detail: `Only draft bundles can be submitted for approval (current status: ${bundle.status})`,
      });
    }
    this.assertBundleIntegrity(bundle);

    const result = await this.bundleRepo
      .createQueryBuilder()
      .update(ConfigPromotionBundle)
      .set({ status: "pending_approval" })
      .where("id = :id AND status = :expected", {
        id: bundle.id,
        expected: "draft",
      })
      .execute();

    if (!result.affected) {
      throw new AppError("STATUS_CONFLICT", {
        detail: "Bundle status changed concurrently",
      });
    }

    const updated = await this.findByIdOrThrow(bundle.id);
    await this.writeAuditFailOpen(
      "env_promotion.bundle.submit",
      updated.id,
      actor,
      { contentHash: updated.contentHash },
    );
    return this.toDetailDto(updated);
  }

  /** 对已存晋升包执行干跑预检（结构化字段差异 + 缺失依赖告警 + 风险评级），并缓存报告。 */
  async preflightBundle(
    id: string,
    dto: PreflightPromotionBundleDto = {},
  ): Promise<PreflightReportDto> {
    const bundle = await this.findByIdOrThrow(id);
    const integrityValid = this.verifyManifestHash(
      bundle.bundleJson,
      bundle.contentHash,
    );
    const targetEnv = dto.targetEnv ?? bundle.targetEnv;

    const { localMatches, missingDepsByItemKey } =
      await collectLocalComparisonState(
        this.dataSource,
        bundle.bundleJson.items ?? [],
        targetEnv,
        this.logger,
      );

    const report = buildPreflightReport({
      manifest: bundle.bundleJson,
      contentHash: bundle.contentHash,
      integrityValid,
      targetEnv,
      localMatches,
      missingDepsByItemKey,
    });

    await this.bundleRepo.update({ id: bundle.id }, { preflightJson: report });

    return report;
  }

  /**
   * 导入预览（不落库）：对外部环境导出的便携 JSON 清单执行 SHA-256 验签、
   * 密钥红线检查、本地目标差异对比与缺失依赖预检。
   */
  async previewImport(dto: ImportPreviewDto): Promise<PreflightReportDto> {
    const manifest = this.validatePortableManifest(dto.manifest);
    assertNoSecretMaterialInManifest(manifest);

    const integrityValid = this.verifyManifestHash(manifest, dto.contentHash);
    const targetEnv = dto.targetEnv ?? manifest.targetEnv;

    const { localMatches, missingDepsByItemKey } =
      await collectLocalComparisonState(
        this.dataSource,
        manifest.items,
        targetEnv,
        this.logger,
      );

    return buildPreflightReport({
      manifest,
      contentHash: dto.contentHash.trim().toLowerCase(),
      integrityValid,
      targetEnv,
      localMatches,
      missingDepsByItemKey,
    });
  }

  /** 导入外部环境导出的晋升清单到当前环境（验签失败立即 400 拒绝）。 */
  async importBundle(
    dto: ImportPromotionBundleDto,
    actor: AuthUser,
  ): Promise<PromotionBundleDetailDto> {
    this.assertAdmin(actor);

    const manifest = this.validatePortableManifest(dto.manifest);
    assertNoSecretMaterialInManifest(manifest);

    const { contentHash: computedHash, sizeBytes } =
      computeManifestHash(manifest);
    if (!sha256TimingSafeEqual(dto.contentHash, computedHash)) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail:
          "Imported bundle SHA-256 contentHash mismatch — manifest may have been tampered with",
      });
    }

    const targetEnv = dto.targetEnv ?? manifest.targetEnv;
    this.validateEnvironments(manifest.sourceEnv, targetEnv);

    const requireDualControl =
      dto.requireDualControl !== undefined
        ? dto.requireDualControl
        : targetEnv === "prod";
    const initialStatus =
      dto.submitForApproval === false ? "draft" : "pending_approval";

    const entity = this.bundleRepo.create({
      title: manifest.title.slice(0, 160),
      sourceEnv: manifest.sourceEnv,
      targetEnv,
      status: initialStatus,
      schemaVersion: manifest.schemaVersion,
      contentHash: computedHash,
      sizeBytes,
      itemCount: manifest.items.length,
      changeNotes: manifest.changeNotes,
      requireDualControl,
      bundleJson: manifest,
      preflightJson: null,
      rollbackSnapshotJson: null,
      applyResultJson: null,
      rollbackResultJson: null,
      createdBy: resolveActorId(actor),
      createdByUsername: actor.username
        ? sanitizePromotionText(actor.username, 128)
        : null,
      approvedBy: null,
      approvedByUsername: null,
      approvedAt: null,
      approvalComment: null,
      rejectedBy: null,
      rejectedByUsername: null,
      rejectedAt: null,
      rejectionReason: null,
      appliedBy: null,
      appliedByUsername: null,
      appliedAt: null,
      rolledBackBy: null,
      rolledBackByUsername: null,
      rolledBackAt: null,
      rollbackReason: null,
    });

    const saved = await this.bundleRepo.save(entity);
    await this.writeAuditFailOpen(
      "env_promotion.bundle.import",
      saved.id,
      actor,
      {
        sourceBundleId: dto.bundleId ?? null,
        sourceEnv: saved.sourceEnv,
        targetEnv: saved.targetEnv,
        itemCount: saved.itemCount,
        contentHash: saved.contentHash,
      },
    );

    return this.toDetailDto(saved);
  }

  /**
   * 审批晋升包（`draft | pending_approval → approved`）。
   *
   * 职责分离护栏：当 `bundle.requireDualControl === true`（目标为 `prod` 默认开启）或请求显式
   * 要求 `enforceSeparationOfDuties === true` 时，禁止包创建者自批（403 Forbidden）。
   */
  async approveBundle(
    id: string,
    dto: ApprovePromotionBundleDto,
    actor: AuthUser,
  ): Promise<PromotionBundleDetailDto> {
    this.assertAdmin(actor);
    const bundle = await this.findByIdOrThrow(id);

    if (bundle.status !== "draft" && bundle.status !== "pending_approval") {
      throw new AppError("STATUS_CONFLICT", {
        detail: `Bundle cannot be approved from status '${bundle.status}'`,
      });
    }

    this.assertBundleIntegrity(bundle);

    const selfApproval = isSameActor(bundle.createdBy, actor);
    if (
      selfApproval &&
      (bundle.requireDualControl || dto.enforceSeparationOfDuties === true)
    ) {
      throw new AppError("STATUS_FORBIDDEN", {
        detail:
          "Separation of duties violation: promotion bundle creator cannot self-approve",
      });
    }

    const now = new Date();
    const comment = dto.comment
      ? sanitizePromotionText(dto.comment, 1000)
      : null;

    const result = await this.bundleRepo
      .createQueryBuilder()
      .update(ConfigPromotionBundle)
      .set({
        status: "approved",
        approvedBy: resolveActorId(actor),
        approvedByUsername: actor.username
          ? sanitizePromotionText(actor.username, 128)
          : null,
        approvedAt: now,
        approvalComment: comment,
      })
      .where("id = :id AND status IN (:...allowed)", {
        id: bundle.id,
        allowed: ["draft", "pending_approval"],
      })
      .execute();

    if (!result.affected) {
      throw new AppError("STATUS_CONFLICT", {
        detail: "Bundle status changed concurrently",
      });
    }

    const updated = await this.findByIdOrThrow(bundle.id);
    await this.writeAuditFailOpen(
      "env_promotion.bundle.approve",
      updated.id,
      actor,
      {
        contentHash: updated.contentHash,
        selfApproved: selfApproval,
        requireDualControl: updated.requireDualControl,
        comment,
      },
    );
    return this.toDetailDto(updated);
  }

  /** 拒绝晋升包（`draft | pending_approval | approved → rejected`）。 */
  async rejectBundle(
    id: string,
    dto: RejectPromotionBundleDto,
    actor: AuthUser,
  ): Promise<PromotionBundleDetailDto> {
    this.assertAdmin(actor);
    const reason = sanitizePromotionText((dto.reason ?? "").trim(), 1000);
    if (!reason) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "rejection reason is required",
      });
    }

    const bundle = await this.findByIdOrThrow(id);
    if (
      bundle.status !== "draft" &&
      bundle.status !== "pending_approval" &&
      bundle.status !== "approved"
    ) {
      throw new AppError("STATUS_CONFLICT", {
        detail: `Bundle cannot be rejected from status '${bundle.status}'`,
      });
    }

    const now = new Date();
    const result = await this.bundleRepo
      .createQueryBuilder()
      .update(ConfigPromotionBundle)
      .set({
        status: "rejected",
        rejectedBy: resolveActorId(actor),
        rejectedByUsername: actor.username
          ? sanitizePromotionText(actor.username, 128)
          : null,
        rejectedAt: now,
        rejectionReason: reason,
      })
      .where("id = :id AND status IN (:...allowed)", {
        id: bundle.id,
        allowed: ["draft", "pending_approval", "approved"],
      })
      .execute();

    if (!result.affected) {
      throw new AppError("STATUS_CONFLICT", {
        detail: "Bundle status changed concurrently",
      });
    }

    const updated = await this.findByIdOrThrow(bundle.id);
    await this.writeAuditFailOpen(
      "env_promotion.bundle.reject",
      updated.id,
      actor,
      {
        contentHash: updated.contentHash,
        reason,
      },
    );
    return this.toDetailDto(updated);
  }

  /**
   * 应用已审批晋升包（`approved → applied`）。
   *
   * 强不变量：
   *  1. 仅允许 `approved` 状态进入应用；
   *  2. 应用前重算 SHA-256 验签与防泄漏扫描；
   *  3. 执行实时 preflight，若存在 `severity === "error"` 阻断性依赖缺失直接 409 拒绝；
   *  4. 在单一数据库事务内捕获 `rollbackSnapshotJson` 并原子写入目标资产与 `applied` 状态。
   */
  async applyBundle(
    id: string,
    dto: ApplyPromotionBundleDto,
    actor: AuthUser,
  ): Promise<ApplyPromotionResponseDto> {
    this.assertAdmin(actor);
    const bundle = await this.findByIdOrThrow(id);

    if (bundle.status !== "approved") {
      throw new AppError("STATUS_CONFLICT", {
        detail: `Only approved bundles can be applied (current status: ${bundle.status})`,
      });
    }

    this.assertBundleIntegrity(bundle);
    assertNoSecretMaterialInManifest(bundle.bundleJson);

    const { localMatches, missingDepsByItemKey } =
      await collectLocalComparisonState(
        this.dataSource,
        bundle.bundleJson.items,
        bundle.targetEnv,
        this.logger,
      );

    const preflight = buildPreflightReport({
      manifest: bundle.bundleJson,
      contentHash: bundle.contentHash,
      integrityValid: true,
      targetEnv: bundle.targetEnv,
      localMatches,
      missingDepsByItemKey,
    });

    if (preflight.summary.blockingErrorCount > 0) {
      const blocking = preflight.missingDependencies
        .filter((d) => d.severity === "error")
        .map((d) => `${d.kind}:${d.ref}`)
        .join(", ");
      throw new AppError("STATUS_CONFLICT", {
        detail: `Preflight blocked apply due to missing critical dependency(ies): ${blocking}`,
      });
    }

    if (
      preflight.riskLevel === "high" &&
      bundle.targetEnv === "prod" &&
      dto.force !== true &&
      preflight.missingDependencies.length > 0
    ) {
      throw new AppError("STATUS_CONFLICT", {
        detail:
          "High-risk production promotion with warnings requires explicit acknowledgement",
      });
    }

    const actorId = resolveActorId(actor);
    const actorUsername = actor.username
      ? sanitizePromotionText(actor.username, 128)
      : null;
    const actorUserId = resolveNumericActorId(actor);
    const now = new Date();

    const { applyResult } = await this.dataSource.transaction(
      async (manager) => {
        const txBundleRepo = manager.getRepository(ConfigPromotionBundle);
        const lockedRows = (await manager.query(
          `SELECT "id", "status" FROM "config_promotion_bundles" WHERE "id" = $1 FOR UPDATE`,
          [bundle.id],
        )) as Array<{ id: string; status: string }>;

        if (lockedRows.length === 0) {
          throw new AppError("STATUS_NOT_FOUND", {
            detail: `Promotion bundle ${bundle.id} not found`,
          });
        }
        if (lockedRows[0].status !== "approved") {
          throw new AppError("STATUS_CONFLICT", {
            detail: `Bundle status changed concurrently (current status: ${lockedRows[0].status})`,
          });
        }

        const applied = await applyPromotionManifestInTx({
          manager,
          bundleId: bundle.id,
          contentHash: bundle.contentHash,
          manifest: bundle.bundleJson,
          actorLabel: actorUsername ?? actorId,
          actorUserId,
        });

        await txBundleRepo.update(
          { id: bundle.id },
          {
            status: "applied",
            preflightJson: preflight,
            rollbackSnapshotJson: applied.rollbackSnapshot,
            applyResultJson: applied.applyResult,
            appliedBy: actorId,
            appliedByUsername: actorUsername,
            appliedAt: now,
          },
        );

        return applied;
      },
    );

    const updated = await this.findByIdOrThrow(bundle.id);
    await this.writeAuditFailOpen(
      "env_promotion.bundle.apply",
      updated.id,
      actor,
      {
        sourceEnv: updated.sourceEnv,
        targetEnv: updated.targetEnv,
        contentHash: updated.contentHash,
        createdCount: applyResult.createdCount,
        updatedCount: applyResult.updatedCount,
        comment: dto.comment ? sanitizePromotionText(dto.comment, 1000) : null,
      },
    );

    return {
      bundle: this.toDetailDto(updated),
      applyResult,
      preflight,
    };
  }

  /**
   * 回滚已应用的晋升包（`applied → rolled_back`）：
   * 基于落库的 `rollbackSnapshotJson` 在单一事务内逆序恢复所有目标实体。
   */
  async rollbackBundle(
    id: string,
    dto: RollbackPromotionBundleDto,
    actor: AuthUser,
  ): Promise<RollbackPromotionResponseDto> {
    this.assertAdmin(actor);
    const bundle = await this.findByIdOrThrow(id);

    if (bundle.status !== "applied") {
      throw new AppError("STATUS_CONFLICT", {
        detail: `Only applied bundles can be rolled back (current status: ${bundle.status})`,
      });
    }
    if (!bundle.rollbackSnapshotJson) {
      throw new AppError("STATUS_CONFLICT", {
        detail:
          "Cannot rollback bundle: pre-apply rollback snapshot is missing",
      });
    }

    const actorId = resolveActorId(actor);
    const actorUsername = actor.username
      ? sanitizePromotionText(actor.username, 128)
      : null;
    const reason = dto.reason ? sanitizePromotionText(dto.reason, 1000) : null;
    const now = new Date();

    const rollbackResult = await this.dataSource.transaction(
      async (manager) => {
        const txBundleRepo = manager.getRepository(ConfigPromotionBundle);
        const lockedRows = (await manager.query(
          `SELECT "id", "status" FROM "config_promotion_bundles" WHERE "id" = $1 FOR UPDATE`,
          [bundle.id],
        )) as Array<{ id: string; status: string }>;

        if (lockedRows.length === 0) {
          throw new AppError("STATUS_NOT_FOUND", {
            detail: `Promotion bundle ${bundle.id} not found`,
          });
        }
        if (lockedRows[0].status !== "applied") {
          throw new AppError("STATUS_CONFLICT", {
            detail: `Bundle status changed concurrently (current status: ${lockedRows[0].status})`,
          });
        }

        const result = await rollbackPromotionInTx(
          manager,
          bundle.rollbackSnapshotJson!,
        );

        await txBundleRepo.update(
          { id: bundle.id },
          {
            status: "rolled_back",
            rollbackResultJson: result,
            rolledBackBy: actorId,
            rolledBackByUsername: actorUsername,
            rolledBackAt: now,
            rollbackReason: reason,
          },
        );

        return result;
      },
    );

    const updated = await this.findByIdOrThrow(bundle.id);
    await this.writeAuditFailOpen(
      "env_promotion.bundle.rollback",
      updated.id,
      actor,
      {
        sourceEnv: updated.sourceEnv,
        targetEnv: updated.targetEnv,
        contentHash: updated.contentHash,
        restoredCount: rollbackResult.restoredCount,
        revertedCreateCount: rollbackResult.revertedCreateCount,
        reason,
      },
    );

    return {
      bundle: this.toDetailDto(updated),
      rollbackResult,
    };
  }

  // ─── Internal Helpers ─────────────────────────────────────────────────────

  private assertAdmin(actor: AuthUser): void {
    if (!actor || actor.role !== UserRole.ADMIN) {
      throw new AppError("STATUS_FORBIDDEN", {
        detail: "Only administrators can manage promotions",
      });
    }
  }

  private validateEnvironments(
    sourceEnv: PromotionEnvironment,
    targetEnv: PromotionEnvironment,
  ): void {
    if (!PROMOTION_ENVIRONMENTS.includes(sourceEnv)) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `Invalid sourceEnv: ${String(sourceEnv)}`,
      });
    }
    if (!PROMOTION_ENVIRONMENTS.includes(targetEnv)) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `Invalid targetEnv: ${String(targetEnv)}`,
      });
    }
    if (sourceEnv === targetEnv) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "sourceEnv and targetEnv must be different environments",
      });
    }
  }

  private collectAssetSelections(
    dto: CreatePromotionBundleDto,
  ): AssetSelection[] {
    const seen = new Set<string>();
    const out: AssetSelection[] = [];

    const push = (assetType: PromotionAssetType, assetId: string) => {
      const trimmed = (assetId ?? "").trim();
      if (!isUuidShape(trimmed)) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: `Invalid asset UUID for ${assetType}: ${trimmed}`,
        });
      }
      const key = `${assetType}:${trimmed}`;
      if (seen.has(key)) return;
      seen.add(key);
      out.push({ assetType, assetId: trimmed });
    };

    for (const sel of dto.assets ?? []) {
      if (!PROMOTION_ASSET_TYPES.includes(sel.assetType)) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: `Unsupported assetType: ${String(sel.assetType)}`,
        });
      }
      push(sel.assetType, sel.assetId);
    }
    for (const id of dto.taskIds ?? []) push("task", id);
    for (const id of dto.sopIds ?? []) push("sop", id);
    for (const id of dto.employeeVersionIds ?? []) push("employee_version", id);
    for (const id of dto.orchestrationGraphIds ?? [])
      push("orchestration_graph", id);

    return out;
  }

  private validatePortableManifest(raw: unknown): PromotionManifest {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "manifest must be a valid JSON object",
      });
    }
    const m = raw as Partial<PromotionManifest>;
    if (m.schemaVersion !== PROMOTION_MANIFEST_SCHEMA_VERSION) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `Unsupported manifest schemaVersion: ${String(m.schemaVersion)}`,
      });
    }
    if (typeof m.title !== "string" || !m.title.trim()) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "manifest.title must be a non-empty string",
      });
    }
    if (
      !m.sourceEnv ||
      !PROMOTION_ENVIRONMENTS.includes(m.sourceEnv as PromotionEnvironment)
    ) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `Invalid manifest.sourceEnv: ${String(m.sourceEnv)}`,
      });
    }
    if (
      !m.targetEnv ||
      !PROMOTION_ENVIRONMENTS.includes(m.targetEnv as PromotionEnvironment)
    ) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `Invalid manifest.targetEnv: ${String(m.targetEnv)}`,
      });
    }
    if (!Array.isArray(m.items) || m.items.length === 0) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "manifest.items must be a non-empty array",
      });
    }
    if (m.items.length > MAX_ASSETS_PER_BUNDLE) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `manifest.items cannot exceed ${MAX_ASSETS_PER_BUNDLE} items`,
      });
    }
    for (const item of m.items) {
      if (
        !item ||
        typeof item !== "object" ||
        Array.isArray(item) ||
        !PROMOTION_ASSET_TYPES.includes(item.assetType) ||
        typeof item.naturalKey !== "string" ||
        !item.naturalKey.trim() ||
        !item.definition ||
        typeof item.definition !== "object" ||
        Array.isArray(item.definition)
      ) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail:
            "Each manifest item must specify valid assetType, naturalKey, and plain object definition",
        });
      }

      if (item.dependencyRefs === undefined) {
        item.dependencyRefs = [];
      } else if (
        !Array.isArray(item.dependencyRefs) ||
        !item.dependencyRefs.every(
          (dep) =>
            dep !== null &&
            typeof dep === "object" &&
            !Array.isArray(dep) &&
            typeof dep.kind === "string" &&
            typeof dep.ref === "string" &&
            typeof dep.requiredBy === "string",
        )
      ) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail:
            "Each manifest item.dependencyRefs must be an array of { kind, ref, requiredBy }",
        });
      }

      if (item.credentialRefs === undefined) {
        item.credentialRefs = [];
      } else if (
        !Array.isArray(item.credentialRefs) ||
        !item.credentialRefs.every((ref) => typeof ref === "string")
      ) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail:
            "Each manifest item.credentialRefs must be an array of strings",
        });
      }

      if (item.strippedSecretFields === undefined) {
        item.strippedSecretFields = [];
      } else if (
        !Array.isArray(item.strippedSecretFields) ||
        !item.strippedSecretFields.every((field) => typeof field === "string")
      ) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail:
            "Each manifest item.strippedSecretFields must be an array of strings",
        });
      }
    }

    return m as PromotionManifest;
  }

  private verifyManifestHash(
    manifest: PromotionManifest,
    expectedHash: string,
  ): boolean {
    const { contentHash } = computeManifestHash(manifest);
    return sha256TimingSafeEqual(expectedHash, contentHash);
  }

  private assertBundleIntegrity(bundle: ConfigPromotionBundle): void {
    if (!this.verifyManifestHash(bundle.bundleJson, bundle.contentHash)) {
      throw new AppError("STATUS_CONFLICT", {
        detail: `Promotion bundle ${bundle.id} failed SHA-256 contentHash integrity verification`,
      });
    }
  }

  private async findByIdOrThrow(id: string): Promise<ConfigPromotionBundle> {
    const found = await this.bundleRepo.findOne({ where: { id } });
    if (!found) {
      throw new AppError("STATUS_NOT_FOUND", {
        detail: `Promotion bundle ${id} not found`,
      });
    }
    return found;
  }

  private async writeAuditFailOpen(
    action: string,
    resourceId: string,
    actor: AuthUser,
    detail: Record<string, unknown>,
  ): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log({
        userId: resolveNumericActorId(actor) ?? undefined,
        username: actor.username,
        action,
        resource: "config_promotion_bundle",
        resourceId,
        detail,
        result: "success",
      });
    } catch (err) {
      this.logger.warn(
        `Failed to write env-promotion audit log (${action}): ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  private toListItemDto(
    entity: ConfigPromotionBundle,
  ): PromotionBundleListItemDto {
    return {
      id: entity.id,
      title: entity.title,
      sourceEnv: entity.sourceEnv,
      targetEnv: entity.targetEnv,
      status: entity.status,
      schemaVersion: entity.schemaVersion,
      contentHash: entity.contentHash,
      sizeBytes: Number(entity.sizeBytes ?? 0),
      itemCount: Number(entity.itemCount ?? 0),
      changeNotes: entity.changeNotes ?? null,
      requireDualControl: Boolean(entity.requireDualControl),
      createdBy: entity.createdBy,
      createdByUsername: entity.createdByUsername ?? null,
      approvedBy: entity.approvedBy ?? null,
      approvedByUsername: entity.approvedByUsername ?? null,
      approvedAt: entity.approvedAt ? entity.approvedAt.toISOString() : null,
      appliedBy: entity.appliedBy ?? null,
      appliedByUsername: entity.appliedByUsername ?? null,
      appliedAt: entity.appliedAt ? entity.appliedAt.toISOString() : null,
      rolledBackBy: entity.rolledBackBy ?? null,
      rolledBackAt: entity.rolledBackAt
        ? entity.rolledBackAt.toISOString()
        : null,
      createdAt: entity.createdAt.toISOString(),
      updatedAt: entity.updatedAt.toISOString(),
    };
  }

  private toDetailDto(entity: ConfigPromotionBundle): PromotionBundleDetailDto {
    return {
      ...this.toListItemDto(entity),
      integrityValid: this.verifyManifestHash(
        entity.bundleJson,
        entity.contentHash,
      ),
      bundleJson: entity.bundleJson,
      preflightJson: entity.preflightJson ?? null,
      rollbackSnapshotJson: entity.rollbackSnapshotJson ?? null,
      applyResultJson: entity.applyResultJson ?? null,
      rollbackResultJson: entity.rollbackResultJson ?? null,
      approvalComment: entity.approvalComment ?? null,
      rejectedBy: entity.rejectedBy ?? null,
      rejectedByUsername: entity.rejectedByUsername ?? null,
      rejectedAt: entity.rejectedAt ? entity.rejectedAt.toISOString() : null,
      rejectionReason: entity.rejectionReason ?? null,
      rolledBackByUsername: entity.rolledBackByUsername ?? null,
      rollbackReason: entity.rollbackReason ?? null,
    };
  }
}
