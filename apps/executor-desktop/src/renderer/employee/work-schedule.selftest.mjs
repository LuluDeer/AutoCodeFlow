/**
 * C8 员工在岗时段 selftest（裸 Node，ts.transpileModule 逐文件求值，无 DOM）。
 *
 * 运行：node src/renderer/employee/work-schedule.selftest.mjs
 * 覆盖：工作日/时段文案；时区当地时钟；跨零点（归前一天）；24h 整圈；
 * 起止边界秒（含起、不含止）；周末；enabled=false/null 的全时语义；坏时区/坏值；
 * IPC 包络归一；组件 active 门禁 / 切员工作废在途 / 错误重试 / 只读。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import React from 'react';
import { createUiStub } from '../local-agent/selftest-ui-stub.mjs';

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
    throw new Error(`work-schedule selftest: ${file} 出现未注入依赖 ${spec}`);
  };
  new Function('require', 'module', 'exports', js)(requireShim, mod, mod.exports);
  return mod.exports;
}

const view = loadTsModule(resolve(here, 'work-schedule-view.ts'));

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

const SH = 'Asia/Shanghai';
const NY = 'America/New_York';

function sched(overrides = {}) {
  return {
    enabled: true,
    startHour: 9,
    endHour: 18,
    timezone: SH,
    workDays: [1, 2, 3, 4, 5],
    ...overrides,
  };
}

function at(iso) {
  return new Date(iso);
}

// ── 文案 ────────────────────────────────────────────────────────────────────
test('工作日文案：连续区间、离散、整周、周界合并、空数组', () => {
  assert.equal(view.formatWorkScheduleDays([1, 2, 3, 4, 5]), '周一–周五');
  assert.equal(view.formatWorkScheduleDays([5, 4, 3, 2, 1]), '周一–周五');
  assert.equal(view.formatWorkScheduleDays([1, 3, 5]), '周一、周三、周五');
  assert.equal(view.formatWorkScheduleDays([0, 1, 2, 3, 4, 5, 6]), '每天');
  assert.equal(view.formatWorkScheduleDays([0, 6]), '周六–周日');
  assert.equal(view.formatWorkScheduleDays([5, 6, 0, 1]), '周五–周一');
  assert.equal(view.formatWorkScheduleDays([0]), '周日');
  assert.equal(view.formatWorkScheduleDays([]), '未设置工作日');
  assert.equal(view.formatWorkScheduleDays([1, 1, 2]), '周一–周二', '重复值去重');
  assert.equal(view.formatWorkScheduleDays([9, -1, 1.5]), '未设置工作日', '坏值被过滤');
});

test('时段文案：普通 / 跨零点 / 24 小时整圈 / 24:00 结束', () => {
  assert.equal(view.formatWorkScheduleHours(9, 18), '09:00–18:00');
  assert.equal(view.formatWorkScheduleHours(22, 6), '22:00–次日 06:00');
  assert.equal(view.formatWorkScheduleHours(9, 9), '全天 24 小时');
  assert.equal(view.formatWorkScheduleHours(0, 24), '00:00–24:00');
  assert.equal(view.formatWorkScheduleHours(0, 1), '00:00–01:00');
  assert.equal(
    view.describeWorkSchedule(sched()),
    '周一–周五 09:00–18:00（Asia/Shanghai）',
  );
});

// ── 当地时钟 ────────────────────────────────────────────────────────────────
test('当地时钟按 timezone 取星期/分钟（不读宿主时区）；同一时刻两地不同', () => {
  const sh = view.workScheduleLocalClock(at('2026-01-05T01:00:00Z'), SH);
  assert.deepEqual(sh, { weekday: 1, minuteOfDay: 540 });
  const ny = view.workScheduleLocalClock(at('2026-01-05T01:00:00Z'), NY);
  assert.deepEqual(ny, { weekday: 0, minuteOfDay: 20 * 60 });
  assert.equal(view.workScheduleLocalClock(at('2026-01-05T01:00:00Z'), 'Not/AZone'), null);
  assert.equal(view.workScheduleLocalClock(new Date('nope'), SH), null);
  assert.equal(view.workScheduleLocalClock(at('2026-01-05T01:00:00Z'), ''), null);
});

test('DST：纽约夏令时/冬令时按当地墙钟取时（Intl 而非固定 UTC 偏移）', () => {
  assert.deepEqual(view.workScheduleLocalClock(at('2026-03-09T13:30:00Z'), NY), {
    weekday: 1,
    minuteOfDay: 9 * 60 + 30,
  });
  assert.deepEqual(view.workScheduleLocalClock(at('2026-11-02T14:30:00Z'), NY), {
    weekday: 1,
    minuteOfDay: 9 * 60 + 30,
  });
  // 2026-03-08 02:00 本地跳到 03:00：01:59 → 03:00
  assert.deepEqual(view.workScheduleLocalClock(at('2026-03-08T06:59:00Z'), NY), {
    weekday: 0,
    minuteOfDay: 1 * 60 + 59,
  });
  assert.deepEqual(view.workScheduleLocalClock(at('2026-03-08T07:00:00Z'), NY), {
    weekday: 0,
    minuteOfDay: 3 * 60,
  });
});

// ── 状态：普通窗 ────────────────────────────────────────────────────────────
test('普通窗：起含止不含、边界秒、周末', () => {
  const s = sched();
  const on = (iso) => view.workScheduleStatus(s, at(iso));

  assert.equal(on('2026-01-05T01:00:00Z').state, 'on-duty'); // 周一 09:00:00
  assert.equal(on('2026-01-05T01:00:00Z').label, '在岗');
  assert.equal(on('2026-01-05T01:00:00Z').inWindow, true);
  assert.ok(on('2026-01-05T01:00:00Z').line.includes('当前：在岗'));
  assert.ok(on('2026-01-05T01:00:00Z').line.includes('Asia/Shanghai'));
  assert.ok(on('2026-01-05T01:00:00Z').line.includes('周一–周五 09:00–18:00'));

  assert.equal(on('2026-01-05T00:59:59Z').state, 'off-duty'); // 08:59:59
  assert.equal(on('2026-01-05T00:59:59Z').label, '已下班');
  assert.equal(on('2026-01-05T09:59:59Z').state, 'on-duty'); // 17:59:59
  assert.equal(on('2026-01-05T10:00:00Z').state, 'off-duty'); // 18:00:00 不含
  assert.equal(on('2026-01-03T04:00:00Z').state, 'off-duty'); // 周六 12:00
  assert.equal(on('2026-01-05T09:59:59Z').inWindow, true);
  assert.equal(on('2026-01-05T10:00:00Z').inWindow, false);
});

// ── 跨零点 ──────────────────────────────────────────────────────────────────
test('跨零点（22→6）：当天晚间 + 次日凌晨归前一天（开班日）', () => {
  const s = sched({ startHour: 22, endHour: 6, workDays: [1] });
  const on = (iso) => view.workScheduleStatus(s, at(iso));

  assert.equal(on('2026-01-05T14:00:00Z').state, 'on-duty'); // 周一 22:00
  assert.equal(on('2026-01-05T13:59:00Z').state, 'off-duty'); // 周一 21:59
  assert.equal(on('2026-01-05T15:59:59Z').state, 'on-duty'); // 周一 23:59:59
  assert.equal(on('2026-01-05T16:00:00Z').state, 'on-duty'); // 周二 00:00
  assert.equal(on('2026-01-05T21:59:59Z').state, 'on-duty'); // 周二 05:59:59
  assert.equal(on('2026-01-05T22:00:00Z').state, 'off-duty'); // 周二 06:00（止不含）
  assert.equal(on('2026-01-04T21:59:00Z').state, 'off-duty'); // 周一 05:59 → 归周日，非工作日
  assert.equal(on('2026-01-06T14:00:00Z').state, 'off-duty'); // 周二 22:00 → 周二不是工作日
  assert.equal(on('2026-01-06T15:00:00Z').state, 'off-duty');
});

test('跨零点（22→6）：跨周末也按「前一天」判（周日班 → 周一凌晨在岗）', () => {
  const s = sched({ startHour: 22, endHour: 6, workDays: [0] });
  assert.equal(view.workScheduleStatus(s, at('2026-01-04T14:00:00Z')).state, 'on-duty'); // 周日 22:00
  assert.equal(view.workScheduleStatus(s, at('2026-01-04T21:59:00Z')).state, 'on-duty'); // 周一 05:59
  assert.equal(view.workScheduleStatus(s, at('2026-01-05T14:00:00Z')).state, 'off-duty'); // 周一 22:00
});

test('24 小时整圈（startHour===endHour）：当天 09:00 到次日 08:59', () => {
  const s = sched({ startHour: 9, endHour: 9, workDays: [1] });
  const on = (iso) => view.workScheduleStatus(s, at(iso));
  assert.equal(on('2026-01-05T01:00:00Z').state, 'on-duty'); // 周一 09:00
  assert.equal(on('2026-01-05T00:59:00Z').state, 'off-duty'); // 周一 08:59 → 周日
  assert.equal(on('2026-01-06T00:59:00Z').state, 'on-duty'); // 周二 08:59 → 周一班
  assert.equal(on('2026-01-06T01:00:00Z').state, 'off-duty'); // 周二 09:00
  assert.ok(view.describeWorkSchedule(s).includes('全天 24 小时'));
});

// ── 时区 / 全时 / 未启用 / 坏值 ─────────────────────────────────────────────
test('时区：同一时刻按各自墙钟判定（纽约 10:00 在岗 vs 上海 23:00 下班）', () => {
  const ny = sched({ timezone: NY });
  const sh = sched({ timezone: SH });
  assert.equal(view.workScheduleStatus(ny, at('2026-01-05T15:00:00Z')).state, 'on-duty');
  assert.equal(view.workScheduleStatus(sh, at('2026-01-05T15:00:00Z')).state, 'off-duty');
  assert.equal(view.workScheduleStatus(ny, at('2026-01-05T01:00:00Z')).state, 'off-duty'); // 纽约周日 20:00
  assert.equal(view.workScheduleStatus(sh, at('2026-01-05T01:00:00Z')).state, 'on-duty');
});

test('null（未配置）→ 全时在岗（未设置工作时段）', () => {
  const st = view.workScheduleStatus(null, at('2026-01-05T01:00:00Z'));
  assert.equal(st.state, 'full-time');
  assert.equal(st.inWindow, true);
  assert.equal(st.line, '全时在岗（未设置工作时段）');
  assert.equal(view.workScheduleStatus(undefined, at('2026-01-05T01:00:00Z')).state, 'full-time');
});

test('enabled=false → 未启用（按全时在岗处理），不是停用/已下班', () => {
  const st = view.workScheduleStatus(
    sched({ enabled: false, timezone: 'Not/AZone' }),
    at('2026-01-05T01:00:00Z'),
  );
  assert.equal(st.state, 'disabled');
  assert.equal(st.label, '未启用');
  assert.equal(st.inWindow, true);
  assert.ok(st.line.includes('未启用'));
  assert.ok(st.line.includes('当前：在岗'));
  assert.ok(st.line.includes('按全时在岗处理'));
});

test('坏值：时区非法 / 坏字段 / 坏 Date 一律 invalid 不抛', () => {
  assert.equal(
    view.workScheduleStatus(sched({ timezone: 'Mars/Olympus' }), at('2026-01-05T01:00:00Z')).state,
    'invalid',
  );
  assert.equal(view.workScheduleStatus(sched({ startHour: 24 }), at('2026-01-05T01:00:00Z')).state, 'invalid');
  assert.equal(view.workScheduleStatus(sched({ endHour: 0 }), at('2026-01-05T01:00:00Z')).state, 'invalid');
  assert.equal(view.workScheduleStatus(sched({ workDays: ['x'] }), at('2026-01-05T01:00:00Z')).state, 'invalid');
  assert.equal(view.workScheduleStatus(sched({ workDays: null }), at('2026-01-05T01:00:00Z')).state, 'invalid');
  assert.equal(view.workScheduleStatus(sched(), new Date('bad')).state, 'invalid');
  assert.equal(view.workScheduleStatus(sched(), undefined).state, 'invalid');
  const bad = view.workScheduleStatus(sched({ timezone: 'Mars/Olympus' }), at('2026-01-05T01:00:00Z'));
  assert.equal(bad.inWindow, null, 'invalid 不得声称在岗');
});

// ── 归一 / 包络 ────────────────────────────────────────────────────────────
test('normalize / parse：null=none、合法=ok、坏形状=invalid', () => {
  assert.deepEqual(view.parseWorkSchedule(null), { kind: 'none' });
  const ok = view.parseWorkSchedule(sched());
  assert.equal(ok.kind, 'ok');
  assert.equal(ok.schedule.startHour, 9);
  assert.deepEqual(ok.schedule.workDays, [1, 2, 3, 4, 5]);
  assert.deepEqual(view.parseWorkSchedule({}), { kind: 'invalid' });
  assert.equal(view.normalizeWorkSchedule(null), null);
  assert.equal(view.normalizeWorkSchedule(sched({ enabled: 'true' })), null);
  assert.equal(view.normalizeWorkSchedule(sched({ timezone: '   ' })), null);
  assert.equal(view.normalizeWorkSchedule(sched({ startHour: 1.5 })), null);
  assert.equal(view.normalizeWorkSchedule(sched({ workDays: [1, 7] })), null);
  assert.deepEqual(view.normalizeWorkSchedule(sched({ workDays: [5, 5, 1] })).workDays, [1, 5]);
});

test('IPC 包络：ok:null → 未配置；ok:obj → 配置；ok:坏 → invalid；error → error', () => {
  assert.deepEqual(view.employeeWorkScheduleOutcome({ ok: true, data: null }), {
    kind: 'ok',
    schedule: null,
  });
  const ok = view.employeeWorkScheduleOutcome({ ok: true, data: sched() });
  assert.equal(ok.kind, 'ok');
  assert.equal(ok.schedule.timezone, SH);
  assert.equal(view.employeeWorkScheduleOutcome({ ok: true, data: {} }).kind, 'invalid');
  assert.deepEqual(view.employeeWorkScheduleOutcome({ ok: false, error: '工作时段请求失败' }), {
    kind: 'error',
    message: '工作时段请求失败',
  });
  assert.deepEqual(view.employeeWorkScheduleOutcome(null), {
    kind: 'error',
    message: '工作时段返回格式异常',
  });
  assert.deepEqual(view.employeeWorkScheduleOutcome({ ok: false }), {
    kind: 'error',
    message: '加载工作时段失败',
  });
});

// ── 组件 ───────────────────────────────────────────────────────────────────
function makeHookRunner() {
  const state = new Map();
  const memo = new Map();
  const effects = new Map();
  const cleanups = new Map();
  let cursor = 0;
  const pending = [];
  const changed = (prev, next) =>
    !prev ||
    !Array.isArray(next) ||
    next.length !== prev.length ||
    next.some((value, i) => !Object.is(value, prev[i]));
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
    useRef(init) {
      const i = cursor++;
      if (!state.has(i)) state.set(i, { current: init });
      return state.get(i);
    },
    useMemo(fn, deps) {
      const i = cursor++;
      const prev = memo.get(i);
      if (!prev || changed(prev.deps, deps)) memo.set(i, { deps, value: fn() });
      return memo.get(i).value;
    },
    useCallback(fn, deps) {
      const i = cursor++;
      const prev = memo.get(i);
      if (!prev || changed(prev.deps, deps)) memo.set(i, { deps, value: fn });
      return memo.get(i).value;
    },
    useEffect(fn, deps) {
      const i = cursor++;
      const prev = effects.get(i);
      if (!changed(prev?.deps, deps)) return;
      effects.set(i, { deps });
      pending.push({ i, fn });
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
      for (const { i, fn } of list) {
        const off = cleanups.get(i);
        if (typeof off === 'function') off();
        const next = fn();
        cleanups.set(i, typeof next === 'function' ? next : null);
      }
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
    useMemo: (...args) => runner.hooks.useMemo(...args),
    useCallback: (...args) => runner.hooks.useCallback(...args),
    useRef: (...args) => runner.hooks.useRef(...args),
  };
  const uiStub = createUiStub(React.createElement);
  const lineModule = loadTsModule(resolve(here, 'WorkScheduleLine.tsx'), {
    react: reactStub,
    '../ui': uiStub,
    './work-schedule-view': view,
  });
  const Line = lineModule.default;

  const calls = [];
  let respond = async () => ({ ok: true, data: null });
  const api = {
    get: async (employeeId) => {
      calls.push(employeeId);
      return respond();
    },
  };
  const props = { employeeId: 'emp-1', active: false, api };
  const render = () => runner.render(() => Line({ ...props }));
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

  await testAsync('组件：active=false 不发请求；active=true 后显示全时（null）', async () => {
    let tree = render();
    runner.flush();
    await settle();
    tree = render();
    assert.equal(calls.length, 0);

    props.active = true;
    tree = render();
    runner.flush();
    await settle();
    tree = render();
    assert.equal(calls.length, 1);
    assert.equal(calls[0], 'emp-1');
    assert.ok(textOf(tree).includes('全时在岗（未设置工作时段）'));
    assert.ok(textOf(tree).includes('不代表有可用算力'), '必须说明在岗 ≠ 算力');
  });

  await testAsync('组件：配置存在 → 一行「在岗时段：… · 当前：…」，注明时区', async () => {
    respond = async () => ({ ok: true, data: sched() });
    props.employeeId = 'emp-2';
    let tree = render();
    runner.flush();
    await settle();
    tree = render();
    assert.equal(calls[calls.length - 1], 'emp-2');
    const text = textOf(tree);
    assert.ok(text.includes('在岗时段：周一–周五 09:00–18:00（Asia/Shanghai）'));
    assert.ok(text.includes('当前：'));
    assert.ok(text.includes('不代表有可用算力'));
  });

  await testAsync('组件：坏配置 → 配置无法解析；错误 → 可重试', async () => {
    respond = async () => ({ ok: true, data: {} });
    props.employeeId = 'emp-3';
    let tree = render();
    runner.flush();
    await settle();
    tree = render();
    assert.equal(byTestId(tree, 'work-schedule-invalid').length, 1);
    assert.ok(textOf(tree).includes('在岗时段：配置无法解析'));

    respond = async () => ({ ok: false, error: '工作时段请求失败' });
    props.employeeId = 'emp-4';
    tree = render();
    runner.flush();
    await settle();
    tree = render();
    assert.equal(byTestId(tree, 'work-schedule-error').length, 1);
    assert.ok(textOf(tree).includes('工作时段请求失败'));

    const retry = walk(tree).find(
      (node) => node.type === uiStub.Button && textOf(node) === '重试',
    );
    assert.ok(retry);
    const before = calls.length;
    respond = async () => ({ ok: true, data: null });
    retry.props.onClick();
    await settle();
    tree = render();
    assert.equal(calls.length, before + 1);
    assert.ok(textOf(tree).includes('全时在岗（未设置工作时段）'));
  });

  await testAsync('组件：切员工作废在途响应（旧员工迟到数据不得串号）', async () => {
    let resolveSlow;
    const slow = new Promise((resolve) => {
      resolveSlow = resolve;
    });
    respond = async () => slow;
    props.employeeId = 'emp-5';
    let tree = render();
    runner.flush();
    assert.equal(calls[calls.length - 1], 'emp-5');

    props.employeeId = 'emp-6';
    respond = async () => ({ ok: true, data: null });
    tree = render();
    runner.flush();
    await settle();
    tree = render();
    assert.equal(calls[calls.length - 1], 'emp-6');
    assert.ok(textOf(tree).includes('全时在岗（未设置工作时段）'));

    resolveSlow({ ok: true, data: sched({ timezone: 'Mars/Olympus' }) });
    await settle();
    tree = render();
    assert.equal(textOf(tree).includes('配置无法解析'), false, '迟到响应不得覆盖新员工');
  });

  await testAsync('组件：只读，无编辑入口；切走 active=false 停发请求', async () => {
    const tree = render();
    const buttons = walk(tree).filter((node) => node.type === uiStub.Button);
    for (const b of buttons) assert.equal(textOf(b), '重试');
    const text = textOf(tree);
    for (const word of ['编辑', '保存', '删除', '新建', '提交']) {
      assert.equal(text.includes(word), false, `不应出现写操作文案：${word}`);
    }
    const before = calls.length;
    props.active = false;
    render();
    runner.flush();
    await settle();
    assert.equal(calls.length, before, 'active=false 不得再发请求');
  });

  // 卸载清理（ticker 的 clearInterval）
  render();
  runner.flush();
}

function stripComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
}

function sourceGuardTests() {
  test('抽屉挂载 WorkScheduleLine（employeeId + active）；组件 active 门禁/清空/无 IPC 直连', () => {
    const drawerSrc = stripComments(readFileSync(resolve(here, 'EmployeeDrawer.tsx'), 'utf8'));
    assert.ok(drawerSrc.includes('<WorkScheduleLine employeeId={selected.employeeId} active={active} />'));
    const src = stripComments(readFileSync(resolve(here, 'WorkScheduleLine.tsx'), 'utf8'));
    const viewSrc = stripComments(readFileSync(resolve(here, 'work-schedule-view.ts'), 'utf8'));
    assert.ok(src.includes('if (!active) return'));
    assert.ok(src.includes('seqRef.current += 1'));
    assert.ok(src.includes('setOutcome(null)'));
    assert.ok(src.includes('employeeWorkScheduleOutcome'));
    assert.ok(
      !src.includes('acfConsole:employeeWorkScheduleGet') && !src.includes('ipcRenderer'),
      'channel 字面量只出现在 main/preload，组件只走 window.electronAPI.acfConsole 桥',
    );
    assert.ok(!viewSrc.includes('electronAPI') && !viewSrc.includes('acfConsole'));
    assert.ok(!viewSrc.includes('window'));
    assert.ok(viewSrc.includes('Intl.DateTimeFormat'), '必须按 timezone 取当地时钟');
  });
}

await componentTests();
sourceGuardTests();
console.log(`\nwork-schedule selftest ok (${passed} tests)`);
