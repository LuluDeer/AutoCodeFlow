// redesign-shots.mjs — 重构前后视觉取证（无后端，route 夹具供数）。
// 用法: node scripts/redesign-shots.mjs --dir before [--pages dashboard,workbench] [--width 1440] [--height 900]
import { chromium } from 'playwright-core';
import { mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { apiHandler, USER } from './ux-walkthrough.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const BASE_URL = process.env.WALKTHROUGH_BASE_URL || 'http://127.0.0.1:5177';
const argv = process.argv.slice(2);
const argVal = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : fallback;
};
const SHOT_DIR = argVal('dir', 'before');
const WIDTH = Number(argVal('width', '1440'));
const HEIGHT = Number(argVal('height', '900'));
const ONLY = argVal('pages', 'dashboard,workbench').split(',').filter(Boolean);
const OUT = join('/tmp/acf-redesign', SHOT_DIR);
mkdirSync(OUT, { recursive: true });

const PAGES = {
  dashboard: '/dashboard',
  workbench: '/workbench',
  executions: '/executions',
};

const browser = await chromium.launch({ args: ['--no-sandbox'] });
for (const key of ONLY) {
  for (const mode of ['light', 'dark']) {
    const context = await browser.newContext({ viewport: { width: WIDTH, height: HEIGHT }, deviceScaleFactor: 1 });
    await context.route('**/api/**', apiHandler);
    await context.addInitScript(([auth, theme]) => {
      localStorage.setItem('autoflow-auth', auth);
      localStorage.setItem('autoflow-lang', 'zh');
      localStorage.setItem('autoflow-theme', theme);
    }, [
      JSON.stringify({ state: { token: 'mock-access-token', refreshToken: 'mock-refresh-token', user: USER }, version: 0 }),
      JSON.stringify({ state: { mode } , version: 0 }),
    ]);
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(`${BASE_URL}${PAGES[key]}`, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(1600);
    const file = join(OUT, `${key}-${mode}.png`);
    await page.screenshot({ path: file, fullPage: false });
    await page.screenshot({ path: join(OUT, `${key}-${mode}-full.png`), fullPage: true });
    const metrics = await page.evaluate(() => ({
      title: document.title,
      h1: [...document.querySelectorAll('h1,h2,h3')].slice(0, 8).map((e) => `${e.tagName}:${(e.textContent || '').trim().slice(0, 30)}`),
      scrollH: document.documentElement.scrollHeight,
      bodyW: document.body.clientWidth,
      cards: document.querySelectorAll('.ant-card').length,
    }));
    console.log(JSON.stringify({ key, mode, file, errors, metrics }));
    await context.close();
  }
}
await browser.close();
