/**
 * W43-H（X-11）：本地文件访问授权读面局部 api 模块。
 *
 * 与 offboarding / my-credentials 同口径：后端契约仍在冻结期，窄接口留在
 * 页面目录，不在共享 `src/api/*` 引入对未启用端点的依赖。
 * 响应只含脱敏前缀（凭据哈希 / 设备指纹前 8 位），完整凭据与完整指纹不下发。
 */
import { client } from '../../../api/client';

/** 票据状态（与后端 EmployeeLocalFileAccessState 同值域）。 */
export type LocalFileAccessState =
  | 'created'
  | 'bound'
  | 'approved'
  | 'denied'
  | 'consumed';

/** 授权范围（与后端 EmployeeLocalFileAccessScope 同值域）。 */
export type LocalFileAccessScope = 'file' | 'directory';

/** 单条本地文件访问授权票据（只读投影）。 */
export interface LocalFileAccessItem {
  requestId: string;
  employeeId: string;
  employeeName: string | null;
  sessionId: string;
  threadId: string;
  nodeId: string | null;
  state: LocalFileAccessState;
  scope: LocalFileAccessScope;
  credentialHashPrefix: string | null;
  deviceFingerprintPrefix: string | null;
  expiresAt: string;
  createdAt: string;
}

/** 聚合响应：按用户返回票据列表（最新在前）。 */
export interface LocalFileAccessList {
  userId: number;
  items: LocalFileAccessItem[];
}

export const localFileAccessApi = {
  /** 按用户拉本地文件访问授权（USER 仅本人 / ADMIN 任意；失败态由抽屉渲染）。 */
  list(
    userId: number,
    signal?: AbortSignal,
  ): Promise<LocalFileAccessList> {
    return client.get<LocalFileAccessList>(
      `/users/${encodeURIComponent(userId)}/local-file-access`,
      { signal, skipGlobalToast: true },
    );
  },
};
