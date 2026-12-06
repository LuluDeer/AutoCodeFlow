/**
 * WEBUX-TURNAROUND：统一状态/错误文案的 i18n 与 zh/en parity。
 * 验收级别：单测 / 内存替身（只查文案表，不触网；rail 段为 jsdom 渲染）。
 *
 * C-12 D1（会话状态文案收敛）：`sessionStatusLabel` 是唯一事实标准，
 * `WorkbenchSessionRail` 的私有副本已删除。本文件最后一段是**行为修正的守门断言**：
 * 未知状态必须走 `statusLabel.status.unknown` 本地化兜底，而不再回显英文原值。
 */
import { createElement } from 'react';
import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import i18n, { setLanguage } from '../i18n';
import zh from '../locales/zh';
import en from '../locales/en';
import {
  sessionStatusLabel,
  toolStatusLabel,
  routeErrorLabel,
  artifactPreviewErrorLabel,
} from '../components/workbench/statusLabel';
import WorkbenchSessionRail from '../components/workbench/WorkbenchSessionRail';

const t = (key: string, options?: Record<string, unknown>): string =>
  i18n.t(key, options as never) as unknown as string;

afterEach(async () => {
  cleanup();
  await setLanguage('zh');
});

describe('统一状态文案', () => {
  it('会话状态在中文/英文下都走 i18n', async () => {
    await setLanguage('zh');
    expect(sessionStatusLabel(t, 'running')).toBe('运行中');
    expect(sessionStatusLabel(t, 'waiting_input')).toBe('等待补充信息');
    // C-12 D1：该分支原先只在 rail 私有副本里，模块缺键 ⇒ 会落到「状态：waiting_approval」兜底。
    expect(sessionStatusLabel(t, 'waiting_approval')).toBe('待审批');
    expect(sessionStatusLabel(t, 'succeeded')).toBe('已完成');
    await setLanguage('en');
    expect(sessionStatusLabel(t, 'running')).toBe('Running');
    expect(sessionStatusLabel(t, 'waiting_input')).toBe('Waiting for input');
    expect(sessionStatusLabel(t, 'waiting_approval')).toBe('Pending');
  });

  /**
   * ENUM-LABEL-PARITY 反证：后端 AGENT_SESSION_STATUSES 的 aborted / budget_exceeded
   * 之前不在本表 ⇒ sessionStatusLabel 走 default 渲染「状态：aborted」裸 token。
   * 断言两语言都命中 agents.status.* 的真实文案，且不是原 token。
   */
  it('会话状态 aborted / budget_exceeded 有真实标签，不裸 token', async () => {
    await setLanguage('zh');
    expect(sessionStatusLabel(t, 'aborted')).toBe('已中止');
    expect(sessionStatusLabel(t, 'budget_exceeded')).toBe('预算超限');
    expect(sessionStatusLabel(t, 'aborted')).not.toContain('aborted');
    expect(sessionStatusLabel(t, 'budget_exceeded')).not.toContain('budget_exceeded');
    await setLanguage('en');
    expect(sessionStatusLabel(t, 'aborted')).toBe('Aborted');
    expect(sessionStatusLabel(t, 'budget_exceeded')).toBe('Budget exceeded');
    expect(sessionStatusLabel(t, 'aborted')).not.toContain('aborted');
  });

  /** 同上，工具状态 denied/circuit_open/timeout/in_flight 曾落 unknown 兜底。 */
  it('工具状态 denied / circuit_open / timeout / in_flight 有真实标签，不裸 token', async () => {
    await setLanguage('zh');
    expect(toolStatusLabel(t, 'denied')).toBe('已拒绝');
    expect(toolStatusLabel(t, 'circuit_open')).toBe('已熔断');
    expect(toolStatusLabel(t, 'timeout')).toBe('已超时');
    expect(toolStatusLabel(t, 'in_flight')).toBe('已发起（结果未知）');
    await setLanguage('en');
    expect(toolStatusLabel(t, 'denied')).toBe('Denied');
    expect(toolStatusLabel(t, 'circuit_open')).toBe('Circuit open');
    expect(toolStatusLabel(t, 'timeout')).toBe('Timed out');
    expect(toolStatusLabel(t, 'in_flight')).toBe('In flight (result unknown)');
  });

  /**
   * owner-status-wording 反证：tool `awaiting_approval` 曾被并进 running 分组，
   * 工作台据此把一个被审批闸门挡住、根本没执行的工具显示成「进行中/Running」，
   * 与 AgentSessionsPage 的「待审批/Awaiting approval」互相矛盾。把 case 挪回
   * running 分组即两语言同时变红。
   */
  it('工具 awaiting_approval 与 AgentSessionsPage 同为待审批，不再显示「进行中」', async () => {
    await setLanguage('zh');
    expect(toolStatusLabel(t, 'awaiting_approval')).toBe('待审批');
    expect(toolStatusLabel(t, 'awaiting_approval')).not.toBe('进行中');
    await setLanguage('en');
    expect(toolStatusLabel(t, 'awaiting_approval')).toBe('Awaiting approval');
    expect(toolStatusLabel(t, 'awaiting_approval')).not.toBe('Running');
  });

  it('HTTP 403/404/500/503 statusText 转成用户可读文案', async () => {
    await setLanguage('zh');
    expect(routeErrorLabel(t, 403)).toBe('没有访问权限');
    expect(routeErrorLabel(t, 503)).toBe('服务暂时不可用');
    await setLanguage('en');
    expect(routeErrorLabel(t, 404)).toBe('Page not found');
    expect(routeErrorLabel(t, 500)).toBe('Something went wrong on the server');
  });

  it('产物预览错误按已知形态归类，原始英文细节不被当成标题', async () => {
    await setLanguage('zh');
    expect(artifactPreviewErrorLabel(t, 'invalid artifact url')).toBe('产物地址无效');
    expect(artifactPreviewErrorLabel(t, 'Request failed with status 403')).toBe('没有权限预览该产物');
    await setLanguage('en');
    expect(artifactPreviewErrorLabel(t, '404 Not Found')).toBe('Artifact not found');
  });

  it('zh/en 键集合完全 parity', () => {
    const zhKeys = Object.keys(zh).sort();
    const enKeys = Object.keys(en).sort();
    expect(enKeys).toEqual(zhKeys);
  });
});

