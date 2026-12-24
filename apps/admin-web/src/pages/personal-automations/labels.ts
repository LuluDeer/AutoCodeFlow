/**
 * W7-10 个人自动化规则文案标签（静态 key，避免动态 `t(key)` 触发缺键守卫）。
 */
import type { TFunction } from 'i18next';

import type {
  PersonalAutomationActionType,
  PersonalAutomationRunStatus,
  PersonalAutomationTriggerType,
} from './types';

export const TRIGGER_TYPE_OPTIONS: PersonalAutomationTriggerType[] = [
  'task_failed',
  'approval_pending',
  'mention',
  'schedule',
  'manual',
];

export const ACTION_TYPE_OPTIONS: PersonalAutomationActionType[] = ['notify', 'record'];

export const RUN_STATUS_OPTIONS: PersonalAutomationRunStatus[] = ['ok', 'failed', 'skipped'];

export function triggerTypeLabel(t: TFunction, type: string): string {
  switch (type) {
    case 'task_failed':
      return t('personalAutomations.trigger.task_failed');
    case 'approval_pending':
      return t('personalAutomations.trigger.approval_pending');
    case 'mention':
      return t('personalAutomations.trigger.mention');
    case 'schedule':
      return t('personalAutomations.trigger.schedule');
    case 'manual':
      return t('personalAutomations.trigger.manual');
    default:
      return type;
  }
}

export function actionTypeLabel(t: TFunction, type: string): string {
  switch (type) {
    case 'notify':
      return t('personalAutomations.action.notify');
    case 'record':
      return t('personalAutomations.action.record');
    default:
      return type;
  }
}

export function runStatusLabel(t: TFunction, status: string): string {
  switch (status) {
    case 'ok':
      return t('personalAutomations.runStatus.ok');
    case 'failed':
      return t('personalAutomations.runStatus.failed');
    case 'skipped':
      return t('personalAutomations.runStatus.skipped');
    default:
      return status;
  }
}
