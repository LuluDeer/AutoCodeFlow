/**
 * R31：`acf://` 系统深链纯解析层的行为面（零 electron，裸 Node 直接驱动真分支）。
 *
 * 覆盖：合法深链 → 对应 detail；host / path 两种写法；未知 tab → null；
 * 非法 status 丢弃；超长字段拒绝（不截断）；含 `..` / `/` 的 session id 拒绝；
 * 非 acf 协议 → null；argv 提取（首个、大小写敏感、不匹配别的协议）。
 *
 * Run via: `npx tsc -p tsconfig.selftest.json && node dist-selftest/deeplink.selftest.js`
 */
import * as assert from 'node:assert';
import {
  DEEP_LINK_FIELD_MAX,
  DEEP_LINK_TABS,
  deepLinkFromArgv,
  parseDeepLink,
  type TabSwitchDetailLike,
} from './deeplink';

function expectDetail(url: string | undefined | null, expected: TabSwitchDetailLike | null, msg: string): void {
  assert.deepStrictEqual(parseDeepLink(url), expected, msg);
}

function testEmployeeSessionDeepLinks(): void {
  // ⑪ UX-F8 & BUG-PLAT-10：autocodeflow://employee-session/<sessionId> 云端员工会话接力深链
  // 与 employee-popout.ts / employee-window.ts 同口径 UUID 形状契约。
  const uuid = '11111111-2222-4333-8444-555555555555';
  const upperUuid = 'AAAAAAAA-BBBB-4CCC-8DDD-EEEEEEEEEEEE';
  const empUuid = '99999999-8888-4777-8666-555555555555';
  expectDetail(
    `autocodeflow://employee-session/${uuid}`,
    { tab: 'employee', employeeSessionId: uuid },
    'UX-F8: autocodeflow://employee-session/<uuid> 必须解析到 employee tab 并携带 employeeSessionId',
  );
  expectDetail(
    `autocodeflow://employee-session/${upperUuid}`,
    { tab: 'employee', employeeSessionId: upperUuid },
    'BUG-PLAT-10: 大写 UUID 与 employee-popout.ts 同口径放行',
  );
  expectDetail(
    `autocodeflow:///employee-session/${uuid}/`,
    { tab: 'employee', employeeSessionId: uuid },
    'UX-F8: 单前导/尾斜杠容忍',
  );
  expectDetail(
    `autocodeflow://employee-session/${uuid}?employee=${empUuid}&token=secret&session=evil`,
    { tab: 'employee', employeeSessionId: uuid, employeeId: empUuid },
    'UX-F8: 可选合法 employeeId 透传；未知键剥离；query.session 不得覆盖路径 sessionId',
  );
  for (const badEmp of ['not-a-uuid', 'emp_01', '..%2Fevil', '', '%ZZ', `${empUuid}0`]) {
    expectDetail(
      `autocodeflow://employee-session/${uuid}?employee=${badEmp}`,
      { tab: 'employee', employeeSessionId: uuid },
      `BUG-PLAT-10: 非法 ?employee=${badEmp} 必须仅丢弃该可选查询字段并保留合法 sessionId`,
    );
  }
  expectDetail(
    `acf://employee?session=${uuid}&employee=${empUuid}`,
    { tab: 'employee', employeeSessionId: uuid, employeeId: empUuid },
    'BUG-PLAT-10: acf://employee 合法 UUID session 与 employee 均保留',
  );
  expectDetail(
    `acf://employee?session=${uuid}&employee=emp_01`,
    { tab: 'employee', employeeSessionId: uuid },
    'BUG-PLAT-10: acf://employee 非法 employee 仅丢弃该字段并保留合法 sessionId',
  );
  expectDetail(
    'acf://employee?session=sess_01-A',
    { tab: 'employee' },
    'BUG-PLAT-10: acf://employee 非 UUID session 丢弃该字段（避免被 employee-popout 静默吞掉）',
  );
  for (const bad of [
    'autocodeflow://employee-session',
    'autocodeflow://employee-session/',
    'autocodeflow://employee-session//abc',
    'autocodeflow://employee-session/sess_01-A',
    `autocodeflow://employee-session/${uuid}0`,
    'autocodeflow://employee-session/../workbench',
    'autocodeflow://employee-session/a/b',
    'autocodeflow://employee-session/.hidden',
    'autocodeflow://employee-session/-leading-dash',
    'autocodeflow://employee-session/sess%2F..%2Fevil',
    'autocodeflow://employee-session/sess.dot',
    'autocodeflow://employee-session/' + 'a'.repeat(129),
    'autocodeflow://workbench/abc',
    'AUTOCODEFLOW://employee-session/' + uuid,
  ]) {
    expectDetail(bad, null, `UX-F8: 非法 autocodeflow:// 路径或参数必须 fail-closed null: ${bad}`);
  }
  assert.strictEqual(
    deepLinkFromArgv(['electron', '.', `autocodeflow://employee-session/${uuid}`]),
    `autocodeflow://employee-session/${uuid}`,
    'UX-F8: argv 必须提取 autocodeflow:// 协议参数',
  );
  assert.deepStrictEqual(
    parseDeepLink(deepLinkFromArgv(['electron', `autocodeflow://employee-session/${uuid}`])),
    { tab: 'employee', employeeSessionId: uuid },
    'UX-F8: autocodeflow:// argv 提取 + 解析闭环可用',
  );
}

