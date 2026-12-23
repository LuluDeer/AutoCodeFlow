/**
 * R31 自检：用系统默认应用打开工作区文件——正常文件 / 路径穿越 / 绝对路径 /
 * 符号链接 / 可执行后缀 / 目录 / openPath 失败脱敏 / 未知会话。
 * 纯 Node（node:assert + node:fs 临时目录），不依赖 Electron。
 */
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  WORKSPACE_OPEN_BLOCKED_SUFFIXES,
  hasBlockedWorkspaceOpenSuffix,
  normalizeWorkspaceExternalRelPath,
  openWorkspaceFolderFromIpc,
  openWorkspaceFileExternal,
  resolveRevealTarget,
  resolveWorkspaceFolderOpenTarget,
  revealWorkspacePathFromIpc,
  sanitizeOpenExternalFailure,
  type OpenWorkspaceFileExternalDeps,
} from './workspace-open-external';
import { resolveIpcWorkspaceRootFromSources } from './workspace-root-policy';

interface RecordedCalls {
  opened: string[];
  logs: string[];
}

interface Ctx {
  base: string;
  ws: string;
  note: string;
  guide: string;
  noext: string;
  blockedNames: string[];
}

function makeDeps(
  ws: string,
  calls: RecordedCalls,
  overrides: Partial<OpenWorkspaceFileExternalDeps> = {},
): OpenWorkspaceFileExternalDeps {
  return {
    resolveWorkspaceRoot: async (sessionId: string) => {
      if (sessionId !== 'sess-1') throw new Error('invalid session');
      return ws;
    },
    openPath: async (absPath: string) => {
      calls.opened.push(absPath);
      return '';
    },
    log: (message: string) => {
      calls.logs.push(message);
    },
    ...overrides,
  };
}

function testSuffixHelpers(): void {
  const required = [
    '.exe', '.bat', '.cmd', '.com', '.lnk', '.msi', '.app', '.dmg', '.scr',
    '.ps1', '.sh', '.command', '.appimage', '.deb', '.rpm',
    '.appref-ms', '.scf', '.inf', '.tool', '.terminal', '.action', '.osa', '.scptd', '.jnlp', '.tcsh',
  ];
  for (const suffix of required) {
    assert.ok(WORKSPACE_OPEN_BLOCKED_SUFFIXES.includes(suffix), `黑名单包含 ${suffix}`);
    assert.equal(hasBlockedWorkspaceOpenSuffix(`/tmp/file${suffix}`), true, `拒绝 ${suffix}`);
    assert.equal(hasBlockedWorkspaceOpenSuffix(`/tmp/FILE${suffix.toUpperCase()}`), true, `大小写不敏感 ${suffix}`);
  }
  for (const suffix of ['.txt', '.md', '.ts', '.tsx', '.json', '.png', '.pdf']) {
    assert.equal(hasBlockedWorkspaceOpenSuffix(`/tmp/file${suffix}`), false, `源码/文档可开 ${suffix}`);
  }
  assert.equal(hasBlockedWorkspaceOpenSuffix('/tmp/README'), false, '无扩展名不命中后缀闸');
  assert.equal(hasBlockedWorkspaceOpenSuffix('/tmp/evil.exe.'), true, 'Windows 尾随点仍按 .exe');
  assert.equal(hasBlockedWorkspaceOpenSuffix('/tmp/evil.exe '), true, 'Windows 尾随空格仍按 .exe');
  assert.equal(normalizeWorkspaceExternalRelPath(' docs\\guide.md '), 'docs/guide.md', '反斜杠归一');
}

