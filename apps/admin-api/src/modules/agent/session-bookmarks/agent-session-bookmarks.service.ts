import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { EntityManager, In, Repository } from "typeorm";

import { isUuidShape } from "../../../common/decorators/is-uuid-shape.decorator";
import { AppError } from "../../../common/errors/app-error";
import { recordOwnershipAssertion } from "../../../common/guards/ownership-assertion.store";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { AuditService } from "../../audit/audit.service";
import { AgentSession } from "../entities/agent-session.entity";
import {
  canAccessAgentSession,
  resolveViewerUserId,
} from "../runtime/agent-session-ownership";
import {
  MAX_BATCH_TAG_SESSIONS,
  MAX_SESSION_BOOKMARK_COLOR_LENGTH,
  MAX_SESSION_BOOKMARK_NOTE_LENGTH,
  MAX_SESSION_BOOKMARK_TAG_LENGTH,
  MAX_SESSION_BOOKMARK_TAGS,
  MIN_SESSION_BOOKMARK_TAG_LENGTH,
  type BatchTagSessionBookmarksDto,
  type BatchTagSessionBookmarksResultDto,
  type ListSessionBookmarksQueryDto,
  type SessionBookmarkListDto,
  type SessionBookmarkTagCountDto,
  type SessionBookmarkViewDto,
  type UpsertSessionBookmarkDto,
  type UpsertSessionBookmarkResponseDto,
} from "./dto/session-bookmark.dto";
import { AgentSessionBookmark } from "./entities/agent-session-bookmark.entity";

/** `@WriteGuard` 资源域名称（与控制器声明逐字一致）。 */
export const SESSION_BOOKMARKS_WRITE_GUARD_RESOURCE = "agent_session";

