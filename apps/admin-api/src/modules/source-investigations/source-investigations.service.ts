// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1193 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { Inject, Injectable, Logger, Optional } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { InjectRepository } from "@nestjs/typeorm";
import axios from "axios";
import { FindOptionsWhere, Repository } from "typeorm";

import { isUuidShape } from "../../common/decorators/is-uuid-shape.decorator";
import { AppError } from "../../common/errors/app-error";
import {
  isApiKeyUser,
  type RequestUser,
} from "../../common/interfaces/auth-user.interface";
import {
  assertAndPinHttpUrl,
  assertSafeHttpUrl,
  pinnedAxiosConfig,
  stripUserinfo,
} from "../../common/utils/safe-http.util";
import { sanitizeSecrets } from "../../common/utils/sanitize-secrets.util";
import { AuditService, type AuditLogPayload } from "../audit/audit.service";
import {
  isProjectRole,
  ProjectMember,
} from "../project/entities/project-member.entity";
import { UserRole } from "../users/entities/user.entity";
import {
  CreateSourceInvestigationDto,
  DEFAULT_INVESTIGATION_LIST_LIMIT,
  ExecuteSourceWritebackDto,
  ExecuteSourceWritebackResponseDto,
  ListSourceInvestigationsQueryDto,
  MAX_INVESTIGATION_LIST_LIMIT,
  PreviewSourceWritebackDto,
  ReconcileSourceInvestigationDto,
  ReconcileSourceInvestigationResponseDto,
  ResumeSourceInvestigationDto,
  SourceInvestigationDetailDto,
  SourceInvestigationListResponseDto,
  SourceInvestigationRunViewDto,
  SourceWritebackLogViewDto,
  SourceWritebackPreviewDto,
} from "./dto/source-investigations.dto";
import {
  SOURCE_INVESTIGATION_AUDIT_ACTIONS,
  SOURCE_INVESTIGATION_AUDIT_RESOURCE,
  SOURCE_INVESTIGATION_KINDS,
  SOURCE_INVESTIGATION_STATUSES,
  SourceInvestigationRun,
  type ExternalSourceFacts,
  type SourceInvestigationKind,
  type SourceInvestigationStatus,
} from "./entities/source-investigation-run.entity";
import {
  SOURCE_WRITEBACK_ORIGINS,
  SourceWritebackLog,
  type SourceWritebackOrigin,
  type SourceWritebackOutcome,
} from "./entities/source-writeback-log.entity";
import {
  BOT_ATTRIBUTION_MARKER,
  MAX_TARGET_STATUS_LENGTH,
  MAX_WRITEBACK_COMMENT_LENGTH,
  normalizeExternalSourceFacts,
  prepareRedactedWriteback,
  reconcileExternalSourceFacts,
} from "./source-investigations.util";

const MAX_EXTERNAL_ITEM_KEY_LEN = 160;
const MAX_EXTERNAL_URL_LEN = 512;
const MAX_TITLE_LEN = 240;
const MAX_TARGET_URL_LEN = 512;
const WRITEBACK_HTTP_TIMEOUT_MS = 10_000;
const WRITEBACK_HTTP_MAX_BYTES = 64 * 1024;
const SINGLE_LINE_CONTROL_CHARS_RE = /[\u0000-\u001F\u007F]/;

/**
 * Optional DI token allowing unit tests to override SSRF URL validation
 * without weakening production defaults (defaults to `assertSafeHttpUrl`).
 */
export const SOURCE_INVESTIGATION_URL_VALIDATOR = Symbol(
  "SOURCE_INVESTIGATION_URL_VALIDATOR",
);

export type SourceInvestigationUrlValidator = (
  rawUrl: string,
  opts?: { allowPrivateNetwork?: boolean },
) => Promise<URL>;

export interface SourceWritebackHttpDispatchRequest {
  targetUrl: string;
  payload: Record<string, unknown>;
  headers: Record<string, string>;
}

export interface SourceWritebackHttpDispatchResult {
  ok: boolean;
  httpStatus: number | null;
  error: string | null;
}

/**
 * Optional DI token allowing unit tests to inject a deterministic outbound
 * HTTP dispatcher for writeback execution.
 */
export const SOURCE_INVESTIGATION_HTTP_DISPATCHER = Symbol(
  "SOURCE_INVESTIGATION_HTTP_DISPATCHER",
);

export type SourceInvestigationHttpDispatcher = (
  req: SourceWritebackHttpDispatchRequest,
) => Promise<SourceWritebackHttpDispatchResult>;

interface ResolvedActor {
  userId: number | null;
  username: string;
  isAdmin: boolean;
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

function toIso(
  value: Date | string | null | undefined,
  fallback: Date = new Date(),
): string {
  if (!value) return fallback.toISOString();
  const dt = value instanceof Date ? value : new Date(value);
  return Number.isNaN(dt.getTime()) ? fallback.toISOString() : dt.toISOString();
}

function cloneFacts(
  facts: ExternalSourceFacts | null | undefined,
): ExternalSourceFacts {
  return normalizeExternalSourceFacts(facts);
}

function compareRunsNewestFirst(
  a: SourceInvestigationRun,
  b: SourceInvestigationRun,
): number {
  const aUpdated = a.updatedAt ? new Date(a.updatedAt).getTime() : 0;
  const bUpdated = b.updatedAt ? new Date(b.updatedAt).getTime() : 0;
  if (bUpdated !== aUpdated) return bUpdated - aUpdated;
  const aCreated = a.createdAt ? new Date(a.createdAt).getTime() : 0;
  const bCreated = b.createdAt ? new Date(b.createdAt).getTime() : 0;
  if (bCreated !== aCreated) return bCreated - aCreated;
  return b.id.localeCompare(a.id);
}

function compareLogsNewestFirst(
  a: SourceWritebackLog,
  b: SourceWritebackLog,
): number {
  const aTime = a.createdAt ? new Date(a.createdAt).getTime() : 0;
  const bTime = b.createdAt ? new Date(b.createdAt).getTime() : 0;
  if (bTime !== aTime) return bTime - aTime;
  return b.id.localeCompare(a.id);
}

@Injectable()
export class SourceInvestigationsService {
  private readonly logger = new Logger(SourceInvestigationsService.name);

