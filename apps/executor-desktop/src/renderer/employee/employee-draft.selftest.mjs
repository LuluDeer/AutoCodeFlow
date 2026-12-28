/**
 * C3（Wave 30）员工会话**草稿持久化** selftest（裸 Node，ts.transpileModule 逐文件求值）。
 *
 * 运行：node src/renderer/employee/employee-draft.selftest.mjs
 *
 * 覆盖：
 *  ① 键名：`acf.employee.draft.<employeeId>.<sessionId>`，steer 用 `.steer` 后缀；
 *     空员工/空会话 ⇒ 空键（不写没有归属的键）；
 *  ② sanitizeDraft：非字符串 ⇒ ''、超 4000 截断（**不丢整段**）、中间空白原样保留；
 *  ③ 读写：写读一致、`savedAt` 落盘、空草稿**不写键**（含只打空格）；
 *  ④ 分键隔离：同员工不同会话、同会话不同员工、message vs steer 互不串；
 *  ⑤ TTL：7 天前的记录读到即清理并返回空（state/reason 可辨），时钟回拨不误杀；
 *  ⑥ 损坏：坏 JSON / 非对象 / text 非字符串 / savedAt 非有限数 / 空正文 ⇒ 不抛 + 清理；
 *  ⑦ 存储不可用：无 storage / getItem 抛错 / setItem 抛错 ⇒ 内存兜底 + 本次可用，不抛；
 *  ⑧ persistDraft：空 ⇒ 删键、非空 ⇒ 写；这就是「发送成功/显式清空后删键」的唯一入口；
 *  ⑨ 「写一半 → 切会话 → 切回 → 重启」的存储面语义（新 storage 实例共享同一份底层数据）；
 *  ⑩ 文案 zh/en 键集相等且非空；
 *  ⑪ 静态护栏：纯函数层不 import react / 不碰 IPC，`window` 只出现在 resolveDraftStorage；
 *     SessionPane 接线（恢复/防抖/删键/提示/游标 flush）都在位。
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
      esModuleInterop: true,
    },
    fileName: file,
  }).outputText;
  const mod = { exports: {} };
  const requireStub = (spec) => {
    if (Object.prototype.hasOwnProperty.call(deps, spec)) return deps[spec];
    throw new Error(`employee-draft selftest: ${file} 出现未注入依赖 ${spec}`);
  };
  new Function('require', 'module', 'exports', js)(requireStub, mod, mod.exports);
  return mod.exports;
}

const draft = loadTsModule(resolve(here, 'employee-draft.ts'));
const textsZh = loadTsModule(resolve(here, 'employee-draft-texts.ts'), {
  '../i18n': { resolveRendererLocale: () => 'zh' },
});
const textsEn = loadTsModule(resolve(here, 'employee-draft-texts.ts'), {
  '../i18n': { resolveRendererLocale: () => 'en' },
});

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log(`ok - ${name}`);
}

/** 内存 localStorage 替身；`shared` 让两个实例指向同一份底层数据（模拟重启后还在）。 */
function memoryStorage(shared) {
  const map = shared ?? new Map();
  return {
    map,
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => {
      map.set(key, String(value));
    },
    removeItem: (key) => {
      map.delete(key);
    },
    keys: () => [...map.keys()],
  };
}

/** 会抛的存储替身：read 抛 / write 抛 / 两者都抛。 */
function throwingStorage(where = 'both') {
  return {
    getItem: () => {
      if (where === 'read' || where === 'both') throw new Error('read denied');
      return null;
    },
    setItem: () => {
      if (where === 'write' || where === 'both') throw new Error('quota exceeded');
    },
    removeItem: () => {
      throw new Error('remove denied');
    },
  };
}

const DAY = 24 * 60 * 60 * 1000;
const NOW = 1_700_000_000_000;

/* -------------------------------- ① 键名 -------------------------------- */

