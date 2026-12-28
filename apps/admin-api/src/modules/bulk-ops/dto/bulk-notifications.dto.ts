import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
} from "class-validator";
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

/** 通知批量动作值域（通知实体无归档列，首批仅开放标已读）。 */
export const NOTIFICATION_BULK_ACTIONS = ["mark_read"] as const;

export type NotificationBulkAction = (typeof NOTIFICATION_BULK_ACTIONS)[number];

/** POST /bulk-ops/notifications 请求体。 */
export class BulkNotificationsDto {
  @ApiProperty({
    enum: [...NOTIFICATION_BULK_ACTIONS],
    description: "批量动作",
  })
  @IsIn([...NOTIFICATION_BULK_ACTIONS])
  action: NotificationBulkAction;

  @ApiProperty({
    type: [String],
    maxItems: 200,
    description: "通知 id 列表（去重后 1..200）",
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @IsString({ each: true })
  ids: string[];

  @ApiPropertyOptional({
    default: false,
    description: "预览模式：只校验不落库",
  })
  @IsOptional()
  @IsBoolean()
  dryRun?: boolean;
}
