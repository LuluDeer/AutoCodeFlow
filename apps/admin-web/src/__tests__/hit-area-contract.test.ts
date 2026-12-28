/**
 * 可点热区 24px CSS 契约（WCAG 2.5.8 Target Size (Minimum)）——移动端/桌面收尾扫。
 *
 * ## 为什么用结构守卫，而不是组件测试
 * 热区尺寸由「CSS 盒模型 + 媒体查询 + 级联」共同决定。jsdom **不跑布局、不求值媒体
 * 查询**（`getBoundingClientRect()` 恒为 0，`matchMedia` 只有一个恒 false 的桩），
 * 所以在组件测试里把按钮渲染出来、断言 `className` 存在，**根本证明不了它有没有
 * 24px 高**——上一轮正是这些「类名看着没问题」的元素被真栈量出 22×22 / 24×22 /
 * 124.9×14。
 *
 * 因此这里沿用同目录 `mobile-controls-css.test.ts` 的范式：用 postcss 解析**真实
 * CSS 源文件**，断言「选择器 + 属性 + 数值 ≥24px」三件套都在，并额外用三条元断言
 * 守住扫描面本身（文件存在 / 选择器可解析 / 全局触控底线没被删）。
 *
 * 结构守卫只能证明「声明还在」，**不能**证明最终渲染出来就是 24px（级联、继承、
 * 父容器裁切都可能在后面改写它）。像素级结论仍然只有一条路：真实构建产物 +
 * Chromium 的 `scripts/ui-audit` 探针。
 *
 * ## 断言口径
 * 数值一律断言 **≥24**，不写死「等于 24」：后续把热区调大（24 → 28/32/44）是合法
 * 改进，不该红；只有「低于 24」才红。
 *
 * ## 反证（负样本实测，交付时逐条跑过并已还原）
 *  - 删掉 `.wb-ux-msg-action-btn` 的 `min-height` ⇒ 该条红（消息操作按钮回落 22px）；
 *  - 把 `.acf-read-aloud-btn` 的 `height` 改回 22px ⇒ 朗读按钮条红；
 *  - 把 `.sv-step-tag-trigger--compact` 的 `height` 改回 22px ⇒ 保存视图标签条红；
 *  - 删掉 `acf-responsive.css` 移动端宽口径 `button { min-height: … }` ⇒ 元断言 3 红
 *    （这比任何单点热区都严重：它兜住的是全部没被单独列出的按钮）；
 *  - 文件改名 / 选择器改名 ⇒ 元断言 1 / 元断言 2 红，**不许「扫不到就绿」**。
 */
import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse, type AtRule, type Root, type Rule } from 'postcss';

const SRC_ROOT = join(__dirname, '..');
/** 触控下限：任意一条低于它就红。 */
const MIN_HIT_PX = 24;
const MOBILE_MEDIA = '(max-width: 768px)';

interface Declared {
  selector: string;
  prop: string;
  value: string;
}

interface HitAreaCase {
  /** 人话组件名，红的时候直接出现在断言标题里。 */
  name: string;
  /** 相对 `src/` 的路径。 */
  file: string;
  selector: string;
  /** 只在该 @media 块里找（空白归一后精确比对）；省略 = 只认顶层规则。 */
  media?: string;
  /** 需要同时满足的下界。 */
  props: ReadonlyArray<{ prop: string; min: number }>;
  /** 为什么这条不能靠「父容器撑开」，写进失败信息里。 */
  why: string;
}

/**
 * 已修好的热区清单（一条 = 一次真栈量出来的不足）。
 *
 * 注意两处与「派单表」的差异，均以**当前源码**为准：
 *  1. dashboard 卡片头链接：`.dash5-link-muted` 自己只有颜色/字号，热区挂在
 *     `.dash5-page .cx-card-tools > .cx-link` 上（同一个 `<Link>` 同时带
 *     `cx-link dash5-link-muted` 两个类）。故断言真实承载规则的选择器，另由
 *     「dashboard 链接类名耦合」用例证明两者仍挂在同一个元素上。
 *  2. 移动端任务标题链接：`.lpx-ellipsis` 只是单行省略工具类（`styles/list-pages-v5.css`），
 *     移动卡片的标题热区在 `pages/task-list/task-list.css` 的
 *     `.task-list-page .lpx-card-title > a`（`@media max-width: 768px`）里。
 */
