import { Transform } from "class-transformer";
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from "class-validator";
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

import { IsUuidShape } from "../../../common/decorators/is-uuid-shape.decorator";
import { PageQueryDto } from "../../../common/dto/pagination.dto";
import {
  SERVICE_REQUEST_CATEGORY_MAX,
  SERVICE_REQUEST_DESCRIPTION_MAX,
  SERVICE_REQUEST_FIELD_LABEL_MAX,
  SERVICE_REQUEST_FIELD_KEY_MAX,
  SERVICE_REQUEST_FIELD_OPTIONS_MAX,
  SERVICE_REQUEST_FIELD_PLACEHOLDER_MAX,
  SERVICE_REQUEST_FIELD_TYPES,
  SERVICE_REQUEST_FIELDS_MAX,
  SERVICE_REQUEST_ICON_MAX,
  SERVICE_REQUEST_NAME_MAX,
  SERVICE_REQUEST_NOTE_MAX,
  SERVICE_REQUEST_SCOPES,
  SERVICE_REQUEST_SLA_HOURS_MAX,
  SERVICE_REQUEST_SLA_HOURS_MIN,
  SERVICE_REQUEST_STATUSES,
  SERVICE_REQUEST_TITLE_MAX,
  SERVICE_REQUEST_USER_ID_MAX,
  type ServiceRequestFieldType,
  type ServiceRequestScope,
  type ServiceRequestStatus,
} from "../service-requests.constants";

/**
 * 模板动态字段（写入面）。
 *
 * 刻意**不加** class-validator 嵌套校验：字段结构合法性（key 非空唯一、type
 * 白名单、select 必须有选项）由 service 统一判定并抛
 * `SERVICE_REQUEST_INVALID_TEMPLATE`（带 params 说明哪个字段非法），避免被
 * ValidationPipe 先一步截成无码 400。
 */
export class ServiceRequestFieldDto {
  @ApiProperty({
    maxLength: SERVICE_REQUEST_FIELD_KEY_MAX,
    description: "字段 key（模板内唯一）",
  })
  key: string;

  @ApiProperty({
    maxLength: SERVICE_REQUEST_FIELD_LABEL_MAX,
    description: "字段展示名",
  })
  label: string;

  @ApiProperty({
    enum: [...SERVICE_REQUEST_FIELD_TYPES],
    description: "字段类型",
  })
  type: ServiceRequestFieldType;

  @ApiPropertyOptional({ description: "是否必填，缺省 false" })
  required?: boolean;

  @ApiPropertyOptional({
    type: [String],
    maxItems: SERVICE_REQUEST_FIELD_OPTIONS_MAX,
    description: "下拉选项（仅 type=select 必填）",
  })
  options?: string[];

  @ApiPropertyOptional({
    maxLength: SERVICE_REQUEST_FIELD_PLACEHOLDER_MAX,
    description: "输入占位提示",
  })
  placeholder?: string;
}

/** POST /service-requests/templates：新建模板（ADMIN）。 */
export class CreateServiceRequestTemplateDto {
  @ApiProperty({
    maxLength: SERVICE_REQUEST_NAME_MAX,
    description: "模板名称（全局唯一）",
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(SERVICE_REQUEST_NAME_MAX)
  name: string;

  @ApiPropertyOptional({
    nullable: true,
    maxLength: SERVICE_REQUEST_DESCRIPTION_MAX,
  })
  @IsOptional()
  @IsString()
  @MaxLength(SERVICE_REQUEST_DESCRIPTION_MAX)
  description?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    maxLength: SERVICE_REQUEST_CATEGORY_MAX,
  })
  @IsOptional()
  @IsString()
  @MaxLength(SERVICE_REQUEST_CATEGORY_MAX)
  category?: string | null;

  @ApiPropertyOptional({ nullable: true, maxLength: SERVICE_REQUEST_ICON_MAX })
  @IsOptional()
  @IsString()
  @MaxLength(SERVICE_REQUEST_ICON_MAX)
  icon?: string | null;

  @ApiProperty({
    type: [ServiceRequestFieldDto],
    maxItems: SERVICE_REQUEST_FIELDS_MAX,
    description: "动态字段定义数组",
  })
  @IsArray()
  @ArrayMaxSize(SERVICE_REQUEST_FIELDS_MAX)
  fields: ServiceRequestFieldDto[];

  @ApiPropertyOptional({ description: "是否启用，缺省 true" })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @ApiPropertyOptional({
    nullable: true,
    minimum: SERVICE_REQUEST_SLA_HOURS_MIN,
    maximum: SERVICE_REQUEST_SLA_HOURS_MAX,
    description: "服务承诺时长（小时）；null = 未设置",
  })
  @IsOptional()
  @IsInt()
  @Min(SERVICE_REQUEST_SLA_HOURS_MIN)
  @Max(SERVICE_REQUEST_SLA_HOURS_MAX)
  slaHours?: number | null;
}

/** PATCH /service-requests/templates/:id：更新模板（字段级可选）。 */
export class UpdateServiceRequestTemplateDto {
  @ApiPropertyOptional({ maxLength: SERVICE_REQUEST_NAME_MAX })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(SERVICE_REQUEST_NAME_MAX)
  name?: string;

