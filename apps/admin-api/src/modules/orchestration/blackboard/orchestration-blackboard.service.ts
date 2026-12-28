import { randomUUID } from "node:crypto";

import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectDataSource, InjectRepository } from "@nestjs/typeorm";
import { DataSource, Repository } from "typeorm";

import { isUuidShape } from "../../../common/decorators/is-uuid-shape.decorator";
import { AppError } from "../../../common/errors/app-error";
import { ErrorCode } from "../../../common/errors/error-codes";
import {
  isApiKeyUser,
  type RequestUser,
} from "../../../common/interfaces/auth-user.interface";
import { isUniqueViolation } from "../../../common/utils/pg-unique-violation.util";
import { AuditService } from "../../audit/audit.service";
import { UserRole } from "../../users/entities/user.entity";
import {
  normalizeBlackboardKey,
  sanitizeAndValidateBlackboardPayload,
} from "./blackboard-sanitizer.util";
import {
  type BlackboardBlockerDto,
  type BlackboardDeleteResponseDto,
  type BlackboardEntryViewDto,
  type BlackboardKindCountsDto,
  type BlackboardListResponseDto,
  type BlackboardSummaryResponseDto,
  type BlackboardVerdictCountsDto,
  type ListBlackboardEntriesQueryDto,
  type UpsertBlackboardEntryDto,
} from "./dto/orchestration-blackboard.dto";
import {
  BLACKBOARD_ENTRY_KINDS,
  BLACKBOARD_REVIEW_VERDICTS,
  OrchestrationBlackboardEntry,
  type BlackboardEntryKind,
  type BlackboardReviewVerdict,
} from "./entities/orchestration-blackboard-entry.entity";

const MAX_UNCONDITIONAL_UPSERT_ATTEMPTS = 3;

const SELECT_RUN_META_SQL = `
  SELECT r."id",
         r."graph_id",
         r."state",
         g."created_by" AS "graph_created_by",
         g."owner_employee_id" AS "graph_owner_employee_id"
    FROM "orchestration_run" r
    LEFT JOIN "orchestration_graph" g ON g."id" = r."graph_id"
   WHERE r."id" = $1::uuid
   LIMIT 1
`;

const CHECK_RUN_NODE_OWNERSHIP_SQL = `
  SELECT 1 AS "allowed"
    FROM "orchestration_node_run" nr
    LEFT JOIN "employee_node" en ON en."node_id" = nr."node_id"
   WHERE nr."run_id" = $1::uuid
     AND (
       nr."owner_user_id" = $2
       OR en."owner_user_id" = $2
       OR en."human_owner_user_id" = $2
     )
   LIMIT 1
`;

const CHECK_RUN_EMPLOYEE_GRANT_SQL = `
  SELECT 1 AS "allowed"
    FROM "employee_grant" eg
   WHERE eg."user_id" = $2
     AND eg."principal_kind" = 'user'
     AND eg."status" = 'active'
     AND (eg."expiry_at" IS NULL OR eg."expiry_at" > now())
     AND (
       eg."employee_id" = $3::uuid
       OR EXISTS (
         SELECT 1
           FROM "orchestration_node_run" nr
          WHERE nr."run_id" = $1::uuid
            AND nr."assigned_employee_id" = eg."employee_id"
       )
       OR EXISTS (
         SELECT 1
           FROM "orchestration_node_run" nr
           JOIN "employee_node" en ON en."node_id" = nr."node_id"
          WHERE nr."run_id" = $1::uuid
            AND en."employee_id" = eg."employee_id"
       )
     )
   LIMIT 1
`;

interface RunAccessMetaRow {
  id: string;
  graph_id: string;
  state: string;
  graph_created_by: number | string | null;
  graph_owner_employee_id: string | null;
}

interface NormalizedActor {
  userId: number;
  username: string;
  isAdmin: boolean;
}

