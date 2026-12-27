// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLanguage } from '../../i18n';
import {
  listModelPresetVersions,
  restoreModelPresetVersion,
} from '../../api/modelPresets';
import { COPY } from './copy';
import type { ModelPresetVersionListResponse, ModelPresetView } from './types';
import ModelPresetVersionsDrawer from './ModelPresetVersionsDrawer';

vi.mock('../../api/modelPresets', () => ({
  listModelPresetVersions: vi.fn(),
  restoreModelPresetVersion: vi.fn(),
}));

const LIVE_PRESET: ModelPresetView = {
  id: 'preset-1',
  slug: 'ops-fast',
  displayName: 'Ops Fast',
  description: 'Fast preset for ops',
  baseModelRef: 'openai/gpt-4.1',
  params: {
    temperature: 0.2,
    maxTokens: 4096,
    reasoningEffort: 'medium',
    lockedParams: ['temperature'],
  },
  systemPromptPrefix: 'Be concise.',
  boundKbDocIds: [],
  guardrailProfileId: null,
  accessGrants: { publicToOrg: true },
  enabled: true,
  version: 2,
  createdByUserId: 1,
  createdAt: '2026-03-01T00:00:00.000Z',
  updatedAt: '2026-03-02T00:00:00.000Z',
};

const VERSIONS_RESPONSE: ModelPresetVersionListResponse = {
  presetId: 'preset-1',
  currentVersion: 2,
  total: 2,
  items: [
    {
      id: 'ver-2',
      presetId: 'preset-1',
      version: 2,
      commitMessage: 'Upgrade base model',
      authorUserId: 1,
      createdAt: '2026-03-02T00:00:00.000Z',
      snapshot: {
        slug: LIVE_PRESET.slug,
        displayName: LIVE_PRESET.displayName,
        description: LIVE_PRESET.description,
        baseModelRef: LIVE_PRESET.baseModelRef,
        params: LIVE_PRESET.params,
        systemPromptPrefix: LIVE_PRESET.systemPromptPrefix,
        boundKbDocIds: LIVE_PRESET.boundKbDocIds,
        guardrailProfileId: LIVE_PRESET.guardrailProfileId,
        accessGrants: LIVE_PRESET.accessGrants,
        enabled: LIVE_PRESET.enabled,
      },
    },
    {
      id: 'ver-1',
      presetId: 'preset-1',
      version: 1,
      commitMessage: 'Initial release',
      authorUserId: 1,
      createdAt: '2026-03-01T00:00:00.000Z',
      snapshot: {
        slug: LIVE_PRESET.slug,
        displayName: LIVE_PRESET.displayName,
        description: LIVE_PRESET.description,
        baseModelRef: 'openai/gpt-4o-mini',
        params: {
          temperature: 0.7,
          maxTokens: 2048,
          reasoningEffort: 'low',
          lockedParams: [],
        },
        systemPromptPrefix: 'Be detailed.',
        boundKbDocIds: [],
        guardrailProfileId: null,
        accessGrants: { publicToOrg: false, allowRoles: ['admin'] },
        enabled: true,
      },
    },
  ],
};

describe('ModelPresetVersionsDrawer — Wave 58 P1-3 single Popconfirm-guarded restore', () => {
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
    await setLanguage('en');
    vi.mocked(listModelPresetVersions).mockReset().mockResolvedValue(VERSIONS_RESPONSE);
    vi.mocked(restoreModelPresetVersion)
      .mockReset()
      .mockResolvedValue({ ...LIVE_PRESET, version: 3 });
  });

  afterEach(() => {
    cleanup();
  });

  it('omits unconfirmed diff-card restore button and requires Popconfirm confirmation via drawer header button', async () => {
    const onRestored = vi.fn();
    render(
      <ModelPresetVersionsDrawer
        preset={LIVE_PRESET}
        c={COPY.en}
        onClose={vi.fn()}
        onRestored={onRestored}
      />,
    );

    // Select historical version v1 to render the lazy ModelPresetVersionDiffCard
    const v1Button = await screen.findByText('Initial release');
    fireEvent.click(v1Button);

    const diffCard = await screen.findByTestId('preset-version-diff-card');
    expect(diffCard.getAttribute('data-has-changes')).toBe('true');

    // Unconfirmed duplicate restore button inside ModelPresetVersionDiffCard must NOT exist
    expect(screen.queryByTestId('preset-diff-restore-btn')).toBeNull();

    // Clicking the single Popconfirm-guarded header Restore button does NOT immediately restore
    const headerRestoreBtn = screen.getByTestId('mp-restore-v1');
    fireEvent.click(headerRestoreBtn);
    expect(restoreModelPresetVersion).not.toHaveBeenCalled();

    // Confirming inside the Popconfirm triggers restoreModelPresetVersion once
    const confirmPopover = await screen.findByText(COPY.en.versionRestoreConfirm);
    expect(confirmPopover).toBeTruthy();
    const okBtn = await screen.findByRole('button', { name: /^ok$/i });
    fireEvent.click(okBtn);

    await waitFor(() => {
      expect(restoreModelPresetVersion).toHaveBeenCalledTimes(1);
      expect(restoreModelPresetVersion).toHaveBeenCalledWith('preset-1', 1, {});
    });
    expect(onRestored).toHaveBeenCalledTimes(1);
  });
});