test('① 键名：按员工+会话分键，steer 用 .steer 后缀，空 id ⇒ 空键', () => {
  const key = draft.draftStorageKey('emp-1', 'sess-1');
  assert.equal(key, 'acf.employee.draft.emp-1.sess-1');
  assert.equal(draft.draftStorageKey('emp-1', 'sess-1', 'steer'), 'acf.employee.draft.emp-1.sess-1.steer');
  assert.ok(key.startsWith(draft.DRAFT_KEY_PREFIX));
  assert.equal(draft.draftStorageKey('', 'sess-1'), '');
  assert.equal(draft.draftStorageKey('emp-1', '  '), '');
  assert.equal(draft.draftStorageKey('x'.repeat(draft.DRAFT_ID_MAX + 1), 'sess-1'), '');
  assert.equal(draft.DRAFT_MAX_CHARS, 4000);
  assert.equal(draft.DRAFT_TTL_MS, 7 * DAY);
  assert.equal(draft.DRAFT_DEBOUNCE_MS, 500);
});

/* ----------------------------- ② sanitizeDraft --------------------------- */

test('② sanitizeDraft：非字符串空串、超长截断、排版空白保留', () => {
  assert.equal(draft.sanitizeDraft(undefined), '');
  assert.equal(draft.sanitizeDraft(null), '');
  assert.equal(draft.sanitizeDraft(42), '');
  assert.equal(draft.sanitizeDraft('第一行\n  缩进第二行'), '第一行\n  缩进第二行');
  const long = 'x'.repeat(4100);
  const cut = draft.sanitizeDraft(long);
  assert.equal(cut.length, draft.DRAFT_MAX_CHARS, '超长应截断到 4000');
  assert.equal(cut, long.slice(0, 4000), '截断应保留前缀');
  assert.equal(draft.sanitizeDraft('abc', 2), 'ab', 'max 可注入');
  assert.ok(draft.isDraftEmpty('   \n '), '全空白视为空草稿');
  assert.ok(!draft.isDraftEmpty(' 有内容 '), '非空草稿');
  assert.ok(draft.isDraftEmpty(undefined));
});

/* -------------------------------- ③ 读写 -------------------------------- */

test('③ 写读一致、空草稿不写键、savedAt 落盘', () => {
  const store = memoryStorage();
  assert.equal(draft.writeDraft('emp-1', 'sess-1', '  写了一半的长指令 ', { storage: store, now: NOW }), true);
  const key = draft.draftStorageKey('emp-1', 'sess-1');
  const parsed = JSON.parse(store.getItem(key));
  assert.equal(parsed.text, '  写了一半的长指令 ');
  assert.equal(parsed.savedAt, NOW);

  const back = draft.readDraft('emp-1', 'sess-1', { storage: store, now: NOW + 1000 });
  assert.equal(back.text, '  写了一半的长指令 ');
  assert.equal(back.savedAt, NOW);
  assert.equal(back.restored, true);
  assert.equal(back.state, 'ok');
  assert.equal(back.reason, 'ok');

  // 空草稿 / 纯空白：写不落键、已有键被删掉。
  assert.equal(draft.writeDraft('emp-1', 'sess-2', '', { storage: store, now: NOW }), false);
  assert.equal(store.getItem(draft.draftStorageKey('emp-1', 'sess-2')), null);
  assert.equal(
    draft.writeDraft('emp-1', 'sess-1', '   ', { storage: store, now: NOW }),
    false,
    '纯空白没有写进任何正文',
  );
  assert.equal(store.getItem(key), null, '纯空白草稿应删键');

  // 没有草稿时读：空、restored=false、reason=missing（不是损坏）。
  const missing = draft.readDraft('emp-1', 'sess-1', { storage: store, now: NOW });
  assert.equal(missing.text, '');
  assert.equal(missing.restored, false);
  assert.equal(missing.reason, 'missing');
  assert.equal(missing.state, 'ok');

  // 超长正文写入被截断到 4000（不是丢弃整段）。
  draft.writeDraft('emp-1', 'sess-1', 'y'.repeat(4500), { storage: store, now: NOW });
  assert.equal(JSON.parse(store.getItem(key)).text.length, draft.DRAFT_MAX_CHARS);
});

/* ------------------------------ ④ 分键隔离 ------------------------------ */

