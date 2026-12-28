import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
  Optional,
} from "@nestjs/common";
import { monitorEventLoopDelay } from "node:perf_hooks";
import {
  EVENT_LOOP_DEGRADED_THRESHOLD_MS,
  EVENT_LOOP_PROBE_INTERVAL_MS,
  EVENT_LOOP_RESOLUTION_MS,
  EVENT_LOOP_STALL_THRESHOLD_MS,
  EVENT_LOOP_STALL_WINDOW_MS,
  type EventLoopMemorySnapshot,
  type EventLoopSnapshot,
  type EventLoopStatus,
} from "./runtime-ops.types";

/** 最小直方图接口（兼容 Node `IntervalHistogram` 与单测确定性替身）。 */
export interface EventLoopHistogramLike {
  enable(): boolean;
  disable(): boolean;
  reset(): void;
  percentile(percentile: number): number;
  readonly min: number;
  readonly max: number;
  readonly mean: number;
  readonly count: number;
}

export interface EventLoopWatchdogOptions {
  resolutionMs?: number;
  probeIntervalMs?: number;
  degradedThresholdMs?: number;
  stallThresholdMs?: number;
  stallWindowMs?: number;
  histogramFactory?: (resolutionMs: number) => EventLoopHistogramLike;
  clock?: () => Date;
  hrtimeNs?: () => bigint;
  memoryUsage?: () => NodeJS.MemoryUsage;
  uptimeSec?: () => number;
}

const MAX_RECENT_STALL_EVENTS = 256;
const NS_PER_MS = 1_000_000;
const BYTES_PER_MB = 1024 * 1024;
/** Node 空直方图下 `min` 可能返回 INT64_MAX（~9.22e18 ns），超过 1 天的单次样本视作哨兵值。 */
const MAX_PLAUSIBLE_LAG_NS = 24 * 60 * 60 * 1_000_000_000;

function round2(value: number): number {
  if (!Number.isFinite(value) || value < 0) return 0;
  return Math.round(value * 100) / 100;
}

function nsToMs(ns: number, sampleCount: number): number {
  if (sampleCount <= 0) return 0;
  if (!Number.isFinite(ns) || ns < 0 || ns > MAX_PLAUSIBLE_LAG_NS) return 0;
  return round2(ns / NS_PER_MS);
}

/**
 * 实时事件循环卡顿监控与运行时遥测服务。
 *
 * 使用 Node.js 内置 `perf_hooks.monitorEventLoopDelay({ resolution: 20 })` 采集
 * 事件循环调度延迟分布（P50/P95/P99/Max），并结合低开销 `.unref()` 漂移探针
 * 记录滚动卡顿次数（>250ms）。`OnModuleDestroy` 中严格清理计时器并停用直方图，
 * 避免句柄泄漏阻塞优雅停机。
 */
