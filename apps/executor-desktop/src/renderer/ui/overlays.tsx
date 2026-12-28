import React from 'react';
import {
  Dialog as RadixDialog,
  Popover as RadixPopover,
  Tooltip as RadixTooltip,
  DropdownMenu as RadixDropdown,
  Tabs as RadixTabs,
} from 'radix-ui';
import { X } from 'lucide-react';
import { cn } from './cn';
import {
  menuKeyAction,
  menuListFocusIndex,
  resolveModalAria,
  selectFocusable,
  shouldDismissOnEscape,
} from './overlay-a11y';

/* ============================================================================
 * 覆盖层语义与焦点（C6 / Wave30）—— 哪些是 Radix 给的，哪些是我们补的
 *
 * Radix 已提供（**本文件不重复实现**，同一行为只留一处）：
 *   · Dialog.Content：role="dialog"；FocusScope(loop=true) 把焦点圈在内容里 ——
 *     打开时聚焦内容内首个可聚焦元素、Tab/Shift+Tab 在容器内循环、
 *     关闭卸载后把焦点还给「打开前聚焦的那个元素」（不依赖 DialogTrigger，外部按钮打开的抽屉同样成立）；
 *     DismissableLayer 把 Esc 收口成 onOpenChange(false)；内容里有 <Dialog.Title> 时自动接 aria-labelledby。
 *   · Popover.Content：Esc 关闭 + 关闭后焦点回触发元素；默认非模态（不套陷阱）；
 *     模板自带 role="dialog"（调用方传 role 可覆盖）。
 *   · DropdownMenu.Content/Item：role="menu"/"menuitem"、方向键/Home/End 漫游、Esc、焦点归还。
 *
 * 我们补（Radix 不给）：
 *   · aria-modal="true"：Radix 的模态实现是用 aria-hidden 把背景藏起来，**不写 aria-modal**；
 *     读屏据此才敢确认「这是模态、外面的东西先别看」。
 *   · labelledBy 单源解析（`resolveModalAria`）：标题 id 由调用方传入，缺省**不编造** id、
 *     不猜标题；给了标题 id 就不再叠 aria-label（两个名字同时存在读屏只会念优先级高的那个）。
 *   · Esc 单点兜底（`Dialog` 里的 `useOverlayEscape`）：只在事件**没被底层消费**时补一次关闭，
 *     Radix 已处理（defaultPrevented）就不重复关。统一后，消费者不再各自挂 window keydown。
 *   · 非模态菜单/选项列表的方向键漫游（`PopoverContent`，仅当调用方声明 role=menu/listbox）：
 *     Radix Popover 不给方向键，只有 DropdownMenu 给。
 *
 * 本文件里 `focus:outline-none` 只出现在**容器**上：容器会被 FocusScope 拿一次焦点，
 * 它本身不可交互，画聚焦环会误导；可交互子控件沿用 primitives 的 focus-visible 环。
 * ========================================================================== */

/* ============================================================================
 * Dialog
 * ========================================================================== */

/**
 * Esc 兜底：`open` 为 true 且调用方给了 onOpenChange 时挂一个 window keydown，
 * 判据在 `shouldDismissOnEscape`（组合中 / 已被消费的 Esc 一律不关）。
 *
 * 只对受控用法生效（仓内全部调用方都是受控 `open` + `onOpenChange`）；只传 defaultOpen 时无法感知开合，不挂。
 */
