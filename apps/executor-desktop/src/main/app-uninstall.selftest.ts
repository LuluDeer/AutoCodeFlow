/**
 * 用户报障回归 selftest：本地「撤销部署（删除）」与「应用名回溯」。
 *
 * 背景（两条真实报障）：
 *   1) 「客户端本地无法查看部署的应用文件夹 也无法撤销部署(删除)」——桌面端
 *      此前完全没有删除/打开目录的能力；
 *   2) 「显示的应用也是ID形式 我都看不出是什么应用」——旧部署没有 app.json，
 *      列表只能显示 appId（UUID）。
 *
 * 本 selftest 用**真实文件系统**验证删除的路径校验与保护条件（不 mock fs：
 * 目录布局/软链类缺陷在全 mock 下会整体逃逸），断言：
 *   · resolveAppRoot/resolveReleaseDir 的白名单 + containment 拒绝越界路径；
 *   · current 指向的版本不可删（删了应用直接不可用）；
 *   · 运行中的版本不可删；
 *   · uninstallApp 在 executor 可达时走路由、**被拒时不回落本地删除**、
 *     连不上时才回落本地删除（且确实删掉了目录）；
 *   · 日志回溯出的 releaseKey→appName 只填 null 条目、绝不覆盖 app.json。
 *
 * Run via: npm run test:main
 */
import * as assert from 'node:assert';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  isSafeAppId,
  resolveAppRoot,
  resolveReleaseDir,
  resolveOpenableAppDirectory,
  resolveOpenableReleaseDirectory,
  canDeleteRelease,
  resolveDeploymentIdForRelease,
  readCurrentReleaseKey,
  deleteReleaseDir,
  uninstallApp,
  type LocalRouteResult,
} from './app-uninstall';
import { listDeployedApps } from './app-inventory';
import {
  parseReleaseAppNames,
  applyRecoveredAppNames,
  collectReleaseAppNames,
  resetReleaseAppNameCache,
} from './app-name-recovery';

const APP_A = '11111111-1111-4111-8111-111111111111';
const DEP_A1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const DEP_A2 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

/** 与 export-flows.selftest 同款：从源码读 handler 文本做 SYNC 锚点（electron 模块无法裸 node 加载）。 */
const readMain = (name: string): string =>
  fs.readFileSync(path.join(__dirname, '..', 'src', 'main', name), 'utf-8');

/** 造一个已部署应用的磁盘布局（与 executor-node 的真实布局同形）。 */
function seedApp(workDir: string, appId: string, keys: string[]): string {
  const appRoot = path.join(workDir, 'apps', appId);
  const releases = path.join(appRoot, 'releases');
  fs.mkdirSync(releases, { recursive: true });
  fs.mkdirSync(path.join(appRoot, 'tmp'), { recursive: true });
  for (const key of keys) {
    const dir = path.join(releases, key);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'app.log'), `log for ${key}\n`);
  }
  if (keys.length > 0) {
    fs.symlinkSync(
      path.join(releases, keys[keys.length - 1]),
      path.join(appRoot, 'current'),
      'junction',
    );
  }
  return appRoot;
}

