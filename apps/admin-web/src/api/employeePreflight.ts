/**
 * 数字员工发布前体检演练 API 客户端（`POST /api/employees/:employeeId/preflight`）。
 *
 * `client` 的 baseURL 已含 `/api`，此处统一写相对路径。
 * 契约类型单源定义在 `pages/employees/EmployeePreflightDrawer`，本文件仅做
 * `export type` 重导出，遵循 `check-web-type-drift` 守卫约束。
 */
import { client } from './client';
import type {
  EmployeePreflightRequest,
  EmployeePreflightResponse,
} from '../pages/employees/EmployeePreflightDrawer';

export type {
  EmployeePreflightDrawerProps,
  EmployeePreflightRequest,
  EmployeePreflightResponse,
  PreflightEnvCheckRow,
  PreflightEnvCheckStatus,
  PreflightInputValidation,
  PreflightInputValidationError,
  PreflightIssueItem,
  PreflightReadiness,
  PreflightSandboxPreview,
  PreflightToolDecision,
  PreflightToolMatrixRow,
} from '../pages/employees/EmployeePreflightDrawer';

/**
 * 执行数字员工发布前体检演练（只读预演，不产生实际执行或发布副作用）。
 * 错误由抽屉内 `<StateError>` 原位承接，跳过全局 toast 以避免重复提示。
 */
export function runEmployeePreflight(
  employeeId: string,
  body: EmployeePreflightRequest = {},
  signal?: AbortSignal,
): Promise<EmployeePreflightResponse> {
  return client.post<EmployeePreflightResponse>(
    `/employees/${encodeURIComponent(employeeId)}/preflight`,
    body,
    { signal, skipGlobalToast: true },
  );
}

export const employeePreflightApi = {
  run: runEmployeePreflight,
};
