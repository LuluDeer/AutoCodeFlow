import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { AgentGuiSession, GUI_ACTIONS_MAX } from './gui';
import type { GuiDriver, GuiDriverInput } from './gui';
import { normalizeAllowedApp } from './permission-profile';
import {
  guiDriverKind,
  guiSupportedOnPlatform,
  guiUnavailableReason,
} from './gui-capability';
import { createGuiDriver, UnsupportedGuiDriver } from './gui-capability-driver';
import { WindowsGuiDriver } from './gui-windows';
import { X11GuiDriver } from './gui-x11';

// ───────────────── C15：GUI 能力的平台诚实边界 ─────────────────
// 为什么单独钉这一组：单测全绿也可能掩盖「macOS 上仍构造 X11 驱动、靠 probe
// 失败碰巧不报 gui」——那正是用户看到「客户端坏了」的来源。这里既钉纯函数
// 判据（反证有牙：把 darwin 改回 true 就红），也钉 agent-host 的**源码接线**
// （两处入口都必须走纯函数 + 工厂，不许再出现三元 new 驱动）。

const AGENT_HOST_SOURCE_CANDIDATES = [
  // dist-selftest/agent/*.js → <pkg>/src/main/agent/agent-host.ts
  path.join(__dirname, '..', '..', 'src', 'main', 'agent', 'agent-host.ts'),
  path.join(__dirname, '..', 'src', 'main', 'agent', 'agent-host.ts'),
];

function readAgentHostSource(): string {
  const found = AGENT_HOST_SOURCE_CANDIDATES.find((candidate) => fs.existsSync(candidate));
  // 取不到源码 = 判据瞎了（文件改名/目录结构变了），不许静默跳过。
  assert.ok(found, `判据瞎了：找不到 agent-host.ts（试过 ${AGENT_HOST_SOURCE_CANDIDATES.join(' | ')}）`);
  return fs.readFileSync(found as string, 'utf8');
}

function countOccurrences(source: string, needle: string): number {
  return source.split(needle).length - 1;
}

