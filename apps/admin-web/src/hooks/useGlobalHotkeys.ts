/**
 * HOTKEY-01：全站键盘快捷键（g 前缀序列跳转 + ? 速查唤起），MainLayout 全局挂载一次。
 *
 * ── 快捷键面 ────────────────────────────────────────────────────────────────
 *   ?（Shift+/）       切换快捷键速查 Modal（onToggleHelp，Esc 关闭由 Modal 承担）
 *   ⌘/ / Ctrl+/        切换同一个单实例速查 Modal（R89-C2；输入态不触发，其它弹层打开时让路）
 *   g w / g i / g s    跳转 工作台 / 待办收件箱 / SOP（仅管理员）
 *   g t / g d / g o    跳转 任务列表 / 仪表盘 / 编排图（仅管理员）
 *   g f / g m          跳转 产物库 / 数字员工（仅管理员）
 *   g e / g x / g a    跳转 执行器 / 执行记录 / 应用
 *   ⌘K / Ctrl K        命令面板——仍由 CommandPalette / MainLayout 承担，本 hook 不重复处理
 *
 * ── 触发护栏（按序短路，先到先得） ──────────────────────────────────────────
 *   1. e.repeat：按住不放的连发不触发；
 *   2. Ctrl/⌘/Alt 组合键：是浏览器与应用既有快捷键的语义空间，让路（并清掉未消费 g 态）；
 *   3. 输入态（input/textarea/select/contentEditable）：正在打字时 g、? 都是
 *      字面字符；⌘K 面板打开时焦点恒在其搜索框内，天然被本条覆盖；
 *   4. antd 弹层内（Modal/Drawer/Popover/Dropdown）：弹层有自己的键盘语义
 *      （Esc 关闭、菜单导航），不在其上叠加全局跳转；
 *   5. isOverlayOpen()：⌘K 命令面板 / 速查 Modal 任一打开中，g 序列与 ? 一律忽略。
 *
 * ── g 序列状态机 ────────────────────────────────────────────────────────────
 *   按 g → 进入待定态（gPending=true，驱动壳层右下角悬浮 HUD 提示）并启动
 *   G_SEQUENCE_TIMEOUT_MS 计时；窗口内第二个键命中当前角色可见的 GOTO_HOTKEYS
 *   即跳转并消费序列；不命中 / Esc / 失焦 / 超时 / 再按 g（重新起手并刷新计时）
 *   均复位。序列期间任何不相关按键都会消费待定态，避免"按过 g 之后忘了"
 *   在数秒后突然跳页的惊吓跳转。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { isAdminOnlyRoute } from '../routes/route-registry';

/** g 序列第二键的宽限窗口（毫秒）——超时未按第二键则序列重置 */
export const G_SEQUENCE_TIMEOUT_MS = 1000;

export type GoToHotkeyId =
  | 'workbench'
  | 'inbox'
  | 'sops'
  | 'tasks'
  | 'dashboard'
  | 'orchestrationGraphs'
  | 'artifacts'
  | 'employees'
  | 'executors'
  | 'executions'
  | 'applications';

/** g 前缀跳转目标（路由以 router.tsx 实际路径为准；id 同时是速查 Modal / HUD 的键段） */
export interface GoToHotkey {
  id: GoToHotkeyId;
  /** g 之后的第二个键（小写） */
  secondKey: string;
  path: string;
  /** 仅管理员可达（与 route-registry.ts / RequireAdmin 对齐，普通用户屏蔽以避免 403） */
  adminOnly?: boolean;
}

/** 跳转清单（唯一事实源：hook 消费执行跳转，ShortcutHelpModal 与壳层 HUD 消费渲染） */
export const GOTO_HOTKEYS: readonly GoToHotkey[] = [
  { id: 'workbench', secondKey: 'w', path: '/workbench' },
  { id: 'inbox', secondKey: 'i', path: '/inbox' },
  { id: 'sops', secondKey: 's', path: '/sops', adminOnly: true },
  { id: 'tasks', secondKey: 't', path: '/tasks' },
  { id: 'dashboard', secondKey: 'd', path: '/dashboard' },
  { id: 'orchestrationGraphs', secondKey: 'o', path: '/orchestration-graphs', adminOnly: true },
  { id: 'artifacts', secondKey: 'f', path: '/artifacts' },
  { id: 'employees', secondKey: 'm', path: '/employees', adminOnly: true },
  { id: 'executors', secondKey: 'e', path: '/executors' },
  { id: 'executions', secondKey: 'x', path: '/executions' },
  { id: 'applications', secondKey: 'a', path: '/applications' },
];

/** 按角色过滤可见 g-chord 清单（非管理员不暴露 RequireAdmin 路由，杜绝快捷键撞 403）。 */
export function getVisibleGoToHotkeys(isAdmin: boolean): readonly GoToHotkey[] {
  if (isAdmin) return GOTO_HOTKEYS;
  return GOTO_HOTKEYS.filter((h) => !h.adminOnly && !isAdminOnlyRoute(h.path));
}

