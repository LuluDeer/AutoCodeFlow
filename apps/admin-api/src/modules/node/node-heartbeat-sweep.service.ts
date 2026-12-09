import { Injectable, Logger, Optional } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Cron } from "@nestjs/schedule";
import { InjectRepository } from "@nestjs/typeorm";
import { LessThan, Repository } from "typeorm";

import { LeaderGateService } from "../../common/leader-gate/leader-gate.service";
import { guardedCron } from "../../common/utils/cron-guard.util";
import { recordRuntime } from "../metrics/runtime-metrics-entry";
import { Node } from "./entities/node.entity";

/**
 * Phase 1 切片 4b：**心跳超时 sweep**。
 *
 * ## 为什么需要
 *
 * `node.status='online'` 目前只有两种落点：注册/心跳写 online，管理员手工
 * orphan/revoke。设备断电、客户端崩溃、网络失联时没有任何一条路径会把它从
 * online 摘下来——调度面会持续把任务派给一台实际不在线的设备（online 的语义
 * 是「可派发」），直到有人手工改库。
 *
 * 本 sweep 每 5 分钟把「online 且最后心跳超过阈值」的条件写为 offline：
 * **不改归属**（D-13/ADR-047 §3.3：offline 只是心跳超时标记），也不碰
 * orphaned/revoked（它们已不是可派发态，状态机由管理员动作推进）。
 *
 * ## 纪律（与 employee-trigger / agent-orphaned-running-sweep 同款）
 *
 * ① **仅 Leader 执行**：多副本下每个实例都扫 = N 倍写压力；门禁用
 *    `LeaderGateService.isLeader`（ARCH-31 §5）。
 * ② **cron 体必须经 `guardedCron` 包裹**：`@nestjs/schedule` 不 await 回调，
 *    体内未捕获异常会变 unhandledRejection → gracefulFatalShutdown（整实例退出）。
 * ③ **单条条件 UPDATE**：谓词与终态写入同一语句，天然幂等；不用「先查后逐行写」
 *    的形态，避免大表扫描 + 竞态（心跳在扫描与写之间到达时，`< cutoff` 谓词
 *    已在语句内重新求值）。
 */

/** 默认心跳超时：180s（桌面端心跳周期 60s 的 3 倍，容忍两次丢失）。 */
export const NODE_HEARTBEAT_TIMEOUT_MS_DEFAULT = 180_000;

/** 允许的最短超时：30s（低于它会把网络抖动误判为掉线）。 */
export const NODE_HEARTBEAT_TIMEOUT_MS_MIN = 30_000;

/** 允许的最长超时：1h（高于它 online 僵尸节点会长期占着派发面）。 */
export const NODE_HEARTBEAT_TIMEOUT_MS_MAX = 3_600_000;

/**
 * 读 env `NODE_HEARTBEAT_TIMEOUT_MS`：
 * - 缺省/空白/非数字 → 回落默认 180s；
 * - 合法数字按 [30s, 1h] 钳制（任务书口径），保证运维误配不会让 sweep
 *   要么疯扫要么永不生效。
 */
export function resolveNodeHeartbeatTimeoutMs(
  config?: ConfigService | null,
): number {
  const raw = config?.get<unknown>("NODE_HEARTBEAT_TIMEOUT_MS");
  if (
    raw === undefined ||
    raw === null ||
    (typeof raw === "string" && raw.trim() === "")
  ) {
    return NODE_HEARTBEAT_TIMEOUT_MS_DEFAULT;
  }
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return NODE_HEARTBEAT_TIMEOUT_MS_DEFAULT;
  return Math.min(
    NODE_HEARTBEAT_TIMEOUT_MS_MAX,
    Math.max(NODE_HEARTBEAT_TIMEOUT_MS_MIN, Math.floor(parsed)),
  );
}

@Injectable()
export class NodeHeartbeatSweepService {
  private readonly logger = new Logger(NodeHeartbeatSweepService.name);

  constructor(
    @InjectRepository(Node)
    private readonly nodes: Repository<Node>,
    // ARCH-31 §5：多实例 cron 维护仅 Leader 执行（@Optional：既有单测/stand-alone
    // 装配时 gate 缺席 → null → 门禁不生效，先例同 AgentOrphanedRunningSweepService）。
    @Optional()
    private readonly leaderGate: LeaderGateService | null = null,
    // 超时可配：单测注入 fake config 即可压到毫秒级；stand-alone 装配可缺席。
    @Optional()
    private readonly config?: ConfigService | null,
  ) {}

  /**
   * 每 5 分钟一次。门禁在前（非 Leader 直接返回，不产生任何 DB 查询），
   * 异常闸在后（扫描失败只记 warn，下一拍重试）。
   */
  @Cron("*/5 * * * *")
  async handleHeartbeatTimeoutSweep(): Promise<void> {
    if (this.leaderGate && !this.leaderGate.isLeader) {
      // R288: leader gate 在前——非 leader 跳过时也记一次 outcome，且不查库。
      recordRuntime("autoflow_node_heartbeat_sweep_total", {
        outcome: "leader_skipped",
      });
      this.logger.debug("node heartbeat sweep skipped: not the cron leader");
      return;
    }
    // R288: guardedCron 吞掉异常（不吞掉原有 warn），但计数必须精确反映本 tick
    // 是 error / no_candidate / offline；body 返回值即 affected。
    const result = await guardedCron(
      "node.heartbeatTimeoutSweep",
      this.logger,
      () => this.sweepHeartbeatTimeouts(),
    );
    const outcome =
      result === undefined ? "error" : result > 0 ? "offline" : "no_candidate";
    recordRuntime("autoflow_node_heartbeat_sweep_total", { outcome });
  }

  /**
   * 扫描并收敛心跳超时的 online 节点。
   *
   * @param now 可注入时钟（单测/e2e 用）：谓词与 updatedAt 共用同一基准，
   *            避免时钟漂移造成「谓词按旧时间、写入按新时间」的偏差。
   * @returns 实际被置为 offline 的行数（affected 口径）。
   */
  async sweepHeartbeatTimeouts(now: Date = new Date()): Promise<number> {
    const timeoutMs = resolveNodeHeartbeatTimeoutMs(this.config);
    const cutoff = new Date(now.getTime() - timeoutMs);
    const result = await this.nodes.update(
      // 只命中 online：offline 已收敛、orphaned/revoked 不参与派发且由管理员推进。
      // lastHeartbeatAt=NULL 的 online 行不会命中 `<`（NULL 语义），保持现状。
      { status: "online", lastHeartbeatAt: LessThan(cutoff) },
      // 不改 ownerUserId：offline 只是心跳超时标记（ADR-047 §3.3）。
      { status: "offline", updatedAt: now },
    );
    const affected = result.affected ?? 0;
    if (affected > 0) {
      this.logger.warn(
        `Node heartbeat sweep: ${affected} node(s) online → offline ` +
          `(no heartbeat for >${Math.round(timeoutMs / 1000)}s)`,
      );
    } else {
      this.logger.debug("Node heartbeat sweep: no timed-out online node");
    }
    return affected;
  }
}
