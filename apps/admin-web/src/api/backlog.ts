/**
 * R4 / R5 —— 积压视图行对象缓存 + 列表行浅比较（见
 * `docs/archive/audits/2026-12-01-optimization/web-runtime-round2.md`）。
 *
 * ## R4：为什么需要这一层
 *
 * `?attention=backlog` 的数据模型是「后端只给 id 集合，行对象自己补齐」
 * （`pages/agent-sessions/backlog.ts`）。改造前 `AgentSessionsPage` 的每次
 * `load()`（含 15s 静默轮询）都无条件调用 `fetchBacklogRows`，重拉 ≤200 行
 * **全字段**会话——`AgentSession` 带 `contextJson/scopeJson/budgetJson/resultJson`
 * 四个任意 JSON 列，单拍 60–300 KB，而表格只渲染 20 行。
 *
 * 后端 `/agent/sessions` **不支持 ids 过滤**（`agentApi.list` 的入参只有
 * kind/status/page/pageSize/stalled），所以缓存按 id 收敛，而不是按 id 请求：
 *
 *   ① ids 集合（+ 影响行内容的 scope，如 kind 筛选）与上一拍一致
 *      ⇒ `resolve` **不发任何请求**、不产生新数组（整拍零请求）；
 *   ② ids 有变化 ⇒ 只调用一次行加载器（仍是现有 ≤2 页 pageSize=100 的请求），
 *      按 id 合并：**内容未变的行复用旧对象引用**（丢弃服务端新对象），
 *      只有新增 id / 内容变化的行才换引用；
 *   ③ 行内容比较走 `rowSignature`——浅比较口径（id + 状态 + 关键可变字段），
 *      大 JSON 列不参与序列化（见下）。
 *
 * ## R5：行浅比较
 *
 * 轮询把服务端全新对象数组塞进 `setItems` 会让 antd Table 整表重渲染
 * （120–160 单元格/拍/表）。两个页面在 `setItems` 前都做同口径浅比较：
 * `AgentSessionsPage` 走这里的 `useRowsState` / `rowsUnchanged`；
 * `SopsPage` 用等价的行签名字符串（避免把本模块变成两个 lazy 页共享的
 * 新 chunk）。无变化保留旧数组，React 直接 bail out。**不做** React.memo 全站改造。
 */

import { useCallback, useRef, useState } from 'react';
// C3：探测周期走 R7 的确定性抖动工厂（与 9 处轮询同源）。
// 依赖方向：queries.ts **不** import backlog.ts，故此处反向 import 不成环。
import { jittered } from './queries';

/** `resolve` 的输入：ids 集合 + 影响行内容的额外维度。 */
export interface BacklogCacheInput {
  readonly ids: readonly string[];
  /**
   * 影响行内容的额外维度（如 kind 筛选）。变化即视为缓存失效——
   * 否则切筛选后会把旧 kind 的行对象当成命中。
   */
  readonly scope?: string;
}

export interface BacklogRowCacheResult<T> {
  /** 按入参 ids 顺序排列、且当前缓存里有的行。 */
  rows: T[];
  /** 0 = 命中缓存（零请求）；1 = 调用了一次行加载器（内部 1–2 个分页请求）。 */
  fetches: 0 | 1;
  /** ids 集合（+ scope）相对上一拍是否变化。 */
  idsChanged: boolean;
  /** 整拍无事可做：零请求且 ids 未变（调用方应直接 return，不 setState）。 */
  unchanged: boolean;
  /** 复用旧对象引用的行数。 */
  reused: number;
  /** 新增或内容变化（换引用）的行数。 */
  patched: number;
}

export interface BacklogRowCache<T extends { id: string }> {
  resolve(
    input: BacklogCacheInput,
    load: (input: BacklogCacheInput) => Promise<readonly T[]>,
    opts?: { force?: boolean },
  ): Promise<BacklogRowCacheResult<T>>;
  /** 当前缓存行数（测试/诊断用）。 */
  size(): number;
  reset(): void;
}

/**
 * R5 浅比较时**不参与**的字段：
 * · AgentSession 的四个任意 JSON 列（体积按行 0.3–1.5 KB，展示面在详情抽屉，
 *   不在列表行）；
 * · Sop 的正文 / front-matter（列表列只渲染 slug/title/status/version/updatedAt，
 *   正文在详情抽屉单独取）。
 * 这些字段每拍全量 JSON.stringify 得不偿失，且变化不值得让整表重渲染。
 */
