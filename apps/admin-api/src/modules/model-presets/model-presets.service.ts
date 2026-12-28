import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectDataSource, InjectRepository } from "@nestjs/typeorm";
import { DataSource, Repository } from "typeorm";

import { AppError } from "../../common/errors/app-error";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import {
  clampPage,
  clampPageSize,
} from "../../common/utils/pagination-bounds.util";
import { AuditService } from "../audit/audit.service";
import { UserRole } from "../users/entities/user.entity";
import {
  AvailableModelPresetListResponseDto,
  AvailableModelPresetViewDto,
  AvailableModelPresetsQueryDto,
  CheckModelPresetAccessDto,
  CheckModelPresetAccessResponseDto,
  CreateModelPresetDto,
  DeleteModelPresetResponseDto,
  ListModelPresetsQueryDto,
  ModelPresetListResponseDto,
  ModelPresetVersionListResponseDto,
  ModelPresetVersionViewDto,
  ModelPresetViewDto,
  RestoreModelPresetVersionDto,
  UpdateModelPresetDto,
} from "./dto/model-presets.dto";
import { ModelPresetVersion } from "./entities/model-preset-version.entity";
import { ModelPreset } from "./entities/model-preset.entity";
import {
  buildModelPresetSnapshot,
  evaluateModelPresetAccess,
  normalizeBoundKbDocIds,
  normalizeGuardrailProfileId,
  normalizeModelPresetAccessGrants,
  normalizeModelPresetParams,
  normalizeModelPresetSlug,
  normalizeSystemPromptPrefix,
} from "./model-preset-access.util";
import type { AccessSubjectContext } from "./model-presets.types";

function escapeLike(raw: string): string {
  return raw.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

function isPgUniqueViolation(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const rec = err as { code?: unknown; driverError?: { code?: unknown } };
  return rec.code === "23505" || rec.driverError?.code === "23505";
}

function parsePositiveIntUserId(
  raw: string | number | null | undefined,
): number | null {
  if (typeof raw === "number") {
    return Number.isInteger(raw) && raw > 0 ? raw : null;
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!/^\d+$/.test(trimmed)) return null;
    const parsed = Number.parseInt(trimmed, 10);
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
  }
  return null;
}

function normalizeOptionalText(
  raw: string | null | undefined,
  maxLen: number,
  fieldLabel: string,
): string | null {
  if (raw === null || raw === undefined) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.length > maxLen) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: `${fieldLabel} must not exceed ${maxLen} characters.`,
    });
  }
  return trimmed;
}

function requireNonEmptyText(
  raw: string | undefined,
  maxLen: number,
  fieldLabel: string,
): string {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: `${fieldLabel} must not be empty.`,
    });
  }
  if (trimmed.length > maxLen) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: `${fieldLabel} must not exceed ${maxLen} characters.`,
    });
  }
  return trimmed;
}

function toIsoString(value: Date | string | null | undefined): string {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "string" && value.length > 0) return value;
  return new Date().toISOString();
}

interface DirectoryUserRow {
  id: number;
  username: string;
  email: string;
  role: string;
  externalId: string | null;
}

@Injectable()
export class ModelPresetsService {
  private readonly logger = new Logger(ModelPresetsService.name);

  constructor(
    @InjectRepository(ModelPreset)
    private readonly presetRepo: Repository<ModelPreset>,
    @InjectRepository(ModelPresetVersion)
    private readonly versionRepo: Repository<ModelPresetVersion>,
    @Optional()
    @InjectDataSource()
    private readonly dataSource: DataSource | null = null,
    @Optional()
    private readonly audit: AuditService | null = null,
  ) {}

  // ─── Viewer Runtime Discovery ──────────────────────────────────────────────

