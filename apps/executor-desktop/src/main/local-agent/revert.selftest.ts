/**
 * revert 自检：真实临时目录落盘，覆盖严格整文件模式 + 片段模式的安全门禁。
 * 不跑全量编译：单独 tsc 编译本文件与 revert.ts 后 node 执行即可。
 */
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  normalizeForCompare,
  revertChangeFragment,
  revertFile,
  revertFileFromIpc,
  rewindToCheckpointFromIpc,
  type RewindInput,
  type RewindReply,
  type RevertResult,
} from './revert';
import { resolveIpcWorkspaceRootFromSources } from './workspace-root-policy';
import type { LocalSession } from './types';

function read(workspaceRoot: string, rel: string): string {
  return fs.readFileSync(path.join(workspaceRoot, rel), 'utf8');
}

function expectFail(result: RevertResult, reason: string, where: string): void {
  assert.equal(result.ok, false, `${where}: 应失败，实得 ${JSON.stringify(result)}`);
  if (!result.ok) assert.equal(result.reason, reason, `${where}: 错误码不符`);
}

async function ipcTrustSelftest(root: string): Promise<void> {
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'local-revert-untrusted-'));
  try {
    const before = 'const a = 1;\n';
    const after = 'const a = 2;\n';
    fs.writeFileSync(path.join(root, 'ipc-fragment.txt'), after, 'utf8');
    fs.writeFileSync(path.join(outside, 'ipc-fragment.txt'), after, 'utf8');
    const session = (workspaceRoot: string): LocalSession => ({
      id: 'unused', title: '', goal: '', workspaceRoot, status: 'succeeded',
      createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', model: 'local',
      steps: [{
        seq: 1, stepId: 'step-1', kind: 'tool', summary: 'edit', timestamp: '2026-01-01T00:00:00.000Z',
        toolPart: {
          tool: 'local.edit',
          status: 'ok',
          change: { path: 'ipc-fragment.txt', before, after },
        },
      }],
      approvals: [],
    });
    const sessions: Record<string, LocalSession | null> = {
      trusted: session(root),
      forged: session(outside),
    };
    const getSession = async (id: string): Promise<LocalSession | null> => sessions[id] ?? null;
    const trustDeps = {
      getSession,
      getRecentWorkspaces: () => [root],
      getTrustedSessionRoots: () => [root],
    };
    const resolveWorkspaceRoot = (sessionId: string) =>
      resolveIpcWorkspaceRootFromSources({ sessionId }, trustDeps);
    const revertDeps = { resolveWorkspaceRoot, getSession };

    // 伪造 session 的 root 未登记 → 拒，且绝不写域外文件。
    assert.deepEqual(
      await revertFileFromIpc({ sessionId: 'forged', seq: 1 }, revertDeps),
      { ok: false, error: 'invalid_input' },
      '未登记 root 的 session 必须被 revertFile 拒绝',
    );
    assert.equal(read(outside, 'ipc-fragment.txt'), after, '未登记 root 的文件不得被撤销');
    assert.deepEqual(
      await revertFileFromIpc({ sessionId: 'missing', seq: 1 }, revertDeps),
      { ok: false, error: 'invalid_input' },
      '未知 session 必须被拒',
    );
    assert.deepEqual(
      await revertFileFromIpc({ sessionId: 'trusted', seq: 'not-a-seq' }, revertDeps),
      { ok: false, error: 'invalid_input' },
      '非法 seq 必须被拒',
    );
    assert.equal(read(root, 'ipc-fragment.txt'), after, '被拒后合法工作区文件也不变');

    // 合法 session + 已登记 root → 正常回退。
    assert.deepEqual(
      await revertFileFromIpc({ sessionId: 'trusted', seq: 1 }, revertDeps),
      { ok: true },
    );
    assert.equal(read(root, 'ipc-fragment.txt'), before, '合法路径正常撤销');

    // checkpoint 回退：信任闸先于 service 调用；未登记 root 不进入 rewind。
    const rewindCalls: RewindInput[] = [];
    const rewind = async (input: RewindInput): Promise<RewindReply> => {
      rewindCalls.push(input);
      return { ok: true, strategy: 'revert', scope: input.scope, sessionId: input.id, restored: [], restoredCount: 0 };
    };
    const rewindDeps = { resolveWorkspaceRoot, rewind };
    assert.deepEqual(
      await rewindToCheckpointFromIpc({ id: 'forged', targetStepId: 'step-1', scope: 'workspace' }, rewindDeps),
      { ok: false, failed: [{ reason: 'invalid_input' }] },
      '未登记 root 的 session 必须被 rewindToCheckpoint 拒绝',
    );
    assert.equal(rewindCalls.length, 0, '被拒的 rewind 不得进入 service');
    assert.deepEqual(
      await rewindToCheckpointFromIpc({ id: 'trusted', targetStepId: 'step-1', scope: 'workspace' }, rewindDeps),
      { ok: true, strategy: 'revert', scope: 'workspace', sessionId: 'trusted', restored: [], restoredCount: 0 },
      '合法 session 的 rewind 正常进入 service',
    );
    assert.deepEqual(
      rewindCalls,
      [{ id: 'trusted', targetStepId: 'step-1', scope: 'workspace', workspaceRoot: root }],
      '合法 rewind：renderer 只传定位符，root 由主进程可信闸解析后随内部 payload 交给 service 二次校验',
    );
  } finally {
    fs.rmSync(outside, { recursive: true, force: true });
  }
}

