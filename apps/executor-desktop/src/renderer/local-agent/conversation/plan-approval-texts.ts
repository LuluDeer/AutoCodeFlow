/**
 * Plan 批准卡的局部文案（zh/en 成对），刻意不碰共享 texts.ts。
 */
import { resolveRendererLocale } from '../../i18n';

export type PlanApprovalTextKey =
  | 'plan.approval.title'
  | 'plan.approval.body'
  | 'plan.approval.snippetAria'
  | 'plan.approval.accept'
  | 'plan.approval.acceptAria'
  | 'plan.approval.dismiss'
  | 'plan.approval.dismissAria';

type TextEntry = string | ((...args: (string | number | boolean)[]) => string);

export const PLAN_APPROVAL_ZH: Record<PlanApprovalTextKey, TextEntry> = {
  'plan.approval.title': '计划已就绪',
  'plan.approval.body': '以下是计划摘要；批准后将退出只读规划模式，并把完整计划正文交给下一轮继续执行。',
  'plan.approval.snippetAria': '计划摘要',
  'plan.approval.accept': '批准并继续',
  'plan.approval.acceptAria': '批准计划并继续执行',
  'plan.approval.dismiss': '暂不批准',
  'plan.approval.dismissAria': '暂不批准，保持只读规划模式',
};

export const PLAN_APPROVAL_EN: Record<PlanApprovalTextKey, TextEntry> = {
  'plan.approval.title': 'Plan ready',
  'plan.approval.body': 'Plan excerpt only. Approving leaves read-only planning and passes the full plan text to the next turn.',
  'plan.approval.snippetAria': 'Plan excerpt',
  'plan.approval.accept': 'Approve & continue',
  'plan.approval.acceptAria': 'Approve the plan and continue execution',
  'plan.approval.dismiss': 'Not yet',
  'plan.approval.dismissAria': 'Do not approve yet; stay in read-only planning',
};

export function planApprovalT(
  key: PlanApprovalTextKey,
  ...args: (string | number | boolean)[]
): string {
  const locale = typeof navigator === 'undefined'
    ? 'zh'
    : resolveRendererLocale(() => navigator.language);
  const entry = (locale === 'en' ? PLAN_APPROVAL_EN : PLAN_APPROVAL_ZH)[key];
  if (entry == null) return key;
  return typeof entry === 'function' ? String(entry(...args)) : entry;
}
