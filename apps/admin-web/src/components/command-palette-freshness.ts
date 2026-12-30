/**
 * R90-D3 · 命令面板搜索的「新鲜 / 保留」窗口 + 快捷打开上下文可用性（纯函数，无 React / 无 DOM）。
 *
 * 范式来源：
 *   - R16 command-palette/go-to.tsx：面板搜索声明 fresh / keep 新鲜窗口——窗口内复用结果，过期重查；
 *   - R15 app-commands/quick-open-command.ts：快捷打开是状态机——已开则关，
 *     且仅在「上下文可用」时打开（输入框聚焦 / 其它弹层打开时不可用）。
 */

/** 结果在窗口内直接复用（不再发请求）。 */
export const PALETTE_FRESH_MS = 5000;
/** 结果的保留上限（超过即丢弃，重查时先回 loading 态）。 */
export const PALETTE_KEEP_MS = 5000;

export type PaletteFreshness = 'fresh' | 'requery' | 'discard';

export interface PaletteFreshnessWindow {
  freshMs?: number;
  keepMs?: number;
}

/**
 * 缓存新鲜度判定（cachedAt = 结果产出时刻，now = 当前时刻）：
 *   - 'fresh'   ：窗口内 —— 直接复用，不发请求；
 *   - 'requery' ：超过 fresh 但仍在 keep 内 —— 重新查询，期间保留旧结果（stale-while-revalidate）；
 *   - 'discard' ：超出 keep 或没有缓存 —— 丢弃旧结果，重新查询（先回 loading 态）。
 * 时钟回拨（age < 0）按 fresh 处理；keepMs 小于 freshMs 时按 freshMs 夹取。
 */
export function shouldRequery(
  cachedAt: number | null | undefined,
  now: number,
  win: PaletteFreshnessWindow = {},
): PaletteFreshness {
  if (typeof cachedAt !== 'number' || !Number.isFinite(cachedAt)) return 'discard';
  const freshMs = Math.max(0, win.freshMs ?? PALETTE_FRESH_MS);
  const keepMs = Math.max(freshMs, win.keepMs ?? PALETTE_KEEP_MS);
  const age = now - cachedAt;
  if (age < 0) return 'fresh';
  if (age <= freshMs) return 'fresh';
  if (age <= keepMs) return 'requery';
  return 'discard';
}

export interface QuickOpenContext {
  /** 快捷打开（命令面板）当前是否已打开。 */
  isOpen: boolean;
  /** 焦点是否在可编辑目标（input / textarea / select / contentEditable）里。 */
  editableTarget: boolean;
  /** 是否已有其它弹层（速查 Modal / Drawer 等）打开中。 */
  overlayOpen: boolean;
}

export type QuickOpenDecision = 'open' | 'close' | 'ignore';

/**
 * 快捷打开状态机（R15 范式）：
 *   - 已开 → 关（不受上下文影响：焦点就在面板输入框里时再按一次仍要能关）；
 *   - 关闭态 + 输入框聚焦 → ignore（不抢占输入）；
 *   - 关闭态 + 其它弹层打开 → ignore（让路，不叠两个弹层）；
 *   - 其余 → open。
 */
export function nextQuickOpenAction(ctx: QuickOpenContext): QuickOpenDecision {
  if (ctx.isOpen) return 'close';
  if (ctx.editableTarget) return 'ignore';
  if (ctx.overlayOpen) return 'ignore';
  return 'open';
}

/** 上下文可用性：关闭态下能不能打开快捷打开。 */
export function canOpenQuickOpen(ctx: Omit<QuickOpenContext, 'isOpen'> & { isOpen?: boolean }): boolean {
  return (
    nextQuickOpenAction({
      isOpen: ctx.isOpen ?? false,
      editableTarget: ctx.editableTarget,
      overlayOpen: ctx.overlayOpen,
    }) === 'open'
  );
}
