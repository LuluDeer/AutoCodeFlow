/**
 * R28 对话查找请求自检（纯 store + 源码接线）。
 * Run: node src/renderer/local-agent/conversation/conversation-find-request.selftest.mjs
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const here = resolve(import.meta.dirname);
const localAgentRoot = resolve(here, '..');
const rendererRoot = resolve(localAgentRoot, '..');
const ts = (await import('typescript')).default;

let checks = 0;
const ok = (cond, msg) => { assert.ok(cond, msg); checks += 1; };
const eq = (got, want, msg) => { assert.deepStrictEqual(got, want, msg); checks += 1; };

function loadTs(file) {
  const js = ts.transpileModule(readFileSync(file, 'utf8'), {
    fileName: file,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const mod = { exports: {} };
  new Function('exports', 'module', 'require', js)(mod.exports, mod, (spec) => {
    throw new Error(`conversation-find-request selftest: 未预期依赖 ${spec}`);
  });
  return mod.exports;
}

const dispatched = [];
// R28 集成：共享 runner 里必须还原本文件临时替换的全局，避免污染后续 selftest。
const savedWindow = globalThis.window;
const savedCustomEvent = globalThis.CustomEvent;
globalThis.window = {
  dispatchEvent(event) {
    dispatched.push({ type: event.type, detail: event.detail });
    return true;
  },
};
globalThis.CustomEvent = class CustomEvent {
  constructor(type, init) { this.type = type; this.detail = init?.detail; }
};

const store = loadTs(resolve(here, 'conversation-find-request.ts'));
const {
  CONVERSATION_FIND_REQUEST_EVENT,
  CONVERSATION_FIND_QUERY_MAX_LENGTH,
  CONVERSATION_FIND_SESSION_ID_MAX_LENGTH,
  normalizeConversationFindQuery,
  normalizeConversationFindSessionId,
  requestConversationFind,
  peekConversationFindRequest,
  consumeConversationFindRequest,
  clearConversationFindRequest,
  subscribeConversationFindRequest,
  resetConversationFindRequestStore,
} = store;

// ① 归一与长度上限。
eq(CONVERSATION_FIND_REQUEST_EVENT, 'acf:conversation-find-request', '事件名固定');
eq(CONVERSATION_FIND_QUERY_MAX_LENGTH, 100, '查询词上限 100');
eq(normalizeConversationFindQuery('  needle  '), 'needle', 'trim 查询词');
eq(normalizeConversationFindQuery('   '), '', '纯空白查询拒绝');
eq(normalizeConversationFindQuery(''), '', '空查询拒绝');
eq(normalizeConversationFindQuery(42), '', '非字符串查询拒绝');
eq(normalizeConversationFindQuery(null), '', 'null 查询拒绝');
eq(normalizeConversationFindQuery(undefined), '', 'undefined 查询拒绝');
const exact100 = 'q'.repeat(100);
eq(normalizeConversationFindQuery(` ${exact100} `), exact100, '恰好 100 字符保留');
const over100 = 'q'.repeat(120);
eq(normalizeConversationFindQuery(over100), 'q'.repeat(100), '超过 100 截断到 100');
eq(normalizeConversationFindQuery(over100).length, 100, '截断后长度 = 100');
eq(normalizeConversationFindQuery(`${'a'.repeat(99)}😀b`), 'a'.repeat(99), '截断不劈开代理对且总长 ≤100');
eq(normalizeConversationFindQuery('<b>tag</b>'), '<b>tag</b>', '查询词只做字符串归一，不解析/不拼 HTML');
eq(normalizeConversationFindSessionId('  s-1  '), 's-1', 'trim 会话 ID');
eq(normalizeConversationFindSessionId('   '), '', '空会话 ID 拒绝');
eq(normalizeConversationFindSessionId(42), '', '非字符串会话 ID 拒绝');
eq(normalizeConversationFindSessionId('s'.repeat(CONVERSATION_FIND_SESSION_ID_MAX_LENGTH)), 's'.repeat(256), '256 字符会话 ID 接受');
eq(normalizeConversationFindSessionId('s'.repeat(257)), '', '超长会话 ID 拒绝');

// ② 投递 / 单次消费 / 错会话不消费 / 最新覆盖 / 非法输入不覆盖。
resetConversationFindRequestStore();
let notifications = 0;
const unsubscribe = subscribeConversationFindRequest(() => { notifications += 1; });
eq(peekConversationFindRequest(), null, '初始无 pending');
eq(consumeConversationFindRequest('s-1'), null, '无 pending 时消费返回 null');
eq(requestConversationFind('  ', 'needle'), null, '空会话 ID 不投递');
eq(requestConversationFind('s-1', '   '), null, '空白 query 不投递');
eq(peekConversationFindRequest(), null, '非法请求不产生 pending');

dispatched.length = 0;
eq(requestConversationFind('  s-1  ', '  needle  '), { sessionId: 's-1', query: 'needle' }, '投递返回归一后的请求');
eq(peekConversationFindRequest(), { sessionId: 's-1', query: 'needle' }, 'pending 保存归一请求');
eq(peekConversationFindRequest('s-1'), { sessionId: 's-1', query: 'needle' }, 'peek 匹配会话可读');
eq(peekConversationFindRequest('s-2'), null, 'peek 错会话返回 null 且不消费');
eq(dispatched.length, 1, '投递发出一次同窗通知事件');
eq(dispatched[0], {
  type: 'acf:conversation-find-request',
  detail: { sessionId: 's-1', query: 'needle' },
}, '通知事件携带归一 {sessionId, query}');
ok(notifications >= 1, '订阅者收到投递通知');

// 错会话：不消费；切到别的会话不丢。
eq(consumeConversationFindRequest('s-2'), null, '错会话不消费');
eq(peekConversationFindRequest(), { sessionId: 's-1', query: 'needle' }, '错会话消费后 pending 仍在');
eq(consumeConversationFindRequest('   '), null, '空会话 ID 不消费');
eq(peekConversationFindRequest('s-1'), { sessionId: 's-1', query: 'needle' }, '空会话消费后 pending 仍在');

// 非法请求不覆盖已有 pending。
eq(requestConversationFind('s-1', '   '), null, '空白 query 不覆盖 pending');
eq(requestConversationFind('', 'other'), null, '空会话不覆盖 pending');
eq(peekConversationFindRequest(), { sessionId: 's-1', query: 'needle' }, '非法请求后原 pending 保留');

// 单次消费。
eq(consumeConversationFindRequest('  s-1  '), { sessionId: 's-1', query: 'needle' }, '匹配会话单次消费成功');
eq(consumeConversationFindRequest('s-1'), null, '已消费不重复交付');
eq(peekConversationFindRequest(), null, '消费后 pending 清空');

// 最新请求覆盖旧请求。
requestConversationFind('s-1', 'first');
requestConversationFind('s-1', 'latest');
eq(consumeConversationFindRequest('s-1'), { sessionId: 's-1', query: 'latest' }, '同会话新请求覆盖旧请求');

// 查询词超长投递：store 再归一一次 ≤100。
requestConversationFind('s-long', over100);
eq(consumeConversationFindRequest('s-long'), { sessionId: 's-long', query: 'q'.repeat(100) }, '投递路径同样截断到 100');

// 清理：错会话不清理，匹配会话清理；Esc/关闭使用此语义。
requestConversationFind('s-1', 'needle');
eq(clearConversationFindRequest('s-2'), false, '错会话清理返回 false');
eq(peekConversationFindRequest(), { sessionId: 's-1', query: 'needle' }, '错会话清理不影响 pending');
eq(clearConversationFindRequest('s-1'), true, '匹配会话清理返回 true');
eq(peekConversationFindRequest(), null, '清理后 pending 为空');
requestConversationFind('s-1', 'needle');
eq(clearConversationFindRequest(), true, '无参清理全部 pending');
eq(peekConversationFindRequest(), null, '无参清理后 pending 为空');

// 取消订阅后不再收到通知。
const beforeUnsub = notifications;
unsubscribe();
requestConversationFind('s-3', 'after-unsub');
eq(notifications, beforeUnsub, '取消订阅后不再通知');
consumeConversationFindRequest('s-3');
resetConversationFindRequestStore();

// ③ 组件/组合层源码接线锚点。
{
  const requestSrc = readFileSync(resolve(here, 'conversation-find-request.ts'), 'utf8');
  ok(!requestSrc.includes('innerHTML') && !requestSrc.includes('dangerouslySetInnerHTML'), '请求模块不拼 HTML');
  ok(!requestSrc.includes('ipcRenderer') && !requestSrc.includes('electronAPI'), '请求模块不新增 IPC');

  const commandCenter = readFileSync(
    resolve(rendererRoot, 'components', 'command-center', 'CommandCenter.tsx'), 'utf8');
  ok(commandCenter.includes("from '../../local-agent/conversation/conversation-find-request'"),
    'CommandCenter 引用统一查询词归一');
  ok(commandCenter.includes('const transcriptQuery = normalizeConversationFindQuery(query);'),
    'transcript 命中按去前缀后的真实查询词归一');
  ok(commandCenter.includes('sessionId: hit.sessionId, snippet: hit.snippet, query: transcriptQuery'),
    'transcript 命中 detail 携带 query');
  ok(commandCenter.includes("dispatchAcfEvent('acf:focus-session', { sessionId: id })"),
    '非 transcript 命中事件 detail 保持只有 sessionId');
  ok(commandCenter.includes('detailQuery: query,'),
    'R26 片段高亮词仍用原查询，不被长度归一改变');

  const shell = readFileSync(resolve(rendererRoot, 'pages', 'LocalWorkbenchShell.tsx'), 'utf8');
  ok(shell.includes('requestConversationFind(sessionId, detail.query)'),
    'LocalWorkbenchShell focus 事件投递对话查找请求');
  const deliverAt = shell.indexOf('requestConversationFind(sessionId, detail.query)');
  const alreadySelectedAt = shell.indexOf('if (selectedId === sessionId)', deliverAt);
  ok(deliverAt > 0 && alreadySelectedAt > deliverAt,
    '已选中该会话也先投递请求（不能因 selectedId 相同提前 return 丢掉）');
  ok(shell.includes("from '../local-agent/conversation/conversation-find-request'"),
    'shell 使用共享 pending store 模块');

  const pane = readFileSync(resolve(localAgentRoot, 'components', 'ConversationPane.tsx'), 'utf8');
  ok(pane.includes("from '../conversation/conversation-find-request'"),
    'ConversationPane 订阅共享 pending store');
  ok(pane.includes('subscribeConversationFindRequest('), 'ConversationPane 订阅请求变化');
  ok(pane.includes('if (!conversationFindRuntime) return;'),
    'find runtime 未就绪时不提前消费（等待就绪后再开）');
  ok(pane.includes('const request = consumeConversationFindRequest(activeSession.id);'),
    '只在 activeSession.id 匹配时单次消费请求');
  const consumeAt = pane.indexOf('consumeConversationFindRequest(activeSession.id)');
  const openAt = pane.indexOf('openConversationFind();', consumeAt);
  const queryAt = pane.indexOf('setFindQuery(request.query);', openAt);
  const activeAt = pane.indexOf('setFindActive(0);', queryAt);
  ok(consumeAt > 0 && openAt > consumeAt, '消费后自动打开对话查找');
  ok(queryAt > openAt, '打开后填入请求查询词');
  ok(activeAt > queryAt, '命中索引归零（从第一个命中开始高亮）');
  ok(pane.includes('setFindFocusTick((value) => value + 1);'), '请求触发重新聚焦 tick');
  ok(pane.includes('findOpen || !findFocusTick || findFocusTickRef.current === findFocusTick'),
    '查找条已打开时新请求仍会重新聚焦输入框');
  ok(pane.includes('clearConversationFindRequest(activeSession.id);'),
    '关闭/ Esc 后清理当前会话 pending');
  const closeAt = pane.indexOf('function closeConversationFind(): void {');
  const clearAt = pane.indexOf('clearConversationFindRequest(activeSession.id);', closeAt);
  const closeEnd = pane.indexOf('\n  }', closeAt);
  ok(closeAt > 0 && clearAt > closeAt && clearAt < closeEnd, '清理位于 closeConversationFind 函数体内');
  ok(pane.includes('input.focus();') && pane.includes('input.select?.();'),
    '聚焦并选中查找输入框');
  ok(pane.includes('onKeyDown={handleConversationFindBarKeyDown}'), '查找条 Esc/Enter 绑定保持');
  ok(pane.includes('closeConversationFind();'), 'Esc/关闭按钮仍走 closeConversationFind');
  ok(!pane.includes('dangerouslySetInnerHTML'), 'ConversationPane 不使用 HTML 注入');
}

if (savedWindow === undefined) delete globalThis.window;
else globalThis.window = savedWindow;
if (savedCustomEvent === undefined) delete globalThis.CustomEvent;
else globalThis.CustomEvent = savedCustomEvent;

console.log(`R28 conversation-find-request selftest: ${checks} checks passed`);