// ② 正常文本文件：openPath 收到 realpath 后的绝对路径。
async function testNormalOpen(ctx: Ctx): Promise<void> {
  const { ws, note, guide, noext } = ctx;
  const calls: RecordedCalls = { opened: [], logs: [] };
  const res = await openWorkspaceFileExternal(
    { sessionId: 'sess-1', relPath: 'note.txt' },
    makeDeps(ws, calls),
  );
  assert.deepEqual(res, { opened: true });
  assert.equal(calls.opened.length, 1, 'openPath 恰好调用一次');
  assert.equal(path.isAbsolute(calls.opened[0]), true, 'openPath 收到绝对路径');
  assert.equal(calls.opened[0], fs.realpathSync(note), 'openPath 收到真实路径而非 renderer 原始串');

  const nested = await openWorkspaceFileExternal(
    { sessionId: 'sess-1', relPath: 'docs\\guide.md' },
    makeDeps(ws, calls),
  );
  assert.deepEqual(nested, { opened: true }, '反斜杠相对路径可开');
  assert.equal(calls.opened[1], fs.realpathSync(guide));

  const plain = await openWorkspaceFileExternal(
    { sessionId: 'sess-1', relPath: 'noext' },
    makeDeps(ws, calls),
  );
  assert.deepEqual(plain, { opened: true }, '无扩展名普通文件可开');
  assert.equal(calls.opened[2], fs.realpathSync(noext));

  const viaPath = await openWorkspaceFileExternal(
    { sessionId: 'sess-1', path: 'note.txt' },
    makeDeps(ws, calls),
  );
  assert.deepEqual(viaPath, { opened: true }, 'path 别名与 reveal 同口径');
}

// ③ 越界 / 绝对路径 / 非法形状：全部拒绝且零 openPath 调用。
async function testPathRejections(ctx: Ctx): Promise<void> {
  const { ws, note } = ctx;
  const badRelPaths: unknown[] = [
    '../outside/secret.txt',
    '..\\outside\\secret.txt',
    'docs/../../outside/secret.txt',
    '/etc/passwd',
    note, // 工作区内文件的绝对路径也不行
    'C:\\Windows\\win.ini',
    'C:/Windows/win.ini',
    'note.txt:evil.exe',
    'C:foo',
    'docs/a:b.txt',
    'docs/../note.txt',
    './note.txt',
    '.env',
    'docs/.hidden',
    '',
    '   ',
    'a\u0000b',
    'a\nb',
    42,
    null,
    undefined,
  ];
  for (const relPath of badRelPaths) {
    const calls: RecordedCalls = { opened: [], logs: [] };
    const res = await openWorkspaceFileExternal(
      { sessionId: 'sess-1', relPath },
      makeDeps(ws, calls),
    );
    assert.deepEqual(
      res,
      { opened: false, error: 'invalid_relative_path' },
      `必须拒绝 relPath=${JSON.stringify(relPath)}`,
    );
    assert.equal(calls.opened.length, 0, `拒绝时不调用 openPath: ${JSON.stringify(relPath)}`);
  }
}

// ④ 符号链接（文件 / 目录 / 工作区内软链）→ 拒绝且不调用 openPath。
async function testSymlinks(ctx: Ctx): Promise<void> {
  for (const relPath of ['escape-file.txt', 'escape-dir/secret.txt', 'inside-link.txt']) {
    const calls: RecordedCalls = { opened: [], logs: [] };
    const res = await openWorkspaceFileExternal(
      { sessionId: 'sess-1', relPath },
      makeDeps(ctx.ws, calls),
    );
    assert.deepEqual(res, { opened: false, error: 'symlink_not_allowed' }, `符号链接拒绝: ${relPath}`);
    assert.equal(calls.opened.length, 0, `符号链接不调用 openPath: ${relPath}`);
  }
}

// ⑤ 可执行/脚本后缀 → 拒绝且不调用 openPath。
async function testExecutableSuffixes(ctx: Ctx): Promise<void> {
  for (const name of ctx.blockedNames) {
    const calls: RecordedCalls = { opened: [], logs: [] };
    const res = await openWorkspaceFileExternal(
      { sessionId: 'sess-1', relPath: name },
      makeDeps(ctx.ws, calls),
    );
    assert.deepEqual(res, { opened: false, error: 'executable_not_allowed' }, `可执行后缀拒绝: ${name}`);
    assert.equal(calls.opened.length, 0, `可执行后缀不调用 openPath: ${name}`);
  }
}

// ⑤b 无后缀但带 POSIX exec 位（含 .app bundle 内可执行文件）→ 拒绝。
async function testExecutableBits(ctx: Ctx): Promise<void> {
  if (process.platform === 'win32') return;
  for (const relPath of ['runme', 'Bundle.app/Contents/MacOS/tool']) {
    const calls: RecordedCalls = { opened: [], logs: [] };
    const res = await openWorkspaceFileExternal(
      { sessionId: 'sess-1', relPath },
      makeDeps(ctx.ws, calls),
    );
    assert.deepEqual(res, { opened: false, error: 'executable_not_allowed' }, `exec 位拒绝: ${relPath}`);
    assert.equal(calls.opened.length, 0, `exec 位不调用 openPath: ${relPath}`);
  }
}

