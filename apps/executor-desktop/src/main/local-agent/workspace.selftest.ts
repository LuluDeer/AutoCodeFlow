/** C-FILES 自检：列表/读取/containment 拒绝/大小上限。 */
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import nodeFs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { WORKSPACE_FILE_MAX_BYTES, listWorkspaceDir, listWorkspaceFiles, readWorkspaceFile } from './workspace';
import {
  listWorkspaceDirForIpcRequest, listWorkspaceDirFromIpc,
  listWorkspaceFilesForIpcRequest, listWorkspaceFilesFromIpc,
  resolveCreateSessionWorkspaceRootFromIpc, resolveIpcWorkspaceRoot,
} from './ipc';
import {
  WORKSPACE_FILE_CHANGE_CHANNEL,
  WORKSPACE_WATCH_DEBOUNCE_MS,
  WORKSPACE_WATCH_RETRY_MS,
  WORKSPACE_WATCH_THROTTLE_MS,
  WorkspaceFileWatcher,
  isIgnoredWorkspaceWatchPath,
  projectWorkspaceFileChange,
} from './workspace-file-watcher';
import {
  collectTrustedWorkspaceRoots,
  isSystemRootPath,
  isTrustedWorkspaceRoot,
  resolveCreateSessionWorkspaceRoot,
  resolveNoSessionWorkspaceRoot,
  resolveTrustedSessionWorkspaceRoot,
} from './workspace-root-policy';

interface FakeTimer {
  at: number;
  fn: () => void;
  cancelled: boolean;
}

/** 假时钟：只推进已排定 timer，stop / 切会话取消后即使 advance 也不再触发。 */
function watchClock() {
  let now = 0;
  let timers: FakeTimer[] = [];
  const schedule = (fn: () => void, ms: number): unknown => {
    const timer: FakeTimer = { at: now + ms, fn, cancelled: false };
    timers.push(timer);
    return timer;
  };
  const cancel = (handle: unknown): void => {
    (handle as FakeTimer).cancelled = true;
  };
  const advance = (ms: number): void => {
    const target = now + ms;
    for (;;) {
      const due = timers.filter((t) => !t.cancelled && t.at <= target).sort((a, b) => a.at - b.at)[0];
      if (!due) break;
      now = due.at;
      due.cancelled = true;
      due.fn();
    }
    now = target;
    timers = timers.filter((t) => !t.cancelled);
  };
  return { schedule, cancel, advance };
}

interface FakeWatchHandle {
  dir: string;
  closed: number;
  fire: (eventType?: string, filename?: string | null) => void;
  fail: () => void;
  close: () => void;
}

/** 假 watch：fire 模拟 fs.watch 的 (eventType, filename)，fail 走 error → 退订 + 重试。 */
function watchFactory(options: { failFirst?: boolean } = {}) {
  const handles: FakeWatchHandle[] = [];
  let attempts = 0;
  const impl = (
    dir: string,
    onEvent: (eventType?: unknown, filename?: unknown) => void,
    onError: (error: unknown) => void,
  ) => {
    attempts += 1;
    if (options.failFirst && attempts === 1) throw new Error('watch unavailable');
    const handle: FakeWatchHandle = {
      dir,
      closed: 0,
      fire: onEvent,
      fail: () => onError(new Error('watch error')),
      close() { this.closed += 1; },
    };
    handles.push(handle);
    return handle;
  };
  return { handles, impl, attemptCount: () => attempts };
}

