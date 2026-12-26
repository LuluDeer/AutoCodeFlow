import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Transform } from "class-transformer";
import { IsBoolean, IsOptional } from "class-validator";

/**
 * 严格解析布尔型查询开关：仅接受 `1`/`true`/`0`/`false`（空串/未传视为未指定）；
 * 非法值原样透传给 `@IsBoolean()` 触发 400（不静默兜底）。
 */
function parseBooleanFlag({ value }: { value: unknown }): unknown {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (value === 1) return true;
    if (value === 0) return false;
    return value;
  }
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (normalized === "1" || normalized === "true") return true;
    if (normalized === "0" || normalized === "false") return false;
  }
  return value;
}

export class AgentSessionReportExportQueryDto {
  @ApiPropertyOptional({
    description:
      "传 1 或 true 时直接返回原始文档正文（text/markdown 或 text/html，UTF-8），不包 JSON 信封；缺省返回 JSON 包装。",
    type: Boolean,
    example: false,
  })
  @IsOptional()
  @Transform(parseBooleanFlag)
  @IsBoolean()
  raw?: boolean;

  @ApiPropertyOptional({
    description:
      "传 1 或 true 时返回原始文档正文并附带 Content-Disposition: attachment 触发浏览器下载。",
    type: Boolean,
    example: false,
  })
  @IsOptional()
  @Transform(parseBooleanFlag)
  @IsBoolean()
  download?: boolean;
}

export class AgentSessionReportStatsDto {
  @ApiProperty({ description: "导出的对话与执行步骤总数", example: 12 })
  totalSteps: number;

  @ApiProperty({ description: "导出的工具调用总次数", example: 5 })
  totalToolCalls: number;

  @ApiProperty({
    description: "失败/超时/被拒绝/熔断的工具调用次数",
    example: 1,
  })
  failedToolCalls: number;

  @ApiProperty({ description: "审批与人工裁决记录数", example: 2 })
  totalApprovals: number;

  @ApiProperty({ description: "仍处于待审批状态的记录数", example: 0 })
  pendingApprovals: number;

  @ApiProperty({ description: "导出的交付物条目总数", example: 3 })
  totalDeliverables: number;

  @ApiProperty({ description: "累计输入令牌数", example: 4820 })
  totalTokensIn: number;

  @ApiProperty({ description: "累计输出令牌数", example: 1650 })
  totalTokensOut: number;

  @ApiProperty({
    description:
      "累计模型调用费用（微美元，1 USD = 1,000,000）；未记价时为 null",
    nullable: true,
    type: Number,
    example: 18420,
  })
  totalCostMicroUsd: number | null;

  @ApiProperty({
    description: "触发安全截断（含落库阶段已截断）的工具调用数",
    example: 1,
  })
  truncatedToolOutputs: number;

  @ApiProperty({ description: "正文触发安全截断的步骤数", example: 0 })
  truncatedSteps: number;

  @ApiProperty({
    description: "交付物列表是否因轮次或条目上限被截断",
    example: false,
  })
  deliverablesTruncated: boolean;

  @ApiProperty({ description: "渲染后报告正文字符数", example: 6420 })
  contentChars: number;

  @ApiProperty({ description: "渲染后报告正文 UTF-8 字节数", example: 9812 })
  contentBytes: number;
}

export class AgentSessionReportExportResponseDto {
  @ApiProperty({
    description: "建议保存的脱敏报告文件名",
    example: "agent-session-8f1c2d3e-4a5-20261226.md",
  })
  filename: string;

  @ApiProperty({
    description: "报告 MIME 类型（含 UTF-8 字符集）",
    example: "text/markdown; charset=utf-8",
  })
  contentType: string;

  @ApiProperty({
    description: "已完成脱敏与安全截断的报告正文（Markdown 或自包含 HTML）",
  })
  content: string;

  @ApiProperty({
    description: "报告导出时间戳（ISO-8601 UTC）",
    format: "date-time",
    example: "2026-12-26T18:10:00.000Z",
  })
  exportedAt: string;

  @ApiProperty({
    description: "报告统计摘要（步数/工具/审批/交付物/成本/截断信息）",
    type: AgentSessionReportStatsDto,
  })
  stats: AgentSessionReportStatsDto;
}
