import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectDataSource } from "@nestjs/typeorm";
import { DataSource } from "typeorm";

import { AppError } from "../../common/errors/app-error";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { canAccessAgentSession } from "../agent/runtime/agent-session-ownership";
import { AuditService } from "../audit/audit.service";
import type {
  KbDocSensitivity,
  KbDocVisibility,
} from "../knowledge-base/entities/kb-doc.entity";
import { trySyncDocChunks } from "../knowledge-base/kb-chunks.autosync";
import { KbDocService } from "../knowledge-base/kb-doc.service";
import {
  isSessionIngestExcluded,
  writeMemoryOrigin,
} from "../memory/provenance/memory-ingest-gate";
import { UserRole } from "../users/entities/user.entity";
import {
  CORRECTION_TEXT_MAX_LENGTH,
  PROMOTED_KB_FOLDER_MAX_LENGTH,
  PROMOTED_KB_TAG_MAX_LENGTH,
  PROMOTED_KB_TITLE_MAX_LENGTH,
  SOP_AMENDMENT_NOTE_MAX_LENGTH,
  type PromoteMemoryToKbResultDto,
  type SessionFeedbackItemDto,
  type SessionFeedbackListDto,
  type SessionFeedbackRating,
  type SessionFeedbackReflectResultDto,
  type SopAmendmentProposalDto,
} from "./dto/memory-asset-bridge.dto";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MEMORY_CONTENT_MAX_LENGTH = 8000;
const KB_CONTENT_MAX_LENGTH = 20_000;
const DEFAULT_PROMOTED_KB_FOLDER = "经验沉淀";
const DEFAULT_PROMOTED_KB_TAG = "promoted-from-memory";
const SOP_EXCERPT_MAX_LENGTH = 600;
const TURN_EXCERPT_MAX_LENGTH = 300;
const FEEDBACK_LIST_DEFAULT_LIMIT = 50;
const FEEDBACK_LIST_MAX_LIMIT = 200;

interface SessionRow {
  id: string;
  createdBy: string | null;
  assignedToUserId: number | null;
  title: string | null;
  contextJson: Record<string, unknown> | null;
}

interface MemoryRow {
  id: string;
  employeeId: string;
  scope: string;
  ownerUserId: number | null;
  content: string;
  sensitivity: string;
  kind: string;
  outcome: string | null;
  sourceType: string | null;
  sourceId: string | null;
  tags: string | null;
  importance: number;
  status: string;
  createdAt: Date;
}

interface SopRow {
  id: string;
  slug: string;
  title: string;
  currentVersion: string | null;
  status: string;
  bodyMarkdown: string | null;
}

interface FeedbackDbRow {
  id: string;
  sessionId: string;
  turnSeq: number | null;
  userId: number;
  rating: SessionFeedbackRating;
  correctionText: string | null;
  extractedMemoryId: string | null;
  createdAt: Date;
}

/**
 * W46-7（MA-F4）：记忆资产桥接服务。
 *
 * 连通 `memory-governance`、`knowledge-base` 与 `sop` 三座孤岛：
 *  1. `recordSessionFeedbackAndReflect`：记录会话纠偏反馈；在会话未被按源遗忘排除且提供纠偏说明时，
 *     自动提炼一条 `status = 'pending_review'` 的经验候选，进入既有记忆治理审阅流；
 *  2. `promoteMemoryToKb`：管理员将已审核活跃记忆一键升格为带 `source_memory_ids` 血缘标注的正式
 *     `KbDoc`，触发分块同步并尽力补建 90 天定期复审记录；
 *  3. `proposeSopAmendmentFromMemory`：管理员读取目标 SOP 与已审核经验，生成结构化修订建议与
 *     unified diff 预览（只读不写，绝不自动发布 SOP）。
 *
 * 跨模块表读写统一经 `@InjectDataSource()` 参数化 SQL；`KbDocService` / `AuditService` 均为
 * `@Optional()` 注入，兼容 standalone / 裁剪装配。
 */
