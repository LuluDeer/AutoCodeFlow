import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from "class-validator";

import type { ResourceLeaseMode } from "../entities/resource-lease.entity";
import {
  MAX_LEASE_TTL_SECONDS,
  MAX_RESOURCE_KEY_LENGTH,
  MAX_HOLDER_RUN_ID_LENGTH,
  MIN_LEASE_TTL_SECONDS,
} from "../lease.util";

/** POST /api/employee-resource-leases（任务书 §4 冻结契约）。 */
export class CreateEmployeeResourceLeaseDto {
  @ApiProperty({
    description: "资源键（如 task:<id> / notify:global），全局唯一租约槽位",
    maxLength: MAX_RESOURCE_KEY_LENGTH,
  })
  @IsString()
  @MinLength(1)
  @MaxLength(MAX_RESOURCE_KEY_LENGTH)
  resourceKey: string;

  @ApiProperty({
    description: "持有者运行 id（工具层为 session.id）",
    maxLength: MAX_HOLDER_RUN_ID_LENGTH,
  })
  @IsString()
  @MinLength(1)
  @MaxLength(MAX_HOLDER_RUN_ID_LENGTH)
  holderRunId: string;

  @ApiPropertyOptional({
    type: Number,
    minimum: MIN_LEASE_TTL_SECONDS,
    maximum: MAX_LEASE_TTL_SECONDS,
    default: 120,
    description: "租约时长（秒），缺省 120；续租时同值",
  })
  @IsOptional()
  @IsInt()
  @Min(MIN_LEASE_TTL_SECONDS)
  @Max(MAX_LEASE_TTL_SECONDS)
  ttlSeconds?: number;

  @ApiPropertyOptional({
    enum: ["shared", "exclusive"],
    default: "exclusive",
    description: "P2 仅落库；shared 也按独占行处理（P3 再扩展共享计数）",
  })
  @IsOptional()
  @IsIn(["shared", "exclusive"])
  mode?: ResourceLeaseMode;
}

/** POST /api/employee-resource-leases/:id/renew。 */
export class RenewEmployeeResourceLeaseDto {
  @ApiProperty({
    type: Number,
    minimum: 1,
    description: "当前持有的 fencing token",
  })
  @IsInt()
  @Min(1)
  fencingToken: number;

  @ApiPropertyOptional({
    type: Number,
    minimum: MIN_LEASE_TTL_SECONDS,
    maximum: MAX_LEASE_TTL_SECONDS,
    default: 120,
    description: "续租后的 TTL（秒），缺省 120",
  })
  @IsOptional()
  @IsInt()
  @Min(MIN_LEASE_TTL_SECONDS)
  @Max(MAX_LEASE_TTL_SECONDS)
  ttlSeconds?: number;
}

/** 租约响应（acquire 201 / renew 200）。 */
export class EmployeeResourceLeaseResponseDto {
  @ApiProperty({ format: "uuid" })
  id: string;

  @ApiProperty()
  resourceKey: string;

  @ApiProperty()
  holderRunId: string;

  @ApiProperty({ enum: ["shared", "exclusive"] })
  mode: ResourceLeaseMode;

  @ApiProperty({
    type: Number,
    description: "单调递增的 fencing token；写面必须把它带进条件",
  })
  fencingToken: number;

  @ApiProperty({ type: String, format: "date-time" })
  expiresAt: string;
}
