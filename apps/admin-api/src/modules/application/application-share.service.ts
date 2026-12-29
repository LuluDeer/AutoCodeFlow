import { Injectable, Logger } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import type { Repository } from "typeorm";
import {
  ApplicationShare,
  type ApplicationShareRole,
} from "./entities/application-share.entity";
import {
  APPLICATION_SHARE_ROLES,
  APPLICATION_SHARES_MAX_PER_APP,
  type ApplicationShareItemDto,
  type CreateApplicationShareDto,
} from "./dto/application-share.dto";
import { UserRole } from "../users/entities/user.entity";
import { AppError } from "../../common/errors/app-error";
import { ErrorCode } from "../../common/errors/error-codes";

export type ShareActor =
  | {
      id: number;
      role?: UserRole;
    }
  | null
  | undefined;

/**
 * 应用成员分享 (viewer / editor) 的授权与 CRUD。
 *
 * 权限口径：ADMIN 或该应用 `ownerUserId` 才允许管理分享；非属主（含 share
 * editor）与不存在应用同形 404 APPLICATION_NOT_FOUND，不泄露应用存在性。
 * 所有查询走参数化 SQL，成员身份（username / displayName）在读取时联 users
 * 表补全。
 */
@Injectable()
export class ApplicationShareService {
  private readonly logger = new Logger(ApplicationShareService.name);

  constructor(
    @InjectRepository(ApplicationShare)
    private readonly repo: Repository<ApplicationShare>,
  ) {}

  /** 管理分享的守卫：仅 ADMIN 或属主；其余一律 404（与不存在同形）。 */
  async assertCanManage(appId: string, user: ShareActor): Promise<void> {
    if (!user || (user.role !== UserRole.ADMIN && !user.id)) {
      throw new AppError(ErrorCode.APPLICATION_NOT_FOUND, { id: appId });
    }
    const rows: Array<{ ownerUserId: number | null }> =
      await this.repo.manager.query(
        `SELECT "ownerUserId" FROM "applications" WHERE "id" = $1 LIMIT 1`,
        [appId],
      );
    const row = rows[0];
    if (!row || (user.role !== UserRole.ADMIN && row.ownerUserId !== user.id)) {
      throw new AppError(ErrorCode.APPLICATION_NOT_FOUND, { id: appId });
    }
  }

  async listShares(
    appId: string,
    user: ShareActor,
  ): Promise<{ items: ApplicationShareItemDto[]; total: number }> {
    await this.assertCanManage(appId, user);
    const items = await this.loadItems(appId);
    return { items, total: items.length };
  }

  async upsertShare(
    appId: string,
    dto: CreateApplicationShareDto,
    user: ShareActor,
  ): Promise<{ item: ApplicationShareItemDto }> {
    await this.assertCanManage(appId, user);
    // DTO 已由全局 ValidationPipe 校验；服务层对直调再做一次防御性检查。
    if (
      !Number.isInteger(dto?.userId) ||
      (dto as { userId?: number }).userId! < 1
    ) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: "userId must be a positive integer",
      });
    }
    if (!APPLICATION_SHARE_ROLES.includes(dto?.role)) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: "role must be viewer or editor",
      });
    }
    const userRows = await this.repo.manager.query(
      `SELECT 1 FROM "users" WHERE "id" = $1 LIMIT 1`,
      [dto.userId],
    );
    if (!userRows[0]) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: `user ${dto.userId} does not exist`,
      });
    }

    const existing: Array<{ userId: number; role: ApplicationShareRole }> =
      await this.repo.manager.query(
        `SELECT "user_id" AS "userId", "role" FROM "application_shares" WHERE "application_id" = $1 AND "user_id" = $2 LIMIT 1`,
        [appId, dto.userId],
      );
    if (!existing[0]) {
      const counts: Array<{ count: number }> = await this.repo.manager.query(
        `SELECT COUNT(*)::int AS "count" FROM "application_shares" WHERE "application_id" = $1`,
        [appId],
      );
      if (Number(counts[0]?.count ?? 0) >= APPLICATION_SHARES_MAX_PER_APP) {
        throw new AppError(ErrorCode.VALIDATION_FAILED, {
          detail: `at most ${APPLICATION_SHARES_MAX_PER_APP} shares per application`,
        });
      }
    }

    await this.repo.manager.query(
      `INSERT INTO "application_shares" ("application_id", "user_id", "role", "created_by")
       VALUES ($1, $2, $3, $4)
       ON CONFLICT ("application_id", "user_id")
       DO UPDATE SET "role" = EXCLUDED."role", "updated_at" = now()
       RETURNING "user_id" AS "userId", "role"`,
      [appId, dto.userId, dto.role, user?.id ?? null],
    );
    const items = await this.loadItems(appId);
    const item = items.find((i) => i.userId === dto.userId);
    if (!item) {
      // 并发删除 TOCTOU：行在 RETURNING 与 loadItems 之间被撤销。
      throw new AppError(ErrorCode.APPLICATION_NOT_FOUND, { id: appId });
    }
    return { item };
  }

  async deleteShare(
    appId: string,
    userId: number,
    user: ShareActor,
  ): Promise<{ ok: true }> {
    await this.assertCanManage(appId, user);
    await this.repo.manager.query(
      `DELETE FROM "application_shares" WHERE "application_id" = $1 AND "user_id" = $2`,
      [appId, userId],
    );
    return { ok: true };
  }

  private async loadItems(appId: string): Promise<ApplicationShareItemDto[]> {
    const rows: Array<{
      userId: number | string;
      username: string;
      displayName: string | null;
      role: ApplicationShareRole;
      createdAt: Date | string;
    }> = await this.repo.manager.query(
      `SELECT s.user_id AS "userId", u.username, u."displayName", s.role, s.created_at AS "createdAt"
       FROM "application_shares" s
       JOIN users u ON u.id = s.user_id
       WHERE s.application_id = $1
       ORDER BY s.created_at ASC, s.user_id ASC`,
      [appId],
    );
    return rows.map((r) => ({
      userId: Number(r.userId),
      username: r.username,
      displayName: r.displayName ?? null,
      role: r.role,
      createdAt:
        r.createdAt instanceof Date
          ? r.createdAt.toISOString()
          : new Date(r.createdAt).toISOString(),
    }));
  }
}
