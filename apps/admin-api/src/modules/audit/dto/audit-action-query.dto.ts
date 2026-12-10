import { ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from "class-validator";
import { IsCalendarDate } from "../../../common/decorators/is-calendar-date.constraint";
import type { AuditActionDecision } from "../../employee/entities/audit-action.entity";
import {
  AUDIT_ACTION_PAGE_MAX,
  AUDIT_ACTION_PAGE_SIZE_DEFAULT,
  AUDIT_ACTION_PAGE_SIZE_MAX,
} from "../audit-action-read.constants";

/**
 * `GET /audit-actions` 查询参数（R285-D）。
 *
 * 不继承 `PageQueryDto`：后者的 `pageSize` 上限固定 100，而本端点任务口径是
 * 上限 200（默认 50）。硬继承会得到“父类 @Max(100) 与子类 @Max(200) 同时生效
 * ⇒ 实际仍是 100”的静默收窄，故这里按 `ListDeploymentEventsQueryDto` 的先例
 * 显式声明分页字段并引用同一组常量。
 *
 * 全部过滤器都是**等值**语义：`audit_action` 的 `employee_id` / `principal_id` /
 * `capability_id` / `decision` / `reason_code` 都是有限枚举/稳定标识，页面的筛选
 * 交互是下拉或精确 ID，不需要子串扫描（也就不会把三条 `(维度, created_at DESC)`
 * 索引扫废）。
 */
export class AuditActionQueryDto {
  @ApiPropertyOptional({ default: 1, maximum: AUDIT_ACTION_PAGE_MAX })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(AUDIT_ACTION_PAGE_MAX)
  page?: number = 1;

  @ApiPropertyOptional({
    default: AUDIT_ACTION_PAGE_SIZE_DEFAULT,
    maximum: AUDIT_ACTION_PAGE_SIZE_MAX,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(AUDIT_ACTION_PAGE_SIZE_MAX)
  pageSize?: number = AUDIT_ACTION_PAGE_SIZE_DEFAULT;

  @ApiPropertyOptional({
    format: "uuid",
    description:
      "按员工 id 精确过滤（命中 (employee_id, created_at DESC) 索引）",
  })
  @IsOptional()
  @IsUUID()
  employeeId?: string;

  @ApiPropertyOptional({
    description:
      "按主体快照精确过滤（原样值：`user:<id>` / `system:schedule`；命中 (principal_id, created_at DESC) 索引）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  principalId?: string;

  @ApiPropertyOptional({
    description:
      "按能力 key 精确过滤（命中 (capability_id, created_at DESC) 索引）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  capabilityId?: string;

  @ApiPropertyOptional({
    enum: ["allow", "ask", "deny"],
    description: "按求值决策精确过滤",
  })
  @IsOptional()
  @IsIn(["allow", "ask", "deny"])
  decision?: AuditActionDecision;

  @ApiPropertyOptional({
    description: "按拒绝/待审原因码精确过滤（allow 行为 null）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  reasonCode?: string;

  @ApiPropertyOptional({
    description: "仅返回 createdAt >= 该时刻的审计行（ISO 8601，闭区间起点）",
  })
  @IsOptional()
  @IsCalendarDate()
  startTime?: string;

  @ApiPropertyOptional({
    description: "仅返回 createdAt <= 该时刻的审计行（ISO 8601，闭区间终点）",
  })
  @IsOptional()
  @IsCalendarDate()
  endTime?: string;
}
