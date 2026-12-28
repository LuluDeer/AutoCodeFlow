import { Injectable, Logger } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { DataSource, In, type EntityManager, Repository } from "typeorm";

import { AuditService } from "../audit/audit.service";
import { assertAgentSessionAccess } from "../agent/runtime/agent-session-ownership";
import { recordOwnershipAssertion } from "../../common/guards/ownership-assertion.store";
import {
  AgentSession,
  AGENT_TERMINAL_STATUSES,
} from "../agent/entities/agent-session.entity";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { AgentPlanError } from "./agent-plan.errors";
import {
  AgentPlanCard,
  type AgentPlanScope,
  type AgentPlanStep,
} from "./entities/agent-plan-card.entity";
import type {
  ApproveCardDto,
  EnterPlanDto,
  PlanCardRecord,
} from "./dto/agent-plan.dto";
import {
  computeGrantHash,
  computePlanDigest,
  resolvePlanGrantSecret,
  type PlanGrantSnapshot,
} from "./plan-grant-guard";

const AUDIT_RESOURCE = "agent_plan_card";
const AUDIT_ACTIONS = {
  enter: "agent-plan.enter",
  approve: "agent-plan.approve",
  reject: "agent-plan.reject",
  exit: "agent-plan.exit",
} as const;

/** 活跃卡状态：同会话至多一张。 */
const ACTIVE_STATUSES = ["proposed", "approved"] as const;

/** 授权快照落 contextJson 的键名（与 plan-grant-guard 读取口径一致）。 */
const GRANT_KEY = "planGrant";

/**
 * W4-5：Plan 模式会话内切换 + 计划卡审批授权范围绑定。
 *
 * 权限口径复用既有会话归属判定（`agent-session-ownership`）：ADMIN 全量，
 * 普通 USER 仅本人会话，非本人与不存在同形 404。
 *
 * 会话 Plan 身份复用既有表示：`kind='plan'` + `contextJson.planIdentity='plan'`，
 * 原模式存 `contextJson.planBaseMode` 与卡片 `baseMode`；不另造第二套 flag。
 */
@Injectable()
export class AgentPlanService {
  private readonly logger = new Logger(AgentPlanService.name);

  constructor(
    @InjectRepository(AgentPlanCard)
    private readonly cards: Repository<AgentPlanCard>,
    @InjectRepository(AgentSession)
    private readonly sessions: Repository<AgentSession>,
    private readonly audit: AuditService,
    private readonly dataSource: DataSource,
  ) {}

  // ── 进入 / 退出 ────────────────────────────────────────────────────────

  /** 进入 Plan 模式并创建计划卡；已在 Plan 模式且有活跃卡时幂等返回。 */
  async enterPlanMode(
    sessionId: string,
    viewer: AuthUser | null,
    dto: EnterPlanDto,
  ): Promise<PlanCardRecord> {
    const session = await this.requireSession(sessionId, viewer);

    const existing = await this.findActiveCard(sessionId);
    if (existing) return this.toView(existing);

    const goal = dto.goal?.trim() ?? "";
    const steps: AgentPlanStep[] =
      Array.isArray(dto.steps) && dto.steps.length > 0
        ? dto.steps.map((s) => ({ title: s.title, detail: s.detail ?? "" }))
        : [{ title: goal || "计划方案", detail: "" }];
    const resources = Array.isArray(dto.resources) ? dto.resources : [];
    const sideEffects = Array.isArray(dto.sideEffects) ? dto.sideEffects : [];
    const proposedScope: AgentPlanScope = dto.allowedScope ?? {
      tools: [],
      pathPrefixes: [],
    };
    const planDigest = computePlanDigest(steps, resources, sideEffects);

    const baseMode =
      session.kind === "plan"
        ? typeof session.contextJson?.planBaseMode === "string"
          ? session.contextJson.planBaseMode
          : "build"
        : session.kind;

    const card = this.cards.create({
      sessionId,
      planDigest,
      version: 1,
      status: "proposed",
      baseMode,
      steps,
      resources,
      sideEffects,
      allowedScope: proposedScope,
      approvedBy: null,
      approvedAt: null,
    });
    // adr-026-exempt: 新建实体 INSERT（新主键首次落库），不覆盖任何既有行状态
    const saved = await this.cards.save(card);

    await this.dataSource.query(
      `UPDATE "agent_sessions"
        SET "kind" = $2,
            "contextJson" = COALESCE("contextJson", '{}'::jsonb) || $3::jsonb,
            "updatedAt" = now()
        WHERE "id" = $1 AND "status" <> ALL($4::varchar[])`,
      [
        sessionId,
        "plan",
        JSON.stringify({ planIdentity: "plan", planBaseMode: baseMode }),
        [...AGENT_TERMINAL_STATUSES],
      ],
    );

    await this.writeAudit(AUDIT_ACTIONS.enter, saved.id, viewer, {
      baseMode,
      steps: steps.length,
    });
    return this.toView(saved);
  }

