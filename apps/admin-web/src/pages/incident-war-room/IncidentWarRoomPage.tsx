// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 2338 > 900、IncidentWarRoomPage@L416 函数体 2089 行 > 300）；拆分属独立重构任务，先登记 ALLOW 豁免。
/**
 * Incident War-Room & Auto-Postmortem Command Page (`/incident-war-room`).
 *
 * Connects end-to-end with Wave 56 `/api/incident-war-room`:
 * - Active SEV War-Room Board with status & severity filters, KPI strip
 *   (Open SEV1/2, Mitigating, Resolved, Open Action Items), and Create War-Room modal.
 * - War-Room Detail & Timeline Workbench: linked operational resources chips
 *   (executions, sessions, orchestration runs, SOPs, digital employees),
 *   live status transition bar (`open -> mitigating -> monitoring -> resolved`),
 *   interactive engineering Action-Items checklist (`sop|monitor|patch|config`),
 *   and chronological Timeline Event log with quick "Append Event" composer
 *   (`triage|mitigation|decision|note`).
 * - One-Click Auto-Postmortem Drawer (`POST /incident-war-room/:id/postmortem`)
 *   with deterministic scrubbed Markdown preview, SHA-256 checksum badge,
 *   honest `copyText` clipboard copy, and `.md` archive download.
 */
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { Link } from 'react-router-dom';
import {
  Alert,
  Button,
  Checkbox,
  Col,
  Drawer,
  Empty,
  Input,
  Modal,
  Row,
  Segmented,
  Select,
  Skeleton,
  Space,
  Tag,
  Tooltip,
  Typography,
} from 'antd';
import {
  AlertOutlined,
  CheckCircleOutlined,
  CheckOutlined,
  ClockCircleOutlined,
  CopyOutlined,
  DeleteOutlined,
  DownloadOutlined,
  EditOutlined,
  FileMarkdownOutlined,
  FireOutlined,
  LinkOutlined,
  LockOutlined,
  PlusOutlined,
  ReloadOutlined,
  SafetyCertificateOutlined,
  SearchOutlined,
  SendOutlined,
  ToolOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';

import {
  INCIDENT_ACTION_ITEM_KINDS,
  INCIDENT_SEVERITIES,
  INCIDENT_WAR_ROOM_STATUSES,
  QUICK_APPEND_EVENT_KINDS,
  incidentWarRoomApi,
  type CreateIncidentWarRoomPayload,
  type IncidentActionItemDto,
  type IncidentActionItemInput,
  type IncidentActionItemKind,
  type IncidentPostmortemExportDto,
  type IncidentSeverity,
  type IncidentWarRoomDetailDto,
  type IncidentWarRoomDto,
  type IncidentWarRoomStatus,
  type QuickAppendEventKind,
  type UpdateIncidentWarRoomPayload,
} from '../../api/incidentWarRoom';
import { employeesApi } from '../../api/employees';
import { projectsApi } from '../../api/projects';
import { sopsApi } from '../../api/sops';
import PageHeader from '../../components/PageHeader';
import StateError from '../../components/StateError';
import {
  MetricTile,
  PageCanvas,
  SectionBlock,
} from '../../components/ui/page-kit';
import { isAdminUser, useAuthStore } from '../../store/auth';
import { copyText } from '../../utils/clipboard';
import { showApiError } from '../../utils/error';
import { useRaceGuard } from '../../utils/raceGuard';
import { formatDateTime, formatShortTime } from '../../utils/timeFormat';
import { message } from '../../utils/toast';
import {
  actionItemKindLabel,
  actionKindTagColor,
  canManageWarRoom,
  computeWarRoomKpis,
  eventKindLabel,
  eventKindTagColor,
  formatShortId,
  formatShortSha256,
  parseResourceIdList,
  sanitizeDownloadFilename,
  severityLabel,
  severityToneClass,
  sortEventsChronologically,
  statusLabel,
  statusStepLabel,
  statusTagColor,
  type BiFn,
  type SeverityFilterValue,
  type StatusFilterValue,
} from './incidentWarRoomTypes';
import './incident-war-room.css';

const { Text } = Typography;

interface EntityOption {
  id: string;
  name: string;
}

interface WarRoomFormState {
  title: string;
  severity: IncidentSeverity;
  projectId: string | undefined;
  summary: string;
  initialEventDetail: string;
  executionIdsText: string;
  sessionIdsText: string;
  orchestrationRunIdsText: string;
  linkedSopIds: string[];
  participatingEmployeeIds: string[];
}

function createInitialFormState(): WarRoomFormState {
  return {
    title: '',
    severity: 'SEV2',
    projectId: undefined,
    summary: '',
    initialEventDetail: '',
    executionIdsText: '',
    sessionIdsText: '',
    orchestrationRunIdsText: '',
    linkedSopIds: [],
    participatingEmployeeIds: [],
  };
}

function formStateFromRoom(room: IncidentWarRoomDto): WarRoomFormState {
  return {
    title: typeof room?.title === 'string' ? room.title : '',
    severity: room?.severity ?? 'SEV2',
    projectId: room?.projectId ?? undefined,
    summary: typeof room?.summary === 'string' ? room.summary : '',
    initialEventDetail: '',
    executionIdsText: (Array.isArray(room?.linkedExecutionIds) ? room.linkedExecutionIds : []).join(', '),
    sessionIdsText: (Array.isArray(room?.linkedSessionIds) ? room.linkedSessionIds : []).join(', '),
    orchestrationRunIdsText: (Array.isArray(room?.linkedOrchestrationRunIds) ? room.linkedOrchestrationRunIds : []).join(', '),
    linkedSopIds: Array.isArray(room?.linkedSopIds) ? [...room.linkedSopIds] : [],
    participatingEmployeeIds: Array.isArray(room?.participatingEmployeeIds) ? [...room.participatingEmployeeIds] : [],
  };
}

function triggerMarkdownDownload(content: string, filename: string): void {
  const blob = new Blob([content], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.rel = 'noopener';
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  URL.revokeObjectURL(url);
}

/** Render inline markdown bold (`**...**`) and inline code (`` `...` ``) safely as React nodes. */
function renderInlineMarkdown(text: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  const tokenRe = /(`[^`]+`|\*\*[^*]+\*\*)/g;
  let cursor = 0;
  let match: RegExpExecArray | null = tokenRe.exec(text);
  let keyIdx = 0;

  while (match !== null) {
    if (match.index > cursor) {
      nodes.push(text.slice(cursor, match.index));
    }
    const token = match[0];
    if (token.startsWith('`') && token.endsWith('`')) {
      nodes.push(
        <code key={`code-${keyIdx++}`} className="acf-war-pm-inline-code">
          {token.slice(1, -1)}
        </code>,
      );
    } else if (token.startsWith('**') && token.endsWith('**')) {
      nodes.push(<strong key={`b-${keyIdx++}`}>{token.slice(2, -2)}</strong>);
    } else {
      nodes.push(token);
    }
    cursor = match.index + token.length;
    match = tokenRe.exec(text);
  }

  if (cursor < text.length) {
    nodes.push(text.slice(cursor));
  }
  return nodes;
}

function parseTableRow(line: string | null | undefined): string[] {
  const safe = typeof line === 'string' ? line : '';
  const trimmed = safe.trim().replace(/^\|/, '').replace(/\|$/, '');
  return trimmed.split('|').map((cell) => cell.trim());
}

function isTableSeparatorLine(line: string | null | undefined): boolean {
  const trimmed = typeof line === 'string' ? line.trim() : '';
  if (!trimmed.includes('-')) return false;
  return /^\|?[\s:|-]+\|?$/.test(trimmed);
}

/**
 * Deterministic, XSS-safe Markdown preview for scrubbed auto-postmortem reports.
 * Avoids raw HTML injection (`dangerouslySetInnerHTML`) by constructing React elements.
 */
function SafeMarkdownPreview({ markdown }: { markdown: string | null | undefined }) {
  const blocks = useMemo(() => {
    const safeMarkdown = typeof markdown === 'string' ? markdown : '';
    const lines = safeMarkdown.replace(/\r\n/g, '\n').split('\n');
    const elements: ReactNode[] = [];
    let i = 0;
    let keyIdx = 0;

    while (i < lines.length) {
      const line = lines[i];
      const trimmed = line.trim();

      if (!trimmed) {
        i += 1;
        continue;
      }

      // Fenced code block
      if (trimmed.startsWith('```')) {
        const codeLines: string[] = [];
        i += 1;
        while (i < lines.length && !lines[i].trim().startsWith('```')) {
          codeLines.push(lines[i]);
          i += 1;
        }
        if (i < lines.length) i += 1;
        elements.push(
          <pre key={`code-${keyIdx++}`} className="acf-war-pm-code">
            <code>{codeLines.join('\n')}</code>
          </pre>,
        );
        continue;
      }

      // Headings
      if (trimmed.startsWith('### ')) {
        elements.push(
          <h4 key={`h3-${keyIdx++}`} className="acf-war-pm-h3">
            {renderInlineMarkdown(trimmed.slice(4))}
          </h4>,
        );
        i += 1;
        continue;
      }
      if (trimmed.startsWith('## ')) {
        elements.push(
          <h3 key={`h2-${keyIdx++}`} className="acf-war-pm-h2">
            {renderInlineMarkdown(trimmed.slice(3))}
          </h3>,
        );
        i += 1;
        continue;
      }
      if (trimmed.startsWith('# ')) {
        elements.push(
          <h2 key={`h1-${keyIdx++}`} className="acf-war-pm-h1">
            {renderInlineMarkdown(trimmed.slice(2))}
          </h2>,
        );
        i += 1;
        continue;
      }

      // Blockquote
      if (trimmed.startsWith('>')) {
        const quoteLines: string[] = [];
        while (i < lines.length && lines[i].trim().startsWith('>')) {
          quoteLines.push(lines[i].trim().replace(/^>\s?/, ''));
          i += 1;
        }
        elements.push(
          <blockquote key={`q-${keyIdx++}`} className="acf-war-pm-quote">
            {renderInlineMarkdown(quoteLines.join(' '))}
          </blockquote>,
        );
        continue;
      }

      // Pipe table
      if (
        trimmed.includes('|') &&
        i + 1 < lines.length &&
        isTableSeparatorLine(lines[i + 1])
      ) {
        const headers = parseTableRow(trimmed);
        i += 2;
        const rows: string[][] = [];
        while (
          i < lines.length &&
          lines[i].trim().includes('|') &&
          lines[i].trim().length > 0
        ) {
          rows.push(parseTableRow(lines[i]));
          i += 1;
        }
        elements.push(
          <div key={`tbl-${keyIdx++}`} className="acf-war-pm-table-wrap">
            <table className="acf-war-pm-table">
              <thead>
                <tr>
                  {headers.map((h, idx) => (
                    <th key={`th-${idx}`}>{renderInlineMarkdown(h)}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((row, rIdx) => (
                  <tr key={`tr-${rIdx}`}>
                    {headers.map((_, cIdx) => (
                      <td key={`td-${rIdx}-${cIdx}`}>
                        {renderInlineMarkdown(row[cIdx] ?? '')}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>,
        );
        continue;
      }

      // Unordered / checklist list
      if (/^[-*]\s+/.test(trimmed)) {
        const listItems: string[] = [];
        while (i < lines.length && /^[-*]\s+/.test(lines[i].trim())) {
          listItems.push(lines[i].trim().replace(/^[-*]\s+/, ''));
          i += 1;
        }
        elements.push(
          <ul key={`ul-${keyIdx++}`} className="acf-war-pm-list">
            {listItems.map((itemText, idx) => {
              const checked = /^\[[xX]\]\s+/.test(itemText);
              const unchecked = /^\[\s\]\s+/.test(itemText);
              const clean =
                checked || unchecked ? itemText.slice(4) : itemText;
              return (
                <li key={`li-${idx}`}>
                  {checked ? '☑ ' : unchecked ? '☐ ' : ''}
                  {renderInlineMarkdown(clean)}
                </li>
              );
            })}
          </ul>,
        );
        continue;
      }

      // Paragraph
      const paraLines: string[] = [trimmed];
      i += 1;
      while (
        i < lines.length &&
        lines[i].trim().length > 0 &&
        !lines[i].trim().startsWith('#') &&
        !lines[i].trim().startsWith('```') &&
        !lines[i].trim().startsWith('>') &&
        !/^[-*]\s+/.test(lines[i].trim())
      ) {
        paraLines.push(lines[i].trim());
        i += 1;
      }
      elements.push(
        <p key={`p-${keyIdx++}`} className="acf-war-pm-p">
          {renderInlineMarkdown(paraLines.join(' '))}
        </p>,
      );
    }

    return elements;
  }, [markdown]);

  return (
    <div
      className="acf-war-pm-preview"
      data-testid="war-room-postmortem-preview"
    >
      {blocks}
    </div>
  );
}

export function IncidentWarRoomPage() {
  const { i18n } = useTranslation();
  const isZh = (i18n.resolvedLanguage ?? i18n.language ?? 'zh')
    .toLowerCase()
    .startsWith('zh');
  const bi: BiFn = useCallback(
    (zh: string, en: string) => (isZh ? zh : en),
    [isZh],
  );

  const user = useAuthStore((s) => s.user);
  const isAdmin = isAdminUser(user);

  // Board list state
  const [rooms, setRooms] = useState<IncidentWarRoomDto[]>([]);
  const [total, setTotal] = useState(0);
  const [listLoading, setListLoading] = useState(false);
  const [listError, setListError] = useState<unknown>(null);

  // Board filters
  const [statusFilter, setStatusFilter] = useState<StatusFilterValue>('all');
  const [severityFilter, setSeverityFilter] =
    useState<SeverityFilterValue>('all');
  const [searchQuery, setSearchQuery] = useState('');

  // Selected war-room detail workbench state
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<IncidentWarRoomDetailDto | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<unknown>(null);

  // Optional entity enrichment (fail-open)
  const [projects, setProjects] = useState<EntityOption[]>([]);
  const [employees, setEmployees] = useState<EntityOption[]>([]);
  const [sops, setSops] = useState<EntityOption[]>([]);

  // Create / Edit modal state
  const [modalOpen, setModalOpen] = useState(false);
  const [editingRoom, setEditingRoom] = useState<IncidentWarRoomDto | null>(
    null,
  );
  const [formState, setFormState] = useState<WarRoomFormState>(() =>
    createInitialFormState(),
  );
  const [formSaving, setFormSaving] = useState(false);

  // Status transition state
  const [statusNote, setStatusNote] = useState('');
  const [statusUpdating, setStatusUpdating] = useState(false);

  // Action items state
  const [actionMutating, setActionMutating] = useState(false);
  const [newActionKind, setNewActionKind] =
    useState<IncidentActionItemKind>('sop');
  const [newActionTitle, setNewActionTitle] = useState('');
  const [newActionOwner, setNewActionOwner] = useState('');

  // Quick append event bar state
  const [eventKind, setEventKind] = useState<QuickAppendEventKind>('triage');
  const [eventTitle, setEventTitle] = useState('');
  const [eventDetail, setEventDetail] = useState('');
  const [eventSourceRef, setEventSourceRef] = useState('');
  const [eventSubmitting, setEventSubmitting] = useState(false);

  // Auto-Postmortem drawer state
  const [pmDrawerOpen, setPmDrawerOpen] = useState(false);
  const [pmLoading, setPmLoading] = useState(false);
  const [pmError, setPmError] = useState<unknown>(null);
  const [pmExport, setPmExport] = useState<IncidentPostmortemExportDto | null>(
    null,
  );
  const [pmViewMode, setPmViewMode] = useState<'preview' | 'raw'>('preview');
  const [pmCopiedMd, setPmCopiedMd] = useState(false);
  const [pmCopiedSha, setPmCopiedSha] = useState(false);

  const listGuard = useRaceGuard();
  const detailGuard = useRaceGuard();
  const pmGuard = useRaceGuard();
  const listAbortRef = useRef<AbortController | null>(null);
  const detailAbortRef = useRef<AbortController | null>(null);
  const copyMdTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const copyShaTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      listAbortRef.current?.abort();
      detailAbortRef.current?.abort();
      if (copyMdTimerRef.current) clearTimeout(copyMdTimerRef.current);
      if (copyShaTimerRef.current) clearTimeout(copyShaTimerRef.current);
    };
  }, []);

  // Optional fail-open enrichment for project/SOP/employee display names
  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    void Promise.allSettled([
      projectsApi.list(controller.signal),
      employeesApi.list({ page: 1, pageSize: 100 }),
      isAdmin
        ? sopsApi.list({ page: 1, pageSize: 100 })
        : Promise.resolve({
            items: [] as Awaited<ReturnType<typeof sopsApi.list>>['items'],
          }),
    ]).then(([projRes, empRes, sopRes]) => {
      if (!active || controller.signal.aborted) return;
      if (projRes.status === 'fulfilled' && Array.isArray(projRes.value)) {
        setProjects(
          projRes.value.map((p) => ({
            id: String(p.id),
            name: String(p.name ?? p.id),
          })),
        );
      }
      if (empRes.status === 'fulfilled' && Array.isArray(empRes.value?.items)) {
        setEmployees(
          empRes.value.items.map((e) => ({
            id: String(e.id),
            name: String(e.name ?? e.id),
          })),
        );
      }
      if (sopRes.status === 'fulfilled' && Array.isArray(sopRes.value?.items)) {
        setSops(
          sopRes.value.items.map((s) => ({
            id: String(s.id),
            name: String(
              s.title || (s as { name?: string }).name || s.slug || s.id,
            ),
          })),
        );
      }
    });
    return () => {
      active = false;
      controller.abort();
    };
  }, [isAdmin]);

  const projectNameById = useMemo(
    () => new Map(projects.map((p) => [p.id, p.name])),
    [projects],
  );
  const employeeNameById = useMemo(
    () => new Map(employees.map((e) => [e.id, e.name])),
    [employees],
  );
  const sopNameById = useMemo(
    () => new Map(sops.map((s) => [s.id, s.name])),
    [sops],
  );

  // Sync a single room summary into the board list after mutations
  const upsertRoomInList = useCallback((updated: IncidentWarRoomDto) => {
    setRooms((prev) => {
      const idx = prev.findIndex((r) => r.id === updated.id);
      if (idx === -1) {
        return [updated, ...prev];
      }
      const next = [...prev];
      next[idx] = { ...next[idx], ...updated };
      return next;
    });
  }, []);

  const loadRooms = useCallback(async () => {
    listAbortRef.current?.abort();
    const controller = new AbortController();
    listAbortRef.current = controller;
    const seq = listGuard.next();

    setListLoading(true);
    setListError(null);
    try {
      const res = await incidentWarRoomApi.list(
        {
          status: statusFilter === 'all' ? undefined : statusFilter,
          severity: severityFilter === 'all' ? undefined : severityFilter,
          limit: 100,
        },
        controller.signal,
      );
      if (controller.signal.aborted || !listGuard.isLatest(seq)) return;
      const nextItems = Array.isArray(res?.items) ? res.items : [];
      setRooms(nextItems);
      setTotal(typeof res?.total === 'number' ? res.total : nextItems.length);
      setSelectedId((prevSelected) => {
        if (
          prevSelected &&
          nextItems.some((item) => item.id === prevSelected)
        ) {
          return prevSelected;
        }
        return nextItems[0]?.id ?? null;
      });
    } catch (err: unknown) {
      if (controller.signal.aborted || !listGuard.isLatest(seq)) return;
      setListError(err);
    } finally {
      if (!controller.signal.aborted && listGuard.isLatest(seq)) {
        setListLoading(false);
      }
    }
  }, [listGuard, severityFilter, statusFilter]);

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
        const res = await incidentWarRoomApi.get(roomId, controller.signal);
        if (controller.signal.aborted || !detailGuard.isLatest(seq)) return;
        const normalized: IncidentWarRoomDetailDto = {
          ...res,
          events: sortEventsChronologically(res.events ?? []),
        };
        setDetail(normalized);
        upsertRoomInList(normalized);
      } catch (err: unknown) {
        if (controller.signal.aborted || !detailGuard.isLatest(seq)) return;
        setDetailError(err);
      } finally {
        if (!controller.signal.aborted && detailGuard.isLatest(seq)) {
          setDetailLoading(false);
        }
      }
    },
    [detailGuard, upsertRoomInList],
  );

  useEffect(() => {
    setStatusNote('');
    setNewActionTitle('');
    setNewActionOwner('');
    setEventTitle('');
    setEventDetail('');
    setEventSourceRef('');
    pmGuard.next();
    setPmDrawerOpen(false);
    setPmLoading(false);
    setPmError(null);
    setPmExport(null);

    if (!selectedId) {
      detailAbortRef.current?.abort();
      setDetail(null);
      setDetailError(null);
      return;
    }
    void loadDetail(selectedId);
  }, [selectedId, loadDetail, pmGuard]);

  const filteredRooms = useMemo(() => {
    const q = (searchQuery ?? '').trim().toLowerCase();
    if (!q) return rooms;
    return rooms.filter(
      (room) =>
        (typeof room?.title === 'string' ? room.title : '').toLowerCase().includes(q) ||
        (typeof room?.summary === 'string' ? room.summary : '').toLowerCase().includes(q) ||
        (typeof room?.id === 'string' ? room.id : '').toLowerCase().includes(q) ||
        (typeof room?.severity === 'string' ? room.severity : '').toLowerCase().includes(q),
    );
  }, [rooms, searchQuery]);

  const kpis = useMemo(() => computeWarRoomKpis(rooms), [rooms]);

  const canManageSelected = useMemo(
    () => canManageWarRoom(detail, user?.id, isAdmin),
    [detail, isAdmin, user?.id],
  );

  // ── Create / Edit modal handlers ──────────────────────────────────────────

  const openCreateModal = useCallback(() => {
    setEditingRoom(null);
    setFormState(createInitialFormState());
    setModalOpen(true);
  }, []);

  const openEditModal = useCallback((room: IncidentWarRoomDto) => {
    setEditingRoom(room);
    setFormState(formStateFromRoom(room));
    setModalOpen(true);
  }, []);

  const handleSaveModal = useCallback(async () => {
    const title = (formState.title ?? '').trim();
    if (!title) {
      message.warning(
        bi('请输入事故作战室标题', 'Incident war-room title is required'),
      );
      return;
    }

    const linkedExecutionIds = parseResourceIdList(formState.executionIdsText);
    const linkedSessionIds = parseResourceIdList(formState.sessionIdsText);
    const linkedOrchestrationRunIds = parseResourceIdList(
      formState.orchestrationRunIdsText,
    );

    setFormSaving(true);
    try {
      if (editingRoom) {
        const patch: UpdateIncidentWarRoomPayload = {
          title,
          severity: formState.severity,
          summary: (formState.summary ?? '').trim(),
          linkedExecutionIds,
          linkedSessionIds,
          linkedOrchestrationRunIds,
          linkedSopIds: formState.linkedSopIds,
          participatingEmployeeIds: formState.participatingEmployeeIds,
        };
        const updated = await incidentWarRoomApi.update(editingRoom.id, patch);
        const normalized: IncidentWarRoomDetailDto = {
          ...updated,
          events: sortEventsChronologically(updated.events ?? []),
        };
        setDetail(normalized);
        upsertRoomInList(normalized);
        message.success(bi('作战室信息已更新', 'War-room updated'));
      } else {
        const initDetail = (formState.initialEventDetail ?? '').trim();
        const payload: CreateIncidentWarRoomPayload = {
          title,
          severity: formState.severity,
          projectId: formState.projectId ?? null,
          summary: (formState.summary ?? '').trim(),
          linkedExecutionIds,
          linkedSessionIds,
          linkedOrchestrationRunIds,
          linkedSopIds: formState.linkedSopIds,
          participatingEmployeeIds: formState.participatingEmployeeIds,
          ...(initDetail ? { initialEventDetail: initDetail } : {}),
        };
        const created = await incidentWarRoomApi.create(payload);
        const normalized: IncidentWarRoomDetailDto = {
          ...created,
          events: sortEventsChronologically(created.events ?? []),
        };
        setModalOpen(false);
        setRooms((prev) => [
          normalized,
          ...prev.filter((r) => r.id !== normalized.id),
        ]);
        setTotal((prev) => prev + 1);
        setSelectedId(normalized.id);
        setDetail(normalized);
        message.success(
          bi('事故作战室已创建并开启响应', 'Incident war-room opened'),
        );
        return;
      }
      setModalOpen(false);
    } catch (err: unknown) {
      showApiError(
        err,
        bi('保存事故作战室失败', 'Failed to save incident war-room'),
      );
    } finally {
      setFormSaving(false);
    }
  }, [bi, editingRoom, formState, upsertRoomInList]);

  // ── Live status transition handler ────────────────────────────────────────

  const handleTransitionStatus = useCallback(
    async (nextStatus: IncidentWarRoomStatus) => {
      if (!detail || detail.status === nextStatus || !canManageSelected) return;
      setStatusUpdating(true);
      try {
        const note = statusNote.trim();
        const updated = await incidentWarRoomApi.update(detail.id, {
          status: nextStatus,
          ...(note ? { statusNote: note } : {}),
        });
        const normalized: IncidentWarRoomDetailDto = {
          ...updated,
          events: sortEventsChronologically(updated.events ?? []),
        };
        setDetail(normalized);
        upsertRoomInList(normalized);
        setStatusNote('');
        message.success(
          bi(
            `状态已切换为 ${statusStepLabel(nextStatus, bi)}`,
            `Status transitioned to ${statusStepLabel(nextStatus, bi)}`,
          ),
        );
      } catch (err: unknown) {
        showApiError(
          err,
          bi('更新事故状态失败', 'Failed to update incident status'),
        );
      } finally {
        setStatusUpdating(false);
      }
    },
    [bi, canManageSelected, detail, statusNote, upsertRoomInList],
  );

  // ── Engineering Action-Items handlers ─────────────────────────────────────

  const persistActionItems = useCallback(
    async (
      nextItems: IncidentActionItemInput[],
      successMsg: string,
    ): Promise<boolean> => {
      if (!detail || !canManageSelected) return false;
      setActionMutating(true);
      try {
        const updated = await incidentWarRoomApi.update(detail.id, {
          actionItems: nextItems,
        });
        const normalized: IncidentWarRoomDetailDto = {
          ...updated,
          events: sortEventsChronologically(updated.events ?? []),
        };
        setDetail(normalized);
        upsertRoomInList(normalized);
        message.success(successMsg);
        return true;
      } catch (err: unknown) {
        showApiError(
          err,
          bi('更新工程行动项失败', 'Failed to update action items'),
        );
        return false;
      } finally {
        setActionMutating(false);
      }
    },
    [bi, canManageSelected, detail, upsertRoomInList],
  );

  const handleToggleActionItem = useCallback(
    (targetItem: IncidentActionItemDto) => {
      if (!detail || !canManageSelected) return;
      const nextStatus = targetItem.status === 'done' ? 'open' : 'done';
      const nextItems: IncidentActionItemInput[] = (
        detail.actionItems ?? []
      ).map((item) =>
        item.id === targetItem.id ? { ...item, status: nextStatus } : item,
      );
      void persistActionItems(
        nextItems,
        nextStatus === 'done'
          ? bi('行动项已标记完成', 'Action item marked done')
          : bi('行动项已重新打开', 'Action item reopened'),
      );
    },
    [bi, canManageSelected, detail, persistActionItems],
  );

  const handleAddActionItem = useCallback(async () => {
    if (!detail || !canManageSelected) return;
    const title = newActionTitle.trim();
    if (!title) {
      message.warning(
        bi('请输入工程行动项标题', 'Action item title is required'),
      );
      return;
    }
    const ownerNote = newActionOwner.trim();
    const nextItems: IncidentActionItemInput[] = [
      ...(detail.actionItems ?? []),
      {
        title,
        kind: newActionKind,
        status: 'open',
        ...(ownerNote ? { ownerNote } : {}),
      },
    ];
    const saved = await persistActionItems(
      nextItems,
      bi('已添加工程行动项', 'Action item added'),
    );
    if (saved) {
      setNewActionTitle('');
      setNewActionOwner('');
    }
  }, [
    bi,
    canManageSelected,
    detail,
    newActionKind,
    newActionOwner,
    newActionTitle,
    persistActionItems,
  ]);

  const handleRemoveActionItem = useCallback(
    (targetId: string) => {
      if (!detail || !canManageSelected) return;
      const nextItems = (detail.actionItems ?? []).filter(
        (item) => item.id !== targetId,
      );
      void persistActionItems(
        nextItems,
        bi('已移除工程行动项', 'Action item removed'),
      );
    },
    [bi, canManageSelected, detail, persistActionItems],
  );

  // ── Timeline Event Append handler ─────────────────────────────────────────

  const handleAppendEvent = useCallback(async () => {
    if (!detail) return;
    const title = eventTitle.trim();
    if (!title) {
      message.warning(bi('请输入时间线事件标题', 'Event title is required'));
      return;
    }
    setEventSubmitting(true);
    try {
      const created = await incidentWarRoomApi.appendEvent(detail.id, {
        eventKind,
        title,
        detail: eventDetail.trim() || undefined,
        sourceRef: eventSourceRef.trim() || null,
      });
      setDetail((prev) => {
        if (!prev || prev.id !== detail.id) return prev;
        return {
          ...prev,
          updatedAt: created.createdAt || prev.updatedAt,
          events: sortEventsChronologically([...prev.events, created]),
        };
      });
      setEventTitle('');
      setEventDetail('');
      setEventSourceRef('');
      message.success(
        bi('事件已追加至事故时间线', 'Event appended to timeline'),
      );
    } catch (err: unknown) {
      showApiError(
        err,
        bi('追加时间线事件失败', 'Failed to append timeline event'),
      );
    } finally {
      setEventSubmitting(false);
    }
  }, [bi, detail, eventDetail, eventKind, eventSourceRef, eventTitle]);

  // ── Copy ID helper (honest copyText) ──────────────────────────────────────

  const handleCopyValue = useCallback(
    async (value: string, label: string) => {
      const ok = await copyText(value);
      if (ok) {
        message.success(bi(`已复制 ${label}`, `Copied ${label}`));
      } else {
        message.error(
          bi(
            '复制失败，请检查剪贴板权限',
            'Copy failed. Check clipboard permissions.',
          ),
        );
      }
    },
    [bi],
  );

  // ── One-Click Auto-Postmortem Drawer handlers ─────────────────────────────

  const generatePostmortem = useCallback(
    async (warRoomId: string) => {
      const seq = pmGuard.next();
      setPmLoading(true);
      setPmError(null);
      setPmCopiedMd(false);
      setPmCopiedSha(false);
      try {
        const res = await incidentWarRoomApi.exportPostmortem(warRoomId);
        if (!pmGuard.isLatest(seq)) return;
        setPmExport(res);
      } catch (err: unknown) {
        if (!pmGuard.isLatest(seq)) return;
        setPmError(err);
      } finally {
        if (pmGuard.isLatest(seq)) {
          setPmLoading(false);
        }
      }
    },
    [pmGuard],
  );

  const handleOpenPostmortem = useCallback(() => {
    if (!detail) return;
    setPmDrawerOpen(true);
    setPmViewMode('preview');
    setPmExport(null);
    void generatePostmortem(detail.id);
  }, [detail, generatePostmortem]);

  const handleCopyPostmortemMarkdown = useCallback(async () => {
    if (!pmExport?.markdown) return;
    const ok = await copyText(pmExport.markdown);
    if (ok) {
      setPmCopiedMd(true);
      if (copyMdTimerRef.current) clearTimeout(copyMdTimerRef.current);
      copyMdTimerRef.current = setTimeout(() => setPmCopiedMd(false), 2000);
      message.success(
        bi(
          '已复制脱敏复盘 Markdown 到剪贴板',
          'Scrubbed postmortem Markdown copied to clipboard',
        ),
      );
    } else {
      message.error(
        bi(
          '复制失败，请检查剪贴板权限或直接下载 .md 档案',
          'Copy failed. Check clipboard permissions or download the .md archive.',
        ),
      );
    }
  }, [bi, pmExport]);

  const handleCopyPostmortemSha = useCallback(async () => {
    if (!pmExport?.contentSha256) return;
    const ok = await copyText(pmExport.contentSha256);
    if (ok) {
      setPmCopiedSha(true);
      if (copyShaTimerRef.current) clearTimeout(copyShaTimerRef.current);
      copyShaTimerRef.current = setTimeout(() => setPmCopiedSha(false), 1800);
      message.success(
        bi('已复制 SHA-256 校验摘要', 'SHA-256 checksum copied'),
      );
    } else {
      message.error(
        bi(
          '复制校验摘要失败，请检查剪贴板权限',
          'Failed to copy checksum. Check clipboard permissions.',
        ),
      );
    }
  }, [bi, pmExport]);

  const handleDownloadPostmortem = useCallback(() => {
    if (!pmExport?.markdown) return;
    try {
      const filename = sanitizeDownloadFilename(
        pmExport.filename,
        pmExport.warRoomId,
      );
      triggerMarkdownDownload(pmExport.markdown, filename);
      message.success(
        bi(`已下载复盘档案: ${filename}`, `Downloaded postmortem: ${filename}`),
      );
    } catch {
      message.error(
        bi('下载失败，请稍后重试', 'Download failed. Please try again.'),
      );
    }
  }, [bi, pmExport]);

  // Derived helpers for selected war room
  const currentStageIndex = detail
    ? INCIDENT_WAR_ROOM_STATUSES.indexOf(detail.status)
    : -1;
  const doneActionsCount = useMemo(
    () =>
      (detail?.actionItems ?? []).filter((item) => item.status === 'done')
        .length,
    [detail?.actionItems],
  );
  const totalActionsCount = detail?.actionItems?.length ?? 0;

  return (
    <PageCanvas testId="incident-war-room-page">
      <div className="acf-war-room-page">
        <PageHeader
          title={bi(
            '事故作战室与自动复盘',
            'Incident War-Room & Auto-Postmortem',
          )}
          description={bi(
            '统一指挥 SEV 级线上故障响应：关联执行记录、会话与 SOP 预案，实时推进止损状态与工程行动项，并一键导出脱敏可验证的复盘报告。',
            'Command SEV incident response in one place: link executions, sessions, orchestration runs, SOPs, and digital employees, track live mitigation timelines, and export deterministic scrubbed postmortems.',
          )}
          extra={
            <Space wrap>
              <Button
                icon={<ReloadOutlined />}
                loading={listLoading}
                onClick={() => void loadRooms()}
                data-testid="war-room-refresh-btn"
              >
                {bi('刷新', 'Refresh')}
              </Button>
              <Button
                type="primary"
                icon={<PlusOutlined />}
                onClick={openCreateModal}
                data-testid="war-room-create-btn"
              >
                {bi('新建作战室', 'Open War-Room')}
              </Button>
            </Space>
          }
        />

        {/* Operational KPI Strip */}
        <Row gutter={[16, 16]}>
          <Col xs={12} sm={12} md={6}>
            <MetricTile
              testId="war-room-kpi-open-sev12"
              label={bi('未结 SEV1 / SEV2', 'Open SEV1/2')}
              value={kpis.openSev12}
              valueColor={
                kpis.openSev12 > 0
                  ? 'var(--acf-color-danger-text)'
                  : 'var(--acf-color-text)'
              }
              icon={<FireOutlined />}
              hint={bi(
                `当前视图共 ${total} 个作战室`,
                `${total} matching war rooms`,
              )}
            />
          </Col>
          <Col xs={12} sm={12} md={6}>
            <MetricTile
              testId="war-room-kpi-mitigating"
              label={bi('止损推进中', 'Mitigating')}
              value={kpis.mitigating}
              valueColor={
                kpis.mitigating > 0
                  ? 'var(--acf-color-warning-text)'
                  : 'var(--acf-color-text)'
              }
              icon={<ToolOutlined />}
              hint={bi(
                `另有 ${kpis.monitoring} 个观察中`,
                `${kpis.monitoring} in monitoring`,
              )}
            />
          </Col>
          <Col xs={12} sm={12} md={6}>
            <MetricTile
              testId="war-room-kpi-resolved"
              label={bi('已恢复闭环', 'Resolved')}
              value={kpis.resolved}
              valueColor="var(--acf-color-success-text)"
              icon={<CheckCircleOutlined />}
              hint={bi('可直接导出自动复盘', 'Ready for auto-postmortem')}
            />
          </Col>
          <Col xs={12} sm={12} md={6}>
            <MetricTile
              testId="war-room-kpi-open-actions"
              label={bi('待闭环行动项', 'Open Action Items')}
              value={kpis.openActionItems}
              icon={<AlertOutlined />}
              hint={bi(
                `总计 ${kpis.totalActionItems} 项工程动作`,
                `${kpis.totalActionItems} total engineering actions`,
              )}
            />
          </Col>
        </Row>

        {listError != null && (
          <StateError
            error={listError}
            onRetry={() => void loadRooms()}
            title={bi('加载作战室列表失败', 'Failed to load incident war rooms')}
          />
        )}

        {/* Split Command Workspace: Board (Left) + Workbench (Right) */}
        <div className="acf-war-room-workspace">
          {/* Active SEV War-Room Board */}
          <section
            className="acf-section-block acf-section-block--plain"
            data-testid="war-room-board-section"
            style={{ minWidth: 0 }}
          >
            <div className="acf-section-block__header">
              <div className="acf-section-block__heading">
                <h3 className="acf-section-block__title">
                  {bi('活跃 SEV 作战室面板', 'Active SEV War-Room Board')}
                </h3>
                <p className="acf-section-block__desc">
                  {bi(
                    '按状态与严重级别筛选，点击切换指挥上下文',
                    'Filter by lifecycle status and severity; select to inspect timeline',
                  )}
                </p>
              </div>
            </div>
            <div className="acf-war-board-filters">
              <Input
                allowClear
                prefix={<SearchOutlined />}
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={bi(
                  '搜索事故标题、摘要或 ID...',
                  'Search title, summary, or ID...',
                )}
                aria-label={bi('搜索作战室', 'Search war rooms')}
                data-testid="war-room-search-input"
              />

              <div
                className="acf-war-board-filter-row"
                role="group"
                aria-label={bi('按状态筛选', 'Filter by status')}
              >
                <Select<StatusFilterValue>
                  size="small"
                  style={{ minWidth: 148, flex: '1 1 140px' }}
                  value={statusFilter}
                  onChange={setStatusFilter}
                  data-testid="war-room-status-filter"
                  aria-label={bi('状态筛选', 'Status filter')}
                  options={[
                    { value: 'all', label: bi('全部状态', 'All statuses') },
                    ...INCIDENT_WAR_ROOM_STATUSES.map((st) => ({
                      value: st,
                      label: statusLabel(st, bi),
                    })),
                  ]}
                />
                <Select<SeverityFilterValue>
                  size="small"
                  style={{ minWidth: 132, flex: '1 1 124px' }}
                  value={severityFilter}
                  onChange={setSeverityFilter}
                  data-testid="war-room-severity-filter"
                  aria-label={bi('严重级别筛选', 'Severity filter')}
                  options={[
                    { value: 'all', label: bi('全部级别', 'All severities') },
                    ...INCIDENT_SEVERITIES.map((sev) => ({
                      value: sev,
                      label: severityLabel(sev, bi),
                    })),
                  ]}
                />
              </div>
            </div>

            {listLoading && rooms.length === 0 ? (
              <Skeleton active paragraph={{ rows: 5 }} />
            ) : filteredRooms.length === 0 ? (
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description={bi(
                  '当前筛选条件下暂无事故作战室',
                  'No incident war rooms match the current filters',
                )}
              >
                <Button
                  type="primary"
                  size="small"
                  icon={<PlusOutlined />}
                  onClick={openCreateModal}
                >
                  {bi('新建作战室', 'Open War-Room')}
                </Button>
              </Empty>
            ) : (
              <div
                className="acf-war-board-list"
                data-testid="war-room-board-list"
              >
                {filteredRooms.map((room) => {
                  const selected = room.id === selectedId;
                  const openCount = (room.actionItems ?? []).filter(
                    (a) => a.status !== 'done',
                  ).length;
                  const linkTotal =
                    (room.linkedExecutionIds?.length ?? 0) +
                    (room.linkedSessionIds?.length ?? 0) +
                    (room.linkedOrchestrationRunIds?.length ?? 0) +
                    (room.linkedSopIds?.length ?? 0) +
                    (room.participatingEmployeeIds?.length ?? 0);

                  return (
                    <button
                      key={room.id}
                      type="button"
                      className={`acf-war-room-card${selected ? ' acf-war-room-card--selected' : ''}`}
                      onClick={() => setSelectedId(room.id)}
                      aria-pressed={selected}
                      data-testid={`war-room-card-${room.id}`}
                    >
                      <div className="acf-war-room-card-top">
                        <span
                          className={`acf-war-sev-badge ${severityToneClass(room.severity)}`}
                        >
                          {room.severity}
                        </span>
                        <Tag
                          color={statusTagColor(room.status)}
                          style={{ marginInlineEnd: 0 }}
                        >
                          {statusStepLabel(room.status, bi)}
                        </Tag>
                      </div>

                      <div className="acf-war-room-card-title">{room.title}</div>

                      {room.summary && (
                        <div className="acf-war-room-card-summary">
                          {room.summary}
                        </div>
                      )}

                      <div className="acf-war-room-card-meta">
                        <span>
                          <ClockCircleOutlined />{' '}
                          {formatShortTime(room.updatedAt)}
                        </span>
                        <Space size={6}>
                          <span>
                            {bi(`关联 ${linkTotal}`, `${linkTotal} links`)}
                          </span>
                          <span>·</span>
                          <span>
                            {bi(
                              `待办 ${openCount}/${room.actionItems?.length ?? 0}`,
                              `Actions ${openCount}/${room.actionItems?.length ?? 0}`,
                            )}
                          </span>
                        </Space>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </section>

          {/* War-Room Detail & Timeline Workbench */}
          <div
            className="acf-war-detail-stack"
            data-testid="war-room-detail-workbench"
          >
            {detailError != null && selectedId ? (
              <SectionBlock
                title={bi('作战室详情加载失败', 'Failed to load war-room detail')}
              >
                <StateError
                  error={detailError}
                  onRetry={() => void loadDetail(selectedId)}
                />
              </SectionBlock>
            ) : !selectedId ? (
              <SectionBlock
                title={bi('作战室指挥台', 'War-Room Command Workbench')}
              >
                <Empty
                  description={bi(
                    '请从左侧选择一个作战室，或点击「新建作战室」发起事故应急响应。',
                    'Select an incident war room from the board or open a new war room to begin.',
                  )}
                />
              </SectionBlock>
            ) : detailLoading && (!detail || detail.id !== selectedId) ? (
              <SectionBlock
                title={bi('正在加载作战室上下文...', 'Loading war-room context...')}
              >
                <Skeleton active paragraph={{ rows: 8 }} />
              </SectionBlock>
            ) : detail ? (
              <>
                {/* Incident Summary + Live Status Transition Bar */}
                <SectionBlock
                  testId="war-room-detail-header-section"
                  title={bi('指挥总览与生命周期推进', 'Command Overview & Status Transition')}
                  extra={
                    <Space wrap>
                      {canManageSelected && (
                        <Button
                          size="small"
                          icon={<EditOutlined />}
                          onClick={() => openEditModal(detail)}
                          data-testid="war-room-edit-btn"
                        >
                          {bi('编辑关联与摘要', 'Edit Details')}
                        </Button>
                      )}
                      <Button
                        type="primary"
                        icon={<FileMarkdownOutlined />}
                        onClick={handleOpenPostmortem}
                        data-testid="war-room-open-postmortem-btn"
                      >
                        {bi('一键自动复盘', 'Auto-Postmortem')}
                      </Button>
                    </Space>
                  }
                >
                  <div className="acf-war-detail-stack">
                    <div className="acf-war-detail-header">
                      <div className="acf-war-detail-heading">
                        <Space wrap size={8}>
                          <span
                            className={`acf-war-sev-badge ${severityToneClass(detail.severity)}`}
                          >
                            {severityLabel(detail.severity, bi)}
                          </span>
                          <Tag color={statusTagColor(detail.status)}>
                            {statusLabel(detail.status, bi)}
                          </Tag>
                          {detail.projectId && (
                            <Tag>
                              {projectNameById.get(detail.projectId) ??
                                formatShortId(detail.projectId)}
                            </Tag>
                          )}
                          <Tooltip
                            title={bi('点击复制作战室 ID', 'Click to copy war-room ID')}
                          >
                            <button
                              type="button"
                              className="acf-war-resource-chip"
                              onClick={() =>
                                void handleCopyValue(
                                  detail.id,
                                  bi('作战室 ID', 'war-room ID'),
                                )
                              }
                            >
                              <CopyOutlined />
                              <span>{formatShortId(detail.id)}</span>
                            </button>
                          </Tooltip>
                        </Space>

                        <h2
                          className="acf-war-detail-title"
                          data-testid="war-room-detail-title"
                        >
                          {detail.title}
                        </h2>

                        <p className="acf-war-detail-summary">
                          {detail.summary ||
                            bi(
                              '暂未填写影响面摘要，可点击「编辑关联与摘要」补充。',
                              'No blast-radius summary yet. Use Edit Details to add operational context.',
                            )}
                        </p>

                        <div className="acf-war-detail-timestamps">
                          <span>
                            {bi('开启时间', 'Opened')}:{' '}
                            {formatDateTime(detail.createdAt)}
                          </span>
                          <span>
                            {bi('最近更新', 'Updated')}:{' '}
                            {formatDateTime(detail.updatedAt)}
                          </span>
                          {detail.resolvedAt && (
                            <span>
                              {bi('恢复时间', 'Resolved')}:{' '}
                              {formatDateTime(detail.resolvedAt)}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>

                    {/* Live Status Transition Bar */}
                    <div
                      className="acf-war-transition-panel"
                      data-testid="war-room-status-transition-bar"
                    >
                      <div className="acf-war-transition-header">
                        <span className="acf-war-transition-label">
                          {bi(
                            '实时状态流转 (Open -> Mitigating -> Monitoring -> Resolved)',
                            'Live Status Transition (Open -> Mitigating -> Monitoring -> Resolved)',
                          )}
                        </span>
                        {!canManageSelected && (
                          <Text type="secondary" style={{ fontSize: 12 }}>
                            <LockOutlined />{' '}
                            {bi(
                              '仅管理员、创建者或值班指挥官可切换状态',
                              'Only Admin, creator, or incident lead can change status',
                            )}
                          </Text>
                        )}
                      </div>

                      <div className="acf-war-transition-steps">
                        {INCIDENT_WAR_ROOM_STATUSES.map((st, idx) => {
                          const isCurrent = detail.status === st;
                          const isPassed =
                            currentStageIndex > idx && !isCurrent;
                          return (
                            <button
                              key={st}
                              type="button"
                              className={`acf-war-step-btn${
                                isCurrent
                                  ? ' acf-war-step-btn--active'
                                  : isPassed
                                    ? ' acf-war-step-btn--passed'
                                    : ''
                              }`}
                              disabled={
                                !canManageSelected ||
                                statusUpdating ||
                                isCurrent
                              }
                              aria-current={isCurrent ? 'step' : undefined}
                              onClick={() => void handleTransitionStatus(st)}
                              data-testid={`war-room-status-btn-${st}`}
                            >
                              {isPassed || (isCurrent && st === 'resolved') ? (
                                <CheckOutlined />
                              ) : null}
                              <span>{statusStepLabel(st, bi)}</span>
                            </button>
                          );
                        })}
                      </div>

                      {canManageSelected && (
                        <Input
                          size="small"
                          value={statusNote}
                          onChange={(e) => setStatusNote(e.target.value)}
                          placeholder={bi(
                            '可选：填写状态切换说明（将自动写入时间线 status_change 事件）',
                            'Optional transition note (recorded in timeline status_change event)',
                          )}
                          aria-label={bi('状态切换说明', 'Status transition note')}
                          data-testid="war-room-status-note-input"
                        />
                      )}
                    </div>
                  </div>
                </SectionBlock>

                {/* Linked Operational Resources Chips */}
                <SectionBlock
                  testId="war-room-links-section"
                  title={bi('关联运维实体与响应资源', 'Linked Operational Resources')}
                  description={bi(
                    '覆盖执行记录、Agent 会话、编排运行、SOP 预案与参战数字员工',
                    'Executions, agent sessions, orchestration runs, SOP runbooks, and participating digital employees',
                  )}
                >
                  <div className="acf-war-links-grid">
                    {/* Executions */}
                    <div className="acf-war-link-group">
                      <div className="acf-war-link-group-title">
                        <span>{bi('执行记录', 'Executions')}</span>
                        <Tag style={{ marginInlineEnd: 0 }}>
                          {detail.linkedExecutionIds?.length ?? 0}
                        </Tag>
                      </div>
                      <div className="acf-war-chip-wrap">
                        {(detail.linkedExecutionIds ?? []).length === 0 ? (
                          <span className="acf-war-empty-hint">
                            {bi('未关联', 'None linked')}
                          </span>
                        ) : (
                          detail.linkedExecutionIds.map((execId) => (
                            <Tooltip key={execId} title={execId}>
                              <Link
                                to={`/executions?executionId=${encodeURIComponent(execId)}`}
                                className="acf-war-resource-chip"
                                data-testid={`war-room-link-exec-${execId}`}
                              >
                                <LinkOutlined />
                                <span>{formatShortId(execId)}</span>
                              </Link>
                            </Tooltip>
                          ))
                        )}
                      </div>
                    </div>

                    {/* Sessions */}
                    <div className="acf-war-link-group">
                      <div className="acf-war-link-group-title">
                        <span>{bi('Agent 会话', 'Agent Sessions')}</span>
                        <Tag style={{ marginInlineEnd: 0 }}>
                          {detail.linkedSessionIds?.length ?? 0}
                        </Tag>
                      </div>
                      <div className="acf-war-chip-wrap">
                        {(detail.linkedSessionIds ?? []).length === 0 ? (
                          <span className="acf-war-empty-hint">
                            {bi('未关联', 'None linked')}
                          </span>
                        ) : (
                          detail.linkedSessionIds.map((sessionId) => (
                            <Tooltip key={sessionId} title={sessionId}>
                              <Link
                                to={`/workbench?session=${encodeURIComponent(sessionId)}`}
                                className="acf-war-resource-chip"
                                data-testid={`war-room-link-session-${sessionId}`}
                              >
                                <LinkOutlined />
                                <span>{formatShortId(sessionId)}</span>
                              </Link>
                            </Tooltip>
                          ))
                        )}
                      </div>
                    </div>

                    {/* Orchestration Runs */}
                    <div className="acf-war-link-group">
                      <div className="acf-war-link-group-title">
                        <span>{bi('编排运行', 'Orchestration Runs')}</span>
                        <Tag style={{ marginInlineEnd: 0 }}>
                          {detail.linkedOrchestrationRunIds?.length ?? 0}
                        </Tag>
                      </div>
                      <div className="acf-war-chip-wrap">
                        {(detail.linkedOrchestrationRunIds ?? []).length ===
                        0 ? (
                          <span className="acf-war-empty-hint">
                            {bi('未关联', 'None linked')}
                          </span>
                        ) : (
                          detail.linkedOrchestrationRunIds.map((runId) => (
                            <Tooltip key={runId} title={runId}>
                              <Link
                                to={`/orchestration-runs/${encodeURIComponent(runId)}`}
                                className="acf-war-resource-chip"
                                data-testid={`war-room-link-run-${runId}`}
                              >
                                <LinkOutlined />
                                <span>{formatShortId(runId)}</span>
                              </Link>
                            </Tooltip>
                          ))
                        )}
                      </div>
                    </div>

                    {/* SOPs */}
                    <div className="acf-war-link-group">
                      <div className="acf-war-link-group-title">
                        <span>{bi('SOP 预案', 'SOP Runbooks')}</span>
                        <Tag style={{ marginInlineEnd: 0 }}>
                          {detail.linkedSopIds?.length ?? 0}
                        </Tag>
                      </div>
                      <div className="acf-war-chip-wrap">
                        {(detail.linkedSopIds ?? []).length === 0 ? (
                          <span className="acf-war-empty-hint">
                            {bi('未关联', 'None linked')}
                          </span>
                        ) : (
                          detail.linkedSopIds.map((sopId) => (
                            <Tooltip key={sopId} title={sopId}>
                              <Link
                                to="/sops"
                                className="acf-war-resource-chip"
                                data-testid={`war-room-link-sop-${sopId}`}
                              >
                                <LinkOutlined />
                                <span>
                                  {sopNameById.get(sopId) ??
                                    formatShortId(sopId)}
                                </span>
                              </Link>
                            </Tooltip>
                          ))
                        )}
                      </div>
                    </div>

                    {/* Participating Digital Employees */}
                    <div className="acf-war-link-group">
                      <div className="acf-war-link-group-title">
                        <span>{bi('参战数字员工', 'Digital Employees')}</span>
                        <Tag style={{ marginInlineEnd: 0 }}>
                          {detail.participatingEmployeeIds?.length ?? 0}
                        </Tag>
                      </div>
                      <div className="acf-war-chip-wrap">
                        {(detail.participatingEmployeeIds ?? []).length ===
                        0 ? (
                          <span className="acf-war-empty-hint">
                            {bi('未关联', 'None linked')}
                          </span>
                        ) : (
                          detail.participatingEmployeeIds.map((empId) => (
                            <Tooltip key={empId} title={empId}>
                              <Link
                                to={`/employees/${encodeURIComponent(empId)}`}
                                className="acf-war-resource-chip"
                                data-testid={`war-room-link-employee-${empId}`}
                              >
                                <LinkOutlined />
                                <span>
                                  {employeeNameById.get(empId) ??
                                    formatShortId(empId)}
                                </span>
                              </Link>
                            </Tooltip>
                          ))
                        )}
                      </div>
                    </div>
                  </div>
                </SectionBlock>

                {/* Engineering Action-Items Checklist */}
                <SectionBlock
                  testId="war-room-action-items-section"
                  title={bi('工程行动项清单', 'Engineering Action-Items Checklist')}
                  description={bi(
                    '按 SOP / 监控 / 补丁 / 配置维度追踪根因收敛与防护加固',
                    'Track follow-up engineering work across SOP, monitor, patch, and config actions',
                  )}
                  extra={
                    <Tag
                      color={
                        totalActionsCount > 0 &&
                        doneActionsCount === totalActionsCount
                          ? 'success'
                          : 'blue'
                      }
                      data-testid="war-room-action-progress-badge"
                    >
                      {doneActionsCount} / {totalActionsCount}{' '}
                      {bi('已完成', 'Done')}
                    </Tag>
                  }
                >
                  {(detail.actionItems ?? []).length === 0 ? (
                    <div style={{ marginBottom: 12 }}>
                      <Text type="secondary">
                        {bi(
                          '尚未登记工程行动项，请在下方快速新增。',
                          'No engineering action items yet. Add one below.',
                        )}
                      </Text>
                    </div>
                  ) : (
                    <div
                      className="acf-war-actions-list"
                      data-testid="war-room-action-items-list"
                    >
                      {detail.actionItems.map((item) => {
                        const isDone = item.status === 'done';
                        return (
                          <div
                            key={item.id}
                            className={`acf-war-action-row${isDone ? ' acf-war-action-row--done' : ''}`}
                            data-testid={`war-room-action-item-${item.id}`}
                          >
                            <div className="acf-war-action-main">
                              <Checkbox
                                checked={isDone}
                                disabled={!canManageSelected || actionMutating}
                                onChange={() => handleToggleActionItem(item)}
                                aria-label={item.title}
                              />
                              <div className="acf-war-action-text">
                                <Space size={6} wrap>
                                  <Tag
                                    color={actionKindTagColor(item.kind)}
                                    style={{ marginInlineEnd: 0 }}
                                  >
                                    {actionItemKindLabel(item.kind, bi)}
                                  </Tag>
                                  <span
                                    className={`acf-war-action-title${isDone ? ' acf-war-action-title--done' : ''}`}
                                  >
                                    {item.title}
                                  </span>
                                </Space>
                                {(item.ownerNote || item.targetRef) && (
                                  <span className="acf-war-action-sub">
                                    {[item.ownerNote, item.targetRef]
                                      .filter(Boolean)
                                      .join(' · ')}
                                  </span>
                                )}
                              </div>
                            </div>

                            {canManageSelected && (
                              <Button
                                type="text"
                                size="small"
                                danger
                                icon={<DeleteOutlined />}
                                disabled={actionMutating}
                                aria-label={bi('移除行动项', 'Remove action item')}
                                onClick={() => handleRemoveActionItem(item.id)}
                                data-testid={`war-room-action-remove-${item.id}`}
                              />
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {canManageSelected ? (
                    <div
                      className="acf-war-add-action-bar"
                      data-testid="war-room-add-action-bar"
                    >
                      <Select<IncidentActionItemKind>
                        size="small"
                        value={newActionKind}
                        onChange={setNewActionKind}
                        aria-label={bi('行动项类别', 'Action item kind')}
                        data-testid="war-room-action-kind-select"
                        options={INCIDENT_ACTION_ITEM_KINDS.map((kind) => ({
                          value: kind,
                          label: actionItemKindLabel(kind, bi),
                        }))}
                      />
                      <Input
                        size="small"
                        value={newActionTitle}
                        onChange={(e) => setNewActionTitle(e.target.value)}
                        onPressEnter={() => void handleAddActionItem()}
                        placeholder={bi(
                          '新增工程行动项（如：回滚阈值配置并补齐告警）',
                          'Add engineering action (e.g. Harden rollback SOP & alert)',
                        )}
                        aria-label={bi('行动项标题', 'Action item title')}
                        data-testid="war-room-action-title-input"
                      />
                      <Input
                        size="small"
                        value={newActionOwner}
                        onChange={(e) => setNewActionOwner(e.target.value)}
                        onPressEnter={() => void handleAddActionItem()}
                        placeholder={bi(
                          '可选：负责人 / 关联单号',
                          'Optional owner / ticket ref',
                        )}
                        aria-label={bi('负责人备注', 'Owner note')}
                        data-testid="war-room-action-owner-input"
                      />
                      <Button
                        size="small"
                        type="primary"
                        icon={<PlusOutlined />}
                        loading={actionMutating}
                        onClick={() => void handleAddActionItem()}
                        data-testid="war-room-action-add-btn"
                      >
                        {bi('添加', 'Add')}
                      </Button>
                    </div>
                  ) : (
                    <Text type="secondary" style={{ fontSize: 12 }}>
                      <LockOutlined />{' '}
                      {bi(
                        '只读模式：仅管理员、创建者或值班指挥官可修改行动项',
                        'Read-only: only Admin, creator, or incident lead can modify action items',
                      )}
                    </Text>
                  )}
                </SectionBlock>

                {/* Chronological Timeline Event Log & Quick Append Event Bar */}
                <SectionBlock
                  testId="war-room-timeline-section"
                  title={bi('事故时间线与实时纪要', 'Chronological Timeline & Event Log')}
                  description={bi(
                    '所有事件按发生时间顺序归档并自动脱敏，将直接构成复盘报告时间轴',
                    'Chronological scrubbed audit trail feeding directly into the auto-postmortem report',
                  )}
                  extra={
                    <Tag data-testid="war-room-events-count-badge">
                      {detail.events.length} {bi('条事件', 'events')}
                    </Tag>
                  }
                >
                  {detail.events.length === 0 ? (
                    <div style={{ marginBottom: 16 }}>
                      <Empty
                        image={Empty.PRESENTED_IMAGE_SIMPLE}
                        description={bi(
                          '暂无时间线事件',
                          'No timeline events recorded yet',
                        )}
                      />
                    </div>
                  ) : (
                    <div
                      className="acf-war-timeline-list"
                      data-testid="war-room-timeline-list"
                    >
                      {detail.events.map((ev) => (
                        <article
                          key={ev.id}
                          className={`acf-war-timeline-item acf-war-timeline-item--${ev.eventKind}`}
                          data-testid={`war-room-event-${ev.id}`}
                        >
                          <div className="acf-war-timeline-head">
                            <Space size={8} wrap>
                              <Tag
                                color={eventKindTagColor(ev.eventKind)}
                                style={{ marginInlineEnd: 0 }}
                              >
                                {eventKindLabel(ev.eventKind, bi)}
                              </Tag>
                              <span className="acf-war-timeline-title">
                                {ev.title}
                              </span>
                            </Space>
                            <Text type="secondary" style={{ fontSize: 12 }}>
                              {formatDateTime(ev.occurredAt)}
                            </Text>
                          </div>

                          {ev.detail && (
                            <p className="acf-war-timeline-detail">
                              {ev.detail}
                            </p>
                          )}

                          <div className="acf-war-timeline-meta">
                            {ev.actorUserId != null && (
                              <span>
                                {bi(
                                  `操作人 #${ev.actorUserId}`,
                                  `User #${ev.actorUserId}`,
                                )}
                              </span>
                            )}
                            {ev.actorEmployeeId && (
                              <span>
                                {bi('数字员工', 'Employee')}:{' '}
                                {employeeNameById.get(ev.actorEmployeeId) ??
                                  formatShortId(ev.actorEmployeeId)}
                              </span>
                            )}
                            {ev.sourceRef && (
                              <span className="acf-war-mono-pill">
                                ref: {ev.sourceRef}
                              </span>
                            )}
                          </div>
                        </article>
                      ))}
                    </div>
                  )}

                  {/* Quick "Append Event" Bar */}
                  <div
                    className="acf-war-append-event-box"
                    data-testid="war-room-append-event-box"
                  >
                    <div className="acf-war-append-event-row">
                      <span className="acf-war-transition-label">
                        {bi('快速追加时间线事件', 'Quick Append Event')}
                      </span>
                      <Space size={6} wrap>
                        {QUICK_APPEND_EVENT_KINDS.map((kind) => (
                          <Button
                            key={kind}
                            size="small"
                            type={eventKind === kind ? 'primary' : 'default'}
                            onClick={() => setEventKind(kind)}
                            data-testid={`war-room-event-kind-${kind}`}
                          >
                            {eventKindLabel(kind, bi)}
                          </Button>
                        ))}
                      </Space>
                    </div>

                    <Row gutter={[8, 8]}>
                      <Col xs={24} md={15}>
                        <Input
                          value={eventTitle}
                          onChange={(e) => setEventTitle(e.target.value)}
                          onPressEnter={() => void handleAppendEvent()}
                          placeholder={bi(
                            '事件标题（如：已切换只读降级开关，错误率降至 0.2%）',
                            'Event headline (e.g. Enabled read-only fallback; error rate down to 0.2%)',
                          )}
                          aria-label={bi('事件标题', 'Event title')}
                          data-testid="war-room-event-title-input"
                        />
                      </Col>
                      <Col xs={24} md={9}>
                        <Input
                          value={eventSourceRef}
                          onChange={(e) => setEventSourceRef(e.target.value)}
                          placeholder={bi(
                            '可选来源引用（执行 ID / PR / 告警键）',
                            'Optional source ref (exec ID / PR / alert key)',
                          )}
                          aria-label={bi('来源引用', 'Source reference')}
                          data-testid="war-room-event-source-input"
                        />
                      </Col>
                    </Row>

                    <div className="acf-war-append-event-row">
                      <Input.TextArea
                        rows={2}
                        style={{ flex: '1 1 260px' }}
                        value={eventDetail}
                        onChange={(e) => setEventDetail(e.target.value)}
                        placeholder={bi(
                          '可选补充详情（支持自由文本，后端入库前自动脱敏凭据）',
                          'Optional scrubbed detail notes (secrets are sanitized server-side before storage)',
                        )}
                        aria-label={bi('事件详情', 'Event detail')}
                        data-testid="war-room-event-detail-input"
                      />
                      <Button
                        type="primary"
                        icon={<SendOutlined />}
                        loading={eventSubmitting}
                        onClick={() => void handleAppendEvent()}
                        data-testid="war-room-event-submit-btn"
                      >
                        {bi('追加事件', 'Append Event')}
                      </Button>
                    </div>
                  </div>
                </SectionBlock>
              </>
            ) : null}
          </div>
        </div>

        {/* Create / Edit War-Room Modal */}
        <Modal
          open={modalOpen}
          onCancel={() => !formSaving && setModalOpen(false)}
          onOk={() => void handleSaveModal()}
          confirmLoading={formSaving}
          width={680}
          title={
            editingRoom
              ? bi('编辑事故作战室', 'Edit Incident War-Room')
              : bi('新建事故作战室', 'Open Incident War-Room')
          }
          okText={
            editingRoom
              ? bi('保存更改', 'Save Changes')
              : bi('开启作战室', 'Open War-Room')
          }
          cancelText={bi('取消', 'Cancel')}
          destroyOnHidden
        >
          <div
            className="acf-war-form-grid"
            data-testid="war-room-create-modal"
          >
            <div className="acf-war-form-field">
              <label
                className="acf-war-form-label"
                htmlFor="war-room-title-input"
              >
                {bi('事故标题 *', 'Incident Title *')}
              </label>
              <Input
                id="war-room-title-input"
                value={formState.title}
                onChange={(e) =>
                  setFormState((s) => ({ ...s, title: e.target.value }))
                }
                placeholder={bi(
                  '例如：支付网关超时率飙升至 18% (us-east-1)',
                  'e.g. Payment gateway timeout spike to 18% (us-east-1)',
                )}
                data-testid="war-room-form-title-input"
              />
            </div>

            <Row gutter={12}>
              <Col xs={24} sm={12}>
                <div className="acf-war-form-field">
                  <label
                    className="acf-war-form-label"
                    htmlFor="war-room-severity-select"
                  >
                    {bi('严重级别', 'Severity')}
                  </label>
                  <Select<IncidentSeverity>
                    id="war-room-severity-select"
                    value={formState.severity}
                    onChange={(severity) =>
                      setFormState((s) => ({ ...s, severity }))
                    }
                    data-testid="war-room-form-severity-select"
                    options={INCIDENT_SEVERITIES.map((sev) => ({
                      value: sev,
                      label: severityLabel(sev, bi),
                    }))}
                  />
                </div>
              </Col>
              {!editingRoom && (
                <Col xs={24} sm={12}>
                  <div className="acf-war-form-field">
                    <label
                      className="acf-war-form-label"
                      htmlFor="war-room-project-select"
                    >
                      {bi('所属项目（可选）', 'Project (Optional)')}
                    </label>
                    <Select<string | undefined>
                      id="war-room-project-select"
                      allowClear
                      showSearch
                      optionFilterProp="label"
                      value={formState.projectId}
                      onChange={(projectId) =>
                        setFormState((s) => ({ ...s, projectId }))
                      }
                      placeholder={bi('全局或选择项目', 'Global or select project')}
                      options={projects.map((p) => ({
                        value: p.id,
                        label: p.name,
                      }))}
                    />
                  </div>
                </Col>
              )}
            </Row>

            <div className="acf-war-form-field">
              <label
                className="acf-war-form-label"
                htmlFor="war-room-summary-input"
              >
                {bi('影响面与初步摘要', 'Blast Radius & Summary')}
              </label>
              <Input.TextArea
                id="war-room-summary-input"
                rows={3}
                value={formState.summary}
                onChange={(e) =>
                  setFormState((s) => ({ ...s, summary: e.target.value }))
                }
                placeholder={bi(
                  '描述受影响服务、错误症状与初步根因假设...',
                  'Describe affected services, error symptoms, and initial hypothesis...',
                )}
                data-testid="war-room-form-summary-input"
              />
            </div>

            {!editingRoom && (
              <div className="acf-war-form-field">
                <label
                  className="acf-war-form-label"
                  htmlFor="war-room-initial-event-input"
                >
                  {bi('初始告警事件详情（可选）', 'Initial Alert Event Detail (Optional)')}
                </label>
                <Input
                  id="war-room-initial-event-input"
                  value={formState.initialEventDetail}
                  onChange={(e) =>
                    setFormState((s) => ({
                      ...s,
                      initialEventDetail: e.target.value,
                    }))
                  }
                  placeholder={bi(
                    '例如：PagerDuty #4821 触发，P99 延迟超过 8000ms',
                    'e.g. Alert #4821 fired: P99 latency exceeded 8000ms',
                  )}
                  data-testid="war-room-form-initial-event-input"
                />
              </div>
            )}

            <Row gutter={12}>
              <Col xs={24} sm={12}>
                <div className="acf-war-form-field">
                  <label
                    className="acf-war-form-label"
                    htmlFor="war-room-sops-select"
                  >
                    {bi('关联 SOP 预案', 'Linked SOP Runbooks')}
                  </label>
                  <Select<string[]>
                    id="war-room-sops-select"
                    mode="tags"
                    value={formState.linkedSopIds}
                    onChange={(linkedSopIds) =>
                      setFormState((s) => ({ ...s, linkedSopIds }))
                    }
                    placeholder={bi(
                      '选择或输入 SOP ID',
                      'Select or enter SOP IDs',
                    )}
                    options={sops.map((s) => ({ value: s.id, label: s.name }))}
                  />
                </div>
              </Col>
              <Col xs={24} sm={12}>
                <div className="acf-war-form-field">
                  <label
                    className="acf-war-form-label"
                    htmlFor="war-room-employees-select"
                  >
                    {bi('参战数字员工', 'Participating Digital Employees')}
                  </label>
                  <Select<string[]>
                    id="war-room-employees-select"
                    mode="tags"
                    value={formState.participatingEmployeeIds}
                    onChange={(participatingEmployeeIds) =>
                      setFormState((s) => ({
                        ...s,
                        participatingEmployeeIds,
                      }))
                    }
                    placeholder={bi(
                      '选择或输入数字员工 ID',
                      'Select or enter employee IDs',
                    )}
                    options={employees.map((e) => ({
                      value: e.id,
                      label: e.name,
                    }))}
                  />
                </div>
              </Col>
            </Row>

            <Row gutter={12}>
              <Col xs={24} sm={8}>
                <div className="acf-war-form-field">
                  <label
                    className="acf-war-form-label"
                    htmlFor="war-room-execs-input"
                  >
                    {bi('执行 ID (逗号分隔)', 'Execution IDs (comma-separated)')}
                  </label>
                  <Input
                    id="war-room-execs-input"
                    value={formState.executionIdsText}
                    onChange={(e) =>
                      setFormState((s) => ({
                        ...s,
                        executionIdsText: e.target.value,
                      }))
                    }
                    placeholder="exec-101, exec-102"
                  />
                </div>
              </Col>
              <Col xs={24} sm={8}>
                <div className="acf-war-form-field">
                  <label
                    className="acf-war-form-label"
                    htmlFor="war-room-sessions-input"
                  >
                    {bi('会话 ID (逗号分隔)', 'Session IDs (comma-separated)')}
                  </label>
                  <Input
                    id="war-room-sessions-input"
                    value={formState.sessionIdsText}
                    onChange={(e) =>
                      setFormState((s) => ({
                        ...s,
                        sessionIdsText: e.target.value,
                      }))
                    }
                    placeholder="sess-a1, sess-b2"
                  />
                </div>
              </Col>
              <Col xs={24} sm={8}>
                <div className="acf-war-form-field">
                  <label
                    className="acf-war-form-label"
                    htmlFor="war-room-runs-input"
                  >
                    {bi('编排运行 ID', 'Orchestration Run IDs')}
                  </label>
                  <Input
                    id="war-room-runs-input"
                    value={formState.orchestrationRunIdsText}
                    onChange={(e) =>
                      setFormState((s) => ({
                        ...s,
                        orchestrationRunIdsText: e.target.value,
                      }))
                    }
                    placeholder="run-9001"
                  />
                </div>
              </Col>
            </Row>
          </div>
        </Modal>

        {/* One-Click Auto-Postmortem Drawer */}
        <Drawer
          open={pmDrawerOpen}
          onClose={() => setPmDrawerOpen(false)}
          size={780}
          title={
            <Space>
              <FileMarkdownOutlined />
              <span>
                {bi(
                  '自动复盘档案 (Deterministic Auto-Postmortem)',
                  'Auto-Postmortem Report',
                )}
              </span>
            </Space>
          }
          extra={
            <Space wrap>
              {detail && (
                <Button
                  size="small"
                  icon={<ReloadOutlined />}
                  loading={pmLoading}
                  onClick={() => void generatePostmortem(detail.id)}
                  data-testid="war-room-postmortem-regen-btn"
                >
                  {bi('重新生成', 'Regenerate')}
                </Button>
              )}
              <Button
                size="small"
                icon={pmCopiedMd ? <CheckOutlined /> : <CopyOutlined />}
                disabled={!pmExport?.markdown}
                onClick={() => void handleCopyPostmortemMarkdown()}
                data-testid="war-room-postmortem-copy-btn"
              >
                {pmCopiedMd
                  ? bi('已复制 Markdown', 'Copied Markdown')
                  : bi('复制 Markdown', 'Copy Markdown')}
              </Button>
              <Button
                size="small"
                type="primary"
                icon={<DownloadOutlined />}
                disabled={!pmExport?.markdown}
                onClick={handleDownloadPostmortem}
                data-testid="war-room-postmortem-download-btn"
              >
                {bi('下载 .md', 'Download .md')}
              </Button>
            </Space>
          }
        >
          <div data-testid="war-room-postmortem-drawer">
            {pmLoading ? (
              <Skeleton active paragraph={{ rows: 10 }} />
            ) : pmError != null ? (
              <StateError
                error={pmError}
                onRetry={() => {
                  if (detail) void generatePostmortem(detail.id);
                }}
                title={bi(
                  '生成自动复盘报告失败',
                  'Failed to generate auto-postmortem',
                )}
              />
            ) : pmExport ? (
              <>
                <Alert
                  type="success"
                  showIcon
                  icon={<SafetyCertificateOutlined />}
                  style={{ marginBottom: 16 }}
                  message={bi(
                    '确定性脱敏复盘已就绪：凭据已清理，SHA-256 校验值仅对规范 Markdown 字节流计算。',
                    'Deterministic scrubbed postmortem ready: secrets sanitized and SHA-256 computed over canonical Markdown bytes.',
                  )}
                />

                <div className="acf-war-pm-integrity">
                  <div className="acf-war-pm-kv">
                    <span className="acf-war-pm-label">
                      {bi('SHA-256 校验摘要', 'SHA-256 Checksum')}
                    </span>
                    <Tooltip
                      title={`${pmExport.contentSha256} (${bi('点击复制', 'Click to copy')})`}
                    >
                      <button
                        type="button"
                        className="acf-war-pm-sha-badge"
                        onClick={() => void handleCopyPostmortemSha()}
                        data-testid="war-room-postmortem-sha256"
                      >
                        {pmCopiedSha ? <CheckOutlined /> : <CopyOutlined />}
                        <span>{formatShortSha256(pmExport.contentSha256)}</span>
                      </button>
                    </Tooltip>
                  </div>

                  <div className="acf-war-pm-kv">
                    <span className="acf-war-pm-label">
                      {bi('事故历时', 'Incident Duration')}
                    </span>
                    <span className="acf-war-pm-value">
                      {pmExport.postmortem.durationHuman}
                    </span>
                  </div>

                  <div className="acf-war-pm-kv">
                    <span className="acf-war-pm-label">
                      {bi('工程行动项进度', 'Action Items')}
                    </span>
                    <span className="acf-war-pm-value">
                      {pmExport.postmortem.actionItemSummary.done} /{' '}
                      {pmExport.postmortem.actionItemSummary.total}{' '}
                      {bi('已完成', 'done')}
                    </span>
                  </div>

                  <div className="acf-war-pm-kv">
                    <span className="acf-war-pm-label">
                      {bi('生成时间与档案名', 'Generated & Filename')}
                    </span>
                    <span className="acf-war-pm-value">
                      {pmExport.filename}
                    </span>
                    <span className="acf-war-pm-label">
                      {formatDateTime(pmExport.generatedAt)}
                    </span>
                  </div>
                </div>

                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    marginBottom: 12,
                    gap: 8,
                    flexWrap: 'wrap',
                  }}
                >
                  <Space size={6}>
                    <Tag color="success">
                      {bi('已脱敏 (Scrubbed)', 'Scrubbed')}
                    </Tag>
                    <Tag>{pmExport.schemaVersion}</Tag>
                  </Space>
                  <Segmented<'preview' | 'raw'>
                    size="small"
                    value={pmViewMode}
                    onChange={setPmViewMode}
                    data-testid="war-room-postmortem-view-toggle"
                    options={[
                      {
                        value: 'preview',
                        label: bi('渲染预览', 'Rendered Preview'),
                      },
                      {
                        value: 'raw',
                        label: bi('原始 Markdown', 'Raw Markdown'),
                      },
                    ]}
                  />
                </div>

                {pmViewMode === 'preview' ? (
                  <SafeMarkdownPreview markdown={pmExport.markdown} />
                ) : (
                  <pre
                    className="acf-war-pm-raw"
                    data-testid="war-room-postmortem-raw"
                  >
                    {pmExport.markdown}
                  </pre>
                )}
              </>
            ) : null}
          </div>
        </Drawer>
      </div>
    </PageCanvas>
  );
}

export default IncidentWarRoomPage;
