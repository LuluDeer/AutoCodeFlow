import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { ConfigProvider } from 'antd';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLanguage } from '../../i18n';
import {
  ToolCallRichCard,
  detectToolOutput,
  parseAnsiSegments,
  parseDelimitedTable,
  parseHttpResponse,
  parseUnifiedDiff,
  stripAnsiAndControl,
} from './ToolCallRichCard';
import {
  useViewportAutoScroll,
  computeDistanceFromBottom,
  isWithinBottomThreshold,
} from './useViewportAutoScroll';
import {
  AttachmentWeightChip,
  estimateAttachmentTokens,
  formatCompactTokens,
  resolveAttachmentWeightTier,
} from './AttachmentWeightChip';
import {
  TurnTimingAndStoppedFooter,
  deriveTurnThroughput,
  formatDurationMetric,
  formatThroughputMetric,
} from './TurnTimingAndStoppedFooter';

function wrap(ui: React.ReactElement) {
  return <ConfigProvider>{ui}</ConfigProvider>;
}

function setScrollMetrics(
  el: HTMLElement,
  metrics: { scrollHeight: number; clientHeight: number; scrollTop: number },
) {
  Object.defineProperty(el, 'scrollHeight', {
    value: metrics.scrollHeight,
    configurable: true,
  });
  Object.defineProperty(el, 'clientHeight', {
    value: metrics.clientHeight,
    configurable: true,
  });
  el.scrollTop = metrics.scrollTop;
}

