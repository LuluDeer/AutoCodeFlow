import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { ConfigProvider } from 'antd';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { parse, type Declaration } from 'postcss';
import { setLanguage } from '../../i18n';
import {
  CommandQuickSwitcherBar,
  DEFAULT_QUICK_INSERT_PILLS,
  estimateQuickRefTokens,
  formatQuickRefTokens,
  resolveQuickRefWeightTier,
  sumQuickRefTokens,
  type QuickSwitcherReferenceItem,
} from './CommandQuickSwitcherBar';
import {
  InlineMarkdownTableExport,
  extractTableDataFromElement,
  filterTableRows,
  serializeRowsToCsv,
  serializeRowsToMarkdown,
  sortTableRows,
} from './InlineMarkdownTableExport';
import {
  GlobalShortcutsCheatSheetModal,
  doesKeyCapMatchPressedTokens,
  isEditableKeyboardTarget,
  normalizeKeyboardEventToTokens,
  resolveCheatSheetSectionFromPath,
} from '../layout/GlobalShortcutsCheatSheetModal';

function wrap(ui: React.ReactElement) {
  return <ConfigProvider>{ui}</ConfigProvider>;
}

const SAMPLE_REFS: QuickSwitcherReferenceItem[] = [
  {
    id: 'ref-file-1',
    kind: 'file',
    label: 'schema.sql',
    subtitle: 'db/migrations/schema.sql',
    snippet: 'CREATE TABLE executions (id UUID PRIMARY KEY, status TEXT NOT NULL);',
    estimatedTokens: 420,
    badge: 'SQL',
  },
  {
    id: 'ref-sop-1',
    kind: 'sop',
    label: 'incident-triage',
    subtitle: 'v3 · Production Playbook',
    snippet: '1. Inspect p99 latency spike\n2. Verify canary rollback budget',
    estimatedTokens: 4_800,
    badge: 'Active',
  },
  {
    id: 'ref-emp-1',
    kind: 'employee',
    label: 'SRE On-Call',
    subtitle: 'Infrastructure Duty Roster',
    snippet: 'Handles alert triage, Kubernetes drain checks, and postmortems.',
    estimatedTokens: 1_250,
  },
  {
    id: 'ref-kb-1',
    kind: 'kb',
    label: 'deploy-checklist',
    subtitle: 'Engineering Knowledge Base',
    snippet: 'Check DB migrations, feature flags, and alerting SLOs before rollout.',
    estimatedTokens: 14_200,
  },
  {
    id: 'ref-slash-1',
    kind: 'slash',
    label: '/summarize',
    subtitle: 'Prompt Snippet',
    snippet: 'Summarize findings into Risks, Root Cause, and Next Actions.',
    estimatedTokens: 85,
  },
];

