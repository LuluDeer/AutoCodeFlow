/**
 * C1（Wave 22）：数字员工待办角标的渲染层共享 store。
 *
 * 数据源是 **主进程推送**（`acfConsole:employeeAttentionChanged`）——渲染层
 * 不直接访问中台、也不发任何 HTTP 请求：主进程每 30s 轮询 inbox/counts +
 * approvals/pending，按本地员工会话目录求交后只推计数（total/byKind/degraded）。
 *
 * 约定（由 preload 的 acfConsole.employeeAttention 提供）：
 *  - get(): Promise<AcfConsoleResult<EmployeeAttentionView>>  读当前快照
 *  - onChanged(cb): () => void                               订阅推送
 *  - remember({employeeName, sessionIds}): Promise<...>       注入本地会话目录
 *
 * 角标语义：`total === null` ⇒ **未知** ⇒ 调用方必须隐藏（不显示 0）。
 * 0 是「确实是零」，由 ModeSwitch 的 `employeeBadge > 0` 判定同样隐藏。
 *
 * 共享方式：模块级 store（useState + 订阅），Sidebar 与 SessionRail 两个
 * 常驻挂载点读同一份值，不经过 App 的 props 链（那会牵动多个 slice 的
 * 文件）。两处都未挂载时 store 仍保留最后值；下一次挂载立刻重读。
 */
import { useEffect, useState } from 'react';

export interface EmployeeAttentionByKind {
  approval: number | null;
  stalled: number | null;
}

export interface EmployeeAttentionView {
  total: number | null;
  byKind: EmployeeAttentionByKind;
  degraded: boolean;
}

export interface EmployeeAttentionRememberInput {
  employeeName?: string;
  sessionIds: string[];
}

/** preload 的 acfConsole.employeeAttention 桥（缺方法时全部可缺省）。 */
export interface EmployeeAttentionBridge {
  get?: () => Promise<unknown>;
  remember?: (input: EmployeeAttentionRememberInput) => Promise<unknown>;
  onChanged?: (cb: (view: unknown) => void) => unknown;
}

function attentionBridge(): EmployeeAttentionBridge | null {
  if (typeof window === 'undefined') return null;
  const host = (
    window as unknown as { electronAPI?: { acfConsole?: Record<string, unknown> } }
  ).electronAPI;
  const candidate = host?.acfConsole?.employeeAttention;
  if (candidate === null || typeof candidate !== 'object') return null;
  return candidate as EmployeeAttentionBridge;
}

/** 把 {ok,data} 包络拆开；非包络按原值处理（兼容直接推 view 的形态）。 */
function unwrapEnvelope(raw: unknown): unknown {
  if (raw !== null && typeof raw === 'object' && 'ok' in raw) {
    const env = raw as { ok?: unknown; data?: unknown };
    return env.ok === true ? env.data : null;
  }
  return raw;
}

/** 任意入参 → 视图；形状非法 ⇒ null（未知）。 */
export function employeeAttentionViewOf(raw: unknown): EmployeeAttentionView | null {
  const value = unwrapEnvelope(raw);
  if (value === null || typeof value !== 'object') return null;
  const rec = value as Record<string, unknown>;
  const total =
    typeof rec.total === 'number' && Number.isFinite(rec.total) && rec.total >= 0
      ? Math.floor(rec.total)
      : null;
  const byKindRec =
    rec.byKind !== null && typeof rec.byKind === 'object'
      ? (rec.byKind as Record<string, unknown>)
      : {};
  const count = (v: unknown): number | null =>
    typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : null;
  return {
    total,
    byKind: { approval: count(byKindRec.approval), stalled: count(byKindRec.stalled) },
    degraded: rec.degraded === true,
  };
}

/** 视图 → 角标数字；null = 未知（隐藏，不显示 0）。 */
export function employeeAttentionBadgeOf(raw: unknown): number | null {
  const view = employeeAttentionViewOf(raw);
  return view ? view.total : null;
}

