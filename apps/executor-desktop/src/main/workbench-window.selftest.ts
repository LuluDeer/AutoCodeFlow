/**
 * 阶段 A（ADR-044）selftest：独立工作台窗口退役三通道后的硬契约。
 *
 *  1. preload 白名单形态 —— **从 workbench.ts 源码提取实际 ipcRenderer channel
 *     字面量集合**，与允许集做严格差集；禁用集逐项存在性否决。改源码注释没用，
 *     只有真的把 channel 加回去才会红（变异反证见回报）。 mutation-residue-ok: 说明反证判据非残留变异体
 *  2. loadURL / URL 守卫白名单 —— 拒绝 javascript:/file:/data:/任意 host，
 *     只保留配置的中台同源 http(s) 守卫；已退役的导航 invoke 不再 exposed。
 *  3. 独立 session partition + 六项 webPreferences 安全配置逐项断言，
 *     并与四页 sharedWebPreferences() 的 defaultSession 形态做差异断言。
 *
 * Run via: npm run test:main（新增条目由主控集成）
 */
import * as assert from 'node:assert';
import * as fs from 'node:fs';
import * as path from 'node:path';

import {
  WORKBENCH_CHANNELS,
  WORKBENCH_CHANNEL_VALUES,
  WORKBENCH_SENDER_FLAG,
  WORKBENCH_SESSION_PARTITION,
  buildWorkbenchWebPreferences,
  createWorkbenchBoundsPersistence,
  isAllowedWorkbenchExternalUrl,
  isAllowedWorkbenchUrl,
  isWorkbenchSender,
  normalizePartition,
  resolveWorkbenchUrl,
} from './workbench-window';
import type { Rect } from './window-bounds';
import {
  createGuardedIpcMain,
  isTrustedSenderUrl,
  type RawIpcMainLike,
} from './ipc-sender-guard';
import { normalizeAssignmentId } from './ipc-input-guards';
import { runWorkbenchLocalFileAccessSelftest } from './workbench-local-file-access.selftest';

const ROOT = path.join(__dirname, '..');
const PRELOAD_SRC = path.join(ROOT, 'src', 'preload', 'workbench.ts');
const WINDOW_SRC = path.join(ROOT, 'src', 'main', 'workbench-window.ts');
const IPC_SRC = path.join(ROOT, 'src', 'main', 'workbench-ipc.ts');
const FOUR_PAGE_SRC = path.join(ROOT, 'src', 'main', 'window-manager.ts');
const BASE = 'http://admin.example.local:3105';

const EXPECTED_INVOKE = [
  'workbench:getDesktopContext',
  'workbench:cancelAgentAssignment',
  'workbench:pickLocalFiles',
  'workbench:requestEmployeeFileAccess',
  'workbench:getRecentAgentEvents',
].sort();

const EXPECTED_INVOKE_KEYS = [
  'getDesktopContext',
  'cancelAgentAssignment',
  'pickLocalFiles',
  'requestEmployeeFileAccess',
  'getRecentAgentEvents',
].sort();

const EXPECTED_EXPOSED = [
  ...EXPECTED_INVOKE,
  'workbench:agentEvent', // ipcRenderer.on 订阅（单向推送）
  'workbench:configChanged', // DL-21：只读配置变更单向推送
].sort();

const RETIRED = [
  'workbench:getUrl',
  'workbench:navigate',
  'workbench:close',
] as const;

function check(label: string, fn: () => void): void {
  fn();
  console.log(`ok - ${label}`);
}

