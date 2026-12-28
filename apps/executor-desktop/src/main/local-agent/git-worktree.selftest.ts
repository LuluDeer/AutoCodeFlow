/**
 * R31 Git worktree 主进程自检。
 *
 * 覆盖：
 *  - validateWorktreeName 正反例（slug / .. / 分隔符 / 保留名 / 长度）
 *  - worktreeDirFor containment（词法 + 真实临时目录 + .worktrees/叶子符号链接逃逸）
 *  - parseWorktreePorcelain（含 bare / detached / locked / prunable / 外部路径脱敏）
 *  - 输入白名单（name/path/branch/多余字段/自报 root）
 *  - 注入 runGit 断言 create/remove 的 argv、cwd、timeout；越界 name/path 零 git 调用
 *  - 真实临时 git 仓库（git init + commit）跑 list/create/remove，断言真实目录与分支
 *  - 错误脱敏截断 ≤500（root → <workspace>、凭据/token 抹除）、超时 / ENOENT
 *  - 审计失败不回滚已成功的 git 操作；写开关只拦 create/remove
 *
 * 不触碰本仓；所有 git 操作都在 os.tmpdir() 下的一次性仓库里。
 */
import * as assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { GitWriteError } from './git-write';
import {
  buildGitWorktreeAuditStep,
  defaultGitWorktreeRunGit,
  GIT_WORKTREE_DIR,
  GIT_WORKTREE_TIMEOUT_MS,
  gitWorktreeFromIpc,
  parseGitWorktreeRequest,
  parseWorktreePorcelain,
  validateWorktreeName,
  worktreeDirFor,
  worktreeNameFromPath,
  type GitWorktreeAudit,
  type GitWorktreeDeps,
  type GitWorktreeRunGit,
  type GitWorktreeRunOptions,
} from './git-worktree';

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

async function expectReject(
  label: string,
  run: () => Promise<unknown>,
  pattern?: RegExp,
): Promise<Error> {
  let caught: unknown;
  try {
    await run();
  } catch (error) {
    caught = error;
  }
  assert.ok(caught instanceof Error, `${label}：必须拒绝`);
  assert.ok(caught instanceof GitWriteError, `${label}：必须是 GitWriteError（ipc 层按 clientMessage 回传）`);
  assert.ok(caught.message.length > 0, `${label}：错误必须可读`);
  assert.ok(caught.message.length <= 500, `${label}：错误必须 ≤500 字，实为 ${caught.message.length}`);
  if (pattern) assert.match(caught.message, pattern, `${label}：${caught.message}`);
  return caught;
}

function expectThrow(label: string, run: () => unknown, pattern?: RegExp): void {
  let caught: unknown;
  try {
    run();
  } catch (error) {
    caught = error;
  }
  assert.ok(caught instanceof Error, `${label}：必须抛错`);
  assert.ok(caught instanceof GitWriteError, `${label}：必须是 GitWriteError`);
  assert.ok(caught.message.length > 0 && caught.message.length <= 500, `${label}：错误必须可读且 ≤500 字`);
  if (pattern) assert.match(caught.message, pattern, `${label}：${caught.message}`);
}

// ── ① validateWorktreeName ─────────────────────────────────────────────────

function testValidateWorktreeName(): void {
  for (const [raw, expected] of [
    ['feat-x', 'feat-x'],
    ['  r31_wt.v2  ', 'r31_wt.v2'],
    ['A1', 'A1'],
    ['a', 'a'],
    ['console', 'console'],
    ['com10', 'com10'],
    ['x'.repeat(64), 'x'.repeat(64)],
  ] as const) {
    assert.equal(validateWorktreeName(raw), expected, `合法名称应规范化：${JSON.stringify(raw)}`);
  }
  for (const bad of [
    '', '   ', 42, null, undefined, {}, [],
    'x'.repeat(65),
    '..', 'a..b', '.hidden', 'trail.', '-lead', 'trail-', 'a b', 'a:b', 'a*b', 'a\u0000b',
    'a/b', 'a\\b', '../evil', 'a/../b', 'refs/heads/x',
    'con', 'CON', 'prn', 'aux', 'nul', 'com1', 'COM9', 'lpt1', 'lpt9', 'con.txt', 'aux.worktree',
  ]) {
    expectThrow(
      `非法 worktree 名称 ${JSON.stringify(bad)}`,
      () => validateWorktreeName(bad),
      /worktree 名称/,
    );
  }
  // slug 白名单外但并非保留名的近似词必须仍可用
  assert.equal(validateWorktreeName('con-sole'), 'con-sole');
  assert.equal(validateWorktreeName('nullify'), 'nullify');
}

// ── ② worktreeDirFor containment ───────────────────────────────────────────

function testWorktreeDirFor(base: string): void {
  const repo = path.join(base, 'dir-repo');
  const outside = path.join(base, 'dir-outside');
  fs.mkdirSync(repo, { recursive: true });
  fs.mkdirSync(outside, { recursive: true });

  const dir = worktreeDirFor(repo, 'feat-x');
  assert.equal(dir, path.join(repo, '.worktrees', 'feat-x'));
  assert.equal(worktreeDirFor(`${repo}${path.sep}`, 'feat-x'), dir, '尾斜杠应归一化');
  assert.equal(path.dirname(dir), path.join(repo, '.worktrees'));
  assert.equal(path.relative(path.resolve(repo), dir).startsWith('..'), false, '结果必须在工作区内');
  assert.equal(path.isAbsolute(dir), true);

  for (const badRoot of ['', '   ', 'relative/repo', '/', 42 as unknown as string]) {
    expectThrow(`非法 workspaceRoot ${JSON.stringify(badRoot)}`, () => worktreeDirFor(badRoot, 'x'), /无效的工作区/);
  }
  expectThrow('不存在的 workspaceRoot', () => worktreeDirFor(path.join(base, 'no-such-dir'), 'x'), /工作区不可用/);
  const fileRoot = path.join(base, 'dir-file-root');
  fs.writeFileSync(fileRoot, 'x', 'utf8');
  expectThrow('workspaceRoot 是文件', () => worktreeDirFor(fileRoot, 'x'), /工作区不可用/);
  for (const badName of ['../evil', 'a/b', 'a\\b', '..', '', 'con']) {
    expectThrow(`非法名称 ${JSON.stringify(badName)}`, () => worktreeDirFor(repo, badName), /worktree 名称/);
  }

  // .worktrees 是符号链接 → 拒绝
  const linkRepo = path.join(base, 'dir-link-repo');
  fs.mkdirSync(linkRepo, { recursive: true });
  fs.symlinkSync(outside, path.join(linkRepo, '.worktrees'), 'dir');
  expectThrow('`.worktrees` 符号链接逃逸', () => worktreeDirFor(linkRepo, 'x'), /worktree 根目录不可用/);

  // .worktrees 是普通文件 → 拒绝
  const fileRepo = path.join(base, 'dir-file-repo');
  fs.mkdirSync(fileRepo, { recursive: true });
  fs.writeFileSync(path.join(fileRepo, '.worktrees'), 'not a dir', 'utf8');
  expectThrow('`.worktrees` 是文件', () => worktreeDirFor(fileRepo, 'x'), /worktree 根目录不可用/);

  // 叶子目录是符号链接 → 拒绝
  const leafRepo = path.join(base, 'dir-leaf-repo');
  fs.mkdirSync(path.join(leafRepo, '.worktrees'), { recursive: true });
  fs.symlinkSync(outside, path.join(leafRepo, '.worktrees', 'x'), 'dir');
  // Windows 上无开发者模式时 symlinkSync(...,'dir') 可能落成 junction，
  // lstat 不报 symbolicLink 而由 realpathSync.native 的 containment 检查拦下，
  // 故 Windows 接受两种拒绝文案；POSIX 仍严格期望「worktree 目录不可用」。
  expectThrow(
    '叶子符号链接逃逸',
    () => worktreeDirFor(leafRepo, 'x'),
    process.platform === 'win32' ? /worktree 目录不可用|worktree 目录越界/ : /worktree 目录不可用/,
  );

  // 正常已存在的 .worktrees + 叶子目录 → 返回同一路径
  const okRepo = path.join(base, 'dir-ok-repo');
  fs.mkdirSync(path.join(okRepo, '.worktrees', 'ok-x'), { recursive: true });
  assert.equal(worktreeDirFor(okRepo, 'ok-x'), path.join(okRepo, '.worktrees', 'ok-x'));
}

