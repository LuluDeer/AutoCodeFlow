/**
 * 会话事件流的「流内鉴权复核」（R79-H）。
 *
 * SSE 是长连接：`streamSession` 只在建流时做一次归属校验（`assertAgentSessionAccess`）。
 * 连接存活期间权限被撤销、会话被删除、或会话已进入终态后，订阅若不复核仍会继续
 * 向旧主体推送事件。本文件承载**判据 + 复核状态机**（何时复核、结论如何归类、
 * 用哪个错误码、连续查询失败如何计数），服务里只保留薄接线 —— 判据可用注入时钟
 * 直接断言。
 *
 * 错误码一律复用既有错误目录（不新增目录项）：
 *  · 权限失效 / 会话已删 ⇒ `AGENT_SESSION_NOT_FOUND`（与 assertAgentSessionAccess
 *    的「无权访问与不存在同形」口径逐字一致，不泄露会话存在性）；
 *  · 复核连续失败达到阈值（无法确认权限）⇒ `DEPENDENCY_UNAVAILABLE`（503）。
 */
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { assertAgentSessionAccess } from "./agent-session-ownership";

/** 复核周期默认值（毫秒）。配置 `agent.streamAuthRecheckMs` 优先，缺省/非法回落本值。 */
export const DEFAULT_STREAM_AUTH_RECHECK_MS = 30_000;
/** 复核周期下限：配置写得再小也按 1s 走，避免每个心跳 tick 都打一次库。 */
export const MIN_STREAM_AUTH_RECHECK_MS = 1_000;
/**
 * 复核连续失败（查询本身报错）上限：达到后按「无法确认权限」收流并下发 error 帧。
 * 单次失败 fail-open（不因一次 DB 抖动掐断健康流）；任一次成功复核即清零计数。
 */
export const STREAM_AUTH_RECHECK_MAX_FAILURES = 5;

/** 复核结论：继续 / 权限失效（收流 + error 帧）/ 会话已终态（自然收尾，不发 error 帧）。 */
export type StreamAuthRecheckOutcome = "continue" | "revoked" | "terminal";

/** 流内复核可用的两种收敛错误码（均为既有错误目录里的码）。 */
export const STREAM_AUTH_REVOKED_ERROR_CODE = "AGENT_SESSION_NOT_FOUND";
export const STREAM_AUTH_UNAVAILABLE_ERROR_CODE = "DEPENDENCY_UNAVAILABLE";

/** 终态状态集（与 service 的 TERMINAL_STATUSES 共用同一份定义，避免两处漂移）。 */
export const STREAM_TERMINAL_STATUSES: readonly string[] = [
  "succeeded",
  "failed",
  "aborted",
  "budget_exceeded",
];

/** 配置值归一：缺省/非法回落默认；低于下限夹到下限。 */
export function resolveStreamAuthRecheckMs(configured: unknown): number {
  const value = Number(configured);
  if (!Number.isFinite(value) || value <= 0) {
    return DEFAULT_STREAM_AUTH_RECHECK_MS;
  }
  return Math.max(MIN_STREAM_AUTH_RECHECK_MS, Math.trunc(value));
}

/**
 * 到点判定（注入时钟）：距上次复核 ≥ 周期才复核。
 * 时钟/周期异常一律不复核（宁可漏一次，也不因坏时钟把健康流收掉）。
 */
export function isStreamAuthRecheckDue(
  lastCheckedAt: number,
  now: number,
  intervalMs: number,
): boolean {
  if (!Number.isFinite(lastCheckedAt) || !Number.isFinite(now)) return false;
  if (!Number.isFinite(intervalMs) || intervalMs <= 0) return false;
  return now - lastCheckedAt >= intervalMs;
}

/**
 * 结论归类：不可见（归属不再命中 / 会话已删）⇒ revoked；
 * 可见但会话已终态 ⇒ terminal；其余 continue。
 */
export function classifyStreamAuthOutcome(input: {
  accessible: boolean;
  status?: string | null;
}): StreamAuthRecheckOutcome {
  if (!input.accessible) return "revoked";
  const status = typeof input.status === "string" ? input.status : "";
  if (STREAM_TERMINAL_STATUSES.includes(status)) return "terminal";
  return "continue";
}

/** 复核结论落地时的 error 帧载荷（errorCode + 可展示文案）；自然收尾时为 null。 */
export interface StreamAuthRecheckError {
  errorCode: string;
  message: string;
}

