import { randomUUID } from "node:crypto";

import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { DataSource, EntityManager, In, LessThan, Repository } from "typeorm";

import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import {
  clampPage,
  clampPageSize,
} from "../../common/utils/pagination-bounds.util";
import { AuditService } from "../audit/audit.service";
import { EmployeeGrant } from "../employee/entities/employee-grant.entity";
import { UserRole } from "../users/entities/user.entity";
import { AccessReviewErrors } from "./access-review.errors";
import { isAccessReviewCampaignOverdue } from "./access-review-overdue.service";
import { AccessReviewCampaign } from "./entities/access-review-campaign.entity";
import { AccessReviewItem } from "./entities/access-review-item.entity";
import type { CreateAccessReviewCampaignDto } from "./dto/create-access-review-campaign.dto";
import type { DecideAccessReviewItemDto } from "./dto/decide-access-review-item.dto";
import type { ListAccessReviewCampaignsQueryDto } from "./dto/list-access-review-campaigns.dto";
import type {
  AccessReviewCampaignDetailDto,
  AccessReviewCampaignListDto,
  AccessReviewCampaignViewDto,
  AccessReviewCompleteResultDto,
  AccessReviewCountsDto,
  AccessReviewDecisionResultDto,
  AccessReviewItemViewDto,
  AccessReviewStartResultDto,
} from "./dto/access-review-view.dto";

/** 详情一次最多下发的快照项数（计数另走全量 GROUP BY，不受此上限影响）。 */
export const ACCESS_REVIEW_DETAIL_ITEM_LIMIT = 500;

/**
 * 启动快照 SQL：把 `employee_grant` 里**当前 active** 的授权连同员工 / 使用者
 * 身份（employee.name、users.username）复制成复核项。
 *
 * - 只读快照：能力收窄、资源边界、到期时间都在启动时刻定格，之后源授权变化
 *   不影响复核结论（审计要能回答「当时看到的是什么」）；
 * - `users` 用 LEFT JOIN：system 主体（user_id NULL）与已删用户都要能快照；
 * - `ON CONFLICT ("campaignId", "grantId") DO NOTHING` 幂等，重复启动/重试不会
 *   产生重复项（唯一约束见迁移 320）；
 * - `RETURNING "id"` 让调用方拿到本次实际插入条数——0 条即「无可复核授权」。
 *
 * 谓词只按 `status='active'`（与任务契约一致），到期时间交给裁决人按 expiryAt
 * 判断；这里不在 SQL 里剪掉「DB active 但 expiryAt 已过」的行，避免快照口径与
 * employee_grant 的唯一 active 槽位语义分叉。
 */
export const ACCESS_REVIEW_SNAPSHOT_SQL = `
  INSERT INTO "access_review_items"
    ("campaignId", "grantId", "employeeId", "employeeName",
     "userId", "userName", "capabilitySubset", "scopeJson", "expiryAt", "decision")
  SELECT $1, g."id", g."employee_id", e."name",
         g."user_id", u."username", g."capability_subset", g."scope_json",
         g."expiry_at", 'pending'
    FROM "employee_grant" AS g
    JOIN "employee" AS e ON e."id" = g."employee_id"
    LEFT JOIN "users" AS u ON u."id" = g."user_id"
   WHERE g."status" = 'active'
  ON CONFLICT ("campaignId", "grantId") DO NOTHING
  RETURNING "id"
`;

/** 活动内复核项按裁决分组的全量计数（不受详情 500 项展示上限影响）。 */
export const ACCESS_REVIEW_COUNTS_SQL = `
  SELECT "decision", COUNT(*)::int AS "count"
    FROM "access_review_items"
   WHERE "campaignId" = $1
   GROUP BY "decision"
`;

/**
 * 列表页计数：按 campaignId 批量分组（一次查询填满整页，避免每行 N+1）。
 * `$1::uuid[]` 由 pg 驱动把 JS 数组编码成 PG 数组。
 */
export const ACCESS_REVIEW_COUNTS_BY_CAMPAIGNS_SQL = `
  SELECT "campaignId", "decision", COUNT(*)::int AS "count"
    FROM "access_review_items"
   WHERE "campaignId" = ANY($1::uuid[])
   GROUP BY "campaignId", "decision"
`;

