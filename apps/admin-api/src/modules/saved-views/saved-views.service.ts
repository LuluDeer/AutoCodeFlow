// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1051 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { FindOptionsWhere, In, Repository } from "typeorm";

import { isUuidShape } from "../../common/decorators/is-uuid-shape.decorator";
import { AppError } from "../../common/errors/app-error";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { sanitizeSecrets } from "../../common/utils/sanitize-secrets.util";
import { AgentSession } from "../agent/entities/agent-session.entity";
import {
  assertAgentSessionAccess,
  canAccessAgentSession,
  resolveViewerUserId,
} from "../agent/runtime/agent-session-ownership";
import { AuditService } from "../audit/audit.service";
import {
  isProjectRole,
  ProjectMember,
} from "../project/entities/project-member.entity";
import { DEFAULT_PROJECT_ID } from "../project/project.entity";
import { UserRole } from "../users/entities/user.entity";
import {
  DEFAULT_STEP_TAG_COLOR,
  DEFAULT_STEP_TAG_SEARCH_LIMIT,
  MAX_SAVED_VIEW_ICON_LENGTH,
  MAX_SAVED_VIEW_NAME_LENGTH,
  MAX_SAVED_VIEW_SORT_ORDER,
  MAX_SAVED_VIEWS_PER_USER_PER_SURFACE,
  MAX_STEP_TAG_COLOR_LENGTH,
  MAX_STEP_TAG_LENGTH,
  MAX_STEP_TAG_NOTE_LENGTH,
  MAX_STEP_TAG_SEARCH_LIMIT,
  MAX_STEP_TAGS_PER_STEP,
  MIN_SAVED_VIEW_SORT_ORDER,
  type AgentStepTagDto,
  type CreateSavedViewDto,
  type DeleteSavedViewResponseDto,
  type DeleteStepTagResponseDto,
  type ListSavedViewsQueryDto,
  type SavedFilterViewDto,
  type SavedFilterViewListResponseDto,
  type SearchStepTagsQueryDto,
  type SearchStepTagsResponseDto,
  type SessionStepTagsResponseDto,
  type StepTagCatalogEntryDto,
  type UpdateSavedViewDto,
  type UpsertStepTagDto,
} from "./dto/saved-views.dto";
import { AgentStepTag } from "./entities/agent-step-tag.entity";
import {
  SAVED_VIEW_SCOPES,
  SAVED_VIEW_SURFACES,
  SavedFilterView,
  type SavedViewScope,
  type SavedViewSurface,
} from "./entities/saved-filter-view.entity";

/** Audit resource domain name for saved filter views. */
export const SAVED_VIEWS_AUDIT_RESOURCE = "saved_filter_view";

/** Audit resource domain name for step-level evidence tags. */
export const STEP_TAGS_AUDIT_RESOURCE = "agent_step_tag";

/** Safe color badge token or hex value (blocks CSS/script injection). */
const SAFE_COLOR_RE = /^[#a-zA-Z0-9_-]{1,24}$/;

/** Disallowed ASCII control characters for single-line labels/names/tags. */
const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]/;
const CONTROL_CHARS_GLOBAL_RE = /[\u0000-\u001f\u007f]+/g;

/** Disallowed ASCII control characters for multi-line notes (allows \t, \n, \r). */
const UNSAFE_NOTE_CONTROL_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

/** Unsafe HTML/script delimiter characters disallowed in icon tokens. */
const UNSAFE_ICON_CHARS_RE = /[<>"'`]/;

/** Keys stripped from untrusted JSON objects to prevent prototype pollution. */
const DANGEROUS_JSON_KEYS: ReadonlySet<string> = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

const MAX_JSON_DEPTH = 6;
const MAX_JSON_KEYS_PER_OBJECT = 64;
const MAX_JSON_ARRAY_LENGTH = 100;
const MAX_JSON_KEY_LENGTH = 120;
const MAX_JSON_STRING_VALUE_LENGTH = 1000;
const MAX_FILTERS_JSON_BYTES = 16 * 1024;
const MAX_SORT_JSON_BYTES = 4 * 1024;

function isUniqueViolation(err: unknown): boolean {
  const e = err as
    { code?: unknown; driverError?: { code?: unknown } } | null | undefined;
  return (e?.code ?? e?.driverError?.code) === "23505";
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value) as unknown;
  return proto === Object.prototype || proto === null;
}

function timestampOf(value: Date | string | null | undefined): number {
  if (!value) return 0;
  if (value instanceof Date) return value.getTime();
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? 0 : parsed;
}

function toIsoString(value: Date | string | null | undefined): string {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "string") {
    const parsed = new Date(value);
    if (!Number.isNaN(parsed.getTime())) return parsed.toISOString();
  }
  return new Date(0).toISOString();
}

function compareSavedViews(a: SavedFilterView, b: SavedFilterView): number {
  if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
  if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
  const updDiff = timestampOf(b.updatedAt) - timestampOf(a.updatedAt);
  if (updDiff !== 0) return updDiff;
  return a.id.localeCompare(b.id);
}

