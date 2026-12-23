import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

/**
 * 「我的授权」读模型（`GET /api/me/authorizations`）。
 *
 * 不含任何令牌列：授权行里的哈希与到期时刻都是 `select: false`，这个 DTO 只是
 * 把"我授权了谁、给了什么范围、还在不在"摊开。
 */
export class AppAuthorizationViewDto {
  @ApiProperty({ description: "授权行标识（撤销时用它）" })
  id: string;

  @ApiProperty({ description: "接入客户端名称" })
  appName: string;

  @ApiProperty({ description: "接入客户端公开标识" })
  clientId: string;

  @ApiProperty({
    type: [String],
    description: "我同意过的范围词表（中文标签由前端用同一份词表渲染）",
    example: ["task:read", "execution:read"],
  })
  scopes: string[];

  @ApiProperty({ type: Date, description: "同意时间（再次同意会刷新）" })
  grantedAt: Date;

  @ApiPropertyOptional({
    type: Date,
    nullable: true,
    description: "最近一次签发令牌的时刻；为空表示同意后还没换过令牌",
  })
  lastUsedAt: Date | null;

  @ApiPropertyOptional({
    type: Date,
    nullable: true,
    description: "撤销时间；非空即已撤销（终态，不可恢复）",
  })
  revokedAt: Date | null;
}

/** 分页信封（与既有列表同形：`list`/`items` 双键）。 */
export class PaginatedAppAuthorizationListDto {
  @ApiProperty({ type: [AppAuthorizationViewDto] })
  list: AppAuthorizationViewDto[];

  @ApiProperty({ type: [AppAuthorizationViewDto] })
  items: AppAuthorizationViewDto[];

  @ApiProperty({ description: "总行数" })
  total: number;

  @ApiProperty()
  page: number;

  @ApiProperty()
  pageSize: number;

  @ApiProperty()
  totalPages: number;
}
