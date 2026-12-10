/**
 * 员工工位 v1 · 切片 B：api 层 URL / payload 契约钉住。
 *
 * 只打 client 边界，不触碰后端实现；避免 UI 层 mock 掩盖 URL 漂移。
 * 覆盖：
 *  · GET  /api/employee-desk（列表，params 透传）；
 *  · POST /api/employee-desk/:employeeId/sessions（请求体白名单字段透传）；
 *  · GET  /api/employee-desk/:employeeId/sessions（历史，params 透传）。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { client } from '../api/client';
import {
  fetchEmployeeDesk,
  fetchEmployeeSessions,
  startEmployeeSession,
} from '../api/employee-desk';

vi.mock('../api/client', () => ({
  client: {
    get: vi.fn(),
    post: vi.fn(),
  },
}));

const mockGet = vi.mocked(client.get);
const mockPost = vi.mocked(client.post);

beforeEach(() => {
  mockGet.mockReset();
  mockPost.mockReset();
});

describe('fetchEmployeeDesk', () => {
  it('GET /employee-desk，不传分页时不带额外 config', async () => {
    mockGet.mockResolvedValueOnce({ data: [], total: 0, page: 1, pageSize: 50 } as never);

    await fetchEmployeeDesk();

    expect(mockGet).toHaveBeenCalledWith('/employee-desk', { params: undefined });
  });

  it('page/pageSize 原样透传给查询参数', async () => {
    mockGet.mockResolvedValueOnce({ data: [], total: 0, page: 2, pageSize: 20 } as never);

    await fetchEmployeeDesk({ page: 2, pageSize: 20 });

    expect(mockGet).toHaveBeenCalledWith('/employee-desk', {
      params: { page: 2, pageSize: 20 },
    });
  });
});

describe('startEmployeeSession', () => {
  it('POST /employee-desk/:id/sessions，body 原样透传 prompt/title', async () => {
    const body = { prompt: '帮我看一下本周失败的执行', title: '本周失败排查' };
    mockPost.mockResolvedValueOnce({
      sessionId: 'sess-1',
      threadId: 'thread-1',
      status: 'pending',
      kind: 'employee_chat',
      employee: { id: 'emp-1', name: '财务小美', version: 3 },
    } as never);

    const started = await startEmployeeSession('emp-1', body);

    expect(mockPost).toHaveBeenCalledWith(
      '/employee-desk/emp-1/sessions',
      body,
    );
    expect(started.sessionId).toBe('sess-1');
    expect(started.kind).toBe('employee_chat');
  });

  it('employeeId 经 encodeURIComponent 转义，不拼进未编码路径段', async () => {
    mockPost.mockResolvedValueOnce({ sessionId: 'sess-2' } as never);

    await startEmployeeSession('emp/1', { prompt: '复盘一下' });

    expect(mockPost).toHaveBeenCalledWith(
      `/employee-desk/${encodeURIComponent('emp/1')}/sessions`,
      { prompt: '复盘一下' },
    );
  });
});

describe('fetchEmployeeSessions', () => {
  it('GET /employee-desk/:id/sessions，分页 params 透传', async () => {
    mockGet.mockResolvedValueOnce({ data: [], total: 0, page: 1, pageSize: 20 } as never);

    await fetchEmployeeSessions('emp-1', { page: 1, pageSize: 20 });

    expect(mockGet).toHaveBeenCalledWith(
      '/employee-desk/emp-1/sessions',
      { params: { page: 1, pageSize: 20 } },
    );
  });

  it('不传分页时 params 为 undefined', async () => {
    mockGet.mockResolvedValueOnce({ data: [], total: 0, page: 1, pageSize: 20 } as never);

    await fetchEmployeeSessions('emp-1');

    expect(mockGet).toHaveBeenCalledWith(
      '/employee-desk/emp-1/sessions',
      { params: undefined },
    );
  });
});
