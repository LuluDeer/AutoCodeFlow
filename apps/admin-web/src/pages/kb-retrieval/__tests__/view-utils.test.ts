import { describe, expect, it } from 'vitest';

import { parseDocIds, sliceSourceContext } from '../view-utils';

const UUID_A = '11111111-1111-4111-8111-111111111111';
const UUID_B = '22222222-2222-4222-8222-222222222222';

describe('kb-retrieval 前端纯函数', () => {
  it('sliceSourceContext：高亮区间与偏移逐字一致', () => {
    const content = '前缀内容。报销审批需附发票。后缀内容。';
    const start = content.indexOf('报销');
    const end = start + '报销审批需附发票。'.length;
    const slice = sliceSourceContext(content, start, end);
    expect(slice.hit).toBe('报销审批需附发票。');
    expect(slice.before).toContain('前缀内容。');
    expect(slice.after).toContain('后缀内容。');
    const whole = sliceSourceContext(content, 0, content.length);
    expect(whole.before + whole.hit + whole.after).toBe(content);
  });

  it('parseDocIds：空串/合法 UUID/非法输入三态分明', () => {
    expect(parseDocIds('')).toBeUndefined();
    expect(parseDocIds(`${UUID_A}, ${UUID_A}\n${UUID_B}`)).toEqual([UUID_A, UUID_B]);
    expect(parseDocIds('not-a-uuid')).toBeNull();
  });
});
