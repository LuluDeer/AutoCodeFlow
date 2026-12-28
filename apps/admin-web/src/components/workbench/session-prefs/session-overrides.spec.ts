/**
 * R40-S8：会话置顶/归档/重命名纯函数单测。
 * 覆盖：置顶排序、归档过滤、重命名与恢复默认、损坏 JSON 回退、空记录摘除、归档计数。
 */
import { beforeEach, describe, expect, it } from 'vitest';
import type { WorkbenchSessionListItem } from '../../../pages/workbench/types-public';
import {
  applySessionOverrides,
  countArchived,
  loadOverrides,
  normalizeOverrides,
  saveOverrides,
  setCustomTitle,
  toggleArchived,
  togglePinned,
  type SessionOverrideMap,
} from './session-overrides';

function makeSession(id: string, title: string): WorkbenchSessionListItem {
  return {
    sessionId: id,
    title,
    kind: 'chat',
    status: 'succeeded',
    createdAt: `2026-12-01T10:00:00.000Z`,
    updatedAt: `2026-12-01T10:00:00.000Z`,
  };
}

const SESSIONS = [
  makeSession('s-1', 'first'),
  makeSession('s-2', 'second'),
  makeSession('s-3', 'third'),
  makeSession('s-4', 'fourth'),
];

beforeEach(() => {
  localStorage.clear();
});

describe('normalizeOverrides：损坏与非法形状回退', () => {
  it('非对象 / 数组 / null / 字符串 → 空映射', () => {
    expect(normalizeOverrides(null)).toEqual({});
    expect(normalizeOverrides([])).toEqual({});
    expect(normalizeOverrides('garbage')).toEqual({});
    expect(normalizeOverrides(42)).toEqual({});
  });

  it('逐条剔除非法字段，保留合法记录', () => {
    const raw = {
      's-1': { pinned: true, archived: 'yes', customTitle: 123 },
      's-2': { archived: false },
      's-3': { bogus: true },
      '': { pinned: true },
    };
    expect(normalizeOverrides(raw)).toEqual({
      's-1': { pinned: true },
      's-2': { archived: false },
    });
  });

  it('损坏 JSON 落库后 loadOverrides 回落空映射，不抛错', () => {
    localStorage.setItem(
      'acf.workbench.session-overrides.v1#global',
      '{not-json',
    );
    expect(loadOverrides()).toEqual({});
  });
});

describe('applySessionOverrides：置顶排序与归档过滤', () => {
  it('置顶行浮到最前，同组保持原始相对顺序', () => {
    const overrides: SessionOverrideMap = {
      's-3': { pinned: true },
      's-1': { pinned: true },
    };
    const { visible } = applySessionOverrides(SESSIONS, overrides);
    expect(visible.map((view) => view.item.sessionId)).toEqual([
      's-1',
      's-3',
      's-2',
      's-4',
    ]);
    expect(visible[0].pinned).toBe(true);
    expect(visible[1].pinned).toBe(true);
    expect(visible[2].pinned).toBe(false);
  });

  it('归档会话进入 archived 桶，visible 中不出现', () => {
    const overrides: SessionOverrideMap = { 's-2': { archived: true } };
    const { visible, archived } = applySessionOverrides(SESSIONS, overrides);
    expect(visible.map((view) => view.item.sessionId)).toEqual([
      's-1',
      's-3',
      's-4',
    ]);
    expect(archived.map((view) => view.item.sessionId)).toEqual(['s-2']);
    expect(archived[0].archived).toBe(true);
  });

  it('归档且置顶的会话仍归入 archived 桶', () => {
    const overrides: SessionOverrideMap = {
      's-1': { archived: true, pinned: true },
    };
    const { visible, archived } = applySessionOverrides(SESSIONS, overrides);
    expect(visible.map((view) => view.item.sessionId)).toEqual([
      's-2',
      's-3',
      's-4',
    ]);
    expect(archived.map((view) => view.item.sessionId)).toEqual(['s-1']);
  });

  it('countArchived 只统计归档项', () => {
    const overrides: SessionOverrideMap = {
      's-1': { archived: true },
      's-4': { archived: true },
    };
    expect(countArchived(SESSIONS, overrides)).toBe(2);
  });
});

describe('重命名：自定义标题与恢复默认', () => {
  it('customTitle 作为 displayTitle；空白标题回落默认名', () => {
    const overrides: SessionOverrideMap = {
      's-2': { customTitle: '  我的重点会话  ' },
    };
    const { visible } = applySessionOverrides(SESSIONS, overrides);
    const row = visible.find((view) => view.item.sessionId === 's-2');
    expect(row?.displayTitle).toBe('我的重点会话');
    expect(row?.customTitle).toBe('我的重点会话');
  });

  it('setCustomTitle 传空串/ null 清除自定义名，恢复默认标题', () => {
    let map: SessionOverrideMap = { 's-2': { customTitle: '旧名字' } };
    map = setCustomTitle(map, 's-2', '   ');
    expect(map['s-2']).toBeUndefined();
    const { visible } = applySessionOverrides(SESSIONS, map);
    const row = visible.find((view) => view.item.sessionId === 's-2');
    expect(row?.displayTitle).toBe('second');
    expect(row?.customTitle).toBeUndefined();

    map = setCustomTitle(map, 's-2', null);
    expect(map['s-2']).toBeUndefined();
  });
});

describe('动作切换：空记录摘除且不改源映射', () => {
  it('togglePinned 再次切换后记录被摘除', () => {
    let map: SessionOverrideMap = {};
    map = togglePinned(map, 's-1');
    expect(map['s-1']).toEqual({ pinned: true });
    map = togglePinned(map, 's-1');
    expect(map['s-1']).toBeUndefined();
  });

  it('toggleArchived 保留同条目的其它覆盖态', () => {
    let map: SessionOverrideMap = { 's-1': { customTitle: '保留' } };
    map = toggleArchived(map, 's-1');
    expect(map['s-1']).toEqual({ customTitle: '保留', archived: true });
    map = toggleArchived(map, 's-1');
    expect(map['s-1']).toEqual({ customTitle: '保留' });
  });

  it('持久化往返：saveOverrides 后 loadOverrides 读回同一份映射', () => {
    const map: SessionOverrideMap = {
      's-1': { pinned: true, customTitle: '重点' },
    };
    saveOverrides(map);
    expect(loadOverrides()).toEqual(map);
  });
});
