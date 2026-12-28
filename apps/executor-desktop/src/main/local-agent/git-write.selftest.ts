/**
 * R9 Git 写操作自检：真实临时 git 仓库（git init / 本地 user.name,email / 真 commit）
 * + 真实 LocalSessionStore / LocalWorkbenchService 审计落盘，不做正则断言。
 * 不触碰本仓；所有 git 操作都在 os.tmpdir() 下的一次性仓库里。
 */
import * as assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import ts from 'typescript';
import {
  buildGitWriteAuditStep,
  GitWriteError,
  gitWriteFromIpc,
  parseGitUpstreamRef,
  parseGitWriteRequest,
  sanitizeGitFailure,
  type GitWriteDeps,
} from './git-write';
import { readGitWriteEnabled, resolveIpcWorkspaceRoot } from './ipc';
import { LocalSessionStore } from './session-store';
import { LocalWorkbenchService, type LocalAgentEvent, type LocalServiceConfigStore } from './service';
import type { LocalSession } from './types';
import { readWorkspaceGitStatus, withGitWriteEnabled } from './workspace';
import { sanitizeConfigInput } from '../config-sanitize';

interface Ctx {
  base: string;
  repo: string;
  outside: string;
  storeDir: string;
  sessionId: string;
  service: LocalWorkbenchService;
  deps: GitWriteDeps;
  events: LocalAgentEvent[];
  auditLogs: string[];
}

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function staged(ctx: Ctx): string[] {
  return git(ctx.repo, ['diff', '--cached', '--name-only']).split('\n').filter(Boolean).sort();
}

function head(ctx: Ctx): string {
  return git(ctx.repo, ['rev-parse', 'HEAD']).trim();
}

function bareHead(remote: string): string {
  return git(path.dirname(remote), ['--git-dir', remote, 'rev-parse', 'HEAD']);
}

function bareRef(remote: string, branch: string): string | null {
  try {
    return git(path.dirname(remote), ['--git-dir', remote, 'rev-parse', '--verify', `refs/heads/${branch}`]);
  } catch {
    return null;
  }
}

async function steps(ctx: Ctx): Promise<LocalSession['steps']> {
  const session = await ctx.service.getSession(ctx.sessionId);
  assert.ok(session, '会话必须存在');
  return session.steps;
}

async function expectReject(label: string, run: () => Promise<unknown>, pattern?: RegExp): Promise<void> {
  let caught: unknown;
  try {
    await run();
  } catch (error) {
    caught = error;
  }
  assert.ok(caught instanceof Error, `${label}：必须拒绝`);
  assert.ok(caught.message.length > 0, `${label}：错误必须可读`);
  assert.ok(caught.message.length <= 500, `${label}：错误必须 ≤500 字，实为 ${caught.message.length}`);
  if (pattern) assert.match(caught.message, pattern, `${label}：${caught.message}`);
}

function makeRepo(base: string): { repo: string; outside: string } {
  const repo = path.join(base, 'repo');
  const outside = path.join(base, 'outside');
  fs.mkdirSync(path.join(repo, 'nested', 'deep'), { recursive: true });
  fs.mkdirSync(outside, { recursive: true });
  fs.writeFileSync(path.join(outside, 'secret.txt'), 'outside-secret\n', 'utf8');
  fs.writeFileSync(path.join(repo, 'alpha.txt'), 'alpha v1\n', 'utf8');
  fs.writeFileSync(path.join(repo, 'beta.txt'), 'beta v1\n', 'utf8');
  fs.writeFileSync(path.join(repo, 'nested', 'gamma.txt'), 'gamma v1\n', 'utf8');
  fs.writeFileSync(path.join(repo, 'nested', 'deep', 'delta.txt'), 'delta v1\n', 'utf8');
  fs.writeFileSync(path.join(repo, '.gitignore'), 'ignored.txt\n', 'utf8');
  fs.writeFileSync(path.join(repo, 'ignored.txt'), 'ignored\n', 'utf8');
  git(repo, ['init', '-q']);
  git(repo, ['config', 'user.name', 'Git Write Selftest']);
  git(repo, ['config', 'user.email', 'git-write-selftest@example.invalid']);
  git(repo, ['config', 'commit.gpgsign', 'false']);
  git(repo, ['config', 'core.hooksPath', '.git/hooks']);
  git(repo, ['add', '--', 'alpha.txt', 'beta.txt', 'nested', '.gitignore']);
  git(repo, ['commit', '-q', '-m', 'initial']);
  assert.equal(git(repo, ['status', '--porcelain']), '', '初始仓库必须干净');
  fs.symlinkSync(outside, path.join(repo, 'link-out'), 'dir');
  fs.symlinkSync(path.join(outside, 'secret.txt'), path.join(repo, 'link-secret.txt'), 'file');
  return { repo, outside };
}

async function createCtx(base: string): Promise<Ctx> {
  const { repo, outside } = makeRepo(base);
  const storeDir = path.join(base, 'userdata');
  const store = new LocalSessionStore(storeDir);
  const sessionId = 'git-write-selftest-session';
  const now = '2026-01-01T00:00:00.000Z';
  const seed: LocalSession = {
    id: sessionId,
    title: 'Git 写自检',
    goal: 'git write selftest',
    workspaceRoot: repo,
    status: 'idle',
    createdAt: now,
    updatedAt: now,
    model: 'selftest',
    steps: [],
    approvals: [],
  };
  await store.save(seed);
  const configStore = { get: () => undefined } as unknown as LocalServiceConfigStore;
  const service = new LocalWorkbenchService({ store, configStore, approvalRequired: false });
  const events: LocalAgentEvent[] = [];
  service.subscribe((event) => events.push(event));
  const auditLogs: string[] = [];
  const deps: GitWriteDeps = {
    resolveWorkspaceRoot: (sid) => resolveIpcWorkspaceRoot(
      { sessionId: sid },
      { getSession: (id) => service.getSession(id), getTrustedSessionRoots: () => [repo] },
    ),
    recordAudit: (sid, audit) => service.recordGitWriteAudit(sid, audit),
    isWriteEnabled: () => true,
    log: (message) => auditLogs.push(message),
  };
  return { base, repo, outside, storeDir, sessionId, service, deps, events, auditLogs };
}

