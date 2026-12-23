import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import type { OffboardingReportStatus } from "../entities/user-offboarding-report.entity";

/**
 * R40-S11：交接清单的结构化计数响应契约（与实体 `OffboardingReportSummary`
 * 字段一一对应；jsonb 落库，前端按分组渲染）。
 */
export class OffboardingReportSummaryDto {
  @ApiProperty({ description: "本次是否真正停用了账号（已禁用时为 false）" })
  disabledUser: boolean;

  @ApiProperty({ description: "本次撤销的 active 员工授权数" })
  revokedEmployeeGrants: number;

  @ApiProperty({ description: "本次转为 orphaned 的 personal 节点数" })
  orphanedPersonalNodes: number;

  @ApiProperty({ description: "本次关闭的 active/idle 员工线程数" })
  closedThreads: number;

  @ApiProperty({ description: "本次撤销的用户级凭据数" })
  revokedCredentials: number;

  @ApiProperty({ description: "本次撤销的第三方应用同意行数" })
  revokedAppAuthorizations: number;

  @ApiProperty({ description: "本次撤销的 API Key 数" })
  revokedApiKeys: number;

  @ApiProperty({ description: "本次解除的 IM 绑定数" })
  removedImIdentities: number;

  @ApiPropertyOptional({
    description: "其他资产类别计数（键 = 类别名，值 = 条数）",
    type: "object",
    additionalProperties: { type: "number" },
  })
  otherRevoked?: Record<string, number>;

  @ApiProperty({
    description: "需人工跟进/未自动转移的事项 token 列表",
    type: [String],
  })
  warnings: string[];
}

/** R40-S11：单条离职交接报告响应契约。 */
export class OffboardingReportDto {
  @ApiProperty({ description: "报告行 id（uuid）" })
  id: string;

  @ApiProperty({ description: "被离职办理的用户 id" })
  targetUserId: number;

  @ApiProperty({ description: "执行办理的管理员 id" })
  operatorUserId: number;

  @ApiProperty({
    enum: ["completed", "partial_failed"],
    description: "报告终态",
  })
  status: OffboardingReportStatus;

  @ApiProperty({
    type: OffboardingReportSummaryDto,
    description: "结构化回收计数清单",
  })
  summary: OffboardingReportSummaryDto;

  @ApiProperty({ description: "报告生成时间（ISO 8601）" })
  createdAt: string;
}

/** R40-S11：某用户最近交接报告列表响应契约（最近 20 条，按时间倒序）。 */
export class OffboardingReportListDto {
  @ApiProperty({ type: [OffboardingReportDto], description: "交接报告列表" })
  items: OffboardingReportDto[];
}