  /**
   * 返回当前登录用户有权使用的所有已启用虚拟模型预设。
   * - ADMIN 自动放行全部已启用预设；
   * - 普通用户基于真实 `project_members` + `scim_groups` + 角色/用户 ID 执行 deny-wins 评估。
   */
  async listAvailable(
    viewer: AuthUser,
    query: AvailableModelPresetsQueryDto = {},
  ): Promise<AvailableModelPresetListResponseDto> {
    const qb = this.presetRepo
      .createQueryBuilder("preset")
      .where("preset.enabled = :enabled", { enabled: true });

    const search = query.search?.trim();
    if (search) {
      const pattern = `%${escapeLike(search)}%`;
      qb.andWhere(
        `(preset.slug ILIKE :pattern ESCAPE '\\' OR preset.display_name ILIKE :pattern ESCAPE '\\' OR COALESCE(preset.description, '') ILIKE :pattern ESCAPE '\\' OR preset.base_model_ref ILIKE :pattern ESCAPE '\\')`,
        { pattern },
      );
    }

    qb.orderBy("preset.updated_at", "DESC").addOrderBy("preset.slug", "ASC");
    const enabledPresets = await qb.getMany();

    let subject: AccessSubjectContext;
    if (viewer.role === UserRole.ADMIN) {
      subject = {
        userId: viewer.id,
        role: viewer.role,
        projectIds: [],
        scimGroupIds: [],
      };
    } else {
      const memberships = await this.resolveUserMemberships(
        viewer.id,
        viewer.username,
        viewer.email,
      );
      subject = {
        userId: viewer.id,
        role: viewer.role,
        projectIds: memberships.projectIds,
        scimGroupIds: memberships.scimGroupIds,
      };
    }

    const items: AvailableModelPresetViewDto[] = [];
    for (const preset of enabledPresets) {
      const decision = evaluateModelPresetAccess(preset, subject);
      if (!decision.allowed) continue;
      items.push({
        id: preset.id,
        slug: preset.slug,
        displayName: preset.displayName,
        description: preset.description ?? null,
        baseModelRef: preset.baseModelRef,
        params: normalizeModelPresetParams(preset.paramsJson),
        systemPromptPrefix: preset.systemPromptPrefix ?? null,
        boundKbDocIds: Array.isArray(preset.boundKbDocIds)
          ? [...preset.boundKbDocIds]
          : [],
        guardrailProfileId: preset.guardrailProfileId ?? null,
        version: preset.version,
        accessReasonCode: decision.reasonCode,
        accessMatchedRules: decision.matchedRules,
        updatedAt: toIsoString(preset.updatedAt),
      });
    }

    return {
      items,
      total: items.length,
    };
  }

  // ─── Admin CRUD & Versioning ───────────────────────────────────────────────

  async listAdmin(
    query: ListModelPresetsQueryDto = {},
  ): Promise<ModelPresetListResponseDto> {
    const page = clampPage(query.page);
    const pageSize = clampPageSize(query.pageSize, 20);

    const qb = this.presetRepo.createQueryBuilder("preset");

    if (typeof query.enabled === "boolean") {
      qb.andWhere("preset.enabled = :enabled", { enabled: query.enabled });
    }

    const search = query.search?.trim();
    if (search) {
      const pattern = `%${escapeLike(search)}%`;
      qb.andWhere(
        `(preset.slug ILIKE :pattern ESCAPE '\\' OR preset.display_name ILIKE :pattern ESCAPE '\\' OR COALESCE(preset.description, '') ILIKE :pattern ESCAPE '\\' OR preset.base_model_ref ILIKE :pattern ESCAPE '\\')`,
        { pattern },
      );
    }

    qb.orderBy("preset.updated_at", "DESC")
      .addOrderBy("preset.slug", "ASC")
      .skip((page - 1) * pageSize)
      .take(pageSize);

    const [rows, total] = await qb.getManyAndCount();
    const totalPages = total === 0 ? 0 : Math.ceil(total / pageSize);

    return {
      items: rows.map((row) => this.toViewDto(row)),
      total,
      page,
      pageSize,
      totalPages,
    };
  }

  async getById(id: string): Promise<ModelPresetViewDto> {
    const preset = await this.presetRepo.findOne({ where: { id } });
    if (!preset) {
      throw new AppError("STATUS_NOT_FOUND", {
        detail: `Model preset ${id} not found.`,
      });
    }
    return this.toViewDto(preset);
  }