/** 色标白名单：十六进制色值或简单语义色名，阻止样式/脚本注入。 */
const SAFE_COLOR_RE = /^[#a-zA-Z0-9_-]{1,24}$/;

/** 标签非法字符（ASCII 控制字符，禁止换行与不可见控制符）。 */
const UNSAFE_TAG_CONTROL_RE = /[\u0000-\u001f\u007f]/;

/** 备注非法字符（禁止除制表符/换行外的 ASCII 控制字符）。 */
const UNSAFE_NOTE_CONTROL_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

interface NormalizedBookmarkState {
  pinned: boolean;
  starred: boolean;
  tags: string[];
  color: string | null;
  note: string | null;
  pinnedAt: Date | null;
}

function isUniqueViolation(err: unknown): boolean {
  const e = err as
    { code?: unknown; driverError?: { code?: unknown } } | null | undefined;
  return (e?.code ?? e?.driverError?.code) === "23505";
}

function hasTransactionalManager(
  repo: Repository<AgentSessionBookmark>,
): repo is Repository<AgentSessionBookmark> & { manager: EntityManager } {
  const manager = (repo as { manager?: EntityManager }).manager;
  return (
    !!manager &&
    typeof (manager as { transaction?: unknown }).transaction === "function" &&
    typeof (manager as { getRepository?: unknown }).getRepository === "function"
  );
}

function sameStringArray(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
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

function isBookmarkStateEmpty(state: {
  pinned: boolean;
  starred: boolean;
  tags: readonly string[];
  color: string | null;
  note: string | null;
}): boolean {
  return (
    !state.pinned &&
    !state.starred &&
    state.tags.length === 0 &&
    state.color === null &&
    state.note === null
  );
}

function timestampOf(value: Date | string | null | undefined): number {
  if (!value) return 0;
  if (value instanceof Date) return value.getTime();
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? 0 : parsed;
}

function compareBookmarks(
  a: AgentSessionBookmark,
  b: AgentSessionBookmark,
): number {
  if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
  if (a.pinned && b.pinned) {
    const pinDiff = timestampOf(b.pinnedAt) - timestampOf(a.pinnedAt);
    if (pinDiff !== 0) return pinDiff;
  }
  if (a.starred !== b.starred) return a.starred ? -1 : 1;
  const updDiff = timestampOf(b.updatedAt) - timestampOf(a.updatedAt);
  if (updDiff !== 0) return updDiff;
  return a.sessionId.localeCompare(b.sessionId);
}

/**
 * FEAT-SESSION-PINS-BOOKMARKS：工作台会话置顶 / 星标 / 自定义标签服务。
 *
 * 安全与数据语义：
 *  - 所有书签行严格按 `userId`（对齐 `users.id` integer）隔离，跨用户互不可见、互不干扰；
 *  - 读/写前一律复核既有 `canAccessAgentSession(user, session, { mode: "read" })`，
 *    无权访问或不存在会话统一同形 404（`AGENT_SESSION_NOT_FOUND`），不泄露存在性；
 *  - 写面在归属校验通过后记录 `recordOwnershipAssertion("agent_session", "write")`，
 *    与控制器 `@WriteGuard("agent_session", { scope: "ownership" })` 闭环咬合；
 *  - 自动维护 `pinnedAt`（首次置顶写入当前时间、已置顶保原值、取消置顶置 null）；
 *  - 当 `pinned=false && starred=false` 且 `tags/color/note` 全为空时自动清理空行。
 */
@Injectable()
export class AgentSessionBookmarksService {
  private readonly logger = new Logger(AgentSessionBookmarksService.name);

  constructor(
    @InjectRepository(AgentSessionBookmark)
    private readonly bookmarks: Repository<AgentSessionBookmark>,
    @InjectRepository(AgentSession)
    private readonly sessions: Repository<AgentSession>,
    @Optional()
    private readonly audit?: AuditService | null,
  ) {}

  /**
   * 列出当前用户的会话书签记录与全量可读聚合标签计数。
   * 支持 `?pinned=true&starred=true&tag=xxx` 过滤 `items`；`tagCounts` 始终基于
   * 当前用户全部可读会话书签聚合，便于侧边栏切换标签筛选。
   */
  async list(
    user: AuthUser,
    query: ListSessionBookmarksQueryDto = {},
  ): Promise<SessionBookmarkListDto> {
    const userId = this.requireUserId(user);
    const rows = await this.bookmarks.find({ where: { userId } });
    if (rows.length === 0) {
      return { items: [], tagCounts: [] };
    }

    const readableSessionIds = await this.resolveReadableSessionIds(
      user,
      rows.map((r) => r.sessionId),
    );
    const readableRows = rows
      .filter((r) => readableSessionIds.has(r.sessionId))
      .map((r) => ({
        ...r,
        tags: sanitizeStoredTags(r.tags),
      }));

    const tagCounts = this.aggregateTagCounts(readableRows);

    const filterTag =
      typeof query.tag === "string" && query.tag.trim().length > 0
        ? query.tag.trim()
        : null;

    const filtered = readableRows
      .filter((row) => {
        if (query.pinned !== undefined && row.pinned !== query.pinned) {
          return false;
        }
        if (query.starred !== undefined && row.starred !== query.starred) {
          return false;
        }
        if (filterTag !== null && !row.tags.includes(filterTag)) {
          return false;
        }
        return true;
      })
      .sort(compareBookmarks);

    return {
      items: filtered.map((row) => this.toView(row)),
      tagCounts,
    };
  }

  /**
   * 幂等 upsert 当前用户对指定会话的置顶 / 星标 / 标签 / 色标 / 短备注。
   * 未传入的字段保留现有值；若合并后全部为空且 `pinned=false && starred=false`，
   * 自动清理持久化空行。
   */
  async upsert(
    user: AuthUser,
    sessionId: string,
    dto: UpsertSessionBookmarkDto,
  ): Promise<UpsertSessionBookmarkResponseDto> {
    const userId = this.requireUserId(user);
    const normalizedTags =
      dto.tags !== undefined ? this.normalizeTags(dto.tags, "tags") : undefined;
    const normalizedColor =
      dto.color !== undefined ? this.normalizeColor(dto.color) : undefined;
    const normalizedNote =
      dto.note !== undefined ? this.normalizeNote(dto.note) : undefined;

    await this.assertSessionReadable(this.sessions, user, sessionId);
    recordOwnershipAssertion("agent_session", "write");

    const computeNextState = (
      existing: AgentSessionBookmark | null,
    ): NormalizedBookmarkState => {
      const nextPinned =
        dto.pinned !== undefined ? dto.pinned : (existing?.pinned ?? false);
      const nextStarred =
        dto.starred !== undefined ? dto.starred : (existing?.starred ?? false);
      const nextTags =
        normalizedTags !== undefined
          ? normalizedTags
          : sanitizeStoredTags(existing?.tags);
      const nextColor =
        normalizedColor !== undefined
          ? normalizedColor
          : (existing?.color ?? null);
      const nextNote =
        normalizedNote !== undefined
          ? normalizedNote
          : (existing?.note ?? null);
      const nextPinnedAt = nextPinned
        ? existing?.pinned && existing.pinnedAt
          ? existing.pinnedAt
          : new Date()
        : null;
      return {
        pinned: nextPinned,
        starred: nextStarred,
        tags: nextTags,
        color: nextColor,
        note: nextNote,
        pinnedAt: nextPinnedAt,
      };
    };

    const existing = await this.bookmarks.findOne({
      where: { userId, sessionId },
    });
    const next = computeNextState(existing);

    if (isBookmarkStateEmpty(next)) {
      if (existing) {
        await this.bookmarks.delete({ id: existing.id, userId });
        await this.writeAudit(user, "agent_session_bookmark.clear", sessionId, {
          bookmarkId: existing.id,
        });
      }
      return {
        ...this.toEmptyView(sessionId),
        cleanedUp: true,
      };
    }

    if (existing) {
      const saved = await this.updateExistingRow(
        this.bookmarks,
        existing,
        userId,
        next,
      );
      await this.writeAudit(user, "agent_session_bookmark.upsert", sessionId, {
        pinned: saved.pinned,
        starred: saved.starred,
        tagCount: saved.tags.length,
        hasColor: saved.color !== null,
        hasNote: saved.note !== null,
      });
      return {
        ...this.toView(saved),
        cleanedUp: false,
      };
    }

    const entity = this.bookmarks.create({
      userId,
      sessionId,
      pinned: next.pinned,
      starred: next.starred,
      tags: next.tags,
      color: next.color,
      note: next.note,
      pinnedAt: next.pinnedAt,
    });

    try {
      await this.bookmarks.insert(entity);
      const saved =
        (await this.bookmarks.findOne({ where: { id: entity.id } })) ?? entity;
      await this.writeAudit(user, "agent_session_bookmark.upsert", sessionId, {
        pinned: saved.pinned,
        starred: saved.starred,
        tagCount: saved.tags.length,
        hasColor: saved.color !== null,
        hasNote: saved.note !== null,
      });
      return {
        ...this.toView(saved),
        cleanedUp: false,
      };
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      // 并发写竞争：回读既有行并按合并语义重做一次更新或空行清理
      const raced = await this.bookmarks.findOne({
        where: { userId, sessionId },
      });
      if (!raced) throw err;
      const merged = computeNextState(raced);
      if (isBookmarkStateEmpty(merged)) {
        await this.bookmarks.delete({ id: raced.id, userId });
        await this.writeAudit(user, "agent_session_bookmark.clear", sessionId, {
          bookmarkId: raced.id,
        });
        return {
          ...this.toEmptyView(sessionId),
          cleanedUp: true,
        };
      }
      const saved = await this.updateExistingRow(
        this.bookmarks,
        raced,
        userId,
        merged,
      );
      await this.writeAudit(user, "agent_session_bookmark.upsert", sessionId, {
        pinned: saved.pinned,
        starred: saved.starred,
        tagCount: saved.tags.length,
        hasColor: saved.color !== null,
        hasNote: saved.note !== null,
      });
      return {
        ...this.toView(saved),
        cleanedUp: false,
      };
    }
  }

  /**
   * 批量对最多 50 个会话追加或移除自定义标签。
   * 全部会话在单个数据库事务内逐条校验归属与标签上限；任一条无权访问、不存在
   * 或合并后超 10 个标签均整批回滚，不留半写入状态。
   */
  async batchTag(
    user: AuthUser,
    dto: BatchTagSessionBookmarksDto,
  ): Promise<BatchTagSessionBookmarksResultDto> {
    const userId = this.requireUserId(user);
    const uniqueSessionIds = this.normalizeBatchSessionIds(dto.sessionIds);
    const addTags =
      dto.addTags !== undefined
        ? this.normalizeTags(dto.addTags, "addTags")
        : [];
    const removeTags =
      dto.removeTags !== undefined
        ? this.normalizeTags(dto.removeTags, "removeTags")
        : [];

    if (addTags.length === 0 && removeTags.length === 0) {
      throw new AppError("VALIDATION_FAILED", {
        detail: "addTags 与 removeTags 至少提供一项且不能为空",
      });
    }

    const removeSet = new Set(removeTags);

    const executeBatch = async (
      bookmarksRepo: Repository<AgentSessionBookmark>,
      sessionsRepo: Repository<AgentSession>,
      queryFn?: (sql: string) => Promise<unknown>,
    ): Promise<BatchTagSessionBookmarksResultDto> => {
      // 事务内逐条归属校验：任一会话不存在或不可读即抛出同形 404 并中止整批
      await this.assertAllSessionsReadable(
        sessionsRepo,
        user,
        uniqueSessionIds,
      );
      recordOwnershipAssertion("agent_session", "write");

      const existingRows = await bookmarksRepo.find({
        where: { userId, sessionId: In(uniqueSessionIds) },
      });
      const existingBySession = new Map<string, AgentSessionBookmark>(
        existingRows.map((row) => [row.sessionId, row]),
      );

      let updatedCount = 0;
      let cleanedUpCount = 0;
      let spIndex = 0;
      const items: SessionBookmarkViewDto[] = [];

      const mergeTagsFor = (currentTags: readonly string[]): string[] => {
        const next = currentTags.filter((tag) => !removeSet.has(tag));
        for (const tag of addTags) {
          if (!next.includes(tag)) {
            next.push(tag);
          }
        }
        if (next.length > MAX_SESSION_BOOKMARK_TAGS) {
          throw new AppError("VALIDATION_FAILED", {
            detail: `单会话标签数量不能超过 ${MAX_SESSION_BOOKMARK_TAGS} 个`,
          });
        }
        return next;
      };

      for (const sessionId of uniqueSessionIds) {
        const existing = existingBySession.get(sessionId) ?? null;
        const currentTags = sanitizeStoredTags(existing?.tags);
        const nextTags = mergeTagsFor(currentTags);

        const nextPinned = existing?.pinned ?? false;
        const nextStarred = existing?.starred ?? false;
        const nextColor = existing?.color ?? null;
        const nextNote = existing?.note ?? null;

        if (
          isBookmarkStateEmpty({
            pinned: nextPinned,
            starred: nextStarred,
            tags: nextTags,
            color: nextColor,
            note: nextNote,
          })
        ) {
          if (existing) {
            await bookmarksRepo.delete({ id: existing.id, userId });
            updatedCount += 1;
            cleanedUpCount += 1;
          }
          items.push(this.toEmptyView(sessionId));
          continue;
        }

        if (existing) {
          if (!sameStringArray(currentTags, nextTags)) {
            await bookmarksRepo.update(
              { id: existing.id, userId },
              { tags: nextTags },
            );
            updatedCount += 1;
            const refreshed = (await bookmarksRepo.findOne({
              where: { id: existing.id },
            })) ?? { ...existing, tags: nextTags };
            items.push(this.toView(refreshed));
          } else {
            items.push(this.toView(existing));
          }
          continue;
        }

        // 原本无书签行且本次有新增标签：创建新书签行（带 savepoint 防并发 23505 破坏事务）
        const created = bookmarksRepo.create({
          userId,
          sessionId,
          pinned: false,
          starred: false,
          tags: nextTags,
          color: null,
          note: null,
          pinnedAt: null,
        });
        const spName = queryFn ? `sp_bookmark_batch_${++spIndex}` : null;
        if (spName && queryFn) {
          await queryFn(`SAVEPOINT ${spName}`);
        }
        try {
          await bookmarksRepo.insert(created);
          if (spName && queryFn) {
            await queryFn(`RELEASE SAVEPOINT ${spName}`);
          }
          updatedCount += 1;
          const saved =
            (await bookmarksRepo.findOne({ where: { id: created.id } })) ??
            created;
          items.push(this.toView(saved));
        } catch (err) {
          if (spName && queryFn) {
            await queryFn(`ROLLBACK TO SAVEPOINT ${spName}`);
          }
          if (!isUniqueViolation(err)) throw err;
          const raced = await bookmarksRepo.findOne({
            where: { userId, sessionId },
          });
          if (!raced) throw err;
          const racedTags = sanitizeStoredTags(raced.tags);
          const mergedTags = mergeTagsFor(racedTags);
          if (!sameStringArray(racedTags, mergedTags)) {
            await bookmarksRepo.update(
              { id: raced.id, userId },
              { tags: mergedTags },
            );
            updatedCount += 1;
            const refreshed = (await bookmarksRepo.findOne({
              where: { id: raced.id },
            })) ?? { ...raced, tags: mergedTags };
            items.push(this.toView(refreshed));
          } else {
            items.push(this.toView(raced));
          }
        }
      }

      return {
        processedCount: uniqueSessionIds.length,
        updatedCount,
        cleanedUpCount,
        items,
      };
    };

    const result = hasTransactionalManager(this.bookmarks)
      ? await this.bookmarks.manager.transaction(async (em) =>
          executeBatch(
            em.getRepository(AgentSessionBookmark),
            em.getRepository(AgentSession),
            typeof em.query === "function"
              ? (sql: string) => em.query(sql)
              : undefined,
          ),
        )
      : await executeBatch(this.bookmarks, this.sessions);

    await this.writeAudit(
      user,
      "agent_session_bookmark.batch_tag",
      `user:${userId}`,
      {
        processedCount: result.processedCount,
        updatedCount: result.updatedCount,
        cleanedUpCount: result.cleanedUpCount,
        addTagsCount: addTags.length,
        removeTagsCount: removeTags.length,
      },
    );

    return result;
  }

  // ── 归属与可读性校验 ───────────────────────────────────────────────────

  private requireUserId(user: AuthUser | null | undefined): number {
    const userId = resolveViewerUserId(user);
    if (userId === null) {
      throw new AppError("INVALID_CREDENTIALS");
    }
    return userId;
  }

  private async assertSessionReadable(
    sessionsRepo: Repository<AgentSession>,
    user: AuthUser,
    sessionId: string,
  ): Promise<void> {
    const session = await sessionsRepo.findOne({
      where: { id: sessionId },
      select: { id: true, createdBy: true, assignedToUserId: true },
    });
    if (!session || !canAccessAgentSession(user, session, { mode: "read" })) {
      throw new AppError("AGENT_SESSION_NOT_FOUND", { sessionId });
    }
  }

  private async assertAllSessionsReadable(
    sessionsRepo: Repository<AgentSession>,
    user: AuthUser,
    sessionIds: string[],
  ): Promise<void> {
    const rows = await sessionsRepo.find({
      where: { id: In(sessionIds) },
      select: { id: true, createdBy: true, assignedToUserId: true },
    });
    const byId = new Map(rows.map((row) => [row.id, row]));
    for (const sessionId of sessionIds) {
      const session = byId.get(sessionId);
      if (!session || !canAccessAgentSession(user, session, { mode: "read" })) {
        throw new AppError("AGENT_SESSION_NOT_FOUND", { sessionId });
      }
    }
  }

  private async resolveReadableSessionIds(
    user: AuthUser,
    rawIds: string[],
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

  // ── 写入与聚合辅助 ─────────────────────────────────────────────────────

  private async updateExistingRow(
    repo: Repository<AgentSessionBookmark>,
    existing: AgentSessionBookmark,
    userId: number,
    next: NormalizedBookmarkState,
  ): Promise<AgentSessionBookmark> {
    await repo.update(
      { id: existing.id, userId },
      {
        pinned: next.pinned,
        starred: next.starred,
        tags: next.tags,
        color: next.color,
        note: next.note,
        pinnedAt: next.pinnedAt,
      },
    );
    const updated = await repo.findOne({ where: { id: existing.id } });
    return (
      updated ?? {
        ...existing,
        pinned: next.pinned,
        starred: next.starred,
        tags: next.tags,
        color: next.color,
        note: next.note,
        pinnedAt: next.pinnedAt,
      }
    );
  }

  private aggregateTagCounts(
    rows: readonly AgentSessionBookmark[],
  ): SessionBookmarkTagCountDto[] {
    const counts = new Map<string, number>();
    for (const row of rows) {
      for (const tag of sanitizeStoredTags(row.tags)) {
        counts.set(tag, (counts.get(tag) ?? 0) + 1);
      }
    }
    return [...counts.entries()]
      .sort(([tagA, countA], [tagB, countB]) => {
        if (countB !== countA) return countB - countA;
        return tagA.localeCompare(tagB);
      })
      .map(([tag, count]) => ({ tag, count }));
  }

  // ── 字段归一化校验 ─────────────────────────────────────────────────────

  private normalizeBatchSessionIds(raw: unknown): string[] {
    if (!Array.isArray(raw) || raw.length === 0) {
      throw new AppError("VALIDATION_FAILED", {
        detail: "sessionIds 不能为空",
      });
    }
    if (raw.length > MAX_BATCH_TAG_SESSIONS) {
      throw new AppError("VALIDATION_FAILED", {
        detail: `单次批量操作最多支持 ${MAX_BATCH_TAG_SESSIONS} 个会话`,
      });
    }
    const unique: string[] = [];
    const seen = new Set<string>();
    for (const item of raw) {
      if (typeof item !== "string" || !isUuidShape(item)) {
        throw new AppError("VALIDATION_FAILED", {
          detail: "sessionIds 包含非法的会话 UUID",
        });
      }
      if (!seen.has(item)) {
        seen.add(item);
        unique.push(item);
      }
    }
    return unique;
  }

  private normalizeTags(raw: unknown, fieldName: string): string[] {
    if (!Array.isArray(raw)) {
      throw new AppError("VALIDATION_FAILED", {
        detail: `${fieldName} 必须为字符串数组`,
      });
    }
    if (raw.length > MAX_SESSION_BOOKMARK_TAGS) {
      throw new AppError("VALIDATION_FAILED", {
        detail: `单会话标签数量不能超过 ${MAX_SESSION_BOOKMARK_TAGS} 个`,
      });
    }
    const seen = new Set<string>();
    const out: string[] = [];
    for (const entry of raw) {
      if (typeof entry !== "string") {
        throw new AppError("VALIDATION_FAILED", {
          detail: `${fieldName} 中的每个标签必须为字符串`,
        });
      }
      const trimmed = entry.trim();
      if (
        trimmed.length < MIN_SESSION_BOOKMARK_TAG_LENGTH ||
        trimmed.length > MAX_SESSION_BOOKMARK_TAG_LENGTH
      ) {
        throw new AppError("VALIDATION_FAILED", {
          detail: `单个标签长度必须在 ${MIN_SESSION_BOOKMARK_TAG_LENGTH} 到 ${MAX_SESSION_BOOKMARK_TAG_LENGTH} 个字符之间`,
        });
      }
      if (UNSAFE_TAG_CONTROL_RE.test(trimmed)) {
        throw new AppError("VALIDATION_FAILED", {
          detail: "标签不能包含控制字符",
        });
      }
      if (!seen.has(trimmed)) {
        seen.add(trimmed);
        out.push(trimmed);
      }
    }
    if (out.length > MAX_SESSION_BOOKMARK_TAGS) {
      throw new AppError("VALIDATION_FAILED", {
        detail: `单会话标签数量不能超过 ${MAX_SESSION_BOOKMARK_TAGS} 个`,
      });
    }
    return out;
  }

  private normalizeColor(raw: string | null | undefined): string | null {
    if (raw === undefined || raw === null) return null;
    if (typeof raw !== "string") {
      throw new AppError("VALIDATION_FAILED", { detail: "色标格式不合法" });
    }
    const trimmed = raw.trim();
    if (!trimmed) return null;
    if (
      trimmed.length > MAX_SESSION_BOOKMARK_COLOR_LENGTH ||
      !SAFE_COLOR_RE.test(trimmed)
    ) {
      throw new AppError("VALIDATION_FAILED", { detail: "色标格式不合法" });
    }
    return trimmed;
  }

  private normalizeNote(raw: string | null | undefined): string | null {
    if (raw === undefined || raw === null) return null;
    if (typeof raw !== "string") {
      throw new AppError("VALIDATION_FAILED", { detail: "备注格式不合法" });
    }
    const trimmed = raw.trim();
    if (!trimmed) return null;
    if (trimmed.length > MAX_SESSION_BOOKMARK_NOTE_LENGTH) {
      throw new AppError("VALIDATION_FAILED", {
        detail: `备注长度不能超过 ${MAX_SESSION_BOOKMARK_NOTE_LENGTH} 个字符`,
      });
    }
    if (UNSAFE_NOTE_CONTROL_RE.test(trimmed)) {
      throw new AppError("VALIDATION_FAILED", {
        detail: "备注包含非法控制字符",
      });
    }
    return trimmed;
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
        resource: "agent_session_bookmark",
        resourceId,
        userId: user.id,
        username: user.username,
        detail,
      });
    } catch (err) {
      this.logger.warn(`audit ${action} failed (fail-open): ${String(err)}`);
    }
  }

  private toView(row: AgentSessionBookmark): SessionBookmarkViewDto {
    return {
      id: row.id,
      sessionId: row.sessionId,
      pinned: row.pinned,
      starred: row.starred,
      tags: sanitizeStoredTags(row.tags),
      color: row.color ?? null,
      note: row.note ?? null,
      pinnedAt: row.pinnedAt ?? null,
      createdAt: row.createdAt ?? null,
      updatedAt: row.updatedAt ?? null,
    };
  }

  private toEmptyView(sessionId: string): SessionBookmarkViewDto {
    return {
      id: null,
      sessionId,
      pinned: false,
      starred: false,
      tags: [],
      color: null,
      note: null,
      pinnedAt: null,
      createdAt: null,
      updatedAt: null,
    };
  }
}
