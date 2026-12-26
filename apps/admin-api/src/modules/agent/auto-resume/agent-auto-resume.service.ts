import { Injectable, Logger, Optional } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { InjectRepository } from "@nestjs/typeorm";
import { randomUUID } from "node:crypto";
import { In, IsNull, LessThan, Repository } from "typeorm";

import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../users/entities/user.entity";
import { AgentEventStreamService } from "../runtime/agent-event-stream.service";
import {
  canAccessAgentSession,
  resolveViewerUserId,
  viewerOwnerTokens,
} from "../runtime/agent-session-ownership";
import { AgentSessionService } from "../runtime/agent-session.service";
import {
  AUTO_RESUME_ACTOR,
  AUTO_RESUME_CONTINUE_TEXT,
  AUTO_RESUME_DEFAULT_SETTLE_WINDOW_MS,
  AUTO_RESUME_SELECTION_LIMIT,
  resolveAutoResumeSettings,
  resolveEffectiveAutoResumePolicy,
  type AutoResumeBatchDismissResult,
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
  /** 服务当前是否已过稳定窗口（false = 疑似重启/崩溃循环降级态）。 */
  settled?: boolean;
  candidates: AutoResumeCandidateCard[];
}

/** scan / listCandidates 可选参数（供单测、生命周期钩子或控制器显式传入稳定判定与访问主体）。 */
export interface AutoResumeScanOptions {
  /** 显式覆盖稳定判定（省略时按当前进程启动时间与 settleWindowMs 计算）。 */
  settled?: boolean;
  /** 访问主体：非 ADMIN 时仅暴露/操作本人发起或交接给本人的会话；undefined 表示内部可信调用。 */
  viewer?: AuthUser | null;
}

/** POST /continue-batch 业务入参。 */
export interface AutoResumeContinueBatchInput {
  sessionIds?: string[];
  candidates?: AutoResumeCandidate[];
}

const RESTART_HISTORY_MAX_ENTRIES = 16;

/**
 * 兼容 TypeORM postgres `manager.query` 的两种返回形状：
 * `UPDATE ... RETURNING` 在不同版本/驱动路径下可能返回 `rows` 或 `[rows, affected]` 元组。
 */
function extractReturnedRows<T>(result: unknown): T[] {
  if (Array.isArray(result) && Array.isArray((result as unknown[])[0])) {
    return (result as unknown[])[0] as T[];
  }
  return (Array.isArray(result) ? result : []) as T[];
}

/**
 * Wave 19（w19-auto-resume）+ W45-3：崩溃后会话自动恢复服务。
 *
 * ## 状态机
 *
 *   markTurnStart ──> 未结算 marker（settledAt=null, resumedAt=null）
 *                         │ scan(now) 且 startedAt < now - settleMs
 *                         │ 自动过滤子代理会话（parentSessionId != null）
 *                         │ 稳定窗口判定：uptime < settleWindowMs 或窗口内连续重启
 *                         │   ⇒ 未稳定态：policy=resume 强制降级为 unsettledPolicy（默认 ask）
 *                         ├ effectivePolicy=off    → 不读不写，返回空
 *                         ├ effectivePolicy=ask    → 只把候选列出来（不调续跑）
 *                         └ effectivePolicy=resume → 条件写认领（resumedAt + resumeCount）
 *                                                     → sendMessageAndResume(...)
 *   settle(sessionId) ──> settledAt=now（正常结束/人工 dismiss，不再选）
 *
 * ## 防重复与防重启死循环
 *
 * 1. 防并发重复：先做带状态谓词的 `update(... WHERE id AND settledAt IS NULL AND resumedAt IS NULL)`，
 *    只有 `affected` 非 0 的扫描器才调 `sendMessageAndResume`。
 * 2. 防重启死循环：若服务启动未满 `settleWindowMs`（默认 120s）或短时间内连续重启，
 *    自动续跑一律降级为 `unsettledPolicy`（默认 `ask`，最高只暴露候选给前端恢复提示条），
 *    绝不自动拉起，避免崩溃循环打爆机器与预算。
 * 3. 防子代理重复派生：自动过滤 `parentSessionId != null` 的子代理会话，只由父会话统一恢复。
 */