function testPureHelpers(): void {
  const parsed = parseGitWriteRequest({
    sessionId: '  s1  ', action: 'commit', message: '  hello  ',
  });
  assert.deepEqual(parsed, { sessionId: 's1', action: 'commit', message: 'hello' });
  assert.equal(parseGitWriteRequest({ sessionId: 's', action: 'commit', message: 'm'.repeat(200) }).message?.length, 200);
  assert.throws(() => parseGitWriteRequest({ sessionId: 's', action: 'commit', message: 'm'.repeat(201) }), /200/);
  assert.throws(() => parseGitWriteRequest({ sessionId: 's', action: 'commit', message: '   ' }), /提交信息/);
  assert.deepEqual(parseGitWriteRequest({ sessionId: '  s  ', action: 'push' }), { sessionId: 's', action: 'push' });
  assert.deepEqual(
    parseGitWriteRequest({ sessionId: '  s  ', action: 'push', remote: '  origin  ', branch: '  feature/x  ' }),
    { sessionId: 's', action: 'push', remote: 'origin', branch: 'feature/x' },
  );
  for (const one of [{ remote: 'origin' }, { branch: 'main' }]) {
    assert.throws(
      () => parseGitWriteRequest({ sessionId: 's', action: 'push', ...one }),
      /remote 与 branch 必须同时提供/,
    );
  }
  for (const badRemote of [
    '', ' ', '-origin', 'bad remote', 'origin..x', 'orig\u0000in', 'https://evil/x', 'x'.repeat(201),
  ]) {
    assert.throws(
      () => parseGitWriteRequest({ sessionId: 's', action: 'push', remote: badRemote, branch: 'main' }),
      /remote/,
      `非法 remote 名必须拒绝：${JSON.stringify(badRemote)}`,
    );
  }
  for (const extra of [
    { paths: ['a.txt'] },
    { message: 'm' },
    { force: true },
  ]) {
    assert.throws(() => parseGitWriteRequest({ sessionId: 's', action: 'push', ...extra }), /不接受/);
  }

  // R12 switchBranch：输入形状闸 + 审计 detail。
  assert.deepEqual(
    parseGitWriteRequest({ sessionId: '  s  ', action: 'switchBranch', branch: '  feature/x  ' }),
    { sessionId: 's', action: 'switchBranch', branch: 'feature/x' },
  );
  for (const bad of [
    '', ' ', '../evil', 'refs/heads/main', '-x', 'has space', 'a//b', 'a/../b',
    'https://evil/x', 'x'.repeat(201), 'a\u0000b',
  ]) {
    assert.throws(
      () => parseGitWriteRequest({ sessionId: 's', action: 'switchBranch', branch: bad }),
      /分支|长度|字符|段|URL|非法/,
      `非法分支名必须拒绝：${JSON.stringify(bad)}`,
    );
  }
  for (const extra of [
    { paths: ['a.txt'] }, { message: 'm' }, { force: true }, { remote: 'origin' },
  ]) {
    assert.throws(
      () => parseGitWriteRequest({ sessionId: 's', action: 'switchBranch', branch: 'main', ...extra }),
      /不接受/,
    );
  }
  assert.deepEqual(buildGitWriteAuditStep({ action: 'switchBranch', branch: 'feature/x' }), {
    summary: 'Git 切换分支：feature/x',
    detail: JSON.stringify({ action: 'switchBranch', branch: 'feature/x' }),
  });

  assert.throws(() => parseGitWriteRequest({ sessionId: 's', action: 'bogus' }), /不支持/);
  assert.throws(() => parseGitWriteRequest({ sessionId: 's', action: 'stage', paths: ['a.txt'], workspaceRoot: '/tmp' }), /自报/);
  assert.throws(() => parseGitWriteRequest({ sessionId: 's', action: 'stage', paths: ['a.txt'], root: '/tmp' }), /自报/);
  assert.throws(() => parseGitWriteRequest({ action: 'stage', paths: ['a.txt'] }), /会话/);

  assert.deepEqual(buildGitWriteAuditStep({ action: 'stage', paths: ['a.txt', 'b.txt'] }), {
    summary: 'Git 暂存：2 个文件',
    detail: JSON.stringify({ action: 'stage', paths: ['a.txt', 'b.txt'] }),
  });
  assert.deepEqual(buildGitWriteAuditStep({ action: 'unstage', paths: ['a.txt'] }), {
    summary: 'Git 取消暂存：1 个文件',
    detail: JSON.stringify({ action: 'unstage', paths: ['a.txt'] }),
  });
  const commitStep = buildGitWriteAuditStep({ action: 'commit', message: 'msg', commit: 'abcdef1' });
  assert.equal(commitStep.summary, 'Git 提交：abcdef1');
  assert.deepEqual(JSON.parse(commitStep.detail), { action: 'commit', message: 'msg', commit: 'abcdef1' });
  assert.deepEqual(parseGitUpstreamRef('origin/main', ['origin']), {
    remote: 'origin', branch: 'main', target: 'origin/main',
  });
  assert.deepEqual(parseGitUpstreamRef('origin/feature/x', ['origin']), {
    remote: 'origin', branch: 'feature/x', target: 'origin/feature/x',
  });
  assert.equal(parseGitUpstreamRef('origin/../main', ['origin']), null);
  assert.equal(parseGitUpstreamRef('origin/bad name', ['origin']), null);
  assert.equal(parseGitUpstreamRef('origin/-x', ['origin']), null);
  assert.equal(parseGitUpstreamRef('evil/main', ['origin']), null);
  assert.deepEqual(buildGitWriteAuditStep({ action: 'push', remote: 'origin', branch: 'main' }), {
    summary: 'Git 推送：origin/main',
    detail: JSON.stringify({ action: 'push', remote: 'origin', branch: 'main' }),
  });

  const fakeRoot = '/Users/someone/private/repo';
  const sanitized = sanitizeGitFailure(
    `fatal: ${fakeRoot}/alpha.txt ${fakeRoot} https://user:pass@example.com/x sk-abcdefghijklmnop`,
    fakeRoot,
  );
  assert.equal(sanitized.includes(fakeRoot), false, 'root 必须替换为 <workspace>');
  assert.equal(sanitized.includes('<workspace>'), true);
  assert.equal(sanitized.includes('pass@'), false, 'URL 凭据必须脱敏');
  assert.equal(sanitized.includes('sk-abcdefghijklmnop'), false, 'token 必须脱敏');
  assert.equal(sanitizeGitFailure('y'.repeat(900), fakeRoot).length, 500, '失败信息截断 ≤500 字');
}

