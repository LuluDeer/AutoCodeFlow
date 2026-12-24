import { ApiPropertyOptional } from "@nestjs/swagger";
import {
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
import {
  USER_FEEDBACK_CONTACT_MAX,
  USER_FEEDBACK_CONTENT_MAX,
  USER_FEEDBACK_TITLE_MAX,
} from "./create-user-feedback.dto";

/**
 * 更新反馈请求体（`PATCH /user-feedback/:id`）。
 *
 * 字段缺省 = 保留旧值。创建者仅可在 `status='open'` 时编辑，否则 409；
 * ADMIN 可编辑任意状态的基础字段（title / content / category / contact）。
 * 匿名属性创建后不可更改。
 */
export class UpdateUserFeedbackDto {
  @ApiPropertyOptional({ maxLength: USER_FEEDBACK_TITLE_MAX })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(USER_FEEDBACK_TITLE_MAX)
  title?: string;

  @ApiPropertyOptional({ maxLength: USER_FEEDBACK_CONTENT_MAX })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(USER_FEEDBACK_CONTENT_MAX)
  content?: string;

  @ApiPropertyOptional({ enum: [...USER_FEEDBACK_CATEGORIES] })
  @IsOptional()
  @IsIn([...USER_FEEDBACK_CATEGORIES])
  category?: UserFeedbackCategory;

  @ApiPropertyOptional({
    nullable: true,
    maxLength: USER_FEEDBACK_CONTACT_MAX,
    description: "可选联系方式；传 null 或空串清空",
  })
  @IsOptional()
  @IsString()
  @MaxLength(USER_FEEDBACK_CONTACT_MAX)
  contact?: string | null;
}
