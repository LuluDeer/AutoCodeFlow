/**
 * R15 编排页 a11y 真浏览器验收：真栈引导 + 证据/API/PG 工具 + 无障碍审计探针。
 *
 * 只被 e2e/r15-orchestration-a11y*.spec.ts 使用；不含产品代码，不做任何 mock。
 * 真栈 = 独立随机库(真 PostgreSQL) + docker Redis + 真 admin-api dist +
 * 当前 src 的 vite 生产构建(vite preview) + Playwright Chromium。
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:net';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'dotenv';
import { expect } from '@playwright/test';
import type { APIRequestContext, Page, Response } from '@playwright/test';
import { startR10Stack } from './r10-stack.helper';
import {
  type Evidence,
  type Json,
  mkdir,
  record,
  writeJson as writeJsonHelper,
} from './r13-evidence.helper';

export type Stack = Awaited<ReturnType<typeof startR10Stack>>;

export const RUN_DIR = process.env.ACF_R15_A11Y_RUN_DIR ?? '/tmp/acf-browser-r15-orch-a11y';
export const FALSE_GREEN_MODE = process.env.ACF_R15_FALSE_GREEN ?? '';
export const TAUTOLOGY_PROBE = FALSE_GREEN_MODE === 'tautology';
export const RUN_TAG = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

export const apiDir = fileURLToPath(new URL('../../admin-api', import.meta.url));
export const webDir = fileURLToPath(new URL('../', import.meta.url));
export const apiRequire = createRequire(join(apiDir, 'package.json'));
export const { Client } = apiRequire('pg');
export const databaseEnvPath = join(apiDir, '.env');

export let stack: Stack | undefined;
export let bootError: string | undefined;
export let chosenApiPort = '';
export let chosenWebPort = '';
export interface ActiveInfo {
  tag: string;
  testid: string;
  nodeKey: string;
  text: string;
  ariaLabel: string;
  role: string;
}

export function createEvidence(file: string, path: string, url = ''): Evidence {
  return {
    file,
    path,
    url,
    apiUrl: stack?.apiUrl ?? '',
    webUrl: stack?.webUrl ?? '',
    database: stack?.database ?? '',
    browser: 'Playwright bundled Chromium (real browser, no page.route/mock)',
    startedAt: new Date().toISOString(),
    assertions: [],
    clickSequence: [],
    apiStatus: [],
    dbAssertions: [],
    screenshots: [],
    gaps: [],
  };
}

export async function apiCall<T = Json>(
  request: APIRequestContext,
  method: 'GET' | 'POST',
  path: string,
  token?: string,
  data?: Json,
): Promise<{ status: number; body: T; raw: Json; url: string }> {
  const url = `${stack!.apiUrl}/api${path}`;
  const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};
  const options = { headers, ...(data === undefined ? {} : { data }) };
  const resp = method === 'GET' ? await request.get(url, options) : await request.post(url, options);
  const text = await resp.text().catch(() => '');
  let parsed: Json;
  try {
    parsed = text ? JSON.parse(text) : {};
  } catch {
    parsed = { parseError: text.slice(0, 300) };
  }
  return {
    status: resp.status(),
    body: ((parsed?.data ?? parsed) as T),
    raw: parsed,
    url: resp.url(),
  };
}

/** 直连真 PG（PG 连接参数取 apps/admin-api/.env，库名由 startR10Stack 的随机库给出）。 */
export async function dbQuery<T extends Json = Json>(sql: string, params: unknown[] = []): Promise<T[]> {
  const source = existsSync(databaseEnvPath) ? parse(readFileSync(databaseEnvPath)) : {};
  const client = new Client({
    host: process.env.DB_HOST ?? source.DB_HOST ?? '127.0.0.1',
    port: Number(process.env.DB_PORT ?? source.DB_PORT ?? 5432),
    user: process.env.DB_USERNAME ?? source.DB_USERNAME ?? 'postgres',
    password: process.env.DB_PASSWORD ?? source.DB_PASSWORD,
    database: stack!.database,
    connectionTimeoutMillis: 5_000,
  });
  await client.connect();
  try {
    const result: { rows: T[] } = await client.query(sql, params);
    return result.rows;
  } finally {
    await client.end();
  }
}

export async function dbCount(sql: string, params: unknown[] = []): Promise<number> {
  const rows = await dbQuery<{ n: string | number }>(sql, params);
  return Number(rows[0]?.n ?? 0);
}