function normalizeActor(
  actor: RequestUser | null | undefined,
): NormalizedActor {
  if (!actor || typeof actor !== "object") {
    throw new AppError("STATUS_FORBIDDEN", {
      detail: "Authenticated caller context is required.",
    });
  }
  if (isApiKeyUser(actor)) {
    const userId = parsePositiveInt(actor.userId);
    if (userId === null) {
      throw new AppError("STATUS_FORBIDDEN", {
        detail: "Invalid API key principal identity.",
      });
    }
    return {
      userId,
      username: `apikey:${actor.keyPrefix}`,
      isAdmin: false,
    };
  }
  const userId = parsePositiveInt(actor.id);
  if (userId === null) {
    throw new AppError("STATUS_FORBIDDEN", {
      detail: "Invalid user principal identity.",
    });
  }
  return {
    userId,
    username: actor.username || `user:${userId}`,
    isAdmin: actor.role === UserRole.ADMIN,
  };
}

function parsePositiveInt(raw: unknown): number | null {
  if (typeof raw === "number") {
    return Number.isInteger(raw) && raw > 0 ? raw : null;
  }
  if (typeof raw === "string" && /^\d+$/.test(raw.trim())) {
    const parsed = Number.parseInt(raw.trim(), 10);
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
  }
  return null;
}

function isPgUndefinedTableError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const rec = err as { code?: unknown; driverError?: { code?: unknown } };
  return rec.code === "42P01" || rec.driverError?.code === "42P01";
}

function toIsoString(value: Date | string | null | undefined): string {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "string" && value.length > 0) return value;
  return new Date().toISOString();
}

function parseConfidenceValue(
  raw: string | number | null | undefined,
): number | null {
  if (raw === null || raw === undefined || raw === "") return null;
  const num = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(num)) return null;
  return Math.round(num * 1000) / 1000;
}

function formatConfidenceForStorage(
  raw: number | null | undefined,
): string | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw < 0 || raw > 1) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: "confidence must be a finite number between 0 and 1.",
    });
  }
  return raw.toFixed(3);
}

function validateEntryKind(raw: unknown): BlackboardEntryKind {
  if (
    typeof raw !== "string" ||
    !(BLACKBOARD_ENTRY_KINDS as readonly string[]).includes(raw)
  ) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: `Invalid entryKind: expected one of ${BLACKBOARD_ENTRY_KINDS.join(", ")}.`,
    });
  }
  return raw as BlackboardEntryKind;
}

function validateReviewVerdict(raw: unknown): BlackboardReviewVerdict | null {
  if (raw === null || raw === undefined) return null;
  if (
    typeof raw !== "string" ||
    !(BLACKBOARD_REVIEW_VERDICTS as readonly string[]).includes(raw)
  ) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: `Invalid reviewVerdict: expected one of ${BLACKBOARD_REVIEW_VERDICTS.join(", ")}.`,
    });
  }
  return raw as BlackboardReviewVerdict;
}

function validateExpectedVersion(raw: unknown): number | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== "number" || !Number.isInteger(raw) || raw < 0) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: "expectedVersion must be a non-negative integer.",
    });
  }
  return raw;
}

function validateProducerEmployeeId(
  raw: string | null | undefined,
): string | null {
  if (raw === null || raw === undefined || raw === "") return null;
  if (!isUuidShape(raw)) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: "producerEmployeeId must be a valid UUID string.",
    });
  }
  return raw;
}

/**
 * Shared run-scoped multi-agent blackboard & structured peer-review service.
 *
 * Responsibilities:
 *  - Verifies `orchestration_run` existence (`404 ORCH_RUN_NOT_FOUND`) and
 *    fail-closed caller authorization (`ADMIN`, graph creator, run/node owner,
 *    or holder of an active grant for an employee participating in the run);
 *  - Enforces optimistic concurrency control via `expectedVersion` (409 on mismatch);
 *  - Enforces a strict 32 KiB UTF-8 payload cap on `valueJson` and scrubs
 *    secrets from `valueJson`, `summary`, and `producerNodeKey`;
 *  - Computes deterministic peer-review consensus summaries (`readyForMerge`,
 *    per-kind counts, verdict tallies, and ordered blockers);
 *  - Emits best-effort audit trails via `AuditService.log` for upserts/deletes.
 */
