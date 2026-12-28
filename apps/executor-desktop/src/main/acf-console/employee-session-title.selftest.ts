/**
 * employee-session-title.selftest.ts — C3（Wave 28）会话标题 main 侧自检。
 *
 * 无 electron / 无真网：request 注入假实现。断言：
 *   ① 入参校验（UUID 形状 / trim / 空 / 双向 255 上限 / 非字符串）——非法零请求；
 *   ② 请求方法与路径（PATCH /:id、POST /:id/regenerate），body 只带 {title}；
 *   ③ 响应归一（title / titleSource / titleGeneratedAt，Date 与 ISO 两种来源、坏形状）；
 *   ④ 后端错误原样透传（已脱敏）+ 异常二次脱敏；不伪造标题；
 *   ⑤ 注册面：只有两个字面量 channel，名字逐字对上。
 * 运行：随 tsconfig.selftest.json 编译后
 *   node dist-selftest/acf-console/employee-session-title.selftest.js
 */
import assert from 'node:assert/strict';
import type { GuardedIpcMain } from '../ipc-sender-guard';
import {
  EMPLOYEE_SESSION_TITLE_CHANNELS,
  EMPLOYEE_SESSION_TITLE_MAX,
  buildEmployeeSessionTitlePath,
  buildEmployeeSessionTitleRegeneratePath,
  isUserNamedTitle,
  normalizeEmployeeSessionTitle,
  normalizeEmployeeSessionTitleView,
  parseEmployeeSessionTitleRegenerateInput,
  parseEmployeeSessionTitleSetInput,
  regenerateEmployeeSessionTitle,
  registerEmployeeSessionTitleIpcHandlers,
  setEmployeeSessionTitle,
} from './employee-session-title';
import type { AcfResult } from './types';

const SESSION_ID = '11111111-2222-4333-8444-555555555555';
const OTHER_SESSION_ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';

let cases = 0;
function check(name: string, fn: () => void | Promise<void>): Promise<void> {
  return Promise.resolve()
    .then(() => fn())
    .then(() => {
      cases += 1;
      console.log(`  ok  ${name}`);
    });
}

/** 断言用：把联合结果收敛成错误文案（成功时空串，断言自然失败）。 */
function errorOfTitle(
  result: { ok: true; title: string } | { ok: false; error: string },
): string {
  return result.ok ? '' : result.error;
}

function fakeIpc(): {
  handlers: Map<string, (event: unknown, input: unknown) => unknown>;
  ipc: GuardedIpcMain;
} {
  const handlers = new Map<string, (event: unknown, input: unknown) => unknown>();
  const ipc = {
    handle(channel: string, listener: (event: unknown, ...args: unknown[]) => unknown) {
      handlers.set(channel, listener);
    },
    on() {
      /* 未用 */
    },
  } as unknown as GuardedIpcMain;
  return { handlers, ipc };
}

/** 记录每次请求；`reply` 决定回什么（AcfResult 形态）。 */
function makeRequest(reply: (path: string, options?: { method?: string; body?: unknown }) => AcfResult<unknown>) {
  const calls: Array<{ path: string; options?: { method?: string; body?: unknown } }> = [];
  return {
    calls,
    request: async (path: string, options?: { method?: string; body?: unknown }) => {
      calls.push({ path, options });
      return reply(path, options);
    },
  };
}

const OK_VIEW = { title: '订单对账', titleSource: 'user', titleGeneratedAt: null };