@Injectable()
export class MemoryAssetBridgeService {
  private readonly logger = new Logger(MemoryAssetBridgeService.name);

  constructor(
    @InjectDataSource()
    private readonly dataSource: DataSource,
    @Optional()
    private readonly kbDocService: KbDocService | null = null,
    @Optional()
    private readonly audit: AuditService | null = null,
  ) {}

  // ──────────────────── 1. 会话纠偏反馈 + 待审经验提炼 ────────────────────

  /**
   * 记录会话反馈；若提供 `correctionText` 且该会话未被 `isSessionIngestExcluded` 遗忘排除，
   * 自动在 `memory` 表生成一条 `status = 'pending_review'` 的结构化经验候选供管理员审阅。
   */
  async recordSessionFeedbackAndReflect(
    sessionId: string,
    dto: {
      turnSeq?: number;
      rating: SessionFeedbackRating;
      correctionText?: string;
      employeeId?: string;
    },
    viewer: AuthUser,
  ): Promise<SessionFeedbackReflectResultDto> {
    const session = await this.requireAccessibleSession(sessionId, viewer);

    const turnSeq =
      typeof dto.turnSeq === "number" &&
      Number.isInteger(dto.turnSeq) &&
      dto.turnSeq >= 0
        ? dto.turnSeq
        : null;
    const correctionText = normalizeOptionalText(
      dto.correctionText,
      CORRECTION_TEXT_MAX_LENGTH,
    );

    let excludedByForgetGate = false;
    let extractionSkippedReason: string | null = null;
    let candidateEmployeeId: string | null = null;
    let candidateContent: string | null = null;

    if (!correctionText) {
      extractionSkippedReason = "no_correction_text";
    } else {
      excludedByForgetGate = await isSessionIngestExcluded(
        this.dataSource,
        session.id,
        this.logger,
      );
      if (excludedByForgetGate) {
        extractionSkippedReason = "session_ingest_excluded";
      } else {
        candidateEmployeeId = await this.resolveValidEmployeeId(
          session,
          dto.employeeId,
        );
        if (!candidateEmployeeId) {
          extractionSkippedReason = "missing_employee_context";
        } else {
          const turnExcerpt =
            turnSeq !== null
              ? await this.loadTurnExcerpt(session.id, turnSeq)
              : null;
          candidateContent = buildReflectedExperienceContent({
            sessionId: session.id,
            sessionTitle: session.title,
            turnSeq,
            turnExcerpt,
            rating: dto.rating,
            correctionText,
          });
        }
      }
    }

    const { feedback, extractedMemoryId } = await this.dataSource.transaction(
      async (em) => {
        let memoryId: string | null = null;

        if (candidateEmployeeId && candidateContent) {
          const outcome = dto.rating === "down" ? "failed" : "succeeded";
          const tags =
            dto.rating === "down"
              ? "session_feedback,correction"
              : "session_feedback,positive";
          const memRows = (await em.query(
            `
            INSERT INTO "memory"
              ("employee_id", "scope", "owner_user_id", "team_id", "thread_id",
               "content", "sensitivity", "kind", "outcome", "source_type",
               "source_id", "tags", "importance", "status")
            VALUES ($1, 'role', NULL, NULL, NULL,
                    $2, 'internal', 'experience', $3, 'manual',
                    $4, $5, 0.7, 'pending_review')
            RETURNING "id"
            `,
            [candidateEmployeeId, candidateContent, outcome, session.id, tags],
          )) as Array<{ id: string }>;
          memoryId = memRows[0]?.id ?? null;
        }

        const fbRows = (await em.query(
          `
          INSERT INTO "agent_session_feedback"
            ("session_id", "turn_seq", "user_id", "rating",
             "correction_text", "extracted_memory_id")
          VALUES ($1, $2, $3, $4, $5, $6)
          RETURNING
            "id",
            "session_id" AS "sessionId",
            "turn_seq" AS "turnSeq",
            "user_id" AS "userId",
            "rating",
            "correction_text" AS "correctionText",
            "extracted_memory_id" AS "extractedMemoryId",
            "created_at" AS "createdAt"
          `,
          [
            session.id,
            turnSeq,
            viewer.id,
            dto.rating,
            correctionText,
            memoryId,
          ],
        )) as FeedbackDbRow[];

        const row = fbRows[0];
        return {
          feedback: toFeedbackDto(row),
          extractedMemoryId: memoryId,
        };
      },
    );

    if (extractedMemoryId) {
      await writeMemoryOrigin(
        this.dataSource,
        {
          memoryId: extractedMemoryId,
          sessionId: session.id,
          sourceType: "session_feedback",
          sourceId: feedback.id,
        },
        this.logger,
      );
    }

    await this.writeAudit({
      action: "memory_governance.session_feedback",
      resource: "agent_session_feedback",
      resourceId: feedback.id,
      userId: viewer.id,
      username: viewer.username,
      detail: {
        sessionId: session.id,
        turnSeq,
        rating: dto.rating,
        hasCorrection: Boolean(correctionText),
        excludedByForgetGate,
        extractedMemoryId,
        extractionSkippedReason,
      },
    });

    return {
      feedback,
      extractedMemoryId,
      extractedMemoryStatus: extractedMemoryId ? "pending_review" : null,
      excludedByForgetGate,
      extractionSkippedReason,
    };
  }

