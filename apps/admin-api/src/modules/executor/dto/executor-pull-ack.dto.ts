import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

/**
 * W38-3（r73 P0-1 中台半边）：`POST /api/executors/pull/ack` 的请求体文档 DTO。
 *
 * 与 ExecutorPullDto 同口径：本类**仅用于 openapi schema 生成**——控制器
 * `@Body()` 用内联类型（metatype = Object，全局 ValidationPipe 的 whitelist
 * 不生效），必需字段的形态由 `ExecutorPullService.ackPullClaim` 手工校验。
 * 这样执行器以后多带字段不会因 `forbidNonWhitelisted` 被 400 掉。
 */
export class ExecutorPullAckDto {
  @ApiProperty({
    example: "http://10.0.0.5:9100",
    description: "执行器注册地址（与 pull/heartbeat 同一身份键）",
  })
  address: string;

  @ApiProperty({
    example: "0e4a3a1e-6f4a-4a5f-9d0f-0b8f2f9e5a11",
    description: "本次领取的 executionId（pull 响应 task.executionId）",
  })
  executionId: string;

  @ApiProperty({
    example: 0,
    description:
      "领取世代：与 pull 载荷里的 attemptSeq 一致，且等于执行行当前 attemptSeq",
  })
  attemptSeq: number;

  @ApiProperty({
    example: 1766800000000,
    description: "执行器本地账本记下的领取时刻（epoch 毫秒）",
  })
  claimedAt: number;

  @ApiPropertyOptional({
    description: "稳定设备指纹（可选；与 pull 同一身份消歧字段）",
  })
  deviceFingerprint?: string | null;

  @ApiPropertyOptional({
    description: "执行器自报的行 id（可选；与 pull 同一歧义态候选提示）",
  })
  executorId?: string | null;
}

/** ack 响应：幂等重放返回 changed=false（HTTP 仍为 200）。 */
export class ExecutorPullAckResponseDto {
  @ApiProperty({ example: true })
  success: boolean;

  @ApiProperty()
  executionId: string;

  @ApiProperty({ description: "本次回执的尝试世代" })
  attemptSeq: number;

  @ApiProperty({
    description:
      "true = 本次真的写了回执；false = 同一世代已 ack（幂等重放，affected=0）",
  })
  changed: boolean;
}
