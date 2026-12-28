import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import { IsInt, IsOptional, IsUUID, Max, Min } from "class-validator";

import { PageQueryDto } from "../../../common/dto/pagination.dto";

/** 分享有效期天数下限 / 上限 / 缺省值（与迁移 CHECK 约束一致）。 */
export const KB_SHARE_TTL_MIN_DAYS = 1;
export const KB_SHARE_TTL_MAX_DAYS = 90;
export const KB_SHARE_TTL_DEFAULT_DAYS = 7;

/** 分享链接对外状态（由 revokedAt / expiresAt 推导，不落库）。 */
export const KB_SHARE_STATUSES = ["active", "expired", "revoked"] as const;
export type KbShareStatus = (typeof KB_SHARE_STATUSES)[number];

/** `POST /api/kb-shares`：为知识库文档创建不可变快照分享链接。 */
export class CreateKbShareDto {
  @ApiProperty({
    format: "uuid",
    description: "知识库文档 id（文档属主或管理员可创建）",
  })
  @IsUUID()
  docId: string;

  @ApiPropertyOptional({
    minimum: KB_SHARE_TTL_MIN_DAYS,
    maximum: KB_SHARE_TTL_MAX_DAYS,
    default: KB_SHARE_TTL_DEFAULT_DAYS,
    description: "有效期天数（1..90，缺省 7）",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(KB_SHARE_TTL_MIN_DAYS)
  @Max(KB_SHARE_TTL_MAX_DAYS)
  ttlDays?: number;
}

/** `GET /api/kb-shares`：分页列表（非管理员仅本人创建的链接）。 */
export class ListKbSharesQueryDto extends PageQueryDto {
  @ApiPropertyOptional({
    format: "uuid",
    description: "按源文档 id 过滤",
  })
  @IsOptional()
  @IsUUID()
  docId?: string;
}

/** `PATCH /api/kb-shares/:id/ttl`：延长/调整分享有效期。 */
export class UpdateKbShareTtlDto {
  @ApiProperty({
    minimum: KB_SHARE_TTL_MIN_DAYS,
    maximum: KB_SHARE_TTL_MAX_DAYS,
    description:
      "新的有效期天数（1..90），expiresAt = min(now + ttlDays, createdAt + 90d)",
  })
  @Type(() => Number)
  @IsInt()
  @Min(KB_SHARE_TTL_MIN_DAYS)
  @Max(KB_SHARE_TTL_MAX_DAYS)
  ttlDays: number;
}

/** 分享链接管理视图（不含 tokenHash / 明文 token）。 */
export class KbShareViewDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  docId: string;

  @ApiProperty({ description: "创建时冻结的文档标题快照" })
  titleSnapshot: string;

  @ApiProperty()
  ttlDays: number;

  @ApiProperty()
  expiresAt: Date;

  @ApiPropertyOptional({ nullable: true })
  revokedAt: Date | null;

  @ApiProperty({ enum: [...KB_SHARE_STATUSES] })
  status: KbShareStatus;

  @ApiPropertyOptional({ nullable: true })
  createdByUserId: string | null;

  @ApiProperty()
  createdAt: Date;

  @ApiProperty()
  updatedAt: Date;
}

/** 创建响应：明文 token 与完整公开 URL 仅此一次返回。 */
export class KbShareCreateResponseDto {
  @ApiProperty({ type: KbShareViewDto })
  link: KbShareViewDto;

  @ApiProperty({ description: "一次性返回的明文 token（64 位小写十六进制）" })
  token: string;

  @ApiProperty({ description: "完整公开访问 URL（无需 JWT）" })
  url: string;
}

/** 分页列表响应。 */
export class KbShareListDto {
  @ApiProperty({ type: [KbShareViewDto] })
  items: KbShareViewDto[];

  @ApiProperty()
  total: number;

  @ApiProperty()
  page: number;

  @ApiProperty()
  pageSize: number;

  @ApiProperty()
  totalPages: number;
}

/** 公开读响应：只返回不可变快照，不暴露 docId / 审计信息。 */
export class KbSharePublicReadDto {
  @ApiProperty({ description: "标题快照" })
  title: string;

  @ApiProperty({ description: "正文快照" })
  content: string;

  @ApiProperty()
  expiresAt: Date;
}

/** 供 service 内部与 DTO 层共用的 TTL 合法性校验。 */
export function isValidTtlDays(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= KB_SHARE_TTL_MIN_DAYS &&
    value <= KB_SHARE_TTL_MAX_DAYS
  );
}
