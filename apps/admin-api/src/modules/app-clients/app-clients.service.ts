import { Injectable, Logger } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { IsNull, Raw, Repository } from "typeorm";
import { AppError } from "../../common/errors/app-error";
import {
  paginate,
  type PaginatedEnvelope,
} from "../../common/dto/pagination.dto";
import { AuditService, escapeLikePattern } from "../audit/audit.service";
import {
  AppClient,
  isAppClientUsable,
  type AppClientStatus,
} from "./entities/app-client.entity";
import {
  generateClientCredentials,
  verifyClientSecret,
} from "./app-client-secret.util";
import {
  checkRedirectUriList,
  decideRedirect,
  isRedirectUriListRejected,
  type RedirectDecision,
} from "./app-client-redirect.util";

/** 审计用操作者（管理员面；与被操作客户的 owner 不一定相同）。 */
export interface AppClientActor {
  userId: number;
  username?: string | null;
  ip?: string | null;
}

export interface CreateAppClientInput {
  name: string;
  /** 归属人；省略 = 操作者自己。 */
  ownerUserId?: number | null;
  redirectUris: readonly unknown[];
  actor: AppClientActor;
}

export interface ListAppClientsQuery {
  page: number;
  pageSize: number;
  status?: AppClientStatus;
  name?: string;
}

/** 对外视图：**没有 secretHash**（它连字段都不存在于本接口里）。 */
export interface AppClientView {
  id: string;
  name: string;
  clientId: string;
  secretPrefix: string;
  redirectUris: string[];
  ownerUserId: number;
  status: AppClientStatus;
  createdBy: number | null;
  revokedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

/** PG 唯一约束冲突（23505）。 */
const PG_UNIQUE_VIOLATION = "23505";

/**
 * 名称模糊过滤的 ILIKE 模式串（`%` 与 `_` 先转义）。
 *
 * 抽成导出纯函数而不是内联：转义规则错了会「静默多返回几行」，而列表页多几行
 * 极难被发现——只有单测能钉住。转义实现复用 audit 域的单一实现。
 */
export function appClientNamePattern(name: string): string {
  return `%${escapeLikePattern(name.trim())}%`;
}

function isUniqueViolation(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    (err as { code?: unknown }).code === PG_UNIQUE_VIOLATION
  );
}

/**
 * 接入客户端（第三方接入方）的注册表服务。
 *
 * ## 撤销即拒绝：拒绝点清单（写在这里，改代码时对着核）
 *
 * `revoke()` 把 `status` 置 `revoked` 并写 `revokedAt`（同一条件 UPDATE，
 * 谓词 = `status='active'`），此后**四个入口**全部拒绝：
 *   ① `updateRedirectUris()` —— 先过 `isAppClientUsable` → `APP_CLIENT_REVOKED`(409)，
 *      再做条件 UPDATE（谓词含 `status='active'`，与撤销并发时也只会有一方赢）；
 *   ② `decideRedirect()`（`app-client-redirect.util.ts`）—— 首判客户端活性，
 *      撤销后**任何回调地址**都返回 `client_revoked`，与白名单内容无关；
 *   ③ `verifySecret()` —— 撤销后client_secret 校验恒 `false`（即使哈希仍匹配）；
 *   ④ 将来的授权码/刷新令牌入口必须以 ①③ 的同两个判据为前提（不存在
 *      「令牌已签发就继续可用」的旁路——这是 P0-5 要求的「撤销是终态」）。
 *
 * ## 审计
 *
 * 注册 / 撤销 / 变更回调白名单三处都落审计，`detail` 里**只有** name / clientId /
 * secretPrefix / 白名单前后值 —— **绝不写 secret 明文或哈希**（secretPrefix 就是
 * 全仓凭据审计的既有口径，见 `apikey.create`）。
 *
 * ## 写入纪律（ADR-026 / check-conditional-writes）
 *
 * 创建走 `insert()`（不整行 `save()`：`save` 是整行回写形态，本表虽无并发
 * 读改写风险，但计数棘轮不允许新增整行 save 站点）；状态与白名单改写一律
 * **列级 + 带前置状态谓词**的 `update()`。
 */
@Injectable()
export class AppClientsService {
  private readonly logger = new Logger(AppClientsService.name);

  constructor(
    @InjectRepository(AppClient)
    private readonly repo: Repository<AppClient>,
    private readonly auditService: AuditService,
  ) {}

  // ─── Management（全部 ADMIN 面，JWT-only）─────────────────────────────────

