import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

/**
 * 批量操作逐项结果（W4-10）。
 *
 * 批量接口不做「一错全败」：逐项给出成功 / 失败与原因；失败项的 `errorCode`
 * 供前端精确展示与重试，`message` 为面向用户的中文说明。
 */
export class BulkItemResultDto {
  @ApiProperty({ description: "条目标识（工作项 / 通知 / 委派单 id）" })
  id: string;

  @ApiProperty({ description: "该项是否处理成功" })
  ok: boolean;

  @ApiPropertyOptional({ description: "失败错误码（成功时缺省）" })
  errorCode?: string;

  @ApiPropertyOptional({ description: "面向用户的中文失败原因" })
  message?: string;
}

/** 批量操作汇总结果信封。 */
export class BulkRunResultDto {
  @ApiProperty({ description: "去重后的请求条目总数" })
  total: number;

  @ApiProperty({ description: "成功条数" })
  succeeded: number;

  @ApiProperty({ description: "失败条数" })
  failed: number;

  @ApiProperty({ description: "是否为预览模式（dryRun 不写库）" })
  dryRun: boolean;

  @ApiProperty({
    type: [BulkItemResultDto],
    description: "逐项结果，顺序与入参一致",
  })
  results: BulkItemResultDto[];
}
