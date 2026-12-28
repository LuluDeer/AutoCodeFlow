/**
 * W4-7：状态 / 范围 / 动作 / 来源标签的字面量键映射。
 *
 * 键值必须是点号形态字符串字面量（供 i18n 源码守卫静态采集）；组件内用
 * `t(LABELS[value])` 取值，不写 `` t(`prefix.${x}`) `` 动态模板。
 */
import type {
  DutyActionType,
  DutyRunStatus,
  DutyScopeType,
  DutyTriggerSource,
} from './types';

export const SCOPE_LABELS: Record<DutyScopeType, string> = {
  project: 'employeeDuty.scope.project',
  skill: 'employeeDuty.scope.skill',
  queue: 'employeeDuty.scope.queue',
  global_readonly: 'employeeDuty.scope.global_readonly',
};

export const ACTION_TYPE_LABELS: Record<DutyActionType, string> = {
  notify: 'employeeDuty.actionType.notify',
  create_work_item: 'employeeDuty.actionType.create_work_item',
  run_skill: 'employeeDuty.actionType.run_skill',
};

export const RUN_STATUS_LABELS: Record<DutyRunStatus, string> = {
  running: 'employeeDuty.status.running',
  succeeded: 'employeeDuty.status.succeeded',
  skipped_cooldown: 'employeeDuty.status.skipped_cooldown',
  skipped_budget: 'employeeDuty.status.skipped_budget',
  failed: 'employeeDuty.status.failed',
  missed: 'employeeDuty.status.missed',
};

export const TRIGGER_SOURCE_LABELS: Record<DutyTriggerSource, string> = {
  cron: 'employeeDuty.source.cron',
  manual: 'employeeDuty.source.manual',
};
