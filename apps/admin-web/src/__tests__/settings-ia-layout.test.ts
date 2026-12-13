/**
 * R12 / IA-SETTINGS：设置页两级导航的 CSS 结构守卫。
 *
 * 背景：R8/S5 曾用 `.sys-settings-tabs` 把 9 个平铺 Tab 改成横向滚动，R10 又为
 * 此补了 wheel/mousedown/居中滚动三套 JS。R12 把 9 Tab 收为「3 个一级分组 +
 * 组内 3 个二级 Tab」后，两级在 375–1440 全区间都放得下，旧的横滚外壳与渐隐
 * 规则必须彻底删除（否则会留下无用挂载点，诱导后续维护者继续打补丁）。
 *
 * jsdom 不跑布局，真实视口几何由 `artifacts/verification/client-ui-r12/settings-ia/`
 * 的 Chromium 取证覆盖；本文件只钉 CSS 结构事实：
 *  - 旧 `.sys-settings-tabs` / `is-scrollable` 规则不存在；
 *  - 新一级分组 `.sys-settings-groups` 在 ≤819px 拉满整行、三组等宽。
 */
import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse, type AtRule, type Rule } from 'postcss';

const CSS_PATH = join(__dirname, '..', 'styles', 'system-pages-v5.css');
const MOBILE_MEDIA = 'max-width: 819px';

function readCss(): string {
  if (!existsSync(CSS_PATH)) throw new Error(`缺 ${CSS_PATH}（扫描面塌方）`);
  return readFileSync(CSS_PATH, 'utf8');
}

interface Declared {
  selector: string;
  prop: string;
  value: string;
}

function declarationsIn(maxWidth: string): Declared[] {
  const root = parse(readCss());
  const found: Declared[] = [];
  root.walkAtRules('media', (at: AtRule) => {
    if (!at.params.replace(/\s+/g, ' ').includes(`(${maxWidth})`)) return;
    at.walkRules((rule: Rule) => {
      rule.walkDecls((decl) => {
        found.push({
          selector: rule.selector.replace(/\s+/g, ' '),
          prop: decl.prop,
          value: decl.value.trim(),
        });
      });
    });
  });
  if (found.length === 0) throw new Error(`@media (${maxWidth}) 内解析出 0 条声明（结构红）`);
  return found;
}

function find(decls: Declared[], selector: string, prop: string): Declared | undefined {
  return decls.find(
    (d) => d.prop === prop && d.selector.split(',').map((s) => s.trim()).includes(selector),
  );
}

describe('R12 设置页两级导航 CSS 结构', () => {
  it('旧的横向滚动外壳与渐隐状态类已彻底删除', () => {
    const css = readCss();
    expect(css, '仍残留 .sys-settings-tabs（横滚补丁应随两级导航删除）').not.toContain(
      '.sys-settings-tabs',
    );
    expect(css, '仍残留 is-scrollable 渐隐状态').not.toContain('is-scrollable');
    // 「隐藏 more」只允许存在于通知页折行方案；设置页的 9 Tab 已不再平铺。
    expect(css).not.toMatch(/\.sys-settings-tabs[^{]*ant-tabs-nav-operations/);
  });

  it('≤819px 一级分组拉满整行、三组等宽（Segmented 不折行）', () => {
    const decls = declarationsIn(MOBILE_MEDIA);
    expect(find(decls, '.sys-settings-groups .ant-segmented', 'width')?.value).toBe('100%');
    expect(find(decls, '.sys-settings-groups .ant-segmented-group', 'flex')?.value).toBe('1');
    expect(find(decls, '.sys-settings-groups .ant-segmented-item', 'flex')?.value).toBe('1');
    // English 的「Integrations & Billing」在 375 下也要塞进一行。
    expect(
      find(decls, '.sys-settings-groups .ant-segmented-item-label', 'padding')?.value,
    ).toBe('0 4px');
  });

  it('≤819px 二级 Tab 间距从 32px 收到 14px，3 个 Tab 仍是一行', () => {
    const decls = declarationsIn(MOBILE_MEDIA);
    const gutter = find(
      decls,
      '.sysset-tabs.ant-tabs > .ant-tabs-nav .ant-tabs-tab + .ant-tabs-tab',
      'margin-left',
    );
    expect(gutter?.value, '缺二级 Tab 窄屏间距收窄（English 长标签会折行）').toBe('14px');
  });
});
