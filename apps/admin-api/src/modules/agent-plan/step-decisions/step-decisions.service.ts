import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { type EntityManager, In, Repository } from "typeorm";

import { AppError } from "../../../common/errors/app-error";
import { recordOwnershipAssertion } from "../../../common/guards/ownership-assertion.store";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { AgentSession } from "../../agent/entities/agent-session.entity";
import {
  assertAgentSessionAccess,
  assertAgentSessionOperate,
} from "../../agent/runtime/agent-session-ownership";
import { AuditService } from "../../audit/audit.service";
import { AgentPlanError } from "../agent-plan.errors";
import {
  AgentPlanCard,
  type AgentPlanCardStatus,
  type AgentPlanScope,
  type AgentPlanStep,
} from "../entities/agent-plan-card.entity";
import {
  computeGrantHash,
  computePlanDigest,
  resolvePlanGrantSecret,
  type PlanGrantSnapshot,
} from "../plan-grant-guard";
import type {
  ApplyStepDecisionsDto,
  ApplyStepDecisionsResponseDto,
  PlanChecklistResponseDto,
  UpdateStepProgressDto,
  UpdateStepProgressResponseDto,
} from "./dto/step-decisions.dto";
import {
  applyPlanStepDecisions,
  applyPlanStepProgress,
  computeApprovedStepsDigest,
  computeStepChecklistCounts,
  computeTightenedAllowedTools,
  normalizePlanSteps,
  type PlanChecklistStep,
  type PlanChecklistStepStatus,
} from "./step-decisions.util";

const AUDIT_RESOURCE = "agent_plan_card";
const GRANT_KEY = "planGrant";
export const STEP_DECISIONS_AUDIT_ACTION = "agent_plan.step_decisions.apply";
export const STEP_PROGRESS_AUDIT_ACTION = "agent_plan.step_progress.update";

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function readPlanGrant(
  contextJson: Record<string, unknown> | null | undefined,
): PlanGrantSnapshot | null {
  if (!isPlainRecord(contextJson)) return null;
  const raw = contextJson[GRANT_KEY];
  if (!isPlainRecord(raw)) return null;
  if (typeof raw.cardId !== "string" || typeof raw.grantHash !== "string") {
    return null;
  }
  return {
    cardId: raw.cardId,
    digest: typeof raw.digest === "string" ? raw.digest : "",
    version: typeof raw.version === "number" ? raw.version : 0,
    allowedScope: isPlainRecord(raw.allowedScope)
      ? (raw.allowedScope as AgentPlanScope)
      : {},
    approvedBy: typeof raw.approvedBy === "string" ? raw.approvedBy : null,
    approvedAt: typeof raw.approvedAt === "string" ? raw.approvedAt : null,
    grantHash: raw.grantHash,
  };
}

function buildTightenedPlanGrant(
  existingGrant: PlanGrantSnapshot,
  card: AgentPlanCard,
  tightenedAllowedTools: readonly string[],
  removedTools: readonly string[],
): PlanGrantSnapshot {
  const removedSet = new Set(removedTools);
  const nextTools = Array.isArray(existingGrant.allowedScope.tools)
    ? existingGrant.allowedScope.tools.filter((tool) => !removedSet.has(tool))
    : [...tightenedAllowedTools];
  const nextAllowedScope: AgentPlanScope = {
    ...existingGrant.allowedScope,
    tools: nextTools,
  };
  const nextGrant: PlanGrantSnapshot = {
    ...existingGrant,
    version: card.version + 1,
    allowedScope: nextAllowedScope,
    grantHash: "",
  };
  nextGrant.grantHash = computeGrantHash(
    nextGrant,
    card.sessionId,
    resolvePlanGrantSecret(),
  );
  return nextGrant;
}

/** 允许应用逐步骤决策与进度上报的计划卡活跃状态集合。 */
const MUTABLE_CARD_STATUSES: readonly AgentPlanCardStatus[] = [
  "proposed",
  "approved",
];

