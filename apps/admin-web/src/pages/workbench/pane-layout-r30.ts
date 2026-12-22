/**
 * R30 中台线 I4 —— 工作台三栏停靠的算术判据（纯函数，零 DOM / 零 React）。
 *
 * 把「≥1280 才三栏」的视口断点魔法换成可解释、可直接单测的宽度算术：
 *   中心栏可用宽度 = 容器宽 − 左栏宽 − 右栏宽（再扣掉 8px 拖柄占位）。
 *
 * 让位顺序（先右后左）：
 *   1. 三栏候选：中心可用 < 360 → 先把右栏（检查面板）从存值压到下限 260；
 *   2. 仍不够 → 再把左栏（会话栏）从存值压到下限 210；
 *   3. 两者都在下限仍 < 360 → 右栏退出停靠（回抽屉）→ 两栏；
 *   4. 两栏：中心 < 360 → 左栏先压到下限 210，仍不够 → 单栏（左栏也回抽屉）。
 *
 * closing 迟滞 4px：已停靠时中心 ≥ 360 就保持；未停靠时中心 ≥ 364 才重新停靠；
 * 360..363 这 4px 带内保持现状，避免在边界抖动。
 *
 * 这里只做算术，不读 window / ResizeObserver；容器宽由组件实测后传入。
 * jsdom 没有布局（容器宽 = 0）时退回「默认 264/1fr 两栏」，不凭断点猜停靠。
 */

/** 中心栏地板：可用宽度不得低于它。 */
export const PANE_CENTER_FLOOR = 360;
/** closing 迟滞：重新停靠需要多出来的 4px。 */
export const PANE_CLOSE_HYSTERESIS = 4;
/** 栅格里的竖向拖柄（ResizableHandle）占位宽，与 workbench-v5.css 的 8px 轨对齐。 */
export const PANE_RESIZE_HANDLE_WIDTH = 8;

export const RAIL_WIDTH_DEFAULT = 264;
export const RAIL_WIDTH_MIN = 210;
export const RAIL_WIDTH_MAX = 360;

export const INSPECTOR_WIDTH_DEFAULT = 320;
export const INSPECTOR_WIDTH_MIN = 260;
export const INSPECTOR_WIDTH_MAX = 560;

export type PaneLayoutMode = 'three' | 'two' | 'one';

export interface PaneLayoutInput {
  /** 工作台栅格容器实测宽度（px）；0 / 非有限数 = 尚未测到（SSR、jsdom）。 */
  containerWidth: number;
  /** 左栏（会话栏）存值宽度，来自 useWorkbenchPaneWidths 的持久化。 */
  railWidth: number;
  /** 右栏（检查面板）存值宽度，来自 useWorkbenchPaneWidths 的持久化。 */
  inspectorWidth: number;
  /** 显式 inspectorTarget：只有它存在时才允许第三栏停靠。 */
  inspectorTarget: boolean;
  /** 视口单栏语义（isMobile || ≤819），优先于宽度算术。 */
  singleColumn: boolean;
  /** 上一次是否处于三栏停靠态（closing 迟滞用）。 */
  wasDocked: boolean;
}

export interface PaneLayoutResult {
  mode: PaneLayoutMode;
  /** 是否三栏停靠（等价于 mode === 'three'）。 */
  docked: boolean;
  /** 生效的左栏宽（让位后可能小于存值；单栏/抽屉态为 0）。 */
  railWidth: number;
  /** 生效的右栏宽（未停靠为 0）。 */
  inspectorWidth: number;
  /** 生效的中心栏可用宽。 */
  centerWidth: number;
  railYielded: boolean;
  inspectorYielded: boolean;
  /**
   * 当前布局下左栏还能加宽到的上限：保持其它栏生效宽不变、中心栏不低于地板，
   * 并夹在 [RAIL_WIDTH_MIN, RAIL_WIDTH_MAX] 内。让位态下拖拽/键盘用它做夹取，
   * 避免存值继续涨而生效宽不动。左栏不可见（单栏）时为 0。
   */
  railMax: number;
  /** 右栏当前可加宽到的上限（同 railMax 口径）；未停靠时为 0。 */
  inspectorMax: number;
}

/** 持久化宽度的统一夹取口径（存值 / 拖动 / 复位共用）。 */
export function clampPaneWidth(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.round(value)));
}

/**
 * 核心公式：中心栏可用宽度 = 容器宽 − 左栏宽 − 右栏宽。
 * （容器宽为栅格内容宽；拖柄占位由 resolvePaneLayout 另行扣除。）
 */
export function centerAvailableWidth(
  containerWidth: number,
  railWidth: number,
  inspectorWidth: number,
): number {
  return containerWidth - railWidth - inspectorWidth;
}

function safeWidth(value: number, fallback: number, min: number, max: number): number {
  return clampPaneWidth(Number.isFinite(value) ? value : fallback, min, max);
}

