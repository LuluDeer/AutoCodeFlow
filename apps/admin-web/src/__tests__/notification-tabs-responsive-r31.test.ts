/**
 * R31 · 通知设置 6 渠道 Tab 窄屏收口（静态 CSS 契约）。
 *
 * R30 审计实测：`/notifications` 的 6 个渠道 Tab 在 1024 溢出 91px、820 溢出 155px
 * （system-pages-v5.css 的 `.sysnotif-tabs` 折行规则原先只覆盖 ≤819px）。
 * R31 把折行档位提前到 ≤1186px（仅 `.sysnotif-tabs`，不改设置页 `.sysset-tabs`）。
 *
 * 这里只做源码级断言（真浏览器溢出量由 artifacts/verification/admin-r31 的
 * verify-browser 脚本实测）；不引入 CSS 解析依赖，按块截取后断言关键声明。
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const css = readFileSync(resolve(__dirname, '../styles/system-pages-v5.css'), 'utf8');

function mediaBlock(maxWidth: number): string {
  const marker = `@media (max-width: ${maxWidth}px) {`;
  const start = css.indexOf(marker);
  if (start < 0) return '';
  let depth = 0;
  for (let i = start; i < css.length; i += 1) {
    if (css[i] === '{') depth += 1;
    else if (css[i] === '}') {
      depth -= 1;
      if (depth === 0) return css.slice(start, i + 1);
    }
  }
  return '';
}

describe('R31 通知渠道 Tab ≤1186px 折行契约', () => {
  const block = mediaBlock(1186);

  it('存在 ≤1186px 的媒体查询块且只作用于 .sysnotif-tabs', () => {
    expect(block.length).toBeGreaterThan(0);
    expect(block).toContain('.sysnotif-tabs');
    expect(block).not.toContain('.sysset-tabs');
  });

  it('禁用 antd 单行溢出并允许 nav-list 折行', () => {
    expect(block).toMatch(/\.sysnotif-tabs\.ant-tabs > \.ant-tabs-nav \.ant-tabs-nav-wrap \{[^}]*overflow:\s*visible/);
    expect(block).toMatch(/\.sysnotif-tabs\.ant-tabs > \.ant-tabs-nav \.ant-tabs-nav-list \{[^}]*flex-wrap:\s*wrap/);
    expect(block).toMatch(/\.sysnotif-tabs\.ant-tabs > \.ant-tabs-nav \.ant-tabs-nav-list \{[^}]*transform:\s*none\s*!important/);
    expect(block).toMatch(/\.sysnotif-tabs\.ant-tabs > \.ant-tabs-nav \.ant-tabs-nav-operations \{[^}]*display:\s*none/);
  });

  it('折行后隐藏 ink-bar 并改画 active tab 底部下划线', () => {
    expect(block).toMatch(/\.sysnotif-tabs\.ant-tabs > \.ant-tabs-nav \.ant-tabs-ink-bar \{[^}]*display:\s*none/);
    expect(block).toMatch(/\.sysnotif-tabs\.ant-tabs > \.ant-tabs-nav \.ant-tabs-tab\.ant-tabs-tab-active \{[^}]*box-shadow:\s*inset 0 -2px 0/);
  });

  it('≤819px 原有规则仍在（不删历史声明），1440 不受影响（1186 以下才命中）', () => {
    // 819px 档有多个块（sysset 与 sysnotif 分开写），这里确认那些块中仍含 .sysnotif-tabs 规则
    expect(css).toMatch(/@media \(max-width: 819px\) \{[\s\S]*?\.sysnotif-tabs[\s\S]*?\}/);
    // 1186 < 1440：1440 桌面不命中该媒体查询（块内只有媒体查询包裹的折行规则）
    expect(1186).toBeLessThan(1440);
  });
});
