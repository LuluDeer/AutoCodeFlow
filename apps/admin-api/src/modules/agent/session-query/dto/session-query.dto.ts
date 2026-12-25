import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { IsOptional, IsString, MaxLength } from "class-validator";

import { AGENT_STEP_ROLES } from "../../entities/agent-step.entity";

/**
 * `GET /agent/session-query/search` 的查询参数。
 *
 * 与全局搜索同款分工：DTO 只做「类型是字符串」这一层（whitelist 不剥字段），
 * 关键词必填、角色白名单、时间格式这些**业务语义**在服务层统一抛本域稳定
 * 错误码（纯中文文案），不让 class-validator 的默认英文报错先露出。
 */
export class SessionQuerySearchDto {
  @ApiPropertyOptional({ description: "检索关键词（去除首尾空白后不能为空）" })
  @IsOptional()
  @IsString()
  q?: string;

  @ApiPropertyOptional({
    enum: [...AGENT_STEP_ROLES],
    description: "按消息角色过滤：系统 / 用户 / 助手 / 工具",
  })
  @IsOptional()
  @IsString()
  role?: string;

  @ApiPropertyOptional({ description: "按工具名过滤（精确匹配）" })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  tool?: string;

  @ApiPropertyOptional({ description: "起始时间（含边界，标准时间格式）" })
  @IsOptional()
  @IsString()
  from?: string;

  @ApiPropertyOptional({ description: "截止时间（含边界，标准时间格式）" })
  @IsOptional()
  @IsString()
  to?: string;

  @ApiPropertyOptional({ description: "分页游标（上一页原样返回的不透明串）" })
  @IsOptional()
  @IsString()
  cursor?: string;

  @ApiPropertyOptional({ description: "每页条数（1 到 100，缺省 20）" })
  @IsOptional()
  @IsString()
  limit?: string;
}

/** 单条命中。 */
export class SessionQueryItemDto {
  @ApiProperty({ description: "所属会话编号" })
  sessionId: string;

  @ApiProperty({ description: "会话内步骤序号" })
  seq: number;

  @ApiProperty({ description: "消息角色" })
  role: string;

  @ApiPropertyOptional({
    nullable: true,
    description: "工具名（无工具调用时为空）",
  })
  toolName: string | null;

  @ApiProperty({ description: "命中片段（命中词以双方括号标出，纯文本）" })
  snippet: string;

  @ApiProperty({ description: "步骤创建时间" })
  createdAt: Date;
}

/** `GET /agent/session-query/search` 的响应。 */
export class SessionQueryResultDto {
  @ApiProperty({ type: [SessionQueryItemDto] })
  items: SessionQueryItemDto[];

  @ApiPropertyOptional({
    nullable: true,
    description: "下一页游标；没有更多时为 null",
  })
  nextCursor: string | null;

  @ApiPropertyOptional({ description: "命中总数（仅首页返回）" })
  total?: number;
}

/** `POST /agent/session-query/sessions/:id/sync` 的响应。 */
export class SessionQuerySyncResultDto {
  @ApiProperty({ description: "被重建的会话编号" })
  sessionId: string;

  @ApiProperty({ description: "本次写入的检索文档条数" })
  indexed: number;

  @ApiProperty({ description: "没有正文而跳过的步骤条数" })
  skipped: number;
}
