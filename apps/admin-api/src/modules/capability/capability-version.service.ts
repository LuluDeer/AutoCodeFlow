import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { IsNull, type EntityManager, type Repository } from "typeorm";
import { AppError } from "../../common/errors/app-error";
import { ErrorCode } from "../../common/errors/error-codes";
import { skillScanBlockedException } from "../../common/errors/catalog/skill-scan-codes";
import {
  isUniqueViolation,
  uniqueConstraintName,
} from "../../common/utils/pg-unique-violation.util";
import {
  DOMAIN_EVENTS,
  EVENT_SCHEMA_VERSION,
} from "../../common/events/domain-events";
import { DomainEventBus } from "../../common/services/domain-event-bus.service";
import { AuditService } from "../audit/audit.service";
import { capabilityContentHash } from "./capability-content-hash";
import { scanCapabilityManifest } from "./skill-security-scan.util";
import { Capability } from "./entities/capability.entity";
import {
  CapabilityVersion,
  type CapabilityVersionView,
} from "./entities/capability-version.entity";
import {
  VERSION_CHANGELOG_MAX_LENGTH,
  VERSION_STRING_MAX_LENGTH,
  YANK_REASON_MAX_LENGTH,
  type PublishCapabilityVersionDto,
  type RollbackCapabilityDto,
  type YankCapabilityVersionDto,
} from "./dto/capability-version.dto";

/** 唯一索引名（不可原地覆盖的仲裁点；并发同版本发布时用它把 23505 归因成 409）。 */
const VERSION_UNIQUE_CONSTRAINT =
  "ux_capability_versions_capability_id_version";

/**
 * 版本号形态：字母数字起头，其余为 [0-9A-Za-z._+-]（语义化版本 + prerelease/build）。
 * 不收 `/` 与空白：版本号会出现在 URL 路径段与审计详情里，两类字符在两边都是麻烦。
 */
const VERSION_RE = /^[0-9A-Za-z][0-9A-Za-z._+-]*$/;

/** 入参形态失败统一抛此码（与 capability.service 同姿态）。 */
/**
 * 入参形态失败统一抛此码（与 capability.service 逐字同形）。
 *
 * `const invalid: (detail: string) => never` 的**显式类型标注**不是风格问题：TS 只对
 * 「标注为 never 返回的 const」做控制流收窄，箭头函数自身写 `: never` 不生效 ⇒ 后续
 * `raw.trim()` 会因 `raw: unknown` 报 TS2339。
 */
const invalid: (detail: string) => never = (detail: string): never => {
  throw new AppError("VALIDATION_FAILED", { detail });
};

/** 事务内的两个仓储（真仓储走 `manager.transaction`，内存替身直接给原 repo）。 */
interface VersionTxRepos {
  versions: Repository<CapabilityVersion>;
  capabilities: Repository<Capability>;
}

/** 审计落证的请求方身份（与 capability.service 的 CapabilityActor 同口径）。 */
export interface CapabilityVersionActor {
  id?: number;
  username?: string;
}

/** 撤下结果：供调用方决定是否发事件/写审计（幂等与并发让位都不重复发）。 */
interface YankOutcome {
  row: CapabilityVersion;
  /** 本次调用**真的**把这一行撤下了（false = 之前已撤 / 并发被让位）。 */
  changed: boolean;
  /** 指针被移到别的版本（或置 NULL）：只有这一种情况需要 emit。 */
  repointed: boolean;
  repointedTo: string | null;
  key?: string;
}

/** `{ capability, version }` 回滚响应（与 DTO 结构逐字一致）。 */
export interface CapabilityRollbackResult {
  capability: Capability;
  version: CapabilityVersionView;
}