  constructor(
    @InjectRepository(SourceInvestigationRun)
    private readonly runRepo: Repository<SourceInvestigationRun>,
    @InjectRepository(SourceWritebackLog)
    private readonly writebackLogRepo: Repository<SourceWritebackLog>,
    @Optional()
    @InjectRepository(ProjectMember)
    private readonly projectMemberRepo: Repository<ProjectMember> | null = null,
    @Optional()
    private readonly config: ConfigService | null = null,
    @Optional()
    private readonly audit: AuditService | null = null,
    @Optional()
    @Inject(SOURCE_INVESTIGATION_URL_VALIDATOR)
    private readonly urlValidator?: SourceInvestigationUrlValidator,
    @Optional()
    @Inject(SOURCE_INVESTIGATION_HTTP_DISPATCHER)
    private readonly httpDispatcher?: SourceInvestigationHttpDispatcher,
  ) {}

  // ─── List & Detail Read Paths ──────────────────────────────────────────────

  /**
   * Lists external source investigation runs visible to the caller.
   *
   * Scoping policy:
   *  - Global `ADMIN`: all runs;
   *  - Non-`ADMIN`: creator (`createdBy === actor.userId`) OR member of
   *    `run.projectId` via `project_members` (fail-closed on lookup failure).
   */
  async listInvestigations(
    user: RequestUser,
    query: ListSourceInvestigationsQueryDto = {},
  ): Promise<SourceInvestigationListResponseDto> {
    const actor = this.resolveActor(user);

    const sourceKind =
      query.sourceKind !== undefined && (query.sourceKind as string) !== ""
        ? this.assertValidSourceKind(query.sourceKind)
        : undefined;
    const status =
      query.status !== undefined && (query.status as string) !== ""
        ? this.assertValidStatus(query.status)
        : undefined;
    const projectId =
      query.projectId !== undefined && query.projectId !== ""
        ? this.requireUuid(query.projectId, "projectId")
        : undefined;
    const externalItemKeyFilter =
      typeof query.externalItemKey === "string" &&
      query.externalItemKey.trim().length > 0
        ? query.externalItemKey.trim().toLowerCase()
        : undefined;
    const limit = this.normalizeListLimit(query.limit);

    const where: FindOptionsWhere<SourceInvestigationRun> = {};
    if (sourceKind) where.sourceKind = sourceKind;
    if (status) where.status = status;
    if (projectId) where.projectId = projectId;

    const candidates = await this.runRepo.find({ where });

    let memberProjectIds: Set<string> = new Set();
    if (!actor.isAdmin) {
      const needsMembershipLookup = candidates.some(
        (row) => row.projectId !== null && row.createdBy !== actor.userId,
      );
      if (needsMembershipLookup) {
        memberProjectIds = await this.listUserProjectIds(actor.userId);
      }
    }

    const visible = candidates
      .filter((row) => {
        if (sourceKind && row.sourceKind !== sourceKind) return false;
        if (status && row.status !== status) return false;
        if (projectId && row.projectId !== projectId) return false;
        if (
          externalItemKeyFilter &&
          !row.externalItemKey.toLowerCase().includes(externalItemKeyFilter)
        ) {
          return false;
        }
        if (actor.isAdmin) return true;
        if (actor.userId !== null && row.createdBy === actor.userId) {
          return true;
        }
        if (row.projectId !== null && memberProjectIds.has(row.projectId)) {
          return true;
        }
        return false;
      })
      .sort(compareRunsNewestFirst);

    return {
      items: visible.slice(0, limit).map((row) => this.toRunView(row)),
      total: visible.length,
    };
  }

  /**
   * Returns a single investigation run together with its append-only
   * `writebackLogs` (newest-first). Enforces project/creator visibility for
   * non-ADMIN callers (returns 404 when absent or unauthorized to avoid an
   * existence oracle).
   */
  async getInvestigationDetail(
    user: RequestUser,
    investigationId: string,
  ): Promise<SourceInvestigationDetailDto> {
    const actor = this.resolveActor(user);
    const id = this.requireUuid(investigationId, "id");
    const run = await this.findVisibleRunOrThrow(actor, id);
    const logs = await this.writebackLogRepo.find({
      where: { investigationId: run.id },
      order: { createdAt: "DESC" },
    });

    return {
      ...this.toRunView(run),
      writebackLogs: [...logs]
        .sort(compareLogsNewestFirst)
        .map((row) => this.toWritebackLogView(row)),
    };
  }

  // ─── Create / Bind Investigation Run ───────────────────────────────────────

