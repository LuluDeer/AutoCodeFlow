import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Transform, Type } from "class-transformer";
import {
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from "class-validator";

import type {
  BusinessObject,
  BusinessObjectAclScope,
  BusinessObjectType,
} from "../entities/business-object.entity";
import { normalizeAclScope } from "../acl-scope.util";
import { toStrictInt } from "../object-params.util";

/** 冻结的 `business_object.object_type` 值域（迁移 233 的 CHECK 同值）。 */
export const BUSINESS_OBJECT_TYPES = [
  "customer",
  "order",
  "ticket",
  "project",
  "custom",
  "internal",
] as const satisfies readonly BusinessObjectType[];

/** POST /api/business-objects。 */
export class CreateBusinessObjectDto {
  @ApiProperty({
    enum: BUSINESS_OBJECT_TYPES,
    description: "业务对象类型；internal 的 externalRef 约定为 employee:<id>",
  })
  @IsIn(BUSINESS_OBJECT_TYPES)
  objectType: BusinessObjectType;

  @ApiProperty({
    description: "外部系统 ID（同类型内唯一，≤128 字符）",
    maxLength: 128,
  })
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  externalRef: string;

  @ApiProperty({ description: "展示名（≤256 字符）", maxLength: 256 })
  @IsString()
  @MinLength(1)
  @MaxLength(256)
  name: string;

  @ApiPropertyOptional({
    nullable: true,
    type: Number,
    description: "业务负责人 users.id（int）",
  })
  @IsOptional()
  @Transform(toStrictInt)
  @IsInt()
  @Min(1)
  @Max(2147483647)
  ownerUserId?: number | null;

  @ApiPropertyOptional({
    type: "object",
    additionalProperties: true,
    description: "ACL 形状：{users?: number[], roles?: string[]}",
  })
  @IsOptional()
  @IsObject()
  aclScope?: Record<string, unknown>;
}

/**
 * PATCH /api/business-objects/:id。
 *
 * `expectedVersion` **必填**（乐观锁）；`objectType` / `externalRef` 是对象
 * 身份，不允许改写。`ownerUserId: null` 表示清空负责人。
 */
export class UpdateBusinessObjectDto {
  @ApiProperty({
    minimum: 1,
    description: "乐观锁版本号：必须等于当前 version，否则 409",
  })
  @Transform(toStrictInt)
  @IsInt()
  @Min(1)
  @Max(2147483647)
  expectedVersion: number;

  @ApiPropertyOptional({ maxLength: 256 })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(256)
  name?: string;

  @ApiPropertyOptional({ nullable: true, type: Number })
  @IsOptional()
  @Transform(toStrictInt)
  @IsInt()
  @Min(1)
  @Max(2147483647)
  ownerUserId?: number | null;

  @ApiPropertyOptional({
    type: "object",
    additionalProperties: true,
    description: "ACL 形状：{users?: number[], roles?: string[]}",
  })
  @IsOptional()
  @IsObject()
  aclScope?: Record<string, unknown>;
}

/** GET /api/business-objects 查询参数。 */
export class BusinessObjectListQueryDto {
  @ApiPropertyOptional({ enum: BUSINESS_OBJECT_TYPES })
  @IsOptional()
  @IsIn(BUSINESS_OBJECT_TYPES)
  objectType?: BusinessObjectType;

  @ApiPropertyOptional({ maxLength: 128 })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  externalRef?: string;

  @ApiPropertyOptional({ type: Number })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(2147483647)
  ownerUserId?: number;

  @ApiPropertyOptional({ default: 1, maximum: 10000 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10000)
  page?: number = 1;

  @ApiPropertyOptional({ default: 20, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  pageSize?: number = 20;
}

/** 业务对象响应行（创建 / 列表 / 详情 / 更新共用）。 */
export class BusinessObjectResponseDto {
  @ApiProperty({ format: "uuid" })
  id: string;

  @ApiProperty({ enum: BUSINESS_OBJECT_TYPES })
  objectType: BusinessObjectType;

  @ApiProperty()
  externalRef: string;

  @ApiProperty()
  name: string;

  @ApiPropertyOptional({ nullable: true, type: Number })
  ownerUserId: number | null;

  @ApiProperty({
    type: "object",
    additionalProperties: true,
    description: "ACL 形状：{users?: number[], roles?: string[]}",
  })
  aclScope: BusinessObjectAclScope;

  @ApiProperty({ description: "乐观锁版本号（新建=1，每次更新 +1）" })
  version: number;

  @ApiProperty({ type: String, format: "date-time" })
  createdAt: Date;

  @ApiProperty({ type: String, format: "date-time" })
  updatedAt: Date;
}

/** 列表信封：与工位/裁决等既有读面同款四键。 */
export class BusinessObjectListDto {
  @ApiProperty({ type: [BusinessObjectResponseDto] })
  data: BusinessObjectResponseDto[];

  @ApiProperty()
  total: number;

  @ApiProperty()
  page: number;

  @ApiProperty()
  pageSize: number;
}

/** 实体 → 响应 DTO；ACL 读面统一归一成受控形状。 */
export function toBusinessObjectDto(
  entity: BusinessObject,
): BusinessObjectResponseDto {
  return {
    id: entity.id,
    objectType: entity.objectType,
    externalRef: entity.externalRef,
    name: entity.name,
    ownerUserId: entity.ownerUserId ?? null,
    aclScope: normalizeAclScope(entity.aclScope),
    version: entity.version,
    createdAt: entity.createdAt,
    updatedAt: entity.updatedAt,
  };
}
