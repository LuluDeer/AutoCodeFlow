/**
 * R16 · Composer 工具栏 7 档几何收敛（Wave 61 · 审计 P1-4）。
 *
 * 档位（0 → 6 逐步收紧，由 useToolbarDisclosure 依据实测几何写入 data-toolbar-tier）：
 *   0 全量：标签全显、次级工具组内联、行内提示/频率/历史胶囊可见
 *   1 隐附件标签
 *   2 隐素材库标签
 *   3 隐计划模式标签
 *   4 隐「更多」标签与行内提示
 *   5 次级工具组（计划/语音/偏好）折叠，仅「更多」展开时显示
 *   6 隐频率选择器与历史胶囊（核心附件/快捷插入/更多/发送仍在）
 *
 * 判据只用实测几何：容器 clientWidth 与参与正常流的子元素 getBoundingClientRect().width。
 * 排除 absolute / fixed 与隐藏 input；只在容器宽度真变（变大）时尝试升档，
 * 超宽只降档 —— 避免「升档 → resize → 重置」死循环。
 */
import { useLayoutEffect, useRef, useState, type RefObject } from 'react';

export const TOOLBAR_TIER_MAX = 6;
export type ToolbarTier = 0 | 1 | 2 | 3 | 4 | 5 | 6;

/** 超过容器宽度的容差（亚像素取整误差）。 */
export const TOOLBAR_OVERFLOW_EPS_PX = 1;
/** 升档迟滞：只有容器变宽且富余 >= 该值才回收一档，防止来回抖动。 */
export const TOOLBAR_UPGRADE_SPARE_PX = 40;
export const TOOLBAR_DEFAULT_GAP_PX = 8;

export interface ToolbarFlowMetrics {
  containerWidth: number;
  flowWidth: number;
  gap: number;
  itemCount: number;
  /** flowWidth 超过 containerWidth（含容差）。 */
  overflow: boolean;
  /** 富余宽度（可为负）。 */
  sparePx: number;
}

/** 纯几何：按容器宽、子项宽与间距算是否超宽。 */
export function computeToolbarFlowMetrics(
  containerWidth: number,
  itemWidths: readonly number[],
  gap: number,
): ToolbarFlowMetrics {
  const widths = itemWidths.filter((w) => Number.isFinite(w) && w > 0);
  const flowWidth =
    widths.reduce((sum, w) => sum + w, 0) +
    Math.max(0, widths.length - 1) * Math.max(0, gap);
  const overflow =
    containerWidth > 0 && flowWidth > containerWidth + TOOLBAR_OVERFLOW_EPS_PX;
  return {
    containerWidth,
    flowWidth,
    gap,
    itemCount: widths.length,
    overflow,
    sparePx: containerWidth - flowWidth,
  };
}

/**
 * 纯决策：超宽 → 收紧一档（直到 6）；未超宽且允许升档（当前宽度未发生过降档）时，
 * 富余 >= 迟滞阈值才回收一档。降档后同一宽度不再允许升档 —— 否则释放的宽度
 * 会立刻招回升档，形成「升档 → resize → 重置」死循环。
 */
export function decideNextToolbarTier(input: {
  current: ToolbarTier;
  metrics: ToolbarFlowMetrics;
  allowUpgrade: boolean;
}): ToolbarTier {
  const { current, metrics, allowUpgrade } = input;
  if (!(metrics.containerWidth > 0)) return current;
  if (metrics.overflow) {
    return Math.min(TOOLBAR_TIER_MAX, current + 1) as ToolbarTier;
  }
  if (
    current > 0 &&
    allowUpgrade &&
    metrics.sparePx >= TOOLBAR_UPGRADE_SPARE_PX
  ) {
    return (current - 1) as ToolbarTier;
  }
  return current;
}

function isHtmlElement(node: Element): node is HTMLElement {
  return typeof (node as HTMLElement).getBoundingClientRect === 'function';
}

/**
 * 收集参与正常流的子项：.cxwb-composer-left / .cxwb-composer-right 的直接子元素；
 * display: contents 的 .cxwb-composer-extras 不计盒，递归其子项。
 * 排除 absolute / fixed、display:none 与隐藏 input。
 */
