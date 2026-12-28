import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import {
  IsIn,
  IsInt,
  IsISO8601,
  IsObject,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from "class-validator";
import { PageQueryDto } from "../../../../common/dto/pagination.dto";
import {
  AGENT_TOOL_TIERS,
  type AgentToolTier,
} from "../../entities/agent-tool-call.entity";
import {
  DURABLE_APPROVAL_SCOPE_TYPES,
  DURABLE_APPROVAL_STATUSES,
  type DurableApprovalScopeType,
  type DurableApprovalStatus,
} from "../entities/agent-durable-approval.entity";

const UUID_SHAPE_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SHA256_HEX_RE = /^[0-9a-f]{64}$/;

/** POST /api/agent/durable-approvals 签发持久化审批票据入参。 */
export class GrantDurableApprovalDto {
  @ApiProperty({
    description: "放行作用域类型（session / employee / project）",
    enum: [...DURABLE_APPROVAL_SCOPE_TYPES],
    example: "session",
  })
  @IsIn([...DURABLE_APPROVAL_SCOPE_TYPES])
  scopeType: DurableApprovalScopeType;

  @ApiProperty({
    description: "作用域目标 UUID（会话 ID / 数字员工 ID / 项目 ID）",
    example: "550e8400-e29b-41d4-a716-446655440000",
  })
  @IsString()
  @Matches(UUID_SHAPE_RE, { message: "scopeId 必须为合法 UUID 格式" })
  scopeId: string;

  @ApiProperty({
    description: "工具名称（最长 120 字符）",
    example: "trigger_task",
    maxLength: 120,
  })
  @IsString()
  @MaxLength(120)
  toolName: string;

  @ApiPropertyOptional({
    description:
      "用于生成确定性模式摘要的归一化参数对象（禁止包含 shell 元字符/管道/重定向/命令替换/可执行代码源字段）",
    type: Object,
    example: { taskId: "550e8400-e29b-41d4-a716-446655440001", env: "staging" },
  })
  @IsOptional()
  @IsObject()
  args?: Record<string, unknown>;

  @ApiPropertyOptional({
    description: "最大可用次数（默认 20，硬上限 100）",
    minimum: 1,
    maximum: 100,
    default: 20,
    example: 20,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  maxUses?: number;

  @ApiPropertyOptional({
    description:
      "有效时长（秒），默认 3600（1 小时），硬上限 86400（24 小时）；与 expiresAt 二选一",
    minimum: 1,
    maximum: 86_400,
    example: 3600,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(86_400)
  ttlSeconds?: number;

  @ApiPropertyOptional({
    description:
      "显式到期时间（ISO-8601，须晚于当前时间且距今不超过 24 小时）；与 ttlSeconds 二选一",
    example: "2026-12-27T12:00:00.000Z",
  })
  @IsOptional()
  @IsISO8601()
  expiresAt?: string;

  @ApiPropertyOptional({
    description:
      "可选 64 位小写 hex 策略指纹；缺省时服务端自动采集当前审批策略快照，策略漂移后旧票据自动失效",
    nullable: true,
    maxLength: 64,
  })
  @IsOptional()
  @IsString()
  @Matches(SHA256_HEX_RE, {
    message: "policyFingerprint 必须为 64 位小写十六进制 SHA-256",
  })
  policyFingerprint?: string | null;

  @ApiPropertyOptional({
    description:
      "可选外部工具风险级别提示（仅对未登记在内置注册表的工具生效，绝不允许降级内置 dangerous 工具）",
    enum: [...AGENT_TOOL_TIERS],
  })
  @IsOptional()
  @IsIn([...AGENT_TOOL_TIERS])
  toolTier?: AgentToolTier;

  @ApiPropertyOptional({
    description: "签发说明/业务理由（最多 300 字符，自动脱敏）",
    maxLength: 300,
    example: "批量触发预发环境巡检任务",
  })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  reason?: string;
}

/** POST /api/agent/durable-approvals/:id/revoke 撤销入参。 */
export class RevokeDurableApprovalDto {
  @ApiPropertyOptional({
    description: "撤销原因（最多 300 字符，自动脱敏）",
    maxLength: 300,
    example: "批量变更已结束，提前收回授权",
  })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  reason?: string;
}

/** GET /api/agent/durable-approvals 查询参数。 */
export class ListDurableApprovalsQueryDto extends PageQueryDto {
  @ApiPropertyOptional({
    description: "按作用域类型过滤",
    enum: [...DURABLE_APPROVAL_SCOPE_TYPES],
  })
  @IsOptional()
  @IsIn([...DURABLE_APPROVAL_SCOPE_TYPES])
  scopeType?: DurableApprovalScopeType;

  @ApiPropertyOptional({
    description: "按作用域目标 UUID 过滤",
    example: "550e8400-e29b-41d4-a716-446655440000",
  })
  @IsOptional()
  @IsString()
  @Matches(UUID_SHAPE_RE, { message: "scopeId 必须为合法 UUID 格式" })
  scopeId?: string;

  @ApiPropertyOptional({
    description: "按工具名称精确过滤",
    maxLength: 120,
  })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  toolName?: string;

  @ApiPropertyOptional({
    description: "按状态过滤（active / revoked / expired / exhausted）",
    enum: [...DURABLE_APPROVAL_STATUSES],
  })
  @IsOptional()
  @IsIn([...DURABLE_APPROVAL_STATUSES])
  status?: DurableApprovalStatus;

  @ApiPropertyOptional({
    description: "按签发人用户 ID（integer）过滤（仅 ADMIN 可查他人）",
    type: Number,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  grantedBy?: number;
}

/** 单张持久化审批票据的对外视图。 */
export class DurableApprovalViewDto {
  @ApiProperty({ description: "票据 UUID" })
  id: string;

  @ApiProperty({
    description: "作用域类型",
    enum: [...DURABLE_APPROVAL_SCOPE_TYPES],
  })
  scopeType: DurableApprovalScopeType;

  @ApiProperty({ description: "作用域目标 UUID" })
  scopeId: string;

  @ApiProperty({ description: "工具名" })
  toolName: string;

  @ApiProperty({ description: "归一化参数的 SHA-256 模式摘要（64 位 hex）" })
  patternDigest: string;

  @ApiProperty({ description: "脱敏后的人可读模式预览（最长 300 字符）" })
  patternPreview: string;

  @ApiPropertyOptional({
    description: "签发时绑定的审批策略指纹（64 位 hex 或 null）",
    nullable: true,
    type: String,
  })
  policyFingerprint: string | null;

  @ApiProperty({ description: "最大允许放行次数（1..100）" })
  maxUses: number;

  @ApiProperty({ description: "已消费次数" })
  usedCount: number;

  @ApiProperty({ description: "剩余可用次数" })
  remainingUses: number;

  @ApiProperty({
    description: "票据当前有效状态",
    enum: [...DURABLE_APPROVAL_STATUSES],
  })
  status: DurableApprovalStatus;

  @ApiProperty({ description: "到期时间（ISO-8601）" })
  expiresAt: string;

  @ApiProperty({ description: "签发人用户 ID（integer）" })
  grantedBy: number;

  @ApiPropertyOptional({
    description: "撤销时间（ISO-8601 或 null）",
    nullable: true,
    type: String,
  })
  revokedAt: string | null;

  @ApiPropertyOptional({
    description: "撤销人用户 ID（integer 或 null）",
    nullable: true,
    type: Number,
  })
  revokedBy: number | null;

  @ApiPropertyOptional({
    description: "签发或撤销备注",
    nullable: true,
    type: String,
  })
  reason: string | null;

  @ApiProperty({ description: "创建时间（ISO-8601）" })
  createdAt: string;
}

/** GET /api/agent/durable-approvals 分页响应。 */
export class DurableApprovalListResponseDto {
  @ApiProperty({ type: [DurableApprovalViewDto] })
  items: DurableApprovalViewDto[];

  @ApiProperty({ description: "命中总数" })
  total: number;

  @ApiProperty({ description: "当前页码" })
  page: number;

  @ApiProperty({ description: "每页条数" })
  pageSize: number;
}

/** POST /api/agent/durable-approvals/:id/revoke 响应。 */
export class RevokeDurableApprovalResponseDto {
  @ApiProperty({ description: "是否已处于撤销态" })
  revoked: true;

  @ApiProperty({ description: "调用前是否已撤销（幂等标记）" })
  alreadyRevoked: boolean;

  @ApiProperty({ type: DurableApprovalViewDto })
  approval: DurableApprovalViewDto;
}
