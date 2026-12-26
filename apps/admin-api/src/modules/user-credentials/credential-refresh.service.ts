import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import axios, { AxiosError } from "axios";
import { type QueryDeepPartialEntity, type Repository } from "typeorm";
import { AppError } from "../../common/errors/app-error";
import { ErrorCode } from "../../common/errors/error-codes";
import { getEnvVar } from "../../config/env";
import { SecretsCryptoService } from "../../common/secrets/secrets-crypto.service";
import {
  assertAndPinHttpUrl,
  pinnedAxiosConfig,
} from "../../common/utils/safe-http.util";
import { RuntimeSecretScrubber } from "../../common/utils/runtime-secret-scrubber.util";
import { AuditService } from "../audit/audit.service";
import { SystemConfigService } from "../config/config.service";
import { type CredentialActor } from "./user-credentials.service";
import {
  type CredentialKind,
  UserCredential,
} from "./entities/user-credential.entity";

/**
 * W3-1：OAuth2 凭据自动刷新闭环（`user-credentials` 域内）。
 *
 * ## 职责边界
 *
 * 授权 / 归属 / 主机白名单 / SSRF 闸仍由 `UserCredentialsService.resolveForSubject`
 * 收口；本 service 只在「已通过校验、确需续期」之后做：租约抢占 → 远端 refresh_token
 * 兑换 → 落库新信封 / 到期时刻 / 状态位。**不直接对外暴露解密入口**。
 *
 * ## 并发去重（两层）
 *
 * - 单进程：`inflight` Map 按 `credentialId` 收口 Promise，同进程多并发只打一次远端；
 * - 多实例：DB 租约 `refreshLeaseUntil` + `version` 乐观锁 CAS，事务内行锁复核
 *   `version` / `refreshState`，别人持锁时本实例不再打远端。
 *
 * ## 失败分级（不静默降级）
 *
 * - 远端 4xx（invalid_grant / 401 / 403）：终态失败 ⇒ `refreshState='failed'`，
 *   保留旧 refreshToken，后续调用不再反复打远端；
 * - 网络 / 5xx / 超时：瞬时失败 ⇒ 只释放租约与留痕，状态位不翻成 `failed`，下次
 *   调用重试。
 *
 * ## 安全口径
 *
 * token 端点来自 provider 映射配置（`system_configs` 非密项）或凭据 metadata；
 * 出站过 SSRF 钉闸（首跳、不跟随重定向）；审计 detail 与 `refreshLastError` 一律
 * 脱敏，**绝不**落 access/refresh token 片段。
 */

/** 租约持有时长（ms）：持有者崩溃后租约到期自动释放，不被死锁永久卡住。 */
const REFRESH_LEASE_TTL_MS = 30_000;

/** 距到期不足该余量即视为需要刷新（任务书安全余量 60s）。 */
export const REFRESH_SAFETY_MARGIN_MS = 60_000;

/** 远端兑换超时（ms）。 */
const REFRESH_TIMEOUT_MS = 10_000;

/** 刷新结果的默认有效期（响应缺省 `expires_in` 时兜底，秒）。 */
const DEFAULT_EXPIRES_IN_SECONDS = 3_600;

/** 配置项键：provider → OAuth token 端点（非密）。 */
const tokenEndpointConfigKey = (providerKey: string) =>
  `credential.oauth.${providerKey}.tokenEndpoint`;

/** 新有效期兜底：响应缺省 expires_in 时的上限。 */
const MAX_EXPIRES_IN_SECONDS = 24 * 3_600;

/** 同辈持租约时的有界等待结算超时（ms）。 */
export const DEFAULT_LEASE_SETTLEMENT_TIMEOUT_MS = 4_500;

/** 结算等待栅栏的退避轮询参数（100 → 150 → 225 → 338 → 500ms）。 */
const LEASE_POLL_INITIAL_DELAY_MS = 100;
const LEASE_POLL_MAX_DELAY_MS = 500;
const LEASE_POLL_BACKOFF_FACTOR = 1.5;