// ⑥ 目录 / .app bundle 目录 / 缺失文件 / 坏工作区。
async function testDirectoriesAndWorkspace(ctx: Ctx): Promise<void> {
  const { base, ws } = ctx;
  const calls: RecordedCalls = { opened: [], logs: [] };
  const dir = await openWorkspaceFileExternal(
    { sessionId: 'sess-1', relPath: 'docs' },
    makeDeps(ws, calls),
  );
  assert.deepEqual(dir, { opened: false, error: 'directory_not_allowed' }, '普通目录拒绝');
  const bundle = await openWorkspaceFileExternal(
    { sessionId: 'sess-1', relPath: 'Bundle.app' },
    makeDeps(ws, calls),
  );
  assert.deepEqual(bundle, { opened: false, error: 'directory_not_allowed' }, '.app bundle 目录拒绝');
  assert.equal(calls.opened.length, 0, '目录不调用 openPath');

  const missing = await openWorkspaceFileExternal(
    { sessionId: 'sess-1', relPath: 'missing.txt' },
    makeDeps(ws, calls),
  );
  assert.deepEqual(missing, { opened: false, error: 'file_not_found' }, '缺失文件拒绝');

  const missingWs = await openWorkspaceFileExternal(
    { sessionId: 'sess-1', relPath: 'note.txt' },
    makeDeps(ws, calls, { resolveWorkspaceRoot: async () => path.join(base, 'no-such-workspace') }),
  );
  assert.deepEqual(missingWs, { opened: false, error: 'workspace_missing' }, '工作区不存在拒绝');

  const relWs = await openWorkspaceFileExternal(
    { sessionId: 'sess-1', relPath: 'note.txt' },
    makeDeps(ws, calls, { resolveWorkspaceRoot: async () => 'relative/workspace' }),
  );
  assert.deepEqual(relWs, { opened: false, error: 'invalid_workspace' }, '非绝对工作区拒绝');

  const rootWs = await openWorkspaceFileExternal(
    { sessionId: 'sess-1', relPath: 'note.txt' },
    makeDeps(ws, calls, { resolveWorkspaceRoot: async () => '/' }),
  );
  assert.deepEqual(rootWs, { opened: false, error: 'invalid_workspace' }, '系统根目录拒绝');
  assert.equal(calls.opened.length, 0, '所有拒绝分支都不调用 openPath');
}

