/**
 * Crew Blueprints & Multi-Agent Swimlane Timeline — frontend domain contracts
 * and pure layout/formatting helpers.
 *
 * Single source of truth for types re-exported by
 * `apps/admin-web/src/api/orchestrationBlueprints.ts` via `export type`
 * (keeps `check-web-type-drift` at 0).
 */

export const CREW_BLUEPRINT_CATEGORIES = [
  'incident_ops',
  'release_qa',
  'compliance_review',
  'data_pipeline',
] as const;

export type CrewBlueprintCategory = (typeof CREW_BLUEPRINT_CATEGORIES)[number];

export interface CrewBlueprintRoleSlot {
  slotKey: string;
  label?: string;
  labelEn?: string;
  displayName?: string;
  description?: string;
  descriptionEn?: string;
  responsibility?: string;
  nodeType?: string;
  defaultNodeType?: string;
  recommendedCognitiveSlot?: string;
  requiredCapabilities?: string[];
  required?: boolean;
  defaultMaxAttempts?: number;
}

export interface CrewBlueprintTopologyNode {
  key?: string;
  nodeKey?: string;
  label?: string;
  nodeType?: string;
  slotKey?: string;
  roleSlotKey?: string | null;
  stage?: number;
  lane?: number;
}

export interface CrewBlueprintTopologyEdge {
  from?: string;
  fromNodeKey?: string;
  to?: string;
  toNodeKey?: string;
  branchKey?: string | null;
  kind?: string;
}

export interface CrewBlueprintItem {
  slug: string;
  name: string;
  nameEn?: string;
  category: CrewBlueprintCategory;
  summary?: string;
  summaryEn?: string;
  description?: string;
  descriptionEn?: string;
  tags?: string[];
  estimatedDurationLabel?: string;
  roleSlots: CrewBlueprintRoleSlot[];
  nodes?: CrewBlueprintTopologyNode[];
  edges?: CrewBlueprintTopologyEdge[];
  topology?: {
    nodes?: CrewBlueprintTopologyNode[];
    edges?: CrewBlueprintTopologyEdge[];
  };
  nodeCount?: number;
  edgeCount?: number;
  version?: string;
}

export interface ListCrewBlueprintsParams {
  category?: CrewBlueprintCategory;
}

export interface ListCrewBlueprintsResponse {
  items: CrewBlueprintItem[];
  total: number;
}

export interface CrewBlueprintRoleBindingInput {
  employeeId: string;
  maxAttempts?: number;
}

export interface InstantiateCrewBlueprintPayload {
  name: string;
  dedupeKey?: string;
  ownerEmployeeId: string;
  roleBindings: Record<string, CrewBlueprintRoleBindingInput>;
  description?: string;
}

export interface InstantiateCrewBlueprintResponse {
  graphId: string;
  name: string;
  nodeCount: number;
  edgeCount: number;
  blueprintSlug: string;
}

export interface CrewEmployeeOption {
  id: string;
  name: string;
  title?: string | null;
  roleCode?: string | null;
  status?: string | null;
  cognitiveSlot?: string | null;
}

// ── Run Swimlane Timeline & Redacted Replay contracts ────────────────────────

export type SwimlaneBarState =
  | 'created'
  | 'queued'
  | 'running'
  | 'paused'
  | 'blocked'
  | 'escalated'
  | 'taken_over'
  | 'succeeded'
  | 'failed'
  | 'cancelled'
  | (string & {});

export interface SwimlaneSummary {
  runId?: string;
  graphId?: string;
  graphName?: string;
  state?: string;
  status?: string;
  startedAt?: string | null;
  finishedAt?: string | null;
  totalDurationMs: number;
  criticalPathMs?: number;
  criticalPathDurationMs?: number;
  criticalPathNodeRunIds?: string[];
  totalNodeRuns?: number;
  nodeRunCount?: number;
  replanCount: number;
  failedCount: number;
  succeededCount?: number;
  activeCount?: number;
}

export interface SwimlaneBar {
  nodeRunId: string;
  nodeId?: string;
  nodeKey: string;
  nodeLabel?: string;
  nodeType?: string;
  laneId?: string;
  employeeId?: string | null;
  employeeName?: string | null;
  attempt: number;
  state: SwimlaneBarState;
  startedAt?: string | null;
  finishedAt?: string | null;
  startOffsetMs?: number;
  offsetMs?: number;
  durationMs: number;
  isCriticalPath?: boolean;
  errorCode?: string | null;
  errorPreview?: string | null;
  replanTriggered?: boolean;
  tokensUsed?: number | null;
}

