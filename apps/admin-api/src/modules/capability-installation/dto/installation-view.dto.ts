import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

/**
 * R38 / P0-4：安装行的读模型（安装 / 列表 / 我的安装三个端点共用）。
 *
 * 与实体字段的差别只有一处：`latestVersion` 与 `updateAvailable` 是**派生**值
 * （来自注册表当前行 + `source-policy.canAutoUpdate`），前端只负责呈现三态，不自己
 * 判"有没有更新"——前端判一次、后端判一次，两边必然漂移。
 */
export class CapabilityInstallationViewDto {
  @ApiProperty({ description: "安装行标识" })
  id: string;

  @ApiProperty({ description: "被安装能力的标识" })
  capabilityId: string;

  @ApiProperty({ description: "能力稳定标识（key）", example: "browser" })
  capabilityKey: string;

  @ApiProperty({ description: "能力展示名", example: "Browser" })
  capabilityLabel: string;

  @ApiProperty({
    description: "能力类型：skill | mcp | agent | provider | template",
  })
  capabilityKind: string;

  @ApiProperty({
    type: "object",
    additionalProperties: true,
    description: "能力来源（{ type, ref? }，八源闭包）",
    example: { type: "builtin" },
  })
  capabilitySource: { type: string; ref?: string };

  @ApiProperty({
    description: "安装当时那一份声明的版本快照",
    example: "1.0.0",
  })
  version: string;

  @ApiPropertyOptional({
    nullable: true,
    description:
      "安装当时那一份声明的内容指纹；NULL = 该行安装时没有指纹（历史行/种子行）",
  })
  contentHash: string | null;

  @ApiProperty({
    description:
      "安装作用域：user（个人）| project（项目）| employee（数字员工）",
    example: "user",
  })
  scopeType: string;

  @ApiProperty({
    description: "作用域标识：user 为用户标识，project / employee 为目标标识",
  })
  scopeId: string;

  @ApiProperty({ description: "安装人身份键（user:标识|用户名）" })
  installedBy: string;

  @ApiProperty({ type: Date, description: "安装时间（ISO 8601）" })
  installedAt: Date;

  @ApiProperty({
    description: "安装是否生效（与注册表治理位 enabled 不是同一个东西）",
  })
  enabled: boolean;

  @ApiPropertyOptional({
    type: Date,
    nullable: true,
    description: "卸载时间；为空表示在装",
  })
  uninstalledAt: Date | null;

  @ApiProperty({
    description: "注册表当前版本（版本历史未落地前，最新即可安装的版本）",
    example: "1.1.0",
  })
  latestVersion: string;

  @ApiProperty({
    description:
      "是否有更新：安装版本与当前版本不同、且来源支持自动更新（服务端判定，前端不重算）",
    example: false,
  })
  updateAvailable: boolean;

  @ApiPropertyOptional({
    type: "object",
    additionalProperties: true,
    description: "当前生效的配置/参数快照（敏感键已脱敏）",
  })
  configSnapshot?: Record<string, unknown>;
}

/** `GET /api/installations` 与 `GET /api/me/installations` 的分页信封（与既有列表同形）。 */
export class PaginatedInstallationListDto {
  @ApiProperty({ type: [CapabilityInstallationViewDto] })
  list: CapabilityInstallationViewDto[];

  @ApiProperty({ type: [CapabilityInstallationViewDto] })
  items: CapabilityInstallationViewDto[];

  @ApiProperty({ description: "过滤后的总行数（只算在装行）" })
  total: number;

  @ApiProperty()
  page: number;

  @ApiProperty()
  pageSize: number;

  @ApiProperty()
  totalPages: number;
}
