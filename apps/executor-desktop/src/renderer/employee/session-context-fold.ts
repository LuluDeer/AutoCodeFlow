/**
 * C3（Wave 32）：**运行中上下文折叠账本**的桌面只读投影（纯函数 + 一个桥调用口）。
 *
 * ## 缺口（这一层要补什么）
 * 服务端每轮把折叠派生结果写回会话行（`contextFoldStreak` / `contextFoldLedger`），
 * 会话因「连续折了仍超窗」终止时只留一句中文 `errorMessage`。员工侧此前**完全没有
 * 读面**：会话详情回的是未经压缩的原始 steps（快照行从不改写），于是「它怎么忘了
 * 我刚说的」永远无解——客户端看到的上下文比模型看到的多。
 *
 * ## 三条纪律（与服务端投影同口径）
 *  ① **三态**：`absent`（从未落过账本，列 NULL）/ `empty`（空数组）/ `present`（有行）。
 *     `absent` **不得**渲染成「未折叠」——「没发生」与「没数据」在本仓此前一直被
 *     混成一个零值，那是主导缺陷类。
 *  ② **坏形状整份报错、不伪造空列表**：响应信封非法 ⇒ 返回 `null`，由 UI 显式说
 *     「读取失败」；只有形状合法时才谈「没有折叠」。
 *  ③ **只渲染事实**：条目只显示轮次 / 折叠条数 / 折叠前后 token；`digestHash` 不进
 *     UI（它是核对用的指纹，不是给人读的），`detail` 只作为服务端给的原文展示，
 *     **不做正则解析**（受控的是 `code`）。
 *
 * ## 桥（不归本切片接线）
 * 本文件按 `window.electronAPI.acfConsole.employeeSessionContextFolds` 约定调用：
 * 入参 `{ sessionId, limit }`，回包是 `{ ok: true, data } | { ok: false, error, status }`
 * （与 `api.ts` 的 `callData` 同一信封）。方法缺席 ⇒ `unavailable`（**不渲染**，
 * 绝不伪造成「没有折叠」）。ipc/preload/electron-api.d.ts 的接线见回报。
 */
/** 桌面默认展示的最近条数（与服务端默认 limit 一致）。 */
export const CONTEXT_FOLD_VIEW_LIMIT = 5;

/** 账本列三态。 */
export type ContextFoldLedgerState = 'absent' | 'empty' | 'present';

/** 一条折叠记录（服务端白名单投影的子集；坏值 ⇒ null）。 */
export interface ContextFoldEntryView {
  turnSeq: number;
  foldedMessages: number | null;
  tokensBefore: number | null;
  tokensAfter: number | null;
}

/** 成因归因（`code` 是受控码；`detail` 是原文，不做解析）。 */
export interface ContextFoldAttributionView {
  code: string;
  detail: string | null;
}

/** `GET /agent/sessions/:id/context-folds` 归一后的视图。 */
export interface ContextFoldView {
  state: ContextFoldLedgerState;
  streak: number;
  streakLimit: number;
  converged: boolean;
  attribution: ContextFoldAttributionView | null;
  entries: ContextFoldEntryView[];
  total: number;
  limit: number;
  truncated: boolean;
  dropped: number;
}

/** 拉取结果：三态互斥，UI 各自有明确语义（缺席不渲染、错误显式说）。 */
export type ContextFoldLoadResult =
  | { kind: 'ready'; view: ContextFoldView }
  | { kind: 'unavailable' }
  | { kind: 'error' };

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function count(v: unknown): number | null {
  const n = typeof v === 'string' ? Number(v) : v;
  if (typeof n !== 'number' || !Number.isFinite(n)) return null;
  const i = Math.trunc(n);
  return i >= 0 ? i : null;
}

function turnSeq(v: unknown): number | null {
  const i = count(v);
  return i !== null && i >= 1 ? i : null;
}

/**
 * 响应信封 → 视图；形状非法 ⇒ `null`（调用方显式报错，绝不伪造空列表）。
 *
 * 条目是**服务端白名单**的子集：这里再取一遍需要的四列，是因为「协议版本」与
 * 「本客户端版本」可以不同步（旧服务端/新客户端），多出来的列不该悄悄进渲染层。
 */
export function normalizeContextFoldResponse(raw: unknown): ContextFoldView | null {
  if (!isRecord(raw)) return null;
  const rawEntries = raw.entries;
  if (!Array.isArray(rawEntries)) return null;

  const entries: ContextFoldEntryView[] = [];
  for (const row of rawEntries) {
    if (!isRecord(row)) continue;
    const seq = turnSeq(row.turnSeq);
    if (seq === null) continue; // 没有轮次的行无法落到时间线上，只丢弃这一行
    entries.push({
      turnSeq: seq,
      foldedMessages: count(row.foldedMessages),
      tokensBefore: count(row.tokensBefore),
      tokensAfter: count(row.tokensAfter),
    });
  }

  const rawState = raw.state;
  const state: ContextFoldLedgerState =
    rawState === 'present' || rawState === 'empty' || rawState === 'absent'
      ? rawState
      : entries.length > 0
        ? 'present'
        : 'absent';

  const attributionRaw = raw.attribution;
  const attribution: ContextFoldAttributionView | null =
    isRecord(attributionRaw) && typeof attributionRaw.code === 'string' && attributionRaw.code.trim() !== ''
      ? {
          code: attributionRaw.code.trim(),
          detail:
            typeof attributionRaw.detail === 'string' && attributionRaw.detail.trim() !== ''
              ? attributionRaw.detail
              : null,
        }
      : null;

  return {
    state,
    streak: count(raw.streak) ?? 0,
    streakLimit: count(raw.streakLimit) ?? 0,
    converged: raw.converged === true,
    attribution,
    entries,
    total: count(raw.total) ?? entries.length,
    limit: count(raw.limit) ?? CONTEXT_FOLD_VIEW_LIMIT,
    truncated: raw.truncated === true,
    dropped: count(raw.dropped) ?? 0,
  };
}

