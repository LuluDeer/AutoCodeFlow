import { client } from '../../api/client';
import type {
  AlertLogStatus,
  AlertRouteLog,
  AlertRouteRule,
  CreateOverrideBody,
  CreateRuleBody,
  CreateScheduleBody,
  CurrentOncall,
  OncallOverride,
  OncallSchedule,
  RouteAlertBody,
  RouteAlertResult,
  UpdateRuleBody,
  UpdateScheduleBody,
} from './types';

/**
 * W3-5 值班表 / 告警路由 · API 客户端。
 *
 * 后端来源：admin-api/src/modules/oncall/oncall.controller.ts
 * （`@Controller("oncall")`，全局前缀 `/api`；全部 ADMIN-only）。
 */

/** GET /oncall/schedules 值班表列表（含成员顺序）。 */
export function listSchedules(): Promise<OncallSchedule[]> {
  return client.get('/oncall/schedules');
}

/** POST /oncall/schedules 新建值班表。 */
export function createSchedule(body: CreateScheduleBody): Promise<OncallSchedule> {
  return client.post('/oncall/schedules', body);
}

/** PATCH /oncall/schedules/:id 更新值班表。 */
export function updateSchedule(
  id: string,
  body: UpdateScheduleBody,
): Promise<OncallSchedule> {
  return client.patch(`/oncall/schedules/${encodeURIComponent(id)}`, body);
}

/** DELETE /oncall/schedules/:id 删除值班表（级联成员 / 覆盖窗口）。 */
export function deleteSchedule(id: string): Promise<void> {
  return client.delete(`/oncall/schedules/${encodeURIComponent(id)}`);
}

/** GET /oncall/schedules/:id/overrides 覆盖窗口列表。 */
export function listOverrides(scheduleId: string): Promise<OncallOverride[]> {
  return client.get(`/oncall/schedules/${encodeURIComponent(scheduleId)}/overrides`);
}

/** POST /oncall/overrides 新增覆盖窗口。 */
export function createOverride(body: CreateOverrideBody): Promise<OncallOverride> {
  return client.post('/oncall/overrides', body);
}

/** GET /oncall/alert-rules 路由规则列表（优先级降序）。 */
export function listRules(): Promise<AlertRouteRule[]> {
  return client.get('/oncall/alert-rules');
}

/** POST /oncall/alert-rules 新建规则。 */
export function createRule(body: CreateRuleBody): Promise<AlertRouteRule> {
  return client.post('/oncall/alert-rules', body);
}

/** PATCH /oncall/alert-rules/:id 更新规则。 */
export function updateRule(id: string, body: UpdateRuleBody): Promise<AlertRouteRule> {
  return client.patch(`/oncall/alert-rules/${encodeURIComponent(id)}`, body);
}

/** DELETE /oncall/alert-rules/:id 删除规则。 */
export function deleteRule(id: string): Promise<void> {
  return client.delete(`/oncall/alert-rules/${encodeURIComponent(id)}`);
}

/** GET /oncall/current?scheduleId= 当前值班人（单表或缺省全部启用表）。 */
export function getCurrent(scheduleId?: string): Promise<CurrentOncall[]> {
  return client.get('/oncall/current', {
    params: scheduleId ? { scheduleId } : undefined,
  });
}

/** GET /oncall/alerts?status=&limit= 告警路由日志列表（支持按 status 过滤）。 */
export function listAlertLogs(params?: {
  status?: AlertLogStatus;
  limit?: number;
}): Promise<AlertRouteLog[]> {
  return client.get('/oncall/alerts', {
    params: params?.status || params?.limit ? params : undefined,
  });
}

/** POST /oncall/alerts 上报告警：规则匹配 → 冷却去重 → 路由投递。 */
export function routeAlert(body: RouteAlertBody): Promise<RouteAlertResult> {
  return client.post('/oncall/alerts', body);
}

/** POST /oncall/alerts/:id/ack 确认告警（阻断后续升级）。 */
export function ackAlert(id: string): Promise<AlertRouteLog> {
  return client.post(`/oncall/alerts/${encodeURIComponent(id)}/ack`);
}
