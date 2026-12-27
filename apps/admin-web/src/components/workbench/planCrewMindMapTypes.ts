/**
 * Shared types and pure domain/layout helpers for Wave 57 FE-4:
 * - Plan-to-Crew Live Checklist Dock (`PlanCrewChecklistDock`)
 * - Autonomous Goal Controller Nudge Bar (BE-4 `/agent/goal-controller`)
 * - Zero-dep SVG Investigation Mind-Map Tab (`InvestigationGraphTab`, BE-12 `/agent/plan-crew`)
 *
 * All interfaces and type aliases live here so `src/api/planCrewMindMap.ts`
 * only uses `export type { ... }` re-exports and introduces zero
 * `check-web-type-drift` violations.
 */

// ── UUID Guard ───────────────────────────────────────────────────────────────

const UUID_SHAPE_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isPlanCrewUuid(value: string | null | undefined): value is string {
  return typeof value === 'string' && UUID_SHAPE_RE.test(value.trim());
}

// ── Wave 55 StepDecisions Contracts (`/agent-plan/cards/:cardId/*`) ─────────

export const PLAN_CHECKLIST_CARD_STATUSES = [
  'proposed',
  'approved',
  'exited',
  'rejected',
] as const;
export type PlanChecklistCardStatus = (typeof PLAN_CHECKLIST_CARD_STATUSES)[number];

export const PLAN_STEP_STATUSES = [
  'proposed',
  'approved',
  'skipped',
  'in_progress',
  'completed',
  'failed',
] as const;
export type PlanChecklistStepStatus = (typeof PLAN_STEP_STATUSES)[number];

export const PLAN_STEP_RISK_TIERS = ['read', 'write', 'high_risk'] as const;
export type PlanStepRiskTier = (typeof PLAN_STEP_RISK_TIERS)[number];

export const PLAN_STEP_DECISIONS = ['approve', 'skip'] as const;
export type PlanStepDecisionAction = (typeof PLAN_STEP_DECISIONS)[number];

export const PLAN_STEP_PROGRESS_STATUSES = [
  'in_progress',
  'completed',
  'failed',
] as const;
export type PlanStepProgressStatus = (typeof PLAN_STEP_PROGRESS_STATUSES)[number];

export interface PlanChecklistStep {
  id: string;
  title: string;
  detail: string;
  status: PlanChecklistStepStatus;
  requiredTools?: string[];
  riskTier?: PlanStepRiskTier;
  editedByUser?: boolean;
  note?: string;
  updatedAt?: string;
}

export interface PlanChecklistResponse {
  cardId: string;
  sessionId: string;
  cardStatus: PlanChecklistCardStatus;
  totalSteps: number;
  approvedCount: number;
  skippedCount: number;
  completedCount: number;
  failedCount: number;
  steps: PlanChecklistStep[];
  approvedStepsDigest: string;
  tightenedAllowedTools: string[];
}

export interface StepDecisionItemInput {
  stepId: string;
  decision: PlanStepDecisionAction;
  editedDetail?: string;
}

export interface ApplyStepDecisionsPayload {
  stepDecisions: StepDecisionItemInput[];
}

export interface ApplyStepDecisionsResponse extends PlanChecklistResponse {
  checklistDirective: string;
}

export interface UpdateStepProgressPayload {
  status: PlanStepProgressStatus;
  note?: string;
}

export interface UpdateStepProgressResponse extends PlanChecklistResponse {
  updatedStep: PlanChecklistStep;
}

// ── Wave 57 BE-12 Plan-to-Crew Contracts (`/agent/plan-crew/cards/:cardId/dispatch-crew`) ─

export interface CrewStepAssignmentInput {
  stepId: string;
  assigneeEmployeeId?: string;
  verifierEmployeeId?: string;
  dependsOnStepIds?: string[];
  writeScopes?: string[];
  allowedTools?: string[];
}

export interface DispatchCrewPayload {
  confirmed: boolean;
  dryRun?: boolean;
  assignments?: CrewStepAssignmentInput[];
}

