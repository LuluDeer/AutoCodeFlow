/** P4-C 纯视图映射（非组件模块，避免 react-refresh 导出告警）。 */
import { useSyncExternalStore } from 'react';
import type { TFunction } from 'i18next';
import type { GraphNode } from './api';

interface I18nBridge {
  language: string;
  getFixedT: (lang: string) => TFunction;
  on: (event: string, cb: () => void) => void;
  off: (event: string, cb: () => void) => void;
}

/** router.tsx（entry 静态图）在模块求值期挂出的 i18n 单例。 */
function getI18n(): I18nBridge | null {
  return (globalThis as unknown as { __ACF_I18N__?: I18nBridge }).__ACF_I18N__ ?? null;
}

const identityT = ((key: string) => key) as TFunction;

/** 轻量 i18n hook：无静态 i18n import；languageChanged 时同步重渲染。 */
export function useT(): TFunction {
  const language = useSyncExternalStore(
    (onChange) => {
      const i18n = getI18n();
      if (!i18n) return () => undefined;
      i18n.on('languageChanged', onChange);
      return () => i18n.off('languageChanged', onChange);
    },
    () => getI18n()?.language ?? '',
    () => '',
  );
  const i18n = getI18n();
  return i18n && language ? i18n.getFixedT(language) : identityT;
}

export const NODE_KIND_CLASS: Record<GraphNode['nodeType'], string> = {
  agent_run: 'acf-orch-node--agent',
  employee_node: 'acf-orch-node--employee',
  human_approval: 'acf-orch-node--approval',
  script: 'acf-orch-node--script',
  sop: 'acf-orch-node--sop',
  wait_event: 'acf-orch-node--wait',
  merge_decision: 'acf-orch-node--merge',
};

/** ADR-053：blocked/escalated 才需要人工介入入口；其它状态不显示。 */
export function isHandleableState(state: string): boolean {
  return state === 'blocked' || state === 'escalated';
}

/**
 * API 客户端走动态 import：页面静态图里不出现 client.ts（它静态链到 antd
 * message/typography；新路由直接引入会把这些子 chunk 提进首屏 modulepreload）。
 */
export async function getOrchestrationApi() {
  return (await import('./api')).orchestrationApi;
}

/** 时间列只展示服务端 ISO 串（不 import utils/timeFormat，避免静态拉 i18n 单例）。 */
export function displayTime(value: string | null | undefined): string {
  return value ?? '—';
}

/** 时长列只展示原始毫秒数，读面保持事实口径。 */
export function displayDuration(ms: number): string {
  return `${Math.max(0, Math.round(ms))}ms`;
}

/** 全局拦截器把状态码挂在 `rejectValue.__status`，原始 axios error 走 response.status。 */
export function httpStatus(err: unknown): number | undefined {
  if (err === null || typeof err !== 'object') return undefined;
  const obj = err as Record<string, unknown>;
  const direct = obj['__status'];
  if (typeof direct === 'number') return direct;
  const response = obj['response'];
  if (response !== null && typeof response === 'object') {
    const status = (response as Record<string, unknown>)['status'];
    if (typeof status === 'number') return status;
  }
  return undefined;
}

export function isForbidden(err: unknown): boolean {
  return httpStatus(err) === 403;
}

export function isNotFound(err: unknown): boolean {
  return httpStatus(err) === 404;
}

/**
 * 错误文案兜底：刻意不 import utils/error（它经 utils/toast 静态拉 antd，
 * 会把新 antd 子 chunk 提进首屏 modulepreload）。这里只做最小消息提取。
 */
export function errText(err: unknown, fallback: string): string {
  if (err instanceof Error) return err.message || fallback;
  if (err !== null && typeof err === 'object') {
    const message = (err as Record<string, unknown>)['message'];
    if (typeof message === 'string' && message) return message;
  }
  return fallback;
}
