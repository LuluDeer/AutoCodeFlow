/**
 * R31 refs（本地数据占用扫描 + 安全清理）自检：真实 node:fs 临时目录。
 * 覆盖：分类字节准确 / 缺失目录为 0 / clean 只删缓存 / 符号链接越界不删 /
 * 释放字节准确 / 失败 best-effort 计数 / 深度与条目上限。
 */
import * as assert from 'node:assert/strict';
import { promises as fsp } from 'node:fs';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  CHROMIUM_CACHE_DIR_NAMES,
  CLEANABLE_STORAGE_CATEGORIES,
  cleanLocalStorageCache,
  DEFAULT_STORAGE_USAGE_LIMITS,
  LOCAL_STORAGE_CLEAN_POLICY,
  scanLocalStorageUsage,
  STORAGE_USAGE_CATEGORIES,
  UV_CACHE_DIR_NAMES,
  type StorageUsageCategory,
  type StorageUsageFs,
} from './storage-usage';

function write(file: string, content: string | Buffer): number {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
  return Buffer.byteLength(content);
}

function symlink(target: string, at: string): void {
  fs.mkdirSync(path.dirname(at), { recursive: true });
  const type = process.platform === 'win32'
    ? (fs.statSync(target).isDirectory() ? 'junction' : 'file')
    : undefined;
  fs.symlinkSync(target, at, type);
}

interface TreeEntry {
  rel: string;
  kind: 'file' | 'dir' | 'link';
  size: number;
}

/** 不跟随符号链接的完整快照（用于断言 scan 只读 / clean 前后差异）。 */
function snapshot(root: string): TreeEntry[] {
  const out: TreeEntry[] = [];
  const walk = (dir: string, rel: string): void => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(dir, entry.name);
      const childRel = rel ? `${rel}/${entry.name}` : entry.name;
      const st = fs.lstatSync(full);
      if (st.isSymbolicLink()) out.push({ rel: childRel, kind: 'link', size: st.size });
      else if (st.isDirectory()) {
        out.push({ rel: childRel, kind: 'dir', size: 0 });
        walk(full, childRel);
      } else out.push({ rel: childRel, kind: 'file', size: st.size });
    }
  };
  walk(root, '');
  return out;
}

type Scan = Awaited<ReturnType<typeof scanLocalStorageUsage>>;

function bytesByCategory(scan: Scan): Record<StorageUsageCategory, number> {
  const map = {} as Record<StorageUsageCategory, number>;
  for (const row of scan.categories) map[row.category] = row.bytes;
  return map;
}

function filesByCategory(scan: Scan): Record<StorageUsageCategory, number> {
  const map = {} as Record<StorageUsageCategory, number>;
  for (const row of scan.categories) map[row.category] = row.files;
  return map;
}

function failingUnlinkFs(failName: string): StorageUsageFs {
  return {
    lstat: (target) => fsp.lstat(target),
    readdir: (target) => fsp.readdir(target, { withFileTypes: true }),
    realpath: (target) => fsp.realpath(target),
    unlink: async (target) => {
      if (path.basename(target) === failName) {
        const err = new Error('simulated EACCES') as NodeJS.ErrnoException;
        err.code = 'EACCES';
        throw err;
      }
      await fsp.unlink(target);
    },
    rmdir: (target) => fsp.rmdir(target),
  };
}