/** R26-B：去抖合并 / 无路径泄漏 / 错误恢复 / 切会话与卸载清理 / 桥投影。 */
function watchSelftest(): void {
  assert.equal(WORKSPACE_FILE_CHANGE_CHANNEL, 'localAgent:workspaceFilesChanged');

  // 桥投影：只认 sessionId，路径字段与畸形载荷一律丢弃。
  assert.deepEqual(
    projectWorkspaceFileChange({ sessionId: ' sess ', path: '/secret/a.ts', filename: 'a.ts' }),
    { sessionId: 'sess' },
  );
  for (const bad of [null, undefined, 'x', 42, [], {}, { sessionId: '' }, { sessionId: 5 },
    { sessionId: 'x'.repeat(257) }]) {
    assert.equal(projectWorkspaceFileChange(bad), null, `畸形信号 ${JSON.stringify(bad)} 必须忽略`);
  }

  // R30：忽略目录口径（与 listWorkspaceFiles 保留目录一致）；未知路径保守放行。
  for (const ignored of ['node_modules/a.js', 'node_modules\\a.js', '.git/HEAD', 'dist/a.js',
    'build/a.js', 'src/node_modules/x.js', 'apps/x/dist/b.js', '.git']) {
    assert.equal(isIgnoredWorkspaceWatchPath(ignored), true, `忽略目录事件 ${ignored}`);
  }
  for (const kept of ['src/app.ts', 'src/builder.ts', 'src/dist.ts', '.gitignore',
    '.github/config.yml', '.env', 'docs/build.md', '', null, undefined, 42]) {
    assert.equal(isIgnoredWorkspaceWatchPath(kept), false, `非忽略路径 ${String(kept)}`);
  }
  assert.equal(isIgnoredWorkspaceWatchPath(Buffer.from('node_modules/a.js')), true,
    'Buffer filename 同口径过滤');

  {
    const clock = watchClock();
    const fake = watchFactory();
    const events: Array<Record<string, unknown>> = [];
    const watcher = new WorkspaceFileWatcher({
      onChange: (event) => events.push(event as unknown as Record<string, unknown>),
      watchImpl: fake.impl,
      schedule: clock.schedule,
      cancel: clock.cancel,
    });
    const root = path.join(os.tmpdir(), 'acf-watch-secret-root');
    watcher.start('s1', root);
    assert.equal(fake.handles.length, 1, 'start 后挂 watch');
    assert.equal(fake.handles[0].dir, root, 'root 只进 watchImpl');

    fake.handles[0].fire();
    fake.handles[0].fire();
    fake.handles[0].fire();
    clock.advance(WORKSPACE_WATCH_DEBOUNCE_MS - 1);
    assert.equal(events.length, 0, '窗口边界前不发');
    clock.advance(1);
    assert.equal(events.length, 1, '三次突发合并为一次');
    assert.deepEqual(Object.keys(events[0]), ['sessionId'], '事件键只有 sessionId');
    const wire = JSON.stringify(events);
    assert.equal(wire.includes(root), false, 'wire 不含工作区绝对路径');
    assert.equal(wire.includes('filename'), false, 'wire 不含文件名');

    fake.handles[0].fire();
    clock.advance(WORKSPACE_WATCH_DEBOUNCE_MS - 1);
    fake.handles[0].fire();
    clock.advance(WORKSPACE_WATCH_DEBOUNCE_MS - 1);
    assert.equal(events.length, 1, '尾部去抖重开窗口，事件风暴不放大');
    clock.advance(1);
    assert.equal(events.length, 2, '窗口结束后新事件再触发');

    watcher.start('s2', `${root}-2`);
    assert.equal(fake.handles[0].closed, 1, '切会话先退订旧句柄');
    assert.equal(watcher.activeSessionId(), 's2');
    fake.handles[1].fire();
    clock.advance(WORKSPACE_WATCH_DEBOUNCE_MS);
    assert.deepEqual(events[2], { sessionId: 's2' }, '事件只带新会话 id');

    fake.handles[1].fire();
    watcher.stop();
    assert.equal(fake.handles[1].closed, 1, 'stop 退订句柄');
    clock.advance(WORKSPACE_WATCH_DEBOUNCE_MS + 10);
    assert.equal(events.length, 3, '卸载后迟到 timer 不再发');
    assert.equal(watcher.isActive(), false);
    assert.equal(watcher.activeSessionId(), null);
  }

  {
    const clock = watchClock();
    const fake = watchFactory({ failFirst: true });
    const events: Array<Record<string, unknown>> = [];
    const watcher = new WorkspaceFileWatcher({
      onChange: (event) => events.push(event as unknown as Record<string, unknown>),
      watchImpl: fake.impl,
      schedule: clock.schedule,
      cancel: clock.cancel,
    });
    watcher.start('s3', path.join(os.tmpdir(), 'acf-watch-retry-root'));
    assert.equal(fake.attemptCount(), 1);
    assert.equal(watcher.isActive(), false, '首次挂 watch 失败不假装成功');
    clock.advance(WORKSPACE_WATCH_RETRY_MS - 1);
    assert.equal(fake.handles.length, 0, '重试窗口内不重挂');
    clock.advance(1);
    assert.equal(fake.handles.length, 1, '退避后自动恢复');
    assert.equal(watcher.isActive(), true);
    fake.handles[0].fail();
    assert.equal(fake.handles[0].closed, 1, '句柄报错即退订');
    clock.advance(WORKSPACE_WATCH_RETRY_MS);
    assert.equal(fake.handles.length, 2, '报错后再次重试');
    fake.handles[1].fire();
    clock.advance(WORKSPACE_WATCH_DEBOUNCE_MS);
    assert.deepEqual(events, [{ sessionId: 's3' }]);
    watcher.stop();
  }

  // R37 D1：切会话后旧 watcher 的迟到 error/event 不得关闭或触发新会话 watch。
  {
    const clock = watchClock();
    const fake = watchFactory();
    const events: Array<Record<string, unknown>> = [];
    const watcher = new WorkspaceFileWatcher({
      onChange: (event) => events.push(event as unknown as Record<string, unknown>),
      watchImpl: fake.impl,
      schedule: clock.schedule,
      cancel: clock.cancel,
    });
    watcher.start('sessionA', path.join(os.tmpdir(), 'acf-watch-stale-A'));
    watcher.start('sessionB', path.join(os.tmpdir(), 'acf-watch-stale-B'));
    const [handleA, handleB] = fake.handles;
    assert.equal(handleA.closed, 1, '切会话先退订旧句柄');
    handleA.fail();
    handleA.fire('change', 'src/from-old-session.ts');
    clock.advance(WORKSPACE_WATCH_DEBOUNCE_MS + WORKSPACE_WATCH_RETRY_MS + 100);
    assert.equal(handleB.closed, 0, '旧 watcher 迟到 error 不得关闭新会话 watch');
    assert.equal(watcher.isActive(), true, '新会话 watch 仍然存活');
    assert.equal(watcher.activeSessionId(), 'sessionB');
    assert.deepEqual(events, [], '旧 error/event 均不刷新，也不新建重试');
    assert.equal(fake.attemptCount(), 2, '旧 error 不得为新会话排 5s 重试');
    handleB.fire('change', 'src/from-new-session.ts');
    clock.advance(WORKSPACE_WATCH_DEBOUNCE_MS);
    assert.deepEqual(events, [{ sessionId: 'sessionB' }], '新会话句柄仍可正常刷新');
    watcher.stop();
  }

  // R30：忽略目录事件不触发重取、也不重置已有去抖窗口；隐藏目录照常透传。
  {
    const clock = watchClock();
    const fake = watchFactory();
    const events: Array<Record<string, unknown>> = [];
    const watcher = new WorkspaceFileWatcher({
      onChange: (event) => events.push(event as unknown as Record<string, unknown>),
      watchImpl: fake.impl,
      schedule: clock.schedule,
      cancel: clock.cancel,
    });
    watcher.start('s-ignore', path.join(os.tmpdir(), 'acf-watch-ignore-root'));
    for (const ignored of ['node_modules/pkg/index.js', 'node_modules\\pkg\\index.js', '.git/index',
      'dist/a.js', 'build/out.js', 'packages/a/node_modules/x.js', 'apps/x/dist/b.js']) {
      fake.handles[0].fire('change', ignored);
    }
    clock.advance(WORKSPACE_WATCH_THROTTLE_MS + WORKSPACE_WATCH_DEBOUNCE_MS);
    assert.equal(events.length, 0, '忽略目录事件不触发重取');

    fake.handles[0].fire('change', 'src/app.ts');
    clock.advance(WORKSPACE_WATCH_DEBOUNCE_MS - 100);
    fake.handles[0].fire('change', 'node_modules/other.js');
    clock.advance(100);
    assert.equal(events.length, 1, '忽略目录事件不重置进行中的去抖窗口');

    fake.handles[0].fire('change', '.github/config.yml');
    clock.advance(WORKSPACE_WATCH_DEBOUNCE_MS);
    assert.equal(events.length, 2, '隐藏目录（showHidden 可列）事件照常触发');

    fake.handles[0].fire('change', 'src/builder.ts');
    clock.advance(WORKSPACE_WATCH_DEBOUNCE_MS);
    assert.equal(events.length, 3, '名字以 build 开头的文件不误伤');
    watcher.stop();
  }

  // R30：持续事件风暴不饿死刷新——max-wait 节流，静默后仍走 500ms 尾部去抖。
  {
    const clock = watchClock();
    const fake = watchFactory();
    const events: Array<Record<string, unknown>> = [];
    const watcher = new WorkspaceFileWatcher({
      onChange: (event) => events.push(event as unknown as Record<string, unknown>),
      watchImpl: fake.impl,
      schedule: clock.schedule,
      cancel: clock.cancel,
    });
    watcher.start('s-storm', path.join(os.tmpdir(), 'acf-watch-storm-root'));
    for (let i = 0; i < 40; i += 1) {
      fake.handles[0].fire('change', `src/f${i}.ts`);
      clock.advance(100);
      if (i === 9) {
        assert.equal(events.length, 1, '风暴满一个 throttle 窗口必须已刷新一次（不被饿死）');
      }
    }
    assert.ok(events.length >= 4, `4s 连续风暴至少刷新 4 次，实际 ${events.length}`);
    assert.ok(events.length <= 6, `40 次事件被节流，实际只刷新 ${events.length} 次`);
    assert.ok(events.every((e) => Object.keys(e).join(',') === 'sessionId' && e.sessionId === 's-storm'));
    const afterStorm = events.length;
    clock.advance(WORKSPACE_WATCH_DEBOUNCE_MS);
    assert.equal(events.length, afterStorm, '风暴停止后无额外补发（末次已由 max-wait 覆盖）');
    fake.handles[0].fire('change', 'src/quiet.ts');
    clock.advance(WORKSPACE_WATCH_DEBOUNCE_MS - 1);
    assert.equal(events.length, afterStorm, '静默后单事件仍走 500ms 尾部去抖');
    clock.advance(1);
    assert.equal(events.length, afterStorm + 1, '静默后单事件去抖满 500ms 刷新一次');
    watcher.stop();
  }

  // preload 桥接线钉子：通道固定、字段白名单本地完成（无需新增 preload import）。
  const preloadSrc = fs.readFileSync(
    path.join(__dirname, '..', '..', 'src', 'preload', 'index.ts'), 'utf8',
  );
  assert.ok(preloadSrc.includes("ipcRenderer.on('localAgent:workspaceFilesChanged', handler)"));
  assert.ok(preloadSrc.includes('boundedText(raw.sessionId)'));
}

