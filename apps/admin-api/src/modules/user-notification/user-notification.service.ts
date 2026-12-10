import { Injectable } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { randomUUID } from "node:crypto";
import { IsNull, Repository } from "typeorm";

import { AppError } from "../../common/errors/app-error";
import { ErrorCode } from "../../common/errors/error-codes";
import {
  clampPage,
  clampPageSize,
} from "../../common/utils/pagination-bounds.util";
import {
  UserNotificationItemDto,
  UserNotificationListDto,
  UserNotificationReadAllResultDto,
  UserNotificationUnreadCountDto,
} from "./dto/user-notification.dto";
import { UserNotification } from "./entities/user-notification.entity";

/** 收件箱默认页大小（契约 §2.1 A-2：默认 20，上限 100）。 */
const NOTIFICATION_DEFAULT_PAGE_SIZE = 20;

/** `UserNotificationService.create` 的入参（审批侧 best-effort 写入用）。 */
export interface CreateUserNotificationInput {
  userId: number;
  kind: string;
  payload: Record<string, unknown>;
}

/** DB 行 → 响应行：不泄露 `userId`。 */
function toItemDto(row: UserNotification): UserNotificationItemDto {
  return {
    id: row.id,
    kind: row.kind,
    payload: row.payload,
    readAt: row.readAt,
    createdAt: row.createdAt,
  };
}

/**
 * 站内通知收件箱读写服务（R359 切片 A）。
 *
 * 归属纪律：所有读/写路径的条件里都带 `userId`，**绝不按 id 单独查再判归属**
 * ——那会在并发删除/改派时产生 TOCTOU。单条标记已读用条件 UPDATE，已读重放
 * 命中 0 行也按幂等成功返回（读回当前 readAt）。
 */
@Injectable()
export class UserNotificationService {
  constructor(
    @InjectRepository(UserNotification)
    private readonly repo: Repository<UserNotification>,
  ) {}

  /** 写入一条通知（由审批侧 best-effort 调用；失败由调用方 warn 降级）。 */
  async create(input: CreateUserNotificationInput): Promise<UserNotification> {
    const row: UserNotification = {
      id: randomUUID(),
      userId: input.userId,
      kind: input.kind,
      payload: input.payload ?? {},
      readAt: null,
      createdAt: new Date(),
    };
    await this.repo.insert(row);
    return row;
  }

  /** 当前用户收件箱：createdAt DESC，分页 20/100。 */
  async list(
    userId: number,
    opts: { page?: number; pageSize?: number } = {},
  ): Promise<UserNotificationListDto> {
    const page = clampPage(opts.page);
    const pageSize = clampPageSize(
      opts.pageSize,
      NOTIFICATION_DEFAULT_PAGE_SIZE,
    );
    const [rows, total] = await this.repo.findAndCount({
      where: { userId },
      order: { createdAt: "DESC", id: "DESC" },
      skip: (page - 1) * pageSize,
      take: pageSize,
    });
    return { data: rows.map(toItemDto), total, page, pageSize };
  }

  /** 当前用户未读数（read_at IS NULL）。 */
  async unreadCount(userId: number): Promise<UserNotificationUnreadCountDto> {
    const count = await this.repo.count({
      where: { userId, readAt: IsNull() },
    });
    return { count };
  }

  /**
   * 单条标记已读：仅本人可见；不存在/他人 → `NOTIFICATION_NOT_FOUND`。
   * 已读重放直接返回持久化的 readAt，重复调用不产生新写入。
   */
  async markRead(userId: number, id: string): Promise<UserNotificationItemDto> {
    const row = await this.repo.findOne({ where: { id, userId } });
    if (!row) {
      throw new AppError(ErrorCode.NOTIFICATION_NOT_FOUND, {
        notificationId: id,
      });
    }
    if (row.readAt) return toItemDto(row);

    await this.repo.update(
      { id, userId, readAt: IsNull() },
      { readAt: new Date() },
    );
    const updated = await this.repo.findOne({ where: { id, userId } });
    return toItemDto(updated ?? { ...row, readAt: new Date() });
  }

  /** 当前用户全部标记已读：条件 UPDATE，返回本次实际更新行数（幂等为 0）。 */
  async markAllRead(userId: number): Promise<UserNotificationReadAllResultDto> {
    const result = await this.repo.update(
      { userId, readAt: IsNull() },
      { readAt: new Date() },
    );
    return { updated: result.affected ?? 0 };
  }
}
