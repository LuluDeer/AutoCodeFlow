/**
 * 工作台停靠（dock）算术：纯函数，零依赖（无 React / DOM / Electron）。
 *
 * 设计规格 §11.3 / §12.1 D3 口径：
 * - 停靠判据不是视口断点，而是 center 的剩余宽度：
 *     availableWidth = 容器宽 − 内联左 rail（含其 4px 把手）
 *     contentWidth   = availableWidth − 右栏 4px 把手
 *     paneWidth      = resolveDockedPaneWidth(contentWidth, desiredWidth, minWidth)
 *     centerWidth    = contentWidth − paneWidth
 * - 360px 门限 + 4px 迟滞（方向写死，双向）：
 *     · 停靠态 → 抽屉：centerWidth < 360 立即退出；
 *     · 抽屉态 → 停靠：centerWidth ≥ 360 + 4 = 364 才重新进入；
 *     · 360 ≤ centerWidth < 364 的 4px 带回保持上一帧状态（wasDocked）。
 * - 200px 地板（让位顺序）：
 *     · 先让右栏：desired → minWidth，同时 center 保持 ≥ 360；
 *     · 再让 center：360 → 200，右栏钉在 minWidth；
 *     · 低于 minWidth + 200 后两者按比例缩，谁都不塌到 0。
 * - 拖动关闭：与 onResizeInspector 的 `prev - deltaPx` 约定一致，deltaPx 为正 =
 *   右拖 = inspector 变窄；越过 minWidth 的累计越界量严格 > 80px 视为关闭（=80px 不关闭）。
 * - 右栏宽度按内容类型（inspector tab）各有 min/max/default 与独立持久化 key。
 */

/** center 剩余宽度达到此值才允许停靠。 */
export const DOCK_CENTER_MIN_USABLE_WIDTH = 360;
/** 右栏已让到 min 后，center 继续让位的下限（再窄两者按比例缩）。 */
export const DOCK_CENTER_FLOOR_WIDTH = 200;
/** 迟滞带宽度：360..364 之间保持上一帧停靠态。 */
export const DOCK_HYSTERESIS_PX = 4;
/** 拖动越过右栏 min 宽度超过此值（严格 >）视为关闭。 */
export const DOCK_CLOSE_DRAG_OVERSHOOT_PX = 80;
/** 与 LocalWorkbench 栅格里的 4px 拖动轨/列宽一致。 */
export const DOCK_HANDLE_WIDTH_PX = 4;
/** 旧版单一 inspector 宽度 key：只作 overview 首次读取的迁移回落。 */
export const DOCK_LEGACY_WIDTH_STORAGE_KEY = 'acf-wb-inspector-width';

export type DockPaneKind =
  | 'overview'
  | 'execution'
  | 'files'
  | 'artifacts'
  | 'approvals'
  | 'subagents'
  | 'git'
  | 'terminal';

export interface DockWidthPreset {
  minWidth: number;
  maxWidth: number;
  defaultWidth: number;
  /** 每个 tab 独立持久化：acf-wb-dock-width:<kind>。 */
  storageKey: string;
}

const presetOf = (
  kind: DockPaneKind,
  minWidth: number,
  maxWidth: number,
  defaultWidth: number,
): DockWidthPreset => ({
  minWidth,
  maxWidth,
  defaultWidth,
  storageKey: `acf-wb-dock-width:${kind}`,
});

/**
 * 右栏按内容类型预设宽度：文件/Git 预览更宽，审批/子会话更窄，各 tab 键互不共享。
 * 全局包络仍为 min 300 / max 680（见 LocalWorkbenchShell 的 INSPECTOR_WIDTH_*）。
 */
export const DOCK_WIDTH_PRESETS: Readonly<Record<DockPaneKind, DockWidthPreset>> = {
  overview: presetOf('overview', 300, 680, 360),
  execution: presetOf('execution', 300, 680, 360),
  files: presetOf('files', 320, 680, 420),
  artifacts: presetOf('artifacts', 300, 640, 360),
  approvals: presetOf('approvals', 300, 600, 360),
  subagents: presetOf('subagents', 300, 600, 360),
  git: presetOf('git', 320, 680, 420),
  terminal: presetOf('terminal', 300, 600, 360),
};

export const DOCK_PANE_KINDS = Object.keys(DOCK_WIDTH_PRESETS) as readonly DockPaneKind[];

