/**
 * W44-12 凭据按员工作用域授权台账与临期轮换预警 API 客户端。
 *
 * `client` 的 baseURL 已包含 `/api`，此处统一使用相对路径 `/user-credentials/*`。
 * DTO 类型集中声明于页面模块并在此重导出，保持 `src/api` 目录零新增手写类型声明。
 */
import { client } from './client';
import type {
  CredentialAlertSeverity,
  CredentialExpiringAlertsResponse,
  CredentialGrantExpiryState,
  CredentialGrantLedgerItem,
  CredentialGrantLedgerQuery,
  CredentialGrantLedgerResponse,
  CredentialGrantLedgerSummary,
  ExpiringCredentialAlertItem,
  RevokeGrantByIdBody,
  RevokeGrantByIdResponse,
} from '../pages/my-credentials/CredentialGrantLedgerPanel';

export type {
  CredentialAlertSeverity,
  CredentialExpiringAlertsResponse,
  CredentialGrantExpiryState,
  CredentialGrantLedgerItem,
  CredentialGrantLedgerQuery,
  CredentialGrantLedgerResponse,
  CredentialGrantLedgerSummary,
  ExpiringCredentialAlertItem,
  RevokeGrantByIdBody,
  RevokeGrantByIdResponse,
};

/** 临期预警默认巡检窗口天数（与后端 `CredentialExpiringQueryDto` 默认值一致）。 */
export const DEFAULT_EXPIRING_ALERT_DAYS = 14;

function buildLedgerParams(
  query?: CredentialGrantLedgerQuery,
): Record<string, string | number> | undefined {
  if (!query) return undefined;
  const params: Record<string, string | number> = {};
  const employeeId = query.employeeId?.trim();
  if (employeeId) params.employeeId = employeeId;
  if (query.status) params.status = query.status;
  if (
    typeof query.expiringWithinDays === 'number' &&
    Number.isFinite(query.expiringWithinDays) &&
    query.expiringWithinDays >= 1
  ) {
    params.expiringWithinDays = Math.floor(query.expiringWithinDays);
  }
  const search = query.search?.trim();
  if (search) params.search = search;
  return Object.keys(params).length > 0 ? params : undefined;
}

/**
 * 查询凭据授权台账（按员工 / 状态 / 临期天数 / 关键字筛选）及全局汇总指标。
 * 读接口跳过全局 toast，由页面组件渲染内联错误与重试入口。
 */
export function getCredentialGrantLedger(
  query?: CredentialGrantLedgerQuery,
  signal?: AbortSignal,
): Promise<CredentialGrantLedgerResponse> {
  return client.get<CredentialGrantLedgerResponse>('/user-credentials/ledger', {
    params: buildLedgerParams(query),
    signal,
    skipGlobalToast: true,
  });
}

/**
 * 查询未来 `withinDays` 天内临期凭据与授权，以及超 90 天未轮换凭据预警清单。
 * 读接口跳过全局 toast，由面板告警横幅独立处理降级提示。
 */
export function getExpiringCredentialAlerts(
  withinDays = DEFAULT_EXPIRING_ALERT_DAYS,
  signal?: AbortSignal,
): Promise<CredentialExpiringAlertsResponse> {
  return client.get<CredentialExpiringAlertsResponse>(
    '/user-credentials/expiring',
    {
      params: { withinDays },
      signal,
      skipGlobalToast: true,
    },
  );
}

/**
 * 按 `grantId` 一键撤销凭据授权（校验属主或 ADMIN，写审计，重复调用幂等）。
 */
export function revokeCredentialGrantById(
  grantId: string,
  body?: RevokeGrantByIdBody,
): Promise<RevokeGrantByIdResponse> {
  const trimmedReason = body?.reason?.trim();
  const payload: RevokeGrantByIdBody = trimmedReason
    ? { reason: trimmedReason }
    : {};
  return client.post<RevokeGrantByIdResponse>(
    `/user-credentials/grants/${encodeURIComponent(grantId)}/revoke-by-id`,
    payload,
  );
}

export const credentialLedgerApi = {
  getLedger: getCredentialGrantLedger,
  getExpiring: getExpiringCredentialAlerts,
  revokeGrantById: revokeCredentialGrantById,
};
