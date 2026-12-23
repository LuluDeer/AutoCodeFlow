import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import express from 'express';
import request from 'supertest';

/**
 * R35 / Q4：`/api/deploy` 的写面 containment 需要走**真实路由**才有意义
 * （直接测 helper 只能证明判据，证明不了接线）。该组用例用真实 fs + 预置
 * symlink 驱动真实 handler，故必须把外部依赖替身化：config 指向本文件专属
 * 临时 workDir，admin-client 记录心跳（断言终态 failed/running）。
 */
jest.mock('../config', () => {
  const fsMod = require('fs');
  const osMod = require('os');
  const pathMod = require('path');
  const workDir = fsMod.mkdtempSync(pathMod.join(osMod.tmpdir(), 'acf-deploy-contain-'));
  return {
    config: {
      workDir,
      npmRegistryUrl: '',
      pythonRegistryUrl: '',
      uvPythonInstallDir: pathMod.join(workDir, 'interpreters'),
      uvBin: '',
      pypiRegistryUrl: '',
      pypiExtraIndexUrl: '',
      token: 'test-shared-token',
      allowPrivateNetwork: true,
      adminApiUrl: '',
      adminApiUrlInternal: '',
      adminApiUrlExternal: '',
      executorAddress: '',
      executorAddressPublic: '',
    },
  };
});

jest.mock('../logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

const mockPost = jest.fn().mockResolvedValue({ data: {} });
jest.mock('../admin-client', () => ({
  post: (...args: unknown[]) => mockPost(...args),
}));

jest.mock('../shutdown-state', () => ({
  isExecutorShuttingDown: jest.fn(() => false),
  setExecutorShuttingDown: jest.fn(),
  resetShutdownStateForTest: jest.fn(),
}));

/**
 * 生产故障回归：应用**升级**在 Windows 上必然失败。
 *
 * 症状（用户报）：
 *   EPERM: operation not permitted, rename
 *   '...\tasks\apps\<appId>\current.next-9560-1789962596737'
 *   -> '...\tasks\apps\<appId>\current'
 *   且现象是「部署 1.0.0 成功，之后升级就报这个」。
 *
 * 根因是平台差异：Windows 上 `current` 是 **junction**，而"把 junction 改名
 * 覆盖到已存在的 junction 上"会抛 `EPERM`（POSIX 上同样的 rename 覆盖目录符号
 * 链接是合法的，故 Linux/macOS 从不复现）。原实现只 catch `EEXIST`，于是
 * `EPERM` 直接冒泡：首次部署 current 不存在 → 成功；第二次起必失败。
 *
 * 本文件**刻意不用 mock fs**：deploy.spec.ts 把 fs/child_process 全 mock 了，
 * 这正是该缺陷（以及上一个 Expand-Archive 缺陷）能上线的直接原因——mock 下
 * "junction 覆盖" 这个真实语义根本不存在，测试必然空转。这里用真实文件系统
 * 构造真实的 junction/symlink，断言真实行为。
 *
 * 非 Windows 上 junction 不适用，故 Windows 专属用例做平台跳过；但
 * "重复部署不删活 release" 与 "EPERM 回退路径" 两族用例跨平台都跑。
 */
import {
  buildDeploymentPaths,
  deployRouter,
  pruneOldReleases,
  resolveReleasePaths,
  restoreCurrentRelease,
  switchCurrentRelease,
} from './deploy';
import { config } from '../config';
import * as runCommandLib from '../run-command';
import {
  buildToolchainForTest,
  invalidateToolchain,
  seedToolchainForTest,
} from '../toolchain';
import { __setGitRepoDnsResolverForTest } from '../git-repo-dns-resolver';

const isWindows = process.platform === 'win32';

/** 建真实临时目录，测试结束清理。 */
function makeTmpRoot(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'acf-deploy-fs-'));
}

function rmrf(target: string): void {
  try {
    fs.rmSync(target, { recursive: true, force: true });
  } catch {
    /* best-effort cleanup */
  }
}

/** 路由级用例的固定 workDir（jest.mock 工厂里建好，全文件只清一次）。 */
const routeWorkDir = (config as unknown as { workDir: string }).workDir;
const routeApp = express();
routeApp.use(express.json());
routeApp.use('/api', deployRouter);

function deployPayload(appId: string, deploymentId: string) {
  return {
    deploymentId,
    applicationId: appId,
    appName: `app-${appId}`,
    gitRepo: 'https://example.com/repo.git',
    gitBranch: 'main',
    runtime: 'node',
    runMode: 'scheduled',
    version: '1.0.0',
  };
}

function trySymlinkDirectory(target: string, link: string): boolean {
  try {
    fs.symlinkSync(target, link, process.platform === 'win32' ? 'junction' : 'dir');
    return true;
  } catch {
    // Windows 默认权限建不了 symlink/junction：跳过该用例，POSIX CI 覆盖。
    return false;
  }
}

