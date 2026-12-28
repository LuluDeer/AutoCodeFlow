/** Round9 自检：grep / edit 工具协议 + 写冲突仲裁（scriptedLlm 驱动，12 例）。 */
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { LlmClient } from '../agent/runtime';
import { arbitrateEditedFiles } from './runner';
import { runPreflight } from './tool-preflight';
import { PWD_SENTINEL_PREFIX } from './shell-ast-policy';

type ChatMessage = Parameters<LlmClient['chat']>[0]['messages'][number];

/** 按脚本逐轮返回 JSON；onCall 记录每轮 messages 以断言错误是否回喂自纠。 */
function scriptedLlm(
  script: string[],
  onCall?: (messages: ChatMessage[], index: number) => void,
): LlmClient {
  let index = 0;
  return {
    chat: async ({ messages }) => {
      const at = index++;
      onCall?.([...messages], at); // 快照：runPreflight 会原地追加同一数组
      return { ok: true, content: script[Math.min(at, script.length - 1)] ?? '' };
    },
  };
}

function toolResultAt(calls: ChatMessage[][], turn: number): string {
  // 取该轮**最后**一条工具结果；前几轮的回喂仍留在 messages 数组里。
  const msg = [...(calls[turn + 1] ?? [])].reverse()
    .find((m) => m.role === 'user' && String(m.content).includes('<tool result>'));
  assert.ok(msg, `第 ${turn} 个工具结果未回喂`);
  return String(msg!.content);
}

