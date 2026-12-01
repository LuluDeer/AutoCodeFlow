// console-audit.mjs — 全中台「机器判定台」：37 路由 × N 视口 × M 主题的可复现版式/可访问性取证。
//
// 与 redesign-audit.mjs 的关系：本脚本是它的超集，**不改动其既有行为**
// （redesign-audit.mjs 仍只跑 dashboard/workbench，供历史 compare 用）。这里
// 直接 import ux-walkthrough.mjs 的 apiHandler（37 条路由夹具），并把判定项
// 从 6 项扩到 8 项 + 基线 diff。
//
// ── 判定项（每条独立计数；`--only` 可裁剪，基线 diff 依赖默认全集，故 diff 模式会警告）
//   ① hScroll    documentElement.scrollWidth - clientWidth > 1px（body 级横向溢出）
//   ② overlaps   可见交互元素两两相交 > 2px（排除祖先/后代关系，含 label↔input 免报）
//   ③ tiny       可见 leaf 文本节点字号 < 11px（继承祖先字号也算，不只看自身声明）
//   ④ clipped    overflow hidden/clip 且 scrollWidth > clientWidth+2 且含文本
//   ⑤ errors     pageerror + console.error，过滤已知噪声（见 KNOWN_NOISE）
//   ⑥ h1         **新增**：一个页面必须恰好 1 个可见 h1；记录其字号（页头尺度统一验收）
//   ⑦ contrast   **新增（辅助信号）**：getComputedStyle 前景/背景 WCAG 对比度，
//                正文 <4.5:1、大号文本（≥18.66px 或 ≥14px bold）<3:1 计失败；每页最多 8 条
//   ⑧ structure  每页 .cx-card / .cx-kpi / .ant-card / .ant-table / .cx-page-head 计数
//                （判断迭代后页面是否已迁到 V5 词汇；纯计数，不计入失败）
//
// ── 用法（dev server 需先起来；API 全部由 context.route 夹具拦截，无后端依赖）
//   node scripts/console-audit.mjs --dir base                     # 全量基线：37×4×2 = 296
//   node scripts/console-audit.mjs --dir after --baseline base    # 与基线 diff → diff.md
//   node scripts/console-audit.mjs --pages dashboard,workbench    # 只跑指定页
//   node scripts/console-audit.mjs --pages tasks --skip tasks     # 跳过被排除项
//   node scripts/console-audit.mjs --viewports 1440x900,390x844   # 覆盖视口
//   node scripts/console-audit.mjs --modes dark                   # 覆盖主题（light|dark）
//   node scripts/console-audit.mjs --only hScroll,h1 --lenient    # 裁剪判定项 + 只打印不非零退出
//   node scripts/console-audit.mjs --dry-run                      # 只打印覆盖矩阵，不启动浏览器
//   环境变量：WALKTHROUGH_BASE_URL（默认 http://127.0.0.1:5177）、
//             WALKTHROUGH_CHROME_PATH（显式 chromium）、CONSOLE_AUDIT_NAV_TIMEOUT
//
//   产物：/tmp/acf-console-audit/<dir>/{audit.json, summary.md, diff.md, run.log,
//         shots/<page>-<w>x<h>-<mode>.png}  —— **只截首屏，不 fullPage**
//         （296 次访问若 fullPage 会产出数百张巨图，CI/本地都扛不住）。
//   退出码：有失败项 → 1；--lenient → 恒 0（仅打印）。
//
// ── 已知噪声来源（判定为「辅助信号」而非结论，人工复核优先级低于真实缺陷）
//   · contrast：透明背景叠在图片/渐变/glass 卡片上时，祖先链找到的「第一个非透明
//     背景」并非真实视觉底色；antd Tag/Badge 的 ::before 遮罩、position:absolute
//     装饰层同理。另：antd 6 用 CSS 变量 + 半透明色，元素自身 color 可能被后代
//     伪元素覆盖，导致「父节点低对比、子节点正常」的重复样本。
//   · overlaps：label 与 input 的视觉包裹、antd Tooltip 的隐藏副本、绝对定位
//     的装饰元素（aria-hidden 图标层）会产生 2px 级相交；已对 label[for] 免报，
//     其余仍需人工看截图。
//   · tiny/clipped：monaco、CodeMirror、表格内 code span 常用 10~10.5px 等宽字，
//     属于设计约定；数字类 KPI 后缀单位偶发 10px，按失败计数但不一定要修。
//   · errors：vite HMR / React DevTools 提示、以及夹具未覆盖端点（ux-walkthrough
//     的 gaps 集合）在 --strict-errors 下才算失败；默认已过滤（见 KNOWN_NOISE）。
//   · h1：not-found / login 页面本身可能用视觉标题而非 h1，属历史结构，先记录不改。
//
// 依赖：playwright-core（仓库已有，无新增依赖）。
import { chromium } from 'playwright-core';
// 判定项常量表与报告渲染外提：本文件只留 CLI 解析 / 用例编排 / 落盘。
import { ALL_CHECKS, CHECK_LABEL, resolveChecks } from './console-audit-constants.mjs';
import { renderSummary } from './console-audit-report.mjs';
import { mkdirSync, writeFileSync, existsSync, readFileSync, appendFileSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const SRC_DIR = __dirname;

// ─────────────────────────────────────────────────────────────────────────────
// CLI
// ─────────────────────────────────────────────────────────────────────────────
const argv = process.argv.slice(2);
const argVal = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  if (i < 0) return fallback;
  const v = argv[i + 1];
  return v && !v.startsWith('--') ? v : fallback;
};
const hasFlag = (name) => argv.includes(`--${name}`);

const HELP_TEXT = `console-audit.mjs — 全中台浏览器审计（37 路由 × N 视口 × M 主题）

用法:
  node scripts/console-audit.mjs --dir base                     全量基线（37×4×2=296）
  node scripts/console-audit.mjs --dir after --baseline base    与基线对比生成 diff.md
  node scripts/console-audit.mjs --pages dashboard,workbench    只跑指定页面
  node scripts/console-audit.mjs --skip login,not-found         排除页面
  node scripts/console-audit.mjs --viewports 1440x900,390x844   覆盖视口
  node scripts/console-audit.mjs --modes light,dark             覆盖主题
  node scripts/console-audit.mjs --only hScroll,h1,contrast     裁剪判定项
  node scripts/console-audit.mjs --strict-errors                不滤已知控制台噪声
  node scripts/console-audit.mjs --lenient                      有失败项也退出 0
  node scripts/console-audit.mjs --dry-run                      只打印覆盖矩阵

判定项: hScroll overlaps tiny clipped errors h1 contrast（structure 仅计数）
产物:   /tmp/acf-console-audit/<dir>/{audit.json,summary.md,diff.md,run.log,shots/*.png}
环境:   WALKTHROUGH_BASE_URL(默认 http://127.0.0.1:5177) WALKTHROUGH_CHROME_PATH
        CONSOLE_AUDIT_NAV_TIMEOUT(默认 45000ms)
退出码: 有失败项 → 1；--lenient → 0；参数错误 → 2`;

if (hasFlag('help') || hasFlag('h')) {
  console.log(HELP_TEXT);
  process.exit(0);
}

