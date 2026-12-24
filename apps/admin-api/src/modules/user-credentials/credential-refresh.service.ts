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
import { sanitizeSecrets } from "../../common/utils/sanitize-secrets.util";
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

  // ── 内部 ──────────────────────────────────────────────────────────────

  private async doRefresh(
    row: UserCredential,
    actor: CredentialActor | null,
  ): Promise<RefreshResult> {
    const claim = await this.claimLease(row);
    if (!claim.claimed) {
      // 别人（或别的实例）持有租约：不打远端，重读当前行返回现有状态。
      return this.readCurrent(row.id);
    }
    const oldPayload = this.decryptPayload(row.payloadEnc);
    if (!oldPayload.refreshToken) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: "凭据缺少 refreshToken，无法自动刷新",
      });
    }

    let exchange: TokenExchangeResult;
    try {
      exchange = await this.exchangeRefreshToken(oldPayload, row.providerKey);
    } catch (err) {
      await this.handleExchangeFailure(row, actor, err);
      throw err;
    }

    return this.persistSuccess(row, actor, oldPayload, exchange);
  }

  /**
   * 事务内行锁抢占租约：复核 `refreshState` / 撤销 / 他人租约，CAS 写
   * `refreshLeaseUntil` + `version+1`。抢占失败返回当前行状态，不抛错。
   */
  private async claimLease(row: UserCredential): Promise<{ claimed: boolean }> {
    const manager = this.repo.manager;
    if (!manager || typeof manager.transaction !== "function") {
      // 内存替身路径：无事务/锁能力，直接按内存行抢占（单测分支）。
      const held =
        row.refreshLeaseUntil && row.refreshLeaseUntil.getTime() > Date.now();
      if (held) return { claimed: false };
      row.refreshLeaseUntil = new Date(Date.now() + REFRESH_LEASE_TTL_MS);
      row.refreshAttemptedAt = new Date();
      return { claimed: true };
    }
    return manager.transaction(async (em) => {
      const locked = await em.getRepository(UserCredential).findOne({
        where: { id: row.id },
        lock: { mode: "pessimistic_write" },
      });
      if (!locked || locked.revokedAt) return { claimed: false };
      if (locked.refreshState === "failed") return { claimed: false };
      if (
        locked.refreshLeaseUntil &&
        locked.refreshLeaseUntil.getTime() > Date.now()
      ) {
        return { claimed: false };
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
        .execute();
      return { claimed: (updated.affected ?? 0) > 0 };
    });
  }

  /** 重读当前行（含密文列）并解密，返回现有可用状态。 */
  private async readCurrent(credentialId: string): Promise<RefreshResult> {
    const row = await this.repo
      .createQueryBuilder("c")
      .addSelect("c.payloadEnc")
      .where("c.id = :id", { id: credentialId })
      .getOne();
    if (!row) {
      throw new AppError(ErrorCode.RELATED_RESOURCE_NOT_FOUND, {
        resource: "user_credential",
        credentialId,
      });
    }
    return {
      payload: this.decryptPayload(row.payloadEnc),
      expiresAt: row.expiresAt,
      version: row.version,
    };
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

  /** 成功落库：新信封、新 expiresAt、状态回 `ok`、清租约与失败留痕、version+1。 */
  private async persistSuccess(
    row: UserCredential,
    actor: CredentialActor | null,
    oldPayload: Record<string, string>,
    exchange: TokenExchangeResult,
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
    let nextVersion = row.version;
    if (manager && typeof manager.transaction === "function") {
      await manager.transaction(async (em) => {
        const locked = await em.getRepository(UserCredential).findOne({
          where: { id: row.id },
          lock: { mode: "pessimistic_write" },
        });
        if (!locked) {
          throw new AppError(ErrorCode.RELATED_RESOURCE_NOT_FOUND, {
            resource: "user_credential",
            credentialId: row.id,
          });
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
          .andWhere('"version" = :version', { version: locked.version })
          .execute();
        if (!(updated.affected ?? 0)) {
          // 并发被别的刷新者抢先：重读其结果，不在本事务里覆盖。
          const current = await this.readCurrent(row.id);
          nextVersion = current.version;
          return;
        }
        nextVersion = locked.version + 1;
      });
    } else {
      row.payloadEnc = payloadEnc;
      row.expiresAt = expiresAt;
      row.refreshState = "ok";
      row.refreshLeaseUntil = null;
      row.refreshLastError = null;
      row.version += 1;
      nextVersion = row.version;
    }

    await this.writeAudit("credential.refresh.success", row, actor, {
      version: nextVersion,
      expiresInSeconds: exchange.expiresInSeconds,
      rotatedRefresh: exchange.rotatedRefreshToken !== null,
    });
    return { payload: newPayload, expiresAt, version: nextVersion };
  }

  /** 失败落库：4xx 终态翻 `failed`；瞬时失败只释放租约、保留旧 refreshToken。 */
  private async handleExchangeFailure(
    row: UserCredential,
    actor: CredentialActor | null,
    err: unknown,
  ): Promise<void> {
    // 终态判定按 errorCode 鸭子识别（不依赖 instanceof：Jest/重复模块实例下
    // 跨拷贝的 instanceof 可能失配）。4xx invalid_grant 家族 = RELATED；
    // 网络/5xx/超时 = DEPENDENCY_UNAVAILABLE（瞬时，下次重试）。
    const terminal =
      (err as AppError | null)?.errorCode ===
      ErrorCode.RELATED_RESOURCE_NOT_FOUND;
    const reason = sanitizeSecrets(this.failureText(err), {
      maxLength: 200,
    }).slice(0, 200);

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
            .execute();
        });
      } catch (txErr) {
        this.logger.warn(
          `刷新失败状态落库异常（不覆盖原始错误）：${this.failureText(txErr)}`,
        );
      }
    } else {
      Object.assign(row, patch);
    }

    await this.writeAudit(
      terminal ? "credential.refresh.failed" : "credential.refresh.transient",
      row,
      actor,
      { reason, terminal },
    );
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

  private failureText(err: unknown): string {
    return err instanceof Error ? err.message : String(err);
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
        `审计写入失败（${action}，已落库，不阻塞）：${this.failureText(err)}`,
      );
    }
  }
}
