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

import { employeesApi } from '../../api/employees';
import {
  shiftRosterApi,
  type ShiftCoverageCellDto,
  type ShiftCoverageResponseDto,
  type ShiftHandoffBriefDto,
  type ShiftHandoffBriefListResponseDto,
  type ShiftRosterDto,
  type ShiftRosterListResponseDto,
} from '../../api/shiftRoster';
import i18n from '../../i18n';
import { useAuthStore } from '../../store/auth';
import { copyText } from '../../utils/clipboard';
import { message } from '../../utils/toast';
import ShiftRosterPage from './ShiftRosterPage';
import {
  computeShiftWeeklyHours,
  formatDaysSummary,
  formatMinuteOfDay,
  formatShortSha256,
  formatSlotRange,
  getCoverageCellByDayHour,
  isOvernightShift,
  parseTimeInputToMinute,
  sanitizeDownloadFilename,
} from './shiftRosterTypes';

vi.mock('../../api/shiftRoster', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/shiftRoster')>();
  return {
    ...actual,
    shiftRosterApi: {
      listShifts: vi.fn(),
      createShift: vi.fn(),
      updateShift: vi.fn(),
      deleteShift: vi.fn(),
      getCoverage: vi.fn(),
      generateHandoffBrief: vi.fn(),
      listHandoffBriefs: vi.fn(),
    },
  };
});

vi.mock('../../api/employees', () => ({
  employeesApi: {
    list: vi.fn().mockResolvedValue({
      items: [
        {
          id: '11111111-1111-4111-8111-111111111111',
          name: 'SRE Alpha',
          roleTitle: 'Primary SRE',
          status: 'published',
        },
        {
          id: '22222222-2222-4222-8222-222222222222',
          name: 'Night Ops Beta',
          roleTitle: 'Night Watch',
          status: 'published',
        },
        {
          id: '33333333-3333-4333-8333-333333333333',
          name: 'SecWatch Gamma',
          roleTitle: 'Security Watch',
          status: 'published',
        },
      ],
      total: 3,
    }),
  },
}));

vi.mock('../../utils/clipboard', () => ({
  copyText: vi.fn(),
}));

const mockedApi = vi.mocked(shiftRosterApi, true);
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

const EMP_ALPHA_ID = '11111111-1111-4111-8111-111111111111';
const EMP_BETA_ID = '22222222-2222-4222-8222-222222222222';
const EMP_GAMMA_ID = '33333333-3333-4333-8333-333333333333';

const SHIFT_DAY: ShiftRosterDto = {
  id: 'shift-day-001',
  name: 'APAC Core Primary',
  projectId: null,
  employeeId: EMP_ALPHA_ID,
  employeeName: 'SRE Alpha',
  roleSlot: 'primary_oncall',
  timezone: 'UTC',
  daysOfWeek: [1, 2, 3, 4, 5],
  startMinute: 480,
  endMinute: 1080,
  enabled: true,
  handoffChannel: 'sre-oncall-handoff',
  createdBy: 1,
  createdAt: '2026-12-26T00:00:00.000Z',
  updatedAt: '2026-12-27T01:00:00.000Z',
};

const SHIFT_OVERNIGHT: ShiftRosterDto = {
  id: 'shift-night-002',
  name: 'Global Night Watch',
  projectId: null,
  employeeId: EMP_BETA_ID,
  employeeName: 'Night Ops Beta',
  roleSlot: 'night_ops',
  timezone: 'UTC',
  daysOfWeek: [0, 1, 2, 3, 4, 5, 6],
  startMinute: 1320,
  endMinute: 360,
  enabled: true,
  handoffChannel: 'platform-night-ops',
  createdBy: 1,
  createdAt: '2026-12-26T00:00:00.000Z',
  updatedAt: '2026-12-27T02:00:00.000Z',
};

