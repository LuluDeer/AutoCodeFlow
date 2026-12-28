/**
 * C11 员工常用语库 selftest（裸 Node，ts.transpileModule 逐文件求值，无 DOM）。
 *
 * 运行：node src/renderer/employee/prompt-library.selftest.mjs
 * 覆盖：
 *  ① 模型纯函数：新增（默认标题 / 拒绝空正文 / 稳定 id）、更新、删除、搜索；
 *  ② 上限与淘汰：50 条上限淘汰 createdAt 最小的一条并回执 `evicted`；
 *  ③ 坏值清洗：缺 id / 空正文 / 时间戳坏 / 超长裁剪 / 重复 id / 非数组；
 *  ④ 存储：按员工隔离的 key、读写往返、坏 JSON、抛错存储静默降级、无 localStorage 走内存兜底；
 *  ⑤ 组件：点选 onPick 传正文、空态、搜索过滤、存当前输入、删除二次确认、切员工重读、存储抛错不崩；
 *  ⑥ 静态护栏：SessionPaneParts 挂载 PromptLibraryMenu、纯函数层不碰 IPC/网络、zh/en 键位一致。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import React from 'react';
import { createLucideStub, createUiStub } from '../local-agent/selftest-ui-stub.mjs';

const here = dirname(fileURLToPath(import.meta.url));

function loadTsModule(file, deps = {}) {
  const source = readFileSync(file, 'utf8');
  const js = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      jsx: ts.JsxEmit.React,
      esModuleInterop: true,
    },
    fileName: file,
  }).outputText;
  const mod = { exports: {} };
  const requireShim = (spec) => {
    if (Object.prototype.hasOwnProperty.call(deps, spec)) return deps[spec];
    throw new Error(`prompt-library selftest: ${file} 出现未注入依赖 ${spec}`);
  };
  new Function('require', 'module', 'exports', js)(requireShim, mod, mod.exports);
  return mod.exports;
}

const lib = loadTsModule(resolve(here, 'prompt-library.ts'));
const textsZh = loadTsModule(resolve(here, 'prompt-library-texts.ts'), {
  '../i18n': { resolveRendererLocale: () => 'zh' },
});
const textsEn = loadTsModule(resolve(here, 'prompt-library-texts.ts'), {
  '../i18n': { resolveRendererLocale: () => 'en' },
});

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log(`ok - ${name}`);
}

async function testAsync(name, fn) {
  await fn();
  passed += 1;
  console.log(`ok - ${name}`);
}

/** 进程内假存储：可断言 key 与内容，并能注入抛错行为。 */
function makeStorage({ failReads = false, failWrites = false } = {}) {
  const map = new Map();
  return {
    map,
    getItem: (key) => {
      if (failReads) throw new Error('storage disabled');
      return map.has(key) ? map.get(key) : null;
    },
    setItem: (key, value) => {
      if (failWrites) throw new Error('quota exceeded');
      map.set(key, value);
    },
    removeItem: (key) => {
      map.delete(key);
    },
  };
}

function rawEntry(overrides = {}) {
  return {
    id: 'e1',
    title: '周报',
    body: '按周报模板汇报',
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
    ...overrides,
  };
}

// ── ① 模型：新增 / 更新 / 删除 / 搜索 ──────────────────────────────────────
test('默认标题取正文首行；新增生成稳定 id + 双时间戳', () => {
  const result = lib.addPromptEntry([], { body: '  按周报模板汇报\n第二行  ' }, 1_700_000_000_123);
  assert.ok(result.entry, '非空正文应新增成功');
  assert.equal(result.entry.title, '按周报模板汇报');
  assert.equal(result.entry.body, '按周报模板汇报\n第二行', '正文应 trim 但保留多行');
  assert.equal(result.entry.createdAt, 1_700_000_000_123);
  assert.equal(result.entry.updatedAt, 1_700_000_000_123);
  assert.equal(result.entry.id, 'p' + (1_700_000_000_123).toString(36));
  assert.equal(result.entries.length, 1);
  assert.equal(result.evicted, undefined, '未超上限不回执淘汰');
  // 稳定 id：同样 (空列表, now) 得到同样 id（无随机源）。
  const again = lib.addPromptEntry([], { body: '另一条' }, 1_700_000_000_123);
  assert.equal(again.entry.id, result.entry.id);
});