/**
 * 计划卡交互式逐步骤勾选审批与实时进度追踪服务（零 DB 迁移）。
 *
 * 持久化策略：
 *  - 规范化步骤条目与状态/备注直接落库于 `agent_plan_cards."steps"` JSONB 列；
 *  - 全部写路径均采用带 `id + version + status` 谓词的原子条件 UPDATE（`version = version + 1`），
 *    杜绝整行回写与并发覆盖；
 *  - 当计划卡仍处于 `proposed` 态时同步重算 `planDigest`，确保后续整卡批准 TOCTOU 摘要校验自洽。
 *
 * 权限策略：
 *  - `getChecklist` 走会话读面归属校验 `assertAgentSessionAccess(viewer, session, { mode: "read" })`
 *    （ADMIN、发起人、交接接收人可读；他人与不存在同形 404）；
 *  - `applyStepDecisions` 与 `updateStepProgress` 走会话写面归属校验
 *    `assertAgentSessionOperate(viewer, session)`（仅 ADMIN 或原发起人），
 *    通过后立即记录 `recordOwnershipAssertion("agent-session", "write")` 证据。
 */
@Injectable()
export class StepDecisionsService {
  private readonly logger = new Logger(StepDecisionsService.name);

  constructor(
    @InjectRepository(AgentPlanCard)
    private readonly cardsRepo: Repository<AgentPlanCard>,
    @InjectRepository(AgentSession)
    private readonly sessionsRepo: Repository<AgentSession>,
    @Optional()
    private readonly audit?: AuditService,
  ) {}

  /** 读取计划卡的规范化步骤检查清单、计数摘要、已批准步骤指纹与收紧后的允许工具列表。 */
  async getChecklist(
    cardId: string,
    viewer: AuthUser | null = null,
  ): Promise<PlanChecklistResponseDto> {
    const { card } = await this.requireCardWithAccess(cardId, viewer, "read");
    const steps = this.normalizeCardSteps(card);
    const counts = computeStepChecklistCounts(steps);
    const approvedStepsDigest = computeApprovedStepsDigest(steps);
    const { tightenedAllowedTools } = computeTightenedAllowedTools(
      steps,
      card.allowedScope?.tools,
    );

    return {
      cardId: card.id,
      sessionId: card.sessionId,
      cardStatus: card.status,
      totalSteps: counts.totalSteps,
      approvedCount: counts.approvedCount,
      skippedCount: counts.skippedCount,
      completedCount: counts.completedCount,
      failedCount: counts.failedCount,
      steps,
      approvedStepsDigest,
      tightenedAllowedTools,
    };
  }

  /**
   * 原子应用用户提交的逐步骤批准 / 跳过 / 修订决定：
   * 校验会话写归属 → 校验步骤存在性与至少 1 步已批准 → 脱敏修订说明 →
   * 计算收紧工具集与系统约束指令 → 条件 CAS 更新 `agent_plan_cards` → 写审计日志。
   */
  async applyStepDecisions(
    cardId: string,
    dto: ApplyStepDecisionsDto,
    viewer: AuthUser | null = null,
  ): Promise<ApplyStepDecisionsResponseDto> {
    const { card, session } = await this.requireCardWithAccess(
      cardId,
      viewer,
      "write",
    );
    this.assertCardMutable(card);

    const normalized = this.normalizeCardSteps(card);
    const result = applyPlanStepDecisions({
      steps: normalized,
      stepDecisions: dto?.stepDecisions ?? [],
      baseAllowedTools: card.allowedScope?.tools,
      cardId: card.id,
    });

    await this.commitCardStepsCas(card, result.steps, {
      session,
      tightenedAllowedTools: result.tightenedAllowedTools,
      removedTools: result.removedTools,
    });

    await this.writeAudit(STEP_DECISIONS_AUDIT_ACTION, card.id, viewer, {
      sessionId: card.sessionId,
      cardStatus: card.status,
      totalSteps: result.counts.totalSteps,
      approvedCount: result.counts.approvedCount,
      skippedCount: result.counts.skippedCount,
      editedCount: result.editedCount,
      approvedStepsDigest: result.approvedStepsDigest,
      tightenedAllowedTools: result.tightenedAllowedTools,
      removedTools: result.removedTools,
    });

    return {
      cardId: card.id,
      sessionId: card.sessionId,
      cardStatus: card.status,
      totalSteps: result.counts.totalSteps,
      approvedCount: result.counts.approvedCount,
      skippedCount: result.counts.skippedCount,
      completedCount: result.counts.completedCount,
      failedCount: result.counts.failedCount,
      steps: result.steps,
      approvedStepsDigest: result.approvedStepsDigest,
      tightenedAllowedTools: result.tightenedAllowedTools,
      checklistDirective: result.checklistDirective,
    };
  }

