import { randomUUID } from "node:crypto";
import { Injectable, Logger, Optional } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { InjectRepository } from "@nestjs/typeorm";
import { In, IsNull, type EntityManager, type Repository } from "typeorm";

import { getEnvVar } from "../../config/env";
import {
  paginate,
  type PaginatedEnvelope,
} from "../../common/dto/pagination.dto";
import { AppError } from "../../common/errors/app-error";
import { ErrorCode } from "../../common/errors/error-codes";
import {
  clampPage,
  clampPageSize,
} from "../../common/utils/pagination-bounds.util";
import { hashApiKey } from "../api-keys/api-key.util";
import { decideRedirect } from "../app-clients/app-client-redirect.util";
import { AppClientsService } from "../app-clients/app-clients.service";
import {
  AppClient,
  isAppClientUsable,
} from "../app-clients/entities/app-client.entity";
import { AuditService } from "../audit/audit.service";
import {
  describeScopes,
  isScopeRejected,
  normalizeScopes,
  parseScopeParameter,
  riskNotes,
  scopeFingerprint,
  type AppScope,
  type ScopeDescriptor,
} from "./app-scope.util";
import {
  ACCESS_TOKEN_TTL_SECONDS,
  AUTHORIZATION_CODE_TTL_SECONDS,
  ONE_DAY_SECONDS,
  REFRESH_FAMILY_TTL_DAYS,
  accessTokenHashOf,
  buildRedirectUrl,
  checkPkce,
  fingerprintOf,
  generateAccessToken,
  generateAuthorizationCode,
  generateRefreshToken,
  isAccessTokenRejected,
  isPkceRejected,
  parseRefreshTtlDays,
  refreshTokenHashOf,
  verifyPkceS256,
} from "./app-authorization-token.util";
import { AppAuthorizationCode } from "./entities/app-authorization-code.entity";
import { AppRefreshToken } from "./entities/app-refresh-token.entity";
import {
  AppAuthorization,
  type AppAuthorizationView,
} from "./entities/app-authorization.entity";

/** 同意/撤销的操作者（JWT 面；`ip` 只进审计）。 */
export interface ConsentActor {
  userId: number;
  username?: string | null;
  ip?: string | null;
}

/** `GET /api/oauth/authorize` 的入参（已由 DTO 做形态校验）。 */
export interface ConsentRequest {
  clientId: string;
  redirectUri: string;
  responseType: string;
  scope?: string;
  state?: string;
  codeChallenge?: string;
  codeChallengeMethod?: string;
}

/** 同意页要渲染的全部信息（含风险提示，前端不做二次判断）。 */
export interface ConsentView {
  appName: string;
  clientId: string;
  redirectUri: string;
  state?: string;
  scopes: ScopeDescriptor[];
  riskNotes: string[];
}

/** `POST /api/oauth/authorize` 的入参。 */
export interface ConsentDecisionInput {
  clientId: string;
  redirectUri: string;
  scopes: string[];
  state?: string;
  codeChallenge?: string;
  codeChallengeMethod?: string;
  decision: "allow" | "deny";
}

/** `POST /api/oauth/token` 的入参。 */
export interface TokenRequestInput {
  grantType: string;
  code: string;
  clientId: string;
  clientSecret: string;
  codeVerifier: string;
  redirectUri: string;
  /** `grant_type=refresh_token` 时提交的刷新令牌明文（授权码模式不用）。 */
  refreshToken?: string;
}

/** 令牌响应（RFC 6749 §5.1 的字段名，OAuth 客户端直接消费）。 */
export interface TokenResponse {
  access_token: string;
  token_type: "Bearer";
  expires_in: number;
  scope: string;
  /** 刷新令牌明文（只在本次响应出现；库内只存 sha256）。 */
  refresh_token: string;
  /** 刷新令牌有效秒数（TTL 天 × 86400）。 */
  refresh_expires_in: number;
}

/** `POST /api/oauth/revoke` 的入参（客户端凭据面）。 */
export interface RevokeRequestInput {
  clientId: string;
  clientSecret: string;
  authorizationId: string;
}

/** 事务边界内的三个仓储（真栈走 `manager.transaction`；内存替身退回裸仓储）。 */
interface TxRepos {
  auth: Repository<AppAuthorization>;
  codes: Repository<AppAuthorizationCode>;
  refresh: Repository<AppRefreshToken>;
}

/**
 * 不透明访问令牌解析结果——**后续 A2A 面的接线点**（本切片不接线）。
 *
 * 刻意不动 `req.user`：第三方应用的调用不该伪装成员工会话（见 token.util 头注
 * 关于"为什么不发平台 JWT"）。消费方拿到这一份主体后自己做 scope 判定。
 */
export interface AppAccessTokenPrincipal {
  authorizationId: string;
  appClientId: string;
  userId: number;
  scopes: AppScope[];
}

/** 客户端被删除时的展示兜底（外键 CASCADE 下理论上不可达，仅防御）。 */
const UNKNOWN_CLIENT_NAME = "（接入客户端已删除）";

/** `authorization.deny` 审计里最多记多少个请求范围词（拒绝请求的范围可能很长）。 */
const AUDIT_MAX_REQUESTED_SCOPES = 20;