/**
 * R39 / 技能市场 P0-2：发布物不可变 + 版本历史 + 回滚。
 *
 * ## 三个动作各自守什么
 *
 * - **publish**：把能力**当前**的 manifest/scope/source 冻结成一行不可变版本，并把
 *   `capabilities.publishedVersionId` 指向它。同 `(capabilityId, version)` 再发一次
 *   是 409，不是覆盖——"发布者改一版就悄悄改掉了别人正在用的那一版"正是本切片
 *   要消灭的失效形态。
 * - **yank**：软撤（写 `yankedAt`），行保留；若撤的正好是当前发布指针，则在同一事务
 *   内把指针移到"最近一个未撤版本"，一个都没有就置 NULL。已撤的再撤幂等返回。
 * - **rollback**：把目标版本那份快照**一条 UPDATE** 写回能力行（version/manifest/
 *   scope/source/contentHash/publishedVersionId 六列同时换），前置条件是内容指纹
 *   仍等于读到的值——命中 0 行说明期间有人改过内容，409 而不是半套替换。
 *
 * ## ADR-026：为什么这里没有 `findOne` 之后 `save` 整行
 *
 * 指针推进与撤下重指都是**带前置状态的条件写**（`WHERE id AND <前置>`），命中 0 行
 * 按语义分流：发布抢指针 ⇒ 409（并发冲突，调用方需重试）；重复撤下 ⇒ 幂等返回。
 * 回滚更是刻意收成**一条** UPDATE：拆成两条就可能出现"版本号换了、内容没换"的
 * 半套状态，那比失败更难查。
 *
 * ## 与安装（P0-4）的关系
 *
 * 安装行记的 version/contentHash 是"装的那一刻"的快照；本服务提供"那一刻的那份
 * 东西还在不在、指纹对不对"的答案。两者都**不**参与授权判定（ADR-040 §2）。
 */
@Injectable()
export class CapabilityVersionService {
  private readonly logger = new Logger(CapabilityVersionService.name);

  constructor(
    @InjectRepository(CapabilityVersion)
    private readonly versions: Repository<CapabilityVersion>,
    @InjectRepository(Capability)
    private readonly capabilities: Repository<Capability>,
    // 审计/事件都是旁路：内存单测与未装配模块时缺席不崩（与 capability.service 同款 fail-open）。
    @Optional()
    private readonly audit: AuditService | null = null,
    @Optional()
    private readonly bus: DomainEventBus | null = null,
  ) {}

  /**
   * 版本历史列表：按 `publishedAt DESC, id DESC`。
   *
   * 次级键 `id` 不是装饰：同一次批量发布的多行 `publishedAt` 可能同刻（同一个 now()），
   * 只按时间排的话并列行顺序未定义，前端做增量对比时会看到抖动的历史。
   *
   * `includeYanked` 缺省 false：默认视图回答"现在能装哪些"。
   */
  async list(
    capabilityId: string,
    includeYanked = false,
  ): Promise<{ items: CapabilityVersionView[]; total: number }> {
    const cap = await this.requireCapability(capabilityId);
    const [rows, total] = await this.versions.findAndCount({
      where: includeYanked
        ? { capabilityId: cap.id }
        : { capabilityId: cap.id, yankedAt: IsNull() },
      order: { publishedAt: "DESC", id: "DESC" },
    });
    return { items: rows.map((row) => this.toView(row)), total };
  }

  /**
   * 发布：冻结当前声明为一行不可变版本，并把发布指针指向它。
   *
   * 指纹用 `capabilityContentHash()` **现算**（不读列也不收客户端值）：列可能因历史
   * 行是 NULL，而"这次发布的那份内容是什么"必须由内容本身算出来。
   */
  async publish(
    capabilityId: string,
    dto: PublishCapabilityVersionDto | undefined,
    actor?: CapabilityVersionActor,
  ): Promise<CapabilityVersionView> {
    const cap = await this.requireCapability(capabilityId);
    const version = this.resolvePublishVersion(dto?.version, cap.version);
    const changelog = this.flattenText(
      dto?.changelog,
      "changelog",
      VERSION_CHANGELOG_MAX_LENGTH,
    );
    const contentHash = capabilityContentHash({
      manifest: cap.manifest,
      scope: cap.scope,
      source: cap.source,
    });
    const scanResult = scanCapabilityManifest(cap.manifest);
    if (scanResult.state === "blocked") {
      const blocked = scanResult.findings.filter(
        (finding) => finding.severity === "blocked",
      ).length;
      await this.writeAudit("capability.version.publish_blocked", cap, actor, {
        version,
        blocked,
        codes: scanResult.findings
          .filter((finding) => finding.severity === "blocked")
          .map((finding) => finding.code),
      });
      throw skillScanBlockedException({
        capabilityId: cap.id,
        version,
        blocked,
      });
    }

    // 预检只为给出干净的 409（不必等唯一索引报错）；并发窗口由下面的 23505 兜住。
    const existing = await this.versions.findOne({
      where: { capabilityId: cap.id, version },
    });
    if (existing) {
      throw new AppError(ErrorCode.CAPABILITY_VERSION_EXISTS, {
        capabilityId: cap.id,
        version,
      });
    }

    const previousPointer = cap.publishedVersionId ?? null;
    const saved = await this.withTx(async (tx) => {
      const draft = tx.versions.create({
        capabilityId: cap.id,
        version,
        contentHash,
        scanState: scanResult.state,
        scanFindings: scanResult.findings,
        manifest: cap.manifest,
        scope: cap.scope,
        source: cap.source,
        changelog,
        publishedBy: this.actorKey(actor),
        yankedAt: null,
        yankReason: null,
      });
      let row: CapabilityVersion;
      try {
        // adr-026-exempt: 创建路径 INSERT —— 新版本行没有前置状态可断言（不可覆盖由唯一索引仲裁）。
        row = await tx.versions.save(draft);
      } catch (err) {
        if (
          isUniqueViolation(err) &&
          uniqueConstraintName(err) === VERSION_UNIQUE_CONSTRAINT
        ) {
          throw new AppError(ErrorCode.CAPABILITY_VERSION_EXISTS, {
            capabilityId: cap.id,
            version,
          });
        }
        throw err;
      }
      // ADR-026：指针推进带前置状态。命中 0 行 ⇒ 期间有人发布/回滚过，调用方的
      // "这就是当前发布版"不成立 ⇒ 409 让它重试，绝不静默盖掉别人的指针。
      const applied = await tx.capabilities.update(
        {
          id: cap.id,
          ...(previousPointer === null
            ? { publishedVersionId: IsNull() }
            : { publishedVersionId: previousPointer }),
        },
        { publishedVersionId: row.id },
      );
      if (!(applied.affected ?? 0)) {
        throw new AppError(ErrorCode.RESOURCE_EXISTS, {
          id: cap.id,
          publishedVersionId: previousPointer,
        });
      }
      return row;
    });

    await this.writeAudit("capability.version.publish", cap, actor, {
      version: saved.version,
      contentHash: saved.contentHash,
      scanState: saved.scanState,
      publishedVersionId: saved.id,
      changelog,
    });
    // ARCH-21 时序：事务提交之后才 emit（事件即既成事实）。
    this.emitCapabilityChanged(cap.key);
    return this.toView(saved);
  }

