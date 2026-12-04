import { describe, expect, it } from 'vitest';
import {
  PaginationResponseError,
  parseCollectionResponse,
  parseCursorResponse,
  parsePageResponse,
} from '../api/pagination';

const context = { module: 'users.list' } as const;

describe('parsePageResponse：page 分页', () => {
  it('合规信封 → 原样返回 items/total（含真零控制组）', () => {
    const empty = parsePageResponse<{ id: string }>({ items: [], total: 0, page: 1, pageSize: 20 }, context);
    expect(empty.items).toEqual([]);
    expect(empty.total).toBe(0);
    expect(empty.page).toBe(1);
    expect(empty.pageSize).toBe(20);

    const rows = [{ id: 'a' }];
    const page = parsePageResponse<{ id: string }>(
      { items: rows, total: 1, page: 2, pageSize: 1, totalPages: 1 },
      context,
    );
    expect(page.items).toEqual(rows);
    expect(page.total).toBe(1);
  });

  it('兼容 users 的 list 双键与 deployments 的 data 键', () => {
    const users = parsePageResponse<{ id: number }>(
      { list: [{ id: 1 }], items: [{ id: 1 }], total: 1, page: 1, pageSize: 20 },
      { module: 'users.list' },
      { itemsKeys: ['items', 'list'] },
    );
    expect(users.items).toEqual([{ id: 1 }]);

    const deployments = parsePageResponse<{ id: string }>(
      { data: [{ id: 'd1' }], total: 1 },
      { module: 'applications.deployments.list' },
      { itemsKeys: ['items', 'data'] },
    );
    expect(deployments.items).toEqual([{ id: 'd1' }]);
  });

  it('items 缺失 / null / 非数组 → 抛带模块名与字段的错误', () => {
    for (const body of [{}, { items: null }, { items: 'x' }, { items: {} }]) {
      expect(() => parsePageResponse(body, context)).toThrow(PaginationResponseError);
      expect(() => parsePageResponse(body, context)).toThrow(/users\.list.*items.*(undefined|null|string|object)/);
    }
  });

  it('total 缺失 / 负数 / 小数 / 字符串 → 抛错', () => {
    for (const total of [undefined, -1, 1.5, '10', null]) {
      expect(() => parsePageResponse({ items: [], total }, context)).toThrow(/users\.list.*total/);
    }
  });

  it('page / pageSize / totalPages 若出现必须是合法整数', () => {
    expect(() => parsePageResponse({ items: [], total: 0, page: 0 }, context)).toThrow(/page/);
    expect(() => parsePageResponse({ items: [], total: 0, pageSize: 2.5 }, context)).toThrow(/pageSize/);
    expect(() => parsePageResponse({ items: [], total: 0, totalPages: -1 }, context)).toThrow(/totalPages/);
  });

  it('null / 数组 / 标量响应 → 抛对象级错误', () => {
    for (const body of [null, [], 'oops', 42]) {
      expect(() => parsePageResponse(body, context)).toThrow(/\$.*object/);
    }
  });
});

describe('parseCursorResponse：游标分页', () => {
  it('nextCursor 为 string / null / 缺失 → 合法', () => {
    expect(parseCursorResponse({ items: [], nextCursor: 'abc' }, context).nextCursor).toBe('abc');
    expect(parseCursorResponse({ items: [], nextCursor: null }, context).nextCursor).toBeNull();
    expect(parseCursorResponse({ items: [] }, context).nextCursor).toBeUndefined();
  });

  it('nextCursor 类型错误 → 抛错', () => {
    for (const nextCursor of [1, false, {}, []]) {
      expect(() => parseCursorResponse({ items: [], nextCursor }, context)).toThrow(/nextCursor/);
    }
  });

  it('items 非数组 → 抛错；total 若出现仍校验', () => {
    expect(() => parseCursorResponse({ items: undefined }, context)).toThrow(/items/);
    expect(() => parseCursorResponse({ items: [], total: -2 }, context)).toThrow(/total/);
  });
});

describe('parseCollectionResponse：带未知总数的列表', () => {
  it('total 缺失或 null → 合法；items 仍然是数组', () => {
    expect(parseCollectionResponse({ items: [] }, context).items).toEqual([]);
    expect(parseCollectionResponse({ items: [], total: null }, context).total).toBeNull();
    expect(parseCollectionResponse({ items: [], total: 0 }, context).total).toBe(0);
  });

  it('items 非数组 / total 类型错误 → 抛错', () => {
    expect(() => parseCollectionResponse({ items: null, total: null }, context)).toThrow(/items/);
    expect(() => parseCollectionResponse({ items: [], total: '1' }, context)).toThrow(/total/);
  });
});