function buildMockCoverage(timezone = 'UTC'): ShiftCoverageResponseDto {
  const cells: ShiftCoverageCellDto[] = [];
  let coveredHours = 0;
  let uncoveredHours = 0;
  let overlapHours = 0;

  for (let dayOfWeek = 0; dayOfWeek < 7; dayOfWeek += 1) {
    for (let hour = 0; hour < 24; hour += 1) {
      const slotIndex = dayOfWeek * 24 + hour;
      // Mon 09:00 is overlap (2 shifts), Mon 02:00 is uncovered gap (0 shifts), rest covered (1 shift)
      if (dayOfWeek === 1 && hour === 2) {
        uncoveredHours += 1;
        cells.push({
          slotIndex,
          dayOfWeek,
          hour,
          status: 'uncovered',
          shiftCount: 0,
          shifts: [],
        });
      } else if (dayOfWeek === 1 && hour === 9) {
        coveredHours += 1;
        overlapHours += 1;
        cells.push({
          slotIndex,
          dayOfWeek,
          hour,
          status: 'overlap',
          shiftCount: 2,
          shifts: [
            {
              shiftId: SHIFT_DAY.id,
              shiftName: SHIFT_DAY.name,
              employeeId: EMP_ALPHA_ID,
              employeeName: 'SRE Alpha',
              roleSlot: 'primary_oncall',
            },
            {
              shiftId: SHIFT_OVERNIGHT.id,
              shiftName: SHIFT_OVERNIGHT.name,
              employeeId: EMP_BETA_ID,
              employeeName: 'Night Ops Beta',
              roleSlot: 'night_ops',
            },
          ],
        });
      } else {
        coveredHours += 1;
        cells.push({
          slotIndex,
          dayOfWeek,
          hour,
          status: 'covered',
          shiftCount: 1,
          shifts: [
            {
              shiftId: SHIFT_DAY.id,
              shiftName: SHIFT_DAY.name,
              employeeId: EMP_ALPHA_ID,
              employeeName: 'SRE Alpha',
              roleSlot: 'primary_oncall',
            },
          ],
        });
      }
    }
  }

  return {
    targetTimezone: timezone,
    roleSlotFilter: null,
    projectId: null,
    referenceWeekStartIso: '2026-12-27T00:00:00.000Z',
    totalHours: 168,
    coveredHours,
    uncoveredHours,
    overlapHours,
    coveragePct: Number(((coveredHours / 168) * 100).toFixed(2)),
    activeShiftCount: 2,
    cells,
    gapRanges: [
      {
        startSlot: 26,
        endSlot: 27,
        startDayOfWeek: 1,
        startHour: 2,
        endDayOfWeek: 1,
        endHour: 3,
        durationHours: 1,
      },
    ],
    overlapRanges: [
      {
        startSlot: 33,
        endSlot: 34,
        startDayOfWeek: 1,
        startHour: 9,
        endDayOfWeek: 1,
        endHour: 10,
        durationHours: 1,
        maxConcurrency: 2,
        shiftIds: [SHIFT_DAY.id, SHIFT_OVERNIGHT.id],
      },
    ],
    employeeLoads: [
      {
        employeeId: EMP_ALPHA_ID,
        employeeName: 'SRE Alpha',
        hoursPerWeek: 50,
        shiftCount: 1,
        roleSlots: ['primary_oncall'],
        overloadWarning: false,
      },
      {
        employeeId: EMP_BETA_ID,
        employeeName: 'Night Ops Beta',
        hoursPerWeek: 92,
        shiftCount: 2,
        roleSlots: ['night_ops'],
        overloadWarning: true,
      },
    ],
    overloadedEmployeeIds: [EMP_BETA_ID],
    generatedAt: '2026-12-27T04:00:00.000Z',
  };
}

const SAMPLE_BRIEF_SHA =
  'a1b2c3d4e5f67890abcdef1234567890abcdef1234567890abcdef1234567890';

