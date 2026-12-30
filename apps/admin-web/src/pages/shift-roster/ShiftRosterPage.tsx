// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 2617 > 900、ShiftRosterPage@L242 函数体 2525 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * Digital Employee 24x7 Shift Roster & Automated Handoff Briefing Page (`/shift-roster`).
 *
 * Ops/SRE digital employee shift coverage and handoff workbench:
 * - KPI Strip (`coveragePct`, `uncoveredHours`, `overlapHours`, active shifts & weekly load).
 * - 7x24 Interactive Coverage Grid (168 hourly slots in selected IANA timezone & role slot)
 *   highlighting Covered (Green), Double-Booked Overlap (Amber), and Uncovered Gap (Red),
 *   with keyboard arrow navigation and live slot detail inspector.
 * - Digital Employee Weekly Load distribution with >84h/wk overload warnings.
 * - Shift Roster CRUD Table & Modal (ADMIN-gated mutations; USER read-only view) supporting
 *   multi-day selection, overnight wrap (`endMinute <= startMinute`), timezone, and handoff channel.
 * - One-Click Automated Shift Handoff Briefing Drawer (ADMIN & USER) generating SHA-256
 *   verified handoff briefings with open war rooms, pending approvals, failed runs, action
 *   checklist, honest `copyText` Markdown copy, `.md` download, and saved handoff history.
 */
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from 'react';
import {
  Alert,
  Button,
  Col,
  Drawer,
  Empty,
  Input,
  InputNumber,
  Modal,
  Row,
  Segmented,
  Select,
  Skeleton,
  Space,
  Switch,
  Table,
  Tag,
  Tooltip,
  Typography,
} from 'antd';
import type { ColumnsType } from 'antd/es/table';
import {
  AlertOutlined,
  CheckCircleOutlined,
  CheckOutlined,
  ClockCircleOutlined,
  CopyOutlined,
  DeleteOutlined,
  DownloadOutlined,
  EditOutlined,
  ExclamationCircleOutlined,
  FileMarkdownOutlined,
  HistoryOutlined,
  PlusOutlined,
  ReloadOutlined,
  RobotOutlined,
  SafetyCertificateOutlined,
  ScheduleOutlined,
  SearchOutlined,
  SwapOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';

import { employeesApi } from '../../api/employees';
import {
  COMMON_TIMEZONES,
  DEFAULT_HANDOFF_WINDOW_HOURS,
  DEFAULT_WEEKDAYS,
  GRID_DAY_ORDER,
  HANDOFF_CHANNEL_PRESETS,
  HOURS_OF_DAY,
  MAX_HANDOFF_WINDOW_HOURS,
  MIN_HANDOFF_WINDOW_HOURS,
  SHIFT_OVERLOAD_WEEKLY_HOURS,
  SHIFT_ROLE_SLOTS,
  shiftRosterApi,
  type CreateShiftRosterPayload,
  type ShiftCoverageCellDto,
  type ShiftCoverageResponseDto,
  type ShiftHandoffBriefDto,
  type ShiftRoleSlot,
  type ShiftRosterDto,
  type UpdateShiftRosterPayload,
} from '../../api/shiftRoster';
import PageHeader from '../../components/PageHeader';
import StateError from '../../components/StateError';
import { MetricTile, PageCanvas, SectionBlock } from '../../components/ui/page-kit';
import { useIsMobile } from '../../hooks/useIsMobile';
import { isAdminUser, useAuthStore } from '../../store/auth';
import { copyText } from '../../utils/clipboard';
import { dangerPopconfirm } from '../../utils/dangerPopconfirm';
import { isCanceledRequest, showApiError } from '../../utils/error';
import { useRaceGuard } from '../../utils/raceGuard';
import { formatDateTime, formatShortTime } from '../../utils/timeFormat';
import { message } from '../../utils/toast';
import {
  checklistCategoryLabel,
  computeShiftWeeklyHours,
  coverageStatusLabel,
  dayOfWeekFullLabel,
  dayOfWeekShortLabel,
  formatDaysSummary,
  formatHourLabel,
  formatMinuteOfDay,
  formatShiftWindow,
  formatShortSha256,
  formatSlotRange,
  getCoverageCellByDayHour,
  isOvernightShift,
  parseTimeInputToMinute,
  riskLevelLabel,
  riskLevelTagColor,
  roleSlotLabel,
  roleSlotTagColor,
  sanitizeDownloadFilename,
  type BiFn,
} from './shiftRosterTypes';
import './shift-roster.css';

const { Text } = Typography;

interface EmployeeOption {
  id: string;
  name: string;
  roleTitle?: string;
  status?: string;
}

type EnabledFilterValue = 'all' | 'enabled' | 'disabled';

interface ShiftFormState {
  name: string;
  employeeId: string | undefined;
  roleSlot: ShiftRoleSlot;
  timezone: string;
  daysOfWeek: number[];
  startTime: string;
  endTime: string;
  handoffChannel: string;
  enabled: boolean;
}

interface HandoffFormState {
  outgoingEmployeeId: string | undefined;
  incomingEmployeeId: string | undefined;
  windowHours: number;
  roleSlot: ShiftRoleSlot | undefined;
  outgoingNote: string;
  persist: boolean;
}

const SHIFT_TIME_PRESETS: ReadonlyArray<{
  key: string;
  zh: string;
  en: string;
  startTime: string;
  endTime: string;
}> = [
  {
    key: 'day',
    zh: '日班 09:00-18:00',
    en: 'Day 09:00-18:00',
    startTime: '09:00',
    endTime: '18:00',
  },
  {
    key: 'shift-a',
    zh: '早班 00:00-08:00',
    en: 'Early 00:00-08:00',
    startTime: '00:00',
    endTime: '08:00',
  },
  {
    key: 'shift-b',
    zh: '中班 08:00-16:00',
    en: 'Mid 08:00-16:00',
    startTime: '08:00',
    endTime: '16:00',
  },
  {
    key: 'shift-c',
    zh: '晚班 16:00-24:00',
    en: 'Late 16:00-24:00',
    startTime: '16:00',
    endTime: '24:00',
  },
  {
    key: 'overnight',
    zh: '跨夜 22:00-06:00',
    en: 'Overnight 22:00-06:00',
    startTime: '22:00',
    endTime: '06:00',
  },
];

const HANDOFF_WINDOW_PRESETS = [8, 12, 24, 48] as const;

function createDefaultShiftForm(
  overrides?: Partial<ShiftFormState>,
): ShiftFormState {
  return {
    name: '',
    employeeId: undefined,
    roleSlot: 'primary_oncall',
    timezone: 'UTC',
    daysOfWeek: [...DEFAULT_WEEKDAYS],
    startTime: '09:00',
    endTime: '18:00',
    handoffChannel: '',
    enabled: true,
    ...overrides,
  };
}

function createDefaultHandoffForm(
  overrides?: Partial<HandoffFormState>,
): HandoffFormState {
  return {
    outgoingEmployeeId: undefined,
    incomingEmployeeId: undefined,
    windowHours: DEFAULT_HANDOFF_WINDOW_HOURS,
    roleSlot: undefined,
    outgoingNote: '',
    persist: true,
    ...overrides,
  };
}

function triggerMarkdownDownload(filename: string, content: string): void {
  const blob = new Blob([content], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function ShiftRosterPage() {
  const { i18n, t } = useTranslation();
  const isZh = (i18n.resolvedLanguage ?? i18n.language ?? 'zh')
    .toLowerCase()
    .startsWith('zh');
  const bi: BiFn = useCallback(
    (zh: string, en: string) => (isZh ? zh : en),
    [isZh],
  );

  const user = useAuthStore((s) => s.user);
  const isAdmin = isAdminUser(user);
  const isMobile = useIsMobile();

  // Employee catalog (fail-open from GET /employees)
  const [employeeCatalog, setEmployeeCatalog] = useState<EmployeeOption[]>([]);

  // Coverage radar filters & state
  const [coverageTimezone, setCoverageTimezone] = useState<string>('UTC');
  const [coverageRoleFilter, setCoverageRoleFilter] = useState<
    ShiftRoleSlot | undefined
  >(undefined);
  const [coverage, setCoverage] = useState<ShiftCoverageResponseDto | null>(
    null,
  );
  const [coverageLoading, setCoverageLoading] = useState(false);
  const [coverageError, setCoverageError] = useState<unknown>(null);

  // Interactive 7x24 cell selection & hover
  const [selectedCellCoord, setSelectedCellCoord] = useState<{
    dayOfWeek: number;
    hour: number;
  } | null>(null);
  const [hoveredCellCoord, setHoveredCellCoord] = useState<{
    dayOfWeek: number;
    hour: number;
  } | null>(null);

  // Shift table state
  const [shifts, setShifts] = useState<ShiftRosterDto[]>([]);
  const [shiftsTotal, setShiftsTotal] = useState(0);
  const [shiftsLoading, setShiftsLoading] = useState(false);
  const [shiftsError, setShiftsError] = useState<unknown>(null);
  const [tableRoleFilter, setTableRoleFilter] = useState<
    ShiftRoleSlot | undefined
  >(undefined);
  const [tableEnabledFilter, setTableEnabledFilter] =
    useState<EnabledFilterValue>('all');
  const [tableSearch, setTableSearch] = useState('');
  const [togglingShiftId, setTogglingShiftId] = useState<string | null>(null);
  const [deletingShiftId, setDeletingShiftId] = useState<string | null>(null);

  // Shift create/edit modal (ADMIN)
  const [shiftModalOpen, setShiftModalOpen] = useState(false);
  const [editingShift, setEditingShift] = useState<ShiftRosterDto | null>(null);
  const [shiftForm, setShiftForm] = useState<ShiftFormState>(() =>
    createDefaultShiftForm(),
  );
  const [savingShift, setSavingShift] = useState(false);

  // Handoff Briefing Drawer (ADMIN & USER)
  const [handoffOpen, setHandoffOpen] = useState(false);
  const [handoffForm, setHandoffForm] = useState<HandoffFormState>(() =>
    createDefaultHandoffForm(),
  );
  const [generatingBrief, setGeneratingBrief] = useState(false);
  const [activeBrief, setActiveBrief] = useState<ShiftHandoffBriefDto | null>(
    null,
  );
  const [briefView, setBriefView] = useState<'structured' | 'markdown'>(
    'structured',
  );
  const [historyBriefs, setHistoryBriefs] = useState<ShiftHandoffBriefDto[]>(
    [],
  );
  const [historyTotal, setHistoryTotal] = useState(0);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState<unknown>(null);
  const [copiedMd, setCopiedMd] = useState(false);
  const [copiedSha, setCopiedSha] = useState(false);

  // Race guards & AbortControllers
  const shiftsGuard = useRaceGuard();
  const coverageGuard = useRaceGuard();
  const historyGuard = useRaceGuard();
  const generateGuard = useRaceGuard();
  const shiftsAbortRef = useRef<AbortController | null>(null);
  const coverageAbortRef = useRef<AbortController | null>(null);
  const historyAbortRef = useRef<AbortController | null>(null);
  const employeesAbortRef = useRef<AbortController | null>(null);
  const copyMdTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const copyShaTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cellButtonRefs = useRef<Record<string, HTMLButtonElement | null>>({});

  useEffect(() => {
    return () => {
      shiftsAbortRef.current?.abort();
      coverageAbortRef.current?.abort();
      historyAbortRef.current?.abort();
      employeesAbortRef.current?.abort();
      if (copyMdTimerRef.current) clearTimeout(copyMdTimerRef.current);
      if (copyShaTimerRef.current) clearTimeout(copyShaTimerRef.current);
    };
  }, []);

  // Load digital employees (fail-open)
  useEffect(() => {
    employeesAbortRef.current?.abort();
    const controller = new AbortController();
    employeesAbortRef.current = controller;
    let active = true;

    void employeesApi
      .list({ page: 1, pageSize: 100 }, controller.signal)
      .then((res) => {
        if (!active) return;
        const items = Array.isArray(res?.items) ? res.items : [];
        setEmployeeCatalog(
          items.map((emp) => {
            const rec = emp as unknown as Record<string, unknown>;
            const roleTitle =
              typeof rec.role === 'string' && rec.role.trim()
                ? rec.role.trim()
                : typeof rec.position === 'string' && rec.position.trim()
                  ? rec.position.trim()
                  : typeof rec.roleTitle === 'string' && rec.roleTitle.trim()
                    ? rec.roleTitle.trim()
                    : undefined;
            return {
              id: emp.id,
              name: emp.name || emp.id,
              roleTitle,
              status: emp.status,
            };
          }),
        );
      })
      .catch(() => {
        // Fail-open: shift table and manual IDs still remain usable
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, []);

  // Load shift rosters
  const loadShifts = useCallback(async () => {
    shiftsAbortRef.current?.abort();
    const controller = new AbortController();
    shiftsAbortRef.current = controller;
    const token = shiftsGuard.next();
    setShiftsLoading(true);
    setShiftsError(null);

    try {
      const res = await shiftRosterApi.listShifts(
        { limit: 200 },
        controller.signal,
      );
      if (!shiftsGuard.isLatest(token)) return;
      const items = Array.isArray(res?.items) ? res.items : [];
      setShifts(items);
      setShiftsTotal(typeof res?.total === 'number' ? res.total : items.length);
    } catch (err) {
      if (isCanceledRequest(err) || !shiftsGuard.isLatest(token)) return;
      setShiftsError(err);
    } finally {
      if (shiftsGuard.isLatest(token)) {
        setShiftsLoading(false);
      }
    }
  }, [shiftsGuard]);

  // Load 7x24 coverage radar
  const loadCoverage = useCallback(
    async (tz: string, roleSlot?: ShiftRoleSlot) => {
      coverageAbortRef.current?.abort();
      const controller = new AbortController();
      coverageAbortRef.current = controller;
      const token = coverageGuard.next();
      setCoverageLoading(true);
      setCoverageError(null);

      try {
        const res = await shiftRosterApi.getCoverage(
          {
            timezone: tz,
            roleSlot,
          },
          controller.signal,
        );
        if (!coverageGuard.isLatest(token)) return;
        setCoverage(res);
        setSelectedCellCoord((prev) => {
          if (prev) return prev;
          const cells = Array.isArray(res?.cells) ? res.cells : [];
          const firstGap = cells.find((c) => c?.status === 'uncovered');
          if (firstGap) {
            return { dayOfWeek: firstGap.dayOfWeek, hour: firstGap.hour };
          }
          const firstOverlap = cells.find((c) => c?.status === 'overlap');
          if (firstOverlap) {
            return {
              dayOfWeek: firstOverlap.dayOfWeek,
              hour: firstOverlap.hour,
            };
          }
          return { dayOfWeek: 1, hour: 9 };
        });
      } catch (err) {
        if (isCanceledRequest(err) || !coverageGuard.isLatest(token)) return;
        setCoverageError(err);
      } finally {
        if (coverageGuard.isLatest(token)) {
          setCoverageLoading(false);
        }
      }
    },
    [coverageGuard],
  );

  // Load recent saved handoff briefings
  const loadHandoffHistory = useCallback(async () => {
    historyAbortRef.current?.abort();
    const controller = new AbortController();
    historyAbortRef.current = controller;
    const token = historyGuard.next();
    setHistoryLoading(true);
    setHistoryError(null);

    try {
      const res = await shiftRosterApi.listHandoffBriefs(
        { limit: 20 },
        controller.signal,
      );
      if (!historyGuard.isLatest(token)) return;
      const items = Array.isArray(res?.items) ? res.items : [];
      setHistoryBriefs(items);
      setHistoryTotal(
        typeof res?.total === 'number' ? res.total : items.length,
      );
    } catch (err) {
      if (isCanceledRequest(err) || !historyGuard.isLatest(token)) return;
      setHistoryError(err);
    } finally {
      if (historyGuard.isLatest(token)) {
        setHistoryLoading(false);
      }
    }
  }, [historyGuard]);

  useEffect(() => {
    void loadShifts();
    void loadHandoffHistory();
  }, [loadShifts, loadHandoffHistory]);

  useEffect(() => {
    void loadCoverage(coverageTimezone, coverageRoleFilter);
  }, [loadCoverage, coverageTimezone, coverageRoleFilter]);

  const handleRefreshAll = useCallback(() => {
    void loadShifts();
    void loadCoverage(coverageTimezone, coverageRoleFilter);
    void loadHandoffHistory();
  }, [
    loadShifts,
    loadCoverage,
    coverageTimezone,
    coverageRoleFilter,
    loadHandoffHistory,
  ]);

  // Derived employee name lookup & options
  const employeeNameMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const emp of employeeCatalog) {
      map.set(emp.id, emp.name);
    }
    for (const shift of shifts) {
      if (shift.employeeName && !map.has(shift.employeeId)) {
        map.set(shift.employeeId, shift.employeeName);
      }
    }
    return map;
  }, [employeeCatalog, shifts]);

  const employeeSelectOptions = useMemo(() => {
    const seen = new Set<string>();
    const options: Array<{ value: string; label: string }> = [];
    for (const emp of employeeCatalog) {
      seen.add(emp.id);
      options.push({
        value: emp.id,
        label: emp.roleTitle ? `${emp.name} (${emp.roleTitle})` : emp.name,
      });
    }
    for (const shift of shifts) {
      if (!seen.has(shift.employeeId)) {
        seen.add(shift.employeeId);
        options.push({
          value: shift.employeeId,
          label: shift.employeeName || shift.employeeId,
        });
      }
    }
    return options;
  }, [employeeCatalog, shifts]);

  const timezoneSelectOptions = useMemo(() => {
    const set = new Set<string>(COMMON_TIMEZONES);
    if (coverageTimezone) set.add(coverageTimezone);
    if (shiftForm.timezone) set.add(shiftForm.timezone);
    return Array.from(set).map((tz) => ({ value: tz, label: tz }));
  }, [coverageTimezone, shiftForm.timezone]);

  // Active inspected cell (hovered takes live preview priority, falls back to pinned selection)
  const inspectedCoord = hoveredCellCoord ?? selectedCellCoord;
  const inspectedCell = useMemo<ShiftCoverageCellDto | null>(() => {
    if (!coverage || !inspectedCoord) return null;
    return (
      getCoverageCellByDayHour(
        coverage.cells,
        inspectedCoord.dayOfWeek,
        inspectedCoord.hour,
      ) ?? null
    );
  }, [coverage, inspectedCoord]);

  // Keyboard arrow navigation across the 7x24 coverage grid
  const handleCellKeyDown = useCallback(
    (
      e: KeyboardEvent<HTMLButtonElement>,
      dayRowIdx: number,
      hour: number,
    ) => {
      let nextRowIdx = dayRowIdx;
      let nextHour = hour;
      switch (e.key) {
        case 'ArrowRight':
          nextHour = (hour + 1) % 24;
          break;
        case 'ArrowLeft':
          nextHour = (hour + 23) % 24;
          break;
        case 'ArrowDown':
          nextRowIdx = (dayRowIdx + 1) % GRID_DAY_ORDER.length;
          break;
        case 'ArrowUp':
          nextRowIdx =
            (dayRowIdx + GRID_DAY_ORDER.length - 1) % GRID_DAY_ORDER.length;
          break;
        case 'Home':
          nextHour = 0;
          break;
        case 'End':
          nextHour = 23;
          break;
        default:
          return;
      }
      e.preventDefault();
      cellButtonRefs.current[`${GRID_DAY_ORDER[nextRowIdx]}-${nextHour}`]?.focus();
    },
    [],
  );

  // Filtered shift table rows
  const filteredShifts = useMemo(() => {
    const q = (tableSearch ?? '').trim().toLowerCase();
    return shifts.filter((item) => {
      if (tableRoleFilter && item.roleSlot !== tableRoleFilter) return false;
      if (tableEnabledFilter === 'enabled' && !item.enabled) return false;
      if (tableEnabledFilter === 'disabled' && item.enabled) return false;
      if (!q) return true;
      const empName =
        item.employeeName || employeeNameMap.get(item.employeeId) || '';
      return (
        (typeof item.name === 'string' ? item.name : '').toLowerCase().includes(q) ||
        empName.toLowerCase().includes(q) ||
        (typeof item.employeeId === 'string' ? item.employeeId : '').toLowerCase().includes(q) ||
        (typeof item.timezone === 'string' ? item.timezone : '').toLowerCase().includes(q) ||
        (item.handoffChannel ?? '').toLowerCase().includes(q)
      );
    });
  }, [
    shifts,
    tableRoleFilter,
    tableEnabledFilter,
    tableSearch,
    employeeNameMap,
  ]);

  // ── Shift Modal Handlers (ADMIN) ───────────────────────────────────────────

  const openCreateShiftModal = useCallback(
    (prefill?: Partial<ShiftFormState>) => {
      if (!isAdmin) return;
      setEditingShift(null);
      setShiftForm(
        createDefaultShiftForm({
          timezone: coverageTimezone,
          roleSlot: coverageRoleFilter ?? 'primary_oncall',
          employeeId: employeeSelectOptions[0]?.value,
          ...prefill,
        }),
      );
      setShiftModalOpen(true);
    },
    [isAdmin, coverageTimezone, coverageRoleFilter, employeeSelectOptions],
  );

  // Backfill default employeeId if the create modal opens before employees/shifts finish loading.
  useEffect(() => {
    if (
      shiftModalOpen &&
      !editingShift &&
      !shiftForm.employeeId &&
      employeeSelectOptions.length > 0
    ) {
      setShiftForm((prev) =>
        prev.employeeId
          ? prev
          : { ...prev, employeeId: employeeSelectOptions[0].value },
      );
    }
  }, [shiftModalOpen, editingShift, shiftForm.employeeId, employeeSelectOptions]);

  const openEditShiftModal = useCallback(
    (shift: ShiftRosterDto) => {
      if (!isAdmin) return;
      setEditingShift(shift);
      setShiftForm({
        name: shift.name,
        employeeId: shift.employeeId,
        roleSlot: shift.roleSlot,
        timezone: shift.timezone,
        daysOfWeek: Array.isArray(shift.daysOfWeek) ? [...shift.daysOfWeek] : [],
        startTime: formatMinuteOfDay(shift.startMinute),
        endTime: formatMinuteOfDay(shift.endMinute),
        handoffChannel: shift.handoffChannel ?? '',
        enabled: shift.enabled,
      });
      setShiftModalOpen(true);
    },
    [isAdmin],
  );

  const handleToggleDay = useCallback((day: number) => {
    setShiftForm((prev) => {
      const exists = prev.daysOfWeek.includes(day);
      const nextDays = exists
        ? prev.daysOfWeek.filter((d) => d !== day)
        : [...prev.daysOfWeek, day].sort((a, b) => a - b);
      return { ...prev, daysOfWeek: nextDays };
    });
  }, []);

  const parsedStartMinute = useMemo(
    () => parseTimeInputToMinute(shiftForm.startTime, false),
    [shiftForm.startTime],
  );
  const parsedEndMinute = useMemo(
    () => parseTimeInputToMinute(shiftForm.endTime, true),
    [shiftForm.endTime],
  );
  const formOvernight = useMemo(() => {
    if (parsedStartMinute === null || parsedEndMinute === null) return false;
    return isOvernightShift(parsedStartMinute, parsedEndMinute);
  }, [parsedStartMinute, parsedEndMinute]);

  const formWeeklyHours = useMemo(() => {
    if (parsedStartMinute === null || parsedEndMinute === null) return 0;
    return computeShiftWeeklyHours(
      shiftForm.daysOfWeek,
      parsedStartMinute,
      parsedEndMinute,
    );
  }, [shiftForm.daysOfWeek, parsedStartMinute, parsedEndMinute]);

  const handleSaveShift = useCallback(async () => {
    if (!isAdmin || savingShift) return;
    const trimmedName = shiftForm.name.trim();
    if (!trimmedName) {
      message.warning(
        bi('请输入班次名称。', 'Enter a shift roster name.'),
      );
      return;
    }
    if (!shiftForm.employeeId) {
      message.warning(
        bi('请选择值守数字员工。', 'Select a digital employee for this shift.'),
      );
      return;
    }
    if (shiftForm.daysOfWeek.length === 0) {
      message.warning(
        bi('请至少选择一个值守工作日/星期。', 'Select at least one day of the week.'),
      );
      return;
    }
    if (
      parsedStartMinute === null ||
      parsedEndMinute === null ||
      parsedEndMinute < 1 ||
      parsedEndMinute > 1440
    ) {
      message.warning(
        bi(
          '请输入合法的 24 小时制起止时间（格式 HH:MM，结束时间可填 24:00）。',
          'Enter valid 24-hour times in HH:MM format (end time allows up to 24:00).',
        ),
      );
      return;
    }

    setSavingShift(true);
    try {
      const cleanChannel = shiftForm.handoffChannel.trim();
      if (editingShift) {
        const payload: UpdateShiftRosterPayload = {
          name: trimmedName,
          employeeId: shiftForm.employeeId,
          roleSlot: shiftForm.roleSlot,
          timezone: shiftForm.timezone || 'UTC',
          daysOfWeek: [...shiftForm.daysOfWeek].sort((a, b) => a - b),
          startMinute: parsedStartMinute,
          endMinute: parsedEndMinute,
          enabled: shiftForm.enabled,
          handoffChannel: cleanChannel || null,
        };
        await shiftRosterApi.updateShift(editingShift.id, payload);
        message.success(
          bi('班次排班已更新。', 'Shift roster updated.'),
        );
      } else {
        const payload: CreateShiftRosterPayload = {
          name: trimmedName,
          employeeId: shiftForm.employeeId,
          roleSlot: shiftForm.roleSlot,
          timezone: shiftForm.timezone || 'UTC',
          daysOfWeek: [...shiftForm.daysOfWeek].sort((a, b) => a - b),
          startMinute: parsedStartMinute,
          endMinute: parsedEndMinute,
          enabled: shiftForm.enabled,
          handoffChannel: cleanChannel || null,
        };
        await shiftRosterApi.createShift(payload);
        message.success(
          bi('已新增数字员工值守班次。', 'Shift roster created.'),
        );
      }
      setShiftModalOpen(false);
      setEditingShift(null);
      await Promise.all([
        loadShifts(),
        loadCoverage(coverageTimezone, coverageRoleFilter),
      ]);
    } catch (err) {
      showApiError(err, bi('保存值守班次失败', 'Failed to save shift roster'));
    } finally {
      setSavingShift(false);
    }
  }, [
    isAdmin,
    savingShift,
    shiftForm,
    parsedStartMinute,
    parsedEndMinute,
    editingShift,
    bi,
    loadShifts,
    loadCoverage,
    coverageTimezone,
    coverageRoleFilter,
  ]);

  const handleToggleShiftEnabled = useCallback(
    async (shift: ShiftRosterDto, nextEnabled: boolean) => {
      if (!isAdmin) return;
      setTogglingShiftId(shift.id);
      try {
        const updated = await shiftRosterApi.updateShift(shift.id, {
          enabled: nextEnabled,
        });
        setShifts((prev) =>
          prev.map((row) => (row.id === updated.id ? updated : row)),
        );
        message.success(
          nextEnabled
            ? bi(`已启用班次「${shift.name}」`, `Enabled shift "${shift.name}"`)
            : bi(`已停用班次「${shift.name}」`, `Paused shift "${shift.name}"`),
        );
        void loadCoverage(coverageTimezone, coverageRoleFilter);
      } catch (err) {
        showApiError(
          err,
          bi('切换班次状态失败', 'Failed to update shift status'),
        );
      } finally {
        setTogglingShiftId(null);
      }
    },
    [isAdmin, bi, loadCoverage, coverageTimezone, coverageRoleFilter],
  );

  const handleDeleteShift = useCallback(
    async (shift: ShiftRosterDto) => {
      if (!isAdmin) return;
      setDeletingShiftId(shift.id);
      try {
        await shiftRosterApi.deleteShift(shift.id);
        setShifts((prev) => prev.filter((row) => row.id !== shift.id));
        setShiftsTotal((prev) => Math.max(0, prev - 1));
        message.success(
          bi(`已删除班次「${shift.name}」`, `Deleted shift "${shift.name}"`),
        );
        void loadCoverage(coverageTimezone, coverageRoleFilter);
      } catch (err) {
        showApiError(err, bi('删除班次失败', 'Failed to delete shift roster'));
      } finally {
        setDeletingShiftId(null);
      }
    },
    [isAdmin, bi, loadCoverage, coverageTimezone, coverageRoleFilter],
  );

  // ── Handoff Briefing Drawer Handlers (ADMIN & USER) ────────────────────────

  const openHandoffDrawer = useCallback(
    (prefill?: Partial<HandoffFormState>) => {
      setHandoffForm((prev) => {
        const defaultIncoming =
          prefill?.incomingEmployeeId ??
          prev.incomingEmployeeId ??
          employeeSelectOptions.find(
            (opt) => opt.value !== prefill?.outgoingEmployeeId,
          )?.value ??
          employeeSelectOptions[0]?.value;
        return {
          ...prev,
          ...prefill,
          incomingEmployeeId: defaultIncoming,
        };
      });
      setHandoffOpen(true);
      void loadHandoffHistory();
    },
    [employeeSelectOptions, loadHandoffHistory],
  );

  // Backfill default incoming employee if the handoff drawer opens before employees/shifts finish loading.
  useEffect(() => {
    if (
      handoffOpen &&
      !handoffForm.incomingEmployeeId &&
      employeeSelectOptions.length > 0
    ) {
      const fallbackIncoming =
        employeeSelectOptions.find(
          (opt) => opt.value !== handoffForm.outgoingEmployeeId,
        )?.value ?? employeeSelectOptions[0]?.value;
      if (fallbackIncoming) {
        setHandoffForm((prev) =>
          prev.incomingEmployeeId
            ? prev
            : { ...prev, incomingEmployeeId: fallbackIncoming },
        );
      }
    }
  }, [
    handoffOpen,
    handoffForm.incomingEmployeeId,
    handoffForm.outgoingEmployeeId,
    employeeSelectOptions,
  ]);

  const handleGenerateHandoffBrief = useCallback(async () => {
    if (generatingBrief) return;
    if (!handoffForm.incomingEmployeeId) {
      message.warning(
        bi(
          '请选择接班数字员工。',
          'Select an incoming digital employee before generating.',
        ),
      );
      return;
    }

    const token = generateGuard.next();
    setGeneratingBrief(true);
    try {
      const res = await shiftRosterApi.generateHandoffBrief({
        outgoingEmployeeId: handoffForm.outgoingEmployeeId ?? null,
        incomingEmployeeId: handoffForm.incomingEmployeeId,
        windowHours: handoffForm.windowHours,
        roleSlot: handoffForm.roleSlot,
        outgoingNote: handoffForm.outgoingNote.trim() || null,
        persist: handoffForm.persist,
      });
      if (!generateGuard.isLatest(token)) return;
      setActiveBrief(res);
      setBriefView('structured');
      if (res.persisted) {
        setHistoryBriefs((prev) => [
          res,
          ...prev.filter((item) => item.id !== res.id),
        ]);
        setHistoryTotal((prev) => prev + 1);
      }
      message.success(
        bi(
          '交接简报已生成并通过 SHA-256 校验封装。',
          'Handoff briefing generated with SHA-256 verification.',
        ),
      );
    } catch (err) {
      if (!generateGuard.isLatest(token)) return;
      showApiError(
        err,
        bi('生成交接简报失败', 'Failed to generate handoff briefing'),
      );
    } finally {
      if (generateGuard.isLatest(token)) {
        setGeneratingBrief(false);
      }
    }
  }, [generatingBrief, handoffForm, generateGuard, bi]);

  const handleCopyBriefMarkdown = useCallback(async () => {
    if (!activeBrief?.summaryMarkdown) return;
    const ok = await copyText(activeBrief.summaryMarkdown);
    if (ok) {
      setCopiedMd(true);
      if (copyMdTimerRef.current) clearTimeout(copyMdTimerRef.current);
      copyMdTimerRef.current = setTimeout(() => setCopiedMd(false), 1800);
      message.success(
        bi('已复制交接简报 Markdown 到剪贴板', 'Handoff Markdown copied to clipboard'),
      );
    } else {
      message.error(
        bi(
          '剪贴板写入失败，请手动选中原文复制',
          'Failed to copy to clipboard. Select and copy manually.',
        ),
      );
    }
  }, [activeBrief, bi]);

  const handleCopyBriefSha = useCallback(async () => {
    if (!activeBrief?.contentSha256) return;
    const ok = await copyText(activeBrief.contentSha256);
    if (ok) {
      setCopiedSha(true);
      if (copyShaTimerRef.current) clearTimeout(copyShaTimerRef.current);
      copyShaTimerRef.current = setTimeout(() => setCopiedSha(false), 1800);
      message.success(
        bi('已复制 SHA-256 校验和', 'SHA-256 digest copied'),
      );
    } else {
      message.error(
        bi('复制 SHA-256 失败', 'Failed to copy SHA-256 digest'),
      );
    }
  }, [activeBrief, bi]);

  const handleDownloadBriefMarkdown = useCallback(() => {
    if (!activeBrief?.summaryMarkdown) return;
    const incomingSlug = sanitizeDownloadFilename(
      activeBrief.incomingEmployeeName || activeBrief.incomingEmployeeId,
      'incoming',
    );
    const shortSha = activeBrief.contentSha256.slice(0, 10);
    const filename = shortSha
      ? `shift-handoff-${incomingSlug}-${shortSha}.md`
      : `shift-handoff-${incomingSlug}.md`;
    triggerMarkdownDownload(filename, activeBrief.summaryMarkdown);
    message.success(
      bi(`已开始下载 ${filename}`, `Downloading ${filename}`),
    );
  }, [activeBrief, bi]);

  // ── Table Column Definitions ───────────────────────────────────────────────

  const columns = useMemo<ColumnsType<ShiftRosterDto>>(
    () => [
      {
        title: bi('班次名称', 'Shift Name'),
        dataIndex: 'name',
        key: 'name',
        render: (name: string, record) => (
          <Space orientation="vertical" size={2}>
            <Text strong>{name}</Text>
            <Tag color={record.enabled ? 'success' : 'default'}>
              {record.enabled ? bi('生效中', 'Active') : bi('已暂停', 'Paused')}
            </Tag>
          </Space>
        ),
      },
      {
        title: bi('值守数字员工', 'Digital Employee'),
        dataIndex: 'employeeId',
        key: 'employee',
        render: (employeeId: string, record) => (
          <Space size={6}>
            <RobotOutlined />
            <span>
              {record.employeeName ||
                employeeNameMap.get(employeeId) ||
                employeeId}
            </span>
          </Space>
        ),
      },
      {
        title: bi('值守岗位槽位', 'Role Slot'),
        dataIndex: 'roleSlot',
        key: 'roleSlot',
        render: (slot: ShiftRoleSlot) => (
          <Tag color={roleSlotTagColor(slot)}>{roleSlotLabel(slot, bi)}</Tag>
        ),
      },
      {
        title: bi('值守周期', 'Days'),
        dataIndex: 'daysOfWeek',
        key: 'days',
        render: (days: number[]) => (
          <span>{formatDaysSummary(days, bi)}</span>
        ),
      },
      {
        title: bi('值守时段', 'Shift Window'),
        key: 'window',
        render: (_: unknown, record) => {
          const overnight = isOvernightShift(
            record.startMinute,
            record.endMinute,
          );
          const weeklyHours = computeShiftWeeklyHours(
            record.daysOfWeek,
            record.startMinute,
            record.endMinute,
          );
          return (
            <Space orientation="vertical" size={2}>
              <Space size={6} wrap>
                <span className="acf-sr-mono-pill">
                  <ClockCircleOutlined />
                  {`${formatMinuteOfDay(record.startMinute)} - ${formatMinuteOfDay(record.endMinute)}`}
                </span>
                {overnight && (
                  <span
                    className="acf-sr-overnight-pill"
                    data-testid={`overnight-badge-${record.id}`}
                  >
                    {bi('跨日 +1d', 'Overnight +1d')}
                  </span>
                )}
              </Space>
              <Text type="secondary" style={{ fontSize: 12 }}>
                {bi(`约 ${weeklyHours} 小时/周`, `~${weeklyHours}h / week`)}
              </Text>
            </Space>
          );
        },
      },
      {
        title: bi('时区', 'Timezone'),
        dataIndex: 'timezone',
        key: 'timezone',
        render: (tz: string) => <span className="acf-sr-mono-pill">{tz}</span>,
      },
      {
        title: bi('交接通道', 'Handoff Channel'),
        dataIndex: 'handoffChannel',
        key: 'handoffChannel',
        render: (channel: string | null) =>
          channel ? (
            <span className="acf-sr-mono-pill">{channel}</span>
          ) : (
            <Text type="secondary">—</Text>
          ),
      },
      {
        title: bi('更新时间', 'Updated'),
        dataIndex: 'updatedAt',
        key: 'updatedAt',
        render: (ts: string) => formatShortTime(ts),
      },
      {
        title: bi('操作', 'Actions'),
        key: 'actions',
        fixed: isMobile ? undefined : 'right',
        render: (_: unknown, record) => (
          <Space size={6} wrap>
            <Tooltip
              title={bi(
                '以该数字员工为交班方发起交接简报',
                'Start handoff briefing with this employee as outgoing',
              )}
            >
              <Button
                size="small"
                icon={<SwapOutlined />}
                onClick={() =>
                  openHandoffDrawer({
                    outgoingEmployeeId: record.employeeId,
                    roleSlot: record.roleSlot,
                  })
                }
                data-testid={`shift-handoff-btn-${record.id}`}
              >
                {bi('交接', 'Handoff')}
              </Button>
            </Tooltip>
            {isAdmin && (
              <>
                <Tooltip
                  title={
                    record.enabled
                      ? bi('暂停该班次', 'Pause shift')
                      : bi('启用该班次', 'Enable shift')
                  }
                >
                  <Switch
                    size="small"
                    checked={record.enabled}
                    loading={togglingShiftId === record.id}
                    onChange={(checked) =>
                      void handleToggleShiftEnabled(record, checked)
                    }
                    aria-label={bi(
                      `切换班次 ${record.name} 启用状态`,
                      `Toggle enabled status for shift ${record.name}`,
                    )}
                  />
                </Tooltip>
                <Button
                  size="small"
                  icon={<EditOutlined />}
                  onClick={() => openEditShiftModal(record)}
                  data-testid={`edit-shift-btn-${record.id}`}
                >
                  {bi('编辑', 'Edit')}
                </Button>
                <Button
                  size="small"
                  danger
                  icon={<DeleteOutlined />}
                  loading={deletingShiftId === record.id}
                  data-testid={`delete-shift-btn-${record.id}`}
                  onClick={(event) => {
                    void dangerPopconfirm({
                      title: bi('确认删除该值守班次？', 'Delete this shift roster?'),
                      description: bi(
                        '删除后将立即从 7×24 覆盖率雷达中移除该班次。',
                        'This shift will be removed from the 7x24 coverage radar immediately.',
                      ),
                      okText: bi('删除', 'Delete'),
                      cancelText: bi('取消', 'Cancel'),
                      event,
                    }).then((confirmed) => {
                      if (confirmed) void handleDeleteShift(record);
                    });
                  }}
                >
                  {bi('删除', 'Delete')}
                </Button>
              </>
            )}
          </Space>
        ),
      },
    ],
    [
      bi,
      employeeNameMap,
      isAdmin,
      isMobile,
      togglingShiftId,
      deletingShiftId,
      openHandoffDrawer,
      handleToggleShiftEnabled,
      openEditShiftModal,
      handleDeleteShift,
    ],
  );

  // Derived KPI classes & guarded coverage arrays
  const coveragePct = coverage?.coveragePct ?? 0;
  const coveredHours = coverage?.coveredHours ?? 0;
  const totalHours = coverage?.totalHours ?? 168;
  const targetTimezone = coverage?.targetTimezone || coverageTimezone || 'UTC';
  const uncoveredHours = coverage?.uncoveredHours ?? 0;
  const overlapHours = coverage?.overlapHours ?? 0;
  const activeShiftCount = coverage?.activeShiftCount ?? 0;
  const coverageCells = Array.isArray(coverage?.cells) ? coverage.cells : [];
  const gapRanges = Array.isArray(coverage?.gapRanges) ? coverage.gapRanges : [];
  const overlapRanges = Array.isArray(coverage?.overlapRanges)
    ? coverage.overlapRanges
    : [];
  const employeeLoads = Array.isArray(coverage?.employeeLoads)
    ? coverage.employeeLoads
    : [];
  const overloadedCount = Array.isArray(coverage?.overloadedEmployeeIds)
    ? coverage.overloadedEmployeeIds.length
    : 0;

  const coverageValueColor =
    coveragePct >= 95
      ? 'var(--acf-color-success-text)'
      : coveragePct >= 70
        ? 'var(--acf-color-warning-text)'
        : 'var(--acf-color-danger-text)';

  return (
    <PageCanvas testId="shift-roster-page">
      <div className="acf-sr-page">
        <PageHeader
          title={t('shiftRoster.title')}
          description={t('shiftRoster.description')}
          extra={
            <Space wrap>
              <Button
                icon={<ReloadOutlined />}
                onClick={handleRefreshAll}
                loading={coverageLoading || shiftsLoading}
                data-testid="refresh-shift-roster-btn"
              >
                {bi('刷新', 'Refresh')}
              </Button>
              <Button
                icon={<FileMarkdownOutlined />}
                onClick={() => openHandoffDrawer()}
                data-testid="open-handoff-drawer-btn"
              >
                {t('shiftRoster.handoff')}
              </Button>
              {isAdmin && (
                <Button
                  type="primary"
                  icon={<PlusOutlined />}
                  onClick={() => openCreateShiftModal()}
                  data-testid="create-shift-btn"
                >
                  {t('shiftRoster.newShift')}
                </Button>
              )}
            </Space>
          }
        />

        {/* ── KPI Strip (Unified MetricTile rhythm) ── */}
        <Row className="acf-sr-summary" gutter={[8, 8]} data-testid="shift-roster-kpi-strip">
          <Col span={12} md={6}>
            <MetricTile
              testId="kpi-coverage-pct"
              label={bi('7×24 覆盖率', '7x24 Coverage')}
              icon={<ScheduleOutlined />}
              value={coverage ? `${coveragePct.toFixed(1)}%` : '—'}
              valueColor={coverage ? coverageValueColor : undefined}
              hint={
                coverage
                  ? t('shiftRoster.coverage', { hours: coveredHours, total: totalHours })
                  : coverageError ? t('shiftRoster.unavailable') : t('shiftRoster.loading')
              }
            />
          </Col>

          <Col span={12} md={6}>
            <MetricTile
              testId="kpi-uncovered-hours"
              label={t('shiftRoster.uncovered')}
              icon={<AlertOutlined />}
              value={coverage ? `${uncoveredHours}h` : '—'}
              valueColor={
                coverage
                  ? uncoveredHours > 0
                    ? 'var(--acf-color-danger-text)'
                    : 'var(--acf-color-success-text)'
                  : undefined
              }
              hint={
                coverage
                  ? t('shiftRoster.gaps', { gaps: gapRanges.length })
                  : '—'
              }
            />
          </Col>

          <Col span={12} md={6}>
            <MetricTile
              testId="kpi-overlap-hours"
              label={t('shiftRoster.overlapping')}
              icon={<WarningOutlined />}
              value={coverage ? `${overlapHours}h` : '—'}
              valueColor={
                coverage && overlapHours > 0
                  ? 'var(--acf-color-warning-text)'
                  : undefined
              }
              hint={
                coverage
                  ? t('shiftRoster.overlaps', { overlaps: overlapRanges.length })
                  : '—'
              }
            />
          </Col>

          <Col span={12} md={6}>
            <MetricTile
              testId="kpi-weekly-load"
              label={t('shiftRoster.load')}
              icon={<RobotOutlined />}
              value={
                coverage
                  ? `${activeShiftCount} / ${employeeLoads.length}`
                  : '—'
              }
              valueColor={
                overloadedCount > 0 ? 'var(--acf-color-warning-text)' : undefined
              }
              hint={
                employeeLoads.length === 0
                  ? t('shiftRoster.emptyLoad')
                  : t('shiftRoster.overloaded', { staff: overloadedCount, hours: SHIFT_OVERLOAD_WEEKLY_HOURS })
              }
            />
          </Col>
        </Row>

        {/* ── 7x24 Interactive Coverage Grid ── */}
        <SectionBlock
          title={t('shiftRoster.weekly')}
          description={t('shiftRoster.inspect')}
          testId="coverage-radar-section"
          extra={
            coverage ? (
              <span className="acf-sr-mono-pill">
                {t('shiftRoster.weekStart', { time: formatShortTime(coverage.referenceWeekStartIso) })}
              </span>
            ) : null
          }
        >
          <div className="acf-sr-radar-controls">
            <div className="acf-sr-control-group">
              <Select
                showSearch
                value={coverageTimezone}
                onChange={(val) => setCoverageTimezone(val)}
                options={timezoneSelectOptions}
                className="acf-sr-zone-filter"
                aria-label={bi('覆盖率目标时区', 'Coverage target timezone')}
                data-testid="coverage-timezone-select"
              />
              <Select
                allowClear
                placeholder={t('shiftRoster.allRoles')}
                value={coverageRoleFilter}
                onChange={(val) =>
                  setCoverageRoleFilter(val as ShiftRoleSlot | undefined)
                }
                options={SHIFT_ROLE_SLOTS.map((slot) => ({
                  value: slot,
                  label: roleSlotLabel(slot, bi),
                }))}
                className="acf-sr-role-filter"
                aria-label={bi('按岗位槽位筛选', 'Filter coverage by role slot')}
                data-testid="coverage-role-filter"
              />
            </div>

            <div className="acf-sr-legend" aria-label={bi('覆盖图例', 'Coverage legend')}>
              <span className="acf-sr-legend-item">
                <span className="acf-sr-legend-swatch acf-sr-legend-swatch--covered" />
                {t('shiftRoster.legend.covered')}
              </span>
              <span className="acf-sr-legend-item">
                <span className="acf-sr-legend-swatch acf-sr-legend-swatch--overlap" />
                {t('shiftRoster.legend.overlap')}
              </span>
              <span className="acf-sr-legend-item">
                <span className="acf-sr-legend-swatch acf-sr-legend-swatch--uncovered" />
                {t('shiftRoster.legend.gap')}
              </span>
            </div>
          </div>

          {coverageError ? (
            <StateError
              error={coverageError}
              onRetry={() =>
                void loadCoverage(coverageTimezone, coverageRoleFilter)
              }
            />
          ) : coverageLoading && !coverage ? (
            <Skeleton active paragraph={{ rows: 7 }} />
          ) : coverage ? (
            <>
              <div className="acf-sr-radar-body">
                <div className="acf-sr-grid-scroll">
                  <div
                    className="acf-sr-grid"
                    role="grid"
                    aria-label={bi(
                      `7×24 覆盖率网格 (${targetTimezone})`,
                      `7x24 coverage grid (${targetTimezone})`,
                    )}
                    data-testid="coverage-grid"
                  >
                    <div className="acf-sr-grid-corner" role="columnheader">
                      {bi('星期/时', 'Day/Hr')}
                    </div>
                    {HOURS_OF_DAY.map((hour) => (
                      <div
                        key={hour}
                        className="acf-sr-hour-head"
                        role="columnheader"
                      >
                        {String(hour).padStart(2, '0')}
                      </div>
                    ))}

                    {GRID_DAY_ORDER.map((dayOfWeek, dayRowIdx) => (
                      <div key={dayOfWeek} style={{ display: 'contents' }} role="row">
                        <div className="acf-sr-day-label" role="rowheader">
                          <span>{dayOfWeekShortLabel(dayOfWeek, bi)}</span>
                        </div>
                        {HOURS_OF_DAY.map((hour) => {
                          const cell = getCoverageCellByDayHour(
                            coverageCells,
                            dayOfWeek,
                            hour,
                          );
                          const status = cell?.status ?? 'uncovered';
                          const shiftCount = cell?.shiftCount ?? 0;
                          const isSelected =
                            selectedCellCoord?.dayOfWeek === dayOfWeek &&
                            selectedCellCoord?.hour === hour;
                          const empNames = (cell?.shifts ?? [])
                            .map(
                              (s) =>
                                s.employeeName ||
                                employeeNameMap.get(s.employeeId) ||
                                s.employeeId,
                            )
                            .join(', ');
                          const ariaText = `${dayOfWeekFullLabel(dayOfWeek, bi)} ${formatHourLabel(hour)} ${targetTimezone}: ${coverageStatusLabel(status, bi)} (${shiftCount})${empNames ? ` - ${empNames}` : ''}`;

                          return (
                            <button
                              key={`${dayOfWeek}-${hour}`}
                              ref={(el) => {
                                cellButtonRefs.current[`${dayOfWeek}-${hour}`] =
                                  el;
                              }}
                              type="button"
                              role="gridcell"
                              className={`acf-sr-cell acf-sr-cell--${status}${isSelected ? ' acf-sr-cell--selected' : ''}`}
                              data-testid={`coverage-cell-${dayOfWeek}-${hour}`}
                              data-status={status}
                              aria-label={ariaText}
                              aria-selected={isSelected}
                              tabIndex={isSelected ? 0 : -1}
                              onMouseMove={() =>
                                (hoveredCellCoord?.dayOfWeek !== dayOfWeek || hoveredCellCoord.hour !== hour) &&
                                setHoveredCellCoord({ dayOfWeek, hour })
                              }
                              onMouseLeave={() => setHoveredCellCoord(null)}
                              onFocus={() => {
                                setHoveredCellCoord(null);
                                setSelectedCellCoord({ dayOfWeek, hour });
                              }}
                              onClick={() => {
                                setSelectedCellCoord({ dayOfWeek, hour });
                                setHoveredCellCoord(null);
                              }}
                              onKeyDown={(e) =>
                                handleCellKeyDown(e, dayRowIdx, hour)
                              }
                            >
                              {shiftCount > 0 ? shiftCount : ''}
                            </button>
                          );
                        })}
                      </div>
                    ))}
                  </div>
                </div>

                {/* ── Active Cell Detail Inspector ── */}
                <aside
                  className="acf-sr-inspector"
                  aria-live="polite"
                  data-testid="coverage-cell-inspector"
                >
                  {inspectedCell ? (
                    <>
                      <div className="acf-sr-inspector-head">
                        <div>
                          <div className="acf-sr-inspector-title">
                            {`${dayOfWeekFullLabel(inspectedCell.dayOfWeek, bi)} ${formatHourLabel(inspectedCell.hour)} - ${formatHourLabel((inspectedCell.hour + 1) % 24)}`}
                          </div>
                          <div className="acf-sr-inspector-sub">
                            {`${targetTimezone} · #${inspectedCell.slotIndex}`}
                          </div>
                        </div>
                        <Tag
                          color={
                            inspectedCell.status === 'covered'
                              ? 'success'
                              : inspectedCell.status === 'overlap'
                                ? 'warning'
                                : 'error'
                          }
                          data-testid="inspector-status-tag"
                        >
                          {coverageStatusLabel(inspectedCell.status, bi)}
                        </Tag>
                      </div>

                      {Array.isArray(inspectedCell.shifts) && inspectedCell.shifts.length > 0 ? (
                        <div className="acf-sr-inspector-shifts">
                          {inspectedCell.shifts.map((s) => (
                            <div
                              key={s.shiftId}
                              className="acf-sr-inspector-shift-item"
                            >
                              <div className="acf-sr-inspector-shift-top">
                                <span className="acf-sr-inspector-shift-name">
                                  {s.shiftName}
                                </span>
                                <Tag color={roleSlotTagColor(s.roleSlot)}>
                                  {roleSlotLabel(s.roleSlot, bi)}
                                </Tag>
                              </div>
                              <div className="acf-sr-inspector-shift-emp">
                                <RobotOutlined />{' '}
                                {s.employeeName ||
                                  employeeNameMap.get(s.employeeId) ||
                                  s.employeeId}
                              </div>
                            </div>
                          ))}
                          <Button
                            size="small"
                            icon={<SwapOutlined />}
                            onClick={() =>
                              openHandoffDrawer({
                                outgoingEmployeeId:
                                  inspectedCell.shifts[0]?.employeeId,
                                roleSlot: inspectedCell.shifts[0]?.roleSlot,
                              })
                            }
                            data-testid="inspector-handoff-btn"
                          >
                            {bi(
                              '基于该时段发起交接简报',
                              'Generate Handoff from This Slot',
                            )}
                          </Button>
                        </div>
                      ) : (
                        <Space orientation="vertical" size={8}>
                          <Text type="secondary" style={{ fontSize: 12 }}>
                            {bi(
                              '该小时无数字员工在岗值守，存在响应真空风险。',
                              'No digital employee is scheduled during this hour.',
                            )}
                          </Text>
                          {isAdmin && (
                            <Button
                              size="small"
                              type="primary"
                              icon={<PlusOutlined />}
                              onClick={() => {
                                const startMin = inspectedCell.hour * 60;
                                const endMin =
                                  inspectedCell.hour + 8 <= 24
                                    ? (inspectedCell.hour + 8) * 60
                                    : ((inspectedCell.hour + 8) % 24) * 60;
                                openCreateShiftModal({
                                  daysOfWeek: [inspectedCell.dayOfWeek],
                                  startTime: formatMinuteOfDay(startMin),
                                  endTime: formatMinuteOfDay(endMin),
                                  timezone: targetTimezone,
                                  roleSlot:
                                    coverageRoleFilter ?? 'primary_oncall',
                                });
                              }}
                              data-testid="inspector-fill-gap-btn"
                            >
                              {bi('新建班次填补该盲区', 'Create Shift to Fill Gap')}
                            </Button>
                          )}
                        </Space>
                      )}
                    </>
                  ) : (
                    <Text type="secondary">
                      {bi(
                        '悬停或点击左侧任意小时格查看详情。',
                        'Hover or click any hour cell to inspect shift coverage.',
                      )}
                    </Text>
                  )}
                </aside>
              </div>

              {(gapRanges.length > 0 || overlapRanges.length > 0) && (
                <div className="acf-sr-ranges-strip">
                  {gapRanges.length > 0 && (
                    <div className="acf-sr-range-row">
                      <span className="acf-sr-range-label">
                        {bi('覆盖盲区窗口', 'Gap Windows')}
                      </span>
                      {gapRanges.slice(0, 6).map((range) => (
                        <Tag
                          key={`gap-${range.startSlot}-${range.endSlot}`}
                          color="error"
                          style={{ cursor: 'pointer' }}
                          onClick={() =>
                            setSelectedCellCoord({
                              dayOfWeek: range.startDayOfWeek,
                              hour: range.startHour,
                            })
                          }
                        >
                          {formatSlotRange(range, bi)}
                        </Tag>
                      ))}
                    </div>
                  )}
                  {overlapRanges.length > 0 && (
                    <div className="acf-sr-range-row">
                      <span className="acf-sr-range-label">
                        {bi('重叠双排窗口', 'Overlap Windows')}
                      </span>
                      {overlapRanges.slice(0, 6).map((range) => (
                        <Tag
                          key={`overlap-${range.startSlot}-${range.endSlot}`}
                          color="warning"
                          style={{ cursor: 'pointer' }}
                          onClick={() =>
                            setSelectedCellCoord({
                              dayOfWeek: range.startDayOfWeek,
                              hour: range.startHour,
                            })
                          }
                        >
                          {`${formatSlotRange(range, bi)} ×${range.maxConcurrency}`}
                        </Tag>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </>
          ) : (
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={bi('暂无覆盖率数据', 'No coverage data available')}
            />
          )}
        </SectionBlock>

        {/* ── Employee Weekly Load Strip ── */}
        <SectionBlock
          plain
          title={bi(
            `数字员工周值守负载 (${employeeLoads.length})`,
            `Digital Employee Weekly Load (${employeeLoads.length})`,
          )}
          description={bi(
            `统计各数字员工在当前过滤视图下的每周在岗小时数；超过 ${SHIFT_OVERLOAD_WEEKLY_HOURS}h/周 将触发超负荷告警。`,
            `Weekly scheduled on-call hours per digital employee under the current view. Loads above ${SHIFT_OVERLOAD_WEEKLY_HOURS}h/wk trigger an overload warning.`,
          )}
          testId="employee-load-section"
        >
          {employeeLoads.length === 0 ? (
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={bi(
                '当前筛选条件下暂无已排班数字员工。',
                'No digital employees scheduled under the current filter.',
              )}
            />
          ) : (
            <div className="acf-sr-load-grid">
              {employeeLoads.map((load) => {
                const ratio = Math.max(0, Math.min(1, load.hoursPerWeek / 168));
                return (
                  <div
                    key={load.employeeId}
                    className={`acf-sr-load-card${load.overloadWarning ? ' acf-sr-load-card--overload' : ''}`}
                    data-testid={`employee-load-card-${load.employeeId}`}
                  >
                    <div className="acf-sr-load-head">
                      <span className="acf-sr-load-name">
                        {load.employeeName ||
                          employeeNameMap.get(load.employeeId) ||
                          load.employeeId}
                      </span>
                      <span className="acf-sr-load-hours">
                        {`${load.hoursPerWeek}h / 168h`}
                      </span>
                    </div>
                    <div
                      className="acf-sr-load-bar-track"
                      role="progressbar"
                      aria-valuenow={load.hoursPerWeek}
                      aria-valuemin={0}
                      aria-valuemax={168}
                      aria-label={bi(
                        `${load.employeeName || load.employeeId} 周值守 ${load.hoursPerWeek} 小时`,
                        `${load.employeeName || load.employeeId} weekly load ${load.hoursPerWeek} hours`,
                      )}
                    >
                      <div
                        className={`acf-sr-load-bar-fill${load.overloadWarning ? ' acf-sr-load-bar-fill--overload' : ''}`}
                        style={{ transform: `scaleX(${ratio})` }}
                      />
                    </div>
                    <div className="acf-sr-load-meta">
                      <span>
                        {bi(`${load.shiftCount} 个班次`, `${load.shiftCount} shift(s)`)}
                      </span>
                      {load.overloadWarning && (
                        <Tag color="warning">
                          {bi('超负荷预警', 'Overload Warning')}
                        </Tag>
                      )}
                      {load.roleSlots.map((slot) => (
                        <Tag key={slot} color={roleSlotTagColor(slot)}>
                          {roleSlotLabel(slot, bi)}
                        </Tag>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </SectionBlock>

        {/* ── Shift Roster Schedule Table ── */}
        <SectionBlock
          title={bi(
            `值守班次清单 (${shiftsTotal})`,
            `Shift Roster Schedules (${shiftsTotal})`,
          )}
          description={bi(
            '管理各数字员工的值守时段、跨夜班次规则、目标时区与自动交接通道。',
            'Manage digital employee shift windows, overnight wrap schedules, timezones, and automated handoff channels.',
          )}
          testId="shift-table-section"
          extra={
            !isAdmin ? (
              <Tag color="default" data-testid="shift-readonly-badge">
                {bi(
                  '只读视图 · 变更班次需管理员权限',
                  'Read-only · Admin required to modify shifts',
                )}
              </Tag>
            ) : null
          }
        >
          <div className="acf-sr-table-toolbar">
            <Space wrap>
              <Select
                allowClear
                placeholder={bi('按岗位槽位筛选', 'Filter by Role Slot')}
                value={tableRoleFilter}
                onChange={(val) =>
                  setTableRoleFilter(val as ShiftRoleSlot | undefined)
                }
                options={SHIFT_ROLE_SLOTS.map((slot) => ({
                  value: slot,
                  label: roleSlotLabel(slot, bi),
                }))}
                style={{ width: 185 }}
                data-testid="table-role-filter"
              />
              <Segmented
                value={tableEnabledFilter}
                onChange={(val) =>
                  setTableEnabledFilter(val as EnabledFilterValue)
                }
                options={[
                  { label: bi('全部', 'All'), value: 'all' },
                  { label: bi('生效中', 'Active'), value: 'enabled' },
                  { label: bi('已暂停', 'Paused'), value: 'disabled' },
                ]}
              />
              <Input
                allowClear
                prefix={<SearchOutlined />}
                placeholder={bi(
                  '搜索班次、员工、时区或通道...',
                  'Search shift, employee, timezone, or channel...',
                )}
                value={tableSearch}
                onChange={(e) => setTableSearch(e.target.value)}
                style={{ width: 260 }}
                aria-label={bi('搜索值守班次', 'Search shift rosters')}
                data-testid="table-search-input"
              />
            </Space>
            {isAdmin && (
              <Button
                type="primary"
                size="small"
                icon={<PlusOutlined />}
                onClick={() => openCreateShiftModal()}
                data-testid="table-create-shift-btn"
              >
                {bi('新增班次', 'Add Shift')}
              </Button>
            )}
          </div>

          {shiftsError ? (
            <StateError error={shiftsError} onRetry={() => void loadShifts()} />
          ) : (
            <Table<ShiftRosterDto>
              rowKey="id"
              columns={columns}
              dataSource={filteredShifts}
              loading={shiftsLoading}
              size="small"
              pagination={{ pageSize: 10, hideOnSinglePage: true }}
              scroll={{ x: 'max-content' }}
              locale={{
                emptyText: (
                  <Empty
                    image={Empty.PRESENTED_IMAGE_SIMPLE}
                    description={bi(
                      '暂无符合条件的值守班次',
                      'No matching shift rosters found',
                    )}
                  />
                ),
              }}
              data-testid="shift-roster-table"
            />
          )}
        </SectionBlock>
      </div>

      {/* ── Create / Edit Shift Roster Modal (ADMIN-only) ── */}
      {isAdmin && (
        <Modal
          open={shiftModalOpen}
          title={
            editingShift
              ? bi('编辑值守班次', 'Edit Shift Roster')
              : bi('新建数字员工值守班次', 'New Digital Employee Shift Roster')
          }
          width={640}
          onCancel={() => !savingShift && setShiftModalOpen(false)}
          onOk={() => void handleSaveShift()}
          okText={
            editingShift ? bi('保存修改', 'Save Changes') : bi('创建班次', 'Create Shift')
          }
          cancelText={bi('取消', 'Cancel')}
          confirmLoading={savingShift}
          okButtonProps={{
            'data-testid': 'shift-form-submit-btn',
          }}
          destroyOnHidden
        >
          <div className="acf-sr-form-grid" data-testid="shift-form-modal">
            <div className="acf-sr-form-field">
              <label className="acf-sr-form-label" htmlFor="acf-sr-name-input">
                {bi('班次名称', 'Shift Name')} *
              </label>
              <Input
                id="acf-sr-name-input"
                maxLength={120}
                value={shiftForm.name}
                onChange={(e) =>
                  setShiftForm((prev) => ({ ...prev, name: e.target.value }))
                }
                placeholder={bi(
                  '例如：APAC 核心支付夜间主值守',
                  'e.g. APAC Core Payments Night Primary',
                )}
                data-testid="shift-name-input"
              />
            </div>

            <div className="acf-sr-form-row">
              <div className="acf-sr-form-field">
                <span className="acf-sr-form-label">
                  {bi('值守数字员工', 'Digital Employee')} *
                </span>
                <Select
                  showSearch
                  optionFilterProp="label"
                  placeholder={bi('选择数字员工', 'Select digital employee')}
                  value={shiftForm.employeeId}
                  onChange={(val) =>
                    setShiftForm((prev) => ({ ...prev, employeeId: val }))
                  }
                  options={employeeSelectOptions}
                  data-testid="shift-employee-select"
                />
              </div>

              <div className="acf-sr-form-field">
                <span className="acf-sr-form-label">
                  {bi('值守岗位槽位', 'Role Slot')} *
                </span>
                <Select
                  value={shiftForm.roleSlot}
                  onChange={(val) =>
                    setShiftForm((prev) => ({
                      ...prev,
                      roleSlot: val as ShiftRoleSlot,
                    }))
                  }
                  options={SHIFT_ROLE_SLOTS.map((slot) => ({
                    value: slot,
                    label: roleSlotLabel(slot, bi),
                  }))}
                  data-testid="shift-role-select"
                />
              </div>
            </div>

            <div className="acf-sr-form-field">
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                  flexWrap: 'wrap',
                }}
              >
                <span className="acf-sr-form-label">
                  {bi('值守星期', 'Days of Week')} *
                </span>
                <Space size={4}>
                  <Button
                    size="small"
                    type="link"
                    onClick={() =>
                      setShiftForm((prev) => ({
                        ...prev,
                        daysOfWeek: [1, 2, 3, 4, 5],
                      }))
                    }
                  >
                    {bi('工作日', 'Mon-Fri')}
                  </Button>
                  <Button
                    size="small"
                    type="link"
                    onClick={() =>
                      setShiftForm((prev) => ({
                        ...prev,
                        daysOfWeek: [0, 1, 2, 3, 4, 5, 6],
                      }))
                    }
                  >
                    {bi('全周 7 天', 'Every Day')}
                  </Button>
                  <Button
                    size="small"
                    type="link"
                    onClick={() =>
                      setShiftForm((prev) => ({
                        ...prev,
                        daysOfWeek: [0, 6],
                      }))
                    }
                  >
                    {bi('周末', 'Weekend')}
                  </Button>
                </Space>
              </div>
              <div className="acf-sr-days-group">
                {GRID_DAY_ORDER.map((day) => {
                  const active = shiftForm.daysOfWeek.includes(day);
                  return (
                    <button
                      key={day}
                      type="button"
                      className={`acf-sr-day-btn${active ? ' acf-sr-day-btn--active' : ''}`}
                      aria-pressed={active}
                      onClick={() => handleToggleDay(day)}
                      data-testid={`shift-day-btn-${day}`}
                    >
                      {dayOfWeekShortLabel(day, bi)}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="acf-sr-form-field">
              <span className="acf-sr-form-label">
                {bi('快捷班次模板', 'Shift Window Presets')}
              </span>
              <div className="acf-sr-preset-bar">
                {SHIFT_TIME_PRESETS.map((preset) => (
                  <Button
                    key={preset.key}
                    size="small"
                    onClick={() =>
                      setShiftForm((prev) => ({
                        ...prev,
                        startTime: preset.startTime,
                        endTime: preset.endTime,
                      }))
                    }
                    data-testid={`shift-preset-${preset.key}`}
                  >
                    {bi(preset.zh, preset.en)}
                  </Button>
                ))}
              </div>
            </div>

            <div className="acf-sr-form-row">
              <div className="acf-sr-form-field">
                <label className="acf-sr-form-label" htmlFor="acf-sr-start-input">
                  {bi('开始时间 (HH:MM)', 'Start Time (HH:MM)')} *
                </label>
                <Input
                  id="acf-sr-start-input"
                  value={shiftForm.startTime}
                  onChange={(e) =>
                    setShiftForm((prev) => ({
                      ...prev,
                      startTime: e.target.value,
                    }))
                  }
                  placeholder="09:00"
                  data-testid="shift-start-time-input"
                />
              </div>

              <div className="acf-sr-form-field">
                <label className="acf-sr-form-label" htmlFor="acf-sr-end-input">
                  {bi('结束时间 (HH:MM, 可填 24:00)', 'End Time (HH:MM, up to 24:00)')} *
                </label>
                <Input
                  id="acf-sr-end-input"
                  value={shiftForm.endTime}
                  onChange={(e) =>
                    setShiftForm((prev) => ({
                      ...prev,
                      endTime: e.target.value,
                    }))
                  }
                  placeholder="18:00"
                  data-testid="shift-end-time-input"
                />
              </div>
            </div>

            <div
              className="acf-sr-window-summary"
              data-testid="shift-window-preview"
            >
              <span>
                {parsedStartMinute !== null && parsedEndMinute !== null
                  ? formatShiftWindow(parsedStartMinute, parsedEndMinute, bi)
                  : bi('时间格式待校验 (HH:MM)', 'Invalid time format (use HH:MM)')}
              </span>
              <Space size={8}>
                {formOvernight && (
                  <span
                    className="acf-sr-overnight-pill"
                    data-testid="shift-form-overnight-indicator"
                  >
                    {bi('跨夜班次自动顺延至次日', 'Overnight wrap to next day')}
                  </span>
                )}
                <Text strong>{`${formWeeklyHours}h / ${bi('周', 'wk')}`}</Text>
              </Space>
            </div>

            <div className="acf-sr-form-row">
              <div className="acf-sr-form-field">
                <span className="acf-sr-form-label">
                  {bi('班次时区 (IANA)', 'Shift Timezone (IANA)')}
                </span>
                <Select
                  showSearch
                  value={shiftForm.timezone}
                  onChange={(val) =>
                    setShiftForm((prev) => ({ ...prev, timezone: val }))
                  }
                  options={timezoneSelectOptions}
                  data-testid="shift-timezone-select"
                />
              </div>

              <div className="acf-sr-form-field">
                <label
                  className="acf-sr-form-label"
                  htmlFor="acf-sr-channel-input"
                >
                  {bi('交接通知通道（可选）', 'Handoff Channel (Optional)')}
                </label>
                <Input
                  id="acf-sr-channel-input"
                  maxLength={120}
                  value={shiftForm.handoffChannel}
                  onChange={(e) =>
                    setShiftForm((prev) => ({
                      ...prev,
                      handoffChannel: e.target.value,
                    }))
                  }
                  placeholder={HANDOFF_CHANNEL_PRESETS[0]}
                  data-testid="shift-channel-input"
                />
              </div>
            </div>

            <div className="acf-sr-form-field">
              <Space align="center">
                <Switch
                  checked={shiftForm.enabled}
                  onChange={(checked) =>
                    setShiftForm((prev) => ({ ...prev, enabled: checked }))
                  }
                  data-testid="shift-enabled-switch"
                />
                <span className="acf-sr-form-label">
                  {bi('创建/保存后立即纳入 7×24 覆盖计算', 'Include immediately in 7x24 coverage')}
                </span>
              </Space>
            </div>
          </div>
        </Modal>
      )}

      {/* ── One-Click Automated Shift Handoff Briefing Drawer (ADMIN & USER) ── */}
      <Drawer
        open={handoffOpen}
        onClose={() => setHandoffOpen(false)}
        size={720}
        title={
          <Space>
            <SafetyCertificateOutlined />
            <span>
              {bi(
                '一键自动化值守交接简报',
                'Automated Shift Handoff Briefing',
              )}
            </span>
          </Space>
        }
        data-testid="handoff-briefing-drawer"
      >
        <div className="acf-sr-drawer-stack">
          {/* Generator Form */}
          <div
            className="acf-sr-handoff-form"
            data-testid="handoff-generator-form"
          >
            <div className="acf-sr-form-row">
              <div className="acf-sr-form-field">
                <span className="acf-sr-form-label">
                  {bi('交班数字员工（可选）', 'Outgoing Digital Employee (Optional)')}
                </span>
                <Select
                  allowClear
                  showSearch
                  optionFilterProp="label"
                  placeholder={bi('选择交班员工', 'Select outgoing employee')}
                  value={handoffForm.outgoingEmployeeId}
                  onChange={(val) =>
                    setHandoffForm((prev) => ({
                      ...prev,
                      outgoingEmployeeId: val,
                    }))
                  }
                  options={employeeSelectOptions}
                  data-testid="handoff-outgoing-select"
                />
              </div>

              <div className="acf-sr-form-field">
                <span className="acf-sr-form-label">
                  {bi('接班数字员工', 'Incoming Digital Employee')} *
                </span>
                <Select
                  showSearch
                  optionFilterProp="label"
                  placeholder={bi('选择接班员工', 'Select incoming employee')}
                  value={handoffForm.incomingEmployeeId}
                  onChange={(val) =>
                    setHandoffForm((prev) => ({
                      ...prev,
                      incomingEmployeeId: val,
                    }))
                  }
                  options={employeeSelectOptions}
                  data-testid="handoff-incoming-select"
                />
              </div>
            </div>

            <div className="acf-sr-form-row">
              <div className="acf-sr-form-field">
                <span className="acf-sr-form-label">
                  {bi('回溯窗口 (小时)', 'Lookback Window (Hours)')}
                </span>
                <Space wrap size={6}>
                  <InputNumber
                    min={MIN_HANDOFF_WINDOW_HOURS}
                    max={MAX_HANDOFF_WINDOW_HOURS}
                    value={handoffForm.windowHours}
                    onChange={(val) =>
                      setHandoffForm((prev) => ({
                        ...prev,
                        windowHours:
                          typeof val === 'number' && Number.isFinite(val)
                            ? val
                            : DEFAULT_HANDOFF_WINDOW_HOURS,
                      }))
                    }
                    style={{ width: 96 }}
                    aria-label={bi('交接简报回溯小时数', 'Handoff lookback window hours')}
                    data-testid="handoff-window-hours-input"
                  />
                  {HANDOFF_WINDOW_PRESETS.map((hrs) => (
                    <Button
                      key={hrs}
                      size="small"
                      type={
                        handoffForm.windowHours === hrs ? 'primary' : 'default'
                      }
                      onClick={() =>
                        setHandoffForm((prev) => ({
                          ...prev,
                          windowHours: hrs,
                        }))
                      }
                    >
                      {`${hrs}h`}
                    </Button>
                  ))}
                </Space>
              </div>

              <div className="acf-sr-form-field">
                <span className="acf-sr-form-label">
                  {bi('聚焦岗位槽位（可选）', 'Role Slot Scope (Optional)')}
                </span>
                <Select
                  allowClear
                  placeholder={bi('全部岗位槽位', 'All Role Slots')}
                  value={handoffForm.roleSlot}
                  onChange={(val) =>
                    setHandoffForm((prev) => ({
                      ...prev,
                      roleSlot: val as ShiftRoleSlot | undefined,
                    }))
                  }
                  options={SHIFT_ROLE_SLOTS.map((slot) => ({
                    value: slot,
                    label: roleSlotLabel(slot, bi),
                  }))}
                  data-testid="handoff-role-select"
                />
              </div>
            </div>

            <div className="acf-sr-form-field">
              <label
                className="acf-sr-form-label"
                htmlFor="acf-sr-outgoing-note"
              >
                {bi('交班补充备注（可选，后端自动脱敏）', 'Outgoing Note (Optional, scrubbed server-side)')}
              </label>
              <Input.TextArea
                id="acf-sr-outgoing-note"
                rows={2}
                maxLength={4000}
                value={handoffForm.outgoingNote}
                onChange={(e) =>
                  setHandoffForm((prev) => ({
                    ...prev,
                    outgoingNote: e.target.value,
                  }))
                }
                placeholder={bi(
                  '例如：重点盯防支付网关重试积压，若错误率 > 1% 请立即切流。',
                  'e.g. Watch payment gateway retry backlog; cut over immediately if error rate exceeds 1%.',
                )}
                data-testid="handoff-outgoing-note-input"
              />
            </div>

            <div
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 12,
              }}
            >
              <Space align="center">
                <Switch
                  size="small"
                  checked={handoffForm.persist}
                  onChange={(checked) =>
                    setHandoffForm((prev) => ({ ...prev, persist: checked }))
                  }
                  data-testid="handoff-persist-switch"
                />
                <span className="acf-sr-form-hint">
                  {bi('落库归档至交接历史', 'Persist to handoff history')}
                </span>
              </Space>

              <Button
                type="primary"
                icon={<FileMarkdownOutlined />}
                loading={generatingBrief}
                onClick={() => void handleGenerateHandoffBrief()}
                data-testid="generate-handoff-btn"
              >
                {bi('一键生成交接简报', 'Generate Handoff Briefing')}
              </Button>
            </div>
          </div>

          {/* Active Generated or Selected Briefing */}
          {activeBrief && (
            <div
              className="acf-sr-drawer-stack"
              data-testid="active-handoff-brief"
            >
              <div className="acf-sr-brief-toolbar">
                <Space wrap size={6}>
                  <Tag
                    color={riskLevelTagColor(activeBrief.riskLevel)}
                    data-testid="brief-risk-tag"
                  >
                    {riskLevelLabel(activeBrief.riskLevel, bi)}
                  </Tag>
                  <Tag color={activeBrief.persisted ? 'success' : 'processing'}>
                    {activeBrief.persisted
                      ? bi('已落库归档', 'Persisted')
                      : bi('实时预览', 'Preview Only')}
                  </Tag>
                  <Tooltip
                    title={bi(
                      `点击复制完整 SHA-256: ${activeBrief.contentSha256}`,
                      `Click to copy full SHA-256: ${activeBrief.contentSha256}`,
                    )}
                  >
                    <button
                      type="button"
                      className="acf-sr-sha-badge"
                      onClick={() => void handleCopyBriefSha()}
                      data-testid="brief-sha256-badge"
                    >
                      {copiedSha ? (
                        <CheckOutlined />
                      ) : (
                        <SafetyCertificateOutlined />
                      )}
                      <span>
                        {`SHA-256: ${formatShortSha256(activeBrief.contentSha256)}`}
                      </span>
                    </button>
                  </Tooltip>
                </Space>

                <Space wrap size={6}>
                  <Button
                    size="small"
                    icon={copiedMd ? <CheckOutlined /> : <CopyOutlined />}
                    onClick={() => void handleCopyBriefMarkdown()}
                    data-testid="brief-copy-md-btn"
                  >
                    {copiedMd
                      ? bi('已复制', 'Copied')
                      : bi('复制 Markdown', 'Copy Markdown')}
                  </Button>
                  <Button
                    size="small"
                    type="primary"
                    icon={<DownloadOutlined />}
                    onClick={handleDownloadBriefMarkdown}
                    data-testid="brief-download-md-btn"
                  >
                    {bi('下载 .md', 'Download .md')}
                  </Button>
                </Space>
              </div>

              <div className="acf-sr-history-meta">
                <span>
                  {bi('交接路径 ', 'Handoff ')}
                  <strong>
                    {activeBrief.outgoingEmployeeName ||
                      activeBrief.briefJson.outgoingEmployee?.name ||
                      bi('未指定交班方', 'Unassigned')}
                  </strong>
                  {' -> '}
                  <strong>
                    {activeBrief.incomingEmployeeName ||
                      activeBrief.briefJson.incomingEmployee.name}
                  </strong>
                </span>
                <span>{`· ${activeBrief.windowHours}h`}</span>
                <span>{`· ${formatDateTime(activeBrief.createdAt)}`}</span>
              </div>

              {activeBrief.briefJson.degradedSources.length > 0 && (
                <Alert
                  type="warning"
                  showIcon
                  title={bi(
                    `部分采集源降级：${activeBrief.briefJson.degradedSources.join(', ')}`,
                    `Degraded telemetry sources: ${activeBrief.briefJson.degradedSources.join(', ')}`,
                  )}
                />
              )}

              <Segmented
                value={briefView}
                onChange={(val) =>
                  setBriefView(val as 'structured' | 'markdown')
                }
                options={[
                  {
                    label: bi('结构化简报', 'Structured Briefing'),
                    value: 'structured',
                  },
                  {
                    label: bi('Markdown 原文', 'Raw Markdown'),
                    value: 'markdown',
                  },
                ]}
              />

              {briefView === 'structured' ? (
                <>
                  {/* Open War Rooms */}
                  <section
                    className="acf-sr-brief-section"
                    data-testid="brief-incidents-section"
                  >
                    <h4 className="acf-sr-brief-section-title">
                      <span>
                        <AlertOutlined />{' '}
                        {bi(
                          `进行中作战室故障 (${activeBrief.briefJson.openIncidents.length})`,
                          `Open War Rooms (${activeBrief.briefJson.openIncidents.length})`,
                        )}
                      </span>
                    </h4>
                    {activeBrief.briefJson.openIncidents.length > 0 ? (
                      <ul className="acf-sr-brief-list">
                        {activeBrief.briefJson.openIncidents.map((inc) => (
                          <li key={inc.id} className="acf-sr-brief-item">
                            <div className="acf-sr-brief-item-head">
                              <strong>{inc.title}</strong>
                              <Space size={4}>
                                <Tag color="error">{inc.severity}</Tag>
                                <Tag>{inc.status}</Tag>
                                <Text type="secondary" style={{ fontSize: 11 }}>
                                  {formatShortTime(inc.updatedAt)}
                                </Text>
                              </Space>
                            </div>
                            {inc.summary && (
                              <span className="acf-sr-brief-item-detail">
                                {inc.summary}
                              </span>
                            )}
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <span className="acf-sr-brief-empty">
                        {bi(
                          '回溯窗口内无未闭环作战室故障。',
                          'No open war room incidents in this window.',
                        )}
                      </span>
                    )}
                  </section>

                  {/* Pending Approvals */}
                  <section
                    className="acf-sr-brief-section"
                    data-testid="brief-approvals-section"
                  >
                    <h4 className="acf-sr-brief-section-title">
                      <span>
                        <ExclamationCircleOutlined />{' '}
                        {bi(
                          `待决高危审批 (${activeBrief.briefJson.pendingApprovals.length})`,
                          `Pending Approvals (${activeBrief.briefJson.pendingApprovals.length})`,
                        )}
                      </span>
                    </h4>
                    {activeBrief.briefJson.pendingApprovals.length > 0 ? (
                      <ul className="acf-sr-brief-list">
                        {activeBrief.briefJson.pendingApprovals.map((ap) => (
                          <li key={ap.id} className="acf-sr-brief-item">
                            <div className="acf-sr-brief-item-head">
                              <strong>{ap.toolName}</strong>
                              <Tag color="warning">
                                {bi(
                                  `已等待 ${ap.waitingMinutes} 分钟`,
                                  `Waiting ${ap.waitingMinutes}m`,
                                )}
                              </Tag>
                            </div>
                            {ap.reason && (
                              <span className="acf-sr-brief-item-detail">
                                {ap.reason}
                              </span>
                            )}
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <span className="acf-sr-brief-empty">
                        {bi(
                          '当前无积压待决审批。',
                          'No pending approvals waiting for review.',
                        )}
                      </span>
                    )}
                  </section>

                  {/* Failed Tasks */}
                  <section
                    className="acf-sr-brief-section"
                    data-testid="brief-failed-runs-section"
                  >
                    <h4 className="acf-sr-brief-section-title">
                      <span>
                        <WarningOutlined />{' '}
                        {bi(
                          `失败任务执行 (${activeBrief.briefJson.failedRuns.length})`,
                          `Failed Tasks (${activeBrief.briefJson.failedRuns.length})`,
                        )}
                      </span>
                    </h4>
                    {activeBrief.briefJson.failedRuns.length > 0 ? (
                      <ul className="acf-sr-brief-list">
                        {activeBrief.briefJson.failedRuns.map((run) => (
                          <li
                            key={run.executionId}
                            className="acf-sr-brief-item"
                          >
                            <div className="acf-sr-brief-item-head">
                              <strong>{run.taskName}</strong>
                              <Space size={4}>
                                {typeof run.exitCode === 'number' && (
                                  <Tag color="error">
                                    {`exit ${run.exitCode}`}
                                  </Tag>
                                )}
                                <Text type="secondary" style={{ fontSize: 11 }}>
                                  {formatShortTime(run.failedAt)}
                                </Text>
                              </Space>
                            </div>
                            {run.errorPreview && (
                              <span className="acf-sr-brief-item-detail">
                                {run.errorPreview}
                              </span>
                            )}
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <span className="acf-sr-brief-empty">
                        {bi(
                          '回溯窗口内无失败执行记录。',
                          'No failed task executions in this window.',
                        )}
                      </span>
                    )}
                  </section>

                  {/* Action Checklist */}
                  <section
                    className="acf-sr-brief-section"
                    data-testid="brief-checklist-section"
                  >
                    <h4 className="acf-sr-brief-section-title">
                      <span>
                        <CheckCircleOutlined />{' '}
                        {bi(
                          `接班行动清单 (${activeBrief.briefJson.actionChecklist.length})`,
                          `Action Checklist (${activeBrief.briefJson.actionChecklist.length})`,
                        )}
                      </span>
                    </h4>
                    {activeBrief.briefJson.actionChecklist.length > 0 ? (
                      <ul className="acf-sr-brief-list">
                        {activeBrief.briefJson.actionChecklist.map((item) => (
                          <li key={item.id} className="acf-sr-brief-item">
                            <div className="acf-sr-brief-item-head">
                              <strong>{item.title}</strong>
                              <Space size={4}>
                                <Tag color={riskLevelTagColor(item.severity)}>
                                  {riskLevelLabel(item.severity, bi)}
                                </Tag>
                                <Tag>
                                  {checklistCategoryLabel(item.category, bi)}
                                </Tag>
                              </Space>
                            </div>
                            <span className="acf-sr-brief-item-detail">
                              {item.detail}
                            </span>
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <span className="acf-sr-brief-empty">
                        {bi(
                          '暂无强制跟进的行动项。',
                          'No urgent handoff action items.',
                        )}
                      </span>
                    )}
                  </section>

                  {activeBrief.briefJson.outgoingNote && (
                    <section className="acf-sr-brief-section">
                      <h4 className="acf-sr-brief-section-title">
                        {bi('交班补充备注', 'Outgoing Handoff Note')}
                      </h4>
                      <span className="acf-sr-brief-item-detail">
                        {activeBrief.briefJson.outgoingNote}
                      </span>
                    </section>
                  )}
                </>
              ) : (
                <pre
                  className="acf-sr-markdown-raw"
                  data-testid="brief-raw-markdown"
                >
                  {activeBrief.summaryMarkdown}
                </pre>
              )}
            </div>
          )}

          {/* Recent Saved Handoff History */}
          <section
            className="acf-sr-brief-section"
            data-testid="handoff-history-section"
          >
            <div className="acf-sr-brief-section-title">
              <span>
                <HistoryOutlined />{' '}
                {bi(
                  `近期已归档交接历史 (${historyTotal})`,
                  `Recent Saved Handoff History (${historyTotal})`,
                )}
              </span>
              <Button
                size="small"
                icon={<ReloadOutlined />}
                loading={historyLoading}
                onClick={() => void loadHandoffHistory()}
              >
                {bi('刷新', 'Refresh')}
              </Button>
            </div>

            {historyError ? (
              <StateError
                error={historyError}
                onRetry={() => void loadHandoffHistory()}
              />
            ) : historyLoading && historyBriefs.length === 0 ? (
              <Skeleton active paragraph={{ rows: 3 }} />
            ) : historyBriefs.length === 0 ? (
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description={bi(
                  '暂无历史交接简报，点击上方按钮即可一键生成。',
                  'No saved handoff briefings yet. Generate one above.',
                )}
              />
            ) : (
              <div className="acf-sr-history-list">
                {historyBriefs.map((item) => {
                  const isActive =
                    activeBrief != null &&
                    ((item.id && activeBrief.id === item.id) ||
                      activeBrief.contentSha256 === item.contentSha256);
                  const key = item.id ?? `${item.contentSha256}-${item.createdAt}`;
                  return (
                    <button
                      key={key}
                      type="button"
                      className={`acf-sr-history-card${isActive ? ' acf-sr-history-card--active' : ''}`}
                      onClick={() => {
                        setActiveBrief(item);
                        setBriefView('structured');
                      }}
                      data-testid={`handoff-history-item-${item.id ?? item.contentSha256.slice(0, 8)}`}
                    >
                      <div className="acf-sr-history-top">
                        <strong>
                          {`${item.outgoingEmployeeName || bi('未指定', 'Unassigned')} -> ${item.incomingEmployeeName || item.incomingEmployeeId}`}
                        </strong>
                        <Tag color={riskLevelTagColor(item.riskLevel)}>
                          {riskLevelLabel(item.riskLevel, bi)}
                        </Tag>
                      </div>
                      <div className="acf-sr-history-meta">
                        <span>{`${item.windowHours}h`}</span>
                        <span>{`· ${formatShortTime(item.createdAt)}`}</span>
                        <span className="acf-sr-mono-pill">
                          {formatShortSha256(item.contentSha256)}
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      </Drawer>
    </PageCanvas>
  );
}

export default ShiftRosterPage;
