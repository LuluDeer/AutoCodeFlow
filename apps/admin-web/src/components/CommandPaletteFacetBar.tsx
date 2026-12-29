/* eslint-disable react-refresh/only-export-components --
 * Co-locates the CommandPaletteFacetBar / FacetedResultsBlock components with
 * their pure facet token helpers, hook, and shared API contracts (re-exported
 * by `src/api/facetedSearch.ts` to keep `check-web-type-drift` clean and
 * `CommandPalette.tsx` edits minimal). */
/**
 * Unified Faceted Enterprise Search bar, hook & result renderer for CommandPalette (⌘K).
 *
 * Keeps `CommandPalette.tsx` edits minimal by encapsulating:
 *  1. Shared TypeScript contracts for `GET /api/search/faceted` & `GET /api/search/facets`
 *     (re-exported by `src/api/facetedSearch.ts` to keep `check-web-type-drift` clean).
 *  2. Facet query token detection, toggling, stripping & safe route normalization.
 *  3. Debounced, abortable `useFacetedPaletteSearch` hook with seq-guard protection.
 *  4. Compact `<CommandPaletteFacetBar />` chip strip (`kind:session`..`kind:artifact`)
 *     with live `countsByKind` badges and expandable syntax helper backed by `/search/facets`.
 *  5. `<FacetedResultsBlock />` unified hit list with kind badges & XSS-safe highlighted snippets.
 */
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Typography } from 'antd';
import {
  BookOutlined,
  CloseCircleOutlined,
  FileTextOutlined,
  FilterOutlined,
  FolderOpenOutlined,
  MessageOutlined,
  QuestionCircleOutlined,
  RobotOutlined,
  ThunderboltOutlined,
  WarningOutlined,
} from '@ant-design/icons';
import {
  FACETED_KINDS,
  facetedSearchApi,
  type FacetedKind,
} from '../api/facetedSearch';
import { formatDateTime } from '../utils/timeFormat';
import { PaletteRetry } from './PaletteResultNotices';
import { PaletteHighlightText } from './command-palette-sources/palette-highlight';
import type {
  PalettePreviewEntry,
  PalettePreviewStatusTone,
} from './command-palette-sources/PalettePreviewPane';
import type { EntityKind } from './palette-sections';
import './command-palette-facets.css';

const { Text } = Typography;

// ── Contracts (re-exported by `src/api/facetedSearch.ts`) ────────────────────

export interface FacetedParsedQuery {
  kinds: FacetedKind[];
  after?: string;
  before?: string;
  status?: string;
  tags: string[];
  emp?: string;
  inScope?: string;
  keywords: string;
}

export interface FacetedSearchItem {
  id: string;
  kind: FacetedKind;
  title: string;
  snippet: string;
  status?: string | null;
  updatedAt: string;
  route: string;
  tags?: string[];
  score?: number;
  metadata?: Record<string, unknown>;
}

export interface FacetedSearchResponse {
  query: string;
  parsedFacets: FacetedParsedQuery;
  items: FacetedSearchItem[];
  total: number;
  countsByKind: Partial<Record<FacetedKind, number>>;
  degradedKinds: string[];
  /** R80-U1：结构化降级事实（原因/严重度/可执行修复动作）；旧后端可能缺省。 */
  degradations?: FacetedSearchDegradation[];
}

export interface FacetedSearchDegradation {
  kind: string;
  reason: string;
  severity: string;
  repair: string;
}

/** 归一响应里的 degradations（数组 + 每项必需字段为字符串），否则 []。 */
export function normalizeFacetedDegradations(raw: unknown): FacetedSearchDegradation[] {
  if (!Array.isArray(raw)) return [];
  const out: FacetedSearchDegradation[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    if (typeof rec.kind !== 'string' || !rec.kind) continue;
    out.push({
      kind: rec.kind,
      reason: typeof rec.reason === 'string' ? rec.reason : '',
      severity: typeof rec.severity === 'string' ? rec.severity : '',
      repair: typeof rec.repair === 'string' ? rec.repair : '',
    });
  }
  return out;
}

export interface FacetedSearchQueryParams {
  q?: string;
  kinds?: string | readonly FacetedKind[];
  limit?: number;
}

export interface FacetDescriptor {
  token: string;
  label: string;
  example: string;
  description: string;
}

export interface FacetDescriptorsResponse {
  facets: FacetDescriptor[];
}

