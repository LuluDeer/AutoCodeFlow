/**
 * UX-WORKBENCH-POWERKEYS：工作台高频键盘快捷键 Hook 与纯判定工具。
 *
 * ── 快捷键映射（唯一事实源 WORKBENCH_POWER_KEYS，供 KeyboardHintsFloatingBar 同步渲染）──
 *   Alt+1..9           切换第 1..9 个工作台标签页（0-based idx: 0..8；编辑区聚焦时避让）
 *   Cmd/Ctrl+Shift+N   新建会话（Mac ⌘⇧N / Win·Linux Ctrl+Shift+N）
 *   Cmd/Ctrl+Shift+L   打开当前会话 LLM Trace（Mac ⌘⇧L / Win·Linux Ctrl+Shift+L）
 *   Cmd/Ctrl+Shift+M   打开多模型竞技场（Mac ⌘⇧M / Win·Linux Ctrl+Shift+M）
 *   Cmd/Ctrl+Shift+K   打开上下文操作 / 聚焦会话检索（Mac ⌘⇧K / Win·Linux Ctrl+Shift+K）
 *   ArrowUp（空输入框）回填上一条已发提示词（由纯函数 isRecallPreviousKey 判定）
 *
 * ── 护栏 ──────────────────────────────────────────────────────────────────────
 *   1. IME 组合输入（e.isComposing / keyCode 229）一律静默忽略；
 *   2. e.repeat 连发 / 已 defaultPrevented 的事件一律忽略；
 *   3. Alt+1..9 检查 target 与 document.activeElement，处于可编辑控件内默认让路
 *      （避免 macOS Option+数字 或欧洲键盘 AltGr+数字 打字被劫持）；
 *   4. Cmd/Ctrl+Shift+K 命中且存在回调时阻断同窗传播，避免误触发全局 ⌘K 命令面板；
 *   5. 仅在回调已提供时 preventDefault，未绑定的组合键完整保留宿主默认行为。
 */
import { useEffect, useRef } from 'react';
import { isMacPlatform } from '../../layouts/shortcut-hint';
import { isImeComposingEvent } from './composer-triggers';

export type WorkbenchPowerKeyId =
  | 'switchTab'
  | 'newSession'
  | 'openTrace'
  | 'openArena'
  | 'focusSearch'
  | 'recallPrevious';

export type WorkbenchPowerKeyGroup = 'navigation' | 'inspect' | 'composer';

export interface WorkbenchPowerKeyDescriptor {
  readonly id: WorkbenchPowerKeyId;
  readonly group: WorkbenchPowerKeyGroup;
  readonly macKeys: readonly string[];
  readonly winKeys: readonly string[];
  readonly label: { readonly zh: string; readonly en: string };
  readonly description: { readonly zh: string; readonly en: string };
  /** 仅在非编辑区激活（或输入框为空）时触发的提示标记 */
  readonly requiresNonEditable?: boolean;
}

/**
 * 工作台快捷键唯一事实源：Hook 监听与 KeyboardHintsFloatingBar 键帽速查面板共用。
 */
export const WORKBENCH_POWER_KEYS: readonly WorkbenchPowerKeyDescriptor[] = [
  {
    id: 'switchTab',
    group: 'navigation',
    macKeys: ['⌥', '1–9'],
    winKeys: ['Alt', '1–9'],
    label: { zh: '切换工作台标签页', en: 'Switch workbench tab' },
    description: { zh: '快速定位第 1–9 个活跃会话标签', en: 'Jump to active tab 1–9' },
    requiresNonEditable: true,
  },
  {
    id: 'newSession',
    group: 'navigation',
    macKeys: ['⌘', '⇧', 'N'],
    winKeys: ['Ctrl', 'Shift', 'N'],
    label: { zh: '新建会话', en: 'New session' },
    description: { zh: '开启空白对话工作台', en: 'Start a fresh session' },
  },
  {
    id: 'focusSearch',
    group: 'navigation',
    macKeys: ['⌘', '⇧', 'K'],
    winKeys: ['Ctrl', 'Shift', 'K'],
    label: { zh: '会话检索 / 上下文操作', en: 'Focus search / context' },
    description: { zh: '聚焦会话检索或唤起上下文压缩与分支', en: 'Focus session search or context actions' },
  },
  {
    id: 'openTrace',
    group: 'inspect',
    macKeys: ['⌘', '⇧', 'L'],
    winKeys: ['Ctrl', 'Shift', 'L'],
    label: { zh: '打开 LLM Trace', en: 'Open LLM Trace' },
    description: { zh: '查看当前会话调用链与模型耗时', en: 'Inspect LLM trace for current session' },
  },
  {
    id: 'openArena',
    group: 'inspect',
    macKeys: ['⌘', '⇧', 'M'],
    winKeys: ['Ctrl', 'Shift', 'M'],
    label: { zh: '打开多模型竞技场', en: 'Open Model Arena' },
    description: { zh: '并行对比多模型输出质量与延迟', en: 'Compare multiple models side by side' },
  },
  {
    id: 'recallPrevious',
    group: 'composer',
    macKeys: ['↑'],
    winKeys: ['↑'],
    label: { zh: '回填上一条提示词', en: 'Recall previous prompt' },
    description: { zh: '输入框为空时按上方向键快速复用', en: 'Press ArrowUp when composer is empty' },
  },
];