export interface SwimlaneLane {
  laneId: string;
  label: string;
  subLabel?: string | null;
  employeeId?: string | null;
  employeeName?: string | null;
  nodeType?: string | null;
  cognitiveSlot?: string | null;
  bars: SwimlaneBar[];
}

export interface SwimlaneHandoffArrow {
  id?: string;
  fromNodeRunId?: string;
  toNodeRunId?: string;
  fromLaneId?: string;
  toLaneId?: string;
  fromNodeKey: string;
  toNodeKey: string;
  edgeKey?: string | null;
  branchKey?: string | null;
  triggerOn?: string;
  kind?: string;
  atMs?: number | null;
  timestamp?: string | null;
  summary?: string | null;
  isCriticalPath?: boolean;
}

export interface SwimlaneMilestone {
  id?: string;
  kind: string;
  label: string;
  offsetMs?: number | null;
  atMs?: number | null;
  timestamp?: string | null;
  nodeRunId?: string | null;
  severity?: 'info' | 'success' | 'warning' | 'danger';
}

export interface RunSwimlaneResponse {
  summary: SwimlaneSummary;
  lanes: SwimlaneLane[];
  handoffArrows: SwimlaneHandoffArrow[];
  milestones: SwimlaneMilestone[];
}

export interface RunReplayResponse {
  runId: string;
  filename: string;
  markdown: string;
  scrubbed: boolean;
  generatedAt: string;
}

// ── Mini topology sparkline pure layout ──────────────────────────────────────

export interface MiniTopologyPoint {
  key: string;
  x: number;
  y: number;
  nodeType: string;
  stage: number;
}

export interface MiniTopologySegment {
  id: string;
  fromKey: string;
  toKey: string;
  path: string;
}

export interface MiniTopologyLayout {
  width: number;
  height: number;
  nodes: MiniTopologyPoint[];
  edges: MiniTopologySegment[];
}

/**
 * Compute a deterministic, compact DAG sparkline layout inside `width x height`
 * (default 180 x 44 px) for blueprint gallery preview cards.
 */
