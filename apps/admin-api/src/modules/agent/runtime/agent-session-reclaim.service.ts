/**
 * R283-C：`running` 会话的**有界接管 / 孤儿收敛** CAS 原语。
 *
 * ## 为什么不在 `AgentSessionService` 上
 *
 * 任务书建议在 `AgentSessionService` 新增 `reclaimRunningAsPending`，但
 * `agent-session.service.ts` 在 `check:size-caps` 的基线**顶格**（1297/1297
 * 非注释行），且它刻意不依赖队列。这里提供**等价的 CAS 原语**：
 *   · 条件写都在本服务里（`Repository.update` 带状态谓词，ADR-026 口径）；
 *   · 队列判据由 `AgentJobLeaseService` 提供；
 *   · 控制器只注入本服务，不改变 `AgentSessionService` 的依赖面。
 *
 * ## 为什么写 `running` 迁移必须先问队列
 *
 * `status = running` 的唯一合法含义是「有 worker 正在推进」。若队列里还有
 * active / waiting / delayed job，接管就是双跑；只有**队列侧无 live 租约**
 * 时，这个 running 才是孤儿（进程崩溃 / job 已被 stalled 回收后让位）。
 * 判据与写分离：判据读 Redis（可能短暂滞后），写用 DB 条件谓词兜底竞态。
 */
import { Injectable, Logger } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { LessThan, Repository } from "typeorm";

import { AppError } from "../../../common/errors/app-error";
import { AgentSession } from "../entities/agent-session.entity";
import { redactNullableText } from "./agent-session.service";
import { AgentJobLeaseService } from "./agent-job-lease.service";

/** `resume` 的 running 分支预检结果：null = 可继续（已接管或本就不是 running）。 */
export interface ResumePrecheckResult {
  ok: false;
  reason: string;
}

@Injectable()
export class AgentSessionReclaimService {
  private readonly logger = new Logger(AgentSessionReclaimService.name);

  constructor(
    @InjectRepository(AgentSession)
    private readonly sessions: Repository<AgentSession>,
    private readonly leases: AgentJobLeaseService,
  ) {}

  /**
   * `POST /agent/sessions/:id/resume` 的 running 分支预检。
   *
   * - 非 running（调用方已判过，防御性返回 null）：不干预既有路径；
   * - 有 live job：沿用既有 409 `AGENT_SESSION_ALREADY_RUNNING`（响应契约不变）；
   * - 无 live job：CAS `running → pending`，成功返回 null 让控制器继续走既有
   *   `enqueueResume`；0 行说明状态已被别人改走 ⇒ 软失败「已变化请刷新」。
   */
  async resumePrecheck(
    session: AgentSession,
  ): Promise<ResumePrecheckResult | null> {
    if (session.status !== "running") return null;
    if (await this.leases.hasLiveJob(session.id)) {
      throw new AppError("AGENT_SESSION_ALREADY_RUNNING");
    }
    if (await this.reclaimRunningAsPending(session.id)) return null;
    this.logger.warn(
      `resume takeover lost the CAS race for session=${session.id} — leaving the state to its owner`,
    );
    return {
      ok: false,
      reason: "会话状态已变化或上下文已被清理，请刷新后重试",
    };
  }

  /**
   * CAS `running → pending`：清 waitingFor / finishedAt，重置 startedAt。
   *
   * 只命中 `status='running'`，affected=0 时返回 false（让位给并发写者）。
   * 不改变 `markRunning` 的既有语义：接管后仍由 `run()` 的 `markRunning`
   * 正常获取执行凭据（pending → running）。
   */
  async reclaimRunningAsPending(id: string): Promise<boolean> {
    const res = await this.sessions.update(
      { id, status: "running" },
      {
        status: "pending",
        waitingFor: null,
        finishedAt: null,
        startedAt: new Date(),
      },
    );
    return (res.affected ?? 0) > 0;
  }

  /**
   * 孤儿 running 的终态条件写：`running AND updatedAt < cutoff → failed`。
   *
   * `updatedAt` 谓词是双重保险：扫描与写之间若会话刚有步进/心跳，0 行命中即让位
   * （避免把「其实刚活过来」的会话误杀）。errorMessage 走主表统一脱敏口径。
   *
   * @returns 是否命中并写出 failed（false = 并发下状态/心跳已变化，让位）
   */
  async markOrphanedRunningFailed(
    id: string,
    cutoff: Date,
    now: Date,
    errorMessage: string,
  ): Promise<boolean> {
    const res = await this.sessions.update(
      { id, status: "running", updatedAt: LessThan(cutoff) },
      {
        status: "failed",
        finishedAt: now,
        waitingFor: null,
        errorMessage: redactNullableText(errorMessage),
      },
    );
    return (res.affected ?? 0) > 0;
  }
}
