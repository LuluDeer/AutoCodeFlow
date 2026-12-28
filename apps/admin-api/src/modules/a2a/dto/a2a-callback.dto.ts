import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
  IsArray,
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  IsUrl,
  MaxLength,
} from "class-validator";

import { IsUuidShape } from "../../../common/decorators/is-uuid-shape.decorator";
import { PageQueryDto } from "../../../common/dto/pagination.dto";

/**
 * A2A 回调管理面 DTO（R40-W2）。
 *
 * 本面是平台 JWT/ADMIN 面，与外部 A2A 机器面（`a2a` 控制器，acf_ Key 鉴权）
 * 完全分开：这里的读写都走平台登录态，不暴露给外部 API Key。
 */

/** 可订阅的对外终态事件（与 `a2a-state.util.ts` 终态词表对齐）。 */
export const A2A_CALLBACK_EVENTS = ["done", "failed", "cancelled"] as const;

export type A2aCallbackEvent = (typeof A2A_CALLBACK_EVENTS)[number];

/** 管理端为指定任务创建/绑定回调配置。 */
export class CreateCallbackDto {
  @ApiProperty({ description: "A2A 任务句柄 id（uuid）" })
  @IsUuidShape()
  taskId: string;

  @ApiProperty({
    maxLength: 500,
    description: "回调投递目标地址（http/https）",
  })
  @IsUrl({ require_tld: false })
  @MaxLength(500)
  callbackUrl: string;

  @ApiPropertyOptional({
    maxLength: 200,
    description:
      "HMAC 签名密钥（可选）；不传由平台生成随机密钥；仅在创建/轮换响应中一次性回传明文",
  })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  secret?: string;

  @ApiPropertyOptional({
    type: [String],
    description: "订阅事件子集（缺省全部终态：done / failed / cancelled）",
  })
  @IsOptional()
  @IsArray()
  @IsIn([...A2A_CALLBACK_EVENTS])
  events?: A2aCallbackEvent[];

  @ApiPropertyOptional({ description: "是否启用（缺省 true）" })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;
}

/** 回调配置分页查询（管理端）。 */
export class ListCallbacksQueryDto extends PageQueryDto {
  @ApiPropertyOptional({ description: "按任务 id 过滤" })
  @IsOptional()
  @IsUuidShape()
  taskId?: string;
}

/** 投递账本分页查询（管理端）。 */
export class ListDeliveriesQueryDto extends PageQueryDto {
  @ApiPropertyOptional({ description: "按任务 id 过滤" })
  @IsOptional()
  @IsUuidShape()
  taskId?: string;

  @ApiPropertyOptional({
    description: "按投递状态过滤：pending / delivering / succeeded / dead",
  })
  @IsOptional()
  @IsString()
  @IsIn(["pending", "delivering", "succeeded", "dead"])
  status?: string;
}

/** 连通性测试请求：给指定 URL 发一条 `test.ping` 事件。 */
export class TestCallbackDto {
  @ApiProperty({ maxLength: 500, description: "待测回调地址（http/https）" })
  @IsUrl({ require_tld: false })
  @MaxLength(500)
  callbackUrl: string;

  @ApiPropertyOptional({
    maxLength: 200,
    description: "测试用签名密钥（可选）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  secret?: string;
}

/** 回调配置视图（永不下发密文/明文 secret）。 */
export class CallbackViewDto {
  @ApiProperty() id: string;
  @ApiProperty() taskId: string;
  @ApiProperty() callbackUrl: string;
  @ApiProperty({ type: [String] }) events: string[];
  @ApiProperty() enabled: boolean;
  @ApiPropertyOptional() createdByApiKeyId: number | null;
  @ApiPropertyOptional() createdByUserId: number | null;
  @ApiProperty() createdAt: string;
  @ApiProperty() updatedAt: string;
}

/** 创建/绑定回调的响应：`secret` 仅本次一次性返回明文。 */
export class CreateCallbackResponseDto {
  @ApiProperty({ type: CallbackViewDto })
  callback: CallbackViewDto;

  @ApiPropertyOptional({
    description: "签名密钥明文（仅创建/轮换时一次性返回；之后读面不再回传）",
  })
  secret?: string;
}

/** 投递账本视图。 */
export class DeliveryViewDto {
  @ApiProperty() id: string;
  @ApiProperty() callbackId: string;
  @ApiProperty() taskId: string;
  @ApiProperty() event: string;
  @ApiProperty() status: string;
  @ApiProperty() attemptCount: number;
  @ApiPropertyOptional() lastStatusCode: number | null;
  @ApiPropertyOptional() lastError: string | null;
  @ApiPropertyOptional() lastDurationMs: number | null;
  @ApiPropertyOptional() succeededAt: string | null;
  @ApiPropertyOptional() nextAttemptAt: string | null;
  @ApiProperty() createdAt: string;
  @ApiProperty() updatedAt: string;
}

/** 连通性测试结果。 */
export class TestCallbackResultDto {
  @ApiProperty() statusCode: number;
  @ApiProperty() durationMs: number;
  @ApiProperty() ok: boolean;
}

/** 分页信封（与既有 `paginate` 双键信封对齐：list/items 同值）。 */
export class CallbackPageDto {
  @ApiProperty({ type: [CallbackViewDto] }) list: CallbackViewDto[];
  @ApiProperty({ type: [CallbackViewDto] }) items: CallbackViewDto[];
  @ApiProperty() total: number;
  @ApiProperty() page: number;
  @ApiProperty() pageSize: number;
  @ApiProperty() totalPages: number;
}

export class DeliveryPageDto {
  @ApiProperty({ type: [DeliveryViewDto] }) list: DeliveryViewDto[];
  @ApiProperty({ type: [DeliveryViewDto] }) items: DeliveryViewDto[];
  @ApiProperty() total: number;
  @ApiProperty() page: number;
  @ApiProperty() pageSize: number;
  @ApiProperty() totalPages: number;
}