  @ApiPropertyOptional({
    nullable: true,
    maxLength: SERVICE_REQUEST_DESCRIPTION_MAX,
  })
  @IsOptional()
  @IsString()
  @MaxLength(SERVICE_REQUEST_DESCRIPTION_MAX)
  description?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    maxLength: SERVICE_REQUEST_CATEGORY_MAX,
  })
  @IsOptional()
  @IsString()
  @MaxLength(SERVICE_REQUEST_CATEGORY_MAX)
  category?: string | null;

  @ApiPropertyOptional({ nullable: true, maxLength: SERVICE_REQUEST_ICON_MAX })
  @IsOptional()
  @IsString()
  @MaxLength(SERVICE_REQUEST_ICON_MAX)
  icon?: string | null;

  @ApiPropertyOptional({
    type: [ServiceRequestFieldDto],
    maxItems: SERVICE_REQUEST_FIELDS_MAX,
    description: "整组替换字段定义数组",
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(SERVICE_REQUEST_FIELDS_MAX)
  fields?: ServiceRequestFieldDto[];

  @ApiPropertyOptional({ description: "是否启用" })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @ApiPropertyOptional({
    nullable: true,
    minimum: SERVICE_REQUEST_SLA_HOURS_MIN,
    maximum: SERVICE_REQUEST_SLA_HOURS_MAX,
  })
  @IsOptional()
  @IsInt()
  @Min(SERVICE_REQUEST_SLA_HOURS_MIN)
  @Max(SERVICE_REQUEST_SLA_HOURS_MAX)
  slaHours?: number | null;
}

/** GET /service-requests/templates：模板列表过滤。 */
export class ListServiceRequestTemplatesQueryDto {
  @ApiPropertyOptional({
    default: false,
    description: "ADMIN 传 true 时包含已停用模板；非管理员恒只看启用模板",
  })
  @IsOptional()
  @Transform(({ value }) => value === true || value === "true" || value === "1")
  @IsBoolean()
  includeDisabled?: boolean;
}

/** POST /service-requests：按模板提交申请（登录用户）。 */
export class CreateServiceRequestDto {
  @ApiProperty({ format: "uuid", description: "来源模板 id" })
  @IsUuidShape()
  templateId: string;

  @ApiProperty({
    maxLength: SERVICE_REQUEST_TITLE_MAX,
    description: "申请标题",
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(SERVICE_REQUEST_TITLE_MAX)
  title: string;

  @ApiProperty({
    type: Object,
    description: "按模板 fields 填写的表单值（key → value）",
  })
  @IsObject()
  formData: Record<string, unknown>;
}

/** GET /service-requests：申请列表过滤。 */
export class ListServiceRequestsQueryDto extends PageQueryDto {
  @ApiPropertyOptional({
    enum: [...SERVICE_REQUEST_SCOPES],
    description: "视角：mine = 我提交的（默认）；all = 全量（仅 ADMIN 生效）",
  })
  @IsOptional()
  @IsIn([...SERVICE_REQUEST_SCOPES])
  scope?: ServiceRequestScope;

  @ApiPropertyOptional({
    enum: [...SERVICE_REQUEST_STATUSES],
    description: "按状态过滤",
  })
  @IsOptional()
  @IsIn([...SERVICE_REQUEST_STATUSES])
  status?: ServiceRequestStatus;

  @ApiPropertyOptional({ format: "uuid", description: "按模板过滤" })
  @IsOptional()
  @IsUuidShape()
  templateId?: string;
}

/** POST /service-requests/:id/approve | reject：审批 / 驳回说明。 */
export class ServiceRequestDecisionDto {
  @ApiPropertyOptional({
    nullable: true,
    maxLength: SERVICE_REQUEST_NOTE_MAX,
    description: "审批 / 驳回说明",
  })
  @IsOptional()
  @IsString()
  @MaxLength(SERVICE_REQUEST_NOTE_MAX)
  note?: string | null;
}

/** POST /service-requests/:id/start：开始处理。 */
export class StartServiceRequestDto {
  @ApiPropertyOptional({
    nullable: true,
    maxLength: SERVICE_REQUEST_USER_ID_MAX,
    description: "处理人用户 id；缺省为当前管理员",
  })
  @IsOptional()
  @IsString()
  @MaxLength(SERVICE_REQUEST_USER_ID_MAX)
  assigneeUserId?: string | null;

  @ApiPropertyOptional({
    nullable: true,
    maxLength: SERVICE_REQUEST_NOTE_MAX,
    description: "开始处理说明",
  })
  @IsOptional()
  @IsString()
  @MaxLength(SERVICE_REQUEST_NOTE_MAX)
  note?: string | null;
}

/** POST /service-requests/:id/fulfill：完成处理。 */
export class FulfillServiceRequestDto {
  @ApiPropertyOptional({
    nullable: true,
    maxLength: SERVICE_REQUEST_NOTE_MAX,
    description: "完成说明",
  })
  @IsOptional()
  @IsString()
  @MaxLength(SERVICE_REQUEST_NOTE_MAX)
  note?: string | null;
}