async function testStageUnstageCommit(ctx: Ctx): Promise<void> {
  const { repo, sessionId, deps, events } = ctx;
  const alpha = path.join(repo, 'alpha.txt');
  const newFile = path.join(repo, 'nested', 'new.txt');
  fs.writeFileSync(alpha, 'alpha v2\n', 'utf8');
  fs.writeFileSync(newFile, 'new file\n', 'utf8');

  // ① stage：真 git add --，index 有文件，审计 step 落盘 + emit。
  const stageRes = await gitWriteFromIpc(
    { sessionId, action: 'stage', paths: ['alpha.txt', 'nested/new.txt'] },
    deps,
  );
  assert.equal(stageRes.action, 'stage');
  assert.deepEqual(stageRes.paths, ['alpha.txt', 'nested/new.txt']);
  assert.equal(stageRes.summary, 'Git 暂存：2 个文件');
  assert.equal(stageRes.auditOk, true);
  assert.match(stageRes.auditStepId, /^[0-9a-f-]{36}$/);
  assert.equal(stageRes.commit, undefined);
  assert.deepEqual(staged(ctx), ['alpha.txt', 'nested/new.txt'], 'stage 后 index 必须有这两个文件');
  assert.ok(git(repo, ['ls-files', '--stage', '--', 'alpha.txt']).includes('alpha.txt'));
  assert.equal(fs.readFileSync(alpha, 'utf8'), 'alpha v2\n', 'stage 不得改工作区文件');

  let all = await steps(ctx);
  assert.equal(all.length, 1);
  assert.equal(all[0].kind, 'system');
  assert.equal(all[0].stepId, stageRes.auditStepId);
  assert.equal(all[0].summary, stageRes.summary);
  assert.deepEqual(JSON.parse(all[0].detail ?? ''), {
    action: 'stage',
    paths: ['alpha.txt', 'nested/new.txt'],
  });
  assert.equal(all[0].detail?.includes(repo), false, '审计 detail 不得含绝对 root');
  assert.ok(events.some((e) => e.type === 'step' && e.session.steps.some((s) => s.stepId === stageRes.auditStepId)),
    '审计 step 必须 emit step 事件');
  const reread = await new LocalSessionStore(ctx.storeDir).get(sessionId);
  assert.equal(reread?.steps[reread.steps.length - 1]?.stepId, stageRes.auditStepId, '审计 step 必须落盘');

  // ② unstage：真 git restore --staged --，index 清空，审计追加。
  const unstageRes = await gitWriteFromIpc(
    { sessionId, action: 'unstage', paths: ['alpha.txt', 'nested/new.txt'] },
    deps,
  );
  assert.equal(unstageRes.action, 'unstage');
  assert.equal(unstageRes.summary, 'Git 取消暂存：2 个文件');
  assert.equal(unstageRes.auditOk, true);
  assert.deepEqual(staged(ctx), [], 'unstage 后 index 必须清空');
  assert.equal(fs.readFileSync(alpha, 'utf8'), 'alpha v2\n');
  all = await steps(ctx);
  assert.equal(all.length, 2);
  assert.equal(all[1].kind, 'system');
  assert.equal(all[1].stepId, unstageRes.auditStepId);
  assert.deepEqual(JSON.parse(all[1].detail ?? ''), {
    action: 'unstage',
    paths: ['alpha.txt', 'nested/new.txt'],
  });

  // ③ commit：先有暂存变更；新 commit 产生，工作区文件字节不变，审计含短 hash。
  await gitWriteFromIpc({ sessionId, action: 'stage', paths: ['alpha.txt'] }, deps);
  const headBefore = head(ctx);
  const alphaBefore = fs.readFileSync(alpha, 'utf8');
  const commitRes = await gitWriteFromIpc(
    { sessionId, action: 'commit', message: '  R9 Git 写提交  ' },
    deps,
  );
  assert.equal(commitRes.action, 'commit');
  assert.match(commitRes.commit ?? '', /^[0-9a-f]{40}$/);
  assert.equal(commitRes.commit, head(ctx), '返回的 commit 必须等于新 HEAD');
  assert.notEqual(head(ctx), headBefore, 'commit 必须生成新 commit');
  assert.equal(fs.readFileSync(alpha, 'utf8'), alphaBefore, 'commit 不得改工作区文件');
  assert.equal(git(repo, ['log', '-1', '--pretty=%s']), 'R9 Git 写提交', 'message 必须 trim 后使用');
  assert.equal(commitRes.summary, `Git 提交：${commitRes.commit?.slice(0, 7)}`);
  assert.equal(commitRes.auditOk, true);
  assert.equal(commitRes.paths, undefined);
  assert.deepEqual(staged(ctx), [], 'commit 后 index 无暂存变更');
  all = await steps(ctx);
  const commitStep = all[all.length - 1];
  assert.equal(commitStep?.kind, 'system');
  assert.equal(commitStep?.stepId, commitRes.auditStepId);
  assert.equal(commitStep?.summary, commitRes.summary);
  assert.deepEqual(JSON.parse(commitStep?.detail ?? ''), {
    action: 'commit',
    message: 'R9 Git 写提交',
    commit: commitRes.commit?.slice(0, 7),
  });
  assert.equal(commitStep?.detail?.includes(repo), false);
}