@Injectable()
export class OrchestrationBlackboardService {
  private readonly logger = new Logger(OrchestrationBlackboardService.name);

  constructor(
    @InjectRepository(OrchestrationBlackboardEntry)
    private readonly entryRepo: Repository<OrchestrationBlackboardEntry>,
    @InjectDataSource()
    private readonly dataSource: DataSource,
    @Optional()
    private readonly audit?: AuditService | null,
  ) {}

  async listEntries(
    runId: string,
    query: ListBlackboardEntriesQueryDto = {},
    actor?: RequestUser | null,
  ): Promise<BlackboardListResponseDto> {
    await this.assertRunAccess(runId, actor, "read");

    const where: Partial<OrchestrationBlackboardEntry> = { runId };
    if (query.entryKind !== undefined) {
      where.entryKind = validateEntryKind(query.entryKind);
    }
    if (query.reviewVerdict !== undefined) {
      const verdict = validateReviewVerdict(query.reviewVerdict);
      if (verdict) where.reviewVerdict = verdict;
    }
    if (query.producerNodeKey !== undefined) {
      const trimmed = query.producerNodeKey.trim();
      if (trimmed.length > 0) {
        where.producerNodeKey = trimmed;
      }
    }

    const rows = await this.entryRepo.find({
      where,
      order: { updatedAt: "DESC", entryKey: "ASC" },
    });

    const items = rows.map((row) => this.toView(row));
    return {
      runId,
      items,
      total: items.length,
    };
  }

  async getEntry(
    runId: string,
    key: string,
    actor?: RequestUser | null,
  ): Promise<BlackboardEntryViewDto> {
    await this.assertRunAccess(runId, actor, "read");
    const entryKey = normalizeBlackboardKey(key);
    const row = await this.entryRepo.findOne({ where: { runId, entryKey } });
    if (!row) {
      throw new AppError("STATUS_NOT_FOUND", {
        detail: `Blackboard entry "${entryKey}" was not found for run ${runId}.`,
      });
    }
    return this.toView(row);
  }

  async getSummary(
    runId: string,
    actor?: RequestUser | null,
  ): Promise<BlackboardSummaryResponseDto> {
    await this.assertRunAccess(runId, actor, "read");

    const rows = await this.entryRepo.find({
      where: { runId },
      order: { entryKey: "ASC" },
    });

    const byKind: BlackboardKindCountsDto = {
      fact: 0,
      hypothesis: 0,
      artifact_ref: 0,
      decision: 0,
      review_verdict: 0,
    };

    const verdicts: BlackboardVerdictCountsDto = {
      approve: 0,
      request_changes: 0,
      escalate: 0,
    };

    const blockers: BlackboardBlockerDto[] = [];

    for (const row of rows) {
      if (row.entryKind in byKind) {
        byKind[row.entryKind] += 1;
      }
      if (row.reviewVerdict === "approve") {
        verdicts.approve += 1;
      } else if (
        row.reviewVerdict === "request_changes" ||
        row.reviewVerdict === "escalate"
      ) {
        verdicts[row.reviewVerdict] += 1;
        blockers.push({
          entryKey: row.entryKey,
          entryKind: row.entryKind,
          reviewVerdict: row.reviewVerdict,
          version: row.version,
          summary: row.summary ?? null,
          producerNodeKey: row.producerNodeKey ?? null,
          producerEmployeeId: row.producerEmployeeId ?? null,
          updatedAt: toIsoString(row.updatedAt),
        });
      }
    }

    // Order blockers deterministically: escalations first, then request_changes, then key.
    blockers.sort((a, b) => {
      if (a.reviewVerdict !== b.reviewVerdict) {
        return a.reviewVerdict === "escalate" ? -1 : 1;
      }
      return a.entryKey.localeCompare(b.entryKey);
    });

    const readyForMerge = verdicts.approve > 0 && blockers.length === 0;

    return {
      runId,
      total: rows.length,
      byKind,
      verdicts,
      readyForMerge,
      blockers,
    };
  }

