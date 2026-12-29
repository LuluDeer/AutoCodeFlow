import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
  Optional,
} from "@nestjs/common";
import { InjectDataSource } from "@nestjs/typeorm";
import { DataSource } from "typeorm";

import {
  DOMAIN_EVENTS,
  type AgentSessionFinishedEventPayload,
} from "../../../common/events/domain-events";
import { DomainEventBus } from "../../../common/services/domain-event-bus.service";
import { isSubagentSession } from "../checkpoints/agent-session-branches.helper";
import { AGENT_TERMINAL_STATUSES } from "../entities/agent-session.entity";
import { AgentEventStreamService } from "../runtime/agent-event-stream.service";

/** 子代理完成回报模式：逐个立即回报 / 批次全部终态合流回报。 */
export const SUBAGENT_ANNOUNCE_MODES = ["each", "barrier"] as const;
export type SubagentAnnounceMode = (typeof SUBAGENT_ANNOUNCE_MODES)[number];

/** 触发团队任务自动释放的异常终态集合。 */
export const SUBAGENT_ABNORMAL_TERMINAL_STATUSES = [
  "failed",
  "aborted",
  "budget_exceeded",
] as const;

const ABNORMAL_STATUS_SET = new Set<string>(
  SUBAGENT_ABNORMAL_TERMINAL_STATUSES,
);
const TERMINAL_STATUS_SET = new Set<string>(AGENT_TERMINAL_STATUSES);

const MAX_ANNOUNCE_MESSAGE_CHARS = 3800;
const MAX_SINGLE_SUMMARY_CHARS = 1200;

/**
 * 受信任溯源元数据：标识此条父会话唤醒消息来自内部子代理完成回报，
 * 区别于外部用户输入或不可信工具文本。
 */
export interface SubagentAnnounceProvenance {
  kind: "inter_session";
  sourceTool: "subagent_announce";
  childSessionId: string;
  batchId: string | null;
}

/**
 * 可注册父会话唤醒端口：供主控或测试注入自定义 steer/resume 策略；
 * 未显式注册时默认桥接到 `AgentEventStreamService.sendMessageAndResume`。
 */
export interface SubagentParentWakePort {
  steerOrResumeParent(
    parentId: string,
    message: string,
    provenance: SubagentAnnounceProvenance,
  ): Promise<{ action?: string; status?: string; stepSeq?: number } | void>;
}

/** 批次合流回报中单个兄弟子代理的摘要项。 */
export interface SubagentBarrierMemberSummary {
  sessionId: string;
  title: string | null;
  status: string;
  summary: string | null;
  errorMessage: string | null;
  durationMs: number | null;
}

export type SubagentAnnounceAction =
  | "no_parent"
  | "already_announced"
  | "waiting_barrier"
  | "announced_each"
  | "announced_barrier"
  | "parent_terminal"
  | "no_wake_port";

export interface SubagentAnnounceResult {
  action: SubagentAnnounceAction;
  childSessionId: string;
  parentSessionId?: string | null;
  batchId?: string | null;
  announceMode?: SubagentAnnounceMode;
  remaining?: number;
  announcedCount?: number;
  releasedTaskIds: string[];
  parentWakeAction?: string;
}

interface ChildSessionAnnounceRow {
  id: string;
  parentSessionId: string | null;
  subagentBatchId: string | null;
  subagentAnnounceMode: string | null;
  subagentAnnouncedAt: Date | string | null;
  triggerSource: string | null;
  contextJson: Record<string, unknown> | null;
  status: string;
  title: string | null;
  summary: string | null;
  errorMessage: string | null;
  startedAt: Date | string | null;
  finishedAt: Date | string | null;
  createdAt: Date | string | null;
}

interface ParentStatusRow {
  id: string;
  status: string;
}

interface ClaimedAnnounceRow {
  id: string;
  subagentAnnouncedAt: Date | string | null;
}

/**
 * TypeORM 0.3 PG 驱动对 `UPDATE ... RETURNING` 可能返回 `[rows, rowCount]`，
 * 而部分测试替身直接返回 `rows` 数组；统一归一化为行数组。
 */
