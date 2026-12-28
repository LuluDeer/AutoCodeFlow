import { Injectable, Logger, Optional } from "@nestjs/common";
import { DataSource } from "typeorm";

import { isUuidShape } from "../../../common/decorators/is-uuid-shape.decorator";
import { AppError } from "../../../common/errors/app-error";
import {
  isApiKeyUser,
  type RequestUser,
} from "../../../common/interfaces/auth-user.interface";
import { AuditService } from "../../audit/audit.service";
import {
  normalizeKbDocSensitivity,
  type KbDocSensitivity,
} from "../../knowledge-base/entities/kb-doc.entity";
import { UserRole } from "../../users/entities/user.entity";
import {
  VerifyGroundingRequestDto,
  VerifyGroundingResponseDto,
} from "./dto/grounding-verifier.dto";
import {
  GROUNDING_MAX_INLINE_SOURCES,
  GROUNDING_MAX_KB_DOC_IDS,
  GROUNDING_MAX_REPLY_CHARS,
  GROUNDING_MAX_SOURCE_CONTENT_CHARS,
  type GroundingVerificationSource,
} from "./grounding-verifier.types";
import { verifyReplyGrounding } from "./grounding-verifier.util";

interface KbDocVisibilityRow {
  id: string;
  title: string;
  content: string;
  visibility?: string | null;
  ownerUserId?: number | string | null;
  aclUserIds?: unknown;
  projectId?: string | null;
  sensitivity?: KbDocSensitivity | null;
  archivedAt?: Date | string | null;
}