/** PG 唯一约束冲突。 */
const PG_UNIQUE_VIOLATION = "23505";

function isUniqueViolation(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    (err as { code?: unknown }).code === PG_UNIQUE_VIOLATION
  );
}

/** scope 规范化失败 → 稳定的原因短语（进错误码参数，不进用户可读长文）。 */
function scopeRejectReason(check: {
  reason: string;
  unknown?: string[];
}): string {
  if (check.reason === "unknown_scope") {
    return "unregistered:" + (check.unknown ?? []).join(",");
  }
  return check.reason;
}

/**
 * 应用授权服务（R38 / P0-2）。
 *
 * ## 六条不变量（改代码时对着核）
 *
 *   ① **任何校验失败都不回跳**。OAuth 面上"校验失败就 302 回 redirect_uri"是开放重定向
 *      的经典入口——地址没通过逐字节比对时回跳，等于把错误细节送到攻击者控制的地址。
 *      本服务只在"已确认地址是登记值"之后才拼回跳串，其余一律抛 `AppError`。
 *   ② **回跳地址逐字节相等**。判定复用 `app-client-redirect.util.decideRedirect`
 *      （登记与匹配共用同一份判据，不在这里写第二份）。
 *   ③ **PKCE 只认 S256**，`plain`/`s256`/缺参一律拒。
 *   ④ **码一次性**：`UPDATE ... WHERE codeHash=$1 AND consumedAt IS NULL`，命中 0 行即
 *      `invalid_grant`。不靠"先查后写"（并发两次兑换必须只有一次成功）。
 *   ⑤ **空范围不构成授权**；未注册词整请求拒。
 *   ⑥ **撤销是终态**：撤销清空令牌列，此后兑换与解析都不再放行。
 *
 * ## 写入纪律（ADR-026）
 *
 * 三处状态写全部带前置谓词：码的消费（`consumedAt IS NULL`）、同意行的覆盖
 * （唯一键 + 幂等 upsert）、令牌签发（`revokedAt IS NULL`）。两条纯 INSERT 路径
 * （同意行首次落库、授权码落库）按纪律标 `adr-026-exempt`。
 *
 * ## 审计
 *
 * 动作：`authorization.grant` / `authorization.deny` /
 * `authorization.token.issue`（含刷新轮换签发）/ `authorization.revoke` /
 * `authorization.refresh.replay`（重放族吊销）。`detail` 里**永不出现**
 * 授权码明文、访问/刷新令牌明文与 `code_verifier`；令牌标识只记前 8 位指纹
 * （与 `apikey.*` 只记 `keyPrefix` 的既有纪律一致）。
 */
@Injectable()
export class AppAuthorizationsService {
  private readonly logger = new Logger(AppAuthorizationsService.name);

  constructor(
    @InjectRepository(AppAuthorization)
    private readonly repo: Repository<AppAuthorization>,
    @InjectRepository(AppAuthorizationCode)
    private readonly codeRepo: Repository<AppAuthorizationCode>,
    @InjectRepository(AppClient)
    private readonly clientRepo: Repository<AppClient>,
    @InjectRepository(AppRefreshToken)
    private readonly refreshRepo: Repository<AppRefreshToken>,
    private readonly clients: AppClientsService,
    @Optional()
    private readonly audit: AuditService | null = null,
    // ARCH-27：TTL 配置经 ConfigService 读取；配置节尚未在 configuration.ts 注册前，
    // 回落 getEnvVar 读顶层 env（@Optional：裸装配/无 ConfigModule 时回落默认 7 天）。
    @Optional()
    private readonly configService?: ConfigService | null,
  ) {}

  /**
   * 事务边界：真仓储走 `manager.transaction`；极简内存替身没有它则退回无事务路径
   * （与 capability-version.service 同款取舍，单测只证明分支语义，事务性留给真 PG）。
   *
   * 注意：重放族吊销**刻意不放在这里面**——一旦在事务内 throw，整族吊销会随回滚
   * 一起消失（见 `revokeRefreshFamily` 的调用点）。
   */
  private async withTx<T>(work: (tx: TxRepos) => Promise<T>): Promise<T> {
    const manager: EntityManager | undefined = this.repo.manager;
    if (!manager || typeof manager.transaction !== "function") {
      return work({
        auth: this.repo,
        codes: this.codeRepo,
        refresh: this.refreshRepo,
      });
    }
    return manager.transaction((em) =>
      work({
        auth: em.getRepository(AppAuthorization),
        codes: em.getRepository(AppAuthorizationCode),
        refresh: em.getRepository(AppRefreshToken),
      }),
    );
  }

  /**
   * 生效的刷新令牌 TTL（天）：配置节 `oauth.refreshTtlDays` → 顶层 env
   * `OAUTH_REFRESH_TTL_DAYS` → 默认 7；限幅 1..30，非法回落默认档。
   *
   * 配置节注册进 configuration.ts + Joi 属 lead 侧接线；在此之前 ConfigService
   * 取不到时由 `getEnvVar` 兜底（与 metrics guard 同款降级）。
   */
  private refreshTtlDays(): number {
    const raw =
      this.configService?.get<string | number>("oauth.refreshTtlDays") ??
      this.configService?.get<string | number>("OAUTH_REFRESH_TTL_DAYS") ??
      getEnvVar("OAUTH_REFRESH_TTL_DAYS");
    return parseRefreshTtlDays(typeof raw === "number" ? String(raw) : raw);
  }