// ⑦ openPath 返回错误 / 抛异常 → 稳定 open_failed，文本脱敏不含绝对路径。
async function testOpenFailureSanitization(ctx: Ctx): Promise<void> {
  const { ws, note } = ctx;
  const calls: RecordedCalls = { opened: [], logs: [] };
  const rawFailure = `Failed to open ${note}: EACCES\nresidual /Users/someone/private.txt`;
  const res = await openWorkspaceFileExternal(
    { sessionId: 'sess-1', relPath: 'note.txt' },
    makeDeps(ws, calls, {
      openPath: async (absPath: string) => {
        calls.opened.push(absPath);
        return rawFailure;
      },
    }),
  );
  assert.deepEqual(res, { opened: false, error: 'open_failed' }, 'openPath 失败回稳定错误码');
  assert.equal(calls.opened.length, 1, 'openPath 已尝试调用一次');
  const allLogs = calls.logs.join('\n');
  assert.equal(res.opened, false, 'openPath 失败必须 opened:false');
  if (!res.opened) {
    for (const secret of [ws, note, '/Users/someone/private.txt']) {
      assert.equal(allLogs.includes(secret), false, `日志不得含绝对路径: ${secret}`);
      assert.equal(res.error.includes(secret), false, `返回错误不得含绝对路径: ${secret}`);
    }
  }
  assert.equal(allLogs.includes('EACCES'), true, '日志保留脱敏后的原因');
  assert.equal(/[\r\n]/.test(allLogs), false, '控制字符已压平');

  const throwCalls: RecordedCalls = { opened: [], logs: [] };
  const thrown = await openWorkspaceFileExternal(
    { sessionId: 'sess-1', relPath: 'note.txt' },
    makeDeps(ws, throwCalls, {
      openPath: async () => {
        throw new Error(`boom ${note}`);
      },
    }),
  );
  assert.deepEqual(thrown, { opened: false, error: 'open_failed' }, 'openPath 抛异常也归一');
  assert.equal(throwCalls.logs.join('\n').includes(ws), false, '异常日志不含绝对路径');

  for (const bad of [undefined, null, '   ', {}]) {
    const oddCalls: RecordedCalls = { opened: [], logs: [] };
    const odd = await openWorkspaceFileExternal(
      { sessionId: 'sess-1', relPath: 'note.txt' },
      makeDeps(ws, oddCalls, {
        openPath: async (absPath: string) => {
          oddCalls.opened.push(absPath);
          return bad as unknown as string;
        },
      }),
    );
    assert.deepEqual(odd, { opened: false, error: 'open_failed' }, `非空串返回一律 fail-closed: ${String(bad)}`);
    assert.equal(oddCalls.opened.length, 1);
  }

  const sanitized = sanitizeOpenExternalFailure('denied: C:\\Users\\me\\secret.txt and /var/tmp/x', []);
  assert.equal(sanitized.includes('secret.txt'), false, 'Windows 绝对路径被抹掉');
  assert.equal(sanitized.includes('/var/tmp'), false, 'POSIX 绝对路径被抹掉');
}

// ⑧ 未知 session / 畸形入参 → 失败且不调用 openPath。
async function testInvalidInputs(ctx: Ctx): Promise<void> {
  const { ws } = ctx;
  const calls: RecordedCalls = { opened: [], logs: [] };
  const unknown = await openWorkspaceFileExternal(
    { sessionId: 'missing-session', relPath: 'note.txt' },
    makeDeps(ws, calls),
  );
  assert.deepEqual(unknown, { opened: false, error: 'invalid_session' }, '未知 session 拒绝');

  for (const input of [null, undefined, 'x', 42, []]) {
    const res = await openWorkspaceFileExternal(input, makeDeps(ws, calls));
    assert.deepEqual(res, { opened: false, error: 'invalid_input' }, `畸形入参拒绝: ${String(input)}`);
  }
  const noSession = await openWorkspaceFileExternal({ relPath: 'note.txt' }, makeDeps(ws, calls));
  assert.deepEqual(noSession, { opened: false, error: 'invalid_session' });
  const noRel = await openWorkspaceFileExternal({ sessionId: 'sess-1' }, makeDeps(ws, calls));
  assert.deepEqual(noRel, { opened: false, error: 'invalid_relative_path' });
  assert.equal(calls.opened.length, 0, '未知会话/畸形入参不调用 openPath');
}

// ⑨ 工作区根自身是符号链接：仍以 realpath 绝对路径交给 openPath。
async function testSymlinkWorkspaceRoot(ctx: Ctx): Promise<void> {
  const { base, ws, note } = ctx;
  const wsLink = path.join(base, 'workspace-link');
  fs.symlinkSync(ws, wsLink, process.platform === 'win32' ? 'junction' : undefined);
  const calls: RecordedCalls = { opened: [], logs: [] };
  const res = await openWorkspaceFileExternal(
    { sessionId: 'sess-1', relPath: 'note.txt' },
    makeDeps(wsLink, calls),
  );
  assert.deepEqual(res, { opened: true }, '工作区根软链可正常打开内部普通文件');
  assert.equal(calls.opened[0], fs.realpathSync(note), '交给 openPath 的是 realpath 绝对路径');
}

