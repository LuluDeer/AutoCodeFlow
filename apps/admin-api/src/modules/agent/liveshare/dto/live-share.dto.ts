import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import { IsInt, IsOptional, Max, Min } from "class-validator";

import { IsUuidShape } from "../../../../common/decorators/is-uuid-shape.decorator";
import {
  LIVE_SHARE_MESSAGE_LIMIT_DEFAULT,
  LIVE_SHARE_MESSAGE_LIMIT_MAX,
  LIVE_SHARE_MESSAGE_LIMIT_MIN,
  LIVE_SHARE_TTL_DEFAULT_HOURS,
  LIVE_SHARE_TTL_MAX_HOURS,
  LIVE_SHARE_TTL_MIN_HOURS,
} from "../live-share.util";

/** `POST /agent/session-shares`：为一条会话创建只读分享链接。 */
export class CreateSessionShareDto {
  @ApiProperty({ format: "uuid", description: "要分享的会话编号" })
  @IsUuidShape()
  sessionId: string;

  @ApiPropertyOptional({
    minimum: LIVE_SHARE_TTL_MIN_HOURS,
    maximum: LIVE_SHARE_TTL_MAX_HOURS,
    default: LIVE_SHARE_TTL_DEFAULT_HOURS,
    description: "有效期小时数（1 到 720，缺省 24）",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(LIVE_SHARE_TTL_MIN_HOURS)
  @Max(LIVE_SHARE_TTL_MAX_HOURS)
  ttlHours?: number;

  @ApiPropertyOptional({
    minimum: LIVE_SHARE_MESSAGE_LIMIT_MIN,
    maximum: LIVE_SHARE_MESSAGE_LIMIT_MAX,
    default: LIVE_SHARE_MESSAGE_LIMIT_DEFAULT,
    description: "整条分享最多可见的最近消息条数（1 到 1000，缺省 100）",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(LIVE_SHARE_MESSAGE_LIMIT_MIN)
  @Max(LIVE_SHARE_MESSAGE_LIMIT_MAX)
  messageLimit?: number;
}

/** `GET /agent/session-shares?sessionId=`：按会话列出分享（不含摘要）。 */
export class ListSessionSharesQueryDto {
  @ApiProperty({ format: "uuid", description: "会话编号" })
  @IsUuidShape()
  sessionId: string;
}

/** 分享管理视图：绝不含 shareHash 与明文分享码。 */
export class AgentSessionShareViewDto {
  @ApiProperty({ format: "uuid" })
  id: string;

  @ApiProperty({ format: "uuid" })
  sessionId: string;

  @ApiProperty({ description: "分享档位，当前只有 view" })
  tier: string;

  @ApiProperty()
  expiresAt: Date;

  @ApiPropertyOptional({ nullable: true })
  revokedAt: Date | null;

  @ApiPropertyOptional({ nullable: true })
  createdBy: string | null;

  @ApiProperty()
  messageLimit: number;

  @ApiProperty()
  accessCount: number;

  @ApiProperty()
  createdAt: Date;
}

/** 创建响应：明文分享码只在这一次返回。 */
export class CreateSessionShareResponseDto {
  @ApiProperty({ format: "uuid" })
  id: string;

  @ApiProperty({ description: "一次性返回的明文分享码（64 位小写十六进制）" })
  token: string;

  @ApiProperty()
  expiresAt: Date;
}

/** 公开只读端的单步投影：只有这四个字段。 */
export class SharedStepDto {
  @ApiProperty()
  seq: number;

  @ApiProperty()
  role: string;

  @ApiPropertyOptional({ nullable: true })
  content: string | null;

  @ApiProperty()
  createdAt: Date;
}

/** `GET /agent/session-share/:token` 的查询参数。 */
export class ReadSharedQueryDto {
  @ApiPropertyOptional({
    minimum: 1,
    description: "本页最多返回的消息条数（不超过分享的可见窗口）",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  limit?: number;

  @ApiPropertyOptional({
    minimum: 1,
    description: "只返回 seq 小于该值的更早消息（向前翻页游标）",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  beforeSeq?: number;
}

/** 公开只读端响应。 */
export class ReadSharedResponseDto {
  @ApiProperty({ format: "uuid" })
  sessionId: string;

  @ApiPropertyOptional({ nullable: true })
  title: string | null;

  @ApiProperty()
  createdAt: Date;

  @ApiProperty({ type: [SharedStepDto] })
  steps: SharedStepDto[];

  @ApiPropertyOptional({ nullable: true })
  nextBeforeSeq: number | null;
}