const BASE_URL = process.env.WALKTHROUGH_BASE_URL || 'http://127.0.0.1:5177';
const DIR = argVal('dir', 'audit');
const OUT = join('/tmp/acf-console-audit', DIR);
const SHOTS = join(OUT, 'shots');
const LENIENT = hasFlag('lenient');
const DRY_RUN = hasFlag('dry-run');
const NAV_TIMEOUT = Number(process.env.CONSOLE_AUDIT_NAV_TIMEOUT || 45000);
// 并发 worker 数（每个 worker 建独立 BrowserContext，共享一个 Browser）。
// 296 次访问串行 ~10s/次 ≈ 50min；4 并发实测 ~14min。设 1 可退回完全串行。
const CONCURRENCY = Math.max(1, Number(argVal('concurrency', process.env.CONSOLE_AUDIT_CONCURRENCY || 4)) || 4);

const DEFAULT_VIEWPORTS = '1440x900,1280x800,1024x768,390x844';
const VIEWPORTS = argVal('viewports', DEFAULT_VIEWPORTS)
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean)
  .map((s) => {
    const [w, h] = s.split('x').map(Number);
    if (!w || !h) throw new Error(`bad --viewports entry: ${s}`);
    return { width: w, height: h };
  });
const MODES = (argVal('modes', 'light,dark') || 'light,dark')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);
for (const m of MODES) if (!['light', 'dark'].includes(m)) throw new Error(`bad --modes entry: ${m}`);

// 三张判定项常量表已外提到 ./console-audit-constants.mjs（与报告渲染共用同一事实源）；
// `--only` 的解析仍在主脚本（argv 只在这里被读一次）。
const CHECKS = resolveChecks(argVal('only', ALL_CHECKS.join(',')), (m) => console.error(m));

// ─────────────────────────────────────────────────────────────────────────────
// 路由全集：直接解析 ux-walkthrough.mjs 的 PAGES 字面量（37 条）。
// 这里不能 import（ux-walkthrough.mjs 顶层就 mkdirSync + 读 argv，副作用大，
// 且 PAGES 未导出）。解析失败时回退到同一份清单的快照，保证脚本不会空跑。
// ─────────────────────────────────────────────────────────────────────────────
const PAGES_FALLBACK = [
  ['login', '/login', false], ['dashboard', '/dashboard'], ['tasks', '/tasks'],
  ['task-new', '/tasks/new'], ['task-detail', '/tasks/t-1001'], ['task-edit', '/tasks/t-1001/edit'],
  ['execution-detail', '/tasks/t-1001/executions/e-9001'], ['executions', '/executions'],
  ['artifacts', '/artifacts'], ['artifacts-task', '/artifacts?taskId=t-1001'],
  ['agent-sessions', '/agent-sessions'], ['inbox', '/inbox'], ['sops', '/sops'],
  ['projects', '/projects'], ['project-detail', '/projects/p-1001'], ['users', '/users'],
  ['registry', '/registry'], ['settings-token', '/settings'], ['settings-ai', '/settings?tab=ai'],
  ['settings-config', '/settings?tab=config'], ['settings-security', '/settings?tab=security'],
  ['settings-api-keys', '/settings?tab=api-keys'], ['settings-events', '/settings?tab=event-subscriptions'],
  ['notifications', '/notifications'], ['applications', '/applications'],
  ['app-detail', '/applications/app-2001'], ['executors', '/executors'],
  ['executor-install', '/executors/install'], ['executor-detail', '/executors/ex-3001'],
  ['executor-packages', '/executor-packages'], ['task-templates', '/task-templates'],
  ['capabilities', '/capabilities'], ['activation-stats', '/activation-stats'],
  ['workbench', '/workbench'], ['sop-from-video', '/sops/from-video'], ['audit', '/audit'],
  ['not-found', '/this-route-does-not-exist-xyz'],
];

function loadPages() {
  try {
    const src = readFileSync(join(SRC_DIR, 'ux-walkthrough.mjs'), 'utf8');
    const block = src.match(/const PAGES = \[([\s\S]*?)\n\];/);
    if (!block) throw new Error('PAGES 字面量未找到');
    const re = /\{\s*key:\s*'([^']+)',\s*path:\s*'([^']*)'(?:,\s*auth:\s*(true|false))?\s*\}/g;
    const pages = [];
    for (const m of block[1].matchAll(re)) pages.push([m[1], m[2], m[3] !== 'false']);
    if (pages.length === 0) throw new Error('PAGES 字面量解析为空');
    return { pages, source: `ux-walkthrough.mjs PAGES (${pages.length})` };
  } catch (err) {
    console.error(`[console-audit] 解析 ux-walkthrough.mjs PAGES 失败（${err.message}），用内置快照 ${PAGES_FALLBACK.length} 条`);
    return { pages: PAGES_FALLBACK, source: `fallback snapshot (${PAGES_FALLBACK.length})` };
  }
}

const { pages: ALL_PAGES_RAW, source: PAGES_SOURCE } = loadPages();
const ALL_PAGES = ALL_PAGES_RAW.map(([key, path, auth]) => ({ key, path, auth }));

const ONLY_PAGES = (argVal('pages', '') || '').split(',').map((s) => s.trim()).filter(Boolean);
const SKIP_PAGES = (argVal('skip', '') || '').split(',').map((s) => s.trim()).filter(Boolean);
const UNKNOWN_ONLY = ONLY_PAGES.filter((k) => !ALL_PAGES.some((p) => p.key === k));
if (UNKNOWN_ONLY.length) {
  console.error(`[console-audit] --pages 含未知页面: ${UNKNOWN_ONLY.join(', ')}`);
  console.error(`[console-audit] 可用: ${ALL_PAGES.map((p) => p.key).join(', ')}`);
  process.exit(2);
}
const PAGES = ALL_PAGES
  .filter((p) => (ONLY_PAGES.length ? ONLY_PAGES.includes(p.key) : true))
  .filter((p) => !SKIP_PAGES.includes(p.key));
if (PAGES.length === 0) {
  console.error('[console-audit] 过滤后没有剩余页面');
  process.exit(2);
}

const TOTAL_CASES = PAGES.length * VIEWPORTS.length * MODES.length;
const onlySet = new Set(CHECKS);

if (DRY_RUN) {
  console.log('[console-audit] dry-run（不启动浏览器）');
  console.log(`baseUrl   : ${BASE_URL}`);
  console.log(`pages     : ${PAGES.length}/${ALL_PAGES.length} (source: ${PAGES_SOURCE})`);
  console.log(`viewports : ${VIEWPORTS.map((v) => `${v.width}x${v.height}`).join(', ')}`);
  console.log(`modes     : ${MODES.join(', ')}`);
  console.log(`checks    : ${CHECKS.join(', ')}`);
  console.log(`cases     : ${TOTAL_CASES}`);
  console.log(`out       : ${OUT}`);
  for (const p of PAGES) console.log(`  - ${p.key} ${p.path}${p.auth ? '' : ' (no-auth)'}`);
  process.exit(0);
}

mkdirSync(SHOTS, { recursive: true });
const RUN_LOG = join(OUT, 'run.log');
const runLines = [];
function log(line) {
  console.log(line);
  runLines.push(line);
}
function flushRunLog() {
  writeFileSync(RUN_LOG, runLines.join('\n') + '\n', 'utf8');
}

