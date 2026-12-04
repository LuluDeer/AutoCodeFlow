/**
 * R23 · task-95：桌面未收口两条的接线守卫。
 *
 *  A. 新窗通知深链：hash 只能带页签字符串，深链对象必须由主进程暂存并在
 *     did-finish-load 后补发；preload 的早到缓冲负责兜住「仍早于 React 订阅」
 *     的窗口期。行为面由 switch-tab-buffer.selftest + 真 Electron
 *     e2e/round23-desktop-deeplink.spec.js 覆盖，这里钉接线锚点。
 *
 *  B. 托盘 skip 传染：round22 原用例把「sendSync 白屏回归」和「托盘重开」绑在
 *     一条里，无托盘宿主时 test.skip 连白屏断言一起跳过。这里钉住拆成两条，
 *     且第一条（不需要托盘）不得出现 test.skip。
 *
 * Run via: npm run test:main
 */
import * as assert from 'node:assert';
import * as fs from 'node:fs';
import * as path from 'node:path';

const ROOT = path.join(__dirname, '..');

function read(rel: string): string {
  return fs.readFileSync(path.join(ROOT, rel), 'utf-8');
}

function main(): void {
  const wm = read('src/main/window-manager.ts');
  const preload = read('src/preload/index.ts');
  const buffer = read('src/main/switch-tab-buffer.ts');

  // A1：主进程暂存归一后的深链（不是原始 meta，也不是只留页签）。
  assert.ok(wm.includes('private pendingDeepLink: unknown = null;'),
    'R23-A: WindowManager 必须暂存新窗深链');
  assert.ok(wm.includes('this.pendingDeepLink = normalized;'),
    'R23-A: openHistory 新窗必须保存白名单归一后的深链');
  // A2：页面加载完再补发，且复用既有 switch-tab 通道。
  assert.ok(wm.includes("target.webContents.once('did-finish-load'"),
    'R23-A: 新窗必须在 did-finish-load 后补发深链');
  assert.ok(wm.includes('sendTabWhenReady(target, deepLink)'),
    'R23-A: 补发必须复用 switch-tab 通道');
  assert.ok(wm.includes('this.pendingDeepLink = null;'),
    'R23-A: 深链必须有一次作废/清空（向导让路与非历史入口）');
  // A3：preload 顶层常驻监听 + 缓冲订阅；不能再只靠 onSwitchTab 临时挂监听。
  assert.ok(buffer.includes('export function createSwitchTabBuffer'),
    'R23-A: 早到缓冲纯函数缺失（selftest 失去被测对象）');
  assert.ok(preload.includes('createSwitchTabBuffer<unknown>()'),
    'R23-A: preload 必须创建 switch-tab 早到缓冲');
  assert.ok(preload.includes("ipcRenderer.on('switch-tab'"),
    'R23-A: preload 顶层必须常驻监听 switch-tab');
  assert.ok(preload.includes('switchTabBuffer.subscribe((raw) => cb(normalizeSwitchTabPayload(raw)))'),
    'R23-A: onSwitchTab 必须从缓冲订阅（订阅时补投并清空）');

  // B：两条用例拆分且 skip 只属于托盘那条。
  const spec = read('e2e/round22-desktop-findings.spec.js');
  // 去注释再判：R23 的解释文字本身会写 test.skip（否则"注释里的词骗过守卫"
  // 这个既有反证形态会复现）。
  const specCode = spec.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  const sendSyncIdx = specCode.indexOf("test('① sendSync 白屏回归");
  const trayIdx = specCode.indexOf("test('①b 托盘重开");
  const drawerIdx = specCode.indexOf("test('② 窄窗历史详情抽屉");
  assert.ok(sendSyncIdx >= 0, 'R23-B: 必须保留独立的 sendSync 白屏回归用例');
  assert.ok(trayIdx > sendSyncIdx, 'R23-B: 托盘重开必须是另一条用例');
  assert.ok(drawerIdx > trayIdx, 'R23-B: 原抽屉用例必须保留');
  const sendSyncBlock = specCode.slice(sendSyncIdx, trayIdx);
  const trayBlock = specCode.slice(trayIdx, drawerIdx);
  assert.ok(!sendSyncBlock.includes('test.skip'),
    'R23-B: sendSync 白屏回归不得被托盘 test.skip 传染');
  assert.ok(trayBlock.includes('test.skip'),
    'R23-B: 托盘重开在无托盘宿主时必须 skip');

  console.log('round23-desktop selftest: deep-link buffer wiring + tray case split passed');
}

main();
