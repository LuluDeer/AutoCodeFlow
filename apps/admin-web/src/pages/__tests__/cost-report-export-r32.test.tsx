/**
 * R32 · 成本报表 CSV 导出入口 —— `EmployeeCostReportPage` + `exportCostEvents` 接线测试。
 *
 * 覆盖：点击导出参数=当前**已生效** filter（不含 page/pageSize）、blob 下载（objectURL
 * + anchor download + revoke）、busy 防重、失败内联可见错误、truncated 警告（含 limit）、
 * 缺失头不谎报截断、响应头解析（Content-Disposition 文件名 / X-Result-Limit）。
 *
 * 分级：单测 / 内存替身（`client` 全部为 vi.fn），不证明真实 API 副作用。
 */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import EmployeeCostReportPage from '../EmployeeCostReportPage';
import { exportCostEvents } from '../../api/employee-cost-events';
import { client } from '../../api/client';

vi.mock('../../api/client', () => ({
  client: {
    get: vi.fn(),
    post: vi.fn(),
    put: vi.fn(),
    patch: vi.fn(),
    delete: vi.fn(),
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

const NOW = '2026-12-14T08:00:00.000Z';
const WORK_ITEM = '11111111-1111-4111-8111-111111111111';

const SUMMARY = {
  totalRu: 12.5,
  count: 1,
  byScope: [{ scope: 'work_item', totalRu: 12.5, count: 1 }],
  byDay: [{ date: '2026-12-14', totalRu: 12.5, count: 1 }],
  from: '2026-11-14T08:00:00.000Z',
  to: NOW,
};

const LIST = { data: [], total: 0, page: 1, pageSize: 20 };

type ExportConfig = {
  params?: Record<string, unknown>;
  responseType?: string;
  skipGlobalToast?: boolean;
  transformResponse?: Array<(data: unknown, headers: unknown) => unknown>;
};

function csvBlob(): Blob {
  return new Blob(['\ufeffid,scope,scopeId,workItemId,amountRu,createdAt\n'], {
    type: 'text/csv;charset=utf-8',
  });
}

/** 模拟 axios 的 transformResponse 链，把响应头喂给调用方注册的解析器。 */
function respondWithHeaders(blob: Blob, headers: Record<string, string>) {
  return (config?: ExportConfig) => {
    let data: unknown = blob;
    for (const fn of config?.transformResponse ?? []) data = fn(data, headers);
    return Promise.resolve(data);
  };
}

function installClientMock(exportResponder?: (config?: ExportConfig) => Promise<unknown>) {
  vi.mocked(client.get).mockImplementation(((url: string, config?: ExportConfig) => {
    if (url === '/employee-cost-events/summary') return Promise.resolve(SUMMARY);
    if (url === '/employee-cost-events/export') {
      if (!exportResponder) return Promise.reject(new Error('unexpected export call'));
      return exportResponder(config);
    }
    return Promise.resolve(LIST);
  }) as never);
}

function renderPage() {
  return render(
    <MemoryRouter>
      <EmployeeCostReportPage />
    </MemoryRouter>,
  );
}

function typeInto(testId: string, value: string): void {
  const host = screen.getByTestId(testId);
  const input = (host.querySelector('input') ?? host) as HTMLInputElement;
  fireEvent.change(input, { target: { value } });
}

function exportCalls(): Array<[string, ExportConfig | undefined]> {
  return vi
    .mocked(client.get)
    .mock.calls.filter(([url]) => url === '/employee-cost-events/export') as Array<
    [string, ExportConfig | undefined]
  >;
}

let createObjectURL: ReturnType<typeof vi.fn>;
let revokeObjectURL: ReturnType<typeof vi.fn>;
let anchorClicks: Array<{ download: string; href: string }>;
let originalCreate: unknown;
let originalRevoke: unknown;

beforeEach(() => {
  vi.mocked(client.get).mockReset();
  originalCreate = (URL as unknown as Record<string, unknown>).createObjectURL;
  originalRevoke = (URL as unknown as Record<string, unknown>).revokeObjectURL;
  createObjectURL = vi.fn(() => 'blob:cost-export');
  revokeObjectURL = vi.fn();
  (URL as unknown as Record<string, unknown>).createObjectURL = createObjectURL;
  (URL as unknown as Record<string, unknown>).revokeObjectURL = revokeObjectURL;
  anchorClicks = [];
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    anchorClicks.push({ download: this.download, href: this.href });
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  if (originalCreate === undefined) delete (URL as unknown as Record<string, unknown>).createObjectURL;
  else (URL as unknown as Record<string, unknown>).createObjectURL = originalCreate;
  if (originalRevoke === undefined) delete (URL as unknown as Record<string, unknown>).revokeObjectURL;
  else (URL as unknown as Record<string, unknown>).revokeObjectURL = originalRevoke;
});

describe('R32 成本报表导出按钮', () => {
  it('用当前已生效 filter 导出（不含 page/pageSize），成功后 blob 下载并 revoke', async () => {
    installClientMock(respondWithHeaders(csvBlob(), {}));
    renderPage();
    await waitFor(() => expect(client.get).toHaveBeenCalledTimes(2));

    typeInto('cost-filter-scopeId', WORK_ITEM);
    typeInto('cost-filter-workItemId', WORK_ITEM);
    fireEvent.click(screen.getByTestId('cost-filter-apply'));
    await waitFor(() => expect(client.get).toHaveBeenCalledTimes(4));

    // 再改草稿但不点查询：导出只能用「已生效」的 filter，不能拿草稿。
    typeInto('cost-filter-workItemId', 'draft-only-id');

    const button = screen.getByTestId('cost-export-button');
    expect(button.getAttribute('tabindex')).not.toBe('-1');
    fireEvent.click(button);

    await waitFor(() => expect(exportCalls()).toHaveLength(1));
    const config = exportCalls()[0][1] as ExportConfig;
    expect(config.params).toEqual({ scopeId: WORK_ITEM, workItemId: WORK_ITEM });
    expect(config.params).not.toHaveProperty('page');
    expect(config.params).not.toHaveProperty('pageSize');
    expect(config.responseType).toBe('blob');
    expect(config.skipGlobalToast).toBe(true);

    await waitFor(() => expect(anchorClicks).toHaveLength(1));
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(createObjectURL.mock.calls[0][0]).toBeInstanceOf(Blob);
    expect(anchorClicks[0].download).toBe('employee-cost-events.csv');
    expect(anchorClicks[0].href).toContain('blob:cost-export');
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:cost-export');
    expect(await screen.findByTestId('cost-export-ok')).toBeTruthy();
    expect(screen.queryByTestId('cost-export-truncated')).toBeNull();
  });

  it('响应头 Content-Disposition 的文件名被采用；缺失头时 default 名且不报截断', async () => {
    installClientMock(
      respondWithHeaders(csvBlob(), {
        'content-disposition':
          'attachment; filename="employee-cost-events-2026-12-01-2026-12-31.csv"',
        'x-result-limit': '10000',
        'x-result-truncated': '0',
      }),
    );
    renderPage();
    await waitFor(() => expect(client.get).toHaveBeenCalledTimes(2));

    fireEvent.click(screen.getByTestId('cost-export-button'));
    await waitFor(() => expect(anchorClicks).toHaveLength(1));
    expect(anchorClicks[0].download).toBe(
      'employee-cost-events-2026-12-01-2026-12-31.csv',
    );
    expect(screen.queryByTestId('cost-export-truncated')).toBeNull();
  });

  it('truncated=1 时显示带 limit 的警告', async () => {
    installClientMock(
      respondWithHeaders(csvBlob(), {
        'x-result-truncated': '1',
        'x-result-limit': '10000',
      }),
    );
    renderPage();
    await waitFor(() => expect(client.get).toHaveBeenCalledTimes(2));

    fireEvent.click(screen.getByTestId('cost-export-button'));
    const warning = await screen.findByTestId('cost-export-truncated');
    expect(warning.textContent).toContain('已导出前 10000 条');
    expect(screen.queryByTestId('cost-export-ok')).toBeNull();
  });

  it('truncated=1 但无 limit 头时给「结果被截断」警告，不编造条数', async () => {
    installClientMock(respondWithHeaders(csvBlob(), { 'x-result-truncated': '1' }));
    renderPage();
    await waitFor(() => expect(client.get).toHaveBeenCalledTimes(2));

    fireEvent.click(screen.getByTestId('cost-export-button'));
    const warning = await screen.findByTestId('cost-export-truncated');
    expect(warning.textContent).toContain('导出结果被截断');
    expect(warning.textContent).not.toContain('10000');
  });

  it('失败时显示可见错误并恢复按钮（可再次导出）', async () => {
    installClientMock(() => Promise.reject(new Error('export boom')));
    renderPage();
    await waitFor(() => expect(client.get).toHaveBeenCalledTimes(2));

    const button = screen.getByTestId('cost-export-button') as HTMLButtonElement;
    fireEvent.click(button);

    const error = await screen.findByTestId('cost-export-error');
    expect(error.textContent).toContain('export boom');
    expect(error.getAttribute('role')).toBe('alert');
    await waitFor(() => expect(button.disabled).toBe(false));
    expect(anchorClicks).toHaveLength(0);
    expect(revokeObjectURL).not.toHaveBeenCalled();

    fireEvent.click(button);
    await waitFor(() => expect(exportCalls()).toHaveLength(2));
  });

  it('busy 期间按钮禁用，重复点击不会发第二次导出请求', async () => {
    let resolveExport!: (value: unknown) => void;
    const pending = new Promise<unknown>((resolve) => {
      resolveExport = resolve;
    });
    installClientMock(() => pending);
    renderPage();
    await waitFor(() => expect(client.get).toHaveBeenCalledTimes(2));

    const button = screen.getByTestId('cost-export-button') as HTMLButtonElement;
    fireEvent.click(button);
    await waitFor(() => expect(exportCalls()).toHaveLength(1));
    await waitFor(() => expect(button.disabled).toBe(true));

    fireEvent.click(button);
    fireEvent.click(button);
    expect(exportCalls()).toHaveLength(1);

    await act(async () => {
      resolveExport(csvBlob());
      await Promise.resolve();
    });
    await waitFor(() => expect(button.disabled).toBe(false));
    expect(anchorClicks).toHaveLength(1);
  });
});

describe('R32 exportCostEvents API', () => {
  it('解析 X-Result-Truncated / X-Result-Limit / Content-Disposition 响应头', async () => {
    const blob = csvBlob();
    installClientMock(
      respondWithHeaders(blob, {
        'x-result-truncated': '1',
        'x-result-limit': '10000',
        'content-disposition': 'attachment; filename="employee-cost-events.csv"',
      }),
    );

    const result = await exportCostEvents({
      scope: 'run',
      from: '2026-12-01T00:00:00.000Z',
      to: '2026-12-31T23:59:59.999Z',
    });
    expect(result.blob).toBe(blob);
    expect(result.truncated).toBe(true);
    expect(result.limit).toBe(10000);
    expect(result.filename).toBe('employee-cost-events.csv');
    expect(exportCalls()[0][1]?.params).toEqual({
      scope: 'run',
      from: '2026-12-01T00:00:00.000Z',
      to: '2026-12-31T23:59:59.999Z',
    });
    expect(exportCalls()[0][1]?.params).not.toHaveProperty('limit');
  });

  it('显式 limit 透传；响应头缺失 → truncated=false、limit=null、默认文件名', async () => {
    installClientMock(respondWithHeaders(csvBlob(), {}));
    const result = await exportCostEvents({ scopeId: WORK_ITEM }, 2000);
    expect(exportCalls()[0][1]?.params).toEqual({ scopeId: WORK_ITEM, limit: 2000 });
    expect(result.truncated).toBe(false);
    expect(result.limit).toBeNull();
    expect(result.filename).toBe('employee-cost-events.csv');
  });

  it('headers 对象有 get() 形式时也能读取（AxiosHeaders）', async () => {
    installClientMock((config) => {
      let data: unknown = csvBlob();
      for (const fn of config?.transformResponse ?? []) {
        data = fn(data, {
          get: (name: string) =>
            name.toLowerCase() === 'x-result-limit' ? '10000' : undefined,
        });
      }
      return Promise.resolve(data);
    });
    const result = await exportCostEvents();
    expect(result.limit).toBe(10000);
    expect(result.truncated).toBe(false);
  });

  it('失败向上抛出，不吞错', async () => {
    installClientMock(() => Promise.reject(new Error('network down')));
    await expect(exportCostEvents({ scope: 'run' })).rejects.toThrow('network down');
  });
});