  // ─── 同意面（JWT）─────────────────────────────────────────────────────────

  /**
   * 同意页需要的全部信息：应用名、将授予的范围（中文标签）、风险提示。
   *
   * 只读：本方法**不写任何行**。用户点了同意之后才由 `grantConsent` 落库——
   * 这样"打开同意页"永远不会产生一条看起来像授权的记录。
   */
  async describeConsent(input: ConsentRequest): Promise<ConsentView> {
    const target = await this.resolveConsentTarget(
      input.clientId,
      input.redirectUri,
    );
    if (input.responseType !== "code") {
      throw new AppError(ErrorCode.OAUTH_UNSUPPORTED_RESPONSE_TYPE, {
        value: String(input.responseType),
      });
    }
    const scopeCheck = normalizeScopes(parseScopeParameter(input.scope));
    if (isScopeRejected(scopeCheck)) {
      throw new AppError(ErrorCode.OAUTH_SCOPE_DENIED, {
        reason: scopeRejectReason(scopeCheck),
      });
    }
    const pkce = checkPkce(input.codeChallenge, input.codeChallengeMethod);
    if (isPkceRejected(pkce)) {
      throw new AppError(ErrorCode.OAUTH_PKCE_REQUIRED, {
        reason: pkce.reason,
      });
    }
    return {
      appName: target.client.name,
      clientId: target.client.clientId,
      redirectUri: target.redirectUri,
      state: input.state,
      scopes: describeScopes(scopeCheck.scopes),
      riskNotes: riskNotes(scopeCheck.scopes),
    };
  }

  /**
   * 同意 / 拒绝。
   *
   * allow：覆盖同意行（唯一键 upsert）并签发一次性授权码（库里只存哈希），
   * 回跳串里带**明文码 + state**。deny：不落任何行，回跳串带 `error=access_denied`。
   *
   * 两个分支都先过 client 活性 + 回跳地址逐字节比对：拒绝也不能变成开放重定向。
   */
  async grantConsent(
    input: ConsentDecisionInput,
    actor: ConsentActor,
  ): Promise<{ redirectTo: string }> {
    const target = await this.resolveConsentTarget(
      input.clientId,
      input.redirectUri,
    );
    if (input.decision === "deny") {
      await this.auditAuthorization({
        action: "authorization.deny",
        actor,
        authorizationId: null,
        appClientId: target.client.id,
        clientId: target.client.clientId,
        detail: {
          redirectUri: target.redirectUri,
          requestedScopes: (input.scopes ?? [])
            .slice(0, AUDIT_MAX_REQUESTED_SCOPES)
            .map(String),
        },
      });
      return {
        redirectTo: buildRedirectUrl(target.redirectUri, {
          error: "access_denied",
          state: input.state,
        }),
      };
    }

    const scopeCheck = normalizeScopes(input.scopes);
    if (isScopeRejected(scopeCheck)) {
      throw new AppError(ErrorCode.OAUTH_SCOPE_DENIED, {
        reason: scopeRejectReason(scopeCheck),
      });
    }
    // POST 面把 method 也纳入校验：客户端若在第二步又传 plain，宁可拒，也不要用
    // S256 的语义去存一份 plain 摘要（那会让 verifier 永远对不上，且现场像是"码坏了"）。
    const pkce = checkPkce(
      input.codeChallenge,
      input.codeChallengeMethod ?? "S256",
    );
    if (isPkceRejected(pkce)) {
      throw new AppError(ErrorCode.OAUTH_PKCE_REQUIRED, {
        reason: pkce.reason,
      });
    }

    const now = new Date();
    const fingerprint = scopeFingerprint(scopeCheck.scopes);
    const authorizationId = await this.upsertAuthorization(
      target.client,
      actor.userId,
      scopeCheck.scopes,
      fingerprint,
      now,
    );
    // 再次同意是一份新授权：旧同意行下的刷新令牌家族一并作废（与清空令牌列同口径）。
    await this.revokeRefreshTokensForAuthorization(authorizationId, now);
    const code = generateAuthorizationCode();
    // adr-026-exempt: 创建路径 INSERT（授权码是纯新增的一次性信封，无前置状态可覆盖）。
    await this.codeRepo.insert({
      codeHash: code.hash,
      appClientId: target.client.id,
      userId: actor.userId,
      scopes: scopeCheck.scopes,
      redirectUri: target.redirectUri,
      codeChallenge: pkce.challenge,
      codeChallengeMethod: "S256",
      expiresAt: new Date(
        now.getTime() + AUTHORIZATION_CODE_TTL_SECONDS * 1000,
      ),
      consumedAt: null,
    });
    await this.auditAuthorization({
      action: "authorization.grant",
      actor,
      authorizationId,
      appClientId: target.client.id,
      clientId: target.client.clientId,
      detail: {
        scopes: scopeCheck.scopes,
        scopeFingerprint: fingerprint,
        redirectUri: target.redirectUri,
      },
    });
    return {
      redirectTo: buildRedirectUrl(target.redirectUri, {
        code: code.plaintext,
        state: input.state,
      }),
    };
  }