// ── ③ parseWorktreePorcelain（含 bare/detached）────────────────────────────

function testParsePorcelain(): void {
  const ws = '/tmp/acf-worktree-selftest/ws';
  const sha = (c: string): string => c.repeat(40);
  const raw = [
    `worktree ${ws}`,
    `HEAD ${sha('a')}`,
    'branch refs/heads/main',
    '',
    `worktree ${ws}/.worktrees/feat-x`,
    `HEAD ${sha('b')}`,
    'branch refs/heads/feature/x',
    '',
    'worktree /tmp/acf-worktree-selftest/bare.git',
    `HEAD ${sha('c')}`,
    'bare',
    '',
    `worktree ${ws}/.worktrees/det-x`,
    `HEAD ${sha('d')}`,
    'detached',
    '',
    `worktree ${ws}/.worktrees/locked-x`,
    `HEAD ${sha('e')}`,
    'branch refs/heads/locked',
    'locked reason here',
    'prunable gitdir file points to non-existent location',
    '',
    'worktree /tmp/acf-worktree-selftest/outside-wt',
    `HEAD ${sha('f')}`,
    'branch refs/heads/other',
    '',
  ].join('\r\n');

  const entries = parseWorktreePorcelain(raw, ws);
  assert.equal(entries.length, 6);
  assert.deepEqual(entries[0], { path: '<workspace>', branch: 'main', head: sha('a'), bare: false, detached: false });
  assert.deepEqual(entries[1], { path: '.worktrees/feat-x', branch: 'feature/x', head: sha('b'), bare: false, detached: false });
  assert.deepEqual(entries[2], { path: '<path>', branch: '', head: sha('c'), bare: true, detached: false });
  assert.deepEqual(entries[3], { path: '.worktrees/det-x', branch: '', head: sha('d'), bare: false, detached: true });
  assert.deepEqual(entries[4], { path: '.worktrees/locked-x', branch: 'locked', head: sha('e'), bare: false, detached: false });
  assert.deepEqual(entries[5], { path: '<path>', branch: 'other', head: sha('f'), bare: false, detached: false });
  const joined = JSON.stringify(entries);
  assert.equal(joined.includes('/tmp/acf-worktree-selftest'), false, '列表路径不得泄漏绝对路径');
  assert.equal(joined.includes(ws), false);

  // 不传 root 时保留原始路径（remove 命中校验内部用）
  const rawEntries = parseWorktreePorcelain(raw);
  assert.equal(rawEntries[0]?.path, ws);
  assert.equal(rawEntries[2]?.path, '/tmp/acf-worktree-selftest/bare.git');

  // 空输出 / 无 worktree 行的垃圾输入 / 非字符串 → 空数组
  assert.deepEqual(parseWorktreePorcelain('', ws), []);
  assert.deepEqual(parseWorktreePorcelain('HEAD abc\nbranch refs/heads/x\n', ws), []);
  assert.deepEqual(parseWorktreePorcelain(null, ws), []);
  // bare 无 HEAD 行 + 非法 HEAD 值
  const edge = parseWorktreePorcelain('worktree /x\nbare\n\nworktree /x/y\nHEAD not-a-sha\nbranch refs/heads/z\n', ws);
  assert.deepEqual(edge[0], { path: '<path>', branch: '', head: '', bare: true, detached: false });
  assert.deepEqual(edge[1], { path: '<path>', branch: 'z', head: '', bare: false, detached: false });
}

// ── ④ 输入白名单 parseGitWorktreeRequest ───────────────────────────────────

