import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

import {
  roundtablesApi,
  type ConcludeRoundtableResponseDto,
  type DelegateRoundtableActionItemResponseDto,
  type PostRoundtableMessageResponseDto,
  type RoundtableMinutesDto,
  type RoundtableParticipantDto,
  type RoundtableRoomDetailDto,
  type RoundtableRoomListResponseDto,
  type RoundtableTurnDto,
} from '../../api/roundtables';
import i18n from '../../i18n';
import { useAuthStore } from '../../store/auth';
import { copyText } from '../../utils/clipboard';
import { message } from '../../utils/toast';
import RoundtableRoomPage from './RoundtableRoomPage';
import {
  appendMentionToDraft,
  formatShortSha256,
  groupTurnsByRound,
  resolveExpectedDispatchIds,
  sanitizeDownloadFilename,
} from './roundtablesTypes';

vi.mock('../../api/roundtables', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/roundtables')>();
  return {
    ...actual,
    roundtablesApi: {
      list: vi.fn(),
      create: vi.fn(),
      get: vi.fn(),
      postMessage: vi.fn(),
      conclude: vi.fn(),
      getMinutes: vi.fn(),
      archive: vi.fn(),
      delegateActionItem: vi.fn(),
    },
  };
});

vi.mock('../../api/employees', () => ({
  employeesApi: {
    list: vi.fn().mockResolvedValue({
      items: [
        {
          id: 'emp-sre-001',
          name: 'On-Call SRE',
          status: 'published',
        },
        {
          id: 'emp-sec-002',
          name: 'AppSec Auditor',
          status: 'published',
        },
        {
          id: 'emp-rel-003',
          name: 'Release Captain',
          status: 'published',
        },
      ],
      total: 3,
    }),
  },
}));

vi.mock('../../api/projects', () => ({
  projectsApi: {
    list: vi.fn().mockResolvedValue([
      { id: '11111111-1111-4111-8111-111111111111', name: 'Core Payments' },
    ]),
  },
}));

vi.mock('../../utils/clipboard', () => ({
  copyText: vi.fn(),
}));

const mockedApi = vi.mocked(roundtablesApi, true);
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
if (!HTMLElement.prototype.scrollIntoView) {
  HTMLElement.prototype.scrollIntoView = () => {};
}

const PARTICIPANTS_ROOM_1: RoundtableParticipantDto[] = [
  {
    id: 'part-1',
    roomId: 'rt-1001',
    employeeId: 'emp-sre-001',
    roleLabel: 'SRE Lead',
    displayName: 'On-Call SRE',
    dispatchStatus: 'replied',
    lastLatencyMs: 420,
    turnCount: 1,
    sortOrder: 0,
    createdAt: '2026-12-27T01:00:00.000Z',
  },
  {
    id: 'part-2',
    roomId: 'rt-1001',
    employeeId: 'emp-sec-002',
    roleLabel: 'Security Auditor',
    displayName: 'AppSec Auditor',
    dispatchStatus: 'speaking',
    lastLatencyMs: 680,
    turnCount: 1,
    sortOrder: 1,
    createdAt: '2026-12-27T01:00:00.000Z',
  },
  {
    id: 'part-3',
    roomId: 'rt-1001',
    employeeId: 'emp-rel-003',
    roleLabel: 'Release Engineer',
    displayName: 'Release Captain',
    dispatchStatus: 'failed',
    lastLatencyMs: null,
    turnCount: 0,
    sortOrder: 2,
    createdAt: '2026-12-27T01:00:00.000Z',
  },
];

