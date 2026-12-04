import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PaginationResponseError } from '../api/pagination';

const { get } = vi.hoisted(() => ({ get: vi.fn() }));

vi.mock('../api/client', () => ({
  client: {
    get,
    post: vi.fn(),
    put: vi.fn(),
    patch: vi.fn(),
    delete: vi.fn(),
    defaults: {},
    interceptors: {},
  },
}));

import { agentApi } from '../api/agent';
import { deploymentsApi } from '../api/applications';
import { artifactsApi } from '../api/artifacts';
import { executorPackagesApi } from '../api/executor-packages';
import { executorsApi } from '../api/executors';
import { loadInbox } from '../api/inbox';
import { sopsApi } from '../api/sops';
import { usersApi } from '../api/users';

beforeEach(() => {
  get.mockReset();
});

describe('8 个 api 模块：200 + {} 必须抛带上下文的分页错误（不返回假空列表）', () => {
  it('users.list', async () => {
    get.mockResolvedValue({});
    await expect(usersApi.list()).rejects.toBeInstanceOf(PaginationResponseError);
    await expect(usersApi.list()).rejects.toThrow(/users\.list.*items/);
  });

  it('applications.deployments.list', async () => {
    get.mockResolvedValue({});
    await expect(deploymentsApi.list()).rejects.toThrow(/applications\.deployments\.list.*items/);
  });

  it('executor-packages.list', async () => {
    get.mockResolvedValue({});
    await expect(executorPackagesApi.list()).rejects.toThrow(/executor-packages\.list.*items/);
  });

  it('agent.list', async () => {
    get.mockResolvedValue({});
    await expect(agentApi.list()).rejects.toThrow(/agent\.list.*items/);
  });

  it('sops.list', async () => {
    get.mockResolvedValue({});
    await expect(sopsApi.list()).rejects.toThrow(/sops\.list.*items/);
  });

  it('executors.getExecutions', async () => {
    get.mockResolvedValue({});
    await expect(executorsApi.getExecutions('ex-1')).rejects.toThrow(/executors\.getExecutions.*items/);
  });

  it('artifacts.listIndex', async () => {
    get.mockResolvedValue({});
    await expect(artifactsApi.listIndex({ page: 1, pageSize: 20 })).rejects.toThrow(/artifacts\.listIndex.*items/);
  });

  it('inbox.loadInbox：畸形响应使小节落 error 态，而不是静默空列表', async () => {
    get.mockResolvedValue({});
    const sections = await loadInbox();
    expect(sections.deployments.status).toBe('error');
    expect(sections.sopClarifications.status).toBe('error');
    expect(sections.sopClarifications.items).toEqual([]);
    const error = (sections.deployments as { error?: unknown }).error;
    expect(error).toBeInstanceOf(PaginationResponseError);
    expect((error as Error).message).toMatch(/inbox\.deployments.*items/);
  });
});
