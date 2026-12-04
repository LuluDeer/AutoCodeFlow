/**
 * R4 行对象缓存 / R5 行浅比较 —— 纯逻辑定向回归。
 *
 * 对应审计：docs/archive/audits/2026-12-01-optimization/web-runtime-round2.md R4/R5。
 * 验收口径：
 *  a) ids 未变 ⇒ 拍内 0 请求（loader 0 调用）、行对象引用全部复用；
 *  b) 新增 1 行 ⇒ 只补该行：旧行对象引用不变、只有新行换引用、仅 1 次加载；
 *  c) 行内容变化（status）⇒ 正常更新（该行换引用并带新值），未变行引用仍复用；
 *  e) 反证：强制刷新（等价于「去掉缓存」）时每拍都会重拉 ⇒ a 的断言不是空转。
 */
import { describe, it, expect, vi } from 'vitest';
import { createBacklogRowCache, rowsUnchanged, rowSignature } from '../api/backlog';

interface Row {
  id: string;
  status: string;
  title: string;
  updatedAt: string;
  contextJson: Record<string, unknown> | null;
  resultJson: Record<string, unknown> | null;
}

function row(id: string, status = 'pending', patch: Partial<Row> = {}): Row {
  return {
    id,
    status,
    title: `title-${id}`,
    updatedAt: '2026-12-01T00:00:00Z',
    contextJson: { seed: id },
    resultJson: null,
    ...patch,
  };
}

describe('createBacklogRowCache（R4）', () => {
  it('a) ids 集合未变 ⇒ 零请求：loader 不调用，行对象引用全部复用', async () => {
    const cache = createBacklogRowCache<Row>();
    const firstLoader = vi.fn(async () => [row('a'), row('b')]);
    const first = await cache.resolve({ ids: ['a', 'b'] }, firstLoader);

    expect(first.fetches).toBe(1);
    expect(firstLoader).toHaveBeenCalledTimes(1);
    expect(first.rows).toHaveLength(2);

    // 下一拍：服务端哪怕返回全新对象，也不应该被请求（ids 集合未变）。
    const secondLoader = vi.fn(async () => [row('a'), row('b')]);
    const second = await cache.resolve({ ids: ['b', 'a'] }, secondLoader);

    expect(secondLoader).not.toHaveBeenCalled();
    expect(second.fetches).toBe(0);
    expect(second.idsChanged).toBe(false);
    // 顺序按 ids 恢复：b, a；且两个都是第一拍的对象引用。
    expect(second.rows.map((r) => r.id)).toEqual(['b', 'a']);
    expect(second.rows[0]).toBe(first.rows[1]);
    expect(second.rows[1]).toBe(first.rows[0]);
  });

  it('b) 新增 1 行 ⇒ 只补该行：旧行引用不变，仅新行换引用、一次加载', async () => {
    const cache = createBacklogRowCache<Row>();
    const first = await cache.resolve({ ids: ['a', 'b'] }, async () => [row('a'), row('b')]);
    const [a0, b0] = first.rows;

    const loader = vi.fn(async () => [row('a'), row('b'), row('c')]);
    const second = await cache.resolve({ ids: ['a', 'b', 'c'] }, loader);

    expect(loader).toHaveBeenCalledTimes(1); // 无 ids 过滤 ⇒ 仍是一次分页加载
    expect(second.fetches).toBe(1);
    expect(second.idsChanged).toBe(true);
    expect(second.patched).toBe(1); // 只有 c 是新行
    expect(second.reused).toBe(2); // a/b 复用旧引用
    expect(second.rows.map((r) => r.id)).toEqual(['a', 'b', 'c']);
    expect(second.rows[0]).toBe(a0);
    expect(second.rows[1]).toBe(b0);
    expect(second.rows[2].id).toBe('c');
  });

  it('c) 行内容变化（status）⇒ 正常更新；未变行仍复用旧引用', async () => {
    const cache = createBacklogRowCache<Row>();
    const first = await cache.resolve({ ids: ['a', 'b'] }, async () => [row('a'), row('b')]);
    const [a0, b0] = first.rows;

    const second = await cache.resolve(
      { ids: ['a', 'b', 'c'] },
      async () => [row('a', 'running'), row('b'), row('c')],
    );

    const a1 = second.rows.find((r) => r.id === 'a')!;
    expect(a1).not.toBe(a0);
    expect(a1.status).toBe('running');
    expect(second.rows.find((r) => r.id === 'b')).toBe(b0);
    expect(second.reused).toBe(1); // b 未变
    expect(second.patched).toBe(2); // a 变了 + c 是新增
  });

  it('scope（kind 筛选）变化 ⇒ 缓存失效并重拉，不把旧筛选行当命中', async () => {
    const cache = createBacklogRowCache<Row>();
    await cache.resolve({ ids: ['a'], scope: 'incident' }, async () => [row('a')]);
    const loader = vi.fn(async () => [row('a')]);

    const result = await cache.resolve({ ids: ['a'], scope: 'cron' }, loader);
    expect(loader).toHaveBeenCalledTimes(1);
    expect(result.fetches).toBe(1);
  });

  it('e) 反证：强制刷新（等价去掉缓存）时每拍都会重拉 ⇒ a 的零请求断言有区分力', async () => {
    const cache = createBacklogRowCache<Row>();
    const loader = vi.fn(async () => [row('a')]);
    await cache.resolve({ ids: ['a'] }, loader);
    await cache.resolve({ ids: ['a'] }, loader, { force: true });
    expect(loader).toHaveBeenCalledTimes(2);
  });
});

describe('rowsUnchanged（R5 浅比较）', () => {
  it('内容相同、对象全新 ⇒ true（轮询应 bail out）', () => {
    expect(rowsUnchanged([row('a'), row('b')], [row('a'), row('b')])).toBe(true);
  });

  it('status 变化 ⇒ false（必须 setItems）', () => {
    expect(rowsUnchanged([row('a')], [row('a', 'running')])).toBe(false);
  });

  it('id 顺序/集合变化 ⇒ false', () => {
    expect(rowsUnchanged([row('a'), row('b')], [row('b'), row('a')])).toBe(false);
    expect(rowsUnchanged([row('a')], [row('a'), row('b')])).toBe(false);
  });

  it('只有四个大 JSON 列变化 ⇒ true（列表面不渲染它们，避免整表重渲染）', () => {
    const before = row('a');
    const after = row('a', 'pending', { contextJson: { huge: 'x'.repeat(2048) }, resultJson: { ok: true } });
    expect(rowSignature(before)).toBe(rowSignature(after));
    expect(rowsUnchanged([before], [after])).toBe(true);
  });

  it('同一引用数组 ⇒ true（最快路径）', () => {
    const items = [row('a')];
    expect(rowsUnchanged(items, items)).toBe(true);
  });
});
