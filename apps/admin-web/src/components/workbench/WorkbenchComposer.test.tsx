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

  it('exposes the active routing choice before the first queued message without sending the draft', async () => {
    const onSend = vi.fn();
    const onSendModeChange = vi.fn();
    const props = { running: true, sending: false, onSend, onCancel: vi.fn() };
    const { rerender } = render(<WorkbenchComposer {...props} queueMode={{ sendMode: 'queue', onSendModeChange }} />);
    const input = screen.getByTestId('workbench-composer-input') as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: 'Preserve this draft' } });
    expect(screen.getByTestId('workbench-send').textContent).toBe('Queue');
    fireEvent.click(screen.getByTestId('workbench-send-mode'));
    fireEvent.click(await screen.findByTestId('workbench-mode-steer'));
    expect(onSendModeChange).toHaveBeenCalledWith('steer');
    rerender(<WorkbenchComposer {...props} queueMode={{ sendMode: 'steer', onSendModeChange }} />);
    expect(screen.getByTestId('workbench-send').textContent).toBe('Steer');
    expect(onSend).not.toHaveBeenCalled();
    expect(input.value).toBe('Preserve this draft');
    rerender(<WorkbenchComposer {...props} running={false} />);
    expect(screen.queryByTestId('workbench-send-mode')).toBeNull();
    expect(screen.getByTestId('workbench-send').textContent).toBe('Send');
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

    // V2 decluttered composer: permanent CommandQuickSwitcherBar row is removed above textarea;
    // quick triggers live cleanly in the footer "+" popover.
    expect(screen.queryByTestId('command-quick-switcher-bar')).toBeNull();
    expect(screen.getByTestId('workbench-composer-quick-insert-btn')).toBeTruthy();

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

    // Reference chip appears ONCE inside the composer
    const composerEl = screen.getByTestId('workbench-composer');
    expect(within(composerEl).getAllByText('Incident Triage Playbook')).toHaveLength(1);
    expect(within(composerEl).getAllByTestId(/^reference-chip-/)).toHaveLength(1);
    expect(screen.queryByTestId('quick-switcher-active-chips')).toBeNull();
    expect(screen.queryByTestId(/^quick-ref-chip-/)).toBeNull();

    // Quick-insert popover opens cleanly with @SOP / @KB / @File / / options
    fireEvent.click(screen.getByTestId('workbench-composer-quick-insert-btn'));
    const quickMenu = await screen.findByTestId('workbench-composer-quick-insert-menu');
    expect(within(quickMenu).getByText('@SOP')).toBeTruthy();
    expect(within(quickMenu).getByText('@KB')).toBeTruthy();
    expect(within(quickMenu).getByText('@File')).toBeTruthy();
    const trigger = screen.getByTestId('workbench-composer-quick-insert-btn');
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(within(quickMenu).getByText('@KB'));
    await waitFor(() => expect(trigger.getAttribute('aria-expanded')).toBe('false'));
    expect(textarea.value).toContain('@kb ');
    expect(document.activeElement).toBe(textarea);
  });
});
