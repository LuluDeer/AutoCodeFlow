/** P4-C 纯视图映射（非组件模块，避免 react-refresh 导出告警）。 */
import { useEffect, useState, useSyncExternalStore } from 'react';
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

/**
 * 每秒推进的「现在」。只在真有倒计时要数时才起表——run 详情页会长期开着，
 * 没有 SLA 就不该常驻一个 1s 定时器。取值口径与 EmployeeDecisionsPage 一致：
 * `useState(() => Date.now())` + 1s `setInterval`。
 *
 * 放在本模块而不是某个组件里，是因为等待面板与「卡住原因」两处都要用同一只表；
 * 各自实现会让「几秒钟算超时」出现第二个定义（同 `slaRemainingInfo` 的取舍）。
 */
export function useNowMs(active: boolean): number {
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return undefined;
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [active]);
  return nowMs;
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

// 与 utils/timeFormat 保持同一口径，但不静态引入它依赖的 i18n 单例。
// 按界面语言复用格式器，列表和 trace 不必为每行创建一个 Intl 实例。
const dateFormats: Partial<Record<'en-US' | 'zh-CN', Intl.DateTimeFormat>> = {};

export function displayTime(value: string | null | undefined): string {
  if (!value) return '—';
  const instant = Date.parse(value);
  if (!Number.isFinite(instant)) return '—';
  const locale = getI18n()?.language?.startsWith('en') ? 'en-US' : 'zh-CN';
  dateFormats[locale] ??= new Intl.DateTimeFormat(locale, {
    year: 'numeric', month: 'numeric', day: 'numeric',
    hour: 'numeric', minute: 'numeric', second: 'numeric',
  });
  return dateFormats[locale].format(instant);
}

/** 短 span 保留毫秒；较长的等待复用 shell 已加载的 time.duration 词条。 */
export function displayDuration(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms)) return '—';
  if (ms <= 0) return '0ms';
  if (ms < 1000) return `${ms}ms`;

  const i18n = getI18n();
  const t = i18n?.getFixedT(i18n.language);
  if (ms < 60_000) {
    const seconds = (ms / 1000).toFixed(1);
    return t ? t('time.duration.sec', { n: seconds }) : `${seconds}s`;
  }
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 60) {
    const seconds = Math.floor((ms % 60_000) / 1000);
    return t ? t('time.duration.minSec', { n: minutes, s: seconds }) : `${minutes}m ${seconds}s`;
  }
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return t ? t('time.duration.hourMin', { h: hours, m: rest }) : `${hours}h ${rest}m`;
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * 后端错误体形态：
 *  · client 拦截器 reject 的是 `err.response?.data || err`（扁平 envelope，
 *    带 `errorCode` / `params` / `message` 与 `__status`）；
 *  · 也兼容原始 axios Error 的 `response.data` 形态。
 */
function errorEnvelope(err: unknown): Record<string, unknown> | null {
  if (err === null || typeof err !== 'object') return null;
  const obj = err as Record<string, unknown>;
  const response = obj['response'];
  if (isRecord(response)) {
    const data = response['data'];
    if (isRecord(data)) return data;
  }
  return obj;
}

export function errorCodeOf(err: unknown): string | undefined {
  const code = errorEnvelope(err)?.['errorCode'];
  if (typeof code !== 'string') return undefined;
  const trimmed = code.trim();
  return trimmed ? trimmed : undefined;
}

function errorParamsOf(err: unknown): Record<string, unknown> {
  const params = errorEnvelope(err)?.['params'];
  return isRecord(params) ? params : {};
}