describe('Wave 55 FE-8 — Workbench Streaming & Tool-Call Rich UX Primitives', () => {
  const realClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');

  beforeAll(() => {
    if (typeof globalThis.ResizeObserver === 'undefined') {
      globalThis.ResizeObserver = class ResizeObserver {
        observe() {}
        unobserve() {}
        disconnect() {}
      };
    }
  });

  beforeEach(async () => {
    await setLanguage('en');
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    if (realClipboard) {
      Object.defineProperty(navigator, 'clipboard', realClipboard);
    }
  });

  // ── 1. ToolCallRichCard: ANSI Shell Output ─────────────────────────────────
  describe('ToolCallRichCard — ANSI Shell Output', () => {
    it('maps standard/bright SGR codes to semantic classes and strips unsafe escapes & Bidi chars', () => {
      const malicious =
        '\u001b]52;c;cHduZWQ=\u0007' + // OSC 52 clipboard injection (must be stripped)
        '\u001b]8;;https://evil.example\u001b\\link\u001b]8;;\u001b\\' + // OSC 8 hyperlink (stripped, visible text preserved)
        '\u001b[2J\u001b[1;1H' + // cursor/clear CSI (must be stripped)
        '\u001b[1;32mPASS\u001b[0m ' +
        '\u001b[91;43mWARN\u001b[0m ' +
        '\u001b[38;5;4mBLUE\u001b[38;2;10;20;30mPLAIN\u001b[0m ' +
        '\u202E<script>alert(1)</script>';

      const segments = parseAnsiSegments(malicious);
      const plain = stripAnsiAndControl(malicious);

      expect(plain).not.toContain('cHduZWQ');
      expect(plain).not.toContain('evil.example');
      expect(plain).not.toContain('\u001b');
      expect(plain).not.toContain('\u202E');
      expect(plain).toContain('PASS');
      expect(plain).toContain('WARN');
      expect(plain).toContain('<script>alert(1)</script>');

      const passSeg = segments.find((s) => s.text === 'PASS');
      expect(passSeg?.classes).toContain('wb-sp-ansi-bold');
      expect(passSeg?.classes).toContain('wb-sp-ansi-fg-green');

      const warnSeg = segments.find((s) => s.text === 'WARN');
      expect(warnSeg?.classes).toContain('wb-sp-ansi-fg-bright-red');
      expect(warnSeg?.classes).toContain('wb-sp-ansi-bg-yellow');

      const blueSeg = segments.find((s) => s.text.includes('BLUE'));
      expect(blueSeg?.classes).toContain('wb-sp-ansi-fg-blue');
    });

    it('renders ANSI shell output with exit code badge, command preview, and honest copy buttons', async () => {
      const writeText = vi.fn().mockResolvedValue(undefined);
      Object.defineProperty(navigator, 'clipboard', {
        value: { writeText },
        configurable: true,
      });

      const { container } = render(
        wrap(
          <ToolCallRichCard
            toolName="shell.exec"
            argsPreview={JSON.stringify({ command: 'npm test -- --run' })}
            output={{
              stdout: '\u001b[32m✓ 12 passed\u001b[0m\n<img src=x onerror=alert(1)>',
              stderr: '\u001b[31m1 warning\u001b[0m',
              exitCode: 0,
            }}
          />,
        ),
      );

      const card = screen.getByTestId('tool-call-rich-card');
      expect(card.getAttribute('data-output-kind')).toBe('ansi-shell');
      expect(screen.getByTestId('tool-call-rich-card-command').textContent).toContain(
        '$ npm test -- --run',
      );

      const exitBadge = screen.getByTestId('tool-call-rich-card-exit-code');
      expect(exitBadge.textContent).toBe('exit 0');
      expect(exitBadge.className).toContain('wb-sp-pill--success');

      // Zero raw HTML execution — <img> tag stays escaped text
      expect(container.querySelector('img')).toBeNull();
      expect(container.querySelector('.wb-sp-ansi-fg-green')?.textContent).toBe('✓ 12 passed');
      expect(container.querySelector('.wb-sp-ansi-fg-red')?.textContent).toBe('1 warning');

      // Copy command
      fireEvent.click(screen.getByTestId('tool-call-rich-card-copy-command'));
      await waitFor(() => expect(writeText).toHaveBeenCalledWith('npm test -- --run'));

      // Copy ANSI-stripped output
      fireEvent.click(screen.getByTestId('tool-call-rich-card-copy-output'));
      await waitFor(() =>
        expect(writeText).toHaveBeenCalledWith(
          '✓ 12 passed\n<img src=x onerror=alert(1)>\n1 warning',
        ),
      );
    });

    it('highlights non-zero exit code with danger tone and reports clipboard failure honestly', async () => {
      Object.defineProperty(navigator, 'clipboard', {
        value: { writeText: vi.fn().mockRejectedValue(new Error('denied')) },
        configurable: true,
      });

      render(
        wrap(
          <ToolCallRichCard
            toolName="shell.exec"
            command="pytest -q"
            exitCode={1}
            output={'\u001b[31mFAILED tests/test_auth.py\u001b[0m'}
          />,
        ),
      );

      const exitBadge = screen.getByTestId('tool-call-rich-card-exit-code');
      expect(exitBadge.textContent).toBe('exit 1');
      expect(exitBadge.className).toContain('wb-sp-pill--danger');

      const copyBtn = screen.getByTestId('tool-call-rich-card-copy-output');
      fireEvent.click(copyBtn);
      await waitFor(() => expect(copyBtn.getAttribute('data-copy-state')).toBe('error'));
    });
  });

  // ── 2. ToolCallRichCard: HTTP Response ─────────────────────────────────────
  describe('ToolCallRichCard — HTTP Response', () => {
    it('renders 2xx/4xx/5xx tones, method+URL, latency, collapsible headers, and pretty JSON body', () => {
      render(
        wrap(
          <ToolCallRichCard
            toolName="http.request"
            argsPreview={JSON.stringify({
              method: 'POST',
              url: 'https://api.example.internal/v1/deploy',
            })}
            output={{
              status: 201,
              statusText: 'Created',
              latencyMs: 142,
              headers: {
                'content-type': 'application/json',
                'x-request-id': 'req_abc123',
              },
              body: '{"ok":true,"deploymentId":"dep_42"}',
            }}
          />,
        ),
      );

      const card = screen.getByTestId('tool-call-rich-card');
      expect(card.getAttribute('data-output-kind')).toBe('http-response');
      expect(card.getAttribute('data-http-tone')).toBe('success');

      expect(screen.getByTestId('tool-call-rich-card-http-status').textContent).toBe('201 Created');
      expect(screen.getByTestId('tool-call-rich-card-http-method').textContent).toBe('POST');
      expect(screen.getByTestId('tool-call-rich-card-http-url').textContent).toBe(
        'https://api.example.internal/v1/deploy',
      );
      expect(screen.getByTestId('tool-call-rich-card-http-latency').textContent).toBe('142ms');

      // Headers collapsed initially, expandable on click
      const headersToggle = screen.getByTestId('tool-call-rich-card-http-headers-toggle');
      expect(headersToggle.getAttribute('aria-expanded')).toBe('false');
      expect(screen.queryByTestId('tool-call-rich-card-http-headers-table')).toBeNull();

      fireEvent.click(headersToggle);
      expect(headersToggle.getAttribute('aria-expanded')).toBe('true');
      const headersTable = screen.getByTestId('tool-call-rich-card-http-headers-table');
      expect(headersTable.textContent).toContain('x-request-id');
      expect(headersTable.textContent).toContain('req_abc123');

      // Pretty-printed JSON body with syntax spans
      const bodyEl = screen.getByTestId('tool-call-rich-card-http-body');
      expect(bodyEl.textContent).toContain('"deploymentId": "dep_42"');
      expect(bodyEl.querySelector('.wb-sp-json-key')).not.toBeNull();
      expect(bodyEl.querySelector('.wb-sp-json-boolean')?.textContent).toBe('true');
    });

    it('detects raw HTTP wire responses with 4xx warning and 5xx danger badges', () => {
      const raw404 =
        'GET /api/v1/items/999\r\nHTTP/1.1 404 Not Found\r\nContent-Type: application/json\r\n\r\n{"error":"missing"}';
      const parsed = parseHttpResponse(raw404);
      expect(parsed?.status).toBe(404);
      expect(parsed?.method).toBe('GET');
      expect(parsed?.headers).toEqual([['Content-Type', 'application/json']]);

      const { rerender } = render(wrap(<ToolCallRichCard output={raw404} />));
      expect(screen.getByTestId('tool-call-rich-card').getAttribute('data-http-tone')).toBe(
        'warning',
      );
      expect(screen.getByTestId('tool-call-rich-card-http-status').className).toContain(
        'wb-sp-pill--warning',
      );

      rerender(
        wrap(
          <ToolCallRichCard
            output={{ status: 503, headers: { 'retry-after': '30' }, body: 'Upstream unavailable' }}
          />,
        ),
      );
      expect(screen.getByTestId('tool-call-rich-card').getAttribute('data-http-tone')).toBe(
        'danger',
      );
      expect(screen.getByTestId('tool-call-rich-card-http-status').className).toContain(
        'wb-sp-pill--danger',
      );
    });
  });

  // ── 3. ToolCallRichCard: Unified Diff ──────────────────────────────────────
  describe('ToolCallRichCard — Unified Diff', () => {
    const sampleDiff = [
      'diff --git a/src/auth.ts b/src/auth.ts',
      '--- a/src/auth.ts',
      '+++ b/src/auth.ts',
      '@@ -10,4 +10,5 @@ export function verifyToken(token: string) {',
      '   if (!token) return false;',
      '-  return token.length > 8;',
      '+  if (token.length < 16) return false;',
      '+  return isSigned(token);',
      ' }',
    ].join('\n');

    it('parses hunks, tracks old/new line numbers, and renders added/removed counters', () => {
      const parsed = parseUnifiedDiff(sampleDiff);
      expect(parsed?.added).toBe(2);
      expect(parsed?.removed).toBe(1);
      expect(parsed?.files).toEqual(['src/auth.ts']);

      const { container } = render(wrap(<ToolCallRichCard output={sampleDiff} />));
      const card = screen.getByTestId('tool-call-rich-card');
      expect(card.getAttribute('data-output-kind')).toBe('unified-diff');
      expect(screen.getByTestId('tool-call-rich-card-diff-added').textContent).toBe('+2');
      expect(screen.getByTestId('tool-call-rich-card-diff-removed').textContent).toBe('-1');

      expect(container.querySelectorAll('tr[data-diff-kind="add"]').length).toBe(2);
      expect(container.querySelectorAll('tr[data-diff-kind="del"]').length).toBe(1);
      expect(container.querySelectorAll('tr[data-diff-kind="hunk"]').length).toBe(1);
    });
  });

  // ── 4. ToolCallRichCard: CSV / TSV Tabular Data ────────────────────────────
  describe('ToolCallRichCard — CSV / TSV Tabular Data', () => {
    it('parses RFC-4180 CSV with quoted commas/quotes and caps rendered rows at 50', () => {
      const header = 'id,name,region,latency_ms';
      const rows = Array.from({ length: 65 }, (_, i) =>
        i === 0
          ? `1,"Alpha, ""Primary""",us-east-1,42`
          : `${i + 1},Service-${i + 1},eu-west-1,${100 + i}`,
      );
      const csv = [header, ...rows].join('\n');

      const parsed = parseDelimitedTable(csv);
      expect(parsed?.format).toBe('CSV');
      expect(parsed?.columnCount).toBe(4);
      expect(parsed?.totalRows).toBe(65);
      expect(parsed?.rows[0][1]).toBe('Alpha, "Primary"');

      render(wrap(<ToolCallRichCard output={csv} />));
      const card = screen.getByTestId('tool-call-rich-card');
      expect(card.getAttribute('data-output-kind')).toBe('csv-table');
      expect(screen.getByTestId('tool-call-rich-card-table-summary').textContent).toBe(
        '4 cols · 65 rows',
      );

      const table = screen.getByTestId('tool-call-rich-card-csv-table');
      expect(table.querySelectorAll('thead th').length).toBe(4);
      expect(table.querySelectorAll('tbody tr').length).toBe(50);

      const notice = screen.getByTestId('tool-call-rich-card-csv-truncation');
      expect(notice.textContent).toBe('Showing first 50 of 65 rows');
    });

    it('detects TSV data and avoids false positives on prose with commas', () => {
      const tsv = 'env\tstatus\tcount\nprod\tok\t12\nstaging\twarn\t3';
      expect(detectToolOutput({ output: tsv }).kind).toBe('csv-table');

      const prose =
        'First, check the deployment logs.\nSecond, verify database health, latency, and error rates.';
      expect(detectToolOutput({ output: prose }).kind).toBe('plain');
    });
  });

  // ── 5. ToolCallRichCard: Fallback JSON / Plain Text ────────────────────────
  describe('ToolCallRichCard — JSON & Plain Fallback', () => {
    it('pretty-prints JSON and supports collapsible expand for large payloads', () => {
      const onToggleExpand = vi.fn();
      const bigJson = Object.fromEntries(
        Array.from({ length: 40 }, (_, idx) => [`field_${idx}`, `value_${idx}`]),
      );

      render(
        wrap(
          <ToolCallRichCard
            output={bigJson}
            collapseThresholdLines={10}
            onToggleExpand={onToggleExpand}
          />,
        ),
      );

      const card = screen.getByTestId('tool-call-rich-card');
      expect(card.getAttribute('data-output-kind')).toBe('json');

      const toggleBtn = screen.getByTestId('tool-call-rich-card-toggle-expand');
      expect(toggleBtn.getAttribute('aria-expanded')).toBe('false');
      expect(screen.getByTestId('tool-call-rich-card-fallback-body').textContent).not.toContain(
        'field_39',
      );

      fireEvent.click(toggleBtn);
      expect(onToggleExpand).toHaveBeenCalledWith(true);
      expect(toggleBtn.getAttribute('aria-expanded')).toBe('true');
      expect(screen.getByTestId('tool-call-rich-card-fallback-body').textContent).toContain(
        'field_39',
      );
    });

    it('renders calm empty output notice when payload is null or empty', () => {
      render(wrap(<ToolCallRichCard output={null} />));
      expect(screen.getByTestId('tool-call-rich-card').textContent).toBe('No output');
    });
  });

  // ── 6. useViewportAutoScroll ───────────────────────────────────────────────
  describe('useViewportAutoScroll', () => {
    function AutoScrollHarness({
      contentKey,
      resetKey = 'session-1',
      bottomThresholdPx = 32,
    }: {
      contentKey: number;
      resetKey?: string;
      bottomThresholdPx?: number;
    }) {
      const { isPinned, unreadCount, scrollToBottom, containerProps } = useViewportAutoScroll({
        contentKey,
        resetKey,
        bottomThresholdPx,
      });

      return (
        <div>
          <div
            data-testid="scroll-box"
            {...containerProps}
          >
            <div>content-{contentKey}</div>
          </div>
          <span data-testid="pinned-state">{String(isPinned)}</span>
          <span data-testid="unread-count">{unreadCount}</span>
          <button
            type="button"
            data-testid="jump-btn"
            onClick={() => scrollToBottom({ behavior: 'auto' })}
          >
            Bottom
          </button>
        </div>
      );
    }

    it('disengages immediately on first upward wheel, counts unread updates, and re-engages within threshold', () => {
      expect(computeDistanceFromBottom({ scrollHeight: 1000, clientHeight: 400, scrollTop: 580 })).toBe(20);
      expect(isWithinBottomThreshold({ scrollHeight: 1000, clientHeight: 400, scrollTop: 568 }, 32)).toBe(true);
      expect(isWithinBottomThreshold({ scrollHeight: 1000, clientHeight: 400, scrollTop: 567 }, 32)).toBe(false);

      const { rerender } = render(<AutoScrollHarness contentKey={1} />);
      const box = screen.getByTestId('scroll-box');
      setScrollMetrics(box, { scrollHeight: 1000, clientHeight: 400, scrollTop: 600 });

      expect(screen.getByTestId('pinned-state').textContent).toBe('true');
      expect(screen.getByTestId('unread-count').textContent).toBe('0');

      // Very first upward wheel immediately disengages lock
      fireEvent.wheel(box, { deltaY: -12 });
      expect(screen.getByTestId('pinned-state').textContent).toBe('false');

      // A tiny upward scroll tick still inside 32px must NOT re-pin!
      box.scrollTop = 588;
      fireEvent.scroll(box);
      expect(screen.getByTestId('pinned-state').textContent).toBe('false');

      // User scrolls further up to read older history
      box.scrollTop = 200;
      fireEvent.scroll(box);

      // Streaming content arrives while unpinned -> unreadCount increments & scrollTop is NOT hijacked
      rerender(<AutoScrollHarness contentKey={2} />);
      rerender(<AutoScrollHarness contentKey={3} />);
      expect(screen.getByTestId('unread-count').textContent).toBe('2');
      expect(box.scrollTop).toBe(200);

      // User scrolls downward back within 32px of bottom -> auto re-engages & resets unread
      box.scrollTop = 576; // distance = 24 <= 32
      fireEvent.scroll(box);
      expect(screen.getByTestId('pinned-state').textContent).toBe('true');
      expect(screen.getByTestId('unread-count').textContent).toBe('0');
    });

    it('disengages immediately on upward viewport touch drag and supports scrollToBottom() & resetKey', () => {
      const { rerender } = render(<AutoScrollHarness contentKey={1} resetKey="s-1" />);
      const box = screen.getByTestId('scroll-box');
      setScrollMetrics(box, { scrollHeight: 1200, clientHeight: 400, scrollTop: 800 });

      // Finger drags downward -> viewport scrolls upward toward history
      fireEvent.touchStart(box, { touches: [{ clientY: 200 }] });
      fireEvent.touchMove(box, { touches: [{ clientY: 212 }] });
      fireEvent.touchEnd(box);

      expect(screen.getByTestId('pinned-state').textContent).toBe('false');

      rerender(<AutoScrollHarness contentKey={2} resetKey="s-1" />);
      expect(screen.getByTestId('unread-count').textContent).toBe('1');

      // Explicit scrollToBottom re-pins and clears unreadCount
      fireEvent.click(screen.getByTestId('jump-btn'));
      expect(screen.getByTestId('pinned-state').textContent).toBe('true');
      expect(screen.getByTestId('unread-count').textContent).toBe('0');
      expect(box.scrollTop).toBe(1200);

      // Unpin again, then switch session via resetKey -> cleanly resets
      fireEvent.wheel(box, { deltaY: -30 });
      rerender(<AutoScrollHarness contentKey={3} resetKey="s-1" />);
      expect(screen.getByTestId('pinned-state').textContent).toBe('false');
      expect(screen.getByTestId('unread-count').textContent).toBe('1');

      rerender(<AutoScrollHarness contentKey={1} resetKey="s-2" />);
      expect(screen.getByTestId('pinned-state').textContent).toBe('true');
      expect(screen.getByTestId('unread-count').textContent).toBe('0');
    });
  });

  // ── 7. AttachmentWeightChip ────────────────────────────────────────────────
  describe('AttachmentWeightChip & estimateAttachmentTokens', () => {
    it('estimates token counts accurately for text, CJK, code, images, and PDFs', () => {
      expect(estimateAttachmentTokens('')).toBe(0);
      expect(estimateAttachmentTokens(0)).toBe(0);
      expect(estimateAttachmentTokens(-100)).toBe(0);

      // Plain English text (~4 chars/tok)
      expect(estimateAttachmentTokens('a'.repeat(400), 'text/plain')).toBe(100);
      // Code/SQL text (~3.2 chars/tok)
      expect(estimateAttachmentTokens('SELECT * FROM users;'.repeat(16), 'application/sql')).toBe(100);
      // CJK text (~1.2 chars/tok)
      expect(estimateAttachmentTokens('测'.repeat(120), 'text/plain')).toBe(100);
      // Image bytes are bounded to vision tile range (not raw byte/4)
      const imgTokens = estimateAttachmentTokens(2 * 1024 * 1024, 'image/png');
      expect(imgTokens).toBeGreaterThanOrEqual(256);
      expect(imgTokens).toBeLessThanOrEqual(4096);
      // PDF compression ratio
      expect(estimateAttachmentTokens(9_000, 'application/pdf')).toBe(1000);

      expect(formatCompactTokens(4200)).toBe('~4.2k tok');
      expect(formatCompactTokens(420)).toBe('~420 tok');
      expect(formatCompactTokens(0)).toBe('0 tok');

      expect(resolveAttachmentWeightTier(1_200)).toBe('ok');
      expect(resolveAttachmentWeightTier(5_000)).toBe('warn');
      expect(resolveAttachmentWeightTier(20_000)).toBe('heavy');
      expect(resolveAttachmentWeightTier(3_000, { contextBudgetTokens: 10_000 })).toBe('heavy');
    });

    it('renders weight chip with tier classes, warning tooltip, and remove callback', () => {
      const onRemove = vi.fn();
      const { rerender } = render(
        wrap(
          <AttachmentWeightChip
            name="schema.sql"
            estimatedTokens={4200}
            contextBudgetTokens={32_000}
            onRemove={onRemove}
          />,
        ),
      );

      const chip = screen.getByTestId('attachment-weight-chip');
      expect(chip.textContent).toContain('schema.sql');
      expect(screen.getByTestId('attachment-weight-chip-weight').textContent).toBe('~4.2k tok');
      expect(chip.getAttribute('data-weight-tier')).toBe('warn');
      expect(chip.className).toContain('wb-sp-attach-chip--tier-warn');
      expect(chip.getAttribute('data-warning-tooltip')).toContain('4,200');

      const removeBtn = screen.getByTestId('attachment-weight-chip-remove');
      expect(removeBtn.getAttribute('aria-label')).toBe('Remove attachment schema.sql');
      fireEvent.click(removeBtn);
      expect(onRemove).toHaveBeenCalledTimes(1);

      // Heavy tier
      rerender(
        wrap(
          <AttachmentWeightChip
            name="dump.sql"
            bytesOrText={80_000}
            mimeType="application/sql"
            contextBudgetTokens={32_000}
          />,
        ),
      );
      const heavyChip = screen.getByTestId('attachment-weight-chip');
      expect(heavyChip.getAttribute('data-weight-tier')).toBe('heavy');
      expect(heavyChip.className).toContain('wb-sp-attach-chip--tier-heavy');
      expect(heavyChip.getAttribute('data-warning-tooltip')).toContain('exceeds');
    });
  });

  // ── 8. TurnTimingAndStoppedFooter ──────────────────────────────────────────
  describe('TurnTimingAndStoppedFooter', () => {
    it('renders telemetry metrics (TTFT, throughput, duration, token count) and derives throughput', () => {
      expect(formatDurationMetric(420)).toBe('420ms');
      expect(formatDurationMetric(2400)).toBe('2.4s');
      expect(formatDurationMetric(65_000)).toBe('1m 05s');
      expect(formatThroughputMetric(68.4)).toBe('68 tok/s');
      expect(formatThroughputMetric(4.52)).toBe('4.5 tok/s');
      expect(
        Math.round(
          deriveTurnThroughput({
            outputTokens: 200,
            totalDurationMs: 2500,
            ttftMs: 500,
          }) ?? 0,
        ),
      ).toBe(100);

      render(
        wrap(
          <TurnTimingAndStoppedFooter
            ttftMs={420}
            tokensPerSecond={68}
            totalDurationMs={2400}
            tokenCount={1240}
            stopReason="completed"
          />,
        ),
      );

      expect(screen.getByTestId('turn-timing-stopped-footer-ttft').textContent).toContain('420ms');
      expect(screen.getByTestId('turn-timing-stopped-footer-throughput').textContent).toContain(
        '68 tok/s',
      );
      expect(screen.getByTestId('turn-timing-stopped-footer-duration').textContent).toContain(
        '2.4s',
      );
      expect(screen.getByTestId('turn-timing-stopped-footer-tokens').textContent).toContain(
        '1,240 tok',
      );
      // Completed turns do NOT show stopped bar
      expect(screen.queryByTestId('turn-timing-stopped-footer-stopped-bar')).toBeNull();
    });

    it('renders explicit paused/stopped bar with Continue and Discard actions for actionable stop reasons', () => {
      const onContinue = vi.fn();
      const onDiscard = vi.fn();

      const { rerender } = render(
        wrap(
          <TurnTimingAndStoppedFooter
            ttftMs={310}
            stopReason="user_cancelled"
            onContinue={onContinue}
            onDiscard={onDiscard}
          />,
        ),
      );

      const bar = screen.getByTestId('turn-timing-stopped-footer-stopped-bar');
      expect(bar.getAttribute('data-stop-reason')).toBe('user_cancelled');
      expect(bar.textContent).toContain('Generation paused by user');

      const continueBtn = screen.getByTestId('turn-stopped-continue');
      const discardBtn = screen.getByTestId('turn-stopped-discard');
      expect(continueBtn.textContent).toBe('Continue →');
      expect(discardBtn.textContent).toBe('Discard');

      fireEvent.click(continueBtn);
      fireEvent.click(discardBtn);
      expect(onContinue).toHaveBeenCalledTimes(1);
      expect(onDiscard).toHaveBeenCalledTimes(1);

      rerender(
        wrap(
          <TurnTimingAndStoppedFooter
            stopReason="max_tokens"
            onContinue={onContinue}
            onDiscard={onDiscard}
          />,
        ),
      );
      expect(screen.getByTestId('turn-timing-stopped-footer-stopped-bar').textContent).toContain(
        'max token limit',
      );

      rerender(
        wrap(
          <TurnTimingAndStoppedFooter
            stopReason="timeout"
            onContinue={onContinue}
            onDiscard={onDiscard}
          />,
        ),
      );
      expect(screen.getByTestId('turn-timing-stopped-footer-stopped-bar').textContent).toContain(
        'timed out',
      );
    });

    it('returns null when neither telemetry nor actionable stop reason is provided', () => {
      const { container } = render(wrap(<TurnTimingAndStoppedFooter />));
      expect(container.firstChild).toBeNull();
    });

    it('supports Chinese locale copy cleanly', async () => {
      await act(async () => {
        await setLanguage('zh');
      });

      render(
        wrap(
          <TurnTimingAndStoppedFooter
            ttftMs={380}
            stopReason="max_tokens"
            onContinue={vi.fn()}
            onDiscard={vi.fn()}
          />,
        ),
      );

      expect(screen.getByTestId('turn-stopped-continue').textContent).toBe('继续生成 →');
      expect(screen.getByTestId('turn-stopped-discard').textContent).toBe('丢弃');
    });
  });

  // ── 9. Static CSS & Safety Guardrails ──────────────────────────────────────
  describe('Design System & Safety Guardrails', () => {
    it('CSS obeys transition-property-guard, dark-mode tokens, and prefers-reduced-motion', () => {
      const rawCss = readFileSync(resolve(__dirname, 'workbench-streaming-power.css'), 'utf-8');
      const css = rawCss.replace(/\/\*[\s\S]*?\*\//g, '');
      expect(css).not.toMatch(/transition\s*:\s*all\b/i);
      expect(css).not.toMatch(/transition-property\s*:\s*all\b/i);
      expect(css).toContain("[data-theme='dark']");
      expect(css).toContain('@media (prefers-reduced-motion: reduce)');
      expect(css).toContain('--acf-');
    });

    it('TS/TSX primitives never use raw HTML injection or bare toLocaleString', () => {
      const files = [
        'ToolCallRichCard.tsx',
        'useViewportAutoScroll.ts',
        'AttachmentWeightChip.tsx',
        'TurnTimingAndStoppedFooter.tsx',
      ];
      for (const file of files) {
        const rawSrc = readFileSync(resolve(__dirname, file), 'utf-8');
        const src = rawSrc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
        expect(src, `${file} must not use dangerouslySetInnerHTML`).not.toContain(
          'dangerouslySetInnerHTML',
        );
        expect(src, `${file} must not call toLocaleString/toLocaleDateString`).not.toMatch(
          /toLocale(String|DateString)\(/,
        );
      }
    });
  });
});
