import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
  ArrayMaxSize,
  IsArray,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
} from "class-validator";

/** Wave 63 · 一句话雇员工（合同 docs/plan/digital-employee-closeloop-v1.md §3）。 */
export const ONBOARDING_MAX_DESCRIPTION_LENGTH = 2000;
export const ONBOARDING_MAX_NAME_LENGTH = 64;
export const ONBOARDING_MAX_TITLE_LENGTH = 64;
export const ONBOARDING_MAX_PERSONA_LENGTH = 600;
export const ONBOARDING_MAX_CAPABILITY_SET = 8;
export const ONBOARDING_MAX_CAPABILITY_KEY_LENGTH = 128;
export const ONBOARDING_MAX_TRIGGERS = 3;
export const ONBOARDING_MAX_RISKS = 6;
export const ONBOARDING_MAX_RISK_LENGTH = 160;
export const ONBOARDING_MAX_GRANT_REQUESTS = 8;
export const ONBOARDING_MAX_GRANT_REASON_LENGTH = 160;
export const ONBOARDING_MAX_POLICY_JSON_LENGTH = 400;
export const ONBOARDING_DRAFT_TOKEN_TTL_MS = 30 * 60 * 1000;

/** POST /api/employee-onboarding/draft */
export class CreateOnboardingDraftDto {
  @ApiProperty({
    maxLength: ONBOARDING_MAX_DESCRIPTION_LENGTH,
    description: "一句话岗位描述（自然语言）",
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(ONBOARDING_MAX_DESCRIPTION_LENGTH)
  description: string;

  @ApiPropertyOptional({ format: "uuid", description: "归属项目 id（可空）" })
  @IsOptional()
  @IsUUID()
  projectId?: string;
}

/** POST /api/employee-onboarding/draft/:draftId/apply */
export class ApplyOnboardingDraftDto {
  @ApiPropertyOptional({
    maxLength: ONBOARDING_MAX_NAME_LENGTH,
    description: "确认后的岗位名（缺省沿用草稿 name）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(ONBOARDING_MAX_NAME_LENGTH)
  confirmName?: string;

  @ApiPropertyOptional({
    type: [String],
    maxItems: ONBOARDING_MAX_CAPABILITY_SET,
    description:
      "接受的能力 key 子集；省略 = 接受草稿全集，空数组 = 一个都不接受；含草稿之外的 key 返回 400",
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(ONBOARDING_MAX_CAPABILITY_SET)
  @IsString({ each: true })
  @MaxLength(ONBOARDING_MAX_CAPABILITY_KEY_LENGTH, { each: true })
  acceptCapabilityKeys?: string[];
}

export class OnboardingTriggerConfigDto {
  @ApiProperty({ enum: ["cron"], description: "触发器类型（固定 cron）" })
  kind: "cron";

  @ApiProperty({ maxLength: 128, description: "5 段 cron 表达式" })
  expression: string;

  @ApiProperty({ maxLength: 64, description: "IANA 时区" })
  timezone: string;

  @ApiPropertyOptional({ type: Object, additionalProperties: true })
  params?: Record<string, unknown>;
}

export class OnboardingGrantRequestDto {
  @ApiProperty({ maxLength: 128 })
  capabilityKey: string;

  @ApiProperty({ maxLength: ONBOARDING_MAX_GRANT_REASON_LENGTH })
  reason: string;
}

export class EmployeeOnboardingDraftDto {
  @ApiProperty({
    description: "HMAC 签名草稿令牌（base64url.base64url，≤30 分钟有效）",
  })
  draftId: string;

  @ApiProperty({ maxLength: ONBOARDING_MAX_NAME_LENGTH })
  name: string;

  @ApiProperty({ maxLength: ONBOARDING_MAX_TITLE_LENGTH })
  title: string;

  @ApiProperty({ maxLength: ONBOARDING_MAX_PERSONA_LENGTH })
  personaPrompt: string;

  @ApiProperty({ type: [String] })
  capabilitySet: string[];

  @ApiProperty({ type: [OnboardingTriggerConfigDto] })
  triggerConfig: OnboardingTriggerConfigDto[];

  @ApiProperty({ type: Object, additionalProperties: true })
  memoryPolicy: Record<string, unknown>;

  @ApiProperty({ type: Object, additionalProperties: true })
  approvalPolicy: Record<string, unknown>;

  @ApiProperty({ type: [OnboardingGrantRequestDto] })
  grantRequests: OnboardingGrantRequestDto[];

  @ApiProperty({ type: [String] })
  risks: string[];

  @ApiProperty({ enum: ["ai", "heuristic"] })
  source: "ai" | "heuristic";
}

export class ApplyOnboardingDraftResponseDto {
  @ApiProperty({ format: "uuid" })
  employeeId: string;

  @ApiProperty({ format: "uuid" })
  versionId: string;

  @ApiProperty({
    type: [String],
    description: "发布后仍需使用者逐项申请授权的能力 key",
  })
  pendingGrants: string[];
}
