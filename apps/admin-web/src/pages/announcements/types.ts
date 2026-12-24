/**
 * W7-1 公司公告与已读回执前端契约类型（对齐后端 `modules/announcements`）。
 *
 * 字段名与后端实体 / DTO 逐字一致；类型刻意放在页面目录而不是 `src/api`：
 * `check-web-type-drift` 棘轮把 `src/api` 下的手写类型视为新欠账。
 */

/** 公告状态（与后端 CHECK 约束 / DTO 白名单同口径）。 */
export type AnnouncementStatus = 'draft' | 'published' | 'archived';

/** 公告优先级。 */
export type AnnouncementPriority = 'normal' | 'important' | 'urgent';

/** 公告受众类型。 */
export type AnnouncementAudienceType = 'all' | 'role' | 'project';

/** 公告视图（对齐 `AnnouncementViewDto`）。 */
export interface Announcement {
  id: string;
  title: string;
  content: string;
  category: string | null;
  priority: AnnouncementPriority;
  audienceType: AnnouncementAudienceType;
  audienceRoles: string[];
  audienceProjectIds: string[];
  status: AnnouncementStatus;
  pinned: boolean;
  publishedAt: string | null;
  expiresAt: string | null;
  createdByUserId: string;
  createdAt: string;
  updatedAt: string;
  read: boolean;
}

/** 分页列表信封（对齐 `AnnouncementListDto`）。 */
export interface AnnouncementListResponse {
  items: Announcement[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

/** 未读数量（对齐 `AnnouncementUnreadCountDto`）。 */
export interface AnnouncementUnreadCount {
  count: number;
}

/** 已读回执写入结果（对齐 `AnnouncementReadResultDto`）。 */
export interface AnnouncementReadResult {
  announcementId: string;
  readAt: string;
}

/** 新建请求体（对齐 `CreateAnnouncementDto`）。 */
export interface CreateAnnouncementPayload {
  title: string;
  content: string;
  category?: string | null;
  priority?: AnnouncementPriority;
  audienceType?: AnnouncementAudienceType;
  audienceRoles?: string[];
  audienceProjectIds?: string[];
  pinned?: boolean;
  expiresAt?: string | null;
}

/** 更新请求体（对齐 `UpdateAnnouncementDto`；字段缺省 = 保留旧值）。 */
export type UpdateAnnouncementPayload = Partial<CreateAnnouncementPayload>;

/** 列表查询参数。 */
export interface ListAnnouncementsQuery {
  page?: number;
  pageSize?: number;
  status?: AnnouncementStatus;
  category?: string;
  pinned?: boolean;
  scope?: 'visible' | 'all';
}