export interface CrewDispatchStepPlan {
  stepId: string;
  title: string;
  detail: string;
  riskTier: PlanStepRiskTier | null;
  waveIndex: number;
  dependsOnStepIds: string[];
  assigneeEmployeeId: string | null;
  verifierEmployeeId: string | null;
  writeScopes: string[];
  allowedTools: string[];
}

export interface CrewDispatchWave {
  waveIndex: number;
  stepIds: string[];
  steps: CrewDispatchStepPlan[];
}

export interface CrewWriteScopeCollision {
  leftStepId: string;
  rightStepId: string;
  leftScope: string;
  rightScope: string;
  leftWaveIndex: number;
  rightWaveIndex: number;
  reason: string;
}

export type CrewMaterializedTaskStatus =
  | 'pending'
  | 'in_progress'
  | 'completed'
  | 'deleted';

export interface CrewMaterializedTask {
  stepId: string;
  taskId: string;
  subject: string;
  status: CrewMaterializedTaskStatus;
  waveIndex: number;
  blockedBy: string[];
  writeScopes: string[];
  assigneeEmployeeId: string | null;
  verifierEmployeeId: string | null;
  allowedTools: string[];
  ready: boolean;
}

export interface DispatchCrewResponse {
  cardId: string;
  sessionId: string;
  cardStatus: PlanChecklistCardStatus;
  dryRun: boolean;
  dispatched: boolean;
  waves: CrewDispatchWave[];
  steps: CrewDispatchStepPlan[];
  collisions: CrewWriteScopeCollision[];
  hasCollisions: boolean;
  tightenedAllowedTools: string[];
  skippedStepIds: string[];
  materializedTasks: CrewMaterializedTask[];
  materializedCount: number;
  degradedReason: string | null;
}

export interface CrewWriteScopeCollisionErrorPayload {
  errorCode: string;
  message: string;
  collisions: CrewWriteScopeCollision[];
  waves: CrewDispatchWave[];
}

/** Local editable crew assignment metadata per plan step in PlanCrewChecklistDock. */
export interface StepCrewDraft {
  assigneeEmployeeId: string;
  verifierEmployeeId: string;
  writeScopesText: string;
}

// ── Wave 57 BE-12 Investigation Mind-Map Contracts (`/agent/plan-crew/sessions/:sessionId/*`) ─

export const INVESTIGATION_MIND_MAP_STATUSES = [
  'open',
  'verified',
  'solved',
  'refuted',
] as const;
export type InvestigationMindMapStatus =
  (typeof INVESTIGATION_MIND_MAP_STATUSES)[number];

export type InvestigationMindMapFilter = 'all' | InvestigationMindMapStatus;

export const INVESTIGATION_MIND_MAP_OP_NAMES = [
  'set_goal',
  'add_node',
  'link',
  'update_status',
] as const;
export type InvestigationMindMapOpName =
  (typeof INVESTIGATION_MIND_MAP_OP_NAMES)[number];

export const MIND_MAP_MIN_MAX_TOKENS = 32;
export const MIND_MAP_MAX_MAX_TOKENS = 1000;
export const MIND_MAP_DEFAULT_MAX_TOKENS = 300;

export interface InvestigationMindMapNode {
  nodeKey: string;
  title: string;
  body: string | null;
  kind: string | null;
  status: InvestigationMindMapStatus;
  parentKey: string | null;
  /** Optional explicit step sequence if provided by an upstream projection. */
  stepSeq?: number | null;
  sourceStepSeq?: number | null;
}

export interface InvestigationMindMapEdge {
  fromKey: string;
  toKey: string;
  rel: string;
}

export interface InvestigationMindMapCounts {
  total: number;
  open: number;
  verified: number;
  solved: number;
  refuted: number;
}

export interface MindMapFooterResponse {
  sessionId: string;
  goal: string | null;
  nodes: InvestigationMindMapNode[];
  edges: InvestigationMindMapEdge[];
  counts: InvestigationMindMapCounts;
  liveFooterText: string;
  estimatedTokens: number;
  maxTokens: number;
  degraded?: boolean;
}

