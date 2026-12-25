/**
 * C3（Wave 32）桌面**上下文折叠**读面 selftest（裸 Node：纯函数逐值 + 桥替身 + 静态护栏）。
 *
 * 运行：node src/renderer/employee/session-context-fold.selftest.mjs
 *
 * 缺口：服务端有 `contextFoldLedger` / `contextFoldStreak`（每轮折叠的派生账本）与
 * `context_not_converging` 的成因，但桌面此前零读面 ——「它怎么忘了前面说的」无解。
 *
 * 覆盖：
 *  ① 信封非法 ⇒ null（**绝不**伪造空列表；UI 据此显式报错）；
 *  ② 三态 `absent` / `empty` / `present` 可分辨（缺省不得被当成「未折叠」）；
 *  ③ 条目只取四列白名单，坏值 ⇒ null，缺轮次的行丢弃；
 *  ④ `isContextFoldVisible`：只有「确实有事实」才占位（未折叠不占位）；
 *  ⑤ 渲染片段顺序：结论/风险 → 明细 → 「被截断 / 被丢弃」的标注；
 *  ⑥ 桥三态：缺席 ⇒ unavailable（不渲染）、失败 ⇒ error（显式提示）、成功 ⇒ ready；
 *  ⑦ 静态护栏：小节只挂一次、标记齐全、模块不新开取数通道、错误分支不冒充「未折叠」；
 *  ⑧ 文案 zh/en 成对。
 */
import assert from 'node:assert/strict';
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
  const requireStub = (spec) => {
    if (Object.prototype.hasOwnProperty.call(deps, spec)) return deps[spec];
    throw new Error(`session-context-fold selftest: ${file} 出现未注入依赖 ${spec}`);
  };
  new Function('require', 'module', 'exports', js)(requireStub, mod, mod.exports);
  return mod.exports;
}

const fold = loadTsModule(resolve(here, 'session-context-fold.ts'));
function textsFor(locale) {
  return loadTsModule(resolve(here, 'texts.ts'), {
    '../i18n': { resolveRendererLocale: () => locale },
  });
}
const textsZh = textsFor('zh');
const textsEn = textsFor('en');

let passed = 0;
/**
 * 用例执行器：**支持 async**（桥三态那组必须等 promise；否则断言落在 unhandled
 * rejection 里，selftest 会假绿——这正是本仓“自述通过”的经典形态）。
 */
async function test(name, fn) {
  await fn();
  passed += 1;
  console.log(`ok - ${name}`);
}

/** 服务端投影的完整形状（按 `AgentContextFoldResponseDto` 逐字段）。 */
function response(overrides = {}) {
  return {
    state: 'present',
    streak: 0,
    streakLimit: 2,
    converged: false,
    attribution: null,
    entries: [
      { turnSeq: 7, tokensBefore: 26_500, tokensAfter: 21_400, foldedMessages: 6, foldedToolCallIds: ['c1'], digestHash: 'd'.repeat(64), maxTokens: 24_000, streakAfter: 1 },
    ],
    total: 1,
    limit: 5,
    truncated: false, // mutation-residue-ok: truncated/degraded 是「这次读数是否完整」的派生态，由输入长度与观测结果推导，不是钉死的实现常量
    dropped: 0,
    ...overrides,
  };
}

/* --------------------------- ① 信封非法 ⇒ null --------------------------- */

await test('① 信封非法 ⇒ null（不伪造空列表）', () => {
  for (const raw of [null, undefined, [], 'present', 42, {}, { entries: 'nope' }, { entries: null }]) {
    assert.equal(fold.normalizeContextFoldResponse(raw), null, JSON.stringify(raw));
  }
});

/* ------------------------------ ② 三态 --------------------------------- */

await test('② absent / empty / present 三态可分辨', () => {
  assert.equal(fold.normalizeContextFoldResponse(response({ state: 'absent', entries: [], total: 0 })).state, 'absent');
  assert.equal(fold.normalizeContextFoldResponse(response({ state: 'empty', entries: [], total: 0 })).state, 'empty');
  assert.equal(fold.normalizeContextFoldResponse(response()).state, 'present');
});