/** TypeORM/PG 对 INSERT/UPDATE/DELETE 可能返回 `[rows, rowCount]` 二元组。 */
function returningRows<T>(raw: unknown): T[] {
  if (!Array.isArray(raw)) return [];
  if (raw.length === 2 && Array.isArray(raw[0]) && typeof raw[1] === "number") {
    return raw[0] as T[];
  }
  return raw as T[];
}

function optionalText(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function emptyCounts(): AccessReviewCountsDto {
  return { total: 0, pending: 0, keep: 0, revoke: 0 };
}

function addDecisionCount(
  counts: AccessReviewCountsDto,
  decision: string,
  amount: number,
): void {
  counts.total += amount;
  if (decision === "pending") counts.pending += amount;
  else if (decision === "keep") counts.keep += amount;
  else if (decision === "revoke") counts.revoke += amount;
}

/**
 * W15-1 数字员工授权定期复核服务。
 *
 * ## 生命周期
 * `draft` --start--> `active` --complete--> `completed`
 * `draft|active` --cancel--> `cancelled`
 *
 * - **start**：同一事务内先条件写 `draft→active`，再 `INSERT ... SELECT` 快照
 *   `employee_grant` 的 active 行；快照为 0 条即抛 `ACCESS_REVIEW_EMPTY_SCOPE`，
 *   事务回滚把活动留在 draft（可补授权后重试）。并发两方启动只有一方能命中
 *   `status='draft'` 条件写。
 * - **decision**：同一事务内条件写复核项 `pending→keep|revoke`；`revoke` 先前置
 *   条件写 `employee_grant` `active→revoked`（写 `revokedAt`），失败抛
 *   `ACCESS_REVIEW_GRANT_NOT_ACTIVE` 并回滚整个事务（复核项保持 pending）。
 * - **complete**：条件写 `active→completed`，允许残留 pending 项，返回 pending
 *   计数；**cancel**：条件写 `draft|active→cancelled`。
 *
 * 所有状态迁移都是「带旧状态谓词的 UPDATE + 检查 affected」，绝不「读整行 →
 * 改字段 → 回写」（ADR-026）。审计 `@Optional() AuditService` fail-open：
 * 业务已提交后写审计，失败只 warn。
 */
@Injectable()
export class AccessReviewService {
  private readonly logger = new Logger(AccessReviewService.name);

  constructor(
    @InjectRepository(AccessReviewCampaign)
    private readonly campaigns: Repository<AccessReviewCampaign>,
    @InjectRepository(AccessReviewItem)
    private readonly items: Repository<AccessReviewItem>,
    private readonly dataSource: DataSource,
    @Optional()
    private readonly audit: AuditService | null = null,
  ) {}

  /** 新建复核活动（draft；dueAt 可选）。 */
  async create(
    user: AuthUser,
    dto: CreateAccessReviewCampaignDto,
  ): Promise<AccessReviewCampaignViewDto> {
    this.assertAdmin(user);

    const now = new Date();
    const dueAt = dto.dueAt ? new Date(dto.dueAt) : null;
    const row = this.campaigns.create({
      id: randomUUID(),
      name: dto.name.trim(),
      description: optionalText(dto.description),
      status: "draft",
      dueAt: dueAt && !Number.isNaN(dueAt.getTime()) ? dueAt : null,
      createdByUserId: user.id,
      createdByUsername: user.username ?? null,
      startedAt: null,
      completedAt: null,
      createdAt: now,
      updatedAt: now,
    });
    // adr-026-exempt: 新建实体首次落库插入（非读取既有行后回写）。
    await this.campaigns.insert(row);

    await this.writeAudit({
      user,
      action: "access_review.create",
      resourceId: row.id,
      detail: {
        name: row.name,
        dueAt: row.dueAt ? row.dueAt.toISOString() : null,
      },
    });
    return this.toCampaignView(row, emptyCounts());
  }

  /** 分页列表（status / overdueOnly 过滤；createdAt DESC，id DESC 兜同批时间戳）。 */
  async list(
    query: ListAccessReviewCampaignsQueryDto,
  ): Promise<AccessReviewCampaignListDto> {
    const page = clampPage(query?.page);
    const pageSize = clampPageSize(query?.pageSize);

    if (query?.overdueOnly && query?.status && query.status !== "active") {
      return {
        items: [],
        total: 0,
        page,
        pageSize,
        totalPages: 0,
      };
    }

    const where = query?.overdueOnly
      ? { status: "active" as const, dueAt: LessThan(new Date()) }
      : query?.status
        ? { status: query.status }
        : {};

    const [rows, total] = await this.campaigns.findAndCount({
      where,
      order: { createdAt: "DESC", id: "DESC" },
      skip: (page - 1) * pageSize,
      take: pageSize,
    });
    const countsByCampaign = await this.loadCountsForCampaigns(
      rows.map((row) => row.id),
    );

    return {
      items: rows.map((row) =>
        this.toCampaignView(row, countsByCampaign.get(row.id) ?? emptyCounts()),
      ),
      total,
      page,
      pageSize,
      totalPages: Math.ceil(total / pageSize),
    };
  }

  /** 活动详情：活动（含全量 itemCounts）+ 快照项（≤500）。 */
  async detail(id: string): Promise<AccessReviewCampaignDetailDto> {
    const campaign = await this.campaigns.findOne({ where: { id } });
    if (!campaign) {
      throw AccessReviewErrors.campaignNotFound();
    }

    const [items, itemCounts] = await Promise.all([
      this.items.find({
        where: { campaignId: id },
        order: { employeeName: "ASC", createdAt: "ASC", id: "ASC" },
        take: ACCESS_REVIEW_DETAIL_ITEM_LIMIT,
      }),
      this.loadCounts(id),
    ]);

    return {
      campaign: this.toCampaignView(campaign, itemCounts),
      items: items.map((row) => this.toItemView(row)),
    };
  }

  /**
   * 启动复核：条件写 `draft→active` + 同事务快照 active 授权。
   *
   * 快照为空 → `ACCESS_REVIEW_EMPTY_SCOPE`（409），事务回滚保持 draft。
   */
  async start(user: AuthUser, id: string): Promise<AccessReviewStartResultDto> {
    this.assertAdmin(user);

    // 预读只用于 404 / 409 的**错误语义**；真正的状态门是事务内的条件 UPDATE。
    const existing = await this.campaigns.findOne({ where: { id } });
    if (!existing) {
      throw AccessReviewErrors.campaignNotFound();
    }
    if (existing.status !== "draft") {
      throw AccessReviewErrors.invalidState(existing.status);
    }

    const now = new Date();
    const outcome = await this.dataSource.transaction(async (manager) => {
      const campaignRepo = manager.getRepository(AccessReviewCampaign);
      const updated = await campaignRepo.update(
        { id, status: "draft" },
        { status: "active", startedAt: now, updatedAt: now },
      );
      if (!updated.affected) {
        const current = await campaignRepo.findOne({ where: { id } });
        if (!current) throw AccessReviewErrors.campaignNotFound();
        throw AccessReviewErrors.invalidState(current.status);
      }

      const inserted = returningRows<{ id: string }>(
        await manager.query(ACCESS_REVIEW_SNAPSHOT_SQL, [id]),
      );
      if (inserted.length === 0) {
        // 抛错回滚上面的 draft→active：活动保持 draft，补授权后可重试。
        throw AccessReviewErrors.emptyScope();
      }

      const campaign = await campaignRepo.findOne({ where: { id } });
      if (!campaign) {
        throw AccessReviewErrors.campaignNotFound();
      }
      return {
        campaign,
        counts: await this.loadCounts(id, manager),
        inserted: inserted.length,
      };
    });

    await this.writeAudit({
      user,
      action: "access_review.start",
      resourceId: id,
      detail: { itemCount: outcome.inserted },
    });

    return {
      campaign: this.toCampaignView(outcome.campaign, outcome.counts),
      counts: outcome.counts,
    };
  }

  /**
   * 单项裁决：条件写 `pending→keep|revoke`；`revoke` 在同一事务内条件撤销源授权。
   *
   * 事务顺序（先撤销、后裁决）保证并发下不会出现「授权已撤销但复核项仍 pending」：
   * 任一步失败整事务回滚；另一方先落定的裁决会让本次条件写命中 0 行（409）。
   */
  async decide(
    user: AuthUser,
    id: string,
    itemId: string,
    dto: DecideAccessReviewItemDto,
  ): Promise<AccessReviewDecisionResultDto> {
    this.assertAdmin(user);

    const result = await this.dataSource.transaction(async (manager) => {
      const campaignRepo = manager.getRepository(AccessReviewCampaign);
      const itemRepo = manager.getRepository(AccessReviewItem);
      const grantRepo = manager.getRepository(EmployeeGrant);

      const campaign = await campaignRepo.findOne({ where: { id } });
      if (!campaign) {
        throw AccessReviewErrors.campaignNotFound();
      }
      if (campaign.status !== "active") {
        throw AccessReviewErrors.invalidState(campaign.status);
      }

      const item = await itemRepo.findOne({
        where: { id: itemId, campaignId: id },
      });
      if (!item) {
        throw AccessReviewErrors.itemNotFound();
      }
      if (item.decision !== "pending") {
        throw AccessReviewErrors.invalidState(item.decision);
      }

      const now = new Date();
      if (dto.decision === "revoke") {
        const revoked = await grantRepo.update(
          { id: item.grantId, status: "active" },
          { status: "revoked", revokedAt: now, updatedAt: now },
        );
        if (!revoked.affected) {
          throw AccessReviewErrors.grantNotActive(item.grantId);
        }
      }

      const updated = await itemRepo.update(
        { id: itemId, campaignId: id, decision: "pending" },
        {
          decision: dto.decision,
          decidedByUserId: user.id,
          decidedByUsername: user.username ?? null,
          decidedAt: now,
          note: optionalText(dto.note),
          updatedAt: now,
        },
      );
      if (!updated.affected) {
        const current = await itemRepo.findOne({
          where: { id: itemId, campaignId: id },
        });
        if (!current) throw AccessReviewErrors.itemNotFound();
        throw AccessReviewErrors.invalidState(current.decision);
      }

      const refreshed = await itemRepo.findOne({
        where: { id: itemId, campaignId: id },
      });
      if (!refreshed) {
        throw AccessReviewErrors.itemNotFound();
      }
      return {
        item: refreshed,
        counts: await this.loadCounts(id, manager),
      };
    });

    await this.writeAudit({
      user,
      action: "access_review.item_decided",
      resourceId: id,
      detail: {
        itemId,
        grantId: result.item.grantId,
        employeeId: result.item.employeeId,
        decision: dto.decision,
      },
    });
    if (dto.decision === "revoke") {
      // 与 EmployeeGrantService.revoke 的审计行对齐：resource=employee、
      // detail 只带 employeeId / userId / status。
      await this.writeAudit({
        user,
        action: "employee.grant.revoke",
        resource: "employee",
        resourceId: result.item.grantId,
        detail: {
          employeeId: result.item.employeeId,
          userId: result.item.userId,
          status: "revoked",
        },
      });
    }

    return {
      item: this.toItemView(result.item),
      counts: result.counts,
    };
  }

  /** 完成复核：`active→completed`（允许残留 pending，返回其数量）。 */
  async complete(
    user: AuthUser,
    id: string,
  ): Promise<AccessReviewCompleteResultDto> {
    this.assertAdmin(user);

    const now = new Date();
    const updated = await this.campaigns.update(
      { id, status: "active" },
      { status: "completed", completedAt: now, updatedAt: now },
    );
    if (!updated.affected) {
      const current = await this.campaigns.findOne({ where: { id } });
      if (!current) throw AccessReviewErrors.campaignNotFound();
      throw AccessReviewErrors.invalidState(current.status);
    }

    const campaign = await this.campaigns.findOne({ where: { id } });
    if (!campaign) {
      throw AccessReviewErrors.campaignNotFound();
    }
    const counts = await this.loadCounts(id);

    await this.writeAudit({
      user,
      action: "access_review.complete",
      resourceId: id,
      detail: { pendingCount: counts.pending },
    });

    return {
      campaign: this.toCampaignView(campaign, counts),
      pendingCount: counts.pending,
    };
  }

  /** 取消复核：`draft|active→cancelled`（历史快照项保留）。 */
  async cancel(
    user: AuthUser,
    id: string,
  ): Promise<AccessReviewCampaignViewDto> {
    this.assertAdmin(user);

    const existing = await this.campaigns.findOne({ where: { id } });
    if (!existing) {
      throw AccessReviewErrors.campaignNotFound();
    }
    if (existing.status !== "draft" && existing.status !== "active") {
      throw AccessReviewErrors.invalidState(existing.status);
    }

    const now = new Date();
    const updated = await this.campaigns.update(
      { id, status: In(["draft", "active"]) },
      { status: "cancelled", updatedAt: now },
    );
    if (!updated.affected) {
      const current = await this.campaigns.findOne({ where: { id } });
      if (!current) throw AccessReviewErrors.campaignNotFound();
      throw AccessReviewErrors.invalidState(current.status);
    }

    const campaign = (await this.campaigns.findOne({ where: { id } })) ?? {
      ...existing,
      status: "cancelled" as const,
      updatedAt: now,
    };

    await this.writeAudit({
      user,
      action: "access_review.cancel",
      resourceId: id,
      detail: { previousStatus: existing.status },
    });

    return this.toCampaignView(campaign, await this.loadCounts(id));
  }

  /* ─────────────────────────── 内部 ─────────────────────────── */

  private assertAdmin(user: AuthUser): void {
    if (!user || user.role !== UserRole.ADMIN) {
      throw AccessReviewErrors.forbidden();
    }
  }

  /** 全量计数：走原生 GROUP BY（详情 500 项上限只约束展示，不约束计数）。 */
  private async loadCounts(
    campaignId: string,
    manager?: EntityManager,
  ): Promise<AccessReviewCountsDto> {
    const runner = manager ?? this.dataSource;
    const rows = returningRows<{ decision: string; count: number | string }>(
      await runner.query(ACCESS_REVIEW_COUNTS_SQL, [campaignId]),
    );
    const counts = emptyCounts();
    for (const row of rows) {
      addDecisionCount(counts, row.decision, Number(row.count) || 0);
    }
    return counts;
  }

  /** 列表页计数：一次分组查询覆盖整页活动（无 N+1）。 */
  private async loadCountsForCampaigns(
    campaignIds: string[],
  ): Promise<Map<string, AccessReviewCountsDto>> {
    const byCampaign = new Map<string, AccessReviewCountsDto>();
    for (const id of campaignIds) {
      byCampaign.set(id, emptyCounts());
    }
    if (campaignIds.length === 0) return byCampaign;

    const rows = returningRows<{
      campaignId: string;
      decision: string;
      count: number | string;
    }>(
      await this.dataSource.query(ACCESS_REVIEW_COUNTS_BY_CAMPAIGNS_SQL, [
        campaignIds,
      ]),
    );
    for (const row of rows) {
      const counts = byCampaign.get(row.campaignId);
      if (!counts) continue;
      addDecisionCount(counts, row.decision, Number(row.count) || 0);
    }
    return byCampaign;
  }

  private toCampaignView(
    row: AccessReviewCampaign,
    itemCounts: AccessReviewCountsDto,
  ): AccessReviewCampaignViewDto {
    return {
      id: row.id,
      name: row.name,
      description: row.description ?? null,
      status: row.status,
      dueAt: row.dueAt ?? null,
      overdue: isAccessReviewCampaignOverdue(row),
      createdByUserId: row.createdByUserId,
      createdByUsername: row.createdByUsername ?? null,
      startedAt: row.startedAt ?? null,
      completedAt: row.completedAt ?? null,
      itemCounts,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  private toItemView(row: AccessReviewItem): AccessReviewItemViewDto {
    return {
      id: row.id,
      campaignId: row.campaignId,
      grantId: row.grantId,
      employeeId: row.employeeId,
      employeeName: row.employeeName,
      userId: row.userId ?? null,
      userName: row.userName ?? null,
      capabilitySubset: Array.isArray(row.capabilitySubset)
        ? row.capabilitySubset
        : [],
      scopeJson: row.scopeJson ?? {},
      expiryAt: row.expiryAt ?? null,
      decision: row.decision,
      decidedByUserId: row.decidedByUserId ?? null,
      decidedByUsername: row.decidedByUsername ?? null,
      decidedAt: row.decidedAt ?? null,
      note: row.note ?? null,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  /** 审计 fail-open：业务已提交，审计失败只 warn（不改变端点成功语义）。 */
  private async writeAudit(payload: {
    user?: AuthUser | null;
    action: string;
    resource?: string;
    resourceId: string;
    detail?: Record<string, unknown>;
  }): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log({
        userId: payload.user?.id,
        username: payload.user?.username,
        action: payload.action,
        resource: payload.resource ?? "access_review",
        resourceId: payload.resourceId,
        detail: payload.detail,
      });
    } catch (err: unknown) {
      this.logger.warn(
        `Audit write failed for ${payload.action}: ` +
          (err instanceof Error ? err.message : String(err)),
      );
    }
  }
}