  // ─── 令牌面（客户端凭据）─────────────────────────────────────────────────

  /**
   * 授权码 → 不透明访问令牌。
   *
   * 校验顺序是**刻意**固定的（每一步都在缩小"这到底是谁的码"的歧义）：
   *   ① client_id + client_secret（复用 app-clients 的唯一比对入口，撤销即 401）；
   *   ② 码存在且属于该客户端（三元绑定的第一维）；
   *   ③ **条件消费**（`consumedAt IS NULL`）——命中 0 行 ⇒ 已被别处兑过；
   *   ④ 未过期；
   *   ⑤ 回跳地址逐字节相等（三元绑定的第二维）；
   *   ⑥ PKCE S256 摘要匹配；
   *   ⑦ 同意行未撤销（终态检查放最后：前置校验失败时不必暴露授权状态）。
   *
   * ③ 放在 ④⑤⑥ 之前，是因为"码只能用一次"必须先于任何可能失败的校验：若先校验
   * 再消费，两次并发请求都会通过校验、再各自消费失败，用户看到两条错误而不是一条
   * 成功；更糟的是若实现者改成"校验通过就发令牌"，重放即提权。
   */
  async exchangeCode(input: TokenRequestInput): Promise<TokenResponse> {
    if (input.grantType !== "authorization_code") {
      throw new AppError(ErrorCode.OAUTH_INVALID_GRANT, {
        reason: "unsupported_grant_type",
      });
    }
    const client = await this.authenticateClient(
      input.clientId,
      input.clientSecret,
    );
    const codeHash = hashApiKey(String(input.code ?? ""));
    const code = await this.codeRepo.findOne({ where: { codeHash } });
    if (!code) throw new AppError(ErrorCode.OAUTH_INVALID_GRANT);
    if (code.appClientId !== client.id) {
      throw new AppError(ErrorCode.OAUTH_INVALID_GRANT);
    }
    const now = new Date();
    const claimed = await this.codeRepo.update(
      { codeHash, consumedAt: IsNull() },
      { consumedAt: now },
    );
    if (!claimed.affected) {
      // 命中 0 行 = 已被兑换过（并发或重放）。这是"码一次性"的唯一仲裁点。
      throw new AppError(ErrorCode.OAUTH_INVALID_GRANT);
    }
    if (code.expiresAt.getTime() <= now.getTime()) {
      throw new AppError(ErrorCode.OAUTH_INVALID_GRANT, {
        reason: "code_expired",
      });
    }
    if (String(input.redirectUri) !== code.redirectUri) {
      throw new AppError(ErrorCode.OAUTH_REDIRECT_URI_MISMATCH, {
        reason: "byte_mismatch",
      });
    }
    if (!verifyPkceS256(input.codeVerifier, code.codeChallenge)) {
      throw new AppError(ErrorCode.OAUTH_INVALID_GRANT, {
        reason: "pkce_mismatch",
      });
    }
    const authorization = await this.repo.findOne({
      where: { appClientId: client.id, userId: code.userId },
    });
    if (!authorization || authorization.revokedAt) {
      throw new AppError(ErrorCode.OAUTH_AUTHORIZATION_REVOKED);
    }
    const token = generateAccessToken();
    const refresh = generateRefreshToken();
    const expiresAt = new Date(now.getTime() + ACCESS_TOKEN_TTL_SECONDS * 1000);
    const ttlDays = this.refreshTtlDays();
    const refreshExpiresAt = new Date(
      now.getTime() + ttlDays * ONE_DAY_SECONDS * 1000,
    );
    const familyExpiresAt = new Date(
      now.getTime() + REFRESH_FAMILY_TTL_DAYS * ONE_DAY_SECONDS * 1000,
    );
    // 同一事务内写访问令牌列 + 刷新令牌行：任一步失败整体回滚，不返回半套令牌。
    const issued = await this.withTx(async (tx) => {
      // 条件更新（`revokedAt IS NULL`）：签发与撤销并发时，"先撤后签"必须签不进去。
      const authIssue = await tx.auth.update(
        { id: authorization.id, revokedAt: IsNull() },
        {
          accessTokenHash: token.hash,
          accessTokenExpiresAt: expiresAt,
          lastUsedAt: now,
          updatedAt: now,
        },
      );
      if (!authIssue.affected) return null;
      await tx.refresh.insert({
        authorizationId: authorization.id,
        clientId: client.clientId,
        tokenHash: refresh.hash,
        familyId: randomUUID(),
        version: 1,
        issuedAt: now,
        expiresAt: refreshExpiresAt,
        familyExpiresAt,
        rotatedAt: null,
        revokedAt: null,
        replacedByHash: null,
      });
      return { refreshFingerprint: fingerprintOf(refresh.hash) };
    });
    if (!issued) {
      throw new AppError(ErrorCode.OAUTH_AUTHORIZATION_REVOKED);
    }
    await this.auditAuthorization({
      action: "authorization.token.issue",
      actor: { userId: code.userId },
      authorizationId: authorization.id,
      appClientId: client.id,
      clientId: client.clientId,
      detail: {
        initiator: "app_client",
        scopes: code.scopes,
        accessTokenExpiresAt: expiresAt.toISOString(),
        refreshTokenFingerprint: issued.refreshFingerprint,
      },
    });
    return {
      access_token: token.plaintext,
      token_type: "Bearer",
      expires_in: ACCESS_TOKEN_TTL_SECONDS,
      scope: (code.scopes ?? []).join(" "),
      refresh_token: refresh.plaintext,
      refresh_expires_in: ttlDays * ONE_DAY_SECONDS,
    };
  }

