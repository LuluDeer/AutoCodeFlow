import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from "class-validator";

import { IsUuidShape } from "../../../common/decorators/is-uuid-shape.decorator";
import {
  KB_DOC_VISIBILITIES,
  type KbDocVisibility,
} from "../../knowledge-base/entities/kb-doc.entity";

/** 会话反馈评分值域（与迁移 `chk_agent_session_feedback_rating` 同口径）。 */
export const SESSION_FEEDBACK_RATINGS = ["up", "down"] as const;
export type SessionFeedbackRating = (typeof SESSION_FEEDBACK_RATINGS)[number];

/** 纠偏说明上限字符数。 */
export const CORRECTION_TEXT_MAX_LENGTH = 4000;
/** 升格知识文档标题上限字符数（对齐 `kb_docs.title` varchar(200)）。 */
export const PROMOTED_KB_TITLE_MAX_LENGTH = 200;
/** 升格知识文档目录上限字符数（对齐 `kb_docs.folder` varchar(500)）。 */
export const PROMOTED_KB_FOLDER_MAX_LENGTH = 500;
/** 升格知识文档单个标签上限字符数。 */
export const PROMOTED_KB_TAG_MAX_LENGTH = 64;
/** SOP 修订备注上限字符数。 */
export const SOP_AMENDMENT_NOTE_MAX_LENGTH = 1000;

// ───────────────────────────── 请求 DTO ─────────────────────────────

/** 提交会话纠偏反馈入参（POST /api/memory-governance/session-feedback）。 */
export class CreateSessionFeedbackDto {
  @ApiProperty({ format: "uuid", description: "目标会话 ID（UUID 形态）" })
  @IsString()
  @IsUuidShape()
  sessionId: string;

