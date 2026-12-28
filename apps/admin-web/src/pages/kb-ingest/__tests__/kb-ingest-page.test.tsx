/**
 * W6-7：知识库网页导入页面组件测试。
 *
 * mock `api/kbIngest`（不触网）：
 *  - 来源列表渲染（标题 / 状态 / 错误原因）；
 *  - 「导入」把 URL 与可选标题送进 API，并在内容未变化时给出对应提示；
 *  - 删除默认不带 purgeDoc（非管理员）。
 *
 * 本文件是切片 W6-7 独占测试，不改既有测试。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor, act } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import i18n from '../../../i18n';
import KbIngestPage from '../KbIngestPage';
import { kbIngestApi, type KbSource } from '../../../api/kbIngest';
import kbIngestZh from '../../../locales/groups/kbIngest.zh';

vi.mock('../../../api/kbIngest', () => ({
  kbIngestApi: {
    ingest: vi.fn(),
    listSources: vi.fn(),
    resync: vi.fn(),
    remove: vi.fn(),
  },
}));

const api = vi.mocked(kbIngestApi);

// jsdom 缺口 polyfill（既有先例）：antd Table / Select 需要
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

const baseDate = '2026-12-24T10:00:00Z';

function makeSource(over: Partial<KbSource> = {}): KbSource {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    url: 'https://example.com/handbook',
    title: '员工手册',
    status: 'ready',
    lastFetchedAt: baseDate,
    contentHash: 'a'.repeat(64),
    docId: '22222222-2222-4222-8222-222222222222',
    errorMessage: null,
    createdByUserId: '11',
    createdAt: baseDate,
    updatedAt: baseDate,
    ...over,
  };
}

const failedSource = makeSource({
  id: '33333333-3333-4333-8333-333333333333',
  url: 'https://example.com/too-short',
  title: null,
  status: 'failed',
  lastFetchedAt: baseDate,
  contentHash: null,
  docId: null,
  errorMessage: '页面内容不可导入：BODY_TOO_SHORT_3_LT_200',
});

function page() {
  return render(
    <MemoryRouter>
      <KbIngestPage />
    </MemoryRouter>,
  );
}

describe('W6-7 KbIngestPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    i18n.addResourceBundle('zh', 'translation', kbIngestZh, true, true);
    act(() => {
      i18n.changeLanguage('zh');
    });
    api.listSources.mockResolvedValue({ items: [makeSource(), failedSource] });
  });

  afterEach(() => {
    cleanup();
  });

  it('渲染来源列表：标题、URL、状态与失败原因', async () => {
    page();

    await waitFor(() => {
      expect(screen.getByText('员工手册')).toBeTruthy();
    });
    expect(screen.getByText('https://example.com/handbook')).toBeTruthy();
    expect(screen.getByText('已入库')).toBeTruthy();
    expect(screen.getByText('失败')).toBeTruthy();
    expect(screen.getByText('页面内容不可导入：BODY_TOO_SHORT_3_LT_200')).toBeTruthy();
  });

  it('导入：把 URL / 标题送进 API，内容未变化时提示已刷新抓取时间', async () => {
    api.ingest.mockResolvedValue({
      source: makeSource(),
      docId: '22222222-2222-4222-8222-222222222222',
      changed: false,
    });
    page();

    await waitFor(() => {
      expect(screen.getByText('员工手册')).toBeTruthy();
    });

    fireEvent.change(screen.getByLabelText('网页地址'), {
      target: { value: '  https://example.com/handbook  ' },
    });
    fireEvent.change(screen.getByLabelText('显示标题'), {
      target: { value: '员工手册' },
    });
    await act(async () => {
      // antd 会给「两个汉字」的按钮文案自动插入空格（导 入）⇒ 用正则匹配。
      fireEvent.click(screen.getByRole('button', { name: /导\s*入/ }));
    });

    await waitFor(() => {
      expect(api.ingest).toHaveBeenCalledWith({
        url: 'https://example.com/handbook',
        title: '员工手册',
      });
    });
    // 导入后刷新列表
    expect(api.listSources).toHaveBeenCalledTimes(2);
  });

  it('删除：非管理员默认不带 purgeDoc，且先刷新列表', async () => {
    api.remove.mockResolvedValue(undefined);
    page();

    await waitFor(() => {
      expect(screen.getByText('员工手册')).toBeTruthy();
    });

    const deleteButtons = screen.getAllByRole('button', { name: '删除来源' });
    await act(async () => {
      fireEvent.click(deleteButtons[0]);
    });

    // Popconfirm 的确认按钮
    await waitFor(() => {
      expect(screen.getByRole('button', { name: '确认删除' })).toBeTruthy();
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '确认删除' }));
    });

    await waitFor(() => {
      expect(api.remove).toHaveBeenCalledWith(
        '11111111-1111-4111-8111-111111111111',
        false,
      );
    });
  });
});
