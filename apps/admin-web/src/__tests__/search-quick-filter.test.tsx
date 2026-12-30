/**
 * R90-D2: global search quick-filter enum (R16 pattern) + named palette group limits (R9 pattern).
 *
 * Covers the pure filter helpers and the SearchPage quick-filter UI path (HTTP boundary mocked).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import i18n from '../i18n';
import SearchPage from '../pages/search/SearchPage';
import { searchAll } from '../api/search';
import globalSearchZh from '../locales/groups/globalSearch.zh';
import { SEARCH_TYPES, type SearchResponse } from '../pages/search/types';
import {
  applySearchQuickFilter,
  quickFilterFromTypes,
  typesForQuickFilter,
  SEARCH_QUICK_FILTERS,
} from '../pages/search/searchQuickFilter';
import {
  PALETTE_MAX_PER_GROUP,
  PALETTE_ENTRY_LIMIT,
  PALETTE_RECENT_ITEMS,
  PALETTE_EMPLOYEE_CAPABILITY_SUMMARY_LIMIT,
} from '../components/palette-limits';
import { MAX_PER_GROUP } from '../components/palette-sections';

vi.mock('../api/search', () => ({
  searchAll: vi.fn(),
  suggestSearch: vi.fn(),
}));

const mockedSearch = vi.mocked(searchAll);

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

const T0 = '2026-12-20T10:00:00Z';

const twoGroups: SearchResponse = {
  query: 'deploy',
  groups: [
    {
      type: 'tasks',
      label: 'Tasks',
      items: [
        { id: 't-1', title: 'Prod deploy task', subtitle: null, href: '/tasks/t-1', updatedAt: T0 },
      ],
    },
    {
      type: 'sops',
      label: 'SOP',
      items: [
        { id: 's-1', title: 'Release SOP', subtitle: null, href: '/sops?sop=s-1', updatedAt: T0 },
      ],
    },
  ],
  truncated: false,
};

function renderPage(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <SearchPage />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  i18n.addResourceBundle('zh', 'translation', globalSearchZh, true, true);
  mockedSearch.mockReset();
});

afterEach(cleanup);

describe('searchQuickFilter (pure)', () => {
  it('applySearchQuickFilter keeps all groups for "all" and narrows to one type otherwise', () => {
    expect(applySearchQuickFilter(twoGroups.groups, 'all')).toHaveLength(2);
    const tasksOnly = applySearchQuickFilter(twoGroups.groups, 'tasks');
    expect(tasksOnly.map((gr) => gr.type)).toEqual(['tasks']);
    const sopsOnly = applySearchQuickFilter(twoGroups.groups, 'sops');
    expect(sopsOnly.map((gr) => gr.type)).toEqual(['sops']);
    // a type with no results yields an empty list (caller renders the empty state)
    expect(applySearchQuickFilter(twoGroups.groups, 'employees')).toEqual([]);
  });

  it('quickFilterFromTypes maps full selection to "all", single selection to that type, mixed to null', () => {
    expect(quickFilterFromTypes([...SEARCH_TYPES])).toBe('all');
    expect(quickFilterFromTypes(['tasks'])).toBe('tasks');
    expect(quickFilterFromTypes(['tasks', 'sops'])).toBeNull();
    expect(SEARCH_QUICK_FILTERS[0]).toBe('all');
    expect(SEARCH_QUICK_FILTERS).toHaveLength(SEARCH_TYPES.length + 1);
  });

  it('typesForQuickFilter returns all types for "all" and a single type otherwise', () => {
    expect(typesForQuickFilter('all')).toEqual([...SEARCH_TYPES]);
    expect(typesForQuickFilter('kbDocs')).toEqual(['kbDocs']);
  });
});

describe('palette group limits (named constants)', () => {
  it('exposes named constants and palette-sections uses the shared one', () => {
    expect(PALETTE_MAX_PER_GROUP).toBe(5);
    expect(PALETTE_ENTRY_LIMIT).toBe(120);
    expect(PALETTE_RECENT_ITEMS).toBe(6);
    expect(PALETTE_EMPLOYEE_CAPABILITY_SUMMARY_LIMIT).toBe(3);
    expect(MAX_PER_GROUP).toBe(PALETTE_MAX_PER_GROUP);
  });
});

describe('SearchPage quick filter (UI)', () => {
  it('renders the quick-filter control and narrows visible groups when a type is picked', async () => {
    mockedSearch.mockResolvedValue(twoGroups);
    renderPage('/search?q=deploy');

    await waitFor(() => expect(mockedSearch).toHaveBeenCalledTimes(1));
    expect(await screen.findByTestId('search-group-tasks')).toBeTruthy();
    expect(screen.getByTestId('search-group-sops')).toBeTruthy();

    const quick = screen.getByTestId('search-quick-filter');
    fireEvent.click(within(quick).getByText('任务'));

    await waitFor(() => expect(screen.queryByTestId('search-group-sops')).toBeNull());
    expect(screen.getByTestId('search-group-tasks')).toBeTruthy();
    const lastCall = mockedSearch.mock.calls[mockedSearch.mock.calls.length - 1]?.[0];
    expect(lastCall).toMatchObject({ q: 'deploy', types: 'tasks' });
  });

  it('shows the empty state when the picked quick filter has no results', async () => {
    mockedSearch.mockResolvedValue(twoGroups);
    renderPage('/search?q=deploy');

    await waitFor(() => expect(mockedSearch).toHaveBeenCalledTimes(1));
    const quick = screen.getByTestId('search-quick-filter');
    fireEvent.click(within(quick).getByText('数字员工'));

    expect(await screen.findByTestId('search-empty')).toBeTruthy();
  });
});
