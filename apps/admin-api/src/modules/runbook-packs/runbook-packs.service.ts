// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1184 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectDataSource, InjectRepository } from "@nestjs/typeorm";
import { DataSource, type FindOptionsWhere, In, Repository } from "typeorm";

import { AppError } from "../../common/errors/app-error";
import { isUuidShape } from "../../common/decorators/is-uuid-shape.decorator";
import {
  isApiKeyUser,
  type RequestUser,
} from "../../common/interfaces/auth-user.interface";
import { AuditService, type AuditLogPayload } from "../audit/audit.service";
import { Capability } from "../capability/entities/capability.entity";
import { isProjectRole } from "../project/entities/project-member.entity";
import { Sop } from "../sop/entities/sop.entity";
import { SOP_CAPABILITIES } from "../sop/sop-frontmatter";
import { UserRole } from "../users/entities/user.entity";
import {
  BUNDLED_RUNBOOK_PACK_MAP,
  BUNDLED_RUNBOOK_PACKS,
} from "./bundled-runbook-packs";
import {
  CreateCustomRunbookPackDto,
  InstallRunbookPackDto,
  InstallRunbookPackResponseDto,
  ListRunbookPackInstallsQueryDto,
  ListRunbookPacksQueryDto,
  PreflightRunbookPackDto,
  RunbookPackInstallListResponseDto,
  RunbookPackInstallViewDto,
  RunbookPackListResponseDto,
  RunbookPackPlannedRoleSpecDto,
  RunbookPackPlannedSopDto,
  RunbookPackPlannedTriggerDto,
  RunbookPackPreflightResponseDto,
  RunbookPackViewDto,
} from "./dto/runbook-packs.dto";
import { CustomRunbookPack } from "./entities/custom-runbook-pack.entity";
import { RunbookPackInstall } from "./entities/runbook-pack-install.entity";
import {
  assessSurfaceRisk,
  buildTargetSopSlug,
  MAX_RENDERED_SOP_TITLE_LENGTH,
  normalizeAndValidatePackManifest,
  normalizeSlugPrefix,
  renderTemplateString,
  resolvePackParameters,
  RUNBOOK_PACK_CATEGORIES,
  verifyPackManifestDigest,
  type RunbookPackCollisionStrategy,
  type RunbookPackCreatedResources,
  type RunbookPackCreatedRoleResource,
  type RunbookPackCreatedSopResource,
  type RunbookPackCreatedTriggerResource,
  type RunbookPackManifest,
  type RunbookPackSource,
} from "./runbook-pack-manifest.util";

export const RUNBOOK_PACK_AUDIT_ACTIONS = {
  customCreate: "runbook_pack.custom_create",
  install: "runbook_pack.install",
} as const;

const RECENT_INSTALL_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;
const DEFAULT_INSTALL_LIST_LIMIT = 50;
const MAX_INSTALL_LIST_LIMIT = 200;
const MAX_SUFFIX_ATTEMPTS = 50;

const SAFE_DRAFT_NOTICE =
  "Safe-by-default installation: all SOPs are created in draft state and all trigger/schedule templates remain disabled until explicitly reviewed and activated by an administrator.";

interface ResolvedPack {
  source: RunbookPackSource;
  manifest: RunbookPackManifest;
  manifestSha256: string;
  verified: boolean;
  createdBy: number | null;
  createdAt: Date | null;
  updatedAt: Date | null;
}

interface PackInstallStats {
  installCount: number;
  recentInstallCount: number;
  lastInstalledAt: string | null;
}

function toIsoOrNull(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString();
  }
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

function resolveRequiredUserId(user?: RequestUser | null): number {
  if (!user) {
    throw new AppError("STATUS_UNAUTHORIZED", {
      detail: "Authenticated user is required.",
    });
  }
  const candidate = isApiKeyUser(user) ? user.userId : user.id;
  if (!Number.isInteger(candidate) || candidate <= 0) {
    throw new AppError("STATUS_UNAUTHORIZED", {
      detail: "Authenticated user id is invalid.",
    });
  }
  return candidate;
}

function resolveAuditActor(user?: RequestUser | null): {
  userId?: number;
  username?: string;
} {
  if (!user) return {};
  if (isApiKeyUser(user)) {
    return {
      userId: user.userId,
      username: `apiKey:${user.keyPrefix}`,
    };
  }
  return {
    userId: user.id,
    username: user.username,
  };
}

function getPgErrorCode(err: unknown): string | null {
  if (!err || typeof err !== "object") return null;
  const obj = err as { code?: unknown; driverError?: { code?: unknown } };
  if (typeof obj.code === "string") return obj.code;
  if (obj.driverError && typeof obj.driverError.code === "string") {
    return obj.driverError.code;
  }
  return null;
}

function clampInstallLimit(raw?: number): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    return DEFAULT_INSTALL_LIST_LIMIT;
  }
  return Math.min(MAX_INSTALL_LIST_LIMIT, Math.max(1, Math.trunc(raw)));
}

@Injectable()
export class RunbookPacksService {
  private readonly logger = new Logger(RunbookPacksService.name);

