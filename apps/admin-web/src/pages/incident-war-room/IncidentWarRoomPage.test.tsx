import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

import {
  incidentWarRoomApi,
  type IncidentPostmortemExportDto,
  type IncidentWarRoomDetailDto,
  type IncidentWarRoomDto,
  type IncidentWarRoomEventDto,
  type IncidentWarRoomListResponseDto,
} from '../../api/incidentWarRoom';
import { projectsApi } from '../../api/projects';
import { sopsApi } from '../../api/sops';
import i18n from '../../i18n';
import { useAuthStore } from '../../store/auth';
import { copyText } from '../../utils/clipboard';
import { message } from '../../utils/toast';
import IncidentWarRoomPage from './IncidentWarRoomPage';
import { formatShortId } from './incidentWarRoomTypes';

vi.mock('../../api/incidentWarRoom', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../../api/incidentWarRoom')>();
  return {
    ...actual,
    incidentWarRoomApi: {
      list: vi.fn(),
      create: vi.fn(),
      get: vi.fn(),
      update: vi.fn(),
      appendEvent: vi.fn(),
      exportPostmortem: vi.fn(),
    },
  };
});

vi.mock('../../api/projects', () => ({
  projectsApi: {
    list: vi.fn().mockResolvedValue([
      { id: '11111111-1111-4111-8111-111111111111', name: 'Core Payments' },
    ]),
  },
}));

vi.mock('../../api/employees', () => ({
  employeesApi: {
    list: vi.fn().mockResolvedValue({
      items: [{ id: 'emp-sre-001', name: 'On-Call SRE' }],
      total: 1,
    }),
  },
}));

vi.mock('../../api/sops', () => ({
  sopsApi: {
    list: vi.fn().mockResolvedValue({
      items: [{ id: 'sop-rollback-001', name: 'Payment Rollback Runbook' }],
      total: 1,
    }),
  },
}));

vi.mock('../../utils/clipboard', () => ({
  copyText: vi.fn(),
}));

const mockedApi = vi.mocked(incidentWarRoomApi, true);
const mockedCopyText = vi.mocked(copyText);

const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) {
  g.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}