function compareSessionStepTags(a: AgentStepTag, b: AgentStepTag): number {
  if (a.stepSeq !== b.stepSeq) return a.stepSeq - b.stepSeq;
  const createdDiff = timestampOf(a.createdAt) - timestampOf(b.createdAt);
  if (createdDiff !== 0) return createdDiff;
  const tagDiff = a.tag.localeCompare(b.tag);
  if (tagDiff !== 0) return tagDiff;
  return a.id.localeCompare(b.id);
}

function compareSearchStepTags(a: AgentStepTag, b: AgentStepTag): number {
  const createdDiff = timestampOf(b.createdAt) - timestampOf(a.createdAt);
  if (createdDiff !== 0) return createdDiff;
  if (a.stepSeq !== b.stepSeq) return a.stepSeq - b.stepSeq;
  const tagDiff = a.tag.localeCompare(b.tag);
  if (tagDiff !== 0) return tagDiff;
  return a.id.localeCompare(b.id);
}

/**
 * Recursively sanitize an untrusted JSON value for `filtersJson` / `sortJson`:
 *  - strips prototype-pollution keys (`__proto__`, `constructor`, `prototype`);
 *  - enforces bounded depth, object key count, array length, and string length;
 *  - scrubs secrets from all string values via `sanitizeSecrets`.
 */
export function sanitizeFilterJsonValue(
  value: unknown,
  fieldName: string,
  depth = 0,
): unknown {
  if (depth > MAX_JSON_DEPTH) {
    throw new BadRequestException(
      `${fieldName} exceeds maximum nesting depth of ${MAX_JSON_DEPTH}`,
    );
  }
  if (value === null || typeof value === "boolean") {
    return value;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new BadRequestException(
        `${fieldName} cannot contain NaN or Infinity`,
      );
    }
    return value;
  }
  if (typeof value === "string") {
    const cleaned = value.replace(UNSAFE_NOTE_CONTROL_RE, " ");
    return sanitizeSecrets(cleaned, {
      maxLength: MAX_JSON_STRING_VALUE_LENGTH,
    });
  }
  if (Array.isArray(value)) {
    if (value.length > MAX_JSON_ARRAY_LENGTH) {
      throw new BadRequestException(
        `${fieldName} array exceeds maximum length of ${MAX_JSON_ARRAY_LENGTH}`,
      );
    }
    const out: unknown[] = [];
    for (const item of value) {
      if (item === undefined) continue;
      out.push(sanitizeFilterJsonValue(item, fieldName, depth + 1));
    }
    return out;
  }
  if (isPlainRecord(value)) {
    const keys = Object.keys(value);
    if (keys.length > MAX_JSON_KEYS_PER_OBJECT) {
      throw new BadRequestException(
        `${fieldName} object exceeds maximum of ${MAX_JSON_KEYS_PER_OBJECT} keys`,
      );
    }
    const out: Record<string, unknown> = {};
    for (const rawKey of keys) {
      if (DANGEROUS_JSON_KEYS.has(rawKey)) continue;
      const cleanKey = rawKey.replace(CONTROL_CHARS_GLOBAL_RE, "").trim();
      if (!cleanKey || cleanKey.length > MAX_JSON_KEY_LENGTH) continue;
      if (DANGEROUS_JSON_KEYS.has(cleanKey)) continue;
      const rawVal = value[rawKey];
      if (rawVal === undefined) continue;
      out[cleanKey] = sanitizeFilterJsonValue(rawVal, fieldName, depth + 1);
    }
    return out;
  }
  throw new BadRequestException(
    `${fieldName} contains an unsupported JSON value type`,
  );
}

/**
 * Validate and sanitize a top-level JSON object payload (`filtersJson` / `sortJson`).
 */
export function sanitizeFilterJsonObject(
  raw: unknown,
  fieldName: string,
  maxBytes: number,
): Record<string, unknown> {
  if (!isPlainRecord(raw)) {
    throw new BadRequestException(`${fieldName} must be a plain JSON object`);
  }
  const sanitized = sanitizeFilterJsonValue(raw, fieldName, 0) as Record<
    string,
    unknown
  >;
  const byteSize = Buffer.byteLength(JSON.stringify(sanitized), "utf8");
  if (byteSize > maxBytes) {
    throw new BadRequestException(
      `${fieldName} exceeds maximum serialized size of ${maxBytes} bytes`,
    );
  }
  return sanitized;
}

