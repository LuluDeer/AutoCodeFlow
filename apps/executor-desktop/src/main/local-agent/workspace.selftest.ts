/** C-FILES 自检：列表/读取/containment 拒绝/大小上限。 */
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { listWorkspaceFiles, readWorkspaceFile } from './workspace';
import { resolveIpcWorkspaceRoot } from './ipc';
import {
  collectTrustedWorkspaceRoots,
  isSystemRootPath,
  isTrustedWorkspaceRoot,
  resolveNoSessionWorkspaceRoot,
} from './workspace-root-policy';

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
    assert.deepEqual(files, [...files].sort(), '结果稳定排序');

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

    // 8c. 可信来源汇总：recentWorkspaces + 会话记录；单源失败不拖垮另一源。
    const collected = await collectTrustedWorkspaceRoots({
      getRecentWorkspaces: () => [root],
      listSessions: async () => [{ workspaceRoot: sessionRoot }, { workspaceRoot: '' }, {}],
    });
    assert.deepEqual(collected, [root, sessionRoot], '只收非空 workspaceRoot');
    const fallback = await collectTrustedWorkspaceRoots({
      getRecentWorkspaces: () => { throw new Error('config broken'); },
      listSessions: async () => [{ workspaceRoot: sessionRoot }],
    });
    assert.deepEqual(fallback, [sessionRoot], '配置读取失败时仍可用会话记录');
    const failClosed = await collectTrustedWorkspaceRoots({
      getRecentWorkspaces: () => { throw new Error('config broken'); },
      listSessions: async () => { throw new Error('session store broken'); },
    });
    assert.deepEqual(failClosed, [], '两源都失败 ⇒ 空白名单（fail-closed）');

    // 8d. IPC 入口形状反证：坏 root 在 readWorkspaceFile 之前被拒（不读文件）。
    let readAttempted = false;
    const readViaIpcShape = async (workspaceRoot: string): Promise<string> => {
      const trusted = await collectTrustedWorkspaceRoots({
        getRecentWorkspaces: () => [root],
        listSessions: async () => [],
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
    //     无 sessionId 只认白名单；sessionId 路径仍以会话记录为权威且校验系统根。
    const ipcDeps = {
      getRecentWorkspaces: () => [root],
      listSessions: async () => [{ workspaceRoot: sessionRoot }],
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
        getSession: async () => ({ workspaceRoot: '/etc' }),
      }),
      /system directory/,
    );

    console.log('local-agent/workspace selftest ok (8 groups)');
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
}

main().catch((err) => { console.error(err); process.exitCode = 1; });