  /**
   * 按用户 / ADMIN 权限查看会话反馈列表：
   *  - ADMIN 可查看全局或指定 `sessionId` 的全部反馈；
   *  - 普通用户仅可查看本人提交的反馈（指定 `sessionId` 时同时校验会话可访问性）。
   */
  async listSessionFeedback(
    query: { sessionId?: string; limit?: number },
    viewer: AuthUser,
  ): Promise<SessionFeedbackListDto> {
    const isAdmin = viewer.role === UserRole.ADMIN;
    const sessionId = query.sessionId?.trim() || undefined;
    const limit = Math.min(
      Math.max(Math.trunc(query.limit ?? FEEDBACK_LIST_DEFAULT_LIMIT), 1),
      FEEDBACK_LIST_MAX_LIMIT,
    );

    if (sessionId && !isAdmin) {
      await this.requireAccessibleSession(sessionId, viewer);
    }

    const conditions: string[] = [];
    const params: unknown[] = [];

    if (sessionId) {
      params.push(sessionId);
      conditions.push(`"session_id" = $${params.length}`);
    }
    if (!isAdmin) {
      params.push(viewer.id);
      conditions.push(`"user_id" = $${params.length}`);
    }

    const whereClause =
      conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";

    const countRows = (await this.dataSource.query(
      `SELECT count(*)::int AS "total" FROM "agent_session_feedback" ${whereClause}`,
      params,
    )) as Array<{ total: number }>;

    const limitParamIdx = params.length + 1;
    const rows = (await this.dataSource.query(
      `
      SELECT
        "id",
        "session_id" AS "sessionId",
        "turn_seq" AS "turnSeq",
        "user_id" AS "userId",
        "rating",
        "correction_text" AS "correctionText",
        "extracted_memory_id" AS "extractedMemoryId",
        "created_at" AS "createdAt"
      FROM "agent_session_feedback"
      ${whereClause}
      ORDER BY "created_at" DESC, "id" DESC
      LIMIT $${limitParamIdx}
      `,
      [...params, limit],
    )) as FeedbackDbRow[];

    return {
      items: rows.map(toFeedbackDto),
      total: Number(countRows[0]?.total ?? rows.length),
    };
  }

  // ──────────────────── 2. 已审核经验升格为正式知识库文档 ────────────────────

