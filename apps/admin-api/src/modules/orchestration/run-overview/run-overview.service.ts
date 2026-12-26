import { Injectable, Logger } from "@nestjs/common";
import { InjectDataSource } from "@nestjs/typeorm";
import { DataSource } from "typeorm";

import { AgentStep } from "../../agent/entities/agent-step.entity";
import { AgentSession } from "../../agent/entities/agent-session.entity";
import { AgentToolCall } from "../../agent/entities/agent-tool-call.entity";
import { assertAgentSessionAccess } from "../../agent/runtime/agent-session-ownership";
import { AgentTurnDeliverable } from "../../agent/deliverables/entities/agent-turn-deliverable.entity";
import { AppError } from "../../../common/errors/app-error";
import { ErrorCode } from "../../../common/errors/error-codes";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { WorkItem } from "../../employee/objects/entities/work-item.entity";
import { AgentRun } from "../entities/agent-run.entity";
import type {
  RunOverviewArtifactSummary,
  RunOverviewCostSummary,
  RunOverviewResponse,
  RunOverviewSessionSummary,
  RunOverviewToolCallSummary,
  RunOverviewWorkItemSummary,
  OverviewSegment,
} from "./run-overview.types";

/**
 * 分段降级原因（受控短码；前端按码给提示，不读自由文本）。
 *   `no_session`      — run 未挂会话（脚本节点 / 排队节点），会话相关段无源可读；
 *   `session_missing` — run.sessionId 指向的会话行已不存在；
 *   `no_work_item`    — run 未挂工作项；
 *   `query_failed`    — 查询抛错（data 为 null，原因记日志，不把自由文本外发）。
 */
const DEGRADED_REASON = {
  noSession: "no_session",
  sessionMissing: "session_missing",
  noWorkItem: "no_work_item",
  queryFailed: "query_failed",
} as const;

@Injectable()
export class RunOverviewService {
  private readonly logger = new Logger(RunOverviewService.name);

  constructor(
    @InjectDataSource()
    private readonly dataSource: DataSource,
  ) {}

  /**
   * 聚合一次 agent_run 的本体 + 会话 + 工具调用计数 + 工作项 + 产物 + 成本。
   *
   * 鉴权沿用既有 run / 会话读面：JWT + 角色门控由控制器承担；会话存在时按
   * `assertAgentSessionAccess`（read）校验归属，会话缺失（脚本节点）不做强拦截。
   * 各分段独立 try/catch：单段失败只把该段置 degraded，不拖垮整请求。
   */
  async getRunOverview(
    runId: string,
    viewer: AuthUser | null | undefined,
  ): Promise<RunOverviewResponse> {
    const run = await this.dataSource
      .getRepository(AgentRun)
      .findOne({ where: { id: runId } });
    if (!run) {
      throw new AppError(ErrorCode.ORCH_AGENT_RUN_NOT_FOUND, { runId });
    }

    // 归属校验：只对真实存在的会话行做；会话缺失时不泄露存在性（与会话读面同口径）。
    if (run.sessionId) {
      const session = await this.dataSource
        .getRepository(AgentSession)
        .findOne({ where: { id: run.sessionId } });
      if (session) {
        assertAgentSessionAccess(viewer, session);
      }
    }

    const [session, toolCalls, workItems, artifacts, cost] = await Promise.all([
      this.loadSessionSegment(run),
      this.loadToolCallsSegment(run),
      this.loadWorkItemsSegment(run),
      this.loadArtifactsSegment(run),
      this.loadCostSegment(run),
    ]);

    return {
      run: {
        id: run.id,
        nodeRunId: run.nodeRunId,
        workItemId: run.workItemId,
        employeeId: run.employeeId,
        cloneId: run.cloneId,
        sessionId: run.sessionId,
        threadId: run.threadId,
        attempt: run.attempt,
        state: run.state,
        errorCode: run.errorCode,
        startedAt: this.iso(run.startedAt),
        finishedAt: this.iso(run.finishedAt),
        createdAt: this.iso(run.createdAt),
      },
      session,
      toolCalls,
      workItems,
      artifacts,
      cost,
    };
  }

  // ── 分段加载（各段独立降级）─────────────────────────────────────────────

  private async loadSessionSegment(
    run: AgentRun,
  ): Promise<OverviewSegment<RunOverviewSessionSummary>> {
    if (!run.sessionId) return this.degraded(DEGRADED_REASON.noSession);
    try {
      const session = await this.dataSource
        .getRepository(AgentSession)
        .findOne({ where: { id: run.sessionId } });
      if (!session) return this.degraded(DEGRADED_REASON.sessionMissing);
      return this.ok({
        id: session.id,
        title: session.title,
        status: session.status,
        kind: session.kind,
        createdAt: this.iso(session.createdAt),
        finishedAt: this.iso(session.finishedAt),
      });
    } catch (err) {
      return this.degradedFromError("session", run.id, err);
    }
  }

