import { Injectable, Logger } from "@nestjs/common";
import { InjectDataSource, InjectRepository } from "@nestjs/typeorm";
import { DataSource, Repository } from "typeorm";

import { isUuidShape } from "../../common/decorators/is-uuid-shape.decorator";
import { AppError } from "../../common/errors/app-error";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import {
  clampPage,
  clampPageSize,
} from "../../common/utils/pagination-bounds.util";
import { UserRole } from "../users/entities/user.entity";
import {
  CreateEvidencePackDto,
  EvidencePackDetailDto,
  EvidencePackListDto,
  EvidencePackListItemDto,
  EvidencePackVerifyDto,
  ListEvidencePacksQueryDto,
  SealEvidencePackDto,
} from "./dto/evidence-pack.dto";
import { EvidencePack } from "./entities/evidence-pack.entity";
import {
  type EvidencePackBundle,
  type EvidencePackDownloadFormat,
  type EvidencePackDownloadPayload,
  type EvidencePackScopeType,
  type EvidencePackSummaryCounts,
} from "./evidence-pack.types";
import { collectEvidenceBundleData } from "./evidence-pack-collector.util";
import {
  canonicalJson,
  fingerprintEvidenceBundle,
  sha256TimingSafeEqual,
} from "./evidence-pack-crypto.util";
import { renderEvidencePackMarkdown } from "./evidence-pack-markdown.util";
import {
  redactEvidenceText,
  redactEvidenceValue,
} from "./evidence-pack-redact.util";

const DAY_MS = 24 * 60 * 60 * 1000;
/** 封存时若未设定保留期，默认赋予 180 天合规保护期。 */
const DEFAULT_SEAL_RETENTION_DAYS = 180;
/** 单次证据包最大允许时间跨度（10 年），防止极端错误时间戳。 */
const MAX_PERIOD_SPAN_MS = 3650 * DAY_MS;

function escapeLike(keyword: string): string {
  return keyword.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

function resolveActorId(actor: Pick<AuthUser, "id" | "username">): string {
  if (actor.id !== undefined && actor.id !== null) {
    return String(actor.id);
  }
  return actor.username ? `user:${actor.username}` : "system";
}

function parseDateOrThrow(raw: string, field: string): Date {
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: `Invalid ${field} timestamp`,
    });
  }
  return parsed;
}

function normalizeSummaryCounts(
  raw: EvidencePackSummaryCounts | null | undefined,
): EvidencePackSummaryCounts {
  return {
    sessions: Number(raw?.sessions ?? 0) || 0,
    deliverables: Number(raw?.deliverables ?? 0) || 0,
    approvals: Number(raw?.approvals ?? 0) || 0,
    auditEvents: Number(raw?.auditEvents ?? 0) || 0,
  };
}

/**
 * W44-14（r78 K5）：企业合规与离职交接证据包服务。
 *
 * 职责：
 *  - 使用显式 `@InjectDataSource()` 做容错只读聚合查询（子项表异常标 `degraded` 而不崩溃）；
 *  - 对全部文本与嵌套对象执行统一脱敏后计算规范化 SHA-256 指纹并落库；
 *  - 支持封存（`ready -> sealed`，封存后不可修改、保留期届满前不可删除）与防篡改验签。
 */
@Injectable()
export class EvidencePacksService {
  private readonly logger = new Logger(EvidencePacksService.name);

  constructor(
    @InjectRepository(EvidencePack)
    private readonly packRepo: Repository<EvidencePack>,
    @InjectDataSource()
    private readonly dataSource: DataSource,
  ) {}

