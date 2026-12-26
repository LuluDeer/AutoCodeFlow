import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';

import AuditLogPage from '../index';
import { client } from '../../../api/client';
import { message } from '../../../utils/toast';

vi.mock('../../../api/client', () => ({
  client: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}));
const mockedClient = vi.mocked(client, true);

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

function renderAuditPage() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={['/audit']}>
        <AuditLogPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('W41-E AuditLogPage: hash chain verify & truncated export notice', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(message, 'success').mockImplementation(() => undefined as never);
    vi.spyOn(message, 'warning').mockImplementation(() => undefined as never);
    vi.spyOn(message, 'error').mockImplementation(() => undefined as never);
    if (!URL.createObjectURL) {
      URL.createObjectURL = vi.fn(() => 'blob:mock');
    } else {
      vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock');
    }
    if (!URL.revokeObjectURL) {
      URL.revokeObjectURL = vi.fn();
    } else {
      vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    }
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('calls GET /audit/verify-chain and shows green verified modal when ok=true', async () => {
    mockedClient.get.mockImplementation((async (url: string) => {
      if (url.startsWith('/audit/actions')) return { actions: [] };
      if (url.startsWith('/audit/verify-chain')) {
        return {
          ok: true,
          checkedCount: 42,
          chainStartAt: '2026-12-26T08:00:00.000Z',
          brokenRowId: null,
          reason: null,
        };
      }
      return { data: [], total: 0 };
    }) as never);

    renderAuditPage();
    const btn = await screen.findByTestId('audit-verify-chain-btn');
    fireEvent.click(btn);

    const okAlert = await screen.findByTestId('audit-verify-chain-ok');
    expect(okAlert.textContent).toContain('42');
    expect(mockedClient.get).toHaveBeenCalledWith('/audit/verify-chain');
  });

  it('shows red broken row warning when ok=false', async () => {
    mockedClient.get.mockImplementation((async (url: string) => {
      if (url.startsWith('/audit/actions')) return { actions: [] };
      if (url.startsWith('/audit/verify-chain')) {
        return {
          ok: false,
          checkedCount: 10,
          chainStartAt: '2026-12-26T08:00:00.000Z',
          brokenRowId: 99,
          reason: 'row_hash_mismatch',
        };
      }
      return { data: [], total: 0 };
    }) as never);

    renderAuditPage();
    fireEvent.click(await screen.findByTestId('audit-verify-chain-btn'));

    const brokenAlert = await screen.findByTestId('audit-verify-chain-broken');
    expect(brokenAlert.textContent).toContain('#99');
  });

  it('surfaces truncated export alert when X-Audit-Truncated header is true', async () => {
    mockedClient.get.mockImplementation((async (
      url: string,
      config?: {
        onDownloadProgress?: (evt: {
          event: { target: { getResponseHeader: (name: string) => string | null } };
        }) => void;
      },
    ) => {
      if (url.startsWith('/audit/actions')) return { actions: [] };
      if (url.startsWith('/audit/export')) {
        config?.onDownloadProgress?.({
          event: {
            target: {
              getResponseHeader: (name: string) => {
                if (name === 'X-Audit-Truncated') return 'true';
                if (name === 'X-Audit-Total-Count') return '15420';
                if (name === 'X-Audit-Digest') return 'sha256=deadbeef';
                return null;
              },
            },
          },
        });
        return new Blob(['id,action\n1,auth.login\n# truncated at 10000 rows'], {
          type: 'text/csv',
        });
      }
      return { data: [], total: 0 };
    }) as never);

    renderAuditPage();
    await waitFor(() => {
      expect(mockedClient.get).toHaveBeenCalled();
    });

    const exportBtn = Array.from(document.querySelectorAll('button')).find((b) =>
      /导出|Export/.test(b.textContent ?? ''),
    );
    expect(exportBtn).toBeTruthy();
    fireEvent.click(exportBtn!);

    const alert = await screen.findByTestId('audit-export-truncated-alert');
    expect(alert.textContent).toContain('15420');
    expect(alert.textContent).toContain('sha256=deadbeef');
  });
});