  async create(
    dto: CreateModelPresetDto,
    actor: AuthUser,
  ): Promise<ModelPresetViewDto> {
    const slug = normalizeModelPresetSlug(dto.slug);
    const displayName = requireNonEmptyText(
      dto.displayName,
      160,
      "displayName",
    );
    const description = normalizeOptionalText(
      dto.description,
      4000,
      "description",
    );
    const baseModelRef = requireNonEmptyText(
      dto.baseModelRef,
      160,
      "baseModelRef",
    );
    const paramsJson = normalizeModelPresetParams(dto.params);
    const systemPromptPrefix = normalizeSystemPromptPrefix(
      dto.systemPromptPrefix,
    );
    const boundKbDocIds = normalizeBoundKbDocIds(dto.boundKbDocIds);
    const guardrailProfileId = normalizeGuardrailProfileId(
      dto.guardrailProfileId,
    );
    const accessGrantsJson = normalizeModelPresetAccessGrants(dto.accessGrants);
    const enabled = dto.enabled !== undefined ? Boolean(dto.enabled) : true;
    const commitMessage =
      normalizeOptionalText(dto.commitMessage, 300, "commitMessage") ??
      "Initial version";

    const saved = await this.runInTransaction(
      async (presetRepo, versionRepo) => {
        const existingBySlug = await presetRepo.findOne({ where: { slug } });
        if (existingBySlug) {
          throw new AppError("STATUS_CONFLICT", {
            detail: `Model preset slug "${slug}" already exists.`,
          });
        }

        const entity = presetRepo.create({
          slug,
          displayName,
          description,
          baseModelRef,
          paramsJson,
          systemPromptPrefix,
          boundKbDocIds,
          guardrailProfileId,
          accessGrantsJson,
          enabled,
          version: 1,
          createdByUserId: actor.id,
        });

        let persisted: ModelPreset;
        try {
          // adr-026-exempt: 新建实体首次落库插入（非读取既有行后回写）
          persisted = await presetRepo.save(entity);
        } catch (err: unknown) {
          if (isPgUniqueViolation(err)) {
            throw new AppError("STATUS_CONFLICT", {
              detail: `Model preset slug "${slug}" already exists.`,
            });
          }
          throw err;
        }

        const snapshot = buildModelPresetSnapshot(persisted);
        await versionRepo.insert({
          presetId: persisted.id,
          version: 1,
          snapshotJson: snapshot,
          commitMessage,
          authorUserId: actor.id,
        });

        return persisted;
      },
    );

    await this.writeAuditFailOpen("model_preset.create", saved.id, actor, {
      slug: saved.slug,
      displayName: saved.displayName,
      baseModelRef: saved.baseModelRef,
      version: saved.version,
      enabled: saved.enabled,
      publicToOrg: Boolean(saved.accessGrantsJson?.publicToOrg),
      guardrailProfileId: saved.guardrailProfileId,
      boundKbDocCount: saved.boundKbDocIds.length,
      commitMessage,
    });

    return this.toViewDto(saved);
  }