// ⑩ R33：reveal / openWorkspaceFolder 主进程真源——可信 root 闸、安全 reveal、目录后缀闸。
async function testRevealAndFolderTrust(ctx: Ctx): Promise<void> {
  const { base, ws, note } = ctx;
  const forgedRoot = path.join(base, 'outside');
  const bundleRoot = path.join(ws, 'Bundle.app');
  const sessions: Record<string, { workspaceRoot: string } | null> = {
    'sess-1': { workspaceRoot: ws },
    forged: { workspaceRoot: forgedRoot },
    'bundle-sess': { workspaceRoot: bundleRoot },
  };
  const trustDeps = {
    getSession: async (id: string) => sessions[id] ?? null,
    getRecentWorkspaces: () => [ws],
    getTrustedSessionRoots: () => [ws],
  };
  const resolveWorkspaceRoot = (sessionId: string) =>
    resolveIpcWorkspaceRootFromSources({ sessionId }, trustDeps);

  const revealed: string[] = [];
  const revealDeps = {
    resolveWorkspaceRoot,
    revealItem: (target: string) => { revealed.push(target); },
    log: () => undefined,
  };
  // 未登记 root 的 session / 不存在的 session 一律拒绝，零 reveal 调用。
  assert.deepEqual(
    await revealWorkspacePathFromIpc({ sessionId: 'forged', relPath: 'note.txt' }, revealDeps),
    { ok: false, error: 'invalid_session' },
    '未登记 root 的 session 必须被 reveal 拒绝',
  );
  assert.deepEqual(
    await revealWorkspacePathFromIpc({ sessionId: 'missing', relPath: 'note.txt' }, revealDeps),
    { ok: false, error: 'invalid_session' },
    '伪造 session id 必须被 reveal 拒绝',
  );
  assert.equal(revealed.length, 0, '被拒时不得调用 reveal');

  // 合法路径：revealItem 收到目标文件本身（showItemInFolder 语义），不是所在目录。
  assert.deepEqual(
    await revealWorkspacePathFromIpc({ sessionId: 'sess-1', relPath: 'note.txt' }, revealDeps),
    { ok: true },
  );
  assert.deepEqual(revealed, [note], 'revealItem 收到目标文件而非目录');
  for (const [rel, code] of [
    ['../outside/secret.txt', 'invalid_relative_path'],
    ['escape-file.txt', 'symlink_not_allowed'],
    ['missing.txt', 'file_not_found'],
  ] as const) {
    assert.deepEqual(
      await revealWorkspacePathFromIpc({ sessionId: 'sess-1', relPath: rel }, revealDeps),
      { ok: false, error: code },
      `reveal 拒绝 ${rel} → ${code}`,
    );
  }
  assert.equal(revealed.length, 1, '拒绝分支不得再调用 reveal');

  // `.app` 包内目标：showItemInFolder 收到目标本身，不会出现会被 openPath 启动的 .app 目录。
  assert.deepEqual(
    await revealWorkspacePathFromIpc({ sessionId: 'sess-1', relPath: 'Bundle.app/Contents' }, revealDeps),
    { ok: true },
  );
  assert.equal(revealed[revealed.length - 1], path.join(bundleRoot, 'Contents'),
    'reveal 目标为 Contents，而不是 Bundle.app 包本身');
  assert.notEqual(revealed[revealed.length - 1], bundleRoot, '.app 包本身不得被 reveal');
  assert.deepEqual(resolveRevealTarget(ws, 'Bundle.app/Contents'), {
    ok: true,
    target: path.join(bundleRoot, 'Contents'),
    dir: bundleRoot,
  });

  // openWorkspaceFolder：可信普通目录 → openPath 收到 realpath 目录。
  const opened: string[] = [];
  const folderDeps = {
    resolveWorkspaceRoot: (rawRoot: string) =>
      resolveIpcWorkspaceRootFromSources({ workspaceRoot: rawRoot }, trustDeps),
    openPath: async (absPath: string) => { opened.push(absPath); return ''; },
    log: () => undefined,
  };
  assert.deepEqual(await openWorkspaceFolderFromIpc({ workspaceRoot: ws }, folderDeps), { ok: true });
  assert.deepEqual(opened, [fs.realpathSync(ws)], 'openWorkspaceFolder 打开 realpath 目录');

  // 未登记 root 被拒；即使脏登记把 .app 目录列进可信表，目录后缀闸仍拒绝。
  assert.deepEqual(
    await openWorkspaceFolderFromIpc({ workspaceRoot: forgedRoot }, folderDeps),
    { ok: false, error: 'invalid_workspace' },
    '未登记 root 必须被 openWorkspaceFolder 拒绝',
  );
  const bundleFolderDeps = {
    ...folderDeps,
    resolveWorkspaceRoot: (rawRoot: string) => resolveIpcWorkspaceRootFromSources(
      { workspaceRoot: rawRoot },
      { ...trustDeps, getTrustedSessionRoots: () => [ws, bundleRoot] },
    ),
  };
  assert.deepEqual(
    await openWorkspaceFolderFromIpc({ workspaceRoot: bundleRoot }, bundleFolderDeps),
    { ok: false, error: 'executable_not_allowed' },
    '.app 包目录即使可信也不得交给 shell.openPath',
  );
  assert.equal(opened.length, 1, '被拒分支不得调用 openPath');
  assert.equal(resolveWorkspaceFolderOpenTarget(bundleRoot).ok, false);
  assert.equal(resolveWorkspaceFolderOpenTarget(ws).ok, true);

  const failDeps = { ...folderDeps, openPath: async () => 'denied' };
  assert.deepEqual(
    await openWorkspaceFolderFromIpc({ workspaceRoot: ws }, failDeps),
    { ok: false, error: 'open_failed' },
    'openPath 失败沿用稳定 open_failed',
  );
}

