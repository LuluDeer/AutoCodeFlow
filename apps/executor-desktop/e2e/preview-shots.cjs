/**
 * 浏览器 mock 预览截图（无需 Electron）：vite dev + DEV mock（dev-mock-api.ts）。
 *
 *   cd apps/executor-desktop
 *   node e2e/preview-shots.cjs OUT=../artifacts/verification/client-ui-r11/after-r1
 *
 * 可选环境变量：BASE（默认 http://localhost:5199/）、TAG（文件名前缀，默认 shot）、
 * ONLY（逗号分隔的场景名，默认全部）、SIZES（默认 1440x900:light,dark;900x640:light）。
 * 每张图输出一行：场景/主题/尺寸 + 横向溢出与控制台错误统计（溢出 >0 或有错误即需关注）。
 */
const path = require('path');
const { createRequire } = require('module');
const req = createRequire(path.join(process.cwd(), 'package.json'));
const { chromium } = req('playwright');

const BASE = process.env.BASE || 'http://localhost:5199/';
const OUT = process.env.OUT || '/tmp/acf-shots';
const TAG = process.env.TAG || 'shot';
const ONLY = (process.env.ONLY || '').split(',').filter(Boolean);
const SIZES = (process.env.SIZES || '1440x900:light,dark;900x640:light').split(';').map((part) => {
  const [size, themes] = part.split(':');
  const [w, h] = size.split('x').map(Number);
  return { w, h, themes: themes.split(',') };
});

/** 窄窗（≤1100px）下会话栏是覆盖式抽屉：需要操作栏内元素时先呼出。 */
const openRailIfNeeded = async (page) => {
  const toggle = page.locator('.wb-rail-toggle').first();
  if (await toggle.isVisible().catch(() => false)) await toggle.click({ timeout: 3000 });
  await page.waitForTimeout(350);
};

const clickText = async (page, selector, text) => {
  const loc = page.locator(selector, { hasText: text }).first();
  await loc.click({ timeout: 4000 });
};

/** 场景：goto 之后的动作。动作失败只记录，不中断整批截图。 */
const SCENES = {
  'workbench-approval': { tab: 'workbench', async run() {} },
  'workbench-empty': {
    tab: 'workbench',
    async run(page) {
      await openRailIfNeeded(page);
      await page.locator('[data-testid="wb-rail-new"], [data-testid="wb-new-session"]').first().click({ timeout: 4000 });
    },
  },
  'workbench-failed': {
    tab: 'workbench',
    async run(page) { await openRailIfNeeded(page); await clickText(page, '.wb-session-main', '环境依赖安装失败'); },
  },
  'workbench-inspector': {
    tab: 'workbench',
    async run(page) { await page.locator('[data-testid="wb-inspector-toggle"]').first().click({ timeout: 4000 }); await page.waitForTimeout(300); },
  },
  'workbench-dock-runtime': {
    tab: 'workbench',
    async run(page) {
      await page.locator('[data-testid="runtime-dock-toggle"]').first().click({ timeout: 4000 });
      await page.waitForTimeout(600);
    },
  },
  'workbench-dock-logs': {
    tab: 'workbench',
    async run(page) {
      await page.locator('[data-testid="runtime-dock-toggle"]').first().click({ timeout: 4000 });
      await page.locator('[data-testid="runtime-dock-tab-logs"]').first().click({ timeout: 4000 });
      await page.waitForTimeout(900);
    },
  },
  'workbench-palette': {
    tab: 'workbench',
    async run(page) { await page.keyboard.press('Control+k'); },
  },
  'workbench-filter-open': {
    tab: 'workbench',
    async run(page) {
      await page.locator('[data-testid="wb-workspace-filter"]').first().click({ timeout: 4000 });
      await page.waitForTimeout(300);
    },
  },
  'workbench-workspace-menu': {
    tab: 'workbench',
    async run(page) {
      const group = page.locator('[data-testid="wb-project-group"]').first();
      await group.hover({ timeout: 4000 });
      await page.locator('[data-testid="wb-workspace-menu-trigger"]').first().click({ timeout: 4000 });
      await page.waitForTimeout(300);
    },
  },
  'workbench-search-empty': {
    tab: 'workbench',
    async run(page) {
      await openRailIfNeeded(page);
      await page.locator('[data-testid="wb-workspace-search"]').first().click({ timeout: 4000 });
      await page.locator('[data-testid="wb-search"]').first().fill('zzz-no-match');
    },
  },
  status: { tab: 'status', async run() {} },
  logs: { tab: 'logs', async run() {} },
  history: { tab: 'history', async run() {} },
  apps: { tab: 'apps', async run() {} },
  console: { tab: 'console', async run() {} },
  config: { tab: 'config', async run() {} },
  wizard: { tab: 'wizard', async run() {} },
};

const overflowProbe = () => {
  const vw = window.innerWidth;
  const offenders = [];
  for (const el of document.querySelectorAll('body *')) {
    const r = el.getBoundingClientRect();
    if (r.width > 0 && r.right > vw + 1) {
      const style = getComputedStyle(el);
      if (style.position === 'fixed' || style.visibility === 'hidden') continue;
      offenders.push(`${el.tagName.toLowerCase()}.${String(el.className).slice(0, 40)}`);
      if (offenders.length >= 3) break;
    }
  }
  return {
    scrollW: document.scrollingElement ? document.scrollingElement.scrollWidth : 0,
    vw,
    offenders,
  };
};

(async () => {
  const browser = await chromium.launch();
  for (const { w, h, themes } of SIZES) {
    for (const theme of themes) {
      for (const [name, scene] of Object.entries(SCENES)) {
        if (ONLY.length && !ONLY.includes(name)) continue;
        const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 1, colorScheme: theme });
        await ctx.addInitScript((t) => {
          try { localStorage.setItem('acf-theme-mode', t); } catch { /* ignore */ }
        }, theme);
        const page = await ctx.newPage();
        const errs = [];
        page.on('pageerror', (e) => errs.push('pageerror: ' + e.message.slice(0, 160)));
        page.on('console', (m) => { if (m.type() === 'error') errs.push('console: ' + m.text().slice(0, 160)); });
        await page.goto(BASE + '#' + scene.tab, { waitUntil: 'load' });
        await page.waitForTimeout(1200);
        let actionError = null;
        try { await scene.run(page); } catch (e) { actionError = String(e.message).split('\n')[0]; }
        await page.waitForTimeout(700);
        const file = path.join(OUT, `${TAG}-${name}-${theme}-${w}x${h}.png`);
        await page.screenshot({ path: file, fullPage: false });
        const ov = await page.evaluate(overflowProbe);
        const flags = [];
        if (ov.scrollW > ov.vw) flags.push(`HSCROLL ${ov.scrollW}>${ov.vw} [${ov.offenders.join(', ')}]`);
        if (errs.length) flags.push(errs.slice(0, 3).join(' | '));
        if (actionError) flags.push(`action: ${actionError}`);
        console.log(`${name}/${theme}@${w}x${h} ${flags.length ? '⚠ ' + flags.join(' ; ') : 'ok'}`);
        await ctx.close();
      }
    }
  }
  await browser.close();
})();
