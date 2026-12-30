/**
 * R93-G2：变更账本回滚弹窗 —— 展示「将回滚到哪个版本」+ 提交单飞锁。
 * 纯函数 resolveRollbackTarget 从真实数据取目标版本，拿不到就不显示（不猜）。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor, act } from '@testing-library/react';
import i18n from '../i18n';
import RollbackModal from '../pages/change-ledger/RollbackModal';
import { resolveRollbackTarget } from '../pages/change-ledger/rollbackTarget';
import { changeLedgerApi, type LedgerEntry } from '../pages/change-ledger/api';
import changeLedgerZh from '../locales/groups/changeLedger.zh';

vi.mock('../pages/change-ledger/api', () => ({
  changeLedgerApi: {
    list: vi.fn(),
    timeline: vi.fn(),
    get: vi.fn(),
    rollback: vi.fn(),
  },
}));

const mockedApi = vi.mocked(changeLedgerApi);

function makeEntry(over: Partial<LedgerEntry> = {}): LedgerEntry {
  return {
    id: 'e3333333-3333-4333-8333-333333333333',
    assetType: 'kb_article',
    assetId: 'doc-1',
    assetVersion: 4,
    action: 'update',
    beforeSnapshot: { title: '旧标题', version: 3 },
    afterSnapshot: { title: '新标题', version: 4 },
    diffFields: [],
    actorId: 1,
    reason: null,
    rollbackOfId: null,
    rolledBackAt: null,
    rolledBackById: null,
    createdAt: '2026-12-24T01:00:00Z',
    ...over,
  };
}

describe('resolveRollbackTarget — 从真实数据取目标版本', () => {
  it('kb article: beforeSnapshot.version is a positive integer → asset-version', () => {
    expect(resolveRollbackTarget(makeEntry())).toEqual({
      kind: 'asset-version',
      version: 3,
    });
  });

  it('system config without content version → ledger-version = assetVersion - 1', () => {
    const entry = makeEntry({
      assetType: 'system_config',
      assetVersion: 5,
      beforeSnapshot: { key: 'a.b', value: 'x' },
      afterSnapshot: { key: 'a.b', value: 'y' },
    });
    expect(resolveRollbackTarget(entry)).toEqual({
      kind: 'ledger-version',
      version: 4,
    });
  });

  it('first ledger version with no content version → null (no guessing)', () => {
    const entry = makeEntry({
      assetVersion: 1,
      beforeSnapshot: { title: '无版本号' },
    });
    expect(resolveRollbackTarget(entry)).toBeNull();
  });

  it('null entry / invalid version shapes → null', () => {
    expect(resolveRollbackTarget(null)).toBeNull();
    expect(
      resolveRollbackTarget(
        makeEntry({
          assetVersion: 1,
          beforeSnapshot: { version: '3' },
        }),
      ),
    ).toBeNull();
    expect(
      resolveRollbackTarget(
        makeEntry({
          assetVersion: 1,
          beforeSnapshot: { version: 0 },
        }),
      ),
    ).toBeNull();
    expect(
      resolveRollbackTarget(
        makeEntry({
          assetVersion: 1,
          beforeSnapshot: { version: 2.5 },
        }),
      ),
    ).toBeNull();
  });
});

describe('RollbackModal — target version line + single-flight submit', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    i18n.addResourceBundle('zh', 'translation', changeLedgerZh, true, true);
    act(() => {
      i18n.changeLanguage('zh');
    });
  });

  afterEach(() => cleanup());

  it('shows the target content version from the entry', async () => {
    render(
      <RollbackModal
        open
        entry={makeEntry()}
        onClose={() => {}}
        onSubmitted={() => {}}
      />,
    );
    const target = await screen.findByTestId('change-ledger-rollback-target');
    expect(target.textContent).toContain('v3');
  });

  it('shows ledger version when the asset has no content version', async () => {
    render(
      <RollbackModal
        open
        entry={makeEntry({
          assetType: 'system_config',
          assetVersion: 5,
          beforeSnapshot: { key: 'a.b', value: 'x' },
          afterSnapshot: { key: 'a.b', value: 'y' },
        })}
        onClose={() => {}}
        onSubmitted={() => {}}
      />,
    );
    const target = await screen.findByTestId('change-ledger-rollback-target');
    expect(target.textContent).toContain('v4');
  });

  it('hides the target line when no version can be derived', async () => {
    render(
      <RollbackModal
        open
        entry={makeEntry({ assetVersion: 1, beforeSnapshot: { title: 'x' } })}
        onClose={() => {}}
        onSubmitted={() => {}}
      />,
    );
    await screen.findByText('回滚变更');
    expect(screen.queryByTestId('change-ledger-rollback-target')).toBeNull();
  });

  it('double submit while running calls rollback once and blocks cancel', async () => {
    let resolveRollback: (v: LedgerEntry) => void = () => {};
    mockedApi.rollback.mockImplementation(
      () =>
        new Promise<LedgerEntry>((resolve) => {
          resolveRollback = resolve;
        }),
    );
    const onClose = vi.fn();
    const onSubmitted = vi.fn();
    render(
      <RollbackModal
        open
        entry={makeEntry()}
        onClose={onClose}
        onSubmitted={onSubmitted}
      />,
    );
    const ok = Array.from(document.body.querySelectorAll('.ant-modal button')).pop() as HTMLButtonElement;
    // 同一个 tick 内连点三次（状态还没 flush）：靠单飞锁保证只发一次请求。
    act(() => {
      ok.click();
      ok.click();
      ok.click();
    });
    await waitFor(() => expect(mockedApi.rollback).toHaveBeenCalledTimes(1));
    expect(mockedApi.rollback).toHaveBeenCalledTimes(1);
    // cancel while running is blocked (onClose not called)
    const cancel = Array.from(document.body.querySelectorAll('.ant-modal button'))[0] as HTMLButtonElement;
    fireEvent.click(cancel);
    expect(onClose).not.toHaveBeenCalled();
    await act(async () => {
      resolveRollback(makeEntry({ id: 'rb-1', action: 'rollback' }));
    });
    await waitFor(() => expect(onSubmitted).toHaveBeenCalledTimes(1));
  });
});