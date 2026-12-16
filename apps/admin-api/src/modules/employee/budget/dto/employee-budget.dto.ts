import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Transform, Type } from "class-transformer";
import {
  Allow,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  Max,
  Min,
} from "class-validator";

import { IsUuidShape } from "../../../../common/decorators/is-uuid-shape.decorator";
import {
  BUDGET_AMOUNT_MAX_RU,
  BUDGET_SCOPES,
  type BudgetScope,
} from "../budget.util";

/**
 * P3-C 预算分配 HTTP 面 DTO。
 *
 * 数值/层级/周期的业务校验统一在 `EmployeeBudgetService`（400
 * EMPLOYEE_BUDGET_INVALID），DTO 只用 `@Allow()` 保留字段，避免
 * ValidationPipe 把契约里的错误码变成通用 VALIDATION_FAILED。
 */
export class CreateEmployeeBudgetAllocationDto {
  @ApiProperty({ enum: BUDGET_SCOPES, description: "分配层级" })
  @Allow()
  scope: BudgetScope;

  @ApiProperty({ format: "uuid", description: "该层级对象的 id" })
  @Allow()
  scopeId: string;

  @ApiPropertyOptional({
    format: "uuid",
    nullable: true,
    description: "父分配 id；为空仅允许 scope=employee",
  })
  @Allow()
  parentId?: string | null;

  @ApiProperty({
    type: Number,
    maximum: BUDGET_AMOUNT_MAX_RU,
    description: "分配额度（RU，≥0，最多 4 位小数）",
  })
  @Allow()
  amountRu: number;

  @ApiProperty({
    type: String,
    format: "date-time",
    description: "周期开始（含）",
  })
  @Allow()
  periodStart: string;

  @ApiProperty({
    type: String,
    format: "date-time",
    description: "周期结束（不含）",
  })
  @Allow()
  periodEnd: string;
}

/** reserve / settle / release 共用请求体（amountRu 由 service 按各自语义校验）。 */
export class EmployeeBudgetAmountDto {
  @ApiProperty({
    type: Number,
    description: "本层变动额度（RU，>0，最多 4 位小数）",
  })
  @Allow()
  amountRu: number;
}

/** 预算分配响应（创建 201 / 详情 200 / reserve・settle・release 200）。 */
export class EmployeeBudgetAllocationDto {
  @ApiProperty({ format: "uuid" })
  id: string;

  @ApiProperty({ enum: BUDGET_SCOPES })
  scope: BudgetScope;

  @ApiProperty({ format: "uuid" })
  scopeId: string;

  @ApiPropertyOptional({ nullable: true, format: "uuid" })
  parentId: string | null;

  @ApiProperty({ type: String, format: "date-time" })
  periodStart: string;

  @ApiProperty({ type: String, format: "date-time" })
  periodEnd: string;

  @ApiProperty({ type: Number })
  amountRu: number;

  @ApiProperty({ type: Number })
  reserved: number;

  @ApiProperty({ type: Number })
  settled: number;

  @ApiProperty({
    type: Number,
    description: "可用余额（额度 - 已预留 - 已结算 - 已下放子女额度）",
  })
  availableRu: number;

  @ApiProperty({ type: String, format: "date-time" })
  createdAt: string;

  @ApiProperty({ type: String, format: "date-time" })
  updatedAt: string;
}

/** 列表信封：data / total / page / pageSize。 */
export class EmployeeBudgetAllocationListDto {
  @ApiProperty({ type: [EmployeeBudgetAllocationDto] })
  data: EmployeeBudgetAllocationDto[];

  @ApiProperty()
  total: number;

  @ApiProperty()
  page: number;

  @ApiProperty()
  pageSize: number;
}

/** GET /employee-budget-allocations 查询参数（pageSize 上限 100）。 */
export class EmployeeBudgetAllocationListQueryDto {
  @ApiPropertyOptional({ enum: BUDGET_SCOPES })
  @IsOptional()
  @IsIn(BUDGET_SCOPES)
  scope?: BudgetScope;

  @ApiPropertyOptional({ format: "uuid" })
  @IsOptional()
  @IsUuidShape()
  scopeId?: string;

  @ApiPropertyOptional({
    type: Boolean,
    description: "true 只返回 period @> now() 的生效分配；false 只返回非生效",
  })
  @IsOptional()
  @Transform(({ value }) =>
    value === undefined || value === null
      ? undefined
      : value === true || value === "true" || value === "1",
  )
  @IsBoolean()
  active?: boolean;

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
