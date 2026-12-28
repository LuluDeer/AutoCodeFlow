// ALLOW: Wave 44–58 功能与测试集中本文件（@Injectable PlanCrewMindMapService 构造器 9 个位置参数 > 8）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { randomUUID } from "node:crypto";
import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository, type EntityManager } from "typeorm";

import { AppError } from "../../../common/errors/app-error";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { sanitizeSecrets } from "../../../common/utils/sanitize-secrets.util";
import { AgentPlanError } from "../../agent-plan/agent-plan.errors";
import { AgentPlanCard } from "../../agent-plan/entities/agent-plan-card.entity";
import {
  normalizePlanSteps,
  type PlanChecklistStepStatus,
} from "../../agent-plan/step-decisions/step-decisions.util";
import { AuditService } from "../../audit/audit.service";
import { AgentSession } from "../entities/agent-session.entity";
import { AgentStep, type AgentStepRole } from "../entities/agent-step.entity";
import { AgentMindMapEdge } from "../mind-map/entities/agent-mind-map-edge.entity";
import { AgentMindMapNode } from "../mind-map/entities/agent-mind-map-node.entity";
import {
  AgentMindMapService,
  MIND_MAP_GOAL_TITLE,
  mindMapStateFromRows,
  toMindMapGraph,
  type MindMapGraph,
} from "../mind-map/mind-map.service";
import {
  applyMindMapOps,
  MIND_MAP_GOAL_KIND,
  MIND_MAP_GOAL_NODE_KEY,
  MIND_MAP_LIMITS,
  type MindMapState,
} from "../mind-map/mind-map.util";
import {
  assertAgentSessionAccess,
  assertAgentSessionOperate,
} from "../runtime/agent-session-ownership";
import { AgentSessionService } from "../runtime/agent-session.service";
import { AgentTeamTaskService } from "../team-task/team-task.service";
import type {
  ApplyOperatorMindMapOpsDto,
  DispatchCrewDto,
  DispatchCrewResponseDto,
  EditForkSessionDto,
  EditForkSessionResponseDto,
  MaterializedCrewTaskDto,
  MindMapFooterQueryDto,
  MindMapFooterResponseDto,
  OperatorMindMapOpDto,
} from "./dto/plan-crew-mindmap.dto";
import {
  buildCrewDispatchPlan,
  buildCrewTaskDescription,
  clipForkedSessionTitle,
  clipTeamTaskSubject,
  computeMindMapStatusCounts,
  DEFAULT_MIND_MAP_FOOTER_MAX_TOKENS,
  estimateTokenCount,
  MAX_EDITED_USER_CONTENT_LENGTH,
  MAX_MIND_MAP_FOOTER_MAX_TOKENS,
  MIN_MIND_MAP_FOOTER_MAX_TOKENS,
  renderMindMapLiveFooter,
} from "./plan-crew-mindmap.util";

export const PLAN_CREW_DISPATCH_AUDIT_ACTION = "agent_plan.crew_dispatch";
export const MIND_MAP_OPERATOR_OPS_AUDIT_ACTION = "agent_mind_map.operator_ops";
export const SESSION_EDIT_FORK_AUDIT_ACTION = "agent_session.edit_fork";

const PLAN_CARD_AUDIT_RESOURCE = "agent_plan_card";
const AGENT_SESSION_AUDIT_RESOURCE = "agent_session";

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function clampFooterMaxTokens(raw?: number): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    return DEFAULT_MIND_MAP_FOOTER_MAX_TOKENS;
  }
  const int = Math.floor(raw);
  return Math.min(
    MAX_MIND_MAP_FOOTER_MAX_TOKENS,
    Math.max(MIN_MIND_MAP_FOOTER_MAX_TOKENS, int),
  );
}

function edgeSignature(edge: {
  fromKey: string;
  toKey: string;
  rel: string;
}): string {
  return `${edge.fromKey}\u0000${edge.toKey}\u0000${edge.rel}`;
}