/**
 * Server-persisted saved filter views & step-level evidence tagging service.
 *
 * Security & isolation guarantees:
 *  - Private saved views are strictly isolated to `ownerUserId`; cross-user
 *    non-admin access returns 404 without leaking existence;
 *  - Team saved views require ADMIN or membership in the target project
 *    (`projectId ?? DEFAULT_PROJECT_ID`) to create, and are visible only to
 *    ADMIN, owner, workspace members (for global team views), or members of the
 *    bound project;
 *  - Step-level evidence tags are isolated per `userId` (integer aligned with
 *    `users.id`) and verify session read access via `assertAgentSessionAccess` /
 *    `canAccessAgentSession`;
 *  - User-supplied names, filter JSON strings, tag labels, and notes are
 *    scrubbed through `sanitizeSecrets` before persistence.
 */
@Injectable()
export class SavedViewsService {
  private readonly logger = new Logger(SavedViewsService.name);

  constructor(
    @InjectRepository(SavedFilterView)
    private readonly savedViews: Repository<SavedFilterView>,
    @InjectRepository(AgentStepTag)
    private readonly stepTags: Repository<AgentStepTag>,
    @InjectRepository(AgentSession)
    private readonly sessions: Repository<AgentSession>,
    @InjectRepository(ProjectMember)
    private readonly projectMembers: Repository<ProjectMember>,
    @Optional()
    private readonly audit?: AuditService | null,
  ) {}

  // ─── Saved Filter Views ────────────────────────────────────────────────────

  /**
   * Lists the caller's own `private` views plus all `team` views visible to the
   * caller, sorted by `pinned DESC, sortOrder ASC, updatedAt DESC`.
   */
  async listSavedViews(
    user: AuthUser,
    query: ListSavedViewsQueryDto = {},
  ): Promise<SavedFilterViewListResponseDto> {
    const userId = this.requireUserId(user);
    const isAdmin = this.isAdminUser(user);

    const surface =
      query.surface !== undefined && (query.surface as string) !== ""
        ? this.assertValidSurface(query.surface)
        : undefined;
    const projectId =
      query.projectId !== undefined && query.projectId !== ""
        ? this.requireUuid(query.projectId, "projectId")
        : undefined;
    const scope =
      query.scope !== undefined && (query.scope as string) !== ""
        ? this.assertValidScope(query.scope)
        : undefined;

    const common: FindOptionsWhere<SavedFilterView> = {};
    if (surface) common.surface = surface;
    if (projectId) common.projectId = projectId;

    let rawRows: SavedFilterView[];
    if (scope === "private") {
      rawRows = await this.savedViews.find({
        where: { ...common, scope: "private", ownerUserId: userId },
      });
    } else if (scope === "team") {
      rawRows = await this.savedViews.find({
        where: { ...common, scope: "team" },
      });
    } else {
      rawRows = await this.savedViews.find({
        where: [
          { ...common, ownerUserId: userId },
          { ...common, scope: "team" },
        ],
      });
    }

    // Defensive dedup in case a mock or union yields the same row twice
    const uniqueById = new Map<string, SavedFilterView>();
    for (const row of rawRows) {
      if (!uniqueById.has(row.id)) {
        uniqueById.set(row.id, row);
      }
    }
    const candidates = [...uniqueById.values()];

    const needsProjectMembership =
      !isAdmin &&
      candidates.some(
        (row) =>
          row.scope === "team" &&
          row.ownerUserId !== userId &&
          row.projectId !== null,
      );
    const memberProjectIds = needsProjectMembership
      ? await this.listUserProjectIds(userId)
      : new Set<string>();

    const visible = candidates
      .filter((row) => {
        if (surface && row.surface !== surface) return false;
        if (projectId && row.projectId !== projectId) return false;
        if (scope && row.scope !== scope) return false;

        if (row.scope === "private") {
          return row.ownerUserId === userId;
        }
        // scope === "team"
        if (isAdmin || row.ownerUserId === userId) return true;
        if (row.projectId === null) return true;
        return memberProjectIds.has(row.projectId);
      })
      .sort(compareSavedViews);

    return {
      items: visible.map((row) => this.toSavedViewDto(row)),
      total: visible.length,
    };
  }