export function computeMiniTopologyLayout(
  blueprint: Pick<CrewBlueprintItem, 'roleSlots' | 'nodes' | 'edges' | 'topology'>,
  width = 180,
  height = 44,
): MiniTopologyLayout {
  interface NormalizedTopologyNode {
    key: string;
    nodeType: string;
    stage?: number;
  }
  interface NormalizedTopologyEdge {
    from: string;
    to: string;
  }

  const sourceNodes: CrewBlueprintTopologyNode[] =
    blueprint.nodes?.length
      ? blueprint.nodes
      : blueprint.topology?.nodes?.length
        ? blueprint.topology.nodes
        : blueprint.roleSlots.map((slot, index) => ({
            key: slot.slotKey,
            label: slot.label ?? slot.displayName ?? slot.slotKey,
            nodeType: slot.nodeType ?? slot.defaultNodeType ?? 'employee_node',
            slotKey: slot.slotKey,
            stage: index,
          }));

  const rawNodes: NormalizedTopologyNode[] = [];
  const nodeKeys = new Set<string>();
  for (const node of sourceNodes) {
    const key = (node.key ?? node.nodeKey ?? '').trim();
    if (!key || nodeKeys.has(key)) continue;
    nodeKeys.add(key);
    rawNodes.push({
      key,
      nodeType: node.nodeType ?? 'employee_node',
      stage: node.stage,
    });
  }

  if (rawNodes.length === 0) {
    return { width, height, nodes: [], edges: [] };
  }

  const sourceEdges = blueprint.edges?.length
    ? blueprint.edges
    : blueprint.topology?.edges?.length
      ? blueprint.topology.edges
      : null;

  const rawEdges: NormalizedTopologyEdge[] = sourceEdges
    ? sourceEdges
        .map((edge) => ({
          from: (edge.from ?? edge.fromNodeKey ?? '').trim(),
          to: (edge.to ?? edge.toNodeKey ?? '').trim(),
        }))
        .filter(
          (edge) =>
            Boolean(edge.from) &&
            Boolean(edge.to) &&
            nodeKeys.has(edge.from) &&
            nodeKeys.has(edge.to),
        )
    : rawNodes.slice(0, -1).map((node, index) => ({
        from: node.key,
        to: rawNodes[index + 1].key,
      }));

  // Assign topological layers via Kahn BFS with cycle safety.
  const incomingCount = new Map<string, number>();
  const outgoing = new Map<string, string[]>();
  for (const node of rawNodes) {
    incomingCount.set(node.key, 0);
    outgoing.set(node.key, []);
  }
  for (const edge of rawEdges) {
    outgoing.get(edge.from)?.push(edge.to);
    incomingCount.set(edge.to, (incomingCount.get(edge.to) ?? 0) + 1);
  }

  const stageMap = new Map<string, number>();
  const queue: string[] = [];
  for (const node of rawNodes) {
    if (typeof node.stage === 'number' && Number.isFinite(node.stage) && node.stage >= 0) {
      stageMap.set(node.key, Math.floor(node.stage));
    } else if ((incomingCount.get(node.key) ?? 0) === 0) {
      stageMap.set(node.key, 0);
      queue.push(node.key);
    }
  }

  let guard = 0;
  const maxSteps = rawNodes.length * rawNodes.length + 16;
  while (queue.length > 0 && guard < maxSteps) {
    guard += 1;
    const current = queue.shift()!;
    const currentStage = stageMap.get(current) ?? 0;
    for (const next of outgoing.get(current) ?? []) {
      const candidateStage = currentStage + 1;
      const existing = stageMap.get(next);
      if (existing === undefined || candidateStage > existing) {
        stageMap.set(next, Math.min(candidateStage, rawNodes.length - 1));
      }
      const remaining = (incomingCount.get(next) ?? 1) - 1;
      incomingCount.set(next, remaining);
      if (remaining === 0) {
        queue.push(next);
      }
    }
  }

  // Fallback for cyclic or disconnected nodes.
  rawNodes.forEach((node, index) => {
    if (!stageMap.has(node.key)) {
      stageMap.set(node.key, index);
    }
  });

  // Compress stage numbers to contiguous 0..maxStage.
  const distinctStages = Array.from(new Set(stageMap.values())).sort((a, b) => a - b);
  const stageIndexByRaw = new Map<number, number>();
  distinctStages.forEach((rawStage, idx) => stageIndexByRaw.set(rawStage, idx));

  const columns = new Map<number, NormalizedTopologyNode[]>();
  for (const node of rawNodes) {
    const col = stageIndexByRaw.get(stageMap.get(node.key) ?? 0) ?? 0;
    const list = columns.get(col) ?? [];
    list.push(node);
    columns.set(col, list);
  }

  const padX = 16;
  const padY = 10;
  const colCount = Math.max(1, distinctStages.length);
  const usableW = Math.max(1, width - padX * 2);
  const usableH = Math.max(1, height - padY * 2);

  const pointsByKey = new Map<string, MiniTopologyPoint>();
  const points: MiniTopologyPoint[] = [];

  for (let col = 0; col < colCount; col += 1) {
    const colNodes = columns.get(col) ?? [];
    const x =
      colCount === 1
        ? width / 2
        : Math.round((padX + (usableW * col) / (colCount - 1)) * 10) / 10;

    colNodes.forEach((node, rowIdx) => {
      const y =
        colNodes.length === 1
          ? height / 2
          : Math.round((padY + (usableH * rowIdx) / (colNodes.length - 1)) * 10) / 10;
      const point: MiniTopologyPoint = {
        key: node.key,
        x,
        y,
        nodeType: node.nodeType ?? 'employee_node',
        stage: col,
      };
      points.push(point);
      pointsByKey.set(node.key, point);
    });
  }

  const segments: MiniTopologySegment[] = [];
  rawEdges.forEach((edge, idx) => {
    const src = pointsByKey.get(edge.from);
    const dst = pointsByKey.get(edge.to);
    if (!src || !dst) return;
    const dx = Math.max(12, Math.abs(dst.x - src.x) * 0.45);
    const path = `M ${src.x} ${src.y} C ${src.x + dx} ${src.y}, ${dst.x - dx} ${dst.y}, ${dst.x} ${dst.y}`;
    segments.push({
      id: `${edge.from}->${edge.to}-${idx}`,
      fromKey: edge.from,
      toKey: edge.to,
      path,
    });
  });

  return { width, height, nodes: points, edges: segments };
}

// ── Swimlane pure geometry, metrics & token mapping ──────────────────────────

export interface ResolvedSwimlaneMetrics {
  totalDurationMs: number;
  criticalPathMs: number;
  nodeRunCount: number;
  replanCount: number;
  failedCount: number;
  timelineStartMs: number | null;
  criticalPathIds: ReadonlySet<string>;
}

