// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 2000 > 900、RoundtableRoomPage@L216 函数体 1922 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * Multi-Employee Structured Roundtable Room Page (`/roundtables`).
 *
 * Technical engineering roundtable workbench for multi-digital-employee incident
 * triage, release readiness, and security review discussions:
 * - Room Sidebar & Create Roundtable Modal (2..6 digital employees with role labels,
 *   moderator mode `mention | round_robin | debate`, `maxRounds` 1..12).
 * - Sticky Participant Dispatch Strip pinned under the room header displaying each
 *   employee's live state (`idle | queued | speaking` GPU pulsing dot `| replied ✓ | failed !`)
 *   plus latency ms; clicking any pill filters and highlights that employee's turns.
 * - Structured Turn Thread with round divider pills, speaker-attributed turn cards,
 *   stance badges (`support | concern | proposal | neutral`), clickable `@employee`
 *   quick-insert chips, and `Cmd/Ctrl+Enter` send.
 * - Conclude & SHA-256 Decision Minutes Drawer (`POST /roundtables/:id/conclude`)
 *   rendering structured summary, consensus, dissents, risks, action items,
 *   SHA-256 checksum badge, honest `copyText` Markdown copy, and `.md` download.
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
  Drawer,
  Empty,
  Input,
  InputNumber,
  Modal,
  Segmented,
  Select,
  Skeleton,
  Space,
  Tag,
  Tooltip,
  Typography,
} from 'antd';
import {
  CheckCircleOutlined,
  CheckOutlined,
  ClockCircleOutlined,
  CopyOutlined,
  DeleteOutlined,
  DownloadOutlined,
  ExclamationCircleOutlined,
  FileMarkdownOutlined,
  FolderOutlined,
  PlusOutlined,
  ReloadOutlined,
  RobotOutlined,
  SafetyCertificateOutlined,
  SearchOutlined,
  SendOutlined,
  TeamOutlined,
  UserOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { useNavigate, useSearchParams } from 'react-router-dom';

import { employeesApi } from '../../api/employees';
import { projectsApi } from '../../api/projects';
import {
  ROUNDTABLE_DEFAULT_MAX_ROUNDS,
  ROUNDTABLE_MAX_PARTICIPANTS,
  ROUNDTABLE_MAX_ROUNDS,
  ROUNDTABLE_MIN_PARTICIPANTS,
  ROUNDTABLE_MIN_ROUNDS,
  ROUNDTABLE_MODERATOR_MODES,
  ROUNDTABLE_TURN_STANCES,
  TECHNICAL_ROLE_PRESETS,
  roundtablesApi,
  type CreateRoundtablePayload,
  type RoundtableActionItemDelegationDto,
  type RoundtableDispatchStatus,
  type RoundtableMinutesActionItemDto,
  type RoundtableMinutesDto,
  type RoundtableModeratorMode,
  type RoundtableParticipantDto,
  type RoundtableRoomDetailDto,
  type RoundtableRoomSummaryDto,
  type RoundtableTurnDto,
  type RoundtableTurnStance,
} from '../../api/roundtables';
import PageHeader from '../../components/PageHeader';
import StateError from '../../components/StateError';
import { PageCanvas } from '../../components/ui/page-kit';
import { isAdminUser, useAuthStore } from '../../store/auth';
import { copyText } from '../../utils/clipboard';
import { isCanceledRequest, showApiError } from '../../utils/error';
import { useRaceGuard } from '../../utils/raceGuard';
import {
  formatDateTime,
  formatLatencyMs,
  formatShortTime,
} from '../../utils/timeFormat';
import { message } from '../../utils/toast';
import {
  appendMentionToDraft,
  canManageRoundtable,
  delegationStatusLabel,
  dispatchStatusLabel,
  formatShortSha256,
  groupTurnsByRound,
  moderatorModeDescription,
  moderatorModeLabel,
  priorityLabel,
  resolveExpectedDispatchIds,
  roomStatusLabel,
  roomStatusTagColor,
  sanitizeDownloadFilename,
  speakerTypeLabel,
  stanceLabel,
  type BiFn,
  type StatusFilterValue,
} from './roundtablesTypes';
import './roundtables.css';

const { Text } = Typography;

interface EmployeeOption {
  id: string;
  name: string;
  roleTitle?: string;
  status?: string;
}

interface ProjectOption {
  id: string;
  name: string;
}

interface DraftParticipantRow {
  employeeId: string;
  displayName: string;
  roleLabel: string;
}

interface CreateFormState {
  title: string;
  topic: string;
  projectId: string | undefined;
  moderatorMode: RoundtableModeratorMode;
  maxRounds: number;
  participants: DraftParticipantRow[];
}

function createInitialFormState(): CreateFormState {
  return {
    title: '',
    topic: '',
    projectId: undefined,
    moderatorMode: 'mention',
    maxRounds: ROUNDTABLE_DEFAULT_MAX_ROUNDS,
    participants: [],
  };
}

function triggerMarkdownDownload(filename: string, content: string): void {
  const blob = new Blob([content], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

function renderDispatchIndicator(status: RoundtableDispatchStatus) {
  switch (status) {
    case 'speaking':
      return (
        <span
          className="acf-rt-state-dot acf-rt-state-dot--speaking"
          aria-hidden="true"
        />
      );
    case 'replied':
      return (
        <span
          className="acf-rt-state-symbol acf-rt-state-symbol--replied"
          aria-hidden="true"
        >
          ✓
        </span>
      );
    case 'failed':
      return (
        <span
          className="acf-rt-state-symbol acf-rt-state-symbol--failed"
          aria-hidden="true"
        >
          !
        </span>
      );
    case 'queued':
      return (
        <span
          className="acf-rt-state-dot acf-rt-state-dot--queued"
          aria-hidden="true"
        />
      );
    case 'idle':
    default:
      return (
        <span
          className="acf-rt-state-dot acf-rt-state-dot--idle"
          aria-hidden="true"
        />
      );
  }
}

export function RoundtableRoomPage() {
  const { t, i18n } = useTranslation();
  const isZh = (i18n.resolvedLanguage ?? i18n.language ?? 'zh')
    .toLowerCase()
    .startsWith('zh');
  const bi: BiFn = useCallback(
    (zh: string, en: string) => (isZh ? zh : en),
    [isZh],
  );

  const user = useAuthStore((s) => s.user);
  const isAdmin = isAdminUser(user);
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const deepLinkRoomId = searchParams.get('roomId')?.trim() || null;

  // Room sidebar state
  const [rooms, setRooms] = useState<RoundtableRoomSummaryDto[]>([]);
  const [total, setTotal] = useState(0);
  const [listLoading, setListLoading] = useState(false);
  const [listError, setListError] = useState<unknown>(null);
  const [statusFilter, setStatusFilter] = useState<StatusFilterValue>('all');
  const [searchQuery, setSearchQuery] = useState('');

  // Selected room workbench state
  const [selectedId, setSelectedId] = useState<string | null>(
    () => deepLinkRoomId,
  );
  const [detail, setDetail] = useState<RoundtableRoomDetailDto | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<unknown>(null);

  // Sticky dispatch strip filter / highlight state
  const [focusedEmployeeId, setFocusedEmployeeId] = useState<string | null>(
    null,
  );
  // Optimistic dispatch status map during in-flight POST /roundtables/:id/messages
  const [optimisticDispatch, setOptimisticDispatch] = useState<
    Record<string, RoundtableDispatchStatus>
  >({});

  // Composer state
  const [draftContent, setDraftContent] = useState('');
  const [draftMentions, setDraftMentions] = useState<string[]>([]);
  const [draftStance, setDraftStance] =
    useState<RoundtableTurnStance>('neutral');
  const [sending, setSending] = useState(false);

  // Catalog enrichment (fail-open)
  const [employeeCatalog, setEmployeeCatalog] = useState<EmployeeOption[]>([]);
  const [projectCatalog, setProjectCatalog] = useState<ProjectOption[]>([]);

  // Create Roundtable Modal state
  const [createOpen, setCreateOpen] = useState(false);
  const [createForm, setCreateForm] = useState<CreateFormState>(() =>
    createInitialFormState(),
  );
  const [creating, setCreating] = useState(false);

  // Conclude & Decision Minutes Drawer state
  const [minutesOpen, setMinutesOpen] = useState(false);
  const [minutesLoading, setMinutesLoading] = useState(false);
  const [minutesError, setMinutesError] = useState<unknown>(null);
  const [minutesData, setMinutesData] = useState<RoundtableMinutesDto | null>(
    null,
  );
  const [minutesPersisted, setMinutesPersisted] = useState(false);
  const [minutesSha, setMinutesSha] = useState<string | null>(null);
  const [minutesView, setMinutesView] = useState<'structured' | 'markdown'>(
    'structured',
  );
  const [closingNote, setClosingNote] = useState('');
  const [concluding, setConcluding] = useState(false);
  const [archiving, setArchiving] = useState(false);
  const [copiedMd, setCopiedMd] = useState(false);
  const [copiedSha, setCopiedSha] = useState(false);
  const [actionItemDelegations, setActionItemDelegations] = useState<
    RoundtableActionItemDelegationDto[]
  >([]);
  const [delegatingItemId, setDelegatingItemId] = useState<string | null>(
    null,
  );

  const listGuard = useRaceGuard();
  const detailGuard = useRaceGuard();
  const minutesGuard = useRaceGuard();
  const mountedRef = useRef(true);
  const selectedIdRef = useRef<string | null>(selectedId);
  const listAbortRef = useRef<AbortController | null>(null);
  const detailAbortRef = useRef<AbortController | null>(null);
  const minutesAbortRef = useRef<AbortController | null>(null);
  const copyMdTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const copyShaTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const threadEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      selectedIdRef.current = null;
      listAbortRef.current?.abort();
      detailAbortRef.current?.abort();
      minutesAbortRef.current?.abort();
      if (copyMdTimerRef.current) clearTimeout(copyMdTimerRef.current);
      if (copyShaTimerRef.current) clearTimeout(copyShaTimerRef.current);
    };
  }, []);

  // Load digital employees & projects (fail-open)
  useEffect(() => {
    let active = true;
    void Promise.allSettled([
      employeesApi.list({ page: 1, pageSize: 100 }),
      projectsApi.list(),
    ]).then(([empRes, projRes]) => {
      if (!active) return;
      if (empRes.status === 'fulfilled' && Array.isArray(empRes.value.items)) {
        const mapped: EmployeeOption[] = empRes.value.items.map((item) => {
          const rec = item as unknown as Record<string, unknown>;
          const roleTitle =
            typeof rec.role === 'string' && rec.role.trim()
              ? rec.role.trim()
              : typeof rec.position === 'string' && rec.position.trim()
                ? rec.position.trim()
                : undefined;
          return {
            id: item.id,
            name: item.name || item.id,
            roleTitle,
            status: item.status,
          };
        });
        setEmployeeCatalog(mapped);
      }
      if (projRes.status === 'fulfilled' && Array.isArray(projRes.value)) {
        setProjectCatalog(
          projRes.value.map((p) => ({ id: p.id, name: p.name })),
        );
      }
    });
    return () => {
      active = false;
    };
  }, []);

  const loadRooms = useCallback(async () => {
    listAbortRef.current?.abort();
    const controller = new AbortController();
    listAbortRef.current = controller;
    const seq = listGuard.next();
    setListLoading(true);
    setListError(null);
    try {
      const res = await roundtablesApi.list(
        {
          status: statusFilter === 'all' ? undefined : statusFilter,
          limit: 100,
        },
        controller.signal,
      );
      if (!listGuard.isLatest(seq)) return;
      const items = Array.isArray(res.items) ? res.items : [];
      setRooms(items);
      setTotal(typeof res.total === 'number' ? res.total : items.length);
      setSelectedId((prev) => {
        if (prev && items.some((r) => r.id === prev)) return prev;
        return items[0]?.id ?? null;
      });
    } catch (err) {
      if (isCanceledRequest(err) || !listGuard.isLatest(seq)) return;
      setListError(err);
    } finally {
      if (listGuard.isLatest(seq)) {
        setListLoading(false);
      }
    }
  }, [listGuard, statusFilter]);

  useEffect(() => {
    void loadRooms();
  }, [loadRooms]);

  const loadDetail = useCallback(
    async (roomId: string) => {
      detailAbortRef.current?.abort();
      const controller = new AbortController();
      detailAbortRef.current = controller;
      const seq = detailGuard.next();
      setDetailLoading(true);
      setDetailError(null);
      try {
        const res = await roundtablesApi.get(roomId, controller.signal);
        if (!detailGuard.isLatest(seq) || selectedIdRef.current !== roomId) {
          return;
        }
        setDetail(res);
        setActionItemDelegations(
          Array.isArray(res.actionItemDelegations)
            ? res.actionItemDelegations
            : [],
        );
      } catch (err) {
        if (
          isCanceledRequest(err) ||
          !detailGuard.isLatest(seq) ||
          selectedIdRef.current !== roomId
        ) {
          return;
        }
        setDetailError(err);
      } finally {
        if (detailGuard.isLatest(seq) && selectedIdRef.current === roomId) {
          setDetailLoading(false);
        }
      }
    },
    [detailGuard],
  );

  useEffect(() => {
    selectedIdRef.current = selectedId;
    minutesAbortRef.current?.abort();
    minutesAbortRef.current = null;
    minutesGuard.next();
    setMinutesOpen(false);
    setMinutesLoading(false);
    setMinutesData(null);
    setMinutesPersisted(false);
    setMinutesSha(null);
    setMinutesError(null);
    setClosingNote('');
    setSending(false);
    setConcluding(false);
    setArchiving(false);
    setFocusedEmployeeId(null);
    setOptimisticDispatch({});
    setDraftContent('');
    setDraftMentions([]);
    setDraftStance('neutral');
    setActionItemDelegations([]);
    setDelegatingItemId(null);
    if (!selectedId) {
      detailAbortRef.current?.abort();
      detailAbortRef.current = null;
      detailGuard.next();
      setDetail(null);
      setDetailError(null);
      setDetailLoading(false);
      return;
    }
    setDetail((prev) => (prev && prev.id === selectedId ? prev : null));
    setDetailError(null);
    void loadDetail(selectedId);
  }, [selectedId, loadDetail, detailGuard, minutesGuard]);

  const filteredRooms = useMemo(() => {
    const q = (searchQuery ?? '').trim().toLowerCase();
    if (!q) return rooms;
    return rooms.filter((room) => {
      const participants = Array.isArray(room?.participants)
        ? room.participants
        : [];
      return (
        (typeof room?.title === 'string' ? room.title : '').toLowerCase().includes(q) ||
        (typeof room?.topic === 'string' ? room.topic : '').toLowerCase().includes(q) ||
        participants.some(
          (p) =>
            (typeof p?.displayName === 'string' ? p.displayName : '').toLowerCase().includes(q) ||
            (typeof p?.roleLabel === 'string' ? p.roleLabel : '').toLowerCase().includes(q),
        )
      );
    });
  }, [rooms, searchQuery]);

  const sortedParticipants = useMemo<RoundtableParticipantDto[]>(() => {
    if (!detail || !Array.isArray(detail.participants)) return [];
    return [...detail.participants].sort(
      (a, b) => (a?.sortOrder ?? 0) - (b?.sortOrder ?? 0),
    );
  }, [detail]);

  const participantByEmployeeId = useMemo(() => {
    const map = new Map<string, RoundtableParticipantDto>();
    for (const p of sortedParticipants) {
      map.set(p.employeeId, p);
    }
    return map;
  }, [sortedParticipants]);

  const focusedParticipant = useMemo(
    () =>
      focusedEmployeeId
        ? participantByEmployeeId.get(focusedEmployeeId) ?? null
        : null,
    [focusedEmployeeId, participantByEmployeeId],
  );

  const visibleTurns = useMemo<RoundtableTurnDto[]>(() => {
    if (!detail || !Array.isArray(detail.turns)) return [];
    if (!focusedEmployeeId) return detail.turns;
    return detail.turns.filter((turn) => turn.employeeId === focusedEmployeeId);
  }, [detail, focusedEmployeeId]);

  const roundGroups = useMemo(
    () => groupTurnsByRound(visibleTurns),
    [visibleTurns],
  );

  const canManage = useMemo(
    () => canManageRoundtable(detail, user?.id, isAdmin),
    [detail, user?.id, isAdmin],
  );

  const isMaxRoundsReached =
    detail != null &&
    typeof detail.maxRounds === 'number' &&
    detail.maxRounds > 0 &&
    (detail.currentRound ?? 0) >= detail.maxRounds;
  const canSendMessage =
    detail != null && detail.status === 'active' && !isMaxRoundsReached;

  const syncSummaryIntoList = useCallback((updated: RoundtableRoomSummaryDto) => {
    setRooms((prev) => {
      const idx = prev.findIndex((r) => r.id === updated.id);
      if (idx === -1) return [updated, ...prev];
      const next = [...prev];
      next[idx] = updated;
      return next;
    });
  }, []);

  // ── Sticky Dispatch Strip Pill Click (Filter / Highlight) ──────────────────

  const handleToggleParticipantFilter = useCallback((employeeId: string) => {
    setFocusedEmployeeId((prev) => (prev === employeeId ? null : employeeId));
  }, []);

  // ── @employee Mention Chip Quick-Insert ────────────────────────────────────

  const handleInsertMention = useCallback((participant: RoundtableParticipantDto) => {
    setDraftContent((prev) => appendMentionToDraft(prev, participant.displayName));
    setDraftMentions((prev) =>
      prev.includes(participant.employeeId)
        ? prev
        : [...prev, participant.employeeId],
    );
  }, []);

  // ── Send Turn & Dispatch Employees ─────────────────────────────────────────

  const handleSendMessage = useCallback(async () => {
    if (!detail || !canSendMessage || sending) return;
    const trimmed = draftContent.trim();
    if (!trimmed) {
      message.warning(
        bi('请输入要提交的讨论议题或指令。', 'Enter a message before sending.'),
      );
      return;
    }

    const targetRoomId = detail.id;
    const expectedIds = resolveExpectedDispatchIds(
      detail,
      sortedParticipants,
      trimmed,
      draftMentions,
    );
    const optimistic: Record<string, RoundtableDispatchStatus> = {};
    expectedIds.forEach((empId, index) => {
      optimistic[empId] = index === 0 ? 'speaking' : 'queued';
    });
    setOptimisticDispatch(optimistic);
    setSending(true);

    try {
      const res = await roundtablesApi.postMessage(targetRoomId, {
        content: trimmed,
        mentionedEmployeeIds: draftMentions.length > 0 ? draftMentions : undefined,
        stance: draftStance,
      });

      if (!mountedRef.current) return;
      syncSummaryIntoList({ ...res.room, participants: res.participants });
      if (selectedIdRef.current !== targetRoomId) return;

      setDetail((prev) => {
        if (!prev || prev.id !== targetRoomId) return prev;
        const prevTurns = Array.isArray(prev.turns) ? prev.turns : [];
        const existingIds = new Set(prevTurns.map((t) => t.id));
        const dispatched = Array.isArray(res.dispatchedTurns) ? res.dispatchedTurns : [];
        const appended = [res.humanTurn, ...dispatched].filter(
          (t): t is RoundtableTurnDto => Boolean(t) && !existingIds.has(t.id),
        );
        return {
          ...prev,
          ...res.room,
          participants: Array.isArray(res.participants)
            ? res.participants
            : Array.isArray(prev.participants)
              ? prev.participants
              : [],
          turns: [...prevTurns, ...appended],
        };
      });
      setDraftContent('');
      setDraftMentions([]);
      setDraftStance('neutral');

      if (res.maxRoundsReached) {
        message.info(
          bi(
            '已达到最大轮次，现在可点击“结案并生成纪要”。',
            'Maximum rounds reached. You can now conclude and generate decision minutes.',
          ),
        );
      }

      requestAnimationFrame(() => {
        threadEndRef.current?.scrollIntoView({ behavior: 'auto', block: 'end' });
      });
    } catch (err) {
      if (!mountedRef.current || selectedIdRef.current !== targetRoomId) return;
      showApiError(err, bi('发送发言失败', 'Failed to send roundtable message'));
    } finally {
      if (mountedRef.current && selectedIdRef.current === targetRoomId) {
        setSending(false);
        setOptimisticDispatch({});
      }
    }
  }, [
    bi,
    canSendMessage,
    detail,
    draftContent,
    draftMentions,
    draftStance,
    sending,
    sortedParticipants,
    syncSummaryIntoList,
  ]);

  const handleComposerKeyDown = useCallback(
    (e: KeyboardEvent<HTMLTextAreaElement>) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
        e.preventDefault();
        void handleSendMessage();
      }
    },
    [handleSendMessage],
  );

  // ── Create Roundtable Modal Handlers ───────────────────────────────────────

  const handleOpenCreateModal = useCallback(() => {
    setCreateForm(createInitialFormState());
    setCreateOpen(true);
  }, []);

  const handleAddParticipantFromCatalog = useCallback(
    (employeeId: string) => {
      if (createForm.participants.length >= ROUNDTABLE_MAX_PARTICIPANTS) {
        message.warning(
          bi(
            `单场圆桌最多选择 ${ROUNDTABLE_MAX_PARTICIPANTS} 位数字员工。`,
            `A roundtable supports at most ${ROUNDTABLE_MAX_PARTICIPANTS} digital employees.`,
          ),
        );
        return;
      }
      if (createForm.participants.some((p) => p.employeeId === employeeId)) {
        return;
      }
      const match = employeeCatalog.find((e) => e.id === employeeId);
      setCreateForm((prev) => {
        if (
          prev.participants.length >= ROUNDTABLE_MAX_PARTICIPANTS ||
          prev.participants.some((p) => p.employeeId === employeeId)
        ) {
          return prev;
        }
        const presetRole =
          match?.roleTitle ||
          TECHNICAL_ROLE_PRESETS[
            prev.participants.length % TECHNICAL_ROLE_PRESETS.length
          ];
        return {
          ...prev,
          participants: [
            ...prev.participants,
            {
              employeeId,
              displayName: match?.name ?? employeeId,
              roleLabel: presetRole,
            },
          ],
        };
      });
    },
    [bi, createForm.participants, employeeCatalog],
  );

  const handleUpdateParticipantRole = useCallback(
    (employeeId: string, roleLabel: string) => {
      setCreateForm((prev) => ({
        ...prev,
        participants: prev.participants.map((row) =>
          row.employeeId === employeeId ? { ...row, roleLabel } : row,
        ),
      }));
    },
    [],
  );

  const handleRemoveParticipant = useCallback((employeeId: string) => {
    setCreateForm((prev) => ({
      ...prev,
      participants: prev.participants.filter(
        (row) => row.employeeId !== employeeId,
      ),
    }));
  }, []);

  const handleCreateSubmit = useCallback(async () => {
    const title = createForm.title.trim();
    const topic = createForm.topic.trim();
    if (!title) {
      message.warning(
        bi('请填写圆桌标题。', 'Please enter a roundtable title.'),
      );
      return;
    }
    if (!topic) {
      message.warning(
        bi('请填写技术议题与评审背景。', 'Please enter the technical topic.'),
      );
      return;
    }
    if (
      createForm.participants.length < ROUNDTABLE_MIN_PARTICIPANTS ||
      createForm.participants.length > ROUNDTABLE_MAX_PARTICIPANTS
    ) {
      message.warning(
        bi(
          `请选择 ${ROUNDTABLE_MIN_PARTICIPANTS} 到 ${ROUNDTABLE_MAX_PARTICIPANTS} 位数字员工参与圆桌。`,
          `Select between ${ROUNDTABLE_MIN_PARTICIPANTS} and ${ROUNDTABLE_MAX_PARTICIPANTS} digital employees.`,
        ),
      );
      return;
    }
    const invalidRole = createForm.participants.find(
      (p) => !p.roleLabel.trim(),
    );
    if (invalidRole) {
      message.warning(
        bi(
          `请为 ${invalidRole.displayName} 填写角色标签。`,
          `Please provide a role label for ${invalidRole.displayName}.`,
        ),
      );
      return;
    }

    const clampedRounds = Math.min(
      ROUNDTABLE_MAX_ROUNDS,
      Math.max(
        ROUNDTABLE_MIN_ROUNDS,
        Math.round(createForm.maxRounds || ROUNDTABLE_DEFAULT_MAX_ROUNDS),
      ),
    );

    const payload: CreateRoundtablePayload = {
      title,
      topic,
      projectId: createForm.projectId ?? null,
      moderatorMode: createForm.moderatorMode,
      maxRounds: clampedRounds,
      participants: createForm.participants.map((p, idx) => ({
        employeeId: p.employeeId,
        roleLabel: p.roleLabel.trim(),
        displayName: p.displayName.trim() || undefined,
        sortOrder: idx,
      })),
    };

    setCreating(true);
    try {
      const created = await roundtablesApi.create(payload);
      setCreateOpen(false);
      setRooms((prev) => [created, ...prev.filter((r) => r.id !== created.id)]);
      setTotal((prev) => prev + 1);
      setSelectedId(created.id);
      setDetail(created);
      message.success(
        bi('技术圆桌已创建并开场。', 'Roundtable created and opened.'),
      );
    } catch (err) {
      showApiError(err, bi('创建圆桌失败', 'Failed to create roundtable'));
    } finally {
      setCreating(false);
    }
  }, [bi, createForm]);

  // ── Conclude & Decision Minutes Drawer Handlers ────────────────────────────

  const handleOpenMinutesPreview = useCallback(async () => {
    if (!detail) return;
    setMinutesOpen(true);
    setMinutesError(null);
    setMinutesView('structured');
    setCopiedMd(false);
    setCopiedSha(false);
    if (detail.status !== 'active' && detail.minutes) {
      setMinutesData(detail.minutes);
      setMinutesPersisted(true);
      setMinutesSha(detail.minutesSha256 ?? detail.minutes.contentSha256);
      setActionItemDelegations(
        Array.isArray(detail.actionItemDelegations)
          ? detail.actionItemDelegations
          : [],
      );
      setMinutesLoading(false);
      return;
    }

    const targetRoomId = detail.id;
    minutesAbortRef.current?.abort();
    const controller = new AbortController();
    minutesAbortRef.current = controller;
    const seq = minutesGuard.next();
    setMinutesLoading(true);
    try {
      const res = await roundtablesApi.getMinutes(
        targetRoomId,
        controller.signal,
      );
      if (
        !minutesGuard.isLatest(seq) ||
        selectedIdRef.current !== targetRoomId
      ) {
        return;
      }
      setMinutesData(res.minutes);
      setMinutesPersisted(res.persisted);
      setMinutesSha(res.minutesSha256 || res.minutes.contentSha256);
      if (Array.isArray(res.actionItemDelegations)) {
        setActionItemDelegations(res.actionItemDelegations);
      }
    } catch (err) {
      if (
        isCanceledRequest(err) ||
        !minutesGuard.isLatest(seq) ||
        selectedIdRef.current !== targetRoomId
      ) {
        return;
      }
      setMinutesError(err);
    } finally {
      if (
        minutesGuard.isLatest(seq) &&
        selectedIdRef.current === targetRoomId
      ) {
        setMinutesLoading(false);
      }
    }
  }, [detail, minutesGuard]);

  const handleConcludeRoom = useCallback(async () => {
    if (!detail || detail.status !== 'active' || concluding) return;
    const targetRoomId = detail.id;
    setConcluding(true);
    setMinutesError(null);
    setCopiedMd(false);
    setCopiedSha(false);
    try {
      const trimmedNote = closingNote.trim();
      const res = await roundtablesApi.conclude(
        targetRoomId,
        trimmedNote ? { closingNote: trimmedNote } : {},
      );
      if (!mountedRef.current) return;
      syncSummaryIntoList(res.room);
      if (selectedIdRef.current !== targetRoomId) return;
      setDetail(res.room);
      setActionItemDelegations(
        Array.isArray(res.room.actionItemDelegations)
          ? res.room.actionItemDelegations
          : [],
      );
      setMinutesData(res.minutes);
      setMinutesPersisted(true);
      setMinutesSha(res.minutesSha256 || res.minutes.contentSha256);
      setMinutesView('structured');
      setMinutesOpen(true);
      setClosingNote('');
      message.success(
        bi(
          '圆桌已结案并生成 SHA-256 决议纪要。',
          'Roundtable concluded with SHA-256 decision minutes.',
        ),
      );
    } catch (err) {
      if (!mountedRef.current || selectedIdRef.current !== targetRoomId) return;
      showApiError(err, bi('结案生成纪要失败', 'Failed to conclude roundtable'));
    } finally {
      if (mountedRef.current && selectedIdRef.current === targetRoomId) {
        setConcluding(false);
      }
    }
  }, [bi, closingNote, concluding, detail, syncSummaryIntoList]);

  const handleDelegateActionItem = useCallback(
    async (item: RoundtableMinutesActionItemDto) => {
      if (!detail || !minutesData || !item.ownerEmployeeId) return;
      if (delegatingItemId) return;
      const targetRoomId = detail.id;
      const conclusionId = minutesSha || minutesData.contentSha256;
      if (!conclusionId) return;
      setDelegatingItemId(item.id);
      try {
        const res = await roundtablesApi.delegateActionItem(
          targetRoomId,
          conclusionId,
          item.id,
        );
        if (!mountedRef.current || selectedIdRef.current !== targetRoomId) {
          return;
        }
        setActionItemDelegations((prev) => {
          const rest = prev.filter((link) => link.actionItemId !== item.id);
          const existing = prev.find((link) => link.actionItemId === item.id);
          return [
            ...rest,
            {
              actionItemId: item.id,
              delegationId: res.delegationId,
              status: res.delegationStatus,
              projectId: res.projectId,
              turnId: existing?.turnId ?? item.sourceTurnId ?? null,
            },
          ];
        });
        message.success(
          res.alreadyDelegated
            ? t('roundtableDelegation.alreadyDelegatedToast')
            : t('roundtableDelegation.createdToast'),
        );
      } catch (err) {
        if (!mountedRef.current || selectedIdRef.current !== targetRoomId) {
          return;
        }
        showApiError(err, t('roundtableDelegation.convertFailed'));
      } finally {
        if (mountedRef.current && selectedIdRef.current === targetRoomId) {
          setDelegatingItemId(null);
        }
      }
    },
    [t, delegatingItemId, detail, minutesData, minutesSha],
  );

  const handleArchiveRoom = useCallback(async () => {
    if (!detail || detail.status === 'archived' || archiving) return;
    const targetRoomId = detail.id;
    setArchiving(true);
    try {
      const archived = await roundtablesApi.archive(targetRoomId);
      if (!mountedRef.current) return;
      syncSummaryIntoList(archived);
      if (selectedIdRef.current !== targetRoomId) return;
      setDetail(archived);
      setActionItemDelegations(
        Array.isArray(archived.actionItemDelegations)
          ? archived.actionItemDelegations
          : [],
      );
      message.success(bi('圆桌已归档。', 'Roundtable archived.'));
    } catch (err) {
      if (!mountedRef.current || selectedIdRef.current !== targetRoomId) return;
      showApiError(err, bi('归档失败', 'Failed to archive roundtable'));
    } finally {
      if (mountedRef.current && selectedIdRef.current === targetRoomId) {
        setArchiving(false);
      }
    }
  }, [archiving, bi, detail, syncSummaryIntoList]);

  const handleCopyMarkdown = useCallback(async () => {
    if (!minutesData?.markdown) return;
    const ok = await copyText(minutesData.markdown);
    if (ok) {
      setCopiedMd(true);
      if (copyMdTimerRef.current) clearTimeout(copyMdTimerRef.current);
      copyMdTimerRef.current = setTimeout(() => setCopiedMd(false), 2000);
      message.success(
        bi('已复制 Markdown 纪要到剪贴板。', 'Markdown minutes copied to clipboard.'),
      );
    } else {
      message.error(
        bi(
          '复制失败：浏览器剪贴板权限受限，请改用下载 .md 文件。',
          'Copy failed: clipboard access is blocked. Please download the .md file instead.',
        ),
      );
    }
  }, [bi, minutesData]);

  const handleCopySha = useCallback(async () => {
    const hash = minutesSha || minutesData?.contentSha256;
    if (!hash) return;
    const ok = await copyText(hash);
    if (ok) {
      setCopiedSha(true);
      if (copyShaTimerRef.current) clearTimeout(copyShaTimerRef.current);
      copyShaTimerRef.current = setTimeout(() => setCopiedSha(false), 2000);
      message.success(
        bi('已复制 SHA-256 校验和。', 'SHA-256 checksum copied.'),
      );
    } else {
      message.error(
        bi('复制 SHA-256 校验和失败。', 'Failed to copy SHA-256 checksum.'),
      );
    }
  }, [bi, minutesData, minutesSha]);

  const handleDownloadMarkdown = useCallback(() => {
    if (!minutesData?.markdown) return;
    const slug = sanitizeDownloadFilename(minutesData.title);
    const shortHash = (minutesSha || minutesData.contentSha256 || '').slice(
      0,
      10,
    );
    const filename = shortHash
      ? `roundtable-${slug}-${shortHash}.md`
      : `roundtable-${slug}.md`;
    triggerMarkdownDownload(filename, minutesData.markdown);
    message.success(
      bi(`已开始下载 ${filename}`, `Downloading ${filename}`),
    );
  }, [bi, minutesData, minutesSha]);

  const availableEmployeeOptions = useMemo(() => {
    const picked = new Set(createForm.participants.map((p) => p.employeeId));
    return employeeCatalog
      .filter((emp) => !picked.has(emp.id))
      .map((emp) => ({
        value: emp.id,
        label: emp.roleTitle ? `${emp.name} (${emp.roleTitle})` : emp.name,
      }));
  }, [createForm.participants, employeeCatalog]);

  const activeSha = minutesSha || minutesData?.contentSha256 || null;

  return (
    <PageCanvas testId="roundtable-room-page">
      <div className="acf-rt-page">
        <PageHeader
          title={bi('多员工技术圆桌', 'Structured Employee Roundtables')}
          description={bi(
            '面向故障处置、发布评审与安全核查的多数字员工结构化协作与 SHA-256 决议纪要。',
            'Multi-digital-employee roundtables for incident triage, release readiness, and security reviews with SHA-256 decision minutes.',
          )}
          extra={
            <Space wrap>
              <Button
                icon={<ReloadOutlined />}
                onClick={() => {
                  void loadRooms();
                  if (selectedId) void loadDetail(selectedId);
                }}
                loading={listLoading}
              >
                {bi('刷新', 'Refresh')}
              </Button>
              <Button
                type="primary"
                icon={<PlusOutlined />}
                onClick={handleOpenCreateModal}
                data-testid="create-roundtable-btn"
              >
                {bi('新建圆桌', 'New Roundtable')}
              </Button>
            </Space>
          }
        />

        <div className="acf-rt-workspace">
          {/* ── Left Sidebar: Roundtable Room List ── */}
          <section
            className="acf-section-block acf-section-block--plain"
            data-testid="roundtable-sidebar"
            style={{ minWidth: 0 }}
          >
            <div className="acf-section-block__header">
              <div className="acf-section-block__heading">
                <h3 className="acf-section-block__title">
                  {bi(`圆桌列表 (${total})`, `Roundtables (${total})`)}
                </h3>
                <p className="acf-section-block__desc">
                  {bi(
                    '按状态筛选进行中或已结案的技术评审室。',
                    'Filter active or concluded technical roundtable rooms.',
                  )}
                </p>
              </div>
            </div>
            <div className="acf-rt-sidebar-filters">
              <Segmented
                block
                size="small"
                value={statusFilter}
                onChange={(val) => setStatusFilter(val as StatusFilterValue)}
                options={[
                  { label: bi('全部', 'All'), value: 'all' },
                  { label: bi('进行中', 'Active'), value: 'active' },
                  { label: bi('已结案', 'Concluded'), value: 'concluded' },
                  { label: bi('归档', 'Archived'), value: 'archived' },
                ]}
              />
              <Input
                allowClear
                prefix={<SearchOutlined />}
                placeholder={bi(
                  '搜索标题、议题或数字员工...',
                  'Search title, topic, or employee...',
                )}
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                aria-label={bi('搜索圆桌', 'Search roundtables')}
              />
            </div>

            {listError ? (
              <StateError
                error={listError}
                onRetry={() => void loadRooms()}
              />
            ) : listLoading && rooms.length === 0 ? (
              <Skeleton active paragraph={{ rows: 5 }} />
            ) : filteredRooms.length === 0 ? (
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description={bi(
                  '暂无匹配的技术圆桌',
                  'No matching roundtable rooms',
                )}
              >
                <Button type="primary" size="small" onClick={handleOpenCreateModal}>
                  {bi('创建首个技术圆桌', 'Create First Roundtable')}
                </Button>
              </Empty>
            ) : (
              <div
                className="acf-rt-room-list"
                role="listbox"
                aria-label={bi('圆桌房间列表', 'Roundtable room list')}
              >
                {filteredRooms.map((room) => {
                  const isSelected = room.id === selectedId;
                  const roomRound = room.currentRound ?? 0;
                  const roomMaxRounds = room.maxRounds ?? 0;
                  const roomParticipants =
                    room.participantCount ??
                    (Array.isArray(room.participants) ? room.participants.length : 0);
                  const roomTurns = room.turnCount ?? 0;
                  return (
                    <button
                      key={room.id}
                      type="button"
                      role="option"
                      aria-selected={isSelected}
                      data-testid={`roundtable-room-item-${room.id}`}
                      className={`acf-rt-room-card${
                        isSelected ? ' acf-rt-room-card--selected' : ''
                      }`}
                      onClick={() => setSelectedId(room.id)}
                    >
                      <div className="acf-rt-room-card-top">
                        <Space size={4} wrap>
                          <Tag color={roomStatusTagColor(room.status)}>
                            {roomStatusLabel(room.status, bi)}
                          </Tag>
                          <Tag>{moderatorModeLabel(room.moderatorMode, bi)}</Tag>
                        </Space>
                        <span className="acf-rt-mono-pill">
                          {`R${roomRound}/${roomMaxRounds}`}
                        </span>
                      </div>
                      <div className="acf-rt-room-card-title">{room.title}</div>
                      <div className="acf-rt-room-card-topic">{room.topic}</div>
                      <div className="acf-rt-room-card-meta">
                        <span>
                          {bi(
                            `${roomParticipants} 位员工 · ${roomTurns} 条发言`,
                            `${roomParticipants} employees · ${roomTurns} turns`,
                          )}
                        </span>
                        <span>{formatShortTime(room.updatedAt)}</span>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </section>

          {/* ── Right Stage: Header + Sticky Dispatch Strip + Turn Thread + Composer ── */}
          <div className="acf-rt-stage" data-testid="roundtable-stage">
            {!selectedId ? (
              <div style={{ padding: '48px 24px' }}>
                <Empty
                  description={bi(
                    '请从左侧选择或新建一场技术圆桌。',
                    'Select an existing roundtable or create a new one.',
                  )}
                >
                  <Button
                    type="primary"
                    icon={<PlusOutlined />}
                    onClick={handleOpenCreateModal}
                  >
                    {bi('新建圆桌', 'New Roundtable')}
                  </Button>
                </Empty>
              </div>
            ) : detailError ? (
              <div style={{ padding: '24px' }}>
                <StateError
                  error={detailError}
                  onRetry={() => void loadDetail(selectedId)}
                />
              </div>
            ) : detailLoading && !detail ? (
              <div style={{ padding: '24px' }}>
                <Skeleton active paragraph={{ rows: 8 }} />
              </div>
            ) : detail ? (
              <>
                {/* ── Room Header ── */}
                <div className="acf-rt-room-header">
                  <div className="acf-rt-room-heading">
                    <div className="acf-rt-room-title-row">
                      <h2 className="acf-rt-room-title">{detail.title}</h2>
                      <Tag color={roomStatusTagColor(detail.status)}>
                        {roomStatusLabel(detail.status, bi)}
                      </Tag>
                      <Tag color="blue">
                        {moderatorModeLabel(detail.moderatorMode, bi)}
                      </Tag>
                      <span className="acf-rt-mono-pill">
                        {bi(
                          `轮次 ${detail.currentRound ?? 0} / ${detail.maxRounds ?? 0}`,
                          `Round ${detail.currentRound ?? 0} / ${detail.maxRounds ?? 0}`,
                        )}
                      </span>
                    </div>
                    <p className="acf-rt-room-topic">{detail.topic}</p>
                    <div className="acf-rt-room-timestamps">
                      <span>
                        <ClockCircleOutlined />{' '}
                        {bi('创建于', 'Created')}{' '}
                        {formatDateTime(detail.createdAt)}
                      </span>
                      {detail.concludedAt && (
                        <span>
                          <CheckCircleOutlined />{' '}
                          {bi('结案于', 'Concluded')}{' '}
                          {formatDateTime(detail.concludedAt)}
                        </span>
                      )}
                      {detail.minutesSha256 && (
                        <span className="acf-rt-mono-pill">
                          <SafetyCertificateOutlined />{' '}
                          {`sha256: ${formatShortSha256(detail.minutesSha256)}`}
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="acf-rt-room-actions">
                    {detail.status === 'active' ? (
                      <>
                        <Button
                          icon={<FileMarkdownOutlined />}
                          onClick={() => void handleOpenMinutesPreview()}
                          data-testid="preview-minutes-btn"
                        >
                          {bi('纪要预览', 'Preview Minutes')}
                        </Button>
                        <Tooltip
                          title={
                            canManage
                              ? undefined
                              : bi(
                                  '仅圆桌发起人或管理员可结案生成决议纪要。',
                                  'Only the room creator or an admin can conclude this roundtable.',
                                )
                          }
                        >
                          <Button
                            type="primary"
                            icon={<SafetyCertificateOutlined />}
                            onClick={() => void handleConcludeRoom()}
                            loading={concluding}
                            disabled={!canManage}
                            data-testid="conclude-roundtable-btn"
                          >
                            {bi('结案并生成纪要', 'Conclude & Minutes')}
                          </Button>
                        </Tooltip>
                      </>
                    ) : (
                      <Button
                        type="primary"
                        icon={<FileMarkdownOutlined />}
                        onClick={() => void handleOpenMinutesPreview()}
                        data-testid="view-minutes-btn"
                      >
                        {bi('查看决议纪要', 'Decision Minutes')}
                      </Button>
                    )}
                    {detail.status !== 'archived' && canManage && (
                      <Button
                        icon={<FolderOutlined />}
                        onClick={() => void handleArchiveRoom()}
                        loading={archiving}
                        data-testid="archive-roundtable-btn"
                      >
                        {bi('归档', 'Archive')}
                      </Button>
                    )}
                  </div>
                </div>

                {/* ── Sticky Participant Dispatch Strip ── */}
                <div
                  className="acf-rt-dispatch-strip"
                  data-testid="participant-dispatch-strip"
                  role="region"
                  aria-label={bi(
                    '参与数字员工调度状态条',
                    'Participant dispatch status strip',
                  )}
                >
                  <div className="acf-rt-dispatch-strip-head">
                    <span className="acf-rt-dispatch-strip-title">
                      {bi(
                        `参会座席实时调度 (${sortedParticipants.length})`,
                        `Participant Dispatch (${sortedParticipants.length})`,
                      )}
                    </span>
                    {focusedParticipant ? (
                      <Button
                        type="link"
                        size="small"
                        onClick={() => setFocusedEmployeeId(null)}
                        data-testid="clear-participant-filter-btn"
                      >
                        {bi('清除筛选', 'Clear Filter')}
                      </Button>
                    ) : (
                      <span className="acf-rt-form-hint">
                        {bi(
                          '点击员工胶囊筛选并高亮其发言',
                          'Click any pill to filter and highlight turns',
                        )}
                      </span>
                    )}
                  </div>

                  <div className="acf-rt-dispatch-pills">
                    {sortedParticipants.map((participant) => {
                      const effectiveStatus =
                        optimisticDispatch[participant.employeeId] ??
                        participant.dispatchStatus;
                      const isFocused =
                        focusedEmployeeId === participant.employeeId;
                      return (
                        <button
                          key={participant.employeeId}
                          type="button"
                          aria-pressed={isFocused}
                          data-testid={`dispatch-pill-${participant.employeeId}`}
                          data-dispatch-status={effectiveStatus}
                          className={[
                            'acf-rt-dispatch-pill',
                            `acf-rt-dispatch-pill--${effectiveStatus}`,
                            isFocused ? 'acf-rt-dispatch-pill--selected' : '',
                          ]
                            .filter(Boolean)
                            .join(' ')}
                          onClick={() =>
                            handleToggleParticipantFilter(participant.employeeId)
                          }
                        >
                          {renderDispatchIndicator(effectiveStatus)}
                          <span className="acf-rt-dispatch-name">
                            {participant.displayName}
                          </span>
                          <span className="acf-rt-dispatch-role">
                            {participant.roleLabel}
                          </span>
                          <span
                            className={`acf-rt-dispatch-state acf-rt-dispatch-state--${effectiveStatus}`}
                          >
                            {dispatchStatusLabel(effectiveStatus, bi)}
                          </span>
                          {participant.lastLatencyMs != null && (
                            <span
                              className="acf-rt-dispatch-latency"
                              data-testid={`dispatch-latency-${participant.employeeId}`}
                            >
                              {formatLatencyMs(participant.lastLatencyMs)}
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* ── Structured Turn Thread ── */}
                <div
                  className="acf-rt-thread"
                  data-testid="roundtable-turn-thread"
                  role="log"
                  aria-live="polite"
                >
                  {focusedParticipant && (
                    <div
                      className="acf-rt-filter-banner"
                      data-testid="participant-filter-banner"
                    >
                      <span>
                        {bi(
                          `已筛选并高亮 ${focusedParticipant.displayName} (${focusedParticipant.roleLabel}) 的发言：共 ${visibleTurns.length} 条`,
                          `Filtered and highlighted turns by ${focusedParticipant.displayName} (${focusedParticipant.roleLabel}): ${visibleTurns.length} shown`,
                        )}
                      </span>
                      <Button
                        size="small"
                        onClick={() => setFocusedEmployeeId(null)}
                      >
                        {bi('显示全部发言', 'Show All Turns')}
                      </Button>
                    </div>
                  )}

                  {roundGroups.length === 0 ? (
                    <Empty
                      image={Empty.PRESENTED_IMAGE_SIMPLE}
                      description={
                        focusedParticipant
                          ? bi(
                              `${focusedParticipant.displayName} 暂未发言。`,
                              `${focusedParticipant.displayName} has not spoken yet.`,
                            )
                          : bi('暂无讨论发言记录。', 'No roundtable turns yet.')
                      }
                    />
                  ) : (
                    roundGroups.map((group) => (
                      <div
                        key={group.roundNo}
                        className="acf-rt-round-group"
                        data-testid={`round-group-${group.roundNo}`}
                      >
                        <div className="acf-rt-round-divider">
                          <span
                            className="acf-rt-round-pill"
                            data-testid={`round-divider-${group.roundNo}`}
                          >
                            {group.roundNo === 0
                              ? bi('第 0 轮 · 开场议程', 'Round 0 · Opening')
                              : bi(`第 ${group.roundNo} 轮`, `Round ${group.roundNo}`)}
                          </span>
                        </div>

                        {group.turns.map((turn) => {
                          const linkedParticipant = turn.employeeId
                            ? participantByEmployeeId.get(turn.employeeId)
                            : undefined;
                          const isHighlighted =
                            focusedEmployeeId != null &&
                            turn.employeeId === focusedEmployeeId;

                          return (
                            <article
                              key={turn.id}
                              data-testid={`turn-card-${turn.id}`}
                              data-speaker-type={turn.speakerType}
                              data-stance={turn.stance}
                              data-highlighted={isHighlighted ? 'true' : 'false'}
                              className={[
                                'acf-rt-turn-card',
                                `acf-rt-turn-card--${turn.speakerType}`,
                                isHighlighted
                                  ? 'acf-rt-turn-card--highlighted'
                                  : '',
                              ]
                                .filter(Boolean)
                                .join(' ')}
                            >
                              <div className="acf-rt-turn-header">
                                <div className="acf-rt-turn-speaker">
                                  <span
                                    className={`acf-rt-turn-avatar acf-rt-turn-avatar--${turn.speakerType}`}
                                    aria-hidden="true"
                                  >
                                    {turn.speakerType === 'human' ? (
                                      <UserOutlined />
                                    ) : turn.speakerType === 'employee' ? (
                                      <RobotOutlined />
                                    ) : (
                                      <TeamOutlined />
                                    )}
                                  </span>
                                  <span className="acf-rt-turn-speaker-name">
                                    {turn.speakerLabel}
                                  </span>
                                  {linkedParticipant && (
                                    <Tag>{linkedParticipant.roleLabel}</Tag>
                                  )}
                                  <Tag>{speakerTypeLabel(turn.speakerType, bi)}</Tag>
                                </div>

                                <div className="acf-rt-turn-meta">
                                  <span
                                    className={`acf-rt-stance-badge acf-rt-stance--${turn.stance}`}
                                    data-testid={`turn-stance-${turn.id}`}
                                  >
                                    {stanceLabel(turn.stance, bi)}
                                  </span>
                                  <Tooltip title={formatDateTime(turn.createdAt)}>
                                    <span>{formatShortTime(turn.createdAt)}</span>
                                  </Tooltip>
                                </div>
                              </div>

                              <p className="acf-rt-turn-content">{turn.content}</p>

                              {turn.mentionedEmployeeIds.length > 0 && (
                                <div className="acf-rt-turn-mentions">
                                  {turn.mentionedEmployeeIds.map((empId) => {
                                    const target =
                                      participantByEmployeeId.get(empId);
                                    return (
                                      <span
                                        key={empId}
                                        className="acf-rt-turn-mention-tag"
                                      >
                                        {`@${target?.displayName ?? empId}`}
                                      </span>
                                    );
                                  })}
                                </div>
                              )}
                            </article>
                          );
                        })}
                      </div>
                    ))
                  )}
                  <div ref={threadEndRef} />
                </div>

                {/* ── @employee Composer ── */}
                <div className="acf-rt-composer" data-testid="roundtable-composer">
                  {detail.status !== 'active' ? (
                    <Alert
                      type="info"
                      showIcon
                      title={
                        detail.status === 'concluded'
                          ? bi(
                              '本场圆桌已结案，发言线程已锁定为只读。',
                              'This roundtable is concluded. The turn thread is read-only.',
                            )
                          : bi(
                              '本场圆桌已归档，发言线程已锁定为只读。',
                              'This roundtable is archived. The turn thread is read-only.',
                            )
                      }
                      action={
                        <Button
                          size="small"
                          type="primary"
                          onClick={() => void handleOpenMinutesPreview()}
                        >
                          {bi('打开决议纪要', 'Open Minutes')}
                        </Button>
                      }
                    />
                  ) : isMaxRoundsReached ? (
                    <Alert
                      type="warning"
                      showIcon
                      title={bi(
                        `已达到最大讨论轮次 (${detail.maxRounds ?? 0} 轮)，请结案并沉淀 SHA-256 决议纪要。`,
                        `Maximum round limit (${detail.maxRounds ?? 0}) reached. Conclude the roundtable to persist SHA-256 minutes.`,
                      )}
                      action={
                        canManage ? (
                          <Button
                            size="small"
                            type="primary"
                            onClick={() => void handleConcludeRoom()}
                            loading={concluding}
                          >
                            {bi('立即结案', 'Conclude Now')}
                          </Button>
                        ) : undefined
                      }
                    />
                  ) : (
                    <>
                      <div
                        className="acf-rt-mention-bar"
                        data-testid="mention-quick-insert-bar"
                      >
                        <span className="acf-rt-mention-bar-label">
                          {bi('快速 @ 点名', 'Quick @mention')}
                        </span>
                        {sortedParticipants.map((participant) => {
                          const isMentioned =
                            draftMentions.includes(participant.employeeId) ||
                            draftContent
                              .toLowerCase()
                              .includes(`@${participant.displayName.toLowerCase()}`);
                          return (
                            <button
                              key={participant.employeeId}
                              type="button"
                              disabled={sending}
                              data-testid={`mention-chip-${participant.employeeId}`}
                              className={`acf-rt-mention-chip${
                                isMentioned ? ' acf-rt-mention-chip--active' : ''
                              }`}
                              onClick={() => handleInsertMention(participant)}
                            >
                              {`@${participant.displayName}`}
                            </button>
                          );
                        })}
                      </div>

                      <Input.TextArea
                        rows={3}
                        maxLength={4000}
                        value={draftContent}
                        onChange={(e) => setDraftContent(e.target.value)}
                        onKeyDown={handleComposerKeyDown}
                        disabled={sending}
                        data-testid="composer-textarea"
                        placeholder={bi(
                          '输入技术问题、回滚验证项或使用 @员工名 点名发言（Cmd/Ctrl + Enter 发送）...',
                          'Enter a technical question, rollback check, or @employee mention (Cmd/Ctrl + Enter to send)...',
                        )}
                      />

                      <div className="acf-rt-composer-footer">
                        <div className="acf-rt-composer-controls">
                          <Text type="secondary" style={{ fontSize: 12 }}>
                            {bi('立场标记', 'Stance')}
                          </Text>
                          <Select
                            size="small"
                            style={{ width: 136 }}
                            value={draftStance}
                            onChange={(val) =>
                              setDraftStance(val as RoundtableTurnStance)
                            }
                            disabled={sending}
                            aria-label={bi('选择发言立场', 'Select turn stance')}
                            options={ROUNDTABLE_TURN_STANCES.map((st) => ({
                              value: st,
                              label: stanceLabel(st, bi),
                            }))}
                          />
                          <span className="acf-rt-shortcut-hint">
                            Cmd/Ctrl + Enter
                          </span>
                        </div>

                        <Button
                          type="primary"
                          icon={<SendOutlined />}
                          onClick={() => void handleSendMessage()}
                          loading={sending}
                          disabled={!draftContent.trim()}
                          data-testid="composer-send-btn"
                        >
                          {bi('发送并调度', 'Send & Dispatch')}
                        </Button>
                      </div>
                    </>
                  )}
                </div>
              </>
            ) : null}
          </div>
        </div>
      </div>

      {/* ── Create Roundtable Modal ── */}
      <Modal
        open={createOpen}
        title={bi('新建多员工技术圆桌', 'Create Structured Roundtable')}
        width={640}
        onCancel={() => !creating && setCreateOpen(false)}
        onOk={() => void handleCreateSubmit()}
        okText={bi('创建并开场', 'Create & Open')}
        cancelText={bi('取消', 'Cancel')}
        confirmLoading={creating}
        okButtonProps={{
          'data-testid': 'create-roundtable-submit-btn',
        }}
        destroyOnHidden
      >
        <div className="acf-rt-form-grid" data-testid="create-roundtable-form">
          <div className="acf-rt-form-field">
            <label className="acf-rt-form-label" htmlFor="acf-rt-title-input">
              {bi('圆桌标题', 'Roundtable Title')} *
            </label>
            <Input
              id="acf-rt-title-input"
              maxLength={200}
              value={createForm.title}
              onChange={(e) =>
                setCreateForm((prev) => ({ ...prev, title: e.target.value }))
              }
              placeholder={bi(
                '例如：核心支付网关 v4.8 灰度切流与回滚评审',
                'e.g. Payment Gateway v4.8 Canary Cutover & Rollback Review',
              )}
              data-testid="create-title-input"
            />
          </div>

          <div className="acf-rt-form-field">
            <label className="acf-rt-form-label" htmlFor="acf-rt-topic-input">
              {bi('技术议题与验收上下文', 'Technical Topic & Review Scope')} *
            </label>
            <Input.TextArea
              id="acf-rt-topic-input"
              rows={3}
              maxLength={4000}
              value={createForm.topic}
              onChange={(e) =>
                setCreateForm((prev) => ({ ...prev, topic: e.target.value }))
              }
              placeholder={bi(
                '描述故障现象、变更影响面、安全边界或需达成的技术结论...',
                'Describe incident symptoms, blast radius, security constraints, or decisions needed...',
              )}
              data-testid="create-topic-input"
            />
          </div>

          <div className="acf-rt-form-field">
            <span className="acf-rt-form-label">
              {bi('主持调度模式', 'Moderator Mode')}
            </span>
            <Segmented
              block
              value={createForm.moderatorMode}
              onChange={(val) =>
                setCreateForm((prev) => ({
                  ...prev,
                  moderatorMode: val as RoundtableModeratorMode,
                }))
              }
              options={ROUNDTABLE_MODERATOR_MODES.map((mode) => ({
                value: mode,
                label: moderatorModeLabel(mode, bi),
              }))}
            />
            <span className="acf-rt-form-hint">
              {moderatorModeDescription(createForm.moderatorMode, bi)}
            </span>
          </div>

          <Space size={16} wrap style={{ width: '100%' }}>
            <div className="acf-rt-form-field" style={{ minWidth: 180 }}>
              <label
                className="acf-rt-form-label"
                htmlFor="acf-rt-max-rounds-input"
              >
                {bi(
                  `最大轮次 (${ROUNDTABLE_MIN_ROUNDS}-${ROUNDTABLE_MAX_ROUNDS})`,
                  `Max Rounds (${ROUNDTABLE_MIN_ROUNDS}-${ROUNDTABLE_MAX_ROUNDS})`,
                )}
              </label>
              <InputNumber
                id="acf-rt-max-rounds-input"
                min={ROUNDTABLE_MIN_ROUNDS}
                max={ROUNDTABLE_MAX_ROUNDS}
                value={createForm.maxRounds}
                onChange={(val) =>
                  setCreateForm((prev) => ({
                    ...prev,
                    maxRounds:
                      typeof val === 'number'
                        ? val
                        : ROUNDTABLE_DEFAULT_MAX_ROUNDS,
                  }))
                }
                style={{ width: '100%' }}
                data-testid="create-max-rounds-input"
              />
            </div>

            {projectCatalog.length > 0 && (
              <div className="acf-rt-form-field" style={{ flex: '1 1 220px' }}>
                <span className="acf-rt-form-label">
                  {bi('关联项目（可选）', 'Linked Project (Optional)')}
                </span>
                <Select
                  allowClear
                  placeholder={bi('选择所属项目', 'Select project')}
                  value={createForm.projectId}
                  onChange={(val) =>
                    setCreateForm((prev) => ({ ...prev, projectId: val }))
                  }
                  options={projectCatalog.map((p) => ({
                    value: p.id,
                    label: p.name,
                  }))}
                />
              </div>
            )}
          </Space>

          <div className="acf-rt-form-field">
            <div className="acf-rt-form-label-row">
              <span className="acf-rt-form-label">
                {bi(
                  `参会数字员工 (${ROUNDTABLE_MIN_PARTICIPANTS}-${ROUNDTABLE_MAX_PARTICIPANTS} 位)`,
                  `Digital Employee Participants (${ROUNDTABLE_MIN_PARTICIPANTS}-${ROUNDTABLE_MAX_PARTICIPANTS})`,
                )}{' '}
                *
              </span>
              <span className="acf-rt-mono-pill">
                {`${createForm.participants.length} / ${ROUNDTABLE_MAX_PARTICIPANTS}`}
              </span>
            </div>

            <Select
              showSearch
              optionFilterProp="label"
              value={null}
              placeholder={
                availableEmployeeOptions.length > 0
                  ? bi(
                      '从数字员工库添加参会成员...',
                      'Add digital employee from catalog...',
                    )
                  : bi(
                      '暂无更多可选数字员工',
                      'No additional digital employees available',
                    )
              }
              disabled={
                createForm.participants.length >= ROUNDTABLE_MAX_PARTICIPANTS ||
                availableEmployeeOptions.length === 0
              }
              onChange={(val: string) => {
                if (val) handleAddParticipantFromCatalog(val);
              }}
              options={availableEmployeeOptions}
              data-testid="create-participant-select"
            />

            {createForm.participants.length > 0 && (
              <div className="acf-rt-participant-rows">
                {createForm.participants.map((row) => (
                  <div
                    key={row.employeeId}
                    className="acf-rt-participant-row"
                    data-testid={`create-participant-row-${row.employeeId}`}
                  >
                    <div className="acf-rt-participant-emp">
                      <span className="acf-rt-participant-emp-name">
                        {row.displayName}
                      </span>
                      <span className="acf-rt-participant-emp-id">
                        {row.employeeId}
                      </span>
                    </div>
                    <Input
                      size="small"
                      maxLength={80}
                      value={row.roleLabel}
                      onChange={(e) =>
                        handleUpdateParticipantRole(
                          row.employeeId,
                          e.target.value,
                        )
                      }
                      placeholder={bi(
                        '角色标签（如 SRE Lead）',
                        'Role label (e.g. SRE Lead)',
                      )}
                      aria-label={bi(
                        `${row.displayName} 的角色标签`,
                        `Role label for ${row.displayName}`,
                      )}
                      data-testid={`participant-role-input-${row.employeeId}`}
                    />
                    <Button
                      size="small"
                      type="text"
                      danger
                      icon={<DeleteOutlined />}
                      onClick={() => handleRemoveParticipant(row.employeeId)}
                      aria-label={bi(
                        `移除 ${row.displayName}`,
                        `Remove ${row.displayName}`,
                      )}
                    />
                  </div>
                ))}
              </div>
            )}

            {createForm.participants.length < ROUNDTABLE_MIN_PARTICIPANTS && (
              <span className="acf-rt-form-hint">
                {bi(
                  `请至少添加 ${ROUNDTABLE_MIN_PARTICIPANTS} 位数字员工并配置各岗位角色标签。`,
                  `Add at least ${ROUNDTABLE_MIN_PARTICIPANTS} digital employees with role labels.`,
                )}
              </span>
            )}
          </div>
        </div>
      </Modal>

      {/* ── Conclude & SHA-256 Decision Minutes Drawer ── */}
      <Drawer
        open={minutesOpen}
        onClose={() => setMinutesOpen(false)}
        size={680}
        title={
          <Space>
            <SafetyCertificateOutlined />
            <span>
              {bi('SHA-256 技术决议纪要', 'SHA-256 Decision Minutes')}
            </span>
          </Space>
        }
        data-testid="decision-minutes-drawer"
      >
        {minutesError ? (
          <StateError
            error={minutesError}
            onRetry={() => void handleOpenMinutesPreview()}
          />
        ) : minutesLoading && !minutesData ? (
          <Skeleton active paragraph={{ rows: 10 }} />
        ) : minutesData ? (
          <div className="acf-rt-minutes-stack">
            <div className="acf-rt-minutes-toolbar">
              <Space wrap size={8}>
                <Tag color={minutesPersisted ? 'success' : 'processing'}>
                  {minutesPersisted
                    ? bi('已落库归档', 'Persisted')
                    : bi('实时草案预览', 'Live Draft Preview')}
                </Tag>
                {minutesData.scrubbed && (
                  <Tag icon={<CheckCircleOutlined />} color="cyan">
                    {bi('敏感信息已脱敏', 'Scrubbed')}
                  </Tag>
                )}
                {activeSha && (
                  <Tooltip
                    title={bi(
                      `点击复制完整 SHA-256: ${activeSha}`,
                      `Click to copy full SHA-256: ${activeSha}`,
                    )}
                  >
                    <button
                      type="button"
                      className="acf-rt-sha-badge"
                      onClick={() => void handleCopySha()}
                      data-testid="minutes-sha256-badge"
                    >
                      {copiedSha ? (
                        <CheckOutlined />
                      ) : (
                        <SafetyCertificateOutlined />
                      )}
                      <span>{`SHA-256: ${formatShortSha256(activeSha)}`}</span>
                    </button>
                  </Tooltip>
                )}
              </Space>

              <Space wrap>
                <Button
                  size="small"
                  icon={copiedMd ? <CheckOutlined /> : <CopyOutlined />}
                  onClick={() => void handleCopyMarkdown()}
                  data-testid="minutes-copy-md-btn"
                >
                  {copiedMd
                    ? bi('已复制', 'Copied')
                    : bi('复制 Markdown', 'Copy Markdown')}
                </Button>
                <Button
                  size="small"
                  type="primary"
                  icon={<DownloadOutlined />}
                  onClick={handleDownloadMarkdown}
                  data-testid="minutes-download-md-btn"
                >
                  {bi('下载 .md', 'Download .md')}
                </Button>
              </Space>
            </div>

            {!minutesPersisted && detail?.status === 'active' && canManage && (
              <div className="acf-rt-minutes-section">
                <span className="acf-rt-form-label">
                  {bi(
                    '结案补充说明（可选，写入正式纪要）',
                    'Closing Note (Optional, recorded in persisted minutes)',
                  )}
                </span>
                <Space.Compact style={{ width: '100%' }}>
                  <Input
                    value={closingNote}
                    onChange={(e) => setClosingNote(e.target.value)}
                    placeholder={bi(
                      '例如：同意按金丝雀 10% 窗口推进，若 P99 > 400ms 自动回滚',
                      'e.g. Proceed with 10% canary window; auto-rollback if P99 > 400ms',
                    )}
                    data-testid="conclude-closing-note-input"
                  />
                  <Button
                    type="primary"
                    loading={concluding}
                    onClick={() => void handleConcludeRoom()}
                    data-testid="drawer-conclude-btn"
                  >
                    {bi('正式结案', 'Conclude & Persist')}
                  </Button>
                </Space.Compact>
              </div>
            )}

            <div className="acf-rt-room-timestamps">
              <span>
                {bi('完成轮次：', 'Rounds completed: ')}
                <strong>{minutesData.roundsCompleted}</strong>
              </span>
              <span>
                {bi('模式：', 'Mode: ')}
                {moderatorModeLabel(minutesData.moderatorMode, bi)}
              </span>
              <span>
                {bi('生成于：', 'Generated: ')}
                {formatDateTime(minutesData.generatedAt)}
              </span>
            </div>

            <Segmented
              value={minutesView}
              onChange={(val) =>
                setMinutesView(val as 'structured' | 'markdown')
              }
              options={[
                { label: bi('结构化决议', 'Structured'), value: 'structured' },
                { label: bi('Markdown 原文', 'Raw Markdown'), value: 'markdown' },
              ]}
            />

            {minutesView === 'structured' ? (
              <>
                <section
                  className="acf-rt-minutes-section"
                  data-testid="minutes-summary-section"
                >
                  <h3 className="acf-rt-minutes-section-title">
                    {bi('决议摘要', 'Summary')}
                  </h3>
                  <p className="acf-rt-minutes-summary">{minutesData.summary}</p>
                </section>

                <section
                  className="acf-rt-minutes-section"
                  data-testid="minutes-consensus-section"
                >
                  <h3 className="acf-rt-minutes-section-title">
                    {bi(
                      `共识结论 (${minutesData.consensus.length})`,
                      `Consensus (${minutesData.consensus.length})`,
                    )}
                  </h3>
                  {minutesData.consensus.length > 0 ? (
                    <ul className="acf-rt-minutes-list">
                      {minutesData.consensus.map((item, idx) => (
                        <li key={idx}>{item}</li>
                      ))}
                    </ul>
                  ) : (
                    <span className="acf-rt-minutes-empty">
                      {bi('暂无记录的共识项。', 'No consensus items recorded.')}
                    </span>
                  )}
                </section>

                <section
                  className="acf-rt-minutes-section"
                  data-testid="minutes-dissents-section"
                >
                  <h3 className="acf-rt-minutes-section-title">
                    {bi(
                      `分歧意见 (${minutesData.dissents.length})`,
                      `Dissents (${minutesData.dissents.length})`,
                    )}
                  </h3>
                  {minutesData.dissents.length > 0 ? (
                    <ul className="acf-rt-minutes-list">
                      {minutesData.dissents.map((item, idx) => (
                        <li key={idx}>{item}</li>
                      ))}
                    </ul>
                  ) : (
                    <span className="acf-rt-minutes-empty">
                      {bi('暂无分歧意见。', 'No dissents recorded.')}
                    </span>
                  )}
                </section>

                <section
                  className="acf-rt-minutes-section"
                  data-testid="minutes-risks-section"
                >
                  <h3 className="acf-rt-minutes-section-title">
                    <ExclamationCircleOutlined />{' '}
                    {bi(
                      `识别风险 (${minutesData.risks.length})`,
                      `Risks (${minutesData.risks.length})`,
                    )}
                  </h3>
                  {minutesData.risks.length > 0 ? (
                    <ul className="acf-rt-minutes-list">
                      {minutesData.risks.map((item, idx) => (
                        <li key={idx}>{item}</li>
                      ))}
                    </ul>
                  ) : (
                    <span className="acf-rt-minutes-empty">
                      {bi('暂无待跟踪风险。', 'No risks recorded.')}
                    </span>
                  )}
                </section>

                <section
                  className="acf-rt-minutes-section"
                  data-testid="minutes-actions-section"
                >
                  <h3 className="acf-rt-minutes-section-title">
                    {bi(
                      `行动项 (${minutesData.actionItems.length})`,
                      `Action Items (${minutesData.actionItems.length})`,
                    )}
                  </h3>
                  {minutesData.actionItems.length > 0 ? (
                    <div className="acf-rt-action-list">
                      {minutesData.actionItems.map((item) => {
                        const link = actionItemDelegations.find(
                          (entry) => entry.actionItemId === item.id,
                        );
                        const canConvert =
                          Boolean(item.ownerEmployeeId) &&
                          detail?.status !== 'active';
                        return (
                          <div
                            key={item.id}
                            className="acf-rt-action-item"
                            data-testid={`action-item-row-${item.id}`}
                          >
                            <span className="acf-rt-action-title">
                              {item.title}
                            </span>
                            <Space size={6} wrap>
                              <Tag>{item.ownerLabel}</Tag>
                              <span
                                className={`acf-rt-priority-badge acf-rt-priority--${item.priority}`}
                              >
                                {priorityLabel(item.priority, bi)}
                              </span>
                              {link ? (
                                <>
                                  <Tag
                                    color="blue"
                                    data-testid={`action-item-delegated-${item.id}`}
                                  >
                                    {t('roundtableDelegation.delegatedBadge')} ·{' '}
                                    {delegationStatusLabel(
                                      String(link.status),
                                      t,
                                    )}
                                  </Tag>
                                  <Button
                                    size="small"
                                    type="link"
                                    style={{ minHeight: 24, minWidth: 24 }}
                                    data-testid={`action-item-view-delegation-${item.id}`}
                                    onClick={() =>
                                      navigate(
                                        `/employee-delegations?delegationId=${encodeURIComponent(link.delegationId)}&box=all`,
                                      )
                                    }
                                  >
                                    {t('roundtableDelegation.viewDelegation')}
                                  </Button>
                                </>
                              ) : canConvert ? (
                                <Button
                                  size="small"
                                  type="primary"
                                  ghost
                                  loading={delegatingItemId === item.id}
                                  disabled={delegatingItemId !== null}
                                  style={{ minHeight: 24, minWidth: 24 }}
                                  data-testid={`action-item-delegate-${item.id}`}
                                  onClick={() =>
                                    void handleDelegateActionItem(item)
                                  }
                                >
                                  {t('roundtableDelegation.convertAction')}
                                </Button>
                              ) : null}
                            </Space>
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    <span className="acf-rt-minutes-empty">
                      {bi('暂无行动项。', 'No action items recorded.')}
                    </span>
                  )}
                </section>

                {minutesData.participantStats.length > 0 && (
                  <section className="acf-rt-minutes-section">
                    <h3 className="acf-rt-minutes-section-title">
                      {bi('参会员工统计', 'Participant Summary')}
                    </h3>
                    <div className="acf-rt-stats-table-wrap">
                      <table className="acf-rt-stats-table">
                        <thead>
                          <tr>
                            <th>{bi('数字员工', 'Employee')}</th>
                            <th>{bi('角色', 'Role')}</th>
                            <th>{bi('发言', 'Turns')}</th>
                            <th>{bi('支持/关切/建议', 'Sup/Con/Prop')}</th>
                            <th>{bi('延迟', 'Latency')}</th>
                          </tr>
                        </thead>
                        <tbody>
                          {minutesData.participantStats.map((stat) => (
                            <tr key={stat.employeeId}>
                              <td>{stat.displayName}</td>
                              <td>{stat.roleLabel}</td>
                              <td>{stat.turnCount}</td>
                              <td>{`${stat.stances.support} / ${stat.stances.concern} / ${stat.stances.proposal}`}</td>
                              <td>{formatLatencyMs(stat.lastLatencyMs)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </section>
                )}
              </>
            ) : (
              <pre
                className="acf-rt-minutes-raw"
                data-testid="minutes-raw-markdown"
              >
                {minutesData.markdown}
              </pre>
            )}
          </div>
        ) : null}
      </Drawer>
    </PageCanvas>
  );
}

export default RoundtableRoomPage;
