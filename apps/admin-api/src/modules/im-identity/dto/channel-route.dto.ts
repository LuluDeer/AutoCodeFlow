import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Transform, Type } from "class-transformer";
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
} from "class-validator";

import { IsUuidShape } from "../../../common/decorators/is-uuid-shape.decorator";
import {
  CHANNEL_ROUTE_MODES,
  CHANNEL_ROUTE_PLATFORMS,
  type ChannelRouteMode,
  type ChannelRoutePlatform,
} from "../entities/channel-route-rule.entity";
import {
  CHANNEL_RECEIPT_STATUSES,
  type ChannelReceiptStatus,
} from "../entities/channel-session-binding.entity";

/** 绑定查询默认 / 上限条数。 */
export const CHANNEL_BINDINGS_LIST_DEFAULT_LIMIT = 50;
export const CHANNEL_BINDINGS_LIST_MAX_LIMIT = 200;

/** 路由命中类型：精确群/会话命中、平台 `*` 兜底命中、未命中。 */
export const CHANNEL_ROUTE_MATCH_TYPES = ["exact", "wildcard", "none"] as const;
export type ChannelRouteMatchType = (typeof CHANNEL_ROUTE_MATCH_TYPES)[number];

function transformOptionalBoolean({ value }: { value: unknown }): unknown {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value === "boolean") return value;
  if (value === "true" || value === "1") return true;
  if (value === "false" || value === "0") return false;
  return value;
}

/** 创建 IM 入站员工路由规则入参（仅 ADMIN）。 */
export class CreateChannelRouteRuleDto {
  @ApiProperty({
    enum: CHANNEL_ROUTE_PLATFORMS,
    example: CHANNEL_ROUTE_PLATFORMS[0],
    description: "IM 平台标识（feishu / wecom / dingtalk / slack）",
  })
  @IsString()
  @IsIn([...CHANNEL_ROUTE_PLATFORMS])
  platform: ChannelRoutePlatform;

  @ApiProperty({
    minLength: 1,
    maxLength: 160,
    example: "oc_abc123456",
    description: "外部群聊/私聊 ID，或 `*` 表示该平台默认兜底路由",
  })
  @IsString()
  @IsNotEmpty({ message: "externalChatId 不能为空" })
  @MinLength(1)
  @MaxLength(160)
  externalChatId: string;

  @ApiProperty({
    minLength: 1,
    maxLength: 120,
    example: "财务群 → 财务小美",
    description: "路由规则可读名称",
  })
  @IsString()
  @IsNotEmpty({ message: "name 不能为空" })
  @MinLength(1)
  @MaxLength(120)
  name: string;

  @ApiProperty({
    format: "uuid",
    example: "11111111-1111-4111-8111-111111111111",
    description: "目标数字员工主键（employee.id）",
  })
  @IsString()
  @IsUuidShape()
  employeeId: string;

  @ApiPropertyOptional({
    enum: CHANNEL_ROUTE_MODES,
    default: "employee_chat",
    description:
      "路由模式：preview_only（只读方案预览）或 employee_chat（派发给数字员工对话）",
  })
  @IsOptional()
  @IsString()
  @IsIn([...CHANNEL_ROUTE_MODES])
  mode?: ChannelRouteMode;

  @ApiPropertyOptional({
    maxLength: 500,
    nullable: true,
    example: "https://open.feishu.cn/open-apis/bot/v2/hook/example-hook",
    description:
      "可选定向回执 Webhook URL；写入与出站均经 SSRF 防护校验，传 null 或空串表示不配置",
  })
  @IsOptional()
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @IsString()
  @MaxLength(500)
  replyWebhookUrl?: string | null;

  @ApiPropertyOptional({
    default: true,
    description: "是否启用该路由规则",
  })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;
}

/** 更新 IM 入站员工路由规则入参（仅 ADMIN，局部更新）。 */
export class UpdateChannelRouteRuleDto {
  @ApiPropertyOptional({
    enum: CHANNEL_ROUTE_PLATFORMS,
    description: "IM 平台标识（feishu / wecom / dingtalk / slack）",
  })
  @IsOptional()
  @IsString()
  @IsIn([...CHANNEL_ROUTE_PLATFORMS])
  platform?: ChannelRoutePlatform;

