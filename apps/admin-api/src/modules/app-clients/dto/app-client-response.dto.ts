import { ApiProperty } from "@nestjs/swagger";

/**
 * 接入客户端的**响应**契约。
 *
 * 明文 `client_secret` 只在创建响应里出现**一次**（`plaintext-once` 纪律，
 * 与 `ApiKeyCreateResponseDto` 同款）；其余所有读面只见 `secretPrefix`（8 字符）。
 * `secretHash` **永不出现在任何 DTO 里**——它连字段都不存在，就不会被误加进
 * controller 的返回。
 */

/** 接入客户端视图（脱敏读面）。 */
export class AppClientViewDto {
  @ApiProperty({ description: "uuid 主键" })
  id: string;

  @ApiProperty({ description: "名称（全局限唯一）" })
  name: string;

  @ApiProperty({ description: "对外 client_id（公开标识，非密钥）" })
  clientId: string;

  @ApiProperty({
    description:
      "client_secret 明文的前 8 字符（'acfcs_' + 3 hex）——创建之后不再返回完整值",
  })
  secretPrefix: string;

  @ApiProperty({
    type: [String],
    description: "精确回调白名单（https 绝对地址，逐字符匹配）",
  })
  redirectUris: string[];

  @ApiProperty({ description: "归属人（平台用户 id）" })
  ownerUserId: number;

  @ApiProperty({
    enum: ["active", "revoked"],
    description: "active 可用；revoked 为终态，撤销后一切入口立即拒绝",
  })
  status: string;

  @ApiProperty({
    nullable: true,
    description: "创建者（管理员代注册时与 owner 不同）",
  })
  createdBy: number | null;

  @ApiProperty({
    nullable: true,
    description: "有值 = 已撤销（终态，不提供恢复）",
  })
  revokedAt: Date | null;

  @ApiProperty()
  createdAt: Date;

  @ApiProperty()
  updatedAt: Date;
}

/**
 * POST /api/app-clients 响应：视图字段**扁平展开** + 一次性 `secret`。
 *
 * 与 `ApiKeyCreateResponseDto` 同一形态（不是 `{appClient, secret}` 嵌套）——
 * 前端与 CLI 的解析口径一致，不因域不同而分叉。
 */
export class AppClientCreateResponseDto extends AppClientViewDto {
  @ApiProperty({
    description:
      "明文 client_secret（'acfcs_<64 hex>'）仅此一次；服务端只存 sha256 哈希，丢失只能重新注册",
  })
  secret: string;
}

/**
 * 列表分页信封。
 *
 * 形状对齐 `common/dto/pagination.dto.ts` 的 `paginate()`：既有的六个键
 * （`list`/`items` 双键 + total/page/pageSize/totalPages）逐字一致，不因为
 * 新域而换一套分页契约。
 */
export class AppClientPageDto {
  @ApiProperty({
    type: [AppClientViewDto],
    description: "分页行（items 的 legacy 别名）",
  })
  list: AppClientViewDto[];

  @ApiProperty({ type: [AppClientViewDto], description: "分页行" })
  items: AppClientViewDto[];

  @ApiProperty({ description: "匹配总行数" })
  total: number;

  @ApiProperty({ description: "当前页（从 1 开始）" })
  page: number;

  @ApiProperty({ description: "每页条数（1..100）" })
  pageSize: number;

  @ApiProperty({ description: "总页数" })
  totalPages: number;
}

/** POST /api/app-clients/:id/revoke 回执（与 api-keys 撤销回执同形）。 */
export class AppClientRevokeResponseDto {
  @ApiProperty({ enum: [true] })
  success: true;

  @ApiProperty({ type: AppClientViewDto })
  appClient: AppClientViewDto;
}
