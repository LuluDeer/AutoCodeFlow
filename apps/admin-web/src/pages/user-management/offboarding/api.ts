/**
 * R40-S11：离职交接报告页面局部 api 模块。
 *
 * 与 my-credentials / app-authorizations 同口径：后端契约仍在冻结期，窄接口留在
 * 页面目录，不在共享 `src/api/*` 里引入对未启用端点的依赖。
 *
 * reject 形态：client 响应拦截器把 reject 统一成响应体本身（带可选 errorCode /
 * message / __status），抽屉 catch 用 `showApiError` / `getErrMsg` 归一。
 */
import { client } from '../../../api/client';

/** 交接清单结构化计数（与后端 OffboardingReportSummary 字段一一对应）。 */
export interface OffboardingReportSummary {
  disabledUser: boolean;
  revokedEmployeeGrants: number;
  orphanedPersonalNodes: number;
  closedThreads: number;
  revokedCredentials: number;
  revokedAppAuthorizations: number;
  revokedApiKeys: number;
  removedImIdentities: number;
  otherRevoked?: Record<string, number>;
  /** 人工跟进项 token 列表（前端按 locale 翻译渲染）。 */
  warnings: string[];
}

export type OffboardingReportStatus = 'completed' | 'partial_failed';

/** 单条离职交接报告读面。 */
export interface OffboardingReport {
  id: string;
  targetUserId: number;
  operatorUserId: number;
  status: OffboardingReportStatus;
  summary: OffboardingReportSummary;
  createdAt: string;
}

/** 列表响应：最近 20 条，按办理时间倒序。 */
export interface OffboardingReportList {
  items: OffboardingReport[];
}

export const offboardingApi = {
  /** 按用户拉最近交接报告（ADMIN-only；失败态由抽屉自行渲染错误块）。 */
  listReports(
    userId: number,
    signal?: AbortSignal,
  ): Promise<OffboardingReportList> {
    return client.get<OffboardingReportList>(
      `/users/${encodeURIComponent(userId)}/offboarding-reports`,
      { signal, skipGlobalToast: true },
    );
  },
};
