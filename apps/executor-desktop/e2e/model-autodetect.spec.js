// 模型自动探测真机验收（第 4 级）：真 Electron + 本地 HTTP stub 模拟 Ollama /
// LM Studio 的 GET /v1/models，真 UI 点配置页「自动探测」→ 候选可见 → 点「使用」
// → provider 落盘；另测 probeLocalProviders 桥缺失时 renderer 直连降级。
//
// 协议依据（非猜测）：
// - src/main/local-agent/provider.ts：主进程 probeLocalProviders()
//   GET <baseUrl>/models，候选 {id,baseUrl,model,source}；
// - src/renderer/pages/config/local-model-form.ts：缺桥降级 probeLocalModels()
//   同样 GET /v1/models；candidateSavePayload() 不带 apiKey；
// - src/renderer/pages/config/LocalModelSection.tsx：桥优先、缺桥降级，
//   点「使用」走 api.saveProvider() 并刷新列表。
// 配置分区已有稳定 data-testid（config-local-model-section / config-local-model-probe /
// config-probe-candidate-<id> / config-probe-use-<id>），定位走锚点；R29–R33 后
// 设置是独立工作区，经命令中心 cc-entry-nav-config 进入 #config-panel，再按
// SettingsNav 的固定 VIEWS 顺序选 models 分区。
require('./electron-win-cleanup').installWinCleanupHooks();
const { test, expect, _electron: electron } = require('@playwright/test');
const http = require('http');
const path = require('path');
const os = require('os');
const fs = require('fs');
const { switchToTab } = require('./ia-navigation');

const APP_ENTRY = path.join(__dirname, '..', 'dist', 'main', 'index.js');
const ELECTRON_BIN = require('electron');
const MODEL = 'e2e-autodetect-model-42';

/** 在 Ollama/LM Studio 默认端口起 stub；被占用则换另一个，仍占用则报错。 */
function startModelsStub(ports = [11434, 1234]) {
  const state = { requests: [] };
  return new Promise((resolve, reject) => {
    const tryPort = (rest) => {
      if (rest.length === 0) {
        reject(new Error('127.0.0.1:11434 与 127.0.0.1:1234 均被占用，无法起探测 stub'));
        return;
      }
      const port = rest[0];
      const server = http.createServer((req, res) => {
        state.requests.push(`${req.method} ${req.url}`);
        // renderer 直连时页面源是 file://（Origin: null），必须回 CORS 头；
        // 主进程 Node fetch 不查 CORS，所以桥路径有/无这都一样工作。
        const headers = {
          'content-type': 'application/json',
          'access-control-allow-origin': '*',
          'access-control-allow-methods': 'GET, OPTIONS',
          'access-control-allow-headers': 'accept',
        };
        if (req.method === 'OPTIONS') {
          res.writeHead(204, headers);
          res.end();
          return;
        }
        if (req.method === 'GET' && req.url === '/v1/models') {
          res.writeHead(200, headers);
          res.end(JSON.stringify({ data: [{ id: MODEL }, { id: `${MODEL}-extra` }] }));
          return;
        }
        res.writeHead(404, headers);
        res.end('{}');
      });
      server.once('error', (err) => {
        if (err && err.code === 'EADDRINUSE') { tryPort(rest.slice(1)); return; }
        reject(err);
      });
      server.listen(port, '127.0.0.1', () => {
        resolve({ server, port, state, baseUrl: `http://127.0.0.1:${port}/v1` });
      });
    };
    tryPort(ports);
  });
}

/**
 * 缺桥 fixture：生成一个删掉 probeLocalProviders 通道的 preload 副本，并让 main
 * 入口在解析 PRELOAD_PATH 时指向它。只写临时文件，不碰仓库里的 src/dist。
 * contextBridge 暴露的 electronAPI 属性是 non-configurable/non-writable，
 * 渲染层 Object.defineProperty 屏蔽不掉，只能从 preload 产物这一层移除通道。
 */
