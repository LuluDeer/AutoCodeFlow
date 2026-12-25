/**
 * employee-local-execution.selftest.ts — C14 员工会话 → 本机执行日志跳转（main 侧）自检。
 *
 * 覆盖：① 入参白名单（UUID 形状/限长/注入串一律 invalid，绝不进路径）；
 * ② 本机历史查找（命中/未命中/大小写/坏记录/taskId 兜底识别）；
 * ③ 编排三分支（在→found+taskId、不在→found:false、读不到→unavailable 不谎报）；
 * ④ 注册面（唯一字面量 channel，永不抛，信封形状）；
 * ⑤ 只读纪律（源码不含任何写盘调用）。
 * 用注入替身代替本机 meta 目录与后端，**不跑 electron / 不碰真盘 / 不发网**。
 *
 * 运行：随 tsconfig.selftest.json 编译后
 *   node dist-selftest/acf-console/employee-local-execution.selftest.js
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import type { GuardedIpcMain } from '../ipc-sender-guard';
import {
  EMPLOYEE_LOCAL_EXECUTION_CHANNEL,
  findLocalExecution,
  lookupLocalExecution,
  parseExecutionIdInput,
  pickLocalTaskId,
  registerEmployeeLocalExecutionIpcHandlers,
  type LocalHistoryEntryLike,
} from './employee-local-execution';

const EXEC_ID = '11111111-2222-4333-8444-555555555555';
const TASK_ID = '99999999-8888-4777-8666-555555555555';
const OTHER_EXEC = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';

let cases = 0;

async function check(name: string, fn: () => void | Promise<void>): Promise<void> {
  await fn();
  cases += 1;
  console.log(`  ok  ${name}`);
}

function entry(record: Record<string, unknown>): LocalHistoryEntryLike {
  return { file: `${String(record.executionId ?? 'x')}.json`, record };
}

/** 本机历史替身：给定 meta 记录，metaDir 参数被忽略（编排只依赖是否抛出）。 */
function fakeReader(
  records: Record<string, unknown>[],
): (metaDir: string) => Promise<LocalHistoryEntryLike[]> {
  return async () => records.map(entry);
}

/** 注册面替身：只收集 handle，不模拟 sender 闸（闸在 ipc-sender-guard 自检里）。 */
function fakeGuardedIpc(): {
  ipc: GuardedIpcMain;
  registered: { channel: string; listener: (event: unknown, input: unknown) => unknown }[];
} {
  const registered: { channel: string; listener: (event: unknown, input: unknown) => unknown }[] = [];
  const ipc = {
    handle(channel: string, listener: (event: unknown, input: unknown) => unknown) {
      registered.push({ channel, listener });
    },
    on() {
      /* 本切片不用 on */
    },
  } as unknown as GuardedIpcMain;
  return { ipc, registered };
}

async function inputChecks(): Promise<void> {
  await check('入参：合法 UUID 通过（去两端空白），形状不变', () => {
    assert.deepEqual(parseExecutionIdInput({ executionId: EXEC_ID }), { ok: true, executionId: EXEC_ID });
    assert.deepEqual(parseExecutionIdInput({ executionId: `  ${EXEC_ID}  ` }), { ok: true, executionId: EXEC_ID });
    assert.deepEqual(
      parseExecutionIdInput({ executionId: EXEC_ID.toUpperCase() }),
      { ok: true, executionId: EXEC_ID.toUpperCase() },
    );
  });

  await check('入参：非对象/缺字段/非字符串/数组一律 invalid', () => {
    for (const bad of [undefined, null, 'exec', 42, [], [{ executionId: EXEC_ID }], {}, { executionId: 1 }]) {
      const parsed = parseExecutionIdInput(bad);
      assert.equal(parsed.ok, false, `应拒绝 ${JSON.stringify(bad)}`);
    }
  });

  await check('入参：空串/超长/路径穿越/非 UUID 一律 invalid（不拼路径）', () => {
    const bads = ['', '   ', '../../etc/passwd', 'a'.repeat(65), `${EXEC_ID}-extra`, 'not-a-uuid', `${EXEC_ID}\u0000`];
    for (const bad of bads) {
      const parsed = parseExecutionIdInput({ executionId: bad });
      assert.equal(parsed.ok, false, `应拒绝 ${JSON.stringify(bad)}`);
    }
  });
}