// ── Facet metadata & pure token helpers ──────────────────────────────────────

/** Interactive chip order inside CommandPalette. */
export const FACET_CHIP_ORDER: readonly FacetedKind[] = [
  'session',
  'sop',
  'kb',
  'task',
  'employee',
  'artifact',
] as const;

const FACETED_KIND_SET: ReadonlySet<string> = new Set(FACETED_KINDS);

/** Mirrors backend `KIND_ALIASES` in `search-facets.util.ts`. */
const FACET_KIND_ALIASES: Readonly<Record<string, FacetedKind>> = {
  session: 'session',
  sessions: 'session',
  kb: 'kb',
  kbdoc: 'kb',
  kbdocs: 'kb',
  kb_doc: 'kb',
  kb_docs: 'kb',
  doc: 'kb',
  docs: 'kb',
  sop: 'sop',
  sops: 'sop',
  task: 'task',
  tasks: 'task',
  employee: 'employee',
  employees: 'employee',
  emp: 'employee',
  artifact: 'artifact',
  artifacts: 'artifact',
};

function resolveKindAlias(raw: string): FacetedKind | null {
  return FACET_KIND_ALIASES[raw.trim().toLowerCase()] ?? null;
}

/** Matches any active facet token with a non-empty value (`kind:`, `after:`, etc.). */
const ACTIVE_FACET_TOKEN_RE = /(?:^|\s)(?:kind|after|before|status|tag|emp|in):\S+/i;
const SINGLE_TOKEN_PART_RE = /^(kind|after|before|status|tag|emp|in):(\S+)$/i;

const FACET_KIND_ICON: Record<FacetedKind, ReactNode> = {
  session: <MessageOutlined />,
  sop: <FileTextOutlined />,
  kb: <BookOutlined />,
  task: <ThunderboltOutlined />,
  employee: <RobotOutlined />,
  artifact: <FolderOpenOutlined />,
};

const FACET_KIND_LABELS: Record<FacetedKind, { zh: string; en: string }> = {
  session: { zh: '会话', en: 'Session' },
  sop: { zh: 'SOP', en: 'SOP' },
  kb: { zh: '知识库', en: 'KB' },
  task: { zh: '任务', en: 'Task' },
  employee: { zh: '数字员工', en: 'Employee' },
  artifact: { zh: '产物', en: 'Artifact' },
};

const FACET_FALLBACK_ROUTE: Record<FacetedKind, string> = {
  session: '/workbench',
  sop: '/sops',
  kb: '/knowledge',
  task: '/tasks',
  employee: '/employees',
  artifact: '/artifacts',
};

const DEFAULT_FACET_DESCRIPTORS: { zh: FacetDescriptor[]; en: FacetDescriptor[] } = {
  zh: [
    { token: 'kind:', label: '资源类型', example: 'kind:sop', description: '按资源类型过滤（session / kb / sop / task / employee / artifact）' },
    { token: 'status:', label: '状态', example: 'status:active', description: '按运行/发布状态过滤' },
    { token: 'tag:', label: '标签', example: 'tag:prod', description: '按标签过滤（多值取交集）' },
    { token: 'emp:', label: '员工', example: 'emp:ops', description: '按数字员工过滤' },
    { token: 'in:', label: '范围', example: 'in:Default', description: '按项目或知识库目录范围过滤' },
    { token: 'after:', label: '晚于日期', example: 'after:2026-01-01', description: '仅返回指定日期及之后更新（YYYY-MM-DD）' },
    { token: 'before:', label: '早于日期', example: 'before:2026-12-31', description: '仅返回指定日期及之前更新（YYYY-MM-DD）' },
  ],
  en: [
    { token: 'kind:', label: 'Kind', example: 'kind:sop', description: 'Filter by resource kind (session / kb / sop / task / employee / artifact)' },
    { token: 'status:', label: 'Status', example: 'status:active', description: 'Filter by lifecycle status' },
    { token: 'tag:', label: 'Tag', example: 'tag:prod', description: 'Filter by tag (multiple tags intersect)' },
    { token: 'emp:', label: 'Employee', example: 'emp:ops', description: 'Filter by digital employee' },
    { token: 'in:', label: 'Scope', example: 'in:Default', description: 'Filter by project or KB folder scope' },
    { token: 'after:', label: 'After', example: 'after:2026-01-01', description: 'Updated on or after date (YYYY-MM-DD)' },
    { token: 'before:', label: 'Before', example: 'before:2026-12-31', description: 'Updated on or before date (YYYY-MM-DD)' },
  ],
};

