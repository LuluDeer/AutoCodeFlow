import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

import type {
  ApprovalDelegationSource,
  ApprovalDelegationStatus,
} from "../entities/approval-delegation.entity";

/** 单条委托视图。 */
export class ApprovalDelegationViewDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  delegatorUserId: string;

  @ApiProperty()
  delegateUserId: string;

  @ApiPropertyOptional({
    nullable: true,
    description:
      "委托人用户名（查询失败或非数字 id 时为 null，前端回落展示 id）",
  })
  delegatorUsername: string | null;

  @ApiPropertyOptional({
    nullable: true,
    description: "受托人用户名（同上）",
  })
  delegateUsername: string | null;

  @ApiProperty()
  sourceScope: ApprovalDelegationSource;

  @ApiProperty()
  startsAt: Date;

  @ApiProperty()
  endsAt: Date;

  @ApiPropertyOptional({ nullable: true })
  reason: string | null;

  @ApiProperty()
  enabled: boolean;

  @ApiPropertyOptional({ nullable: true })
  lastNotifiedAt: Date | null;

  @ApiPropertyOptional({ nullable: true })
  createdByUserId: string | null;

  @ApiProperty()
  createdAt: Date;

  @ApiProperty()
  updatedAt: Date;

  @ApiProperty({
    enum: ["active", "scheduled", "expired", "disabled"],
    description: "按判定时刻派生的状态（不落库）",
  })
  status: ApprovalDelegationStatus;
}

/** GET /approval-delegations/mine：我给出 / 我收到的两组委托。 */
export class ApprovalDelegationMineDto {
  @ApiProperty({
    type: [ApprovalDelegationViewDto],
    description: "我作为委托人给出的委托",
  })
  given: ApprovalDelegationViewDto[];

  @ApiProperty({
    type: [ApprovalDelegationViewDto],
    description: "我作为受托人收到的委托",
  })
  received: ApprovalDelegationViewDto[];

  @ApiProperty({ description: "本次状态判定的服务端时刻" })
  now: Date;
}

/** GET /approval-delegations/effective：命中的最新一条有效委托。 */
export class EffectiveApprovalDelegationDto {
  @ApiPropertyOptional({
    type: ApprovalDelegationViewDto,
    nullable: true,
    description: "命中的有效委托；多命中取 startsAt 最新的一条，无命中为 null",
  })
  delegation: ApprovalDelegationViewDto | null;

  @ApiProperty({
    description: "命中条数（>1 表示存在多条重叠委托，已按最新选取）",
  })
  matchedCount: number;
}

/** POST /approval-delegations/:id/notify：手动提醒结果。 */
export class NotifyApprovalDelegationResultDto {
  @ApiProperty({ type: ApprovalDelegationViewDto })
  delegation: ApprovalDelegationViewDto;

  @ApiProperty({ description: "站内通知是否写入成功" })
  delivered: boolean;

  @ApiPropertyOptional({
    nullable: true,
    enum: ["notifier_unavailable", "delegate_user_invalid", "notify_failed"],
    description: "未送达原因（delivered=true 时为 null）",
  })
  reason: string | null;
}

/** PATCH /approval-delegations/:id 与 POST / 共用单条响应信封。 */
export class ApprovalDelegationResponseDto {
  @ApiProperty({ type: ApprovalDelegationViewDto })
  delegation: ApprovalDelegationViewDto;
}
