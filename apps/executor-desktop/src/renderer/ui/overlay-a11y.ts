/**
 * 覆盖层无障碍纯逻辑（C6 / Wave30）
 *
 * 这里只放**不依赖 React、也不依赖 DOM 实例方法**的判据，便于 `node` 下直接自检
 * （`overlay-a11y.selftest.mjs`），并让所有覆盖层共用同一份判据，而不是每个组件各写一份。
 *
 * 与 `ui/overlays.tsx` 的分工（**不要在这里重写 Radix 已有的能力**）：
 *   · Radix 已给：Dialog 的 role="dialog"、FocusScope 的焦点圈定（打开时进内容、
 *     Tab/Shift+Tab 在容器内循环、关闭后把焦点还给打开前那个元素）、Esc → onOpenChange(false)；
 *     Popover 的 Esc 关闭 + 关闭后焦点回触发元素；DropdownMenu 的 role="menu"/"menuitem"
 *     与方向键/Home/End 漫游。
 *   · 本模块补的是 Radix **不给**的判据：aria-modal、labelledby 单源解析、
 *     Esc 兜底判据（只在事件没被底层消费时补关一次）、非模态列表的方向键下标算术。
 */
/** 模态层固定的 role（WAI-ARIA dialog 语义）。 */
export const MODAL_ROLE = 'dialog' as const;

/**
 * 可聚焦候选的最小面：只用到 `getAttribute` / `hasAttribute` / 可选 `focus`，
 * 这样自检可以传普通替身对象，不需要真 DOM 节点。
 */
export interface FocusableCandidate {
  getAttribute(name: string): string | null;
  hasAttribute?(name: string): boolean;
  focus?(): void;
}

/** `querySelectorAll` 的最小面：真 DOM 节点与自检替身都能传。 */
export interface FocusableRoot {
  querySelectorAll(selector: string): ArrayLike<FocusableCandidate>;
}

/**
 * 可聚焦元素选择器（单源）。
 *
 * 顺序不影响 `querySelectorAll` 的 DOM 顺序，这里只是把「Tab 会依次到达的几类控件」写全：
 * 链接、按钮、输入类控件、显式 tabindex、contenteditable。
 */
export function focusableSelector(): string {
  return [
    'a[href]',
    'button:not([disabled])',
    'input:not([disabled]):not([type="hidden"])',
    'select:not([disabled])',
    'textarea:not([disabled])',
    '[tabindex]:not([tabindex="-1"])',
    '[contenteditable="true"]',
  ].join(',');
}

/**
 * 候选是否真的能接焦点：禁用 / aria-disabled / aria-hidden / tabindex<0 / hidden 都跳过。
 * 读屏与键盘用户实际拿不到焦点的元素，不参与循环。
 */
export function isFocusableCandidate(el: FocusableCandidate): boolean {
  if (el.getAttribute('aria-hidden') === 'true') return false;
  if (el.getAttribute('aria-disabled') === 'true') return false;
  if (el.hasAttribute?.('disabled') ?? el.getAttribute('disabled') !== null) return false;
  if (el.hasAttribute?.('hidden')) return false;
  const tabindex = el.getAttribute('tabindex');
  if (tabindex !== null && Number(tabindex) < 0) return false;
  return true;
}

/** 找出容器内全部可聚焦候选（按 DOM 顺序），供 Tab 循环 / 方向键漫游使用。 */
export function selectFocusable(root: FocusableRoot): FocusableCandidate[] {
  const nodes = root.querySelectorAll(focusableSelector());
  const out: FocusableCandidate[] = [];
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];
    if (node && isFocusableCandidate(node)) out.push(node);
  }
  return out;
}

/** 下标归一：负数与越界都折回 `[0, length)`；`length <= 0` 返回 -1（容器里没有可选中的东西）。 */
export function normalizeIndex(index: number, length: number): number {
  if (length <= 0) return -1;
  const value = Number.isFinite(index) ? Math.trunc(index) : 0;
  return ((value % length) + length) % length;
}

/**
 * 焦点循环的下一站（Tab/Shift+Tab 与方向键漫游共用同一套算术）。
 *
 * @param current 当前下标；`-1` 表示容器里还没有焦点（此时向前落到第一个、向后落到最后一个）
 * @param length  候选数量
 * @param delta   步长（+1 前进 / -1 后退）
 * @param wrap    true = 首尾相接（模态里的 Tab 循环、环绕式列表）；false = 到头停住（WAI-ARIA 菜单默认不环绕）
 */
export function nextFocusIndex(current: number, length: number, delta: number, wrap = true): number {
  if (length <= 0) return -1;
  if (length === 1) return 0;
  const step = delta === 0 ? 1 : delta;
  const base = current < 0 ? (step > 0 ? -1 : 0) : normalizeIndex(current, length);
  const next = base + step;
  if (wrap) return normalizeIndex(next, length);
  return Math.min(Math.max(next, 0), length - 1);
}

