import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  ValidateNested,
} from "class-validator";
import { IsUuidShape } from "../../../common/decorators/is-uuid-shape.decorator";
import { PageQueryDto } from "../../../common/dto/pagination.dto";
import {
  PROMPT_SNIPPET_QUERY_SCOPES,
  PROMPT_SNIPPET_SCOPES,
  PROMPT_SNIPPET_VARIABLE_TYPES,
  type PromptSnippetQueryScope,
  type PromptSnippetScope,
  type PromptSnippetVariableType,
} from "../entities/prompt-snippet.entity";
import {
  SNIPPET_CATEGORY_MAX,
  SNIPPET_COMMIT_MESSAGE_MAX,
  SNIPPET_CONTENT_MAX,
  SNIPPET_DESCRIPTION_MAX,
  SNIPPET_IMPORT_MAX_ENTRIES,
  SNIPPET_MAX_TAGS,
  SNIPPET_MAX_VARIABLES,
  SNIPPET_SLASH_MAX,
  SNIPPET_TAG_MAX_LEN,
  SNIPPET_TITLE_MAX,
  SNIPPET_VAR_MAX_OPTIONS,
  SNIPPET_VAR_NAME_RE,
  SNIPPET_VAR_OPTION_MAX_LEN,
  SNIPPET_VAR_PATTERN_MAX_LEN,
} from "../prompt-snippet-template.util";

/** 单个占位符变量声明 DTO。 */
export class PromptSnippetVariableDto {
  @ApiProperty({
    maxLength: 64,
    pattern: SNIPPET_VAR_NAME_RE.source,
    example: "serviceName",
    description: "占位符变量名（对应正文中的 {{varName}}）",
  })
  @IsString()
  @MaxLength(64)
  @Matches(SNIPPET_VAR_NAME_RE)
  name: string;

  @ApiPropertyOptional({ maxLength: 80, description: "表单展示标签" })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  label?: string;

  @ApiPropertyOptional({ maxLength: 2000, description: "默认取值" })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  defaultValue?: string;

  @ApiPropertyOptional({ description: "是否必填", default: false })
  @IsOptional()
  @IsBoolean()
  required?: boolean;

  @ApiPropertyOptional({ maxLength: 200, description: "输入框提示语" })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  placeholder?: string;

  @ApiPropertyOptional({
    enum: PROMPT_SNIPPET_VARIABLE_TYPES,
    description:
      "表单控件类型：text | textarea | select | number | date | boolean（缺省兼容单行文本）",
  })
  @IsOptional()
  @IsIn(PROMPT_SNIPPET_VARIABLE_TYPES)
  type?: PromptSnippetVariableType;

