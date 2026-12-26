import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
  IsIn,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  MaxLength,
} from "class-validator";
import {
  AGENT_SESSION_KINDS,
  type AgentSessionKind,
} from "../entities/agent-session.entity";

export class CreateAgentSessionDto {
  @ApiProperty({ enum: AGENT_SESSION_KINDS as unknown as string[] })
  @IsString()
  @IsIn(AGENT_SESSION_KINDS as unknown as string[])
  kind: AgentSessionKind;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(255)
  title?: string;

  /**
   * 会话目标/上下文（如涉及的应用、任务、执行器）。交给 Agent 作为输入。
   * 用自由对象而非强类型 DTO：不同 kind 的上下文结构差异很大，拉平会得到
   * 大量可选字段且互相矛盾。
   */
  @IsOptional()
  @IsObject()
  context?: Record<string, unknown>;

  /** 作用域约束（设计文档 03 §5.3）。不传 = 空 scope（不可操作任何资源）。 */
  @ApiPropertyOptional({ type: "object", additionalProperties: true })
  @IsOptional()
  @IsObject()
  scope?: Record<string, unknown>;
}

/** N8：POST /api/agent/sessions/:id/steer 的请求体。 */
export class AgentSteerDto {
  @ApiProperty({ description: "用户追加的 steer 正文（步边界注入下一轮模型）" })
  @IsString()
  @IsNotEmpty()
  @MaxLength(4000)
  content: string;
}