  /**
   * Creates a saved filter view for the caller.
   * Enforces max 50 views per user per surface, team scope authorization
   * (ADMIN or project member), and sanitization of `name` / `filtersJson` / `sortJson`.
   */
  async createSavedView(
    user: AuthUser,
    dto: CreateSavedViewDto,
  ): Promise<SavedFilterViewDto> {
    const userId = this.requireUserId(user);
    const isAdmin = this.isAdminUser(user);

    const surface = this.assertValidSurface(dto.surface);
    const name = this.sanitizeViewName(dto.name);
    const scope: SavedViewScope =
      dto.scope !== undefined ? this.assertValidScope(dto.scope) : "private";
    const projectId = this.normalizeOptionalProjectId(dto.projectId);
    const icon = this.sanitizeViewIcon(dto.icon);
    const filtersJson =
      dto.filtersJson !== undefined
        ? sanitizeFilterJsonObject(
            dto.filtersJson,
            "filtersJson",
            MAX_FILTERS_JSON_BYTES,
          )
        : {};
    const sortJson =
      dto.sortJson !== undefined && dto.sortJson !== null
        ? sanitizeFilterJsonObject(
            dto.sortJson,
            "sortJson",
            MAX_SORT_JSON_BYTES,
          )
        : null;
    const pinned =
      dto.pinned !== undefined
        ? this.requireBoolean(dto.pinned, "pinned")
        : false;
    const sortOrder =
      dto.sortOrder !== undefined ? this.normalizeSortOrder(dto.sortOrder) : 0;

    if (scope === "team" && !isAdmin) {
      const targetProjectId = projectId ?? DEFAULT_PROJECT_ID;
      const isMember = await this.isProjectMember(userId, targetProjectId);
      if (!isMember) {
        throw new ForbiddenException(
          "Only administrators or project members can create team saved views",
        );
      }
    }

    const existingCount = await this.savedViews.count({
      where: { ownerUserId: userId, surface },
    });
    if (existingCount >= MAX_SAVED_VIEWS_PER_USER_PER_SURFACE) {
      throw new BadRequestException(
        `Maximum of ${MAX_SAVED_VIEWS_PER_USER_PER_SURFACE} saved views per surface reached`,
      );
    }

    const entity = this.savedViews.create({
      ownerUserId: userId,
      projectId,
      scope,
      surface,
      name,
      icon,
      filtersJson,
      sortJson,
      pinned,
      sortOrder,
    });
    const saved = await this.savedViews.save(entity);

    await this.writeAuditFailOpen(
      SAVED_VIEWS_AUDIT_RESOURCE,
      "saved_view.create",
      saved.id,
      user,
      {
        surface: saved.surface,
        scope: saved.scope,
        projectId: saved.projectId,
        pinned: saved.pinned,
      },
    );

    return this.toSavedViewDto(saved);
  }

  /**
   * Updates an existing saved filter view (owner-only or ADMIN).
   * Cross-user private/hidden team views return 404; visible cross-user team views return 403.
   */
  async updateSavedView(
    user: AuthUser,
    id: string,
    dto: UpdateSavedViewDto,
  ): Promise<SavedFilterViewDto> {
    const userId = this.requireUserId(user);
    const isAdmin = this.isAdminUser(user);
    const safeId = this.requireUuid(id, "id");

    const existing = await this.savedViews.findOne({ where: { id: safeId } });
    await this.assertCanMutateView(user, userId, existing);
    const view = existing!;

    const nextScope: SavedViewScope =
      dto.scope !== undefined ? this.assertValidScope(dto.scope) : view.scope;
    const nextProjectId: string | null =
      dto.projectId !== undefined
        ? this.normalizeOptionalProjectId(dto.projectId)
        : view.projectId;

    if (
      nextScope === "team" &&
      !isAdmin &&
      (dto.scope !== undefined || dto.projectId !== undefined)
    ) {
      const targetProjectId = nextProjectId ?? DEFAULT_PROJECT_ID;
      const isMember = await this.isProjectMember(userId, targetProjectId);
      if (!isMember) {
        throw new ForbiddenException(
          "Only administrators or project members can publish a team saved view",
        );
      }
    }

    if (dto.name !== undefined) {
      view.name = this.sanitizeViewName(dto.name);
    }
    if (dto.icon !== undefined) {
      view.icon = this.sanitizeViewIcon(dto.icon);
    }
    if (dto.scope !== undefined) {
      view.scope = nextScope;
    }
    if (dto.projectId !== undefined) {
      view.projectId = nextProjectId;
    }
    if (dto.filtersJson !== undefined) {
      view.filtersJson = sanitizeFilterJsonObject(
        dto.filtersJson,
        "filtersJson",
        MAX_FILTERS_JSON_BYTES,
      );
    }
    if (dto.sortJson !== undefined) {
      view.sortJson =
        dto.sortJson === null
          ? null
          : sanitizeFilterJsonObject(
              dto.sortJson,
              "sortJson",
              MAX_SORT_JSON_BYTES,
            );
    }
    if (dto.pinned !== undefined) {
      view.pinned = this.requireBoolean(dto.pinned, "pinned");
    }
    if (dto.sortOrder !== undefined) {
      view.sortOrder = this.normalizeSortOrder(dto.sortOrder);
    }
    view.updatedAt = new Date();

    const saved = await this.savedViews.save(view);

    await this.writeAuditFailOpen(
      SAVED_VIEWS_AUDIT_RESOURCE,
      "saved_view.update",
      saved.id,
      user,
      {
        surface: saved.surface,
        scope: saved.scope,
        projectId: saved.projectId,
        pinned: saved.pinned,
        sortOrder: saved.sortOrder,
      },
    );

    return this.toSavedViewDto(saved);
  }