  @ApiPropertyOptional({
    type: [String],
    description: "下拉选项列表（type=select 时使用，最多 50 项）",
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(SNIPPET_VAR_MAX_OPTIONS)
  @IsString({ each: true })
  @MaxLength(SNIPPET_VAR_OPTION_MAX_LEN, { each: true })
  options?: string[];

  @ApiPropertyOptional({
    type: Number,
    description: "数值下限（type=number 时可选）",
  })
  @IsOptional()
  @IsNumber()
  min?: number;

  @ApiPropertyOptional({
    type: Number,
    description: "数值上限（type=number 时可选）",
  })
  @IsOptional()
  @IsNumber()
  max?: number;

  @ApiPropertyOptional({
    maxLength: SNIPPET_VAR_PATTERN_MAX_LEN,
    description: "自定义正则校验表达式（可选）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(SNIPPET_VAR_PATTERN_MAX_LEN)
  pattern?: string;
}

/** POST /api/prompt-snippets：创建指令片段 / 参数化 Playbook。 */
export class CreatePromptSnippetDto {
  @ApiProperty({ maxLength: SNIPPET_TITLE_MAX, description: "片段标题" })
  @IsString()
  @MaxLength(SNIPPET_TITLE_MAX)
  title: string;

  @ApiPropertyOptional({
    maxLength: SNIPPET_DESCRIPTION_MAX,
    nullable: true,
    description: "片段说明（可选）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(SNIPPET_DESCRIPTION_MAX)
  description?: string | null;

  @ApiProperty({
    maxLength: SNIPPET_CONTENT_MAX,
    description: "指令正文（支持 {{varName}} 占位符）",
  })
  @IsString()
  @MaxLength(SNIPPET_CONTENT_MAX)
  content: string;

  @ApiPropertyOptional({
    enum: PROMPT_SNIPPET_SCOPES,
    default: "private",
    description: "可见范围：private 仅属主；team 团队共享",
  })
  @IsOptional()
  @IsIn(PROMPT_SNIPPET_SCOPES)
  scope?: PromptSnippetScope;

  @ApiPropertyOptional({
    type: [PromptSnippetVariableDto],
    description: "变量声明列表（未声明但正文引用的 {{var}} 会自动补齐）",
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(SNIPPET_MAX_VARIABLES)
  @ValidateNested({ each: true })
  @Type(() => PromptSnippetVariableDto)
  variables?: PromptSnippetVariableDto[];

  @ApiPropertyOptional({
    maxLength: SNIPPET_CATEGORY_MAX,
    default: "general",
    description: "分类名称（默认 general）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(SNIPPET_CATEGORY_MAX)
  category?: string;

  @ApiPropertyOptional({
    type: [String],
    description: "标签列表（最多 20 个，单个最长 32 字符）",
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(SNIPPET_MAX_TAGS)
  @IsString({ each: true })
  @MaxLength(SNIPPET_TAG_MAX_LEN, { each: true })
  tags?: string[];

  @ApiPropertyOptional({
    type: String,
    format: "uuid",
    nullable: true,
    description: "推荐绑定的数字员工 ID（可选）",
  })
  @IsOptional()
  @IsUuidShape()
  employeeId?: string | null;

  @ApiPropertyOptional({
    type: String,
    maxLength: SNIPPET_SLASH_MAX,
    nullable: true,
    example: "/weekly-check",
    description: "工作台斜杠唤起指令（以 / 开头，允许字母/数字/-/_）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(SNIPPET_SLASH_MAX)
  slashCommand?: string | null;

  @ApiPropertyOptional({ description: "是否置顶", default: false })
  @IsOptional()
  @IsBoolean()
  isPinned?: boolean;

  @ApiPropertyOptional({
    type: String,
    maxLength: SNIPPET_COMMIT_MESSAGE_MAX,
    nullable: true,
    description: "初始版本变更说明（写入 v1 不可变快照，可选）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(SNIPPET_COMMIT_MESSAGE_MAX)
  commitMessage?: string | null;
}

/** PATCH /api/prompt-snippets/:id：局部更新片段（仅属主或 ADMIN）。 */
export class UpdatePromptSnippetDto {
  @ApiPropertyOptional({
    maxLength: SNIPPET_TITLE_MAX,
    description: "片段标题",
  })
  @IsOptional()
  @IsString()
  @MaxLength(SNIPPET_TITLE_MAX)
  title?: string;

  @ApiPropertyOptional({
    type: String,
    maxLength: SNIPPET_DESCRIPTION_MAX,
    nullable: true,
    description: "片段说明（传 null 或空串可清空）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(SNIPPET_DESCRIPTION_MAX)
  description?: string | null;

  @ApiPropertyOptional({
    maxLength: SNIPPET_CONTENT_MAX,
    description: "指令正文（更新正文时自动补齐新增的 {{var}} 声明）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(SNIPPET_CONTENT_MAX)
  content?: string;

  @ApiPropertyOptional({
    enum: PROMPT_SNIPPET_SCOPES,
    description: "可见范围：private | team",
  })
  @IsOptional()
  @IsIn(PROMPT_SNIPPET_SCOPES)
  scope?: PromptSnippetScope;

  @ApiPropertyOptional({
    type: [PromptSnippetVariableDto],
    description: "变量声明列表",
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(SNIPPET_MAX_VARIABLES)
  @ValidateNested({ each: true })
  @Type(() => PromptSnippetVariableDto)
  variables?: PromptSnippetVariableDto[];

  @ApiPropertyOptional({
    maxLength: SNIPPET_CATEGORY_MAX,
    description: "分类名称",
  })
  @IsOptional()
  @IsString()
  @MaxLength(SNIPPET_CATEGORY_MAX)
  category?: string;

  @ApiPropertyOptional({
    type: [String],
    description: "标签列表",
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(SNIPPET_MAX_TAGS)
  @IsString({ each: true })
  @MaxLength(SNIPPET_TAG_MAX_LEN, { each: true })
  tags?: string[];

  @ApiPropertyOptional({
    type: String,
    format: "uuid",
    nullable: true,
    description: "推荐绑定的数字员工 ID（传 null 可解除绑定）",
  })
  @IsOptional()
  @IsUuidShape()
  employeeId?: string | null;

  @ApiPropertyOptional({
    type: String,
    maxLength: SNIPPET_SLASH_MAX,
    nullable: true,
    description: "斜杠指令（传 null 或空串可移除）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(SNIPPET_SLASH_MAX)
  slashCommand?: string | null;

  @ApiPropertyOptional({ description: "是否置顶" })
  @IsOptional()
  @IsBoolean()
  isPinned?: boolean;

  @ApiPropertyOptional({
    type: String,
    maxLength: SNIPPET_COMMIT_MESSAGE_MAX,
    nullable: true,
    description: "本次修订的版本提交说明（写入不可变版本历史，可选）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(SNIPPET_COMMIT_MESSAGE_MAX)
  commitMessage?: string | null;
}

/** GET /api/prompt-snippets：筛选与分页查询。 */
export class ListPromptSnippetsQueryDto extends PageQueryDto {
  @ApiPropertyOptional({
    enum: PROMPT_SNIPPET_QUERY_SCOPES,
    default: "all",
    description: "范围过滤：all（本人私有 + 团队共享）| private | team",
  })
  @IsOptional()
  @IsIn(PROMPT_SNIPPET_QUERY_SCOPES)
  scope?: PromptSnippetQueryScope;

  @ApiPropertyOptional({
    maxLength: 120,
    description: "关键词搜索（匹配标题、说明、正文、斜杠指令或标签）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  q?: string;

  @ApiPropertyOptional({
    maxLength: SNIPPET_CATEGORY_MAX,
    description: "按分类精确过滤",
  })
  @IsOptional()
  @IsString()
  @MaxLength(SNIPPET_CATEGORY_MAX)
  category?: string;

  @ApiPropertyOptional({
    format: "uuid",
    description: "按推荐绑定的数字员工 ID 过滤",
  })
  @IsOptional()
  @IsUuidShape()
  employeeId?: string;

  @ApiPropertyOptional({
    maxLength: SNIPPET_SLASH_MAX,
    description: "按斜杠指令前缀过滤（支持 /weekly 或 weekly）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(SNIPPET_SLASH_MAX)
  slash?: string;
}

/** POST /api/prompt-snippets/:id/render：可选动态上下文（供内置上下文宏替换）。 */
export class RenderMacroContextDto {
  @ApiPropertyOptional({
    maxLength: 64,
    example: "Asia/Shanghai",
    description: "IANA 时区（非法或未传安全回落 UTC）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  timezone?: string;

  @ApiPropertyOptional({
    maxLength: 160,
    description: "当前活跃项目名称或标识（映射 {{ACTIVE_PROJECT}}）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(160)
  activeProject?: string;

  @ApiPropertyOptional({
    maxLength: 160,
    description: "当前活跃数字员工名称或 ID（映射 {{ACTIVE_EMPLOYEE}}）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(160)
  activeEmployee?: string;

  @ApiPropertyOptional({
    maxLength: 128,
    description: "当前会话 ID（映射 {{SESSION_ID}}）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  sessionId?: string;

  @ApiPropertyOptional({
    maxLength: SNIPPET_CONTENT_MAX,
    description: "客户端可选提供的剪贴板文本（映射 {{CLIPBOARD}}，缺省不报错）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(SNIPPET_CONTENT_MAX)
  clipboard?: string;

  @ApiPropertyOptional({
    maxLength: SNIPPET_CONTENT_MAX,
    description:
      "客户端可选提供的选中文本（映射 {{SELECTED_TEXT}}，缺省不报错）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(SNIPPET_CONTENT_MAX)
  selectedText?: string;
}

/** POST /api/prompt-snippets/:id/render：按变量值与上下文宏渲染提示词。 */
export class RenderPromptSnippetDto {
  @ApiPropertyOptional({
    type: Object,
    additionalProperties: { type: "string" },
    default: {},
    description: "变量名到取值的映射",
  })
  @IsOptional()
  @IsObject()
  values?: Record<string, string>;

  @ApiPropertyOptional({
    type: RenderMacroContextDto,
    description:
      "渲染时动态上下文（服务端始终以当前登录用户注入 USER_NAME / USER_ROLE）",
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => RenderMacroContextDto)
  context?: RenderMacroContextDto;
}

/** GET /api/prompt-snippets/:id/versions：版本历史分页查询。 */
export class ListPromptSnippetVersionsQueryDto extends PageQueryDto {}

/** GET /api/prompt-snippets/:id/versions/:version/diff：版本对比查询参数。 */
export class DiffPromptSnippetVersionQueryDto {
  @ApiPropertyOptional({
    maxLength: 32,
    default: "previous",
    description:
      "对比基线：'previous'（默认，上一历史版本）| 'current'（当前生效内容）| 指定版本号（如 '1'）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(32)
  compareTo?: string;
}

/** POST /api/prompt-snippets/:id/versions/:version/restore：版本回滚可选说明。 */
export class RestorePromptSnippetVersionDto {
  @ApiPropertyOptional({
    type: String,
    maxLength: SNIPPET_COMMIT_MESSAGE_MAX,
    nullable: true,
    description: "可选回滚备注（自动附带 Restored from vN 前缀）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(SNIPPET_COMMIT_MESSAGE_MAX)
  commitMessage?: string | null;
}

/** 单条待导入的前端旧 localStorage 常用语（与前端 PromptEntry 字段兼容）。 */
export class ImportLocalPromptEntryDto {
  @ApiPropertyOptional({
    maxLength: 128,
    description: "前端 localStorage 旧条目 id（兼容透传，服务端重新生成 UUID）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  id?: string;

  @ApiPropertyOptional({
    maxLength: SNIPPET_TITLE_MAX,
    description: "标题（缺省时取正文前 24 字符，与旧前端规则一致）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(SNIPPET_TITLE_MAX)
  title?: string;

  @ApiProperty({
    maxLength: SNIPPET_CONTENT_MAX,
    description: "常用语正文",
  })
  @IsString()
  @MaxLength(SNIPPET_CONTENT_MAX)
  content: string;

  @ApiPropertyOptional({
    maxLength: SNIPPET_DESCRIPTION_MAX,
    description: "说明（可选）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(SNIPPET_DESCRIPTION_MAX)
  description?: string;

  @ApiPropertyOptional({
    maxLength: SNIPPET_CATEGORY_MAX,
    description: "分类（可选，默认 general）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(SNIPPET_CATEGORY_MAX)
  category?: string;

  @ApiPropertyOptional({
    type: [String],
    description: "标签列表（可选）",
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(SNIPPET_MAX_TAGS)
  @IsString({ each: true })
  @MaxLength(SNIPPET_TAG_MAX_LEN, { each: true })
  tags?: string[];

  @ApiPropertyOptional({
    maxLength: 64,
    description: "前端旧条目 createdAt（兼容透传）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  createdAt?: string;

  @ApiPropertyOptional({
    maxLength: 64,
    description: "前端旧条目 updatedAt（兼容透传）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  updatedAt?: string;
}

/** POST /api/prompt-snippets/import-local：批量导入旧 localStorage 私有片段。 */
export class ImportLocalPromptSnippetsDto {
  @ApiProperty({
    type: [ImportLocalPromptEntryDto],
    description: "待导入的本地常用语数组（单次最多 100 条，按标题幂等去重）",
  })
  @IsArray()
  @ArrayMaxSize(SNIPPET_IMPORT_MAX_ENTRIES)
  @ValidateNested({ each: true })
  @Type(() => ImportLocalPromptEntryDto)
  entries: ImportLocalPromptEntryDto[];
}
