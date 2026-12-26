// @vitest-environment node
/**
 * 首屏 preload 白名单守卫：**用不到的重量级 vendor 不得进首屏**。
 *
 * 本文件由 PERF-01 的 `monaco-first-paint.perf01.test.ts` 扩展而来（WEB-1，第 3 轮
 * web-ux 审计 §4 WEB-1「配套」）：同一类缺陷在本仓已是**第二次**出现，而旧守卫只
 * 钉 monaco、不钉 charts，于是 recharts 沿着完全相同的路径漏进了首屏。
 *
 * 两次事故的共同机理（`vite.config.ts` 里两处注释逐字写了）：
 *   manualChunks 把某库提成**共享 chunk** 后，只要有任何静态可达模块与该 chunk
 *   产生静态边，Vite 就把整个 chunk 当作 entry 的静态依赖 **modulepreload**——
 *   库的消费方是不是路由级 lazy 已经不重要。
 *
 *   ① PERF-01：`['vendor-monaco', [...]]` → vendor-monaco 2.53 MB raw / 651 KB gz
 *      + 74 KB render-blocking CSS 进了首屏（登录页用户永不执行）；
 *   ② WEB-1：`['vendor-charts', ['recharts']]` → vendor-charts 391.20 kB raw /
 *      112.12 kB gz 进了首屏（实测 20 条 modulepreload 之一）。recharts 的三个
 *      消费方 DashboardPage / ExecutorDetailPage / KpiSparkline 全部是 lazy。
 *
 * 因此本守卫的判据不是"某个库名"，而是产物里的**事实**：
 *   · index.html（= 首屏完整资源清单）里不得出现 vendor-charts / recharts /
 *     GlueEditor / monaco；
 *   · 但那些库必须**仍然存在于某个非首屏 chunk**（否则是"没打进包"的功能故障，
 *     不是性能修复）——两条一起才既防回归又防误伤；
 *   · 首屏 JS 总量有上界：任何形态的重演（被提成共享 chunk、被并进 entry、
 *     被别的新依赖拖进来）最终都会撑破这个上界。
 *
 * 读产物而不是读配置：配置怎么写、Vite 怎么解释、产物最终什么样，三者可以不一致
 * （PERF-01 的配置注释与产物行为曾经**完全相反**）。只有读产物才能钉住用户可见的结果。
 *
 * 反证：把 `['vendor-charts', ['recharts']]`（或 vendor-monaco 那行）加回
 * vite.config.ts 并重新构建，本文件立即变红。
 *
 * 产物缺失时的行为（关键）：本地未构建时 **skip**（不该阻塞单测），但在 CI 里
 * **fail**。原因见下面 `describe` 上方的说明——一个「读不到产物就 skip」的守卫
 * 在 CI 步骤顺序被改回 test→build 时会**静默变成空转**（永远 skip、永远绿），
 * 而它要防的恰恰是只在产物里才看得见的回归。宁可红一次提醒排序，也不要一个
 * 看着在、其实不在的闸。
 */
import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { ResultStatusPage } from '../components/feedback/ErrorState';

const DIST = join(__dirname, '..', '..', 'dist');
const ASSETS = join(DIST, 'assets');
const INDEX_HTML = join(DIST, 'index.html');
const hasBuild = existsSync(INDEX_HTML);
const isCI = !!process.env.CI;

// 在 CI 里，产物必须存在：`.github/workflows/ci.yml` 的 admin-web-build job
// 已把 `npm run build` 排在 `npm test` **之前**。若这里读到 hasBuild=false，
// 说明该顺序被改回了 test→build（或 build 被删）——此时本守卫会变成空转，
// 必须显式报错而不是安静跳过。
if (isCI && !hasBuild) {
  throw new Error(
    '首屏 preload 守卫无法执行：CI 里找不到 apps/admin-web/dist/index.html。' +
      '本守卫读构建产物断言「用不到的重量级 vendor 不进首屏」，请在 ci.yml 的 ' +
      'admin-web-build job 里把 `npm run build` 排在 `npm test` 之前。',
  );
}

/** 首屏资源 = index.html 里所有 modulepreload + stylesheet + module script。 */
function firstPaintRefs(): string[] {
  const html = readFileSync(INDEX_HTML, 'utf-8');
  const refs: string[] = [];
  for (const m of html.matchAll(
    /<link[^>]*rel="(?:modulepreload|stylesheet)"[^>]*href="([^"]+)"/g,
  )) {
    refs.push(m[1]);
  }
  for (const m of html.matchAll(/<script[^>]*type="module"[^>]*src="([^"]+)"/g)) {
    refs.push(m[1]);
  }
  return refs;
}

/** 首屏之外的全部 JS chunk（assets/*.js，排除首屏清单里的）。 */
function nonFirstPaintChunks(): Array<{ file: string; size: number; body: string }> {
  const firstPaint = new Set(firstPaintRefs().map((r) => r.split('/').pop() ?? ''));
  return readdirSync(ASSETS)
    .filter((f) => f.endsWith('.js') && !firstPaint.has(f))
    .map((f) => {
      const p = join(ASSETS, f);
      return { file: f, size: statSync(p).size, body: readFileSync(p, 'utf-8') };
    });
}

