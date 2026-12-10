/**
 * employeesApi.list 列表信封解析回归。
 *
 * 后端 `EmployeePageDto` 契约：`{data: EmployeeResponseDto[]; total; page; pageSize}`
 * （与 /applications/:id/releases 同形态）。本测试钉住：
 *  · 主信封键 `data` 能正确解析出行与总数；
 *  · `items`/`list` 旧形态兜底仍可用；
 *  · 裸数组兜底保留；
 *  · 畸形响应（`{}`）必须抛错，不得静默假空。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { employeesApi } from '../api/employees';
import { client } from '../api/client';

vi.mock('../api/client', () => ({
  client: {
    get: vi.fn(),
    post: vi.fn(),
    put: vi.fn(),
    patch: vi.fn(),
    delete: vi.fn(),
  },
}));

const mockGet = vi.mocked(client.get);

const ROW = {
  id: 'emp-1',
  name: '日报员工',
  status: 'draft',
  createdAt: '2026-12-01T08:00:00.000Z',
  updatedAt: '2026-12-08T08:00:00.000Z',
} as never;

beforeEach(() => {
  mockGet.mockReset();
});

describe('employeesApi.list 信封形状', () => {
  it('主契约 {data,total,page,pageSize}：解析出 data 行与 total', async () => {
    mockGet.mockResolvedValueOnce({
      data: [ROW],
      total: 1,
      page: 1,
      pageSize: 20,
    } as never);

    const envelope = await employeesApi.list();
    expect(envelope.items).toHaveLength(1);
    expect(envelope.items[0].id).toBe('emp-1');
    expect(envelope.total).toBe(1);
    expect(envelope.page).toBe(1);
    expect(envelope.pageSize).toBe(20);
  });

  it('旧形态 {items,total} 兜底：仍能解析出行', async () => {
    mockGet.mockResolvedValueOnce({ items: [ROW], total: 1 } as never);

    const envelope = await employeesApi.list();
    expect(envelope.items).toHaveLength(1);
    expect(envelope.items[0].id).toBe('emp-1');
    expect(envelope.total).toBe(1);
  });

  it('裸数组兜底：包裹为 {items,total=length}', async () => {
    mockGet.mockResolvedValueOnce([ROW] as never);

    const envelope = await employeesApi.list();
    expect(envelope.items).toHaveLength(1);
    expect(envelope.total).toBe(1);
  });

  it('畸形响应 {} 必须抛错，不返回假空列表', async () => {
    mockGet.mockResolvedValueOnce({} as never);
    await expect(employeesApi.list()).rejects.toBeDefined();
  });
});
