import { Injectable, Logger, Optional } from "@nestjs/common";
import { Cron } from "@nestjs/schedule";
import { InjectRepository } from "@nestjs/typeorm";
import { type Repository } from "typeorm";

import { LeaderGateService } from "../../common/leader-gate/leader-gate.service";
import { RedisLockService } from "../../common/services/redis-lock.service";
import { guardedCron } from "../../common/utils/cron-guard.util";
import { RuntimeSecretScrubber } from "../../common/utils/runtime-secret-scrubber.util";
import { UserNotificationService } from "../user-notification/user-notification.service";
import { CredentialRefreshService } from "./credential-refresh.service";
import { UserCredential } from "./entities/user-credential.entity";

/** 主动保活提前窗口：距过期 ≤ 15 分钟的活跃 OAuth 凭据自动触发续期。 */
export const CREDENTIAL_KEEP_ALIVE_WINDOW_MS = 15 * 60 * 1000;

/** 不可自动续期凭据的临期预警提前窗口（默认 24 小时）。 */
export const CREDENTIAL_EXPIRY_WARNING_WINDOW_MS = 24 * 60 * 60 * 1000;

/** 同一凭据 + 同一告警类型 + 同一版本号的防重复告警窗口（默认 6 小时）。 */
export const CREDENTIAL_ALERT_DEDUP_WINDOW_MS = 6 * 60 * 60 * 1000;

/** 单次巡检最多扫描的行数（防止无界全表扇出）。 */
const SWEEP_BATCH_LIMIT = 200;

/** 进程内去重表的容量上限（满载时按过期项优先淘汰）。 */
const MAX_LOCAL_DEDUP_ENTRIES = 5_000;

/** 站内通知类型常量（长度 ≤ 64）。 */
export const CREDENTIAL_REFRESH_FAILED_NOTIFICATION_KIND =
  "credential.refresh.failed";
export const CREDENTIAL_EXPIRING_SOON_NOTIFICATION_KIND =
  "credential.expiring_soon";

const REDIS_DEDUP_KEY_PREFIX = "credential-watch:alert:";

export interface KeepAliveSweepOptions {
  now?: Date;
  /** 主动保活提前窗口（默认 15 分钟）。 */
  keepAliveWindowMs?: number;
  /** 临期预警提前窗口（默认 24 小时）。 */
  expiryWarningWindowMs?: number;
  /** 同窗口去重时长（默认 6 小时）。 */
  alertDedupWindowMs?: number;
  /** 单次查询上限（默认 200）。 */
  batchLimit?: number;
}

export interface CredentialLifecycleSweepReport {
  scannedAt: string;
  keepAliveCandidates: number;
  keepAliveRefreshed: number;
  keepAliveSkippedNoRefreshToken: number;
  keepAliveFailed: number;
  failedTotal: number;
  expiringSoonTotal: number;
  alertsEmitted: number;
  alertsSuppressedByDedup: number;
}

/**
 * 仅检查密文 JSONB 键名是否包含非空 `refreshToken`：
 * 不做明文解密，确保巡检服务遵循最小权限原则，永不触碰凭据明文。
 */
function hasRefreshTokenKey(row: UserCredential): boolean {
  const stored = row.payloadEnc;
  if (!stored || typeof stored !== "object") return false;
  const raw = stored.refreshToken;
  return typeof raw === "string" && raw.trim().length > 0;
}

/**
 * 凭据主动保活与临期/失败巡检服务（W47-3）。
 *
 * - 定时触发（每 5 分钟，遵守 ARCH-31 `LeaderGateService` 与 `guardedCron` 异常闸）
 *   或由运维 / 内部流程手动触发 `runKeepAliveAndExpirySweep()`；
 * - 阶段 1：扫描距过期 ≤ 15 分钟、含 `refreshToken` 且 `refreshState !== 'failed'` 的活跃
 *   OAuth 凭据并调用 `CredentialRefreshService.refresh()` 自动保活；单条异常隔离不阻塞全批；
 * - 阶段 2：汇总 `refreshState = 'failed'` 以及临期且无法自动续期（或保活仍未续期）的活跃凭据；
 * - 阶段 3：按 `credentialId + kind + version` 做「进程内存 + 可选 Redis 短期键」双层去重，
 *   写结构化日志并 best-effort 发送可选站内通知（零 DB 迁移）。
 */
