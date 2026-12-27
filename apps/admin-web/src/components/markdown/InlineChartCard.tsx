// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 959 > 900、InlineChartCard@L464 函数体 601 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * Zero-dependency inline Markdown SVG Chart Card for ```chart and ```acf-chart
 * code blocks (bar / line / area).
 *
 * Keeps `first-paint-no-unused-vendor` green with pure SVG geometry, interactive
 * hover/focus tooltips, toggleable series legend, 1-click Copy CSV, and graceful
 * fallback on malformed JSON or schema violations.
 */
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import {
  BarChartOutlined,
  CheckOutlined,
  CodeOutlined,
  CopyOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { copyText } from '../../utils/clipboard';
import { tableToCsv } from '../../utils/markdown';
import { groupDigits } from '../../utils/number-format';
import { message } from '../../utils/toast';
import './ux-polish-wave57.css';

export type InlineChartType = 'bar' | 'line' | 'area';

export interface InlineChartPoint {
  label: string;
  value: number;
}

export interface InlineChartSeries {
  name: string;
  data: InlineChartPoint[];
}

export interface InlineChartSpec {
  type: InlineChartType;
  title?: string;
  xLabel?: string;
  yLabel?: string;
  series: InlineChartSeries[];
}

export type InlineChartParseErrorCode =
  | 'INVALID_JSON'
  | 'UNSAFE_KEY'
  | 'INVALID_SCHEMA'
  | 'INVALID_VALUE'
  | 'TOO_MANY_POINTS';

export type ParseInlineChartResult =
  | {
      ok: true;
      spec: InlineChartSpec;
      categories: string[];
      totalPoints: number;
    }
  | {
      ok: false;
      code: InlineChartParseErrorCode;
      error: string;
    };

export const MAX_INLINE_CHART_POINTS = 100;

const CHART_LANGS = new Set(['chart', 'acf-chart']);
const VALID_CHART_TYPES = new Set<InlineChartType>(['bar', 'line', 'area']);
const UNSAFE_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_SERIES_COUNT = 12;
const MAX_LABEL_LEN = 120;

const SERIES_VAR_COLORS = [
  'var(--acf-w57-series-0)',
  'var(--acf-w57-series-1)',
  'var(--acf-w57-series-2)',
  'var(--acf-w57-series-3)',
  'var(--acf-w57-series-4)',
  'var(--acf-w57-series-5)',
] as const;

export function isChartBlock(lang: string): boolean {
  return CHART_LANGS.has(lang.trim().toLowerCase());
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function hasUnsafeKeyDeep(value: unknown, depth = 0): boolean {
  if (depth > 16 || value === null || typeof value !== 'object') return false;
  if (Array.isArray(value)) {
    return value.some((item) => hasUnsafeKeyDeep(item, depth + 1));
  }
  const keys = Object.keys(value as Record<string, unknown>);
  for (const key of keys) {
    if (UNSAFE_OBJECT_KEYS.has(key)) return true;
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor && hasUnsafeKeyDeep(descriptor.value, depth + 1)) {
      return true;
    }
  }
  return false;
}

function trimOptionalText(
  raw: unknown,
  fieldName: string,
): { ok: true; value?: string } | { ok: false; error: string } {
  if (raw === undefined || raw === null) return { ok: true, value: undefined };
  if (typeof raw !== 'string') {
    return { ok: false, error: `Field "${fieldName}" must be a string.` };
  }
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, value: undefined };
  return { ok: true, value: trimmed.slice(0, MAX_LABEL_LEN) };
}

/**
 * Pure validator & normalizer for inline Markdown chart specs.
 * Prototype-safe, finite numbers only, max 100 data points across all series.
 */
