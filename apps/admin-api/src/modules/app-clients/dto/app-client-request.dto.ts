import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  MaxLength,
  Min,
  MinLength,
} from "class-validator";
import { PageQueryDto } from "../../../common/dto/pagination.dto";
import {
  APP_CLIENT_STATUSES,
  type AppClientStatus,
} from "../entities/app-client.entity";
import { MAX_REDIRECT_URIS } from "../app-client-redirect.util";

/**
 * 接入客户端的**请求** DTO。
 *
 * 校验分两层，刻意不合并：
 *   · 本文件（class-validator）只挡**形状**——是不是数组、是不是字符串、条数上限；
 *   · 回调地址的**语义**（https / 规范化 / 通配 / 重复）由纯函数
 *     `checkRedirectUriList` 判定，因为将来入口不止 REST 一处（授权码流程、
 *     设备码、CLI），判据必须能被任何调用方复用，不能藏在装饰器里。
 * 两层重叠的部分（条数上限）是**防御性重复**：DTO 挡在最前面，纯函数保证
 * 「绕过 DTO 也拒」。
 */

/** POST /api/app-clients 请求体。 */
export class CreateAppClientDto {
  @ApiProperty({ description: "人类可读名（全局限唯一）", maxLength: 100 })
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  name: string;

  @ApiPropertyOptional({
    description:
      "归属人（平台用户 id）；省略 = 当前管理员。注册人（createdBy）始终取当前登录者",
    type: Number,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  ownerUserId?: number;

  @ApiProperty({
    description:
      "精确回调白名单（https 绝对地址，逐字符匹配）。允许空数组——空集不构成任何授权，将来授权码流程一律拒绝",
    type: [String],
    maxItems: MAX_REDIRECT_URIS,
  })
  @IsArray()
  @ArrayMaxSize(MAX_REDIRECT_URIS)
  @IsString({ each: true })
  redirectUris: string[];
}

/** PATCH /api/app-clients/:id/redirect-uris 请求体（整份替换，不是增量追加）。 */
export class UpdateAppClientRedirectUrisDto {
  @ApiProperty({
    description:
      "新的完整回调白名单（整份替换）。空数组 = 清空，之后任何回调都不匹配",
    type: [String],
    maxItems: MAX_REDIRECT_URIS,
  })
  @IsArray()
  @ArrayMaxSize(MAX_REDIRECT_URIS)
  @IsString({ each: true })
  redirectUris: string[];
}

/**
 * GET /api/app-clients 的过滤 + 分页参数。
 *
 * 继承 `PageQueryDto`（只有 page/pageSize），**不**继承带任务域字段的
 * `PaginationDto`——本端点不消费 name/status/runtime 的任务语义，挂上去会重演
 * API-07 的「契约上写着但被静默忽略」。本 DTO 自己的 `name` 是**本域**过滤词
 * （按接入客户端名精确/模糊过滤），语义见 service。
 */
export class AppClientListQueryDto extends PageQueryDto {
  @ApiPropertyOptional({
    enum: [...APP_CLIENT_STATUSES],
    description: "按状态精确过滤",
  })
  @IsOptional()
  @IsIn([...APP_CLIENT_STATUSES])
  status?: AppClientStatus;

  @ApiPropertyOptional({
    description: "按名称模糊过滤（ILIKE，% 与 _ 已转义）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  name?: string;
}
