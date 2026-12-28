import { Injectable, Logger, Optional } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { InjectRepository } from "@nestjs/typeorm";
import { Cron } from "@nestjs/schedule";
import { In, LessThan, Repository } from "typeorm";

import { LeaderGateService } from "../../../common/leader-gate/leader-gate.service";
import { guardedCron } from "../../../common/utils/cron-guard.util";
import {
  AGENT_SESSION_STATUSES,
  AGENT_TERMINAL_STATUSES,
  AgentSession,
  type AgentSessionStatus,
} from "../entities/agent-session.entity";
import { AgentEventStreamService } from "../runtime/agent-event-stream.service";
import { redactNullableText } from "../runtime/agent-session.service";
import { resolveSubagentPolicy } from "./subagent-policy";
import { AgentSubagentAnnounceService } from "./agent-subagent-announce.service";

/** 单轮扫描上限（有界清扫）。 */
export const SUBAGENT_TIMEOUT_SWEEP_LIMIT = 500;

/** 非终态集合：pending / running / waiting_input。 */
const NON_TERMINAL_STATUSES = AGENT_SESSION_STATUSES.filter(
  (status) => !AGENT_TERMINAL_STATUSES.includes(status),
) as AgentSessionStatus[];

/** 超时收敛的 errorMessage（明确「超时 + 已自动终止」+ 分钟数）。 */
export function buildSubagentTimeoutMessage(timeoutMs: number): string {
  const minutes = Math.max(1, Math.round(timeoutMs / 60_000));
  return `子代理超过时限，已自动终止（超过 ${minutes} 分钟）`;
}

/**
 * Wave 18（W18-core）：子代理超时回收。
 *
 * `@Cron` 每秒扫一轮过期的 `subagentTimeoutAt` 行（非终态），逐条条件写
 * `aborted` + 明确的 errorMessage，并通过既有 `requestAbort` 路径广播
 * worker 停止 / 审批收口。leader 门禁 + guardedCron 是文本守卫的强制面。
 */
@Injectable()
export class AgentSubagentTimeoutService {
  private readonly logger = new Logger(AgentSubagentTimeoutService.name);

  constructor(
    @InjectRepository(AgentSession)
    private readonly sessions: Repository<AgentSession>,
    private readonly stream: AgentEventStreamService,
    @Optional()
    private readonly leaderGate: LeaderGateService | null = null,
    @Optional()
    private readonly config?: ConfigService | null,
    @Optional()
    private readonly announce?: AgentSubagentAnnounceService | null,
  ) {}

  @Cron("0 * * * * *")
  async handleSubagentTimeoutSweep(): Promise<void> {
    if (this.leaderGate && !this.leaderGate.isLeader) return;
    await guardedCron("agent.subagentTimeoutSweep", this.logger, () =>
      this.sweepTimedOutSubagents(),
    );
  }

  /**
   * 扫描并收敛过期子代理。
   *
   * @param now 可注入时钟（单测用）；查询谓词与写入基准共用同一 now。
   * @returns 实际收敛的会话 id 列表（条件 UPDATE affected>0 才算）。
   */
  async sweepTimedOutSubagents(now: Date = new Date()): Promise<string[]> {
    const { timeoutMs } = resolveSubagentPolicy(this.config);
    const errorMessage = buildSubagentTimeoutMessage(timeoutMs);
    const rows = await this.sessions.find({
      where: {
        subagentTimeoutAt: LessThan(now),
        status: In(NON_TERMINAL_STATUSES),
      },
      select: { id: true, status: true, subagentTimeoutAt: true },
      take: SUBAGENT_TIMEOUT_SWEEP_LIMIT,
    });
    const swept: string[] = [];
    for (const row of rows) {
      // 防御性复核（真实查询已带谓词）：终态 / 未过期行绝不收敛。
      if (AGENT_TERMINAL_STATUSES.includes(row.status)) continue;
      if (
        row.subagentTimeoutAt &&
        new Date(row.subagentTimeoutAt).getTime() >= now.getTime()
      ) {
        continue;
      }
      // 条件 UPDATE 兜底并发：只有 still non-terminal 的行被改写成功。
      const res = await this.sessions.update(
        { id: row.id, status: In(NON_TERMINAL_STATUSES) },
        {
          status: "aborted",
          finishedAt: now,
          waitingFor: null,
          errorMessage: redactNullableText(errorMessage),
        },
      );
      if ((res?.affected ?? 0) === 0) continue;
      swept.push(row.id);
      try {
        // 走既有中止路径广播 worker 停止并收口 pending 审批。
        await this.stream.requestAbort(row.id, "subagent-timeout");
      } catch (err: unknown) {
        this.logger.warn(
          `subagent timeout abort broadcast failed (session already aborted): ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
      if (this.announce) {
        try {
          await this.announce.handleChildTerminal(
            row.id,
            "aborted",
            errorMessage,
          );
        } catch (err: unknown) {
          this.logger.warn(
            `subagent timeout announce failed (session already aborted): ${
              err instanceof Error ? err.message : String(err)
            }`,
          );
        }
      }
    }
    if (swept.length > 0) {
      this.logger.warn(
        `Agent subagent timeout sweep: ${swept.length} session(s) converged to aborted`,
      );
    }
    return swept;
  }
}