@Injectable()
export class CredentialLifecycleWatchService {
  private readonly logger = new Logger(CredentialLifecycleWatchService.name);
  private readonly localAlertDedup = new Map<string, number>();

  constructor(
    @InjectRepository(UserCredential)
    private readonly repo: Repository<UserCredential>,
    private readonly refreshService: CredentialRefreshService,
    @Optional()
    private readonly leaderGate: LeaderGateService | null = null,
    @Optional()
    private readonly userNotification: UserNotificationService | null = null,
    @Optional()
    private readonly redisLock: RedisLockService | null = null,
  ) {}

  /** 每 5 分钟巡检一次：仅 Cron Leader 执行，外裹 guardedCron 顶层异常闸。 */
  @Cron("*/5 * * * *")
  async scheduledKeepAliveAndExpirySweep(): Promise<void> {
    if (this.leaderGate && !this.leaderGate.isLeader) {
      this.logger.debug(
        "credential lifecycle sweep skipped: not the cron leader",
      );
      return;
    }
    await guardedCron(
      "user-credentials.keepAliveAndExpirySweep",
      this.logger,
      () => this.runKeepAliveAndExpirySweep(),
    );
  }

  /**
   * 执行一次凭据主动保活与临期/失败巡检（可由定时任务或运维手动触发）。
   */
  async runKeepAliveAndExpirySweep(
    options: KeepAliveSweepOptions = {},
  ): Promise<CredentialLifecycleSweepReport> {
    const now = options.now ?? new Date();
    const nowMs = now.getTime();
    const keepAliveWindowMs =
      options.keepAliveWindowMs ?? CREDENTIAL_KEEP_ALIVE_WINDOW_MS;
    const expiryWarningWindowMs =
      options.expiryWarningWindowMs ?? CREDENTIAL_EXPIRY_WARNING_WINDOW_MS;
    const alertDedupWindowMs =
      options.alertDedupWindowMs ?? CREDENTIAL_ALERT_DEDUP_WINDOW_MS;
    const batchLimit = options.batchLimit ?? SWEEP_BATCH_LIMIT;

    const keepAliveCutoff = new Date(nowMs + keepAliveWindowMs);
    const expiryWarningCutoff = new Date(nowMs + expiryWarningWindowMs);
    const scrubber = new RuntimeSecretScrubber();

    // ── 阶段 1：活跃 OAuth 凭据主动保活刷新 ──────────────────────────────
    const candidates = await this.findKeepAliveCandidates(
      now,
      keepAliveCutoff,
      batchLimit,
    );
    const refreshedIds = new Set<string>();
    let keepAliveRefreshed = 0;
    let keepAliveSkippedNoRefreshToken = 0;
    let keepAliveFailed = 0;

    for (const row of candidates) {
      if (!hasRefreshTokenKey(row)) {
        keepAliveSkippedNoRefreshToken += 1;
        continue;
      }
      try {
        await this.refreshService.refresh(row, {
          userId: row.userId,
          username: "system:credential-keepalive",
        });
        refreshedIds.add(row.id);
        keepAliveRefreshed += 1;
      } catch (err) {
        keepAliveFailed += 1;
        this.logger.warn(
          JSON.stringify({
            event: "credential.keepalive.failed",
            credentialId: row.id,
            userId: row.userId,
            providerKey: row.providerKey,
            label: row.label,
            version: row.version,
            error: scrubber.scrubError(err, { maxLength: 200 }),
          }),
        );
      }
    }

    // ── 阶段 2：汇总 failed 与临期活跃凭据 ───────────────────────────────
    const failedRows = await this.findFailedCredentials(batchLimit);
    const expiringRawRows = await this.findExpiringCredentials(
      now,
      expiryWarningCutoff,
      batchLimit,
    );
    const expiringSoonRows = expiringRawRows.filter((row) => {
      if (refreshedIds.has(row.id)) return false;
      // 含 refreshToken 的活跃 OAuth 凭据在保活窗外属于健康自动续期态，不触发误报；
      // 仅当其仍处于保活窗内（说明保活未成功延长寿命）才进入临期告警。
      if (row.kind === "oauth2" && hasRefreshTokenKey(row)) {
        return (
          row.expiresAt !== null &&
          row.expiresAt.getTime() <= keepAliveCutoff.getTime()
        );
      }
      return true;
    });

    // ── 阶段 3：去重后输出结构化日志 + 可选站内通知 ──────────────────────
    let alertsEmitted = 0;
    let alertsSuppressedByDedup = 0;

    for (const row of failedRows) {
      const emitted = await this.emitAlertIfFresh(
        row,
        "failed",
        nowMs,
        alertDedupWindowMs,
        scrubber,
      );
      if (emitted) alertsEmitted += 1;
      else alertsSuppressedByDedup += 1;
    }

    for (const row of expiringSoonRows) {
      const emitted = await this.emitAlertIfFresh(
        row,
        "expiring_soon",
        nowMs,
        alertDedupWindowMs,
        scrubber,
      );
      if (emitted) alertsEmitted += 1;
      else alertsSuppressedByDedup += 1;
    }

    const report: CredentialLifecycleSweepReport = {
      scannedAt: now.toISOString(),
      keepAliveCandidates: candidates.length,
      keepAliveRefreshed,
      keepAliveSkippedNoRefreshToken,
      keepAliveFailed,
      failedTotal: failedRows.length,
      expiringSoonTotal: expiringSoonRows.length,
      alertsEmitted,
      alertsSuppressedByDedup,
    };

    const hasActivity =
      report.keepAliveCandidates > 0 ||
      report.failedTotal > 0 ||
      report.expiringSoonTotal > 0;
    if (hasActivity) {
      this.logger.log(
        JSON.stringify({
          event: "credential.lifecycle.sweep",
          ...report,
        }),
      );
    } else {
      this.logger.debug(
        JSON.stringify({
          event: "credential.lifecycle.sweep.idle",
          scannedAt: report.scannedAt,
        }),
      );
    }

    return report;
  }

