import {
  memo,
  useCallback,
  useMemo,
  useState,
  type KeyboardEvent,
  type MouseEvent,
} from 'react';
import { BulbOutlined, ThunderboltOutlined } from '@ant-design/icons';
import type { SessionLlmTraceResponse } from '../../api/sessionDiagnostics';
import type { WorkbenchSessionDetail } from '../../pages/workbench/types-public';
import { groupDigits } from '../../utils/number-format';
import './context-anatomy-waffle.css';

export const WAFFLE_ROWS = 20;
export const WAFFLE_COLS = 20;
export const WAFFLE_CELL_COUNT = WAFFLE_ROWS * WAFFLE_COLS;
export const WAFFLE_CELL_PERCENT = 100 / WAFFLE_CELL_COUNT;

const OVERHEAD_HINT_RATIO = 0.35;
const MIN_USED_WINDOW_RATIO_FOR_SHARE_HINT = 0.1;
const TOKENS_PER_TOOL_SCHEMA_EST = 240;
const MAX_EST_ATTACHMENT_TOKENS_EACH = 16_000;

export type AnatomyCategoryKey =
  | 'system'
  | 'tools'
  | 'attachments'
  | 'messages'
  | 'toolResults'
  | 'cached'
  | 'input'
  | 'output'
  | 'reasoning'
  | 'free';

export type WaffleIsolationTarget = AnatomyCategoryKey | 'cache-overlay';
export type AnatomyDerivationMode = 'exact' | 'estimated' | 'telemetry';

export interface ContextAnatomyBreakdownInput {
  system?: number | null;
  tools?: number | null;
  messages?: number | null;
  toolResults?: number | null;
  attachments?: number | null;
  output?: number | null;
  reasoning?: number | null;
  cached?: number | null;
  limit?: number | null;
}

export interface AnatomyCategoryItem {
  key: AnatomyCategoryKey;
  tokens: number;
  cells: number;
  windowPct: number;
  usedPct: number;
  hatched?: boolean;
}

export interface WaffleCell {
  index: number;
  category: AnatomyCategoryKey;
  cached: boolean;
}

export interface AnatomyOptimizationHint {
  kind: 'tool-outputs' | 'system-tools';
  sharePct: number;
}

export interface ContextAnatomyWaffleProps {
  usedTokens: number;
  uncachedInputTokens: number;
  cachedTokens: number;
  outputTokens: number;
  reasoningTokens?: number;
  windowTokens: number;
  cacheHitRate?: number | null;
  anatomy?: ContextAnatomyBreakdownInput | null;
  detail?: WorkbenchSessionDetail | null;
  trace?: SessionLlmTraceResponse | null;
  isEn: boolean;
}

interface ComputedAnatomyModel {
  mode: AnatomyDerivationMode;
  denominator: number;
  usedTokens: number;
  cachedTokens: number;
  cachedCells: number;
  showCacheOverlayPill: boolean;
  auxReasoningTokens: number;
  categories: AnatomyCategoryItem[];
  cells: WaffleCell[];
  hints: AnatomyOptimizationHint[];
}

const ZH_WAFFLE_COPY = {
  heading: '上下文结构剖析',
  scaleCaption: '20×20 · 每格 0.25%',
  modeEstimated: '估算拆解',
  modeExact: '精确遥测',
  clearPin: '取消锁定',
  pinnedTag: '已锁定',
  cellWeightShort: '0.25%/格',
  overviewTitle: '窗口总占用',
  hoverHint: '悬停或聚焦类别可隔离高亮',
  cellsCount: (count: number) => `${count}/${WAFFLE_CELL_COUNT} 格`,
  tokensUnit: 'tokens',
  cacheOverlayLabel: 'Prompt Cache 命中前缀',
  reasoningAuxLabel: '含推理思考',
  gridAria: (usedPct: number, cellPct: number) =>
    `400 格上下文结构矩阵，当前已用 ${usedPct}%，每格代表窗口的 ${cellPct}%`,
  categories: {
    system: '系统指令',
    tools: '工具与 MCP',
    attachments: '附件与文件',
    messages: '对话历史',
    toolResults: '工具输出',
    cached: '缓存命中',
    input: '新增输入',
    output: '模型输出',
    reasoning: '推理思考',
    free: '预计剩余',
  } as Record<AnatomyCategoryKey, string>,
  hintToolOutputsTitle: '工具输出占比偏高',
  hintToolOutputsBody: (pct: number) =>
    `工具返回内容已占 ${pct}%，建议精简长输出、开启摘要折叠或压缩早期轮次。`,
  hintSystemToolsTitle: '系统与工具定义开销偏高',
  hintSystemToolsBody: (pct: number) =>
    `系统指令与工具/MCP 定义已占 ${pct}%，建议收拢提示词或停用当前无关工具。`,
};