test('新增：显式标题优先；正文为空拒绝且列表原样（不改输入）', () => {
  const before = [rawEntry({ createdAt: 2 })];
  const snapshot = JSON.stringify(before);
  const rejected = lib.addPromptEntry(before, { title: '标题', body: '   \n  ' }, 5);
  assert.equal(rejected.entry, null);
  assert.equal(rejected.rejected, 'empty-body');
  assert.equal(rejected.entries.length, 1);
  assert.equal(JSON.stringify(before), snapshot, '输入数组不得被修改');
  const withTitle = lib.addPromptEntry([], { title: '  巡检清单  ', body: '检查磁盘' }, 7);
  assert.equal(withTitle.entry.title, '巡检清单');
});

test('上限 50：新增第 51 条淘汰 createdAt 最小的一条并回执 evicted', () => {
  const list = Array.from({ length: lib.PROMPT_LIMIT }, (_, i) =>
    rawEntry({ id: `e${i}`, title: `t${i}`, body: `b${i}`, createdAt: 1_000 + i }),
  );
  // 列表顺序应为最新在前（sanitize 已排序）。
  assert.equal(lib.sanitizePromptEntries(list)[0].id, `e${lib.PROMPT_LIMIT - 1}`);
  const result = lib.addPromptEntry(list, { body: '最新的' }, 5_000);
  assert.equal(result.entries.length, lib.PROMPT_LIMIT);
  assert.equal(result.entries[0].id, result.entry.id, '新条目应排最前');
  assert.ok(result.evicted, '超限必须回执被淘汰的一条');
  assert.equal(result.evicted.id, 'e0', '被淘汰的是 createdAt 最小的一条');
  assert.ok(!result.entries.some((e) => e.id === 'e0'), '淘汰后不在列表里');
});

test('更新：改标题/正文换 updatedAt，createdAt 与位置不变；坏输入原样返回', () => {
  const list = lib.sanitizePromptEntries([
    rawEntry({ id: 'a', title: '甲', body: '正文甲', createdAt: 2 }),
    rawEntry({ id: 'b', title: '乙', body: '正文乙', createdAt: 1 }),
  ]);
  const next = lib.updatePromptEntry(list, 'a', { title: ' 甲2 ', body: ' 正文甲2 ' }, 99);
  const updated = next.find((e) => e.id === 'a');
  assert.equal(updated.title, '甲2');
  assert.equal(updated.body, '正文甲2');
  assert.equal(updated.createdAt, 2);
  assert.equal(updated.updatedAt, 99);
  assert.equal(next[0].id, 'a', '按 createdAt 排序，改完不换位置');
  assert.deepEqual(
    lib.updatePromptEntry(list, 'a', { body: '   ' }, 100).map((e) => e.body),
    list.map((e) => e.body),
    '正文改空应拒绝整次更新',
  );
  assert.equal(lib.updatePromptEntry(list, 'nope', { body: 'x' }, 1).length, 2, '不存在的 id 原样返回');
  const keepTitle = lib.updatePromptEntry(list, 'a', { title: '   ' }, 5);
  assert.equal(keepTitle.find((e) => e.id === 'a').title, '甲', '标题改空保留旧标题');
});

test('删除：按 id 移除；未知 id 与新数组（不改输入）', () => {
  const list = lib.sanitizePromptEntries([
    rawEntry({ id: 'a', createdAt: 2 }),
    rawEntry({ id: 'b', createdAt: 1 }),
  ]);
  const snapshot = JSON.stringify(list);
  const next = lib.removePromptEntry(list, 'a');
  assert.deepEqual(next.map((e) => e.id), ['b']);
  assert.equal(JSON.stringify(list), snapshot, '输入数组不得被修改');
  assert.equal(lib.removePromptEntry(list, 'zzz').length, 2);
});