const VOLATILE_FIELDS = new Set([
  'contextJson',
  'scopeJson',
  'budgetJson',
  'resultJson',
  'frontMatterJson',
  'bodyMarkdown',
]);

/**
 * 行内容签名（浅比较口径）：除 `VOLATILE_FIELDS`（体积大且列表列不渲染）外的全部自有字段。
 * 键排序保证对象字面量键序不同不影响判定；`undefined` 归一为 `null`，
 * 与服务端 JSON 序列化（缺字段 = null）对齐。
 */
export function rowSignature(row: object): string {
  const src = row as Record<string, unknown>;
  const keys = Object.keys(src)
    .filter((key) => !VOLATILE_FIELDS.has(key))
    .sort();
  return JSON.stringify(keys.map((key) => [key, src[key] ?? null]));
}

/**
 * 两段行数组是否「渲染上等价」：长度一致，且逐位 id 相同、行签名相同。
 *
 * 引用相同直接跳过签名计算（缓存合并后的常见路径）。返回 true 时调用方
 * 应保留旧数组引用，让 React bail out。
 */
export function rowsUnchanged<T extends { id: string }>(
  prev: readonly T[],
  next: readonly T[],
): boolean {
  if (prev === next) return true;
  if (prev.length !== next.length) return false;
  for (let i = 0; i < prev.length; i += 1) {
    const before = prev[i];
    const after = next[i];
    if (before === after) continue;
    if (before === undefined || after === undefined) return false;
    if (before.id !== after.id) return false;
    if (rowSignature(before) !== rowSignature(after)) return false;
  }
  return true;
}

/**
 * R6 —— 积压视图的低频 ids 探测（R4 零请求取舍的产品化补位）。
 *
 * ## 为什么需要它
 *
 * R4 让「ids 集合未变」的静默拍变成**零请求零重渲染**：15s 拍不再重拉
 * `fetchBacklogRows`，行对象全部来自 `createBacklogRowCache` 的缓存。代价是
 * 缓存里的行对象**只反映它被拉取那一刻的状态**——某条积压会话从 pending 变成
 * running/succeeded（行状态、用量、开始时间都变了），只要 ids 集合不变，页面就
 * 一直显示旧行，用户只能手动点「刷新」。
 *
 * ## 做法：60s 一次轻量 count 探测
 *
 * - 每 `BACKLOG_PROBE_INTERVAL_MS`（60s，即 4 个 15s 拍）调一次
 *   `agentApi.backloggedCount()`——它只返回 `sessionIds/count/probed/truncated`，
 *   **不含行对象**（无 `contextJson/scopeJson/budgetJson/resultJson` 四个大 JSON
 *   列），响应体比一次行加载小两个数量级；15s 拍本身仍然是零请求。
 * - `count` 变化 ⇒ 用探测到的新快照（含新 ids）触发**一次**行加载；
 *   `count` 未变 ⇒ 什么都不做（不 setState、不请求）。
 * - 页面 hidden（`document.visibilityState === 'hidden'`）⇒ 本拍直接跳过，
 *   不发任何请求（后台标签页不烧流量；回前台下一拍自然恢复）。
 * - 探测失败 ⇒ 静默吞掉（不弹错、不写错误态），下拍再试。
 *
 * ## 为什么是 count 而不是 ids 签名
 *
 * 后端 `/agent/sessions/backlogged` 的 `sessionIds` 有 200 条探测上限
 * （`truncated`），超限后**集合内容变化但 count 可能不变**——所以 count 是主
 * 判据；也正因为如此，「count 相同但行内容变化」只能落到下一次人工刷新
 * （见任务风险说明，升级路径是比较 ids 签名，代价是截断场景下依旧漏检）。
 */

/**
 * 探测周期的**基准值**：60s。
 *
 * C3（Round 3 收口）：实际排程周期改为 R7 的确定性抖动
 * `backlogProbeIntervalMs()`（见下）。旧实现直接把这个常量交给
 * `setInterval`，而它的注释自承「jittered 工厂本轮尚未落盘，合并后应改」——
 * 工厂早已落盘，注释失效而代码没跟：多标签页/多页面的探针相位都与**挂载时刻**
 * 对齐 ⇒ 同源标签页锁步，后端在同一个瞬间收到 N 发 `backloggedCount()`。
 * 与 R7 修过的 9 处轮询同款口径：`base ± 20%`（48–72s），同一 key 恒定。
 */
