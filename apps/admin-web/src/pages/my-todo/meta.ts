/**
 * W4-2 待办分类 / 严重度展示元数据（i18n 键 + Tag 颜色映射）。
 */
import type { MyTodoKind, MyTodoSeverity } from './types';

export const KIND_LABEL_KEYS: Record<MyTodoKind, string> = {
  approval: 'myTodo.tabApproval',
  delegation: 'myTodo.tabDelegation',
  work_item: 'myTodo.tabWorkItem',
  credential_expiry: 'myTodo.tabCredentialExpiry',
  subscription_dead_letter: 'myTodo.tabSubscriptionDeadLetter',
  transfer: 'myTodo.tabTransfer',
};

export const SEVERITY_LABEL_KEYS: Record<MyTodoSeverity, string> = {
  critical: 'myTodo.severityCritical',
  high: 'myTodo.severityHigh',
  medium: 'myTodo.severityMedium',
  low: 'myTodo.severityLow',
};

export const SEVERITY_TAG_COLOR: Record<MyTodoSeverity, string> = {
  critical: 'red',
  high: 'orange',
  medium: 'gold',
  low: 'default',
};
