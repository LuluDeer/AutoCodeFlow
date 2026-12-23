/**
 * R40-S8：常用语库 / 发送历史纯函数单测。
 * 覆盖：增删改、关键词筛选、历史去重截断、损坏 JSON 回退、容量上限。
 */
import { beforeEach, describe, expect, it } from 'vitest';
import {
  addPromptEntry,
  filterLibrary,
  loadHistory,
  loadLibrary,
  PROMPT_HISTORY_MAX,
  PROMPT_LIBRARY_MAX,
  recordHistory,
  removePromptEntry,
  saveHistory,
  saveLibrary,
  updatePromptEntry,
  normalizeLibrary,
  type PromptEntry,
} from './prompt-library';

const NOW = '2026-12-24T08:00:00.000Z';

function makeEntry(id: string, title: string, content: string): PromptEntry {
  return { id, title, content, createdAt: NOW, updatedAt: NOW };
}

beforeEach(() => {
  localStorage.clear();
});

describe('normalizeLibrary：损坏与非法形状回退', () => {
  it('非数组 → 空数组；逐条剔除无内容条目', () => {
    expect(normalizeLibrary(null)).toEqual([]);
    expect(normalizeLibrary('x')).toEqual([]);
    expect(
      normalizeLibrary([
        {
          id: 'a',
          title: 'A',
          content: '有效内容',
          createdAt: NOW,
          updatedAt: NOW,
        },
        { id: 'b', title: 'B', content: '   ' },
        { id: 'c', content: 42 },
        'not-an-object',
      ]),
    ).toEqual([makeEntry('a', 'A', '有效内容')]);
  });

  it('损坏 JSON 落库后 loadLibrary / loadHistory 回落空数组，不抛错', () => {
    localStorage.setItem('acf.workbench.prompt-library.v1#global', '{bad');
    localStorage.setItem('acf.workbench.prompt-history.v1#global', '[bad');
    expect(loadLibrary()).toEqual([]);
    expect(loadHistory()).toEqual([]);
  });
});

describe('常用语增删改', () => {
  it('新增条目排在最前；空白内容被忽略', () => {
    let entries = [makeEntry('a', '旧', '旧内容')];
    entries = addPromptEntry(
      entries,
      { title: '新标题', content: '新内容' },
      NOW,
    );
    expect(entries).toHaveLength(2);
    expect(entries[0]).toMatchObject({ title: '新标题', content: '新内容' });
    expect(entries[1].id).toBe('a');

    const unchanged = addPromptEntry(
      entries,
      { title: '空', content: '   ' },
      NOW,
    );
    expect(unchanged).toHaveLength(2);
  });

  it('标题留空时回落内容片段', () => {
    const entries = addPromptEntry(
      [],
      { title: '  ', content: '查询本周执行记录的步骤' },
      NOW,
    );
    expect(entries[0].title).toBe('查询本周执行记录的步骤'.slice(0, 24));
  });

  it('更新条目标题与内容；不存在的 id 原样返回；空内容不覆盖', () => {
    let entries = [makeEntry('a', '标题A', '内容A')];
    entries = updatePromptEntry(
      entries,
      'a',
      { title: '标题A2', content: '内容A2' },
      NOW,
    );
    expect(entries[0]).toMatchObject({
      title: '标题A2',
      content: '内容A2',
      updatedAt: NOW,
    });

    const missing = updatePromptEntry(entries, 'nope', { title: 'X' }, NOW);
    expect(missing).toEqual(entries);

    const emptyContent = updatePromptEntry(
      entries,
      'a',
      { content: '  ' },
      NOW,
    );
    expect(emptyContent[0].content).toBe('内容A2');
  });

  it('删除指定条目；返回新数组不改源', () => {
    const source = [makeEntry('a', 'A', '1'), makeEntry('b', 'B', '2')];
    const removed = removePromptEntry(source, 'a');
    expect(removed.map((e) => e.id)).toEqual(['b']);
    expect(source).toHaveLength(2);
  });

  it('常用语上限 PROMPT_LIBRARY_MAX：超出截断尾部', () => {
    let entries: PromptEntry[] = [];
    for (let i = 0; i < PROMPT_LIBRARY_MAX + 10; i += 1) {
      entries = addPromptEntry(
        entries,
        { title: `t${i}`, content: `c${i}` },
        NOW,
      );
    }
    expect(entries).toHaveLength(PROMPT_LIBRARY_MAX);
    expect(entries[0].title).toBe(`t${PROMPT_LIBRARY_MAX + 9}`);
  });

  it('filterLibrary 按标题或内容小写包含匹配', () => {
    const entries = [
      makeEntry('a', '周报模板', '汇总本周进展与风险'),
      makeEntry('b', '代码审查', '检查边界条件与错误处理'),
    ];
    expect(filterLibrary(entries, '周报').map((e) => e.id)).toEqual(['a']);
    expect(filterLibrary(entries, '风险').map((e) => e.id)).toEqual(['a']);
    expect(filterLibrary(entries, '').map((e) => e.id)).toEqual(['a', 'b']);
  });

  it('持久化往返：saveLibrary 后 loadLibrary 读回同一份', () => {
    const entries = [makeEntry('a', 'A', '内容')];
    saveLibrary(entries);
    expect(loadLibrary()).toEqual(entries);
  });
});

describe('发送历史：去重与截断', () => {
  it('新记录置顶；相同内容去重提升到最前', () => {
    let history = recordHistory(['第一条', '第二条'], '第二条');
    expect(history).toEqual(['第二条', '第一条']);
    history = recordHistory(history, '第三条');
    expect(history).toEqual(['第三条', '第二条', '第一条']);
    history = recordHistory(history, '第二条');
    expect(history).toEqual(['第二条', '第三条', '第一条']);
  });

  it('空白内容忽略；不改源数组', () => {
    const source = ['a'];
    expect(recordHistory(source, '   ')).toEqual(['a']);
    expect(source).toEqual(['a']);
  });

  it('历史上限 PROMPT_HISTORY_MAX：超出截断尾部', () => {
    let history: string[] = [];
    for (let i = 0; i < PROMPT_HISTORY_MAX + 5; i += 1) {
      history = recordHistory(history, `msg-${i}`);
    }
    expect(history).toHaveLength(PROMPT_HISTORY_MAX);
    expect(history[0]).toBe(`msg-${PROMPT_HISTORY_MAX + 4}`);
    expect(history).not.toContain('msg-0');
  });

  it('持久化往返：saveHistory 后 loadHistory 读回同一份', () => {
    const history = ['最近一条', '上一条'];
    saveHistory(history);
    expect(loadHistory()).toEqual(history);
  });
});
