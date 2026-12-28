import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import type { Repository } from "typeorm";

import { isUuidShape } from "../../common/decorators/is-uuid-shape.decorator";
import { AppError } from "../../common/errors/app-error";
import {
  isApiKeyUser,
  type RequestUser,
} from "../../common/interfaces/auth-user.interface";
import { sanitizeSecrets } from "../../common/utils/sanitize-secrets.util";
import { AgentSessionFolder } from "../agent/session-folders/entities/agent-session-folder.entity";
import { AuditService, type AuditLogPayload } from "../audit/audit.service";
import {
  isProjectRole,
  ProjectMember,
} from "../project/entities/project-member.entity";
import { DEFAULT_PROJECT_ID } from "../project/project.entity";
import { UserRole } from "../users/entities/user.entity";
import {
  normalizeLockedFields,
  normalizeOptionalModelRef,
  normalizeOptionalSystemPromptAddendum,
  normalizeOptionalUuidField,
  normalizePinnedPresetIds,
  normalizeSamplingParams,
  resolveAiDefaultsCascade,
  type AiDefaultsLayerInput,
} from "./cascade-resolver.util";
import {
  ProjectAiDefaultsViewDto,
  ResolveAiDefaultsDto,
  ResolveAiDefaultsResponseDto,
  UpdateUserWorkbenchPrefDto,
  UpsertProjectAiDefaultsDto,
  UserWorkbenchPrefViewDto,
} from "./dto/ai-defaults-cascade.dto";
import { ProjectAiDefaults } from "./entities/project-ai-defaults.entity";
import { UserWorkbenchPref } from "./entities/user-workbench-pref.entity";

export const PROJECT_AI_DEFAULTS_AUDIT_RESOURCE =
  "project_ai_defaults" as const;
export const PROJECT_AI_DEFAULTS_AUDIT_ACTION =
  "ai_defaults.project.update" as const;

function toIsoOrNull(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString();
  }
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

function resolveOptionalUserId(user?: RequestUser | null): number | null {
  if (!user) return null;
  const candidate = isApiKeyUser(user) ? user.userId : user.id;
  return Number.isInteger(candidate) && candidate > 0 ? candidate : null;
}

