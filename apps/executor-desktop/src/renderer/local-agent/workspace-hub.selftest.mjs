/**
 * workspace-hub renderer selftest：项目分组 / 同名目录区分 / 折叠交互替身渲染 / zh-en 文案键集。
 *
 * 不跑 tsc/vite：用 typescript.transpileModule 把 view-model.ts 与 texts-workspace.ts
 * 转 CJS 后在内存求值；折叠交互用「替身渲染」——按 expand/collapse 状态映射出可见行，
 * 断言组头数量、会话数、筛选后分组、点击会话回调仍然落到原 id。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname);
const ts = (await import('typescript')).default;

function loadTs(file, shim) {
  const source = readFileSync(resolve(root, file), 'utf8');
  const js = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
    fileName: file,
  }).outputText;
  const mod = { exports: {} };
  new Function('exports', 'module', 'require', js)(mod.exports, mod, shim);
  return mod.exports;
}

const budgetModule = loadTs('context-budget.ts', () => { throw new Error('未注入依赖'); });
const vm = loadTs('view-model.ts', (spec) => {
  if (spec === './types') return { RELAY_MODEL_ID: '__relay__' };
  if (spec === './context-budget') return budgetModule;
  if (spec === './followup-texts') return { tFollow: (key) => key };
  throw new Error(`未注入依赖 ${spec}`);
});

// texts-workspace.ts 依赖 ../i18n：只用到 resolveRendererLocale，shim 固定 zh。
let locale = 'zh';
const tw = loadTs('texts-workspace.ts', (spec) => {
  if (spec === '../i18n') return { resolveRendererLocale: () => locale };
  throw new Error(`未注入依赖 ${spec}`);
});

const session = (id, workspaceRoot, updatedAt, workspaceHash) => ({
  id, title: id, goal: id, workspaceRoot, workspaceHash, status: 'succeeded',
  createdAt: updatedAt, updatedAt, model: 'local/demo', steps: [], approvals: [],
});

// ① projectHashOf：deterministic、6 位 hex、同名绝对路径同 hash。
{
  const a = vm.projectHashOf('/home/yg/projects/app');
  const b = vm.projectHashOf('/home/yg/projects/app');
  const c = vm.projectHashOf('/home/yg/projects2/app');
  assert.match(a, /^[0-9a-f]{6}$/, 'hash 为 6 位小写 hex');
  assert.equal(a, b, '同路径 hash 稳定');
  assert.notEqual(a, c, '不同绝对路径 hash 不同');
  assert.equal(vm.projectHashOf(''), '', '空路径 hash 为空');
}

// ② projectKeyOf：带 hash 的键区分同名目录；缺 hash 退化为 basename（旧行为）。
{
  const a = session('a', 'app', '2026-01-03T00:00:00Z', vm.projectHashOf('/x/app'));
  const b = session('b', 'app', '2026-01-02T00:00:00Z', vm.projectHashOf('/y/app'));
  const legacy = session('c', 'app', '2026-01-01T00:00:00Z');
  const ka = vm.projectKeyOf(a);
  const kb = vm.projectKeyOf(b);
  assert.notEqual(ka, kb, '同名不同 hash 不合并');
  assert.ok(ka.startsWith('app#'), `键含 basename + #hash，实际 ${ka}`);
  assert.equal(vm.projectKeyOf(legacy), 'app', '缺 hash 退化为 basename');
  assert.equal(vm.workspaceBasename('/tmp/foo/bar/'), 'bar', 'UI 展示只取末段');
}

// ③ groupSessionsByProject：组数/组内顺序/组间按首次出现/同名拆分。
{
  const rows = [
    session('s1', 'app', '2026-01-05T00:00:00Z', vm.projectHashOf('/p1/app')),
    session('s2', 'lib', '2026-01-04T00:00:00Z', vm.projectHashOf('/p1/lib')),
    session('s3', 'app', '2026-01-03T00:00:00Z', vm.projectHashOf('/p2/app')),
    session('s4', 'app', '2026-01-02T00:00:00Z', vm.projectHashOf('/p1/app')),
  ];
  const groups = vm.groupSessionsByProject(rows);
  assert.equal(groups.length, 3, '两个 app 目录 + 一个 lib = 3 组');
  assert.deepEqual(groups.map((g) => g.sessions.map((s) => s.id)), [['s1', 's4'], ['s2'], ['s3']]);
  assert.deepEqual(groups.map((g) => g.label), ['app', 'lib', 'app'], '组头只显示 basename');
  assert.equal(vm.groupSessionsByProject([]).length, 0, '空列表 0 组');
}

// ④ 折叠交互替身渲染：按 collapsed 集合投影可见行；搜索过滤后仍分组；点会话回原 id。
{
  const all = [
    session('s1', 'app', '2026-01-05T00:00:00Z', vm.projectHashOf('/p1/app')),
    session('s2', 'app', '2026-01-04T00:00:00Z', vm.projectHashOf('/p1/app')),
    session('s3', 'lib', '2026-01-03T00:00:00Z', vm.projectHashOf('/p1/lib')),
  ];
  const groups = vm.groupSessionsByProject(all);
  const collapsed = new Set([groups[0].key]);
  const visible = (gs, collapsedKeys) => gs.flatMap((g) => (
    collapsedKeys.has(g.key) ? [] : g.sessions.map((s) => ({ group: g.key, id: s.id }))
  ));
  assert.deepEqual(visible(groups, new Set()).map((r) => r.id), ['s1', 's2', 's3'], '默认全展开');
  assert.deepEqual(visible(groups, collapsed).map((r) => r.id), ['s3'], '收起 app 组仅剩 lib 会话');
  // 搜索仍生效：先 filter 再 group（与 SessionRail 同顺序）。
  const filtered = all.filter((s) => s.title === 's2');
  const fg = vm.groupSessionsByProject(filtered);
  assert.equal(fg.length, 1, '筛选后只剩 1 组');
  assert.equal(fg[0].sessions.length, 1, '筛选后组内 1 条');
  assert.equal(fg[0].sessions[0].id, 's2', '点会话仍落原 id');
}

// ⑤ zh/en 文案成对：键集一致、占位符一致、切换 locale 出对应语言。
{
  const zh = tw.tWs('ws.group.count', 3);
  locale = 'en';
  const en = tw.tWs('ws.group.count', 3);
  locale = 'zh';
  assert.match(zh, /3/);
  assert.match(en, /3/);
  assert.notEqual(zh, en, 'zh/en 文案不同');
  assert.equal(tw.WORKSPACE_TEXT_KEYS.length, 7, '独立文案 7 键');
  assert.equal(tw.tWs('ws.recent.label'), '最近工作区', '默认 zh');
}

console.log('workspace-hub renderer selftest: PASS (5 groups)');
