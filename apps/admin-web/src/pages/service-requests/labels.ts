/**
 * W7-8 服务台申请单：状态 / 字段类型 / 事件动作的展示映射。
 *
 * 仅存 i18n key 与 antd Tag 颜色，文案全部走 `useTranslation()`。
 */
import type {
  ServiceRequestEventAction,
  ServiceRequestFieldType,
  ServiceRequestStatus,
} from "./types";

export const SERVICE_REQUEST_STATUSES: ServiceRequestStatus[] = [
  "submitted",
  "approved",
  "rejected",
  "in_progress",
  "fulfilled",
  "cancelled",
];

export const SERVICE_REQUEST_FIELD_TYPES: ServiceRequestFieldType[] = [
  "text",
  "textarea",
  "number",
  "select",
  "date",
  "checkbox",
];

export const STATUS_LABEL_KEYS: Record<ServiceRequestStatus, string> = {
  submitted: "serviceRequests.status.submitted",
  approved: "serviceRequests.status.approved",
  rejected: "serviceRequests.status.rejected",
  in_progress: "serviceRequests.status.in_progress",
  fulfilled: "serviceRequests.status.fulfilled",
  cancelled: "serviceRequests.status.cancelled",
};

export const STATUS_COLORS: Record<ServiceRequestStatus, string> = {
  submitted: "gold",
  approved: "blue",
  rejected: "red",
  in_progress: "processing",
  fulfilled: "green",
  cancelled: "default",
};

export const FIELD_TYPE_LABEL_KEYS: Record<ServiceRequestFieldType, string> = {
  text: "serviceRequests.fieldType.text",
  textarea: "serviceRequests.fieldType.textarea",
  number: "serviceRequests.fieldType.number",
  select: "serviceRequests.fieldType.select",
  date: "serviceRequests.fieldType.date",
  checkbox: "serviceRequests.fieldType.checkbox",
};

export const EVENT_ACTION_LABEL_KEYS: Record<
  ServiceRequestEventAction,
  string
> = {
  submitted: "serviceRequests.event.submitted",
  approved: "serviceRequests.event.approved",
  rejected: "serviceRequests.event.rejected",
  started: "serviceRequests.event.started",
  fulfilled: "serviceRequests.event.fulfilled",
  cancelled: "serviceRequests.event.cancelled",
};
