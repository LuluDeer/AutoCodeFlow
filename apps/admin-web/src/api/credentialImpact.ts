/**
 * 凭据轮换/撤销影响面预检 API 客户端（`GET /api/user-credentials/:id/impact`）。
 *
 * `client` 的 baseURL 已含 `/api`，此处统一使用相对路径 `/user-credentials/:id/impact`。
 * 契约类型单源定义在 `pages/my-credentials/CredentialImpactDrawer`，本文件仅做
 * `export type` 重导出，遵循 `check-web-type-drift` 守卫约束。
 */
import { client } from './client';
import type { CredentialImpactResponse } from '../pages/my-credentials/CredentialImpactDrawer';

export type {
  CredentialImpactCredentialMeta,
  CredentialImpactDrawerProps,
  CredentialImpactEnvBinding,
  CredentialImpactGrant,
  CredentialImpactMcpServer,
  CredentialImpactMcpStatus,
  CredentialImpactResponse,
  CredentialImpactRiskLevel,
  CredentialImpactStatus,
  CredentialImpactSummary,
  CredentialRotationPlaybookStep,
} from '../pages/my-credentials/CredentialImpactDrawer';

/**
 * 查询指定凭据的轮换/撤销爆炸半径与受影响资源明细（只读接口）。
 * 失败态由预检抽屉内 `<StateError>` 原位承接，跳过全局 toast 避免重复提示。
 */
export function getCredentialImpact(
  credentialId: string,
  signal?: AbortSignal,
): Promise<CredentialImpactResponse> {
  return client.get<CredentialImpactResponse>(
    `/user-credentials/${encodeURIComponent(credentialId)}/impact`,
    { signal, skipGlobalToast: true },
  );
}

export const credentialImpactApi = {
  getImpact: getCredentialImpact,
};
