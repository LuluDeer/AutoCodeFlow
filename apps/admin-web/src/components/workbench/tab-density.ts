/**
 * 工作台页签密度（R16 范式：页签按实测宽度三档降级 full / compact / icon）。
 *
 * 纯函数、无副作用：由 WorkbenchTabStrip 用 ResizeObserver（无则退回 window resize）量到
 * 标签容器宽度后调用，得出每个页签可用的平均宽度并分档：
 *   - 平均可用宽度 ≥ 132px          → full（标题 + 员工 chip + 关闭钮）
 *   - 60px < 平均可用宽度 < 132px   → compact（隐藏非活动页签的关闭钮与员工 chip）
 *   - 平均可用宽度 ≤ 60px           → icon（只保留状态点）
 * 未量到（0 / 非法值）→ full，保证无 JS 或尚未测量时布局不破版。
 */
export type TabDensity = 'full' | 'compact' | 'icon';

export const TAB_DENSITY_FULL_MIN_PX = 132;
export const TAB_DENSITY_COMPACT_MIN_PX = 60;

export function tabDensityForWidth(widthPx: number): TabDensity {
  if (!Number.isFinite(widthPx) || widthPx <= TAB_DENSITY_COMPACT_MIN_PX) return 'icon';
  if (widthPx < TAB_DENSITY_FULL_MIN_PX) return 'compact';
  return 'full';
}

/** 容器宽 ÷ 标签数 = 每标签平均可用宽；容器未量到（≤0）或没有标签 → 默认 full。 */
export function tabDensityForStripWidth(containerWidthPx: number, tabCount: number): TabDensity {
  if (!Number.isFinite(containerWidthPx) || containerWidthPx <= 0) return 'full';
  if (!Number.isFinite(tabCount) || tabCount <= 0) return 'full';
  return tabDensityForWidth(containerWidthPx / tabCount);
}