function writeNoProbeFixtures() {
  const stamp = `${process.pid}-${Date.now()}`;
  const patchedPreload = path.join(os.tmpdir(), `acf-no-probe-preload-${stamp}.js`);
  const mainShim = path.join(os.tmpdir(), `acf-no-probe-main-${stamp}.js`);
  const original = fs.readFileSync(path.join(__dirname, '..', 'dist', 'preload', 'index.js'), 'utf8');
  if (!original.includes('probeLocalProviders:')) {
    throw new Error('preload 产物中找不到 probeLocalProviders 通道，缺桥 fixture 需更新');
  }
  fs.writeFileSync(patchedPreload, original.replace('probeLocalProviders:', '__disabled_probeLocalProviders:'));
  fs.writeFileSync(mainShim, [
    "const path = require('path');",
    "const origJoin = path.join.bind(path);",
    `const shim = ${JSON.stringify(patchedPreload)};`,
    "path.join = function (...args) {",
    "  if (args.length === 2 && args[1] === '../preload/index.js') return shim;",
    "  return origJoin(...args);",
    "};",
    `require(${JSON.stringify(APP_ENTRY)});`,
  ].join('\n'));
  return { patchedPreload, mainShim };
}

/** 隔离 userData + 向导完成 → 返回主窗口；env 带 ACF_FORCE_WIZARD=1。 */
async function launchMain(userData, entry = APP_ENTRY) {
  const app = await electron.launch({
    executablePath: ELECTRON_BIN,
    args: ['--no-sandbox', '--lang=zh-CN', entry],
    env: {
      ...process.env,
      LANG: 'zh_CN.UTF-8',
      LC_ALL: 'zh_CN.UTF-8',
      ELECTRON_USER_DATA_DIR: userData,
      ACF_FORCE_WIZARD: '1',
    },
  });
  const wizard = await app.firstWindow();
  await wizard.waitForLoadState('domcontentloaded');
  await expect(wizard.getByText('欢迎使用').first()).toBeVisible({ timeout: 30_000 });
  const cfg = await wizard.evaluate(() => window.electronAPI.getConfig());
  const statusReady = app.waitForEvent('window', { timeout: 30_000 });
  await wizard.evaluate((c) => {
    void window.electronAPI.saveAndCloseWizard({ ...c, autoStart: false, autoStartExecutor: false });
  }, cfg);
  const win = await statusReady;
  await win.waitForLoadState('domcontentloaded');
  await expect(win.locator('.app')).toHaveCount(1, { timeout: 15_000 });
  return { app, win };
}

async function openLocalModelSection(win) {
  await switchToTab(win, 'config');
  const config = win.locator('#config-panel');
  await expect(config).toBeVisible({ timeout: 15_000 });
  // SettingsNav 的 VIEWS 顺序固定（general/appearance/shortcuts/models/...），
  // models 为第 4 项；无 testid 时按稳定结构定位，避免写死中文文案。
  await config.locator('#settings-nav .cfg-nav-item').nth(3).click();
  await expect(config.getByTestId('config-local-model-section')).toBeVisible({ timeout: 15_000 });
  return config;
}

async function clickProbe(config) {
  // 稳定锚点替代脆弱 role/文案定位：探测后按钮文案会变「重新探测」。
  const btn = config.getByTestId('config-local-model-probe');
  await expect(btn).toHaveCount(1, { timeout: 15_000 });
  await expect(btn).toBeEnabled({ timeout: 15_000 });
  await btn.click();
  return btn;
}

async function assertCandidateRegistered(win, config) {
  const candidates = config.locator('[data-testid^="config-probe-candidate-"]');
  await expect(candidates.first()).toBeVisible({ timeout: 20_000 });
  const row = candidates.filter({ hasText: MODEL }).first();
  await expect(row).toBeVisible({ timeout: 20_000 });
  await expect(row).toContainText(/Ollama|LM Studio|已有地址|Existing URL/);
  // 使用按钮同样改走稳定锚点（旧 role/文案定位在双语下不稳）。
  const useButton = row.locator('[data-testid^="config-probe-use-"]');
  await expect(useButton).toHaveCount(1);
  await expect(useButton).toBeEnabled();
  await useButton.click();

  // 真 IPC 读回（不只看 UI 提示）。
  await expect.poll(async () => {
    const providers = await win.evaluate(() => window.electronAPI.getProviders());
    return providers.data ?? [];
  }, { timeout: 15_000 }).toEqual(expect.arrayContaining([
    expect.objectContaining({ model: MODEL }),
  ]));
}

