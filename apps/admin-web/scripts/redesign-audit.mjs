// redesign-audit.mjs — 重构验收：多视口 + 双主题的版式/可用性取证。
//
// 与 redesign-shots.mjs 的区别：不只截图，还做机器判定——
//   ① 横向溢出（documentElement.scrollWidth > clientWidth）
//   ② 交互元素重叠（按钮/链接/输入框两两相交）
//   ③ 被裁剪的文本（overflow hidden 且 scrollWidth 超容器）
//   ④ 过小字号（<11px 的可见文本）
//   ⑤ 关键结构计数（.cx-card / .cx-kpi / 卡片头数量）
//   ⑥ 页面错误（pageerror + console.error，过滤已知 404）
//
// 用法：
//   node scripts/redesign-audit.mjs --dir after
//   node scripts/redesign-audit.mjs --dir after --viewports 1440x900,390x844 --modes light
//   node scripts/redesign-audit.mjs --dir after --pages dashboard --workbench-session
//
// 依赖 dev server：WALKTHROUGH_BASE_URL（默认 http://127.0.0.1:5177）。
import { chromium } from 'playwright-core';
import { mkdirSync, writeFileSync } from 'node:fs';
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
const hasFlag = (name) => argv.includes(`--${name}`);

const DIR = argVal('dir', 'audit');
const ONLY = argVal('pages', 'dashboard,workbench').split(',').filter(Boolean);
const VIEWPORTS = argVal('viewports', '1440x900,1280x800,1024x768,390x844')
  .split(',')
  .map((s) => s.split('x').map(Number))
  .map(([width, height]) => ({ width, height }));
const MODES = argVal('modes', 'light,dark').split(',').filter(Boolean);
const WITH_SESSION = hasFlag('workbench-session');
const OUT = join('/tmp/acf-redesign', DIR);
mkdirSync(OUT, { recursive: true });

const PAGES = { dashboard: '/dashboard', workbench: '/workbench' };

// ── 会话态夹具：让工作台渲染 rail 行 + 时间线 + 审批卡，而不是只有空态 ──
const now = Date.now();
const SESSIONS = [
  { sessionId: 'ws-7f3a91c2', title: '把上周的入驻审核 SOP 跑一遍', status: 'running', kind: 'chat', createdAt: new Date(now - 4 * 60e3).toISOString() },
  { sessionId: 'ws-b21d44ae', title: '复盘失败执行并给出改进建议', status: 'waiting_approval', kind: 'chat', createdAt: new Date(now - 26 * 60e3).toISOString() },
  { sessionId: 'ws-19cc8b70', title: '生成每日巡检计划草案', status: 'completed', kind: 'plan', createdAt: new Date(now - 3 * 3600e3).toISOString() },
  { sessionId: 'ws-55aa02d1', title: '核对发票与报销单差异', status: 'failed', kind: 'chat', createdAt: new Date(now - 26 * 3600e3).toISOString() },
  { sessionId: 'ws-8e0b6d43', title: '给新同事准备环境检查清单', status: 'completed', kind: 'chat', createdAt: new Date(now - 50 * 3600e3).toISOString() },
];
const SESSION_DETAIL = {
  sessionId: 'ws-7f3a91c2',
  title: '把上周的入驻审核 SOP 跑一遍',
  kind: 'chat',
  status: 'running',
  phase: 'executing',
  stepCount: 6,
  toolCallCount: 4,
  approvals: { pending: 1, granted: 2 },
  createdAt: new Date(now - 4 * 60e3).toISOString(),
  updatedAt: new Date(now - 8e3).toISOString(),
  steps: [
    { seq: 1, role: 'user', content: '把上周的入驻审核 SOP 跑一遍，重点看被驳回的两单。', createdAt: new Date(now - 4 * 60e3).toISOString() },
    { seq: 2, role: 'assistant', content: '收到。我先读取 SOP 与上周的两单驳回记录，再按步骤执行。', createdAt: new Date(now - 3.6 * 60e3).toISOString() },
    { seq: 3, role: 'tool', content: 'sop.read(sop-0001) → 12 个步骤，3 个审批点', createdAt: new Date(now - 3.2 * 60e3).toISOString() },
    { seq: 4, role: 'assistant', content: '已定位两单驳回原因：营业执照地址与合同主体不一致。接下来我会打开审核台逐单核对。', createdAt: new Date(now - 2.4 * 60e3).toISOString() },
    { seq: 5, role: 'tool', content: 'desktop.click("#review-queue > 第 2 行") → 已打开订单 #A-2041', createdAt: new Date(now - 90e3).toISOString() },
    { seq: 6, role: 'assistant', content: '订单 #A-2041 的地址字段确认为「朝阳区」而合同为「海淀区」。需要你确认是否按合同地址回填。', createdAt: new Date(now - 20e3).toISOString() },
  ],
  toolCalls: [
    { id: 'tc-1', toolName: 'sop.read', status: 'ok', argsPreview: '{"sopId":"sop-0001"}', outputPreview: '12 steps', createdAt: new Date(now - 3.2 * 60e3).toISOString() },
    { id: 'tc-2', toolName: 'desktop.click', status: 'ok', argsPreview: '{"selector":"#review-queue > 第 2 行"}', outputPreview: 'order #A-2041', createdAt: new Date(now - 90e3).toISOString() },
    { id: 'tc-3', toolName: 'desktop.type', status: 'running', argsPreview: '{"text":"合同地址：海淀区"}', createdAt: new Date(now - 30e3).toISOString() },
    { id: 'tc-4', toolName: 'artifact.write', status: 'pending', argsPreview: '{"name":"review-report.md"}', createdAt: new Date(now - 20e3).toISOString() },
  ],
  approvalItems: [
    { approvalKey: 'ap-7781', toolName: 'desktop.type', status: 'pending', reason: '将修改审核台中的地址字段', argsDigest: 'sha256:9c1f…', createdAt: new Date(now - 25e3).toISOString(), canDecide: true },
  ],
  artifacts: [
    { id: 'art-1', name: 'review-report.md', size: 4821, createdAt: new Date(now - 40e3).toISOString() },
    { id: 'art-2', name: 'diff-A2041.png', size: 182300, createdAt: new Date(now - 35e3).toISOString() },
  ],
  waitingFor: 'approval:ap-7781',
};

