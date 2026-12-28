import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

import type { KbSourceScheduleRunStatus } from "../entities/kb-source-schedule.entity";

/** 采集定时同步计划视图对象。 */
export class KbIngestScheduleViewDto {
  @ApiProperty()
  id: string;

  @ApiProperty({ format: "uuid" })
  sourceId: string;

  @ApiPropertyOptional({
    nullable: true,
    description: "来源 URL 摘要（来源已删除时为 null）",
  })
  sourceUrl: string | null;

  @ApiPropertyOptional({
    nullable: true,
    description: "来源标题摘要（来源未命名或已删除时为 null）",
  })
  sourceTitle: string | null;

  @ApiProperty({ description: "同步间隔（分钟）" })
  intervalMinutes: number;

  @ApiProperty()
  enabled: boolean;

  @ApiProperty()
  nextRunAt: Date;

  @ApiPropertyOptional({ nullable: true })
  lastRunAt: Date | null;

  @ApiPropertyOptional({
    enum: ["ok", "failed"],
    nullable: true,
    description: "最近一次运行状态；从未运行为 null",
  })
  lastStatus: KbSourceScheduleRunStatus | null;

  @ApiPropertyOptional({ nullable: true })
  lastError: string | null;

  @ApiProperty()
  createdByUserId: string;

  @ApiProperty()
  createdAt: Date;

  @ApiProperty()
  updatedAt: Date;
}

/** 分页列表信封。 */
export class KbIngestScheduleListDto {
  @ApiProperty({ type: [KbIngestScheduleViewDto] })
  items: KbIngestScheduleViewDto[];

  @ApiProperty()
  total: number;

  @ApiProperty()
  page: number;

  @ApiProperty()
  pageSize: number;

  @ApiProperty()
  totalPages: number;
}

/** 采集定时同步运行记录视图。 */
export class KbIngestScheduleRunViewDto {
  @ApiProperty()
  id: string;

  @ApiProperty({ format: "uuid" })
  scheduleId: string;

  @ApiProperty({ format: "uuid" })
  sourceId: string;

  @ApiProperty({ enum: ["ok", "failed"] })
  status: KbSourceScheduleRunStatus;

  @ApiProperty()
  startedAt: Date;

  @ApiProperty()
  finishedAt: Date;

  @ApiProperty({ description: "本次 upsert 的知识文档数" })
  documentsUpserted: number;

  @ApiPropertyOptional({ nullable: true })
  errorMessage: string | null;

  @ApiProperty()
  createdAt: Date;
}

/** 运行记录分页信封。 */
export class KbIngestScheduleRunListDto {
  @ApiProperty({ type: [KbIngestScheduleRunViewDto] })
  items: KbIngestScheduleRunViewDto[];

  @ApiProperty()
  total: number;

  @ApiProperty()
  page: number;

  @ApiProperty()
  pageSize: number;

  @ApiProperty()
  totalPages: number;
}

/** 立即运行一次的响应：成功与失败都返回一条运行记录。 */
export class RunKbIngestScheduleResultDto {
  @ApiProperty({ type: KbIngestScheduleRunViewDto })
  run: KbIngestScheduleRunViewDto;
}