/** 用例：渲染层伪造 deploymentId 时，必须按权威清单+假 status 表保守拒绝删除。 */
async function checkForgedRendererDeploymentId(): Promise<void> {
  const CASE = 'resolveDeploymentIdForRelease-forged-deploymentId';
  const deployedApps = [
    { appId: 'a', releaseKey: 'r1', deploymentId: 'dep-real' },
    { appId: 'a', releaseKey: 'r2', deploymentId: 'dep-current' },
  ];
  assert.strictEqual(
    resolveDeploymentIdForRelease(deployedApps, 'a', 'r1'),
    'dep-real',
    `${CASE}: 必须返回权威清单里的 deploymentId`,
  );
  assert.strictEqual(
    resolveDeploymentIdForRelease(deployedApps, 'a', 'missing'),
    null,
    `${CASE}: 查不到 release 必须返回 null（保守拒绝）`,
  );
  assert.strictEqual(
    resolveDeploymentIdForRelease(deployedApps, 'b', 'r1'),
    null,
    `${CASE}: appId 不匹配必须返回 null`,
  );

  // 真临时目录 + 假 app-status 表（dep-real running=true）：
  // 从 listDeployedApps 的磁盘事实求 id，渲染层的 dep-fake 不参与判定。
  const diskWorkDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-delrel-'));
  try {
    seedApp(diskWorkDir, 'app-a', ['1.0.0/dep-real']);
    const fromDisk = await listDeployedApps(diskWorkDir);
    const authoritative = resolveDeploymentIdForRelease(
      fromDisk, 'app-a', '1.0.0/dep-real',
    );
    assert.strictEqual(authoritative, 'dep-real', `${CASE}: 磁盘清单必须解析出真实 id`);
    const statusTable: Record<string, { running?: boolean }> = {
      'dep-real': { running: true },
      'dep-fake': { running: false },
    };
    const fakeRendererId: string = 'dep-fake';
    assert.strictEqual(fakeRendererId === authoritative, false, `${CASE}: 夹具的假 id 必须不同于权威 id`);
    const hit = Object.entries(statusTable).find(
      ([id, v]) => id === authoritative && v?.running,
    );
    const gate = canDeleteRelease({
      releaseKey: '1.0.0/dep-real',
      currentKey: null,
      runningDeploymentId: hit ? hit[0] : null,
      deploymentId: authoritative!,
    });
    assert.strictEqual(gate.ok, false, `${CASE}: 假 id 不得放行删除正在运行的版本`);
    assert.strictEqual(
      fs.existsSync(path.join(diskWorkDir, 'apps', 'app-a', 'releases', '1.0.0', 'dep-real')),
      true,
      `${CASE}: 被拒后目录必须仍在`,
    );
  } finally {
    fs.rmSync(diskWorkDir, { recursive: true, force: true });
  }

  // 源码钉子：ipc-handlers 必须把权威 id 喂给 status 查询与 canDeleteRelease。
  const ipc = readMain('ipc-handlers.ts');
  const start = ipc.indexOf("ipcMain.handle(\n    'apps:delete-release'");
  assert.ok(start >= 0, `${CASE}: 找不到 apps:delete-release handler`);
  const next = ipc.indexOf('ipcMain.handle(', start + 1);
  const block = ipc.slice(start, next >= 0 ? next : undefined);
  assert.ok(block.includes('resolveDeploymentIdForRelease('), `${CASE}: handler 必须调用权威解析函数`);
  assert.ok(block.includes('id === authoritativeDeploymentId'), `${CASE}: status 表必须按权威 id 查 running`);
  assert.ok(block.includes('deploymentId: authoritativeDeploymentId'), `${CASE}: 删除判据必须用权威 id`);
  assert.ok(!/id === deploymentId\b|id === _rendererDeploymentId\b/.test(block), `${CASE}: 不得回退用渲染层 id 查 status`);
  assert.ok(!/deploymentId: deploymentId\b|deploymentId: _rendererDeploymentId\b/.test(block), `${CASE}: 不得回退用渲染层 id 做判据`);
  console.log(`${CASE}: OK`);
}