@Injectable()
export class AgentAutoResumeService {
  private readonly logger = new Logger(AgentAutoResumeService.name);
  private bootedAt: Date;
  private restartTimestamps: number[];

  constructor(
    @InjectRepository(AgentSessionResumeMarker)
    private readonly markers: Repository<AgentSessionResumeMarker>,
    private readonly stream: AgentEventStreamService,
    @Optional()
    private readonly config?: ConfigService | null,
    @Optional()
    private readonly sessions?: AgentSessionService,
  ) {
    this.bootedAt = new Date();
    this.restartTimestamps = [this.bootedAt.getTime()];
  }

  /** 当前策略快照（每次调用现读 env，不走缓存）。 */
  getPolicy(): AutoResumePolicyView {
    return resolveAutoResumeSettings(this.config);
  }

  /** 读取当前实例记录的启动时刻（用于稳定窗口计算与观测）。 */
  getBootedAt(): Date {
    return this.bootedAt;
  }

  /**
   * 设定当前实例启动时刻并重置重启记录（供单测或外部生命周期初始化注入确定时钟）。
   */
  setBootedAt(at: Date): void {
    this.bootedAt = at;
    this.restartTimestamps = [at.getTime()];
  }

  /**
   * 记录一次重启事件：刷新 bootedAt 并保留窗口内的连续重启轨迹。
   * 短时间内连续触发会使 `isSettled` 返回 false，强制降级至 `unsettledPolicy`。
   */
  recordRestart(at: Date = new Date()): void {
    const ts = at.getTime();
    const retentionMs =
      Math.max(
        this.getPolicy().settleWindowMs,
        AUTO_RESUME_DEFAULT_SETTLE_WINDOW_MS,
      ) * 2;
    this.bootedAt = at;
    this.restartTimestamps = [
      ...this.restartTimestamps.filter((t) => ts - t <= retentionMs),
      ts,
    ].slice(-RESTART_HISTORY_MAX_ENTRIES);
  }