export interface NavigatorLike {
  platform?: string | null;
  userAgent?: string | null;
}

/** 安全探测当前宿主是否为 macOS / iOS 系平台（SSR / 异常环境回落 false）。 */
export function detectMacPlatform(nav?: NavigatorLike | null): boolean {
  try {
    const source = nav ?? (typeof navigator !== 'undefined' ? navigator : null);
    if (!source) return false;
    return isMacPlatform(source.platform, source.userAgent);
  } catch {
    return false;
  }
}

/** 按平台返回键帽令牌列表（Mac: ⌘/⇧/⌥，Win/Linux: Ctrl/Shift/Alt）。 */
export function getPowerKeyTokens(
  descriptor: Pick<WorkbenchPowerKeyDescriptor, 'macKeys' | 'winKeys'>,
  isMac: boolean,
): readonly string[] {
  return isMac ? descriptor.macKeys : descriptor.winKeys;
}

/**
 * 判断单个节点是否为可编辑输入区域（input / textarea / select / contentEditable / textbox）。
 */
export function isElementEditable(el: EventTarget | null | undefined): boolean {
  if (!el || typeof HTMLElement === 'undefined' || !(el instanceof HTMLElement)) {
    return false;
  }
  if (el.isContentEditable) return true;
  const ceAttr = el.getAttribute('contenteditable');
  if (ceAttr === '' || ceAttr === 'true') return true;
  const tag = el.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
    return true;
  }
  const role = el.getAttribute('role');
  return role === 'textbox' || role === 'combobox';
}

/**
 * 检查事件源与当前文档焦点（document.activeElement）是否位于可编辑区域内。
 * window 级派发的键盘事件 target 可能是 window/document，仅查 target 会漏判，
 * 因此必须同时检查 activeElement。
 */
export function isActiveElementEditable(
  eventTarget?: EventTarget | null,
  doc?: Document | null,
): boolean {
  if (isElementEditable(eventTarget)) return true;
  const targetDoc = doc ?? (typeof document !== 'undefined' ? document : null);
  return isElementEditable(targetDoc?.activeElement ?? null);
}

/**
 * 解析 Alt+1..9 快捷键，返回 0-based 标签索引（0..8）；不命中返回 null。
 * 优先读取 e.code（macOS Option+数字会改写 e.key 为特殊符号，e.code 恒为 Digit1..Digit9）。
 */
export function parseAltTabIndex(
  event: Pick<KeyboardEvent, 'altKey' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'code' | 'key'>,
): number | null {
  if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
    return null;
  }
  if (typeof event.code === 'string' && /^Digit[1-9]$/.test(event.code)) {
    return Number(event.code.slice(5)) - 1;
  }
  if (typeof event.key === 'string' && /^[1-9]$/.test(event.key)) {
    return Number(event.key) - 1;
  }
  return null;
}

/**
 * 平台自适应主修饰键判定：
 *  - Mac：⌘（metaKey）且不按 Ctrl / Alt
 *  - Win / Linux：Ctrl（ctrlKey）且不按 Meta / Alt
 */
export function isPrimaryModifierMatched(
  event: Pick<KeyboardEvent, 'metaKey' | 'ctrlKey' | 'altKey'>,
  isMac: boolean,
): boolean {
  if (event.altKey) return false;
  return isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
}

function matchLetterKey(
  event: Pick<KeyboardEvent, 'key' | 'code'>,
  letter: 'n' | 'l' | 'm' | 'k',
): boolean {
  if (typeof event.key === 'string' && event.key.toLowerCase() === letter) {
    return true;
  }
  return event.code === `Key${letter.toUpperCase()}`;
}

export interface RecallPreviousKeyEventLike {
  key: string;
  altKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  shiftKey?: boolean;
  repeat?: boolean;
  isComposing?: boolean;
  keyCode?: number;
  defaultPrevented?: boolean;
  nativeEvent?: {
    isComposing?: boolean;
    keyCode?: number;
  } | null;
}