async function withWorkbenchSession(route) {
  const req = route.request();
  const url = new URL(req.url());
  const path = url.pathname;
  if (path.endsWith('/workbench/sessions') && req.method() === 'GET') {
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ items: SESSIONS, total: SESSIONS.length, nextCursor: null }),
    });
  }
  if (/\/workbench\/sessions\/[^/]+$/.test(path) && req.method() === 'GET') {
    const id = decodeURIComponent(path.split('/').pop());
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ ...SESSION_DETAIL, sessionId: id }),
    });
  }
  if (path.endsWith('/stream')) return route.abort();
  return apiHandler(route);
}

const handler = WITH_SESSION ? withWorkbenchSession : apiHandler;

const collect = () => {
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    return r.width > 1 && r.height > 1 && cs.visibility !== 'hidden' && cs.display !== 'none' && Number(cs.opacity) > 0.05;
  };
  const label = (el) => {
    const cls = typeof el.className === 'string' ? el.className.split(/\s+/).filter(Boolean).slice(0, 2).join('.') : '';
    const txt = (el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 24);
    return `${el.tagName.toLowerCase()}${el.dataset?.testid ? `[${el.dataset.testid}]` : ''}${cls ? `.${cls}` : ''}${txt ? ` "${txt}"` : ''}`;
  };

  const doc = document.documentElement;
  const hScroll = Math.max(0, doc.scrollWidth - doc.clientWidth);

  const interactive = [...document.querySelectorAll('button, a[href], input, textarea, [role="button"], [role="tab"]')]
    .filter(visible);
  const overlaps = [];
  for (let i = 0; i < interactive.length && overlaps.length < 8; i += 1) {
    for (let j = i + 1; j < interactive.length && overlaps.length < 8; j += 1) {
      const a = interactive[i];
      const b = interactive[j];
      if (a.contains(b) || b.contains(a)) continue;
      const ra = a.getBoundingClientRect();
      const rb = b.getBoundingClientRect();
      const w = Math.min(ra.right, rb.right) - Math.max(ra.left, rb.left);
      const h = Math.min(ra.bottom, rb.bottom) - Math.max(ra.top, rb.top);
      if (w > 2 && h > 2) overlaps.push({ a: label(a), b: label(b), area: Math.round(w * h) });
    }
  }

  const clipped = [];
  const tiny = [];
  for (const el of document.querySelectorAll('body *')) {
    if (!visible(el)) continue;
    const cs = getComputedStyle(el);
    if (/hidden|clip/.test(cs.overflowX) && el.scrollWidth > el.clientWidth + 2 && (el.textContent || '').trim()) {
      clipped.push({ el: label(el), scrollW: el.scrollWidth, clientW: el.clientWidth });
    }
    if (el.children.length === 0 && (el.textContent || '').trim().length > 1) {
      const fs = parseFloat(cs.fontSize);
      if (fs > 0 && fs < 11) tiny.push({ el: label(el), fs });
    }
    if (clipped.length > 12 && tiny.length > 12) break;
  }

  const h1 = document.querySelector('h1');
  return {
    hScroll,
    overlaps,
    clipped: clipped.slice(0, 12),
    tiny: tiny.slice(0, 12),
    cards: document.querySelectorAll('.cx-card').length,
    kpis: document.querySelectorAll('.cx-kpi').length,
    h1: h1 ? { text: (h1.textContent || '').trim().slice(0, 40), fs: parseFloat(getComputedStyle(h1).fontSize) } : null,
    docH: doc.scrollHeight,
    docW: doc.clientWidth,
    bodyBg: getComputedStyle(document.body).backgroundColor,
  };
};