async function main(): Promise<void> {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-storage-usage-'));
  try {
    // ── 1. 真实目录布局：扫描各分类字节数正确、只读、无绝对路径泄漏 ──────────
    const userData = path.join(base, 'user-data');
    const s = {
      config: write(path.join(userData, 'config.json'), '{"executorToken":"enc","workDir":""}'),
      settings: write(path.join(userData, 'settings-resources.json'), '{"version":1,"resources":{}}'),
      trusted: write(path.join(userData, 'local-agent', 'trusted-roots.json'), '{"roots":["/tmp/ws"]}'),
      approval: write(path.join(userData, 'local-agent', 'workspace-approval-rules.json'), '{"rules":[]}'),
      scoped: write(
        path.join(userData, 'local-agent', 'workspace-rules', 'workspace-approval-rules-abc.json'),
        '{"rules":[1]}',
      ),
      sessionIndex: write(path.join(userData, 'local-agent', 'sessions', 'index.json'), '[{"id":"s1"}]'),
      session: write(path.join(userData, 'local-agent', 'sessions', 's1.json'), '{"id":"s1","steps":[]}'),
      log: write(path.join(userData, 'logs', 'executor-2026-12-21.log'), 'log line\n'),
      cacheA: write(path.join(userData, 'Cache', 'Cache_Data', 'f_000001'), Buffer.alloc(100, 1)),
      cacheB: write(path.join(userData, 'Cache', 'Cache_Data', 'f_000002'), Buffer.alloc(23, 2)),
      codeCache: write(path.join(userData, 'Code Cache', 'js', 'index'), Buffer.alloc(41, 3)),
      gpuCache: write(path.join(userData, 'GPUCache', 'data_0'), Buffer.alloc(17, 4)),
      dawnGraphite: write(path.join(userData, 'DawnGraphiteCache', 'data_1'), Buffer.alloc(13, 5)),
      dawnWebGpu: write(path.join(userData, 'DawnWebGPUCache', 'data_2'), Buffer.alloc(11, 6)),
      gpuPersistent: write(path.join(userData, 'GPUPersistentCache', 'GPUCache', 'data_3'), Buffer.alloc(7, 7)),
      interpreter: write(
        path.join(userData, 'interpreters', 'cpython-3.12', 'bin', 'python3'),
        Buffer.alloc(501, 8),
      ),
      uvCache: write(path.join(userData, 'interpreters', '.cache', 'wheels-v5', 'pkg.whl'), Buffer.alloc(61, 9)),
      uvOldCache: write(path.join(userData, 'interpreters', '.uv-cache', 'archive', 'pkg.tar'), Buffer.alloc(29, 10)),
      runtime: write(path.join(userData, 'runtime', 'playwright', '1200', 'chrome'), Buffer.alloc(211, 11)),
      task: write(path.join(userData, 'tasks', 'task-1', 'result.txt'), Buffer.alloc(31, 12)),
    };
    const expectedConfig = s.config + s.settings + s.trusted + s.approval + s.scoped;
    const expectedSessions = s.sessionIndex + s.session;
    const expectedCaches = s.cacheA + s.cacheB + s.codeCache + s.gpuCache
      + s.dawnGraphite + s.dawnWebGpu + s.gpuPersistent + s.uvCache + s.uvOldCache;
    const expectedInterpreters = s.interpreter;
    const expectedRuntime = s.runtime;
    const expectedTasks = s.task;

    assert.deepEqual([...STORAGE_USAGE_CATEGORIES], [
      'config', 'sessions', 'logs', 'caches', 'interpreters', 'runtime', 'tasks',
    ]);
    assert.deepEqual([...CLEANABLE_STORAGE_CATEGORIES], ['caches']);
    assert.equal(CHROMIUM_CACHE_DIR_NAMES.length, 6);
    assert.deepEqual([...UV_CACHE_DIR_NAMES], ['.cache', '.uv-cache']);

    const before = snapshot(userData);
    const scan = await scanLocalStorageUsage({ userDataDir: userData });
    assert.deepEqual(scan.categories.map((row) => row.category), [...STORAGE_USAGE_CATEGORIES]);
    assert.deepEqual(bytesByCategory(scan), {
      config: expectedConfig,
      sessions: expectedSessions,
      logs: s.log,
      caches: expectedCaches,
      interpreters: expectedInterpreters,
      runtime: expectedRuntime,
      tasks: expectedTasks,
    });
    assert.equal(scan.totalBytes, expectedConfig + expectedSessions + s.log + expectedCaches
      + expectedInterpreters + expectedRuntime + expectedTasks);
    assert.deepEqual(filesByCategory(scan), {
      config: 5,
      sessions: 2,
      logs: 1,
      caches: 9,
      interpreters: 1,
      runtime: 1,
      tasks: 1,
    });
    assert.equal(scan.truncated, false);
    assert.equal(scan.limits.maxDepth, DEFAULT_STORAGE_USAGE_LIMITS.maxDepth);
    assert.equal(scan.limits.maxEntries, DEFAULT_STORAGE_USAGE_LIMITS.maxEntries);
    assert.ok(scan.scannedEntries > 0 && scan.scannedEntries <= DEFAULT_STORAGE_USAGE_LIMITS.maxEntries);
    assert.equal(JSON.stringify(scan).includes(base), false, 'scan 返回不得含绝对路径');
    assert.deepEqual(snapshot(userData), before, 'scan 必须只读、不建目录');

    // 自定义 workDir：tasks 分类跟随 deps，不误报默认目录。
    const customWork = path.join(base, 'custom-work');
    const customTask = write(path.join(customWork, 'run-1', 'out.txt'), Buffer.alloc(14, 13));
    const alt = await scanLocalStorageUsage({ userDataDir: userData, workDir: customWork });
    assert.equal(bytesByCategory(alt).tasks, customTask);
    assert.equal(bytesByCategory(alt).caches, expectedCaches);

    // ── 2. 缺失目录为 0，不报错、不创建 ────────────────────────────────────
    const emptyUserData = path.join(base, 'empty-user-data');
    write(path.join(emptyUserData, 'config.json'), '{}');
    const emptyScan = await scanLocalStorageUsage({ userDataDir: emptyUserData });
    assert.equal(bytesByCategory(emptyScan).config, 2);
    for (const category of ['sessions', 'logs', 'caches', 'interpreters', 'runtime', 'tasks'] as const) {
      assert.equal(bytesByCategory(emptyScan)[category], 0, `缺失 ${category} 应为 0`);
    }
    const absent = path.join(base, 'never-created');
    const absentScan = await scanLocalStorageUsage({ userDataDir: absent });
    assert.equal(absentScan.totalBytes, 0);
    assert.equal(absentScan.truncated, false);
    assert.equal(fs.existsSync(absent), false, 'scan 不得创建缺失目录');
    const absentClean = await cleanLocalStorageCache({ userDataDir: absent });
    assert.deepEqual(absentClean.items, []);
    assert.equal(absentClean.removedBytes, 0);
    assert.equal(absentClean.skippedItems, 0);
    assert.equal(absentClean.failedItems, 0);
    assert.equal(absentClean.failedEntries, 0);
    assert.equal(absentClean.skippedEntries, 0);
    assert.equal(absentClean.truncated, false);
    assert.equal(absentClean.policy, LOCAL_STORAGE_CLEAN_POLICY);
    assert.equal(fs.existsSync(absent), false, 'clean 不得凭空创建缓存目录');

    // 非法入参 fail-closed（固定错误码，不落到 cwd）。
    await assert.rejects(
      () => scanLocalStorageUsage({ userDataDir: 'relative/user-data' }),
      /storage_usage_invalid_user_data_dir/,
    );
    await assert.rejects(
      () => cleanLocalStorageCache({ userDataDir: '' }),
      /storage_usage_invalid_user_data_dir/,
    );
    await assert.rejects(
      () => scanLocalStorageUsage({ userDataDir: path.parse(path.resolve('/')).root }),
      /storage_usage_invalid_user_data_dir/,
      '文件系统根不得作为 userDataDir',
    );

    // ── 3. clean 只删缓存，不碰会话/配置/日志/解释器/运行时/任务 ─────────────
    const clean = await cleanLocalStorageCache({ userDataDir: userData });
    assert.equal(clean.removedBytes, expectedCaches, '释放字节必须等于缓存文件字节和');
    assert.equal(clean.failedItems, 0);
    assert.equal(clean.failedEntries, 0);
    assert.equal(clean.skippedItems, 0);
    assert.equal(clean.skippedEntries, 0);
    assert.equal(clean.truncated, false);
    assert.equal(clean.policy, LOCAL_STORAGE_CLEAN_POLICY);
    assert.deepEqual(clean.items, [
      { id: 'Cache', bytes: s.cacheA + s.cacheB, files: 2 },
      { id: 'Code Cache', bytes: s.codeCache, files: 1 },
      { id: 'GPUCache', bytes: s.gpuCache, files: 1 },
      { id: 'DawnGraphiteCache', bytes: s.dawnGraphite, files: 1 },
      { id: 'DawnWebGPUCache', bytes: s.dawnWebGpu, files: 1 },
      { id: 'GPUPersistentCache', bytes: s.gpuPersistent, files: 1 },
      { id: 'interpreters/.cache', bytes: s.uvCache, files: 1 },
      { id: 'interpreters/.uv-cache', bytes: s.uvOldCache, files: 1 },
    ]);
    assert.equal(clean.items.reduce((sum, item) => sum + item.bytes, 0), clean.removedBytes);
    assert.equal(clean.items.reduce((sum, item) => sum + item.files, 0), 9);

    const after = await scanLocalStorageUsage({ userDataDir: userData });
    assert.equal(bytesByCategory(after).caches, 0, '缓存应清空');
    assert.deepEqual(
      { ...bytesByCategory(after), caches: 0 },
      { ...bytesByCategory(scan), caches: 0 },
      '非缓存分类字节必须原样保留',
    );
    for (const file of [
      'config.json',
      'settings-resources.json',
      path.join('local-agent', 'trusted-roots.json'),
      path.join('local-agent', 'workspace-approval-rules.json'),
      path.join('local-agent', 'workspace-rules', 'workspace-approval-rules-abc.json'),
      path.join('local-agent', 'sessions', 'index.json'),
      path.join('local-agent', 'sessions', 's1.json'),
      path.join('logs', 'executor-2026-12-21.log'),
      path.join('interpreters', 'cpython-3.12', 'bin', 'python3'),
      path.join('runtime', 'playwright', '1200', 'chrome'),
      path.join('tasks', 'task-1', 'result.txt'),
    ]) {
      assert.equal(fs.existsSync(path.join(userData, file)), true, `非缓存文件不得被删：${file}`);
    }
    assert.equal(fs.existsSync(path.join(userData, 'Cache')), true, '缓存根目录保留');
    assert.deepEqual(fs.readdirSync(path.join(userData, 'Cache')), [], '缓存内容应清空');
    assert.equal(fs.existsSync(path.join(userData, 'Cache', 'Cache_Data', 'f_000001')), false);

    const cleanAgain = await cleanLocalStorageCache({ userDataDir: userData });
    assert.equal(cleanAgain.removedBytes, 0);
    assert.deepEqual(cleanAgain.items, []);
    assert.equal(cleanAgain.failedItems, 0);
    assert.equal(cleanAgain.skippedItems, 0);

    await testSymlinkEscape(base);
    await testBestEffortFailure(base);
    await testLimits(base);

    console.log('local-agent/storage-usage selftest ok (6 groups)');
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
}

// ── 4. 符号链接越界：不跟随、不删除、不计数；只清安全候选 ───────────────
async function testSymlinkEscape(base: string): Promise<void> {
  const symUserData = path.join(base, 'sym-user-data');
  const outside = path.join(base, 'outside');
  const secretText = 'TOP-SECRET-'.repeat(4);
  const secret = write(path.join(outside, 'secret.txt'), secretText);
  const nestedKeep = write(path.join(outside, 'nested', 'keep.bin'), Buffer.alloc(20, 14));
  const uvVictim = write(path.join(outside, '.cache', 'victim.bin'), Buffer.alloc(19, 15));
  write(path.join(symUserData, 'config.json'), '{"x":1}');
  write(path.join(symUserData, 'local-agent', 'sessions', 's1.json'), '{"id":"s1"}');
  const keep = write(path.join(symUserData, 'Cache', 'Cache_Data', 'keep.txt'), Buffer.alloc(30, 16));
  const safeCode = write(path.join(symUserData, 'Code Cache', 'safe.txt'), Buffer.alloc(12, 17));
  symlink(outside, path.join(symUserData, 'Cache', 'Cache_Data', 'escape-dir'));
  symlink(path.join(outside, 'secret.txt'), path.join(symUserData, 'Cache', 'Cache_Data', 'escape-file'));
  symlink(path.join(outside, 'nested'), path.join(symUserData, 'Code Cache', 'linked'));
  symlink(outside, path.join(symUserData, 'GPUCache'));
  symlink(outside, path.join(symUserData, 'interpreters'));
  const customA = write(path.join(symUserData, 'custom-cache', 'one.txt'), Buffer.alloc(25, 18));
  const customB = write(path.join(symUserData, 'custom-cache', 'two.txt'), Buffer.alloc(5, 19));

  const symClean = await cleanLocalStorageCache({
    userDataDir: symUserData,
    extraCacheDirs: [outside, path.join(symUserData, 'custom-cache')],
  });
  assert.equal(symClean.removedBytes, keep + safeCode + customA + customB);
  assert.deepEqual(symClean.items, [
    { id: 'Cache', bytes: keep, files: 1 },
    { id: 'Code Cache', bytes: safeCode, files: 1 },
    { id: 'custom-cache', bytes: customA + customB, files: 2 },
  ]);
  assert.equal(symClean.skippedEntries, 3, '3 个符号链接条目被跳过');
  assert.equal(symClean.skippedItems, 3, 'GPUCache / 解释器符号链接 / 越界 extraCacheDirs 被拒');
  assert.equal(symClean.failedItems, 0);
  assert.equal(symClean.failedEntries, 0);
  assert.equal(symClean.truncated, false);
  assert.equal(symClean.removedBytes, symClean.items.reduce((sum, item) => sum + item.bytes, 0));

  assert.equal(fs.readFileSync(path.join(outside, 'secret.txt'), 'utf8'), secretText);
  assert.equal(fs.statSync(path.join(outside, 'secret.txt')).size, secret);
  assert.equal(fs.statSync(path.join(outside, 'nested', 'keep.bin')).size, nestedKeep);
  assert.equal(fs.statSync(path.join(outside, '.cache', 'victim.bin')).size, uvVictim);
  assert.equal(fs.lstatSync(path.join(symUserData, 'Cache', 'Cache_Data', 'escape-dir')).isSymbolicLink(), true);
  assert.equal(fs.lstatSync(path.join(symUserData, 'Cache', 'Cache_Data', 'escape-file')).isSymbolicLink(), true);
  assert.equal(fs.lstatSync(path.join(symUserData, 'Code Cache', 'linked')).isSymbolicLink(), true);
  assert.equal(fs.lstatSync(path.join(symUserData, 'GPUCache')).isSymbolicLink(), true);
  assert.equal(fs.existsSync(path.join(symUserData, 'config.json')), true);
  assert.equal(fs.existsSync(path.join(symUserData, 'local-agent', 'sessions', 's1.json')), true);
  assert.equal(fs.existsSync(path.join(symUserData, 'Cache', 'Cache_Data', 'keep.txt')), false);
}

// ── 5. 失败 best-effort：单个 unlink 失败不中断、计数准确、可重试 ─────────
async function testBestEffortFailure(base: string): Promise<void> {
  const failUserData = path.join(base, 'fail-user-data');
  const failSize = write(path.join(failUserData, 'Cache', 'fail.txt'), Buffer.alloc(5, 20));
  const okSize = write(path.join(failUserData, 'Cache', 'ok.txt'), Buffer.alloc(7, 21));
  const goodSize = write(path.join(failUserData, 'Code Cache', 'good.txt'), Buffer.alloc(3, 22));
  write(path.join(failUserData, 'local-agent', 'sessions', 's1.json'), '{"id":"s1"}');
  const partial = await cleanLocalStorageCache({
    userDataDir: failUserData,
    fs: failingUnlinkFs('fail.txt'),
  });
  assert.equal(partial.removedBytes, okSize + goodSize);
  assert.equal(partial.failedItems, 1);
  assert.equal(partial.failedEntries, 1);
  assert.equal(partial.skippedItems, 0);
  assert.equal(partial.skippedEntries, 0);
  assert.equal(partial.truncated, false);
  assert.deepEqual(partial.items, [
    { id: 'Cache', bytes: okSize, files: 1 },
    { id: 'Code Cache', bytes: goodSize, files: 1 },
  ]);
  assert.equal(fs.existsSync(path.join(failUserData, 'Cache', 'fail.txt')), true);
  assert.equal(fs.existsSync(path.join(failUserData, 'Cache', 'ok.txt')), false);
  assert.equal(fs.existsSync(path.join(failUserData, 'Code Cache', 'good.txt')), false);
  assert.equal(fs.existsSync(path.join(failUserData, 'local-agent', 'sessions', 's1.json')), true);

  const retried = await cleanLocalStorageCache({ userDataDir: failUserData });
  assert.equal(retried.removedBytes, failSize);
  assert.equal(retried.failedItems, 0);
  assert.deepEqual(retried.items, [{ id: 'Cache', bytes: failSize, files: 1 }]);
  assert.equal((await scanLocalStorageUsage({ userDataDir: failUserData })).categories
    .find((row) => row.category === 'caches')?.bytes, 0);
}

// ── 6. 深度/条目上限：scan 截断置 truncated；clean 也只处理预算内 ────────
async function testLimits(base: string): Promise<void> {
  const limitUserData = path.join(base, 'limit-user-data');
  write(path.join(limitUserData, 'Cache', 'f1.txt'), Buffer.alloc(4, 23));
  write(path.join(limitUserData, 'Cache', 'f2.txt'), Buffer.alloc(5, 24));
  write(path.join(limitUserData, 'Cache', 'f3.txt'), Buffer.alloc(6, 25));
  // 7 个前置根（5 config 文件 + sessions + logs）+ Cache 根 + 2 个文件 = 10 条预算。
  const capped = await scanLocalStorageUsage({ userDataDir: limitUserData, limits: { maxEntries: 10 } });
  assert.equal(capped.truncated, true);
  assert.equal(capped.scannedEntries, 10);
  assert.ok(capped.totalBytes > 0 && capped.totalBytes < 15);
  assert.equal(capped.categories.find((row) => row.category === 'caches')?.truncated, true);

  const depthUserData = path.join(base, 'depth-user-data');
  write(path.join(depthUserData, 'Cache', 'a', 'b', 'c', 'deep.txt'), Buffer.alloc(8, 26));
  const shallow = await scanLocalStorageUsage({ userDataDir: depthUserData, limits: { maxDepth: 2 } });
  assert.equal(shallow.truncated, true);
  assert.equal(shallow.totalBytes, 0);
  const fullDepth = await scanLocalStorageUsage({ userDataDir: depthUserData });
  assert.equal(fullDepth.truncated, false);
  assert.equal(fullDepth.totalBytes, 8);

  const cleanLimitUserData = path.join(base, 'clean-limit-user-data');
  const limitSizes = [4, 5, 6, 7].map((n, i) => write(
    path.join(cleanLimitUserData, 'Cache', `g${i + 1}.txt`),
    Buffer.alloc(n, 27 + i),
  ));
  const limitTotal = limitSizes.reduce((a, b) => a + b, 0);
  const limitedClean = await cleanLocalStorageCache({
    userDataDir: cleanLimitUserData,
    limits: { maxEntries: 2 },
  });
  assert.equal(limitedClean.truncated, true);
  assert.ok(limitedClean.removedBytes > 0 && limitedClean.removedBytes < limitTotal);
  assert.equal(limitedClean.failedItems, 0);
  const rest = await cleanLocalStorageCache({ userDataDir: cleanLimitUserData });
  assert.equal(rest.truncated, false);
  assert.equal(limitedClean.removedBytes + rest.removedBytes, limitTotal);
  assert.equal((await scanLocalStorageUsage({ userDataDir: cleanLimitUserData })).totalBytes, 0);
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
