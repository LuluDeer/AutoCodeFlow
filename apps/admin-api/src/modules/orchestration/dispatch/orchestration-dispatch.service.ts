import { Inject, Injectable, Logger, Optional } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Cron } from "@nestjs/schedule";
import { DataSource } from "typeorm";

import { ErrorCode } from "../../../common/errors/error-codes";
import { LeaderGateService } from "../../../common/leader-gate/leader-gate.service";
import { guardedCron } from "../../../common/utils/cron-guard.util";
import { rowsOf } from "../join/orchestration-shared.util";
import type { NodeStartHandle, StartNodeRunDto } from "./dto/dispatch.dto";
import { NodeRuntimeService } from "./node-runtime.service";
import {
  ORCH_NODE_TRANSPORT,
  buildDispatchAgentNodeInput,
  type OrchestrationNodeTransportPort,
} from "./orchestration-dispatch.port";
import {
  type DispatchCandidateRow,
  type OrchestrationDispatchOptions,
  type OrchestrationDispatchResult,
  SELECT_DISPATCH_CANDIDATES_SQL,
  deriveDispatchEmployeeId,
  deriveDispatchWorkItemId,
  normalizeJsonObject,
  resolveOrchestrationDispatchLimit,
} from "./orchestration-dispatch.util";

/**
 * P4 · dispatch worker：扫描 `queued` 节点并调用 `NodeRuntimeService.start` 拉起。
 *
 * 设计约束（本切片契约）：
 *   · 候选只取 `node_run.state='queued'` 且 run 为 `created`/`running`；paused、
 *     blocked、终态 run 一律不消费；
 *   · 一条 SQL 带出 node_run + run + node config + 入边存在性，固定排序 + 有界
 *     limit（ConfigService `orchestration.dispatch.limit`，默认 50，硬上限 200）；
 *   · 缺 workItem / 缺 employee 在调用 start 前就跳过，零状态改写；
 *   · 每个节点独立 try/catch：start 的「可恢复前置条件错误」归 skipped
 *     （`budget_required` / `lease_required` / `node_not_runnable` /
 *     `validation_failed`），并发落败/幂等 running 句柄也归 skipped；其它异常
 *     与传输层异常归 failed。**不自动改节点状态、不写失败审计**；
 *   · start 成功后若注册了 `ORCH_NODE_TRANSPORT` 适配器则调用它；异常只记入
 *     failed，不改节点终态（该节点仍保留在 started 中——start 事实已提交）。
 */
const SKIPPED_ERROR_REASONS: Record<string, string> = {
  [ErrorCode.ORCH_BUDGET_REQUIRED]: "budget_required",
  [ErrorCode.ORCH_LEASE_REQUIRED]: "lease_required",
  [ErrorCode.ORCH_NODE_NOT_RUNNABLE]: "node_not_runnable",
  [ErrorCode.VALIDATION_FAILED]: "validation_failed",
};

function asText(value: unknown): string | null {
  if (typeof value !== "string" || value.trim() === "") return null;
  return value.trim();
}

function errorCodeOf(err: unknown, fallback: string): string {
  const obj = err as { errorCode?: unknown; code?: unknown } | null;
  if (typeof obj?.errorCode === "string" && obj.errorCode.trim()) {
    return obj.errorCode.trim();
  }
  if (typeof obj?.code === "string" && obj.code.trim()) {
    return obj.code.trim();
  }
  return fallback;
}

@Injectable()
export class OrchestrationDispatchService {
  private readonly logger = new Logger(OrchestrationDispatchService.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly runtime: NodeRuntimeService,
    @Optional()
    @Inject(ORCH_NODE_TRANSPORT)
    private readonly transport: OrchestrationNodeTransportPort | null = null,
    @Optional()
    private readonly leaderGate: LeaderGateService | null = null,
    @Optional()
    private readonly config?: ConfigService | null,
  ) {}

