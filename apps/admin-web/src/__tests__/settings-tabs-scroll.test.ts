/**
 * S5 / R8：设置页 Tab 横向滚动结构守卫。
 *
 * 为什么需要这条守卫：jsdom 不跑布局，antd Tabs 在单测里永远不会真的溢出，
 * 「1024 下把后两个 Tab 收进 …」只有真实浏览器才看得见。这里用 postcss 做
 * **结构守卫**，钉住 system-pages-v5.css 里设置页专用类（.sys-settings-tabs）
 * 的关键声明；真实视口行为由 artifacts/verification/client-ui-r8 的浏览器
 * 取证覆盖（1024/1440 × light/dark）。
 *
 * 反证：
 *  - 删掉 nav-wrap 的 overflow-x:auto ⇒ 横向滚动能力断言红；
 *  - 删掉 nav-list 的 transform:none ⇒ antd 的 translate 会把滚动位置拽回，断言红；
 *  - 删掉 nav-operations 的 display:none ⇒ 仍会出现「…」入口，断言红；
 *  - 把 core 规则移出 ≥820px 媒体块 ⇒ 小屏折行方案被覆盖，断言红。
 */
import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse, type AtRule, type Rule } from 'postcss';

const CSS_PATH = join(__dirname, '..', 'styles', 'system-pages-v5.css');
const DESKTOP_MEDIA = 'min-width: 820px';

interface Declared {
  selector: string;
  prop: string;
  value: string;
  important: boolean;
}

function declarationsIn(minWidth: string): Declared[] {
  if (!existsSync(CSS_PATH)) throw new Error(`缺 ${CSS_PATH}（扫描面塌方）`);
  const root = parse(readFileSync(CSS_PATH, 'utf8'));
  const found: Declared[] = [];
  root.walkAtRules('media', (at: AtRule) => {
    if (!at.params.replace(/\s+/g, ' ').includes(`(${minWidth})`)) return;
    at.walkRules((rule: Rule) => {
      rule.walkDecls((decl) => {
        found.push({
          selector: rule.selector.replace(/\s+/g, ' '),
          prop: decl.prop,
          value: decl.value.trim(),
          important: decl.important,
        });
      });
    });
  });
  if (found.length === 0) throw new Error(`@media (${minWidth}) 内解析出 0 条声明（结构红）`);
  return found;
}

function find(decls: Declared[], selector: string, prop: string): Declared | undefined {
  return decls.find(
    (d) => d.prop === prop && d.selector.split(',').map((s) => s.trim()).includes(selector),
  );
}

describe('S5 设置页 Tab 横向滚动（≥820px）', () => {
  const decls = declarationsIn(DESKTOP_MEDIA);
  const prefix = '.sys-settings-tabs .ant-tabs > .ant-tabs-nav';

  it('nav-wrap 横向可滚动且隐藏滚动条', () => {
    const wrap = find(decls, `${prefix} .ant-tabs-nav-wrap`, 'overflow-x');
    expect(wrap, '缺 nav-wrap overflow-x').toBeTruthy();
    expect(wrap!.value).toBe('auto');
    const scrollbar = find(decls, `${prefix} .ant-tabs-nav-wrap`, 'scrollbar-width');
    expect(scrollbar?.value, '缺 scrollbar-width:none（滚动条会破坏现有视觉）').toBe('none');
  });

  it('nav-list 禁用 antd translate，Tab 不收缩', () => {
    const list = find(decls, `${prefix} .ant-tabs-nav-list`, 'transform');
    expect(list, '缺 nav-list transform').toBeTruthy();
    expect(list!.value).toBe('none');
    expect(list!.important, 'transform 必须 !important 才能压过 rc-tabs 的内联样式').toBe(true);
    const tab = find(decls, `${prefix} .ant-tabs-tab`, 'flex');
    expect(tab?.value, 'Tab 必须 flex:none，不能被压窄').toBe('0 0 auto');
  });

  it('隐藏 antd「更多」入口（所有 Tab 留在 nav-list 里可滚动到达）', () => {
    const ops = find(decls, `${prefix} .ant-tabs-nav-operations`, 'display');
    expect(ops?.value, '缺 nav-operations display:none').toBe('none');
  });

  it('左右渐隐只在可滚动且未到边缘时出现（不遮挡常态文字）', () => {
    const left = find(
      decls,
      '.sys-settings-tabs.is-scrollable:not(.is-at-start)::before',
      'opacity',
    );
    const right = find(
      decls,
      '.sys-settings-tabs.is-scrollable:not(.is-at-end)::after',
      'opacity',
    );
    expect(left?.value).toBe('1');
    expect(right?.value).toBe('1');
  });
});