async function lookupPureChecks(): Promise<void> {
  await check('查找：命中返回记录里的原样 ID 与真 taskId', () => {
    const hit = findLocalExecution(
      [entry({ executionId: OTHER_EXEC, taskId: TASK_ID }), entry({ executionId: EXEC_ID, taskId: TASK_ID })],
      EXEC_ID,
    );
    assert.deepEqual(hit, { found: true, executionId: EXEC_ID, taskId: TASK_ID });
  });

  await check('查找：大小写不敏感，返回值用记录里的原样大小写', () => {
    const upper = EXEC_ID.toUpperCase();
    const hit = findLocalExecution([entry({ executionId: upper })], EXEC_ID.toLowerCase());
    assert.equal(hit.found, true);
    assert.equal(hit.found && hit.executionId, upper);
  });

  await check('查找：未命中 / 空表 / 坏记录（record 缺失）都不算命中', () => {
    assert.deepEqual(findLocalExecution([], EXEC_ID), { found: false });
    assert.deepEqual(findLocalExecution([entry({ executionId: OTHER_EXEC })], EXEC_ID), { found: false });
    assert.deepEqual(
      findLocalExecution([{ file: 'broken.json', record: null }, { file: 'x.json' }], EXEC_ID),
      { found: false },
    );
    assert.deepEqual(findLocalExecution([entry({ executionId: EXEC_ID })], '  '), { found: false });
  });

  await check('taskId 口径：兜底值（taskId===executionId）视为未知，不冒充任务 ID', () => {
    assert.equal(pickLocalTaskId({ executionId: EXEC_ID, taskId: EXEC_ID }), null);
    assert.equal(pickLocalTaskId({ executionId: EXEC_ID, taskId: EXEC_ID.toUpperCase() }), null);
    assert.equal(pickLocalTaskId({ executionId: EXEC_ID }), null);
    assert.equal(pickLocalTaskId({ executionId: EXEC_ID, taskId: 'not-a-uuid' }), null);
    assert.equal(pickLocalTaskId({ executionId: EXEC_ID, taskId: TASK_ID }), TASK_ID);
    assert.equal(pickLocalTaskId(null), null);
    assert.equal(pickLocalTaskId(undefined), null);
  });
}

async function orchestrationChecks(): Promise<void> {
  await check('编排：本机命中且 meta 有 taskId → found，且不再发起补查（零网络）', async () => {
    let resolved = 0;
    const res = await lookupLocalExecution({ executionId: EXEC_ID }, {
      getWorkDir: () => '/tmp/work',
      readEntries: fakeReader([{ executionId: EXEC_ID, taskId: TASK_ID }]),
      resolveTaskId: async () => {
        resolved += 1;
        return TASK_ID;
      },
    });
    assert.deepEqual(res, { ok: true, data: { found: true, executionId: EXEC_ID, taskId: TASK_ID } });
    assert.equal(resolved, 0, 'meta 已有真 taskId 时不应再请求后端');
  });

  await check('编排：meta 缺真 taskId → 补查一次；补查失败仍 found、taskId 为 null', async () => {
    const hit = await lookupLocalExecution({ executionId: EXEC_ID }, {
      getWorkDir: () => '/tmp/work',
      // normalizeEntry 的兜底形状：taskId 被填成 executionId
      readEntries: fakeReader([{ executionId: EXEC_ID, taskId: EXEC_ID }]),
      resolveTaskId: async () => TASK_ID,
    });
    assert.deepEqual(hit, { ok: true, data: { found: true, executionId: EXEC_ID, taskId: TASK_ID } });

    const offline = await lookupLocalExecution({ executionId: EXEC_ID }, {
      getWorkDir: () => '/tmp/work',
      readEntries: fakeReader([{ executionId: EXEC_ID, taskId: EXEC_ID }]),
      resolveTaskId: async () => {
        throw new Error('network down');
      },
    });
    assert.deepEqual(offline, { ok: true, data: { found: true, executionId: EXEC_ID, taskId: null } });
  });

  await check('编排：本机没有 → found:false，且不发起补查', async () => {
    let resolved = 0;
    const res = await lookupLocalExecution({ executionId: EXEC_ID }, {
      getWorkDir: () => '/tmp/work',
      readEntries: fakeReader([{ executionId: OTHER_EXEC }]),
      resolveTaskId: async () => {
        resolved += 1;
        return TASK_ID;
      },
    });
    assert.deepEqual(res, { ok: true, data: { found: false, executionId: EXEC_ID } });
    assert.equal(resolved, 0, '不在本机时不需要后端 taskId');
  });

  await check('编排：从未有本机执行（空 meta）→ found:false（这不是谎报）', async () => {
    const res = await lookupLocalExecution({ executionId: EXEC_ID }, {
      getWorkDir: () => '/tmp/work',
      readEntries: fakeReader([]),
    });
    assert.deepEqual(res, { ok: true, data: { found: false, executionId: EXEC_ID } });
  });

  await check('编排：读不到本机历史 → unavailable，绝不回落成 found:false', async () => {
    const noWorkDir = await lookupLocalExecution({ executionId: EXEC_ID }, { getWorkDir: () => null });
    assert.equal(noWorkDir.ok, false);
    assert.equal(!noWorkDir.ok && noWorkDir.code, 'unavailable');
    assert.equal(!noWorkDir.ok && 'data' in noWorkDir, false, '不得携带 data');

    const readFailed = await lookupLocalExecution({ executionId: EXEC_ID }, {
      getWorkDir: () => '/tmp/work',
      readEntries: async () => {
        throw new Error('EACCES');
      },
    });
    assert.equal(readFailed.ok, false);
    assert.equal(!readFailed.ok && readFailed.code, 'unavailable');
  });

  await check('编排：非法入参 → invalid（不读盘、不发网）', async () => {
    let read = 0;
    const res = await lookupLocalExecution({ executionId: '../etc/passwd' }, {
      getWorkDir: () => '/tmp/work',
      readEntries: async () => {
        read += 1;
        return [];
      },
    });
    assert.equal(res.ok, false);
    assert.equal(!res.ok && res.code, 'invalid');
    assert.equal(read, 0, '非法入参不得触发任何 I/O');
  });
}