// ── 模块级 store ────────────────────────────────────────────────────────────
let currentView: EmployeeAttentionView | null = null;
const listeners = new Set<() => void>();
let started = false;
let stopPush: (() => void) | null = null;
let inflight: Promise<number | null> | null = null;

function publish(raw: unknown): void {
  const next = employeeAttentionViewOf(raw);
  if (next === null) return;
  const prev = currentView;
  if (
    prev !== null &&
    prev.total === next.total &&
    prev.degraded === next.degraded &&
    prev.byKind.approval === next.byKind.approval &&
    prev.byKind.stalled === next.byKind.stalled
  ) {
    return;
  }
  currentView = next;
  for (const listener of [...listeners]) listener();
}

function start(): void {
  if (started) return;
  started = true;
  const bridge = attentionBridge();
  if (!bridge) return;
  try {
    if (typeof bridge.onChanged === 'function') {
      const off = bridge.onChanged((view) => publish(view));
      stopPush = typeof off === 'function' ? (off as () => void) : null;
    }
  } catch {
    /* 旧 preload 没有该桥：角标保持隐藏，不影响页面 */
  }
  void refreshEmployeeAttention();
}

/** 主动读一次当前快照（IPC invoke，不是中台 HTTP 请求）。 */
export function refreshEmployeeAttention(): Promise<number | null> {
  const bridge = attentionBridge();
  if (!bridge || typeof bridge.get !== 'function') return Promise.resolve(currentView?.total ?? null);
  if (inflight) return inflight;
  const run = (async (): Promise<number | null> => {
    try {
      const raw = await bridge.get!();
      publish(raw);
    } catch {
      /* 读取失败保持未知（null），不伪造 0 */
    }
    return currentView ? currentView.total : null;
  })();
  inflight = run.finally(() => {
    inflight = null;
  });
  return inflight;
}

/**
 * 把渲染层已加载的员工会话 id 注入主进程的本地目录（求交用）。
 * 由 employee 模块在 listSessions 成功处调用；桥缺失时静默忽略。
 */
export function rememberEmployeeAttentionSessions(
  employeeName: string | null,
  sessionIds: readonly string[],
): void {
  const bridge = attentionBridge();
  if (!bridge || typeof bridge.remember !== 'function') return;
  const ids = sessionIds.filter((id): id is string => typeof id === 'string' && id.length > 0).slice(0, 500);
  try {
    void Promise.resolve(
      bridge.remember({
        employeeName: typeof employeeName === 'string' ? employeeName : '',
        sessionIds: ids,
      }),
    ).catch(() => {});
  } catch {
    /* 桥不可用：下次加载再记 */
  }
}

/**
 * 数字员工待办角标（共享 store）。null ⇒ 隐藏（未知）。
 * 每个调用点（Sidebar / SessionRail 的 ModeSwitch）各调一次，读的是同一份值。
 */
export function useEmployeeAttentionBadge(): number | null {
  const [badge, setBadge] = useState<number | null>(() => (currentView ? currentView.total : null));
  useEffect(() => {
    const listener = () => setBadge(currentView ? currentView.total : null);
    listeners.add(listener);
    listener();
    start();
    return () => {
      listeners.delete(listener);
    };
  }, []);
  return badge;
}

/** 供测试 / 排障：完整视图（含 byKind / degraded）。 */
export function useEmployeeAttentionView(): EmployeeAttentionView | null {
  const [view, setView] = useState<EmployeeAttentionView | null>(() => currentView);
  useEffect(() => {
    const listener = () => setView(currentView);
    listeners.add(listener);
    listener();
    start();
    return () => {
      listeners.delete(listener);
    };
  }, []);
  return view;
}

/** 仅供 selftest：重置模块级 store 与推送订阅。 */
export function resetEmployeeAttentionStoreForTest(): void {
  if (stopPush) stopPush();
  stopPush = null;
  started = false;
  currentView = null;
  inflight = null;
  listeners.clear();
}