type WaffleCopy = typeof ZH_WAFFLE_COPY;

const EN_WAFFLE_COPY: WaffleCopy = {
  heading: 'Context Anatomy',
  scaleCaption: '20×20 · 0.25%/cell',
  modeEstimated: 'Est. split',
  modeExact: 'Exact',
  clearPin: 'Reset',
  pinnedTag: 'Pinned',
  cellWeightShort: '0.25%/cell',
  overviewTitle: 'Window Footprint',
  hoverHint: 'Hover or focus a category to isolate',
  cellsCount: (count) => `${count}/${WAFFLE_CELL_COUNT} cells`,
  tokensUnit: 'tokens',
  cacheOverlayLabel: 'Prompt Cache Prefix',
  reasoningAuxLabel: 'Incl. reasoning',
  gridAria: (usedPct, cellPct) =>
    `400-cell context anatomy matrix at ${usedPct}% utilization, ${cellPct}% per cell`,
  categories: {
    system: 'System prompt',
    tools: 'Tools & MCP',
    attachments: 'Attachments',
    messages: 'Messages',
    toolResults: 'Tool outputs',
    cached: 'Prompt cache',
    input: 'Fresh input',
    output: 'Output',
    reasoning: 'Reasoning',
    free: 'Est. remaining',
  },
  hintToolOutputsTitle: 'Heavy tool output overhead',
  hintToolOutputsBody: (pct) =>
    `Tool outputs consume ${pct}% of context. Truncate verbose outputs or compact earlier turns.`,
  hintSystemToolsTitle: 'High system & tool/MCP overhead',
  hintSystemToolsBody: (pct) =>
    `System & tool/MCP schemas consume ${pct}% of context. Prune unused MCP tools or trim prompt instructions.`,
};

const INPUT_ANATOMY_KEYS: readonly AnatomyCategoryKey[] = [
  'system',
  'tools',
  'attachments',
  'messages',
  'toolResults',
];

function nonNeg(value: number | null | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.round(value) : 0;
}

function estimateTextTokens(text: string | null | undefined): number {
  return text ? Math.ceil(text.length / 3) : 0;
}

function formatOneDecimalPct(pct: number): string {
  if (pct <= 0) return '0%';
  if (pct < 0.1) return '<0.1%';
  if (pct >= 99.95) return `${Math.round(pct)}%`;
  return `${pct.toFixed(1)}%`;
}

function distributeByWeight(
  entries: ReadonlyArray<{ key: AnatomyCategoryKey; weight: number }>,
  total: number,
): Map<AnatomyCategoryKey, number> {
  const result = new Map<AnatomyCategoryKey, number>();
  const positive = entries.filter((e) => e.weight > 0);
  const weightSum = positive.reduce((sum, e) => sum + e.weight, 0);
  if (total <= 0 || weightSum <= 0) return result;

  const floors = positive.map((e) => {
    const exact = (e.weight / weightSum) * total;
    const floor = Math.floor(exact);
    return { key: e.key, floor, rem: exact - floor };
  });

  let assigned = floors.reduce((sum, item) => sum + item.floor, 0);
  floors.sort((a, b) => b.rem - a.rem);
  for (let i = 0; i < floors.length && assigned < total; i += 1) {
    floors[i].floor += 1;
    assigned += 1;
  }
  for (const item of floors) result.set(item.key, item.floor);
  return result;
}