export async function preflightToolCases(base: string): Promise<void> {
  // 1. grep 命中进 context，工具结果回喂 LLM
  {
    const ws = fs.mkdtempSync(path.join(base, 'pf-grep-hit-'));
    fs.writeFileSync(path.join(ws, 'alpha.js'), 'const ANSWER = 42;\nconst OTHER = 7;\n');
    const calls: ChatMessage[][] = [];
    const llm = scriptedLlm([
      JSON.stringify({ tool: 'grep', args: { pattern: 'ANSWER' } }),
      JSON.stringify({ tool: 'done' }),
    ], (m) => calls.push(m));
    const r = await runPreflight({ llm, root: ws, files: [] });
    assert.equal(r.error, undefined);
    assert.equal(r.toolCalls, 1);
    assert.match(r.context, /alpha\.js:1:const ANSWER = 42/);
    assert.match(toolResultAt(calls, 0), /<tool result>/);
  }

  // 2. grep 无命中：回喂「无匹配」而不是静默
  {
    const ws = fs.mkdtempSync(path.join(base, 'pf-grep-none-'));
    fs.writeFileSync(path.join(ws, 'note.txt'), 'nothing here');
    const calls: ChatMessage[][] = [];
    const llm = scriptedLlm([
      JSON.stringify({ tool: 'grep', args: { pattern: 'NEVER_PRESENT_42' } }),
      JSON.stringify({ tool: 'done' }),
    ], (m) => calls.push(m));
    const r = await runPreflight({ llm, root: ws, files: ['note.txt'] });
    assert.equal(r.error, undefined);
    assert.match(r.context, /grep 无匹配/);
    assert.match(toolResultAt(calls, 0), /grep 无匹配/);
  }

  // 3. grep 非法正则不炸，回喂错误自纠
  {
    const ws = fs.mkdtempSync(path.join(base, 'pf-grep-bad-'));
    fs.writeFileSync(path.join(ws, 'a.txt'), 'abc');
    const calls: ChatMessage[][] = [];
    const llm = scriptedLlm([
      JSON.stringify({ tool: 'grep', args: { pattern: '(' } }),
      JSON.stringify({ tool: 'done' }),
    ], (m) => calls.push(m));
    const r = await runPreflight({ llm, root: ws, files: ['a.txt'] });
    assert.equal(r.error, undefined);
    assert.equal(r.toolCalls, 1);
    assert.match(toolResultAt(calls, 0), /非法正则/);
  }

  // 4. edit 精确替换成功且落盘，editedPaths 记录相对路径
  {
    const ws = fs.mkdtempSync(path.join(base, 'pf-edit-ok-'));
    fs.writeFileSync(path.join(ws, 'main.js'), 'const A = 1;\nconst B = 2;\n');
    const calls: ChatMessage[][] = [];
    const llm = scriptedLlm([
      JSON.stringify({ tool: 'edit', args: { path: 'main.js', oldString: 'const A = 1;', newString: 'const A = 99;' } }),
      JSON.stringify({ tool: 'done' }),
    ], (m) => calls.push(m));
    const r = await runPreflight({ llm, root: ws, files: ['main.js'], allowEdit: true });
    assert.equal(r.error, undefined);
    assert.deepEqual(r.editedPaths, ['main.js']);
    assert.match(r.context, /edit 成功/);
    assert.match(toolResultAt(calls, 0), /edit 成功/);
    assert.equal(fs.readFileSync(path.join(ws, 'main.js'), 'utf8'), 'const A = 99;\nconst B = 2;\n');
  }

  // 5. edit oldString 不唯一 → 回喂自纠 → 唯一片段替换成功
  {
    const ws = fs.mkdtempSync(path.join(base, 'pf-edit-dup-'));
    fs.writeFileSync(path.join(ws, 'dup.txt'), 'dup\ndup\nKEEP\n');
    const calls: ChatMessage[][] = [];
    const llm = scriptedLlm([
      JSON.stringify({ tool: 'edit', args: { path: 'dup.txt', oldString: 'dup', newString: 'once' } }),
      JSON.stringify({ tool: 'edit', args: { path: 'dup.txt', oldString: 'dup\ndup', newString: 'once' } }),
      JSON.stringify({ tool: 'done' }),
    ], (m) => calls.push(m));
    const r = await runPreflight({ llm, root: ws, files: ['dup.txt'], allowEdit: true });
    assert.equal(r.error, undefined);
    assert.match(toolResultAt(calls, 0), /出现 2 次/);
    assert.match(r.context, /出现 2 次/);
    assert.match(toolResultAt(calls, 1), /edit 成功/);
    assert.equal(fs.readFileSync(path.join(ws, 'dup.txt'), 'utf8'), 'once\nKEEP\n');
  }

  // 6. edit 路径逃逸被 containment 拒绝，域外文件不动、不记 editedPaths
  {
    const ws = fs.mkdtempSync(path.join(base, 'pf-edit-escape-'));
    const outside = path.join(base, 'outside-edit.txt');
    fs.writeFileSync(outside, 'OUTSIDE_SHOULD_NOT_APPEAR');
    fs.writeFileSync(path.join(ws, 'inside.txt'), 'INSIDE_OK');
    const calls: ChatMessage[][] = [];
    const llm = scriptedLlm([
      JSON.stringify({ tool: 'edit', args: { path: '../outside-edit.txt', oldString: 'OUTSIDE', newString: 'HACKED' } }),
      JSON.stringify({ tool: 'done' }),
    ], (m) => calls.push(m));
    const r = await runPreflight({ llm, root: ws, files: ['inside.txt'], allowEdit: true });
    assert.equal(r.error, undefined);
    assert.match(toolResultAt(calls, 0), /路径越界/);
    assert.equal(fs.readFileSync(outside, 'utf8'), 'OUTSIDE_SHOULD_NOT_APPEAR');
    assert.deepEqual(r.editedPaths, []);
    assert.equal(r.context.includes('OUTSIDE_SHOULD_NOT_APPEAR'), false);
  }

  // 7. edit 写盘失败（文件只读）回喂错误，不阻断循环、不记 editedPaths
  {
    const ws = fs.mkdtempSync(path.join(base, 'pf-edit-writefail-'));
    const target = path.join(ws, 'locked.txt');
    fs.writeFileSync(target, 'ORIGINAL_KEEP');
    fs.chmodSync(target, 0o444);
    try {
      const calls: ChatMessage[][] = [];
      const llm = scriptedLlm([
        JSON.stringify({ tool: 'edit', args: { path: 'locked.txt', oldString: 'ORIGINAL_KEEP', newString: 'SHOULD_NOT_LAND' } }),
        JSON.stringify({ tool: 'list' }),
        JSON.stringify({ tool: 'done' }),
      ], (m) => calls.push(m));
      const r = await runPreflight({ llm, root: ws, files: ['locked.txt'], allowEdit: true });
      assert.equal(r.error, undefined, '写盘失败不能被当成主链错误');
      assert.equal(r.toolCalls, 2, '失败后仍继续下一轮工具调用');
      assert.match(toolResultAt(calls, 0), /edit 写盘失败/);
      assert.equal(fs.readFileSync(target, 'utf8'), 'ORIGINAL_KEEP');
      assert.deepEqual(r.editedPaths, []);
    } finally {
      fs.chmodSync(target, 0o644);
    }
  }

  // 8. 仲裁：candidate 是 JSON 且含 editedPath → 对应 files 项被移除
  {
    const candidate = JSON.stringify({
      files: [
        { path: 'main.js', content: 'FULL_REWRITE' },
        { path: 'src/keep.js', content: 'KEEP' },
      ],
      entry: { interpreter: 'node', path: 'main.js' },
    });
    const out = arbitrateEditedFiles(candidate, ['main.js', 'other.js']);
    const parsed = JSON.parse(out) as { files: Array<{ path: string }>; entry: { path: string } };
    assert.deepEqual(parsed.files.map((f) => f.path), ['src/keep.js']);
    assert.equal(parsed.entry.path, 'main.js', '非 files 字段必须原样保留');
    assert.deepEqual(JSON.parse(candidate).files.map((f: { path: string }) => f.path), ['main.js', 'src/keep.js'], '入参不可变');
  }

  // 9. 仲裁：非 JSON candidate 原样透传，不破坏纯文本方案
  {
    const plain = 'node main.js — notes';
    assert.equal(arbitrateEditedFiles(plain, ['main.js']), plain);
    assert.equal(arbitrateEditedFiles('', ['main.js']), '');
    assert.equal(arbitrateEditedFiles(JSON.stringify({ files: [{ path: 'main.js' }] }), []), JSON.stringify({ files: [{ path: 'main.js' }] }));
  }

  // 10. 混合工具链：list → grep → edit → done，context 末尾带覆盖告警
  {
    const ws = fs.mkdtempSync(path.join(base, 'pf-mixed-'));
    fs.mkdirSync(path.join(ws, 'src'));
    fs.writeFileSync(path.join(ws, 'src/app.js'), 'const MARK = 7;\n');
    const llm = scriptedLlm([
      JSON.stringify({ tool: 'list' }),
      JSON.stringify({ tool: 'grep', args: { pattern: 'MARK' } }),
      JSON.stringify({ tool: 'edit', args: { path: 'src/app.js', oldString: 'MARK = 7', newString: 'MARK = 77' } }),
      JSON.stringify({ tool: 'done' }),
    ]);
    const r = await runPreflight({ llm, root: ws, files: [], allowEdit: true });
    assert.equal(r.error, undefined);
    assert.equal(r.toolCalls, 3);
    assert.match(r.context, /src\/app\.js/);
    assert.match(r.context, /src\/app\.js:1:/);
    assert.match(r.context, /edit 成功/);
    assert.ok(r.context.endsWith('src/app.js'), 'context 末尾必须是覆盖告警');
    assert.match(r.context, /以下文件已由 edit 工具直接修改/);
    assert.deepEqual(r.editedPaths, ['src/app.js']);
    assert.equal(fs.readFileSync(path.join(ws, 'src/app.js'), 'utf8'), 'const MARK = 77;\n');
  }

  // 11. editedPaths 去重：同一文件两次 edit 只记一条
  {
    const ws = fs.mkdtempSync(path.join(base, 'pf-edit-dedup-'));
    fs.writeFileSync(path.join(ws, 'two.txt'), 'AAA BBB');
    const llm = scriptedLlm([
      JSON.stringify({ tool: 'edit', args: { path: 'two.txt', oldString: 'AAA', newString: 'XXX' } }),
      JSON.stringify({ tool: 'edit', args: { path: 'two.txt', oldString: 'BBB', newString: 'YYY' } }),
      JSON.stringify({ tool: 'done' }),
    ]);
    const r = await runPreflight({ llm, root: ws, files: ['two.txt'], allowEdit: true });
    assert.equal(r.error, undefined);
    assert.deepEqual(r.editedPaths, ['two.txt']);
    assert.equal(fs.readFileSync(path.join(ws, 'two.txt'), 'utf8'), 'XXX YYY');
  }

  // 12. 长度闸：pattern >200、edit 串 >8KB 只回喂错误，不写盘
  {
    const ws = fs.mkdtempSync(path.join(base, 'pf-caps-'));
    const target = path.join(ws, 'cap.txt');
    fs.writeFileSync(target, 'SAFE');
    const calls: ChatMessage[][] = [];
    const llm = scriptedLlm([
      JSON.stringify({ tool: 'grep', args: { pattern: 'x'.repeat(201) } }),
      JSON.stringify({ tool: 'edit', args: { path: 'cap.txt', oldString: 'y'.repeat(8 * 1024 + 1), newString: 'z' } }),
      JSON.stringify({ tool: 'done' }),
    ], (m) => calls.push(m));
    const r = await runPreflight({ llm, root: ws, files: ['cap.txt'], allowEdit: true });
    assert.equal(r.error, undefined);
    assert.match(toolResultAt(calls, 0), /grep 失败/);
    assert.match(toolResultAt(calls, 1), /edit 失败/);
    assert.equal(fs.readFileSync(target, 'utf8'), 'SAFE');
    assert.deepEqual(r.editedPaths, []);
  }
}