/** 凭据 payload 中明确属于非密元数据的键，其余键一律登记进运行期擦除器。 */
const NON_SECRET_PAYLOAD_KEYS = new Set([
  "tokenType",
  "scope",
  "tokenEndpoint",
  "clientId",
  "username",
]);

interface ClaimLeaseResult {
  claimed: boolean;
  reason?:
    "peer_held" | "failed" | "gone" | "already_refreshed" | "cas_conflict";
  observedVersion: number;
}

export interface RefreshResult {
  /** 刷新后的解密 payload（调用方据此取 bearer，不回库重读密文）。 */
  payload: Record<string, string>;
  expiresAt: Date | null;
  version: number;
}

/** 远端兑换成功后归一化的响应体。 */
interface TokenExchangeResult {
  accessToken: string;
  expiresInSeconds: number;
  rotatedRefreshToken: string | null;
  scope: string | null;
  tokenType: string;
}

@Injectable()
export class CredentialRefreshService {
  private readonly logger = new Logger(CredentialRefreshService.name);

  /** 单进程 in-flight 去重：credentialId → 进行中的刷新 Promise。 */
  private readonly inflight = new Map<string, Promise<RefreshResult>>();

  constructor(
    @InjectRepository(UserCredential)
    private readonly repo: Repository<UserCredential>,
    private readonly secrets: SecretsCryptoService,
    private readonly audit: AuditService,
    @Optional()
    private readonly configService: SystemConfigService | null = null,
  ) {}

  /** 判定该凭据此刻是否需要走自动刷新。 */
  needsRefresh(
    kind: CredentialKind,
    payload: Record<string, string>,
    expiresAt: Date | null,
  ): boolean {
    return (
      kind === "oauth2" &&
      Boolean(payload.refreshToken) &&
      expiresAt !== null &&
      expiresAt.getTime() <= Date.now() + REFRESH_SAFETY_MARGIN_MS
    );
  }

  /**
   * 并发去重入口：同一凭据的并发调用复用同一个刷新 Promise。
   * 调用前须已完成归属 / 授权 / 白名单校验。
   */
  refresh(
    row: UserCredential,
    actor: CredentialActor | null,
  ): Promise<RefreshResult> {
    const pending = this.inflight.get(row.id);
    if (pending) return pending;
    const promise = this.doRefresh(row, actor).finally(() => {
      this.inflight.delete(row.id);
    });
    this.inflight.set(row.id, promise);
    return promise;
  }

  /**
   * 分布式 OAuth 刷新结算等待栅栏：当同辈实例持有刷新租约时，按有界退避轮询数据库行，
   * 等待 `version` 递增或 `refreshLeaseUntil` 清零/过期后再返回新令牌，避免立刻读回
   * 旧过期 token 撞上游 401；等待期间若被撤销或翻为 `failed` 终态则立即抛错。
   */
  async waitForLeaseSettlement(
    credentialId: string,
    prevVersion: number,
    timeoutMs: number = DEFAULT_LEASE_SETTLEMENT_TIMEOUT_MS,
  ): Promise<RefreshResult> {
    const boundedTimeoutMs = Math.max(0, timeoutMs);
    const deadline = Date.now() + boundedTimeoutMs;
    let delayMs = LEASE_POLL_INITIAL_DELAY_MS;

    while (true) {
      const snapshot = await this.readCurrentRow(credentialId);
      if (!snapshot || snapshot.revokedAt) {
        throw new AppError(ErrorCode.RELATED_RESOURCE_NOT_FOUND, {
          resource: "user_credential",
          credentialId,
        });
      }
      if (snapshot.refreshState === "failed") {
        throw new AppError(ErrorCode.RELATED_RESOURCE_NOT_FOUND, {
          resource: "user_credential",
          credentialId,
          reason: "refresh_failed",
        });
      }

      const nowMs = Date.now();
      const versionAdvanced = snapshot.version > prevVersion;
      const leaseReleased =
        !snapshot.refreshLeaseUntil ||
        snapshot.refreshLeaseUntil.getTime() <= nowMs;
      if (versionAdvanced || leaseReleased) {
        return this.toRefreshResult(snapshot);
      }

      const remainingMs = deadline - nowMs;
      if (remainingMs <= 0) {
        this.logger.warn(
          `等待同辈实例 OAuth 刷新租约结算超时（credentialId=${credentialId}，prevVersion=${prevVersion}，timeoutMs=${boundedTimeoutMs}），回退返回当前行状态`,
        );
        return this.toRefreshResult(snapshot);
      }

      await this.sleep(Math.min(delayMs, remainingMs));
      delayMs = Math.min(
        Math.round(delayMs * LEASE_POLL_BACKOFF_FACTOR),
        LEASE_POLL_MAX_DELAY_MS,
      );
    }
  }