/** OS 临时端口：并发 agent 各自拿不同端口。 */
export async function freePort(): Promise<number> {
  return await new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

export function waitPost(page: Page, pathname: string): Promise<Response> {
  return page.waitForResponse(
    (r) => {
      if (r.request().method() !== 'POST') return false;
      try {
        return new URL(r.url()).pathname === pathname;
      } catch {
        return false;
      }
    },
    { timeout: 25_000 },
  );
}

/** 真浏览器登录：登录页表单 + 断言 localStorage 落 auth（不注入 token，不走假登录）。 */
export async function browserLoginAs(
  page: Page,
  ev: Evidence,
  username: string,
  password: string,
  expectedRole: RegExp,
): Promise<void> {
  await page.addInitScript(() => {
    // 只在未选过语言时给中文初值；用户切到 en 后刷新不得被 init script 覆回 zh。
    if (!localStorage.getItem('autoflow-lang')) localStorage.setItem('autoflow-lang', 'zh');
  });
  await page.goto(`${stack!.webUrl}/login`);
  await page.getByRole('textbox', { name: '用户名' }).fill(username);
  await page.getByRole('textbox', { name: '密码' }).fill(password);
  await page.locator('form button[type="submit"]').click();
  await expect.poll(() => page.url(), { timeout: 30_000 }).not.toContain('/login');
  await expect.poll(
    async () => page.evaluate(() => localStorage.getItem('autoflow-auth')),
    { timeout: 30_000 },
  ).toBeTruthy();
  const readRole = async (): Promise<string> => {
    const raw = await page.evaluate(() => localStorage.getItem('autoflow-auth'));
    try {
      return String(JSON.parse(raw ?? '{}')?.state?.user?.role ?? '');
    } catch {
      return '';
    }
  };
  await expect.poll(readRole, { timeout: 30_000 }).toMatch(expectedRole);
  const role = await readRole();
  const authRaw = await page.evaluate(() => localStorage.getItem('autoflow-auth'));
  record(ev, '[setup] 浏览器真实登录 admin（role + localStorage auth）', expectedRole.test(role) && !!authRaw, {
    url: page.url(),
    role,
    hasToken: !!authRaw,
  });
}

export function detailUrlFor(graphId: string, runId: string): string {
  return `${stack!.webUrl}/orchestration-graphs/${graphId}?runId=${runId}`;
}

export function runUrlFor(runId: string): string {
  return `${stack!.webUrl}/orchestration-runs/${runId}`;
}

export function nodeLocator(page: Page, nodeKey: string) {
  return page.locator(`[data-testid="orch-node"][data-node-key="${nodeKey}"]`);
}

export async function activeInfo(page: Page): Promise<ActiveInfo> {
  return page.evaluate(() => {
    const el = document.activeElement;
    if (!el) return { tag: '', testid: '', nodeKey: '', text: '', ariaLabel: '', role: '' };
    return {
      tag: el.tagName,
      testid: el.getAttribute('data-testid') ?? '',
      nodeKey: el.getAttribute('data-node-key') ?? '',
      text: (el.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 80),
      ariaLabel: el.getAttribute('aria-label') ?? '',
      role: el.getAttribute('role') ?? '',
    };
  });
}

export function activeDesc(info: ActiveInfo): string {
  return `${info.testid}|${info.ariaLabel}|${info.text}`;
}

export async function tabUntil(
  page: Page,
  predicate: (info: ActiveInfo) => boolean,
  maxTabs: number,
): Promise<{ found: boolean; tabs: number; info: ActiveInfo; trail: Json[] }> {
  const trail: Json[] = [];
  let info = await activeInfo(page);
  if (predicate(info)) return { found: true, tabs: 0, info, trail };
  for (let i = 1; i <= maxTabs; i += 1) {
    await page.keyboard.press('Tab');
    info = await activeInfo(page);
    if (i <= 10 || predicate(info)) trail.push({ tab: i, ...info });
    if (predicate(info)) return { found: true, tabs: i, info, trail };
  }
  return { found: false, tabs: maxTabs, info, trail };
}

/** 可见文本 + aria-label/title/placeholder/alt 的 CJK 泄漏扫描（整页 body，跳过隐藏节点）。 */
export async function cjkAudit(page: Page): Promise<Json> {
  return page.evaluate(() => {
    const CJK = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u3000-\u303f\uff00-\uffef]/;
    const isVisible = (el: Element): boolean => {
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden' || cs.visibility === 'collapse' || cs.opacity === '0') return false;
      return Array.from(el.getClientRects()).some((r) => r.width > 0 && r.height > 0);
    };
    const leaks: Array<Record<string, unknown>> = [];
    let textsChecked = 0;
    let attrsChecked = 0;
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let node = walker.nextNode();
    while (node) {
      const text = (node.textContent ?? '').replace(/\s+/g, ' ').trim();
      const parent = node.parentElement;
      if (text && parent && !/^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE)$/i.test(parent.tagName) && isVisible(parent)) {
        textsChecked += 1;
        if (CJK.test(text)) {
          leaks.push({
            source: 'text',
            tag: parent.tagName,
            testid: parent.getAttribute('data-testid') ?? '',
            text: text.slice(0, 160),
          });
        }
      }
      node = walker.nextNode();
    }
    for (const el of Array.from(document.querySelectorAll('*'))) {
      if (!isVisible(el)) continue;
      for (const attr of ['aria-label', 'title', 'placeholder', 'alt']) {
        const value = (el.getAttribute(attr) ?? '').replace(/\s+/g, ' ').trim();
        if (!value) continue;
        attrsChecked += 1;
        if (CJK.test(value)) {
          leaks.push({
            source: attr,
            tag: el.tagName,
            testid: el.getAttribute('data-testid') ?? '',
            text: value.slice(0, 160),
          });
        }
      }
    }
    return {
      leaks,
      leakCount: leaks.length,
      textsChecked,
      attrsChecked,
      htmlLang: document.documentElement.lang,
      title: document.title,
    };
  });
}