/** R10 push：本地 bare remote + 真 upstream + 真 push；全部在临时目录，不碰本仓。 */
async function testPush(ctx: Ctx): Promise<void> {
  const { repo, sessionId, deps, events } = ctx;
  const remote = path.join(ctx.base, 'bare-remote.git');
  git(ctx.base, ['init', '-q', '--bare', remote]);
  const beforeSteps = (await steps(ctx)).length;
  const beforeEvents = events.length;

  // 无 upstream：明确错误，零副作用。
  await expectReject(
    '无 upstream',
    () => gitWriteFromIpc({ sessionId, action: 'push' }, deps),
    /未配置上游分支/,
  );
  assert.equal((await steps(ctx)).length, beforeSteps);
  assert.equal(events.length, beforeEvents);

  // push 多余字段 / 单边显式目标：解析期硬拒，不碰 git。
  for (const extra of [
    { paths: ['alpha.txt'] },
    { message: 'push' },
    { force: true },
  ]) {
    await expectReject(
      `push 不接受 ${Object.keys(extra)[0]}`,
      () => gitWriteFromIpc({ sessionId, action: 'push', ...extra }, deps),
      /不接受/,
    );
  }
  for (const one of [{ remote: 'origin' }, { branch: 'main' }]) {
    await expectReject(
      `push 只传 ${Object.keys(one)[0]}`,
      () => gitWriteFromIpc({ sessionId, action: 'push', ...one }, deps),
      /remote 与 branch 必须同时提供/,
    );
  }
  await expectReject(
    '显式 remote 未知',
    () => gitWriteFromIpc({ sessionId, action: 'push', remote: 'origin', branch: 'feature/x' }, deps),
    /未知 remote/,
  );
  await expectReject(
    '显式 remote 名非法',
    () => gitWriteFromIpc({ sessionId, action: 'push', remote: 'bad remote', branch: 'feature/x' }, deps),
    /remote/,
  );
  assert.equal((await steps(ctx)).length, beforeSteps);
  assert.equal(events.length, beforeEvents);
  assert.equal(bareRef(remote, 'feature/x'), null, '拒绝路径不得写 bare remote ref');

  // 无 upstream 的显式 push：remote 精确命中 origin，branch 精确命中本地分支，
  // 真写 bare remote 的 refs/heads/feature/x，并落标准审计 step。
  const startBranch = git(repo, ['symbolic-ref', '--short', 'HEAD']);
  git(repo, ['remote', 'add', 'origin', remote]);
  git(repo, ['switch', '-q', '-c', 'feature/x']);
  assert.equal(bareRef(remote, 'feature/x'), null, '显式 push 前 bare ref 必须不存在');
  const explicitLocalHead = head(ctx);
  const explicitRes = await gitWriteFromIpc(
    { sessionId, action: 'push', remote: 'origin', branch: 'feature/x' },
    deps,
  );
  assert.equal(explicitRes.action, 'push');
  assert.equal(explicitRes.target, 'origin/feature/x');
  assert.equal(explicitRes.summary, 'Git 推送：origin/feature/x');
  assert.equal(explicitRes.auditOk, true);
  assert.match(explicitRes.auditStepId, /^[0-9a-f-]{36}$/);
  assert.equal(explicitRes.paths, undefined);
  assert.equal(explicitRes.commit, undefined);
  assert.equal(bareRef(remote, 'feature/x'), explicitLocalHead, 'bare remote 必须建出 feature/x ref');
  const explicitAll = await steps(ctx);
  assert.equal(explicitAll.length, beforeSteps + 1);
  const explicitStep = explicitAll[explicitAll.length - 1];
  assert.equal(explicitStep.kind, 'system');
  assert.equal(explicitStep.stepId, explicitRes.auditStepId);
  assert.equal(explicitStep.summary, explicitRes.summary);
  assert.deepEqual(JSON.parse(explicitStep.detail ?? ''), { action: 'push', remote: 'origin', branch: 'feature/x' });
  assert.equal(explicitStep.detail?.includes(repo), false, '审计 detail 不得含绝对 root');
  assert.ok(events.some((e) => e.type === 'step' && e.session.steps.some((s) => s.stepId === explicitRes.auditStepId)),
    '显式 push 审计 step 必须 emit');

  const explicitRefBefore = bareRef(remote, 'feature/x');
  await expectReject(
    '显式未知分支',
    () => gitWriteFromIpc({ sessionId, action: 'push', remote: 'origin', branch: 'no-such-branch' }, deps),
    /未知分支/,
  );
  assert.equal(bareRef(remote, 'feature/x'), explicitRefBefore, '未知分支不得改变 bare ref');
  git(repo, ['switch', '-q', startBranch]);
  git(repo, ['branch', '-D', 'feature/x']);

  // 建立 upstream 并制造本地领先提交，证明 push 真的写了 bare remote。
  git(repo, ['push', '-q', '-u', 'origin', 'HEAD']);
  const branch = git(repo, ['symbolic-ref', '--short', 'HEAD']);
  const target = `origin/${branch}`;
  const baselineSteps = (await steps(ctx)).length;
  assert.equal(readWorkspaceGitStatus(repo).upstream, target);
  fs.writeFileSync(path.join(repo, 'alpha.txt'), 'alpha push payload\n', 'utf8');
  git(repo, ['add', '--', 'alpha.txt']);
  git(repo, ['commit', '-qm', 'push payload']);
  const localHead = head(ctx);
  const remoteHeadBefore = bareHead(remote);
  assert.notEqual(localHead, remoteHeadBefore, 'push 前本地必须有领先提交');

  const pushRes = await gitWriteFromIpc({ sessionId, action: 'push' }, deps);
  assert.equal(pushRes.action, 'push');
  assert.equal(pushRes.target, target);
  assert.equal(pushRes.summary, `Git 推送：${target}`);
  assert.equal(pushRes.auditOk, true);
  assert.match(pushRes.auditStepId, /^[0-9a-f-]{36}$/);
  assert.equal(pushRes.paths, undefined);
  assert.equal(pushRes.commit, undefined);
  assert.equal(bareHead(remote), localHead, 'push 后 bare remote HEAD 必须等于本地 HEAD');
  assert.equal(readWorkspaceGitStatus(repo).upstream, target);

  const all = await steps(ctx);
  assert.equal(all.length, baselineSteps + 1);
  const step = all[all.length - 1];
  assert.equal(step.kind, 'system');
  assert.equal(step.stepId, pushRes.auditStepId);
  assert.equal(step.summary, pushRes.summary);
  assert.deepEqual(JSON.parse(step.detail ?? ''), { action: 'push', remote: 'origin', branch });
  assert.equal(step.detail?.includes(repo), false, '审计 detail 不得含绝对 root');
  assert.ok(events.some((e) => e.type === 'step' && e.session.steps.some((s) => s.stepId === pushRes.auditStepId)),
    '审计 step 必须 emit step 事件');

  // 非法 upstream：rev-parse 失败即报「未配置上游分支」，零副作用。
  const remoteCfg = git(repo, ['config', '--get', `branch.${branch}.remote`]);
  const mergeCfg = git(repo, ['config', '--get', `branch.${branch}.merge`]);
  git(repo, ['config', `branch.${branch}.remote`, 'bad remote']);
  const invalidSteps = (await steps(ctx)).length;
  const invalidRemoteHead = bareHead(remote);
  await expectReject(
    '非法 upstream',
    () => gitWriteFromIpc({ sessionId, action: 'push' }, deps),
    /未配置上游分支/,
  );
  assert.equal(bareHead(remote), invalidRemoteHead, '非法 upstream 不得 push');
  assert.equal((await steps(ctx)).length, invalidSteps);
  git(repo, ['config', `branch.${branch}.remote`, remoteCfg]);
  git(repo, ['config', `branch.${branch}.merge`, mergeCfg]);

  // 不可达 remote：git 失败如实返回，不伪造成功、不建审计 step。
  const missing = path.join(ctx.base, 'missing-remote.git');
  git(repo, ['remote', 'set-url', 'origin', missing]);
  const failSteps = (await steps(ctx)).length;
  await expectReject(
    '不可达 remote',
    () => gitWriteFromIpc({ sessionId, action: 'push' }, deps),
    /Git 推送失败/,
  );
  assert.equal((await steps(ctx)).length, failSteps, 'git 失败不得新建审计 step');
  assert.equal(bareHead(remote), localHead, '失败不得改变真实 bare remote');

  // 显式 push 同样：git 失败不得伪造成功、不得建审计 step。
  const explicitFailRef = bareRef(remote, branch);
  await expectReject(
    '显式 push 不可达 remote',
    () => gitWriteFromIpc({ sessionId, action: 'push', remote: 'origin', branch }, deps),
    /Git 推送失败/,
  );
  assert.equal((await steps(ctx)).length, failSteps, '显式 git 失败不得新建审计 step');
  assert.equal(bareRef(remote, branch), explicitFailRef, '显式失败不得改变 bare ref');
  git(repo, ['remote', 'set-url', 'origin', remote]);

  // 审计失败：push 已成功但 auditOk/auditStepId 必须如实，不能伪造成功。
  const failingDeps: GitWriteDeps = {
    ...deps,
    recordAudit: async () => {
      throw new Error('audit unavailable');
    },
  };
  const auditFailRes = await gitWriteFromIpc(
    { sessionId, action: 'push', remote: 'origin', branch },
    failingDeps,
  );
  assert.equal(auditFailRes.action, 'push');
  assert.equal(auditFailRes.target, target);
  assert.equal(auditFailRes.summary, `Git 推送：${target}`);
  assert.equal(auditFailRes.auditOk, false);
  assert.equal(auditFailRes.auditStepId, '');
  assert.equal((await steps(ctx)).length, failSteps, '审计失败不得新建 step');
  assert.equal(bareHead(remote), localHead, '审计失败不得回滚已成功的 push');
}

