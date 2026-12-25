import { Injectable, Logger, Optional } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { InjectRepository } from "@nestjs/typeorm";
import { randomUUID } from "node:crypto";
import { IsNull, LessThan, Repository } from "typeorm";

import { AgentEventStreamService } from "../runtime/agent-event-stream.service";
import {
  AUTO_RESUME_ACTOR,
  AUTO_RESUME_CONTINUE_TEXT,
  AUTO_RESUME_SELECTION_LIMIT,
  resolveAutoResumeSettings,
  type AutoResumeCandidate,
  type AutoResumeCandidateCard,
  type AutoResumePolicy,
  type AutoResumePolicyView,
  type AutoResumeScanResult,
} from "./auto-resume.constants";
import { AgentSessionResumeMarker } from "./entities/agent-session-resume-marker.entity";

/** GET /candidates 的返回（policy 为当前生效 policy，candidates 为只读候选卡）。 */
export interface AutoResumeCandidatesView {
  policy: AutoResumePolicy;
  candidates: AutoResumeCandidateCard[];
}

/**
 * Wave 19（w19-auto-resume）：崩溃后会话自动恢复服务。
 *
 * ## 状态机（最小片）
 *
 *   markTurnStart ──> 未结算 marker（settledAt=null, resumedAt=null）
 *                         │ scan(now) 且 startedAt < now - settleMs
 *                         ├ policy=off   → 不读不写，返回空
 *                         ├ policy=ask   → 只把候选列出来（不调续跑）
 *                         └ policy=resume→ 条件写认领（resumedAt + resumeCount）
 *                                           → sendMessageAndResume(...)
 *   settle(sessionId) ──> settledAt=now（正常结束/人工 dismiss，不再选）
 *
 * ## 防重复
 *
 * 多实例并发 scan 可能同时读到同一行：先做一次带状态谓词的
 * `update(... WHERE id AND settledAt IS NULL AND resumedAt IS NULL)`，
 * 只有 `affected` 非 0 的那个扫描器才调 `sendMessageAndResume`。
 * 续跑成功前先把 `resumedAt` 置上，下一轮 scan 的 `resumedAt IS NULL`
 * 谓词自然把它排除 ⇒ 同一 marker 恰一次。
 */
@Injectable()
export class AgentAutoResumeService {
  private readonly logger = new Logger(AgentAutoResumeService.name);

  constructor(
    @InjectRepository(AgentSessionResumeMarker)
    private readonly markers: Repository<AgentSessionResumeMarker>,
    private readonly stream: AgentEventStreamService,
    @Optional()
    private readonly config?: ConfigService | null,
  ) {}

  /** 当前策略快照（每次调用现读 env，不走缓存）。 */
  getPolicy(): AutoResumePolicyView {
    return resolveAutoResumeSettings(this.config);
  }

  /**
   * turn 开始时写 marker（同 (sessionId, turn) 幂等：已有行原样返回）。
   *
   * @param now 可注入时钟（单测用）；缺省 new Date()
   */
  async markTurnStart(
    sessionId: string,
    turn: number,
    title?: string | null,
    now: Date = new Date(),
  ): Promise<AgentSessionResumeMarker> {
    const existing = await this.markers.findOne({
      where: { sessionId, turn },
    });
    if (existing) return existing;
    const created = this.markers.create({
      id: randomUUID(),
      sessionId,
      turn,
      title: title ?? null,
      startedAt: now,
      settledAt: null,
      resumedAt: null,
      resumeCount: 0,
    });
    // 新建行走 insert（不是 save）：这是一次纯插入，没有旧快照可覆盖。
    await this.markers.insert(created);
    return created;
  }

  /**
   * turn 正常结束：把该会话所有未结算 marker 置 settledAt。
   *
   * @returns 实际命中的行数（0 = 没有待结算 marker）
   */
  async settle(sessionId: string, now: Date = new Date()): Promise<number> {
    const res = await this.markers.update(
      { sessionId, settledAt: IsNull() },
      { settledAt: now },
    );
    return res.affected ?? 0;
  }

  /** 人工「不再继续」：把该会话未结算 marker 直接结算掉（不调用续跑）。 */
  async dismiss(sessionId: string, now: Date = new Date()): Promise<number> {
    const res = await this.markers.update(
      { sessionId, settledAt: IsNull() },
      { settledAt: now },
    );
    return res.affected ?? 0;
  }

  /**
   * GET /candidates 的数据源：只读列候选，绝不调用 sendMessageAndResume、不写。
   * policy=off 时不暴露候选（缺省关闭即无动作）。
   */
  async listCandidates(
    now: Date = new Date(),
  ): Promise<AutoResumeCandidatesView> {
    const view = this.getPolicy();
    if (view.policy === "off") {
      return { policy: view.policy, candidates: [] };
    }
    const rows = await this.findEligible(now, view.settleMs);
    return {
      policy: view.policy,
      candidates: rows.map((row) => ({
        sessionId: row.sessionId,
        turn: row.turn,
        title: row.title ?? null,
        startedAt: row.startedAt.toISOString(),
        resumeCount: row.resumeCount ?? 0,
      })),
    };
  }

