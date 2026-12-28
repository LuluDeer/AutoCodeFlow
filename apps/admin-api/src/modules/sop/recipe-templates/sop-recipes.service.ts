import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository } from "typeorm";

import { isUuidShape } from "../../../common/decorators/is-uuid-shape.decorator";
import { AppError } from "../../../common/errors/app-error";
import {
  isApiKeyUser,
  type RequestUser,
} from "../../../common/interfaces/auth-user.interface";
import { sanitizeSecrets } from "../../../common/utils/sanitize-secrets.util";
import { AuditService, type AuditLogPayload } from "../../audit/audit.service";
import {
  isProjectRole,
  ProjectMember,
} from "../../project/entities/project-member.entity";
import { UserRole } from "../../users/entities/user.entity";
import {
  type CreateSopRecipeDto,
  type DeleteSopRecipeResponseDto,
  type DryRunSopRecipeDto,
  type InstantiateSopRecipeDraftDto,
  type ListSopRecipesQueryDto,
  type SopRecipeDryRunResponseDto,
  type SopRecipeInstantiateDraftResponseDto,
  type SopRecipeListResponseDto,
  type SopRecipeViewDto,
  type UpdateSopRecipeDto,
} from "./dto/sop-recipes.dto";
import { SopRecipeTemplate } from "./entities/sop-recipe-template.entity";
import {
  BUILTIN_SOP_RECIPES,
  BUILTIN_SOP_RECIPE_BY_ID,
  BUILTIN_SOP_RECIPE_BY_SLUG,
  MAX_RECIPE_DESCRIPTION_LENGTH,
  MAX_RECIPE_NAME_LENGTH,
  RecipeValidationError,
  SOP_RECIPE_CATEGORIES,
  SOP_RECIPE_RISK_LEVELS,
  SOP_SLUG_RE,
  isRecipeCategory,
  isRiskLevel,
  normalizeParamsSchema,
  normalizeRecipeSlug,
  normalizeRecipeSteps,
  renderAndValidateRecipe,
  scrubMultiLine,
  scrubSingleLine,
  type SopRecipeDefinition,
} from "./sop-recipes.util";

export const SOP_RECIPE_AUDIT_RESOURCE = "sop_recipe_template" as const;

interface ResolvedActor {
  userId: number;
  username: string;
  isAdmin: boolean;
}

interface ResolvedRecipeTarget {
  definition: SopRecipeDefinition;
  dbRow: SopRecipeTemplate | null;
}

function toIsoOrNull(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString();
  }
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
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

function entityToDefinition(row: SopRecipeTemplate): SopRecipeDefinition {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    category: row.category,
    description: row.description ?? "",
    version: row.version ?? 1,
    projectId: row.projectId ?? null,
    paramsSchema: Array.isArray(row.paramsSchemaJson)
      ? row.paramsSchemaJson
      : [],
    steps: Array.isArray(row.stepsJson) ? row.stepsJson : [],
    defaultRiskLevel: isRiskLevel(row.defaultRiskLevel)
      ? row.defaultRiskLevel
      : "low",
    isBuiltin: Boolean(row.isBuiltin),
    usageCount: Number.isFinite(row.usageCount) ? row.usageCount : 0,
    createdBy: row.createdBy ?? null,
    createdAt: row.createdAt ?? null,
    updatedAt: row.updatedAt ?? null,
  };
}

@Injectable()
export class SopRecipesService {
  private readonly logger = new Logger(SopRecipesService.name);

  constructor(
    @InjectRepository(SopRecipeTemplate)
    private readonly recipeRepo: Repository<SopRecipeTemplate>,
    @InjectRepository(ProjectMember)
    private readonly projectMemberRepo: Repository<ProjectMember>,
    @Optional()
    private readonly audit: AuditService | null = null,
  ) {}

  // ── List & Detail ─────────────────────────────────────────────────────────