function estimateStructuralInputBuckets(
  inputTotal: number,
  detail: WorkbenchSessionDetail | null | undefined,
  trace: SessionLlmTraceResponse | null | undefined,
): Map<AnatomyCategoryKey, number> | null {
  if (inputTotal <= 0) return null;
  const steps = detail?.steps ?? [];
  const toolCalls = detail?.toolCalls ?? [];
  const artifacts = detail?.artifacts ?? [];
  const traceSteps = trace?.steps ?? [];
  if (!steps.length && !toolCalls.length && !artifacts.length && !traceSteps.length) return null;

  let systemW = 0;
  let messagesW = 0;
  let toolStepsW = 0;
  const stepSource = steps.length > 0 ? steps : traceSteps;

  for (const step of stepSource) {
    const text =
      'content' in step && typeof step.content === 'string' && step.content.length > 0
        ? step.content
        : step.contentPreview;
    const est = Math.max(estimateTextTokens(text), text ? 1 : 0);
    if (step.role === 'system') systemW += est;
    else if (step.role === 'tool') toolStepsW += est;
    else messagesW += est;
  }

  const uniqueTools = new Set<string>();
  let toolCallsW = 0;
  for (const tc of toolCalls) {
    if (tc.toolName) uniqueTools.add(tc.toolName);
    toolCallsW +=
      estimateTextTokens(tc.outputPreview) +
      estimateTextTokens(tc.argsPreview) +
      estimateTextTokens(tc.errorSummary);
  }
  const traceToolCount = traceSteps.reduce((max, s) => Math.max(max, s.toolCallCount || 0), 0);
  const schemaCount = Math.max(uniqueTools.size, traceToolCount);
  const toolsW = schemaCount > 0 ? schemaCount * TOKENS_PER_TOOL_SCHEMA_EST : 0;
  const toolResultsW = Math.max(toolStepsW, toolCallsW);

  let attachmentsW = 0;
  for (const art of artifacts) {
    attachmentsW += Math.min(Math.ceil(Math.max(0, art.size) / 4), MAX_EST_ATTACHMENT_TOKENS_EACH);
  }

  const candidates: Array<{ key: AnatomyCategoryKey; weight: number }> = [
    { key: 'system', weight: systemW },
    { key: 'tools', weight: toolsW },
    { key: 'attachments', weight: attachmentsW },
    { key: 'messages', weight: messagesW },
    { key: 'toolResults', weight: toolResultsW },
  ];
  return candidates.filter((c) => c.weight > 0).length >= 2
    ? distributeByWeight(candidates, inputTotal)
    : null;
}

function allocateWaffleCounts(
  rawBuckets: ReadonlyArray<{ key: AnatomyCategoryKey; tokens: number }>,
  denominator: number,
): Map<AnatomyCategoryKey, number> {
  const counts = new Map<AnatomyCategoryKey, number>();
  const rows = rawBuckets.map((bucket) => {
    const exact = (bucket.tokens / denominator) * WAFFLE_CELL_COUNT;
    const floor = Math.floor(exact);
    const boosted = bucket.tokens > 0 && floor === 0 && bucket.key !== 'free';
    return { key: bucket.key, tokens: bucket.tokens, cells: boosted ? 1 : floor, rem: boosted ? -1 : exact - floor };
  });

  let sum = rows.reduce((acc, r) => acc + r.cells, 0);
  if (sum < WAFFLE_CELL_COUNT) {
    const eligible = rows.filter((r) => r.tokens > 0).sort((a, b) => b.rem - a.rem);
    let cursor = 0;
    while (sum < WAFFLE_CELL_COUNT && eligible.length > 0) {
      eligible[cursor % eligible.length].cells += 1;
      sum += 1;
      cursor += 1;
    }
    if (sum < WAFFLE_CELL_COUNT) {
      const freeRow = rows.find((r) => r.key === 'free');
      if (freeRow) freeRow.cells += WAFFLE_CELL_COUNT - sum;
    }
  } else if (sum > WAFFLE_CELL_COUNT) {
    const freeRow = rows.find((r) => r.key === 'free');
    while (sum > WAFFLE_CELL_COUNT && freeRow && freeRow.cells > 0) {
      freeRow.cells -= 1;
      sum -= 1;
    }
    while (sum > WAFFLE_CELL_COUNT) {
      const largest = rows.reduce((best, r) => (r.cells > best.cells ? r : best), rows[0]);
      if (!largest || largest.cells <= 1) break;
      largest.cells -= 1;
      sum -= 1;
    }
  }

  for (const r of rows) counts.set(r.key, r.cells);
  return counts;
}