/** 等 admin 心跳出现指定终态；超时直接断言失败（避免用例静默空转）。 */
async function waitForHeartbeat(status: 'running' | 'failed'): Promise<Record<string, unknown>> {
  const read = (): Array<Record<string, unknown>> =>
    mockPost.mock.calls
      .filter(
        (call) =>
          call[0] === '/api/app-deployments/heartbeat' &&
          (call[1] as { status?: string } | undefined)?.status === status,
      )
      .map((call) => call[1] as Record<string, unknown>);
  for (let i = 0; i < 300 && read().length === 0; i++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  const beats = read();
  expect(beats.length).toBeGreaterThan(0);
  return beats[0];
}

describe('deploy 真实文件系统行为（生产故障回归）', () => {
  let root: string;

  beforeEach(() => {
    root = makeTmpRoot();
    mockPost.mockClear();
    // 路由级用例：node 的 prewarm 走工具链缓存（同步读），种子与生产
    // "宿主 node 验真通过"同形；gitRepo 的 DNS 闸注入 TEST-NET-1，避免
    // 依赖真实 DNS。
    seedToolchainForTest(
      buildToolchainForTest({
        node: { path: '/usr/local/bin/node', source: 'host', verified: true, version: 'v24.0.0' },
      }),
    );
    __setGitRepoDnsResolverForTest(async () => ['192.0.2.1']);
  });

  afterEach(() => {
    rmrf(root);
    jest.restoreAllMocks();
    invalidateToolchain();
    __setGitRepoDnsResolverForTest(null);
  });

  afterAll(() => {
    rmrf(routeWorkDir);
  });

  /**
   * 复现并锁定 Windows 的 junction 覆盖语义。
   *
   * 这个用例的价值在于**证明平台差异真实存在**：它先断言裸 rename 确实抛
   * EPERM（修复前的失败点），再断言修复用的"先 unlink 再 rename"能成功。
   * 若将来 Node 改变了该行为，第一个断言会失败并提醒我们重新评估修复。
   */
  describe('Windows junction 覆盖语义', () => {
    const itWin = isWindows ? it : it.skip;

    itWin('裸 rename 覆盖已存在 junction → EPERM（这就是生产报错）', () => {
      const releases = path.join(root, 'releases');
      const r1 = path.join(releases, 'r1');
      const r2 = path.join(releases, 'r2');
      fs.mkdirSync(r1, { recursive: true });
      fs.mkdirSync(r2, { recursive: true });
      const current = path.join(root, 'current');

      // 第一次部署：current 不存在 → rename 成功（对应"部署 1.0.0 成功"）
      const tmp1 = `${current}.next-1`;
      fs.symlinkSync(r1, tmp1, 'junction');
      expect(() => fs.renameSync(tmp1, current)).not.toThrow();

      // 第二次部署（升级）：current 已存在 → EPERM（对应"升级必失败"）
      const tmp2 = `${current}.next-2`;
      fs.symlinkSync(r2, tmp2, 'junction');
      let code: string | undefined;
      try {
        fs.renameSync(tmp2, current);
      } catch (err: any) {
        code = err?.code;
      }
      expect(code).toBe('EPERM');
    });

    itWin('先 unlink 再 rename → 成功，且不损坏 release 内容', () => {
      const releases = path.join(root, 'releases');
      const r1 = path.join(releases, 'r1');
      const r2 = path.join(releases, 'r2');
      fs.mkdirSync(r1, { recursive: true });
      fs.mkdirSync(r2, { recursive: true });
      fs.writeFileSync(path.join(r1, 'IMPORTANT.txt'), 'live data');
      fs.writeFileSync(path.join(r2, 'index.js'), 'new release');
      const current = path.join(root, 'current');

      fs.symlinkSync(r1, current, 'junction');
      expect(fs.existsSync(path.join(current, 'IMPORTANT.txt'))).toBe(true);

      // 修复所用的手段：unlink 只删链接，不碰目标目录
      const tmp = `${current}.next-3`;
      fs.symlinkSync(r2, tmp, 'junction');
      fs.unlinkSync(current);
      fs.renameSync(tmp, current);

      // current 现在指向 r2
      expect(fs.readFileSync(path.join(current, 'index.js'), 'utf-8')).toBe(
        'new release',
      );
      // 旧 release 内容完好（unlink 未穿透 junction）
      expect(fs.readFileSync(path.join(r1, 'IMPORTANT.txt'), 'utf-8')).toBe(
        'live data',
      );
    });

    itWin('unlink 对 junction 不穿透：目标目录与其内容都在', () => {
      const target = path.join(root, 'releases', 'r1');
      fs.mkdirSync(target, { recursive: true });
      fs.writeFileSync(path.join(target, 'f.txt'), 'x');
      const link = path.join(root, 'current');
      fs.symlinkSync(target, link, 'junction');

      fs.unlinkSync(link);
      expect(fs.existsSync(link)).toBe(false);
      expect(fs.existsSync(target)).toBe(true);
      expect(fs.existsSync(path.join(target, 'f.txt'))).toBe(true);
    });

    itWin('junction 可被 readCurrentTarget 的 isSymbolicLink() 识别', () => {
      const target = path.join(root, 'releases', 'r1');
      fs.mkdirSync(target, { recursive: true });
      const link = path.join(root, 'current');
      fs.symlinkSync(target, link, 'junction');

      // readCurrentTarget 依赖 lstat().isSymbolicLink() —— 对 junction 成立，
      // 否则"回滚到上一个 release"会永远读到 null。
      const st = fs.lstatSync(link);
      expect(st.isSymbolicLink()).toBe(true);
      expect(fs.readlinkSync(link)).toBe(target);
    });
  });

  /**
   * 直接驱动修复点 `switchCurrentRelease`。
   *
   * 为什么必须有这组：上面那组只证明了"裸 rename 在 Windows 上抛 EPERM"这个
   * **平台语义**，并没有证明本函数处理了它。实测把 `err?.code !== 'EPERM'` 从
   * catch 条件里删掉（即退回修复前形态），上面那组用例**全绿**——变异存活，
   * 说明它们覆盖不到修复点。这里直接调函数，让"EPERM 被处理"成为断言对象。
   */
  describe('switchCurrentRelease：junction 覆盖必须成功（修复点本身）', () => {
    const itWin = isWindows ? it : it.skip;

    itWin('current 已存在（junction）→ 不抛，且 current 指向新 release', () => {
      const releases = path.join(root, 'releases');
      const r1 = path.join(releases, 'r1');
      const r2 = path.join(releases, 'r2');
      fs.mkdirSync(r1, { recursive: true });
      fs.mkdirSync(r2, { recursive: true });
      fs.writeFileSync(path.join(r1, 'old.txt'), 'old');
      fs.writeFileSync(path.join(r2, 'new.txt'), 'new');
      const current = path.join(root, 'current');

      // 第一次：current 不存在 → 必然成功
      expect(() => switchCurrentRelease(current, r1)).not.toThrow();
      expect(fs.readlinkSync(current)).toBe(r1);

      // 第二次（升级）：current 已存在 → 修复前这里抛 EPERM。
      // 变异测试：删掉 catch 里的 EPERM 判定 → 本断言转红。
      expect(() => switchCurrentRelease(current, r2)).not.toThrow();
      expect(fs.readlinkSync(current)).toBe(r2);

      // 旧 release 内容完好（unlink 只删链接，不穿透）
      expect(fs.readFileSync(path.join(r1, 'old.txt'), 'utf-8')).toBe('old');
      // 新 release 可经 current 访问
      expect(fs.readFileSync(path.join(current, 'new.txt'), 'utf-8')).toBe('new');
    });

    itWin('连续多次切换（模拟反复升级）都不抛', () => {
      const releases = path.join(root, 'releases');
      const current = path.join(root, 'current');
      for (let i = 0; i < 5; i++) {
        const dir = path.join(releases, `r${i}`);
        fs.mkdirSync(dir, { recursive: true });
        expect(() => switchCurrentRelease(current, dir)).not.toThrow();
        expect(fs.readlinkSync(current)).toBe(dir);
      }
    });

    it('非 Windows 上同样可用（symlink 路径不回归）', () => {
      if (isWindows) return; // 该用例只在 POSIX 上有意义
      const releases = path.join(root, 'releases');
      const r1 = path.join(releases, 'r1');
      const r2 = path.join(releases, 'r2');
      fs.mkdirSync(r1, { recursive: true });
      fs.mkdirSync(r2, { recursive: true });
      const current = path.join(root, 'current');

      switchCurrentRelease(current, r1);
      switchCurrentRelease(current, r2);
      expect(fs.readlinkSync(current)).toBe(r2);
    });
  });

  /**
   * 失败回滚：restoreCurrentRelease 把 current 指回上一个 release。
   * 与上一条组合起来正是缺陷最严重的那条链路——修复前 releaseKey 相同会让
   * "上一个 release"恰好是本次被删掉的目录，回滚即指向不存在的目录。
   */
  describe('restoreCurrentRelease：回滚指向的目录必须存在', () => {
    it('有 previousTarget → current 指回它', () => {
      const releases = path.join(root, 'releases');
      const r1 = path.join(releases, 'r1');
      const r2 = path.join(releases, 'r2');
      fs.mkdirSync(r1, { recursive: true });
      fs.mkdirSync(r2, { recursive: true });
      const current = path.join(root, 'current');

      switchCurrentRelease(current, r2);
      restoreCurrentRelease(current, r1);

      expect(fs.readlinkSync(current)).toBe(r1);
      // 回滚目标确实存在（应用可用）
      expect(fs.existsSync(fs.readlinkSync(current))).toBe(true);
    });

    it('previousTarget 为 null → 删掉 current（首次部署失败的回滚）', () => {
      const r1 = path.join(root, 'releases', 'r1');
      fs.mkdirSync(r1, { recursive: true });
      const current = path.join(root, 'current');
      switchCurrentRelease(current, r1);
      expect(fs.existsSync(current)).toBe(true);

      restoreCurrentRelease(current, null);
      expect(fs.existsSync(current)).toBe(false);
      // 目标目录不受影响
      expect(fs.existsSync(r1)).toBe(true);
    });

    it('回滚不抛（best-effort 语义：失败只 warn）', () => {
      const current = path.join(root, 'nonexistent-parent', 'current');
      expect(() => restoreCurrentRelease(current, null)).not.toThrow();
    });
  });

  /**
   * 同 (version, deploymentId) 重复部署时 releaseKey 相同 → finalReleaseDir
   * 恰好是 current 正在指向的活目录，`removePathIfExists` 会把它删掉。
   *
   * 最严重的后果在失败路径：restoreCurrentRelease 会把 current 指回"上一个
   * release"，而那个目录刚被本次部署删除 → current 指向不存在的目录，应用彻底
   * 不可用。resolveReleasePaths 让目标已存在时改用新目录，从而避免整条链路。
   */
  describe('resolveReleasePaths：重复部署必须换新目录', () => {
    it('目标目录不存在 → 原样返回（首次部署布局不变）', () => {
      const paths = buildDeploymentPaths(root, 'app-1', 'deploy-1', '1.0.0');
      const resolved = resolveReleasePaths(paths);

      expect(resolved).toBe(paths); // 同一对象：未做任何改动
      // 5c：两段形态 '<version>/<deploymentId>'。
      expect(resolved.releaseKey).toBe('1.0.0/deploy-1');
      expect(resolved.finalReleaseDir).toBe(paths.finalReleaseDir);
    });

    it('目标目录已存在 → 换用新目录，且不动原目录', () => {
      const paths = buildDeploymentPaths(root, 'app-1', 'deploy-1', '1.0.0');
      // 模拟"上一次部署已发布到该目录，且 current 指向它"
      fs.mkdirSync(paths.finalReleaseDir, { recursive: true });
      fs.writeFileSync(path.join(paths.finalReleaseDir, 'live.txt'), 'in use');

      const resolved = resolveReleasePaths(paths);

      expect(resolved.finalReleaseDir).not.toBe(paths.finalReleaseDir);
      expect(resolved.releaseKey).not.toBe(paths.releaseKey);
      // 5c：唯一后缀追加在尾段（deploymentId 之后），版本段保持干净。
      expect(resolved.releaseKey.startsWith('1.0.0/deploy-1-')).toBe(true);
      expect(resolved.releaseKey.split('/')[0]).toBe('1.0.0');
      // 关键：活目录仍在（没被本次部署"让路"逻辑删掉）
      expect(fs.existsSync(path.join(paths.finalReleaseDir, 'live.txt'))).toBe(
        true,
      );
      // extractDir 也要跟着换，否则会复用上一次的残留解压目录
      expect(resolved.extractDir).not.toBe(paths.extractDir);
      // tmp/ 平铺：releaseKey 的 '/' 拍平成 '-'（同值不撞即可）。
      expect(resolved.extractDir).toContain(
        resolved.releaseKey.split('/').join('-'),
      );
      // 其余字段保持不变
      expect(resolved.appRoot).toBe(paths.appRoot);
      expect(resolved.currentLink).toBe(paths.currentLink);
    });

    it('连续两次重复部署 → 两次都拿到互不相同的新目录', () => {
      const paths = buildDeploymentPaths(root, 'app-1', 'deploy-1', '1.0.0');
      fs.mkdirSync(paths.finalReleaseDir, { recursive: true });

      const a = resolveReleasePaths(paths);
      fs.mkdirSync(a.finalReleaseDir, { recursive: true });
      const b = resolveReleasePaths(paths);

      expect(a.finalReleaseDir).not.toBe(b.finalReleaseDir);
    });

    /**
     * 同一毫秒内的密集调用必须也拿到不同目录。
     *
     * 这条是 CI 抓出来的**真实缺陷**：后缀最初只用 `Date.now()`+pid，同一毫秒
     * 内两次调用得到同一个后缀 → 两次部署指向同一目录 → 又回到"删掉活 release"
     * 的老问题上。本机跑不出来（CI 的 Windows runner 更快），
     * `windows-node-tests` 把它暴露成红。修复是加进程内单调计数器 + 存在性循环。
     */
    it('同一毫秒内密集调用 → 后缀仍然互不相同（CI 抓出的缺陷）', () => {
      const paths = buildDeploymentPaths(root, 'app-1', 'deploy-1', '1.0.0');
      fs.mkdirSync(paths.finalReleaseDir, { recursive: true });

      // 紧凑循环：全部落在同一毫秒内（不 sleep、不建目录）
      const keys = new Set<string>();
      for (let i = 0; i < 50; i++) {
        keys.add(resolveReleasePaths(paths).releaseKey);
      }
      expect(keys.size).toBe(50);
    });

    it('唯一性不依赖"上一次调用者建了目录"', () => {
      const paths = buildDeploymentPaths(root, 'app-1', 'deploy-1', '1.0.0');
      fs.mkdirSync(paths.finalReleaseDir, { recursive: true });

      // 刻意不 mkdir 返回的新目录
      const a = resolveReleasePaths(paths);
      const b = resolveReleasePaths(paths);
      expect(a.releaseKey).not.toBe(b.releaseKey);
      expect(fs.existsSync(a.finalReleaseDir)).toBe(false);
      expect(fs.existsSync(b.finalReleaseDir)).toBe(false);
    });

    /**
     * `fs.existsSync` 恒真（deploy.spec.ts 的 mock 形态）时必须有界返回。
     *
     * 首版实现用了无上限的 `while (fs.existsSync(...))`，在那种 mock 下死循环
     * 并 OOM（实测 "JavaScript heap out of memory"，4GB 堆打满）——把整个
     * deploy.spec.ts 套件拖挂。这里用 jest.spyOn 造同样的恒真形态，断言函数
     * 仍然返回且不挂死。计数器已保证同进程唯一，上限只是防御。
     */
    /**
     * `fs.existsSync` 恒真（deploy.spec.ts 的 mock 形态）时必须有界返回。
     *
     * 首版实现用了无上限的 `while (fs.existsSync(...))`，在那种 mock 下死循环
     * 并 OOM（实测 "JavaScript heap out of memory"，4GB 堆打满）——把整个
     * deploy.spec.ts 套件拖挂。
     *
     * 这条用**源码守卫**而不是行为断言：本套件里 fs 是真实模块，其 exports 属性
     * 只有 getter（"Cannot set property existsSync … which has only a getter"），
     * 无法在本文件内伪造恒真 mock。而真正的行为回归已由 deploy.spec.ts 自身承担
     * —— 它正是用恒真 existsSync 驱动 deploy 路由的，修复前该套件 OOM 崩溃。
     * 这里补一道静态闸，防止有人把上限改回 while(true)。
     */
    it('resolveReleasePaths 的查找循环必须有硬上限（源码守卫，防 OOM 回归）', async () => {
      const fsMod = await import('node:fs/promises');
      const pathMod = await import('node:path');
      const src = await fsMod.readFile(
        pathMod.resolve(process.cwd(), 'src/routes/deploy.ts'),
        'utf-8',
      );

      // 取出 resolveReleasePaths 函数体，并**剥掉注释行**再匹配 —— 函数头注释里
      // 就写着反面示例（"无上限的 `while (fs.existsSync(...))` 会死循环"），
      // 不剥注释会让守卫被自己的说明文字绊倒（同类教训见 zip-safety.spec.ts
      // 的源码守卫）。
      const start = src.indexOf('export function resolveReleasePaths');
      expect(start).toBeGreaterThan(-1);
      const body = src
        .slice(start, src.indexOf('\n}', start))
        .split('\n')
        .filter((line) => {
          const t = line.trim();
          return !t.startsWith('//') && !t.startsWith('*') && !t.startsWith('/*');
        })
        .join('\n');

      // 必须是有界 for 循环，且不得出现无上限的 while(…existsSync…)
      expect(body).toMatch(/for\s*\(\s*let attempt = 0;\s*attempt < \d+;/);
      expect(body).not.toMatch(/while\s*\(\s*!?fs\.existsSync/);
      expect(body).not.toMatch(/do\s*\{[\s\S]*\}\s*while\s*\(\s*!?fs\.existsSync/);
    });

    it('修复后：删除落在新目录上，活 release 完好（核心保证）', () => {
      const paths = buildDeploymentPaths(root, 'app-1', 'deploy-1', '1.0.0');
      // 上一次部署已发布，current 指向它，目录里有正在被使用的内容
      fs.mkdirSync(paths.finalReleaseDir, { recursive: true });
      const liveFile = path.join(paths.finalReleaseDir, 'live.txt');
      fs.writeFileSync(liveFile, 'in use');

      // 修复后的真实顺序：**先** resolveReleasePaths 让路，再删目标目录。
      const resolved = resolveReleasePaths(paths);
      expect(resolved.finalReleaseDir).not.toBe(paths.finalReleaseDir);
      fs.rmSync(resolved.finalReleaseDir, { recursive: true, force: true });

      // 活目录与其中的内容都还在 —— 失败回滚把 current 指回它时仍然有效。
      expect(fs.existsSync(liveFile)).toBe(true);
      expect(fs.readFileSync(liveFile, 'utf-8')).toBe('in use');
    });

    it('修复前对照：删除落在活目录上，release 被毁（证明缺陷真实）', () => {
      const paths = buildDeploymentPaths(root, 'app-1', 'deploy-1', '1.0.0');
      fs.mkdirSync(paths.finalReleaseDir, { recursive: true });
      const liveFile = path.join(paths.finalReleaseDir, 'live.txt');
      fs.writeFileSync(liveFile, 'in use');

      // 修复前没有 resolveReleasePaths 这一步，直接
      // removePathIfExists(paths.finalReleaseDir) —— 目标恰是活目录。
      fs.rmSync(paths.finalReleaseDir, { recursive: true, force: true });
      expect(fs.existsSync(liveFile)).toBe(false);

      // 此后失败路径的 restoreCurrentRelease 会把 current 指向这个已不存在的
      // 目录 → 应用彻底不可用。这正是本缺陷最严重的后果。
      expect(fs.existsSync(paths.finalReleaseDir)).toBe(false);
    });
  });

  /**
   * 5c（§9.7）：pruneOldReleases 版本组语义的**真实文件系统**验证。
   *
   * deploy.spec.ts 的 mock 版只钉排序/豁免逻辑；这里用真目录 + 真 current
   * 软链（switchCurrentRelease 形态）验证三层：组内全保、current 组豁免、
   * 旧单段目录同批淘汰（自然迁移）。
   */
  describe('pruneOldReleases：5c 版本组语义（真实 fs）', () => {
    function seedGroup(
      releasesDir: string,
      group: string,
      deployments: string[],
      mtime: number,
    ): void {
      for (const dep of deployments) {
        const dir = path.join(releasesDir, group, dep);
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, 'app.log'), `log ${group}/${dep}\n`);
      }
      const t = new Date(mtime);
      fs.utimesSync(path.join(releasesDir, group), t, t);
    }

    function seedLegacy(
      releasesDir: string,
      releaseKey: string,
      mtime: number,
    ): void {
      const dir = path.join(releasesDir, releaseKey);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'app.log'), `log ${releaseKey}\n`);
      const t = new Date(mtime);
      fs.utimesSync(dir, t, t);
    }

    it('组内全保：keepVersions 豁免粒度是版本组，组内部署目录不单独淘汰', () => {
      const appRoot = path.join(root, 'apps', 'app-1');
      const releasesDir = path.join(appRoot, 'releases');
      fs.mkdirSync(releasesDir, { recursive: true });
      // 1.0.0 组 3 个部署；2.0.0 组 1 个；3.0.0 组 1 个（current）。
      seedGroup(releasesDir, '1.0.0', ['dep-a', 'dep-b', 'dep-c'], 100);
      seedGroup(releasesDir, '2.0.0', ['dep-a'], 200);
      seedGroup(releasesDir, '3.0.0', ['dep-a'], 300);
      fs.symlinkSync(
        path.join(releasesDir, '3.0.0', 'dep-a'),
        path.join(appRoot, 'current'),
        process.platform === 'win32' ? 'junction' : 'dir',
      );

      const removed = pruneOldReleases(releasesDir, path.join(appRoot, 'current'), 2);

      // keepVersions=2 → 保留 current 组(3.0.0) + 最新 1 个组(2.0.0)；
      // 1.0.0 组整组删（3 个部署一起走）。
      expect(removed).toEqual([path.join(releasesDir, '1.0.0')]);
      expect(fs.existsSync(path.join(releasesDir, '1.0.0'))).toBe(false);
      expect(fs.existsSync(path.join(releasesDir, '2.0.0', 'dep-a'))).toBe(true);
      expect(fs.existsSync(path.join(releasesDir, '3.0.0', 'dep-a'))).toBe(true);
      // current 仍有效（readlink 可解析）。
      expect(fs.existsSync(fs.readlinkSync(path.join(appRoot, 'current'))!)).toBe(true);
    });

    it('混合布局：旧单段与新两段同批淘汰，current 组（无论新旧形态）豁免', () => {
      const appRoot = path.join(root, 'apps', 'app-2');
      const releasesDir = path.join(appRoot, 'releases');
      fs.mkdirSync(releasesDir, { recursive: true });
      // 旧单段两个 + 新组两个；current 指向旧单段（回滚态）。
      seedLegacy(releasesDir, '1.0.0-dep-old', 100);
      seedLegacy(releasesDir, '1.1.0-dep-old', 200);
      seedGroup(releasesDir, '2.0.0', ['dep-a'], 300);
      seedGroup(releasesDir, '3.0.0', ['dep-a'], 400);
      seedLegacy(releasesDir, '0.9.0-dep-live', 900); // current（旧单段形态）
      fs.symlinkSync(
        path.join(releasesDir, '0.9.0-dep-live'),
        path.join(appRoot, 'current'),
        process.platform === 'win32' ? 'junction' : 'dir',
      );

      const removed = pruneOldReleases(releasesDir, path.join(appRoot, 'current'), 3);

      // keepVersions=3 → 保留 current 组(0.9.0-dep-live) + 最新 2 个组
      // （3.0.0、2.0.0）；旧单段 1.0.0/1.1.0 同批淘汰。
      expect(removed.sort()).toEqual(
        [
          path.join(releasesDir, '1.0.0-dep-old'),
          path.join(releasesDir, '1.1.0-dep-old'),
        ].sort(),
      );
      expect(fs.existsSync(path.join(releasesDir, '0.9.0-dep-live'))).toBe(true);
    });

    it('current 组最旧也不删（回滚保活，两段形态）', () => {
      const appRoot = path.join(root, 'apps', 'app-3');
      const releasesDir = path.join(appRoot, 'releases');
      fs.mkdirSync(releasesDir, { recursive: true });
      seedGroup(releasesDir, '1.0.0', ['dep-a'], 100); // current（最旧组）
      seedGroup(releasesDir, '2.0.0', ['dep-a'], 200);
      seedGroup(releasesDir, '3.0.0', ['dep-a'], 300);
      seedGroup(releasesDir, '4.0.0', ['dep-a'], 400);
      fs.symlinkSync(
        path.join(releasesDir, '1.0.0', 'dep-a'),
        path.join(appRoot, 'current'),
        process.platform === 'win32' ? 'junction' : 'dir',
      );

      const removed = pruneOldReleases(releasesDir, path.join(appRoot, 'current'), 2);

      // 保留 current 组(1.0.0) + 最新 1 个组(4.0.0)；2.0.0/3.0.0 组删。
      expect(removed.sort()).toEqual(
        [path.join(releasesDir, '2.0.0'), path.join(releasesDir, '3.0.0')].sort(),
      );
      expect(fs.existsSync(path.join(releasesDir, '1.0.0', 'dep-a'))).toBe(true);
    });
  });

  /**
   * buildDeploymentPaths 是纯函数（被 deploy.spec.ts 按精确路径断言），
   * resolveReleasePaths 是运行时判定 —— 分离职责，避免把 fs 依赖塞进路径推导。
   */
  describe('职责分离：路径推导保持纯函数', () => {
    it('buildDeploymentPaths 不触碰文件系统（同参数同结果）', () => {
      const a = buildDeploymentPaths('/nonexistent-root', 'app-1', 'd-1', '1.0.0');
      const b = buildDeploymentPaths('/nonexistent-root', 'app-1', 'd-1', '1.0.0');
      expect(a).toEqual(b);
      // 路径不必存在也能推导出来
      expect(fs.existsSync(a.finalReleaseDir)).toBe(false);
    });
  });

  /**
   * R35 / Q4（P2）：`/api/deploy` 在 mkdir/rename/写盘前必须做 realpath
   * containment。
   *
   * 为什么走**真实路由 + 真实 fs**：只测 helper 只能证明判据本身，证明不了
   * handler 里接上了线（把 `assertDeployWritePathsContained(...)` 从 handler
   * 删掉时本组必须转红）。预置目录符号链接后，修复前的 `mkdirSync(...,
   * { recursive: true })` 对已存在目录是 no-op，下载/解压/rename 会整体落到
   * workDir 之外；这里断言外部目录逐字节为空，而不是只看心跳文案。
   */
  describe('R35 / Q4：/api/deploy 写面 containment（真实路由 + 真实 fs）', () => {
    let seq = 0;

    function nextIds(tag: string): { appId: string; deploymentId: string } {
      seq += 1;
      return { appId: `app-${tag}-${seq}`, deploymentId: `dep-${tag}-${seq}` };
    }

    async function expectContainedFailure(
      appId: string,
      deploymentId: string,
      outside: string,
    ): Promise<void> {
      const res = await request(routeApp)
        .post('/api/deploy')
        .send(deployPayload(appId, deploymentId));
      // 既有响应契约：先 ack（200），失败通过心跳上报（不改成同步 4xx/5xx）。
      expect(res.status).toBe(200);
      const beat = await waitForHeartbeat('failed');
      expect(String(beat.message)).toMatch(/部署路径越界|符号链接|WORK_DIR/);
      expect(fs.readdirSync(outside)).toEqual([]);
    }

    it('预置 releases 目录为指向外部的 symlink → failed，外部目录未被写入', async () => {
      const { appId, deploymentId } = nextIds('rel');
      const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-deploy-outside-'));
      const appRoot = path.join(routeWorkDir, 'apps', appId);
      fs.mkdirSync(appRoot, { recursive: true });
      if (!trySymlinkDirectory(outside, path.join(appRoot, 'releases'))) {
        rmrf(outside);
        rmrf(appRoot);
        return;
      }
      try {
        await expectContainedFailure(appId, deploymentId, outside);
        // 写闸在 mkdir 之前生效：tmp/ 也不该被创建。
        expect(fs.existsSync(path.join(appRoot, 'tmp'))).toBe(false);
      } finally {
        rmrf(outside);
        rmrf(appRoot);
      }
    });

    it('预置 tmp 目录为指向外部的 symlink → failed，外部目录未被写入', async () => {
      const { appId, deploymentId } = nextIds('tmp');
      const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-deploy-outside-'));
      const appRoot = path.join(routeWorkDir, 'apps', appId);
      fs.mkdirSync(appRoot, { recursive: true });
      if (!trySymlinkDirectory(outside, path.join(appRoot, 'tmp'))) {
        rmrf(outside);
        rmrf(appRoot);
        return;
      }
      try {
        await expectContainedFailure(appId, deploymentId, outside);
      } finally {
        rmrf(outside);
        rmrf(appRoot);
      }
    });

    it('预置悬空的 releases 符号链接 → failed（realpath 解析不了时 fail-closed）', async () => {
      const { appId, deploymentId } = nextIds('dangling');
      // 链接目标**不存在**：existsSync 为 false，但 lstat 能看见链接本身。
      // 这种形态不能被当成"目录尚未创建"而放行——realpath 无法证明落点，
      // 一旦后续有人在链接目标处建目录，写入就会穿出 WORK_DIR。
      const missingTarget = path.join(
        os.tmpdir(),
        `acf-deploy-dangling-${process.pid}-${Date.now()}`,
      );
      const appRoot = path.join(routeWorkDir, 'apps', appId);
      fs.mkdirSync(appRoot, { recursive: true });
      if (!trySymlinkDirectory(missingTarget, path.join(appRoot, 'releases'))) {
        rmrf(appRoot);
        return;
      }
      try {
        const res = await request(routeApp)
          .post('/api/deploy')
          .send(deployPayload(appId, deploymentId));
        expect(res.status).toBe(200);
        const beat = await waitForHeartbeat('failed');
        expect(String(beat.message)).toMatch(/部署路径越界|符号链接|WORK_DIR/);
        // fail-closed：既没有跟随链接建目标目录，也没有在 WORK_DIR 外写任何东西。
        expect(fs.existsSync(missingTarget)).toBe(false);
      } finally {
        rmrf(missingTarget);
        rmrf(appRoot);
      }
    });

    it('预置 extractDir 为指向外部的 symlink → failed，外部目录未被写入', async () => {
      const { appId, deploymentId } = nextIds('extract');
      const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-deploy-outside-'));
      const paths = buildDeploymentPaths(routeWorkDir, appId, deploymentId, '1.0.0');
      fs.mkdirSync(paths.tmpDir, { recursive: true });
      if (!trySymlinkDirectory(outside, paths.extractDir)) {
        rmrf(outside);
        rmrf(paths.appRoot);
        return;
      }
      try {
        await expectContainedFailure(appId, deploymentId, outside);
      } finally {
        rmrf(outside);
        rmrf(paths.appRoot);
      }
    });

    it('预置 releases/<version> 版本组为指向外部的 symlink → failed（目录链不只查 releases 本身）', async () => {
      const { appId, deploymentId } = nextIds('group');
      const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-deploy-outside-'));
      const paths = buildDeploymentPaths(routeWorkDir, appId, deploymentId, '1.0.0');
      fs.mkdirSync(paths.releasesDir, { recursive: true });
      if (!trySymlinkDirectory(outside, path.dirname(paths.finalReleaseDir))) {
        rmrf(outside);
        rmrf(paths.appRoot);
        return;
      }
      try {
        await expectContainedFailure(appId, deploymentId, outside);
      } finally {
        rmrf(outside);
        rmrf(paths.appRoot);
      }
    });

    it('正常部署仍成功：release 与 current 都落在 WORK_DIR 内', async () => {
      const { appId, deploymentId } = nextIds('ok');
      jest
        .spyOn(runCommandLib, 'runCommand')
        .mockImplementation(
          async (_cmd: string, args: string[], opts: { cwd?: string } = {}) => {
            if (args[0] === 'clone' && opts.cwd) {
              fs.writeFileSync(path.join(opts.cwd, 'index.js'), 'console.log("ok");\n');
            }
            return { status: 0, stdout: '', stderr: '' };
          },
        );

      const res = await request(routeApp)
        .post('/api/deploy')
        .send(deployPayload(appId, deploymentId));
      expect(res.status).toBe(200);
      const beat = await waitForHeartbeat('running');
      expect(beat.status).toBe('running');

      const paths = buildDeploymentPaths(routeWorkDir, appId, deploymentId, '1.0.0');
      try {
        expect(fs.readFileSync(path.join(paths.finalReleaseDir, 'index.js'), 'utf-8')).toBe(
          'console.log("ok");\n',
        );
        expect(fs.realpathSync(paths.currentLink)).toBe(fs.realpathSync(paths.finalReleaseDir));
        expect(fs.existsSync(path.join(paths.appRoot, 'app.json'))).toBe(true);

        // 与生产闸同判据的独立断言：真实 release 路径在真实 WORK_DIR 之内。
        const rel = path.relative(
          fs.realpathSync(routeWorkDir),
          fs.realpathSync(paths.finalReleaseDir),
        );
        expect(rel === '' || rel === '..' || rel.startsWith(`..${path.sep}`)).toBe(false);
        expect(path.isAbsolute(rel)).toBe(false);
      } finally {
        rmrf(paths.appRoot);
      }
    });
  });
});