/** 合法 id：非空、去首尾空白后不含空白字符（`aria-labelledby` 只接受一个 id 令牌）。 */
export function isValidId(id: string | null | undefined): string | null {
  if (typeof id !== 'string') return null;
  const trimmed = id.trim();
  if (trimmed.length === 0) return null;
  if (/\s/.test(trimmed)) return null;
  return trimmed;
}

/**
 * 解析 `aria-labelledby` 的输入：标题元素 id **由调用方传入**。
 *
 * 缺省返回 `undefined` —— 不生成 id、不猜标题（编造一个指向不存在节点的 id，
 * 读屏要么念不出名字，要么念错内容）。内容里用 `<DialogTitle>` 时 Radix 已自动接线，也不必传。
 */
export function resolveLabelledBy(labelledBy?: string | null): string | undefined {
  return isValidId(labelledBy) ?? undefined;
}

export interface ModalAriaInput {
  /** 调用方自绘标题的 id */
  labelledBy?: string | null;
  /** 没有可引用标题时的文本名兜底 */
  ariaLabel?: string | null;
  /** 调用方显式要求的 role（默认 dialog） */
  role?: string | null;
}

/** 模态层要落在 DOM 上的 aria 属性。 */
export interface ModalAria {
  role: string;
  'aria-modal': 'true';
  'aria-labelledby'?: string;
  'aria-label'?: string;
}

/**
 * 模态层的 aria 属性集合。
 *
 * `aria-labelledby` 与 `aria-label` 互斥：调用方给了标题 id 就不再给文本名，
 * 免得两个名称同时存在、读屏按优先级念了一个而用户听到的是另一个。
 */
export function resolveModalAria(input: ModalAriaInput = {}): ModalAria {
  const role = typeof input.role === 'string' && input.role.trim() ? input.role.trim() : MODAL_ROLE;
  const aria: ModalAria = { role, 'aria-modal': 'true' };
  const labelledBy = resolveLabelledBy(input.labelledBy);
  if (labelledBy) {
    aria['aria-labelledby'] = labelledBy;
    return aria;
  }
  const ariaLabel = typeof input.ariaLabel === 'string' ? input.ariaLabel.trim() : '';
  if (ariaLabel) aria['aria-label'] = ariaLabel;
  return aria;
}

/** Esc 事件的最小面（真 `KeyboardEvent` 与自检替身都能传）。 */
export interface EscapeLikeEvent {
  key: string;
  keyCode?: number;
  isComposing?: boolean;
  defaultPrevented?: boolean;
}

/** 是不是一次「可用来关闭」的 Esc：排除输入法组合期间（含 keyCode 229 的兼容路径）。 */
export function isEscapeKey(event: EscapeLikeEvent): boolean {
  if (!event || event.key !== 'Escape') return false;
  if (event.isComposing === true) return false;
  if (typeof event.keyCode === 'number' && event.keyCode === 229) return false;
  return true;
}

/**
 * 兜底判据：这一下 Esc 该不该由我们的统一处理去关覆盖层？
 *
 * 三个条件同时成立才关：覆盖层是打开的、确实是 Esc、事件**还没被消费**（`defaultPrevented === false`）。
 * Radix 的 DismissableLayer 在 document capture 阶段先跑并 `preventDefault()`，
 * 所以正常路径下这里恒为 false —— 不会重复关两次；只有宿主没有 Radix 层、
 * 或更上层把 Esc 用掉了（如输入法/行内编辑）时，才由这里补一次。
 */
export function shouldDismissOnEscape(event: EscapeLikeEvent, open: boolean): boolean {
  if (!open) return false;
  if (!isEscapeKey(event)) return false;
  return event.defaultPrevented !== true;
}

/** 非模态列表的方向键动作（Radix DropdownMenu 自己实现这一套，不要再重复）。 */
export type MenuKeyAction = 'next' | 'prev' | 'first' | 'last';

/**
 * 键位 → 动作：
 *   ArrowDown → next、ArrowUp → prev、Home → first、End → last。
 * Esc 不在这里：非模态浮层的 Esc 由 Radix DismissableLayer 收口。
 */
export function menuKeyAction(key: string): MenuKeyAction | null {
  switch (key) {
    case 'ArrowDown':
      return 'next';
    case 'ArrowUp':
      return 'prev';
    case 'Home':
      return 'first';
    case 'End':
      return 'last';
    default:
      return null;
  }
}

/**
 * 非模态列表按方向键移动后的目标下标。
 *
 * 默认 `wrap = false`：WAI-ARIA 的菜单/列表导航在首尾停住，不像模态里的 Tab 那样环绕；
 * 需要环绕的调用方显式传 `true`。
 */
export function menuListFocusIndex(
  activeIndex: number,
  length: number,
  action: MenuKeyAction,
  wrap = false,
): number {
  if (length <= 0) return -1;
  if (action === 'first') return 0;
  if (action === 'last') return length - 1;
  // 容器里还没有焦点（`activeIndex < 0`）：向前落到首项，向后落到末项 —— 与「从无到有」的直觉一致。
  if (activeIndex < 0) return action === 'prev' ? length - 1 : 0;
  return nextFocusIndex(activeIndex, length, action === 'next' ? 1 : -1, wrap);
}
