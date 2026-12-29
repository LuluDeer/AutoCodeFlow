import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import {
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from "class-validator";
import {
  APPROVAL_CENTER_SOURCES,
  APPROVAL_DECISIONS,
  APPROVAL_RULE_SOURCES,
  BATCH_DECISION_MAX_ITEMS,
  LIST_PAGE_SIZE_MAX,
  type ApprovalDecision,
  type ApprovalCenterSource,
} from "../approval-center.constants";
import {
  APPROVAL_DENY_REASON_CATEGORIES,
  type ApprovalDenyReasonCategory,
  type ApprovalDenyReasonGuidance,
} from "../approval-modified-args.util";

// ── 查询 DTO ──────────────────────────────────────────────────────────────

/** GET /approval-center/items 查询参数。 */
export class ListApprovalItemsQueryDto {
  @ApiPropertyOptional({
    enum: APPROVAL_CENTER_SOURCES,
    description: "按来源过滤；缺省 `all`（全部来源）",
  })
  @IsOptional()
  @IsIn([...APPROVAL_CENTER_SOURCES, "all"])
  source?: string;

  @ApiPropertyOptional({
    description: "关键词（模糊匹配标题 / 摘要，后端转义 % _）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  keyword?: string;

  @ApiPropertyOptional({
    minimum: 1,
    description: "只返回已等待至少多少分钟的待办（可选）",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10080)
  minAgeMinutes?: number;

  @ApiPropertyOptional({ default: 1, maximum: 10000 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10000)
  page = 1;

  @ApiPropertyOptional({ default: 20, maximum: LIST_PAGE_SIZE_MAX })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(LIST_PAGE_SIZE_MAX)
  pageSize = 20;
}

// ── 批量处置 DTO ───────────────────────────────────────────────────────────

/** 批量处置中的单条目标。 */
export class BatchDecisionItemDto {
  @ApiProperty({ enum: APPROVAL_CENTER_SOURCES, description: "待办来源" })
  @IsIn([...APPROVAL_CENTER_SOURCES])
  source: ApprovalCenterSource;

  @ApiProperty({
    description:
      "决策键：agent_approval = approvalKey；employee_grant_request = 申请 id",
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  id: string;
}

/** POST /approval-center/batch-decision 请求体。 */
export class BatchDecisionDto {
  @ApiProperty({
    type: [BatchDecisionItemDto],
    description: "待处置条目（去重后 ≤50）",
  })
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => BatchDecisionItemDto)
  items: BatchDecisionItemDto[];

  @ApiProperty({
    enum: APPROVAL_DECISIONS,
    description: "决策动作：批准 / 拒绝",
  })
  @IsIn([...APPROVAL_DECISIONS])
  decision: ApprovalDecision;

  @ApiPropertyOptional({
    maxLength: 500,
    description: "拒绝 / 批准备注（透传底层 service）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;

  @ApiPropertyOptional({
    enum: APPROVAL_DENY_REASON_CATEGORIES,
    description:
      "拒批原因分类（仅 decision=deny 可用）；与 reason 一同落审计，并回显结构化拒批引导",
  })
  @IsOptional()
  @IsIn([...APPROVAL_DENY_REASON_CATEGORIES])
  reasonCategory?: ApprovalDenyReasonCategory;

  @ApiPropertyOptional({
    type: Object,
    additionalProperties: true,
    description:
      "行内改参（仅单条 agent_approval 的 approve 可用）：批准时以这组生效参数替代原始参数。" +
      "服务端会按普通对象/大小/键数/原型键上限校验（fail-closed 400），并对改参后的参数重跑" +
      "工具参数校验、不可覆写命令黑名单、scope、策略指纹与工具策略闸门；" +
      "批准后执行体仅在该审批单 granted 时使用这组参数，审批单键仍按原始参数派生。",
  })
  @IsOptional()
  @IsObject()
  modifiedArgs?: Record<string, unknown>;
}

// ── SLA 规则 DTO ───────────────────────────────────────────────────────────

/** POST /approval-center/sla-rules 请求体。 */
export class CreateSlaRuleDto {
  @ApiProperty({ maxLength: 100, description: "规则名称（trim 后非空）" })
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  name: string;

  @ApiProperty({ enum: APPROVAL_RULE_SOURCES, description: "适用来源" })
  @IsIn([...APPROVAL_RULE_SOURCES])
  source: string;

  @ApiProperty({
    minimum: 1,
    maximum: 10080,
    description: "首次催办阈值（分钟）",
  })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10080)
  minAgeMinutes: number;

  @ApiProperty({
    minimum: 0,
    maximum: 43200,
    description: "重复催办间隔（分钟）；0 = 只催一次",
  })
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(43200)
  remindAgainMinutes: number;

  @ApiPropertyOptional({ default: true, description: "是否启用" })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;
}

/** PATCH /approval-center/sla-rules/:id 请求体（全部字段可选）。 */
export class UpdateSlaRuleDto {
  @ApiPropertyOptional({ maxLength: 100, description: "规则名称" })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  name?: string;

  @ApiPropertyOptional({ enum: APPROVAL_RULE_SOURCES, description: "适用来源" })
  @IsOptional()
  @IsIn([...APPROVAL_RULE_SOURCES])
  source?: string;

  @ApiPropertyOptional({
    minimum: 1,
    maximum: 10080,
    description: "首次催办阈值（分钟）",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10080)
  minAgeMinutes?: number;

  @ApiPropertyOptional({
    minimum: 0,
    maximum: 43200,
    description: "重复催办间隔（分钟）；0 = 只催一次",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(43200)
  remindAgainMinutes?: number;

  @ApiPropertyOptional({ description: "是否启用" })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;
}

// ── 响应 DTO ───────────────────────────────────────────────────────────────

/** 统一待办列表单条。 */
export class ApprovalItemDto {
  @ApiProperty({ enum: APPROVAL_CENTER_SOURCES, description: "待办来源" })
  source: ApprovalCenterSource;

  @ApiProperty({
    description:
      "决策键（批量处置用）：agent_approval = approvalKey；其余 = 行 id",
  })
  id: string;

  @ApiPropertyOptional({
    nullable: true,
    description: "底层表行 uuid（审计追溯，可空）",
  })
  entityId: string | null;

  @ApiProperty({ description: "标题（工具名 / 员工名）" })
  title: string;

  @ApiPropertyOptional({ nullable: true, description: "摘要（≤200 字，可空）" })
  summary: string | null;

  @ApiPropertyOptional({ nullable: true, description: "发起人标识（可空）" })
  requesterId: string | null;

  @ApiPropertyOptional({
    nullable: true,
    description: "目标员工 id（仅员工授权申请）",
  })
  employeeId: string | null;

  @ApiProperty({
    type: String,
    format: "date-time",
    description: "待办创建时间",
  })
  createdAt: Date;

  @ApiPropertyOptional({ nullable: true, description: "过期时间（可空）" })
  expiresAt: Date | null;

  @ApiProperty({ description: "累计被催办次数" })
  escalationCount: number;

  @ApiProperty({ description: "已等待秒数" })
  ageSeconds: number;

  @ApiPropertyOptional({ description: "跳转原页面路由（只读来源处置入口）" })
  originPath?: string;

  @ApiPropertyOptional({
    enum: ["admin", "owner", "delegation"],
    description: "当前用户对该待办的处置授权依据",
  })
  decisionBasis?: "admin" | "owner" | "delegation";

  @ApiPropertyOptional({
    nullable: true,
    description: "受托代办时的原委托人用户 id",
  })
  onBehalfOfUserId?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    description: "受托代办时的原委托人用户名（可空）",
  })
  onBehalfOfUsername?: string | null;
}

/** GET /approval-center/items 响应信封。 */
export class ApprovalItemListDto {
  @ApiProperty({ type: [ApprovalItemDto] })
  items: ApprovalItemDto[];

  @ApiProperty({ description: "总数（数据库层 COUNT）" })
  total: number;

  @ApiProperty()
  page: number;

  @ApiProperty()
  pageSize: number;
}

/** 批量处置单条结果。 */
export class BatchDecisionItemResultDto {
  @ApiProperty({ enum: APPROVAL_CENTER_SOURCES, description: "待办来源" })
  source: ApprovalCenterSource;

  @ApiProperty({ description: "决策键" })
  id: string;

  @ApiProperty({ description: "该条目是否处置成功" })
  ok: boolean;

  @ApiPropertyOptional({
    description: "失败错误码（源自底层 service / 中心校验）",
  })
  errorCode?: string;

  @ApiPropertyOptional({ description: "失败原因（可读文案）" })
  message?: string;

  /** W16-4 会签首票后为 true（不触发底层 approvals.decide / 会话恢复）。 */
  @ApiPropertyOptional({ description: "是否仍在等待下一位审批人" })
  pendingSecond?: boolean;

  @ApiPropertyOptional({ description: "会签进度摘要" })
  approvalProgress?: { approved: number; required: number };

  @ApiPropertyOptional({
    enum: ["admin", "owner", "delegation"],
    description: "本次处置采用的授权依据",
  })
  basis?: "admin" | "owner" | "delegation";

  @ApiPropertyOptional({
    nullable: true,
    description: "若为委托代办，原委托人标识",
  })
  onBehalfOf?: string | null;

  @ApiPropertyOptional({
    description:
      "改参批准是否已生效（批准时落库 modifiedArgs，执行体将按生效参数重跑全部闸门后执行）",
  })
  modifiedArgsApplied?: boolean;

  @ApiPropertyOptional({
    description:
      "改参后生效参数的规范化 SHA-256 摘要（64 位 hex，与 argsDigest 同口径）",
  })
  modifiedArgsDigest?: string;

  @ApiPropertyOptional({
    enum: APPROVAL_DENY_REASON_CATEGORIES,
    description: "拒批原因分类（仅 deny 且传入时回显）",
  })
  reasonCategory?: ApprovalDenyReasonCategory;

  @ApiPropertyOptional({
    type: Object,
    additionalProperties: true,
    description: "按拒批原因分类给出的结构化引导（label + suggestion）",
  })
  denyGuidance?: ApprovalDenyReasonGuidance;
}

/** POST /approval-center/batch-decision 响应。 */
export class BatchDecisionResultDto {
  @ApiProperty({ description: "去重后总条目数" })
  total: number;

  @ApiProperty({ description: "成功条数" })
  succeeded: number;

  @ApiProperty({ description: "失败条数" })
  failed: number;

  @ApiProperty({ type: [BatchDecisionItemResultDto] })
  results: BatchDecisionItemResultDto[];
}

/** SLA 规则视图。 */
export class SlaRuleDto {
  @ApiProperty({ description: "规则 id（uuid）" })
  id: string;

  @ApiProperty({ description: "规则名称" })
  name: string;

  @ApiProperty({ description: "适用来源（all 或单一来源）" })
  source: string;

  @ApiProperty({ description: "首次催办阈值（分钟）" })
  minAgeMinutes: number;

  @ApiProperty({ description: "重复催办间隔（分钟）；0 = 只催一次" })
  remindAgainMinutes: number;

  @ApiProperty({ description: "是否启用" })
  enabled: boolean;

  @ApiPropertyOptional({ nullable: true, description: "创建人标识" })
  createdByUserId: string | null;

  @ApiProperty({ type: String, format: "date-time" })
  createdAt: Date;

  @ApiProperty({ type: String, format: "date-time" })
  updatedAt: Date;
}

/** GET /approval-center/sla-rules 响应信封。 */
export class SlaRuleListDto {
  @ApiProperty({ type: [SlaRuleDto] })
  items: SlaRuleDto[];
}

/** 批量条数上限导出给 DTO / 前端提示共用。 */
export { BATCH_DECISION_MAX_ITEMS };
