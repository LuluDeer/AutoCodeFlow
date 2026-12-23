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
  removeInjectedFile,
  resetInjectedContext,
  setInjectedFile,
  truncateInjectedContent,
} from '../view-model';
import {
  clipCodePoints,
  looksBinaryInjectedContent,
  rebalanceCandidates,
  removeCandidate,
  type InjectedFile,
} from '../context-budget';

// R30：buildInjectedMessages 的提示文案跟随 getRendererLocale()；本 spec 断言 zh 文案，
// 因此固定 Node 的 navigator.language（Node 26 默认 en-US，会把提示渲染成英文）。
Object.defineProperty(globalThis, 'navigator', { value: { language: 'zh-CN' }, configurable: true, writable: true });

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

/** DL-17：预算只作用于返回值；移除后从原始候选集重跑，释放的预算恢复此前 omitted 文件。 */
function caseBudgetRestoreAfterRemoval(): void {
  resetInjectedContext('ctx-test-restore');
  const full = 'Z'.repeat(CTX_FILE_MAX_CHARS);
  const paths = ['r0.txt', 'r1.txt', 'r2.txt', 'r3.txt', 'r4.txt'];
  for (const path of paths) {
    setInjectedFile('ctx-test-restore', {
      path, content: full, size: full.length, chars: CTX_FILE_MAX_CHARS, truncated: false,
    });
  }
  let snapshot = getInjectedContextSnapshot();
  assert.equal(snapshot.files.filter((f) => !f.omitted).length, 4, '32KB 只装得下 4 个 8KB 文件');
  assert.equal(snapshot.files[4].omitted, true, '第 5 个文件应被 omitted');
  assert.equal(snapshot.files[4].content.length, 0, '预算裁剪绝不写回候选集正文');

  const candidates: InjectedFile[] = paths.map((path) => ({
    path, content: full, size: full.length, chars: CTX_FILE_MAX_CHARS, truncated: false,
  }));
  const replayed = rebalanceCandidates(removeCandidate(candidates, 'r0.txt'));
  assert.equal(replayed.files.length, 4);
  assert.ok(replayed.files.every((f) => !f.omitted), '移除后其余 4 个文件都应恢复注入');
  assert.equal(replayed.totalChars, CTX_TOTAL_MAX_CHARS);
  assert.equal(replayed.files[3].path, 'r4.txt', '去重/保序：恢复的仍是原末位');
  assert.equal(replayed.files[3].content.length, CTX_FILE_MAX_CHARS, '恢复的是完整正文，不是空壳');

  // 真实 view-model 路径必须与纯函数同口径。
  removeInjectedFile('ctx-test-restore', 'r0.txt');
  snapshot = getInjectedContextSnapshot();
  assert.equal(snapshot.files.length, 4);
  assert.ok(snapshot.files.every((f) => !f.omitted), 'removeInjectedFile 必须重跑预算');
  assert.equal(snapshot.totalChars, CTX_TOTAL_MAX_CHARS);
  assert.equal(snapshot.files[3].path, 'r4.txt');
  assert.equal(snapshot.files[3].content.length, CTX_FILE_MAX_CHARS);

  removeInjectedFile('ctx-test-other-session', 'r1.txt');
  assert.equal(getInjectedContextSnapshot().files.length, 4, '错会话不得改动当前候选集');
  clearInjectedFiles('ctx-test-restore');
}

/** DL-19：码点安全切片，emoji 代理对不被切断，字符数按码点计。 */
function caseCodePointBudget(): void {
  const emoji = '😀'.repeat(10); // 10 码点 / 20 UTF-16 码元
  const clipped = clipCodePoints(emoji, 5);
  assert.equal(clipped.chars, 5);
  assert.equal(clipped.content, '😀'.repeat(5), '不得出现孤立代理');
  assert.equal(Array.from(clipped.content).length, 5);
  assert.ok(!clipped.content.includes('\uFFFD'), '不得产生替换字符');
  const viaTruncate = truncateInjectedContent(emoji, 5);
  assert.equal(viaTruncate.chars, 5, '带货文案的 chars 必须与码点切片一致');
}

/** DL-20：二进制正文只留桥供预览，绝不进入注入消息。 */
function caseBinaryNotInjected(): void {
  resetInjectedContext('ctx-test-binary');
  const binary = '\u0000\u0001PNG\u0002\u0003'.repeat(50);
  setInjectedFile('ctx-test-binary', {
    path: 'img.bin', content: binary, size: binary.length, chars: binary.length, truncated: false,
  });
  const file = getInjectedContextSnapshot().files[0];
  assert.equal(file.binary, true, '二进制必须标 binary');
  assert.equal(file.omittedReason, 'binary', '省略原因必须是机读 binary');
  assert.equal(file.chars, 0, '二进制字符数不得计入预算');
  assert.equal(file.content.length, 0, '注入快照不得保留二进制正文');
  assert.equal(looksBinaryInjectedContent('hello\nworld'), false, '普通文本不得误判');

  const messages = buildInjectedMessages(['img.bin']);
  assert.match(messages[0], /二进制文件，未注入正文/, '注入文案必须说明二进制未注入');
  assert.ok(!messages.join('').includes('\u0000'), '注入消息不得含 NUL 正文');
  clearInjectedFiles('ctx-test-binary');
}

caseBodyAndTruncation();
caseTotalBudget();
caseMissingBody();
caseBudgetRestoreAfterRemoval();
caseCodePointBudget();
caseBinaryNotInjected();
console.log('ctx-injected OK');
