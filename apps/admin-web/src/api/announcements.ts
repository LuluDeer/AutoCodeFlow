/**
 * W7-1 公司公告与已读回执 API 客户端（后端前缀 `/api/announcements`）。
 *
 * `client` 的 baseURL 已含 `/api`，这里只写相对路径。类型定义在
 * `pages/announcements/types`——`src/api` 下的手写类型会被
 * `check-web-type-drift` 棘轮判成新增欠账。
 */
import { client } from './client';
import type {
  Announcement,
  AnnouncementListResponse,
  AnnouncementReadResult,
  AnnouncementUnreadCount,
  CreateAnnouncementPayload,
  ListAnnouncementsQuery,
  UpdateAnnouncementPayload,
} from '../pages/announcements/types';

/** 分页列出公告（默认只返回当前用户可见的已发布公告；ADMIN 可传 scope=all）。 */
export function listAnnouncements(
  params: ListAnnouncementsQuery = {},
  signal?: AbortSignal,
): Promise<AnnouncementListResponse> {
  return client.get<AnnouncementListResponse>('/announcements', { params, signal });
}

/** 读取公告详情；不可见与不存在同为 404。 */
export function getAnnouncement(id: string, signal?: AbortSignal): Promise<Announcement> {
  return client.get<Announcement>(`/announcements/${encodeURIComponent(id)}`, { signal });
}

/** 当前用户可见公告的未读数量。 */
export function unreadCount(signal?: AbortSignal): Promise<AnnouncementUnreadCount> {
  return client.get<AnnouncementUnreadCount>('/announcements/unread-count', { signal });
}

/** 创建公告草稿（仅管理员）。 */
export function createAnnouncement(body: CreateAnnouncementPayload): Promise<Announcement> {
  return client.post<Announcement>('/announcements', body);
}

/** 更新公告（仅管理员）；已归档返回 409 ANNOUNCEMENT_INVALID_STATE。 */
export function updateAnnouncement(
  id: string,
  body: UpdateAnnouncementPayload,
): Promise<Announcement> {
  return client.patch<Announcement>(`/announcements/${encodeURIComponent(id)}`, body);
}

/** 发布公告：draft → published；非 draft 返回 409。 */
export function publishAnnouncement(id: string): Promise<Announcement> {
  return client.post<Announcement>(`/announcements/${encodeURIComponent(id)}/publish`);
}

/** 归档公告：draft/published → archived；重复归档返回 409。 */
export function archiveAnnouncement(id: string): Promise<Announcement> {
  return client.post<Announcement>(`/announcements/${encodeURIComponent(id)}/archive`);
}

/** 删除公告及其已读回执（仅管理员）。 */
export function deleteAnnouncement(id: string): Promise<void> {
  return client.delete<void>(`/announcements/${encodeURIComponent(id)}`);
}

/** 标记公告已读（幂等）；不可见返回 404。 */
export function markAnnouncementRead(id: string): Promise<AnnouncementReadResult> {
  return client.post<AnnouncementReadResult>(
    `/announcements/${encodeURIComponent(id)}/read`,
  );
}
