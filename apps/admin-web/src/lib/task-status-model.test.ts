import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  UNIFIED_TASK_STATUS_KEYS,
  TASK_LIST_DISPLAY_STATUS_KEYS,
  toUnifiedTaskStatus,
  isTerminalTaskStatus,
  taskDetailNeedsStatusPoll,
  unifiedStatusPresentation,
  buildTaskListStatusPresentation,
  EXECUTION_STATUS_KEYS,
  buildExecutionStatusLabels,
} from './task-status-model';

describe('toUnifiedTaskStatus', () => {
  it.each(UNIFIED_TASK_STATUS_KEYS)('maps known backend status %s to itself', (status) => {
    expect(toUnifiedTaskStatus(status)).toBe(status);
  });

  it.each(['SUCCEEDED', 'done', '', '   ', 'unknown', null, undefined, 0, 1, {}, [], true])(
    'maps unknown/raw %s to unknown fail-closed',
    (raw) => {
      expect(toUnifiedTaskStatus(raw)).toBe('unknown');
      expect(isTerminalTaskStatus(raw)).toBe(false);
      expect(taskDetailNeedsStatusPoll(raw)).toBe(true);
      expect(unifiedStatusPresentation(raw)).toEqual({ badge: 'default', color: 'default' });
    },
  );

  it.each(['__proto__', 'constructor', 'prototype', 'toString', 'hasOwnProperty'])(
    'rejects prototype key %s',
    (key) => {
      expect(toUnifiedTaskStatus(key)).toBe('unknown');
    },
  );
});

describe('terminal classification and polling', () => {
  it.each(['success', 'failed', 'timeout', 'killed', 'cancelled', 'deleted', 'inactive'])(
    'treats %s as terminal and stops status polling',
    (status) => {
      expect(isTerminalTaskStatus(status)).toBe(true);
      expect(taskDetailNeedsStatusPoll(status)).toBe(false);
    },
  );

  it.each(['active', 'paused', 'pending', 'running', 'waiting'])(
    'treats %s as non-terminal and keeps status polling',
    (status) => {
      expect(isTerminalTaskStatus(status)).toBe(false);
      expect(taskDetailNeedsStatusPoll(status)).toBe(true);
    },
  );
});

describe('TaskListPage STATUS_CONFIG presentation', () => {
  it('preserves the exact legacy badge/label/color for all four display statuses', () => {
    const config = buildTaskListStatusPresentation((key) => `taskList.status.${key}`);
    expect(config).toEqual({
      active: { badge: 'success', label: 'taskList.status.active', color: 'green' },
      paused: { badge: 'warning', label: 'taskList.status.paused', color: 'orange' },
      inactive: { badge: 'default', label: 'taskList.status.inactive', color: 'default' },
      failed: { badge: 'error', label: 'taskList.status.failed', color: 'red' },
    });
    expect(Object.keys(config)).toEqual([...TASK_LIST_DISPLAY_STATUS_KEYS]);
  });

  it('wires TaskListPage STATUS_CONFIG to the shared status model', () => {
    const source = readFileSync(
      resolve(__dirname, '../pages/TaskListPage.tsx'),
      'utf8',
    );
    expect(source).toContain("from '../lib/task-status-model'");
    expect(source).toContain('buildTaskListStatusPresentation(');
    expect(source).not.toContain("active: { badge: 'success'");
  });
});

describe('execution status canonical keys', () => {
  it('every execution status key belongs to the unified key set', () => {
    expect(EXECUTION_STATUS_KEYS).toEqual([
      'pending', 'running', 'waiting', 'success', 'failed', 'timeout', 'killed', 'cancelled',
    ]);
    for (const key of EXECUTION_STATUS_KEYS) {
      expect(toUnifiedTaskStatus(key)).toBe(key);
    }
  });

  it('preserves verbatim labels and drops unknown/prototype keys fail-closed', () => {
    const labels = buildExecutionStatusLabels({
      pending: 'p', running: 'r', waiting: 'w', success: 's',
      failed: 'f', timeout: 't', killed: 'k', cancelled: 'c',
      recovering: 'should-be-dropped', __proto__: 'proto',
    } as Record<string, string>);
    expect(labels).toEqual({
      pending: 'p', running: 'r', waiting: 'w', success: 's',
      failed: 'f', timeout: 't', killed: 'k', cancelled: 'c',
    });
    expect(Object.getPrototypeOf(labels)).toBe(Object.prototype);
    expect(Object.prototype.hasOwnProperty.call(labels, 'recovering')).toBe(false);
  });
});