// ─────────────────────────────────────────────────────────────────────────────
// 夹具：ux-walkthrough.mjs 的 apiHandler（37 侧路由）。它在顶层就 mkdir + 读 argv，
// 但 import 时的副作用就是「建 test-results/ux-walkthrough 目录」，可接受；
// 之前已由本仓库其它脚本（redesign-audit.mjs、visual-1280.mjs）沿用同一做法。
// ─────────────────────────────────────────────────────────────────────────────
const { apiHandler, USER } = await import('./ux-walkthrough.mjs');

// ── 已知控制台噪声（默认过滤；--strict-errors 时不过滤，用于排查夹具缺口）──
const KNOWN_NOISE = [
  /Failed to load resource: the server responded with a status of 404/i,
  /Failed to load resource: net::ERR_FAILED/i,
  /EventSource/i,
  /\/api\/.*stream/i,
  /React DevTools/i,
  /Download the React DevTools/i,
  /\[vite\] connect/i,
  /WebSocket connection to .* failed/i,
  /net::ERR_ABORTED/i,
  /AbortError/i,
  /ResizeObserver loop (limit exceeded|completed with undelivered notifications)/i,
  /Non-Error promise rejection captured/i,
  /Can't perform a React state update on an unmounted component/i,
  /findDOMNode is deprecated/i,
  /antd: /i,
];
const STRICT_ERRORS = hasFlag('strict-errors');
const isNoise = (text) => !STRICT_ERRORS && KNOWN_NOISE.some((re) => re.test(text));

