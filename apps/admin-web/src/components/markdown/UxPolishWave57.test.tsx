// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { setLanguage } from '../../i18n';
import * as clipboard from '../../utils/clipboard';
import { message as toastMessage } from '../../utils/toast';
import InlineChartCard, {
  MAX_INLINE_CHART_POINTS,
  chartSpecToCsv,
  isChartBlock,
  parseInlineChartSpec,
} from './InlineChartCard';
import UsageActivityHeatmap, {
  buildHeatmapGrid,
  type DailyUsagePoint,
} from '../../pages/cost-attribution/UsageActivityHeatmap';
import ModelPresetVersionDiffCard, {
  computePresetVersionDiff,
  type DiffablePresetSnapshot,
} from '../../pages/model-presets/ModelPresetVersionDiffCard';

beforeEach(async () => {
  vi.restoreAllMocks();
  vi.spyOn(clipboard, 'copyText').mockResolvedValue(true);
  vi.spyOn(toastMessage, 'success').mockImplementation(() => (() => {}) as never);
  vi.spyOn(toastMessage, 'error').mockImplementation(() => (() => {}) as never);
  await setLanguage('en');
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/* ============================================================================
 * 1. InlineChartCard — Pure Parser, CSV Serializer & Zero-Dep SVG Component
 * ============================================================================ */

describe('InlineChartCard — parseInlineChartSpec & chartSpecToCsv', () => {
  it('recognizes chart and acf-chart code block language tags', () => {
    expect(isChartBlock('chart')).toBe(true);
    expect(isChartBlock('acf-chart')).toBe(true);
    expect(isChartBlock('  ACF-CHART ')).toBe(true);
    expect(isChartBlock('json')).toBe(false);
    expect(isChartBlock('mermaid')).toBe(false);
  });

  it('validates bar, line, and area chart specs cleanly', () => {
    for (const type of ['bar', 'line', 'area'] as const) {
      const res = parseInlineChartSpec(
        JSON.stringify({
          type,
          title: 'Latency Overview',
          xLabel: 'Day',
          yLabel: 'ms',
          series: [
            {
              name: 'P50',
              data: [
                { label: 'Mon', value: 120 },
                { label: 'Tue', value: -15.5 },
              ],
            },
            {
              name: 'P95',
              data: [
                { label: 'Mon', value: 340 },
                { label: 'Tue', value: 290 },
              ],
            },
          ],
        }),
      );
      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.spec.type).toBe(type);
        expect(res.spec.title).toBe('Latency Overview');
        expect(res.categories).toEqual(['Mon', 'Tue']);
        expect(res.totalPoints).toBe(4);
      }
    }
  });

  it('rejects malformed JSON, invalid types, non-finite numbers, and >100 points', () => {
    const malformed = parseInlineChartSpec('{ bad json');
    expect(malformed.ok).toBe(false);
    if (!malformed.ok) expect(malformed.code).toBe('INVALID_JSON');

    const badType = parseInlineChartSpec(
      JSON.stringify({
        type: 'pie',
        series: [{ name: 'A', data: [{ label: 'x', value: 1 }] }],
      }),
    );
    expect(badType.ok).toBe(false);
    if (!badType.ok) expect(badType.code).toBe('INVALID_SCHEMA');

    const nonFinite = parseInlineChartSpec(
      JSON.stringify({
        type: 'bar',
        series: [{ name: 'A', data: [{ label: 'x', value: '42' }] }],
      }),
    );
    expect(nonFinite.ok).toBe(false);
    if (!nonFinite.ok) expect(nonFinite.code).toBe('INVALID_VALUE');

    // Exactly 100 points succeeds
    const hundred = parseInlineChartSpec(
      JSON.stringify({
        type: 'line',
        series: [
          {
            name: 'Load',
            data: Array.from({ length: MAX_INLINE_CHART_POINTS }, (_, i) => ({
              label: `D${i + 1}`,
              value: i,
            })),
          },
        ],
      }),
    );
    expect(hundred.ok).toBe(true);

    // 101 points fails with TOO_MANY_POINTS
    const tooMany = parseInlineChartSpec(
      JSON.stringify({
        type: 'line',
        series: [
          {
            name: 'Load',
            data: Array.from({ length: MAX_INLINE_CHART_POINTS + 1 }, (_, i) => ({
              label: `D${i + 1}`,
              value: i,
            })),
          },
        ],
      }),
    );
    expect(tooMany.ok).toBe(false);
    if (!tooMany.ok) expect(tooMany.code).toBe('TOO_MANY_POINTS');
  });

  it('rejects prototype-pollution keys safely without polluting Object.prototype', () => {
    const payload =
      '{"__proto__":{"acfPolluted":true},"type":"bar","series":[{"name":"S","data":[{"label":"A","value":1}]}]}';
    const res = parseInlineChartSpec(payload);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe('UNSAFE_KEY');
    expect(({} as Record<string, unknown>).acfPolluted).toBeUndefined();

    const nestedCtor =
      '{"type":"line","series":[{"name":"S","data":[{"label":"A","value":1,"constructor":{"prototype":{"x":1}}}]}]}';
    const res2 = parseInlineChartSpec(nestedCtor);
    expect(res2.ok).toBe(false);
    if (!res2.ok) expect(res2.code).toBe('UNSAFE_KEY');
  });

  it('serializes multi-series specs to RFC 4180 CSV with proper escaping', () => {
    const parsed = parseInlineChartSpec(
      JSON.stringify({
        type: 'bar',
        xLabel: 'Month',
        series: [
          {
            name: 'Spend, USD',
            data: [
              { label: 'Jan "26"', value: 120.5 },
              { label: 'Feb', value: 180 },
            ],
          },
          {
            name: 'Budget',
            data: [{ label: 'Jan "26"', value: 200 }],
          },
        ],
      }),
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(chartSpecToCsv(parsed.spec)).toBe(
      ['Month,"Spend, USD",Budget', '"Jan ""26""",120.5,200', 'Feb,180,'].join('\n'),
    );
  });
});

describe('InlineChartCard — SVG rendering, tooltips, legend & Copy CSV', () => {
  const sampleJson = JSON.stringify({
    type: 'area',
    title: 'Weekly Token Throughput',
    xLabel: 'Week',
    yLabel: 'Tokens',
    series: [
      {
        name: 'Prompt',
        data: [
          { label: 'W1', value: 1200 },
          { label: 'W2', value: 2400 },
          { label: 'W3', value: 1900 },
        ],
      },
      {
        name: 'Completion',
        data: [
          { label: 'W1', value: 450 },
          { label: 'W2', value: 890 },
          { label: 'W3', value: 720 },
        ],
      },
    ],
  });

  it('renders responsive SVG, shows hover/focus tooltip, navigates with arrow keys, and copies CSV', async () => {
    render(<InlineChartCard text={sampleJson} lang="acf-chart" />);

    expect(screen.getByTestId('inline-chart-card').getAttribute('data-chart-type')).toBe('area');
    expect(screen.getByTestId('inline-chart-svg')).toBeTruthy();

    // Focus point 0 -> tooltip appears with W1 values
    const pt0 = screen.getByTestId('inline-chart-point-0');
    fireEvent.focus(pt0);
    const tooltip = screen.getByTestId('inline-chart-tooltip');
    expect(tooltip.textContent).toContain('W1');
    expect(tooltip.textContent).toContain('1,200');
    expect(tooltip.textContent).toContain('450');

    // ArrowRight moves tooltip to W2
    fireEvent.keyDown(pt0, { key: 'ArrowRight' });
    expect(screen.getByTestId('inline-chart-tooltip').textContent).toContain('W2');
    expect(screen.getByTestId('inline-chart-tooltip').textContent).toContain('2,400');

    // Toggle series visibility via legend pill
    const legend1 = screen.getByTestId('inline-chart-legend-1');
    expect(legend1.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(legend1);
    expect(legend1.getAttribute('aria-pressed')).toBe('false');
    expect(screen.getByTestId('inline-chart-tooltip').textContent).not.toContain('Completion');

    // Copy CSV button calls copyText with valid CSV
    fireEvent.click(screen.getByTestId('inline-chart-copy-csv'));
    await waitFor(() => {
      expect(clipboard.copyText).toHaveBeenCalledWith(
        ['Week,Prompt,Completion', 'W1,1200,450', 'W2,2400,890', 'W3,1900,720'].join('\n'),
      );
    });
    await waitFor(() => {
      expect(screen.getByTestId('inline-chart-copy-csv').getAttribute('data-copied')).toBe('true');
    });
  });

  it('renders graceful error fallback for invalid JSON and allows viewing raw source', () => {
    render(<InlineChartCard text="{ invalid chart json" lang="chart" />);
    const errCard = screen.getByTestId('inline-chart-error');
    expect(errCard.getAttribute('role')).toBe('alert');
    expect(errCard.getAttribute('data-error-code')).toBe('INVALID_JSON');

    expect(screen.queryByTestId('inline-chart-error-source')).toBeNull();
    fireEvent.click(screen.getByTestId('inline-chart-toggle-raw'));
    expect(screen.getByTestId('inline-chart-error-source').textContent).toContain(
      '{ invalid chart json',
    );
  });

  it('renders Chinese copy cleanly when locale is zh', () => {
    render(<InlineChartCard text={sampleJson} locale="zh" />);
    expect(screen.getByTestId('inline-chart-copy-csv').textContent).toContain('复制 CSV');
  });
});

/* ============================================================================
 * 2. UsageActivityHeatmap — 12-Week (84-Day) Utilization Heatmap
 * ============================================================================ */

describe('UsageActivityHeatmap — buildHeatmapGrid & interactive grid', () => {
  const sampleDailyPoints: DailyUsagePoint[] = [
    { date: '2026-03-01', sessions: 2, tokens: 10_000, costUsd: 0.12, topModel: 'gpt-4o-mini' },
    { date: '2026-03-10', sessions: 6, tokens: 45_000, costUsd: 0.85, topModel: 'claude-3-7-sonnet' },
    { date: '2026-03-20', sessions: 12, tokens: 120_000, costUsd: 2.4, topModel: 'claude-3-7-sonnet' },
    // Duplicate date gets aggregated cleanly
    { date: '2026-03-20', sessions: 3, tokens: 30_000, costUsd: 0.6, topModel: 'gpt-4o' },
    { date: '2026-03-24', sessions: 20, tokens: 320_000, costUsd: 6.5, topModel: 'o3-mini' },
    { date: '2026-03-25', sessions: 35, tokens: 780_000, costUsd: 15.2, topModel: 'claude-3-7-sonnet' },
  ];

  it('builds an exact 12-week / 84-day grid with 5 tiers and weekly summary stats', () => {
    const grid = buildHeatmapGrid(sampleDailyPoints, 12, {
      endDate: '2026-03-25',
      metric: 'costUsd',
    });

    expect(grid.weeks).toBe(12);
    expect(grid.columns).toHaveLength(12);
    expect(grid.cells).toHaveLength(84);
    expect(grid.summary.windowEnd).toBe('2026-03-25');
    expect(grid.summary.windowStart).toBe('2026-01-01');
    expect(grid.summary.activeDays).toBe(5);
    expect(grid.summary.currentStreakDays).toBe(2);
    expect(grid.summary.totalSessions).toBe(78);
    expect(grid.summary.totalTokens).toBe(1_305_000);
    expect(grid.summary.totalCostUsd).toBeCloseTo(25.67, 4);
    expect(grid.summary.peakDay?.date).toBe('2026-03-25');
    expect(grid.summary.peakDay?.tier).toBe(4);

    // Aggregated duplicate date
    const mar20 = grid.cells.find((c) => c.date === '2026-03-20');
    expect(mar20?.sessions).toBe(15);
    expect(mar20?.tokens).toBe(150_000);
    expect(mar20?.costUsd).toBeCloseTo(3.0, 4);
    expect(mar20?.topModel).toBe('claude-3-7-sonnet');

    // Idle day gets tier 0; all 5 tiers are valid 0..4
    const idleDay = grid.cells.find((c) => c.date === '2026-01-02');
    expect(idleDay?.tier).toBe(0);
    const tierSet = new Set(grid.cells.map((c) => c.tier));
    expect(tierSet.has(0)).toBe(true);
    expect(tierSet.has(1)).toBe(true);
    expect(tierSet.has(4)).toBe(true);
  });

  it('renders 84 keyboard-focusable cells, updates rich tooltip, and switches metrics', () => {
    const onSelectDay = vi.fn();
    render(
      <UsageActivityHeatmap
        dailyPoints={sampleDailyPoints}
        weeks={12}
        endDate="2026-03-25"
        updatedAt="2026-03-25T10:30:00Z"
        onSelectDay={onSelectDay}
      />,
    );

    const cells = screen.getAllByRole('gridcell');
    expect(cells).toHaveLength(84);
    expect(screen.getByTestId('usage-heatmap-active-days').textContent).toBe('5 / 84');
    expect(screen.getByTestId('usage-heatmap-legend')).toBeTruthy();

    // Focus peak day cell -> rich tooltip displays sessions, tokens, cost, topModel
    const peakCell = screen.getByTestId('usage-heatmap-cell-2026-03-25');
    fireEvent.focus(peakCell);
    const tooltip = screen.getByTestId('usage-heatmap-tooltip');
    expect(tooltip.textContent).toContain('2026-03-25');
    expect(tooltip.textContent).toContain('35');
    expect(tooltip.textContent).toContain('780.0k');
    expect(tooltip.textContent).toContain('$15.20');
    expect(screen.getByTestId('usage-heatmap-top-model').textContent).toBe('claude-3-7-sonnet');

    // Keyboard ArrowUp moves focus to 2026-03-24
    fireEvent.keyDown(peakCell, { key: 'ArrowUp' });
    expect(screen.getByTestId('usage-heatmap-tooltip').textContent).toContain('2026-03-24');
    expect(screen.getByTestId('usage-heatmap-top-model').textContent).toBe('o3-mini');

    // Click triggers onSelectDay
    fireEvent.click(peakCell);
    expect(onSelectDay).toHaveBeenCalledTimes(1);
    expect(onSelectDay.mock.calls[0][0].date).toBe('2026-03-25');

    // Switch metric to Sessions
    fireEvent.click(screen.getByTestId('usage-heatmap-metric-sessions'));
    expect(screen.getByTestId('usage-activity-heatmap').getAttribute('data-metric')).toBe(
      'sessions',
    );
  });
});

/* ============================================================================
 * 3. ModelPresetVersionDiffCard — Field-Level Preset Diff & Side-by-Side UI
 * ============================================================================ */

describe('ModelPresetVersionDiffCard — computePresetVersionDiff & UI', () => {
  const currentSnapshot: DiffablePresetSnapshot = {
    baseModelRef: 'openai/gpt-4o',
    systemPromptPrefix: 'You are an SRE assistant.\nAlways return JSON.',
    params: {
      temperature: 0.2,
      topP: 0.9,
      maxTokens: 4096,
      reasoningEffort: 'medium',
      lockedParams: ['temperature'],
    },
    accessGrants: {
      publicToOrg: false,
      allowRoles: ['operator', 'admin'],
      denyUserIds: ['u-9'],
    },
  };

  const candidateSnapshot: DiffablePresetSnapshot = {
    baseModelRef: 'anthropic/claude-3-7-sonnet',
    systemPromptPrefix: 'You are an SRE assistant.\nInclude root cause analysis.',
    params: {
      temperature: 0.2,
      topP: undefined, // removed
      maxTokens: 8192, // changed
      reasoningEffort: 'high', // changed
      lockedParams: ['temperature', 'maxTokens'], // changed
    },
    accessGrants: {
      publicToOrg: true, // added
      allowRoles: ['admin', 'operator'], // reordered only -> unchanged!
      allowProjectIds: ['proj-alpha'], // added
      denyUserIds: [], // removed
    },
  };

  it('computes Added, Removed, Changed, and Unchanged statuses accurately without order noise', () => {
    const diff = computePresetVersionDiff(currentSnapshot, candidateSnapshot);
    expect(diff.hasChanges).toBe(true);

    const byKey = new Map(diff.fields.map((f) => [f.key, f]));
    expect(byKey.get('baseModelRef')?.status).toBe('changed');
    expect(byKey.get('systemPromptPrefix')?.status).toBe('changed');
    expect(byKey.get('params.temperature')?.status).toBe('unchanged');
    expect(byKey.get('params.topP')?.status).toBe('removed');
    expect(byKey.get('params.maxTokens')?.status).toBe('changed');
    expect(byKey.get('params.reasoningEffort')?.status).toBe('changed');
    expect(byKey.get('params.lockedParams')?.status).toBe('changed');
    expect(byKey.get('params.lockedParams')?.addedItems).toEqual(['maxTokens']);
    expect(byKey.get('accessGrants.publicToOrg')?.status).toBe('added');
    expect(byKey.get('accessGrants.allowRoles')?.status).toBe('unchanged');
    expect(byKey.get('accessGrants.allowProjectIds')?.status).toBe('added');
    expect(byKey.get('accessGrants.denyUserIds')?.status).toBe('removed');

    expect(diff.summary.added).toBe(2);
    expect(diff.summary.removed).toBe(2);
    expect(diff.summary.changed).toBe(5);
    expect(diff.summary.unchanged).toBe(2);
  });

  it('renders side-by-side diff rows, status badges, filter toggle, and identical state', () => {
    const onRestore = vi.fn();
    const { rerender } = render(
      <ModelPresetVersionDiffCard
        current={currentSnapshot}
        candidate={candidateSnapshot}
        currentVersion={5}
        candidateVersion={3}
        candidateCreatedAt="2026-03-10T08:00:00Z"
        onRestore={onRestore}
      />,
    );

    expect(screen.getByTestId('preset-diff-versions').textContent).toContain('v5');
    expect(screen.getByTestId('preset-diff-versions').textContent).toContain('v3');
    expect(screen.getByTestId('preset-diff-count-added').textContent).toBe('+2 Added');
    expect(screen.getByTestId('preset-diff-count-changed').textContent).toBe('~5 Changed');
    expect(screen.getByTestId('preset-diff-count-removed').textContent).toBe('-2 Removed');

    // Changes-only mode hides unchanged temperature row
    expect(screen.queryByTestId('preset-diff-row-params.temperature')).toBeNull();
    expect(screen.getByTestId('preset-diff-badge-baseModelRef').textContent).toBe('Changed');
    expect(screen.getByTestId('preset-diff-badge-params.topP').textContent).toBe('Removed');
    expect(screen.getByTestId('preset-diff-badge-accessGrants.allowProjectIds').textContent).toBe(
      'Added',
    );

    // Switch to All fields -> unchanged temperature row appears
    fireEvent.click(screen.getByTestId('preset-diff-filter-all'));
    expect(screen.getByTestId('preset-diff-row-params.temperature')).toBeTruthy();

    // Restore CTA fires callback
    fireEvent.click(screen.getByTestId('preset-diff-restore-btn'));
    expect(onRestore).toHaveBeenCalledTimes(1);

    // Identical snapshots render identical notice
    rerender(
      <ModelPresetVersionDiffCard
        current={currentSnapshot}
        candidate={currentSnapshot}
        currentVersion={5}
        candidateVersion={5}
        defaultFilter="changes"
      />,
    );
    fireEvent.click(screen.getByTestId('preset-diff-filter-changes'));
    expect(screen.getByTestId('preset-diff-identical')).toBeTruthy();
  });
});

/* ============================================================================
 * 4. Wave 57 Design System & Static Guard Compliance
 * ============================================================================ */

describe('Wave 57 UX Polish — CSS & Guardrail Invariants', () => {
  it('ux-polish-wave57.css has zero transition-all declarations, defines dark theme tokens, and honors reduced motion', () => {
    const cssPath = resolve(__dirname, 'ux-polish-wave57.css');
    const css = readFileSync(cssPath, 'utf-8');
    const withoutComments = css.replace(/\/\*[\s\S]*?\*\//g, '');

    expect(withoutComments).not.toMatch(/transition\s*:\s*all\b/i);
    expect(withoutComments).not.toMatch(/transition-property\s*:\s*all\b/i);
    expect(css).toContain("html[data-theme='dark']");
    expect(css).toContain('@media (prefers-reduced-motion: reduce)');
    expect(css).toContain('--acf-color-');
  });

  it('Wave 57 components have zero bare toLocaleString/toLocaleDateString calls', () => {
    const files = [
      resolve(__dirname, 'InlineChartCard.tsx'),
      resolve(__dirname, '../../pages/cost-attribution/UsageActivityHeatmap.tsx'),
      resolve(__dirname, '../../pages/model-presets/ModelPresetVersionDiffCard.tsx'),
    ];
    for (const file of files) {
      const src = readFileSync(file, 'utf-8');
      expect(src, `${file} must not call toLocaleString/toLocaleDateString`).not.toMatch(
        /toLocale(String|DateString)\(/,
      );
    }
  });
});