export function resolvePaneLayout(input: PaneLayoutInput): PaneLayoutResult {
  const containerWidth = Number.isFinite(input.containerWidth)
    ? Math.max(0, input.containerWidth)
    : 0;
  const railStored = safeWidth(input.railWidth, RAIL_WIDTH_DEFAULT, RAIL_WIDTH_MIN, RAIL_WIDTH_MAX);
  const inspectorStored = safeWidth(
    input.inspectorWidth,
    INSPECTOR_WIDTH_DEFAULT,
    INSPECTOR_WIDTH_MIN,
    INSPECTOR_WIDTH_MAX,
  );

  // 视口单栏（isMobile / ≤819）：rail 与 inspector 都走抽屉。
  if (input.singleColumn) {
    return {
      mode: 'one',
      docked: false,
      railWidth: 0,
      inspectorWidth: 0,
      centerWidth: containerWidth,
      railYielded: false,
      inspectorYielded: false,
      railMax: 0,
      inspectorMax: 0,
    };
  }

  // 容器宽尚未测到：按默认 264/1fr 两栏渲染，不凭断点猜停靠。
  if (containerWidth <= 0) {
    return {
      mode: 'two',
      docked: false,
      railWidth: railStored,
      inspectorWidth: 0,
      centerWidth: 0,
      railYielded: false,
      inspectorYielded: false,
      railMax: RAIL_WIDTH_MAX,
      inspectorMax: 0,
    };
  }

  if (input.inspectorTarget) {
    const dockHandles = PANE_RESIZE_HANDLE_WIDTH * 2;
    const paneBudget = containerWidth - dockHandles - PANE_CENTER_FLOOR;
    let dockRail = railStored;
    let dockInspector = inspectorStored;
    let inspectorYielded = false;
    let railYielded = false;

    if (dockRail + dockInspector > paneBudget) {
      // 先让右栏：存值 → 下限（中心保持 360 可用）。
      const inspectorFloor = Math.max(INSPECTOR_WIDTH_MIN, paneBudget - dockRail);
      if (inspectorFloor < dockInspector) {
        dockInspector = inspectorFloor;
        inspectorYielded = true;
      }
      // 再让左栏：右栏到下限仍不够时，左栏存值 → 下限。
      if (dockRail + dockInspector > paneBudget) {
        const railFloor = Math.max(RAIL_WIDTH_MIN, paneBudget - dockInspector);
        if (railFloor < dockRail) {
          dockRail = railFloor;
          railYielded = true;
        }
      }
    }

    const dockCenter = centerAvailableWidth(containerWidth - dockHandles, dockRail, dockInspector);
    if (dockCenter >= PANE_CENTER_FLOOR) {
      // closing 迟滞：已停靠 → 中心 ≥ 360 保持；未停靠 → 中心 ≥ 364 才重新停靠。
      const docked = input.wasDocked || dockCenter >= PANE_CENTER_FLOOR + PANE_CLOSE_HYSTERESIS;
      if (docked) {
        const railMax = clampPaneWidth(
          Math.min(RAIL_WIDTH_MAX, containerWidth - dockHandles - dockInspector - PANE_CENTER_FLOOR),
          RAIL_WIDTH_MIN,
          RAIL_WIDTH_MAX,
        );
        const inspectorMax = clampPaneWidth(
          Math.min(INSPECTOR_WIDTH_MAX, containerWidth - dockHandles - dockRail - PANE_CENTER_FLOOR),
          INSPECTOR_WIDTH_MIN,
          INSPECTOR_WIDTH_MAX,
        );
        return {
          mode: 'three',
          docked: true,
          railWidth: dockRail,
          inspectorWidth: dockInspector,
          centerWidth: dockCenter,
          railYielded,
          inspectorYielded,
          railMax,
          inspectorMax,
        };
      }
    }
  }

  // 右栏让位（或没有显式 inspectorTarget）：两栏 = 左栏 + 中心；
  // 左栏也放不下时先压到下限，仍不够就退单栏。
  const twoHandles = PANE_RESIZE_HANDLE_WIDTH;
  const railBudget = containerWidth - twoHandles - PANE_CENTER_FLOOR;
  let twoRail = railStored;
  let railYielded = false;
  if (twoRail > railBudget) {
    twoRail = Math.max(RAIL_WIDTH_MIN, railBudget);
    railYielded = true;
  }
  const twoCenter = centerAvailableWidth(containerWidth - twoHandles, twoRail, 0);
  if (twoCenter >= PANE_CENTER_FLOOR) {
    const railMax = clampPaneWidth(
      Math.min(RAIL_WIDTH_MAX, containerWidth - twoHandles - PANE_CENTER_FLOOR),
      RAIL_WIDTH_MIN,
      RAIL_WIDTH_MAX,
    );
    return {
      mode: 'two',
      docked: false,
      railWidth: twoRail,
      inspectorWidth: 0,
      centerWidth: twoCenter,
      railYielded,
      inspectorYielded: false,
      railMax,
      inspectorMax: 0,
    };
  }

  return {
    mode: 'one',
    docked: false,
    railWidth: 0,
    inspectorWidth: 0,
    centerWidth: containerWidth,
    railYielded: false,
    inspectorYielded: false,
    railMax: 0,
    inspectorMax: 0,
  };
}
