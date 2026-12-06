/**
 * 回归：模型接入编辑器的「打开即回填」必须在 Modal 内的 <Form> **挂载之后**发生。
 *
 * ## 缺陷（真栈 1440 实测）
 *
 * 旧实现 `openEditor()` 在 `setEditing(...)` 之后**同步**调用
 * `form.setFieldsValue(...)`。而 `<Modal destroyOnHidden>` 关闭态不渲染内容：
 * `@rc-component/dialog` 的 `DialogWrap` 用 `useState(visible)` 初始化
 * `animatedVisible`，首次 `open=true` 的那次提交里它仍是 false → 直接返回
 * null，Form 要到**下一次提交**才挂载（`useEffect` 里
 * `setAnimatedVisible(true)` 触发的重渲染）。于是：
 *
 *   ① `setFieldsValue` 打在「未连接任何 Form」的实例上 →
 *      `Warning: Instance created by useForm is not connected to any Form element.`
 *   ② 值先写进 form store，但开发态 `main.tsx` 的 `<React.StrictMode>` 会把
 *      Field 重挂载一次：卸载时 `preserve={false}` 把 store 里的值重置回
 *      `initialValues`（此处为空）→ 重挂载读到空值 ⇒ **弹窗全空**。
 *
 * jsdom 单测此前没抓住它，是因为既有用例**没有包 StrictMode**：没有那次
 * Field 卸载，值侥幸留在 store 里。本文件按 `main.tsx` 的形态
 * `<React.StrictMode>` 渲染，旧代码在这里**必然失败**。
 *
 * ## 本文件钉住
 *
 *  ① 新增态：id/baseUrl/model 空、maxTokens=4096、timeoutMs=60000、
 *     enabled=true、supportsVideo=false、apiKey 空。
 *  ② 编辑态：既有行逐字段回填（含 label/baseUrl/maxTokens/timeoutMs），
 *     apiKey 显示 `***`，且开关**反映该行**（用 enabled=false /
 *     supportsVideo=true 的行，证明不是「默认值恰好相同」）。
 *  ③ 全程 console 无 `useForm ... not connected` 告警。
 *  ④ 「编辑 → 关闭 → 新增」不残留：新增态必须清空该行的
 *     id/label/baseUrl/model/apiKey 并回到 4096/60000/开/关。
 *  ⑤ 弹窗正文限高可滚（390×844 下 11 个字段不再把 footer 挤出视口）。
 */
import { StrictMode } from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import AiProvidersSettings from '../pages/settings/AiProvidersSettings';
import { aiApi } from '../api/ai';

// 隔离 api 层（底层 axios client 会拉起拦截器）；只留本页用到的四个方法。
vi.mock('../api/ai', () => ({
  aiApi: {
    listProviders: vi.fn(),
    saveProvider: vi.fn(),
    deleteProvider: vi.fn(),
    assignRoute: vi.fn(),
  },
}));

// jsdom 缺 antd Table/Select/Modal 依赖的浏览器 API，先行补齐。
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

/**
 * 首行故意用「非默认」的能力位：enabled=false / supportsVideo=true。
 * 若实现只是把默认值（enabled=true / supportsVideo=false）留在表单里，
 * ② 的断言就会失败——回填必须真的来自该行。
 */
const providerRow = (over: Record<string, unknown> = {}) => ({
  id: 'qwen-vl',
  label: 'Qwen VL',
  transport: 'openai' as const,
  baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
  model: 'qwen-vl-max',
  maxTokens: 8192,
  timeoutMs: 120000,
  supportsVideo: true,
  enabled: false,
  hasApiKey: true,
  legacy: false,
  ...over,
});

const view = (providers: unknown[]) => ({
  providers,
  errors: [],
  routes: {
    analysis: { provider: '', model: '', maxTokens: '', timeoutMs: '' },
    agent: { provider: '', model: '', maxTokens: '', timeoutMs: '' },
    video: { provider: '', model: '', maxTokens: '', timeoutMs: '' },
  },
});

/** antd 双汉字按钮自动插空格，textContent 归一化后再匹配（既有先例）。 */
const findBtn = (root: ParentNode, text: string): HTMLButtonElement | null =>
  (Array.from(root.querySelectorAll('button')) as HTMLButtonElement[]).find(
    (b) => (b.textContent ?? '').replace(/\s/g, '') === text,
  ) ?? null;

const fieldIn = (labelText: string): HTMLElement => {
  const items = Array.from(document.querySelectorAll('.ant-modal .ant-form-item')) as HTMLElement[];
  const item = items.find((el) =>
    (el.querySelector('.ant-form-item-label')?.textContent ?? '').includes(labelText),
  );
  expect(item, `未找到表单字段：${labelText}`).toBeTruthy();
  return item!;
};

