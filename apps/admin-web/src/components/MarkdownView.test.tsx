// @vitest-environment jsdom
import { StrictMode } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLanguage } from '../i18n';
import * as clipboard from '../utils/clipboard';
import { message as toastMessage } from '../utils/toast';
import MarkdownView from './MarkdownView';
import { InlineMarkdownTableExport } from './workbench/InlineMarkdownTableExport';

const SAMPLE_TABLE_MD = [
  '| Service | Latency | Region |',
  '| :--- | ---: | :---: |',
  '| Gateway | 120ms | Shanghai |',
  '| Planner | 1.5s | Beijing |',
  '| Worker | 45ms | Shenzhen |',
].join('\n');

describe('MarkdownView + InlineMarkdownTableExport — Wave 57 FIX-WEB-2 regressions', () => {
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

  it('renders ONE bordered table card, ONE non-overlapping toolbar, and ONE Copy CSV button with full actions', async () => {
    render(<MarkdownView source={SAMPLE_TABLE_MD} disableCollapse />);

    const cards = screen.getAllByTestId('markdown-table-card');
    expect(cards).toHaveLength(1);
    const card = cards[0];

    // Inner export wrapper is embedded (no duplicate card border)
    const exportWrap = screen.getByTestId('inline-markdown-table-export');
    expect(exportWrap.getAttribute('data-embedded')).toBe('true');
    expect(exportWrap.className).toContain('acf-w56-table-wrap--embedded');

    // Exactly ONE toolbar and ONE Copy CSV button (no duplicate Copy CSV)
    const toolbars = card.querySelectorAll('[role="toolbar"]');
    expect(toolbars).toHaveLength(1);

    const copyCsvButtons = Array.from(card.querySelectorAll('button')).filter(
      (btn) => btn.textContent?.trim().toLowerCase() === 'copy csv',
    );
    expect(copyCsvButtons).toHaveLength(1);
    expect(screen.queryByTestId('inline-table-copy-csv')).toBeNull();

    // All consolidated actions are present in the single toolbar
    expect(screen.getByTestId('markdown-table-copy-tsv')).toBeTruthy();
    expect(screen.getByTestId('markdown-table-copy-csv')).toBeTruthy();
    expect(screen.getByTestId('inline-table-download-csv')).toBeTruthy();
    expect(screen.getByTestId('inline-table-copy-md')).toBeTruthy();
    expect(screen.getByTestId('inline-table-toggle-interactive')).toBeTruthy();

    // Copy CSV works via the consolidated button
    fireEvent.click(screen.getByTestId('markdown-table-copy-csv'));
    await waitFor(() => {
      expect(clipboard.copyText).toHaveBeenCalledWith(
        'Service,Latency,Region\nGateway,120ms,Shanghai\nPlanner,1.5s,Beijing\nWorker,45ms,Shenzhen',
      );
      expect(toastMessage.success).toHaveBeenCalled();
    });
  });

  it('toggles interactive sort/filter cleanly under React StrictMode for both MarkdownView and DOM-extracted tables', () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    // 1) Embedded inside MarkdownView under StrictMode
    const { unmount } = render(
      <StrictMode>
        <MarkdownView source={SAMPLE_TABLE_MD} disableCollapse />
      </StrictMode>,
    );

    const toggleBtn = screen.getByTestId('inline-table-toggle-interactive');
    fireEvent.click(toggleBtn);
    expect(screen.getByTestId('inline-table-interactive')).toBeTruthy();

    fireEvent.click(screen.getByTestId('inline-table-sort-col-1'));
    expect(screen.getByTestId('inline-table-row-0').textContent).toContain('Worker');

    fireEvent.change(screen.getByTestId('inline-table-search-input'), {
      target: { value: 'Beijing' },
    });
    expect(screen.getByTestId('inline-table-row-0').textContent).toContain('Planner');
    expect(screen.queryByTestId('inline-table-row-1')).toBeNull();

    // Close and re-open: search and sort state reset cleanly without updater side effects
    fireEvent.click(toggleBtn);
    expect(screen.queryByTestId('inline-table-interactive')).toBeNull();

    fireEvent.click(toggleBtn);
    expect(
      (screen.getByTestId('inline-table-search-input') as HTMLInputElement).value,
    ).toBe('');
    expect(screen.getByTestId('inline-table-row-0').textContent).toContain('Gateway');
    unmount();

    // 2) Standalone DOM-extracted InlineMarkdownTableExport under StrictMode
    render(
      <StrictMode>
        <InlineMarkdownTableExport>
          <table>
            <thead>
              <tr>
                <th>Node</th>
                <th>Cost</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>Alpha</td>
                <td>$120</td>
              </tr>
              <tr>
                <td>Beta</td>
                <td>$45</td>
              </tr>
            </tbody>
          </table>
        </InlineMarkdownTableExport>
      </StrictMode>,
    );

    const domToggle = screen.getByTestId('inline-table-toggle-interactive');
    fireEvent.click(domToggle);
    expect(screen.getByTestId('inline-table-interactive')).toBeTruthy();
    expect(screen.getByTestId('inline-table-row-0').textContent).toContain('Alpha');

    fireEvent.click(screen.getByTestId('inline-table-sort-col-1'));
    expect(screen.getByTestId('inline-table-row-0').textContent).toContain('Beta');

    fireEvent.change(screen.getByTestId('inline-table-search-input'), {
      target: { value: 'Alpha' },
    });
    expect(screen.queryByTestId('inline-table-row-1')).toBeNull();

    fireEvent.click(domToggle);
    expect(screen.queryByTestId('inline-table-interactive')).toBeNull();

    fireEvent.click(domToggle);
    expect(
      (screen.getByTestId('inline-table-search-input') as HTMLInputElement).value,
    ).toBe('');
    expect(screen.getByTestId('inline-table-row-0').textContent).toContain('Alpha');

    // No React StrictMode state-updater side-effect warnings
    const reactUpdaterWarnings = errorSpy.mock.calls.filter((args) =>
      String(args[0] ?? '').includes('Cannot update a component'),
    );
    expect(reactUpdaterWarnings).toEqual([]);
  });
});