test('④ 分键隔离：会话/员工/类别三向都不串', () => {
  const store = memoryStorage();
  draft.writeDraft('emp-1', 'sess-A', 'A 会话的草稿', { storage: store, now: NOW });
  draft.writeDraft('emp-1', 'sess-B', 'B 会话的草稿', { storage: store, now: NOW });
  draft.writeDraft('emp-2', 'sess-A', '另一个员工的草稿', { storage: store, now: NOW });
  draft.writeDraft('emp-1', 'sess-A', 'steer 的内容', { storage: store, kind: 'steer', now: NOW });

  assert.equal(draft.readDraft('emp-1', 'sess-A', { storage: store, now: NOW }).text, 'A 会话的草稿');
  assert.equal(draft.readDraft('emp-1', 'sess-B', { storage: store, now: NOW }).text, 'B 会话的草稿');
  assert.equal(draft.readDraft('emp-2', 'sess-A', { storage: store, now: NOW }).text, '另一个员工的草稿');
  assert.equal(
    draft.readDraft('emp-1', 'sess-A', { storage: store, kind: 'steer', now: NOW }).text,
    'steer 的内容',
  );
  assert.equal(store.keys().length, 4, '四个独立键');
  // 清掉 message 不动 steer。
  draft.clearDraft('emp-1', 'sess-A', { storage: store });
  assert.equal(
    draft.readDraft('emp-1', 'sess-A', { storage: store, kind: 'steer', now: NOW }).text,
    'steer 的内容',
  );
  assert.equal(draft.readDraft('emp-1', 'sess-A', { storage: store, now: NOW }).text, '');
});

/* --------------------------------- ⑤ TTL -------------------------------- */

test('⑤ TTL：7 天前的草稿读到即清理，刚写的六天前仍可用', () => {
  const store = memoryStorage();
  const key = draft.draftStorageKey('emp-1', 'sess-1');
  store.setItem(key, JSON.stringify({ text: '很久以前写的', savedAt: NOW - 8 * DAY }));
  const old = draft.readDraft('emp-1', 'sess-1', { storage: store, now: NOW });
  assert.equal(old.text, '', '超 TTL 不应恢复');
  assert.equal(old.reason, 'expired');
  assert.equal(old.restored, false);
  assert.equal(store.getItem(key), null, '过期键应被清理');

  store.setItem(key, JSON.stringify({ text: '六天前写的', savedAt: NOW - 6 * DAY }));
  const fresh = draft.readDraft('emp-1', 'sess-1', { storage: store, now: NOW });
  assert.equal(fresh.text, '六天前写的');
  assert.equal(fresh.reason, 'ok');

  // 时钟回拨（savedAt 在未来）：不误杀。
  store.setItem(key, JSON.stringify({ text: '未来时间戳', savedAt: NOW + 5 * DAY }));
  assert.equal(draft.readDraft('emp-1', 'sess-1', { storage: store, now: NOW }).text, '未来时间戳');
});

/* -------------------------------- ⑥ 损坏 -------------------------------- */

test('⑥ 损坏一律降级：坏 JSON / 非对象 / 字段非法 / 空正文，均不抛且清理', () => {
  const cases = [
    ['坏 JSON', '{not json'],
    ['数组', JSON.stringify([{ text: 'x', savedAt: NOW }])],
    ['null', 'null'],
    ['text 非字符串', JSON.stringify({ text: 42, savedAt: NOW })],
    ['savedAt 非法', JSON.stringify({ text: 'x', savedAt: 'today' })],
    ['空正文', JSON.stringify({ text: '   ', savedAt: NOW })],
  ];
  for (const [name, raw] of cases) {
    const store = memoryStorage();
    store.setItem(draft.draftStorageKey('emp-1', 'sess-1'), raw);
    const result = draft.readDraft('emp-1', 'sess-1', { storage: store, now: NOW });
    assert.equal(result.text, '', `${name} 应回退空草稿`);
    assert.equal(result.restored, false, `${name} 不应报「已恢复」`);
    assert.equal(
      result.state,
      name === '空正文' ? 'ok' : 'corrupt',
      `${name} 的存储健康态应为 corrupt（空正文视为 empty）`,
    );
    assert.ok(
      result.reason === 'corrupt' || result.reason === 'empty',
      `${name} reason 应可辨（实际 ${result.reason}）`,
    );
    assert.equal(store.getItem(draft.draftStorageKey('emp-1', 'sess-1')), null, `${name} 应清理坏键`);
  }
  // 解析器本体逐值可断言。
  assert.equal(draft.parseDraftRecord(undefined, NOW).reason, 'missing');
  assert.equal(draft.parseDraftRecord('', NOW).reason, 'missing');
  assert.equal(draft.parseDraftRecord('{"text":"a","savedAt":1}', NOW, 10).reason, 'expired');
  assert.equal(
    draft.parseDraftRecord(JSON.stringify({ text: 'a', savedAt: NOW - 1000 }), NOW, 10 * DAY).reason,
    'ok',
  );
});