/** 关键元素 WCAG 对比度实测：alpha 合成到不透明底；SVG 节点文字用节点 rect 底色。 */
export async function contrastAudit(
  page: Page,
  targets: Array<{ name: string; selector: string }>,
): Promise<Json[]> {
  return page.evaluate((items) => {
    type RGBA = [number, number, number, number];
    const parseColor = (value: string): RGBA | null => {
      const m = value.match(/rgba?\(([^)]+)\)/);
      if (!m) return null;
      const parts = m[1].split(/[,\s/]+/).filter(Boolean).map((p) => parseFloat(p));
      if (parts.length < 3 || parts.some((n) => Number.isNaN(n))) return null;
      return [parts[0], parts[1], parts[2], parts.length > 3 ? parts[3] : 1];
    };
    const composite = (fg: RGBA, bg: RGBA): RGBA => {
      const a = fg[3];
      return [fg[0] * a + bg[0] * (1 - a), fg[1] * a + bg[1] * (1 - a), fg[2] * a + bg[2] * (1 - a), 1];
    };
    const lum = (c: RGBA): number => {
      const ch = [c[0], c[1], c[2]].map((v) => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
      });
      return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
    };
    const ratio = (a: RGBA, b: RGBA): number => {
      const l1 = lum(a);
      const l2 = lum(b);
      return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    };
    const isVisible = (el: Element): boolean => {
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden' || cs.visibility === 'collapse' || cs.opacity === '0') return false;
      return Array.from(el.getClientRects()).some((r) => r.width > 0 && r.height > 0);
    };
    const effectiveHtmlBg = (el: Element): RGBA => {
      const layers: RGBA[] = [];
      let node: Element | null = el;
      while (node) {
        const cs = getComputedStyle(node);
        const c = parseColor(cs.backgroundColor);
        if (c && c[3] > 0) layers.push(c);
        node = node.parentElement;
      }
      let bg: RGBA = [255, 255, 255, 1];
      for (let i = layers.length - 1; i >= 0; i -= 1) bg = composite(layers[i], bg);
      return bg;
    };
    const results: Array<Record<string, unknown>> = [];
    for (const target of items) {
      for (const el of Array.from(document.querySelectorAll(target.selector))) {
        if (!isVisible(el)) continue;
        const cs = getComputedStyle(el);
        const isSvg = el instanceof SVGElement;
        let fg = parseColor(isSvg ? cs.fill : cs.color);
        if (!fg) continue;
        let bg: RGBA;
        if (isSvg) {
          const node = el.closest('.acf-orch-node');
          const box = node?.querySelector('.acf-orch-node__box');
          const canvas = el.closest('.acf-orch-canvas') ?? el.closest('svg')?.parentElement ?? document.body;
          const base = effectiveHtmlBg(canvas);
          const boxFill = box ? parseColor(getComputedStyle(box).fill) : null;
          bg = boxFill && boxFill[3] > 0 ? composite(boxFill, base) : base;
        } else {
          bg = effectiveHtmlBg(el);
        }
        if (fg[3] < 1) fg = composite(fg, bg);
        const fontSize = parseFloat(cs.fontSize) || 0;
        const fontWeight = parseInt(cs.fontWeight, 10) || 400;
        const large = fontSize >= 24 || (fontSize >= 18.66 && fontWeight >= 600);
        const required = large ? 3 : 4.5;
        const r = ratio(fg, bg);
        results.push({
          name: target.name,
          selector: target.selector,
          tag: el.tagName,
          testid: el.getAttribute('data-testid') ?? '',
          nodeKey: el.closest('[data-node-key]')?.getAttribute('data-node-key') ?? '',
          text: ((el.textContent ?? '') || el.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim().slice(0, 60),
          color: isSvg ? cs.fill : cs.color,
          background: `rgb(${Math.round(bg[0])}, ${Math.round(bg[1])}, ${Math.round(bg[2])})`,
          ratio: Number(r.toFixed(2)),
          required,
          fontSize,
          fontWeight,
          pass: r >= required - 0.01,
        });
      }
    }
    return results;
  }, targets);
}

