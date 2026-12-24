import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

import type { PromptVisibility } from "../entities/prompt-template.entity";

/** 提示词模板视图对象（`favorited` / `isMine` 由服务层按当前用户计算）。 */
export class PromptTemplateViewDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  title: string;

  @ApiPropertyOptional({ nullable: true })
  description: string | null;

  @ApiProperty()
  body: string;

  @ApiPropertyOptional({ nullable: true })
  category: string | null;

  @ApiProperty({ type: [String], description: "从正文提取的变量名" })
  variables: string[];

  @ApiProperty({ enum: ["private", "team", "org"] })
  visibility: PromptVisibility;

  @ApiPropertyOptional({ nullable: true })
  teamKey: string | null;

  @ApiProperty()
  ownerUserId: string;

  @ApiProperty()
  usageCount: number;

  @ApiProperty()
  version: number;

  @ApiPropertyOptional({ nullable: true, type: String, format: "date-time" })
  archivedAt: Date | null;

  @ApiProperty()
  createdAt: Date;

  @ApiProperty()
  updatedAt: Date;

  @ApiProperty({ description: "当前用户是否已收藏" })
  favorited: boolean;

  @ApiProperty({ description: "当前用户是否为属主" })
  isMine: boolean;
}

/** 模板分页列表信封。 */
export class PromptTemplateListDto {
  @ApiProperty({ type: [PromptTemplateViewDto] })
  items: PromptTemplateViewDto[];

  @ApiProperty()
  total: number;

  @ApiProperty()
  page: number;

  @ApiProperty()
  pageSize: number;
}

/** 渲染结果：正文 + 实际替换的变量名。 */
export class PromptTemplateRenderResultDto {
  @ApiProperty({ description: "渲染后的正文（纯文本替换，不做表达式求值）" })
  text: string;

  @ApiProperty({
    type: [String],
    description: "本次实际替换的变量名（按首次出现顺序）",
  })
  usedVariables: string[];
}

/** 使用计数自增结果。 */
export class PromptTemplateUseResultDto {
  @ApiProperty()
  id: string;

  @ApiProperty({ description: "自增后的累计使用次数" })
  usageCount: number;
}

/** 收藏 / 取消收藏结果。 */
export class PromptTemplateFavoriteResultDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  favorited: boolean;
}