const PAGE_COLLECTOR = function collect(opts) {
  const MIN_FS = 11;
  const SAMPLES = 12;

  // 开发期浮层排除：React Query Devtools 的浮动按钮（.tsqd-*）与 Vite 错误遮罩
  // 不是产品 UI，但它们同样满足「可见交互元素」，会稳定制造 1 条假 overlaps
  // （实测 capabilities/tasks 等页 textarea 与 tsqd 圆形按钮相交）。
  // 生产构建里 devtools 不挂载，故这里排除不影响对真实 UI 的判定。
  const DEVTOOLS_SEL = '.tsqd-open-btn, .tsqd-open-btn-container, [id^="tsqd"], vite-error-overlay, #vite-error-overlay';
  const inDevtools = (el) => {
    try { return !!el.closest(DEVTOOLS_SEL); } catch { return false; }
  };

  const isVisible = (el) => {
    if (!el || !el.getBoundingClientRect) return false;
    if (inDevtools(el)) return false;
    const r = el.getBoundingClientRect();
    if (r.width <= 1 || r.height <= 1) return false;
    const cs = getComputedStyle(el);
    if (cs.visibility === 'hidden' || cs.display === 'none') return false;
    if (Number(cs.opacity) <= 0.05) return false;
    // 被祖先裁掉（如 display:none 的 Portal 副本）不算可见
    if (el.closest('[aria-hidden="true"]') && el.tagName !== 'BODY') {
      const host = el.closest('[aria-hidden="true"]');
      const hs = getComputedStyle(host);
      if (hs.display === 'none' || hs.visibility === 'hidden') return false;
    }
    return true;
  };

  const describe = (el) => {
    const cls = typeof el.className === 'string'
      ? el.className.trim().split(/\s+/).filter(Boolean).slice(0, 2).join('.')
      : '';
    const tid = el.getAttribute && el.getAttribute('data-testid');
    const txt = (el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 28);
    return `${el.tagName.toLowerCase()}${tid ? `[${tid}]` : ''}${cls ? `.${cls}` : ''}${txt ? ` "${txt}"` : ''}`;
  };

  /**
   * 元素的「有效可见矩形」：getBoundingClientRect 不考虑祖先裁剪，会把滚出
   * 横向滚动容器（.ant-table-content 等）的单元格算成可见——实测 users 页
   * 1024 宽度下，被裁掉的「编辑」按钮与下一个可见按钮被判成相交（448px²），
   * 属于假阳性。这里沿祖先链与所有 clip/overflow 盒取交集。
   * 返回 null 表示完全不可见。
   */
  const clipRect = (el) => {
    const r = el.getBoundingClientRect();
    let { left, top, right, bottom } = r;
    let node = el.parentElement;
    let guard = 0;
    while (node && guard < 30) {
      const cs = getComputedStyle(node);
      if (cs.overflow !== 'visible' || cs.overflowX !== 'visible' || cs.overflowY !== 'visible') {
        const pr = node.getBoundingClientRect();
        left = Math.max(left, pr.left);
        top = Math.max(top, pr.top);
        right = Math.min(right, pr.right);
        bottom = Math.min(bottom, pr.bottom);
      }
      node = node.parentElement;
      guard += 1;
    }
    // 视口本身也是裁剪边界
    left = Math.max(left, 0);
    top = Math.max(top, 0);
    right = Math.min(right, window.innerWidth);
    bottom = Math.min(bottom, window.innerHeight);
    if (right - left <= 1 || bottom - top <= 1) return null;
    return { left, top, right, bottom, w: right - left, h: bottom - top };
  };

  // ── 颜色工具 ──────────────────────────────────────────────────────────────
  const parseColor = (str) => {
    if (!str) return null;
    const m = str.match(/rgba?\(([^)]+)\)/);
    if (!m) return null;
    const parts = m[1].split(/[,/\s]+/).map((x) => x.trim()).filter(Boolean);
    const [r, g, b] = parts.slice(0, 3).map(Number);
    let a = parts.length >= 4 ? Number(parts[3]) : 1;
    if (!Number.isFinite(a)) a = 1;
    if (![r, g, b].every(Number.isFinite)) return null;
    return { r, g, b, a };
  };
  const over = (fg, bg) => ({
    r: fg.r * fg.a + bg.r * (1 - fg.a),
    g: fg.g * fg.a + bg.g * (1 - fg.a),
    b: fg.b * fg.a + bg.b * (1 - fg.a),
    a: 1,
  });
  const channel = (c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  const luminance = (c) => 0.2126 * channel(c.r) + 0.7152 * channel(c.g) + 0.0722 * channel(c.b);
  const contrastOf = (a, b) => {
    const la = luminance(a);
    const lb = luminance(b);
    return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
  };
  /** 沿祖先链找第一个「有效不透明」背景，逐层 alpha 合成（最多 30 层）。 */
  const resolveBg = (el) => {
    const layers = [];
    let node = el;
    let guard = 0;
    while (node && guard < 30) {
      const cs = getComputedStyle(node);
      const c = parseColor(cs.backgroundColor);
      if (c && c.a > 0.001) {
        layers.push(c);
        if (c.a >= 0.999) break;
      }
      // 背景图无法采样 → 标记为不可靠（仍继续找，最终若到 body 就用地基色）
      node = node.parentElement;
      guard += 1;
    }
    let base = { r: 255, g: 255, b: 255, a: 1 };
    for (let i = layers.length - 1; i >= 0; i -= 1) base = over(layers[i], base);
    return { color: base, unreliable: layers.length === 0 };
  };

  // ── ① 横向溢出 ────────────────────────────────────────────────────────────
  const doc = document.documentElement;
  const hScroll = Math.max(0, doc.scrollWidth - doc.clientWidth);
  const vw = window.innerWidth;

  // ── ② 交互元素重叠 ────────────────────────────────────────────────────────
  const SEL = 'button, a[href], input, textarea, select, [role="button"], [role="tab"], [role="switch"], [role="checkbox"], [role="menuitem"]';
  const interactive = [...document.querySelectorAll(SEL)]
    .filter(isVisible)
    .filter((el) => {
      // 同源 label/控件组合（label[for] 指向它）不算重叠
      if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT') {
        const id = el.id;
        if (id && document.querySelector(`label[for="${CSS.escape(id)}"]`)) return true;
      }
      return true;
    });
  const overlaps = [];
  let overlapTotal = 0;      // 实质重叠（会造成交互歧义）
  let overlapTrivial = 0;    // 边角相交（<24px² 或任一边 <4px 的细条）——只记录不判失败
  let stickySkipped = 0;     // 涉及 antd 固定列的相交（滚动中间态）——跳过
  for (let i = 0; i < interactive.length; i += 1) {
    for (let j = i + 1; j < interactive.length; j += 1) {
      if (overlaps.length >= 8 && overlapTotal > 200) break;
      const a = interactive[i];
      const b = interactive[j];
      if (a.contains(b) || b.contains(a)) continue;
      // antd 表格横向滚动 + 固定列时，滚动内容会从固定列底部穿过——两者矩形必然
      // 相交，但用户看到的是固定列压在上层，属于滚动中间态而非「点不准」。
      // 实测 users@1024 稳定产出 5 条假阳性（switch ↔ 编辑 448px²）。
      // 注意类名随 antd 版本变化：v5 是 .ant-table-cell-fix-left/-right，
      // v6 改成 .ant-table-cell-fix-start/-end → 用子串匹配 + position:sticky 双保险。
      // 只在「两个元素分处不同单元格、且其中一个是固定列」时跳过；同一单元格内的
      // 相交仍判失败（那是真的叠在一起）。
      const cellOf = (el) => el.closest('td, th');
      const isStickyCell = (cell) => {
        if (!cell) return false;
        if (/ant-table-cell-fix/.test(cell.className || '')) return true;
        return getComputedStyle(cell).position === 'sticky';
      };
      const ca = cellOf(a);
      const cb = cellOf(b);
      const crossCell = ca !== cb;
      if (crossCell && (isStickyCell(ca) || isStickyCell(cb))) {
        stickySkipped += 1;
        continue;
      }
      // 用裁剪后的有效矩形：滚出容器的元素不应参与相交判定
      const ra = clipRect(a);
      const rb = clipRect(b);
      if (!ra || !rb) continue;
      const w = Math.min(ra.right, rb.right) - Math.max(ra.left, rb.left);
      const h = Math.min(ra.bottom, rb.bottom) - Math.max(ra.top, rb.top);
      if (w > 2 && h > 2) {
        // 只交叉 2px 宽的长条（侧栏与 tabs 在断点上擦边）不构成「点不准」，
        // 但完全遮住对方一角（≥24px² 且两个方向都 ≥4px）才算实质重叠。
        const area = w * h;
        const substantial = w >= 4 && h >= 4 && area >= 24;
        if (!substantial) {
          overlapTrivial += 1;
          continue;
        }
        overlapTotal += 1;
        if (overlaps.length < 8) {
          overlaps.push({ a: describe(a), b: describe(b), w: Math.round(w), h: Math.round(h), area: Math.round(area) });
        }
      }
    }
  }

  // ── ③④⑦ 遍历可见元素：tiny / clipped / contrast ──────────────────────────
  const tiny = [];
  const clipped = [];
  const contrastSamples = [];
  const seenContrast = new Set();
  const contrastCap = 8;
  // 真实总数（不受 8/12 条样本上限影响）——用于「每条独立计数」的判据口径
  const totals = { tiny: 0, clipped: 0, contrast: 0 };

  // 合理的「设计性省略」清单（不计入 clipped）。只有**显式声明 text-overflow:
  // ellipsis**（或 antd 的 ellipsis 单元格 / 横向滚动 tabs 导航条）才算有意收纳。
  // 注意不要加 `white-space:nowrap + text-overflow:clip` 这类宽条件：
  // text-overflow 默认就是 clip，那会把大量真实裁切一起放行（自检实测漏报）。
  const ELLIPSIS_OK = (el, cs) =>
    cs.textOverflow === 'ellipsis'
    || !!el.closest('.ant-table-cell-ellipsis, .ant-tabs-nav-wrap, .ant-tabs-nav-list, .ant-typography-ellipsis');

  const nodes = document.querySelectorAll('body *');
  for (const el of nodes) {
    if (!isVisible(el)) continue;
    const cs = getComputedStyle(el);

    // ④ clipped：overflow 裁切且实际被撑宽、且含文本（排除设计性省略，见 ELLIPSIS_OK）
    if (/hidden|clip/.test(cs.overflowX) && el.scrollWidth > el.clientWidth + 2) {
      const hasText = (el.innerText || el.textContent || '').trim().length > 1;
      if (hasText && !ELLIPSIS_OK(el, cs)) {
        totals.clipped += 1;
        if (clipped.length < SAMPLES) {
          clipped.push({ el: describe(el), scrollW: el.scrollWidth, clientW: el.clientWidth });
        }
      } else if (hasText) {
        totals.clippedEllipsis = (totals.clippedEllipsis || 0) + 1;
      }
    }

    // ③ tiny：可见 leaf 文本，字号 < 11px（含 leaf 的 inline 子节点视为同一块）
    if (el.children.length === 0) {
      const text = (el.textContent || '').trim();
      if (text.length > 1) {
        const fs = parseFloat(cs.fontSize);
        if (fs > 0 && fs < MIN_FS) {
          totals.tiny += 1;
          if (tiny.length < SAMPLES) {
            tiny.push({ el: describe(el), fs: Math.round(fs * 10) / 10, color: cs.color });
          }
        }
      }
    }

    // ⑦ contrast：只对「直接承载文本的节点」取样，避免父子重复计数
    const ownText = [...el.childNodes]
      .filter((n) => n.nodeType === 3)
      .map((n) => n.nodeValue)
      .join('')
      .trim();
    if (ownText.length < 2) continue;

    const fg0 = parseColor(cs.color);
    if (!fg0) continue;
    const bgInfo = resolveBg(el);
    const bg = bgInfo.color;
    const fg = fg0.a < 0.999 ? over(fg0, bg) : fg0;

    // SVG text / 渐变文字 / background-clip:text 无法可靠采样 → 跳过
    if (el instanceof SVGElement) continue;
    if (/text/.test(cs.webkitBackgroundClip || cs.backgroundClip || '')) continue;
    if (cs.backgroundImage && cs.backgroundImage !== 'none' && !bgInfo.unreliable) {
      // 自身/祖先有背景图：底色不可采样，仍放宽处理（标 unreliable）
      bgInfo.unreliable = true;
    }

    const fs = parseFloat(cs.fontSize) || 16;
    const fw = Number(cs.fontWeight) || 400;
    const large = fs >= 18.66 || (fs >= 14 && fw >= 700);
    const required = large ? 3 : 4.5;
    const ratio = contrastOf(fg, bg);
    if (Number.isFinite(ratio) && ratio < required) {
      totals.contrast += 1;
      if (contrastSamples.length >= contrastCap) continue;
      // 去重键：色对 + 字号 + 类名族（同一色的多个列表项只留一条样本）
      const fam = (
        typeof el.className === 'string' ? el.className.trim().split(/\s+/)[0] : ''
      ) || el.tagName.toLowerCase();
      const key = `${Math.round(ratio * 10)}|${Math.round(fg0.r)},${Math.round(fg0.g)},${Math.round(fg0.b)}|${fam}`;
      if (seenContrast.has(key)) continue;
      seenContrast.add(key);
      contrastSamples.push({
        el: describe(el),
        ratio: Math.round(ratio * 100) / 100,
        required,
        fs: Math.round(fs * 10) / 10,
        fw,
        fg: `rgba(${Math.round(fg0.r)},${Math.round(fg0.g)},${Math.round(fg0.b)},${fg0.a})`,
        bg: `rgb(${Math.round(bg.r)},${Math.round(bg.g)},${Math.round(bg.b)})`,
        unreliable: bgInfo.unreliable,
        text: ownText.slice(0, 40),
      });
    }
  }

  // ── ⑥ h1：数量 + 字号（重名 h1 只统计可见的）────────────────────────────
  const h1Els = [...document.querySelectorAll('h1')].filter(isVisible);
  const h1 = {
    count: h1Els.length,
    sizes: h1Els.map((el) => Math.round(parseFloat(getComputedStyle(el).fontSize) * 10) / 10),
    texts: h1Els.map((el) => (el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 32)),
  };

  // ── ⑧ structure：V5 词汇迁移度 ────────────────────────────────────────────
  const count = (sel) => document.querySelectorAll(sel).length;
  const structure = {
    cxCard: count('.cx-card'),
    cxKpi: count('.cx-kpi'),
    antCard: count('.ant-card'),
    antTable: count('.ant-table'),
    cxPageHead: count('.cx-page-head'),
  };

  return {
    hScroll,
    vw,
    docW: doc.clientWidth,
    docH: doc.scrollHeight,
    bodyBg: getComputedStyle(document.body).backgroundColor,
    dataTheme: doc.getAttribute('data-theme'),
    overlaps,
    overlapTotal,
    overlapTrivial,
    stickySkipped,
    tiny,
    clipped,
    contrast: contrastSamples,
    totals,
    h1,
    structure,
    bodyChars: (document.body && document.body.innerText ? document.body.innerText.length : 0),
    viteOverlay: !!document.querySelector('vite-error-overlay'),
  };
};

