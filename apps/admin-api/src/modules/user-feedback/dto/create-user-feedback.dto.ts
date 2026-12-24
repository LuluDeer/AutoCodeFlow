import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
  IsBoolean,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
} from "class-validator";

import {
  USER_FEEDBACK_CATEGORIES,
  type UserFeedbackCategory,
} from "../entities/user-feedback.entity";

/** 标题上限（与列宽 varchar(200) 同口径）。 */
export const USER_FEEDBACK_TITLE_MAX = 200;

/** 正文上限（text 列，应用层限长防止异常大载荷）。 */
export const USER_FEEDBACK_CONTENT_MAX = 20000;

/** 联系方式上限（与列宽 varchar(200) 同口径）。 */
export const USER_FEEDBACK_CONTACT_MAX = 200;

/** 新建反馈请求体（`POST /user-feedback`）。 */
export class CreateUserFeedbackDto {
  @ApiProperty({ maxLength: USER_FEEDBACK_TITLE_MAX })
  @IsString()
  @IsNotEmpty()
  @MaxLength(USER_FEEDBACK_TITLE_MAX)
  title: string;

  @ApiProperty({ maxLength: USER_FEEDBACK_CONTENT_MAX })
  @IsString()
  @IsNotEmpty()
  @MaxLength(USER_FEEDBACK_CONTENT_MAX)
  content: string;

  @ApiPropertyOptional({
    enum: [...USER_FEEDBACK_CATEGORIES],
    default: "other",
    description: "反馈类别",
  })
  @IsOptional()
  @IsIn([...USER_FEEDBACK_CATEGORIES])
  category?: UserFeedbackCategory;

  @ApiPropertyOptional({
    default: false,
    description: "匿名提交；匿名条目仅创建者与管理员可见提交人 / 联系方式",
  })
  @IsOptional()
  @IsBoolean()
  anonymous?: boolean;

  @ApiPropertyOptional({
    nullable: true,
    maxLength: USER_FEEDBACK_CONTACT_MAX,
    description: "可选联系方式",
  })
  @IsOptional()
  @IsString()
  @MaxLength(USER_FEEDBACK_CONTACT_MAX)
  contact?: string | null;
}