const TURNS_ROOM_1: RoundtableTurnDto[] = [
  {
    id: 'turn-0',
    roomId: 'rt-1001',
    roundNo: 0,
    speakerType: 'moderator',
    speakerUserId: null,
    employeeId: null,
    speakerLabel: 'Roundtable Moderator',
    content: 'Opening agenda: assess v4.8 canary rollout readiness and rollback criteria.',
    mentionedEmployeeIds: [],
    stance: 'neutral',
    createdAt: '2026-12-27T01:00:00.000Z',
  },
  {
    id: 'turn-1',
    roomId: 'rt-1001',
    roundNo: 1,
    speakerType: 'human',
    speakerUserId: 1,
    employeeId: null,
    speakerLabel: 'ops-lead',
    content: '@On-Call SRE @AppSec Auditor Verify connection pool saturation and mTLS cert expiry.',
    mentionedEmployeeIds: ['emp-sre-001', 'emp-sec-002'],
    stance: 'proposal',
    createdAt: '2026-12-27T01:02:00.000Z',
  },
  {
    id: 'turn-2',
    roomId: 'rt-1001',
    roundNo: 1,
    speakerType: 'employee',
    speakerUserId: null,
    employeeId: 'emp-sre-001',
    speakerLabel: 'On-Call SRE',
    content: 'Pool utilization peaked at 62% under canary load; safe to proceed at 10% traffic.',
    mentionedEmployeeIds: [],
    stance: 'support',
    createdAt: '2026-12-27T01:02:05.000Z',
  },
  {
    id: 'turn-3',
    roomId: 'rt-1001',
    roundNo: 1,
    speakerType: 'employee',
    speakerUserId: null,
    employeeId: 'emp-sec-002',
    speakerLabel: 'AppSec Auditor',
    content: 'Staging cert rotation webhook is unverified; hold 50% traffic bump until verified.',
    mentionedEmployeeIds: [],
    stance: 'concern',
    createdAt: '2026-12-27T01:02:10.000Z',
  },
];

const MINUTES_SAMPLE: RoundtableMinutesDto = {
  schemaVersion: 'roundtable-minutes.v1',
  roomId: 'rt-1001',
  title: 'Payment Gateway v4.8 Canary Readiness',
  topic: 'Validate shard-03 pool headroom and mTLS cert rotation before production cutover.',
  moderatorMode: 'debate',
  roundsCompleted: 2,
  generatedAt: '2026-12-27T01:20:00.000Z',
  summary: 'Proceed with 10% canary window while gating 50% expansion on cert rotation test.',
  consensus: [
    'Keep initial canary capped at 10% for 30 minutes.',
    'Trigger automatic rollback if P99 exceeds 400ms.',
  ],
  dissents: [
    'AppSec Auditor flagged unverified cert rotation webhook prior to 50% expansion.',
  ],
  risks: [
    'Connection pool spike on shard-03 during failover retry storms.',
  ],
  actionItems: [
    {
      id: 'ai-1',
      title: 'Run cert rotation smoke test on staging ingress',
      ownerEmployeeId: 'emp-sec-002',
      ownerLabel: 'AppSec Auditor',
      priority: 'high',
      sourceTurnId: 'turn-3',
    },
    {
      id: 'ai-2',
      title: 'Enable P99 > 400ms auto-rollback monitor on canary',
      ownerEmployeeId: 'emp-sre-001',
      ownerLabel: 'On-Call SRE',
      priority: 'medium',
      sourceTurnId: 'turn-2',
    },
  ],
  participantStats: [
    {
      employeeId: 'emp-sre-001',
      displayName: 'On-Call SRE',
      roleLabel: 'SRE Lead',
      turnCount: 1,
      dispatchStatus: 'replied',
      lastLatencyMs: 420,
      stances: { support: 1, concern: 0, proposal: 0, neutral: 0 },
    },
    {
      employeeId: 'emp-sec-002',
      displayName: 'AppSec Auditor',
      roleLabel: 'Security Auditor',
      turnCount: 1,
      dispatchStatus: 'replied',
      lastLatencyMs: 680,
      stances: { support: 0, concern: 1, proposal: 0, neutral: 0 },
    },
  ],
  markdown:
    '# Payment Gateway v4.8 Canary Readiness\n\n## Summary\nProceed with 10% canary window.\n',
  contentSha256:
    'a3f9c2e1b4d80917f5e2c6a1b9d4e8f0123456789abcdef0123456789abcdef0',
  scrubbed: true,
};

