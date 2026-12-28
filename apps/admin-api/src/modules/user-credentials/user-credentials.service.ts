import { Injectable, Logger } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { IsNull, type QueryDeepPartialEntity, type Repository } from "typeorm";
import {
  paginate,
  type PaginatedEnvelope,
} from "../../common/dto/pagination.dto";
import { AppError } from "../../common/errors/app-error";
import { ErrorCode } from "../../common/errors/error-codes";
import { SecretsCryptoService } from "../../common/secrets/secrets-crypto.service";
import {
  clampPage,
  clampPageSize,
} from "../../common/utils/pagination-bounds.util";
import { isUniqueViolation } from "../../common/utils/pg-unique-violation.util";
import { assertSafeHttpUrl } from "../../common/utils/safe-http.util";
import { sanitizeSecrets } from "../../common/utils/sanitize-secrets.util";
import { maskSecretsObject } from "../../common/utils/secret-crypto.util";
import { AuditService } from "../audit/audit.service";
import { CredentialRefreshService } from "./credential-refresh.service";
import {
  grantAllowsHost,
  hostTargetToUrl,
  normalizeAllowEntries,
} from "./credential-host-allow.util";
import {
  CredentialGrant,
  type CredentialGrantView,
  type GrantSubjectKind,
} from "./entities/credential-grant.entity";
import {
  UserCredential,
  type CredentialKind,
  type UserCredentialView,
} from "./entities/user-credential.entity";

/** 生效中授权的部分唯一索引名（并发重复授权时用它把 23505 归因回 409）。 */
const ACTIVE_GRANT_CONSTRAINT = "ux_credential_grants_cred_subject";

/** payload 键数 / 键长 / 值长上限：凭据是短字符串，不是任意 JSON 容器。 */
const MAX_PAYLOAD_KEYS = 32;
const MAX_PAYLOAD_KEY_LEN = 64;
const MAX_PAYLOAD_VALUE_LEN = 8192;

/**
 * `lastUsedAt` 的写入节流窗口。解密路径可能每秒被调用多次（员工每次出站），
 * 逐次写库等于给每条出站请求加一个写事务；「最近用过」只需要分钟级精度。
 */
const LAST_USED_THROTTLE_MS = 60_000;

/** 操作者（HTTP 面的 `req.user` 收窄件）。 */
export interface CredentialActor {
  userId: number;
  username?: string;
  ip?: string;
}

/** 解密入口的入参：三重校验所需的全部事实。 */
export interface ResolveCredentialInput {
  credentialId: string;
  subjectKind: GrantSubjectKind;
  subjectId: string;
  /** 目标主机（`host[:port]` 或 `http(s)://host[:port]`）。 */
  host: string;
  /** 调用方声明的内网放行姿态（与 MCP 服务器 `allowPrivateNetwork` 对齐）；缺省按公网闸。 */
  allowPrivateNetwork?: boolean;
}

/** 解密入口的返回值：**唯一**能拿到明文的地方。 */
export interface ResolvedCredential {
  credentialId: string;
  providerKey: string;
  kind: CredentialKind;
  scopes: string[] | null;
  payload: Record<string, string>;
  expiresAt: Date | null;
  version: number;
  grantId: string;
}

const notFound = (credentialId: string): never => {
  // 别人的行与不存在的行回同一个码：403 会告诉调用方「这个 id 是真的、只是不是你的」，
  // 那正好是一台枚举凭据 id 的机器（与 app-authorizations / capability-installation 同口径）。
  throw new AppError(ErrorCode.RELATED_RESOURCE_NOT_FOUND, {
    resource: "user_credential",
    credentialId,
  });
};

const invalid = (detail: string): never => {
  throw new AppError(ErrorCode.VALIDATION_FAILED, { detail });
};

/**
 * payload 的形状校验（纯判定，便于单测）。
 *
 * 为什么值必须是字符串：凭据叶子要么是可以直接放进 Authorization 头的串，要么是
 * 口令；允许嵌套/数组会让「解密后注入」的消费方拿到一个形状未知的对象，而它必须
 * 保持 fail-closed。
 */