  /**
   * 刷新令牌轮换（`grant_type=refresh_token`，RFC 6749 §6）。
   *
   * 校验与处置顺序（事务内完成读取 + 条件抢占；重放族吊销在事务外落库）：
   *   ① 客户端凭据（复用 `authenticateClient`，与授权码兑换同一比对入口）；
   *   ② 形态闸（前缀/长度）→ 按 sha256 定位行，查不到统一 invalid_grant；
   *   ③ 客户端绑定一致 / 未撤销 / 本把未过期 / 家族未超绝对上限 / 同意行未撤销；
   *   ④ `rotatedAt IS NOT NULL` ⇒ 已被消费过的旧令牌再次提交，按**重放**处置；
   *   ⑤ 条件更新抢占旧行（`rotatedAt IS NULL AND revokedAt IS NULL`，命中 0 行
   *      = 并发另一请求已抢先消费，同样按重放处置）；
   *   ⑥ 同事务插入后继刷新令牌（沿用 `familyId` / `familyExpiresAt`），并刷新
   *      同意行的访问令牌哈希——旧访问令牌随之自然失效（不透明令牌按哈希查行）。
   *
   * 对外口径：所有失败原因归一为 `OAUTH_REFRESH_INVALID_GRANT`（400），细分原因
   * 只进服务端日志，不进响应体（不做令牌状态探针）。
   */
  async refreshToken(input: TokenRequestInput): Promise<TokenResponse> {
    const client = await this.authenticateClient(
      input.clientId,
      input.clientSecret,
    );
    const shape = refreshTokenHashOf(input.refreshToken);
    if (isAccessTokenRejected(shape)) {
      this.logger.warn(
        `refresh token rejected by shape: reason=${shape.reason}`,
      );
      throw new AppError(ErrorCode.OAUTH_REFRESH_INVALID_GRANT);
    }
    const now = new Date();
    const outcome = await this.withTx(async (tx) => {
      const row = await tx.refresh.findOne({
        where: { tokenHash: shape.hash },
        lock: { mode: "pessimistic_write" },
      });
      if (!row) return { kind: "invalid" as const, reason: "unknown" };
      if (row.clientId !== client.clientId) {
        return { kind: "invalid" as const, reason: "client_mismatch" };
      }
      // 已被消费过的旧令牌再次提交 = 重放（判定依据是 `rotatedAt`，先于 `revokedAt`：
      // 正常轮换的旧行两者都非空；并发抢占失败也落到这条分支）。
      if (row.rotatedAt) {
        return { kind: "replay" as const, row };
      }
      if (row.revokedAt) return { kind: "invalid" as const, reason: "revoked" };
      if (row.expiresAt.getTime() <= now.getTime()) {
        return { kind: "invalid" as const, reason: "expired" };
      }
      if (row.familyExpiresAt.getTime() <= now.getTime()) {
        return { kind: "invalid" as const, reason: "family_expired" };
      }
      const auth = await tx.auth.findOne({
        where: { id: row.authorizationId },
      });
      if (!auth || auth.revokedAt) {
        return {
          kind: "invalid" as const,
          reason: "authorization_revoked",
        };
      }
      const newAccess = generateAccessToken();
      const newRefresh = generateRefreshToken();
      const claim = await tx.refresh.update(
        { id: row.id, rotatedAt: IsNull(), revokedAt: IsNull() },
        {
          rotatedAt: now,
          revokedAt: now,
          replacedByHash: newRefresh.hash,
        },
      );
      if (!claim.affected) return { kind: "replay" as const, row };
      const accessExpiresAt = new Date(
        now.getTime() + ACCESS_TOKEN_TTL_SECONDS * 1000,
      );
      const authIssue = await tx.auth.update(
        { id: auth.id, revokedAt: IsNull() },
        {
          accessTokenHash: newAccess.hash,
          accessTokenExpiresAt: accessExpiresAt,
          lastUsedAt: now,
          updatedAt: now,
        },
      );
      if (!authIssue.affected) {
        return {
          kind: "invalid" as const,
          reason: "authorization_revoked",
        };
      }
      const ttlDays = this.refreshTtlDays();
      await tx.refresh.insert({
        authorizationId: auth.id,
        clientId: client.clientId,
        tokenHash: newRefresh.hash,
        familyId: row.familyId,
        version: row.version + 1,
        issuedAt: now,
        expiresAt: new Date(now.getTime() + ttlDays * ONE_DAY_SECONDS * 1000),
        familyExpiresAt: row.familyExpiresAt,
        rotatedAt: null,
        revokedAt: null,
        replacedByHash: null,
      });
      const response: TokenResponse = {
        access_token: newAccess.plaintext,
        token_type: "Bearer",
        expires_in: ACCESS_TOKEN_TTL_SECONDS,
        scope: (auth.scopes ?? []).join(" "),
        refresh_token: newRefresh.plaintext,
        refresh_expires_in: ttlDays * ONE_DAY_SECONDS,
      };
      return {
        kind: "ok" as const,
        response,
        audit: {
          authorizationId: auth.id,
          appClientId: client.id,
          scopes: auth.scopes,
          accessExpiresAt,
          refreshFingerprint: fingerprintOf(newRefresh.hash),
        },
      };
    });

    if (outcome.kind === "ok") {
      await this.auditAuthorization({
        action: "authorization.token.issue",
        actor: { userId: 0 },
        authorizationId: outcome.audit.authorizationId,
        appClientId: outcome.audit.appClientId,
        clientId: client.clientId,
        detail: {
          initiator: "refresh",
          scopes: outcome.audit.scopes,
          accessTokenExpiresAt: outcome.audit.accessExpiresAt.toISOString(),
          refreshTokenFingerprint: outcome.audit.refreshFingerprint,
        },
      });
      return outcome.response;
    }

    if (outcome.kind === "replay") {
      // 关键陷阱：整族吊销必须在事务**外**落库——若在事务内 throw，吊销会随
      // 回滚一起消失，泄露的旧令牌家族反而继续有效。先提交吊销，再抛 invalid_grant。
      await this.revokeRefreshFamily(
        outcome.row.familyId,
        outcome.row.authorizationId,
        now,
        client,
      );
      this.logger.warn(
        `refresh token replay: family=${outcome.row.familyId} authorization=${outcome.row.authorizationId}`,
      );
      throw new AppError(ErrorCode.OAUTH_REFRESH_INVALID_GRANT);
    }

    this.logger.warn(
      `refresh token invalid: reason=${outcome.reason} client=${client.clientId}`,
    );
    throw new AppError(ErrorCode.OAUTH_REFRESH_INVALID_GRANT);
  }

