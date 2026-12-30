#!/usr/bin/env node
/**
 * 统一跨端离线 / 在线 UI 视觉与布局审计执行器（`scripts/ui-audit/run-ui-audit.mjs`）。
 *
 * 在仓库根目录运行（离线模式需先构建目标产物）：
 *   npm --prefix apps/admin-web run build
 *   npm --prefix apps/executor-desktop run build:renderer
 *   node scripts/ui-audit/run-ui-audit.mjs [options]
 *
 * 产物输出到 `--out`（默认 `artifacts/verification/ui-audit`）：
 *   - `audit-report.json`   完整机器可读结构化报告
 *   - `audit-summary.md`    汇总统计表 + 按 `(target, page, kind)` 归并的优先级缺陷榜
 *   - `review.html`         自包含深色友好画廊（带筛选 + 点击放大 + 结构化问题列表）
 *   - `shots/*.png`         叠加几何诊断标注线的截图
 */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve, sep } from 'node:path';
import {
  createDesktopInitFn,
  createWebApiHandler,
  DESKTOP_PAGES,
  EXTENDED_DESKTOP_PAGES,
  EXTENDED_WEB_PAGES,
  USER,
  WEB_PAGES,
} from './fixtures.mjs';
import {
  removeDiagnosticOverlay,
  renderDiagnosticOverlay,
  runGeometryProbe,
} from './probe.mjs';
import { buildPseudoLocalizeInitScript } from './pseudo-localize.mjs';

const ROOT = resolve(import.meta.dirname, '../..');
const DESKTOP_ROOT = join(ROOT, 'apps/executor-desktop');
const AUDIT_ORIGIN = 'https://audit.invalid';

const DEFAULTS = {
  target: 'all',
  pages: null,
  webSizes: '1440x900,1280x800,390x844',
  desktopSizes: '1440x900,1024x700,800x560',
  modes: 'light,dark',
  shots: 'issues',
  grid: false,
  showInfo: false,
  url: null,
  out: 'artifacts/verification/ui-audit',
  failOn: 'none',
  concurrency: 3,
  webDist: process.env.UI_WEB_DIST || join(ROOT, 'apps/admin-web/dist'),
  desktopDist: process.env.UI_DESKTOP_DIST || join(DESKTOP_ROOT, 'dist/renderer'),
  // 以下四项默认值即「基线模式」：186 例、zz 中文、normal 数据、不跑交互。
  locale: 'zh',
  dataMode: 'normal',
  pseudo: false,
  interactions: false,
  interactionFilter: null,
  extended: false,
  scrollSweep: false,
};

// ── CLI 解析与帮助 ───────────────────────────────────────────────────────────

function printHelp() {
  const lines = [
    'Usage: node scripts/ui-audit/run-ui-audit.mjs [options]',
    '',
    'Options:',
    '  --target <web|desktop|all>     Audit target (default: all)',
    '  --pages <a,b,c>                Filter by page key (comma-separated)',
    '  --web-sizes <WxH,...>          Web viewports (default: 1440x900,1280x800,390x844)',
    '  --sizes <WxH,...>              Alias of --web-sizes (e.g. 320x568)',
    '  --narrow                       Shortcut for --web-sizes 320x568',
    '  --desktop-sizes <WxH,...>      Desktop viewports (default: 1440x900,1024x700,800x560)',
    '  --modes <light,dark>           Color schemes (default: light,dark)',
  '  --locale <zh|en>               UI language injected into localStorage (default: zh)',
  '  --data <normal|stress>         Fixture data mode; stress adds extreme values (default: normal)',
  '  --pseudo                       Enable 40% pseudo-localization text expansion (web target)',
  '  --interactions                 Also audit declared interaction sub-states (default: off)',
    '  --extended                     Include the 24 extra web routes + desktop wizard/config sections',
    '  --scroll-sweep                 Enable probe scroll sweep when the probe supports it (default: off)',
    '  --shots <issues|all|none>      Screenshot policy (default: issues)',
    '  --grid                         Render 8px alignment grid on overlay screenshots',
    '  --show-info                    Include info-level boxes on overlay screenshots',
    '  --url <http(s)://...>          Audit a live URL directly instead of offline dist',
    '  --out <dir>                    Output directory (default: artifacts/verification/ui-audit)',
    '  --fail-on <err|warn|none>      Non-zero exit threshold (default: none)',
    '  --concurrency <n>              Parallel browser contexts (default: 3, range: 1..12)',
    '  --web-dist <dir>               Override admin-web dist directory',
    '  --desktop-dist <dir>           Override executor-desktop renderer dist directory',
    '  -h, --help                     Show this help message',
  ];
  process.stdout.write(`${lines.join('\n')}\n`);
}

