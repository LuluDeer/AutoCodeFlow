/**
 * 文件正文注入单测（内存替身）：断言注入消息真的含正文、单文件截断标记、总量上限。
 * 运行：由同级 spec-tests.selftest.mjs 用 esbuild + node 自动执行；不跑全量 typecheck:all / e2e。
 */
import assert from 'node:assert/strict';
import {
  CTX_FILE_MAX_CHARS,
  CTX_TOTAL_MAX_CHARS,
  buildInjectedMessages,
  clearInjectedFiles,
  getInjectedContextSnapshot,
  resetInjectedContext,
  setInjectedFile,
  truncateInjectedContent,
} from '../view-model';

function caseBodyAndTruncation(): void {
  resetInjectedContext('ctx-test-body');
  const raw = 'BODY-LINE-'.repeat(1_000);
  const clipped = truncateInjectedContent(raw);
  assert.equal(clipped.truncated, true);
  assert.equal(clipped.content.length, CTX_FILE_MAX_CHARS);
  setInjectedFile('ctx-test-body', {
    path: 'long.txt', content: clipped.content, size: raw.length,
    chars: clipped.chars, truncated: clipped.truncated,
  });

  const messages = buildInjectedMessages(['long.txt']);
  assert.equal(messages.length, 1);
  assert.ok(messages[0].includes(clipped.content), '注入消息必须带文件正文，不只是路径');
  assert.match(messages[0], /已截断/, '超长文件必须显式标「已截断」');
  assert.match(messages[0], /已注入 8192 字符/);
  assert.equal(getInjectedContextSnapshot().lastSent?.count, 1);
  assert.equal(getInjectedContextSnapshot().lastSent?.chars, CTX_FILE_MAX_CHARS);
  clearInjectedFiles('ctx-test-body');
}

function caseTotalBudget(): void {
  resetInjectedContext('ctx-test-total');
  const paths: string[] = [];
  for (let i = 0; i < 5; i += 1) {
    const path = `f${i}.txt`;
    paths.push(path);
    setInjectedFile('ctx-test-total', {
      path, content: 'Y'.repeat(CTX_FILE_MAX_CHARS), size: CTX_FILE_MAX_CHARS,
      chars: CTX_FILE_MAX_CHARS, truncated: false,
    });
  }
  const snapshot = getInjectedContextSnapshot();
  assert.ok(snapshot.totalChars <= CTX_TOTAL_MAX_CHARS, '总注入字符不得超 32KB');
  const messages = buildInjectedMessages(paths);
  const joined = messages.join('\n');
  assert.match(joined, /超出注入总量上限/, '超预算文件必须显式说明未注入');
  assert.ok(joined.length <= CTX_TOTAL_MAX_CHARS + 2_000, '注入正文总量必须受 32KB 约束');
}

function caseMissingBody(): void {
  resetInjectedContext('ctx-test-missing');
  const messages = buildInjectedMessages(['never-read.txt']);
  assert.match(messages[0], /正文尚未载入，本次未注入/, '未预取的正文不能假装已注入');
}

caseBodyAndTruncation();
caseTotalBudget();
caseMissingBody();
console.log('ctx-injected OK');
