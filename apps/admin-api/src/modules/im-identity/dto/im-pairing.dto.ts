import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import {
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from "class-validator";
import {
  PROJECT_ROLES,
  type ProjectRole,
} from "../../project/entities/project-member.entity";
import type { ImIdentityPlatform } from "../entities/im-identity.entity";
import {
  IM_PAIRING_PLATFORMS,
  IM_PAIRING_STATUSES,
  type ImPairingPlatform,
  type ImPairingStatus,
} from "../entities/im-pairing-request.entity";
// 值导入：Swagger 反射依赖运行时类引用，防止 OpenAPI 退化为空壳 schema。
import { ImIdentityViewDto } from "./im-identity-view.dto";

/** 配对码列表查询允许的状态过滤器。 */
export const IM_PAIRING_LIST_STATUS_FILTERS = [
  ...IM_PAIRING_STATUSES,
  "all",
] as const;
export type ImPairingListStatusFilter =
  (typeof IM_PAIRING_LIST_STATUS_FILTERS)[number];

/** 配对列表分页默认与上限条数。 */
export const IM_PAIRING_LIST_DEFAULT_LIMIT = 50;
export const IM_PAIRING_LIST_MAX_LIMIT = 200;

/** 签发/复用 IM 发送方配对码入参。 */
export class IssueImPairingDto {
  @ApiProperty({
    enum: IM_PAIRING_PLATFORMS,
    example: IM_PAIRING_PLATFORMS[0],
    description: "IM 平台标识（feishu / wecom / dingtalk / slack）",
  })
  @IsString()
  @IsIn([...IM_PAIRING_PLATFORMS])
  platform: ImPairingPlatform;

  @ApiProperty({
    minLength: 1,
    maxLength: 128,
    example: "ou_a1b2c3d4e5",
    description: "外部 IM 发送方 ID",
  })
  @IsString()
  @IsNotEmpty({ message: "externalSenderId 不能为空" })
  @MinLength(1)
  @MaxLength(128)
  externalSenderId: string;

  @ApiPropertyOptional({
    maxLength: 255,
    example: "张三（财务部）",
    description: "可选发送方展示名，便于管理员核对身份",
  })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  senderDisplay?: string;

  @ApiPropertyOptional({
    maxLength: 255,
    example: "oc_finance_team",
    description: "可选来源群聊或私聊通道 ID",
  })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  channelId?: string;
}

/** 管理员查询配对请求列表入参。 */
export class ListImPairingsQueryDto {
  @ApiPropertyOptional({
    enum: IM_PAIRING_LIST_STATUS_FILTERS,
    default: "all",
    description:
      "状态过滤（pending / approved / denied / expired / all），默认 all",
  })
  @IsOptional()
  @IsString()
  @IsIn([...IM_PAIRING_LIST_STATUS_FILTERS])
  status?: ImPairingListStatusFilter;

  @ApiPropertyOptional({
    enum: IM_PAIRING_PLATFORMS,
    description: "按 IM 平台过滤（可选）",
  })
  @IsOptional()
  @IsString()
  @IsIn([...IM_PAIRING_PLATFORMS])
  platform?: ImPairingPlatform;

  @ApiPropertyOptional({
    minimum: 1,
    maximum: IM_PAIRING_LIST_MAX_LIMIT,
    default: IM_PAIRING_LIST_DEFAULT_LIMIT,
    description: "返回上限条数（1-200，默认 50）",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(IM_PAIRING_LIST_MAX_LIMIT)
  limit?: number;
}

/** 管理员审批通过配对请求入参。 */
export class ApproveImPairingDto {
  @ApiProperty({
    example: 42,
    description: "要绑定的平台用户主键（users.id）",
  })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  targetUserId: number;

  @ApiPropertyOptional({
    maxLength: 128,
    description: "可选项目归属 ID；省略为平台级绑定",
  })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  projectId?: string;

  @ApiPropertyOptional({
    enum: PROJECT_ROLES,
    description: "可选项目角色（viewer / editor / admin）",
  })
  @IsOptional()
  @IsString()
  @IsIn([...PROJECT_ROLES])
  projectRole?: ProjectRole;

  @ApiPropertyOptional({
    maxLength: 500,
    example: "已核对工号，通过飞书绑定",
    description: "可选审批备注",
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

/** 管理员拒绝配对请求入参。 */
export class DenyImPairingDto {
  @ApiPropertyOptional({
    maxLength: 500,
    example: "非本企业员工，拒绝绑定",
    description: "可选拒绝备注",
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

/** 配对请求读模型（响应 DTO）。 */
export class ImPairingRequestViewDto {
  @ApiProperty({ format: "uuid", description: "配对请求 UUID" })
  id: string;

  @ApiProperty({ example: "K7M2-9PQA", description: "8 位一次性配对码" })
  code: string;

  @ApiProperty({
    enum: IM_PAIRING_PLATFORMS,
    example: IM_PAIRING_PLATFORMS[0],
    description: "IM 平台标识",
  })
  platform: ImPairingPlatform;

  @ApiProperty({ example: "ou_a1b2c3d4e5", description: "外部 IM 发送方 ID" })
  externalSenderId: string;

  @ApiPropertyOptional({
    nullable: true,
    description: "发送方展示名",
  })
  senderDisplay: string | null;

  @ApiPropertyOptional({
    nullable: true,
    description: "来源群聊/私聊通道 ID",
  })
  channelId: string | null;

  @ApiProperty({
    enum: IM_PAIRING_STATUSES,
    example: "pending",
    description: "配对状态：pending | approved | denied | expired",
  })
  status: ImPairingStatus;

  @ApiProperty({ type: Date, description: "过期时间（ISO 8601）" })
  expiresAt: Date;

  @ApiPropertyOptional({
    nullable: true,
    description: "绑定的平台用户主键（users.id）；未审批前为 null",
  })
  targetUserId: number | null;

  @ApiPropertyOptional({
    nullable: true,
    description: "审批/拒绝管理员主键（users.id）",
  })
  reviewedByUserId: number | null;

  @ApiPropertyOptional({
    type: Date,
    nullable: true,
    description: "审批/拒绝时间",
  })
  reviewedAt: Date | null;

  @ApiPropertyOptional({
    nullable: true,
    description: "审批/拒绝备注",
  })
  reviewNote: string | null;

  @ApiProperty({ type: Date, description: "创建时间（ISO 8601）" })
  createdAt: Date;

  @ApiProperty({ type: Date, description: "更新时间（ISO 8601）" })
  updatedAt: Date;
}

/** 签发/复用配对码响应 DTO。 */
export class IssueImPairingResponseDto {
  @ApiProperty({ type: ImPairingRequestViewDto, description: "配对请求详情" })
  pairing: ImPairingRequestViewDto;

  @ApiProperty({
    description: "是否复用了同发送方未过期的有效 pending 配对码（防刷幂等）",
    example: false,
  })
  reused: boolean;

  @ApiProperty({
    description: "剩余有效时长（秒）",
    example: 600,
  })
  ttlSeconds: number;

  @ApiProperty({
    description: "零 LLM 成本可直接回复给未绑定 IM 发送方的提示文案",
  })
  replyText: string;
}

/** 配对请求列表响应 DTO。 */
export class ImPairingListResponseDto {
  @ApiProperty({
    type: [ImPairingRequestViewDto],
    description: "配对请求列表",
  })
  items: ImPairingRequestViewDto[];

  @ApiProperty({ description: "匹配条件的总条数" })
  total: number;

  @ApiProperty({
    description: "本次查询顺带自动标记为 expired 的过期 pending 条数",
  })
  expiredMarked: number;
}

/** 审批通过配对码响应 DTO（同时返回更新后的配对记录与原子创建的绑定记录）。 */
export class ApproveImPairingResponseDto {
  @ApiProperty({ type: ImPairingRequestViewDto, description: "已审批配对记录" })
  pairing: ImPairingRequestViewDto;

  @ApiProperty({
    type: ImIdentityViewDto,
    description: "原子写入的 IM 身份绑定记录",
  })
  binding: ImIdentityViewDto;
}

/** 即时撤销 IM 身份绑定响应 DTO。 */
export class RevokeImIdentityBindingResponseDto {
  @ApiProperty({ example: true, description: "是否已撤销" })
  revoked: boolean;

  @ApiProperty({ format: "uuid", description: "被撤销的绑定 UUID" })
  id: string;

  @ApiProperty({
    enum: IM_PAIRING_PLATFORMS,
    example: IM_PAIRING_PLATFORMS[0],
    description: "IM 平台标识",
  })
  platform: ImIdentityPlatform;

  @ApiProperty({ example: "zhangsan", description: "外部 IM 发送方 ID" })
  imSenderId: string;

  @ApiPropertyOptional({
    nullable: true,
    description: "原绑定的平台用户主键（users.id）",
  })
  platformUserId: number | null;
}