function parseSizes(raw, flagName) {
  const tokens = String(raw || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (!tokens.length) throw new Error(`${flagName} 不能为空`);
  return tokens.map((token) => {
    const m = /^(\d{3,4})x(\d{3,4})$/i.exec(token);
    if (!m) throw new Error(`${flagName} 包含非法尺寸 "${token}"，期望格式如 1440x900`);
    return { width: Number(m[1]), height: Number(m[2]), label: `${m[1]}x${m[2]}` };
  });
}

function parseCsv(raw) {
  return String(raw || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

function parseCli(argv) {
  const opts = { ...DEFAULTS };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      opts.help = true;
      return opts;
    }
    const eqIdx = arg.indexOf('=');
    const key = eqIdx >= 0 ? arg.slice(0, eqIdx) : arg;
    const inlineVal = eqIdx >= 0 ? arg.slice(eqIdx + 1) : null;
    const readVal = () => {
      if (inlineVal !== null) return inlineVal;
      if (i + 1 >= argv.length) throw new Error(`参数 ${key} 缺少取值`);
      i += 1;
      return argv[i];
    };

    switch (key) {
      case '--target':
        opts.target = readVal();
        break;
      case '--pages':
        opts.pages = readVal();
        break;
      case '--web-sizes':
      case '--sizes':
        opts.webSizes = readVal();
        break;
      case '--narrow':
        opts.webSizes = '320x568';
        break;
      case '--desktop-sizes':
        opts.desktopSizes = readVal();
        break;
      case '--modes':
        opts.modes = readVal();
        break;
      case '--locale':
        opts.locale = readVal();
        break;
      case '--data':
        opts.dataMode = readVal();
        break;
      case '--pseudo':
        opts.pseudo = inlineVal === null ? true : inlineVal !== 'false';
        break;
      case '--interactions':
        if (inlineVal === null || inlineVal === '' || inlineVal === 'true') {
          opts.interactions = true;
        } else if (inlineVal === 'false') {
          opts.interactions = false;
        } else {
          // 可选按 id 过滤：--interactions=handover-drawer,price-tab
          opts.interactions = true;
          opts.interactionFilter = new Set(parseCsv(inlineVal));
        }
        break;
      case '--extended':
        opts.extended = inlineVal === null ? true : inlineVal !== 'false';
        break;
      case '--scroll-sweep':
        opts.scrollSweep = inlineVal === null ? true : inlineVal !== 'false';
        break;
      case '--shots':
        opts.shots = readVal();
        break;
      case '--grid':
        opts.grid = inlineVal === null ? true : inlineVal !== 'false';
        break;
      case '--show-info':
        opts.showInfo = inlineVal === null ? true : inlineVal !== 'false';
        break;
      case '--url':
        opts.url = readVal();
        break;
      case '--out':
        opts.out = readVal();
        break;
      case '--fail-on':
        opts.failOn = readVal();
        break;
      case '--concurrency':
        opts.concurrency = Number(readVal());
        break;
      case '--web-dist':
        opts.webDist = readVal();
        break;
      case '--desktop-dist':
        opts.desktopDist = readVal();
        break;
      default:
        throw new Error(`未知参数: ${arg}（使用 --help 查看用法）`);
    }
  }

  if (!['web', 'desktop', 'all'].includes(opts.target)) {
    throw new Error(`--target 必须是 web | desktop | all，收到 "${opts.target}"`);
  }
  if (!['issues', 'all', 'none'].includes(opts.shots)) {
    throw new Error(`--shots 必须是 issues | all | none，收到 "${opts.shots}"`);
  }
  if (!['err', 'warn', 'none'].includes(opts.failOn)) {
    throw new Error(`--fail-on 必须是 err | warn | none，收到 "${opts.failOn}"`);
  }
  if (!['zh', 'en'].includes(opts.locale)) {
    throw new Error(`--locale 必须是 zh | en，收到 "${opts.locale}"`);
  }
  if (!['normal', 'stress'].includes(opts.dataMode)) {
    throw new Error(`--data 必须是 normal | stress，收到 "${opts.dataMode}"`);
  }
  if (!Number.isInteger(opts.concurrency) || opts.concurrency < 1 || opts.concurrency > 12) {
    throw new Error(`--concurrency 必须是 1..12 的整数，收到 "${opts.concurrency}"`);
  }
  if (opts.url) {
    let parsed;
    try {
      parsed = new URL(opts.url);
    } catch {
      throw new Error(`--url 不是合法 URL: "${opts.url}"`);
    }
    if (!['http:', 'https:'].includes(parsed.protocol)) {
      throw new Error(`--url 仅支持 http/https 协议，收到 "${parsed.protocol}"`);
    }
  }

  const modes = parseCsv(opts.modes);
  if (!modes.length || modes.some((m) => m !== 'light' && m !== 'dark')) {
    throw new Error(`--modes 仅支持 light、dark，收到 "${opts.modes}"`);
  }

  return {
    ...opts,
    modes,
    pageFilter: opts.pages ? new Set(parseCsv(opts.pages)) : null,
    webSizesParsed: parseSizes(opts.webSizes, '--web-sizes'),
    desktopSizesParsed: parseSizes(opts.desktopSizes, '--desktop-sizes'),
    outDir: resolve(ROOT, opts.out),
    webDistDir: resolve(ROOT, opts.webDist),
    desktopDistDir: resolve(ROOT, opts.desktopDist),
  };
}

// ── 控制台噪声过滤 ───────────────────────────────────────────────────────────

const BENIGN_CONSOLE_PATTERNS = [
  /ERR_ABORTED/i,
  /ERR_FAILED/i,
  /ERR_INTERNET_DISCONNECTED/i,
  /EventSource/i,
  /WebSocket/i,
  /ResizeObserver loop/i,
  /AbortError/i,
  /The user aborted a request/i,
  /Failed to load resource: net::ERR_/i,
  /favicon\.ico/i,
];

function isBenignConsoleError(text) {
  return BENIGN_CONSOLE_PATTERNS.some((re) => re.test(text));
}

// ── 构建用例矩阵 ─────────────────────────────────────────────────────────────

function buildCases(config) {
  const cases = [];

  if (config.url) {
    const parsedUrl = new URL(config.url);
    const slug = (parsedUrl.pathname.replace(/^\/+|\/+$/g, '').replace(/[^a-zA-Z0-9_-]+/g, '-') || 'live');
    const livePages = config.pageFilter
      ? [...config.pageFilter].map((p) => ({
          key: p.replace(/^\/+|\/+$/g, '').replace(/[^a-zA-Z0-9_-]+/g, '-') || 'live',
          path: p.startsWith('/') || p.startsWith('#') ? p : `/${p}`,
          liveUrl: new URL(p.startsWith('/') || p.startsWith('#') ? p : `/${p}`, parsedUrl.origin).toString(),
        }))
      : [{ key: slug, path: parsedUrl.pathname + parsedUrl.search + parsedUrl.hash, liveUrl: config.url }];

    for (const pageDef of livePages) {
      for (const size of config.webSizesParsed) {
        for (const mode of config.modes) {
          cases.push({ target: 'live', pageDef, size, mode });
        }
      }
    }
    return cases;
  }

  // 只有显式 --extended（或 --pages 点名扩展页）才把扩展清单并入：
  // 不带参数时仍是 22+9 页 × 3 视口 × 2 主题 = 186 例。
  const extendedWebKeys = new Set(EXTENDED_WEB_PAGES.map((p) => p.key));
  const extendedDesktopKeys = new Set(EXTENDED_DESKTOP_PAGES.map((p) => p.key));
  const filterWantsExtended =
    config.pageFilter != null &&
    [...config.pageFilter].some(
      (key) => extendedWebKeys.has(key) || extendedDesktopKeys.has(key),
    );
  const useExtended = config.extended || filterWantsExtended;

  const webPages = useExtended ? [...WEB_PAGES, ...EXTENDED_WEB_PAGES] : WEB_PAGES;
  const desktopPages = useExtended
    ? [...DESKTOP_PAGES, ...EXTENDED_DESKTOP_PAGES]
    : DESKTOP_PAGES;

  const selectPages = (pages) =>
    config.pageFilter ? pages.filter((p) => config.pageFilter.has(p.key)) : pages;

  /**
   * 每个页面的用例展开：
   * - 基础 case（默认行为，id 不带后缀）永远先生成（`interactionOnly` 载体除外）；
   * - `--interactions` 时，再为每个匹配 `minWidth` / `maxWidth` 与筛选器的 interaction
   *   追加一条独立 case。交互 case 复用页面/视口/主题，仅多一个 `interaction` 字段，
   *   这样默认 186 例的 id、顺序、数字完全不变。
   */
  const pushPageCases = (target, pages, sizes, modes) => {
    for (const pageDef of pages) {
      for (const size of sizes) {
        for (const mode of modes) {
          if (!pageDef.interactionOnly) {
            cases.push({ target, pageDef, size, mode });
          }
          if (!config.interactions || !Array.isArray(pageDef.interactions)) continue;
          for (const interaction of pageDef.interactions) {
            if (!matchesInteractionFilter(config, interaction)) continue;
            if (interaction.minWidth != null && size.width < interaction.minWidth) continue;
            if (interaction.maxWidth != null && size.width > interaction.maxWidth) continue;
            cases.push({ target, pageDef, size, mode, interaction });
          }
        }
      }
    }
  };

  if (config.target === 'web' || config.target === 'all') {
    pushPageCases('web', selectPages(webPages), config.webSizesParsed, config.modes);
  }

  if (config.target === 'desktop' || config.target === 'all') {
    pushPageCases(
      'desktop',
      selectPages(desktopPages),
      config.desktopSizesParsed,
      config.modes,
    );
  }

  return cases;
}

/** `--interactions=a,b` 的 id 过滤；不带值时全部执行。 */
function matchesInteractionFilter(config, interaction) {
  if (!config.interactionFilter) return true;
  return config.interactionFilter.has(interaction.id);
}

// ── 离线静态资源与初始化挂载 ─────────────────────────────────────────────────

function buildDesktopMockBridge() {
  const { buildSync } = createRequire(join(DESKTOP_ROOT, 'package.json'))('esbuild');
  const result = buildSync({
    entryPoints: [join(DESKTOP_ROOT, 'src/renderer/dev-mock-api.ts')],
    bundle: true,
    write: false,
    globalName: 'mockBridge',
    platform: 'browser',
    format: 'iife',
    define: { 'import.meta.env.DEV': 'false' },
  });
  return result.outputFiles[0].text;
}

async function mountOfflineContext(
  ctx,
  { target, distDir, pageDef, mode, locale, dataMode, pseudo, desktopBridge, desktopInitSrc },
) {
  const apiHandler =
    target === 'web'
      ? createWebApiHandler({
          activeSession: Boolean(pageDef.activeSession),
          emptySessions: Boolean(pageDef.emptySessions),
          dataMode,
        })
      : null;

  await ctx.routeWebSocket('**/*', (socket) => socket.close());
  await ctx.route('**/*', (route) => {
    const req = route.request();
    let url;
    try {
      url = new URL(req.url());
    } catch {
      return route.abort();
    }
    if (url.origin !== AUDIT_ORIGIN) return route.abort();
    if (target === 'web' && url.pathname.startsWith('/api/')) {
      return apiHandler(route);
    }
    const relPath = req.resourceType() === 'document' ? 'index.html' : `.${url.pathname}`;
    const file = resolve(distDir, relPath);
    if (file.startsWith(distDir + sep) && existsSync(file)) {
      return route.fulfill({ path: file });
    }
    // SPA 历史路由兜底（防止直接刷新子路径命中静态资源缺失）
    if (req.resourceType() === 'document') {
      return route.fulfill({ path: join(distDir, 'index.html') });
    }
    return route.abort();
  });

  if (target === 'desktop') {
    const initPayload = JSON.stringify({
      theme: mode,
      emptySessions: Boolean(pageDef.emptySessions),
      selectSessionId: pageDef.selectSessionId ?? null,
      // 桌面端语言来自 getConfig().uiLanguage，而非 localStorage；把同一 --locale
      // 透传给 mock 桥，保证双端语言压力口径一致。默认 zh 不改变既有夹具。
      uiLanguage: locale ?? 'zh',
    });
    await ctx.addInitScript({
      content: `${desktopBridge}\n;(${desktopInitSrc})(mockBridge, ${initPayload});`,
    });
  } else {
    const withAuth = pageDef.auth !== false;
    if (pseudo) {
      // R118-F3：40% 文案膨胀 + 重音标记，直接压真实 DOM 几何，不放宽任何探针规则。
      await ctx.addInitScript({ content: buildPseudoLocalizeInitScript({ expansion: 0.4 }) });
    }
    await ctx.addInitScript(
      ({ user, themeMode, shouldAuth, lang, extraStorage }) => {
        // 语言是最高性价比的文案压力源：en 的长单词/长短语最先把窄列挤出折行或横滚。
        // 默认仍是 zh，保证 186 例基线不变；--locale en 只改注入值。
        localStorage.setItem('autoflow-lang', lang);
        localStorage.setItem('autoflow-theme', JSON.stringify({ state: { mode: themeMode }, version: 0 }));
        for (const [key, value] of Object.entries(extraStorage ?? {})) {
          localStorage.setItem(key, value);
        }
        if (shouldAuth) {
          localStorage.setItem(
            'autoflow-auth',
            JSON.stringify({ state: { user, token: 'offline', refreshToken: 'offline' }, version: 0 }),
          );
        } else {
          localStorage.removeItem('autoflow-auth');
        }
      },
      { user: USER, themeMode: mode, shouldAuth: withAuth, lang: locale ?? 'zh', extraStorage: pageDef.initLocalStorage ?? null },
    );
  }

  return apiHandler;
}

// ── 页面稳定等待与场景后置准备 ───────────────────────────────────────────────

async function waitForPageSettled(page) {
  await page.waitForLoadState('networkidle', { timeout: 4500 }).catch(() => {});

  // 等待字体就绪（最多 2000ms，不阻塞离线缺字体回退）
  await page
    .evaluate(async () => {
      if (!document.fonts?.ready) return;
      await Promise.race([
        document.fonts.ready,
        new Promise((resolveTimer) => setTimeout(resolveTimer, 2000)),
      ]);
    })
    .catch(() => {});

  // 非致命等待 AntD Loading Spinner / 骨架屏消退（最长 2500ms）
  await page
    .waitForFunction(
      () => {
        const selectors = [
          '.ant-spin-spinning',
          '.ant-skeleton',
          '[data-testid="page-skeleton"]',
        ];
        return selectors.every((sel) => {
          const nodes = document.querySelectorAll(sel);
          for (const node of nodes) {
            const rect = node.getBoundingClientRect();
            const style = window.getComputedStyle(node);
            if (
              rect.width > 0 &&
              rect.height > 0 &&
              style.display !== 'none' &&
              style.visibility !== 'hidden' &&
              Number(style.opacity || '1') > 0.05
            ) {
              return false;
            }
          }
          return true;
        });
      },
      { timeout: 2500 },
    )
    .catch(() => {});

  // 等待懒加载 chunk / AntD 过渡稳定
  await page.waitForTimeout(400);
}

/** 针对活跃会话场景做最小可视化准备（展开右侧 Inspector / 确保桌面端选中会话）。 */
async function prepareCaseView(page, { target, pageDef, size }) {
  if (target === 'web' && pageDef.activeSession && size.width >= 1200) {
    try {
      const inspector = page.getByTestId('workbench-inspector');
      const toggle = page.getByTestId('workbench-center-inspector-toggle');
      if (!(await inspector.isVisible().catch(() => false)) && (await toggle.isVisible().catch(() => false))) {
        await toggle.click({ timeout: 2000 });
        await page.waitForTimeout(250);
      }
    } catch {
      /* 视口或布局不展示切换按钮时跳过 */
    }
  }

  if (target === 'desktop' && pageDef.selectSessionId) {
    try {
      // 如果预选的 sessionStorage 未自动展开会话正文，点击侧栏第一条模拟会话
      const hasApprovalOrStep = await page
        .locator('[data-testid*="approval"], [data-testid*="message"], [data-testid*="turn"], [data-testid*="step"]')
        .first()
        .isVisible()
        .catch(() => false);
      if (!hasApprovalOrStep) {
        const firstSession = page
          .locator('[data-testid*="session-item"], [data-session-id], button:has-text("重构桌面客户端")')
          .first();
        if (await firstSession.isVisible().catch(() => false)) {
          await firstSession.click({ timeout: 2000 });
          await page.waitForTimeout(350);
        }
      }
    } catch {
      /* 忽略桌面端会话选择兜底异常 */
    }
  }
}

// ── 单用例执行 ───────────────────────────────────────────────────────────────

function formatTopKinds(byKind) {
  const entries = Object.entries(byKind || {})
    .filter(([, count]) => count > 0)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3);
  if (!entries.length) return '';
  return `  (top: ${entries.map(([k, v]) => `${k}:${v}`).join(', ')})`;
}

