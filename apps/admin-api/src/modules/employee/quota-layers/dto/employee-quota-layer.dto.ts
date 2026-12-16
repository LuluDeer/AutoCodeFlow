import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Allow } from "class-validator";

import { PageQueryDto } from "../../../../common/dto/pagination.dto";
import type { EmployeeQuotaRules } from "../../employee-quota.util";
import type {
  EmployeeQuotaLayer,
  EmployeeQuotaLayerScope,
} from "../entities/employee-quota-layer.entity";

/**
 * PUT /employee-quota-layers/:scope/:scopeId 请求体（任务书 §3）。
 *
 * 三个键全部可选且可传 null：省略 = 保持原值，null = 清除该规则，正整数 =
 * 覆盖。范围与跨字段校验统一在 service 里做，错误码固定为
 * `EMPLOYEE_QUOTA_LAYER_INVALID`（400），避免 ValidationPipe 把它变成通用
 * `VALIDATION_FAILED`。
 */
export class UpsertEmployeeQuotaLayerDto {
  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    minimum: 1,
    maximum: 10000,
    description: "UTC 自然日会话上限；null 清除该规则，省略保持原值",
  })
  @Allow()
  dailyRuns?: number | null;

  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    minimum: 1,
    maximum: 100000,
    description: "滚动 30 天会话上限；null 清除该规则，省略保持原值",
  })
  @Allow()
  monthlyRuns?: number | null;

  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    minimum: 1,
    maximum: 1000,
    description: "当前非终态会话数上限；null 清除该规则，省略保持原值",
  })
  @Allow()
  maxActive?: number | null;
}

/** GET /employee-quota-layers 查询参数（scope / scopeId / 分页）。 */
export class EmployeeQuotaLayerListQueryDto extends PageQueryDto {
  @ApiPropertyOptional({
    enum: ["user", "employee", "node"],
    description: "按层过滤",
  })
  @Allow()
  scope?: string;

  @ApiPropertyOptional({
    type: String,
    description: "按 scope_id 过滤（user 十进制串 / employee・node uuid）",
  })
  @Allow()
  scopeId?: string;
}

/** 配额层 rules 的显式字段形状（OpenAPI 生成时不再退化成 Record<string, never>）。 */
export class EmployeeQuotaRuleFieldsDto {
  @ApiPropertyOptional({ nullable: true, type: Number })
  dailyRuns: number | null;

  @ApiPropertyOptional({ nullable: true, type: Number })
  monthlyRuns: number | null;

  @ApiPropertyOptional({ nullable: true, type: Number })
  maxActive: number | null;
}

/** 配额层响应 DTO：rules 为解析后的三键规则集。 */
export class EmployeeQuotaLayerDto {
  @ApiProperty({ format: "uuid" })
  id: string;

  @ApiProperty({ enum: ["user", "employee", "node"] })
  scope: EmployeeQuotaLayerScope;

  @ApiProperty({ type: String })
  scopeId: string;

  @ApiProperty({ type: EmployeeQuotaRuleFieldsDto })
  rules: EmployeeQuotaRuleFieldsDto;

  @ApiProperty({ type: String, format: "date-time" })
  createdAt: string;

  @ApiProperty({ type: String, format: "date-time" })
  updatedAt: string;
}

/** 列表信封：data / total / page / pageSize。 */
export class EmployeeQuotaLayerListDto {
  @ApiProperty({ type: [EmployeeQuotaLayerDto] })
  data: EmployeeQuotaLayerDto[];

  @ApiProperty()
  total: number;

  @ApiProperty()
  page: number;

  @ApiProperty()
  pageSize: number;
}

/** 实体行 → 响应 DTO（rules 由调用方先经 parseQuota 归一化）。 */
export function toEmployeeQuotaLayerDto(
  row: EmployeeQuotaLayer,
  rules: EmployeeQuotaRules,
): EmployeeQuotaLayerDto {
  return {
    id: row.id,
    scope: row.scope,
    scopeId: row.scopeId,
    rules: {
      dailyRuns: rules.dailyRuns,
      monthlyRuns: rules.monthlyRuns,
      maxActive: rules.maxActive,
    },
    createdAt: new Date(row.createdAt).toISOString(),
    updatedAt: new Date(row.updatedAt).toISOString(),
  };
}
