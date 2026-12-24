import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Transform } from "class-transformer";
import {
  IsBoolean,
  IsDateString,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
} from "class-validator";

import { PageQueryDto } from "../../../common/dto/pagination.dto";
import {
  SHIFT_HANDOFF_STATUSES,
  type ShiftHandoffOncallDuty,
  type ShiftHandoffOpenTaskRef,
  type ShiftHandoffStatus,
} from "../entities/shift-handoff.entity";

/** 接班人的接受形态：数字 id 统一归一成字符串（库列 varchar(64)）。 */
const toUserKey = ({ value }: { value: unknown }): unknown =>
  typeof value === "number" ? String(value) : value;

/** POST /shift-handoffs：建交接单（缺省 draft，自动采集快照）。 */
export class CreateShiftHandoffDto {
  @ApiPropertyOptional({
    description: "团队标识（可空，最长 64）",
    nullable: true,
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  teamKey?: string;

  @ApiProperty({ description: "班次标签，如「2026-12-24 白班」" })
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  shiftLabel: string;

  @ApiPropertyOptional({
    description: "接班人（users.id 或用户名）；可在 publish 前补填，发布时必填",
  })
  @IsOptional()
  @Transform(toUserKey)
  @IsString()
  @MaxLength(64)
  toUserId?: string;

  @ApiPropertyOptional({ description: "交接摘要（纯文本，禁夹带凭据）" })
  @IsOptional()
  @IsString()
  @MaxLength(4000)
  summary?: string;

  @ApiPropertyOptional({
    description: "交接时刻（ISO 8601）；缺省取服务端当前时间",
  })
  @IsOptional()
  @IsDateString()
  handoffAt?: string;
}

/** PATCH /shift-handoffs/:id：仅 draft 阶段可改这三个字段。 */
export class UpdateShiftHandoffDto {
  @ApiPropertyOptional({ description: "交接摘要（纯文本）" })
  @IsOptional()
  @IsString()
  @MaxLength(4000)
  summary?: string;

  @ApiPropertyOptional({ description: "团队标识", nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  teamKey?: string;

  @ApiPropertyOptional({ description: "接班人（users.id 或用户名）" })
  @IsOptional()
  @Transform(toUserKey)
  @IsString()
  @MaxLength(64)
  toUserId?: string;
}

/** GET /shift-handoffs：状态 / 团队 / 与我相关 + 分页。 */
export class ListShiftHandoffsQueryDto extends PageQueryDto {
  @ApiPropertyOptional({
    description: "按状态过滤",
    enum: [...SHIFT_HANDOFF_STATUSES],
  })
  @IsOptional()
  @IsIn([...SHIFT_HANDOFF_STATUSES])
  status?: ShiftHandoffStatus;

  @ApiPropertyOptional({ description: "按团队标识过滤" })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  teamKey?: string;

  @ApiPropertyOptional({
    description: "只看与我相关（我交班或我接班；管理员同样按此收窄）",
    type: Boolean,
  })
  @IsOptional()
  @Transform(
    ({ value }) =>
      value === true || value === "true" || value === "1" || value === 1,
  )
  @IsBoolean()
  mine?: boolean;
}

/** GET /shift-handoffs/current：当前待接收交接单的团队过滤。 */
export class CurrentShiftHandoffsQueryDto {
  @ApiPropertyOptional({ description: "按团队标识过滤" })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  teamKey?: string;
}

/** 未结任务明细响应行。 */
export class ShiftHandoffOpenTaskRefDto implements ShiftHandoffOpenTaskRef {
  @ApiProperty()
  id: string;

  @ApiProperty()
  name: string;

  @ApiProperty()
  status: string;
}

/** 未结任务分区。 */
export class ShiftHandoffOpenTasksDto {
  @ApiProperty({ description: "未结任务总数（不受 items 上限影响）" })
  count: number;

  @ApiProperty({ type: [ShiftHandoffOpenTaskRefDto] })
  items: ShiftHandoffOpenTaskRefDto[];
}

/** 单计数分区。 */
export class ShiftHandoffCountDto {
  @ApiProperty()
  count: number;
}

/** 当前值班人分区。 */
export class ShiftHandoffOncallDutyDto implements ShiftHandoffOncallDuty {
  @ApiProperty()
  scheduleId: string;

  @ApiProperty()
  name: string;

  @ApiProperty({ nullable: true })
  userId: number | null;

  @ApiProperty({ enum: ["override", "rotation", "none"] })
  via: "override" | "rotation" | "none";
}

/** 自动采集的交接快照（`degraded` 非空表示对应分区采集失败、已降级为 0）。 */
export class ShiftHandoffContextDto {
  @ApiProperty({ type: ShiftHandoffOpenTasksDto })
  openTasks: ShiftHandoffOpenTasksDto;

  @ApiProperty({ type: ShiftHandoffCountDto })
  pendingApprovals: ShiftHandoffCountDto;

  @ApiProperty({ type: ShiftHandoffCountDto })
  activeSessions: ShiftHandoffCountDto;

  @ApiProperty({ type: [ShiftHandoffOncallDutyDto] })
  oncall: ShiftHandoffOncallDutyDto[];

  @ApiProperty()
  collectedAt: string;

  @ApiProperty({ type: [String] })
  degraded: string[];
}

/** 交接单视图对象。 */
export class ShiftHandoffViewDto {
  @ApiProperty()
  id: string;

  @ApiProperty({ nullable: true })
  teamKey: string | null;

  @ApiProperty()
  shiftLabel: string;

  @ApiProperty()
  fromUserId: string;

  @ApiProperty({ nullable: true })
  toUserId: string | null;

  @ApiProperty({ enum: [...SHIFT_HANDOFF_STATUSES] })
  status: ShiftHandoffStatus;

  @ApiProperty()
  summary: string;

  @ApiProperty({ type: ShiftHandoffContextDto })
  context: ShiftHandoffContextDto;

  @ApiProperty()
  handoffAt: Date;

  @ApiProperty({ nullable: true })
  publishedAt: Date | null;

  @ApiProperty({ nullable: true })
  acknowledgedAt: Date | null;

  @ApiProperty()
  createdAt: Date;

  @ApiProperty()
  updatedAt: Date;
}

/** 交接单分页信封（list / items 双键同源，与仓内 paginate 一致）。 */
export class ShiftHandoffListDto {
  @ApiProperty({ type: [ShiftHandoffViewDto] })
  list: ShiftHandoffViewDto[];

  @ApiProperty({ type: [ShiftHandoffViewDto] })
  items: ShiftHandoffViewDto[];

  @ApiProperty()
  total: number;

  @ApiProperty()
  page: number;

  @ApiProperty()
  pageSize: number;

  @ApiProperty()
  totalPages: number;
}

/** GET /shift-handoffs/current 响应信封。 */
export class ShiftHandoffCurrentDto {
  @ApiProperty({ type: [ShiftHandoffViewDto] })
  items: ShiftHandoffViewDto[];
}