// ─────────────────────────────────────────────────────────────────────────────
// 单次访问：建 context → 注入登录/语言/主题 → 导航 → 采集 → 首屏截图
// ─────────────────────────────────────────────────────────────────────────────
const AUTH_BLOB = JSON.stringify({ state: { token: 'mock-access-token', refreshToken: 'mock-refresh-token', user: USER }, version: 0 });

async function auditCase(browser, pageDef, vp, mode) {
  const context = await browser.newContext({ viewport: vp, deviceScaleFactor: 1, reducedMotion: 'reduce' });
  await context.route('**/api/**', apiHandler);
  await context.addInitScript(
    ([auth, theme, authed]) => {
      if (authed) localStorage.setItem('autoflow-auth', auth);
      localStorage.setItem('autoflow-lang', 'zh');
      localStorage.setItem('autoflow-theme', theme);
    },
    [AUTH_BLOB, JSON.stringify({ state: { mode }, version: 0 }), pageDef.auth !== false],
  );

  const page = await context.newPage();
  const errors = [];
  const noise = [];
  page.on('pageerror', (e) => {
    const t = `pageerror: ${String((e && e.message) || e).slice(0, 220)}`;
    (isNoise(t) ? noise : errors).push(t);
  });
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const t = `console: ${m.text().slice(0, 220)}`;
    (isNoise(t) ? noise : errors).push(t);
  });

  const tag = `${pageDef.key}-${vp.width}x${vp.height}-${mode}`;
  let metrics = null;
  let gotoError = null;
  try {
    await page.goto(`${BASE_URL}${pageDef.path}`, { waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT });
    await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {});

    // ── 稳定化：等到 DOM 不再变化 + 页面确实渲染出内容才采集 ──────────────
    // 固定 waitForTimeout 不够：React Query 的数据在挂载后才回来，Suspense/spin
    // 结束时间在并发下会漂移。实测同一页面两次运行 bodyChars 485 vs 508、
    // tiny 3 vs 0 —— 采集落在半渲染状态会让 diff 出现假回归。
    //
    // 还有第二种坑：vite 在别的 agent 改文件后会整页重载（HMR full reload），
    // 采集恰好撞上重载就会拿到 bodyChars≈15 的空壳（表现为 h1=0、structure 全 0）。
    // 所以判据必须是「签名连续一致」**且**「页面已有实质内容」：
    //   · bodyChars ≥ MIN_BODY_CHARS（空壳不算稳定）
    //   · 没有 vite-error-overlay
    // 只有满足这两条才允许退出等待；到 MAX_SETTLE 仍不满足，则记一条
    // unstable=true，让汇总能区分「真失败」和「本轮没测干净」。
    const MIN_SETTLE = 1200;
    const MAX_SETTLE = 15000;
    const STABLE_HITS = 2;
    // 骨架态判据的两道门：
    //   ① 文本长度：只用来排除「几乎空白」的壳（阈值必须很低——login 正文只有
    //      ~78 字符、not-found ~125 字符，都是合法短页，卡太高会把它们误判成
    //      采集失败）。实测 dashboard 半渲染态是 93 字符。
    //   ② 结构存在性（真正的判据）：h1/h2/卡片/表格/空态/结果页任一存在即认为
    //      主内容已到。dashboard 半渲染态 93 字符且 h1=0、cx-card=0、ant-card=0
    //      → hasContent=false，被正确识破。
    // 两者同时满足 + 签名连续一致，才算「可以采集」。
    const MIN_BODY_CHARS = 20;
    const startedAt = Date.now();
    let prevSig = null;
    let hits = 0;
    let lastSig = null;
    let unstable = false;
    for (;;) {
      const probe = await page.evaluate(() => {
        const d = document.documentElement;
        const txt = document.body ? document.body.innerText.length : 0;
        // 骨架态判据：没有任何 h1/h2、也没有卡片/表格 → 主内容还没来
        const hasContent = !!document.querySelector('h1, h2, .ant-card, .ant-table, .cx-card, .cx-page-head, .ant-empty, .ant-result');
        return {
          sig: `${document.querySelectorAll('*').length}|${txt}|${d.scrollHeight}|${d.scrollWidth}`,
          chars: txt,
          hasContent,
          errOverlay: !!document.querySelector('vite-error-overlay'),
        };
      }).catch(() => null);
      const sig = probe?.sig ?? null;
      lastSig = probe;
      const ready = !!probe && !probe.errOverlay && probe.chars >= MIN_BODY_CHARS && probe.hasContent && sig === prevSig;
      if (ready) hits += 1;
      else hits = 0;
      prevSig = sig;
      const elapsed = Date.now() - startedAt;
      if (hits >= STABLE_HITS && elapsed >= MIN_SETTLE) break;
      if (elapsed >= MAX_SETTLE) {
        // 超时：仍是骨架/遮罩 → 标记 unstable（不是产品的错，是本轮环境不干净）
        unstable = !probe || probe.errOverlay || probe.chars < MIN_BODY_CHARS || !probe.hasContent;
        break;
      }
      await page.waitForTimeout(220);
    }
    await page.waitForTimeout(120);  // 让最后一帧布局/字体度量落定
    metrics = await page.evaluate(PAGE_COLLECTOR, {});
    metrics.unstable = unstable;
    metrics.settleMs = Date.now() - startedAt;
    metrics.lastProbeChars = lastSig?.chars ?? -1;
  } catch (err) {
    gotoError = String((err && err.message) || err).slice(0, 260);
  }

  let shot = null;
  try {
    shot = `${tag}.png`;
    await page.screenshot({ path: join(SHOTS, shot), fullPage: false, animations: 'disabled', caret: 'hide' });
  } catch (err) {
    shot = null;
    errors.push(`screenshot: ${String((err && err.message) || err).slice(0, 120)}`);
  }
  await context.close();

  if (!metrics) {
    // 页面没起来：除 errors 外全部记 0，避免汇总里出现 undefined 断链
    metrics = {
      hScroll: 0, vw: vp.width, docW: 0, docH: 0, bodyBg: '', dataTheme: mode,
      overlaps: [], overlapTotal: 0, tiny: [], clipped: [], contrast: [],
      totals: { tiny: 0, clipped: 0, contrast: 0 },
      h1: { count: 0, sizes: [], texts: [] },
      structure: { cxCard: 0, cxKpi: 0, antCard: 0, antTable: 0, cxPageHead: 0 },
      bodyChars: 0, viteOverlay: false,
    };
    if (!errors.some((e) => e.startsWith('pageerror'))) errors.push(`nav: ${gotoError || 'unknown navigation failure'}`);
  }

  // ── 判定（每条独立 Boolean；fails 是当前 --only 裁剪后的失败项）──────────
  // 口径说明：计数一律用「真实总数」，不是被截断的样本数（样本只进 samples 供人工看）。
  const counts = {
    hScroll: metrics.hScroll,
    overlaps: metrics.overlapTotal ?? metrics.overlaps.length,
    tiny: metrics.totals?.tiny ?? metrics.tiny.length,
    clipped: metrics.totals?.clipped ?? metrics.clipped.length,
    errors: errors.length,
    h1: metrics.h1.count,
    contrast: metrics.totals?.contrast ?? metrics.contrast.length,
  };
  const verdict = {
    hScroll: counts.hScroll > 1,
    overlaps: counts.overlaps > 0,
    tiny: counts.tiny > 0,
    clipped: counts.clipped > 0,
    errors: counts.errors > 0,
    h1: counts.h1 !== 1,
    contrast: counts.contrast > 0,
  };
  const fails = CHECKS.filter((c) => verdict[c] === true);

  return {
    tag,
    page: pageDef.key,
    url: pageDef.path,
    viewport: `${vp.width}x${vp.height}`,
    vw: vp.width,
    vh: vp.height,
    mode,
    verdict,
    fails,
    counts,
    failCount: fails.length,
    errors,
    noiseCount: noise.length,
    // 判定时被排除的量（用于复核「0 是干净的 0 还是被排除掉了」）：
    //   stickySkipped   涉及 antd 固定列的相交（滚动中间态）
    //   overlapTrivial  细条相交（<24px² 或某方向 <4px）
    //   clippedEllipsis 显式 text-overflow:ellipsis 的设计性收纳
    excluded: {
      stickySkipped: metrics.stickySkipped || 0,
      overlapTrivial: metrics.overlapTrivial || 0,
      clippedEllipsis: metrics.totals?.clippedEllipsis || 0,
    },
    hScrollPx: metrics.hScroll,
    h1: metrics.h1,
    structure: metrics.structure,
    docH: metrics.docH,
    bodyChars: metrics.bodyChars,
    // 环境不干净（页面空壳/vite 遮罩，等到超时）：该行的失败项不可信，
    // 汇总里单列 unstableRows，不混进「真缺陷」的统计口径。
    unstable: !!metrics.unstable,
    settleMs: metrics.settleMs ?? null,
    viteOverlay: metrics.viteOverlay,
    dataTheme: metrics.dataTheme,
    samples: {
      overlaps: metrics.overlaps,
      tiny: metrics.tiny,
      clipped: metrics.clipped,
      contrast: metrics.contrast,
    },
    shot,
  };
}