function computeOptimizationHints(
  categories: readonly AnatomyCategoryItem[],
  usedTokens: number,
  denominator: number,
): AnatomyOptimizationHint[] {
  const byKey = new Map(categories.map((c) => [c.key, c.tokens]));
  const windowRatio = denominator > 0 ? usedTokens / denominator : 0;
  const hints: AnatomyOptimizationHint[] = [];

  const checkOverhead = (tokens: number): number | null => {
    if (tokens <= 0) return null;
    const pctOfWindow = denominator > 0 ? tokens / denominator : 0;
    const pctOfUsed = usedTokens > 0 ? tokens / usedTokens : 0;
    if (pctOfWindow > OVERHEAD_HINT_RATIO) return Math.round(pctOfWindow * 100);
    if (windowRatio >= MIN_USED_WINDOW_RATIO_FOR_SHARE_HINT && pctOfUsed > OVERHEAD_HINT_RATIO) {
      return Math.round(pctOfUsed * 100);
    }
    return null;
  };

  const toolResultsPct = checkOverhead(byKey.get('toolResults') ?? 0);
  if (toolResultsPct !== null) hints.push({ kind: 'tool-outputs', sharePct: toolResultsPct });

  const systemToolsPct = checkOverhead((byKey.get('system') ?? 0) + (byKey.get('tools') ?? 0));
  if (systemToolsPct !== null) hints.push({ kind: 'system-tools', sharePct: systemToolsPct });

  return hints;
}