// ── 1. preload 实际暴露的 channel 集合（不是注释 / 命名） ───────────────
{
  const source = fs.readFileSync(PRELOAD_SRC, 'utf8');
  const exposed = new Set<string>();
  const re = /\bipcRenderer\.(?:invoke|invokeSync|send|sendSync|on|once|postMessage)\(\s*['"]([^'"]+)['"]/g;
  for (const match of source.matchAll(re)) exposed.add(match[1]);

  check('workbench preload expose 的 channel 集合严格等于五 invoke + 二 event', () => {
    assert.deepStrictEqual([...exposed].sort(), EXPECTED_EXPOSED);
    assert.deepStrictEqual([...WORKBENCH_CHANNEL_VALUES].sort(), EXPECTED_INVOKE);
    assert.deepStrictEqual(Object.keys(WORKBENCH_CHANNELS).sort(), EXPECTED_INVOKE_KEYS);
    assert.strictEqual(WORKBENCH_CHANNELS.getDesktopContext, 'workbench:getDesktopContext');
    assert.strictEqual(WORKBENCH_CHANNELS.cancelAgentAssignment, 'workbench:cancelAgentAssignment');
    assert.strictEqual(WORKBENCH_CHANNELS.pickLocalFiles, 'workbench:pickLocalFiles');
    assert.strictEqual(WORKBENCH_CHANNELS.requestEmployeeFileAccess, 'workbench:requestEmployeeFileAccess');
    assert.strictEqual(WORKBENCH_CHANNELS.getRecentAgentEvents, 'workbench:getRecentAgentEvents');
    // 新增能力只暴露安全面：路径/凭据/执行器子进程 channel 仍一个都没有。
    assert.ok(!source.includes('filePath'), '预加载不得过桥文件路径');
    assert.ok(source.includes("exposeInMainWorld('workbenchApi'"), '必须挂在 workbenchApi 命名空间');
  });

  check('退役三通道在 preload / channel 源 / ipc handler 源中零出现', () => {
    const windowSource = fs.readFileSync(WINDOW_SRC, 'utf8');
    const ipcSource = fs.readFileSync(IPC_SRC, 'utf8');
    for (const channel of RETIRED) {
      assert.ok(!source.includes(channel), `workbench preload 仍含退役 channel: ${channel}`);
      assert.ok(!windowSource.includes(channel), `WORKBENCH_CHANNELS 源仍含退役 channel: ${channel}`);
      assert.ok(!ipcSource.includes(channel), `workbench-ipc handler 源仍含退役 channel: ${channel}`);
    }
  });

  // 禁用集：出现一次就红（含注释里出现也算——src 里刻意不写这些字面量）。
  const forbidden = [
    'config:save', 'config:get', 'executor:stop', 'executor:start',
    'apps:uninstall', 'updater:install', 'agent:get-status', 'config:import',
  ];
  check('workbench preload 绝不含执行器配置/凭据/子进程/卸载/更新 channel', () => {
    for (const channel of forbidden) {
      assert.ok(!source.includes(channel), `workbench preload 泄漏执行器 channel: ${channel}`);
    }
  });

  check('四页全量桥不是工作台 preload（避免共用 PRELOAD_PATH 回潮）', () => {
    assert.ok(!source.includes('bridge-args'), '工作台桥不得复用执行器全量桥依赖');
    assert.ok(!source.includes('electronAPI'), '工作台不得挂四页的 electronAPI 命名空间');
  });
}

// ── 2. loadURL / URL 守卫白名单 ─────────────────────────────────────────
{
  check('resolveWorkbenchUrl 拼接 /workbench，且不硬编码 localhost', () => {
    assert.strictEqual(resolveWorkbenchUrl(BASE), `${BASE}/workbench`);
    assert.strictEqual(resolveWorkbenchUrl(`${BASE}/`), `${BASE}/workbench`);
    assert.strictEqual(resolveWorkbenchUrl(`${BASE}/prefix/`), `${BASE}/prefix/workbench`);
    assert.strictEqual(resolveWorkbenchUrl('https://acf.example.org'), 'https://acf.example.org/workbench');
  });

  check('配置缺失 / 非法协议 / userinfo → 抛明确错误', () => {
    for (const bad of [
      '', '   ', 'javascript:alert(1)', 'file:///etc/passwd', 'data:text/html,x',
      'ftp://admin.example.local', 'http://user:pw@admin.example.local:3105',
      'not-a-url', null, undefined, 42,
    ]) {
      assert.throws(() => resolveWorkbenchUrl(bad), /工作台地址未配置或非法/,
        `非法基址必须拒绝: ${JSON.stringify(bad)}`);
    }
  });

  check('URL 守卫只放中台同源 http(s)，拒绝 javascript:/file:/任意 host', () => {
    const workbenchUrl = resolveWorkbenchUrl(BASE);
    for (const ok of [`${BASE}/login`, `${BASE}/artifacts?x=1`, workbenchUrl]) {
      assert.ok(isAllowedWorkbenchUrl(ok, workbenchUrl), `同源 URL 必须放行: ${ok}`);
    }
    for (const bad of [
      'javascript:alert(1)', 'file:///etc/passwd', 'data:text/html,x', 'about:blank',
      'https://evil.example.org/workbench', 'http://admin.example.local:3105.evil.tld/',
      '//evil.example.org/', '', null, undefined, 42,
    ]) {
      assert.ok(!isAllowedWorkbenchUrl(bad, workbenchUrl), `非白名单 URL 必须拒绝: ${JSON.stringify(bad)}`);
    }
  });

  // P2-4：openExternal 白名单（只允许配置中台 origin + https-only）。
  check('P2-4 openExternal 只允许配置中台 origin 的 https URL', () => {
    const workbenchUrl = resolveWorkbenchUrl('https://admin.example.local:3105');
    for (const ok of [
      'https://admin.example.local:3105/login',
      'https://admin.example.local:3105/artifacts?x=1#top',
      workbenchUrl,
    ]) {
      assert.ok(isAllowedWorkbenchExternalUrl(ok, workbenchUrl), `同源 https 必须放行: ${ok}`);
    }
    for (const bad of [
      'http://admin.example.local:3105/login', // https-only：同 host 的 http 也拒
      'https://evil.example.org/login',
      'https://admin.example.local:3105.evil.tld/',
      'https://admin.example.local:3106/login', // 端口不同 = origin 不同
      'javascript:alert(1)', 'file:///etc/passwd', 'data:text/html,x',
      '', null, undefined, 42,
    ]) {
      assert.ok(
        !isAllowedWorkbenchExternalUrl(bad, workbenchUrl),
        `P2-4 非白名单 URL 必须拒绝: ${JSON.stringify(bad)}`,
      );
    }
    // 配置里是 http 中台时，https 升级不算同源（scheme 不同）——按 origin 全等拒绝。
    assert.strictEqual(
      isAllowedWorkbenchExternalUrl(
        'https://admin.example.local:3105/login',
        resolveWorkbenchUrl('http://admin.example.local:3105'),
      ),
      false,
      'http 配置下不得把 https 链接当作同源放行（origin 全等）',
    );
  });

  // P2-4 SYNC：handler 真的接入白名单；disposition 只作 UX 判断（不是安全边界）。
  check('P2-4 setWindowOpenHandler 接入 isAllowedWorkbenchExternalUrl', () => {
    const source = fs.readFileSync(WINDOW_SRC, 'utf8');
    const start = source.indexOf('setWindowOpenHandler');
    assert.ok(start >= 0, '找不到 setWindowOpenHandler');
    const block = source.slice(start, source.indexOf('will-attach-webview', start));
    assert.ok(
      block.includes('isAllowedWorkbenchExternalUrl(url, activeWorkbenchUrl)'),
      'DL-21：openExternal 仍须经 isAllowedWorkbenchExternalUrl，第二参数改为配置刷新后的白名单地址',
    );
    assert.ok(block.includes('details.disposition'), '保留 disposition 的 UX 分支');
    assert.ok(
      block.includes('shell.openExternal'),
      '允许分支仍走系统浏览器',
    );
    assert.ok(
      !block.includes("parsed.protocol === 'https:'"),
      '旧「任意 https 主机」判据必须被替换——不能留有第二套白名单',
    );
  });
}

// ── 3. 独立 partition / 四项安全配置 ───────────────────────────────────
{
  const prefs = buildWorkbenchWebPreferences();
  check('独立 session partition（persist:acf-workbench，非 defaultSession）', () => {
    assert.strictEqual(prefs.partition, 'persist:acf-workbench');
    assert.strictEqual(WORKBENCH_SESSION_PARTITION, 'persist:acf-workbench');
    assert.notStrictEqual(prefs.partition, '', '四页用 defaultSession(partition="")，工作台必须不同');
    assert.ok(prefs.partition.startsWith('persist:'), '工作台会话需持久化但独立');
  });
  check('contextIsolation:true', () => assert.strictEqual(prefs.contextIsolation, true));
  check('nodeIntegration:false', () => assert.strictEqual(prefs.nodeIntegration, false));
  check('webviewTag:false', () => assert.strictEqual(prefs.webviewTag, false));
  check('webSecurity:true 显式存在（不依赖 Electron 默认值）', () => {
    assert.strictEqual(prefs.webSecurity, true);
    assert.ok('webSecurity' in prefs, 'webSecurity 必须显式写出');
  });
  check('allowRunningInsecureContent:false 显式存在（不依赖 Electron 默认值）', () => {
    assert.strictEqual(prefs.allowRunningInsecureContent, false);
    assert.ok('allowRunningInsecureContent' in prefs, 'allowRunningInsecureContent 必须显式写出');
  });
  check('sandbox:true 且 preload 指向独立 workbench.js', () => {
    assert.strictEqual(prefs.sandbox, true);
    assert.ok(String(prefs.preload).replace(/\\/g, '/').endsWith('/preload/workbench.js'));
    assert.ok(!String(prefs.preload).includes('index.js'));
  });

  check('createWorkbenchWindow 真用该配置 + loadURL，不挂 webview 标签', () => {
    const source = fs.readFileSync(WINDOW_SRC, 'utf8');
    assert.ok(source.includes('webPreferences: buildWorkbenchWebPreferences()'));
    assert.ok(source.includes('win.loadURL(activeWorkbenchUrl)'), '必须 loadURL 而非 webview/loadFile 任意页（DL-21：地址来自可刷新的白名单）');
    assert.ok(source.includes("session.fromPartition(WORKBENCH_SESSION_PARTITION)"));
    assert.ok(source.includes('[WORKBENCH_SENDER_FLAG] = WORKBENCH_SESSION_PARTITION'),
      '工作台 webContents 必须打显式 partition 标记（真机 session.partition 读不到值）');
    assert.ok(source.includes("win.webContents.on('will-navigate'"));
    assert.ok(source.includes("win.webContents.on('will-redirect'"));
    assert.ok(source.includes('will-attach-webview'));
  });

  check('四页 sharedWebPreferences() 仍用 defaultSession + 全量 preload/index.js', () => {
    const source = fs.readFileSync(FOUR_PAGE_SRC, 'utf8');
    const start = source.indexOf('function sharedWebPreferences()');
    assert.ok(start >= 0, '四页 webPreferences 源锚点必须存在');
    const end = source.indexOf('\n}', start);
    const block = source.slice(start, end);
    assert.ok(!block.includes('partition:'), '四页不得被工作台 partition 污染');
    assert.ok(block.includes('PRELOAD_PATH'), '四页仍走全量桥');
    assert.ok(source.includes("path.join(__dirname, '../preload/index.js')"));
    // P3：四页与工作台同口径，显式写死 webSecurity / allowRunningInsecureContent。
    assert.ok(block.includes('webSecurity: true'), '四页必须显式 webSecurity:true');
    assert.ok(
      block.includes('allowRunningInsecureContent: false'),
      '四页必须显式 allowRunningInsecureContent:false',
    );
  });
}

// ── 3b. P3：cancelAgentAssignment 的 assignmentId 长度闸 ────────────────
{
  check('assignmentId ≤256 接受、257/空串/非字符串拒绝（asString 口径，不截断）', () => {
    const atLimit = 'a'.repeat(256);
    assert.deepStrictEqual(normalizeAssignmentId(atLimit), { ok: true, value: atLimit });
    assert.strictEqual(normalizeAssignmentId(undefined).ok, true, 'undefined 表示取消当前全部指派');
    for (const bad of ['a'.repeat(257), '', null, 42, {}, ['x']]) {
      assert.strictEqual(
        normalizeAssignmentId(bad).ok,
        false,
        `非法 assignmentId 必须拒绝: ${String(bad).slice(0, 20)}`,
      );
    }
    // 接线钉子：handler 必须实际使用该闸（而不是只在 preload 侧）。
    const ipcSource = fs.readFileSync(IPC_SRC, 'utf8');
    assert.ok(
      ipcSource.includes('normalizeAssignmentId(assignmentId)'),
      'workbench-ipc 必须对 assignmentId 调用 normalizeAssignmentId',
    );
  });
}

// ── 4. 双向 IPC 隔离：闸的真行为 ───────────────────────────────────────
{
  check('工作台 sender 闸只认中台 origin，四页 file: 页发 workbench:* 被拒', () => {
    const workbenchUrl = resolveWorkbenchUrl(BASE);
    let registered: ((event: unknown, ...args: unknown[]) => unknown) | null = null;
    const raw = {
      handle: (_channel: string, listener: (event: unknown, ...args: unknown[]) => unknown) => {
        registered = listener;
      },
      on: () => undefined,
    } as RawIpcMainLike;
    const guarded = createGuardedIpcMain(raw, { policy: () => ({ devServerUrl: workbenchUrl }) });
    guarded.handle(WORKBENCH_CHANNELS.getDesktopContext, () => 'ok');
    assert.ok(registered !== null);
    const handler = registered as (event: unknown, ...args: unknown[]) => unknown;
    assert.strictEqual(
      handler({ senderFrame: { url: `${BASE}/workbench`, parent: null } }),
      'ok',
      '工作台自己的同源主 frame 可调用',
    );
    assert.throws(
      () => handler({ senderFrame: { url: 'file:///app/dist/renderer/index.html#status', parent: null } }),
      /IPC sender rejected/,
      '四页 file: 页调到 workbench:* 也必须被拒',
    );
  });

  check('四页 sender 策略拒绝工作台远端 URL（反方向隔离）', () => {
    const workbenchUrl = resolveWorkbenchUrl(BASE);
    assert.strictEqual(
      isTrustedSenderUrl(workbenchUrl, {
        devServerUrl: null,
        rendererIndexPath: '/app/dist/renderer/index.html',
      }),
      false,
    );
  });

  check('session.partition 归一：persist: 前缀两形态指向同一分区', () => {
    assert.strictEqual(normalizePartition(WORKBENCH_SESSION_PARTITION), 'acf-workbench');
    assert.strictEqual(normalizePartition('acf-workbench'), 'acf-workbench');
    assert.notStrictEqual(normalizePartition(''), 'acf-workbench');
    assert.strictEqual(normalizePartition(null), null);
    assert.strictEqual(normalizePartition(42), null);
  });

  check('handler 层 isWorkbenchSender 无窗口时 fail-closed', () => {
    assert.strictEqual(isWorkbenchSender(null), false);
    assert.strictEqual(isWorkbenchSender(undefined), false);
    assert.strictEqual(isWorkbenchSender({ id: 1, session: { partition: WORKBENCH_SESSION_PARTITION } }), false);
    assert.strictEqual(isWorkbenchSender({ id: 1, session: { partition: 'acf-workbench' } }), false);
    assert.strictEqual(isWorkbenchSender({ id: 1, [WORKBENCH_SENDER_FLAG]: WORKBENCH_SESSION_PARTITION }), false);
  });
}

// ── 5. TR-01：关闭工作台窗口不得因 closed 回调触碰已销毁窗口而崩溃 ──────
{
  check('TR-01 close 缓存 bounds，closed 只写缓存；窗口销毁后不再 getBounds（重复 3 次稳定）', () => {
    let alive = true;
    const writes: Rect[] = [];
    const persistence = createWorkbenchBoundsPersistence({
      getBounds: () => {
        if (!alive) throw new TypeError('Object has been destroyed');
        return { x: 11, y: 22, width: 1111, height: 777 };
      },
      write: (bounds) => writes.push(bounds),
    });
    // 第一次：close 前缓存，销毁后 flush 只写缓存。
    persistence.remember();
    alive = false;
    assert.doesNotThrow(() => persistence.flush(), 'closed 阶段不得调用 getBounds（旧缺陷：Object has been destroyed）');
    assert.deepStrictEqual(writes, [{ x: 11, y: 22, width: 1111, height: 777 }]);
    // 重复 3 次「关闭 → 重开」生命周期：每次都必须无异常且有新写入。
    for (let i = 0; i < 3; i++) {
      alive = true;
      persistence.remember();
      alive = false;
      assert.doesNotThrow(() => persistence.flush(), `第 ${i + 2} 次关闭不得崩溃`);
    }
    assert.strictEqual(writes.length, 4, '每次关闭都要落一次 bounds');
    // 窗口在销毁后才第一次 remember：安全 no-op，不写入半截值。
    alive = false;
    const empty = createWorkbenchBoundsPersistence({
      getBounds: () => { throw new TypeError('Object has been destroyed'); },
      write: (bounds) => writes.push(bounds),
    });
    assert.doesNotThrow(() => empty.remember());
    assert.doesNotThrow(() => empty.flush());
    assert.strictEqual(writes.length, 4, '没有成功缓存时不得写盘');
  });

  check('TR-01 源码接线：win.on(close) 捕获 + closed 不再直接 win.getBounds()', () => {
    const source = fs.readFileSync(WINDOW_SRC, 'utf8');
    // 去注释后再断言：解释缺陷的注释里会引用 win.getBounds()，不能自我触发。
    const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
    const closedStart = code.indexOf("win.once('closed'");
    assert.ok(closedStart >= 0, 'closed 回调必须存在');
    const closedBlock = code.slice(closedStart, code.indexOf('});', closedStart));
    assert.ok(!closedBlock.includes('win.getBounds('), 'closed 回调不得直接调用已销毁窗口的 getBounds');
    assert.ok(code.includes("win.on('close'"), '必须在 close（销毁前）缓存 bounds');
    assert.ok(closedBlock.includes('boundsPersistence.flush()'), 'closed 只写 close 前缓存');
  });
}

// ── 7. DL-21：配置热更新（源码接线；浏览器路径由 client-ui-r34 探针覆盖） ──
{
  const codeOf = (file: string): string => fs.readFileSync(file, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  const windowCode = codeOf(WINDOW_SRC);
  const ipcCode = codeOf(path.join(ROOT, 'src', 'main', 'ipc-handlers.ts'));
  const pageCode = codeOf(path.join(ROOT, 'src', 'renderer', 'pages', 'LocalWorkbench.tsx'));
  // DL-21 失效横幅在早期拆分时搬到 LocalWorkbenchParts.tsx（主组件体量上限），
  // 仍由 LocalWorkbench 条件渲染——两处一起钉住「订阅 → 条件渲染 → DOM」。
  const partsCode = codeOf(path.join(ROOT, 'src', 'renderer', 'pages', 'LocalWorkbenchParts.tsx'));

  check('DL-21 主进程：config:save 收口广播 + 工作台白名单就地刷新', () => {
    assert.ok(ipcCode.includes("webContents.send('config:changed')"), '必须广播 config:changed');
    assert.ok(ipcCode.includes('refreshWorkbenchConfig()'), '必须刷新工作台导航白名单');
    assert.ok(windowCode.includes('activeWorkbenchUrl = next ?? '), '非法地址必须 fail-closed 清空白名单');
    assert.ok(windowCode.includes('WORKBENCH_CONFIG_CHANGED_EVENT'), '必须推送只读配置变更给工作台');
  });

  check('DL-21 渲染层：只订阅重读、不回写，地址失效有可见提示', () => {
    assert.ok(pageCode.includes('onConfigChanged'), '必须订阅配置变更');
    assert.ok(
      /export function ConfigInvalidBanner\(\)/.test(partsCode) &&
        partsCode.includes('data-testid="wb-config-changed"') &&
        partsCode.includes('role="alert"'),
      '失效提示必须可达 DOM（testid + role + 组件）',
    );
    assert.ok(
      pageCode.includes('<ConfigInvalidBanner') &&
        /configInvalid\s*\?\s*<ConfigInvalidBanner\s*\/>\s*:\s*null/.test(pageCode),
      '页面必须在 configInvalid 时渲染失效横幅（订阅 → DOM 闭环）',
    );
    assert.ok(!pageCode.includes('saveConfig'), '订阅方回写配置会造成递归保存');
  });
}

void runWorkbenchLocalFileAccessSelftest().then(() => {
  console.log('\nworkbench-window selftest passed');
}).catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