  @ApiPropertyOptional({
    type: Number,
    minimum: 0,
    description: "被反馈/纠偏的会话轮次序号（从 0 起，可选）",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  turnSeq?: number;

  @ApiProperty({
    enum: ["up", "down"],
    description: "反馈评分：up（正向经验确认）或 down（纠偏改进）",
  })
  @IsIn(["up", "down"])
  rating: SessionFeedbackRating;

  @ApiPropertyOptional({
    maxLength: CORRECTION_TEXT_MAX_LENGTH,
    description:
      "纠偏说明或期望做法；填写且该会话未被按源遗忘排除时，将自动提炼待审经验候选",
  })
  @IsOptional()
  @IsString()
  @MaxLength(CORRECTION_TEXT_MAX_LENGTH)
  correctionText?: string;

  @ApiPropertyOptional({
    format: "uuid",
    description: "关联数字员工 ID（省略时从会话线程或上下文自动解析）",
  })
  @IsOptional()
  @IsString()
  @IsUuidShape()
  employeeId?: string;
}

/** 会话反馈列表查询参数（GET /api/memory-governance/session-feedback）。 */
export class ListSessionFeedbackQueryDto {
  @ApiPropertyOptional({
    format: "uuid",
    description: "按会话 ID 过滤（UUID 形态）",
  })
  @IsOptional()
  @IsString()
  @IsUuidShape()
  sessionId?: string;

  @ApiPropertyOptional({
    type: Number,
    default: 50,
    minimum: 1,
    maximum: 200,
    description: "返回条数上限，缺省 50，上限 200",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number;
}

/** 将已审核经验记忆升格为知识库文档入参。 */
export class PromoteMemoryToKbDto {
  @ApiPropertyOptional({
    maxLength: PROMOTED_KB_TITLE_MAX_LENGTH,
    description: "知识库文档标题（省略时自动从经验正文生成）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(PROMOTED_KB_TITLE_MAX_LENGTH)
  title?: string;

  @ApiPropertyOptional({
    format: "uuid",
    description: "所属项目 ID（当 visibility=project 时必填）",
  })
  @IsOptional()
  @IsString()
  @IsUuidShape()
  projectId?: string;

  @ApiPropertyOptional({
    enum: KB_DOC_VISIBILITIES,
    default: "authenticated",
    description: "知识文档可见范围：private / project / authenticated",
  })
  @IsOptional()
  @IsIn(KB_DOC_VISIBILITIES as readonly string[])
  visibility?: KbDocVisibility;

  @ApiPropertyOptional({
    type: [String],
    description: "附加标签列表（将与记忆原有标签合并去重）",
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @MaxLength(PROMOTED_KB_TAG_MAX_LENGTH, { each: true })
  tags?: string[];

  @ApiPropertyOptional({
    maxLength: PROMOTED_KB_FOLDER_MAX_LENGTH,
    description: "目标知识目录路径，默认「经验沉淀」",
  })
  @IsOptional()
  @IsString()
  @MaxLength(PROMOTED_KB_FOLDER_MAX_LENGTH)
  folder?: string;
}

/** 基于已审核经验生成 SOP 修订建议预览入参。 */
export class ProposeSopAmendmentDto {
  @ApiProperty({ format: "uuid", description: "目标 SOP ID（UUID 形态）" })
  @IsString()
  @IsUuidShape()
  sopId: string;

  @ApiPropertyOptional({
    maxLength: SOP_AMENDMENT_NOTE_MAX_LENGTH,
    description: "管理员补充的修订意图说明（可选）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(SOP_AMENDMENT_NOTE_MAX_LENGTH)
  note?: string;
}

// ───────────────────────────── 响应 DTO ─────────────────────────────

/** 单条会话纠偏反馈记录。 */
export class SessionFeedbackItemDto {
  @ApiProperty({ format: "uuid" })
  id: string;

  @ApiProperty({ format: "uuid" })
  sessionId: string;

  @ApiPropertyOptional({ type: Number, nullable: true })
  turnSeq: number | null;

  @ApiProperty({ type: Number, description: "提交者用户 ID（users.id 整数）" })
  userId: number;

  @ApiProperty({ enum: ["up", "down"] })
  rating: SessionFeedbackRating;

  @ApiPropertyOptional({ type: String, nullable: true })
  correctionText: string | null;

  @ApiPropertyOptional({ format: "uuid", nullable: true })
  extractedMemoryId: string | null;

  @ApiProperty({ type: String, format: "date-time" })
  createdAt: Date;
}

/** 提交会话纠偏反馈及反思提炼结果。 */
export class SessionFeedbackReflectResultDto {
  @ApiProperty({ type: SessionFeedbackItemDto })
  @Type(() => SessionFeedbackItemDto)
  feedback: SessionFeedbackItemDto;

  @ApiPropertyOptional({
    format: "uuid",
    nullable: true,
    description: "自动提炼生成的待审经验记忆 ID；未提炼时为 null",
  })
  extractedMemoryId: string | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: "提炼出的记忆治理状态（创建时恒为 pending_review）",
  })
  extractedMemoryStatus: string | null;

  @ApiProperty({
    type: Boolean,
    description: "该会话是否命中按源遗忘排除表而跳过记忆提炼",
  })
  excludedByForgetGate: boolean;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description:
      "跳过经验提炼的原因（no_correction_text / session_ingest_excluded / missing_employee_context）",
  })
  extractionSkippedReason: string | null;
}

/** 会话反馈列表信封。 */
export class SessionFeedbackListDto {
  @ApiProperty({ type: [SessionFeedbackItemDto] })
  @Type(() => SessionFeedbackItemDto)
  items: SessionFeedbackItemDto[];

  @ApiProperty({ type: Number })
  total: number;
}

/** 记忆升格为正式知识库文档的结果。 */
export class PromoteMemoryToKbResultDto {
  @ApiProperty({ format: "uuid", description: "新建知识库文档 ID" })
  docId: string;

  @ApiProperty({ description: "新建知识库文档标题" })
  title: string;

  @ApiProperty({ enum: KB_DOC_VISIBILITIES })
  visibility: KbDocVisibility;

  @ApiPropertyOptional({ format: "uuid", nullable: true })
  projectId: string | null;

  @ApiProperty({ description: "知识库目录路径" })
  folder: string;

  @ApiProperty({ type: [String], description: "文档标签列表" })
  tags: string[];

  @ApiProperty({
    type: [String],
    description: "写入 kb_docs.source_memory_ids 的来源记忆 ID 列表",
  })
  sourceMemoryIds: string[];

  @ApiProperty({
    description: "分块检索同步结果（synced / unchanged / skipped / failed）",
  })
  chunkSyncStatus: string;

  @ApiProperty({ type: String, format: "date-time" })
  createdAt: Date;
}

/** 基于经验记忆生成的 SOP 修订建议预览（仅草稿补丁，绝不自动发布）。 */
export class SopAmendmentProposalDto {
  @ApiProperty({ format: "uuid" })
  memoryId: string;

  @ApiProperty({ format: "uuid" })
  sopId: string;

  @ApiProperty({ description: "目标 SOP slug" })
  sopSlug: string;

  @ApiProperty({ description: "目标 SOP 标题" })
  sopTitle: string;

  @ApiProperty({ description: "目标 SOP 当前状态" })
  sopStatus: string;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: "目标 SOP 当前已发布版本号",
  })
  sopCurrentVersion: string | null;

  @ApiProperty({ description: "当前 SOP 正文参考摘录" })
  currentExcerpt: string;

  @ApiProperty({ description: "建议追加到 SOP 草稿的结构化 Markdown 段落" })
  proposedAddition: string;

  @ApiProperty({ description: "可直接用于评审 / 修订草稿的 Unified Diff 预览" })
  diffPreview: string;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: "管理员补充的修订意图说明",
  })
  note: string | null;

  @ApiProperty({
    type: Boolean,
    description: "恒为 true：本接口只输出修订建议草稿，绝不修改或发布 SOP",
  })
  draftOnly: boolean;
}