function buildContextAnatomyModel(props: ContextAnatomyWaffleProps): ComputedAnatomyModel {
  const {
    usedTokens: propUsed,
    uncachedInputTokens,
    cachedTokens: propCached,
    outputTokens: propOutput,
    reasoningTokens: propReasoning = 0,
    windowTokens: propWindow,
    anatomy,
    detail,
    trace,
  } = props;

  const limit = nonNeg(anatomy?.limit) || Math.max(1, nonNeg(propWindow));
  const rawBuckets: Array<{ key: AnatomyCategoryKey; tokens: number }> = [];
  let mode: AnatomyDerivationMode;
  let cachedTokens = nonNeg(propCached);
  let effectiveUsed = nonNeg(propUsed);
  let auxReasoningTokens = 0;

  const hasExplicitAnatomy =
    anatomy != null &&
    (nonNeg(anatomy.system) > 0 ||
      nonNeg(anatomy.tools) > 0 ||
      nonNeg(anatomy.messages) > 0 ||
      nonNeg(anatomy.toolResults) > 0 ||
      nonNeg(anatomy.attachments) > 0);

  if (hasExplicitAnatomy && anatomy) {
    mode = 'exact';
    if (anatomy.cached !== undefined) cachedTokens = nonNeg(anatomy.cached);
    const ordered: Array<[AnatomyCategoryKey, number]> = [
      ['system', nonNeg(anatomy.system)],
      ['tools', nonNeg(anatomy.tools)],
      ['attachments', nonNeg(anatomy.attachments)],
      ['messages', nonNeg(anatomy.messages)],
      ['toolResults', nonNeg(anatomy.toolResults)],
      ['output', anatomy.output !== undefined ? nonNeg(anatomy.output) : nonNeg(propOutput)],
      ['reasoning', anatomy.reasoning !== undefined ? nonNeg(anatomy.reasoning) : 0],
    ];
    for (const [k, v] of ordered) {
      if (v > 0) rawBuckets.push({ key: k, tokens: v });
    }
    effectiveUsed = ordered.reduce((sum, [, v]) => sum + v, 0);
  } else {
    const inputTotal = nonNeg(uncachedInputTokens) + cachedTokens;
    const output = nonNeg(propOutput);
    const structural = estimateStructuralInputBuckets(inputTotal, detail, trace);
    auxReasoningTokens = nonNeg(propReasoning);

    if (structural) {
      mode = 'estimated';
      for (const k of INPUT_ANATOMY_KEYS) {
        const t = structural.get(k) ?? 0;
        if (t > 0) rawBuckets.push({ key: k, tokens: t });
      }
      if (output > 0) rawBuckets.push({ key: 'output', tokens: output });
    } else {
      mode = 'telemetry';
      rawBuckets.push({ key: 'input', tokens: nonNeg(uncachedInputTokens) });
      rawBuckets.push({ key: 'cached', tokens: cachedTokens });
      rawBuckets.push({ key: 'output', tokens: output });
    }
  }

  const denominator = Math.max(limit, effectiveUsed, 1);
  rawBuckets.push({ key: 'free', tokens: Math.max(0, limit - effectiveUsed) });

  const cellCounts = allocateWaffleCounts(rawBuckets, denominator);
  const categories: AnatomyCategoryItem[] = rawBuckets.map((b) => ({
    key: b.key,
    tokens: b.tokens,
    cells: cellCounts.get(b.key) ?? 0,
    windowPct: (b.tokens / denominator) * 100,
    usedPct: effectiveUsed > 0 && b.key !== 'free' ? (b.tokens / effectiveUsed) * 100 : 0,
    hatched: b.key === 'cached',
  }));

  const isSplitMode = mode !== 'telemetry';
  const totalInputCells = isSplitMode
    ? categories.filter((c) => INPUT_ANATOMY_KEYS.includes(c.key)).reduce((sum, c) => sum + c.cells, 0)
    : cellCounts.get('cached') ?? 0;

  const targetCachedCells =
    cachedTokens <= 0
      ? 0
      : isSplitMode
        ? Math.min(totalInputCells, Math.max(1, Math.round((cachedTokens / denominator) * WAFFLE_CELL_COUNT)))
        : cellCounts.get('cached') ?? 0;

  const cells: WaffleCell[] = [];
  let remainingCached = targetCachedCells;
  for (const cat of categories) {
    const isCacheEligible = isSplitMode ? INPUT_ANATOMY_KEYS.includes(cat.key) : cat.key === 'cached';
    for (let i = 0; i < cat.cells && cells.length < WAFFLE_CELL_COUNT; i += 1) {
      const cached = isCacheEligible && remainingCached > 0;
      if (cached) remainingCached -= 1;
      cells.push({ index: cells.length, category: cat.key, cached });
    }
  }
  while (cells.length < WAFFLE_CELL_COUNT) {
    cells.push({ index: cells.length, category: 'free', cached: false });
  }

  return {
    mode,
    denominator,
    usedTokens: effectiveUsed,
    cachedTokens,
    cachedCells: targetCachedCells,
    showCacheOverlayPill: isSplitMode && cachedTokens > 0 && targetCachedCells > 0,
    auxReasoningTokens,
    categories,
    cells,
    hints: computeOptimizationHints(categories, effectiveUsed, denominator),
  };
}

const WaffleMatrixCells = memo(function WaffleMatrixCells({ cells }: { cells: readonly WaffleCell[] }) {
  return (
    <>
      {cells.map((cell) => (
        <span
          key={cell.index}
          className="acf-waffle-cell"
          data-cell-index={cell.index}
          data-cat={cell.category}
          data-cached={cell.cached ? 'true' : undefined}
        />
      ))}
    </>
  );
});