  /**
   * 撤销（客户端侧，RFC 7009 形态）：清空令牌列 + 写 `revokedAt`（终态）。
   *
   * 幂等且**恒 204**：不区分「不存在」「不属于你」「已撤销」，否则这个端点就成了
   * 「某个授权 id 是否存在」的探针。真正发生状态迁移时才落审计。
   */
  async revokeAuthorization(input: RevokeRequestInput): Promise<void> {
    const client = await this.authenticateClient(
      input.clientId,
      input.clientSecret,
    );
    const now = new Date();
    const result = await this.repo.update(
      {
        id: String(input.authorizationId),
        appClientId: client.id,
        revokedAt: IsNull(),
      },
      {
        revokedAt: now,
        accessTokenHash: null,
        accessTokenExpiresAt: null,
        updatedAt: now,
      },
    );
    if (!result.affected) return;
    // 同意行撤销 ⇒ 其下全部未撤销刷新令牌一并吊销（条件更新，幂等）。
    await this.revokeRefreshTokensForAuthorization(
      String(input.authorizationId),
      now,
    );
    await this.auditAuthorization({
      action: "authorization.revoke",
      actor: { userId: 0 },
      authorizationId: String(input.authorizationId),
      appClientId: client.id,
      clientId: client.clientId,
      detail: { initiator: "app_client", revokedAt: now.toISOString() },
    });
  }

  // ─── 我的授权（JWT）──────────────────────────────────────────────────────

  /** 「我在授权谁」列表（按同意时间倒序）。 */
  async listMine(
    userId: number,
    page?: number,
    pageSize?: number,
  ): Promise<PaginatedEnvelope<AppAuthorizationView>> {
    const safePage = clampPage(page);
    const safeSize = clampPageSize(pageSize);
    const [rows, total] = await this.repo.findAndCount({
      where: { userId },
      order: { grantedAt: "DESC", id: "DESC" },
      skip: (safePage - 1) * safeSize,
      take: safeSize,
    });
    const meta = await this.clientMeta(rows.map((r) => r.appClientId));
    return paginate(
      rows.map((row) => this.toView(row, meta)),
      total,
      safePage,
      safeSize,
    );
  }

  /**
   * 撤销**我自己的**一条授权。
   *
   * 别人的行与不存在的行都回同一个 404（不暴露存在性）；已撤销的行幂等返回
   * （终态不可恢复，重复撤销不该报错，也不重复落审计）。
   */
  async revokeMine(id: string, userId: number): Promise<void> {
    const row = await this.repo.findOne({ where: { id } });
    if (!row || row.userId !== userId) {
      throw new AppError(ErrorCode.OAUTH_AUTHORIZATION_NOT_FOUND, { id });
    }
    if (row.revokedAt) return;
    const now = new Date();
    const result = await this.repo.update(
      { id, userId, revokedAt: IsNull() },
      {
        revokedAt: now,
        accessTokenHash: null,
        accessTokenExpiresAt: null,
        updatedAt: now,
      },
    );
    if (!result.affected) {
      // 并发撤销已由对方完成：按幂等返回，不重复落审计。
      return;
    }
    // 同意行撤销 ⇒ 其下全部未撤销刷新令牌一并吊销（条件更新，幂等）。
    await this.revokeRefreshTokensForAuthorization(id, now);
    await this.auditAuthorization({
      action: "authorization.revoke",
      actor: { userId },
      authorizationId: id,
      appClientId: row.appClientId,
      clientId: "",
      detail: { initiator: "user", revokedAt: now.toISOString() },
    });
  }

