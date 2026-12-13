/**
 * P1 S3：聊天三类消息派生单测。
 *
 * 纯函数层测试，不依赖 React/Electron；由同级 spec-tests.selftest.mjs
 * 用 esbuild 打成 CJS 后直接 node 执行（也可手工按下面命令复跑）：
 *   node_modules/.bin/esbuild src/renderer/local-agent/__tests__/message-kinds.spec.ts \
 *     --bundle --platform=node --format=cjs --outfile=/tmp/message-kinds.spec.cjs \
 *     && node /tmp/message-kinds.spec.cjs
 */
import assert from 'node:assert/strict';
import {
  messageViewOf,
  visibleMessageText,
  askStatusOf,
  decisionDeepLink,
} from '../view-model';

const ASK_ID = '11111111-2222-3333-4444-555555555555';
const askPayload = {
  displayKind: 'ask',
  decisionId: ASK_ID,
  question: '预算冲突，选 A 还是 B？',
  options: [
    { key: 'A', label: '采用客户口径' },
    { key: 'B', label: '采用订单口径' },
    { key: 'C', label: '升级人工' },
  ],
  status: 'proposed',
  slaAt: null,
};
const askText = `【请示】${askPayload.question}\n  A. ${askPayload.options[0].label}\n  B. ${askPayload.options[1].label}\n  C. ${askPayload.options[2].label}\n[[ask|decisionId=${ASK_ID}]]${JSON.stringify(askPayload)}`;

function caseLegacyText(): void {
  const meta = messageViewOf({ kind: 'user', summary: '帮我查一下上周订单', detail: '' });
  assert.deepEqual(meta, { displayKind: 'text' });
  assert.equal(visibleMessageText('帮我查一下上周订单', meta), '帮我查一下上周订单');
  // 无 displayKind 的旧消息：逐字节保持，不去掉空白、不改内容。
  const raw = '  旧消息  含空格  \n第二行  ';
  assert.equal(visibleMessageText(raw, messageViewOf({ kind: 'assistant', summary: raw })), raw);
}

function caseAskMarker(): void {
  const meta = messageViewOf({ kind: 'assistant', summary: askText, detail: '' });
  assert.equal(meta.displayKind, 'ask');
  assert.equal(meta.decisionId, ASK_ID);
  assert.equal(askStatusOf(meta), 'proposed');
  assert.equal(meta.ask?.question, askPayload.question);
  assert.deepEqual(meta.ask?.options?.map((o) => o.key), ['A', 'B', 'C']);
  // 机器标记与 JSON 尾巴不裸露给用户。
  const visible = visibleMessageText(askText, meta);
  assert.ok(!visible.includes('[[ask|'), '机器标记不得出现在可见正文');
  assert.ok(!visible.includes(JSON.stringify(askPayload)), 'ask JSON 不得出现在可见正文');
  assert.ok(visible.startsWith('【请示】'), '人类摘要保留');
}

function caseAskMarkerWithoutJson(): void {
  const raw = `请裁决\n[[ask|decisionId=${ASK_ID}]]`;
  const meta = messageViewOf({ kind: 'assistant', summary: raw });
  assert.equal(meta.displayKind, 'ask');
  assert.equal(meta.decisionId, ASK_ID);
  assert.equal(meta.ask, undefined, '坏 JSON 不应伪造 question/options');
  assert.equal(visibleMessageText(raw, meta), '请裁决');
}

function caseReceipt(): void {
  const meta = messageViewOf({ kind: 'assistant', summary: '已完成：导出 3 份报表', detail: '执行细节' });
  assert.deepEqual(meta, { displayKind: 'receipt' });
  const stepKind = messageViewOf({ kind: 'verify', summary: '验证通过' });
  assert.equal(stepKind.displayKind, 'text', '非结论步骤不冒充回执');
}

function caseExplicitMetaWins(): void {
  const explicit = { displayKind: 'ask' as const, decisionId: ASK_ID };
  assert.strictEqual(messageViewOf({ kind: 'assistant', summary: '普通文本' }, explicit), explicit);
}

function caseStatuses(): void {
  for (const status of ['proposed', 'decided', 'applied', 'superseded']) {
    const meta = messageViewOf({ kind: 'assistant', summary: `[[ask|decisionId=${ASK_ID}]]${JSON.stringify({ ...askPayload, status })}` });
    assert.equal(askStatusOf(meta), status);
  }
}

function caseDeepLink(): void {
  assert.equal(decisionDeepLink(ASK_ID), `/employee-decisions?decisionId=${ASK_ID}`);
  assert.equal(decisionDeepLink('a b&c'), '/employee-decisions?decisionId=a%20b%26c');
}

function caseMalformedMarker(): void {
  const meta = messageViewOf({ kind: 'user', summary: '[[ask|decisionId=]]没有 id' });
  assert.equal(meta.displayKind, 'text', '空 decisionId 不识别为 ask');
  assert.equal(messageViewOf({ kind: 'user', summary: '[[ask|foo=bar]]文本' }).displayKind, 'text');
}

caseLegacyText();
caseAskMarker();
caseAskMarkerWithoutJson();
caseReceipt();
caseExplicitMetaWins();
caseStatuses();
caseDeepLink();
caseMalformedMarker();
console.log('message-kinds.spec OK');