// ── 交互子状态 DSL（白名单解析，绝不 eval）──────────────────────────────────

/**
 * 支持的动作只有四种，全部由 runner 解释执行：
 *   click:<css selector>          点击第一个匹配元素（Playwright 自动滚动到视口）
 *   press:<Escape|Enter|Tab>      键盘按键（只允许这三个回到默认态的键）
 *   wait:<ms>                     显式等待（0..15000）
 *   expect-visible:<css selector> 等待元素可见；超时=该交互失败=case 级 error
 *
 * 为什么不用「JS 字符串 + eval」：页面上任意字符串都等于给探针开了任意代码执行口，
 * 而白名单四元组足以表达 Modal/Drawer/Tab/Dropdown 的打开与断言，也让失败信息可读。
 */
const INTERACTION_ACTIONS = new Set(['click', 'press', 'wait', 'expect-visible']);
const INTERACTION_PRESS_KEYS = new Set(['Escape', 'Enter', 'Tab']);
const INTERACTION_TIMEOUT_MS = 3000;
// 点击比 expect-visible 更宽裕：审批卡/浮层打开时 AntD 过渡或布局重排会让元素
// 短暂「not stable」，3s 在并发跑满时容易偶发超时（实测 1/254 例）。
const INTERACTION_CLICK_TIMEOUT_MS = 8000;
const INTERACTION_CLICK_RETRY_DELAY_MS = 250;
// click 报告成功后，用紧随其后的 expect-visible 做一次短暂后置校验：
// 流式刷新可能把 DOM 节点替换/重置（实测 details 偶发未打开），此时重试点击。
const INTERACTION_CLICK_VERIFY_TIMEOUT_MS = 1200;
const INTERACTION_NO_MOTION_STYLE_ID = '__acf_ui_audit_interaction_no_motion';
// 只在交互点击期间压平动效：0.001ms 而非 none，保留 transitionend/animationend
// 事件，AntD 受控弹层仍能正常收尾；探针前会移除，避免污染几何量测。
const INTERACTION_NO_MOTION_CSS = `
  *, *::before, *::after {
    animation-duration: 0.001ms !important;
    animation-delay: 0s !important;
    animation-iteration-count: 1 !important;
    transition-duration: 0.001ms !important;
    transition-delay: 0s !important;
    scroll-behavior: auto !important;
  }
`;

/** 交互期间临时压平 CSS 动效；probe 前恢复页面原样，避免影响布局结论。 */
async function setInteractionMotionSuppressed(page, suppress) {
  await page
    .evaluate(
      ({ id, css, on }) => {
        const existing = document.getElementById(id);
        if (!on) {
          existing?.remove();
          return;
        }
        if (existing) {
          existing.textContent = css;
          return;
        }
        const style = document.createElement('style');
        style.id = id;
        style.textContent = css;
        (document.head || document.documentElement).appendChild(style);
      },
      { id: INTERACTION_NO_MOTION_STYLE_ID, css: INTERACTION_NO_MOTION_CSS, on: Boolean(suppress) },
    )
    .catch(() => {});
}

async function isLocatorVisible(page, selector, timeout) {
  const locator = page.locator(selector).first();
  if (timeout > 0) {
    try {
      await locator.waitFor({ state: 'visible', timeout });
      return true;
    } catch {
      return false;
    }
  }
  return locator.isVisible().catch(() => false);
}

/**
 * 点击前先等可见；对「not stable / 节点被替换」这类瞬态失败重试 1 次。
 * expectedSelector 是 DSL 中紧随本次 click 的 expect-visible 目标：若 click 已
 * 返回但目标仍不可见（点击被重渲染吞掉），同样等 250ms 后重试 1 次。
 */
async function clickInteractionTarget(page, selector, expectedSelector = null) {
  const locator = page.locator(selector).first();
  let lastError = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    // 上一次尝试可能已经生效（点击成功但 Playwright 报 not stable），先认领结果，
    // 避免二次点击把已打开的 details/popover 又关回去。
    if (attempt > 0 && expectedSelector && (await isLocatorVisible(page, expectedSelector, 0))) {
      return;
    }
    try {
      await locator.waitFor({ state: 'visible', timeout: INTERACTION_CLICK_TIMEOUT_MS });
      await locator.click({ timeout: INTERACTION_CLICK_TIMEOUT_MS });
      if (!expectedSelector) return;
      if (
        await isLocatorVisible(page, expectedSelector, INTERACTION_CLICK_VERIFY_TIMEOUT_MS)
      ) {
        return;
      }
      // 点击已返回但后置状态没出现：等一小拍再试一次；第二次仍不出现则交给
      // 后续 expect-visible 统一报错（保留真实失败的语义）。
      if (attempt === 0) {
        await page.waitForTimeout(INTERACTION_CLICK_RETRY_DELAY_MS);
        continue;
      }
      return;
    } catch (err) {
      lastError = err;
      const message = err?.message || String(err);
      const transient = /not stable|detached from the DOM|Execution context was destroyed/i.test(message);
      if (attempt === 0 && transient) {
        if (expectedSelector && (await isLocatorVisible(page, expectedSelector, 0))) {
          return;
        }
        await page.waitForTimeout(INTERACTION_CLICK_RETRY_DELAY_MS);
        continue;
      }
      throw err;
    }
  }
  throw lastError ?? new Error(`点击交互目标失败：${selector}`);
}

/** 取本次 click 之后、下一个点击/按键之前的首个 expect-visible 目标作为后置校验。 */
function nextExpectedVisible(run, fromIndex) {
  for (let j = fromIndex + 1; j < run.length; j += 1) {
    const { verb, arg } = parseInteractionAction(run[j]);
    if (verb === 'expect-visible') return arg;
    if (verb === 'click' || verb === 'press') return null;
  }
  return null;
}

function parseInteractionAction(raw) {
  const text = String(raw ?? '');
  const sep = text.indexOf(':');
  if (sep <= 0) {
    throw new Error(`交互动作缺少 "verb:argument" 形式：${text}`);
  }
  const verb = text.slice(0, sep).trim();
  const arg = text.slice(sep + 1).trim();
  if (!INTERACTION_ACTIONS.has(verb)) {
    throw new Error(`交互动作 "${verb}" 不在白名单（click/press/wait/expect-visible）`);
  }
  if (!arg) throw new Error(`交互动作 "${verb}" 缺少参数`);
  if (verb === 'press' && !INTERACTION_PRESS_KEYS.has(arg)) {
    throw new Error(`press 仅支持 Escape/Enter/Tab，收到 "${arg}"`);
  }
  if (verb === 'wait') {
    const ms = Number(arg);
    if (!Number.isFinite(ms) || ms < 0 || ms > 15000) {
      throw new Error(`wait 参数必须是 0..15000 的毫秒数，收到 "${arg}"`);
    }
  }
  return { verb, arg };
}

