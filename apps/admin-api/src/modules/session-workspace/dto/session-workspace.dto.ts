import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Transform, Type } from "class-transformer";
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
} from "class-validator";

import {
  KB_DOC_FOLDER_MAX_LENGTH,
  KB_DOC_TAG_MAX_LENGTH,
} from "../../knowledge-base/dto/kb-doc.dto";
import {
  KB_DOC_SENSITIVITIES,
  KB_DOC_VISIBILITIES,
  type KbDocSensitivity,
  type KbDocVisibility,
} from "../../knowledge-base/entities/kb-doc.entity";
import { TaskRuntime, TaskTriggerType } from "../../task/entities/task.entity";
import {
  SESSION_WORKSPACE_ARTIFACT_TYPES,
  SESSION_WORKSPACE_PROMOTE_TARGETS,
  type SessionWorkspaceArtifactType,
  type SessionWorkspacePromoteTarget,
  type WorkspaceArtifactMetadata,
} from "../entities/session-workspace-item.entity";

/** 单个产物最多保留的不可变历史修订版本数。 */
export const SESSION_WORKSPACE_MAX_REVISIONS = 20;

/** 单条会话允许保存的画布产物上限（防止无界膨胀）。 */
export const SESSION_WORKSPACE_MAX_ITEMS_PER_SESSION = 100;

/** 产物正文最大字符数（200 KB 文本上限）。 */
export const SESSION_WORKSPACE_MAX_CONTENT_LENGTH = 200_000;

/** 产物标题最大长度。 */
export const SESSION_WORKSPACE_MAX_TITLE_LENGTH = 200;

/** 产物说明最大长度。 */
export const SESSION_WORKSPACE_MAX_SUMMARY_LENGTH = 500;

/** 语言标识最大长度。 */
export const SESSION_WORKSPACE_MAX_LANGUAGE_LENGTH = 48;

/** 修订备注最大长度。 */
export const SESSION_WORKSPACE_MAX_CHANGE_NOTE_LENGTH = 240;

/** 单个产物最多挂载的标签数。 */
export const SESSION_WORKSPACE_MAX_TAGS = 12;

/** 单条标签最大长度。 */
export const SESSION_WORKSPACE_MAX_TAG_LENGTH = 32;

/** 单条产物最多保留的企业资产沉淀血缘记录数。 */
export const SESSION_WORKSPACE_MAX_PROMOTED_RECORDS = 30;

function parseOptionalBoolean(value: unknown): unknown {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value === "boolean") return value;
  if (typeof value === "string") {
    const lower = value.trim().toLowerCase();
    if (lower === "true" || lower === "1") return true;
    if (lower === "false" || lower === "0") return false;
  }
  return value;
}

/** GET /agent/sessions/:sessionId/workspace-items 查询参数。 */
export class ListSessionWorkspaceItemsQueryDto {
  @ApiPropertyOptional({
    enum: SESSION_WORKSPACE_ARTIFACT_TYPES,
    description: "按产物类型过滤",
  })
  @IsOptional()
  @IsIn(SESSION_WORKSPACE_ARTIFACT_TYPES as readonly string[])
  artifactType?: SessionWorkspaceArtifactType;

  @ApiPropertyOptional({
    type: Boolean,
    description: "是否仅看已置顶（true）或未置顶（false）产物",
  })
  @IsOptional()
  @Transform(({ value }) => parseOptionalBoolean(value))
  @IsBoolean()
  pinned?: boolean;

  @ApiPropertyOptional({
    maxLength: SESSION_WORKSPACE_MAX_TAG_LENGTH,
    description: "按标签精确过滤",
  })
  @IsOptional()
  @IsString()
  @MaxLength(SESSION_WORKSPACE_MAX_TAG_LENGTH)
  tag?: string;

