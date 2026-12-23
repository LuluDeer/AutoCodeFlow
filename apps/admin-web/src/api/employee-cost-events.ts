import type { components, operations } from '../types/generated/api-types';
import { client } from './client';

/**
 * P3-C · 决策 D-39「先做成本可见」前端契约：`employee_cost_event` 只读报表。
 *
 * 字段口径全部从生成的 OpenAPI 合同派生（ARCH-23 单事实源）：本文件**不写任何**
 * 字段镜像，`costReport` 的页面直接消费这里的类型别名。端点只有两条 GET，
 * 且均为 ADMIN-only（`/employee-cost-events` 与 `/employee-cost-events/summary`）。
 */

/** 列表一行（成本事件事实日志）。 */
export type CostEvent = components['schemas']['EmployeeCostEventDto'];

/** 分页信封（data / total / page / pageSize）。 */
export type CostEventList = components['schemas']['EmployeeCostEventListDto'];

/** 汇总响应（总额 / 条数 / 按层级 / 按天 + 实际生效窗口）。 */
export type CostSummary = components['schemas']['EmployeeCostEventSummaryDto'];

/** 按 scope 聚合的一行。 */
export type CostScopeTotal = components['schemas']['EmployeeCostEventScopeTotalDto'];

/** 按天聚合的一个点。 */
export type CostDayTotal = components['schemas']['EmployeeCostEventDayTotalDto'];

/**
 * 记账层级闭集（后端迁移 242 的 CHECK 约束词表）——从事件行合同取，不手写。
 *
 * 过滤参数同样**不做顶层别名**：`operations[...]['parameters']['query']` 直接内联在
 * 函数签名里（与 `api/employees.ts` 的 `getEmployeeTriggers` 同款）。理由：本守卫
 * 按 `components['schemas']` 判「合同派生」，`operations[...]` 的顶层别名会被算成
 * 手写类型；内联既保住合同派生，又不给漂移基线加豁免单。
 */
export type CostEventScope = components['schemas']['EmployeeCostEventDto']['scope'];

/**
 * GET /employee-cost-events（ADMIN-only，只读）。
 *
 * 分页参数由调用方显式传入（页面默认 20、上限 100）；此层不静默改写，
 * 避免「点第 2 页却悄悄回到第 1 页」这类假成功。
 */
export function listCostEvents(
  params: NonNullable<
    operations['EmployeeCostEventController_list']['parameters']['query']
  > = {},
  signal?: AbortSignal,
): Promise<CostEventList> {
  return client.get<CostEventList>('/employee-cost-events', {
    params,
    ...(signal ? { signal } : {}),
  });
}

/**
 * GET /employee-cost-events/summary（同一套过滤条件；SQL 聚合，无分页参数）。
 *
 * 过滤条件直接取**汇总端点**的 query 合同——它就是「list 的 query 去掉分页」，
 * 两份形状由后端同一基类保证，前端不再手写、也不做 Omit 复制。
 */
export function getCostSummary(
  params: NonNullable<
    operations['EmployeeCostEventController_summary']['parameters']['query']
  > = {},
  signal?: AbortSignal,
): Promise<CostSummary> {
  return client.get<CostSummary>('/employee-cost-events/summary', {
    params,
    ...(signal ? { signal } : {}),
  });
}

/** 导出文件名兜底：响应头缺失 / 反代吞掉 Content-Disposition 时使用。 */
const COST_EXPORT_DEFAULT_FILENAME = 'employee-cost-events.csv';

/**
 * 读响应头。共享 `client` 的响应拦截器把 AxiosResponse 拆成 data，
 * 头只在 per-request `transformResponse` 里还能看到（与 employees 导出同源）。
 */
function readResponseHeader(headers: unknown, name: string): string | undefined {
  if (!headers || typeof headers !== 'object') return undefined;
  const rec = headers as Record<string, unknown> & { get?: (n: string) => unknown };
  if (typeof rec.get === 'function') {
    const viaGet = rec.get(name);
    if (typeof viaGet === 'string' && viaGet) return viaGet;
  }
  const lower = name.toLowerCase();
  for (const key of Object.keys(rec)) {
    if (key.toLowerCase() === lower) {
      const value = rec[key];
      if (typeof value === 'string' && value) return value;
    }
  }
  return undefined;
}

/** Content-Disposition → 文件名（缺省/非法回落固定文件名，绝不拼用户输入）。 */
function parseExportFilename(disposition: string | undefined): string {
  if (!disposition) return COST_EXPORT_DEFAULT_FILENAME;
  const utf8 = /filename\*\s*=\s*(?:UTF-8'')?([^;]+)/i.exec(disposition);
  if (utf8) {
    try {
      const decoded = decodeURIComponent(utf8[1].trim().replace(/^"|"$/g, ''));
      if (decoded) return decoded;
    } catch {
      /* 非法百分号编码 → 回落下面普通 filename / 默认名 */
    }
  }
  const plain =
    /filename\s*=\s*"([^"]+)"/i.exec(disposition) ??
    /filename\s*=\s*([^;]+)/i.exec(disposition);
  const name = plain?.[1]?.trim();
  return name || COST_EXPORT_DEFAULT_FILENAME;
}

/**
 * GET /employee-cost-events/export（ADMIN-only，text/csv; charset=utf-8）。
 *
 * 过滤参数与列表 / 汇总同一套（scope / scopeId / workItemId / from / to，
 * 不含 page / pageSize）；`limit` 不传时由后端用缺省值（10000，上限 10000）。
 * 响应头 `X-Result-Truncated` / `X-Result-Limit` 在 transformResponse 里抓；
 * 头缺失 / 反代吞头时 `truncated=false`、`limit=null`，不谎报截断。
 * `X-Audit-Recorded` 未暴露给浏览器（CORS），前端不读取、也不据此提示。
 */
export async function exportCostEvents(
  filter: NonNullable<
    operations['EmployeeCostEventController_summary']['parameters']['query']
  > = {},
  limit?: number,
): Promise<{
  blob: Blob;
  truncated: boolean;
  limit: number | null;
  filename: string;
}> {
  let truncatedHeader: string | undefined;
  let limitHeader: string | undefined;
  let dispositionHeader: string | undefined;
  const params: Record<string, unknown> = { ...filter };
  if (limit !== undefined) params.limit = limit;
  const blob = await client.get<Blob>('/employee-cost-events/export', {
    params,
    responseType: 'blob',
    skipGlobalToast: true,
    transformResponse: [
      (data: unknown, headers: unknown) => {
        truncatedHeader = readResponseHeader(headers, 'x-result-truncated');
        limitHeader = readResponseHeader(headers, 'x-result-limit');
        dispositionHeader = readResponseHeader(headers, 'content-disposition');
        return data;
      },
    ],
  });
  const parsedLimit = limitHeader === undefined ? Number.NaN : Number(limitHeader);
  return {
    blob,
    truncated: truncatedHeader === '1',
    limit: Number.isFinite(parsedLimit) ? parsedLimit : null,
    filename: parseExportFilename(dispositionHeader),
  };
}
