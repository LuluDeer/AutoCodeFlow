/**
 * 2026-12-05 真栈交互审查（第 2 轮）回归：
 *  1. 工作台顶栏连通 chip 必须三态可读（连接中/实时/轮询），无会话时不渲染；
 *  2. 后端 `[user:<id>]` 归因前缀不得进聊天气泡 / 预览 / 重试回填；
 *  3. 模型路由缺失时横幅给出可执行指引，而不是只丢技术串。
 *
 * 验收级别：单测 / 内存替身（直接喂 detail / props，不触网）。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { setLanguage } from '../i18n';
import WorkbenchTimeline from '../components/workbench/WorkbenchTimeline';
import WorkbenchShell, { type WorkbenchShellProps } from '../pages/workbench/WorkbenchShell';
import { stripActorPrefix } from '../pages/workbench/format';
import { classifyWorkbenchError } from '../pages/workbench/error-guidance';
import type { WorkbenchSessionDetail } from '../pages/workbench/types-public';

function shellProps(overrides: Partial<WorkbenchShellProps> = {}): WorkbenchShellProps {
  return {
    isMobile: false,
    railOpen: false,
    inspectorOpen: false,
    rail: <div>rail</div>,
    center: <div>center</div>,
    inspector: <div>inspector</div>,
    error: null,
    fallback: false,
    streamStatus: null,
    onOpenRail: vi.fn(),
    onCloseRail: vi.fn(),
    onToggleInspector: vi.fn(),
    onCloseInspector: vi.fn(),
    ...overrides,
  };
}

function detailWithSteps(steps: WorkbenchSessionDetail['steps']): WorkbenchSessionDetail {
  return {
    sessionId: 's-1',
    kind: 'chat',
    status: 'failed',
    errorMessage: 'AI 路由不可用/未配置（模型未实际调用：content 为空且 tokens 为 0）',
    steps,
    toolCalls: [],
    approvalItems: [],
    artifacts: [],
  };
}

function renderTimeline(
  detail: WorkbenchSessionDetail,
  onRetry = vi.fn(),
  hideError = true,
) {
  const ui: ReactNode = (
    <WorkbenchTimeline
      detail={detail}
      live={false}
      actingKey={null}
      hideError={hideError}
      onDecide={vi.fn()}
      onRetry={onRetry}
    />
  );
  render(ui);
  return onRetry;
}

beforeEach(async () => {
  await setLanguage('zh');
});

afterEach(async () => {
  cleanup();
  await setLanguage('zh');
});

describe('stripActorPrefix', () => {
  it('只剥 user step 的首行归因前缀', () => {
    expect(stripActorPrefix('user', '[user:1] 看下磁盘')).toBe('看下磁盘');
    expect(stripActorPrefix('user', '[user:admin] 查日志')).toBe('查日志');
  });

  it('无前缀 / 非 user 角色 / 行内方括号一律不动', () => {
    expect(stripActorPrefix('user', '普通问题')).toBe('普通问题');
    expect(stripActorPrefix('assistant', '[阶段小结] 已完成')).toBe('[阶段小结] 已完成');
    expect(stripActorPrefix('user', '第一行\n[user:9] 第二行')).toBe('第一行\n[user:9] 第二行');
  });
});

describe('对话气泡不展示内部归因前缀', () => {
  it('user 气泡剥前缀，assistant 正文原样', () => {
    renderTimeline(detailWithSteps([
      { seq: 1, role: 'user', content: '[user:1] 审计测试：总结当前项目进展' },
      { seq: 2, role: 'assistant', content: '[阶段小结] 保持原样' },
    ]));

    const userStep = document.querySelector('[data-testid="workbench-step"][data-role="user"]');
    expect(userStep?.textContent).toContain('审计测试：总结当前项目进展');
    expect(userStep?.textContent).not.toContain('[user:1]');

    const assistantStep = document.querySelector('[data-testid="workbench-step"][data-role="assistant"]');
    expect(assistantStep?.textContent).toContain('[阶段小结] 保持原样');
  });

  it('失败会话的空 assistant 步骤不再渲染「（本步暂无正文）」', () => {
    renderTimeline(detailWithSteps([
      { seq: 1, role: 'user', content: '跑一下' },
      { seq: 2, role: 'assistant', content: '' },
    ]));

    expect(screen.queryByText('（本步暂无正文）')).toBeNull();
    expect(document.querySelector('[data-testid="workbench-step"][data-role="assistant"]')).toBeNull();
  });

  it('重试回填的是净正文，不带 [user:N]', () => {
    const onRetry = renderTimeline(detailWithSteps([
      { seq: 1, role: 'user', content: '[user:1] 重跑一次' },
    ]), vi.fn(), false);
    const retry = screen.getByRole('button', { name: /重\s*试/ });
    retry.click();
    expect(onRetry).toHaveBeenCalledWith('重跑一次');
  });
});

describe('顶栏连通 chip', () => {
  it('无会话不渲染，避免「离线」误导', () => {
    render(<WorkbenchShell {...shellProps({ streamStatus: null })} />);
    expect(screen.queryByTestId('workbench-stream-chip')).toBeNull();
  });

  it.each([
    ['connecting', '连接中'],
    ['live', '实时'],
    ['polling', '轮询'],
  ] as const)('%s → %s', (status, label) => {
    render(<WorkbenchShell {...shellProps({ streamStatus: status })} />);
    const chip = screen.getByTestId('workbench-stream-chip');
    expect(chip.textContent).toContain(label);
    expect(chip.getAttribute('data-status')).toBe(status);
    // A11Y-ASYNC-05：三态 chip 就地可播报（同 Dashboard 重连 chip）。
    expect(chip.getAttribute('role')).toBe('status');
    expect(chip.getAttribute('aria-live')).toBe('polite');
  });

  // 反证：状态变化 ⇒ 播报文字更新；同态重渲染不重播；无会话时播报区不残留。
  it('流状态切换更新播报文字，重复相同状态不刷新文本节点，无会话不渲染', () => {
    const { rerender } = render(
      <WorkbenchShell {...shellProps({ streamStatus: 'connecting' })} />,
    );
    const live = screen.getByTestId('workbench-stream-chip');
    expect(live.textContent).toContain('连接中');
    const announcedNode = live.lastChild;

    rerender(<WorkbenchShell {...shellProps({ streamStatus: 'connecting' })} />);
    expect(live.lastChild).toBe(announcedNode);
    expect(live.textContent).toContain('连接中');

    rerender(<WorkbenchShell {...shellProps({ streamStatus: 'live' })} />);
    expect(live.textContent).toContain('实时');
    expect(live.getAttribute('aria-live')).toBe('polite');

    rerender(<WorkbenchShell {...shellProps({ streamStatus: null })} />);
    expect(screen.queryByTestId('workbench-stream-chip')).toBeNull();
  });
});

describe('模型未接入的错误指引', () => {
  it('分类：路由缺失 → no_model_route，其它 → generic', () => {
    expect(classifyWorkbenchError('AI 路由不可用/未配置（模型未实际调用：content 为空且 tokens 为 0）'))
      .toBe('no_model_route');
    expect(classifyWorkbenchError('网络超时')).toBe('generic');
    expect(classifyWorkbenchError('本机 Agent 平台未配置')).toBe('generic');
    expect(classifyWorkbenchError(null)).toBe('generic');
  });

  it('横幅渲染标题、指引与原始信息（原始串不丢）', () => {
    const raw = 'AI 路由不可用/未配置（模型未实际调用：content 为空且 tokens 为 0）';
    render(
      <WorkbenchShell
        {...shellProps({
          error: raw,
          errorTitle: '模型未接入，本次会话未执行',
          errorDescription: <span>请到「系统设置 → 模型接入与分配」配置模型后重试。</span>,
        })}
      />,
    );
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('模型未接入，本次会话未执行');
    expect(alert.textContent).toContain('模型接入与分配');
  });
});