const HIT_AREA_CASES: readonly HitAreaCase[] = [
  {
    name: 'dashboard 卡片头链接',
    file: 'styles/dashboard-v5.css',
    selector: '.dash5-page .cx-card-tools > .cx-link',
    props: [{ prop: 'min-height', min: MIN_HIT_PX }],
    why: '卡片头工具链接是独立操作入口（实测 48×18.8 / 62×18.8 / 72×18.8px），不是句内嵌文',
  },
  {
    name: '工作台消息操作按钮',
    file: 'styles/ux-workbench-timeline.css',
    selector: '.wb-ux-msg-action-btn',
    props: [
      { prop: 'width', min: MIN_HIT_PX },
      { prop: 'height', min: MIN_HIT_PX },
      { prop: 'min-height', min: MIN_HIT_PX },
    ],
    why: '纯图标按钮无文字撑高（实测 22×22px），父容器也不会替它撑开',
  },
  {
    name: '移动端任务标题链接',
    file: 'pages/task-list/task-list.css',
    selector: '.task-list-page .lpx-card-title > a',
    media: MOBILE_MEDIA,
    props: [{ prop: 'min-height', min: MIN_HIT_PX }],
    why: '移动卡片标题是两行截断的块级链接（实测单行 112×21px），只能靠 min-height 补高度',
  },
  {
    name: '应用链接',
    file: 'styles/resource-pages-v5.css',
    selector: '.cx-res-app-link',
    props: [{ prop: 'min-height', min: MIN_HIT_PX }],
    why: '应用名是卡片标题级导航目标（实测 56×22px），不是句内嵌文',
  },
  {
    name: '应用/执行器卡片名称',
    file: 'styles/resource-pages-v5.css',
    selector: '.cx-res-card-name',
    props: [{ prop: 'min-height', min: MIN_HIT_PX }],
    why: '卡片名称本身就是外层可点区域（实测 214×18.9px），不是句内嵌文',
  },
  {
    name: '面包屑链接',
    file: 'styles/page-header.css',
    selector: '.acf-page-crumb.ant-breadcrumb .ant-breadcrumb-link > a',
    props: [{ prop: 'min-height', min: MIN_HIT_PX }],
    why: '面包屑是导航控件（链接实测 68×22px），不是句内嵌文',
  },
  {
    name: '分段按钮',
    file: 'components/markdown/ux-polish-wave57.css',
    selector: '.acf-w57-segmented-btn',
    props: [{ prop: 'min-height', min: MIN_HIT_PX }],
    why: '分段切换是真实可点控件（实测 42×23 / 56×20px）',
  },
  {
    name: '朗读按钮',
    file: 'components/workbench/voice-input.css',
    selector: '.acf-read-aloud-btn',
    props: [
      { prop: 'width', min: MIN_HIT_PX },
      { prop: 'height', min: MIN_HIT_PX },
    ],
    why: '语音朗读是纯图标按钮（实测 22×22px），图标 font-size 12px 不会把它撑高',
  },
  {
    name: '保存视图标签（默认）',
    file: 'components/views/saved-views.css',
    selector: '.sv-step-tag-trigger',
    props: [{ prop: 'height', min: MIN_HIT_PX }],
    why: '证据标签触发器是独立按钮（基线 24px）',
  },
  {
    name: '保存视图标签（紧凑）',
    file: 'components/views/saved-views.css',
    selector: '.sv-step-tag-trigger--compact',
    props: [{ prop: 'height', min: MIN_HIT_PX }],
    why: '紧凑变体实测 24×22px：横向已达标，纵向差 2px',
  },
  {
    name: '执行器详情移动卡片任务名链接',
    file: 'styles/resource-pages-v5.css',
    selector: '.cx-res-exec-hist-card .ant-card-body a',
    props: [{ prop: 'min-height', min: MIN_HIT_PX }],
    why: '任务名是整格宽度的独立导航目标（实测 124.9×14 / 96×14px），不是句内嵌文',
  },
  {
    name: 'AntD 可复制文本按钮',
    file: 'styles/acf-components.css',
    selector: '.ant-typography-copy',
    props: [
      { prop: 'min-width', min: MIN_HIT_PX },
      { prop: 'min-height', min: MIN_HIT_PX },
    ],
    why: '纯图标复制按钮（实测 13.3×15px），父容器不会替它撑开热区',
  },
  {
    name: 'AntD 密码可见性切换',
    file: 'styles/acf-components.css',
    selector: '.ant-input-password-icon',
    props: [
      { prop: 'min-width', min: MIN_HIT_PX },
      { prop: 'min-height', min: MIN_HIT_PX },
    ],
    why: '密码显隐纯图标控件（实测 14×14px），需要真实可点热区 ≥24×24',
  },
];