const inputIn = (labelText: string): HTMLInputElement => {
  const input = fieldIn(labelText).querySelector('input') as HTMLInputElement;
  expect(input, `字段 ${labelText} 内未找到 input`).toBeTruthy();
  return input;
};

/** antd Switch 渲染为 `button[role=switch]`，开合状态在 aria-checked 上。 */
const switchIn = (labelText: string): HTMLElement => {
  const sw = fieldIn(labelText).querySelector('.ant-switch') as HTMLElement;
  expect(sw, `字段 ${labelText} 内未找到 Switch`).toBeTruthy();
  return sw;
};

const modalOkBtn = (): HTMLButtonElement => {
  const btns = Array.from(
    document.querySelectorAll('.ant-modal-footer button'),
  ) as HTMLButtonElement[];
  expect(btns.length).toBeGreaterThan(0);
  return btns[btns.length - 1];
};

const modalCancelBtn = (): HTMLButtonElement => {
  const btns = Array.from(
    document.querySelectorAll('.ant-modal-footer button'),
  ) as HTMLButtonElement[];
  expect(btns.length).toBeGreaterThan(0);
  return btns[0];
};

/** 采集 console.error / console.warn 文案（antd dev 告警走 console.error）。 */
let consoleLines: string[] = [];
let errSpy: ReturnType<typeof vi.spyOn>;
let warnSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.mocked(aiApi.listProviders).mockReset().mockResolvedValue(view([providerRow()]) as never);
  vi.mocked(aiApi.saveProvider).mockReset().mockResolvedValue(view([providerRow()]) as never);
  vi.mocked(aiApi.deleteProvider).mockReset().mockResolvedValue(view([]) as never);
  vi.mocked(aiApi.assignRoute).mockReset().mockResolvedValue(view([providerRow()]) as never);
  document.body.querySelectorAll('.ant-message-notice').forEach((el) => el.remove());

  consoleLines = [];
  errSpy = vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
    consoleLines.push(args.map((a) => String(a)).join(' '));
  });
  warnSpy = vi.spyOn(console, 'warn').mockImplementation((...args: unknown[]) => {
    consoleLines.push(args.map((a) => String(a)).join(' '));
  });
});

afterEach(() => {
  errSpy.mockRestore();
  warnSpy.mockRestore();
  cleanup();
  document.body.querySelectorAll('.ant-message-notice').forEach((el) => el.remove());
});

const unconnectedWarnings = (): string[] =>
  consoleLines.filter((line) => /useForm/i.test(line) && /not connected/i.test(line));