function extractSiblingForkSeq(
  contextJson: Record<string, unknown> | null | undefined,
): number | null {
  if (!isRecord(contextJson)) return null;
  const origin = contextJson.branchOrigin;
  if (
    isRecord(origin) &&
    typeof origin.forkedAtStepSeq === "number" &&
    Number.isInteger(origin.forkedAtStepSeq)
  ) {
    return origin.forkedAtStepSeq;
  }
  const meta = contextJson.branchMeta;
  if (
    isRecord(meta) &&
    typeof meta.forkedAtStepSeq === "number" &&
    Number.isInteger(meta.forkedAtStepSeq)
  ) {
    return meta.forkedAtStepSeq;
  }
  return null;
}

/**
 * Plan-to-Crew 受控协作派发桥接、探索图实时注脚与行内消息编辑分支服务（零 DB 迁移）。
 *
 * 复用既有持久化表：
 *  - `agent_plan_cards`（计划步骤清单与授权工具范围）；
 *  - `agent_team_tasks`（经可选 `AgentTeamTaskService` 实体化协作任务波次）；
 *  - `agent_mind_map_nodes` / `agent_mind_map_edges`（经可选 `AgentMindMapService` 或仓储读写）；
 *  - `agent_sessions` / `agent_steps`（编辑分支复制前序步骤并追加脱敏后的新用户消息）。
 */
@Injectable()
export class PlanCrewMindMapService {
  private readonly logger = new Logger(PlanCrewMindMapService.name);

  constructor(
    @InjectRepository(AgentPlanCard)
    private readonly cardsRepo: Repository<AgentPlanCard>,
    @InjectRepository(AgentSession)
    private readonly sessionsRepo: Repository<AgentSession>,
    @InjectRepository(AgentStep)
    private readonly stepsRepo: Repository<AgentStep>,
    @Optional()
    @InjectRepository(AgentMindMapNode)
    private readonly mindMapNodesRepo?: Repository<AgentMindMapNode>,
    @Optional()
    @InjectRepository(AgentMindMapEdge)
    private readonly mindMapEdgesRepo?: Repository<AgentMindMapEdge>,
    @Optional()
    private readonly teamTasks?: AgentTeamTaskService,
    @Optional()
    private readonly mindMap?: AgentMindMapService,
    @Optional()
    private readonly sessionService?: AgentSessionService,
    @Optional()
    private readonly audit?: AuditService,
  ) {}

  // ── 1. Plan-to-Crew Supervised Dispatch Bridge ───────────────────────────