/* --------------------------- ⑦ 存储不可用降级 --------------------------- */

test('⑦ 存储不可用：无 storage / 读抛 / 写抛 一律退化内存，不抛', () => {
  // 显式 null（且 Node 里没有 window）⇒ 内存兜底。
  assert.equal(draft.resolveDraftStorage(), null, '裸 Node 下没有 localStorage');
  const remembered = draft.writeDraft('emp-1', 'sess-1', '内存兜底的草稿', { storage: null, now: NOW });
  assert.equal(remembered, false, '没落进持久层就不能声称写成功');
  const readBack = draft.readDraft('emp-1', 'sess-1', { storage: null, now: NOW });
  assert.equal(readBack.text, '内存兜底的草稿', '本次会话内仍可用（内存兜底）');
  assert.equal(readBack.state, 'unavailable');

  // 读抛：不抛出，返回空 + unavailable。
  const brokenRead = throwingStorage('read');
  const degraded = draft.readDraft('emp-2', 'sess-9', { storage: brokenRead, now: NOW });
  assert.equal(degraded.text, '');
  assert.equal(degraded.state, 'unavailable');

  // 写抛：返回 false（调用方据此不吹「已保存」），不抛。
  const brokenWrite = throwingStorage('write');
  assert.equal(draft.writeDraft('emp-2', 'sess-9', '写不进去也要能继续输入', { storage: brokenWrite, now: NOW }), false);
  assert.equal(
    draft.readDraft('emp-2', 'sess-9', { storage: brokenWrite, now: NOW }).text,
    '写不进去也要能继续输入',
    '写失败后内存兜底仍能读回（防抖窗口内切会话不丢）',
  );
});

/* ---------------------------- ⑧ persistDraft ---------------------------- */

test('⑧ persistDraft：非空写、空删（发送成功/显式清空的唯一落盘入口）', () => {
  const store = memoryStorage();
  const key = draft.draftStorageKey('emp-1', 'sess-1');
  assert.equal(draft.persistDraft('emp-1', 'sess-1', '要发的内容', { storage: store, now: NOW }), true);
  assert.ok(store.getItem(key), '非空应写键');

  // 发送成功：SessionPane 把 draft 置空 → persistDraft('') → 删键。
  assert.equal(draft.persistDraft('emp-1', 'sess-1', '', { storage: store, now: NOW }), true);
  assert.equal(store.getItem(key), null, '发送成功后键必须消失');
  // 显式清空 / 只剩空格 同样删键。
  draft.writeDraft('emp-1', 'sess-1', '又写了一点', { storage: store, now: NOW });
  draft.persistDraft('emp-1', 'sess-1', '   \n ', { storage: store, now: NOW });
  assert.equal(store.getItem(key), null);
});

/* ----------------------- ⑨ 重启后仍在（存储面语义） ---------------------- */

test('⑨ 「写一半 → 切会话 → 切回 → 重启」：存储面上内容不丢', () => {
  const underlying = new Map();
  const before = memoryStorage(underlying);
  draft.persistDraft('emp-1', 'sess-A', '带一段本机文件摘录的长指令', { storage: before, now: NOW });

  // 切到 B 再切回 A：不串号，A 的草稿仍在。
  assert.equal(draft.readDraft('emp-1', 'sess-B', { storage: before, now: NOW }).text, '');
  assert.equal(draft.readDraft('emp-1', 'sess-A', { storage: before, now: NOW }).text, '带一段本机文件摘录的长指令');

  // 模拟重启：新的 storage 实例（同一份底层数据 = 同一磁盘）。
  const after = memoryStorage(underlying);
  const restored = draft.readDraft('emp-1', 'sess-A', { storage: after, now: NOW + 60_000 });
  assert.equal(restored.text, '带一段本机文件摘录的长指令');
  assert.equal(restored.restored, true, '重启后应能给出恢复提示');
});