export function parseInlineChartSpec(rawJson: string): ParseInlineChartResult {
  if (typeof rawJson !== 'string' || !rawJson.trim()) {
    return {
      ok: false,
      code: 'INVALID_JSON',
      error: 'Chart block is empty.',
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch (err) {
    const detail = err instanceof Error ? err.message : 'Syntax error';
    return {
      ok: false,
      code: 'INVALID_JSON',
      error: `Invalid JSON: ${detail}`,
    };
  }

  if (hasUnsafeKeyDeep(parsed)) {
    return {
      ok: false,
      code: 'UNSAFE_KEY',
      error: 'Chart JSON contains forbidden prototype keys.',
    };
  }

  if (!isPlainObject(parsed)) {
    return {
      ok: false,
      code: 'INVALID_SCHEMA',
      error: 'Chart spec must be a JSON object.',
    };
  }

  const rawType = parsed.type;
  if (typeof rawType !== 'string' || !VALID_CHART_TYPES.has(rawType as InlineChartType)) {
    return {
      ok: false,
      code: 'INVALID_SCHEMA',
      error: 'Field "type" must be one of "bar", "line", or "area".',
    };
  }
  const type = rawType as InlineChartType;

  const titleRes = trimOptionalText(parsed.title, 'title');
  if (!titleRes.ok) {
    return { ok: false, code: 'INVALID_SCHEMA', error: titleRes.error };
  }
  const xLabelRes = trimOptionalText(parsed.xLabel, 'xLabel');
  if (!xLabelRes.ok) {
    return { ok: false, code: 'INVALID_SCHEMA', error: xLabelRes.error };
  }
  const yLabelRes = trimOptionalText(parsed.yLabel, 'yLabel');
  if (!yLabelRes.ok) {
    return { ok: false, code: 'INVALID_SCHEMA', error: yLabelRes.error };
  }

  const rawSeries = parsed.series;
  if (!Array.isArray(rawSeries) || rawSeries.length === 0) {
    return {
      ok: false,
      code: 'INVALID_SCHEMA',
      error: 'Field "series" must be a non-empty array.',
    };
  }
  if (rawSeries.length > MAX_SERIES_COUNT) {
    return {
      ok: false,
      code: 'INVALID_SCHEMA',
      error: `At most ${MAX_SERIES_COUNT} series are supported.`,
    };
  }

  const series: InlineChartSeries[] = [];
  const categories: string[] = [];
  const categorySet = new Set<string>();
  let totalPoints = 0;

  for (let sIdx = 0; sIdx < rawSeries.length; sIdx += 1) {
    const entry = rawSeries[sIdx];
    if (!isPlainObject(entry)) {
      return {
        ok: false,
        code: 'INVALID_SCHEMA',
        error: `Series[${sIdx}] must be an object.`,
      };
    }

    if (typeof entry.name !== 'string' || !entry.name.trim()) {
      return {
        ok: false,
        code: 'INVALID_SCHEMA',
        error: `Series[${sIdx}].name must be a non-empty string.`,
      };
    }

    if (!Array.isArray(entry.data) || entry.data.length === 0) {
      return {
        ok: false,
        code: 'INVALID_SCHEMA',
        error: `Series[${sIdx}].data must be a non-empty array.`,
      };
    }

    const points: InlineChartPoint[] = [];
    for (let pIdx = 0; pIdx < entry.data.length; pIdx += 1) {
      totalPoints += 1;
      if (totalPoints > MAX_INLINE_CHART_POINTS) {
        return {
          ok: false,
          code: 'TOO_MANY_POINTS',
          error: `Chart exceeds maximum of ${MAX_INLINE_CHART_POINTS} data points.`,
        };
      }

      const rawPoint = entry.data[pIdx];
      if (!isPlainObject(rawPoint)) {
        return {
          ok: false,
          code: 'INVALID_SCHEMA',
          error: `Series[${sIdx}].data[${pIdx}] must be an object.`,
        };
      }

      if (typeof rawPoint.label !== 'string' || !rawPoint.label.trim()) {
        return {
          ok: false,
          code: 'INVALID_SCHEMA',
          error: `Series[${sIdx}].data[${pIdx}].label must be a non-empty string.`,
        };
      }

      if (typeof rawPoint.value !== 'number' || !Number.isFinite(rawPoint.value)) {
        return {
          ok: false,
          code: 'INVALID_VALUE',
          error: `Series[${sIdx}].data[${pIdx}].value must be a finite number.`,
        };
      }

      const label = rawPoint.label.trim().slice(0, MAX_LABEL_LEN);
      if (!categorySet.has(label)) {
        categorySet.add(label);
        categories.push(label);
      }
      points.push({ label, value: rawPoint.value });
    }

    series.push({
      name: entry.name.trim().slice(0, MAX_LABEL_LEN),
      data: points,
    });
  }

  return {
    ok: true,
    spec: {
      type,
      ...(titleRes.value ? { title: titleRes.value } : {}),
      ...(xLabelRes.value ? { xLabel: xLabelRes.value } : {}),
      ...(yLabelRes.value ? { yLabel: yLabelRes.value } : {}),
      series,
    },
    categories,
    totalPoints,
  };
}

/** Serialize validated chart spec into RFC 4180 CSV. */
export function chartSpecToCsv(spec: InlineChartSpec): string {
  const categories: string[] = [];
  const seen = new Set<string>();
  const seriesMaps = spec.series.map((s) => {
    const map = new Map<string, number>();
    for (const pt of s.data) {
      if (!seen.has(pt.label)) {
        seen.add(pt.label);
        categories.push(pt.label);
      }
      map.set(pt.label, pt.value);
    }
    return map;
  });

  const headers = [spec.xLabel || 'Label', ...spec.series.map((s) => s.name)];
  const rows = categories.map((cat) => [
    cat,
    ...seriesMaps.map((m) => {
      const val = m.get(cat);
      return val === undefined ? '' : String(val);
    }),
  ]);
  return tableToCsv(headers, rows);
}

interface NiceScale {
  min: number;
  max: number;
  ticks: number[];
}

function computeNiceScale(rawMin: number, rawMax: number, targetSteps = 4): NiceScale {
  const lo = Math.min(0, rawMin);
  let hi = Math.max(0, rawMax);
  if (lo === hi) {
    hi = lo === 0 ? 10 : lo + Math.abs(lo) * 0.25;
  }

  const range = hi - lo;
  const roughStep = range / Math.max(1, targetSteps);
  const mag = Math.pow(10, Math.floor(Math.log10(roughStep)));
  const norm = roughStep / mag;
  const niceNorm = norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 5 ? 5 : 10;
  const step = niceNorm * mag;

  const min = Math.floor(lo / step) * step;
  const max = Math.ceil(hi / step) * step;
  const ticks: number[] = [];
  const count = Math.min(10, Math.round((max - min) / step));
  for (let i = 0; i <= count; i += 1) {
    const val = min + i * step;
    ticks.push(Math.abs(val) < step * 1e-9 ? 0 : Number(val.toPrecision(10)));
  }
  return { min, max: ticks[ticks.length - 1] ?? max, ticks };
}

function formatNumericValue(value: number): string {
  if (!Number.isFinite(value)) return '—';
  const abs = Math.abs(value);
  const sign = value < 0 ? '-' : '';
  if (abs >= 1_000_000) {
    return `${sign}${(abs / 1_000_000).toFixed(abs >= 10_000_000 ? 0 : 1)}M`;
  }
  if (abs >= 10_000) {
    return `${sign}${(abs / 1_000).toFixed(abs >= 100_000 ? 0 : 1)}k`;
  }
  if (Number.isInteger(value)) {
    return `${sign}${groupDigits(abs)}`;
  }
  const decimals = abs < 1 ? 3 : abs < 100 ? 2 : 1;
  const fixed = abs.toFixed(decimals).replace(/\.?0+$/, '');
  const [whole, frac] = fixed.split('.');
  return `${sign}${groupDigits(Number(whole))}${frac ? `.${frac}` : ''}`;
}

interface InlineChartCopy {
  defaultTitle: string;
  typeLabels: Record<InlineChartType, string>;
  copyCsv: string;
  copiedCsv: string;
  copyCsvSuccess: string;
  copyRaw: string;
  copiedRaw: string;
  copyFailed: string;
  viewChart: string;
  viewSource: string;
  errorTitle: string;
  errorHint: string;
  showRaw: string;
  hideRaw: string;
  pointsCount: (n: number) => string;
  seriesToggleAria: (name: string, visible: boolean) => string;
  pointAria: (label: string, summary: string) => string;
  chartSvgAria: (title: string, type: string, points: number) => string;
}

const EN_COPY: InlineChartCopy = {
  defaultTitle: 'Inline Chart',
  typeLabels: { bar: 'BAR', line: 'LINE', area: 'AREA' },
  copyCsv: 'Copy CSV',
  copiedCsv: 'Copied CSV',
  copyCsvSuccess: 'Chart data copied as CSV',
  copyRaw: 'Copy JSON',
  copiedRaw: 'Copied',
  copyFailed: 'Copy failed. Please check clipboard permissions.',
  viewChart: 'Chart',
  viewSource: 'JSON',
  errorTitle: 'Unable to render inline chart',
  errorHint: 'Check the JSON schema (type, series, finite numeric values, max 100 points).',
  showRaw: 'Show source',
  hideRaw: 'Hide source',
  pointsCount: (n) => `${n} pts`,
  seriesToggleAria: (name, visible) =>
    `${visible ? 'Hide' : 'Show'} series ${name}`,
  pointAria: (label, summary) => `${label}: ${summary}`,
  chartSvgAria: (title, type, points) =>
    `${title} (${type} chart, ${points} data points)`,
};

const ZH_COPY: InlineChartCopy = {
  defaultTitle: '内联数据图表',
  typeLabels: { bar: '柱状图', line: '折线图', area: '面积图' },
  copyCsv: '复制 CSV',
  copiedCsv: '已复制 CSV',
  copyCsvSuccess: '图表数据已复制为 CSV',
  copyRaw: '复制源码',
  copiedRaw: '已复制',
  copyFailed: '复制失败，请检查剪贴板权限',
  viewChart: '图表',
  viewSource: '源码',
  errorTitle: '无法渲染内联图表',
  errorHint: '请检查图表 JSON 结构（支持 bar/line/area、有限数值，总点数不超过 100）。',
  showRaw: '查看源码',
  hideRaw: '收起源码',
  pointsCount: (n) => `${n} 个数据点`,
  seriesToggleAria: (name, visible) => `${visible ? '隐藏' : '显示'}系列 ${name}`,
  pointAria: (label, summary) => `${label}：${summary}`,
  chartSvgAria: (title, type, points) => `${title}（${type}，共 ${points} 个数据点）`,
};

export interface InlineChartCardProps {
  /** Raw JSON payload from Markdown ```chart / ```acf-chart block */
  text: string;
  /** Optional code fence language tag */
  lang?: string;
  /** Optional explicit locale override */
  locale?: 'zh' | 'en';
  className?: string;
}

const SVG_WIDTH = 640;
const SVG_HEIGHT = 276;
const PAD_TOP = 20;
const PAD_RIGHT = 24;
const PAD_BOTTOM = 48;
const PAD_LEFT = 58;
const PLOT_W = SVG_WIDTH - PAD_LEFT - PAD_RIGHT;
const PLOT_H = SVG_HEIGHT - PAD_TOP - PAD_BOTTOM;

export default function InlineChartCard({
  text,
  lang = 'chart',
  locale,
  className,
}: InlineChartCardProps) {
  const { i18n } = useTranslation();
  const isEn = locale ? locale === 'en' : i18n.language.toLowerCase().startsWith('en');
  const copy = isEn ? EN_COPY : ZH_COPY;

  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const parsed = useMemo(() => parseInlineChartSpec(text), [text]);

  const [mode, setMode] = useState<'chart' | 'source'>('chart');
  const [showErrorRaw, setShowErrorRaw] = useState(false);
  const [hiddenSeries, setHiddenSeries] = useState<ReadonlySet<number>>(() => new Set());
  const [activeIndex, setActiveIndex] = useState<number | null>(null);
  const [copiedState, setCopiedState] = useState<'csv' | 'raw' | null>(null);

  const timerRef = useRef<number | null>(null);
  const hitboxRefs = useRef<Array<SVGGElement | null>>([]);

  useEffect(() => {
    setHiddenSeries(new Set());
    setActiveIndex(null);
  }, [text]);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    };
  }, []);

  const flashCopied = useCallback((kind: 'csv' | 'raw') => {
    setCopiedState(kind);
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => setCopiedState(null), 1800);
  }, []);

  const handleCopyCsv = useCallback(async () => {
    if (!parsed.ok) return;
    const csv = chartSpecToCsv(parsed.spec);
    const ok = await copyText(csv);
    if (ok) {
      flashCopied('csv');
      message.success(copy.copyCsvSuccess);
    } else {
      message.error(copy.copyFailed);
    }
  }, [parsed, flashCopied, copy]);

  const handleCopyRaw = useCallback(async () => {
    const ok = await copyText(text);
    if (ok) {
      flashCopied('raw');
      message.success(copy.copiedRaw);
    } else {
      message.error(copy.copyFailed);
    }
  }, [text, flashCopied, copy]);

  const toggleSeries = useCallback(
    (seriesIdx: number) => {
      if (!parsed.ok) return;
      setHiddenSeries((prev) => {
        const next = new Set(prev);
        if (next.has(seriesIdx)) {
          next.delete(seriesIdx);
        } else if (next.size + 1 < parsed.spec.series.length) {
          next.add(seriesIdx);
        }
        return next;
      });
    },
    [parsed],
  );

  // Graceful fallback card on malformed JSON or invalid schema
  if (!parsed.ok) {
    return (
      <div
        className={`acf-w57-chart-card${className ? ` ${className}` : ''}`}
        data-testid="inline-chart-error"
        data-lang={lang}
        data-error-code={parsed.code}
        role="alert"
      >
        <div className="acf-w57-chart-toolbar">
          <div className="acf-w57-chart-title-group">
            <WarningOutlined style={{ color: 'var(--acf-color-danger)' }} aria-hidden="true" />
            <span className="acf-w57-chart-title">{copy.errorTitle}</span>
            <span className="acf-w57-chart-type-pill">{lang || 'chart'}</span>
          </div>
          <div className="acf-w57-chart-actions">
            <button
              type="button"
              className="acf-w57-action-btn"
              data-testid="inline-chart-toggle-raw"
              onClick={() => setShowErrorRaw((v) => !v)}
            >
              <CodeOutlined aria-hidden="true" />
              <span>{showErrorRaw ? copy.hideRaw : copy.showRaw}</span>
            </button>
            <button
              type="button"
              className="acf-w57-action-btn"
              data-copied={copiedState === 'raw' ? 'true' : 'false'}
              data-testid="inline-chart-copy-raw"
              onClick={() => void handleCopyRaw()}
            >
              {copiedState === 'raw' ? (
                <CheckOutlined aria-hidden="true" />
              ) : (
                <CopyOutlined aria-hidden="true" />
              )}
              <span>{copiedState === 'raw' ? copy.copiedRaw : copy.copyRaw}</span>
            </button>
          </div>
        </div>
        <div className="acf-w57-chart-error">
          <div className="acf-w57-chart-error-title">{parsed.error}</div>
          <div className="acf-w57-chart-error-detail">{copy.errorHint}</div>
        </div>
        {showErrorRaw && (
          <pre className="acf-w57-chart-source-pre" data-testid="inline-chart-error-source">
            {text}
          </pre>
        )}
      </div>
    );
  }

  const { spec, categories, totalPoints } = parsed;
  const chartTitle = spec.title || copy.defaultTitle;

  const visibleSeries = spec.series
    .map((s, originalIdx) => ({
      series: s,
      originalIdx,
      color: SERIES_VAR_COLORS[originalIdx % SERIES_VAR_COLORS.length],
      valueByLabel: new Map(s.data.map((pt) => [pt.label, pt.value])),
    }))
    .filter((entry) => !hiddenSeries.has(entry.originalIdx));

  const allVisibleValues: number[] = [];
  for (const entry of visibleSeries) {
    for (const pt of entry.series.data) {
      allVisibleValues.push(pt.value);
    }
  }
  const minVal = allVisibleValues.length > 0 ? Math.min(...allVisibleValues) : 0;
  const maxVal = allVisibleValues.length > 0 ? Math.max(...allVisibleValues) : 10;
  const scale = computeNiceScale(minVal, maxVal, 4);
  const ySpan = scale.max - scale.min || 1;

  const mapY = (val: number): number =>
    PAD_TOP + PLOT_H - ((val - scale.min) / ySpan) * PLOT_H;
  const baselineY = mapY(0);

  const catCount = Math.max(1, categories.length);
  const slotWidth = PLOT_W / catCount;
  const getSlotCenterX = (idx: number): number =>
    spec.type === 'bar' || catCount === 1
      ? PAD_LEFT + slotWidth * idx + slotWidth / 2
      : PAD_LEFT + (PLOT_W * idx) / (catCount - 1);

  // Thin X-axis labels cleanly when there are many categories
  const xLabelStep = catCount <= 8 ? 1 : Math.ceil(catCount / 8);

  const handleSlotKeyDown = (idx: number, event: KeyboardEvent<SVGGElement>) => {
    let nextIdx: number | null = null;
    if (event.key === 'ArrowRight') nextIdx = Math.min(categories.length - 1, idx + 1);
    else if (event.key === 'ArrowLeft') nextIdx = Math.max(0, idx - 1);
    else if (event.key === 'Home') nextIdx = 0;
    else if (event.key === 'End') nextIdx = categories.length - 1;
    else if (event.key === 'Escape') {
      setActiveIndex(null);
      return;
    }

    if (nextIdx !== null && nextIdx !== idx) {
      event.preventDefault();
      setActiveIndex(nextIdx);
      hitboxRefs.current[nextIdx]?.focus();
    }
  };

  const activeCategory =
    activeIndex !== null && activeIndex >= 0 && activeIndex < categories.length
      ? categories[activeIndex]
      : null;

  const tooltipAlignRight =
    activeIndex !== null && activeIndex < Math.ceil(categories.length / 2);

  return (
    <div
      className={`acf-w57-chart-card${className ? ` ${className}` : ''}`}
      data-testid="inline-chart-card"
      data-chart-type={spec.type}
      data-lang={lang}
    >
      <div className="acf-w57-chart-toolbar">
        <div className="acf-w57-chart-title-group">
          <BarChartOutlined
            style={{ color: 'var(--acf-color-primary)' }}
            aria-hidden="true"
          />
          <h4 className="acf-w57-chart-title">{chartTitle}</h4>
          <span className="acf-w57-chart-type-pill">{copy.typeLabels[spec.type]}</span>
          <span className="acf-md-badge">{copy.pointsCount(totalPoints)}</span>
        </div>

        <div className="acf-w57-chart-actions">
          <button
            type="button"
            className="acf-w57-action-btn"
            data-active={mode === 'source' ? 'true' : 'false'}
            data-testid="inline-chart-mode-toggle"
            aria-pressed={mode === 'source'}
            onClick={() => setMode((m) => (m === 'chart' ? 'source' : 'chart'))}
          >
            <CodeOutlined aria-hidden="true" />
            <span>{mode === 'chart' ? copy.viewSource : copy.viewChart}</span>
          </button>

          <button
            type="button"
            className="acf-w57-action-btn"
            data-copied={copiedState === 'csv' ? 'true' : 'false'}
            data-testid="inline-chart-copy-csv"
            onClick={() => void handleCopyCsv()}
          >
            {copiedState === 'csv' ? (
              <CheckOutlined aria-hidden="true" />
            ) : (
              <CopyOutlined aria-hidden="true" />
            )}
            <span>{copiedState === 'csv' ? copy.copiedCsv : copy.copyCsv}</span>
          </button>
        </div>
      </div>

      {mode === 'source' ? (
        <pre className="acf-w57-chart-source-pre" data-testid="inline-chart-source">
          {text}
        </pre>
      ) : (
        <div
          className="acf-w57-chart-stage"
          onMouseLeave={() => setActiveIndex(null)}
        >
          <svg
            className="acf-w57-chart-svg"
            viewBox={`0 0 ${SVG_WIDTH} ${SVG_HEIGHT}`}
            role="img"
            aria-label={copy.chartSvgAria(
              chartTitle,
              copy.typeLabels[spec.type],
              totalPoints,
            )}
            data-testid="inline-chart-svg"
          >
            {spec.type === 'area' && (
              <defs>
                {visibleSeries.map((entry) => (
                  <linearGradient
                    key={entry.originalIdx}
                    id={`acf-w57-area-${uid}-${entry.originalIdx}`}
                    x1="0"
                    y1="0"
                    x2="0"
                    y2="1"
                  >
                    <stop offset="0%" stopColor={entry.color} stopOpacity="0.34" />
                    <stop offset="100%" stopColor={entry.color} stopOpacity="0.03" />
                  </linearGradient>
                ))}
              </defs>
            )}

            {/* Horizontal grid lines + Y ticks */}
            {scale.ticks.map((tick) => {
              const y = mapY(tick);
              const isZero = tick === 0;
              return (
                <g key={tick}>
                  <line
                    x1={PAD_LEFT}
                    y1={y}
                    x2={SVG_WIDTH - PAD_RIGHT}
                    y2={y}
                    className={
                      isZero ? 'acf-w57-chart-baseline' : 'acf-w57-chart-grid-line'
                    }
                  />
                  <text
                    x={PAD_LEFT - 8}
                    y={y + 4}
                    textAnchor="end"
                    className="acf-w57-chart-axis-text"
                  >
                    {formatNumericValue(tick)}
                  </text>
                </g>
              );
            })}

            {/* Optional Y axis label */}
            {spec.yLabel && (
              <text
                x={14}
                y={PAD_TOP + PLOT_H / 2}
                textAnchor="middle"
                transform={`rotate(-90 14 ${PAD_TOP + PLOT_H / 2})`}
                className="acf-w57-chart-axis-title"
              >
                {spec.yLabel}
              </text>
            )}

            {/* Active hover band / crosshair */}
            {activeIndex !== null && (
              <>
                {spec.type === 'bar' ? (
                  <rect
                    x={PAD_LEFT + slotWidth * activeIndex + 2}
                    y={PAD_TOP}
                    width={Math.max(4, slotWidth - 4)}
                    height={PLOT_H}
                    rx={4}
                    fill="var(--acf-w57-hover-band)"
                  />
                ) : (
                  <line
                    x1={getSlotCenterX(activeIndex)}
                    y1={PAD_TOP}
                    x2={getSlotCenterX(activeIndex)}
                    y2={PAD_TOP + PLOT_H}
                    stroke="var(--acf-w57-crosshair)"
                    strokeWidth={1.25}
                    strokeDasharray="4 3"
                  />
                )}
              </>
            )}

            {/* Bar series */}
            {spec.type === 'bar' &&
              categories.map((cat, catIdx) => {
                const seriesCount = Math.max(1, visibleSeries.length);
                const groupWidth = Math.min(slotWidth * 0.76, 56 * seriesCount);
                const barGap = seriesCount > 1 ? 3 : 0;
                const barWidth = Math.max(
                  4,
                  (groupWidth - barGap * (seriesCount - 1)) / seriesCount,
                );
                const groupStartX =
                  PAD_LEFT + slotWidth * catIdx + (slotWidth - groupWidth) / 2;
                const isActive = activeIndex === catIdx;
                const isDimmed = activeIndex !== null && activeIndex !== catIdx;

                return (
                  <g key={cat}>
                    {visibleSeries.map((entry, visIdx) => {
                      const val = entry.valueByLabel.get(cat);
                      if (val === undefined) return null;
                      const yVal = mapY(val);
                      const yTop = Math.min(yVal, baselineY);
                      const barHeight = Math.max(1.5, Math.abs(baselineY - yVal));
                      const x = groupStartX + visIdx * (barWidth + barGap);
                      return (
                        <rect
                          key={entry.originalIdx}
                          x={x}
                          y={yTop}
                          width={barWidth}
                          height={barHeight}
                          rx={Math.min(3, barWidth / 2)}
                          fill={entry.color}
                          className="acf-w57-chart-bar"
                          data-active={isActive ? 'true' : 'false'}
                          data-dimmed={isDimmed ? 'true' : 'false'}
                        />
                      );
                    })}
                  </g>
                );
              })}

            {/* Area & Line series */}
            {(spec.type === 'line' || spec.type === 'area') &&
              visibleSeries.map((entry) => {
                const coords: Array<{ x: number; y: number; catIdx: number; value: number }> = [];
                categories.forEach((cat, catIdx) => {
                  const val = entry.valueByLabel.get(cat);
                  if (val !== undefined) {
                    coords.push({
                      x: getSlotCenterX(catIdx),
                      y: mapY(val),
                      catIdx,
                      value: val,
                    });
                  }
                });
                if (coords.length === 0) return null;

                const linePath = coords
                  .map((pt, idx) => `${idx === 0 ? 'M' : 'L'} ${pt.x.toFixed(2)} ${pt.y.toFixed(2)}`)
                  .join(' ');

                const areaPath =
                  spec.type === 'area' && coords.length >= 2
                    ? `${linePath} L ${coords[coords.length - 1].x.toFixed(2)} ${baselineY.toFixed(2)} L ${coords[0].x.toFixed(2)} ${baselineY.toFixed(2)} Z`
                    : null;

                return (
                  <g key={entry.originalIdx}>
                    {areaPath && (
                      <path
                        d={areaPath}
                        fill={`url(#acf-w57-area-${uid}-${entry.originalIdx})`}
                      />
                    )}
                    <path
                      d={linePath}
                      fill="none"
                      stroke={entry.color}
                      strokeWidth={2.25}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                    {coords.map((pt) => {
                      const isActive = activeIndex === pt.catIdx;
                      return (
                        <circle
                          key={pt.catIdx}
                          cx={pt.x}
                          cy={pt.y}
                          r={isActive ? 4.5 : 3.2}
                          fill={isActive ? 'var(--acf-color-surface)' : entry.color}
                          stroke={entry.color}
                          strokeWidth={isActive ? 2.25 : 1.5}
                          className="acf-w57-chart-dot"
                          data-active={isActive ? 'true' : 'false'}
                        />
                      );
                    })}
                  </g>
                );
              })}

            {/* X-axis category labels */}
            {categories.map((cat, idx) => {
              const showLabel =
                idx % xLabelStep === 0 || idx === categories.length - 1;
              if (!showLabel) return null;
              const x = getSlotCenterX(idx);
              const truncated = cat.length > 14 ? `${cat.slice(0, 13)}…` : cat;
              return (
                <text
                  key={cat}
                  x={x}
                  y={PAD_TOP + PLOT_H + 18}
                  textAnchor="middle"
                  className="acf-w57-chart-axis-text"
                >
                  {truncated}
                </text>
              );
            })}

            {/* Optional X axis title */}
            {spec.xLabel && (
              <text
                x={PAD_LEFT + PLOT_W / 2}
                y={SVG_HEIGHT - 8}
                textAnchor="middle"
                className="acf-w57-chart-axis-title"
              >
                {spec.xLabel}
              </text>
            )}

            {/* Keyboard-focusable & hoverable interactive hit targets */}
            {categories.map((cat, idx) => {
              const cx = getSlotCenterX(idx);
              const hitX =
                spec.type === 'bar' || catCount === 1
                  ? PAD_LEFT + slotWidth * idx
                  : Math.max(PAD_LEFT, cx - slotWidth / 2);
              const hitW =
                spec.type === 'bar' || catCount === 1
                  ? slotWidth
                  : Math.min(slotWidth, SVG_WIDTH - PAD_RIGHT - hitX);

              const ariaSummary = visibleSeries
                .map((entry) => {
                  const val = entry.valueByLabel.get(cat);
                  return `${entry.series.name} ${val === undefined ? '—' : formatNumericValue(val)}`;
                })
                .join(', ');

              return (
                <g
                  key={`hit-${cat}`}
                  ref={(el) => {
                    hitboxRefs.current[idx] = el;
                  }}
                  tabIndex={0}
                  role="button"
                  aria-label={copy.pointAria(cat, ariaSummary)}
                  className="acf-w57-chart-hitbox"
                  data-testid={`inline-chart-point-${idx}`}
                  onMouseEnter={() => setActiveIndex(idx)}
                  onFocus={() => setActiveIndex(idx)}
                  onClick={() => setActiveIndex((prev) => (prev === idx ? null : idx))}
                  onKeyDown={(e) => handleSlotKeyDown(idx, e)}
                >
                  <rect
                    x={hitX}
                    y={PAD_TOP}
                    width={Math.max(12, hitW)}
                    height={PLOT_H}
                    fill="transparent"
                  />
                  <rect
                    x={hitX + 1}
                    y={PAD_TOP + 1}
                    width={Math.max(10, hitW - 2)}
                    height={PLOT_H - 2}
                    rx={4}
                    className="acf-w57-chart-focus-ring"
                  />
                </g>
              );
            })}
          </svg>

          {/* Interactive hover/focus tooltip */}
          {activeCategory !== null && (
            <div
              className={`acf-w57-chart-tooltip ${
                tooltipAlignRight
                  ? 'acf-w57-chart-tooltip--right'
                  : 'acf-w57-chart-tooltip--left'
              }`}
              role="tooltip"
              data-testid="inline-chart-tooltip"
            >
              <div className="acf-w57-chart-tooltip-label">{activeCategory}</div>
              {visibleSeries.map((entry) => {
                const val = entry.valueByLabel.get(activeCategory);
                return (
                  <div
                    key={entry.originalIdx}
                    className="acf-w57-chart-tooltip-row"
                  >
                    <span className="acf-w57-chart-tooltip-name">
                      <span
                        className="acf-w57-swatch"
                        style={{ backgroundColor: entry.color }}
                      />
                      <span>{entry.series.name}</span>
                    </span>
                    <span className="acf-w57-chart-tooltip-val">
                      {val === undefined ? '—' : formatNumericValue(val)}
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Interactive series legend */}
      {mode === 'chart' && spec.series.length > 0 && (
        <div
          className="acf-w57-chart-legend"
          role="group"
          data-testid="inline-chart-legend"
        >
          {spec.series.map((s, idx) => {
            const visible = !hiddenSeries.has(idx);
            const color = SERIES_VAR_COLORS[idx % SERIES_VAR_COLORS.length];
            return (
              <button
                key={`${s.name}-${idx}`}
                type="button"
                className="acf-w57-legend-pill"
                aria-pressed={visible}
                aria-label={copy.seriesToggleAria(s.name, visible)}
                data-testid={`inline-chart-legend-${idx}`}
                onClick={() => toggleSeries(idx)}
              >
                <span className="acf-w57-swatch" style={{ backgroundColor: color }} />
                <span>{s.name}</span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
