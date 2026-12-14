import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import {
  IsIn,
  IsInt,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Min,
} from "class-validator";

import { CHECKPOINT_KINDS } from "../../entities/agent-checkpoint.entity";

/**
 * P4-B 检查点 HTTP DTO（`ADMIN` 写面）。
 *
 * `runId` 按 DDL 列名指向 `agent_run.id`，不是 `orchestration_run.id`。
 * `fencingToken` 用字符串承载 PG bigint，避免超过 Number.MAX_SAFE_INTEGER
 * 后静默丢精度（与 employee/lease 的口径一致）。
 */
export class CommitCheckpointDto {
  @ApiProperty({ format: "uuid", description: "agent_run ID（DDL 列 run_id）" })
  @IsUUID()
  runId: string;

  @ApiPropertyOptional({
    format: "uuid",
    description: "节点实例 ID；HTTP 面由路径 :id 注入，可省略",
  })
  @IsOptional()
  @IsUUID()
  nodeRunId?: string;

  @ApiProperty({ description: "尝试序号（>=1）", minimum: 1 })
  @IsInt()
  @Min(1)
  attempt: number;

  @ApiProperty({
    description: "检查点序号（>=1，必须严格大于已提交最大 seq）",
    minimum: 1,
  })
  @IsInt()
  @Min(1)
  seq: number;

  @ApiProperty({
    description: "检查点时机（ADR-049 五类闭集）",
    enum: [...CHECKPOINT_KINDS],
  })
  @IsIn([...CHECKPOINT_KINDS])
  kind: (typeof CHECKPOINT_KINDS)[number];

  @ApiProperty({ description: "恢复游标（JSON 对象，不接收数组/标量）" })
  @IsObject()
  cursor: Record<string, unknown>;

  @ApiPropertyOptional({ description: "agent_events 事件游标", minimum: 1 })
  @IsOptional()
  @IsInt()
  @Min(1)
  eventSeq?: number;

  @ApiPropertyOptional({
    description: "租约 fencing token（正整数十进制字符串）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(32)
  fencingToken?: string;

  @ApiPropertyOptional({
    description: "本检查点冻结的预算预留（RU，最多 4 位小数）",
  })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 4 })
  @Min(0)
  budgetReservedRu?: number;

  @ApiPropertyOptional({
    description: "跨 run trace ID；缺省从 orchestration_run 读取",
    maxLength: 128,
  })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  traceId?: string;
}

/** 只读最近一次已提交检查点。 */
export class LatestCheckpointQueryDto {
  @ApiProperty({ description: "尝试序号（>=1）", minimum: 1 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  attempt: number;
}