  @ApiPropertyOptional({
    minLength: 1,
    maxLength: 160,
    description: "外部群聊/私聊 ID，或 `*` 表示该平台默认兜底路由",
  })
  @IsOptional()
  @IsString()
  @IsNotEmpty({ message: "externalChatId 不能为空" })
  @MinLength(1)
  @MaxLength(160)
  externalChatId?: string;

  @ApiPropertyOptional({
    minLength: 1,
    maxLength: 120,
    description: "路由规则可读名称",
  })
  @IsOptional()
  @IsString()
  @IsNotEmpty({ message: "name 不能为空" })
  @MinLength(1)
  @MaxLength(120)
  name?: string;

  @ApiPropertyOptional({
    format: "uuid",
    description: "目标数字员工主键（employee.id）",
  })
  @IsOptional()
  @IsString()
  @IsUuidShape()
  employeeId?: string;

  @ApiPropertyOptional({
    enum: CHANNEL_ROUTE_MODES,
    description:
      "路由模式：preview_only（只读方案预览）或 employee_chat（派发给数字员工对话）",
  })
  @IsOptional()
  @IsString()
  @IsIn([...CHANNEL_ROUTE_MODES])
  mode?: ChannelRouteMode;

  @ApiPropertyOptional({
    maxLength: 500,
    nullable: true,
    description:
      "可选定向回执 Webhook URL；传 null 或空串清空，非空值经 SSRF 防护校验",
  })
  @IsOptional()
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @IsString()
  @MaxLength(500)
  replyWebhookUrl?: string | null;

  @ApiPropertyOptional({ description: "是否启用该路由规则" })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;
}

/** 列表过滤查询参数：`GET /api/im-identity/routes`。 */
export class ListChannelRouteRulesQueryDto {
  @ApiPropertyOptional({
    enum: CHANNEL_ROUTE_PLATFORMS,
    description: "按 IM 平台过滤",
  })
  @IsOptional()
  @IsString()
  @IsIn([...CHANNEL_ROUTE_PLATFORMS])
  platform?: ChannelRoutePlatform;

  @ApiPropertyOptional({
    format: "uuid",
    description: "按目标数字员工 ID 过滤",
  })
  @IsOptional()
  @IsString()
  @IsUuidShape()
  employeeId?: string;

  @ApiPropertyOptional({
    type: Boolean,
    description: "按启停状态过滤（true / false）",
  })
  @IsOptional()
  @Transform(transformOptionalBoolean)
  @IsBoolean()
  enabled?: boolean;
}

/** 近期线程绑定列表查询参数：`GET /api/im-identity/routes/bindings`。 */
export class ListChannelBindingsQueryDto {
  @ApiPropertyOptional({
    enum: CHANNEL_ROUTE_PLATFORMS,
    description: "按 IM 平台过滤",
  })
  @IsOptional()
  @IsString()
  @IsIn([...CHANNEL_ROUTE_PLATFORMS])
  platform?: ChannelRoutePlatform;

  @ApiPropertyOptional({
    format: "uuid",
    description: "按数字员工 ID 过滤",
  })
  @IsOptional()
  @IsString()
  @IsUuidShape()
  employeeId?: string;

  @ApiPropertyOptional({
    format: "uuid",
    description: "按员工会话 ID 过滤",
  })
  @IsOptional()
  @IsString()
  @IsUuidShape()
  sessionId?: string;

  @ApiPropertyOptional({
    default: CHANNEL_BINDINGS_LIST_DEFAULT_LIMIT,
    minimum: 1,
    maximum: CHANNEL_BINDINGS_LIST_MAX_LIMIT,
    description: "返回条数上限（1~200，默认 50）",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(CHANNEL_BINDINGS_LIST_MAX_LIMIT)
  limit?: number;
}

/** 模拟入站路由预演请求：`POST /api/im-identity/routes/test-match`。 */
export class TestChannelRouteMatchDto {
  @ApiProperty({
    enum: CHANNEL_ROUTE_PLATFORMS,
    example: CHANNEL_ROUTE_PLATFORMS[0],
    description: "模拟入站的 IM 平台",
  })
  @IsString()
  @IsIn([...CHANNEL_ROUTE_PLATFORMS])
  platform: ChannelRoutePlatform;

  @ApiProperty({
    minLength: 1,
    maxLength: 160,
    example: "oc_abc123456",
    description: "模拟入站的外部群聊 / 私聊 ID",
  })
  @IsString()
  @IsNotEmpty({ message: "externalChatId 不能为空" })
  @MinLength(1)
  @MaxLength(160)
  externalChatId: string;
}

/** 路由规则读面投影 DTO。 */
export class ChannelRouteRuleViewDto {
  @ApiProperty({ format: "uuid" })
  id: string;

  @ApiProperty({ enum: CHANNEL_ROUTE_PLATFORMS })
  platform: ChannelRoutePlatform;

  @ApiProperty({ description: "外部群聊/私聊 ID，或 `*` 平台默认兜底" })
  externalChatId: string;

  @ApiProperty({ description: "规则可读名称" })
  name: string;

  @ApiProperty({ format: "uuid", description: "目标数字员工主键" })
  employeeId: string;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: "目标数字员工名称（只读关联补全，未查到时为 null）",
  })
  employeeName: string | null;

