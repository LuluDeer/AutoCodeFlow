/** C-FILES 自检：列表/读取/containment 拒绝/大小上限。 */
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { listWorkspaceFiles, readWorkspaceFile } from './workspace';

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

    console.log('local-agent/workspace selftest ok (7 cases)');
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
}

main().catch((err) => { console.error(err); process.exitCode = 1; });
