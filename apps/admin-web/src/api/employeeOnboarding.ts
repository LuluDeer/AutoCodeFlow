/**
 * W63-5 · 一句话雇员工 API 客户端（合同 docs/plan/digital-employee-closeloop-v1.md §3）。
 *
 * 注意：本文件（apps/admin-web/src/api/*.ts）**不能**出现顶格 interface/type 声明
 * ——check-web-type-drift 会把新增手写类型判红；类型统一来自
 * ../pages/employee-list/onboardingTypes，这里只 re-export type。
 */
import { client } from './client';
import type {
  OnboardingApplyRequest,
  OnboardingApplyResult,
  OnboardingDraft,
  OnboardingDraftRequest,
} from '../pages/employee-list/onboardingTypes';

export type {
  OnboardingApplyRequest,
  OnboardingApplyResult,
  OnboardingDraft,
  OnboardingDraftRequest,
  OnboardingDraftSource,
  OnboardingGrantRequest,
  OnboardingTriggerConfig,
} from '../pages/employee-list/onboardingTypes';

/** POST /api/employee-onboarding/draft —— 自然语言岗位描述 → 员工草稿卡（AI 缺席时启发式兜底）。 */
export function createOnboardingDraft(payload: OnboardingDraftRequest): Promise<OnboardingDraft> {
  return client.post<OnboardingDraft>('/employee-onboarding/draft', payload);
}

/** POST /api/employee-onboarding/draft/:draftId/apply —— 确认草稿，创建 draft 员工 + draft 版本。 */
export function applyOnboardingDraft(
  draftId: string,
  payload: OnboardingApplyRequest,
): Promise<OnboardingApplyResult> {
  return client.post<OnboardingApplyResult>(
    `/employee-onboarding/draft/${encodeURIComponent(draftId)}/apply`,
    payload,
  );
}