  /** 按范围与时间周期一键聚合、脱敏、签名并持久化证据包。 */
  async createPack(
    dto: CreateEvidencePackDto,
    actor: AuthUser,
  ): Promise<EvidencePackDetailDto> {
    this.assertAdmin(actor);

    const title = (dto.title ?? "").trim();
    if (!title || title.length > 160) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "title must be 1..160 characters",
      });
    }

    const scopeId = this.validateScopeId(dto.scopeType, dto.scopeId);
    const periodStart = parseDateOrThrow(dto.periodStart, "periodStart");
    const periodEnd = parseDateOrThrow(dto.periodEnd, "periodEnd");
    if (periodEnd.getTime() < periodStart.getTime()) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "periodEnd must be greater than or equal to periodStart",
      });
    }
    if (periodEnd.getTime() - periodStart.getTime() > MAX_PERIOD_SPAN_MS) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "Evidence pack period cannot exceed 3650 days",
      });
    }

    const now = new Date();
    const retentionUntil = this.resolveInitialRetention(dto, now);
    const actorId = resolveActorId(actor);

    const collected = await collectEvidenceBundleData(
      this.dataSource,
      {
        scopeType: dto.scopeType,
        scopeId,
        periodStart,
        periodEnd,
      },
      this.logger,
    );

    const summaryCounts: EvidencePackSummaryCounts = {
      sessions: collected.sessions.length,
      deliverables: collected.deliverables.length,
      approvals: collected.approvals.length,
      auditEvents: collected.auditEvents.length,
    };

    const rawBundle: EvidencePackBundle = {
      schemaVersion: "1.0",
      generatedAt: now.toISOString(),
      title: redactEvidenceText(title, 160) ?? title,
      scope: collected.scope,
      period: {
        start: periodStart.toISOString(),
        end: periodEnd.toISOString(),
      },
      actor: {
        id: actorId,
        username: actor.username
          ? redactEvidenceText(actor.username, 128)
          : null,
      },
      summaryCounts,
      truncated: collected.truncated,
      sectionHealth: collected.sectionHealth,
      degradedSections: collected.degradedSections,
      sessions: collected.sessions,
      deliverables: collected.deliverables,
      approvals: collected.approvals,
      auditEvents: collected.auditEvents,
      costSummary: collected.costSummary,
    };

    // 二次全局递归脱敏 + JSON 规范化归一化，确保落库与验签字节口径完全一致
    const redactedBundle = redactEvidenceValue(rawBundle) as EvidencePackBundle;
    const { sha256, sizeBytes } = fingerprintEvidenceBundle(redactedBundle);

    const markdownSummary = renderEvidencePackMarkdown({
      bundle: redactedBundle,
      sha256,
      sizeBytes,
      retentionUntil,
    });

    const entity = this.packRepo.create({
      title: redactedBundle.title,
      scopeType: dto.scopeType,
      scopeId,
      periodStart,
      periodEnd,
      status: "ready",
      sha256,
      sizeBytes,
      summaryCounts,
      bundleJson: redactedBundle,
      markdownSummary,
      retentionUntil,
      sealedAt: null,
      sealedBy: null,
      createdBy: actorId,
    });

    const saved = await this.packRepo.save(entity);
    return this.toDetailDto(saved);
  }

  /** 分页列出证据包（轻量投影，不回传体积较大的 bundle_json / markdown_summary）。 */
  async listPacks(
    filter: ListEvidencePacksQueryDto = {},
  ): Promise<EvidencePackListDto> {
    const page = clampPage(filter.page);
    const pageSize = clampPageSize(filter.pageSize, 20);

    const qb = this.packRepo
      .createQueryBuilder("p")
      .select([
        "p.id",
        "p.title",
        "p.scopeType",
        "p.scopeId",
        "p.periodStart",
        "p.periodEnd",
        "p.status",
        "p.sha256",
        "p.sizeBytes",
        "p.summaryCounts",
        "p.retentionUntil",
        "p.sealedAt",
        "p.sealedBy",
        "p.createdBy",
        "p.createdAt",
      ]);

    if (filter.scopeType) {
      qb.andWhere("p.scopeType = :scopeType", { scopeType: filter.scopeType });
    }
    if (filter.scopeId && filter.scopeId.trim()) {
      qb.andWhere("p.scopeId = :scopeId", { scopeId: filter.scopeId.trim() });
    }
    if (filter.status) {
      qb.andWhere("p.status = :status", { status: filter.status });
    }
    if (filter.keyword && filter.keyword.trim()) {
      qb.andWhere("p.title ILIKE :kw ESCAPE '\\'", {
        kw: `%${escapeLike(filter.keyword.trim())}%`,
      });
    }

    qb.orderBy("p.createdAt", "DESC")
      .addOrderBy("p.id", "DESC")
      .skip((page - 1) * pageSize)
      .take(pageSize);

    const [rows, total] = await qb.getManyAndCount();
    return {
      items: rows.map((row) => this.toListItemDto(row)),
      total,
      page,
      pageSize,
    };
  }

  /** 读取单份证据包完整详情（含脱敏 bundle_json 与 markdown_summary）。 */
  async getPack(id: string): Promise<EvidencePackDetailDto> {
    const pack = await this.findByIdOrThrow(id);
    return this.toDetailDto(pack);
  }

  /**
   * 导出证据包附件内容：
   *  - `json`：返回规范化 JSON（其字节流 SHA-256 与入库 `sha256` 严格逐字节相等，外部 `sha256sum` 可直接验签）；
   *  - `markdown`：返回人可读执行摘要。
   */
  async downloadPack(
    id: string,
    format: EvidencePackDownloadFormat = "json",
  ): Promise<EvidencePackDownloadPayload> {
    if (format !== "json" && format !== "markdown") {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "format must be 'json' or 'markdown'",
      });
    }
    const pack = await this.findByIdOrThrow(id);

    if (format === "markdown") {
      const content = pack.markdownSummary ?? "";
      return {
        id: pack.id,
        format: "markdown",
        filename: `evidence-pack-${pack.id}.md`,
        contentType: "text/markdown; charset=utf-8",
        content,
        sha256: pack.sha256,
        sizeBytes: Buffer.byteLength(content, "utf8"),
        status: pack.status,
      };
    }

    const content = canonicalJson(pack.bundleJson);
    return {
      id: pack.id,
      format: "json",
      filename: `evidence-pack-${pack.id}.json`,
      contentType: "application/json; charset=utf-8",
      content,
      sha256: pack.sha256,
      sizeBytes: Buffer.byteLength(content, "utf8"),
      status: pack.status,
    };
  }

  /**
   * 封存证据包（`ready -> sealed`）。
   *
   * 安全与合规不变量：
   *  1. 封存前先重算 SHA-256 验签，已被篡改的证据包拒绝封存（409）；
   *  2. 已封存或已过期的证据包不可重复封存（409）；
   *  3. 走条件 UPDATE（`WHERE id = :id AND status = 'ready'`）抵御并发竞态；
   *  4. 封存后不可修改，且在 `retentionUntil` 到期前禁止删除。
   */
  async sealPack(
    id: string,
    actor: AuthUser,
    dto: SealEvidencePackDto = {},
  ): Promise<EvidencePackDetailDto> {
    this.assertAdmin(actor);
    const pack = await this.findByIdOrThrow(id);

    if (pack.status === "sealed") {
      throw new AppError("STATUS_CONFLICT", {
        detail: "Evidence pack is already sealed and immutable",
      });
    }
    if (pack.status === "expired") {
      throw new AppError("STATUS_CONFLICT", {
        detail: "Expired evidence pack cannot be sealed",
      });
    }

    const check = fingerprintEvidenceBundle(pack.bundleJson);
    if (!sha256TimingSafeEqual(pack.sha256, check.sha256)) {
      throw new AppError("STATUS_CONFLICT", {
        detail:
          "Evidence pack integrity verification failed; refusing to seal tampered content",
      });
    }

    const now = new Date();
    const retentionUntil = this.resolveSealRetention(pack, dto, now);
    const sealedBy = resolveActorId(actor);

    const updateResult = await this.packRepo
      .createQueryBuilder()
      .update(EvidencePack)
      .set({
        status: "sealed",
        sealedAt: now,
        sealedBy,
        retentionUntil,
      })
      .where("id = :id AND status = :expectedStatus", {
        id: pack.id,
        expectedStatus: "ready",
      })
      .execute();

    if (!updateResult.affected) {
      throw new AppError("STATUS_CONFLICT", {
        detail:
          "Evidence pack status changed concurrently and cannot be sealed",
      });
    }

    const updated = await this.findByIdOrThrow(pack.id);
    return this.toDetailDto(updated);
  }

  /** 重新规范化序列化 `bundle_json` 并以常数时间比对 SHA-256 指纹，检测内容是否被篡改。 */
  async verifyIntegrity(id: string): Promise<EvidencePackVerifyDto> {
    const pack = await this.findByIdOrThrow(id);
    const now = new Date();
    const { sha256: actualSha256, sizeBytes: actualSizeBytes } =
      fingerprintEvidenceBundle(pack.bundleJson);

    const sha256Match = sha256TimingSafeEqual(pack.sha256, actualSha256);
    const sizeMatch = pack.sizeBytes === actualSizeBytes;
    const retentionActive =
      pack.retentionUntil !== null &&
      pack.retentionUntil.getTime() > now.getTime();

    return {
      id: pack.id,
      verified: sha256Match && sizeMatch,
      expectedSha256: pack.sha256,
      actualSha256,
      sha256Match,
      sizeMatch,
      expectedSizeBytes: pack.sizeBytes,
      actualSizeBytes,
      status: pack.status,
      sealedAt: pack.sealedAt ? pack.sealedAt.toISOString() : null,
      sealedBy: pack.sealedBy ?? null,
      retentionUntil: pack.retentionUntil
        ? pack.retentionUntil.toISOString()
        : null,
      retentionActive,
      checkedAt: now.toISOString(),
    };
  }

  /**
   * 删除/修改保护守卫：供后续清理任务或管理入口调用。
   * 封存包不可修改，且在 `retentionUntil` 到期前严禁删除（未设 `retentionUntil` 的封存包视为永久保留）。
   */
  assertDeletable(pack: EvidencePack, now = new Date()): void {
    if (pack.status !== "sealed") return;
    if (
      pack.retentionUntil === null ||
      pack.retentionUntil.getTime() > now.getTime()
    ) {
      throw new AppError("STATUS_CONFLICT", {
        detail:
          "Sealed evidence pack cannot be modified or deleted before retentionUntil elapses",
      });
    }
  }

  private assertAdmin(actor: AuthUser): void {
    if (!actor || actor.role !== UserRole.ADMIN) {
      throw new AppError("STATUS_FORBIDDEN", {
        detail: "Only administrators can manage compliance evidence packs",
      });
    }
  }

  private validateScopeId(
    scopeType: EvidencePackScopeType,
    rawScopeId: string,
  ): string {
    const trimmed = (rawScopeId ?? "").trim();
    if (!trimmed) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "scopeId must not be empty",
      });
    }
    if (scopeType === "employee" || scopeType === "project") {
      if (!isUuidShape(trimmed)) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: `scopeId must be a valid UUID for scopeType '${scopeType}'`,
        });
      }
      return trimmed;
    }
    // user scope: 允许正整数 users.id、UUID 形状或安全用户名字符
    if (
      !/^\d+$/.test(trimmed) &&
      !isUuidShape(trimmed) &&
      !/^[a-zA-Z0-9._:@-]{1,128}$/.test(trimmed)
    ) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "Invalid user scopeId format",
      });
    }
    return trimmed;
  }

  private resolveInitialRetention(
    dto: CreateEvidencePackDto,
    now: Date,
  ): Date | null {
    if (dto.retentionUntil) {
      const target = parseDateOrThrow(dto.retentionUntil, "retentionUntil");
      if (target.getTime() <= now.getTime()) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: "retentionUntil must be in the future",
        });
      }
      return target;
    }
    if (dto.retentionDays !== undefined) {
      return new Date(now.getTime() + dto.retentionDays * DAY_MS);
    }
    return null;
  }

  private resolveSealRetention(
    pack: EvidencePack,
    dto: SealEvidencePackDto,
    now: Date,
  ): Date {
    let candidate: Date | null = null;
    if (dto.retentionUntil) {
      candidate = parseDateOrThrow(dto.retentionUntil, "retentionUntil");
      if (candidate.getTime() <= now.getTime()) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: "retentionUntil must be in the future",
        });
      }
    } else if (dto.retentionDays !== undefined) {
      candidate = new Date(now.getTime() + dto.retentionDays * DAY_MS);
    }

    if (candidate) {
      if (
        pack.retentionUntil &&
        candidate.getTime() < pack.retentionUntil.getTime()
      ) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: "Sealing cannot shorten an existing retentionUntil deadline",
        });
      }
      return candidate;
    }

    if (pack.retentionUntil && pack.retentionUntil.getTime() > now.getTime()) {
      return pack.retentionUntil;
    }
    return new Date(now.getTime() + DEFAULT_SEAL_RETENTION_DAYS * DAY_MS);
  }

  private async findByIdOrThrow(id: string): Promise<EvidencePack> {
    const pack = await this.packRepo.findOne({ where: { id } });
    if (!pack) {
      throw new AppError("STATUS_NOT_FOUND", {
        detail: `Evidence pack ${id} not found`,
      });
    }
    return pack;
  }

  private toListItemDto(row: EvidencePack): EvidencePackListItemDto {
    return {
      id: row.id,
      title: row.title,
      scopeType: row.scopeType,
      scopeId: row.scopeId,
      periodStart: row.periodStart.toISOString(),
      periodEnd: row.periodEnd.toISOString(),
      status: row.status,
      sha256: row.sha256,
      sizeBytes: row.sizeBytes,
      summaryCounts: normalizeSummaryCounts(row.summaryCounts),
      retentionUntil: row.retentionUntil
        ? row.retentionUntil.toISOString()
        : null,
      sealedAt: row.sealedAt ? row.sealedAt.toISOString() : null,
      sealedBy: row.sealedBy ?? null,
      createdBy: row.createdBy,
      createdAt: row.createdAt.toISOString(),
    };
  }

  private toDetailDto(row: EvidencePack): EvidencePackDetailDto {
    return {
      ...this.toListItemDto(row),
      bundleJson: row.bundleJson,
      markdownSummary: row.markdownSummary,
    };
  }
}
