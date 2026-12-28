/**
 * C7 员工长会话窗口化 —— 纯逻辑（无 React / 无 DOM / 无 IPC）。
 *
 * 为什么单独一层：视口 → 窗口边界 / 上下 spacer / 定位索引全是算术，放进组件
 * 就只能在浏览器里断言（本仓既有的 file-tree-virtual.ts 是同一口径：纯函数
 * 逐值可测，DOM 只负责把结果摆上去）。
 *
 * ## 行距（pitch）而不是行高（height）
 *
 * 步骤行之间由列表容器的 `space-y-5` 给出固定间距；spacer 必须按「行高 + 间距」
 * 累计才能和真实布局对齐，所以这里统一用 **pitch**。行高**不硬编码**：默认给
 * 一个估算值起步（DEFAULT_STEP_PITCH），组件侧每帧测量「相邻两行 top 差」回填
 * `pitchBySeq`（含间距、不依赖任何写死的像素），之后窗口 / spacer 全部按测量
 * 修正后的行距计算。测量只覆盖已渲染的行，未测量行继续走估算（中位数）。
 *
 * ## 窗口化边界（诚实登记，不假装覆盖）
 *
 *  - 只渲染窗口内的步骤 ⇒ 浏览器内查找（Cmd+F）、全选/复制、屏幕阅读器的
 *    线性顺序**只能覆盖已渲染的行**。要拿全文走已交付的「导出 Markdown/JSON」
 *    （employee-session-export.ts，Wave23）。
 *  - 数据层不动：detail 仍整份取、整份合并（不改 employee-stream-merge.ts），
 *    这里只决定「哪些行进 DOM」。
 *  - 步骤的 DOM 形状 / 样式 / `data-step-seq` / 用户与助手气泡 / 工具调用折叠区
 *    全部保持原样，只是把「全量 map」换成「窗口内的行 + 顶部/底部 spacer」。
 *
 * ## 三条不变量（selftest 逐条反证）
 *
 *  ① `topSpacer + 窗口内各行 pitch + bottomSpacer === totalHeight`（任何
 *     scrolledPast / 空 / 单步 / 超多步都成立）；
 *  ② 窗口首尾钳在 `[0, count]`，`start <= end`，不越界；
 *  ③ 坏值（NaN / 负数 / Infinity / undefined）一律回退到安全值，不改入参。
 */

/** 步骤只需要 seq 做身份（steps 的 seq 唯一；流式合成步是 lastSeq+1）。 */
export interface StepSeqLike {
  seq: number;
}

/** 行距数据源：已测得的（seq → pitch）+ 未测量行的估算。 */
export interface StepWindowingMetrics {
  pitchBySeq?: ReadonlyMap<number, number> | null;
  estimatePitch: number;
}

/** 起步估算（会被测量修正）：一条含正文的助手消息大约这么高。 */
export const DEFAULT_STEP_PITCH = 96;
/** 单步行距的下界（再小就不是「行」了，防自杀式重排）。 */
export const MIN_STEP_PITCH = 24;
/** 单步行距上界（工具输出整段正文时可能很高，但不能让一屏只装半行）。 */
export const MAX_STEP_PITCH = 8_192;
/** 视口外多渲染的像素（上下各一份），避免快速滚动时露白。 */
export const DEFAULT_OVERSCAN_PX = 480;
/** 低于该步数全量渲染：短会话与窗口化之前的行为逐像素一致。 */
export const DEFAULT_FULL_RENDER_STEPS = 60;
/** 「显示更早的消息」一次展开的行数。 */
export const SHOW_OLDER_BATCH = 40;
/** 底部的判定阈值（px）：剩余可滚距离小于它就算「在底部」。 */
export const BOTTOM_THRESHOLD_PX = 32;

function finiteOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function countOf(steps: readonly StepSeqLike[] | null | undefined): number {
  return Array.isArray(steps) ? steps.length : 0;
}

function clampIndex(value: unknown, count: number): number {
  const index = Math.trunc(finiteOr(value, 0));
  return Math.max(0, Math.min(Math.max(0, count - 1), index));
}

/** 行距归一：NaN/负数/Infinity → 估算；再钳到 [MIN, MAX]。 */
export function normalizePitch(value: unknown): number {
  const pitch = finiteOr(value, DEFAULT_STEP_PITCH);
  return Math.min(MAX_STEP_PITCH, Math.max(MIN_STEP_PITCH, pitch));
}

export function defaultStepMetrics(estimatePitch: number = DEFAULT_STEP_PITCH): StepWindowingMetrics {
  return { pitchBySeq: null, estimatePitch: normalizePitch(estimatePitch) };
}

/** 第 index 行的行距：测得值优先（含间距），否则用估算。 */
export function pitchAt(
  steps: readonly StepSeqLike[],
  index: number,
  metrics: StepWindowingMetrics,
): number {
  const count = countOf(steps);
  if (count === 0) return 0;
  const row = steps[clampIndex(index, count)];
  const seq = row && typeof row.seq === 'number' ? row.seq : null;
  const measured =
    seq !== null && metrics?.pitchBySeq && typeof metrics.pitchBySeq.get === 'function'
      ? metrics.pitchBySeq.get(seq)
      : undefined;
  return normalizePitch(measured ?? metrics?.estimatePitch);
}

