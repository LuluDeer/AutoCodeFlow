// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1220 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { EntityManager, In, Repository } from "typeorm";

import { AppError } from "../../common/errors/app-error";
import { recordOwnershipAssertion } from "../../common/guards/ownership-assertion.store";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { AgentSession } from "../agent/entities/agent-session.entity";
import {
  assertAgentSessionOperate,
  canAccessAgentSession,
  resolveViewerUserId,
} from "../agent/runtime/agent-session-ownership";
import { AuditService } from "../audit/audit.service";
import { KbDocService } from "../knowledge-base/kb-doc.service";
import {
  SESSION_WORKSPACE_MAX_CHANGE_NOTE_LENGTH,
  SESSION_WORKSPACE_MAX_CONTENT_LENGTH,
  SESSION_WORKSPACE_MAX_ITEMS_PER_SESSION,
  SESSION_WORKSPACE_MAX_LANGUAGE_LENGTH,
  SESSION_WORKSPACE_MAX_PROMOTED_RECORDS,
  SESSION_WORKSPACE_MAX_REVISIONS,
  SESSION_WORKSPACE_MAX_SUMMARY_LENGTH,
  SESSION_WORKSPACE_MAX_TAG_LENGTH,
  SESSION_WORKSPACE_MAX_TAGS,
  SESSION_WORKSPACE_MAX_TITLE_LENGTH,
  type CreateSessionWorkspaceItemDto,
  type DeleteSessionWorkspaceItemResponseDto,
  type DiffSessionWorkspaceItemQueryDto,
  type ListSessionWorkspaceItemsQueryDto,
  type PinSessionWorkspaceItemDto,
  type PromoteSessionWorkspaceItemDto,
  type ReorderSessionWorkspaceItemsDto,
  type RestoreSessionWorkspaceItemDto,
  type SessionWorkspaceDiffResponseDto,
  type SessionWorkspaceItemDetailDto,
  type SessionWorkspaceItemListResponseDto,
  type SessionWorkspaceItemViewDto,
  type SessionWorkspacePromoteResponseDto,
  type UpdateSessionWorkspaceItemDto,
} from "./dto/session-workspace.dto";
import {
  SESSION_WORKSPACE_ARTIFACT_TYPES,
  SessionWorkspaceItem,
  type SessionWorkspaceArtifactType,
  type WorkspaceArtifactMetadata,
  type WorkspaceArtifactRevision,
  type WorkspacePromotedAssetRecord,
} from "./entities/session-workspace-item.entity";
import {
  computeUnifiedLineDiff,
  extractWorkspaceArtifactMetadata,
  sha256Hex,
  splitContentLines,
} from "./session-workspace-diff.util";
import {
  buildKbDocPromotePayload,
  buildPromoteProvenance,
  buildSopDraftPromotePayload,
  buildTaskDraftPromotePayload,
  type PromoteSessionContext,
} from "./session-workspace-promote.util";
import { workspaceError } from "./session-workspace.errors";

/** `@WriteGuard` 资源域名称（与控制器声明逐字一致）。 */
export const SESSION_WORKSPACE_WRITE_GUARD_RESOURCE = "session_workspace";

