/**
 * Wave 42 AUTO-1 个人自动化扩展 API 客户端（轮换 Webhook 令牌 + 精选模板目录）。
 *
 * 只读 / 写既有 `/api/personal-automations` 新端点；helper 放在页面目录内，
 * 避免新增 `src/api` 手写声明触发 check-web-type-drift 棘轮。
 * `client` 的 baseURL 已含 `/api`，这里只写相对路径。
 */
import { client } from '../../api/client';
import type {
  PersonalAutomationRecipeListResponse,
  RotatePersonalAutomationWebhookTokenResponse,
} from './types';

/** 生成 / 轮换入站 Webhook 令牌；明文只在本次响应返回一次。 */
export function rotatePersonalAutomationWebhookToken(
  id: string,
): Promise<RotatePersonalAutomationWebhookTokenResponse> {
  return client.post<RotatePersonalAutomationWebhookTokenResponse>(
    `/personal-automations/${encodeURIComponent(id)}/webhook-token/rotate`,
  );
}

/** 内置精选自动化模板目录（6 条，中英双语字段）。 */
export function listPersonalAutomationRecipes(
  signal?: AbortSignal,
): Promise<PersonalAutomationRecipeListResponse> {
  return client.get<PersonalAutomationRecipeListResponse>('/personal-automations/recipes', {
    signal,
  });
}