describe('AiProvidersSettings：编辑器打开即回填（StrictMode 下）', () => {
  it('① 新增：默认值回填，且无 useForm 未连接告警', async () => {
    render(
      <StrictMode>
        <AiProvidersSettings />
      </StrictMode>,
    );
    await screen.findByText('qwen-vl');

    fireEvent.click(findBtn(document.body, '接入模型')!);
    await waitFor(() => expect(document.querySelector('.ant-modal-container')).toBeTruthy());

    expect(inputIn('标识').value).toBe('');
    expect(inputIn('baseUrl').value).toBe('');
    expect(inputIn('模型名').value).toBe('');
    expect(inputIn('输出令牌上限').value).toBe('4096');
    expect(inputIn('超时（毫秒）').value).toBe('60000');
    expect(inputIn('API Key').value).toBe('');
    expect(switchIn('启用').getAttribute('aria-checked')).toBe('true');
    expect(switchIn('该模型支持视频输入').getAttribute('aria-checked')).toBe('false');

    // 旧实现：setFieldsValue 打在未挂载的 form 实例上 → 这条会失败
    expect(unconnectedWarnings(), unconnectedWarnings().join('\n')).toEqual([]);
  });

  it('② 编辑：逐字段回填该行（含开关/apiKey=***），且无 useForm 未连接告警', async () => {
    render(
      <StrictMode>
        <AiProvidersSettings />
      </StrictMode>,
    );
    await screen.findByText('qwen-vl');

    const editBtn = findBtn(document.body, '编辑');
    expect(editBtn, '未找到行内「编辑」按钮').toBeTruthy();
    fireEvent.click(editBtn!);
    await waitFor(() => expect(document.querySelector('.ant-modal-container')).toBeTruthy());

    // 标题是「编辑」而不是「接入模型」
    expect(document.querySelector('.ant-modal-title')?.textContent).toBe('编辑');

    expect(inputIn('标识').value).toBe('qwen-vl');
    expect(inputIn('显示名').value).toBe('Qwen VL');
    expect(inputIn('baseUrl').value).toBe('https://dashscope.aliyuncs.com/compatible-mode/v1');
    expect(inputIn('模型名').value).toBe('qwen-vl-max');
    expect(inputIn('输出令牌上限').value).toBe('8192');
    expect(inputIn('超时（毫秒）').value).toBe('120000');
    // 密钥读面只有 hasApiKey 布尔：编辑器里必须是掩码 ***
    expect(inputIn('API Key').value).toBe('***');
    // 开关必须反映该行（首行 enabled=false / supportsVideo=true）
    expect(switchIn('启用').getAttribute('aria-checked')).toBe('false');
    expect(switchIn('该模型支持视频输入').getAttribute('aria-checked')).toBe('true');

    expect(unconnectedWarnings(), unconnectedWarnings().join('\n')).toEqual([]);
  });

  it('③ 新增 → 取消 → 编辑：不残留上一轮的值，保存 payload 仍带该行 id', async () => {
    render(
      <StrictMode>
        <AiProvidersSettings />
      </StrictMode>,
    );
    await screen.findByText('qwen-vl');

    // 先开新增并改一个字段（模拟用户输入后取消）
    fireEvent.click(findBtn(document.body, '接入模型')!);
    await waitFor(() => expect(document.querySelector('.ant-modal-container')).toBeTruthy());
    fireEvent.change(inputIn('输出令牌上限'), { target: { value: '777' } });
    fireEvent.click(modalCancelBtn());

    // 再开编辑：必须是该行的值，不是上一轮残留的 777
    fireEvent.click(findBtn(document.body, '编辑')!);
    await waitFor(() => expect(inputIn('标识').value).toBe('qwen-vl'));
    expect(inputIn('输出令牌上限').value).toBe('8192');
    expect(inputIn('显示名').value).toBe('Qwen VL');

    // 保存 payload 语义不变：编辑态带上该行 id 与掩码密钥
    fireEvent.click(modalOkBtn());
    await waitFor(() => expect(aiApi.saveProvider).toHaveBeenCalledTimes(1));
    const payload = vi.mocked(aiApi.saveProvider).mock.calls[0][0];
    expect(payload.id).toBe('qwen-vl');
    expect(payload.apiKey).toBe('***');
    expect(payload.maxTokens).toBe(8192);
    expect(payload.enabled).toBe(false);
    expect(payload.supportsVideo).toBe(true);
  });

  it('④ 编辑 → 取消 → 新增：新增态清空该行文本并回默认值（反方向不残留）', async () => {
    render(
      <StrictMode>
        <AiProvidersSettings />
      </StrictMode>,
    );
    await screen.findByText('qwen-vl');

    // 先开编辑：文本字段全部非空（qwen-vl / Qwen VL / dashscope / qwen-vl-max）
    fireEvent.click(findBtn(document.body, '编辑')!);
    await waitFor(() => expect(inputIn('标识').value).toBe('qwen-vl'));
    expect(inputIn('baseUrl').value).toBe('https://dashscope.aliyuncs.com/compatible-mode/v1');

    // 取消后开新增：不能残留上一轮编辑的值
    fireEvent.click(modalCancelBtn());
    fireEvent.click(findBtn(document.body, '接入模型')!);
    await waitFor(() =>
      expect(document.querySelector('.ant-modal-title')?.textContent).toBe('接入模型'),
    );

    expect(inputIn('标识').value).toBe('');
    expect(inputIn('显示名').value).toBe('');
    expect(inputIn('baseUrl').value).toBe('');
    expect(inputIn('模型名').value).toBe('');
    expect(inputIn('API Key').value).toBe('');
    expect(inputIn('输出令牌上限').value).toBe('4096');
    expect(inputIn('超时（毫秒）').value).toBe('60000');
    expect(switchIn('启用').getAttribute('aria-checked')).toBe('true');
    expect(switchIn('该模型支持视频输入').getAttribute('aria-checked')).toBe('false');
    expect(unconnectedWarnings(), unconnectedWarnings().join('\n')).toEqual([]);
  });

  it('⑤ 弹窗正文限高可滚（390×844 下 footer 不被裁）', async () => {
    render(
      <StrictMode>
        <AiProvidersSettings />
      </StrictMode>,
    );
    await screen.findByText('qwen-vl');

    fireEvent.click(findBtn(document.body, '接入模型')!);
    await waitFor(() => expect(document.querySelector('.ant-modal-body')).toBeTruthy());

    const body = document.querySelector('.ant-modal-body') as HTMLElement;
    // P2（390×844 真栈）：11 个字段把弹窗撑到 872 > 844，footer 被裁 16px。
    // body 必须限高 + 内部滚动，footer 才能留在视口内。
    expect(body.style.maxHeight).toBe('calc(100dvh - 240px)');
    expect(body.style.overflowY).toBe('auto');
  });
});
