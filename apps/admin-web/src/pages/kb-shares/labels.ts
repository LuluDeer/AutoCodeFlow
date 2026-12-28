import type { TFunction } from 'i18next';

import type { KbShareStatus } from './types';

export function shareStatusLabel(t: TFunction, status: KbShareStatus): string {
  switch (status) {
    case 'active':
      return t('kbShares.status.active');
    case 'expired':
      return t('kbShares.status.expired');
    case 'revoked':
      return t('kbShares.status.revoked');
  }
}

export function shareStatusColor(status: KbShareStatus): string {
  if (status === 'active') return 'green';
  if (status === 'expired') return 'orange';
  return 'red';
}

/** 从用户粘贴的完整 URL 或裸 token 中提取 token。 */
export function extractShareToken(input: string): string {
  const trimmed = input.trim();
  const withoutHash = trimmed.split('#')[0];
  const withoutQuery = withoutHash.split('?')[0].replace(/\/+$/, '');
  const last = withoutQuery.split('/').pop() ?? '';
  return last || trimmed;
}

export function httpStatusOf(error: unknown): number | undefined {
  if (!error || typeof error !== 'object') return undefined;
  const e = error as {
    response?: { status?: unknown };
    __status?: unknown;
    status?: unknown;
  };
  // client.ts 拦截器 reject 的是 response.data 并在其上挂数字型 __status；
  // 原始 axios error 才有 response.status（兼容两条路径，D1 浏览器验收抓出）。
  for (const status of [e.__status, e.response?.status, e.status]) {
    if (typeof status === 'number') return status;
  }
  return undefined;
}