await test('② 缺 state 时按行数回落（有行 ⇒ present，无行 ⇒ absent），绝不编 empty', () => {
  assert.equal(fold.normalizeContextFoldResponse(response({ state: undefined })).state, 'present');
  assert.equal(
    fold.normalizeContextFoldResponse(response({ state: undefined, entries: [], total: 0 })).state,
    'absent',
  );
});

await test('② 旧服务端未给 streakLimit / limit 时给 0/默认，而不是 NaN', () => {
  const view = fold.normalizeContextFoldResponse(
    response({ streakLimit: undefined, limit: undefined, total: 'abc', dropped: -3 }),
  );
  assert.equal(view.streakLimit, 0);
  assert.equal(view.limit, fold.CONTEXT_FOLD_VIEW_LIMIT);
  assert.equal(view.total, 1); // 坏 total 回落成实际行数
  assert.equal(view.dropped, 0); // 负数 → null → 0
});

/* --------------------------- ③ 条目白名单 ------------------------------- */

await test('③ 条目只保留四列（服务端多给的列不进渲染层）', () => {
  const view = fold.normalizeContextFoldResponse(response());
  assert.deepEqual(Object.keys(view.entries[0]).sort(), [
    'foldedMessages',
    'tokensAfter',
    'tokensBefore',
    'turnSeq',
  ]);
});

await test('③ 缺轮次/坏轮次的行丢弃；坏数字 ⇒ null（不填 0）', () => {
  const view = fold.normalizeContextFoldResponse(
    response({
      entries: [
        { turnSeq: 3, tokensBefore: 'abc', tokensAfter: Number.NaN, foldedMessages: -1 },
        { turnSeq: 0 },
        { turnSeq: 'x' },
        null,
        'nope',
        { turnSeq: 4, tokensBefore: 100, tokensAfter: 50, foldedMessages: 2 },
      ],
    }),
  );
  assert.equal(view.entries.length, 2);
  assert.deepEqual(view.entries.map((e) => e.turnSeq), [3, 4]);
  assert.equal(view.entries[0].tokensBefore, null);
  assert.equal(view.entries[0].tokensAfter, null);
  assert.equal(view.entries[0].foldedMessages, null);
  assert.equal(view.entries[1].tokensAfter, 50);
});

await test('③ 归因：码为空 ⇒ null；detail 只保留原文（不做任何解析）', () => {
  const view = fold.normalizeContextFoldResponse(
    response({ attribution: { code: '  ', detail: 'x' } }),
  );
  assert.equal(view.attribution, null);
  const withCode = fold.normalizeContextFoldResponse(
    response({
      converged: true,
      attribution: { code: 'context_not_converging', detail: '连续 2 轮折叠后仍超窗（folded=6）' },
    }),
  );
  assert.deepEqual(withCode.attribution, {
    code: 'context_not_converging',
    detail: '连续 2 轮折叠后仍超窗（folded=6）',
  });
});

/* ------------------------- ④ 是否占位（不占位即不渲染） --------------------- */

await test('④ 未折叠 / 无事实 ⇒ 不占位（常态不占位）', () => {
  assert.equal(fold.isContextFoldVisible(null), false);
  const absent = fold.normalizeContextFoldResponse(response({ state: 'absent', entries: [], total: 0 }));
  const empty = fold.normalizeContextFoldResponse(response({ state: 'empty', entries: [], total: 0 }));
  assert.equal(fold.isContextFoldVisible(absent), false);
  assert.equal(fold.isContextFoldVisible(empty), false);
  assert.equal(fold.isContextFoldEmpty(absent), true);
  assert.equal(fold.isContextFoldEmpty(empty), true);
});

