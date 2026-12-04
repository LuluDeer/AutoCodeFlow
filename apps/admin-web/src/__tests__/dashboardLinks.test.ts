/**
 * Dashboard 深链纯函数回归：失败卡 30 天窗口、project 透传、「全部记录」不偷换口径。
 */
import { describe, it, expect } from 'vitest';
import {
  buildExecutionsHref, buildTasksHref, summaryWindowParams, SUMMARY_WINDOW_DAYS,
} from '../components/dashboard/dashboardLinks';

const NOW = Date.parse('2026-11-30T00:00:00.000Z');
const query = (href: string) => new URLSearchParams(href.split('?')[1] ?? '');

describe('dashboardLinks · summary 失败口径窗口', () => {
  it('summaryWindowParams 与后端 30 天聚合窗口一致（同一次 Date.now 派生）', () => {
    expect(SUMMARY_WINDOW_DAYS).toBe(30);
    expect(summaryWindowParams(NOW)).toEqual({
      from: '2026-10-31T00:00:00.000Z',
      to: '2026-11-30T00:00:00.000Z',
    });
  });

  it('失败深链带 status=failed,timeout + from/to + project', () => {
    const href = buildExecutionsHref({
      status: 'failed,timeout',
      projectId: 'P',
      windowDays: SUMMARY_WINDOW_DAYS,
      now: NOW,
    });
    const q = query(href);
    expect(q.get('status')).toBe('failed,timeout');
    expect(q.get('project')).toBe('P');
    expect(q.get('from')).toBe('2026-10-31T00:00:00.000Z');
    expect(q.get('to')).toBe('2026-11-30T00:00:00.000Z');
  });

  it('未传 windowDays 时不带 from/to（「全部记录」仍是全量口径）', () => {
    const q = query(buildExecutionsHref({ projectId: 'P' }));
    expect(q.has('from')).toBe(false);
    expect(q.has('to')).toBe(false);
    expect(q.has('status')).toBe(false);
    expect(q.get('project')).toBe('P');
  });

  it('任务快捷入口带 project，未选项目时保持裸 /tasks', () => {
    expect(buildTasksHref('P')).toBe('/tasks?project=P');
    expect(buildTasksHref()).toBe('/tasks');
  });
});