  /**
   * 撤下：软撤（写 `yankedAt`/`yankReason`），已撤的再撤**幂等返回原行**。
   *
   * 指针重指只在"撤的正是当前发布版"时发生，且与撤下同事务。
   */
  async yank(
    capabilityId: string,
    version: string,
    dto: YankCapabilityVersionDto | undefined,
    actor?: CapabilityVersionActor,
  ): Promise<CapabilityVersionView> {
    const wanted = this.assertVersion(version);
    const reason = this.flattenText(
      dto?.reason,
      "reason",
      YANK_REASON_MAX_LENGTH,
    );

    const outcome = await this.withTx<YankOutcome>(async (tx) => {
      const row = await tx.versions.findOne({
        where: { capabilityId, version: wanted },
      });
      if (!row) {
        throw new AppError(ErrorCode.CAPABILITY_VERSION_NOT_FOUND, {
          capabilityId,
          version: wanted,
        });
      }
      // 幂等：已撤的再撤原样返回，不重写、不重复写审计、不重复发事件。
      if (row.yankedAt) {
        return { row, changed: false, repointed: false, repointedTo: null };
      }
      const cap = await tx.capabilities.findOne({
        where: { id: capabilityId },
      });
      if (!cap) throw new AppError(ErrorCode.CAPABILITY_NOT_FOUND);

      const yankedAt = new Date();
      const applied = await tx.versions.update(
        { id: row.id, yankedAt: IsNull() },
        { yankedAt, yankReason: reason },
      );
      if (!(applied.affected ?? 0)) {
        // 并发同时撤：别人已经撤了，本次让位（幂等返回最新行）。
        const latest = await tx.versions.findOne({ where: { id: row.id } });
        return {
          row: latest ?? row,
          changed: false,
          repointed: false,
          repointedTo: null,
        };
      }
      row.yankedAt = yankedAt;
      row.yankReason = reason;

      let repointed = false;
      let repointedTo: string | null = null;
      if (cap.publishedVersionId === row.id) {
        const next = await tx.versions.findOne({
          where: { capabilityId, yankedAt: IsNull() },
          order: { publishedAt: "DESC", id: "DESC" },
        });
        repointedTo = next?.id ?? null;
        const ptr = await tx.capabilities.update(
          { id: cap.id, publishedVersionId: row.id },
          { publishedVersionId: repointedTo },
        );
        repointed = (ptr.affected ?? 0) > 0;
        if (!repointed) {
          // 指针在读后被别人推进过：让位（对方的发布/回滚已让指针离开这一行），
          // 不按旧值盖回去（ADR-026 决策 3）。
          this.logger.warn(
            `capability ${cap.id} 的发布指针在撤下期间被并发推进，本次不重指（让位）`,
          );
        }
      }
      return { row, changed: true, repointed, repointedTo, key: cap.key };
    });

    if (outcome.changed) {
      await this.writeAudit(
        "capability.version.yank",
        { id: capabilityId, key: outcome.key ?? "" },
        actor,
        {
          version: wanted,
          reason,
          // 只在指针真的被移开时才写这两项：把"没动指针"记成 publishedVersionId=null
          // 会让审计读者以为指针被清空了。
          ...(outcome.repointed
            ? { publishedVersionId: outcome.repointedTo }
            : {}),
        },
      );
      if (outcome.repointed) this.emitCapabilityChanged(outcome.key ?? "");
    }
    return this.toView(outcome.row);
  }