function testParseRequest(): void {
  assert.deepEqual(parseGitWorktreeRequest({ sessionId: '  s1  ', action: 'list' }), { sessionId: 's1', action: 'list' });
  assert.deepEqual(
    parseGitWorktreeRequest({ sessionId: 's', action: 'create', name: ' feat-x ', branch: ' feature/x ' }),
    { sessionId: 's', action: 'create', name: 'feat-x', branch: 'feature/x', path: '.worktrees/feat-x' },
  );
  assert.deepEqual(
    parseGitWorktreeRequest({ sessionId: 's', action: 'remove', name: 'feat-x' }),
    { sessionId: 's', action: 'remove', name: 'feat-x', path: '.worktrees/feat-x' },
  );
  assert.deepEqual(
    parseGitWorktreeRequest({ sessionId: 's', action: 'remove', path: '.worktrees/feat-x' }),
    { sessionId: 's', action: 'remove', name: 'feat-x', path: '.worktrees/feat-x' },
  );
  assert.deepEqual(
    parseGitWorktreeRequest({ sessionId: 's', action: 'remove', name: 'feat-x', path: '.worktrees/feat-x' }),
    { sessionId: 's', action: 'remove', name: 'feat-x', path: '.worktrees/feat-x' },
  );
  expectThrow('name/path 不一致', () => parseGitWorktreeRequest({
    sessionId: 's', action: 'remove', name: 'feat-x', path: '.worktrees/other',
  }), /不一致/);
  expectThrow('remove 缺 name/path', () => parseGitWorktreeRequest({ sessionId: 's', action: 'remove' }), /name 或 path/);
  expectThrow('list 不接受 name', () => parseGitWorktreeRequest({
    sessionId: 's', action: 'list', name: 'x',
  }), /list 不接受/);
  expectThrow('create 不接受 path', () => parseGitWorktreeRequest({
    sessionId: 's', action: 'create', name: 'x', branch: 'b', path: '.worktrees/x',
  }), /create 不接受/);
  expectThrow('create 不接受 force', () => parseGitWorktreeRequest({
    sessionId: 's', action: 'create', name: 'x', branch: 'b', force: true,
  }), /create 不接受/);
  expectThrow('remove 不接受 force', () => parseGitWorktreeRequest({
    sessionId: 's', action: 'remove', name: 'x', force: true,
  }), /remove 不接受/);
  expectThrow('remove 不接受 branch', () => parseGitWorktreeRequest({
    sessionId: 's', action: 'remove', name: 'x', branch: 'b',
  }), /remove 不接受/);
  expectThrow('自报 workspaceRoot', () => parseGitWorktreeRequest({
    sessionId: 's', action: 'list', workspaceRoot: '/tmp',
  }), /自报/);
  expectThrow('自报 root', () => parseGitWorktreeRequest({ sessionId: 's', action: 'list', root: '/tmp' }), /自报/);
  expectThrow('缺 sessionId', () => parseGitWorktreeRequest({ action: 'list' }), /会话/);
  expectThrow('sessionId 超长', () => parseGitWorktreeRequest({ sessionId: 's'.repeat(257), action: 'list' }), /会话/);
  expectThrow('未知 action', () => parseGitWorktreeRequest({ sessionId: 's', action: 'prune' }), /不支持/);
  expectThrow('非对象', () => parseGitWorktreeRequest('list'), /无效/);
  expectThrow('create 缺 branch', () => parseGitWorktreeRequest({ sessionId: 's', action: 'create', name: 'x' }), /分支/);
  expectThrow('create 缺 name', () => parseGitWorktreeRequest({ sessionId: 's', action: 'create', branch: 'b' }), /worktree 名称/);

  for (const badBranch of ['', '../evil', 'refs/heads/main', '-x', 'has space', 'a//b', 'a/../b', 'https://evil/x', 'x'.repeat(201)]) {
    expectThrow(`create 非法 branch ${JSON.stringify(badBranch)}`, () => parseGitWorktreeRequest({
      sessionId: 's', action: 'create', name: 'x', branch: badBranch,
    }), /分支|长度|字符|段|URL|非法/);
  }
  for (const badName of ['../evil', 'a/b', 'a\\b', '..', 'con', '']) {
    expectThrow(`create 非法 name ${JSON.stringify(badName)}`, () => parseGitWorktreeRequest({
      sessionId: 's', action: 'create', name: badName, branch: 'b',
    }), /worktree 名称/);
  }
  for (const badPath of [
    '', '/tmp/evil', '../outside', '.worktrees/../x', '.worktrees/a/b', '.worktrees/ feat', 'worktrees/x',
    '.worktrees/x\\y', 'https://evil/x', 'C:\\evil', '.worktrees/x\u0000', 'x'.repeat(4097),
  ]) {
    expectThrow(`remove 非法 path ${JSON.stringify(badPath)}`, () => parseGitWorktreeRequest({
      sessionId: 's', action: 'remove', path: badPath,
    }), /worktree 路径|worktree 名称|非法/);
  }
  assert.equal(worktreeNameFromPath('.worktrees/feat-x'), 'feat-x');
  expectThrow('worktreeNameFromPath 越界', () => worktreeNameFromPath('../outside'), /worktree 路径/);
}

// ── ⑤ 审计 step builder ─────────────────────────────────────────────────────

function testAuditStep(): void {
  const create = buildGitWorktreeAuditStep({
    action: 'create', name: 'feat-x', path: '.worktrees/feat-x', branch: 'feature/x',
  });
  assert.equal(create.summary, 'Git worktree 新建：feat-x');
  assert.deepEqual(JSON.parse(create.detail), {
    action: 'create', name: 'feat-x', path: '.worktrees/feat-x', branch: 'feature/x',
  });
  const remove = buildGitWorktreeAuditStep({ action: 'remove', name: 'feat-x', path: '.worktrees/feat-x' });
  assert.equal(remove.summary, 'Git worktree 移除：feat-x');
  assert.deepEqual(JSON.parse(remove.detail), {
    action: 'remove', name: 'feat-x', path: '.worktrees/feat-x',
  });
  const removeWithBranch = buildGitWorktreeAuditStep({
    action: 'remove', name: 'feat-x', path: '.worktrees/feat-x', branch: 'feature/x',
  });
  assert.deepEqual(JSON.parse(removeWithBranch.detail), {
    action: 'remove', name: 'feat-x', path: '.worktrees/feat-x', branch: 'feature/x',
  });
  assert.equal(create.detail.includes('/tmp/'), false);
  assert.equal(remove.detail.includes('/tmp/'), false);
}

// ── ⑥ 注入 runGit：参数 / 超时 / 越界拒绝 / 脱敏 ─────────────────────────────

interface SpyState {
  resolveCalls: number;
  gitCalls: Array<{ cwd: string; args: string[]; options: GitWorktreeRunOptions }>;
  audits: Array<{ sessionId: string; audit: GitWorktreeAudit }>;
  logs: string[];
}

function makeState(): SpyState {
  return { resolveCalls: 0, gitCalls: [], audits: [], logs: [] };
}

function makeFakeDeps(
  root: string,
  state: SpyState,
  runGit: GitWorktreeRunGit,
  extra?: Partial<GitWorktreeDeps>,
): GitWorktreeDeps {
  return {
    resolveWorkspaceRoot: async () => {
      state.resolveCalls += 1;
      return root;
    },
    runGit: async (cwd, args, options) => {
      state.gitCalls.push({ cwd, args: [...args], options: { ...options } });
      return runGit(cwd, args, options);
    },
    recordAudit: async (sessionId, audit) => {
      state.audits.push({ sessionId, audit: JSON.parse(JSON.stringify(audit)) as GitWorktreeAudit });
      return { stepId: `audit-${state.audits.length}` };
    },
    log: (message) => state.logs.push(message),
    isWriteEnabled: () => true,
    ...extra,
  };
}

function makeRealDeps(
  root: string,
  state: SpyState,
  extra?: Partial<GitWorktreeDeps>,
): GitWorktreeDeps {
  return makeFakeDeps(
    root,
    state,
    (cwd, args, options) => defaultGitWorktreeRunGit(cwd, args, options),
    extra,
  );
}