  /**
   * 推进单个已批准步骤的实时执行进度（`in_progress | completed | failed`），
   * 严格拒绝被跳过（409）或未批准（409）步骤的状态流转，并对可选备注脱敏。
   */
  async updateStepProgress(
    cardId: string,
    stepId: string,
    dto: UpdateStepProgressDto,
    viewer: AuthUser | null = null,
  ): Promise<UpdateStepProgressResponseDto> {
    const { card } = await this.requireCardWithAccess(cardId, viewer, "write");
    this.assertCardMutable(card);

    const normalized = this.normalizeCardSteps(card);
    const result = applyPlanStepProgress({
      steps: normalized,
      stepId,
      status: dto?.status,
      note: dto?.note,
      baseAllowedTools: card.allowedScope?.tools,
    });

    await this.commitCardStepsCas(card, result.steps);

    await this.writeAudit(STEP_PROGRESS_AUDIT_ACTION, card.id, viewer, {
      sessionId: card.sessionId,
      stepId: result.updatedStep.id,
      previousStatus: result.previousStatus,
      nextStatus: result.updatedStep.status,
      hasNote: Boolean(result.updatedStep.note),
    });

    return {
      cardId: card.id,
      sessionId: card.sessionId,
      cardStatus: card.status,
      totalSteps: result.counts.totalSteps,
      approvedCount: result.counts.approvedCount,
      skippedCount: result.counts.skippedCount,
      completedCount: result.counts.completedCount,
      failedCount: result.counts.failedCount,
      steps: result.steps,
      approvedStepsDigest: result.approvedStepsDigest,
      tightenedAllowedTools: result.tightenedAllowedTools,
      updatedStep: result.updatedStep,
    };
  }

  private async requireCardWithAccess(
    cardId: string,
    viewer: AuthUser | null,
    mode: "read" | "write",
  ): Promise<{ card: AgentPlanCard; session: AgentSession }> {
    const card = await this.cardsRepo.findOne({ where: { id: cardId } });
    if (!card) {
      throw new AgentPlanError("AGENT_PLAN_CARD_NOT_FOUND", { cardId });
    }
    const session = await this.sessionsRepo.findOne({
      where: { id: card.sessionId },
    });
    if (!session) {
      throw new AgentPlanError("AGENT_PLAN_CARD_NOT_FOUND", { cardId });
    }

    if (mode === "write") {
      assertAgentSessionOperate(viewer, session);
      recordOwnershipAssertion("agent-session", "write");
    } else {
      assertAgentSessionAccess(viewer, session, { mode: "read" });
    }

    return { card, session };
  }

  private assertCardMutable(card: AgentPlanCard): void {
    if (!MUTABLE_CARD_STATUSES.includes(card.status)) {
      throw new AgentPlanError("AGENT_PLAN_INVALID_STATE", {
        status: card.status,
      });
    }
  }

  private normalizeCardSteps(card: AgentPlanCard): PlanChecklistStep[] {
    const defaultStatus: PlanChecklistStepStatus =
      card.status === "approved" ? "approved" : "proposed";
    return normalizePlanSteps(card.steps, { defaultStatus });
  }