  /**
   * 扫描并按当前 policy 处理候选。
   *
   * - policy=off：直接返回空（不查库、无副作用）
   * - policy=ask：返回 candidates，不自动续跑
   * - policy=resume：最多 concurrency 条走条件写认领 → sendMessageAndResume
   *
   * @param now 可注入时钟（单测用；settle 窗口的基准）
   */
  async scan(now: Date = new Date()): Promise<AutoResumeScanResult> {
    const view = this.getPolicy();
    if (view.policy === "off") {
      return { policy: "off", candidates: [], resumed: [], skipped: 0 };
    }

    const rows = await this.findEligible(now, view.settleMs);
    const candidates: AutoResumeCandidate[] = rows.map((row) => ({
      sessionId: row.sessionId,
      turn: row.turn,
    }));
    if (view.policy === "ask") {
      return { policy: "ask", candidates, resumed: [], skipped: 0 };
    }

    const resumed: AutoResumeCandidate[] = [];
    let skipped = 0;
    let attempted = 0;
    for (const row of rows) {
      if (attempted >= view.concurrency) {
        skipped += 1;
        continue;
      }
      attempted += 1;
      const ok = await this.claimAndResume(row, now);
      if (ok) {
        resumed.push({ sessionId: row.sessionId, turn: row.turn });
      } else {
        skipped += 1;
      }
    }
    if (resumed.length > 0) {
      this.logger.log(
        `agent session auto-resume: resumed ${resumed.length}/${candidates.length} candidate(s)`,
      );
    }
    return { policy: "resume", candidates, resumed, skipped };
  }

  /**
   * 人工「继续全部」：对给定候选（缺省 = 当前 scan 的 ask 候选）逐条走同一
   * 条件写认领 + sendMessageAndResume；仍受 concurrency 约束。
   */
  async continueAll(
    candidates?: AutoResumeCandidate[],
    now: Date = new Date(),
  ): Promise<AutoResumeScanResult> {
    const view = this.getPolicy();
    const list = candidates ?? (await this.findEligible(now, view.settleMs));
    const normalized: AutoResumeCandidate[] = (
      list as Array<AutoResumeCandidate | AgentSessionResumeMarker>
    ).map((c) => ({ sessionId: c.sessionId, turn: c.turn }));
    const resumed: AutoResumeCandidate[] = [];
    let skipped = 0;
    let attempted = 0;
    for (const candidate of normalized) {
      if (attempted >= view.concurrency) {
        skipped += 1;
        continue;
      }
      const row = await this.markers.findOne({
        where: {
          sessionId: candidate.sessionId,
          turn: candidate.turn,
          settledAt: IsNull(),
          resumedAt: IsNull(),
        },
      });
      if (!row) {
        skipped += 1;
        continue;
      }
      attempted += 1;
      if (await this.claimAndResume(row, now)) {
        resumed.push(candidate);
      } else {
        skipped += 1;
      }
    }
    return { policy: view.policy, candidates: normalized, resumed, skipped };
  }

  /**
   * 找候选：未结算 + 未续跑 + startedAt 早于 now-settleMs，最多 selectionLimit 条。
   * 按 startedAt 升序（先等到的先恢复），保证单测/调度顺序确定。
   */
  private async findEligible(
    now: Date,
    settleMs: number,
  ): Promise<AgentSessionResumeMarker[]> {
    const cutoff = new Date(now.getTime() - settleMs);
    return this.markers.find({
      where: {
        settledAt: IsNull(),
        resumedAt: IsNull(),
        startedAt: LessThan(cutoff),
      },
      order: { startedAt: "ASC" },
      take: AUTO_RESUME_SELECTION_LIMIT,
    });
  }

  /**
   * 条件写认领 + 调续跑。
   *
   * 先 update 后 send：`affected=0` 表示别的扫描器已经认领（或已结算）
   * ⇒ 直接让位，不重复调用 sendMessageAndResume（本切片的防重复核心）。
   */
  private async claimAndResume(
    row: AgentSessionResumeMarker,
    now: Date,
  ): Promise<boolean> {
    const claim = await this.markers.update(
      { id: row.id, settledAt: IsNull(), resumedAt: IsNull() },
      { resumedAt: now, resumeCount: (row.resumeCount ?? 0) + 1 },
    );
    if ((claim.affected ?? 0) <= 0) {
      return false;
    }
    try {
      const result = await this.stream.sendMessageAndResume(row.sessionId, {
        content: AUTO_RESUME_CONTINUE_TEXT,
        actor: AUTO_RESUME_ACTOR,
        viewer: undefined,
      });
      if (result.action === "rejected_terminal") {
        // 会话已终态（succeeded/aborted/budget_exceeded）：不会再被续跑，
        // 记为已结算以免下一轮 scan 再次把它捞出来。
        this.logger.warn(
          `agent session auto-resume rejected terminal session=${row.sessionId}: ${result.reason ?? "terminal"}`,
        );
        await this.markers.update(
          { id: row.id, resumedAt: now, settledAt: IsNull() },
          { settledAt: now },
        );
        return false;
      }
      return true;
    } catch (err: unknown) {
      this.logger.warn(
        `agent session auto-resume failed session=${row.sessionId}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      // 认领失败回滚（仅释放本轮的 resumedAt，留待下一轮重试）。
      try {
        await this.markers.update(
          { id: row.id, resumedAt: now, settledAt: IsNull() },
          { resumedAt: null },
        );
      } catch (rollbackErr: unknown) {
        this.logger.warn(
          `agent session auto-resume claim rollback failed session=${row.sessionId}: ${
            rollbackErr instanceof Error
              ? rollbackErr.message
              : String(rollbackErr)
          }`,
        );
      }
      return false;
    }
  }
}