export const BACKLOG_PROBE_INTERVAL_MS = 60_000;

/**
 * C3：探针实际周期 = `jittered(60_000, 'backlog-probe')`，落在 [48_000, 72_000]。
 *
 * 为什么是函数而不是模块级常量：`jittered` 是纯确定性哈希（同一 key 恒同值），
 * 两种写法结果一致；但用函数可以把「相位键」和「基准值」放在一处，且测试可以
 * 直接断言而不依赖模块求值时机。每次调用同值 ⇒ 不会让定时器周期抖动重排。
 */
export function backlogProbeIntervalMs(): number {
  return jittered(BACKLOG_PROBE_INTERVAL_MS, 'backlog-probe');
}

/** 探测端点返回的快照（`sessionIds` 已归一为字符串数组）。 */
export interface BacklogProbeSnapshot {
  readonly ids: string[];
  readonly count: number;
  readonly probed: number;
  readonly truncated: boolean;
}

/**
 * 归一化探测响应：后端字段可能缺失/为 null（老后端、降级响应），
 * 一律给保守默认值——`count` 非有限数时按 0（未知不冒充有变化）。
 */
export function normalizeBacklogSnapshot(raw: unknown): BacklogProbeSnapshot {
  const src = (raw ?? {}) as {
    sessionIds?: unknown;
    count?: unknown;
    probed?: unknown;
    truncated?: unknown;
  };
  return {
    ids: Array.isArray(src.sessionIds)
      ? src.sessionIds.filter((id): id is string => typeof id === 'string')
      : [],
    count: typeof src.count === 'number' && Number.isFinite(src.count) ? src.count : 0,
    probed: typeof src.probed === 'number' && Number.isFinite(src.probed) ? src.probed : 0,
    truncated: src.truncated === true,
  };
}

export interface BacklogProbeOptions {
  /** 轻量探测：只取 count/ids，不取行对象。 */
  read: () => Promise<unknown>;
  /** 当前生效快照的 count；`null` = 还没有快照（首屏未就绪），本拍跳过。 */
  currentCount: () => number | null;
  /** hidden 守卫（默认真实 `document.visibilityState`）。 */
  isHidden?: () => boolean;
  /** count 变化时回调新快照（调用方据此换快照 + 触发一次行加载）。 */
  onCountChanged: (snapshot: BacklogProbeSnapshot) => void;
  intervalMs?: number;
}

/**
 * 启动探测定时器，返回 stop（clearInterval）。
 *
 * 三条门（gate）顺序即短路顺序：
 *   ① hidden ⇒ 跳过（连读都不读）；
 *   ② 无快照（首屏未就绪）⇒ 跳过；
 *   ③ count 与当前快照相同 ⇒ 什么都不做（**不** setState）。
 * 探测抛错 ⇒ 静默返回（下拍再试）。上一拍还在飞时本拍跳过（不叠加并发）。
 */
export function startBacklogProbe(opts: BacklogProbeOptions): () => void {
  const isHidden = opts.isHidden ?? (() => document.visibilityState === 'hidden');
  let stopped = false;
  let inFlight = false;

  const tick = async (): Promise<void> => {
    if (stopped || inFlight) return;
    // ① hidden 守卫：后台标签页不烧流量。
    if (isHidden()) return;
    // ② 还没有快照：无可比较的基准，本拍跳过（首屏 load 会自己拉）。
    const before = opts.currentCount();
    if (before === null) return;
    inFlight = true;
    let raw: unknown;
    try {
      raw = await opts.read();
    } catch {
      // ③ 探测失败静默：不弹错、不写错误态，下拍再试。
      return;
    } finally {
      inFlight = false;
    }
    if (stopped) return;
    const next = normalizeBacklogSnapshot(raw);
    // ④ count 未变 ⇒ 什么都不做（零请求、零提交）。
    if (next.count === before) return;
    opts.onCountChanged(next);
  };

  const timer = setInterval(() => {
    void tick();
  }, opts.intervalMs ?? backlogProbeIntervalMs());
  return () => {
    stopped = true;
    clearInterval(timer);
  };
}

/**
 * R5：带浅比较的列表行 state。`commit(next)` 内容未变时保留旧数组并返回
 * false（不 setState、不重渲染）；有变化才换数组并返回 true。
 *
 * 只收 `id` 约束：AgentSession 等行类型可直接用。
 */
