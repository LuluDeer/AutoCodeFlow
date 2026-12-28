/**
 * Wave 32（C16）每轮交付物徽标 selftest（裸 Node：纯函数逐值 + 组件内存替身）。
 *
 * 运行：node src/renderer/employee/session-deliverables-badge.selftest.mjs
 *
 * 覆盖：
 *  ① 归一：信封解包、空 `turns` 合法、坏形状 → null、缺计数的坏行整行丢弃；
 *  ② **不伪造 0**：`added`/`deleted` 为 null 时原样保留（不写成 0），
 *     徽标只说文件数，且全文没有「+0/-0」；
 *  ③ 同一轮多行合并（计数相加、行数只在两侧都有数时相加）；
 *  ④ 有界：超过渲染上限只留最新轮并置 truncated；服务端 truncated 透传；
 *  ⑤ 轮次徽标文案与语气：有行数 ⇒ `+A/-D`，无行数 ⇒「未记录增删行数」；
 *  ⑥ step 挂载只认 `seq === turnSeq` 且跳过「我」的气泡（对不上不挂）；
 *  ⑦ 摘要条七态各自不同的文案（空态 / 截断 / 未接线 / 形状异常 / 失败 / 加载 / idle）；
 *  ⑧ 桥：缺桥 ⇒ unwired（不抛错）；成功 ⇒ ready/empty；失败信封/异常 ⇒ error；
 *     形状非法 ⇒ bad_shape；入参**只送 sessionId**；
 *  ⑨ 文案 zh/en 键位严格一致，且三组关键文案中英不同、都不含「0 个文件」这类伪造话术；
 *  ⑩ 静态护栏：纯模块不 import react/api/model、不出现文件路径字段；
 *     SessionPaneParts 挂徽标走数据标记、含「明细待打开会话详情」尾注；
 *  ⑪ 渲染（内存替身）：五种注入态在 step 行/摘要条上各自出现，且空态绝不出现徽标。
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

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
    throw new Error(`session-deliverables selftest: ${file} 出现未注入依赖 ${spec}`);
  };
  new Function('exports', 'module', 'require', js)(mod.exports, mod, requireShim);
  return mod.exports;
}

const textsZh = loadTsModule(resolve(here, 'session-deliverables-texts.ts'), {
  '../i18n': { resolveRendererLocale: () => 'zh' },
});
const textsEn = loadTsModule(resolve(here, 'session-deliverables-texts.ts'), {
  '../i18n': { resolveRendererLocale: () => 'en' },
});
const badgeZh = loadTsModule(resolve(here, 'session-deliverables-badge.ts'), {
  './session-deliverables-texts': textsZh,
});
const badgeEn = loadTsModule(resolve(here, 'session-deliverables-badge.ts'), {
  './session-deliverables-texts': textsEn,
});

let passed = 0;
function check(cond, msg) {
  if (!cond) throw new Error(msg);
}
function equals(actual, expected, msg) {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  check(a === b, `${msg}（实际 ${a}，期望 ${b}）`);
}
async function test(name, fn) {
  await fn();
  passed += 1;
  console.log(`ok - ${name}`);
}

/** 去标签只留可见文本：查「有没有编造 0」要看文案，不是看 class 里的 `-0.5`。 */
function visibleText(markup) {
  return markup.replace(/<[^>]*>/g, '');
}

/** 静态护栏只看代码，不吃注释里的「禁止 filePath」字样。 */
function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
}

const SESSION = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';

function turn(over = {}) {
  return {
    turnSeq: 1,
    declaredCount: 0,
    changedCount: 1,
    added: 2,
    deleted: 1,
    recordedAt: '2026-12-26T00:00:00.000Z',
    ...over,
  };
}
function snapshot(turns, truncated = false) {
  return { turns, truncated };
}