/**
 * 前 index 行的累计高度（= 第 index 行内容顶的偏移）。
 * index 钳到 [0, count]：0 → 0，count → totalHeight。
 */
export function offsetBefore(
  steps: readonly StepSeqLike[],
  index: number,
  metrics: StepWindowingMetrics,
): number {
  const count = countOf(steps);
  const limit = Math.max(0, Math.min(count, Math.trunc(finiteOr(index, 0))));
  let total = 0;
  for (let i = 0; i < limit; i += 1) total += pitchAt(steps, i, metrics);
  return total;
}

/** 整个列表的内容高度（spacer + 行 + spacer 的总和）。 */
export function totalHeight(
  steps: readonly StepSeqLike[],
  metrics: StepWindowingMetrics,
): number {
  return offsetBefore(steps, countOf(steps), metrics);
}

/**
 * 偏移 → 落在该偏移的那一行（0-based）。空列表 → -1；越界钳到首/尾。
 * offset 是「相对列表内容顶」的像素位置（= scrolledPast 的坐标系）。
 */
export function indexAtOffset(
  steps: readonly StepSeqLike[],
  offset: number,
  metrics: StepWindowingMetrics,
): number {
  const count = countOf(steps);
  if (count === 0) return -1;
  const target = finiteOr(offset, 0);
  if (target <= 0) return 0;
  let accumulated = 0;
  for (let i = 0; i < count; i += 1) {
    accumulated += pitchAt(steps, i, metrics);
    if (target < accumulated) return i;
  }
  return count - 1;
}

/** 按 seq 找行索引（找不到 / 非法 seq → -1）。 */
export function indexOfStepSeq(
  steps: readonly StepSeqLike[],
  seq: number | null | undefined,
): number {
  if (typeof seq !== 'number' || !Number.isFinite(seq)) return -1;
  const count = countOf(steps);
  for (let i = 0; i < count; i += 1) {
    if (steps[i]?.seq === seq) return i;
  }
  return -1;
}

/** 贴底判定：`scrollHeight - clientHeight - scrollTop <= 阈值`（负值也算贴底）。 */
export function isNearBottom(
  scrollTop: unknown,
  scrollHeight: unknown,
  clientHeight: unknown,
  thresholdPx: number = BOTTOM_THRESHOLD_PX,
): boolean {
  const top = finiteOr(scrollTop, 0);
  const height = finiteOr(scrollHeight, 0);
  const viewport = finiteOr(clientHeight, 0);
  const threshold = Math.max(0, finiteOr(thresholdPx, BOTTOM_THRESHOLD_PX));
  return height - viewport - top <= threshold;
}

/** 贴底时滚动容器的目标 scrollTop（列表比视口矮 → 0）。 */
export function bottomScrollTop(scrollHeight: unknown, clientHeight: unknown): number {
  const height = Math.max(0, finiteOr(scrollHeight, 0));
  const viewport = Math.max(0, finiteOr(clientHeight, 0));
  return Math.max(0, height - viewport);
}

/** 列表起点相对视口顶的最大位移（= 贴底时的 scrolledPast）。 */
export function maxScrolledPast(total: unknown, viewportHeight: unknown): number {
  return Math.max(0, finiteOr(total, 0) - Math.max(0, finiteOr(viewportHeight, 0)));
}

/** 一次测量样本：行高 + 行距（当前行 top → 下一行 top）。 */
export interface RowPitchSample {
  height: number;
  pitch: number;
}

function medianOf(values: readonly number[]): number | null {
  if (!Array.isArray(values) || values.length === 0) return null;
  const sorted = values
    // 0 / 负数 / NaN 都不是「真实行距」：当作无效样本丢掉，不能拿去压行距。
    .filter((value) => typeof value === 'number' && Number.isFinite(value) && value > 0)
    .sort((a, b) => a - b);
  if (sorted.length === 0) return null;
  return sorted[Math.floor(sorted.length / 2)];
}

/** 相邻行「行高差」的中位数 = `space-y` 间距（用于补测最后一行的 pitch）。 */
export function estimateRowGap(samples: readonly RowPitchSample[]): number {
  if (!Array.isArray(samples)) return 0;
  const gaps = samples
    .filter((sample) => sample && Number.isFinite(sample.pitch) && Number.isFinite(sample.height))
    .map((sample) => sample.pitch - sample.height)
    .filter((gap) => gap >= 0);
  const median = medianOf(gaps);
  return median === null ? 0 : median;
}

/**
 * 用一批测量样本修正估算行距：中位数 + 抖动闸（差值 < 3px 不更新，
 * 否则测量噪声会让「估算 → 重排 → 再测量」自激）。
 */