async function main(): Promise<void> {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'workspace-open-external-selftest-'));
  try {
    const ws = path.join(base, 'workspace');
    const outsideDir = path.join(base, 'outside');
    fs.mkdirSync(path.join(ws, 'docs'), { recursive: true });
    fs.mkdirSync(outsideDir, { recursive: true });
    const note = path.join(ws, 'note.txt');
    const guide = path.join(ws, 'docs', 'guide.md');
    const noext = path.join(ws, 'noext');
    const outsideFile = path.join(outsideDir, 'secret.txt');
    fs.writeFileSync(note, 'hello\n');
    fs.writeFileSync(guide, '# guide\n');
    fs.writeFileSync(noext, 'plain\n');
    fs.writeFileSync(outsideFile, 'secret\n');

    // 符号链接逃逸（文件 / 目录）与「指向工作区内的符号链接」——后者同样按
    // revealWorkspacePath 的口径拒绝（不是只拦逃逸）。
    fs.symlinkSync(outsideFile, path.join(ws, 'escape-file.txt'), process.platform === 'win32' ? 'file' : undefined);
    fs.symlinkSync(outsideDir, path.join(ws, 'escape-dir'), process.platform === 'win32' ? 'junction' : undefined);
    fs.symlinkSync(note, path.join(ws, 'inside-link.txt'), process.platform === 'win32' ? 'file' : undefined);

    // 可执行/脚本后缀 fixture（普通文件）；以及 macOS 上是目录的 .app bundle。
    const blockedNames = [
      'run.sh', 'tool.exe', 'Fake.app', 'installer.dmg', 'setup.ps1',
      'launch.command', 'package.deb', 'package.rpm', 'Tool.AppImage', 'upper.EXE',
    ];
    for (const name of blockedNames) fs.writeFileSync(path.join(ws, name), 'payload\n');
    fs.mkdirSync(path.join(ws, 'Bundle.app'), { recursive: true });
    fs.mkdirSync(path.join(ws, 'Bundle.app', 'Contents', 'MacOS'), { recursive: true });
    fs.writeFileSync(path.join(ws, 'Bundle.app', 'Contents', 'MacOS', 'tool'), 'payload\n');
    fs.writeFileSync(path.join(ws, 'runme'), 'payload\n');
    if (process.platform !== 'win32') {
      fs.chmodSync(path.join(ws, 'runme'), 0o755);
      fs.chmodSync(path.join(ws, 'Bundle.app', 'Contents', 'MacOS', 'tool'), 0o755);
    }

    const ctx: Ctx = { base, ws, note, guide, noext, blockedNames };
    testSuffixHelpers();
    await testNormalOpen(ctx);
    await testPathRejections(ctx);
    await testSymlinks(ctx);
    await testExecutableSuffixes(ctx);
    await testExecutableBits(ctx);
    await testDirectoriesAndWorkspace(ctx);
    await testOpenFailureSanitization(ctx);
    await testInvalidInputs(ctx);
    await testSymlinkWorkspaceRoot(ctx);
    await testRevealAndFolderTrust(ctx);
    console.log('local-agent/workspace-open-external selftest ok (11 groups)');
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