async function testRejections(ctx: Ctx): Promise<void> {
  const { repo, outside, sessionId, deps, events } = ctx;
  fs.writeFileSync(path.join(repo, 'alpha.txt'), 'alpha v3\n', 'utf8');
  const headBefore = head(ctx);
  const stepCount = (await steps(ctx)).length;
  const eventCount = events.length;

  const badStageCases: Array<[string, unknown[], RegExp?]> = [
    ['路径穿越', ['../outside/secret.txt'], /段|越界|非法/],
    ['嵌套路径穿越', ['nested/../../outside/secret.txt'], /段|越界|非法/],
    ['绝对路径', ['/etc/passwd'], /绝对路径/],
    // Windows 临时根含反斜杠，校验器先命中 POSIX 分隔符检查；POSIX 仍严格匹配 /绝对路径/。
    ['绝对路径(临时根)', [path.join(outside, 'secret.txt')],
      process.platform === 'win32' ? /绝对路径|POSIX 分隔符/ : /绝对路径/],
    ['反斜杠', ['nested\\new.txt'], /POSIX/],
    ['NUL', ['alpha.txt\u0000'], /非法/],
    ['https URL', ['https://example.com/alpha.txt'], /URL|协议/],
    ['file URL', ['file:///etc/passwd'], /URL|协议/],
    ['盘符路径', ['C:\\Windows\\system32\\drivers\\etc\\hosts'], /POSIX/],
    ['点段', ['./alpha.txt'], /段/],
    ['空段', ['nested//new.txt'], /段/],
    ['尾斜杠', ['alpha.txt/'], /段/],
    ['空字符串', [''], /长度/],
    ['空数组', [], /不能为空/],
    ['101 条', Array.from({ length: 101 }, () => 'alpha.txt'), /100/],
    ['超长路径', ['x'.repeat(4097)], /长度/],
    ['不存在', ['missing-file.txt'], /路径不存在/],
    ['目录软链逃逸', ['link-out/secret.txt'], /符号链接/],
    ['文件软链逃逸', ['link-secret.txt'], /符号链接/],
    ['.git 内部', ['.git/config'], /\.git/],
    ['合法+非法混合', ['alpha.txt', '../outside/secret.txt'], /段|越界|非法/],
  ];
  for (const [label, paths, pattern] of badStageCases) {
    await expectReject(label, () => gitWriteFromIpc({ sessionId, action: 'stage', paths }, deps), pattern);
    assert.deepEqual(staged(ctx), [], `${label}：失败不得 stage 任何文件`);
  }
  await expectReject('未知 action', () => gitWriteFromIpc({ sessionId, action: 'bogus', paths: ['alpha.txt'] }, deps), /不支持/);
  await expectReject('push 不接受 paths', () => gitWriteFromIpc({ sessionId, action: 'push', paths: ['alpha.txt'] }, deps), /不接受/);
  await expectReject('无 sessionId', () => gitWriteFromIpc({ action: 'stage', paths: ['alpha.txt'] }, deps), /会话/);
  await expectReject('未知 session', () => gitWriteFromIpc({ sessionId: 'missing-session', action: 'stage', paths: ['alpha.txt'] }, deps), /invalid session/);
  await expectReject('自报 workspaceRoot', () => gitWriteFromIpc({ sessionId, action: 'stage', paths: ['alpha.txt'], workspaceRoot: repo }, deps), /自报/);
  await expectReject('自报 root', () => gitWriteFromIpc({ sessionId, action: 'stage', paths: ['alpha.txt'], root: repo }, deps), /自报/);
  await assert.rejects(
    resolveIpcWorkspaceRoot({ sessionId, workspaceRoot: outside }, { getSession: (id) => ctx.service.getSession(id) }),
    /mismatch/,
    'root 与会话不一致必须拒绝',
  );
  await expectReject('系统根会话', () => gitWriteFromIpc(
    { sessionId: 'system-root', action: 'stage', paths: ['alpha.txt'] },
    {
      ...deps,
      resolveWorkspaceRoot: (sid) => resolveIpcWorkspaceRoot(
        { sessionId: sid },
        { getSession: async () => ({ workspaceRoot: '/' }), getTrustedSessionRoots: () => ['/'] },
      ),
    },
  ), /protected system directory/);

  // 无暂存变更：commit 拒绝，HEAD 不变。
  await expectReject(
    '无暂存变更',
    () => gitWriteFromIpc({ sessionId, action: 'commit', message: 'no staged changes' }, deps),
    /暂存/,
  );
  assert.equal(head(ctx), headBefore);
  assert.equal((await steps(ctx)).length, stepCount);
  assert.equal(events.length, eventCount, '所有拒绝都不得新建/修改会话 step');

  // 有暂存变更时：空消息 / 超长消息在碰 git 之前拒绝，staged 保留。
  git(repo, ['add', '--', 'alpha.txt']);
  await expectReject('空消息', () => gitWriteFromIpc({ sessionId, action: 'commit', message: '   ' }, deps), /提交信息/);
  await expectReject('超长消息', () => gitWriteFromIpc({ sessionId, action: 'commit', message: 'x'.repeat(201) }, deps), /200/);
  assert.deepEqual(staged(ctx), ['alpha.txt'], '消息非法时暂存区不得被改');
  assert.equal(head(ctx), headBefore, '消息非法时不得产生 commit');
  assert.equal((await steps(ctx)).length, stepCount);
  assert.equal(events.length, eventCount);

  // 200 字符边界：真实 commit 接受。
  const msg200 = 'm'.repeat(200);
  const boundary = await gitWriteFromIpc({ sessionId, action: 'commit', message: msg200 }, deps);
  assert.equal(boundary.auditOk, true);
  assert.equal(git(repo, ['log', '-1', '--pretty=%s']), msg200);
  assert.equal(boundary.summary, `Git 提交：${boundary.commit?.slice(0, 7)}`);
  assert.equal((await steps(ctx)).length, stepCount + 1);
}

