import type {
  UserFeedbackCategory,
  UserFeedbackPriority,
  UserFeedbackStatus,
} from './types';

/** 状态标签色（antd Tag preset color）。 */
export function statusColor(status: UserFeedbackStatus): string {
  switch (status) {
    case 'open':
      return 'gold';
    case 'triaged':
      return 'blue';
    case 'planned':
      return 'geekblue';
    case 'in_progress':
      return 'processing';
    case 'resolved':
      return 'green';
    case 'closed':
      return 'default';
  }
}

/** 类别标签色。 */
export function categoryColor(category: UserFeedbackCategory): string {
  switch (category) {
    case 'bug':
      return 'red';
    case 'feature':
      return 'blue';
    case 'improvement':
      return 'green';
    case 'question':
      return 'gold';
    case 'other':
      return 'default';
  }
}

/** 优先级标签色。 */
export function priorityColor(priority: UserFeedbackPriority): string {
  switch (priority) {
    case 'low':
      return 'default';
    case 'normal':
      return 'blue';
    case 'high':
      return 'orange';
    case 'urgent':
      return 'red';
  }
}
