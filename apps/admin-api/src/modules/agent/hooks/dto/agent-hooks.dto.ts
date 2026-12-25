import { ApiProperty, ApiPropertyOptional, PartialType } from "@nestjs/swagger";
import { Type } from "class-transformer";
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from "class-validator";

import {
  HOOK_EVENTS,
  HOOK_HANDLER_TYPES,
  HOOK_ON_ERROR_POLICIES,
  type HookEvent,
} from "../hook.util";

/** `POST /agent/hooks` 的请求体。 */
export class CreateAgentHookDto {
  @ApiProperty({ description: "钩子名称（≤200 字）" })
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  name: string;

  @ApiProperty({ enum: HOOK_EVENTS, description: "生命周期事件" })
  @IsIn(HOOK_EVENTS)
  event: HookEvent;

  @ApiPropertyOptional({
    nullable: true,
    description: "可选 matcher 正则；空串或 null 表示匹配全部",
  })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  matcher?: string | null;

  @ApiProperty({ enum: HOOK_HANDLER_TYPES, description: "handler 类型" })
  @IsIn(HOOK_HANDLER_TYPES)
  handlerType: "command" | "webhook";

  @ApiProperty({ description: "command 命令行或 webhook URL（≤8192 字）" })
  @IsString()
  @IsNotEmpty()
  @MaxLength(8192)
  handler: string;

  @ApiPropertyOptional({ description: "单条钩子超时毫秒，默认 5000" })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(600000)
  timeoutMs?: number;

  @ApiPropertyOptional({
    enum: HOOK_ON_ERROR_POLICIES,
    description: "超时 / 执行失败时的兜底裁决，默认 allow",
  })
  @IsOptional()
  @IsIn(HOOK_ON_ERROR_POLICIES)
  onError?: "allow" | "deny";

  @ApiPropertyOptional({ description: "是否启用，默认 true" })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @ApiPropertyOptional({ description: "优先级（数值越大越先执行），默认 0" })
  @IsOptional()
  @IsInt()
  @Min(-1000000)
  @Max(1000000)
  priority?: number;
}

/** `PATCH /agent/hooks/:id` 的请求体（全部字段可选）。 */
export class UpdateAgentHookDto extends PartialType(CreateAgentHookDto) {}

/** `POST /agent/hooks/test` 的请求体：试跑匹配并返回聚合。 */
export class TestAgentHooksDto {
  @ApiProperty({ enum: HOOK_EVENTS, description: "要试跑的事件" })
  @IsIn(HOOK_EVENTS)
  event: HookEvent;

  @ApiPropertyOptional({ description: "可选 sessionId 上下文" })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  sessionId?: string;

  @ApiPropertyOptional({ description: "可选 toolName 上下文" })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  toolName?: string;

  @ApiPropertyOptional({ description: "可选 input 上下文" })
  @IsOptional()
  @IsObject()
  input?: Record<string, unknown>;

  @ApiPropertyOptional({ description: "可选 ctx 对象（与上面字段同义）" })
  @IsOptional()
  @IsObject()
  ctx?: Record<string, unknown>;
}

/** `GET /agent/hooks/runs` 的查询参数。 */
export class ListAgentHookRunsQueryDto {
  @ApiPropertyOptional({ description: "最多返回条数（1..200，默认 50）" })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number;

  @ApiPropertyOptional({ description: "按 sessionId 过滤执行账本" })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  session?: string;
}
