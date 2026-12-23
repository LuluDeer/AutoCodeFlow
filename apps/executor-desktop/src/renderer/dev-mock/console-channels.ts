/**
 * 平台控制台 / 个人节点 channel（从 dev-mock-api.ts 抽出）。
 */

import type { MockChannelDeps } from './channel-deps';
import { resolveChannelAliases } from './channel-deps';

export function createConsoleChannels(deps: MockChannelDeps): Record<string, unknown> {
  const { state, iso, clone } = resolveChannelAliases(deps);

  return {
    acfConsole: {
      login: async (payload?: { username?: string }) => {
        state.consoleSession = {
          username: payload?.username || 'zou.admin',
          role: 'admin',
          expiresAt: Date.now() + 86400_000,
          authenticated: true,
        };
        return { ok: true, data: clone(state.consoleSession) };
      },
      logout: async () => {
        state.consoleSession = null;
        return { ok: true, data: true };
      },
      getSession: async () => ({ ok: true, data: state.consoleSession ? clone(state.consoleSession) : null }),
      listPendingApprovals: async () => ({ ok: true, data: clone(state.consoleApprovals) }),
      decideApproval: async (input: { key: string }) => {
        state.consoleApprovals = state.consoleApprovals.filter((a) => a.key !== input.key);
        return { ok: true, data: true };
      },
      listSopDrafts: async () => ({
        ok: true,
        data: [
          {
            id: 'sop-1',
            slug: 'ticket-auto-triage',
            title: '工单自动分流与初筛',
            currentVersion: 'v2.3',
            status: 'draft',
            updatedAt: iso(-3600_000),
            createdBy: 'zou.admin',
          },
          {
            id: 'sop-2',
            slug: 'nightly-db-backup',
            title: '夜间数据库巡检与归档',
            currentVersion: 'v1.8',
            status: 'published',
            updatedAt: iso(-86400_000),
            createdBy: 'ops.bot',
          },
        ],
      }),
      publishSop: async () => ({ ok: true, data: true }),
      assignSop: async () => ({ ok: true, data: true }),
      listExecutors: async () => ({
        ok: true,
        data: [
          { id: 'exec-mac-01', name: 'MacBook-Pro-Studio', address: '192.168.1.42:18080', status: 'online' },
          { id: 'exec-linux-02', name: 'Build-Runner-BJ01', address: '10.0.4.18:18080', status: 'online' },
        ],
      }),
      listProjects: async () => ({
        ok: true,
        data: [
          { id: 'proj-acf', name: 'AutoCodeFlow Core', description: '桌面端与调度控制面主仓库', createdAt: iso(-2592000_000), updatedAt: iso(-1800_000) },
          { id: 'proj-fin', name: 'Finance Automation', description: '发票核对与自动对账流水线', createdAt: iso(-1296000_000), updatedAt: iso(-43200_000) },
        ],
      }),
      getSystemConfig: async () => ({ ok: true, data: { region: 'cn-beijing', maxParallelJobs: 16 } }),
      testConnection: async () => ({ ok: true, data: { latencyMs: 24 } }),
      registerForUser: async () => ({ ok: true, data: true }),
      listMyExecutors: async () => ({
        ok: true,
        data: [
          { id: 'exec-mac-01', name: 'MacBook-Pro-Studio', address: '192.168.1.42:18080', status: 'online', bound: true },
        ],
      }),
      requestBinding: async () => ({ ok: true, data: true }),
      startEmployeeSession: async () => ({ ok: true, data: { sessionId: 'emp-sess-new' } }),
    },

    personalNode: {
      getStatus: async () => ({
        ok: true,
        data: {
          state: 'online',
          nodeId: 'node-mac-studio-01',
          fingerprintTail: '9f4a2c',
          lastHeartbeatAt: iso(-12_000),
          lastError: null,
          clientVersion: '1.12.4',
        },
      }),
      reconnect: async () => ({ ok: true, data: true }),
      onChanged: () => () => {},
    },
  };
}