/** R30：源码接线钉子——createSession 必须走信任闸，存量 session 分支也必须过同一闸。 */
function trustRootWiringSelftest(): void {
  const base = path.join(__dirname, '..', '..', 'src', 'main', 'local-agent');
  const ipcSrc = fs.readFileSync(path.join(base, 'ipc.ts'), 'utf8');
  const policySrc = fs.readFileSync(path.join(base, 'workspace-root-policy.ts'), 'utf8');
  assert.ok(ipcSrc.includes('resolveCreateSessionWorkspaceRootFromIpc(value, deps)'),
    'createSession handler 必须调用信任闸解析器');
  const createBlock = ipcSrc.slice(
    ipcSrc.indexOf("ipcMain.handle('localAgent:createSession'"),
    ipcSrc.indexOf("ipcMain.handle('localAgent:sendMessage'"),
  );
  assert.equal(/workspaceRoot:\s*localAgentString\(value\.workspaceRoot/.test(createBlock), false,
    'createSession 不得再把 renderer 自报 workspaceRoot 原样传给 service');
  assert.ok(policySrc.includes('resolveTrustedSessionWorkspaceRoot(session.workspaceRoot'),
    'session 分支必须过信任闸而非只查系统根');
  assert.ok(ipcSrc.includes('lastPickedWorkspace = path.resolve(picked)'),
    'pickWorkspace 必须记录本次用户选择');
  assert.ok(ipcSrc.includes('workspaceTrustRegistry().remember(lastPickedWorkspace)'),
    'pickWorkspace 必须登记持久信任 root');
  assert.ok(ipcSrc.includes('touchRecentWorkspace(picked)'),
    'pickWorkspace 必须落盘 recentWorkspaces');
  assert.ok(ipcSrc.includes('workspaceTrustRegistry().remember(workspaceRoot)'),
    'createSession 过闸后才登记会话 root');
  assert.ok(policySrc.includes('resolveCreateSessionWorkspaceRoot'),
    '策略模块必须导出 createSession 信任解析');
  assert.equal(policySrc.includes('listSessions'), false,
    '策略模块不得再把所有 session.workspaceRoot 汇总为可信');
  assert.ok(policySrc.includes("!env.ELECTRON_USER_DATA_DIR || env.ACF_FORCE_WIZARD !== '1'"),
    'E2E 测试专用注入必须由隔离 userData + 强制向导双环境变量共同门控');
  assert.ok(policySrc.includes('path.relative(path.resolve(os.tmpdir()), resolved)'),
    'E2E 注入只认 os.tmpdir() 内的 root');

  // R33：reveal / revertFile / rewindToCheckpoint 三处绕闸必须统一走 resolveIpcWorkspaceRoot；
  // reveal 不再 openPath，openWorkspaceFolder 也要经同一信任闸 + 目录后缀闸。
  assert.equal(ipcSrc.includes('session.workspaceRoot'), false,
    'R33：ipc.ts 不得再直接用 session.workspaceRoot 绕过可信 root 校验');
  const revealBlock = ipcSrc.slice(
    ipcSrc.indexOf("ipcMain.handle('localAgent:revealWorkspacePath'"),
    ipcSrc.indexOf("ipcMain.handle('localAgent:pickWorkspace'"),
  );
  assert.ok(revealBlock.includes('resolveIpcWorkspaceRoot({ sessionId }, deps)'),
    'reveal handler 的 root 必须走 resolveIpcWorkspaceRoot');
  assert.ok(revealBlock.includes('shell.showItemInFolder(target)'),
    'reveal 必须使用只定位不执行的 showItemInFolder');
  assert.equal(revealBlock.includes('shell.openPath'), false, 'reveal 不得再调用 shell.openPath');
  const openFolderBlock = ipcSrc.slice(
    ipcSrc.indexOf("ipcMain.handle('localAgent:openWorkspaceFolder'"),
    ipcSrc.indexOf("ipcMain.handle('localAgent:removeRecentWorkspace'"),
  );
  assert.ok(openFolderBlock.includes('openWorkspaceFolderFromIpc'),
    'openWorkspaceFolder 必须走带目录后缀闸的入口');
  assert.ok(openFolderBlock.includes('resolveIpcWorkspaceRoot({ workspaceRoot: rawRoot }, deps)'),
    'openWorkspaceFolder 必须先过 resolveIpcWorkspaceRoot');
  const revertBlock = ipcSrc.slice(
    ipcSrc.indexOf("ipcMain.handle('localAgent:revertFile'"),
    ipcSrc.indexOf("ipcMain.handle('localAgent:rewindToCheckpoint'"),
  );
  assert.ok(revertBlock.includes('resolveIpcWorkspaceRoot({ sessionId }, deps)'),
    'revertFile 的 root 必须走 resolveIpcWorkspaceRoot');
  assert.ok(revertBlock.includes('revertFileFromIpc'),
    'revertFile 必须走过信任闸的主进程入口');
  const rewindBlock = ipcSrc.slice(
    ipcSrc.indexOf("ipcMain.handle('localAgent:rewindToCheckpoint'"),
    ipcSrc.indexOf("ipcMain.handle('localAgent:getConnectionStatus'"),
  );
  assert.ok(rewindBlock.includes('resolveIpcWorkspaceRoot({ sessionId }, deps)'),
    'rewindToCheckpoint 的 root 必须走 resolveIpcWorkspaceRoot');
  assert.ok(rewindBlock.includes('rewindToCheckpointFromIpc'),
    'rewindToCheckpoint 必须走先过信任闸的主进程入口');

  // R33：testProvider SSRF 闸复核——IPC 必须把出网目标交给带闸的 testLocalProvider。
  const testProviderBlock = ipcSrc.slice(
    ipcSrc.indexOf("ipcMain.handle('localAgent:testProvider'"),
    ipcSrc.indexOf("ipcMain.handle('localAgent:listWorkspaceFiles'"),
  );
  assert.ok(testProviderBlock.includes('testLocalProvider(new ConfigStore()'),
    'testProvider 必须经带 SSRF 闸的 testLocalProvider');
  assert.equal(testProviderBlock.includes('fetch('), false,
    'testProvider handler 不得自行发起 fetch');
}

/** R30 createSession 拒绝/放行矩阵；存量 session root 与 E2E 注入同闸验证。 */
async function trustRootMatrixSelftest(
  root: string,
  outside: string,
  sessionRoot: string,
  base: string,
): Promise<void> {
  const trustedForCreate = [root];
  assert.equal(resolveCreateSessionWorkspaceRoot(root, trustedForCreate), path.resolve(root));
  assert.equal(resolveCreateSessionWorkspaceRoot(`${root}/`, trustedForCreate), path.resolve(root));
  await assert.rejects(
    Promise.resolve().then(() => resolveCreateSessionWorkspaceRoot(outside, trustedForCreate)),
    /trusted/,
    '任意新 root 必须拒绝',
  );
  await assert.rejects(
    Promise.resolve().then(() => resolveCreateSessionWorkspaceRoot(`${root}/../outside`, trustedForCreate)),
    /traversal/,
    '路径穿越写法的 root 必须拒绝',
  );
  // Windows 上 path.resolve('/etc') 会落到当前盘根 C:\etc（不在系统目录黑名单），
  // 故取各平台真实受保护系统根做「脏登记」断言，保持安全契约跨平台一致。
  const dirtySystemRoot = process.platform === 'win32' ? 'C:/Windows' : '/etc';
  await assert.rejects(
    Promise.resolve().then(() =>
      resolveCreateSessionWorkspaceRoot(dirtySystemRoot, [root, dirtySystemRoot])),
    /system directory/,
    '即使脏登记把系统根列入，也必须拒绝',
  );
  await assert.rejects(
    Promise.resolve().then(() => resolveCreateSessionWorkspaceRoot('relative/path', [root])),
    /absolute/,
    '相对路径不得当成可信 root',
  );
  // 存量会话分支：同一信任闸；伪造的 session.workspaceRoot 不得无条件信任。
  assert.equal(resolveTrustedSessionWorkspaceRoot(sessionRoot, [sessionRoot]), path.resolve(sessionRoot));
  assert.throws(() => resolveTrustedSessionWorkspaceRoot(outside, [sessionRoot]), /trusted/);
  assert.throws(() => resolveTrustedSessionWorkspaceRoot(dirtySystemRoot, [dirtySystemRoot]), /system directory/);

  // E2E 测试专用注入：双环境变量 + 临时目录才放行 createSession，且不放宽读通道。
  const prevUserData = process.env.ELECTRON_USER_DATA_DIR;
  const prevWizard = process.env.ACF_FORCE_WIZARD;
  try {
    process.env.ELECTRON_USER_DATA_DIR = path.join(base, 'e2e-userdata');
    process.env.ACF_FORCE_WIZARD = '1';
    const e2eDeps = {
      getRecentWorkspaces: () => [],
      getTrustedSessionRoots: () => [],
      getSession: async () => null,
    };
    assert.equal(
      await resolveCreateSessionWorkspaceRootFromIpc(
        { goal: 'g', workspaceRoot: outside, model: 'm' },
        e2eDeps,
      ),
      path.resolve(outside),
      'E2E 双环境变量下允许临时 root 建会话',
    );
    await assert.rejects(
      resolveIpcWorkspaceRoot({ workspaceRoot: outside }, e2eDeps),
      /trusted/,
      'E2E 注入不得放宽无 sessionId 读通道',
    );
    delete process.env.ACF_FORCE_WIZARD;
    await assert.rejects(
      resolveCreateSessionWorkspaceRootFromIpc(
        { goal: 'g', workspaceRoot: outside, model: 'm' },
        e2eDeps,
      ),
      /trusted/,
      '只设隔离 userData 不得注入信任',
    );
  } finally {
    if (prevUserData === undefined) delete process.env.ELECTRON_USER_DATA_DIR;
    else process.env.ELECTRON_USER_DATA_DIR = prevUserData;
    if (prevWizard === undefined) delete process.env.ACF_FORCE_WIZARD;
    else process.env.ACF_FORCE_WIZARD = prevWizard;
  }
}

async function main(): Promise<void> {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'local-workspace-selftest-'));
  try {
    const root = path.join(base, 'workspace');
    const outside = path.join(base, 'outside');
    fs.mkdirSync(path.join(root, 'src'), { recursive: true });
    fs.mkdirSync(path.join(root, 'node_modules', 'pkg'), { recursive: true });
    fs.mkdirSync(path.join(root, '.git'), { recursive: true });
    fs.mkdirSync(outside, { recursive: true });
    fs.writeFileSync(path.join(root, 'src', 'a.ts'), 'export const a = 1;\n');
    fs.writeFileSync(path.join(root, 'README.md'), 'hello');
    fs.writeFileSync(path.join(root, '.env'), 'SECRET=1');
    fs.writeFileSync(path.join(root, 'node_modules', 'pkg', 'index.js'), 'module.exports=1');
    fs.writeFileSync(path.join(root, '.git', 'config'), '[core]');
    fs.writeFileSync(path.join(root, 'big.bin'), Buffer.alloc(2 * 1024 * 1024 + 1));
    fs.writeFileSync(path.join(root, 'huge.txt'), 'x'.repeat(64 * 1024 + 1));
    fs.writeFileSync(path.join(outside, 'secret.txt'), 'outside content');
    fs.writeFileSync(path.join(base, 'outside.txt'), 'parent content');
    fs.symlinkSync(outside, path.join(root, 'link'));
    fs.mkdirSync(path.join(root, 'zzmany'), { recursive: true });
    for (let i = 0; i < 250; i++) fs.writeFileSync(path.join(root, 'zzmany', `f${String(i).padStart(3, '0')}.txt`), '');

    // 1. 列表：相对路径、排除隐藏/node_modules/.git/>2MB、≤200
    const files = listWorkspaceFiles(root);
    assert.ok(files.includes('src/a.ts'), '应包含普通文件');
    assert.ok(files.includes('README.md'));
    assert.equal(files.some((f) => f.startsWith('.')), false, '隐藏文件不得出现');
    assert.equal(files.some((f) => f.includes('node_modules') || f.includes('.git')), false);
    assert.equal(files.includes('big.bin'), false, '>2MB 文件不得出现');
    assert.equal(files.every((f) => !path.isAbsolute(f) && !f.includes(':') && !f.includes('\\')), true);
    assert.ok(files.length <= 200, `列表上限 200，实际 ${files.length}`);
    assert.deepEqual([...files], [...files].sort(), '结果稳定排序');
    assert.equal(files.truncated, true, '250+ 个候选必须标记截断');
    assert.ok((files.total ?? 0) > 200, 'total 必须是全量命中数，不是列表长度');

    // 1b. DL-18：199/200/201/260/500 边界 + 排序后截断 + 元信息跨 structuredClone
    for (const count of [199, 200, 201, 260, 500]) {
      const d = fs.mkdtempSync(path.join(os.tmpdir(), `local-ws-cap-${count}-`));
      try {
        for (let i = 0; i < count; i++) fs.writeFileSync(path.join(d, `f${String(i).padStart(3, '0')}.txt`), 'x');
        const list = listWorkspaceFiles(d);
        assert.equal(list.length, Math.min(count, 200), `${count} 文件应返回 min(count,200) 条`);
        assert.equal(list.truncated, count > 200, `${count} 文件 truncated 判定`);
        assert.equal(list.total, count, `${count} 文件 total 必须为真数`);
        assert.equal(list[0], 'f000.txt', '排序后截断：首条必须是排序最小的路径');
        if (count === 260) {
          const cloned = structuredClone(list) as typeof list;
          assert.equal(cloned.truncated, true, '可枚举元信息必须跨 structuredClone（IPC 前提）');
          assert.equal(cloned.total, 260, 'total 必须跨 structuredClone');
        }
      } finally {
        fs.rmSync(d, { recursive: true, force: true });
      }
    }
    {
      // 排序后截断：DFS 先塞满 250 个 a* 文件，关键产物在 zdir 里；默认 200 必须
      // 仍按全局排序取前 200（而不是 DFS 先到先得），提高上限后才能拿到 zdir。
      const d = fs.mkdtempSync(path.join(os.tmpdir(), 'local-ws-order-'));
      try {
        for (let i = 0; i < 250; i++) fs.writeFileSync(path.join(d, `a${String(i).padStart(3, '0')}.txt`), 'x');
        fs.mkdirSync(path.join(d, 'zdir'));
        fs.writeFileSync(path.join(d, 'zdir', 'important.txt'), 'x');
        const narrow = listWorkspaceFiles(d);
        assert.equal(narrow[0], 'a000.txt');
        assert.equal(narrow.total, 251);
        assert.equal(narrow.truncated, true);
        assert.equal(narrow.includes('zdir/important.txt'), false, '默认 200 条不含排序最末的产物');
        const wide = listWorkspaceFiles(d, 500);
        assert.ok(wide.includes('zdir/important.txt'), '上限 500 时必须包含排序靠后的产物');
        assert.equal(wide.truncated, false);
        const clamped = listWorkspaceFiles(d, 9999);
        assert.equal(clamped.length, 251, '注入值超过硬顶 500 时按 500 处理（此处共 251 个文件）');
      } finally {
        fs.rmSync(d, { recursive: true, force: true });
      }
    }

    // 1c/1d. R20：showHidden 默认不变 + 显式放行；IPC 只认严格布尔 true。
    await testShowHidden(outside);

    // 2. 读取正常
    const source = 'export const a = 1;\n';
    assert.deepEqual(
      readWorkspaceFile(root, 'src/a.ts'),
      { path: 'src/a.ts', content: source, size: Buffer.byteLength(source, 'utf8') },
    );

    // 3. .. 逃逸拒绝
    assert.throws(() => readWorkspaceFile(root, '../outside.txt'), /traversal|escapes/);
    // 4. 绝对路径拒绝
    assert.throws(() => readWorkspaceFile(root, path.join(outside, 'secret.txt')), /absolute/);
    assert.throws(() => readWorkspaceFile(root, 'C:\\windows\\win.ini'), /absolute/);
    // 5. 符号链接逃逸拒绝
    assert.throws(() => readWorkspaceFile(root, 'link/secret.txt'), /symbolic|escapes/);
    // 6. 大小上限 64KB
    assert.throws(() => readWorkspaceFile(root, 'huge.txt'), /too large/);
    // 7. 不存在的文件拒绝
    assert.throws(() => readWorkspaceFile(root, 'no-such.txt'), /not found/);

    // 8. P2-B：无 sessionId 时 workspaceRoot 必须命中可信白名单；系统目录兜底拒绝。
    //    反证：`{workspaceRoot:'/', path:'etc/passwd'}` 这类调用必须在读文件前被拒。
    const sessionRoot = path.join(base, 'session-workspace');
    fs.mkdirSync(sessionRoot, { recursive: true });
    fs.writeFileSync(path.join(sessionRoot, 'note.txt'), 'session root');
    const trustedRoots = [root, sessionRoot];

    // 8a. 系统目录根识别（含 Windows 形态与盘符根）；只拒根本身，不误伤其子目录。
    for (const denied of ['/', '/etc', '/etc/', '/usr', '/bin', '/System', '/Library', 'C:\\Windows', 'C:/Windows/', 'D:\\']) {
      assert.equal(isSystemRootPath(denied), true, `系统根必须识别: ${denied}`);
    }
    assert.equal(isSystemRootPath(root), false, '普通目录不是系统根');
    assert.equal(isSystemRootPath('/etc/project'), false, '系统根的子目录不按根处理（由白名单决定）');

    // 8b. 白名单命中：路径规范化（尾斜杠 / `..`）后全等；不在白名单的 /tmp 拒绝。
    assert.equal(isTrustedWorkspaceRoot(root, trustedRoots), true);
    assert.equal(isTrustedWorkspaceRoot(root + path.sep, trustedRoots), true);
    assert.equal(isTrustedWorkspaceRoot(path.join(root, 'src', '..'), trustedRoots), true);
    assert.equal(isTrustedWorkspaceRoot('/tmp', trustedRoots), false, '未在白名单的 /tmp 必须拒绝');
    assert.equal(isTrustedWorkspaceRoot('/etc', trustedRoots), false);
    assert.equal(isTrustedWorkspaceRoot('', trustedRoots), false, '空 root 不可信');
    assert.equal(resolveNoSessionWorkspaceRoot(root, trustedRoots), path.resolve(root));
    // 平台相关的系统根：POSIX 用 /、/etc；Windows 用 C:\Windows、盘符根
    // （Windows 上 path.resolve('/etc') 会落到 C:\etc，那是普通目录，不该按系统根拒）。
    const systemRoots = process.platform === 'win32'
      ? ['C:\\Windows', 'D:\\']
      : ['/', '/etc'];
    for (const denied of systemRoots) {
      assert.throws(() => resolveNoSessionWorkspaceRoot(denied, trustedRoots), /system directory/);
    }
    assert.throws(() => resolveNoSessionWorkspaceRoot('/tmp', trustedRoots), /trusted/);
    // 即使脏历史把系统根误列进白名单，黑名单兜底仍拒绝（防御纵深）。
    const dirtyRoot = systemRoots[systemRoots.length - 1];
    assert.throws(
      () => resolveNoSessionWorkspaceRoot(dirtyRoot, [...trustedRoots, dirtyRoot]),
      /system directory/,
    );
    // 符号链接指向系统目录：字面路径在白名单里也必须按 realpath 真身拒绝。
    // Windows 无 /etc，且开发者模式符号链接权限不稳定，该子例仅在 POSIX 跑。
    const systemLink = path.join(base, 'system-link');
    if (process.platform !== 'win32') {
      fs.symlinkSync('/etc', systemLink);
      assert.throws(
        () => resolveNoSessionWorkspaceRoot(systemLink, [...trustedRoots, systemLink]),
        /system directory/,
      );
    }

    // 8c. 可信来源汇总：recentWorkspaces + 已登记会话 root；绝不扫描任意 session.workspaceRoot。
    const collected = await collectTrustedWorkspaceRoots({
      getRecentWorkspaces: () => [root],
      getTrustedSessionRoots: async () => [sessionRoot, ''],
    });
    assert.deepEqual(collected, [root, sessionRoot], '只收非空且已登记的 root');
    const fallback = await collectTrustedWorkspaceRoots({
      getRecentWorkspaces: () => { throw new Error('config broken'); },
      getTrustedSessionRoots: async () => [sessionRoot],
    });
    assert.deepEqual(fallback, [sessionRoot], '配置读取失败时仍可用已登记 root');
    const failClosed = await collectTrustedWorkspaceRoots({
      getRecentWorkspaces: () => { throw new Error('config broken'); },
      getTrustedSessionRoots: async () => { throw new Error('registry broken'); },
    });
    assert.deepEqual(failClosed, [], '两源都失败 ⇒ 空白名单（fail-closed）');
    const noSessionScan = await collectTrustedWorkspaceRoots({
      getRecentWorkspaces: () => [],
      getTrustedSessionRoots: () => [],
    });
    assert.deepEqual(noSessionScan, [], '未登记的会话 root 不得进入可信列表');

    // 8c-2. R30 createSession 拒绝/放行矩阵 + 存量会话分支 + E2E 注入（见 helper）。
    await trustRootMatrixSelftest(root, outside, sessionRoot, base);

    // 8d. IPC 入口形状反证：坏 root 在 readWorkspaceFile 之前被拒（不读文件）。
    let readAttempted = false;
    const readViaIpcShape = async (workspaceRoot: string): Promise<string> => {
      const trusted = await collectTrustedWorkspaceRoots({
        getRecentWorkspaces: () => [root],
        getTrustedSessionRoots: async () => [],
      });
      const resolved = resolveNoSessionWorkspaceRoot(workspaceRoot, trusted);
      readAttempted = true; // 只有过了 root 闸才会走到真正的文件读取
      return readWorkspaceFile(resolved, 'README.md').content;
    };
    await assert.rejects(readViaIpcShape('/'), /system directory/);
    await assert.rejects(readViaIpcShape(dirtyRoot), /system directory/);
    await assert.rejects(readViaIpcShape('/tmp'), /trusted/);
    assert.equal(readAttempted, false, '被拒 root 不得触发任何文件读取');
    assert.equal(await readViaIpcShape(root), 'hello', '白名单内正常 root 仍可读');

    // 8e. workspace.ts 自身兜底：即使绕过 IPC 直接传系统根，也拒绝读/列。
    assert.throws(() => readWorkspaceFile('/', 'etc/passwd'), /system directory/);
    assert.throws(() => readWorkspaceFile(dirtyRoot, 'passwd'), /system directory/);
    assert.throws(() => listWorkspaceFiles('/'), /system directory/);
    if (process.platform !== 'win32') {
      assert.throws(() => readWorkspaceFile(systemLink, 'passwd'), /system directory/,
        '符号链接指向 /etc 时 readWorkspaceFile 也必须拒绝');
    }

    // 8f. 真实 IPC 入口函数（注入替身，不碰 Electron 单例）：
    //     无 sessionId 只认白名单；sessionId 路径也必须以已登记 root 为信任前提。
    const ipcDeps = {
      getRecentWorkspaces: () => [root],
      getTrustedSessionRoots: async () => [sessionRoot],
      getSession: async (id: string) => (id === 'sess-1' ? { workspaceRoot: sessionRoot } : null),
    };
    await assert.rejects(resolveIpcWorkspaceRoot({ workspaceRoot: '/' }, ipcDeps), /system directory/);
    await assert.rejects(resolveIpcWorkspaceRoot({ workspaceRoot: dirtyRoot }, ipcDeps), /system directory/);
    await assert.rejects(resolveIpcWorkspaceRoot({ workspaceRoot: '/tmp' }, ipcDeps), /trusted/);
    assert.equal(await resolveIpcWorkspaceRoot({ workspaceRoot: root }, ipcDeps), path.resolve(root));
    assert.equal(await resolveIpcWorkspaceRoot({ sessionId: 'sess-1' }, ipcDeps), sessionRoot);
    await assert.rejects(
      resolveIpcWorkspaceRoot({ sessionId: 'sess-1', workspaceRoot: root }, ipcDeps),
      /mismatch/,
    );
    await assert.rejects(resolveIpcWorkspaceRoot({ sessionId: 'missing' }, ipcDeps), /invalid session/);
    // 历史会话若被写进系统根（脏数据），会话通道同样拒绝。
    await assert.rejects(
      resolveIpcWorkspaceRoot({ sessionId: 'bad-root' }, {
        ...ipcDeps,
        // Windows 上 path.resolve('/etc') 落到 C:\etc（非系统根），须用真实系统根。
        getSession: async () => ({
          workspaceRoot: process.platform === 'win32' ? 'C:/Windows' : '/etc',
        }),
      }),
      /system directory/,
    );
    // 伪造 session.workspaceRoot：未登记、非系统目录也必须拒绝。
    await assert.rejects(
      resolveIpcWorkspaceRoot({ sessionId: 'forged' }, {
        ...ipcDeps,
        getSession: async () => ({ workspaceRoot: outside }),
      }),
      /trusted/,
      '未登记的存量 session root 必须拒绝',
    );
    // createSession IPC 真源：合法 pick root 放行；任意 root / 伪造父会话 root 拒绝。
    assert.equal(
      await resolveCreateSessionWorkspaceRootFromIpc({ goal: 'g', workspaceRoot: root, model: 'm' }, ipcDeps),
      path.resolve(root),
    );
    await assert.rejects(
      resolveCreateSessionWorkspaceRootFromIpc({ goal: 'g', workspaceRoot: outside, model: 'm' }, ipcDeps),
      /trusted/,
    );
    await assert.rejects(
      resolveCreateSessionWorkspaceRootFromIpc(
        { goal: 'g', workspaceRoot: root, model: 'm', parentId: 'forged-parent' },
        {
          ...ipcDeps,
          getSession: async (id: string) => (
            id === 'forged-parent' ? { workspaceRoot: outside } : { workspaceRoot: sessionRoot }
          ),
        },
      ),
      /trusted/,
      '子会话父 root 未登记时同样拒绝',
    );
    // 9. DL-20：二进制文件在桥返回带 binary/omittedReason，正文保留供预览判据使用。
    const binaryBytes = Buffer.from([0x00, 0x01, 0x02, 0x50, 0x4e, 0x47, 0x03]);
    fs.writeFileSync(path.join(root, 'image.bin'), binaryBytes);
    const binaryRead = readWorkspaceFile(root, 'image.bin');
    assert.equal(binaryRead.binary, true, 'NUL 必须标 binary');
    assert.equal(binaryRead.omittedReason, 'binary', '省略原因必须是机读标签');
    assert.equal(binaryRead.size, binaryBytes.length);
    assert.ok(binaryRead.content.length > 0, '正文仍留在桥里，预览侧据此显示「二进制」');
    // 普通文本必须零增量（第 2 组 deepEqual 已钉住三字段形状）。
    const textRead = readWorkspaceFile(root, 'README.md');
    assert.equal(textRead.binary, undefined, '普通文本不得误标 binary');
    assert.equal(textRead.omittedReason, undefined, '普通文本不得带省略原因');

    watchSelftest();
    trustRootWiringSelftest();
    await testListWorkspaceDir(outside);
    await testWorkspaceListSingleResolve(outside);
    console.log('local-agent/workspace selftest ok (12 groups, incl. R20/R26 watcher/R29 lazy dir)');
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
}