/** 当前聚焦元素是否真的画出了可见焦点环（含对比度 ≥3:1）。 */
export async function focusRingAudit(page: Page): Promise<Json> {
  return page.evaluate(() => {
    type RGBA = [number, number, number, number];
    const parseColor = (value: string): RGBA | null => {
      const m = value.match(/rgba?\(([^)]+)\)/);
      if (!m) return null;
      const parts = m[1].split(/[,\s/]+/).filter(Boolean).map((p) => parseFloat(p));
      if (parts.length < 3 || parts.some((n) => Number.isNaN(n))) return null;
      return [parts[0], parts[1], parts[2], parts.length > 3 ? parts[3] : 1];
    };
    const composite = (fg: RGBA, bg: RGBA): RGBA => {
      const a = fg[3];
      return [fg[0] * a + bg[0] * (1 - a), fg[1] * a + bg[1] * (1 - a), fg[2] * a + bg[2] * (1 - a), 1];
    };
    const lum = (c: RGBA): number => {
      const ch = [c[0], c[1], c[2]].map((v) => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
      });
      return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
    };
    const ratio = (a: RGBA, b: RGBA): number => {
      const l1 = lum(a);
      const l2 = lum(b);
      return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    };
    const effectiveHtmlBg = (el: Element): RGBA => {
      const layers: RGBA[] = [];
      let node: Element | null = el;
      while (node) {
        const cs = getComputedStyle(node);
        const c = parseColor(cs.backgroundColor);
        if (c && c[3] > 0) layers.push(c);
        node = node.parentElement;
      }
      let bg: RGBA = [255, 255, 255, 1];
      for (let i = layers.length - 1; i >= 0; i -= 1) bg = composite(layers[i], bg);
      return bg;
    };
    const el = document.activeElement;
    if (!el) return { ok: false, reason: 'no activeElement' };
    const focusVisible = el.matches(':focus-visible');
    const cs = getComputedStyle(el);
    if (el instanceof SVGElement) {
      const box = el.querySelector('.acf-orch-node__box');
      const boxCs = box ? getComputedStyle(box) : null;
      const stroke = boxCs?.stroke ?? '';
      const strokeWidth = boxCs ? parseFloat(boxCs.strokeWidth) : 0;
      const fg = parseColor(stroke);
      const canvas = el.closest('.acf-orch-canvas') ?? document.body;
      let bg = effectiveHtmlBg(canvas);
      const boxFill = boxCs ? parseColor(boxCs.fill) : null;
      if (boxFill && boxFill[3] > 0) bg = composite(boxFill, bg);
      const r = fg ? ratio(composite(fg, bg), bg) : 0;
      return {
        ok: focusVisible && strokeWidth >= 2 && r >= 3,
        kind: 'svg',
        testid: el.getAttribute('data-testid') ?? '',
        nodeKey: el.getAttribute('data-node-key') ?? '',
        focusVisible,
        stroke,
        strokeWidth,
        ratio: Number(r.toFixed(2)),
      };
    }
    const outlineStyle = cs.outlineStyle;
    const outlineWidth = parseFloat(cs.outlineWidth) || 0;
    const outlineColor = parseColor(cs.outlineColor);
    const bg = effectiveHtmlBg(el);
    const r = outlineColor ? ratio(composite(outlineColor, bg), bg) : 0;
    return {
      ok: focusVisible && outlineStyle !== 'none' && outlineWidth >= 2 && r >= 3,
      kind: 'html',
      testid: el.getAttribute('data-testid') ?? '',
      tag: el.tagName,
      focusVisible,
      outlineStyle,
      outlineWidth,
      outlineColor: cs.outlineColor,
      ratio: Number(r.toFixed(2)),
    };
  });
}

