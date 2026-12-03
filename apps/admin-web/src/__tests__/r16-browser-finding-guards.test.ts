/**
 * R16 真浏览器两个缺陷的 CI 级守卫（静态/单测层，跑在 vitest）。
 *
 * 背景：R16 用真实 Chromium 发现两个布局级缺陷（见
 * e2e/ux-r16-browser-findings.spec.ts）。真浏览器验收不进单测套件，这里留两条
 * 便宜的回归防线：
 *
 * A. `acf-base.css` 的全局 transition-property 白名单带 `transform`，会把 antd
 *    Tooltip 的缩放动画结束态也纳入 220ms 过渡，rc-trigger 二次测量把提示框钉到
 *    `inset: 80331.2px auto auto 30801.1px`（视口外）。守卫：`.ant-tooltip` 必须
 *    有一条 `!important` 的 transition-property 覆盖，且不得含 `transform`。
 *
 * B. TaskList 表格必须有 scroll.x（956），否则 antd v6 的 fixed-right 操作列在
 *    1024 视口下会盖住「启用」列，且表格没有内部横滚。守卫：源码 Table 块里
 *    必须存在 `scroll={{ x: 956 }}`；DOM 级补充见 task-list-deep.test.tsx
 *    「表格挂 scroll.x=956 由 antd 接管内部横滚」。
 *
 * ## 守不住什么（如实）
 * - A：只守 CSS 声明。抓不到 antd 升级后新增的其它 motion-root 类、运行时 JS
 *   注入的 transform、或浏览器对 rc-trigger 测量算法的行为变化；也不证明
 *   提示框在任意页面/视口都可见（那只有 e2e 真浏览器能证明）。
 * - B：只守源码 prop 与 antd 生成的 `overflow-x:auto`。抓不到真实像素布局
 *   （jsdom 无布局引擎），也抓不到列宽调整后 956 是否仍然合适；1024 下的
 *   实际几何必须靠 e2e 断言。
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse, type Declaration } from 'postcss';

const STYLES_DIR = join(__dirname, '..', 'styles');
const BASE_CSS = join(STYLES_DIR, 'acf-base.css');
const TASK_LIST_PAGE = join(__dirname, '..', 'pages', 'TaskListPage.tsx');

interface TooltipExemption {
  found: boolean;
  value: string;
  important: boolean;
}

/** 纯函数：CSS 里是否存在 `.ant-tooltip` 的 transition-property 覆盖（不含 transform 且 !important）。 */
export function checkTooltipExemption(css: string): TooltipExemption {
  const root = parse(css, { from: 'fixture.css' });
  let best: TooltipExemption = { found: false, value: '', important: false };
  root.walkRules((rule) => {
    const selectors = rule.selector.split(',').map((s) => s.trim());
    if (!selectors.includes('.ant-tooltip')) return;
    const decls = rule.nodes.filter((node): node is Declaration => node.type === 'decl');
    const prop = decls.find((d) => d.prop.toLowerCase() === 'transition-property');
    if (!prop) return;
    const props = prop.value.split(',').map((p) => p.trim().toLowerCase()).filter(Boolean);
    if (props.includes('transform')) return;
    if (!props.includes('opacity')) return;
    best = { found: true, value: prop.value, important: prop.important === true };
  });
  return best;
}

/** 纯函数：TaskListPage 的 <Table> 开始标签里是否声明 scroll.x=956。 */
export function checkTaskListScrollX(source: string): boolean {
  const start = source.indexOf('<Table');
  if (start < 0) return false;
  const end = source.indexOf('/>', start);
  if (end < 0) return false;
  const block = source.slice(start, end);
  return /scroll=\{\{\s*x:\s*956\s*\}\}/.test(block);
}

describe('R16 真机缺陷 CI 守卫', () => {
  it('A · .ant-tooltip 的 transition-property 覆盖必须去掉 transform 且 !important', () => {
    const css = readFileSync(BASE_CSS, 'utf8');
    const result = checkTooltipExemption(css);
    expect(
      result.found,
      'acf-base.css 缺少 `.ant-tooltip { transition-property: ...; }` 覆盖。' +
        '全局 `*` 规则带 transform，会让 Tooltip 的 zoom 动画结束后被 rc-trigger ' +
        '二次测量钉到视口外（R16 实测 inset: 80331px/30801px，document.scrollWidth 80375）。',
    ).toBe(true);
    expect(result.important, 'Tooltip 覆盖必须带 !important，否则压不过全局 `*` 规则的 !important').toBe(true);
    expect(result.value.toLowerCase()).not.toContain('transform');
  });

  it('A · 解析器反证：全局规则/带 transform/无 opacity/无 !important 的写法都判不过', () => {
    expect(checkTooltipExemption(`* { transition-property: color, opacity, transform !important; }`).found).toBe(false);
    expect(checkTooltipExemption(`.ant-tooltip { transition-property: transform, opacity !important; }`).found).toBe(false);
    const noImportant = checkTooltipExemption(`.ant-tooltip { transition-property: color, opacity; }`);
    expect(noImportant.found).toBe(true);
    expect(noImportant.important).toBe(false);
    const good = checkTooltipExemption(`.ant-tooltip { transition-property: color, opacity !important; }`);
    expect(good.found).toBe(true);
    expect(good.important).toBe(true);
  });

  it('B · TaskListPage 的 Table 必须声明 scroll.x=956', () => {
    const source = readFileSync(TASK_LIST_PAGE, 'utf8');
    expect(
      checkTaskListScrollX(source),
      'TaskListPage <Table> 缺少 scroll={{ x: 956 }}：antd v6 fixed-right 只有在 scroll.x ' +
        '存在时才接管横滚；R16 真机 1024 视口实测操作列 sticky 844..1004 盖住「启用」列。',
    ).toBe(true);
  });

  it('B · 解析器反证：无 scroll.x / 旧 1428px 都不算数', () => {
    expect(checkTaskListScrollX('<Table columns={visibleColumns} dataSource={tasks} />')).toBe(false);
    expect(checkTaskListScrollX('<Table scroll={{ x: 1428 }} columns={visibleColumns} />')).toBe(false);
    expect(checkTaskListScrollX('<Table scroll={{ x: 956 }} columns={visibleColumns} />')).toBe(true);
  });
});
