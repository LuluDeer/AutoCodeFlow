import {
  ForbiddenException,
  Injectable,
  Logger,
  Optional,
} from "@nestjs/common";
import { InjectDataSource, InjectRepository } from "@nestjs/typeorm";
import {
  DataSource,
  EntityManager,
  FindOptionsWhere,
  Repository,
} from "typeorm";

import { AppError } from "../../common/errors/app-error";
import {
  isApiKeyUser,
  type RequestUser,
} from "../../common/interfaces/auth-user.interface";
import {
  clampPage,
  clampPageSize,
} from "../../common/utils/pagination-bounds.util";
import { AuditService, type AuditLogPayload } from "../audit/audit.service";
import { EmployeeVersion } from "../employee/entities/employee-version.entity";
import { Employee } from "../employee/entities/employee.entity";
import { UserRole } from "../users/entities/user.entity";
import {
  CreateShadowCampaignDto,
  ListShadowCampaignsQueryDto,
  ListShadowComparisonsQueryDto,
  PromoteCheckDto,
  PromoteCheckResponseDto,
  RecordShadowComparisonDto,
  SetComparisonVerdictDto,
  ShadowCampaignListResponseDto,
  ShadowCampaignViewDto,
  ShadowComparisonListResponseDto,
  ShadowComparisonViewDto,
  UpdateShadowCampaignDto,
  toShadowCampaignView,
  toShadowComparisonView,
} from "./dto/employee-shadow.dto";
import {
  DEFAULT_SHADOW_CAMPAIGN_SOURCES,
  DEFAULT_SHADOW_MAX_RUNS,
  DEFAULT_SHADOW_SAMPLE_RATE,
  EmployeeShadowCampaign,
  SHADOW_CAMPAIGN_UPDATABLE_STATUSES,
  type ShadowCampaignUpdatableStatus,
} from "./entities/employee-shadow-campaign.entity";
import {
  EmployeeShadowComparison,
  SHADOW_REVIEWABLE_VERDICTS,
} from "./entities/employee-shadow-comparison.entity";
import {
  computeShadowDivergence,
  evaluatePromoteReadiness,
  sanitizeShadowText,
  sanitizeShadowToolCalls,
} from "./shadow-diff.util";

const CAMPAIGN_AUDIT_RESOURCE = "employee_shadow_campaign";
const COMPARISON_AUDIT_RESOURCE = "employee_shadow_comparison";
const MAX_CAMPAIGN_NAME_LENGTH = 120;
const MAX_SOURCE_EVENT_REF_LENGTH = 160;
const MAX_REVIEWER_NOTE_LENGTH = 500;
const MAX_SOURCE_NAME_LENGTH = 48;

function resolveActorUserId(user?: RequestUser | null): number | null {
  if (!user) return null;
  if (isApiKeyUser(user)) {
    return Number.isInteger(user.userId) && user.userId > 0
      ? user.userId
      : null;
  }
  return Number.isInteger(user.id) && user.id > 0 ? user.id : null;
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

function parseOptionalExpiresAt(raw: string | null | undefined): Date | null {
  if (raw === null || raw === undefined) return null;
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: "expiresAt must be a valid ISO-8601 date.",
    });
  }
  return parsed;
}

function normalizeSampleRate(raw: number | undefined): number {
  const value = raw ?? DEFAULT_SHADOW_SAMPLE_RATE;
  if (
    typeof value !== "number" ||
    !Number.isFinite(value) ||
    value < 0 ||
    value > 1
  ) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: "sampleRate must be a finite number between 0 and 1.",
    });
  }
  return Math.round(value * 1000) / 1000;
}

function normalizeSources(raw: string[] | undefined): string[] {
  if (!raw || raw.length === 0) {
    return [...DEFAULT_SHADOW_CAMPAIGN_SOURCES];
  }
  const deduped = new Set<string>();
  for (const item of raw) {
    const cleaned = sanitizeShadowText(
      String(item ?? ""),
      MAX_SOURCE_NAME_LENGTH,
    );
    if (!cleaned) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "sources entries must be non-empty strings.",
      });
    }
    deduped.add(cleaned);
  }
  if (deduped.size === 0) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: "sources must contain at least one traffic source.",
    });
  }
  return [...deduped];
}