export interface InvestigationMindMapOp {
  op: InvestigationMindMapOpName;
  text?: string;
  nodeKey?: string;
  title?: string;
  body?: string;
  kind?: string;
  parentKey?: string;
  status?: InvestigationMindMapStatus;
  fromKey?: string;
  toKey?: string;
  rel?: string;
}

export interface ApplyMindMapOpsPayload {
  ops: InvestigationMindMapOp[];
  maxTokens?: number;
}

// ── Wave 57 BE-4 Autonomous Goal Controller Contracts (`/agent/goal-controller/:sessionId/*`) ─

export const GOAL_TURN_VERDICT_KINDS = [
  'achieved',
  'continue',
  'wait_user',
  'blocked',
] as const;
export type GoalTurnVerdictKind = (typeof GOAL_TURN_VERDICT_KINDS)[number];

export const GOAL_VERDICT_REASONS = [
  'wall_clock_exceeded',
  'max_rounds_reached',
  'auto_continue_disabled',
  'goal_not_active',
  'human_input_required',
  'approval_required',
  'objective_achieved',
  'progress_in_flight',
  'nudge_injected',
] as const;
export type GoalVerdictReason = (typeof GOAL_VERDICT_REASONS)[number];

export const SESSION_GOAL_PHASES = [
  'active',
  'paused',
  'blocked',
  'complete',
] as const;
export type SessionGoalPhase = (typeof SESSION_GOAL_PHASES)[number];

export const GOAL_ROUNDS_MIN = 1;
export const GOAL_ROUNDS_MAX = 20;
export const GOAL_ROUNDS_DEFAULT = 5;
export const GOAL_WALL_CLOCK_MIN = 5;
export const GOAL_WALL_CLOCK_MAX = 240;
export const GOAL_WALL_CLOCK_DEFAULT = 30;
export const GOAL_NUDGE_MAX_LEN = 1500;

export interface StartGoalControllerPayload {
  confirmed: true;
  objective: string;
  maxGoalRounds: number;
  maxWallClockMinutes: number;
  linkedEmployeeGoalId?: string | null;
  resetRounds?: boolean;
}

export interface NudgeGoalControllerPayload {
  nudge: string;
}

export interface StopGoalControllerPayload {
  reason?: string;
  clearPendingNudge?: boolean;
}

export interface EvaluateGoalTurnPayload {
  assistantReply?: string;
  toolCallCount?: number;
  failedToolCount?: number;
  roundsStarted?: number;
}

export interface GoalTurnVerdictRecord {
  verdict: GoalTurnVerdictKind;
  reason: GoalVerdictReason;
  summary: string;
  evaluatedAt: string;
  roundsStarted: number;
  maxGoalRounds: number;
  remainingRounds: number;
  remainingMinutes: number | null;
  toolCallCount: number;
  failedToolCount: number;
  nudgeConsumed: boolean;
  shouldEnqueueNextTurn: boolean;
  evidenceSignals: string[];
}

export interface GoalControllerStatusResponse {
  sessionId: string;
  exists: boolean;
  goalId: string | null;
  objective: string | null;
  phase: SessionGoalPhase | null;
  blockedReason: string | null;
  autoContinue: boolean;
  isAutonomousRunning: boolean;
  roundsStarted: number;
  maxGoalRounds: number;
  remainingRounds: number;
  wallClockDeadlineAt: string | null;
  remainingMinutes: number | null;
  remainingMs: number | null;
  wallClockExceeded: boolean;
  pendingNudge: string | null;
  linkedEmployeeGoalId: string | null;
  lastVerdict: GoalTurnVerdictRecord | null;
  revision: number | null;
  updatedAt: string | null;
  degraded: boolean;
}

export interface EvaluateGoalTurnResponse {
  sessionId: string;
  verdict: GoalTurnVerdictKind;
  reason: GoalVerdictReason;
  summary: string;
  shouldEnqueueNextTurn: boolean;
  nextContinuationPrompt?: string;
  nudgeConsumed: boolean;
  remainingRounds: number;
  remainingMinutes: number | null;
  evidenceSignals: string[];
  lastVerdict: GoalTurnVerdictRecord;
  status: GoalControllerStatusResponse;
}

