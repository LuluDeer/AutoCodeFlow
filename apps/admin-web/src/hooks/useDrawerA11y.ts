import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

/**
 * A11Y-DRAWER-01（P2 审计）：AntD Drawer 打开后的焦点管理。
 *
 * 问题：Drawer 打开后焦点仍留在触发按钮上（rc-drawer 不做焦点管理），
 * 键盘/读屏用户要么「看不见」抽屉内容，要么必须 Tab 穿过整个背景页才能
 * 摸到抽屉里的控件；关闭后焦点也不归还触发入口，键盘位置凭空丢失。
 *
 * 用法（2 行接入，四页同款——AgentSessions/Projects/Sops/TaskDetail）：
 *   const drawerA11y = useDrawerA11y();
 *   <Drawer afterOpenChange={drawerA11y.afterOpenChange} onClose={close} …>
 *     <div ref={drawerA11y.contentRef}>…</div>
 *   </Drawer>
 *
 * 机制：
 *  - open=true：此刻焦点仍在触发按钮（表格场景即当前行的入口按钮），
 *    先记住 document.activeElement，再把焦点移入抽屉内容首个可交互元素
 *    （表单控件 / Tab / 按钮）；
 *  - open=false：焦点归还触发元素。Esc / 遮罩 / 关闭钮任何关闭路径都汇入
 *    afterOpenChange(false)——AntD Drawer 的 keyboard（Esc 关闭）默认开启，
 *    四页均未禁用，故无需像 MainLayout UI-12 那样自挂 keydown 监听。
 *
 * 为什么用 ref 定位而不是 querySelector('.ant-drawer-open')：一页可能同时
 * 存在多个浮层，按类名全局查询会命中错层；contentRef 天然作用域收窄。
 * 焦点归还以 isConnected 判活——触发按钮所在行可能已因刷新被替换。
 */

/** 抽屉内容内首个可交互元素的候选（文档序命中即聚焦） */
const FOCUSABLE_SELECTOR = [
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[href]',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

/** AD-05：触发元素 + 卸载后的回退选择器（「更多」按钮这类常驻入口） */
interface FocusReturn {
  primary: HTMLElement | null;
  fallbackSelector?: string;
}

/**
 * AR-389-05：焦点候选是否真正接收焦点。
 *
 * 旧实现只判 `isConnected`：版本历史从「更多」下拉进入时，document.activeElement
 * 可能是即将随下拉卸载的菜单项（或 body）——它们 `isConnected` 为 true、也带
 * `focus()`，但隐藏项/body 的 focus() 不生效，焦点最终留在 BODY。这里改为
 * 「试聚焦后验收 activeElement」：不可见候选自然淘汰，再回退常驻入口。
 */
function focusIfAcceptable(el: HTMLElement | null): boolean {
  if (!el || el === document.body || !el.isConnected || typeof el.focus !== 'function') return false;
  el.focus();
  return document.activeElement === el;
}

export function useDrawerA11y() {
  /** 挂在 Drawer children 根节点（内容包一层 div），把查询收窄到本抽屉 */
  const contentRef = useRef<HTMLDivElement | null>(null);
  /** open=true 时刻的 document.activeElement（= 触发按钮），关闭时归还 */
  const returnFocusRef = useRef<FocusReturn | null>(null);

  /**
   * AD-05：菜单项触发抽屉时，antd 在 afterOpenChange 之前可能已把焦点移走，
   * 且菜单项在 open 后立即卸载 ⇒ 关闭时 isConnected=false，焦点落 body。
   * 触发时显式登记一次，并带一个常驻回退入口（「更多」按钮）。
   */
  const rememberTrigger = useCallback((fallbackSelector?: string) => {
    const active = document.activeElement;
    returnFocusRef.current = {
      primary: active instanceof HTMLElement && active !== document.body ? active : null,
      fallbackSelector,
    };
  }, []);

  /** 焦点归还（幂等：ref 取空即 no-op；onClose 与 afterOpenChange 双路都可达） */
  const restoreFocus = useCallback(() => {
    const ref = returnFocusRef.current;
    returnFocusRef.current = null;
    if (!ref) return;
    const fallback = ref.fallbackSelector
      ? document.querySelector<HTMLElement>(ref.fallbackSelector)
      : null;
    if (focusIfAcceptable(ref.primary) || focusIfAcceptable(fallback)) return;
  }, []);

  const afterOpenChange = useCallback(
    (open: boolean) => {
      if (open) {
        // rememberTrigger 已在点击菜单项时登记；这里只兜底未登记的常规触发入口。
        if (!returnFocusRef.current) {
          const active = document.activeElement;
          returnFocusRef.current = {
            primary: active instanceof HTMLElement && active !== document.body ? active : null,
          };
        }
        const panel = contentRef.current;
        if (!panel) return;
        const first = panel.querySelector<HTMLElement>(FOCUSABLE_SELECTOR);
        // offsetParent 为 null 的元素（display:none 子树 / jsdom 无布局）跳过：
        // 真实浏览器里抽屉面板是 position:fixed，可见控件的 offsetParent 恒非空；
        // jsdom 下恒为 null → 不聚焦，测试环境零副作用。
        if (first && first.offsetParent !== null) first.focus();
      } else {
        restoreFocus();
      }
    },
    [restoreFocus],
  );

  return { contentRef, afterOpenChange, restoreFocus, rememberTrigger };
}

/**
 * AD-04：删除确认 Popconfirm 的键盘闭环。
 *
 * AntD 6 的 Popconfirm 打开后焦点仍留在触发按钮，Tab 会穿过背景页；这里把 open
 * 受控化，并在弹层出现后把焦点落到「取消」按钮（不可逆操作的更安全首站），
 * Tab/Shift+Tab 在弹层按钮间循环，Esc 取消后由 rc-trigger 的 onOpenChange(false)
 * 归还触发按钮。鼠标点击路径照旧打开同一弹层，只是焦点也落在取消按钮上。
 */
export function usePopconfirmFocus(focusSelector: string, triggerSelector: string) {
  const [open, setOpen] = useState(false);
  const returnRef = useRef<HTMLElement | null>(null);

  const onOpenChange = useCallback((next: boolean) => {
    if (next) {
      returnRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      setOpen(true);
      // Popconfirm 是按需挂载的浮层：下一帧才能查到按钮。
      requestAnimationFrame(() => {
        document.querySelector<HTMLElement>(focusSelector)?.focus();
      });
      return;
    }
    setOpen(false);
    const el = returnRef.current;
    returnRef.current = null;
    const trigger = document.querySelector<HTMLElement>(triggerSelector);
    const target = el?.isConnected ? el : trigger;
    target?.focus();
  }, [focusSelector, triggerSelector]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Tab') return;
      const popup = document.querySelector<HTMLElement>(focusSelector)?.closest('.ant-popover');
      if (!popup) return;
      const items = Array.from(popup.querySelectorAll<HTMLElement>('button:not([disabled])'));
      if (items.length === 0) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKeyDown, true);
    return () => document.removeEventListener('keydown', onKeyDown, true);
  }, [open, focusSelector]);

  const popconfirmProps = useMemo(() => ({ open, onOpenChange }), [open, onOpenChange]);
  return { popconfirmProps };
}
