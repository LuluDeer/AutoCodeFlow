/**
 * Scheduled Proactive Briefings Studio types, constants, and pure display helpers.
 *
 * Mirrors `apps/admin-api/src/modules/briefing-schedules/dto/briefing-schedules.dto.ts`
 * and `entities/briefing-schedule.entity.ts`. Re-exported via `export type` from
 * `apps/admin-web/src/api/briefingSchedules.ts` to keep `check-web-type-drift` at 0.
 */

export type BiFn = (zh: string, en: string) => string;

export const BRIEFING_DIGEST_KINDS = [
  'ops_briefing',
  'cost_anomaly',
  'failure_pareto',
  'duty_summary',
] as const;

export type BriefingDigestKind = (typeof BRIEFING_DIGEST_KINDS)[number];

export const BRIEFING_DELIVERY_CHANNELS = [
  'inbox',
  'webhook',
  'im_route',
  'email',
] as const;

export type BriefingDeliveryChannel =
  (typeof BRIEFING_DELIVERY_CHANNELS)[number];

export const BRIEFING_RUN_STATUSES = [
  'sent',
  'skipped_quiet',
  'failed',
  'dry_run',
] as const;

export type BriefingRunStatus = (typeof BRIEFING_RUN_STATUSES)[number];

export const BRIEFING_DEFAULT_WINDOW_HOURS = 24;
export const BRIEFING_MIN_WINDOW_HOURS = 1;
export const BRIEFING_MAX_WINDOW_HOURS = 168;
export const BRIEFING_DEFAULT_TIMEZONE = 'Asia/Shanghai';

export const BRIEFING_WINDOW_HOUR_PRESETS = [6, 24, 72, 168] as const;

export interface BriefingCronPreset {
  key: string;
  cronExpr: string;
  labelZh: string;
  labelEn: string;
  descZh: string;
  descEn: string;
}

export const BRIEFING_CRON_PRESETS: readonly BriefingCronPreset[] = [
  {
    key: 'daily_09',
    cronExpr: '0 9 * * *',
    labelZh: '每日 09:00',
    labelEn: 'Daily 09:00',
    descZh: '每天上午 09:00 推送例行运维早报',
    descEn: 'Every day at 09:00 local schedule time',
  },
  {
    key: 'shift_08_20',
    cronExpr: '0 8,20 * * *',
    labelZh: '换班 08:00/20:00',
    labelEn: 'Shift 08:00/20:00',
    descZh: '早晚 08:00 与 20:00 值守交接',
    descEn: 'Twice daily at 08:00 and 20:00 for shift handoff',
  },
  {
    key: 'weekly_mon_09',
    cronExpr: '0 9 * * 1',
    labelZh: '每周一 09:00',
    labelEn: 'Weekly Mon 09:00',
    descZh: '每周一上午 09:00 汇总周度趋势',
    descEn: 'Every Monday at 09:00 for weekly review',
  },
  {
    key: 'workdays_09',
    cronExpr: '0 9 * * 1-5',
    labelZh: '工作日 09:00',
    labelEn: 'Weekdays 09:00',
    descZh: '周一至周五上午 09:00 推送',
    descEn: 'Monday through Friday at 09:00',
  },
] as const;

export const COMMON_BRIEFING_TIMEZONES: readonly string[] = [
  'Asia/Shanghai',
  'UTC',
  'Asia/Singapore',
  'Asia/Tokyo',
  'America/New_York',
  'America/Los_Angeles',
  'Europe/London',
  'Europe/Berlin',
] as const;

export interface ListBriefingSchedulesQuery {
  digestKind?: BriefingDigestKind;
  deliveryChannel?: BriefingDeliveryChannel;
  enabled?: boolean;
  projectId?: string;
  limit?: number;
  offset?: number;
}

export interface BriefingScheduleView {
  id: string;
  name: string;
  digestKind: BriefingDigestKind;
  enabled: boolean;
  cronExpr: string;
  timezone: string;
  windowHours: number;
  projectId: string | null;
  deliveryChannel: BriefingDeliveryChannel;
  deliveryTarget: string;
  deliveryTargetMasked: boolean;
  onlyIfAnomalies: boolean;
  lastRunAt: string | null;
  lastStatus: BriefingRunStatus | null;
  lastSummary: string | null;
  createdBy: number | null;
  createdAt: string;
  updatedAt: string;
  nextRunAt: string | null;
  nextRunsPreview: string[];
}

export interface BriefingScheduleListResponse {
  items: BriefingScheduleView[];
  total: number;
}

export interface CreateBriefingSchedulePayload {
  name: string;
  digestKind: BriefingDigestKind;
  enabled?: boolean;
  cronExpr: string;
  timezone?: string;
  windowHours?: number;
  projectId?: string | null;
  deliveryChannel: BriefingDeliveryChannel;
  deliveryTarget: string;
  onlyIfAnomalies?: boolean;
}

export interface UpdateBriefingSchedulePayload {
  name?: string;
  digestKind?: BriefingDigestKind;
  enabled?: boolean;
  cronExpr?: string;
  timezone?: string;
  windowHours?: number;
  projectId?: string | null;
  deliveryChannel?: BriefingDeliveryChannel;
  deliveryTarget?: string;
  onlyIfAnomalies?: boolean;
}

export interface DeleteBriefingScheduleResponse {
  deleted: boolean;
  id: string;
}

export interface BriefingDigestPreviewResponse {
  scheduleId: string;
  digestKind: BriefingDigestKind;
  windowHours: number;
  hasAnomalies: boolean;
  wouldSkipQuiet: boolean;
  headline: string;
  markdown: string;
  metrics: Record<string, unknown>;
  generatedAt: string;
}

