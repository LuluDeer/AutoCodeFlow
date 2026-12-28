/**
 * W32：`employee-session-facts.ts` 的薄封装与 channel 契约自检。
 *
 * 断言面向**失败语义**（这是本仓反复强调的一类）：入参非法必须零请求、路径逐字、
 * 错误原样透传、三条 channel 名逐字。不做真网。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  EMPLOYEE_SESSION_FACTS_CHANNELS,
  getEmployeeSessionContextFolds,
  getEmployeeSessionDeliverables,
  getEmployeeSessionQueue,
  registerEmployeeSessionFactsIpcHandlers,
} from './employee-session-facts';

const SID = '11111111-2222-3333-4444-555555555555';
let passed = 0;
function ok(name: string): void {
  passed += 1;
  console.log(`ok - ${name}`);
}

function recorder(payload: unknown = { ok: true, data: {} }) {
  const calls: string[] = [];
  return {
    calls,
    request: async (path: string) => {
      calls.push(path);
      return payload as never;
    },
  };
}

async function run(): Promise<void> {
  // ① channel 字面量
  assert.equal(EMPLOYEE_SESSION_FACTS_CHANNELS.queue, 'acfConsole:employeeSessionQueue');
  assert.equal(EMPLOYEE_SESSION_FACTS_CHANNELS.contextFolds, 'acfConsole:employeeSessionContextFolds');
  assert.equal(EMPLOYEE_SESSION_FACTS_CHANNELS.deliverables, 'acfConsole:employeeSessionDeliverables');
  ok('① 三条 channel 是字面量且逐字对上');

  // ② 路径逐字
  const q = recorder();
  await getEmployeeSessionQueue(SID, { request: q.request });
  assert.deepEqual(q.calls, [`/api/agent/sessions/${SID}/queue`]);
  const f = recorder();
  await getEmployeeSessionContextFolds(`  ${SID}  `, { request: f.request });
  assert.deepEqual(f.calls, [`/api/agent/sessions/${SID}/context-folds`]);
  const d = recorder();
  await getEmployeeSessionDeliverables(SID, { request: d.request });
  assert.deepEqual(d.calls, [`/api/agent/session-deliverables/${SID}`]);
  ok('② 三条路径逐字（含两侧空白 trim）');

  // ③ 非法入参零请求
  for (const bad of ['', '  ', '../x', 'abc def', 42, null, undefined, 'a'.repeat(200)]) {
    const r = recorder();
    const out = await getEmployeeSessionQueue(bad as never, { request: r.request });
    assert.equal(out.ok, false);
    assert.deepEqual(r.calls, []);
  }
  ok('③ 非法 sessionId ⇒ ok:false 且零请求');

  // ④ 错误原样透传
  const denied = await getEmployeeSessionQueue(SID, {
    request: async () => ({ ok: false, error: 'AGENT_SESSION_NOT_FOUND' }) as never,
  });
  assert.deepEqual(denied, { ok: false, error: 'AGENT_SESSION_NOT_FOUND' });
  ok('④ 服务端错误原样透传（不包装、不降级）');

  // ⑤ 抛错兜底为 ok:false
  const thrown = await getEmployeeSessionContextFolds(SID, {
    request: async () => {
      throw new Error('boom');
    },
  });
  assert.equal(thrown.ok, false);
  ok('⑤ request 抛错 ⇒ ok:false + 短错误串');

  // ⑥ 注册面：三条都注册、入参非法仍回 ok:false
  const handled = new Map<string, (e: unknown, i: unknown) => Promise<unknown>>();
  const acfIpc = {
    handle: (channel: string, fn: (e: unknown, i: unknown) => Promise<unknown>) => {
      handled.set(channel, fn);
    },
  };
  const rec = recorder();
  registerEmployeeSessionFactsIpcHandlers(acfIpc as never, { request: rec.request });
  assert.equal(handled.size, 3);
  const queueHandler = handled.get('acfConsole:employeeSessionQueue');
  assert.ok(queueHandler);
  const badOut = (await queueHandler({}, { sessionId: 'nope' })) as { ok: boolean };
  assert.equal(badOut.ok, false);
  assert.deepEqual(rec.calls, []);
  ok('⑥ 注册三条 channel；handler 层非法入参零请求');

  // ⑦ 源码护栏：不 import electron、不写日志、不伪造空结构
  const src = readFileSync(join(process.cwd(), 'src/main/acf-console/employee-session-facts.ts'), 'utf8');
  assert.ok(!/from 'electron'/.test(src));
  assert.ok(!src.includes('console.'));
  assert.ok(!/data: \[\]/.test(src), '不得伪造空列表/空结构');
  ok('⑦ 源码护栏：无 electron、无 console、不伪造空结构');

  console.log(`\nemployee-session-facts selftest: ${passed} groups passed`);
}

void run().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