  // ─── 令牌解析（供后续 A2A 面接线；本切片不接线）──────────────────────────

  /**
   * 解析不透明访问令牌 → 授权主体；任何不成立都返回 `null`（没有"判不出来就放行"）。
   *
   * 形态闸（前缀 + 长度）在查询之前完成，`acf_` API Key / JWT / 空串不产生 DB 查询。
   * 撤销行、过期令牌、超出同意行 `expiresAt` 的令牌一律 `null`。
   *
   * 不在这里写 `lastUsedAt`：解析会被每个受保护请求调用，逐请求写会把一列运营数据
   * 变成热行写入点；`lastUsedAt` 由令牌签发时刷新（那才是"这个应用最近活跃"的近似）。
   */
  async resolveAccessToken(
    token: unknown,
  ): Promise<AppAccessTokenPrincipal | null> {
    const shape = accessTokenHashOf(token);
    if (isAccessTokenRejected(shape)) return null;
    const row = await this.repo.findOne({
      where: { accessTokenHash: shape.hash },
      select: {
        id: true,
        appClientId: true,
        userId: true,
        scopes: true,
        revokedAt: true,
        expiresAt: true,
        accessTokenExpiresAt: true,
      },
    });
    if (!row || row.revokedAt) return null;
    const now = new Date();
    if (!row.accessTokenExpiresAt) return null;
    if (row.accessTokenExpiresAt.getTime() <= now.getTime()) return null;
    if (row.expiresAt && row.expiresAt.getTime() <= now.getTime()) return null;
    return {
      authorizationId: row.id,
      appClientId: row.appClientId,
      userId: row.userId,
      scopes: (row.scopes ?? []) as AppScope[],
    };
  }

  // ─── 内部 ───────────────────────────────────────────────────────────────

  /**
   * client 存在 + 活性 + 回跳地址逐字节相等。
   *
   * 判定顺序刻意固定（先活性再地址）：撤销后**任何**地址都被拒，与白名单内容无关
   * ——否则"撤销了但白名单里那个地址还能走通"会变成一个长期敞口。
   */
  private async resolveConsentTarget(
    clientId: string,
    redirectUri: unknown,
  ): Promise<{ client: AppClient; redirectUri: string }> {
    const client = await this.clientRepo.findOne({ where: { clientId } });
    if (!client) {
      throw new AppError(ErrorCode.APP_CLIENT_NOT_FOUND, { id: clientId });
    }
    if (!isAppClientUsable(client)) {
      throw new AppError(ErrorCode.APP_CLIENT_REVOKED, { name: client.name });
    }
    const decision = decideRedirect(client, redirectUri);
    if (decision.allowed) {
      return { client, redirectUri: decision.redirectUri };
    }
    // `strictNullChecks: false` 下判别属性不收窄，这里按成员取值（同 util 的守卫理由）。
    const reason = (decision as { reason: string }).reason;
    const detail = (decision as { detail?: string }).detail;
    if (reason === "client_revoked") {
      throw new AppError(ErrorCode.APP_CLIENT_REVOKED, { name: client.name });
    }
    if (reason === "unknown_client") {
      throw new AppError(ErrorCode.APP_CLIENT_NOT_FOUND, { id: clientId });
    }
    throw new AppError(ErrorCode.OAUTH_REDIRECT_URI_MISMATCH, {
      reason: detail ?? reason,
    });
  }

  /**
   * 覆盖式 upsert（唯一键 `(appClientId, userId)`）。
   *
   * 覆盖时把 `revokedAt` 置回 NULL 并**清空令牌列**：用户重新同意是一份新的同意，
   * 旧令牌代表的旧范围必须当场作废——否则"缩小范围后旧令牌仍带大范围"就是静默越权。
   */
  private async upsertAuthorization(
    client: AppClient,
    userId: number,
    scopes: AppScope[],
    fingerprint: string,
    now: Date,
  ): Promise<string> {
    const patch: Partial<AppAuthorization> = {
      scopes,
      scopeFingerprint: fingerprint,
      grantedAt: now,
      revokedAt: null,
      accessTokenHash: null,
      accessTokenExpiresAt: null,
      updatedAt: now,
    };
    const updated = await this.repo.update(
      { appClientId: client.id, userId },
      patch,
    );
    if (updated.affected) {
      const row = await this.repo.findOne({
        where: { appClientId: client.id, userId },
      });
      return row ? row.id : "";
    }
    try {
      // adr-026-exempt: 创建路径 INSERT（首次同意；唯一键仲裁并发首同意）。
      const inserted = await this.repo.insert({
        appClientId: client.id,
        userId,
        scopes: scopes as string[],
        scopeFingerprint: fingerprint,
        accessTokenHash: null,
        accessTokenExpiresAt: null,
        grantedAt: now,
        expiresAt: null,
        revokedAt: null,
        lastUsedAt: null,
      });
      const identifier = inserted.identifiers[0] as { id?: string };
      return identifier?.id ?? "";
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      // 并发首同意：另一个请求刚插入同一对，回落到条件更新（覆盖成这一次的范围）。
      await this.repo.update({ appClientId: client.id, userId }, patch);
      const row = await this.repo.findOne({
        where: { appClientId: client.id, userId },
      });
      return row ? row.id : "";
    }
  }