  /**
   * 将已批准且活跃的经验记忆升格为正式 `KbDoc`：
   *  - 校验记忆存在且 `status === 'active'`（拒绝未审 / 归档 / 已合并）；
   *  - 拒绝私密未授权或敏感级记忆升格到共享知识库；
   *  - 写入 `kb_docs.source_memory_ids = [memoryId]`，触发分块检索同步，尽力补建定期复审记录。
   */
  async promoteMemoryToKb(
    memoryId: string,
    dto: {
      title?: string;
      projectId?: string;
      visibility?: KbDocVisibility;
      tags?: string[];
      folder?: string;
    },
    adminActor: AuthUser,
  ): Promise<PromoteMemoryToKbResultDto> {
    const memory = await this.requireActiveMemory(memoryId);

    const visibility: KbDocVisibility = dto.visibility ?? "authenticated";
    const projectId =
      visibility === "project" ? dto.projectId?.trim() || null : null;

    if (visibility === "project" && !projectId) {
      throw new AppError("KB_DOC_PROJECT_REQUIRED");
    }

    // 敏感级记忆不允许升格至共享可见面（对齐 D-18 口径）。
    if (memory.sensitivity === "sensitive" && visibility !== "private") {
      throw new AppError("MEMORY_TEAM_SENSITIVE_FORBIDDEN", {
        memoryId: memory.id,
      });
    }

    // 私人域记忆禁止跨人或面向团队共享升格；仅允许属主本人升格为 private 文档。
    if (
      memory.scope === "private" &&
      (visibility !== "private" || memory.ownerUserId !== adminActor.id)
    ) {
      throw new AppError("MEMORY_PROMOTION_SOURCE_INVALID", {
        memoryId: memory.id,
      });
    }

    const title = deriveKbTitle(dto.title, memory.content);
    const folder =
      normalizeOptionalText(dto.folder, PROMOTED_KB_FOLDER_MAX_LENGTH) ??
      DEFAULT_PROMOTED_KB_FOLDER;
    const tags = mergeKbTags(memory.tags, dto.tags);
    const kbSensitivity = mapMemorySensitivityToKb(memory.sensitivity);
    const content = buildPromotedKbContent(title, memory);
    const sourceMemoryIds = [memory.id];

    let docId: string;
    let resolvedVisibility: KbDocVisibility = visibility;
    let resolvedProjectId: string | null = projectId;
    let createdAt: Date;
    let chunkSyncStatus: string;

    if (this.kbDocService) {
      const created = await this.kbDocService.create(
        {
          title,
          content,
          folder,
          tags,
          visibility,
          projectId: projectId ?? undefined,
          sensitivity: kbSensitivity,
        },
        adminActor,
      );
      docId = created.id;
      resolvedVisibility = created.visibility;
      resolvedProjectId = created.projectId;
      createdAt = created.createdAt;

      await this.dataSource.query(
        `
        UPDATE "kb_docs"
           SET "source_memory_ids" = $1::jsonb
         WHERE "id" = $2
           AND "archivedAt" IS NULL
        `,
        [JSON.stringify(sourceMemoryIds), docId],
      );

      const syncOutcome = await this.kbDocService.syncChunksForDoc(
        docId,
        created.content,
      );
      chunkSyncStatus = syncOutcome.status;
    } else {
      const inserted = await this.dataSource.transaction(async (em) => {
        const docRows = (await em.query(
          `
          INSERT INTO "kb_docs"
            ("title", "content", "folder", "tags", "visibility",
             "sensitivity", "projectId", "aclUserIds", "ownerUserId",
             "version", "updatedByUserId", "archivedAt", "source_memory_ids")
          VALUES ($1, $2, $3, $4::jsonb, $5,
                  $6, $7, '[]'::jsonb, $8,
                  1, $8, NULL, $9::jsonb)
          RETURNING "id", "createdAt"
          `,
          [
            title,
            content,
            folder,
            JSON.stringify(tags),
            visibility,
            kbSensitivity,
            projectId,
            adminActor.id,
            JSON.stringify(sourceMemoryIds),
          ],
        )) as Array<{ id: string; createdAt: Date }>;

        const newId = docRows[0].id;
        await em.query(
          `
          INSERT INTO "kb_doc_versions"
            ("docId", "version", "title", "content", "folder", "tags", "savedByUserId")
          VALUES ($1, 1, $2, $3, $4, $5::jsonb, $6)
          `,
          [newId, title, content, folder, JSON.stringify(tags), adminActor.id],
        );
        return docRows[0];
      });

      docId = inserted.id;
      createdAt = inserted.createdAt;
      const syncOutcome = await trySyncDocChunks(
        this.logger,
        this.dataSource,
        docId,
        content,
      );
      chunkSyncStatus = syncOutcome.status;
    }

    await this.ensureDocPeriodicReview(docId, adminActor.id, memory.id);

    await this.writeAudit({
      action: "memory_governance.promote_to_kb",
      resource: "kb_doc",
      resourceId: docId,
      userId: adminActor.id,
      username: adminActor.username,
      detail: {
        memoryId: memory.id,
        employeeId: memory.employeeId,
        docId,
        title,
        visibility: resolvedVisibility,
        projectId: resolvedProjectId,
        sourceMemoryIds,
        chunkSyncStatus,
      },
    });

    return {
      docId,
      title,
      visibility: resolvedVisibility,
      projectId: resolvedProjectId,
      folder,
      tags,
      sourceMemoryIds,
      chunkSyncStatus,
      createdAt,
    };
  }

