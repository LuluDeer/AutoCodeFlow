import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
  IsArray,
  IsBoolean,
  IsInt,
  IsOptional,
  IsString,
  Max,
  Min,
} from "class-validator";

/** 控制面自愈自动修复支持的幂等动作列表（固定顺序即默认执行顺序）。 */
export const DOCTOR_FIX_ACTION_IDS = [
  "expire_stale_im_pairings",
  "expire_stale_node_pairings",
  "clear_stale_resume_markers",
  "prune_expired_durable_approvals",
] as const;

export type DoctorFixActionId = (typeof DOCTOR_FIX_ACTION_IDS)[number];

/** 单项自愈动作执行结果状态。 */
export const DOCTOR_FIX_ACTION_STATUSES = [
  "would_fix",
  "fixed",
  "noop",
  "skipped",
] as const;

export type DoctorFixActionStatus = (typeof DOCTOR_FIX_ACTION_STATUSES)[number];

/** `clear_stale_resume_markers` 默认及有界 TTL（单位：小时；默认 7 天）。 */
export const DEFAULT_RESUME_MARKER_TTL_HOURS = 168;
export const MIN_RESUME_MARKER_TTL_HOURS = 1;
export const MAX_RESUME_MARKER_TTL_HOURS = 8760;

/** `POST /api/health/doctor/fix` 请求体。 */
export class DoctorFixRequestDto {
  @ApiPropertyOptional({
    description:
      "是否为干跑演练模式；缺省恒为 true（只统计受影响行数，不写库、不落审计），仅显式传 false 时执行真实写入修复",
    default: true,
    example: true,
  })
  @IsOptional()
  @IsBoolean()
  dryRun?: boolean;

  @ApiPropertyOptional({
    description:
      "可选：指定要执行的修复动作 ID 子集；缺省或空数组时按标准顺序执行全部动作",
    type: [String],
    enum: [...DOCTOR_FIX_ACTION_IDS],
    example: ["expire_stale_im_pairings", "prune_expired_durable_approvals"],
  })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  actions?: string[];

  @ApiPropertyOptional({
    description:
      "可选：`clear_stale_resume_markers` 清理过期/已结算恢复标记的保留窗口（小时，1..8760，默认 168 即 7 天）",
    default: DEFAULT_RESUME_MARKER_TTL_HOURS,
    minimum: MIN_RESUME_MARKER_TTL_HOURS,
    maximum: MAX_RESUME_MARKER_TTL_HOURS,
    example: DEFAULT_RESUME_MARKER_TTL_HOURS,
  })
  @IsOptional()
  @IsInt()
  @Min(MIN_RESUME_MARKER_TTL_HOURS)
  @Max(MAX_RESUME_MARKER_TTL_HOURS)
  resumeMarkerTtlHours?: number;
}

/** 单项自愈动作执行结果。 */
export class DoctorFixActionResultDto {
  @ApiProperty({
    enum: [...DOCTOR_FIX_ACTION_IDS],
    description: "修复动作唯一标识",
  })
  actionId: DoctorFixActionId;

  @ApiProperty({
    enum: [...DOCTOR_FIX_ACTION_STATUSES],
    description:
      "执行状态：would_fix（干跑命中待修项）| fixed（实跑已修复）| noop（无需修复）| skipped（表未迁移或单动作容错跳过）",
  })
  status: DoctorFixActionStatus;

  @ApiProperty({
    description: "本次干跑命中或实跑实际修复的记录行数",
    example: 0,
  })
  affectedCount: number;

  @ApiProperty({ description: "脱敏后的执行结论摘要" })
  summary: string;
}

/** `POST /api/health/doctor/fix` 响应体。 */
export class DoctorFixReportDto {
  @ApiProperty({
    description: "本次执行是否为干跑模式（true=只读预检，false=真实写入）",
  })
  dryRun: boolean;

  @ApiProperty({ description: "本次执行完成时间戳（ISO-8601 UTC）" })
  executedAt: string;

  @ApiProperty({
    type: [DoctorFixActionResultDto],
    description: "逐项自愈动作结果列表",
  })
  actions: DoctorFixActionResultDto[];
}

/** `GET /api/health/doctor/fix-catalog` 单条动作元数据。 */
export class DoctorFixCatalogItemDto {
  @ApiProperty({
    enum: [...DOCTOR_FIX_ACTION_IDS],
    description: "修复动作唯一标识",
  })
  actionId: DoctorFixActionId;

  @ApiProperty({ description: "动作可读标题" })
  title: string;

  @ApiProperty({ description: "动作语义、幂等性与影响范围说明" })
  description: string;

  @ApiProperty({ description: "目标数据表名" })
  targetTable: string;

  @ApiProperty({ enum: [true], description: "是否保证可重复执行的幂等语义" })
  idempotent: true;

  @ApiProperty({ enum: [true], description: "默认是否以干跑模式保护执行" })
  defaultDryRun: true;
}

/** `GET /api/health/doctor/fix-catalog` 响应体。 */
export class DoctorFixCatalogResponseDto {
  @ApiProperty({
    enum: [true],
    description: "全局默认干跑保护标志（恒为 true）",
  })
  defaultDryRun: true;

  @ApiProperty({
    type: [DoctorFixCatalogItemDto],
    description: "控制面支持的安全幂等自愈动作目录",
  })
  actions: DoctorFixCatalogItemDto[];
}
