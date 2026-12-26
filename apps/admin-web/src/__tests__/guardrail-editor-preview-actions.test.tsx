import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { ConfigProvider } from 'antd';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import * as api from '../api/guardrails';
import GuardrailEditor from '../pages/guardrails/GuardrailEditor';
import GuardrailPreview from '../pages/guardrails/GuardrailPreview';
import type { GuardrailPolicy } from '../pages/guardrails/types';
import { message } from '../utils/toast';

vi.mock('../api/guardrails', () => ({
  createGuardrailPolicy: vi.fn(),
  updateGuardrailPolicy: vi.fn(),
  evaluateGuardrail: vi.fn(),
  evaluateStructuredGuardrail: vi.fn(),
}));
vi.mock('../utils/toast', () => ({ message: { success: vi.fn(), error: vi.fn() } }));

const policy: GuardrailPolicy = {
  id: 'p1', name: '发布检查', description: '原说明', direction: 'output', action: 'block',
  enabled: true, priority: 7, builtin: false, createdByUserId: 'u1',
  createdAt: '2026-01-01', updatedAt: '2026-01-01',
  rules: [{ type: 'regex', pattern: '^draft', caseSensitive: true, label: '草稿' }],
};

beforeAll(() => {
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
});
afterAll(() => {
  vi.unstubAllGlobals();
});

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(api.createGuardrailPolicy).mockImplementation(async body => ({ ...policy, ...body }));
  vi.mocked(api.updateGuardrailPolicy).mockImplementation(async (id, body) => ({ ...policy, id, ...body }));
});

function renderPanel(panel: React.ReactNode) {
  return render(panel, {
    wrapper: ({ children }) => (
      <ConfigProvider virtual={false} theme={{ token: { motion: false } }}>{children}</ConfigProvider>
    ),
  });
}

function openEditor(value: GuardrailPolicy | null) {
  const callbacks = { onClose: vi.fn(), onSaved: vi.fn() };
  renderPanel(<GuardrailEditor open policy={value} {...callbacks} />);
  return callbacks;
}