test.describe('模型自动探测真机验收', () => {
  test.setTimeout(180_000);

  test('桥存在：本地 HTTP stub → 真 UI 自动探测 → 候选 → 使用 → provider 落盘', async () => {
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-autodetect-userdata-'));
    const stub = await startModelsStub();
    let launched;

    try {
      launched = await launchMain(userData);
      const { win } = launched;
      const config = await openLocalModelSection(win);

      const before = stub.state.requests.length;
      await clickProbe(config);
      await expect.poll(() => stub.state.requests.length, { timeout: 20_000 }).toBeGreaterThan(before);
      expect(stub.state.requests.some((r) => r.startsWith('GET /v1/models'))).toBe(true);

      await assertCandidateRegistered(win, config);
      const rawConfig = JSON.parse(fs.readFileSync(path.join(userData, 'config.json'), 'utf8'));
      const persisted = (rawConfig.localAgentProviders ?? []).filter((p) => p.model === MODEL);
      expect(persisted.length).toBeGreaterThanOrEqual(1);
      expect(persisted[0].baseUrl).toBe(stub.baseUrl);

      const shotDir = path.join(__dirname, '..', 'test-results');
      fs.mkdirSync(shotDir, { recursive: true });
      await win.screenshot({ path: path.join(shotDir, 'model-autodetect-bridge.png') });
    } finally {
      if (launched) await launched.app.close();
      stub.server.close();
      fs.rmSync(userData, { recursive: true, force: true });
    }
  });

  test('桥缺失：屏蔽 probeLocalProviders → renderer 直连降级 → 候选 → 使用 → provider 落盘', async () => {
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-autodetect-fallback-userdata-'));
    const stub = await startModelsStub();
    const fixture = writeNoProbeFixtures();
    let launched;

    try {
      launched = await launchMain(userData, fixture.mainShim);
      const { win } = launched;

      // 真缺桥（preload 产物里没有该通道）：typeof 守卫必须走 renderer 直连分支。
      const bridgeType = await win.evaluate(() => typeof window.electronAPI?.probeLocalProviders);
      expect(bridgeType, 'probeLocalProviders 通道应已被屏蔽').toBe('undefined');
      expect(await win.evaluate(() => typeof window.electronAPI?.getProviders)).toBe('function');

      const config = await openLocalModelSection(win);
      const before = stub.state.requests.length;
      await clickProbe(config);
      // 请求数增长证明是 renderer 真发 GET，而不是复用桥的缓存结果。
      // 只有一个端点起了 stub，另一个默认端口连接被拒 ⇒ 每轮只 +1 条到 stub。
      await expect.poll(() => stub.state.requests.length, { timeout: 20_000 }).toBeGreaterThan(before);
      expect(stub.state.requests.slice(before).some((r) => r.startsWith('GET /v1/models'))).toBe(true);

      await assertCandidateRegistered(win, config);
      const rawConfig = JSON.parse(fs.readFileSync(path.join(userData, 'config.json'), 'utf8'));
      const persisted = (rawConfig.localAgentProviders ?? []).filter((p) => p.model === MODEL);
      expect(persisted.length).toBeGreaterThanOrEqual(1);
      expect(persisted[0].baseUrl).toBe(stub.baseUrl);

      const shotDir = path.join(__dirname, '..', 'test-results');
      fs.mkdirSync(shotDir, { recursive: true });
      await win.screenshot({ path: path.join(shotDir, 'model-autodetect-fallback.png') });
    } finally {
      if (launched) await launched.app.close();
      stub.server.close();
      fs.rmSync(userData, { recursive: true, force: true });
      fs.rmSync(fixture.patchedPreload, { force: true });
      fs.rmSync(fixture.mainShim, { force: true });
    }
  });
});