const SAMPLE_BRIEF: ShiftHandoffBriefDto = {
  id: 'brief-9001',
  persisted: true,
  projectId: null,
  outgoingEmployeeId: EMP_ALPHA_ID,
  outgoingEmployeeName: 'SRE Alpha',
  incomingEmployeeId: EMP_BETA_ID,
  incomingEmployeeName: 'Night Ops Beta',
  windowHours: 12,
  riskLevel: 'high',
  summaryMarkdown:
    '# Shift Handoff Briefing\n\n- Open War Rooms: 1\n- Pending Approvals: 1\n- Failed Tasks: 1\n',
  briefJson: {
    schemaVersion: 'shift-handoff-brief.v1',
    generatedAt: '2026-12-27T05:00:00.000Z',
    windowHours: 12,
    roleSlot: 'primary_oncall',
    projectId: null,
    outgoingEmployee: { id: EMP_ALPHA_ID, name: 'SRE Alpha' },
    incomingEmployee: { id: EMP_BETA_ID, name: 'Night Ops Beta' },
    riskLevel: 'high',
    openIncidents: [
      {
        id: 'inc-501',
        title: 'Payment API p99 latency spike',
        severity: 'sev1',
        status: 'investigating',
        summary: 'Redis connection pool hovering at 88%',
        updatedAt: '2026-12-27T04:45:00.000Z',
      },
    ],
    pendingApprovals: [
      {
        id: 'apr-301',
        toolName: 'kubectl.rollout_restart',
        sessionId: 'sess-77',
        waitingMinutes: 18,
        reason: 'Restart checkout-worker deployment in ap-east',
      },
    ],
    failedRuns: [
      {
        executionId: 'exec-801',
        taskId: 'task-11',
        taskName: 'nightly-ledger-reconcile',
        exitCode: 137,
        failedAt: '2026-12-27T04:20:00.000Z',
        errorPreview: 'OOMKilled during batch partition merge',
      },
    ],
    recentDutyItems: [],
    actionChecklist: [
      {
        id: 'chk-1',
        severity: 'high',
        title: 'Monitor payment API p99 below 300ms',
        detail: 'Escalate to release captain if error rate exceeds 1%.',
        category: 'incident',
      },
    ],
    outgoingNote: 'Keep close watch on Redis pool saturation.',
    degradedSources: [],
  },
  contentSha256: SAMPLE_BRIEF_SHA,
  createdBy: 1,
  createdAt: '2026-12-27T05:00:00.000Z',
};

const HISTORY_BRIEF_OLDER: ShiftHandoffBriefDto = {
  ...SAMPLE_BRIEF,
  id: 'brief-8990',
  outgoingEmployeeId: EMP_BETA_ID,
  outgoingEmployeeName: 'Night Ops Beta',
  incomingEmployeeId: EMP_GAMMA_ID,
  incomingEmployeeName: 'SecWatch Gamma',
  windowHours: 24,
  riskLevel: 'low',
  summaryMarkdown: '# Historical Brief\n\nAll green.\n',
  contentSha256:
    '9999888877776666555544443333222211110000aaaabbbbccccddddeeeeffff',
  createdAt: '2026-12-26T17:00:00.000Z',
};

function setAuthRole(role: 'admin' | 'user') {
  useAuthStore.setState({
    token: 'test-token',
    user: {
      id: role === 'admin' ? 1 : 42,
      username: role === 'admin' ? 'ops-admin' : 'ops-viewer',
      role,
    },
  });
}

function renderPage() {
  return render(
    <MemoryRouter>
      <ShiftRosterPage />
    </MemoryRouter>,
  );
}

describe('shiftRosterTypes pure helpers', () => {
  const enBi = (_zh: string, en: string) => en;

  it('formats minutes, parses HH:MM, and detects overnight wrap accurately', () => {
    expect(formatMinuteOfDay(0)).toBe('00:00');
    expect(formatMinuteOfDay(1320)).toBe('22:00');
    expect(formatMinuteOfDay(1440)).toBe('24:00');
    expect(parseTimeInputToMinute('09:30')).toBe(570);
    expect(parseTimeInputToMinute('24:00', true)).toBe(1440);
    expect(parseTimeInputToMinute('24:00', false)).toBeNull();
    expect(parseTimeInputToMinute('25:00', true)).toBeNull();

    expect(isOvernightShift(480, 1080)).toBe(false);
    expect(isOvernightShift(1320, 360)).toBe(true);
    expect(isOvernightShift(600, 600)).toBe(true);

    expect(computeShiftWeeklyHours([1, 2, 3, 4, 5], 480, 1080)).toBe(50);
    expect(computeShiftWeeklyHours([0, 1, 2, 3, 4, 5, 6], 1320, 360)).toBe(56);
  });

  it('formats day summaries, slot ranges, sha digests, and download filenames', () => {
    expect(formatDaysSummary([1, 2, 3, 4, 5], enBi)).toBe('Mon - Fri');
    expect(formatDaysSummary([0, 1, 2, 3, 4, 5, 6], enBi)).toBe('Daily (7 days)');
    expect(formatDaysSummary([0, 6], enBi)).toBe('Weekend (Sat/Sun)');
    expect(
      formatSlotRange(
        {
          startDayOfWeek: 1,
          startHour: 2,
          endDayOfWeek: 1,
          endHour: 5,
          durationHours: 3,
        },
        enBi,
      ),
    ).toBe('Mon 02:00 -> Mon 05:00 (3h)');
    expect(formatShortSha256(SAMPLE_BRIEF_SHA)).toBe('a1b2c3d4e5f6…');
    expect(sanitizeDownloadFilename('SRE Alpha / #1!')).toBe('sre-alpha-1');

    const cov = buildMockCoverage();
    const cell = getCoverageCellByDayHour(cov.cells, 1, 9);
    expect(cell?.status).toBe('overlap');
    expect(cell?.shiftCount).toBe(2);
  });
});