function useOverlayEscape(open: boolean | undefined, onOpenChange?: (open: boolean) => void): void {
  const dismissRef = React.useRef(onOpenChange);
  React.useEffect(() => {
    dismissRef.current = onOpenChange;
  });
  React.useEffect(() => {
    if (open !== true) return undefined;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (!shouldDismissOnEscape(event, true)) return;
      dismissRef.current?.(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);
}

/**
 * 受控模态根（RadixDialog.Root 的透明包装）。
 *
 * 与直接 `export const Dialog = RadixDialog.Root` 的差别只有一处：多挂上面的 Esc 兜底。
 * 焦点圈定 / 归还 / Radix 自己的 Esc 全部保持原样 —— 这里不接管焦点。
 */
export function Dialog({
  open,
  onOpenChange,
  children,
  ...props
}: React.ComponentPropsWithoutRef<typeof RadixDialog.Root>): React.JSX.Element {
  useOverlayEscape(open, onOpenChange);
  return (
    <RadixDialog.Root open={open} onOpenChange={onOpenChange} {...props}>
      {children}
    </RadixDialog.Root>
  );
}

export const DialogTrigger = RadixDialog.Trigger;
export const DialogClose = RadixDialog.Close;

/** 模态层的 aria 属性；`labelledBy`/`aria-label` 走单源解析（见文件头）。 */
function modalAriaAttrs(
  labelledBy: string | undefined,
  ariaLabel: string | undefined,
  role: string | undefined,
): {
  role: string;
  'aria-modal': 'true';
  labelledAttrs: { 'aria-labelledby': string } | null;
  labelAttrs: { 'aria-label': string } | null;
} {
  const aria = resolveModalAria({ labelledBy, ariaLabel, role });
  return {
    role: aria.role,
    'aria-modal': aria['aria-modal'],
    labelledAttrs: aria['aria-labelledby'] ? { 'aria-labelledby': aria['aria-labelledby'] } : null,
    labelAttrs: aria['aria-label'] ? { 'aria-label': aria['aria-label'] } : null,
  };
}

export function DialogContent({
  className,
  children,
  showClose = true,
  closeLabel,
  labelledBy,
  role,
  'aria-label': ariaLabel,
  ...props
}: React.ComponentPropsWithoutRef<typeof RadixDialog.Content> & {
  showClose?: boolean;
  /** 关闭按钮可读名称；调用方按当前语言传入，缺省保持旧行为（Close）。 */
  closeLabel?: string;
  /**
   * 标题元素 id，由调用方传入（自绘 `<h2 id=...>` 标题时用）。
   * 内容里用 `<DialogTitle>` 时 Radix 已自动接线，**不必传**；缺省不编造 id。
   */
  labelledBy?: string;
}) {
  const resolvedCloseLabel = closeLabel ?? 'Close';
  const aria = modalAriaAttrs(labelledBy, ariaLabel, role);
  return (
    <RadixDialog.Portal>
      <RadixDialog.Overlay className="fixed inset-0 z-50 bg-black/45 backdrop-blur-[2px]" />
      <RadixDialog.Content
        className={cn(
          'fixed left-1/2 top-1/2 z-50 w-full max-w-lg -translate-x-1/2 -translate-y-1/2',
          'rounded-card border border-border-default bg-elevated p-6 text-fg-primary shadow-lg',
          'focus:outline-none',
          className,
        )}
        {...props}
        role={aria.role}
        aria-modal={aria['aria-modal']}
        {...aria.labelledAttrs}
        {...aria.labelAttrs}
      >
        {children}
        {showClose && (
          <RadixDialog.Close
            className="absolute right-4 top-4 rounded-sm p-1 text-fg-muted hover:bg-subtle hover:text-fg-primary transition-colors duration-fast ease-standard cursor-pointer"
            aria-label={resolvedCloseLabel}
          >
            <X className="size-4" />
          </RadixDialog.Close>
        )}
      </RadixDialog.Content>
    </RadixDialog.Portal>
  );
}

export function DialogHeader({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cn('mb-4 flex flex-col gap-1 pr-6', className)} {...props} />;
}

export function DialogTitle({
  className,
  ...props
}: React.ComponentPropsWithoutRef<typeof RadixDialog.Title>) {
  return <RadixDialog.Title className={cn('text-ui-lg font-semibold tracking-tight text-fg-primary', className)} {...props} />;
}

export function DialogDescription({
  className,
  ...props
}: React.ComponentPropsWithoutRef<typeof RadixDialog.Description>) {
  return <RadixDialog.Description className={cn('text-ui-sm text-fg-muted', className)} {...props} />;
}

export function DialogFooter({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cn('mt-6 flex items-center justify-end gap-2', className)} {...props} />;
}

/* ============================================================================
 * Sheet / Drawer (Slide-over right panel) —— 员工模块的「抽屉」就是这一层
 * ========================================================================== */

/**
 * 模态抽屉（右侧滑出）。Radix Dialog.Content 之上补 aria-modal 与 labelledBy，
 * 焦点圈定 / 归还 / Esc 与 DialogContent 完全同源（同一个 Radix 内容实现）。
 *
 * 关闭按钮不内置：两个抽屉各自在头部渲染刷新 + 关闭按钮（带 aria-label），
 * 内置一个会出现两个 X。`Dialog` 那层的 Esc 兜底对本组件同样生效。
 */
export function SheetContent({
  className,
  children,
  side = 'right',
  labelledBy,
  role,
  'aria-label': ariaLabel,
  ...props
}: React.ComponentPropsWithoutRef<typeof RadixDialog.Content> & {
  side?: 'left' | 'right';
  /** 标题元素 id，由调用方传入；内容里有 `<DialogTitle>` 时 Radix 已自动接线，不必传。 */
  labelledBy?: string;
}) {
  const aria = modalAriaAttrs(labelledBy, ariaLabel, role);
  return (
    <RadixDialog.Portal>
      <RadixDialog.Overlay className="fixed inset-0 z-50 bg-black/35 backdrop-blur-[1px]" />
      <RadixDialog.Content
        className={cn(
          'fixed top-0 bottom-0 z-50 flex w-full max-w-md flex-col bg-elevated text-fg-primary shadow-lg focus:outline-none',
          side === 'right' ? 'right-0 border-l border-border-default' : 'left-0 border-r border-border-default',
          className,
        )}
        {...props}
        role={aria.role}
        aria-modal={aria['aria-modal']}
        {...aria.labelledAttrs}
        {...aria.labelAttrs}
      >
        {children}
      </RadixDialog.Content>
    </RadixDialog.Portal>
  );
}

/* ============================================================================
 * Popover（非模态）
 * ========================================================================== */

export const Popover = RadixPopover.Root;
export const PopoverTrigger = RadixPopover.Trigger;
export const PopoverClose = RadixPopover.Close;

/**
 * 非模态浮层。**不套焦点陷阱**（Popover 不是模态，锁住 Tab 会让用户困在里面）。
 *
 * Radix 已给：Esc 关闭、关闭后焦点回触发元素、外部点击关闭；内容模板自带 role="dialog"。
 * 我们补：当调用方声明 `role="menu"` / `role="listbox"` 时，按 WAI-ARIA 键位
 * （方向键 / Home / End）在项间移动焦点 —— Radix Popover 本身不给方向键（只有 DropdownMenu 给）。
 * 其它角色（含 Radix 默认的 dialog，例如带输入框的常用语浮层）一律不碰方向键，
 * 否则会把输入框里的方向键抢走。调用方自己的 onKeyDown 先跑，`preventDefault()` 后基元不再接管。
 *
 * 角色怎么选（按语义挑一种，别硬套）：
 *   · `role="listbox"`：一批**同类可选项**让用户挑一个（模型选择器、@ 引用候选）——
 *     项上配 `role="option"` + `aria-selected`，选中态说话。
 *   · `role="menu"`：**动作/命令**清单（每一项点了就执行，如「重新生成 / 复制」）——
 *     项上配 `role="menuitem"`。
 *   · 都不是：保持 Radix 默认的 `role="dialog"`（如常用语浮层里有搜索框与编辑框，
 *     它是「一小块界面」而不是菜单，套 menu 会让读屏报错误的键位期望）。
 */
export function PopoverContent({
  className,
  align = 'end',
  sideOffset = 6,
  role,
  onKeyDown,
  ...props
}: React.ComponentPropsWithoutRef<typeof RadixPopover.Content>) {
  const ownsArrowKeys = role === 'menu' || role === 'listbox';
  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    onKeyDown?.(event);
    if (!ownsArrowKeys || event.defaultPrevented) return;
    const action = menuKeyAction(event.key);
    if (!action) return;
    const items = selectFocusable(event.currentTarget);
    if (items.length === 0) return;
    const activeIndex = items.findIndex((item) => item === document.activeElement);
    const nextIndex = menuListFocusIndex(activeIndex, items.length, action);
    // 到边界就不动：既不移焦点也不吞键（菜单/列表默认不环绕，见 overlay-a11y）。
    if (nextIndex < 0 || nextIndex === activeIndex) return;
    const target = items[nextIndex];
    if (!target) return;
    event.preventDefault();
    target.focus?.();
  };
  return (
    <RadixPopover.Portal>
      <RadixPopover.Content
        align={align}
        sideOffset={sideOffset}
        // role 只在调用方声明时透传：显式传 undefined 会覆盖 Radix 的默认 role="dialog"。
        {...(role ? { role } : null)}
        className={cn(
          'z-50 rounded-card border border-border-default bg-elevated p-3 text-fg-primary shadow-md focus:outline-none',
          className,
        )}
        {...props}
        onKeyDown={handleKeyDown}
      />
    </RadixPopover.Portal>
  );
}

/* ============================================================================
 * Tooltip
 * ========================================================================== */

export const TooltipProvider = RadixTooltip.Provider;
export const Tooltip = RadixTooltip.Root;
export const TooltipTrigger = RadixTooltip.Trigger;

export function TooltipContent({
  className,
  sideOffset = 6,
  ...props
}: React.ComponentPropsWithoutRef<typeof RadixTooltip.Content>) {
  return (
    <RadixTooltip.Portal>
      <RadixTooltip.Content
        sideOffset={sideOffset}
        className={cn(
          'z-50 rounded-sm border border-border-default bg-elevated px-2 py-1 text-ui-sm font-medium text-fg-primary shadow-sm',
          className,
        )}
        {...props}
      />
    </RadixTooltip.Portal>
  );
}

/* ============================================================================
 * DropdownMenu
 * ========================================================================== */

export const DropdownMenu = RadixDropdown.Root;
export const DropdownMenuTrigger = RadixDropdown.Trigger;

/**
 * 非模态命令菜单。
 *
 * Radix 已给：role="menu"（Item 是 role="menuitem"）、方向键 / Home / End 漫游焦点、
 * 字母跳转、Esc 关闭并把焦点还给触发元素、`data-disabled` 的项跳过。
 * **这里不重复实现任何一条**；只保留一条能力：菜单名由调用方经 `...props` 传
 * `aria-label` / `aria-labelledby`（Radix 不生成默认名字）。
 */
export function DropdownMenuContent({
  className,
  sideOffset = 4,
  ...props
}: React.ComponentPropsWithoutRef<typeof RadixDropdown.Content>) {
  return (
    <RadixDropdown.Portal>
      <RadixDropdown.Content
        sideOffset={sideOffset}
        className={cn(
          'z-50 min-w-[160px] rounded-card border border-border-default bg-elevated p-1 text-fg-primary shadow-md focus:outline-none',
          className,
        )}
        {...props}
      />
    </RadixDropdown.Portal>
  );
}

/** 菜单项：焦点与键盘（方向键/Home/End/Esc）由 Radix 的 menuitem roving focus 负责。 */
export function DropdownMenuItem({
  className,
  danger,
  ...props
}: React.ComponentPropsWithoutRef<typeof RadixDropdown.Item> & { danger?: boolean }) {
  return (
    <RadixDropdown.Item
      className={cn(
        'flex cursor-pointer select-none items-center gap-2 rounded-sm px-2.5 py-1.5 text-ui-sm outline-none transition-colors duration-fast ease-standard',
        danger
          ? 'text-danger hover:bg-danger-soft focus:bg-danger-soft'
          : 'text-fg-primary hover:bg-subtle focus:bg-subtle',
        'data-[disabled]:pointer-events-none data-[disabled]:opacity-40',
        className,
      )}
      {...props}
    />
  );
}

export function DropdownMenuSeparator({ className }: { className?: string }) {
  return <RadixDropdown.Separator className={cn('my-1 h-px bg-border-subtle', className)} />;
}

/* ============================================================================
 * Tabs (Segmented Pill Control)
 * ========================================================================== */

export const Tabs = RadixTabs.Root;
export const TabsContent = RadixTabs.Content;

export function TabsList({
  className,
  ...props
}: React.ComponentPropsWithoutRef<typeof RadixTabs.List>) {
  return (
    <RadixTabs.List
      className={cn(
        'inline-flex items-center gap-0.5 rounded-control bg-subtle p-0.5 border border-border-subtle',
        className,
      )}
      {...props}
    />
  );
}

export function TabsTrigger({
  className,
  ...props
}: React.ComponentPropsWithoutRef<typeof RadixTabs.Trigger>) {
  return (
    <RadixTabs.Trigger
      className={cn(
        'inline-flex min-h-[26px] items-center justify-center gap-1.5 rounded-sm px-2.5 py-1 text-ui-sm font-medium text-fg-muted',
        'transition-[background-color,color,box-shadow] duration-fast ease-standard cursor-pointer select-none',
        'hover:text-fg-primary',
        'data-[state=active]:bg-elevated data-[state=active]:text-fg-primary data-[state=active]:shadow-xs',
        className,
      )}
      {...props}
    />
  );
}
