/**
 * W40-6 / X-23：步骤表里「成本 / 提示版本」两格的展示口径。
 *
 * 核心判据是**三态诚实**（与 `stepCostLabel.ts` 的头注一一对应）：
 *   · 有值 ⇒ 显示值；成本 0 也显示 0（真的算过且确实为 0）；
 *   · NULL ⇒ 「未记录」，**不是 0、不是空串、不是破折号**；
 *   · promptVersion 占位值 ⇒ 「未版本化」，与「未记录」区分。
 *
 * 验收级别：单测（纯函数 + 假 t）。不证明浏览器里真的这样渲染——
 * 渲染顺序与列宽由页面级用例与人工核对覆盖。
 */
import { describe, expect, it } from 'vitest';
import type { TFunction } from 'i18next';
import {
  PROMPT_VERSION_UNVERSIONED,
  formatStepCostMicroUsd,
  stepPromptVersionLabel,
} from '../pages/agent-sessions/stepCostLabel';

const LABELS: Record<string, string> = {
  'agents.step.costUnrecorded': '未记录',
  'agents.step.promptVersionUnrecorded': '未记录',
  'agents.step.promptVersionUnversioned': '未版本化',
};

const t = ((key: string) => LABELS[key] ?? key) as unknown as TFunction;

describe('formatStepCostMicroUsd（W40-6）', () => {
  it('有值 ⇒ 微美元换算成美元，固定 6 位小数', () => {
    expect(formatStepCostMicroUsd(7000, t)).toBe('0.007000');
    expect(formatStepCostMicroUsd(1, t)).toBe('0.000001');
    expect(formatStepCostMicroUsd(0, t)).toBe('0.000000');
  });

  it('NULL / undefined / 非法 ⇒ 「未记录」，绝不显示 0', () => {
    for (const value of [null, undefined, Number.NaN, -1] as const) {
      const out = formatStepCostMicroUsd(value, t);
      expect(out).toBe('未记录');
      expect(out).not.toBe('0.000000');
      expect(out).not.toBe('');
    }
  });
});

describe('stepPromptVersionLabel（W40-6）', () => {
  it('NULL / 空串 ⇒ 「未记录」', () => {
    expect(stepPromptVersionLabel(null, t)).toBe('未记录');
    expect(stepPromptVersionLabel(undefined, t)).toBe('未记录');
    expect(stepPromptVersionLabel('   ', t)).toBe('未记录');
  });

  it('占位值 ⇒ 「未版本化」（与「未记录」区分：一个是没记，一个是记了没版本）', () => {
    expect(stepPromptVersionLabel(PROMPT_VERSION_UNVERSIONED, t)).toBe('未版本化');
    expect(stepPromptVersionLabel(' unversioned ', t)).toBe('未版本化');
  });

  it('真实版本串 ⇒ 原样透传（不格式化、不改写）', () => {
    expect(stepPromptVersionLabel('h:9f3a1c2b4d5e', t)).toBe('h:9f3a1c2b4d5e');
    expect(stepPromptVersionLabel('v42', t)).toBe('v42');
  });
});
