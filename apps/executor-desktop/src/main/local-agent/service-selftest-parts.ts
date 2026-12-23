/**
 * service.selftest 的夹具/用例装配。所有断言仍留在 service.selftest.ts；
 * 这里只搬临时目录、内存替身、服务实例与种子数据的组装代码。
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { LocalSessionStore, normalizeLocalSession } from './session-store';
import { LocalWorkbenchService, type LocalServiceConfigStore } from './service';
import { setSafeStorageLoader, type SafeStorageLike } from '../token-crypto';
import type { LlmClient } from '../agent/runtime';
import type { LocalAgentEvent } from './service';
import type { LocalAgentProviderRecord } from './provider';
import type { LocalSession, LocalSessionStatus } from './types';

export function installServiceSelftestStorageStub(): void {
  setSafeStorageLoader(() => ({
    isEncryptionAvailable: () => true,
    encryptString: (p) => Buffer.from(`enc:${p}`, 'utf8'),
    decryptString: (b) => b.toString('utf8').slice(4),
  } as SafeStorageLike));
}

export function resetServiceSelftestStorageStub(): void {
  setSafeStorageLoader(null);
}

/** 纯内存 store：selftest 不碰磁盘，只验证收敛/读路径的门闩语义。 */
export function memorySessionStore(seed: LocalSession[] = []): LocalSessionStore {
  const rows = new Map<string, LocalSession>();
  for (const s of seed) {
    const normalized = normalizeLocalSession(s);
    rows.set(normalized.id, normalized);
  }
  return {
    list: async () => [...rows.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
    get: async (id: string) => rows.get(id) ?? null,
    save: async (s: LocalSession) => {
      const normalized = normalizeLocalSession(s);
      rows.set(normalized.id, normalized);
      return normalized;
    },
    update: async (id: string, mutate: (s: LocalSession) => void) => {
      const current = rows.get(id);
      if (!current) return null;
      mutate(current);
      const normalized = normalizeLocalSession(current);
      rows.set(id, normalized);
      return normalized;
    },
    delete: async (id: string) => rows.delete(id),
    getWorkspaceApprovalRules: async () => [],
    addWorkspaceApprovalRule: async () => [],
    getSessionsDir: () => '',
  } as unknown as LocalSessionStore;
}

export function staleSeed(id: string, status: LocalSessionStatus, workspaceRoot: string): LocalSession {
  const timestamp = '2026-01-01T00:00:00.000Z';
  return {
    id,
    title: id,
    goal: `goal-${id}`,
    workspaceRoot,
    status,
    createdAt: timestamp,
    updatedAt: timestamp,
    model: 'fake-model',
    steps: [{ seq: 1, kind: 'user', summary: `goal-${id}`, detail: `goal-${id}`, timestamp }],
    approvals: [{
      key: `a-${id}`, title: '待审批', detail: '', createdAt: timestamp,
      status: 'pending', tool: 'local.trialRun',
    }],
  };
}

export const PLAN = JSON.stringify({
  files: [
    { path: 'main.js', content: "require('fs').writeFileSync('out.txt','fine');" },
    { path: 'verify.js', content: "if (require('fs').readFileSync('out.txt','utf8') !== 'fine') process.exit(2);" },
  ],
  entry: { interpreter: 'node', path: 'main.js' },
  notes: 'service selftest',
});

export function memoryConfig(): LocalServiceConfigStore & { rows: LocalAgentProviderRecord[] } {
  const rows: LocalAgentProviderRecord[] = [];
  return {
    rows,
    getLocalAgentProviders: () => rows.map((r) => ({ ...r })),
    setLocalAgentProviders: (next) => { rows.splice(0, rows.length, ...next.map((r) => ({ ...r }))); },
    get: (key: string) => key === 'agentPermissionProfile' ? 'standard' : undefined,
  };
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function waitUntil(predicate: () => boolean | Promise<boolean>, label: string): Promise<void> {
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await sleep(10);
  }
  throw new Error(`waitUntil timeout: ${label}`);
}

export interface BasicServiceHarness {
  ws: string;
  configStore: LocalServiceConfigStore & { rows: LocalAgentProviderRecord[] };
  prompts: string[];
  llm: LlmClient;
  service: LocalWorkbenchService;
  events: LocalAgentEvent[];
  off: () => void;
}

export function createBasicServiceHarness(base: string): BasicServiceHarness {
  const ws = fs.mkdtempSync(path.join(base, 'ws-'));
  const store = new LocalSessionStore(base);
  const configStore = memoryConfig();
  const prompts: string[] = [];
  const llm: LlmClient = {
    chat: async ({ messages }) => {
      prompts.push(messages.map((m) => String(m.content)).join('\n'));
      return { ok: true, content: PLAN };
    },
  };
  const service = new LocalWorkbenchService({
    store, configStore, llmFactory: () => llm, approvalRequired: false,
  });
  const events: LocalAgentEvent[] = [];
  const off = service.subscribe((e) => events.push(e));
  return { ws, configStore, prompts, llm, service, events, off };
}

export interface StaleServiceHarness {
  staleWs: string;
  seed: LocalSession[];
  svc: LocalWorkbenchService;
}

export function createStaleServiceHarness(base: string): StaleServiceHarness {
  const staleWs = fs.mkdtempSync(path.join(base, 'ws-stale-'));
  const seed: LocalSession[] = [
    staleSeed('s-running', 'running', staleWs),
    staleSeed('s-waiting', 'waiting_approval', staleWs),
    staleSeed('s-ok', 'succeeded', staleWs),
    staleSeed('s-fail', 'failed', staleWs),
    staleSeed('s-cancel', 'cancelled', staleWs),
    staleSeed('s-idle', 'idle', staleWs),
  ];
  const svc = new LocalWorkbenchService({
    store: memorySessionStore(seed), configStore: { get: () => undefined, getLocalAgentProviders: () => [], setLocalAgentProviders: () => {} },
    llmFactory: undefined, approvalRequired: false,
    now: () => '2026-11-29T04:00:00.000Z',
  });
  return { staleWs, seed, svc };
}

export interface RaceServiceHarness {
  staleWs: string;
  raced: LocalWorkbenchService;
}

export function createRaceServiceHarness(base: string, llm: LlmClient): RaceServiceHarness {
  const staleWs = fs.mkdtempSync(path.join(base, 'ws-race-'));
  const raced = new LocalWorkbenchService({
    store: memorySessionStore([staleSeed('s-race', 'running', staleWs)]),
    configStore: memoryConfig(), llmFactory: () => llm, approvalRequired: false,
    now: () => '2026-11-29T04:05:00.000Z',
  });
  return { staleWs, raced };
}

export interface PermissionServiceHarness {
  wsPerm: string;
  permStore: LocalSessionStore;
  permPrompts: string[];
  permEvents: LocalAgentEvent[];
  permSvc: LocalWorkbenchService;
  idleSession: LocalSession;
}

export async function createPermissionServiceHarness(base: string): Promise<PermissionServiceHarness> {
  const basePerm = fs.mkdtempSync(path.join(base, 'ws-perm-'));
  const wsPerm = fs.mkdtempSync(path.join(basePerm, 'ws-'));
  const permStore = new LocalSessionStore(basePerm);
  const permPrompts: string[] = [];
  const permLlm: LlmClient = {
    chat: async ({ messages }) => {
      permPrompts.push(messages.map((m) => String(m.content)).join('\n'));
      return { ok: true, content: PLAN };
    },
  };
  const permEvents: LocalAgentEvent[] = [];
  const permSvc = new LocalWorkbenchService({
    store: permStore,
    configStore: memoryConfig(),
    llmFactory: () => permLlm,
    approvalRequired: true,
  });
  permSvc.subscribe((ev) => { permEvents.push(ev); });

  const idleSession: LocalSession = {
    id: 'sess-perm-1',
    title: '权限模式测试',
    goal: '产出 out.txt',
    workspaceRoot: wsPerm,
    status: 'idle',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    model: 'fake-model',
    steps: [{
      seq: 1, kind: 'user', summary: '产出 out.txt', detail: '产出 out.txt',
      timestamp: '2026-01-01T00:00:00.000Z',
    }],
    approvals: [],
  };
  await permStore.save(idleSession);
  return { wsPerm, permStore, permPrompts, permEvents, permSvc, idleSession };
}