async function assertGuiPlatformBoundary(): Promise<void> {
  // ① 平台支持判据：只有 win32 / linux 为真；darwin 与其它平台一律 false。
  assert.equal(guiSupportedOnPlatform('win32'), true, 'win32 保留 GUI 驱动');
  assert.equal(guiSupportedOnPlatform('linux'), true, 'linux 保留 GUI 驱动');
  assert.equal(guiSupportedOnPlatform('darwin'), false, 'darwin 不报 GUI 能力');
  assert.equal(guiSupportedOnPlatform('DARWIN'), false, '平台串大小写不敏感');
  assert.equal(guiSupportedOnPlatform('freebsd'), false, '未知平台按不支持处理');
  assert.equal(guiSupportedOnPlatform(undefined), false, '缺失平台按不支持处理');

  // ② 驱动选择：darwin 必须返回 null（= 不构造任何驱动、不 probe）。
  assert.equal(guiDriverKind('win32'), 'windows');
  assert.equal(guiDriverKind('linux'), 'x11');
  assert.equal(guiDriverKind('darwin'), null, 'darwin 不得选中任何 native 驱动');
  assert.equal(guiDriverKind('freebsd'), null);

  // ③ 原因文案：支持平台 null；darwin 明说 macOS 并列出替代能力。
  assert.equal(guiUnavailableReason('win32'), null);
  assert.equal(guiUnavailableReason('linux'), null);
  const zhDarwin = guiUnavailableReason('darwin') ?? '';
  assert.match(zhDarwin, /macOS 暂不支持本机 GUI 自动化/, '中文原因必须点名 macOS');
  assert.match(zhDarwin, /browser/, '原因里要列出替代能力 browser');
  assert.match(zhDarwin, /filesystem/, '原因里要列出替代能力 filesystem');
  assert.match(zhDarwin, /本地文件问答/, '原因里要列出本地文件问答');
  assert.match(guiUnavailableReason('darwin', 'en') ?? '', /not supported on macOS/);
  assert.match(guiUnavailableReason('freebsd') ?? '', /当前平台暂不支持/, '其它平台单独措辞');

  // ④ 占位驱动：probe 恒 false、run 直接回原因；支持平台仍拿到原生驱动。
  const darwinDriver = createGuiDriver('darwin');
  assert.ok(darwinDriver instanceof UnsupportedGuiDriver, 'darwin 必须拿到占位驱动');
  assert.equal(await darwinDriver.probe(), false, '占位驱动 probe 恒 false');
  const refused = await darwinDriver.run({ action: 'focus', app: 'notepad' });
  assert.equal(refused.ok, false, '占位驱动不得执行任何动作');
  assert.equal(refused.error, (darwinDriver as UnsupportedGuiDriver).reason, '拒绝原因与平台原因同源');
  assert.ok(createGuiDriver('win32') instanceof WindowsGuiDriver, 'win32 仍用 Windows 后端');
  assert.ok(createGuiDriver('linux') instanceof X11GuiDriver, 'linux 仍用 X11 后端');

  // ⑤ 源码接线：agent-host 两处入口都走纯函数 + 工厂，且不再出现三元 new 驱动。
  const agentHost = readAgentHostSource();
  assert.equal(countOccurrences(agentHost, "process.platform === 'win32' ? new"), 0,
    'agent-host 不得再用 win32 三元选择器选驱动');
  assert.equal(countOccurrences(agentHost, 'new WindowsGuiDriver'), 0,
    'agent-host 不得直接构造 Windows 驱动（应经 createGuiDriver）');
  assert.equal(countOccurrences(agentHost, 'new X11GuiDriver'), 0,
    'agent-host 不得直接构造 X11 驱动（应经 createGuiDriver）');
  assert.ok(countOccurrences(agentHost, 'guiSupportedOnPlatform(') >= 2,
    '能力探测与驱动选择两处都要过平台判据');
  assert.ok(countOccurrences(agentHost, 'createGuiDriver(') >= 2,
    '两处都要经驱动工厂（darwin 因此永不构造 X11 驱动）');

  // ⑥ 真值路径：把 process.platform 临时改成 darwin，走 agent-host 实际用的
  // 那两行表达式（guiSupportedOnPlatform(process.platform) + createGuiDriver(...)），
  // 证明在「macOS 进程」里解析出来的就是占位驱动，而不是 X11 驱动。finally 复原。
  const realPlatform = process.platform;
  try {
    Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true });
    assert.equal(guiSupportedOnPlatform(process.platform), false, 'darwin 进程判据为 false');
    assert.ok(createGuiDriver(process.platform) instanceof UnsupportedGuiDriver,
      'darwin 进程里驱动工厂返回占位驱动（不是 X11GuiDriver）');
  } finally {
    Object.defineProperty(process, 'platform', { value: realPlatform, configurable: true });
  }
  assert.equal(process.platform, realPlatform, '平台覆盖必须复原（否则后续用例全被污染）');
}

const PNG_1PX = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLttAAAAABJRU5ErkJggg==',
  'base64',
);

class FakeDriver implements GuiDriver {
  available = true;
  calls: GuiDriverInput[] = [];
  async probe(): Promise<boolean> { return this.available; }
  async run(input: GuiDriverInput): Promise<{ ok: boolean; detail?: string }> {
    this.calls.push(input);
    if (input.screenshotPath) fs.writeFileSync(input.screenshotPath, PNG_1PX);
    return { ok: true, detail: `app=${input.app}` };
  }
}