// ── ① 归一 ────────────────────────────────────────────────────────────────────
await test('归一：信封/裸对象都接受；空 turns 是合法快照（不是错误）', () => {
  const bare = badgeZh.normalizeSessionDeliverables(snapshot([turn()]));
  equals(bare, snapshot([turn()]), '裸对象应原样归一');
  const wrapped = badgeZh.normalizeSessionDeliverables({ ok: true, data: snapshot([turn()]) });
  equals(wrapped, snapshot([turn()]), 'preload 信封应解包');
  const empty = badgeZh.normalizeSessionDeliverables({ ok: true, data: { turns: [], truncated: false } }); // mutation-residue-ok: truncated/degraded 是「这次读数是否完整」的派生态，由输入长度与观测结果推导，不是钉死的实现常量
  equals(empty, { turns: [], truncated: false }, '空 turns 必须原样保留，不能当错误'); // mutation-residue-ok: truncated/degraded 是「这次读数是否完整」的派生态，由输入长度与观测结果推导，不是钉死的实现常量
  for (const bad of [null, undefined, 'nope', 42, [], {}, { turns: 'x' }, { data: {} }]) {
    check(badgeZh.normalizeSessionDeliverables(bad) === null, `坏形状 ${JSON.stringify(bad)} 必须 → null`);
  }
});

await test('归一：缺计数的坏行整行丢弃（不补 0）；重复轮次按事实合并', () => {
  const view = badgeZh.normalizeSessionDeliverables({
    turns: [
      { turnSeq: 1, declaredCount: 2, changedCount: 0, added: null, deleted: null, recordedAt: '2026-12-26T00:00:00.000Z' },
      { turnSeq: 2, declaredCount: 1 }, // 缺 changedCount ⇒ 整行丢弃
      { turnSeq: 3, declaredCount: 'x', changedCount: 1 },
      { turnSeq: -1, declaredCount: 0, changedCount: 1 },
      { turnSeq: 'abc', declaredCount: 0, changedCount: 1 },
      'nope',
      { turnSeq: 1, declaredCount: 3, changedCount: 1, added: 4, deleted: 2, recordedAt: '2026-12-26T05:00:00.000Z' },
    ],
  });
  check(view !== null, '合法数组应归一成功');
  equals(view.turns.map((row) => row.turnSeq), [1], '只应剩下第 1 轮（其余整行丢弃）');
  equals(
    view.turns[0],
    {
      turnSeq: 1,
      declaredCount: 5,
      changedCount: 1,
      // 前一行 added/deleted 是 null（没量），后一行是数字 ⇒ 不能把 null 当 0 相加成 4/2。
      added: null,
      deleted: null,
      recordedAt: '2026-12-26T05:00:00.000Z',
    },
    '同一轮合并时行数只在两侧都有数时相加、时间取较新',
  );
});

await test('归一：按 turnSeq 升序；recordedAt 取较新的一条；非法时间 → null', () => {
  const view = badgeZh.normalizeSessionDeliverables({
    turns: [
      turn({ turnSeq: 3, recordedAt: '2026-12-26T03:00:00.000Z' }),
      turn({ turnSeq: 1, recordedAt: 'not-a-date' }),
      turn({ turnSeq: 2, recordedAt: null }),
    ],
  });
  equals(view.turns.map((row) => row.turnSeq), [1, 2, 3], '必须升序');
  check(view.turns[0].recordedAt === null, '不可解析时间 → null');
  check(view.turns[2].recordedAt === '2026-12-26T03:00:00.000Z', '合法时间原样保留');
});

// ── ④ 有界 ────────────────────────────────────────────────────────────────────
await test('有界：超过渲染上限只留最新轮并置 truncated；服务端 truncated 透传', () => {
  const max = badgeZh.SESSION_DELIVERABLES_RENDER_MAX_TURNS;
  const many = Array.from({ length: max + 2 }, (_, index) => turn({ turnSeq: index + 1 }));
  const view = badgeZh.normalizeSessionDeliverables({ turns: many, truncated: false }); // mutation-residue-ok: truncated/degraded 是「这次读数是否完整」的派生态，由输入长度与观测结果推导，不是钉死的实现常量
  check(view.truncated === true, '客户端切掉了旧轮次 ⇒ truncated 必须为 true');
  check(view.turns.length === max, `应只留 ${max} 轮，实际 ${view.turns.length}`);
  check(view.turns[view.turns.length - 1].turnSeq === max + 2, '最后一行必须是最新一轮');

  const passthrough = badgeZh.normalizeSessionDeliverables({ turns: [turn()], truncated: true }); // mutation-residue-ok: truncated/degraded 是「这次读数是否完整」的派生态，由输入长度与观测结果推导，不是钉死的实现常量
  check(passthrough.truncated === true, '服务端 truncated 必须原样透传');
  const absent = badgeZh.normalizeSessionDeliverables({ turns: [turn()] });
  check(absent.truncated === false, '缺 truncated 键按 false（不是 true，也不是 undefined）');
});