await test('④ 行 / 连续未收敛 / 已终止 / 有归因 —— 任一条成立就占位', () => {
  const withRows = fold.normalizeContextFoldResponse(response({ streak: 0 }));
  const withStreak = fold.normalizeContextFoldResponse(response({ entries: [], total: 0, streak: 1 }));
  const converged = fold.normalizeContextFoldResponse(
    response({
      entries: [],
      total: 0,
      state: 'empty',
      converged: true,
      attribution: { code: 'context_not_converging', detail: 'x' },
    }),
  );
  const onlyAttribution = fold.normalizeContextFoldResponse(
    response({ entries: [], total: 0, state: 'absent', attribution: { code: 'context_unrecoverable', detail: 'y' } }),
  );
  assert.equal(fold.isContextFoldVisible(withRows), true);
  assert.equal(fold.isContextFoldVisible(withStreak), true);
  assert.equal(fold.isContextFoldVisible(converged), true);
  assert.equal(fold.isContextFoldVisible(onlyAttribution), true);
  assert.equal(fold.isContextFoldEmpty(withStreak), false);
});

/* ------------------------------ ⑤ 片段顺序 ------------------------------ */

await test('⑤ 顺序：结论/风险 → 明细 → 截断标注 → 丢弃标注', () => {
  const view = fold.normalizeContextFoldResponse(
    response({
      entries: [
        { turnSeq: 5, tokensBefore: 30_000, tokensAfter: 25_000, foldedMessages: 4 },
        { turnSeq: 6, tokensBefore: 28_000, tokensAfter: 23_000, foldedMessages: 3 },
      ],
      streak: 1,
      total: 9,
      truncated: true, // mutation-residue-ok: truncated/degraded 是「这次读数是否完整」的派生态，由输入长度与观测结果推导，不是钉死的实现常量
      dropped: 2,
    }),
  );
  const parts = fold.contextFoldParts(view);
  assert.deepEqual(parts.map((p) => p.kind), ['streak', 'entry', 'entry', 'truncated', 'dropped']);
  assert.equal(parts[0].remaining, 1); // streakLimit 2 - streak 1
  assert.deepEqual(parts[3], { kind: 'truncated', shown: 2, total: 9 });
  assert.deepEqual(parts[4], { kind: 'dropped', dropped: 2 });
});

await test('⑤ 已终止时只出结论（不再显示「再 N 轮」的风险提示）', () => {
  const view = fold.normalizeContextFoldResponse(
    response({
      converged: true,
      streak: 2,
      entries: [],
      total: 0,
      attribution: { code: 'context_not_converging', detail: '连续 2 轮折叠后仍超窗' },
    }),
  );
  const parts = fold.contextFoldParts(view);
  assert.equal(parts[0].kind, 'converged');
  assert.equal(parts.filter((p) => p.kind === 'streak').length, 0);
});

await test('⑤ streakLimit 未知（旧服务端）⇒ remaining=0，不编阈值', () => {
  const view = fold.normalizeContextFoldResponse(response({ streakLimit: 0, streak: 1 }));
  const parts = fold.contextFoldParts(view);
  assert.equal(parts[0].limit, 0);
  assert.equal(parts[0].remaining, 0);
});

/* ------------------------------- ⑥ 桥三态 ------------------------------- */

function withBridge(fn) {
  const previous = globalThis.window;
  globalThis.window = { electronAPI: { acfConsole: fn === null ? {} : { employeeSessionContextFolds: fn } } };
  return () => {
    if (previous === undefined) delete globalThis.window;
    else globalThis.window = previous;
  };
}

await test('⑥ 三态（await 形态）：缺席/成功/失败互斥', async () => {
  // 缺席
  let restore = withBridge(null);
  try {
    assert.deepEqual(await fold.loadSessionContextFolds('sess-1'), { kind: 'unavailable' });
  } finally {
    restore();
  }
  // 成功：信封 ok:true + 合法 data
  const calls = [];
  restore = withBridge(async (args) => {
    calls.push(args);
    return { ok: true, data: response() };
  });
  try {
    const ready = await fold.loadSessionContextFolds('sess-1');
    assert.equal(ready.kind, 'ready');
    assert.equal(ready.view.entries[0].turnSeq, 7);
    assert.deepEqual(calls[0], { sessionId: 'sess-1', limit: fold.CONTEXT_FOLD_VIEW_LIMIT });
  } finally {
    restore();
  }
});

