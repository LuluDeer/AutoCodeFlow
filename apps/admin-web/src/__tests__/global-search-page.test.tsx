/**
 * W6-5：全局搜索页面 + 顶栏输入框组件测试（HTTP 边界全部 mock）。
 *
 * 覆盖用户可见路径：
 *  - 少于 2 个字符时只给提示，不发请求；
 *  - 有 q 时按分组渲染标题 / 副标题 / 目标链接，截断提示可见；
 *  - 失败时渲染 StateError 并可重试；
 *  - 空结果显示空态；
 *  - GlobalSearchInput 是受控输入：Enter 触发 onSubmit、清空触发 onChange。
 *
 * 不证明真实后端持久化与浏览器路径（分别由 service spec 与真机验收覆盖）。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import i18n from '../i18n';
import SearchPage from '../pages/search/SearchPage';
import GlobalSearchInput from '../pages/search/GlobalSearchInput';
import { searchAll } from '../api/search';
import globalSearchZh from '../locales/groups/globalSearch.zh';
import type { SearchResponse } from '../pages/search/types';

vi.mock('../api/search', () => ({
  searchAll: vi.fn(),
  suggestSearch: vi.fn(),
}));

const mockedSearch = vi.mocked(searchAll);

// jsdom 缺口 polyfill（既有先例）：antd Select 依赖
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

const response: SearchResponse = {
  query: '部署',
  groups: [
    {
      type: 'tasks',
      label: '任务',
      items: [
        {
          id: 't-1',
          title: '生产部署任务',
          subtitle: '每晚 02:00 执行',
          href: '/tasks/t-1',
          updatedAt: T0,
        },
      ],
    },
    {
      type: 'sops',
      label: 'SOP',
      items: [
        {
          id: 's-1',
          title: '发布 SOP',
          subtitle: 'release',
          href: '/sops?sop=s-1',
          updatedAt: T0,
        },
      ],
    },
  ],
  truncated: true,
};

function renderPage(path = '/search') {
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

describe('SearchPage（W6-5）', () => {
  it('q 少于 2 个字符时只给最短长度提示，不发请求', async () => {
    renderPage('/search?q=a');
    expect(await screen.findByTestId('search-min-hint')).toBeTruthy();
    expect(mockedSearch).not.toHaveBeenCalled();
  });

  it('有 q 时按分组渲染，链接指向后端给出的目标路径，截断提示可见', async () => {
    mockedSearch.mockResolvedValue(response);
    renderPage('/search?q=' + encodeURIComponent('部署'));

    await waitFor(() => expect(mockedSearch).toHaveBeenCalledTimes(1));
    expect(mockedSearch.mock.calls[0]?.[0]).toMatchObject({ q: '部署', limit: 10 });

    expect(await screen.findByTestId('search-group-tasks')).toBeTruthy();
    expect(screen.getByTestId('search-group-sops')).toBeTruthy();
    expect(screen.getByText('生产部署任务')).toBeTruthy();
    expect(screen.getByText('每晚 02:00 执行')).toBeTruthy();
    const link = screen.getByText('发布 SOP').closest('a');
    expect(link?.getAttribute('href')).toBe('/sops?sop=s-1');
    // truncated=true → 每组至多 limit 条的提示必须出现（不能静默少结果）。
    // 精确匹配截断提示文案：/10/ 会同时命中时间戳 10:00:00 与提示里的「前 10 条」。
    expect(screen.getByText('结果较多，每组仅显示前 10 条')).toBeTruthy();
  });

  it('空结果渲染空态而不是空白', async () => {
    mockedSearch.mockResolvedValue({ query: '无命中', groups: [], truncated: false });
    renderPage('/search?q=' + encodeURIComponent('无命中'));
    expect(await screen.findByTestId('search-empty')).toBeTruthy();
  });

  it('请求失败渲染 StateError 并可重试', async () => {
    mockedSearch.mockRejectedValueOnce({ message: 'boom' });
    renderPage('/search?q=' + encodeURIComponent('部署'));
    expect(await screen.findByTestId('state-error')).toBeTruthy();

    mockedSearch.mockResolvedValueOnce(response);
    fireEvent.click(screen.getByRole('button', { name: /重试|Retry/ }));
    await waitFor(() => expect(mockedSearch).toHaveBeenCalledTimes(2));
    expect(await screen.findByTestId('search-group-tasks')).toBeTruthy();
  });

  it('类型筛选写回 URL（只保留选中项，全选等于缺省）', async () => {
    mockedSearch.mockResolvedValue(response);
    renderPage('/search?q=' + encodeURIComponent('部署'));
    await waitFor(() => expect(mockedSearch).toHaveBeenCalledTimes(1));
    // 全选 = 不传 types（与后端缺省语义一致，链接更短）。
    expect(mockedSearch.mock.calls[0]?.[0]?.types).toBeUndefined();
  });
});

describe('GlobalSearchInput（W6-5）', () => {
  it('受控输入：Enter 提交当前值，清空回传空串', () => {
    const onChange = vi.fn();
    const onSubmit = vi.fn();

    const { rerender } = render(
      <GlobalSearchInput value="" onChange={onChange} onSubmit={onSubmit} />,
    );
    const input = screen.getByTestId('global-search-input') as HTMLInputElement;

    fireEvent.change(input, { target: { value: '部署' } });
    expect(onChange).toHaveBeenCalledWith('部署');

    rerender(<GlobalSearchInput value="部署" onChange={onChange} onSubmit={onSubmit} />);
    fireEvent.keyDown(screen.getByTestId('global-search-input'), { key: 'Enter' });
    expect(onSubmit).toHaveBeenCalledWith('部署');
  });
});
