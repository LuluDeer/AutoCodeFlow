/**
 * R99-M3：409 漂移安全 params 的前端消费（当前版本 vs 目标版本摘要）。
 * 仅展示后端下发的元数据，不臆造差异、不自动重载、不绕过 409 保护。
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

/** 真实 api/client.ts 响应错误拦截器形态：reject(err.response?.data || err) 顶层错误体。 */
function divergedError(params: unknown) {
  return {
    code: 409,
    errorCode: 'CHANGE_LEDGER_STATE_DIVERGED',
    message: '资产已有后续修改，回滚将覆盖后续改动；如确认仍要回滚，请显式允许',
    params,
    data: null,
  };
}

/** 兼容原始 axios error 形态（未走共享 client 的直接调用方）。 */
function legacyAxiosError(params: unknown) {
  return { response: { data: divergedError(params) } };
}

describe('RollbackModal — 409 safe drift params', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    i18n.addResourceBundle('zh', 'translation', changeLedgerZh, true, true);
    act(() => {
      i18n.changeLanguage('zh');
    });
  });

  afterEach(() => cleanup());

  it('shows current version vs target version summary from real api/client top-level 409 body', async () => {
    mockedApi.rollback.mockRejectedValueOnce(
      divergedError({
        ledgerId: 'e3333333-3333-4333-8333-333333333333',
        assetId: 'doc-1',
        currentAssetVersion: 6,
        targetAssetVersion: 3,
        currentLedgerVersion: 7,
        currentUpdatedAt: '2026-12-30T08:00:00Z',
        currentRolledBackAt: null,
      }),
    );
    const onReloadLatest = vi.fn();
    const onSubmitted = vi.fn();
    const onClose = vi.fn();
    render(
      <RollbackModal
        open
        entry={makeEntry()}
        onClose={onClose}
        onSubmitted={onSubmitted}
        onReloadLatest={onReloadLatest}
      />
    );
    fireEvent.click(footerButtons().slice(-1)[0]);

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('当前版本 v6');
    expect(alert.textContent).toContain('目标版本 v3');
    expect(alert.textContent).toContain('账本版本 v7');
    expect(alert.textContent).toContain('2026-12-30T08:00:00Z');
    expect(alert.textContent).toContain('未知');
    expect(alert.textContent).not.toContain('后端未返回当前版本');
    expect(screen.getByTestId('change-ledger-reload-latest').textContent).toContain('重载最新');
    expect(footerButtons().slice(-1)[0].textContent).toBe('确认覆盖并回滚');
    expect(onReloadLatest).not.toHaveBeenCalled();
    expect(onSubmitted).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(mockedApi.rollback).toHaveBeenCalledTimes(1);
    expect(mockedApi.rollback).toHaveBeenCalledWith(expect.any(String), {
      reason: undefined,
      allowDiverged: false,
    });
  });

  it('handles partial params (system_config metadata only) without leaking content', async () => {
    mockedApi.rollback.mockRejectedValueOnce(
      divergedError({
        ledgerId: 'e3333333-3333-4333-8333-333333333333',
        assetId: 'ui.featureFlag',
        currentAssetVersion: null,
        targetAssetVersion: null,
        currentLedgerVersion: 2,
        currentUpdatedAt: '2026-12-30T09:00:00Z',
        currentRolledBackAt: '2026-12-30T07:00:00Z',
      }),
    );
    render(
      <RollbackModal
        open
        entry={makeEntry({ assetType: 'system_config', assetId: 'ui.featureFlag' })}
        onClose={() => {}}
        onSubmitted={() => {}}
      />
    );
    fireEvent.click(footerButtons().slice(-1)[0]);

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('账本版本 v2');
    expect(alert.textContent).toContain('当前版本 未知');
    expect(alert.textContent).toContain('2026-12-30T07:00:00Z');
    expect(alert.textContent).not.toContain('旧标题');
    expect(alert.textContent).not.toContain('新标题');
  });

  it('falls back to legacy summary when params are null or absent', async () => {
    mockedApi.rollback.mockRejectedValueOnce(divergedError(null));
    render(
      <RollbackModal open entry={makeEntry()} onClose={() => {}} onSubmitted={() => {}} />
    );
    fireEvent.click(footerButtons().slice(-1)[0]);
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('后端未返回当前版本或差异摘要');
    expect(screen.getByTestId('change-ledger-reload-latest')).toBeTruthy();
  });

  it('still reads legacy nested axios error shape for direct callers', async () => {
    mockedApi.rollback.mockRejectedValueOnce(
      legacyAxiosError({ currentAssetVersion: 5, targetAssetVersion: 2, currentLedgerVersion: 6 }),
    );
    render(
      <RollbackModal open entry={makeEntry()} onClose={() => {}} onSubmitted={() => {}} />
    );
    fireEvent.click(footerButtons().slice(-1)[0]);
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('当前版本 v5');
    expect(alert.textContent).toContain('目标版本 v2');
    expect(alert.textContent).toContain('账本版本 v6');
    expect(screen.getByTestId('change-ledger-reload-latest')).toBeTruthy();
  });

  it('keeps single-flight lock and cancel blocking after an enriched 409', async () => {
    mockedApi.rollback
      .mockRejectedValueOnce(
        divergedError({ currentAssetVersion: 6, targetAssetVersion: 3, currentLedgerVersion: 7 }),
      )
      .mockImplementation(() => new Promise<LedgerEntry>(() => {}));
    const onClose = vi.fn();
    render(
      <RollbackModal open entry={makeEntry()} onClose={onClose} onSubmitted={() => {}} />
    );
    fireEvent.click(footerButtons().slice(-1)[0]);
    await screen.findByRole('alert');
    const ok = Array.from(document.body.querySelectorAll('.ant-modal-footer button')).pop() as HTMLButtonElement;
    act(() => { ok.click(); ok.click(); ok.click(); });
    await waitFor(() => expect(mockedApi.rollback).toHaveBeenCalledTimes(2));
    fireEvent.click(footerButtons()[0]);
    expect(onClose).not.toHaveBeenCalled();
    // 第二次（409 后显式覆盖）携带 allowDiverged: true。
    expect(mockedApi.rollback).toHaveBeenLastCalledWith(expect.any(String), {
      reason: undefined,
      allowDiverged: true,
    });
  });
});