  @ApiPropertyOptional({
    maxLength: 120,
    description: "按标题 / 说明 / 正文子串搜索（大小写不敏感）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  search?: string;

  @ApiPropertyOptional({
    type: Boolean,
    default: false,
    description: "是否在列表项中内联完整修订历史（默认 false 以减轻响应体积）",
  })
  @IsOptional()
  @Transform(({ value }) => parseOptionalBoolean(value))
  @IsBoolean()
  includeRevisions?: boolean;
}

/** POST /agent/sessions/:sessionId/workspace-items 请求体。 */
export class CreateSessionWorkspaceItemDto {
  @ApiProperty({
    maxLength: SESSION_WORKSPACE_MAX_TITLE_LENGTH,
    example: "支付超时故障根因分析（RCA）",
    description: "产物标题",
  })
  @IsString()
  @IsNotEmpty()
  @Matches(/\S/, { message: "title 不能为空或纯空白" })
  @MaxLength(SESSION_WORKSPACE_MAX_TITLE_LENGTH)
  title: string;

  @ApiPropertyOptional({
    enum: SESSION_WORKSPACE_ARTIFACT_TYPES,
    default: "markdown",
    description: "产物类型（默认 markdown）",
  })
  @IsOptional()
  @IsIn(SESSION_WORKSPACE_ARTIFACT_TYPES as readonly string[])
  artifactType?: SessionWorkspaceArtifactType;

  @ApiPropertyOptional({
    maxLength: SESSION_WORKSPACE_MAX_LANGUAGE_LENGTH,
    example: "sql",
    description: "代码/数据语法高亮语言标识（可选）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(SESSION_WORKSPACE_MAX_LANGUAGE_LENGTH)
  language?: string | null;

  @ApiProperty({
    maxLength: SESSION_WORKSPACE_MAX_CONTENT_LENGTH,
    description: "产物正文内容（可为空串表示新建空白画布）",
  })
  @IsString()
  @MaxLength(SESSION_WORKSPACE_MAX_CONTENT_LENGTH)
  content: string;

  @ApiPropertyOptional({
    maxLength: SESSION_WORKSPACE_MAX_SUMMARY_LENGTH,
    description: "可选简短摘要说明",
  })
  @IsOptional()
  @IsString()
  @MaxLength(SESSION_WORKSPACE_MAX_SUMMARY_LENGTH)
  summary?: string | null;

  @ApiPropertyOptional({
    type: [String],
    maxItems: SESSION_WORKSPACE_MAX_TAGS,
    description: "可选标签数组（最多 12 个）",
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(SESSION_WORKSPACE_MAX_TAGS)
  @IsString({ each: true })
  @MaxLength(SESSION_WORKSPACE_MAX_TAG_LENGTH, { each: true })
  tags?: string[];

  @ApiPropertyOptional({
    minimum: 0,
    description: "来源对话步骤序号（agent_steps.seq）",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  sourceStepSeq?: number | null;

  @ApiPropertyOptional({
    default: false,
    description: "创建时是否直接置顶到画布顶部",
  })
  @IsOptional()
  @IsBoolean()
  pinned?: boolean;

  @ApiPropertyOptional({
    minimum: 0,
    maximum: 100_000,
    description: "置顶排序权重（数值越小越靠前）",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(100_000)
  pinOrder?: number;

  @ApiPropertyOptional({
    maxLength: SESSION_WORKSPACE_MAX_CHANGE_NOTE_LENGTH,
    description: "初始版本备注",
  })
  @IsOptional()
  @IsString()
  @MaxLength(SESSION_WORKSPACE_MAX_CHANGE_NOTE_LENGTH)
  changeNote?: string;
}

/** PATCH /agent/sessions/:sessionId/workspace-items/:itemId 请求体。 */
export class UpdateSessionWorkspaceItemDto {
  @ApiPropertyOptional({
    maxLength: SESSION_WORKSPACE_MAX_TITLE_LENGTH,
    description: "更新后的标题",
  })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @Matches(/\S/, { message: "title 不能为空或纯空白" })
  @MaxLength(SESSION_WORKSPACE_MAX_TITLE_LENGTH)
  title?: string;

  @ApiPropertyOptional({
    enum: SESSION_WORKSPACE_ARTIFACT_TYPES,
    description: "更新后的产物类型",
  })
  @IsOptional()
  @IsIn(SESSION_WORKSPACE_ARTIFACT_TYPES as readonly string[])
  artifactType?: SessionWorkspaceArtifactType;

  @ApiPropertyOptional({
    maxLength: SESSION_WORKSPACE_MAX_LANGUAGE_LENGTH,
    nullable: true,
    description: "更新后的语言标识（传 null 清空）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(SESSION_WORKSPACE_MAX_LANGUAGE_LENGTH)
  language?: string | null;

  @ApiPropertyOptional({
    maxLength: SESSION_WORKSPACE_MAX_CONTENT_LENGTH,
    description: "更新后的正文内容",
  })
  @IsOptional()
  @IsString()
  @MaxLength(SESSION_WORKSPACE_MAX_CONTENT_LENGTH)
  content?: string;

  @ApiPropertyOptional({
    maxLength: SESSION_WORKSPACE_MAX_SUMMARY_LENGTH,
    nullable: true,
    description: "更新后的摘要说明（传 null 清空）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(SESSION_WORKSPACE_MAX_SUMMARY_LENGTH)
  summary?: string | null;

  @ApiPropertyOptional({
    type: [String],
    maxItems: SESSION_WORKSPACE_MAX_TAGS,
    description: "覆盖更新标签数组",
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(SESSION_WORKSPACE_MAX_TAGS)
  @IsString({ each: true })
  @MaxLength(SESSION_WORKSPACE_MAX_TAG_LENGTH, { each: true })
  tags?: string[];

  @ApiPropertyOptional({
    minimum: 0,
    nullable: true,
    description: "更新来源步骤序号",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  sourceStepSeq?: number | null;

  @ApiPropertyOptional({
    description: "更新置顶状态",
  })
  @IsOptional()
  @IsBoolean()
  pinned?: boolean;

  @ApiPropertyOptional({
    minimum: 0,
    maximum: 100_000,
    description: "更新排序权重",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(100_000)
  pinOrder?: number;

  @ApiPropertyOptional({
    maxLength: SESSION_WORKSPACE_MAX_CHANGE_NOTE_LENGTH,
    description: "本次版本修订说明",
  })
  @IsOptional()
  @IsString()
  @MaxLength(SESSION_WORKSPACE_MAX_CHANGE_NOTE_LENGTH)
  changeNote?: string;

  @ApiPropertyOptional({
    minimum: 1,
    description: "可选乐观锁版本号；不匹配时返回 409 版本冲突",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedVersion?: number;
}

/** PATCH /agent/sessions/:sessionId/workspace-items/:itemId/pin 请求体。 */
export class PinSessionWorkspaceItemDto {
  @ApiPropertyOptional({
    description: "是否置顶（true 置顶到顶部，false 取消置顶）",
  })
  @IsOptional()
  @IsBoolean()
  pinned?: boolean;

  @ApiPropertyOptional({
    minimum: 0,
    maximum: 100_000,
    description: "排序权重（数值越小排位越靠前）",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(100_000)
  pinOrder?: number;
}

/** PATCH /agent/sessions/:sessionId/workspace-items/reorder 请求体。 */
export class ReorderSessionWorkspaceItemsDto {
  @ApiProperty({
    type: [String],
    description:
      "按目标顺序排列的产物 UUID 列表（自动按索引依次写入 pinOrder）",
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(SESSION_WORKSPACE_MAX_ITEMS_PER_SESSION)
  @IsUUID("all", { each: true })
  itemIds: string[];
}

/** POST /agent/sessions/:sessionId/workspace-items/:itemId/restore/:version 请求体。 */
export class RestoreSessionWorkspaceItemDto {
  @ApiPropertyOptional({
    maxLength: SESSION_WORKSPACE_MAX_CHANGE_NOTE_LENGTH,
    description: "回滚操作备注（可选）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(SESSION_WORKSPACE_MAX_CHANGE_NOTE_LENGTH)
  changeNote?: string;
}

/** GET /agent/sessions/:sessionId/workspace-items/:itemId/diff 查询参数。 */
export class DiffSessionWorkspaceItemQueryDto {
  @ApiPropertyOptional({
    minimum: 1,
    description: "基准版本号（缺省为 to 的前一个可用版本）",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  from?: number;

  @ApiPropertyOptional({
    minimum: 1,
    description: "目标版本号（缺省为当前最新版本）",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  to?: number;

  @ApiPropertyOptional({
    minimum: 0,
    maximum: 20,
    default: 3,
    description: "每个 diff hunk 前后保留的上下文行数（默认 3）",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(20)
  contextLines?: number;
}

/** POST /agent/sessions/:sessionId/workspace-items/:itemId/promote 请求体。 */
export class PromoteSessionWorkspaceItemDto {
  @ApiProperty({
    enum: SESSION_WORKSPACE_PROMOTE_TARGETS,
    description:
      "目标企业资产类型：kb_doc（知识库文档）| sop_draft（SOP 草稿预填）| task_draft（任务草稿预填）",
  })
  @IsIn(SESSION_WORKSPACE_PROMOTE_TARGETS as readonly string[])
  target: SessionWorkspacePromoteTarget;

  @ApiPropertyOptional({
    default: false,
    description:
      "true 时仅返回可直接提交的预填载荷而不写库；false 时对 kb_doc 直接创建知识库文档草稿",
  })
  @IsOptional()
  @IsBoolean()
  dryRun?: boolean;

  @ApiPropertyOptional({
    maxLength: SESSION_WORKSPACE_MAX_TITLE_LENGTH,
    description: "覆写目标资产标题/名称",
  })
  @IsOptional()
  @IsString()
  @Matches(/\S/, { message: "title 不能为空或纯空白" })
  @MaxLength(SESSION_WORKSPACE_MAX_TITLE_LENGTH)
  title?: string;

  @ApiPropertyOptional({
    maxLength: KB_DOC_FOLDER_MAX_LENGTH,
    description: "kb_doc 目标目录（默认 session-artifacts）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(KB_DOC_FOLDER_MAX_LENGTH)
  folder?: string;

  @ApiPropertyOptional({
    type: [String],
    maxItems: SESSION_WORKSPACE_MAX_TAGS,
    description: "附加标签列表",
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(SESSION_WORKSPACE_MAX_TAGS)
  @IsString({ each: true })
  @MaxLength(KB_DOC_TAG_MAX_LENGTH, { each: true })
  tags?: string[];

  @ApiPropertyOptional({
    enum: KB_DOC_VISIBILITIES,
    default: "private",
    description: "kb_doc 可见范围（默认 private，确保草稿默认仅本人可见）",
  })
  @IsOptional()
  @IsIn(KB_DOC_VISIBILITIES as readonly string[])
  visibility?: KbDocVisibility;

  @ApiPropertyOptional({
    format: "uuid",
    description: "kb_doc visibility=project 时必填的项目 ID",
  })
  @IsOptional()
  @IsUUID()
  projectId?: string;

  @ApiPropertyOptional({
    enum: KB_DOC_SENSITIVITIES,
    default: "internal",
    description: "kb_doc 敏感级（默认 internal）",
  })
  @IsOptional()
  @IsIn(KB_DOC_SENSITIVITIES as readonly string[])
  sensitivity?: KbDocSensitivity;

  @ApiPropertyOptional({
    maxLength: 128,
    description: "sop_draft 建议 slug（不传则自动从标题/ID 生成）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  slug?: string;

  @ApiPropertyOptional({
    format: "uuid",
    description: "sop_draft 可选关联应用 ID",
  })
  @IsOptional()
  @IsUUID()
  applicationId?: string;

  @ApiPropertyOptional({
    enum: TaskRuntime,
    description: "task_draft 指定运行时（不传则按 language 自动推断）",
  })
  @IsOptional()
  @IsIn(Object.values(TaskRuntime))
  runtime?: TaskRuntime;

  @ApiPropertyOptional({
    enum: TaskTriggerType,
    default: TaskTriggerType.MANUAL,
    description: "task_draft 触发类型（默认 manual）",
  })
  @IsOptional()
  @IsIn(Object.values(TaskTriggerType))
  triggerType?: TaskTriggerType;

  @ApiPropertyOptional({
    default: true,
    description: "是否在沉淀正文中附带来源会话与产物血缘尾注（默认 true）",
  })
  @IsOptional()
  @IsBoolean()
  includeProvenanceFooter?: boolean;
}

// ── 响应视图 DTO ─────────────────────────────────────────────────────────────

export class WorkspaceArtifactRevisionDto {
  @ApiProperty()
  version: number;

  @ApiProperty()
  title: string;

  @ApiProperty({ enum: SESSION_WORKSPACE_ARTIFACT_TYPES })
  artifactType: SessionWorkspaceArtifactType;

  @ApiPropertyOptional({ nullable: true, type: String })
  language: string | null;

  @ApiProperty()
  content: string;

  @ApiPropertyOptional({ nullable: true, type: String })
  summary: string | null;

  @ApiProperty()
  contentSha256: string;

  @ApiProperty()
  lineCount: number;

  @ApiProperty()
  charCount: number;

  @ApiPropertyOptional({ nullable: true, type: String })
  changeNote: string | null;

  @ApiPropertyOptional({ nullable: true, type: Number })
  restoredFromVersion: number | null;

  @ApiProperty()
  createdAt: string;

  @ApiPropertyOptional({ nullable: true, type: Number })
  createdByUserId: number | null;

  @ApiPropertyOptional({ nullable: true, type: String })
  createdByUsername: string | null;
}

export class WorkspacePromotedAssetRecordDto {
  @ApiProperty({ enum: SESSION_WORKSPACE_PROMOTE_TARGETS })
  target: SessionWorkspacePromoteTarget;

  @ApiProperty({ enum: ["created", "prefill"] })
  mode: "created" | "prefill";

  @ApiPropertyOptional({ nullable: true, type: String })
  assetId: string | null;

  @ApiPropertyOptional({ nullable: true, type: String })
  assetUrl: string | null;

  @ApiProperty()
  title: string;

  @ApiProperty()
  sourceVersion: number;

  @ApiProperty()
  promotedAt: string;

  @ApiPropertyOptional({ nullable: true, type: Number })
  promotedByUserId: number | null;

  @ApiPropertyOptional({ nullable: true, type: String })
  promotedByUsername: string | null;
}

export class SessionWorkspaceItemViewDto {
  @ApiProperty({ format: "uuid" })
  id: string;

  @ApiProperty({ format: "uuid" })
  sessionId: string;

  @ApiPropertyOptional({ nullable: true, type: Number })
  ownerUserId: number | null;

  @ApiProperty()
  title: string;

  @ApiProperty({ enum: SESSION_WORKSPACE_ARTIFACT_TYPES })
  artifactType: SessionWorkspaceArtifactType;

  @ApiPropertyOptional({ nullable: true, type: String })
  language: string | null;

  @ApiProperty()
  content: string;

  @ApiPropertyOptional({ nullable: true, type: String })
  summary: string | null;

  @ApiProperty({ type: [String] })
  tags: string[];

  @ApiPropertyOptional({ nullable: true, type: Number })
  sourceStepSeq: number | null;

  @ApiProperty()
  pinned: boolean;

  @ApiProperty()
  pinOrder: number;

  @ApiPropertyOptional({ nullable: true, type: String })
  pinnedAt: string | null;

  @ApiProperty()
  version: number;

  @ApiProperty({ description: "当前保留的不可变历史修订版本总数（最多 20）" })
  revisionCount: number;

  @ApiProperty({
    type: [Number],
    description: "当前可 diff / 可恢复的历史版本号列表（升序）",
  })
  availableVersions: number[];

  @ApiProperty({ type: Object })
  metadata: WorkspaceArtifactMetadata;

  @ApiProperty({ type: [WorkspacePromotedAssetRecordDto] })
  promotedAssets: WorkspacePromotedAssetRecordDto[];

  @ApiPropertyOptional({ nullable: true, type: Number })
  updatedByUserId: number | null;

  @ApiProperty()
  createdAt: string;

  @ApiProperty()
  updatedAt: string;

  @ApiPropertyOptional({
    type: [WorkspaceArtifactRevisionDto],
    description: "详情查询或 includeRevisions=true 时返回完整版本历史",
  })
  revisions?: WorkspaceArtifactRevisionDto[];
}

export class SessionWorkspaceItemDetailDto extends SessionWorkspaceItemViewDto {
  @ApiProperty({ type: [WorkspaceArtifactRevisionDto] })
  declare revisions: WorkspaceArtifactRevisionDto[];
}

export class SessionWorkspaceItemListResponseDto {
  @ApiProperty({ format: "uuid" })
  sessionId: string;

  @ApiProperty()
  total: number;

  @ApiProperty()
  pinnedCount: number;

  @ApiProperty({ type: [SessionWorkspaceItemViewDto] })
  items: SessionWorkspaceItemViewDto[];
}

export class DeleteSessionWorkspaceItemResponseDto {
  @ApiProperty({ example: true })
  deleted: true;

  @ApiProperty({ format: "uuid" })
  id: string;

  @ApiProperty({ format: "uuid" })
  sessionId: string;
}

export class WorkspaceDiffLineDto {
  @ApiProperty({ enum: ["context", "add", "remove"] })
  type: "context" | "add" | "remove";

  @ApiProperty()
  text: string;

  @ApiPropertyOptional({ nullable: true, type: Number })
  oldLineNumber: number | null;

  @ApiPropertyOptional({ nullable: true, type: Number })
  newLineNumber: number | null;
}

export class WorkspaceDiffHunkDto {
  @ApiProperty({ example: "@@ -1,3 +1,4 @@" })
  header: string;

  @ApiProperty()
  oldStart: number;

  @ApiProperty()
  oldLines: number;

  @ApiProperty()
  newStart: number;

  @ApiProperty()
  newLines: number;

  @ApiProperty({ type: [WorkspaceDiffLineDto] })
  lines: WorkspaceDiffLineDto[];
}

export class WorkspaceDiffStatsDto {
  @ApiProperty()
  additions: number;

  @ApiProperty()
  deletions: number;

  @ApiProperty()
  unchanged: number;

  @ApiProperty()
  totalChanges: number;

  @ApiProperty()
  fromLineCount: number;

  @ApiProperty()
  toLineCount: number;

  @ApiProperty()
  hunkCount: number;

  @ApiProperty({
    description: "当文本差异极大触发块级回退算法时为 true",
  })
  fallbackBlockDiff: boolean;
}

export class SessionWorkspaceDiffResponseDto {
  @ApiProperty({ format: "uuid" })
  itemId: string;

  @ApiProperty({ format: "uuid" })
  sessionId: string;

  @ApiProperty()
  fromVersion: number;

  @ApiProperty()
  toVersion: number;

  @ApiProperty()
  fromTitle: string;

  @ApiProperty()
  toTitle: string;

  @ApiProperty()
  titleChanged: boolean;

  @ApiProperty({ enum: SESSION_WORKSPACE_ARTIFACT_TYPES })
  fromArtifactType: SessionWorkspaceArtifactType;

  @ApiProperty({ enum: SESSION_WORKSPACE_ARTIFACT_TYPES })
  toArtifactType: SessionWorkspaceArtifactType;

  @ApiProperty()
  artifactTypeChanged: boolean;

  @ApiProperty()
  fromCreatedAt: string;

  @ApiProperty()
  toCreatedAt: string;

  @ApiProperty({ type: WorkspaceDiffStatsDto })
  stats: WorkspaceDiffStatsDto;

  @ApiProperty({ type: [WorkspaceDiffHunkDto] })
  hunks: WorkspaceDiffHunkDto[];

  @ApiProperty({ description: "标准 unified diff 文本" })
  unifiedDiff: string;
}

export class WorkspacePromoteProvenanceDto {
  @ApiProperty({ example: "session_workspace_item" })
  sourceType: "session_workspace_item";

  @ApiProperty({ format: "uuid" })
  sessionId: string;

  @ApiPropertyOptional({ nullable: true, type: String })
  sessionTitle: string | null;

  @ApiProperty({ format: "uuid" })
  itemId: string;

  @ApiProperty()
  itemTitle: string;

  @ApiProperty()
  itemVersion: number;

  @ApiProperty({ enum: SESSION_WORKSPACE_ARTIFACT_TYPES })
  artifactType: SessionWorkspaceArtifactType;

  @ApiPropertyOptional({ nullable: true, type: String })
  language: string | null;

  @ApiPropertyOptional({ nullable: true, type: Number })
  sourceStepSeq: number | null;

  @ApiProperty()
  contentSha256: string;

  @ApiProperty()
  promotedAt: string;

  @ApiPropertyOptional({ nullable: true, type: Number })
  promotedByUserId: number | null;

  @ApiPropertyOptional({ nullable: true, type: String })
  promotedByUsername: string | null;
}

export class SessionWorkspacePromoteResponseDto {
  @ApiProperty({ enum: SESSION_WORKSPACE_PROMOTE_TARGETS })
  target: SessionWorkspacePromoteTarget;

  @ApiProperty({ enum: ["created", "prefill"] })
  mode: "created" | "prefill";

  @ApiProperty()
  created: boolean;

  @ApiPropertyOptional({ nullable: true, type: String })
  assetId: string | null;

  @ApiPropertyOptional({ nullable: true, type: String })
  assetUrl: string | null;

  @ApiProperty({
    description: "对应企业资产写入 API 入口（供前端直接提交或跳转）",
    example: "POST /api/kb-docs",
  })
  targetEndpoint: string;

  @ApiProperty({ type: WorkspacePromoteProvenanceDto })
  provenance: WorkspacePromoteProvenanceDto;

  @ApiProperty({
    type: Object,
    description: "可直接保存至目标企业资产 API 的结构化载荷",
  })
  payload: Record<string, unknown>;

  @ApiPropertyOptional({
    type: Object,
    nullable: true,
    description: "当 created=true（如直接落库 kb_doc）时的已创建资产摘要",
  })
  createdAsset?: Record<string, unknown> | null;
}