const ROOM_1_DETAIL: RoundtableRoomDetailDto = {
  id: 'rt-1001',
  projectId: '11111111-1111-4111-8111-111111111111',
  title: 'Payment Gateway v4.8 Canary Readiness',
  topic: 'Validate shard-03 pool headroom and mTLS cert rotation before production cutover.',
  moderatorMode: 'debate',
  maxRounds: 6,
  currentRound: 1,
  status: 'active',
  minutesSha256: null,
  createdBy: 1,
  concludedAt: null,
  createdAt: '2026-12-27T01:00:00.000Z',
  updatedAt: '2026-12-27T01:02:10.000Z',
  participantCount: 3,
  turnCount: 4,
  participants: PARTICIPANTS_ROOM_1,
  turns: TURNS_ROOM_1,
  minutes: null,
};

const ROOM_2_DETAIL: RoundtableRoomDetailDto = {
  id: 'rt-1002',
  projectId: null,
  title: 'Redis Cluster Failover Drill Post-Review',
  topic: 'Review sentinel quorum timings after zone-b simulation.',
  moderatorMode: 'round_robin',
  maxRounds: 4,
  currentRound: 2,
  status: 'concluded',
  minutesSha256: MINUTES_SAMPLE.contentSha256,
  createdBy: 1,
  concludedAt: '2026-12-26T22:10:00.000Z',
  createdAt: '2026-12-26T21:00:00.000Z',
  updatedAt: '2026-12-26T22:10:00.000Z',
  participantCount: 2,
  turnCount: 2,
  participants: PARTICIPANTS_ROOM_1.slice(0, 2).map((p) => ({
    ...p,
    roomId: 'rt-1002',
    dispatchStatus: 'replied',
  })),
  turns: [
    {
      ...TURNS_ROOM_1[0],
      id: 'turn-r2-0',
      roomId: 'rt-1002',
    },
  ],
  minutes: {
    ...MINUTES_SAMPLE,
    roomId: 'rt-1002',
    title: 'Redis Cluster Failover Drill Post-Review',
  },
};

const LIST_RESPONSE: RoundtableRoomListResponseDto = {
  items: [ROOM_1_DETAIL, ROOM_2_DETAIL],
  total: 2,
};

function renderPage() {
  return render(
    <MemoryRouter>
      <RoundtableRoomPage />
    </MemoryRouter>,
  );
}