function WaffleSpotlight({
  activeTarget,
  activeCategory,
  model,
  usedPctInt,
  cacheWindowPct,
  copy,
}: {
  activeTarget: WaffleIsolationTarget | null;
  activeCategory: AnatomyCategoryItem | null;
  model: ComputedAnatomyModel;
  usedPctInt: number;
  cacheWindowPct: number;
  copy: WaffleCopy;
}) {
  return (
    <div
      className="acf-waffle-spotlight"
      data-testid="context-anatomy-spotlight"
      data-active={activeTarget ? 'true' : 'false'}
      aria-live="polite"
    >
      {activeTarget === 'cache-overlay' ? (
        <>
          <div className="acf-waffle-spotlight-top">
            <span className="acf-waffle-spotlight-name">
              <span className="acf-waffle-swatch acf-waffle-swatch--hatched" data-cat="cached" aria-hidden="true" />
              {copy.cacheOverlayLabel}
            </span>
            <span className="acf-waffle-spotlight-pct">{formatOneDecimalPct(cacheWindowPct)}</span>
          </div>
          <div className="acf-waffle-spotlight-sub">
            <span>{groupDigits(model.cachedTokens)} {copy.tokensUnit}</span>
            <span>{copy.cellsCount(model.cachedCells)}</span>
          </div>
        </>
      ) : activeCategory ? (
        <>
          <div className="acf-waffle-spotlight-top">
            <span className="acf-waffle-spotlight-name">
              <span
                className={activeCategory.hatched ? 'acf-waffle-swatch acf-waffle-swatch--hatched' : 'acf-waffle-swatch'}
                data-cat={activeCategory.key}
                aria-hidden="true"
              />
              {copy.categories[activeCategory.key]}
            </span>
            <span className="acf-waffle-spotlight-pct">{formatOneDecimalPct(activeCategory.windowPct)}</span>
          </div>
          <div className="acf-waffle-spotlight-sub">
            <span>{groupDigits(activeCategory.tokens)} {copy.tokensUnit}</span>
            <span>{copy.cellsCount(activeCategory.cells)}</span>
          </div>
        </>
      ) : (
        <>
          <div className="acf-waffle-spotlight-top">
            <span className="acf-waffle-spotlight-name">{copy.overviewTitle}</span>
            <span className="acf-waffle-spotlight-pct">{usedPctInt}%</span>
          </div>
          <div className="acf-waffle-spotlight-sub">
            <span>{copy.hoverHint}</span>
          </div>
        </>
      )}
    </div>
  );
}

function WaffleCategoryLegend({
  model,
  activeTarget,
  pinnedTarget,
  cacheRateDisplay,
  copy,
  onHover,
  onTogglePin,
}: {
  model: ComputedAnatomyModel;
  activeTarget: WaffleIsolationTarget | null;
  pinnedTarget: WaffleIsolationTarget | null;
  cacheRateDisplay: string;
  copy: WaffleCopy;
  onHover: (target: WaffleIsolationTarget | null) => void;
  onTogglePin: (target: WaffleIsolationTarget) => void;
}) {
  return (
    <>
      <div className="acf-waffle-legend" role="group" aria-label={copy.heading}>
        {model.categories.map((cat) => {
          const isActive = activeTarget === cat.key;
          return (
            <button
              key={cat.key}
              type="button"
              className="acf-waffle-row"
              data-testid={`context-anatomy-row-${cat.key}`}
              data-active={isActive ? 'true' : 'false'}
              data-dimmed={activeTarget !== null && !isActive ? 'true' : 'false'}
              aria-pressed={pinnedTarget === cat.key}
              onMouseEnter={() => onHover(cat.key)}
              onMouseLeave={() => onHover(null)}
              onFocus={() => onHover(cat.key)}
              onBlur={() => onHover(null)}
              onClick={() => onTogglePin(cat.key)}
            >
              <span className="acf-waffle-row-label">
                <span
                  className={cat.hatched ? 'acf-waffle-swatch acf-waffle-swatch--hatched' : 'acf-waffle-swatch'}
                  data-cat={cat.key}
                  aria-hidden="true"
                />
                <span className="acf-waffle-row-text">{copy.categories[cat.key]}</span>
              </span>
              <span className="acf-waffle-row-metrics">
                <span className="acf-waffle-row-pct">{formatOneDecimalPct(cat.windowPct)}</span>
                <span className="acf-waffle-row-tokens">{groupDigits(cat.tokens)}</span>
              </span>
            </button>
          );
        })}

        {model.auxReasoningTokens > 0 ? (
          <div className="acf-waffle-aux-row" data-testid="context-anatomy-reasoning-aux">
            <span>{copy.reasoningAuxLabel}</span>
            <span>{groupDigits(model.auxReasoningTokens)}</span>
          </div>
        ) : null}
      </div>

      {model.showCacheOverlayPill ? (
        <button
          type="button"
          className="acf-waffle-cache-pill"
          data-testid="context-anatomy-cache-filter"
          data-active={activeTarget === 'cache-overlay' ? 'true' : 'false'}
          data-dimmed={activeTarget !== null && activeTarget !== 'cache-overlay' ? 'true' : 'false'}
          aria-pressed={pinnedTarget === 'cache-overlay'}
          onMouseEnter={() => onHover('cache-overlay')}
          onMouseLeave={() => onHover(null)}
          onFocus={() => onHover('cache-overlay')}
          onBlur={() => onHover(null)}
          onClick={() => onTogglePin('cache-overlay')}
        >
          <span className="acf-waffle-cache-pill-left">
            <span className="acf-waffle-swatch acf-waffle-swatch--hatched" data-cat="cached" aria-hidden="true" />
            <ThunderboltOutlined aria-hidden style={{ fontSize: 10 }} />
            <span>{copy.cacheOverlayLabel}</span>
          </span>
          <span>{cacheRateDisplay}</span>
        </button>
      ) : null}
    </>
  );
}

