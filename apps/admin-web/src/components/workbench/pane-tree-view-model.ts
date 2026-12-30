/**
 * Pure resize helpers for PaneTreeView (R16 / R12 clamp + minimum extent invariants).
 */
import { MIN_PANE_EXTENT_PX, effectiveSplitRatio } from './pane-layout-tree';

export const PANE_DIVIDER_PX = 4;

/** Apply both [0.25, 0.75] clamp and minimum pane extent constraint. */
export function resolveSplitResize(
  rawRatio: number,
  availableExtentPx: number,
  minExtent: number = MIN_PANE_EXTENT_PX,
): number {
  return effectiveSplitRatio(rawRatio, availableExtentPx, minExtent);
}