/** R29：单层目录懒加载（空目录 / 隐藏 / 越界 relDir / 上限 / 符号链接 / IPC 严格布尔）。 */
async function testListWorkspaceDir(outside: string): Promise<void> {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'local-ws-dir-'));
  try {
    for (const dir of ['src/nested', 'empty', '.github', '.git', 'node_modules/pkg', 'dist', 'build', 'many']) {
      fs.mkdirSync(path.join(d, dir), { recursive: true });
    }
    fs.writeFileSync(path.join(d, 'README.md'), 'hello');
    fs.writeFileSync(path.join(d, 'src', 'a.ts'), 'export const a = 1;\n');
    fs.writeFileSync(path.join(d, 'src', 'nested', 'b.ts'), 'b');
    fs.writeFileSync(path.join(d, '.env'), 'SECRET=1');
    fs.writeFileSync(path.join(d, '.github', 'config.yml'), 'name: ci\n');
    fs.writeFileSync(path.join(d, '.git', 'config'), '[core]');
    fs.writeFileSync(path.join(d, 'node_modules', 'pkg', 'index.js'), '1');
    fs.writeFileSync(path.join(d, 'dist', 'bundle.js'), '1');
    fs.writeFileSync(path.join(d, 'build', 'out.js'), '1');
    fs.writeFileSync(path.join(d, 'big.bin'), Buffer.alloc(WORKSPACE_FILE_MAX_BYTES + 1));
    fs.symlinkSync(outside, path.join(d, 'link'));
    fs.symlinkSync(path.join(d, 'src'), path.join(d, 'srclink'));
    for (let i = 0; i < 250; i++) fs.writeFileSync(path.join(d, 'many', `f${String(i).padStart(3, '0')}.txt`), '');

    const root = listWorkspaceDir(d);
    assert.deepEqual(root.entries.map((e) => e.path), ['README.md', 'build', 'dist', 'empty', 'many', 'src'],
      '根目录只列直接子项：空目录可见、隐藏项/符号链接/超限文件不列（与全量列表同口径）');
    assert.deepEqual(root.entries.map((e) => e.type), ['file', 'dir', 'dir', 'dir', 'dir', 'dir']);
    assert.equal(root.entries[0].name, 'README.md');
    assert.equal(root.entries[0].size, 5, '文件带 size');
    assert.equal(root.entries[1].size, undefined, '目录不带 size');
    assert.equal(root.total, 6);
    assert.equal(root.truncated, false);
    assert.equal(JSON.stringify(root).includes(d), false, '目录列举不得泄漏绝对路径');
    assert.equal(root.entries.every((e) => !path.isAbsolute(e.path) && !e.path.includes('\\') && !e.path.includes(':')), true);

    const src = listWorkspaceDir(d, 'src');
    assert.deepEqual(src.entries.map((e) => e.path), ['src/a.ts', 'src/nested'], '只列 relDir 的直接子项');
    assert.deepEqual(src.entries.map((e) => e.name), ['a.ts', 'nested']);
    assert.equal(src.entries[0].size, Buffer.byteLength('export const a = 1;\n', 'utf8'));
    assert.deepEqual(listWorkspaceDir(d, 'empty').entries, [], '空目录返回空数组而不是省略');
    assert.equal(listWorkspaceDir(d, 'empty').total, 0);
    assert.deepEqual(listWorkspaceDir(d, 'src/nested').entries.map((e) => e.path), ['src/nested/b.ts']);
    assert.deepEqual(listWorkspaceDir(d, 'src\\nested').entries.map((e) => e.path), ['src/nested/b.ts'], '反斜杠 relDir 归一化');

    const hidden = listWorkspaceDir(d, '', undefined, true);
    const hiddenPaths = hidden.entries.map((e) => e.path);
    assert.ok(hiddenPaths.includes('.env'), 'showHidden=true 放行隐藏文件');
    assert.ok(hiddenPaths.includes('.github'), 'showHidden=true 放行隐藏目录');
    for (const reserved of ['.git', 'node_modules', 'dist', 'build', 'link', 'srclink']) {
      assert.equal(hiddenPaths.includes(reserved), false, `showHidden=true 仍排除 ${reserved}`);
    }
    assert.deepEqual(listWorkspaceDir(d, '.github', undefined, true).entries.map((e) => e.path), ['.github/config.yml']);
    assert.deepEqual(listWorkspaceDir(d, '.github').entries, [], 'showHidden=false 显式隐藏 relDir 不泄漏子项');
    assert.deepEqual(listWorkspaceDir(d, '.git', undefined, true).entries, [], '保留目录 relDir 永远为空');
    assert.deepEqual(listWorkspaceDir(d, 'node_modules', undefined, true).entries, []);

    for (const bad of ['../', '../outside', 'src/../../x', '/etc', 'C:\\Windows', 'src/a.ts', 'missing', 'link', 'srclink']) {
      assert.throws(() => listWorkspaceDir(d, bad), `越界/非法 relDir 必须拒绝: ${bad}`);
    }
    assert.throws(() => listWorkspaceDir(d, 42 as unknown as string), /invalid relative directory/);
    assert.throws(() => listWorkspaceDir('/', ''), /system directory/, '系统根不得作为工作区根');

    const many = listWorkspaceDir(d, 'many');
    assert.equal(many.entries.length, 200, '单层上限 200');
    assert.equal(many.total, 250, 'total 为过滤后的全量直接子项数');
    assert.equal(many.truncated, true);
    assert.equal(many.entries[0].name, 'f000.txt', '按名称稳定排序后截断');
    assert.equal(many.entries[199].name, 'f199.txt');
    const clamped = listWorkspaceDir(d, 'many', 9999);
    assert.equal(clamped.entries.length, 250, '注入值超过硬顶 500 时按 500 处理（此处共 250）');
    assert.equal(clamped.truncated, false);

    const deps = {
      getRecentWorkspaces: () => [d],
      getTrustedSessionRoots: async () => [],
      getSession: async (id: string) => (id === 'sess-1' ? { workspaceRoot: d } : null),
    };
    const viaIpc = await listWorkspaceDirFromIpc({ sessionId: 'sess-1', relDir: 'src' }, deps);
    assert.deepEqual(viaIpc.entries.map((e) => e.path), ['src/a.ts', 'src/nested']);
    assert.deepEqual(
      (await listWorkspaceDirFromIpc({ sessionId: 'sess-1', relDir: '' }, deps)).entries.map((e) => e.path),
      ['README.md', 'build', 'dist', 'empty', 'many', 'src'],
      'relDir 空串 = 根目录',
    );
    assert.ok((await listWorkspaceDirFromIpc({ sessionId: 'sess-1', relDir: '', showHidden: true }, deps))
      .entries.some((e) => e.path === '.env'), 'IPC showHidden===true 放行隐藏项');
    for (const bad of ['true', 1, 0, {}, []]) {
      const res = await listWorkspaceDirFromIpc({ sessionId: 'sess-1', relDir: '', showHidden: bad }, deps);
      assert.equal(res.entries.some((e) => e.path === '.env'), false, `非布尔 showHidden=${String(bad)} 按 false`);
    }
    await assert.rejects(listWorkspaceDirFromIpc({ sessionId: 'sess-1', relDir: '../x' }, deps), /traversal/);
    await assert.rejects(listWorkspaceDirFromIpc({ sessionId: 'sess-1', relDir: 42 }, deps), /invalid relative directory/);
    await assert.rejects(listWorkspaceDirFromIpc({ sessionId: 'missing', relDir: '' }, deps), /invalid session/);
    await assert.rejects(listWorkspaceDirFromIpc({ relDir: '' }, deps), /invalid sessionId/);
    await assert.rejects(listWorkspaceDirFromIpc('sess-1', deps), /invalid input/);

    const ipcSrc = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'main', 'local-agent', 'ipc.ts'), 'utf8');
    assert.ok(ipcSrc.includes("ipcMain.handle('localAgent:listWorkspaceDir'"), '新只读通道已注册');
    assert.ok(ipcSrc.includes('listWorkspaceDirForIpcRequest(input, deps)'), '目录首载走单次解析请求 helper');
    assert.ok(ipcSrc.includes('startWatcher(sessionId, root)'), '目录首载同样启动 watcher（同一 root）');
    const preloadSrc = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'preload', 'index.ts'), 'utf8');
    assert.ok(preloadSrc.includes("ipcRenderer.invoke('localAgent:listWorkspaceDir'"), 'preload 通道接线');
    assert.ok(preloadSrc.includes('projectWorkspaceDirListing(data)'), 'preload 投影接入');
  } finally {
    fs.rmSync(d, { recursive: true, force: true });
  }
}