async function testInjectedArgs(base: string): Promise<void> {
  const root = path.join(base, 'inject-root');
  fs.mkdirSync(root, { recursive: true });
  const state = makeState();

  // create：断言 git worktree add <dir> -b <branch> 的 argv/cwd/timeout。
  const okRunGit: GitWorktreeRunGit = (cwd, args) => {
    if (args[1] === 'add') fs.mkdirSync(path.join(cwd, GIT_WORKTREE_DIR, 'fake-x'), { recursive: false });
    return { stdout: '', stderr: '', code: 0 };
  };
  const createRes = await gitWorktreeFromIpc(
    { sessionId: 's', action: 'create', name: 'fake-x', branch: 'feature/fake' },
    makeFakeDeps(root, state, okRunGit),
  );
  assert.equal(createRes.action, 'create');
  if (createRes.action === 'create') {
    assert.equal(createRes.name, 'fake-x');
    assert.equal(createRes.path, '.worktrees/fake-x');
    assert.equal(createRes.branch, 'feature/fake');
    assert.equal(createRes.summary, 'Git worktree 新建：fake-x');
    assert.equal(createRes.auditStepId, 'audit-1');
    assert.equal(createRes.auditOk, true);
  }
  assert.equal(state.gitCalls.length, 1);
  assert.deepEqual(state.gitCalls[0]?.args, [
    'worktree', 'add', path.join(root, '.worktrees', 'fake-x'), '-b', 'feature/fake',
  ]);
  assert.equal(state.gitCalls[0]?.cwd, root);
  assert.equal(state.gitCalls[0]?.options.timeoutMs, GIT_WORKTREE_TIMEOUT_MS);
  assert.equal(state.resolveCalls, 1);
  assert.deepEqual(state.audits[0], {
    sessionId: 's',
    audit: { action: 'create', name: 'fake-x', path: '.worktrees/fake-x', branch: 'feature/fake' },
  });

  // remove：先 list 命中，再 remove -- <dir>；目录需真实存在（containment 检查）。
  const fakeDir = path.join(root, '.worktrees', 'fake-y');
  fs.mkdirSync(fakeDir, { recursive: true });
  const removeState = makeState();
  const porcelain = [
    `worktree ${root}`,
    'HEAD ' + 'a'.repeat(40),
    'branch refs/heads/main',
    '',
    `worktree ${fakeDir}`,
    'HEAD ' + 'b'.repeat(40),
    'branch refs/heads/feature/y',
    '',
  ].join('\n');
  const removeRunGit: GitWorktreeRunGit = (_cwd, args) => {
    if (args[0] === 'worktree' && args[1] === 'list') return { stdout: porcelain, stderr: '', code: 0 };
    return { stdout: '', stderr: '', code: 0 };
  };
  const removeRes = await gitWorktreeFromIpc(
    { sessionId: 's', action: 'remove', path: '.worktrees/fake-y' },
    makeFakeDeps(root, removeState, removeRunGit),
  );
  assert.equal(removeRes.action, 'remove');
  if (removeRes.action === 'remove') {
    assert.equal(removeRes.name, 'fake-y');
    assert.equal(removeRes.path, '.worktrees/fake-y');
    assert.equal(removeRes.branch, 'feature/y');
    assert.equal(removeRes.summary, 'Git worktree 移除：fake-y');
    assert.equal(removeRes.auditOk, true);
  }
  assert.equal(removeState.gitCalls.length, 2);
  assert.deepEqual(removeState.gitCalls[0]?.args, ['worktree', 'list', '--porcelain']);
  assert.deepEqual(removeState.gitCalls[1]?.args, ['worktree', 'remove', '--', fakeDir]);
  assert.equal(removeState.gitCalls[1]?.options.timeoutMs, GIT_WORKTREE_TIMEOUT_MS);
  assert.deepEqual(removeState.audits[0]?.audit, {
    action: 'remove', name: 'fake-y', path: '.worktrees/fake-y', branch: 'feature/y',
  });

  // list：解析注入的 porcelain，不写审计。
  const listState = makeState();
  const listRes = await gitWorktreeFromIpc(
    { sessionId: 's', action: 'list' },
    makeFakeDeps(root, listState, () => ({ stdout: porcelain, stderr: '', code: 0 })),
  );
  assert.equal(listRes.action, 'list');
  if (listRes.action === 'list') {
    assert.equal(listRes.worktrees.length, 2);
    assert.equal(listRes.worktrees[0]?.path, '<workspace>');
    assert.equal(listRes.worktrees[1]?.path, '.worktrees/fake-y');
    assert.equal(listRes.summary, 'Git worktree：2 个');
  }
  assert.equal(listState.audits.length, 0, 'list 只读不得写审计');
  assert.deepEqual(listState.gitCalls[0]?.args, ['worktree', 'list', '--porcelain']);
  assert.equal(listState.gitCalls[0]?.options.timeoutMs, GIT_WORKTREE_TIMEOUT_MS);

  // 越界 name/path / 非法 branch：解析期拒绝，零 resolve、零 git、零审计。
  const rejectState = makeState();
  const rejectDeps = makeFakeDeps(root, rejectState, () => {
    throw new Error('runGit 不应被调用');
  });
  for (const input of [
    { sessionId: 's', action: 'create', name: '../evil', branch: 'feature/x' },
    { sessionId: 's', action: 'create', name: 'a/b', branch: 'feature/x' },
    { sessionId: 's', action: 'create', name: 'ok-x', branch: '../evil' },
    { sessionId: 's', action: 'remove', name: '../evil' },
    { sessionId: 's', action: 'remove', path: '../outside' },
    { sessionId: 's', action: 'remove', path: '/tmp/outside' },
    { sessionId: 's', action: 'remove', path: '.worktrees/../outside' },
    { sessionId: 's', action: 'remove', path: '.worktrees/x/y' },
    { sessionId: 's', action: 'remove', path: '.worktrees/ok-x', force: true },
    { sessionId: 's', action: 'create', name: 'ok-x', branch: 'feature/x', workspaceRoot: root },
  ]) {
    await expectReject(
      `越界输入 ${JSON.stringify(input)}`,
      () => gitWorktreeFromIpc(input, rejectDeps),
    );
  }
  assert.equal(rejectState.resolveCalls, 0, '解析期拒绝不得解析信任根');
  assert.equal(rejectState.gitCalls.length, 0, '解析期拒绝不得调用 git');
  assert.equal(rejectState.audits.length, 0, '解析期拒绝不得写审计');

  // 写开关：create/remove 在 parse 之后、resolve 之前拒绝；list 只读不受影响。
  const gateState = makeState();
  const gateDeps = makeFakeDeps(root, gateState, () => ({ stdout: porcelain, stderr: '', code: 0 }), {
    isWriteEnabled: () => false,
  });
  await expectReject(
    '写开关关闭 create',
    () => gitWorktreeFromIpc({ sessionId: 's', action: 'create', name: 'g-x', branch: 'g-branch' }, gateDeps),
    /Git 写操作已在设置中关闭/,
  );
  await expectReject(
    '写开关关闭 remove',
    () => gitWorktreeFromIpc({ sessionId: 's', action: 'remove', name: 'fake-y' }, gateDeps),
    /Git 写操作已在设置中关闭/,
  );
  assert.equal(gateState.resolveCalls, 0, '写开关关闭不得解析信任根');
  assert.equal(gateState.gitCalls.length, 0);
  assert.equal(gateState.audits.length, 0);
  const gateList = await gitWorktreeFromIpc({ sessionId: 's', action: 'list' }, gateDeps);
  assert.equal(gateList.action, 'list');
  assert.equal(gateState.gitCalls.length, 1, 'list 只读不受写开关影响');

  // 无效 workspaceRoot → 无效的工作区
  const badRootState = makeState();
  await expectReject(
    '相对 workspaceRoot',
    () => gitWorktreeFromIpc({ sessionId: 's', action: 'list' }, {
      ...makeFakeDeps(root, badRootState, () => ({ stdout: '', stderr: '', code: 0 })),
      resolveWorkspaceRoot: async () => 'relative/root',
    }),
    /无效的工作区/,
  );
}