export function dockWidthPresetOf(kind: DockPaneKind | string): DockWidthPreset {
  return DOCK_WIDTH_PRESETS[kind as DockPaneKind] ?? DOCK_WIDTH_PRESETS.overview;
}

export function dockWidthStorageKeyOf(kind: DockPaneKind | string): string {
  return dockWidthPresetOf(kind).storageKey;
}

export interface DockWidthStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function finiteOr(value: number, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/** 把宽度夹进该 tab 的 [min,max] 并取整；坏值回落该 tab 的默认宽度。 */
export function clampDockWidth(kind: DockPaneKind | string, value: number): number {
  const preset = dockWidthPresetOf(kind);
  if (typeof value !== 'number' || !Number.isFinite(value)) return preset.defaultWidth;
  return Math.min(preset.maxWidth, Math.max(preset.minWidth, Math.round(value)));
}

/**
 * 读取该 tab 的持久化宽度；坏值/读异常回落默认。
 * 仅 overview 在自身 key 缺失时迁移读取旧版 `acf-wb-inspector-width`。
 */
export function readStoredDockWidth(
  kind: DockPaneKind | string,
  storage: DockWidthStorage | null | undefined,
): number {
  const preset = dockWidthPresetOf(kind);
  let raw: string | null = null;
  try {
    raw = storage?.getItem(preset.storageKey) ?? null;
    if ((raw === null || raw === '') && kind === 'overview') {
      raw = storage?.getItem(DOCK_LEGACY_WIDTH_STORAGE_KEY) ?? null;
    }
  } catch {
    return preset.defaultWidth;
  }
  if (raw === null || raw === '') return preset.defaultWidth;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return preset.defaultWidth;
  return clampDockWidth(kind, parsed);
}

/** 写入该 tab 独立 key（夹取后）；写异常静默，返回夹取后的值。 */
export function writeStoredDockWidth(
  kind: DockPaneKind | string,
  width: number,
  storage: DockWidthStorage | null | undefined,
): number {
  const clamped = clampDockWidth(kind, width);
  try {
    storage?.setItem(dockWidthPresetOf(kind).storageKey, String(clamped));
  } catch {
    // 忽略受限环境（隐私模式 / Node 替身）下的持久化异常
  }
  return clamped;
}

export interface DockGeometryInput {
  /** 工作台栅格容器宽度（ResizeObserver 实测；不是 window.innerWidth 断点）。 */
  containerWidth: number;
  /** 左 rail 是否内联占列（折叠/窄屏抽屉时为 false）。 */
  railInline: boolean;
  railWidth: number;
  /** 右栏期望宽度（该 tab 已持久化/默认值，函数内再按 min/max 夹取）。 */
  desiredWidth: number;
  minWidth: number;
  maxWidth: number;
  /** 4px 拖动轨列宽；缺省 DOCK_HANDLE_WIDTH_PX。 */
  handleWidth?: number;
}

export interface DockGeometry {
  /** 扣掉 rail（内联时含其把手）后：center + 把手 + 右栏。 */
  availableWidth: number;
  /** 再扣掉右栏 4px 把手：真正分给 center + 右栏的宽度。 */
  contentWidth: number;
  /** 停靠时右栏让位后的实际宽度。 */
  paneWidth: number;
  /** 停靠后 center 的剩余宽度（360 门限/迟滞的输入）。 */
  centerWidth: number;
  /** 夹取后的右栏期望宽度。 */
  desiredWidth: number;
}

/** 扣掉内联 rail 与其 4px 把手后的工作台可用宽度。 */
export function availableDockWidthOf(input: {
  containerWidth: number;
  railInline: boolean;
  railWidth: number;
  handleWidth?: number;
}): number {
  const handle = Math.max(0, finiteOr(input.handleWidth ?? DOCK_HANDLE_WIDTH_PX, DOCK_HANDLE_WIDTH_PX));
  const container = Math.max(0, finiteOr(input.containerWidth, 0));
  const rail = input.railInline ? Math.max(0, finiteOr(input.railWidth, 0)) + handle : 0;
  return Math.max(0, container - rail);
}

/**
 * 停靠时右栏宽度（让位顺序，与 R9 口径一致）：
 * 1) 右栏先让：min(desired, content − 360)，center 保 360；
 * 2) 再让 center：右栏钉在 min，center 从 360 让到 200 地板；
 * 3) 低于 min + 200：两者按 min : 200 比例缩，谁都不塌到 0。
 */
export function resolveDockedPaneWidth(contentWidth: number, desiredWidth: number, minWidth: number): number {
  const width = finiteOr(contentWidth, 0);
  if (width <= 0) return 0;
  const min = Math.max(0, finiteOr(minWidth, 0));
  const desired = Math.max(min, finiteOr(desiredWidth, min));
  return Math.max(
    Math.min(desired, width - DOCK_CENTER_MIN_USABLE_WIDTH),
    Math.min(min, (width * min) / (min + DOCK_CENTER_FLOOR_WIDTH)),
  );
}

/** 一次算出：可用宽度 → 右栏让位后宽度 → center 剩余宽度。纯函数、不改入参。 */
export function resolveDockGeometry(input: DockGeometryInput): DockGeometry {
  const handle = Math.max(0, finiteOr(input.handleWidth ?? DOCK_HANDLE_WIDTH_PX, DOCK_HANDLE_WIDTH_PX));
  const availableWidth = availableDockWidthOf({
    containerWidth: input.containerWidth,
    railInline: input.railInline,
    railWidth: input.railWidth,
    handleWidth: handle,
  });
  const contentWidth = Math.max(0, availableWidth - handle);
  const minWidth = Math.max(0, finiteOr(input.minWidth, 0));
  const maxWidth = Math.max(minWidth, finiteOr(input.maxWidth, minWidth));
  const desiredWidth = Math.min(
    maxWidth,
    Math.max(minWidth, Math.round(finiteOr(input.desiredWidth, minWidth))),
  );
  const paneWidth = resolveDockedPaneWidth(contentWidth, desiredWidth, minWidth);
  return {
    availableWidth,
    contentWidth,
    paneWidth,
    centerWidth: Math.max(0, contentWidth - paneWidth),
    desiredWidth,
  };
}

/**
 * 4px 迟滞（双向，方向写死）：
 * - center < 360：无论此前是否停靠，一律退出停靠（回抽屉）；
 * - center ≥ 364：无论此前状态，进入停靠；
 * - [360, 364)：保持 wasDocked（停靠态不因 1–3px 抖动掉抽屉，抽屉态也不会提前弹回）。
 * 非有限输入按“不停靠”处理。
 */
export function evaluateDockVisibility(centerWidth: number, wasDocked: boolean): boolean {
  if (typeof centerWidth !== 'number' || !Number.isFinite(centerWidth)) return false;
  if (centerWidth < DOCK_CENTER_MIN_USABLE_WIDTH) return false;
  if (centerWidth >= DOCK_CENTER_MIN_USABLE_WIDTH + DOCK_HYSTERESIS_PX) return true;
  return wasDocked === true;
}

export interface DockDragStepInput {
  /** 当前（夹取后）宽度。 */
  width: number;
  /** 本次增量；与 onResizeInspector 的 `prev - deltaPx` 约定一致：正数 = 右拖 = 变窄。 */
  deltaPx: number;
  minWidth: number;
  maxWidth: number;
  /** 本次拖动已累计的越界量（drag 开始时 0）。 */
  overshootPx?: number;
}

export interface DockDragStepResult {
  width: number;
  overshootPx: number;
  close: boolean;
}

/**
 * 拖动一步：累计“越过 min 宽度”的量，严格 > 80px 时 close=true（=80px 不关闭）。
 * 反向拖回 min 以上会把越界量清零；未越过 min 时按 [min,max] 夹取。
 */
export function stepDockDrag(input: DockDragStepInput): DockDragStepResult {
  const min = Math.max(0, finiteOr(input.minWidth, 0));
  const max = Math.max(min, finiteOr(input.maxWidth, min));
  const width = Math.min(max, Math.max(min, finiteOr(input.width, min)));
  const overshootBefore = Math.max(0, finiteOr(input.overshootPx ?? 0, 0));
  const rawNext = width - finiteOr(input.deltaPx, 0);
  if (rawNext >= min) {
    return {
      width: Math.min(max, Math.max(min, Math.round(rawNext))),
      overshootPx: 0,
      close: false,
    };
  }
  const overshootPx = overshootBefore + (min - rawNext);
  if (overshootPx > DOCK_CLOSE_DRAG_OVERSHOOT_PX) {
    return { width, overshootPx, close: true };
  }
  return { width: min, overshootPx, close: false };
}