  /**
   * 回滚：把目标版本那份快照写回能力行。
   *
   * **一条 UPDATE 同时覆盖六列**（version/manifest/scope/source/contentHash/
   * publishedVersionId）：拆成多条就可能留下"版本号换了、内容还是新的"的半套状态。
   * 前置条件 `contentHash = 读到的值` 是乐观锁——期间有人 PATCH/回滚过内容即命中 0 行
   * ⇒ 409 CAPABILITY_ROLLBACK_CONFLICT。
   */
  async rollback(
    capabilityId: string,
    dto: RollbackCapabilityDto | undefined,
    actor?: CapabilityVersionActor,
  ): Promise<CapabilityRollbackResult> {
    const to = this.assertVersion(dto?.to);
    const cap = await this.requireCapability(capabilityId);
    const target = await this.versions.findOne({
      where: { capabilityId: cap.id, version: to },
    });
    if (!target) {
      throw new AppError(ErrorCode.CAPABILITY_VERSION_NOT_FOUND, {
        capabilityId: cap.id,
        version: to,
      });
    }
    // 已撤版本不可回滚：撤下是"别再用这一份"的决定，回滚把它请回来等于绕过该决定。
    if (target.yankedAt) {
      throw new AppError(ErrorCode.CAPABILITY_VERSION_YANKED, {
        capabilityId: cap.id,
        version: to,
      });
    }

    const applied = await this.capabilities.update(
      {
        id: cap.id,
        // contentHash 允许为 NULL（回填前的历史行/裸 SQL 种子行）：这类行没有可断言的
        // 内容版本，用 IS NULL 表达"读到的就是空"，而不是永远命中 0 行把回滚锁死。
        ...(cap.contentHash === null
          ? { contentHash: IsNull() }
          : { contentHash: cap.contentHash }),
      },
      {
        version: target.version,
        manifest: target.manifest,
        scope: target.scope,
        source: target.source,
        contentHash: target.contentHash,
        publishedVersionId: target.id,
        // repo.update 不像 save() 会自动刷新 @UpdateDateColumn；漏了它，
        // capability.service.update 的乐观锁判据就退化成恒定值。
        updatedAt: () => "CURRENT_TIMESTAMP",
      },
    );
    if (!(applied.affected ?? 0)) {
      throw new AppError(ErrorCode.CAPABILITY_ROLLBACK_CONFLICT, {
        id: cap.id,
        to: target.version,
      });
    }

    const fresh = await this.requireCapability(cap.id);
    await this.writeAudit("capability.version.rollback", fresh, actor, {
      from: cap.version,
      to: target.version,
      fromContentHash: cap.contentHash,
      toContentHash: target.contentHash,
      publishedVersionId: target.id,
    });
    this.emitCapabilityChanged(fresh.key);
    return { capability: fresh, version: this.toView(target) };
  }

  /** 行 → 读模型（不含 manifest/scope/source，见实体头注）。 */
  private toView(row: CapabilityVersion): CapabilityVersionView {
    return {
      id: row.id,
      capabilityId: row.capabilityId,
      version: row.version,
      contentHash: row.contentHash,
      scanState: row.scanState ?? "clean",
      scanFindings: Array.isArray(row.scanFindings) ? row.scanFindings : [],
      changelog: row.changelog ?? null,
      publishedBy: row.publishedBy ?? null,
      publishedAt: row.publishedAt,
      yankedAt: row.yankedAt ?? null,
      yankReason: row.yankReason ?? null,
    };
  }

  private async requireCapability(id: string): Promise<Capability> {
    if (typeof id !== "string" || id.length === 0) {
      invalid("id must be a non-empty string");
    }
    const cap = await this.capabilities.findOne({ where: { id } });
    if (!cap) throw new AppError(ErrorCode.CAPABILITY_NOT_FOUND);
    return cap;
  }

