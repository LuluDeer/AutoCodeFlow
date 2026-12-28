/**
 * employee-local-file-excerpt.selftest.ts — C5 切片 A「附上本地文本」主进程纯逻辑自检。
 *
 * 无 electron / 无真网 / 无 DOM：真接线（dialog/BrowserWindow/powerMonitor）由既有
 * employee-local-file-access.selftest.ts 覆盖，这里钉住本切片自己的判据：
 *   ① 字面量 channel 与常量（摘录上限 2000、票据路径、时限）；
 *   ② 入参形状（只认 {sessionId: UUID}）；
 *   ③ 按码点截断（不切代理对 / 边界 / 0 上限 / 非字符串）；
 *   ④ 文件名单行化（控制字符、空白收缩、限长、空 → null）；
 *   ⑤ 确认文案（zh/en 都含文件名 + 员工名 + 前 N 字符；按钮下标 1 才是批准）；
 *   ⑥ 编排顺序与 fail-closed：bind → pick → confirm → decision →（仅批准）read，
 *      拒绝/取消/未批准/守卫不过一律**不读文件**；空文本/二进制 → unsupported；
 *      单飞闸门（acquire null → unavailable，成功必 release）；
 *   ⑦ 源码护栏：纯模块不 import electron/不落盘/不打印；接线复用既有 opener 与
 *      票据创建，**没有任何 /answer 调用**（摘录不产生模型调用）。
 *
 * 运行：随 tsconfig.selftest.json 编译后
 *   node dist-selftest/acf-console/employee-local-file-excerpt.selftest.js
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  EMPLOYEE_EXCERPT_CONSENT_COPY,
  EMPLOYEE_EXCERPT_MAX_CHARS,
  EMPLOYEE_EXCERPT_REJECTED_STATUSES,
  EMPLOYEE_EXCERPT_REQUEST_TIMEOUT_MS,
  EMPLOYEE_LOCAL_FILE_EXCERPT_CHANNEL,
  EMPLOYEE_LOCAL_FILE_EXCERPT_ERRORS,
  EMPLOYEE_LOCAL_FILE_EXCERPT_PATH,
  EMPLOYEE_LOCAL_FILE_EXCERPT_SESSIONS_PATH,
  employeeExcerptConsentCopy,
  employeeExcerptFileName,
  parseEmployeeLocalFileExcerptInput,
  runEmployeeLocalFileExcerpt,
  truncateEmployeeExcerpt,
  type EmployeeLocalFileExcerptRuntime,
} from './employee-local-file-excerpt-pure';
import { parseEmployeeLocalFileTicket } from './employee-local-file-access-pure';
import type { EmployeeFileAccessRequest, EmployeeFileSelection } from '../workbench-local-file-access';

const PKG_ROOT = resolve(__dirname, '..', '..');
const SESSION_ID = 'bc310d07-0953-4d12-8abe-46366820d81b';
const REQUEST_ID = '3be212e8-7a29-4b68-9478-a29d8125195d';
const NODE_ID = 'adb27c51-2c77-4e09-a759-8fcc88dabb99';
const NOW = Date.UTC(2026, 11, 25, 9, 0, 0);

let cases = 0;

function ok(name: string) {
  cases += 1;
  console.log(`ok - ${name}`);
}

/** 去掉注释后再做「不得出现 /answer」这类源码护栏（注释里说明「不调用 /answer」是正常的）。 */
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
}

const TICKET_ISO = new Date(NOW + 60_000).toISOString();

function makeRequest(
  calls: string[],
  options: { read?: () => Promise<string | null>; confirmResponse?: number; isCurrent?: () => boolean } = {},
): EmployeeFileAccessRequest {
  return {
    baseUrl: 'https://acf.example.com',
    nodeId: NODE_ID,
    accessToken: 'access-fixture',
    machineToken: 'machine-fixture',
    fetch: (() => {
      throw new Error('fixture fetch must not run');
    }) as unknown as typeof fetch,
    isCurrent: options.isCurrent ?? (() => true),
    pick: async (): Promise<EmployeeFileSelection> => {
      calls.push('pick');
      return {
        status: 'selected',
        file: {
          name: 'report.txt',
          read: async (signal: AbortSignal): Promise<string | null> => {
            calls.push(`read:${signal.aborted}`);
            return options.read ? options.read() : '第一行\n第二行';
          },
        },
      };
    },
    confirm: async (employeeName: string, fileName: string): Promise<number> => {
      calls.push(`confirm:${employeeName}:${fileName}`);
      return options.confirmResponse ?? 1;
    },
    observeInvalidation: () => () => {},
  };
}