/**
 * 纯函数：判断当前按键是否应触发「空输入框按 ArrowUp 回填上一条已发提示词」。
 *
 * 满足以下全部条件时返回 true：
 *  - 未被其他处理器消费（!defaultPrevented）且非连发（!repeat）；
 *  - 非 IME 组合输入态（!isComposing && keyCode !== 229）；
 *  - 裸 ArrowUp（无 Alt/Ctrl/Meta/Shift 修饰键）；
 *  - 当前输入框内容为空（null / undefined / 空串 / 仅空白字符）。
 */
export function isRecallPreviousKey(
  event: RecallPreviousKeyEventLike | null | undefined,
  value: string | null | undefined,
): boolean {
  if (!event) return false;
  if (event.defaultPrevented || event.repeat) return false;
  if (
    isImeComposingEvent({
      isComposing: event.isComposing,
      keyCode: event.keyCode,
      nativeEvent: event.nativeEvent ?? undefined,
    })
  ) {
    return false;
  }
  if (event.key !== 'ArrowUp') return false;
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return false;
  return typeof value !== 'string' || value.trim().length === 0;
}

export interface UseWorkbenchPowerKeysOptions {
  /** 是否启用快捷键监听（默认 true）。 */
  enabled?: boolean;
  /** 可选：显式指定平台（省略时按 navigator.platform / userAgent 自动判定）。 */
  isMac?: boolean;
  /** 可选：是否允许在可编辑控件聚焦时仍响应 Alt+1..9（默认 false，保护特殊字符输入）。 */
  allowTabSwitchInEditable?: boolean;
  /** Alt+1..9 切换工作台标签页（0-based idx: 0..8）。 */
  onSwitchTabIndex?: (idx: number) => void;
  /** Cmd/Ctrl+Shift+N：新建会话。 */
  onNewSession?: () => void;
  /** Cmd/Ctrl+Shift+L：打开当前会话 LLM Trace。 */
  onOpenTrace?: () => void;
  /** Cmd/Ctrl+Shift+M：打开多模型竞技场。 */
  onOpenArena?: () => void;
  /** Cmd/Ctrl+Shift+K：打开上下文压缩/分支操作或聚焦会话检索。 */
  onFocusSearch?: () => void;
}

export function useWorkbenchPowerKeys(options: UseWorkbenchPowerKeysOptions): void {
  const { enabled = true } = options;
  const optionsRef = useRef<UseWorkbenchPowerKeysOptions>(options);
  optionsRef.current = options;

  useEffect(() => {
    if (!enabled || typeof window === 'undefined') return;

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat) return;
      if (isImeComposingEvent(event)) return;

      const opts = optionsRef.current;

      // 1) Alt+1..9：切换工作台标签页（需要非编辑区触发，检查 target 与 activeElement）
      const tabIdx = parseAltTabIndex(event);
      if (tabIdx !== null) {
        if (!opts.allowTabSwitchInEditable && isActiveElementEditable(event.target)) {
          return;
        }
        if (opts.onSwitchTabIndex) {
          event.preventDefault();
          event.stopPropagation();
          opts.onSwitchTabIndex(tabIdx);
        }
        return;
      }

      // 2) Mac ⌘ / Win Ctrl + Shift 组合指令
      const resolvedIsMac = opts.isMac ?? detectMacPlatform();
      if (!event.shiftKey || !isPrimaryModifierMatched(event, resolvedIsMac)) {
        return;
      }

      if (matchLetterKey(event, 'n')) {
        if (opts.onNewSession) {
          event.preventDefault();
          event.stopPropagation();
          opts.onNewSession();
        }
        return;
      }

      if (matchLetterKey(event, 'l')) {
        if (opts.onOpenTrace) {
          event.preventDefault();
          event.stopPropagation();
          opts.onOpenTrace();
        }
        return;
      }

      if (matchLetterKey(event, 'm')) {
        if (opts.onOpenArena) {
          event.preventDefault();
          event.stopPropagation();
          opts.onOpenArena();
        }
        return;
      }

      if (matchLetterKey(event, 'k')) {
        if (opts.onFocusSearch) {
          event.preventDefault();
          event.stopPropagation();
          // 阻止同挂载于 window 的 ⌘K 命令面板同时触发（CommandPalette 未排除 shiftKey）
          if (typeof event.stopImmediatePropagation === 'function') {
            event.stopImmediatePropagation();
          }
          opts.onFocusSearch();
        }
      }
    };

    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [enabled]);
}

export default useWorkbenchPowerKeys;
