#!/usr/bin/env node
/**
 * 文档截图采集器 · 桌面端（executor-desktop，Electron）
 *
 * 前置：
 *   1) `cd apps/executor-desktop && npm run build`（产出 dist/main + dist/renderer）
 *   2) admin-api 在跑，`.env` 里有 EXECUTOR_SECRET（桌面端执行器注册用它换在线态）
 *   3) pngquant（可选，已在压缩步骤单独执行）
 *
 * 用法：
 *   node scripts/capture-desktop-screenshots.mjs \
 *     --api-url http://localhost:3105 \
 *     --secret "$(grep -E '^EXECUTOR_SECRET=' .env | cut -d= -f2-)" \
 *     [--lang zh|en] [--only wizard,status,history] [--out docs/assets/screenshots]
 *
 * 产物（与旧图同名，替换即可）：
 *   <out>/<lang>/executor-desktop/wizard.png        首启配置向导（ACF_FORCE_WIZARD=1）
 *   <out>/<lang>/executor-desktop/status-live.png   状态监控（执行器真实在线 + 运行日志）
 *   <out>/<lang>/executor-desktop/history.png       执行历史（本机有真实台账时才有内容）
 *
 * 为什么不用真实 ~/.config：桌面端 ConfigStore 落在 userData，首启/注册都会写盘。
 * 这里用 ELECTRON_USER_DATA_DIR 指到临时目录（e2e 同款隔离通道），拷一张临时
 * config.json 进去完成「已配置 + 自动启动执行器」，退出即删，不碰开发者配置。
 */
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DESKTOP = path.join(ROOT, 'apps/executor-desktop');
const requireDesktop = createRequire(path.join(DESKTOP, 'package.json'));
const { _electron: electron } = requireDesktop('@playwright/test');
const ELECTRON_BIN = requireDesktop('electron');

const argv = process.argv.slice(2);
const arg = (name, dflt) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : dflt;
};
const API_URL = arg('api-url', 'http://localhost:3105');
const SECRET = arg('secret', process.env.EXECUTOR_SECRET || '');
const OUT = path.resolve(ROOT, arg('out', 'docs/assets/screenshots'));
const LANGS = arg('lang', 'zh,en').split(',').map((s) => s.trim());
const ONLY = new Set(arg('only', 'wizard,status').split(',').map((s) => s.trim()));

if (!SECRET) {
  console.error('缺少 --secret（中台 EXECUTOR_SECRET），桌面端执行器无法注册在线');
  process.exit(2);
}
if (!fs.existsSync(path.join(DESKTOP, 'dist/main/index.js'))) {
  console.error('未构建：先 cd apps/executor-desktop && npm run build');
  process.exit(2);
}

const ENTRY = path.join(DESKTOP, 'dist/main/index.js');
// 端口随机：中台按「地址」唯一，重复注册会 409（executor 会一直处于断连态）。
// 避开本机常驻 executor-node:8002，也避开历史演示占位。
const PORT = 8100 + Math.floor(Math.random() * 800);
const VIEWPORT = { width: 1440, height: 900 }; // 与历史截图一致

// 注册地址必须是**非回环**内网 IP：派发侧对回环恒拒（EXECUTOR_ALLOW_PRIVATE_NETWORK
// 也不放行 localhost），用 127.0.0.1 注册的执行器永远收不到任务，history 也就空。
function lanAddress() {
  for (const list of Object.values(os.networkInterfaces())) {
    for (const net of list || []) {
      if (net.family === 'IPv4' && !net.internal) return net.address;
    }
  }
  return '127.0.0.1';
}
const LAN = arg('lan-address', lanAddress());

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function launch({ userData, wizard, lang, openMain, resize = true }) {
  const env = {
    ...process.env,
    ELECTRON_USER_DATA_DIR: userData,
    // 渲染层 locale 取 navigator.language，必须钉死，否则中英锚点不稳定
    LANG: lang === 'en' ? 'en_US.UTF-8' : 'zh_CN.UTF-8',
    LC_ALL: lang === 'en' ? 'en_US.UTF-8' : 'zh_CN.UTF-8',
  };
  if (wizard) env.ACF_FORCE_WIZARD = '1';
  const app = await electron.launch({
    executablePath: ELECTRON_BIN,
    args: [`--lang=${lang === 'en' ? 'en-US' : 'zh-CN'}`, ENTRY],
    env,
  });
  let win;
  if (openMain) {
    // configured:true 时应用**静默启动到托盘**（产品行为：不弹窗）。主窗只有在
    // 托盘点击 / 二次实例时打开，这里复刻 second-instance 路径唤醒主窗。
    await app.firstWindow({ timeout: 1500 }).catch(() => null);
    await sleep(2500);
    await app.evaluate(({ app }) => app.emit('second-instance', {}, ['--docs-shot'], process.cwd()));
    win = await app.firstWindow({ timeout: 30000 });
  } else {
    win = await app.firstWindow();
  }
  await win.waitForLoadState('domcontentloaded');
  if (resize) await win.setViewportSize(VIEWPORT); // 向导窗口保持产品原生尺寸
  return { app, win };
}