async function main(): Promise<void> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'local-revert-selftest-'));
  try {
    // ① 当前 = after → 严格模式成功回滚，内容与 before 逐字相等（含换行）。
    const before = 'line 1\nline 2\n';
    const after = 'line 1\nline 2 edited\n';
    fs.writeFileSync(path.join(root, 'strict.txt'), after, 'utf8');
    assert.deepEqual(
      revertFile({ workspaceRoot: root, path: 'strict.txt', before, after }),
      { ok: true },
      '① 当前=after 应成功回滚',
    );
    assert.equal(read(root, 'strict.txt'), before, '① 回滚内容必须与 before 逐字相等');

    // ① b：CRLF/LF 等价归一化（真实落盘 + 纯函数双验）。
    fs.writeFileSync(path.join(root, 'crlf.txt'), 'a\r\nb\n', 'utf8');
    assert.deepEqual(
      revertFile({ workspaceRoot: root, path: 'crlf.txt', before: 'a\nb\n', after: 'a\r\nb\n' }),
      { ok: true },
      '①b CRLF/LF 等价回滚',
    );
    assert.equal(read(root, 'crlf.txt'), 'a\nb\n', '①b 归一化回滚内容逐字相等');
    assert.equal(normalizeForCompare('a\r\nb'), 'a\nb', '①b CRLF 归一化');
    assert.equal(normalizeForCompare('a\nb'), 'a\nb', '①b LF 不变');

    // ② 当前已被用户改动 → fail-closed，文件不变（严格模式 + 片段模式同口径）。
    fs.writeFileSync(path.join(root, 'user-edit.txt'), 'user tail\n', 'utf8');
    const snapshot = read(root, 'user-edit.txt');
    expectFail(
      revertFile({ workspaceRoot: root, path: 'user-edit.txt', before, after }),
      'changed_since_diff',
      '② 严格模式 fail-closed',
    );
    expectFail(
      revertChangeFragment({ workspaceRoot: root, path: 'user-edit.txt', before: 'old', after }),
      'changed_since_diff',
      '② 片段模式 fail-closed',
    );
    assert.equal(read(root, 'user-edit.txt'), snapshot, '② 失败后文件必须逐字不变');

    // ③ 绝对路径 / ../ 越界（含盘符形态）被拒，且不得写任何文件。
    const outside = path.join(path.dirname(root), 'revert-outside-fixture.txt');
    fs.writeFileSync(outside, after, 'utf8');
    for (const badPath of [
      outside,
      '..' + path.sep + path.basename(outside),
      'sub/../../escape.txt',
      'C:\\Windows\\system32\\drivers\\etc\\hosts',
      '/etc/passwd',
    ]) {
      expectFail(
        revertFile({ workspaceRoot: root, path: badPath, before, after }),
        'path_outside_workspace',
        `③ 越界路径 ${badPath}`,
      );
      expectFail(
        revertChangeFragment({ workspaceRoot: root, path: badPath, before: 'a', after: 'b' }),
        'path_outside_workspace',
        `③ 越界路径(片段) ${badPath}`,
      );
    }
    assert.equal(readOutside(outside), after, '③ 越界路径不得改动域外文件');
    fs.unlinkSync(outside);

    // ③ b：符号链接换根被拒。
    const linkTarget = path.join(path.dirname(root), 'revert-link-target.txt');
    fs.writeFileSync(linkTarget, after, 'utf8');
    fs.symlinkSync(linkTarget, path.join(root, 'link.txt'));
    expectFail(
      revertFile({ workspaceRoot: root, path: 'link.txt', before, after }),
      'path_outside_workspace',
      '③b 符号链接不得跟随',
    );
    assert.equal(fs.readFileSync(linkTarget, 'utf8'), after, '③b 链接目标不得被改动');
    fs.unlinkSync(path.join(root, 'link.txt'));
    fs.unlinkSync(linkTarget);

    // ④ [redacted] / [path] 标记一律拒（展示值非真实原文）。
    for (const marker of ['[redacted]', '[path]', 'sk-[REDACTED]key']) {
      expectFail(
        revertFile({
          workspaceRoot: root,
          path: 'strict.txt',
          before: marker,
          after,
        }),
        'redacted',
        `④ before 标记 ${marker}`,
      );
      expectFail(
        revertChangeFragment({
          workspaceRoot: root,
          path: 'strict.txt',
          before,
          after: marker,
        }),
        'redacted',
        `④ after 标记 ${marker}`,
      );
    }
    assert.equal(read(root, 'strict.txt'), before, '④ 脱敏拒绝后文件不变');

    // ⑤ 片段语义：after 恰好出现 1 次 → 只回退那一处，用户其余编辑保留。
    const fragmentFile = 'fragment.txt';
    fs.writeFileSync(path.join(root, fragmentFile), 'const a = 2;\nconst userNew = 9;\nconst keep = 2;\n', 'utf8');
    assert.deepEqual(
      revertChangeFragment({
        workspaceRoot: root,
        path: fragmentFile,
        before: 'const a = 1;',
        after: 'const a = 2;',
      }),
      { ok: true },
      '⑤ 片段唯一命中应成功',
    );
    assert.equal(
      read(root, fragmentFile),
      'const a = 1;\nconst userNew = 9;\nconst keep = 2;\n',
      '⑤ 片段回滚必须保留用户后续新增行',
    );
    // 该片段已不在文件里 → 再次撤销 fail-closed。
    expectFail(
      revertChangeFragment({
        workspaceRoot: root,
        path: fragmentFile,
        before: 'const a = 1;',
        after: 'const a = 2;',
      }),
      'changed_since_diff',
      '⑤b 片段重复撤销必须 fail-closed',
    );

    // ⑤ c：after 出现 2 次 → 歧义，拒。
    fs.writeFileSync(path.join(root, 'ambiguous.txt'), 'x=2\nx=2\n', 'utf8');
    expectFail(
      revertChangeFragment({ workspaceRoot: root, path: 'ambiguous.txt', before: 'x=1', after: 'x=2' }),
      'changed_since_diff',
      '⑤c 片段多次命中必须拒',
    );
    assert.equal(read(root, 'ambiguous.txt'), 'x=2\nx=2\n', '⑤c 歧义后文件不变');

    // ⑥ 文件不存在 → file_missing；目录 → invalid_input。
    expectFail(
      revertFile({ workspaceRoot: root, path: 'missing.txt', before: 'a', after: 'b' }),
      'file_missing',
      '⑥ 文件不存在',
    );
    fs.mkdirSync(path.join(root, 'adir'));
    expectFail(
      revertFile({ workspaceRoot: root, path: 'adir', before: 'a', after: 'b' }),
      'invalid_input',
      '⑥ 目录不是普通文件',
    );

    // ⑦ R33：revertFile / rewindToCheckpoint 必须先过可信 root 闸。
    await ipcTrustSelftest(root);

    console.log('revert.selftest ok');
    process.exitCode = 0;
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

function readOutside(file: string): string {
  return fs.readFileSync(file, 'utf8');
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
