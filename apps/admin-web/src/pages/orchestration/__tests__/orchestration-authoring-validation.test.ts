/** R33 · 编排作者流纯校验：同图重复 nodeKey 前置拦截（不依赖后端 409）。 */
import { describe, expect, it } from 'vitest';
import i18n from '../../../i18n';
import {
  createEmptyNodeFormValues,
  duplicateNodeKeyError,
  validateNodeForm,
  type NodeFormValues,
} from '../components/graphAuthoringForm';

const t = i18n.getFixedT('zh');

function values(overrides: Partial<NodeFormValues> = {}): NodeFormValues {
  return { ...createEmptyNodeFormValues(), nodeKey: 'employee-b', nodeType: 'script', ...overrides };
}

describe('validateNodeForm · 同图重复 nodeKey 前置校验', () => {
  it('与已有 nodeKey 完全一致 → nodeKey 字段错误且无 payload', () => {
    const out = validateNodeForm(values({ nodeKey: 'employee-a' }), t, {
      existingNodeKeys: ['employee-a', 'approval-1'],
    });
    expect(out.payload).toBeUndefined();
    expect(out.errors.nodeKey).toContain('当前图已存在节点键「employee-a」');
  });

  it('去首尾空白后比较；大小写不同不算重复（与后端唯一性同口径）', () => {
    const spaced = validateNodeForm(values({ nodeKey: '  employee-a  ' }), t, {
      existingNodeKeys: ['employee-a'],
    });
    expect(spaced.errors.nodeKey).toContain('已存在');
    const caseOnly = validateNodeForm(values({ nodeKey: 'Employee-A' }), t, {
      existingNodeKeys: ['employee-a'],
    });
    expect(caseOnly.errors).toEqual({});
    expect(caseOnly.payload?.nodeKey).toBe('Employee-A');
  });

  it('不传 existingNodeKeys / 未重复 → 校验通过并生成 payload', () => {
    const out = validateNodeForm(values({ nodeKey: 'employee-b' }), t);
    expect(out.errors).toEqual({});
    expect(out.payload).toEqual({ nodeKey: 'employee-b', nodeType: 'script' });
  });

  it('duplicateNodeKeyError：空串或未重复返回 undefined，重复返回可展示文案', () => {
    expect(duplicateNodeKeyError('   ', ['employee-a'], t)).toBeUndefined();
    expect(duplicateNodeKeyError('new-key', ['employee-a'], t)).toBeUndefined();
    expect(duplicateNodeKeyError('employee-a', ['employee-a'], t)).toContain('employee-a');
  });
});