async function testAuditFailureAndGitFailure(ctx: Ctx): Promise<void> {
  const { repo, sessionId, deps, events } = ctx;
  fs.writeFileSync(path.join(repo, 'beta.txt'), 'beta v2\n', 'utf8');
  const beforeSteps = (await steps(ctx)).length;
  const beforeEvents = events.length;
  const failingDeps: GitWriteDeps = {
    ...deps,
    recordAudit: async () => {
      throw new Error('audit unavailable');
    },
  };
  const audited = await gitWriteFromIpc(
    { sessionId, action: 'stage', paths: ['beta.txt'] },
    failingDeps,
  );
  assert.equal(audited.action, 'stage');
  assert.equal(audited.auditOk, false, '审计失败必须如实标记');
  assert.equal(audited.auditStepId, '', '审计失败时 auditStepId 为空串');
  assert.equal(audited.summary, 'Git 暂存：1 个文件');
  assert.deepEqual(staged(ctx), ['beta.txt'], '审计失败不得回滚已成功的 git 操作');
  assert.equal((await steps(ctx)).length, beforeSteps, '审计失败不得产生 step');
  assert.equal(events.length, beforeEvents);

  // 收尾：正常 unstage（产生一条正常审计）。
  await gitWriteFromIpc({ sessionId, action: 'unstage', paths: ['beta.txt'] }, deps);
  assert.deepEqual(staged(ctx), []);

  // git 失败（pre-commit hook 打印 root 路径/凭据）→ 不建 step；stderr 脱敏截断。
  fs.writeFileSync(path.join(repo, 'alpha.txt'), 'alpha v4\n', 'utf8');
  await gitWriteFromIpc({ sessionId, action: 'stage', paths: ['alpha.txt'] }, deps);
  const hook = path.join(repo, '.git', 'hooks', 'pre-commit');
  fs.mkdirSync(path.dirname(hook), { recursive: true });
  fs.writeFileSync(
    hook,
    '#!/bin/sh\n'
      + 'echo "hook leak $PWD/secret.txt https://user:pass@example.com/repo.git sk-abcdefghijklmnopqrstuvwx" >&2\n'
      + 'exit 1\n',
    'utf8',
  );
  fs.chmodSync(hook, 0o755);
  const headBefore = head(ctx);
  const stepsBefore = (await steps(ctx)).length;
  let caught: unknown;
  try {
    await gitWriteFromIpc({ sessionId, action: 'commit', message: 'hook fail' }, deps);
  } catch (error) {
    caught = error;
  } finally {
    fs.rmSync(hook, { force: true });
  }
  assert.ok(caught instanceof Error, 'pre-commit 失败必须报错');
  const message = (caught as Error).message;
  assert.match(message, /Git 提交失败/);
  // Windows 上 root 可能被脱敏为 <path>（git porcelain 路径大小写/短名差异），
  // POSIX 仍严格期望 <workspace>；绝对 root 不得泄漏的断言在下一行保持不变。
  assert.match(
    message,
    process.platform === 'win32' ? /<workspace>|<path>/ : /<workspace>/,
    'root 必须替换为脱敏占位符',
  );
  assert.equal(message.includes(repo), false, '失败信息不得泄漏绝对 root');
  assert.equal(message.includes('user:pass'), false, '失败信息不得泄漏 URL 凭据');
  assert.equal(message.includes('sk-abcdefghijklmnopqrstuvwx'), false, '失败信息不得泄漏 token');
  assert.ok(message.length <= 500, '失败信息必须 ≤500 字');
  assert.equal(head(ctx), headBefore, 'commit 失败不得产生新 commit');
  assert.equal((await steps(ctx)).length, stepsBefore, 'git 失败不得新建审计 step');
  git(repo, ['restore', '--staged', '--', 'alpha.txt']);

  // 被 .gitignore 忽略 → 真 git add 失败（stderr 捕获）→ 不建 step。
  const ignoredSteps = (await steps(ctx)).length;
  await expectReject(
    'git add 失败（ignored）',
    () => gitWriteFromIpc({ sessionId, action: 'stage', paths: ['ignored.txt'] }, deps),
    /Git 暂存失败/,
  );
  assert.equal((await steps(ctx)).length, ignoredSteps);
  assert.deepEqual(staged(ctx), []);
}

