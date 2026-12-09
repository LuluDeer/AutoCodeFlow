/**
 * R283-C：**孤儿 running 会话**的自动清扫（第五段维护面）。
 *
 * ## 现象与目标
 *
 * R282-B 真栈实测：admin-api 重启后 BullMQ 在 ~30.8s 回收 stalled job 重跑；
 * 重跑时 `AgentRuntimeService.run()` 见 `session.status === "running"` 让位
 * （双跑防护），job 正常完成 ⇒ **队列侧已无任何 live job，但会话仍停在
 * running**。原实现要等 `STALE_RUNNING_TIMEOUT_MS = 30min`（cron 每 10min）
 * 才转 failed，窗口过长且无法人工 resume（409）。
 *
 * 本清扫用**有界宽限**（默认 2 分钟，`AGENT_ORPHANED_RUNNING_GRACE_MS` 可配）
 * 覆盖这一空窗：running 且 `updatedAt` 超过宽限、且队列侧无 live job ⇒
 * 条件写 `running → failed`，errorMessage 明确「执行 job 已丢失/终止，可人工恢复」。
 * 与 30 分钟 stale 清扫严格分工：
 *   · 30min 那条处理「无任何步进」的长时间静默（可能 worker 还活着，只是慢）；
 *   · 本条处理「**队列侧确定没有 job 了**」的孤儿（宽限只为避开重启后的短窗口）。
 *
 * ## 为什么独立 provider（而不是塞进 AgentSessionService 的 cron）
 *
 * 任务书给了二选一：扩展 session 的 sweep 链（第五段）或独立服务。选独立服务：
 * ① `agent-session.service.ts` 在 size-caps 基线顶格（1297/1297），且它刻意
 *    **不依赖队列**（agent.module.ts 的 provider 注释）；
 * ② 本条需要 `@InjectQueue` 的租约判据与 `recordRuntime`/`notify`，是「队列 +
 *    状态收敛」的编排，不是会话数据层职责。
 *
 * ## leader 门禁 + guardedCron（都必须有）
 *
 * 多副本下每个实例都跑 = N 倍扫描与 N 倍误判窗口；`@Cron` 回调不被 await，
 * 未捕获异常会走 `unhandledRejection` → gracefulFatalShutdown（整实例退出）。
 * 因此与既有 cron 同款：先 `leaderGate.isLeader`，再 `guardedCron` 包住整个
 * 扫描体（`scripts/check-cron-leader-gate.mjs` / `check-cron-guard.mjs`）。
 */
import { Injectable, Logger, Optional } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { InjectRepository } from "@nestjs/typeorm";
import { Cron } from "@nestjs/schedule";
import { LessThan, Repository } from "typeorm";

import { LeaderGateService } from "../../../common/leader-gate/leader-gate.service";
import { guardedCron } from "../../../common/utils/cron-guard.util";
import { recordRuntime } from "../../metrics/runtime-metrics-entry";
import { AgentSession } from "../entities/agent-session.entity";
import { AgentJobLeaseService } from "./agent-job-lease.service";
import { AgentNotifyService } from "./agent-notify.service";
import { AgentSessionReclaimService } from "./agent-session-reclaim.service";

/** 孤儿 running 的默认宽限：2 分钟（与 30min stale 区分）。 */
export const ORPHANED_RUNNING_GRACE_MS_DEFAULT = 2 * 60_000;

/** 单轮扫描上限（与 `sweepStaleRunning` 的 take:1000 同口径）。 */
export const ORPHANED_RUNNING_SWEEP_LIMIT = 1000;

/** 读 env（`AGENT_ORPHANED_RUNNING_GRACE_MS`），非法/缺省回落 2 分钟。 */
export function resolveOrphanedRunningGraceMs(
  config?: ConfigService | null,
): number {
  const raw = config?.get<unknown>("AGENT_ORPHANED_RUNNING_GRACE_MS");
  if (raw === undefined || raw === null || raw === "") {
    return ORPHANED_RUNNING_GRACE_MS_DEFAULT;
  }
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0
    ? parsed
    : ORPHANED_RUNNING_GRACE_MS_DEFAULT;
}

