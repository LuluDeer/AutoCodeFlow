import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

import {
  SHIFT_SWAP_STATUSES,
  type ShiftSwapStatus,
} from "../entities/shift-swap.entity";

/** 换班申请视图对象。 */
export class ShiftSwapViewDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  scheduleId: string;

  @ApiProperty()
  requesterUserId: number;

  @ApiProperty()
  targetUserId: number;

  @ApiProperty()
  startsAt: Date;

  @ApiProperty()
  endsAt: Date;

  @ApiPropertyOptional({ nullable: true })
  reason: string | null;

  @ApiProperty({ enum: [...SHIFT_SWAP_STATUSES] })
  status: ShiftSwapStatus;

  @ApiPropertyOptional({ nullable: true })
  peerRespondedAt: Date | null;

  @ApiPropertyOptional({ nullable: true })
  adminDecidedByUserId: number | null;

  @ApiPropertyOptional({ nullable: true })
  adminDecidedAt: Date | null;

  @ApiPropertyOptional({ nullable: true })
  adminNote: string | null;

  @ApiPropertyOptional({ nullable: true })
  overrideId: string | null;

  @ApiProperty()
  createdAt: Date;

  @ApiProperty()
  updatedAt: Date;
}

/** 分页列表信封。 */
export class ShiftSwapListDto {
  @ApiProperty({ type: [ShiftSwapViewDto] })
  items: ShiftSwapViewDto[];

  @ApiProperty()
  total: number;

  @ApiProperty()
  page: number;

  @ApiProperty()
  pageSize: number;

  @ApiProperty()
  totalPages: number;
}