const SAFE_LANGUAGE_RE = /^[a-zA-Z0-9_+#.-]{1,48}$/;
const INLINE_CONTROL_RE = /[\u0000-\u001f\u007f]/;
const NUL_CHAR_RE = /\u0000/;

function hasTransactionalManager(
  repo: Repository<SessionWorkspaceItem>,
): repo is Repository<SessionWorkspaceItem> & { manager: EntityManager } {
  const manager = (repo as { manager?: EntityManager }).manager;
  return (
    !!manager &&
    typeof (manager as { transaction?: unknown }).transaction === "function" &&
    typeof (manager as { getRepository?: unknown }).getRepository === "function"
  );
}

function toIsoString(value: Date | string | null | undefined): string {
  if (!value) return new Date(0).toISOString();
  if (value instanceof Date) return value.toISOString();
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? String(value) : new Date(parsed).toISOString();
}

function timestampOf(value: Date | string | null | undefined): number {
  if (!value) return 0;
  if (value instanceof Date) return value.getTime();
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? 0 : parsed;
}

function compareWorkspaceItems(
  a: SessionWorkspaceItem,
  b: SessionWorkspaceItem,
): number {
  if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
  if (a.pinOrder !== b.pinOrder) return a.pinOrder - b.pinOrder;
  if (a.pinned && b.pinned) {
    const pinDiff = timestampOf(b.pinnedAt) - timestampOf(a.pinnedAt);
    if (pinDiff !== 0) return pinDiff;
  }
  const updDiff = timestampOf(b.updatedAt) - timestampOf(a.updatedAt);
  if (updDiff !== 0) return updDiff;
  return a.id.localeCompare(b.id);
}

function sanitizeStoredTags(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

function sanitizeStoredRevisions(
  raw: unknown,
  fallbackItem: SessionWorkspaceItem,
): WorkspaceArtifactRevision[] {
  const list: WorkspaceArtifactRevision[] = [];
  if (Array.isArray(raw)) {
    for (const entry of raw) {
      if (!entry || typeof entry !== "object") continue;
      const rec = entry as Partial<WorkspaceArtifactRevision>;
      if (
        typeof rec.version !== "number" ||
        !Number.isInteger(rec.version) ||
        rec.version < 1
      ) {
        continue;
      }
      const content = typeof rec.content === "string" ? rec.content : "";
      const artifactType = (
        SESSION_WORKSPACE_ARTIFACT_TYPES as readonly string[]
      ).includes(String(rec.artifactType))
        ? (rec.artifactType as SessionWorkspaceArtifactType)
        : fallbackItem.artifactType;
      list.push({
        version: rec.version,
        title: typeof rec.title === "string" ? rec.title : fallbackItem.title,
        artifactType,
        language: typeof rec.language === "string" ? rec.language : null,
        content,
        summary: typeof rec.summary === "string" ? rec.summary : null,
        contentSha256:
          typeof rec.contentSha256 === "string" && rec.contentSha256.length > 0
            ? rec.contentSha256
            : sha256Hex(content),
        lineCount:
          typeof rec.lineCount === "number" && Number.isFinite(rec.lineCount)
            ? rec.lineCount
            : splitContentLines(content).length,
        charCount:
          typeof rec.charCount === "number" && Number.isFinite(rec.charCount)
            ? rec.charCount
            : content.length,
        changeNote: typeof rec.changeNote === "string" ? rec.changeNote : null,
        restoredFromVersion:
          typeof rec.restoredFromVersion === "number"
            ? rec.restoredFromVersion
            : null,
        createdAt:
          typeof rec.createdAt === "string"
            ? rec.createdAt
            : toIsoString(fallbackItem.updatedAt),
        createdByUserId:
          typeof rec.createdByUserId === "number" ? rec.createdByUserId : null,
        createdByUsername:
          typeof rec.createdByUsername === "string"
            ? rec.createdByUsername
            : null,
      });
    }
  }

  list.sort((a, b) => a.version - b.version);

  // 兜底：若存量或手工种子行没有当前版本快照，按当前行状态补齐只读视图。
  if (!list.some((rev) => rev.version === fallbackItem.version)) {
    list.push({
      version: fallbackItem.version,
      title: fallbackItem.title,
      artifactType: fallbackItem.artifactType,
      language: fallbackItem.language ?? null,
      content: fallbackItem.content,
      summary: fallbackItem.summary ?? null,
      contentSha256: sha256Hex(fallbackItem.content),
      lineCount: splitContentLines(fallbackItem.content).length,
      charCount: fallbackItem.content.length,
      changeNote: null,
      restoredFromVersion: null,
      createdAt: toIsoString(fallbackItem.updatedAt),
      createdByUserId: fallbackItem.updatedByUserId ?? fallbackItem.ownerUserId,
      createdByUsername: null,
    });
    list.sort((a, b) => a.version - b.version);
  }

  return list;
}

function sanitizePromotedAssets(raw: unknown): WorkspacePromotedAssetRecord[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (entry): entry is WorkspacePromotedAssetRecord =>
      Boolean(entry) &&
      typeof entry === "object" &&
      typeof (entry as WorkspacePromotedAssetRecord).target === "string" &&
      typeof (entry as WorkspacePromotedAssetRecord).promotedAt === "string",
  );
}

/**
 * 工作台实时会话画布与置顶产物服务。
 *
 * 安全与隔离口径：
 *  - 读面（list / getOne / diff）复核 `canAccessAgentSession(user, session, { mode: "read" })`，
 *    支持会话原发起人、只读交接接收人及 ADMIN；越权与不存在统一返回 404 `AGENT_SESSION_NOT_FOUND`；
 *  - 写面（create / update / remove / pin / reorder / restore / promote）强制执行
 *    `assertAgentSessionOperate(user, session)`（仅原发起人与 ADMIN，拒交接接收人与他人），
 *    校验通过后立即落 `recordOwnershipAssertion("session_workspace", "write")` 证据，与控制器
 *    `@WriteGuard("session_workspace", { scope: "ownership" })` 闭环咬合；
 *  - 所有单条目操作均按 `{ id: itemId, sessionId }` 联合限定，杜绝跨会话越权读写。
 */
@Injectable()
export class SessionWorkspaceService {
  private readonly logger = new Logger(SessionWorkspaceService.name);

  constructor(
    @InjectRepository(SessionWorkspaceItem)
    private readonly items: Repository<SessionWorkspaceItem>,
    @InjectRepository(AgentSession)
    private readonly sessions: Repository<AgentSession>,
    @Optional()
    private readonly kbDocService: KbDocService | null = null,
    @Optional()
    private readonly audit: AuditService | null = null,
  ) {}

  // ── 读面 ───────────────────────────────────────────────────────────────────

  /** 列出指定会话下的全部画布产物（默认按 pinned DESC, pinOrder ASC, updatedAt DESC 排序）。 */
  async list(
    sessionId: string,
    query: ListSessionWorkspaceItemsQueryDto,
    user: AuthUser,
  ): Promise<SessionWorkspaceItemListResponseDto> {
    await this.loadReadableSession(sessionId, user);

    const rows = await this.items.find({ where: { sessionId } });
    const filterTag =
      typeof query.tag === "string" && query.tag.trim().length > 0
        ? query.tag.trim()
        : null;
    const searchTerm =
      typeof query.search === "string" && query.search.trim().length > 0
        ? query.search.trim().toLowerCase()
        : null;

    const filtered = rows
      .filter((row) => {
        if (
          query.artifactType !== undefined &&
          row.artifactType !== query.artifactType
        ) {
          return false;
        }
        if (query.pinned !== undefined && row.pinned !== query.pinned) {
          return false;
        }
        if (
          filterTag !== null &&
          !sanitizeStoredTags(row.tags).includes(filterTag)
        ) {
          return false;
        }
        if (searchTerm !== null) {
          const hayTitle = row.title.toLowerCase();
          const haySummary = (row.summary ?? "").toLowerCase();
          const hayContent = row.content.toLowerCase();
          if (
            !hayTitle.includes(searchTerm) &&
            !haySummary.includes(searchTerm) &&
            !hayContent.includes(searchTerm)
          ) {
            return false;
          }
        }
        return true;
      })
      .sort(compareWorkspaceItems);

    const includeRevisions = query.includeRevisions === true;
    const pinnedCount = filtered.filter((row) => row.pinned).length;

    return {
      sessionId,
      total: filtered.length,
      pinnedCount,
      items: filtered.map((row) => this.toView(row, includeRevisions)),
    };
  }

  /** 读取单个画布产物完整详情（包含不可变修订历史列表与血缘记录）。 */
  async getOne(
    sessionId: string,
    itemId: string,
    user: AuthUser,
  ): Promise<SessionWorkspaceItemDetailDto> {
    await this.loadReadableSession(sessionId, user);
    const item = await this.findItemOrThrow(sessionId, itemId);
    return this.toDetailView(item);
  }

  /** 计算单个画布产物任意两个历史版本间的行级 unified diff 统计与 hunk。 */
  async diff(
    sessionId: string,
    itemId: string,
    query: DiffSessionWorkspaceItemQueryDto,
    user: AuthUser,
  ): Promise<SessionWorkspaceDiffResponseDto> {
    await this.loadReadableSession(sessionId, user);
    const item = await this.findItemOrThrow(sessionId, itemId);
    const revisions = sanitizeStoredRevisions(item.revisionsJson, item);

    const toVersion = query.to ?? item.version;
    const toRev = revisions.find((r) => r.version === toVersion);
    if (!toRev) {
      throw workspaceError("SESSION_WORKSPACE_VERSION_NOT_FOUND", {
        version: toVersion,
      });
    }

    let fromVersion: number;
    if (query.from !== undefined) {
      fromVersion = query.from;
    } else {
      const priorRevs = revisions.filter((r) => r.version < toVersion);
      fromVersion =
        priorRevs.length > 0
          ? priorRevs[priorRevs.length - 1].version
          : toVersion;
    }

    const fromRev = revisions.find((r) => r.version === fromVersion);
    if (!fromRev) {
      throw workspaceError("SESSION_WORKSPACE_VERSION_NOT_FOUND", {
        version: fromVersion,
      });
    }

    const computed = computeUnifiedLineDiff(fromRev.content, toRev.content, {
      fromLabel: `v${fromRev.version} (${fromRev.title})`,
      toLabel: `v${toRev.version} (${toRev.title})`,
      contextLines: query.contextLines,
    });

    return {
      itemId: item.id,
      sessionId: item.sessionId,
      fromVersion: fromRev.version,
      toVersion: toRev.version,
      fromTitle: fromRev.title,
      toTitle: toRev.title,
      titleChanged: fromRev.title !== toRev.title,
      fromArtifactType: fromRev.artifactType,
      toArtifactType: toRev.artifactType,
      artifactTypeChanged: fromRev.artifactType !== toRev.artifactType,
      fromCreatedAt: fromRev.createdAt,
      toCreatedAt: toRev.createdAt,
      stats: computed.stats,
      hunks: computed.hunks,
      unifiedDiff: computed.unifiedDiff,
    };
  }

  // ── 写面 ───────────────────────────────────────────────────────────────────

  /** 在会话画布中新建一个版本化产物（初始版本 v1 + 不可变快照）。 */
  async create(
    sessionId: string,
    dto: CreateSessionWorkspaceItemDto,
    user: AuthUser,
  ): Promise<SessionWorkspaceItemDetailDto> {
    const actorId = this.requireUserId(user);
    await this.loadWritableSession(sessionId, user);

    const existingCount = await this.items.count({ where: { sessionId } });
    if (existingCount >= SESSION_WORKSPACE_MAX_ITEMS_PER_SESSION) {
      throw workspaceError("SESSION_WORKSPACE_LIMIT_EXCEEDED", {
        limit: SESSION_WORKSPACE_MAX_ITEMS_PER_SESSION,
      });
    }

    const title = this.normalizeTitle(dto.title);
    const artifactType = this.normalizeArtifactType(
      dto.artifactType ?? "markdown",
    );
    const language = this.normalizeLanguage(dto.language ?? null);
    const content = this.normalizeContent(dto.content);
    const summary = this.normalizeSummary(dto.summary ?? null);
    const tags = this.normalizeTags(dto.tags ?? []);
    const sourceStepSeq = this.normalizeSourceStepSeq(
      dto.sourceStepSeq ?? null,
    );
    const changeNote = this.normalizeChangeNote(dto.changeNote ?? null);
    const pinned = dto.pinned === true;
    const pinOrder = dto.pinOrder ?? 0;
    const now = new Date();

    const metadata = extractWorkspaceArtifactMetadata(artifactType, content);
    const initialRevision = this.buildRevisionSnapshot({
      version: 1,
      title,
      artifactType,
      language,
      content,
      summary,
      metadata,
      changeNote,
      restoredFromVersion: null,
      createdAt: now.toISOString(),
      user,
      actorId,
    });

    const entity = this.items.create({
      sessionId,
      ownerUserId: actorId,
      title,
      artifactType,
      language,
      content,
      summary,
      tags,
      sourceStepSeq,
      pinned,
      pinOrder,
      pinnedAt: pinned ? now : null,
      version: 1,
      revisionsJson: [initialRevision],
      promotedAssetsJson: [],
      metadataJson: metadata,
      updatedByUserId: actorId,
    });

    const saved = await this.items.save(entity);

    await this.writeAudit(user, "session_workspace_item.create", saved.id, {
      sessionId,
      artifactType: saved.artifactType,
      pinned: saved.pinned,
      version: saved.version,
      charCount: saved.content.length,
    });

    return this.toDetailView(saved);
  }

  /** 更新画布产物：版本号 +1 并追加不可变快照（最多保留最近 20 版）。 */
  async update(
    sessionId: string,
    itemId: string,
    dto: UpdateSessionWorkspaceItemDto,
    user: AuthUser,
  ): Promise<SessionWorkspaceItemDetailDto> {
    const actorId = this.requireUserId(user);
    await this.loadWritableSession(sessionId, user);
    const existing = await this.findItemOrThrow(sessionId, itemId);

    if (
      dto.expectedVersion !== undefined &&
      dto.expectedVersion !== existing.version
    ) {
      throw workspaceError("SESSION_WORKSPACE_VERSION_CONFLICT", {
        currentVersion: existing.version,
        expectedVersion: dto.expectedVersion,
      });
    }

    const nextTitle =
      dto.title !== undefined ? this.normalizeTitle(dto.title) : existing.title;
    const nextType =
      dto.artifactType !== undefined
        ? this.normalizeArtifactType(dto.artifactType)
        : existing.artifactType;
    const nextLanguage =
      dto.language !== undefined
        ? this.normalizeLanguage(dto.language)
        : existing.language;
    const nextContent =
      dto.content !== undefined
        ? this.normalizeContent(dto.content)
        : existing.content;
    const nextSummary =
      dto.summary !== undefined
        ? this.normalizeSummary(dto.summary)
        : existing.summary;
    const nextTags =
      dto.tags !== undefined
        ? this.normalizeTags(dto.tags)
        : sanitizeStoredTags(existing.tags);
    const nextSourceStepSeq =
      dto.sourceStepSeq !== undefined
        ? this.normalizeSourceStepSeq(dto.sourceStepSeq)
        : existing.sourceStepSeq;
    const nextPinned = dto.pinned !== undefined ? dto.pinned : existing.pinned;
    const nextPinOrder =
      dto.pinOrder !== undefined ? dto.pinOrder : existing.pinOrder;
    const changeNote = this.normalizeChangeNote(dto.changeNote ?? null);

    const now = new Date();
    const nextPinnedAt = nextPinned
      ? existing.pinned && existing.pinnedAt
        ? existing.pinnedAt
        : now
      : null;

    const prevVersion = existing.version;
    const nextVersion = prevVersion + 1;
    const nextMetadata = extractWorkspaceArtifactMetadata(
      nextType,
      nextContent,
    );
    const priorRevisions = sanitizeStoredRevisions(
      existing.revisionsJson,
      existing,
    );
    const newSnapshot = this.buildRevisionSnapshot({
      version: nextVersion,
      title: nextTitle,
      artifactType: nextType,
      language: nextLanguage,
      content: nextContent,
      summary: nextSummary,
      metadata: nextMetadata,
      changeNote,
      restoredFromVersion: null,
      createdAt: now.toISOString(),
      user,
      actorId,
    });
    const nextRevisions = [...priorRevisions, newSnapshot].slice(
      -SESSION_WORKSPACE_MAX_REVISIONS,
    );

    const saved = await this.atomicUpdateVersionedItem(
      existing,
      sessionId,
      prevVersion,
      {
        title: nextTitle,
        artifactType: nextType,
        language: nextLanguage,
        content: nextContent,
        summary: nextSummary,
        tags: nextTags,
        sourceStepSeq: nextSourceStepSeq,
        pinned: nextPinned,
        pinOrder: nextPinOrder,
        pinnedAt: nextPinnedAt,
        version: nextVersion,
        revisionsJson: nextRevisions,
        metadataJson: nextMetadata,
        updatedByUserId: actorId,
        updatedAt: now,
      },
      dto.expectedVersion ?? prevVersion,
    );

    await this.writeAudit(user, "session_workspace_item.update", saved.id, {
      sessionId,
      version: saved.version,
      artifactType: saved.artifactType,
      revisionCount: nextRevisions.length,
      charCount: saved.content.length,
    });

    return this.toDetailView(saved);
  }

  /** 删除单个画布产物。 */
  async remove(
    sessionId: string,
    itemId: string,
    user: AuthUser,
  ): Promise<DeleteSessionWorkspaceItemResponseDto> {
    this.requireUserId(user);
    await this.loadWritableSession(sessionId, user);
    const existing = await this.findItemOrThrow(sessionId, itemId);

    await this.items.delete({ id: existing.id, sessionId });

    await this.writeAudit(user, "session_workspace_item.delete", existing.id, {
      sessionId,
      title: existing.title,
      version: existing.version,
    });

    return {
      deleted: true,
      id: existing.id,
      sessionId,
    };
  }

  /** 置顶 / 取消置顶或调整单个产物的排序权重（不递增正文版本号）。 */
  async pin(
    sessionId: string,
    itemId: string,
    dto: PinSessionWorkspaceItemDto,
    user: AuthUser,
  ): Promise<SessionWorkspaceItemDetailDto> {
    const actorId = this.requireUserId(user);
    await this.loadWritableSession(sessionId, user);

    if (dto.pinned === undefined && dto.pinOrder === undefined) {
      throw workspaceError("SESSION_WORKSPACE_INVALID_INPUT", {
        reason: "must specify pinned or pinOrder",
      });
    }

    const existing = await this.findItemOrThrow(sessionId, itemId);
    const now = new Date();
    const nextPinned = dto.pinned !== undefined ? dto.pinned : existing.pinned;
    const nextPinOrder =
      dto.pinOrder !== undefined ? dto.pinOrder : existing.pinOrder;
    const nextPinnedAt = nextPinned
      ? existing.pinned && existing.pinnedAt
        ? existing.pinnedAt
        : now
      : null;

    existing.pinned = nextPinned;
    existing.pinOrder = nextPinOrder;
    existing.pinnedAt = nextPinnedAt;
    existing.updatedByUserId = actorId;

    const saved = await this.items.save(existing);

    await this.writeAudit(user, "session_workspace_item.pin", saved.id, {
      sessionId,
      pinned: saved.pinned,
      pinOrder: saved.pinOrder,
    });

    return this.toDetailView(saved);
  }

  /** 按给定 UUID 顺序批量更新会话画布产物的 pinOrder（不递增正文版本号）。 */
  async reorder(
    sessionId: string,
    dto: ReorderSessionWorkspaceItemsDto,
    user: AuthUser,
  ): Promise<SessionWorkspaceItemListResponseDto> {
    const actorId = this.requireUserId(user);
    await this.loadWritableSession(sessionId, user);

    const uniqueIds = new Set(dto.itemIds);
    if (uniqueIds.size !== dto.itemIds.length) {
      throw workspaceError("SESSION_WORKSPACE_INVALID_INPUT", {
        reason: "itemIds contains duplicate entries",
      });
    }

    const applyReorder = async (repo: Repository<SessionWorkspaceItem>) => {
      const targetRows = await repo.find({
        where: { sessionId, id: In(dto.itemIds) },
      });
      if (targetRows.length !== dto.itemIds.length) {
        throw workspaceError("SESSION_WORKSPACE_ITEM_NOT_FOUND", {
          sessionId,
        });
      }
      const byId = new Map(targetRows.map((row) => [row.id, row]));
      for (let index = 0; index < dto.itemIds.length; index += 1) {
        const row = byId.get(dto.itemIds[index])!;
        row.pinOrder = index;
        row.updatedByUserId = actorId;
        await repo.save(row);
      }
    };

    if (hasTransactionalManager(this.items)) {
      await this.items.manager.transaction(async (em) =>
        applyReorder(em.getRepository(SessionWorkspaceItem)),
      );
    } else {
      await applyReorder(this.items);
    }

    await this.writeAudit(user, "session_workspace_item.reorder", sessionId, {
      sessionId,
      reorderedCount: dto.itemIds.length,
    });

    return this.list(sessionId, {}, user);
  }

  /** 恢复到任意保留的历史版本（生成新的 vN+1 快照并记录 restoredFromVersion，不覆盖历史）。 */
  async restore(
    sessionId: string,
    itemId: string,
    targetVersion: number,
    dto: RestoreSessionWorkspaceItemDto,
    user: AuthUser,
  ): Promise<SessionWorkspaceItemDetailDto> {
    const actorId = this.requireUserId(user);
    await this.loadWritableSession(sessionId, user);

    if (!Number.isInteger(targetVersion) || targetVersion < 1) {
      throw workspaceError("SESSION_WORKSPACE_INVALID_INPUT", {
        reason: "version must be a positive integer",
      });
    }

    const existing = await this.findItemOrThrow(sessionId, itemId);
    const priorRevisions = sanitizeStoredRevisions(
      existing.revisionsJson,
      existing,
    );
    const targetRev = priorRevisions.find((r) => r.version === targetVersion);
    if (!targetRev) {
      throw workspaceError("SESSION_WORKSPACE_VERSION_NOT_FOUND", {
        version: targetVersion,
      });
    }

    const now = new Date();
    const prevVersion = existing.version;
    const nextVersion = prevVersion + 1;
    const nextMetadata = extractWorkspaceArtifactMetadata(
      targetRev.artifactType,
      targetRev.content,
    );
    const changeNote =
      this.normalizeChangeNote(dto?.changeNote ?? null) ??
      `Restored from v${targetVersion}`;

    const restoredSnapshot = this.buildRevisionSnapshot({
      version: nextVersion,
      title: targetRev.title,
      artifactType: targetRev.artifactType,
      language: targetRev.language,
      content: targetRev.content,
      summary: targetRev.summary,
      metadata: nextMetadata,
      changeNote,
      restoredFromVersion: targetVersion,
      createdAt: now.toISOString(),
      user,
      actorId,
    });

    const nextRevisions = [...priorRevisions, restoredSnapshot].slice(
      -SESSION_WORKSPACE_MAX_REVISIONS,
    );

    const saved = await this.atomicUpdateVersionedItem(
      existing,
      sessionId,
      prevVersion,
      {
        title: targetRev.title,
        artifactType: targetRev.artifactType,
        language: targetRev.language,
        content: targetRev.content,
        summary: targetRev.summary,
        version: nextVersion,
        revisionsJson: nextRevisions,
        metadataJson: nextMetadata,
        updatedByUserId: actorId,
        updatedAt: now,
      },
      prevVersion,
    );

    await this.writeAudit(user, "session_workspace_item.restore", saved.id, {
      sessionId,
      restoredFromVersion: targetVersion,
      newVersion: saved.version,
    });

    return this.toDetailView(saved);
  }

  /**
   * 将画布产物沉淀为企业资产：
   *  - `kb_doc`：`dryRun=false`（默认）直接调用 `KbDocService.create` 写入知识库文档并记录血缘；
   *    `dryRun=true` 返回可直接提交的 `CreateKbDocDto` 载荷；
   *  - `sop_draft`：生成符合 `POST /api/sops`（`DraftSopDto`）的草稿预填载荷并携带来源血缘；
   *  - `task_draft`：生成符合 `POST /api/tasks`（`CreateTaskDto`，默认 paused + manual）的预填载荷与血缘。
   */
  async promote(
    sessionId: string,
    itemId: string,
    dto: PromoteSessionWorkspaceItemDto,
    user: AuthUser,
  ): Promise<SessionWorkspacePromoteResponseDto> {
    const actorId = this.requireUserId(user);
    const session = await this.loadWritableSession(sessionId, user);
    const item = await this.findItemOrThrow(sessionId, itemId);

    const promotedAt = new Date().toISOString();
    const provenance = buildPromoteProvenance(item, session, user, promotedAt);
    const dryRun = dto.dryRun === true;

    if (dto.target === "kb_doc") {
      if (dto.visibility === "project" && !dto.projectId) {
        throw workspaceError("SESSION_WORKSPACE_INVALID_INPUT", {
          reason: "projectId is required when visibility=project",
        });
      }

      const kbPayload = buildKbDocPromotePayload(item, dto, provenance);

      if (dryRun) {
        return {
          target: "kb_doc",
          mode: "prefill",
          created: false,
          assetId: null,
          assetUrl: null,
          targetEndpoint: "POST /api/kb-docs",
          provenance,
          payload: kbPayload as unknown as Record<string, unknown>,
          createdAsset: null,
        };
      }

      if (!this.kbDocService) {
        throw new AppError("DEPENDENCY_UNAVAILABLE");
      }

      const createdDoc = await this.kbDocService.create(kbPayload, {
        id: actorId,
        username: user.username,
        role: user.role,
      });

      const assetUrl = `/knowledge-base?docId=${encodeURIComponent(createdDoc.id)}`;
      await this.appendPromotedRecord(item, actorId, {
        target: "kb_doc",
        mode: "created",
        assetId: createdDoc.id,
        assetUrl,
        title: createdDoc.title,
        sourceVersion: item.version,
        promotedAt,
        promotedByUserId: actorId,
        promotedByUsername: provenance.promotedByUsername,
      });

      await this.writeAudit(user, "session_workspace_item.promote", item.id, {
        sessionId,
        target: "kb_doc",
        mode: "created",
        assetId: createdDoc.id,
        sourceVersion: item.version,
      });

      return {
        target: "kb_doc",
        mode: "created",
        created: true,
        assetId: createdDoc.id,
        assetUrl,
        targetEndpoint: "POST /api/kb-docs",
        provenance,
        payload: kbPayload as unknown as Record<string, unknown>,
        createdAsset: {
          id: createdDoc.id,
          title: createdDoc.title,
          folder: createdDoc.folder,
          visibility: createdDoc.visibility,
          sensitivity: createdDoc.sensitivity,
          version: createdDoc.version,
        },
      };
    }

    if (dto.target === "sop_draft") {
      const sopPayload = buildSopDraftPromotePayload(item, dto, provenance);
      if (!dryRun) {
        await this.appendPromotedRecord(item, actorId, {
          target: "sop_draft",
          mode: "prefill",
          assetId: null,
          assetUrl: "/sops",
          title: String(sopPayload.title ?? item.title),
          sourceVersion: item.version,
          promotedAt,
          promotedByUserId: actorId,
          promotedByUsername: provenance.promotedByUsername,
        });
        await this.writeAudit(user, "session_workspace_item.promote", item.id, {
          sessionId,
          target: "sop_draft",
          mode: "prefill",
          sourceVersion: item.version,
        });
      }
      return {
        target: "sop_draft",
        mode: "prefill",
        created: false,
        assetId: null,
        assetUrl: "/sops",
        targetEndpoint: "POST /api/sops",
        provenance,
        payload: sopPayload,
        createdAsset: null,
      };
    }

    // task_draft
    const taskPayload = buildTaskDraftPromotePayload(item, dto, provenance);
    if (!dryRun) {
      await this.appendPromotedRecord(item, actorId, {
        target: "task_draft",
        mode: "prefill",
        assetId: null,
        assetUrl: "/tasks/new",
        title: String(taskPayload.name ?? item.title),
        sourceVersion: item.version,
        promotedAt,
        promotedByUserId: actorId,
        promotedByUsername: provenance.promotedByUsername,
      });
      await this.writeAudit(user, "session_workspace_item.promote", item.id, {
        sessionId,
        target: "task_draft",
        mode: "prefill",
        sourceVersion: item.version,
      });
    }
    return {
      target: "task_draft",
      mode: "prefill",
      created: false,
      assetId: null,
      assetUrl: "/tasks/new",
      targetEndpoint: "POST /api/tasks",
      provenance,
      payload: taskPayload,
      createdAsset: null,
    };
  }

  // ── 会话归属与实体查询 ─────────────────────────────────────────────────────

  private requireUserId(user: AuthUser | null | undefined): number {
    const userId = resolveViewerUserId(user);
    if (userId === null) {
      throw new AppError("INVALID_CREDENTIALS");
    }
    return userId;
  }

  private async loadReadableSession(
    sessionId: string,
    user: AuthUser,
  ): Promise<PromoteSessionContext> {
    const session = await this.sessions.findOne({
      where: { id: sessionId },
      select: {
        id: true,
        title: true,
        kind: true,
        createdBy: true,
        assignedToUserId: true,
      },
    });
    if (!session || !canAccessAgentSession(user, session, { mode: "read" })) {
      throw new AppError("AGENT_SESSION_NOT_FOUND", { sessionId });
    }
    return { id: session.id, title: session.title, kind: session.kind };
  }

  private async loadWritableSession(
    sessionId: string,
    user: AuthUser,
  ): Promise<PromoteSessionContext> {
    const session = await this.sessions.findOne({
      where: { id: sessionId },
      select: {
        id: true,
        title: true,
        kind: true,
        createdBy: true,
        assignedToUserId: true,
      },
    });
    if (!session) {
      throw new AppError("AGENT_SESSION_NOT_FOUND", { sessionId });
    }
    // 严格写面归属校验：仅会话发起人或 ADMIN 可写，交接接收人与他人同形 404。
    assertAgentSessionOperate(user, session);
    // 静态/运行时写守卫证据落点（与控制器 @WriteGuard("session_workspace", { scope: "ownership" }) 对齐）。
    recordOwnershipAssertion("session_workspace", "write");
    return { id: session.id, title: session.title, kind: session.kind };
  }

  private async findItemOrThrow(
    sessionId: string,
    itemId: string,
  ): Promise<SessionWorkspaceItem> {
    const item = await this.items.findOne({
      where: { id: itemId, sessionId },
    });
    if (!item) {
      throw workspaceError("SESSION_WORKSPACE_ITEM_NOT_FOUND", {
        itemId,
        sessionId,
      });
    }
    return item;
  }

  private async appendPromotedRecord(
    item: SessionWorkspaceItem,
    actorId: number,
    record: WorkspacePromotedAssetRecord,
  ): Promise<void> {
    const existing = sanitizePromotedAssets(item.promotedAssetsJson);
    item.promotedAssetsJson = [...existing, record].slice(
      -SESSION_WORKSPACE_MAX_PROMOTED_RECORDS,
    );
    item.updatedByUserId = actorId;
    await this.items.save(item);
  }

  // ── 归一化与输入校验 ───────────────────────────────────────────────────────

  private normalizeTitle(raw: string): string {
    if (typeof raw !== "string") {
      throw workspaceError("SESSION_WORKSPACE_INVALID_INPUT", {
        reason: "title must be a string",
      });
    }
    if (INLINE_CONTROL_RE.test(raw)) {
      throw workspaceError("SESSION_WORKSPACE_INVALID_INPUT", {
        reason: "title must not contain control characters",
      });
    }
    const trimmed = raw.trim();
    if (!trimmed || trimmed.length > SESSION_WORKSPACE_MAX_TITLE_LENGTH) {
      throw workspaceError("SESSION_WORKSPACE_INVALID_INPUT", {
        reason: `title length must be 1..${SESSION_WORKSPACE_MAX_TITLE_LENGTH}`,
      });
    }
    return trimmed;
  }

  private normalizeArtifactType(raw: string): SessionWorkspaceArtifactType {
    if (
      !(SESSION_WORKSPACE_ARTIFACT_TYPES as readonly string[]).includes(raw)
    ) {
      throw workspaceError("SESSION_WORKSPACE_INVALID_INPUT", {
        reason: `unsupported artifactType: ${raw}`,
      });
    }
    return raw as SessionWorkspaceArtifactType;
  }

  private normalizeLanguage(raw: string | null): string | null {
    if (raw === null || raw === undefined) return null;
    if (typeof raw !== "string") {
      throw workspaceError("SESSION_WORKSPACE_INVALID_INPUT", {
        reason: "language must be a string",
      });
    }
    const trimmed = raw.trim().toLowerCase();
    if (!trimmed) return null;
    if (
      trimmed.length > SESSION_WORKSPACE_MAX_LANGUAGE_LENGTH ||
      !SAFE_LANGUAGE_RE.test(trimmed)
    ) {
      throw workspaceError("SESSION_WORKSPACE_INVALID_INPUT", {
        reason: "language contains invalid characters or exceeds 48 chars",
      });
    }
    return trimmed;
  }

  private normalizeContent(raw: string): string {
    if (typeof raw !== "string") {
      throw workspaceError("SESSION_WORKSPACE_INVALID_INPUT", {
        reason: "content must be a string",
      });
    }
    if (NUL_CHAR_RE.test(raw)) {
      throw workspaceError("SESSION_WORKSPACE_INVALID_INPUT", {
        reason: "content must not contain NUL bytes",
      });
    }
    if (raw.length > SESSION_WORKSPACE_MAX_CONTENT_LENGTH) {
      throw workspaceError("SESSION_WORKSPACE_INVALID_INPUT", {
        reason: `content exceeds ${SESSION_WORKSPACE_MAX_CONTENT_LENGTH} characters`,
      });
    }
    return raw;
  }

  private normalizeSummary(raw: string | null): string | null {
    if (raw === null || raw === undefined) return null;
    if (typeof raw !== "string") {
      throw workspaceError("SESSION_WORKSPACE_INVALID_INPUT", {
        reason: "summary must be a string",
      });
    }
    if (NUL_CHAR_RE.test(raw)) {
      throw workspaceError("SESSION_WORKSPACE_INVALID_INPUT", {
        reason: "summary must not contain NUL bytes",
      });
    }
    const trimmed = raw.trim();
    if (!trimmed) return null;
    if (trimmed.length > SESSION_WORKSPACE_MAX_SUMMARY_LENGTH) {
      throw workspaceError("SESSION_WORKSPACE_INVALID_INPUT", {
        reason: `summary exceeds ${SESSION_WORKSPACE_MAX_SUMMARY_LENGTH} characters`,
      });
    }
    return trimmed;
  }

  private normalizeChangeNote(raw: string | null): string | null {
    if (raw === null || raw === undefined) return null;
    if (typeof raw !== "string") {
      throw workspaceError("SESSION_WORKSPACE_INVALID_INPUT", {
        reason: "changeNote must be a string",
      });
    }
    if (INLINE_CONTROL_RE.test(raw)) {
      throw workspaceError("SESSION_WORKSPACE_INVALID_INPUT", {
        reason: "changeNote must not contain control characters",
      });
    }
    const trimmed = raw.trim();
    if (!trimmed) return null;
    if (trimmed.length > SESSION_WORKSPACE_MAX_CHANGE_NOTE_LENGTH) {
      throw workspaceError("SESSION_WORKSPACE_INVALID_INPUT", {
        reason: `changeNote exceeds ${SESSION_WORKSPACE_MAX_CHANGE_NOTE_LENGTH} characters`,
      });
    }
    return trimmed;
  }

  private normalizeTags(raw: readonly string[]): string[] {
    if (!Array.isArray(raw)) {
      throw workspaceError("SESSION_WORKSPACE_INVALID_INPUT", {
        reason: "tags must be an array",
      });
    }
    const seen = new Set<string>();
    const out: string[] = [];
    for (const item of raw) {
      if (typeof item !== "string") {
        throw workspaceError("SESSION_WORKSPACE_INVALID_INPUT", {
          reason: "each tag must be a string",
        });
      }
      if (INLINE_CONTROL_RE.test(item)) {
        throw workspaceError("SESSION_WORKSPACE_INVALID_INPUT", {
          reason: "tag must not contain control characters",
        });
      }
      const trimmed = item.trim();
      if (!trimmed) continue;
      if (trimmed.length > SESSION_WORKSPACE_MAX_TAG_LENGTH) {
        throw workspaceError("SESSION_WORKSPACE_INVALID_INPUT", {
          reason: `tag exceeds ${SESSION_WORKSPACE_MAX_TAG_LENGTH} characters`,
        });
      }
      if (!seen.has(trimmed)) {
        seen.add(trimmed);
        out.push(trimmed);
      }
    }
    if (out.length > SESSION_WORKSPACE_MAX_TAGS) {
      throw workspaceError("SESSION_WORKSPACE_INVALID_INPUT", {
        reason: `tags count exceeds ${SESSION_WORKSPACE_MAX_TAGS}`,
      });
    }
    return out;
  }

  private normalizeSourceStepSeq(raw: number | null): number | null {
    if (raw === null || raw === undefined) return null;
    if (!Number.isInteger(raw) || raw < 0) {
      throw workspaceError("SESSION_WORKSPACE_INVALID_INPUT", {
        reason: "sourceStepSeq must be a non-negative integer",
      });
    }
    return raw;
  }

  // ── 快照与视图映射 ─────────────────────────────────────────────────────────

  private buildRevisionSnapshot(input: {
    version: number;
    title: string;
    artifactType: SessionWorkspaceArtifactType;
    language: string | null;
    content: string;
    summary: string | null;
    metadata: WorkspaceArtifactMetadata;
    changeNote: string | null;
    restoredFromVersion: number | null;
    createdAt: string;
    user: AuthUser;
    actorId: number;
  }): WorkspaceArtifactRevision {
    return {
      version: input.version,
      title: input.title,
      artifactType: input.artifactType,
      language: input.language,
      content: input.content,
      summary: input.summary,
      contentSha256: input.metadata.contentSha256,
      lineCount: input.metadata.lineCount,
      charCount: input.metadata.charCount,
      changeNote: input.changeNote,
      restoredFromVersion: input.restoredFromVersion,
      createdAt: input.createdAt,
      createdByUserId: input.actorId,
      createdByUsername:
        typeof input.user.username === "string" &&
        input.user.username.trim().length > 0
          ? input.user.username.trim()
          : null,
    };
  }

  private toView(
    item: SessionWorkspaceItem,
    includeRevisions: boolean,
  ): SessionWorkspaceItemViewDto {
    const revisions = sanitizeStoredRevisions(item.revisionsJson, item);
    const metadata: WorkspaceArtifactMetadata =
      item.metadataJson && typeof item.metadataJson.lineCount === "number"
        ? item.metadataJson
        : extractWorkspaceArtifactMetadata(item.artifactType, item.content);

    const view: SessionWorkspaceItemViewDto = {
      id: item.id,
      sessionId: item.sessionId,
      ownerUserId: item.ownerUserId ?? null,
      title: item.title,
      artifactType: item.artifactType,
      language: item.language ?? null,
      content: item.content,
      summary: item.summary ?? null,
      tags: sanitizeStoredTags(item.tags),
      sourceStepSeq: item.sourceStepSeq ?? null,
      pinned: item.pinned,
      pinOrder: item.pinOrder,
      pinnedAt: item.pinnedAt ? toIsoString(item.pinnedAt) : null,
      version: item.version,
      revisionCount: revisions.length,
      availableVersions: revisions.map((r) => r.version),
      metadata,
      promotedAssets: sanitizePromotedAssets(item.promotedAssetsJson),
      updatedByUserId: item.updatedByUserId ?? null,
      createdAt: toIsoString(item.createdAt),
      updatedAt: toIsoString(item.updatedAt),
    };

    if (includeRevisions) {
      view.revisions = revisions;
    }

    return view;
  }

  /**
   * 原子条件更新（乐观并发控制）：仅当 `(id, session_id, version)` 精确匹配 `prevVersion` 时落盘，
   * `affected === 0` 抛出 `SESSION_WORKSPACE_VERSION_CONFLICT`，消除并发覆盖与快照丢失。
   */
  private async atomicUpdateVersionedItem(
    existing: SessionWorkspaceItem,
    sessionId: string,
    prevVersion: number,
    patch: Partial<SessionWorkspaceItem>,
    expectedVersionForError: number,
  ): Promise<SessionWorkspaceItem> {
    if (typeof this.items.createQueryBuilder === "function") {
      const res = await this.items
        .createQueryBuilder()
        .update(SessionWorkspaceItem)
        .set(patch as never)
        .where(
          "id = :id AND session_id = :sessionId AND version = :prevVersion",
          {
            id: existing.id,
            sessionId,
            prevVersion,
          },
        )
        .execute();
      if (!res.affected || res.affected === 0) {
        throw workspaceError("SESSION_WORKSPACE_VERSION_CONFLICT", {
          expectedVersion: expectedVersionForError,
        });
      }
      const reloaded = await this.items.findOne({
        where: { id: existing.id, sessionId },
      });
      return reloaded ?? ({ ...existing, ...patch } as SessionWorkspaceItem);
    }

    if (typeof this.items.update === "function") {
      const res = await this.items.update(
        { id: existing.id, sessionId, version: prevVersion },
        patch as never,
      );
      if (!res.affected || res.affected === 0) {
        throw workspaceError("SESSION_WORKSPACE_VERSION_CONFLICT", {
          expectedVersion: expectedVersionForError,
        });
      }
      const reloaded = await this.items.findOne({
        where: { id: existing.id, sessionId },
      });
      return reloaded ?? ({ ...existing, ...patch } as SessionWorkspaceItem);
    }

    // 兜底：若极简内存替身仅实现 save()，保持向后兼容
    Object.assign(existing, patch);
    return this.items.save(existing);
  }

  private toDetailView(
    item: SessionWorkspaceItem,
  ): SessionWorkspaceItemDetailDto {
    return this.toView(item, true) as SessionWorkspaceItemDetailDto;
  }

  private async writeAudit(
    user: AuthUser,
    action: string,
    resourceId: string,
    detail: Record<string, unknown>,
  ): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log({
        action,
        resource: "session_workspace_item",
        resourceId,
        userId: resolveViewerUserId(user),
        username: user.username,
        detail,
      });
    } catch (err: unknown) {
      this.logger.warn(
        `session-workspace audit log failed (fail-open): action=${action} resourceId=${resourceId} err=${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
}
