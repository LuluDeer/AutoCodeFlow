/**
 * W6-10 会议纪要与行动项 API 客户端（后端前缀 `/api/meeting-notes`）。
 *
 * `client` 的 baseURL 已含 `/api`，这里只写相对路径。类型定义在
 * `pages/meeting-notes/types`——`src/api` 下的手写类型会被
 * `check-web-type-drift` 棘轮判成新增欠账。
 */
import { client } from './client';
import type {
  CreateMeetingNotePayload,
  ListMeetingNotesQuery,
  MeetingActionItemTaskResult,
  MeetingNote,
  MeetingNoteExport,
  MeetingNoteListResponse,
  UpdateMeetingNotePayload,
} from '../pages/meeting-notes/types';

/** 分页列出可见纪要（非管理员只返回自己组织 / 创建 / 参与的）。 */
export function listMeetingNotes(
  params: ListMeetingNotesQuery = {},
  signal?: AbortSignal,
): Promise<MeetingNoteListResponse> {
  return client.get<MeetingNoteListResponse>('/meeting-notes', { params, signal });
}

/** 读取纪要详情；不可见与不存在同为 404。 */
export function getMeetingNote(id: string, signal?: AbortSignal): Promise<MeetingNote> {
  return client.get<MeetingNote>(`/meeting-notes/${encodeURIComponent(id)}`, { signal });
}

/** 新建纪要（默认 draft）。 */
export function createMeetingNote(body: CreateMeetingNotePayload): Promise<MeetingNote> {
  return client.post<MeetingNote>('/meeting-notes', body);
}

/** 更新纪要内容；已完成（final）返回 409 MEETING_NOTES_INVALID_STATE。 */
export function updateMeetingNote(
  id: string,
  body: UpdateMeetingNotePayload,
): Promise<MeetingNote> {
  return client.patch<MeetingNote>(`/meeting-notes/${encodeURIComponent(id)}`, body);
}

/** 删除纪要（仅组织者 / 创建者 / 管理员）。 */
export function deleteMeetingNote(id: string): Promise<void> {
  return client.delete<void>(`/meeting-notes/${encodeURIComponent(id)}`);
}

/** 完成纪要：draft → final；重复完成返回 409。 */
export function finalizeMeetingNote(id: string): Promise<MeetingNote> {
  return client.post<MeetingNote>(`/meeting-notes/${encodeURIComponent(id)}/finalize`);
}

/** 为第 `index` 个行动项生成任务并回填 taskId；越界 400。 */
export function createTaskForActionItem(
  id: string,
  index: number,
): Promise<MeetingActionItemTaskResult> {
  return client.post<MeetingActionItemTaskResult>(
    `/meeting-notes/${encodeURIComponent(id)}/action-items/${index}/task`,
  );
}

/** 导出 Markdown 文本（供复制 / 下载）。 */
export function exportMeetingNote(id: string): Promise<MeetingNoteExport> {
  return client.get<MeetingNoteExport>(`/meeting-notes/${encodeURIComponent(id)}/export`);
}