// ─────────────────────────────────────────────────────────────────────────────

// ─────────────────────────────────────────────────────────────────────────────
// 基线 diff（只比较失败项集合，稳定键 = 页面|视口|主题|判定项；不比较样本内容）
// ─────────────────────────────────────────────────────────────────────────────
function loadBaseline(dir) {
  const p = join('/tmp/acf-console-audit', dir, 'audit.json');
  if (!existsSync(p)) {
    console.error(`[console-audit] --baseline 目录不存在或缺少 audit.json: ${p}`);
    process.exit(2);
  }
  const j = JSON.parse(readFileSync(p, 'utf8'));
  if (!Array.isArray(j.rows)) {
    console.error(`[console-audit] 基线 audit.json 结构异常（缺 rows）: ${p}`);
    process.exit(2);
  }
  return j;
}

function renderDiff(base, cur, baseDir) {
  const keyOf = (r, c) => `${r.page}|${r.viewport}|${r.mode}|${c}`;
  // unstable 行（采集时页面还是空壳）的失败项不能作为回归/修复证据：
  // 跑 diff 的时候如果别的进程正在改源码，那几行会随机亮红。
  // 这类行既不产生「新增失败」也不产生「已修复」，单列到「跳过」里。
  const toSet = (rows) => {
    const m = new Map();
    for (const r of rows) {
      if (r.unstable) continue;
      for (const c of r.fails || []) {
        m.set(keyOf(r, c), { page: r.page, viewport: r.viewport, mode: r.mode, check: c, fails: r.fails.length });
      }
    }
    return m;
  };
  const baseSet = toSet(base.rows);
  const curSet = toSet(cur.rows);
  const added = [...curSet.entries()].filter(([k]) => !baseSet.has(k)).map(([, v]) => v);
  // 「已修复」只算真正跑过的行（见下方 uncovered 说明），未覆盖行的失败项单列。
  const fixedAll = [...baseSet.entries()].filter(([k]) => !curSet.has(k));
  const curRowKey = new Set(cur.rows.filter((r) => !r.unstable).map((r) => `${r.page}|${r.viewport}|${r.mode}`));
  const fixed = fixedAll.filter(([, v]) => curRowKey.has(`${v.page}|${v.viewport}|${v.mode}`)).map(([, v]) => v);
  const notMeasured = fixedAll.filter(([, v]) => !curRowKey.has(`${v.page}|${v.viewport}|${v.mode}`)).map(([, v]) => v);
  const unstableRows = cur.rows.filter((r) => r.unstable);
  const baseUnstable = base.rows.filter((r) => r.unstable);

  // 基线若有本脚本判定项之外的项（如旧版手改字段），明确提示，避免「看起来全修复」
  const declared = new Set(cur.checks || ALL_CHECKS);
  const baseDeclared = new Set(base.checks || ALL_CHECKS);
  const checkMismatch = [...baseDeclared].filter((c) => !declared.has(c));

  // 覆盖面对齐：只有「基线有这行、当前也有这行」的键才有资格算「已修复」。
  // 否则 --pages 子集重跑会把没测到的项误报成修复。
  const baseRowKey = new Set(base.rows.map((r) => `${r.page}|${r.viewport}|${r.mode}`));

  const group = (list) => {
    const m = new Map();
    for (const it of list) {
      if (!m.has(it.check)) m.set(it.check, []);
      m.get(it.check).push(it);
    }
    return [...m.entries()].sort((a, b) => b[1].length - a[1].length);
  };

  const L = [];
  L.push('# 基线 diff');
  L.push('');
  L.push(`- 基线：/tmp/acf-console-audit/${baseDir}/audit.json（${base.generatedAt}，${base.rows.length} 行）`);
  L.push(`- 当前：${cur.generatedAt}（${cur.rows.length} 行）`);
  L.push(`- 判定项：${[...declared].join(', ')}`);
  L.push(`- **新增失败 ${added.length} 项 / 已修复 ${fixed.length} 项**（键 = 页面|视口|主题|判定项）`);
  L.push('');
  if (checkMismatch.length) {
    L.push(`> ⚠ 基线含当前未启用的判定项：${checkMismatch.join(', ')} —— 这些项的「已修复」可能是误报（本次没测），请用全集重跑基线。`);
    L.push('');
  }
  if (notMeasured.length) {
    const rowsNotMeasured = new Set(notMeasured.map((i) => `${i.page}@${i.viewport}/${i.mode}`));
    L.push(`> ⚠ 基线里有 ${rowsNotMeasured.size} 行本次未覆盖（--pages/--skip/--viewports 缩减），其 ${notMeasured.length} 个失败项**不计入「已修复」**，见文末「未覆盖 未测量项」。`);
    L.push('');
  }
  if (unstableRows.length || baseUnstable.length) {
    L.push(`> ⚠ 采集不稳的行已整体排除出 diff：本次 ${unstableRows.length} 行、基线 ${baseUnstable.length} 行（页面空壳 / vite 遮罩）。明细见文末。`);
    L.push('');
  }
  if (base.rows.length !== cur.rows.length && !notMeasured.length) {
    L.push(`> ⚠ 行数不一致（基线 ${base.rows.length} vs 当前 ${cur.rows.length}），但基线里的失败行全部在本次覆盖范围内（说明本次新增了行）。`);
    L.push('');
  }

  L.push('## 新增失败（回归）');
  L.push('');
  if (added.length === 0) {
    L.push('（无）');
  } else {
    L.push('| 判定项 | 数量 | 明细 |');
    L.push('| --- | ---: | --- |');
    for (const [check, list] of group(added)) {
      const detail = list.slice(0, 12).map((i) => `${i.page}@${i.viewport}/${i.mode}`).join('<br>');
      const more = list.length > 12 ? `<br>… 另 ${list.length - 12} 条` : '';
      L.push(`| ${CHECK_LABEL[check] || check} | ${list.length} | ${detail}${more} |`);
    }
  }
  L.push('');
  L.push('## 已修复');
  L.push('');
  if (fixed.length === 0) {
    L.push('（无）');
  } else {
    L.push('| 判定项 | 数量 | 明细 |');
    L.push('| --- | ---: | --- |');
    for (const [check, list] of group(fixed)) {
      const detail = list.slice(0, 12).map((i) => `${i.page}@${i.viewport}/${i.mode}`).join('<br>');
      const more = list.length > 12 ? `<br>… 另 ${list.length - 12} 条` : '';
      L.push(`| ${CHECK_LABEL[check] || check} | ${list.length} | ${detail}${more} |`);
    }
  }
  L.push('');
  L.push('## 按页面净变化');
  L.push('');
  const byPage = new Map();
  const bump = (page, k) => {
    if (!byPage.has(page)) byPage.set(page, { added: 0, fixed: 0 });
    byPage.get(page)[k] += 1;
  };
  for (const a of added) bump(a.page, 'added');
  for (const f of fixed) bump(f.page, 'fixed');
  L.push('| 页面 | 新增 | 修复 | 净 |');
  L.push('| --- | ---: | ---: | ---: |');
  for (const [page, v] of [...byPage.entries()].sort((a, b) => (b[1].added - b[1].fixed) - (a[1].added - a[1].fixed))) {
    if (v.added === 0 && v.fixed === 0) continue;
    L.push(`| ${page} | ${v.added} | ${v.fixed} | ${v.added - v.fixed > 0 ? '+' : ''}${v.added - v.fixed} |`);
  }
  L.push('');
  if (notMeasured.length) {
    L.push('## 未覆盖（基线有、本次没测）—— 不计入已修复');
    L.push('');
    L.push('| 判定项 | 数量 | 明细 |');
    L.push('| --- | ---: | --- |');
    for (const [check, list] of group(notMeasured)) {
      const detail = list.slice(0, 12).map((i) => `${i.page}@${i.viewport}/${i.mode}`).join('<br>');
      const more = list.length > 12 ? `<br>… 另 ${list.length - 12} 条` : '';
      L.push(`| ${CHECK_LABEL[check] || check} | ${list.length} | ${detail}${more} |`);
    }
    L.push('');
  }
  if (unstableRows.length || baseUnstable.length) {
    L.push('## 跳过（采集不稳，已排除出 diff）');
    L.push('');
    L.push('这些行在采集时页面是空壳（`bodyChars` 远低于正常值）或挂着 vite 错误遮罩，通常意味着跑审计的同时有别的进程在改源码、vite 触发了整页重载。');
    L.push('它们的失败项不计入「新增失败」也不计入「已修复」；等源码落盘、dev server 静置后用 `--pages` 重跑即可。');
    L.push('');
    L.push('| 来源 | 用例 | bodyChars | settle(ms) |');
    L.push('| --- | --- | ---: | ---: |');
    for (const r of baseUnstable) L.push(`| 基线 | ${r.tag} | ${r.bodyChars} | ${r.settleMs ?? '—'} |`);
    for (const r of unstableRows) L.push(`| 本次 | ${r.tag} | ${r.bodyChars} | ${r.settleMs ?? '—'} |`);
    L.push('');
  }
  return { md: L.join('\n'), added: added.length, fixed: fixed.length, notMeasured: notMeasured.length, unstable: unstableRows.length };
}