export function ContextAnatomyWaffle({
  usedTokens,
  uncachedInputTokens,
  cachedTokens,
  outputTokens,
  reasoningTokens = 0,
  windowTokens,
  cacheHitRate,
  anatomy = null,
  detail = null,
  trace = null,
  isEn,
}: ContextAnatomyWaffleProps) {
  const copy = isEn ? EN_WAFFLE_COPY : ZH_WAFFLE_COPY;
  const [hoveredTarget, setHoveredTarget] = useState<WaffleIsolationTarget | null>(null);
  const [pinnedTarget, setPinnedTarget] = useState<WaffleIsolationTarget | null>(null);

  const model = useMemo(
    () =>
      buildContextAnatomyModel({
        usedTokens,
        uncachedInputTokens,
        cachedTokens,
        outputTokens,
        reasoningTokens,
        windowTokens,
        cacheHitRate,
        anatomy,
        detail,
        trace,
        isEn,
      }),
    [usedTokens, uncachedInputTokens, cachedTokens, outputTokens, reasoningTokens, windowTokens, cacheHitRate, anatomy, detail, trace, isEn],
  );

  const activeTarget = hoveredTarget ?? pinnedTarget;
  const activeCategory = useMemo(
    () =>
      activeTarget && activeTarget !== 'cache-overlay'
        ? model.categories.find((c) => c.key === activeTarget) ?? null
        : null,
    [activeTarget, model.categories],
  );

  const togglePin = useCallback((target: WaffleIsolationTarget) => {
    setPinnedTarget((prev) => (prev === target ? null : target));
  }, []);

  const handleGridMouseOver = useCallback((event: MouseEvent<HTMLDivElement>) => {
    const cat = (event.target as HTMLElement | null)?.closest<HTMLElement>('[data-cat]')?.dataset.cat as
      | AnatomyCategoryKey
      | undefined;
    if (cat) setHoveredTarget(cat);
  }, []);

  const handleGridClick = useCallback(
    (event: MouseEvent<HTMLDivElement>) => {
      const cat = (event.target as HTMLElement | null)?.closest<HTMLElement>('[data-cat]')?.dataset.cat as
        | AnatomyCategoryKey
        | undefined;
      if (cat) togglePin(cat);
    },
    [togglePin],
  );

  const handleKeyDown = useCallback((event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      setPinnedTarget(null);
      setHoveredTarget(null);
    }
  }, []);

  const usedPctInt = Math.round((model.usedTokens / model.denominator) * 100);
  const cacheWindowPct = (model.cachedTokens / model.denominator) * 100;
  const cacheRateDisplay =
    typeof cacheHitRate === 'number' && Number.isFinite(cacheHitRate) && cacheHitRate > 0
      ? `${Math.round(Math.min(1, cacheHitRate) * 100)}%`
      : formatOneDecimalPct(cacheWindowPct);
  const usedCells = WAFFLE_CELL_COUNT - (model.categories.find((c) => c.key === 'free')?.cells ?? 0);

  return (
    <div className="acf-waffle" data-testid="context-anatomy-waffle" onKeyDown={handleKeyDown}>
      <div className="acf-waffle-head">
        <span className="acf-waffle-head-left">
          <span className="acf-waffle-title">{copy.heading}</span>
          {model.mode !== 'telemetry' ? (
            <span className="acf-waffle-mode-badge" data-testid="context-anatomy-mode-badge">
              {model.mode === 'exact' ? copy.modeExact : copy.modeEstimated}
            </span>
          ) : null}
        </span>
        <span className="acf-waffle-scale">
          {pinnedTarget ? (
            <button
              type="button"
              className="acf-waffle-pin-reset"
              data-testid="context-anatomy-clear-pin"
              onClick={() => setPinnedTarget(null)}
            >
              {copy.clearPin}
            </button>
          ) : (
            copy.scaleCaption
          )}
        </span>
      </div>

      <div className="acf-waffle-stage">
        <div className="acf-waffle-matrix-col">
          <div
            className="acf-waffle-grid"
            role="img"
            aria-label={copy.gridAria(usedPctInt, WAFFLE_CELL_PERCENT)}
            data-testid="context-anatomy-grid"
            data-mode={model.mode}
            data-cell-count={WAFFLE_CELL_COUNT}
            data-isolated={activeTarget ?? ''}
            onMouseOver={handleGridMouseOver}
            onMouseLeave={() => setHoveredTarget(null)}
            onClick={handleGridClick}
          >
            <WaffleMatrixCells cells={model.cells} />
          </div>
          <div className="acf-waffle-matrix-foot">
            <span>
              {activeTarget === 'cache-overlay'
                ? copy.cellsCount(model.cachedCells)
                : activeCategory
                  ? copy.cellsCount(activeCategory.cells)
                  : copy.cellsCount(usedCells)}
            </span>
            <span>{pinnedTarget ? copy.pinnedTag : copy.cellWeightShort}</span>
          </div>
        </div>

        <div className="acf-waffle-inspector">
          <WaffleSpotlight
            activeTarget={activeTarget}
            activeCategory={activeCategory}
            model={model}
            usedPctInt={usedPctInt}
            cacheWindowPct={cacheWindowPct}
            copy={copy}
          />
          <WaffleCategoryLegend
            model={model}
            activeTarget={activeTarget}
            pinnedTarget={pinnedTarget}
            cacheRateDisplay={cacheRateDisplay}
            copy={copy}
            onHover={setHoveredTarget}
            onTogglePin={togglePin}
          />
        </div>
      </div>

      {model.hints.map((hint) => (
        <div
          key={hint.kind}
          className="acf-waffle-hint"
          role="note"
          data-testid="context-anatomy-hint"
          data-hint-kind={hint.kind}
        >
          <BulbOutlined aria-hidden className="acf-waffle-hint-icon" />
          <div className="acf-waffle-hint-body">
            <span className="acf-waffle-hint-title">
              {hint.kind === 'tool-outputs' ? copy.hintToolOutputsTitle : copy.hintSystemToolsTitle}
            </span>
            <span>
              {hint.kind === 'tool-outputs'
                ? copy.hintToolOutputsBody(hint.sharePct)
                : copy.hintSystemToolsBody(hint.sharePct)}
            </span>
          </div>
        </div>
      ))}
    </div>
  );
}

export default ContextAnatomyWaffle;