async function testErrorSanitization(base: string): Promise<void> {
  const root = path.join(base, 'sanitize-root');
  fs.mkdirSync(path.join(root, '.worktrees'), { recursive: true });
  const leak = `fatal: ${root}/alpha.txt ${root} https://user:pass@example.com/x sk-abcdefghijklmnop ${'y'.repeat(900)}`;
  const state = makeState();
  const throwing: GitWorktreeRunGit = () => {
    throw Object.assign(new Error(leak), { stderr: leak, code: 128 });
  };
  const listErr = await expectReject(
    'list git 失败脱敏',
    () => gitWorktreeFromIpc({ sessionId: 's', action: 'list' }, makeFakeDeps(root, state, throwing)),
    /Git worktree 列表读取失败/,
  );
  assert.equal(listErr.message.length, 500, '失败信息必须截断到 500 字');
  assert.equal(listErr.message.includes(root), false, '不得泄漏绝对 root');
  assert.equal(listErr.message.includes('<workspace>'), true, 'root 必须替换为 <workspace>');
  assert.equal(listErr.message.includes('user:pass'), false, 'URL 凭据必须脱敏');
  assert.equal(listErr.message.includes('sk-abcdefghijklmnop'), false, 'token 必须脱敏');
  assert.equal(state.audits.length, 0);

  // create 失败：stderr 脱敏 + 不写审计
  const createState = makeState();
  await expectReject(
    'create git 失败脱敏',
    () => gitWorktreeFromIpc(
      { sessionId: 's', action: 'create', name: 'err-x', branch: 'feature/err' },
      makeFakeDeps(root, createState, throwing),
    ),
    /Git worktree 新建失败/,
  );
  assert.equal(createState.audits.length, 0, 'git 失败不得写审计');

  // remove 失败（list 成功但 remove 失败）：脱敏 + 不写审计
  const dir = path.join(root, '.worktrees', 'rm-x');
  fs.mkdirSync(dir, { recursive: true });
  const porcelain = `worktree ${root}\nHEAD ${'a'.repeat(40)}\nbranch refs/heads/main\n\nworktree ${dir}\nHEAD ${'b'.repeat(40)}\nbranch refs/heads/rm-branch\n\n`;
  const rmState = makeState();
  const rmRun: GitWorktreeRunGit = (_cwd, args) => {
    if (args[1] === 'list') return { stdout: porcelain, stderr: '', code: 0 };
    return { stdout: '', stderr: leak, code: 128 };
  };
  const rmErr = await expectReject(
    'remove git 失败脱敏',
    () => gitWorktreeFromIpc(
      { sessionId: 's', action: 'remove', name: 'rm-x' },
      makeFakeDeps(root, rmState, rmRun),
    ),
    /Git worktree 移除失败/,
  );
  assert.equal(rmErr.message.length <= 500, true);
  assert.equal(rmErr.message.includes(root), false);
  assert.equal(rmErr.message.includes('user:pass'), false);
  assert.equal(rmState.audits.length, 0, 'remove 失败不得写审计');
  assert.equal(fs.existsSync(dir), true, '失败不得删除目录');

  // runGit 返回 code !== 0（不 throw）同样按失败处理
  const codeState = makeState();
  await expectReject(
    'runGit 返回非零 code',
    () => gitWorktreeFromIpc(
      { sessionId: 's', action: 'list' },
      makeFakeDeps(root, codeState, () => ({ stdout: '', stderr: `fatal: ${root}/x bad`, code: 128 })),
    ),
    /Git worktree 列表读取失败/,
  );

  // ENOENT → 固定文案；ETIMEDOUT → 操作超时
  await expectReject(
    'git ENOENT',
    () => gitWorktreeFromIpc(
      { sessionId: 's', action: 'list' },
      makeFakeDeps(root, makeState(), () => { throw Object.assign(new Error('spawn git ENOENT'), { code: 'ENOENT' }); }),
    ),
    /未找到 git 可执行文件/,
  );
  await expectReject(
    'git 超时',
    () => gitWorktreeFromIpc(
      { sessionId: 's', action: 'create', name: 'timeout-x', branch: 'feature/timeout' },
      makeFakeDeps(root, makeState(), () => { throw Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }); }),
    ),
    /操作超时/,
  );
  await expectReject(
    'git killed',
    () => gitWorktreeFromIpc(
      { sessionId: 's', action: 'list' },
      makeFakeDeps(root, makeState(), () => { throw Object.assign(new Error('killed'), { killed: true, signal: 'SIGTERM' }); }),
    ),
    /操作超时/,
  );

  // 注入 runGit 成功但返回带 stderr 的 0 退出 → 仍成功
  const okState = makeState();
  const ok = await gitWorktreeFromIpc(
    { sessionId: 's', action: 'list' },
    makeFakeDeps(root, okState, () => ({ stdout: porcelain, stderr: 'warning: ignored', code: 0 })),
  );
  assert.equal(ok.action, 'list');

  // 未登记目录 / 不存在目录 / 非目录
  const strayDir = path.join(root, '.worktrees', 'stray-x');
  fs.mkdirSync(strayDir, { recursive: true });
  const strayState = makeState();
  await expectReject(
    '未登记目录',
    () => gitWorktreeFromIpc(
      { sessionId: 's', action: 'remove', name: 'stray-x' },
      makeFakeDeps(root, strayState, (_cwd, args) => {
        if (args[1] === 'list') {
          return { stdout: `worktree ${root}\nHEAD ${'a'.repeat(40)}\nbranch refs/heads/main\n\n`, stderr: '', code: 0 };
        }
        throw new Error('不应执行 git worktree remove');
      }),
    ),
    /未被 git 登记/,
  );
  assert.equal(fs.existsSync(strayDir), true, '未登记目录不得被删除');
  assert.equal(strayState.audits.length, 0);
  await expectReject(
    '不存在的 worktree 目录',
    () => gitWorktreeFromIpc(
      { sessionId: 's', action: 'remove', name: 'missing-x' },
      makeFakeDeps(root, makeState(), () => { throw new Error('不应调用 git'); }),
    ),
    /worktree 目录不存在/,
  );
}

// ── ⑦ 真实临时 git 仓库：list / create / remove 全链 ───────────────────────

function makeRepo(base: string): string {
  const repo = path.join(base, 'repo');
  fs.mkdirSync(repo, { recursive: true });
  fs.writeFileSync(path.join(repo, 'alpha.txt'), 'alpha v1\n', 'utf8');
  git(repo, ['init', '-q']);
  git(repo, ['config', 'user.name', 'Git Worktree Selftest']);
  git(repo, ['config', 'user.email', 'git-worktree-selftest@example.invalid']);
  git(repo, ['config', 'commit.gpgsign', 'false']);
  git(repo, ['add', '--', 'alpha.txt']);
  git(repo, ['commit', '-q', '-m', 'initial']);
  return repo;
}

