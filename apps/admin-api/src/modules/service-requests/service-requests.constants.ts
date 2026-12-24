/**
 * W7-8：服务台申请单（`service-requests`）域常量。
 *
 * 与迁移 1790000000311 的 CHECK 约束、DTO 白名单、前端状态/类型词表同口径。
 */

/** 模板动态字段类型白名单（封闭枚举）。 */
export const SERVICE_REQUEST_FIELD_TYPES = [
  "text",
  "textarea",
  "number",
  "select",
  "date",
  "checkbox",
] as const;
export type ServiceRequestFieldType =
  (typeof SERVICE_REQUEST_FIELD_TYPES)[number];

/** 申请单状态封闭枚举（与迁移 CHECK 约束同口径）。 */
export const SERVICE_REQUEST_STATUSES = [
  "submitted",
  "approved",
  "rejected",
  "in_progress",
  "fulfilled",
  "cancelled",
] as const;
export type ServiceRequestStatus = (typeof SERVICE_REQUEST_STATUSES)[number];

/** 事件时间线动作（append-only，与状态迁移一一对应）。 */
export const SERVICE_REQUEST_EVENT_ACTIONS = [
  "submitted",
  "approved",
  "rejected",
  "started",
  "fulfilled",
  "cancelled",
] as const;
export type ServiceRequestEventAction =
  (typeof SERVICE_REQUEST_EVENT_ACTIONS)[number];

/** 列表视角：mine = 我提交的；all = 全量（仅 ADMIN 生效）。 */
export const SERVICE_REQUEST_SCOPES = ["mine", "all"] as const;
export type ServiceRequestScope = (typeof SERVICE_REQUEST_SCOPES)[number];

/** 模板名上限（与 `name varchar(160)` 一致）。 */
export const SERVICE_REQUEST_NAME_MAX = 160;
export const SERVICE_REQUEST_DESCRIPTION_MAX = 5000;
export const SERVICE_REQUEST_CATEGORY_MAX = 64;
export const SERVICE_REQUEST_ICON_MAX = 64;
export const SERVICE_REQUEST_SLA_HOURS_MIN = 1;
export const SERVICE_REQUEST_SLA_HOURS_MAX = 8760;

/** 模板字段定义上限。 */
export const SERVICE_REQUEST_FIELDS_MAX = 50;
export const SERVICE_REQUEST_FIELD_KEY_MAX = 64;
export const SERVICE_REQUEST_FIELD_LABEL_MAX = 120;
export const SERVICE_REQUEST_FIELD_PLACEHOLDER_MAX = 200;
export const SERVICE_REQUEST_FIELD_OPTIONS_MAX = 50;
export const SERVICE_REQUEST_FIELD_OPTION_MAX = 120;

/** 申请标题 / 备注上限。 */
export const SERVICE_REQUEST_TITLE_MAX = 200;
export const SERVICE_REQUEST_NOTE_MAX = 500;
export const SERVICE_REQUEST_USER_ID_MAX = 64;

/** 模板字段定义（jsonb 元素形状）。 */
export interface ServiceRequestField {
  key: string;
  label: string;
  type: ServiceRequestFieldType;
  required?: boolean;
  options?: string[];
  placeholder?: string;
}