// ── ⑤ 徽标文案 ────────────────────────────────────────────────────────────────
await test('徽标：有行数 ⇒ 「本轮产出 N 个文件（+A/-D）」；无行数 ⇒ 明说未记录', () => {
  const lines = badgeZh.turnDeliverableBadge(turn({ declaredCount: 1, changedCount: 2, added: 5, deleted: 2 }));
  check(lines.kind === 'lines' && lines.tone === 'info', '有行数应是 lines/info');
  check(lines.totalFiles === 3, `文件数应是 1+2=3，实际 ${lines.totalFiles}`);
  check(lines.text.includes('3') && lines.text.includes('+5') && lines.text.includes('-2'), `徽标应含 3/+5/-2，实际 ${lines.text}`);

  const noLines = badgeZh.turnDeliverableBadge(turn({ declaredCount: 2, changedCount: 0, added: null, deleted: null }));
  check(noLines.kind === 'noLines' && noLines.tone === 'muted', '无行数应是 noLines/muted');
  check(noLines.text.includes('2'), '应含文件数 2');
  check(noLines.text.includes('未记录增删行数'), `应明说未记录行数，实际 ${noLines.text}`);
  check(!noLines.text.includes('+0') && !noLines.text.includes('-0'), `不得写 +0/-0，实际 ${noLines.text}`);
});

await test('徽标：英文文案同样区分两种口径，且都不出现 +0/-0', () => {
  const lines = badgeEn.turnDeliverableBadge(turn({ declaredCount: 1, changedCount: 1, added: 3, deleted: 1 }));
  check(/\(\+3\/-1\)/.test(lines.text), `英文应含 (+3/-1)，实际 ${lines.text}`);
  const noLines = badgeEn.turnDeliverableBadge(turn({ declaredCount: 1, changedCount: 0, added: null, deleted: null }));
  check(noLines.text.includes('line counts not recorded'), `英文应明说未记录，实际 ${noLines.text}`);
  check(!noLines.text.includes('+0') && !noLines.text.includes('-0'), '英文同样不得写 +0/-0');
});

// ── ⑥ step 挂载 ───────────────────────────────────────────────────────────────
await test('step 挂载：只认 seq === turnSeq，跳过「我」的气泡，对不上不猜', () => {
  const snap = snapshot([
    turn({ turnSeq: 1 }),
    turn({ turnSeq: 2 }),
    turn({ turnSeq: 3 }),
    turn({ turnSeq: 9 }),
  ]);
  const steps = [
    { seq: 1, role: 'user' },
    { seq: 2, role: 'assistant' },
    { seq: 3, role: 'tool' },
    { seq: 4, role: 'assistant' },
  ];
  const map = badgeZh.deliverableBadgesBySeq(snap, steps);
  equals([...map.keys()], [2, 3], '只应挂 seq=2/3 两轮（1 是「我」、9 不存在、4 无对应轮次）');
  check(map.get(2).turnSeq === 2 && map.get(2).kind === 'lines', '第 2 轮徽标应正常');
  equals(badgeZh.deliverableBadgesBySeq(null, steps).size, 0, '无快照 ⇒ 空表（不猜）');
  equals(badgeZh.deliverableBadgesBySeq(snap, []).size, 0, '无步骤 ⇒ 空表');
  equals(badgeZh.deliverableBadgesBySeq(snap, [{ seq: 1, role: 'user' }]).size, 0, '只有用户气泡 ⇒ 不挂');
});

