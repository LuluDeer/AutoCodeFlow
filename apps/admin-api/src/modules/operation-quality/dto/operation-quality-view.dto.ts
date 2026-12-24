import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

import type { OperationQualityScope } from "../entities/operation-quality-snapshot.entity";

/** 失败原因 Top5 条目。 */
export class TopFailureItemDto {
  @ApiProperty({ description: "归一化后的失败原因" })
  reason: string;

  @ApiProperty({ description: "出现次数" })
  count: number;
}

/** 降级工具 Top5 条目。 */
export class DegradedToolItemDto {
  @ApiProperty({ description: "工具名" })
  toolName: string;

  @ApiProperty({ description: "失败调用次数" })
  errorCount: number;

  @ApiProperty({ description: "平均耗时（毫秒）" })
  avgDurationMs: number | null;
}

/** 客观运行质量快照视图（列表 / 详情 / 生成共用）。 */
export class OperationQualitySnapshotViewDto {
  @ApiProperty({ format: "uuid" })
  id: string;

  @ApiProperty({ enum: ["all", "project", "user"] })
  scope: OperationQualityScope;

  @ApiPropertyOptional({ nullable: true, maxLength: 64 })
  scopeId: string | null;

  @ApiProperty()
  periodStart: Date;

  @ApiProperty()
  periodEnd: Date;

  @ApiProperty({ description: "窗口内真实执行记录总数" })
  totalExecutions: number;

  @ApiProperty({ description: "成功（success）执行数" })
  succeeded: number;

  @ApiProperty({ description: "失败（failed / killed / cancelled）执行数" })
  failed: number;

  @ApiProperty({ description: "超时（timeout）执行数" })
  timeout: number;

  @ApiProperty({ description: "成功率（0~100，两位小数）" })
  successRate: number;

  @ApiPropertyOptional({
    nullable: true,
    description: "平均执行耗时（毫秒）；无耗时样本时为 null",
  })
  avgDurationMs: number | null;

  @ApiProperty({ type: [TopFailureItemDto] })
  topFailures: TopFailureItemDto[];

  @ApiProperty({ type: [DegradedToolItemDto] })
  degradedTools: DegradedToolItemDto[];

  @ApiPropertyOptional({ nullable: true })
  generatedByUserId: string | null;

  @ApiProperty()
  createdAt: Date;
}

/** 快照分页列表信封。 */
export class OperationQualitySnapshotListDto {
  @ApiProperty({ type: [OperationQualitySnapshotViewDto] })
  items: OperationQualitySnapshotViewDto[];

  @ApiProperty()
  total: number;

  @ApiProperty()
  page: number;

  @ApiProperty()
  pageSize: number;

  @ApiProperty()
  totalPages: number;
}

/** 最近 30 天客观运行质量汇总（空数据返 0 / 空结构）。 */
export class OperationQualitySummaryDto {
  @ApiProperty({ description: "窗口内真实执行总数" })
  totalExecutions: number;

  @ApiProperty({ description: "成功率（0~100，两位小数）" })
  successRate: number;

  @ApiPropertyOptional({
    nullable: true,
    description: "平均执行耗时（毫秒）；无耗时样本时为 null",
  })
  avgDurationMs: number | null;

  @ApiProperty({ type: [TopFailureItemDto] })
  topFailures: TopFailureItemDto[];

  @ApiProperty({ type: [DegradedToolItemDto] })
  degradedTools: DegradedToolItemDto[];

  @ApiProperty({ description: "窗口内可见快照数" })
  snapshotCount: number;
}