  /** 发布版本号：省略即能力的当前版本；两条路径都过同一形态闸。 */
  private resolvePublishVersion(raw: unknown, fallback: string): string {
    return raw === undefined || raw === null
      ? this.assertVersion(fallback)
      : this.assertVersion(raw);
  }

  private assertVersion(raw: unknown): string {
    if (typeof raw !== "string") invalid("version must be a string");
    const version = raw.trim();
    if (version.length === 0 || version.length > VERSION_STRING_MAX_LENGTH) {
      invalid(`version must be 1-${VERSION_STRING_MAX_LENGTH} characters`);
    }
    if (!VERSION_RE.test(version)) {
      invalid("version must match /^[0-9A-Za-z][0-9A-Za-z._+-]*$/");
    }
    return version;
  }

  /**
   * 说明文字的清洗：折叠换行/制表符为空格并压掉连续空白，再按列宽截断。
   *
   * 为什么必须折叠换行：`changelog`/`yankReason` 会出现在列表的一行表格与审计
   * 详情里，多行文本在那里就是"在一行里伪造第二行"的注入面；DTO 的 @MaxLength
   * 只管长度，管不了换行。超长**截断而不报错**：发布不该因为说明写长了失败。
   */
  private flattenText(raw: unknown, label: string, max: number): string | null {
    if (raw === undefined || raw === null) return null;
    if (typeof raw !== "string") invalid(`${label} must be a string`);
    const flattened = raw
      .replace(/[\r\n\t]+/g, " ")
      .replace(/ +/g, " ")
      .trim();
    return flattened.length === 0 ? null : flattened.slice(0, max);
  }

  /** 身份键 `user:<id>|<username>`（与 capabilities.createdBy 同口径，列宽 64）。 */
  private actorKey(actor?: CapabilityVersionActor): string | null {
    if (!actor || actor.id === undefined) return null;
    return `user:${actor.id}|${actor.username ?? ""}`.slice(0, 64);
  }

  /**
   * 事务边界：真仓储走 `manager.transaction`；极简内存替身没有它则退回无事务路径
   * （与 sop-write-lock.util 同款取舍，单测只证明分支语义，事务性留给真实 PG 集成）。
   */
  private async withTx<T>(
    work: (tx: VersionTxRepos) => Promise<T>,
  ): Promise<T> {
    const manager: EntityManager | undefined = this.versions.manager;
    if (!manager || typeof manager.transaction !== "function") {
      return work({ versions: this.versions, capabilities: this.capabilities });
    }
    return manager.transaction(async (em: EntityManager) =>
      work({
        versions: em.getRepository(CapabilityVersion),
        capabilities: em.getRepository(Capability),
      }),
    );
  }

  /**
   * 与 capability.service.ts 的 emitCapabilityChanged **同事件名、同载荷形状**。
   *
   * `operation` 用既有的 "update"：发布/回滚/撤下都是"这一行的内容变了"，下游
   * （CapabilityGenerationRegistry）只读 key/occurredAt 生成新代，不区分这四种写
   * 法；载荷类型的封闭集仍是 create|update|remove，不为本切片新造第四个值。
   * fail-open：bus 缺席或 emit 抛错都不阻断主链（写已提交，事件只是旁路通知）。
   */
  private emitCapabilityChanged(key: string): void {
    if (!this.bus || key.length === 0) return;
    try {
      this.bus.emit(DOMAIN_EVENTS.CAPABILITY_CHANGED, {
        key,
        operation: "update",
        occurredAt: new Date().toISOString(),
        schemaVersion: EVENT_SCHEMA_VERSION,
      });
    } catch {
      // fail-open：事件发布失败不改变已落库的写操作结果。
    }
  }

  /** best-effort 审计落证；失败只 warn，绝不外抛（审计不是主链的失败条件）。 */
  private async writeAudit(
    action: string,
    cap: Pick<Capability, "id" | "key">,
    actor: CapabilityVersionActor | undefined,
    detail: Record<string, unknown>,
  ): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log({
        userId: actor?.id,
        username: actor?.username,
        action,
        resource: "capability",
        resourceId: cap.id,
        detail: { key: cap.key, ...detail },
      });
    } catch (err: unknown) {
      console.warn(
        `[CapabilityVersionService] audit write failed for ${action}: ` +
          (err instanceof Error ? err.message : String(err)),
      );
    }
  }
}