  // ── 内部 ──────────────────────────────────────────────────────────────

  private async doRefresh(
    row: UserCredential,
    actor: CredentialActor | null,
  ): Promise<RefreshResult> {
    const scrubber = new RuntimeSecretScrubber();
    const claim = await this.claimLease(row);
    if (!claim.claimed) {
      if (claim.reason === "gone") {
        throw new AppError(ErrorCode.RELATED_RESOURCE_NOT_FOUND, {
          resource: "user_credential",
          credentialId: row.id,
        });
      }
      if (claim.reason === "failed") {
        throw new AppError(ErrorCode.RELATED_RESOURCE_NOT_FOUND, {
          resource: "user_credential",
          credentialId: row.id,
          reason: "refresh_failed",
        });
      }
      if (claim.reason === "already_refreshed") {
        return this.readCurrent(row.id);
      }
      // 别人（或别的实例）正在刷新：不打远端，进入有界结算等待栅栏，待新令牌落库后返回。
      return this.waitForLeaseSettlement(row.id, claim.observedVersion);
    }

    const oldPayload = this.decryptPayload(row.payloadEnc);
    scrubber.rememberRecord(oldPayload, NON_SECRET_PAYLOAD_KEYS);
    if (!oldPayload.refreshToken) {
      await this.releaseLeaseQuietly(row, scrubber, claim.observedVersion);
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: "凭据缺少 refreshToken，无法自动刷新",
      });
    }

    let exchange: TokenExchangeResult;
    try {
      exchange = await this.exchangeRefreshToken(oldPayload, row.providerKey);
    } catch (err) {
      await this.handleExchangeFailure(
        row,
        actor,
        err,
        scrubber,
        claim.observedVersion,
      );
      scrubber.scrubErrorInPlace(err);
      throw err;
    }

    scrubber.remember(exchange.accessToken);
    scrubber.remember(exchange.rotatedRefreshToken);
    return this.persistSuccess(
      row,
      actor,
      oldPayload,
      exchange,
      scrubber,
      claim.observedVersion,
    );
  }

  /**
   * 事务内行锁抢占租约：复核 `refreshState` / 撤销 / 他人租约，CAS 写
   * `refreshLeaseUntil`。抢占失败返回原因与观测版本号，不抛错。
   */
  private async claimLease(row: UserCredential): Promise<ClaimLeaseResult> {
    const manager = this.repo.manager;
    if (!manager || typeof manager.transaction !== "function") {
      // 内存替身路径：无事务/锁能力，直接按内存行抢占（单测分支）。
      if (row.revokedAt) {
        return { claimed: false, reason: "gone", observedVersion: row.version };
      }
      if (row.refreshState === "failed") {
        return {
          claimed: false,
          reason: "failed",
          observedVersion: row.version,
        };
      }
      const held =
        row.refreshLeaseUntil && row.refreshLeaseUntil.getTime() > Date.now();
      if (held) {
        return {
          claimed: false,
          reason: "peer_held",
          observedVersion: row.version,
        };
      }
      row.refreshLeaseUntil = new Date(Date.now() + REFRESH_LEASE_TTL_MS);
      row.refreshAttemptedAt = new Date();
      return { claimed: true, observedVersion: row.version };
    }
    return manager.transaction(async (em) => {
      const locked = await em.getRepository(UserCredential).findOne({
        where: { id: row.id },
        lock: { mode: "pessimistic_write" },
      });
      if (!locked || locked.revokedAt) {
        return { claimed: false, reason: "gone", observedVersion: row.version };
      }
      if (locked.refreshState === "failed") {
        return {
          claimed: false,
          reason: "failed",
          observedVersion: locked.version,
        };
      }
      if (
        locked.refreshLeaseUntil &&
        locked.refreshLeaseUntil.getTime() > Date.now()
      ) {
        return {
          claimed: false,
          reason: "peer_held",
          observedVersion: locked.version,
        };
      }
      if (
        locked.version > row.version &&
        locked.expiresAt &&
        locked.expiresAt.getTime() > Date.now() + REFRESH_SAFETY_MARGIN_MS
      ) {
        return {
          claimed: false,
          reason: "already_refreshed",
          observedVersion: locked.version,
        };
      }
      const now = new Date();
      const updated = await em
        .getRepository(UserCredential)
        .createQueryBuilder()
        .update(UserCredential)
        .set({
          refreshLeaseUntil: new Date(now.getTime() + REFRESH_LEASE_TTL_MS),
          refreshAttemptedAt: now,
        })
        .where('"id" = :id', { id: row.id })
        .andWhere('"version" = :version', { version: locked.version })
        .andWhere('"revokedAt" IS NULL')
        .execute();
      if ((updated.affected ?? 0) > 0) {
        return { claimed: true, observedVersion: locked.version };
      }
      return {
        claimed: false,
        reason: "cas_conflict",
        observedVersion: locked.version,
      };
    });
  }

  /** 读取当前行（含密文列）。 */
  private async readCurrentRow(
    credentialId: string,
  ): Promise<UserCredential | null> {
    return this.repo
      .createQueryBuilder("c")
      .addSelect("c.payloadEnc")
      .where("c.id = :id", { id: credentialId })
      .getOne();
  }

  private toRefreshResult(row: UserCredential): RefreshResult {
    return {
      payload: this.decryptPayload(row.payloadEnc),
      expiresAt: row.expiresAt,
      version: row.version,
    };
  }

  /** 重读当前行（含密文列）并解密，返回现有可用状态；已删除 / 已撤销 / 终态失败一律拒绝。 */
  private async readCurrent(credentialId: string): Promise<RefreshResult> {
    const row = await this.readCurrentRow(credentialId);
    if (!row || row.revokedAt) {
      throw new AppError(ErrorCode.RELATED_RESOURCE_NOT_FOUND, {
        resource: "user_credential",
        credentialId,
      });
    }
    if (row.refreshState === "failed") {
      throw new AppError(ErrorCode.RELATED_RESOURCE_NOT_FOUND, {
        resource: "user_credential",
        credentialId,
        reason: "refresh_failed",
      });
    }
    return this.toRefreshResult(row);
  }

  /** 解析 token 端点：provider 映射配置优先，凭据 metadata 兜底。 */
  private async resolveTokenEndpoint(
    payload: Record<string, string>,
    providerKey: string,
  ): Promise<string> {
    let endpoint: string | undefined;
    if (this.configService) {
      try {
        const cfg = await this.configService.findOne(
          tokenEndpointConfigKey(providerKey),
        );
        endpoint = cfg.value || undefined;
      } catch {
        endpoint = undefined;
      }
    }
    if (!endpoint && payload.tokenEndpoint) endpoint = payload.tokenEndpoint;
    if (!endpoint) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: `未配置 provider「${providerKey}」的 OAuth token 端点`,
      });
    }
    return endpoint.trim();
  }

  /** 出站兑换 refresh_token（RFC 6749 §6）；SSRF 钉闸、不跟随重定向。 */
  private async exchangeRefreshToken(
    payload: Record<string, string>,
    providerKey: string,
  ): Promise<TokenExchangeResult> {
    const endpoint = await this.resolveTokenEndpoint(payload, providerKey);
    const pin = await assertAndPinHttpUrl(endpoint, {
      allowPrivateNetwork: this.refreshAllowPrivateNetwork(),
    });

    const body = new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: payload.refreshToken,
    });
    if (payload.clientId) body.set("client_id", payload.clientId);
    if (payload.clientSecret) body.set("client_secret", payload.clientSecret);
    if (payload.scope) body.set("scope", payload.scope);

    let response;
    try {
      response = await axios.post(endpoint, body.toString(), {
        headers: { "content-type": "application/x-www-form-urlencoded" },
        timeout: REFRESH_TIMEOUT_MS,
        maxRedirects: 0,
        ...pinnedAxiosConfig(pin),
        validateStatus: () => true,
        responseType: "json",
      });
    } catch (err) {
      // 网络层 / 超时：瞬时失败，不翻终态。
      throw this.classifyNetworkError(err);
    }

    const status = response.status;
    if (status === 400 || status === 401 || status === 403) {
      // invalid_grant 家族：终态，不区分具体失效原因（避免令牌状态探针）。
      throw new AppError(ErrorCode.RELATED_RESOURCE_NOT_FOUND, {
        resource: "user_credential",
        reason: "refresh_failed",
      });
    }
    if (status < 200 || status >= 300) {
      // 5xx / 其它非 2xx：瞬时失败，下次重试。
      throw new AppError(ErrorCode.DEPENDENCY_UNAVAILABLE, {
        reason: `token endpoint returned HTTP ${status}`,
      });
    }

    const data = (response.data ?? {}) as Record<string, unknown>;
    const accessToken =
      typeof data.access_token === "string" ? data.access_token : "";
    if (!accessToken) {
      throw new AppError(ErrorCode.DEPENDENCY_UNAVAILABLE, {
        reason: "token endpoint response missing access_token",
      });
    }
    const expiresInRaw = Number(data.expires_in);
    const expiresInSeconds =
      Number.isFinite(expiresInRaw) && expiresInRaw > 0
        ? Math.min(Math.floor(expiresInRaw), MAX_EXPIRES_IN_SECONDS)
        : DEFAULT_EXPIRES_IN_SECONDS;
    return {
      accessToken,
      expiresInSeconds,
      rotatedRefreshToken:
        typeof data.refresh_token === "string" && data.refresh_token
          ? data.refresh_token
          : null,
      scope: typeof data.scope === "string" && data.scope ? data.scope : null,
      tokenType:
        typeof data.token_type === "string" && data.token_type
          ? data.token_type
          : "Bearer",
    };
  }

  /** 成功落库：新信封、新 expiresAt、状态回 `ok`、清租约与失败留痕、version+1（严格 CAS）。 */
  private async persistSuccess(
    row: UserCredential,
    actor: CredentialActor | null,
    oldPayload: Record<string, string>,
    exchange: TokenExchangeResult,
    scrubber: RuntimeSecretScrubber,
    expectedVersion: number,
  ): Promise<RefreshResult> {
    const newPayload: Record<string, string> = {
      ...oldPayload,
      accessToken: exchange.accessToken,
      refreshToken: exchange.rotatedRefreshToken ?? oldPayload.refreshToken,
      tokenType: exchange.tokenType,
    };
    if (exchange.scope) newPayload.scope = exchange.scope;

    const expiresAt = new Date(Date.now() + exchange.expiresInSeconds * 1000);
    const payloadEnc = this.encryptPayload(newPayload);

    const manager = this.repo.manager;
    let nextVersion = expectedVersion;
    let preempted = false;
    if (manager && typeof manager.transaction === "function") {
      await manager.transaction(async (em) => {
        const locked = await em.getRepository(UserCredential).findOne({
          where: { id: row.id },
          lock: { mode: "pessimistic_write" },
        });
        if (!locked || locked.revokedAt) {
          throw new AppError(ErrorCode.RELATED_RESOURCE_NOT_FOUND, {
            resource: "user_credential",
            credentialId: row.id,
          });
        }
        if (locked.version !== expectedVersion) {
          // 并发已被其他实例抢先完成刷新（或轮换）：绝不覆盖，退出事务后安全返回最新持久化凭据。
          preempted = true;
          return;
        }
        const updated = await em
          .getRepository(UserCredential)
          .createQueryBuilder()
          .update(UserCredential)
          .set({
            payloadEnc,
            expiresAt,
            refreshState: "ok",
            refreshLeaseUntil: null,
            refreshLastError: null,
            refreshAttemptedAt: new Date(),
            version: () => '"version" + 1',
          })
          .where('"id" = :id', { id: row.id })
          .andWhere('"version" = :version', { version: expectedVersion })
          .andWhere('"revokedAt" IS NULL')
          .execute();
        if (!(updated.affected ?? 0)) {
          // CAS 未命中（被其他刷新者抢先或并发撤销）：绝不覆盖，退出事务后重读最新状态。
          preempted = true;
          return;
        }
        nextVersion = expectedVersion + 1;
      });
    } else {
      if (row.revokedAt) {
        throw new AppError(ErrorCode.RELATED_RESOURCE_NOT_FOUND, {
          resource: "user_credential",
          credentialId: row.id,
        });
      }
      if (row.version !== expectedVersion) {
        return this.readCurrent(row.id);
      }
      row.payloadEnc = payloadEnc;
      row.expiresAt = expiresAt;
      row.refreshState = "ok";
      row.refreshLeaseUntil = null;
      row.refreshLastError = null;
      row.refreshAttemptedAt = new Date();
      row.version = expectedVersion + 1;
      nextVersion = row.version;
    }

    if (preempted) {
      return this.readCurrent(row.id);
    }

    await this.writeAudit(
      "credential.refresh.success",
      row,
      actor,
      {
        version: nextVersion,
        expiresInSeconds: exchange.expiresInSeconds,
        rotatedRefresh: exchange.rotatedRefreshToken !== null,
      },
      scrubber,
    );
    return { payload: newPayload, expiresAt, version: nextVersion };
  }

  /** 失败落库：4xx 终态翻 `failed`；瞬时失败只释放租约、保留旧 refreshToken。 */
  private async handleExchangeFailure(
    row: UserCredential,
    actor: CredentialActor | null,
    err: unknown,
    scrubber: RuntimeSecretScrubber,
    expectedVersion: number,
  ): Promise<void> {
    // 终态判定按 errorCode 鸭子识别（不依赖 instanceof：Jest/重复模块实例下
    // 跨拷贝的 instanceof 可能失配）。4xx invalid_grant 家族 = RELATED；
    // 网络/5xx/超时 = DEPENDENCY_UNAVAILABLE（瞬时，下次重试）。
    const terminal =
      (err as AppError | null)?.errorCode ===
      ErrorCode.RELATED_RESOURCE_NOT_FOUND;
    const reason = scrubber.scrubError(err, { maxLength: 200 }).slice(0, 200);

    const manager = this.repo.manager;
    const patch: QueryDeepPartialEntity<UserCredential> = terminal
      ? {
          refreshState: "failed" as const,
          refreshLeaseUntil: null,
          refreshLastError: reason,
          version: () => '"version" + 1',
        }
      : {
          refreshLeaseUntil: null,
          refreshLastError: reason,
          refreshAttemptedAt: new Date(),
        };

    if (manager && typeof manager.transaction === "function") {
      try {
        await manager.transaction(async (em) => {
          await em
            .getRepository(UserCredential)
            .createQueryBuilder()
            .update(UserCredential)
            .set(patch)
            .where('"id" = :id', { id: row.id })
            .andWhere('"version" = :version', { version: expectedVersion })
            .andWhere('"revokedAt" IS NULL')
            .execute();
        });
      } catch (txErr) {
        this.logger.warn(
          `刷新失败状态落库异常（不覆盖原始错误）：${scrubber.scrubError(txErr, { maxLength: 200 })}`,
        );
      }
    } else if (!row.revokedAt && row.version === expectedVersion) {
      Object.assign(row, patch);
    }

    await this.writeAudit(
      terminal ? "credential.refresh.failed" : "credential.refresh.transient",
      row,
      actor,
      { reason, terminal },
      scrubber,
    );
  }

  /** 抢占租约后进入兑换前即终止（如缺 refreshToken）时释放租约，避免悬空 30s。 */
  private async releaseLeaseQuietly(
    row: UserCredential,
    scrubber: RuntimeSecretScrubber,
    expectedVersion: number,
  ): Promise<void> {
    const manager = this.repo.manager;
    if (manager && typeof manager.transaction === "function") {
      try {
        await manager.transaction(async (em) => {
          await em
            .getRepository(UserCredential)
            .createQueryBuilder()
            .update(UserCredential)
            .set({ refreshLeaseUntil: null })
            .where('"id" = :id', { id: row.id })
            .andWhere('"version" = :version', { version: expectedVersion })
            .andWhere('"revokedAt" IS NULL')
            .execute();
        });
      } catch (releaseErr) {
        this.logger.warn(
          `释放刷新租约失败（不阻塞原异常）：${scrubber.scrubError(releaseErr, { maxLength: 200 })}`,
        );
      }
    } else if (!row.revokedAt && row.version === expectedVersion) {
      row.refreshLeaseUntil = null;
    }
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  private classifyNetworkError(err: unknown): AppError {
    if (err instanceof AppError) return err;
    if (err instanceof AxiosError) {
      if (err.code === "ECONNABORTED" || err.code === "ETIMEDOUT") {
        return new AppError(ErrorCode.DEPENDENCY_UNAVAILABLE, {
          reason: "refresh token endpoint timed out",
        });
      }
      return new AppError(ErrorCode.DEPENDENCY_UNAVAILABLE, {
        reason: "refresh token endpoint unreachable",
      });
    }
    return new AppError(ErrorCode.DEPENDENCY_UNAVAILABLE, {
      reason: "refresh token exchange failed",
    });
  }

  private refreshAllowPrivateNetwork(): boolean {
    return getEnvVar("CREDENTIAL_REFRESH_ALLOW_PRIVATE_NETWORK") === "true";
  }

  private encryptPayload(
    payload: Record<string, string>,
  ): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(payload)) {
      out[key] = this.secrets.encryptValue(value);
    }
    return out;
  }

  private decryptPayload(
    stored: Record<string, unknown>,
  ): Record<string, string> {
    const out: Record<string, string> = {};
    try {
      for (const [key, value] of Object.entries(stored ?? {})) {
        out[key] = this.secrets.decryptValue(String(value));
      }
    } catch {
      throw new AppError(ErrorCode.DEPENDENCY_UNAVAILABLE, {
        reason: "凭据解密失败（SEC_SECRETS_KEY 变更或信封损坏）",
      });
    }
    return out;
  }

  private async writeAudit(
    action: string,
    row: UserCredential,
    actor: CredentialActor | null,
    detail: Record<string, unknown>,
    scrubber: RuntimeSecretScrubber = new RuntimeSecretScrubber(),
  ): Promise<void> {
    try {
      await this.audit.log({
        userId: actor?.userId ?? 0,
        username: actor?.username ?? `credential:${row.id}`,
        action,
        resource: "credential",
        resourceId: row.id,
        detail: {
          providerKey: row.providerKey,
          label: row.label,
          ...detail,
        },
        ip: actor?.ip,
      });
    } catch (err) {
      this.logger.warn(
        `审计写入失败（${action}，已落库，不阻塞）：${scrubber.scrubError(err, { maxLength: 200 })}`,
      );
    }
  }
}
