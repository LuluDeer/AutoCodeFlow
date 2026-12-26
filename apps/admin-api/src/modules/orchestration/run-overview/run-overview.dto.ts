import { ApiProperty } from "@nestjs/swagger";

/**
 * W43-D（X-21）「一次 run 一张图」聚合响应的 OpenAPI 响应 DTO。
 *
 * 形状与 `run-overview.types.ts` 的 `RunOverviewResponse` 一致：run 本体 + 五个
 * 独立降级分段信封（`{ status, reason, data }`，degraded 时 data=null）。
 * 分段内部结构见 types 文件；此处以 Object 描述避免复制多份内层 schema。
 */
export class RunOverviewResponseDto {
  @ApiProperty({
    type: Object,
    description: "agent_run 本体投影（RunOverviewRunSummary）",
  })
  run: Record<string, unknown>;

  @ApiProperty({
    type: Object,
    description: "关联会话分段信封 OverviewSegment<RunOverviewSessionSummary>",
  })
  session: Record<string, unknown>;

  @ApiProperty({
    type: Object,
    description:
      "工具调用计数分段信封 OverviewSegment<RunOverviewToolCallSummary>",
  })
  toolCalls: Record<string, unknown>;

  @ApiProperty({
    type: Object,
    description: "工作项分段信封 OverviewSegment<RunOverviewWorkItemSummary[]>",
  })
  workItems: Record<string, unknown>;

  @ApiProperty({
    type: Object,
    description: "产物分段信封 OverviewSegment<RunOverviewArtifactSummary[]>",
  })
  artifacts: Record<string, unknown>;

  @ApiProperty({
    type: Object,
    description: "成本分段信封 OverviewSegment<RunOverviewCostSummary>",
  })
  cost: Record<string, unknown>;
}
