/**
 * R111-Y1：统一执行状态键扩到 ExecutionsTab，并核实 AgentSessionsPage 语义不同不强合。
 * 既有 badge/label/color 逐像素不变；颜色仍以 utils/status-color.ts 为单一事实源。
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { EXECUTION_STATUS_KEYS, buildExecutionStatusLabels } from '../lib/task-status-model';
import { EXECUTION_BADGE_STATUS, AGENT_SESSION_STATUS_COLOR } from '../utils/status-color';

const SRC = resolve(__dirname, '..');
const read = (rel: string) => readFileSync(resolve(SRC, rel), 'utf-8');

describe('ExecutionsTab STATUS_LABEL wired to unified execution status keys', () => {
  it('imports and consumes buildExecutionStatusLabels(STATUS_LABEL(t))', () => {
    const source = read('pages/task-detail/ExecutionsTab.tsx');
    expect(source).toContain("from '../../lib/task-status-model'");
    expect(source).toContain('buildExecutionStatusLabels(STATUS_LABEL(t))');
  });

  it('keeps the existing STATUS_LABEL translation keys verbatim', () => {
    const source = read('pages/task-detail/ExecutionsTab.tsx');
    const block = source.slice(source.indexOf('const STATUS_LABEL'), source.indexOf('ExecutorNameResolver'));
    for (const key of EXECUTION_STATUS_KEYS) {
      expect(block).toContain(`${key}: t(`);
    }
    expect(block.match(/\bt\('/g)?.length).toBe(EXECUTION_STATUS_KEYS.length);
  });

  it('preserves EXECUTION_BADGE_STATUS values pixel-for-pixel', () => {
    expect(EXECUTION_BADGE_STATUS).toEqual({
      pending: 'default', running: 'processing', success: 'success', waiting: 'warning',
      failed: 'error', timeout: 'warning', killed: 'error', cancelled: 'default',
    });
    expect(Object.keys(EXECUTION_BADGE_STATUS).sort()).toEqual([...EXECUTION_STATUS_KEYS].sort());
  });

  it('buildExecutionStatusLabels keeps exact 8 labels and drops unknown keys', () => {
    const labels = buildExecutionStatusLabels({
      pending: 'taskDetail.status.pending', running: 'taskDetail.status.running',
      waiting: 'execs.status.waiting', success: 'taskDetail.status.success',
      failed: 'taskDetail.status.failed', timeout: 'taskDetail.status.timeout',
      killed: 'taskDetail.status.killed', cancelled: 'taskDetail.status.cancelled',
      recovering: 'unexpected',
    });
    expect(Object.keys(labels)).toEqual([...EXECUTION_STATUS_KEYS]);
    expect(labels.waiting).toBe('execs.status.waiting');
    expect(Object.prototype.hasOwnProperty.call(labels, 'recovering')).toBe(false);
  });
});

describe('AgentSessionsPage keeps agent-domain status semantics separate', () => {
  it('uses agent-domain statuses distinct from execution statuses', () => {
    const agentKeys = Object.keys(AGENT_SESSION_STATUS_COLOR);
    expect(agentKeys).toEqual([
      'pending', 'running', 'waiting_input', 'succeeded', 'failed', 'aborted', 'budget_exceeded',
    ]);
    for (const key of ['waiting_input', 'succeeded', 'aborted', 'budget_exceeded']) {
      expect(EXECUTION_STATUS_KEYS).not.toContain(key);
    }
  });

  it('still sources Tag colors from utils/status-color, not task-status-model', () => {
    const source = read('pages/AgentSessionsPage.tsx');
    expect(source).toContain("from '../utils/status-color'");
    expect(source).toContain('AGENT_SESSION_STATUS_COLOR');
    expect(source).not.toContain('task-status-model');
  });
});