// ── Shared Request Options ───────────────────────────────────────────────────

export interface PlanCrewRequestOptions {
  signal?: AbortSignal;
  skipGlobalToast?: boolean;
}

// ── Component Props ──────────────────────────────────────────────────────────

export interface PlanCrewChecklistDockProps {
  /** Active session UUID (drives Autonomous Goal Nudge Bar & stale-session reset). */
  sessionId: string | null | undefined;
  /** Active plan card UUID (drives StepDecisions checklist & Crew dispatch). */
  cardId: string | null | undefined;
  /** Optional baseline allowed tools from card.allowedScope.tools for exact diff preview. */
  baseAllowedTools?: readonly string[];
  /** Optional default objective text when starting Autonomous Goal Controller. */
  defaultObjective?: string | null;
  /** Disable mutations when session or card is read-only/terminal. */
  disabled?: boolean;
  /** Monotonic refresh key (e.g. stepCount or card version) to trigger reload. */
  refreshKey?: number | string;
  /** Default expanded state of the sticky Autonomous Goal Nudge Bar. */
  defaultGoalBarExpanded?: boolean;
  /** Callback after step decisions are saved via POST /step-decisions. */
  onChecklistApplied?: (result: ApplyStepDecisionsResponse) => void;
  /** Callback after crew dispatch succeeds via POST /dispatch-crew. */
  onCrewDispatched?: (result: DispatchCrewResponse) => void;
  /** Callback when Autonomous Goal Controller status changes. */
  onGoalStatusChange?: (status: GoalControllerStatusResponse) => void;
}

export interface InvestigationGraphTabProps {
  /** Active session UUID; switching clears state and aborts in-flight calls immediately. */
  sessionId: string | null | undefined;
  /** Click-node-to-jump-step callback when a node references a timeline step sequence. */
  onJumpToStep?: (seq: number) => void;
  /** Optional token budget for the live-footer summary (`32..1000`, default `300`). */
  maxTokens?: number;
  /** Disable mutations (e.g., Mark Refuted / Add Branch) when read-only. */
  readOnly?: boolean;
  /** Monotonic refresh key (e.g. detail?.stepCount) to re-fetch the graph. */
  refreshKey?: number | string;
  /** Optional callback whenever the graph/footer payload updates. */
  onGraphChange?: (graph: MindMapFooterResponse) => void;
}

// ── Live Tool Tightening Diff Pure Helper ────────────────────────────────────

export interface LiveTightenedToolsDiff {
  baselineTools: string[];
  tightenedTools: string[];
  removedTools: string[];
  approvedCount: number;
  skippedCount: number;
}

const STARTED_STEP_STATUSES: ReadonlySet<PlanChecklistStepStatus> = new Set([
  'in_progress',
  'completed',
  'failed',
]);

export function isStartedStepStatus(status: PlanChecklistStepStatus): boolean {
  return STARTED_STEP_STATUSES.has(status);
}