describe('RoundtableRoomPage', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    await i18n.changeLanguage('en');
    useAuthStore.setState({
      token: 'test-token',
      user: {
        id: 1,
        username: 'ops-lead',
        email: 'ops@example.com',
        role: 'ADMIN',
      },
    });

    mockedApi.list.mockResolvedValue(LIST_RESPONSE);
    mockedApi.get.mockImplementation(async (id: string) =>
      id === 'rt-1002' ? ROOM_2_DETAIL : ROOM_1_DETAIL,
    );
    mockedCopyText.mockResolvedValue(true);
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('renders room sidebar, sticky dispatch strip states + latency, and round-grouped thread', async () => {
    renderPage();

    expect(
      await screen.findByTestId('roundtable-room-item-rt-1001'),
    ).toBeTruthy();
    expect(screen.getByTestId('roundtable-room-item-rt-1002')).toBeTruthy();

    // Sticky dispatch strip pills show live states + latency
    const srePill = await screen.findByTestId('dispatch-pill-emp-sre-001');
    expect(srePill.getAttribute('data-dispatch-status')).toBe('replied');
    expect(within(srePill).getByText('420ms')).toBeTruthy();
    expect(within(srePill).getByText('✓')).toBeTruthy();

    const secPill = screen.getByTestId('dispatch-pill-emp-sec-002');
    expect(secPill.getAttribute('data-dispatch-status')).toBe('speaking');
    expect(secPill.querySelector('.acf-rt-state-dot--speaking')).toBeTruthy();

    const relPill = screen.getByTestId('dispatch-pill-emp-rel-003');
    expect(relPill.getAttribute('data-dispatch-status')).toBe('failed');
    expect(within(relPill).getByText('!')).toBeTruthy();

    // Round dividers and stance badges
    expect(screen.getByTestId('round-divider-0').textContent).toContain(
      'Round 0',
    );
    expect(screen.getByTestId('round-divider-1').textContent).toContain(
      'Round 1',
    );
    expect(screen.getByTestId('turn-stance-turn-2').textContent).toBe('Support');
    expect(screen.getByTestId('turn-stance-turn-3').textContent).toBe('Concern');
    expect(screen.getByTestId('turn-stance-turn-1').textContent).toBe(
      'Proposal',
    );
  });

  it('filters and highlights turns when clicking a participant pill in sticky dispatch strip', async () => {
    renderPage();

    const srePill = await screen.findByTestId('dispatch-pill-emp-sre-001');
    expect(screen.getByTestId('turn-card-turn-2')).toBeTruthy();
    expect(screen.getByTestId('turn-card-turn-3')).toBeTruthy();

    // Click On-Call SRE pill -> filter & highlight SRE turns only
    fireEvent.click(srePill);
    expect(srePill.getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByTestId('participant-filter-banner')).toBeTruthy();
    const sreTurn = screen.getByTestId('turn-card-turn-2');
    expect(sreTurn.getAttribute('data-highlighted')).toBe('true');
    expect(screen.queryByTestId('turn-card-turn-3')).toBeNull();

    // Click again to toggle off filter
    fireEvent.click(srePill);
    expect(srePill.getAttribute('aria-pressed')).toBe('false');
    expect(screen.getByTestId('turn-card-turn-3')).toBeTruthy();
  });

  it('inserts @employee mention via chip and sends turn on Cmd/Ctrl+Enter', async () => {
    const postRes: PostRoundtableMessageResponseDto = {
      room: {
        ...ROOM_1_DETAIL,
        currentRound: 2,
        turnCount: 6,
      },
      humanTurn: {
        id: 'turn-4',
        roomId: 'rt-1001',
        roundNo: 2,
        speakerType: 'human',
        speakerUserId: 1,
        employeeId: null,
        speakerLabel: 'ops-lead',
        content: '@On-Call SRE Please confirm alert thresholds.',
        mentionedEmployeeIds: ['emp-sre-001'],
        stance: 'neutral',
        createdAt: '2026-12-27T01:05:00.000Z',
      },
      dispatchedTurns: [
        {
          id: 'turn-5',
          roomId: 'rt-1001',
          roundNo: 2,
          speakerType: 'employee',
          speakerUserId: null,
          employeeId: 'emp-sre-001',
          speakerLabel: 'On-Call SRE',
          content: 'P99 > 400ms alert threshold is armed and verified.',
          mentionedEmployeeIds: [],
          stance: 'support',
          createdAt: '2026-12-27T01:05:02.000Z',
        },
      ],
      participants: PARTICIPANTS_ROOM_1.map((p) =>
        p.employeeId === 'emp-sre-001'
          ? { ...p, dispatchStatus: 'replied', lastLatencyMs: 315, turnCount: 2 }
          : p,
      ),
      roundNo: 2,
      maxRoundsReached: false,
    };
    mockedApi.postMessage.mockResolvedValue(postRes);

    renderPage();

    const mentionChip = await screen.findByTestId('mention-chip-emp-sre-001');
    fireEvent.click(mentionChip);

    const textarea = screen.getByTestId('composer-textarea') as HTMLTextAreaElement;
    expect(textarea.value).toBe('@On-Call SRE ');

    fireEvent.change(textarea, {
      target: { value: '@On-Call SRE Please confirm alert thresholds.' },
    });
    fireEvent.keyDown(textarea, { key: 'Enter', metaKey: true });

    await waitFor(() => {
      expect(mockedApi.postMessage).toHaveBeenCalledWith('rt-1001', {
        content: '@On-Call SRE Please confirm alert thresholds.',
        mentionedEmployeeIds: ['emp-sre-001'],
        stance: 'neutral',
      });
    });

    expect(await screen.findByTestId('turn-card-turn-5')).toBeTruthy();
    expect(screen.getByTestId('round-divider-2')).toBeTruthy();
    expect(
      screen.getByTestId('dispatch-latency-emp-sre-001').textContent,
    ).toBe('315ms');
  });

  it('concludes room, renders structured SHA-256 minutes drawer, honors honest copyText, and downloads .md', async () => {
    const concludeRes: ConcludeRoundtableResponseDto = {
      room: {
        ...ROOM_1_DETAIL,
        status: 'concluded',
        concludedAt: '2026-12-27T01:20:00.000Z',
        minutesSha256: MINUTES_SAMPLE.contentSha256,
        minutes: MINUTES_SAMPLE,
      },
      minutes: MINUTES_SAMPLE,
      minutesSha256: MINUTES_SAMPLE.contentSha256,
    };
    mockedApi.conclude.mockResolvedValue(concludeRes);

    const successSpy = vi.spyOn(message, 'success').mockImplementation(() => ({}) as never);
    const errorSpy = vi.spyOn(message, 'error').mockImplementation(() => ({}) as never);

    renderPage();

    const concludeBtn = await screen.findByTestId('conclude-roundtable-btn');
    fireEvent.click(concludeBtn);

    await waitFor(() => {
      expect(mockedApi.conclude).toHaveBeenCalledWith('rt-1001', {});
    });

    // Structured minutes sections rendered
    const summarySection = await screen.findByTestId('minutes-summary-section');
    expect(summarySection.textContent).toContain('10% canary window');
    expect(screen.getByTestId('minutes-consensus-section').textContent).toContain(
      'P99 exceeds 400ms',
    );
    expect(screen.getByTestId('minutes-dissents-section').textContent).toContain(
      'cert rotation webhook',
    );
    expect(screen.getByTestId('minutes-risks-section').textContent).toContain(
      'shard-03',
    );
    expect(screen.getByTestId('minutes-actions-section').textContent).toContain(
      'Run cert rotation smoke test on staging ingress',
    );
    expect(screen.getByTestId('minutes-sha256-badge').textContent).toContain(
      'a3f9c2e1b4d8',
    );

    // Honest copyText: failure must NOT report success and MUST report error
    successSpy.mockClear();
    errorSpy.mockClear();
    mockedCopyText.mockResolvedValueOnce(false);
    fireEvent.click(screen.getByTestId('minutes-copy-md-btn'));

    await waitFor(() => {
      expect(mockedCopyText).toHaveBeenCalledWith(MINUTES_SAMPLE.markdown);
    });
    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(successSpy).not.toHaveBeenCalled();

    // Honest copyText: success reports success
    mockedCopyText.mockResolvedValueOnce(true);
    fireEvent.click(screen.getByTestId('minutes-copy-md-btn'));
    await waitFor(() => {
      expect(successSpy).toHaveBeenCalledTimes(1);
    });

    // Download .md triggers Blob + anchor download + URL cleanup
    const createUrlSpy = vi
      .spyOn(URL, 'createObjectURL')
      .mockReturnValue('blob:mock-minutes');
    const revokeUrlSpy = vi
      .spyOn(URL, 'revokeObjectURL')
      .mockImplementation(() => {});
    const anchorClickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => {});

    fireEvent.click(screen.getByTestId('minutes-download-md-btn'));
    expect(createUrlSpy).toHaveBeenCalledTimes(1);
    expect(anchorClickSpy).toHaveBeenCalledTimes(1);
    expect(revokeUrlSpy).toHaveBeenCalledWith('blob:mock-minutes');
  });

  it('validates 2..6 participants in Create Roundtable Modal and submits exact DTO', async () => {
    const createdRoom: RoundtableRoomDetailDto = {
      ...ROOM_1_DETAIL,
      id: 'rt-new-99',
      title: 'Auth Token Rotation Security Review',
      topic: 'Audit JWT key rollover grace period.',
      moderatorMode: 'mention',
      maxRounds: 8,
    };
    mockedApi.create.mockResolvedValue(createdRoom);
    const warningSpy = vi.spyOn(message, 'warning').mockImplementation(() => ({}) as never);

    renderPage();

    const newBtn = await screen.findByTestId('create-roundtable-btn');
    fireEvent.click(newBtn);

    const titleInput = await screen.findByTestId('create-title-input');
    const topicInput = screen.getByTestId('create-topic-input');
    fireEvent.change(titleInput, {
      target: { value: 'Auth Token Rotation Security Review' },
    });
    fireEvent.change(topicInput, {
      target: { value: 'Audit JWT key rollover grace period.' },
    });

    // Attempting submit with 0 participants warns and does not call create API
    fireEvent.click(screen.getByTestId('create-roundtable-submit-btn'));
    expect(warningSpy).toHaveBeenCalled();
    expect(mockedApi.create).not.toHaveBeenCalled();

    // Select 2 digital employees via AntD Select dropdown
    const selectContainer = screen.getByTestId('create-participant-select');
    const combobox = within(selectContainer).getByRole('combobox');
    fireEvent.mouseDown(combobox);
    const sreOption = await waitFor(() => {
      const opt = document.querySelector(
        '.ant-select-item-option[title="On-Call SRE"]',
      );
      if (!opt) throw new Error('On-Call SRE option not yet rendered');
      return opt;
    });
    fireEvent.click(sreOption);

    fireEvent.mouseDown(combobox);
    const secOption = await waitFor(() => {
      const opt = document.querySelector(
        '.ant-select-item-option[title="AppSec Auditor"]',
      );
      if (!opt) throw new Error('AppSec Auditor option not yet rendered');
      return opt;
    });
    fireEvent.click(secOption);

    // Edit role label for second employee
    const secRoleInput = await screen.findByTestId(
      'participant-role-input-emp-sec-002',
    );
    fireEvent.change(secRoleInput, { target: { value: 'IAM Security Reviewer' } });

    fireEvent.click(screen.getByTestId('create-roundtable-submit-btn'));

    await waitFor(() => {
      expect(mockedApi.create).toHaveBeenCalledWith({
        title: 'Auth Token Rotation Security Review',
        topic: 'Audit JWT key rollover grace period.',
        projectId: null,
        moderatorMode: 'mention',
        maxRounds: 6,
        participants: [
          {
            employeeId: 'emp-sre-001',
            roleLabel: 'SRE Lead',
            displayName: 'On-Call SRE',
            sortOrder: 0,
          },
          {
            employeeId: 'emp-sec-002',
            roleLabel: 'IAM Security Reviewer',
            displayName: 'AppSec Auditor',
            sortOrder: 1,
          },
        ],
      });
    });

    expect(
      await screen.findByTestId('roundtable-room-item-rt-new-99'),
    ).toBeTruthy();
  });

  it('pure helpers format hashes, group turns by round, and resolve expected dispatch targets', () => {
    expect(formatShortSha256(MINUTES_SAMPLE.contentSha256)).toBe(
      'a3f9c2e1b4d8...def0',
    );
    expect(sanitizeDownloadFilename('Payment Gateway v4.8 / Cutover!')).toBe(
      'payment-gateway-v4-8-cutover',
    );
    expect(appendMentionToDraft('Check pool', 'On-Call SRE')).toBe(
      'Check pool @On-Call SRE ',
    );

    const groups = groupTurnsByRound(TURNS_ROOM_1);
    expect(groups.map((g) => g.roundNo)).toEqual([0, 1]);
    expect(groups[1].turns).toHaveLength(3);

    expect(
      resolveExpectedDispatchIds(
        { moderatorMode: 'mention' },
        PARTICIPANTS_ROOM_1,
        'Ask @AppSec Auditor to verify',
        [],
      ),
    ).toEqual(['emp-sec-002']);

    expect(
      resolveExpectedDispatchIds(
        { moderatorMode: 'debate' },
        PARTICIPANTS_ROOM_1,
        'Open debate',
        [],
      ),
    ).toEqual(['emp-sre-001', 'emp-sec-002', 'emp-rel-003']);
  });

  it('switches to a concluded room, locks composer to read-only, and renders EN copy without fullwidth punctuation', async () => {
    renderPage();

    const concludedCard = await screen.findByTestId(
      'roundtable-room-item-rt-1002',
    );
    fireEvent.click(concludedCard);

    expect(
      await screen.findByText(/This roundtable is concluded/i),
    ).toBeTruthy();
    expect(screen.queryByTestId('composer-textarea')).toBeNull();
    expect(screen.getByTestId('view-minutes-btn')).toBeTruthy();

    // Verify EN rendered text contains zero Chinese fullwidth punctuation
    const pageText = screen.getByTestId('roundtable-room-page').textContent ?? '';
    expect(/[：（）【】，。、；！？]/.test(pageText)).toBe(false);
  });

  it('aborts in-flight minutes preview, resets minutes drawer, and prevents Room A postMessage/conclude from overwriting Room B on room switch', async () => {
    let resolvePostA!: (value: PostRoundtableMessageResponseDto) => void;
    const postAPromise = new Promise<PostRoundtableMessageResponseDto>((resolve) => {
      resolvePostA = resolve;
    });
    let resolveMinutesA!: (value: {
      roomId: string;
      status: 'active';
      persisted: boolean;
      minutesSha256: string;
      minutes: RoundtableMinutesDto;
    }) => void;
    const minutesAPromise = new Promise<{
      roomId: string;
      status: 'active';
      persisted: boolean;
      minutesSha256: string;
      minutes: RoundtableMinutesDto;
    }>((resolve) => {
      resolveMinutesA = resolve;
    });
    let resolveConcludeA!: (value: ConcludeRoundtableResponseDto) => void;
    const concludeAPromise = new Promise<ConcludeRoundtableResponseDto>((resolve) => {
      resolveConcludeA = resolve;
    });

    let minutesASignal: AbortSignal | undefined;
    mockedApi.postMessage.mockImplementation(() => postAPromise);
    mockedApi.getMinutes.mockImplementation((_id, signal) => {
      minutesASignal = signal;
      return minutesAPromise;
    });
    mockedApi.conclude.mockImplementation(() => concludeAPromise);

    renderPage();

    // Wait for Room 1 detail to load
    const textarea = (await screen.findByTestId(
      'composer-textarea',
    )) as HTMLTextAreaElement;

    // Kick off in-flight minutes preview, message send, and conclude on Room 1
    fireEvent.click(screen.getByTestId('preview-minutes-btn'));
    await waitFor(() => {
      expect(minutesASignal).toBeDefined();
    });

    fireEvent.change(textarea, { target: { value: 'Room 1 delayed message' } });
    fireEvent.keyDown(textarea, { key: 'Enter', metaKey: true });
    await waitFor(() => {
      expect(mockedApi.postMessage).toHaveBeenCalledWith(
        'rt-1001',
        expect.objectContaining({ content: 'Room 1 delayed message' }),
      );
    });

    fireEvent.click(screen.getByTestId('conclude-roundtable-btn'));
    await waitFor(() => {
      expect(mockedApi.conclude).toHaveBeenCalledWith('rt-1001', {});
    });

    // Switch immediately to Room 2 while all Room 1 promises are still pending
    fireEvent.click(screen.getByTestId('roundtable-room-item-rt-1002'));

    // Room 1 minutes preview AbortSignal must be aborted and Room 2 rendered
    expect(minutesASignal?.aborted).toBe(true);
    expect(
      await screen.findByText(/This roundtable is concluded/i),
    ).toBeTruthy();
    expect(screen.queryByTestId('minutes-summary-section')).toBeNull();

    // Resolve all stale Room 1 promises AFTER Room 2 is active
    resolveMinutesA({
      roomId: 'rt-1001',
      status: 'active',
      persisted: false,
      minutesSha256: MINUTES_SAMPLE.contentSha256,
      minutes: MINUTES_SAMPLE,
    });
    resolvePostA({
      room: { ...ROOM_1_DETAIL, currentRound: 2, turnCount: 6 },
      humanTurn: {
        id: 'turn-stale-a',
        roomId: 'rt-1001',
        roundNo: 2,
        speakerType: 'human',
        speakerUserId: 1,
        employeeId: null,
        speakerLabel: 'ops-lead',
        content: 'Room 1 delayed message',
        mentionedEmployeeIds: [],
        stance: 'neutral',
        createdAt: '2026-12-27T01:05:00.000Z',
      },
      dispatchedTurns: [],
      participants: PARTICIPANTS_ROOM_1,
      roundNo: 2,
      maxRoundsReached: false,
    });
    resolveConcludeA({
      room: {
        ...ROOM_1_DETAIL,
        status: 'concluded',
        concludedAt: '2026-12-27T01:20:00.000Z',
        minutesSha256: MINUTES_SAMPLE.contentSha256,
        minutes: MINUTES_SAMPLE,
      },
      minutes: MINUTES_SAMPLE,
      minutesSha256: MINUTES_SAMPLE.contentSha256,
    });

    // Room 2 detail must remain active; stale Room 1 turn & minutes drawer must NOT appear
    await waitFor(() => {
      expect(screen.getByTestId('turn-card-turn-r2-0')).toBeTruthy();
      expect(screen.queryByTestId('turn-card-turn-stale-a')).toBeNull();
      expect(screen.queryByTestId('minutes-summary-section')).toBeNull();
    });
  });

  it('defensively renders rooms when participants or turns arrays are omitted', async () => {
    const sparseDetail = {
      ...ROOM_1_DETAIL,
      id: 'rt-sparse-1',
      participants: undefined,
      participantCount: undefined,
      turnCount: undefined,
      currentRound: undefined,
      maxRounds: undefined,
      turns: undefined,
    } as unknown as RoundtableRoomDetailDto;
    mockedApi.list.mockResolvedValueOnce({ items: [sparseDetail], total: 1 });
    mockedApi.get.mockResolvedValueOnce(sparseDetail);

    renderPage();
    expect(await screen.findByTestId('roundtable-room-item-rt-sparse-1')).toBeTruthy();
    expect(document.body.textContent).not.toContain('undefined');
  });

  it('converts an owned action item into a pending delegation and renders the delegated badge', async () => {
    const delegateRes: DelegateRoundtableActionItemResponseDto = {
      delegationId: 'del-1001',
      delegationStatus: 'pending',
      roomId: 'rt-1002',
      actionItemId: 'ai-1',
      conclusionId: MINUTES_SAMPLE.contentSha256,
      projectId: null,
      alreadyDelegated: false,
    };
    mockedApi.delegateActionItem.mockResolvedValue(delegateRes);
    renderPage();

    const roomCard = await screen.findByTestId('roundtable-room-item-rt-1002');
    fireEvent.click(roomCard);
    fireEvent.click(await screen.findByTestId('view-minutes-btn'));

    const delegateBtn = await screen.findByTestId('action-item-delegate-ai-1');
    expect(delegateBtn).toBeTruthy();
    await act(async () => {
      fireEvent.click(delegateBtn);
    });
    await waitFor(() =>
      expect(mockedApi.delegateActionItem).toHaveBeenCalledWith(
        'rt-1002',
        MINUTES_SAMPLE.contentSha256,
        'ai-1',
      ),
    );
    const badge = await screen.findByTestId('action-item-delegated-ai-1');
    expect(badge.textContent).toContain('Delegated');
    expect(badge.textContent).toContain('Pending acceptance');
    expect(screen.getByTestId('action-item-view-delegation-ai-1')).toBeTruthy();
    expect(screen.queryByTestId('action-item-delegate-ai-1')).toBeNull();
  });

  it('shows delegated badges for persisted action-item links and hides the convert button', async () => {
    mockedApi.get.mockResolvedValue({
      ...ROOM_2_DETAIL,
      actionItemDelegations: [
        {
          actionItemId: 'ai-2',
          delegationId: 'del-2002',
          status: 'accepted',
          projectId: null,
          turnId: 'turn-2',
        },
      ],
    });
    renderPage();

    fireEvent.click(await screen.findByTestId('roundtable-room-item-rt-1002'));
    fireEvent.click(await screen.findByTestId('view-minutes-btn'));

    const badge = await screen.findByTestId('action-item-delegated-ai-2');
    expect(badge.textContent).toContain('Accepted');
    expect(screen.getByTestId('action-item-view-delegation-ai-2')).toBeTruthy();
    expect(screen.queryByTestId('action-item-delegate-ai-2')).toBeNull();
  });
});