function normalizeMaxShadowRuns(raw: number | undefined): number {
  const value = raw ?? DEFAULT_SHADOW_MAX_RUNS;
  if (!Number.isInteger(value) || value < 1 || value > 10_000) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: "maxShadowRuns must be an integer between 1 and 10000.",
    });
  }
  return value;
}

@Injectable()
export class EmployeeShadowService {
  private readonly logger = new Logger(EmployeeShadowService.name);

  constructor(
    @InjectRepository(EmployeeShadowCampaign)
    private readonly campaignRepo: Repository<EmployeeShadowCampaign>,
    @InjectRepository(EmployeeShadowComparison)
    private readonly comparisonRepo: Repository<EmployeeShadowComparison>,
    @Optional()
    @InjectRepository(Employee)
    private readonly employeeRepo: Repository<Employee> | null = null,
    @Optional()
    @InjectRepository(EmployeeVersion)
    private readonly versionRepo: Repository<EmployeeVersion> | null = null,
    @Optional()
    private readonly audit: AuditService | null = null,
    @Optional()
    @InjectDataSource()
    private readonly dataSource: DataSource | null = null,
  ) {}

  async listCampaigns(
    employeeId: string,
    query: ListShadowCampaignsQueryDto = {},
    user?: RequestUser | null,
  ): Promise<ShadowCampaignListResponseDto> {
    await this.assertViewerAccess(employeeId, user);
    await this.assertEmployeeExists(employeeId);

    const page = clampPage(query.page);
    const pageSize = clampPageSize(query.pageSize, 20);

    const where: FindOptionsWhere<EmployeeShadowCampaign> = { employeeId };
    if (query.status) {
      where.status = query.status;
    }

    const [rows, total] = await this.campaignRepo.findAndCount({
      where,
      order: { createdAt: "DESC" },
      skip: (page - 1) * pageSize,
      take: pageSize,
    });

    return {
      items: rows.map(toShadowCampaignView),
      total,
    };
  }