  /**
   * Deletes an existing saved filter view (owner-only or ADMIN).
   */
  async deleteSavedView(
    user: AuthUser,
    id: string,
  ): Promise<DeleteSavedViewResponseDto> {
    const userId = this.requireUserId(user);
    const safeId = this.requireUuid(id, "id");

    const existing = await this.savedViews.findOne({ where: { id: safeId } });
    await this.assertCanMutateView(user, userId, existing);
    const view = existing!;

    await this.savedViews.delete({ id: view.id });

    await this.writeAuditFailOpen(
      SAVED_VIEWS_AUDIT_RESOURCE,
      "saved_view.delete",
      view.id,
      user,
      {
        surface: view.surface,
        scope: view.scope,
        ownerUserId: view.ownerUserId,
      },
    );

    return { deleted: true, id: view.id };
  }

  // ─── Step-Level Evidence Tags ──────────────────────────────────────────────

  /**
   * Searches the caller's tagged evidence steps across readable sessions and
   * returns `{ items, tagCatalog }`.
   */
  async searchStepTags(
    user: AuthUser,
    query: SearchStepTagsQueryDto = {},
  ): Promise<SearchStepTagsResponseDto> {
    const userId = this.requireUserId(user);

    const filterTag =
      query.tag !== undefined && query.tag.trim() !== ""
        ? this.normalizeStepTag(query.tag)
        : null;
    const filterSessionId =
      query.sessionId !== undefined && query.sessionId !== ""
        ? this.requireUuid(query.sessionId, "sessionId")
        : null;
    const limit = this.normalizeSearchLimit(query.limit);

    const allRows = await this.stepTags.find({ where: { userId } });
    if (allRows.length === 0) {
      return { items: [], tagCatalog: [] };
    }

    const readableSessionIds = await this.resolveReadableSessionIds(
      user,
      allRows.map((row) => row.sessionId),
    );
    const readableRows = allRows.filter((row) =>
      readableSessionIds.has(row.sessionId),
    );
    if (readableRows.length === 0) {
      return { items: [], tagCatalog: [] };
    }

    const tagCatalog = this.buildTagCatalog(readableRows);

    const matched = readableRows
      .filter((row) => {
        if (filterTag !== null && row.tag !== filterTag) return false;
        if (filterSessionId !== null && row.sessionId !== filterSessionId) {
          return false;
        }
        return true;
      })
      .sort(compareSearchStepTags)
      .slice(0, limit);

    return {
      items: matched.map((row) => this.toStepTagDto(row)),
      tagCatalog,
    };
  }

  /**
   * Verifies session read access via `assertAgentSessionAccess` and returns all
   * evidence tags attached by the caller to steps in that session.
   */
  async listSessionStepTags(
    user: AuthUser,
    sessionId: string,
  ): Promise<SessionStepTagsResponseDto> {
    const userId = this.requireUserId(user);
    const safeSessionId = this.requireUuid(sessionId, "sessionId");

    await this.assertSessionReadable(user, safeSessionId);

    const rows = await this.stepTags.find({
      where: { userId, sessionId: safeSessionId },
    });
    const sorted = [...rows].sort(compareSessionStepTags);

    return {
      sessionId: safeSessionId,
      items: sorted.map((row) => this.toStepTagDto(row)),
    };
  }