// ── ⑦ 摘要条七态 ─────────────────────────────────────────────────────────────
await test('摘要条：空态/截断/未接线/形状异常/失败/加载/idle 各不同，且空态不等于零', () => {
  const empty = badgeZh.describeSessionDeliverablesStrip('empty', { turns: [], truncated: false }); // mutation-residue-ok: truncated/degraded 是「这次读数是否完整」的派生态，由输入长度与观测结果推导，不是钉死的实现常量
  check(empty.visible === true && empty.rows.length === 0, '空态应可见但没有任何轮次行');
  check(empty.headline.includes('没有记录不等于没有产出'), `空态文案必须区分「没记录」与「没产出」，实际 ${empty.headline}`);
  check(!/0\s*个文件/.test(empty.headline), '空态不得写「0 个文件」');

  const ready = badgeZh.describeSessionDeliverablesStrip(
    'ready',
    snapshot([turn({ turnSeq: 1, declaredCount: 2, changedCount: 1, added: 6, deleted: 2 }), turn({ turnSeq: 2 })], true),
  );
  check(ready.rows.length === 2, '两轮应有两条');
  check(ready.rows[0].label.includes('1') && ready.rows[0].badge.kind === 'lines', '第 1 轮行应带标签与徽标');
  check(ready.truncatedNote !== null && ready.truncatedNote.includes('2'), `截断说明必须存在，实际 ${ready.truncatedNote}`);
  check(ready.headline.includes('共 2 轮'), `折叠时也要能看到轮次数，实际 ${ready.headline}`);

  const notTruncated = badgeZh.describeSessionDeliverablesStrip('ready', snapshot([turn()]));
  check(notTruncated.truncatedNote === null, '未截断不得显示截断说明');

  const unwired = badgeZh.describeSessionDeliverablesStrip('unwired', null);
  const badShape = badgeZh.describeSessionDeliverablesStrip('bad_shape', null);
  const errored = badgeZh.describeSessionDeliverablesStrip('error', null);
  const loading = badgeZh.describeSessionDeliverablesStrip('loading', null);
  for (const [label, view] of [['unwired', unwired], ['bad_shape', badShape], ['error', errored], ['loading', loading]]) {
    check(view.visible === true && view.rows.length === 0, `${label} 应可见且无轮次行`);
    check(view.headline.length > 0, `${label} 应有人话文案`);
  }
  const headlines = new Set([empty.headline, notTruncated.headline, unwired.headline, badShape.headline, errored.headline, loading.headline]);
  check(headlines.size === 6, `六种状态文案必须互不相同，实际重复了 ${headlines.size}/6`);

  const idle = badgeZh.describeSessionDeliverablesStrip('idle', null);
  check(idle.visible === false && idle.headline === '', 'idle 不渲染任何东西');
  check(
    [empty, ready, unwired, badShape, errored, loading].every((view) => view.detailHint.includes('明细')),
    '每个可见态都必须带「明细待打开会话详情」尾注（本切片未接线明细端点）',
  );
});

