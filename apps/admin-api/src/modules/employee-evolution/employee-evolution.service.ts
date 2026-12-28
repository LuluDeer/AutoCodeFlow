// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1031 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { DataSource, EntityManager, Repository } from "typeorm";

import {
  isApiKeyUser,
  type RequestUser,
} from "../../common/interfaces/auth-user.interface";
import {
  clampPage,
  clampPageSize,
} from "../../common/utils/pagination-bounds.util";
import { unwrapPgReturningRows } from "../../common/utils/pg-returning.util";
import { AuditService, type AuditLogPayload } from "../audit/audit.service";
import { EmployeeVersion } from "../employee/entities/employee-version.entity";
import { EmployeeVersionService } from "../employee/employee-version.service";
import {
  parseFrontMatterYaml,
  validateFrontMatter,
} from "../sop/sop-frontmatter";
import { SopService } from "../sop/sop.service";
import {
  ApproveEvolutionProposalResponseDto,
  CreateEvolutionProposalDto,
  EvolutionProposalListResponseDto,
  EvolutionProposalResponseDto,
  ListEvolutionProposalsQueryDto,
  RecordSalienceResponseDto,
  RecordSalienceSignalDto,
  ResolveEvolutionProposalDto,
  RunReflectionDto,
  RunReflectionResponseDto,
  StagedAssetSummaryDto,
  toEvolutionProposalDto,
  toReflectionStateDto,
} from "./dto/employee-evolution.dto";
import {
  EmployeeEvolutionProposal,
  type EvolutionEvidenceItem,
  type EvolutionPatchPayload,
} from "./entities/employee-evolution-proposal.entity";
import {
  DEFAULT_REFLECTION_COOLDOWN_MINUTES,
  DEFAULT_SALIENCE_THRESHOLD,
  EmployeeReflectionState,
  SALIENCE_SIGNAL_WEIGHTS,
} from "./entities/employee-reflection-state.entity";
import { EmployeeEvolutionErrors } from "./employee-evolution.errors";
import {
  buildStagedEmployeeVersionDto,
  normalizeSopSlug,
  planEvolutionProposalsFromEvidence,
  sanitizeEvolutionText,
  validateEvolutionPatch,
  type ReflectedAuditRejectionRow,
  type ReflectedMemoryRow,
  type ReflectedNegativeFeedbackRow,
  type ReflectedTriggerFailureRow,
  type ReflectedWorkItemFailureRow,
} from "./employee-evolution-reflection.util";

interface EmployeeSummaryRow {
  id: string;
  name: string;
  status: string;
  currentVersionId: string | null;
}

const AUDIT_RESOURCE = "employee_evolution_proposal";
const MAX_LOOKBACK_DAYS = 90;
const DEFAULT_LOOKBACK_DAYS = 14;
const MAX_PROPOSALS_PER_REFLECT = 10;
const DEFAULT_PROPOSALS_PER_REFLECT = 5;
const MAX_COOLDOWN_MINUTES = 10_080;

function resolveActorUserId(user?: RequestUser | null): string | null {
  if (!user) return null;
  if (isApiKeyUser(user)) return String(user.userId);
  return user.id !== undefined && user.id !== null ? String(user.id) : null;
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

function isUndefinedTableError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const code =
    (err as { code?: unknown }).code ??
    (err as { driverError?: { code?: unknown } }).driverError?.code;
  return code === "42P01";
}

function mapRawProposalRow(
  row: Record<string, unknown>,
): EmployeeEvolutionProposal {
  const entity = new EmployeeEvolutionProposal();
  entity.id = String(row.id);
  entity.employeeId = String(row.employee_id ?? row.employeeId);
  entity.status = String(row.status) as EmployeeEvolutionProposal["status"];
  entity.proposalType = String(
    row.proposal_type ?? row.proposalType,
  ) as EmployeeEvolutionProposal["proposalType"];
  entity.title = String(row.title);
  entity.rationale = String(row.rationale);
  entity.patchJson = (row.patch_json ??
    row.patchJson ??
    {}) as EvolutionPatchPayload;
  entity.evidenceJson = (row.evidence_json ??
    row.evidenceJson ??
    []) as EvolutionEvidenceItem[];
  entity.source = String(row.source) as EmployeeEvolutionProposal["source"];
  entity.stagedAssetId = (row.staged_asset_id ?? row.stagedAssetId ?? null) as
    string | null;
  entity.resolvedByUserId = (row.resolved_by_user_id ??
    row.resolvedByUserId ??
    null) as string | null;
  entity.resolvedAt =
    row.resolved_at || row.resolvedAt
      ? new Date(String(row.resolved_at ?? row.resolvedAt))
      : null;
  entity.resolutionNote = (row.resolution_note ??
    row.resolutionNote ??
    null) as string | null;
  entity.createdAt = new Date(
    String(row.created_at ?? row.createdAt ?? new Date().toISOString()),
  );
  entity.updatedAt = new Date(
    String(row.updated_at ?? row.updatedAt ?? new Date().toISOString()),
  );
  return entity;
}