  /**
   * Verifies session read access via `assertAgentSessionAccess` and idempotently
   * upserts `{ tag, color?, note? }` on `(sessionId, stepSeq, userId, tag)`.
   * Enforces max 10 distinct tags per step and scrubs `note` via `sanitizeSecrets`.
   */
  async upsertStepTag(
    user: AuthUser,
    sessionId: string,
    stepSeq: number,
    dto: UpsertStepTagDto,
  ): Promise<AgentStepTagDto> {
    const userId = this.requireUserId(user);
    const safeSessionId = this.requireUuid(sessionId, "sessionId");
    const safeStepSeq = this.assertValidStepSeq(stepSeq);

    const tag = this.normalizeStepTag(dto.tag);
    const hasColor = dto.color !== undefined;
    const normalizedColor = hasColor
      ? this.normalizeStepTagColor(dto.color)
      : undefined;
    const hasNote = dto.note !== undefined;
    const normalizedNote = hasNote
      ? this.normalizeStepTagNote(dto.note)
      : undefined;

    await this.assertSessionReadable(user, safeSessionId);

    const existingForStep = await this.stepTags.find({
      where: {
        sessionId: safeSessionId,
        stepSeq: safeStepSeq,
        userId,
      },
    });
    const existing = existingForStep.find((row) => row.tag === tag);

    if (existing) {
      const updated = await this.updateExistingStepTag(
        existing,
        hasColor ? normalizedColor! : existing.color,
        hasNote ? normalizedNote! : existing.note,
      );
      await this.writeAuditFailOpen(
        STEP_TAGS_AUDIT_RESOURCE,
        "agent_step_tag.upsert",
        updated.id,
        user,
        {
          sessionId: safeSessionId,
          stepSeq: safeStepSeq,
          tag: updated.tag,
          color: updated.color,
          hasNote: updated.note !== null,
          updated: true,
        },
      );
      return this.toStepTagDto(updated);
    }

    if (existingForStep.length >= MAX_STEP_TAGS_PER_STEP) {
      throw new BadRequestException(
        `Maximum of ${MAX_STEP_TAGS_PER_STEP} tags per step reached`,
      );
    }

    const entity = this.stepTags.create({
      sessionId: safeSessionId,
      stepSeq: safeStepSeq,
      userId,
      tag,
      color: normalizedColor ?? DEFAULT_STEP_TAG_COLOR,
      note: normalizedNote ?? null,
    });

    try {
      await this.stepTags.insert(entity);
      const saved =
        (await this.stepTags.findOne({ where: { id: entity.id } })) ?? entity;
      await this.writeAuditFailOpen(
        STEP_TAGS_AUDIT_RESOURCE,
        "agent_step_tag.upsert",
        saved.id,
        user,
        {
          sessionId: safeSessionId,
          stepSeq: safeStepSeq,
          tag: saved.tag,
          color: saved.color,
          hasNote: saved.note !== null,
          updated: false,
        },
      );
      return this.toStepTagDto(saved);
    } catch (err: unknown) {
      if (!isUniqueViolation(err)) throw err;
      // Concurrent upsert race on (session_id, step_seq, user_id, tag)
      const raced = await this.stepTags.findOne({
        where: {
          sessionId: safeSessionId,
          stepSeq: safeStepSeq,
          userId,
          tag,
        },
      });
      if (!raced) throw err;
      const updated = await this.updateExistingStepTag(
        raced,
        hasColor ? normalizedColor! : raced.color,
        hasNote ? normalizedNote! : raced.note,
      );
      await this.writeAuditFailOpen(
        STEP_TAGS_AUDIT_RESOURCE,
        "agent_step_tag.upsert",
        updated.id,
        user,
        {
          sessionId: safeSessionId,
          stepSeq: safeStepSeq,
          tag: updated.tag,
          color: updated.color,
          hasNote: updated.note !== null,
          updated: true,
        },
      );
      return this.toStepTagDto(updated);
    }
  }

  /**
   * Removes the caller's tag on `(sessionId, stepSeq, tag)` after verifying
   * session read access via `assertAgentSessionAccess`.
   */
  async deleteStepTag(
    user: AuthUser,
    sessionId: string,
    stepSeq: number,
    rawTag: string,
  ): Promise<DeleteStepTagResponseDto> {
    const userId = this.requireUserId(user);
    const safeSessionId = this.requireUuid(sessionId, "sessionId");
    const safeStepSeq = this.assertValidStepSeq(stepSeq);
    const tag = this.normalizeStepTag(rawTag);

    await this.assertSessionReadable(user, safeSessionId);

    const existing = await this.stepTags.findOne({
      where: {
        sessionId: safeSessionId,
        stepSeq: safeStepSeq,
        userId,
        tag,
      },
    });
    if (!existing) {
      throw new NotFoundException("Step tag not found");
    }

    await this.stepTags.delete({ id: existing.id, userId });

    await this.writeAuditFailOpen(
      STEP_TAGS_AUDIT_RESOURCE,
      "agent_step_tag.delete",
      existing.id,
      user,
      {
        sessionId: safeSessionId,
        stepSeq: safeStepSeq,
        tag,
      },
    );

    return { deleted: true };
  }

  // ─── Authorization & Membership Helpers ───────────────────────────────────

  private requireUserId(user: AuthUser | null | undefined): number {
    const userId = resolveViewerUserId(user);
    if (userId === null) {
      throw new AppError("INVALID_CREDENTIALS");
    }
    return userId;
  }

  private isAdminUser(user: AuthUser | null | undefined): boolean {
    return user?.role === UserRole.ADMIN;
  }

  private async assertCanMutateView(
    user: AuthUser,
    userId: number,
    existing: SavedFilterView | null,
  ): Promise<void> {
    if (!existing) {
      throw new NotFoundException("Saved view not found");
    }
    if (existing.ownerUserId === userId || this.isAdminUser(user)) {
      return;
    }
    if (existing.scope === "private") {
      // Do not leak the existence of another user's private view
      throw new NotFoundException("Saved view not found");
    }
    // Team view owned by another user: 403 if visible to caller, 404 otherwise
    const visibleToCaller =
      existing.projectId === null ||
      (await this.isProjectMember(userId, existing.projectId));
    if (visibleToCaller) {
      throw new ForbiddenException(
        "Only the view owner or an administrator can modify this saved view",
      );
    }
    throw new NotFoundException("Saved view not found");
  }