async function testRealGit(base: string): Promise<void> {
  const repo = makeRepo(base);
  // Windows git 输出的 worktree 路径与 path.resolve 结果会有大小写/短名差异，
  // 主工作区可能被脱敏成 <path>；POSIX 仍严格期望 <workspace>。
  const workspaceLabel = process.platform === 'win32' ? '<path>' : '<workspace>';
  const mainBranch = git(repo, ['symbolic-ref', '--short', 'HEAD']);
  const head = git(repo, ['rev-parse', 'HEAD']);
  const state = makeState();
  const deps = makeRealDeps(repo, state);

  // list 初始：只有主工作区，path → <workspace>，不写审计
  const initial = await gitWorktreeFromIpc({ sessionId: 'sess-1', action: 'list' }, deps);
  assert.equal(initial.action, 'list');
  assert.ok(initial.action === 'list');
  assert.equal(initial.worktrees.length, 1);
  assert.deepEqual(initial.worktrees[0], {
    path: workspaceLabel, branch: mainBranch, head, bare: false, detached: false,
  });
  assert.equal(initial.summary, 'Git worktree：1 个');
  assert.equal(JSON.stringify(initial).includes(repo), false, 'list 结果不得含绝对 root');
  assert.equal(state.audits.length, 0, 'list 不得写审计');

  // create：真实 git worktree add <dir> -b <branch>
  const created = await gitWorktreeFromIpc(
    { sessionId: 'sess-1', action: 'create', name: 'feat-x', branch: 'feature/x' },
    deps,
  );
  assert.equal(created.action, 'create');
  assert.ok(created.action === 'create');
  assert.equal(created.name, 'feat-x');
  assert.equal(created.path, '.worktrees/feat-x');
  assert.equal(created.branch, 'feature/x');
  assert.equal(created.summary, 'Git worktree 新建：feat-x');
  assert.equal(created.auditOk, true);
  assert.equal(created.auditStepId, 'audit-1');
  const wtDir = path.join(repo, '.worktrees', 'feat-x');
  assert.equal(fs.existsSync(path.join(wtDir, 'alpha.txt')), true, '新 worktree 必须真实检出文件');
  assert.equal(git(wtDir, ['rev-parse', '--abbrev-ref', 'HEAD']), 'feature/x', '新 worktree 必须检出到新分支');
  assert.equal(git(wtDir, ['rev-parse', 'HEAD']), head, '新 worktree 必须基于当前 HEAD');
  assert.equal(git(repo, ['rev-parse', '--abbrev-ref', 'HEAD']), mainBranch, '主工作区分支不得被切换');
  assert.equal(state.audits.length, 1);
  assert.deepEqual(state.audits[0], {
    sessionId: 'sess-1',
    audit: { action: 'create', name: 'feat-x', path: '.worktrees/feat-x', branch: 'feature/x' },
  });
  const auditDetail = buildGitWorktreeAuditStep(state.audits[0]!.audit);
  assert.equal(auditDetail.detail.includes(repo), false, '审计 detail 不得含绝对 root');

  // list 反映新建的 worktree；仍无绝对路径
  const afterCreate = await gitWorktreeFromIpc({ sessionId: 'sess-1', action: 'list' }, deps);
  assert.ok(afterCreate.action === 'list');
  assert.equal(afterCreate.worktrees.length, 2);
  // Windows git porcelain 路径与 root 大小写/短名可能不一致，displayWorktreePath
  // 会保守返回 <path>；故按唯一 branch 定位，再断言路径形态（POSIX 仍严格相对路径）。
  const linked = afterCreate.worktrees.find((entry) => entry.branch === 'feature/x');
  assert.ok(linked, '新建的 feature/x worktree 必须出现在 list 中');
  assert.equal(linked.branch, 'feature/x');
  assert.equal(linked.head, head);
  assert.equal(linked.bare, false);
  assert.equal(linked.detached, false);
  if (process.platform === 'win32') {
    assert.ok(
      linked.path === '.worktrees/feat-x' || linked.path === '<path>',
      `Windows 下路径须为相对路径或脱敏占位符，实际 ${linked.path}`,
    );
  } else {
    assert.equal(linked.path, '.worktrees/feat-x');
  }
  assert.equal(afterCreate.worktrees.some((entry) => entry.path === workspaceLabel), true);
  assert.equal(JSON.stringify(afterCreate).includes(repo), false, '真实 git list 不得泄漏绝对 root');

  // create 同名（目录已存在）→ 拒绝且零 git 调用 / 零审计
  const callsBeforeDup = state.gitCalls.length;
  const auditsBeforeDup = state.audits.length;
  await expectReject(
    'create 同名已存在',
    () => gitWorktreeFromIpc({ sessionId: 'sess-1', action: 'create', name: 'feat-x', branch: 'feature/dup' }, deps),
    /worktree 目录已存在/,
  );
  assert.equal(state.gitCalls.length, callsBeforeDup, '目录已存在应在 git 之前拒绝');
  assert.equal(state.audits.length, auditsBeforeDup);

  // create 已存在分支 → 真实 git 失败、脱敏、不写审计、不留下 worktree
  const auditsBeforeBranch = state.audits.length;
  const branchFail = await expectReject(
    'create 分支已存在',
    () => gitWorktreeFromIpc({ sessionId: 'sess-1', action: 'create', name: 'dup-branch', branch: 'feature/x' }, deps),
    /Git worktree 新建失败/,
  );
  assert.equal(branchFail.message.includes(repo), false, 'git 失败不得泄漏绝对 root');
  assert.equal(branchFail.message.length <= 500, true);
  assert.equal(state.audits.length, auditsBeforeBranch, 'git 失败不得写审计');
  assert.equal(fs.existsSync(path.join(repo, '.worktrees', 'dup-branch')), false, '失败不得留下 worktree 目录');

  // 真实 detached worktree：list 解析出 detached=true / branch=''
  const detDir = path.join(repo, '.worktrees', 'det-x');
  git(repo, ['worktree', 'add', '--detach', detDir, 'HEAD']);
  const withDetached = await gitWorktreeFromIpc({ sessionId: 'sess-1', action: 'list' }, deps);
  assert.ok(withDetached.action === 'list');
  assert.equal(withDetached.worktrees.length, 3);
  // Windows 下 detached worktree 路径可能因大小写/短名差异被脱敏为 <path>，
  // 故按唯一的 detached 标志定位，再分平台校验路径形态。
  const detached = withDetached.worktrees.find((entry) => entry.detached);
  assert.ok(detached, 'list 必须解析出 detached=true 的 worktree');
  assert.equal(detached.branch, '');
  assert.equal(detached.head, head);
  assert.equal(detached.bare, false);
  if (process.platform === 'win32') {
    assert.ok(
      detached.path === '.worktrees/det-x' || detached.path === '<path>',
      `Windows 下路径须为相对路径或脱敏占位符，实际 ${detached.path}`,
    );
  } else {
    assert.equal(detached.path, '.worktrees/det-x');
  }

  // 真实 bare 仓库：workspaceRoot 就是 bare 仓库时 list 解析出 bare=true
  const bareRepo = path.join(base, 'bare.git');
  git(base, ['init', '-q', '--bare', bareRepo]);
  const bareState = makeState();
  const bareList = await gitWorktreeFromIpc(
    { sessionId: 'sess-bare', action: 'list' },
    makeRealDeps(bareRepo, bareState),
  );
  assert.ok(bareList.action === 'list');
  assert.equal(bareList.worktrees.length, 1);
  assert.deepEqual(bareList.worktrees[0], {
    path: workspaceLabel, branch: '', head: '', bare: true, detached: false,
  });

  // remove：list 命中 + containment → 真 git worktree remove，分支保留
  const auditsBeforeRemove = state.audits.length;
  const removed = await gitWorktreeFromIpc({ sessionId: 'sess-1', action: 'remove', name: 'feat-x' }, deps);
  assert.equal(removed.action, 'remove');
  assert.ok(removed.action === 'remove');
  assert.equal(removed.name, 'feat-x');
  assert.equal(removed.path, '.worktrees/feat-x');
  assert.equal(removed.branch, 'feature/x');
  assert.equal(removed.summary, 'Git worktree 移除：feat-x');
  assert.equal(removed.auditOk, true);
  assert.equal(fs.existsSync(wtDir), false, 'worktree 目录必须被真实移除');
  assert.notEqual(git(repo, ['branch', '--list', 'feature/x']), '', 'remove 不得删除分支');
  assert.equal(state.audits.length, auditsBeforeRemove + 1);
  assert.deepEqual(state.audits[state.audits.length - 1], {
    sessionId: 'sess-1',
    audit: { action: 'remove', name: 'feat-x', path: '.worktrees/feat-x', branch: 'feature/x' },
  });
  const removeCall = state.gitCalls[state.gitCalls.length - 1];
  assert.deepEqual(removeCall?.args, ['worktree', 'remove', '--', wtDir]);
  assert.equal(state.gitCalls[state.gitCalls.length - 2]?.args[1], 'list', 'remove 前必须重新 list 校验命中');

  // remove 用 path 形态（只接受 .worktrees/<name>）
  const createdY = await gitWorktreeFromIpc(
    { sessionId: 'sess-1', action: 'create', name: 'feat-y', branch: 'feature/y' }, deps,
  );
  assert.equal(createdY.action, 'create');
  const removedByPath = await gitWorktreeFromIpc(
    { sessionId: 'sess-1', action: 'remove', path: '.worktrees/feat-y' }, deps,
  );
  assert.equal(removedByPath.action, 'remove');
  assert.ok(removedByPath.action === 'remove');
  assert.equal(removedByPath.name, 'feat-y');
  assert.equal(fs.existsSync(path.join(repo, '.worktrees', 'feat-y')), false);

  // 真实 detached worktree 也能 remove（branch 字段省略）
  const removedDetached = await gitWorktreeFromIpc(
    { sessionId: 'sess-1', action: 'remove', name: 'det-x' }, deps,
  );
  assert.equal(removedDetached.action, 'remove');
  assert.ok(removedDetached.action === 'remove');
  assert.equal('branch' in removedDetached, false, 'detached worktree 无分支字段');
  assert.equal(fs.existsSync(detDir), false);

  // remove 未登记目录 → 拒绝，目录保留，不写审计
  const strayDir = path.join(repo, '.worktrees', 'not-listed');
  fs.mkdirSync(strayDir, { recursive: true });
  const auditsBeforeStray = state.audits.length;
  await expectReject(
    'remove 未登记目录',
    () => gitWorktreeFromIpc({ sessionId: 'sess-1', action: 'remove', name: 'not-listed' }, deps),
    /未被 git 登记/,
  );
  assert.equal(fs.existsSync(strayDir), true, '未登记目录不得被删除');
  assert.equal(state.audits.length, auditsBeforeStray, '未登记目录拒绝不得写审计');
  fs.rmSync(strayDir, { recursive: true, force: true });

  // remove 脏 worktree（无 force）：git 如实拒绝，目录/登记仍在，不写审计
  const dirtyCreated = await gitWorktreeFromIpc(
    { sessionId: 'sess-1', action: 'create', name: 'dirty-x', branch: 'feature/dirty' }, deps,
  );
  assert.equal(dirtyCreated.action, 'create');
  const dirtyDir = path.join(repo, '.worktrees', 'dirty-x');
  fs.writeFileSync(path.join(dirtyDir, 'alpha.txt'), 'dirty change\n', 'utf8');
  const auditsBeforeDirty = state.audits.length;
  const dirtyErr = await expectReject(
    'remove 脏 worktree 无 force',
    () => gitWorktreeFromIpc({ sessionId: 'sess-1', action: 'remove', name: 'dirty-x' }, deps),
    /Git worktree 移除失败/,
  );
  assert.equal(dirtyErr.message.includes(repo), false, '脏 worktree 错误不得泄漏绝对 root');
  assert.equal(fs.existsSync(path.join(dirtyDir, 'alpha.txt')), true, '脏 worktree 不得被强删');
  assert.equal(state.audits.length, auditsBeforeDirty, 'remove 失败不得写审计');
  assert.equal(fs.readFileSync(path.join(dirtyDir, 'alpha.txt'), 'utf8'), 'dirty change\n');

  // remove 不接受 force 字段
  await expectReject(
    'remove 携带 force',
    () => gitWorktreeFromIpc({ sessionId: 'sess-1', action: 'remove', name: 'dirty-x', force: true }, deps),
    /remove 不接受 force/,
  );
  assert.equal(fs.existsSync(dirtyDir), true, 'force 字段被拒后目录仍在');

  // 真实 .worktrees 符号链接逃逸：外部 worktree 在 list 命中也不得移除
  const linkRepo = makeRepo(path.join(base, 'link-repo-base'));
  const linkBase = path.dirname(linkRepo);
  const outside = path.join(linkBase, 'outside');
  fs.mkdirSync(outside, { recursive: true });
  const outsideWt = path.join(outside, 'evil-wt');
  git(linkRepo, ['worktree', 'add', outsideWt, '-b', 'evil-branch']);
  fs.symlinkSync(outside, path.join(linkRepo, '.worktrees'), 'dir');
  const linkState = makeState();
  const linkDeps = makeRealDeps(linkRepo, linkState);
  const linkErr = await expectReject(
    '`.worktrees` 符号链接逃逸 remove',
    () => gitWorktreeFromIpc({ sessionId: 'sess-link', action: 'remove', name: 'evil-wt' }, linkDeps),
    /worktree 根目录不可用/,
  );
  assert.equal(linkErr.message.includes(outside), false, '错误不得泄漏外部绝对路径');
  assert.equal(fs.existsSync(outsideWt), true, '外部 worktree 不得被删除');
  assert.equal(linkState.gitCalls.length, 0, 'containment 失败不得调用 git');
  assert.equal(linkState.audits.length, 0);
  await expectReject(
    '`.worktrees` 符号链接逃逸 create',
    () => gitWorktreeFromIpc({ sessionId: 'sess-link', action: 'create', name: 'new-x', branch: 'feature/new' }, linkDeps),
    /worktree 根目录不可用/,
  );
  assert.equal(fs.existsSync(path.join(outside, 'new-x')), false, 'create 不得在外部创建目录');
  assert.equal(linkState.gitCalls.length, 0);

  // 叶子符号链接：在正常 repo 中放一个指向外部的 .worktrees/link-x
  const leafLink = path.join(repo, '.worktrees', 'link-x');
  fs.symlinkSync(outside, leafLink, 'dir');
  const leafState = makeState();
  const leafDeps = makeRealDeps(repo, leafState);
  await expectReject(
    '叶子符号链接 remove',
    () => gitWorktreeFromIpc({ sessionId: 'sess-1', action: 'remove', name: 'link-x' }, leafDeps),
    /worktree 目录不可用/,
  );
  await expectReject(
    '叶子符号链接 create',
    () => gitWorktreeFromIpc({ sessionId: 'sess-1', action: 'create', name: 'link-x', branch: 'feature/link' }, leafDeps),
    /worktree 目录不可用/,
  );
  assert.equal(leafState.gitCalls.length, 0);
  assert.equal(leafState.audits.length, 0);
  fs.rmSync(leafLink, { force: true });

  // 非 git 仓库：list 真实 git 失败 → 脱敏错误
  const notRepo = path.join(base, 'not-a-repo');
  fs.mkdirSync(notRepo, { recursive: true });
  const notRepoErr = await expectReject(
    '非 git 仓库 list',
    () => gitWorktreeFromIpc(
      { sessionId: 'sess-1', action: 'list' },
      makeRealDeps(notRepo, makeState()),
    ),
    /Git worktree 列表读取失败/,
  );
  assert.equal(notRepoErr.message.includes(notRepo), false, '非仓库错误不得泄漏绝对路径');
  assert.equal(notRepoErr.message.length <= 500, true);

  // 审计失败：git 已成功，auditOk=false / auditStepId=''，不回滚
  const auditFailState = makeState();
  const auditFailDeps: GitWorktreeDeps = {
    ...makeRealDeps(repo, auditFailState),
    recordAudit: async () => {
      throw new Error(`audit unavailable at ${repo}/private`);
    },
  };
  const auditFail = await gitWorktreeFromIpc(
    { sessionId: 'sess-1', action: 'create', name: 'audit-fail-x', branch: 'feature/audit-fail' },
    auditFailDeps,
  );
  assert.equal(auditFail.action, 'create');
  assert.ok(auditFail.action === 'create');
  assert.equal(auditFail.auditOk, false, '审计失败必须如实标记');
  assert.equal(auditFail.auditStepId, '', '审计失败时 auditStepId 为空串');
  assert.equal(fs.existsSync(path.join(repo, '.worktrees', 'audit-fail-x', 'alpha.txt')), true, '审计失败不得回滚 git');
  assert.ok(auditFailState.logs.some((line) => line.includes('审计步骤写入失败')), '审计失败必须记日志');
  assert.equal(auditFailState.logs.some((line) => line.includes(repo)), false, '审计失败日志不得泄漏绝对 root');

  // recordAudit 返回空 stepId → auditOk=false 并记日志
  const noStepState = makeState();
  const noStepDeps: GitWorktreeDeps = {
    ...makeRealDeps(repo, noStepState),
    recordAudit: async () => ({ stepId: '' }),
  };
  const noStep = await gitWorktreeFromIpc(
    { sessionId: 'sess-1', action: 'create', name: 'no-step-x', branch: 'feature/no-step' },
    noStepDeps,
  );
  assert.equal(noStep.action, 'create');
  assert.ok(noStep.action === 'create');
  assert.equal(noStep.auditOk, false);
  assert.equal(noStep.auditStepId, '');
  assert.ok(noStepState.logs.some((line) => line.includes('未返回 stepId')), '缺 stepId 必须记日志');
  assert.equal(fs.existsSync(path.join(repo, '.worktrees', 'no-step-x')), true, '无 stepId 不得回滚 git');
}