function parseAclUserIds(raw: unknown): number[] {
  let parsed: unknown = raw;
  if (typeof raw === "string") {
    try {
      parsed = JSON.parse(raw);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(parsed)) return [];
  const out: number[] = [];
  for (const item of parsed) {
    const n = Number(item);
    if (Number.isInteger(n) && n > 0) {
      out.push(n);
    }
  }
  return out;
}

/**
 * Hybrid RAG Citation Verifier & Grounding Faithfulness Scorer Service.
 *
 * - Zero DB migration: reads `kb_docs` & `project_members` strictly via parameterized SQL;
 * - Enforces KB document RBAC visibility (`authenticated` / `ownerUserId` / `aclUserIds` /
 *   `project_members` / `ADMIN`, excluding soft-archived docs) at both SQL and JS layers;
 * - Verifies claims against real server-side content while ALWAYS masking `confidential`
 *   document snippets in HTTP responses and scrubbing secrets via `sanitizeSecrets`.
 */
@Injectable()
export class GroundingVerifierService {
  private readonly logger = new Logger(GroundingVerifierService.name);

  constructor(
    private readonly dataSource: DataSource,
    @Optional()
    private readonly audit: AuditService | null = null,
  ) {}

  async verify(
    user: RequestUser,
    dto: VerifyGroundingRequestDto,
  ): Promise<VerifyGroundingResponseDto> {
    const replyText = typeof dto?.replyText === "string" ? dto.replyText : "";
    if (!replyText.trim() || replyText.length > GROUNDING_MAX_REPLY_CHARS) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `replyText must be a non-empty string of at most ${GROUNDING_MAX_REPLY_CHARS} characters`,
      });
    }

    const rawInlineSources = dto?.sources ?? [];
    if (
      !Array.isArray(rawInlineSources) ||
      rawInlineSources.length > GROUNDING_MAX_INLINE_SOURCES
    ) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `sources must be an array of at most ${GROUNDING_MAX_INLINE_SOURCES} items`,
      });
    }

    const inlineSources: GroundingVerificationSource[] = rawInlineSources.map(
      (item, idx) => {
        const content = typeof item?.content === "string" ? item.content : "";
        if (
          !content.trim() ||
          content.length > GROUNDING_MAX_SOURCE_CONTENT_CHARS
        ) {
          throw new AppError("STATUS_BAD_REQUEST", {
            detail: `sources[${idx}].content must be a non-empty string of at most ${GROUNDING_MAX_SOURCE_CONTENT_CHARS} characters`,
          });
        }
        return {
          citationIndex: idx + 1,
          origin: "inline",
          docId:
            typeof item.docId === "string" && item.docId.trim()
              ? item.docId.trim()
              : null,
          chunkId:
            typeof item.chunkId === "string" && item.chunkId.trim()
              ? item.chunkId.trim()
              : null,
          title:
            typeof item.title === "string" && item.title.trim()
              ? item.title.trim()
              : `Source #${idx + 1}`,
          content,
          sensitivity: normalizeKbDocSensitivity(item.sensitivity),
        };
      },
    );

    const uniqueKbDocIds = this.validateAndDedupeKbDocIds(dto?.kbDocIds);
    const loadedKbSources =
      uniqueKbDocIds.length > 0
        ? await this.loadVisibleKbDocSources(
            user,
            uniqueKbDocIds,
            inlineSources.length,
          )
        : [];
    const skippedKbDocCount = Math.max(
      0,
      uniqueKbDocIds.length - loadedKbSources.length,
    );

    const allSources: GroundingVerificationSource[] = [
      ...inlineSources,
      ...loadedKbSources,
    ];

    const report = verifyReplyGrounding(replyText, allSources);

    await this.writeAudit(user, {
      inlineSourceCount: inlineSources.length,
      kbDocIdsRequested: uniqueKbDocIds.length,
      kbDocsLoaded: loadedKbSources.length,
      skippedKbDocCount,
      maskedSourceCount: report.maskedSourceCount,
      totalClaims: report.totalClaims,
      citedClaimCount: report.citedClaimCount,
      supportedCount: report.supportedCount,
      partiallySupportedCount: report.partiallySupportedCount,
      unsupportedCount: report.unsupportedCount,
      brokenCitationCount: report.brokenCitationCount,
      faithfulnessScore: report.faithfulnessScore,
      verdict: report.verdict,
      confidentialityAlertCount: report.confidentialityAlerts.length,
    });

    return {
      ...report,
      skippedKbDocCount,
      verifiedAt: new Date().toISOString(),
    };
  }

  private validateAndDedupeKbDocIds(rawIds: string[] | undefined): string[] {
    if (rawIds === undefined) return [];
    if (!Array.isArray(rawIds) || rawIds.length > GROUNDING_MAX_KB_DOC_IDS) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `kbDocIds must be an array of at most ${GROUNDING_MAX_KB_DOC_IDS} UUIDs`,
      });
    }

    const seen = new Set<string>();
    const out: string[] = [];
    for (const raw of rawIds) {
      if (!isUuidShape(raw)) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: "Each kbDocIds entry must be a valid UUID shape",
        });
      }
      const normalized = raw.toLowerCase();
      if (!seen.has(normalized)) {
        seen.add(normalized);
        out.push(raw);
      }
    }
    return out;
  }

  private async loadVisibleKbDocSources(
    user: RequestUser,
    requestedIds: readonly string[],
    startOffset: number,
  ): Promise<GroundingVerificationSource[]> {
    const isAdmin = !isApiKeyUser(user) && user.role === UserRole.ADMIN;
    const userId = isApiKeyUser(user) ? user.userId : user.id;

    if (!Number.isInteger(userId) || userId <= 0) {
      return [];
    }

    const memberProjectIds = isAdmin
      ? []
      : await this.getMemberProjectIds(userId);
    const memberProjectSet = new Set(memberProjectIds);

    const params: unknown[] = [];
    const bind = (value: unknown): string => {
      params.push(value);
      return `$${params.length}`;
    };

    const idListParam = bind(requestedIds);
    const visibilitySql = isAdmin
      ? "TRUE"
      : this.buildVisibilitySql(userId, memberProjectIds, bind);

    const sql =
      `SELECT d."id" AS "id", d."title" AS "title", d."content" AS "content", ` +
      `d."visibility" AS "visibility", d."ownerUserId" AS "ownerUserId", ` +
      `d."aclUserIds" AS "aclUserIds", d."projectId" AS "projectId", ` +
      `d."sensitivity" AS "sensitivity", d."archivedAt" AS "archivedAt" ` +
      `FROM "kb_docs" d ` +
      `WHERE d."archivedAt" IS NULL ` +
      `AND d."id" = ANY(CAST(${idListParam} AS uuid[])) ` +
      `AND ${visibilitySql}`;

    const rows = (await this.dataSource.query(
      sql,
      params,
    )) as KbDocVisibilityRow[];
    if (!Array.isArray(rows) || rows.length === 0) {
      return [];
    }

    const requestedLowerSet = new Set(
      requestedIds.map((id) => id.toLowerCase()),
    );
    const visibleByLowerId = new Map<string, KbDocVisibilityRow>();

    for (const row of rows) {
      if (!row || typeof row.id !== "string") continue;
      if (
        !this.isDocRowVisible(
          row,
          userId,
          isAdmin,
          memberProjectSet,
          requestedLowerSet,
        )
      ) {
        continue;
      }
      visibleByLowerId.set(row.id.toLowerCase(), row);
    }

    const out: GroundingVerificationSource[] = [];
    for (const reqId of requestedIds) {
      const row = visibleByLowerId.get(reqId.toLowerCase());
      if (!row) continue;
      const citationIndex = startOffset + out.length + 1;
      out.push({
        citationIndex,
        origin: "kb_doc",
        docId: String(row.id),
        chunkId: null,
        title: String(row.title ?? "").trim() || `KB Doc #${citationIndex}`,
        content: String(row.content ?? ""),
        sensitivity: normalizeKbDocSensitivity(row.sensitivity),
      });
    }
    return out;
  }

  private buildVisibilitySql(
    userId: number,
    memberProjectIds: readonly string[],
    bind: (value: unknown) => string,
  ): string {
    const clauses = [
      `d."visibility" = 'authenticated'`,
      `d."ownerUserId" = ${bind(userId)}`,
      `d."aclUserIds" @> CAST(${bind(JSON.stringify([userId]))} AS jsonb)`,
    ];
    if (memberProjectIds.length > 0) {
      clauses.push(
        `(d."visibility" = 'project' AND d."projectId" = ANY(CAST(${bind(
          memberProjectIds,
        )} AS uuid[])))`,
      );
    }
    return `(${clauses.join(" OR ")})`;
  }

  /**
   * Defense-in-depth JS visibility guard (fail-closed for non-ADMIN):
   * guarantees archived, unrequested, or unauthorized KB docs never enter verification.
   */
  private isDocRowVisible(
    row: KbDocVisibilityRow,
    userId: number,
    isAdmin: boolean,
    memberProjectSet: ReadonlySet<string>,
    requestedLowerSet: ReadonlySet<string>,
  ): boolean {
    if (row.archivedAt) return false;
    if (!requestedLowerSet.has(row.id.toLowerCase())) return false;
    if (isAdmin) return true;

    if (row.visibility === "authenticated") return true;
    if (Number(row.ownerUserId) === userId) return true;
    if (parseAclUserIds(row.aclUserIds).includes(userId)) return true;
    if (
      row.visibility === "project" &&
      typeof row.projectId === "string" &&
      memberProjectSet.has(row.projectId)
    ) {
      return true;
    }
    return false;
  }

  private async getMemberProjectIds(userId: number): Promise<string[]> {
    const rows = (await this.dataSource.query(
      `SELECT "projectId" FROM "project_members" WHERE "userId" = $1`,
      [userId],
    )) as Array<{ projectId?: unknown }>;
    if (!Array.isArray(rows)) return [];
    return rows
      .map((r) => (typeof r?.projectId === "string" ? r.projectId : ""))
      .filter((id) => id.length > 0);
  }

  /** Fail-open metadata-only audit log (never records reply text or document content). */
  private async writeAudit(
    user: RequestUser,
    detail: Record<string, unknown>,
  ): Promise<void> {
    if (!this.audit) return;
    const userId = isApiKeyUser(user) ? user.userId : user.id;
    const username = isApiKeyUser(user)
      ? `apiKey:${user.keyPrefix}`
      : user.username;
    try {
      await this.audit.log({
        userId,
        username,
        action: "kb_retrieval.grounding_verify",
        resource: "kb-retrieval",
        detail,
      });
    } catch (err: unknown) {
      this.logger.warn(
        `kb-retrieval grounding_verify audit write failed (fail-open): ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }
}