  // ──────────────────── 3. 经验记忆 → SOP 修订建议预览 ────────────────────

  /**
   * 读取目标 SOP 与已审核经验正文，生成结构化修订建议与 diff 预览。
   * 绝不修改 `sops` / `sop_versions`，绝不自动发布 SOP。
   */
  async proposeSopAmendmentFromMemory(
    memoryId: string,
    dto: { sopId: string; note?: string },
    adminActor: AuthUser,
  ): Promise<SopAmendmentProposalDto> {
    const memory = await this.requireActiveMemory(memoryId);

    if (memory.sensitivity === "sensitive") {
      throw new AppError("MEMORY_TEAM_SENSITIVE_FORBIDDEN", {
        memoryId: memory.id,
      });
    }
    if (memory.scope === "private") {
      throw new AppError("MEMORY_PROMOTION_SOURCE_INVALID", {
        memoryId: memory.id,
      });
    }

    const sopRows = (await this.dataSource.query(
      `
      SELECT
        "id",
        "slug",
        "title",
        "currentVersion",
        "status",
        "bodyMarkdown"
      FROM "sops"
      WHERE "id" = $1
      LIMIT 1
      `,
      [dto.sopId],
    )) as SopRow[];

    const sop = sopRows[0];
    if (!sop) {
      throw new AppError("SOP_NOT_FOUND", { sopId: dto.sopId });
    }

    const note = normalizeOptionalText(dto.note, SOP_AMENDMENT_NOTE_MAX_LENGTH);
    const currentExcerpt = extractSopExcerpt(sop.bodyMarkdown);
    const proposedAddition = buildSopAmendmentAddition(memory, note);
    const diffPreview = buildUnifiedDiffPreview(
      sop.slug,
      currentExcerpt,
      proposedAddition,
    );

    await this.writeAudit({
      action: "memory_governance.propose_sop_amendment",
      resource: "sop",
      resourceId: sop.id,
      userId: adminActor.id,
      username: adminActor.username,
      detail: {
        memoryId: memory.id,
        employeeId: memory.employeeId,
        sopId: sop.id,
        sopSlug: sop.slug,
        sopCurrentVersion: sop.currentVersion,
        draftOnly: true,
      },
    });

    return {
      memoryId: memory.id,
      sopId: sop.id,
      sopSlug: sop.slug,
      sopTitle: sop.title,
      sopStatus: sop.status,
      sopCurrentVersion: sop.currentVersion,
      currentExcerpt,
      proposedAddition,
      diffPreview,
      note,
      draftOnly: true,
    };
  }

  // ─────────────────────────── 内部校验与查询 ───────────────────────────

