// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '../../i18n';
import { useAuthStore } from '../../store/auth';
import { mcpServersApi } from './api';
import { McpServersPage } from './McpServersPage';
import type { McpClientView } from './types';

vi.mock('./api', () => ({
  mcpServersApi: {
    list: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    remove: vi.fn(),
    connect: vi.fn(),
    invoke: vi.fn(),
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

describe('McpServersPage — defensive status badge fallback', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useAuthStore.setState({ user: { id: 1, username: 'admin', role: 'admin' } });
  });

  afterEach(() => {
    cleanup();
  });

  it('renders a neutral fallback badge when status is unknown or missing instead of crashing on .color', async () => {
    const weirdRow = {
      id: 'mcp-weird-1',
      name: 'Legacy External Server',
      url: 'https://mcp.example.internal',
      enabled: true,
      allowPrivateNetwork: false,
      status: 'degraded_custom',
      toolCount: 2,
      toolsCache: [],
      hasToken: false,
      lastConnectedAt: null,
      lastError: null,
      createdAt: '2026-12-27T00:00:00.000Z',
      updatedAt: '2026-12-27T00:00:00.000Z',
    } as unknown as McpClientView;

    vi.mocked(mcpServersApi.list).mockResolvedValueOnce({
      items: [weirdRow],
      list: [weirdRow],
      total: 1,
      page: 1,
      pageSize: 20,
      totalPages: 1,
    });

    render(
      <MemoryRouter>
        <McpServersPage />
      </MemoryRouter>,
    );

    expect(await screen.findByText('Legacy External Server')).toBeTruthy();
    expect(screen.getByText('degraded_custom')).toBeTruthy();
  });
});