function mapRawReflectionStateRow(
  row: Record<string, unknown>,
): EmployeeReflectionState {
  const entity = new EmployeeReflectionState();
  entity.employeeId = String(row.employee_id ?? row.employeeId);
  entity.salienceScore = Number(row.salience_score ?? row.salienceScore ?? 0);
  entity.failureCount = Number(row.failure_count ?? row.failureCount ?? 0);
  entity.rejectionCount = Number(
    row.rejection_count ?? row.rejectionCount ?? 0,
  );
  entity.negativeFeedbackCount = Number(
    row.negative_feedback_count ?? row.negativeFeedbackCount ?? 0,
  );
  entity.lastReflectedAt =
    row.last_reflected_at || row.lastReflectedAt
      ? new Date(String(row.last_reflected_at ?? row.lastReflectedAt))
      : null;
  entity.cooldownUntil =
    row.cooldown_until || row.cooldownUntil
      ? new Date(String(row.cooldown_until ?? row.cooldownUntil))
      : null;
  entity.updatedAt = new Date(
    String(row.updated_at ?? row.updatedAt ?? new Date().toISOString()),
  );
  return entity;
}

/**
 * 数字员工受控自进化服务：
 * - 追踪失败 / 审批拒绝 / 负向反馈的显著性分数与冷却窗口；
 * - 确定性聚类近期运行与记忆证据生成带血缘回链的进化提案；
 * - 管理员显式批准时原子校验 `draft` 态并仅暂存新草稿版本或草稿 SOP，
 *   绝不静默修改线上已发布版本或自动发布 SOP。
 */
@Injectable()
export class EmployeeEvolutionService {
  private readonly logger = new Logger(EmployeeEvolutionService.name);

  constructor(
    @InjectRepository(EmployeeEvolutionProposal)
    private readonly proposalRepo: Repository<EmployeeEvolutionProposal>,
    @InjectRepository(EmployeeReflectionState)
    private readonly stateRepo: Repository<EmployeeReflectionState>,
    private readonly dataSource: DataSource,
    @Optional()
    _employeeVersionService: EmployeeVersionService | null = null,
    @Optional()
    private readonly sopService: SopService | null = null,
    @Optional()
    private readonly audit: AuditService | null = null,
  ) {}

  async listProposals(
    employeeId: string,
    query: ListEvolutionProposalsQueryDto = {},
  ): Promise<EvolutionProposalListResponseDto> {
    await this.requireEmployee(employeeId);

    const page = clampPage(query.page);
    const pageSize = clampPageSize(query.pageSize);
    const threshold = this.resolveThreshold(query.threshold);

    const qb = this.proposalRepo
      .createQueryBuilder("p")
      .where("p.employee_id = :employeeId", { employeeId });

    if (query.status) {
      qb.andWhere("p.status = :status", { status: query.status });
    }
    if (query.proposalType) {
      qb.andWhere("p.proposal_type = :proposalType", {
        proposalType: query.proposalType,
      });
    }

    const [rows, total] = await qb
      .orderBy("p.created_at", "DESC")
      .addOrderBy("p.id", "DESC")
      .skip((page - 1) * pageSize)
      .take(pageSize)
      .getManyAndCount();

    const state = await this.stateRepo.findOne({ where: { employeeId } });

    return {
      items: rows.map(toEvolutionProposalDto),
      total,
      page,
      pageSize,
      reflectionState: toReflectionStateDto(employeeId, state, threshold),
    };
  }

  async getProposal(
    employeeId: string,
    proposalId: string,
  ): Promise<EvolutionProposalResponseDto> {
    await this.requireEmployee(employeeId);
    const proposal = await this.proposalRepo.findOne({
      where: { id: proposalId, employeeId },
    });
    if (!proposal) {
      throw EmployeeEvolutionErrors.proposalNotFound();
    }
    return toEvolutionProposalDto(proposal);
  }

  async createManualProposal(
    employeeId: string,
    dto: CreateEvolutionProposalDto,
    user?: RequestUser | null,
  ): Promise<EvolutionProposalResponseDto> {
    await this.requireEmployee(employeeId);

    const validatedPatch = validateEvolutionPatch(
      dto.proposalType,
      dto.patchJson,
    );
    const title = sanitizeEvolutionText(dto.title, 200);
    const rationale = sanitizeEvolutionText(dto.rationale, 4000);
    if (!title) {
      throw EmployeeEvolutionErrors.invalidPatch("title must not be empty");
    }
    if (!rationale) {
      throw EmployeeEvolutionErrors.invalidPatch("rationale must not be empty");
    }

    const sanitizedEvidence: EvolutionEvidenceItem[] = (
      dto.evidenceJson ?? []
    ).map((item) => ({
      kind: item.kind,
      id: sanitizeEvolutionText(item.id, 128) || "manual",
      summary: sanitizeEvolutionText(item.summary, 500) || "manual evidence",
      occurredAt: item.occurredAt || new Date().toISOString(),
    }));

    const entity = this.proposalRepo.create({
      employeeId,
      status: "draft",
      proposalType: dto.proposalType,
      title,
      rationale,
      patchJson: validatedPatch,
      evidenceJson: sanitizedEvidence,
      source: "manual",
      stagedAssetId: null,
      resolvedByUserId: null,
      resolvedAt: null,
      resolutionNote: null,
    });
    // adr-026-exempt: 新建提案首次插入，无既有状态列被覆写
    const saved = await this.proposalRepo.save(entity);

    await this.safeAudit({
      ...resolveAuditActor(user),
      action: "employee_evolution.proposal.create",
      resource: AUDIT_RESOURCE,
      resourceId: saved.id,
      detail: {
        employeeId,
        proposalType: saved.proposalType,
        source: "manual",
        evidenceCount: sanitizedEvidence.length,
      },
    });

    return toEvolutionProposalDto(saved);
  }