// ─────────────────────────────────────────────────────────────────────────────
// 主流程
// ─────────────────────────────────────────────────────────────────────────────
function resolveChromeExecutablePath() {
  const fromEnv = process.env.WALKTHROUGH_CHROME_PATH?.trim();
  if (fromEnv && existsSync(fromEnv)) return fromEnv;
  try {
    const p = chromium.executablePath();
    if (p && existsSync(p)) return p;
  } catch { /* 落回 playwright 默认注册表 */ }
  return undefined;
}

async function launch() {
  const exe = resolveChromeExecutablePath();
  const attempts = [];
  if (exe) attempts.push({ label: `executablePath=${exe}`, opts: { executablePath: exe, args: ['--no-sandbox', '--disable-dev-shm-usage'] } });
  attempts.push({ label: 'playwright default registry', opts: { args: ['--no-sandbox', '--disable-dev-shm-usage'] } });
  let last = null;
  for (const a of attempts) {
    try {
      const b = await chromium.launch(a.opts);
      console.error(`[console-audit] chromium 已启动（${a.label}）`);
      return b;
    } catch (err) {
      last = err;
      console.error(`[console-audit] chromium 启动失败（${a.label}）: ${err.message}`);
    }
  }
  throw last ?? new Error('no chromium launch strategy available');
}