describe('ShiftRosterPage', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    await i18n.changeLanguage('en');
    setAuthRole('admin');

    const shiftsResp: ShiftRosterListResponseDto = {
      items: [SHIFT_DAY, SHIFT_OVERNIGHT],
      total: 2,
    };
    const briefsResp: ShiftHandoffBriefListResponseDto = {
      items: [HISTORY_BRIEF_OLDER],
      total: 1,
    };

    mockedApi.listShifts.mockResolvedValue(shiftsResp);
    mockedApi.getCoverage.mockResolvedValue(buildMockCoverage('UTC'));
    mockedApi.listHandoffBriefs.mockResolvedValue(briefsResp);
    mockedApi.createShift.mockResolvedValue({
      ...SHIFT_OVERNIGHT,
      id: 'shift-created-003',
      name: 'EMEA Overnight SRE',
    });
    mockedApi.updateShift.mockResolvedValue({
      ...SHIFT_DAY,
      name: 'APAC Core Primary v2',
    });
    mockedApi.deleteShift.mockResolvedValue({
      deleted: true,
      id: SHIFT_DAY.id,
    });
    mockedApi.generateHandoffBrief.mockResolvedValue(SAMPLE_BRIEF);
    mockedCopyText.mockResolvedValue(true);
  });

  afterEach(() => {
    cleanup();
  });

  it('renders KPI strip, 168-cell coverage grid, interactive inspector, and employee weekly load', async () => {
    renderPage();

    await waitFor(() => {
      expect(mockedApi.getCoverage).toHaveBeenCalledWith(
        { timezone: 'UTC', roleSlot: undefined },
        expect.any(AbortSignal),
      );
      expect(screen.getByTestId('coverage-grid')).toBeTruthy();
    });

    // KPI Strip values
    expect(screen.getByTestId('kpi-coverage-pct').textContent).toContain('99.4%');
    expect(screen.getByTestId('kpi-uncovered-hours').textContent).toContain('1h');
    expect(screen.getByTestId('kpi-overlap-hours').textContent).toContain('1h');
    expect(screen.getByTestId('kpi-weekly-load').textContent).toContain('2 / 2');

    // 168 hourly cells rendered with distinct statuses
    const grid = screen.getByTestId('coverage-grid');
    const cells = within(grid).getAllByRole('gridcell');
    expect(cells).toHaveLength(168);

    const gapCell = screen.getByTestId('coverage-cell-1-2');
    const overlapCell = screen.getByTestId('coverage-cell-1-9');
    const coveredCell = screen.getByTestId('coverage-cell-1-10');
    expect(cells.filter((cell) => cell.tabIndex === 0)).toEqual([gapCell]);
    expect(gapCell.getAttribute('data-status')).toBe('uncovered');
    expect(overlapCell.getAttribute('data-status')).toBe('overlap');
    expect(coveredCell.getAttribute('data-status')).toBe('covered');

    // Clicking overlap cell updates inspector with both assigned shifts
    fireEvent.click(overlapCell);
    const inspector = screen.getByTestId('coverage-cell-inspector');
    expect(inspector.textContent).toContain('Double-Booked');
    expect(inspector.textContent).toContain('APAC Core Primary');
    expect(inspector.textContent).toContain('Global Night Watch');

    // Keyboard arrow right navigates from Mon 09:00 to Mon 10:00 (covered)
    fireEvent.keyDown(overlapCell, { key: 'ArrowRight' });
    expect(document.activeElement).toBe(coveredCell);
    expect(cells.filter((cell) => cell.tabIndex === 0)).toEqual([coveredCell]);
    expect(coveredCell.getAttribute('aria-selected')).toBe('true');
    expect(inspector.textContent).toContain('Covered');
    expect(inspector.textContent).toContain('10:00');

    // Employee weekly load displays overload warning for >84h/wk employee
    const overloadCard = screen.getByTestId(
      `employee-load-card-${EMP_BETA_ID}`,
    );
    expect(overloadCard.textContent).toContain('92h / 168h');
    expect(overloadCard.textContent).toContain('Overload Warning');

    // Overnight badge shown on overnight shift row
    expect(
      screen.getByTestId(`overnight-badge-${SHIFT_OVERNIGHT.id}`),
    ).toBeTruthy();
  });

  it('allows ADMIN to create an overnight shift, edit a shift, and delete a shift', async () => {
    renderPage();
    await waitFor(() => {
      expect(screen.getByTestId('create-shift-btn')).toBeTruthy();
      expect(screen.getByTestId(`edit-shift-btn-${SHIFT_DAY.id}`)).toBeTruthy();
    });

    // Create flow with overnight preset
    fireEvent.click(screen.getByTestId('create-shift-btn'));
    expect(screen.getByTestId('shift-form-modal')).toBeTruthy();

    fireEvent.change(screen.getByTestId('shift-name-input'), {
      target: { value: 'EMEA Overnight SRE' },
    });
    fireEvent.click(screen.getByTestId('shift-preset-overnight'));
    expect(
      screen.getByTestId('shift-form-overnight-indicator'),
    ).toBeTruthy();

    fireEvent.change(screen.getByTestId('shift-channel-input'), {
      target: { value: 'war-room-ops' },
    });

    fireEvent.click(screen.getByTestId('shift-form-submit-btn'));

    await waitFor(() => {
      expect(mockedApi.createShift).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'EMEA Overnight SRE',
          employeeId: EMP_ALPHA_ID,
          startMinute: 1320,
          endMinute: 360,
          daysOfWeek: [1, 2, 3, 4, 5],
          timezone: 'UTC',
          handoffChannel: 'war-room-ops',
          enabled: true,
        }),
      );
    });

    // Edit flow
    fireEvent.click(screen.getByTestId(`edit-shift-btn-${SHIFT_DAY.id}`));
    await waitFor(() => {
      expect(
        (screen.getByTestId('shift-name-input') as HTMLInputElement).value,
      ).toBe('APAC Core Primary');
    });
    fireEvent.change(screen.getByTestId('shift-name-input'), {
      target: { value: 'APAC Core Primary v2' },
    });
    fireEvent.click(screen.getByTestId('shift-form-submit-btn'));

    await waitFor(() => {
      expect(mockedApi.updateShift).toHaveBeenCalledWith(
        SHIFT_DAY.id,
        expect.objectContaining({ name: 'APAC Core Primary v2' }),
      );
    });

    // Delete flow (Popconfirm)
    fireEvent.click(screen.getByTestId(`delete-shift-btn-${SHIFT_DAY.id}`));
    const confirmDeleteBtn = await screen.findByRole('button', {
      name: 'Delete',
    });
    fireEvent.click(confirmDeleteBtn);
    await waitFor(() => {
      expect(mockedApi.deleteShift).toHaveBeenCalledWith(SHIFT_DAY.id);
    });
  });

  it('gates shift CRUD for non-ADMIN USER while allowing read and automated handoff generation', async () => {
    setAuthRole('user');
    renderPage();

    await waitFor(() => {
      expect(screen.getByTestId('shift-readonly-badge')).toBeTruthy();
    });

    // Shift create / edit / delete controls must NOT be rendered for USER
    expect(screen.queryByTestId('create-shift-btn')).toBeNull();
    expect(screen.queryByTestId('table-create-shift-btn')).toBeNull();
    expect(screen.queryByTestId(`edit-shift-btn-${SHIFT_DAY.id}`)).toBeNull();
    expect(screen.queryByTestId(`delete-shift-btn-${SHIFT_DAY.id}`)).toBeNull();

    // Handoff drawer IS accessible to USER
    fireEvent.click(screen.getByTestId('open-handoff-drawer-btn'));
    expect(screen.getByTestId('handoff-briefing-drawer')).toBeTruthy();

    fireEvent.click(screen.getByTestId('generate-handoff-btn'));
    await waitFor(() => {
      expect(mockedApi.generateHandoffBrief).toHaveBeenCalledWith(
        expect.objectContaining({
          incomingEmployeeId: EMP_ALPHA_ID,
          windowHours: 12,
          persist: true,
        }),
      );
    });

    // Displays open war rooms, pending approvals, failed tasks, action checklist, and SHA-256 badge
    expect(screen.getByTestId('brief-incidents-section').textContent).toContain(
      'Payment API p99 latency spike',
    );
    expect(screen.getByTestId('brief-approvals-section').textContent).toContain(
      'kubectl.rollout_restart',
    );
    expect(
      screen.getByTestId('brief-failed-runs-section').textContent,
    ).toContain('nightly-ledger-reconcile');
    expect(screen.getByTestId('brief-checklist-section').textContent).toContain(
      'Monitor payment API p99 below 300ms',
    );
    expect(screen.getByTestId('brief-sha256-badge').textContent).toContain(
      'a1b2c3d4e5f6…',
    );
  });

  it('handles honest clipboard copy, SHA copy, .md download, and saved handoff history selection', async () => {
    const successSpy = vi.spyOn(message, 'success');
    const errorSpy = vi.spyOn(message, 'error');
    const createObjectUrlMock = vi.fn(() => 'blob:mock-handoff');
    const revokeObjectUrlMock = vi.fn();
    const origCreate = URL.createObjectURL;
    const origRevoke = URL.revokeObjectURL;
    URL.createObjectURL = createObjectUrlMock;
    URL.revokeObjectURL = revokeObjectUrlMock;

    try {
      renderPage();

      await waitFor(() => {
        expect(screen.getByTestId('open-handoff-drawer-btn')).toBeTruthy();
      });

      fireEvent.click(screen.getByTestId('open-handoff-drawer-btn'));

      // Saved history renders older brief
      const olderCard = await screen.findByTestId(
        `handoff-history-item-${HISTORY_BRIEF_OLDER.id}`,
      );
      fireEvent.click(olderCard);

      expect(screen.getByTestId('active-handoff-brief').textContent).toContain(
        'SecWatch Gamma',
      );

      // Copy Markdown succeeds honestly
      mockedCopyText.mockResolvedValueOnce(true);
      fireEvent.click(screen.getByTestId('brief-copy-md-btn'));
      await waitFor(() => {
        expect(mockedCopyText).toHaveBeenCalledWith(
          HISTORY_BRIEF_OLDER.summaryMarkdown,
        );
      });
      expect(successSpy).toHaveBeenCalled();

      // Copy SHA fails honestly when clipboard rejects
      mockedCopyText.mockResolvedValueOnce(false);
      fireEvent.click(screen.getByTestId('brief-sha256-badge'));
      await waitFor(() => {
        expect(mockedCopyText).toHaveBeenCalledWith(
          HISTORY_BRIEF_OLDER.contentSha256,
        );
      });
      expect(errorSpy).toHaveBeenCalled();

      // Download .md triggers Blob URL creation
      fireEvent.click(screen.getByTestId('brief-download-md-btn'));
      expect(createObjectUrlMock).toHaveBeenCalledTimes(1);
    } finally {
      URL.createObjectURL = origCreate;
      URL.revokeObjectURL = origRevoke;
      successSpy.mockRestore();
      errorSpy.mockRestore();
    }
  });

  it('defensively handles omitted coverage arrays without throwing .find crash', async () => {
    expect(getCoverageCellByDayHour(undefined, 1, 9)).toBeUndefined();
    mockedApi.listShifts.mockResolvedValueOnce({ items: [], total: 0 });
    mockedApi.getCoverage.mockResolvedValueOnce({
      targetTimezone: undefined,
      roleSlotFilter: null,
      projectId: null,
      referenceWeekStartIso: '2026-12-21T00:00:00.000Z',
      totalHours: undefined,
      coveredHours: undefined,
      uncoveredHours: 168,
      overlapHours: 0,
      coveragePct: 0,
      activeShiftCount: 0,
      cells: undefined,
      gapRanges: undefined,
      overlapRanges: undefined,
      employeeLoads: undefined,
      overloadedEmployeeIds: undefined,
      generatedAt: '2026-12-27T00:00:00.000Z',
    } as unknown as ShiftCoverageResponseDto);
    mockedApi.listHandoffBriefs.mockResolvedValueOnce({ items: [], total: 0 });

    renderPage();
    expect(await screen.findByTestId('kpi-coverage-pct')).toBeTruthy();
    expect(screen.getByTestId('kpi-coverage-pct').textContent).toContain('0.0%');
    expect(document.body.textContent).not.toContain('undefined');
  });

  it('backfills default employee when create modal opens before employees catalog finishes loading', async () => {
    let resolveEmployees!: (res: {
      items: Array<{ id: string; name: string; status: string }>;
      total: number;
    }) => void;
    const deferredEmployees = new Promise<{
      items: Array<{ id: string; name: string; status: string }>;
      total: number;
    }>((resolve) => {
      resolveEmployees = resolve;
    });
    vi.mocked(employeesApi.list).mockImplementationOnce(
      () => deferredEmployees as ReturnType<typeof employeesApi.list>,
    );
    mockedApi.listShifts.mockResolvedValueOnce({ items: [], total: 0 });

    renderPage();
    // Open create modal immediately before employeesApi.list resolves
    fireEvent.click(screen.getByTestId('create-shift-btn'));
    expect(screen.getByTestId('shift-form-modal')).toBeTruthy();

    fireEvent.change(screen.getByTestId('shift-name-input'), {
      target: { value: 'Early Click Overnight SRE' },
    });
    fireEvent.click(screen.getByTestId('shift-preset-overnight'));

    // Now employees finish loading while the modal is open
    resolveEmployees({
      items: [{ id: EMP_ALPHA_ID, name: 'SRE Alpha', status: 'published' }],
      total: 1,
    });

    await waitFor(() => {
      expect(screen.getByTestId('shift-employee-select').textContent).toContain(
        'SRE Alpha',
      );
    });

    fireEvent.click(screen.getByTestId('shift-form-submit-btn'));

    await waitFor(() => {
      expect(mockedApi.createShift).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'Early Click Overnight SRE',
          employeeId: EMP_ALPHA_ID,
          startMinute: 1320,
          endMinute: 360,
        }),
      );
    });
  });

  it('drops sticky right-fixed actions column on mobile viewport (<=768px) while preserving it on desktop', async () => {
    const originalMatchMedia = window.matchMedia;
    try {
      // Mobile (<=768px): actions column must not stick to right edge
      window.matchMedia = ((q: string) => ({
        matches: q === '(max-width: 768px)',
        media: q,
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => false,
      })) as unknown as typeof window.matchMedia;

      const { unmount } = renderPage();
      await screen.findByTestId(`shift-handoff-btn-${SHIFT_DAY.id}`);
      const mobileTable = screen.getByTestId('shift-roster-table');
      expect(
        mobileTable.querySelector(
          '.ant-table-cell-fix, .ant-table-cell-fix-end, .ant-table-cell-fix-right',
        ),
      ).toBeNull();
      unmount();

      // Desktop (>768px): actions column remains fixed right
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

      renderPage();
      await screen.findByTestId(`shift-handoff-btn-${SHIFT_DAY.id}`);
      const desktopTable = screen.getByTestId('shift-roster-table');
      expect(
        desktopTable.querySelector(
          '.ant-table-cell-fix, .ant-table-cell-fix-end, .ant-table-cell-fix-right',
        ),
      ).not.toBeNull();
    } finally {
      window.matchMedia = originalMatchMedia;
    }
  });
});
