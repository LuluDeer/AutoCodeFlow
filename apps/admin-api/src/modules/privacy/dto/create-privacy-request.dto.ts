import {
  IsIn,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
} from "class-validator";
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

import {
  PRIVACY_REQUEST_TYPES,
  type PrivacyRequestType,
} from "../entities/privacy-request.entity";

/**
 * 新建隐私请求（W6-9）。
 *
 * 口径：
 *  - 普通用户只能为自己发起 `export`（`subjectUserId` 缺省即本人）；
 *  - `erasure` 只有 ADMIN 可发起，且必须带二次确认串
 *    `confirm = "ERASE <subjectUserId>"`（不匹配 400）。
 */
export class CreatePrivacyRequestDto {
  @IsIn([...PRIVACY_REQUEST_TYPES])
  @ApiProperty({
    enum: [...PRIVACY_REQUEST_TYPES],
    description: "export = 数据导出；erasure = 匿名化删除（仅 ADMIN）",
  })
  type: PrivacyRequestType;

  /** 数据主体 id（`users.id`）；缺省 = 当前用户。普通用户不得指定他人。 */
  @IsOptional()
  @IsString()
  @Matches(/^[0-9]{1,18}$/, {
    message: "subjectUserId must be a numeric user id",
  })
  @ApiPropertyOptional({
    description: "数据主体用户 id；缺省为当前用户（erasure 必填）",
    example: "12",
  })
  subjectUserId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  @ApiPropertyOptional({ description: "申请理由（可选，最长 500）" })
  reason?: string;

  /** erasure 的二次确认串，必须逐字等于 `ERASE <subjectUserId>`。 */
  @IsOptional()
  @IsString()
  @MaxLength(80)
  @ApiPropertyOptional({
    description: 'erasure 必填二次确认串："ERASE <subjectUserId>"',
    example: "ERASE 12",
  })
  confirm?: string;
}