/** R20：默认与显式 showHidden 的真落盘断言；独立函数避免 selftest 主函数超限。 */
async function testShowHidden(outside: string): Promise<void> {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'local-ws-hidden-'));
  try {
    for (const dir of ['src', '.github', '.git', 'node_modules/pkg', 'dist', 'build']) {
      fs.mkdirSync(path.join(d, dir), { recursive: true });
    }
    fs.writeFileSync(path.join(d, 'src', 'a.ts'), 'export const a = 1;\n');
    fs.writeFileSync(path.join(d, '.env'), 'SECRET=1');
    fs.writeFileSync(path.join(d, '.gitignore'), 'node_modules\n');
    fs.writeFileSync(path.join(d, '.github', 'config.yml'), 'name: ci\n');
    fs.writeFileSync(path.join(d, '.git', 'config'), '[core]');
    fs.writeFileSync(path.join(d, 'node_modules', 'pkg', 'index.js'), 'module.exports=1');
    fs.writeFileSync(path.join(d, 'dist', 'bundle.js'), 'bundle');
    fs.writeFileSync(path.join(d, 'build', 'out.js'), 'out');
    fs.writeFileSync(path.join(d, '.hidden-big.bin'), Buffer.alloc(WORKSPACE_FILE_MAX_BYTES + 1));
    fs.symlinkSync(outside, path.join(d, '.hidden-link'));
    fs.symlinkSync(outside, path.join(d, 'link'));

    const off = listWorkspaceFiles(d);
    assert.equal(off.includes('.env'), false, '默认不得列隐藏文件');
    assert.equal(off.includes('.github/config.yml'), false, '默认不得列隐藏目录内容');
    assert.equal(off.includes('.hidden-big.bin'), false, '默认不得列隐藏的超限文件');
    assert.ok(off.includes('src/a.ts'), '默认仍列普通文件');

    const on = listWorkspaceFiles(d, undefined, true);
    assert.ok(on.includes('.env'), 'showHidden=true 必须包含 .env');
    assert.ok(on.includes('.github/config.yml'), 'showHidden=true 必须递归隐藏目录');
    assert.ok(on.includes('.gitignore'), 'showHidden=true 必须包含隐藏文件 .gitignore');
    assert.ok(on.includes('src/a.ts'), '普通文件不受 showHidden 影响');
    for (const reserved of ['.git/config', 'node_modules/pkg/index.js', 'dist/bundle.js', 'build/out.js']) {
      assert.equal(on.includes(reserved), false, `showHidden=true 仍必须排除 ${reserved}`);
    }
    assert.equal(on.includes('link') || on.some((f) => f.includes('.hidden-link')), false,
      'showHidden=true 也不得跟随或列出符号链接');
    assert.equal(on.includes('.hidden-big.bin'), false, '隐藏的超限文件仍按 2MB 跳过');
    assert.equal(on.total, 4, 'total 只计可见且未超限的 4 个文件');
    assert.equal(on.truncated, false);
    assert.deepEqual([...on], [...on].sort(), 'showHidden 结果仍稳定排序');

    const capped = listWorkspaceFiles(d, 2, true);
    assert.equal(capped.length, 2, 'showHidden 不改变 max 截断');
    assert.deepEqual([...capped], ['.env', '.github/config.yml'], '仍按全局排序取前 N');
    assert.equal(capped.total, 4, 'truncated 判定仍基于全量命中');
    assert.equal(capped.truncated, true);
    const clamped = listWorkspaceFiles(d, 9999, true);
    assert.equal(clamped.length, 4, 'showHidden 不绕过 500 硬顶（此处共 4 个）');
    // 默认 max/total/truncated 与显式 false 完全一致（旧路径不变）。
    const legacy = listWorkspaceFiles(d);
    const explicitOff = listWorkspaceFiles(d, undefined, false);
    assert.deepEqual([...legacy], [...explicitOff], '显式 false 与旧两参调用结果一致');
    assert.equal(legacy.total, explicitOff.total);
    assert.equal(legacy.truncated, explicitOff.truncated);

    // 1d. R20 IPC：对象 showHidden===true 才生效；字符串旧输入/非布尔按 false。
    const deps = {
      getRecentWorkspaces: () => [d],
      getTrustedSessionRoots: async () => [],
      getSession: async (id: string) => (id === 'sess-1' ? { workspaceRoot: d } : null),
    };
    const viaIpcOn = await listWorkspaceFilesFromIpc({ sessionId: 'sess-1', showHidden: true }, deps);
    assert.ok(viaIpcOn.includes('.env'), 'IPC showHidden===true 必须放行隐藏文件');
    assert.equal(viaIpcOn.some((f) => f.startsWith('.git/')), false, 'IPC 仍不得放行 .git');
    assert.equal((await listWorkspaceFilesFromIpc({ sessionId: 'sess-1' }, deps)).includes('.env'), false,
      '对象缺 showHidden 按 false');
    for (const bad of ['true', 1, 0, {}, [], null] as const) {
      const viaIpcBad = await listWorkspaceFilesFromIpc({ sessionId: 'sess-1', showHidden: bad }, deps);
      assert.equal(viaIpcBad.includes('.env'), false, `非布尔 showHidden=${String(bad)} 必须按 false`);
    }
    assert.equal(
      (await listWorkspaceFilesFromIpc({ sessionId: 'sess-1', showHidden: false }, deps)).includes('.env'),
      false,
      'showHidden=false 按 false',
    );
  } finally {
    fs.rmSync(d, { recursive: true, force: true });
  }
}