export function validateCredentialPayload(
  payload: unknown,
): Record<string, string> {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return invalid("payload 必须是字段对象");
  }
  const entries = Object.entries(payload as Record<string, unknown>);
  if (entries.length === 0) return invalid("payload 至少需要一个字段");
  if (entries.length > MAX_PAYLOAD_KEYS) {
    return invalid(`payload 字段过多（上限 ${MAX_PAYLOAD_KEYS}）`);
  }
  const out: Record<string, string> = {};
  for (const [key, value] of entries) {
    if (key.length === 0 || key.length > MAX_PAYLOAD_KEY_LEN) {
      return invalid(`payload 字段名长度非法（1..${MAX_PAYLOAD_KEY_LEN}）`);
    }
    if (typeof value !== "string")
      return invalid(`payload.${key} 必须是字符串`);
    if (value.length === 0) return invalid(`payload.${key} 不能为空`);
    if (value.length > MAX_PAYLOAD_VALUE_LEN) {
      return invalid(`payload.${key} 超过长度上限`);
    }
    out[key] = value;
  }
  return out;
}

/** 撤销原因的写端归一化：先脱敏 → 再 trim → 判空（顺序不可换，同 agent-grant 口径）。 */
export function normalizeRevokeReason(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = sanitizeSecrets(raw, { maxLength: 200 }).trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

const isExpired = (at: Date | null): boolean =>
  at !== null && at.getTime() <= Date.now();

/**
 * P0-3：用户级凭据库的服务层。
 *
 * ## 读面与解密面的分工（**不要**在任一侧重复另一侧的职责）
 *
 * - 读面（`list` / 写入后的回显）只出**掩码 + 元数据**：`payloadMasked` 的键名保留、
 *   值恒为掩码串。凭据一旦可回读，它就退化成明文存储。
 * - 解密面只有 `resolveForSubject` 一个入口，且必须同时满足：归属/存在、授权主体、
 *   主机白名单、未撤销、未过期、`refreshState !== 'failed'`。任一不满足**抛错**，
 *   绝不回落明文（P0-3 安全边界 ②③）。
 *
 * ## 状态写为什么全部是条件写（ADR-026）
 *
 * 轮换与撤销都是「带前置状态的 `update`」：`WHERE id AND userId AND revokedAt IS NULL`。
 * 命中 0 行时按语义分流——撤销是幂等目标（已撤销再撤 = 204，不重复写审计），轮换是
 * 「已撤销 ⇒ 与不存在同形」（404/422，不给已撤销的凭据续命）。先 `findOne` 再 `save`
 * 整行会让并发撤销被旧快照覆盖回「未撤销」，这正是 ADR-026 那类缺陷。
 *
 * ## 审计
 *
 * 撤销是**可追责动作**：审计写失败必须让请求失败（不 fail-open）。其余动作（创建/轮换/
 * 授权）失败只 warn——它们不改变「已有凭据还能不能用」这件事，让一次审计链路抖动把
 * 正常写操作打回去并不划算。
 */
@Injectable()
export class UserCredentialsService {
  private readonly logger = new Logger(UserCredentialsService.name);

  constructor(
    @InjectRepository(UserCredential)
    private readonly repo: Repository<UserCredential>,
    @InjectRepository(CredentialGrant)
    private readonly grantRepo: Repository<CredentialGrant>,
    private readonly secrets: SecretsCryptoService,
    private readonly audit: AuditService,
    // W3-1 自动刷新：@Optional 姿态同 config/artifacts；单测装配缺席时
    // 不触发刷新分支，既有内存替身用例不受影响。
    private readonly refreshService?: CredentialRefreshService | null,
  ) {}

  /** 创建一个凭据（写入即加密；回显掩码）。 */
  async create(
    actor: CredentialActor,
    input: {
      providerKey: string;
      label: string;
      kind: CredentialKind;
      payload: unknown;
      scopes?: string[];
      expiresAt?: string;
    },
  ): Promise<UserCredentialView> {
    this.assertEncryptionAvailable();
    const payloadEnc = this.encryptPayload(input.payload);
    const expiresAt = this.parseExpiresAt(input.expiresAt, null);
    const row = this.repo.create({
      userId: actor.userId,
      providerKey: input.providerKey,
      label: input.label,
      kind: input.kind,
      payloadEnc,
      scopes: input.scopes && input.scopes.length > 0 ? input.scopes : null,
      expiresAt,
      refreshState: "none",
      version: 1,
      createdBy: actor.username ?? String(actor.userId),
    });
    let saved: UserCredential;
    try {
      // adr-026-exempt: 创建路径 INSERT
      saved = await this.repo.save(row);
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new AppError(ErrorCode.RESOURCE_EXISTS, {
          detail: `同一 provider 下已有同名标签：${input.providerKey}/${input.label}`,
        });
      }
      throw err;
    }
    await this.writeAuditFailOpen("credential.create", saved, {}, actor);
    return this.toView(saved);
  }

  /** 我的凭据列表（掩码 + 元数据；含 version / refreshState / 过期判定）。 */
  async list(
    actor: CredentialActor,
    page?: number,
    pageSize?: number,
    filter?: {
      kind?: CredentialKind;
      status?: "active" | "revoked" | "expired";
    },
  ): Promise<PaginatedEnvelope<UserCredentialView>> {
    const pageNo = clampPage(page);
    const size = clampPageSize(pageSize);
    // payloadEnc 是 select:false 的密文列，读面要键名做掩码，故显式 addSelect
    // ——不写就是「掩码永远只有空对象」这种静默降级。
    const qb = this.repo
      .createQueryBuilder("c")
      .addSelect("c.payloadEnc")
      .where("c.userId = :userId", { userId: actor.userId });
    if (filter?.kind) qb.andWhere("c.kind = :kind", { kind: filter.kind });
    if (filter?.status === "revoked") qb.andWhere("c.revokedAt IS NOT NULL");
    if (filter?.status === "active") {
      qb.andWhere("c.revokedAt IS NULL").andWhere(
        "(c.expiresAt IS NULL OR c.expiresAt > CURRENT_TIMESTAMP)",
      );
    }
    if (filter?.status === "expired") {
      qb.andWhere(
        "c.expiresAt IS NOT NULL AND c.expiresAt <= CURRENT_TIMESTAMP",
      );
    }
    const [rows, total] = await qb
      .orderBy("c.createdAt", "DESC")
      .addOrderBy("c.id", "DESC")
      .skip((pageNo - 1) * size)
      .take(size)
      .getManyAndCount();
    return paginate(
      rows.map((row) => this.toView(row)),
      total,
      pageNo,
      size,
    );
  }

  /**
   * 轮换 payload：`version + 1`、`refreshState` 回 `none`、已撤销的行命中 0 行。
   *
   * 已撤销 ⇒ 与不存在同形（不给已撤销的凭据续命）。`expiresAt` 省略 = 沿用原值：
   * 轮换换的是密钥，不是有效期；要改有效期就显式给。
   */
  async rotate(
    actor: CredentialActor,
    credentialId: string,
    input: { payload: unknown; expiresAt?: string },
  ): Promise<UserCredentialView> {
    this.assertEncryptionAvailable();
    const payloadEnc = this.encryptPayload(input.payload);
    // 条件写：`revokedAt IS NULL` 与 `version + 1` 在同一条语句里求值 ⇒ 撤销与轮换
    // 并发时只有一条能落地，不存在「已撤销又被续命」的窗口（ADR-026）。
    const patch: QueryDeepPartialEntity<UserCredential> = {
      payloadEnc,
      refreshState: "none",
      version: () => '"version" + 1',
      updatedAt: () => "now()",
    };
    if (input.expiresAt !== undefined) {
      patch.expiresAt = this.parseExpiresAt(input.expiresAt, null);
    }
    const result = await this.repo
      .createQueryBuilder()
      .update(UserCredential)
      .set(patch)
      .where("id = :id", { id: credentialId })
      .andWhere('"userId" = :userId', { userId: actor.userId })
      .andWhere('"revokedAt" IS NULL')
      .execute();
    if (!result.affected) return notFound(credentialId);
    const row = await this.loadWithPayload(actor.userId, credentialId);
    if (!row) return notFound(credentialId);
    await this.writeAuditFailOpen(
      "credential.rotate",
      row,
      { version: row.version },
      actor,
    );
    return this.toView(row);
  }

  /**
   * 撤销（终态）：写 `revokedAt` + `version + 1`，审计失败即请求失败。
   *
   * 重复撤销幂等返回（不重复写审计）：撤销是幂等目标，不该让「网络重试」变成一个错误。
   */
  async revoke(
    actor: CredentialActor,
    credentialId: string,
    reason?: string,
  ): Promise<void> {
    const revokeReason = normalizeRevokeReason(reason);
    const result = await this.repo.update(
      { id: credentialId, userId: actor.userId, revokedAt: IsNull() },
      {
        revokedAt: new Date(),
        revokeReason: revokeReason ?? null,
        version: () => '"version" + 1',
      },
    );
    if (!result.affected) {
      const existing = await this.repo.findOne({
        where: { id: credentialId, userId: actor.userId },
      });
      // 不存在 / 别人的 ⇒ 同形报错；已撤销 ⇒ 幂等成功（首次撤销已写过审计）。
      if (!existing) return notFound(credentialId);
      return;
    }
    const row = await this.repo.findOne({
      where: { id: credentialId, userId: actor.userId },
    });
    if (!row) return notFound(credentialId);
    // 可追责动作：不 catch。审计写失败必须让请求失败（不许 fail-open）。
    await this.audit.log({
      userId: actor.userId,
      username: actor.username,
      action: "credential.revoke",
      resource: "credential",
      resourceId: row.id,
      detail: {
        providerKey: row.providerKey,
        label: row.label,
        version: row.version,
        reason: revokeReason,
      },
      ip: actor.ip,
    });
  }

  /** 授权：把凭据授给某主体，并限定可打主机（逐项校验，任一项不合格整请求拒）。 */
  async createGrant(
    actor: CredentialActor,
    credentialId: string,
    input: {
      subjectKind: GrantSubjectKind;
      subjectId: string;
      allow: string[];
      expiresAt?: string;
    },
  ): Promise<CredentialGrantView> {
    const { normalized, invalid: rejected } = normalizeAllowEntries(
      input.allow ?? [],
    );
    if (rejected.length > 0) {
      return invalid(
        `allow 白名单存在不合格项（只接受 host[:port] 或 http(s)://host[:port]）：${rejected
          .slice(0, 5)
          .join(", ")}`,
      );
    }
    if (normalized.length === 0) {
      // 空集不构成授权证据（对齐 capability-scope 的空集 fail-closed 口径）。
      return invalid("allow 白名单不得为空");
    }
    const credential = await this.loadOwned(actor.userId, credentialId);
    const grant = this.grantRepo.create({
      credentialId,
      subjectKind: input.subjectKind,
      subjectId: input.subjectId,
      allow: normalized,
      expiresAt: this.parseExpiresAt(input.expiresAt, null),
    });
    let saved: CredentialGrant;
    try {
      // adr-026-exempt: 创建路径 INSERT
      saved = await this.grantRepo.save(grant);
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new AppError(ErrorCode.RESOURCE_EXISTS, {
          detail: `该主体已有一份生效中的授权（${ACTIVE_GRANT_CONSTRAINT}）`,
        });
      }
      throw err;
    }
    await this.writeAuditFailOpen(
      "credential.grant",
      credential,
      {
        grantId: saved.id,
        subjectKind: saved.subjectKind,
        subjectId: saved.subjectId,
        allow: saved.allow,
      },
      actor,
    );
    return this.toGrantView(saved);
  }

  /** 列出某份本人凭据的授权记录（SQL 分页；credentialId 默认 select:false 需显式选）。 */
  async listGrants(
    actor: CredentialActor,
    credentialId: string,
    page?: number,
    pageSize?: number,
  ): Promise<PaginatedEnvelope<CredentialGrantView>> {
    await this.loadOwned(actor.userId, credentialId);
    const pageNo = clampPage(page);
    const size = clampPageSize(pageSize);
    const [rows, total] = await this.grantRepo
      .createQueryBuilder("g")
      .addSelect("g.credentialId")
      .where("g.credentialId = :credentialId", { credentialId })
      .orderBy("g.createdAt", "DESC")
      .addOrderBy("g.id", "DESC")
      .skip((pageNo - 1) * size)
      .take(size)
      .getManyAndCount();
    return paginate(
      rows.map((row) => this.toGrantView(row)),
      total,
      pageNo,
      size,
    );
  }

  /** 撤销一条授权（终态 `revokedAt`；重复撤销幂等）。 */
  async revokeGrant(
    actor: CredentialActor,
    credentialId: string,
    grantId: string,
  ): Promise<void> {
    const credential = await this.loadOwned(actor.userId, credentialId);
    const result = await this.grantRepo.update(
      { id: grantId, credentialId, revokedAt: IsNull() },
      { revokedAt: new Date() },
    );
    if (!result.affected) {
      const existing = await this.grantRepo.findOne({
        where: { id: grantId, credentialId },
      });
      if (!existing) return notFound(grantId);
      return;
    }
    await this.writeAuditFailOpen(
      "credential.grant.revoke",
      credential,
      { grantId },
      actor,
    );
  }

  /**
   * **唯一的解密入口**（P0-4 的消费点）。
   *
   * 校验顺序刻意从「最便宜且最不该泄露的」开始：存在/撤销/refreshState → 授权主体
   * → 主机白名单（纯比较）→ SSRF 闸（唯一一次 DNS）→ 解密 → 必要时自动刷新。
   * 任一不满足抛错，**没有** 「看不出来就放行」的分支。
   *
   * ## W3-1 自动刷新
   *
   * `kind=oauth2` 且含 `refreshToken`、access token 已过期或距过期不足安全余量、
   * 且 `refreshState !== 'failed'` 时，先经 `CredentialRefreshService` 续期再返回
   * 新 access token；无 refreshToken 且已过期按原过期语义抛错。刷新前先完成授权
   * 与白名单校验——不给没有 grant 的主体花一次远端刷新调用。
   */
  async resolveForSubject(
    input: ResolveCredentialInput,
  ): Promise<ResolvedCredential> {
    const credential = await this.repo
      .createQueryBuilder("c")
      .addSelect("c.payloadEnc")
      .where("c.id = :id", { id: input.credentialId })
      .getOne();
    if (!credential) return notFound(input.credentialId);
    if (credential.revokedAt) return notFound(input.credentialId);
    if (credential.refreshState === "failed") {
      // 不降级用旧 access token 继续打 provider：那会把「账号被踢」掩盖成一串 401。
      throw new AppError(ErrorCode.RELATED_RESOURCE_NOT_FOUND, {
        resource: "user_credential",
        credentialId: input.credentialId,
        reason: "refresh_failed",
      });
    }
    const grant = await this.grantRepo.findOne({
      where: {
        credentialId: input.credentialId,
        subjectKind: input.subjectKind,
        subjectId: input.subjectId,
        revokedAt: IsNull(),
      },
    });
    if (!grant) return notFound(input.credentialId);
    if (isExpired(grant.expiresAt)) return notFound(input.credentialId);
    if (!grantAllowsHost(grant.allow, input.host)) {
      return invalid(`host 不在该授权的白名单内：${String(input.host)}`);
    }
    const url = hostTargetToUrl(input.host);
    if (!url) return invalid("host 形态非法");
    // 凭据出站前的主机闸（含 DNS 逐地址判内网）。「因为是我的凭据所以放行」不成立。
    await assertSafeHttpUrl(url, {
      allowPrivateNetwork: input.allowPrivateNetwork === true,
    });
    let payload = this.decryptPayload(credential.payloadEnc);
    let expiresAt = credential.expiresAt;
    let version = credential.version;

    if (
      this.refreshService?.needsRefresh(credential.kind, payload, expiresAt)
    ) {
      const auditActor = this.auditActorForSubject(input);
      const refreshed = await this.refreshService.refresh(
        credential,
        auditActor,
      );
      payload = refreshed.payload;
      expiresAt = refreshed.expiresAt;
      version = refreshed.version;
    }

    // 刷新后仍过期（无 refreshToken / 刷新未落地）：按原过期语义拒绝，不回落旧令牌。
    if (isExpired(expiresAt)) return notFound(input.credentialId);

    await this.touchLastUsed(credential, new Date());
    return {
      credentialId: credential.id,
      providerKey: credential.providerKey,
      kind: credential.kind,
      scopes: credential.scopes,
      payload,
      expiresAt,
      version,
      grantId: grant.id,
    };
  }

  /**
   * 供 MCP 绑定侧校验：凭据存在且未撤销（不存在 / 已撤销同形 422）。
   * 授权主体校验仍在调用时经 `resolveForSubject` 收口，这里只验行可用性。
   */
  async getForBinding(credentialId: string): Promise<UserCredential> {
    const row = await this.repo.findOneBy({ id: credentialId });
    if (!row || row.revokedAt) return notFound(credentialId);
    return row;
  }

  /**
   * 所有者手动刷新凭据（`POST /me/credentials/:id/refresh`）。
   * 与自动刷新共用同一闭环；返回最新掩码视图。
   */
  async refreshOwned(
    actor: CredentialActor,
    credentialId: string,
  ): Promise<UserCredentialView> {
    this.assertEncryptionAvailable();
    if (!this.refreshService) {
      throw new AppError(ErrorCode.DEPENDENCY_UNAVAILABLE, {
        reason: "凭据刷新服务未装配",
      });
    }
    const row = await this.loadWithPayload(actor.userId, credentialId);
    if (!row) return notFound(credentialId);
    const payload = this.decryptPayload(row.payloadEnc);
    if (!payload.refreshToken) {
      return invalid("凭据缺少 refreshToken，无法手动刷新");
    }
    await this.refreshService.refresh(row, actor);
    const reloaded = await this.loadWithPayload(actor.userId, credentialId);
    if (!reloaded) return notFound(credentialId);
    return this.toView(reloaded);
  }

  /** 由授权主体构造审计留痕用的操作者（resolve 路径无 HTTP actor）。 */
  private auditActorForSubject(input: ResolveCredentialInput): CredentialActor {
    return {
      userId: input.subjectKind === "user" ? Number(input.subjectId) || 0 : 0,
      username: `${input.subjectKind}:${input.subjectId}`,
    };
  }

  // ── 内部件 ────────────────────────────────────────────────────────────

  private assertEncryptionAvailable(): void {
    if (!this.secrets.encryptionEnabled) {
      // 凭据库退化成明文表比没有这张表更糟：宁可写不进去，返回可重试的 503。
      throw new AppError(ErrorCode.DEPENDENCY_UNAVAILABLE, {
        reason: "SEC_SECRETS_KEY 未配置，凭据库拒绝以明文落库",
      });
    }
  }

  private encryptPayload(payload: unknown): Record<string, unknown> {
    const validated = validateCredentialPayload(payload);
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(validated)) {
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
      // 解不开 = 密钥换了/信封坏了，属于部署故障：如实报错，绝不回落「空 payload 也算成功」。
      throw new AppError(ErrorCode.DEPENDENCY_UNAVAILABLE, {
        reason: "凭据解密失败（SEC_SECRETS_KEY 变更或信封损坏）",
      });
    }
    return out;
  }

  private parseExpiresAt(
    raw: string | undefined,
    fallback: Date | null,
  ): Date | null {
    if (raw === undefined) return fallback;
    const at = new Date(raw);
    if (Number.isNaN(at.getTime())) return invalid("expiresAt 不是合法时间");
    return at;
  }

  private async loadOwned(
    userId: number,
    credentialId: string,
  ): Promise<UserCredential> {
    const row = await this.repo.findOne({
      where: { id: credentialId, userId },
    });
    if (!row) return notFound(credentialId);
    return row;
  }

  private async loadWithPayload(
    userId: number,
    credentialId: string,
  ): Promise<UserCredential | null> {
    return this.repo
      .createQueryBuilder("c")
      .addSelect("c.payloadEnc")
      .where("c.id = :id", { id: credentialId })
      .andWhere("c.userId = :userId", { userId })
      .getOne();
  }

  /** `lastUsedAt` 节流更新：失败不影响本次解密（它是计量，不是授权证据）。 */
  private async touchLastUsed(row: UserCredential, now: Date): Promise<void> {
    if (
      row.lastUsedAt &&
      now.getTime() - row.lastUsedAt.getTime() < LAST_USED_THROTTLE_MS
    ) {
      return;
    }
    try {
      await this.repo.update(
        { id: row.id, revokedAt: IsNull() },
        { lastUsedAt: now },
      );
    } catch (err) {
      this.logger.warn(
        `lastUsedAt 写入失败（不影响解密）：${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  private async writeAuditFailOpen(
    action: string,
    row: UserCredential,
    detail: Record<string, unknown>,
    actor: CredentialActor,
  ): Promise<void> {
    try {
      await this.audit.log({
        userId: actor.userId,
        username: actor.username,
        action,
        resource: "credential",
        resourceId: row.id,
        detail: {
          providerKey: row.providerKey,
          label: row.label,
          version: row.version,
          ...detail,
        },
        ip: actor.ip,
      });
    } catch (err) {
      this.logger.warn(
        `审计写入失败（${action}，已落库，不阻塞）：${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  private toView(row: UserCredential): UserCredentialView {
    return {
      id: row.id,
      providerKey: row.providerKey,
      label: row.label,
      kind: row.kind,
      // maskSecretsObject 是读面的唯一掩码实现（不自写第二套规则）。
      payloadMasked:
        (maskSecretsObject(row.payloadEnc) as Record<string, unknown>) ?? {},
      scopes: row.scopes,
      expiresAt: row.expiresAt,
      expired: isExpired(row.expiresAt),
      refreshState: row.refreshState,
      version: row.version,
      revokedAt: row.revokedAt,
      revokeReason: row.revokeReason,
      lastUsedAt: row.lastUsedAt,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  private toGrantView(row: CredentialGrant): CredentialGrantView {
    return {
      id: row.id,
      credentialId: row.credentialId,
      subjectKind: row.subjectKind,
      subjectId: row.subjectId,
      allow: row.allow,
      expiresAt: row.expiresAt,
      expired: isExpired(row.expiresAt),
      revokedAt: row.revokedAt,
      createdAt: row.createdAt,
    };
  }
}