async function runInteraction(page, interaction) {
  const startedAt = Date.now();
  const steps = [];
  if (!interaction || !Array.isArray(interaction.run) || interaction.run.length === 0) {
    throw new Error(`交互 ${interaction?.id ?? '(未命名)'} 未声明 run 动作`);
  }
  // prefers-reduced-motion 与临时禁动效双保险：前者对齐真实降动效用户偏好，
  // 后者兜住不遵守媒体查询的动画；两者都只在交互阶段生效，探针前恢复。
  await page.emulateMedia({ reducedMotion: 'reduce' }).catch(() => {});
  await setInteractionMotionSuppressed(page, true);
  try {
    for (let index = 0; index < interaction.run.length; index += 1) {
      const raw = interaction.run[index];
      const { verb, arg } = parseInteractionAction(raw);
      if (verb === 'click') {
        await clickInteractionTarget(page, arg, nextExpectedVisible(interaction.run, index));
      } else if (verb === 'press') {
        await page.keyboard.press(arg);
      } else if (verb === 'wait') {
        await page.waitForTimeout(Number(arg));
      } else {
        await page.locator(arg).first().waitFor({ state: 'visible', timeout: INTERACTION_TIMEOUT_MS });
      }
      steps.push(raw);
    }
  } finally {
    // 先恢复页面真实动效样式，再进入稳定等待与几何探针，保证量测口径与默认一致。
    await setInteractionMotionSuppressed(page, false);
  }
  // 交互后可能触发懒加载 chunk / 过渡动画；等一次稳定再做几何探针。
  await waitForPageSettled(page);
  return { id: interaction.id, label: interaction.label ?? null, ok: true, steps, durationMs: Date.now() - startedAt };
}

/** 特性探测：只有 probe 实现了 scrollSweep 才传该键，避免另一 agent 未合并时崩掉。 */
function probeSupportsScrollSweep() {
  try {
    return /\bscrollSweep\b/.test(Function.prototype.toString.call(runGeometryProbe));
  } catch {
    return false;
  }
}

async function runSingleCase(browser, item, config, shared) {
  const { target, pageDef, size, mode, interaction } = item;
  const baseCaseId = `${target}-${pageDef.key}-${size.label}-${mode}`;
  const caseId = interaction ? `${baseCaseId}--${interaction.id}` : baseCaseId;
  const startedAt = Date.now();
  const pageErrors = [];
  const consoleErrors = [];
  const httpErrors = [];
  let interactionResult = null;
  let pseudoStats = null;

  const ctx = await browser.newContext({
    viewport: { width: size.width, height: size.height },
    hasTouch: size.width < 600,
    locale: config.locale === 'en' ? 'en-US' : 'zh-CN',
    colorScheme: mode,
    offline: !config.url,
    serviceWorkers: 'block',
    reducedMotion: 'reduce',
  });

  const page = await ctx.newPage();
  page.setDefaultTimeout(8000);

  page.on('pageerror', (err) => {
    pageErrors.push(err?.message || String(err));
  });
  page.on('console', (msg) => {
    if (msg.type() !== 'error') return;
    const text = msg.text();
    if (!isBenignConsoleError(text)) {
      consoleErrors.push(text);
    }
  });
  page.on('response', (res) => {
    if (res.status() < 400) return;
    try {
      const u = new URL(res.url());
      if (u.pathname.startsWith('/api/')) {
        httpErrors.push(`${res.status()} ${u.pathname}`);
      }
    } catch {
      /* ignore */
    }
  });

  let report = null;
  let screenshotRel = null;
  let useFullPage = false;
  let fallbackGaps = [];
  let interactionFailure = null;

  try {
    if (!config.url) {
      const distDir = target === 'desktop' ? config.desktopDistDir : config.webDistDir;
      const apiHandler = await mountOfflineContext(ctx, {
        target,
        distDir,
        pageDef,
        mode,
        locale: config.locale,
        dataMode: config.dataMode,
        pseudo: config.pseudo || Boolean(pageDef.pseudo),
        desktopBridge: shared.desktopBridge,
        desktopInitSrc: shared.desktopInitSrc,
      });
      const targetUrl = AUDIT_ORIGIN + (target === 'desktop' ? '/index.html' : '') + pageDef.path;
      await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 15000 });
      await waitForPageSettled(page);
      // 与注入的 localStorage 同步 <html lang>：部分 i18n 初始化只读 navigator/language
      // 并在挂载后回写，这里在稳定后覆盖一次，保证 en 用例的根元素语义一致。
      await page
        .evaluate((lang) => document.documentElement.setAttribute('lang', lang), config.locale === 'en' ? 'en' : 'zh-CN')
        .catch(() => {});
      await prepareCaseView(page, item);
    if (interaction) {
      interactionResult = await runInteraction(page, interaction);
    }
    pseudoStats =
      target === 'web' && (config.pseudo || Boolean(pageDef.pseudo))
        ? await page.evaluate(() => window.__applyPseudoLocalization?.() ?? null).catch(() => null)
        : null;
    if (apiHandler?.fallbackGaps?.size) {
        fallbackGaps = [...apiHandler.fallbackGaps].sort();
      }
    } else {
      await page.goto(pageDef.liveUrl, { waitUntil: 'domcontentloaded', timeout: 20000 });
      await waitForPageSettled(page);
    }

    const probeOptions = {
      target,
      pageKey: pageDef.key,
      mode,
    };
    if (config.scrollSweep && shared.scrollSweepSupported) {
      probeOptions.scrollSweep = true;
    }
    report = await page.evaluate(runGeometryProbe, probeOptions);

    const summary = report?.summary ?? { err: 0, warn: 0, info: 0, byKind: {} };
    const shouldShoot =
      // 交互态的截图是交付物本身：无论几何探针是否报错都必须出图，便于人工复核
      // 「打开后的浮层长什么样」。默认（无 interaction）行为完全不变。
      Boolean(interaction) ||
      config.shots === 'all' ||
      (config.shots === 'issues' &&
        (summary.err > 0 || summary.warn > 0 || pageErrors.length > 0 || consoleErrors.length > 0));

    if (shouldShoot) {
      const shotFile = `${sanitizeFilename(caseId)}.png`;
      screenshotRel = `shots/${shotFile}`;
      const shotAbs = join(config.outDir, screenshotRel);
      const docScrollHeight = report?.doc?.scrollHeight || 0;
      const vpHeight = report?.viewport?.height || size.height;
      const hasBelowFoldIssue = (report?.issues || []).some(
        (iss) =>
          (iss.sev === 'err' || iss.sev === 'warn') &&
          iss.rect &&
          Number(iss.rect.y ?? iss.rect.top ?? 0) + Number(iss.rect.h ?? iss.rect.height ?? 0) > vpHeight + 4,
      );
      // 仅当 document 本身可滚动（排除仅内部 #main-content 滚动的壳层）、高度可控（≤5000px）
      // 且存在首屏折线以下的 err/warn 问题时启用 fullPage 整页叠加标注与长截图。
      useFullPage =
        hasBelowFoldIssue &&
        docScrollHeight > vpHeight + 20 &&
        docScrollHeight <= 5000;
      await page
        .evaluate(renderDiagnosticOverlay, {
          report,
          showGrid: config.grid,
          showInfo: config.showInfo,
          fullPage: useFullPage,
        })
        .catch(() => {});
      await page.screenshot({ path: shotAbs, fullPage: useFullPage, animations: 'disabled' });
      await page.evaluate(removeDiagnosticOverlay).catch(() => {});
    }
  } catch (err) {
    const message = err?.message || String(err);
    if (interaction) {
      // 交互失败不能静默：case 级 error + 结构化 records，主 agent 可直接按 state 筛。
      interactionFailure = {
        action: 'run-interaction',
        message,
      };
      interactionResult = {
        id: interaction.id,
        label: interaction.label ?? null,
        ok: false,
        error: message,
        durationMs: Date.now() - startedAt,
      };
      pageErrors.push(`interaction[${interaction.id}]: ${message}`);
      // 失败也留一张裸截图：人需要看到“卡在哪一步的什么状态”，而不是只读一句 timeout。
      if (config.shots !== 'none') {
        const shotFile = `${sanitizeFilename(caseId)}.png`;
        screenshotRel = `shots/${shotFile}`;
        await page
          .screenshot({ path: join(config.outDir, screenshotRel), animations: 'disabled' })
          .catch(() => {
            screenshotRel = null;
          });
      }
    } else {
      pageErrors.push(`audit-runner: ${message}`);
    }
  } finally {
    await ctx.close().catch(() => {});
  }

  const durationMs = Date.now() - startedAt;
  let summary = report?.summary ?? {
    err: 0,
    warn: 0,
    info: 0,
    byKind: {},
    distinctFontSizes: 0,
    fontHistogram: {},
    offGridLeftEdges: 0,
    topLeftEdges: [],
  };
  let issues = Array.isArray(report?.issues) ? report.issues : [];

  if (interactionFailure) {
    // 合成一条 err 级 issue：这样 fail-on err 会真实置位，Markdown/HTML 也能看到
    // “某个交互没打开”，而不是只在 JSON 的 pageErrors 里躺着。
    issues = [
      {
        kind: 'interaction-error',
        sev: 'err',
        target: `interaction:${interaction.id}`,
        text: interaction.label ?? interaction.id,
        detail: interactionFailure.message,
        rect: null,
      },
      ...issues,
    ];
    summary = {
      ...summary,
      err: (summary.err ?? 0) + 1,
      byKind: {
        ...(summary.byKind ?? {}),
        'interaction-error': ((summary.byKind ?? {})['interaction-error'] ?? 0) + 1,
      },
    };
  }

  // issue 上带 state，便于人按“哪个交互子状态”复核；默认无 interaction 时不加字段，
  // 保持既有 JSON 结构不变。
  if (interaction) {
    issues = issues.map((issue) => ({ ...issue, state: interaction.id }));
  }

  const line = [
    `[${target}]`.padEnd(10),
    pageDef.key.padEnd(20),
    size.label.padEnd(10),
    mode.padEnd(6),
    `err=${summary.err} warn=${summary.warn} info=${summary.info}`,
    pageErrors.length ? ` pageErr=${pageErrors.length}` : '',
    consoleErrors.length ? ` conErr=${consoleErrors.length}` : '',
    formatTopKinds(summary.byKind),
    screenshotRel ? (useFullPage ? '  [shot:full]' : '  [shot]') : '',
  ].join(' ');
  process.stdout.write(`${line}\n`);

  return {
    id: caseId,
    target,
    page: pageDef.key,
    path: config.url ? pageDef.liveUrl : pageDef.path,
    viewport: { width: size.width, height: size.height, label: size.label },
    mode,
    durationMs,
    doc: report?.doc ?? null,
    main: report?.main ?? null,
    counts: report?.counts ?? null,
    summary,
    issues,
    pageErrors,
    consoleErrors,
    httpErrors,
    fallbackGaps,
    screenshot: screenshotRel,
    fullPage: useFullPage,
    ...(pseudoStats ? { pseudo: pseudoStats } : {}),
    ...(interaction
      ? { state: interaction.id, interaction: interactionResult ?? { id: interaction.id, ok: false } }
      : {}),
  };
}

