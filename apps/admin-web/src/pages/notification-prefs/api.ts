/**
 * 个人通知偏好（DND / 每日摘要）API。
 *
 * 后端来源：admin-api `NotificationPrefsController`（`@Controller("notification-prefs")`，
 * 全局前缀 `/api`；JWT 当前用户，端点只认当前用户 id，不接受他人 userId 入参）。
 *
 * reject 形态：client 响应拦截器把 reject 值统一成响应体本身（带可选 `errorCode` /
 * `message`），页面 catch 用 `showApiError` / `getErrMsg` 归一。
 */
import { client } from '../../api/client';

/** 偏好读模型（与后端 `NotificationPrefsViewDto` 一一对应）。 */
export interface NotificationPrefsView {
  userId: number;
  /** 是否启用每日免打扰窗口。 */
  dndEnabled: boolean;
  /** 窗口起点本地时间 `HH:mm`，未设置为 null。 */
  dndStart: string | null;
  /** 窗口终点本地时间 `HH:mm`，未设置为 null。 */
  dndEnd: string | null;
  /** IANA 时区，默认 `Asia/Shanghai`。 */
  timezone: string;
  /** 手动临时免打扰截止时刻（ISO 8601），未设置为 null。 */
  dndUntil: string | null;
  /** critical 级通知 DND 期间是否仍放行。 */
  allowCritical: boolean;
  /** 是否启用每日摘要。 */
  digestEnabled: boolean;
  /** 摘要发送本地时间 `HH:mm`，默认 `09:00`。 */
  digestTime: string;
  /** 上一次成功汇总时刻，未汇总为 null。 */
  lastDigestAt: string | null;
  /** 个人静默的通知类别/前缀列表（如 `employee.duty.*`；旧响应缺席时按空数组处理）。 */
  mutedKinds?: string[];
}

/** 偏好更新载荷（全部可选；缺省字段保持原值）。 */
export interface UpdatePrefsPayload {
  dndEnabled?: boolean;
  dndStart?: string | null;
  dndEnd?: string | null;
  timezone?: string;
  dndUntil?: string | null;
  allowCritical?: boolean;
  digestEnabled?: boolean;
  digestTime?: string;
  mutedKinds?: string[];
}

/** GET /api/notification-prefs/me —— 我的通知偏好（无记录返回系统默认值）。 */
export function getMyPrefs(): Promise<NotificationPrefsView> {
  return client.get('/notification-prefs/me');
}

/** PUT /api/notification-prefs/me —— 新建 / 全量更新我的通知偏好。 */
export function putMyPrefs(body: UpdatePrefsPayload): Promise<NotificationPrefsView> {
  return client.put('/notification-prefs/me', body);
}

/** PATCH /api/notification-prefs/me —— 局部更新我的通知偏好。 */
export function patchMyPrefs(body: UpdatePrefsPayload): Promise<NotificationPrefsView> {
  return client.patch('/notification-prefs/me', body);
}

/** POST /api/notification-prefs/me/clear-manual-dnd —— 清除手动临时免打扰（dndUntil 置 null）。 */
export function clearManualDnd(): Promise<NotificationPrefsView> {
  return client.post('/notification-prefs/me/clear-manual-dnd', {});
}