  private async requireAccessibleSession(
    sessionId: string,
    viewer: AuthUser,
  ): Promise<SessionRow> {
    const rows = (await this.dataSource.query(
      `
      SELECT "id", "createdBy", "assignedToUserId", "title", "contextJson"
        FROM "agent_sessions"
       WHERE "id" = $1
       LIMIT 1
      `,
      [sessionId],
    )) as SessionRow[];

    const session = rows[0];
    if (!session || !canAccessAgentSession(viewer, session)) {
      throw new AppError("AGENT_SESSION_NOT_FOUND", { sessionId });
    }
    return session;
  }

  private async requireActiveMemory(memoryId: string): Promise<MemoryRow> {
    const rows = (await this.dataSource.query(
      `
      SELECT
        "id",
        "employee_id" AS "employeeId",
        "scope",
        "owner_user_id" AS "ownerUserId",
        "content",
        "sensitivity",
        "kind",
        "outcome",
        "source_type" AS "sourceType",
        "source_id" AS "sourceId",
        "tags",
        "importance",
        "status",
        "created_at" AS "createdAt"
      FROM "memory"
      WHERE "id" = $1
      LIMIT 1
      `,
      [memoryId],
    )) as MemoryRow[];

    const row = rows[0];
    if (!row) {
      throw new AppError("MEMORY_GOVERNANCE_NOT_FOUND");
    }
    if (row.status !== "active") {
      throw new AppError("MEMORY_GOVERNANCE_INVALID_STATUS");
    }
    return row;
  }