  /** 退出 Plan 模式：活跃卡转 exited，恢复原模式，清除授权快照。 */
  async exitPlanMode(
    sessionId: string,
    viewer: AuthUser | null,
  ): Promise<{ exited: boolean; cardId: string | null }> {
    const session = await this.requireSession(sessionId, viewer);
    const active = await this.findActiveCard(sessionId);

    if (!active) {
      // 幂等：本就不在 Plan 模式 / 无活跃卡，仅清残留授权键。
      await this.clearGrant(sessionId, session.kind);
      return { exited: false, cardId: null };
    }

    const baseMode =
      active.baseMode || session.contextJson?.planBaseMode || "build";
    await this.dataSource.transaction(async (m: EntityManager) => {
      const cas = await m
        .getRepository(AgentPlanCard)
        .update(
          { id: active.id, status: In([...ACTIVE_STATUSES]) },
          { status: "exited", version: () => "version + 1" },
        );
      if ((cas.affected ?? 0) === 0) {
        throw new AgentPlanError("AGENT_PLAN_INVALID_STATE", {
          status: active.status,
        });
      }
      await m.query(
        `UPDATE "agent_sessions"
          SET "kind" = $2,
              "contextJson" = COALESCE("contextJson", '{}'::jsonb) - 'planGrant' - 'planIdentity' - 'planBaseMode',
              "updatedAt" = now()
          WHERE "id" = $1`,
        [sessionId, baseMode],
      );
    });

    await this.writeAudit(AUDIT_ACTIONS.exit, active.id, viewer, { baseMode });
    return { exited: true, cardId: active.id };
  }

  // ── 批准 / 驳回 ───────────────────────────────────────────────────────

  /** 批准计划卡：摘要指纹比对 → 范围子集校验 → CAS 抢占 → 授权快照写入会话。 */
  async approveCard(
    cardId: string,
    viewer: AuthUser | null,
    dto: ApproveCardDto,
  ): Promise<PlanCardRecord> {
    const card = await this.requireCard(cardId, viewer);

    // 服务端按当前卡内容重算摘要：库内步骤 / 资源 / 副作用被直接改动后，
    // 旧摘要不再匹配，按 TOCTOU 指纹不符拒绝。
    const currentDigest = computePlanDigest(
      card.steps,
      card.resources,
      card.sideEffects,
    );
    if (dto.digest !== currentDigest) {
      throw new AgentPlanError("AGENT_PLAN_DIGEST_MISMATCH");
    }

    if (card.status === "approved") {
      if (dto.digest !== card.planDigest) {
        throw new AgentPlanError("AGENT_PLAN_DIGEST_MISMATCH");
      }
      return this.toView(card);
    }
    if (card.status !== "proposed") {
      throw new AgentPlanError("AGENT_PLAN_INVALID_STATE", {
        status: card.status,
      });
    }
    if (dto.digest !== card.planDigest) {
      throw new AgentPlanError("AGENT_PLAN_DIGEST_MISMATCH");
    }

    const approvedScope = this.resolveApprovedScope(
      card.allowedScope,
      dto.allowedScope,
    );
    const approvedBy = this.viewerToken(viewer);
    const approvedAt = new Date();

    await this.dataSource.transaction(async (m: EntityManager) => {
      const cas = await m.getRepository(AgentPlanCard).update(
        { id: card.id, status: "proposed", version: card.version },
        {
          status: "approved",
          allowedScope: approvedScope,
          approvedBy,
          approvedAt,
          version: () => "version + 1",
        },
      );
      if ((cas.affected ?? 0) === 0) {
        throw new AgentPlanError("AGENT_PLAN_INVALID_STATE", {
          status: card.status,
        });
      }

      const grant: PlanGrantSnapshot = {
        cardId: card.id,
        digest: card.planDigest,
        version: card.version + 1,
        allowedScope: approvedScope,
        approvedBy,
        approvedAt: approvedAt.toISOString(),
        grantHash: "",
      };
      grant.grantHash = computeGrantHash(
        grant,
        card.sessionId,
        resolvePlanGrantSecret(),
      );

      await m.query(
        `UPDATE "agent_sessions"
          SET "contextJson" = COALESCE("contextJson", '{}'::jsonb) || $2::jsonb,
              "updatedAt" = now()
          WHERE "id" = $1`,
        [card.sessionId, JSON.stringify({ [GRANT_KEY]: grant })],
      );
    });

    await this.writeAudit(AUDIT_ACTIONS.approve, card.id, viewer, {
      tools: approvedScope.tools ?? [],
      pathPrefixes: approvedScope.pathPrefixes ?? [],
    });
    const refreshed = await this.cards.findOneBy({ id: card.id });
    return this.toView(refreshed ?? card);
  }