/**
 * 是否占位：有折叠行 / 有连续未收敛计数 / 已因折叠终止 / 有成因归因 ⇒ 渲染。
 *
 * 其余情况（`absent`、`empty`、全零）**一个字都不渲染**——「本次会话没折叠过」
 * 是常态，常态不该在会话面里占一块地。
 */
export function isContextFoldVisible(view: ContextFoldView | null): boolean {
  if (!view) return false;
  if (view.entries.length > 0) return true;
  if (view.streak > 0) return true;
  if (view.converged) return true;
  return view.attribution !== null;
}

/** 渲染片段的**结构化**形态（文案由 texts 层拼，纯函数只管事实与顺序）。 */
export type ContextFoldPart =
  | { kind: 'converged'; code: string; detail: string | null }
  | { kind: 'streak'; streak: number; limit: number; remaining: number }
  | { kind: 'entry'; turnSeq: number; foldedMessages: number | null; tokensBefore: number | null; tokensAfter: number | null }
  | { kind: 'truncated'; shown: number; total: number }
  | { kind: 'dropped'; dropped: number };

/**
 * 视图 → 渲染片段（顺序固定：先结论/风险，再明细，最后是「少了什么」的标注）。
 *
 * `remaining` = 还差几轮触发终止（`limit - streak`，下限 0）；`limit` 未知（0）时
 * 也返回 0 —— 与其编一个阈值，不如让文案退化成「连续折叠」。
 */
export function contextFoldParts(view: ContextFoldView): ContextFoldPart[] {
  const parts: ContextFoldPart[] = [];
  if (view.converged) {
    parts.push({
      kind: 'converged',
      code: view.attribution?.code ?? 'unknown',
      detail: view.attribution?.detail ?? null,
    });
  } else if (view.streak > 0) {
    parts.push({
      kind: 'streak',
      streak: view.streak,
      limit: view.streakLimit,
      remaining: view.streakLimit > 0 ? Math.max(0, view.streakLimit - view.streak) : 0,
    });
  }
  for (const entry of view.entries) {
    parts.push({
      kind: 'entry',
      turnSeq: entry.turnSeq,
      foldedMessages: entry.foldedMessages,
      tokensBefore: entry.tokensBefore,
      tokensAfter: entry.tokensAfter,
    });
  }
  // 「被截断」必须可见：把「最近 5 次」误读成「一共 5 次」正是这一类的典型事故。
  if (view.truncated) {
    parts.push({ kind: 'truncated', shown: view.entries.length, total: view.total });
  }
  if (view.dropped > 0) {
    parts.push({ kind: 'dropped', dropped: view.dropped });
  }
  return parts;
}

/** 桥方法名（preload 必须暴露这个键；缺席 ⇒ 本小节不渲染）。 */
export const CONTEXT_FOLD_BRIDGE_FN = 'employeeSessionContextFolds';

interface BridgeEnvelope {
  ok?: unknown;
  data?: unknown;
  error?: unknown;
}

function bridgeFn(): ((...args: unknown[]) => Promise<unknown>) | null {
  if (typeof window === 'undefined') return null;
  const host = (window as unknown as { electronAPI?: { acfConsole?: Record<string, unknown> } })
    .electronAPI;
  const fn = host?.acfConsole?.[CONTEXT_FOLD_BRIDGE_FN];
  return typeof fn === 'function' ? (fn as (...args: unknown[]) => Promise<unknown>) : null;
}

/**
 * 读一次折叠账本。**永不抛出**：三种结果都是显式状态，UI 不需要 try/catch。
 *
 * 为什么缺席/失败都返回状态而不是抛错：这是会话面里的一个**次要**小节，
 * 让它把整个面板拖进错误态（或反过来静默消失）都是更差的选择——前者打扰人，
 * 后者让人以为「没有折叠」。所以：缺席 ⇒ 什么都不渲染；失败 ⇒ 一行可重试的提示。
 */
export async function loadSessionContextFolds(
  sessionId: string,
): Promise<ContextFoldLoadResult> {
  const fn = bridgeFn();
  if (!fn) return { kind: 'unavailable' };
  if (typeof sessionId !== 'string' || sessionId.trim() === '') {
    return { kind: 'error' };
  }
  let raw: unknown;
  try {
    raw = await fn({ sessionId, limit: CONTEXT_FOLD_VIEW_LIMIT });
  } catch {
    return { kind: 'error' };
  }
  const env = isRecord(raw) ? (raw as BridgeEnvelope) : null;
  if (!env || env.ok !== true) return { kind: 'error' };
  const view = normalizeContextFoldResponse(env.data);
  if (!view) return { kind: 'error' };
  return { kind: 'ready', view };
}

/**
 * 是否「读了但确实没有折叠」（区别于「读失败/读不到」）。
 *
 * 只用于 UI 决策；**不要**把它当成「未折叠」的正向证据渲染出来（纪律①）。
 */
export function isContextFoldEmpty(view: ContextFoldView): boolean {
  return view.state !== 'present' && view.streak === 0 && !view.converged && view.attribution === null;
}
