import type { TFunction } from 'i18next';
import type {
  DelegationDispatchStatus,
  DelegationEventAction,
  DelegationStatus,
} from './types';

/** 状态 → Tag 颜色（antd color token 语义）。 */
export function statusTagColor(status: DelegationStatus): string {
  switch (status) {
    case 'pending':
      return 'blue';
    case 'accepted':
      return 'processing';
    case 'completed':
      return 'success';
    case 'rejected':
      return 'error';
    case 'cancelled':
      return 'default';
    default:
      return 'default';
  }
}

/** 状态文案（i18n）。 */
export function statusLabel(t: TFunction, status: DelegationStatus): string {
  return t(`delegations.status.${status}`);
}

/** 派发状态 → Tag 颜色（antd color token 语义）。 */
export function dispatchTagColor(status: DelegationDispatchStatus): string {
  switch (status) {
    case 'pending_dispatch':
      return 'default';
    case 'dispatching':
      return 'processing';
    case 'dispatched':
      return 'success';
    case 'dispatch_failed':
      return 'error';
    default:
      return 'default';
  }
}

/** 派发状态文案（i18n）。 */
export function dispatchLabel(
  t: TFunction,
  status: DelegationDispatchStatus,
): string {
  return t(`delegations.dispatch.status.${status}`);
}

/** 事件动作文案（ i18n）。 */
export function actionLabel(
  t: TFunction,
  action: DelegationEventAction,
): string {
  return t(`delegations.action.${action}`);
}
