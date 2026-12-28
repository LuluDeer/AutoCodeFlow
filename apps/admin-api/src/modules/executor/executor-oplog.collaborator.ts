import { Injectable, Logger } from "@nestjs/common";
import axios from "axios";
import {
  assertAndPinExecutorUrl,
  pinnedAxiosConfig,
} from "../../common/utils/safe-http.util";
import { Executor, ExecutorStatus } from "./entities/executor.entity";
import { ExecutorService } from "./executor.service";
import type {
  ExecutorOplogErrorCode,
  ExecutorOplogResponseDto,
} from "./dto/executor-oplog-response.dto";
export { ExecutorOplogResponseDto } from "./dto/executor-oplog-response.dto";

const DEFAULT_OPLOG_TAIL = 200;
const MAX_OPLOG_TAIL = 2000;
const OPLOG_CACHE_TTL_MS = 30_000;
const OPLOG_CACHE_MAX_ENTRIES = 500;
const OPLOG_HTTP_TIMEOUT_MS = 10_000;

interface OplogCacheEntry {
  data: ExecutorOplogResponseDto;
  expiresAt: number;
}

export interface FetchOplogOptions {
  tail?: number | string | null;
  refresh?: boolean | string | null;
}

function clampTail(raw: number | string | null | undefined): number {
  if (raw === undefined || raw === null || raw === "") {
    return DEFAULT_OPLOG_TAIL;
  }
  const parsed =
    typeof raw === "number" ? raw : Number.parseInt(String(raw), 10);
  if (!Number.isFinite(parsed) || Number.isNaN(parsed)) {
    return DEFAULT_OPLOG_TAIL;
  }
  return Math.min(Math.max(Math.floor(parsed), 1), MAX_OPLOG_TAIL);
}

function shouldForceRefresh(raw: boolean | string | null | undefined): boolean {
  if (raw === true) return true;
  if (typeof raw === "string") {
    const v = raw.trim().toLowerCase();
    return v === "1" || v === "true" || v === "yes";
  }
  return false;
}

function isUnauthorizedResponseError(err: unknown): boolean {
  const status = (err as { response?: { status?: unknown } })?.response?.status;
  return status === 401;
}

function formatOldestLogAt(
  value: Date | string | null | undefined,
): string | null {
  if (!value) return null;
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString();
  }
  if (typeof value === "string") {
    const ms = Date.parse(value);
    return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
  }
  return null;
}

/**
 * Wave 41 Slice F (F-1): Proxy collaborator for `GET /executors/:id/oplog`.
 *
 * - Proxies `GET /api/oplog?tail=N` to push-mode online executors using the
 *   existing SSRF-pinned HTTP client + per-executor token auth (with 1x 401
 *   re-issue retry, matching `reloadConfig`).
 * - Maintains an in-memory 30s TTL cache per `(executorId, tail)` with
 *   `refresh=1` bypass.
 * - Returns graceful structured error payloads (never echoing raw axios errors)
 *   when the target executor is offline, pull-only, or unreachable.
 */
@Injectable()
export class ExecutorOplogCollaborator {
  private readonly logger = new Logger(ExecutorOplogCollaborator.name);
  private readonly cache = new Map<string, OplogCacheEntry>();

  constructor(private readonly svc: ExecutorService) {}

  clearCacheForTest(): void {
    this.cache.clear();
  }

  private buildErrorResult(
    executor: Pick<Executor, "logRetentionDays" | "oldestLogAt">,
    errorCode: ExecutorOplogErrorCode,
    errorMessage: string,
  ): ExecutorOplogResponseDto {
    return {
      ok: false,
      lines: [],
      totalBuffered: 0,
      logRetentionDays: executor.logRetentionDays ?? null,
      oldestLogAt: formatOldestLogAt(executor.oldestLogAt),
      collectedAt: new Date().toISOString(),
      cached: false,
      errorCode,
      errorMessage,
    };
  }

  private readCache(
    key: string,
    nowMs: number,
  ): ExecutorOplogResponseDto | null {
    const entry = this.cache.get(key);
    if (!entry) return null;
    if (nowMs >= entry.expiresAt) {
      this.cache.delete(key);
      return null;
    }
    return { ...entry.data, cached: true };
  }

  private writeCache(
    key: string,
    data: ExecutorOplogResponseDto,
    nowMs: number,
  ): void {
    if (this.cache.size >= OPLOG_CACHE_MAX_ENTRIES && !this.cache.has(key)) {
      for (const [k, v] of this.cache.entries()) {
        if (nowMs >= v.expiresAt) this.cache.delete(k);
      }
      if (this.cache.size >= OPLOG_CACHE_MAX_ENTRIES) {
        const oldestKey = this.cache.keys().next().value;
        if (oldestKey !== undefined) this.cache.delete(oldestKey);
      }
    }
    this.cache.set(key, {
      data: { ...data, cached: false },
      expiresAt: nowMs + OPLOG_CACHE_TTL_MS,
    });
  }

