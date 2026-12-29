import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ get: vi.fn() }));

vi.mock('../client', () => ({ client: { get: mocks.get } }));

import {
  normalizeWorkbenchMentionDegradations,
  searchWorkbenchMentions,
} from '../workbenchMentions';

describe('api/workbenchMentions · R83-Y2 degradations 透传', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('透传服务端结构化 degradations 并保留 degradedKinds', async () => {
    mocks.get.mockResolvedValue({
      items: [],
      degradedKinds: ['kb'],
      degradations: [
        { kind: 'kb', reason: 'timeout', severity: 'warning', repair: 'retry' },
      ],
    });
    const res = await searchWorkbenchMentions({ q: 'incident' });
    expect(res.degradedKinds).toEqual(['kb']);
    expect(res.degradations).toEqual([
      { kind: 'kb', reason: 'timeout', severity: 'warning', repair: 'retry' },
    ]);
  });

  it('旧后端缺 degradations 时字段缺省（消费方回退旧行为）', async () => {
    mocks.get.mockResolvedValue({ items: [], degradedKinds: ['kb'] });
    const res = await searchWorkbenchMentions({});
    expect(res.degradedKinds).toEqual(['kb']);
    expect('degradations' in res).toBe(false);
  });

  it('normalize 丢弃非对象 / 缺 kind 的项，其余补空串', () => {
    expect(normalizeWorkbenchMentionDegradations(null)).toEqual([]);
    expect(normalizeWorkbenchMentionDegradations('x')).toEqual([]);
    expect(
      normalizeWorkbenchMentionDegradations([
        null,
        {},
        { kind: '' },
        { kind: 'kb', reason: 'timeout' },
      ]),
    ).toEqual([
      { kind: 'kb', reason: 'timeout', severity: '', repair: '' },
    ]);
  });
});
