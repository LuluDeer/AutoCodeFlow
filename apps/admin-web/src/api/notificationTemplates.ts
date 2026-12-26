import { client } from './client';

/**
 * Notification Templates API client (`/api/notification-templates`).
 * Matches backend DTOs in `apps/admin-api/src/modules/notification/templates`.
 */

export const NOTIFICATION_TEMPLATE_CHANNELS = [
  'all',
  'email',
  'feishu',
  'dingtalk',
  'wecom',
  'slack',
  'webhook',
] as const;

export type NotificationTemplateChannel =
  (typeof NOTIFICATION_TEMPLATE_CHANNELS)[number];

export const NOTIFICATION_TEMPLATE_FORMATS = [
  'markdown',
  'text',
  'html',
] as const;

export type NotificationTemplateFormat =
  (typeof NOTIFICATION_TEMPLATE_FORMATS)[number];

export const CORE_NOTIFICATION_EVENT_TYPES = [
  'task.failed',
  'task.succeeded',
  'approval.pending',
  'approval.escalated',
  'employee.duty_missed',
  'budget.threshold',
  'executor.offline',
] as const;

export type CoreNotificationEventType =
  (typeof CORE_NOTIFICATION_EVENT_TYPES)[number];

export type NotificationTemplateSource = 'custom' | 'builtin';

export type NotificationTemplateSampleValue =
  | string
  | number
  | boolean
  | null;

export const TEMPLATE_NAME_MAX_CHARS = 120;
export const TEMPLATE_TITLE_MAX_CHARS = 300;
export const TEMPLATE_BODY_MAX_CHARS = 16_000;

export interface EventVariableDescriptor {
  key: string;
  label: string;
  labelEn: string;
  description: string;
  required: boolean;
  example: string;
}

export interface NotificationEventCatalogItem {
  eventType: string;
  label: string;
  labelEn: string;
  description: string;
  descriptionEn: string;
  defaultFormat: NotificationTemplateFormat;
  variables: EventVariableDescriptor[];
}

export interface NotificationTemplateView {
  id: string | null;
  eventType: string;
  channel: NotificationTemplateChannel;
  name: string;
  titleTemplate: string;
  bodyTemplate: string;
  format: NotificationTemplateFormat;
  enabled: boolean;
  isDefault: boolean;
  source: NotificationTemplateSource;
  hasBuiltinDefault: boolean;
  titleTemplateEn: string | null;
  bodyTemplateEn: string | null;
  updatedBy: string | null;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface NotificationTemplateListResponse {
  items: NotificationTemplateView[];
  channels: NotificationTemplateChannel[];
  formats: NotificationTemplateFormat[];
  eventCatalog: NotificationEventCatalogItem[];
}

export interface ListNotificationTemplatesQuery {
  eventType?: string;
  channel?: NotificationTemplateChannel;
}

export interface UpsertNotificationTemplatePayload {
  name?: string;
  titleTemplate?: string;
  bodyTemplate?: string;
  format?: NotificationTemplateFormat;
  enabled?: boolean;
}

export interface ResetNotificationTemplateResponse {
  deleted: boolean;
  eventType: string;
  channel: NotificationTemplateChannel;
  fallbackTemplate: NotificationTemplateView | null;
}

export interface PreviewNotificationTemplatePayload {
  eventType: string;
  channel?: NotificationTemplateChannel;
  titleTemplate: string;
  bodyTemplate: string;
  format?: NotificationTemplateFormat;
  sampleVariables?: Record<string, NotificationTemplateSampleValue>;
  useDefaultSampleVariables?: boolean;
}

export interface PreviewNotificationTemplateResponse {
  eventType: string;
  channel: NotificationTemplateChannel;
  format: NotificationTemplateFormat;
  title: string;
  body: string;
  missingVariables: string[];
  unknownVariables: string[];
  referencedVariables: string[];
  valid: boolean;
}

export const NOTIFICATION_TEMPLATES_QUERY_KEY = ['notification-templates'] as const;

export const notificationTemplatesApi = {
  list: (query?: ListNotificationTemplatesQuery, signal?: AbortSignal) => {
    const params: Record<string, string> = {};
    if (query?.eventType) params.eventType = query.eventType;
    if (query?.channel) params.channel = query.channel;
    const hasParams = Object.keys(params).length > 0;
    const config: { params?: Record<string, string>; signal?: AbortSignal } = {};
    if (hasParams) config.params = params;
    if (signal) config.signal = signal;
    return Object.keys(config).length > 0
      ? client.get<NotificationTemplateListResponse>('/notification-templates', config)
      : client.get<NotificationTemplateListResponse>('/notification-templates');
  },

  upsert: (
    eventType: string,
    channel: NotificationTemplateChannel,
    payload: UpsertNotificationTemplatePayload,
  ) =>
    client.put<NotificationTemplateView>(
      `/notification-templates/${encodeURIComponent(eventType)}/${encodeURIComponent(channel)}`,
      payload,
    ),

  reset: (eventType: string, channel: NotificationTemplateChannel) =>
    client.delete<ResetNotificationTemplateResponse>(
      `/notification-templates/${encodeURIComponent(eventType)}/${encodeURIComponent(channel)}`,
    ),

  preview: (
    payload: PreviewNotificationTemplatePayload,
    signal?: AbortSignal,
  ) =>
    signal
      ? client.post<PreviewNotificationTemplateResponse>(
          '/notification-templates/preview',
          payload,
          { signal },
        )
      : client.post<PreviewNotificationTemplateResponse>(
          '/notification-templates/preview',
          payload,
        ),
};