interface RuntimeOptions {
  canOpen?: boolean;
  request?: EmployeeFileAccessRequest | null;
  bind?: EmployeeLocalFileExcerptRuntime['bind'];
  decision?: EmployeeLocalFileExcerptRuntime['decision'];
  acquire?: () => AbortController | null;
  release?: (controller: AbortController) => void;
}

function makeRuntime(calls: string[], options: RuntimeOptions = {}): EmployeeLocalFileExcerptRuntime {
  const ticket = parseEmployeeLocalFileTicket({ requestId: REQUEST_ID, expiresAt: TICKET_ISO }, NOW);
  if (!ticket.ok) throw new Error('fixture ticket must parse');
  return {
    canOpen: () => {
      calls.push('canOpen');
      return options.canOpen !== false;
    },
    createTicket: async (sessionId: string) => {
      calls.push(`ticket:${sessionId}`);
      return { ok: true as const, data: { requestId: REQUEST_ID, expiresAt: ticket.ticket.expiresAtIso } };
    },
    open: () => {
      calls.push('open');
      return options.request === undefined ? makeRequest(calls) : options.request;
    },
    bind: async (request, requestId, signal) => {
      calls.push(`bind:${requestId}`);
      if (options.bind) return options.bind(request, requestId, signal);
      return { ok: true, status: 200, data: { employeeName: '小助', sessionId: SESSION_ID } };
    },
    decision: async (request, requestId, decision, signal) => {
      calls.push(`decision:${decision}`);
      if (options.decision) return options.decision(request, requestId, decision, signal);
      return { ok: true, status: 200, data: { state: decision === 'approve' ? 'approved' : 'denied' } };
    },
    acquire: options.acquire,
    release: options.release,
    now: () => NOW,
  };
}

