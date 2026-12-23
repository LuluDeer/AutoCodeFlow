/**
 * R31 DEV mock：本地数据占用 / 缓存清理、Git worktree、外部打开工作区文件。
 * 返回形状与 preload 暴露面一致（`{ ok: true, data }` 信封）；不执行任何真实
 * git / shell / 磁盘操作，仅维护内存态供浏览器预览验收。
 */

import type { MockChannelDeps } from './channel-deps';
import { resolveChannelAliases } from './channel-deps';

interface MockWorktreeEntry {
  path: string;
  branch: string;
  head: string;
  bare: boolean;
  detached: boolean;
}

interface MockWorktreeState {
  entries: MockWorktreeEntry[];
  seq: number;
}

const STORAGE_CATEGORIES = [
  'config', 'sessions', 'logs', 'caches', 'interpreters', 'runtime', 'tasks',
] as const;

function buildStorageUsage(cacheBytes: number): Record<string, unknown> {
  const fixed: Record<string, { bytes: number; files: number }> = {
    config: { bytes: 18_432, files: 4 },
    sessions: { bytes: 2_457_600, files: 38 },
    logs: { bytes: 1_048_576, files: 12 },
    caches: { bytes: cacheBytes, files: cacheBytes > 0 ? 24 : 0 },
    interpreters: { bytes: 142_606_336, files: 186 },
    runtime: { bytes: 88_080_384, files: 64 },
    tasks: { bytes: 314_572_800, files: 220 },
  };
  const categories = STORAGE_CATEGORIES.map((category) => ({
    category,
    bytes: fixed[category].bytes,
    files: fixed[category].files,
    truncated: false,  // mutation-residue-ok: dev-mock 夹具固定返回形状，不代表生产派生逻辑
  }));
  return {
    categories,
    totalBytes: categories.reduce((sum, item) => sum + item.bytes, 0),
    truncated: false,  // mutation-residue-ok: dev-mock 夹具固定返回形状，不代表生产派生逻辑
    scannedEntries: 524,
    limits: { maxDepth: 16, maxEntries: 50_000 },
  };
}

function newWorktreeState(): MockWorktreeState {
  return {
    entries: [
      { path: '<workspace>', branch: 'main', head: '7f3a9c2', bare: false, detached: false },
    ],
    seq: 0,
  };
}

export function createRefsChannels(deps: MockChannelDeps): Record<string, unknown> {
  const { state, clone, emitAgent } = resolveChannelAliases(deps);
  let cacheBytes = 73_400_320;
  const worktrees = new Map<string, MockWorktreeState>();

  const worktreeState = (sessionId: string): MockWorktreeState => {
    let current = worktrees.get(sessionId);
    if (!current) {
      current = newWorktreeState();
      worktrees.set(sessionId, current);
    }
    return current;
  };

  const pushAuditStep = (sessionId: string, summary: string, detail: string): string => {
    const session = state.sessions[sessionId];
    const stepId = `mock-worktree-audit-${Date.now()}`;
    if (session) {
      session.steps.push({
        seq: session.steps.length + 1,
        stepId,
        kind: 'system',
        summary,
        detail,
        timestamp: new Date().toISOString(),
      });
      emitAgent({ sessionId, type: 'step', session: clone(session) });
    }
    return stepId;
  };

  return {
    getStorageUsage: async () => ({ ok: true, data: buildStorageUsage(cacheBytes) }),
    clearStorageCache: async () => {
      const removed = cacheBytes;
      cacheBytes = 0;
      return {
        ok: true,
        data: {
          removedBytes: removed,
          items: removed > 0 ? [{ id: 'Cache', bytes: removed, files: 24 }] : [],
          skippedItems: 0,
          failedItems: 0,
          failedEntries: 0,
          skippedEntries: 0,
          truncated: false,  // mutation-residue-ok: dev-mock 夹具固定返回形状，不代表生产派生逻辑
          policy: 'explicit-cache-dirs-only',
        },
      };
    },
    gitWorktree: async (rawInput: unknown) => {
      const input = rawInput !== null && typeof rawInput === 'object'
        ? rawInput as Record<string, unknown>
        : {};
      const sessionId = typeof input.sessionId === 'string' ? input.sessionId.trim() : '';
      if (!sessionId) return { ok: false, error: '缺少会话 ID' };
      if (!state.sessions[sessionId]) return { ok: false, error: '会话不存在' };
      const action = input.action;
      const current = worktreeState(sessionId);
      if (action === 'list') {
        return {
          ok: true,
          data: {
            action: 'list',
            worktrees: clone(current.entries),
            summary: `Git worktree：${current.entries.length} 个`,
          },
        };
      }
      if (action !== 'create' && action !== 'remove') {
        return { ok: false, error: '不支持的 Git worktree 操作' };
      }
      if (state.configState.gitWriteEnabled === false) {
        return { ok: false, error: 'Git 写操作已在设置中关闭' };
      }
      if (action === 'create') {
        const name = typeof input.name === 'string' ? input.name.trim() : '';
        const branch = typeof input.branch === 'string' ? input.branch.trim() : '';
        if (!name) return { ok: false, error: 'worktree 名称必须是字符串' };
        if (!branch) return { ok: false, error: '分支名不能为空' };
        const relPath = `.worktrees/${name}`;
        if (current.entries.some((entry) => entry.path === relPath)) {
          return { ok: false, error: 'worktree 目录已存在' };
        }
        current.entries.push({ path: relPath, branch, head: '7f3a9c2', bare: false, detached: false });
        current.seq += 1;
        const auditStepId = pushAuditStep(
          sessionId,
          `Git worktree 新建：${name}`,
          JSON.stringify({ action: 'create', name, path: relPath, branch }),
        );
        return {
          ok: true,
          data: {
            action: 'create',
            name,
            path: relPath,
            branch,
            summary: `Git worktree 新建：${name}`,
            auditStepId,
            auditOk: true,
          },
        };
      }
      const rawName = typeof input.name === 'string' ? input.name.trim() : '';
      const rawPath = typeof input.path === 'string' ? input.path.trim() : '';
      const name = rawName || rawPath.replace(/^\.worktrees\//, '');
      const relPath = `.worktrees/${name}`;
      const index = current.entries.findIndex((entry) => entry.path === relPath);
      if (!name || index < 0) return { ok: false, error: 'worktree 目录不存在' };
      const [removed] = current.entries.splice(index, 1);
      const auditStepId = pushAuditStep(
        sessionId,
        `Git worktree 移除：${name}`,
        JSON.stringify({ action: 'remove', name, path: relPath, ...(removed.branch ? { branch: removed.branch } : {}) }),
      );
      return {
        ok: true,
        data: {
          action: 'remove',
          name,
          path: relPath,
          ...(removed.branch ? { branch: removed.branch } : {}),
          summary: `Git worktree 移除：${name}`,
          auditStepId,
          auditOk: true,
        },
      };
    },
    openWorkspaceFileExternal: async (rawInput: unknown) => {
      const input = rawInput !== null && typeof rawInput === 'object'
        ? rawInput as Record<string, unknown>
        : {};
      const sessionId = typeof input.sessionId === 'string' ? input.sessionId.trim() : '';
      const relPath = typeof input.relPath === 'string' ? input.relPath.trim() : '';
      if (!sessionId || !state.sessions[sessionId]) return { ok: false, error: 'invalid_session' };
      if (!relPath) return { ok: false, error: 'invalid_relative_path' };
      return { ok: true, data: { opened: true } };
    },
  };
}