// ── ⑧ 默认 runGit 执行器 ───────────────────────────────────────────────────

async function testDefaultRunner(base: string): Promise<void> {
  const repo = makeRepo(path.join(base, 'runner-base'));
  const ok = await defaultGitWorktreeRunGit(repo, ['--version'], { timeoutMs: GIT_WORKTREE_TIMEOUT_MS });
  assert.equal(ok.code, 0);
  assert.match(ok.stdout, /git version/);
  let caught: unknown;
  try {
    await defaultGitWorktreeRunGit(repo, ['rev-parse', '--verify', 'refs/heads/no-such-branch'], {
      timeoutMs: GIT_WORKTREE_TIMEOUT_MS,
    });
  } catch (error) {
    caught = error;
  }
  assert.ok(caught instanceof Error, '默认 runGit 失败必须 reject');
  const stderr = (caught as { stderr?: unknown }).stderr;
  assert.equal(typeof stderr, 'string');
  assert.ok(String(stderr).length > 0, '失败 error 必须携带 stderr 供上层脱敏');
  let missing: unknown;
  try {
    await defaultGitWorktreeRunGit(repo, ['--version'], { timeoutMs: GIT_WORKTREE_TIMEOUT_MS });
  } catch (error) {
    missing = error;
  }
  assert.equal(missing, undefined, '正常命令不得失败');
}