  /** 驳回提案：proposed → rejected（仅本人 / admin）。 */
  async rejectCard(
    cardId: string,
    viewer: AuthUser | null,
  ): Promise<PlanCardRecord> {
    const card = await this.requireCard(cardId, viewer);
    if (card.status !== "proposed") {
      throw new AgentPlanError("AGENT_PLAN_INVALID_STATE", {
        status: card.status,
      });
    }
    const cas = await this.cards.update(
      { id: card.id, status: "proposed", version: card.version },
      { status: "rejected", version: () => "version + 1" },
    );
    if ((cas.affected ?? 0) === 0) {
      throw new AgentPlanError("AGENT_PLAN_INVALID_STATE", {
        status: card.status,
      });
    }
    await this.writeAudit(AUDIT_ACTIONS.reject, card.id, viewer, {});
    const refreshed = await this.cards.findOneBy({ id: card.id });
    return this.toView(refreshed ?? card);
  }

  // ── 查询 ──────────────────────────────────────────────────────────────

  /** 当前活跃卡 + 会话授权快照摘要（无活跃卡时返回空）。 */
  async getActive(
    sessionId: string,
    viewer: AuthUser | null,
  ): Promise<{ card: PlanCardRecord | null; grant: PlanGrantSnapshot | null }> {
    const session = await this.requireSession(sessionId, viewer);
    const active = await this.findActiveCard(sessionId);
    const grant = this.readGrant(session.contextJson);
    return { card: active ? this.toView(active) : null, grant };
  }

  async getCard(
    cardId: string,
    viewer: AuthUser | null,
  ): Promise<PlanCardRecord> {
    const card = await this.requireCard(cardId, viewer);
    return this.toView(card);
  }

  // ── 内部 ──────────────────────────────────────────────────────────────

  private async findActiveCard(
    sessionId: string,
  ): Promise<AgentPlanCard | null> {
    return this.cards.findOne({
      where: { sessionId, status: In([...ACTIVE_STATUSES]) },
      order: { createdAt: "DESC" },
    });
  }

  private async requireSession(
    sessionId: string,
    viewer: AuthUser | null,
  ): Promise<AgentSession> {
    const session = await this.sessions.findOneBy({ id: sessionId });
    if (!session) {
      throw new AgentPlanError("AGENT_PLAN_SESSION_NOT_FOUND", { sessionId });
    }
    assertAgentSessionAccess(viewer, session);
    recordOwnershipAssertion("agent-plan", "write");
    return session;
  }

  private async requireCard(
    cardId: string,
    viewer: AuthUser | null,
  ): Promise<AgentPlanCard> {
    const card = await this.cards.findOneBy({ id: cardId });
    if (!card) {
      throw new AgentPlanError("AGENT_PLAN_CARD_NOT_FOUND", { cardId });
    }
    const session = await this.sessions.findOneBy({ id: card.sessionId });
    if (!session) {
      throw new AgentPlanError("AGENT_PLAN_CARD_NOT_FOUND", { cardId });
    }
    assertAgentSessionAccess(viewer, session);
    recordOwnershipAssertion("agent-plan", "write");
    return card;
  }