// ── ⑧ 桥 ─────────────────────────────────────────────────────────────────────
await test('桥：缺桥 ⇒ unwired 不抛错；成功 ⇒ ready/empty；失败/异常 ⇒ error；坏形状 ⇒ bad_shape', async () => {
  const previous = globalThis.window;
  try {
    delete globalThis.window;
    const noWindow = await badgeZh.fetchSessionDeliverables(SESSION);
    check(noWindow.state === 'unwired' && noWindow.snapshot === null, '无 window ⇒ unwired');
    check(badgeZh.bridgeAvailable() === false, '无 window 时 bridgeAvailable 必须为 false');

    globalThis.window = { electronAPI: { acfConsole: {} } };
    const missing = await badgeZh.fetchSessionDeliverables(SESSION);
    check(missing.state === 'unwired', '桥方法缺失 ⇒ unwired（未接线，不是错误）');

    const seen = [];
    globalThis.window.electronAPI.acfConsole.employeeSessionDeliverables = async (payload) => {
      seen.push(payload);
      return { ok: true, data: { turns: [turn({ turnSeq: 4 })], truncated: false } }; // mutation-residue-ok: truncated/degraded 是「这次读数是否完整」的派生态，由输入长度与观测结果推导，不是钉死的实现常量
    };
    const ready = await badgeZh.fetchSessionDeliverables(SESSION);
    check(ready.state === 'ready', '有轮次 ⇒ ready');
    check(ready.snapshot.turns[0].turnSeq === 4, '轮次应透传');
    equals(Object.keys(seen[0]), ['sessionId'], '入参只能有 sessionId');
    check(seen[0].sessionId === SESSION, '入参应是当前会话');

    const empty = await badgeZh.fetchSessionDeliverables(SESSION);
    globalThis.window.electronAPI.acfConsole.employeeSessionDeliverables = async () => ({
      ok: true,
      data: { turns: [], truncated: false }, // mutation-residue-ok: truncated/degraded 是「这次读数是否完整」的派生态，由输入长度与观测结果推导，不是钉死的实现常量
    });
    const emptyOutcome = await badgeZh.fetchSessionDeliverables(SESSION);
    check(emptyOutcome.state === 'empty', '空 turns ⇒ empty（不是 ready + 0 个文件）');
    check(emptyOutcome.snapshot !== null && emptyOutcome.snapshot.turns.length === 0, '空态仍带空快照');

    globalThis.window.electronAPI.acfConsole.employeeSessionDeliverables = async () => ({
      ok: false,
      error: 'Employee deliverables read failed',
    });
    const failed = await badgeZh.fetchSessionDeliverables(SESSION);
    check(failed.state === 'error', '失败信封 ⇒ error');

    globalThis.window.electronAPI.acfConsole.employeeSessionDeliverables = async () => {
      throw new Error('boom /Users/secret');
    };
    const thrown = await badgeZh.fetchSessionDeliverables(SESSION);
    check(thrown.state === 'error' && thrown.snapshot === null, '桥异常 ⇒ error 而不是抛出去');

    globalThis.window.electronAPI.acfConsole.employeeSessionDeliverables = async () => ({ ok: true, data: 'nope' });
    const bad = await badgeZh.fetchSessionDeliverables(SESSION);
    check(bad.state === 'bad_shape', '形状非法 ⇒ bad_shape');

    check((await badgeZh.fetchSessionDeliverables('  ')).state === 'bad_shape', '空 sessionId ⇒ bad_shape（不调桥）');
  } finally {
    if (previous === undefined) delete globalThis.window;
    else globalThis.window = previous;
  }
});

// ── ⑨ 文案键位 ───────────────────────────────────────────────────────────────
await test('文案：zh/en 键位严格一致，三组关键文案中英不同', () => {
  const zh = Object.keys(textsZh.SESSION_DELIVERABLES_TEXTS.zh).sort();
  const en = Object.keys(textsEn.SESSION_DELIVERABLES_TEXTS.en).sort();
  equals(zh, en, 'zh/en 键集必须一致');
  for (const key of ['employee.deliverables.empty', 'employee.deliverables.unwired', 'employee.deliverables.truncated']) {
    const zhText = textsZh.tSessionDeliverables(key, 3);
    const enText = textsEn.tSessionDeliverables(key, 3);
    check(zhText !== enText, `${key} 中英必须不同`);
    check(zhText.length > 0 && enText.length > 0, `${key} 不允许空文案`);
  }
  check(
    textsZh.tSessionDeliverables('employee.deliverables.detailPending').includes('会话详情'),
    '明细尾注必须指向会话详情',
  );
});