async function run() {
  // ① 常量与字面量 channel
  assert.equal(EMPLOYEE_LOCAL_FILE_EXCERPT_CHANNEL, 'acfConsole:employeeLocalFileExcerpt');
  assert.equal(EMPLOYEE_EXCERPT_MAX_CHARS, 2_000);
  assert.equal(EMPLOYEE_LOCAL_FILE_EXCERPT_PATH, '/api/employee-desk/local-file-access');
  assert.equal(EMPLOYEE_LOCAL_FILE_EXCERPT_SESSIONS_PATH, '/api/employee-desk/local-file-access/sessions');
  assert.equal(EMPLOYEE_EXCERPT_REQUEST_TIMEOUT_MS, 5 * 60_000);
  assert.deepEqual([...EMPLOYEE_EXCERPT_REJECTED_STATUSES], ['denied', 'cancelled', 'unavailable', 'failed', 'unsupported']);
  const pureSource = readFileSync(
    join(PKG_ROOT, 'src/main/acf-console/employee-local-file-excerpt-pure.ts'),
    'utf8',
  );
  assert.ok(pureSource.includes(`'${EMPLOYEE_LOCAL_FILE_EXCERPT_CHANNEL}'`), 'channel 必须是字面量');
  assert.ok(!/from ['"]electron['"]/.test(pureSource), '纯模块不得 import electron');
  assert.ok(!pureSource.includes('console.'), '纯模块不得静默打印');
  assert.ok(!/\bwriteFile\b/.test(pureSource), '纯模块不得落盘');
  assert.ok(!stripComments(pureSource).includes('/answer'), '纯模块不得调用 /answer（摘录不产生模型调用）');
  ok('常量 / 字面量 channel / 纯模块无 electron 无落盘无 answer');

  // ② 入参形状
  assert.deepEqual(parseEmployeeLocalFileExcerptInput({ sessionId: `  ${SESSION_ID}  ` }), {
    ok: true,
    value: { sessionId: SESSION_ID },
  });
  for (const bad of [
    null,
    undefined,
    'session',
    [],
    {},
    { sessionId: '' },
    { sessionId: '../x' },
    { sessionId: 42 },
    { sessionId: `${SESSION_ID}-extra` },
  ]) {
    const parsed = parseEmployeeLocalFileExcerptInput(bad);
    assert.equal(parsed.ok, false, `非法入参必须拒绝：${JSON.stringify(bad)}`);
    assert.equal(parsed.ok ? '' : parsed.error, EMPLOYEE_LOCAL_FILE_EXCERPT_ERRORS.invalidInput);
  }
  ok('入参：只认 {sessionId: UUID}，其余一律静态 error');

  // ③ 按码点截断
  assert.deepEqual(truncateEmployeeExcerpt('abc'), { text: 'abc', truncated: false }); // mutation-residue-ok: 摘录截断字段/夹具的显式字面量，由长度比较推导，非钉死常量
  assert.deepEqual(truncateEmployeeExcerpt('x'.repeat(2_000)), {
    text: 'x'.repeat(2_000),
    truncated: false, // mutation-residue-ok: 摘录截断字段/夹具的显式字面量，由长度比较推导，非钉死常量
  });
  const over = truncateEmployeeExcerpt('x'.repeat(2_001));
  assert.equal(over.text.length, 2_000);
  assert.equal(over.truncated, true);
  const emoji = truncateEmployeeExcerpt('\u{1F600}'.repeat(2_001));
  assert.equal(Array.from(emoji.text).length, 2_000, '按码点计数，不按 UTF-16 单元');
  assert.equal(emoji.text.length, 4_000, '2000 个 BMP 外字符 = 4000 个 UTF-16 单元');
  assert.ok(!/[\uD800-\uDBFF]$/u.test(emoji.text), '不得切出孤立高代理');
  assert.equal(truncateEmployeeExcerpt('', 10).truncated, false);
  assert.deepEqual(truncateEmployeeExcerpt('abcdef', 0), { text: '', truncated: true }); // mutation-residue-ok: 摘录截断字段/夹具的显式字面量，由长度比较推导，非钉死常量
  assert.deepEqual(truncateEmployeeExcerpt(42 as unknown as string), { text: '', truncated: false }); // mutation-residue-ok: 摘录截断字段/夹具的显式字面量，由长度比较推导，非钉死常量
  const lone = truncateEmployeeExcerpt('a\uD800', 2);
  assert.equal(lone.truncated, false, '孤立代理原样保留，不抛错');
  ok('截断：码点安全（不切代理对）/ 边界 / 0 上限 / 非字符串');

  // ④ 文件名单行化
  assert.equal(employeeExcerptFileName('a\nb\u0000c'), 'a b c');
  assert.equal(employeeExcerptFileName('  report.txt  '), 'report.txt');
  assert.equal(employeeExcerptFileName('a\u202Eswap\u2066b'), 'a swap b');
  assert.equal(employeeExcerptFileName(''), null);
  assert.equal(employeeExcerptFileName('   '), null);
  assert.equal(employeeExcerptFileName(42), null);
  assert.equal(employeeExcerptFileName(undefined), null);
  assert.equal(Array.from(employeeExcerptFileName('x'.repeat(400)) ?? '').length, 160);
  ok('文件名：控制字符/换向符折空格、空白收缩、限长 160、空 → null');

  // ⑤ 确认文案
  const zh = EMPLOYEE_EXCERPT_CONSENT_COPY.zh;
  const zhRequest = zh.request('小助', 'report.txt');
  assert.ok(zhRequest.includes('小助'), '确认文案必须含员工名');
  assert.ok(zhRequest.includes('report.txt'), '确认文案必须含文件名');
  assert.ok(zhRequest.includes(String(EMPLOYEE_EXCERPT_MAX_CHARS)), '确认文案必须含前 N 字符');
  assert.deepEqual(zh.buttons, ['拒绝', '允许并附加']);
  assert.ok(zh.detail.includes('模型'), '必须披露「会发送给中台配置的模型」');
  assert.ok(zh.detail.includes('不显示文件路径'));
  const en = employeeExcerptConsentCopy('en');
  assert.ok(en.request('Aya', 'notes.md').includes('Aya'));
  assert.ok(en.request('Aya', 'notes.md').includes('notes.md'));
  assert.deepEqual(en.buttons, ['Deny', 'Allow and attach']);
  assert.ok(en.detail.includes('model'));
  assert.equal(employeeExcerptConsentCopy('zh').title, zh.title);
  assert.equal(employeeExcerptConsentCopy('ja').title, zh.title, '未知语言回落 zh');
  assert.equal(employeeExcerptConsentCopy(undefined).title, zh.title);
  ok('确认文案：zh/en 含员工名 + 文件名 + 前 N 字符 + 模型披露');

  // ⑥ 编排顺序与 fail-closed
  {
    const calls: string[] = [];
    const result = await runEmployeeLocalFileExcerpt({ sessionId: SESSION_ID }, makeRuntime(calls));
    assert.deepEqual(result, {
      ok: true,
      data: { status: 'excerpt', name: 'report.txt', text: '第一行\n第二行', truncated: false }, // mutation-residue-ok: 摘录截断字段/夹具的显式字面量，由长度比较推导，非钉死常量
    });
    assert.deepEqual(calls, [
      'canOpen',
      `ticket:${SESSION_ID}`,
      'open',
      `bind:${REQUEST_ID}`,
      'pick',
      'confirm:小助:report.txt',
      'decision:approve',
      'read:false',
    ], '顺序：守卫→票据→open→bind→选文件→确认→decision→读取');
    ok('成功路径：顺序正确，且**没有**任何 answer 请求');
  }

  {
    const calls: string[] = [];
    const result = await runEmployeeLocalFileExcerpt(
      { sessionId: SESSION_ID },
      makeRuntime(calls, { request: makeRequest(calls, { confirmResponse: 0 }) }),
    );
    assert.deepEqual(result, { ok: true, data: { status: 'denied' } });
    assert.deepEqual(calls.filter((c) => c.startsWith('read')), [], '拒绝后绝不读文件');
    assert.ok(calls.includes('decision:deny'), '拒绝也要走完 decision');
    ok('用户拒绝：走完 decision 但**不读文件**，状态 denied');
  }

  {
    const calls: string[] = [];
    const result = await runEmployeeLocalFileExcerpt(
      { sessionId: SESSION_ID },
      makeRuntime(calls, {
        request: makeRequest(calls, { confirmResponse: 1 }),
        decision: async () => ({ ok: true, status: 200, data: { state: 'pending' } }),
      }),
    );
    assert.deepEqual(result, { ok: true, data: { status: 'failed' } });
    assert.deepEqual(calls.filter((c) => c.startsWith('read')), [], '未批准绝不读文件');
    ok('decision 未返回 approved：failed 且不读文件');
  }

  {
    const calls: string[] = [];
    const result = await runEmployeeLocalFileExcerpt(
      { sessionId: SESSION_ID },
      makeRuntime(calls, {
        request: makeRequest(calls, {
          confirmResponse: 1,
          read: async () => null,
        }),
      }),
    );
    assert.deepEqual(result, { ok: true, data: { status: 'unsupported' } }, '二进制/非法 UTF-8 → unsupported');
    ok('读取返回 null（二进制/非法 UTF-8/读不到）：unsupported，绝不伪造摘录');
  }

  {
    const calls: string[] = [];
    const result = await runEmployeeLocalFileExcerpt(
      { sessionId: SESSION_ID },
      makeRuntime(calls, { request: makeRequest(calls, { read: async () => '   \n  ' }) }),
    );
    assert.deepEqual(result, { ok: true, data: { status: 'unsupported' } }, '空白正文不可摘录');
    ok('空白正文：unsupported');
  }

  {
    const calls: string[] = [];
    const result = await runEmployeeLocalFileExcerpt(
      { sessionId: SESSION_ID },
      makeRuntime(calls, { request: makeRequest(calls, { read: async () => 'x'.repeat(2_500) }) }),
    );
    assert.equal(result.ok, true);
    const data = result.ok ? result.data : null;
    assert.equal(data?.status, 'excerpt');
    if (data?.status === 'excerpt') {
      assert.equal(data.text.length, 2_000);
      assert.equal(data.truncated, true);
      assert.equal(data.name, 'report.txt');
    }
    ok('超长正文：截到 2000 字符并置 truncated');
  }

  {
    const calls: string[] = [];
    const result = await runEmployeeLocalFileExcerpt(
      { sessionId: SESSION_ID },
      makeRuntime(calls, { bind: async () => ({ ok: false, status: 403 }) }),
    );
    assert.deepEqual(result, { ok: true, data: { status: 'unavailable' } });
    assert.deepEqual(calls.filter((c) => c === 'pick'), [], 'bind 失败绝不弹选择器');
    ok('bind 403：unavailable 且不弹选择器');
  }

  {
    const calls: string[] = [];
    const result = await runEmployeeLocalFileExcerpt(
      { sessionId: SESSION_ID },
      makeRuntime(calls, { bind: async () => ({ ok: true, status: 200, data: { employeeName: 'x' } }) }),
    );
    assert.deepEqual(result, { ok: true, data: { status: 'failed' } }, '回执缺 sessionId → 形状不合格');
    assert.deepEqual(calls.filter((c) => c === 'pick'), []);
    ok('bind 回执形状不合格：failed 且不弹选择器');
  }

  {
    const calls: string[] = [];
    const result = await runEmployeeLocalFileExcerpt(
      { sessionId: SESSION_ID },
      makeRuntime(calls, { request: makeRequest(calls, { isCurrent: () => false }) }),
    );
    assert.deepEqual(result, { ok: true, data: { status: 'unavailable' } });
    assert.deepEqual(calls, ['canOpen', `ticket:${SESSION_ID}`, 'open'], 'isCurrent 不过不得 bind');
    ok('isCurrent 失效：unavailable，不 bind 不读文件');
  }

  {
    const calls: string[] = [];
    const result = await runEmployeeLocalFileExcerpt(
      { sessionId: SESSION_ID },
      makeRuntime(calls, { canOpen: false }),
    );
    assert.deepEqual(result, { ok: true, data: { status: 'unavailable' } });
    assert.deepEqual(calls, ['canOpen'], '守卫不过不得碰凭据');
    ok('守卫不过：不创建票据（不碰凭据）');
  }

  {
    const calls: string[] = [];
    const result = await runEmployeeLocalFileExcerpt({ sessionId: '../nope' }, makeRuntime(calls));
    assert.deepEqual(result, { ok: false, error: EMPLOYEE_LOCAL_FILE_EXCERPT_ERRORS.invalidInput });
    assert.deepEqual(calls, [], '入参非法连守卫都不进');
    ok('入参非法：{ok:false} 静态文案，零副作用');
  }

  {
    const calls: string[] = [];
    let released = 0;
    const result = await runEmployeeLocalFileExcerpt(
      { sessionId: SESSION_ID },
      makeRuntime(calls, {
        acquire: () => new AbortController(),
        release: () => {
          released += 1;
        },
      }),
    );
    assert.equal(result.ok && result.data.status, 'excerpt');
    assert.equal(released, 1, '成功路径必须释放单飞闸门');
    const busy = await runEmployeeLocalFileExcerpt(
      { sessionId: SESSION_ID },
      makeRuntime([], { acquire: () => null }),
    );
    assert.deepEqual(busy, { ok: true, data: { status: 'unavailable' } }, '已在途 → unavailable（不叠第二个对话框）');
    ok('单飞闸门：在途回 unavailable，成功后 release');
  }

  {
    const calls: string[] = [];
    const result = await runEmployeeLocalFileExcerpt(
      { sessionId: SESSION_ID },
      makeRuntime(calls, {
        request: makeRequest(calls, {
          read: async () => {
            throw new Error('boom');
          },
        }),
      }),
    );
    assert.deepEqual(result, { ok: true, data: { status: 'failed' } }, '读取抛错 → failed，不伪成功');
    ok('读取抛错：failed（绝不用空串冒充成功）');
  }

  // ⑦ 接线源码护栏
  const wiringSource = readFileSync(
    join(PKG_ROOT, 'src/main/acf-console/employee-local-file-excerpt.ts'),
    'utf8',
  );
  assert.ok(wiringSource.includes('EMPLOYEE_LOCAL_FILE_EXCERPT_CHANNEL'), '必须用纯模块导出的字面量 channel');
  assert.ok(
    wiringSource.includes('openEmployeeFileAccess'),
    '必须复用既有 opener（原生选择/确认/isCurrent/失效观察不复制）',
  );
  assert.ok(wiringSource.includes('createEmployeeLocalFileTicket'), '票据创建复用既有实现');
  assert.ok(wiringSource.includes('acfFetch'), 'bind/decision 走既有 acfFetch 围栏');
  assert.ok(wiringSource.includes('x-acf-node-token'), '本机节点令牌只在请求头');
  assert.ok(wiringSource.includes("redirect: 'error'"), '不得跟随重定向');
  assert.ok(wiringSource.includes('EMPLOYEE_LOCAL_FILE_EXCERPT_PATH'), 'bind/decision 路径同源');
  assert.ok(wiringSource.includes('/bind') && wiringSource.includes('/decision'), 'bind/decision 两条路由');
  assert.ok(!stripComments(wiringSource).includes('/answer'), '接线不得调用 /answer（摘录不产生模型调用）');
  assert.ok(!wiringSource.includes('console.'), '接线不写日志（路径/正文/凭据不进日志面）');
  assert.ok(!wiringSource.includes('log.warn'), '接线不写日志（同上）');
  assert.ok(!/\bwriteFile\b/.test(wiringSource), '接线不得落盘');
  assert.ok(!wiringSource.includes('localStorage'), '原生侧不存储');
  assert.ok(!wiringSource.includes('showOpenDialog'), '原生对话框只在既有 opener 里弹一次（本文件不重复实现）');
  ok('接线：复用 opener + 票据 + acfFetch 围栏，无 /answer 无日志无落盘');

  console.log(`employee-local-file-excerpt selftest ok (${cases} cases)`);
}

void run().catch((err: unknown) => {
  console.error(err);
  process.exitCode = 1;
});
