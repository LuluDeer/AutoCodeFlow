import type { components } from "../types/generated/api-types";
import { client } from "./client";

/**
 * 站内通知中心 v1 · 用户收件箱 API（任务书 §2.2 B-1）。
 *
 * 后端来源：admin-api `UserNotificationController`（`@Controller("user-notifications")`，
 * 全局前缀 `/api`；JWT 当前用户，仅本人可见）。
 *
 * 类型口径：一律从生成 OpenAPI 合同 `components['schemas']` 派生（ARCH-23 单事实源），
 * 不手写镜像。生成物由切片 A 的 `openapi:export → gen:api-types` 产出；生成完成前
 * 这些引用会暂时报 TS2339（等待 A-NOTIFY-READY）。
 *
 * 权限口径：四个端点都要求登录 JWT（401 未登录）；后端按 `user_id` 裁剪行，
 * 他人通知返回 404，即「他人不可见」由 API 权限保证，前端不做本地过滤。
 */

/** 收件箱单行：`{id,kind,payload,readAt,createdAt}`。 */
export type UserNotificationItemDto =
  components["schemas"]["UserNotificationItemDto"];

/** 列表响应信封：`{data,total,page,pageSize}`。 */
export type UserNotificationListDto =
  components["schemas"]["UserNotificationListDto"];

/** 未读计数响应：`{count}`。 */
export type UserNotificationUnreadCountDto =
  components["schemas"]["UserNotificationUnreadCountDto"];

/** 单条已读响应：后端返回标记后的完整行（同 Item 五字段）。 */
export type UserNotificationReadResultDto =
  components["schemas"]["UserNotificationReadResultDto"];

/** 全部已读响应：`{updated:number}`。 */
export type UserNotificationReadAllResultDto =
  components["schemas"]["UserNotificationReadAllResultDto"];

/**
 * GET /api/user-notifications?page&pageSize
 * 当前用户通知，createdAt DESC；分页后端钳制 page≥1、pageSize 20/100。
 */
export function listUserNotifications(params?: {
  page?: number;
  pageSize?: number;
}): Promise<UserNotificationListDto> {
  return client.get("/user-notifications", { params });
}

/** GET /api/user-notifications/unread-count → `{count}`（read_at IS NULL）。 */
export function getUnreadCount(): Promise<UserNotificationUnreadCountDto> {
  return client.get("/user-notifications/unread-count");
}

/**
 * POST /api/user-notifications/:id/read
 * 仅本人行可标记；幂等（已读直接返回当前 readAt）。
 */
export function markNotificationRead(
  id: string,
): Promise<UserNotificationReadResultDto> {
  return client.post(`/user-notifications/${encodeURIComponent(id)}/read`, {});
}

/** POST /api/user-notifications/read-all → `{updated:number}`；仅本人行。 */
export function markAllNotificationsRead(): Promise<UserNotificationReadAllResultDto> {
  return client.post("/user-notifications/read-all", {});
}