/** R12 switchBranch：本地分支白名单 + 真 git switch + 审计 step；负例零副作用。 */
async function testSwitchBranch(ctx: Ctx): Promise<void> {
  const { repo, sessionId, deps, events } = ctx;
  // 前一个用例会留脏工作区；这里先回到干净 HEAD，再建两个本地分支。
  git(repo, ['reset', '--hard', 'HEAD']);
  const startBranch = git(repo, ['rev-parse', '--abbrev-ref', 'HEAD']);
  git(repo, ['branch', 'mainline']);
  git(repo, ['branch', 'feature/x']);
  const status = readWorkspaceGitStatus(repo);
  assert.ok(status.branches, '只读状态必须带 branches');
  assert.ok(status.branches.includes('mainline'), 'branches 含 mainline');
  assert.ok(status.branches.includes('feature/x'), 'branches 含 feature/x');

  const stepsBefore = (await steps(ctx)).length;
  const eventsBefore = events.length;
  const headBefore = head(ctx);

  // 未知分支：只读列出后精确匹配失败 → 零副作用。
  await expectReject(
    '未知分支',
    () => gitWriteFromIpc({ sessionId, action: 'switchBranch', branch: 'no-such-branch' }, deps),
    /未知分支/,
  );
  assert.equal(head(ctx), headBefore, '未知分支不得切 HEAD');
  assert.equal(git(repo, ['rev-parse', '--abbrev-ref', 'HEAD']), startBranch);
  assert.equal((await steps(ctx)).length, stepsBefore, '未知分支不得建审计 step');

  // 非法分支名 / 多余字段 / 无 sessionId：解析期拒绝，不碰 git。
  for (const bad of [
    '', '../evil', 'refs/heads/main', '-x', 'has space', 'a//b', 'a/../b', 'https://evil/x', 'x'.repeat(201),
  ]) {
    await expectReject(
      `非法分支名 ${JSON.stringify(bad)}`,
      () => gitWriteFromIpc({ sessionId, action: 'switchBranch', branch: bad }, deps),
    );
  }
  for (const extra of [
    { paths: ['alpha.txt'] }, { message: 'm' }, { force: true }, { remote: 'origin' },
  ]) {
    await expectReject(
      `switchBranch 不接受多余字段 ${Object.keys(extra)[0]}`,
      () => gitWriteFromIpc({ sessionId, action: 'switchBranch', branch: 'mainline', ...extra }, deps),
      /不接受/,
    );
  }
  await expectReject(
    'switchBranch 无 sessionId',
    () => gitWriteFromIpc({ action: 'switchBranch', branch: 'mainline' }, deps),
    /会话/,
  );
  assert.equal(head(ctx), headBefore, '所有拒绝都不得切 HEAD');
  assert.equal((await steps(ctx)).length, stepsBefore);
  assert.equal(events.length, eventsBefore, '所有拒绝都不得产生 step 事件');

  // 真切换：HEAD/branch 改变；target=branch；审计 detail 只含 action/branch。
  const switched = await gitWriteFromIpc(
    { sessionId, action: 'switchBranch', branch: 'feature/x' },
    deps,
  );
  assert.equal(switched.action, 'switchBranch');
  assert.equal(switched.target, 'feature/x', 'result.target 必须等于 branch');
  assert.equal(switched.summary, 'Git 切换分支：feature/x');
  assert.equal(switched.auditOk, true);
  assert.match(switched.auditStepId, /^[0-9a-f-]{36}$/);
  assert.equal(switched.paths, undefined);
  assert.equal(switched.commit, undefined);
  assert.equal(git(repo, ['rev-parse', '--abbrev-ref', 'HEAD']), 'feature/x', '真 HEAD 必须指向 feature/x');
  assert.equal(head(ctx), headBefore, '两分支同提交，切换后 HEAD commit 不变');
  const allSteps = await steps(ctx);
  assert.equal(allSteps.length, stepsBefore + 1);
  const switchStep = allSteps[allSteps.length - 1];
  assert.equal(switchStep.kind, 'system');
  assert.equal(switchStep.stepId, switched.auditStepId);
  assert.equal(switchStep.summary, switched.summary);
  assert.deepEqual(JSON.parse(switchStep.detail ?? ''), { action: 'switchBranch', branch: 'feature/x' });
  assert.equal(switchStep.detail?.includes(repo), false, '审计 detail 不得含绝对 root');
  assert.ok(
    events.some((e) => e.type === 'step' && e.session.steps.some((s) => s.stepId === switched.auditStepId)),
    '切换审计 step 必须 emit',
  );

  // 脏工作区冲突：两分支在同一文件分叉，本地脏改 → git switch 如实失败；
  // 不 stash / 不 force / 不切 HEAD / 不建审计。
  fs.writeFileSync(path.join(repo, 'switch-conflict.txt'), 'base\n', 'utf8');
  git(repo, ['add', '--', 'switch-conflict.txt']);
  git(repo, ['commit', '-q', '-m', 'switch base']);
  git(repo, ['branch', '-f', 'mainline', 'HEAD']);
  fs.writeFileSync(path.join(repo, 'switch-conflict.txt'), 'changed\n', 'utf8');
  git(repo, ['commit', '-q', '-am', 'switch changed']);
  git(repo, ['switch', '-q', 'mainline']);
  fs.writeFileSync(path.join(repo, 'switch-conflict.txt'), 'dirty\n', 'utf8');
  const headBeforeConflict = head(ctx);
  const stepsBeforeConflict = (await steps(ctx)).length;
  await expectReject(
    '脏工作区冲突',
    () => gitWriteFromIpc({ sessionId, action: 'switchBranch', branch: 'feature/x' }, deps),
    /Git 切换分支失败/,
  );
  assert.equal(head(ctx), headBeforeConflict, '冲突失败不得切 HEAD');
  assert.equal(git(repo, ['rev-parse', '--abbrev-ref', 'HEAD']), 'mainline');
  assert.equal(fs.readFileSync(path.join(repo, 'switch-conflict.txt'), 'utf8'), 'dirty\n', '不得覆盖脏改动');
  assert.equal(git(repo, ['stash', 'list']), '', '不得自动 stash');
  assert.equal((await steps(ctx)).length, stepsBeforeConflict, 'git 失败不得建审计 step');
  git(repo, ['reset', '--hard', 'HEAD']);
}

/** R14：真实 config-store.ts（transpile + require shim，与 workspace-hub 同款）的开关语义。 */
class GitPermFakeStore {
  data: Record<string, unknown>;
  constructor(options?: { defaults?: Record<string, unknown> }) {
    this.data = { ...(options?.defaults ?? {}) };
  }
  get(key: string): unknown { return this.data[key]; }
  set(key: string, value: unknown): void { this.data[key] = value; }
  get store(): Record<string, unknown> { return { ...this.data }; }
}

interface GitPermConfigStore {
  getGitWriteEnabled(): boolean;
  save(config: Record<string, unknown>): void;
  getAll(): Record<string, unknown>;
  getAllMasked(): Record<string, unknown>;
}

function loadConfigStoreForGitPermission(): {
  ConfigStore: new () => GitPermConfigStore;
  current: () => GitPermFakeStore;
} {
  const dir = path.dirname(process.argv[1] ?? __filename);
  const sourcePath = [
    path.resolve(dir, '../../src/main/config-store.ts'),
    path.resolve(dir, '../config-store.ts'),
  ].find((p) => fs.existsSync(p));
  assert.ok(sourcePath, '找不到 config-store.ts');
  const source = fs.readFileSync(sourcePath, 'utf8');
  const js = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
    fileName: 'config-store.ts',
  }).outputText;
  let current: GitPermFakeStore | null = null;
  function makeStore(options?: { defaults?: Record<string, unknown> }): GitPermFakeStore {
    current = new GitPermFakeStore(options);
    return current;
  }
  const shim = (spec: string): unknown => {
    if (spec === 'electron-store') return makeStore;
    if (spec === 'electron') return { app: { getPath: () => os.tmpdir() } };
    if (spec === 'os') return { hostname: () => 'selftest' };
    if (spec === 'path') return path;
    if (spec === './logger' || spec === '../logger') return { warn: () => {}, info: () => {}, error: () => {} };
    if (spec === './token-crypto') return { encryptToken: () => null, decryptToken: (v: unknown) => v, isValueEncrypted: () => true };
    if (spec === './personal-node/node-store') return { normalizeBinding: () => null };
    // R23：config-store 新增的纯函数消毒模块（零 Electron 依赖），注入真实编译产物。
    if (spec === './local-agent/r23-provider-fields') {
      return require(path.join(dir, 'r23-provider-fields'));
    }
    if (spec === './config-recovery') {
      return {
        createStoreToleratingCorruption: ({ createStore }: { createStore: () => unknown }) => ({ store: createStore() }),
        hardenConfigFilePermissions: () => false,
      };
    }
    throw new Error(`git-write selftest: config-store 未注入依赖 ${spec}`);
  };
  const mod: { exports: Record<string, unknown> } = { exports: {} };
  new Function('exports', 'module', 'require', js)(mod.exports, mod, shim);
  return {
    ConfigStore: (mod.exports as { ConfigStore: new () => GitPermConfigStore }).ConfigStore,
    current: () => current as GitPermFakeStore,
  };
}

