/**
 * R34 P2-10 自检：自定义 slash 命令目录 → composer。
 *
 * 覆盖：workspace target 编码（纯 JS base64url，不依赖 Node Buffer）、user/workspace 拉取与合并、
 * config.template → slashCommandsFrom → applySlashCommand 的真实模板注入、hint 不进模板/草稿、
 * 无命令与桥失败时的中英文 fallback、无效项跳过、hook 竞态（A 晚到不覆盖 B）/会话切换重取、
 * buildConversationProps 与 LocalWorkbench 的 slashCatalog 接线。
 *
 * node 直接跑；React 用最小 hook 替身，不依赖 DOM / Electron（内存替身，非真浏览器）。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve, win32 } from 'node:path';

const here = resolve(import.meta.dirname);
const ts = (await import('typescript')).default;

function loadModule(file, deps = {}, locale = 'zh') {
  const js = ts.transpileModule(readFileSync(file, 'utf8'), {
    fileName: file,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      jsx: ts.JsxEmit.ReactJSX,
    },
  }).outputText;
  const mod = { exports: {} };
  new Function('exports', 'module', 'require', js)(mod.exports, mod, (spec) => {
    if (Object.prototype.hasOwnProperty.call(deps, spec)) return deps[spec];
    if (spec === '../../i18n') return { resolveRendererLocale: () => locale };
    throw new Error(`use-command-catalog selftest: unexpected dep ${spec}`);
  });
  return mod.exports;
}

const mention = loadModule(resolve(here, 'mention.ts'), {}, 'zh');
const mentionEn = loadModule(resolve(here, 'mention.ts'), {}, 'en');
const slashApply = loadModule(resolve(here, 'slash-apply.ts'));

function createReactHarness() {
  const stateSlots = [];
  const refSlots = [];
  const effectDeps = [];
  const cleanups = [];
  let cursor = 0;
  let pending = [];
  let dirty = false;

  const react = {
    __esModule: true,
    useState(initial) {
      const i = cursor;
      cursor += 1;
      if (!(i in stateSlots)) stateSlots[i] = typeof initial === 'function' ? initial() : initial;
      return [stateSlots[i], (next) => {
        const value = typeof next === 'function' ? next(stateSlots[i]) : next;
        if (!Object.is(value, stateSlots[i])) {
          stateSlots[i] = value;
          dirty = true;
        }
      }];
    },
    useRef(initial) {
      const i = cursor;
      cursor += 1;
      if (!(i in refSlots)) refSlots[i] = { current: initial };
      return refSlots[i];
    },
    useEffect(fn, deps) {
      const i = cursor;
      cursor += 1;
      const prev = effectDeps[i];
      const changed = !prev || !Array.isArray(deps)
        || deps.length !== prev.length
        || deps.some((value, k) => !Object.is(value, prev[k]));
      if (!changed) return;
      effectDeps[i] = deps;
      pending.push({ i, fn });
    },
  };

  return {
    react,
    begin(render) {
      cursor = 0;
      pending = [];
      dirty = false;
      const value = render();
      const queued = pending;
      pending = [];
      for (const { i, fn } of queued) {
        if (typeof cleanups[i] === 'function') cleanups[i]();
        const cleanup = fn();
        cleanups[i] = typeof cleanup === 'function' ? cleanup : null;
      }
      return value;
    },
    isDirty() { return dirty; },
  };
}

const tick = () => new Promise((done) => setImmediate(done));

async function settle(harness, render) {
  for (let pass = 0; pass < 12; pass += 1) {
    const value = harness.begin(render);
    await tick();
    if (!harness.isDirty()) return value;
  }
  throw new Error('useCommandCatalog selftest: hook did not settle');
}

const catalog = loadModule(resolve(here, 'use-command-catalog.ts'), { react: createReactHarness().react });

// ① 纯 JS base64url：与 Node Buffer 同编码；不依赖 Buffer 全局
const nodeB64 = (value) => Buffer.from(value, 'utf8').toString('base64url');
for (const sample of ['', 'a', 'ab', 'abc', '/Users/zou/project/AutoCodeFlow', '/Users/zou/项目/工作区 🚀']) {
  assert.equal(catalog.base64UrlEncode(sample), nodeB64(sample), `base64url 与 Node Buffer 一致：${sample}`);
}
assert.ok(!catalog.base64UrlEncode('a?b').includes('='), 'base64url 无 padding');
const bufferFreeExpected = nodeB64('/tmp/无Buffer路径');
const savedBuffer = globalThis.Buffer;
try {
  globalThis.Buffer = undefined;
  assert.equal(catalog.encodeWorkspaceTarget('/tmp/无Buffer路径'), `ws-${bufferFreeExpected}`, 'Buffer 全局缺席时 target 编码仍可用');
} finally {
  globalThis.Buffer = savedBuffer;
}
assert.ok(!/\bBuffer\s*\./.test(readFileSync(resolve(here, 'use-command-catalog.ts'), 'utf8')), '源码不调用 Node Buffer');

// ② target = 'ws-' + base64url(path.resolve(root))，与 main 同编码（POSIX / Windows / UNC）
const nodePath = await import('node:path');
for (const sample of ['/Users/zou/project/AutoCodeFlow', '/Users/zou/project/AutoCodeFlow/', '/tmp/a/../b/./c', '/', '/tmp/空 格/项目']) {
  assert.equal(
    catalog.encodeWorkspaceTarget(sample),
    `ws-${nodeB64(nodePath.resolve(sample))}`,
    `POSIX target 与 path.resolve 同编码：${sample}`,
  );
}
for (const sample of ['C:\\Users\\zou\\项目\\', 'C:/Users/zou/../zou/App', 'D:\\work\\a\\..\\b', 'c:/Users/zou/..']) {
  assert.equal(
    catalog.encodeWorkspaceTarget(sample),
    `ws-${nodeB64(win32.resolve(sample))}`,
    `Windows target 与 path.win32.resolve 同编码：${sample}`,
  );
}
for (const unc of ['\\\\server\\share\\dir\\..', '\\\\server\\share\\dir', '\\\\server\\share']) {
  assert.equal(catalog.encodeWorkspaceTarget(unc), `ws-${nodeB64(win32.resolve(unc))}`, `UNC target 同编码：${unc}`);
}
assert.equal(catalog.encodeWorkspaceTarget('relative/ws'), null, '相对路径不猜 cwd（只拉 user scope）');
assert.equal(catalog.encodeWorkspaceTarget(''), null, '空 root 不产生 workspace target');

// ③ 假桥：user + workspace 两个 scope；workspace 同名覆盖；无效/停用项跳过
const workspaceRoot = '/Users/zou/project/工作区/';
const wsTarget = `ws-${nodeB64(nodePath.resolve(workspaceRoot))}`;
const userEnvelope = {
  ok: true,
  data: [
    {
      id: 't:local-user:deploy', name: 'Deploy', description: '用户发布', enabled: true, status: 'active',
      config: { template: '用户模板：请执行发布流程', hint: '仅提示' },
    },
    {
      id: 't:local-user:review', name: 'Review', description: '审查', enabled: true, status: 'active',
      config: { template: '请审查 {files}' },
    },
    {
      id: 't:local-user:off', name: 'Off', enabled: false, status: 'inactive',
      config: { template: '停用命令' },
    },
    {
      id: 't:local-user:inactive', name: 'Inactive', enabled: true, status: 'inactive',
      config: { template: 'inactive 命令' },
    },
    { name: 'No id', config: { template: '缺 id' } },
    { id: 't:local-user:bad-template', name: 'Bad template', config: { template: 42 } },
    { id: 't:local-user:hint-only', name: 'Hint only', config: { hint: '只有提示' } },
  ],
};
const workspaceEnvelope = {
  ok: true,
  data: [
    {
      id: `t:${wsTarget}:deploy`, name: 'Deploy WS', description: '工作区发布', enabled: true, status: 'active',
      config: { template: '请执行工作区发布流程 {files}', hint: '工作区仅提示' },
    },
    {
      id: `t:${wsTarget}:local-only`, name: 'Local only', enabled: true, status: 'active',
      config: { template: '仅工作区可见' },
    },
  ],
};
const calls = [];
const fakeBridge = {
  async listCommands(target) {
    calls.push(target);
    if (target === 'local-user') return userEnvelope;
    if (target === wsTarget) return workspaceEnvelope;
    return { ok: false, error: 'invalid_target' };
  },
};
const loaded = await catalog.loadCommandCatalog({ listCommands: fakeBridge.listCommands, workspaceRoot });
assert.deepEqual(calls, ['local-user', wsTarget], '拉取 user 与当前 workspace 两个 scope（target 同 main 编码）');
const ids = loaded.map((item) => item.id);
for (const expectedId of ['deploy', 'review', 'local-only', 'hint-only']) {
  assert.ok(ids.includes(expectedId), `目录含 ${expectedId}`);
}
for (const skippedId of ['off', 'inactive']) {
  assert.ok(!ids.includes(skippedId), `停用/无效项 ${skippedId} 被跳过`);
}
const badTemplate = loaded.find((item) => item.id === 'bad-template');
assert.ok(badTemplate, '非字符串 template 安全降级而不是整项消失');
assert.equal(badTemplate.template, '', '非字符串 template 降级为空模板');
assert.equal(ids.filter((id) => id === 'deploy').length, 1, '同名合并后只有一条 deploy');
const deploy = loaded.find((item) => item.id === 'deploy');
assert.equal(deploy.label, 'Deploy WS', 'workspace 同名命令覆盖 user 的 label');
assert.equal(deploy.description, '工作区发布', 'workspace 同名命令覆盖 user 的 description');
assert.equal(deploy.template, '请执行工作区发布流程 {files}', 'template 来自 config.template 原文');
assert.equal(deploy.hint, '工作区仅提示', 'config.hint 只作 hint');
assert.ok(!deploy.template.includes(deploy.hint), 'template 不包含 hint');

// ④ slashCommandsFrom → /deploy 出现在面板 → 选中注入真实模板正文，不含 hint
const commands = mention.slashCommandsFrom(loaded);
const deployCommand = commands.find((item) => item.id === 'deploy');
assert.equal(deployCommand.command, '/deploy', 'slashCommandsFrom 生成 /deploy');
assert.equal(deployCommand.template, '请执行工作区发布流程 {files}', 'slashCommandsFrom 用 item.template 原文（不拼 hint/冒号）');
assert.ok(!deployCommand.template.includes('工作区仅提示'), 'hint 没有被拼成模板');
assert.equal(mention.filterSlashCommands('dep', commands)[0].command, '/deploy', '/dep 面板命中 /deploy');
const applied = slashApply.applySlashCommand(deployCommand, {
  value: '/dep', caret: 4, range: { start: 0, end: 4 }, chips: ['src/a.ts'],
});
assert.equal(applied.text, '请执行工作区发布流程 @src/a.ts', '选中 slash 命令后 draft 注入真实模板正文（{files} 渲染）');
assert.equal(applied.usedTemplate, true, '真实模板路径标记 usedTemplate');
assert.ok(!applied.text.includes('工作区仅提示'), 'draft 不含 hint');
assert.equal(
  mention.slashCommandsFrom([{ id: 'x', label: 'X', template: '  保留前后空格  ', hint: '提示' }])[0].template,
  '  保留前后空格  ',
  'template 正文逐字保留（不 trim）',
);

// ⑤ 无 template 的自定义命令：hint 绝不当模板，安全默认 = 命令 token 本身
const hintOnly = loaded.find((item) => item.id === 'hint-only');
assert.equal(hintOnly.hint, '只有提示', 'config.hint 保留为 hint');
assert.equal(hintOnly.template, '', 'config 无 template 时安全默认空模板（绝不取 hint）');
const hintOnlyCommand = commands.find((item) => item.id === 'hint-only');
assert.equal(hintOnlyCommand.template, '/hint-only', '无模板自定义命令安全默认 = 命令 token 本身');
const hintApplied = slashApply.applySlashCommand(hintOnlyCommand, {
  value: '/hint', caret: 5, range: { start: 0, end: 5 }, chips: [],
});
assert.equal(hintApplied.text, '/hint-only', '无模板命令选中后只保留命令 token');
assert.ok(!hintApplied.text.includes('只有提示'), 'hint 绝不被写进 draft');
assert.equal(
  mention.slashCommandsFrom([{ id: 'blank', label: 'Blank', hint: '仅提示', template: '   ' }])[0].template,
  '/blank',
  '空白 template 同样不回落 hint（安全默认命令 token）',
);

// ⑥ 无效项 / 纯字符串 config / 缺 name 降级
const invalid = catalog.commandCatalogFromEnvelope({
  ok: true,
  data: [
    null, 'string', { id: '' }, { id: 'ok', name: 'Ok', config: { template: 't' } },
    { id: 'unnamed', config: { template: '无 name' } },
    { id: 'num-template', name: 'Num', config: { template: 7 } },
    { id: 'object-config', name: 'Bad config', config: [1, 2] },
    { id: 'disabled', enabled: false, config: { template: 'x' } },
    { id: 'inactive', status: 'inactive', config: { template: 'x' } },
    { id: 'plain', name: 'Plain', config: '纯字符串模板' },
    { id: 'blank', name: 'Blank', config: { template: '   ', hint: 'h' } },
  ],
});
assert.deepEqual(
  invalid.map((item) => item.id),
  ['ok', 'unnamed', 'num-template', 'object-config', 'plain', 'blank'],
  '缺 id/停用项跳过，坏 template 安全降级保留',
);
assert.equal(invalid.find((item) => item.id === 'unnamed').label, 'unnamed', '缺 name 时 label 降级为 id');
assert.equal(invalid.find((item) => item.id === 'plain').template, '纯字符串模板', 'config 为纯字符串时当 template');
assert.equal(invalid.find((item) => item.id === 'num-template').template, '', '非字符串 template → 空模板');
assert.equal(invalid.find((item) => item.id === 'object-config').template, '', '非对象/字符串 config → 空模板');
assert.equal(invalid.find((item) => item.id === 'blank').template, '   ', '纯空白 template 原样保留，由 slashCommandsFrom 判定为未提供');

// ⑦ 无自定义命令 / 桥失败 / 形状异常 → 空目录 → 内置 fallback 仍在（按 locale）
assert.equal(mention.slashCommandsFrom([]).length, 5, '空 catalog → 中文 fallback 5 条');
assert.equal(mention.slashCommandsFrom(undefined).length, 5, 'undefined → 中文 fallback 5 条');
assert.equal(mention.fallbackSlashCommands()[0].label, '制定计划', '中文 locale fallback');
assert.equal(mentionEn.fallbackSlashCommands()[0].label, 'Plan', '英文 locale fallback');
assert.ok(mentionEn.fallbackSlashCommands()[0].template.startsWith('Please '), '英文 locale 模板为英文');
const failCases = [
  ['ok:false', async () => ({ ok: false, error: 'settings_failed' })],
  ['reject', async () => { throw new Error('bridge down'); }],
  ['sync throw', () => { throw new Error('bridge exploded'); }],
  ['data 非数组', async () => ({ ok: true, data: { nope: true } })],
  ['null 信封', async () => null],
];
for (const [name, listCommands] of failCases) {
  const items = await catalog.loadCommandCatalog({ listCommands, workspaceRoot });
  assert.deepEqual(items, [], `${name} → 空 catalog`);
  assert.equal(mention.slashCommandsFrom(items).length, 5, `${name} → fallback 仍在`);
}
const savedElectron = globalThis.electronAPI;
try {
  delete globalThis.electronAPI;
  assert.deepEqual(await catalog.loadCommandCatalog({ workspaceRoot }), [], '桥缺失 → 空 catalog（不抛）');
  globalThis.electronAPI = {
    listCommands: async (target) => (target === 'local-user'
      ? { ok: true, data: [{ id: 'deploy', name: 'Deploy', config: { template: '默认桥路径模板' } }] }
      : { ok: true, data: [] }),
  };
  const viaDefault = await catalog.loadCommandCatalog({ workspaceRoot });
  assert.equal(viaDefault.find((item) => item.id === 'deploy').template, '默认桥路径模板', '默认读 globalThis.electronAPI.listCommands');
} finally {
  if (savedElectron === undefined) delete globalThis.electronAPI;
  else globalThis.electronAPI = savedElectron;
}

// ⑧ hook：拉取 + 稳定（不无限循环）+ workspaceRoot 优先 / c.workspace 回退 + 切会话重取
{
  const harness = createReactHarness();
  const hookCatalog = loadModule(resolve(here, 'use-command-catalog.ts'), { react: harness.react });
  const hookCalls = [];
  const listCommands = async (target) => {
    hookCalls.push(target);
    return target === 'local-user' ? userEnvelope : workspaceEnvelope;
  };
  const render = () => hookCatalog.useCommandCatalog({
    workspaceRoot, fallbackWorkspace: '/fallback/should-not-win', sessionId: 's1', listCommands,
  });
  const value = await settle(harness, render);
  assert.deepEqual(hookCalls, ['local-user', wsTarget], 'hook 拉取 user + workspace');
  assert.equal(value.find((item) => item.id === 'deploy').template, '请执行工作区发布流程 {files}', 'hook 返回合并目录');
  for (let i = 0; i < 5; i += 1) {
    harness.begin(render);
    await tick();
  }
  assert.equal(hookCalls.length, 2, '同 props 重渲染不会重复请求（无无限循环）');
  assert.equal(harness.begin(render).find((item) => item.id === 'deploy').template, '请执行工作区发布流程 {files}', '重渲染保持目录');
}

{
  const harness = createReactHarness();
  const hookCatalog = loadModule(resolve(here, 'use-command-catalog.ts'), { react: harness.react });
  const seen = [];
  const listCommands = async (target) => { seen.push(target); return { ok: true, data: [] }; };
  await settle(harness, () => hookCatalog.useCommandCatalog({
    workspaceRoot: '/tmp/active-root', fallbackWorkspace: '/tmp/fallback-root', sessionId: 's1', listCommands,
  }));
  assert.deepEqual(seen, ['local-user', `ws-${nodeB64(nodePath.resolve('/tmp/active-root'))}`], 'activeSession.workspaceRoot 优先');
  seen.length = 0;
  await settle(harness, () => hookCatalog.useCommandCatalog({
    workspaceRoot: '', fallbackWorkspace: '/tmp/fallback-root', sessionId: 's1', listCommands,
  }));
  assert.deepEqual(seen, ['local-user', `ws-${nodeB64(nodePath.resolve('/tmp/fallback-root'))}`], '无 activeSession 时用 c.workspace 回退');
  seen.length = 0;
  await settle(harness, () => hookCatalog.useCommandCatalog({
    workspaceRoot: '', fallbackWorkspace: '/tmp/fallback-root', sessionId: 's2', listCommands,
  }));
  assert.deepEqual(seen, ['local-user', `ws-${nodeB64(nodePath.resolve('/tmp/fallback-root'))}`], '切会话重新拉取');
}

// ⑧-b 设置页切回工作台：active false→true 必须重新拉取（新建命令无需切会话即可出现）
{
  const harness = createReactHarness();
  const hookCatalog = loadModule(resolve(here, 'use-command-catalog.ts'), { react: harness.react });
  const seen = [];
  let active = false;
  const listCommands = async (target) => { seen.push(target); return { ok: true, data: [] }; };
  const render = () => hookCatalog.useCommandCatalog({ workspaceRoot, sessionId: 's1', active, listCommands });
  await settle(harness, render);
  assert.deepEqual(seen, [], '工作台非 active 时不发请求');
  active = true;
  await settle(harness, render);
  assert.deepEqual(seen, ['local-user', wsTarget], '从设置页切回工作台时重新拉取');
  active = false;
  await settle(harness, render);
  assert.equal(seen.length, 2, '离开工作台不新增请求');
  active = true;
  await settle(harness, render);
  assert.equal(seen.length, 4, '再次切回工作台重新拉取（设置页新建命令可见）');
}

// ⑨ hook 竞态：切到 B 后，A 的晚到响应不能覆盖 B
{
  const harness = createReactHarness();
  const hookCatalog = loadModule(resolve(here, 'use-command-catalog.ts'), { react: harness.react });
  const pending = [];
  const listCommands = (target) => new Promise((resolvePromise) => pending.push({ target, resolve: resolvePromise }));
  let scope = { sessionId: 'A', workspaceRoot: '/tmp/ws-a' };
  const render = () => hookCatalog.useCommandCatalog({ ...scope, listCommands });
  let value = harness.begin(render);
  assert.deepEqual(pending.map((entry) => entry.target), [
    'local-user', `ws-${nodeB64(nodePath.resolve('/tmp/ws-a'))}`,
  ], 'A scope 两次请求');
  assert.deepEqual(value, [], 'A 响应前目录为空');
  scope = { sessionId: 'B', workspaceRoot: '/tmp/ws-b' };
  value = harness.begin(render);
  assert.equal(pending.length, 4, '切到 B 触发新请求（A 已 cleanup）');
  assert.deepEqual(pending.slice(2).map((entry) => entry.target), [
    'local-user', `ws-${nodeB64(nodePath.resolve('/tmp/ws-b'))}`,
  ], 'B scope 两次请求');
  pending[2].resolve({ ok: true, data: [{ id: 'b-user', name: 'B User', config: { template: 'B 用户模板' } }] });
  pending[3].resolve({ ok: true, data: [{ id: 'b-ws', name: 'B WS', config: { template: 'B 工作区模板' } }] });
  await tick();
  value = harness.begin(render);
  assert.deepEqual(value.map((item) => item.id).sort(), ['b-user', 'b-ws'], 'B 的目录生效');
  pending[0].resolve({ ok: true, data: [{ id: 'a-user', name: 'A User', config: { template: 'A 用户模板' } }] });
  pending[1].resolve({ ok: true, data: [{ id: 'a-ws', name: 'A WS', config: { template: 'A 工作区模板' } }] });
  await tick();
  value = harness.begin(render);
  assert.deepEqual(value.map((item) => item.id).sort(), ['b-user', 'b-ws'], 'A 的晚到响应不覆盖 B');
}

{
  const harness = createReactHarness();
  const hookCatalog = loadModule(resolve(here, 'use-command-catalog.ts'), { react: harness.react });
  const value = await settle(harness, () => hookCatalog.useCommandCatalog({
    workspaceRoot, sessionId: 's1', listCommands: async () => { throw new Error('bridge down'); },
  }));
  assert.deepEqual(value, [], 'hook 中桥抛错 → 空目录（不抛进渲染树）');
  assert.equal(mention.slashCommandsFrom(value).length, 5, 'hook 失败后仍可用内置 fallback');
}

// ⑩ 接线：LocalWorkbench 调 hook 一次 → buildConversationProps → ConversationPane slashCatalog
const workbenchSrc = readFileSync(resolve(here, '../../pages/LocalWorkbench.tsx'), 'utf8');
assert.ok(
  workbenchSrc.includes("import { useCommandCatalog } from '../local-agent/composer/use-command-catalog';"),
  'LocalWorkbench 引入 useCommandCatalog',
);
assert.equal((workbenchSrc.match(/\buseCommandCatalog\(/g) || []).length, 1, 'LocalWorkbench 只调 hook 一次');
assert.ok(
  workbenchSrc.includes('buildConversationProps(c, shell, onDecide, onRelaunch, slashCatalog)'),
  'LocalWorkbench 把 slashCatalog 传给 buildConversationProps',
);
const renderFile = resolve(here, '../../pages/LocalWorkbenchRender.tsx');
const renderJs = ts.transpileModule(readFileSync(renderFile, 'utf8'), {
  fileName: renderFile,
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX },
}).outputText;
const renderStubs = {
  'react/jsx-runtime': { jsx: () => null, jsxs: () => null, Fragment: Symbol('fragment') },
  react: { __esModule: true, default: { createElement: () => null, Fragment: Symbol('fragment') } },
  '@autocodeflow/workbench-ui': { ResizableHandle: () => null },
  '../local-agent/components/SessionRail': { __esModule: true, default: () => null },
  '../local-agent/components/WorkbenchHeader': { __esModule: true, default: () => null },
  '../local-agent/components/BottomTerminalPane': { __esModule: true, default: () => null },
  '../local-agent/components/TerminalSessionPane': { __esModule: true, default: () => null },
  '../components/WorkspaceLayoutPresetBar': { __esModule: true, default: () => null, WorkspaceLayoutPresetBar: () => null },
  '../local-agent/view-model': { canRelaunch: () => false, failureCardOf: () => null },
  '../local-agent/conversation/selection-quote': { appendQuoteToDraft: (d, q) => (d ? `${d}\n\n${q}` : String(q ?? '')) },
  '../local-agent/conversation/background-works': { projectBackgroundWorks: () => [] },
  '../local-agent/conversation/subagents': { projectSubagentSessions: () => [] },
  '../local-agent/workbench-empty': { relativeSessionTime: () => '' },
  '../local-agent/components/ConversationStep': { conversationTurns: () => [], employeeStateText: () => '' },
  '../components/needsYou': { NeedsYouPanel: () => null, decideNeedsYouViaBridge: async () => ({ ok: true }), needsYouStatusOf: () => 'waiting' },
  '../local-agent/components/shared': { t: (key) => key },
  '../local-agent/components/useLocalWorkbenchController': { getComposerDraftStore: () => ({ get: () => '' }) },
  '../local-agent/texts': { lt: (key) => key },
  './LocalWorkbenchShell': { TERMINAL_HEIGHT_MAX: 400, TERMINAL_HEIGHT_MIN: 100 },
};
const renderMod = { exports: {} };
new Function('exports', 'module', 'require', renderJs)(renderMod.exports, renderMod, (spec) => {
  if (Object.prototype.hasOwnProperty.call(renderStubs, spec)) return renderStubs[spec];
  throw new Error(`use-command-catalog selftest: unexpected render dep ${spec}`);
});
const fakeController = {
  activeSession: { id: 's1', permissionMode: 'guarded', workspaceRoot }, steps: [], approvals: [],
  detailError: null, actionError: null, setActionError() {}, message: '', busy: false, actingKey: null,
  canSend: false, canCancel: false, selectedPaths: [], models: [], model: '', relayReady: false,
  setModel() {}, setPermissionMode: async () => {}, approvePlan: async () => {}, setMessage() {},
  removeFile() {}, send() {}, cancel() {}, openConfig() {}, loadDetail() {}, selectSession() {},
  bootstrap: async () => {}, cancelSession() {}, sessions: [], selectedId: 's1',
};
const fakeShell = {
  usageTotal: null, toggleInspectorManually() {}, inspectorDrawer: 'none', openInspectorManually() {},
};
const conversationProps = renderMod.exports.buildConversationProps(fakeController, fakeShell, () => {}, () => {}, loaded);
assert.equal(conversationProps.slashCatalog, loaded, 'buildConversationProps 原样透传 slashCatalog');
assert.equal(
  conversationProps.slashCatalog.find((item) => item.id === 'deploy').template,
  '请执行工作区发布流程 {files}',
  '透传的 slashCatalog 保留 template 正文',
);
const noCatalogProps = renderMod.exports.buildConversationProps(fakeController, fakeShell, () => {}, () => {});
assert.equal(noCatalogProps.slashCatalog, undefined, '未传 slashCatalog 时不伪造目录');
assert.equal(mention.slashCommandsFrom(noCatalogProps.slashCatalog).length, 5, '未传 slashCatalog 仍回退内置命令');
const paneSrc = readFileSync(resolve(here, '../components/ConversationPane.tsx'), 'utf8');
assert.ok(/slashCatalog\?: readonly \{[^\n]*template\?: string/.test(paneSrc), 'ConversationPane prop 类型允许 template');

console.log('use-command-catalog.selftest: 10 组断言全通过（内存替身，非真浏览器）');
