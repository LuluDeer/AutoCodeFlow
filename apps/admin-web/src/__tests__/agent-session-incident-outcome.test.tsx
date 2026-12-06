/**
 * incident 会话的展示口径：事件原因来自 `context.samples`，不是会话 errorMessage。
 * 验收级别：单测 / 内存替身。
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { setLanguage } from '../i18n';
import AgentSessionOutcome from '../components/AgentSessionOutcome';
import type { AgentSession } from '../api/agent';
import {
  incidentCause,
  incidentSamples,
  incidentTitleWithTaskName,
  isIncident,
} from '../utils/incident';

const base = (ctx: Record<string, unknown> | null, errorMessage: string | null = null): AgentSession => ({
  id: 's1',
  kind: 'incident',
  status: 'failed',
  title: '执行失败 × 3（task-1，近 5 分钟）',
  triggerSource: 'event:execution.failed',
  createdBy: 'system:event:execution.failed',
  parentSessionId: null,
  contextJson: ctx,
  scopeJson: null,
  budgetJson: null,
  resultJson: null,
  summary: null,
  errorMessage,
  totalSteps: 1,
  totalTokensIn: 0,
  totalTokensOut: 0,
  totalToolCalls: 0,
  waitingFor: null,
  startedAt: null,
  finishedAt: null,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
});

beforeEach(async () => {
  await setLanguage('zh');
});

afterEach(async () => {
  cleanup();
  await setLanguage('zh');
});

describe('utils/incident', () => {
  it('只认 aggregated=true；标题替换 taskId → taskName', () => {
    const session = base({
      aggregated: true,
      samples: [{ taskId: 'task-1', taskName: 'demo-hello-fixed', errorMessage: 'SSRF 拒绝' }],
    });
    expect(isIncident(session)).toBe(true);
    expect(incidentSamples(session)).toHaveLength(1);
    expect(incidentCause(session)).toEqual({ kind: 'message', text: 'SSRF 拒绝' });
    expect(incidentTitleWithTaskName(session, session.title!))
      .toBe('执行失败 × 3（demo-hello-fixed，近 5 分钟）');
  });

  it('executor.offline 样本无 errorMessage ⇒ 用地址，不回落会话错误', () => {
    const session = base({
      aggregated: true,
      samples: [{ address: '10.0.0.2:8002', appName: 'demo-app' }],
    }, 'AI 路由不可用/未配置');
    expect(incidentCause(session)).toEqual({
      kind: 'executor_offline',
      address: '10.0.0.2:8002',
      appName: 'demo-app',
    });
  });

  it('首条样本没有 taskId 时，继续找后面能命中标题的样本', () => {
    const session = base({
      aggregated: true,
      samples: [
        { address: '10.0.0.2:8002', appName: 'demo-app' },
        { taskId: 'task-1', taskName: 'demo-hello-fixed', errorMessage: 'SSRF 拒绝' },
      ],
    });
    expect(incidentTitleWithTaskName(session, session.title!))
      .toBe('执行失败 × 3（demo-hello-fixed，近 5 分钟）');
  });

  it('非 aggregated 的会话即使有 samples 也不改语义', () => {
    const session = base({ samples: [{ errorMessage: 'x' }] });
    expect(isIncident(session)).toBe(false);
    expect(incidentCause(session)).toBeNull();
    expect(incidentTitleWithTaskName(session, session.title!)).toBe(session.title);
  });
});

describe('AgentSessionOutcome · incident', () => {
  it('先展示事件原因 + AI 复盘未运行，不把复盘错误当原因', () => {
    render(<AgentSessionOutcome session={base({
      aggregated: true,
      eventCount: 3,
      samples: [
        { taskId: 'task-1', taskName: 'demo-hello-fixed', errorMessage: 'URL host 10.0.0.2 在拒绝名单内' },
        { taskId: 'task-1', taskName: 'demo-hello-fixed', errorMessage: '第二条' },
      ],
    }, 'AI 路由不可用/未配置（模型未实际调用：content 为空且 tokens 为 0）')} />);

    const section = screen.getByRole('region', { name: '事件原因' });
    expect(section.textContent).toContain('URL host 10.0.0.2 在拒绝名单内');
    expect(section.textContent).toContain('本次聚合了 2 条事件');
    expect(section.textContent).toContain('AI 复盘未运行（模型未接入）');
    // 复盘失败原文不在这里冒充原因（页面另处也已按 incident 抑制）。
    expect(section.textContent).not.toContain('AI 路由不可用');
  });

  it('样本缺失但复盘被模型路由挡住时，仍给出可核对的说明', () => {
    render(<AgentSessionOutcome session={base({
      aggregated: true,
      samples: [],
    }, 'AI 路由不可用/未配置')} />);

    const section = screen.getByRole('region', { name: '事件原因' });
    expect(section.textContent).toContain('未能从事件样本中读取原因');
    expect(section.textContent).toContain('AI 复盘未运行（模型未接入）');
  });

  it('executor.offline 显示地址与应用名', () => {
    render(<AgentSessionOutcome session={base({
      aggregated: true,
      samples: [{ address: '10.0.0.2:8002', appName: 'demo-app' }],
    })} />);
    const section = screen.getByRole('region', { name: '事件原因' });
    expect(section.textContent).toContain('执行器 10.0.0.2:8002 离线（demo-app）');
    // 单条样本不渲染「聚合 N 条」。
    expect(section.textContent).not.toContain('条事件');
  });
});