  async upsertEntry(
    runId: string,
    key: string,
    dto: UpsertBlackboardEntryDto,
    actor?: RequestUser | null,
  ): Promise<BlackboardEntryViewDto> {
    const caller = await this.assertRunAccess(runId, actor, "write");
    const entryKey = normalizeBlackboardKey(key);
    const expectedVersion = validateExpectedVersion(dto.expectedVersion);

    const validatedKind =
      dto.entryKind !== undefined
        ? validateEntryKind(dto.entryKind)
        : undefined;
    const validatedVerdict =
      dto.reviewVerdict !== undefined
        ? validateReviewVerdict(dto.reviewVerdict)
        : undefined;
    const validatedConfidence =
      dto.confidence !== undefined
        ? formatConfidenceForStorage(dto.confidence)
        : undefined;
    const validatedEmployeeId =
      dto.producerEmployeeId !== undefined
        ? validateProducerEmployeeId(dto.producerEmployeeId)
        : undefined;

    const sanitized = sanitizeAndValidateBlackboardPayload({
      valueJson: dto.valueJson !== undefined ? dto.valueJson : {},
      summary: dto.summary,
      producerNodeKey: dto.producerNodeKey,
    });

    const maxAttempts =
      expectedVersion === undefined ? MAX_UNCONDITIONAL_UPSERT_ATTEMPTS : 1;

    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      const existing = await this.entryRepo.findOne({
        where: { runId, entryKey },
      });

      if (!existing) {
        if (expectedVersion !== undefined && expectedVersion !== 0) {
          throw new AppError("STATUS_CONFLICT", {
            detail: `Optimistic version conflict for blackboard key "${entryKey}": expected version ${expectedVersion}, actual version 0 (entry does not exist).`,
          });
        }

        const now = new Date();
        const createdEntity = this.entryRepo.create({
          id: randomUUID(),
          runId,
          entryKey,
          entryKind: validatedKind ?? "fact",
          version: 1,
          valueJson: sanitized.valueJson,
          summary: dto.summary !== undefined ? sanitized.summary : null,
          producerNodeKey:
            dto.producerNodeKey !== undefined
              ? sanitized.producerNodeKey
              : null,
          producerEmployeeId:
            validatedEmployeeId !== undefined ? validatedEmployeeId : null,
          reviewVerdict:
            validatedVerdict !== undefined ? validatedVerdict : null,
          confidence:
            validatedConfidence !== undefined ? validatedConfidence : null,
          updatedBy: caller.userId,
          createdAt: now,
          updatedAt: now,
        });

        try {
          await this.entryRepo.insert(createdEntity);
        } catch (err) {
          if (isUniqueViolation(err)) {
            if (expectedVersion === 0) {
              const latest = await this.entryRepo.findOne({
                where: { runId, entryKey },
              });
              throw new AppError("STATUS_CONFLICT", {
                detail: `Optimistic version conflict for blackboard key "${entryKey}": expected version 0, actual version ${latest?.version ?? 1}.`,
              });
            }
            if (attempt + 1 < maxAttempts) {
              continue;
            }
            throw new AppError("STATUS_CONFLICT", {
              detail: `Concurrent write conflict while creating blackboard key "${entryKey}".`,
            });
          }
          throw err;
        }

        const persisted =
          (await this.entryRepo.findOne({ where: { id: createdEntity.id } })) ??
          createdEntity;
        await this.writeAudit({
          actor: caller,
          action: "orchestration.blackboard.upsert",
          runId,
          entryKey,
          detail: {
            runId,
            entryKey,
            entryKind: persisted.entryKind,
            version: persisted.version,
            reviewVerdict: persisted.reviewVerdict,
            producerNodeKey: persisted.producerNodeKey,
            producerEmployeeId: persisted.producerEmployeeId,
            operation: "create",
          },
        });
        return this.toView(persisted);
      }

      if (
        expectedVersion !== undefined &&
        existing.version !== expectedVersion
      ) {
        throw new AppError("STATUS_CONFLICT", {
          detail: `Optimistic version conflict for blackboard key "${entryKey}": expected version ${expectedVersion}, actual version ${existing.version}.`,
        });
      }

      const nextVersion = existing.version + 1;
      const now = new Date();
      const patch: Partial<OrchestrationBlackboardEntry> = {
        entryKind: validatedKind ?? existing.entryKind,
        version: nextVersion,
        valueJson:
          dto.valueJson !== undefined
            ? sanitized.valueJson
            : existing.valueJson,
        summary:
          dto.summary !== undefined ? sanitized.summary : existing.summary,
        producerNodeKey:
          dto.producerNodeKey !== undefined
            ? sanitized.producerNodeKey
            : existing.producerNodeKey,
        producerEmployeeId:
          validatedEmployeeId !== undefined
            ? validatedEmployeeId
            : existing.producerEmployeeId,
        reviewVerdict:
          validatedVerdict !== undefined
            ? validatedVerdict
            : existing.reviewVerdict,
        confidence:
          validatedConfidence !== undefined
            ? validatedConfidence
            : existing.confidence,
        updatedBy: caller.userId,
        updatedAt: now,
      };

      const updateResult = await this.entryRepo.update(
        { id: existing.id, version: existing.version },
        patch,
      );

      if ((updateResult.affected ?? 0) === 0) {
        if (expectedVersion !== undefined) {
          const latest = await this.entryRepo.findOne({
            where: { runId, entryKey },
          });
          throw new AppError("STATUS_CONFLICT", {
            detail: `Optimistic version conflict for blackboard key "${entryKey}": expected version ${expectedVersion}, actual version ${latest?.version ?? "unknown"}.`,
          });
        }
        if (attempt + 1 < maxAttempts) {
          continue;
        }
        throw new AppError("STATUS_CONFLICT", {
          detail: `Concurrent write conflict while updating blackboard key "${entryKey}".`,
        });
      }

      const updated: OrchestrationBlackboardEntry =
        (await this.entryRepo.findOne({ where: { id: existing.id } })) ?? {
          ...existing,
          ...patch,
          version: nextVersion,
          updatedAt: now,
        };

      await this.writeAudit({
        actor: caller,
        action: "orchestration.blackboard.upsert",
        runId,
        entryKey,
        detail: {
          runId,
          entryKey,
          entryKind: updated.entryKind,
          version: updated.version,
          previousVersion: existing.version,
          reviewVerdict: updated.reviewVerdict,
          producerNodeKey: updated.producerNodeKey,
          producerEmployeeId: updated.producerEmployeeId,
          operation: "update",
        },
      });
      return this.toView(updated);
    }