/** 孤儿 running 收敛的 errorMessage（明确「job 丢失/终止 + 可人工恢复」）。 */
export function buildOrphanedRunningMessage(graceMs: number): string {
  const minutes = Math.max(1, Math.round(graceMs / 60_000));
  return (
    `会话执行 job 已丢失或已终止（队列中无活跃 worker 租约，超过 ${minutes} 分钟无执行进展）——` +
    "会话数据完好，可在排查后经 resume 重建上下文继续"
  );
}

@Injectable()
export class AgentOrphanedRunningSweepService {
  private readonly logger = new Logger(AgentOrphanedRunningSweepService.name);

  constructor(
    @InjectRepository(AgentSession)
    private readonly sessions: Repository<AgentSession>,
    private readonly leases: AgentJobLeaseService,
    private readonly reclaim: AgentSessionReclaimService,
    private readonly notify: AgentNotifyService,
    // ARCH-31 §5：多实例 cron 维护仅 Leader 执行（@Optional：既有单测直接
    // new 装配时 gate 缺席 → null → 门禁不生效，先例同 AgentSessionService）。
    @Optional()
    private readonly leaderGate: LeaderGateService | null = null,
    // 宽限可配：单测注入 fake config 即可压到毫秒级。
    @Optional()
    private readonly config?: ConfigService | null,
  ) {}

  @Cron("0 */10 * * * *")
  async handleOrphanedRunningSweep(): Promise<void> {
    if (this.leaderGate && !this.leaderGate.isLeader) return;
    await guardedCron("agent.orphanedRunningSweep", this.logger, () =>
      this.sweepOrphanedRunning(),
    );
  }

  /**
   * 扫描并收敛孤儿 running 会话。
   *
   * @param now 可注入时钟（单测用）；谓词与终态写入共用同一基准，避免时钟漂移。
   * @returns 实际收敛的会话 id（affected>0 才算）。
   */
  async sweepOrphanedRunning(now: Date = new Date()): Promise<string[]> {
    const graceMs = resolveOrphanedRunningGraceMs(this.config);
    const cutoff = new Date(now.getTime() - graceMs);
    const rows = await this.sessions.find({
      where: { status: "running", updatedAt: LessThan(cutoff) },
      select: { id: true, kind: true },
      take: ORPHANED_RUNNING_SWEEP_LIMIT,
    });
    const swept: string[] = [];
    const errorMessage = buildOrphanedRunningMessage(graceMs);
    for (const { id, kind } of rows) {
      // 队列侧仍有 active/waiting/delayed job ⇒ 执行权仍归队列，绝不误伤。
      if (await this.leases.hasLiveJob(id)) continue;
      const failed = await this.reclaim.markOrphanedRunningFailed(
        id,
        cutoff,
        now,
        errorMessage,
      );
      if (!failed) continue; // 竞态：扫描后状态/心跳已变，让位
      swept.push(id);
      // 清理路径绕开 finish()，必须自己补观测面（同 sweepStaleRunning 的 RT-4）。
      recordRuntime("autoflow_agent_sessions_total", {
        kind,
        status: "failed",
      });
    }
    if (swept.length > 0) {
      this.logger.warn(
        `Agent orphaned-running sweep: ${swept.length} session(s) converged to failed ` +
          `(no live job for >${Math.round(graceMs / 60_000)}min) — resumable via resume API`,
      );
      // 聚合通知（复用 stale 清扫的通知出口，fail-open，不阻塞清扫）。
      await this.notify.staleSweepConverged(
        swept,
        Math.round(graceMs / 60_000),
      );
    }
    return swept;
  }
}
