import { Type } from "class-transformer";
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsObject,
  IsString,
  IsUrl,
  Max,
  MaxLength,
  Min,
  MinLength,
} from "class-validator";
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
  SUBSCRIBABLE_EVENTS,
  type EventSubscriptionFilter,
} from "../event-subscription.util";

/**
 * FEAT-07: 出站事件订阅 CRUD DTO。
 * url 校验分两层：class-validator 的 http(s) 形状检查（@IsUrl，快速拒绝）+
 * service 写入前 assertSafeHttpUrl 的 SSRF 深校验（DNS 解析逐地址判内网，
 * 红线：拒内网/环回/链路本地/云元数据）。
 */
export class CreateEventSubscriptionDto {
  @ApiProperty({
    example: "https://ci.example.com/hooks/autoflow",
    description: "回调 URL（公网 http(s) 端点；内网地址会被拒绝）",
  })
  @IsUrl({ require_tld: false, protocols: ["http", "https"] })
  @MaxLength(2048)
  url: string;

  @ApiProperty({
    enum: SUBSCRIBABLE_EVENTS,
    isArray: true,
    example: ["execution.failed"],
    description: "要订阅的事件名",
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(10)
  @IsIn(SUBSCRIBABLE_EVENTS as unknown as string[], { each: true })
  eventTypes: string[];

  @ApiPropertyOptional({
    description:
      "HMAC 签名密钥。省略则由服务端生成 32 字节十六进制密钥（仅在创建响应中返回一次，之后不再展示）。",
  })
  @IsString()
  @MinLength(16)
  @MaxLength(256)
  @IsOptional()
  secret?: string;

  /** W16-5：可选过滤条件（白名单 / 上限由 service 侧 validateEventFilter 把关）。 */
  @ApiPropertyOptional({
    description:
      "事件订阅过滤条件（可选）：{ all: [{ field, op, values? }] }，条件间 AND、values 间 OR；op 限 eq/neq/in/nin/exists，最多 8 条条件、每条最多 20 个 ≤128 字符的值。",
  })
  @IsOptional()
  @IsObject()
  filter?: EventSubscriptionFilter | null;
}

export class UpdateEventSubscriptionDto {
  @ApiPropertyOptional({ description: "启用/停用投递" })
  @IsBoolean()
  @IsOptional()
  enabled?: boolean;

  @ApiPropertyOptional({ description: "新的回调 URL" })
  @IsUrl({ require_tld: false, protocols: ["http", "https"] })
  @MaxLength(2048)
  @IsOptional()
  url?: string;

  @ApiPropertyOptional({ description: "替换订阅的事件集合" })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(10)
  @IsIn(SUBSCRIBABLE_EVENTS as unknown as string[], { each: true })
  @IsOptional()
  eventTypes?: string[];

  @ApiPropertyOptional({ description: "轮换签名密钥" })
  @IsString()
  @MinLength(16)
  @MaxLength(256)
  @IsOptional()
  secret?: string;

  /** W16-5：替换过滤条件；传 null 清空过滤（缺省保持原值）。 */
  @ApiPropertyOptional({
    description:
      "替换事件订阅过滤条件（可选，传 null 清空）：{ all: [{ field, op, values? }] }，条件间 AND、values 间 OR；op 限 eq/neq/in/nin/exists，最多 8 条条件、每条最多 20 个 ≤128 字符的值。",
  })
  @IsOptional()
  @IsObject()
  filter?: EventSubscriptionFilter | null;
}

/**
 * 死信列表分页（默认 20，上限 100——防大表拖库）。
 * B-8: 此前仅 @Type+@IsOptional——`?page=abc` 经 @Type 转成 NaN 后直通
 * service，`skip: NaN` 让 TypeORM 生成非法 SQL → 500。补 @IsInt/@Min/@Max
 * 在校验层 400 拒收；limit 上限对齐 service 的 clamp 值（≤ 100）。
 *
 * PAGINATION-BOUNDS: page 补 @Max(10000)——与 `PageQueryDto` / `ListDeploymentsQueryDto`
 * 同口径。此前只有 @Min(1)，`?page=99999999` 可穿过校验落到
 * `skip=(safePage-1)*safeLimit`（service 只钳下界），生成深 OFFSET + 全量 COUNT，
 * OFFSET 还会越过 int32 上限；上限与 service 的 `safePage` 钳制一致。
 */
export class ListDeadLettersQueryDto {
  @ApiPropertyOptional({ default: 1, minimum: 1, maximum: 10000 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10000)
  @IsOptional()
  page?: number = 1;

  @ApiPropertyOptional({ default: 20, minimum: 1, maximum: 100 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  @IsOptional()
  limit?: number = 20;
}
