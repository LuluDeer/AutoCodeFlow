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

    console.log('local-agent/workspace selftest ok (9 groups)');
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
}

main().catch((err) => { console.error(err); process.exitCode = 1; });
