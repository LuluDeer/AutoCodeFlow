// @vitest-environment jsdom
/**
 * FEAT-SOP-PLAYGROUND-DRYRUN 回归与交互测试：
 *  - YAML frontmatter 自动解析（标题、能力域、声明能力、参数与默认值、预计步骤/耗时）与模板变量发现；
 *  - 步骤清单渲染与高风险高亮（「人工审批闸门」与「写操作/命令」标记 + 风险筛选）；
 *  - 动态参数表单（必填标红、默认值预填、恢复默认）与实时结构化启动指令预览（含一键复制成功/失败反馈）；
 *  - 交互式前置准备检查清单 + 阻断/就绪校验提示；
 *  - 顶部一键切换「可视化流程预览」（复用 InteractiveFlowGraph）且保留参数/勾选态；
 *  - 点击「在工作台启动执行 / Launch in Workbench」触发 onLaunchInWorkbench(prompt, params) 或导航 /workbench?starter=...；
 *  - sopId 自动加载与失败重试、POST /sop/validate 静态干跑校验、中英双语切换与暗色主题渲染。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { ConfigProvider, theme as antdTheme } from 'antd';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { setLanguage } from '../i18n';
import { client } from '../api/client';
import { sopsApi, type Sop } from '../api/sops';
import type { ValidateSopResult } from '../api/sopValidate';
import { SopInteractiveRunnerModal } from '../components/sop/SopInteractiveRunnerModal';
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

const RICH_SOP_MARKDOWN = `---
title: 生产环境灰度发布 SOP
slug: prod-canary-release
domain: release-ops
target:
  application: billing-api
  runtime: node20
capabilities:
  - http
  - filesystem
estimatedSteps: 4
estimatedDuration: 15m
parameters:
  - name: service_name
    label: 目标服务
    type: string
    required: true
    default: billing-api
    description: 需要发布的服务名称
  - name: release_ticket
    label: 变更工单号
    type: string
    required: true
    placeholder: CHG-2026-001
  - name: rollout_percent
    label: 灰度比例
    type: number
    required: false
    default: 20
  - name: dry_run
    label: 仅演练
    type: boolean
    required: false
    default: true
prerequisites:
  - 已完成 CI 冒烟测试并生成制品镜像
constraints:
  maxDurationSec: 900
  allowedDomains:
    - deploy.internal.corp
acceptance:
  - kind: command
    run: curl -fsS https://deploy.internal.corp/health
---

# 生产环境灰度发布 SOP

## 1. 拉取变更清单与健康检查
读取目标服务 {{service_name}} 当前版本与告警状态，确认集群基线稳定（目标环境 {{target_cluster=prod-cn-1}}）。

## 2. 发布负责人人工审批确认
提交本次变更单 {{release_ticket}} 与灰度方案，等待发布负责人人工审批闸门签核通过后再继续。

## 3. 执行灰度切换命令
调用部署流水线修改配置并下发灰度流量：
\`\`\`bash
kubectl apply -f deploy/{{service_name}}-canary.yaml
curl -X POST https://deploy.internal.corp/rollout -d '{"percent":20}'
\`\`\`

## 4. 验收与健康指标复核
检查错误率与 P99 延迟，确认所有验收项通过。
`;

function LocationProbe() {
  const location = useLocation();
  return (
    <div data-testid="location-probe">
      {`${location.pathname}${location.search}`}
    </div>
  );
}

describe('SopInteractiveRunnerModal (FEAT-SOP-PLAYGROUND-DRYRUN)', () => {
  beforeEach(async () => {
    vi.restoreAllMocks();
    await act(async () => {
      await setLanguage('zh');
    });
  });

  afterEach(() => {
    cleanup();
  });

  it('解析 YAML frontmatter、模板变量并高亮人工审批闸门与写操作/命令步骤', () => {
    render(
      <SopInteractiveRunnerModal
        open
        onClose={vi.fn()}
        markdown={RICH_SOP_MARKDOWN}
      />,
    );

    expect(screen.getByTestId('sop-runner-title').textContent).toContain(
      '生产环境灰度发布 SOP',
    );
    expect(screen.getByTestId('sop-runner-slug-tag').textContent).toContain(
      'prod-canary-release',
    );
    expect(screen.getByTestId('sop-runner-domain-tag').textContent).toContain(
      'release-ops',
    );
    expect(screen.getByTestId('sop-runner-cap-http')).toBeTruthy();
    expect(screen.getByTestId('sop-runner-cap-filesystem')).toBeTruthy();
    expect(screen.getByTestId('sop-runner-steps-count').textContent).toContain(
      '预计 4 步',
    );
    expect(
      screen.getByTestId('sop-runner-approval-count').textContent,
    ).toContain('1 处审批闸门');
    expect(screen.getByTestId('sop-runner-write-count').textContent).toContain(
      '1 处写操作/命令',
    );

    // Step 2 highlighted as Approval Gate; Step 3 highlighted as Write / Command
    const step2 = screen.getByTestId('sop-runner-step-2');
    expect(step2.getAttribute('data-has-approval')).toBe('true');
    expect(screen.getByTestId('sop-runner-step-2-approval-tag')).toBeTruthy();

    const step3 = screen.getByTestId('sop-runner-step-3');
    expect(step3.getAttribute('data-has-write')).toBe('true');
    expect(screen.getByTestId('sop-runner-step-3-write-tag')).toBeTruthy();

    // Default parameter values pre-filled & template placeholder discovered
    expect(
      (screen.getByTestId('sop-runner-input-service_name') as HTMLInputElement)
        .value,
    ).toBe('billing-api');
    expect(
      (
        screen.getByTestId(
          'sop-runner-input-rollout_percent',
        ) as HTMLInputElement
      ).value,
    ).toBe('20');
    expect(
      (
        screen.getByTestId(
          'sop-runner-input-target_cluster',
        ) as HTMLInputElement
      ).value,
    ).toBe('prod-cn-1');

    // Step risk filter narrows list to approval-only or write-only steps
    const filterGroup = screen.getByTestId('sop-runner-step-filter');
    fireEvent.click(within(filterGroup).getByText(/审批闸门/));
    expect(screen.getByTestId('sop-runner-step-2')).toBeTruthy();
    expect(screen.queryByTestId('sop-runner-step-1')).toBeNull();
    expect(screen.queryByTestId('sop-runner-step-3')).toBeNull();

    fireEvent.click(within(filterGroup).getByText(/写操作\/命令/));
    expect(screen.getByTestId('sop-runner-step-3')).toBeTruthy();
    expect(screen.queryByTestId('sop-runner-step-2')).toBeNull();
  });

  it('必填参数校验与前置清单门禁阻断，补全后一键触发 onLaunchInWorkbench(prompt, params)', () => {
    const warnSpy = vi
      .spyOn(toastMessage, 'warning')
      .mockImplementation(() => undefined as never);
    const onLaunch = vi.fn();

    render(
      <SopInteractiveRunnerModal
        open
        onClose={vi.fn()}
        markdown={RICH_SOP_MARKDOWN}
        onLaunchInWorkbench={onLaunch}
      />,
    );

    // Attempt launch while required param `release_ticket` is empty & checklist unchecked
    fireEvent.click(screen.getByTestId('sop-runner-launch-btn'));
    expect(onLaunch).not.toHaveBeenCalled();
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(
      screen.getByTestId('sop-runner-param-error-release_ticket'),
    ).toBeTruthy();

    // Fill missing required param & update extra note -> live prompt updates immediately
    fireEvent.change(screen.getByTestId('sop-runner-input-release_ticket'), {
      target: { value: 'CHG-2026-889' },
    });
    fireEvent.change(screen.getByTestId('sop-runner-extra-note'), {
      target: { value: '仅灰度华东 A 区' },
    });

    const previewText =
      screen.getByTestId('sop-runner-prompt-preview').textContent ?? '';
    expect(previewText).toContain('CHG-2026-889');
    expect(previewText).toContain('billing-api');
    expect(previewText).toContain('仅灰度华东 A 区');
    expect(previewText).toContain('[人工审批闸门]');
    expect(previewText).toContain('[写操作/命令]');

    // Still blocked until required pre-flight checklist items are checked
    fireEvent.click(screen.getByTestId('sop-runner-launch-btn'));
    expect(onLaunch).not.toHaveBeenCalled();

    // Check all pre-flight items
    fireEvent.click(screen.getByTestId('sop-runner-check-all-btn'));
    expect(
      screen.getByTestId('sop-runner-footer-status').textContent,
    ).toContain('校验通过 · 可启动');

    // Launch succeeds and passes structured prompt + normalized params
    fireEvent.click(screen.getByTestId('sop-runner-launch-btn'));
    expect(onLaunch).toHaveBeenCalledTimes(1);
    const [promptArg, paramsArg] = onLaunch.mock.calls[0] as [
      string,
      Record<string, string>,
    ];
    expect(promptArg).toContain('生产环境灰度发布 SOP');
    expect(promptArg).toContain('CHG-2026-889');
    expect(paramsArg).toMatchObject({
      service_name: 'billing-api',
      release_ticket: 'CHG-2026-889',
      rollout_percent: '20',
      dry_run: 'true',
      target_cluster: 'prod-cn-1',
    });
  });

  it('未传 onLaunchInWorkbench 时一键导航至 /workbench?starter=... 并关闭弹窗', () => {
    const onClose = vi.fn();
    vi.spyOn(toastMessage, 'success').mockImplementation(
      () => undefined as never,
    );

    render(
      <MemoryRouter initialEntries={['/sops']}>
        <Routes>
          <Route
            path="/sops"
            element={
              <SopInteractiveRunnerModal
                open
                onClose={onClose}
                markdown={RICH_SOP_MARKDOWN}
                initialParams={{ release_ticket: 'CHG-999' }}
              />
            }
          />
          <Route path="/workbench" element={<LocationProbe />} />
        </Routes>
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByTestId('sop-runner-check-all-btn'));
    fireEvent.click(screen.getByTestId('sop-runner-launch-btn'));

    expect(onClose).toHaveBeenCalledTimes(1);
    const probe = screen.getByTestId('location-probe').textContent ?? '';
    expect(probe.startsWith('/workbench?starter=')).toBe(true);
    const url = new URL(probe, 'http://localhost');
    expect(url.pathname).toBe('/workbench');
    expect(url.searchParams.get('sop')).toBe('prod-canary-release');
    expect(url.searchParams.get('starter')).toContain('CHG-999');
    expect(url.searchParams.get('starter')).toContain('生产环境灰度发布 SOP');
  });

  it('一键复制启动指令（成功与失败诚实反馈）与恢复默认参数', async () => {
    const copySpy = vi.spyOn(clipboard, 'copyText').mockResolvedValueOnce(true);
    const okSpy = vi
      .spyOn(toastMessage, 'success')
      .mockImplementation(() => undefined as never);
    const errSpy = vi
      .spyOn(toastMessage, 'error')
      .mockImplementation(() => undefined as never);

    render(
      <SopInteractiveRunnerModal
        open
        onClose={vi.fn()}
        markdown={RICH_SOP_MARKDOWN}
      />,
    );

    fireEvent.change(screen.getByTestId('sop-runner-input-service_name'), {
      target: { value: 'payments-api' },
    });
    expect(
      screen.getByTestId('sop-runner-prompt-preview').textContent,
    ).toContain('payments-api');

    // Copy succeeds
    fireEvent.click(screen.getByTestId('sop-runner-copy-prompt-btn'));
    await waitFor(() => {
      expect(copySpy).toHaveBeenCalledTimes(1);
      expect(okSpy).toHaveBeenCalledTimes(1);
    });
    expect(copySpy.mock.calls[0][0]).toContain('payments-api');

    // Reset defaults restores `billing-api`
    fireEvent.click(screen.getByTestId('sop-runner-reset-params-btn'));
    expect(
      (screen.getByTestId('sop-runner-input-service_name') as HTMLInputElement)
        .value,
    ).toBe('billing-api');

    // Copy failure shows honest error toast
    copySpy.mockResolvedValueOnce(false);
    fireEvent.click(screen.getByTestId('sop-runner-copy-prompt-btn'));
    await waitFor(() => {
      expect(errSpy).toHaveBeenCalledTimes(1);
    });
  });

  it('顶部一键切换至「可视化流程预览」（复用 InteractiveFlowGraph）并保留参数状态', () => {
    render(
      <SopInteractiveRunnerModal
        open
        onClose={vi.fn()}
        markdown={RICH_SOP_MARKDOWN}
      />,
    );

    fireEvent.change(screen.getByTestId('sop-runner-input-release_ticket'), {
      target: { value: 'CHG-KEEP-STATE' },
    });

    // Switch to Visual Flow view
    const viewToggle = screen.getByTestId('sop-runner-view-toggle');
    fireEvent.click(within(viewToggle).getByText('可视化流程预览'));

    expect(screen.getByTestId('sop-runner-flow-view')).toBeTruthy();
    // InteractiveFlowGraph renders its toolbar direction toggle & nodes
    expect(screen.getByTestId('vflow-toggle-direction')).toBeTruthy();

    // Switch back to Checklist view — parameter value is preserved
    fireEvent.click(screen.getByTestId('sop-runner-flow-back-btn'));
    expect(
      (
        screen.getByTestId(
          'sop-runner-input-release_ticket',
        ) as HTMLInputElement
      ).value,
    ).toBe('CHG-KEEP-STATE');
  });

  it('支持 sopId 自动拉取、失败重试以及调用后端 POST /sop/validate 静态干跑校验', async () => {
    const mockSop: Sop = {
      id: 'sop-uuid-42',
      slug: 'db-backup-sop',
      title: '数据库备份演练',
      currentVersion: '1.0.0',
      status: 'published',
      applicationId: null,
      frontMatterJson: {
        capabilities: ['filesystem'],
        acceptance: [{ kind: 'command', run: 'ls -la /backups' }],
      },
      bodyMarkdown:
        '## 1. 审批确认\n需值班负责人人工审批。\n\n## 2. 执行备份\n```bash\npg_dump app > /backups/app.sql\n```',
      createdBy: 'admin',
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
    };

    const getSpy = vi
      .spyOn(sopsApi, 'get')
      .mockRejectedValueOnce(new Error('Network offline'))
      .mockResolvedValueOnce(mockSop);

    const validateResult: ValidateSopResult = {
      valid: true,
      contentHash: 'abcdef123456',
      errors: [],
      warnings: [{ code: 'SOP_SCAN_NET01', message: 'Check domain allowlist' }],
      parsedMeta: {
        target: null,
        capabilities: ['filesystem'],
        acceptanceCount: 1,
        allowedDomains: [],
        maxDurationSec: null,
        clarification: null,
        scanSummary: 'clean',
        scannedLines: 8,
      },
    };
    const postSpy = vi
      .spyOn(client, 'post')
      .mockResolvedValueOnce(validateResult as never);

    render(
      <SopInteractiveRunnerModal
        open
        onClose={vi.fn()}
        sopId="sop-uuid-42"
      />,
    );

    // First attempt errors -> Retry recovers
    await waitFor(() => {
      expect(screen.getByTestId('sop-runner-load-error')).toBeTruthy();
    });
    fireEvent.click(screen.getByRole('button', { name: /重试/ }));

    await waitFor(() => {
      expect(screen.getByTestId('sop-runner-title').textContent).toContain(
        '数据库备份演练',
      );
    });
    expect(getSpy).toHaveBeenCalledTimes(2);

    // Trigger real backend static dry-run validation
    fireEvent.click(screen.getByTestId('sop-runner-static-validate-btn'));
    await waitFor(() => {
      expect(postSpy).toHaveBeenCalledWith(
        '/sop/validate',
        expect.objectContaining({ slug: 'db-backup-sop' }),
        expect.any(Object),
      );
      expect(
        screen.getByTestId('sop-runner-static-validate-badge').textContent,
      ).toContain('通过 (1 告警)');
    });
  });

  it('支持英文双语切换、暗色主题、空内容态与畸形 frontmatter 安全降级', async () => {
    await act(async () => {
      await setLanguage('en');
    });

    // Dark theme + English + unclosed frontmatter fallback
    const malformed = `---\ntitle: Broken YAML\n## 1. Manual Approval\nWait for approval.\n## 2. Deploy\n\`\`\`bash\nkubectl apply -f app.yaml\n\`\`\``;
    const { rerender } = render(
      <ConfigProvider theme={{ algorithm: antdTheme.darkAlgorithm }}>
        <SopInteractiveRunnerModal
          open
          onClose={vi.fn()}
          markdown={malformed}
          title="Canary Rollout"
        />
      </ConfigProvider>,
    );

    expect(
      screen.getByTestId('sop-runner-frontmatter-fallback-alert'),
    ).toBeTruthy();
    expect(screen.getByTestId('sop-runner-launch-btn').textContent).toContain(
      'Launch in Workbench',
    );
    expect(screen.getByTestId('sop-runner-view-toggle').textContent).toContain(
      'Visual Flow Preview',
    );

    // Empty content gracefully renders Empty state and disables Launch
    rerender(
      <ConfigProvider theme={{ algorithm: antdTheme.darkAlgorithm }}>
        <SopInteractiveRunnerModal open onClose={vi.fn()} markdown="" />
      </ConfigProvider>,
    );
    expect(screen.getByTestId('sop-runner-empty')).toBeTruthy();
    expect(
      (screen.getByTestId('sop-runner-launch-btn') as HTMLButtonElement)
        .disabled,
    ).toBe(true);
  });
});
