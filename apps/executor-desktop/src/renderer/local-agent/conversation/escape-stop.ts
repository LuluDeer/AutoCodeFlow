/**
 * K6：对话区 Esc 停止当前轮 —— 纯函数判定（零 React / 零 DOM 全局 / 零 IPC）。
 *
 * 焦点门禁：只有事件从对话区冒泡上来、且焦点不在可编辑控件里才可能停；
 * IME 组合、已被内层 preventDefault、覆盖层（dialog / menu / listbox / popper）、
 * 待审批（Esc 保留给审批卡的 cancelDeny）、空闲/终态会话、busy 一律不触发。
 * 所有入参都可缺省：无法证明「可停」时返回 false（保守拒绝）。
 */

/** 焦点落在这些可编辑节点（含祖先）上时不触发 Esc 停止。 */
export const ESCAPE_STOP_EDITABLE_SELECTOR = [
  'input',
  'textarea',
  'select',
  '[contenteditable]:not([contenteditable="false"])',
].join(', ');

/**
 * 打开中的覆盖层：对话框 / 菜单 / 列表 / Radix popper 包装层。
 * 是否真正「打开」还要看节点的 hidden / data-state / aria-hidden（见 escapeStopOverlayOpen）。
 */
export const ESCAPE_STOP_OVERLAY_SELECTOR = [
  '[role="dialog"]',
  '[role="alertdialog"]',
  '[role="menu"]',
  '[role="listbox"]',
  '[aria-modal="true"]',
  '[data-radix-popper-content-wrapper]',
  '[data-radix-menu-content]',
  '[data-radix-dialog-content]',
  '[data-radix-select-content]',
].join(', ');

/** 输入法组合态 keyCode（旧浏览器 / Safari 兼容）。 */
export const ESCAPE_STOP_IME_KEYCODE = 229;

export interface EscapeStopInput {
  /** KeyboardEvent.key（仅 'Escape' 可触发）。 */
  key?: unknown;
  /** KeyboardEvent.nativeEvent.isComposing */
  isComposing?: unknown;
  /** KeyboardEvent.nativeEvent.keyCode */
  keyCode?: unknown;
  /** 事件是否已被内层消费者 preventDefault */
  defaultPrevented?: unknown;
  /** 焦点 target 是否可编辑（INPUT / TEXTAREA / SELECT / contenteditable） */
  editable?: unknown;
  /** 是否有打开中的 dialog / menu / listbox / popover 覆盖层 */
  overlayOpen?: unknown;
  /** 是否有待审批卡（Esc 保留给 cancelDeny，绝不停止运行） */
  pendingApproval?: unknown;
  /** 会话是否活跃（queued / running / waiting_approval） */
  active?: unknown;
  /** 控制器是否允许取消 */
  canCancel?: unknown;
  /** 是否正在提交 / 取消中 */
  busy?: unknown;
}

/**
 * 唯一判定入口：全部条件同时满足才允许 Esc 停止当前轮。
 * 负向字段用 truthy 拒绝；正向字段（active / canCancel）必须严格为 true。
 */
export function escapeStopEligible(input: EscapeStopInput | null | undefined): boolean {
  if (!input || typeof input !== 'object') return false;
  if (input.key !== 'Escape') return false;
  if (input.isComposing || input.keyCode === ESCAPE_STOP_IME_KEYCODE) return false;
  if (input.defaultPrevented) return false;
  if (input.editable) return false;
  if (input.overlayOpen) return false;
  if (input.pendingApproval) return false;
  if (input.active !== true) return false;
  if (input.canCancel !== true) return false;
  if (input.busy) return false;
  return true;
}

interface EscapeStopNodeLike {
  tagName?: unknown;
  hidden?: unknown;
  isContentEditable?: unknown;
  getAttribute?: (name: string) => unknown;
  hasAttribute?: (name: string) => unknown;
  closest?: (selector: string) => unknown;
}

function readAttribute(node: EscapeStopNodeLike, name: string): unknown {
  try {
    return typeof node.getAttribute === 'function' ? node.getAttribute(name) : null;
  } catch {
    return null;
  }
}

/** 焦点是否在可编辑控件内（INPUT / TEXTAREA / SELECT / contenteditable 及其祖先）。 */
export function escapeStopEditableTarget(target: unknown): boolean {
  if (!target || typeof target !== 'object') return false;
  const node = target as EscapeStopNodeLike;
  const tag = typeof node.tagName === 'string' ? node.tagName.toUpperCase() : '';
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (node.isContentEditable === true) return true;
  const editable = readAttribute(node, 'contenteditable');
  if (typeof editable === 'string' && editable.trim().toLowerCase() !== 'false') return true;
  try {
    if (typeof node.closest === 'function' && node.closest(ESCAPE_STOP_EDITABLE_SELECTOR)) return true;
  } catch {
    /* 非 DOM 替身 / 无效选择器：按不可编辑处理 */
  }
  return false;
}

function escapeOverlayNodeOpen(node: unknown): boolean {
  if (!node || typeof node !== 'object') return false;
  const el = node as EscapeStopNodeLike;
  if (el.hidden === true) return false;
  try {
    if (typeof el.hasAttribute === 'function' && el.hasAttribute('hidden')) return false;
  } catch {
    return false;
  }
  const state = readAttribute(el, 'data-state');
  if (typeof state === 'string' && state !== '' && state !== 'open') return false;
  if (readAttribute(el, 'aria-hidden') === 'true') return false;
  try {
    if (typeof el.closest === 'function' && el.closest('[hidden], [aria-hidden="true"]')) return false;
  } catch {
    /* ignore */
  }
  return true;
}

/** 在给定根节点（通常是 document）里找打开中的覆盖层；只读 querySelector(All)。 */
export function escapeStopOverlayOpen(root: unknown): boolean {
  if (!root || typeof root !== 'object') return false;
  const container = root as { querySelectorAll?: unknown; querySelector?: unknown };
  try {
    if (typeof container.querySelectorAll === 'function') {
      const nodes = container.querySelectorAll(ESCAPE_STOP_OVERLAY_SELECTOR) as ArrayLike<unknown> | null;
      if (!nodes || typeof nodes.length !== 'number') return false;
      for (let i = 0; i < nodes.length; i += 1) {
        if (escapeOverlayNodeOpen(nodes[i])) return true;
      }
      return false;
    }
    if (typeof container.querySelector === 'function') {
      return escapeOverlayNodeOpen(container.querySelector(ESCAPE_STOP_OVERLAY_SELECTOR));
    }
  } catch {
    return false;
  }
  return false;
}
