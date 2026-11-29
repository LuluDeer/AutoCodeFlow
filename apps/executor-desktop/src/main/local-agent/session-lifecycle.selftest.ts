/**
 * 会话留存自检：store/service 真临时目录落盘 + renderer api 纯函数与 localStorage 兜底。
 * 运行：esbuild 打包后 node 执行（见报告命令）。
 */
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import { LocalSessionStore } from './session-store';
import { LocalWorkbenchService, buildSessionExport } from './service';
import type { LocalSession } from './types';
import {
  buildSessionExport as buildRendererExport,
  filterSessionsByQuery,
  sessionExportFileName,
  listSessions as apiListSessions,
  renameSession as apiRename,
  restoreSession as apiRestore,
  softDeleteSession as apiSoftDelete,
} from '../../renderer/local-agent/api';

function makeSession(id: string, overrides: Partial<LocalSession> = {}): LocalSession {
  const now = new Date().toISOString();
  return {
    id, title: '原始标题', goal: '统计代码行数', workspaceRoot: os.tmpdir(), status: 'succeeded',
    createdAt: now, updatedAt: now, model: 'fake-model', steps: [{
      seq: 1, kind: 'assistant', summary: '共 42 行', detail: 'report.md 已写入', timestamp: now,
    }], approvals: [{
      key: 'k1', title: '审批', detail: 'd', createdAt: now, status: 'granted',
    }],
    ...overrides,
  };
}

function memoryStorage(): Storage {
  const rows = new Map<string, string>();
  return {
    get length() { return rows.size; },
    clear: () => rows.clear(),
    getItem: (k: string) => rows.get(k) ?? null,
    key: (i: number) => [...rows.keys()][i] ?? null,
    removeItem: (k: string) => { rows.delete(k); },
    setItem: (k: string, v: string) => { rows.set(k, String(v)); },
  } as Storage;
}

async function main(): Promise<void> {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'session-retain-selftest-'));
  try {
    const store = new LocalSessionStore(base);
    const configStore = {
      get: () => undefined,
      getLocalAgentProviders: () => [],
    } as unknown as ConstructorParameters<typeof LocalWorkbenchService>[0]['configStore'];
    const service = new LocalWorkbenchService({ store, configStore, approvalRequired: false });

    const session = makeSession(randomUUID(), {
      steps: [{
        seq: 1, kind: 'assistant', summary: '共 42 行', timestamp: new Date().toISOString(),
        usage: { promptTokens: 12, completionTokens: 3, totalTokens: 15, costUsd: 0.01 },
      } as LocalSession['steps'][number]],
    } as Partial<LocalSession>);
    await store.save(session);

    // ① 重命名落盘 + 新实例可见
    const renamed = await service.renameSession(session.id, '  新标题  ');
    assert.equal(renamed.title, '新标题');
    assert.equal((await new LocalSessionStore(base).get(session.id))?.title, '新标题');
    await assert.rejects(() => service.renameSession(session.id, '   '), /不能为空/);

    // ② usage 投影跨重启保留（desk-ctx 契约）
    const reloaded = await new LocalSessionStore(base).get(session.id);
    assert.deepEqual((reloaded!.steps[0] as { usage?: unknown }).usage,
      { promptTokens: 12, completionTokens: 3, totalTokens: 15, costUsd: 0.01 });

    // ③ 软删除：默认列表隐藏、可恢复、彻底删除才物理删
    assert.deepEqual(await service.softDeleteSession(session.id), { deleted: true });
    assert.equal((await store.list()).length, 0);
    const deleted = (await store.listIncludingDeleted())[0] as { deletedAt?: string };
    assert.ok(deleted?.deletedAt, 'soft delete 必须标记 deletedAt');
    assert.ok(await store.get(session.id), '软删除后文件仍在');
    assert.deepEqual(await service.restoreSession(session.id), { restored: true });
    assert.equal((await store.list()).length, 1);
    assert.equal((await store.listIncludingDeleted())[0].deletedAt, undefined);

    // ④ 导出 JSON 结构：goal/模型/工作区/全部 steps/approvals/结论/时间戳，无 apiKey
    const exported = buildSessionExport(await store.get(session.id) as Parameters<typeof buildSessionExport>[0]);
    assert.equal(exported.format, 'auto-code-flow-local-session');
    assert.equal(exported.version, 1);
    assert.equal(exported.goal, '统计代码行数');
    assert.equal(exported.workspaceRoot, os.tmpdir());
    assert.equal(exported.model, 'fake-model');
    assert.equal(exported.steps.length, 1);
    assert.equal(exported.approvals.length, 1);
    assert.equal(exported.conclusion?.summary, '共 42 行');
    assert.ok(exported.createdAt && exported.updatedAt && exported.exportedAt);
    assert.equal(JSON.stringify(exported).includes('apiKey'), false);
    assert.equal(exported.steps[0].kind, 'assistant');

    // ⑤ 彻底删除：文件消失
    assert.deepEqual(await service.purgeSession(session.id), { deleted: true });
    assert.equal(await store.get(session.id), null);

    // ⑥ renderer 纯函数：搜索过滤（标题/goal）、文件名、导出白名单
    const items = [makeSession('a', { title: '周报汇总' }), makeSession('b', { title: 'x', goal: '周报' }), makeSession('c')];
    assert.deepEqual(filterSessionsByQuery(items, '周报').map((s) => s.id), ['a', 'b']);
    assert.deepEqual(filterSessionsByQuery(items, '   '), items);
    const file = sessionExportFileName('周报 / 汇总:*?', new Date('2026-11-29T00:00:00.000Z'));
    assert.match(file, /^local-session-2026-11-29-周报-汇总\.json$/);
    const rendererExport = buildRendererExport({ ...makeSession('d'), apiKey: 'sk-secret' } as never);
    assert.equal(JSON.stringify(rendererExport).includes('sk-secret'), false);

    // ⑦ renderer 无新桥时 localStorage 兜底：改名/软删/恢复/刷新后仍在
    const wire = makeSession('wire-1', { title: '原始标题' });
    const storage = memoryStorage();
    Object.assign(globalThis, {
      localStorage: storage,
      window: { electronAPI: { listSessions: async () => ({ ok: true, data: [wire] }) } },
    });
    assert.equal((await apiListSessions()).length, 1);
    await apiRename('wire-1', '改名成功');
    assert.equal((await apiListSessions())[0].title, '改名成功');
    assert.equal(JSON.parse(storage.getItem('localwb.session.meta.v1')!)['wire-1'].title, '改名成功');
    await apiSoftDelete('wire-1');
    assert.equal((await apiListSessions()).length, 0);
    const withDeleted = await apiListSessions({ includeDeleted: true });
    assert.equal(withDeleted.length, 1);
    assert.ok(withDeleted[0].deletedAt);
    await apiRestore('wire-1');
    assert.equal((await apiListSessions()).length, 1);

    console.log('session-lifecycle selftest ok');
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
}

main().catch((err) => { console.error(err); process.exitCode = 1; });
