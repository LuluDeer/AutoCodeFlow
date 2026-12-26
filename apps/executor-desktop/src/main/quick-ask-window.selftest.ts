/** Quick Ask 窗口生命周期：真模块 + 内存 Electron 替身，不打开桌面窗口。 */
import * as assert from 'node:assert';
import { EventEmitter } from 'node:events';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as url from 'node:url';
import * as ts from 'typescript';

class FakeWindow extends EventEmitter {
  visible: boolean;
  destroyed = false;
  webContents = Object.assign(new EventEmitter(), {
    setWindowOpenHandler() {}, focus() {}, isDevToolsOpened: () => false,
  });
  constructor(options: { show: boolean }) { super(); this.visible = options.show; }
  isDestroyed() { return this.destroyed; }
  isVisible() { return this.visible; }
  isAlwaysOnTop() { return false; }
  show() { this.visible = true; }
  hide() { this.visible = false; }
  focus() {}
  setBounds() {}
  loadFile() { return Promise.resolve(); }
  destroy() { this.destroyed = true; this.emit('closed'); }
}

function quickAskLifecycleSelftest(): void {
  const app = Object.assign(new EventEmitter(), { isReady: () => true });
  let enabled = false;
  const mocks: Record<string, unknown> = {
    electron: { app, BrowserWindow: FakeWindow, nativeTheme: {}, screen: {} },
    './global-shortcut': { getQuickAskShortcutStatus: () => ({ enabled }) },
    './window-manager': { installSessionPermissionPolicy() {}, resolveRendererIndex: () => __filename },
    './theme-colors': { windowBackground: () => '#fff' },
    './navigation-policy': {},
    './logger': { info() {}, warn() {} },
    path, url,
  };
  const source = path.join(__dirname, '..', 'src', 'main', 'quick-ask-window.ts');
  const js = ts.transpileModule(fs.readFileSync(source, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
  }).outputText;
  const api = {} as {
    preloadQuickAskWindow(): void;
    toggleQuickAskWindow(): void;
    getQuickAskWindow(): FakeWindow | null;
  };
  new Function('exports', 'require', '__dirname', 'process', js)(api, (id: string) => mocks[id], __dirname, { env: {} });

  api.preloadQuickAskWindow();
  assert.strictEqual(api.getQuickAskWindow(), null, '热键默认关闭，不得预建隐藏窗抢占首窗');
  enabled = true;
  api.preloadQuickAskWindow();
  const first = api.getQuickAskWindow();
  assert.ok(first && !first.visible, '已启用热键时仍预热隐藏窗');
  api.toggleQuickAskWindow();
  assert.ok(first.visible);
  let prevented = false;
  first.emit('close', { preventDefault() { prevented = true; } });
  assert.ok(prevented && !first.visible && !first.destroyed, '普通关闭只隐藏，保留单例');

  // Windows 会因不可关闭的窗口取消 quit，届时不会再发 will-quit。
  app.emit('before-quit');
  assert.ok(first.destroyed, '必须在 Electron 尝试关闭全部窗口前销毁 Quick Ask');
  api.toggleQuickAskWindow();
  const next = api.getQuickAskWindow();
  assert.ok(next?.visible && next !== first, '退出被拦截后，热键仍可重新创建并唤起窗口');
  next.emit('blur');
  assert.ok(!next.visible, '退出被拦截后，新窗口失焦仍应收起');
  app.emit('before-quit');
  assert.ok(next.destroyed, '二次退出也必须清理新窗口');
}

quickAskLifecycleSelftest();
console.log('quick-ask-window selftest: all assertions passed');
