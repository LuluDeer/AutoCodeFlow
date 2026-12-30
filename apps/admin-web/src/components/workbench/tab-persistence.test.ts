import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  TAB_PERSISTENCE_TICK_MS,
  createTabPersistence,
  type TabPersistenceStorage,
} from './tab-persistence';

interface Snapshot {
  tabs: string[];
  activeTabId: string | null;
}

const EMPTY: Snapshot = { tabs: [], activeTabId: null };

function memoryStorage(initial: Record<string, string> = {}) {
  const map = new Map<string, string>(Object.entries(initial));
  const getItem = vi.fn((key: string) => map.get(key) ?? null);
  const setItem = vi.fn((key: string, value: string) => {
    map.set(key, value);
  });
  const storage: TabPersistenceStorage = { getItem, setItem };
  return { map, getItem, setItem, storage };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('tab-persistence - load(fallback) + start(getSnapshot) -> disposer (R16 pattern)', () => {
  it('load: parseable raw -> snapshot; bad JSON -> fallback', () => {
    const ok = memoryStorage({ k: JSON.stringify({ tabs: ['a'], activeTabId: 'a' }) });
    const pOk = createTabPersistence<Snapshot>({ storage: ok.storage, key: 'k' });
    expect(pOk.load(EMPTY)).toEqual({ tabs: ['a'], activeTabId: 'a' });

    const bad = memoryStorage({ k: '{not-json' });
    const pBad = createTabPersistence<Snapshot>({ storage: bad.storage, key: 'k' });
    expect(pBad.load(EMPTY)).toEqual(EMPTY);
  });

  it('load: custom parse returning null / throwing -> fallback; no storage -> fallback', () => {
    const s = memoryStorage({ k: 'raw-value' });
    const nullParse = createTabPersistence<Snapshot>({
      storage: s.storage,
      key: 'k',
      parse: () => null,
    });
    expect(nullParse.load(EMPTY)).toEqual(EMPTY);
    const throwParse = createTabPersistence<Snapshot>({
      storage: s.storage,
      key: 'k',
      parse: () => {
        throw new Error('boom');
      },
    });
    expect(throwParse.load(EMPTY)).toEqual(EMPTY);
    const noStorage = createTabPersistence<Snapshot>({ storage: null, key: 'k' });
    expect(noStorage.load(EMPTY)).toEqual(EMPTY);
  });

  it('start: load-then-start writes no baseline; a snapshot change writes back on the throttle tick', () => {
    vi.useFakeTimers();
    const stored = { tabs: ['a'], activeTabId: 'a' };
    const s = memoryStorage({ k: JSON.stringify(stored) });
    const p = createTabPersistence<Snapshot>({ storage: s.storage, key: 'k' });
    let snap: Snapshot = p.load(EMPTY);
    const dispose = p.start(() => snap);

    vi.advanceTimersByTime(TAB_PERSISTENCE_TICK_MS * 3);
    expect(s.setItem).not.toHaveBeenCalled();

    snap = { tabs: ['a', 'b'], activeTabId: 'b' };
    vi.advanceTimersByTime(TAB_PERSISTENCE_TICK_MS);
    expect(s.setItem).toHaveBeenCalledTimes(1);
    expect(JSON.parse(s.map.get('k') ?? 'null')).toEqual(snap);

    // 同一个快照后续 tick 不再重复写回。
    vi.advanceTimersByTime(TAB_PERSISTENCE_TICK_MS * 3);
    expect(s.setItem).toHaveBeenCalledTimes(1);
    dispose();
  });

  it('no writes after the disposer runs', () => {
    vi.useFakeTimers();
    const s = memoryStorage();
    const p = createTabPersistence<Snapshot>({ storage: s.storage, key: 'k' });
    let snap: Snapshot = { tabs: ['a'], activeTabId: 'a' };
    const dispose = p.start(() => snap);
    dispose();
    snap = { tabs: ['a', 'b'], activeTabId: 'b' };
    vi.advanceTimersByTime(TAB_PERSISTENCE_TICK_MS * 5);
    expect(s.setItem).not.toHaveBeenCalled();
  });

  it('flush writes immediately; storage=null start returns a no-op disposer and never throws', () => {
    const s = memoryStorage();
    const p = createTabPersistence<Snapshot>({ storage: s.storage, key: 'k' });
    p.flush(() => ({ tabs: ['x'], activeTabId: 'x' }));
    expect(JSON.parse(s.map.get('k') ?? 'null')).toEqual({ tabs: ['x'], activeTabId: 'x' });

    const noStorage = createTabPersistence<Snapshot>({ storage: null, key: 'k' });
    const dispose = noStorage.start(() => EMPTY);
    expect(() => {
      dispose();
      noStorage.flush(() => EMPTY);
    }).not.toThrow();
  });

  it('throwing storage (quota / private mode): load falls back, start survives', () => {
    vi.useFakeTimers();
    const throwing: TabPersistenceStorage = {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('quota');
      },
    };
    const p = createTabPersistence<Snapshot>({ storage: throwing, key: 'k' });
    expect(p.load(EMPTY)).toEqual(EMPTY);
    let snap: Snapshot = { tabs: ['a'], activeTabId: 'a' };
    const dispose = p.start(() => snap);
    snap = { tabs: ['b'], activeTabId: 'b' };
    expect(() => vi.advanceTimersByTime(TAB_PERSISTENCE_TICK_MS)).not.toThrow();
    dispose();
  });
});