/**
 * C-12 D1 守门段：rail 的状态文案必须来自模块 `sessionStatusLabel`。
 *
 * 反证：把 WorkbenchSessionRail 里的私有 `statusLabel` 副本恢复（其 default 分支
 * 直接 `return status`），下面「未知状态走 statusLabel.status.unknown」的断言即变红
 * —— 该行会渲染裸 `teleporting` 而不是「状态：teleporting」。
 */
describe('会话栏状态文案（rail 消费模块，不再自带副本）', () => {
  const SESSIONS = [
    {
      sessionId: '11111111-1111-4111-8111-111111111111',
      title: '等审批的会话',
      kind: 'chat',
      status: 'waiting_approval',
      createdAt: null,
    },
    {
      sessionId: '22222222-2222-4222-8222-222222222222',
      title: '未知状态的会话',
      kind: 'chat',
      status: 'teleporting',
      createdAt: null,
    },
  ];

  const renderRail = () => render(createElement(WorkbenchSessionRail, {
    sessions: SESSIONS,
    state: 'ready',
    error: null,
    activeId: null,
    onNew: () => {},
    onStarter: () => {},
    onRestore: () => {},
    onReload: () => {},
  }));

  it('waiting_approval 渲染 workbench.approval.status.pending 的中文，不回显原值', async () => {
    await setLanguage('zh');
    renderRail();

    const rows = screen.getAllByTestId('workbench-rail-session');
    expect(rows).toHaveLength(2);

    // 与模块同键同值：模块是唯一事实标准，rail 不再自持副本。
    expect(sessionStatusLabel(t, 'waiting_approval')).toBe('待审批');
    expect(screen.getByText('待审批')).toBeTruthy();
    expect(screen.queryByText('waiting_approval')).toBeNull();
  });

  it('未知状态走 statusLabel.status.unknown 本地化兜底，不再回显英文原值', async () => {
    await setLanguage('zh');
    renderRail();

    expect(screen.getByText('状态：teleporting')).toBeTruthy();
    expect(screen.queryByText('teleporting')).toBeNull();
  });

  it('同一条文案在英文下同源切换', async () => {
    await setLanguage('en');
    renderRail();

    expect(screen.getByText('Pending')).toBeTruthy();
    expect(screen.getByText('Status: teleporting')).toBeTruthy();
  });
});

/**
 * ENUM-LABEL-PARITY 渲染层反证：直接把后端真值 aborted / budget_exceeded 喂给会话栏。
 * 漏映射时这里会渲染「状态：aborted」/「Status: budget_exceeded」裸 token；
 * 修复后断言拿到与 AgentSessionsPage 同源的中文/英文标签。
 */
describe('会话栏补漏状态（aborted / budget_exceeded）', () => {
  const SESSIONS = [
    {
      sessionId: '33333333-3333-4333-8333-333333333333',
      title: '已中止的会话',
      kind: 'chat',
      status: 'aborted',
      createdAt: null,
    },
    {
      sessionId: '44444444-4444-4444-8444-444444444444',
      title: '预算超限的会话',
      kind: 'chat',
      status: 'budget_exceeded',
      createdAt: null,
    },
  ];

  const renderRail = () => render(createElement(WorkbenchSessionRail, {
    sessions: SESSIONS,
    state: 'ready',
    error: null,
    activeId: null,
    onNew: () => {},
    onStarter: () => {},
    onRestore: () => {},
    onReload: () => {},
  }));

  it('中文渲染真实标签而非裸 token', async () => {
    await setLanguage('zh');
    renderRail();

    expect(screen.getByText('已中止')).toBeTruthy();
    expect(screen.getByText('预算超限')).toBeTruthy();
    expect(screen.queryByText('状态：aborted')).toBeNull();
    expect(screen.queryByText('状态：budget_exceeded')).toBeNull();
    expect(document.body.textContent).not.toContain('budget_exceeded');
  });

  it('英文渲染真实标签而非裸 token', async () => {
    await setLanguage('en');
    renderRail();

    expect(screen.getByText('Aborted')).toBeTruthy();
    expect(screen.getByText('Budget exceeded')).toBeTruthy();
    expect(screen.queryByText('Status: aborted')).toBeNull();
    expect(screen.queryByText('Status: budget_exceeded')).toBeNull();
  });
});
