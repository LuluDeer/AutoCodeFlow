import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
  PROMPT_SNIPPET_SCOPES,
  PROMPT_SNIPPET_VARIABLE_TYPES,
} from "../entities/prompt-snippet.entity";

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

  @ApiPropertyOptional({
    enum: PROMPT_SNIPPET_VARIABLE_TYPES,
    example: "select",
  })
  type?: string;

  @ApiPropertyOptional({
    type: [String],
    example: ["staging", "prod"],
  })
  options?: string[];

  @ApiPropertyOptional({ type: Number, example: 1 })
  min?: number;

  @ApiPropertyOptional({ type: Number, example: 168 })
  max?: number;

  @ApiPropertyOptional({ example: "^INC-[0-9]+$" })
  pattern?: string;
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

export class PromptSnippetValueValidationErrorResponseDto {
  @ApiProperty({ example: "hours" })
  name: string;

  @ApiProperty({ example: "不能大于 168" })
  reason: string;
}

export class RenderPromptSnippetResponseDto {
  @ApiProperty({ description: "替换占位符与内置宏后的最终提示词" })
  rendered: string;

  @ApiProperty({
    type: [String],
    description: "缺失的必填变量名列表（为空表示全部必填项已就绪）",
  })
  missingRequired: string[];

  @ApiPropertyOptional({
    type: Object,
    additionalProperties: { type: "string" },
    description: "本次渲染实际解析的内置上下文宏键值映射",
  })
  resolvedMacros?: Record<string, string>;

  @ApiPropertyOptional({
    type: [PromptSnippetValueValidationErrorResponseDto],
    description: "类型化变量取值校验失败列表（为空表示全部取值合法）",
  })
  validationErrors?: PromptSnippetValueValidationErrorResponseDto[];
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

export class PromptSnippetMacroCatalogItemResponseDto {
  @ApiProperty({ example: "CURRENT_DATE" })
  name: string;

  @ApiProperty({ example: "{{CURRENT_DATE}}" })
  token: string;

  @ApiProperty({ enum: ["system", "context", "client"] })
  source: string;

  @ApiProperty()
  optional: boolean;

  @ApiProperty()
  description: string;

  @ApiProperty()
  descriptionEn: string;

  @ApiProperty()
  example: string;
}

export class PromptSnippetShorthandExampleResponseDto {
  @ApiProperty({ example: "{{env | select:staging,prod | default=staging}}" })
  syntax: string;

  @ApiProperty()
  description: string;

  @ApiProperty()
  descriptionEn: string;
}

export class PromptSnippetMacroCatalogResponseDto {
  @ApiProperty({ type: [PromptSnippetMacroCatalogItemResponseDto] })
  macros: PromptSnippetMacroCatalogItemResponseDto[];

  @ApiProperty({ type: [PromptSnippetShorthandExampleResponseDto] })
  shorthandExamples: PromptSnippetShorthandExampleResponseDto[];

  @ApiProperty({
    type: [String],
    enum: PROMPT_SNIPPET_VARIABLE_TYPES,
  })
  supportedVariableTypes: string[];
}

export class PromptSnippetVersionResponseDto {
  @ApiProperty({ format: "uuid" })
  id: string;

  @ApiProperty({ format: "uuid" })
  snippetId: string;

  @ApiProperty({ example: 1 })
  version: number;

  @ApiProperty()
  title: string;

  @ApiProperty()
  content: string;

  @ApiProperty({ type: [PromptSnippetVariableResponseDto] })
  variables: PromptSnippetVariableResponseDto[];

  @ApiProperty({ type: String, nullable: true })
  slashCommand: string | null;

  @ApiProperty({ type: String, nullable: true })
  commitMessage: string | null;

  @ApiProperty({ type: Number, nullable: true })
  authorUserId: number | null;

  @ApiProperty({ format: "date-time" })
  createdAt: string;
}

export class PromptSnippetVersionListResponseDto {
  @ApiProperty({ format: "uuid" })
  snippetId: string;

  @ApiProperty({ type: Number, nullable: true })
  latestVersion: number | null;

  @ApiProperty({ type: [PromptSnippetVersionResponseDto] })
  items: PromptSnippetVersionResponseDto[];

  @ApiProperty()
  total: number;

  @ApiProperty()
  page: number;

  @ApiProperty()
  pageSize: number;
}

export class PromptSnippetDiffLineResponseDto {
  @ApiProperty({ enum: ["context", "add", "remove"] })
  kind: string;

  @ApiProperty()
  content: string;

  @ApiProperty({ type: Number, nullable: true })
  oldLineNumber: number | null;

  @ApiProperty({ type: Number, nullable: true })
  newLineNumber: number | null;
}

export class PromptSnippetVersionDiffSideResponseDto {
  @ApiProperty()
  label: string;

  @ApiProperty({ type: Number, nullable: true })
  version: number | null;

  @ApiProperty()
  title: string;

  @ApiProperty({ type: String, nullable: true })
  slashCommand: string | null;

  @ApiProperty({ type: [PromptSnippetVariableResponseDto] })
  variables: PromptSnippetVariableResponseDto[];

  @ApiProperty({ type: String, format: "date-time", nullable: true })
  createdAt: string | null;
}

export class PromptSnippetVersionDiffStatsResponseDto {
  @ApiProperty()
  added: number;

  @ApiProperty()
  removed: number;

  @ApiProperty()
  unchanged: number;
}

export class PromptSnippetVersionDiffResponseDto {
  @ApiProperty({ format: "uuid" })
  snippetId: string;

  @ApiProperty({ example: "previous" })
  compareTo: string;

  @ApiProperty()
  hasChanges: boolean;

  @ApiProperty({ type: PromptSnippetVersionDiffSideResponseDto })
  from: PromptSnippetVersionDiffSideResponseDto;

  @ApiProperty({ type: PromptSnippetVersionDiffSideResponseDto })
  to: PromptSnippetVersionDiffSideResponseDto;

  @ApiProperty()
  titleChanged: boolean;

  @ApiProperty()
  slashCommandChanged: boolean;

  @ApiProperty()
  variablesChanged: boolean;

  @ApiProperty({ type: PromptSnippetVersionDiffStatsResponseDto })
  stats: PromptSnippetVersionDiffStatsResponseDto;

  @ApiProperty({ type: [PromptSnippetDiffLineResponseDto] })
  lines: PromptSnippetDiffLineResponseDto[];

  @ApiProperty()
  unifiedDiff: string;
}

export class RestorePromptSnippetVersionResponseDto {
  @ApiProperty({ type: PromptSnippetResponseDto })
  snippet: PromptSnippetResponseDto;

  @ApiProperty({ example: 1 })
  restoredFromVersion: number;

  @ApiProperty({ example: 3 })
  newVersion: number;

  @ApiProperty({ type: PromptSnippetVersionResponseDto })
  version: PromptSnippetVersionResponseDto;
}
