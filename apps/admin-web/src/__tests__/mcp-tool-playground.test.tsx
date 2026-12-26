import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { ConfigProvider } from 'antd';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLanguage } from '../i18n';
import {
  McpToolPlaygroundDrawer,
  type McpCachedToolItem,
  type McpPlaygroundTarget,
} from '../pages/mcp-servers/McpToolPlaygroundDrawer';

// jsdom 不自带 ResizeObserver，antd v6 Tabs / Segmented 依赖 @rc-component/resize-observer
if (typeof globalThis.ResizeObserver === 'undefined') {
  class ResizeObserverStub {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  globalThis.ResizeObserver =
    ResizeObserverStub as unknown as typeof ResizeObserver;
}

const { http, toast, copyTextMock } = vi.hoisted(() => ({
  http: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
  toast: { success: vi.fn(), error: vi.fn() },
  copyTextMock: vi.fn(),
}));

vi.mock('../api/client', () => ({ client: http }));
vi.mock('../utils/toast', () => ({ message: toast }));
vi.mock('../utils/clipboard', () => ({ copyText: copyTextMock }));

const RICH_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  required: ['query', 'mode', 'limit'],
  properties: {
    query: {
      type: 'string',
      description: '检索关键词',
      minLength: 2,
    },
    mode: {
      type: 'string',
      enum: ['fast', 'deep'],
      description: '检索模式',
    },
    limit: {
      type: 'integer',
      minimum: 1,
      maximum: 100,
      default: 20,
      description: '返回条数上限',
    },
    includeArchived: {
      type: 'boolean',
      description: '是否包含归档记录',
    },
    tags: {
      type: 'array',
      items: { type: 'string' },
      description: '过滤标签数组',
    },
    metadata: {
      type: 'object',
      properties: {
        tenant: { type: 'string', default: 'default-tenant' },
      },
      description: '附加元信息对象',
    },
  },
};

const COMPACT_TOOL_TARGET: McpPlaygroundTarget = {
  serverId: 'srv-001',
  serverName: 'GitOps MCP',
  name: 'search_issues',
  description: '按条件检索问题单',
  readOnlyHint: true,
  trustedReadOnly: true,
};

function renderDrawer(
  props: Partial<React.ComponentProps<typeof McpToolPlaygroundDrawer>> = {},
) {
  const onClose = props.onClose ?? vi.fn();
  const target =
    'target' in props ? props.target ?? null : COMPACT_TOOL_TARGET;
  return {
    onClose,
    ...render(
      <ConfigProvider>
        <McpToolPlaygroundDrawer
          target={target}
          onClose={onClose}
          tool={props.tool}
          trustReadOnlyAnnotations={props.trustReadOnlyAnnotations}
        />
      </ConfigProvider>,
    ),
  };
}