const rootCache = new Map<string, Root>();

/** 所有被断言的文件（元断言 1 用它逐条验存在）。 */
const ASSERTED_FILES: readonly string[] = Array.from(
  new Set([
    ...HIT_AREA_CASES.map((c) => c.file),
    'styles/acf-responsive.css',
    'styles/acf-tokens.css',
    'components/markdown/ux-polish-wave57.css',
  ]),
);

/** 所有被断言的 CSS 选择器（元断言 2 用它逐条验可解析）。 */
const ASSERTED_SELECTORS: ReadonlyArray<{ file: string; selector: string; media?: string }> = [
  ...HIT_AREA_CASES.map((c) => ({ file: c.file, selector: c.selector, media: c.media })),
  { file: 'styles/acf-responsive.css', selector: 'button', media: MOBILE_MEDIA },
];

function absPath(rel: string): string {
  return join(SRC_ROOT, rel);
}

function loadRoot(rel: string): Root {
  const cached = rootCache.get(rel);
  if (cached) return cached;
  const abs = absPath(rel);
  // 元断言 1 的内核：文件不存在直接抛，而不是「扫到空集合 → 断言 0 条 → 绿」。
  if (!existsSync(abs)) throw new Error(`缺 ${rel}（断言面塌方：被断言文件不存在）`);
  const root = parse(readFileSync(abs, 'utf8'));
  if (root.nodes.length === 0) throw new Error(`${rel} 解析出 0 个顶层节点（扫描面塌方）`);
  rootCache.set(rel, root);
  return root;
}

/** 取规则所在的最近一层 @media 条件；不在媒体查询里返回 null（嵌套 @supports/@container 也能穿透）。 */
function mediaContext(rule: Rule): string | null {
  let media: string | null = null;
  for (let node = rule.parent; node; node = node.parent) {
    if (node.type === 'atrule' && (node as AtRule).name === 'media') {
      media = (node as AtRule).params.replace(/\s+/g, ' ').trim();
    }
    if (node.type === 'root') break;
  }
  return media;
}