  async recordSalienceSignal(
    employeeId: string,
    dto: RecordSalienceSignalDto,
    user?: RequestUser | null,
  ): Promise<RecordSalienceResponseDto> {
    await this.requireEmployee(employeeId);

    const weight = SALIENCE_SIGNAL_WEIGHTS[dto.signalType];
    const threshold = this.resolveThreshold(dto.threshold);
    const failureInc = dto.signalType === "failure" ? 1 : 0;
    const rejectionInc = dto.signalType === "rejection" ? 1 : 0;
    const negFeedbackInc = dto.signalType === "negative_feedback" ? 1 : 0;

    const rows = (await this.dataSource.query(
      `
      INSERT INTO "employee_reflection_states" (
        "employee_id",
        "salience_score",
        "failure_count",
        "rejection_count",
        "negative_feedback_count",
        "updated_at"
      )
      VALUES ($1, $2, $3, $4, $5, now())
      ON CONFLICT ("employee_id") DO UPDATE
        SET "salience_score" = "employee_reflection_states"."salience_score" + EXCLUDED."salience_score",
            "failure_count" = "employee_reflection_states"."failure_count" + EXCLUDED."failure_count",
            "rejection_count" = "employee_reflection_states"."rejection_count" + EXCLUDED."rejection_count",
            "negative_feedback_count" = "employee_reflection_states"."negative_feedback_count" + EXCLUDED."negative_feedback_count",
            "updated_at" = now()
      RETURNING
        "employee_id",
        "salience_score",
        "failure_count",
        "rejection_count",
        "negative_feedback_count",
        "last_reflected_at",
        "cooldown_until",
        "updated_at"
      `,
      [employeeId, weight, failureInc, rejectionInc, negFeedbackInc],
    )) as Record<string, unknown>[];

    const state = mapRawReflectionStateRow(
      rows[0] ?? {
        employee_id: employeeId,
        salience_score: weight,
        failure_count: failureInc,
        rejection_count: rejectionInc,
        negative_feedback_count: negFeedbackInc,
        updated_at: new Date().toISOString(),
      },
    );

    const stateDto = toReflectionStateDto(employeeId, state, threshold);
    const reflectionRecommended =
      stateDto.thresholdCrossed && !stateDto.inCooldown;

    if (stateDto.thresholdCrossed) {
      await this.safeAudit({
        ...resolveAuditActor(user),
        action: "employee_evolution.salience.threshold_crossed",
        resource: AUDIT_RESOURCE,
        resourceId: employeeId,
        detail: {
          employeeId,
          signalType: dto.signalType,
          weightApplied: weight,
          salienceScore: stateDto.salienceScore,
          threshold,
          inCooldown: stateDto.inCooldown,
          note: dto.note ? sanitizeEvolutionText(dto.note, 200) : null,
        },
      });
    }

    return {
      employeeId,
      signalType: dto.signalType,
      weightApplied: weight,
      threshold,
      thresholdCrossed: stateDto.thresholdCrossed,
      inCooldown: stateDto.inCooldown,
      reflectionRecommended,
      reflectionState: stateDto,
    };
  }

