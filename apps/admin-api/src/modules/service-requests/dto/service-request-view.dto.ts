import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

import type {
  ServiceRequestEventAction,
  ServiceRequestFieldType,
  ServiceRequestStatus,
} from "../service-requests.constants";

/** 模板字段视图。 */
export class ServiceRequestFieldViewDto {
  @ApiProperty()
  key: string;

  @ApiProperty()
  label: string;

  @ApiProperty({
    enum: ["text", "textarea", "number", "select", "date", "checkbox"],
  })
  type: ServiceRequestFieldType;

  @ApiProperty()
  required: boolean;

  @ApiProperty({
    type: [String],
    description: "下拉选项；非 select 字段为空数组",
  })
  options: string[];

  @ApiPropertyOptional({ nullable: true })
  placeholder: string | null;
}

/** 服务台申请模板视图。 */
export class ServiceRequestTemplateViewDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  name: string;

  @ApiPropertyOptional({ nullable: true })
  description: string | null;

  @ApiPropertyOptional({ nullable: true })
  category: string | null;

  @ApiPropertyOptional({ nullable: true })
  icon: string | null;

  @ApiProperty({ type: [ServiceRequestFieldViewDto] })
  fields: ServiceRequestFieldViewDto[];

  @ApiProperty()
  enabled: boolean;

  @ApiPropertyOptional({
    nullable: true,
    description: "SLA 小时数；null = 未设置",
  })
  slaHours: number | null;

  @ApiProperty()
  createdByUserId: string;

  @ApiProperty()
  createdAt: Date;

  @ApiProperty()
  updatedAt: Date;
}

/** 模板列表信封。 */
export class ServiceRequestTemplateListDto {
  @ApiProperty({ type: [ServiceRequestTemplateViewDto] })
  items: ServiceRequestTemplateViewDto[];
}

/** 时间线事件视图。 */
export class ServiceRequestEventViewDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  requestId: string;

  @ApiProperty()
  actorUserId: string;

  @ApiProperty({
    enum: [
      "submitted",
      "approved",
      "rejected",
      "started",
      "fulfilled",
      "cancelled",
      "sla_breached",
    ],
  })
  action: ServiceRequestEventAction;

  @ApiPropertyOptional({ nullable: true })
  note: string | null;

  @ApiProperty()
  createdAt: Date;
}

/** 服务台申请视图。 */
export class ServiceRequestViewDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  templateId: string;

  @ApiProperty({ description: "提交时的模板名快照" })
  templateName: string;

  @ApiProperty()
  requesterUserId: string;

  @ApiProperty()
  title: string;

  @ApiProperty({ type: Object })
  formData: Record<string, unknown>;

  @ApiProperty({
    enum: [
      "submitted",
      "approved",
      "rejected",
      "in_progress",
      "fulfilled",
      "cancelled",
    ],
  })
  status: ServiceRequestStatus;

  @ApiPropertyOptional({ nullable: true })
  approverUserId: string | null;

  @ApiPropertyOptional({ nullable: true })
  approvedAt: Date | null;

  @ApiPropertyOptional({ nullable: true })
  decisionNote: string | null;

  @ApiPropertyOptional({ nullable: true })
  assigneeUserId: string | null;

  @ApiPropertyOptional({ nullable: true })
  fulfilledAt: Date | null;

  @ApiPropertyOptional({ nullable: true })
  fulfillNote: string | null;

  @ApiPropertyOptional({
    nullable: true,
    description: "承诺到期时刻（提交时按模板 SLA 快照；null = 未设置）",
  })
  dueAt: Date | null;

  @ApiPropertyOptional({
    nullable: true,
    description: "首次超时标记时刻（null = 尚未超时）",
  })
  breachedAt: Date | null;

  @ApiProperty({ description: "是否已超时（按持久化的 breachedAt 判定）" })
  isBreached: boolean;

  @ApiPropertyOptional({
    nullable: true,
    description: "距到期剩余小时数（负数为超时小时；null = 未设置 SLA）",
  })
  remainingHours: number | null;

  @ApiProperty()
  createdAt: Date;

  @ApiProperty()
  updatedAt: Date;
}

/** 服务台申请详情（含时间线）。 */
export class ServiceRequestDetailViewDto extends ServiceRequestViewDto {
  @ApiProperty({ type: [ServiceRequestEventViewDto] })
  events: ServiceRequestEventViewDto[];
}

/** 分页列表信封。 */
export class ServiceRequestListDto {
  @ApiProperty({ type: [ServiceRequestViewDto] })
  items: ServiceRequestViewDto[];

  @ApiProperty()
  total: number;

  @ApiProperty()
  page: number;

  @ApiProperty()
  pageSize: number;

  @ApiProperty()
  totalPages: number;
}

/** POST `/service-requests/sla/sweep` 回执。 */
export class ServiceRequestSlaSweepResultDto {
  @ApiProperty({ description: "本轮新标记超时的申请数" })
  breached: number;

  @ApiProperty({ description: "本轮新发出升级通知的申请数" })
  escalated: number;
}