let cachedServerFacets: FacetDescriptor[] | null = null;

function isEnglishLocale(language?: string): boolean {
  return (language ?? '').toLowerCase().startsWith('en');
}

export function getFacetKindLabel(kind: FacetedKind, language?: string): string {
  const entry = FACET_KIND_LABELS[kind];
  return isEnglishLocale(language) ? entry.en : entry.zh;
}

export function getFacetKindIcon(kind: FacetedKind): ReactNode {
  return FACET_KIND_ICON[kind];
}

/** True when `query` contains at least one active facet token (`kind:`, `after:`, etc.). */
export function hasFacetToken(query: string): boolean {
  return ACTIVE_FACET_TOKEN_RE.test(query);
}

/** Parse all active `kind:` values from a query string (supports `kind:a`, `kind:a,b` & aliases). */
export function extractSelectedFacetKinds(query: string): Set<FacetedKind> {
  const selected = new Set<FacetedKind>();
  const parts = query.trim().split(/\s+/).filter(Boolean);
  for (const part of parts) {
    const match = SINGLE_TOKEN_PART_RE.exec(part);
    if (!match || match[1].toLowerCase() !== 'kind') continue;
    for (const rawKind of match[2].split(',')) {
      const resolved = resolveKindAlias(rawKind);
      if (resolved) selected.add(resolved);
    }
  }
  return selected;
}

/** Strip all facet tokens and return remaining plain keywords for highlight/filtering. */
export function extractFacetKeywords(query: string): string {
  const parts = query.trim().split(/\s+/).filter(Boolean);
  return parts.filter((part) => !SINGLE_TOKEN_PART_RE.test(part)).join(' ');
}

/**
 * Toggle a `kind:<k>` token cleanly inside the command-palette query string.
 * Preserves other facet tokens and keywords; appends a trailing space when only
 * facet tokens remain so the user can type keywords immediately.
 */
export function toggleKindFacetToken(query: string, kind: FacetedKind): string {
  const parts = query.trim().split(/\s+/).filter(Boolean);
  const selected = extractSelectedFacetKinds(query);

  if (selected.has(kind)) {
    const nextParts: string[] = [];
    for (const part of parts) {
      const match = SINGLE_TOKEN_PART_RE.exec(part);
      if (match && match[1].toLowerCase() === 'kind') {
        const remaining = match[2]
          .split(',')
          .map((item) => item.trim())
          .filter((item) => item && resolveKindAlias(item) !== kind);
        if (remaining.length > 0) {
          nextParts.push(`kind:${remaining.join(',')}`);
        }
      } else {
        nextParts.push(part);
      }
    }
    if (nextParts.length === 0) return '';
    const joined = nextParts.join(' ');
    const onlyFacets = nextParts.every((p) => SINGLE_TOKEN_PART_RE.test(p));
    return onlyFacets ? `${joined} ` : joined;
  }

  const facetParts: string[] = [];
  const keywordParts: string[] = [];
  for (const part of parts) {
    if (SINGLE_TOKEN_PART_RE.test(part)) {
      facetParts.push(part);
    } else {
      keywordParts.push(part);
    }
  }
  facetParts.push(`kind:${kind}`);
  if (keywordParts.length === 0) {
    return `${facetParts.join(' ')} `;
  }
  return `${facetParts.join(' ')} ${keywordParts.join(' ')}`;
}

/** Insert a facet syntax example (e.g. `status:active`, `after:7d`) cleanly into query. */
export function insertFacetExampleToken(query: string, example: string): string {
  const cleanExample = example.trim();
  if (!cleanExample) return query;
  const exMatch = SINGLE_TOKEN_PART_RE.exec(cleanExample);
  if (exMatch && exMatch[1].toLowerCase() === 'kind') {
    const k = exMatch[2].toLowerCase();
    if (FACETED_KIND_SET.has(k)) {
      return toggleKindFacetToken(query, k as FacetedKind);
    }
  }

  const parts = query.trim().split(/\s+/).filter(Boolean);
  const alreadyHasExact = parts.some((p) => p.toLowerCase() === cleanExample.toLowerCase());
  if (alreadyHasExact) return query;

  const singleValuePrefixes = new Set(['after', 'before', 'status', 'emp', 'in']);
  const exPrefix = exMatch ? exMatch[1].toLowerCase() : null;
  const filtered =
    exPrefix && singleValuePrefixes.has(exPrefix)
      ? parts.filter((p) => {
          const m = SINGLE_TOKEN_PART_RE.exec(p);
          return !(m && m[1].toLowerCase() === exPrefix);
        })
      : parts;

  const facetParts: string[] = [];
  const keywordParts: string[] = [];
  for (const part of filtered) {
    if (SINGLE_TOKEN_PART_RE.test(part)) facetParts.push(part);
    else keywordParts.push(part);
  }
  facetParts.push(cleanExample);
  return keywordParts.length === 0
    ? `${facetParts.join(' ')} `
    : `${facetParts.join(' ')} ${keywordParts.join(' ')}`;
}