  async listRecipes(
    query: ListSopRecipesQueryDto = {},
    user?: RequestUser | null,
  ): Promise<SopRecipeListResponseDto> {
    const actor = this.resolveActor(user);

    const projectIdFilter = query.projectId?.trim() || null;
    if (projectIdFilter) {
      if (!isUuidShape(projectIdFilter)) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: "projectId must be a valid UUID.",
        });
      }
      if (!actor.isAdmin) {
        const isMember = await this.isProjectMember(
          actor.userId,
          projectIdFilter,
        );
        if (!isMember) {
          throw new AppError("STATUS_FORBIDDEN", {
            detail: "You do not have access to recipes in this project.",
          });
        }
      }
    }

    const categoryFilter = query.category?.trim() || null;
    if (categoryFilter && !isRecipeCategory(categoryFilter)) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `category must be one of: ${SOP_RECIPE_CATEGORIES.join(", ")}.`,
      });
    }

    const sourceFilter = query.source?.trim() || null;
    if (
      sourceFilter &&
      sourceFilter !== "builtin" &&
      sourceFilter !== "custom"
    ) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: 'source must be "builtin" or "custom".',
      });
    }

    const searchNeedle = query.q?.trim().toLowerCase() || null;

    const dbRows = await this.recipeRepo.find({
      order: { updatedAt: "DESC" },
    });

    const memberProjectIds = actor.isAdmin
      ? null
      : await this.listUserProjectIds(actor.userId);

    const visibleDbDefs: SopRecipeDefinition[] = [];
    for (const row of dbRows) {
      if (BUILTIN_SOP_RECIPE_BY_SLUG.has(row.slug)) {
        continue;
      }
      if (!actor.isAdmin) {
        const visible =
          row.isBuiltin ||
          row.projectId === null ||
          row.createdBy === actor.userId ||
          (memberProjectIds !== null && memberProjectIds.has(row.projectId));
        if (!visible) continue;
      }
      visibleDbDefs.push(entityToDefinition(row));
    }

    const merged: SopRecipeDefinition[] = [
      ...BUILTIN_SOP_RECIPES,
      ...visibleDbDefs,
    ];

    const filtered = merged.filter((recipe) => {
      if (categoryFilter && recipe.category !== categoryFilter) {
        return false;
      }
      if (sourceFilter === "builtin" && !recipe.isBuiltin) {
        return false;
      }
      if (sourceFilter === "custom" && recipe.isBuiltin) {
        return false;
      }
      if (projectIdFilter) {
        // Built-ins stay available across projects unless caller narrows with source=custom.
        if (!recipe.isBuiltin && recipe.projectId !== projectIdFilter) {
          return false;
        }
      }
      if (searchNeedle) {
        const haystack = [
          recipe.slug,
          recipe.name,
          recipe.description,
          recipe.category,
          ...recipe.steps.map((s) => `${s.stepKey} ${s.title}`),
        ]
          .join(" ")
          .toLowerCase();
        if (!haystack.includes(searchNeedle)) {
          return false;
        }
      }
      return true;
    });

    const items = filtered.map((def) => this.toRecipeView(def));
    const builtinCount = items.filter((item) => item.isBuiltin).length;
    const customCount = items.length - builtinCount;

    return {
      items,
      total: items.length,
      categories: [...SOP_RECIPE_CATEGORIES],
      builtinCount,
      customCount,
    };
  }

  async getRecipe(
    idOrSlug: string,
    user?: RequestUser | null,
  ): Promise<SopRecipeViewDto> {
    const actor = this.resolveActor(user);
    const { definition } = await this.resolveVisibleRecipeOrThrow(
      idOrSlug,
      actor,
    );
    return this.toRecipeView(definition);
  }

  // ── Create / Update / Delete ──────────────────────────────────────────────

  async createRecipe(
    dto: CreateSopRecipeDto,
    user?: RequestUser | null,
  ): Promise<SopRecipeViewDto> {
    const actor = this.resolveActor(user);

    const slug = this.wrapValidation(() => normalizeRecipeSlug(dto.slug));
    if (BUILTIN_SOP_RECIPE_BY_SLUG.has(slug)) {
      throw new AppError("STATUS_CONFLICT", {
        detail: `Slug "${slug}" is reserved by a built-in recipe template.`,
      });
    }

    const name = this.requireName(dto.name);
    if (!isRecipeCategory(dto.category)) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `category must be one of: ${SOP_RECIPE_CATEGORIES.join(", ")}.`,
      });
    }

    const defaultRiskLevel = dto.defaultRiskLevel ?? "low";
    if (!isRiskLevel(defaultRiskLevel)) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `defaultRiskLevel must be one of: ${SOP_RECIPE_RISK_LEVELS.join(", ")}.`,
      });
    }

    const projectId = this.normalizeOptionalProjectId(dto.projectId);
    if (!actor.isAdmin && projectId !== null) {
      const canWrite = await this.hasProjectWriteRole(actor.userId, projectId);
      if (!canWrite) {
        throw new AppError("STATUS_FORBIDDEN", {
          detail:
            "Project editor or admin membership is required to create recipes in this project.",
        });
      }
    }

    const paramsSchema = this.wrapValidation(() =>
      normalizeParamsSchema(dto.paramsSchema ?? []),
    );
    const steps = this.wrapValidation(() => normalizeRecipeSteps(dto.steps));
    const description = scrubMultiLine(
      dto.description ?? "",
      MAX_RECIPE_DESCRIPTION_LENGTH,
    );

    const duplicate = await this.recipeRepo.findOne({ where: { slug } });
    if (duplicate) {
      throw new AppError("STATUS_CONFLICT", {
        detail: `A recipe template with slug "${slug}" already exists.`,
      });
    }

    const entity = this.recipeRepo.create({
      slug,
      name,
      category: dto.category,
      description,
      version: 1,
      projectId,
      paramsSchemaJson: paramsSchema,
      stepsJson: steps,
      defaultRiskLevel,
      isBuiltin: false,
      usageCount: 0,
      createdBy: actor.userId,
    });

    let saved: SopRecipeTemplate;
    try {
      saved = await this.recipeRepo.save(entity);
    } catch (err: unknown) {
      if (getPgErrorCode(err) === "23505") {
        throw new AppError("STATUS_CONFLICT", {
          detail: `A recipe template with slug "${slug}" already exists.`,
        });
      }
      throw err;
    }

    await this.writeAuditFailOpen({
      userId: actor.userId,
      username: actor.username,
      action: "sop_recipe.create",
      resource: SOP_RECIPE_AUDIT_RESOURCE,
      resourceId: saved.id,
      result: "success",
      detail: {
        slug: saved.slug,
        name: saved.name,
        category: saved.category,
        projectId: saved.projectId,
        version: saved.version,
        defaultRiskLevel: saved.defaultRiskLevel,
        stepCount: steps.length,
        paramCount: paramsSchema.length,
      },
    });

    return this.toRecipeView(entityToDefinition(saved));
  }

  async updateRecipe(
    id: string,
    dto: UpdateSopRecipeDto,
    user?: RequestUser | null,
  ): Promise<SopRecipeViewDto> {
    const actor = this.resolveActor(user);
    const trimmedId = typeof id === "string" ? id.trim() : "";

    if (
      BUILTIN_SOP_RECIPE_BY_ID.has(trimmedId) ||
      BUILTIN_SOP_RECIPE_BY_SLUG.has(trimmedId.toLowerCase())
    ) {
      throw new AppError("STATUS_FORBIDDEN", {
        detail:
          "Built-in recipe templates are read-only and cannot be modified.",
      });
    }

    if (!isUuidShape(trimmedId)) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "Recipe id must be a valid UUID.",
      });
    }

    const existing = await this.recipeRepo.findOne({
      where: { id: trimmedId },
    });
    if (!existing) {
      throw new AppError("STATUS_NOT_FOUND", {
        detail: "SOP recipe template not found.",
      });
    }
    if (existing.isBuiltin) {
      throw new AppError("STATUS_FORBIDDEN", {
        detail:
          "Built-in recipe templates are read-only and cannot be modified.",
      });
    }

    if (!actor.isAdmin) {
      const isOwner =
        existing.createdBy !== null && existing.createdBy === actor.userId;
      const isProjectEditor =
        existing.projectId !== null
          ? await this.hasProjectWriteRole(actor.userId, existing.projectId)
          : false;
      if (!isOwner && !isProjectEditor) {
        throw new AppError("STATUS_FORBIDDEN", {
          detail:
            "Only the recipe owner, a project editor/admin, or a global admin can update this recipe.",
        });
      }
    }

    const changedFields: string[] = [];

    if (dto.name !== undefined) {
      existing.name = this.requireName(dto.name);
      changedFields.push("name");
    }

    if (dto.category !== undefined) {
      if (!isRecipeCategory(dto.category)) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: `category must be one of: ${SOP_RECIPE_CATEGORIES.join(", ")}.`,
        });
      }
      existing.category = dto.category;
      changedFields.push("category");
    }

    if (dto.description !== undefined) {
      existing.description = scrubMultiLine(
        dto.description,
        MAX_RECIPE_DESCRIPTION_LENGTH,
      );
      changedFields.push("description");
    }

    if (dto.defaultRiskLevel !== undefined) {
      if (!isRiskLevel(dto.defaultRiskLevel)) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: `defaultRiskLevel must be one of: ${SOP_RECIPE_RISK_LEVELS.join(", ")}.`,
        });
      }
      existing.defaultRiskLevel = dto.defaultRiskLevel;
      changedFields.push("defaultRiskLevel");
    }

    if (dto.projectId !== undefined) {
      const nextProjectId = this.normalizeOptionalProjectId(dto.projectId);
      if (
        !actor.isAdmin &&
        nextProjectId !== null &&
        nextProjectId !== existing.projectId
      ) {
        const canWriteTarget = await this.hasProjectWriteRole(
          actor.userId,
          nextProjectId,
        );
        if (!canWriteTarget) {
          throw new AppError("STATUS_FORBIDDEN", {
            detail:
              "Project editor or admin membership is required to move a recipe into the target project.",
          });
        }
      }
      existing.projectId = nextProjectId;
      changedFields.push("projectId");
    }

    if (dto.paramsSchema !== undefined) {
      existing.paramsSchemaJson = this.wrapValidation(() =>
        normalizeParamsSchema(dto.paramsSchema),
      );
      changedFields.push("paramsSchema");
    }

    if (dto.steps !== undefined) {
      existing.stepsJson = this.wrapValidation(() =>
        normalizeRecipeSteps(dto.steps),
      );
      changedFields.push("steps");
    }

    existing.version = (existing.version || 1) + 1;
    const saved = await this.recipeRepo.save(existing);

    await this.writeAuditFailOpen({
      userId: actor.userId,
      username: actor.username,
      action: "sop_recipe.update",
      resource: SOP_RECIPE_AUDIT_RESOURCE,
      resourceId: saved.id,
      result: "success",
      detail: {
        slug: saved.slug,
        version: saved.version,
        projectId: saved.projectId,
        changedFields,
      },
    });

    return this.toRecipeView(entityToDefinition(saved));
  }

  async deleteRecipe(
    id: string,
    user?: RequestUser | null,
  ): Promise<DeleteSopRecipeResponseDto> {
    const actor = this.resolveActor(user);
    const trimmedId = typeof id === "string" ? id.trim() : "";

    if (
      BUILTIN_SOP_RECIPE_BY_ID.has(trimmedId) ||
      BUILTIN_SOP_RECIPE_BY_SLUG.has(trimmedId.toLowerCase())
    ) {
      throw new AppError("STATUS_FORBIDDEN", {
        detail: "Built-in recipe templates cannot be deleted.",
      });
    }

    if (!isUuidShape(trimmedId)) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "Recipe id must be a valid UUID.",
      });
    }

    const existing = await this.recipeRepo.findOne({
      where: { id: trimmedId },
    });
    if (!existing) {
      throw new AppError("STATUS_NOT_FOUND", {
        detail: "SOP recipe template not found.",
      });
    }
    if (existing.isBuiltin) {
      throw new AppError("STATUS_FORBIDDEN", {
        detail: "Built-in recipe templates cannot be deleted.",
      });
    }

    if (!actor.isAdmin && existing.createdBy !== actor.userId) {
      throw new AppError("STATUS_FORBIDDEN", {
        detail:
          "Only the recipe owner or a global admin can delete this recipe.",
      });
    }

    await this.recipeRepo.remove(existing);

    await this.writeAuditFailOpen({
      userId: actor.userId,
      username: actor.username,
      action: "sop_recipe.delete",
      resource: SOP_RECIPE_AUDIT_RESOURCE,
      resourceId: existing.id,
      result: "success",
      detail: {
        slug: existing.slug,
        projectId: existing.projectId,
        version: existing.version,
      },
    });

    return {
      deleted: true,
      id: existing.id,
      slug: existing.slug,
    };
  }

  // ── Dry-Run & Instantiate Draft ───────────────────────────────────────────

  async dryRunRecipe(
    idOrSlug: string,
    dto: DryRunSopRecipeDto = {},
    user?: RequestUser | null,
  ): Promise<SopRecipeDryRunResponseDto> {
    const actor = this.resolveActor(user);
    const { definition } = await this.resolveVisibleRecipeOrThrow(
      idOrSlug,
      actor,
    );

    const rendered = renderAndValidateRecipe(definition, dto.params ?? {}, {
      titleOverride: dto.titleOverride,
      slugPrefix: dto.slugPrefix,
    });

    return {
      valid: rendered.valid,
      recipeId: definition.id,
      recipeSlug: definition.slug,
      recipeName: definition.name,
      recipeVersion: definition.version,
      isBuiltin: definition.isBuiltin,
      effectiveRiskLevel: rendered.effectiveRiskLevel,
      requiresApprovalGate: rendered.requiresApprovalGate,
      hasExplicitApprovalGate: rendered.hasExplicitApprovalGate,
      approvalGateMissing: rendered.approvalGateMissing,
      highRiskStepKeys: rendered.highRiskStepKeys,
      resolvedParams: rendered.resolvedParams,
      errors: rendered.errors,
      warnings: rendered.warnings,
      renderedTitle: rendered.renderedTitle,
      suggestedSlug: rendered.suggestedSlug,
      renderedSteps: rendered.renderedSteps,
      stepGraph: rendered.stepGraph,
      estimatedDurationSec: rendered.estimatedDurationSec,
      payloadSha256: rendered.payloadSha256,
      draftPreview: rendered.draftPayload,
    };
  }

  async instantiateDraft(
    idOrSlug: string,
    dto: InstantiateSopRecipeDraftDto = {},
    user?: RequestUser | null,
  ): Promise<SopRecipeInstantiateDraftResponseDto> {
    const actor = this.resolveActor(user);
    const { definition, dbRow } = await this.resolveVisibleRecipeOrThrow(
      idOrSlug,
      actor,
    );

    if (dto.slugOverride !== undefined && dto.slugOverride !== null) {
      const normalizedSlug = dto.slugOverride.trim().toLowerCase();
      if (!SOP_SLUG_RE.test(normalizedSlug)) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: "slugOverride must match /^[a-z0-9][a-z0-9-]{0,127}$/.",
        });
      }
    }

    const applicationId = this.normalizeOptionalProjectId(
      dto.applicationId,
      "applicationId",
    );

    const rendered = renderAndValidateRecipe(definition, dto.params ?? {}, {
      titleOverride: dto.titleOverride,
      slugOverride: dto.slugOverride,
    });

    if (!rendered.valid) {
      const summary = rendered.errors
        .map((e) => e.message)
        .slice(0, 5)
        .join("; ");
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `Recipe parameter validation failed: ${summary}`,
      });
    }

    let usageCount = definition.usageCount;
    let usageCountIncremented = false;
    if (dbRow !== null && !dbRow.isBuiltin && dto.trackUsage !== false) {
      if (typeof this.recipeRepo.increment === "function") {
        await this.recipeRepo.increment({ id: dbRow.id }, "usageCount", 1);
      } else {
        dbRow.usageCount = (dbRow.usageCount || 0) + 1;
        await this.recipeRepo.save(dbRow);
      }
      usageCount = (dbRow.usageCount || 0) + 1;
      usageCountIncremented = true;
    }

    await this.writeAuditFailOpen({
      userId: actor.userId,
      username: actor.username,
      action: "sop_recipe.instantiate",
      resource: SOP_RECIPE_AUDIT_RESOURCE,
      resourceId: definition.id,
      result: "success",
      detail: {
        recipeSlug: definition.slug,
        recipeVersion: definition.version,
        isBuiltin: definition.isBuiltin,
        effectiveRiskLevel: rendered.effectiveRiskLevel,
        requiresApprovalGate: rendered.requiresApprovalGate,
        approvalGateMissing: rendered.approvalGateMissing,
        payloadSha256: rendered.payloadSha256,
        suggestedSlug: rendered.suggestedSlug,
        usageCountIncremented,
      },
    });

    return {
      recipeId: definition.id,
      recipeSlug: definition.slug,
      recipeName: definition.name,
      recipeVersion: definition.version,
      isBuiltin: definition.isBuiltin,
      usageCount,
      usageCountIncremented,
      effectiveRiskLevel: rendered.effectiveRiskLevel,
      requiresApprovalGate: rendered.requiresApprovalGate,
      hasExplicitApprovalGate: rendered.hasExplicitApprovalGate,
      approvalGateMissing: rendered.approvalGateMissing,
      highRiskStepKeys: rendered.highRiskStepKeys,
      resolvedParams: rendered.resolvedParams,
      warnings: rendered.warnings,
      renderedTitle: rendered.renderedTitle,
      renderedSteps: rendered.renderedSteps,
      estimatedDurationSec: rendered.estimatedDurationSec,
      payloadSha256: rendered.payloadSha256,
      sopDraft: {
        ...rendered.draftPayload,
        applicationId,
      },
    };
  }

  // ── Internal Helpers ──────────────────────────────────────────────────────

  private resolveActor(user?: RequestUser | null): ResolvedActor {
    if (!user) {
      throw new AppError("STATUS_UNAUTHORIZED", {
        detail: "Authenticated user is required.",
      });
    }
    if (isApiKeyUser(user)) {
      if (!Number.isInteger(user.userId) || user.userId <= 0) {
        throw new AppError("STATUS_UNAUTHORIZED", {
          detail: "Authenticated API key user is invalid.",
        });
      }
      return {
        userId: user.userId,
        username: `apiKey:${user.keyPrefix}`,
        isAdmin: false,
      };
    }
    if (!Number.isInteger(user.id) || user.id <= 0) {
      throw new AppError("STATUS_UNAUTHORIZED", {
        detail: "Authenticated user ID is invalid.",
      });
    }
    return {
      userId: user.id,
      username: user.username || `user:${user.id}`,
      isAdmin: user.role === UserRole.ADMIN,
    };
  }

  private async resolveVisibleRecipeOrThrow(
    idOrSlug: string,
    actor: ResolvedActor,
  ): Promise<ResolvedRecipeTarget> {
    const trimmed = typeof idOrSlug === "string" ? idOrSlug.trim() : "";
    if (!trimmed) {
      throw new AppError("STATUS_NOT_FOUND", {
        detail: "SOP recipe template not found.",
      });
    }

    const builtinBySlug = BUILTIN_SOP_RECIPE_BY_SLUG.get(trimmed.toLowerCase());
    if (builtinBySlug) {
      return { definition: builtinBySlug, dbRow: null };
    }
    const builtinById = BUILTIN_SOP_RECIPE_BY_ID.get(trimmed);
    if (builtinById) {
      return { definition: builtinById, dbRow: null };
    }

    const dbRow = isUuidShape(trimmed)
      ? await this.recipeRepo.findOne({ where: { id: trimmed } })
      : await this.recipeRepo.findOne({
          where: { slug: trimmed.toLowerCase() },
        });

    if (!dbRow) {
      throw new AppError("STATUS_NOT_FOUND", {
        detail: "SOP recipe template not found.",
      });
    }

    if (!actor.isAdmin && !dbRow.isBuiltin) {
      const visible =
        dbRow.projectId === null ||
        dbRow.createdBy === actor.userId ||
        (await this.isProjectMember(actor.userId, dbRow.projectId));
      if (!visible) {
        throw new AppError("STATUS_NOT_FOUND", {
          detail: "SOP recipe template not found.",
        });
      }
    }

    return { definition: entityToDefinition(dbRow), dbRow };
  }

  private async isProjectMember(
    userId: number,
    projectId: string,
  ): Promise<boolean> {
    try {
      const row = await this.projectMemberRepo.findOne({
        where: { projectId, userId },
      });
      return !!row && isProjectRole(row.role);
    } catch (err: unknown) {
      const safeErr = sanitizeSecrets(
        err instanceof Error ? err.message : String(err),
        { maxLength: 200 },
      );
      this.logger.warn(
        `Project membership check failed (fail-closed) for user ${userId}: ${safeErr}`,
      );
      return false;
    }
  }

  private async hasProjectWriteRole(
    userId: number,
    projectId: string,
  ): Promise<boolean> {
    try {
      const row = await this.projectMemberRepo.findOne({
        where: { projectId, userId },
      });
      return !!row && (row.role === "editor" || row.role === "admin");
    } catch (err: unknown) {
      const safeErr = sanitizeSecrets(
        err instanceof Error ? err.message : String(err),
        { maxLength: 200 },
      );
      this.logger.warn(
        `Project write-role check failed (fail-closed) for user ${userId}: ${safeErr}`,
      );
      return false;
    }
  }

  private async listUserProjectIds(userId: number): Promise<Set<string>> {
    try {
      const rows = await this.projectMemberRepo.find({ where: { userId } });
      return new Set(
        rows
          .filter((row) => isProjectRole(row.role))
          .map((row) => row.projectId),
      );
    } catch (err: unknown) {
      const safeErr = sanitizeSecrets(
        err instanceof Error ? err.message : String(err),
        { maxLength: 200 },
      );
      this.logger.warn(
        `Project membership listing failed (fail-closed) for user ${userId}: ${safeErr}`,
      );
      return new Set();
    }
  }

  private requireName(raw: unknown): string {
    if (typeof raw !== "string" || raw.trim().length === 0) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "name must be a non-empty string.",
      });
    }
    const cleaned = scrubSingleLine(raw, MAX_RECIPE_NAME_LENGTH);
    if (!cleaned) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "name must be a non-empty string.",
      });
    }
    return cleaned;
  }

  private normalizeOptionalProjectId(
    raw: unknown,
    fieldName = "projectId",
  ): string | null {
    if (raw === undefined || raw === null || raw === "") {
      return null;
    }
    if (typeof raw !== "string" || !isUuidShape(raw.trim())) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `${fieldName} must be a valid UUID.`,
      });
    }
    return raw.trim();
  }

  private wrapValidation<T>(fn: () => T): T {
    try {
      return fn();
    } catch (err: unknown) {
      if (err instanceof RecipeValidationError) {
        throw new AppError("STATUS_BAD_REQUEST", { detail: err.message });
      }
      throw err;
    }
  }

  private toRecipeView(def: SopRecipeDefinition): SopRecipeViewDto {
    const orderedSteps = [...def.steps].sort((a, b) => a.order - b.order);
    const estimatedDurationSec = orderedSteps.reduce(
      (sum, step) => sum + (step.estimatedDurationSec || 60),
      0,
    );
    const hasApprovalGate = orderedSteps.some(
      (step) => step.kind === "approval_gate" || step.requiresApproval,
    );

    return {
      id: def.id,
      slug: def.slug,
      name: def.name,
      category: def.category,
      description: def.description,
      version: def.version,
      projectId: def.projectId,
      paramsSchema: def.paramsSchema,
      steps: orderedSteps,
      defaultRiskLevel: def.defaultRiskLevel,
      isBuiltin: def.isBuiltin,
      source: def.isBuiltin ? "builtin" : "custom",
      usageCount: def.usageCount,
      stepCount: orderedSteps.length,
      paramCount: def.paramsSchema.length,
      hasApprovalGate,
      estimatedDurationSec,
      createdBy: def.createdBy,
      createdAt: toIsoOrNull(def.createdAt),
      updatedAt: toIsoOrNull(def.updatedAt),
    };
  }

  private async writeAuditFailOpen(payload: AuditLogPayload): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log(payload);
    } catch (err: unknown) {
      const safeErr = sanitizeSecrets(
        err instanceof Error ? err.message : String(err),
        { maxLength: 200 },
      );
      this.logger.warn(
        `audit ${payload.action} failed (fail-open): ${safeErr}`,
      );
    }
  }
}