  private async resolveValidEmployeeId(
    session: SessionRow,
    explicitEmployeeId?: string,
  ): Promise<string | null> {
    const candidates: string[] = [];

    const explicit = explicitEmployeeId?.trim();
    if (explicit && UUID_PATTERN.test(explicit)) {
      candidates.push(explicit);
    }

    try {
      const threadRows = (await this.dataSource.query(
        `
        SELECT "employee_id" AS "employeeId"
          FROM "agent_thread"
         WHERE "session_id" = $1
         ORDER BY "created_at" DESC
         LIMIT 1
        `,
        [session.id],
      )) as Array<{ employeeId?: string | null }>;
      const fromThread = threadRows[0]?.employeeId?.trim();
      if (fromThread && UUID_PATTERN.test(fromThread)) {
        candidates.push(fromThread);
      }
    } catch (err: unknown) {
      this.logger.warn(
        `agent_thread employee lookup failed (fail-open): sessionId=${session.id} err=${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }

    const fromContext = session.contextJson?.employeeId;
    if (
      typeof fromContext === "string" &&
      UUID_PATTERN.test(fromContext.trim())
    ) {
      candidates.push(fromContext.trim());
    }

    for (const empId of new Set(candidates)) {
      try {
        const exists = (await this.dataSource.query(
          `SELECT "id" FROM "employee" WHERE "id" = $1 LIMIT 1`,
          [empId],
        )) as Array<{ id: string }>;
        if (exists.length > 0) return empId;
      } catch (err: unknown) {
        this.logger.warn(
          `employee existence check failed (fail-open): employeeId=${empId} err=${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
    }
    return null;
  }

  private async loadTurnExcerpt(
    sessionId: string,
    turnSeq: number,
  ): Promise<string | null> {
    try {
      const rows = (await this.dataSource.query(
        `
        SELECT "summary", "content"
          FROM "agent_steps"
         WHERE "sessionId" = $1 AND "seq" = $2
         LIMIT 1
        `,
        [sessionId, turnSeq],
      )) as Array<{ summary?: string | null; content?: string | null }>;
      const raw = rows[0]?.summary?.trim() || rows[0]?.content?.trim() || "";
      if (!raw) return null;
      return raw.length <= TURN_EXCERPT_MAX_LENGTH
        ? raw
        : `${raw.slice(0, TURN_EXCERPT_MAX_LENGTH)}…`;
    } catch (err: unknown) {
      this.logger.warn(
        `agent_steps turn excerpt lookup failed (fail-open): sessionId=${sessionId} seq=${turnSeq} err=${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return null;
    }
  }

  /** 尽力为升格后的知识文档建立 90 天定期复审记录（fail-open，不阻断升格主链）。 */
  private async ensureDocPeriodicReview(
    docId: string,
    ownerUserId: number,
    memoryId: string,
  ): Promise<void> {
    try {
      await this.dataSource.query(
        `
        INSERT INTO "kb_doc_reviews"
          ("docId", "ownerUserId", "dueAt", "status", "notes", "createdByUserId")
        VALUES ($1, $2, now() + interval '90 days', 'pending', $3, $2)
        ON CONFLICT ("docId") DO NOTHING
        `,
        [
          docId,
          String(ownerUserId),
          `由记忆 ${memoryId} 升格自动建立定期复审计划`,
        ],
      );
    } catch (err: unknown) {
      this.logger.warn(
        `kb_doc_reviews ensure failed (fail-open): docId=${docId} err=${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  private async writeAudit(payload: {
    action: string;
    resource: string;
    resourceId?: string;
    userId?: number;
    username?: string;
    detail?: Record<string, unknown>;
  }): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log({
        action: payload.action,
        resource: payload.resource,
        resourceId: payload.resourceId,
        userId: payload.userId,
        username: payload.username,
        detail: payload.detail,
      });
    } catch (err: unknown) {
      this.logger.warn(
        `memory asset bridge audit write failed (fail-open): action=${payload.action} err=${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }
}

// ─────────────────────────── 纯函数工具 ───────────────────────────

function normalizeOptionalText(
  raw: string | undefined,
  maxLen: number,
): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  return trimmed.length <= maxLen ? trimmed : trimmed.slice(0, maxLen);
}

function toFeedbackDto(row: FeedbackDbRow): SessionFeedbackItemDto {
  return {
    id: row.id,
    sessionId: row.sessionId,
    turnSeq: row.turnSeq ?? null,
    userId: Number(row.userId),
    rating: row.rating,
    correctionText: row.correctionText ?? null,
    extractedMemoryId: row.extractedMemoryId ?? null,
    createdAt: row.createdAt,
  };
}

function buildReflectedExperienceContent(input: {
  sessionId: string;
  sessionTitle: string | null;
  turnSeq: number | null;
  turnExcerpt: string | null;
  rating: SessionFeedbackRating;
  correctionText: string;
}): string {
  const sceneTitle = input.sessionTitle?.trim() || "会话交互任务";
  const turnLabel = input.turnSeq !== null ? ` / 第 ${input.turnSeq} 轮` : "";
  const ratingLabel =
    input.rating === "down" ? "纠偏改进 (down)" : "正向经验确认 (up)";

  const lines: string[] = [
    "[会话纠偏经验候选]",
    `触发场景：${sceneTitle}（会话 ${input.sessionId}${turnLabel}）`,
    `反馈类型：${ratingLabel}`,
  ];
  if (input.turnExcerpt) {
    lines.push(`原响应摘录：${input.turnExcerpt}`);
  }
  lines.push(`纠偏内容：${input.correctionText}`);
  lines.push(`来源会话：${input.sessionId}`);

  const joined = lines.join("\n");
  return joined.length <= MEMORY_CONTENT_MAX_LENGTH
    ? joined
    : joined.slice(0, MEMORY_CONTENT_MAX_LENGTH);
}

function deriveKbTitle(
  explicitTitle: string | undefined,
  memoryContent: string,
): string {
  const manual = explicitTitle?.trim();
  if (manual) {
    return manual.slice(0, PROMOTED_KB_TITLE_MAX_LENGTH);
  }
  const meaningfulLine =
    memoryContent
      .split(/\r?\n/)
      .map((line) => line.replace(/^#+\s*/, "").trim())
      .find(
        (line) =>
          line.length > 0 &&
          line !== "[会话纠偏经验候选]" &&
          !line.startsWith("来源会话："),
      ) ?? "经验沉淀文档";
  const cleaned = meaningfulLine.replace(/^纠偏内容：/, "").trim();
  const base = cleaned ? `经验沉淀：${cleaned}` : "经验沉淀文档";
  return base.slice(0, PROMOTED_KB_TITLE_MAX_LENGTH);
}

function mergeKbTags(
  memoryTags: string | null,
  extraTags?: string[],
): string[] {
  const merged: string[] = [];
  const seen = new Set<string>();
  const push = (raw: string) => {
    const t = raw.trim().slice(0, PROMOTED_KB_TAG_MAX_LENGTH);
    if (!t || seen.has(t) || merged.length >= 20) return;
    seen.add(t);
    merged.push(t);
  };

  if (typeof memoryTags === "string" && memoryTags.trim()) {
    for (const part of memoryTags.split(",")) push(part);
  }
  if (Array.isArray(extraTags)) {
    for (const tag of extraTags) {
      if (typeof tag === "string") push(tag);
    }
  }
  push(DEFAULT_PROMOTED_KB_TAG);
  return merged;
}

function mapMemorySensitivityToKb(sensitivity: string): KbDocSensitivity {
  if (sensitivity === "public") return "public";
  if (sensitivity === "sensitive") return "confidential";
  return "internal";
}

function buildPromotedKbContent(title: string, memory: MemoryRow): string {
  const sourcePart = memory.sourceId
    ? `，来源引用 \`${memory.sourceType ?? "manual"}:${memory.sourceId}\``
    : "";
  const body = [
    `# ${title}`,
    "",
    `> 血缘标注：由已审核经验记忆 \`${memory.id}\` 升格（员工 \`${memory.employeeId}\`，类型 \`${memory.kind}\`，域 \`${memory.scope}\`，重要性 \`${memory.importance}\`${sourcePart}）。`,
    "",
    "## 经验正文",
    "",
    memory.content.trim(),
  ].join("\n");
  return body.length <= KB_CONTENT_MAX_LENGTH
    ? body
    : body.slice(0, KB_CONTENT_MAX_LENGTH);
}

function extractSopExcerpt(bodyMarkdown: string | null): string {
  const trimmed = (bodyMarkdown ?? "").trim();
  if (!trimmed) return "(当前 SOP 正文为空)";
  if (trimmed.length <= SOP_EXCERPT_MAX_LENGTH) return trimmed;

  const tail = trimmed.slice(-SOP_EXCERPT_MAX_LENGTH);
  const firstNewline = tail.indexOf("\n");
  const cleanTail =
    firstNewline >= 0 && firstNewline < 80
      ? tail.slice(firstNewline + 1)
      : tail;
  return `...(已省略前文)\n${cleanTail}`;
}

function buildSopAmendmentAddition(
  memory: MemoryRow,
  note: string | null,
): string {
  const lines: string[] = [
    `### 经验修订补充（源自记忆 ${memory.id}）`,
    "",
    `- 来源员工：\`${memory.employeeId}\``,
  ];
  if (note) {
    lines.push(`- 修订意图：${note}`);
  }
  lines.push("- 经验要点：", "", memory.content.trim());
  return lines.join("\n");
}

function buildUnifiedDiffPreview(
  sopSlug: string,
  currentExcerpt: string,
  proposedAddition: string,
): string {
  const contextLines =
    currentExcerpt === "(当前 SOP 正文为空)"
      ? []
      : currentExcerpt
          .split(/\r?\n/)
          .slice(-6)
          .map((line) => ` ${line}`);
  const additionLines = ["", ...proposedAddition.split(/\r?\n/)].map(
    (line) => `+${line}`,
  );
  return [
    `--- a/sops/${sopSlug}.md`,
    `+++ b/sops/${sopSlug}.md`,
    `@@ -1,${contextLines.length} +1,${contextLines.length + additionLines.length} @@`,
    ...contextLines,
    ...additionLines,
  ].join("\n");
}