describe('Wave 56 FE-10 — Enterprise Workbench Power-User UX Polish Pack', () => {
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
    vi.useRealTimers();
  });

  // ── 1. CommandQuickSwitcherBar ──────────────────────────────────────────────
  describe('CommandQuickSwitcherBar', () => {
    it('estimates and formats reference tokens accurately across explicit, CJK/Latin snippets, and bytes', () => {
      expect(
        estimateQuickRefTokens({ label: 'a', estimatedTokens: 1_250 }),
      ).toBe(1_250);
      expect(
        estimateQuickRefTokens({
          label: 'doc',
          snippet: '这是一段中文上下文摘要用于估算令牌权重',
        }),
      ).toBeGreaterThan(10);
      expect(
        estimateQuickRefTokens({ label: 'bin', bytes: 4_000 }),
      ).toBe(1_000);
      expect(estimateQuickRefTokens({ label: 'schema.sql' })).toBeGreaterThan(0);

      expect(formatQuickRefTokens(0)).toBe('0 tok');
      expect(formatQuickRefTokens(420)).toBe('~420 tok');
      expect(formatQuickRefTokens(4_800)).toBe('~4.8k tok');
      expect(formatQuickRefTokens(1_200_000)).toBe('~1.2M tok');

      expect(resolveQuickRefWeightTier(500)).toBe('ok');
      expect(resolveQuickRefWeightTier(4_500)).toBe('warn');
      expect(resolveQuickRefWeightTier(13_000)).toBe('heavy');

      expect(sumQuickRefTokens(SAMPLE_REFS)).toBe(420 + 4_800 + 1_250 + 14_200 + 85);
    });

    it('renders active @file/@sop/@employee/@kb//slash chips with token tiers, preview popover, remove, and quick insert pills', () => {
      const onRemove = vi.fn();
      const onInsertTrigger = vi.fn();
      const onClearAll = vi.fn();

      render(
        wrap(
          <CommandQuickSwitcherBar
            references={SAMPLE_REFS}
            onRemove={onRemove}
            onInsertTrigger={onInsertTrigger}
            onClearAll={onClearAll}
          />,
        ),
      );

      // All 5 reference kinds rendered with deduplicated prefixes
      expect(screen.getByTestId('quick-ref-chip-ref-file-1').textContent).toContain('@schema.sql');
      expect(screen.getByTestId('quick-ref-chip-ref-sop-1').textContent).toContain('@incident-triage');
      expect(screen.getByTestId('quick-ref-chip-ref-emp-1').textContent).toContain('@SRE On-Call');
      expect(screen.getByTestId('quick-ref-chip-ref-kb-1').textContent).toContain('@deploy-checklist');
      expect(screen.getByTestId('quick-ref-chip-ref-slash-1').textContent).toContain('/summarize');

      // Weight badges & tiers
      expect(screen.getByTestId('quick-ref-tokens-ref-file-1').textContent).toBe('~420 tok');
      expect(screen.getByTestId('quick-ref-tokens-ref-file-1').getAttribute('data-tier')).toBe('ok');
      expect(screen.getByTestId('quick-ref-tokens-ref-sop-1').getAttribute('data-tier')).toBe('warn');
      expect(screen.getByTestId('quick-ref-tokens-ref-kb-1').getAttribute('data-tier')).toBe('heavy');

      // Click-to-preview popover opens snippet and closes on Escape
      fireEvent.click(screen.getByTestId('quick-ref-preview-btn-ref-file-1'));
      const popover = screen.getByTestId('quick-ref-popover-ref-file-1');
      expect(popover).toBeTruthy();
      expect(screen.getByTestId('quick-ref-snippet-ref-file-1').textContent).toContain(
        'CREATE TABLE executions',
      );

      fireEvent.keyDown(document, { key: 'Escape' });
      expect(screen.queryByTestId('quick-ref-popover-ref-file-1')).toBeNull();

      // 1-click remove fires onRemove(id) without opening preview popover
      fireEvent.click(screen.getByTestId('quick-ref-remove-ref-sop-1'));
      expect(onRemove).toHaveBeenCalledTimes(1);
      expect(onRemove).toHaveBeenCalledWith('ref-sop-1');
      expect(screen.queryByTestId('quick-ref-popover-ref-sop-1')).toBeNull();

      // Quick insert pills (+ @SOP, + @KB, + /Snippet) emit prefixes
      expect(DEFAULT_QUICK_INSERT_PILLS.map((p) => p.id)).toEqual([
        'sop',
        'kb',
        'snippet',
      ]);
      fireEvent.click(screen.getByTestId('quick-insert-pill-sop'));
      fireEvent.click(screen.getByTestId('quick-insert-pill-kb'));
      fireEvent.click(screen.getByTestId('quick-insert-pill-snippet'));
      expect(onInsertTrigger).toHaveBeenNthCalledWith(1, '@sop:');
      expect(onInsertTrigger).toHaveBeenNthCalledWith(2, '@kb:');
      expect(onInsertTrigger).toHaveBeenNthCalledWith(3, '/');

      // Total summary & clear-all button
      expect(screen.getByTestId('quick-switcher-summary').textContent).toContain('5 refs');
      fireEvent.click(screen.getByTestId('quick-switcher-clear-all'));
      expect(onClearAll).toHaveBeenCalledTimes(1);
    });

    it('renders localized zh labels cleanly when language is switched', async () => {
      await setLanguage('zh');
      render(
        wrap(
          <CommandQuickSwitcherBar
            references={[SAMPLE_REFS[0]]}
            onRemove={vi.fn()}
            onInsertTrigger={vi.fn()}
          />,
        ),
      );
      expect(screen.getByTestId('quick-insert-pill-snippet').textContent).toContain('+ /片段');
      expect(screen.getByTestId('quick-switcher-summary').textContent).toContain('1 项引用');
    });
  });

  // ── 2. InlineMarkdownTableExport ────────────────────────────────────────────
  describe('InlineMarkdownTableExport', () => {
    it('extracts DOM table headers, rows, and alignments safely without mutation', () => {
      const container = document.createElement('div');
      container.innerHTML = `
        <table>
          <thead>
            <tr>
              <th style="text-align: left">Service</th>
              <th style="text-align: right">Latency</th>
              <th align="center">Status</th>
            </tr>
          </thead>
          <tbody>
            <tr><td>api-gw</td><td>120ms</td><td>OK</td></tr>
            <tr><td>worker</td><td>1.4s</td><td>WARN</td></tr>
          </tbody>
        </table>
      `;
      const extracted = extractTableDataFromElement(container);
      expect(extracted.headers).toEqual(['Service', 'Latency', 'Status']);
      expect(extracted.alignments).toEqual(['left', 'right', 'center']);
      expect(extracted.rows).toEqual([
        ['api-gw', '120ms', 'OK'],
        ['worker', '1.4s', 'WARN'],
      ]);
      expect(extractTableDataFromElement(null)).toEqual({
        headers: [],
        rows: [],
        alignments: [],
      });
    });

    it('serializes RFC-4180 CSV (with optional UTF-8 BOM) and aligned GFM Markdown tables', () => {
      const headers = ['项目', 'Notes, "Quoted"', 'Score'];
      const rows = [
        ['审批中心', 'line1\nline2', '98.5'],
        ['工作台 | AI', 'plain', '100'],
      ];

      const csvPlain = serializeRowsToCsv(headers, rows);
      expect(csvPlain.startsWith('\uFEFF')).toBe(false);
      expect(csvPlain).toBe(
        '项目,"Notes, ""Quoted""",Score\r\n' +
          '审批中心,"line1\nline2",98.5\r\n' +
          '工作台 | AI,plain,100',
      );

      const csvBom = serializeRowsToCsv(headers, rows, { includeBom: true });
      expect(csvBom.startsWith('\uFEFF')).toBe(true);
      expect(csvBom.slice(1)).toBe(csvPlain);

      const md = serializeRowsToMarkdown(headers, rows, ['left', null, 'right']);
      expect(md).toBe(
        '| 项目 | Notes, "Quoted" | Score |\n' +
          '| :--- | --- | ---: |\n' +
          '| 审批中心 | line1 line2 | 98.5 |\n' +
          '| 工作台 \\| AI | plain | 100 |',
      );
    });

    it('sorts table rows with numeric, currency, percent, duration, and empty-last awareness without mutating input', () => {
      const numericRows = [
        ['item-b', '10', '$1,250.00', '1.2s'],
        ['item-a', '2', '$95.50', '500ms'],
        ['item-c', '', '-', ''],
        ['item-d', '-5', '$420.00', '250ms'],
      ];
      const snapshot = JSON.stringify(numericRows);

      // Numeric ascending (empty pinned last)
      const byNumAsc = sortTableRows(numericRows, 1, 'asc');
      expect(byNumAsc.map((r) => r[1])).toEqual(['-5', '2', '10', '']);

      // Numeric descending (empty still pinned last)
      const byNumDesc = sortTableRows(numericRows, 1, 'desc');
      expect(byNumDesc.map((r) => r[1])).toEqual(['10', '2', '-5', '']);

      // Currency ascending
      const byCurrency = sortTableRows(numericRows, 2, 'asc');
      expect(byCurrency.map((r) => r[2])).toEqual(['$95.50', '$420.00', '$1,250.00', '-']);

      // Duration unit-aware (250ms < 500ms < 1.2s)
      const byDuration = sortTableRows(numericRows, 3, 'asc');
      expect(byDuration.map((r) => r[3])).toEqual(['250ms', '500ms', '1.2s', '']);

      // Case-insensitive string filter
      expect(filterTableRows(numericRows, 'ITEM-A')).toEqual([numericRows[1]]);

      // Original input untouched
      expect(JSON.stringify(numericRows)).toBe(snapshot);
    });

    it('copies CSV / Markdown with honest feedback, downloads UTF-8 BOM CSV Blob, and supports interactive Sort & Filter', async () => {
      const copyFn = vi.fn().mockResolvedValue(true);
      const onExport = vi.fn();

      // Intercept Blob & objectURL to inspect exact UTF-8 BOM CSV bytes
      let capturedBlob: Blob | null = null;
      const createObjectUrlSpy = vi
        .spyOn(URL, 'createObjectURL')
        .mockImplementation((obj: Blob | MediaSource) => {
          capturedBlob = obj as Blob;
          return 'blob:wave56-csv-test';
        });
      const revokeObjectUrlSpy = vi
        .spyOn(URL, 'revokeObjectURL')
        .mockImplementation(() => {});
      const anchorClickSpy = vi
        .spyOn(HTMLAnchorElement.prototype, 'click')
        .mockImplementation(() => {});

      render(
        wrap(
          <InlineMarkdownTableExport
            fileName="metrics report"
            copyFn={copyFn}
            onExport={onExport}
          >
            <table>
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Latency</th>
                  <th>Region</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td>Gateway</td>
                  <td>120ms</td>
                  <td>上海</td>
                </tr>
                <tr>
                  <td>Planner</td>
                  <td>1.5s</td>
                  <td>北京</td>
                </tr>
                <tr>
                  <td>Worker</td>
                  <td>45ms</td>
                  <td>深圳</td>
                </tr>
              </tbody>
            </table>
          </InlineMarkdownTableExport>,
        ),
      );

      // 1) Copy CSV (DOM-extracted, no BOM on clipboard)
      fireEvent.click(screen.getByTestId('inline-table-copy-csv'));
      await waitFor(() => {
        expect(
          screen.getByTestId('inline-table-copy-csv').getAttribute('data-status'),
        ).toBe('ok');
      });
      expect(copyFn).toHaveBeenCalledWith(
        'Name,Latency,Region\r\nGateway,120ms,上海\r\nPlanner,1.5s,北京\r\nWorker,45ms,深圳',
      );
      expect(onExport).toHaveBeenCalledWith('copy-csv', true);

      // 2) Copy Markdown
      fireEvent.click(screen.getByTestId('inline-table-copy-md'));
      await waitFor(() => {
        expect(
          screen.getByTestId('inline-table-copy-md').getAttribute('data-status'),
        ).toBe('ok');
      });
      expect(copyFn).toHaveBeenLastCalledWith(
        '| Name | Latency | Region |\n' +
          '| --- | --- | --- |\n' +
          '| Gateway | 120ms | 上海 |\n' +
          '| Planner | 1.5s | 北京 |\n' +
          '| Worker | 45ms | 深圳 |',
      );

      // 3) Download CSV with UTF-8 BOM for Excel CJK compatibility
      fireEvent.click(screen.getByTestId('inline-table-download-csv'));
      expect(createObjectUrlSpy).toHaveBeenCalledTimes(1);
      expect(anchorClickSpy).toHaveBeenCalledTimes(1);
      expect(revokeObjectUrlSpy).toHaveBeenCalledWith('blob:wave56-csv-test');
      expect(capturedBlob).not.toBeNull();
      const rawBytes = await new Promise<Uint8Array>((resolveBuf, rejectBuf) => {
        const reader = new FileReader();
        reader.onload = () =>
          resolveBuf(new Uint8Array(reader.result as ArrayBuffer));
        reader.onerror = () => rejectBuf(reader.error);
        reader.readAsArrayBuffer(capturedBlob!);
      });
      expect(Array.from(rawBytes.slice(0, 3))).toEqual([0xef, 0xbb, 0xbf]);
      const decodedText = new TextDecoder('utf-8').decode(rawBytes.slice(3));
      expect(decodedText).toContain('上海');

      // 4) Toggle Sort / Filter interactive mode from DOM-extracted table
      fireEvent.click(screen.getByTestId('inline-table-toggle-interactive'));
      expect(screen.getByTestId('inline-table-interactive')).toBeTruthy();

      // Sort by Latency column (index 1) ascending -> 45ms, 120ms, 1.5s
      fireEvent.click(screen.getByTestId('inline-table-sort-col-1'));
      expect(screen.getByTestId('inline-table-row-0').textContent).toContain('Worker');
      expect(screen.getByTestId('inline-table-row-1').textContent).toContain('Gateway');
      expect(screen.getByTestId('inline-table-row-2').textContent).toContain('Planner');

      // Click again -> descending -> 1.5s, 120ms, 45ms
      fireEvent.click(screen.getByTestId('inline-table-sort-col-1'));
      expect(screen.getByTestId('inline-table-row-0').textContent).toContain('Planner');

      // Search filter
      fireEvent.change(screen.getByTestId('inline-table-search-input'), {
        target: { value: '深圳' },
      });
      expect(screen.getByTestId('inline-table-meta').textContent).toContain('1 / 3 rows');
      expect(screen.getByTestId('inline-table-row-0').textContent).toContain('Worker');
      expect(screen.queryByTestId('inline-table-row-1')).toBeNull();
    });

    it('reports honest copy failure when clipboard write returns false', async () => {
      const failingCopy = vi.fn().mockResolvedValue(false);
      render(
        wrap(
          <InlineMarkdownTableExport
            headers={['Col']}
            rows={[['Val']]}
            copyFn={failingCopy}
          >
            <table>
              <thead>
                <tr>
                  <th>Col</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td>Val</td>
                </tr>
              </tbody>
            </table>
          </InlineMarkdownTableExport>,
        ),
      );

      fireEvent.click(screen.getByTestId('inline-table-copy-csv'));
      await waitFor(() => {
        expect(
          screen.getByTestId('inline-table-copy-csv').getAttribute('data-status'),
        ).toBe('error');
      });
      expect(screen.getByTestId('inline-table-copy-csv').textContent).toContain(
        'Copy failed',
      );
    });
  });

  // ── 3. GlobalShortcutsCheatSheetModal ───────────────────────────────────────
  describe('GlobalShortcutsCheatSheetModal', () => {
    it('maps routes accurately to the 4 route-aware sections and normalizes keyboard events', () => {
      expect(resolveCheatSheetSectionFromPath('/dashboard')).toBe('global-navigation');
      expect(resolveCheatSheetSectionFromPath('/workbench')).toBe('ai-workbench');
      expect(resolveCheatSheetSectionFromPath('/agent-sessions/abc')).toBe('ai-workbench');
      expect(resolveCheatSheetSectionFromPath('/approval-center')).toBe('approvals-inbox');
      expect(resolveCheatSheetSectionFromPath('/inbox')).toBe('approvals-inbox');
      expect(resolveCheatSheetSectionFromPath('/executions/42')).toBe('execution-logs-replay');
      expect(resolveCheatSheetSectionFromPath('/tasks/7/executions')).toBe('execution-logs-replay');

      const macTokens = normalizeKeyboardEventToTokens(
        { key: 'k', code: 'KeyK', metaKey: true, ctrlKey: false, altKey: false, shiftKey: false },
        true,
      );
      expect(macTokens).toEqual(expect.arrayContaining(['meta', 'k']));
      expect(doesKeyCapMatchPressedTokens('⌘', new Set(macTokens))).toBe(true);
      expect(doesKeyCapMatchPressedTokens('K', new Set(macTokens))).toBe(true);
      expect(doesKeyCapMatchPressedTokens('Ctrl', new Set(macTokens))).toBe(false);

      const altTabTokens = normalizeKeyboardEventToTokens(
        { key: '¡', code: 'Digit1', metaKey: false, ctrlKey: false, altKey: true, shiftKey: false },
        true,
      );
      expect(doesKeyCapMatchPressedTokens('⌥', new Set(altTabTokens))).toBe(true);
      expect(doesKeyCapMatchPressedTokens('1..9', new Set(altTabTokens))).toBe(true);

      const input = document.createElement('input');
      const div = document.createElement('div');
      div.setAttribute('contenteditable', 'true');
      expect(isEditableKeyboardTarget(input)).toBe(true);
      expect(isEditableKeyboardTarget(div)).toBe(true);
      expect(isEditableKeyboardTarget(document.createElement('button'))).toBe(false);
    });

    it('opens via ? only when focus is outside inputs/textareas/contenteditable, supports help trigger button, and closes via Escape', () => {
      const onOpenChange = vi.fn();
      render(
        wrap(
          <div>
            <input data-testid="outside-input" />
            <textarea data-testid="outside-textarea" />
            <div data-testid="outside-editable" contentEditable suppressContentEditableWarning />
            <GlobalShortcutsCheatSheetModal
              currentPathname="/workbench"
              isMac={true}
              showTriggerButton={true}
              onOpenChange={onOpenChange}
            />
          </div>,
        ),
      );

      // Pressing ? inside input, textarea, or contenteditable must NOT open modal
      const input = screen.getByTestId('outside-input');
      input.focus();
      fireEvent.keyDown(input, { key: '?', shiftKey: true });
      expect(screen.queryByTestId('global-shortcuts-cheatsheet-body')).toBeNull();
      expect(onOpenChange).not.toHaveBeenCalled();

      const textarea = screen.getByTestId('outside-textarea');
      textarea.focus();
      fireEvent.keyDown(textarea, { key: '?', shiftKey: true });
      expect(screen.queryByTestId('global-shortcuts-cheatsheet-body')).toBeNull();

      const editable = screen.getByTestId('outside-editable');
      fireEvent.keyDown(editable, { key: '?', shiftKey: true });
      expect(screen.queryByTestId('global-shortcuts-cheatsheet-body')).toBeNull();

      // Blur input -> pressing ? opens modal
      textarea.blur();
      fireEvent.keyDown(window, { key: '?', shiftKey: true });
      expect(onOpenChange).toHaveBeenLastCalledWith(true);
      expect(
        screen.getByTestId('global-shortcuts-trigger-btn').getAttribute('aria-expanded'),
      ).toBe('true');
      expect(screen.getByTestId('global-shortcuts-cheatsheet-body')).toBeTruthy();

      // Escape closes modal cleanly
      fireEvent.keyDown(document, { key: 'Escape' });
      expect(onOpenChange).toHaveBeenLastCalledWith(false);
      expect(
        screen.getByTestId('global-shortcuts-trigger-btn').getAttribute('aria-expanded'),
      ).toBe('false');

      // Help trigger button re-opens modal
      fireEvent.click(screen.getByTestId('global-shortcuts-trigger-btn'));
      expect(onOpenChange).toHaveBeenLastCalledWith(true);
      expect(
        screen.getByTestId('global-shortcuts-trigger-btn').getAttribute('aria-expanded'),
      ).toBe('true');
    });

    it('highlights active route section, switches macOS vs Win/Linux key-caps, filters via search, and pulses live pressed keys', () => {
      const { rerender } = render(
        wrap(
          <GlobalShortcutsCheatSheetModal
            open={true}
            onOpenChange={vi.fn()}
            currentPathname="/executions/exec-99"
            isMac={true}
            pulseDurationMs={280}
          />,
        ),
      );

      // All 4 sections present; Execution Logs & Replay is highlighted and pinned first
      const sectionsContainer = screen.getByTestId('shortcuts-cheatsheet-sections');
      const sectionNodes = sectionsContainer.querySelectorAll('section');
      expect(sectionNodes).toHaveLength(4);
      expect(sectionNodes[0].getAttribute('data-testid')).toBe(
        'shortcuts-section-execution-logs-replay',
      );
      expect(sectionNodes[0].getAttribute('data-active-section')).toBe('true');
      expect(screen.getByTestId('shortcuts-active-section-badge').textContent).toBe(
        'Current view',
      );

      // Platform detection: macOS renders ⌘
      expect(screen.getByTestId('shortcuts-platform-badge').textContent).toContain('⌘');
      expect(screen.getByTestId('shortcut-kbd-global-palette-0').textContent).toBe('⌘');

      // Live Key-Cap Press Highlight: pressing Meta+K pulses ⌘ and K key-caps
      vi.useFakeTimers();
      fireEvent.keyDown(document, {
        key: 'k',
        code: 'KeyK',
        metaKey: true,
      });
      expect(
        screen.getByTestId('shortcut-kbd-global-palette-0').getAttribute('data-key-pulsing'),
      ).toBe('true');
      expect(
        screen.getByTestId('shortcut-kbd-global-palette-1').getAttribute('data-key-pulsing'),
      ).toBe('true');
      expect(screen.getByTestId('shortcuts-live-key-echo').textContent).toContain('⌘ + K');

      // Pulse clears after pulseDurationMs
      act(() => {
        vi.advanceTimersByTime(320);
      });
      expect(
        screen.getByTestId('shortcut-kbd-global-palette-0').getAttribute('data-key-pulsing'),
      ).toBeNull();
      vi.useRealTimers();

      // Search filters down cleanly and supports empty state reset
      fireEvent.change(screen.getByTestId('shortcuts-cheatsheet-search'), {
        target: { value: 'LLM Trace' },
      });
      expect(screen.getByTestId('shortcut-row-wb-open-trace')).toBeTruthy();
      expect(screen.queryByTestId('shortcut-row-goto-inbox')).toBeNull();

      fireEvent.change(screen.getByTestId('shortcuts-cheatsheet-search'), {
        target: { value: 'zzzz-no-such-hotkey' },
      });
      expect(screen.getByTestId('shortcuts-cheatsheet-empty')).toBeTruthy();
      fireEvent.click(screen.getByTestId('shortcuts-cheatsheet-reset'));
      expect(screen.getByTestId('shortcut-row-goto-inbox')).toBeTruthy();

      // Switch platform to Windows/Linux -> renders Ctrl
      rerender(
        wrap(
          <GlobalShortcutsCheatSheetModal
            open={true}
            onOpenChange={vi.fn()}
            currentPathname="/approval-center"
            isMac={false}
          />,
        ),
      );
      expect(screen.getByTestId('shortcuts-platform-badge').textContent).toContain('Ctrl');
      expect(screen.getByTestId('shortcut-kbd-global-palette-0').textContent).toBe('Ctrl');
      expect(
        screen.getByTestId('shortcuts-section-approvals-inbox').getAttribute('data-active-section'),
      ).toBe('true');
    });
  });

  // ── 4. Design System & Motion Guardrails (Static CSS Audit) ─────────────────
  describe('CSS Design System, Reduced-Motion & Transition Guardrails', () => {
    const cssPath = resolve(__dirname, './workbench-power-wave56.css');
    const cssSource = readFileSync(cssPath, 'utf-8');
    const cssNoComments = cssSource.replace(/\/\*[\s\S]*?\*\//g, '');

    it('contains zero transition: all and declares explicit transition-property on every timed rule', () => {
      expect(cssNoComments).not.toMatch(/transition\s*:\s*all\b/i);
      expect(cssNoComments).not.toMatch(/transition-property\s*:\s*all\b/i);

      const root = parse(cssSource, { from: cssPath });
      const offenders: string[] = [];
      root.walkRules((rule) => {
        const decls = rule.nodes.filter(
          (n): n is Declaration => n.type === 'decl',
        );
        const hasTiming = decls.some((d) =>
          [
            'transition-duration',
            'transition-timing-function',
            'transition-delay',
          ].includes(d.prop.toLowerCase()),
        );
        if (!hasTiming) return;
        const isKill = decls
          .filter((d) => d.prop.toLowerCase() === 'transition-duration')
          .every((d) => /^0(\.01)?(ms|s)?(\s*!important)?$/i.test(d.value.trim()));
        if (isKill) return;
        const hasProp = decls.some(
          (d) => d.prop.toLowerCase() === 'transition-property',
        );
        if (!hasProp) {
          offenders.push(rule.selector);
        }
      });
      expect(offenders).toEqual([]);
    });

    it('supports both light and dark themes via --acf-* tokens and enforces prefers-reduced-motion fallback', () => {
      expect(cssSource).toContain(':root');
      expect(cssSource).toContain("html[data-theme='dark']");
      expect(cssSource).toContain('var(--acf-');
      expect(cssSource).toContain('@media (prefers-reduced-motion: reduce)');
      expect(cssSource).toContain('.acf-w56-kbd--pulsing');
    });
  });
});