// ── 并发 Worker 池 ───────────────────────────────────────────────────────────

async function runPool(items, concurrency, worker) {
  const results = new Array(items.length);
  let cursor = 0;

  async function next() {
    while (cursor < items.length) {
      const idx = cursor;
      cursor += 1;
      results[idx] = await worker(items[idx], idx);
    }
  }

  const count = Math.min(concurrency, Math.max(1, items.length));
  await Promise.all(Array.from({ length: count }, () => next()));
  return results;
}

// ── 统计汇总与缺陷归并 ───────────────────────────────────────────────────────

const SEV_WEIGHT = { err: 3, warn: 2, info: 1 };

function aggregateReport(cases, meta) {
  const totals = {
    cases: cases.length,
    casesWithErr: 0,
    casesWithWarn: 0,
    casesWithPageErrors: 0,
    casesClean: 0,
    err: 0,
    warn: 0,
    info: 0,
    pageErrors: 0,
    consoleErrors: 0,
    shotsSaved: 0,
    byKind: {},
    byTarget: {},
  };

  /** 按 `(target, page, kind)` 归并的最高优先级缺陷组 */
  const groups = new Map();

  for (const c of cases) {
    const errCount = c.summary?.err ?? 0;
    const warnCount = c.summary?.warn ?? 0;
    const infoCount = c.summary?.info ?? 0;
    const pErrCount = c.pageErrors.length;
    const cErrCount = c.consoleErrors.length;

    totals.err += errCount;
    totals.warn += warnCount;
    totals.info += infoCount;
    totals.pageErrors += pErrCount;
    totals.consoleErrors += cErrCount;
    if (errCount > 0) totals.casesWithErr += 1;
    if (warnCount > 0) totals.casesWithWarn += 1;
    if (pErrCount > 0) totals.casesWithPageErrors += 1;
    if (errCount === 0 && warnCount === 0 && pErrCount === 0) totals.casesClean += 1;
    if (c.screenshot) totals.shotsSaved += 1;

    const targetBucket =
      totals.byTarget[c.target] ||
      (totals.byTarget[c.target] = {
        cases: 0,
        casesWithErr: 0,
        casesWithWarn: 0,
        err: 0,
        warn: 0,
        info: 0,
        pageErrors: 0,
        byKind: {},
      });
    targetBucket.cases += 1;
    if (errCount > 0) targetBucket.casesWithErr += 1;
    if (warnCount > 0) targetBucket.casesWithWarn += 1;
    targetBucket.err += errCount;
    targetBucket.warn += warnCount;
    targetBucket.info += infoCount;
    targetBucket.pageErrors += pErrCount;

    for (const [kind, count] of Object.entries(c.summary?.byKind || {})) {
      if (!count) continue;
      totals.byKind[kind] = (totals.byKind[kind] || 0) + count;
      targetBucket.byKind[kind] = (targetBucket.byKind[kind] || 0) + count;
    }

    for (const issue of c.issues) {
      // 交互态 issue 带 state：归并键也带上 state，避免「打开抽屉后的问题」被并进
      // 首帧同类问题里看不出差异。无 state 时键与既有完全一致。
      const groupKey = `${c.target}::${c.page}::${issue.kind}${issue.state ? `::${issue.state}` : ''}`;
      const weight = SEV_WEIGHT[issue.sev] || 1;
      let group = groups.get(groupKey);
      if (!group) {
        group = {
          target: c.target,
          page: c.page,
          path: c.path,
          kind: issue.kind,
          ...(issue.state ? { state: issue.state } : {}),
          maxSev: issue.sev,
          maxWeight: weight,
          totalOccurrences: 0,
          errCount: 0,
          warnCount: 0,
          infoCount: 0,
          contexts: new Set(),
          sample: {
            sev: issue.sev,
            target: issue.target,
            text: issue.text,
            detail: issue.detail,
            rect: issue.rect,
            peerRect: issue.peerRect ?? null,
            viewport: c.viewport.label,
            mode: c.mode,
            screenshot: c.screenshot,
            ...(issue.state ? { state: issue.state } : {}),
          },
        };
        groups.set(groupKey, group);
      }
      group.totalOccurrences += 1;
      if (issue.sev === 'err') group.errCount += 1;
      else if (issue.sev === 'warn') group.warnCount += 1;
      else group.infoCount += 1;
      group.contexts.add(`${c.viewport.label} ${c.mode}`);

      // 用更高严重度或有截图的样本覆盖代表样本
      if (
        weight > group.maxWeight ||
        (weight === group.maxWeight && !group.sample.screenshot && c.screenshot)
      ) {
        group.maxWeight = weight;
        group.maxSev = issue.sev;
        group.sample = {
          sev: issue.sev,
          target: issue.target,
          text: issue.text,
          detail: issue.detail,
          rect: issue.rect,
          peerRect: issue.peerRect ?? null,
          viewport: c.viewport.label,
          mode: c.mode,
          screenshot: c.screenshot,
          ...(issue.state ? { state: issue.state } : {}),
        };
      }
    }
  }

  const rankedFindings = [...groups.values()]
    .map((g) => ({
      ...g,
      contexts: [...g.contexts].sort(),
    }))
    .sort((a, b) => {
      if (b.maxWeight !== a.maxWeight) return b.maxWeight - a.maxWeight;
      if (b.errCount !== a.errCount) return b.errCount - a.errCount;
      if (b.warnCount !== a.warnCount) return b.warnCount - a.warnCount;
      return b.totalOccurrences - a.totalOccurrences;
    });

  return {
    generatedAt: new Date().toISOString(),
    ...meta,
    totals,
    rankedFindings,
    cases,
  };
}

// ── Markdown 摘要生成器 ──────────────────────────────────────────────────────

function formatRect(rect) {
  if (!rect || typeof rect !== 'object') return '—';
  const x = Math.round(rect.x ?? rect.left ?? 0);
  const y = Math.round(rect.y ?? rect.top ?? 0);
  const w = Math.round(rect.width ?? rect.w ?? 0);
  const h = Math.round(rect.height ?? rect.h ?? 0);
  return `(${x}, ${y}) ${w}×${h}px`;
}

function escapeMdCell(str) {
  return String(str ?? '')
    .replace(/\|/g, '\\|')
    .replace(/\r?\n/g, ' ')
    .trim();
}

