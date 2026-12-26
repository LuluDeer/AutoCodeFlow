import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { IsOptional, IsString } from "class-validator";

/** 控制面只读自检的 7 项固定检查 ID（顺序即输出顺序）。 */
export const DOCTOR_CHECK_IDS = [
  "infra",
  "key_pools",
  "route_coverage",
  "pricing_coverage",
  "credentials",
  "mcp",
  "encryption",
] as const;

export type DoctorCheckId = (typeof DOCTOR_CHECK_IDS)[number];

/** 控制面自检四态：正常 / 告警 / 异常 / 未知（查询失败隔离，不触发整条报告 500）。 */
export const DOCTOR_STATES = ["ok", "warn", "problem", "unknown"] as const;

export type DoctorState = (typeof DOCTOR_STATES)[number];

/** `GET /api/health/doctor` 查询参数。 */
export class DoctorQueryDto {
  @ApiPropertyOptional({
    description:
      "按逗号分隔筛选要执行的检查项：infra,key_pools,route_coverage,pricing_coverage,credentials,mcp,encryption；缺省执行全部 7 项",
    example:
      "infra,key_pools,route_coverage,pricing_coverage,credentials,mcp,encryption",
  })
  @IsOptional()
  @IsString()
  checks?: string;
}

/** 单项零消耗自检结果。 */
export class DoctorCheckItemDto {
  @ApiProperty({
    enum: [...DOCTOR_CHECK_IDS],
    description: "检查项唯一标识",
  })
  id: DoctorCheckId;

  @ApiProperty({ description: "检查项可读标题" })
  title: string;

  @ApiProperty({
    enum: [...DOCTOR_STATES],
    description: "单项判定状态（ok | warn | problem | unknown）",
  })
  state: DoctorState;

  @ApiProperty({ description: "脱敏后的一句话检查结论" })
  summary: string;

  @ApiPropertyOptional({ description: "问题或告警时的建议处置说明（脱敏）" })
  remediation?: string;

  @ApiProperty({ description: "该检查项执行耗时（毫秒）", example: 8 })
  durationMs: number;

  @ApiProperty({
    description: "脱敏结构化指标（不含密钥、密码、原始凭据或完整敏感 URL）",
    type: Object,
  })
  metrics: Record<string, unknown>;
}

/** 检查结果分状态计数摘要。 */
export class DoctorCountsDto {
  @ApiProperty({ description: "本次执行的检查总数" })
  total: number;

  @ApiProperty({ description: "正常（ok）数量" })
  ok: number;

  @ApiProperty({ description: "告警（warn）数量" })
  warn: number;

  @ApiProperty({ description: "异常（problem）数量" })
  problem: number;

  @ApiProperty({ description: "未知（unknown，单项查询异常隔离）数量" })
  unknown: number;
}

/** `GET /api/health/doctor` 完整只读体检报告。 */
export class DoctorReportDto {
  @ApiProperty({ description: "报告生成时间戳（ISO-8601 UTC）" })
  generatedAt: string;

  @ApiProperty({
    enum: [...DOCTOR_STATES],
    description: "汇总整体状态（problem > warn > unknown > ok）",
  })
  overallState: DoctorState;

  @ApiProperty({
    enum: [true],
    description: "只读标识：恒为 true（零写库、零状态变更、零 LLM Token 消耗）",
  })
  readOnly: true;

  @ApiProperty({
    description:
      "脱敏后的稳定配置指纹（SHA-256 前 16 位十六进制），用于跨环境比对配置漂移",
    example: "a1b2c3d4e5f60708",
  })
  configFingerprint: string;

  @ApiProperty({
    type: [String],
    enum: [...DOCTOR_CHECK_IDS],
    description: "本次实际执行的检查项列表",
  })
  checksExecuted: DoctorCheckId[];

  @ApiProperty({ type: DoctorCountsDto, description: "分状态计数统计" })
  counts: DoctorCountsDto;

  @ApiProperty({ type: [DoctorCheckItemDto], description: "各项体检明细" })
  checks: DoctorCheckItemDto[];

  @ApiProperty({
    description:
      "可直接复制粘贴到工单/巡检群的彻底脱敏 Markdown 摘要（不含密钥、密码、原始凭据或完整敏感 URL）",
  })
  summaryMarkdown: string;
}