  constructor(
    @InjectRepository(RunbookPackInstall)
    private readonly installRepo: Repository<RunbookPackInstall>,
    @InjectRepository(CustomRunbookPack)
    private readonly customPackRepo: Repository<CustomRunbookPack>,
    @Optional()
    private readonly audit: AuditService | null = null,
    @Optional()
    @InjectRepository(Sop)
    private readonly sopRepo: Repository<Sop> | null = null,
    @Optional()
    @InjectRepository(Capability)
    private readonly capabilityRepo: Repository<Capability> | null = null,
    @Optional()
    @InjectDataSource()
    private readonly dataSource: DataSource | null = null,
  ) {}

  /**
   * List built-in curated enterprise packs merged with organization-registered
   * custom packs, enriched with install counts and filtered by category/search.
   */
  async listPacks(
    query: ListRunbookPacksQueryDto = {},
  ): Promise<RunbookPackListResponseDto> {
    const customRows = await this.customPackRepo.find({
      order: { updatedAt: "DESC" },
    });

    const statsMap = await this.loadInstallStatsMap();

    const allPacks: ResolvedPack[] = [
      ...BUNDLED_RUNBOOK_PACKS.map((pack): ResolvedPack => ({
        source: "builtin",
        manifest: pack.manifest,
        manifestSha256: pack.manifestSha256,
        verified: verifyPackManifestDigest(pack.manifest, pack.manifestSha256),
        createdBy: null,
        createdAt: null,
        updatedAt: null,
      })),
      ...customRows.map((row): ResolvedPack => ({
        source: "custom",
        manifest: row.manifestJson,
        manifestSha256: row.manifestSha256,
        verified: verifyPackManifestDigest(
          row.manifestJson,
          row.manifestSha256,
        ),
        createdBy: row.createdBy ?? null,
        createdAt: row.createdAt ?? null,
        updatedAt: row.updatedAt ?? null,
      })),
    ];

    const categoryFilter = query.category?.trim().toLowerCase() || null;
    const sourceFilter = query.source?.trim().toLowerCase() || null;
    const searchNeedle = query.search?.trim().toLowerCase() || null;

    const filtered = allPacks.filter((pack) => {
      if (categoryFilter && pack.manifest.category !== categoryFilter) {
        return false;
      }
      if (sourceFilter && pack.source !== sourceFilter) {
        return false;
      }
      if (searchNeedle) {
        const haystack = [
          pack.manifest.slug,
          pack.manifest.name,
          pack.manifest.description,
          pack.manifest.category,
          ...pack.manifest.tags,
        ]
          .join(" ")
          .toLowerCase();
        if (!haystack.includes(searchNeedle)) {
          return false;
        }
      }
      return true;
    });

    const items = filtered.map((pack) =>
      this.toPackView(pack, statsMap.get(pack.manifest.slug)),
    );

    return {
      items,
      total: items.length,
      categories: [...RUNBOOK_PACK_CATEGORIES],
    };
  }

  /**
   * List persisted pack installation history ordered by most recent first.
   *
   * Visibility policy:
   *  - Global `ADMIN`: all installs across all projects;
   *  - Non-ADMIN (`USER` or API key): installs where `installedBy === userId`
   *    OR `projectId` belongs to caller's `project_members`; explicitly
   *    filtering by an unauthorized `projectId` throws `403 Forbidden`.
   */
  async listInstalls(
    query: ListRunbookPackInstallsQueryDto = {},
    user?: RequestUser | null,
  ): Promise<RunbookPackInstallListResponseDto> {
    const userId = resolveRequiredUserId(user);
    const isAdmin =
      Boolean(user) && !isApiKeyUser(user) && user.role === UserRole.ADMIN;
    const limit = clampInstallLimit(query.limit);
    const baseWhere: FindOptionsWhere<RunbookPackInstall> = {};

    if (query.packSlug) {
      baseWhere.packSlug = query.packSlug.trim().toLowerCase();
    }
    let requestedProjectId: string | null = null;
    if (query.projectId) {
      requestedProjectId = this.requireUuid(query.projectId, "projectId");
      baseWhere.projectId = requestedProjectId;
    }
    if (query.status) {
      baseWhere.status = query.status;
    }

    let where:
      | FindOptionsWhere<RunbookPackInstall>
      | FindOptionsWhere<RunbookPackInstall>[];

    if (isAdmin) {
      where = baseWhere;
    } else {
      const memberProjectIds = await this.loadUserProjectIds(userId);
      if (requestedProjectId) {
        if (!memberProjectIds.has(requestedProjectId)) {
          throw new AppError("STATUS_FORBIDDEN", {
            detail:
              "You do not have access to view runbook pack install history for the requested project.",
          });
        }
        where = baseWhere;
      } else {
        const clauses: FindOptionsWhere<RunbookPackInstall>[] = [
          { ...baseWhere, installedBy: userId },
        ];
        if (memberProjectIds.size > 0) {
          clauses.push({
            ...baseWhere,
            projectId: In(Array.from(memberProjectIds)),
          });
        }
        where = clauses;
      }
    }

    const [rows, total] = await this.installRepo.findAndCount({
      where,
      order: { installedAt: "DESC", createdAt: "DESC" },
      take: limit,
    });

    return {
      items: rows.map((row) => this.toInstallView(row)),
      total,
    };
  }