  private async isProjectMember(
    userId: number,
    projectId: string,
  ): Promise<boolean> {
    try {
      const row = await this.projectMembers.findOne({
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

  private async listUserProjectIds(userId: number): Promise<Set<string>> {
    try {
      const rows = await this.projectMembers.find({ where: { userId } });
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

  private async assertSessionReadable(
    user: AuthUser,
    sessionId: string,
  ): Promise<void> {
    const session = await this.sessions.findOne({
      where: { id: sessionId },
      select: { id: true, createdBy: true, assignedToUserId: true },
    });
    if (!session) {
      throw new AppError("AGENT_SESSION_NOT_FOUND", { sessionId });
    }
    assertAgentSessionAccess(user, session, { mode: "read" });
  }

  private async resolveReadableSessionIds(
    user: AuthUser,
    rawIds: readonly string[],
  ): Promise<Set<string>> {
    const unique = [...new Set(rawIds)];
    if (unique.length === 0) return new Set();

    const rows = await this.sessions.find({
      where: { id: In(unique) },
      select: { id: true, createdBy: true, assignedToUserId: true },
    });
    const readable = new Set<string>();
    for (const row of rows) {
      if (canAccessAgentSession(user, row, { mode: "read" })) {
        readable.add(row.id);
      }
    }
    return readable;
  }

  // ─── Persistence & Aggregation Helpers ────────────────────────────────────

  private async updateExistingStepTag(
    existing: AgentStepTag,
    nextColor: string,
    nextNote: string | null,
  ): Promise<AgentStepTag> {
    await this.stepTags.update(
      { id: existing.id, userId: existing.userId },
      { color: nextColor, note: nextNote },
    );
    const reloaded = await this.stepTags.findOne({
      where: { id: existing.id },
    });
    return (
      reloaded ?? {
        ...existing,
        color: nextColor,
        note: nextNote,
      }
    );
  }

  private buildTagCatalog(
    rows: readonly AgentStepTag[],
  ): StepTagCatalogEntryDto[] {
    const counts = new Map<string, number>();
    for (const row of rows) {
      counts.set(row.tag, (counts.get(row.tag) ?? 0) + 1);
    }
    return [...counts.entries()]
      .sort(([tagA, countA], [tagB, countB]) => {
        if (countB !== countA) return countB - countA;
        return tagA.localeCompare(tagB);
      })
      .map(([tag, count]) => ({ tag, count }));
  }

  // ─── Input Validation & Sanitization ──────────────────────────────────────

  private assertValidSurface(raw: unknown): SavedViewSurface {
    if (
      typeof raw !== "string" ||
      !(SAVED_VIEW_SURFACES as readonly string[]).includes(raw)
    ) {
      throw new BadRequestException(
        `surface must be one of: ${SAVED_VIEW_SURFACES.join(", ")}`,
      );
    }
    return raw as SavedViewSurface;
  }

  private assertValidScope(raw: unknown): SavedViewScope {
    if (
      typeof raw !== "string" ||
      !(SAVED_VIEW_SCOPES as readonly string[]).includes(raw)
    ) {
      throw new BadRequestException(
        `scope must be one of: ${SAVED_VIEW_SCOPES.join(", ")}`,
      );
    }
    return raw as SavedViewScope;
  }

  private sanitizeViewName(raw: unknown): string {
    if (typeof raw !== "string") {
      throw new BadRequestException("name must be a non-empty string");
    }
    const stripped = raw.replace(CONTROL_CHARS_GLOBAL_RE, " ").trim();
    const scrubbed = sanitizeSecrets(stripped, {
      maxLength: MAX_SAVED_VIEW_NAME_LENGTH,
    }).trim();
    if (!scrubbed || scrubbed.length > MAX_SAVED_VIEW_NAME_LENGTH) {
      throw new BadRequestException(
        `name must be a non-empty string up to ${MAX_SAVED_VIEW_NAME_LENGTH} characters`,
      );
    }
    return scrubbed;
  }

  private sanitizeViewIcon(raw: unknown): string | null {
    if (raw === undefined || raw === null) return null;
    if (typeof raw !== "string") {
      throw new BadRequestException("icon must be a string or null");
    }
    const trimmed = raw.trim();
    if (!trimmed) return null;
    if (
      CONTROL_CHARS_RE.test(trimmed) ||
      UNSAFE_ICON_CHARS_RE.test(trimmed) ||
      trimmed.length > MAX_SAVED_VIEW_ICON_LENGTH
    ) {
      throw new BadRequestException(
        `icon must be at most ${MAX_SAVED_VIEW_ICON_LENGTH} safe characters`,
      );
    }
    return trimmed;
  }

  private normalizeOptionalProjectId(raw: unknown): string | null {
    if (raw === undefined || raw === null || raw === "") return null;
    return this.requireUuid(raw, "projectId");
  }

  private requireUuid(raw: unknown, fieldName: string): string {
    if (typeof raw !== "string" || !isUuidShape(raw.trim())) {
      throw new BadRequestException(`${fieldName} must be a valid UUID`);
    }
    return raw.trim();
  }

  private requireBoolean(raw: unknown, fieldName: string): boolean {
    if (typeof raw !== "boolean") {
      throw new BadRequestException(`${fieldName} must be a boolean`);
    }
    return raw;
  }

  private normalizeSortOrder(raw: unknown): number {
    if (
      typeof raw !== "number" ||
      !Number.isInteger(raw) ||
      raw < MIN_SAVED_VIEW_SORT_ORDER ||
      raw > MAX_SAVED_VIEW_SORT_ORDER
    ) {
      throw new BadRequestException(
        `sortOrder must be an integer between ${MIN_SAVED_VIEW_SORT_ORDER} and ${MAX_SAVED_VIEW_SORT_ORDER}`,
      );
    }
    return raw;
  }

  private assertValidStepSeq(raw: unknown): number {
    if (typeof raw !== "number" || !Number.isSafeInteger(raw) || raw < 1) {
      throw new BadRequestException("stepSeq must be a positive integer");
    }
    return raw;
  }

  private normalizeStepTag(raw: unknown): string {
    if (typeof raw !== "string") {
      throw new BadRequestException("tag must be a non-empty string");
    }
    const trimmed = raw.trim();
    if (!trimmed || CONTROL_CHARS_RE.test(trimmed)) {
      throw new BadRequestException(
        "tag must be a non-empty string without control characters",
      );
    }
    const scrubbed = sanitizeSecrets(trimmed, {
      maxLength: MAX_STEP_TAG_LENGTH,
    }).trim();
    if (!scrubbed || scrubbed.length > MAX_STEP_TAG_LENGTH) {
      throw new BadRequestException(
        `tag length must be between 1 and ${MAX_STEP_TAG_LENGTH} characters`,
      );
    }
    return scrubbed;
  }

  private normalizeStepTagColor(raw: unknown): string {
    if (typeof raw !== "string") {
      throw new BadRequestException("color must be a string");
    }
    const trimmed = raw.trim();
    if (
      !trimmed ||
      trimmed.length > MAX_STEP_TAG_COLOR_LENGTH ||
      !SAFE_COLOR_RE.test(trimmed)
    ) {
      throw new BadRequestException(
        `color must match ${SAFE_COLOR_RE.source} (1..${MAX_STEP_TAG_COLOR_LENGTH} chars)`,
      );
    }
    return trimmed;
  }

  private normalizeStepTagNote(raw: unknown): string | null {
    if (raw === undefined || raw === null) return null;
    if (typeof raw !== "string") {
      throw new BadRequestException("note must be a string or null");
    }
    if (UNSAFE_NOTE_CONTROL_RE.test(raw)) {
      throw new BadRequestException(
        "note contains unsupported control characters",
      );
    }
    const trimmed = raw.trim();
    if (!trimmed) return null;
    const scrubbed = sanitizeSecrets(trimmed, {
      maxLength: MAX_STEP_TAG_NOTE_LENGTH,
    }).trim();
    if (!scrubbed) return null;
    return scrubbed.slice(0, MAX_STEP_TAG_NOTE_LENGTH);
  }

  private normalizeSearchLimit(raw: unknown): number {
    if (raw === undefined || raw === null) {
      return DEFAULT_STEP_TAG_SEARCH_LIMIT;
    }
    if (
      typeof raw !== "number" ||
      !Number.isInteger(raw) ||
      raw < 1 ||
      raw > MAX_STEP_TAG_SEARCH_LIMIT
    ) {
      throw new BadRequestException(
        `limit must be an integer between 1 and ${MAX_STEP_TAG_SEARCH_LIMIT}`,
      );
    }
    return raw;
  }

  // ─── View Mappers & Audit ─────────────────────────────────────────────────

  private toSavedViewDto(row: SavedFilterView): SavedFilterViewDto {
    return {
      id: row.id,
      ownerUserId: row.ownerUserId,
      projectId: row.projectId ?? null,
      scope: row.scope,
      surface: row.surface,
      name: row.name,
      icon: row.icon ?? null,
      filtersJson: isPlainRecord(row.filtersJson) ? { ...row.filtersJson } : {},
      sortJson: isPlainRecord(row.sortJson) ? { ...row.sortJson } : null,
      pinned: Boolean(row.pinned),
      sortOrder: row.sortOrder ?? 0,
      createdAt: toIsoString(row.createdAt),
      updatedAt: toIsoString(row.updatedAt),
    };
  }

  private toStepTagDto(row: AgentStepTag): AgentStepTagDto {
    return {
      id: row.id,
      sessionId: row.sessionId,
      stepSeq: row.stepSeq,
      userId: row.userId,
      tag: row.tag,
      color: row.color || DEFAULT_STEP_TAG_COLOR,
      note: row.note ?? null,
      createdAt: toIsoString(row.createdAt),
    };
  }

  private async writeAuditFailOpen(
    resource: string,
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
        resource,
        resourceId,
        detail,
        result: "success",
      });
    } catch (err: unknown) {
      const safeErr = sanitizeSecrets(
        err instanceof Error ? err.message : String(err),
        { maxLength: 200 },
      );
      this.logger.warn(
        `Audit log write failed on ${action} (${resourceId}): ${safeErr}`,
      );
    }
  }
}