/** R34 P2-8：listWorkspace* 请求只解析一次 root；string 契约已删且非法 root 不 walk。 */
async function testWorkspaceListSingleResolve(outside: string): Promise<void> {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'local-ws-once-'));
  try {
    fs.mkdirSync(path.join(d, 'src'));
    fs.writeFileSync(path.join(d, 'src', 'a.ts'), 'a');
    fs.writeFileSync(path.join(d, 'README.md'), 'hello');
    let sessionReads = 0;
    const deps = {
      getRecentWorkspaces: () => [d],
      getTrustedSessionRoots: async () => [],
      getSession: async (id: string) => {
        sessionReads += 1;
        return id === 'sess-1' ? { workspaceRoot: d } : null;
      },
    };
    const watched: Array<{ sessionId: string; root: string }> = [];
    const startWatcher = (sessionId: string, root: string): void => { watched.push({ sessionId, root }); };

    const files = await listWorkspaceFilesForIpcRequest({ sessionId: 'sess-1' }, deps, startWatcher);
    assert.equal(sessionReads, 1, 'listWorkspaceFiles 一次请求只 getSession 一次（基线 2）');
    assert.ok(files.includes('README.md'));
    assert.deepEqual(watched, [{ sessionId: 'sess-1', root: path.resolve(d) }],
      '文件列表 watcher root 与列表 root 相同');

    sessionReads = 0;
    watched.length = 0;
    const listing = await listWorkspaceDirForIpcRequest({ sessionId: 'sess-1', relDir: '' }, deps, startWatcher);
    assert.equal(sessionReads, 1, 'listWorkspaceDir 一次请求只 getSession 一次（基线 2）');
    assert.ok(listing.entries.some((e) => e.path === 'README.md'));
    assert.deepEqual(watched, [{ sessionId: 'sess-1', root: path.resolve(d) }],
      '目录列表 watcher root 与列表 root 相同');

    // 旧 string 契约已删：string 在 resolve/walk 之前即 invalid；非法 root 同理不 walk / 不建 watcher。
    const mutableFs = nodeFs as unknown as { readdirSync: typeof fs.readdirSync };
    const originalReaddirSync = mutableFs.readdirSync;
    let walkCalls = 0;
    mutableFs.readdirSync = ((...args: Parameters<typeof fs.readdirSync>) => {
      walkCalls += 1;
      return originalReaddirSync(...args);
    }) as typeof fs.readdirSync;
    try {
      // 正向对照：同一 spy 下合法请求必须产生 walk，证明计数确实生效。
      await listWorkspaceFilesForIpcRequest({ sessionId: 'sess-1' }, deps, startWatcher);
      assert.ok(walkCalls > 0, '正向对照：合法请求确实 walk');
      walkCalls = 0;
      sessionReads = 0;
      watched.length = 0;
      await assert.rejects(listWorkspaceFilesForIpcRequest(d, deps, startWatcher), /invalid input/);
      await assert.rejects(listWorkspaceFilesFromIpc(d, deps), /invalid input/);
      await assert.rejects(listWorkspaceDirForIpcRequest(d, deps, startWatcher), /invalid input/);
      assert.equal(sessionReads, 0, 'string 输入不解析 session');
      assert.equal(walkCalls, 0, 'string 输入不 walk');
      assert.deepEqual(watched, [], 'string 输入不建 watcher');

      const denied = { ...deps, getSession: async () => ({ workspaceRoot: outside }) };
      await assert.rejects(listWorkspaceFilesForIpcRequest({ sessionId: 'sess-1' }, denied, startWatcher), /trusted/);
      await assert.rejects(
        listWorkspaceDirForIpcRequest({ sessionId: 'sess-1', relDir: '' }, denied, startWatcher),
        /trusted/,
      );
      assert.equal(walkCalls, 0, '可信闸拒绝非法 root 时不得 walk');
      assert.deepEqual(watched, [], '可信闸拒绝非法 root 时不得建 watcher');
    } finally {
      mutableFs.readdirSync = originalReaddirSync;
    }

    const preloadSrc = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'preload', 'index.ts'), 'utf8');
    const dtsSrc = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'renderer', 'electron-api.d.ts'), 'utf8');
    assert.equal(preloadSrc.includes('input: string | { sessionId?: string'), false, 'preload 不再声明 string 旧契约');
    assert.equal(dtsSrc.includes('input: string | { sessionId?: string'), false, 'd.ts 不再声明 string 旧契约');
    assert.ok(dtsSrc.includes('旧 string=workspaceRoot 契约已删除'), 'd.ts 注释同步收口');
  } finally {
    fs.rmSync(d, { recursive: true, force: true });
  }
}

main().catch((err) => { console.error(err); process.exitCode = 1; });
