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
  HOOK_DECISIONS,
  HOOK_EVENTS,
  HOOK_HANDLER_TYPES,
  HOOK_ON_ERROR_POLICIES,
  HOOK_RUN_STATUSES,
  type HookDecision,
  type HookEvent,
  type HookRunStatus,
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

  @ApiPropertyOptional({
    description: "可选指定单个钩子 ID 进行试跑（支持试跑尚未启用的草稿钩子）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  hookId?: string;
}

/** 单条钩子试跑/执行结果 DTO（Swagger 响应模型）。 */
export class HookRunResultDto {
  @ApiProperty({ description: "钩子 ID" })
  hookId: string;

  @ApiProperty({ description: "钩子名称" })
  hookName: string;

  @ApiProperty({ enum: HOOK_EVENTS, description: "生命周期事件" })
  event: HookEvent;

  @ApiProperty({ enum: HOOK_DECISIONS, description: "单条裁决结果" })
  decision: HookDecision;

  @ApiProperty({ enum: HOOK_RUN_STATUSES, description: "执行状态" })
  status: HookRunStatus;

  @ApiProperty({ description: "执行耗时（毫秒）" })
  durationMs: number;

  @ApiPropertyOptional({ nullable: true, description: "失败或超时原因" })
  error: string | null;

  @ApiPropertyOptional({ description: "钩子返回的附加说明上下文" })
  additionalContext?: string;

  @ApiPropertyOptional({
    type: Object,
    description: "钩子建议的输入修订（运行时收紧门面不会直接覆写已审参数）",
  })
  updatedInput?: Record<string, unknown>;
}

/** `POST /agent/hooks/test` 的响应体（Swagger 响应模型）。 */
export class TestAgentHooksResponseDto {
  @ApiProperty({
    enum: HOOK_DECISIONS,
    description: "聚合裁决结果（deny > ask > allow）",
  })
  decision: HookDecision;

  @ApiPropertyOptional({ description: "拼接后的附加说明上下文" })
  additionalContext?: string;

  @ApiPropertyOptional({
    type: Object,
    description: "合并后的 updatedInput（仅预览）",
  })
  updatedInput?: Record<string, unknown>;

  @ApiProperty({
    type: [HookRunResultDto],
    description: "逐条命中钩子的执行明细",
  })
  results: HookRunResultDto[];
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

  @ApiPropertyOptional({ description: "按 hookId 过滤执行账本" })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  hookId?: string;

  @ApiPropertyOptional({
    enum: HOOK_EVENTS,
    description: "按生命周期事件过滤执行账本",
  })
  @IsOptional()
  @IsIn(HOOK_EVENTS)
  event?: HookEvent;
}

/** `GET /agent/hooks/runs` 的单条执行历史响应 DTO（Swagger 响应模型）。 */
export class AgentHookRunResponseDto {
  @ApiProperty({ description: "执行记录 ID" })
  id: string;

  @ApiProperty({ description: "关联的钩子配置 ID" })
  hookId: string;

  @ApiProperty({ enum: HOOK_EVENTS, description: "生命周期事件" })
  event: HookEvent;

  @ApiPropertyOptional({
    enum: HOOK_DECISIONS,
    nullable: true,
    description: "裁决结果",
  })
  decision: HookDecision | null;

  @ApiProperty({ enum: HOOK_RUN_STATUSES, description: "执行状态" })
  status: HookRunStatus;

  @ApiProperty({ description: "执行耗时（毫秒）" })
  durationMs: number;

  @ApiPropertyOptional({ nullable: true, description: "错误信息" })
  error: string | null;

  @ApiPropertyOptional({ nullable: true, description: "关联的 Agent 会话 ID" })
  sessionId: string | null;

  @ApiProperty({ description: "记录创建时间" })
  createdAt: Date;
}