const started = Date.now();
const RENDER_ONLY = hasFlag('render-only');

// --render-only：不启动浏览器，直接读回已有 audit.json 并重渲染 summary/diff。
// 用于改了报告排版（不改判定）时省掉 296 次访问。
let rows = [];
if (RENDER_ONLY) {
  const p = join(OUT, 'audit.json');
  if (!existsSync(p)) {
    console.error(`[console-audit] --render-only 需要已存在的 audit.json: ${p}`);
    process.exit(2);
  }
  const prev = JSON.parse(readFileSync(p, 'utf8'));
  rows = prev.rows || [];
  log(`[console-audit] --render-only：读入 ${rows.length} 行，不启动浏览器`);
} else {
  log(`[console-audit] ${PAGES.length} 页 × ${VIEWPORTS.length} 视口 × ${MODES.length} 主题 = ${TOTAL_CASES} 次访问`);
  log(`[console-audit] pages source: ${PAGES_SOURCE}；判定项: ${CHECKS.join(',')}${STRICT_ERRORS ? '（strict-errors）' : ''}`);
  log(`[console-audit] baseUrl: ${BASE_URL}　out: ${OUT}　concurrency: ${CONCURRENCY}`);

  // 用例队列：页面 → 视口 → 主题（顺序与串行版一致，便于和旧基线对照）。
  const queue = [];
  for (const pageDef of PAGES) {
    for (const vp of VIEWPORTS) {
      for (const mode of MODES) queue.push({ pageDef, vp, mode });
    }
  }

  // 并发 worker：每个 worker 内部复用同一个 Browser（context 隔离），
  // 单 context 的 viewport/主题注入互不影响；截图按 tag 命名不会撞车。
  // 默认 4（实测 4 并发 ≈ 3.7×），CONSOLE_AUDIT_CONCURRENCY 可调；1 = 退回串行。
  const browser = await launch();
  const results = new Array(queue.length);
  let cursor = 0;
  let done = 0;
  const progress = (idx, row) => {
    done += 1;
    results[idx] = row;
    const mark = row.failCount === 0 ? '✓' : '✗';
    const detail = ALL_CHECKS.map((c) => `${c}=${row.counts[c]}`).join(' ');
    log(`${mark} [${done}/${TOTAL_CASES}] ${row.tag}  fails=${row.failCount} ${detail}${row.errors.length ? `  err="${row.errors[0].slice(0, 90)}"` : ''}`);
  };

  const worker = async () => {
    for (;;) {
      const idx = cursor;
      cursor += 1;
      if (idx >= queue.length) return;
      const { pageDef, vp, mode } = queue[idx];
      let row;
      try {
        row = await auditCase(browser, pageDef, vp, mode);
      } catch (err) {
        // 单用例异常不得终止整轮：记成 errors 失败行，继续跑。
        const tag = `${pageDef.key}-${vp.width}x${vp.height}-${mode}`;
        row = {
          tag, page: pageDef.key, url: pageDef.path, viewport: `${vp.width}x${vp.height}`,
          vw: vp.width, vh: vp.height, mode,
          verdict: { hScroll: false, overlaps: false, tiny: false, clipped: false, errors: true, h1: false, contrast: false },
          fails: ['errors'], counts: { hScroll: 0, overlaps: 0, tiny: 0, clipped: 0, errors: 1, h1: 0, contrast: 0 },
          failCount: 1, errors: [`runner: ${String((err && err.message) || err).slice(0, 220)}`],
          noiseCount: 0, hScrollPx: 0,
          h1: { count: 0, sizes: [], texts: [] },
          structure: { cxCard: 0, cxKpi: 0, antCard: 0, antTable: 0, cxPageHead: 0 },
          docH: 0, bodyChars: 0, viteOverlay: false, dataTheme: mode,
          unstable: true, settleMs: null,
          excluded: { stickySkipped: 0, overlapTrivial: 0, clippedEllipsis: 0 },
          samples: { overlaps: [], tiny: [], clipped: [], contrast: [] }, shot: null,
        };
      }
      progress(idx, row);
    }
  };

  try {
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, queue.length) }, worker));
  } finally {
    await browser.close();
  }
  // 结果按「页面→视口→主题」原始顺序落盘：并发不影响产物确定性。
  rows = results.filter(Boolean);
}

const generatedAt = new Date().toISOString();
const summary = {
  tool: 'console-audit',
  version: 1,
  generatedAt,
  baseUrl: BASE_URL,
  pagesSource: PAGES_SOURCE,
  pages: new Set(rows.map((r) => r.page)).size,
  viewports: [...new Set(rows.map((r) => r.viewport))],
  modes: [...new Set(rows.map((r) => r.mode))],
  checks: RENDER_ONLY ? (CHECKS.length ? CHECKS : ALL_CHECKS) : CHECKS,
  strictErrors: STRICT_ERRORS,
  total: rows.length,
  failedRows: rows.filter((r) => r.failCount > 0).length,
  totalFails: rows.reduce((s, r) => s + r.failCount, 0),
  durationMs: Date.now() - started,
  rows,
};
// --render-only 不重写 audit.json：保留原始采集时间戳，避免基线 diff 的
// 「基线生成时间」被重渲染篡改（diff 只比判定集合，但时间戳是审计证据）。
if (!RENDER_ONLY) writeFileSync(join(OUT, 'audit.json'), JSON.stringify(summary, null, 2), 'utf8');

const summaryMd = renderSummary(summary, rows, CHECKS);
writeFileSync(join(OUT, 'summary.md'), summaryMd, 'utf8');

let diffResult = null;
const BASE_DIR = argVal('baseline', '');
if (BASE_DIR) {
  const base = loadBaseline(BASE_DIR);
  diffResult = renderDiff(base, summary, BASE_DIR);
  writeFileSync(join(OUT, 'diff.md'), diffResult.md, 'utf8');
  log(`[console-audit] diff: 新增失败 ${diffResult.added}，已修复 ${diffResult.fixed}，未覆盖 ${diffResult.notMeasured}，采集不稳 ${diffResult.unstable} → ${join(OUT, 'diff.md')}`);
}

const failedRows = summary.failedRows;
const elapsed = ((Date.now() - started) / 1000).toFixed(1);
log('');
log(`${failedRows === 0 ? 'PASS' : 'FAIL'}  ${rows.length - failedRows}/${rows.length} 行通过，失败项合计 ${summary.totalFails}，耗时 ${elapsed}s`);
log(`  audit.json  → ${join(OUT, 'audit.json')}`);
log(`  summary.md  → ${join(OUT, 'summary.md')}`);
log(`  shots/      → ${join(SHOTS)} (${rows.filter((r) => r.shot).length} 张首屏)`);
flushRunLog();

// 退出码：失败项 → 1；--lenient 只打印
process.exitCode = failedRows === 0 || LENIENT ? 0 : 1;
if (LENIENT && failedRows > 0) log('[console-audit] --lenient：有失败行，但按约定退出码 0');