export interface BriefingScheduleRunNowResponse {
  scheduleId: string;
  digestKind: BriefingDigestKind;
  windowHours: number;
  deliveryChannel: BriefingDeliveryChannel;
  deliveryTarget: string;
  status: BriefingRunStatus;
  delivered: boolean;
  hasAnomalies: boolean;
  reason: string | null;
  headline: string;
  markdown: string;
  metrics: Record<string, unknown>;
  executedAt: string;
  error: string | null;
}

export interface ProjectOption {
  id: string;
  name: string;
}

export function digestKindLabel(kind: BriefingDigestKind, bi: BiFn): string {
  switch (kind) {
    case 'ops_briefing':
      return bi('运维总览简报', 'Ops Briefing');
    case 'cost_anomaly':
      return bi('成本异常简报', 'Cost Anomaly');
    case 'failure_pareto':
      return bi('失败帕累托分析', 'Failure Pareto');
    case 'duty_summary':
      return bi('值守巡检摘要', 'Duty Summary');
  }
}

export function digestKindDescription(
  kind: BriefingDigestKind,
  bi: BiFn,
): string {
  switch (kind) {
    case 'ops_briefing':
      return bi(
        '汇总执行通过率、待审批积压、会话异常与触发运行态',
        'Executions pass rate, pending approvals, sessions, and trigger health',
      );
    case 'cost_anomaly':
      return bi(
        '对比当前窗口与基线 Token/调用消耗，标记超预算与限额拒绝',
        'Compare token and call volume against baseline and highlight budget breaches',
      );
    case 'failure_pareto':
      return bi(
        '聚焦高频失败任务 Top 榜与主要错误根因分布',
        'Top failing tasks and dominant failure cause breakdown',
      );
    case 'duty_summary':
      return bi(
        '汇总值守触发器运行、失败巡检项与待审批工具积压',
        'Duty trigger runs, failing monitors, and pending approval backlog',
      );
  }
}

export function digestKindTagColor(kind: BriefingDigestKind): string {
  switch (kind) {
    case 'ops_briefing':
      return 'blue';
    case 'cost_anomaly':
      return 'gold';
    case 'failure_pareto':
      return 'volcano';
    case 'duty_summary':
      return 'purple';
  }
}

export function deliveryChannelLabel(
  channel: BriefingDeliveryChannel,
  bi: BiFn,
): string {
  switch (channel) {
    case 'inbox':
      return bi('站内收件箱', 'Inbox');
    case 'webhook':
      return bi('出站 Webhook', 'Webhook');
    case 'im_route':
      return bi('IM 路由', 'IM Route');
    case 'email':
      return bi('电子邮件', 'Email');
  }
}

export function deliveryChannelTagColor(
  channel: BriefingDeliveryChannel,
): string {
  switch (channel) {
    case 'inbox':
      return 'geekblue';
    case 'webhook':
      return 'cyan';
    case 'im_route':
      return 'green';
    case 'email':
      return 'purple';
  }
}

export function deliveryTargetPlaceholder(
  channel: BriefingDeliveryChannel,
  bi: BiFn,
): string {
  switch (channel) {
    case 'inbox':
      return bi('admins / self / user:1 / users:1,2', 'admins / self / user:1 / users:1,2');
    case 'webhook':
      return 'https://hooks.example.com/services/briefing';
    case 'im_route':
      return bi('规则 UUID 或 platform:chatId', 'Route UUID or platform:chatId');
    case 'email':
      return 'ops-oncall@example.com, sre@example.com';
  }
}

export function deliveryTargetHint(
  channel: BriefingDeliveryChannel,
  bi: BiFn,
): string {
  switch (channel) {
    case 'inbox':
      return bi(
        '支持 admins（全体管理员）、self、user:<id> 或 users:<id1,id2>',
        'Supports admins, self, user:<id>, or users:<id1,id2>',
      );
    case 'webhook':
      return bi(
        '仅允许 HTTPS 公网地址（后端执行 SSRF 校验并自动脱敏凭据）',
        'Requires HTTPS URL (validated against SSRF and redacted in responses)',
      );
    case 'im_route':
      return bi(
        '填写已配置通道规则 UUID、platform:chatId 或平台标识',
        'Enter configured channel rule UUID, platform:chatId, or platform name',
      );
    case 'email':
      return bi(
        '多个收件人邮箱以英文逗号分隔',
        'Separate multiple recipient email addresses with commas',
      );
  }
}

export function runStatusLabel(
  status: BriefingRunStatus | null,
  bi: BiFn,
): string {
  if (!status) return bi('尚未执行', 'Never Run');
  switch (status) {
    case 'sent':
      return bi('已发送', 'Sent');
    case 'skipped_quiet':
      return bi('无异常静默跳过', 'Skipped Quiet');
    case 'failed':
      return bi('投递失败', 'Failed');
    case 'dry_run':
      return bi('试运行', 'Dry Run');
  }
}

export function runStatusTagColor(status: BriefingRunStatus | null): string {
  if (!status) return 'default';
  switch (status) {
    case 'sent':
      return 'success';
    case 'skipped_quiet':
      return 'processing';
    case 'failed':
      return 'error';
    case 'dry_run':
      return 'blue';
  }
}

export function isBasicCron5Field(raw: string): boolean {
  const parts = raw.trim().split(/\s+/);
  if (parts.length !== 5) return false;
  return parts.every((field) => /^[\d*,\-/]+$/.test(field));
}