describe('McpToolPlaygroundDrawer — MCP 工具在线 Schema 检查与安全演练台', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    copyTextMock.mockResolvedValue(true);
    await act(async () => {
      await setLanguage('zh');
    });
  });

  afterEach(async () => {
    cleanup();
    await act(async () => {
      await setLanguage('zh');
    });
  });

  it('从检索表紧凑项打开时自动拉取服务器详情，按 inputSchema 生成全类型表单并完成自动填充与校验', async () => {
    http.get.mockResolvedValueOnce({
      id: 'srv-001',
      name: 'GitOps MCP',
      url: 'https://mcp.example.invalid/stream',
      enabled: true,
      status: 'connected',
      trustReadOnlyAnnotations: true,
      authRequired: false,
      toolsCache: [
        {
          name: 'search_issues',
          description: '按条件检索问题单（支持过滤与排序）',
          inputSchema: RICH_SCHEMA,
          readOnlyHint: true,
        },
      ],
    });

    renderDrawer();

    // 自动调用 GET /api/mcp-servers/:id 补齐完整 Schema
    await waitFor(() => {
      expect(http.get).toHaveBeenCalledWith(
        '/mcp-servers/srv-001',
        expect.objectContaining({ skipGlobalToast: true }),
      );
    });

    // 全类型字段行已渲染，必填项标红
    expect(await screen.findByTestId('mcp-field-row-query')).toBeTruthy();
    expect(screen.getByTestId('mcp-field-row-mode')).toBeTruthy();
    expect(screen.getByTestId('mcp-field-row-limit')).toBeTruthy();
    expect(screen.getByTestId('mcp-field-row-includeArchived')).toBeTruthy();
    expect(screen.getByTestId('mcp-field-row-tags')).toBeTruthy();
    expect(screen.getByTestId('mcp-field-row-metadata')).toBeTruthy();

    // 初始为空对象，实时校验条应提示缺少 3 个必填项（query / mode / limit）
    const statusBar = screen.getByTestId('mcp-validation-status-bar');
    expect(within(statusBar).getByText('3 项校验异常')).toBeTruthy();
    expect(within(statusBar).getByText('query')).toBeTruthy();
    expect(within(statusBar).getByText('mode')).toBeTruthy();
    expect(within(statusBar).getByText('limit')).toBeTruthy();

    // 一键「自动填充示例参数」后全部字段填满且校验转绿
    fireEvent.click(screen.getByTestId('mcp-autofill-sample-btn'));
    await waitFor(() => {
      expect(within(statusBar).getByText('参数校验通过')).toBeTruthy();
    });
    expect(toast.success).toHaveBeenCalledWith('已根据 Schema 自动填充示例参数');

    // JSON-RPC 片段实时包含生成的合法参数（default: 20、enum 首项 fast 等）
    const jsonRpcPre = screen.getByTestId('mcp-snippet-jsonrpc');
    const parsedPayload = JSON.parse(jsonRpcPre.textContent || '{}');
    expect(parsedPayload.jsonrpc).toBe('2.0');
    expect(parsedPayload.method).toBe('tools/call');
    expect(parsedPayload.params.name).toBe('search_issues');
    expect(parsedPayload.params.arguments).toMatchObject({
      query: 'sample_query',
      mode: 'fast',
      limit: 20,
      includeArchived: true,
      tags: ['sample_tags_1'],
      metadata: { tenant: 'default-tenant' },
    });

    // 清空按钮可将参数重置回 {} 并重新显示必填缺口
    fireEvent.click(screen.getByTestId('mcp-clear-args-btn'));
    await waitFor(() => {
      expect(within(statusBar).getByText('3 项校验异常')).toBeTruthy();
    });
  });

  it('支持表单模式与原始 JSON 模式实时双向同步，并实时拦截语法/数组/对象/类型与越界错误', async () => {
    const inlineTool: McpCachedToolItem = {
      name: 'search_issues',
      description: '检索工具',
      inputSchema: RICH_SCHEMA,
      readOnlyHint: true,
    };

    renderDrawer({ tool: inlineTool });

    // 传入完整 tool 时无需触发额外详情请求
    expect(http.get).not.toHaveBeenCalled();

    // 1. 表单模式修改 string / boolean / array / object
    const queryInput = await screen.findByTestId('mcp-input-query');
    fireEvent.change(queryInput, { target: { value: 'deploy' } });

    const boolSwitch = screen.getByTestId('mcp-input-includeArchived');
    fireEvent.click(boolSwitch);

    // array 字段输入非法 JSON → 实时显示语法错误
    const tagsTextarea = screen.getByTestId('mcp-input-tags');
    fireEvent.change(tagsTextarea, { target: { value: '[broken' } });
    expect(
      within(screen.getByTestId('mcp-field-row-tags')).getByText(
        'JSON 格式错误，请检查语法',
      ),
    ).toBeTruthy();

    // array 字段输入对象而非数组 → 实时提示类型不匹配
    fireEvent.change(tagsTextarea, { target: { value: '{"wrong": true}' } });
    expect(
      within(screen.getByTestId('mcp-field-row-tags')).getByText(
        '类型不匹配：需要 JSON 数组（[ ... ]）',
      ),
    ).toBeTruthy();

    // 修正为合法数组
    fireEvent.change(tagsTextarea, { target: { value: '["prod", "p1"]' } });

    // object 字段输入数组而非对象 → 实时提示类型不匹配
    const metaTextarea = screen.getByTestId('mcp-input-metadata');
    fireEvent.change(metaTextarea, { target: { value: '[1, 2]' } });
    expect(
      within(screen.getByTestId('mcp-field-row-metadata')).getByText(
        '类型不匹配：需要 JSON 对象（{ ... }）',
      ),
    ).toBeTruthy();

    // 修正为合法对象
    fireEvent.change(metaTextarea, {
      target: { value: '{"tenant": "acme"}' },
    });

    // 表单模式修改 integer 字段（含 min/max 约束），实时校验数值边界
    const limitInput = screen.getByTestId('mcp-input-limit');
    fireEvent.change(limitInput, { target: { value: '15' } });
    fireEvent.blur(limitInput);

    // 2. 切换至「原始 JSON」模式，应已实时同步上方所有表单修改
    fireEvent.click(screen.getByText('原始 JSON'));
    const rawEditor = (await screen.findByTestId(
      'mcp-raw-json-editor',
    )) as HTMLTextAreaElement;
    expect(JSON.parse(rawEditor.value)).toEqual({
      query: 'deploy',
      limit: 15,
      includeArchived: true,
      tags: ['prod', 'p1'],
      metadata: { tenant: 'acme' },
    });

    // 3. 在原始 JSON 模式下输入非对象根值（数组）与越界数值/错误枚举，校验器实时告警
    fireEvent.change(rawEditor, { target: { value: '["not-an-object"]' } });
    expect(
      screen.getByText('顶层参数必须是 JSON 对象（{ ... }），不能为数组或基础类型。'),
    ).toBeTruthy();

    fireEvent.change(rawEditor, {
      target: {
        value: JSON.stringify({
          query: 'release',
          mode: 'invalid_mode',
          limit: 999,
          extraField: true,
        }),
      },
    });
    const statusBar = screen.getByTestId('mcp-validation-status-bar');
    expect(within(statusBar).getByText(/不在允许枚举范围内/)).toBeTruthy();
    expect(within(statusBar).getByText(/必须 <= 100/)).toBeTruthy();
    expect(
      within(statusBar).getByText(/additionalProperties = false/),
    ).toBeTruthy();

    // 4. 在原始 JSON 模式下改为完全合法对象，切回表单模式后表单控件反向实时同步
    fireEvent.change(rawEditor, {
      target: {
        value: JSON.stringify({
          query: 'synced-from-json',
          mode: 'deep',
          limit: 42,
          includeArchived: false,
          tags: ['alpha'],
          metadata: { tenant: 'beta' },
        }),
      },
    });
    await waitFor(() => {
      expect(within(statusBar).getByText('参数校验通过')).toBeTruthy();
    });

    fireEvent.click(screen.getByText('表单模式'));
    expect(
      (await screen.findByTestId<HTMLInputElement>('mcp-input-query')).value,
    ).toBe('synced-from-json');
    expect(
      screen.getByTestId<HTMLTextAreaElement>('mcp-input-tags').value,
    ).toContain('"alpha"');
    expect(
      screen.getByTestId<HTMLTextAreaElement>('mcp-input-metadata').value,
    ).toContain('"beta"');
  });

  it('安全边界卡片准确区分只读可信免审、高危破坏性强审批、未授信只读与停用服务器状态', async () => {
    // 场景 A：高危破坏性 + 外部世界交互
    const destructiveTarget: McpPlaygroundTarget = {
      serverId: 'srv-danger',
      serverName: 'Cloud Infra MCP',
      name: 'delete_cluster',
      description: '销毁指定 Kubernetes 集群',
      inputSchema: { type: 'object', properties: {} },
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        openWorldHint: true,
        idempotentHint: false,
      },
    };
    const { rerender } = renderDrawer({ target: destructiveTarget });

    const securityCard = await screen.findByTestId('mcp-security-boundary-card');
    expect(within(securityCard).getByText('高风险 · 破坏性需审批')).toBeTruthy();
    expect(
      within(screen.getByTestId('mcp-security-cell-destructiveHint')).getByText(
        '破坏性 · 强制审批',
      ),
    ).toBeTruthy();
    expect(
      within(screen.getByTestId('mcp-security-cell-openWorldHint')).getByText(
        '外部世界交互',
      ),
    ).toBeTruthy();
    expect(
      within(screen.getByTestId('mcp-security-cell-agentPolicy')).getByText(
        '已纳管 · 高危强审批闸门',
      ),
    ).toBeTruthy();

    // 场景 B：只读安全 + 授信免审
    rerender(
      <ConfigProvider>
        <McpToolPlaygroundDrawer
          target={{
            ...destructiveTarget,
            name: 'list_clusters',
            annotations: {
              readOnlyHint: true,
              destructiveHint: false,
              openWorldHint: false,
            },
            trustReadOnlyAnnotations: true,
          }}
          onClose={vi.fn()}
        />
      </ConfigProvider>,
    );
    expect(
      await within(securityCard).findByText('低风险 · 只读安全'),
    ).toBeTruthy();
    expect(
      within(screen.getByTestId('mcp-security-cell-readOnlyHint')).getByText(
        '只读安全',
      ),
    ).toBeTruthy();
    expect(
      within(screen.getByTestId('mcp-security-cell-agentPolicy')).getByText(
        '已纳管 · 可信只读免审',
      ),
    ).toBeTruthy();

    // 场景 C：只读注解但未授信 → fail-closed 仍需审批
    rerender(
      <ConfigProvider>
        <McpToolPlaygroundDrawer
          target={{
            ...destructiveTarget,
            name: 'read_secret_meta',
            annotations: { readOnlyHint: true },
            trustReadOnlyAnnotations: false,
          }}
          onClose={vi.fn()}
        />
      </ConfigProvider>,
    );
    expect(
      within(screen.getByTestId('mcp-security-cell-agentPolicy')).getByText(
        '已纳管 · 未授信需审批',
      ),
    ).toBeTruthy();

    // 场景 D：服务器停用 → 未纳管
    rerender(
      <ConfigProvider>
        <McpToolPlaygroundDrawer
          target={{
            ...destructiveTarget,
            name: 'disabled_tool',
            serverEnabled: false,
          }}
          onClose={vi.fn()}
        />
      </ConfigProvider>,
    );
    expect(
      within(screen.getByTestId('mcp-security-cell-agentPolicy')).getByText(
        '未纳管 · 服务器已停用',
      ),
    ).toBeTruthy();
  });

  it('生成多端调用片段（JSON-RPC / 工作台数字员工提示 / acf CLI）、复制剪贴板动效与原始 Schema 折叠预览', async () => {
    renderDrawer({
      target: {
        serverId: 'srv-42',
        serverName: 'Observability MCP',
        name: 'query_metrics',
        description: '查询指标趋势',
        inputSchema: {
          type: 'object',
          required: ['metric'],
          properties: {
            metric: { type: 'string', example: 'cpu_usage_ratio' },
          },
        },
        readOnlyHint: true,
      },
    });

    // 自动填充示例参数
    fireEvent.click(await screen.findByTestId('mcp-autofill-sample-btn'));

    // Tab 1：JSON-RPC tools/call + 复制按钮动效
    const copyJsonRpcBtn = screen.getByTestId('mcp-copy-jsonrpc');
    expect(copyJsonRpcBtn.getAttribute('data-copied')).toBe('false');
    fireEvent.click(copyJsonRpcBtn);
    await waitFor(() => {
      expect(copyTextMock).toHaveBeenCalledWith(
        expect.stringContaining('"method": "tools/call"'),
      );
      expect(copyJsonRpcBtn.getAttribute('data-copied')).toBe('true');
    });
    expect(toast.success).toHaveBeenCalledWith('已复制到剪贴板');

    // Tab 2：AutoCodeFlow 工作台数字员工提示模板
    fireEvent.click(screen.getByRole('tab', { name: /工作台数字员工提示/ }));
    const workbenchPre = await screen.findByTestId('mcp-snippet-workbench');
    expect(workbenchPre.textContent).toContain('Observability MCP');
    expect(workbenchPre.textContent).toContain('srv-42');
    expect(workbenchPre.textContent).toContain('query_metrics');
    expect(workbenchPre.textContent).toContain('call_mcp_tool');
    expect(workbenchPre.textContent).toContain('cpu_usage_ratio');

    // Tab 3：acf CLI 排查/调用参考片段
    fireEvent.click(screen.getByRole('tab', { name: /acf CLI 排查\/调用/ }));
    const cliPre = await screen.findByTestId('mcp-snippet-cli');
    expect(cliPre.textContent).toContain("acf mcp probe 'srv-42'");
    expect(cliPre.textContent).toContain(
      "acf mcp tools --server 'srv-42' -q 'query_metrics' --json",
    );
    expect(cliPre.textContent).toContain('/mcp-servers/srv-42/invoke');
    expect(cliPre.textContent).toContain('cpu_usage_ratio');

    // 展开原始 JSON Schema 折叠预览
    fireEvent.click(screen.getByText('原始 JSON Schema 预览'));
    const rawSchemaCode = await screen.findByTestId('mcp-raw-schema-code');
    expect(rawSchemaCode.textContent).toContain('"cpu_usage_ratio"');
  });

  it('详情加载失败展示错误与重试恢复，工具漂移缺失时提示告警，无参数工具展示友好空态', async () => {
    http.get
      .mockRejectedValueOnce(new Error('网关超时'))
      .mockResolvedValueOnce({
        id: 'srv-001',
        name: 'GitOps MCP',
        enabled: true,
        toolsCache: [{ name: 'other_tool', description: null, inputSchema: {} }],
      });

    renderDrawer();

    // 首次失败显示错误横幅
    expect(await screen.findByText('加载 MCP 服务器详情失败')).toBeTruthy();
    expect(screen.getByText('网关超时')).toBeTruthy();

    // 点击重试后返回成功但工具不在缓存中 → 展示漂移缺失警告 + 无参数空态
    fireEvent.click(screen.getByRole('button', { name: /重\s*试/ }));
    expect(
      await screen.findByText('未在服务器最新缓存中找到该工具'),
    ).toBeTruthy();
    expect(screen.getByText('无输入参数')).toBeTruthy();
  });

  it('切换到英文界面后完整渲染英文文案与英文工作台提示模板', async () => {
    await act(async () => {
      await setLanguage('en');
    });

    renderDrawer({
      target: {
        serverId: 'srv-en',
        serverName: 'Docs MCP',
        name: 'get_page',
        description: 'Fetch a documentation page',
        inputSchema: {
          type: 'object',
          required: ['slug'],
          properties: {
            slug: { type: 'string', description: 'Document slug' },
          },
        },
        annotations: { readOnlyHint: true, openWorldHint: true },
        trustReadOnlyAnnotations: true,
      },
    });

    expect(
      await screen.findByText('Online Schema Inspector & Security Playground'),
    ).toBeTruthy();
    expect(
      screen.getByText('Security Boundary & Governance Policy'),
    ).toBeTruthy();
    expect(screen.getByText('Low Risk · Read-only Safe')).toBeTruthy();
    expect(screen.getByText('Open-world External')).toBeTruthy();
    expect(screen.getByText('Governed · Trusted Read-only Exempt')).toBeTruthy();
    expect(screen.getByText('Auto-fill Sample')).toBeTruthy();

    fireEvent.click(
      screen.getByRole('tab', { name: /Workbench Employee Prompt/ }),
    );
    const workbenchPre = await screen.findByTestId('mcp-snippet-workbench');
    expect(workbenchPre.textContent).toContain(
      'Please invoke MCP tool `get_page` on server "Docs MCP"',
    );
  });

  it('源码规范守卫：严禁使用 transition: all 与 antd v6 已弃用 prop', () => {
    const drawerPath = resolve(
      __dirname,
      '../pages/mcp-servers/McpToolPlaygroundDrawer.tsx',
    );
    const src = readFileSync(drawerPath, 'utf-8');
    expect(src).not.toMatch(/transition\s*:\s*['"`]?all\b/i);
    expect(src).not.toMatch(/<Collapse\.Panel\b/);
    expect(src).not.toMatch(/<Tabs\.TabPane\b/);
    expect(src).not.toMatch(/\bbodyStyle\s*=/);
  });
});