/** Remove all facet tokens while retaining plain search keywords (if any). */
export function stripAllFacetTokens(query: string): string {
  return extractFacetKeywords(query);
}

/** Validate `item.route` is a safe internal relative route; fallback cleanly by kind. */
export function sanitizeFacetedRoute(
  route: string | null | undefined,
  kind: FacetedKind,
): string {
  const raw = (route ?? '').trim();
  if (
    raw.startsWith('/') &&
    !raw.startsWith('//') &&
    !raw.includes('\r') &&
    !raw.includes('\n')
  ) {
    return raw;
  }
  return FACET_FALLBACK_ROUTE[kind] ?? '/dashboard';
}

/** Map `FacetedKind` into an existing `EntityKind` for Recent Visits LRU storage. */
export function toRecentEntityKind(kind: FacetedKind): EntityKind {
  switch (kind) {
    case 'session':
      return 'session';
    case 'task':
      return 'task';
    case 'employee':
      return 'employee';
    case 'sop':
    case 'kb':
    case 'artifact':
    default:
      return 'page';
  }
}

/**
 * Safely render a backend snippet containing `[[hit]]` or `<mark>hit</mark>`
 * markers without `dangerouslySetInnerHTML`, falling back to keyword highlight.
 */
export function renderFacetedSnippet(snippet: string, keywords: string): ReactNode {
  const text = snippet ?? '';
  if (!text) return null;

  // 1. Handle AutoCodeFlow `[[hit]]` markers
  if (text.includes('[[')) {
    const parts = text.split(/(\[\[[^\]]+\]\])/g);
    return parts.map((part, idx) => {
      if (part.startsWith('[[') && part.endsWith(']]') && part.length > 4) {
        return (
          <mark key={idx} className="acf-palette-hit">
            {part.slice(2, -2)}
          </mark>
        );
      }
      return <Fragment key={idx}>{part}</Fragment>;
    });
  }

  // 2. Safely parse `<mark>hit</mark>` markers as plain text segments (zero HTML execution)
  if (/<mark>/i.test(text) && /<\/mark>/i.test(text)) {
    const parts = text.split(/(<mark>[\s\S]*?<\/mark>)/gi);
    return parts.map((part, idx) => {
      const m = /^<mark>([\s\S]*?)<\/mark>$/i.exec(part);
      if (m && m[1]) {
        return (
          <mark key={idx} className="acf-palette-hit">
            {m[1]}
          </mark>
        );
      }
      return <Fragment key={idx}>{part}</Fragment>;
    });
  }

  // 3. Plain text snippet: highlight first plain keyword term if available
  const cleanKw = keywords.trim();
  if (cleanKw) {
    return <PaletteHighlightText text={text} query={cleanKw} />;
  }
  return text;
}

function normalizeSnippetForPreview(snippet: string): string {
  if (!snippet) return '';
  if (/<mark>/i.test(snippet) && /<\/mark>/i.test(snippet)) {
    return snippet.replace(/<mark>([\s\S]*?)<\/mark>/gi, '[[$1]]');
  }
  return snippet;
}

function resolveFacetedStatusTone(raw: string): PalettePreviewStatusTone {
  const s = raw.trim().toLowerCase();
  if (['active', 'online', 'published', 'success', 'succeeded', 'healthy', 'ready'].includes(s)) {
    return 'success';
  }
  if (['paused', 'draft', 'pending', 'degraded', 'warning', 'cancelled', 'canceled'].includes(s)) {
    return 'warning';
  }
  if (['failed', 'error', 'offline', 'rejected', 'archived', 'deprecated'].includes(s)) {
    return 'danger';
  }
  if (['running', 'queued', 'in_progress', 'review'].includes(s)) {
    return 'info';
  }
  return 'neutral';
}

