import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { IsOptional, IsString, MaxLength } from "class-validator";
import { OffboardingReportSummaryDto } from "../offboarding/dto/offboarding-report.dto";

/**
 * 员工离职治理 v1（R346）请求契约。
 *
 * `reason` 只进审计 detail，不落 `users` 列——离职是管理动作而非账号资料
 * 变更，保留原因的价值在于回答「为什么停用」而不是让用户资料多一列。
 */
export class OffboardUserDto {
  @ApiPropertyOptional({
    type: String,
    maxLength: 200,
    description: "离职原因（≤200 字符，只写入审计，不落用户表）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  reason?: string;
}

/** 员工离职治理 v1（R346）响应契约：逐项报告本次实际发生的副作用。 */
export class UserOffboardResponseDto {
  @ApiProperty({ description: "被离职处理的用户 id" })
  userId: number;

  @ApiProperty({
    description: "本次是否真正把账号从启用置为禁用（已禁用时为 false）",
  })
  deactivated: boolean;

  @ApiProperty({ description: "本次撤销的 active 员工授权数" })
  grantsRevoked: number;

  @ApiProperty({ description: "本次转为 orphaned 的 personal 节点数" })
  nodesOrphaned: number;

  @ApiProperty({ description: "本次关闭的 active/idle 员工线程数" })
  threadsClosed: number;

  @ApiPropertyOptional({
    description: "本次写入的交接报告 id（uuid），失败/旧口径时缺席",
  })
  reportId?: string;

  @ApiPropertyOptional({
    type: OffboardingReportSummaryDto,
    description: "结构化交接清单（各类资产真实回收计数 + 人工跟进项）",
  })
  summary?: OffboardingReportSummaryDto;
}