export function resolveSwimlaneMetrics(data: RunSwimlaneResponse): ResolvedSwimlaneMetrics {
  const { summary, lanes } = data;
  const allBars = lanes.flatMap((lane) => lane.bars);

  const criticalPathIds = new Set<string>(summary.criticalPathNodeRunIds ?? []);
  for (const bar of allBars) {
    if (bar.isCriticalPath) criticalPathIds.add(bar.nodeRunId);
  }

  let timelineStartMs: number | null = null;
  if (summary.startedAt) {
    const parsed = Date.parse(summary.startedAt);
    if (Number.isFinite(parsed)) timelineStartMs = parsed;
  }
  if (timelineStartMs === null) {
    for (const bar of allBars) {
      if (!bar.startedAt) continue;
      const parsed = Date.parse(bar.startedAt);
      if (Number.isFinite(parsed) && (timelineStartMs === null || parsed < timelineStartMs)) {
        timelineStartMs = parsed;
      }
    }
  }

  let inferredMaxEndMs = 0;
  for (const bar of allBars) {
    const offset = resolveBarOffsetMs(bar, timelineStartMs);
    const end = offset + Math.max(0, bar.durationMs || 0);
    if (end > inferredMaxEndMs) inferredMaxEndMs = end;
  }

  const totalDurationMs = Math.max(
    Number.isFinite(summary.totalDurationMs) ? summary.totalDurationMs : 0,
    inferredMaxEndMs,
  );

  const rawCritical =
    typeof summary.criticalPathMs === 'number' && Number.isFinite(summary.criticalPathMs)
      ? summary.criticalPathMs
      : typeof summary.criticalPathDurationMs === 'number' &&
          Number.isFinite(summary.criticalPathDurationMs)
        ? summary.criticalPathDurationMs
        : allBars
            .filter((b) => criticalPathIds.has(b.nodeRunId))
            .reduce((sum, b) => sum + Math.max(0, b.durationMs || 0), 0);

  const nodeRunCount =
    typeof summary.totalNodeRuns === 'number' && Number.isFinite(summary.totalNodeRuns)
      ? summary.totalNodeRuns
      : typeof summary.nodeRunCount === 'number' && Number.isFinite(summary.nodeRunCount)
        ? summary.nodeRunCount
        : allBars.length;

  const replanCount =
    typeof summary.replanCount === 'number' && Number.isFinite(summary.replanCount)
      ? summary.replanCount
      : allBars.filter((b) => b.replanTriggered).length;

  const failedCount =
    typeof summary.failedCount === 'number' && Number.isFinite(summary.failedCount)
      ? summary.failedCount
      : allBars.filter((b) => b.state === 'failed').length;

  return {
    totalDurationMs,
    criticalPathMs: Math.max(0, rawCritical),
    nodeRunCount,
    replanCount,
    failedCount,
    timelineStartMs,
    criticalPathIds,
  };
}

export function resolveBarOffsetMs(
  bar: Pick<SwimlaneBar, 'startOffsetMs' | 'offsetMs' | 'startedAt'>,
  timelineStartMs: number | null,
): number {
  const explicitOffset = bar.startOffsetMs ?? bar.offsetMs;
  if (typeof explicitOffset === 'number' && Number.isFinite(explicitOffset) && explicitOffset >= 0) {
    return explicitOffset;
  }
  if (bar.startedAt && timelineStartMs !== null) {
    const parsed = Date.parse(bar.startedAt);
    if (Number.isFinite(parsed)) {
      return Math.max(0, parsed - timelineStartMs);
    }
  }
  return 0;
}

export interface SwimlaneBarPlacement {
  leftPct: number;
  widthPct: number;
  offsetMs: number;
  endMs: number;
}

export function computeSwimlaneBarPlacement(
  bar: Pick<SwimlaneBar, 'startOffsetMs' | 'offsetMs' | 'startedAt' | 'durationMs'>,
  timelineStartMs: number | null,
  totalDurationMs: number,
): SwimlaneBarPlacement {
  const offsetMs = resolveBarOffsetMs(bar, timelineStartMs);
  const safeDuration = Math.max(0, Number.isFinite(bar.durationMs) ? bar.durationMs : 0);
  const endMs = offsetMs + safeDuration;
  const span = Math.max(1, totalDurationMs);
  const rawLeft = (offsetMs / span) * 100;
  const rawWidth = (safeDuration / span) * 100;
  const leftPct = Math.min(97, Math.max(0, rawLeft));
  const widthPct = Math.min(100 - leftPct, Math.max(1.8, rawWidth));
  return { leftPct, widthPct, offsetMs, endMs };
}