/** 与 utils/error 同口径：中和 params 里的 `$t(`，避免 i18next nesting 注入。 */
function sanitizeErrorParams(params: Record<string, unknown>): Record<string, unknown> {
  const walk = (value: unknown): unknown => {
    if (typeof value === 'string') return value.replace(/\$t\(/g, '$t (');
    if (Array.isArray(value)) return value.map(walk);
    if (isRecord(value)) {
      const out: Record<string, unknown> = {};
      for (const [key, item] of Object.entries(value)) out[key] = walk(item);
      return out;
    }
    return value;
  };
  return walk(params) as Record<string, unknown>;
}

/**
 * 按后端 `errorCode` 查生成词条 `err.<CODE>`（跟随当前界面语言，支持 params 插值）。
 * 刻意不走 utils/error（它经 utils/toast 静态拉 antd）；缺失词条返回 null，
 * 由调用方回退 status 文案 / fallback，绝不把裸 key 渲染给用户。
 */
function localizedErrorCode(err: unknown): string | null {
  const code = errorCodeOf(err);
  if (!code) return null;
  const i18n = getI18n();
  if (!i18n || !i18n.language) return null;
  const translate = i18n.getFixedT(i18n.language);
  const key = `err.${code}`;
  const params = sanitizeErrorParams(errorParamsOf(err));
  const out: unknown = translate(key, params);
  if (typeof out !== 'string' || !out || out === key) return null;
  return out;
}

function rawErrorMessage(err: unknown): string | undefined {
  const envelopeMessage = errorEnvelope(err)?.['message'];
  if (typeof envelopeMessage === 'string' && envelopeMessage) return envelopeMessage;
  if (err instanceof Error && err.message) return err.message;
  return undefined;
}

function isZhUi(): boolean {
  return (getI18n()?.language ?? '').toLowerCase().startsWith('zh');
}

/**
 * 错误文案兜底：刻意不 import utils/error（它经 utils/toast 静态拉 antd，
 * 会把新 antd 子 chunk 提进首屏 modulepreload）。这里只做最小消息提取。
 */
export function errText(err: unknown, fallback: string): string {
  return localizedErrorCode(err) ?? rawErrorMessage(err) ?? fallback;
}

export interface ResolveErrorTextOptions {
  /** 按 HTTP status 映射的本地化文案；未命中时走 fallback。 */
  statusMessage?: string;
  fallback: string;
  /**
   * 让 `statusMessage` 压过 `errorCode` 词条。
   *
   * 默认顺序是「errorCode 词条 → status 文案」（码更具体）。但闸门那条路相反：
   * `ORCH_NODE_NOT_RUNNABLE` 是一个被十几种原因复用的**大类码**，它的词条
   * （「编排节点当前状态不可运行」）会把 409 真正想说的「事件键不符 / 旧 attempt
   * / 已终态」全盖住——2026-12-15 L4 真栈实测：错事件键时用户只看到大类码文案，
   * `params.reason=ORCH_WAIT_EVENT_KEY_MISMATCH` 无从得知。这类「码对但话不对」
   * 的调用方因此可以显式要求用 status 文案。
   */
  preferStatusMessage?: boolean;
}

/**
 * 写操作错误条文案（干预 / 建行同口径）：
 *   ① `errorCode` 且存在 `err.<CODE>` 词条 → 当前界面语言文案（含 params）；
 *   ② 缺词条 / 无码 → 按 status 的本地化文案；
 *   ③ 再不行 → fallback。
 *
 * 服务端 `message` 是固定中文兜底：zh 界面沿用「附带服务端文案」便于排障；
 * en 等界面不再直出服务端中文 message（避免「英文界面 + 中文报错」）。
 */
export function resolveErrorText(err: unknown, options: ResolveErrorTextOptions): string {
  const localized = localizedErrorCode(err);
  if (localized && !(options.preferStatusMessage && options.statusMessage)) {
    return localized;
  }
  const base = options.statusMessage || options.fallback;
  const serverMessage = rawErrorMessage(err);
  if (!serverMessage || serverMessage === base) return base;
  // 后端带了码但前端词条未跟上（滚动升级窗口）：按 status 文案兜底，不直出
  // 服务端单语言 message；无码（老后端/本地异常）才在 zh 下保留附带透出。
  if (errorCodeOf(err)) return base;
  if (isZhUi()) return `${base} ${serverMessage}`;
  return base;
}

/**
 * 错误条文案：调用方可能交回**已解析的字符串**（节点级干预的既有口径）或
 * **原始错误**（run 级动作条）。
 *
 * 为什么要在**渲染期**解析而不是在 catch 里解析：字符串化之后语言就锁死在
 * 失败那一刻——用户在 en 界面中途切语言，错误条仍停在切换前的中文
 * （2026-12-15 L4 实测抓到）。存原始错误、渲染期解析 ⇒ 热切换随界面重译。
 */
export function bannerText(
  value: unknown,
  labels: {
    forbidden: string;
    conflict: string;
    notFound: string;
    fallback: string;
  },
): string {
  if (typeof value === 'string') return value;
  const status = httpStatus(value);
  const statusMessage =
    status === 403
      ? labels.forbidden
      : status === 409
        ? labels.conflict
        : status === 404
          ? labels.notFound
          : undefined;
  return resolveErrorText(value, {
    statusMessage,
    fallback: labels.fallback,
  });
}