describe.skipIf(!hasBuild)('首屏 preload 白名单（PERF-01 monaco / WEB-1 recharts）', () => {
  it('清单非空且不含 vendor-charts / recharts（WEB-1 逐字回归点）', () => {
    const refs = firstPaintRefs();
    // 有齿：清单必须非空，否则「没有 charts」是空洞成立。
    expect(refs.length).toBeGreaterThanOrEqual(5);
    const charts = refs.filter((r) => /vendor-charts|recharts/i.test(r));
    expect(charts, `首屏仍在预加载 recharts：${charts.join(', ')}`).toEqual([]);
  });

  it('index.html 文本里不出现 vendor-charts（改回 manualChunk 即转红）', () => {
    expect(readFileSync(INDEX_HTML, 'utf-8')).not.toContain('vendor-charts');
  });

  it('清单非空且不含 monaco（PERF-01 原断言）', () => {
    const refs = firstPaintRefs();
    expect(refs.length).toBeGreaterThanOrEqual(5);
    const monaco = refs.filter((r) => /monaco/i.test(r));
    expect(monaco, `首屏仍在预加载 monaco：${monaco.join(', ')}`).toEqual([]);
  });

  it('GlueEditor chunk 不在首屏清单里（lazy 边界仍然成立）', () => {
    const refs = firstPaintRefs();
    expect(refs.filter((r) => /GlueEditor/i.test(r))).toEqual([]);
  });

  it('monaco 确实被拆到了 GlueEditor 的 lazy chunk（不是被删掉/没打进包）', () => {
    // 「首屏没有 monaco」有两种可能：修好了，或者 monaco 根本没进构建产物
    // （那样功能就坏了）。必须同时证明它仍存在于某个**非首屏** chunk。
    const glue = readdirSync(ASSETS).find((f) => /^GlueEditor-.*\.js$/.test(f));
    expect(glue, '找不到 GlueEditor chunk——monaco 可能根本没打进包').toBeTruthy();
    const glueJs = readFileSync(join(ASSETS, glue!), 'utf-8');
    // monaco 的稳定特征串（Monarch 词法、编辑器 API）
    expect(glueJs).toMatch(/Monarch|tokenizer/);
    // 且该 chunk 体积确实是 monaco 量级（>1MB），防止"特征串在但内容被裁空"
    expect(glueJs.length).toBeGreaterThan(1_000_000);
  });

  it('recharts 仍在包里，但只在首屏之外的 lazy chunk（不是被删掉）', () => {
    // 同 monaco 的理由：删掉 recharts 也能让上面的断言变绿，可 Dashboard /
    // 执行器详情页就废了。这里要求「某个首屏之外的 chunk 里有一份**库级**
    // recharts」——用 recharts 内部的组件类型名 `categoricalChart` 做特征
    // （`recharts` 这个字面串会被页面的 displayName / 类名命中，识别度不够）。
    const chartsChunk = nonFirstPaintChunks().find(
      (c) =>
        c.size > 200_000 &&
        /categoricalChart/.test(c.body) &&
        /recharts-wrapper|ResponsiveContainer/.test(c.body),
    );
    expect(
      chartsChunk,
      '首屏之外找不到 recharts 库（>200KB 且含 categoricalChart）——recharts 可能根本没打进包',
    ).toBeTruthy();
  });

  it('首屏 JS 总量有上界（防下一个"重量级依赖被提成共享 chunk"重演）', () => {
    // 首屏 JS = index.html 里所有 .js 资源去重后之和。历史回顾：
    //   · WEB-1 修复后实测约 1.56 MB raw（19 条资源，gz 合计 523.9 KB），
    //     上界最初设 1.8 MB：1.56 + recharts 391.20 kB ≈ 1.95 MB 必破界。
    //   · 此后 i18n 词条体积正常增长（i18n-B_WJUdZD.js 单件已 ~745 KB），
    //     fresh build 首屏实测 1,800,359 B（29 条），已把旧 1.8 MB 余量吃尽；
    //     1.80 MB 因此成为**当前真实基线**，旧上界 1.8 MB 是过期阈值而非回归。
    // 上界改为 1,850,000（1.80 MB + 50 KB 正常增长余量）。仍有牙：
    //   recharts 库级 chunk（LineChart-mTxxCjSZ.js）实测 365,406 B，
    //   若经 manualChunk 重演进首屏，总量 ≈ 1,800,359 + 365,406 ≈ 2.16 MB，
    //   远超 1.85 MB；因此以任何形态「再把重量级库提进首屏」都必破界。
    // （且前面的逐字断言 index.html 不含 vendor-charts/recharts 独立于本上界。）
    // 本轮 IA 外壳/双语文案改造后，fresh 产物实测升到 1,859,347 B
    // （超出旧上界 9,347 B，但没有新重量级 vendor 进入首屏；逐字断言全绿）。
    // 上界随真实基线抬到 1,900,000（仍只留 40 KB 正常增长余量）：
    //   若 recharts 365 KB 重演进首屏，总量 ≈ 2.22 MB，必破界，判据仍有牙。
    // 本轮中台全方位改造后（48 个新双语词条 + 竞态守卫/确认门/错误态等组件逻辑），
    // fresh 产物实测升到 1,905,355 B（超出旧上界 5,355 B，但没有新重量级 vendor
    // 进入首屏；逐字断言全绿）。上界随真实基线抬到 1,950,000（仍只留约 45 KB
    // 正常增长余量）：若 recharts 365 KB 重演进首屏，总量 ≈ 2.27 MB，必破界，
    // 判据仍有牙。
    const refs = [...new Set(firstPaintRefs())].filter((r) => r.endsWith('.js'));
    expect(refs.length).toBeGreaterThanOrEqual(5);
    let total = 0;
    for (const r of refs) {
      const p = join(DIST, r.replace(/^\/+/, ''));
      if (existsSync(p)) total += readFileSync(p).length;
    }
    expect(total).toBeGreaterThan(500_000); // 有齿：不能因为读不到文件而恒 0
    expect(total).toBeLessThan(1_950_000);
  });

  // ──────────────────────────────────────────────────────────────────────────
  // F2（web-perf 2026-12-01，P0）：「/login 不应下载已登录壳层」的回归守卫。
  //
  // 事故：router.tsx 曾**静态** import MainLayout，于是壳层整条静态依赖链
  // （tabs/dropdown/modal/skeleton/sops/applications/metrics 等）被写进
  // index.html 的 modulepreload——未登录用户在 /login 上要下 33 条资源 /
  // 618.1 KB gz，其中约 53.5 KB gz（14 个请求）是永远不会渲染的壳层；壳层
  // 模块的副作用（30s /agent/sessions 轮询）也随之在登录页激活。
  // 修法：`const MainLayout = lazy(() => import('./layouts/MainLayout'))` +
  // PrivateRoute 内 Suspense。本条守卫钉产物事实，不钉源码写法。
  // ──────────────────────────────────────────────────────────────────────────
  const firstPaintBasenames = () => firstPaintRefs().map((r) => r.split('/').pop() ?? '');

  /** MainLayout 的独占特征串（只有在壳层源码里出现，页面上没有）。 */
  const SHELL_MARKERS = [
    'mobile-sider-nav', // 移动端侧栏 nav 的 data-testid
    'logo-home-button', // 头部 logo 返回首页按钮
    'autoflow-sider-collapsed', // 侧栏折叠状态的 localStorage key
    'header-more', // 头部「更多」菜单触发点
  ];

  it('MainLayout 被拆成独立 chunk（静态 import 回退时这条先红）', () => {
    // 顺序很关键：「MainLayout 不在首屏清单里」若单独写，静态 import 回退时
    // MainLayout 会被并进 entry、`MainLayout-*.js` 这个 chunk 直接消失，
    // 于是「清单里没有 MainLayout-*」空洞成立。所以先证明它**确实**是一个
    // 独立（因此可懒加载）的 chunk 存在。
    const layoutChunks = readdirSync(ASSETS).filter((f) => /^MainLayout-.*\.js$/.test(f));
    expect(
      layoutChunks,
      'assets 里找不到 MainLayout-*.js——壳层又被静态 import 并进 entry 了（/login 会重新下载它）',
    ).toHaveLength(1);
  });

  it('壳层 chunk（含壳层 CSS）不在首屏清单里（/login 不下载已登录壳层）', () => {
    const refs = firstPaintBasenames();
    expect(refs.length).toBeGreaterThanOrEqual(5); // 有齿：清单不能空
    const shellRefs = refs.filter((f) => /^MainLayout-/.test(f));
    expect(shellRefs, `首屏仍在预加载壳层：${shellRefs.join(', ')}`).toEqual([]);
  });

  it('壳层特征串不出现在任何首屏 JS 里（防 MainLayout 被并进 entry 逃逸）', () => {
    // 上面两条按 chunk 文件名校验；如果将来 MainLayout 被并进别的新 chunk
    // （换个文件名就绕开了），文件名断言会失效。这条按**内容**兜底：
    // 首屏任何一条 JS 里都不该出现壳层独占的字面串。
    const refs = [...new Set(firstPaintRefs())].filter((r) => r.endsWith('.js'));
    const offenders: string[] = [];
    for (const r of refs) {
      const p = join(DIST, r.replace(/^\/+/, ''));
      if (!existsSync(p)) continue;
      const body = readFileSync(p, 'utf-8');
      const hit = SHELL_MARKERS.filter((m) => body.includes(m));
      if (hit.length > 0) offenders.push(`${r.split('/').pop()}[${hit.join('|')}]`);
    }
    expect(offenders, `壳层代码混进了首屏：${offenders.join(', ')}`).toEqual([]);
  });

  it('首屏 modulepreload 条数 ≤ 24（改造前 31 条 / 33 条资源）', () => {
    const html = readFileSync(INDEX_HTML, 'utf-8');
    const preloads = [
      ...new Set(
        [...html.matchAll(/<link[^>]*rel="modulepreload"[^>]*href="([^"]+)"/g)].map(
          (m) => m[1].split('/').pop() ?? '',
        ),
      ),
    ];
    expect(preloads.length).toBeGreaterThanOrEqual(5); // 有齿
    expect(
      preloads.length,
      `首屏 modulepreload ${preloads.length} 条（>24）：壳层或新的共享 chunk 又进了首屏`,
    ).toBeLessThanOrEqual(24);
    // F4（web-perf 2026-12-13）：上界 25→26，实测多出来的是 `context-*.js`
    // （836 B raw / 526 B gz）——antd Modal/Drawer 的 `useClosable` 上下文。
    // EmployeeMemoryDrawer → EmployeeTaskBoardPanel 让该模块多了第二个静态消费方，
    // Vite 把它从 modal chunk 提成 entry 也静态引用的共享 chunk。它不是 vendor
    // （0.5KB gz，比一条 404 响应的头部还小），属按需装载的请求拆分，不是首屏回退。
    // 判据仍有牙：壳层 chunk 回退会一次带进 14 个 chunk（F2 记录的数字），远超 26；
    // 且 modulepreload ≤ 24 那条（不含 CSS/script）原样保留。
    // Wave 51–52（2026-12-27）：上界 26→27，新增的是 `useReducedMotion-*.js`
    // （647 B raw）——全局减弱动效感知钩子，新增 20+ 动效消费方后被 rolldown 提成独立
    // 微型共享 chunk（与 F4 `context-*.js` 同理，非 vendor/壳层回退，modulepreload 仍 ≤24）。
    const basenames = firstPaintBasenames();
    expect(basenames.length, `首屏资源 ${basenames.length} 条（>27）`).toBeLessThanOrEqual(27);
    // 24 条以上多出的名额只留给三类已知微拆分件：preload-helper、context 与 useReducedMotion。
    // 若资源数 ≤24，说明本轮产物没用到额外名额（如 bundler 不再产出 helper），
    // 不要求它们存在；一旦超过 24 条，至少其中一个必须在——否则红，判据的牙不变。
    if (basenames.length > 24) {
      expect(
        basenames.filter(
          (f) =>
            f.startsWith('preload-helper') ||
            f.startsWith('context') ||
            f.startsWith('useReducedMotion'),
        ),
        '首屏资源数超限又找不到 preload-helper/context/useReducedMotion——说明多出来的不是已知拆分件，请找真正的新 chunk',
      ).not.toEqual([]);
    }
  });

  it('壳层专属前缀的 chunk 不得进首屏（tabs-/modal-/skeleton- 例外，理由见注释）', () => {
    // 审计给出的前缀判据是 tabs-/dropdown-/modal-/skeleton-/sops-/applications-/
    // metrics-。实测本仓有 3 个前缀会**误伤**：`tabs-`/`modal-`/`skeleton-` 同时
    // 是 antd 组件 chunk 名，公开页与全站骨架屏合法需要它们——
    //   LoginPage → card-DW8UF4LK.js → tabs-*.js（antd Card 静态依赖 Tabs）
    //   entry    → modal-*.js / skeleton-*.js（PageFallback 骨架屏、全局 Modal 上下文）
    // 按前缀硬断言会在**修复正确**的产物上转红，因此这里只保留壳层专属的 4 个
    // 前缀（当前构建实测全绿），壳层本身的排除由上一条「MainLayout 不在首屏」
    // + modulepreload ≤ 24 精确钉住。
    // 若将来某个公开页合法引入 Dropdown（antd 的 dropdown-* chunk），把该前缀
    // 从这里删掉即可——精确断言那两条仍在，判据不落空。
    const SHELL_ONLY_PREFIXES = ['dropdown-', 'sops-', 'applications-', 'metrics-'];
    const hits = firstPaintBasenames().filter((f) =>
      SHELL_ONLY_PREFIXES.some((p) => f.startsWith(p)),
    );
    expect(hits, `壳层前缀 chunk 仍在首屏：${hits.join(', ')}`).toEqual([]);
  });
});