export interface SwimlaneRulerTick {
  pct: number;
  ms: number;
  label: string;
}

export function buildSwimlaneRulerTicks(
  totalDurationMs: number,
  segments = 4,
): SwimlaneRulerTick[] {
  const span = Math.max(0, Number.isFinite(totalDurationMs) ? totalDurationMs : 0);
  const count = Math.max(2, segments);
  const ticks: SwimlaneRulerTick[] = [];
  for (let i = 0; i <= count; i += 1) {
    const ratio = i / count;
    const ms = Math.round(span * ratio);
    ticks.push({
      pct: ratio * 100,
      ms,
      label: formatSwimlaneDuration(ms),
    });
  }
  return ticks;
}

/** Compact, locale-agnostic duration formatter suitable for KPI cards, rulers, and bars. */
export function formatSwimlaneDuration(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms)) return '—';
  if (ms <= 0) return '0ms';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60_000) {
    const secs = ms / 1000;
    return `${secs >= 10 ? secs.toFixed(1) : secs.toFixed(2)}s`;
  }
  const totalSeconds = Math.floor(ms / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const remSeconds = totalSeconds % 60;
  if (minutes < 60) {
    return remSeconds > 0 ? `${minutes}m ${remSeconds}s` : `${minutes}m`;
  }
  const hours = Math.floor(minutes / 60);
  const remMinutes = minutes % 60;
  return remMinutes > 0 ? `${hours}h ${remMinutes}m` : `${hours}h`;
}

export interface SwimlaneStateTokens {
  bg: string;
  border: string;
  text: string;
  accent: string;
}

/** Semantic `--acf-*` light/dark token palette for each orchestration node-run state. */
export function getSwimlaneStateTokens(state: string): SwimlaneStateTokens {
  switch (state) {
    case 'succeeded':
      return {
        bg: 'var(--acf-color-success-bg)',
        border: 'var(--acf-color-success-border)',
        text: 'var(--acf-color-success-text)',
        accent: 'var(--acf-color-success)',
      };
    case 'failed':
      return {
        bg: 'var(--acf-color-danger-bg)',
        border: 'var(--acf-color-danger-border)',
        text: 'var(--acf-color-danger-text)',
        accent: 'var(--acf-color-danger)',
      };
    case 'running':
      return {
        bg: 'var(--acf-color-info-bg)',
        border: 'var(--acf-color-info-border)',
        text: 'var(--acf-color-info-text)',
        accent: 'var(--acf-color-info)',
      };
    case 'blocked':
    case 'escalated':
    case 'paused':
    case 'taken_over':
      return {
        bg: 'var(--acf-color-warning-bg)',
        border: 'var(--acf-color-warning-border)',
        text: 'var(--acf-color-warning-text)',
        accent: 'var(--acf-color-warning)',
      };
    case 'created':
    case 'queued':
    case 'cancelled':
    default:
      return {
        bg: 'var(--acf-color-neutral-bg)',
        border: 'var(--acf-color-neutral-border)',
        text: 'var(--acf-color-neutral-text)',
        accent: 'var(--acf-color-border-strong)',
      };
  }
}

/**
 * Sanitize a replay export filename so path traversal, slashes, and control
 * characters can never escape the browser download target, while guaranteeing a `.md` extension.
 */
export function sanitizeReplayFilename(
  filename: string | null | undefined,
  runId: string,
): string {
  const safeRunSegment =
    runId
      .trim()
      .replace(/[^a-zA-Z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48) || 'run';
  const fallback = `orchestration-run-${safeRunSegment}-replay.md`;

  const raw = typeof filename === 'string' ? filename : '';
  let cleaned = '';
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code <= 31 || code === 127) continue;
    cleaned += raw[i];
  }

  cleaned = cleaned
    .replace(/[/\\]+/g, '-')
    .replace(/\.\.+/g, '.')
    .replace(/[<>:"|?*]+/g, '-')
    .replace(/\s+/g, '-')
    .replace(/^[.\s-]+/, '')
    .slice(0, 160)
    .replace(/[.\s-]+$/, '');

  if (!cleaned) return fallback;
  return cleaned.toLowerCase().endsWith('.md') ? cleaned : `${cleaned}.md`;
}