  async reflect(
    employeeId: string,
    dto: RunReflectionDto = {},
    user?: RequestUser | null,
  ): Promise<RunReflectionResponseDto> {
    const employee = await this.requireEmployee(employeeId);
    const now = new Date();
    const threshold = this.resolveThreshold(dto.threshold);
    const lookbackDays = Math.max(
      1,
      Math.min(
        MAX_LOOKBACK_DAYS,
        Math.trunc(dto.lookbackDays ?? DEFAULT_LOOKBACK_DAYS),
      ),
    );
    const maxProposals = Math.max(
      1,
      Math.min(
        MAX_PROPOSALS_PER_REFLECT,
        Math.trunc(dto.maxProposals ?? DEFAULT_PROPOSALS_PER_REFLECT),
      ),
    );
    const cooldownMinutes = Math.max(
      0,
      Math.min(
        MAX_COOLDOWN_MINUTES,
        Math.trunc(dto.cooldownMinutes ?? DEFAULT_REFLECTION_COOLDOWN_MINUTES),
      ),
    );
    const force = Boolean(dto.force);

    const currentState = await this.stateRepo.findOne({
      where: { employeeId },
    });
    if (
      !force &&
      currentState?.cooldownUntil &&
      currentState.cooldownUntil.getTime() > now.getTime()
    ) {
      throw EmployeeEvolutionErrors.reflectionCooldown(
        currentState.cooldownUntil.toISOString(),
      );
    }

    const since = new Date(now.getTime() - lookbackDays * 86_400_000);
    const [
      triggerFailures,
      workItemFailures,
      auditRejections,
      negativeFeedbacks,
      memories,
    ] = await Promise.all([
      this.loadTriggerFailures(employeeId, since),
      this.loadWorkItemFailures(employeeId, since),
      this.loadAuditRejections(employeeId, since),
      this.loadNegativeFeedbacks(employeeId, since),
      this.loadNonPrivateMemories(employeeId, since),
    ]);

    const { proposals: planned, scannedEvidenceCount } =
      planEvolutionProposalsFromEvidence(
        {
          employeeId,
          employeeName: employee.name,
          triggerFailures,
          workItemFailures,
          auditRejections,
          negativeFeedbacks,
          memories,
        },
        maxProposals,
      );

    const cooldownUntil =
      cooldownMinutes > 0
        ? new Date(now.getTime() + cooldownMinutes * 60_000)
        : null;

    const { created, supersededIds, updatedState } =
      await this.dataSource.transaction(async (em) => {
        const proposalRepoTx = em.getRepository(EmployeeEvolutionProposal);

        const existingDrafts = await proposalRepoTx.find({
          where: { employeeId, status: "draft" },
          order: { createdAt: "DESC" },
        });

        const supersededProposalIds: string[] = [];
        const createdRows: EmployeeEvolutionProposal[] = [];

        for (const item of planned) {
          const clusterKey =
            typeof item.patchJson.clusterKey === "string"
              ? item.patchJson.clusterKey
              : null;

          const matchingDrafts = existingDrafts.filter((draft) => {
            if (draft.proposalType !== item.proposalType) return false;
            const existingKey =
              typeof draft.patchJson?.clusterKey === "string"
                ? draft.patchJson.clusterKey
                : null;
            if (clusterKey && existingKey) {
              return existingKey === clusterKey;
            }
            return (
              draft.title.trim().toLowerCase() ===
              item.title.trim().toLowerCase()
            );
          });

          for (const stale of matchingDrafts) {
            const updateResult = await proposalRepoTx.update(
              { id: stale.id, employeeId, status: "draft" },
              {
                status: "superseded",
                resolvedAt: now,
                resolutionNote:
                  "Superseded by newer reflection proposal with updated evidence",
              },
            );
            if (updateResult.affected) {
              supersededProposalIds.push(stale.id);
            }
          }

          const entity = proposalRepoTx.create({
            employeeId,
            status: "draft",
            proposalType: item.proposalType,
            title: item.title,
            rationale: item.rationale,
            patchJson: item.patchJson,
            evidenceJson: item.evidenceJson,
            source: "reflection",
            stagedAssetId: null,
            resolvedByUserId: null,
            resolvedAt: null,
            resolutionNote: null,
          });
          // adr-026-exempt: 反思新插入草稿提案行
          const saved = await proposalRepoTx.save(entity);
          createdRows.push(saved);
        }

        const stateRows = (await em.query(
          `
          INSERT INTO "employee_reflection_states" (
            "employee_id",
            "salience_score",
            "failure_count",
            "rejection_count",
            "negative_feedback_count",
            "last_reflected_at",
            "cooldown_until",
            "updated_at"
          )
          VALUES ($1, 0, 0, 0, 0, $2, $3, $2)
          ON CONFLICT ("employee_id") DO UPDATE
            SET "salience_score" = 0,
                "failure_count" = 0,
                "rejection_count" = 0,
                "negative_feedback_count" = 0,
                "last_reflected_at" = EXCLUDED."last_reflected_at",
                "cooldown_until" = EXCLUDED."cooldown_until",
                "updated_at" = EXCLUDED."updated_at"
          RETURNING
            "employee_id",
            "salience_score",
            "failure_count",
            "rejection_count",
            "negative_feedback_count",
            "last_reflected_at",
            "cooldown_until",
            "updated_at"
          `,
          [employeeId, now, cooldownUntil],
        )) as Record<string, unknown>[];

        const nextState = mapRawReflectionStateRow(
          stateRows[0] ?? {
            employee_id: employeeId,
            salience_score: 0,
            failure_count: 0,
            rejection_count: 0,
            negative_feedback_count: 0,
            last_reflected_at: now.toISOString(),
            cooldown_until: cooldownUntil ? cooldownUntil.toISOString() : null,
            updated_at: now.toISOString(),
          },
        );

        return {
          created: createdRows,
          supersededIds: supersededProposalIds,
          updatedState: nextState,
        };
      });

    await this.safeAudit({
      ...resolveAuditActor(user),
      action: "employee_evolution.reflect",
      resource: AUDIT_RESOURCE,
      resourceId: employeeId,
      detail: {
        employeeId,
        lookbackDays,
        force,
        scannedEvidenceCount,
        createdCount: created.length,
        supersededCount: supersededIds.length,
        cooldownUntil: cooldownUntil?.toISOString() ?? null,
      },
    });

    return {
      employeeId,
      reflectedAt: now.toISOString(),
      scannedEvidenceCount,
      createdProposals: created.map(toEvolutionProposalDto),
      supersededProposalIds: supersededIds,
      reflectionState: toReflectionStateDto(
        employeeId,
        updatedState,
        threshold,
        now.getTime(),
      ),
    };
  }