async function registrationChecks(): Promise<void> {
  await check('注册：只注册 1 个字面量 channel，名字固定', () => {
    const { ipc, registered } = fakeGuardedIpc();
    registerEmployeeLocalExecutionIpcHandlers(ipc);
    assert.equal(registered.length, 1, '恰一枚 channel');
    assert.equal(registered[0].channel, 'acfConsole:employeeLocalExecutionLookup');
    assert.equal(registered[0].channel, EMPLOYEE_LOCAL_EXECUTION_CHANNEL);
  });

  await check('注册：handler 信封形状与「永不抛」（含 undefined/数组/抛错 getter）', async () => {
    const { ipc, registered } = fakeGuardedIpc();
    registerEmployeeLocalExecutionIpcHandlers(ipc);
    const call = (input: unknown): Promise<Record<string, unknown>> =>
      registered[0].listener({}, input) as Promise<Record<string, unknown>>;

    const invalid = await call({ executionId: 12 });
    assert.equal(invalid.ok, false);
    assert.equal(invalid.code, 'invalid');
    assert.equal(typeof invalid.error, 'string');
    assert.equal('data' in invalid, false);

    const throwing = {
      get executionId(): never {
        throw new Error('boom');
      },
    };
    for (const weird of [undefined, null, [], 'x', throwing]) {
      const res = await call(weird);
      assert.equal(typeof res.ok, 'boolean', '任何入参都返回信封');
      assert.equal('data' in res || typeof res.error === 'string', true);
    }
  });
}

async function readOnlyChecks(): Promise<void> {
  await check('源码只读：不含任何写盘/建目录/删文件调用', () => {
    const source = readFileSync(
      path.resolve(__dirname, '../../src/main/acf-console/employee-local-execution.ts'),
      'utf-8',
    );
    for (const banned of ['writeFile', 'appendFile', 'mkdir', 'unlink', 'rmSync', 'createWriteStream', 'renameSync']) {
      assert.equal(source.includes(banned), false, `只读切片不得出现 ${banned}`);
    }
    assert.equal(source.includes('readHistoryEntries'), true, '应复用既有本机历史查询');
    assert.equal(source.includes("metaDirFor"), true, '应复用既有 meta 目录拼装');
  });
}

async function main(): Promise<void> {
  await inputChecks();
  await lookupPureChecks();
  await orchestrationChecks();
  await registrationChecks();
  await readOnlyChecks();
}

main()
  .then(() => {
    console.log(`\nemployee-local-execution.selftest: ${cases} cases passed`);
  })
  .catch((err: unknown) => {
    console.error(err);
    process.exit(1);
  });
