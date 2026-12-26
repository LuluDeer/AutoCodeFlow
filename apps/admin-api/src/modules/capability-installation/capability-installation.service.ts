import { Inject, Injectable, Logger, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { In, IsNull, type Repository } from "typeorm";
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
import { uniqueConstraintName } from "../../common/utils/pg-unique-violation.util";
import { AuditService } from "../audit/audit.service";
import { CapabilityService } from "../capability/capability.service";
import { Capability } from "../capability/entities/capability.entity";
import { canAutoUpdate } from "../capability/source-policy";
import type { InstallCapabilityDto } from "./dto/install-capability.dto";
/**
 * 读面过滤的结构形态（HTTP DTO 与进程内调用共用；`page/pageSize` 可缺省，
 * 由 pagination-bounds 统一钳制）。进程内调用方（`listMine`、未来 MCP 工具）
 * 不必伪造一个完整的 `ListInstallationsQueryDto`。
 */
export interface InstallationListQuery {
  scopeType?: string;
  scopeId?: string;
  page?: number;
  pageSize?: number;
}
import {
  CapabilityInstallation,
  type CapabilityInstallationView,
} from "./entities/capability-installation.entity";
import {
  INSTALL_SCOPE_PORT,
  installedByKey,
  isScopeAccessible,
  viewerOf,
  type InstallationActor,
  type InstallScopePort,
} from "./install-scope";
import { CapabilityVersionHistoryService } from "./capability-version-history.service";
import {
  deepEqualJson,
  normalizeConfigSnapshot,
  redactConfigSnapshot,
} from "./revision-diff.util";

/** 部分唯一索引名（幂等安装的仲裁点；并发同时装时用它把 23505 归因回既有行）。 */
const ACTIVE_UNIQUE_CONSTRAINT = "uq_capability_installations_active";

/** 入参形态失败统一抛此码（与 capability.service 同姿态）。 */
const invalid = (detail: string): never => {
  throw new AppError("VALIDATION_FAILED", { detail });
};

/** 作用域越权/目标不存在统一 404（不透露目标是否存在）。 */
const scopeDenied = (): never => {
  throw new AppError(ErrorCode.CAPABILITY_INSTALL_SCOPE_DENIED);
};

interface ScopeTarget {
  scopeType: string;
  scopeId: string;
}

/**
 * R38 / P0-4：安装（订阅）语义的服务层。
 *
 * ## 与"启停"的分工
 *
 * `capabilities.enabled` 是注册表治理位（ADMIN 的启停），本服务**不碰它**：
 * 安装只往 `capability_installations` 写一行，卸载只是写 `uninstalledAt`。
 *
 * ## 安装 ≠ 放宽 managed（ADR-040 §2）
 *
 * 本服务**零**授权含义：不写 `capabilities`、不改 `scope`、不产生任何"已授权"信号。
 * 命中 managed 名单的能力安装后仍不可由用户 disable——`inprocess-gate` 的
 * `hasManagedAuthorization` 依旧是唯一授权证据，安装行不是第二证据源。
 * 反证用例见 `__tests__/capability-installation.service.spec.ts` 的「managed 钉住」段。
 *
 * ## 幂等
 *
 * 同一 `(capabilityId, scopeType, scopeId)` 的重复安装**不产生第二行**：先查 active 行，
 * 命中即原样返回；并发两条同时到达时由部分唯一索引仲裁，23505 被归因回既有行
 * （而不是把并发当成冲突报给用户）。
 */
@Injectable()
export class CapabilityInstallationService {
  private readonly logger = new Logger(CapabilityInstallationService.name);

  constructor(
    @InjectRepository(CapabilityInstallation)
    private readonly repo: Repository<CapabilityInstallation>,
    @InjectRepository(Capability)
    private readonly capRepo: Repository<Capability>,
    private readonly capabilities: CapabilityService,
    @Inject(INSTALL_SCOPE_PORT)
    private readonly scope: InstallScopePort,
    @Optional()
    private readonly audit: AuditService | null = null,
    @Optional()
    private readonly versionHistory: CapabilityVersionHistoryService | null = null,
  ) {}

  /** 安装到我 / 我的项目 / 我的数字员工；同目标重复安装幂等返回既有行。 */
  async install(
    key: string,
    dto: InstallCapabilityDto,
    actor: InstallationActor,
  ): Promise<CapabilityInstallationView> {
    if (typeof key !== "string" || key.length === 0) {
      invalid("key must be a non-empty string");
    }
    // 目录可见性先裁决：看不见的能力连"装"这个动作都不该知道它存在。
    const cap = await this.capabilities.findVisibleByKey(key, viewerOf(actor));
    const scope = this.resolveInstallScope(dto, actor);
    const version = this.resolveVersion(dto, cap);
    await this.assertScopeAccessible(scope.scopeType, scope.scopeId, actor);

    const existing = await this.findActive(cap.id, scope);
    if (existing) return this.converge(existing, cap, version, dto, actor);

    const { row, created } = await this.insertActive(
      cap,
      scope,
      version,
      dto,
      actor,
    );
    if (created) {
      if (this.versionHistory) {
        await this.versionHistory.recordRevision({
          installationId: row.id,
          capabilityId: cap.id,
          version: row.version,
          action: "install",
          configSnapshot: row.configSnapshot,
          changeNote: dto.changeNote ?? null,
          actor,
        });
      }
      await this.writeAudit("capability.install", row, { key: cap.key }, actor);
    }
    return this.toView(row, cap);
  }

  /** 卸载（软删）：写 `uninstalledAt`；已卸载的再卸载幂等返回，不重复写审计。 */
  async uninstall(
    id: string,
    actor: InstallationActor,
  ): Promise<CapabilityInstallationView> {
    if (typeof id !== "string" || id.length === 0) {
      invalid("id must be a non-empty string");
    }
    const row = await this.repo.findOne({ where: { id } });
    if (!row) throw new AppError(ErrorCode.CAPABILITY_INSTALLATION_NOT_FOUND);
    // 不属于我的安装与不存在共用同一个 404（不透露存在性）。
    await this.assertScopeAccessible(row.scopeType, row.scopeId, actor);
    const cap = await this.capabilities.findOne(row.capabilityId);
    if (!row.uninstalledAt) {
      // ADR-026：把「读到的状态」挪进 WHERE——期间被别人卸载过就命中 0 行，
      // 让位（幂等返回、不重复写审计），而不是整行 save 把别人的写入盖回去。
      const uninstalledAt = new Date();
      const res = await this.repo.update(
        { id: row.id, uninstalledAt: IsNull() },
        { uninstalledAt },
      );
      if (res.affected) {
        row.uninstalledAt = uninstalledAt;
        await this.writeAudit(
          "capability.uninstall",
          row,
          { key: cap.key },
          actor,
        );
      } else {
        this.logger.warn(
          `capability installation ${row.id} 已在校验后被卸载，本次卸载让位（幂等）`,
        );
        const latest = await this.repo.findOne({ where: { id: row.id } });
        if (latest) return this.toView(latest, cap);
      }
    }
    return this.toView(row, cap);
  }

  /**
   * 按作用域列安装行（只列**在装**行：卸载过的行是历史，不是"我装了它"）。
   *
   * 缺省收窄到本人的 user 作用域；ADMIN 不传 `scopeType` 时可看全部（治理读面）。
   */
  async list(
    query: InstallationListQuery | undefined,
    actor: InstallationActor,
  ): Promise<PaginatedEnvelope<CapabilityInstallationView>> {
    const page = clampPage(query?.page);
    const pageSize = clampPageSize(query?.pageSize);
    const scope = await this.resolveReadScope(query ?? {}, actor);
    const [rows, total] = await this.repo.findAndCount({
      where: {
        ...(scope ?? {}),
        uninstalledAt: IsNull(),
      },
      order: { installedAt: "DESC", id: "DESC" },
      skip: (page - 1) * pageSize,
      take: pageSize,
    });
    return paginate(await this.attachCapabilities(rows), total, page, pageSize);
  }

  /** `GET /me/installations`：我自己的 user 作用域安装（与 list 同一份实现，免两套口径）。 */
  listMine(
    actor: InstallationActor,
    page?: number,
    pageSize?: number,
  ): Promise<PaginatedEnvelope<CapabilityInstallationView>> {
    return this.list(
      { scopeType: "user", scopeId: String(actor.userId), page, pageSize },
      actor,
    );
  }

  // ---------------------------------------------------------------------------
  // 内部
  // ---------------------------------------------------------------------------

  /**
   * 安装目标的归一：user 作用域**只装本人**（连 ADMIN 也不代装——"装到别人名下"
   * 不是本端点要表达的关系，代管走项目/员工作用域）；project/employee 必须显式给目标。
   */
  private resolveInstallScope(
    dto: InstallCapabilityDto,
    actor: InstallationActor,
  ): ScopeTarget {
    const scopeType = dto?.scopeType;
    if (
      scopeType !== "user" &&
      scopeType !== "project" &&
      scopeType !== "employee"
    ) {
      invalid("scopeType must be one of user | project | employee");
    }
    const requested = dto.scopeId?.trim();
    if (scopeType === "user") {
      const self = String(actor.userId);
      if (requested && requested !== self) scopeDenied();
      return { scopeType, scopeId: self };
    }
    if (!requested) invalid(`scopeId is required for scopeType=${scopeType}`);
    return { scopeType, scopeId: requested };
  }

  /**
   * 版本归一：省略 = 当前版本；显式给了别的号 → 409。
   *
   * P0-2 的不可变版本历史尚未落地，此时"装 v1"没有任何可回放的发布物；接受它就是
   * 给用户一个装不回来的安装行。宁可如实拒绝。
   */
  private resolveVersion(dto: InstallCapabilityDto, cap: Capability): string {
    const requested = dto.version?.trim();
    if (!requested || requested === cap.version) return cap.version;
    throw new AppError(ErrorCode.CAPABILITY_INSTALL_VERSION_UNAVAILABLE);
  }

  /** 作用域可达性（读面与写面共用一份判据，避免两套口径漂移）。 */
  private async assertScopeAccessible(
    scopeType: string,
    scopeId: string,
    actor: InstallationActor,
  ): Promise<void> {
    const ok = await isScopeAccessible(this.scope, scopeType, scopeId, actor);
    if (!ok) scopeDenied();
  }

  /** 读面作用域：不传 scopeType ⇒ 本人 user 作用域（ADMIN 例外，见 list 头注）。 */
  private async resolveReadScope(
    query: InstallationListQuery,
    actor: InstallationActor,
  ): Promise<ScopeTarget | null> {
    const scopeType = query.scopeType;
    if (!scopeType) {
      if (actor.isAdmin) return null;
      return { scopeType: "user", scopeId: String(actor.userId) };
    }
    const scopeId = query.scopeId?.trim();
    if (!scopeId) invalid("scopeId is required when scopeType is given");
    await this.assertScopeAccessible(scopeType, scopeId, actor);
    return { scopeType, scopeId };
  }

  private findActive(
    capabilityId: string,
    scope: ScopeTarget,
  ): Promise<CapabilityInstallation | null> {
    return this.repo.findOne({
      where: {
        capabilityId,
        scopeType: scope.scopeType,
        scopeId: scope.scopeId,
        uninstalledAt: IsNull(),
      },
    });
  }

  /**
   * 已有在装行时的收敛：同版本幂等返回；版本不同则**就地升级**（同一行改写版本与
   * 指纹快照），不新起第二行。
   *
   * 为什么"再装一次"要收敛而不是拒绝：市场的语义是"这一格应该装着当前版本"，
   * 用户看到"有更新"时点的是同一个按钮。让升级成为第二种端点/第二种请求体，
   * 只会多一条没人测的路径；而**换的仍是同一行**这一点是可被审计/可回滚的。
   */
  private async converge(
    existing: CapabilityInstallation,
    cap: Capability,
    version: string,
    dto: InstallCapabilityDto,
    actor: InstallationActor,
  ): Promise<CapabilityInstallationView> {
    const previousConfig = normalizeConfigSnapshot(existing.configSnapshot);
    const nextConfig =
      dto.configSnapshot !== undefined
        ? normalizeConfigSnapshot(dto.configSnapshot)
        : previousConfig;
    const configChanged =
      dto.configSnapshot !== undefined &&
      !deepEqualJson(previousConfig, nextConfig);

    if (existing.version === version) {
      if (!configChanged) return this.toView(existing, cap);
      const res = await this.repo.update(
        { id: existing.id, version: existing.version, uninstalledAt: IsNull() },
        { configSnapshot: nextConfig },
      );
      if (!res.affected) {
        this.logger.warn(
          `capability installation ${existing.id} 已在校验后被并发修改或卸载，本次配置更新让位`,
        );
        const latest = await this.repo.findOne({ where: { id: existing.id } });
        if (!latest) {
          throw new AppError(ErrorCode.CAPABILITY_INSTALLATION_NOT_FOUND);
        }
        return this.toView(latest, cap);
      }
      existing.configSnapshot = nextConfig;
      if (this.versionHistory) {
        await this.versionHistory.ensureBaselineRevision({
          installationId: existing.id,
          capabilityId: cap.id,
          version: existing.version,
          configSnapshot: previousConfig,
          actor,
        });
        await this.versionHistory.recordRevision({
          installationId: existing.id,
          capabilityId: cap.id,
          version: existing.version,
          action: "config_update",
          configSnapshot: nextConfig,
          changeNote: dto.changeNote ?? null,
          actor,
        });
      }
      await this.writeAudit(
        "capability.config_update",
        existing,
        { key: cap.key },
        actor,
      );
      return this.toView(existing, cap);
    }

    const from = existing.version;
    const contentHash = cap.contentHash ?? null;
    // ADR-026：版本快照的改写带上「读到的版本」与「仍在装」两个前置条件。
    // 并发下另一条已把它升到别的版本 → 命中 0 行，让位并回到最新行，不覆盖别人。
    const res = await this.repo.update(
      { id: existing.id, version: from, uninstalledAt: IsNull() },
      { version, contentHash, configSnapshot: nextConfig },
    );
    if (!res.affected) {
      this.logger.warn(
        `capability installation ${existing.id} 已在校验后被并发升级或卸载，本次升级让位`,
      );
      const latest = await this.repo.findOne({ where: { id: existing.id } });
      if (!latest) {
        throw new AppError(ErrorCode.CAPABILITY_INSTALLATION_NOT_FOUND);
      }
      return this.toView(latest, cap);
    }
    existing.version = version;
    existing.contentHash = contentHash;
    existing.configSnapshot = nextConfig;
    if (this.versionHistory) {
      await this.versionHistory.ensureBaselineRevision({
        installationId: existing.id,
        capabilityId: cap.id,
        version: from,
        configSnapshot: previousConfig,
        actor,
      });
      await this.versionHistory.recordRevision({
        installationId: existing.id,
        capabilityId: cap.id,
        version,
        action: "upgrade",
        configSnapshot: nextConfig,
        changeNote: dto.changeNote ?? null,
        actor,
      });
    }
    await this.writeAudit(
      "capability.install",
      existing,
      {
        key: cap.key,
        upgradedFrom: from,
      },
      actor,
    );
    return this.toView(existing, cap);
  }

  /**
   * 落一行安装。并发两条同时到达时，部分唯一索引会拒掉第二条——
   * 这里把它归因回既有行（幂等），而不是把并发冲突抛给用户。
   */
  private async insertActive(
    cap: Capability,
    scope: ScopeTarget,
    version: string,
    dto: InstallCapabilityDto,
    actor: InstallationActor,
  ): Promise<{ row: CapabilityInstallation; created: boolean }> {
    const draft = this.repo.create({
      capabilityId: cap.id,
      version,
      contentHash: cap.contentHash ?? null,
      scopeType: scope.scopeType,
      scopeId: scope.scopeId,
      installedBy: installedByKey(actor),
      enabled: true,
      uninstalledAt: null,
      configSnapshot: normalizeConfigSnapshot(dto.configSnapshot),
    });
    try {
      // adr-026-exempt: 新建实体首次落库插入（非读取既有行后回写），不覆盖并发写入的既有状态
      return { row: await this.repo.save(draft), created: true };
    } catch (err) {
      if (uniqueConstraintName(err) === ACTIVE_UNIQUE_CONSTRAINT) {
        const raced = await this.findActive(cap.id, scope);
        if (raced) return { row: raced, created: false };
      }
      throw err;
    }
  }

  /** 批量补能力投影（一次 IN 查询，不做 N+1）。 */
  private async attachCapabilities(
    rows: CapabilityInstallation[],
  ): Promise<CapabilityInstallationView[]> {
    if (rows.length === 0) return [];
    const ids = [...new Set(rows.map((row) => row.capabilityId))];
    const caps = await this.capRepo.find({ where: { id: In(ids) } });
    const byId = new Map(caps.map((cap) => [cap.id, cap]));
    return rows.map((row) => {
      const cap = byId.get(row.capabilityId);
      // 外键是 ON DELETE CASCADE：能力行没了安装行也跟着没了，这里缺席只可能是
      // "读到了孤儿行"（脏数据）。如实报 404，不静默渲染一张空卡片。
      if (!cap) throw new AppError(ErrorCode.CAPABILITY_NOT_FOUND);
      return this.toView(row, cap);
    });
  }

  /**
   * 行 + 能力 → 读模型。`updateAvailable` 复用 `source-policy.canAutoUpdate`
   * （五源外部面 + 版本不同），**服务端判定**：前端只呈现三态，不自己重算。
   */
  private toView(
    row: CapabilityInstallation,
    cap: Capability,
  ): CapabilityInstallationView {
    return {
      id: row.id,
      capabilityId: row.capabilityId,
      capabilityKey: cap.key,
      capabilityLabel: cap.label,
      capabilityKind: cap.kind,
      capabilitySource: cap.source,
      version: row.version,
      contentHash: row.contentHash,
      scopeType: row.scopeType,
      scopeId: row.scopeId,
      installedBy: row.installedBy,
      installedAt: row.installedAt,
      enabled: row.enabled,
      uninstalledAt: row.uninstalledAt,
      latestVersion: cap.version,
      updateAvailable: canAutoUpdate(cap.source, row.version, cap.version),
      configSnapshot: redactConfigSnapshot(row.configSnapshot),
    };
  }

  /** 审计 fail-open：写失败只 warn，不改变已落库的安装结果（同 capability.service 口径）。 */
  private async writeAudit(
    action: string,
    row: CapabilityInstallation,
    detail: Record<string, unknown>,
    actor: InstallationActor,
  ): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log({
        userId: actor.userId,
        username: actor.username ?? undefined,
        action,
        resource: "capability-installation",
        resourceId: row.id,
        detail: {
          scopeType: row.scopeType,
          scopeId: row.scopeId,
          version: row.version,
          ...detail,
        },
      });
    } catch (err) {
      console.warn(
        `[CapabilityInstallationService] audit write failed for ${action}: ` +
          (err instanceof Error ? err.message : String(err)),
      );
    }
  }
}