function checkOpenableDirectories(workDir: string): void {
  // appId 白名单与可执行后缀闸（.app bundle / .exe 预置目录不得被打开）。
  assert.strictEqual(isSafeAppId(APP_A), true);
  for (const bad of ['', '.', '..', 'a/b', 'a\\b', '../x', '/abs', null, 42]) {
    assert.strictEqual(isSafeAppId(bad), false, `isSafeAppId 必须拒绝 ${String(bad)}`);
  }
  // P2-3：可执行后缀（大小写不敏感）一律拒绝——否则 `.app` bundle / `.exe`
  // 预置目录会被 `apps:open-folder` 当成普通应用目录去 openPath。
  for (const bad of ['evil.app', 'evil.EXE', 'evil.exe', 'evil.bat', 'evil.cmd', 'evil.lnk', 'a.APP']) {
    assert.strictEqual(isSafeAppId(bad), false, `P2-3 可执行后缀必须拒绝: ${bad}`);
  }
  // ── P2-3：打开目录 = 真实目录 + realpath containment + 无执行后缀 ────
  {
    // 正常目录：返回规范化真实路径。
    const normalApp = path.join(workDir, 'apps', 'normal-app');
    fs.mkdirSync(normalApp, { recursive: true });
    const opened = resolveOpenableAppDirectory(workDir, 'normal-app');
    assert.strictEqual(opened.ok, true, 'P2-3 正常应用目录必须可打开');
    if (opened.ok) assert.strictEqual(opened.path, fs.realpathSync(normalApp));

    // 普通文件（例如预置的 evil.exe）即使 appId 不带上限后缀也不能打开。
    fs.mkdirSync(path.join(workDir, 'apps'), { recursive: true });
    fs.writeFileSync(path.join(workDir, 'apps', 'plain-file'), 'not a dir');
    const fileOpen = resolveOpenableAppDirectory(workDir, 'plain-file');
    assert.strictEqual(fileOpen.ok, false, 'P2-3 非目录目标必须拒绝');
    if (!fileOpen.ok) assert.match(fileOpen.error, /不是目录/);

    // 符号链接指向 apps 之外：lstat 不是目录（或 realpath 越界）→ 拒绝。
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-open-outside-'));
    const linkApp = path.join(workDir, 'apps', 'linked-app');
    try {
      fs.symlinkSync(outside, linkApp, process.platform === 'win32' ? 'junction' : 'dir');
      const linked = resolveOpenableAppDirectory(workDir, 'linked-app');
      assert.strictEqual(linked.ok, false, 'P2-3 指向外部的软链目录必须拒绝');
    } finally {
      try { fs.rmSync(linkApp, { recursive: true, force: true }); } catch { /* windows junction */ }
      fs.rmSync(outside, { recursive: true, force: true });
    }

    // release：正常目录可打开；文件 / releases 软链越界必须拒绝。
    const releaseApp = seedApp(workDir, 'release-app', ['1.0.0-dep']);
    const releaseDir = path.join(releaseApp, 'releases', '1.0.0-dep');
    const openedRelease = resolveOpenableReleaseDirectory(workDir, 'release-app', '1.0.0-dep');
    assert.strictEqual(openedRelease.ok, true, 'P2-3 正常 release 目录必须可打开');
    if (openedRelease.ok) assert.strictEqual(openedRelease.path, fs.realpathSync(releaseDir));

    fs.writeFileSync(path.join(releaseApp, 'releases', 'file-release'), 'x');
    assert.strictEqual(
      resolveOpenableReleaseDirectory(workDir, 'release-app', 'file-release').ok,
      false,
      'P2-3 release 目标是文件时必须拒绝',
    );

    const outsideReleaseRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-release-outside-'));
    try {
      fs.mkdirSync(path.join(outsideReleaseRoot, '9.9.9-dep'), { recursive: true });
      const releasesLink = path.join(releaseApp, 'releases-link');
      fs.symlinkSync(outsideReleaseRoot, releasesLink, process.platform === 'win32' ? 'junction' : 'dir');
      // 用两段 releaseKey 让中间组件经过软链：<releases-link>/9.9.9-dep
      // 这里直接构造一个 app 变体，把 releases 目录换成软链更贴近真实攻击形态。
      const evilApp = path.join(workDir, 'apps', 'evil-release-app');
      fs.mkdirSync(evilApp, { recursive: true });
      fs.symlinkSync(outsideReleaseRoot, path.join(evilApp, 'releases'), process.platform === 'win32' ? 'junction' : 'dir');
      const escaped = resolveOpenableReleaseDirectory(workDir, 'evil-release-app', '9.9.9-dep');
      assert.strictEqual(escaped.ok, false, 'P2-3 releases 软链指向外部必须拒绝（realpath containment）');
      fs.rmSync(evilApp, { recursive: true, force: true });
    } finally {
      fs.rmSync(outsideReleaseRoot, { recursive: true, force: true });
    }

    // SYNC：两条「打开目录」handler 必须走新的解析器 + showItemInFolder；
    // 旧 shell.openPath(appRoot/releaseDir) 判据不得回归。
    const ipc = readMain('ipc-handlers.ts');
    assert.ok(ipc.includes('resolveOpenableAppDirectory('), 'SYNC: apps:open-folder 未接 resolveOpenableAppDirectory');
    assert.ok(
      ipc.includes('resolveOpenableReleaseDirectory('),
      'SYNC: apps:open-release-folder 未接 resolveOpenableReleaseDirectory',
    );
    assert.ok(ipc.includes('shell.showItemInFolder('), 'SYNC: 打开目录必须用 showItemInFolder（只定位不执行）');
    assert.ok(
      !/shell\.openPath\(\s*resolved\.(?:appRoot|releaseDir)\s*\)/.test(ipc),
      'SYNC: 打开目录不得回退到 shell.openPath（可执行 .app/.exe）',
    );
  }

}

