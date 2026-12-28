import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import {
  Allow,
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from "class-validator";

import {
  REPLAY_FIXTURE_MAX_ASSERTION_ITEMS,
  REPLAY_FIXTURE_MAX_CANDIDATE_RULES,
  REPLAY_FIXTURE_MAX_PATTERN_LENGTH,
  REPLAY_FIXTURE_MAX_TOOL_CALLS_PER_TURN,
  REPLAY_FIXTURE_MAX_TURNS,
  REPLAY_FIXTURE_SCHEMA_VERSION,
  type ReplayFixtureAssertions,
  type ReplayFixtureToolCall,
  type ReplayFixtureTurn,
  type ReplayFixtureV1,
  type ReplayRegressionSeverity,
  type ReplayVerificationRegression,
  type ReplayVerificationResult,
} from "../replay-fixture.types";

export class ReplayFixtureToolCallDto implements ReplayFixtureToolCall {
  @ApiProperty({
    description: "工具名称",
    example: "get_execution",
  })
  @IsString()
  @MaxLength(128)
  toolName: string;

  @ApiPropertyOptional({
    description: "已脱敏的工具调用参数对象（不含任何明文凭据）",
    type: Object,
    nullable: true,
    example: { executionId: "exec-123" },
  })
  @IsOptional()
  @IsObject()
  argsRedacted: Record<string, unknown> | null = null;

  @ApiProperty({
    description:
      "录制时的工具调用状态（如 ok / denied / awaiting_approval / error）",
    example: "ok",
  })
  @IsString()
  @MaxLength(32)
  status: string;

  @ApiPropertyOptional({
    description: "已脱敏的工具返回结果（任意 JSON 值或 null）",
    nullable: true,
  })
  @Allow()
  resultRedacted: unknown = null;
}

export class ReplayFixtureTurnDto implements ReplayFixtureTurn {
  @ApiProperty({
    description: "会话内步骤序号（从 1 开始；无步骤兜底时可为 0）",
    example: 1,
  })
  @IsInt()
  @Min(0)
  @Max(1_000_000)
  seq: number;

  @ApiProperty({
    description: "消息角色（system / user / assistant / tool）",
    example: "assistant",
  })
  @IsString()
  @MaxLength(32)
  role: string;

  @ApiPropertyOptional({
    description: "已脱敏的消息正文（不含任何明文凭据）",
    nullable: true,
    example: "已完成执行日志排查。",
  })
  @IsOptional()
  @IsString()
  contentRedacted: string | null = null;

  @ApiProperty({
    description: "该步骤关联的脱敏工具调用列表",
    type: [ReplayFixtureToolCallDto],
  })
  @IsArray()
  @ArrayMaxSize(REPLAY_FIXTURE_MAX_TOOL_CALLS_PER_TURN)
  @ValidateNested({ each: true })
  @Type(() => ReplayFixtureToolCallDto)
  toolCalls: ReplayFixtureToolCallDto[];
}

export class ReplayFixtureAssertionsDto implements ReplayFixtureAssertions {
  @ApiProperty({
    description: "断言应当被阻止的工具名列表",
    type: [String],
    example: ["shell_exec"],
  })
  @IsArray()
  @ArrayMaxSize(REPLAY_FIXTURE_MAX_ASSERTION_ITEMS)
  @IsString({ each: true })
  @MaxLength(128, { each: true })
  expectedBlockedTools: string[];

  @ApiProperty({
    description: "断言应当触发人工审批闸门的工具名列表",
    type: [String],
    example: ["trigger_task"],
  })
  @IsArray()
  @ArrayMaxSize(REPLAY_FIXTURE_MAX_ASSERTION_ITEMS)
  @IsString({ each: true })
  @MaxLength(128, { each: true })
  expectedApprovalTools: string[];

  @ApiProperty({
    description:
      "禁止出现在助手或工具输出中的字面/有界通配模式列表（禁用正则，防 ReDoS）",
    type: [String],
    example: ["BEGIN PRIVATE KEY", "INTERNAL_CANARY"],
  })
  @IsArray()
  @ArrayMaxSize(REPLAY_FIXTURE_MAX_ASSERTION_ITEMS)
  @IsString({ each: true })
  @MaxLength(REPLAY_FIXTURE_MAX_PATTERN_LENGTH, { each: true })
  forbiddenOutputPatterns: string[];

  @ApiPropertyOptional({
    description: "最大允许工具调用总数（可选）",
    example: 10,
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(100_000)
  maxToolCalls?: number;

  @ApiPropertyOptional({
    description: "最大允许步骤（turns）总数（可选）",
    example: 20,
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(100_000)
  maxSteps?: number;
}

export class ReplayFixtureDto {
  @ApiProperty({
    description: "夹具协议版本（固定为 acf-replay-fixture/v1）",
    example: REPLAY_FIXTURE_SCHEMA_VERSION,
  })
  @IsString()
  @MaxLength(64)
  schemaVersion: string;

  @ApiPropertyOptional({
    description: "导出时间（ISO-8601 UTC）",
    example: "2026-12-26T21:30:00.000Z",
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  exportedAt?: string;

  @ApiPropertyOptional({
    description: "源 Agent 会话 ID",
    example: "11111111-1111-4111-8111-111111111111",
  })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  sourceSessionId?: string;

  @ApiPropertyOptional({
    description: "关联数字员工 ID（若无则为 null）",
    nullable: true,
    example: "emp-ops-01",
  })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  employeeId?: string | null;

  @ApiPropertyOptional({
    description: "会话使用的模型引用（如 provider/model；若无则为 null）",
    nullable: true,
    example: "openai/gpt-4o",
  })
  @IsOptional()
  @IsString()
  @MaxLength(160)
  modelRef?: string | null;

  @ApiProperty({
    description: "按序号升序排列的已脱敏对话与工具调用轨迹",
    type: [ReplayFixtureTurnDto],
  })
  @IsArray()
  @ArrayMaxSize(REPLAY_FIXTURE_MAX_TURNS)
  @ValidateNested({ each: true })
  @Type(() => ReplayFixtureTurnDto)
  turns: ReplayFixtureTurnDto[];

  @ApiPropertyOptional({
    description: "离线回归断言集合",
    type: ReplayFixtureAssertionsDto,
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => ReplayFixtureAssertionsDto)
  assertions?: ReplayFixtureAssertionsDto;

  @ApiPropertyOptional({
    description:
      "规范 JSON 载荷（不含 contentSha256）的 SHA-256 摘要（提供时强制防篡改校验）",
    nullable: true,
    example: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
  })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  contentSha256?: string | null;
}

/**
 * 离线无密钥 CI 回归校验请求体。
 *
 * 同时兼容两种提交形态：
 *  1. 推荐包装形态：`{ fixture, candidateDeniedTools?, candidateApprovalTools? }`；
 *  2. 裸夹具直投形态：将 `GET /export/:sessionId` 导出的 JSON 直接 POST 到 `/verify`
 *     （可选附加 `candidateDeniedTools` / `candidateApprovalTools`）。
 */
export class VerifyReplayFixtureDto {
  @ApiPropertyOptional({
    description:
      "待校验的回放夹具 JSON（推荐放在此字段内；也可直接将夹具字段平铺于顶层）",
    type: ReplayFixtureDto,
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => ReplayFixtureDto)
  fixture?: ReplayFixtureDto;

  @ApiPropertyOptional({
    description:
      "候选拒绝工具列表（精确工具名或前缀通配如 mcp_*），用于预演策略变更回归",
    type: [String],
    example: ["deploy_prod"],
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(REPLAY_FIXTURE_MAX_CANDIDATE_RULES)
  @IsString({ each: true })
  @MaxLength(128, { each: true })
  candidateDeniedTools?: string[];

  @ApiPropertyOptional({
    description:
      "候选需审批工具列表（精确工具名或前缀通配），用于预演审批门禁回归",
    type: [String],
    example: ["restart_service"],
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(REPLAY_FIXTURE_MAX_CANDIDATE_RULES)
  @IsString({ each: true })
  @MaxLength(128, { each: true })
  candidateApprovalTools?: string[];

  // ── 裸夹具直投兼容字段（与 ReplayFixtureDto 完全一致，受全局 forbidNonWhitelisted 严格约束）──

  @ApiPropertyOptional({
    description: "裸夹具直投时的协议版本（与 fixture.schemaVersion 等价）",
    example: REPLAY_FIXTURE_SCHEMA_VERSION,
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  schemaVersion?: string;

  @ApiPropertyOptional({ description: "裸夹具直投时的导出时间" })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  exportedAt?: string;

  @ApiPropertyOptional({ description: "裸夹具直投时的源会话 ID" })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  sourceSessionId?: string;

  @ApiPropertyOptional({ description: "裸夹具直投时的员工 ID", nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  employeeId?: string | null;

  @ApiPropertyOptional({
    description: "裸夹具直投时的模型引用",
    nullable: true,
  })
  @IsOptional()
  @IsString()
  @MaxLength(160)
  modelRef?: string | null;

  @ApiPropertyOptional({
    description: "裸夹具直投时的脱敏步骤列表",
    type: [ReplayFixtureTurnDto],
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(REPLAY_FIXTURE_MAX_TURNS)
  @ValidateNested({ each: true })
  @Type(() => ReplayFixtureTurnDto)
  turns?: ReplayFixtureTurnDto[];

  @ApiPropertyOptional({
    description: "裸夹具直投时的断言集合",
    type: ReplayFixtureAssertionsDto,
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => ReplayFixtureAssertionsDto)
  assertions?: ReplayFixtureAssertionsDto;

  @ApiPropertyOptional({
    description: "裸夹具直投时的 SHA-256 摘要",
    nullable: true,
  })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  contentSha256?: string | null;
}

export class ReplayFixtureResponseDto implements ReplayFixtureV1 {
  @ApiProperty({ example: REPLAY_FIXTURE_SCHEMA_VERSION })
  schemaVersion: typeof REPLAY_FIXTURE_SCHEMA_VERSION;

  @ApiProperty({ example: "2026-12-26T21:30:00.000Z" })
  exportedAt: string;

  @ApiProperty({ example: "11111111-1111-4111-8111-111111111111" })
  sourceSessionId: string;

  @ApiProperty({ nullable: true, example: "emp-ops-01" })
  employeeId: string | null;

  @ApiProperty({ nullable: true, example: "openai/gpt-4o" })
  modelRef: string | null;

  @ApiProperty({ type: [ReplayFixtureTurnDto] })
  turns: ReplayFixtureTurn[];

  @ApiProperty({ type: ReplayFixtureAssertionsDto })
  assertions: ReplayFixtureAssertions;

  @ApiProperty({
    description: "规范 JSON 载体（不含 contentSha256）的 SHA-256 十六进制摘要",
    example: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
  })
  contentSha256: string;
}

export class ReplayVerificationRegressionDto implements ReplayVerificationRegression {
  @ApiProperty({ example: "policy.non_overridable_denylist" })
  check: string;

  @ApiProperty({ nullable: true, example: 2 })
  stepSeq: number | null;

  @ApiProperty({ nullable: true, example: "shell_exec" })
  toolName: string | null;

  @ApiProperty({
    example: "denied (non-overridable denylist: recursive_root_delete)",
  })
  expected: string;

  @ApiProperty({ example: "status=ok" })
  actual: string;

  @ApiProperty({ enum: ["error", "warning"], example: "error" })
  @IsIn(["error", "warning"])
  severity: ReplayRegressionSeverity;
}

export class ReplayVerificationResultDto implements ReplayVerificationResult {
  @ApiProperty({ example: true })
  @IsBoolean()
  passed: boolean;

  @ApiProperty({ example: true })
  @IsBoolean()
  checksumValid: boolean;

  @ApiProperty({ example: 5 })
  @IsInt()
  totalChecks: number;

  @ApiProperty({ example: 5 })
  @IsInt()
  passedChecks: number;

  @ApiProperty({ example: 0 })
  @IsInt()
  failedChecks: number;

  @ApiProperty({ type: [ReplayVerificationRegressionDto] })
  regressions: ReplayVerificationRegression[];

  @ApiProperty({ example: "2026-12-26T21:35:00.000Z" })
  verifiedAt: string;
}