/** R14：Git 写开关——关闭时零副作用、默认 true、显式 false、读失败按 true。 */
async function testGitWritePermission(ctx: Ctx): Promise<void> {
  const { repo, sessionId, deps } = ctx;
  const calls = { enabled: 0, resolve: 0, audit: 0, log: 0 };
  const blockedDeps: GitWriteDeps = {
    isWriteEnabled: () => { calls.enabled += 1; return false; },
    resolveWorkspaceRoot: async () => { calls.resolve += 1; return repo; },
    recordAudit: async () => { calls.audit += 1; return { stepId: 'must-not-happen' }; },
    log: () => { calls.log += 1; },
  };
  const headBefore = head(ctx);
  const stagedBefore = staged(ctx);
  const stepsBefore = (await steps(ctx)).length;
  const actions: unknown[] = [
    { sessionId, action: 'stage', paths: ['alpha.txt'] },
    { sessionId, action: 'unstage', paths: ['alpha.txt'] },
    { sessionId, action: 'commit', message: 'blocked' },
    { sessionId, action: 'push' },
    { sessionId, action: 'switchBranch', branch: 'feature/x' },
  ];
  for (const input of actions) {
    await assert.rejects(
      () => gitWriteFromIpc(input, blockedDeps),
      (error: unknown) => error instanceof GitWriteError
        && error.message === 'Git 写操作已在设置中关闭'
        && error.clientMessage === 'Git 写操作已在设置中关闭',
      `关闭时必须拒绝：${JSON.stringify(input)}`,
    );
  }
  assert.equal(calls.enabled, actions.length, '每个合法 action 都查询开关');
  assert.equal(calls.resolve, 0, '关闭时不解析信任根');
  assert.equal(calls.audit, 0, '关闭时不写审计');
  assert.equal(calls.log, 0, '关闭时不打日志');
  assert.equal(head(ctx), headBefore, '关闭时 HEAD 不变');
  assert.deepEqual(staged(ctx), stagedBefore, '关闭时 index 不变');
  assert.equal((await steps(ctx)).length, stepsBefore, '关闭时不新建审计 step');

  // 解析期拒绝优先于开关查询（未解析出合法请求时不碰开关）。
  let enabledOnBadInput = 0;
  await expectReject(
    '关闭时仍先校验输入',
    () => gitWriteFromIpc(
      { sessionId, action: 'bogus' },
      { ...blockedDeps, isWriteEnabled: () => { enabledOnBadInput += 1; return false; } },
    ),
    /不支持/,
  );
  assert.equal(enabledOnBadInput, 0, '解析期拒绝不查询开关');

  // 开关读取语义：缺字段/非布尔/抛错 → true；只有显式 false 才关闭。
  assert.equal(readGitWriteEnabled(() => undefined), true);
  assert.equal(readGitWriteEnabled(() => null), true);
  assert.equal(readGitWriteEnabled(() => 'false'), true);
  assert.equal(readGitWriteEnabled(() => 0), true);
  assert.equal(readGitWriteEnabled(() => true), true);
  assert.equal(readGitWriteEnabled(() => false), false);
  assert.equal(readGitWriteEnabled(() => { throw new Error('config read failed'); }), true);

  // 状态合并：不就地改只读状态；非布尔按 true。
  const baseStatus = readWorkspaceGitStatus(repo);
  assert.equal(baseStatus.writesEnabled, undefined, '只读状态本身不带开关');
  assert.equal(withGitWriteEnabled(baseStatus, true).writesEnabled, true);
  assert.equal(withGitWriteEnabled(baseStatus, false).writesEnabled, false);
  assert.equal(withGitWriteEnabled(baseStatus, undefined).writesEnabled, true);
  assert.equal(withGitWriteEnabled(baseStatus, 'false').writesEnabled, true);
  assert.equal(baseStatus.writesEnabled, undefined, '合并不得改入参');

  // 消毒白名单：显式 false/true 透传，字符串 'false' 丢弃（不猜语义）。
  assert.equal(sanitizeConfigInput({ gitWriteEnabled: false }).gitWriteEnabled, false);
  assert.equal(sanitizeConfigInput({ gitWriteEnabled: true }).gitWriteEnabled, true);
  assert.equal('gitWriteEnabled' in sanitizeConfigInput({ gitWriteEnabled: 'false' }), false);

  // 真实 ConfigStore：默认 true；显式 false；坏值/缺失按 true；读面投影一致。
  const { ConfigStore, current } = loadConfigStoreForGitPermission();
  const cfg = new ConfigStore();
  assert.equal(cfg.getGitWriteEnabled(), true, '默认 true（保持既有行为）');
  assert.equal(cfg.getAll().gitWriteEnabled, true, 'defaults 写入缺省值 true');
  assert.equal(cfg.getAllMasked().gitWriteEnabled, true, '读面默认 true');
  cfg.save({ gitWriteEnabled: false });
  assert.equal(current().data.gitWriteEnabled, false, '显式 false 落盘');
  assert.equal(cfg.getGitWriteEnabled(), false, '显式 false 生效');
  assert.equal(cfg.getAllMasked().gitWriteEnabled, false, '读面如实返回 false');
  cfg.save({ gitWriteEnabled: true });
  assert.equal(cfg.getGitWriteEnabled(), true, '显式重新开启生效');
  current().set('gitWriteEnabled', 'false');
  assert.equal(cfg.getGitWriteEnabled(), true, '坏类型按 true');
  assert.equal(cfg.getAllMasked().gitWriteEnabled, true, '读面坏类型按 true');
  delete current().data.gitWriteEnabled;
  assert.equal(cfg.getGitWriteEnabled(), true, '缺失按 true');
  assert.equal(cfg.getAllMasked().gitWriteEnabled, true, '读面缺失按 true');
  cfg.save({ gitWriteEnabled: true });
  cfg.save(sanitizeConfigInput({ gitWriteEnabled: 'false' }));
  assert.equal(cfg.getGitWriteEnabled(), true, '消毒后非布尔不落盘，保持已存 true');
  cfg.save(sanitizeConfigInput({ gitWriteEnabled: false }));
  assert.equal(cfg.getGitWriteEnabled(), false, '消毒后的显式 false 经既有保存链落盘');
  assert.equal(deps.isWriteEnabled(), true, '既有 ctx deps 默认开关开启');
}

async function main(): Promise<void> {
  testPureHelpers();
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'local-git-write-selftest-'));
  try {
    const ctx = await createCtx(base);
    await testStageUnstageCommit(ctx);
    await testPush(ctx);
    await testRejections(ctx);
    await testAuditFailureAndGitFailure(ctx);
    await testSwitchBranch(ctx);
    await testGitWritePermission(ctx);
    const finalSession = await ctx.service.getSession(ctx.sessionId);
    assert.ok(finalSession && finalSession.steps.length >= 4, '会话应有真实审计 step');
    console.log(
      `git-write selftest passed: real git stage/unstage/commit/push(explicit+upstream)/switchBranch + audit steps=${finalSession.steps.length}`
        + ' + remote/branch whitelist/credential/audit-failure + traversal/absolute/symlink/message/no-session/'
        + 'unknown-branch/illegal-branch/extra-field/dirty-conflict rejections'
        + ' + R14 gitWriteEnabled gate (disabled zero-side-effect/default true/explicit false)',
    );
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
}

void main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
