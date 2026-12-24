/**
 * W6-6：提示词变量提取（前端预览层）单测。
 *
 * 只钉三件事——去重与顺序、转义占位、非法变量名；权威值永远以服务端
 * 返回的 variables 为准（见 ../variables.ts 头注）。
 */
import { describe, expect, it } from 'vitest';

import { extractPromptVariables } from '../variables';

describe('extractPromptVariables', () => {
  it('去重并按首次出现顺序返回', () => {
    expect(extractPromptVariables('{{b}} {{a}} {{b}}')).toEqual(['b', 'a']);
  });

  it('转义占位不计入变量名', () => {
    expect(extractPromptVariables('{{a}} \\{{raw}}')).toEqual(['a']);
  });

  it('非法变量名不是占位符（不做表达式求值）', () => {
    expect(extractPromptVariables('{{a.b}} {{1x}} {{ x-y }}')).toEqual([]);
  });

  it('两侧空白容忍，下划线开头的变量名合法', () => {
    expect(extractPromptVariables('{{  a  }} {{ _b1 }}')).toEqual(['a', '_b1']);
  });
});