function main(): void {
  // ① 每个受支持 tab 的 host 写法 / path 写法 / 尾斜杠写法 → 只含 { tab }。
  for (const tab of DEEP_LINK_TABS) {
    expectDetail(`acf://${tab}`, { tab }, `R31: acf://${tab} 必须解析为该 tab`);
    expectDetail(`acf:///${tab}`, { tab }, `R31: acf:///${tab}（path 形态）必须解析为该 tab`);
    expectDetail(`acf://${tab}/`, { tab }, `R31: acf://${tab}/ 尾斜杠容忍`);
    assert.deepStrictEqual(Object.keys(parseDeepLink(`acf://${tab}`) as object), ['tab'], 'R31: 无 query 时 detail 只含 tab 键');
  }

  // ② 合法深链 → 对应 detail（history 三枚字段 + 解码 + trim）。
  expectDetail(
    'acf://history?execution=exec-abc_123&task=nightly%20build&status=failed',
    { tab: 'history', historyExecutionId: 'exec-abc_123', historyTaskQuery: 'nightly build', historyStatusFilter: 'failed' },
    'R31: history 三字段必须映射到 TabSwitchDetail 字段名',
  );
  expectDetail(
    'acf://history?status=success',
    { tab: 'history', historyStatusFilter: 'success' },
    'R31: status=success 保留',
  );
  expectDetail(
    'acf://history?status=running',
    { tab: 'history', historyStatusFilter: 'running' },
    'R31: status=running 保留',
  );
  expectDetail(
    'acf://history?task=%E6%9E%84%E5%BB%BA%20nightly',
    { tab: 'history', historyTaskQuery: '构建 nightly' },
    'R31: 中文任务检索串 percent-decode 后保留',
  );
  expectDetail(
    'acf://history?execution=%20exec-9%20',
    { tab: 'history', historyExecutionId: 'exec-9' },
    'R31: 字段值 trim（与 renderer readDetailString 同口径）',
  );
  expectDetail(
    'acf://history?execution=exec-1&execution=exec-2',
    { tab: 'history', historyExecutionId: 'exec-1' },
    'R31: 重复键 first-wins，不覆盖首值',
  );
  expectDetail(
    'acf://history?execution=exec-1&&task=t',
    { tab: 'history', historyExecutionId: 'exec-1', historyTaskQuery: 't' },
    'R31: 空 query 段忽略',
  );

  // ③ workbench 会话定位 / console 执行器定位（字段名 → detail 键）。
  expectDetail(
    'acf://workbench?session=sess-01_A',
    { tab: 'workbench', workbenchSessionId: 'sess-01_A' },
    'R31: session → workbenchSessionId',
  );
  expectDetail(
    'acf://console?executor=exec-mac-01',
    { tab: 'console', executorId: 'exec-mac-01' },
    'R31: executor → executorId',
  );
  expectDetail(
    'acf://console?executor=192.168.1.42:18080',
    { tab: 'console', executorId: '192.168.1.42:18080' },
    'R31: 执行器 address 形态（ip:port）允许作为 executorId',
  );
  expectDetail(
    'acf://console?executor=exec.example.com:9002',
    { tab: 'console', executorId: 'exec.example.com:9002' },
    'R31: 主机名:端口形态允许',
  );

  // ④ 未知 / 非法 tab → 整条 null（fail-closed）。
  for (const bad of [
    'acf://logs',            // renderer TAB_ORDER 有 logs，但 SwitchableTab 白名单没有
    'acf://main',
    'acf://history/extra',
    'acf://history//',
    'acf://',
    'acf:///',
    'acf://?execution=exec-1',
    'acf://history%2F..%2Fconsole',
    'acf://history/../console',   // new URL() 会归一成 /console；这里必须拒绝
    'acf:///history/../console',
    'acf://history%00',
  ]) {
    expectDetail(bad, null, `R31: 非法/未知 tab 必须 null：${bad}`);
  }

  // ⑤ 非法 status 值 → 丢弃该字段，tab 仍可切（不否决合法 tab）。
  expectDetail('acf://history?status=all', { tab: 'history' }, 'R31: status=all 丢弃');
  expectDetail('acf://history?status=SUCCESS', { tab: 'history' }, 'R31: status 大小写敏感，SUCCESS 丢弃');
  expectDetail('acf://history?status=pending', { tab: 'history' }, 'R31: status=pending 丢弃');
  expectDetail(
    'acf://history?status=all&execution=exec-7',
    { tab: 'history', historyExecutionId: 'exec-7' },
    'R31: 非法 status 只丢自己，不连坐合法字段',
  );
  expectDetail(
    'acf://history?status=success&status=failed',
    { tab: 'history', historyStatusFilter: 'success' },
    'R31: 重复 status first-wins',
  );

  // ⑥ 超长字段 → **拒绝**（丢弃该字段），不截断。
  const maxSession = 'a'.repeat(128);
  assert.strictEqual(parseDeepLink(`acf://workbench?session=${maxSession}`)?.workbenchSessionId, maxSession, 'R31: 128 字符 session 接受');
  expectDetail('acf://workbench?session=' + 'a'.repeat(129), { tab: 'workbench' }, 'R31: 129 字符 session 超限拒绝');
  expectDetail(
    'acf://workbench?session=' + 'a'.repeat(DEEP_LINK_FIELD_MAX + 1),
    { tab: 'workbench' },
    'R31: 超 256 字符 session 拒绝（不截断成 256）',
  );
  const maxTask = 't' + 'b'.repeat(DEEP_LINK_FIELD_MAX - 1);
  assert.strictEqual(parseDeepLink(`acf://history?task=${maxTask}`)?.historyTaskQuery, maxTask, 'R31: 256 字符 task 接受');
  expectDetail(
    'acf://history?task=' + 't'.repeat(DEEP_LINK_FIELD_MAX + 1),
    { tab: 'history' },
    'R31: 257 字符 task 拒绝（不截断）',
  );
  expectDetail(
    'acf://history?execution=' + 'e'.repeat(DEEP_LINK_FIELD_MAX + 1),
    { tab: 'history' },
    'R31: 超长 execution 拒绝',
  );
  expectDetail(
    'acf://console?executor=' + 'x'.repeat(DEEP_LINK_FIELD_MAX + 1),
    { tab: 'console' },
    'R31: 超长 executor 拒绝',
  );
  expectDetail('acf://status?' + 'x'.repeat(9000), null, 'R31: 整条 URL 超过 8192 原始长度上限直接 null');

  // ⑦ 含 `..` / `/`（含 percent-encoded）的 session id → 拒绝。
  for (const bad of ['../evil', 'a/b', 'a%5Cb', '..', 'a..b', 'sess%2F..%2Fevil', '%2e%2e', 'sess%5Cx']) {
    expectDetail(
      `acf://workbench?session=${bad}`,
      { tab: 'workbench' },
      `R31: 非法 session id 必须丢弃：${bad}`,
    );
  }
  assert.strictEqual(parseDeepLink('acf://workbench?session=../evil')?.workbenchSessionId, undefined, 'R31: 穿越 session 不产生 workbenchSessionId');

  // execution / executor 同样拒绝穿越与分隔符。
  for (const bad of ['../evil', 'a/b', '..', 'a..b', 'has%20space']) {
    expectDetail(
      `acf://history?execution=${bad}`,
      { tab: 'history' },
      `R31: 非法 execution id 必须丢弃：${bad}`,
    );
  }
  for (const bad of ['../evil', 'a/b', 'a..b', '-leading-dash', 'has%20space']) {
    expectDetail(
      `acf://console?executor=${bad}`,
      { tab: 'console' },
      `R31: 非法 executorId 必须丢弃：${bad}`,
    );
  }
  // task 是检索文本不是路径：含 `/`、`\`、前导 `..` 的必须丢弃。
  for (const bad of ['..%2Fsecret', 'a/b', 'a%5Cb', '.hidden', '--flag']) {
    expectDetail(
      `acf://history?task=${bad}`,
      { tab: 'history' },
      `R31: 非法 task query 必须丢弃：${bad}`,
    );
  }

  // ⑧ 非 acf 协议 / 其它 URL 形态 → null（不接受任意 URL / 凭据 / 路径）。
  for (const bad of [
    'https://example.com/history?execution=exec-1',
    'file:///etc/passwd',
    'javascript:alert(1)',
    'autocodeflow://history',   // 二选一：本模块只认 acf://
    'ACF://history',            // 大小写敏感
    'Acf://history',
    'acf:history',              // 缺 //
    'acf:/history',             // 单斜杠
    ' acf://history',
    'acf://history ',
    'acf://history#frag',
    'acf://user:pass@history',  // userinfo
    'acf://history:443',        // port
    'acf://history?execution=exec 1', // 原始空格
    'acf://history?execution=exec-1#x',
    'acf://history\\@evil',
    '',
  ]) {
    expectDetail(bad, null, `R31: 非 acf:// 或畸形 URL 必须 null：${JSON.stringify(bad)}`);
  }
  expectDetail(undefined, null, 'R31: undefined → null');
  expectDetail(null, null, 'R31: null → null');
  expectDetail(123 as unknown as string, null, 'R31: 非字符串 → null');
  expectDetail({ toString: () => 'acf://history' } as unknown as string, null, 'R31: 对象（非 string）→ null');

  // ⑨ 未知键 / 跨 tab 字段 / 原型污染键一律丢弃；返回值只含白名单键。
  expectDetail(
    'acf://history?execution=exec-1&token=secret&errorMessage=/etc/passwd&filePath=%2Ftmp',
    { tab: 'history', historyExecutionId: 'exec-1' },
    'R31: 未知键（token / errorMessage / filePath）全部剥掉',
  );
  expectDetail(
    'acf://history?__proto__=polluted&constructor=x&prototype=y',
    { tab: 'history' },
    'R31: __proto__ / constructor / prototype 不进 detail',
  );
  assert.strictEqual(({} as Record<string, unknown>).polluted, undefined, 'R31: 不得发生原型污染');
  assert.deepStrictEqual(
    Object.keys(parseDeepLink('acf://history?__proto__=polluted&execution=exec-1') as object).sort(),
    ['historyExecutionId', 'tab'],
    'R31: detail 只含白名单键',
  );
  expectDetail('acf://console?session=sess-1', { tab: 'console' }, 'R31: session 只对 workbench 生效，console 上丢弃');
  expectDetail('acf://workbench?executor=exec-1', { tab: 'workbench' }, 'R31: executor 只对 console 生效');
  expectDetail('acf://workbench?status=failed&task=x&execution=e', { tab: 'workbench' }, 'R31: history 字段只对 history 生效');
  expectDetail('acf://status?session=sess-1&execution=e&task=t&status=success&executor=x', { tab: 'status' }, 'R31: status tab 不携带任何字段');
  expectDetail('acf://history?execution', { tab: 'history' }, 'R31: 缺等号的 query 段忽略');
  expectDetail('acf://history?execution=', { tab: 'history' }, 'R31: 空值忽略');
  expectDetail('acf://history?=x&execution=exec-1', { tab: 'history', historyExecutionId: 'exec-1' }, 'R31: 空键忽略');
  expectDetail('acf://history?execution=%ZZ', { tab: 'history' }, 'R31: 坏 percent 编码丢弃该字段而不抛错');
  expectDetail('acf://history?task=a+b', { tab: 'history' }, 'R31: `+` 不当空格，且不属于 task 字符集 → 丢弃');

  // ⑩ argv 提取：第一个 acf:// 开头的参数，原样返回，不校验内容。
  const argv = ['/Applications/AutoCodeFlow', '--flag', 'https://x', 'acf://history?execution=exec-1', 'acf://console?executor=e2'];
  assert.strictEqual(
    deepLinkFromArgv(argv),
    'acf://history?execution=exec-1',
    'R31: argv 提取第一个 acf:// 参数',
  );
  assert.strictEqual(
    deepLinkFromArgv(['electron', '.', '--workbench', 'acf://status']),
    'acf://status',
    'R31: 跳过旗标，提取后面的 acf:// 参数',
  );
  assert.deepStrictEqual(
    parseDeepLink(deepLinkFromArgv(['electron', 'acf://history?execution=exec-1&status=failed'])),
    { tab: 'history', historyExecutionId: 'exec-1', historyStatusFilter: 'failed' },
    'R31: argv 提取 + 解析 串起来可用',
  );
  assert.strictEqual(deepLinkFromArgv([]), null, 'R31: 空 argv → null');
  assert.strictEqual(
    deepLinkFromArgv(['electron', '.', '--workbench', 'https://example.com/acf://history', 'ACF://history', ' acf://history', '--acf://history', 'xacf://history', 'acf:history']),
    null,
    'R31: 只认以 acf:// 开头的参数（大小写敏感，不做子串匹配）',
  );
  assert.strictEqual(
    deepLinkFromArgv([undefined as unknown as string, 42 as unknown as string, 'acf://status']),
    'acf://status',
    'R31: 非字符串项跳过',
  );
  assert.strictEqual(deepLinkFromArgv(['acf://not a tab']), 'acf://not a tab', 'R31: argv 提取不校验内容，交给 parseDeepLink');
  assert.strictEqual(parseDeepLink('acf://not a tab'), null, 'R31: 非法内容由 parseDeepLink 返回 null');
  assert.strictEqual(deepLinkFromArgv(null as unknown as string[]), null, 'R31: 非数组 argv → null');

  testEmployeeSessionDeepLinks();

  console.log('deeplink selftest: tab whitelist / field mapping / fail-closed / limits / argv / employee-session passed');
}

main();
