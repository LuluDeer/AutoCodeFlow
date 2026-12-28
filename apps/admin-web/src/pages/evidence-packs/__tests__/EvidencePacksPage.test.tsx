import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ConfigProvider } from 'antd';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import * as evidencePacksApi from '../../../api/evidencePacks';
import i18n from '../../../i18n';
import EvidencePacksPage from '../EvidencePacksPage';
import type {
  EvidencePackDetail,
  EvidencePackListItem,
  EvidencePackVerifyResult,
} from '../types';

vi.mock('../../../api/evidencePacks', () => ({
  listEvidencePacks: vi.fn(),
  createEvidencePack: vi.fn(),
  getEvidencePack: vi.fn(),
  sealEvidencePack: vi.fn(),
  verifyEvidencePack: vi.fn(),
  downloadEvidencePack: vi.fn(),
}));

vi.mock('../../../utils/toast', () => ({
  message: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
  },
}));

const api = vi.mocked(evidencePacksApi, true);

const FUTURE_RETENTION = '2099-12-31T23:59:59.000Z';
const SHA_READY =
  'a1b2c3d4e5f60718293a4b5c6d7e8f9011223344556677889900aabbccddeeff';
const SHA_SEALED =
  'ffeeddccbbaa0099887766554433221109f8e7d6c5b4a39281706f5e4d3c2b1a';

const readyPack: EvidencePackListItem = {
  id: '11111111-1111-4111-8111-111111111111',
  title: 'Q1 数字员工离职交接证据包',
  scopeType: 'employee',
  scopeId: '00000000-0000-4000-8000-000000000001',
  periodStart: '2026-01-01T00:00:00.000Z',
  periodEnd: '2026-03-31T23:59:59.000Z',
  status: 'ready',
  sha256: SHA_READY,
  sizeBytes: 4096,
  summaryCounts: {
    sessions: 12,
    deliverables: 5,
    approvals: 3,
    auditEvents: 27,
  },
  retentionUntil: null,
  sealedAt: null,
  sealedBy: null,
  createdBy: 'admin-1',
  createdAt: '2026-04-01T09:00:00.000Z',
};

const sealedPack: EvidencePackListItem = {
  id: '22222222-2222-4222-8222-222222222222',
  title: '核心研发项目年度合规封存包',
  scopeType: 'project',
  scopeId: '00000000-0000-4000-8000-000000000002',
  periodStart: '2026-01-01T00:00:00.000Z',
  periodEnd: '2026-06-30T23:59:59.000Z',
  status: 'sealed',
  sha256: SHA_SEALED,
  sizeBytes: 12288,
  summaryCounts: {
    sessions: 30,
    deliverables: 18,
    approvals: 9,
    auditEvents: 88,
  },
  retentionUntil: FUTURE_RETENTION,
  sealedAt: '2026-07-01T10:00:00.000Z',
  sealedBy: 'admin-1',
  createdBy: 'admin-1',
  createdAt: '2026-07-01T09:30:00.000Z',
};

const detailWithDegraded: EvidencePackDetail = {
  ...readyPack,
  markdownSummary: [
    '# 合规与交接证据包：Q1 数字员工离职交接证据包',
    '',
    '## 1. 档案元数据与完整性指纹',
    '',
    '| 字段 | 值 |',
    '| --- | --- |',
    `| SHA-256 指纹 | \`${SHA_READY}\` |`,
    '',
    '## 2. 汇总统计',
    '- **会话**: 12',
  ].join('\n'),
  bundleJson: {
    schemaVersion: '1.0',
    generatedAt: readyPack.createdAt,
    title: readyPack.title,
    scope: {
      type: 'employee',
      id: readyPack.scopeId,
      resolvedLabel: '研发助手 Alpha',
      metadata: null,
    },
    period: {
      start: readyPack.periodStart,
      end: readyPack.periodEnd,
    },
    actor: { id: 'admin-1', username: 'admin' },
    summaryCounts: readyPack.summaryCounts,
    truncated: {
      sessions: false,
      deliverables: false,
      approvals: false,
      auditEvents: true,
    },
    sectionHealth: {
      scopeMetadata: 'ok',
      sessions: 'ok',
      deliverables: 'ok',
      approvals: 'ok',
      auditEvents: 'degraded',
      costSummary: 'ok',
    },
    degradedSections: [
      { section: 'auditEvents', reason: 'audit_logs query timed out (fallback empty)' },
    ],
    sessions: [],
    deliverables: [],
    approvals: [],
    auditEvents: [],
    costSummary: {
      currency: 'USD',
      totalSteps: 40,
      pricedSteps: 40,
      unpricedSteps: 0,
      totalTokensIn: 12000,
      totalTokensOut: 3400,
      stepCostMicroUsd: '1500000',
      stepCostUsd: 1.5,
      gatewayCalls: 12,
      gatewayTokensIn: 12000,
      gatewayTokensOut: 3400,
      byModel: [],
      note: null,
    },
  },
};

function mountPage() {
  return render(
    <ConfigProvider
      theme={{ token: { motion: false } }}
      button={{ autoInsertSpace: false }}
      virtual={false}
    >
      <EvidencePacksPage />
    </ConfigProvider>,
  );
}