export function extractReturningRows<T>(raw: unknown): T[] {
  if (!Array.isArray(raw)) return [];
  if (
    raw.length === 2 &&
    Array.isArray(raw[0]) &&
    (typeof raw[1] === "number" || raw[1] === null || raw[1] === undefined)
  ) {
    return raw[0] as T[];
  }
  return raw as T[];
}

function toTimestampMs(value: Date | string | null | undefined): number | null {
  if (!value) return null;
  const ms = value instanceof Date ? value.getTime() : Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

export function computeSessionDurationMs(
  startedAt: Date | string | null | undefined,
  finishedAt: Date | string | null | undefined,
  createdAt: Date | string | null | undefined,
  fallbackEndMs: number = Date.now(),
): number | null {
  const start = toTimestampMs(startedAt) ?? toTimestampMs(createdAt);
  if (start === null) return null;
  const end = toTimestampMs(finishedAt) ?? fallbackEndMs;
  return Math.max(0, end - start);
}

function formatDurationLabel(durationMs: number | null): string {
  if (durationMs === null || !Number.isFinite(durationMs)) return "未知";
  if (durationMs < 1000) return `${Math.trunc(durationMs)}ms`;
  const seconds = durationMs / 1000;
  if (seconds < 60) return `${seconds.toFixed(1)}s`;
  const mins = Math.floor(seconds / 60);
  const remSec = Math.round(seconds % 60);
  return `${mins}m${remSec}s`;
}

function clipText(raw: string | null | undefined, maxLen: number): string {
  const clean = (raw ?? "").replace(/\r\n/g, "\n").trim();
  if (!clean) return "";
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, Math.max(1, maxLen - 1))}…`;
}

function pickMemberSummary(
  explicitSummary: string | null | undefined,
  dbSummary: string | null | undefined,
  errorMessage: string | null | undefined,
  maxLen: number,
): string {
  const picked =
    clipText(explicitSummary, maxLen) ||
    clipText(dbSummary, maxLen) ||
    clipText(errorMessage, maxLen);
  return picked || "（无摘要）";
}

export function formatSingleSubagentAnnounce(input: {
  childSessionId: string;
  title: string | null;
  status: string;
  summary: string | null;
  errorMessage: string | null;
  durationMs: number | null;
  releasedTaskIds: string[];
}): string {
  const label = input.title
    ? `${input.title} (${input.childSessionId})`
    : input.childSessionId;
  const summaryText = pickMemberSummary(
    input.summary,
    null,
    input.errorMessage,
    MAX_SINGLE_SUMMARY_CHARS,
  );
  const lines = [
    "[子代理完成回报 | provenance=inter_session:subagent_announce]",
    `子代理: ${label}`,
    `终态: ${input.status} | 耗时: ${formatDurationLabel(input.durationMs)}`,
    `结论摘要: ${summaryText}`,
  ];
  if (input.releasedTaskIds.length > 0) {
    lines.push(
      `已自动释放占用的团队任务 (${input.releasedTaskIds.length}): ${input.releasedTaskIds.join(", ")}`,
    );
  }
  return clipText(lines.join("\n"), MAX_ANNOUNCE_MESSAGE_CHARS);
}

export function formatBarrierSubagentAnnounce(input: {
  batchId: string;
  members: SubagentBarrierMemberSummary[];
  releasedTaskIds: string[];
}): string {
  const counts = {
    succeeded: 0,
    failed: 0,
    aborted: 0,
    budget_exceeded: 0,
    other: 0,
  };
  for (const m of input.members) {
    if (m.status === "succeeded") counts.succeeded += 1;
    else if (m.status === "failed") counts.failed += 1;
    else if (m.status === "aborted") counts.aborted += 1;
    else if (m.status === "budget_exceeded") counts.budget_exceeded += 1;
    else counts.other += 1;
  }

  const perItemLimit = Math.max(
    120,
    Math.min(400, Math.floor(2400 / Math.max(1, input.members.length))),
  );
  const lines = [
    "[子代理批次合流回报 | provenance=inter_session:subagent_announce]",
    `批次: ${input.batchId} | 共 ${input.members.length} 个子代理` +
      `（成功 ${counts.succeeded} / 失败 ${counts.failed} / 中止 ${counts.aborted} / 超预算 ${counts.budget_exceeded}）`,
  ];
  input.members.forEach((m, index) => {
    const titlePart = m.title ? `${m.title} (${m.sessionId})` : m.sessionId;
    const summaryText = pickMemberSummary(
      m.summary,
      null,
      m.errorMessage,
      perItemLimit,
    );
    lines.push(
      `${index + 1}. [${m.status}] ${titlePart} | 耗时 ${formatDurationLabel(m.durationMs)}`,
    );
    lines.push(`   结论: ${summaryText}`);
  });
  if (input.releasedTaskIds.length > 0) {
    lines.push(
      `本次终态自动释放的团队任务 (${input.releasedTaskIds.length}): ${input.releasedTaskIds.join(", ")}`,
    );
  }
  return clipText(lines.join("\n"), MAX_ANNOUNCE_MESSAGE_CHARS);
}

/**
 * W45-5（F7）：受信任子代理完成自动回报（Push / Barrier Handoff）+ 终态资源兜底清理。
 *
 * ## 职责与不变量
 *
 * 1. **跨副本严格幂等**：通过条件 SQL `WHERE "subagentAnnouncedAt" IS NULL`
 *    原子占坑，确保同一子代理（`each`）或同一批次（`barrier`）至多唤醒父会话一次；
 * 2. **合流闸门（Barrier）**：`announceMode === 'barrier'` 且同 `subagentBatchId`
 *    仍有非终态兄弟时返回 `waiting_barrier`；最后一个兄弟收敛终态时原子认领整批
 *    并打包全部兄弟状态/摘要/耗时为一条结构化合流汇报；
 * 3. **受信任溯源与父终态护栏**：通过可注册 `SubagentParentWakePort` 唤醒父会话并
 *    透传 `{ kind: 'inter_session', sourceTool: 'subagent_announce', childSessionId, batchId }`；
 *    若父会话已进入任一终态则绝不复活或唤醒，仅落库 `subagentAnnouncedAt` 留痕；
 * 4. **异常终态兜底释放团队任务**：子代理进入 `failed` / `aborted` / `budget_exceeded`
 *    时容错释放其持有的 `agent_team_tasks.in_progress` 行（`revision + 1`），防止死锁。
 */
@Injectable()
export class AgentSubagentAnnounceService
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(AgentSubagentAnnounceService.name);
  private parentWakePort: SubagentParentWakePort | null = null;

  private readonly onSessionFinished = (
    payload: AgentSessionFinishedEventPayload,
  ): void => {
    if (!payload?.sessionId) return;
    void this.handleChildTerminal(payload.sessionId, payload.state).catch(
      (err: unknown) => {
        this.logger.warn(
          `subagent announce listener failed (bypass): session=${payload.sessionId} — ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      },
    );
  };

  constructor(
    @InjectDataSource()
    private readonly dataSource: DataSource,
    @Optional()
    private readonly stream?: AgentEventStreamService | null,
    @Optional()
    private readonly eventBus?: DomainEventBus | null,
  ) {}

  onModuleInit(): void {
    this.eventBus?.on<AgentSessionFinishedEventPayload>(
      DOMAIN_EVENTS.AGENT_SESSION_FINISHED,
      this.onSessionFinished,
    );
  }

  onModuleDestroy(): void {
    this.eventBus?.off(
      DOMAIN_EVENTS.AGENT_SESSION_FINISHED,
      this.onSessionFinished,
    );
  }

  /** 注册（或清空）父会话唤醒端口；缺省回退到注入的 `AgentEventStreamService`。 */
  registerParentWakePort(port: SubagentParentWakePort | null): void {
    this.parentWakePort = port;
  }

  /**
   * 异常终态资源兜底清理：释放该子代理在 `agent_team_tasks` 中占用的 `in_progress` 任务。
   * 容错 SQL：表未迁移或无匹配行均安全 no-op，绝不阻断终态主链。
   */
  async releaseHeldTeamTasks(sessionId: string): Promise<string[]> {
    try {
      const raw = await this.dataSource.query(
        `UPDATE "agent_team_tasks"
            SET "status" = 'pending',
                "ownerSessionId" = NULL,
                "revision" = "revision" + 1,
                "updatedAt" = NOW()
          WHERE "ownerSessionId" = $1
            AND "status" = 'in_progress'
         RETURNING "id"`,
        [sessionId],
      );
      const rows = extractReturningRows<{ id: string }>(raw);
      const released = rows
        .map((row) => (typeof row?.id === "string" ? row.id : ""))
        .filter((id) => id.length > 0);
      if (released.length > 0) {
        this.logger.warn(
          `subagent terminal cleanup released ${released.length} in_progress team task(s) ` +
            `held by ${sessionId}: ${released.join(", ")}`,
        );
      }
      return released;
    } catch (err: unknown) {
      this.logger.warn(
        `subagent team-task cleanup skipped (fault-tolerant): session=${sessionId} — ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return [];
    }
  }

  /**
   * 子代理进入终态后的统一回报入口（跨副本幂等）。
   */
  async handleChildTerminal(
    childSessionId: string,
    terminalStatus: string,
    summary?: string | null,
  ): Promise<SubagentAnnounceResult> {
    if (!childSessionId) {
      return {
        action: "no_parent",
        childSessionId: "",
        parentSessionId: null,
        releasedTaskIds: [],
      };
    }

    const childRows = (await this.dataSource.query(
      `SELECT "id",
              "parentSessionId",
              "subagentBatchId",
              "subagentAnnounceMode",
              "subagentAnnouncedAt",
              "triggerSource",
              "contextJson",
              "status",
              "title",
              "summary",
              "errorMessage",
              "startedAt",
              "finishedAt",
              "createdAt"
         FROM "agent_sessions"
        WHERE "id" = $1
        LIMIT 1`,
      [childSessionId],
    )) as ChildSessionAnnounceRow[];

    const child = Array.isArray(childRows) ? childRows[0] : undefined;
    if (!child || !child.parentSessionId) {
      return {
        action: "no_parent",
        childSessionId,
        parentSessionId: null,
        releasedTaskIds: [],
      };
    }

    // 分支/fork 会话也会写 parentSessionId，但不是子代理；只有真子代理才走完成回报链。
    if (
      !isSubagentSession({
        triggerSource: child.triggerSource ?? "",
        contextJson: child.contextJson ?? null,
      })
    ) {
      return {
        action: "no_parent",
        childSessionId,
        parentSessionId: null,
        releasedTaskIds: [],
      };
    }

    const parentSessionId = child.parentSessionId;
    const effectiveStatus = terminalStatus || child.status;
    const batchId = child.subagentBatchId ?? null;
    const announceMode: SubagentAnnounceMode =
      child.subagentAnnounceMode === "barrier" && batchId !== null
        ? "barrier"
        : "each";

    // 异常终态先做团队任务兜底释放（即使 barrier 尚未全员终态，也要立刻释放锁死的任务）。
    const releasedTaskIds = ABNORMAL_STATUS_SET.has(effectiveStatus)
      ? await this.releaseHeldTeamTasks(childSessionId)
      : [];

    if (announceMode === "barrier" && batchId !== null) {
      return this.handleBarrierTerminal({
        child,
        parentSessionId,
        batchId,
        effectiveStatus,
        explicitSummary: summary,
        releasedTaskIds,
      });
    }

    return this.handleEachTerminal({
      child,
      parentSessionId,
      batchId,
      effectiveStatus,
      explicitSummary: summary,
      releasedTaskIds,
    });
  }

  private async handleEachTerminal(input: {
    child: ChildSessionAnnounceRow;
    parentSessionId: string;
    batchId: string | null;
    effectiveStatus: string;
    explicitSummary?: string | null;
    releasedTaskIds: string[];
  }): Promise<SubagentAnnounceResult> {
    const claimedRaw = await this.dataSource.query(
      `UPDATE "agent_sessions"
          SET "subagentAnnouncedAt" = NOW()
        WHERE "id" = $1
          AND "subagentAnnouncedAt" IS NULL
       RETURNING "id", "subagentAnnouncedAt"::text AS "subagentAnnouncedAt"`,
      [input.child.id],
    );
    const claimed = extractReturningRows<ClaimedAnnounceRow>(claimedRaw);
    if (claimed.length === 0) {
      return {
        action: "already_announced",
        childSessionId: input.child.id,
        parentSessionId: input.parentSessionId,
        batchId: input.batchId,
        announceMode: "each",
        releasedTaskIds: input.releasedTaskIds,
      };
    }

    const message = formatSingleSubagentAnnounce({
      childSessionId: input.child.id,
      title: input.child.title,
      status: input.effectiveStatus,
      summary: input.explicitSummary ?? input.child.summary,
      errorMessage: input.child.errorMessage,
      durationMs: computeSessionDurationMs(
        input.child.startedAt,
        input.child.finishedAt,
        input.child.createdAt,
      ),
      releasedTaskIds: input.releasedTaskIds,
    });

    return this.deliverToParent({
      parentSessionId: input.parentSessionId,
      childSessionId: input.child.id,
      batchId: input.batchId,
      announceMode: "each",
      announcedCount: 1,
      message,
      releasedTaskIds: input.releasedTaskIds,
      claimedSessions: claimed,
    });
  }

  private async handleBarrierTerminal(input: {
    child: ChildSessionAnnounceRow;
    parentSessionId: string;
    batchId: string;
    effectiveStatus: string;
    explicitSummary?: string | null;
    releasedTaskIds: string[];
  }): Promise<SubagentAnnounceResult> {
    if (input.child.subagentAnnouncedAt != null) {
      return {
        action: "already_announced",
        childSessionId: input.child.id,
        parentSessionId: input.parentSessionId,
        batchId: input.batchId,
        announceMode: "barrier",
        releasedTaskIds: input.releasedTaskIds,
      };
    }

    const siblings = await this.loadBatchSiblings(
      input.parentSessionId,
      input.batchId,
    );
    const effectiveSiblings = this.overlayCurrentChild(
      siblings,
      input.child,
      input.effectiveStatus,
      input.explicitSummary,
    );
    const remaining = effectiveSiblings.filter(
      (s) => !TERMINAL_STATUS_SET.has(s.status),
    ).length;

    if (remaining > 0) {
      return {
        action: "waiting_barrier",
        childSessionId: input.child.id,
        parentSessionId: input.parentSessionId,
        batchId: input.batchId,
        announceMode: "barrier",
        remaining,
        releasedTaskIds: input.releasedTaskIds,
      };
    }

    // 跨副本原子认领整批：仅当同批无其他非终态兄弟且存在未回报行时置位 subagentAnnouncedAt。
    const claimedRaw = await this.dataSource.query(
      `UPDATE "agent_sessions"
          SET "subagentAnnouncedAt" = NOW()
        WHERE "parentSessionId" = $1
          AND "subagentBatchId" = $2
          AND "subagentAnnouncedAt" IS NULL
          AND NOT EXISTS (
            SELECT 1
              FROM "agent_sessions" AS "sibling"
             WHERE "sibling"."parentSessionId" = $1
               AND "sibling"."subagentBatchId" = $2
               AND "sibling"."id" <> $3
               AND "sibling"."status" NOT IN ('succeeded', 'failed', 'aborted', 'budget_exceeded')
          )
       RETURNING "id", "subagentAnnouncedAt"::text AS "subagentAnnouncedAt"`,
      [input.parentSessionId, input.batchId, input.child.id],
    );
    const claimed = extractReturningRows<ClaimedAnnounceRow>(claimedRaw);
    if (claimed.length === 0) {
      // 区分「其他副本已先认领」与「认领瞬间又派生了新兄弟」两种竞态。
      const latest = await this.loadBatchSiblings(
        input.parentSessionId,
        input.batchId,
      );
      const latestRemaining = this.overlayCurrentChild(
        latest,
        input.child,
        input.effectiveStatus,
        input.explicitSummary,
      ).filter((s) => !TERMINAL_STATUS_SET.has(s.status)).length;
      if (latestRemaining > 0) {
        return {
          action: "waiting_barrier",
          childSessionId: input.child.id,
          parentSessionId: input.parentSessionId,
          batchId: input.batchId,
          announceMode: "barrier",
          remaining: latestRemaining,
          releasedTaskIds: input.releasedTaskIds,
        };
      }
      return {
        action: "already_announced",
        childSessionId: input.child.id,
        parentSessionId: input.parentSessionId,
        batchId: input.batchId,
        announceMode: "barrier",
        releasedTaskIds: input.releasedTaskIds,
      };
    }

    const nowMs = Date.now();
    const members: SubagentBarrierMemberSummary[] = effectiveSiblings.map(
      (s) => ({
        sessionId: s.id,
        title: s.title,
        status: s.status,
        summary: s.summary,
        errorMessage: s.errorMessage,
        durationMs: computeSessionDurationMs(
          s.startedAt,
          s.finishedAt,
          s.createdAt,
          nowMs,
        ),
      }),
    );

    const message = formatBarrierSubagentAnnounce({
      batchId: input.batchId,
      members,
      releasedTaskIds: input.releasedTaskIds,
    });

    return this.deliverToParent({
      parentSessionId: input.parentSessionId,
      childSessionId: input.child.id,
      batchId: input.batchId,
      announceMode: "barrier",
      announcedCount: members.length,
      message,
      releasedTaskIds: input.releasedTaskIds,
      claimedSessions: claimed,
    });
  }

  private async loadBatchSiblings(
    parentSessionId: string,
    batchId: string,
  ): Promise<ChildSessionAnnounceRow[]> {
    const rows = (await this.dataSource.query(
      `SELECT "id",
              "parentSessionId",
              "subagentBatchId",
              "subagentAnnounceMode",
              "subagentAnnouncedAt",
              "status",
              "title",
              "summary",
              "errorMessage",
              "startedAt",
              "finishedAt",
              "createdAt"
         FROM "agent_sessions"
        WHERE "parentSessionId" = $1
          AND "subagentBatchId" = $2
        ORDER BY "createdAt" ASC, "id" ASC`,
      [parentSessionId, batchId],
    )) as ChildSessionAnnounceRow[];
    return Array.isArray(rows) ? rows : [];
  }

  private overlayCurrentChild(
    siblings: ChildSessionAnnounceRow[],
    child: ChildSessionAnnounceRow,
    effectiveStatus: string,
    explicitSummary?: string | null,
  ): ChildSessionAnnounceRow[] {
    let found = false;
    const merged = siblings.map((row) => {
      if (row.id !== child.id) return row;
      found = true;
      return {
        ...row,
        status: effectiveStatus,
        summary: explicitSummary ?? row.summary ?? child.summary,
      };
    });
    if (!found) {
      merged.push({
        ...child,
        status: effectiveStatus,
        summary: explicitSummary ?? child.summary,
      });
    }
    return merged;
  }

  private async deliverToParent(input: {
    parentSessionId: string;
    childSessionId: string;
    batchId: string | null;
    announceMode: SubagentAnnounceMode;
    announcedCount: number;
    message: string;
    releasedTaskIds: string[];
    claimedSessions: ClaimedAnnounceRow[];
  }): Promise<SubagentAnnounceResult> {
    const parentRows = (await this.dataSource.query(
      `SELECT "id", "status"
         FROM "agent_sessions"
        WHERE "id" = $1
        LIMIT 1`,
      [input.parentSessionId],
    )) as ParentStatusRow[];
    const parent = Array.isArray(parentRows) ? parentRows[0] : undefined;

    if (!parent || TERMINAL_STATUS_SET.has(parent.status)) {
      this.logger.log(
        `subagent announce recorded without wake (parent terminal or missing): ` +
          `parent=${input.parentSessionId} parentStatus=${parent?.status ?? "missing"} ` +
          `child=${input.childSessionId} mode=${input.announceMode} batch=${input.batchId ?? "none"}`,
      );
      return {
        action: "parent_terminal",
        childSessionId: input.childSessionId,
        parentSessionId: input.parentSessionId,
        batchId: input.batchId,
        announceMode: input.announceMode,
        announcedCount: input.announcedCount,
        releasedTaskIds: input.releasedTaskIds,
      };
    }

    const wakePort = this.resolveWakePort();
    if (!wakePort) {
      this.logger.warn(
        `subagent announce recorded but no SubagentParentWakePort registered: ` +
          `parent=${input.parentSessionId} child=${input.childSessionId}`,
      );
      return {
        action: "no_wake_port",
        childSessionId: input.childSessionId,
        parentSessionId: input.parentSessionId,
        batchId: input.batchId,
        announceMode: input.announceMode,
        announcedCount: input.announcedCount,
        releasedTaskIds: input.releasedTaskIds,
      };
    }

    const provenance: SubagentAnnounceProvenance = {
      kind: "inter_session",
      sourceTool: "subagent_announce",
      childSessionId: input.childSessionId,
      batchId: input.batchId,
    };

    let parentWakeAction = "woken";
    try {
      const wakeResult = await wakePort.steerOrResumeParent(
        input.parentSessionId,
        input.message,
        provenance,
      );
      if (
        wakeResult &&
        typeof wakeResult === "object" &&
        typeof wakeResult.action === "string"
      ) {
        parentWakeAction = wakeResult.action;
      }
    } catch (err: unknown) {
      parentWakeAction = "wake_error";
      this.logger.warn(
        `subagent parent wake failed (bypass): parent=${input.parentSessionId} ` +
          `child=${input.childSessionId} mode=${input.announceMode} — ${
            err instanceof Error ? err.message : String(err)
          }`,
      );
      await this.rollbackAnnounceClaim(input.claimedSessions);
    }

    this.logger.log(
      `subagent announced to parent: parent=${input.parentSessionId} ` +
        `child=${input.childSessionId} mode=${input.announceMode} ` +
        `batch=${input.batchId ?? "none"} count=${input.announcedCount} wake=${parentWakeAction}`,
    );

    return {
      action:
        input.announceMode === "barrier"
          ? "announced_barrier"
          : "announced_each",
      childSessionId: input.childSessionId,
      parentSessionId: input.parentSessionId,
      batchId: input.batchId,
      announceMode: input.announceMode,
      announcedCount: input.announcedCount,
      releasedTaskIds: input.releasedTaskIds,
      parentWakeAction,
    };
  }

  /**
   * 唤醒失败补偿：仅当行上的 subagentAnnouncedAt 仍等于本次占坑写入的精确时间戳时置回 NULL，
   * 避免误清其它副本后来写入的新占坑。
   */
  private async rollbackAnnounceClaim(
    claimed: ClaimedAnnounceRow[],
  ): Promise<void> {
    for (const row of claimed) {
      if (!row?.id || row.subagentAnnouncedAt == null) continue;
      try {
        await this.dataSource.query(
          `UPDATE "agent_sessions"
              SET "subagentAnnouncedAt" = NULL
            WHERE "id" = $1
              AND "subagentAnnouncedAt" = $2::timestamptz
         RETURNING "id"`,
          [row.id, row.subagentAnnouncedAt],
        );
      } catch (err: unknown) {
        this.logger.warn(
          `subagent announce claim rollback failed (bypass): session=${row.id} — ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
    }
  }

  private resolveWakePort(): SubagentParentWakePort | null {
    if (this.parentWakePort) return this.parentWakePort;
    if (!this.stream) return null;
    const stream = this.stream;
    return {
      steerOrResumeParent: async (parentId, message, provenance) => {
        // clientMessageId 须严格匹配 [A-Za-z0-9_-]{1,64}（client-message-id.ts）。
        const clientMessageId = provenance.batchId
          ? `sub_b_${provenance.batchId}`
          : `sub_c_${provenance.childSessionId}`;
        const actor = provenance.batchId
          ? `subagent_announce:batch:${provenance.batchId}`
          : `subagent_announce:${provenance.childSessionId}`;
        return stream.sendMessageAndResume(parentId, {
          content: message,
          mode: "followup",
          actor,
          viewer: undefined,
          clientMessageId,
        });
      },
    };
  }
}