    throw new AppError("STATUS_CONFLICT", {
      detail: `Concurrent write conflict for blackboard key "${entryKey}".`,
    });
  }

  async deleteEntry(
    runId: string,
    key: string,
    actor?: RequestUser | null,
  ): Promise<BlackboardDeleteResponseDto> {
    const caller = await this.assertRunAccess(runId, actor, "write");
    if (!caller.isAdmin) {
      throw new AppError("STATUS_FORBIDDEN", {
        detail:
          "Only administrators may delete orchestration blackboard entries.",
      });
    }

    const entryKey = normalizeBlackboardKey(key);
    const existing = await this.entryRepo.findOne({
      where: { runId, entryKey },
    });
    if (!existing) {
      throw new AppError("STATUS_NOT_FOUND", {
        detail: `Blackboard entry "${entryKey}" was not found for run ${runId}.`,
      });
    }

    const result = await this.entryRepo.delete({ id: existing.id });
    if ((result.affected ?? 0) === 0) {
      throw new AppError("STATUS_NOT_FOUND", {
        detail: `Blackboard entry "${entryKey}" was not found for run ${runId}.`,
      });
    }

    await this.writeAudit({
      actor: caller,
      action: "orchestration.blackboard.delete",
      runId,
      entryKey,
      detail: {
        runId,
        entryKey,
        entryKind: existing.entryKind,
        version: existing.version,
        reviewVerdict: existing.reviewVerdict,
        operation: "delete",
      },
    });

    return {
      deleted: true,
      key: entryKey,
    };
  }

  private async assertRunAccess(
    runId: string,
    actor: RequestUser | null | undefined,
    mode: "read" | "write" = "read",
  ): Promise<NormalizedActor> {
    if (!isUuidShape(runId)) {
      throw new AppError(ErrorCode.INVALID_VALUE_FORMAT);
    }
    const caller = normalizeActor(actor);

    const runRows = (await this.dataSource.query(SELECT_RUN_META_SQL, [
      runId,
    ])) as RunAccessMetaRow[];
    const run = Array.isArray(runRows) ? runRows[0] : undefined;
    if (!run) {
      throw new AppError(ErrorCode.ORCH_RUN_NOT_FOUND, { runId });
    }

    if (caller.isAdmin) {
      return caller;
    }

    const graphCreatorId = parsePositiveInt(run.graph_created_by);
    if (graphCreatorId !== null && graphCreatorId === caller.userId) {
      return caller;
    }

    const nodeOwnershipRows = (await this.dataSource.query(
      CHECK_RUN_NODE_OWNERSHIP_SQL,
      [runId, caller.userId],
    )) as Array<{ allowed?: unknown }>;
    if (Array.isArray(nodeOwnershipRows) && nodeOwnershipRows.length > 0) {
      return caller;
    }

    if (mode === "read") {
      try {
        const grantRows = (await this.dataSource.query(
          CHECK_RUN_EMPLOYEE_GRANT_SQL,
          [runId, caller.userId, run.graph_owner_employee_id ?? null],
        )) as Array<{ allowed?: unknown }>;
        if (Array.isArray(grantRows) && grantRows.length > 0) {
          return caller;
        }
      } catch (err) {
        if (!isPgUndefinedTableError(err)) {
          throw err;
        }
      }
    }

    throw new AppError("STATUS_FORBIDDEN", {
      detail:
        mode === "write"
          ? `Caller does not have write access to orchestration run ${runId}.`
          : `Caller does not have access to orchestration run ${runId}.`,
    });
  }

  private toView(row: OrchestrationBlackboardEntry): BlackboardEntryViewDto {
    return {
      id: row.id,
      runId: row.runId,
      entryKey: row.entryKey,
      entryKind: row.entryKind,
      version: Number(row.version),
      valueJson:
        row.valueJson &&
        typeof row.valueJson === "object" &&
        !Array.isArray(row.valueJson)
          ? row.valueJson
          : {},
      summary: row.summary ?? null,
      producerNodeKey: row.producerNodeKey ?? null,
      producerEmployeeId: row.producerEmployeeId ?? null,
      reviewVerdict: row.reviewVerdict ?? null,
      confidence: parseConfidenceValue(row.confidence),
      updatedBy:
        row.updatedBy === null || row.updatedBy === undefined
          ? null
          : Number(row.updatedBy),
      createdAt: toIsoString(row.createdAt),
      updatedAt: toIsoString(row.updatedAt),
    };
  }

  private async writeAudit(input: {
    actor: NormalizedActor;
    action:
      "orchestration.blackboard.upsert" | "orchestration.blackboard.delete";
    runId: string;
    entryKey: string;
    detail: Record<string, unknown>;
  }): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log({
        userId: input.actor.userId,
        username: input.actor.username,
        action: input.action,
        resource: "orchestration_blackboard",
        resourceId: `${input.runId}:${input.entryKey}`,
        detail: input.detail,
        result: "success",
      });
    } catch (err: unknown) {
      this.logger.warn(
        `Blackboard audit log write failed (${input.action} ${input.runId}:${input.entryKey}): ` +
          (err instanceof Error ? err.message : String(err)),
      );
    }
  }
}