test('搜索：忽略大小写、多词 AND、空白返回全量、无匹配空数组', () => {
  const list = lib.sanitizePromptEntries([
    rawEntry({ id: 'a', title: 'Weekly Report', body: '汇总本周进展', createdAt: 2 }),
    rawEntry({ id: 'b', title: '巡检清单', body: '检查磁盘与进程', createdAt: 1 }),
  ]);
  assert.equal(lib.searchPromptEntries(list, '   ').length, 2, '空白 query 返回全量');
  assert.deepEqual(lib.searchPromptEntries(list, 'weekly').map((e) => e.id), ['a']);
  assert.deepEqual(lib.searchPromptEntries(list, '检查 磁盘').map((e) => e.id), ['b']);
  assert.deepEqual(lib.searchPromptEntries(list, '磁盘 周报').map((e) => e.id), [], 'AND 语义无命中');
  assert.deepEqual(lib.searchPromptEntries(list, 'zzz').map((e) => e.id), []);
  assert.deepEqual(lib.searchPromptEntries(undefined, '周报'), [], '坏列表按空处理，不猜数据');
});

// ── ② 坏值清洗 ───────────────────────────────────────────────────────────────
test('清洗：缺 id / 空正文 / 坏时间戳 / 坏形状丢弃；超长裁剪；重复 id 去重；非数组空', () => {
  const clean = lib.sanitizePromptEntries([
    null,
    'string',
    { title: '无 id', body: 'x', createdAt: 1 },
    rawEntry({ id: 'no-body', body: '   ' }),
    rawEntry({ id: 'bad-time', createdAt: 'yesterday' }),
    rawEntry({ id: 'ok', createdAt: 3 }),
    rawEntry({ id: 'ok', body: '重复 id 后者', createdAt: 4 }),
    rawEntry({ id: 'long', title: 'T'.repeat(200), body: 'B'.repeat(9_000), createdAt: 5 }),
  ]);
  assert.deepEqual(clean.map((e) => e.id), ['long', 'ok']);
  assert.equal(clean[1].body, '按周报模板汇报', '同 id 保留先出现的一条（不是后出现的那条）');
  assert.equal(clean[0].title.length, lib.PROMPT_TITLE_MAX, '超长标题裁剪到上限');
  assert.equal(clean[0].body.length, lib.PROMPT_BODY_MAX, '超长正文裁剪到上限');
  assert.equal(lib.sanitizePromptEntries('not-array').length, 0);
  assert.equal(lib.sanitizePromptEntries(undefined).length, 0);
});

test('清洗后按 createdAt 倒序，稳定排序不交换同时间戳条目', () => {
  const list = lib.sanitizePromptEntries([
    rawEntry({ id: 'a', createdAt: 1 }),
    rawEntry({ id: 'b', createdAt: 3 }),
    rawEntry({ id: 'c', createdAt: 3 }),
    rawEntry({ id: 'd', createdAt: 2 }),
  ]);
  assert.deepEqual(list.map((e) => e.id), ['b', 'c', 'd', 'a']);
});

// ── ③ 存储：每员工隔离 + 降级 ───────────────────────────────────────────────
test('存储 key 按员工隔离；读写往返；员工之间互不可见；空 employeeId 不落盘', () => {
  const storage = makeStorage();
  assert.equal(lib.promptLibraryStorageKey('emp-1'), 'acf.employee.prompts.emp-1');
  assert.notEqual(
    lib.promptLibraryStorageKey('emp-1'),
    lib.promptLibraryStorageKey('emp-2'),
    '不同员工必须是不同 key',
  );
  const written = lib.writePromptLibrary('emp-1', [rawEntry({ id: 'a' })], storage);
  assert.equal(written.length, 1);
  assert.ok(storage.map.has('acf.employee.prompts.emp-1'), '应写入专属 key');
  assert.equal(lib.readPromptLibrary('emp-1', storage)[0].body, '按周报模板汇报');
  assert.equal(lib.readPromptLibrary('emp-2', storage).length, 0, '别的员工读不到');
  lib.writePromptLibrary('emp-2', [rawEntry({ id: 'b', body: '乙的常用语' })], storage);
  assert.equal(lib.readPromptLibrary('emp-1', storage)[0].id, 'a', 'emp-1 不被 emp-2 覆盖');
  assert.equal(lib.readPromptLibrary('', storage).length, 0, '空 employeeId 读空');
  assert.equal(lib.writePromptLibrary('', [rawEntry()], storage).length, 1, '空 id 返回清洗结果');
  assert.ok(!storage.map.has('acf.employee.prompts.'), '空 id 不得落盘');
});