  /**
   * 定时入口（每分钟）：多实例先过 LeaderGate；整个扫描体由 guardedCron 包住
   * （cron 回调不 await Promise，异常必须被顶层闸吞掉并记 warn）。
   */
  @Cron("0 * * * * *")
  async handleDispatchCron(): Promise<void> {
    if (this.leaderGate && !this.leaderGate.isLeader) return;
    await guardedCron("orchestration.dispatchQueued", this.logger, () =>
      this.dispatchQueued(),
    );
  }

  /**
   * 扫一轮 queued 节点并逐个拉起。
   *
   * @param now 仅用于日志时间戳/签名对齐（租约有效性由 start 按 DB now() 校验）。
   * @param overrides 测试可注入 `limit`；仍受硬上限约束。
   */
  async dispatchQueued(
    now: Date = new Date(),
    overrides: OrchestrationDispatchOptions = {},
  ): Promise<OrchestrationDispatchResult> {
    const limit = resolveOrchestrationDispatchLimit(
      this.config,
      overrides.limit,
    );
    const result: OrchestrationDispatchResult = {
      scanned: 0,
      started: [],
      skipped: [],
      failed: [],
    };

    const rows = rowsOf<DispatchCandidateRow>(
      await this.dataSource.query(SELECT_DISPATCH_CANDIDATES_SQL, [limit]),
    );
    result.scanned = rows.length;

    for (const row of rows) {
      const nodeRunId = String(row.nodeRunId);
      const nodeConfig = normalizeJsonObject(row.nodeConfig);

      const workItemId = deriveDispatchWorkItemId(row);
      if (!workItemId) {
        result.skipped.push({ nodeRunId, reason: "work_item_missing" });
        continue;
      }

      const employeeId = deriveDispatchEmployeeId(row, nodeConfig);
      if (!employeeId) {
        result.skipped.push({ nodeRunId, reason: "employee_missing" });
        continue;
      }

      const inputSnapshot = normalizeJsonObject(row.inputSnapshot);
      const cloneId = asText(row.assignedCloneId);
      const policyVersion = asText(nodeConfig.policyVersion);
      const dto: StartNodeRunDto = {
        workItemId,
        employeeId,
        ...(cloneId ? { cloneId } : {}),
        ...(policyVersion ? { policyVersion } : {}),
        inputSnapshot,
      };

      let handle: NodeStartHandle;
      try {
        handle = await this.runtime.start(nodeRunId, dto);
      } catch (err) {
        this.recordStartFailure(result, nodeRunId, err, now);
        continue;
      }

      if (handle.idempotent === true) {
        // 并发第二个 worker：start 读回既有 running 事实行，不再插 agent_run/span，
        // 也不重复触发传输层。
        result.skipped.push({ nodeRunId, reason: "idempotent_running" });
        continue;
      }

      result.started.push(handle);

      if (!this.transport) continue;
      try {
        await this.transport.dispatchAgentNode(
          buildDispatchAgentNodeInput(handle, {
            nodeId: String(row.nodeId),
            ownerUserId:
              row.ownerUserId === null || row.ownerUserId === undefined
                ? null
                : Number(row.ownerUserId),
            budgetAllocationId: row.budgetAllocationId ?? null,
          }),
        );
      } catch (err) {
        const errorCode = errorCodeOf(err, "TRANSPORT_FAILED");
        result.failed.push({ nodeRunId, errorCode });
        this.logger.warn(
          `Orchestration dispatch transport failed for ${nodeRunId} at ${now.toISOString()}: ${errorCode}`,
        );
      }
    }

    return result;
  }

  private recordStartFailure(
    result: OrchestrationDispatchResult,
    nodeRunId: string,
    err: unknown,
    now: Date,
  ): void {
    const code = errorCodeOf(err, "");
    const skippedReason = code ? SKIPPED_ERROR_REASONS[code] : undefined;
    if (skippedReason) {
      result.skipped.push({ nodeRunId, reason: skippedReason });
      return;
    }
    const errorCode = code || "DISPATCH_FAILED";
    result.failed.push({ nodeRunId, errorCode });
    this.logger.warn(
      `Orchestration dispatch failed for ${nodeRunId} at ${now.toISOString()}: ${errorCode}`,
    );
  }
}
