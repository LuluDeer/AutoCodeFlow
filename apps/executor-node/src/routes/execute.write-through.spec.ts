/**
 * P2-C（本轮审计）回归锁：executor 在 workDir 内的写盘落点不得跟随 symlink。
 *
 * 这些用例**不用 jest.mock('fs')**——必须在真实文件系统上建真实软链，才能
 * 证明「写穿被拦住」而不是「mock 返回了 false」。覆盖 execute.ts 内全部
 * writeFileSync / mkdir+chmod 落点：
 *   - glue_script.* 写入（恶意 git repo 可携带）
 *   - .tmp / artifacts 目录创建
 *   - meta/<id>.json(.tmp) 原子写
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  ensurePrivateDirInsideWorkDir,
  writeFileInsideWorkDir,
} from '../workspace';
import {
  writeExecMetaForTest,
  __drainExecMetaWritesForTest,
} from './execute';

describe('P2-C — workDir 写穿（真实文件系统 / 真实 symlink）', () => {
  const itPosix: typeof it = process.platform === 'win32' ? it.skip : it;
  const tempDirs: string[] = [];
  const savedWorkDir = process.env.WORK_DIR;

  function makeWorkDir(): { root: string; workDir: string } {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-p2c-'));
    tempDirs.push(root);
    const workDir = path.join(root, 'work');
    fs.mkdirSync(workDir, { mode: 0o700 });
    return { root, workDir };
  }

  afterEach(() => {
    while (tempDirs.length > 0) {
      fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
    if (savedWorkDir === undefined) delete process.env.WORK_DIR;
    else process.env.WORK_DIR = savedWorkDir;
  });

  itPosix('glue_script 预置为软链：拒绝写入，目标文件字节不变', () => {
    const { root, workDir } = makeWorkDir();
    const outside = path.join(root, 'outside.txt');
    fs.writeFileSync(outside, 'sentinel', 'utf-8');
    const glue = path.join(workDir, 'glue_script.js');
    fs.symlinkSync(outside, glue);

    expect(() => writeFileInsideWorkDir(workDir, glue, 'console.log("pwn")', 0o755))
      .toThrow(/不安全|符号链接|软链/);
    expect(fs.readFileSync(outside, 'utf-8')).toBe('sentinel');
    expect(fs.lstatSync(glue).isSymbolicLink()).toBe(true);
  });

  itPosix('.tmp 预置为指向 workDir 外的软链：拒绝创建/改权限，目标目录权限不变', () => {
    const { root, workDir } = makeWorkDir();
    const outsideDir = path.join(root, 'outside-dir');
    fs.mkdirSync(outsideDir, { mode: 0o755 });
    fs.chmodSync(outsideDir, 0o755);
    const tmp = path.join(workDir, '.tmp');
    fs.symlinkSync(outsideDir, tmp, 'dir');

    expect(() => ensurePrivateDirInsideWorkDir(workDir, tmp, 0o700))
      .toThrow(/不安全|符号链接|软链/);
    expect(fs.statSync(outsideDir).mode & 0o777).toBe(0o755);
    expect(fs.readdirSync(outsideDir)).toEqual([]);
  });

  itPosix('合法路径不被封死：普通 glue 文件可覆盖，.tmp 目录收紧到 0700', () => {
    const { workDir } = makeWorkDir();
    const glue = path.join(workDir, 'glue_script.py');
    fs.writeFileSync(glue, 'old', 'utf-8');

    writeFileInsideWorkDir(workDir, glue, 'print("ok")', 0o755);
    expect(fs.readFileSync(glue, 'utf-8')).toBe('print("ok")');
    expect(fs.statSync(glue).mode & 0o100).toBe(0o100); // 属主可执行位

    const tmp = ensurePrivateDirInsideWorkDir(workDir, path.join(workDir, '.tmp'), 0o700);
    expect(fs.statSync(tmp).isDirectory()).toBe(true);
    expect(fs.statSync(tmp).mode & 0o777).toBe(0o700);
  });

  itPosix('writeExecMeta：预置 <id>.json.tmp 软链指向外部文件时零写穿', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-p2c-meta-'));
    tempDirs.push(root);
    process.env.WORK_DIR = root;
    const metaDir = path.join(root, 'meta');
    fs.mkdirSync(metaDir, { mode: 0o700 });
    const outside = path.join(root, 'outside-meta.txt');
    fs.writeFileSync(outside, 'sentinel', 'utf-8');
    const executionId = 'exec-p2c-meta';
    fs.symlinkSync(outside, path.join(metaDir, `${executionId}.json.tmp`));

    writeExecMetaForTest(executionId, { status: 'failed' });
    await __drainExecMetaWritesForTest();

    expect(fs.readFileSync(outside, 'utf-8')).toBe('sentinel');
    expect(fs.existsSync(path.join(metaDir, `${executionId}.json`))).toBe(false);
    expect(fs.lstatSync(path.join(metaDir, `${executionId}.json.tmp`)).isSymbolicLink()).toBe(true);
  });

  itPosix('writeExecMeta：合法路径正常落盘（tmp→rename 原子写不回退）', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-p2c-meta-ok-'));
    tempDirs.push(root);
    process.env.WORK_DIR = root;
    const executionId = 'exec-p2c-meta-ok';

    writeExecMetaForTest(executionId, { status: 'running', startTime: 1 });
    writeExecMetaForTest(executionId, { status: 'success', endTime: 2 });
    await __drainExecMetaWritesForTest();

    const metaFile = path.join(root, 'meta', `${executionId}.json`);
    expect(JSON.parse(fs.readFileSync(metaFile, 'utf-8'))).toEqual({
      status: 'success',
      startTime: 1,
      endTime: 2,
    });
    expect(fs.existsSync(`${metaFile}.tmp`)).toBe(false);
    expect(fs.statSync(metaFile).mode & 0o777).toBe(0o600);
  });
});