async function main(): Promise<void> {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-uninst-'));
  try {
    // ── 路径校验：白名单 + containment ────────────────────────────────
    // 反证：即便 appId 过了白名单，解析结果也必须落在 <workDir>/apps 内。
    const okRoot = resolveAppRoot(workDir, APP_A);
    assert.strictEqual(okRoot.ok, true);
    if (okRoot.ok) {
      assert.strictEqual(okRoot.appRoot, path.join(workDir, 'apps', APP_A));
    }
    // 遍历/绝对路径必须被拒（否则 rm -rf 能打到任意目录）。
    for (const evil of ['../..', '..', 'a/b', 'C:\\Windows', '/etc']) {
      const r = resolveAppRoot(workDir, evil);
      assert.strictEqual(r.ok, false, `越界 appId ${evil} 必须被拒`);
    }
    // releaseKey 同样受约束，且必须落在 <appsRoot>/<appId>/releases 内。
    // 5c：两段 '<version>/<deploymentId>' 是合法形态（一段或两段、逐段白名单）。
    assert.strictEqual(resolveReleaseDir(workDir, APP_A, '../..').ok, false);
    assert.strictEqual(resolveReleaseDir(workDir, APP_A, 'a/../../b').ok, false);
    assert.strictEqual(resolveReleaseDir(workDir, APP_A, 'a/b/c').ok, false, '三段以上必须被拒（深度限 2）');
    assert.strictEqual(resolveReleaseDir(workDir, APP_A, '1.0.0/b<').ok, false, '尾段含非法字符必须被拒');
    assert.strictEqual(resolveReleaseDir(workDir, APP_A, '1.0.0/').ok, false, '空尾段必须被拒');
    const okRel = resolveReleaseDir(workDir, APP_A, `1.0.0-${DEP_A1}`);
    assert.strictEqual(okRel.ok, true);
    if (okRel.ok) {
      assert.strictEqual(
        okRel.releaseDir,
        path.join(workDir, 'apps', APP_A, 'releases', `1.0.0-${DEP_A1}`),
      );
    }
    // 5c 两段：解析到 releases/<version>/<deploymentId> 两层深度。
    const okTwoSeg = resolveReleaseDir(workDir, APP_A, `1.0.0/${DEP_A1}`);
    assert.strictEqual(okTwoSeg.ok, true, '两段 releaseKey（5c 布局）必须可解析');
    if (okTwoSeg.ok) {
      assert.strictEqual(
        okTwoSeg.releaseDir,
        path.join(workDir, 'apps', APP_A, 'releases', '1.0.0', DEP_A1),
      );
    }

    checkOpenableDirectories(workDir);

    await checkForgedRendererDeploymentId();

    // ── 保护条件：current / 运行中 不可删 ─────────────────────────────
    const appRoot = seedApp(workDir, APP_A, [`1.0.0-${DEP_A1}`, `1.0.1-${DEP_A2}`]);
    const currentKey = readCurrentReleaseKey(appRoot);
    assert.strictEqual(currentKey, `1.0.1-${DEP_A2}`, 'current 必须解析到最新 release');
    const delCurrent = canDeleteRelease({
      releaseKey: `1.0.1-${DEP_A2}`,
      currentKey,
      runningDeploymentId: null,
      deploymentId: DEP_A2,
    });
    assert.strictEqual(delCurrent.ok, false, '当前生效版本必须不可删');
    if (!delCurrent.ok) assert.match(delCurrent.reason, /当前生效/);
    const delRunning = canDeleteRelease({
      releaseKey: `1.0.0-${DEP_A1}`,
      currentKey,
      runningDeploymentId: DEP_A1,
      deploymentId: DEP_A1,
    });
    assert.strictEqual(delRunning.ok, false, '运行中的版本必须不可删');
    if (!delRunning.ok) assert.match(delRunning.reason, /正在运行/);
    // 非 current、未运行的历史版本可以删。
    assert.strictEqual(
      canDeleteRelease({
        releaseKey: `1.0.0-${DEP_A1}`,
        currentKey,
        runningDeploymentId: null,
        deploymentId: DEP_A1,
      }).ok,
      true,
      '既非 current 也未运行的历史版本必须可删（否则"撤销部署"名存实亡）',
    );

    // ── 删单个 release：只删目标目录，current 与其他 release 完好 ─────
    const target = path.join(appRoot, 'releases', `1.0.0-${DEP_A1}`);
    const del = deleteReleaseDir(target);
    assert.strictEqual(del.ok, true);
    assert.strictEqual(fs.existsSync(target), false, '目标 release 目录必须被删除');
    assert.strictEqual(
      fs.existsSync(path.join(appRoot, 'releases', `1.0.1-${DEP_A2}`)),
      true,
      '其他 release 不得被误删',
    );
    assert.strictEqual(
      fs.existsSync(path.join(appRoot, 'current')),
      true,
      'current 链不得被误删',
    );
    // 幂等：再删一次不抛错。
    assert.strictEqual(deleteReleaseDir(target).ok, true);

    // ── 卸载整个应用 ─────────────────────────────────────────────────
    // ① executor 可达且成功 → 走 executor（唯一会先停 daemon 的路径）。
    let posted: { path: string; body: unknown } | null = null;
    const viaExecutor = await uninstallApp({
      workDir,
      appId: APP_A,
      post: async (p, body) => {
        posted = { path: p, body };
        return {
          ok: true,
          reached: true,
          status: 200,
          body: { ok: true, stopped: ['d1'], removed: true },
        };
      },
    });
    assert.strictEqual(viaExecutor.ok, true);
    assert.strictEqual(viaExecutor.mode, 'executor');
    assert.deepStrictEqual(viaExecutor.stopped, ['d1']);
    assert.strictEqual(posted!.path, '/api/app-uninstall');
    assert.deepStrictEqual(posted!.body, { appId: APP_A });
    assert.strictEqual(
      fs.existsSync(appRoot),
      true,
      '走 executor 路由时桌面端不得自行删目录（由 executor 删，否则漏掉停 daemon）',
    );

    // ①b **HTTP 200 但目录没删掉**：executor 的 /app-uninstall 把 rmSync 失败
    // catch 进应答体、状态码仍是 200（deploy.ts 的 `{ok:true, removed, error}`）。
    // 只看状态码会把「没删掉」报成成功——用户以为清干净了、实际还在。
    const hiddenFail = await uninstallApp({
      workDir,
      appId: APP_A,
      post: async (): Promise<LocalRouteResult> => ({
        ok: true,
        reached: true,
        status: 200,
        body: { ok: true, stopped: ['d1'], removed: false, error: 'EBUSY: resource busy' },
      }),
    });
    assert.strictEqual(
      hiddenFail.ok,
      false,
      'HTTP 200 但 removed=false 必须判为失败（反证：不得只看状态码）',
    );
    assert.match(String(hiddenFail.error), /EBUSY/);
    // 已停掉的进程仍要如实回报（部分成功），否则用户不知道应用是否还在跑。
    assert.deepStrictEqual(hiddenFail.stopped, ['d1']);

    // ② executor 可达但**拒绝**（如路径校验失败）→ 绝不回落本地删除。
    const refused = await uninstallApp({
      workDir,
      appId: APP_A,
      post: async (): Promise<LocalRouteResult> => ({
        ok: false,
        reached: true,
        status: 400,
        error: 'appId 非法',
      }),
    });
    assert.strictEqual(refused.ok, false);
    assert.strictEqual(refused.mode, 'executor');
    assert.strictEqual(refused.error, 'appId 非法');
    assert.strictEqual(
      fs.existsSync(appRoot),
      true,
      '执行器明确拒绝时不得绕过它 rm -rf（会丢掉"停 daemon"这一步）',
    );

    // ③ executor 连不上 → 回落本地删除（此时无进程登记，删目录是安全的）。
    const offline = await uninstallApp({
      workDir,
      appId: APP_A,
      post: async (): Promise<LocalRouteResult> => ({
        ok: false,
        reached: false,
        error: 'ECONNREFUSED',
      }),
    });
    assert.strictEqual(offline.ok, true);
    assert.strictEqual(offline.mode, 'local');
    assert.strictEqual(fs.existsSync(appRoot), false, 'executor 未运行时必须真的删掉目录');
    // 幂等：目录已不存在时再卸载一次仍返回成功。
    const again = await uninstallApp({
      workDir,
      appId: APP_A,
      post: async (): Promise<LocalRouteResult> => ({ ok: false, reached: false }),
    });
    assert.strictEqual(again.ok, true, '重复卸载必须幂等成功（目录本就不存在）');

    // ④ 越界 appId 在**发起任何请求之前**就被拒（不给 executor 送脏参数）。
    let called = false;
    const evilUninstall = await uninstallApp({
      workDir,
      appId: '../../etc',
      post: async () => {
        called = true;
        return { ok: true, reached: true };
      },
    });
    assert.strictEqual(evilUninstall.ok, false);
    assert.strictEqual(called, false, '越界 appId 不得触达 executor');

    // ── 应用名回溯（日志 → releaseKey→appName）────────────────────────
    // 真实日志行形态（取自本机 executor-2026-09-2*.log）。
    const KEY = '1.0.1-dae29737-f8f2-423f-a0bf-7044b4b8988b-muczolhj-8t4-1';
    const sample = [
      '2026-09-23 02:10:11 [info] [deploy] Downloading package...',
      `2026-09-23 02:10:12 [info] [deploy] Current release for refund-sync now points to ${KEY}`,
      '2026-09-23 02:10:12 [info] [deploy] Deployment complete',
      '[deploy] Current release for 订单同步服务 now points to 1.0.0-dae29737-f8f2-423f-a0bf-7044b4b8988b',
    ].join('\n');
    const hits = parseReleaseAppNames(sample);
    assert.strictEqual(hits.length, 2, '只应识别真正的 Current release 行');
    assert.deepStrictEqual(hits[0], { releaseKey: KEY, appName: 'refund-sync' });
    // 反证：不含关键字的行不得被误匹配（否则会把无关文本当成应用名）。
    assert.deepStrictEqual(parseReleaseAppNames('[deploy] Current release for x'), []);
    assert.deepStrictEqual(parseReleaseAppNames('now points to nothing'), []);

    // 合并：只填 appName===null 的条目，**绝不**覆盖 app.json 的权威值。
    const merged = applyRecoveredAppNames(
      [
        { appName: null, releaseKey: KEY, tag: 'recovered' },
        { appName: '权威名字', releaseKey: KEY, tag: 'authoritative' },
        { appName: null, releaseKey: 'unknown-key', tag: 'unresolved' },
      ],
      new Map([[KEY, 'refund-sync']]),
    );
    assert.strictEqual(merged[0].appName, 'refund-sync', 'null 条目应被回溯值填补');
    assert.strictEqual(
      merged[1].appName,
      '权威名字',
      'app.json 是权威来源，绝不被日志推断覆盖',
    );
    assert.strictEqual(
      merged[2].appName,
      null,
      '回溯不到时必须保持 null（不得用 appId 或空串冒充名字）',
    );

    // ── collectReleaseAppNames：真实日志目录 + 缓存 ───────────────────
    const logDir = path.join(workDir, 'logs');
    fs.mkdirSync(logDir, { recursive: true });
    fs.writeFileSync(
      path.join(logDir, 'executor-2026-09-23.log'),
      `[deploy] Current release for refund-sync now points to ${KEY}\n`,
    );
    resetReleaseAppNameCache();
    const names = collectReleaseAppNames(logDir);
    assert.strictEqual(names.get(KEY), 'refund-sync');
    // 非 executor-YYYY-MM-DD.log 的文件不参与（避免把任意文件当日志解析）。
    fs.writeFileSync(path.join(logDir, 'main.log'), 'garbage');
    resetReleaseAppNameCache();
    assert.strictEqual(collectReleaseAppNames(logDir).get(KEY), 'refund-sync');
    // 目录不存在 → 空 Map（不是异常）。
    assert.strictEqual(collectReleaseAppNames(path.join(workDir, 'nope')).size, 0);
    assert.strictEqual(collectReleaseAppNames(undefined).size, 0);

    console.log('app-uninstall.selftest: OK');
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }

  // ── macOS realpath 前缀错位：当前生效版本的删除保护不能被 /var 软链打断 ──
  // 2026-10-26 CI 实证（desktop-macos-bundle）：`os.tmpdir()` 在 macOS 是
  // `/var/folders/…`，`realpathSync` 却给出 `/private/var/folders/…`；旧实现拿
  // 规范化后的 target 与**未规范化**的 releasesDir 求相对路径 → 恒判越界 →
  // currentKey 恒 null → **「当前生效版本不可删」这道保护在 macOS 上直接失效**
  // （用户能删掉正在用的版本，应用当场不可用）。这不只是显示问题。
  //
  // 本用例在任意非 Windows 平台复现该错位（软链 alias → 真目录）：退回旧写法
  // 时在 Linux 上即转红（实测）。
  if (process.platform !== 'win32') {
    const realRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-uninst-real-'));
    const aliasParent = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-uninst-alias-'));
    const aliasRoot = path.join(aliasParent, 'alias');
    try {
      fs.symlinkSync(realRoot, aliasRoot, 'dir');
      // appRoot 走未规范化的 alias 前缀——与真实调用形态一致。
      const appRoot = seedApp(aliasRoot, APP_A, [`1.0.0-${DEP_A1}`, `1.0.1-${DEP_A2}`]);
      const currentKey = readCurrentReleaseKey(appRoot);
      assert.strictEqual(
        currentKey,
        `1.0.1-${DEP_A2}`,
        '★ macOS 回归：alias 前缀下 current 仍必须解析出 releaseKey（否则删除保护恒失效）',
      );
      const guard = canDeleteRelease({
        releaseKey: `1.0.1-${DEP_A2}`,
        currentKey,
        runningDeploymentId: null,
        deploymentId: DEP_A2,
      });
      assert.strictEqual(
        guard.ok,
        false,
        '★ macOS 回归：当前生效版本必须不可删（曾因 currentKey 恒 null 而放行）',
      );
    } finally {
      fs.rmSync(aliasRoot, { recursive: true, force: true });
      fs.rmSync(aliasParent, { recursive: true, force: true });
      fs.rmSync(realRoot, { recursive: true, force: true });
    }
  }
}

void main();