beforeEach(async () => {
  await i18n.changeLanguage('zh');
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  api.listEvidencePacks.mockResolvedValue({
    items: [readyPack, sealedPack],
    total: 2,
    page: 1,
    pageSize: 20,
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

describe('EvidencePacksPage', () => {
  it('renders KPI cards, table rows, summary chips, short SHA-256, and bilingual switch', async () => {
    mountPage();

    await screen.findByText(readyPack.title);
    expect(screen.getByText(sealedPack.title)).toBeTruthy();

    expect(
      within(screen.getByTestId('evidence-packs-kpi-total')).getByText('2'),
    ).toBeTruthy();
    expect(
      within(screen.getByTestId('evidence-packs-kpi-sealed')).getByText('1'),
    ).toBeTruthy();
    expect(
      within(screen.getByTestId('evidence-packs-kpi-retention')).getByText('1'),
    ).toBeTruthy();

    expect(screen.getByText('a1b2c3d4…ddeeff')).toBeTruthy();
    expect(screen.getByText('会话 12')).toBeTruthy();
    expect(screen.getByText('就绪')).toBeTruthy();
    expect(screen.getByText('已封存')).toBeTruthy();

    const sealedSealBtn = screen.getByTestId(`pack-seal-btn-${sealedPack.id}`);
    expect((sealedSealBtn as HTMLButtonElement).disabled).toBe(true);

    await act(async () => {
      await i18n.changeLanguage('en');
    });
    expect(screen.getByText('Compliance & Offboarding Evidence Packs')).toBeTruthy();
    expect(screen.getByText('New Evidence Pack')).toBeTruthy();
  });

  it('opens summary drawer with degraded section alert and formatted markdown', async () => {
    api.getEvidencePack.mockResolvedValue(detailWithDegraded);
    mountPage();

    const summaryBtn = await screen.findByTestId(`pack-summary-btn-${readyPack.id}`);
    fireEvent.click(summaryBtn);

    await screen.findByTestId('evidence-pack-detail-drawer');
    expect(api.getEvidencePack).toHaveBeenCalledWith(readyPack.id, expect.any(AbortSignal));
    expect(screen.getByTestId('evidence-pack-degraded-alert')).toBeTruthy();
    expect(screen.getByText(/audit_logs query timed out/)).toBeTruthy();
    expect(screen.getByTestId('evidence-pack-markdown-viewer')).toBeTruthy();
    expect(screen.getByText('研发助手 Alpha')).toBeTruthy();
  });

  it('verifies pack integrity and displays green pass or red tamper verdict', async () => {
    const tamperedResult: EvidencePackVerifyResult = {
      id: readyPack.id,
      verified: false,
      expectedSha256: SHA_READY,
      actualSha256: SHA_SEALED,
      sha256Match: false,
      sizeMatch: false,
      expectedSizeBytes: 4096,
      actualSizeBytes: 4100,
      status: 'ready',
      sealedAt: null,
      sealedBy: null,
      retentionUntil: null,
      retentionActive: false,
      checkedAt: '2026-04-02T10:00:00.000Z',
    };
    api.verifyEvidencePack.mockResolvedValueOnce(tamperedResult);

    mountPage();

    const verifyBtn = await screen.findByTestId(`pack-verify-btn-${readyPack.id}`);
    fireEvent.click(verifyBtn);

    await screen.findByTestId('evidence-pack-verify-fail');
    expect(api.verifyEvidencePack).toHaveBeenCalledWith(
      readyPack.id,
      expect.any(AbortSignal),
    );
    expect(screen.getByText(SHA_READY)).toBeTruthy();
    expect(screen.getByText(SHA_SEALED)).toBeTruthy();
  });

  it('seals a ready pack with retention days via confirmation modal', async () => {
    const sealedUpdated: EvidencePackDetail = {
      ...detailWithDegraded,
      status: 'sealed',
      retentionUntil: FUTURE_RETENTION,
      sealedAt: '2026-04-02T12:00:00.000Z',
      sealedBy: 'admin-1',
    };
    api.sealEvidencePack.mockResolvedValueOnce(sealedUpdated);

    mountPage();

    const sealBtn = await screen.findByTestId(`pack-seal-btn-${readyPack.id}`);
    fireEvent.click(sealBtn);

    const confirmBtn = await screen.findByRole('button', { name: /确认封存并锁定/ });
    fireEvent.click(confirmBtn);

    await waitFor(() => {
      expect(api.sealEvidencePack).toHaveBeenCalledWith(readyPack.id, {
        retentionDays: 180,
      });
    });
  });

  it('creates a new evidence pack from modal and triggers download actions', async () => {
    api.createEvidencePack.mockResolvedValueOnce(detailWithDegraded);
    api.downloadEvidencePack.mockResolvedValueOnce({
      filename: `evidence-pack-${readyPack.id}.json`,
      format: 'json',
      sha256: SHA_READY,
      status: 'ready',
      sizeBytes: 4096,
    });

    mountPage();

    const createBtn = await screen.findByTestId('evidence-packs-create-btn');
    fireEvent.click(createBtn);

    const titleInput = await screen.findByTestId('create-pack-title-input');
    const scopeIdInput = screen.getByTestId('create-pack-scope-id-input');
    fireEvent.change(titleInput, { target: { value: '测试离职交接包' } });
    fireEvent.change(scopeIdInput, {
      target: { value: '00000000-0000-4000-8000-000000000001' },
    });

    const submitBtn = screen.getByRole('button', { name: '立即生成证据包' });
    fireEvent.click(submitBtn);

    await waitFor(() => {
      expect(api.createEvidencePack).toHaveBeenCalledWith(
        expect.objectContaining({
          title: '测试离职交接包',
          scopeType: 'employee',
          scopeId: '00000000-0000-4000-8000-000000000001',
          retentionDays: 180,
        }),
      );
    });

    await screen.findByTestId('evidence-pack-detail-drawer');
    const jsonDownloadBtn = screen.getByRole('button', { name: /JSON/ });
    fireEvent.click(jsonDownloadBtn);

    await waitFor(() => {
      expect(api.downloadEvidencePack).toHaveBeenCalledWith(readyPack.id, 'json');
    });
  });
});