  /**
   * Creates and binds a new external issue/alert investigation run with initial
   * `startFacts`, persisting scrubbed draft fields and writing audit action
   * `source_investigation.create`.
   */
  async createInvestigation(
    dto: CreateSourceInvestigationDto,
    user: RequestUser,
  ): Promise<SourceInvestigationRunViewDto> {
    const actor = this.resolveActor(user);

    const sourceKind = this.assertValidSourceKind(dto?.sourceKind);
    const externalItemKey = this.requireCleanSingleLine(
      dto?.externalItemKey,
      MAX_EXTERNAL_ITEM_KEY_LEN,
      "externalItemKey",
    );
    const title = sanitizeSecrets(
      this.requireCleanSingleLine(dto?.title, MAX_TITLE_LEN, "title"),
      { maxLength: MAX_TITLE_LEN },
    );
    const externalUrl = this.validateOptionalExternalUrl(dto?.externalUrl);
    const sessionId = this.normalizeOptionalUuid(dto?.sessionId, "sessionId");
    const employeeId = this.normalizeOptionalUuid(
      dto?.employeeId,
      "employeeId",
    );
    const projectId = this.normalizeOptionalUuid(dto?.projectId, "projectId");

    if (projectId !== null && !actor.isAdmin) {
      const canWrite = await this.hasProjectWriteRole(actor.userId, projectId);
      if (!canWrite) {
        throw new AppError("STATUS_FORBIDDEN", {
          detail:
            "Only project editors/admins or administrators can bind an investigation to this project.",
        });
      }
    }

    const startFacts = normalizeExternalSourceFacts(dto?.startFacts);
    const draftWritebackComment = this.normalizeOptionalDraftComment(
      dto?.draftWritebackComment,
    );
    const draftTargetStatus = this.normalizeOptionalTargetStatus(
      dto?.draftTargetStatus,
    );

    const entity = this.runRepo.create({
      sourceKind,
      externalItemKey,
      externalUrl,
      title,
      sessionId,
      employeeId,
      projectId,
      status: "active",
      startFactsJson: cloneFacts(startFacts),
      latestFactsJson: cloneFacts(startFacts),
      reconcileStopReason: null,
      draftWritebackComment,
      draftTargetStatus,
      createdBy: actor.userId,
    });

    const saved = await this.runRepo.save(entity);

    await this.writeAudit(actor, {
      action: SOURCE_INVESTIGATION_AUDIT_ACTIONS.CREATE,
      resource: SOURCE_INVESTIGATION_AUDIT_RESOURCE,
      resourceId: saved.id,
      detail: {
        sourceKind: saved.sourceKind,
        externalItemKey: saved.externalItemKey,
        projectId: saved.projectId,
        sessionId: saved.sessionId,
        employeeId: saved.employeeId,
        startState: saved.startFactsJson?.state ?? null,
        startAssignee: saved.startFactsJson?.assignee ?? null,
      },
    });

    return this.toRunView(saved);
  }

  // ─── Mid-Run Drift Reconciliation & Resume ─────────────────────────────────