  /**
   * 审批通过提案（原子事务 + 行锁 + 条件写）：
   * - 严格校验提案处于 `draft` 状态且员工未归档；
   * - `append_lesson` / `refine_constraint`：基于线上/最新版本构造新草稿 `EmployeeVersion`（绝不改动已发布版本）；
   * - `graduate_to_sop`：通过 `SopService.draft` 暂存新草稿 SOP（避免覆写已有 SOP slug，绝不自动发布）；
   * - 原子写入 `status = 'approved'`、`staged_asset_id`、`resolved_by_user_id`、`resolved_at` 与审计日志。
   */
  async approveProposal(
    employeeId: string,
    proposalId: string,
    dto: ResolveEvolutionProposalDto = {},
    user?: RequestUser | null,
  ): Promise<ApproveEvolutionProposalResponseDto> {
    const employee = await this.requireEmployee(employeeId);
    if (employee.status === "archived") {
      throw EmployeeEvolutionErrors.employeeArchived();
    }

    const now = new Date();
    const resolvedByUserId = resolveActorUserId(user);
    const resolutionNote = dto.resolutionNote
      ? sanitizeEvolutionText(dto.resolutionNote, 2000)
      : null;

    const { updatedProposal, stagedAsset } = await this.dataSource.transaction(
      async (em) => {
        const lockedRows = (await em.query(
          `
          SELECT *
            FROM "employee_evolution_proposals"
           WHERE "id" = $1 AND "employee_id" = $2
           FOR UPDATE
          `,
          [proposalId, employeeId],
        )) as Record<string, unknown>[];

        if (lockedRows.length === 0) {
          throw EmployeeEvolutionErrors.proposalNotFound();
        }

        const proposal = mapRawProposalRow(lockedRows[0]);
        if (proposal.status !== "draft") {
          throw EmployeeEvolutionErrors.proposalNotDraft(proposal.status);
        }

        const validatedPatch = validateEvolutionPatch(
          proposal.proposalType,
          proposal.patchJson,
        );

        let assetSummary: StagedAssetSummaryDto;
        let nextPatchJson: EvolutionPatchPayload = validatedPatch;

        if (
          proposal.proposalType === "append_lesson" ||
          proposal.proposalType === "refine_constraint"
        ) {
          const baseVersion = await this.loadBaseEmployeeVersion(
            em,
            employeeId,
            employee.currentVersionId,
          );
          const draftDto = buildStagedEmployeeVersionDto(baseVersion, {
            id: proposal.id,
            proposalType: proposal.proposalType,
            title: proposal.title,
            patchJson: validatedPatch,
          });

          const stagedVersion = await this.stageEmployeeVersionDraft(
            em,
            employeeId,
            draftDto,
            user,
          );

          assetSummary = {
            kind: "employee_version_draft",
            id: stagedVersion.id,
            version: stagedVersion.version,
            status: "draft",
            title: proposal.title,
          };
        } else {
          const sopStageResult = await this.stageSopDraft(
            em,
            employee,
            proposal,
            validatedPatch,
            user,
          );
          assetSummary = sopStageResult.stagedAsset;
          nextPatchJson = sopStageResult.updatedPatchJson;
        }

        const rawUpdated: unknown = await em.query(
          `
          UPDATE "employee_evolution_proposals"
             SET "status" = 'approved',
                 "staged_asset_id" = $1,
                 "resolved_by_user_id" = $2,
                 "resolved_at" = $3,
                 "resolution_note" = $4,
                 "patch_json" = $5::jsonb,
                 "updated_at" = $3
           WHERE "id" = $6
             AND "employee_id" = $7
             AND "status" = 'draft'
          RETURNING *
          `,
          [
            assetSummary.id,
            resolvedByUserId,
            now,
            resolutionNote,
            JSON.stringify(nextPatchJson),
            proposalId,
            employeeId,
          ],
        );

        const updatedRows =
          unwrapPgReturningRows<Record<string, unknown>>(rawUpdated);

        if (updatedRows.length === 0) {
          throw EmployeeEvolutionErrors.proposalNotDraft("changed");
        }

        return {
          updatedProposal: mapRawProposalRow(updatedRows[0]),
          stagedAsset: assetSummary,
        };
      },
    );

    await this.safeAudit({
      ...resolveAuditActor(user),
      action: "employee_evolution.proposal.approve",
      resource: AUDIT_RESOURCE,
      resourceId: updatedProposal.id,
      detail: {
        employeeId,
        proposalType: updatedProposal.proposalType,
        stagedAssetKind: stagedAsset.kind,
        stagedAssetId: stagedAsset.id,
        stagedVersion: stagedAsset.version ?? null,
        stagedSlug: stagedAsset.slug ?? null,
        resolutionNote,
      },
    });

    return {
      proposal: toEvolutionProposalDto(updatedProposal),
      stagedAsset,
    };
  }

  /**
   * 拒绝提案（原子事务 + 行锁 + 条件写）：仅允许 `draft` → `rejected`。
   */
  async rejectProposal(
    employeeId: string,
    proposalId: string,
    dto: ResolveEvolutionProposalDto = {},
    user?: RequestUser | null,
  ): Promise<EvolutionProposalResponseDto> {
    await this.requireEmployee(employeeId);

    const now = new Date();
    const resolvedByUserId = resolveActorUserId(user);
    const resolutionNote = dto.resolutionNote
      ? sanitizeEvolutionText(dto.resolutionNote, 2000)
      : null;

    const updatedProposal = await this.dataSource.transaction(async (em) => {
      const lockedRows = (await em.query(
        `
        SELECT *
          FROM "employee_evolution_proposals"
         WHERE "id" = $1 AND "employee_id" = $2
         FOR UPDATE
        `,
        [proposalId, employeeId],
      )) as Record<string, unknown>[];

      if (lockedRows.length === 0) {
        throw EmployeeEvolutionErrors.proposalNotFound();
      }

      const proposal = mapRawProposalRow(lockedRows[0]);
      if (proposal.status !== "draft") {
        throw EmployeeEvolutionErrors.proposalNotDraft(proposal.status);
      }

      const rawUpdated: unknown = await em.query(
        `
        UPDATE "employee_evolution_proposals"
           SET "status" = 'rejected',
               "resolved_by_user_id" = $1,
               "resolved_at" = $2,
               "resolution_note" = $3,
               "updated_at" = $2
         WHERE "id" = $4
           AND "employee_id" = $5
           AND "status" = 'draft'
        RETURNING *
        `,
        [resolvedByUserId, now, resolutionNote, proposalId, employeeId],
      );

      const updatedRows =
        unwrapPgReturningRows<Record<string, unknown>>(rawUpdated);

      if (updatedRows.length === 0) {
        throw EmployeeEvolutionErrors.proposalNotDraft("changed");
      }

      return mapRawProposalRow(updatedRows[0]);
    });

    await this.safeAudit({
      ...resolveAuditActor(user),
      action: "employee_evolution.proposal.reject",
      resource: AUDIT_RESOURCE,
      resourceId: updatedProposal.id,
      detail: {
        employeeId,
        proposalType: updatedProposal.proposalType,
        resolutionNote,
      },
    });

    return toEvolutionProposalDto(updatedProposal);
  }

