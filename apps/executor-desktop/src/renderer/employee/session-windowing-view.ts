/**
 * C7 窗口化的 React 侧：滚动/尺寸测量 → 纯函数窗口 → spacer + 可见行。
 *
 * 分工（与 session-windowing.ts 的边界一致）：
 *  - 这里只做「读 DOM、喂测量、拿窗口、滚到底」；所有算术都在纯函数里，
 *    这样浏览器外的 selftest 能逐值断言同一份逻辑。
 *
 * 四条行为纪律：
 *  1. **不硬编码行高**：起步用估算，每帧从「相邻两行 top 差」测出真实行距
 *     （含 space-y 间距）并按 seq 回填；未测量行继续走测量中位数估算。
 *  2. **贴底才跟随**：新帧追加（SSE 增量）时，只有用户本就在底部才滚到底；
 *     不在底部就保持当前视口，不强行跳。
 *  3. **首次/切会话落到最新**：窗口化后列表默认只渲染尾部一屏，首帧把滚动
 *     容器放到末尾（短会话全量渲染时行为与窗口化前一致）。
 *  4. **定位不丢**：`focusSeq` 在 3s 窗口期内即使不在自然窗口里也强制进 DOM
 *     （否则 useEmployeeSessionFocus 找不到 `[data-step-seq]`），期间不跟随底部。
 *
 * 只窗口化步骤列表：不接触 detail 数据层、合并逻辑、导出、SSE。
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { RefObject } from 'react';
import type { SessionStepView } from './model';
import {
  DEFAULT_FULL_RENDER_STEPS,
  DEFAULT_OVERSCAN_PX,
  DEFAULT_STEP_PITCH,
  SHOW_OLDER_BATCH,
  bottomScrollTop,
  computeStepWindow,
  estimateRowGap,
  indexOfStepSeq,
  isNearBottom,
  maxScrolledPast,
  nextEstimatePitch,
  normalizePitch,
  totalHeight,
  type StepWindowingMetrics,
} from './session-windowing';

/** 定位窗口保持时长：覆盖「effect 应用 → smooth 滚动完成」这一段，之后回归自然窗口。 */
export const STEP_FOCUS_PIN_MS = 3_000;

interface ScrollMetrics {
  /** 列表内容顶相对视口顶的位移（负值 = 列表起点还在视口下方）。 */
  scrolledPast: number;
  viewportHeight: number;
}

export interface SessionWindowingOptions {
  /** 已过滤掉不可渲染步骤后的行（窗口化只针对这些行）。 */
  steps: readonly SessionStepView[];
  /** SessionPane 的滚动容器（`overflow-y-auto` 那个 div）。 */
  scrollRef?: RefObject<HTMLDivElement | null> | null;
  /** 会话游标：变化即重置测量、展开量与底部锚定。 */
  sessionKey: string;
  /** C1 检索定位的 step seq。 */
  focusSeq?: number | null;
}

export interface SessionWindowingView {
  visibleSteps: readonly SessionStepView[];
  start: number;
  end: number;
  total: number;
  topSpacer: number;
  bottomSpacer: number;
  /** true = 只渲染了一部分（挂了 spacer/按钮）；false = 全量（短会话）。 */
  windowed: boolean;
  /** 窗口上方还有多少行没渲染。 */
  olderCount: number;
  showOlder: () => void;
  listRef: RefObject<HTMLDivElement | null>;
}

const EMPTY_VIEW: SessionWindowingView = {
  visibleSteps: [],
  start: 0,
  end: 0,
  total: 0,
  topSpacer: 0,
  bottomSpacer: 0,
  windowed: false,
  olderCount: 0,
  showOlder: () => {},
  listRef: { current: null },
};

interface RowGeometry {
  seq: number;
  height: number;
  top: number;
}

/**
 * 读一次 DOM：行距测量 + 视口位移 + 贴底跟随。
 * 读数与上一帧差不到 1px 时不 setState，避免测量/渲染自激。
 */
