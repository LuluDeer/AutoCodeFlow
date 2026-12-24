/**
 * W6-10 会议纪要与行动项前端契约类型（对齐后端 `modules/meeting-notes`）。
 *
 * 字段名与后端实体 / DTO 逐字一致；类型刻意放在页面目录而不是 `src/api`：
 * `check-web-type-drift` 棘轮把 `src/api` 下的手写类型视为新欠账。
 */

/** 纪要状态（与后端 CHECK 约束 / DTO 白名单同口径）。 */
export type MeetingNoteStatus = 'draft' | 'final';

/** 决议条目。 */
export interface MeetingDecision {
  text: string;
  ownerUserId?: string | null;
}

/** 行动项（`taskId` 由「生成任务」端点回填）。 */
export interface MeetingActionItem {
  title: string;
  ownerUserId?: string | null;
  dueAt?: string | null;
  taskId?: string | null;
}

/** 纪要视图（对齐 `MeetingNoteViewDto`）。 */
export interface MeetingNote {
  id: string;
  title: string;
  meetingAt: string;
  organizerUserId: string;
  attendeeUserIds: string[];
  agenda: string | null;
  content: string | null;
  decisions: MeetingDecision[];
  actionItems: MeetingActionItem[];
  status: MeetingNoteStatus;
  createdByUserId: string;
  createdAt: string;
  updatedAt: string;
}

/** 分页列表信封（对齐 `MeetingNoteListDto`）。 */
export interface MeetingNoteListResponse {
  items: MeetingNote[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

/** 新建请求体（对齐 `CreateMeetingNoteDto`）。 */
export interface CreateMeetingNotePayload {
  title: string;
  meetingAt: string;
  organizerUserId?: string;
  attendeeUserIds?: string[];
  agenda?: string | null;
  content?: string | null;
  decisions?: MeetingDecision[];
  actionItems?: MeetingActionItem[];
}

/** 更新请求体（对齐 `UpdateMeetingNoteDto`；字段缺省 = 保留旧值）。 */
export type UpdateMeetingNotePayload = Partial<CreateMeetingNotePayload>;

/** 列表查询参数。 */
export interface ListMeetingNotesQuery {
  page?: number;
  pageSize?: number;
  mine?: boolean;
  from?: string;
  to?: string;
  status?: MeetingNoteStatus;
}

/** 行动项生成任务的结果（对齐 `MeetingActionItemTaskResultDto`）。 */
export interface MeetingActionItemTaskResult {
  index: number;
  taskId: string;
}

/** Markdown 导出结果（对齐 `MeetingNoteExportDto`）。 */
export interface MeetingNoteExport {
  fileName: string;
  content: string;
}

/** 结构化结论条目（对齐 `ConclusionItemDto`）。 */
export interface MeetingConclusionItem {
  text: string;
  ownerUserId?: string | null;
  dueAt?: string | null;
}

/** 风险条目（对齐 `ConclusionRiskDto`）。 */
export interface MeetingConclusionRisk extends MeetingConclusionItem {
  severity?: 'low' | 'medium' | 'high' | null;
}

/** 结构化结论视图（对齐 `MeetingConclusionViewDto`）。 */
export interface MeetingConclusion {
  id: string;
  noteId: string;
  summary: string;
  decisions: MeetingConclusionItem[];
  risks: MeetingConclusionRisk[];
  owners: MeetingConclusionItem[];
  nextSteps: MeetingConclusionItem[];
  degraded: boolean;
  degradedReason: string | null;
  finalized: boolean;
  finalizedAt: string | null;
  createdByUserId: string;
  createdAt: string;
  updatedAt: string;
}

/** 结构化结论写入载荷（对齐 `UpsertMeetingConclusionDto`）。 */
export interface UpsertMeetingConclusionPayload {
  summary: string;
  decisions?: MeetingConclusionItem[];
  risks?: MeetingConclusionRisk[];
  owners?: MeetingConclusionItem[];
  nextSteps?: MeetingConclusionItem[];
  degradedReason?: string | null;
}
