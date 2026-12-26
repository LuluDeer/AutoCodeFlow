import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { IsInt, IsOptional, Max, Min } from "class-validator";
import { Type } from "class-transformer";
import type { EmployeeResponseDto } from "../../dto/employee-response.dto";
import type { EmployeeAppointmentKind } from "../entities/employee-appointment.entity";

/** 复职回执里「不自动恢复」对象的类别键（前端按键做文案与图标映射）。 */
export type ReactivateNotRestoredKind =
  "trigger" | "charter" | "grant" | "delegation";

/** 时间线列表条数上限（与使用情况列表同口径：默认 20、上限 100）。 */
export const APPOINTMENT_LIST_DEFAULT_LIMIT = 20;
export const APPOINTMENT_LIST_MAX_LIMIT = 100;

/** GET /employees/:id/appointments 查询参数：`limit` 条数（服务层再钳制双保险）。 */
export class ListAppointmentsQueryDto {
  @ApiPropertyOptional({
    description: "返回条数（默认 20、上限 100）",
    minimum: 1,
    maximum: APPOINTMENT_LIST_MAX_LIMIT,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(APPOINTMENT_LIST_MAX_LIMIT)
  limit?: number;
}

/** 任免/异动时间线一行（只读视图；事实源为 `employee_appointments`）。 */
export class EmployeeAppointmentDto {
  @ApiProperty({ description: "事件 ID（uuid）" })
  id: string;

  @ApiProperty({ description: "所属员工 ID（uuid）" })
  employeeId: string;

  @ApiProperty({
    enum: ["hire", "regularize", "transfer", "offboard"],
    description: "事件类型：入职 / 转正（人事）/ 调岗 / 离职",
  })
  kind: EmployeeAppointmentKind;

  @ApiProperty({
    type: String,
    format: "date-time",
    description: "事件生效时刻",
  })
  effectiveAt: Date;

  @ApiProperty({
    type: Object,
    additionalProperties: true,
    description: "事件补充上下文（自由键值对象）",
  })
  payload: Record<string, unknown>;

  @ApiPropertyOptional({
    nullable: true,
    description: "操作者快照（username）",
  })
  operatorId: string | null;

  @ApiProperty({ type: String, format: "date-time" })
  createdAt: Date;
}

/** 时间线响应信封：按 `effectiveAt` 倒序。 */
export class EmployeeAppointmentListDto {
  @ApiProperty({ type: [EmployeeAppointmentDto] })
  data: EmployeeAppointmentDto[];

  @ApiProperty({ description: "命中总数" })
  total: number;

  @ApiProperty({ description: "本页条数上限" })
  limit: number;
}

/**
 * 复职回执中一项「不会自动恢复」的对象。
 *
 * `count` 为 `null` 表示该类别计数不可用（仓储查询失败的降级形态）——前端只列
 * 类型清单，不展示假数字；计数成功时为当前处于停用/撤销/取消状态的行数。
 */
export class ReactivateNotRestoredItem {
  @ApiProperty({ enum: ["trigger", "charter", "grant", "delegation"] })
  kind: ReactivateNotRestoredKind;

  @ApiPropertyOptional({
    nullable: true,
    description: "当前未自动恢复的行数；null = 计数不可用，仅列类型",
  })
  count: number | null;
}

/** POST /employees/:id/reactivate 响应：复职后的员工 + 未自动恢复对象清单。 */
export class EmployeeReactivateResultDto {
  @ApiProperty({ type: Object, description: "复职后的员工快照" })
  employee: EmployeeResponseDto;

  @ApiProperty({
    type: [ReactivateNotRestoredItem],
    description:
      "复职后仍未自动恢复的对象（触发器 / 值守章程 / 授权 / 旧委派）",
  })
  notRestored: ReactivateNotRestoredItem[];
}