  @ApiProperty({ enum: CHANNEL_ROUTE_MODES })
  mode: ChannelRouteMode;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: "可选定向回执 Webhook URL",
  })
  replyWebhookUrl: string | null;

  @ApiProperty()
  enabled: boolean;

  @ApiProperty({ description: "创建人平台用户 ID（integer）" })
  createdBy: number;

  @ApiProperty({ type: String, format: "date-time" })
  createdAt: Date;

  @ApiProperty({ type: String, format: "date-time" })
  updatedAt: Date;
}

/** 路由规则列表响应 DTO。 */
export class ChannelRouteRuleListDto {
  @ApiProperty({ type: [ChannelRouteRuleViewDto] })
  items: ChannelRouteRuleViewDto[];

  @ApiProperty({ description: "总条数" })
  total: number;
}

/** 线程↔会话绑定及回执投递状态视图 DTO。 */
export class ChannelSessionBindingViewDto {
  @ApiProperty({ format: "uuid" })
  id: string;

  @ApiProperty({ enum: CHANNEL_ROUTE_PLATFORMS })
  platform: ChannelRoutePlatform;

  @ApiProperty()
  externalChatId: string;

  @ApiProperty()
  externalThreadId: string;

  @ApiProperty({ format: "uuid" })
  sessionId: string;

  @ApiProperty({ format: "uuid" })
  employeeId: string;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: "关联数字员工名称（只读关联补全）",
  })
  employeeName: string | null;

  @ApiProperty({ description: "发起用户 ID（integer）" })
  userId: number;

  @ApiPropertyOptional({
    enum: CHANNEL_RECEIPT_STATUSES,
    nullable: true,
    description: "最近一次终态回执投递状态",
  })
  lastReceiptStatus: ChannelReceiptStatus | null;

  @ApiPropertyOptional({
    type: String,
    format: "date-time",
    nullable: true,
    description: "最近一次终态回执投递时间",
  })
  lastReceiptAt: Date | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: "最近一次回执投递错误信息（已脱敏截断）",
  })
  lastReceiptError: string | null;

  @ApiProperty({ type: String, format: "date-time" })
  createdAt: Date;

  @ApiProperty({ type: String, format: "date-time" })
  updatedAt: Date;
}

/** 线程绑定列表响应 DTO。 */
export class ChannelSessionBindingListDto {
  @ApiProperty({ type: [ChannelSessionBindingViewDto] })
  items: ChannelSessionBindingViewDto[];

  @ApiProperty({ description: "总条数" })
  total: number;
}

/** 路由预演响应 DTO。 */
export class TestChannelRouteMatchResultDto {
  @ApiProperty({ description: "是否命中启用中的路由规则" })
  matched: boolean;

  @ApiProperty({
    enum: CHANNEL_ROUTE_MATCH_TYPES,
    description: "命中类型：exact 精确群命中 / wildcard `*` 兜底 / none 未命中",
  })
  matchType: ChannelRouteMatchType;

  @ApiProperty({ enum: CHANNEL_ROUTE_PLATFORMS })
  platform: ChannelRoutePlatform;

  @ApiProperty()
  externalChatId: string;

  @ApiPropertyOptional({
    type: ChannelRouteRuleViewDto,
    nullable: true,
    description: "命中的路由规则详情；未命中为 null",
  })
  rule: ChannelRouteRuleViewDto | null;
}

/** 删除路由规则响应 DTO。 */
export class DeleteChannelRouteRuleResultDto {
  @ApiProperty({ example: true })
  deleted: boolean;

  @ApiProperty({ format: "uuid" })
  id: string;
}
