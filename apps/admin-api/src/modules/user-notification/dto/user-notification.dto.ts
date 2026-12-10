import { ApiProperty } from "@nestjs/swagger";

/** 收件箱行：不暴露 userId（查询恒按当前用户过滤）。 */
export class UserNotificationItemDto {
  @ApiProperty({ description: "通知 ID（uuid）" })
  id: string;

  @ApiProperty({
    description: "通知种类（v1：employee.grant.request.approved / rejected）",
  })
  kind: string;

  @ApiProperty({
    description: "机器可读载荷（前端按 kind 本地化，DB 不存正文）",
    type: Object,
  })
  payload: Record<string, unknown>;

  @ApiProperty({
    type: String,
    format: "date-time",
    nullable: true,
    description: "已读时间（未读为 null）",
  })
  readAt: Date | null;

  @ApiProperty({ type: String, format: "date-time", description: "创建时间" })
  createdAt: Date;
}

/** `GET /user-notifications` 响应信封。 */
export class UserNotificationListDto {
  @ApiProperty({ type: [UserNotificationItemDto], description: "当前页通知" })
  data: UserNotificationItemDto[];

  @ApiProperty({ description: "总数（仅本人）" })
  total: number;

  @ApiProperty({ description: "当前页码（从 1 起）" })
  page: number;

  @ApiProperty({ description: "每页条数（默认 20，上限 100）" })
  pageSize: number;
}

/** `GET /user-notifications/unread-count` 响应。 */
export class UserNotificationUnreadCountDto {
  @ApiProperty({ description: "未读通知数（read_at IS NULL）" })
  count: number;
}

/** `POST /user-notifications/:id/read` 响应：标记后的完整行（幂等返回原 readAt）。 */
export class UserNotificationReadResultDto extends UserNotificationItemDto {}

/** `POST /user-notifications/read-all` 响应：本次实际更新的行数。 */
export class UserNotificationReadAllResultDto {
  @ApiProperty({ description: "本次标记为已读的行数" })
  updated: number;
}