/** Build a `PalettePreviewEntry` for the desktop split preview pane. */
export function buildFacetedPreviewEntry(
  item: FacetedSearchItem,
  language?: string,
): PalettePreviewEntry {
  const isEn = isEnglishLocale(language);
  const kindLabel = getFacetKindLabel(item.kind, language);
  const normalizedSnippet = normalizeSnippetForPreview(item.snippet);
  const metaParts: string[] = [];
  if (item.tags && item.tags.length > 0) {
    metaParts.push(item.tags.slice(0, 4).map((tag) => `#${tag}`).join(' '));
  }
  if (item.updatedAt) {
    metaParts.push(formatDateTime(item.updatedAt));
  }
  const description = [normalizedSnippet, metaParts.join(' · ')].filter(Boolean).join(' · ') || undefined;
  const cleanStatus = item.status?.trim();

  return {
    key: `faceted:${item.kind}:${item.id}`,
    kind: toRecentEntityKind(item.kind),
    icon: getFacetKindIcon(item.kind),
    groupLabel: `${isEn ? 'Faceted Search' : '分面检索'} · ${kindLabel}`,
    title: item.title,
    description,
    statusText: cleanStatus || undefined,
    statusTone: cleanStatus ? resolveFacetedStatusTone(cleanStatus) : undefined,
    targetPath: sanitizeFacetedRoute(item.route, item.kind),
    hasSessionSnippet: Boolean(description?.includes('[[')),
  };
}

// ── Debounced faceted search hook ────────────────────────────────────────────

export interface FacetedSearchState {
  status: 'idle' | 'loading' | 'ok' | 'error';
  items: FacetedSearchItem[];
  total: number;
  countsByKind: Partial<Record<FacetedKind, number>>;
  degradedKinds: string[];
  degradations: FacetedSearchDegradation[];
  parsedFacets: FacetedParsedQuery | null;
}

const IDLE_FACETED_STATE: FacetedSearchState = {
  status: 'idle',
  items: [],
  total: 0,
  countsByKind: {},
  degradedKinds: [],
  degradations: [],
  parsedFacets: null,
};

/**
 * Execute `GET /api/search/faceted` whenever `debouncedKeyword` carries an active
 * facet token (`kind:`, `after:`, `before:`, `status:`, `tag:`, `emp:`, `in:`).
 * Guarded by `AbortController` + monotonic sequence counter.
 */
export function useFacetedPaletteSearch(
  debouncedKeyword: string,
  retryToken: number,
  open: boolean,
): FacetedSearchState {
  const [state, setState] = useState<FacetedSearchState>(IDLE_FACETED_STATE);
  const seqRef = useRef(0);

  useEffect(() => {
    const kw = debouncedKeyword.trim();
    if (!open || !kw || !hasFacetToken(kw)) {
      seqRef.current += 1;
      setState(IDLE_FACETED_STATE);
      return;
    }

    const seq = ++seqRef.current;
    const controller = new AbortController();
    const alive = () => seqRef.current === seq && !controller.signal.aborted;

    setState((prev) => ({
      ...prev,
      status: 'loading',
      degradedKinds: [],
      degradations: [],
    }));

    facetedSearchApi
      .search({ q: kw, limit: 20 }, controller.signal)
      .then((res) => {
        if (!alive()) return;
        setState({
          status: 'ok',
          items: Array.isArray(res?.items) ? res.items : [],
          total: typeof res?.total === 'number' ? res.total : (res?.items?.length ?? 0),
          countsByKind: res?.countsByKind ?? {},
          degradedKinds: Array.isArray(res?.degradedKinds) ? res.degradedKinds : [],
          degradations: normalizeFacetedDegradations(res?.degradations),
          parsedFacets: res?.parsedFacets ?? null,
        });
      })
      .catch(() => {
        if (!alive()) return;
        setState((prev) => ({
          ...prev,
          status: 'error',
          items: [],
          total: 0,
        }));
      });

    return () => {
      controller.abort();
    };
  }, [debouncedKeyword, retryToken, open]);

  return state;
}

// ── Interactive Facet Chip Strip ─────────────────────────────────────────────