test('坏 JSON / 抛错存储：读取回落空，写入不抛错（静默降级）', () => {
  const storage = makeStorage();
  storage.map.set('acf.employee.prompts.emp-1', '{not json');
  assert.deepEqual(lib.readPromptLibrary('emp-1', storage), []);
  storage.map.set('acf.employee.prompts.emp-1', JSON.stringify({ entries: [] }));
  assert.deepEqual(lib.readPromptLibrary('emp-1', storage), [], '非数组回落空');
  const broken = makeStorage({ failReads: true, failWrites: true });
  assert.deepEqual(lib.readPromptLibrary('emp-1', broken), [], '读抛错不得传播');
  const written = lib.writePromptLibrary('emp-1', [rawEntry({ id: 'x' })], broken);
  assert.equal(written.length, 1, '写抛错仍返回清洗后的列表');
});

test('无 localStorage（裸 Node）：写入走内存兜底，读回一致', () => {
  assert.equal(typeof window, 'undefined', '本测试前提：裸 Node 没有 window');
  const written = lib.writePromptLibrary('emp-node', [rawEntry({ id: 'm1', body: '内存兜底' })]);
  assert.equal(written.length, 1);
  assert.equal(lib.readPromptLibrary('emp-node')[0].body, '内存兜底');
  lib.clearPromptLibrary('emp-node');
  assert.equal(lib.readPromptLibrary('emp-node').length, 0);
});

test('摘要与默认标题：折叠空白 + 截断；空正文给空标题', () => {
  assert.equal(lib.summarizePromptBody('  第一行\n\n第二行  '), '第一行 第二行');
  const long = lib.summarizePromptBody('x'.repeat(200), 10);
  assert.equal(long.length, 10);
  assert.ok(long.endsWith('…'));
  assert.equal(lib.defaultPromptTitle('   \n '), '');
  assert.equal(lib.defaultPromptTitle('\n  只取首行  \n第二行'), '只取首行');
});

// ── ④ 组件行为 ──────────────────────────────────────────────────────────────
function makeHookRunner() {
  const state = new Map();
  let cursor = 0;
  const pending = [];
  const changed = (prev, next) =>
    !prev || !Array.isArray(next) || next.length !== prev.length
    || next.some((value, i) => !Object.is(value, prev[i]));
  const hooks = {
    useState(init) {
      const i = cursor++;
      if (!state.has(i)) state.set(i, typeof init === 'function' ? init() : init);
      return [
        state.get(i),
        (value) => {
          state.set(i, typeof value === 'function' ? value(state.get(i)) : value);
        },
      ];
    },
    useEffect(fn, deps) {
      const i = cursor++;
      const prev = state.get(`fx${i}`);
      if (prev && !changed(prev, deps)) return;
      state.set(`fx${i}`, deps);
      pending.push(fn);
    },
  };
  return {
    hooks,
    render(fn) {
      cursor = 0;
      return fn();
    },
    flush() {
      const list = pending.splice(0);
      for (const fn of list) fn();
    },
  };
}

function walk(node, out = []) {
  if (node === null || node === undefined || typeof node === 'boolean') return out;
  if (Array.isArray(node)) {
    for (const child of node) walk(child, out);
    return out;
  }
  if (typeof node !== 'object') return out;
  out.push(node);
  if (node.props?.children !== undefined) walk(node.props.children, out);
  return out;
}