/** 作用域内可见按钮的可访问名与 Label-in-Name（WCAG 2.5.3）审计。 */
export async function buttonAudit(page: Page, scopeSelector: string): Promise<Json> {
  return page.evaluate((scope) => {
    const root = document.querySelector(scope);
    if (!root) return { count: 0, buttons: [] };
    const isVisible = (el: Element): boolean => {
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0') return false;
      return Array.from(el.getClientRects()).some((r) => r.width > 0 && r.height > 0);
    };
    const buttons = Array.from(root.querySelectorAll('button')).filter(isVisible).map((b) => {
      const aria = (b.getAttribute('aria-label') ?? '').trim();
      const text = (b.textContent ?? '').replace(/\s+/g, ' ').trim();
      const name = aria || (b.getAttribute('title') ?? '').trim() || text;
      return {
        testid: b.getAttribute('data-testid') ?? '',
        text,
        aria,
        name,
        hasName: name.length > 0,
        labelInName: !text || !aria || aria.toLowerCase().includes(text.toLowerCase()),
        disabled: (b as HTMLButtonElement).disabled,
      };
    });
    return { count: buttons.length, buttons };
  }, scopeSelector);
}
export async function bootR15Stack(): Promise<void> {
  mkdir(RUN_DIR);
  try {
    let lastError: unknown;
    for (let attempt = 0; attempt < 4; attempt += 1) {
      chosenApiPort = process.env.ACF_R15_API_PORT ?? String(await freePort());
      chosenWebPort = process.env.ACF_R15_WEB_PORT ?? String(await freePort());
      try {
        stack = await startR10Stack({ apiPort: chosenApiPort, webPort: chosenWebPort });
        lastError = undefined;
        break;
      } catch (error) {
        lastError = error;
        if (!String((error as Error)?.message ?? '').includes('已占用')) break;
      }
    }
    if (!stack) throw lastError ?? new Error('stack undefined');
  } catch (error) {
    bootError = error instanceof Error ? error.message : String(error);
    writeJsonHelper(RUN_DIR, 'stack-error.json', { at: new Date().toISOString(), error: bootError });
    throw error;
  }
  let gitHead = '';
  let gitStatus = '';
  try {
    gitHead = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: webDir, encoding: 'utf8' }).trim();
    gitStatus = execFileSync('git', ['status', '--porcelain'], { cwd: webDir, encoding: 'utf8' }).trim();
  } catch {
    /* 证据字段可选：git 不可用时留空 */
  }
  let apiDistMtime = '';
  try {
    apiDistMtime = statSync(join(apiDir, 'dist/main.js')).mtime.toISOString();
  } catch {
    /* 可选证据字段 */
  }
  writeJsonHelper(RUN_DIR, 'stack.json', {
    at: new Date().toISOString(),
    apiUrl: stack.apiUrl,
    webUrl: stack.webUrl,
    database: stack.database,
    apiPort: chosenApiPort,
    webPort: chosenWebPort,
    admin: 'admin',
    gitHead,
    gitStatus: gitStatus ? gitStatus.split('\n') : [],
    apiDistMtime,
    note: '独立随机库(真 PostgreSQL) + docker Redis + 真 admin-api dist + 当前 src 的 vite 生产构建(vite preview) + Playwright Chromium；端口动态取 OS 临时端口；无 page.route/mock',
  });
}


export async function teardownR15Stack(): Promise<void> {
  try {
    await stack?.cleanup();
  } catch (error) {
    writeJsonHelper(RUN_DIR, 'stack-cleanup-error.json', {
      at: new Date().toISOString(),
      error: error instanceof Error ? error.message : String(error),
    });
  }
  writeJsonHelper(RUN_DIR, 'run-summary.json', {
    at: new Date().toISOString(),
    runTag: RUN_TAG,
    apiPort: chosenApiPort,
    webPort: chosenWebPort,
    bootError,
    stackBooted: !!stack,
    falseGreenMode: FALSE_GREEN_MODE,
    tautologyProbe: TAUTOLOGY_PROBE,
  });
}
