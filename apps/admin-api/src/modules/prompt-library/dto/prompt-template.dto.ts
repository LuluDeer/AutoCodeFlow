import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Transform } from "class-transformer";
import {
  IsBoolean,
  IsIn,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  MaxLength,
} from "class-validator";

import { PageQueryDto } from "../../../common/dto/pagination.dto";
import {
  PROMPT_VISIBILITIES,
  type PromptVisibility,
} from "../entities/prompt-template.entity";

/** 标题 / 分类 / 团队标识 / 正文字段的长度上限（与迁移 DDL 同口径）。 */
export const PROMPT_TITLE_MAX = 120;
export const PROMPT_DESCRIPTION_MAX = 500;
export const PROMPT_CATEGORY_MAX = 64;
export const PROMPT_TEAM_KEY_MAX = 64;
/** 正文上限：20k 字符。模板是"可复用指令"，不需要更长的载荷。 */
export const PROMPT_BODY_MAX = 20_000;

/** POST /prompt-templates：新建模板。 */
export class CreatePromptTemplateDto {
  @ApiProperty({ maxLength: PROMPT_TITLE_MAX, description: "模板标题" })
  @IsString()
  @IsNotEmpty()
  @MaxLength(PROMPT_TITLE_MAX)
  title: string;

  @ApiPropertyOptional({
    maxLength: PROMPT_DESCRIPTION_MAX,
    description: "模板说明（可选）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(PROMPT_DESCRIPTION_MAX)
  description?: string;

  @ApiProperty({
    maxLength: PROMPT_BODY_MAX,
    description: "模板正文，支持 {{var}} 占位（服务端据此提取 variables）",
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(PROMPT_BODY_MAX)
  body: string;

  @ApiPropertyOptional({
    maxLength: PROMPT_CATEGORY_MAX,
    description: "分类（可选，自由文本）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(PROMPT_CATEGORY_MAX)
  category?: string;

  @ApiPropertyOptional({
    enum: PROMPT_VISIBILITIES,
    default: "private",
    description: "可见性：private 仅本人；team 团队共享；org 组织内全员",
  })
  @IsOptional()
  @IsIn(PROMPT_VISIBILITIES)
  visibility?: PromptVisibility;

  @ApiPropertyOptional({
    maxLength: PROMPT_TEAM_KEY_MAX,
    description: "团队标识（仅 visibility=team 时有意义）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(PROMPT_TEAM_KEY_MAX)
  teamKey?: string;
}

/** PATCH /prompt-templates/:id：局部更新（variables 由正文重算，不可直接传）。 */
export class UpdatePromptTemplateDto {
  @ApiPropertyOptional({ maxLength: PROMPT_TITLE_MAX, description: "模板标题" })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(PROMPT_TITLE_MAX)
  title?: string;

  @ApiPropertyOptional({
    maxLength: PROMPT_DESCRIPTION_MAX,
    description: "模板说明（传空串表示清空）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(PROMPT_DESCRIPTION_MAX)
  description?: string;

  @ApiPropertyOptional({
    maxLength: PROMPT_BODY_MAX,
    description: "模板正文（改动后服务端重算 variables）",
  })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(PROMPT_BODY_MAX)
  body?: string;

  @ApiPropertyOptional({
    maxLength: PROMPT_CATEGORY_MAX,
    description: "分类（传空串表示清空）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(PROMPT_CATEGORY_MAX)
  category?: string;

  @ApiPropertyOptional({ enum: PROMPT_VISIBILITIES, description: "可见性" })
  @IsOptional()
  @IsIn(PROMPT_VISIBILITIES)
  visibility?: PromptVisibility;

  @ApiPropertyOptional({
    maxLength: PROMPT_TEAM_KEY_MAX,
    description: "团队标识（传空串表示清空）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(PROMPT_TEAM_KEY_MAX)
  teamKey?: string;
}

/** 查询参数布尔开关：`true` / `1` 视为真，其余（含缺省）为假。 */
const toQueryBoolean = ({ value }: { value: unknown }): unknown =>
  value === true || value === "true" || value === "1"
    ? true
    : value === false || value === "false" || value === "0"
      ? false
      : value;

/** GET /prompt-templates：检索 + 过滤 + 分页。 */
export class ListPromptTemplatesQueryDto extends PageQueryDto {
  @ApiPropertyOptional({ description: "按标题 / 正文关键字模糊搜索" })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  q?: string;

  @ApiPropertyOptional({
    maxLength: PROMPT_CATEGORY_MAX,
    description: "按分类精确过滤",
  })
  @IsOptional()
  @IsString()
  @MaxLength(PROMPT_CATEGORY_MAX)
  category?: string;

  @ApiPropertyOptional({
    enum: PROMPT_VISIBILITIES,
    description: "按可见性过滤",
  })
  @IsOptional()
  @IsIn(PROMPT_VISIBILITIES)
  visibility?: PromptVisibility;

  @ApiPropertyOptional({
    default: false,
    description: "true 时只返回当前用户创建的模板",
  })
  @IsOptional()
  @Transform(toQueryBoolean)
  @IsBoolean()
  mine?: boolean;

  @ApiPropertyOptional({
    default: false,
    description: "true 时只返回当前用户收藏的模板",
  })
  @IsOptional()
  @Transform(toQueryBoolean)
  @IsBoolean()
  favorites?: boolean;
}

/** POST /prompt-templates/:id/render：渲染占位符（纯文本替换，不求值）。 */
export class RenderPromptTemplateDto {
  @ApiPropertyOptional({
    type: Object,
    additionalProperties: true,
    description:
      "变量取值表（键为变量名；缺失的变量会 400 并在 params.missing 列出）",
  })
  @IsOptional()
  @IsObject()
  variables?: Record<string, unknown>;
}