// ── ⑨ R37 D3：`.worktrees` 父目录 TOCTOU 软链反证 ────────────────────────────

async function testParentSymlinkRace(base: string): Promise<void> {
  const outside = path.join(base, 'race-outside'); fs.mkdirSync(outside, { recursive: true });
  for (const [name, parentSwap, pattern] of [
    ['race-parent', true, /worktree 根目录不可用|worktree 目录越界/],
    ['race-leaf', false, /worktree 目录越界/],
  ] as const) {
    const parent = path.join(base, name, GIT_WORKTREE_DIR); const target = path.join(outside, name);
    fs.mkdirSync(parent, { recursive: true }); fs.mkdirSync(target, { recursive: true });
    const state = makeState(); const runGit: GitWorktreeRunGit = (_cwd, args) => {
      if (args[1] === 'add') {
        if (parentSwap) {
          fs.rmSync(parent, { recursive: true, force: true }); fs.symlinkSync(outside, parent, 'dir');
        } else fs.symlinkSync(outside, path.join(parent, name), 'dir');
      } else if (args[1] === 'remove') fs.rmSync(parentSwap ? target : path.join(parent, name), { recursive: true, force: true });
      else throw new Error(`不应执行 git ${args.join(' ')}`);
      return { stdout: '', stderr: '', code: 0 };
    };
    await expectReject(`R37 D3 ${name}`,
      () => gitWorktreeFromIpc({ sessionId: 's', action: 'create', name, branch: `feature/${name}` },
        makeFakeDeps(path.join(base, name), state, runGit)), pattern);
    assert.equal(fs.existsSync(target), !parentSwap, '仅清理越界 worktree，不误删外部目标');
    assert.ok(state.gitCalls.some((call) => call.args[1] === 'remove'), '越界失败后触发 git 清理');
    assert.equal(state.audits.length, 0, '越界失败不得写审计');
  }
}

async function main(): Promise<void> {
  testValidateWorktreeName();
  testParsePorcelain();
  testParseRequest();
  testAuditStep();
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'local-git-worktree-selftest-'));
  try {
    testWorktreeDirFor(base);
    await testInjectedArgs(base);
    await testErrorSanitization(base);
    await testRealGit(base);
    await testDefaultRunner(base);
    await testParentSymlinkRace(base);
    console.log(
      'git-worktree selftest passed: name slug whitelist/reserved + worktreeDirFor containment/symlink escape'
        + ' + porcelain parse (bare/detached/locked/prunable/external redaction)'
        + ' + injected argv/timeout/write-gate/error-sanitization'
        + ' + real git list/create/remove (dirty no-force refusal, unlisted refusal, branch kept, audit failure no rollback)',
    );
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
}

void main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