  /**
   * 注册接入客户端。明文 secret 只在返回值里出现一次。
   *
   * 名称冲突两道闸：先查（给出友好 409）+ 撞唯一约束兜底（并发注册同名时
   * 23505 → 同一个码）。不依赖「先查后写」的原子性。
   */
  async create(
    input: CreateAppClientInput,
  ): Promise<{ appClient: AppClientView; secret: string }> {
    const name = input.name.trim();
    if (name.length === 0) {
      throw new AppError("VALIDATION_FAILED", {
        detail: "name cannot be blank",
      });
    }
    const checked = checkRedirectUriList(input.redirectUris);
    if (isRedirectUriListRejected(checked)) {
      throw new AppError("APP_CLIENT_REDIRECT_URI_INVALID", {
        index: checked.index + 1,
        reason: checked.reason,
      });
    }
    const existing = await this.repo.findOne({ where: { name } });
    if (existing) {
      throw new AppError("APP_CLIENT_NAME_CONFLICT", { name });
    }
    const { clientId, secret } = generateClientCredentials();
    const ownerUserId = input.ownerUserId ?? input.actor.userId;
    let inserted: { id: string };
    try {
      const result = await this.repo.insert({
        name,
        clientId,
        secretHash: secret.secretHash,
        secretPrefix: secret.secretPrefix,
        redirectUris: checked.uris,
        ownerUserId,
        status: "active",
        createdBy: input.actor.userId,
        revokedAt: null,
      });
      inserted = result.identifiers[0] as { id: string };
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new AppError("APP_CLIENT_NAME_CONFLICT", { name });
      }
      throw err;
    }
    const row = await this.repo.findOneByOrFail({ id: inserted.id });
    await this.safeAudit({
      userId: input.actor.userId,
      username: input.actor.username ?? undefined,
      action: "appclient.create",
      resource: "app_client",
      resourceId: row.id,
      detail: {
        name: row.name,
        clientId: row.clientId,
        secretPrefix: row.secretPrefix,
        ownerUserId: row.ownerUserId,
        createdBy: row.createdBy,
        redirectUris: row.redirectUris,
      },
      ip: input.actor.ip ?? undefined,
    });
    return { appClient: this.toView(row), secret: secret.plaintext };
  }

  /** 分页列表（信封形状与 `paginate()` 逐字一致）。 */
  async list(
    query: ListAppClientsQuery,
  ): Promise<PaginatedEnvelope<AppClientView>> {
    const where: Record<string, unknown> = {};
    if (query.status) where.status = query.status;
    const name = query.name?.trim();
    if (name) {
      // ILIKE 元字符必须先转义（复用 audit 的单一实现），否则名称里的 `_` 会被
      // 当成「任意单字符」、`%` 会匹配全部，于是搜出一批无关行。
      where.name = Raw((alias) => `${alias} ILIKE :name`, {
        name: appClientNamePattern(name),
      });
    }
    const page = query.page;
    const pageSize = query.pageSize;
    const [rows, total] = await this.repo.findAndCount({
      where,
      order: { createdAt: "DESC", id: "DESC" },
      skip: (page - 1) * pageSize,
      take: pageSize,
    });
    return paginate(
      rows.map((r) => this.toView(r)),
      total,
      page,
      pageSize,
    );
  }

  /** 详情；不存在返回 null（controller 转 404）。 */
  async getById(id: string): Promise<AppClientView | null> {
    const row = await this.repo.findOne({ where: { id } });
    return row ? this.toView(row) : null;
  }

  /**
   * 整份替换回调白名单。
   *
   * 撤销后拒绝（终态）；条件 UPDATE 的谓词带 `status='active'`，因此「读时
   * active、写时已撤销」的并发窗口也不会写进去（affected=0 → 按已撤销上报）。
   */
  async updateRedirectUris(
    id: string,
    redirectUris: readonly unknown[],
    actor: AppClientActor,
  ): Promise<AppClientView | null> {
    const row = await this.repo.findOne({ where: { id } });
    if (!row) return null;
    if (!isAppClientUsable(row)) {
      throw new AppError("APP_CLIENT_REVOKED", { name: row.name });
    }
    const checked = checkRedirectUriList(redirectUris);
    if (isRedirectUriListRejected(checked)) {
      throw new AppError("APP_CLIENT_REDIRECT_URI_INVALID", {
        index: checked.index + 1,
        reason: checked.reason,
      });
    }
    const before = row.redirectUris ?? [];
    // adr-026-exempt: 列级 UPDATE 且 WHERE 含前置状态谓词（status='active'），
    // 与 revoke 的条件更新互斥；不存在「读旧状态→写回整行」的覆盖风险。
    const result = await this.repo.update(
      { id, status: "active" },
      { redirectUris: checked.uris, updatedAt: new Date() },
    );
    if (!result.affected) {
      // 只有「此刻已不是 active」能让条件更新落空（row 刚被撤销）。
      throw new AppError("APP_CLIENT_REVOKED", { name: row.name });
    }
    await this.safeAudit({
      userId: actor.userId,
      username: actor.username ?? undefined,
      action: "appclient.update_redirect_uris",
      resource: "app_client",
      resourceId: id,
      detail: {
        name: row.name,
        clientId: row.clientId,
        before,
        after: checked.uris,
      },
      ip: actor.ip ?? undefined,
    });
    const updated = await this.repo.findOne({ where: { id } });
    return updated ? this.toView(updated) : null;
  }

  /**
   * 撤销（**终态**，不提供恢复）。
   *
   * 幂等：已撤销的行再撤一次返回同一视图、不重复落审计（弱化「撤销了几次」
   * 这类噪声）；不存在返回 null（controller 转 404）。
   *
   * 为什么用条件 UPDATE 而不是先读后写：读到的 `active` 与写入之间可能已被
   * 另一个管理员撤销，条件更新让「谁先写谁赢」在 DB 层判定（affected=0 即说明
   * 别人已经撤销），审计因此只会在真正发生状态迁移时落一条。
   */
  async revoke(
    id: string,
    actor: AppClientActor,
  ): Promise<AppClientView | null> {
    const revokedAt = new Date();
    // adr-026-exempt: 状态列撤销走条件 UPDATE（WHERE status='active'），
    // 前置状态进谓词，不需要先读后写；并发重复撤销由同一谓词仲裁。
    const result = await this.repo.update(
      { id, status: "active" },
      { status: "revoked", revokedAt, updatedAt: revokedAt },
    );
    const row = await this.repo.findOne({ where: { id } });
    if (!row) return null;
    if (result.affected) {
      await this.safeAudit({
        userId: actor.userId,
        username: actor.username ?? undefined,
        action: "appclient.revoke",
        resource: "app_client",
        resourceId: id,
        detail: {
          name: row.name,
          clientId: row.clientId,
          secretPrefix: row.secretPrefix,
          revokedAt: revokedAt.toISOString(),
        },
        ip: actor.ip ?? undefined,
      });
    }
    return this.toView(row);
  }

  /**
   * 校验 client_secret —— **将来的令牌端点唯一允许的比对入口**。
   *
   * 撤销即失败（`isAppClientUsable` 先判），哈希比对走常数时间实现。
   * 本切片没有令牌端点，这个方法是把「同一套哈希与比对工具」落到可被后续
   * 切片直接消费的位置，并有单测覆盖（含撤销后恒 false 的反证）。
   */
  async verifySecret(clientId: string, plaintext: string): Promise<boolean> {
    // secretHash 是 `select: false`（见实体头注）：唯一需要它的路径在此显式列 select，
    // 其余读面（列表/详情/回调判定）拿不到哈希。
    const row = await this.repo.findOne({
      where: { clientId },
      select: {
        id: true,
        clientId: true,
        status: true,
        revokedAt: true,
        secretHash: true,
      },
    });
    if (!row || !isAppClientUsable(row)) return false;
    return verifyClientSecret(plaintext, row.secretHash);
  }

  /** 回调判定（薄封装：把「按 clientId 取行」与纯判定接起来）。 */
  async checkRedirect(
    clientId: string,
    candidate: unknown,
  ): Promise<RedirectDecision> {
    const row = await this.repo.findOne({ where: { clientId } });
    // 不存在就是不存在：**不**伪装成 client_revoked（这个 reason 只进服务端日志/
    // 拒绝码，不对第三方暴露资源是否先存在过，所以没有枚举压力）。
    if (!row) return { allowed: false, reason: "unknown_client" };
    return decideRedirect(row, candidate);
  }

  // ─── Housekeeping ───────────────────────────────────────────────────────

  /**
   * 活性查询的补充读面：`revokedAt IS NULL` 的活跃行（供将来的「哪些接入方
   * 还在用」聚合页与清理判定复用，不暴露给 REST）。
   */
  async countActive(): Promise<number> {
    return this.repo.count({
      where: { status: "active", revokedAt: IsNull() },
    });
  }

  private toView(row: AppClient): AppClientView {
    return {
      id: row.id,
      name: row.name,
      clientId: row.clientId,
      secretPrefix: row.secretPrefix,
      redirectUris: row.redirectUris ?? [],
      ownerUserId: row.ownerUserId,
      status: row.status,
      createdBy: row.createdBy,
      revokedAt: row.revokedAt,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  /** 审计失败不打断主流程（既有 fail-open 纪律，同 `apikey.*`）。 */
  private async safeAudit(
    payload: Parameters<AuditService["log"]>[0],
  ): Promise<void> {
    try {
      await this.auditService.log(payload);
    } catch (err) {
      this.logger.warn(`appclient audit write failed: ${String(err)}`);
    }
  }
}
