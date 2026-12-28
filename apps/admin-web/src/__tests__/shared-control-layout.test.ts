import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'postcss';
import { describe, expect, it } from 'vitest';

// 用真实选择器匹配 Ant 生成的节点，而不是只断言 CSS 文本中有例外。
const sheets = [
  'styles/acf-components.css',
  'styles/ux-density-undo.css',
  'styles/list-pages-v5.css',
  'pages/task-list/list-slice.css',
  'pages/lists-hierarchy.css',
].map((file) => parse(readFileSync(join(__dirname, '..', file), 'utf8')));

function stylesFor(node: Element, selectorFragment: string, prop: string) {
  const values: string[] = [];
  for (const sheet of sheets) {
    sheet.walkRules((rule) => {
      if (!rule.selector.includes(selectorFragment) || !node.matches(rule.selector)) return;
      rule.walkDecls(prop, (decl) => { values.push(decl.value); });
    });
  }
  return values;
}

describe('共享控件的尺寸和状态边界', () => {
  it.each(['compact', 'default', 'comfortable'])('%s 的内距仅用于可见表格行', (density) => {
    const root = document.createElement('div');
    root.className = 'exec-history';
    root.innerHTML = `<div class="lpx-panel"><table class="acf-table-enhanced acf-table-${density} acf-table-density--${density}">
      <tbody class="ant-table-tbody">
        <tr class="ant-table-measure-row"><td></td></tr>
        <tr class="ant-table-row"><td>记录</td></tr>
      </tbody></table></div>`;
    const cells = root.querySelectorAll('td');
    expect(stylesFor(cells[1], '.ant-table-tbody', 'padding').length).toBeGreaterThan(0);
    expect(stylesFor(cells[0], '.ant-table-tbody', 'padding')).toEqual([]);
    expect(stylesFor(cells[0], '.ant-table-tbody', 'border-bottom')).toEqual([]);
  });

  it('禁用的危险操作及其文字不继承可执行的红色', () => {
    const root = document.createElement('div');
    root.className = 'lpx-panel';
    root.innerHTML = '<button class="ant-btn ant-btn-link ant-btn-dangerous"><span>归档</span></button>';
    const button = root.querySelector('button')!;
    expect(stylesFor(button, '.ant-btn-dangerous', 'color')).toContain('var(--acf-color-danger-text)');
    button.disabled = true;
    expect(stylesFor(button, '.ant-btn-dangerous', 'color')).toEqual([]);
    expect(stylesFor(button.firstElementChild!, '.ant-btn-dangerous', 'color')).toEqual([]);
  });

  it('有标题的标准弹窗仅滚动正文；确认框不套用分段内距', () => {
    const modal = document.createElement('div');
    modal.className = 'ant-modal';
    modal.innerHTML = '<div class="ant-modal-container"><div class="ant-modal-body"></div></div>';
    const container = modal.firstElementChild!;
    const body = container.firstElementChild!;
    expect(stylesFor(container, '.ant-modal-container', 'padding')).toContain('0');
    expect(stylesFor(body, '.ant-modal-body', 'overflow')).toContain('auto');
    modal.classList.add('ant-modal-confirm');
    expect(stylesFor(container, '.ant-modal-container', 'padding')).toEqual([]);
    expect(stylesFor(body, '.ant-modal-body', 'padding')).toEqual([]);
  });
});
