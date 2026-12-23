/**
 * 会话列表过滤纯函数自检（内存替身，不跑 tsc/vite/electron）：
 * 直接 transpile api.ts 后断言 query / status / 组合过滤与计数分支。
 *
 * 运行：node apps/executor-desktop/src/renderer/local-agent/__tests__/session-filter.selftest.mjs
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const ts = (await import('typescript')).default;
const apiPath = resolve(import.meta.dirname, '..', 'api.ts');
const js = ts.transpileModule(readFileSync(apiPath, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  fileName: 'api.ts',
}).outputText;
const mod = { exports: {} };
// 纯过滤函数不触碰 IPC / view-model；导入模块只需存在，不需要真实实现。
const requireShim = (spec) => {
  if (spec === '../ipc-error' || spec === './view-model') return {};
  if (spec === './workspace-dir-api') return {};
  throw new Error(`session-filter selftest 出现未预期依赖 ${spec}`);
};
new Function('exports', 'module', 'require', js)(mod.exports, mod, requireShim);
const api = mod.exports;

const s = (id, title, goal, status) => ({
  id, title, goal, status, workspaceRoot: '/tmp/ws',
  createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
  model: 'qa', steps: [], approvals: [],
});
const all = [
  s('w', '审批单', '写入 RELEASE.md', 'waiting_approval'),
  s('f', '失败汇总', 'spawn ENOENT', 'failed'),
  s('d', '发布说明', '写文档', 'succeeded'),
  s('r', '运行中', '执行中', 'running'),
  s('q', '排队任务', '待续跑', 'queued'),
  s('c', '已取消', '中止', 'cancelled'),
];

// ① 空 query / all 原样返回（同一引用，不复制、不重排）
assert.equal(api.filterSessionsByQuery(all, '   '), all);
assert.equal(api.filterSessionsByStatus(all, 'all'), all);
assert.equal(api.filterSessionsByQueryAndStatus(all, '', 'all'), all);

// ② query 匹配 title / goal，大小写不敏感且忽略首尾空白
assert.deepEqual(api.filterSessionsByQuery(all, '  RELEASE  ').map((x) => x.id), ['w']);
assert.deepEqual(api.filterSessionsByQuery(all, 'enoent').map((x) => x.id), ['f']);
assert.deepEqual(api.filterSessionsByQuery(all, 'zzzzz-no-match').map((x) => x.id), []);

// ③ 状态筛选只保留精确状态，不把 running/queued/cancelled 混进来
assert.deepEqual(api.filterSessionsByStatus(all, 'waiting_approval').map((x) => x.id), ['w']);
assert.deepEqual(api.filterSessionsByStatus(all, 'failed').map((x) => x.id), ['f']);
assert.deepEqual(api.filterSessionsByStatus(all, 'succeeded').map((x) => x.id), ['d']);

// ④ query 与状态取交集：先搜到「写」字，再分别按状态过滤
assert.deepEqual(api.filterSessionsByQueryAndStatus(all, '写', 'waiting_approval').map((x) => x.id), ['w']);
assert.deepEqual(api.filterSessionsByQueryAndStatus(all, '写', 'succeeded').map((x) => x.id), ['d']);
assert.deepEqual(api.filterSessionsByQueryAndStatus(all, '写', 'failed').map((x) => x.id), []);
assert.deepEqual(api.filterSessionsByQueryAndStatus(all, 'zzzzz-no-match', 'all').map((x) => x.id), []);

// ⑤ 计数：all=传入列表长度，三档精确计数，其它状态不计数
assert.deepEqual(api.sessionStatusCounts(all), {
  all: 6, waiting_approval: 1, failed: 1, succeeded: 1,
});
const searched = api.filterSessionsByQuery(all, '写');
assert.deepEqual(api.sessionStatusCounts(searched), {
  all: 2, waiting_approval: 1, failed: 0, succeeded: 1,
});

console.log('session-filter.selftest OK');