  private async loadToolCallsSegment(
    run: AgentRun,
  ): Promise<OverviewSegment<RunOverviewToolCallSummary>> {
    if (!run.sessionId) return this.degraded(DEGRADED_REASON.noSession);
    try {
      const repo = this.dataSource.getRepository(AgentToolCall);
      const [total, byStatusRows, byTierRows] = await Promise.all([
        repo.count({ where: { sessionId: run.sessionId } }),
        repo
          .createQueryBuilder("c")
          .select("c.status", "status")
          .addSelect("COUNT(*)", "n")
          .where("c.sessionId = :sid", { sid: run.sessionId })
          .groupBy("c.status")
          .getRawMany(),
        repo
          .createQueryBuilder("c")
          .select("c.tier", "tier")
          .addSelect("COUNT(*)", "n")
          .where("c.sessionId = :sid", { sid: run.sessionId })
          .groupBy("c.tier")
          .getRawMany(),
      ]);
      return this.ok({
        total,
        byStatus: this.countMap(byStatusRows, "status"),
        byTier: this.countMap(byTierRows, "tier"),
      });
    } catch (err) {
      return this.degradedFromError("toolCalls", run.id, err);
    }
  }

  private async loadWorkItemsSegment(
    run: AgentRun,
  ): Promise<OverviewSegment<RunOverviewWorkItemSummary[]>> {
    if (!run.workItemId) return this.degraded(DEGRADED_REASON.noWorkItem);
    try {
      const rows = await this.dataSource.getRepository(WorkItem).find({
        where: [{ id: run.workItemId }, { executedByRunId: run.id }],
        order: { createdAt: "ASC" },
      });
      const seen = new Set<string>();
      const items: RunOverviewWorkItemSummary[] = [];
      for (const row of rows) {
        if (seen.has(row.id)) continue;
        seen.add(row.id);
        items.push({
          id: row.id,
          state: row.state,
          source: row.source,
          priority: row.priority,
          employeeId: row.employeeId,
          cloneId: row.cloneId,
          primary: row.id === run.workItemId,
          createdAt: this.iso(row.createdAt),
          updatedAt: this.iso(row.updatedAt),
        });
      }
      return this.ok(items);
    } catch (err) {
      return this.degradedFromError("workItems", run.id, err);
    }
  }

  private async loadArtifactsSegment(
    run: AgentRun,
  ): Promise<OverviewSegment<RunOverviewArtifactSummary[]>> {
    if (!run.sessionId) return this.degraded(DEGRADED_REASON.noSession);
    try {
      const rows = await this.dataSource
        .getRepository(AgentTurnDeliverable)
        .find({
          where: { sessionId: run.sessionId },
          order: { turnSeq: "ASC", createdAt: "ASC" },
        });
      return this.ok(
        rows.map((row) => ({
          id: row.id,
          path: row.path,
          display: row.display,
          source: row.source,
          added: row.added,
          deleted: row.deleted,
          binary: row.binary,
          turnSeq: row.turnSeq,
          createdAt: this.iso(row.createdAt),
        })),
      );
    } catch (err) {
      return this.degradedFromError("artifacts", run.id, err);
    }
  }

  private async loadCostSegment(
    run: AgentRun,
  ): Promise<OverviewSegment<RunOverviewCostSummary>> {
    if (!run.sessionId) return this.degraded(DEGRADED_REASON.noSession);
    try {
      const row = await this.dataSource
        .getRepository(AgentStep)
        .createQueryBuilder("s")
        .where("s.sessionId = :sid", { sid: run.sessionId })
        .select("COUNT(*)", "stepCount")
        .addSelect("COALESCE(SUM(s.tokensIn), 0)", "tokensIn")
        .addSelect("COALESCE(SUM(s.tokensOut), 0)", "tokensOut")
        .addSelect("COUNT(s.costMicroUsd)", "pricedStepCount")
        .addSelect("COALESCE(SUM(s.costMicroUsd), 0)", "costMicroUsd")
        .getRawOne<{
          stepCount: string | number;
          tokensIn: string | number;
          tokensOut: string | number;
          pricedStepCount: string | number;
          costMicroUsd: string | number;
        }>();
      const stepCount = Number(row?.stepCount ?? 0);
      const pricedStepCount = Number(row?.pricedStepCount ?? 0);
      const costRaw = row?.costMicroUsd;
      const costMicroUsd =
        costRaw === null || costRaw === undefined ? null : String(costRaw);
      return this.ok({
        stepCount,
        tokensIn: Number(row?.tokensIn ?? 0),
        tokensOut: Number(row?.tokensOut ?? 0),
        costMicroUsd,
        pricedStepCount,
        unpricedStepCount: Math.max(0, stepCount - pricedStepCount),
      });
    } catch (err) {
      return this.degradedFromError("cost", run.id, err);
    }
  }

  // ── 信封工具 ────────────────────────────────────────────────────────────

  private ok<T>(data: T): OverviewSegment<T> {
    return { status: "ok", reason: null, data };
  }

  private degraded<T>(reason: string): OverviewSegment<T> {
    return { status: "degraded", reason, data: null };
  }

  private degradedFromError<T>(
    segment: string,
    runId: string,
    err: unknown,
  ): OverviewSegment<T> {
    this.logger.warn(
      `run overview segment "${segment}" degraded for run ${runId}: ` +
        (err instanceof Error ? err.message : String(err)),
    );
    return this.degraded(DEGRADED_REASON.queryFailed);
  }

  private countMap(
    rows: Array<{ status?: string; tier?: string; n: string | number }>,
    key: "status" | "tier",
  ): Record<string, number> {
    const out: Record<string, number> = {};
    for (const row of rows) {
      const label = String(row[key] ?? "");
      if (!label) continue;
      out[label] = Number(row.n ?? 0);
    }
    return out;
  }

  private iso(value: Date | null | undefined): string | null {
    return value instanceof Date ? value.toISOString() : null;
  }
}
