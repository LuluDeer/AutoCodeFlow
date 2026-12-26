/**
 * 产物库（ArtifactsPage）× ArtifactGalleryGrid 端到端接线验证：
 *  - 分段切换（表格 ↔ 画廊）+ localStorage 持久化与异常降级；
 *  - 画廊模式预览（文本/CSV 走 previewArtifact，图片走 fetchBlob + AbortSignal 自动 revokeObjectURL）；
 *  - 画廊模式下载（单次 toast、不误触预览）与来源执行跳转；
 *  - 外部筛选变化自动重置画廊局部分组，避免旧分类遮挡新结果；
 *  - artifacts.css 样式守卫（零 transition: all、零硬编码 hex、遵守 prefers-reduced-motion）。
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import ArtifactsPage from '../../ArtifactsPage';
import { useAllTasksForNames, useApplicationsList, useArtifactsIndex } from '../../../api/queries';
import { artifactsApi } from '../../../api/artifacts';
import { useIsMobile } from '../../../hooks/useIsMobile';
import { message } from '../../../utils/toast';
import { setLanguage } from '../../../i18n';
import {
  ARTIFACTS_DISPLAY_MODE_STORAGE_KEY,
  readArtifactsDisplayMode,
  writeArtifactsDisplayMode,
} from '../displayMode';

vi.mock('../../../api/queries', () => ({
  useArtifactsIndex: vi.fn(),
  useApplicationsList: vi.fn(),
  useAllTasksForNames: vi.fn(),
}));

vi.mock('../../../api/artifacts', () => ({
  artifactsApi: {
    listArtifacts: vi.fn(),
    downloadArtifact: vi.fn(),
    fetchBlob: vi.fn(),
    previewArtifact: vi.fn(),
  },
}));

vi.mock('../../../hooks/useIsMobile', () => ({
  useIsMobile: vi.fn(),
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

const CSV_ROW = {
  id: 'row-csv',
  executionId: 'exec-csv-12345678',
  taskId: 'task-1',
  applicationId: 'app-1',
  name: 'reports/q4-revenue.csv',
  size: 2048,
  sha256: 'a'.repeat(64),
  createdAt: '2026-12-20T08:00:00.000Z',
};

const PNG_ROW = {
  id: 'row-png',
  executionId: 'exec-png-87654321',
  taskId: 'task-2',
  applicationId: 'app-1',
  name: 'charts/trend.png',
  size: 32768,
  sha256: 'b'.repeat(64),
  createdAt: '2026-12-21T09:00:00.000Z',
};

function LocationProbe() {
  const loc = useLocation();
  return <div data-testid="route-probe">{`${loc.pathname}${loc.search}`}</div>;
}

function envelope(rows: (typeof CSV_ROW)[], total = rows.length) {
  return {
    items: rows,
    total,
    page: 1,
    pageSize: 20,
    totalPages: Math.max(1, Math.ceil(total / 20)),
  };
}

beforeEach(async () => {
  window.localStorage.clear();
  await setLanguage('zh');
  vi.mocked(useIsMobile).mockReturnValue(false);
  vi.mocked(useApplicationsList).mockReturnValue({
    data: [{ id: 'app-1', name: '财务中台' }],
  } as never);
  vi.mocked(useAllTasksForNames).mockReturnValue({
    data: {
      items: [
        { id: 'task-1', name: 'Q4 营收核算' },
        { id: 'task-2', name: '趋势出图任务' },
      ],
    },
  } as never);
  vi.mocked(useArtifactsIndex).mockReturnValue({
    data: envelope([CSV_ROW, PNG_ROW]),
    isLoading: false,
    isFetching: false,
    isError: false,
    error: null,
    refetch: vi.fn(),
  } as never);
  vi.mocked(artifactsApi.downloadArtifact).mockReset().mockResolvedValue(undefined);
  vi.mocked(artifactsApi.previewArtifact).mockReset().mockResolvedValue({
    kind: 'text',
    content: 'region,revenue\nAPAC,128000\nEMEA,94500',
    mimeType: 'text/csv',
    name: CSV_ROW.name,
    size: 40,
    truncated: false,
  } as never);
  vi.mocked(artifactsApi.fetchBlob)
    .mockReset()
    .mockResolvedValue(new Blob(['fake-png'], { type: 'image/png' }));
});

afterEach(async () => {
  cleanup();
  window.localStorage.clear();
  await setLanguage('zh');
  vi.restoreAllMocks();
});

describe('ArtifactsPage × ArtifactGalleryGrid 视图切换与持久化', () => {
  it('默认表格视图；切换至画廊渲染 ArtifactGalleryGrid 并持久化到 localStorage', async () => {
    render(
      <MemoryRouter initialEntries={['/artifacts']}>
        <ArtifactsPage />
      </MemoryRouter>,
    );

    expect(await screen.findByTestId('artifacts-table-pane')).toBeTruthy();
    expect(screen.getByTestId('artifacts-view-stage').getAttribute('data-display-mode')).toBe('table');

    const toggle = screen.getByTestId('artifacts-display-mode-toggle');
    fireEvent.click(toggle.querySelector('label:last-child') ?? screen.getByText('画廊'));

    expect(await screen.findByTestId('artifacts-gallery-pane')).toBeTruthy();
    expect(screen.getByTestId('artifacts-view-stage').getAttribute('data-display-mode')).toBe('gallery');
    expect(screen.getByTestId('artifact-gallery-grid')).toBeTruthy();
    expect(screen.getByTestId(`artifact-gallery-card-${CSV_ROW.id}`).textContent).toContain('Q4 营收核算');
    // 嵌入页面时隐藏重复的内部搜索框与网格/列表切换
    expect(screen.queryByTestId('artifact-gallery-search')).toBeNull();
    expect(screen.queryByTestId('artifact-gallery-view-toggle')).toBeNull();
    expect(window.localStorage.getItem(ARTIFACTS_DISPLAY_MODE_STORAGE_KEY)).toBe('gallery');

    // 重新挂载页面应自动恢复画廊视图
    cleanup();
    render(
      <MemoryRouter initialEntries={['/artifacts']}>
        <ArtifactsPage />
      </MemoryRouter>,
    );
    expect(await screen.findByTestId('artifacts-gallery-pane')).toBeTruthy();
    expect(screen.getByTestId('artifacts-view-stage').getAttribute('data-display-mode')).toBe('gallery');
  });

  it('localStorage 非法值或抛错时安全回退到 table', () => {
    const badStorage = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
    } as unknown as Storage;
    expect(readArtifactsDisplayMode(badStorage)).toBe('table');
    expect(() => writeArtifactsDisplayMode('gallery', badStorage)).not.toThrow();

    window.localStorage.setItem(ARTIFACTS_DISPLAY_MODE_STORAGE_KEY, 'corrupted');
    expect(readArtifactsDisplayMode()).toBe('table');
  });

  it('画廊模式通过 onLoadPreview 富预览 CSV 与图片（含 objectURL 释放），支持单次 toast 下载与来源跳转', async () => {
    window.localStorage.setItem(ARTIFACTS_DISPLAY_MODE_STORAGE_KEY, 'gallery');
    const createUrlSpy = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock-png-preview');
    const revokeUrlSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    const successSpy = vi.spyOn(message, 'success').mockImplementation((() => undefined) as never);

    render(
      <MemoryRouter initialEntries={['/artifacts']}>
        <Routes>
          <Route path="/artifacts" element={<ArtifactsPage />} />
          <Route path="/tasks/:taskId/executions/:execId" element={<LocationProbe />} />
        </Routes>
      </MemoryRouter>,
    );

    // 1. 点击 CSV 卡片打开富预览
    fireEvent.click(await screen.findByTestId(`artifact-gallery-card-${CSV_ROW.id}`));
    await waitFor(() => {
      expect(screen.getByTestId('artifact-rich-viewer').getAttribute('data-artifact-format')).toBe('csv');
    });
    expect(artifactsApi.previewArtifact).toHaveBeenCalledWith(
      CSV_ROW.executionId,
      CSV_ROW.name,
      undefined,
      expect.any(AbortSignal),
    );

    // 2. 切换至下一项图片 → 走 fetchBlob + createObjectURL
    fireEvent.click(screen.getByTestId('artifact-gallery-next-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('artifact-rich-viewer').getAttribute('data-artifact-format')).toBe('image');
    });
    expect(artifactsApi.fetchBlob).toHaveBeenCalledWith(
      PNG_ROW.executionId,
      PNG_ROW.name,
      expect.any(AbortSignal),
    );
    expect(createUrlSpy).toHaveBeenCalledTimes(1);

    // 3. 按 Esc 关闭弹窗 → AbortSignal 触发 revokeObjectURL 回收内存
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => {
      expect(screen.queryByTestId('artifact-gallery-preview-modal-body')).toBeNull();
    });
    expect(revokeUrlSpy).toHaveBeenCalledWith('blob:mock-png-preview');

    // 4. 点击卡片下载按钮 → 只发一次下载且只弹一次成功 toast
    fireEvent.click(screen.getByRole('button', { name: `下载 ${CSV_ROW.name}` }));
    await waitFor(() => {
      expect(artifactsApi.downloadArtifact).toHaveBeenCalledWith(CSV_ROW.executionId, CSV_ROW.name);
    });
    expect(successSpy).toHaveBeenCalledTimes(1);

    // 5. 点击来源徽标跳转至执行详情页
    const csvCard = screen.getByTestId(`artifact-gallery-card-${CSV_ROW.id}`);
    const badge = csvCard.querySelector('[data-testid="artifact-source-badge"]') as HTMLElement;
    fireEvent.click(badge);
    expect((await screen.findByTestId('route-probe')).textContent).toBe(
      `/tasks/${CSV_ROW.taskId}/executions/${CSV_ROW.executionId}`,
    );
  });

  it('服务端筛选（清除筛选）触发 filterResetKey 变化时自动重置画廊局部分组，不遮挡新结果', async () => {
    window.localStorage.setItem(ARTIFACTS_DISPLAY_MODE_STORAGE_KEY, 'gallery');
    render(
      <MemoryRouter initialEntries={['/artifacts?ext=csv']}>
        <ArtifactsPage />
      </MemoryRouter>,
    );

    // 选中「图片」局部分组，把 CSV 过滤掉
    fireEvent.click(await screen.findByTestId('artifact-gallery-cat-image'));
    expect(screen.queryByTestId(`artifact-gallery-card-${CSV_ROW.id}`)).toBeNull();
    expect(screen.getByTestId(`artifact-gallery-card-${PNG_ROW.id}`)).toBeTruthy();

    // 点击顶部工具条「清除筛选」改变后端查询 → 局部分组应自动归位「全部」
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '清除筛选' }));
    });
    await waitFor(() => {
      expect(screen.getByTestId('artifact-gallery-cat-all').getAttribute('data-active')).toBe('true');
    });
    expect(screen.getByTestId(`artifact-gallery-card-${CSV_ROW.id}`)).toBeTruthy();
  });

  it('artifacts.css 遵守样式守卫：零 transition: all、零硬编码 hex、遵守 prefers-reduced-motion', () => {
    const css = readFileSync(join(__dirname, '..', 'artifacts.css'), 'utf-8');
    expect(css).not.toMatch(/transition(?:-property)?\s*:[^;]*\ball\b/i);
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(css).toContain('@media (prefers-reduced-motion: reduce)');
  });
});
