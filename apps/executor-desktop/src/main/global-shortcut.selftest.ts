/**
 * C10（Wave 26）：系统级热键 runtime 自检（无 Electron，全注入替身）。
 *
 * 覆盖：注册成功/失败（conflict/unsupported/invalid）、状态读取、注销、
 * setEnabled 失败回滚、app.whenReady 恢复、will-quit 注销、install 幂等。
 * 运行：npx tsc -p tsconfig.selftest.json && node dist-selftest/global-shortcut.selftest.js
 */
import * as assert from 'node:assert';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  configureGlobalShortcutRuntime,
  createGlobalShortcutController,
  getGlobalShortcutStatus,
  setGlobalShortcutEnabled,
  unregisterGlobalShortcut,
  DEFAULT_GLOBAL_SHORTCUT_ACCELERATOR,
  type GlobalShortcutAppLike,
  type GlobalShortcutConfigStore,
  type GlobalShortcutRegistry,
} from './global-shortcut';

interface FakeConfig extends GlobalShortcutConfigStore {
  enabled: boolean;
  accelerator: string;
  saves: Array<{ globalShortcutEnabled?: boolean }>;
}

function makeConfig(initial: Partial<{ enabled: boolean; accelerator: string }> = {}): FakeConfig {
  const config: FakeConfig = {
    enabled: initial.enabled ?? false,
    accelerator: initial.accelerator ?? DEFAULT_GLOBAL_SHORTCUT_ACCELERATOR,
    saves: [],
    get(key) {
      if (key === 'globalShortcutEnabled') return config.enabled;
      return config.accelerator;
    },
    save(patch) {
      config.saves.push({ ...patch });
      if (typeof patch.globalShortcutEnabled === 'boolean') {
        config.enabled = patch.globalShortcutEnabled;
      }
    },
  };
  return config;
}

interface FakeRegistry extends GlobalShortcutRegistry {
  calls: string[];
  registered: Map<string, () => void>;
  fire(accelerator: string): void;
}

function makeRegistry(behavior: { ok?: boolean; throwMessage?: string } = {}): FakeRegistry {
  const registered = new Map<string, () => void>();
  const calls: string[] = [];
  return {
    calls,
    registered,
    register(accelerator, callback) {
      calls.push(`register:${accelerator}`);
      if (behavior.throwMessage) throw new Error(behavior.throwMessage);
      if (behavior.ok === false || registered.has(accelerator)) return false;
      registered.set(accelerator, callback);
      return true;
    },
    unregister(accelerator) {
      calls.push(`unregister:${accelerator}`);
      registered.delete(accelerator);
    },
    fire(accelerator) {
      registered.get(accelerator)?.();
    },
  };
}

interface FakeApp extends GlobalShortcutAppLike {
  listeners: Map<string, Array<() => void>>;
  resolveReady: () => void;
}

function makeApp(): FakeApp {
  let resolveReady: (() => void) | null = null;
  const ready = new Promise<void>((resolve) => {
    resolveReady = resolve;
  });
  const listeners = new Map<string, Array<() => void>>();
  const app: FakeApp = {
    listeners,
    resolveReady: () => resolveReady?.(),
    whenReady: () => ready,
    on(event, listener) {
      const list = listeners.get(event) ?? [];
      list.push(listener);
      listeners.set(event, list);
      return app;
    },
  };
  return app;
}

function testRegisterSuccess(): void {
  const registry = makeRegistry();
  const config = makeConfig();
  let triggered = 0;
  const runtime = createGlobalShortcutController({
    configStore: config,
    registry,
    app: null,
    onTrigger: () => { triggered += 1; },
  });

  assert.deepStrictEqual(runtime.getGlobalShortcutStatus(), {
    enabled: false,
    registered: false,
    accelerator: DEFAULT_GLOBAL_SHORTCUT_ACCELERATOR,
    reason: null,
    detail: null,
  }, '初始：未启用、未注册、默认键位');

  const result = runtime.setEnabled(true);
  assert.strictEqual(result.ok, true, '启用成功');
  assert.deepStrictEqual(registry.calls, [`register:${DEFAULT_GLOBAL_SHORTCUT_ACCELERATOR}`], '调用 register');
  assert.strictEqual(config.enabled, true, '成功才把配置写为 enabled');
  const status = runtime.getGlobalShortcutStatus();
  assert.strictEqual(status.enabled, true, '状态 enabled=true');
  assert.strictEqual(status.registered, true, '状态 registered=true');
  assert.strictEqual(status.reason, null, '成功后 reason=null');

  registry.fire(DEFAULT_GLOBAL_SHORTCUT_ACCELERATOR);
  assert.strictEqual(triggered, 1, '触发回调被调用一次');

  const off = runtime.setEnabled(false);
  assert.strictEqual(off.ok, true, '关闭成功');
  assert.deepStrictEqual(registry.calls, [
    `register:${DEFAULT_GLOBAL_SHORTCUT_ACCELERATOR}`,
    `unregister:${DEFAULT_GLOBAL_SHORTCUT_ACCELERATOR}`,
  ], '关闭调用 unregister');
  assert.strictEqual(config.enabled, false, '关闭写回配置');
  assert.strictEqual(runtime.getGlobalShortcutStatus().registered, false, '关闭后 registered=false');

  // 直接 API：注册新键位会先注销旧键，再注册新键；onTrigger 参数覆盖默认回调。
  let secondTriggered = 0;
  const direct = runtime.registerGlobalShortcut('Alt+Shift+W', () => { secondTriggered += 1; });
  assert.strictEqual(direct.ok, true, '直接 registerGlobalShortcut 成功');
  registry.fire('Alt+Shift+W');
  assert.strictEqual(secondTriggered, 1, '直接注册的回调生效');
  runtime.unregisterGlobalShortcut();
  assert.strictEqual(registry.registered.size, 0, 'unregisterGlobalShortcut 清空注册');
  assert.strictEqual(runtime.getGlobalShortcutStatus().registered, false, '注销后状态 registered=false');
}