function resolveRequiredUserId(user?: RequestUser | null): number {
  if (!user) {
    throw new AppError("STATUS_UNAUTHORIZED", {
      detail: "Authenticated user is required.",
    });
  }
  const candidate = resolveOptionalUserId(user);
  if (candidate === null) {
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

function isAdminUser(user?: RequestUser | null): boolean {
  if (!user || isApiKeyUser(user)) return false;
  return user.role === UserRole.ADMIN;
}

function isPgUniqueViolation(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const rec = err as {
    code?: unknown;
    driverError?: { code?: unknown };
    cause?: { code?: unknown };
  };
  return (
    rec.code === "23505" ||
    rec.driverError?.code === "23505" ||
    rec.cause?.code === "23505"
  );
}

@Injectable()
export class AiDefaultsCascadeService {
  private readonly logger = new Logger(AiDefaultsCascadeService.name);

  constructor(
    @InjectRepository(ProjectAiDefaults)
    private readonly projectDefaultsRepo: Repository<ProjectAiDefaults>,
    @InjectRepository(UserWorkbenchPref)
    private readonly userPrefsRepo: Repository<UserWorkbenchPref>,
    @Optional()
    private readonly audit: AuditService | null = null,
    @Optional()
    @InjectRepository(AgentSessionFolder)
    private readonly folderRepo: Repository<AgentSessionFolder> | null = null,
    @Optional()
    @InjectRepository(ProjectMember)
    private readonly projectMemberRepo: Repository<ProjectMember> | null = null,
  ) {}

  async getMyWorkbenchPrefs(
    user?: RequestUser | null,
  ): Promise<UserWorkbenchPrefViewDto> {
    const userId = resolveRequiredUserId(user);
    const existing = await this.userPrefsRepo.findOne({
      where: { userId },
    });
    if (!existing) {
      return {
        userId,
        pinnedPresetIds: [],
        ephemeralByDefault: false,
        defaultSamplingParams: {},
        updatedAt: null,
      };
    }
    return this.toUserPrefView(existing);
  }

  async upsertMyWorkbenchPrefs(
    user: RequestUser | null | undefined,
    dto: UpdateUserWorkbenchPrefDto,
  ): Promise<UserWorkbenchPrefViewDto> {
    const userId = resolveRequiredUserId(user);

    // Validate all supplied fields upfront before touching the database.
    const patch: Partial<UserWorkbenchPref> = {};
    if (dto.pinnedPresetIds !== undefined) {
      patch.pinnedPresetIds = normalizePinnedPresetIds(
        dto.pinnedPresetIds,
        "pinnedPresetIds",
      );
    }
    if (dto.ephemeralByDefault !== undefined) {
      patch.ephemeralByDefault = this.requireBoolean(
        dto.ephemeralByDefault,
        "ephemeralByDefault",
      );
    }
    if (dto.defaultSamplingParams !== undefined) {
      patch.defaultSamplingParams = normalizeSamplingParams(
        dto.defaultSamplingParams,
        "defaultSamplingParams",
      );
    }

    const now = new Date();
    const hasPatchFields = Object.keys(patch).length > 0;
    const updatePayload: Partial<UserWorkbenchPref> = {
      ...patch,
      updatedAt: now,
    };

    // Targeted column update preserves concurrent edits on untouched columns.
    const updateRes = await this.userPrefsRepo.update(
      { userId },
      updatePayload as never,
    );

    if ((updateRes.affected ?? 0) === 0) {
      const insertEntity = this.userPrefsRepo.create({
        userId,
        pinnedPresetIds: patch.pinnedPresetIds ?? [],
        ephemeralByDefault: patch.ephemeralByDefault ?? false,
        defaultSamplingParams: patch.defaultSamplingParams ?? {},
        updatedAt: now,
      });
      try {
        await this.userPrefsRepo.insert(insertEntity);
      } catch (err) {
        if (!isPgUniqueViolation(err)) {
          throw err;
        }
        // Another concurrent request won the initial INSERT race (PG 23505).
        // Recover with a targeted column update so untouched columns written by
        // the winning request are preserved intact.
        if (hasPatchFields) {
          await this.userPrefsRepo.update({ userId }, updatePayload as never);
        }
      }
    }

    const saved = await this.userPrefsRepo.findOne({ where: { userId } });
    if (!saved) {
      return this.toUserPrefView(
        this.userPrefsRepo.create({
          userId,
          pinnedPresetIds: patch.pinnedPresetIds ?? [],
          ephemeralByDefault: patch.ephemeralByDefault ?? false,
          defaultSamplingParams: patch.defaultSamplingParams ?? {},
          updatedAt: now,
        }),
      );
    }
    return this.toUserPrefView(saved);
  }

  async getProjectDefaults(
    projectId: string,
    actor?: RequestUser | null,
  ): Promise<ProjectAiDefaultsViewDto> {
    const normalizedProjectId = this.requireUuid(projectId, "projectId");
    await this.assertCanAccessProject(normalizedProjectId, actor);

    const existing = await this.projectDefaultsRepo.findOne({
      where: { projectId: normalizedProjectId },
    });
    if (!existing) {
      return {
        projectId: normalizedProjectId,
        configured: false,
        defaultModelPresetId: null,
        defaultModelRef: null,
        defaultParams: {},
        systemPromptAddendum: null,
        lockedFields: [],
        updatedBy: null,
        createdAt: null,
        updatedAt: null,
      };
    }
    return this.toProjectDefaultsView(existing);
  }

  async upsertProjectDefaults(
    projectId: string,
    dto: UpsertProjectAiDefaultsDto,
    actor?: RequestUser | null,
  ): Promise<ProjectAiDefaultsViewDto> {
    const normalizedProjectId = this.requireUuid(projectId, "projectId");

    // Validate all supplied fields upfront and collect only explicitly provided
    // columns so targeted UPDATE never clobbers untouched fields.
    const patch: Partial<ProjectAiDefaults> = {};
    if (dto.defaultModelPresetId !== undefined) {
      patch.defaultModelPresetId = normalizeOptionalUuidField(
        dto.defaultModelPresetId,
        "defaultModelPresetId",
      );
    }
    if (dto.defaultModelRef !== undefined) {
      patch.defaultModelRef = normalizeOptionalModelRef(
        dto.defaultModelRef,
        "defaultModelRef",
      );
    }
    if (dto.defaultParams !== undefined) {
      patch.defaultParams = normalizeSamplingParams(
        dto.defaultParams,
        "defaultParams",
      );
    }
    if (dto.systemPromptAddendum !== undefined) {
      patch.systemPromptAddendum = normalizeOptionalSystemPromptAddendum(
        dto.systemPromptAddendum,
        "systemPromptAddendum",
      );
    }
    if (dto.lockedFields !== undefined) {
      patch.lockedFields = normalizeLockedFields(
        dto.lockedFields,
        "lockedFields",
      );
    }

    const auditActor = resolveAuditActor(actor);
    const updatedBy =
      typeof auditActor.userId === "number" &&
      Number.isInteger(auditActor.userId) &&
      auditActor.userId > 0
        ? auditActor.userId
        : null;

    const now = new Date();
    const updatePayload: Partial<ProjectAiDefaults> = {
      ...patch,
      updatedBy,
      updatedAt: now,
    };

    let isCreate = false;
    const updateRes = await this.projectDefaultsRepo.update(
      { projectId: normalizedProjectId },
      updatePayload as never,
    );

    if ((updateRes.affected ?? 0) === 0) {
      const insertEntity = this.projectDefaultsRepo.create({
        projectId: normalizedProjectId,
        defaultModelPresetId: patch.defaultModelPresetId ?? null,
        defaultModelRef: patch.defaultModelRef ?? null,
        defaultParams: patch.defaultParams ?? {},
        systemPromptAddendum: patch.systemPromptAddendum ?? null,
        lockedFields: patch.lockedFields ?? [],
        updatedBy,
        createdAt: now,
        updatedAt: now,
      });
      try {
        await this.projectDefaultsRepo.insert(insertEntity);
        isCreate = true;
      } catch (err) {
        if (!isPgUniqueViolation(err)) {
          throw err;
        }
        // Concurrent request won the INSERT race (PG 23505) -> recover via
        // targeted column update preserving untouched fields from the winner.
        isCreate = false;
        await this.projectDefaultsRepo.update(
          { projectId: normalizedProjectId },
          updatePayload as never,
        );
      }
    }

    const saved =
      (await this.projectDefaultsRepo.findOne({
        where: { projectId: normalizedProjectId },
      })) ??
      this.projectDefaultsRepo.create({
        projectId: normalizedProjectId,
        defaultModelPresetId: patch.defaultModelPresetId ?? null,
        defaultModelRef: patch.defaultModelRef ?? null,
        defaultParams: patch.defaultParams ?? {},
        systemPromptAddendum: patch.systemPromptAddendum ?? null,
        lockedFields: patch.lockedFields ?? [],
        updatedBy,
        createdAt: now,
        updatedAt: now,
      });

    await this.writeAuditFailOpen({
      action: PROJECT_AI_DEFAULTS_AUDIT_ACTION,
      resource: PROJECT_AI_DEFAULTS_AUDIT_RESOURCE,
      resourceId: normalizedProjectId,
      userId: auditActor.userId,
      username: auditActor.username,
      result: "success",
      detail: {
        projectId: normalizedProjectId,
        isCreate,
        defaultModelPresetId: saved.defaultModelPresetId,
        defaultModelRef: saved.defaultModelRef,
        defaultParams: saved.defaultParams,
        lockedFields: saved.lockedFields,
        hasSystemPromptAddendum: saved.systemPromptAddendum !== null,
        systemPromptAddendumLength: saved.systemPromptAddendum?.length ?? 0,
      },
    });

    return this.toProjectDefaultsView(saved);
  }

  async resolveCascade(
    dto: ResolveAiDefaultsDto = {},
    actor?: RequestUser | null,
  ): Promise<ResolveAiDefaultsResponseDto> {
    let effectiveProjectId = normalizeOptionalUuidField(
      dto.projectId,
      "projectId",
    );
    const folderId = normalizeOptionalUuidField(dto.folderId, "folderId");

    if (effectiveProjectId) {
      await this.assertCanAccessProject(effectiveProjectId, actor);
    }

    let mergedFolderDefaults: AiDefaultsLayerInput | null =
      dto.folderDefaults ?? null;

    if (folderId && this.folderRepo) {
      const folder = await this.folderRepo.findOne({
        where: { id: folderId },
      });
      const callerUserId = resolveOptionalUserId(actor);
      let visible = false;

      if (folder !== null) {
        if (isAdminUser(actor)) {
          visible = true;
        } else if (folder.scope === "team") {
          if (
            folder.projectId &&
            folder.projectId.trim().toLowerCase() !== DEFAULT_PROJECT_ID
          ) {
            visible = await this.canAccessProject(folder.projectId, actor);
          } else {
            visible = callerUserId !== null;
          }
        } else {
          visible =
            callerUserId !== null && folder.ownerUserId === callerUserId;
        }
      }

      if (!visible || !folder) {
        throw new AppError("STATUS_NOT_FOUND", {
          detail: "AGENT_SESSION_FOLDER_NOT_FOUND",
        });
      }

      if (!effectiveProjectId && folder.projectId) {
        effectiveProjectId = folder.projectId;
        await this.assertCanAccessProject(effectiveProjectId, actor);
      }

      mergedFolderDefaults = {
        modelRef: folder.defaultModelRef ?? undefined,
        systemPromptAddendum: folder.systemPromptOverride ?? undefined,
        ...(dto.folderDefaults ?? {}),
      };
    }

    const projectDefaultsRow = effectiveProjectId
      ? await this.projectDefaultsRepo.findOne({
          where: { projectId: effectiveProjectId },
        })
      : null;

    return resolveAiDefaultsCascade({
      projectDefaults: projectDefaultsRow
        ? {
            defaultModelPresetId: projectDefaultsRow.defaultModelPresetId,
            defaultModelRef: projectDefaultsRow.defaultModelRef,
            defaultParams: projectDefaultsRow.defaultParams,
            systemPromptAddendum: projectDefaultsRow.systemPromptAddendum,
            lockedFields: projectDefaultsRow.lockedFields,
          }
        : null,
      folderDefaults: mergedFolderDefaults,
      sessionOverrides: dto.sessionOverrides ?? null,
    });
  }

  private async canAccessProject(
    projectId: string,
    actor?: RequestUser | null,
  ): Promise<boolean> {
    if (isAdminUser(actor)) {
      return true;
    }
    const normalized = projectId.trim().toLowerCase();
    if (normalized === DEFAULT_PROJECT_ID) {
      return true;
    }
    const userId = resolveOptionalUserId(actor);
    if (userId === null || !this.projectMemberRepo) {
      return false;
    }
    try {
      const member = await this.projectMemberRepo.findOne({
        where: { projectId: normalized, userId },
      });
      return Boolean(member && isProjectRole(member.role));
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

  private async assertCanAccessProject(
    projectId: string,
    actor?: RequestUser | null,
  ): Promise<void> {
    const allowed = await this.canAccessProject(projectId, actor);
    if (!allowed) {
      throw new AppError("STATUS_FORBIDDEN", {
        detail: "You do not have access to this project's AI defaults.",
      });
    }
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

  private requireBoolean(raw: unknown, fieldName: string): boolean {
    if (typeof raw !== "boolean") {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `${fieldName} must be a boolean.`,
      });
    }
    return raw;
  }

  private toUserPrefView(row: UserWorkbenchPref): UserWorkbenchPrefViewDto {
    return {
      userId: row.userId,
      pinnedPresetIds: Array.isArray(row.pinnedPresetIds)
        ? [...row.pinnedPresetIds]
        : [],
      ephemeralByDefault: Boolean(row.ephemeralByDefault),
      defaultSamplingParams: normalizeSamplingParams(
        row.defaultSamplingParams ?? {},
        "defaultSamplingParams",
      ),
      updatedAt: toIsoOrNull(row.updatedAt),
    };
  }

  private toProjectDefaultsView(
    row: ProjectAiDefaults,
  ): ProjectAiDefaultsViewDto {
    return {
      projectId: row.projectId,
      configured: true,
      defaultModelPresetId: row.defaultModelPresetId ?? null,
      defaultModelRef: row.defaultModelRef ?? null,
      defaultParams: normalizeSamplingParams(
        row.defaultParams ?? {},
        "defaultParams",
      ),
      systemPromptAddendum: row.systemPromptAddendum ?? null,
      lockedFields: normalizeLockedFields(
        row.lockedFields ?? [],
        "lockedFields",
      ),
      updatedBy: row.updatedBy ?? null,
      createdAt: toIsoOrNull(row.createdAt),
      updatedAt: toIsoOrNull(row.updatedAt),
    };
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