/** Round12 structured diff：成功记 change / 脱敏截断 / 失败不记 / 多次保序（4 例）。 */
export async function preflightChangeCases(base: string): Promise<void> {
  // D1. edit 成功 → changes 带规范化路径与替换前后原文
  {
    const ws = fs.mkdtempSync(path.join(base, 'chg-ok-'));
    fs.writeFileSync(path.join(ws, 'app.js'), 'const A = 1;\n');
    const llm = scriptedLlm([
      JSON.stringify({ tool: 'edit', args: { path: 'app.js', oldString: 'const A = 1;', newString: 'const A = 2;' } }),
      JSON.stringify({ tool: 'done' }),
    ]);
    const r = await runPreflight({ llm, root: ws, files: ['app.js'], allowEdit: true });
    assert.equal(r.error, undefined);
    assert.deepEqual(r.changes, [{ path: 'app.js', before: 'const A = 1;', after: 'const A = 2;' }]);
  }

  // D2. change 经 sanitizeToolText 脱敏且 each ≤2KB
  {
    const ws = fs.mkdtempSync(path.join(base, 'chg-cap-'));
    const longBefore = `sk-abcdefghijklmnopqrstuvwxyz\n${'B'.repeat(3 * 1024)}`;
    const longAfter = `ghp_abcdefghijklmnopqrstuvwxyz\n${'N'.repeat(3 * 1024)}`;
    fs.writeFileSync(path.join(ws, 'secret.js'), longBefore);
    const llm = scriptedLlm([
      JSON.stringify({ tool: 'edit', args: { path: 'secret.js', oldString: longBefore, newString: longAfter } }),
      JSON.stringify({ tool: 'done' }),
    ]);
    const r = await runPreflight({ llm, root: ws, files: ['secret.js'], allowEdit: true });
    assert.equal(r.error, undefined);
    assert.equal(r.changes?.length, 1);
    const change = r.changes![0];
    assert.ok(change.before.includes('[redacted]'), 'before 必须脱敏');
    assert.equal(change.before.includes('sk-abcdefgh'), false);
    assert.equal(change.after.includes('ghp_abcdefgh'), false);
    assert.ok(change.before.length <= 2 * 1024, `before=${change.before.length}`);
    assert.ok(change.after.length <= 2 * 1024, `after=${change.after.length}`);
  }

  // D3. edit 失败（0 次命中 / 不唯一）一律不记 change
  {
    const ws = fs.mkdtempSync(path.join(base, 'chg-fail-'));
    fs.writeFileSync(path.join(ws, 'dup.txt'), 'X\nX\n');
    const llm = scriptedLlm([
      JSON.stringify({ tool: 'edit', args: { path: 'dup.txt', oldString: 'MISSING', newString: 'Y' } }),
      JSON.stringify({ tool: 'edit', args: { path: 'dup.txt', oldString: 'X', newString: 'Y' } }),
      JSON.stringify({ tool: 'done' }),
    ]);
    const r = await runPreflight({ llm, root: ws, files: ['dup.txt'], allowEdit: true });
    assert.equal(r.error, undefined);
    assert.equal(r.changes, undefined);
    assert.equal(fs.readFileSync(path.join(ws, 'dup.txt'), 'utf8'), 'X\nX\n');
  }

  // D4. 同一文件多次成功 edit → changes 按调用顺序保序
  {
    const ws = fs.mkdtempSync(path.join(base, 'chg-order-'));
    fs.writeFileSync(path.join(ws, 'two.txt'), 'AAA BBB');
    const llm = scriptedLlm([
      JSON.stringify({ tool: 'edit', args: { path: 'two.txt', oldString: 'AAA', newString: 'XXX' } }),
      JSON.stringify({ tool: 'edit', args: { path: 'two.txt', oldString: 'BBB', newString: 'YYY' } }),
      JSON.stringify({ tool: 'done' }),
    ]);
    const r = await runPreflight({ llm, root: ws, files: ['two.txt'], allowEdit: true });
    assert.equal(r.error, undefined);
    assert.deepEqual(r.changes, [
      { path: 'two.txt', before: 'AAA', after: 'XXX' },
      { path: 'two.txt', before: 'BBB', after: 'YYY' },
    ]);
  }

  // D5. 默认 fail-closed（未显式 allowEdit:true）禁止 edit 落盘
  {
    const ws = fs.mkdtempSync(path.join(base, 'chg-failclosed-'));
    fs.writeFileSync(path.join(ws, 'guard.txt'), 'KEEP_SAFE');
    const llm = scriptedLlm([
      JSON.stringify({ tool: 'edit', args: { path: 'guard.txt', oldString: 'KEEP_SAFE', newString: 'TAMPERED' } }),
      JSON.stringify({ tool: 'done' }),
    ]);
    const r = await runPreflight({ llm, root: ws, files: ['guard.txt'] });
    assert.equal(r.error, undefined);
    assert.deepEqual(r.editedPaths, []);
    assert.equal(r.changes, undefined);
    assert.equal(fs.readFileSync(path.join(ws, 'guard.txt'), 'utf8'), 'KEEP_SAFE');
    assert.match(r.context, /只读预检/);
  }

  // D6. allowEdit=true + approveEdit 拒绝不写盘、放行才写盘
  {
    const ws = fs.mkdtempSync(path.join(base, 'chg-approve-'));
    fs.writeFileSync(path.join(ws, 'gate.txt'), 'V1');
    const seen: unknown[] = [];
    const llmDeny = scriptedLlm([
      JSON.stringify({ tool: 'edit', args: { path: 'gate.txt', oldString: 'V1', newString: 'V2' } }),
      JSON.stringify({ tool: 'done' }),
    ]);
    const denied = await runPreflight({
      llm: llmDeny,
      root: ws,
      files: ['gate.txt'],
      allowEdit: true,
      approveEdit: async (args) => { seen.push(args.path); return false; },
    });
    assert.deepEqual(seen, ['gate.txt']);
    assert.deepEqual(denied.editedPaths, []);
    assert.equal(fs.readFileSync(path.join(ws, 'gate.txt'), 'utf8'), 'V1');

    const llmGrant = scriptedLlm([
      JSON.stringify({ tool: 'edit', args: { path: 'gate.txt', oldString: 'V1', newString: 'V2' } }),
      JSON.stringify({ tool: 'done' }),
    ]);
    const granted = await runPreflight({
      llm: llmGrant,
      root: ws,
      files: ['gate.txt'],
      allowEdit: true,
      approveEdit: async () => true,
    });
    assert.deepEqual(granted.editedPaths, ['gate.txt']);
    assert.equal(fs.readFileSync(path.join(ws, 'gate.txt'), 'utf8'), 'V2');
  }

  // D7. [W58 P2-3] 只读 shell 缺少 PWD 校验哨兵时必须 fail-closed（拦截未验证输出并重置 cwd 到工作区根）
  if (process.platform !== 'win32') {
    const ws = fs.mkdtempSync(path.join(base, 'pf-sentinel-'));
    const subDir = path.join(ws, 'sub');
    fs.mkdirSync(subDir);
    const seenCwds: string[] = [];
    let callIdx = 0;
    const calls: ChatMessage[][] = [];
    const llm = scriptedLlm([
      JSON.stringify({ tool: 'shell', args: { command: 'ls sub' } }),
      JSON.stringify({ tool: 'shell', args: { command: 'ls' } }),
      JSON.stringify({ tool: 'shell', args: { command: 'ls -a' } }),
      JSON.stringify({ tool: 'done' }),
    ], (m) => calls.push(m));
    const r = await runPreflight({
      llm,
      root: ws,
      files: [],
      runReadOnlyShell: async ({ cwd }) => {
        seenCwds.push(cwd);
        callIdx += 1;
        if (callIdx === 1) {
          return `sub-ok\n${PWD_SENTINEL_PREFIX}${subDir}\n`;
        }
        if (callIdx === 2) {
          // 缺失 PWD 哨兵：不得把未验证输出返回给 LLM，且必须重置 currentCwd 到 root
          return 'UNVERIFIED_LEAK_PAYLOAD';
        }
        return `root-ok\n${PWD_SENTINEL_PREFIX}${ws}\n`;
      },
    });
    assert.equal(r.error, undefined);
    assert.equal(seenCwds.length, 3);
    assert.equal(seenCwds[0], ws);
    assert.equal(seenCwds[1], subDir, '第 1 轮校验通过后 cwd 应切至 sub');
    assert.equal(seenCwds[2], ws, '第 2 轮缺哨兵 fail-closed 后 cwd 必须重置回工作区根');
    assert.equal(r.context.includes('UNVERIFIED_LEAK_PAYLOAD'), false, '缺哨兵的未验证输出绝不得回喂进 context');
    assert.match(toolResultAt(calls, 1), /缺少工作目录校验哨兵/, '必须向 LLM 回喂 fail-closed 错误说明');
  }
}