function testConflict(): void {
  const registry = makeRegistry({ ok: false });
  const config = makeConfig();
  const runtime = createGlobalShortcutController({
    configStore: config,
    registry,
    app: null,
    onTrigger: () => {},
  });
  const result = runtime.setEnabled(true);
  assert.strictEqual(result.ok, false, 'register 返回 false → 失败');
  assert.strictEqual(result.reason, 'conflict', '失败原因 conflict');
  assert.ok((result.detail ?? '').includes('returned false'), 'detail 保留可读原因');
  assert.strictEqual(config.enabled, false, '失败回滚为关闭');
  const status = runtime.getGlobalShortcutStatus();
  assert.strictEqual(status.enabled, false, '状态 enabled=false（回滚）');
  assert.strictEqual(status.registered, false, '状态 registered=false');
  assert.strictEqual(status.reason, 'conflict', '回滚后仍保留失败原因供 UI 展示');
}

function testUnsupported(): void {
  for (const registry of [null] as const) {
    const config = makeConfig();
    const runtime = createGlobalShortcutController({
      configStore: config,
      registry,
      app: null,
      onTrigger: () => {},
    });
    const result = runtime.setEnabled(true);
    assert.strictEqual(result.ok, false, '无 globalShortcut API → 失败');
    assert.strictEqual(result.reason, 'unsupported', '失败原因 unsupported');
    assert.strictEqual(config.enabled, false, 'unsupported 也回滚为关闭');
    assert.strictEqual(runtime.getGlobalShortcutStatus().reason, 'unsupported', '状态保留 unsupported');
    assert.strictEqual(runtime.getGlobalShortcutStatus().registered, false, '未注册');

    // registerGlobalShortcut 失败语义相同
    const direct = runtime.registerGlobalShortcut('Alt+Shift+W', () => {});
    assert.strictEqual(direct.ok, false, '直接注册也失败');
    assert.strictEqual(direct.reason, 'unsupported', '直接注册原因 unsupported');
  }
}

function testInvalid(): void {
  const registry = makeRegistry();
  const config = makeConfig({ accelerator: 'CommandOrControl+' });
  const runtime = createGlobalShortcutController({
    configStore: config,
    registry,
    app: null,
    onTrigger: () => {},
  });
  const result = runtime.setEnabled(true);
  assert.strictEqual(result.ok, false, '悬空 + 的 accelerator → invalid');
  assert.strictEqual(result.reason, 'invalid', '失败原因 invalid');
  assert.deepStrictEqual(registry.calls, [], 'invalid 不调用 globalShortcut.register');
  assert.strictEqual(config.enabled, false, 'invalid 回滚为关闭');

  const direct = runtime.registerGlobalShortcut('   ', () => {});
  assert.strictEqual(direct.reason, 'invalid', '空 accelerator → invalid');
  const nonString = runtime.registerGlobalShortcut(42 as unknown as string, () => {});
  assert.strictEqual(nonString.reason, 'invalid', '非字符串 accelerator → invalid');

  const throwing = makeRegistry({ throwMessage: 'Invalid accelerator format' });
  const runtimeThrow = createGlobalShortcutController({
    configStore: makeConfig(),
    registry: throwing,
    app: null,
    onTrigger: () => {},
  });
  assert.strictEqual(runtimeThrow.setEnabled(true).reason, 'invalid', 'register 抛无效键位错误 → invalid');

  const throwingGeneric = makeRegistry({ throwMessage: 'operation not permitted' });
  const runtimeGeneric = createGlobalShortcutController({
    configStore: makeConfig(),
    registry: throwingGeneric,
    app: null,
    onTrigger: () => {},
  });
  assert.strictEqual(runtimeGeneric.setEnabled(true).reason, 'unsupported', '其它 register 异常 → unsupported');
}