function uniqueNonEmptyStrings(items: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of items) {
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

/**
 * Computes the exact client-side preview of `tightenedAllowedTools` matching
 * backend `computeTightenedAllowedTools`: removes tools referenced *only* by
 * skipped steps while preserving tools shared with any approved/non-skipped step.
 */
export function computeLiveTightenedToolsDiff(
  steps: readonly PlanChecklistStep[],
  draftDecisions: Readonly<Record<string, PlanStepDecisionAction>>,
  baseAllowedTools?: readonly string[],
): LiveTightenedToolsDiff {
  const skippedTools = new Set<string>();
  const nonSkippedTools = new Set<string>();
  let approvedCount = 0;
  let skippedCount = 0;

  for (const step of steps) {
    const effectiveDecision: PlanStepDecisionAction =
      draftDecisions[step.id] ?? (step.status === 'skipped' ? 'skip' : 'approve');
    const isSkipped =
      !isStartedStepStatus(step.status) && effectiveDecision === 'skip';
    if (isSkipped) {
      skippedCount += 1;
    } else {
      approvedCount += 1;
    }
    for (const rawTool of step.requiredTools ?? []) {
      const tool = rawTool.trim();
      if (!tool) continue;
      if (isSkipped) {
        skippedTools.add(tool);
      } else {
        nonSkippedTools.add(tool);
      }
    }
  }

  const exclusivelySkipped = new Set<string>();
  for (const tool of skippedTools) {
    if (!nonSkippedTools.has(tool)) {
      exclusivelySkipped.add(tool);
    }
  }

  let baselineTools: string[];
  if (Array.isArray(baseAllowedTools) && baseAllowedTools.length > 0) {
    baselineTools = uniqueNonEmptyStrings(baseAllowedTools);
  } else {
    const derived: string[] = [];
    for (const step of steps) {
      for (const tool of step.requiredTools ?? []) {
        derived.push(tool);
      }
    }
    baselineTools = uniqueNonEmptyStrings(derived);
  }

  const tightenedTools: string[] = [];
  const removedTools: string[] = [];
  for (const tool of baselineTools) {
    if (exclusivelySkipped.has(tool)) {
      removedTools.push(tool);
    } else {
      tightenedTools.push(tool);
    }
  }

  return {
    baselineTools,
    tightenedTools,
    removedTools,
    approvedCount,
    skippedCount,
  };
}

/** Parse comma/semicolon/newline-separated write scope prefixes cleanly. */
export function parseWriteScopesInput(raw: string): string[] {
  if (!raw.trim()) return [];
  return uniqueNonEmptyStrings(raw.split(/[\n,;]+/));
}

// ── Investigation Mind-Map Step-Seq & Zero-Dep Layered SVG Layout Engine ─────

const STEP_SEQ_PATTERNS: readonly RegExp[] = [
  /\bstep[-_:\s#]*(\d+)\b/i,
  /\bseq[=:\s#]*(\d+)\b/i,
  /#(\d+)\b/,
  /第\s*(\d+)\s*步/,
  /步骤\s*(\d+)/,
];

/**
 * Resolves a timeline step sequence (`seq >= 1`) from an investigation node
 * for `onJumpToStep(seq)` navigation.
 */
export function extractStepSeqFromNode(
  node: Pick<
    InvestigationMindMapNode,
    'nodeKey' | 'title' | 'body' | 'stepSeq' | 'sourceStepSeq'
  >,
): number | null {
  for (const explicit of [node.stepSeq, node.sourceStepSeq]) {
    if (typeof explicit === 'number' && Number.isInteger(explicit) && explicit >= 1) {
      return explicit;
    }
  }
  const haystack = [node.nodeKey, node.title, node.body ?? ''];
  for (const text of haystack) {
    if (!text) continue;
    for (const pattern of STEP_SEQ_PATTERNS) {
      const match = pattern.exec(text);
      if (match?.[1]) {
        const parsed = Number.parseInt(match[1], 10);
        if (Number.isInteger(parsed) && parsed >= 1 && parsed <= 100_000) {
          return parsed;
        }
      }
    }
  }
  return null;
}

export interface SvgInvestigationNodeLayout {
  node: InvestigationMindMapNode;
  layer: number;
  row: number;
  x: number;
  y: number;
  width: number;
  height: number;
  stepSeq: number | null;
}

export interface SvgInvestigationEdgeLayout {
  id: string;
  fromKey: string;
  toKey: string;
  rel: string;
  pathD: string;
  refuted: boolean;
}

export interface InvestigationGraphLayout {
  nodes: SvgInvestigationNodeLayout[];
  edges: SvgInvestigationEdgeLayout[];
  width: number;
  height: number;
  layerCount: number;
}

const SVG_NODE_WIDTH = 172;
const SVG_NODE_HEIGHT = 60;
const SVG_COL_GAP = 46;
const SVG_ROW_GAP = 16;
const SVG_PAD_X = 18;
const SVG_PAD_Y = 18;

export function truncateSvgLabel(text: string, maxChars: number): string {
  const trimmed = text.trim();
  if (trimmed.length <= maxChars) return trimmed;
  return `${trimmed.slice(0, Math.max(1, maxChars - 1))}…`;
}

/**
 * Deterministic zero-dependency left-to-right layered DAG/tree layout for SVG rendering.
 */
export function computeInvestigationGraphLayout(
  allNodes: readonly InvestigationMindMapNode[],
  allEdges: readonly InvestigationMindMapEdge[],
  statusFilter: InvestigationMindMapFilter = 'all',
): InvestigationGraphLayout {
  const visibleNodes =
    statusFilter === 'all'
      ? [...allNodes]
      : allNodes.filter((n) => n.status === statusFilter);

  if (visibleNodes.length === 0) {
    return { nodes: [], edges: [], width: 320, height: 140, layerCount: 0 };
  }

  const nodeMap = new Map<string, InvestigationMindMapNode>();
  const orderMap = new Map<string, number>();
  visibleNodes.forEach((node, index) => {
    nodeMap.set(node.nodeKey, node);
    orderMap.set(node.nodeKey, index);
  });

  // Combine implicit parentKey links + explicit edges between visible nodes.
  const dedupedEdges: Array<{ fromKey: string; toKey: string; rel: string }> = [];
  const edgeKeys = new Set<string>();
  const addEdge = (fromKey: string, toKey: string, rel: string) => {
    if (fromKey === toKey) return;
    if (!nodeMap.has(fromKey) || !nodeMap.has(toKey)) return;
    const key = `${fromKey}=>${toKey}`;
    if (edgeKeys.has(key)) return;
    edgeKeys.add(key);
    dedupedEdges.push({ fromKey, toKey, rel });
  };

  for (const node of visibleNodes) {
    if (node.parentKey && nodeMap.has(node.parentKey)) {
      addEdge(node.parentKey, node.nodeKey, 'branch');
    }
  }
  for (const edge of allEdges) {
    addEdge(edge.fromKey, edge.toKey, edge.rel || 'relates');
  }

  // Compute topological layers (Kahn's BFS with cycle-safe fallback).
  const inDegree = new Map<string, number>();
  const outgoing = new Map<string, string[]>();
  const incoming = new Map<string, string[]>();
  for (const node of visibleNodes) {
    inDegree.set(node.nodeKey, 0);
    outgoing.set(node.nodeKey, []);
    incoming.set(node.nodeKey, []);
  }
  for (const edge of dedupedEdges) {
    outgoing.get(edge.fromKey)?.push(edge.toKey);
    incoming.get(edge.toKey)?.push(edge.fromKey);
    inDegree.set(edge.toKey, (inDegree.get(edge.toKey) ?? 0) + 1);
  }

  const layerMap = new Map<string, number>();
  const queue: string[] = [];
  for (const node of visibleNodes) {
    if ((inDegree.get(node.nodeKey) ?? 0) === 0) {
      layerMap.set(node.nodeKey, 0);
      queue.push(node.nodeKey);
    }
  }

  let head = 0;
  while (head < queue.length) {
    const curr = queue[head++];
    const currLayer = layerMap.get(curr) ?? 0;
    for (const next of outgoing.get(curr) ?? []) {
      const candidate = currLayer + 1;
      if (candidate > (layerMap.get(next) ?? 0)) {
        layerMap.set(next, candidate);
      }
      const nextIn = (inDegree.get(next) ?? 1) - 1;
      inDegree.set(next, nextIn);
      if (nextIn === 0) {
        queue.push(next);
      }
    }
  }

  // Fallback for any node involved in an unexpected cycle.
  for (const node of visibleNodes) {
    if (!layerMap.has(node.nodeKey)) {
      layerMap.set(node.nodeKey, 0);
    }
  }

  // Group nodes by layer and sort rows by parent barycenter to reduce crossings.
  let maxLayer = 0;
  for (const layer of layerMap.values()) {
    if (layer > maxLayer) maxLayer = layer;
  }

  const layers: InvestigationMindMapNode[][] = Array.from(
    { length: maxLayer + 1 },
    () => [],
  );
  for (const node of visibleNodes) {
    const l = layerMap.get(node.nodeKey) ?? 0;
    layers[l].push(node);
  }

  const rowIndexMap = new Map<string, number>();
  for (let l = 0; l < layers.length; l += 1) {
    const col = layers[l];
    if (l === 0) {
      col.sort((a, b) => (orderMap.get(a.nodeKey) ?? 0) - (orderMap.get(b.nodeKey) ?? 0));
    } else {
      col.sort((a, b) => {
        const parentsA = incoming.get(a.nodeKey) ?? [];
        const parentsB = incoming.get(b.nodeKey) ?? [];
        const avgA =
          parentsA.length > 0
            ? parentsA.reduce((acc, k) => acc + (rowIndexMap.get(k) ?? 0), 0) /
              parentsA.length
            : Number.POSITIVE_INFINITY;
        const avgB =
          parentsB.length > 0
            ? parentsB.reduce((acc, k) => acc + (rowIndexMap.get(k) ?? 0), 0) /
              parentsB.length
            : Number.POSITIVE_INFINITY;
        if (avgA !== avgB) return avgA - avgB;
        return (orderMap.get(a.nodeKey) ?? 0) - (orderMap.get(b.nodeKey) ?? 0);
      });
    }
    col.forEach((node, rowIdx) => {
      rowIndexMap.set(node.nodeKey, rowIdx);
    });
  }

  let maxRows = 1;
  for (const col of layers) {
    if (col.length > maxRows) maxRows = col.length;
  }

  const positionedNodes: SvgInvestigationNodeLayout[] = [];
  const positionByKey = new Map<string, SvgInvestigationNodeLayout>();

  layers.forEach((col, layerIdx) => {
    const colHeight =
      col.length * SVG_NODE_HEIGHT + Math.max(0, col.length - 1) * SVG_ROW_GAP;
    const totalHeight =
      maxRows * SVG_NODE_HEIGHT + Math.max(0, maxRows - 1) * SVG_ROW_GAP;
    const yOffset = Math.max(0, Math.round((totalHeight - colHeight) / 2));

    col.forEach((node, rowIdx) => {
      const x = SVG_PAD_X + layerIdx * (SVG_NODE_WIDTH + SVG_COL_GAP);
      const y = SVG_PAD_Y + yOffset + rowIdx * (SVG_NODE_HEIGHT + SVG_ROW_GAP);
      const item: SvgInvestigationNodeLayout = {
        node,
        layer: layerIdx,
        row: rowIdx,
        x,
        y,
        width: SVG_NODE_WIDTH,
        height: SVG_NODE_HEIGHT,
        stepSeq: extractStepSeqFromNode(node),
      };
      positionedNodes.push(item);
      positionByKey.set(node.nodeKey, item);
    });
  });

  const positionedEdges: SvgInvestigationEdgeLayout[] = [];
  for (const edge of dedupedEdges) {
    const src = positionByKey.get(edge.fromKey);
    const dst = positionByKey.get(edge.toKey);
    if (!src || !dst) continue;
    const x1 = src.x + src.width;
    const y1 = src.y + src.height / 2;
    const x2 = dst.x;
    const y2 = dst.y + dst.height / 2;
    const dx = Math.max(24, Math.abs(x2 - x1) * 0.5);
    const pathD = `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
    positionedEdges.push({
      id: `${edge.fromKey}->${edge.toKey}`,
      fromKey: edge.fromKey,
      toKey: edge.toKey,
      rel: edge.rel,
      pathD,
      refuted:
        src.node.status === 'refuted' || dst.node.status === 'refuted',
    });
  }

  const width = Math.max(
    320,
    SVG_PAD_X * 2 +
      layers.length * SVG_NODE_WIDTH +
      Math.max(0, layers.length - 1) * SVG_COL_GAP,
  );
  const height = Math.max(
    140,
    SVG_PAD_Y * 2 +
      maxRows * SVG_NODE_HEIGHT +
      Math.max(0, maxRows - 1) * SVG_ROW_GAP,
  );

  return {
    nodes: positionedNodes,
    edges: positionedEdges,
    width,
    height,
    layerCount: layers.length,
  };
}