const browser = await chromium.launch({ args: ['--no-sandbox'] });
const report = [];
for (const key of ONLY) {
  for (const vp of VIEWPORTS) {
    for (const mode of MODES) {
      const context = await browser.newContext({ viewport: vp, deviceScaleFactor: 1 });
      await context.route('**/api/**', handler);
      await context.addInitScript(
        ([auth, theme]) => {
          localStorage.setItem('autoflow-auth', auth);
          localStorage.setItem('autoflow-lang', 'zh');
          localStorage.setItem('autoflow-theme', theme);
        },
        [
          JSON.stringify({ state: { token: 'mock-access-token', refreshToken: 'mock-refresh-token', user: USER }, version: 0 }),
          JSON.stringify({ state: { mode }, version: 0 }),
        ],
      );
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
      page.on('console', (m) => {
        if (m.type() === 'error' && !/404|Failed to load resource|ERR_FAILED|EventSource/i.test(m.text())) {
          errors.push(`console: ${m.text().slice(0, 200)}`);
        }
      });
      const path = PAGES[key] + (key === 'workbench' && WITH_SESSION ? '?session=ws-7f3a91c2' : '');
      await page.goto(`${BASE_URL}${path}`, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(1800);
      const metrics = await page.evaluate(collect);
      const tag = `${key}-${vp.width}x${vp.height}-${mode}`;
      await page.screenshot({ path: join(OUT, `${tag}.png`), fullPage: false });
      await page.screenshot({ path: join(OUT, `${tag}-full.png`), fullPage: true });
      const row = { tag, page: key, viewport: vp, mode, errors, ...metrics };
      report.push(row);
      const bad = metrics.hScroll > 1 || metrics.overlaps.length > 0 || errors.length > 0;
      console.log(
        `${bad ? '✗' : '✓'} ${tag}  hScroll=${metrics.hScroll} overlaps=${metrics.overlaps.length} clipped=${metrics.clipped.length} tiny=${metrics.tiny.length} cards=${metrics.cards} kpi=${metrics.kpis} h1=${metrics.h1 ? `${metrics.h1.fs}px` : 'none'} errors=${errors.length}`,
      );
      if (bad) console.log('   ', JSON.stringify({ overlaps: metrics.overlaps, errors, clipped: metrics.clipped.slice(0, 4) }));
      await context.close();
    }
  }
}
await browser.close();

const summary = {
  dir: DIR,
  baseUrl: BASE_URL,
  generatedAt: new Date().toISOString(),
  total: report.length,
  failed: report.filter((r) => r.hScroll > 1 || r.overlaps.length > 0 || r.errors.length > 0).length,
  rows: report,
};
writeFileSync(join(OUT, 'audit.json'), JSON.stringify(summary, null, 2));
console.log(`\n${summary.failed === 0 ? 'PASS' : 'FAIL'}  ${summary.total - summary.failed}/${summary.total} 通过 → ${join(OUT, 'audit.json')}`);
process.exitCode = summary.failed === 0 ? 0 : 1;
