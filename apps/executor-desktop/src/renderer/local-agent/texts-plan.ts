/**
 * Plan / TodoPanel 的局部文案（zh/en 成对）。
 * 刻意不碰共享 texts.ts：那份由其他 agent 维护，这里只服务本切片。
 */
import { resolveRendererLocale } from '../i18n';

export type PlanTextKey =
  | 'plan.title.default'
  | 'plan.count'
  | 'plan.count.aria'
  | 'plan.current.label'
  | 'plan.next.label'
  | 'plan.allDone'
  | 'plan.expand'
  | 'plan.collapse'
  | 'plan.steps.aria'
  | 'plan.step.pending'
  | 'plan.step.inProgress'
  | 'plan.step.completed'
  | 'plan.streaming.aria';

type TextEntry = string | ((...args: (string | number | boolean)[]) => string);

export const ZH: Record<PlanTextKey, TextEntry> = {
  'plan.title.default': '执行计划',
  'plan.count': (done, total) => `${done}/${total}`,
  'plan.count.aria': (done, total) => `已完成 ${done} / 共 ${total} 步`,
  'plan.current.label': '当前',
  'plan.next.label': '下一步',
  'plan.allDone': '全部完成',
  'plan.expand': '展开步骤',
  'plan.collapse': '收起步骤',
  'plan.steps.aria': '未完成步骤',
  'plan.step.pending': '待执行',
  'plan.step.inProgress': '进行中',
  'plan.step.completed': '已完成',
  'plan.streaming.aria': '计划更新中',
};

export const EN: Record<PlanTextKey, TextEntry> = {
  'plan.title.default': 'Plan',
  'plan.count': (done, total) => `${done}/${total}`,
  'plan.count.aria': (done, total) => `${done} of ${total} steps completed`,
  'plan.current.label': 'Current',
  'plan.next.label': 'Next',
  'plan.allDone': 'All steps completed',
  'plan.expand': 'Show steps',
  'plan.collapse': 'Hide steps',
  'plan.steps.aria': 'Remaining steps',
  'plan.step.pending': 'Pending',
  'plan.step.inProgress': 'In progress',
  'plan.step.completed': 'Done',
  'plan.streaming.aria': 'Plan updating',
};

/** 兼容历史导出名：planSteps.selftest.mjs 仍按 PLAN_ZH/PLAN_EN 取键。 */
export const PLAN_ZH = ZH;
export const PLAN_EN = EN;

/** 与 texts.ts / texts-diag.ts 同口径：缺键回退键名；无 navigator 时按 zh。 */
export function tPlan(key: PlanTextKey, ...args: (string | number | boolean)[]): string {
  const locale = typeof navigator === 'undefined' ? 'zh' : resolveRendererLocale(() => navigator.language);
  const entry = (locale === 'en' ? EN : ZH)[key];
  if (entry == null) return key;
  return typeof entry === 'function' ? String(entry(...args)) : entry;
}
