/**
 * R12 / IA-SETTINGS：设置页两级导航的 CSS 结构守卫。
 *
 * 一级分组下已扩展到最多 6 个二级 Tab，英文长标签需在窄屏换行。
 * 容器宽度随侧栏变化，不能按窗口宽度或固定 3 个短标签假设是否能排下。
 */
import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse, type AtRule, type Rule } from 'postcss';

const CSS_PATH = join(__dirname, '..', 'pages', 'settings', 'settings-page.css');
const MOBILE_MEDIA = 'max-width: 639px';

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
  root.walkAtRules('container', (at: AtRule) => {
    if (at.params.replace(/\s+/g, ' ') !== `settings (${maxWidth})`) return;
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
  if (found.length === 0) throw new Error(`@container settings (${maxWidth}) 内解析出 0 条声明（结构红）`);
  return found;
}

function find(decls: Declared[], selector: string, prop: string): Declared | undefined {
  return decls.find(
    (d) => d.prop === prop && d.selector.split(',').map((s) => s.trim()).includes(selector),
  );
}

describe('R12 设置页两级导航 CSS 结构', () => {
  it('旧的横向滚动外壳与渐隐状态类已彻底删除', () => {
    const css = readCss() + readFileSync(join(__dirname, '..', 'styles', 'system-pages-v5.css'), 'utf8');
    expect(css, '仍残留 .sys-settings-tabs（横滚补丁应随两级导航删除）').not.toContain(
      '.sys-settings-tabs',
    );
    expect(css, '仍残留 is-scrollable 渐隐状态').not.toContain('is-scrollable');
    expect(css).toMatch(/\.sys-settings-page\s*\{\s*container: settings \/ inline-size/);
  });

  it('窄栏一级分组拉满整行、三组等宽，英文标签允许在组内换行', () => {
    const decls = declarationsIn(MOBILE_MEDIA);
    expect(find(decls, '.sys-settings-groups .ant-segmented', 'width')?.value).toBe('100%');
    expect(find(decls, '.sys-settings-groups .ant-segmented-group', 'flex')?.value).toBe('1');
    expect(find(decls, '.sys-settings-groups .ant-segmented-item', 'flex')?.value).toBe('1');
    expect(find(decls, '.sys-settings-groups .ant-segmented-item', 'min-width')?.value).toBe('0');
    const label = '.sys-settings-page .sys-settings-groups .ant-segmented-item-label';
    expect(find(decls, label, 'white-space')?.value).toBe('normal');
    expect(find(decls, label, 'min-height')?.value).toBe('40px');
  });

  it('窄栏二级 Tab 用等宽双列，6 个入口不依赖横滚或更多下拉', () => {
    const decls = declarationsIn(MOBILE_MEDIA);
    const list = '.sysset-tabs.ant-tabs > .ant-tabs-nav .ant-tabs-nav-list';
    expect(find(decls, list, 'grid-template-columns')?.value).toBe('repeat(2, minmax(0, 1fr))');
    const compact = declarationsIn('max-width: 900px');
    expect(find(compact, list, 'flex-wrap')?.value).toBe('wrap');
    expect(find(compact, list, 'transform')?.value).toBe('none');
    expect(find(compact, '.sysset-tabs.ant-tabs > .ant-tabs-nav .ant-tabs-nav-operations', 'display')?.value).toBe('none');
  });
});