if (!window.matchMedia) {
  window.matchMedia = ((q: string) => ({
    matches: false,
    media: q,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

const ROOM_1_EVENTS: IncidentWarRoomEventDto[] = [
  {
    id: 'ev-1',
    warRoomId: 'wr-1001',
    eventKind: 'alert',
    title: 'Gateway P99 latency > 8000ms',
    detail: 'Triggered by synthetic probe across us-east-1.',
    sourceRef: 'alert:pd-4821',
    actorUserId: 1,
    actorEmployeeId: null,
    occurredAt: '2026-12-27T01:00:00.000Z',
    createdAt: '2026-12-27T01:00:00.000Z',
  },
  {
    id: 'ev-2',
    warRoomId: 'wr-1001',
    eventKind: 'triage',
    title: 'Identified connection pool exhaustion on shard-03',
    detail: 'Pool saturated at 200/200 connections after config rollout.',
    sourceRef: 'exec-101',
    actorUserId: 1,
    actorEmployeeId: 'emp-sre-001',
    occurredAt: '2026-12-27T01:08:00.000Z',
    createdAt: '2026-12-27T01:08:00.000Z',
  },
];

const ROOM_1_DETAIL: IncidentWarRoomDetailDto = {
  id: 'wr-1001',
  projectId: '11111111-1111-4111-8111-111111111111',
  title: 'Payment Gateway Timeout Spike',
  severity: 'SEV1',
  status: 'open',
  summary: 'Checkout timeouts impacting 18% of requests in us-east-1.',
  leadUserId: 1,
  linkedExecutionIds: ['exec-101'],
  linkedSessionIds: ['sess-202'],
  linkedOrchestrationRunIds: ['run-303'],
  linkedSopIds: ['sop-rollback-001'],
  participatingEmployeeIds: ['emp-sre-001'],
  actionItems: [
    {
      id: 'act-1',
      title: 'Drain shard-03 traffic and apply pool cap patch',
      kind: 'patch',
      status: 'open',
      ownerNote: 'SRE-OnCall',
    },
    {
      id: 'act-2',
      title: 'Verify pool saturation alert threshold',
      kind: 'monitor',
      status: 'done',
      ownerNote: 'Obs-Team',
    },
  ],
  createdBy: 1,
  resolvedAt: null,
  createdAt: '2026-12-27T01:00:00.000Z',
  updatedAt: '2026-12-27T01:08:00.000Z',
  events: ROOM_1_EVENTS,
};

const ROOM_2_SUMMARY: IncidentWarRoomDto = {
  id: 'wr-1002',
  projectId: null,
  title: 'Webhook Retry Backlog',
  severity: 'SEV2',
  status: 'mitigating',
  summary: 'Delayed partner callbacks due to downstream rate limiting.',
  leadUserId: 2,
  linkedExecutionIds: [],
  linkedSessionIds: [],
  linkedOrchestrationRunIds: [],
  linkedSopIds: [],
  participatingEmployeeIds: [],
  actionItems: [
    {
      id: 'act-20',
      title: 'Raise backoff jitter ceiling',
      kind: 'config',
      status: 'open',
    },
  ],
  createdBy: 2,
  resolvedAt: null,
  createdAt: '2026-12-27T00:20:00.000Z',
  updatedAt: '2026-12-27T00:45:00.000Z',
};

const ROOM_3_SUMMARY: IncidentWarRoomDto = {
  id: 'wr-1003',
  projectId: null,
  title: 'Redis Cache Eviction Spike',
  severity: 'SEV3',
  status: 'resolved',
  summary: 'Resolved after TTL normalization.',
  leadUserId: 1,
  linkedExecutionIds: [],
  linkedSessionIds: [],
  linkedOrchestrationRunIds: [],
  linkedSopIds: [],
  participatingEmployeeIds: [],
  actionItems: [],
  createdBy: 1,
  resolvedAt: '2026-12-26T22:00:00.000Z',
  createdAt: '2026-12-26T21:00:00.000Z',
  updatedAt: '2026-12-26T22:00:00.000Z',
};

const LIST_FIXTURE: IncidentWarRoomListResponseDto = {
  items: [ROOM_1_DETAIL, ROOM_2_SUMMARY, ROOM_3_SUMMARY],
  total: 3,
};

const POSTMORTEM_FIXTURE: IncidentPostmortemExportDto = {
  schemaVersion: 'incident-postmortem.v1',
  warRoomId: 'wr-1001',
  filename: 'incident-postmortem-wr1001.md',
  markdown: [
    '# Incident Postmortem: Payment Gateway Timeout Spike',
    '',
    '## Executive Summary',
    'Checkout timeouts impacting 18% of requests in `us-east-1`. Token `[REDACTED]` scrubbed.',
    '',
    '## Timeline',
    '| Time | Kind | Event |',
    '| --- | --- | --- |',
    '| 2026-12-27T01:00:00Z | alert | Gateway P99 latency > 8000ms |',
    '',
    '## Action Items',
    '- [ ] [patch] Drain shard-03 traffic and apply pool cap patch',
    '- [x] [monitor] Verify pool saturation alert threshold',
  ].join('\n'),
  contentSha256:
    'abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789',
  scrubbed: true,
  generatedAt: '2026-12-27T01:30:00.000Z',
  postmortem: {
    schemaVersion: 'incident-postmortem.v1',
    warRoomId: 'wr-1001',
    projectId: '11111111-1111-4111-8111-111111111111',
    title: 'Payment Gateway Timeout Spike',
    severity: 'SEV1',
    status: 'open',
    summary: 'Checkout timeouts impacting 18% of requests in us-east-1.',
    leadUserId: 1,
    createdBy: 1,
    createdAt: '2026-12-27T01:00:00.000Z',
    updatedAt: '2026-12-27T01:08:00.000Z',
    resolvedAt: null,
    durationMs: 480000,
    durationHuman: '8m',
    durationBasis: 'last_activity',
    linkedResources: {
      executionIds: ['exec-101'],
      sessionIds: ['sess-202'],
      orchestrationRunIds: ['run-303'],
      sopIds: ['sop-rollback-001'],
      participatingEmployeeIds: ['emp-sre-001'],
    },
    timeline: ROOM_1_EVENTS.map((ev) => ({
      id: ev.id,
      occurredAt: ev.occurredAt,
      eventKind: ev.eventKind,
      title: ev.title,
      detail: ev.detail,
      sourceRef: ev.sourceRef,
      actorUserId: ev.actorUserId,
      actorEmployeeId: ev.actorEmployeeId,
    })),
    actionItems: ROOM_1_DETAIL.actionItems,
    actionItemSummary: { total: 2, open: 1, done: 1 },
  },
};

function renderPage() {
  return render(
    <MemoryRouter>
      <IncidentWarRoomPage />
    </MemoryRouter>,
  );
}

describe('IncidentWarRoomPage', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    await i18n.changeLanguage('en');
    useAuthStore.setState({
      user: {
        id: 1,
        username: 'sre-admin',
        email: 'sre@example.com',
        role: 'admin',
      },
      token: 'test-token',
    });

    mockedApi.list.mockResolvedValue(LIST_FIXTURE);
    mockedApi.get.mockResolvedValue(ROOM_1_DETAIL);
    mockedApi.exportPostmortem.mockResolvedValue(POSTMORTEM_FIXTURE);
    mockedCopyText.mockResolvedValue(true);
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('renders KPI strip, active SEV war-room board, linked resource chips, and clean EN punctuation', async () => {
    const { container } = renderPage();

    await waitFor(() => {
      expect(screen.getByTestId('war-room-detail-title').textContent).toContain(
        'Payment Gateway Timeout Spike',
      );
    });

    // KPI counts: Open SEV1/2 = 2, Mitigating = 1, Resolved = 1, Open actions = 2
    expect(screen.getByTestId('war-room-kpi-open-sev12').textContent).toContain(
      '2',
    );
    expect(screen.getByTestId('war-room-kpi-mitigating').textContent).toContain(
      '1',
    );
    expect(screen.getByTestId('war-room-kpi-resolved').textContent).toContain(
      '1',
    );
    expect(
      screen.getByTestId('war-room-kpi-open-actions').textContent,
    ).toContain('2');

    // Linked operational resources chips across all 5 categories
    expect(screen.getByTestId('war-room-link-exec-exec-101')).toBeTruthy();
    expect(screen.getByTestId('war-room-link-session-sess-202')).toBeTruthy();
    expect(screen.getByTestId('war-room-link-run-run-303')).toBeTruthy();
    expect(
      screen.getByTestId('war-room-link-sop-sop-rollback-001').textContent,
    ).toContain('Payment Rollback Runbook');
    expect(
      screen.getByTestId('war-room-link-employee-emp-sre-001').textContent,
    ).toContain('On-Call SRE');

    // Search filters visible board cards
    fireEvent.change(screen.getByTestId('war-room-search-input'), {
      target: { value: 'Webhook' },
    });
    expect(screen.queryByTestId('war-room-card-wr-1001')).toBeNull();
    expect(screen.getByTestId('war-room-card-wr-1002')).toBeTruthy();

    // Zero fullwidth punctuation in EN mode
    expect(container.textContent ?? '').not.toMatch(/[，。：；（）！？、]/);
  });

  it('opens Create War-Room modal and creates a new war room', async () => {
    const createdDetail: IncidentWarRoomDetailDto = {
      ...ROOM_1_DETAIL,
      id: 'wr-9009',
      title: 'Kafka Consumer Lag SEV1',
      severity: 'SEV2',
      summary: 'Lag exceeded 100k messages on billing topic.',
      events: [
        {
          id: 'ev-9009',
          warRoomId: 'wr-9009',
          eventKind: 'alert',
          title: 'War room opened',
          detail: 'Lag alert fired',
          sourceRef: null,
          actorUserId: 1,
          actorEmployeeId: null,
          occurredAt: '2026-12-27T02:00:00.000Z',
          createdAt: '2026-12-27T02:00:00.000Z',
        },
      ],
    };
    mockedApi.create.mockResolvedValue(createdDetail);
    mockedApi.get.mockImplementation(async (id) =>
      id === 'wr-9009' ? createdDetail : ROOM_1_DETAIL,
    );

    renderPage();
    await waitFor(() => {
      expect(screen.getByTestId('war-room-create-btn')).toBeTruthy();
    });

    fireEvent.click(screen.getByTestId('war-room-create-btn'));
    const titleInput = await screen.findByTestId('war-room-form-title-input');
    fireEvent.change(titleInput, {
      target: { value: 'Kafka Consumer Lag SEV1' },
    });
    fireEvent.change(screen.getByTestId('war-room-form-summary-input'), {
      target: { value: 'Lag exceeded 100k messages on billing topic.' },
    });
    fireEvent.change(screen.getByTestId('war-room-form-initial-event-input'), {
      target: { value: 'Lag alert fired' },
    });

    const dialog = screen.getByRole('dialog');
    fireEvent.click(
      within(dialog).getByRole('button', { name: /Open War-Room/i }),
    );

    await waitFor(() => {
      expect(mockedApi.create).toHaveBeenCalledWith(
        expect.objectContaining({
          title: 'Kafka Consumer Lag SEV1',
          severity: 'SEV2',
          summary: 'Lag exceeded 100k messages on billing topic.',
          initialEventDetail: 'Lag alert fired',
        }),
      );
    });

    await waitFor(() => {
      expect(screen.getByTestId('war-room-detail-title').textContent).toContain(
        'Kafka Consumer Lag SEV1',
      );
    });
  });

  it('transitions status via live status bar with optional statusNote', async () => {
    const updatedDetail: IncidentWarRoomDetailDto = {
      ...ROOM_1_DETAIL,
      status: 'mitigating',
      events: [
        ...ROOM_1_EVENTS,
        {
          id: 'ev-status-1',
          warRoomId: 'wr-1001',
          eventKind: 'status_change',
          title: 'Status changed: open -> mitigating',
          detail: 'Traffic shifted to standby cluster',
          sourceRef: null,
          actorUserId: 1,
          actorEmployeeId: null,
          occurredAt: '2026-12-27T01:12:00.000Z',
          createdAt: '2026-12-27T01:12:00.000Z',
        },
      ],
    };
    mockedApi.update.mockResolvedValue(updatedDetail);

    renderPage();
    await waitFor(() => {
      const btn = screen.getByTestId(
        'war-room-status-btn-mitigating',
      ) as HTMLButtonElement;
      expect(btn.disabled).toBe(false);
    });

    fireEvent.change(screen.getByTestId('war-room-status-note-input'), {
      target: { value: 'Traffic shifted to standby cluster' },
    });
    fireEvent.click(screen.getByTestId('war-room-status-btn-mitigating'));

    await waitFor(() => {
      expect(mockedApi.update).toHaveBeenCalledWith('wr-1001', {
        status: 'mitigating',
        statusNote: 'Traffic shifted to standby cluster',
      });
    });

    await waitFor(() => {
      expect(
        screen.getByTestId('war-room-event-ev-status-1').textContent,
      ).toContain('Traffic shifted to standby cluster');
    });
  });

  it('toggles and adds engineering action items via PATCH', async () => {
    const toggledDetail: IncidentWarRoomDetailDto = {
      ...ROOM_1_DETAIL,
      actionItems: [
        { ...ROOM_1_DETAIL.actionItems[0], status: 'done' },
        ROOM_1_DETAIL.actionItems[1],
      ],
    };
    const addedDetail: IncidentWarRoomDetailDto = {
      ...toggledDetail,
      actionItems: [
        ...toggledDetail.actionItems,
        {
          id: 'act-3',
          title: 'Update failover SOP steps',
          kind: 'sop',
          status: 'open',
          ownerNote: 'Platform-SRE',
        },
      ],
    };
    mockedApi.update
      .mockResolvedValueOnce(toggledDetail)
      .mockResolvedValueOnce(addedDetail);

    renderPage();
    const firstRow = await screen.findByTestId('war-room-action-item-act-1');
    const checkbox = within(firstRow).getByRole('checkbox');
    fireEvent.click(checkbox);

    await waitFor(() => {
      expect(mockedApi.update).toHaveBeenNthCalledWith(1, 'wr-1001', {
        actionItems: [
          expect.objectContaining({ id: 'act-1', status: 'done' }),
          expect.objectContaining({ id: 'act-2', status: 'done' }),
        ],
      });
    });

    await waitFor(() => {
      expect(
        screen.getByTestId('war-room-action-progress-badge').textContent,
      ).toContain('2 / 2');
    });

    // Add a new SOP action item
    fireEvent.change(screen.getByTestId('war-room-action-title-input'), {
      target: { value: 'Update failover SOP steps' },
    });
    fireEvent.change(screen.getByTestId('war-room-action-owner-input'), {
      target: { value: 'Platform-SRE' },
    });
    fireEvent.click(screen.getByTestId('war-room-action-add-btn'));

    await waitFor(() => {
      expect(mockedApi.update).toHaveBeenNthCalledWith(2, 'wr-1001', {
        actionItems: expect.arrayContaining([
          expect.objectContaining({
            title: 'Update failover SOP steps',
            kind: 'sop',
            status: 'open',
            ownerNote: 'Platform-SRE',
          }),
        ]),
      });
    });

    await waitFor(() => {
      expect(
        screen.getByTestId('war-room-action-item-act-3').textContent,
      ).toContain('Update failover SOP steps');
    });
  });

  it('appends timeline event from Quick Append Event bar', async () => {
    const newEvent: IncidentWarRoomEventDto = {
      id: 'ev-3',
      warRoomId: 'wr-1001',
      eventKind: 'mitigation',
      title: 'Enabled read-only fallback on checkout API',
      detail: 'Error rate dropped from 18% to 0.4%.',
      sourceRef: 'pr-789',
      actorUserId: 1,
      actorEmployeeId: null,
      occurredAt: '2026-12-27T01:15:00.000Z',
      createdAt: '2026-12-27T01:15:00.000Z',
    };
    mockedApi.appendEvent.mockResolvedValue(newEvent);

    renderPage();
    await waitFor(() => {
      expect(screen.getByTestId('war-room-event-kind-mitigation')).toBeTruthy();
    });

    fireEvent.click(screen.getByTestId('war-room-event-kind-mitigation'));
    fireEvent.change(screen.getByTestId('war-room-event-title-input'), {
      target: { value: 'Enabled read-only fallback on checkout API' },
    });
    fireEvent.change(screen.getByTestId('war-room-event-detail-input'), {
      target: { value: 'Error rate dropped from 18% to 0.4%.' },
    });
    fireEvent.change(screen.getByTestId('war-room-event-source-input'), {
      target: { value: 'pr-789' },
    });
    fireEvent.click(screen.getByTestId('war-room-event-submit-btn'));

    await waitFor(() => {
      expect(mockedApi.appendEvent).toHaveBeenCalledWith('wr-1001', {
        eventKind: 'mitigation',
        title: 'Enabled read-only fallback on checkout API',
        detail: 'Error rate dropped from 18% to 0.4%.',
        sourceRef: 'pr-789',
      });
    });

    await waitFor(() => {
      expect(screen.getByTestId('war-room-event-ev-3').textContent).toContain(
        'Enabled read-only fallback on checkout API',
      );
    });
  });

  it('exports deterministic scrubbed auto-postmortem, honors copyText honesty, and downloads .md', async () => {
    const successSpy = vi
      .spyOn(message, 'success')
      .mockImplementation(() => undefined as never);
    const errorSpy = vi
      .spyOn(message, 'error')
      .mockImplementation(() => undefined as never);

    const createObjectUrlMock = vi.fn().mockReturnValue('blob:mock-postmortem');
    const revokeObjectUrlMock = vi.fn();
    const origCreateObjectURL = URL.createObjectURL;
    const origRevokeObjectURL = URL.revokeObjectURL;
    URL.createObjectURL = createObjectUrlMock;
    URL.revokeObjectURL = revokeObjectUrlMock;
    const anchorClickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => {});

    try {
      renderPage();
      const pmBtn = await screen.findByTestId('war-room-open-postmortem-btn');
      fireEvent.click(pmBtn);

      await waitFor(() => {
        expect(mockedApi.exportPostmortem).toHaveBeenCalledWith('wr-1001');
      });

      // Deterministic scrubbed Markdown preview + SHA-256 badge
      const preview = await screen.findByTestId('war-room-postmortem-preview');
      expect(preview.textContent).toContain(
        'Incident Postmortem: Payment Gateway Timeout Spike',
      );
      expect(preview.textContent).toContain('[REDACTED]');

      const shaBadge = screen.getByTestId('war-room-postmortem-sha256');
      expect(shaBadge.textContent).toContain('abcdef012345...23456789');

      // Honest clipboard copy: success branch
      mockedCopyText.mockResolvedValueOnce(true);
      fireEvent.click(screen.getByTestId('war-room-postmortem-copy-btn'));
      await waitFor(() => {
        expect(mockedCopyText).toHaveBeenCalledWith(
          POSTMORTEM_FIXTURE.markdown,
        );
        expect(successSpy).toHaveBeenCalled();
      });

      // Honest clipboard copy: failure branch MUST show error and NOT success
      successSpy.mockClear();
      errorSpy.mockClear();
      mockedCopyText.mockResolvedValueOnce(false);
      fireEvent.click(screen.getByTestId('war-room-postmortem-copy-btn'));
      await waitFor(() => {
        expect(errorSpy).toHaveBeenCalled();
        expect(successSpy).not.toHaveBeenCalled();
      });

      // Download .md file
      fireEvent.click(screen.getByTestId('war-room-postmortem-download-btn'));
      expect(createObjectUrlMock).toHaveBeenCalledTimes(1);
      expect(anchorClickSpy).toHaveBeenCalledTimes(1);
      expect(revokeObjectUrlMock).toHaveBeenCalledWith('blob:mock-postmortem');
    } finally {
      URL.createObjectURL = origCreateObjectURL;
      URL.revokeObjectURL = origRevokeObjectURL;
    }
  });

  it('enforces read-only guards for non-admin non-lead users while allowing event append', async () => {
    useAuthStore.setState({
      user: {
        id: 99,
        username: 'observer-user',
        email: 'observer@example.com',
        role: 'USER',
      },
      token: 'test-token',
    });

    renderPage();
    await waitFor(() => {
      const btn = screen.getByTestId(
        'war-room-status-btn-mitigating',
      ) as HTMLButtonElement;
      expect(btn.disabled).toBe(true);
    });

    expect(screen.queryByTestId('war-room-add-action-bar')).toBeNull();
    expect(
      (
        screen.getByTestId(
          'war-room-event-submit-btn',
        ) as HTMLButtonElement
      ).disabled,
    ).toBe(false);
    expect(
      (
        screen.getByTestId(
          'war-room-open-postmortem-btn',
        ) as HTMLButtonElement
      ).disabled,
    ).toBe(false);
  });

  it('does not call ADMIN-only sopsApi.list on non-ADMIN mount and aborts projectsApi.list on unmount', async () => {
    useAuthStore.setState({
      user: {
        id: 99,
        username: 'observer-user',
        email: 'observer@example.com',
        role: 'user',
      },
      token: 'test-token',
    });

    const mockedProjectsList = vi.mocked(projectsApi.list);
    const mockedSopsList = vi.mocked(sopsApi.list);
    let capturedSignal: AbortSignal | undefined;
    mockedProjectsList.mockImplementationOnce((signal?: AbortSignal) => {
      capturedSignal = signal;
      return new Promise(() => {});
    });

    const { unmount } = renderPage();

    await waitFor(() => {
      expect(mockedApi.list).toHaveBeenCalledTimes(1);
      expect(mockedProjectsList).toHaveBeenCalledTimes(1);
    });

    expect(mockedSopsList).not.toHaveBeenCalled();
    expect(capturedSignal).toBeInstanceOf(AbortSignal);
    expect(capturedSignal?.aborted).toBe(false);

    unmount();
    expect(capturedSignal?.aborted).toBe(true);
  });

  it('preserves action-item draft inputs when saving a new action item fails', async () => {
    const errorSpy = vi
      .spyOn(message, 'error')
      .mockImplementation(() => undefined as never);
    mockedApi.update.mockRejectedValueOnce(new Error('Database unavailable'));

    renderPage();
    await screen.findByTestId('war-room-action-item-act-1');

    const titleInput = screen.getByTestId(
      'war-room-action-title-input',
    ) as HTMLInputElement;
    const ownerInput = screen.getByTestId(
      'war-room-action-owner-input',
    ) as HTMLInputElement;

    fireEvent.change(titleInput, {
      target: { value: 'Add circuit breaker to shard-03' },
    });
    fireEvent.change(ownerInput, {
      target: { value: 'Payments-SRE' },
    });
    fireEvent.click(screen.getByTestId('war-room-action-add-btn'));

    await waitFor(() => {
      expect(mockedApi.update).toHaveBeenCalledTimes(1);
      expect(errorSpy).toHaveBeenCalled();
    });

    expect(titleInput.value).toBe('Add circuit breaker to shard-03');
    expect(ownerInput.value).toBe('Payments-SRE');
  });

  it('clears per-room draft inputs and closes postmortem state when switching war rooms', async () => {
    const room2Detail: IncidentWarRoomDetailDto = {
      ...ROOM_2_SUMMARY,
      events: [],
    };
    mockedApi.get.mockImplementation(async (id) =>
      id === 'wr-1002' ? room2Detail : ROOM_1_DETAIL,
    );

    renderPage();
    await screen.findByTestId('war-room-action-item-act-1');

    // Fill per-room draft fields on wr-1001
    fireEvent.change(screen.getByTestId('war-room-status-note-input'), {
      target: { value: 'Draft status note for room 1' },
    });
    fireEvent.change(screen.getByTestId('war-room-action-title-input'), {
      target: { value: 'Draft action for room 1' },
    });
    fireEvent.change(screen.getByTestId('war-room-action-owner-input'), {
      target: { value: 'Owner-Room-1' },
    });
    fireEvent.change(screen.getByTestId('war-room-event-title-input'), {
      target: { value: 'Draft event title' },
    });
    fireEvent.change(screen.getByTestId('war-room-event-detail-input'), {
      target: { value: 'Draft event detail' },
    });
    fireEvent.change(screen.getByTestId('war-room-event-source-input'), {
      target: { value: 'exec-draft-1' },
    });

    // Open postmortem drawer on wr-1001
    fireEvent.click(screen.getByTestId('war-room-open-postmortem-btn'));
    await screen.findByTestId('war-room-postmortem-preview');

    // Switch to wr-1002
    fireEvent.click(screen.getByTestId('war-room-card-wr-1002'));

    await waitFor(() => {
      expect(screen.getByTestId('war-room-detail-title').textContent).toContain(
        ROOM_2_SUMMARY.title,
      );
    });

    // All per-room drafts and postmortem preview must be reset
    expect(
      (screen.getByTestId('war-room-status-note-input') as HTMLInputElement)
        .value,
    ).toBe('');
    expect(
      (screen.getByTestId('war-room-action-title-input') as HTMLInputElement)
        .value,
    ).toBe('');
    expect(
      (screen.getByTestId('war-room-action-owner-input') as HTMLInputElement)
        .value,
    ).toBe('');
    expect(
      (screen.getByTestId('war-room-event-title-input') as HTMLInputElement)
        .value,
    ).toBe('');
    expect(
      (screen.getByTestId('war-room-event-detail-input') as HTMLInputElement)
        .value,
    ).toBe('');
    expect(
      (screen.getByTestId('war-room-event-source-input') as HTMLInputElement)
        .value,
    ).toBe('');
    expect(screen.queryByTestId('war-room-postmortem-preview')).toBeNull();
  });

  it('defensively guards optional missing strings and arrays without crashing', async () => {
    expect(formatShortId(undefined)).toBe('—');
    expect(formatShortId('')).toBe('—');
    const sparseRoom = {
      ...ROOM_2_SUMMARY,
      id: 'wr-sparse-1',
      title: undefined,
      summary: undefined,
      actionItems: undefined,
      linkedExecutionIds: undefined,
    } as unknown as IncidentWarRoomDto;
    mockedApi.list.mockResolvedValueOnce({ items: [sparseRoom], total: 1 });
    mockedApi.get.mockResolvedValueOnce({
      ...sparseRoom,
      events: undefined,
    } as unknown as IncidentWarRoomDetailDto);

    renderPage();
    expect(await screen.findByTestId('war-room-card-wr-sparse-1')).toBeTruthy();
  });
});