export function useSessionWindowing(options: SessionWindowingOptions): SessionWindowingView {
  const { steps, scrollRef, sessionKey, focusSeq } = options;
  const listRef = useRef<HTMLDivElement | null>(null);
  const [metrics, setMetrics] = useState<ScrollMetrics>({ scrolledPast: 0, viewportHeight: 0 });
  const [estimatePitch, setEstimatePitch] = useState<number>(DEFAULT_STEP_PITCH);
  const [extraAbove, setExtraAbove] = useState(0);
  const pitchBySeqRef = useRef<Map<number, number>>(new Map());
  const atBottomRef = useRef(true);
  const pendingBottomRef = useRef(true);
  const sessionRef = useRef(sessionKey);

  // 会话切换：清测量、清「显示更早」、回到「首次打开落到最新」。
  useEffect(() => {
    if (sessionRef.current === sessionKey) return;
    sessionRef.current = sessionKey;
    pitchBySeqRef.current = new Map();
    atBottomRef.current = true;
    pendingBottomRef.current = true;
    setExtraAbove(0);
    setMetrics((prev) => ({ scrolledPast: 0, viewportHeight: prev.viewportHeight }));
  }, [sessionKey]);

  const stepMetrics = useMemo<StepWindowingMetrics>(
    () => ({ pitchBySeq: pitchBySeqRef.current, estimatePitch }),
    [estimatePitch],
  );

  const pinLatch = useMemo(
    () =>
      focusSeq === null || focusSeq === undefined
        ? null
        : { seq: focusSeq, until: Date.now() + STEP_FOCUS_PIN_MS },
    [focusSeq, sessionKey],
  );
  const pinning = pinLatch !== null && Date.now() < pinLatch.until;
  const pinningRef = useRef(false);
  pinningRef.current = pinning;

  const measureNow = useCallback((): void => {
    const container = scrollRef && typeof scrollRef === 'object' ? scrollRef.current : null;
    const list = listRef.current;
    if (!container || !list) return;

    const containerRect = container.getBoundingClientRect();
    const listRect = list.getBoundingClientRect();
    const viewportHeight = Math.max(0, container.clientHeight);
    const scrolledPast = containerRect.top - listRect.top;

    // ── 行距测量：相邻行 top 差（含 space-y 间距），按 seq 回填 ────────────
    const nodeList = list.querySelectorAll<HTMLElement>('[data-step-seq]');
    const rows: RowGeometry[] = [];
    for (let i = 0; i < nodeList.length; i += 1) {
      const el = nodeList[i];
      const seq = Number(el.getAttribute('data-step-seq'));
      if (!Number.isFinite(seq)) continue;
      const rect = el.getBoundingClientRect();
      if (!(rect.height > 0)) continue;
      rows.push({ seq, height: rect.height, top: rect.top });
    }
    const measured: number[] = [];
    const samples: { height: number; pitch: number }[] = [];
    for (let i = 0; i < rows.length; i += 1) {
      const row = rows[i];
      if (i + 1 < rows.length) {
        const pitch = rows[i + 1].top - row.top;
        if (pitch > 0) {
          pitchBySeqRef.current.set(row.seq, pitch);
          measured.push(pitch);
          samples.push({ height: row.height, pitch });
        }
      }
    }
    // 最后一行没有相邻行：行高 + 已测间距中位数（间距由 space-y 给出，不是写死的行高）。
    if (rows.length > 0) {
      const last = rows[rows.length - 1];
      if (!pitchBySeqRef.current.has(last.seq)) {
        const gap = estimateRowGap(samples);
        pitchBySeqRef.current.set(last.seq, normalizePitch(last.height + gap));
      }
    }
    if (measured.length > 0) {
      setEstimatePitch((prev) => nextEstimatePitch(prev, measured));
    }

    // ── 贴底跟随：首次打开 / 本就在底部（且不在定位保持期）→ 滚到末尾 ────
    if (pinningRef.current) {
      // 定位保持期内「不跟随底部」，同时把「该落底」的标记就地清掉：
      // 否则定位那 3s 结束后，一次轮询/SSE 帧就会把用户从命中项拽回底部。
      pendingBottomRef.current = false;
    } else {
      const follow = pendingBottomRef.current || atBottomRef.current;
      if (follow) {
        const target = bottomScrollTop(container.scrollHeight, container.clientHeight);
        if (Math.abs(container.scrollTop - target) > 1) container.scrollTop = target;
        atBottomRef.current = true;
      }
      pendingBottomRef.current = false;
    }

    setMetrics((prev) =>
      Math.abs(prev.scrolledPast - scrolledPast) < 1 &&
      Math.abs(prev.viewportHeight - viewportHeight) < 1
        ? prev
        : { scrolledPast, viewportHeight },
    );
  }, [scrollRef]);

  // 每帧渲染后测一次（首次挂载、切会话、新帧到达、测量修正都会走到）。
  useLayoutEffect(() => {
    measureNow();
  });

  // 滚动/尺寸变化：滚动事件里同步贴底标记，rAF 节流后重算窗口。
  useEffect(() => {
    const container = scrollRef ? scrollRef.current : null;
    if (!container) return undefined;
    let frame = 0;
    const sync = (): void => {
      atBottomRef.current = isNearBottom(
        container.scrollTop,
        container.scrollHeight,
        container.clientHeight,
      );
      measureNow();
    };
    const onScroll = (): void => {
      atBottomRef.current = isNearBottom(
        container.scrollTop,
        container.scrollHeight,
        container.clientHeight,
      );
      if (frame !== 0) return;
      if (typeof requestAnimationFrame !== 'function') {
        measureNow();
        return;
      }
      frame = requestAnimationFrame(() => {
        frame = 0;
        measureNow();
      });
    };
    container.addEventListener('scroll', onScroll, { passive: true });
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver === 'function') {
      observer = new ResizeObserver(() => measureNow());
      observer.observe(container);
    }
    sync();
    return () => {
      container.removeEventListener('scroll', onScroll);
      if (observer) observer.disconnect();
      if (frame !== 0 && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frame);
    };
  }, [scrollRef, sessionKey, measureNow]);

  // 每帧现算：读的是**测量后的活 Map**（不是快照），估算/行距修正当帧就生效。
  // 行数是会话步数量级（几千），几十次加法/帧，换「窗口永远不落后于测量」值得。
  const total = totalHeight(steps, stepMetrics);
  // 还没测到视口（首帧）且应落底 → 直接按贴底偏移算窗口，避免先闪一屏顶部。
  const scrolledPast = pendingBottomRef.current
    ? maxScrolledPast(total, metrics.viewportHeight)
    : metrics.scrolledPast;
  const pinIndex = pinning && focusSeq !== null && focusSeq !== undefined
    ? indexOfStepSeq(steps, focusSeq)
    : -1;

  const range = computeStepWindow({
    steps,
    scrolledPast,
    viewportHeight: metrics.viewportHeight,
    metrics: stepMetrics,
    overscanPx: DEFAULT_OVERSCAN_PX,
    fullRenderBelow: DEFAULT_FULL_RENDER_STEPS,
    extraAbove,
    pinIndex,
  });

  const visibleSteps = useMemo(
    () => steps.slice(range.start, range.end),
    [steps, range.start, range.end],
  );
  const showOlder = useCallback(() => setExtraAbove((prev) => prev + SHOW_OLDER_BATCH), []);

  if (steps.length === 0) return { ...EMPTY_VIEW, listRef };

  return {
    visibleSteps,
    start: range.start,
    end: range.end,
    total: steps.length,
    topSpacer: range.topSpacer,
    bottomSpacer: range.bottomSpacer,
    windowed: !range.fullRender && (range.topSpacer > 0 || range.bottomSpacer > 0),
    olderCount: range.start,
    showOlder,
    listRef,
  };
}