  // ── 内部辅助查询与暂存方法 ─────────────────────────────────────────────────

  private resolveThreshold(raw?: number): number {
    if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) {
      return raw;
    }
    return DEFAULT_SALIENCE_THRESHOLD;
  }

  private async requireEmployee(
    employeeId: string,
  ): Promise<EmployeeSummaryRow> {
    const rows = (await this.dataSource.query(
      `
      SELECT "id",
             "name",
             "status",
             "current_version_id" AS "currentVersionId"
        FROM "employee"
       WHERE "id" = $1
       LIMIT 1
      `,
      [employeeId],
    )) as EmployeeSummaryRow[];

    if (!rows || rows.length === 0) {
      throw EmployeeEvolutionErrors.employeeNotFound();
    }
    return rows[0];
  }

  private async loadBaseEmployeeVersion(
    em: EntityManager,
    employeeId: string,
    currentVersionId: string | null,
  ): Promise<EmployeeVersion | null> {
    const rows = (await em.query(
      currentVersionId
        ? `
          SELECT "id",
                 "employee_id" AS "employeeId",
                 "version",
                 "persona_prompt" AS "personaPrompt",
                 "capability_set" AS "capabilitySet",
                 "memory_policy" AS "memoryPolicy",
                 "trigger_config" AS "triggerConfig",
                 "approval_policy" AS "approvalPolicy",
                 "changelog",
                 "status"
            FROM "employee_version"
           WHERE "employee_id" = $1
           ORDER BY CASE WHEN "id" = $2 THEN 0 ELSE 1 END, "version" DESC
           LIMIT 1
          `
        : `
          SELECT "id",
                 "employee_id" AS "employeeId",
                 "version",
                 "persona_prompt" AS "personaPrompt",
                 "capability_set" AS "capabilitySet",
                 "memory_policy" AS "memoryPolicy",
                 "trigger_config" AS "triggerConfig",
                 "approval_policy" AS "approvalPolicy",
                 "changelog",
                 "status"
            FROM "employee_version"
           WHERE "employee_id" = $1
           ORDER BY "version" DESC
           LIMIT 1
          `,
      currentVersionId ? [employeeId, currentVersionId] : [employeeId],
    )) as EmployeeVersion[];

    return rows[0] ?? null;
  }

  private async stageEmployeeVersionDraft(
    em: EntityManager,
    employeeId: string,
    draftDto: ReturnType<typeof buildStagedEmployeeVersionDto>,
    user?: RequestUser | null,
  ): Promise<{ id: string; version: number }> {
    // 始终在同一事务 EntityManager `em` 内插入草稿版本，确保后续提案状态 UPDATE 失败时
    // 整个事务原子回滚、零孤儿草稿；同时永不触碰已发布版本与 current_version_id。
    const maxRows = (await em.query(
      `SELECT COALESCE(MAX("version"), 0)::int AS "maxVersion"
         FROM "employee_version"
        WHERE "employee_id" = $1`,
      [employeeId],
    )) as Array<{ maxVersion: number }>;
    const nextVersion = Number(maxRows[0]?.maxVersion ?? 0) + 1;
    const rawCreatedBy = resolveAuditActor(user).username ?? null;
    const createdBy = rawCreatedBy ? rawCreatedBy.slice(0, 64) : null;

    const rawInserted: unknown = await em.query(
      `
      INSERT INTO "employee_version" (
        "employee_id",
        "version",
        "persona_prompt",
        "capability_set",
        "memory_policy",
        "trigger_config",
        "approval_policy",
        "changelog",
        "status",
        "created_by"
      )
      VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, $6::jsonb, $7::jsonb, $8, 'draft', $9)
      RETURNING "id", "version"
      `,
      [
        employeeId,
        nextVersion,
        draftDto.personaPrompt ?? null,
        JSON.stringify(draftDto.capabilitySet ?? []),
        JSON.stringify(draftDto.memoryPolicy ?? {}),
        JSON.stringify(draftDto.triggerConfig ?? []),
        JSON.stringify(draftDto.approvalPolicy ?? {}),
        draftDto.changelog ?? null,
        createdBy,
      ],
    );

    const inserted = unwrapPgReturningRows<{ id: string; version: number }>(
      rawInserted,
    );
    if (inserted.length === 0) {
      throw EmployeeEvolutionErrors.invalidPatch(
        "failed to stage draft employee_version",
      );
    }

    return {
      id: inserted[0].id,
      version: Number(inserted[0].version),
    };
  }

  private async stageSopDraft(
    em: EntityManager,
    employee: EmployeeSummaryRow,
    proposal: EmployeeEvolutionProposal,
    validatedPatch: EvolutionPatchPayload,
    user?: RequestUser | null,
  ): Promise<{
    stagedAsset: StagedAssetSummaryDto;
    updatedPatchJson: EvolutionPatchPayload;
  }> {
    const rawTitle =
      typeof validatedPatch.title === "string" && validatedPatch.title.trim()
        ? validatedPatch.title
        : proposal.title;
    const title = sanitizeEvolutionText(rawTitle, 255);
    const bodyMarkdown =
      typeof validatedPatch.bodyMarkdown === "string"
        ? validatedPatch.bodyMarkdown
        : "";
    const frontMatterYaml =
      typeof validatedPatch.frontMatterYaml === "string" &&
      validatedPatch.frontMatterYaml.trim()
        ? validatedPatch.frontMatterYaml
        : [
            "capabilities:",
            "  - http",
            "constraints:",
            "  maxDurationSec: 600",
          ].join("\n");

    const preferredSlug = normalizeSopSlug(
      typeof validatedPatch.slug === "string" && validatedPatch.slug.trim()
        ? validatedPatch.slug
        : `emp-${employee.name}-${proposal.id.slice(0, 8)}`,
      `${employee.id}:${proposal.id}`,
    );

    const uniqueSlug = await this.ensureUnusedSopSlug(
      em,
      preferredSlug,
      proposal.id,
    );

    const actor = resolveAuditActor(user);
    const createdBy =
      actor.userId !== undefined
        ? `user:${actor.userId}`
        : `employee:${employee.id}`;

    if (this.sopService) {
      try {
        if (!/^[a-z0-9][a-z0-9-]{0,127}$/.test(uniqueSlug)) {
          throw new Error(`Invalid SOP slug: ${uniqueSlug}`);
        }
        const parsedFrontMatter = parseFrontMatterYaml(frontMatterYaml);
        const frontMatterForDraft: Record<string, unknown> = {
          ...parsedFrontMatter,
        };
        if (
          Array.isArray(frontMatterForDraft.acceptance) &&
          frontMatterForDraft.acceptance.length === 0
        ) {
          delete frontMatterForDraft.acceptance;
        }
        if (
          frontMatterForDraft.sop &&
          typeof frontMatterForDraft.sop === "object" &&
          !Array.isArray(frontMatterForDraft.sop)
        ) {
          const sopObj = {
            ...(frontMatterForDraft.sop as Record<string, unknown>),
          };
          if (
            Array.isArray(sopObj.acceptance) &&
            sopObj.acceptance.length === 0
          ) {
            delete sopObj.acceptance;
          }
          frontMatterForDraft.sop = sopObj;
        }
        const validatedFrontMatter = validateFrontMatter(frontMatterForDraft, {
          strict: false,
        });
        const convertKey = `evolution:${proposal.id}`;

        // 始终在同一事务 EntityManager `em` 内写入 sops 草稿行，确保提案 UPDATE 失败时
        // SOP 草稿随事务一并回滚、绝不遗留孤儿草稿。
        const rawInserted: unknown = await em.query(
          `
          INSERT INTO "sops" (
            "slug",
            "title",
            "status",
            "applicationId",
            "frontMatterJson",
            "bodyMarkdown",
            "createdBy",
            "convertKey"
          )
          VALUES ($1, $2, 'draft', NULL, $3::jsonb, $4, $5, $6)
          RETURNING "id", "slug", "title", "status"
          `,
          [
            uniqueSlug,
            title,
            JSON.stringify(validatedFrontMatter),
            bodyMarkdown,
            createdBy,
            convertKey,
          ],
        );

        const inserted = unwrapPgReturningRows<{
          id: string;
          slug: string;
          title: string;
          status: string;
        }>(rawInserted);
        if (inserted.length === 0) {
          throw new Error("failed to insert draft SOP row");
        }
        const draftSop = inserted[0];

        return {
          stagedAsset: {
            kind: "sop_draft",
            id: draftSop.id,
            slug: draftSop.slug,
            title: draftSop.title,
            status: "draft",
          },
          updatedPatchJson: {
            ...validatedPatch,
            slug: draftSop.slug,
            title: draftSop.title,
          },
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        throw EmployeeEvolutionErrors.sopStagingFailed(
          sanitizeEvolutionText(msg, 300),
        );
      }
    }

    // 兜底：未装配 SopService 时安全记录受控草稿载荷快照，不修改任何现有 SOP。
    const stagedPayload = {
      slug: uniqueSlug,
      title,
      frontMatterYaml,
      bodyMarkdown,
      status: "draft",
      createdBy,
      stagedAt: new Date().toISOString(),
    };

    return {
      stagedAsset: {
        kind: "staged_payload",
        id: null,
        slug: uniqueSlug,
        title,
        status: "draft",
      },
      updatedPatchJson: {
        ...validatedPatch,
        slug: uniqueSlug,
        title,
        stagedDraftPayload: stagedPayload,
      },
    };
  }

  /**
   * 避免与已有 `sops.slug` 冲突而覆写存量 SOP 工作副本：若首选 slug 已被占用，
   * 追加提案短哈希或序号后缀生成全新草稿 slug。
   */
  private async ensureUnusedSopSlug(
    em: EntityManager,
    preferredSlug: string,
    proposalId: string,
  ): Promise<string> {
    const shortId = proposalId.replace(/-/g, "").slice(0, 8) || "draft";
    const candidates = [
      preferredSlug,
      normalizeSopSlug(`${preferredSlug.slice(0, 110)}-${shortId}`, proposalId),
      normalizeSopSlug(
        `${preferredSlug.slice(0, 104)}-${shortId}-${Date.now().toString(36).slice(-4)}`,
        `${proposalId}:${Date.now()}`,
      ),
    ];

    for (const candidate of candidates) {
      try {
        const existing = (await em.query(
          `SELECT 1 FROM "sops" WHERE "slug" = $1 LIMIT 1`,
          [candidate],
        )) as unknown[];
        if (existing.length === 0) {
          return candidate;
        }
      } catch (err) {
        if (isUndefinedTableError(err)) {
          return candidate;
        }
        throw err;
      }
    }
    return candidates[candidates.length - 1];
  }

  private async safeQueryRows<T>(
    label: string,
    sql: string,
    params: unknown[],
  ): Promise<T[]> {
    try {
      const rows = (await this.dataSource.query(sql, params)) as T[];
      return Array.isArray(rows) ? rows : [];
    } catch (err) {
      if (isUndefinedTableError(err)) {
        this.logger.warn(
          `[employee-evolution] optional evidence table missing for ${label}; skipping`,
        );
        return [];
      }
      throw err;
    }
  }

  private loadTriggerFailures(
    employeeId: string,
    since: Date,
  ): Promise<ReflectedTriggerFailureRow[]> {
    return this.safeQueryRows<ReflectedTriggerFailureRow>(
      "employee_trigger_runs",
      `
      SELECT "id",
             "errorSummary",
             "skipReason",
             "summaryText",
             "createdAt"
        FROM "employee_trigger_runs"
       WHERE "employeeId" = $1
         AND "status" = 'failed'
         AND "createdAt" >= $2
       ORDER BY "createdAt" DESC
       LIMIT 50
      `,
      [employeeId, since],
    );
  }

  private loadWorkItemFailures(
    employeeId: string,
    since: Date,
  ): Promise<ReflectedWorkItemFailureRow[]> {
    return this.safeQueryRows<ReflectedWorkItemFailureRow>(
      "work_item",
      `
      SELECT "id",
             "state",
             "source",
             "updated_at" AS "updatedAt"
        FROM "work_item"
       WHERE "employee_id" = $1
         AND "state" IN ('failed', 'blocked', 'escalated')
         AND "updated_at" >= $2
       ORDER BY "updated_at" DESC
       LIMIT 50
      `,
      [employeeId, since],
    );
  }

  private loadAuditRejections(
    employeeId: string,
    since: Date,
  ): Promise<ReflectedAuditRejectionRow[]> {
    return this.safeQueryRows<ReflectedAuditRejectionRow>(
      "audit_action",
      `
      SELECT "id"::text AS "id",
             "capability_id" AS "capabilityId",
             "decision",
             "reason_code" AS "reasonCode",
             "result_status" AS "resultStatus",
             "created_at" AS "createdAt"
        FROM "audit_action"
       WHERE "employee_id" = $1
         AND ("decision" = 'deny' OR "result_status" IN ('rejected', 'failure'))
         AND "created_at" >= $2
       ORDER BY "created_at" DESC
       LIMIT 50
      `,
      [employeeId, since],
    );
  }

  private loadNegativeFeedbacks(
    employeeId: string,
    since: Date,
  ): Promise<ReflectedNegativeFeedbackRow[]> {
    return this.safeQueryRows<ReflectedNegativeFeedbackRow>(
      "agent_feedback",
      `
      SELECT "id",
             "reasonTags",
             "comment",
             "createdAt"
        FROM "agent_feedback"
       WHERE "employeeId" = $1
         AND "rating" = 'down'
         AND "createdAt" >= $2
       ORDER BY "createdAt" DESC
       LIMIT 50
      `,
      [employeeId, since],
    );
  }

  /**
   * 仅读取非私密且非敏感的员工级记忆（严格遵守 D-41 私人记忆隔离纪律：
   * 绝不读取 `scope='private'` 或 `sensitivity='sensitive'`）。
   */
  private loadNonPrivateMemories(
    employeeId: string,
    since: Date,
  ): Promise<ReflectedMemoryRow[]> {
    return this.safeQueryRows<ReflectedMemoryRow>(
      "memory",
      `
      SELECT "id",
             "scope",
             "kind",
             "outcome",
             "content",
             "tags",
             "importance",
             "accessCount",
             "updated_at" AS "updatedAt"
        FROM "memory"
       WHERE "employee_id" = $1
         AND "status" = 'active'
         AND "scope" IN ('role', 'team', 'task')
         AND "sensitivity" <> 'sensitive'
         AND (
           "kind" IN ('episode', 'experience')
           OR "accessCount" >= 3
           OR "importance" >= 0.7
         )
         AND "updated_at" >= $2
       ORDER BY "accessCount" DESC, "importance" DESC, "updated_at" DESC
       LIMIT 60
      `,
      [employeeId, since],
    );
  }

  private async safeAudit(payload: AuditLogPayload): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log(payload);
    } catch (err) {
      this.logger.warn(
        `[employee-evolution] audit log failed for action=${payload.action}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }
}
