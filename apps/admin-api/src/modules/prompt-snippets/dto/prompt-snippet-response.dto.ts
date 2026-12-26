import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { PROMPT_SNIPPET_SCOPES } from "../entities/prompt-snippet.entity";

export class PromptSnippetVariableResponseDto {
  @ApiProperty({ example: "serviceName" })
  name: string;

  @ApiPropertyOptional({ example: "目标服务" })
  label?: string;

  @ApiPropertyOptional({ example: "admin-api" })
  defaultValue?: string;

  @ApiPropertyOptional({ example: true })
  required?: boolean;

  @ApiPropertyOptional({ example: "请输入服务名" })
  placeholder?: string;
}

export class PromptSnippetResponseDto {
  @ApiProperty({ format: "uuid" })
  id: string;

  @ApiProperty({ description: "属主用户 ID（users.id）" })
  ownerUserId: number;

  @ApiProperty({ enum: PROMPT_SNIPPET_SCOPES })
  scope: string;

  @ApiProperty()
  title: string;

  @ApiProperty({ type: String, nullable: true })
  description: string | null;

  @ApiProperty()
  content: string;

  @ApiProperty({ type: [PromptSnippetVariableResponseDto] })
  variables: PromptSnippetVariableResponseDto[];

  @ApiProperty({ example: "general" })
  category: string;

  @ApiProperty({ type: [String] })
  tags: string[];

  @ApiProperty({ type: String, format: "uuid", nullable: true })
  employeeId: string | null;

  @ApiProperty({ type: String, nullable: true, example: "/weekly-check" })
  slashCommand: string | null;

  @ApiProperty({ example: 0 })
  usageCount: number;

  @ApiProperty({ example: false })
  isPinned: boolean;

  @ApiProperty({ format: "date-time" })
  createdAt: string;

  @ApiProperty({ format: "date-time" })
  updatedAt: string;
}

export class PromptSnippetListResponseDto {
  @ApiProperty({ type: [PromptSnippetResponseDto] })
  items: PromptSnippetResponseDto[];

  @ApiProperty()
  total: number;

  @ApiProperty()
  page: number;

  @ApiProperty()
  pageSize: number;
}

export class RenderPromptSnippetResponseDto {
  @ApiProperty({ description: "替换占位符后的最终提示词" })
  rendered: string;

  @ApiProperty({
    type: [String],
    description: "缺失的必填变量名列表（为空表示全部必填项已就绪）",
  })
  missingRequired: string[];
}

export class ImportLocalPromptSnippetsResponseDto {
  @ApiProperty({ description: "本次成功导入的新片段数量" })
  imported: number;

  @ApiProperty({ description: "按标题去重或因空内容跳过的条目数量" })
  skipped: number;

  @ApiProperty({
    type: [PromptSnippetResponseDto],
    description: "本次新落库的片段列表",
  })
  items: PromptSnippetResponseDto[];
}
