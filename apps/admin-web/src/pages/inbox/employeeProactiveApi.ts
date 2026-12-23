/**
 * 数字员工主动汇报的页面私有读/写层（R39 前端入口）。
 *
 * 为什么放在 `pages/inbox/` 而不是共享的 `src/api/`: 本轮只被收件箱的主动汇报
 * 区块消费，且共享目录被其他切片独占。报文形状全部**派生自生成合同**
 * （`components['schemas']`），不手写镜像——后端把 `status` 枚举改名时这里跟着红，
 * 而不是静默读到 undefined。
 *
 * 契约（admin-api employee-proactive.controller.ts，全局前缀 /api）：
 *   · GET  /employee-proactive/:employeeId/mute     → EmployeeProactiveMuteDto
 *   · PUT  /employee-proactive/:employeeId/mute     → EmployeeProactiveMuteDto（幂等）
 *   · GET  /employee-proactive/:employeeId/reports  → { data, total, page, pageSize }
 *
 * 列表信封是 `data` 而不是 `items`（`EmployeeProactiveReportListDto`）；这里同时接受
 * `items`，读完由 parsePageResponse 做运行时校验——读坏了抛错，不静默变空态。
 */
import { client } from '../../api/client';
import { parsePageResponse } from '../../api/pagination';
import type { components } from '../../types/generated/api-types';

/** 静音开关读/写回执。 */
export type ProactiveMute = components['schemas']['EmployeeProactiveMuteDto'];

/** 一条主动汇报记录（含被抑制的行）。 */
export type ProactiveReport = components['schemas']['EmployeeProactiveReportItemDto'];

/** 记录状态：已发送 / 因频率上限抑制 / 因用户静音抑制。 */
export type ProactiveReportStatus = ProactiveReport['status'];

/** 列表查询参数（后端默认 page=1、pageSize=20，上限 100）。 */
export interface ProactiveReportQuery {
  page?: number;
  pageSize?: number;
  status?: ProactiveReportStatus;
}

/** 归一化后的列表页（信封字段已校验，不会出现 undefined）。 */
export interface ProactiveReportPage {
  items: ProactiveReport[];
  total: number;
  page: number;
  pageSize: number;
}

/** GET /api/employee-proactive/:employeeId/mute */
export function getProactiveMute(employeeId: string, signal?: AbortSignal): Promise<ProactiveMute> {
  return client.get(
    `/employee-proactive/${encodeURIComponent(employeeId)}/mute`,
    signal ? { signal } : undefined,
  );
}

/** PUT /api/employee-proactive/:employeeId/mute，body `{ muted }`（幂等）。 */
export function setProactiveMute(employeeId: string, muted: boolean): Promise<ProactiveMute> {
  return client.put(`/employee-proactive/${encodeURIComponent(employeeId)}/mute`, { muted });
}

/** GET /api/employee-proactive/:employeeId/reports?status&page&pageSize */
export async function listProactiveReports(
  employeeId: string,
  query: ProactiveReportQuery = {},
  signal?: AbortSignal,
): Promise<ProactiveReportPage> {
  const raw = await client.get(
    `/employee-proactive/${encodeURIComponent(employeeId)}/reports`,
    signal ? { params: query, signal } : { params: query },
  );
  const envelope = parsePageResponse<ProactiveReport>(
    raw,
    { module: 'inbox.proactiveReports', endpoint: 'GET /employee-proactive/:id/reports' },
    { itemsKeys: ['data', 'items'] },
  );
  return {
    items: envelope.items,
    total: envelope.total,
    page: envelope.page ?? query.page ?? 1,
    pageSize: envelope.pageSize ?? query.pageSize ?? 20,
  };
}