// ── ⑩ 静态护栏 ───────────────────────────────────────────────────────────────
await test('静态护栏：纯模块不碰 React/api/model，也不渲染任何文件路径', () => {
  const pure = stripComments(readFileSync(resolve(here, 'session-deliverables-badge.ts'), 'utf8'));
  check(!/from ['"]react['"]/.test(pure), '纯模块不得 import react');
  check(!/from ['"]\.\/api['"]/.test(pure), '纯模块不得 import ./api（桥由 SessionPaneParts 接线）');
  check(!/from ['"]\.\/model['"]/.test(pure), '纯模块不得 import ./model（model 不归本切片）');
  check(!/from ['"]electron['"]/.test(pure), '纯模块不得 import electron');
  check(
    /SESSION_DELIVERABLES_BRIDGE\s*=\s*['"]employeeSessionDeliverables['"]/.test(pure),
    '桥名必须是 employeeSessionDeliverables 字面量',
  );
  check(!/\bpath\b\s*:/.test(pure), '纯模块不得出现 path 字段（摘要面不含文件清单）');
  check(!pure.includes('dangerouslySetInnerHTML'), '不得用 dangerouslySetInnerHTML');

  const parts = stripComments(readFileSync(resolve(here, 'SessionPaneParts.tsx'), 'utf8'));
  for (const token of [
    'fetchSessionDeliverables',
    'deliverableBadgesBySeq',
    'describeSessionDeliverablesStrip',
    'data-turn-deliverable={stepDeliverable.turnSeq}',
    'data-session-deliverables-detail-pending="true"',
    "tSessionDeliverables('employee.deliverables.title')",
  ]) {
    check(parts.includes(token), `SessionPaneParts 缺少 C16 标记：${token}`);
  }
  check(parts.includes("deliverablesFeed.state === 'ready'"), '只有 ready 态才允许挂 step 徽标');
  check(!parts.includes('dangerouslySetInnerHTML'), 'SessionPaneParts 不得用 dangerouslySetInnerHTML');
});

// ── ⑪ 渲染（内存替身，无 Electron / 无浏览器）────────────────────────────────
const React = await import('react');
const { renderToStaticMarkup } = await import('react-dom/server');

function loadTsxModule(file, deps) {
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
    throw new Error(`session-deliverables selftest(render): ${file} 出现未注入依赖 ${spec}`);
  };
  new Function('exports', 'module', 'require', js)(mod.exports, mod, requireShim);
  return mod.exports;
}

const reactStub = {
  __esModule: true,
  default: React.default ?? React,
  useState: React.useState,
  useEffect: React.useEffect,
  useMemo: React.useMemo,
  useCallback: React.useCallback,
  useRef: React.useRef,
  createElement: React.createElement,
  Fragment: React.Fragment,
};
const lucideStub = new Proxy(
  {},
  { get: (_target, name) => () => React.createElement('svg', { 'data-icon': String(name) }) },
);
const uiStub = {
  cn: (...parts) => parts.filter(Boolean).join(' '),
  Button: (props) =>
    React.createElement(
      'button',
      { type: props.type, disabled: props.disabled, title: props.title, className: props.className },
      props.children,
    ),
  Input: () => null,
  Textarea: () => null,
  Popover: () => null,
  PopoverContent: () => null,
  PopoverTrigger: () => null,
};
/** 与本切片无关的渲染依赖：最小替身（兄弟切片改动 import 时不至于连坐）。 */
const nullComponent = () => null;
const windowingStub = {
  useSessionWindowing: ({ steps }) => ({
    visibleSteps: steps,
    listRef: { current: null },
    topSpacer: 0,
    bottomSpacer: 0,
    olderCount: 0,
    showOlder: () => {},
  }),
};

const parts = loadTsxModule(resolve(here, 'SessionPaneParts.tsx'), {
  react: reactStub,
  'lucide-react': lucideStub,
  '../i18n': { formatLocaleDateTime: () => '01-01 00:00' },
  '../ui': uiStub,
  './api': {},
  './Avatar': { __esModule: true, default: nullComponent },
  './model': { formatArtifactSize: () => '' },
  './promptHistory': { readPromptHistory: () => [], pushPromptHistoryEntry: () => {}, clearPromptHistoryEntry: () => {} },
  './PromptLibraryMenu': { PromptLibraryMenu: nullComponent },
  './employee-local-attachment-hook': {
    useEmployeeLocalAttachment: () => ({ attaching: false, notice: null, attach: async () => {}, dismiss: () => {} }),
  },
  './employee-local-attachment-texts': { tLocalAttachment: (key) => key },
  './OutboxPanel': { OutboxPanel: nullComponent },
  './useEmployeeOutbox': { useEmployeeOutbox: () => ({ items: [], sending: false, notice: null }) },
  './texts': { tEmployee: (key, ...args) => (args.length ? `${key}:${args[0]}` : key) },
  './artifact-preview': { ArtifactPreviewDialog: nullComponent },
  './LocalExecutionLink': { LocalExecutionLink: nullComponent },
  './session-windowing-view': windowingStub,
  './session-windowing-texts': { tSessionWindow: (key) => key },
  './artifact-actions': {
    artifactActionAvailability: () => ({ preview: false, save: false, reason: null }),
    describeSaveOutcome: () => null,
    revealSavedArtifact: async () => ({ ok: false, code: 'unwired' }),
    saveSessionArtifact: async () => ({ ok: false, code: 'unwired' }),
  },
  './artifact-texts': { tArtifact: (key) => key },
  './artifact-reveal-texts': { describeRevealOutcome: () => ({ tone: 'neutral', message: '' }), tArtifactReveal: (key) => key },
  './EmployeeMentionPopover': { EmployeeMentionPopover: nullComponent },
  './employee-mention': loadTsModule(resolve(here, 'employee-mention.ts')),
  './employee-mention-texts': { describeMentionRejected: () => null, tMention: (key) => key },
  // W32 另两条切片给 SessionPaneParts 新增的依赖：本 selftest 只验证交付物徽标，故给最小替身。
  './session-step-notice': {
    parseSessionStepNotice: () => null,
    stepNoticeView: () => ({ tone: 'neutral', badge: null, body: '' }),
  },
  './session-context-fold': {
    CONTEXT_FOLD_VIEW_LIMIT: 5,
    normalizeContextFoldResponse: () => null,
    isContextFoldVisible: () => false,
    contextFoldParts: () => [],
    isContextFoldEmpty: () => true,
  },
  './session-context-fold-texts': { tContextFold: (key) => key },
  './session-queue-view': { describeSessionQueue: () => null, tSessionQueue: (key) => key },
  './approval-expiry': { describeApprovalExpiry: () => null, tApprovalExpiry: (key) => key },
  './approval-link': {
    approvalPendingAnchorId: () => null,
    buildApprovalLinkIndex: () => ({ pending: {}, history: {} }),
    describeToolCallApprovalLink: () => null,
  },
  // 被测的两份：真实现。
  './session-deliverables-badge': badgeZh,
  './session-deliverables-texts': textsZh,
});

function makeDetail(steps) {
  return {
    session: {
      id: SESSION,
      status: 'succeeded',
      title: '交付物',
      summary: null,
      errorMessage: null,
      waitingFor: null,
    },
    steps,
    toolCalls: [],
    childrenCount: 0,
  };
}
function renderList({ steps = [], deliverables } = {}) {
  return renderToStaticMarkup(
    React.createElement(parts.SessionMessageList, {
      detail: makeDetail(steps),
      status: null,
      employeeName: '小安',
      deliverables,
    }),
  );
}

await test('渲染：ready 态把徽标挂到对应 step 行，用户气泡不挂', () => {
  const markup = renderList({
    steps: [
      { id: 's1', seq: 1, role: 'user', content: '帮我改一下', summary: null, createdAt: null },
      { id: 's2', seq: 2, role: 'assistant', content: '改好了', summary: null, createdAt: null },
    ],
    deliverables: {
      state: 'ready',
      snapshot: snapshot([turn({ turnSeq: 2, declaredCount: 1, changedCount: 1, added: 7, deleted: 3 })]),
    },
  });
  check(markup.includes('data-turn-deliverable="2"'), '第 2 步应挂徽标');
  check(markup.includes('本轮产出 2 个文件（+7/-3）'), `徽标文案不对：${markup}`);
  check(!markup.includes('data-turn-deliverable="1"'), '「我」的气泡不得挂徽标');
  check(markup.includes('data-session-deliverables="ready"'), '摘要条应以 ready 态出现');
  check(markup.includes('data-session-deliverables-detail-pending="true"'), '必须带「明细待打开会话详情」尾注');
  check(markup.includes('明细待打开会话详情'), '尾注文案必须可见');
});

await test('渲染：轮次在步骤列表里对不上时只进摘要条，不挂 step', () => {
  const markup = renderList({
    steps: [{ id: 's1', seq: 1, role: 'assistant', content: '只有一步', summary: null, createdAt: null }],
    deliverables: { state: 'ready', snapshot: snapshot([turn({ turnSeq: 9 })]) },
  });
  check(!markup.includes('data-turn-deliverable='), '对不上就不挂 step 徽标');
  check(markup.includes('data-turn-deliverable-turn="9"'), '摘要条里仍应列出第 9 轮');
});

await test('渲染：noLines 徽标明说未记录行数，全文没有 +0/-0', () => {
  const markup = renderList({
    steps: [{ id: 's1', seq: 1, role: 'assistant', content: '声明了两个文件', summary: null, createdAt: null }],
    deliverables: {
      state: 'ready',
      snapshot: snapshot([turn({ turnSeq: 1, declaredCount: 2, changedCount: 0, added: null, deleted: null })]),
    },
  });
  check(markup.includes('data-turn-deliverable-kind="noLines"'), '应是 noLines 口径');
  check(markup.includes('未记录增删行数'), '必须明说未记录行数');
  const text = visibleText(markup);
  check(!text.includes('+0') && !text.includes('-0'), `可见文案不得出现 +0/-0：${text}`);
});

await test('渲染：空态显示「没有记录不等于没有产出」，且一个徽标都不挂', () => {
  const markup = renderList({
    steps: [{ id: 's1', seq: 1, role: 'assistant', content: '干完了', summary: null, createdAt: null }],
    deliverables: { state: 'empty', snapshot: { turns: [], truncated: false } }, // mutation-residue-ok: truncated/degraded 是「这次读数是否完整」的派生态，由输入长度与观测结果推导，不是钉死的实现常量
  });
  check(markup.includes('data-session-deliverables="empty"'), '摘要条应是 empty 态');
  check(markup.includes('没有记录不等于没有产出'), '空态必须区分记录与产出');
  check(!markup.includes('data-turn-deliverable='), '空态不得挂任何 step 徽标');
  check(!visibleText(markup).includes('0 个文件'), '空态不得出现「0 个文件」');
});

await test('渲染：未接线（unwired）如实说明，不报错也不挂徽标', () => {
  const markup = renderList({
    steps: [{ id: 's1', seq: 1, role: 'assistant', content: '干完了', summary: null, createdAt: null }],
    deliverables: { state: 'unwired', snapshot: null },
  });
  check(markup.includes('data-session-deliverables="unwired"'), '摘要条应是 unwired 态');
  check(markup.includes('还没有接线'), '必须明说未接线');
  check(!markup.includes('data-turn-deliverable='), '未接线不得挂徽标');
  check(!markup.includes('失败') && !markup.includes('异常'), '未接线不是错误，不得写成失败/异常');
});

await test('渲染：截断态给出「仅列出最近 N 轮」；形状异常态停止渲染计数', () => {
  const truncated = renderList({
    steps: [{ id: 's1', seq: 1, role: 'assistant', content: 'x', summary: null, createdAt: null }],
    deliverables: { state: 'ready', snapshot: snapshot([turn({ turnSeq: 1 })], true) },
  });
  check(truncated.includes('data-session-deliverables-truncated="true"'), '截断说明必须渲染');
  check(truncated.includes('仅列出最近 1 轮'), '截断说明应带轮次数量');

  const bad = renderList({
    steps: [{ id: 's1', seq: 1, role: 'assistant', content: 'x', summary: null, createdAt: null }],
    deliverables: { state: 'bad_shape', snapshot: null },
  });
  check(bad.includes('data-session-deliverables="bad_shape"'), '形状异常态必须显式');
  check(!bad.includes('data-turn-deliverable='), '形状异常不得渲染任何计数');
});

await test('渲染：没有会话 id 且未注入 ⇒ 不渲染摘要条（idle）', () => {
  const markup = renderToStaticMarkup(
    React.createElement(parts.SessionMessageList, { detail: null, status: null, deliverables: null }),
  );
  check(!markup.includes('data-session-deliverables'), '无会话时不渲染摘要条');
});

console.log(`\nsession-deliverables-badge.selftest: ${passed} passed`);
