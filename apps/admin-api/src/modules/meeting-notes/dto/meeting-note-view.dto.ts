import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

import type { MeetingNoteStatus } from "../entities/meeting-note.entity";

/** 决议视图。 */
export class MeetingDecisionViewDto {
  @ApiProperty()
  text: string;

  @ApiPropertyOptional({ nullable: true })
  ownerUserId: string | null;
}

/** 行动项视图（含已生成任务 id）。 */
export class MeetingActionItemViewDto {
  @ApiProperty()
  title: string;

  @ApiPropertyOptional({ nullable: true })
  ownerUserId: string | null;

  @ApiPropertyOptional({ nullable: true })
  dueAt: string | null;

  @ApiPropertyOptional({ nullable: true })
  taskId: string | null;
}

/** 会议纪要视图对象。 */
export class MeetingNoteViewDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  title: string;

  @ApiProperty()
  meetingAt: Date;

  @ApiProperty()
  organizerUserId: string;

  @ApiProperty({ type: [String] })
  attendeeUserIds: string[];

  @ApiPropertyOptional({ nullable: true })
  agenda: string | null;

  @ApiPropertyOptional({ nullable: true })
  content: string | null;

  @ApiProperty({ type: [MeetingDecisionViewDto] })
  decisions: MeetingDecisionViewDto[];

  @ApiProperty({ type: [MeetingActionItemViewDto] })
  actionItems: MeetingActionItemViewDto[];

  @ApiProperty({ enum: ["draft", "final"] })
  status: MeetingNoteStatus;

  @ApiProperty()
  createdByUserId: string;

  @ApiProperty()
  createdAt: Date;

  @ApiProperty()
  updatedAt: Date;
}

/** 分页列表信封。 */
export class MeetingNoteListDto {
  @ApiProperty({ type: [MeetingNoteViewDto] })
  items: MeetingNoteViewDto[];

  @ApiProperty()
  total: number;

  @ApiProperty()
  page: number;

  @ApiProperty()
  pageSize: number;

  @ApiProperty()
  totalPages: number;
}

/** 行动项生成任务的结果。 */
export class MeetingActionItemTaskResultDto {
  @ApiProperty({ description: "行动项下标" })
  index: number;

  @ApiProperty({ description: "新建任务 id" })
  taskId: string;
}

/** Markdown 导出结果（内容即可直接复制 / 落盘 .md 的文本）。 */
export class MeetingNoteExportDto {
  @ApiProperty({ description: "建议下载文件名（meeting-note-<id>.md）" })
  fileName: string;

  @ApiProperty({
    description: "Markdown 正文（议程 / 内容 / 决议 / 行动项与任务链接）",
  })
  content: string;
}