  // ── 内部查询与去重 ─────────────────────────────────────────────────────

  private async findKeepAliveCandidates(
    now: Date,
    keepAliveCutoff: Date,
    batchLimit: number,
  ): Promise<UserCredential[]> {
    return this.repo
      .createQueryBuilder("c")
      .addSelect("c.payloadEnc")
      .where("c.revokedAt IS NULL")
      .andWhere("c.kind = :kind", { kind: "oauth2" })
      .andWhere("c.refreshState != :failedState", { failedState: "failed" })
      .andWhere("c.expiresAt IS NOT NULL")
      .andWhere("c.expiresAt > :now", { now })
      .andWhere("c.expiresAt <= :cutoff", { cutoff: keepAliveCutoff })
      .andWhere(
        "(c.refreshLeaseUntil IS NULL OR c.refreshLeaseUntil <= :now)",
        { now },
      )
      .orderBy("c.expiresAt", "ASC")
      .take(batchLimit)
      .getMany();
  }

  private async findFailedCredentials(
    batchLimit: number,
  ): Promise<UserCredential[]> {
    return this.repo
      .createQueryBuilder("c")
      .where("c.revokedAt IS NULL")
      .andWhere("c.refreshState = :failedState", { failedState: "failed" })
      .orderBy("c.updatedAt", "DESC")
      .take(batchLimit)
      .getMany();
  }

  private async findExpiringCredentials(
    now: Date,
    expiryWarningCutoff: Date,
    batchLimit: number,
  ): Promise<UserCredential[]> {
    return this.repo
      .createQueryBuilder("c")
      .addSelect("c.payloadEnc")
      .where("c.revokedAt IS NULL")
      .andWhere("c.refreshState != :failedState", { failedState: "failed" })
      .andWhere("c.expiresAt IS NOT NULL")
      .andWhere("c.expiresAt > :now", { now })
      .andWhere("c.expiresAt <= :warningCutoff", {
        warningCutoff: expiryWarningCutoff,
      })
      .orderBy("c.expiresAt", "ASC")
      .take(batchLimit)
      .getMany();
  }