async function pureChecks(): Promise<void> {
  await check('标题归一：trim 后可接受，两侧空白不落库', () => {
    assert.deepEqual(normalizeEmployeeSessionTitle('  订单对账  '), { ok: true, title: '订单对账' });
    assert.deepEqual(normalizeEmployeeSessionTitle('a'), { ok: true, title: 'a' });
    assert.deepEqual(
      normalizeEmployeeSessionTitle('x'.repeat(EMPLOYEE_SESSION_TITLE_MAX)),
      { ok: true, title: 'x'.repeat(EMPLOYEE_SESSION_TITLE_MAX) },
    );
  });

  await check('标题归一：空串/纯空白/非字符串一律拒绝（零请求的前提）', () => {
    for (const value of ['', '   ', '\n\t ', 42, null, undefined, {}, ['a']]) {
      assert.equal(
        normalizeEmployeeSessionTitle(value).ok,
        false,
        `应拒绝 title=${String(value).slice(0, 12)}`,
      );
    }
    assert.equal(errorOfTitle(normalizeEmployeeSessionTitle('')), '会话标题不能为空');
    assert.equal(errorOfTitle(normalizeEmployeeSessionTitle('  ')), '会话标题不能为空');
    assert.equal(errorOfTitle(normalizeEmployeeSessionTitle(42)), '会话标题非法：title');
  });

  await check('标题归一：超 255 拒绝，UTF-16 与码点两种口径都卡', () => {
    const tooLong = normalizeEmployeeSessionTitle('x'.repeat(EMPLOYEE_SESSION_TITLE_MAX + 1));
    assert.equal(tooLong.ok, false);
    assert.equal(errorOfTitle(tooLong), `会话标题最多 ${EMPLOYEE_SESSION_TITLE_MAX} 字`);
    // 130 个 emoji：码点 130（service 放行）但 UTF-16 单元 260（DTO @MaxLength 拒绝）
    // —— 客户端必须按更严的一侧拒，否则会变成一次必然 400 的请求。
    const emoji = '😀'.repeat(130);
    assert.equal(emoji.length, 260);
    assert.equal(Array.from(emoji).length, 130);
    assert.equal(normalizeEmployeeSessionTitle(emoji).ok, false);
    // 恰好 255 个 emoji：UTF-16 510 单元，仍应拒绝（DTO 口径）
    assert.equal(normalizeEmployeeSessionTitle('😀'.repeat(255)).ok, false);
    // 127 个 emoji = 254 单元 / 127 码点：两侧都通过
    assert.equal(normalizeEmployeeSessionTitle('😀'.repeat(127)).ok, true);
  });

  await check('PATCH 入参：UUID 形状严格，注入/畸形/缺字段全部拒绝', () => {
    for (const sessionId of [
      'abc',
      '11111111-2222-4333-8444-55555555555',
      `${SESSION_ID}/../../etc/passwd`,
      `${SESSION_ID}?x=1`,
      'zzzzzzzz-2222-4333-8444-555555555555',
      123,
      null,
    ]) {
      const parsed = parseEmployeeSessionTitleSetInput({ sessionId, title: '订单对账' });
      assert.equal(parsed.ok, false, `应拒绝 sessionId=${String(sessionId).slice(0, 30)}`);
    }
    assert.equal(parseEmployeeSessionTitleSetInput(null).ok, false);
    assert.equal(parseEmployeeSessionTitleSetInput('x').ok, false);
    assert.equal(parseEmployeeSessionTitleSetInput({ sessionId: SESSION_ID }).ok, false);
    assert.equal(
      parseEmployeeSessionTitleSetInput({ sessionId: SESSION_ID, title: '   ' }).ok,
      false,
    );

    const ok = parseEmployeeSessionTitleSetInput({
      sessionId: `  ${SESSION_ID}  `,
      title: '  订单对账  ',
      markRead: true, // 不在本 channel 契约内，忽略
    });
    assert.equal(ok.ok, true);
    assert.deepEqual(ok.ok ? ok.value : null, { sessionId: SESSION_ID, title: '订单对账' });
  });

  await check('regenerate 入参：只要 sessionId，trim 后可接受', () => {
    assert.equal(parseEmployeeSessionTitleRegenerateInput({}).ok, false);
    assert.equal(parseEmployeeSessionTitleRegenerateInput({ sessionId: 'nope' }).ok, false);
    assert.equal(parseEmployeeSessionTitleRegenerateInput({ sessionId: 42 }).ok, false);
    const ok = parseEmployeeSessionTitleRegenerateInput({ sessionId: ` ${SESSION_ID} ` });
    assert.equal(ok.ok, true);
    assert.deepEqual(ok.ok ? ok.value : null, { sessionId: SESSION_ID });
  });

  await check('路径：PATCH 与 regenerate 同源且逐段 encode', () => {
    assert.equal(buildEmployeeSessionTitlePath(SESSION_ID), `/api/agent/session-title/${SESSION_ID}`);
    assert.equal(
      buildEmployeeSessionTitleRegeneratePath(SESSION_ID),
      `/api/agent/session-title/${SESSION_ID}/regenerate`,
    );
    assert.equal(
      buildEmployeeSessionTitleRegeneratePath('a/b'),
      '/api/agent/session-title/a%2Fb/regenerate',
    );
  });

  await check('响应归一：title/titleSource/titleGeneratedAt 逐字段，Date 与 ISO 同源', () => {
    const iso = normalizeEmployeeSessionTitleView({
      title: '订单对账',
      titleSource: 'user',
      titleGeneratedAt: '2026-12-25T08:00:00.000Z',
    });
    assert.deepEqual(iso, {
      title: '订单对账',
      titleSource: 'user',
      titleGeneratedAt: '2026-12-25T08:00:00.000Z',
    });
    const when = new Date('2026-12-25T08:00:00.000Z');
    const date = normalizeEmployeeSessionTitleView({
      title: 'x',
      titleSource: 'auto',
      titleGeneratedAt: when,
    });
    assert.equal(date?.titleGeneratedAt, '2026-12-25T08:00:00.000Z');
    // 空标题 / null 来源 / 缺失生成时间是合法视图（regenerate 可能仍无标题）
    assert.deepEqual(
      normalizeEmployeeSessionTitleView({ title: null, titleSource: null }),
      { title: null, titleSource: null, titleGeneratedAt: null },
    );
    // 两侧空白在显示层裁掉，避免列表里出现「  标题」
    assert.equal(normalizeEmployeeSessionTitleView({ title: '  订单  ', titleSource: 'auto' })?.title, '订单');
    // 未知来源原样保留（不猜）
    assert.equal(normalizeEmployeeSessionTitleView({ title: 'x', titleSource: 'weird' })?.titleSource, 'weird');
  });

  await check('响应归一：坏形状 → null（调用方报「响应格式异常」，不伪造标题）', () => {
    for (const raw of [null, undefined, 'ok', 42, [], {}, { message: 'ok' }, { titleGeneratedAt: 1 }]) {
      assert.equal(
        normalizeEmployeeSessionTitleView(raw),
        null,
        `应拒绝 raw=${JSON.stringify(raw)}`,
      );
    }
  });

  await check('titleSource 判定：只有 user 算「已手动命名」', () => {
    assert.equal(isUserNamedTitle('user'), true);
    for (const value of ['auto', 'fallback', '', null, undefined, 'USER', 1]) {
      assert.equal(isUserNamedTitle(value), false, `不应把 ${String(value)} 当成 user`);
    }
  });
}