  /**
   * 乐观锁条件 UPDATE 写回 `agent_plan_cards."steps"`，递增 `version`。
   * - 仅当卡片仍为 `proposed` 时重算 `planDigest`，避免破坏已批准卡片的 `planGrant` 指纹；
   * - 当 `card.allowedScope` 存在且 `removedTools.length > 0` 时同步收紧并落库 `allowedScope.tools`；
   * - 当卡片已处于 `approved` 态且移除了被跳过步骤独占工具时，在同事务内同步收紧并重签
   *   `agent_sessions."contextJson".planGrant.allowedScope.tools`，让 `PlanGrantGuard` 立即生效。
   */
  private async commitCardStepsCas(
    card: AgentPlanCard,
    nextSteps: PlanChecklistStep[],
    tightenOptions?: {
      session: AgentSession;
      tightenedAllowedTools: readonly string[];
      removedTools: readonly string[];
    },
  ): Promise<void> {
    const nextPlanDigest =
      card.status === "proposed"
        ? computePlanDigest(nextSteps, card.resources, card.sideEffects)
        : undefined;

    const removedTools = tightenOptions?.removedTools ?? [];
    const tightenedAllowedTools = tightenOptions?.tightenedAllowedTools ?? [];
    const nextAllowedScope: AgentPlanScope | undefined =
      card.allowedScope && removedTools.length > 0
        ? {
            ...card.allowedScope,
            tools: [...tightenedAllowedTools],
          }
        : undefined;
    const shouldTightenPlanGrant =
      card.status === "approved" && removedTools.length > 0;

    const cardPatch = {
      steps: nextSteps as AgentPlanStep[],
      ...(nextPlanDigest ? { planDigest: nextPlanDigest } : {}),
      ...(nextAllowedScope ? { allowedScope: nextAllowedScope } : {}),
      version: () => "version + 1",
    };

    const manager = this.cardsRepo.manager;
    if (typeof manager?.transaction === "function") {
      await manager.transaction(async (em: EntityManager) => {
        const cas = await em.getRepository(AgentPlanCard).update(
          {
            id: card.id,
            version: card.version,
            status: In([...MUTABLE_CARD_STATUSES]),
          },
          cardPatch,
        );
        if ((cas.affected ?? 0) === 0) {
          throw new AppError("STATUS_CONFLICT", {
            detail: "计划卡状态或版本已变更，请刷新后重试",
          });
        }
        if (shouldTightenPlanGrant) {
          const latestSession =
            (await em
              .getRepository(AgentSession)
              .findOne({ where: { id: card.sessionId } })) ??
            tightenOptions?.session ??
            null;
          const existingGrant = readPlanGrant(latestSession?.contextJson);
          if (existingGrant && existingGrant.cardId === card.id) {
            const nextGrant = buildTightenedPlanGrant(
              existingGrant,
              card,
              tightenedAllowedTools,
              removedTools,
            );
            await em.query(
              `UPDATE "agent_sessions"
                 SET "contextJson" = COALESCE("contextJson", '{}'::jsonb) || $2::jsonb,
                     "updatedAt" = now()
               WHERE "id" = $1`,
              [card.sessionId, JSON.stringify({ [GRANT_KEY]: nextGrant })],
            );
          }
        }
      });
      return;
    }

    const cas = await this.cardsRepo.update(
      {
        id: card.id,
        version: card.version,
        status: In([...MUTABLE_CARD_STATUSES]),
      },
      cardPatch,
    );

    if ((cas.affected ?? 0) === 0) {
      throw new AppError("STATUS_CONFLICT", {
        detail: "计划卡状态或版本已变更，请刷新后重试",
      });
    }

    if (shouldTightenPlanGrant) {
      const existingGrant = readPlanGrant(tightenOptions?.session?.contextJson);
      if (existingGrant && existingGrant.cardId === card.id) {
        const nextGrant = buildTightenedPlanGrant(
          existingGrant,
          card,
          tightenedAllowedTools,
          removedTools,
        );
        if (typeof this.sessionsRepo.manager?.query === "function") {
          await this.sessionsRepo.manager.query(
            `UPDATE "agent_sessions"
               SET "contextJson" = COALESCE("contextJson", '{}'::jsonb) || $2::jsonb,
                   "updatedAt" = now()
             WHERE "id" = $1`,
            [card.sessionId, JSON.stringify({ [GRANT_KEY]: nextGrant })],
          );
        } else if (typeof this.sessionsRepo.update === "function") {
          await this.sessionsRepo.update(
            { id: card.sessionId },
            {
              contextJson: {
                ...(tightenOptions?.session?.contextJson ?? {}),
                [GRANT_KEY]: nextGrant,
              },
            },
          );
        }
      }
    }
  }

  /** 审计旁路（fail-open）：审计落库异常仅 warn，不阻断已提交的计划步骤更新。 */
  private async writeAudit(
    action: string,
    cardId: string,
    viewer: AuthUser | null,
    detail: Record<string, unknown>,
  ): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log({
        userId: viewer?.id,
        username: viewer?.username,
        action,
        resource: AUDIT_RESOURCE,
        resourceId: cardId,
        detail,
        result: "success",
      });
    } catch (err: unknown) {
      this.logger.warn(
        `记录计划步骤审计日志失败（action=${action} cardId=${cardId}）：${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }
}