  /**
   * Register a validated custom signed pack (`acf-runbook-pack/1`).
   * Rejects prototype pollution keys, unsafe auto-publish/auto-enable flags,
   * digest mismatches, and slug collisions. Emits `runbook_pack.custom_create`.
   */
  async createCustomPack(
    dto: CreateCustomRunbookPackDto,
    user?: RequestUser | null,
  ): Promise<RunbookPackViewDto> {
    const userId = resolveRequiredUserId(user);
    const { manifest, manifestSha256 } = normalizeAndValidatePackManifest(
      dto.manifest,
    );

    if (
      dto.expectedManifestSha256 !== undefined &&
      !verifyPackManifestDigest(manifest, dto.expectedManifestSha256)
    ) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail:
          "expectedManifestSha256 does not match canonical manifest SHA-256 digest.",
      });
    }

    if (BUNDLED_RUNBOOK_PACK_MAP.has(manifest.slug)) {
      throw new AppError("STATUS_CONFLICT", {
        detail: `Runbook pack slug "${manifest.slug}" is reserved by a built-in pack.`,
      });
    }

    const existing = await this.customPackRepo.findOne({
      where: { slug: manifest.slug },
    });
    if (existing) {
      throw new AppError("STATUS_CONFLICT", {
        detail: `Custom runbook pack "${manifest.slug}" already exists.`,
      });
    }

    const entity = this.customPackRepo.create({
      slug: manifest.slug,
      name: manifest.name,
      category: manifest.category,
      version: manifest.version,
      description: manifest.description,
      manifestJson: manifest,
      manifestSha256,
      createdBy: userId,
    });

    let saved: CustomRunbookPack;
    try {
      saved = await this.customPackRepo.save(entity);
    } catch (err) {
      if (getPgErrorCode(err) === "23505") {
        throw new AppError("STATUS_CONFLICT", {
          detail: `Custom runbook pack "${manifest.slug}" already exists.`,
        });
      }
      throw err;
    }

    const actor = resolveAuditActor(user);
    await this.writeAuditFailOpen({
      userId: actor.userId,
      username: actor.username,
      action: "runbook_pack.custom_create",
      resource: "custom_runbook_pack",
      resourceId: saved.id,
      detail: {
        slug: saved.slug,
        version: saved.version,
        category: saved.category,
        manifestSha256: saved.manifestSha256,
        sopCount: manifest.sopTemplates.length,
        roleSpecCount: manifest.roleSpecs.length,
        triggerTemplateCount: manifest.triggerTemplates.length,
        dangerousFlags: manifest.declaredSurface.dangerousFlags,
      },
      result: "success",
    });

    return this.toPackView(
      {
        source: "custom",
        manifest: saved.manifestJson,
        manifestSha256: saved.manifestSha256,
        verified: true,
        createdBy: saved.createdBy,
        createdAt: saved.createdAt,
        updatedAt: saved.updatedAt,
      },
      undefined,
    );
  }

  /**
   * Dry-run compatibility, capability-surface, env-key, and SOP slug collision
   * preview. Strictly performs ZERO database writes.
   */
  async preflightPack(
    slug: string,
    dto: PreflightRunbookPackDto = {},
  ): Promise<RunbookPackPreflightResponseDto> {
    if (dto.projectId !== undefined && dto.projectId !== null) {
      this.requireUuid(dto.projectId, "projectId");
    }

    const pack = await this.resolvePackBySlug(slug);
    const manifest = pack.manifest;
    const slugPrefix = normalizeSlugPrefix(dto.slugPrefix);
    const { resolved: resolvedParams, missingRequiredParams } =
      resolvePackParameters(manifest.parameters, dto.params);

    const requiredCapabilities = [...manifest.requiredCapabilities];
    const availableCapsSet = await this.resolveAvailableCapabilities(
      requiredCapabilities,
      dto.availableCapabilities,
    );
    const availableCapabilities = Array.from(availableCapsSet).sort();
    const missingCapabilities = requiredCapabilities.filter(
      (cap) => !availableCapsSet.has(cap),
    );

    const requiredEnvKeys = [...manifest.declaredSurface.envKeys];
    const callerDeclaredEnv = Array.isArray(dto.availableEnvKeys);
    const declaredEnvSet = new Set(
      (dto.availableEnvKeys ?? [])
        .map((k) => k.trim())
        .filter((k) => k.length > 0),
    );
    const missingEnvKeys = callerDeclaredEnv
      ? requiredEnvKeys.filter((k) => !declaredEnvSet.has(k))
      : [...requiredEnvKeys];
    const envCheckMode: "caller_declared" | "advisory_only" = callerDeclaredEnv
      ? "caller_declared"
      : "advisory_only";

    const surfaceRisk = assessSurfaceRisk(manifest.declaredSurface);

    const targetSlugs = manifest.sopTemplates.map((tpl) =>
      buildTargetSopSlug(tpl.slug, slugPrefix),
    );
    const existingSlugSet = await this.findExistingSopSlugs(targetSlugs);

    const plannedSops: RunbookPackPlannedSopDto[] = manifest.sopTemplates.map(
      (tpl, idx) => {
        const targetSlug = targetSlugs[idx];
        const titleRender = renderTemplateString(tpl.title, resolvedParams);
        const bodyRender = renderTemplateString(
          tpl.bodyMarkdown,
          resolvedParams,
        );
        const unresolvedParams = Array.from(
          new Set([
            ...titleRender.unresolvedKeys,
            ...bodyRender.unresolvedKeys,
          ]),
        ).sort();
        return {
          templateSlug: tpl.slug,
          targetSlug,
          title: titleRender.rendered,
          initialStatus: "draft",
          collides: existingSlugSet.has(targetSlug),
          unresolvedParams,
        };
      },
    );

    const sopSlugCollisions = plannedSops
      .filter((s) => s.collides)
      .map((s) => s.targetSlug);

    const plannedRoleSpecs: RunbookPackPlannedRoleSpecDto[] =
      manifest.roleSpecs.map((role) => ({
        roleKey: role.roleKey,
        title: role.title,
        status: "draft",
        approvalGateRequired: role.approvalGateRequired,
        defaultPermissionProfile: role.defaultPermissionProfile,
      }));

    const plannedTriggerTemplates: RunbookPackPlannedTriggerDto[] =
      manifest.triggerTemplates.map((trigger) => ({
        key: trigger.key,
        name: trigger.name,
        kind: trigger.kind,
        initialEnabled: false,
        status: "disabled",
      }));

    const warnings: string[] = [...surfaceRisk.surfaceWarnings];
    if (!pack.verified) {
      warnings.push(
        "Stored manifest SHA-256 digest does not match manifest content; installation will be blocked.",
      );
    }
    if (missingCapabilities.length > 0) {
      warnings.push(
        `Missing required capabilities: ${missingCapabilities.join(", ")}.`,
      );
    }
    if (missingEnvKeys.length > 0) {
      warnings.push(
        envCheckMode === "caller_declared"
          ? `Missing declared environment keys: ${missingEnvKeys.join(", ")}.`
          : `Verify required environment keys before activating triggers: ${missingEnvKeys.join(", ")}.`,
      );
    }
    if (sopSlugCollisions.length > 0) {
      warnings.push(
        `Existing SOP slug collisions detected: ${sopSlugCollisions.join(", ")}. Provide slugPrefix or choose collisionStrategy="suffix"|"skip".`,
      );
    }
    if (missingRequiredParams.length > 0) {
      warnings.push(
        `Missing required parameters: ${missingRequiredParams.join(", ")}.`,
      );
    }

    const canInstall =
      pack.verified &&
      sopSlugCollisions.length === 0 &&
      missingRequiredParams.length === 0;
    const compatible = canInstall && missingCapabilities.length === 0;

    return {
      packSlug: manifest.slug,
      packVersion: manifest.version,
      packName: manifest.name,
      source: pack.source,
      schema: manifest.schema,
      manifestSha256: pack.manifestSha256,
      manifestVerified: pack.verified,
      dryRunOnly: true,
      zeroDbWrites: true,
      compatible,
      canInstall,
      requiresRiskAck: surfaceRisk.requiresRiskAck,
      riskLevel: surfaceRisk.riskLevel,
      declaredSurface: manifest.declaredSurface,
      requiredCapabilities,
      availableCapabilities,
      missingCapabilities,
      requiredEnvKeys,
      missingEnvKeys,
      envCheckMode,
      missingRequiredParams,
      sopSlugCollisions,
      surfaceWarnings: surfaceRisk.surfaceWarnings,
      warnings,
      draftNotice: SAFE_DRAFT_NOTICE,
      plannedSops,
      plannedRoleSpecs,
      plannedTriggerTemplates,
    };
  }

  /**
   * Safe-by-default enterprise runbook pack installer.
   * Creates draft SOPs (`status: "draft"`, `currentVersion: null`) when the
   * `sops` table is present (or returns a clean draft plan manifest otherwise),
   * keeps all trigger/schedule templates disabled, persists a
   * `runbook_pack_installs` record, and writes audit `runbook_pack.install`.
   */
  async installPack(
    slug: string,
    dto: InstallRunbookPackDto = {},
    user?: RequestUser | null,
  ): Promise<InstallRunbookPackResponseDto> {
    const userId = resolveRequiredUserId(user);
    const projectId =
      dto.projectId !== undefined && dto.projectId !== null
        ? this.requireUuid(dto.projectId, "projectId")
        : null;
    const slugPrefix = normalizeSlugPrefix(dto.slugPrefix);
    const collisionStrategy: RunbookPackCollisionStrategy =
      dto.collisionStrategy ?? "fail";

    const pack = await this.resolvePackBySlug(slug);
    const manifest = pack.manifest;

    if (!pack.verified) {
      throw new AppError("STATUS_CONFLICT", {
        detail: `Runbook pack "${manifest.slug}" failed SHA-256 manifest integrity verification.`,
      });
    }

    const { resolved: resolvedParams, missingRequiredParams } =
      resolvePackParameters(manifest.parameters, dto.params);
    if (missingRequiredParams.length > 0) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `Missing required pack parameters: ${missingRequiredParams.join(", ")}.`,
      });
    }

    const surfaceRisk = assessSurfaceRisk(manifest.declaredSurface);
    if (surfaceRisk.requiresRiskAck && dto.acknowledgeRisk !== true) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `Pack "${manifest.slug}" declares high-risk capability surface (${manifest.declaredSurface.dangerousFlags.join(", ") || surfaceRisk.surfaceWarnings.join("; ")}). Pass acknowledgeRisk=true after review to proceed.`,
      });
    }

    const warnings: string[] = [...surfaceRisk.surfaceWarnings];
    const initialTargets = manifest.sopTemplates.map((tpl) =>
      buildTargetSopSlug(tpl.slug, slugPrefix),
    );

    // Pre-render and bound every SOP title against `sops.title` varchar(255)
    // BEFORE opening a transaction or issuing any INSERT (prevents PG 22001).
    for (const tpl of manifest.sopTemplates) {
      const renderedTitle = renderTemplateString(
        tpl.title,
        resolvedParams,
      ).rendered;
      if (renderedTitle.length > MAX_RENDERED_SOP_TITLE_LENGTH) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: `Rendered title for SOP "${tpl.slug}" exceeds maximum length of ${MAX_RENDERED_SOP_TITLE_LENGTH} characters (${renderedTitle.length}).`,
        });
      }
    }

    // Probe `sops` existence outside the write transaction so a missing `sops`
    // table (PG 42P01) never poisons an active PostgreSQL transaction block.
    let precheckedExistingSlugs: Set<string> | null = null;
    let sopTableMissing = false;
    if (this.sopRepo) {
      try {
        const existing = await this.sopRepo.find({
          where: { slug: In(initialTargets) },
          select: { slug: true },
        });
        precheckedExistingSlugs = new Set(existing.map((row) => row.slug));
      } catch (err) {
        if (getPgErrorCode(err) === "42P01") {
          sopTableMissing = true;
        } else {
          throw err;
        }
      }
    }

    if (
      !sopTableMissing &&
      precheckedExistingSlugs &&
      collisionStrategy === "fail"
    ) {
      const collisions = initialTargets.filter((s) =>
        precheckedExistingSlugs!.has(s),
      );
      if (collisions.length > 0) {
        throw new AppError("STATUS_CONFLICT", {
          detail: `SOP slug collision detected: ${collisions.join(", ")}. Specify slugPrefix or collisionStrategy="suffix"|"skip".`,
        });
      }
    }

    const roleSpecs: RunbookPackCreatedRoleResource[] = manifest.roleSpecs.map(
      (role) => ({
        roleKey: role.roleKey,
        title: role.title,
        status: "draft",
        approvalGateRequired: role.approvalGateRequired,
        defaultPermissionProfile: role.defaultPermissionProfile,
      }),
    );

    const triggerTemplates: RunbookPackCreatedTriggerResource[] =
      manifest.triggerTemplates.map((trigger) => ({
        key: trigger.key,
        name: trigger.name,
        kind: trigger.kind,
        enabled: false,
        status: "disabled",
      }));

    const executeInstallWrites = async (
      txInstallRepo: Repository<RunbookPackInstall>,
      txSopRepo: Repository<Sop> | null,
    ): Promise<{
      sopOutcome: {
        sopPersistenceMode: "persisted" | "plan_only";
        sops: RunbookPackCreatedSopResource[];
      };
      createdResources: RunbookPackCreatedResources;
      savedInstall: RunbookPackInstall;
      now: Date;
    }> => {
      const sopOutcome = await this.provisionDraftSops(
        manifest,
        resolvedParams,
        slugPrefix,
        collisionStrategy,
        userId,
        warnings,
        {
          sopRepo: txSopRepo,
          sopTableMissing,
          precheckedExistingSlugs,
        },
      );

      const createdResources: RunbookPackCreatedResources = {
        sopPersistenceMode: sopOutcome.sopPersistenceMode,
        allDraftOrDisabled: true,
        sops: sopOutcome.sops,
        roleSpecs,
        triggerTemplates,
        warnings,
      };

      const now = new Date();
      const installEntity = txInstallRepo.create({
        packSlug: manifest.slug,
        packVersion: manifest.version,
        projectId,
        manifestSha256: pack.manifestSha256,
        status: "installed",
        createdResources,
        installedBy: userId,
        installedAt: now,
      });

      const savedInstall = await txInstallRepo.save(installEntity);
      return { sopOutcome, createdResources, savedInstall, now };
    };

    const { sopOutcome, createdResources, savedInstall, now } =
      this.dataSource && typeof this.dataSource.transaction === "function"
        ? await this.dataSource.transaction(async (manager) => {
            const txInstallRepo = manager.getRepository(RunbookPackInstall);
            const txSopRepo =
              this.sopRepo && !sopTableMissing
                ? manager.getRepository(Sop)
                : null;
            return executeInstallWrites(txInstallRepo, txSopRepo);
          })
        : await executeInstallWrites(
            this.installRepo,
            sopTableMissing ? null : this.sopRepo,
          );

    const actor = resolveAuditActor(user);
    await this.writeAuditFailOpen({
      userId: actor.userId,
      username: actor.username,
      action: "runbook_pack.install",
      resource: "runbook_pack_install",
      resourceId: savedInstall.id,
      detail: {
        packSlug: manifest.slug,
        packVersion: manifest.version,
        projectId,
        manifestSha256: pack.manifestSha256,
        sopPersistenceMode: sopOutcome.sopPersistenceMode,
        createdSopCount: sopOutcome.sops.filter((s) => s.action === "created")
          .length,
        plannedSopCount: sopOutcome.sops.filter((s) => s.action === "planned")
          .length,
        skippedSopCount: sopOutcome.sops.filter((s) => s.action === "skipped")
          .length,
        roleSpecCount: roleSpecs.length,
        triggerTemplateCount: triggerTemplates.length,
        allDraftOrDisabled: true,
      },
      result: "success",
    });

    return {
      installId: savedInstall.id,
      packSlug: savedInstall.packSlug,
      packVersion: savedInstall.packVersion,
      projectId: savedInstall.projectId ?? null,
      manifestSha256: savedInstall.manifestSha256,
      status: "installed",
      allDraftOrDisabled: true,
      sopPersistenceMode: sopOutcome.sopPersistenceMode,
      createdResources,
      warnings,
      installedBy: savedInstall.installedBy ?? null,
      installedAt: toIsoOrNull(savedInstall.installedAt) ?? now.toISOString(),
    };
  }

  // ─── Internal Helpers ────────────────────────────────────────────────────

  private async provisionDraftSops(
    manifest: RunbookPackManifest,
    resolvedParams: Record<string, string | number | boolean>,
    slugPrefix: string | null,
    collisionStrategy: RunbookPackCollisionStrategy,
    userId: number,
    warnings: string[],
    opts: {
      sopRepo?: Repository<Sop> | null;
      sopTableMissing?: boolean;
      precheckedExistingSlugs?: Set<string> | null;
    } = {},
  ): Promise<{
    sopPersistenceMode: "persisted" | "plan_only";
    sops: RunbookPackCreatedSopResource[];
  }> {
    const activeSopRepo =
      opts.sopRepo !== undefined ? opts.sopRepo : this.sopRepo;
    const initialTargets = manifest.sopTemplates.map((tpl) =>
      buildTargetSopSlug(tpl.slug, slugPrefix),
    );

    const renderedSops = manifest.sopTemplates.map((tpl, idx) => {
      const renderedTitle = renderTemplateString(
        tpl.title,
        resolvedParams,
      ).rendered;
      if (renderedTitle.length > MAX_RENDERED_SOP_TITLE_LENGTH) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: `Rendered title for SOP "${tpl.slug}" exceeds maximum length of ${MAX_RENDERED_SOP_TITLE_LENGTH} characters (${renderedTitle.length}).`,
        });
      }
      const renderedBody = renderTemplateString(
        tpl.bodyMarkdown,
        resolvedParams,
      ).rendered;
      return {
        tpl,
        baseTarget: initialTargets[idx],
        renderedTitle,
        renderedBody,
      };
    });

    if (opts.sopTableMissing) {
      warnings.push(
        "sops table is not initialized; returning draft SOP plan manifest cleanly.",
      );
      return {
        sopPersistenceMode: "plan_only",
        sops: renderedSops.map(
          ({ baseTarget, renderedTitle }): RunbookPackCreatedSopResource => ({
            id: null,
            slug: baseTarget,
            title: renderedTitle,
            status: "draft",
            action: "planned",
          }),
        ),
      };
    }

    if (!activeSopRepo) {
      warnings.push(
        "SOP repository is unavailable; returning draft SOP plan manifest without inserting into sops.",
      );
      return {
        sopPersistenceMode: "plan_only",
        sops: renderedSops.map(
          ({ baseTarget, renderedTitle }): RunbookPackCreatedSopResource => ({
            id: null,
            slug: baseTarget,
            title: renderedTitle,
            status: "draft",
            action: "planned",
          }),
        ),
      };
    }

    let existingSlugSet: Set<string>;
    if (opts.precheckedExistingSlugs) {
      existingSlugSet = new Set(opts.precheckedExistingSlugs);
    } else {
      try {
        const existing = await activeSopRepo.find({
          where: { slug: In(initialTargets) },
          select: { slug: true },
        });
        existingSlugSet = new Set(existing.map((row) => row.slug));
      } catch (err) {
        if (getPgErrorCode(err) === "42P01") {
          warnings.push(
            "sops table is not initialized; returning draft SOP plan manifest cleanly.",
          );
          return {
            sopPersistenceMode: "plan_only",
            sops: renderedSops.map(
              ({
                baseTarget,
                renderedTitle,
              }): RunbookPackCreatedSopResource => ({
                id: null,
                slug: baseTarget,
                title: renderedTitle,
                status: "draft",
                action: "planned",
              }),
            ),
          };
        }
        throw err;
      }
    }

    // Pre-validate all collisions under "fail" strategy before writing any row.
    if (collisionStrategy === "fail") {
      const collisions = initialTargets.filter((s) => existingSlugSet.has(s));
      if (collisions.length > 0) {
        throw new AppError("STATUS_CONFLICT", {
          detail: `SOP slug collision detected: ${collisions.join(", ")}. Specify slugPrefix or collisionStrategy="suffix"|"skip".`,
        });
      }
    }

    const allocatedInBatch = new Set<string>();
    const results: RunbookPackCreatedSopResource[] = [];

    for (const {
      tpl,
      baseTarget,
      renderedTitle,
      renderedBody,
    } of renderedSops) {
      let chosenSlug = baseTarget;
      const collides =
        existingSlugSet.has(chosenSlug) || allocatedInBatch.has(chosenSlug);

      if (collides) {
        if (collisionStrategy === "skip") {
          warnings.push(
            `Skipped SOP "${chosenSlug}" because an SOP with that slug already exists.`,
          );
          results.push({
            id: null,
            slug: chosenSlug,
            title: renderedTitle,
            status: "draft",
            action: "skipped",
          });
          continue;
        }
        if (collisionStrategy === "suffix") {
          chosenSlug = await this.allocateUniqueSuffixedSlug(
            tpl.slug,
            slugPrefix,
            existingSlugSet,
            allocatedInBatch,
            activeSopRepo,
          );
        }
      }

      allocatedInBatch.add(chosenSlug);
      const sopEntity = activeSopRepo.create({
        slug: chosenSlug,
        title: renderedTitle,
        currentVersion: null,
        status: "draft",
        applicationId: null,
        frontMatterJson: {
          ...tpl.frontMatter,
          packOrigin: {
            packSlug: manifest.slug,
            packVersion: manifest.version,
            templateSlug: tpl.slug,
          },
        },
        bodyMarkdown: renderedBody,
        createdBy: `user:${userId}`,
        convertKey: null,
      });

      let savedSop: Sop;
      try {
        savedSop = await activeSopRepo.save(sopEntity);
      } catch (err) {
        if (getPgErrorCode(err) === "23505") {
          throw new AppError("STATUS_CONFLICT", {
            detail: `Concurrent SOP slug collision on "${chosenSlug}".`,
          });
        }
        throw err;
      }

      results.push({
        id: savedSop.id,
        slug: savedSop.slug,
        title: savedSop.title,
        status: "draft",
        action: "created",
      });
    }

    return {
      sopPersistenceMode: "persisted",
      sops: results,
    };
  }

  private async allocateUniqueSuffixedSlug(
    templateSlug: string,
    slugPrefix: string | null,
    knownExisting: Set<string>,
    allocatedInBatch: Set<string>,
    sopRepo: Repository<Sop> | null = this.sopRepo,
  ): Promise<string> {
    for (let n = 2; n < 2 + MAX_SUFFIX_ATTEMPTS; n += 1) {
      const candidate = buildTargetSopSlug(templateSlug, slugPrefix, String(n));
      if (knownExisting.has(candidate) || allocatedInBatch.has(candidate)) {
        continue;
      }
      if (sopRepo) {
        const hit = await sopRepo.findOne({
          where: { slug: candidate },
          select: { slug: true },
        });
        if (hit) {
          knownExisting.add(candidate);
          continue;
        }
      }
      return candidate;
    }
    throw new AppError("STATUS_CONFLICT", {
      detail: `Unable to allocate a unique suffixed slug for template "${templateSlug}" after ${MAX_SUFFIX_ATTEMPTS} attempts.`,
    });
  }

  private async loadUserProjectIds(userId: number): Promise<Set<string>> {
    if (!this.dataSource || typeof this.dataSource.query !== "function") {
      return new Set<string>();
    }
    try {
      const rows = await this.dataSource.query<
        Array<{ projectId?: unknown; role?: unknown }>
      >(
        `SELECT pm."projectId" AS "projectId", pm."role" AS "role"
         FROM "project_members" pm
         WHERE pm."userId" = $1`,
        [userId],
      );
      const ids = new Set<string>();
      for (const row of rows) {
        if (
          typeof row.projectId === "string" &&
          isUuidShape(row.projectId) &&
          (row.role === undefined || isProjectRole(row.role))
        ) {
          ids.add(row.projectId);
        }
      }
      return ids;
    } catch (err) {
      this.logger.warn(
        `Project membership lookup failed (fail-closed) for user ${userId}: ${err instanceof Error ? err.message : String(err)}`,
      );
      return new Set<string>();
    }
  }

  private async resolvePackBySlug(rawSlug: string): Promise<ResolvedPack> {
    const slug = rawSlug?.trim().toLowerCase() ?? "";
    if (!slug) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "Pack slug is required.",
      });
    }

    const builtIn = BUNDLED_RUNBOOK_PACK_MAP.get(slug);
    if (builtIn) {
      return {
        source: "builtin",
        manifest: builtIn.manifest,
        manifestSha256: builtIn.manifestSha256,
        verified: verifyPackManifestDigest(
          builtIn.manifest,
          builtIn.manifestSha256,
        ),
        createdBy: null,
        createdAt: null,
        updatedAt: null,
      };
    }

    const custom = await this.customPackRepo.findOne({ where: { slug } });
    if (!custom) {
      throw new AppError("STATUS_NOT_FOUND", {
        detail: `Runbook pack "${slug}" not found.`,
      });
    }

    return {
      source: "custom",
      manifest: custom.manifestJson,
      manifestSha256: custom.manifestSha256,
      verified: verifyPackManifestDigest(
        custom.manifestJson,
        custom.manifestSha256,
      ),
      createdBy: custom.createdBy ?? null,
      createdAt: custom.createdAt ?? null,
      updatedAt: custom.updatedAt ?? null,
    };
  }

  private async resolveAvailableCapabilities(
    requiredCapabilities: string[],
    callerCapabilities?: string[],
  ): Promise<Set<string>> {
    const available = new Set<string>(
      (callerCapabilities ?? [])
        .map((c) => c.trim())
        .filter((c) => c.length > 0),
    );

    if (!this.capabilityRepo) {
      for (const cap of SOP_CAPABILITIES) {
        available.add(cap);
      }
      return available;
    }

    if (requiredCapabilities.length === 0) {
      return available;
    }

    try {
      const rows = await this.capabilityRepo.find({
        where: {
          key: In(requiredCapabilities),
          enabled: true,
        },
        select: { key: true },
      });
      for (const row of rows) {
        available.add(row.key);
      }
    } catch (err) {
      if (getPgErrorCode(err) === "42P01") {
        for (const cap of SOP_CAPABILITIES) {
          available.add(cap);
        }
        return available;
      }
      throw err;
    }

    return available;
  }

  private async findExistingSopSlugs(
    targetSlugs: string[],
  ): Promise<Set<string>> {
    if (!this.sopRepo || targetSlugs.length === 0) {
      return new Set<string>();
    }
    try {
      const rows = await this.sopRepo.find({
        where: { slug: In(targetSlugs) },
        select: { slug: true },
      });
      return new Set(rows.map((r) => r.slug));
    } catch (err) {
      if (getPgErrorCode(err) === "42P01") {
        return new Set<string>();
      }
      throw err;
    }
  }

  private async loadInstallStatsMap(): Promise<Map<string, PackInstallStats>> {
    const recentSince = new Date(Date.now() - RECENT_INSTALL_WINDOW_MS);
    const map = new Map<string, PackInstallStats>();

    if (typeof this.installRepo.createQueryBuilder === "function") {
      const rows = await this.installRepo
        .createQueryBuilder("inst")
        .select("inst.packSlug", "packSlug")
        .addSelect("COUNT(*)", "installCount")
        .addSelect(
          "COUNT(*) FILTER (WHERE inst.installed_at >= :recentSince)",
          "recentInstallCount",
        )
        .addSelect("MAX(inst.installed_at)", "lastInstalledAt")
        .where("inst.status = :status", {
          status: "installed",
          recentSince,
        })
        .groupBy("inst.packSlug")
        .getRawMany<{
          packSlug: string;
          installCount: string | number;
          recentInstallCount: string | number;
          lastInstalledAt: Date | string | null;
        }>();

      for (const r of rows) {
        map.set(r.packSlug, {
          installCount: Number(r.installCount) || 0,
          recentInstallCount: Number(r.recentInstallCount) || 0,
          lastInstalledAt: toIsoOrNull(r.lastInstalledAt),
        });
      }
      return map;
    }

    const installs = await this.installRepo.find({
      where: { status: "installed" },
    });
    for (const row of installs) {
      const prev = map.get(row.packSlug) ?? {
        installCount: 0,
        recentInstallCount: 0,
        lastInstalledAt: null,
      };
      prev.installCount += 1;
      const installedMs = row.installedAt
        ? new Date(row.installedAt).getTime()
        : 0;
      if (installedMs >= recentSince.getTime()) {
        prev.recentInstallCount += 1;
      }
      const iso = toIsoOrNull(row.installedAt);
      if (iso && (!prev.lastInstalledAt || iso > prev.lastInstalledAt)) {
        prev.lastInstalledAt = iso;
      }
      map.set(row.packSlug, prev);
    }
    return map;
  }

  private toPackView(
    pack: ResolvedPack,
    stats?: PackInstallStats,
  ): RunbookPackViewDto {
    const m = pack.manifest;
    return {
      slug: m.slug,
      name: m.name,
      category: m.category,
      version: m.version,
      description: m.description,
      source: pack.source,
      isCustom: pack.source === "custom",
      schema: m.schema,
      manifestSha256: pack.manifestSha256,
      verified: pack.verified,
      tags: [...m.tags],
      requiredCapabilities: [...m.requiredCapabilities],
      declaredSurface: {
        tools: [...m.declaredSurface.tools],
        egressHosts: [...m.declaredSurface.egressHosts],
        envKeys: [...m.declaredSurface.envKeys],
        dangerousFlags: [...m.declaredSurface.dangerousFlags],
      },
      parameters: m.parameters,
      roleSpecs: m.roleSpecs,
      triggerTemplates: m.triggerTemplates,
      sopTemplates: m.sopTemplates,
      sopCount: m.sopTemplates.length,
      roleSpecCount: m.roleSpecs.length,
      triggerTemplateCount: m.triggerTemplates.length,
      installCount: stats?.installCount ?? 0,
      recentInstallCount: stats?.recentInstallCount ?? 0,
      lastInstalledAt: stats?.lastInstalledAt ?? null,
      createdBy: pack.createdBy,
      createdAt: toIsoOrNull(pack.createdAt),
      updatedAt: toIsoOrNull(pack.updatedAt),
    };
  }

  private toInstallView(row: RunbookPackInstall): RunbookPackInstallViewDto {
    return {
      id: row.id,
      packSlug: row.packSlug,
      packVersion: row.packVersion,
      projectId: row.projectId ?? null,
      manifestSha256: row.manifestSha256,
      status: row.status,
      createdResources: row.createdResources,
      installedBy: row.installedBy ?? null,
      installedAt: toIsoOrNull(row.installedAt) ?? new Date(0).toISOString(),
      createdAt: toIsoOrNull(row.createdAt) ?? new Date(0).toISOString(),
    };
  }

  private requireUuid(raw: string, fieldName: string): string {
    if (typeof raw !== "string") {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `${fieldName} must be a valid UUID.`,
      });
    }
    const trimmed = raw.trim();
    if (!isUuidShape(trimmed)) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `${fieldName} must be a valid UUID.`,
      });
    }
    return trimmed;
  }

  private async writeAuditFailOpen(payload: AuditLogPayload): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log(payload);
    } catch (err) {
      this.logger.warn(
        `audit ${payload.action} failed (fail-open): ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
}
