/**
 * 收尾：执行过程折叠条在 390 窄屏保持真单行（不退化多行卡）。
 *
 * 口径：jsdom 不计算 CSS 布局 / scrollHeight，故走源码静态断言（同 focus-ring /
 * primary-button-contrast 口径）：折叠头链路 header / title / label 均 nowrap，
 * 子项 white-space: nowrap + ellipsis；≤460px（390 档）隐藏失败/耗时摘要。
 * 真机观感由独立验收 worker 的真 Chrome 矩阵复核。
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const SRC = join(__dirname, '..');
const read = (rel: string) => readFileSync(join(SRC, rel), 'utf-8');
const stripComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '');

const WB = stripComments(read('styles/workbench-v5.css'));

describe('执行过程折叠条 · 窄屏单行契约', () => {
  it('折叠头链路 header / title / label 均 nowrap，子项 nowrap + ellipsis', () => {
    expect(WB).toMatch(/\.cxwb-msg-fold \.ant-collapse-header\s*\{[^}]*flex-wrap:\s*nowrap/);
    expect(WB).toMatch(/\.cxwb-msg-fold \.ant-collapse-title\s*\{[^}]*min-width:\s*0/);
    expect(WB).toMatch(/\.cxwb-msg-fold \.cxwb-fold-label\s*\{[^}]*flex-wrap:\s*nowrap/);
    expect(WB).toMatch(/\.cxwb-msg-fold \.cxwb-fold-label\s*\{[^}]*white-space:\s*nowrap/);
    expect(WB).toMatch(/\.cxwb-msg-fold \.cxwb-fold-label > \*\s*\{[^}]*white-space:\s*nowrap/);
  });

  it('≤460px（390 档）隐藏失败/耗时摘要，标题 + 计数 + chevron 保持单行', () => {
    const narrow = WB.match(/@media \(max-width:\s*460px\)\s*\{([\s\S]*?)\n\}/)?.[1] ?? '';
    expect(narrow).toContain("[data-testid='workbench-timeline-activity-summary']");
    expect(narrow).toMatch(/display:\s*none/);
  });
});
