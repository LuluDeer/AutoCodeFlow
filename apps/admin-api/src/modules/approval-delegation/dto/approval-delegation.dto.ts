import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
  IsBoolean,
  IsIn,
  IsISO8601,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
} from "class-validator";

import {
  APPROVAL_DELEGATION_SOURCES,
  type ApprovalDelegationSource,
} from "../entities/approval-delegation.entity";

/** 委托说明长度上限（与库列 varchar(500) 同口径）。 */
export const DELEGATION_REASON_MAX = 500;

/** 用户标识长度上限（与库列 varchar(64) 同口径）。 */
export const DELEGATION_USER_ID_MAX = 64;

/** POST /approval-delegations：创建外出委托。 */
export class CreateApprovalDelegationDto {
  @ApiPropertyOptional({
    maxLength: DELEGATION_USER_ID_MAX,
    description:
      "委托人用户 id；普通用户只能省略或填自己，ADMIN 可代建。缺省为当前 JWT 用户。",
  })
  @IsOptional()
  @IsString()
  @MaxLength(DELEGATION_USER_ID_MAX)
  delegatorUserId?: string;

  @ApiProperty({
    maxLength: DELEGATION_USER_ID_MAX,
    description: "受托人（代办人）用户 id，不能与委托人相同",
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(DELEGATION_USER_ID_MAX)
  delegateUserId: string;

  @ApiPropertyOptional({
    enum: [...APPROVAL_DELEGATION_SOURCES],
    default: "all",
    description: "委托来源范围；`all` 覆盖全部已接入审批来源",
  })
  @IsOptional()
  @IsIn([...APPROVAL_DELEGATION_SOURCES])
  sourceScope?: ApprovalDelegationSource;

  @ApiProperty({ description: "生效开始时刻（ISO 8601）" })
  @IsISO8601()
  startsAt: string;

  @ApiProperty({ description: "生效结束时刻（ISO 8601，必须晚于开始时刻）" })
  @IsISO8601()
  endsAt: string;

  @ApiPropertyOptional({
    maxLength: DELEGATION_REASON_MAX,
    nullable: true,
    description: "请假 / 出差事由（可空）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(DELEGATION_REASON_MAX)
  reason?: string;

  @ApiPropertyOptional({ default: true, description: "是否启用" })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;
}

/** PATCH /approval-delegations/:id：局部更新（仅委托人本人或 ADMIN）。 */
export class UpdateApprovalDelegationDto {
  @ApiPropertyOptional({ maxLength: DELEGATION_USER_ID_MAX })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(DELEGATION_USER_ID_MAX)
  delegateUserId?: string;

  @ApiPropertyOptional({ enum: [...APPROVAL_DELEGATION_SOURCES] })
  @IsOptional()
  @IsIn([...APPROVAL_DELEGATION_SOURCES])
  sourceScope?: ApprovalDelegationSource;

  @ApiPropertyOptional({ description: "生效开始时刻（ISO 8601）" })
  @IsOptional()
  @IsISO8601()
  startsAt?: string;

  @ApiPropertyOptional({ description: "生效结束时刻（ISO 8601）" })
  @IsOptional()
  @IsISO8601()
  endsAt?: string;

  @ApiPropertyOptional({
    maxLength: DELEGATION_REASON_MAX,
    nullable: true,
  })
  @IsOptional()
  @IsString()
  @MaxLength(DELEGATION_REASON_MAX)
  reason?: string;

  @ApiPropertyOptional({ description: "启停翻转" })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;
}

/** GET /approval-delegations/effective：查询某人在某时刻命中的有效委托。 */
export class EffectiveApprovalDelegationQueryDto {
  @ApiPropertyOptional({
    maxLength: DELEGATION_USER_ID_MAX,
    description: "受托人用户 id；缺省为当前 JWT 用户（非本人仅 ADMIN 可查）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(DELEGATION_USER_ID_MAX)
  userId?: string;

  @ApiPropertyOptional({
    enum: [...APPROVAL_DELEGATION_SOURCES],
    description: "按来源过滤；缺省 / `all` 表示不限来源",
  })
  @IsOptional()
  @IsIn([...APPROVAL_DELEGATION_SOURCES])
  source?: ApprovalDelegationSource;

  @ApiPropertyOptional({ description: "判定时刻（ISO 8601）；缺省为当前时刻" })
  @IsOptional()
  @IsISO8601()
  at?: string;
}
