/**
 * R22/task-89 A（P2）：`GET /tasks` 单页信封的运行时形状校验。
 *
 * 缺陷：`tasksApi.list` 只做编译期 `as Promise<PageResult<Task>>`。接口返回
 * `200 + {}` / `null` / 非 JSON 时，页面 `data?.items ?? []` 把「读坏了」
 * 渲染成「共 0 个任务 / 暂无任务」——用户会以为数据丢失。
 *
 * 本文件钉住 API 层契约：三种畸形响应必须抛「任务列表分页响应无效」，
 * 而同模块的 executions / allExecutions 分页接口同样不得返回假空列表；
 * 正例控制组 `{items:[], total:0}` 必须原样通过（真没数据 ≠ 读失败）。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { tasksApi } from '../api/tasks';
import { client } from '../api/client';

vi.mock('../api/client', () => ({
  client: { get: vi.fn(), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}));

const mockGet = vi.mocked(client.get);

beforeEach(() => {
  mockGet.mockReset();
});

const MALFORMED: Array<[string, unknown]> = [
  ['200 + {}', {}],
  ['200 + null', null],
  ['200 + 非 JSON 字符串', 'not json'],
  ['items 非数组', { items: { id: 't1' }, total: 0 }],
  ['total 非数字', { items: [], total: '0' }],
];

describe('R22-A tasksApi.list：畸形单页响应必须抛错，绝不返回假空列表', () => {
  it.each(MALFORMED)('%s → 抛「任务列表分页响应无效」', async (_label, body) => {
    mockGet.mockResolvedValueOnce(body as never);
    await expect(tasksApi.list({ page: 1, pageSize: 20 })).rejects.toThrow(
      '任务列表分页响应无效',
    );
  });

  it('正例控制组 {items:[], total:0} → 原样返回真空列表', async () => {
    const empty = { items: [], total: 0, page: 1, pageSize: 20, totalPages: 0 };
    mockGet.mockResolvedValueOnce(empty as never);

    await expect(tasksApi.list({ page: 1, pageSize: 20 })).resolves.toEqual(empty);
  });
});

describe('R22-A 同模块分页接口：executions / allExecutions 同样校验', () => {
  it('executions 返回 {} → 抛错而不是空执行列表', async () => {
    mockGet.mockResolvedValueOnce({} as never);
    await expect(tasksApi.executions('t1', { page: 1, pageSize: 20 })).rejects.toThrow(
      '任务列表分页响应无效',
    );
  });

  it('allExecutions 返回 null → 抛错而不是空执行列表', async () => {
    mockGet.mockResolvedValueOnce(null as never);
    await expect(tasksApi.allExecutions({ page: 1 })).rejects.toThrow(
      '任务列表分页响应无效',
    );
  });
});
