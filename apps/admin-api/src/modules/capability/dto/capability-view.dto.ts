import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
  CapabilityAttestation,
  CapabilityScope,
  CapabilitySource,
} from "../entities/capability.entity";

/** N16：发布背书声明的响应形态（signer 必填，at/scope 可选）。 */
export class CapabilityAttestationDto {
  @ApiProperty({
    description: "发布背书签署人身份键（user:<id>|<username>）",
    example: "user:42|alice",
  })
  signer: string;

  @ApiPropertyOptional({
    description: "发布背书签署时间（ISO 8601）",
  })
  at?: string;

  @ApiPropertyOptional({
    description: "发布背书作用域",
  })
  scope?: string;
}

/**
 * ADR-040 / P1：Capability 的读模型（响应 DTO）。
 *
 * capability.entity.ts 的实体类没有 @ApiProperty：Swagger 直接以实体为
 * response type 时 emit 出的组件 properties 为空（check-openapi-response-schema
 * selftest 因此变红，前端会生成 Record<string, never>）。本 DTO 逐一标注
 * 实体对用户可见的全部字段，供 list/create/update 三个端点的响应引用。
 *
 * 字段类型与 Capability 实体保持一致，service 返回的实体在 TypeScript
 * 结构类型下天然兼容，无需在 service 层做转换。
 */
export class CapabilityViewDto {
  @ApiProperty({ description: "capability UUID", example: "c1f0...uuid" })
  id: string;

  @ApiProperty({
    description: "稳定标识（小写字母/数字起头的 1-128 位）",
    example: "browser",
  })
  key: string;

  @ApiProperty({
    description: "能力类型：skill | mcp | agent | provider | template",
    example: "skill",
  })
  kind: string;

  @ApiProperty({ description: "展示名", example: "Browser" })
  label: string;

  @ApiPropertyOptional({
    nullable: true,
    description: "能力说明；NULL 表示未提供",
  })
  description: string | null;

  @ApiProperty({ description: "语义化版本", example: "1.0.0" })
  version: string;

  @ApiProperty({
    type: Object,
    description: "来源：{ type: builtin | registry | git | folder, ref? }",
    example: { type: "builtin" },
  })
  source: CapabilitySource;

  @ApiProperty({
    description: "可见范围：global | project | private",
    example: "private",
  })
  visibility: string;

  @ApiProperty({
    type: Object,
    description:
      "作用域：{ mode: managed | supervised | self_service, guidance: L1 | L2 | L3 }",
    example: { mode: "supervised", guidance: "L2" },
  })
  scope: CapabilityScope;

  @ApiProperty({
    type: "object",
    additionalProperties: true,
    description: "能力声明（封闭键集合，禁止可执行字段）",
  })
  manifest: Record<string, unknown>;

  @ApiPropertyOptional({
    nullable: true,
    example: "9f2c4d1e0b7a6c58a1d3e5f708192b3c4d5e6f708192a3b4c5d6e7f8091a2b3c",
    description:
      "R38 内容指纹：sha256(stableStringify({manifest, scope, source}))，服务端派生（客户端直传 400）",
  })
  contentHash: string | null;

  @ApiProperty({ description: "是否启用", example: true })
  enabled: boolean;

  @ApiPropertyOptional({
    nullable: true,
    description: "创建人身份键（user:<id>|<username>）；NULL = 系统/迁移写入",
  })
  createdBy: string | null;

  @ApiPropertyOptional({
    nullable: true,
    description: "N16 发布者身份键；NULL = 未声明",
  })
  owner: string | null;

  @ApiPropertyOptional({
    nullable: true,
    description: "N16 部门/角色背书（非个人）；NULL = 未声明",
  })
  backer: string | null;

  @ApiPropertyOptional({
    nullable: true,
    description: "N16 钉死版本：语义化版本或 40/64 位 hex hash",
  })
  versionPin: string | null;

  @ApiPropertyOptional({
    type: CapabilityAttestationDto,
    nullable: true,
    description: "N16 发布背书声明：封闭键 {signer, at?, scope?}，signer 非空",
  })
  attestation: CapabilityAttestation | null;

  @ApiProperty({ type: Date, description: "创建时间（ISO 8601）" })
  createdAt: Date;

  @ApiProperty({ type: Date, description: "更新时间（ISO 8601）" })
  updatedAt: Date;
}

/**
 * R38 / P0-1：`GET /api/capabilities` 的分页信封。
 *
 * 形状与仓内既有列表**逐键同构**（list/items 双键、total/page/pageSize/totalPages，
 * 见 common/dto/pagination.dto 的 paginate）。双键不是新发明：CLI/SDK 读 `list`、
 * web 读 `items` 的历史分工尚未收敛（R-21 已登记），新端点跟随现状而不另立第三种。
 */
export class PaginatedCapabilityListDto {
  @ApiProperty({ type: [CapabilityViewDto] })
  list: CapabilityViewDto[];

  @ApiProperty({ type: [CapabilityViewDto] })
  items: CapabilityViewDto[];

  @ApiProperty({ description: "过滤 + 可见性收窄后的总行数" })
  total: number;

  @ApiProperty()
  page: number;

  @ApiProperty()
  pageSize: number;

  @ApiProperty()
  totalPages: number;
}