function writeConfig(userData, lang = 'zh') {
  fs.mkdirSync(userData, { recursive: true });
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-desk-work-'));
  // 字段与 src/main/config-store.ts 的 defaults 对齐；token 由主进程启动时
  // migratePlaintextToken 就地加密（safeStorage），截图不会出现明文。
  fs.writeFileSync(
    path.join(userData, 'config.json'),
    JSON.stringify(
      {
        configured: true,
        adminApiUrl: API_URL,
        executorName: 'demo-mac-mini',
        executorHost: '127.0.0.1',
        executorPort: PORT,
        executorAddressPublic: `${LAN}:${PORT}`,
        executorToken: SECRET,
        workDir,
        maxConcurrentTasks: 4,
        autoStart: false,
        autoStartExecutor: false, // 先开窗，再点「启动执行器」，走真实用户路径（也让窗口不被启动阻塞）
        notifyEnabled: true,
        logLevel: 'info',
        // 显式钉死界面语言：Electron 的 navigator.language 在 macOS 上不听 --lang，
        // 靠 config.uiLanguage 才稳定（i18n resolveRendererLocale 优先读它）。
        uiLanguage: lang,
        theme: 'light',
        agentEnabled: false,
        agentPermissionProfile: 'minimal',
      },
      null,
      2,
    ),
  );
}

async function shot(win, file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  await win.screenshot({ path: file });
  console.log(`✔ ${path.relative(ROOT, file)}`);
}

async function tab(win, labelZh, labelEn, lang) {
  const label = lang === 'en' ? labelEn : labelZh;
  const el = win.locator(`button:has-text("${label}")`).first();
  await el.click();
  await sleep(900);
}

async function captureLang(lang) {
  const base = path.join(OUT, lang, 'executor-desktop');

  // ── 1. 首启配置向导 ────────────────────────────────────────────────
  if (ONLY.has('wizard')) {
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-desk-wiz-'));
    // 首启无配置时界面语言只能猜；先落一份「仅语言」的配置，让中英两版都准确
    fs.mkdirSync(userData, { recursive: true });
    fs.writeFileSync(
      path.join(userData, 'config.json'),
      JSON.stringify({ configured: false, uiLanguage: lang, theme: 'light' }),
    );
    const { app, win } = await launch({ userData, wizard: true, lang, resize: false });
    try {
      await win
        .locator(lang === 'en' ? 'text=Welcome' : 'text=欢迎使用')
        .first()
        .waitFor({ timeout: 20000 });
      await sleep(700);
      await shot(win, path.join(base, 'wizard.png'));
    } finally {
      await app.close();
      fs.rmSync(userData, { recursive: true, force: true });
    }
  }

  // ── 2. 状态监控 + 3. 执行历史（同一实例，先等执行器真在线）───────────
  if (ONLY.has('status') || ONLY.has('history')) {
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'acf-desk-run-'));
    writeConfig(userData, lang);
    const { app, win } = await launch({ userData, wizard: false, lang, openMain: true });
    try {
      await win.waitForLoadState('domcontentloaded');
      // history 需要真实记录：先确保执行器在线，再注入一条执行
      if (ONLY.has('status') || ONLY.has('history')) {
        // 先切「状态监控」页（openMain 唤醒的主窗默认停在 workbench tab），
        // 再点「启动执行器」——走真实用户路径，并等徽标变「在线运行中 / Online」
        await tab(win, '状态监控', 'Status', lang);
        const startBtn = win
          .locator(`button:has-text("${lang === 'en' ? 'Start executor' : '启动执行器'}")`)
          .first();
        if (await startBtn.count()) {
          await startBtn.waitFor({ state: 'visible', timeout: 15000 });
          await startBtn.click();
        }
        const running = win
          .locator(lang === 'en' ? 'text=Online' : 'text=在线运行中')
          .first();
        await running.waitFor({ timeout: 60000 });
        await sleep(7000); // 让运行日志积累若干条（注册/心跳/连接）
      }
      if (ONLY.has('status')) {
        await shot(win, path.join(base, 'status-live.png'));
      }
      if (ONLY.has('history')) {
        // 历史页读的是**本机** <workDir>/meta 台账：临时实例里必然空态，
        // 只有真实用过这台机器的客户端才有内容，故默认不拍（--only 显式要求时才拍）。
        await tab(win, '历史', 'History', lang);
        await sleep(1500);
        await shot(win, path.join(base, 'history.png'));
      }
    } finally {
      await app.close();
      fs.rmSync(userData, { recursive: true, force: true });
    }
  }
}

for (const lang of LANGS) {
  await captureLang(lang);
}
console.log('完成。压缩：pngquant --quality=78-96 --force --ext .png --skip-if-larger <files>');
