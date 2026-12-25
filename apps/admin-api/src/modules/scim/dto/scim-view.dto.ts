import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

/** 管理面令牌视图（不含 tokenHash / 明文）。 */
export class ScimTokenViewDto {
  @ApiProperty({ description: "令牌 ID" })
  id: string;

  @ApiProperty({ description: "令牌名称" })
  name: string;

  @ApiProperty({ description: "可见前缀" })
  prefix: string;

  @ApiProperty({ description: "是否启用" })
  enabled: boolean;

  @ApiPropertyOptional({ description: "最近使用时间" })
  lastUsedAt: Date | null;

  @ApiProperty({ description: "创建者用户 ID" })
  createdByUserId: string;

  @ApiProperty({ description: "创建时间" })
  createdAt: Date;

  @ApiProperty({ description: "更新时间" })
  updatedAt: Date;
}

/** 创建响应：明文 token 只在此处出现一次。 */
export class ScimTokenCreatedDto extends ScimTokenViewDto {
  @ApiProperty({ description: "一次性明文令牌（仅本次响应可见，请立即保存）" })
  token: string;
}