export function collectToolbarFlowItems(root: HTMLElement): HTMLElement[] {
  const items: HTMLElement[] = [];
  const visit = (parent: HTMLElement): void => {
    for (const child of Array.from(parent.children)) {
      if (!isHtmlElement(child)) continue;
      if (child.matches('input[type="file"], input[type="hidden"]')) continue;
      const cls = typeof child.className === 'string' ? child.className : '';
      if (cls.split(/\s+/).includes('cxwb-composer-extras')) {
        visit(child);
        continue;
      }
      const style =
        typeof window !== 'undefined' && typeof window.getComputedStyle === 'function'
          ? window.getComputedStyle(child)
          : null;
      if (style) {
        if (style.display === 'none') continue;
        if (style.position === 'absolute' || style.position === 'fixed') continue;
      }
      items.push(child);
    }
  };
  const left = root.querySelector<HTMLElement>('.cxwb-composer-left');
  const right = root.querySelector<HTMLElement>('.cxwb-composer-right');
  if (left) visit(left);
  if (right) visit(right);
  return items;
}

/** 实测 footer 几何；容器不可量（宽度 0）返回 null。 */
export function measureToolbarFlow(
  container: HTMLElement | null,
): ToolbarFlowMetrics | null {
  if (!container) return null;
  const containerWidth = container.clientWidth || 0;
  if (!(containerWidth > 0)) return null;
  const widths = collectToolbarFlowItems(container)
    .map((el) => el.getBoundingClientRect().width)
    .filter((w) => Number.isFinite(w) && w > 0);
  let gap = TOOLBAR_DEFAULT_GAP_PX;
  try {
    const cs = window.getComputedStyle(container);
    const parsed = parseFloat(cs.columnGap || cs.gap || '');
    if (Number.isFinite(parsed) && parsed >= 0) gap = parsed;
  } catch {
    /* jsdom 下取不到计算样式时用默认间距 */
  }
  return computeToolbarFlowMetrics(containerWidth, widths, gap);
}

/**
 * 挂到 footer 元素：返回当前档位。contentKey 变化（running / 附件 / 提示 / 更多展开等）
 * 时重算一次；ResizeObserver 在容器宽度变化后经 rAF 重算。
 */
export function useToolbarDisclosure(
  ref: RefObject<HTMLElement | null>,
  contentKey: string,
): ToolbarTier {
  const [tier, setTier] = useState<ToolbarTier>(0);
  const stateRef = useRef<{
    tier: ToolbarTier;
    blockedWidth: number;
    contentKey: string;
  }>({ tier: 0, blockedWidth: -1, contentKey: '' });
  stateRef.current.tier = tier;

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const evaluate = (): void => {
      const metrics = measureToolbarFlow(el);
      if (!metrics) return;
      const state = stateRef.current;
      if (contentKey !== state.contentKey) {
        // 内容签名变化：重置该宽度的升档封锁，允许重新测量后回收档位。
        state.contentKey = contentKey;
        state.blockedWidth = -1;
      }
      const allowUpgrade = metrics.containerWidth !== state.blockedWidth;
      const next = decideNextToolbarTier({
        current: state.tier,
        metrics,
        allowUpgrade,
      });
      if (metrics.overflow) state.blockedWidth = metrics.containerWidth;
      if (next !== state.tier) {
        state.tier = next;
        setTier(next);
      }
    };
    evaluate();
    if (typeof ResizeObserver === 'undefined') return undefined;
    let raf = 0;
    const schedule = (cb: () => void): void => {
      if (typeof requestAnimationFrame === 'function') {
        raf = requestAnimationFrame(() => {
          raf = 0;
          cb();
        });
      } else {
        raf = window.setTimeout(() => {
          raf = 0;
          cb();
        }, 0) as unknown as number;
      }
    };
    const observer = new ResizeObserver(() => {
      if (raf) return;
      schedule(evaluate);
    });
    observer.observe(el);
    return () => {
      observer.disconnect();
      if (raf) {
        if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(raf);
        else window.clearTimeout(raf);
        raf = 0;
      }
    };
  }, [ref, contentKey, tier]);

  return tier;
}