export function useRowsState<T extends { id: string }>(): readonly [T[], (next: readonly T[]) => boolean] {
  const [rows, setRows] = useState<T[]>([]);
  const rowsRef = useRef<T[]>([]);
  const commit = useCallback((next: readonly T[]): boolean => {
    if (rowsUnchanged(rowsRef.current, next)) return false;
    const stable = next as T[];
    rowsRef.current = stable;
    setRows(stable);
    return true;
  }, []);
  return [rows, commit] as const;
}

/** R5：数字型分页元数据提交（同值不 setState，避免无意义提交）。 */
export function commitNumber(ref: { current: number }, set: (next: number) => void, next: number): void {
  if (ref.current === next) return;
  ref.current = next;
  set(next);
}

const ID_JOINER = '\u0000';
const SCOPE_JOINER = '\u0001';

function signatureOf(input: BacklogCacheInput): string {
  const ids = Array.isArray(input.ids) ? input.ids : [];
  return `${[...ids].sort().join(ID_JOINER)}${SCOPE_JOINER}${input.scope ?? ''}`;
}

/**
 * 按 id 缓存积压视图的行对象（R4）。
 *
 * 生命周期跟着组件实例（`useRef(createBacklogRowCache())`）；`load` 由调用方
 * 传入而不是构造时注入，这样 kind 筛选变化可以走 `scope` 失效，不会拿到
 * 闭包里的旧筛选。
 */
export function createBacklogRowCache<T extends { id: string }>(): BacklogRowCache<T> {
  const rows = new Map<string, T>();
  let lastSignature: string | null = null;
  let lastScope: string | undefined;

  const ordered = (ids: readonly string[]): T[] => {
    const out: T[] = [];
    for (const id of ids) {
      const row = rows.get(id);
      if (row !== undefined) out.push(row);
    }
    return out;
  };

  return {
    async resolve(input, load, opts) {
      const ids = Array.isArray(input.ids) ? input.ids : [];
      const signature = signatureOf(input);
      const idsChanged = signature !== lastSignature;
      // scope（kind 筛选）变化时缓存里的行来自旧筛选，必须重拉；
      // 不能因为「ids 都在缓存里」就当作命中。
      const scopeChanged = input.scope !== lastScope;
      const force = opts?.force === true;

      // ① ids 未变（非强制刷新）⇒ 整拍零请求，直接把缓存行按 ids 顺序交回。
      if (!force && !idsChanged) {
        return {
          rows: ordered(ids),
          fetches: 0,
          idsChanged: false,
          unchanged: true,
          reused: ids.length,
          patched: 0,
        };
      }

      const missing = ids.filter((id) => !rows.has(id));

      // ② ids 顺序变了但没有缺失 id（且 scope 未变）⇒ 仍然零请求（只需重排/失效签名）。
      if (!force && !scopeChanged && missing.length === 0) {
        lastSignature = signature;
        lastScope = input.scope;
        return {
          rows: ordered(ids),
          fetches: 0,
          idsChanged,
          unchanged: false,
          reused: ids.length,
          patched: 0,
        };
      }

      // ③ 有缺失 id（或强制刷新）⇒ 调用一次行加载器，再按 id 合并。
      const incoming = await load(input);
      lastSignature = signature;
      lastScope = input.scope;

      const wanted = new Set(ids);
      const incomingById = new Map<string, T>();
      for (const row of incoming ?? []) {
        if (row && typeof row.id === 'string' && wanted.has(row.id)) {
          incomingById.set(row.id, row);
        }
      }

      // 与改造前语义对齐：行集合 = 本次请求到的行 ∩ ids（未返回的 id 不显示）。
      for (const id of [...rows.keys()]) {
        if (!incomingById.has(id)) rows.delete(id);
      }

      let reused = 0;
      let patched = 0;
      for (const [id, row] of incomingById) {
        const cached = rows.get(id);
        if (cached !== undefined && rowSignature(cached) === rowSignature(row)) {
          reused += 1;
          continue; // 丢弃服务端新对象，保留旧引用（避免整表重渲染）
        }
        rows.set(id, row);
        patched += 1;
      }

      return { rows: ordered(ids), fetches: 1, idsChanged, unchanged: false, reused, patched };
    },
    size() {
      return rows.size;
    },
    reset() {
      rows.clear();
      lastSignature = null;
      lastScope = undefined;
    },
  };
}