  /**
   * 重放处置：整族吊销未撤销刷新令牌，并连带撤销同意行（安全优先：重放视为泄露，
   * 用户须重新授权才能恢复）。
   *
   * 刻意在调用方事务**之外**执行：若在事务内 throw，整族吊销会随回滚一起消失，
   * 泄露的旧令牌家族反而继续有效。这里只做条件更新 + 审计，失败不外抛打断主链。
   */
  private async revokeRefreshFamily(
    familyId: string,
    authorizationId: string,
    now: Date,
    client: AppClient,
  ): Promise<void> {
    await this.refreshRepo.update(
      { familyId, revokedAt: IsNull() },
      { revokedAt: now },
    );
    const authRevoked = await this.repo.update(
      { id: authorizationId, revokedAt: IsNull() },
      {
        revokedAt: now,
        accessTokenHash: null,
        accessTokenExpiresAt: null,
        updatedAt: now,
      },
    );
    await this.auditAuthorization({
      action: "authorization.refresh.replay",
      actor: { userId: 0 },
      authorizationId,
      appClientId: client.id,
      clientId: client.clientId,
      detail: {
        familyId,
        initiator: "app_client",
        authorizationRevoked: authRevoked.affected > 0,
      },
    });
  }

  /** 撤销同意行时联动吊销其下全部未撤销刷新令牌（条件更新，不覆盖已终态行）。 */
  private async revokeRefreshTokensForAuthorization(
    authorizationId: string,
    now: Date,
  ): Promise<void> {
    await this.refreshRepo.update(
      { authorizationId, revokedAt: IsNull() },
      { revokedAt: now },
    );
  }

  /**
   * 客户端凭据校验（令牌面与撤销面共用）。
   *
   * 复用 `AppClientsService.verifySecret`——它的头注写明自己是"令牌端点唯一允许的
   * 比对入口"（含撤销即失败的语义）。这里再查一次客户端行只是为了拿 `id` /
   * `clientId` 做绑定与审计，不参与密码学判定。
   */
  private async authenticateClient(
    clientId: string,
    clientSecret: string,
  ): Promise<AppClient> {
    const client = await this.clientRepo.findOne({ where: { clientId } });
    if (!client) {
      throw new AppError(ErrorCode.OAUTH_CLIENT_UNAUTHORIZED);
    }
    const ok = await this.clients.verifySecret(
      clientId,
      String(clientSecret ?? ""),
    );
    if (!ok) {
      throw new AppError(ErrorCode.OAUTH_CLIENT_UNAUTHORIZED);
    }
    return client;
  }

  /** 批量取客户端展示名（避免每行一次查询）。 */
  private async clientMeta(
    ids: string[],
  ): Promise<Map<string, { name: string; clientId: string }>> {
    const unique = [...new Set(ids.filter((id) => typeof id === "string"))];
    if (unique.length === 0) return new Map();
    const rows = await this.clientRepo.find({
      where: { id: In(unique) },
      select: { id: true, name: true, clientId: true },
    });
    const meta = new Map<string, { name: string; clientId: string }>();
    for (const row of rows) {
      meta.set(row.id, { name: row.name, clientId: row.clientId });
    }
    return meta;
  }

  private toView(
    row: AppAuthorization,
    meta: Map<string, { name: string; clientId: string }>,
  ): AppAuthorizationView {
    const client = meta.get(row.appClientId);
    return {
      id: row.id,
      appName: client ? client.name : UNKNOWN_CLIENT_NAME,
      clientId: client ? client.clientId : "",
      scopes: row.scopes ?? [],
      grantedAt: row.grantedAt,
      lastUsedAt: row.lastUsedAt,
      revokedAt: row.revokedAt,
    };
  }

  /** 审计写失败不打断主流程（既有 fail-open 纪律，同 `appclient.*`）。 */
  private async auditAuthorization(payload: {
    action: string;
    actor: ConsentActor;
    authorizationId: string | null;
    appClientId: string;
    clientId: string;
    detail: Record<string, unknown>;
  }): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log({
        userId: payload.actor.userId || undefined,
        username: payload.actor.username ?? undefined,
        action: payload.action,
        resource: "app_authorization",
        resourceId: payload.authorizationId ?? payload.appClientId,
        detail: {
          appClientId: payload.appClientId,
          clientId: payload.clientId,
          ...payload.detail,
        },
        ip: payload.actor.ip ?? undefined,
      });
    } catch (err) {
      this.logger.warn("authorization audit write failed: " + String(err));
    }
  }
}
