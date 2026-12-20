/**
 * 中台操作台纯辅助函数（R2 体积瘦身）：错误归一、会话失效回读、设备配置读取、空态表。
 */
import * as api from './api';
import {
  AUTH_INVALIDATION_MESSAGE,
  isAuthInvalidationError,
  sanitizeSessionView,
} from './view-model';
import type { AcfSessionView } from './types';
import type { DeviceRegistrationConfig } from './components/ConsoleHeader';
import type { AcfSectionKey } from './components/shared';
import { t } from './components/shared';

export function errText(err: unknown, fallbackKey: string): string {
  if (err instanceof Error && err.message === AUTH_INVALIDATION_MESSAGE) {
    return t('acfConsole.error.authInvalid');
  }
  return api.acfErrorMessage(err, fallbackKey);
}

export async function refreshInvalidatedSession(
  setSession: (next: AcfSessionView | null) => void,
): Promise<string | null> {
  try {
    if (!sanitizeSessionView(await api.getSession())) {
      setSession(null);
      return t('acfConsole.error.authInvalid');
    }
  } catch {
    // 回读失败属"可能是别的错误"：不伪造登出，沿用原操作错误。
  }
  return null;
}

export function readDeviceConfig(raw: Record<string, unknown> | undefined): DeviceRegistrationConfig | null {
  if (!raw) return null;
  const appName = typeof raw.executorName === 'string' ? raw.executorName.trim() : '';
  const publicAddress = typeof raw.executorAddressPublic === 'string' ? raw.executorAddressPublic.trim() : '';
  const host = typeof raw.executorHost === 'string' ? raw.executorHost.trim() : '';
  const port = typeof raw.executorPort === 'number' && Number.isFinite(raw.executorPort) ? raw.executorPort : 0;
  const address = publicAddress || (host && port > 0 ? `${host}:${port}` : '');
  return address ? { appName, address } : null;
}

export function emptySectionErrors(): Record<AcfSectionKey, string | null> {
  return { approvals: null, sops: null, executors: null, projects: null };
}

export function emptySectionLoading(): Record<AcfSectionKey, boolean> {
  return { approvals: false, sops: false, executors: false, projects: false };
}

export { isAuthInvalidationError };
