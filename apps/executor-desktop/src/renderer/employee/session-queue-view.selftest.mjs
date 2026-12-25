/**
 * C10（Wave 32）· 「为什么还没开始跑」成因行的 selftest（裸 Node：纯函数 + 桥替身）。
 *
 * 运行：node src/renderer/employee/session-queue-view.selftest.mjs
 *
 * 覆盖：
 *  ① 四态文案逐字（排队中 / 队列里已没有它的任务 / worker 在册但不再消费 / 队列状态未知），
 *     另加两种结构成因（队列已暂停 / 没有 worker 在消费）各自可辨；
 *  ② 成因矩阵：pending × (有活 job / 积压 / 停摆 / 空转) 与 waiting_input × (有/无活 job)
 *     以及 running/终态**不**出线；
 *  ③ 三态：桥缺失 / IPC 失败 / 尚未读 / degraded / workers 未知 —— 前者「未知」，
 *     「尚未读」**不**闪未知（否则每次进会话面都会先跳一行假警报）；
 *  ④ 缺字段与坏形状：四个布尔位缺任何一个都按「形状不认识」处理（返回 null，
 *     **不**用 false 顶替）；不认识的成因码**不**当成「没停摆」；
 *  ⑤ zh/en 键集一致；
 *  ⑥ 静态护栏：SessionPane 用本模块（不自造判定/不显示全局数字、只有两种状态出海）。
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
    throw new Error(`session-queue selftest: ${file} 出现未注入依赖 ${spec}`);
  };
  new Function('require', 'module', 'exports', js)(requireStub, mod, mod.exports);
  return mod.exports;
}

const view = loadTsModule(resolve(here, 'session-queue-view.ts'));
const textsZh = loadTsModule(resolve(here, 'session-queue-texts.ts'), {
  '../i18n': { resolveRendererLocale: () => 'zh' },
});
const textsEn = loadTsModule(resolve(here, 'session-queue-texts.ts'), {
  '../i18n': { resolveRendererLocale: () => 'en' },
});

const facts = (over = {}) => ({
  hasLiveJob: false,
  jobState: null,
  backlogged: false,
  stalledReason: null,
  degraded: false, // mutation-residue-ok: truncated/degraded 是「这次读数是否完整」的派生态，由输入长度与观测结果推导，不是钉死的实现常量
  workersKnown: true,
  ...over,
});

const lineOf = (status, f, failed = false) =>
  view.deriveSessionQueueLine({ status, facts: f, failed });

// ① 文案逐字（要求里给出的四句必须原样在这里）。
const zh = (key) => textsZh.tSessionQueue(key);
assert.equal(zh('employee.queue.queued'), '排队中，等待执行器取走');
assert.equal(zh('employee.queue.lost'), '队列里已没有它的任务，需要重新入队');
assert.equal(zh('employee.queue.idle'), 'worker 在册但不再消费，任务会一直等着');
assert.equal(zh('employee.queue.unknown'), '队列状态未知，暂时读不到停下来的原因');
assert.equal(zh('employee.queue.paused'), '队列已暂停，恢复后才会执行');
assert.equal(zh('employee.queue.noWorker'), '没有 worker 在消费，任务会一直等着');
assert.notEqual(zh('employee.queue.paused'), zh('employee.queue.noWorker'));

// ⑤ zh/en 键集一致（缺键会静默回退成键名，那是最难发现的一种漂移）。
assert.deepEqual(
  Object.keys(textsZh.SESSION_QUEUE_TEXTS.zh).sort(),
  Object.keys(textsEn.SESSION_QUEUE_TEXTS.en).sort(),
);

// ② 成因矩阵
assert.deepEqual(lineOf('pending', facts({ hasLiveJob: true })), {
  state: 'queued',
  textKey: 'employee.queue.queued',
  tone: 'info',
});
assert.equal(lineOf('pending', facts({ backlogged: true })).state, 'lost');
assert.equal(lineOf('pending', facts({ stalledReason: 'paused' })).state, 'paused');
assert.equal(lineOf('pending', facts({ stalledReason: 'no-worker' })).state, 'no-worker');
assert.equal(lineOf('pending', facts({ stalledReason: 'idle-stuck' })).state, 'idle');
// waiting_input：队列里本来就不该有 job ⇒「没有活 job」不说话（不制造假警报）；
// 但它**真的**还在队列里时要说（例如延迟的自动续跑）。
assert.equal(lineOf('waiting_input', facts({ hasLiveJob: false })), null);
assert.equal(lineOf('waiting_input', facts({ hasLiveJob: true })).state, 'queued');
assert.equal(lineOf('waiting_input', facts({ backlogged: true })).state, 'lost');
// 运行中/终态/未知状态都不出线：它们不需要「为什么还没开始」。
for (const status of ['running', 'succeeded', 'failed', 'aborted', 'budget_exceeded', null]) {
  assert.equal(lineOf(status, facts({ hasLiveJob: true })), null, `status=${status} 不应出线`);
}
// 结构成因优先于单会话成因（队列拉闸时「重新入队」是无效建议）。
assert.equal(lineOf('pending', facts({ backlogged: true, stalledReason: 'paused' })).state, 'paused');

// ③ 三态
assert.equal(lineOf('pending', null, true).state, 'unknown'); // 桥缺失/读取失败
assert.equal(lineOf('pending', null, false), null); // 尚未读 ⇒ 不闪未知
assert.equal(lineOf('pending', facts({ hasLiveJob: true, degraded: true })).state, 'unknown'); // mutation-residue-ok: truncated/degraded 是「这次读数是否完整」的派生态，由输入长度与观测结果推导，不是钉死的实现常量
assert.equal(lineOf('pending', facts({ hasLiveJob: true, workersKnown: false })).state, 'unknown');
// degraded 时即便服务端给了成因也显示未知（服务端自己说这次读数不可信）。
assert.equal(
  lineOf('pending', facts({ degraded: true, stalledReason: 'paused' })).state, // mutation-residue-ok: truncated/degraded 是「这次读数是否完整」的派生态，由输入长度与观测结果推导，不是钉死的实现常量
  'unknown',
);

// ④ 缺字段 / 坏形状 / 包络
const REQUIRED = ['hasLiveJob', 'backlogged', 'degraded', 'workersKnown'];
for (const key of REQUIRED) {
  const raw = { ...facts({ hasLiveJob: true }), stalledReason: null, jobState: null };
  delete raw[key];
  assert.equal(view.sessionQueueFactsOf(raw), null, `缺 ${key} 必须按形状不认识`);
}
assert.equal(view.sessionQueueFactsOf(null), null);
assert.equal(view.sessionQueueFactsOf('nope'), null);
assert.equal(view.sessionQueueFactsOf({ ok: false, error: 'boom' }), null);
assert.deepEqual(view.sessionQueueFactsOf({ ok: true, data: facts({ backlogged: true }) }), facts({ backlogged: true }));
// 不认识的成因码 ⇒ 形状不认识（**不**当成「没停摆」）。
assert.equal(view.sessionQueueFactsOf(facts({ stalledReason: 'some-new-reason' })), null);
assert.equal(view.sessionQueueFactsOf(facts()).stalledReason, null);
// jobState 只是诊断字段：坏值不影响事实（归一成 null）。
assert.equal(view.sessionQueueFactsOf({ ...facts(), jobState: 42 }).jobState, null);

// ④b 桥读取：缺桥 / IPC reject / 坏形状一律 failed（不伪造）。
delete globalThis.window;
assert.deepEqual(await view.readEmployeeSessionQueue('s-1'), { facts: null, failed: true });
assert.equal(view.QUEUE_FACTS_POLL_MS, 15_000);
assert.deepEqual(view.SESSION_QUEUE_STATUSES, ['pending', 'waiting_input']);

globalThis.window = { electronAPI: { acfConsole: {} } };
assert.deepEqual(await view.readEmployeeSessionQueue('s-1'), { facts: null, failed: true });

globalThis.window = {
  electronAPI: {
    acfConsole: {
      employeeSessionQueue: async () => {
        throw new Error('ipc down');
      },
    },
  },
};
assert.deepEqual(await view.readEmployeeSessionQueue('s-1'), { facts: null, failed: true });

globalThis.window = {
  electronAPI: {
    acfConsole: { employeeSessionQueue: async () => ({ ok: true, data: { hasLiveJob: 'yes' } }) },
  },
};
assert.deepEqual(await view.readEmployeeSessionQueue('s-1'), { facts: null, failed: true });

globalThis.window = {
  electronAPI: {
    acfConsole: {
      employeeSessionQueue: async () => ({ ok: true, data: facts({ hasLiveJob: true }) }),
    },
  },
};
assert.deepEqual(await view.readEmployeeSessionQueue('s-1'), {
  facts: facts({ hasLiveJob: true }),
  failed: false,
});
delete globalThis.window;

// ⑥ 静态护栏（接线层不许绕过本模块，也不许出现全局数字）
const pane = readFileSync(resolve(here, 'SessionPane.tsx'), 'utf8');
assert.ok(pane.includes('readEmployeeSessionQueue'), 'SessionPane 必须走本模块读桥');
assert.ok(pane.includes('deriveSessionQueueLine'), 'SessionPane 必须走本模块判成因');
assert.ok(pane.includes('QUEUE_FACTS_POLL_MS'), '重读间隔必须用本模块常量（不许另写 3s 轮询）');
assert.ok(
  pane.includes('SESSION_QUEUE_STATUSES.includes(status)'),
  '只有 pending/waiting_input 才出海',
);
assert.ok(
  pane.includes('data-testid="employee-session-queue-line"'),
  '成因行必须带可断言的 testid',
);
const viewSource = readFileSync(resolve(here, 'session-queue-view.ts'), 'utf8');
for (const banned of ['pendingJobs', 'waitingCount', 'probed']) {
  assert.ok(!viewSource.includes(banned), `客户端不许出现全局数字字段 ${banned}`);
}
// 「不伪造 0 位」：事实归一化里不许用数值兜底（`?? 0` / `|| 0` 是把未知读成零的典型写法）。
assert.ok(!/\?\?\s*0\b/.test(viewSource), '事实归一化不许用 0 兜底');
assert.ok(!/\|\|\s*0\b/.test(viewSource), '事实归一化不许用 0 兜底');

console.log('session-queue-view selftest: 全部通过');