  /**
   * 判定服务当前是否处于「已稳定运行」态：
   *  - `settleWindowMs === 0`：显式关闭稳定窗口保护，视为已稳定；
   *  - `now - bootedAt < settleWindowMs`：服务刚启动或时钟回退，尚未过稳定观察期 → 未稳定；
   *  - 窗口 `[now - settleWindowMs, now]` 内存在 >=2 次重启记录 → 短时间连续重启/崩溃循环 → 未稳定。
   */
  isSettled(
    now: Date = new Date(),
    settleWindowMs: number = this.getPolicy().settleWindowMs,
  ): boolean {
    if (settleWindowMs <= 0) return true;
    const nowMs = now.getTime();
    const uptimeMs = nowMs - this.bootedAt.getTime();
    if (uptimeMs < settleWindowMs) {
      return false;
    }
    const windowStart = nowMs - settleWindowMs;
    const recentBoots = this.restartTimestamps.filter(
      (t) => t >= windowStart && t <= nowMs,
    ).length;
    return recentBoots < 2;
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
  async dismiss(
    sessionId: string,
    now: Date = new Date(),
    viewer?: AuthUser | null,
  ): Promise<number> {
    if (this.needsViewerIsolation(viewer)) {
      const sid = typeof sessionId === "string" ? sessionId.trim() : "";
      if (!sid) return 0;
      const allowed = await this.filterAccessibleSessionIds(
        [sid],
        viewer ?? null,
        false,
      );
      if (!allowed.has(sid)) {
        return 0;
      }
    }
    const res = await this.markers.update(
      { sessionId, settledAt: IsNull() },
      { settledAt: now },
    );
    return res.affected ?? 0;
  }

  /**
   * 人工「批量放弃」：
   *  - 传 `sessionIds` 时单条批量 UPDATE 去重结算（空数组为安全 no-op）；
   *  - 省略 `sessionIds` 时结算当前全部可恢复候选（绝不影响尚在 settleMs 窗口内运行的活跃 turn）；
   *  - 非 ADMIN 主体仅能放弃本人发起或交接给本人的会话。
   */
  async dismissBatch(
    sessionIds?: string[],
    now: Date = new Date(),
    viewer?: AuthUser | null,
  ): Promise<AutoResumeBatchDismissResult> {
    let targets: string[];
    if (sessionIds !== undefined) {
      targets = this.dedupeNonEmptyIds(sessionIds);
      if (targets.length === 0) {
        return { ok: true, dismissed: 0, sessionIds: [] };
      }
      if (this.needsViewerIsolation(viewer)) {
        const allowed = await this.filterAccessibleSessionIds(
          targets,
          viewer ?? null,
          false,
        );
        targets = targets.filter((id) => allowed.has(id));
        if (targets.length === 0) {
          return { ok: true, dismissed: 0, sessionIds: [] };
        }
      }
    } else {
      const view = this.getPolicy();
      const rows = await this.findEligible(now, view.settleMs, viewer);
      targets = this.dedupeNonEmptyIds(rows.map((r) => r.sessionId));
      if (targets.length === 0) {
        return { ok: true, dismissed: 0, sessionIds: [] };
      }
    }

    if (typeof this.markers.manager?.query === "function") {
      const rawResult: unknown = await this.markers.manager.query(
        `UPDATE "agent_session_resume_markers"
         SET "settledAt" = $1
         WHERE "sessionId" = ANY($2::uuid[])
           AND "settledAt" IS NULL
         RETURNING "sessionId"`,
        [now, targets],
      );
      const returned = extractReturnedRows<{ sessionId?: string | null }>(
        rawResult,
      );
      const hitSet = new Set<string>();
      for (const row of returned) {
        if (typeof row?.sessionId === "string" && row.sessionId.trim() !== "") {
          hitSet.add(row.sessionId.trim());
        }
      }
      const hitSessionIds = targets.filter((id) => hitSet.has(id));
      return {
        ok: true,
        dismissed: returned.length,
        sessionIds: hitSessionIds,
      };
    }

    let totalDismissed = 0;
    const hitSessionIds: string[] = [];
    for (const sessionId of targets) {
      const count = await this.dismiss(sessionId, now);
      if (count > 0) {
        totalDismissed += count;
        hitSessionIds.push(sessionId);
      }
    }
    return {
      ok: true,
      dismissed: totalDismissed,
      sessionIds: hitSessionIds,
    };
  }

  /**
   * GET /candidates 的数据源：只读列候选，绝不调用 sendMessageAndResume、不写。
   * effectivePolicy=off 时不暴露候选；未稳定态下 resume 降级为 unsettledPolicy（默认 ask）。
   */
  async listCandidates(
    now: Date = new Date(),
    options: AutoResumeScanOptions = {},
  ): Promise<AutoResumeCandidatesView> {
    const view = this.getPolicy();
    const settled = options.settled ?? this.isSettled(now, view.settleWindowMs);
    const effectivePolicy = resolveEffectiveAutoResumePolicy(
      view.policy,
      view.unsettledPolicy,
      settled,
    );
    if (effectivePolicy === "off") {
      return { policy: "off", settled, candidates: [] };
    }
    const rows = await this.findEligible(now, view.settleMs, options.viewer);
    return {
      policy: effectivePolicy,
      settled,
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
   * 扫描并按当前 policy 与稳定状态处理候选。
   *
   * - effectivePolicy=off：直接返回空（不查库、无副作用）
   * - effectivePolicy=ask（含未稳定态由 resume 强制降级）：返回 candidates，不自动续跑
   * - effectivePolicy=resume（已过稳定窗口）：最多 concurrency 条走条件写认领 → sendMessageAndResume
   *
   * @param now 可注入时钟（单测用；settle 与 settleWindow 的基准）
   */
  async scan(
    now: Date = new Date(),
    options: AutoResumeScanOptions = {},
  ): Promise<AutoResumeScanResult> {
    const view = this.getPolicy();
    const settled = options.settled ?? this.isSettled(now, view.settleWindowMs);
    const effectivePolicy = resolveEffectiveAutoResumePolicy(
      view.policy,
      view.unsettledPolicy,
      settled,
    );
    if (effectivePolicy === "off") {
      return {
        policy: "off",
        effectivePolicy: "off",
        settled,
        candidates: [],
        resumed: [],
        skipped: 0,
      };
    }

    const rows = await this.findEligible(now, view.settleMs, options.viewer);
    const candidates: AutoResumeCandidate[] = rows.map((row) => ({
      sessionId: row.sessionId,
      turn: row.turn,
    }));
    if (effectivePolicy === "ask") {
      if (view.policy === "resume" && !settled) {
        this.logger.warn(
          `agent session auto-resume degraded from resume to ask (unsettled within ${view.settleWindowMs}ms, candidates=${candidates.length})`,
        );
      }
      return {
        policy: "ask",
        effectivePolicy: "ask",
        settled,
        candidates,
        resumed: [],
        skipped: 0,
      };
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
    return {
      policy: "resume",
      effectivePolicy: "resume",
      settled,
      candidates,
      resumed,
      skipped,
    };
  }

  /**
   * 人工「继续全部」：对给定候选（缺省 = 当前可恢复候选）批量剔除子代理并一次性预加载
   * 待续跑 marker，随后走同一条件写认领 + sendMessageAndResume；仍受 concurrency 约束。
   * 非 ADMIN 主体仅允许续跑本人发起或交接给本人的会话。
   */
  async continueAll(
    candidates?: AutoResumeCandidate[],
    now: Date = new Date(),
    viewer?: AuthUser | null,
  ): Promise<AutoResumeScanResult> {
    const view = this.getPolicy();
    if (candidates === undefined) {
      const eligibleRows = await this.findEligible(now, view.settleMs, viewer);
      const normalized: AutoResumeCandidate[] = eligibleRows.map((c) => ({
        sessionId: c.sessionId,
        turn: c.turn,
      }));
      const resumed: AutoResumeCandidate[] = [];
      let skipped = 0;
      let attempted = 0;
      for (const row of eligibleRows) {
        if (attempted >= view.concurrency) {
          skipped += 1;
          continue;
        }
        attempted += 1;
        if (await this.claimAndResume(row, now)) {
          resumed.push({ sessionId: row.sessionId, turn: row.turn });
        } else {
          skipped += 1;
        }
      }
      return { policy: view.policy, candidates: normalized, resumed, skipped };
    }

    const normalized: AutoResumeCandidate[] = candidates.map((c) => ({
      sessionId: c.sessionId,
      turn: c.turn,
    }));
    if (normalized.length === 0) {
      return { policy: view.policy, candidates: [], resumed: [], skipped: 0 };
    }

    const allowedIds = await this.resolveResumableSessionIds(
      normalized.map((c) => c.sessionId),
      viewer,
    );
    const preloadIds = this.dedupeNonEmptyIds(
      normalized
        .filter((c) => allowedIds.has(c.sessionId.trim()))
        .map((c) => c.sessionId),
    );
    const preloadedRows = await this.loadPendingMarkersBySessionIds(preloadIds);
    const markerByKey = new Map<string, AgentSessionResumeMarker>();
    for (const row of preloadedRows) {
      markerByKey.set(`${row.sessionId}:${row.turn}`, row);
    }

    const isolated = this.needsViewerIsolation(viewer);
    const responseCandidates = isolated
      ? normalized.filter((c) => allowedIds.has(c.sessionId.trim()))
      : normalized;

    const resumed: AutoResumeCandidate[] = [];
    let skipped = 0;
    let attempted = 0;
    for (const candidate of normalized) {
      if (attempted >= view.concurrency) {
        skipped += 1;
        continue;
      }
      const sid = candidate.sessionId.trim();
      if (!allowedIds.has(sid)) {
        skipped += 1;
        continue;
      }
      const key = `${sid}:${candidate.turn}`;
      const row = markerByKey.get(key);
      if (!row) {
        skipped += 1;
        continue;
      }
      markerByKey.delete(key);
      attempted += 1;
      if (await this.claimAndResume(row, now)) {
        resumed.push(candidate);
      } else {
        skipped += 1;
      }
    }
    return {
      policy: view.policy,
      candidates: responseCandidates,
      resumed,
      skipped,
    };
  }

  /**
   * 人工「批量继续」（供前端恢复提示条一键操作）：
   *  - 传 `candidates`：按精确 `(sessionId, turn)` 去重续跑；
   *  - 传 `sessionIds`：批量过滤子代理并一次性预加载待恢复 marker 续跑；
   *  - 两者皆省略：等价于 `continueAll(undefined, now, viewer)`；
   *  - 非 ADMIN 主体仅允许续跑本人发起或交接给本人的会话。
   */
  async continueBatch(
    input?: AutoResumeContinueBatchInput,
    now: Date = new Date(),
    viewer?: AuthUser | null,
  ): Promise<AutoResumeScanResult> {
    const view = this.getPolicy();
    if (input?.candidates !== undefined) {
      const seen = new Set<string>();
      const deduped: AutoResumeCandidate[] = [];
      for (const item of input.candidates) {
        const sid = item.sessionId?.trim();
        if (!sid) continue;
        const key = `${sid}:${item.turn}`;
        if (seen.has(key)) continue;
        seen.add(key);
        deduped.push({ sessionId: sid, turn: item.turn });
      }
      if (deduped.length === 0) {
        return { policy: view.policy, candidates: [], resumed: [], skipped: 0 };
      }
      return this.continueAll(deduped, now, viewer);
    }

    if (input?.sessionIds !== undefined) {
      const uniqueIds = this.dedupeNonEmptyIds(input.sessionIds);
      if (uniqueIds.length === 0) {
        return { policy: view.policy, candidates: [], resumed: [], skipped: 0 };
      }

      const allowedIds = await this.resolveResumableSessionIds(
        uniqueIds,
        viewer,
      );
      const preloadIds = uniqueIds.filter((id) => allowedIds.has(id));
      const preloadedRows =
        await this.loadPendingMarkersBySessionIds(preloadIds);
      const earliestBySession = new Map<string, AgentSessionResumeMarker>();
      for (const row of preloadedRows) {
        if (!earliestBySession.has(row.sessionId)) {
          earliestBySession.set(row.sessionId, row);
        }
      }

      const resolvedCandidates: AutoResumeCandidate[] = [];
      const resumed: AutoResumeCandidate[] = [];
      let skipped = 0;
      let attempted = 0;

      for (const sessionId of uniqueIds) {
        if (!allowedIds.has(sessionId)) {
          skipped += 1;
          continue;
        }
        const row = earliestBySession.get(sessionId);
        if (!row) {
          skipped += 1;
          continue;
        }
        const candidate: AutoResumeCandidate = {
          sessionId: row.sessionId,
          turn: row.turn,
        };
        resolvedCandidates.push(candidate);
        if (attempted >= view.concurrency) {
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
      return {
        policy: view.policy,
        candidates: resolvedCandidates,
        resumed,
        skipped,
      };
    }

    return this.continueAll(undefined, now, viewer);
  }

  /**
   * 找候选：未结算 + 未续跑 + startedAt 早于 now-settleMs，最多 selectionLimit 条，
   * 并自动过滤子代理会话（parentSessionId != null）。
   * 若传入非 ADMIN viewer，仅返回该用户有权访问（本人发起或交接给本人）的会话候选。
   * 按 startedAt 升序（先等到的先恢复），保证单测/调度顺序确定。
   */
  private async findEligible(
    now: Date,
    settleMs: number,
    viewer?: AuthUser | null,
  ): Promise<AgentSessionResumeMarker[]> {
    const cutoff = new Date(now.getTime() - settleMs);
    if (this.needsViewerIsolation(viewer)) {
      if (!viewer) return [];
      if (typeof this.markers.manager?.query === "function") {
        const ownerTokens = viewerOwnerTokens(viewer);
        const viewerUserId = resolveViewerUserId(viewer);
        if (ownerTokens.length === 0 && viewerUserId === null) {
          return [];
        }
        try {
          const rawRows = (await this.markers.manager.query(
            `SELECT m."id",
                    m."sessionId",
                    m."turn",
                    m."title",
                    m."startedAt",
                    m."settledAt",
                    m."resumedAt",
                    m."resumeCount",
                    m."createdAt",
                    s."createdBy",
                    s."assignedToUserId"
             FROM "agent_session_resume_markers" m
             INNER JOIN "agent_sessions" s ON s."id" = m."sessionId"
             WHERE m."settledAt" IS NULL
               AND m."resumedAt" IS NULL
               AND m."startedAt" < $1
               AND s."parentSessionId" IS NULL
               AND (
                 s."createdBy" = ANY($2::text[])
                 OR ($3::int IS NOT NULL AND s."assignedToUserId" = $3::int)
               )
             ORDER BY m."startedAt" ASC
             LIMIT $4`,
            [cutoff, ownerTokens, viewerUserId, AUTO_RESUME_SELECTION_LIMIT],
          )) as Array<
            Partial<AgentSessionResumeMarker> & {
              createdBy?: string | null;
              assignedToUserId?: number | string | null;
            }
          >;
          if (!Array.isArray(rawRows)) return [];
          const eligible: AgentSessionResumeMarker[] = [];
          for (const row of rawRows) {
            if (
              !canAccessAgentSession(
                viewer,
                {
                  createdBy: row.createdBy,
                  assignedToUserId: row.assignedToUserId,
                },
                { mode: "read" },
              )
            ) {
              continue;
            }
            eligible.push(this.normalizeMarkerRow(row));
          }
          return eligible;
        } catch (err: unknown) {
          this.logger.warn(
            `agent session auto-resume viewer candidate query failed: ${
              err instanceof Error ? err.message : String(err)
            }`,
          );
          return [];
        }
      }

      const rows = await this.markers.find({
        where: {
          settledAt: IsNull(),
          resumedAt: IsNull(),
          startedAt: LessThan(cutoff),
        },
        order: { startedAt: "ASC" },
      });
      if (rows.length === 0) return [];
      const allowed = await this.filterAccessibleSessionIds(
        rows.map((r) => r.sessionId),
        viewer,
        true,
      );
      return rows
        .filter((row) => allowed.has(row.sessionId))
        .slice(0, AUTO_RESUME_SELECTION_LIMIT);
    }

    const rows = await this.markers.find({
      where: {
        settledAt: IsNull(),
        resumedAt: IsNull(),
        startedAt: LessThan(cutoff),
      },
      order: { startedAt: "ASC" },
      take: AUTO_RESUME_SELECTION_LIMIT,
    });
    return this.filterNonSubagentRows(rows);
  }

  /** 是否需要执行非管理员会话归属隔离（undefined = 内部可信调用，ADMIN = 全量）。 */
  private needsViewerIsolation(viewer?: AuthUser | null): boolean {
    if (viewer === undefined) return false;
    if (!viewer) return true;
    return viewer.role !== UserRole.ADMIN;
  }

  /** 解析允许续跑的会话 ID 集合（剔除子代理；非 ADMIN 主体叠加归属/交接校验）。 */
  private async resolveResumableSessionIds(
    ids: readonly string[],
    viewer?: AuthUser | null,
  ): Promise<Set<string>> {
    const uniqueIds = this.dedupeNonEmptyIds(ids);
    if (uniqueIds.length === 0) return new Set();
    if (this.needsViewerIsolation(viewer)) {
      return this.filterAccessibleSessionIds(uniqueIds, viewer ?? null, true);
    }
    const subagents = await this.findSubagentSessionIds(uniqueIds);
    const allowed = new Set<string>();
    for (const id of uniqueIds) {
      if (!subagents.has(id)) allowed.add(id);
    }
    return allowed;
  }

  /**
   * 批量校验非管理员可见会话集合（单条 SQL 防 N+1；无 manager.query 时平滑回落到 sessions.findById）。
   * 复用 `canAccessAgentSession` 同源口径（本人创建或交接给本人）；查询失败或端口缺席时 fail-closed。
   */
  private async filterAccessibleSessionIds(
    ids: readonly string[],
    viewer: AuthUser | null,
    excludeSubagents: boolean,
  ): Promise<Set<string>> {
    const allowed = new Set<string>();
    if (!viewer) return allowed;
    const uniqueIds = this.dedupeNonEmptyIds(ids);
    if (uniqueIds.length === 0) return allowed;

    const isSubagent = (parentSessionId: unknown): boolean =>
      parentSessionId !== null &&
      parentSessionId !== undefined &&
      String(parentSessionId).trim() !== "";

    if (typeof this.markers.manager?.query === "function") {
      try {
        const rows = (await this.markers.manager.query(
          `SELECT "id", "parentSessionId", "createdBy", "assignedToUserId"
           FROM "agent_sessions"
           WHERE "id" = ANY($1::uuid[])`,
          [uniqueIds],
        )) as Array<{
          id?: string | null;
          parentSessionId?: string | null;
          createdBy?: string | null;
          assignedToUserId?: number | string | null;
        }>;
        if (!Array.isArray(rows)) return allowed;
        for (const row of rows) {
          const id = typeof row?.id === "string" ? row.id.trim() : "";
          if (!id) continue;
          if (excludeSubagents && isSubagent(row.parentSessionId)) continue;
          if (
            canAccessAgentSession(
              viewer,
              {
                createdBy: row.createdBy,
                assignedToUserId: row.assignedToUserId,
              },
              { mode: "read" },
            )
          ) {
            allowed.add(id);
          }
        }
        return allowed;
      } catch (err: unknown) {
        this.logger.warn(
          `agent session auto-resume batch ownership check failed count=${uniqueIds.length}: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
        return allowed;
      }
    }

    if (!this.sessions) return allowed;
    await Promise.all(
      uniqueIds.map(async (sessionId) => {
        try {
          const session = await this.sessions!.findById(sessionId);
          if (!session) return;
          if (excludeSubagents && isSubagent(session.parentSessionId)) return;
          if (canAccessAgentSession(viewer, session, { mode: "read" })) {
            allowed.add(sessionId);
          }
        } catch (err: unknown) {
          this.logger.warn(
            `agent session auto-resume ownership check failed session=${sessionId}: ${
              err instanceof Error ? err.message : String(err)
            }`,
          );
        }
      }),
    );
    return allowed;
  }

  private normalizeMarkerRow(
    raw: Partial<AgentSessionResumeMarker>,
  ): AgentSessionResumeMarker {
    const toDate = (v: unknown): Date =>
      v instanceof Date ? v : new Date(String(v));
    const toNullableDate = (v: unknown): Date | null =>
      v === null || v === undefined ? null : toDate(v);
    return {
      id: String(raw.id ?? ""),
      sessionId: String(raw.sessionId ?? ""),
      turn: Number(raw.turn ?? 0),
      title: raw.title ?? null,
      startedAt: toDate(raw.startedAt),
      settledAt: toNullableDate(raw.settledAt),
      resumedAt: toNullableDate(raw.resumedAt),
      resumeCount: Number(raw.resumeCount ?? 0),
      createdAt:
        raw.createdAt !== undefined && raw.createdAt !== null
          ? toDate(raw.createdAt)
          : toDate(raw.startedAt),
    };
  }

  /** 过滤子代理会话（parentSessionId != null 不单独自动续跑，避免与父会话重复派生）。 */
  private async filterNonSubagentRows(
    rows: AgentSessionResumeMarker[],
  ): Promise<AgentSessionResumeMarker[]> {
    if (rows.length === 0) return rows;
    const subagents = await this.findSubagentSessionIds(
      rows.map((r) => r.sessionId),
    );
    if (subagents.size === 0) return rows;
    const filtered = rows.filter((row) => !subagents.has(row.sessionId));
    const dropped = rows.length - filtered.length;
    if (dropped > 0) {
      this.logger.debug(
        `agent session auto-resume filtered ${dropped} subagent candidate(s)`,
      );
    }
    return filtered;
  }

  /**
   * 批量识别子代理会话（`parentSessionId IS NOT NULL`）：
   *  - 具备 `markers.manager.query` 时走单条 SQL，避免对每个候选整行 `findById` 的 N+1；
   *  - 单测内存仓储无 `manager.query` 时平滑回落到 `sessions.findById`。
   */
  private async findSubagentSessionIds(
    ids: readonly string[],
  ): Promise<Set<string>> {
    const uniqueIds = this.dedupeNonEmptyIds(ids);
    const subagents = new Set<string>();
    if (uniqueIds.length === 0) return subagents;

    if (typeof this.markers.manager?.query === "function") {
      try {
        const rows = (await this.markers.manager.query(
          `SELECT "id"
           FROM "agent_sessions"
           WHERE "id" = ANY($1::uuid[])
             AND "parentSessionId" IS NOT NULL`,
          [uniqueIds],
        )) as Array<{ id?: string | null }>;
        if (Array.isArray(rows)) {
          for (const row of rows) {
            if (typeof row?.id === "string" && row.id.trim() !== "") {
              subagents.add(row.id.trim());
            }
          }
        }
        return subagents;
      } catch (err: unknown) {
        this.logger.warn(
          `agent session auto-resume batch subagent check failed count=${uniqueIds.length}: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
        return subagents;
      }
    }

    if (!this.sessions) return subagents;
    await Promise.all(
      uniqueIds.map(async (sessionId) => {
        if (await this.isSubagentSession(sessionId)) {
          subagents.add(sessionId);
        }
      }),
    );
    return subagents;
  }

  /** 一次性预加载指定会话集合的所有待续跑 marker（按 startedAt 升序）。 */
  private async loadPendingMarkersBySessionIds(
    sessionIds: readonly string[],
  ): Promise<AgentSessionResumeMarker[]> {
    const uniqueIds = this.dedupeNonEmptyIds(sessionIds);
    if (uniqueIds.length === 0) return [];
    return this.markers.find({
      where: {
        sessionId: uniqueIds.length === 1 ? uniqueIds[0] : In(uniqueIds),
        settledAt: IsNull(),
        resumedAt: IsNull(),
      },
      order: { startedAt: "ASC" },
    });
  }

  /** 判定会话是否为子代理（parentSessionId 非空）；端口缺席或查询异常时安全放行（记 warn）。 */
  private async isSubagentSession(sessionId: string): Promise<boolean> {
    if (!this.sessions) return false;
    try {
      const session = await this.sessions.findById(sessionId);
      return Boolean(
        session &&
        session.parentSessionId !== null &&
        session.parentSessionId !== undefined &&
        String(session.parentSessionId).trim() !== "",
      );
    } catch (err: unknown) {
      this.logger.warn(
        `agent session auto-resume subagent check failed session=${sessionId}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return false;
    }
  }

  private dedupeNonEmptyIds(ids: readonly string[]): string[] {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const raw of ids) {
      if (typeof raw !== "string") continue;
      const id = raw.trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      out.push(id);
    }
    return out;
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