@Injectable()
export class EventLoopWatchdogService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(EventLoopWatchdogService.name);
  private readonly resolutionMs: number;
  private readonly probeIntervalMs: number;
  private readonly degradedThresholdMs: number;
  private readonly stallThresholdMs: number;
  private readonly stallWindowMs: number;
  private readonly histogramFactory: (
    resolutionMs: number,
  ) => EventLoopHistogramLike;
  private readonly clock: () => Date;
  private readonly hrtimeNs: () => bigint;
  private readonly readMemoryUsage: () => NodeJS.MemoryUsage;
  private readonly readUptimeSec: () => number;

  private histogram: EventLoopHistogramLike | null = null;
  private monitorActive = false;
  private probeTimer: ReturnType<typeof setInterval> | null = null;
  private lastProbeNs: bigint | null = null;
  private lastObservedHistMaxNs = 0;

  private windowStartedAt: string;
  private stallCount = 0;
  private recentStallTimestamps: number[] = [];
  private lastStallAt: string | null = null;
  private lastStallMs: number | null = null;

  constructor(@Optional() options?: EventLoopWatchdogOptions) {
    this.resolutionMs = options?.resolutionMs ?? EVENT_LOOP_RESOLUTION_MS;
    this.probeIntervalMs =
      options?.probeIntervalMs ?? EVENT_LOOP_PROBE_INTERVAL_MS;
    this.degradedThresholdMs =
      options?.degradedThresholdMs ?? EVENT_LOOP_DEGRADED_THRESHOLD_MS;
    this.stallThresholdMs =
      options?.stallThresholdMs ?? EVENT_LOOP_STALL_THRESHOLD_MS;
    this.stallWindowMs = options?.stallWindowMs ?? EVENT_LOOP_STALL_WINDOW_MS;
    this.histogramFactory =
      options?.histogramFactory ??
      ((resolution) => monitorEventLoopDelay({ resolution }));
    this.clock = options?.clock ?? (() => new Date());
    this.hrtimeNs = options?.hrtimeNs ?? (() => process.hrtime.bigint());
    this.readMemoryUsage =
      options?.memoryUsage ?? (() => process.memoryUsage());
    this.readUptimeSec = options?.uptimeSec ?? (() => process.uptime());
    this.windowStartedAt = this.clock().toISOString();
  }

  onModuleInit(): void {
    if (this.monitorActive) return;

    this.histogram = this.histogramFactory(this.resolutionMs);
    this.histogram.enable();
    this.monitorActive = true;
    this.windowStartedAt = this.clock().toISOString();
    this.lastProbeNs = this.hrtimeNs();
    this.lastObservedHistMaxNs = 0;

    if (this.probeIntervalMs > 0) {
      const timer = setInterval(() => {
        this.runProbeTick();
      }, this.probeIntervalMs);
      // 严禁阻止进程正常退出或挂住单测事件循环
      if (typeof timer.unref === "function") {
        timer.unref();
      }
      this.probeTimer = timer;
    }
  }

  onModuleDestroy(): void {
    if (this.probeTimer) {
      clearInterval(this.probeTimer);
      this.probeTimer = null;
    }
    if (this.histogram) {
      try {
        this.histogram.disable();
      } catch (err) {
        this.logger.warn(
          `停用事件循环直方图失败：${err instanceof Error ? err.message : String(err)}`,
        );
      }
      this.histogram = null;
    }
    this.monitorActive = false;
    this.lastProbeNs = null;
  }

  /**
   * 探针单次心跳（同时供单测直接驱动以确定性验证卡顿判定）。
   */
  runProbeTick(): void {
    const nowNs = this.hrtimeNs();
    const expectedIntervalNs = BigInt(this.probeIntervalMs) * BigInt(NS_PER_MS);
    if (this.lastProbeNs !== null) {
      const elapsedNs = nowNs - this.lastProbeNs;
      const driftNs = elapsedNs - expectedIntervalNs;
      const driftMs = driftNs > 0n ? Number(driftNs) / NS_PER_MS : 0;
      if (driftMs > this.stallThresholdMs) {
        this.recordStall(driftMs);
      }
    }
    this.lastProbeNs = nowNs;
    this.syncHistogramMaxStall();
    this.pruneRecentStalls(this.clock().getTime());
  }

  /**
   * 获取当前事件循环延迟分布、卡顿告警与内存/运行时快照。
   */
  getSnapshot(): EventLoopSnapshot {
    const now = this.clock();
    const nowMs = now.getTime();
    this.syncHistogramMaxStall();
    this.pruneRecentStalls(nowMs);

    const hist = this.histogram;
    const sampleCount =
      hist && Number.isFinite(hist.count) && hist.count > 0 ? hist.count : 0;

    const p50Ms = hist ? nsToMs(hist.percentile(50), sampleCount) : 0;
    const p95Ms = hist ? nsToMs(hist.percentile(95), sampleCount) : 0;
    const p99Ms = hist ? nsToMs(hist.percentile(99), sampleCount) : 0;
    const histMaxMs = hist ? nsToMs(hist.max, sampleCount) : 0;
    const maxMs = round2(Math.max(histMaxMs, this.lastStallMs ?? 0));
    const meanMs = hist ? nsToMs(hist.mean, sampleCount) : 0;
    const minMs = hist ? nsToMs(hist.min, sampleCount) : 0;

    const recentStallCount = this.recentStallTimestamps.length;
    const status = this.classifyStatus({
      p95Ms,
      p99Ms,
      maxMs,
      recentStallCount,
    });
    const memory = this.captureMemory();
    const warnings = this.buildWarnings({
      status,
      p95Ms,
      p99Ms,
      maxMs,
      recentStallCount,
      memory,
    });

    return {
      capturedAt: now.toISOString(),
      windowStartedAt: this.windowStartedAt,
      status,
      monitorActive: this.monitorActive,
      resolutionMs: this.resolutionMs,
      degradedThresholdMs: this.degradedThresholdMs,
      stallThresholdMs: this.stallThresholdMs,
      p50Ms,
      p95Ms,
      p99Ms,
      maxMs,
      meanMs,
      minMs,
      sampleCount,
      stallCount: this.stallCount,
      recentStallCount,
      lastStallAt: this.lastStallAt,
      lastStallMs: this.lastStallMs,
      warnings,
      memory,
      uptimeSec: Math.max(0, Math.floor(this.readUptimeSec())),
      nodeVersion: process.version,
      pid: process.pid,
    };
  }

  /**
   * 按需重置统计窗口与直方图计数，并返回重置后的最新快照。
   */
  reset(): EventLoopSnapshot {
    if (this.histogram) {
      this.histogram.reset();
    }
    this.stallCount = 0;
    this.recentStallTimestamps = [];
    this.lastStallAt = null;
    this.lastStallMs = null;
    this.lastObservedHistMaxNs = 0;
    this.lastProbeNs = this.hrtimeNs();
    this.windowStartedAt = this.clock().toISOString();
    return this.getSnapshot();
  }

  private syncHistogramMaxStall(): void {
    const hist = this.histogram;
    if (!hist || hist.count <= 0) return;
    const histMaxNs = hist.max;
    if (
      !Number.isFinite(histMaxNs) ||
      histMaxNs <= 0 ||
      histMaxNs > MAX_PLAUSIBLE_LAG_NS
    ) {
      return;
    }
    const histMaxMs = histMaxNs / NS_PER_MS;
    if (
      histMaxMs > this.stallThresholdMs &&
      histMaxNs > this.lastObservedHistMaxNs
    ) {
      this.lastObservedHistMaxNs = histMaxNs;
      // 仅在探针尚未记录同次或更高卡顿时补记，避免单次卡顿被重复记两次
      const nowMs = this.clock().getTime();
      const lastRecordedTs =
        this.recentStallTimestamps[this.recentStallTimestamps.length - 1];
      const recentlyRecordedByProbe =
        lastRecordedTs !== undefined &&
        nowMs - lastRecordedTs <= this.probeIntervalMs * 2 &&
        (this.lastStallMs ?? 0) >= round2(histMaxMs) * 0.8;
      if (!recentlyRecordedByProbe) {
        this.recordStall(histMaxMs);
      } else {
        this.lastStallMs = round2(Math.max(this.lastStallMs ?? 0, histMaxMs));
      }
    }
  }

  private recordStall(lagMs: number): void {
    const now = this.clock();
    const rounded = round2(lagMs);
    this.stallCount += 1;
    this.lastStallAt = now.toISOString();
    this.lastStallMs = rounded;
    this.recentStallTimestamps.push(now.getTime());
    if (this.recentStallTimestamps.length > MAX_RECENT_STALL_EVENTS) {
      this.recentStallTimestamps.splice(
        0,
        this.recentStallTimestamps.length - MAX_RECENT_STALL_EVENTS,
      );
    }
    this.logger.warn(
      `检测到事件循环卡顿：lag=${rounded}ms（阈值 ${this.stallThresholdMs}ms，累计 ${this.stallCount} 次）`,
    );
  }

  private pruneRecentStalls(nowMs: number): void {
    const cutoff = nowMs - this.stallWindowMs;
    if (this.recentStallTimestamps.length === 0) return;
    this.recentStallTimestamps = this.recentStallTimestamps.filter(
      (ts) => ts >= cutoff,
    );
  }

  private classifyStatus(metrics: {
    p95Ms: number;
    p99Ms: number;
    maxMs: number;
    recentStallCount: number;
  }): EventLoopStatus {
    if (
      metrics.p99Ms > this.stallThresholdMs ||
      metrics.maxMs > this.stallThresholdMs ||
      metrics.recentStallCount > 0
    ) {
      return "stalled";
    }
    if (
      metrics.p99Ms > this.degradedThresholdMs ||
      metrics.p95Ms > this.degradedThresholdMs
    ) {
      return "degraded";
    }
    return "healthy";
  }

  private captureMemory(): EventLoopMemorySnapshot {
    const mem = this.readMemoryUsage();
    return {
      heapUsedMb: round2(mem.heapUsed / BYTES_PER_MB),
      heapTotalMb: round2(mem.heapTotal / BYTES_PER_MB),
      rssMb: round2(mem.rss / BYTES_PER_MB),
      externalMb: round2(mem.external / BYTES_PER_MB),
    };
  }

  private buildWarnings(input: {
    status: EventLoopStatus;
    p95Ms: number;
    p99Ms: number;
    maxMs: number;
    recentStallCount: number;
    memory: EventLoopMemorySnapshot;
  }): string[] {
    const warnings: string[] = [];
    if (!this.monitorActive) {
      warnings.push("事件循环采样器尚未初始化，当前返回空基准值。");
    }
    if (input.status === "stalled") {
      warnings.push(
        `检测到事件循环卡顿（峰值 ${input.maxMs}ms，P99 ${input.p99Ms}ms，近 15 分钟卡顿 ${input.recentStallCount} 次），请排查同步 JSON 序列化、重正则或阻塞 I/O。`,
      );
    } else if (input.status === "degraded") {
      warnings.push(
        `事件循环延迟升高（P95 ${input.p95Ms}ms，P99 ${input.p99Ms}ms），建议关注当前并发负载与大响应体处理。`,
      );
    }
    if (
      input.memory.heapTotalMb > 0 &&
      input.memory.heapUsedMb / input.memory.heapTotalMb >= 0.9 &&
      input.memory.heapUsedMb >= 256
    ) {
      warnings.push(
        `V8 堆内存使用率偏高（${input.memory.heapUsedMb}MB / ${input.memory.heapTotalMb}MB），请关注潜在内存压力。`,
      );
    }
    return warnings;
  }
}