function change(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

async function select(label: string, option: string, index = 0) {
  fireEvent.mouseDown(screen.getAllByRole('combobox', { name: label })[index]);
  fireEvent.click(await screen.findByRole('option', { name: option }));
}

async function submit(testId: string) {
  await act(async () => {
    fireEvent.click(screen.getByTestId(testId));
  });
}

const save = () => submit('guardrail-policy-save');
const evaluate = () => submit('guardrail-evaluate');

describe('护栏策略编辑', () => {
  it('关闭编辑抽屉后重新新建，不沿用未提交的名称或规则', () => {
    const props = { onClose: vi.fn(), onSaved: vi.fn() };
    const { rerender } = renderPanel(<GuardrailEditor open policy={policy} {...props} />);
    change('策略名称', '未保存');
    rerender(<GuardrailEditor open={false} policy={policy} {...props} />);
    rerender(<GuardrailEditor open policy={null} {...props} />);
    expect(screen.getByLabelText<HTMLInputElement>('策略名称').value).toBe('');
    expect(screen.getByLabelText<HTMLInputElement>('匹配模式').value).toBe('');
    expect(screen.getByText('关键词')).toBeTruthy();
    expect(api.updateGuardrailPolicy).not.toHaveBeenCalled();
  });

  it('逐项校验名称、模式和空规则列表，取消不提交', async () => {
    const { onClose, onSaved } = openEditor(null);
    change('策略名称', '  ');
    await save();
    expect(message.error).toHaveBeenLastCalledWith('请填写策略名称');
    change('策略名称', '检查');
    change('匹配模式', '  ');
    await save();
    expect(message.error).toHaveBeenLastCalledWith('关键词 / 正则规则必须填写匹配模式');
    fireEvent.click(screen.getByRole('button', { name: /移\s*除/ }));
    expect(screen.queryByLabelText('匹配模式')).toBeNull();
    await save();
    expect(message.error).toHaveBeenLastCalledWith('至少配置一条规则');
    fireEvent.click(screen.getByRole('button', { name: /取\s*消/ }));
    expect(onClose).toHaveBeenCalledOnce();
    expect(api.createGuardrailPolicy).not.toHaveBeenCalled();
    expect(onSaved).not.toHaveBeenCalled();
  });

  it('创建时保留关键词和替换文本的空格，但不提交内置规则的旧模式', async () => {
    const { onSaved } = openEditor(null);
    change('策略名称', '  输出保护  ');
    change('说明', '  公开消息  ');
    await select('作用方向', '输出');
    await select('命中动作', '脱敏');
    change('匹配模式', ' draft ');
    change('替换文本', ' [隐藏] ');
    change('规则标签', '  草稿  ');
    fireEvent.click(screen.getByLabelText('区分大小写'));
    fireEvent.click(screen.getByRole('button', { name: '添加规则' }));
    fireEvent.change(screen.getAllByLabelText('匹配模式')[1], { target: { value: 'old' } });
    await select('规则类型', 'PII', 1);
    expect(screen.getAllByLabelText('匹配模式')[1].hasAttribute('disabled')).toBe(true);
    expect(screen.getAllByLabelText('区分大小写')[1].hasAttribute('disabled')).toBe(true);
    await save();
    expect(onSaved).toHaveBeenCalledOnce();
    expect(api.createGuardrailPolicy).toHaveBeenCalledWith({
      name: '输出保护', description: '公开消息', direction: 'output', action: 'redact',
      enabled: true, priority: 0,
      rules: [
        { type: 'keyword', pattern: ' draft ', replacement: ' [隐藏] ', label: '草稿', caseSensitive: true },
        { type: 'pii', caseSensitive: false },
      ],
    });
    expect(message.success).toHaveBeenCalledWith('护栏策略已创建');
  });

  it('编辑失败时保留草稿，重试成功才通知父组件', async () => {
    vi.mocked(api.updateGuardrailPolicy).mockRejectedValueOnce(new Error('策略冲突'));
    const { onSaved } = openEditor(policy);
    expect(screen.getByDisplayValue('^draft')).toBe(screen.getByLabelText('匹配模式'));
    change('匹配模式', '^review');
    change('说明', '  ');
    await save();
    expect(message.error).toHaveBeenCalledWith('策略冲突');
    expect(onSaved).not.toHaveBeenCalled();
    expect(message.success).not.toHaveBeenCalled();
    await save();
    expect(onSaved).toHaveBeenCalledOnce();
    expect(api.updateGuardrailPolicy).toHaveBeenLastCalledWith('p1', {
      name: '发布检查', description: null, direction: 'output', action: 'block',
      enabled: true, priority: 7,
      rules: [{ type: 'regex', pattern: '^review', caseSensitive: true, label: '草稿' }],
    });
    expect(message.success).toHaveBeenCalledWith('护栏策略已保存');
  });

  it('内置策略锁定规则，仅提交开关和优先级', async () => {
    const { onSaved } = openEditor({ ...policy, builtin: true, rules: [{ type: 'secret' }] });
    expect(screen.getByText(/内置策略仅允许修改/)).toBeTruthy();
    for (const label of ['策略名称', '说明', '匹配模式', '替换文本', '规则标签']) {
      expect(screen.getByLabelText(label).hasAttribute('disabled')).toBe(true);
    }
    expect(screen.getByRole('button', { name: '添加规则' }).hasAttribute('disabled')).toBe(true);
    fireEvent.click(screen.getByLabelText('启用'));
    change('优先级', '12');
    await save();
    expect(onSaved).toHaveBeenCalledOnce();
    expect(api.updateGuardrailPolicy).toHaveBeenCalledWith('p1', { enabled: false, priority: 12 });
  });
});

describe('护栏评估预览', () => {
  it('按输出方向记录文本命中、展示拦截详情，失败清空结果，重置恢复默认请求', async () => {
    vi.mocked(api.evaluateGuardrail)
      .mockResolvedValueOnce({
        action: 'block', blocked: true, output: '[已阻止]',
        hits: [{ policyId: 'p1', policyName: '发布检查', action: 'block', ruleLabel: '草稿', excerpt: 'draft' }],
      })
      .mockRejectedValueOnce(new Error('评估中断'))
      .mockResolvedValueOnce({ action: 'allow', blocked: false, output: 'ok', hits: [] });
    renderPanel(<GuardrailPreview />);
    change('待检测文本', 'draft v1');
    await select('内容方向', '输出');
    fireEvent.click(screen.getByLabelText('记录命中'));
    await evaluate();
    expect(screen.getByText('已拦截')).toBeTruthy();
    expect(api.evaluateGuardrail).toHaveBeenCalledWith({ text: 'draft v1', direction: 'output', persist: true });
    expect(screen.getByDisplayValue('[已阻止]')).toBe(screen.getByLabelText('输出文本'));
    const table = within(screen.getByRole('table'));
    for (const name of ['发布检查', '拦截', '草稿', 'draft']) {
      expect(table.getByRole('cell', { name })).toBeTruthy();
    }
    await evaluate();
    expect(message.error).toHaveBeenCalledWith('评估中断');
    expect(screen.queryByLabelText('输出文本')).toBeNull();
    expect(screen.queryByRole('table')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /重\s*置/ }));
    expect(screen.queryByDisplayValue('draft v1')).toBeNull();
    change('待检测文本', 'ok');
    await evaluate();
    expect(screen.getByText('未命中任何规则')).toBeTruthy();
    expect(api.evaluateGuardrail).toHaveBeenLastCalledWith({ text: 'ok', direction: 'input', persist: false });
    expect(screen.getByText('放行')).toBeTruthy();
  });

  it('结构化容器拒绝非法 JSON 和非对象，修正后提交对象并展示脱敏结果和错误', async () => {
    const redacted = { Authorization: '[隐藏]' };
    vi.mocked(api.evaluateStructuredGuardrail)
      .mockResolvedValueOnce({ action: 'redact', blocked: false, redacted, redactedKeys: ['Authorization'], hits: [] })
      .mockResolvedValueOnce({ action: 'allow', blocked: false, redacted: {}, redactedKeys: [], hits: [] })
      .mockRejectedValueOnce(new Error('容器评估失败'));
    renderPanel(<GuardrailPreview />);
    fireEvent.click(screen.getByText('结构化容器'));
    expect(screen.queryByLabelText('记录命中')).toBeNull();
    await select('容器类型', 'HTTP 头（headers）');
    for (const value of ['{', '[]', 'null']) {
      change('容器 JSON', value);
      expect(screen.queryByText(/容器 JSON 解析失败/)).toBeNull();
      await evaluate();
      expect(screen.getByText(/容器 JSON 解析失败/)).toBeTruthy();
    }
    expect(api.evaluateStructuredGuardrail).not.toHaveBeenCalled();
    const record = { Authorization: '示例' };
    change('容器 JSON', JSON.stringify(record));
    await evaluate();
    expect(screen.getByText('Authorization')).toBeTruthy();
    expect(api.evaluateStructuredGuardrail).toHaveBeenCalledWith({ kind: 'headers', record, direction: 'input' });
    const output = screen.getByLabelText<HTMLTextAreaElement>('脱敏后 JSON');
    expect(JSON.parse(output.value)).toEqual(redacted);
    expect(output.readOnly).toBe(true);
    change('容器 JSON', '{}');
    await evaluate();
    expect(screen.getByText('无脱敏路径')).toBeTruthy();
    expect(screen.queryByText('Authorization')).toBeNull();
    await evaluate();
    expect(message.error).toHaveBeenCalledWith('容器评估失败');
    expect(screen.queryByLabelText('脱敏后 JSON')).toBeNull();
    expect(api.evaluateGuardrail).not.toHaveBeenCalled();
  });
});