  async createCampaign(
    employeeId: string,
    dto: CreateShadowCampaignDto,
    user?: RequestUser | null,
  ): Promise<ShadowCampaignViewDto> {
    await this.assertEmployeeExists(employeeId);

    if (dto.prodVersionId === dto.candidateVersionId) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "prodVersionId and candidateVersionId must be distinct.",
      });
    }

    const name = sanitizeShadowText(dto.name ?? "", MAX_CAMPAIGN_NAME_LENGTH);
    if (!name) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "Campaign name must not be empty.",
      });
    }

    await this.assertEmployeeVersionBelongs(
      employeeId,
      dto.prodVersionId,
      "prodVersionId",
    );
    await this.assertEmployeeVersionBelongs(
      employeeId,
      dto.candidateVersionId,
      "candidateVersionId",
    );

    const sampleRate = normalizeSampleRate(dto.sampleRate);
    const sources = normalizeSources(dto.sources);
    const maxShadowRuns = normalizeMaxShadowRuns(dto.maxShadowRuns);
    const interceptMutatingTools = dto.interceptMutatingTools ?? true;
    const expiresAt = parseOptionalExpiresAt(dto.expiresAt);
    const createdBy = resolveActorUserId(user);

    const entity = this.campaignRepo.create({
      employeeId,
      name,
      prodVersionId: dto.prodVersionId,
      candidateVersionId: dto.candidateVersionId,
      status: "active",
      sampleRate,
      sources,
      maxShadowRuns,
      interceptMutatingTools,
      expiresAt,
      createdBy,
    });

    // adr-026-exempt: 新建影子演练活动首次落库插入，无并发覆写既有状态的风险
    const saved = await this.campaignRepo.save(entity);

    await this.writeAudit({
      ...resolveAuditActor(user),
      action: "employee_shadow.campaign.create",
      resource: CAMPAIGN_AUDIT_RESOURCE,
      resourceId: saved.id,
      detail: {
        employeeId,
        name: saved.name,
        prodVersionId: saved.prodVersionId,
        candidateVersionId: saved.candidateVersionId,
        sampleRate: saved.sampleRate,
        sources: saved.sources,
        maxShadowRuns: saved.maxShadowRuns,
        interceptMutatingTools: saved.interceptMutatingTools,
      },
    });

    return toShadowCampaignView(saved);
  }

  async updateCampaign(
    employeeId: string,
    campaignId: string,
    dto: UpdateShadowCampaignDto,
    user?: RequestUser | null,
  ): Promise<ShadowCampaignViewDto> {
    const campaign = await this.requireCampaign(employeeId, campaignId);

    if (campaign.status === "promoted" || campaign.status === "aborted") {
      throw new AppError("STATUS_CONFLICT", {
        detail: `Cannot update shadow campaign in terminal status '${campaign.status}'.`,
      });
    }

    const patch: Partial<EmployeeShadowCampaign> = {};
    let hasMutation = false;

    if (dto.status !== undefined) {
      if (
        !(SHADOW_CAMPAIGN_UPDATABLE_STATUSES as readonly string[]).includes(
          dto.status,
        )
      ) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: `Invalid updatable status '${String(dto.status)}'.`,
        });
      }
      patch.status = dto.status as ShadowCampaignUpdatableStatus;
      hasMutation = true;
    }

    if (dto.sampleRate !== undefined) {
      patch.sampleRate = normalizeSampleRate(dto.sampleRate);
      hasMutation = true;
    }

    if (dto.maxShadowRuns !== undefined) {
      patch.maxShadowRuns = normalizeMaxShadowRuns(dto.maxShadowRuns);
      hasMutation = true;
    }

    if (dto.interceptMutatingTools !== undefined) {
      patch.interceptMutatingTools = Boolean(dto.interceptMutatingTools);
      hasMutation = true;
    }

    if (dto.expiresAt !== undefined) {
      patch.expiresAt = parseOptionalExpiresAt(dto.expiresAt);
      hasMutation = true;
    }

    if (!hasMutation) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail:
          "At least one updatable field (status, sampleRate, maxShadowRuns, interceptMutatingTools, expiresAt) must be provided.",
      });
    }

    const previousStatus = campaign.status;
    const updateRes = await this.campaignRepo.update(
      { id: campaign.id, employeeId, status: previousStatus },
      patch,
    );

    if (updateRes.affected === 0) {
      throw new AppError("STATUS_CONFLICT", {
        detail: "Shadow campaign state changed concurrently; please retry.",
      });
    }

    const updated = await this.requireCampaign(employeeId, campaignId);

    await this.writeAudit({
      ...resolveAuditActor(user),
      action: "employee_shadow.campaign.update",
      resource: CAMPAIGN_AUDIT_RESOURCE,
      resourceId: updated.id,
      detail: {
        employeeId,
        previousStatus,
        nextStatus: updated.status,
        sampleRate: updated.sampleRate,
        maxShadowRuns: updated.maxShadowRuns,
        interceptMutatingTools: updated.interceptMutatingTools,
      },
    });

    return toShadowCampaignView(updated);
  }

  async listComparisons(
    employeeId: string,
    campaignId: string,
    query: ListShadowComparisonsQueryDto = {},
    user?: RequestUser | null,
  ): Promise<ShadowComparisonListResponseDto> {
    await this.assertViewerAccess(employeeId, user);
    const campaign = await this.requireCampaign(employeeId, campaignId);
    const allComparisons = await this.comparisonRepo.find({
      where: { campaignId: campaign.id },
      order: { createdAt: "DESC" },
    });

    const readiness = evaluatePromoteReadiness(campaign.status, allComparisons);
    const filtered = query.verdict
      ? allComparisons.filter((row) => row.verdict === query.verdict)
      : allComparisons;

    return {
      campaign: toShadowCampaignView(campaign),
      summary: readiness.summary,
      items: filtered.map(toShadowComparisonView),
    };
  }

  async recordComparison(
    employeeId: string,
    campaignId: string,
    dto: RecordShadowComparisonDto,
  ): Promise<ShadowComparisonViewDto> {
    const sourceEventRef = sanitizeShadowText(
      dto.sourceEventRef ?? "",
      MAX_SOURCE_EVENT_REF_LENGTH,
    );
    if (!sourceEventRef) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "sourceEventRef must not be empty.",
      });
    }

    const prodToolCalls = sanitizeShadowToolCalls(dto.prodToolCalls);
    const shadowIntendedToolCalls = sanitizeShadowToolCalls(
      dto.shadowIntendedToolCalls,
    );

    const executeRecord = async (
      campaign: EmployeeShadowCampaign,
      txComparisonRepo: Repository<EmployeeShadowComparison>,
    ): Promise<EmployeeShadowComparison> => {
      if (campaign.status !== "active") {
        throw new AppError("STATUS_CONFLICT", {
          detail: `Cannot record comparison sample while campaign status is '${campaign.status}'.`,
        });
      }

      if (campaign.expiresAt && campaign.expiresAt.getTime() <= Date.now()) {
        throw new AppError("STATUS_CONFLICT", {
          detail:
            "Shadow campaign has expired and can no longer record comparisons.",
        });
      }

      const existingCount = await txComparisonRepo.count({
        where: { campaignId: campaign.id },
      });
      if (existingCount >= campaign.maxShadowRuns) {
        throw new AppError("STATUS_CONFLICT", {
          detail: `Shadow campaign has reached maxShadowRuns cap (${campaign.maxShadowRuns}).`,
        });
      }

      const { divergenceScore, divergenceSummary } = computeShadowDivergence(
        prodToolCalls,
        shadowIntendedToolCalls,
        { interceptMutatingTools: campaign.interceptMutatingTools },
      );

      const entity = txComparisonRepo.create({
        campaignId: campaign.id,
        sourceEventRef,
        prodSessionId: dto.prodSessionId ?? null,
        shadowSessionId: dto.shadowSessionId ?? null,
        prodToolCalls,
        shadowIntendedToolCalls,
        divergenceScore,
        divergenceSummary,
        verdict: "pending",
        reviewerNote: null,
        reviewedBy: null,
      });

      // adr-026-exempt: 新建对照样本首次落库插入，已在事务内对父活动行加悲观写锁防并发越界
      return txComparisonRepo.save(entity);
    };

    const txRunner = this.getTransactionRunner();
    const saved = txRunner
      ? await txRunner(async (manager) => {
          const lockedCampaign = await this.lockCampaignInTx(
            manager,
            employeeId,
            campaignId,
          );
          const txComparisonRepo = manager.getRepository(
            EmployeeShadowComparison,
          );
          return executeRecord(lockedCampaign, txComparisonRepo);
        })
      : await executeRecord(
          await this.requireCampaign(employeeId, campaignId),
          this.comparisonRepo,
        );

    return toShadowComparisonView(saved);
  }

  async setComparisonVerdict(
    employeeId: string,
    campaignId: string,
    comparisonId: string,
    dto: SetComparisonVerdictDto,
    user?: RequestUser | null,
  ): Promise<ShadowComparisonViewDto> {
    if (
      !(SHADOW_REVIEWABLE_VERDICTS as readonly string[]).includes(dto.verdict)
    ) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `Invalid verdict '${String(dto.verdict)}'. Must be one of: ${SHADOW_REVIEWABLE_VERDICTS.join(", ")}.`,
      });
    }

    const reviewedBy = resolveActorUserId(user);

    const executeVerdict = async (
      campaign: EmployeeShadowCampaign,
      txComparisonRepo: Repository<EmployeeShadowComparison>,
    ): Promise<{
      updated: EmployeeShadowComparison;
      previousVerdict: EmployeeShadowComparison["verdict"];
      campaignId: string;
    }> => {
      if (campaign.status === "promoted" || campaign.status === "aborted") {
        throw new AppError("STATUS_CONFLICT", {
          detail: `Cannot set comparison verdict while campaign status is '${campaign.status}'.`,
        });
      }

      const comparison = await txComparisonRepo.findOne({
        where: { id: comparisonId, campaignId: campaign.id },
      });
      if (!comparison) {
        throw new AppError("STATUS_NOT_FOUND", {
          detail: `Shadow comparison '${comparisonId}' not found in campaign '${campaignId}'.`,
        });
      }

      let reviewerNote: string | null = comparison.reviewerNote ?? null;
      if (dto.reviewerNote !== undefined) {
        if (dto.reviewerNote === null) {
          reviewerNote = null;
        } else {
          const cleaned = sanitizeShadowText(
            dto.reviewerNote,
            MAX_REVIEWER_NOTE_LENGTH,
          );
          reviewerNote = cleaned.length > 0 ? cleaned : null;
        }
      }

      const previousVerdict = comparison.verdict;

      const updateRes = await txComparisonRepo.update(
        {
          id: comparison.id,
          campaignId: campaign.id,
          verdict: previousVerdict,
        },
        {
          verdict: dto.verdict,
          reviewerNote,
          reviewedBy,
        },
      );

      if (updateRes.affected === 0) {
        throw new AppError("STATUS_CONFLICT", {
          detail: "Comparison verdict changed concurrently; please retry.",
        });
      }

      const updated = await txComparisonRepo.findOne({
        where: { id: comparison.id, campaignId: campaign.id },
      });
      if (!updated) {
        throw new AppError("STATUS_NOT_FOUND", {
          detail: `Shadow comparison '${comparisonId}' not found after update.`,
        });
      }

      return { updated, previousVerdict, campaignId: campaign.id };
    };

    const txRunner = this.getTransactionRunner();
    const {
      updated,
      previousVerdict,
      campaignId: resolvedCampaignId,
    } = txRunner
      ? await txRunner(async (manager) => {
          const lockedCampaign = await this.lockCampaignInTx(
            manager,
            employeeId,
            campaignId,
          );
          const txComparisonRepo = manager.getRepository(
            EmployeeShadowComparison,
          );
          return executeVerdict(lockedCampaign, txComparisonRepo);
        })
      : await executeVerdict(
          await this.requireCampaign(employeeId, campaignId),
          this.comparisonRepo,
        );

    await this.writeAudit({
      ...resolveAuditActor(user),
      action: "employee_shadow.comparison.verdict",
      resource: COMPARISON_AUDIT_RESOURCE,
      resourceId: updated.id,
      detail: {
        employeeId,
        campaignId: resolvedCampaignId,
        previousVerdict,
        verdict: updated.verdict,
        divergenceScore: updated.divergenceScore,
        hasReviewerNote: Boolean(updated.reviewerNote),
      },
    });

    return toShadowComparisonView(updated);
  }

  async promoteCheck(
    employeeId: string,
    campaignId: string,
    dto: PromoteCheckDto = {},
    user?: RequestUser | null,
  ): Promise<PromoteCheckResponseDto> {
    if (dto.confirmPromote !== true) {
      const campaign = await this.requireCampaign(employeeId, campaignId);
      const comparisons = await this.comparisonRepo.find({
        where: { campaignId: campaign.id },
        order: { createdAt: "DESC" },
      });
      const readiness = evaluatePromoteReadiness(campaign.status, comparisons);
      return {
        ready: readiness.ready,
        promoted: campaign.status === "promoted",
        blockers: readiness.blockers,
        summary: readiness.summary,
        campaign: toShadowCampaignView(campaign),
      };
    }

    const executePromote = async (
      campaign: EmployeeShadowCampaign,
      txCampaignRepo: Repository<EmployeeShadowCampaign>,
      txComparisonRepo: Repository<EmployeeShadowComparison>,
    ): Promise<{
      response: PromoteCheckResponseDto;
      auditContext?: {
        promotedCampaign: EmployeeShadowCampaign;
        previousStatus: EmployeeShadowCampaign["status"];
        summary: PromoteCheckResponseDto["summary"];
      };
    }> => {
      const comparisons = await txComparisonRepo.find({
        where: { campaignId: campaign.id },
        order: { createdAt: "DESC" },
      });
      const readiness = evaluatePromoteReadiness(campaign.status, comparisons);

      if (!readiness.ready) {
        return {
          response: {
            ready: false,
            promoted: campaign.status === "promoted",
            blockers: readiness.blockers,
            summary: readiness.summary,
            campaign: toShadowCampaignView(campaign),
          },
        };
      }

      const previousStatus = campaign.status;
      const updateRes = await txCampaignRepo.update(
        { id: campaign.id, employeeId, status: previousStatus },
        { status: "promoted" },
      );
      if (updateRes.affected === 0) {
        throw new AppError("STATUS_CONFLICT", {
          detail:
            "Shadow campaign state changed concurrently during promote; please retry.",
        });
      }

      const promotedCampaign = await txCampaignRepo.findOne({
        where: { id: campaignId, employeeId },
      });
      if (!promotedCampaign) {
        throw new AppError("STATUS_NOT_FOUND", {
          detail: `Shadow campaign '${campaignId}' not found for employee '${employeeId}'.`,
        });
      }

      return {
        response: {
          ready: true,
          promoted: true,
          blockers: [],
          summary: readiness.summary,
          campaign: toShadowCampaignView(promotedCampaign),
        },
        auditContext: {
          promotedCampaign,
          previousStatus,
          summary: readiness.summary,
        },
      };
    };

    const txRunner = this.getTransactionRunner();
    const { response, auditContext } = txRunner
      ? await txRunner(async (manager) => {
          const lockedCampaign = await this.lockCampaignInTx(
            manager,
            employeeId,
            campaignId,
          );
          const txCampaignRepo = manager.getRepository(EmployeeShadowCampaign);
          const txComparisonRepo = manager.getRepository(
            EmployeeShadowComparison,
          );
          return executePromote(
            lockedCampaign,
            txCampaignRepo,
            txComparisonRepo,
          );
        })
      : await executePromote(
          await this.requireCampaign(employeeId, campaignId),
          this.campaignRepo,
          this.comparisonRepo,
        );

    if (auditContext) {
      await this.writeAudit({
        ...resolveAuditActor(user),
        action: "employee_shadow.campaign.promote",
        resource: CAMPAIGN_AUDIT_RESOURCE,
        resourceId: auditContext.promotedCampaign.id,
        detail: {
          employeeId,
          prodVersionId: auditContext.promotedCampaign.prodVersionId,
          candidateVersionId: auditContext.promotedCampaign.candidateVersionId,
          previousStatus: auditContext.previousStatus,
          totalComparisons: auditContext.summary.total,
          betterCount: auditContext.summary.better,
          equivalentCount: auditContext.summary.equivalent,
          avgDivergenceScore: auditContext.summary.avgDivergenceScore,
        },
      });
    }

    return response;
  }

  // ─── Internal Helpers ─────────────────────────────────────────────────────

  /**
   * Non-ADMIN callers must hold an active, unexpired `employee_grant` for the
   * target employee (fail-closed when user is absent, DataSource is unavailable,
   * or `employee_grant` table is missing).
   */
  private async assertViewerAccess(
    employeeId: string,
    user?: RequestUser | null,
  ): Promise<void> {
    if (!user) {
      throw new AppError("STATUS_FORBIDDEN", {
        detail: `Authentication is required to access shadow campaigns for employee '${employeeId}'.`,
      });
    }
    if (!isApiKeyUser(user) && user.role === UserRole.ADMIN) {
      return;
    }

    const userId = isApiKeyUser(user) ? user.userId : user.id;
    if (!Number.isInteger(userId) || userId <= 0) {
      throw new AppError("STATUS_FORBIDDEN", {
        detail: `Caller does not have an active grant for employee '${employeeId}'.`,
      });
    }

    const manager = (
      this.campaignRepo as {
        manager?: {
          query?: (sql: string, params?: unknown[]) => Promise<unknown>;
        };
      }
    ).manager;
    const queryFn =
      this.dataSource && typeof this.dataSource.query === "function"
        ? (sql: string, params: unknown[]) =>
            this.dataSource!.query(sql, params)
        : manager && typeof manager.query === "function"
          ? (sql: string, params: unknown[]) => manager.query!(sql, params)
          : null;

    if (!queryFn) {
      throw new AppError("STATUS_FORBIDDEN", {
        detail: `Caller does not have an active grant for employee '${employeeId}'.`,
      });
    }

    try {
      const grants = (await queryFn(
        `
        SELECT "id"
          FROM "employee_grant"
         WHERE "employee_id" = $1
           AND "user_id" = $2
           AND "principal_kind" = 'user'
           AND "status" = 'active'
           AND ("expiry_at" IS NULL OR "expiry_at" > NOW())
         LIMIT 1
        `,
        [employeeId, userId],
      )) as Array<{ id?: unknown }>;

      if (!Array.isArray(grants) || grants.length === 0) {
        throw new AppError("STATUS_FORBIDDEN", {
          detail: `Caller does not have an active grant for employee '${employeeId}'.`,
        });
      }
    } catch (err: unknown) {
      if (err instanceof ForbiddenException) {
        throw err;
      }
      const pgErr = err as
        { code?: unknown; driverError?: { code?: unknown } } | null | undefined;
      const code = pgErr?.code ?? pgErr?.driverError?.code;
      if (code === "42P01" || code === "42703") {
        throw new AppError("STATUS_FORBIDDEN", {
          detail: `Caller does not have an active grant for employee '${employeeId}'.`,
        });
      }
      throw err;
    }
  }

  private getTransactionRunner():
    | (<T>(
        runInTransaction: (manager: EntityManager) => Promise<T>,
      ) => Promise<T>)
    | null {
    if (this.dataSource && typeof this.dataSource.transaction === "function") {
      return (cb) => this.dataSource!.transaction(cb);
    }
    const manager = (
      this.campaignRepo as {
        manager?: EntityManager;
      }
    ).manager;
    if (manager && typeof manager.transaction === "function") {
      return (cb) => manager.transaction(cb);
    }
    return null;
  }

  private async lockCampaignInTx(
    manager: EntityManager,
    employeeId: string,
    campaignId: string,
  ): Promise<EmployeeShadowCampaign> {
    const txCampaignRepo = manager.getRepository(EmployeeShadowCampaign);
    const row = await txCampaignRepo
      .createQueryBuilder("campaign")
      .setLock("pessimistic_write")
      .where(
        "campaign.id = :campaignId AND campaign.employeeId = :employeeId",
        {
          campaignId,
          employeeId,
        },
      )
      .getOne();
    if (!row) {
      throw new AppError("STATUS_NOT_FOUND", {
        detail: `Shadow campaign '${campaignId}' not found for employee '${employeeId}'.`,
      });
    }
    return row;
  }

  private async assertEmployeeExists(employeeId: string): Promise<void> {
    if (!this.employeeRepo) return;
    const found = await this.employeeRepo.findOne({
      where: { id: employeeId },
    });
    if (!found) {
      throw new AppError("STATUS_NOT_FOUND", {
        detail: `Employee '${employeeId}' not found.`,
      });
    }
  }

  private async assertEmployeeVersionBelongs(
    employeeId: string,
    versionId: string,
    fieldName: string,
  ): Promise<void> {
    if (!this.versionRepo) return;
    const found = await this.versionRepo.findOne({
      where: { id: versionId, employeeId },
    });
    if (!found) {
      throw new AppError("STATUS_NOT_FOUND", {
        detail: `${fieldName} '${versionId}' does not exist for employee '${employeeId}'.`,
      });
    }
  }

  private async requireCampaign(
    employeeId: string,
    campaignId: string,
  ): Promise<EmployeeShadowCampaign> {
    const row = await this.campaignRepo.findOne({
      where: { id: campaignId, employeeId },
    });
    if (!row) {
      throw new AppError("STATUS_NOT_FOUND", {
        detail: `Shadow campaign '${campaignId}' not found for employee '${employeeId}'.`,
      });
    }
    return row;
  }

  private async writeAudit(payload: AuditLogPayload): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log(payload);
    } catch (err: unknown) {
      this.logger.warn(
        `employee shadow audit write failed (fail-open): action=${payload.action} ` +
          `resourceId=${payload.resourceId ?? "-"} err=${
            err instanceof Error ? err.message : String(err)
          }`,
      );
    }
  }
}