async function requestChecks(): Promise<void> {
  await check('setEmployeeSessionTitle：PATCH 路径 + body 只带 {title}', async () => {
    const req = makeRequest(() => ({ ok: true, data: OK_VIEW }));
    const result = await setEmployeeSessionTitle(
      { sessionId: SESSION_ID, title: '订单对账' },
      { request: req.request },
    );
    assert.equal(req.calls.length, 1);
    assert.equal(req.calls[0].path, `/api/agent/session-title/${SESSION_ID}`);
    assert.equal(req.calls[0].options?.method, 'PATCH');
    assert.deepEqual(req.calls[0].options?.body, { title: '订单对账' });
    assert.deepEqual(result, {
      ok: true,
      data: { title: '订单对账', titleSource: 'user', titleGeneratedAt: null },
    });
  });

  await check('regenerateEmployeeSessionTitle：POST 路径 + 空 body', async () => {
    const req = makeRequest(() => ({
      ok: true,
      data: { title: '自动标题', titleSource: 'auto', titleGeneratedAt: '2026-12-25T08:00:00.000Z' },
    }));
    const result = await regenerateEmployeeSessionTitle(
      { sessionId: OTHER_SESSION_ID },
      { request: req.request },
    );
    assert.equal(req.calls[0].path, `/api/agent/session-title/${OTHER_SESSION_ID}/regenerate`);
    assert.equal(req.calls[0].options?.method, 'POST');
    assert.deepEqual(req.calls[0].options?.body, {});
    assert.deepEqual(result, {
      ok: true,
      data: {
        title: '自动标题',
        titleSource: 'auto',
        titleGeneratedAt: '2026-12-25T08:00:00.000Z',
      },
    });
  });

  await check('后端错误：原样透传（已脱敏），不编造标题', async () => {
    const req = makeRequest(() => ({ ok: false, error: '会话不存在或无权访问' }));
    const result = await setEmployeeSessionTitle(
      { sessionId: SESSION_ID, title: 'x' },
      { request: req.request },
    );
    assert.deepEqual(result, { ok: false, error: '会话不存在或无权访问' });
  });

  await check('request 抛出（网络/401）：二次脱敏，不含 token 明文', async () => {
    const thrown = async (): Promise<AcfResult<unknown>> => {
      throw new Error('request failed: Authorization: Bearer abc123 token=secret-value');
    };
    const result = await setEmployeeSessionTitle(
      { sessionId: SESSION_ID, title: 'x' },
      { request: thrown },
    );
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.ok(!result.error.includes('abc123'), '不得透出 bearer 明文');
      assert.ok(!result.error.includes('secret-value'), '不得透出 token 明文');
      assert.ok(result.error.length <= 300);
    }
  });

  await check('响应坏形状：报「响应格式异常」，不返回伪造标题', async () => {
    for (const data of [null, {}, 'ok', { titleGeneratedAt: 'x' }]) {
      const req = makeRequest(() => ({ ok: true, data }));
      const result = await setEmployeeSessionTitle(
        { sessionId: SESSION_ID, title: 'x' },
        { request: req.request },
      );
      assert.deepEqual(result, { ok: false, error: '会话标题响应格式异常' });
      assert.equal(req.calls.length, 1);
    }
  });
}

