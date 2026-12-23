/**
 * selftest 共用：`../../ui` 公共出口与 `lucide-react` 图标库的最小替身。
 *
 * 设计系统原语在浏览器里由 Tailwind v4 + Radix UI + cva 渲染；selftest 的
 * 最小 createElement 替身不展开函数组件，所以这里提供同名组件函数，
 * 透传调用方给的 className / data-testid / aria-* / onClick 等 props，供断言定位。
 */
function makeTagStub(createElement, name, tag, slot) {
  const fn = function ({ children, ...props } = {}) {
    return createElement(tag, { ...props, 'data-slot': slot }, children);
  };
  Object.defineProperty(fn, 'name', { value: name });
  return fn;
}

export function createUiStub(createElement) {
  const tag = (name, el = 'div', slot = name.toLowerCase()) => makeTagStub(createElement, name, el, slot);
  const cn = (...inputs) => inputs.flat(Infinity).filter((v) => typeof v === 'string' && v.trim()).join(' ');
  return {
    __esModule: true,
    cn,
    buttonVariants: () => '',
    badgeVariants: () => '',
    Button: tag('Button', 'button', 'button'),
    IconButton: tag('IconButton', 'button', 'icon-button'),
    Badge: tag('Badge', 'span', 'badge'),
    StatusDot: tag('StatusDot', 'span', 'status-dot'),
    Card: tag('Card', 'div', 'card'),
    Input: tag('Input', 'input', 'input'),
    Textarea: tag('Textarea', 'textarea', 'textarea'),
    NativeSelect: tag('NativeSelect', 'select', 'select'),
    Switch: tag('Switch', 'button', 'switch'),
    Separator: tag('Separator', 'div', 'separator'),
    Kbd: tag('Kbd', 'kbd', 'kbd'),
    Spinner: tag('Spinner', 'span', 'spinner'),
    Field: tag('Field', 'div', 'field'),
    SectionHeader: tag('SectionHeader', 'div', 'section-header'),
    Dialog: tag('Dialog', 'div', 'dialog'),
    DialogTrigger: tag('DialogTrigger', 'button', 'dialog-trigger'),
    DialogClose: tag('DialogClose', 'button', 'dialog-close'),
    DialogContent: tag('DialogContent', 'div', 'dialog-content'),
    DialogHeader: tag('DialogHeader', 'div', 'dialog-header'),
    DialogTitle: tag('DialogTitle', 'h2', 'dialog-title'),
    DialogDescription: tag('DialogDescription', 'p', 'dialog-description'),
    DialogFooter: tag('DialogFooter', 'div', 'dialog-footer'),
    SheetContent: tag('SheetContent', 'div', 'sheet-content'),
    Popover: tag('Popover', 'div', 'popover'),
    PopoverTrigger: tag('PopoverTrigger', 'button', 'popover-trigger'),
    PopoverClose: tag('PopoverClose', 'button', 'popover-close'),
    PopoverContent: tag('PopoverContent', 'div', 'popover-content'),
    TooltipProvider: tag('TooltipProvider', 'div', 'tooltip-provider'),
    Tooltip: tag('Tooltip', 'div', 'tooltip'),
    TooltipTrigger: tag('TooltipTrigger', 'button', 'tooltip-trigger'),
    TooltipContent: tag('TooltipContent', 'div', 'tooltip-content'),
    DropdownMenu: tag('DropdownMenu', 'div', 'dropdown-menu'),
    DropdownMenuTrigger: tag('DropdownMenuTrigger', 'button', 'dropdown-menu-trigger'),
    DropdownMenuContent: tag('DropdownMenuContent', 'div', 'dropdown-menu-content'),
    DropdownMenuItem: tag('DropdownMenuItem', 'button', 'dropdown-menu-item'),
    DropdownMenuSeparator: tag('DropdownMenuSeparator', 'div', 'dropdown-menu-separator'),
    Tabs: tag('Tabs', 'div', 'tabs'),
    TabsList: tag('TabsList', 'div', 'tabs-list'),
    TabsTrigger: tag('TabsTrigger', 'button', 'tabs-trigger'),
    TabsContent: tag('TabsContent', 'div', 'tabs-content'),
  };
}

/**
 * selftest 共用：`lucide-react` 的 Proxy 替身。
 * 对任意图标导出名返回一个轻量的函数组件替身，保留图标名与 props。
 */
export function createLucideStub(createElement) {
  const cache = new Map();
  return new Proxy(
    { __esModule: true },
    {
      get(target, prop) {
        if (prop in target) return target[prop];
        if (typeof prop !== 'string') return undefined;
        if (!cache.has(prop)) {
          const icon = function (props = {}) {
            return createElement('svg', { ...props, 'data-icon': prop });
          };
          Object.defineProperty(icon, 'name', { value: prop });
          cache.set(prop, icon);
        }
        return cache.get(prop);
      },
    },
  );
}

/**
 * 兼容导出：供尚未清理导入的旧测试引用（新设计系统不再依赖 @ant-design/x）。
 */
export function createAntdXStub() {
  return {
    __esModule: true,
    Bubble: function Bubble() { return null; },
    ThoughtChain: function ThoughtChain() { return null; },
    Sender: function Sender() { return null; },
  };
}
