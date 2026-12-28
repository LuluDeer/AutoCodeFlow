// @vitest-environment jsdom
/**
 * FEAT-SOP-VISUAL-FLOW 回归与交互测试：
 *  - InteractiveFlowGraph：Kahn 拓扑分层布局、环路安全降级、LR/TB 切换、缩放（50%–160%）/适应画布、
 *    节点类型差异化渲染（含人工审批闸门虚线框）、运行态流动虚线连线与 prefers-reduced-motion 降级、
 *    点击节点展开右侧检查卡片（配置/上下游跳转/告警）；
 *  - sopValidate API & 适配器：POST /sop/validate、POST /orchestration-graphs/validate、
 *    GET /orchestration-graphs/:id/export、export→validate 组合与编排图导出转换；
 *  - SopValidateDrawer：开抽屉自动干跑校验、通过/警告/阻断横幅、步骤图问题节点高亮、
 *    画布节点 ↔ 下方诊断明细双向定位、一键复制校验报告、失败重试与 sopId 自动装配。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { setLanguage } from '../i18n';
import { client } from '../api/client';
import { sopsApi } from '../api/sops';
import {
  assembleSopMarkdown,
  buildFlowGraphFromOrchestrationExport,
  exportOrchestrationGraph,
  parseSopMarkdownToFlow,
  validateOrchestrationGraph,
  validateOrchestrationGraphById,
  validateSopMarkdown,
  type FlowEdge,
  type FlowNode,
  type OrchestrationGraphExport,
  type ValidateOrchestrationGraphResult,
  type ValidateSopResult,
} from '../api/sopValidate';
import { InteractiveFlowGraph } from '../components/visual-flow/InteractiveFlowGraph';
import { SopValidateDrawer } from '../components/visual-flow/SopValidateDrawer';
import * as clipboard from '../utils/clipboard';
import { message as toastMessage } from '../utils/toast';

const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) {
  g.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}
if (!window.matchMedia) {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: (query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }),
  });
}

const SAMPLE_DAG_NODES: FlowNode[] = [
  {
    id: 'n-start',
    label: '工单触发入口',
    subtitle: 'Webhook Event',
    kind: 'trigger',
    status: 'succeeded',
    config: { source: 'jira-webhook' },
  },
  {
    id: 'n-script',
    label: '拉取变更清单',
    subtitle: 'bash · git-diff',
    kind: 'script',
    status: 'succeeded',
    config: { runtime: 'bash', timeoutSec: 60 },
  },
  {
    id: 'n-emp',
    label: '安全评审数字员工',
    subtitle: 'sec-reviewer',
    kind: 'employee',
    status: 'running',
    config: { employeeId: 'emp-sec-01' },
  },
  {
    id: 'n-approve',
    label: '生产发布人工审批',
    subtitle: 'Release Manager',
    kind: 'approval',
    status: 'waiting',
    config: { approvers: ['release-lead'] },
    diagnostics: [
      {
        id: 'd-warn-1',
        severity: 'warning',
        code: 'SLA_LONG',
        message: '审批 SLA 超过 24 小时，建议设置超时升级人',
      },
    ],
  },
  {
    id: 'n-merge',
    label: '发布结论汇合',
    subtitle: 'join: all',
    kind: 'merge',
    status: 'pending',
    config: { joinPolicy: 'all' },
  },
];

const SAMPLE_DAG_EDGES: FlowEdge[] = [
  { id: 'e-1', source: 'n-start', target: 'n-script', status: 'succeeded' },
  { id: 'e-2', source: 'n-start', target: 'n-emp', label: '安全分支', animated: true },
  { id: 'e-3', source: 'n-script', target: 'n-approve', label: 'diffs > 0' },
  { id: 'e-4', source: 'n-emp', target: 'n-approve', condition: 'risk=medium', status: 'running' },
  { id: 'e-5', source: 'n-approve', target: 'n-merge', label: 'approved' },
];

const SAMPLE_SOP_MARKDOWN = `---
target:
  application: billing-sync
  runtime: node
capabilities:
  - http
acceptance:
  - kind: command
    run: npm run verify
constraints:
  maxDurationSec: 300
  allowedDomains:
    - api.example.com
---

## 1. 拉取账单数据
\`\`\`bash
curl https://api.example.com/v1/bills
\`\`\`

## 2. 财务人工审批确认
高金额账单需要财务负责人人工审批确认后方可继续。

## 3. 条件分支校验
如果存在差异则回滚，否则继续同步。

## 4. 通知数字员工复核
委派财务数字员工完成最终复核。
`;

beforeEach(async () => {
  vi.restoreAllMocks();
  vi.spyOn(clipboard, 'copyText').mockResolvedValue(true);
  vi.spyOn(toastMessage, 'success').mockImplementation(() => (() => {}) as never);
  vi.spyOn(toastMessage, 'error').mockImplementation(() => (() => {}) as never);
  await setLanguage('zh');
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('InteractiveFlowGraph — 拓扑布局、动效降级与节点交互检查', () => {
  it('正确计算 Kahn 拓扑分层并支持 LR/TB 切换、缩放夹紧（50%–160%）与适应画布', () => {
    const { container } = render(
      <InteractiveFlowGraph
        nodes={SAMPLE_DAG_NODES}
        edges={SAMPLE_DAG_EDGES}
        title="发布编排拓扑"
      />,
    );

    const root = screen.getByTestId('interactive-flow-graph');
    expect(root.getAttribute('data-direction')).toBe('LR');
    expect(root.getAttribute('data-has-cycle')).toBe('false');
    expect(root.getAttribute('data-layer-count')).toBe('4');

    // 验证分层单调递增：start(0) -> script/emp(1) -> approve(2) -> merge(3)
    expect(screen.getByTestId('vflow-node-n-start').getAttribute('data-node-layer')).toBe('0');
    expect(screen.getByTestId('vflow-node-n-script').getAttribute('data-node-layer')).toBe('1');
    expect(screen.getByTestId('vflow-node-n-emp').getAttribute('data-node-layer')).toBe('1');
    expect(screen.getByTestId('vflow-node-n-approve').getAttribute('data-node-layer')).toBe('2');
    expect(screen.getByTestId('vflow-node-n-merge').getAttribute('data-node-layer')).toBe('3');

    // 验证人工审批闸门虚线框、运行态流动虚线边与条件标签气泡
    expect(screen.getByTestId('vflow-approval-gate-n-approve')).toBeTruthy();
    expect(screen.getByTestId('vflow-edge-animated-e-2')).toBeTruthy();
    expect(screen.getByTestId('vflow-edge-animated-e-4')).toBeTruthy();
    expect(screen.getByTestId('vflow-edge-label-e-2').textContent).toContain('安全分支');
    expect(screen.getByTestId('vflow-edge-label-e-4').textContent).toContain('risk=medium');

    // 验证样式块严格包含 prefers-reduced-motion 降级且零 transition: all
    const styleText = container.querySelector('style')?.textContent ?? '';
    expect(styleText).toContain('@media (prefers-reduced-motion: reduce)');
    expect(styleText).not.toMatch(/transition\s*:\s*all/i);
    expect(styleText).not.toMatch(/transition-property\s*:\s*all/i);

    // 切换布局方向 LR -> TB -> LR
    const toggleBtn = screen.getByTestId('vflow-toggle-direction');
    fireEvent.click(toggleBtn);
    expect(root.getAttribute('data-direction')).toBe('TB');
    fireEvent.click(toggleBtn);
    expect(root.getAttribute('data-direction')).toBe('LR');

    // 缩放上下界 50% – 160%
    const zoomIn = screen.getByTestId('vflow-zoom-in');
    const zoomOut = screen.getByTestId('vflow-zoom-out');
    const zoomVal = screen.getByTestId('vflow-zoom-value');
    expect(zoomVal.textContent).toBe('100%');

    for (let i = 0; i < 8; i += 1) fireEvent.click(zoomIn);
    expect(zoomVal.textContent).toBe('160%');

    for (let i = 0; i < 12; i += 1) fireEvent.click(zoomOut);
    expect(zoomVal.textContent).toBe('50%');

    // 适应画布恢复可用缩放
    fireEvent.click(screen.getByTestId('vflow-fit'));
    expect(zoomVal.textContent).toBe('100%');
  });

  it('遇到有环图与自环时安全降级排版且不死循环，并渲染环路告警徽标', () => {
    const cyclicNodes: FlowNode[] = [
      { id: 'a', label: '步骤 A', kind: 'script' },
      { id: 'b', label: '步骤 B', kind: 'employee' },
      { id: 'c', label: '步骤 C', kind: 'condition' },
    ];
    const cyclicEdges: FlowEdge[] = [
      { id: 'e-ab', source: 'a', target: 'b' },
      { id: 'e-bc', source: 'b', target: 'c' },
      { id: 'e-ca', source: 'c', target: 'a', label: '重试回环' },
      { id: 'e-bb', source: 'b', target: 'b', label: '自检' },
    ];

    render(<InteractiveFlowGraph nodes={cyclicNodes} edges={cyclicEdges} />);

    const root = screen.getByTestId('interactive-flow-graph');
    expect(root.getAttribute('data-has-cycle')).toBe('true');
    expect(screen.getByTestId('vflow-cycle-badge')).toBeTruthy();
    expect(screen.getByTestId('vflow-node-a')).toBeTruthy();
    expect(screen.getByTestId('vflow-node-b')).toBeTruthy();
    expect(screen.getByTestId('vflow-node-c')).toBeTruthy();
    expect(screen.getByTestId('vflow-edge-e-ca').getAttribute('data-edge-back')).toBe('true');
  });

  it('点击任意节点展开右侧精简检查卡片，展示配置、上下游依赖跳转与告警，并支持英文切换', async () => {
    const onSelect = vi.fn();
    render(
      <InteractiveFlowGraph
        nodes={SAMPLE_DAG_NODES}
        edges={SAMPLE_DAG_EDGES}
        onSelectNode={onSelect}
      />,
    );

    expect(screen.queryByTestId('vflow-inspector')).toBeNull();

    // 点击审批节点
    fireEvent.click(screen.getByTestId('vflow-node-n-approve'));
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ id: 'n-approve' }));

    const inspector = screen.getByTestId('vflow-inspector');
    expect(inspector.textContent).toContain('生产发布人工审批');
    expect(inspector.textContent).toContain('release-lead');
    expect(inspector.textContent).toContain('SLA_LONG');

    // 点击下游依赖标签跳转选中汇合节点
    const downstreamChip = within(inspector).getByText(/发布结论汇合/);
    fireEvent.click(downstreamChip);
    expect(screen.getByTestId('vflow-inspector').textContent).toContain('joinPolicy');

    // 切换英文后检查界面文案自适应
    await act(async () => {
      await setLanguage('en');
    });
    expect(screen.getByTestId('vflow-inspector').textContent).toContain('Dependencies');
    expect(screen.getByTestId('vflow-inspector').textContent).toContain('Node Configuration');

    // 关闭检查卡片
    fireEvent.click(screen.getByTestId('vflow-inspector-close'));
    expect(screen.queryByTestId('vflow-inspector')).toBeNull();
  });
});

describe('sopValidate API 与编排图导出适配器', () => {
  it('调用真实的 SOP 与编排图 validate / export HTTP 端点', async () => {
    const postSpy = vi.spyOn(client, 'post');
    const getSpy = vi.spyOn(client, 'get');

    const mockSopRes: ValidateSopResult = {
      valid: true,
      contentHash: 'abcdef1234567890',
      errors: [],
      warnings: [],
      parsedMeta: null,
    };
    postSpy.mockResolvedValueOnce(mockSopRes);

    const sopRes = await validateSopMarkdown({
      markdownContent: SAMPLE_SOP_MARKDOWN,
      slug: 'billing-sync',
    });
    expect(sopRes.valid).toBe(true);
    expect(postSpy).toHaveBeenCalledWith(
      '/sop/validate',
      { markdownContent: SAMPLE_SOP_MARKDOWN, slug: 'billing-sync' },
      undefined,
    );

    const mockExport: OrchestrationGraphExport = {
      schemaVersion: '1.0',
      exportedAt: '2026-12-26T12:00:00.000Z',
      graph: {
        id: 'graph-1',
        name: 'release-pipeline',
        version: 2,
        ownerEmployeeId: 'emp-1',
        status: 'active',
        dedupeKey: 'release-pipeline',
        spec: {},
        inputSchema: {},
      },
      nodes: [
        {
          nodeKey: 'fetch',
          nodeType: 'script',
          joinPolicy: null,
          config: { cmd: 'git status' },
          slaMs: 30000,
          maxAttempts: 2,
        },
        {
          nodeKey: 'review',
          nodeType: 'human_approval',
          joinPolicy: null,
          config: { role: 'admin' },
          slaMs: null,
          maxAttempts: 1,
        },
      ],
      edges: [
        {
          fromNodeKey: 'fetch',
          toNodeKey: 'review',
          branchKey: 'ok',
          condition: { exitCode: 0 },
          inputMapping: {},
        },
      ],
    };

    const mockOrchValidate: ValidateOrchestrationGraphResult = {
      valid: false,
      errors: [
        {
          code: 'ORCH_NODE_CONFIG_INVALID',
          path: 'nodes[1].config',
          message: '缺少审批人配置',
        },
      ],
      warnings: [],
      summary: {
        nodeCount: 2,
        edgeCount: 1,
        rootNodeKeys: ['fetch'],
        topologicalOrder: ['fetch', 'review'],
        hasCycle: false,
      },
    };

    getSpy.mockResolvedValueOnce(mockExport);
    postSpy.mockResolvedValueOnce(mockOrchValidate);

    const exported = await exportOrchestrationGraph('graph-1');
    expect(exported.graph.id).toBe('graph-1');
    expect(getSpy).toHaveBeenCalledWith('/orchestration-graphs/graph-1/export', undefined);

    const validated = await validateOrchestrationGraph({
      name: exported.graph.name,
      nodes: exported.nodes,
      edges: exported.edges,
    });
    expect(validated.valid).toBe(false);
    expect(postSpy).toHaveBeenCalledWith(
      '/orchestration-graphs/validate',
      expect.objectContaining({ name: 'release-pipeline' }),
      undefined,
    );

    // 验证组合接口 validateOrchestrationGraphById
    getSpy.mockResolvedValueOnce(mockExport);
    postSpy.mockResolvedValueOnce(mockOrchValidate);
    const combined = await validateOrchestrationGraphById('graph-1');
    expect(combined.exported.nodes).toHaveLength(2);
    expect(combined.validation.errors).toHaveLength(1);

    // 验证编排图导出转换器把 nodes[1] 错误精准挂到审批节点
    const flow = buildFlowGraphFromOrchestrationExport(mockExport, mockOrchValidate, {
      fetch: 'succeeded',
    });
    expect(flow.nodes[0]).toMatchObject({ id: 'fetch', kind: 'script', status: 'succeeded' });
    expect(flow.nodes[1]).toMatchObject({ id: 'review', kind: 'approval', status: 'failed' });
    expect(flow.nodes[1].diagnostics).toHaveLength(1);
    expect(flow.edges[0].condition).toBe('exitCode=0');
  });

  it('assembleSopMarkdown 与 parseSopMarkdownToFlow 准确识别步骤、审批闸门与行号诊断', () => {
    const assembled = assembleSopMarkdown({
      frontMatterJson: { capabilities: ['http'], acceptance: [{ kind: 'command', run: 'echo ok' }] },
      bodyMarkdown: '## 1. 执行脚本\n```bash\necho ok\n```',
    });
    expect(assembled).toContain('---\ncapabilities:');
    expect(assembled).toContain('## 1. 执行脚本');

    const parsed = parseSopMarkdownToFlow(
      SAMPLE_SOP_MARKDOWN,
      {
        valid: false,
        contentHash: '1234567890abcdef',
        errors: [
          {
            code: 'SOP_SCAN_EXEC01',
            message: '检测到 curl 管道执行远程脚本',
            line: 18,
          },
        ],
        warnings: [
          {
            code: 'SOP_CAPABILITY_NETWORK_UNDECLARED',
            message: '建议声明 http 或 browser',
          },
        ],
        parsedMeta: {
          target: { application: 'billing-sync', runtime: 'node' },
          capabilities: ['http'],
          acceptanceCount: 1,
          allowedDomains: ['api.example.com'],
          maxDurationSec: 300,
          clarification: null,
          scanSummary: '1 critical, 0 warn',
          scannedLines: 14,
        },
      },
      true,
    );

    // 应包含契约节点 + 4 个正文步骤 + 验收门禁节点
    expect(parsed.nodes.length).toBeGreaterThanOrEqual(6);
    expect(parsed.nodes.some((n) => n.kind === 'approval')).toBe(true);
    expect(parsed.nodes.some((n) => n.kind === 'condition')).toBe(true);
    expect(parsed.nodes.some((n) => n.kind === 'employee')).toBe(true);
    expect(parsed.nodes.some((n) => n.kind === 'end')).toBe(true);

    // 第 18 行错误应精确落在步骤 1（拉取账单数据）并标红
    const step1 = parsed.nodes.find((n) => n.label.includes('拉取账单数据'));
    expect(step1?.status).toBe('failed');
    expect(step1?.diagnostics?.[0]?.code).toBe('SOP_SCAN_EXEC01');
  });
});

describe('SopValidateDrawer — 端到端静态校验、问题节点高亮定位与报告复制', () => {
  it('打开抽屉即调用 POST /sop/validate，高亮问题节点，支持点击节点定位错误与一键复制报告', async () => {
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const mockResult: ValidateSopResult = {
      valid: false,
      contentHash: '9f86d081884c7d659a2feaa0c55ad015',
      matchesRemoteHash: false,
      errors: [
        {
          code: 'SOP_SCAN_EXEC01',
          message: '禁止直接通过管道执行远程脚本',
          line: 18,
        },
      ],
      warnings: [
        {
          code: 'SOP_SCAN_NET01',
          message: '第 21 行：检测到未声明的网络请求',
        },
      ],
      parsedMeta: {
        target: { application: 'billing-sync', runtime: 'node' },
        capabilities: ['http'],
        acceptanceCount: 1,
        allowedDomains: ['api.example.com'],
        maxDurationSec: 300,
        clarification: { owner: 'human', maxRounds: 3 },
        scanSummary: 'critical=1 warn=1 info=0',
        scannedLines: 16,
      },
    };

    const postSpy = vi.spyOn(client, 'post').mockResolvedValueOnce(mockResult);
    const onValidated = vi.fn();

    render(
      <SopValidateDrawer
        open
        onClose={() => {}}
        markdown={SAMPLE_SOP_MARKDOWN}
        slug="billing-sync"
        title="账单同步 SOP"
        onValidated={onValidated}
      />,
    );

    await waitFor(() => {
      expect(postSpy).toHaveBeenCalledWith(
        '/sop/validate',
        { markdownContent: SAMPLE_SOP_MARKDOWN, slug: 'billing-sync' },
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      );
    });

    // 顶部结论横幅与统计徽标
    const banner = await screen.findByTestId('sop-validate-banner');
    expect(banner.textContent).toContain('发现 1 项阻断错误');
    expect(banner.textContent).toContain('sha256:9f86d08188');
    expect(screen.getByTestId('sop-validate-remote-hash').textContent).toContain('与远端哈希存在差异');
    expect(onValidated).toHaveBeenCalledWith(mockResult);

    // 上半区流程图中，第 1 步应标红（1 错误）并带问题徽标
    const step1Node = screen.getByTestId('vflow-node-sop-step-1');
    expect(step1Node.getAttribute('data-node-status')).toBe('failed');
    expect(step1Node.getAttribute('data-node-errors')).toBe('1');
    expect(screen.getByTestId('vflow-node-diag-badge-sop-step-1').textContent).toBe('!1');

    // 点击审批步骤节点（带第 21 行告警），下方对应诊断条目高亮激活
    const step2Node = screen.getByTestId('vflow-node-sop-step-2');
    fireEvent.click(step2Node);
    const warnRow = screen.getByTestId('sop-diag-item-warn-0-SOP_SCAN_NET01');
    expect(warnRow.getAttribute('data-diag-active')).toBe('true');

    // 反向点击下方错误条目，上方流程节点选中态切回 step 1
    const errRow = screen.getByTestId('sop-diag-item-err-0-SOP_SCAN_EXEC01');
    fireEvent.click(errRow);
    expect(screen.getByTestId('vflow-node-sop-step-1').getAttribute('aria-pressed')).toBe('true');

    // 一键复制校验报告
    fireEvent.click(screen.getByTestId('sop-validate-copy-report'));
    await waitFor(() => {
      expect(clipboard.copyText).toHaveBeenCalledTimes(1);
    });
    const copied = vi.mocked(clipboard.copyText).mock.calls[0][0];
    expect(copied).toContain('SOP 静态校验报告');
    expect(copied).toContain('SOP_SCAN_EXEC01');
    expect(copied).toContain('9f86d081884c7d659a2feaa0c55ad015');
    expect(toastMessage.success).toHaveBeenCalled();

    // 零 AntD 6 弃用控制台告警
    const deprecationCalls = consoleErrorSpy.mock.calls.filter((args) =>
      args.some((arg) => typeof arg === 'string' && /deprecated/i.test(arg)),
    );
    expect(deprecationCalls).toEqual([]);
  });

  it('校验接口异常时展示清晰错误态并支持一键重试，且支持仅传 sopId 自动加载', async () => {
    vi.spyOn(sopsApi, 'get').mockResolvedValue({
      id: 'sop-42',
      slug: 'nightly-audit',
      title: '夜间巡检',
      currentVersion: '1.0.0',
      status: 'draft',
      applicationId: null,
      frontMatterJson: {
        capabilities: ['filesystem'],
        acceptance: [{ kind: 'command', run: 'echo ok' }],
      },
      bodyMarkdown: '## 1. 检查磁盘\n运行 df -h',
      createdBy: 'user:1',
      createdAt: '2026-12-26T00:00:00.000Z',
      updatedAt: '2026-12-26T00:00:00.000Z',
    });

    const postSpy = vi
      .spyOn(client, 'post')
      .mockRejectedValueOnce(new Error('Network down'))
      .mockResolvedValueOnce({
        valid: true,
        contentHash: 'cleanhash1234567890',
        errors: [],
        warnings: [],
        parsedMeta: {
          target: null,
          capabilities: ['filesystem'],
          acceptanceCount: 1,
          allowedDomains: [],
          maxDurationSec: null,
          clarification: null,
          scanSummary: 'clean',
          scannedLines: 2,
        },
      } satisfies ValidateSopResult);

    render(<SopValidateDrawer open onClose={() => {}} sopId="sop-42" />);

    // 首次失败展示错误横幅与重试按钮
    const errorAlert = await screen.findByTestId('sop-validate-error-alert');
    expect(errorAlert.textContent).toContain('Network down');

    // 点击重试后成功渲染通过横幅
    fireEvent.click(screen.getByTestId('sop-validate-retry'));
    const banner = await screen.findByTestId('sop-validate-banner');
    expect(banner.textContent).toContain('校验全部通过');
    expect(postSpy).toHaveBeenCalledTimes(2);
  });
});