  /**
   * 校验计划卡写权限与 DAG 依赖/写作用域冲突，并按波次将已批准步骤实体化为 `AgentTeamTask`。
   *
   * - `dryRun: true`：仅校验与返回波次/冲突预览，不创建任务、不写审计、冲突不抛 409；
   * - `dryRun !== true`：要求 `confirmed === true`；若存在并发写作用域冲突则抛 409 并附带完整冲突清单。
   */
  async dispatchCrew(
    cardId: string,
    dto: DispatchCrewDto,
    viewer: AuthUser | null = null,
  ): Promise<DispatchCrewResponseDto> {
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
    assertAgentSessionOperate(viewer, session);

    if (card.status === "rejected" || card.status === "exited") {
      throw new AppError("STATUS_CONFLICT", {
        detail: `计划卡当前处于 ${card.status} 终态，不允许派发协作执行`,
      });
    }

    const dryRun = dto?.dryRun === true;
    if (!dryRun && dto?.confirmed !== true) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "派发协作执行需要显式确认 confirmed=true",
      });
    }

    const defaultStatus: PlanChecklistStepStatus =
      card.status === "approved" ? "approved" : "proposed";
    const normalizedSteps = normalizePlanSteps(card.steps, { defaultStatus });
    const plan = buildCrewDispatchPlan(
      normalizedSteps,
      dto?.assignments ?? [],
      {
        baseAllowedTools: card.allowedScope?.tools,
      },
    );

    if (plan.hasCollisions && !dryRun) {
      {
        const err = new AppError("CREW_WRITE_SCOPE_COLLISION", {
          message: `检测到 ${plan.collisions.length} 处并发步骤写作用域冲突，请调整依赖关系或写作用域后重试`,
          collisions: plan.collisions,
          waves: plan.waves,
        });
        // 兼容既有契约：getResponse() 顶层仍带 collisions / waves（原内联对象形态字段）
        const resp = err.getResponse() as Record<string, unknown>;
        resp["collisions"] = plan.collisions;
        resp["waves"] = plan.waves;
        throw err;
      }
    }

    if (dryRun) {
      return {
        cardId: card.id,
        sessionId: session.id,
        cardStatus: card.status,
        dryRun: true,
        dispatched: false,
        waves: plan.waves,
        steps: plan.steps,
        collisions: plan.collisions,
        hasCollisions: plan.hasCollisions,
        tightenedAllowedTools: plan.tightenedAllowedTools,
        skippedStepIds: plan.skippedStepIds,
        materializedTasks: [],
        materializedCount: 0,
        degradedReason: null,
      };
    }

    const materializedTasks: MaterializedCrewTaskDto[] = [];
    let degradedReason: string | null = null;
    let dispatched = false;

    if (this.teamTasks) {
      const stepIdToTaskId = new Map<string, string>();
      const actor = this.actorOf(viewer);

      for (const wave of plan.waves) {
        for (const step of wave.steps) {
          const blockedBy = step.dependsOnStepIds
            .map((depId) => stepIdToTaskId.get(depId))
            .filter((id): id is string => Boolean(id));
          const created = await this.teamTasks.create(
            {
              rootSessionId: session.id,
              subject: clipTeamTaskSubject(step.stepId, step.title),
              description: buildCrewTaskDescription(card.id, step),
              blockedBy,
              writeScopes: step.writeScopes,
              createdBy: actor,
            },
            viewer,
          );
          stepIdToTaskId.set(step.stepId, created.id);
          materializedTasks.push({
            stepId: step.stepId,
            taskId: created.id,
            subject: created.subject,
            status: created.status,
            waveIndex: step.waveIndex,
            blockedBy: [...created.blockedBy],
            writeScopes: [...created.writeScopes],
            assigneeEmployeeId: step.assigneeEmployeeId,
            verifierEmployeeId: step.verifierEmployeeId,
            allowedTools: [...step.allowedTools],
            ready: created.ready,
          });
        }
      }
      dispatched = materializedTasks.length > 0;
    } else {
      degradedReason = "TEAM_TASK_SERVICE_UNAVAILABLE";
    }

    await this.writeAudit(
      PLAN_CREW_DISPATCH_AUDIT_ACTION,
      PLAN_CARD_AUDIT_RESOURCE,
      card.id,
      viewer,
      {
        sessionId: session.id,
        cardStatus: card.status,
        stepCount: plan.steps.length,
        waveCount: plan.waves.length,
        materializedCount: materializedTasks.length,
        taskIds: materializedTasks.map((task) => task.taskId),
        tightenedAllowedTools: plan.tightenedAllowedTools,
        skippedStepIds: plan.skippedStepIds,
        degradedReason,
      },
    );

    return {
      cardId: card.id,
      sessionId: session.id,
      cardStatus: card.status,
      dryRun: false,
      dispatched,
      waves: plan.waves,
      steps: plan.steps,
      collisions: plan.collisions,
      hasCollisions: plan.hasCollisions,
      tightenedAllowedTools: plan.tightenedAllowedTools,
      skippedStepIds: plan.skippedStepIds,
      materializedTasks,
      materializedCount: materializedTasks.length,
      degradedReason,
    };
  }

  // ── 2. Investigation Mind-Map Live Footer & Operator Actions ─────────────

  /**
   * 读取会话探索图并渲染有界实时注脚（默认 ≤ 300 tokens）。
   * 会话读归属校验 fail-closed；底层探索图存储缺失/异常时 fail-open 返回空图。
   */
  async getMindMapFooter(
    sessionId: string,
    query: MindMapFooterQueryDto = {},
    viewer: AuthUser | null = null,
  ): Promise<MindMapFooterResponseDto> {
    await this.requireSessionAccess(sessionId, viewer, "read");
    const maxTokens = clampFooterMaxTokens(query?.maxTokens);

    let graph: MindMapGraph = { goal: null, nodes: [], edges: [] };
    let degraded = false;

    try {
      if (this.mindMap) {
        graph = await this.mindMap.getGraph(sessionId, viewer);
      } else if (this.mindMapNodesRepo && this.mindMapEdgesRepo) {
        const [nodeRows, edgeRows] = await Promise.all([
          this.mindMapNodesRepo.find({ where: { sessionId } }),
          this.mindMapEdgesRepo.find({ where: { sessionId } }),
        ]);
        graph = toMindMapGraph(mindMapStateFromRows(nodeRows, edgeRows));
      } else {
        degraded = true;
      }
    } catch (err: unknown) {
      degraded = true;
      this.logger.warn(
        `读取会话探索图失败，已 fail-open 返回空图（sessionId=${sessionId}）：${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }

    return this.buildMindMapFooterResponse(
      sessionId,
      graph,
      maxTokens,
      degraded,
    );
  }

  /**
   * 工作台操作员探索图写入接口：支持新增假设分支（`add_node`，可省略 `nodeKey` 自动生成）
   * 或将节点状态直接更新为 `open | verified | solved | refuted`（`update_status`），
   * 返回最新探索图与重渲染的实时注脚。
   */
  async applyOperatorMindMapOps(
    sessionId: string,
    dto: ApplyOperatorMindMapOpsDto,
    viewer: AuthUser | null = null,
  ): Promise<MindMapFooterResponseDto> {
    await this.requireSessionAccess(sessionId, viewer, "write");

    if (!Array.isArray(dto?.ops) || dto.ops.length === 0) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "ops 必须为非空操作数组",
      });
    }

    const preparedOps = dto.ops.map((raw) =>
      this.prepareOperatorMindMapOp(raw),
    );
    const maxTokens = clampFooterMaxTokens(dto?.maxTokens);

    let graph: MindMapGraph;
    if (this.mindMap) {
      graph = await this.mindMap.applyOps(sessionId, preparedOps, viewer);
    } else if (this.mindMapNodesRepo && this.mindMapEdgesRepo) {
      graph = await this.applyOpsViaRepos(sessionId, preparedOps);
    } else {
      throw new AppError("STATUS_SERVICE_UNAVAILABLE", {
        detail: "探索图存储服务当前不可用",
      });
    }

    const response = this.buildMindMapFooterResponse(
      sessionId,
      graph,
      maxTokens,
      false,
    );

    await this.writeAudit(
      MIND_MAP_OPERATOR_OPS_AUDIT_ACTION,
      AGENT_SESSION_AUDIT_RESOURCE,
      sessionId,
      viewer,
      {
        opCount: preparedOps.length,
        opKinds: preparedOps.map((item) => item.op),
        nodeCount: response.counts.total,
        counts: response.counts,
      },
    );

    return response;
  }

  // ── 3. Inline User-Message Edit-and-Fork ─────────────────────────────────

  /**
   * 行内编辑历史用户消息并创建新分支会话（原会话零修改）：
   *  - 校验写归属（仅 ADMIN 或原发起人，交接接收人与他人同形 404）；
   *  - 校验 `editStepSeq` 精确命中 `role === 'user'` 的步骤（非 user 或不存在返回 400）；
   *  - 复制原会话及 `seq < editStepSeq` 的全部前序步骤；
   *  - 在新分支 `contextJson` 中写入 `branchOrigin: { parentSessionId, forkedAtStepSeq, siblingIndex }`
   *    与兼容字段 `branchMeta`，并裁剪新标题至 `<= 255` 字符；
   *  - 追加经 `sanitizeSecrets` 脱敏后的 `editedContent` 作为新用户轮次并记录 `agent_session.edit_fork` 审计。
   */
  async editForkSession(
    sessionId: string,
    dto: EditForkSessionDto,
    viewer: AuthUser | null = null,
  ): Promise<EditForkSessionResponseDto> {
    const parent = await this.requireSessionAccess(sessionId, viewer, "write");

    const editStepSeq = dto?.editStepSeq;
    if (
      typeof editStepSeq !== "number" ||
      !Number.isInteger(editStepSeq) ||
      editStepSeq < 1
    ) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "editStepSeq 必须为大于等于 1 的整数",
      });
    }

    const rawEdited =
      typeof dto?.editedContent === "string" ? dto.editedContent.trim() : "";
    if (!rawEdited) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "editedContent 不能为空",
      });
    }
    const scrubbedContent = sanitizeSecrets(rawEdited, {
      maxLength: MAX_EDITED_USER_CONTENT_LENGTH,
    });

    const allSteps = await this.listParentSteps(parent.id);
    const targetStep = allSteps.find((step) => step.seq === editStepSeq);
    if (!targetStep) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `会话中不存在序号为 ${editStepSeq} 的步骤`,
      });
    }
    if (targetStep.role !== "user") {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `仅支持编辑用户消息步骤（role=user），步骤 #${editStepSeq} 的角色为 ${targetStep.role}`,
      });
    }

    const priorSteps = allSteps
      .filter((step) => step.seq < editStepSeq)
      .sort((left, right) => left.seq - right.seq);

    const siblingIndex = await this.computeSiblingIndex(parent.id, editStepSeq);
    const title = clipForkedSessionTitle({
      parentTitle: parent.title,
      fallbackKind: parent.kind,
      editStepSeq,
      customTitle: dto?.title,
    });

    const branchOrigin = {
      parentSessionId: parent.id,
      forkedAtStepSeq: editStepSeq,
      siblingIndex,
    };

    const nextContext = this.buildForkedContextJson(
      parent.contextJson,
      branchOrigin,
      dto?.title,
      parent.kind,
    );

    const { forkedSessionId, appendedStepSeq } =
      await this.materializeEditForkedSession({
        parent,
        title,
        nextContext,
        priorSteps,
        scrubbedContent,
        viewer,
      });

    await this.writeAudit(
      SESSION_EDIT_FORK_AUDIT_ACTION,
      AGENT_SESSION_AUDIT_RESOURCE,
      forkedSessionId,
      viewer,
      {
        parentSessionId: parent.id,
        forkedSessionId,
        forkedAtStepSeq: editStepSeq,
        siblingIndex,
        copiedStepsCount: priorSteps.length,
        appendedStepSeq,
        title,
      },
    );

    return {
      forkedSessionId,
      parentSessionId: parent.id,
      forkedAtStepSeq: editStepSeq,
      siblingIndex,
      copiedStepsCount: priorSteps.length,
      appendedStepSeq,
      title,
      branchOrigin,
    };
  }

  // ── Internal Helpers ─────────────────────────────────────────────────────

  private async requireSessionAccess(
    sessionId: string,
    viewer: AuthUser | null,
    mode: "read" | "write",
  ): Promise<AgentSession> {
    const session = await this.sessionsRepo.findOne({
      where: { id: sessionId },
    });
    if (!session) {
      throw new AppError("AGENT_SESSION_NOT_FOUND", { sessionId });
    }
    if (mode === "write") {
      assertAgentSessionOperate(viewer, session);
    } else {
      assertAgentSessionAccess(viewer, session, { mode: "read" });
    }
    return session;
  }

  private buildMindMapFooterResponse(
    sessionId: string,
    graph: MindMapGraph,
    maxTokens: number,
    degraded: boolean,
  ): MindMapFooterResponseDto {
    const counts = computeMindMapStatusCounts(graph.nodes);
    const liveFooterText = renderMindMapLiveFooter(
      graph.nodes,
      graph.edges,
      maxTokens,
    );
    const estimatedTokens = estimateTokenCount(liveFooterText);
    return {
      sessionId,
      goal: graph.goal ?? null,
      nodes: graph.nodes,
      edges: graph.edges,
      counts,
      liveFooterText,
      estimatedTokens,
      maxTokens,
      ...(degraded ? { degraded: true } : {}),
    };
  }

  private prepareOperatorMindMapOp(
    raw: OperatorMindMapOpDto,
  ): Record<string, unknown> {
    const op = typeof raw?.op === "string" ? raw.op.trim() : "";
    const out: Record<string, unknown> = { op };

    if (typeof raw?.text === "string") {
      out.text = sanitizeSecrets(raw.text.trim(), {
        maxLength: MIND_MAP_LIMITS.maxGoalLength,
      });
    }
    if (typeof raw?.nodeKey === "string" && raw.nodeKey.trim().length > 0) {
      out.nodeKey = raw.nodeKey.trim();
    } else if (op === "add_node") {
      out.nodeKey = `hyp-${randomUUID().replace(/-/g, "").slice(0, 8)}`;
    }
    if (typeof raw?.title === "string") {
      out.title = sanitizeSecrets(raw.title.trim(), {
        maxLength: MIND_MAP_LIMITS.maxTitleLength,
      });
    }
    if (typeof raw?.body === "string") {
      out.body = sanitizeSecrets(raw.body.trim(), {
        maxLength: MIND_MAP_LIMITS.maxBodyLength,
      });
    }
    if (typeof raw?.kind === "string") {
      out.kind = raw.kind.trim();
    }
    if (typeof raw?.parentKey === "string") {
      out.parentKey = raw.parentKey.trim();
    }
    if (typeof raw?.status === "string") {
      out.status = raw.status.trim();
    }
    if (typeof raw?.fromKey === "string") {
      out.fromKey = raw.fromKey.trim();
    }
    if (typeof raw?.toKey === "string") {
      out.toKey = raw.toKey.trim();
    }
    if (typeof raw?.rel === "string") {
      out.rel = raw.rel.trim();
    }
    return out;
  }

  private async applyOpsViaRepos(
    sessionId: string,
    ops: readonly Record<string, unknown>[],
  ): Promise<MindMapGraph> {
    const nodeRepo = this.mindMapNodesRepo!;
    const edgeRepo = this.mindMapEdgesRepo!;

    const persistState = async (
      nRepo: Repository<AgentMindMapNode>,
      eRepo: Repository<AgentMindMapEdge>,
    ): Promise<MindMapGraph> => {
      const [nodeRows, edgeRows] = await Promise.all([
        nRepo.find({ where: { sessionId } }),
        eRepo.find({ where: { sessionId } }),
      ]);
      const state = mindMapStateFromRows(nodeRows, edgeRows);
      const next: MindMapState = applyMindMapOps(state, ops);

      const upsertRows: Array<Partial<AgentMindMapNode>> = next.nodes.map(
        (node) => ({
          sessionId,
          nodeKey: node.nodeKey,
          title: node.title,
          body: node.body,
          kind: node.kind,
          status: node.status,
          parentKey: node.parentKey,
          updatedAt: new Date(),
        }),
      );
      if (next.goal !== null) {
        upsertRows.push({
          sessionId,
          nodeKey: MIND_MAP_GOAL_NODE_KEY,
          title: MIND_MAP_GOAL_TITLE,
          body: next.goal,
          kind: MIND_MAP_GOAL_KIND,
          status: "open",
          parentKey: null,
          updatedAt: new Date(),
        });
      }
      if (upsertRows.length > 0) {
        await nRepo.upsert(upsertRows, ["sessionId", "nodeKey"]);
      }

      const currentKeys = new Set(edgeRows.map(edgeSignature));
      const nextKeys = new Set(next.edges.map(edgeSignature));
      for (const edge of next.edges) {
        if (currentKeys.has(edgeSignature(edge))) continue;
        await eRepo.insert({
          sessionId,
          fromKey: edge.fromKey,
          toKey: edge.toKey,
          rel: edge.rel,
        });
      }
      for (const edge of edgeRows) {
        if (nextKeys.has(edgeSignature(edge))) continue;
        await eRepo.delete({
          sessionId,
          fromKey: edge.fromKey,
          toKey: edge.toKey,
          rel: edge.rel,
        });
      }
      return toMindMapGraph(next);
    };

    if (typeof nodeRepo.manager?.transaction === "function") {
      return nodeRepo.manager.transaction(async (em: EntityManager) =>
        persistState(
          em.getRepository(AgentMindMapNode),
          em.getRepository(AgentMindMapEdge),
        ),
      );
    }
    return persistState(nodeRepo, edgeRepo);
  }

  private async listParentSteps(sessionId: string): Promise<AgentStep[]> {
    if (
      this.sessionService &&
      typeof this.sessionService.listSteps === "function"
    ) {
      return this.sessionService.listSteps(sessionId);
    }
    return this.stepsRepo.find({
      where: { sessionId },
      order: { seq: "ASC" },
    });
  }

  private async computeSiblingIndex(
    parentSessionId: string,
    editStepSeq: number,
  ): Promise<number> {
    let children: AgentSession[] = [];
    if (
      this.sessionService &&
      typeof this.sessionService.findChildren === "function"
    ) {
      children = await this.sessionService.findChildren(parentSessionId);
    } else if (typeof this.sessionsRepo.find === "function") {
      children = await this.sessionsRepo.find({
        where: { parentSessionId },
      });
    }
    const matching = children.filter(
      (child) => extractSiblingForkSeq(child.contextJson) === editStepSeq,
    );
    return matching.length + 1;
  }

  private buildForkedContextJson(
    parentContext: Record<string, unknown> | null | undefined,
    branchOrigin: {
      parentSessionId: string;
      forkedAtStepSeq: number;
      siblingIndex: number;
    },
    customTitle: string | undefined,
    fallbackKind: string,
  ): Record<string, unknown> {
    const base: Record<string, unknown> = isRecord(parentContext)
      ? { ...parentContext }
      : {};
    // 清除与父会话 id 绑定的 Plan HMAC 授权快照，避免跨会话误用
    delete base.planGrant;
    delete base.planIdentity;
    delete base.planBaseMode;

    const label =
      typeof customTitle === "string" && customTitle.trim()
        ? clipForkedSessionTitle({
            fallbackKind,
            editStepSeq: branchOrigin.forkedAtStepSeq,
            customTitle,
            maxLength: 120,
          })
        : undefined;

    return {
      ...base,
      branchOrigin,
      branchMeta: {
        forkedFromSessionId: branchOrigin.parentSessionId,
        forkedAtStepSeq: branchOrigin.forkedAtStepSeq,
        ...(label ? { label } : {}),
      },
    };
  }

  private async materializeEditForkedSession(params: {
    parent: AgentSession;
    title: string;
    nextContext: Record<string, unknown>;
    priorSteps: readonly AgentStep[];
    scrubbedContent: string;
    viewer: AuthUser | null;
  }): Promise<{ forkedSessionId: string; appendedStepSeq: number }> {
    const { parent, title, nextContext, priorSteps, scrubbedContent, viewer } =
      params;

    if (
      this.sessionService &&
      typeof this.sessionService.create === "function" &&
      typeof this.sessionService.appendStep === "function"
    ) {
      const created = await this.sessionService.create({
        kind: parent.kind,
        triggerSource: "edit:fork",
        title,
        parentSessionId: parent.id,
        context: nextContext,
        scope: parent.scopeJson ?? undefined,
        budget: parent.budgetJson ?? undefined,
        createdBy: parent.createdBy ?? this.actorOf(viewer),
      });

      for (const step of priorSteps) {
        await this.sessionService.appendStep(created.id, {
          role: step.role as AgentStepRole,
          content: step.content ?? null,
          reasoning: step.reasoning ?? null,
          toolCallsJson: Array.isArray(step.toolCallsJson)
            ? step.toolCallsJson
            : null,
          toolCallId: step.toolCallId ?? null,
          tokensIn: step.tokensIn ?? 0,
          tokensOut: step.tokensOut ?? 0,
          latencyMs: step.latencyMs ?? 0,
          provider: step.provider ?? null,
          model: step.model ?? null,
          summary: step.summary ?? null,
        });
      }

      const appended = await this.sessionService.appendStep(created.id, {
        role: "user",
        content: scrubbedContent,
      });

      return {
        forkedSessionId: created.id,
        appendedStepSeq: appended?.seq ?? priorSteps.length + 1,
      };
    }

    // 仓储直写兜底路径（当 AgentSessionService 缺席时）
    const totalTokensIn = priorSteps.reduce(
      (sum, step) => sum + (step.tokensIn ?? 0),
      0,
    );
    const totalTokensOut = priorSteps.reduce(
      (sum, step) => sum + (step.tokensOut ?? 0),
      0,
    );
    const appendedStepSeq = priorSteps.length + 1;

    const persistWithRepos = async (
      sRepo: Repository<AgentSession>,
      stRepo: Repository<AgentStep>,
    ): Promise<string> => {
      const createdSession = sRepo.create({
        id: randomUUID(),
        kind: parent.kind,
        status: "pending",
        title,
        triggerSource: "edit:fork",
        createdBy: parent.createdBy ?? this.actorOf(viewer),
        parentSessionId: parent.id,
        contextJson: nextContext,
        scopeJson: parent.scopeJson ?? {},
        budgetJson: parent.budgetJson ?? null,
        totalSteps: appendedStepSeq,
        totalTokensIn,
        totalTokensOut,
        totalToolCalls: 0,
      });
      // adr-026-exempt: 新建分支会话首次插入
      const savedSession = await sRepo.save(createdSession);

      const newSteps: AgentStep[] = [];
      priorSteps.forEach((step, idx) => {
        newSteps.push(
          stRepo.create({
            id: randomUUID(),
            sessionId: savedSession.id,
            seq: idx + 1,
            role: step.role,
            content: step.content ?? null,
            reasoning: step.reasoning ?? null,
            toolCallsJson: Array.isArray(step.toolCallsJson)
              ? step.toolCallsJson
              : null,
            toolCallId: step.toolCallId ?? null,
            tokensIn: step.tokensIn ?? 0,
            tokensOut: step.tokensOut ?? 0,
            latencyMs: step.latencyMs ?? 0,
            provider: step.provider ?? null,
            model: step.model ?? null,
            summary: step.summary ?? null,
            clientMessageId: null,
          }),
        );
      });
      newSteps.push(
        stRepo.create({
          id: randomUUID(),
          sessionId: savedSession.id,
          seq: appendedStepSeq,
          role: "user",
          content: scrubbedContent,
          reasoning: null,
          toolCallsJson: null,
          toolCallId: null,
          tokensIn: 0,
          tokensOut: 0,
          latencyMs: 0,
          provider: null,
          model: null,
          summary: null,
          clientMessageId: null,
        }),
      );
      // adr-026-exempt: 新建分支步骤批量首次插入
      await stRepo.save(newSteps);
      return savedSession.id;
    };

    if (typeof this.sessionsRepo.manager?.transaction === "function") {
      const forkedSessionId = await this.sessionsRepo.manager.transaction(
        async (em: EntityManager) =>
          persistWithRepos(
            em.getRepository(AgentSession),
            em.getRepository(AgentStep),
          ),
      );
      return { forkedSessionId, appendedStepSeq };
    }

    const forkedSessionId = await persistWithRepos(
      this.sessionsRepo,
      this.stepsRepo,
    );
    return { forkedSessionId, appendedStepSeq };
  }

  private actorOf(viewer: AuthUser | null | undefined): string | null {
    if (!viewer) return null;
    const username =
      typeof viewer.username === "string" ? viewer.username.trim() : "";
    if (username) return `user:${username}`;
    if (viewer.id !== undefined && viewer.id !== null) {
      return `user:${viewer.id}`;
    }
    return null;
  }

  /** 审计旁路（fail-open）：审计落库失败仅 warn，不回滚或阻断已提交写操作。 */
  private async writeAudit(
    action: string,
    resource: string,
    resourceId: string,
    viewer: AuthUser | null,
    detail: Record<string, unknown>,
  ): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log({
        userId: viewer?.id,
        username: viewer?.username,
        action,
        resource,
        resourceId,
        detail,
        result: "success",
      });
    } catch (err: unknown) {
      this.logger.warn(
        `记录审计日志失败（action=${action} resource=${resource} resourceId=${resourceId}）：${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }
}
