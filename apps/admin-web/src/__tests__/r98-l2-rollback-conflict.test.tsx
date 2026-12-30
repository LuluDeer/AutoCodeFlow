/**
 * R98-L2：RollbackModal 409 状态漂移冲突反馈。
 * 后端 409 载荷仅含 errorCode/message/params=null，没有当前版本或差异摘要；
 * 弹窗只展示已有条目事实（id/资产/目标版本）与显式「重载最新」动作，
 * 不臆造当前差异、不自动重载、不绕过 409 保护。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor, act } from '@testing-library/react';
import i18n from '../i18n';
import RollbackModal from '../pages/change-ledger/RollbackModal';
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

function footerButtons(): HTMLButtonElement[] {
  return Array.from(document.body.querySelectorAll('.ant-modal-footer button')) as HTMLButtonElement[];
}

const divergedError = {
  response: { data: { errorCode: 'CHANGE_LEDGER_STATE_DIVERGED' } },
};

describe('RollbackModal — 409 drift conflict feedback', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    i18n.addResourceBundle('zh', 'translation', changeLedgerZh, true, true);
    act(() => {
      i18n.changeLanguage('zh');
    });
  });

  afterEach(() => cleanup());

  it('shows role=alert with known entry facts and an explicit Reload Latest action; never auto-reloads', async () => {
    mockedApi.rollback.mockRejectedValueOnce(divergedError);
    const onReloadLatest = vi.fn();
    const onSubmitted = vi.fn();
    const onClose = vi.fn();
    const entry = makeEntry();
    render(
      <RollbackModal
        open
        entry={entry}
        onClose={onClose}
        onSubmitted={onSubmitted}
        onReloadLatest={onReloadLatest}
      />
    );
    const [ok] = footerButtons().slice(-1);
    fireEvent.click(ok);

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('资产已有后续修改');
    expect(alert.textContent).toContain(entry.id);
    expect(alert.textContent).toContain('doc-1');
    expect(alert.textContent).toContain('后端未返回当前版本或差异摘要');
    expect(screen.getByTestId('change-ledger-rollback-target').textContent).toContain('v3');
    expect(screen.getByTestId('change-ledger-reload-latest').textContent).toContain('重载最新');
    expect(footerButtons()[footerButtons().length - 1].textContent).toBe('确认覆盖并回滚');
    // 409 本身不触发任何自动重载或关闭。
    expect(onReloadLatest).not.toHaveBeenCalled();
    expect(onSubmitted).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('reloads only after explicit user click and does not submit rollback or bypass 409', async () => {
    mockedApi.rollback.mockRejectedValueOnce(divergedError);
    const onReloadLatest = vi.fn();
    const onClose = vi.fn();
    render(
      <RollbackModal
        open
        entry={makeEntry()}
        onClose={onClose}
        onSubmitted={() => {}}
        onReloadLatest={onReloadLatest}
      />
    );
    fireEvent.click(footerButtons().slice(-1)[0]);
    await screen.findByRole('alert');
    fireEvent.click(screen.getByTestId('change-ledger-reload-latest'));
    expect(onReloadLatest).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(mockedApi.rollback).toHaveBeenCalledTimes(1);
    expect(mockedApi.rollback).toHaveBeenCalledWith(expect.any(String), {
      reason: undefined,
      allowDiverged: false,
    });
  });

  it('falls back to production onSubmitted (list reload) when no dedicated reload prop is passed', async () => {
    mockedApi.rollback.mockRejectedValueOnce(divergedError);
    const onSubmitted = vi.fn();
    render(
      <RollbackModal open entry={makeEntry()} onClose={() => {}} onSubmitted={onSubmitted} />
    );
    fireEvent.click(footerButtons().slice(-1)[0]);
    await screen.findByRole('alert');
    fireEvent.click(screen.getByTestId('change-ledger-reload-latest'));
    expect(onSubmitted).toHaveBeenCalledTimes(1);
    expect(mockedApi.rollback).toHaveBeenCalledTimes(1);
  });

  it('keeps single-flight lock and cancel blocking while a rollback request is in flight', async () => {
    let resolveRollback: (v: LedgerEntry) => void = () => {};
    mockedApi.rollback.mockImplementation(
      () => new Promise<LedgerEntry>((resolve) => { resolveRollback = resolve; }),
    );
    const onClose = vi.fn();
    render(
      <RollbackModal open entry={makeEntry()} onClose={onClose} onSubmitted={() => {}} />
    );
    const ok = Array.from(document.body.querySelectorAll('.ant-modal button')).pop() as HTMLButtonElement;
    act(() => { ok.click(); ok.click(); ok.click(); });
    await waitFor(() => expect(mockedApi.rollback).toHaveBeenCalledTimes(1));
    fireEvent.click(footerButtons()[0]);
    expect(onClose).not.toHaveBeenCalled();
    await act(async () => { resolveRollback(makeEntry({ id: 'rb-1', action: 'rollback' })); });
    expect(mockedApi.rollback).toHaveBeenCalledTimes(1);
  });
});