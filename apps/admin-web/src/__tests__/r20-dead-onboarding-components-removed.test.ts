/**
 * R20/task-82 C 守卫：DashboardEmptyGuide / OnboardingGuideCard 零引用死代码已删除。
 *
 * ## 引用证据链（2026-12-04，R20 实测）
 *
 *   · CodeGraph `codegraph callers DashboardEmptyGuide` → 唯一 caller 是
 *     `src/__tests__/onboarding-guide.test.tsx:161 renderGuide`（组件自测；
 *     该 describe 已随组件删除，hook 用例保留）。
 *   · CodeGraph `codegraph callers OnboardingGuideCard` → 唯一 caller 是
 *     `DashboardEmptyGuide.tsx:54`（即被删的适配层自身）。
 *   · `grep -rn "dashboard/DashboardEmptyGuide|onboarding/OnboardingGuideCard|..." src e2e`
 *     → 删除前仅剩两处 import（组件互引 + onboarding-guide.test.tsx）；
 *     `router.tsx` 的 lazy 清单与 `DashboardPage.tsx` 均无这两个路径。
 *   · 全仓无 `lazy(() => import(...))` / 动态 import 指向它们（Grep `lazy(\|import(`）。
 *
 * ## 本守卫钉什么
 *
 * 文件不存在 + `src` 生产代码（排除 `__tests__` / `locales`）中没有任何指向这两个
 * 名字的 import。还原任一组件文件或重新 import ⇒ 本测试红，必须显式改这份证据，
 * 不允许死代码静默复活。
 */
import { describe, expect, it } from 'vitest';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

const SRC = resolve(__dirname, '..');
const REMOVED = [
  'components/dashboard/DashboardEmptyGuide.tsx',
  'components/onboarding/OnboardingGuideCard.tsx',
] as const;

/** 扫 src 下生产 ts/tsx（跳过测试与字典，与 i18n-orphans 的采集面同口径）。 */
function collectSourceFiles(dir: string, acc: string[] = []): string[] {
  for (const entry of readdirSync(dir).sort()) {
    const p = join(dir, entry);
    if (statSync(p).isDirectory()) {
      if (entry === '__tests__' || entry === 'locales' || entry === 'node_modules') continue;
      collectSourceFiles(p, acc);
    } else if (/\.(ts|tsx)$/.test(entry)) {
      acc.push(p);
    }
  }
  return acc;
}

describe('R20 · 死代码引导组件已删除', () => {
  it('两个组件文件不存在，且 src 生产代码无 import 引用', () => {
    for (const rel of REMOVED) {
      expect(existsSync(join(SRC, rel)), `死代码复活：${rel}`).toBe(false);
    }

    const refs: string[] = [];
    for (const file of collectSourceFiles(SRC)) {
      const src = readFileSync(file, 'utf8');
      for (const rel of REMOVED) {
        const stem = rel.split('/').pop()!.replace(/\.tsx$/, '');
        const importRe = new RegExp(`(?:from\\s*|import\\s*\\(\\s*)['"][^'"]*${stem}['"]`);
        if (importRe.test(src)) refs.push(`${relative(SRC, file)} -> ${stem}`);
      }
    }
    expect(refs, `仍有 import 指向已删除组件：\n${refs.join('\n')}`).toEqual([]);
  });
});