  /**
   * Reconciles newly observed external ticket/alert facts against `startFactsJson`.
   * Always records `latestFactsJson`; if blocking drift is detected (closed/resolved
   * or reassigned to a human), transitions `status = 'paused_drift'` and persists
   * `reconcileStopReason`.
   */
  async reconcileInvestigation(
    investigationId: string,
    dto: ReconcileSourceInvestigationDto,
    user: RequestUser,
  ): Promise<ReconcileSourceInvestigationResponseDto> {
    const actor = this.resolveActor(user);
    const id = this.requireUuid(investigationId, "id");
    if (
      !dto ||
      !dto.currentFacts ||
      typeof dto.currentFacts !== "object" ||
      Array.isArray(dto.currentFacts)
    ) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "currentFacts must be an object.",
      });
    }

    const run = await this.findVisibleRunOrThrow(actor, id);
    await this.assertCanMutateRun(actor, run, "reconcile this investigation");
    const normalizedCurrent = normalizeExternalSourceFacts(dto.currentFacts);
    const result = reconcileExternalSourceFacts(
      run.startFactsJson,
      normalizedCurrent,
    );

    run.latestFactsJson = cloneFacts(normalizedCurrent);
    if (result.action === "pause") {
      run.status = "paused_drift";
      run.reconcileStopReason = result.reason;
    }

    const saved = await this.runRepo.save(run);

    await this.writeAudit(actor, {
      action: SOURCE_INVESTIGATION_AUDIT_ACTIONS.RECONCILE,
      resource: SOURCE_INVESTIGATION_AUDIT_RESOURCE,
      resourceId: saved.id,
      detail: {
        sourceKind: saved.sourceKind,
        externalItemKey: saved.externalItemKey,
        action: result.action,
        status: saved.status,
        diffCount: result.diffs.length,
        changedFields: result.diffs.map((d) => d.field),
        reconcileStopReason: saved.reconcileStopReason,
      },
    });

    return {
      action: result.action,
      reason: result.reason,
      diffs: result.diffs,
      investigation: this.toRunView(saved),
    };
  }

  /**
   * Operator resume after mid-run drift: refreshes `startFactsJson = latestFactsJson`,
   * transitions `status = 'active'`, clears `reconcileStopReason`, and audits
   * `source_investigation.resume`.
   */
  async resumeInvestigation(
    investigationId: string,
    dto: ResumeSourceInvestigationDto = {},
    user: RequestUser,
  ): Promise<SourceInvestigationRunViewDto> {
    const actor = this.resolveActor(user);
    const id = this.requireUuid(investigationId, "id");
    const run = await this.findVisibleRunOrThrow(actor, id);
    await this.assertCanMutateRun(actor, run, "resume this investigation");

    if (run.status === "closed") {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "Closed investigations cannot be resumed.",
      });
    }

    const previousStatus = run.status;
    const previousReason = run.reconcileStopReason;

    if (
      dto?.latestFacts &&
      typeof dto.latestFacts === "object" &&
      !Array.isArray(dto.latestFacts)
    ) {
      run.latestFactsJson = normalizeExternalSourceFacts(dto.latestFacts);
    }

    run.startFactsJson = cloneFacts(run.latestFactsJson);
    run.status = "active";
    run.reconcileStopReason = null;

    const saved = await this.runRepo.save(run);

    const safeNote =
      typeof dto?.note === "string" && dto.note.trim().length > 0
        ? sanitizeSecrets(dto.note.trim(), { maxLength: 500 })
        : null;

    await this.writeAudit(actor, {
      action: SOURCE_INVESTIGATION_AUDIT_ACTIONS.RESUME,
      resource: SOURCE_INVESTIGATION_AUDIT_RESOURCE,
      resourceId: saved.id,
      detail: {
        sourceKind: saved.sourceKind,
        externalItemKey: saved.externalItemKey,
        previousStatus,
        previousStopReason: previousReason,
        note: safeNote,
      },
    });

    return this.toRunView(saved);
  }

  // ─── Governed Writeback Preview & Execution ────────────────────────────────

  /**
   * Zero-external-call redacted writeback preview with deterministic SHA-256
   * payload digest and secret-leak warnings.
   */
  async previewWriteback(
    investigationId: string,
    dto: PreviewSourceWritebackDto = {},
    user: RequestUser,
  ): Promise<SourceWritebackPreviewDto> {
    const actor = this.resolveActor(user);
    const id = this.requireUuid(investigationId, "id");
    const run = await this.findVisibleRunOrThrow(actor, id);
    if (dto?.saveDraft === true) {
      await this.assertCanMutateRun(
        actor,
        run,
        "save a writeback draft on this investigation",
      );
    }

    const rawComment = this.resolveWritebackCommentOrThrow(
      dto?.comment,
      run.draftWritebackComment,
    );
    const rawTargetStatus =
      dto?.targetStatus !== undefined
        ? dto.targetStatus
        : run.draftTargetStatus;

    const prepared = prepareRedactedWriteback({
      comment: rawComment,
      targetStatus: rawTargetStatus,
      sourceKind: run.sourceKind,
      externalItemKey: run.externalItemKey,
    });

    if (dto?.saveDraft === true) {
      run.draftWritebackComment = prepared.redactedComment;
      run.draftTargetStatus = prepared.targetStatus;
      await this.runRepo.save(run);
    }

    return this.buildPreviewDto(run, prepared);
  }

  /**
   * Governed writeback execution (ADMIN only):
   *  - Scrubs comment & targetStatus via `prepareRedactedWriteback`;
   *  - Validates optional `targetUrl` via `assertSafeHttpUrl` (SSRF protection);
   *    on SSRF failure, appends a `blocked` log row, audits failure, and throws;
   *  - If investigation is paused due to mid-run drift (`status === 'paused_drift'`)
   *    and not a dry-run, blocks execution with `outcome = 'blocked'` without
   *    making any external call;
   *  - If `dryRun === true`, appends a `preview` log row with zero external calls
   *    and leaves `investigation.status` unchanged;
   *  - Otherwise dispatches to `targetUrl` (if provided) via DNS-pinned HTTP POST,
   *    appends `source_writeback_logs` row (`succeeded` or `failed`), transitions
   *    `status = 'written_back'` on success, and audits `source_investigation.writeback_execute`.
   */
  async executeWriteback(
    investigationId: string,
    dto: ExecuteSourceWritebackDto = {},
    user: RequestUser,
  ): Promise<ExecuteSourceWritebackResponseDto> {
    const actor = this.resolveActor(user);
    if (!actor.isAdmin) {
      throw new AppError("STATUS_FORBIDDEN", {
        detail: "Only administrators can execute writeback.",
      });
    }

    const id = this.requireUuid(investigationId, "id");
    const run = await this.runRepo.findOne({ where: { id } });
    if (!run) {
      throw new AppError("STATUS_NOT_FOUND", {
        detail: `Source investigation '${id}' not found.`,
      });
    }
    if (run.status === "closed") {
      throw new AppError("STATUS_CONFLICT", {
        detail: "Closed investigations cannot be written back or reopened.",
      });
    }

    const rawComment = this.resolveWritebackCommentOrThrow(
      dto?.comment,
      run.draftWritebackComment,
    );
    const rawTargetStatus =
      dto?.targetStatus !== undefined
        ? dto.targetStatus
        : run.draftTargetStatus;
    const origin = this.normalizeOrigin(dto?.origin);
    const dryRun = dto?.dryRun === true;
    const blockOnSecretWarnings = dto?.blockOnSecretWarnings === true;

    const prepared = prepareRedactedWriteback({
      comment: rawComment,
      targetStatus: rawTargetStatus,
      sourceKind: run.sourceKind,
      externalItemKey: run.externalItemKey,
    });
    const preview = this.buildPreviewDto(run, prepared);

    // 1. Validate optional targetUrl via assertSafeHttpUrl BEFORE any execution.
    let validatedTargetUrl: string | null = null;
    if (
      dto?.targetUrl !== undefined &&
      dto.targetUrl !== null &&
      dto.targetUrl !== ""
    ) {
      try {
        validatedTargetUrl = await this.validateOutboundTargetUrl(
          dto.targetUrl,
        );
      } catch (err: unknown) {
        const safeUrlForLog = stripUserinfo(String(dto.targetUrl).trim()).slice(
          0,
          MAX_TARGET_URL_LEN,
        );
        await this.appendWritebackLog({
          investigationId: run.id,
          origin,
          targetUrl: safeUrlForLog || null,
          payloadSha256: prepared.payloadSha256,
          redactedComment: prepared.redactedComment,
          targetStatus: prepared.targetStatus,
          dryRun,
          httpStatus: null,
          outcome: "blocked",
          executedBy: actor.userId,
        });
        await this.writeAudit(actor, {
          action: SOURCE_INVESTIGATION_AUDIT_ACTIONS.WRITEBACK_EXECUTE,
          resource: SOURCE_INVESTIGATION_AUDIT_RESOURCE,
          resourceId: run.id,
          result: "failure",
          detail: {
            sourceKind: run.sourceKind,
            externalItemKey: run.externalItemKey,
            origin,
            dryRun,
            outcome: "blocked",
            blockedReason: "ssrf_validation_failed",
            targetUrl: safeUrlForLog || null,
            payloadSha256: prepared.payloadSha256,
          },
        });
        throw err;
      }
    }

    // 2. Dry-run preview execution path (zero external calls, no status transition).
    if (dryRun) {
      const log = await this.appendWritebackLog({
        investigationId: run.id,
        origin,
        targetUrl: validatedTargetUrl,
        payloadSha256: prepared.payloadSha256,
        redactedComment: prepared.redactedComment,
        targetStatus: prepared.targetStatus,
        dryRun: true,
        httpStatus: null,
        outcome: "preview",
        executedBy: actor.userId,
      });

      await this.writeAudit(actor, {
        action: SOURCE_INVESTIGATION_AUDIT_ACTIONS.WRITEBACK_EXECUTE,
        resource: SOURCE_INVESTIGATION_AUDIT_RESOURCE,
        resourceId: run.id,
        detail: {
          sourceKind: run.sourceKind,
          externalItemKey: run.externalItemKey,
          origin,
          dryRun: true,
          outcome: "preview",
          writebackLogId: log.id,
          payloadSha256: prepared.payloadSha256,
          hadSecretsRedacted: prepared.hadSecretsRedacted,
        },
      });

      return {
        investigation: this.toRunView(run),
        writebackLog: this.toWritebackLogView(log),
        preview,
        dispatched: false,
        blocked: false,
        error: null,
      };
    }

    // 3. Governance gates: drift-pause gate & optional strict secret-warning gate.
    let blockReason: string | null = null;
    if (run.status === "paused_drift") {
      blockReason =
        "Investigation is paused due to mid-run external drift; resume before executing writeback.";
    } else if (blockOnSecretWarnings && prepared.hadSecretsRedacted) {
      blockReason =
        "Writeback blocked by secret-leak policy because raw input contained redactable secrets.";
    }

    if (blockReason !== null) {
      const blockedLog = await this.appendWritebackLog({
        investigationId: run.id,
        origin,
        targetUrl: validatedTargetUrl,
        payloadSha256: prepared.payloadSha256,
        redactedComment: prepared.redactedComment,
        targetStatus: prepared.targetStatus,
        dryRun: false,
        httpStatus: null,
        outcome: "blocked",
        executedBy: actor.userId,
      });

      await this.writeAudit(actor, {
        action: SOURCE_INVESTIGATION_AUDIT_ACTIONS.WRITEBACK_EXECUTE,
        resource: SOURCE_INVESTIGATION_AUDIT_RESOURCE,
        resourceId: run.id,
        result: "failure",
        detail: {
          sourceKind: run.sourceKind,
          externalItemKey: run.externalItemKey,
          origin,
          dryRun: false,
          outcome: "blocked",
          blockedReason: blockReason,
          writebackLogId: blockedLog.id,
          payloadSha256: prepared.payloadSha256,
        },
      });

      return {
        investigation: this.toRunView(run),
        writebackLog: this.toWritebackLogView(blockedLog),
        preview: {
          ...preview,
          blockedReason: preview.blockedReason ?? blockReason,
        },
        dispatched: false,
        blocked: true,
        error: blockReason,
      };
    }

    // 4. Optional outbound HTTP dispatch when targetUrl is provided.
    let dispatched = false;
    let httpStatus: number | null = null;
    let outcome: SourceWritebackOutcome = "succeeded";
    let dispatchError: string | null = null;

    if (validatedTargetUrl !== null) {
      dispatched = true;
      const outboundPayload: Record<string, unknown> = {
        investigationId: run.id,
        sourceKind: run.sourceKind,
        externalItemKey: run.externalItemKey,
        comment: prepared.redactedComment,
        targetStatus: prepared.targetStatus,
        payloadSha256: prepared.payloadSha256,
        attribution: BOT_ATTRIBUTION_MARKER,
      };
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
        "User-Agent": "AutoCodeFlow-SourceInvestigation/1.0",
        "X-ACF-Payload-SHA256": prepared.payloadSha256,
      };

      const dispatchResult = await this.dispatchWritebackHttp({
        targetUrl: validatedTargetUrl,
        payload: outboundPayload,
        headers,
      });
      httpStatus = dispatchResult.httpStatus;
      if (dispatchResult.ok) {
        outcome = "succeeded";
      } else {
        outcome = "failed";
        dispatchError =
          dispatchResult.error ?? "Outbound writeback request failed.";
      }
    }

    const log = await this.appendWritebackLog({
      investigationId: run.id,
      origin,
      targetUrl: validatedTargetUrl,
      payloadSha256: prepared.payloadSha256,
      redactedComment: prepared.redactedComment,
      targetStatus: prepared.targetStatus,
      dryRun: false,
      httpStatus,
      outcome,
      executedBy: actor.userId,
    });

    run.draftWritebackComment = prepared.redactedComment;
    run.draftTargetStatus = prepared.targetStatus;
    if (outcome === "succeeded") {
      run.status = "written_back";
    }
    const savedRun = await this.runRepo.save(run);

    await this.writeAudit(actor, {
      action: SOURCE_INVESTIGATION_AUDIT_ACTIONS.WRITEBACK_EXECUTE,
      resource: SOURCE_INVESTIGATION_AUDIT_RESOURCE,
      resourceId: savedRun.id,
      result: outcome === "succeeded" ? "success" : "failure",
      detail: {
        sourceKind: savedRun.sourceKind,
        externalItemKey: savedRun.externalItemKey,
        origin,
        dryRun: false,
        outcome,
        httpStatus,
        dispatched,
        hasTargetUrl: validatedTargetUrl !== null,
        writebackLogId: log.id,
        payloadSha256: prepared.payloadSha256,
        hadSecretsRedacted: prepared.hadSecretsRedacted,
        secretWarningCount: prepared.secretWarnings.length,
        status: savedRun.status,
      },
    });

    return {
      investigation: this.toRunView(savedRun),
      writebackLog: this.toWritebackLogView(log),
      preview,
      dispatched,
      blocked: false,
      error: dispatchError,
    };
  }

  // ─── Internal Helpers: Auth, SSRF, HTTP, Mapping & Audit ───────────────────

  private ssrfOpts(): { allowPrivateNetwork: boolean } {
    return {
      allowPrivateNetwork:
        this.config?.get<boolean>("eventWebhook.allowPrivateNetwork") === true,
    };
  }

  private async validateOutboundTargetUrl(rawUrl: string): Promise<string> {
    const trimmed = this.requireCleanSingleLine(
      rawUrl,
      MAX_TARGET_URL_LEN,
      "targetUrl",
    );
    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "targetUrl must be a valid http(s) URL.",
      });
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "targetUrl must use http or https protocol.",
      });
    }
    if (parsed.username || parsed.password) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "targetUrl must not embed URL credentials.",
      });
    }
    const validator = this.urlValidator ?? assertSafeHttpUrl;
    await validator(trimmed, this.ssrfOpts());
    return trimmed;
  }

  private async dispatchWritebackHttp(
    req: SourceWritebackHttpDispatchRequest,
  ): Promise<SourceWritebackHttpDispatchResult> {
    if (this.httpDispatcher) {
      return this.httpDispatcher(req);
    }
    try {
      const pinned = await assertAndPinHttpUrl(req.targetUrl, {
        allowPrivateNetwork: this.ssrfOpts().allowPrivateNetwork,
        policy: "webhook",
      });
      const response = await axios.post(req.targetUrl, req.payload, {
        ...pinnedAxiosConfig(pinned),
        headers: req.headers,
        timeout: WRITEBACK_HTTP_TIMEOUT_MS,
        maxRedirects: 0,
        maxContentLength: WRITEBACK_HTTP_MAX_BYTES,
        maxBodyLength: WRITEBACK_HTTP_MAX_BYTES,
        validateStatus: () => true,
      });
      const status =
        typeof response.status === "number" &&
        Number.isInteger(response.status) &&
        response.status >= 100 &&
        response.status <= 599
          ? response.status
          : null;
      if (status !== null && status >= 200 && status < 300) {
        return { ok: true, httpStatus: status, error: null };
      }
      return {
        ok: false,
        httpStatus: status,
        error: `Target endpoint responded with HTTP ${status ?? "unknown"}.`,
      };
    } catch (err: unknown) {
      const safeErr = sanitizeSecrets(
        err instanceof Error ? err.message : String(err),
        { maxLength: 240 },
      );
      return {
        ok: false,
        httpStatus: null,
        error: safeErr || "Outbound writeback request failed.",
      };
    }
  }

  private async appendWritebackLog(input: {
    investigationId: string;
    origin: SourceWritebackOrigin;
    targetUrl: string | null;
    payloadSha256: string;
    redactedComment: string;
    targetStatus: string | null;
    dryRun: boolean;
    httpStatus: number | null;
    outcome: SourceWritebackOutcome;
    executedBy: number | null;
  }): Promise<SourceWritebackLog> {
    const row = this.writebackLogRepo.create({
      investigationId: input.investigationId,
      origin: input.origin,
      targetUrl: input.targetUrl,
      payloadSha256: input.payloadSha256,
      redactedComment: input.redactedComment,
      targetStatus: input.targetStatus,
      dryRun: input.dryRun,
      httpStatus: input.httpStatus,
      outcome: input.outcome,
      executedBy: input.executedBy,
    });
    return this.writebackLogRepo.save(row);
  }

  private resolveActor(user: RequestUser | null | undefined): ResolvedActor {
    if (!user) {
      throw new AppError("STATUS_FORBIDDEN", {
        detail: "Authenticated principal is required.",
      });
    }
    if (isApiKeyUser(user)) {
      return {
        userId: parsePositiveIntUserId(user.userId),
        username: `apiKey:${user.keyPrefix}`,
        isAdmin: false,
      };
    }
    return {
      userId: parsePositiveIntUserId(user.id),
      username: user.username || `user:${user.id}`,
      isAdmin: user.role === UserRole.ADMIN,
    };
  }

  private async listUserProjectIds(
    userId: number | null,
  ): Promise<Set<string>> {
    if (userId === null || !this.projectMemberRepo) {
      return new Set();
    }
    try {
      const rows = await this.projectMemberRepo.find({
        where: { userId },
      });
      return new Set(
        rows
          .filter(
            (row) =>
              isProjectRole(row.role) && typeof row.projectId === "string",
          )
          .map((row) => row.projectId),
      );
    } catch (err: unknown) {
      const safeErr = sanitizeSecrets(
        err instanceof Error ? err.message : String(err),
        { maxLength: 200 },
      );
      this.logger.warn(
        `Project membership lookup failed (fail-closed) for user ${userId}: ${safeErr}`,
      );
      return new Set();
    }
  }

  private async hasProjectWriteRole(
    userId: number | null,
    projectId: string,
  ): Promise<boolean> {
    if (userId === null || !this.projectMemberRepo) {
      return false;
    }
    try {
      const row =
        typeof this.projectMemberRepo.findOne === "function"
          ? await this.projectMemberRepo.findOne({
              where: { projectId, userId },
            })
          : ((
              await this.projectMemberRepo.find({
                where: { projectId, userId },
              })
            )[0] ?? null);
      return !!row && (row.role === "editor" || row.role === "admin");
    } catch (err: unknown) {
      const safeErr = sanitizeSecrets(
        err instanceof Error ? err.message : String(err),
        { maxLength: 200 },
      );
      this.logger.warn(
        `Project write-role lookup failed (fail-closed) for user ${userId}: ${safeErr}`,
      );
      return false;
    }
  }

  private async assertCanMutateRun(
    actor: ResolvedActor,
    run: SourceInvestigationRun,
    actionDescription: string,
  ): Promise<void> {
    if (actor.isAdmin) {
      return;
    }
    if (actor.userId !== null && run.createdBy === actor.userId) {
      return;
    }
    if (
      run.projectId !== null &&
      (await this.hasProjectWriteRole(actor.userId, run.projectId))
    ) {
      return;
    }
    throw new AppError("STATUS_FORBIDDEN", {
      detail: `Only project editors/admins, the investigation creator, or administrators can ${actionDescription}.`,
    });
  }

  private async findVisibleRunOrThrow(
    actor: ResolvedActor,
    id: string,
  ): Promise<SourceInvestigationRun> {
    const run = await this.runRepo.findOne({ where: { id } });
    if (!run) {
      throw new AppError("STATUS_NOT_FOUND", {
        detail: `Source investigation '${id}' not found.`,
      });
    }
    if (actor.isAdmin) {
      return run;
    }
    if (actor.userId !== null && run.createdBy === actor.userId) {
      return run;
    }
    if (run.projectId !== null) {
      const memberProjects = await this.listUserProjectIds(actor.userId);
      if (memberProjects.has(run.projectId)) {
        return run;
      }
    }
    throw new AppError("STATUS_NOT_FOUND", {
      detail: `Source investigation '${id}' not found.`,
    });
  }

  private assertValidSourceKind(raw: unknown): SourceInvestigationKind {
    if (
      typeof raw !== "string" ||
      !(SOURCE_INVESTIGATION_KINDS as readonly string[]).includes(raw)
    ) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `sourceKind must be one of: ${SOURCE_INVESTIGATION_KINDS.join(", ")}`,
      });
    }
    return raw as SourceInvestigationKind;
  }

  private assertValidStatus(raw: unknown): SourceInvestigationStatus {
    if (
      typeof raw !== "string" ||
      !(SOURCE_INVESTIGATION_STATUSES as readonly string[]).includes(raw)
    ) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `status must be one of: ${SOURCE_INVESTIGATION_STATUSES.join(", ")}`,
      });
    }
    return raw as SourceInvestigationStatus;
  }

  private normalizeOrigin(raw: unknown): SourceWritebackOrigin {
    if (raw === undefined || raw === null || raw === "") {
      return "manual";
    }
    if (
      typeof raw !== "string" ||
      !(SOURCE_WRITEBACK_ORIGINS as readonly string[]).includes(raw)
    ) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `origin must be one of: ${SOURCE_WRITEBACK_ORIGINS.join(", ")}`,
      });
    }
    return raw as SourceWritebackOrigin;
  }

  private requireUuid(raw: unknown, field: string): string {
    if (typeof raw !== "string" || !isUuidShape(raw.trim())) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `${field} must be a valid UUID.`,
      });
    }
    return raw.trim();
  }

  private normalizeOptionalUuid(raw: unknown, field: string): string | null {
    if (raw === undefined || raw === null || raw === "") {
      return null;
    }
    return this.requireUuid(raw, field);
  }

  private requireCleanSingleLine(
    raw: unknown,
    maxLen: number,
    field: string,
  ): string {
    if (typeof raw !== "string") {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `${field} must be a non-empty string.`,
      });
    }
    const trimmed = raw.trim();
    if (!trimmed) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `${field} must not be empty.`,
      });
    }
    if (trimmed.length > maxLen) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `${field} must not exceed ${maxLen} characters.`,
      });
    }
    if (SINGLE_LINE_CONTROL_CHARS_RE.test(trimmed)) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `${field} must not contain control characters.`,
      });
    }
    return trimmed;
  }

  private validateOptionalExternalUrl(raw: unknown): string | null {
    if (raw === undefined || raw === null || raw === "") {
      return null;
    }
    const trimmed = this.requireCleanSingleLine(
      raw,
      MAX_EXTERNAL_URL_LEN,
      "externalUrl",
    );
    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "externalUrl must be a valid http(s) URL.",
      });
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "externalUrl must use http or https protocol.",
      });
    }
    if (parsed.username || parsed.password) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "externalUrl must not embed URL credentials.",
      });
    }
    return trimmed;
  }

  private normalizeOptionalDraftComment(raw: unknown): string | null {
    if (raw === undefined || raw === null) return null;
    if (typeof raw !== "string") {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "draftWritebackComment must be a string.",
      });
    }
    const trimmed = raw.trim();
    if (!trimmed) return null;
    if (trimmed.length > MAX_WRITEBACK_COMMENT_LENGTH) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `draftWritebackComment must not exceed ${MAX_WRITEBACK_COMMENT_LENGTH} characters.`,
      });
    }
    return sanitizeSecrets(trimmed, {
      maxLength: MAX_WRITEBACK_COMMENT_LENGTH,
    });
  }

  private normalizeOptionalTargetStatus(raw: unknown): string | null {
    if (raw === undefined || raw === null) return null;
    if (typeof raw !== "string") {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "draftTargetStatus must be a string.",
      });
    }
    const trimmed = raw.trim();
    if (!trimmed) return null;
    if (trimmed.length > MAX_TARGET_STATUS_LENGTH) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `draftTargetStatus must not exceed ${MAX_TARGET_STATUS_LENGTH} characters.`,
      });
    }
    if (SINGLE_LINE_CONTROL_CHARS_RE.test(trimmed)) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "draftTargetStatus must not contain control characters.",
      });
    }
    return sanitizeSecrets(trimmed, { maxLength: MAX_TARGET_STATUS_LENGTH });
  }

  private resolveWritebackCommentOrThrow(
    submitted: string | undefined,
    savedDraft: string | null,
  ): string {
    const candidate =
      submitted !== undefined ? String(submitted) : String(savedDraft ?? "");
    const trimmed = candidate.trim();
    if (!trimmed) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail:
          "Writeback comment must not be empty (provide comment or save a draft first).",
      });
    }
    if (trimmed.length > MAX_WRITEBACK_COMMENT_LENGTH) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `Writeback comment must not exceed ${MAX_WRITEBACK_COMMENT_LENGTH} characters.`,
      });
    }
    return trimmed;
  }

  private normalizeListLimit(raw: unknown): number {
    if (raw === undefined || raw === null) {
      return DEFAULT_INVESTIGATION_LIST_LIMIT;
    }
    const num = Number(raw);
    if (
      !Number.isInteger(num) ||
      num < 1 ||
      num > MAX_INVESTIGATION_LIST_LIMIT
    ) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `limit must be an integer between 1 and ${MAX_INVESTIGATION_LIST_LIMIT}.`,
      });
    }
    return num;
  }

  private buildPreviewDto(
    run: SourceInvestigationRun,
    prepared: ReturnType<typeof prepareRedactedWriteback>,
  ): SourceWritebackPreviewDto {
    const blockedByDrift = run.status === "paused_drift";
    const blockedReason = blockedByDrift
      ? (run.reconcileStopReason ??
        "Investigation is paused due to mid-run external drift.")
      : run.status === "closed"
        ? "Closed investigations cannot be written back or reopened."
        : null;

    return {
      investigationId: run.id,
      sourceKind: run.sourceKind,
      externalItemKey: run.externalItemKey,
      redactedComment: prepared.redactedComment,
      targetStatus: prepared.targetStatus,
      payloadSha256: prepared.payloadSha256,
      attributionMarker: prepared.attributionMarker,
      attributionAdded: prepared.attributionAdded,
      hadSecretsRedacted: prepared.hadSecretsRedacted,
      secretWarnings: prepared.secretWarnings,
      blockedByDrift,
      blockedReason,
    };
  }

  private toRunView(
    row: SourceInvestigationRun,
  ): SourceInvestigationRunViewDto {
    const now = new Date();
    return {
      id: row.id,
      sourceKind: row.sourceKind,
      externalItemKey: row.externalItemKey,
      externalUrl: row.externalUrl ? stripUserinfo(row.externalUrl) : null,
      title: row.title,
      sessionId: row.sessionId ?? null,
      employeeId: row.employeeId ?? null,
      projectId: row.projectId ?? null,
      status: row.status,
      startFacts: cloneFacts(row.startFactsJson),
      latestFacts: cloneFacts(row.latestFactsJson),
      reconcileStopReason: row.reconcileStopReason ?? null,
      draftWritebackComment: row.draftWritebackComment ?? null,
      draftTargetStatus: row.draftTargetStatus ?? null,
      createdBy: row.createdBy ?? null,
      createdAt: toIso(row.createdAt, now),
      updatedAt: toIso(row.updatedAt, now),
    };
  }

  private toWritebackLogView(
    row: SourceWritebackLog,
  ): SourceWritebackLogViewDto {
    return {
      id: row.id,
      investigationId: row.investigationId,
      origin: row.origin,
      targetUrl: row.targetUrl ? stripUserinfo(row.targetUrl) : null,
      payloadSha256: row.payloadSha256,
      redactedComment: row.redactedComment,
      targetStatus: row.targetStatus ?? null,
      dryRun: Boolean(row.dryRun),
      httpStatus: row.httpStatus ?? null,
      outcome: row.outcome,
      executedBy: row.executedBy ?? null,
      createdAt: toIso(row.createdAt),
    };
  }

  private async writeAudit(
    actor: ResolvedActor,
    payload: Omit<AuditLogPayload, "userId" | "username">,
  ): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log({
        userId: actor.userId ?? undefined,
        username: actor.username,
        ...payload,
      });
    } catch (err: unknown) {
      const safeErr = sanitizeSecrets(
        err instanceof Error ? err.message : String(err),
        { maxLength: 200 },
      );
      this.logger.warn(
        `Failed to write audit log '${payload.action}': ${safeErr}`,
      );
    }
  }
}
