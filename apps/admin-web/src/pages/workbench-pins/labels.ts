import type { WorkbenchPinTargetType } from './types';

/**
 * 目标类型 → i18n 文案键映射（显式 `Record<string, string>`，键值即完整
 * `workbenchPins.*` 字面量，供组件 `t()` 直取，避免动态 `t(var)` 被守卫漏识别）。
 */
export const PIN_TYPE_LABEL_KEYS: Record<WorkbenchPinTargetType, string> = {
  task: 'workbenchPins.type.task',
  task_template: 'workbenchPins.type.taskTemplate',
  page: 'workbenchPins.type.page',
};

/** 目标类型下拉选项值（与 `WorkbenchPinTargetType` 一一对应）。 */
export const PIN_TYPE_OPTIONS: WorkbenchPinTargetType[] = [
  'task',
  'task_template',
  'page',
];