/** 复核所需的最小会话投影（AgentSession 结构兼容）。 */
export interface StreamAuthRecheckTarget {
  id: string;
  createdBy?: string | null;
  assignedToUserId?: number | string | null;
  status?: string | null;
}

export interface StreamAuthRecheckOptions {
  sessionId: string;
  viewer: AuthUser | null | undefined;
  /** 原始配置值（未归一）；合法正数生效，缺省/非法回落默认周期。 */
  configuredMs?: unknown;
  /** 只读一次会话（与建流同一仓储方法，不另写归属逻辑）。 */
  findById: (sessionId: string) => Promise<StreamAuthRecheckTarget | null>;
  /** 复核查询失败时的告警出口（可选）。 */
  onWarn?: (message: string) => void;
  /** 结论落地（revoked / terminal / 连续失败到阈值）时回调一次，用于唤醒 SSE 循环。 */
  onEnd: (error: StreamAuthRecheckError | null) => void;
  /** 注入时钟（缺省 Date.now）。 */
  now?: () => number;
}

/**
 * 流内鉴权复核状态机：`tick()` 由心跳定时器驱动（不新增定时器）。
 * 同一时刻至多一次在飞复核；一旦收尾（ended）就不再查库。
 */
export class StreamAuthRecheck {
  readonly intervalMs: number;
  private readonly now: () => number;
  private lastCheckedAt: number;
  private inFlight = false;
  private failures = 0;
  /** 是否已收尾（权限失效 / 会话终态 / 连续失败到阈值）。 */
  ended = false;
  /** 收尾时要下发的 error 帧字段；自然收尾（终态）为 null。 */
  error: StreamAuthRecheckError | null = null;

  constructor(private readonly opts: StreamAuthRecheckOptions) {
    this.intervalMs = resolveStreamAuthRecheckMs(opts.configuredMs);
    this.now = opts.now ?? (() => Date.now());
    this.lastCheckedAt = this.now();
  }

  /** 心跳 tick 调用：到点、未在飞、未收尾时才真正复核。 */
  tick(): void {
    const now = this.now();
    if (this.ended || this.inFlight) return;
    if (!isStreamAuthRecheckDue(this.lastCheckedAt, now, this.intervalMs)) {
      return;
    }
    this.lastCheckedAt = now;
    this.inFlight = true;
    void this.run().finally(() => {
      this.inFlight = false;
    });
  }

  private async run(): Promise<void> {
    let fresh: StreamAuthRecheckTarget | null;
    try {
      fresh = await this.opts.findById(this.opts.sessionId);
    } catch (err: unknown) {
      // 查询本身失败：fail-open + 计数，连续失败到阈值才收流（不因一次抖动掐断健康流）。
      this.failures += 1;
      this.opts.onWarn?.(
        `agent 事件流鉴权复核查询失败: session=${this.opts.sessionId} — ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      if (this.failures < STREAM_AUTH_RECHECK_MAX_FAILURES) return;
      this.finish({
        errorCode: STREAM_AUTH_UNAVAILABLE_ERROR_CODE,
        message: "无法确认会话访问权限，事件流已结束",
      });
      return;
    }
    if (!fresh) {
      this.finish({
        errorCode: STREAM_AUTH_REVOKED_ERROR_CODE,
        message: "会话访问权限已失效",
      });
      return;
    }
    let accessible = true;
    try {
      assertAgentSessionAccess(this.opts.viewer, fresh);
    } catch {
      accessible = false;
    }
    // 任一次成功复核清零连续失败计数。
    this.failures = 0;
    const outcome = classifyStreamAuthOutcome({
      accessible,
      status: fresh.status,
    });
    if (outcome === "continue") return;
    if (outcome === "terminal") {
      this.finish(null);
      return;
    }
    this.finish({
      errorCode: STREAM_AUTH_REVOKED_ERROR_CODE,
      message: "会话访问权限已失效",
    });
  }

  private finish(error: StreamAuthRecheckError | null): void {
    if (this.ended) return;
    this.ended = true;
    this.error = error;
    this.opts.onEnd(error);
  }
}

/** 薄工厂（服务侧只导入这一个名字）。 */
export function createStreamAuthRecheck(
  opts: StreamAuthRecheckOptions,
): StreamAuthRecheck {
  return new StreamAuthRecheck(opts);
}