async function testLifecycle(): Promise<void> {
  const registry = makeRegistry();
  const config = makeConfig({ enabled: true, accelerator: 'Alt+Shift+W' });
  const app = makeApp();
  let triggered = 0;
  const runtime = createGlobalShortcutController({
    configStore: config,
    registry,
    app,
    onTrigger: () => { triggered += 1; },
  });
  runtime.install();
  runtime.install(); // 幂等

  assert.deepStrictEqual(registry.calls, [], 'app ready 前不注册');
  assert.strictEqual((app.listeners.get('will-quit') ?? []).length, 1, 'will-quit 只挂一次');

  app.resolveReady();
  await Promise.resolve();
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.deepStrictEqual(registry.calls, ['register:Alt+Shift+W'], 'app ready 后按配置恢复注册');
  assert.strictEqual(runtime.getGlobalShortcutStatus().registered, true, '恢复后 registered=true');
  registry.fire('Alt+Shift+W');
  assert.strictEqual(triggered, 1, '恢复后的回调接到 onTrigger');

  for (const listener of app.listeners.get('will-quit') ?? []) listener();
  assert.ok((registry.calls as string[]).includes('unregister:Alt+Shift+W'), 'will-quit 注销快捷键');
  assert.strictEqual(runtime.getGlobalShortcutStatus().registered, false, 'will-quit 后未注册');

  // 默认关闭：ready 后不注册。
  const registry2 = makeRegistry();
  const runtime2 = createGlobalShortcutController({
    configStore: makeConfig({ enabled: false }),
    registry: registry2,
    app: makeApp(),
    onTrigger: () => {},
  });
  runtime2.install();
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.deepStrictEqual(registry2.calls, [], '配置关闭时 ready 后不注册（默认关闭）');
}

function testTopLevelWrappers(): void {
  const registry = makeRegistry();
  const config = makeConfig();
  configureGlobalShortcutRuntime({
    configStore: config,
    registry,
    app: null,
    onTrigger: () => {},
  });
  assert.strictEqual(setGlobalShortcutEnabled(true).ok, true, '顶层 setGlobalShortcutEnabled 成功');
  assert.strictEqual(getGlobalShortcutStatus().registered, true, '顶层 getGlobalShortcutStatus 读到已注册');
  unregisterGlobalShortcut();
  assert.strictEqual(getGlobalShortcutStatus().registered, false, '顶层 unregisterGlobalShortcut 生效');
  assert.strictEqual(setGlobalShortcutEnabled(false).ok, true, '顶层关闭成功');
}

function testSourceWiring(): void {
  const ipcSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'global-shortcut-ipc.ts'), 'utf8');
  assert.ok(ipcSrc.includes("'acfConsole:globalShortcutStatus'"), 'IPC 字面量 channel: status');
  assert.ok(ipcSrc.includes("'acfConsole:globalShortcutSet'"), 'IPC 字面量 channel: set');
  assert.ok(ipcSrc.includes('windowManager.focusOrOpenStatus()'), '触发回调接 windowManager.focusOrOpenStatus');
  assert.ok(ipcSrc.includes('app.whenReady()'), '生命周期经 app.whenReady() 接线');
  assert.ok(ipcSrc.includes('registerGlobalShortcutIpcHandlers'), '导出 guarded IPC 注册入口');
  const configSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'config-store.ts'), 'utf8');
  assert.ok(/globalShortcutEnabled:\s*false/.test(configSrc), '系统热键默认关闭写入 config defaults');
  assert.ok(/globalShortcutAccelerator:\s*'CommandOrControl\+Shift\+E'/.test(configSrc),
    '系统热键默认 accelerator 写入 config defaults');
  assert.ok(configSrc.includes('saveGlobalShortcutConfig'), '系统热键配置写入经专用 setter');
}

async function main(): Promise<void> {
  testRegisterSuccess();
  testConflict();
  testUnsupported();
  testInvalid();
  await testLifecycle();
  testTopLevelWrappers();
  testSourceWiring();
  assert.strictEqual(typeof DEFAULT_GLOBAL_SHORTCUT_ACCELERATOR, 'string', '默认 accelerator 常量存在');
  console.log('global-shortcut.selftest: all assertions passed (register/failure/unsupported/unregister/status/lifecycle)');
}

main().catch((err: unknown) => {
  console.error(err);
  process.exitCode = 1;
});