async function main(): Promise<void> {
  const workspaceRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-gui-'));
  try {
    await assertGuiPlatformBoundary();

    const driver = new FakeDriver();
    const session = (overrides: Partial<ConstructorParameters<typeof AgentGuiSession>[0]> = {}) =>
      new AgentGuiSession({
        workspaceRoot, driver,
        allowedApps: ['Notepad.exe'], sopCapabilities: ['gui'], hostAccess: 'app-scoped',
        ...overrides,
      });

    // C15：macOS 的占位驱动进同一套启动闸门 → 如实拒绝（不构造 X11、不抛）。
    const macStart = await session({ driver: createGuiDriver('darwin') }).start();
    assert.equal(macStart.ok, false, 'darwin 上 GUI 会话不得通过启动闸门');
    assert.equal(macStart.error, '本机 GUI 后端不可用', '拒绝原因沿用既有闸门措辞');
    assert.equal(driver.calls.length, 0, 'darwin 拒绝路径不得触到任何驱动');

    // 即使直接调用 run 也不能跳过 start 的后端和权限探测。
    const bypass = session();
    assert.equal((await bypass.run({ action: 'click', app: 'notepad', x: 1, y: 1 })).ok, false);
    assert.equal(driver.calls.length, 0);

    assert.equal((await session({ hostAccess: 'none' }).start()).ok, false);
    assert.equal((await session({ sopCapabilities: [] }).start()).ok, false);
    assert.equal((await session({ allowedApps: [] }).start()).ok, false);
    driver.available = false;
    assert.equal((await session().start()).ok, false);
    driver.available = true;
    assert.equal(driver.calls.length, 0, '任一道启动闸拒绝后都不调用 native driver');

    assert.equal(normalizeAllowedApp(' C:\\Windows\\notepad.exe '), null, '路径不得作为应用名');
    assert.equal(normalizeAllowedApp('notepad*'), null, '通配符不得作为应用名');
    assert.equal(normalizeAllowedApp('NOTEPAD.EXE'), 'notepad');

    const gui = session();
    assert.equal((await gui.start()).ok, true);
    for (const bad of [
      { action: 'focus', app: 'cmd' },
      { action: 'shell', app: 'notepad' },
      { action: 'click', app: 'notepad', x: -1, y: 5 },
      { action: 'click', app: 'notepad', x: 1.5, y: 5 },
      { action: 'type', app: 'notepad', text: 'x'.repeat(1025) },
      { action: 'press', app: 'notepad', key: 'ctrl+v' },
      { action: 'wait', app: 'notepad', ms: 5001 },
    ]) {
      assert.equal((await gui.run(bad)).ok, false, `应拒绝 ${JSON.stringify(bad).slice(0, 80)}`);
    }
    assert.equal(driver.calls.length, 0, '畸形/越权动作不得触发 native driver');

    assert.equal((await gui.run({ action: 'focus', app: 'Notepad.EXE' })).ok, true);
    assert.equal((await gui.run({ action: 'click', app: 'notepad', x: 10, y: 20 })).ok, true);
    assert.equal((await gui.run({ action: 'type', app: 'notepad', text: '你好' })).ok, true);
    assert.equal((await gui.run({ action: 'press', app: 'notepad', key: 'ENTER' })).ok, true);
    assert.equal((await gui.run({ action: 'press', app: 'notepad', key: 'escape' })).ok, true);
    const shot = await gui.run({ action: 'screenshot', app: 'notepad' });
    assert.equal(shot.ok, true);
    assert.match(shot.screenshotPath ?? '', /^screenshots\/gui-[0-9a-f-]+\.png$/);
    assert.equal(fs.existsSync(path.join(workspaceRoot, shot.screenshotPath ?? '')), true);
    assert.deepEqual(driver.calls.map((call) => call.app), Array(6).fill('notepad'));
    assert.equal(driver.calls[4].key, 'ESCAPE', 'escape 应映射到 Win32 ESCAPE 虚拟键');
    assert.equal(GUI_ACTIONS_MAX, 40);

    let currentAuthorization = true;
    const hot = session({ isAppStillAllowed: () => currentAuthorization });
    assert.equal((await hot.start()).ok, true);
    assert.equal((await hot.run({ action: 'focus', app: 'notepad' })).ok, true);
    const beforeRevoke = driver.calls.length;
    currentAuthorization = false;
    const revoked = await hot.run({ action: 'click', app: 'notepad', x: 1, y: 1 });
    assert.equal(revoked.ok, false, '保存配置撤销授权后下一动作必须立即停止');
    assert.equal(driver.calls.length, beforeRevoke, '热撤销后不得再触发 native driver');

    console.log('agent/gui selftest: authorization, shape, window-scoped screenshot, platform honesty (C15) passed');
  } finally {
    fs.rmSync(workspaceRoot, { recursive: true, force: true });
  }
}

void main();