  async update(
    id: string,
    dto: UpdateModelPresetDto,
    actor: AuthUser,
  ): Promise<ModelPresetViewDto> {
    const commitMessage = normalizeOptionalText(
      dto.commitMessage,
      300,
      "commitMessage",
    );

    const { updated, previousVersion, changedFields } =
      await this.runInTransaction(async (presetRepo, versionRepo, lockable) => {
        const existing = await this.loadPresetForWrite(
          presetRepo,
          id,
          lockable,
        );
        if (!existing) {
          throw new AppError("STATUS_NOT_FOUND", {
            detail: `Model preset ${id} not found.`,
          });
        }

        const nextSlug =
          dto.slug !== undefined
            ? normalizeModelPresetSlug(dto.slug)
            : existing.slug;
        if (nextSlug !== existing.slug) {
          const conflict = await presetRepo.findOne({
            where: { slug: nextSlug },
          });
          if (conflict && conflict.id !== existing.id) {
            throw new AppError("STATUS_CONFLICT", {
              detail: `Model preset slug "${nextSlug}" already exists.`,
            });
          }
        }

        const nextDisplayName =
          dto.displayName !== undefined
            ? requireNonEmptyText(dto.displayName, 160, "displayName")
            : existing.displayName;
        const nextDescription =
          dto.description !== undefined
            ? normalizeOptionalText(dto.description, 4000, "description")
            : existing.description;
        const nextBaseModelRef =
          dto.baseModelRef !== undefined
            ? requireNonEmptyText(dto.baseModelRef, 160, "baseModelRef")
            : existing.baseModelRef;
        const nextParamsJson =
          dto.params !== undefined
            ? normalizeModelPresetParams(dto.params)
            : normalizeModelPresetParams(existing.paramsJson);
        const nextSystemPromptPrefix =
          dto.systemPromptPrefix !== undefined
            ? normalizeSystemPromptPrefix(dto.systemPromptPrefix)
            : existing.systemPromptPrefix;
        const nextBoundKbDocIds =
          dto.boundKbDocIds !== undefined
            ? normalizeBoundKbDocIds(dto.boundKbDocIds)
            : Array.isArray(existing.boundKbDocIds)
              ? [...existing.boundKbDocIds]
              : [];
        const nextGuardrailProfileId =
          dto.guardrailProfileId !== undefined
            ? normalizeGuardrailProfileId(dto.guardrailProfileId)
            : existing.guardrailProfileId;
        const nextAccessGrantsJson =
          dto.accessGrants !== undefined
            ? normalizeModelPresetAccessGrants(dto.accessGrants)
            : normalizeModelPresetAccessGrants(existing.accessGrantsJson);
        const nextEnabled =
          dto.enabled !== undefined ? Boolean(dto.enabled) : existing.enabled;

        const nextVersion = existing.version + 1;
        const changed: string[] = [];
        if (dto.slug !== undefined) changed.push("slug");
        if (dto.displayName !== undefined) changed.push("displayName");
        if (dto.description !== undefined) changed.push("description");
        if (dto.baseModelRef !== undefined) changed.push("baseModelRef");
        if (dto.params !== undefined) changed.push("params");
        if (dto.systemPromptPrefix !== undefined)
          changed.push("systemPromptPrefix");
        if (dto.boundKbDocIds !== undefined) changed.push("boundKbDocIds");
        if (dto.guardrailProfileId !== undefined)
          changed.push("guardrailProfileId");
        if (dto.accessGrants !== undefined) changed.push("accessGrants");
        if (dto.enabled !== undefined) changed.push("enabled");

        const updatePatch = {
          slug: nextSlug,
          displayName: nextDisplayName,
          description: nextDescription,
          baseModelRef: nextBaseModelRef,
          paramsJson: nextParamsJson,
          systemPromptPrefix: nextSystemPromptPrefix,
          boundKbDocIds: nextBoundKbDocIds,
          guardrailProfileId: nextGuardrailProfileId,
          accessGrantsJson: nextAccessGrantsJson,
          enabled: nextEnabled,
          version: nextVersion,
        };

        try {
          await presetRepo.update({ id: existing.id }, updatePatch);
        } catch (err: unknown) {
          if (isPgUniqueViolation(err)) {
            throw new AppError("STATUS_CONFLICT", {
              detail: `Model preset slug "${nextSlug}" already exists.`,
            });
          }
          throw err;
        }

        const merged: ModelPreset = {
          ...existing,
          ...updatePatch,
          updatedAt: new Date(),
        };

        const snapshot = buildModelPresetSnapshot(merged);
        await versionRepo.insert({
          presetId: existing.id,
          version: nextVersion,
          snapshotJson: snapshot,
          commitMessage,
          authorUserId: actor.id,
        });

        const reloaded =
          (await presetRepo.findOne({ where: { id: existing.id } })) ?? merged;

        return {
          updated: reloaded,
          previousVersion: existing.version,
          changedFields: changed,
        };
      });

    await this.writeAuditFailOpen("model_preset.update", updated.id, actor, {
      slug: updated.slug,
      previousVersion,
      version: updated.version,
      changedFields,
      enabled: updated.enabled,
      commitMessage,
    });

    return this.toViewDto(updated);
  }

  async remove(
    id: string,
    actor: AuthUser,
  ): Promise<DeleteModelPresetResponseDto> {
    const removed = await this.runInTransaction(
      async (presetRepo, versionRepo) => {
        const existing = await presetRepo.findOne({ where: { id } });
        if (!existing) {
          throw new AppError("STATUS_NOT_FOUND", {
            detail: `Model preset ${id} not found.`,
          });
        }
        await versionRepo.delete({ presetId: existing.id });
        await presetRepo.delete({ id: existing.id });
        return existing;
      },
    );

    await this.writeAuditFailOpen("model_preset.delete", removed.id, actor, {
      slug: removed.slug,
      displayName: removed.displayName,
      lastVersion: removed.version,
    });

    return {
      deleted: true,
      id: removed.id,
      slug: removed.slug,
    };
  }