function renderSummaryMarkdown(report) {
  const { totals, rankedFindings, cases, generatedAt, chromium, config } = report;
  const lines = [
    '# UI Visual & Layout Audit Summary',
    '',
    `- **Generated**: ${generatedAt}`,
    `- **Chromium**: ${chromium}`,
    `- **Target**: \`${config.url ? `live (${config.url})` : config.target}\` | **Modes**: \`${config.modes.join(', ')}\` | **Shots**: \`${config.shots}\``,
    `- **Gallery**: [review.html](./review.html) | **Raw JSON**: [audit-report.json](./audit-report.json)`,
    '',
    '## Executive Stats',
    '',
    '| Metric | Value |',
    '| --- | ---: |',
    `| Cases Scanned | ${totals.cases} |`,
    `| Clean Cases (0 err / 0 warn / 0 pageErr) | ${totals.casesClean} |`,
    `| Cases with \`err\` | ${totals.casesWithErr} |`,
    `| Cases with \`warn\` | ${totals.casesWithWarn} |`,
    `| Cases with Runtime \`pageerror\` | ${totals.casesWithPageErrors} |`,
    `| Total Issues (\`err\` / \`warn\` / \`info\`) | ${totals.err} / ${totals.warn} / ${totals.info} |`,
    `| Runtime Errors (\`pageerror\` / \`console.error\`) | ${totals.pageErrors} / ${totals.consoleErrors} |`,
    `| Annotated Screenshots Saved | ${totals.shotsSaved} |`,
    '',
  ];

  // 分端统计
  const targetEntries = Object.entries(totals.byTarget);
  if (targetEntries.length > 0) {
    lines.push('### Breakdown by Target', '', '| Target | Cases | Cases w/ Err | Cases w/ Warn | Err | Warn | Info | Page Errors |', '| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |');
    for (const [targetName, bucket] of targetEntries) {
      lines.push(
        `| \`${targetName}\` | ${bucket.cases} | ${bucket.casesWithErr} | ${bucket.casesWithWarn} | ${bucket.err} | ${bucket.warn} | ${bucket.info} | ${bucket.pageErrors} |`,
      );
    }
    lines.push('');
  }

  // Top issue kinds
  const topKinds = Object.entries(totals.byKind).sort((a, b) => b[1] - a[1]);
  if (topKinds.length > 0) {
    lines.push('### Top Issue Kinds', '', '| Kind | Count | Breakdown |', '| --- | ---: | --- |');
    for (const [kind, count] of topKinds.slice(0, 15)) {
      const split = targetEntries
        .map(([t, b]) => (b.byKind[kind] ? `${t}:${b.byKind[kind]}` : null))
        .filter(Boolean)
        .join(', ');
      lines.push(`| \`${kind}\` | ${count} | ${split || '—'} |`);
    }
    lines.push('');
  }

  // 优先级缺陷榜（按 target, page, kind 归并）
  lines.push('## Ranked Findings by `(target, page, kind)`', '');
  const highPriority = rankedFindings.filter((f) => f.maxSev === 'err' || f.maxSev === 'warn');
  const displayList = (highPriority.length ? highPriority : rankedFindings).slice(0, 60);

  if (!displayList.length) {
    lines.push('No geometry or layout issues detected across scanned cases.');
    lines.push('');
  } else {
    // 只有跑过交互态才多一列 State：默认 186 例的 Markdown 表头保持原样。
    const hasStates = displayList.some((f) => f.state);
    const stateHeader = hasStates ? ' State |' : '';
    const stateRule = hasStates ? ' --- |' : '';
    lines.push(
      `| # | Sev | Target | Page | Kind |${stateHeader} Count | Viewports / Modes | Sample Selector | Rect | Detail | Overlay Shot |`,
      `| ---: | --- | --- | --- | --- |${stateRule} ---: | --- | --- | --- | --- | --- |`,
    );
    displayList.forEach((f, idx) => {
      const s = f.sample;
      const shotLink = s.screenshot ? `[\`${s.screenshot}\`](./${s.screenshot})` : '—';
      const ctxList = f.contexts.length > 3 ? `${f.contexts.slice(0, 3).join(', ')} +${f.contexts.length - 3}` : f.contexts.join(', ');
      const stateCell = hasStates ? ` \`${f.state ?? 'base'}\` |` : '';
      lines.push(
        `| ${idx + 1} | **${f.maxSev.toUpperCase()}** | \`${f.target}\` | \`${f.page}\` | \`${f.kind}\` |${stateCell} ${f.totalOccurrences} | ${escapeMdCell(ctxList)} | \`${escapeMdCell(truncate(s.target, 48))}\` | ${formatRect(s.rect)} | ${escapeMdCell(truncate(s.detail, 90))} | ${shotLink} |`,
      );
    });
    lines.push('');
  }

  // 运行时错误汇总
  const runtimeCases = cases.filter((c) => c.pageErrors.length > 0 || c.consoleErrors.length > 0);
  if (runtimeCases.length > 0) {
    lines.push('## Runtime & Console Errors', '');
    lines.push('| Case | Page Errors | Console Errors | Overlay Shot |', '| --- | --- | --- | --- |');
    for (const c of runtimeCases) {
      const pErrs = c.pageErrors.map((e) => truncate(e, 100)).join('; ') || '—';
      const cErrs = c.consoleErrors.map((e) => truncate(e, 100)).join('; ') || '—';
      const shotLink = c.screenshot ? `[\`${c.screenshot}\`](./${c.screenshot})` : '—';
      lines.push(`| \`${c.id}\` | ${escapeMdCell(pErrs)} | ${escapeMdCell(cErrs)} | ${shotLink} |`);
    }
    lines.push('');
  }

  return `${lines.join('\n')}\n`;
}