function textOf(node) {
  if (node === null || node === undefined || typeof node === 'boolean') return '';
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (typeof node === 'object' && node.props) return textOf(node.props.children);
  return '';
}

function byTestId(tree, id) {
  return walk(tree).filter((node) => node.props?.['data-testid'] === id);
}

async function componentTests() {
  const runner = makeHookRunner();
  const reactStub = {
    ...React,
    __esModule: true,
    default: React,
    useState: (...args) => runner.hooks.useState(...args),
    useEffect: (...args) => runner.hooks.useEffect(...args),
  };
  const uiStub = createUiStub(React.createElement);
  const Menu = loadTsModule(resolve(here, 'PromptLibraryMenu.tsx'), {
    react: reactStub,
    'lucide-react': createLucideStub(React.createElement),
    '../ui': uiStub,
    './prompt-library': lib,
    './prompt-library-texts': textsZh,
  }).PromptLibraryMenu;
  assert.equal(typeof Menu, 'function', '应导出 PromptLibraryMenu 组件');

  const storage = makeStorage();
  lib.writePromptLibrary('emp-1', [
    rawEntry({ id: 'p1', title: '周报模板', body: '按周报模板汇报本周进展', createdAt: 2 }),
    rawEntry({ id: 'p2', title: '巡检清单', body: '按巡检清单逐项检查磁盘与进程', createdAt: 1 }),
  ], storage);

  const picks = [];
  const props = { employeeId: 'emp-1', draft: '', onPick: (text) => picks.push(text), storage };
  const render = () => runner.render(() => Menu({ ...props }));

  let tree = render();
  runner.flush();
  tree = render();
  assert.equal(byTestId(tree, 'prompt-library-item').length, 2, '应渲染两条常用语');
  assert.ok(textOf(tree).includes('周报模板'), '列表应展示标题');

  await testAsync('组件：点选常用语 → onPick 收到完整正文（不是摘要）', async () => {
    const item = byTestId(tree, 'prompt-library-item').find((n) => n.props['data-entry-id'] === 'p2');
    assert.ok(item, '应能定位到第二条');
    item.props.onClick();
    assert.deepEqual(picks, ['按巡检清单逐项检查磁盘与进程'], 'onPick 传原始正文');
    tree = render();
  });

  test('组件：空态文案（无常用语时不假装有）', () => {
    const emptyStorage = makeStorage();
    const localRunner = makeHookRunner();
    const Empty = loadTsModule(resolve(here, 'PromptLibraryMenu.tsx'), {
      react: {
        ...React,
        __esModule: true,
        default: React,
        useState: (...args) => localRunner.hooks.useState(...args),
        useEffect: (...args) => localRunner.hooks.useEffect(...args),
      },
      'lucide-react': createLucideStub(React.createElement),
      '../ui': uiStub,
      './prompt-library': lib,
      './prompt-library-texts': textsZh,
    }).PromptLibraryMenu;
    const emptyTree = localRunner.render(() => Empty({
      employeeId: 'emp-empty',
      draft: '',
      onPick: () => {},
      storage: emptyStorage,
    }));
    localRunner.flush();
    const again = localRunner.render(() => Empty({
      employeeId: 'emp-empty',
      draft: '',
      onPick: () => {},
      storage: emptyStorage,
    }));
    const emptyNode = byTestId(again, 'prompt-library-empty')[0];
    assert.ok(emptyNode, '空库应渲染空态');
    assert.ok(textOf(emptyNode).includes('还没有常用语'), '空态文案应是人话');
    assert.equal(byTestId(again, 'prompt-library-item').length, 0);
    void emptyTree;
  });

  await testAsync('组件：搜索过滤（无匹配另有空态，不冒充无常用语）', async () => {
    const search = byTestId(tree, 'prompt-library-search')[0];
    assert.ok(search, '应有搜索框');
    search.props.onChange({ target: { value: '巡检' } });
    tree = render();
    assert.equal(byTestId(tree, 'prompt-library-item').length, 1, '只剩命中项');
    assert.ok(textOf(tree).includes('巡检清单'));
    const search2 = byTestId(tree, 'prompt-library-search')[0];
    search2.props.onChange({ target: { value: 'zzz' } });
    tree = render();
    const noMatch = byTestId(tree, 'prompt-library-no-match')[0];
    assert.ok(noMatch, '无匹配应给 no-match 空态');
    assert.ok(textOf(noMatch).includes('没有匹配的常用语'));
    assert.equal(byTestId(tree, 'prompt-library-empty').length, 0, '有数据但无匹配 ≠ 空库');
    const search3 = byTestId(tree, 'prompt-library-search')[0];
    search3.props.onChange({ target: { value: '' } });
    tree = render();
    assert.equal(byTestId(tree, 'prompt-library-item').length, 2, '清空搜素恢复全量');
  });

  await testAsync('组件：把当前输入存为常用语（落盘到本员工 key，默认标题取首行）', async () => {
    props.draft = '按周报模板汇报\n本周完成了三件事';
    tree = render();
    const save = byTestId(tree, 'prompt-library-save')[0];
    assert.ok(save, '应有保存按钮');
    assert.equal(save.props.disabled, false, '有草稿时可存');
    save.props.onClick();
    tree = render();
    const stored = JSON.parse(storage.map.get('acf.employee.prompts.emp-1'));
    assert.equal(stored.length, 3, '应多出一条');
    assert.equal(stored[0].title, '按周报模板汇报', '默认标题取正文首行');
    assert.equal(stored[0].body, '按周报模板汇报\n本周完成了三件事');
    const notice = byTestId(tree, 'prompt-library-notice')[0];
    assert.ok(notice, '保存后应有回执');
    assert.ok(textOf(notice).includes('已存为常用语'));
    assert.equal(byTestId(tree, 'prompt-library-item').length, 3, '列表应立即出现新条目');
  });

  await testAsync('组件：草稿为空时保存按钮禁用（不落空条目）', async () => {
    props.draft = '   ';
    tree = render();
    const save = byTestId(tree, 'prompt-library-save')[0];
    assert.equal(save.props.disabled, true, '空草稿禁用');
    const before = storage.map.get('acf.employee.prompts.emp-1');
    save.props.onClick();
    assert.equal(storage.map.get('acf.employee.prompts.emp-1'), before, '禁用态点击不得写入');
  });

  await testAsync('组件：删除需二次确认，确认后从存储与列表移除', async () => {
    props.draft = '';
    tree = render();
    const del = byTestId(tree, 'prompt-library-delete').find((n) => n.props['data-entry-id'] === 'p1');
    assert.ok(del, '应能定位删除按钮');
    del.props.onClick();
    tree = render();
    const confirm = byTestId(tree, 'prompt-library-delete-confirm')[0];
    assert.ok(confirm, '第一次点击只进入确认态');
    assert.equal(byTestId(tree, 'prompt-library-item').length, 3, '未确认前不得删除');
    confirm.props.onClick();
    tree = render();
    assert.equal(byTestId(tree, 'prompt-library-item').length, 2, '确认后条目消失');
    const stored = JSON.parse(storage.map.get('acf.employee.prompts.emp-1'));
    assert.ok(!stored.some((e) => e.id === 'p1'), '存储里也应删掉');
  });

  await testAsync('组件：切员工重读（不串号）', async () => {
    lib.writePromptLibrary('emp-2', [rawEntry({ id: 'q1', title: '乙的常用语', body: '乙正文' })], storage);
    props.employeeId = 'emp-2';
    tree = render();
    runner.flush();
    tree = render();
    assert.equal(byTestId(tree, 'prompt-library-item').length, 1);
    assert.ok(textOf(tree).includes('乙的常用语'));
    props.employeeId = 'emp-1';
    tree = render();
    runner.flush();
    tree = render();
    assert.equal(byTestId(tree, 'prompt-library-item').length, 2, '切回 emp-1 只剩自己的两条');
  });

  await testAsync('组件：存储抛错时不崩（只降级，不弹错）', async () => {
    const broken = makeStorage({ failReads: true, failWrites: true });
    const localRunner = makeHookRunner();
    const Broken = loadTsModule(resolve(here, 'PromptLibraryMenu.tsx'), {
      react: {
        ...React,
        __esModule: true,
        default: React,
        useState: (...args) => localRunner.hooks.useState(...args),
        useEffect: (...args) => localRunner.hooks.useEffect(...args),
      },
      'lucide-react': createLucideStub(React.createElement),
      '../ui': uiStub,
      './prompt-library': lib,
      './prompt-library-texts': textsZh,
    }).PromptLibraryMenu;
    const brokenProps = { employeeId: 'emp-broken', draft: '存一条', onPick: () => {}, storage: broken };
    const renderBroken = () => localRunner.render(() => Broken({ ...brokenProps }));
    const t1 = renderBroken();
    localRunner.flush();
    const t2 = renderBroken();
    assert.equal(byTestId(t2, 'prompt-library-item').length, 0, '读不到就空态，不崩');
    assert.ok(byTestId(t2, 'prompt-library-empty')[0]);
    const save = byTestId(t2, 'prompt-library-save')[0];
    save.props.onClick();
    const t3 = renderBroken();
    assert.ok(byTestId(t3, 'prompt-library-notice')[0], '写失败也应有回执，而不是抛错');
    assert.ok(!byTestId(t3, 'prompt-library-empty')[0], '写入后列表应出现该条（内存兜底）');
    void t1;
  });
}