async function registrationChecks(): Promise<void> {
  await check('注册：只注册 2 个字面量 channel，名字逐字对上', async () => {
    const { handlers, ipc } = fakeIpc();
    registerEmployeeSessionTitleIpcHandlers(ipc);
    assert.deepEqual(
      [...handlers.keys()].sort(),
      ['acfConsole:employeeSessionTitleRegenerate', 'acfConsole:employeeSessionTitleSet'],
    );
    assert.equal(EMPLOYEE_SESSION_TITLE_CHANNELS.set, 'acfConsole:employeeSessionTitleSet');
    assert.equal(
      EMPLOYEE_SESSION_TITLE_CHANNELS.regenerate,
      'acfConsole:employeeSessionTitleRegenerate',
    );
  });

  await check('非法入参：直接 {ok:false,error} 且零请求', async () => {
    const { handlers, ipc } = fakeIpc();
    const req = makeRequest(() => ({ ok: true, data: OK_VIEW }));
    registerEmployeeSessionTitleIpcHandlers(ipc, { request: req.request });
    const set = handlers.get(EMPLOYEE_SESSION_TITLE_CHANNELS.set)!;
    const regen = handlers.get(EMPLOYEE_SESSION_TITLE_CHANNELS.regenerate)!;

    for (const input of [
      null,
      {},
      { sessionId: 'bad', title: 'x' },
      { sessionId: SESSION_ID },
      { sessionId: SESSION_ID, title: '   ' },
      { sessionId: SESSION_ID, title: 'x'.repeat(EMPLOYEE_SESSION_TITLE_MAX + 1) },
    ]) {
      const out = await set({}, input);
      assert.equal((out as { ok: boolean }).ok, false, `应拒绝 ${JSON.stringify(input)}`);
    }
    const out = await regen({}, { sessionId: 'bad' });
    assert.equal((out as { ok: boolean }).ok, false);
    assert.equal(req.calls.length, 0, '非法入参不得发出任何请求');
  });

  await check('合法入参：透传 {ok:true,data} 视图；后端失败转 {ok:false,error}', async () => {
    const { handlers, ipc } = fakeIpc();
    let reply: AcfResult<unknown> = { ok: true, data: OK_VIEW };
    const req = makeRequest(() => reply);
    registerEmployeeSessionTitleIpcHandlers(ipc, { request: req.request });
    const set = handlers.get(EMPLOYEE_SESSION_TITLE_CHANNELS.set)!;
    const regen = handlers.get(EMPLOYEE_SESSION_TITLE_CHANNELS.regenerate)!;

    const ok = await set({}, { sessionId: SESSION_ID, title: ' 订单对账 ' });
    assert.deepEqual(ok, {
      ok: true,
      data: { title: '订单对账', titleSource: 'user', titleGeneratedAt: null },
    });
    assert.deepEqual(req.calls[0].options?.body, { title: '订单对账' }, 'trim 后的标题才出网');

    reply = { ok: false, error: '会话不存在或无权访问' };
    const failed = await set({}, { sessionId: SESSION_ID, title: '订单对账' });
    assert.deepEqual(failed, { ok: false, error: '会话不存在或无权访问' });

    reply = { ok: true, data: { title: '自动标题', titleSource: 'auto', titleGeneratedAt: null } };
    const regenOk = await regen({}, { sessionId: SESSION_ID });
    assert.deepEqual(regenOk, {
      ok: true,
      data: { title: '自动标题', titleSource: 'auto', titleGeneratedAt: null },
    });
    assert.equal(req.calls.length, 3);
    assert.equal(req.calls[2].path, `/api/agent/session-title/${SESSION_ID}/regenerate`);
  });
}

async function main(): Promise<void> {
  console.log('employee-session-title selftest');
  await pureChecks();
  await requestChecks();
  await registrationChecks();
  console.log(`\n${cases} checks passed`);
}

void main().catch((err: unknown) => {
  console.error(err);
  process.exitCode = 1;
});