  async listVersions(id: string): Promise<ModelPresetVersionListResponseDto> {
    const preset = await this.presetRepo.findOne({ where: { id } });
    if (!preset) {
      throw new AppError("STATUS_NOT_FOUND", {
        detail: `Model preset ${id} not found.`,
      });
    }

    const versions = await this.versionRepo.find({
      where: { presetId: id },
      order: { version: "DESC" },
    });

    const items: ModelPresetVersionViewDto[] = versions.map((v) => ({
      id: v.id,
      presetId: v.presetId,
      version: v.version,
      snapshot: v.snapshotJson,
      commitMessage: v.commitMessage ?? null,
      authorUserId: v.authorUserId ?? null,
      createdAt: toIsoString(v.createdAt),
    }));

    return {
      presetId: preset.id,
      currentVersion: preset.version,
      items,
      total: items.length,
    };
  }

  async restoreVersion(
    id: string,
    targetVersion: number,
    dto: RestoreModelPresetVersionDto,
    actor: AuthUser,
  ): Promise<ModelPresetViewDto> {
    if (!Number.isInteger(targetVersion) || targetVersion < 1) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "version must be a positive integer.",
      });
    }

    const commitMessage =
      normalizeOptionalText(dto?.commitMessage, 300, "commitMessage") ??
      `Restored from v${targetVersion}`;

    const { restored, previousVersion } = await this.runInTransaction(
      async (presetRepo, versionRepo, lockable) => {
        const existing = await this.loadPresetForWrite(
          presetRepo,
          id,
          lockable,
        );
        if (!existing) {
          throw new AppError("STATUS_NOT_FOUND", {
            detail: `Model preset ${id} not found.`,
          });
        }

        const versionRow = await versionRepo.findOne({
          where: { presetId: id, version: targetVersion },
        });
        if (!versionRow) {
          throw new AppError("STATUS_NOT_FOUND", {
            detail: `Version v${targetVersion} not found for model preset ${id}.`,
          });
        }

        const snap = versionRow.snapshotJson;
        const restoredSlug = normalizeModelPresetSlug(snap.slug);
        if (restoredSlug !== existing.slug) {
          const slugCollision = await presetRepo.findOne({
            where: { slug: restoredSlug },
          });
          if (slugCollision && slugCollision.id !== existing.id) {
            throw new AppError("STATUS_CONFLICT", {
              detail: `Cannot restore v${targetVersion}: slug "${restoredSlug}" is currently used by another preset.`,
            });
          }
        }

        const nextVersion = existing.version + 1;
        const restorePatch = {
          slug: restoredSlug,
          displayName: requireNonEmptyText(
            snap.displayName,
            160,
            "displayName",
          ),
          description: normalizeOptionalText(
            snap.description,
            4000,
            "description",
          ),
          baseModelRef: requireNonEmptyText(
            snap.baseModelRef,
            160,
            "baseModelRef",
          ),
          paramsJson: normalizeModelPresetParams(snap.params),
          systemPromptPrefix: normalizeSystemPromptPrefix(
            snap.systemPromptPrefix,
          ),
          boundKbDocIds: normalizeBoundKbDocIds(snap.boundKbDocIds),
          guardrailProfileId: normalizeGuardrailProfileId(
            snap.guardrailProfileId,
          ),
          accessGrantsJson: normalizeModelPresetAccessGrants(snap.accessGrants),
          enabled: Boolean(snap.enabled),
          version: nextVersion,
        };

        try {
          await presetRepo.update({ id: existing.id }, restorePatch);
        } catch (err: unknown) {
          if (isPgUniqueViolation(err)) {
            throw new AppError("STATUS_CONFLICT", {
              detail: `Cannot restore v${targetVersion}: slug "${restoredSlug}" is currently used by another preset.`,
            });
          }
          throw err;
        }

        const merged: ModelPreset = {
          ...existing,
          ...restorePatch,
          updatedAt: new Date(),
        };

        const newSnapshot = buildModelPresetSnapshot(merged);
        await versionRepo.insert({
          presetId: existing.id,
          version: nextVersion,
          snapshotJson: newSnapshot,
          commitMessage,
          authorUserId: actor.id,
        });

        const reloaded =
          (await presetRepo.findOne({ where: { id: existing.id } })) ?? merged;

        return {
          restored: reloaded,
          previousVersion: existing.version,
        };
      },
    );

    await this.writeAuditFailOpen("model_preset.restore", restored.id, actor, {
      slug: restored.slug,
      restoredFromVersion: targetVersion,
      previousVersion,
      version: restored.version,
      commitMessage,
    });

    return this.toViewDto(restored);
  }

  // ─── Admin Dry-Run Access Evaluation ───────────────────────────────────────

  async checkAccess(
    id: string,
    dto: CheckModelPresetAccessDto,
  ): Promise<CheckModelPresetAccessResponseDto> {
    const preset = await this.presetRepo.findOne({ where: { id } });
    if (!preset) {
      throw new AppError("STATUS_NOT_FOUND", {
        detail: `Model preset ${id} not found.`,
      });
    }

    let role = dto.role;
    let projectIds = dto.projectIds;
    let scimGroupIds = dto.scimGroupIds;
    let resolvedFromDirectory = false;

    const shouldResolveDirectory = dto.resolveUserMemberships !== false;
    const numericUserId = parsePositiveIntUserId(dto.userId);
    if (shouldResolveDirectory && numericUserId !== null) {
      const directoryUser = await this.lookupDirectoryUser(numericUserId);
      if (directoryUser) {
        resolvedFromDirectory = true;
        if (role === undefined) {
          role = directoryUser.role;
        }
        if (projectIds === undefined || scimGroupIds === undefined) {
          const memberships = await this.resolveUserMemberships(
            directoryUser.id,
            directoryUser.username,
            directoryUser.email,
            directoryUser.externalId,
          );
          if (projectIds === undefined) {
            projectIds = memberships.projectIds;
          }
          if (scimGroupIds === undefined) {
            scimGroupIds = memberships.scimGroupIds;
          }
        }
      }
    }

    const subject: AccessSubjectContext = {
      userId: dto.userId ?? null,
      role: role ?? null,
      projectIds: projectIds ?? [],
      scimGroupIds: scimGroupIds ?? [],
    };

    const decision = evaluateModelPresetAccess(preset, subject);
    const hypotheticalDecision = preset.enabled
      ? decision
      : evaluateModelPresetAccess(preset, subject, { ignoreDisabled: true });

    return {
      presetId: preset.id,
      slug: preset.slug,
      presetEnabled: preset.enabled,
      allowed: decision.allowed,
      reasonCode: decision.reasonCode,
      reason: decision.reason,
      matchedRules: decision.matchedRules,
      wouldBeAllowedIfEnabled: hypotheticalDecision.allowed,
      resolvedFromDirectory,
      evaluatedSubject: decision.evaluatedSubject,
    };
  }

  // ─── Internal Helpers ──────────────────────────────────────────────────────

  private async runInTransaction<T>(
    work: (
      presetRepo: Repository<ModelPreset>,
      versionRepo: Repository<ModelPresetVersion>,
      lockable: boolean,
    ) => Promise<T>,
  ): Promise<T> {
    if (this.dataSource && typeof this.dataSource.transaction === "function") {
      return this.dataSource.transaction(async (em) =>
        work(
          em.getRepository(ModelPreset),
          em.getRepository(ModelPresetVersion),
          true,
        ),
      );
    }
    return work(this.presetRepo, this.versionRepo, false);
  }

  private async loadPresetForWrite(
    presetRepo: Repository<ModelPreset>,
    id: string,
    lockable: boolean,
  ): Promise<ModelPreset | null> {
    if (lockable && typeof presetRepo.createQueryBuilder === "function") {
      return presetRepo
        .createQueryBuilder("preset")
        .setLock("pessimistic_write")
        .where("preset.id = :id", { id })
        .getOne();
    }
    return presetRepo.findOne({ where: { id } });
  }

  private async lookupDirectoryUser(
    userId: number,
  ): Promise<DirectoryUserRow | null> {
    if (!this.dataSource || typeof this.dataSource.query !== "function") {
      return null;
    }
    try {
      const rows = (await this.dataSource.query(
        `SELECT "id", "username", "email", "role", "externalId" FROM "users" WHERE "id" = $1 LIMIT 1`,
        [userId],
      )) as DirectoryUserRow[];
      return rows[0] ?? null;
    } catch (err: unknown) {
      this.logger.warn(
        `Directory user lookup failed for user ${userId}: ${err instanceof Error ? err.message : String(err)}`,
      );
      return null;
    }
  }

  /**
   * 查询用户在 PostgreSQL 中的真实项目成员关系与 SCIM 组归属。
   * 异常时 fail-closed 返回空数组（不扩大授权面）。
   */
  private async resolveUserMemberships(
    userId: number,
    username?: string | null,
    email?: string | null,
    knownExternalId?: string | null,
  ): Promise<{ projectIds: string[]; scimGroupIds: string[] }> {
    if (!this.dataSource || typeof this.dataSource.query !== "function") {
      return { projectIds: [], scimGroupIds: [] };
    }

    const projectIds: string[] = [];
    const scimGroupIds: string[] = [];

    try {
      const projectRows = (await this.dataSource.query(
        `SELECT "projectId" FROM "project_members" WHERE "userId" = $1`,
        [userId],
      )) as Array<{ projectId: string }>;
      for (const row of projectRows) {
        if (typeof row.projectId === "string" && row.projectId.trim()) {
          projectIds.push(row.projectId.trim().toLowerCase());
        }
      }
    } catch (err: unknown) {
      this.logger.warn(
        `Project membership lookup failed for user ${userId}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    try {
      let externalId = knownExternalId ?? null;
      if (knownExternalId === undefined) {
        const userRows = (await this.dataSource.query(
          `SELECT "externalId" FROM "users" WHERE "id" = $1 LIMIT 1`,
          [userId],
        )) as Array<{ externalId: string | null }>;
        externalId = userRows[0]?.externalId ?? null;
      }

      const candidateMemberValues = Array.from(
        new Set(
          [
            String(userId),
            username?.trim(),
            email?.trim(),
            externalId?.trim(),
          ].filter((v): v is string => Boolean(v && v.length > 0)),
        ),
      );

      if (candidateMemberValues.length > 0) {
        const groupRows = (await this.dataSource.query(
          `
            SELECT g."id", g."externalId"
            FROM "scim_groups" g
            WHERE EXISTS (
              SELECT 1
              FROM jsonb_array_elements(COALESCE(g."members", '[]'::jsonb)) AS m
              WHERE (m->>'value') = ANY($1::text[])
            )
          `,
          [candidateMemberValues],
        )) as Array<{ id: string; externalId: string | null }>;

        for (const row of groupRows) {
          if (typeof row.id === "string" && row.id.trim()) {
            scimGroupIds.push(row.id.trim().toLowerCase());
          }
          if (typeof row.externalId === "string" && row.externalId.trim()) {
            scimGroupIds.push(row.externalId.trim());
          }
        }
      }
    } catch (err: unknown) {
      this.logger.warn(
        `SCIM group lookup failed for user ${userId}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    return {
      projectIds: Array.from(new Set(projectIds)),
      scimGroupIds: Array.from(new Set(scimGroupIds)),
    };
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
        userId: actor.id,
        username: actor.username,
        action,
        resource: "model_preset",
        resourceId,
        detail,
        result: "success",
      });
    } catch (err: unknown) {
      this.logger.warn(
        `Audit log write failed on ${action} (${resourceId}): ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  private toViewDto(row: ModelPreset): ModelPresetViewDto {
    return {
      id: row.id,
      slug: row.slug,
      displayName: row.displayName,
      description: row.description ?? null,
      baseModelRef: row.baseModelRef,
      params: normalizeModelPresetParams(row.paramsJson),
      systemPromptPrefix: row.systemPromptPrefix ?? null,
      boundKbDocIds: Array.isArray(row.boundKbDocIds)
        ? [...row.boundKbDocIds]
        : [],
      guardrailProfileId: row.guardrailProfileId ?? null,
      accessGrants: normalizeModelPresetAccessGrants(row.accessGrantsJson),
      enabled: Boolean(row.enabled),
      version: row.version,
      createdByUserId: row.createdByUserId ?? null,
      createdAt: toIsoString(row.createdAt),
      updatedAt: toIsoString(row.updatedAt),
    };
  }
}