  async fetchOplog(
    id: string,
    opts: FetchOplogOptions = {},
  ): Promise<ExecutorOplogResponseDto> {
    const executor = await this.svc.findOne(id);
    const tail = clampTail(opts.tail);
    const forceRefresh = shouldForceRefresh(opts.refresh);
    const cacheKey = `${executor.id}:${tail}`;
    const nowMs = Date.now();

    if (!forceRefresh) {
      const hit = this.readCache(cacheKey, nowMs);
      if (hit) return hit;
    }

    if (executor.status !== ExecutorStatus.ONLINE) {
      return this.buildErrorResult(
        executor,
        "OFFLINE",
        "Executor is currently offline; live ops logs cannot be streamed.",
      );
    }

    if (executor.dispatchMode === "pull") {
      return this.buildErrorResult(
        executor,
        "PULL_ONLY",
        "Pull-mode executors do not accept inbound HTTP requests from admin-api; inspect logs directly on the executor host.",
      );
    }

    const url = this.svc.getExecutorUrl(
      executor.address,
      `api/oplog?tail=${tail}`,
    );

    let pinCfg: ReturnType<typeof pinnedAxiosConfig>;
    try {
      const pinned = await assertAndPinExecutorUrl(url);
      pinCfg = pinnedAxiosConfig(pinned);
    } catch {
      this.logger.warn(
        `Oplog request blocked by executor egress guard for executor ${executor.id}`,
      );
      return this.buildErrorResult(
        executor,
        "UNREACHABLE",
        "Executor address is blocked by network egress policy.",
      );
    }

    const issued = await this.svc.issueToken({
      address: executor.address,
      appName: executor.appName,
      startupId: executor.executorStartupId ?? null,
      deviceFingerprint: executor.deviceFingerprint,
    });

    let rawData: unknown;
    try {
      const resp = await axios.get(url, {
        headers: { Authorization: `Bearer ${issued.token}` },
        timeout: OPLOG_HTTP_TIMEOUT_MS,
        maxRedirects: 0,
        ...pinCfg,
      });
      rawData = resp.data;
    } catch (firstErr) {
      if (!isUnauthorizedResponseError(firstErr)) {
        this.logger.warn(
          `Failed to fetch ops logs from executor ${executor.id} (${executor.address})`,
        );
        return this.buildErrorResult(
          executor,
          "UNREACHABLE",
          "Unable to reach executor /api/oplog endpoint (unreachable, timed out, or executor version does not support live ops logs).",
        );
      }

      // Single 401 token re-issue retry (same posture as reloadConfig).
      const retry = await this.svc.issueToken({
        address: executor.address,
        appName: executor.appName,
        startupId: executor.executorStartupId ?? null,
        deviceFingerprint: executor.deviceFingerprint,
      });
      try {
        const resp = await axios.get(url, {
          headers: { Authorization: `Bearer ${retry.token}` },
          timeout: OPLOG_HTTP_TIMEOUT_MS,
          maxRedirects: 0,
          ...pinCfg,
        });
        rawData = resp.data;
      } catch (retryErr) {
        if (isUnauthorizedResponseError(retryErr)) {
          return this.buildErrorResult(
            executor,
            "UNAUTHORIZED",
            "Executor rejected authentication token; wait for the next heartbeat or rotate the executor token.",
          );
        }
        return this.buildErrorResult(
          executor,
          "UNREACHABLE",
          "Unable to reach executor /api/oplog endpoint after authentication retry.",
        );
      }
    }

    const payload = rawData as Record<string, unknown> | null | undefined;
    if (!payload || !Array.isArray(payload.lines)) {
      return this.buildErrorResult(
        executor,
        "INVALID_RESPONSE",
        "Executor returned an unexpected response payload for /api/oplog.",
      );
    }

    const lines = payload.lines
      .slice(-tail)
      .map((item) => (typeof item === "string" ? item : String(item ?? "")));
    const totalBuffered =
      typeof payload.totalBuffered === "number" &&
      Number.isFinite(payload.totalBuffered) &&
      payload.totalBuffered >= 0
        ? Math.floor(payload.totalBuffered)
        : lines.length;
    const logRetentionDays =
      typeof payload.logRetentionDays === "number" &&
      Number.isInteger(payload.logRetentionDays) &&
      payload.logRetentionDays > 0
        ? payload.logRetentionDays
        : (executor.logRetentionDays ?? null);
    const oldestLogAt =
      payload.oldestLogAt === undefined
        ? formatOldestLogAt(executor.oldestLogAt)
        : formatOldestLogAt(payload.oldestLogAt as string | null);
    const collectedAt =
      formatOldestLogAt(payload.collectedAt as string | null | undefined) ??
      new Date().toISOString();

    const result: ExecutorOplogResponseDto = {
      ok: true,
      lines,
      totalBuffered,
      logRetentionDays,
      oldestLogAt,
      collectedAt,
      cached: false,
    };

    this.writeCache(cacheKey, result, Date.now());
    return result;
  }
}
