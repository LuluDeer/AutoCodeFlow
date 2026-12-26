/**
 * 数字员工 ROI 效能记分卡 API 客户端（只读分析）。
 *
 * 后端路由（`client` 的 baseURL 已含 `/api`，响应拦截器已解包信封）：
 *  - `GET /api/employees/analytics/roi-scorecard?days=30`
 *
 * 契约类型单源定义在 `pages/employees/EmployeeRoiScorecardPanel.tsx`，本文件仅做
 * `export type` 重导出，遵循 `check-web-type-drift` 守卫约束。
 */
import { client } from './client';
import type {
  EmployeeRoiScorecardQuery,
  EmployeeRoiScorecardResponse,
} from '../pages/employees/EmployeeRoiScorecardPanel';

export type {
  EmployeeRoiEntry,
  EmployeeRoiFilterTier,
  EmployeeRoiScorecardPanelProps,
  EmployeeRoiScorecardQuery,
  EmployeeRoiScorecardResponse,
  EmployeeRoiSortKey,
  EmployeeRoiSummary,
  EmployeeRoiTier,
  EmployeeRoiTuningAdvice,
  EmployeeRoiWindowDays,
} from '../pages/employees/EmployeeRoiScorecardPanel';

/** 获取指定回看窗口内的数字员工 ROI 效能汇总与排名榜单。 */
export function getEmployeeRoiScorecard(
  params: EmployeeRoiScorecardQuery = {},
  signal?: AbortSignal,
): Promise<EmployeeRoiScorecardResponse> {
  const days = params.days ?? 30;
  const query: Record<string, number | string> = { days };
  if (params.projectId) {
    query.projectId = params.projectId;
  }
  return client.get<EmployeeRoiScorecardResponse>(
    '/employees/analytics/roi-scorecard',
    {
      params: query,
      ...(signal ? { signal } : {}),
    },
  );
}

export const employeeRoiApi = {
  getScorecard: getEmployeeRoiScorecard,
};