  /** 批准范围必须是提案子集：只能收紧，不能放宽。 */
  private resolveApprovedScope(
    proposed: AgentPlanScope,
    submitted?: Partial<AgentPlanScope>,
  ): AgentPlanScope {
    if (!submitted) return proposed;

    const proposedTools = new Set(proposed.tools ?? []);
    const submittedTools = submitted.tools ?? [];
    if (submittedTools.some((t) => !proposedTools.has(t))) {
      throw new AgentPlanError("AGENT_PLAN_SCOPE_WIDENED", {
        detail: "工具白名单超出提案范围",
      });
    }
    const proposedPrefixes = new Set(proposed.pathPrefixes ?? []);
    const submittedPrefixes = submitted.pathPrefixes ?? [];
    if (submittedPrefixes.some((p) => !proposedPrefixes.has(p))) {
      throw new AgentPlanError("AGENT_PLAN_SCOPE_WIDENED", {
        detail: "路径前缀超出提案范围",
      });
    }
    const proposedTypes = new Set(proposed.resourceTypes ?? []);
    const submittedTypes = submitted.resourceTypes ?? [];
    if (submittedTypes.some((t) => !proposedTypes.has(t))) {
      throw new AgentPlanError("AGENT_PLAN_SCOPE_WIDENED", {
        detail: "资源类型超出提案范围",
      });
    }
    if (
      typeof submitted.maxSideEffects === "number" &&
      typeof proposed.maxSideEffects === "number" &&
      submitted.maxSideEffects > proposed.maxSideEffects
    ) {
      throw new AgentPlanError("AGENT_PLAN_SCOPE_WIDENED", {
        detail: "副作用上限超出提案范围",
      });
    }
    return {
      tools: submittedTools,
      pathPrefixes: submittedPrefixes,
      resourceTypes: submittedTypes.length > 0 ? submittedTypes : undefined,
      maxSideEffects: submitted.maxSideEffects ?? proposed.maxSideEffects,
    };
  }

  private readGrant(
    contextJson: Record<string, unknown> | null,
  ): PlanGrantSnapshot | null {
    if (!contextJson || typeof contextJson.planGrant !== "object") return null;
    const grant = contextJson.planGrant as Record<string, unknown>;
    if (
      typeof grant.cardId !== "string" ||
      typeof grant.grantHash !== "string"
    ) {
      return null;
    }
    return {
      cardId: grant.cardId,
      digest: typeof grant.digest === "string" ? grant.digest : "",
      version: typeof grant.version === "number" ? grant.version : 0,
      allowedScope: (grant.allowedScope as AgentPlanScope) ?? {},
      approvedBy:
        typeof grant.approvedBy === "string" ? grant.approvedBy : null,
      approvedAt:
        typeof grant.approvedAt === "string" ? grant.approvedAt : null,
      grantHash: grant.grantHash,
    };
  }

  private async clearGrant(sessionId: string, kind: string): Promise<void> {
    await this.dataSource.query(
      `UPDATE "agent_sessions"
        SET "kind" = $2,
            "contextJson" = COALESCE("contextJson", '{}'::jsonb) - 'planGrant' - 'planIdentity' - 'planBaseMode',
            "updatedAt" = now()
        WHERE "id" = $1`,
      [sessionId, kind],
    );
  }

  private viewerToken(viewer: AuthUser | null): string {
    if (viewer?.id !== undefined && viewer?.id !== null)
      return `user:${viewer.id}`;
    if (typeof viewer?.username === "string") return `user:${viewer.username}`;
    return "user:unknown";
  }

  private toView(card: AgentPlanCard): PlanCardRecord {
    return {
      id: card.id,
      sessionId: card.sessionId,
      planDigest: card.planDigest,
      version: card.version,
      status: card.status,
      baseMode: card.baseMode,
      steps: card.steps,
      resources: card.resources,
      sideEffects: card.sideEffects,
      allowedScope: card.allowedScope,
      approvedBy: card.approvedBy,
      approvedAt: card.approvedAt,
      createdAt: card.createdAt,
      updatedAt: card.updatedAt,
    };
  }

  /** 审计旁路：写失败只 warn，不阻断已提交的授权 / 状态迁移。 */
  private async writeAudit(
    action: string,
    cardId: string,
    viewer: AuthUser | null,
    detail: Record<string, unknown>,
  ): Promise<void> {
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
    } catch (err) {
      this.logger.warn(
        `audit ${action} ${cardId} failed: ${String((err as Error)?.message ?? err)}`,
      );
    }
  }
}