/**
 * 输入态判定：target 是可编辑元素（input/textarea/select/contentEditable）时不触发。
 * antd Input 内部的真实 <input>、Select 的搜索态输入都会命中本判定。
 */
export function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
}

/**
 * 弹层内判定：焦点落在 antd Modal/Drawer/Popover/Dropdown 内部时不触发
 * （速查 Modal、任务触发弹窗、通知铃面板、用户菜单……弹层键盘语义自持）。
 */
export function isInsideOverlay(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.closest('.ant-modal, .ant-drawer, .ant-popover, .ant-dropdown') !== null;
}

export interface UseGlobalHotkeysOptions {
  /** ?（Shift+/）切换快捷键速查 Modal（开 ↔ 关） */
  onToggleHelp: () => void;
  /** 任一全局弹层（⌘K 命令面板 / 速查 Modal）打开中——期间 g 序列与 ? 一律忽略 */
  isOverlayOpen: () => boolean;
  /** 当前用户是否为管理员；缺省按 true 处理以兼容孤立单测，MainLayout 显式传入角色判定 */
  isAdmin?: boolean;
}

export interface UseGlobalHotkeysResult {
  /** g 已按下、等待第二键的待定态（用于驱动壳层右下角悬浮 HUD） */
  gPending: boolean;
}

export function useGlobalHotkeys({
  onToggleHelp,
  isOverlayOpen,
  isAdmin = true,
}: UseGlobalHotkeysOptions): UseGlobalHotkeysResult {
  const nav = useNavigate();
  /** g 已按下、等待第二键的待定态（ref 供事件同步读取，state 驱动 HUD 渲染） */
  const pendingRef = useRef(false);
  const [gPending, setGPending] = useState(false);
  /** 待定态超时计时器句柄 */
  const timerRef = useRef<number | null>(null);

  const resetPending = useCallback(() => {
    if (pendingRef.current) {
      pendingRef.current = false;
      setGPending(false);
    }
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  useEffect(() => {
    const visibleHotkeys = getVisibleGoToHotkeys(isAdmin);

    const onKeyDown = (e: KeyboardEvent) => {
      // 连发（按住不放）不触发——与 CommandPalette 的 e.repeat 守卫同口径
      if (e.repeat) return;
      // R89-C2：Mod + /（macOS ⌘/，Win/Linux Ctrl+/）切换同一单实例速查弹窗。
      // 输入态不触发；任一全局弹层（⌘K 面板 / 速查 Modal）打开时让路（避免叠两个）。
      const isModSlash =
        (e.metaKey || e.ctrlKey) &&
        !e.altKey &&
        !e.shiftKey &&
        e.key === '/';
      if (isModSlash) {
        if (isEditableTarget(e.target)) return;
        if (isOverlayOpen()) {
          if (pendingRef.current) resetPending();
          return;
        }
        e.preventDefault();
        resetPending();
        onToggleHelp();
        return;
      }
      // Ctrl/⌘/Alt 组合键让路（⌘K 由 CommandPalette/MainLayout 自行处理；若已在 g 待定态一并复位）
      if (e.ctrlKey || e.metaKey || e.altKey) {
        if (pendingRef.current) resetPending();
        return;
      }
      // 输入态：打字时 g / ? 都是字面字符
      if (isEditableTarget(e.target)) return;
      // 弹层内不叠加全局跳转
      if (isInsideOverlay(e.target)) return;
      // ⌘K 面板 / 速查 Modal 打开中：一律忽略
      if (isOverlayOpen()) {
        if (pendingRef.current) resetPending();
        return;
      }

      if (e.key === '?' || (e.key === '/' && e.shiftKey)) {
        e.preventDefault();
        resetPending();
        onToggleHelp();
        return;
      }

      // 单独按下 Shift（准备输 ? 等修饰键）不提前消费 g 待定态
      if (e.key === 'Shift') return;

      if (e.key === 'Escape' && pendingRef.current) {
        e.preventDefault();
        resetPending();
        return;
      }

      const key = e.key.toLowerCase();
      if (key === 'g') {
        // 第一键（或重新起手）：进入/刷新待定态与超时计时
        if (!pendingRef.current) {
          pendingRef.current = true;
          setGPending(true);
        }
        if (timerRef.current !== null) window.clearTimeout(timerRef.current);
        timerRef.current = window.setTimeout(resetPending, G_SEQUENCE_TIMEOUT_MS);
        return;
      }
      if (pendingRef.current) {
        // 第二键：无论命中与否序列都消费完毕
        resetPending();
        const hit = visibleHotkeys.find((h) => h.secondKey === key);
        if (hit) {
          e.preventDefault();
          nav(hit.path);
        }
      }
    };

    const onBlur = () => {
      if (pendingRef.current) resetPending();
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('blur', onBlur);
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, [nav, onToggleHelp, isOverlayOpen, isAdmin, resetPending]);

  return { gPending };
}

export default useGlobalHotkeys;
