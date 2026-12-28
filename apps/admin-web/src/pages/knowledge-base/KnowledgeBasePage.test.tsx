// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '../../i18n';
import { projectsApi } from '../../api/projects';
import { useAuthStore } from '../../store/auth';
import { kbDocsApi } from './api';
import { KnowledgeBasePage } from './KnowledgeBasePage';
import type { KbDoc, KbDocPage } from './types';

vi.mock('./api', () => ({
  kbDocsApi: {
    list: vi.fn(),
    get: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    archive: vi.fn(),
    listVersions: vi.fn(),
    getVersion: vi.fn(),
    restore: vi.fn(),
  },
}));

vi.mock('../../api/projects', () => ({
  projectsApi: {
    list: vi.fn(),
  },
}));

const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) {
  g.ResizeObserver = class {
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

describe('KnowledgeBasePage — defensive collection guards', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useAuthStore.setState({ user: { id: 1, username: 'admin', role: 'admin' } });
    vi.mocked(projectsApi.list).mockResolvedValue([]);
  });

  afterEach(() => {
    cleanup();
  });

  it('handles non-iterable API response without crashing', async () => {
    vi.mocked(kbDocsApi.list).mockResolvedValueOnce({} as unknown as KbDocPage);

    render(
      <MemoryRouter>
        <KnowledgeBasePage />
      </MemoryRouter>,
    );

    expect(await screen.findByTestId('page-header')).toBeTruthy();
  });

  it('renders docs safely when tags or visibility are omitted', async () => {
    const sparseDoc = {
      id: 'kb-sparse-1',
      title: 'Sparse Runbook Doc',
      content: 'Body',
      folder: null,
      tags: undefined,
      visibility: undefined,
      sensitivity: 'internal',
      ownerUserId: 1,
      version: 1,
      updatedAt: '2026-12-27T00:00:00.000Z',
      createdAt: '2026-12-27T00:00:00.000Z',
    } as unknown as KbDoc;

    vi.mocked(kbDocsApi.list).mockResolvedValueOnce({
      data: [sparseDoc],
      total: 1,
      page: 1,
      pageSize: 20,
    });

    render(
      <MemoryRouter>
        <KnowledgeBasePage />
      </MemoryRouter>,
    );

    expect(await screen.findByText('Sparse Runbook Doc')).toBeTruthy();
  });
});