// ── 自包含深色友好 HTML 审查画廊生成器 ──────────────────────────────────────

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function renderReviewHtml(report) {
  const { totals, cases, generatedAt, chromium, config } = report;
  const flaggedCases = cases
    .filter(
      (c) =>
        c.screenshot ||
        (c.summary?.err ?? 0) > 0 ||
        (c.summary?.warn ?? 0) > 0 ||
        c.pageErrors.length > 0 ||
        c.consoleErrors.length > 0,
    )
    .sort((a, b) => {
      const scoreA = (a.summary?.err ?? 0) * 100 + a.pageErrors.length * 80 + (a.summary?.warn ?? 0) * 10 + (a.summary?.info ?? 0);
      const scoreB = (b.summary?.err ?? 0) * 100 + b.pageErrors.length * 80 + (b.summary?.warn ?? 0) * 10 + (b.summary?.info ?? 0);
      return scoreB - scoreA;
    });

  const allKinds = Object.entries(totals.byKind)
    .sort((a, b) => b[1] - a[1])
    .map(([k, count]) => ({ kind: k, count }));

  const kindChipsHtml = allKinds
    .map(
      ({ kind, count }) =>
        `<button class="chip" data-kind="${escapeHtml(kind)}">${escapeHtml(kind)} <span>${count}</span></button>`,
    )
    .join('\n');

  const cardsHtml = flaggedCases
    .map((c) => {
      const errCount = c.summary?.err ?? 0;
      const warnCount = c.summary?.warn ?? 0;
      const infoCount = c.summary?.info ?? 0;
      const kinds = [...new Set(c.issues.map((i) => i.kind))].join(',');
      const sevLevel = errCount > 0 || c.pageErrors.length > 0 ? 'err' : warnCount > 0 ? 'warn' : 'info';

      const sortedIssues = [...c.issues]
        .sort((a, b) => (SEV_WEIGHT[b.sev] || 0) - (SEV_WEIGHT[a.sev] || 0))
        .slice(0, 40);

      const issuesHtml = sortedIssues
        .map((iss) => {
          const textSnippet = iss.text ? `<div class="iss-text">“${escapeHtml(truncate(iss.text, 90))}”</div>` : '';
          return `
            <li class="iss-row iss-${escapeHtml(iss.sev)}" data-issue-kind="${escapeHtml(iss.kind)}">
              <div class="iss-head">
                <span class="sev-pill sev-${escapeHtml(iss.sev)}">${escapeHtml(iss.sev.toUpperCase())}</span>
                <code class="iss-kind">${escapeHtml(iss.kind)}</code>
                <span class="iss-rect">${escapeHtml(formatRect(iss.rect))}</span>
              </div>
              <div class="iss-target"><code>${escapeHtml(truncate(iss.target, 110))}</code></div>
              ${textSnippet}
              <div class="iss-detail">${escapeHtml(iss.detail)}</div>
            </li>`;
        })
        .join('');

      const truncatedNote =
        c.issues.length > sortedIssues.length
          ? `<div class="more-note">+ ${c.issues.length - sortedIssues.length} more issues in audit-report.json</div>`
          : '';

      const runtimeHtml =
        c.pageErrors.length || c.consoleErrors.length
          ? `<div class="runtime-box">
              ${c.pageErrors.map((e) => `<div class="rt-err"><strong>pageerror:</strong> ${escapeHtml(truncate(e, 240))}</div>`).join('')}
              ${c.consoleErrors.map((e) => `<div class="rt-warn"><strong>console.error:</strong> ${escapeHtml(truncate(e, 240))}</div>`).join('')}
            </div>`
          : '';

      const shotHtml = c.screenshot
        ? `<div class="shot-wrap">
             <img src="${escapeHtml(c.screenshot)}" alt="${escapeHtml(c.id)}" loading="lazy" class="shot-img" data-lightbox="${escapeHtml(c.screenshot)}" data-caption="${escapeHtml(`${c.target} · ${c.page} · ${c.viewport.label} · ${c.mode}`)}" />
             <div class="shot-hint">Click image to inspect full size</div>
           </div>`
        : `<div class="shot-wrap shot-empty">No screenshot captured (shots=${escapeHtml(config.shots)})</div>`;

      return `
      <article class="case-card sev-border-${sevLevel}"
        data-target="${escapeHtml(c.target)}"
        data-sev="${sevLevel}"
        data-kinds="${escapeHtml(kinds)}"
        ${c.state ? `data-state="${escapeHtml(c.state)}"` : ''}
        data-search="${escapeHtml(`${c.id} ${c.target} ${c.page} ${c.path} ${c.viewport.label} ${c.mode}${c.state ? ` ${c.state}` : ''} ${kinds}`.toLowerCase())}">
        <header class="case-head">
          <div class="case-title">
            <span class="badge target-${escapeHtml(c.target)}">${escapeHtml(c.target)}</span>
            <strong>${escapeHtml(c.page)}</strong>
            <code class="path-tag">${escapeHtml(c.path)}</code>
          </div>
          <div class="case-meta">
            <span class="meta-pill">${escapeHtml(c.viewport.label)}</span>
            <span class="meta-pill mode-${escapeHtml(c.mode)}">${escapeHtml(c.mode)}</span>
            ${c.state ? `<span class="meta-pill state-pill" title="interaction state">state: ${escapeHtml(c.state)}</span>` : ''}
            <span class="meta-pill">${c.durationMs}ms</span>
            <span class="cnt cnt-err">err ${errCount}</span>
            <span class="cnt cnt-warn">warn ${warnCount}</span>
            <span class="cnt cnt-info">info ${infoCount}</span>
            ${c.pageErrors.length ? `<span class="cnt cnt-err">pageErr ${c.pageErrors.length}</span>` : ''}
          </div>
        </header>
        <div class="case-body">
          ${shotHtml}
          <div class="issues-pane">
            ${runtimeHtml}
            ${sortedIssues.length ? `<ul class="iss-list">${issuesHtml}</ul>` : '<div class="clean-note">No geometry issues reported for this case.</div>'}
            ${truncatedNote}
          </div>
        </div>
      </article>`;
    })
    .join('\n');

  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>UI Visual &amp; Layout Audit Review</title>
  <style>
    :root {
      --bg: #0c0e13;
      --surface: #141821;
      --surface-2: #1b2130;
      --border: #283146;
      --text: #e6ebf5;
      --muted: #93a1bc;
      --err: #ff5d6c;
      --err-bg: rgba(255, 93, 108, 0.14);
      --warn: #f5b942;
      --warn-bg: rgba(245, 185, 66, 0.14);
      --info: #4ecbff;
      --info-bg: rgba(78, 203, 255, 0.12);
      --ok: #3ad29f;
      --accent: #7c8cff;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Inter", "PingFang SC", sans-serif;
      background: var(--bg);
      color: var(--text);
      line-height: 1.45;
    }
    .wrap { max-width: 1680px; margin: 0 auto; padding: 20px 24px 56px; }
    h1 { margin: 0 0 6px; font-size: 22px; font-weight: 650; letter-spacing: -0.01em; }
    .sub { color: var(--muted); font-size: 13px; margin-bottom: 18px; }
    .kpis {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
      gap: 12px;
      margin-bottom: 18px;
    }
    .kpi {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 12px 14px;
    }
    .kpi-label { font-size: 12px; color: var(--muted); }
    .kpi-val { font-size: 24px; font-weight: 700; margin-top: 2px; font-variant-numeric: tabular-nums; }
    .kpi-err .kpi-val { color: var(--err); }
    .kpi-warn .kpi-val { color: var(--warn); }
    .kpi-ok .kpi-val { color: var(--ok); }
    .toolbar {
      position: sticky;
      top: 0;
      z-index: 20;
      background: rgba(12, 14, 19, 0.92);
      backdrop-filter: blur(8px);
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 12px 14px;
      margin-bottom: 18px;
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .toolbar-row { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
    .btn, .chip {
      appearance: none;
      border: 1px solid var(--border);
      background: var(--surface);
      color: var(--text);
      border-radius: 7px;
      padding: 5px 10px;
      font-size: 12px;
      cursor: pointer;
    }
    .btn:hover, .chip:hover { border-color: var(--accent); }
    .btn.active, .chip.active { background: var(--accent); border-color: var(--accent); color: #0a0c12; font-weight: 600; }
    .chip span { opacity: 0.75; margin-left: 4px; font-variant-numeric: tabular-nums; }
    .search {
      flex: 1;
      min-width: 220px;
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 7px;
      color: var(--text);
      padding: 6px 10px;
      font-size: 13px;
    }
    .visible-count { color: var(--muted); font-size: 12px; margin-left: auto; }
    .cards { display: flex; flex-direction: column; gap: 16px; }
    .case-card {
      background: var(--surface);
      border: 1px solid var(--border);
      border-left-width: 4px;
      border-radius: 10px;
      overflow: hidden;
    }
    .sev-border-err { border-left-color: var(--err); }
    .sev-border-warn { border-left-color: var(--warn); }
    .sev-border-info { border-left-color: var(--info); }
    .case-head {
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      align-items: center;
      gap: 10px;
      padding: 12px 16px;
      background: var(--surface-2);
      border-bottom: 1px solid var(--border);
    }
    .case-title { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; font-size: 14px; }
    .case-meta { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; font-size: 12px; }
    .badge {
      padding: 2px 7px;
      border-radius: 5px;
      font-size: 11px;
      font-weight: 700;
      text-transform: uppercase;
    }
    .target-web { background: rgba(124, 140, 255, 0.2); color: #b5c0ff; }
    .target-desktop { background: rgba(58, 210, 159, 0.2); color: #8ff0cc; }
    .target-live { background: rgba(245, 185, 66, 0.2); color: #ffd98a; }
    .path-tag { color: var(--muted); font-size: 12px; background: rgba(255,255,255,0.04); padding: 2px 6px; border-radius: 4px; }
    .meta-pill { padding: 2px 7px; border-radius: 5px; background: rgba(255,255,255,0.06); color: var(--muted); }
    .state-pill { background: rgba(124, 140, 255, 0.18); color: #b5c0ff; }
    .cnt { padding: 2px 7px; border-radius: 5px; font-weight: 600; font-variant-numeric: tabular-nums; }
    .cnt-err { background: var(--err-bg); color: var(--err); }
    .cnt-warn { background: var(--warn-bg); color: var(--warn); }
    .cnt-info { background: var(--info-bg); color: var(--info); }
    .case-body {
      display: grid;
      grid-template-columns: minmax(340px, 1.25fr) minmax(320px, 1fr);
      gap: 16px;
      padding: 14px 16px;
      align-items: start;
    }
    @media (max-width: 980px) {
      .case-body { grid-template-columns: 1fr; }
    }
    .shot-wrap {
      background: #07080c;
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 8px;
      text-align: center;
    }
    .shot-img {
      max-width: 100%;
      max-height: 540px;
      object-fit: contain;
      border-radius: 4px;
      cursor: zoom-in;
      display: block;
      margin: 0 auto;
    }
    .shot-hint { font-size: 11px; color: var(--muted); margin-top: 6px; }
    .shot-empty { color: var(--muted); padding: 36px 16px; font-size: 13px; }
    .issues-pane { max-height: 560px; overflow-y: auto; padding-right: 4px; }
    .iss-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 8px; }
    .iss-row {
      background: var(--surface-2);
      border: 1px solid var(--border);
      border-left-width: 3px;
      border-radius: 7px;
      padding: 8px 10px;
      font-size: 12px;
    }
    .iss-err { border-left-color: var(--err); }
    .iss-warn { border-left-color: var(--warn); }
    .iss-info { border-left-color: var(--info); }
    .iss-head { display: flex; align-items: center; gap: 8px; margin-bottom: 4px; flex-wrap: wrap; }
    .sev-pill { font-size: 10px; font-weight: 700; padding: 1px 6px; border-radius: 4px; }
    .sev-err { background: var(--err-bg); color: var(--err); }
    .sev-warn { background: var(--warn-bg); color: var(--warn); }
    .sev-info { background: var(--info-bg); color: var(--info); }
    .iss-kind { font-weight: 600; color: var(--text); }
    .iss-rect { margin-left: auto; color: var(--muted); font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11px; }
    .iss-target { color: #b7c5e3; font-size: 11px; word-break: break-all; margin-bottom: 3px; }
    .iss-text { color: var(--muted); font-style: italic; margin-bottom: 3px; }
    .iss-detail { color: var(--text); }
    .runtime-box {
      background: var(--err-bg);
      border: 1px solid rgba(255, 93, 108, 0.35);
      border-radius: 7px;
      padding: 8px 10px;
      margin-bottom: 10px;
      font-size: 12px;
      word-break: break-word;
    }
    .rt-err { color: #ffb3ba; margin-bottom: 4px; }
    .rt-warn { color: #ffd98a; }
    .clean-note, .more-note, .empty-gallery { color: var(--muted); font-size: 13px; padding: 10px 0; }
    .lightbox {
      position: fixed;
      inset: 0;
      z-index: 100;
      background: rgba(5, 7, 11, 0.92);
      display: none;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      padding: 20px;
      cursor: zoom-out;
    }
    .lightbox.open { display: flex; }
    .lightbox img { max-width: 96vw; max-height: 88vh; border: 1px solid var(--border); border-radius: 6px; }
    .lightbox-cap { color: var(--muted); margin-top: 10px; font-size: 13px; }
  </style>
</head>
<body>
  <div class="wrap">
    <h1>UI Visual &amp; Layout Audit Gallery</h1>
    <div class="sub">Generated ${escapeHtml(generatedAt)} · Chromium ${escapeHtml(chromium)} · Target: ${escapeHtml(config.url ? `live (${config.url})` : config.target)} · Modes: ${escapeHtml(config.modes.join(', '))}</div>

    <section class="kpis">
      <div class="kpi"><div class="kpi-label">Cases Scanned</div><div class="kpi-val">${totals.cases}</div></div>
      <div class="kpi kpi-ok"><div class="kpi-label">Clean Cases</div><div class="kpi-val">${totals.casesClean}</div></div>
      <div class="kpi kpi-err"><div class="kpi-label">Errors</div><div class="kpi-val">${totals.err}</div></div>
      <div class="kpi kpi-warn"><div class="kpi-label">Warnings</div><div class="kpi-val">${totals.warn}</div></div>
      <div class="kpi"><div class="kpi-label">Info</div><div class="kpi-val">${totals.info}</div></div>
      <div class="kpi kpi-err"><div class="kpi-label">Page Errors</div><div class="kpi-val">${totals.pageErrors}</div></div>
      <div class="kpi"><div class="kpi-label">Screenshots</div><div class="kpi-val">${totals.shotsSaved}</div></div>
    </section>

    <section class="toolbar">
      <div class="toolbar-row">
        <button class="btn active" data-filter-sev="all">All Flagged</button>
        <button class="btn" data-filter-sev="err">Errors Only</button>
        <button class="btn" data-filter-sev="warn">Warnings+</button>
        <button class="btn active" data-filter-target="all">All Targets</button>
        <button class="btn" data-filter-target="web">Web</button>
        <button class="btn" data-filter-target="desktop">Desktop</button>
        <input id="q" class="search" type="search" placeholder="Filter by page, viewport, mode, kind..." />
        <span id="visibleCount" class="visible-count"></span>
      </div>
      ${allKinds.length ? `<div class="toolbar-row" id="kindBar">${kindChipsHtml}</div>` : ''}
    </section>

    <section class="cards" id="cards">
      ${cardsHtml || '<div class="empty-gallery">No flagged cases or screenshots to review — every scanned case passed cleanly!</div>'}
    </section>
  </div>

  <div class="lightbox" id="lightbox" role="dialog" aria-modal="true">
    <img id="lbImg" src="" alt="" />
    <div class="lightbox-cap" id="lbCap"></div>
  </div>

  <script>
    (function () {
      const cards = Array.from(document.querySelectorAll('.case-card'));
      const countEl = document.getElementById('visibleCount');
      const searchEl = document.getElementById('q');
      let sevFilter = 'all';
      let targetFilter = 'all';
      let kindFilter = null;

      function apply() {
        const q = (searchEl.value || '').trim().toLowerCase();
        let shown = 0;
        for (const card of cards) {
          const sev = card.dataset.sev;
          const target = card.dataset.target;
          const kinds = (card.dataset.kinds || '').split(',').filter(Boolean);
          const hay = card.dataset.search || '';
          const matchSev =
            sevFilter === 'all' ||
            (sevFilter === 'err' && sev === 'err') ||
            (sevFilter === 'warn' && (sev === 'err' || sev === 'warn'));
          const matchTarget = targetFilter === 'all' || target === targetFilter;
          const matchKind = !kindFilter || kinds.includes(kindFilter);
          const matchQuery = !q || hay.includes(q);
          const visible = matchSev && matchTarget && matchKind && matchQuery;
          card.style.display = visible ? '' : 'none';
          if (visible) shown += 1;
        }
        countEl.textContent = shown + ' / ' + cards.length + ' shown';
      }

      document.querySelectorAll('[data-filter-sev]').forEach((btn) => {
        btn.addEventListener('click', () => {
          document.querySelectorAll('[data-filter-sev]').forEach((b) => b.classList.remove('active'));
          btn.classList.add('active');
          sevFilter = btn.dataset.filterSev;
          apply();
        });
      });

      document.querySelectorAll('[data-filter-target]').forEach((btn) => {
        btn.addEventListener('click', () => {
          document.querySelectorAll('[data-filter-target]').forEach((b) => b.classList.remove('active'));
          btn.classList.add('active');
          targetFilter = btn.dataset.filterTarget;
          apply();
        });
      });

      document.querySelectorAll('[data-kind]').forEach((chip) => {
        chip.addEventListener('click', () => {
          const k = chip.dataset.kind;
          if (kindFilter === k) {
            kindFilter = null;
            chip.classList.remove('active');
          } else {
            document.querySelectorAll('[data-kind]').forEach((c) => c.classList.remove('active'));
            kindFilter = k;
            chip.classList.add('active');
          }
          apply();
        });
      });

      searchEl.addEventListener('input', apply);
      apply();

      const lb = document.getElementById('lightbox');
      const lbImg = document.getElementById('lbImg');
      const lbCap = document.getElementById('lbCap');
      document.querySelectorAll('[data-lightbox]').forEach((img) => {
        img.addEventListener('click', () => {
          lbImg.src = img.dataset.lightbox;
          lbCap.textContent = img.dataset.caption || '';
          lb.classList.add('open');
        });
      });
      lb.addEventListener('click', () => lb.classList.remove('open'));
      document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') lb.classList.remove('open');
      });
    })();
  </script>
</body>
</html>
`;
}

// ── 工具函数 ─────────────────────────────────────────────────────────────────

function sanitizeFilename(value) {
  return String(value).replace(/[^a-zA-Z0-9._-]+/g, '-');
}

function truncate(str, max) {
  const s = String(str ?? '');
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

// ── 主入口 ───────────────────────────────────────────────────────────────────

async function main() {
  const config = parseCli(process.argv.slice(2));
  if (config.help) {
    printHelp();
    return;
  }

  const cases = buildCases(config);
  if (!cases.length) {
    throw new Error('未匹配到任何审计用例（请检查 --target 与 --pages 过滤条件）');
  }
  const extendedKeys = new Set([
    ...EXTENDED_WEB_PAGES.map((p) => p.key),
    ...EXTENDED_DESKTOP_PAGES.map((p) => p.key),
  ]);
  const useExtended =
    config.extended ||
    (config.pageFilter != null && [...config.pageFilter].some((key) => extendedKeys.has(key)));

  const needsWeb = !config.url && cases.some((c) => c.target === 'web');
  const needsDesktop = !config.url && cases.some((c) => c.target === 'desktop');

  if (needsWeb && !existsSync(join(config.webDistDir, 'index.html'))) {
    throw new Error(`缺少 admin-web 构建产物：${config.webDistDir}（请先运行 npm --prefix apps/admin-web run build）`);
  }
  if (needsDesktop && !existsSync(join(config.desktopDistDir, 'index.html'))) {
    throw new Error(
      `缺少 executor-desktop 渲染层构建产物：${config.desktopDistDir}（请先运行 npm --prefix apps/executor-desktop run build:renderer）`,
    );
  }

  mkdirSync(config.outDir, { recursive: true });
  if (config.shots !== 'none') {
    mkdirSync(join(config.outDir, 'shots'), { recursive: true });
  }

  const shared = {
    desktopBridge: needsDesktop ? buildDesktopMockBridge() : null,
    desktopInitSrc: needsDesktop ? createDesktopInitFn().toString() : null,
    // 特性探测：probe.mjs 由另一个 agent 并行改造，尚未合并 scrollSweep 时不要传该键，
    // 避免探针拿到未知选项后行为漂移或抛错。
    scrollSweepSupported: config.scrollSweep ? probeSupportsScrollSweep() : false,
  };
  if (config.scrollSweep && !shared.scrollSweepSupported) {
    process.stderr.write(
      '[ui-audit] 当前 probe.mjs 未实现 scrollSweep，已跳过该能力（其余用例照常执行）\n',
    );
  }

  const { chromium } = createRequire(join(ROOT, 'apps/admin-web/package.json'))('@playwright/test');
  const browser = await chromium.launch();

  process.stdout.write(
  `[ui-audit] starting ${cases.length} cases (concurrency=${config.concurrency}, shots=${config.shots}, modes=${config.modes.join(',')}, locale=${config.locale}, data=${config.dataMode}, pseudo=${config.pseudo ? 'on' : 'off'}, interactions=${config.interactions ? 'on' : 'off'}, extended=${useExtended ? 'on' : 'off'})\n`,
  // 单页伪本地化夹具的生效证据写在 case.pseudo（expanded nodes / expansion ratio）
  );

  let results;
  try {
    results = await runPool(cases, config.concurrency, (item) =>
      runSingleCase(browser, item, config, shared),
    );
  } finally {
    await browser.close();
  }

  const report = aggregateReport(results, {
    chromium: browser.version(),
    config: {
      target: config.target,
      pages: config.pageFilter ? [...config.pageFilter] : null,
      webSizes: config.webSizesParsed.map((s) => s.label),
      desktopSizes: config.desktopSizesParsed.map((s) => s.label),
      modes: config.modes,
      shots: config.shots,
      grid: config.grid,
      showInfo: config.showInfo,
      url: config.url,
      failOn: config.failOn,
      concurrency: config.concurrency,
      locale: config.locale,
      dataMode: config.dataMode,
      pseudo: config.pseudo,
      interactions: config.interactions,
      extended: useExtended,
      scrollSweep: config.scrollSweep && shared.scrollSweepSupported,
    },
    builds: {
      webDist: needsWeb ? config.webDistDir : null,
      desktopDist: needsDesktop ? config.desktopDistDir : null,
    },
  });

  const reportPath = join(config.outDir, 'audit-report.json');
  const summaryPath = join(config.outDir, 'audit-summary.md');
  const reviewPath = join(config.outDir, 'review.html');

  writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  writeFileSync(summaryPath, renderSummaryMarkdown(report), 'utf8');
  writeFileSync(reviewPath, renderReviewHtml(report), 'utf8');

  const { totals } = report;
  process.stdout.write(
    [
      '',
      `[ui-audit] done: ${totals.cases} cases (${totals.casesClean} clean, ${totals.casesWithErr} w/ err, ${totals.casesWithWarn} w/ warn, ${totals.casesWithPageErrors} w/ pageErr)`,
      `[ui-audit] totals: err=${totals.err} warn=${totals.warn} info=${totals.info} shots=${totals.shotsSaved}`,
      `[ui-audit] artifacts:`,
      `  - ${reportPath}`,
      `  - ${summaryPath}`,
      `  - ${reviewPath}`,
      '',
    ].join('\n'),
  );

  if (config.failOn === 'err' && (totals.err > 0 || totals.pageErrors > 0)) {
    process.exitCode = 1;
  } else if (config.failOn === 'warn' && (totals.err > 0 || totals.warn > 0 || totals.pageErrors > 0)) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  process.stderr.write(`[ui-audit] fatal: ${err?.stack || err?.message || String(err)}\n`);
  process.exit(1);
});
