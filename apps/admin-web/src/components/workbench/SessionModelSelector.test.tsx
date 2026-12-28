import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { client } from '../../api/client';
import { setLanguage } from '../../i18n';
import { listAvailableModels, setSessionModelPreference } from '../../api/sessionModelPref';
import SessionBranchBar from './SessionBranchBar';
import SessionModelSelector from './SessionModelSelector';

const catalog = { aliases: [], models: [], defaultSelection: { model: 'base' } };
const pref = (sessionId: string) => ({ sessionId, isDefault: false, model: `chosen-${sessionId}` });
const trigger = () => screen.getByTestId('session-model-selector-trigger');
const openError = async () => {
  await screen.findByTestId('session-model-load-indicator');
  // The error glyph can render one frame before Ant releases the loading button.
  await waitFor(() => expect(trigger().matches(':disabled, .ant-btn-loading')).toBe(false));
  fireEvent.click(trigger());
  return screen.findByTestId('session-model-load-error');
};

beforeEach(async () => {
  await setLanguage('en');
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('session configuration recovery', () => {
  it('combines both failed reads locally; opening details never resubmits, retry stays read-only while running', async () => {
    const get = vi.spyOn(client, 'get').mockRejectedValue(new Error('fixture missing: /internal/path'));
    render(<SessionModelSelector sessionId="a" disabled />);
    const error = await openError();
    for (const [, config] of get.mock.calls) expect(config).toMatchObject({ skipGlobalToast: true });
    expect(trigger().textContent).not.toContain('Default');
    expect(error.textContent).toContain('available models or the session preference');
    expect(error.textContent).not.toContain('/internal/path');
    expect(get).toHaveBeenCalledTimes(2);
    get.mockResolvedValueOnce(catalog).mockRejectedValueOnce(new Error('offline'));
    fireEvent.click(screen.getByTestId('session-model-retry'));
    await waitFor(() => expect(error.textContent).toContain('for this session'));
    get.mockResolvedValueOnce(catalog).mockResolvedValueOnce(pref('a'));
    await waitFor(() => expect(screen.getByTestId('session-model-retry').matches('.ant-btn-loading')).toBe(false));
    fireEvent.click(screen.getByTestId('session-model-retry'));
    await waitFor(() => expect(trigger().textContent).toContain('chosen-a'));
    expect(screen.queryByTestId('session-model-load-indicator')).toBeNull();
    expect(screen.queryByTestId('session-model-reset-btn')).toBeNull();
    expect(screen.queryByTestId('session-model-load-error')).toBeNull();
  });

  it('aborts a pending retry on switch and does not leak the old preference or failure', async () => {
    const get = vi.spyOn(client, 'get').mockRejectedValue(new Error('offline'));
    const onChange = vi.fn();
    const { rerender } = render(<SessionModelSelector sessionId="a" onChange={onChange} />);
    await openError();
    let resolveA!: (value: unknown) => void;
    const old = new Promise((resolve) => { resolveA = resolve; });
    get.mockResolvedValueOnce(catalog).mockImplementationOnce(() => old);
    fireEvent.click(await screen.findByTestId('session-model-retry'));
    const signal = get.mock.calls[3][1]?.signal;
    expect(signal?.aborted).toBe(false);
    get.mockResolvedValueOnce(catalog).mockResolvedValueOnce(pref('b'));
    rerender(<SessionModelSelector sessionId="b" onChange={onChange} />);
    expect(signal?.aborted).toBe(true);
    await waitFor(() => expect(trigger().textContent).toContain('chosen-b'));
    await act(async () => { resolveA(pref('a')); });
    expect(onChange).toHaveBeenCalledExactlyOnceWith(pref('b'));
    expect(trigger().textContent).toContain('chosen-b');
    expect(screen.queryByTestId('session-model-selector-panel')).toBeNull();
  });

  it('does not mute failures for other model consumers or writes', async () => {
    const get = vi.spyOn(client, 'get').mockResolvedValue(catalog);
    const put = vi.spyOn(client, 'put').mockRejectedValue(new Error('write rejected'));
    await listAvailableModels();
    expect(get.mock.calls[0][1]?.skipGlobalToast).not.toBe(true);
    await expect(setSessionModelPreference('a', { alias: 'balanced' })).rejects.toThrow('write rejected');
    expect(put).toHaveBeenCalledWith('/agent/sessions/a/model-preference', { alias: 'balanced' });
  });

  it('distinguishes unavailable checkpoints from empty and retries only the missing resource', async () => {
    const get = vi.spyOn(client, 'get').mockResolvedValueOnce({ branches: [] }).mockRejectedValueOnce(new Error('offline'));
    render(<SessionBranchBar sessionId="a" />);
    fireEvent.click(screen.getByTestId('session-branch-create-checkpoint'));
    await screen.findByTestId('session-checkpoint-load-error');
    expect(screen.queryByText('No checkpoints saved yet.')).toBeNull();
    expect(get.mock.calls[1][1]).toMatchObject({ skipGlobalToast: true });
    get.mockResolvedValueOnce([]);
    fireEvent.click(screen.getByTestId('session-checkpoint-retry'));
    await screen.findByText('No checkpoints saved yet.');
    expect(get).toHaveBeenCalledTimes(3);
    expect(get.mock.calls[2][0]).toBe('/agent/sessions/a/checkpoints');
  });
});
