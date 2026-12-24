import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { IsNotEmpty, IsOptional, IsString, MaxLength } from "class-validator";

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