// ── ⑤ 静态护栏 ──────────────────────────────────────────────────────────────
function sourceGuardTests() {
  test('SessionPaneParts 挂载 PromptLibraryMenu，且 history/send 语义未被改动', () => {
    const paneSrc = readFileSync(resolve(here, 'SessionPaneParts.tsx'), 'utf8');
    assert.ok(paneSrc.includes('PromptLibraryMenu'), 'composer 应挂常用语入口');
    assert.ok(paneSrc.includes('employeeId={employeeId}'), '应传 employeeId');
    assert.ok(paneSrc.includes('draft={draft}'), '应传当前草稿');
    assert.ok(paneSrc.includes('onPick={(text) => setDraft(text)}'), '点选应写回草稿');
    assert.ok(paneSrc.includes('pushPromptHistoryEntry'), '最近发送历史不得被替换');
    assert.ok(paneSrc.includes('readPromptHistory'), '最近发送历史读取不得被替换');
    assert.ok(paneSrc.includes("e.key === 'Enter' && !e.shiftKey"), 'Enter 发送语义不得变');
    assert.ok(!paneSrc.includes('window.localStorage'), '页面层不直接操作存储（走模型层）');
  });

  test('模型层不碰 IPC / 网络 / React；文案键 zh/en 严格一致', () => {
    const libSrc = readFileSync(resolve(here, 'prompt-library.ts'), 'utf8');
    for (const banned of ['electronAPI', 'acfConsole', 'fetch(', 'from \'react\'', "require('"]) {
      assert.ok(!libSrc.includes(banned), `模型层不得出现 ${banned}`);
    }
    assert.ok(libSrc.includes('try {') && libSrc.includes('catch'), '存储读写需 try/catch');
    const zh = Object.keys(textsZh.PROMPT_LIBRARY_TEXTS.zh).sort();
    const en = Object.keys(textsEn.PROMPT_LIBRARY_TEXTS.en).sort();
    assert.equal(zh.length, en.length, `键数量不一致 zh=${zh.length} en=${en.length}`);
    for (const key of zh) assert.ok(en.includes(key), `en 缺少键 ${key}`);
    assert.equal(textsEn.tPromptLibrary('prompt.library.button'), 'Common phrases');
  });
}

await componentTests();
sourceGuardTests();

console.log(`prompt-library selftest ok (${passed} tests)`);
