import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from "class-validator";

/**
 * W3-3：派生子代理（spawn）请求体。
 *
 * 父会话由路由/工具上下文给出，不在 body 里接受——避免调用方伪造父会话归属。
 */
export class SpawnSubagentDto {
  @ApiProperty({ description: "交给子代理执行的任务指令（1..4000 字）" })
  @IsString()
  @IsNotEmpty()
  @MaxLength(4000)
  task!: string;

  @ApiPropertyOptional({ description: "子会话标题/标签（可选，1..128 字）" })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  label?: string;
}

/** 向在管子代理追加一条指令。 */
export class SubagentMessageDto {
  @ApiProperty({ description: "发给子代理的消息正文（1..4000 字）" })
  @IsString()
  @IsNotEmpty()
  @MaxLength(4000)
  message!: string;
}

/** Wave 18：等待子代理（wait / wait_all）请求体。 */
export class SubagentWaitDto {
  @ApiPropertyOptional({
    description: "最长等待毫秒数（默认 30000，最大 120000）",
    minimum: 1000,
    maximum: 120000,
  })
  @IsOptional()
  @IsInt()
  @Min(1000)
  @Max(120000)
  timeoutMs?: number;
}

/** Wave 18：GET agent/subagent-policy 响应。 */
export class SubagentPolicyDto {
  @ApiProperty({ description: "同一父会话的非终态子代理并发上限" })
  maxConcurrent: number;

  @ApiProperty({ description: "子代理默认超时（毫秒）" })
  timeoutMs: number;
}