function normalizeSelector(selector: string): string[] {
  return selector
    .split(',')
    .map((s) => s.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
}

/**
 * 收集声明。`media` 省略时**只收顶层规则**——否则媒体查询里的变体会覆盖基线值，
 * 让「桌面 22px、移动 44px」这种半修状态也能绿。
 */
function declarations(rel: string, media?: string): Declared[] {
  const root = loadRoot(rel);
  const wanted = media?.replace(/\s+/g, ' ').trim();
  const found: Declared[] = [];
  root.walkRules((rule: Rule) => {
    const context = mediaContext(rule);
    if (wanted === undefined ? context !== null : context !== wanted) return;
    const selectors = normalizeSelector(rule.selector);
    if (selectors.length === 0) return;
    rule.walkDecls((decl) => {
      for (const selector of selectors) {
        found.push({ selector, prop: decl.prop, value: decl.value.trim() });
      }
    });
  });
  return found;
}

/** 取出某选择器上的某条声明；取不到即抛（元断言 2）。 */
function pick(rel: string, selector: string, prop: string, media?: string): Declared {
  const matches = declarations(rel, media).filter((d) => d.prop === prop && d.selector === selector);
  if (matches.length === 0) {
    throw new Error(
      `${rel}${media ? ` @media ${media}` : ''} 里解析不到 \`${selector} { ${prop} }\`（选择器被改名/删除？）`,
    );
  }
  return matches[matches.length - 1];
}

function pxOf(value: string): number | null {
  const m = /^(-?\d+(?:\.\d+)?)px$/.exec(value);
  return m ? Number(m[1]) : null;
}

function assertAtLeastPx(decl: Declared, min: number, label: string): void {
  const asPx = pxOf(decl.value);
  expect(asPx, `${label}：${decl.prop} 的值 ${decl.value} 不是 px，无法判定是否 ≥${min}px`).not.toBeNull();
  expect(asPx!, `${label}：${decl.prop}=${decl.value} 低于 ${min}px 触控下限`).toBeGreaterThanOrEqual(min);
}

function sourceOf(rel: string, why: string): string {
  const abs = absPath(rel);
  if (!existsSync(abs)) throw new Error(`缺 ${rel}（${why}）`);
  return readFileSync(abs, 'utf8');
}

describe('可点热区 24px 契约', () => {
  it('元断言 1：被断言的源文件全部存在（不许「扫不到就绿」）', () => {
    const missing = ASSERTED_FILES.filter((rel) => !existsSync(absPath(rel)));
    expect(missing, `被断言文件缺失，扫描面已经塌方：${missing.join(', ')}`).toEqual([]);
    // 存在不等于可解析：全部真解析一遍，语法炸掉也要在这里红。
    for (const rel of ASSERTED_FILES) {
      expect(loadRoot(rel).nodes.length, `${rel} 解析出 0 个顶层节点`).toBeGreaterThan(0);
    }
  });

  it('元断言 2：每个被断言的选择器都能解析出至少一条声明', () => {
    for (const { file, selector, media } of ASSERTED_SELECTORS) {
      const hasIt = declarations(file, media).some((d) => d.selector === selector);
      expect(
        hasIt,
        `${file}${media ? ` @media ${media}` : ''} 里没有 \`${selector}\` 的任何声明——选择器被改名就等于这条守卫失效`,
      ).toBe(true);
    }
  });

  it('元断言 3：移动端宽口径 button 触控底线仍在（不许为消警删全局规则）', () => {
    const generic = pick('styles/acf-responsive.css', 'button', 'min-height', MOBILE_MEDIA);
    expect(
      generic.value,
      '移动端 `button { min-height }` 不再走 --acf-touch-target 令牌——全局触控底线可能被绕过',
    ).toBe('var(--acf-touch-target)');

    // 令牌本身必须真的 ≥24px：把令牌改小和删规则一样是全局削弱。
    const token = pick('styles/acf-tokens.css', ':root', '--acf-touch-target');
    const tokenPx = pxOf(token.value);
    expect(tokenPx, `--acf-touch-target 的值 ${token.value} 不是 px`).not.toBeNull();
    expect(tokenPx!, `--acf-touch-target=${token.value} 低于 ${MIN_HIT_PX}px`).toBeGreaterThanOrEqual(
      MIN_HIT_PX,
    );
  });

  describe.each(HIT_AREA_CASES.map((c) => [c.name, c] as const))('%s', (_name, hitArea) => {
    it(`${hitArea.selector} 的触控尺寸≥${MIN_HIT_PX}px`, () => {
      for (const { prop, min } of hitArea.props) {
        const decl = pick(hitArea.file, hitArea.selector, prop, hitArea.media);
        assertAtLeastPx(decl, min, `${hitArea.name}（${hitArea.file}）`);
      }
    });

    it('没有用隐藏 / pointer-events 之类的掩盖手段冒充热区', () => {
      const own = declarations(hitArea.file, hitArea.media).filter(
        (d) => d.selector === hitArea.selector,
      );
      const masked = own.filter((d) => {
        if (d.prop === 'display' && d.value === 'none') return true;
        if (d.prop === 'visibility' && d.value === 'hidden') return true;
        if (d.prop === 'pointer-events' && d.value === 'none') return true;
        if (d.prop === 'opacity' && Number(d.value) === 0) return true;
        return false;
      });
      expect(
        masked.map((d) => `${d.prop}: ${d.value}`),
        `${hitArea.name} 用「${hitArea.why}」以外的掩盖手段伪装：热区必须在真实可点盒上`,
      ).toEqual([]);
    });
  });

  it('dashboard：.dash5-link-muted 仍与 .cx-link 挂在同一个元素上（热区规则落得到）', () => {
    const src = sourceOf(
      'components/dashboard/sections/DashboardAnalysisGrid.tsx',
      'dashboard 卡片头链接的承载元素在这份源码里',
    );
    const lines = src.split('\n').filter((line) => line.includes('dash5-link-muted'));
    expect(lines.length, 'dashboard 里已经没有 dash5-link-muted 链接了，断言面过期').toBeGreaterThan(0);
    for (const line of lines) {
      expect(
        line.includes('cx-link'),
        `dash5-link-muted 所在元素丢了 cx-link：\`.dash5-page .cx-card-tools > .cx-link\` 的热区落不到它头上\n${line}`,
      ).toBe(true);
    }
  });

  it('执行器详情：移动卡片仍带 .cx-res-exec-hist-card 挂点（否则任务名链接热区变死代码）', () => {
    const src = sourceOf(
      'pages/executor-detail/ExecutorExecutionsMobileList.tsx',
      '执行器详情移动执行历史卡片在这份源码里',
    );
    expect(
      /className="[^"]*cx-res-exec-hist-card/.test(src),
      '移动执行历史卡片丢了 cx-res-exec-hist-card 类名，`.cx-res-exec-hist-card .ant-card-body a` 失效',
    ).toBe(true);
  });

  it('热力图格：data-audit-target="compact" 标记与 2.5.8 理由注释成对存在', () => {
    const rel = 'pages/cost-attribution/UsageActivityHeatmap.tsx';
    const src = sourceOf(rel, '热力图紧凑目标例外声明在这份源码里');

    const marker = 'data-audit-target="compact"';
    const idx = src.indexOf(marker);
    expect(idx, `${rel} 里找不到 ${marker}：紧凑目标例外没有标记，审计探针会把它当普通不足`).toBeGreaterThanOrEqual(0);

    // 标记必须挂在真实 <button> 上（不是外层包装），否则探针量到的仍是格子本身。
    const before = src.slice(Math.max(0, idx - 600), idx);
    const openButton = before.lastIndexOf('<button');
    expect(openButton, `${rel} 的 ${marker} 没有挂在 <button> 元素上`).toBeGreaterThanOrEqual(0);
    expect(
      before.slice(openButton).includes('</button'),
      `${rel} 的 ${marker} 出现在 <button> 元素之外（开标签已经闭合）`,
    ).toBe(false);

    // 例外必须带理由：WCAG 2.5.8 的 spacing 计算（格间 gap + 中心距），不是「先标记了再说」。
    const rationale = src.slice(Math.max(0, idx - 900), idx);
    expect(rationale.includes('2.5.8'), `${rel} 的紧凑目标缺少 WCAG 2.5.8 依据说明`).toBe(true);
    expect(rationale.includes('gap'), `${rel} 的紧凑目标缺少格间 gap 说明（spacing 例外的核心依据）`).toBe(true);
  });
});
