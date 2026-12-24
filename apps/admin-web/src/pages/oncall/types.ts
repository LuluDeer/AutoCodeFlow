/**
 * W3-5 值班表 / 告警路由 · 前端本地类型契约。
 *
 * 后端 DTO 位于 admin-api/src/modules/oncall/dto/oncall.dto.ts；本切片不跑
 * OpenAPI 类型生成，页面侧维护本地镜像，字段名与后端 DTO / 实体逐字对齐。
 */

/** 轮换周期（封闭枚举，对齐后端 ROTATION_PERIODS）。 */
export type RotationPeriod = 'daily' | 'weekly';

/** 告警严重级别（对齐后端 ALERT_SEVERITIES）。 */
export type AlertSeverity = 'info' | 'warning' | 'critical';

/** 告警路由渠道（对齐后端 ALERT_ROUTE_CHANNELS）。 */
export type AlertRouteChannel =
  | 'dingtalk'
  | 'feishu'
  | 'wecom'
  | 'webhook'
  | 'email'
  | 'slack'
  | 'inbox';

/** 告警记录状态机（对齐后端 ALERT_LOG_STATUSES）。 */
export type AlertLogStatus =
  | 'routed'
  | 'acknowledged'
  | 'escalated'
  | 'deduped'
  | 'unmatched';

/** 值班表成员（有序子表，position 从 0 起）。 */
export interface OncallMember {
  id: string;
  scheduleId: string;
  userId: number;
  position: number;
}

/** 值班覆盖窗口（半开区间 [startsAt, endsAt)）。 */
export interface OncallOverride {
  id: string;
  scheduleId: string;
  userId: number;
  startsAt: string;
  endsAt: string;
  reason: string | null;
}

/** 值班表视图（列表含成员顺序；详情另含覆盖窗口）。 */
export interface OncallSchedule {
  id: string;
  name: string;
  timezone: string;
  rotationPeriod: RotationPeriod;
  anchorAt: string;
  enabled: boolean;
  members: OncallMember[];
  overrides?: OncallOverride[];
  createdAt: string;
  updatedAt: string;
}

/** 告警路由规则视图。 */
export interface AlertRouteRule {
  id: string;
  name: string;
  minSeverity: AlertSeverity;
  keywords: string[];
  sourcePrefixes: string[];
  channels: AlertRouteChannel[];
  escalateAfterMinutes: number;
  cooldownMinutes: number;
  priority: number;
  escalateToUserId: number | null;
  scheduleId: string | null;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

/** 告警路由日志。 */
export interface AlertRouteLog {
  id: string;
  fingerprint: string;
  ruleId: string | null;
  ruleName: string | null;
  severity: AlertSeverity;
  source: string | null;
  title: string;
  oncallUserId: number | null;
  delivery: Record<string, string>;
  status: AlertLogStatus;
  dedupCount: number;
  ackedAt: string | null;
  escalatedAt: string | null;
  createdAt: string;
}

/** GET /oncall/current 单表当前值班解析结果。 */
export interface CurrentOncall {
  scheduleId: string;
  name: string;
  userId: number | null;
  nextRotationAt: string | null;
  via: 'override' | 'rotation' | 'none';
}

/** POST /oncall/schedules 请求体。 */
export interface CreateScheduleBody {
  name: string;
  timezone?: string;
  rotationPeriod: RotationPeriod;
  anchorAt: string;
  members: number[];
  enabled?: boolean;
}

/** PATCH /oncall/schedules/:id 请求体。 */
export type UpdateScheduleBody = Partial<CreateScheduleBody>;

/** POST /oncall/overrides 请求体。 */
export interface CreateOverrideBody {
  scheduleId: string;
  userId: number;
  startsAt: string;
  endsAt: string;
  reason?: string;
}

/** POST /oncall/alert-rules 请求体。 */
export interface CreateRuleBody {
  name: string;
  minSeverity?: AlertSeverity;
  keywords?: string[];
  sourcePrefixes?: string[];
  channels: AlertRouteChannel[];
  escalateAfterMinutes?: number;
  cooldownMinutes?: number;
  priority?: number;
  escalateToUserId?: number;
  scheduleId?: string;
  enabled?: boolean;
}

/** PATCH /oncall/alert-rules/:id 请求体。 */
export type UpdateRuleBody = Partial<CreateRuleBody>;

/** POST /oncall/alerts 请求体。 */
export interface RouteAlertBody {
  severity: AlertSeverity;
  source?: string;
  title: string;
}

/** POST /oncall/alerts 响应。 */
export interface RouteAlertResult {
  log: AlertRouteLog;
  deduped: boolean;
  routed: boolean;
}