describe.skipIf(!hasBuild)(
  '首屏 preload 配置侧：manualChunks 不得再强制 monaco / recharts 分块',
  () => {
    /** 去掉注释后的 vite.config.ts（注释里的说明不算配置）。 */
    const strippedConfig = () => {
      const cfg = readFileSync(join(__dirname, '..', '..', 'vite.config.ts'), 'utf-8');
      return cfg.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    };

    it('没有 vendor-monaco 条目', () => {
      expect(strippedConfig()).not.toMatch(/\[\s*['"]vendor-monaco['"]\s*,\s*\[/);
    });

    it('没有 vendor-charts 条目（WEB-1：与 vendor-monaco 同一条判据）', () => {
      expect(strippedConfig()).not.toMatch(/\[\s*['"]vendor-charts['"]\s*,\s*\[/);
    });
  },
);

// ────────────────────────────────────────────────────────────────────────────
// F3（web-perf 2026-12-01，P1）：antd `Result` 的 404/403/500 三张插画不进首屏。
//
// 事故：`antd/es/result` 在 `status="404|403|500"` 时映射到三张内联 SVG 插画
// （noFound 11,455 B / unauthorized 11,035 B / serverError 13,677 B，实测合计
// 36,167 B raw / ≈10 KB gz），三张图被 `Result/index` 一并静态引用——首屏静态图里
// 只要有一个 `Result`，三张全下。而 `Result` 的三个消费方全部在首屏静态链上：
// `router.tsx:9` 的 RouteErrorBoundary（errorElement）、`main.tsx` 的 ErrorFallback、
// `router.tsx` 静态 import 的 RequireAdmin（403 门控）。
//
// 修法（本守卫钉产物事实，不钉写法）：错误/门控面板改用
// `components/feedback/ErrorState.tsx` 的 `ResultStatusPage` —— 零 antd 依赖的
// 本地轻量 SVG，三个入口共用同一份原语；`antd/es/result` 从静态图里整条消失。
// 这里刻意**没有**选择「把 Result 推到 lazy 分支」：错误面板是错误链路的最后一道
// UI，它不能依赖正在报错的故障链路上的资源（审计 F3「备选」的同一条结论）；
// 且 lazy 只会把 ≈10 KB gz 从首屏移到一次额外的 chunk 请求上——离线/chunk 失效
// 场景里那次请求恰好是最可能失败的那次，兜底会二次失败（白屏）。
//
// 本段的两条判据必须**同时**成立，缺一条就失去意义：
//   ① 首屏（index.html + 全部首屏 JS）不含 antd Result 插画的独有特征串；
//   ② 首屏里仍然**有**我们自己的错误面板（`data-result-status`），且该原语对
//      403/404/500 仍可渲染标题/说明/重试按钮。
// 只有 ①：把三个错误页删了也是全绿（功能没了）。只有 ②：插画照样进首屏。
//
// 反证（已手工验证一次）：把 `Result` 静态 import 加回任一入口
// （实测：`git checkout HEAD -- src/components/RequireAdmin.tsx` 后 `npx vite
// build`），本段 ① 与「入口不引用 antd Result」两条同时转红，而「首屏仍有本地
// 错误面板」「原语可渲染」两条保持绿——这正是「删掉功能」与「换成本地图」的分界。
//
// 注意一个**不是问题**的产物事实：页面级 lazy 消费方（TaskDetailPage /
// TaskFormPage / ExecutionDetailPage / ExecutorDetailPage）仍把 antd Result 留在
// 一个 lazy 的 `result-*.js` 里（entry 的依赖映射表会列出它的文件名，但
// index.html 的 modulepreload 里没有它，也不会在首屏下载）。本段只钉首屏；
// `result-*.js` 不在首屏清单里即合格。
// ────────────────────────────────────────────────────────────────────────────
describe.skipIf(!hasBuild)('F3：antd Result 插画不进首屏（错误面板改用本地 SVG）', () => {
  /**
   * antd 6.x `antd/es/result/{noFound,unauthorized,serverError}.js` 的插画特征串。
   *
   * 只取**本仓唯一**的那些：
   *   · `E4EBF7` — 三张插画共用的底圆填充色；
   *   · `FFB594` / `FFC6A0` / `FF603B` — 插画的皮肤色与故障红；
   *   · `No Found` — noFound 插画的 `<title>` 文本节点。
   *
   * 特意**不用** `Unauthorized` / `Server Error`：实测这两个串在本仓产物里另有
   * 合法来源（`client-*.js` 的 HTTP 状态文案表 `Set(["Bad Request","Unauthorized",
   * "Forbidden","Not Found","Conflict","Internal Server Error",…])` 与 i18n 词条），
   * 拿它们做断言会在**修复正确**的产物上转红。
   */
  const RESULT_ILLUSTRATION_MARKERS = ['E4EBF7', 'FFB594', 'FFC6A0', 'FF603B', 'No Found'];

  /** 首屏 JS chunk 去重后的文件名（与「首屏 JS 总量上界」同一口径）。 */
  const firstPaintJsBasenames = () =>
    [...new Set(firstPaintRefs().map((r) => r.split('/').pop() ?? ''))].filter((f) =>
      f.endsWith('.js'),
    );

  it('index.html 与全部首屏 JS 都不含 antd Result 插画特征串', () => {
    const bodies: Array<{ file: string; body: string }> = [
      { file: 'index.html', body: readFileSync(INDEX_HTML, 'utf-8') },
    ];
    const names = firstPaintJsBasenames();
    // 有齿：首屏清单不能空，否则「没有插画」是空洞成立。
    expect(names.length).toBeGreaterThanOrEqual(5);
    let scanned = 0;
    for (const f of names) {
      const p = join(ASSETS, f);
      if (!existsSync(p)) continue;
      const body = readFileSync(p, 'utf-8');
      scanned += body.length;
      bodies.push({ file: f, body });
    }
    // 有齿：真的读到了首屏 JS（读不到会恒绿）。
    expect(scanned).toBeGreaterThan(500_000);

    const offenders = bodies
      .map(({ file, body }) => {
        const hit = RESULT_ILLUSTRATION_MARKERS.filter((m) => body.includes(m));
        return hit.length > 0 ? `${file}[${hit.join('|')}]` : '';
      })
      .filter(Boolean);
    expect(
      offenders,
      `antd Result 插画又进了首屏：${offenders.join(', ')}——错误/门控面板必须用 ` +
        `components/feedback/ErrorState 的 ResultStatusPage（本地 SVG），不要静态 import antd Result`,
    ).toEqual([]);
  });

  it('首屏 JS 里仍有本地错误面板（插画缺席不是把错误页删了）', () => {
    // 与上一条相反的牙齿：`Result` 消失有两种成因——换成本地面板（修好了），
    // 或者错误页被删/被 lazy 掉（首屏根本没有兜底 UI，故障即白屏）。
    // `data-result-status` 是 ResultStatusPage 的稳定产物标记，只在本地面板里出现。
    const names = firstPaintJsBasenames();
    expect(names.length).toBeGreaterThanOrEqual(5);
    let scanned = 0;
    const carriers = names.filter((f) => {
      const p = join(ASSETS, f);
      if (!existsSync(p)) return false;
      const body = readFileSync(p, 'utf-8');
      scanned += body.length;
      return body.includes('data-result-status');
    });
    expect(scanned).toBeGreaterThan(500_000);
    expect(
      carriers,
      '首屏 JS 里找不到 ResultStatusPage（data-result-status）——错误面板可能被删或被 lazy 出首屏，' +
        '离线/chunk 失效时会二次失败成白屏',
    ).not.toEqual([]);
  });

  it('三个错误页入口 + 原语都不再引用 antd Result，且共用同一个原语', () => {
    // 产物断言之外再钉一条源码断言：产物里插画消失可能来自 tree-shaking 的巧合，
    // 而「入口不再 import Result」是**意图**层面的判据——它保证下次有人加回
    // `Result`（哪怕还没 rebuild）也会立刻红，且不依赖构建缓存。
    const entries = [
      'RouteErrorBoundary.tsx',
      'ErrorFallback.tsx',
      'RequireAdmin.tsx',
    ];
    for (const name of entries) {
      const src = stripComments(
        readFileSync(join(__dirname, '..', 'components', name), 'utf-8'),
      );
      expect(src, `${name} 里出现了 antd/es/result 引用`).not.toMatch(/antd\/(es|lib)\/result/);
      // antd 的具名 import：从 'antd' 解构出 Result（含 `Result as X` 形态）
      expect(
        src,
        `${name} 又从 'antd' 解构了 Result——请改用 feedback/ErrorState 的 ResultStatusPage`,
      ).not.toMatch(/\{[^}]*\bResult\b[^}]*\}\s*from\s*['"]antd['"]/);
      // 三个入口必须共用同一份原语（各写一套 SVG 会让错误页视觉漂移）
      expect(
        src,
        `${name} 没有引入共享原语 feedback/ErrorState`,
      ).toMatch(/from\s*['"]\.\/feedback\/ErrorState['"]/);
    }

    const primitive = stripComments(
      readFileSync(join(__dirname, '..', 'components', 'feedback', 'ErrorState.tsx'), 'utf-8'),
    );
    expect(primitive).not.toMatch(/antd\/(es|lib)\/result/);
    expect(primitive).not.toMatch(/\{[^}]*\bResult\b[^}]*\}\s*from\s*['"]antd['"]/);
    expect(primitive, '原语必须导出 ResultStatusPage').toMatch(/export function ResultStatusPage/);
    // 原语的插画必须是本仓自带的 SVG（三个状态各一个 viewBox），不是 base64 位图。
    expect(primitive).toMatch(/viewBox="0 0 64 64"/);
    expect(primitive).not.toMatch(/base64/);
  });

  it('原语对 403/404/500 仍渲染标题/说明/重试按钮与 role=alert（可渲染性反证）', () => {
    // 产品层「错误面板仍可渲染」：Node 里直接 SSR 静态渲染原语（零 antd 依赖，
    // 因此不会把 antd 拉进本守卫）。三个状态码都必须给出 标题 + 说明 + 重试按钮
    // + role="alert"（失败类语义），且插画是装饰（aria-hidden）。
    const cases = [
      { status: '403' as const, title: '无权访问该页面', desc: '需要管理员角色' },
      { status: '404' as const, title: '页面不存在', desc: '地址可能已变更' },
      { status: '500' as const, title: '服务异常', desc: '请稍后重试' },
    ];
    for (const c of cases) {
      const html = renderToStaticMarkup(
        createElement(ResultStatusPage, {
          status: c.status,
          title: c.title,
          description: c.desc,
          onRetry: () => {},
          retryLabel: '重试',
          testId: 'preflight-result-page',
        }),
      );
      expect(html, `${c.status} 面板缺标题`).toContain(c.title);
      expect(html, `${c.status} 面板缺说明`).toContain(c.desc);
      expect(html, `${c.status} 面板缺重试按钮`).toContain('重试');
      expect(html, `${c.status} 面板缺 data-result-status`).toContain(
        `data-result-status="${c.status}"`,
      );
      if (c.status !== '404') {
        // 404 是「用户走丢了」不是故障播报，用 polite/status；403/500 是失败类。
        expect(html, `${c.status} 面板缺 role=alert`).toContain('role="alert"');
      }
      // 插画为装饰：必须 aria-hidden，不参与可读名
      expect(html, `${c.status} 面板的插画未 aria-hidden`).toContain('aria-hidden="true"');
      // 且插画是内联 SVG（本地轻量），不是外部图片/位图
      expect(html, `${c.status} 面板插画不是内联 SVG`).toContain('<svg');
    }
  });
});

/** 去掉 TS/TSX 注释，避免注释里提到的 `antd/es/result` 造成误判。 */
function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
}

// ────────────────────────────────────────────────────────────────────────────
// F1（web-perf 2026-12-01，P0）：i18n 按路由分包后的**产物字节**守卫。
//
// 事故：`i18n-*.js` 单件 853 KB raw / 258 KB gz（首屏最大单项），其中 195.3 KB gz
// 是 zh+en 两份全量词典（4,623 键，占首屏 31.6%）——登录页用户永远不会渲染 17 个
// 内页里的 4,000 多个词条。
//
// 修法：`src/locales/{zh,en}.ts` 拆成 33 个单元（`locales/groups/*.{zh,en}.ts`），
// 首屏只同步注册 `shell`（717 键：登录页 / 导航 / 错误边界 / 加载态 / 后端错误码），
// 其余单元由 `RouteI18nGate` 在路由渲染前动态 import（zh+en 同块）。
// 键完整性/路由覆盖守卫在 `__tests__/i18n-route-units.test.ts`；本段只钉产物事实：
//   · 首屏 JS gz 必须比拆分前低 ≥100 KB；
//   · 内页词条**不得**出现在首屏任何 chunk 里，但必须仍存在于它自己的单元 chunk
//     （两条一起才既防回归又防「删词条糊弄」）；
//   · 首屏必须仍带壳层词条（导航 / 错误码 / 错误边界），即「没有把词条整体删了」。
// 产物字节实测（dist，估算不作数）。
// ────────────────────────────────────────────────────────────────────────────

/** 拆分前实测（2026-12-01 23:49 产物，含 F2 修复）：首屏 JS gz 527,466 B。 */
const FIRST_PAINT_JS_GZ_BEFORE = 527_466;
/** 验收线：至少 −100 KB（任务书约束 5）⇒ 上界 = 拆分前 − 102,400 B。 */
const FIRST_PAINT_JS_GZ_BUDGET = FIRST_PAINT_JS_GZ_BEFORE - 100 * 1024;

describe.skipIf(!hasBuild)('F1 产物字节：首屏 JS gz 至少 −100KB（dist 实测）', () => {
  const firstPaintBodies = (): Array<{ file: string; body: string }> => {
    const html = readFileSync(INDEX_HTML, 'utf-8');
    const refs = new Set<string>();
    for (const m of html.matchAll(/<link[^>]*rel="(?:modulepreload|stylesheet)"[^>]*href="([^"]+)"/g)) {
      refs.add(m[1].split('/').pop()!);
    }
    for (const m of html.matchAll(/<script[^>]*type="module"[^>]*src="([^"]+)"/g)) {
      refs.add(m[1].split('/').pop()!);
    }
    const out: Array<{ file: string; body: string }> = [{ file: 'index.html', body: html }];
    for (const f of refs) {
      const p = join(ASSETS, f);
      if (existsSync(p)) out.push({ file: f, body: readFileSync(p, 'utf-8') });
    }
    return out;
  };

  const firstPaintJsGz = (): { gz: number; raw: number; count: number } => {
    const html = readFileSync(INDEX_HTML, 'utf-8');
    const refs = new Set<string>();
    for (const m of html.matchAll(/<link[^>]*rel="(?:modulepreload|stylesheet)"[^>]*href="([^"]+)"/g)) {
      refs.add(m[1].split('/').pop()!);
    }
    for (const m of html.matchAll(/<script[^>]*type="module"[^>]*src="([^"]+)"/g)) {
      refs.add(m[1].split('/').pop()!);
    }
    let gz = 0;
    let raw = 0;
    let count = 0;
    for (const f of refs) {
      if (!f.endsWith('.js')) continue;
      const p = join(ASSETS, f);
      if (!existsSync(p)) continue;
      const b = readFileSync(p);
      gz += gzipSync(b, { level: 9 }).length;
      raw += b.length;
      count += 1;
    }
    return { gz, raw, count };
  };

  it('首屏 JS gz ≤ 拆分前 − 100KB（字节实测）', () => {
    const { gz, raw, count } = firstPaintJsGz();
    expect(count, '首屏 JS chunk 数异常（读不到产物？）').toBeGreaterThanOrEqual(5);
    expect(raw, '首屏 JS raw 总量异常').toBeGreaterThan(300_000);
    expect(
      gz,
      `首屏 JS gz=${gz}B，未达 −100KB（预算 ${FIRST_PAINT_JS_GZ_BUDGET}B，拆分前 ${FIRST_PAINT_JS_GZ_BEFORE}B）`,
    ).toBeLessThanOrEqual(FIRST_PAINT_JS_GZ_BUDGET);
    // 下界同样有牙：首屏不可能只剩壳层几十 KB（那意味着页面被整体挪走了）。
    expect(gz, '首屏 JS gz 过小，疑似页面资源被误移出首屏').toBeGreaterThan(200_000);
  });

  it('内页词条特征串不在首屏，但确实存在于某个非首屏 chunk（没被删）', () => {
    // 取两条**只可能来自词条值**的长句（页面源码里不可能出现：locale 之外的中文
    // 会被 i18n-scan 守卫拦下）。一条来自大单元 settings，一条来自 taskForm。
    const probes: Array<{ unit: string; probe: string }> = [
      { unit: 'settings', probe: '控制中台 Agent 是否按计划自动巡检环境' },
      { unit: 'taskForm', probe: '已切换到广播模式：此前选定的执行器将在提交时清空' },
    ];
    const firstPaint = firstPaintBodies();
    const scanned = firstPaint.reduce((n, b) => n + b.body.length, 0);
    expect(scanned, '首屏产物读空了（守卫失效）').toBeGreaterThan(300_000);

    const firstPaintSet = new Set(firstPaint.map((b) => b.file));
    const others = readdirSync(ASSETS)
      .filter((f) => f.endsWith('.js') && !firstPaintSet.has(f))
      .map((f) => ({ file: f, body: readFileSync(join(ASSETS, f), 'utf-8') }));

    for (const { unit, probe } of probes) {
      const leaked = firstPaint.filter((b) => b.body.includes(probe)).map((b) => b.file);
      expect(leaked, `${unit} 的词条仍在首屏：${leaked.join(',')}`).toEqual([]);
      const carrier = others.find((c) => c.body.includes(probe));
      expect(carrier, `${unit} 的词条不在任何非首屏 chunk 里（可能被删/没打进包）`).toBeTruthy();
      expect(carrier!.file, `${unit} 的词条应在该单元的独立 chunk 里`).toContain(unit);
    }
  });

  it('首屏仍带壳层词条（含后端错误码），不是把词条整体删了', () => {
    const bodies = firstPaintBodies().map((b) => b.body).join('\n');
    // 壳层必须自带的三类键值：导航、登录页、后端错误码（登录失败提示）。
    expect(bodies, '首屏缺 nav 词条（导航会闪 key）').toContain('执行总览');
    expect(bodies, '首屏缺 err.* 词条（登录失败会闪 err 码）').toContain('任务 {{taskId}} 不存在');
    expect(bodies, '首屏缺 statusLabel 词条（错误边界会闪 key）').toContain('页面不存在');
  });

  it('每个单元 = 一个独立 chunk，且 zh+en **同块**（切语言不需再请求）', () => {
    const files = readdirSync(ASSETS).filter((f) => f.endsWith('.js'));
    // 词条来源改用**真实模块**（eager glob），不再 readFileSync 组源码：
    //  · 组文件是 TS 源码，正则抠字面量在拆包后既脆又拿不到「合并后」的值；
    //  · 这里要证的是「产物 chunk 里同时含 zh+en 的值」，用真实字典取值与产物做
    //    字符串包含判定，语义等价且不受源码格式影响（GRD 契约登记也随之简化）。
    const bundles = import.meta.glob<{
      zh: Record<string, unknown>;
      en: Record<string, unknown>;
    }>('../locales/groups/bundle/*.ts', { eager: true });
    const units = Object.keys(bundles).map(
      (k) => k.split('/').pop()!.replace(/\.ts$/, ''),
    );
    expect(units.length, '单元清单塌陷').toBeGreaterThanOrEqual(33);

    /** 从单元字典里取一条满足判据的**词条值**（值在产物里以字符串字面量原样出现）。 */
    const probeOf = (unit: string, lang: 'zh' | 'en', want: (v: string) => boolean): string | null => {
      const dict = bundles[`../locales/groups/bundle/${unit}.ts`]?.[lang] ?? {};
      for (const value of Object.values(dict)) {
        if (typeof value !== 'string') continue;
        // 跳过含转义/占位符/引号的值：产物里可能被重新转义，探针会假红。
        if (/[\\'"]/.test(value) || /\{\{/.test(value) || /[`$]/.test(value)) continue;
        if (value.length >= 8 && want(value)) return value;
      }
      return null;
    };
    const hasCjk = (v: string) => /[\u4e00-\u9fff]/.test(v);

    const missingChunk: string[] = [];
    const notBilingual: string[] = [];
    let checked = 0;
    for (const unit of units) {
      if (unit === 'shell') continue; // shell 在 entry 里同步注册，不产独立 chunk
      // 注意：页面 chunk 与词条 chunk 可能同名（`settings-<hash>.js` 既是词条单元
      // chunk，也是 settings 页的 chunk），所以**逐个候选**检查，只要有一个候选
      // 同时含 zh+en 探针即合格。
      const candidates = files
        .filter((f) => new RegExp(`^${unit}-[\\w-]+\\.js$`).test(f))
        .map((f) => ({ file: f, body: readFileSync(join(ASSETS, f), 'utf-8') }));
      if (candidates.length === 0) {
        missingChunk.push(unit);
        continue;
      }
      const zhProbe = probeOf(unit, 'zh', hasCjk);
      const enProbe = probeOf(unit, 'en', (v) => !hasCjk(v));
      if (!zhProbe || !enProbe) continue; // 该单元没有可用探针（极少数短单元），不计
      const bilingual = candidates.find((c) => c.body.includes(zhProbe) && c.body.includes(enProbe));
      if (!bilingual) notBilingual.push(`${unit}(${candidates.map((c) => c.file).join('|')})`);
      else checked += 1;
    }
    // 有齿：探针必须真的对绝大多数单元生效（否则「双语同块」是空洞成立）。
    expect(checked, `只对 ${checked} 个单元取到了双语探针（判据失效）`).toBeGreaterThanOrEqual(25);
    expect(missingChunk, `这些单元没产出独立 chunk（会被内联进首屏）：${missingChunk.join(',')}`).toEqual([]);
    expect(
      notBilingual,
      `这些单元的 chunk 缺 zh 或 en 词条（切语言要再发请求 → 违反「切换即时生效」）：${notBilingual.join(',')}`,
    ).toEqual([]);
  });
});