export interface CommandPaletteFacetBarProps {
  query: string;
  onQueryChange: (nextQuery: string) => void;
  onFocusInput?: () => void;
  countsByKind?: Partial<Record<FacetedKind, number>>;
  degradedKinds?: string[];
  degradations?: FacetedSearchDegradation[];
  onRetryDegraded?: () => void;
  isFacetedActive?: boolean;
}

export default function CommandPaletteFacetBar({
  query,
  onQueryChange,
  onFocusInput,
  countsByKind,
  degradedKinds,
  degradations,
  onRetryDegraded,
  isFacetedActive = false,
}: CommandPaletteFacetBarProps) {
  const { t, i18n } = useTranslation();
  const isEn = isEnglishLocale(i18n.language);
  const [helpOpen, setHelpOpen] = useState(false);
  const [serverFacets, setServerFacets] = useState<FacetDescriptor[] | null>(
    () => cachedServerFacets,
  );

  const selectedKinds = useMemo(() => extractSelectedFacetKinds(query), [query]);
  const queryHasFacets = useMemo(() => hasFacetToken(query), [query]);

  // Lazily fetch `/search/facets` only when the user opens the syntax helper tray
  // (keeps cold ⌘K open network-free and enriches built-in descriptors when available).
  useEffect(() => {
    if (!helpOpen || cachedServerFacets) return;
    const controller = new AbortController();
    facetedSearchApi
      .getFacets(controller.signal)
      .then((res) => {
        if (controller.signal.aborted) return;
        if (Array.isArray(res?.facets) && res.facets.length > 0) {
          cachedServerFacets = res.facets;
          setServerFacets(res.facets);
        }
      })
      .catch(() => {
        /* Silent fallback to built-in bilingual descriptors */
      });
    return () => controller.abort();
  }, [helpOpen]);

  const facetDescriptors = useMemo(() => {
    if (serverFacets && serverFacets.length > 0) return serverFacets;
    return isEn ? DEFAULT_FACET_DESCRIPTORS.en : DEFAULT_FACET_DESCRIPTORS.zh;
  }, [serverFacets, isEn]);

  const handleChipClick = useCallback(
    (kind: FacetedKind) => {
      onQueryChange(toggleKindFacetToken(query, kind));
      onFocusInput?.();
    },
    [query, onQueryChange, onFocusInput],
  );

  const handleClearFacets = useCallback(() => {
    onQueryChange(stripAllFacetTokens(query));
    onFocusInput?.();
  }, [query, onQueryChange, onFocusInput]);

  const handleInsertExample = useCallback(
    (example: string) => {
      onQueryChange(insertFacetExampleToken(query, example));
      onFocusInput?.();
    },
    [query, onQueryChange, onFocusInput],
  );

  const degradedLabels = useMemo(() => {
    if (!degradedKinds || degradedKinds.length === 0) return '';
    return degradedKinds
      .map((k) =>
        FACETED_KIND_SET.has(k) ? getFacetKindLabel(k as FacetedKind, i18n.language) : k,
      )
      .join(', ');
  }, [degradedKinds, i18n.language]);

  const degradationReasons = useMemo(() => {
    if (!degradations || degradations.length === 0) return [];
    return degradations.map((d) => {
      const kindLabel = FACETED_KIND_SET.has(d.kind)
        ? getFacetKindLabel(d.kind as FacetedKind, i18n.language)
        : d.kind;
      const reasonLabel =
        d.reason === 'timeout'
          ? t('palette.facetDegraded.reasonTimeout')
          : d.reason === 'source_query_failed'
            ? t('palette.facetDegraded.reasonQueryFailed')
            : t('palette.facetDegraded.reasonUnknown');
      return { key: `${d.kind}:${d.reason}`, text: `${kindLabel} · ${reasonLabel}` };
    });
  }, [degradations, i18n.language, t]);

  return (
    <div
      className="acf-palette-facet-bar"
      role="toolbar"
      aria-label={isEn ? 'Faceted search filters' : '分面检索筛选'}
      data-testid="palette-facet-bar"
    >
      <div className="acf-palette-facet-row">
        {FACET_CHIP_ORDER.map((kind) => {
          const active = selectedKinds.has(kind);
          const count = countsByKind?.[kind];
          const showCount = isFacetedActive && typeof count === 'number';
          const humanLabel = getFacetKindLabel(kind, i18n.language);
          return (
            <button
              key={kind}
              type="button"
              aria-pressed={active}
              aria-label={
                isEn
                  ? `Filter ${humanLabel} (kind:${kind})`
                  : `筛选${humanLabel} (kind:${kind})`
              }
              title={
                isEn
                  ? `${humanLabel} · click to toggle kind:${kind}`
                  : `${humanLabel} · 点击切换 kind:${kind}`
              }
              data-testid={`palette-facet-chip-${kind}`}
              className={`acf-palette-facet-chip${active ? ' acf-palette-facet-chip--active' : ''}`}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => handleChipClick(kind)}
            >
              <span className="acf-palette-facet-chip-icon" aria-hidden="true">
                {getFacetKindIcon(kind)}
              </span>
              <span>{humanLabel}</span>
              {showCount && (
                <span
                  className={`acf-palette-facet-count${count === 0 ? ' acf-palette-facet-count--zero' : ''}`}
                  data-testid={`palette-facet-count-${kind}`}
                >
                  {count}
                </span>
              )}
            </button>
          );
        })}

        <span className="acf-palette-facet-tools">
          {queryHasFacets && (
            <button
              type="button"
              className="acf-palette-facet-util-btn"
              data-testid="palette-facet-clear"
              aria-label={isEn ? 'Clear facet filters' : '清除分面筛选'}
              onMouseDown={(e) => e.preventDefault()}
              onClick={handleClearFacets}
            >
              <CloseCircleOutlined aria-hidden="true" />
              <span>{isEn ? 'Clear' : '清除'}</span>
            </button>
          )}
          <button
            type="button"
            className={`acf-palette-facet-util-btn${helpOpen ? ' acf-palette-facet-util-btn--open' : ''}`}
            data-testid="palette-facet-help-toggle"
            aria-expanded={helpOpen}
            aria-controls="acf-palette-facet-help"
            aria-label={isEn ? 'Toggle facet syntax examples' : '展开或收起分面语法示例'}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setHelpOpen((prev) => !prev)}
          >
            <QuestionCircleOutlined aria-hidden="true" />
            <span>{isEn ? 'Syntax' : '语法'}</span>
          </button>
        </span>
      </div>

      {helpOpen && (
        <div
          id="acf-palette-facet-help"
          className="acf-palette-facet-help"
          data-testid="palette-facet-help"
        >
          {facetDescriptors.map((desc) => (
            <button
              key={desc.token}
              type="button"
              className="acf-palette-facet-example"
              title={desc.description}
              data-testid={`palette-facet-example-${desc.token.replace(/:$/, '')}`}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => handleInsertExample(desc.example)}
            >
              <code>{desc.example}</code>
              <span>{desc.label}</span>
            </button>
          ))}
        </div>
      )}

      {isFacetedActive && (degradedLabels || degradationReasons.length > 0) && (
        <div
          className="acf-palette-facet-degraded"
          role="status"
          data-testid="palette-facet-degraded"
        >
          <WarningOutlined aria-hidden="true" />
          <span>
            {isEn
              ? `Partial results — degraded sources: ${degradedLabels}`
              : `部分检索源降级：${degradedLabels}`}
          </span>
          {degradationReasons.length > 0 && (
            <span
              className="acf-palette-facet-degraded-reason"
              data-testid="palette-facet-degradation-reasons"
            >
              {degradationReasons.map((d) => d.text).join(', ')}
            </span>
          )}
          {degradationReasons.length > 0 && onRetryDegraded && (
            <button
              type="button"
              className="acf-palette-facet-degraded-retry"
              data-testid="palette-facet-degraded-retry"
              onMouseDown={(e) => e.preventDefault()}
              onClick={onRetryDegraded}
            >
              {t('palette.retry')}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

// ── Unified Faceted Search Results List Block ────────────────────────────────

export interface FacetedResultsBlockProps {
  state: FacetedSearchState;
  offset: number;
  safeActiveIndex: number;
  optionIdPrefix: string;
  highlightKeywords: string;
  onSelect: (item: FacetedSearchItem) => void;
  onHoverIndex: (flatIndex: number) => void;
  onRetry: () => void;
}

export function FacetedResultsBlock({
  state,
  offset,
  safeActiveIndex,
  optionIdPrefix,
  highlightKeywords,
  onSelect,
  onHoverIndex,
  onRetry,
}: FacetedResultsBlockProps) {
  const { i18n } = useTranslation();
  const isEn = isEnglishLocale(i18n.language);
  const groupTitle = isEn ? 'Faceted Search' : '统一分面检索';
  const badgeCount = state.status === 'ok' ? (state.total || state.items.length) : 0;

  return (
    <div key="faceted" className="acf-palette-group" data-testid="palette-faceted-group">
      <div className="acf-palette-group-header" data-testid="palette-group-header">
        <span className="acf-palette-group-title">
          <span className="acf-palette-group-icon" aria-hidden="true">
            <FilterOutlined />
          </span>
          <span>{groupTitle}</span>
        </span>
        <span className="acf-palette-group-right">
          {badgeCount > 0 && (
            <span
              className="acf-palette-group-count"
              data-testid="palette-group-count"
              aria-label={isEn ? `${badgeCount} matches` : `共 ${badgeCount} 条命中`}
            >
              {badgeCount}
            </span>
          )}
        </span>
      </div>

      {state.status === 'loading' && (
        <Text
          type="secondary"
          style={{ display: 'block', padding: '6px 8px', fontSize: 12 }}
          data-testid="palette-faceted-loading"
        >
          {isEn ? 'Searching across facets…' : '正在执行统一分面检索…'}
        </Text>
      )}

      {state.status === 'error' && (
        <span style={{ display: 'flex', alignItems: 'center' }} data-testid="palette-faceted-error">
          <Text type="warning" style={{ display: 'block', padding: '6px 8px', fontSize: 12 }}>
            {isEn ? 'Faceted search failed to load' : '分面检索加载失败'}
          </Text>
          <PaletteRetry onRetry={onRetry} />
        </span>
      )}

      {state.status === 'ok' && state.items.length === 0 && (
        <Text
          type="secondary"
          style={{ display: 'block', padding: '10px 8px', fontSize: 12 }}
          data-testid="palette-faceted-empty"
        >
          {isEn
            ? 'No matching results for current facet filters.'
            : '当前分面条件下未找到匹配结果，可调整或清除筛选词重试。'}
        </Text>
      )}

      {state.status === 'ok' && state.items.length > 0 && (
        <div role="group" aria-label={groupTitle}>
          {state.items.map((item, idx) => {
            const flatIdx = offset + idx;
            const active = flatIdx === safeActiveIndex;
            const kindLabel = getFacetKindLabel(item.kind, i18n.language);
            const cleanStatus = item.status?.trim();
            const visibleTags = Array.isArray(item.tags) ? item.tags.slice(0, 3) : [];
            return (
              <div
                key={`faceted-${item.kind}-${item.id}`}
                role="option"
                id={`${optionIdPrefix}${flatIdx}`}
                aria-selected={active}
                data-palette-index={flatIdx}
                data-faceted-route={item.route}
                data-testid={`palette-faceted-row-${item.kind}-${item.id}`}
                className={`acf-palette-row${active ? ' acf-palette-row--active' : ''}`}
                onClick={() => onSelect(item)}
                onMouseEnter={() => onHoverIndex(flatIdx)}
              >
                <span
                  style={{
                    fontSize: 15,
                    color: 'var(--acf-color-primary, #175cd3)',
                    display: 'inline-flex',
                    flexShrink: 0,
                  }}
                  aria-hidden="true"
                >
                  {getFacetKindIcon(item.kind)}
                </span>
                <span style={{ flex: 1, minWidth: 0 }}>
                  <span className="acf-palette-faceted-head-row">
                    <span className="acf-palette-faceted-title">
                      <PaletteHighlightText text={item.title} query={highlightKeywords} />
                    </span>
                    <span
                      className={`acf-palette-faceted-kind-badge acf-palette-faceted-kind-badge--${item.kind}`}
                      data-testid={`palette-faceted-kind-${item.kind}`}
                    >
                      {kindLabel}
                    </span>
                  </span>
                  {item.snippet && (
                    <span
                      className="acf-palette-faceted-snippet"
                      data-testid="palette-faceted-snippet"
                    >
                      {renderFacetedSnippet(item.snippet, highlightKeywords)}
                    </span>
                  )}
                  {(cleanStatus || visibleTags.length > 0 || item.updatedAt) && (
                    <span className="acf-palette-faceted-meta">
                      {cleanStatus && <span>{cleanStatus}</span>}
                      {visibleTags.map((tag) => (
                        <span key={tag} className="acf-palette-faceted-tag">
                          {`#${tag}`}
                        </span>
                      ))}
                      {item.updatedAt && <span>{formatDateTime(item.updatedAt)}</span>}
                    </span>
                  )}
                </span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
