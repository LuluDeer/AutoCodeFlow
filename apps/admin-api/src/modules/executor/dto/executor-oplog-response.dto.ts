import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

export type ExecutorOplogErrorCode =
  "OFFLINE" | "PULL_ONLY" | "UNREACHABLE" | "UNAUTHORIZED" | "INVALID_RESPONSE";

/** Wave 41 Slice F (F-1): GET /executors/:id/oplog 响应 DTO。 */
export class ExecutorOplogResponseDto {
  @ApiProperty({ description: "是否成功从执行器拉取到运维日志" })
  ok: boolean;

  @ApiProperty({
    type: [String],
    description: "最新 N 行脱敏后的执行器进程/运维日志",
  })
  lines: string[];

  @ApiProperty({ description: "执行器内存环形缓冲区当前缓存的总行数" })
  totalBuffered: number;

  @ApiProperty({
    nullable: true,
    description: "执行器当前配置的日志保留天数（未上报时为 null）",
  })
  logRetentionDays: number | null;

  @ApiProperty({
    nullable: true,
    description:
      "执行器本地仍保留的最早日志时间戳（ISO-8601；无文件/未上报为 null）",
  })
  oldestLogAt: string | null;

  @ApiProperty({ description: "本次快照采集时间戳（ISO-8601）" })
  collectedAt: string;

  @ApiProperty({ description: "是否命中 admin-api 30s 内存缓存" })
  cached: boolean;

  @ApiPropertyOptional({
    enum: [
      "OFFLINE",
      "PULL_ONLY",
      "UNREACHABLE",
      "UNAUTHORIZED",
      "INVALID_RESPONSE",
    ],
    description:
      "ok=false 时的结构化原因码（离线 / pull-only / 不可达 / 认证失败）",
  })
  errorCode?: ExecutorOplogErrorCode;

  @ApiPropertyOptional({
    description: "ok=false 时的可读提示文案（不回显底层 axios 细节）",
  })
  errorMessage?: string;
}
