/**
 * 模板编辑弹窗的 config 错误走本地化文案；编辑初值只隐藏导入时的内部声明。
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import TemplateEditModal from '../components/TemplateEditModal';
import { taskTemplatesApi, type TaskTemplate } from '../api/task-templates';
import { setLanguage } from '../i18n';

vi.mock('../api/task-templates', () => ({
  taskTemplatesApi: { update: vi.fn() },
}));

// jsdom 缺失 antd 依赖的浏览器 API（对齐 task-templates-page.test.tsx 先例）。
const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) {
  g.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}
if (!window.matchMedia) {
  window.matchMedia = ((q: string) => ({
    matches: false,
    media: q,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

const TEMPLATE = {
  id: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
  key: 'my-template',
  name: '我的自定义模板',
  description: '回归夹具',
  category: '备份',
  config: { triggerType: 'cron' },
  isOfficial: false,
  createdAt: '2026-10-22T00:00:00.000Z',
  updatedAt: '2026-10-22T00:00:00.000Z',
} as TaskTemplate;

const RUN_CONFIG = {
  triggerType: 'fixed_rate',
  fixedRate: 600,
  runtime: 'node',
  entrypoint: 'worker.js',
  maxRetry: 0,
  params: { choice: 'runtime', nested: { metadata: { skillManifest: 'ordinary value' } } },
};
const SKILL_MANIFEST = {
  version: '2.3.4',
  capabilities: ['filesystem'],
  params: { choice: { type: 'string', default: 'declared' } },
  entrypoints: ['declared.js'],
};

async function openConfigEditor(template: TaskTemplate) {
  render(<TemplateEditModal open template={template} onClose={() => {}} onSaved={() => {}} />);
  const dialog = await screen.findByRole('dialog');
  const configInput = dialog.querySelector<HTMLTextAreaElement>('#configText');
  if (!configInput) throw new Error('找不到 config 输入框');
  return { dialog, configInput };
}

async function saveAndReadAlert(configText: string): Promise<string> {
  render(
    <TemplateEditModal
      open
      template={TEMPLATE}
      onClose={() => {}}
      onSaved={() => {}}
    />,
  );
  const dialog = await screen.findByRole('dialog');
  const configInput = dialog.querySelector('#configText') as HTMLTextAreaElement | null;
  if (!configInput) throw new Error('找不到 config 输入框');
  fireEvent.change(configInput, { target: { value: configText } });
  fireEvent.click(within(dialog).getByRole('button', { name: /保\s*存/ }));

  await waitFor(() => {
    expect(dialog.querySelector('.ant-alert')).not.toBeNull();
  });
  return dialog.querySelector('.ant-alert')?.textContent ?? '';
}

describe('模板编辑 config 错误本地化', () => {
  beforeAll(async () => {
    await setLanguage('zh');
  });

  beforeEach(() => {
    vi.mocked(taskTemplatesApi.update).mockReset();
  });

  afterEach(() => {
    cleanup();
  });

  it('非法 JSON → 显示本地化的配置错误，不显示英文解析器文案', async () => {
    const alertText = await saveAndReadAlert('{');

    expect(alertText).toContain('配置不是合法 JSON 对象');
    expect(alertText).not.toMatch(
      /SyntaxError|Unexpected|JSON at position|end of JSON input|config must be an object/,
    );
    expect(taskTemplatesApi.update).not.toHaveBeenCalled();
  });

  it('JSON 非对象 → 显示本地化的 config 必须是对象，不显示英文硬编码', async () => {
    const alertText = await saveAndReadAlert('[]');

    expect(alertText).toContain('config 必须是对象');
    expect(alertText).not.toContain('config must be an object');
    expect(taskTemplatesApi.update).not.toHaveBeenCalled();
  });

  it('合法对象仍正常提交且不显示错误', async () => {
    vi.mocked(taskTemplatesApi.update).mockResolvedValue(TEMPLATE as never);
    render(
      <TemplateEditModal
        open
        template={TEMPLATE}
        onClose={() => {}}
        onSaved={() => {}}
      />,
    );
    const dialog = await screen.findByRole('dialog');
    const configInput = dialog.querySelector('#configText') as HTMLTextAreaElement | null;
    if (!configInput) throw new Error('找不到 config 输入框');
    fireEvent.change(configInput, { target: { value: '{}' } });
    fireEvent.click(within(dialog).getByRole('button', { name: /保\s*存/ }));

    await waitFor(() => {
      expect(taskTemplatesApi.update).toHaveBeenCalledWith(
        TEMPLATE.id,
        expect.objectContaining({ config: {} }),
      );
    });
    expect(dialog.querySelector('.ant-alert')).toBeNull();
  });

  it.each([
    { label: '普通模板', stored: RUN_CONFIG, editable: RUN_CONFIG },
    {
      label: '无内部声明的 metadata',
      stored: { ...RUN_CONFIG, metadata: { label: 'keep' } },
      editable: { ...RUN_CONFIG, metadata: { label: 'keep' } },
    },
    {
      label: '导入模板（移除空包装）',
      stored: { ...RUN_CONFIG, metadata: { skillManifest: SKILL_MANIFEST } },
      editable: RUN_CONFIG,
    },
    {
      label: '导入模板（保留旁支）',
      stored: { ...RUN_CONFIG, metadata: { label: 'keep', skillManifest: SKILL_MANIFEST } },
      editable: { ...RUN_CONFIG, metadata: { label: 'keep' } },
    },
  ])('$label 打开后直接提交 textarea 所示的 config', async ({ stored, editable }) => {
    const template = { ...TEMPLATE, config: structuredClone(stored) };
    vi.mocked(taskTemplatesApi.update).mockResolvedValue(template);
    const { dialog, configInput } = await openConfigEditor(template);
    expect(JSON.parse(configInput.value)).toEqual(editable);

    fireEvent.click(within(dialog).getByRole('button', { name: /保\s*存/ }));
    await waitFor(() => {
      expect(taskTemplatesApi.update).toHaveBeenCalledWith(TEMPLATE.id, {
        name: TEMPLATE.name,
        description: TEMPLATE.description,
        category: TEMPLATE.category,
        config: editable,
      });
    });
    expect(template.config).toEqual(stored);
  });

  it('用户在导入模板中手写 metadata 或未知字段时，原样提交给后端校验', async () => {
    const template = { ...TEMPLATE, config: { ...RUN_CONFIG, metadata: { skillManifest: SKILL_MANIFEST } } };
    vi.mocked(taskTemplatesApi.update).mockResolvedValue(template);
    const { dialog, configInput } = await openConfigEditor(template);
    const editedConfig = {
      ...RUN_CONFIG,
      metadata: { skillManifest: { version: '9.0.0' } },
      unknownField: 'synthetic input',
    };
    fireEvent.change(configInput, { target: { value: JSON.stringify(editedConfig) } });
    fireEvent.click(within(dialog).getByRole('button', { name: /保\s*存/ }));
    await waitFor(() => {
      expect(taskTemplatesApi.update).toHaveBeenCalledWith(
        TEMPLATE.id,
        expect.objectContaining({ config: editedConfig }),
      );
    });
  });
});