await test('⑥ 失败信封 / 抛错 / 坏 data / 空 sessionId ⇒ error（显式，不静默）', async () => {
  let restore = withBridge(async () => ({ ok: false, error: 'boom' }));
  try {
    assert.deepEqual(await fold.loadSessionContextFolds('sess-1'), { kind: 'error' });
  } finally {
    restore();
  }
  restore = withBridge(async () => {
    throw new Error('ipc down');
  });
  try {
    assert.deepEqual(await fold.loadSessionContextFolds('sess-1'), { kind: 'error' });
  } finally {
    restore();
  }
  restore = withBridge(async () => ({ ok: true, data: { entries: 'nope' } }));
  try {
    assert.deepEqual(await fold.loadSessionContextFolds('sess-1'), { kind: 'error' });
  } finally {
    restore();
  }
  restore = withBridge(async () => ({ ok: true, data: response() }));
  try {
    assert.deepEqual(await fold.loadSessionContextFolds('   '), { kind: 'error' });
  } finally {
    restore();
  }
});

/* ----------------------------- ⑦ 静态护栏 ------------------------------- */

await test('⑦ 会话面只挂一次小节，标记齐全，且不新开取数通道', () => {
  const pane = readFileSync(resolve(here, 'SessionPane.tsx'), 'utf8');
  const occurrences = pane.split('SessionContextFoldSection').length - 1;
  // 一次 import、一次引用 = 2；多于 2 说明挂了两处（重复渲染同一份账本）。
  assert.equal(occurrences, 2, `SessionContextFoldSection 出现 ${occurrences} 次（应为 2）`);
  assert.ok(pane.includes('<SessionContextFoldSection state={folds} onRetry={reloadFolds} />'));
  assert.ok(pane.includes("{ kind: 'unavailable' }"), '初始态必须是 unavailable（未接线不渲染）');

  const parts = readFileSync(resolve(here, 'SessionPaneParts.tsx'), 'utf8');
  assert.ok(parts.includes('data-context-fold="present"'));
  assert.ok(parts.includes('data-context-fold="error"'));
  assert.ok(parts.includes('data-fold-part={part.kind}'));
  // 错误分支必须显式说「读取失败」，不得复用「未折叠」这类正向措辞。
  assert.ok(parts.includes("tEmployee('employee.fold.loadFailed')"));

  const moduleSrc = readFileSync(resolve(here, 'session-context-fold.ts'), 'utf8');
  assert.ok(!/from '\.\/api'/.test(moduleSrc), '折叠读面不得绕开桥自取数');
  assert.ok(!moduleSrc.includes('dangerouslySetInnerHTML'));
  assert.ok(moduleSrc.includes("const CONTEXT_FOLD_BRIDGE_FN = 'employeeSessionContextFolds'"));
});

/* ------------------------------ ⑧ 文案成对 ----------------------------- */

await test('⑧ 文案 zh/en 成对：折叠小节键集一致', () => {
  const zhKeys = Object.keys(textsZh.EMPLOYEE_TEXTS.zh);
  const enKeys = Object.keys(textsEn.EMPLOYEE_TEXTS.en);
  assert.deepEqual([...zhKeys].sort(), [...enKeys].sort());
  for (const key of [
    'employee.fold.title',
    'employee.fold.streak',
    'employee.fold.converged',
    'employee.fold.entry',
    'employee.fold.entryPartial',
    'employee.fold.entryBare',
    'employee.fold.truncated',
    'employee.fold.dropped',
    'employee.fold.loadFailed',
  ]) {
    assert.ok(zhKeys.includes(key), `zh 缺键 ${key}`);
    assert.ok(enKeys.includes(key), `en 缺键 ${key}`);
  }
  assert.equal(textsZh.tContextFoldCode('context_not_converging'), '连续折叠仍超窗');
  assert.equal(textsZh.tContextFoldCode('made_up_code'), '上下文问题');
  assert.equal(textsEn.tContextFoldCode('context_unrecoverable'), 'Over the window and folding had no effect');
});

assert.ok(passed >= 16, `用例数偏少：${passed}`);
console.log(`session-context-fold selftest: ${passed} passed`);