/* --------------------------------- ⑩ 文案 -------------------------------- */

test('⑩ 文案：zh/en 键集严格一致且取词非空', () => {
  const zh = Object.keys(textsZh.EMPLOYEE_DRAFT_TEXTS.zh).sort();
  const en = Object.keys(textsEn.EMPLOYEE_DRAFT_TEXTS.en).sort();
  assert.deepEqual(zh, en);
  for (const key of zh) {
    assert.ok(textsZh.tDraft(key).length > 0, `zh 缺文案 ${key}`);
    assert.ok(textsEn.tDraft(key).length > 0, `en 缺文案 ${key}`);
  }
  assert.equal(textsZh.tDraft('employee.draft.restored'), '已恢复上次未发送内容');
  assert.ok(textsEn.tDraft('employee.draft.restored').includes('unsent draft'));
});

/* ------------------------------- ⑪ 护栏 -------------------------------- */

test('⑪ 静态护栏：纯函数层不碰 React/IPC，window 只出现在 resolveDraftStorage', () => {
  const src = readFileSync(resolve(here, 'employee-draft.ts'), 'utf8');
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  assert.ok(!/from 'react'/.test(code), '纯函数层不得依赖 React');
  assert.ok(!code.includes('electron'), '纯函数层不得碰 IPC');
  assert.ok(!code.includes('require('), '纯函数层不得 require');
  // window 只允许出现在 resolveDraftStorage（唯一的 DOM 探测点）。
  const lines = code.split('\n');
  const probeStart = lines.findIndex((line) => line.includes('export function resolveDraftStorage'));
  const probeEnd = lines.findIndex((line, index) => index > probeStart && line.startsWith('function storageOf'));
  assert.ok(probeStart > 0 && probeEnd > probeStart, 'resolveDraftStorage / storageOf 必须存在');
  lines.forEach((line, index) => {
    if (!/\bwindow\b/.test(line)) return;
    assert.ok(index > probeStart && index < probeEnd, `window 只允许出现在 resolveDraftStorage，实际第 ${index} 行：${line.trim()}`);
  });
  for (const name of ['draftStorageKey', 'sanitizeDraft', 'readDraft', 'writeDraft', 'clearDraft', 'persistDraft', 'isDraftEmpty']) {
    assert.ok(new RegExp(`export function ${name}\\(`).test(code), `缺少导出 ${name}`);
  }
});

test('⑪b SessionPane 接线：恢复 / 防抖 / 删键 / 提示 / 游标 flush', () => {
  const pane = readFileSync(resolve(here, 'SessionPane.tsx'), 'utf8');
  for (const token of [
    "from './employee-draft'",
    'resolveDraftStorage(',
    'readDraft(',
    'persistDraft(',
    'DRAFT_DEBOUNCE_MS',
    "kind: 'steer'",
    'draftScopeRef',
    'flushDraftWrites',
    'queueDraftWrite',
    'employee-draft-restored',
    'onDraftChange={handleDraftChange}',
    'onSteerDraftChange={handleSteerDraftChange}',
  ]) {
    assert.ok(pane.includes(token), `SessionPane 缺少 C3 接线：${token}`);
  }
  // 切会话（含卸载）必须先 flush：清理函数是丢内容的那一秒的唯一防线。
  assert.ok(/return \(\) => \{\s*flushDraftWrites\(\);\s*\};/.test(pane), '恢复 effect 的清理函数必须 flush 防抖中的写入');
  // 空草稿不写键：persistDraft 之前必须过 isDraftEmpty 判据。
  assert.ok(pane.includes('isDraftEmpty(text)'), '清空必须立即落盘（删键）');
  // 空间上不允许把草稿塞回 useState 初值（那会绕过恢复逻辑）。
  assert.ok(!/useState\(\(\) => readDraft/.test(pane), '草稿恢复必须在 effect 里做（要 await 存储健康态）');
});

assert.ok(passed >= 11, `用例数偏少：${passed}`);
console.log(`employee-draft selftest: ${passed} passed`);
