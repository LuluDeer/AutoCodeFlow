/**
 * 企业治理合规态势卡片 API 客户端（INNOV-22，对接并发 `INNOV-18` 只读聚合接口）。
 *
 * 后端路由（`client` 的 baseURL 已含 `/api`，响应拦截器已自动解包统一信封）：
 *  - `GET /api/evidence-packs/compliance-posture`（仅管理员 ADMIN，纯只读零写入）
 *
 * 契约类型声明位于 `pages/evidence-packs/CompliancePostureCard.tsx` 并在此处仅以
 * `export type` 形式重导出，严格遵循 `scripts/check-web-type-drift.mjs` 守卫规则。
 */
import { client } from './client';
import type {
  CompliancePostureQuery,
  CompliancePostureReport,
} from '../pages/evidence-packs/CompliancePostureCard';

export const COMPLIANCE_POSTURE_GRADES = ['A', 'B', 'C', 'D'] as const;
export const COMPLIANCE_CONTROL_STATUSES = [
  'pass',
  'warn',
  'fail',
  'degraded',
] as const;

export type {
  ComplianceControlCategory,
  ComplianceControlId,
  ComplianceControlStatus,
  ComplianceMetricValue,
  CompliancePostureCardProps,
  CompliancePostureControl,
  CompliancePostureFilter,
  CompliancePostureGrade,
  CompliancePostureParameters,
  CompliancePostureQuery,
  CompliancePostureReport,
  CompliancePostureSummary,
} from '../pages/evidence-packs/CompliancePostureCard';

function buildQueryParams(
  query?: CompliancePostureQuery,
): Record<string, number | boolean> | undefined {
  if (!query) return undefined;
  const params: Record<string, number | boolean> = {};
  if (typeof query.expiringWithinDays === 'number') {
    params.expiringWithinDays = query.expiringWithinDays;
  }
  if (typeof query.staleApprovalHours === 'number') {
    params.staleApprovalHours = query.staleApprovalHours;
  }
  if (typeof query.mcpStaleProbeHours === 'number') {
    params.mcpStaleProbeHours = query.mcpStaleProbeHours;
  }
  if (typeof query.includeMarkdown === 'boolean') {
    params.includeMarkdown = query.includeMarkdown;
  }
  return Object.keys(params).length > 0 ? params : undefined;
}

/** 获取企业治理合规态势总分、A/B/C/D 等级、控制点矩阵与合规就绪 Markdown 报告。 */
export function getCompliancePosture(
  queryOrSignal?: CompliancePostureQuery | AbortSignal,
  maybeSignal?: AbortSignal,
): Promise<CompliancePostureReport> {
  const isSignalFirst =
    typeof AbortSignal !== 'undefined' && queryOrSignal instanceof AbortSignal;
  const query = isSignalFirst
    ? undefined
    : (queryOrSignal as CompliancePostureQuery | undefined);
  const signal = isSignalFirst ? queryOrSignal : maybeSignal;
  const params = buildQueryParams(query);

  const config =
    params || signal
      ? {
          ...(params ? { params } : {}),
          ...(signal ? { signal } : {}),
        }
      : undefined;

  return client.get<CompliancePostureReport>(
    '/evidence-packs/compliance-posture',
    config,
  );
}

export const compliancePostureApi = {
  get: getCompliancePosture,
  getCompliancePosture,
};
