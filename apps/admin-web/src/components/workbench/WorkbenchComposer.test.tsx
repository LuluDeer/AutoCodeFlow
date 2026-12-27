// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLanguage } from '../../i18n';
import * as workbenchMentionsApi from '../../api/workbenchMentions';
import WorkbenchComposer from './WorkbenchComposer';

describe('WorkbenchComposer — Wave 57 FIX-WEB-2 single reference chip regression', () => {
  beforeAll(() => {
    if (typeof globalThis.ResizeObserver === 'undefined') {
      globalThis.ResizeObserver = class ResizeObserver {
        observe() {}
        unobserve() {}
        disconnect() {}
      };
    }
    if (!window.matchMedia) {
      window.matchMedia = ((q: string) => ({
        matches: false,
        media: q,
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => false,
      })) as unknown as typeof window.matchMedia;
    }
  });

  beforeEach(async () => {
    vi.restoreAllMocks();
    window.localStorage.clear();
    await setLanguage('en');
    vi.spyOn(workbenchMentionsApi, 'searchWorkbenchMentions').mockResolvedValue({
      items: [
        {
          kind: 'kb',
          id: 'kb-42',
          label: 'Incident Triage Playbook',
          subtitle: 'v3 · Production',
          badge: 'KB',
          insertToken: '@kb:incident-triage',
        },
      ],
      degradedKinds: [],
    });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    window.localStorage.clear();
  });

  it('renders ONE reference chip (in ReferenceChipsBar) when selecting a mention, without duplicating chips in CommandQuickSwitcherBar', async () => {
    render(
      <WorkbenchComposer
        onSend={vi.fn()}
        onCancel={vi.fn()}
        running={false}
        sending={false}
      />,
    );

    // CommandQuickSwitcherBar loads and displays quick-insert pills cleanly
    await waitFor(() => {
      expect(screen.getByTestId('command-quick-switcher-bar')).toBeTruthy();
      expect(screen.getByTestId('quick-switcher-insert-pills')).toBeTruthy();
    });

    const textarea = screen.getByTestId('workbench-composer-input') as HTMLTextAreaElement;
    fireEvent.change(textarea, {
      target: { value: '@inc', selectionStart: 4, selectionEnd: 4 },
    });

    await waitFor(() => {
      expect(screen.getByTestId('mention-option-kb-0')).toBeTruthy();
    });

    fireEvent.click(screen.getByTestId('mention-option-kb-0'));

    await waitFor(() => {
      expect(screen.getByTestId('workbench-reference-chips-bar')).toBeTruthy();
      expect(screen.getByTestId('reference-chip-kb-kb-42')).toBeTruthy();
    });

    // Reference chip appears ONCE inside the composer — never duplicated in CommandQuickSwitcherBar
    const composerEl = screen.getByTestId('workbench-composer');
    expect(within(composerEl).getAllByText('Incident Triage Playbook')).toHaveLength(1);
    expect(within(composerEl).getAllByTestId(/^reference-chip-/)).toHaveLength(1);
    expect(screen.queryByTestId('quick-switcher-active-chips')).toBeNull();
    expect(screen.queryByTestId(/^quick-ref-chip-/)).toBeNull();

    // Quick-insert pills remain intact
    expect(screen.getByTestId('quick-insert-pill-sop')).toBeTruthy();
    expect(screen.getByTestId('quick-insert-pill-kb')).toBeTruthy();
    expect(screen.getByTestId('quick-insert-pill-snippet')).toBeTruthy();
  });
});