  private async emitAlertIfFresh(
    row: UserCredential,
    alertType: "failed" | "expiring_soon",
    nowMs: number,
    dedupWindowMs: number,
    scrubber: RuntimeSecretScrubber,
  ): Promise<boolean> {
    const dedupKey = `${alertType}:${row.id}:v${row.version}`;
    const claimed = await this.claimAlertWindow(dedupKey, nowMs, dedupWindowMs);
    if (!claimed) return false;

    const remainingMinutes =
      row.expiresAt !== null
        ? Math.max(0, Math.ceil((row.expiresAt.getTime() - nowMs) / 60_000))
        : null;
    const scrubbedLastError = row.refreshLastError
      ? scrubber.scrub(row.refreshLastError, { maxLength: 200 })
      : null;

    const payload: Record<string, unknown> = {
      credentialId: row.id,
      providerKey: row.providerKey,
      label: row.label,
      kind: row.kind,
      version: row.version,
      refreshState: row.refreshState,
      expiresAt: row.expiresAt ? row.expiresAt.toISOString() : null,
      remainingMinutes,
      refreshLastError: scrubbedLastError,
    };

    this.logger.warn(
      JSON.stringify({
        event:
          alertType === "failed"
            ? "credential.lifecycle.refresh_failed"
            : "credential.lifecycle.expiring_soon",
        userId: row.userId,
        ...payload,
      }),
    );

    if (this.userNotification) {
      const kind =
        alertType === "failed"
          ? CREDENTIAL_REFRESH_FAILED_NOTIFICATION_KIND
          : CREDENTIAL_EXPIRING_SOON_NOTIFICATION_KIND;
      const summary =
        alertType === "failed"
          ? `凭据「${row.providerKey}/${row.label}」OAuth 自动刷新已失效，请重新授权`
          : `凭据「${row.providerKey}/${row.label}」即将于约 ${remainingMinutes ?? 0} 分钟后到期，请及时轮换`;
      try {
        await this.userNotification.create({
          userId: row.userId,
          kind,
          severity: "warning",
          summary,
          payload,
        });
      } catch (notifyErr) {
        this.logger.warn(
          `凭据巡检站内通知发送失败（credentialId=${row.id}，不阻塞巡检）：${scrubber.scrubError(notifyErr, { maxLength: 200 })}`,
        );
      }
    }

    return true;
  }

  /**
   * 告警去重占坑（进程内 TTL Map + 可选 Redis 短期 SET NX PX，零 DB 迁移）。
   * Redis 不可用时 fail-open 退回进程内去重，不阻断巡检。
   */
  private async claimAlertWindow(
    dedupKey: string,
    nowMs: number,
    dedupWindowMs: number,
  ): Promise<boolean> {
    this.pruneLocalDedup(nowMs);
    const localExpireAt = this.localAlertDedup.get(dedupKey);
    if (localExpireAt !== undefined && localExpireAt > nowMs) {
      return false;
    }

    if (this.redisLock) {
      try {
        const acquired = await this.redisLock.setIfAbsent(
          `${REDIS_DEDUP_KEY_PREFIX}${dedupKey}`,
          dedupWindowMs,
        );
        if (!acquired) {
          this.setLocalDedup(dedupKey, nowMs + dedupWindowMs);
          return false;
        }
      } catch (err) {
        this.logger.debug(
          `credential alert Redis dedup unavailable, fallback to local map: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
    }

    this.setLocalDedup(dedupKey, nowMs + dedupWindowMs);
    return true;
  }

  private setLocalDedup(key: string, expireAtMs: number): void {
    if (
      !this.localAlertDedup.has(key) &&
      this.localAlertDedup.size >= MAX_LOCAL_DEDUP_ENTRIES
    ) {
      const oldestKey = this.localAlertDedup.keys().next().value;
      if (oldestKey !== undefined) {
        this.localAlertDedup.delete(oldestKey);
      }
    }
    this.localAlertDedup.set(key, expireAtMs);
  }

  private pruneLocalDedup(nowMs: number): void {
    for (const [key, expireAtMs] of this.localAlertDedup.entries()) {
      if (expireAtMs <= nowMs) {
        this.localAlertDedup.delete(key);
      }
    }
  }
}
