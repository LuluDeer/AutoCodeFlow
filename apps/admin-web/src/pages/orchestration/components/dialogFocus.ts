/**
 * P1.5 §6.3 键盘可达：编排页浮层（节点抽屉 / 二次确认框）的焦点生命周期。
 *
 * 为什么不复用 src/hooks/useDrawerA11y：
 *  · 那两个 hook 绑的是 antd Drawer/Modal 的 afterOpenChange（CSSMotion 过渡结束）
 *    与 Portal 挂载时序；而 components/Ui.tsx 刻意不用 antd（首屏 preload 守卫，
 *    见该文件头注释），是原生 role="dialog" 自绘浮层，没有任何框架替它做焦点管理；
 *  · useDrawerA11y 用 offsetParent !== null 判可见，jsdom 下恒为 null ⇒ 焦点永不
 *    移动，「焦点进抽屉」这条路径在组件测试里等于没测。这里的判据改成「聚焦后
 *    验收 document.activeElement」，真实浏览器与 jsdom 语义一致，可断言。
 *
 * 三条行为：
 *  1. 打开：记住触发元素，焦点落到 [data-autofocus]（可聚焦时）→ 首个可操作控件
 *     → 面板本体（tabIndex=-1，标题由 aria-labelledby 播报）；
 *  2. 键盘：Esc 关闭；Tab / Shift+Tab 在面板内循环，焦点不外泄到背景页。同一时刻
 *     只有**栈顶层**响应——否则二次确认框里的 Esc 会连带把整层抽屉也关掉（实测：
 *     两个监听都挂在 document 上，先注册的抽屉先跑）。
 *  3. 关闭（Esc / 关闭钮 / 提交成功）：焦点归还触发元素；它已被重渲染替换时按
 *     returnFocusSelector 找回同一入口，再不行退回调用方给的容器选择器。
 */
import { useEffect, useRef } from 'react';

/** 面板内可操作元素（文档序：querySelectorAll 不按选择器顺序返回） */
const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

/**
 * 当前打开层的栈（后开者在栈顶）。Esc / Tab 只由栈顶处理：抽屉里再开确认框时，
 * 键盘语义属于确认框，抽屉那层的监听必须让路而不是关掉整层。
 */
const layers: number[] = [];
let layerSeq = 0;

function focusables(panel: HTMLElement | null): HTMLElement[] {
  if (!panel) return [];
  return Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
}

/** 调用方传进来的选择器可能被脏数据拼坏：查不到就当没有，不让清理期抛错。 */
function query(selector: string | undefined): HTMLElement | null {
  if (!selector) return null;
  try {
    return document.querySelector<HTMLElement>(selector);
  } catch {
    return null;
  }
}

/** 试聚焦并验收：隐藏元素 / 已卸载元素的 focus() 不生效，返回 false 让调用方降级。 */
function tryFocus(el: HTMLElement | null | undefined): boolean {
  if (!el || el === document.body || !el.isConnected) return false;
  el.focus();
  return document.activeElement === el;
}

export interface DialogA11yOptions {
  /**
   * 打开时的首选焦点；**可聚焦时**才生效（禁用按钮不可聚焦 ⇒ 自动降级到首个
   * 可操作控件）。二次确认把确认按钮标成 data-autofocus 走这条。
   */
  initialFocusSelector?: string;
  /** 首选焦点不可聚焦时的下一站（表单对话框用首个输入控件，而不是「×」）。 */
  fallbackFocusSelector?: string;
  /**
   * 用面板本体（标题）起手而不是首个可操作控件。节点抽屉是被动读面，首个可操作
   * 控件是「× 关闭」——Enter 会误关抽屉，且读屏先播「关闭 按钮」而不是标题。
   */
  focusPanelFirst?: boolean;
  /** 关闭后触发元素已不在文档里时，按此选择器找回同一入口（节点按钮可能被重拉替换）。 */
  returnFocusSelector?: string;
  /** 连入口都找不回时退到哪（页面容器），保证焦点不落 BODY。 */
  fallbackSelector?: string;
}

export function useDialogA11y<T extends HTMLElement = HTMLElement>(
  open: boolean,
  onClose: () => void,
  options: DialogA11yOptions = {},
) {
  /** 浮层面板根节点：把「首个可操作元素」的查询收窄到本层，不误抓背景页控件 */
  const panelRef = useRef<T | null>(null);
  /** open=true 时刻的 document.activeElement（= 触发按钮），关闭时归还 */
  const returnRef = useRef<HTMLElement | null>(null);
  /** 调用方每次渲染都换闭包（onClose={() => …}）：走 ref，避免 effect 重跑抢焦点 */
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const optionsRef = useRef(options);
  optionsRef.current = options;

  useEffect(() => {
    if (!open) return;

    const active = document.activeElement;
    returnRef.current = active instanceof HTMLElement && active !== document.body ? active : null;

    const id = (layerSeq += 1);
    layers.push(id);

    const panel = panelRef.current;
    const opts = optionsRef.current;
    const preferred = opts.initialFocusSelector
      ? panel?.querySelector<HTMLElement>(opts.initialFocusSelector) ?? null
      : null;
    if (!(opts.focusPanelFirst && tryFocus(panel))) {
      const nextBest = opts.fallbackFocusSelector
        ? panel?.querySelector<HTMLElement>(opts.fallbackFocusSelector) ?? null
        : null;
      if (!tryFocus(preferred) && !tryFocus(nextBest) && !tryFocus(focusables(panel)[0])) {
        tryFocus(panel);
      }
    }

    const onKeyDown = (event: KeyboardEvent) => {
      if (layers[layers.length - 1] !== id) return;

      if (event.key === 'Escape') {
        // 只关本层：确认框里的 Esc 取消确认但不提交，且不连带关掉下层抽屉。
        event.preventDefault();
        onCloseRef.current();
        return;
      }
      if (event.key !== 'Tab') return;

      const items = focusables(panelRef.current);
      const current = document.activeElement;
      if (items.length === 0) {
        event.preventDefault();
        tryFocus(panelRef.current);
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      // 焦点已被刻意放在面板外（干预失败后落在顶部错误条）：不抢回来。
      // 错误条「抽屉开着也要能关」是 R13 真浏览器验收定下的产品决策，键盘语义
      // 跟着走；面板本身仍是闭环——首尾两端各自回绕，Tab 走不出去。
      if (!current || !panelRef.current?.contains(current)) return;
      if (event.shiftKey && (current === first || current === panelRef.current)) {
        event.preventDefault();
        tryFocus(last);
      } else if (!event.shiftKey && current === last) {
        event.preventDefault();
        tryFocus(first);
      }
    };

    document.addEventListener('keydown', onKeyDown, true);

    return () => {
      document.removeEventListener('keydown', onKeyDown, true);
      const at = layers.lastIndexOf(id);
      if (at >= 0) layers.splice(at, 1);
      // 归还链：触发元素 → 同名入口（重拉后换成了新节点） → 页面容器。
      // 必须短路，否则后一环会把已经还好的焦点再抢走。
      const opts2 = optionsRef.current;
      const restored =
        tryFocus(returnRef.current) || tryFocus(query(opts2.returnFocusSelector));
      if (!restored) tryFocus(query(opts2.fallbackSelector));
    };
    // 只随 open 变化；onClose 与选择器走 ref（否则调用方每次渲染换闭包就重跑：
    // 重跑会重推栈层并抢一次焦点）。
  }, [open]);

  return { panelRef };
}