export function nextEstimatePitch(
  previous: unknown,
  samples: readonly number[],
): number {
  const base = normalizePitch(previous);
  const median = medianOf(samples);
  if (median === null) return base;
  const candidate = normalizePitch(median);
  return Math.abs(candidate - base) >= 3 ? candidate : base;
}

export interface StepWindowRange {
  /** 窗口内首行索引（含）。 */
  start: number;
  /** 窗口尾索引（不含，slice 口径）。 */
  end: number;
  topSpacer: number;
  bottomSpacer: number;
  totalHeight: number;
  /** true = 全量渲染（短会话），此时不挂 spacer、与窗口化前一致。 */
  fullRender: boolean;
}

export interface StepWindowRequest {
  steps: readonly StepSeqLike[];
  /** 列表内容顶相对滚动容器视口顶的位移（负值 = 列表起点还在视口下方）。 */
  scrolledPast: number;
  viewportHeight: number;
  metrics: StepWindowingMetrics;
  overscanPx?: number;
  fullRenderBelow?: number;
  /** 「显示更早」额外往上渲染的行数。 */
  extraAbove?: number;
  /**
   * C1 检索定位：该行必须出现在窗口里（自然窗口没覆盖它时，改渲染以它为
   * 中心的一屏），否则 `[data-step-seq]` 不在 DOM 里、定位 hook 找不到目标。
   */
  pinIndex?: number;
}

/** 以某行为中心的一屏（定位用）：目标行上方留 overscan，下方到视口底 + overscan。 */
export function windowAroundIndex(params: {
  steps: readonly StepSeqLike[];
  index: number;
  viewportHeight: number;
  metrics: StepWindowingMetrics;
  overscanPx?: number;
}): { start: number; end: number } {
  const steps = Array.isArray(params.steps) ? params.steps : [];
  const count = countOf(steps);
  if (count === 0) return { start: 0, end: 0 };
  const index = clampIndex(params.index, count);
  const viewportHeight = Math.max(0, finiteOr(params.viewportHeight, 0));
  const overscanPx = Math.max(0, finiteOr(params.overscanPx, DEFAULT_OVERSCAN_PX));
  const targetTop = offsetBefore(steps, index, params.metrics);
  const start = Math.min(index, indexAtOffset(steps, targetTop - overscanPx, params.metrics));
  const endIndex = indexAtOffset(
    steps,
    targetTop + Math.max(viewportHeight, DEFAULT_STEP_PITCH) + overscanPx,
    params.metrics,
  );
  const end = Math.min(count, Math.max(index + 1, endIndex + 1));
  return { start: Math.max(0, start), end };
}

/**
 * 窗口边界 + 上下 spacer。不变量：topSpacer + 窗口内行高 + bottomSpacer = total。
 * 全量渲染（count <= fullRenderBelow）时 start=0/end=count/两个 spacer 为 0。
 */
export function computeStepWindow(request: StepWindowRequest): StepWindowRange {
  const steps = Array.isArray(request?.steps) ? request.steps : [];
  const count = countOf(steps);
  const metrics = request?.metrics ?? defaultStepMetrics();
  const fullRenderBelow = Math.max(
    0,
    Math.trunc(finiteOr(request?.fullRenderBelow, DEFAULT_FULL_RENDER_STEPS)),
  );

  if (count === 0) {
    return { start: 0, end: 0, topSpacer: 0, bottomSpacer: 0, totalHeight: 0, fullRender: false };
  }

  const total = totalHeight(steps, metrics);
  if (count <= fullRenderBelow) {
    return {
      start: 0,
      end: count,
      topSpacer: 0,
      bottomSpacer: 0,
      totalHeight: total,
      fullRender: true,
    };
  }

  const viewportHeight = Math.max(0, finiteOr(request?.viewportHeight, 0));
  const overscanPx = Math.max(0, finiteOr(request?.overscanPx, DEFAULT_OVERSCAN_PX));
  const scrolledPast = finiteOr(request?.scrolledPast, 0);

  let start = indexAtOffset(steps, scrolledPast - overscanPx, metrics);
  let end = indexAtOffset(steps, scrolledPast + viewportHeight + overscanPx, metrics) + 1;
  if (end <= start) end = start + 1;
  end = Math.min(count, end);

  const pinIndex = request?.pinIndex;
  if (
    typeof pinIndex === 'number' &&
    Number.isFinite(pinIndex) &&
    pinIndex >= 0 &&
    pinIndex < count &&
    (pinIndex < start || pinIndex >= end)
  ) {
    const around = windowAroundIndex({
      steps,
      index: pinIndex,
      viewportHeight,
      metrics,
      overscanPx,
    });
    start = around.start;
    end = around.end;
  }

  const extraAbove = Math.max(0, Math.trunc(finiteOr(request?.extraAbove, 0)));
  if (extraAbove > 0) start = Math.max(0, start - extraAbove);

  const topSpacer = offsetBefore(steps, start, metrics);
  const bottomSpacer = Math.max(0, total - offsetBefore(steps, end, metrics));

  return { start, end, topSpacer, bottomSpacer, totalHeight: total, fullRender: false };
}
