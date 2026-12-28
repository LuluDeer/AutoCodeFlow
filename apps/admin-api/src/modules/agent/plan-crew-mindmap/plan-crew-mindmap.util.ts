/**
 * Plan-to-Crew 受控协作派发规划、探索图实时注脚渲染与编辑分支标题裁剪纯函数层（零 DB 依赖）。
 *
 * 职责：
 *  - `buildCrewDispatchPlan`：对计划卡已批准步骤构建依赖 DAG（环检测 400）、
 *    按 Kahn 拓扑层级划分并发波次（waves）、检测并发步骤间的写作用域重叠
 *    （复用 `writeScopesOverlap`）、并按步收窄允许工具白名单（绝不放宽）；
 *  - `renderMindMapLiveFooter`：将探索图节点与连线压缩为有界（默认 ≤ 300 tokens）
 *    的单行实时调查注脚，确保上下文压缩后核心假设与状态摘要不丢失；
 *  - `clipForkedSessionTitle` / `clipTeamTaskSubject` / `buildCrewTaskDescription`：
 *    统一脱敏（`sanitizeSecrets`）与长度裁剪，避免超长标题或敏感串落库。
 */

import { AppError } from "../../../common/errors/app-error";
import { sanitizeSecrets } from "../../../common/utils/sanitize-secrets.util";
import {
  computeTightenedAllowedTools,
  isApprovedExecutableStatus,
  type PlanChecklistStep,
  type PlanStepRiskTier,
} from "../../agent-plan/step-decisions/step-decisions.util";
import {
  MIND_MAP_GOAL_NODE_KEY,
  type MindMapEdge,
  type MindMapNode,
  type MindMapStatus,
} from "../mind-map/mind-map.util";
import { writeScopesOverlap } from "../team-task/team-task.service";

export const DEFAULT_MIND_MAP_FOOTER_MAX_TOKENS = 300;
export const MIN_MIND_MAP_FOOTER_MAX_TOKENS = 32;
export const MAX_MIND_MAP_FOOTER_MAX_TOKENS = 1000;
export const MAX_FORKED_SESSION_TITLE_LENGTH = 255;
export const MAX_TEAM_TASK_SUBJECT_LENGTH = 200;
export const MAX_TEAM_TASK_DESCRIPTION_LENGTH = 16000;
export const MAX_EDITED_USER_CONTENT_LENGTH = 32000;

/** 单个计划步骤的协作派发指派输入。 */
export interface CrewStepAssignmentInput {
  stepId: string;
  assigneeEmployeeId?: string | null;
  verifierEmployeeId?: string | null;
  dependsOnStepIds?: string[];
  writeScopes?: string[];
  allowedTools?: string[];
}

/** 构造协作派发计划的可选约束参数。 */
export interface BuildCrewDispatchPlanOptions {
  /** 计划卡授权范围中的基础允许工具白名单（存在时严格收紧、绝不放宽）。 */
  baseAllowedTools?: readonly string[];
}

/** 并发步骤写作用域冲突详情。 */
export interface CrewWriteScopeCollision {
  leftStepId: string;
  rightStepId: string;
  leftScope: string;
  rightScope: string;
  leftWaveIndex: number;
  rightWaveIndex: number;
  reason: string;
}

/** 规划后的单个步骤协作派发项。 */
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

/** 按依赖拓扑层级划分的有序执行波次。 */
export interface CrewDispatchWave {
  waveIndex: number;
  stepIds: string[];
  steps: CrewDispatchStepPlan[];
}

/** `buildCrewDispatchPlan` 的完整纯计算结果。 */
export interface CrewDispatchPlan {
  steps: CrewDispatchStepPlan[];
  waves: CrewDispatchWave[];
  collisions: CrewWriteScopeCollision[];
  hasCollisions: boolean;
  tightenedAllowedTools: string[];
  skippedStepIds: string[];
}

/** 探索图节点各状态计数摘要。 */
export interface MindMapStatusCounts {
  total: number;
  open: number;
  verified: number;
  solved: number;
  refuted: number;
}

/** 供实时注脚渲染读取的最小节点投影。 */
export type MindMapFooterNodeInput = Pick<
  MindMapNode,
  "nodeKey" | "title" | "status"
> & {
  body?: string | null;
  kind?: string | null;
  parentKey?: string | null;
};

/** 供实时注脚渲染读取的最小连线投影。 */
export type MindMapFooterEdgeInput = Pick<
  MindMapEdge,
  "fromKey" | "toKey" | "rel"
>;

function normalizeOptionalId(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function normalizeUniqueStrings(
  items: readonly string[] | undefined,
): string[] {
  if (!Array.isArray(items)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of items) {
    if (typeof raw !== "string") continue;
    const trimmed = raw.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

/**
 * 规范化写作用域路径前缀（口径对齐 `team-task.service.ts`），并拒绝 `..` 路径逃逸。
 */
export function normalizeCrewWriteScopes(
  rawScopes: readonly string[] | undefined,
): string[] {
  if (!Array.isArray(rawScopes)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of rawScopes) {
    if (typeof raw !== "string") continue;
    const cleaned = raw
      .trim()
      .replace(/\\/g, "/")
      .replace(/\/+/g, "/")
      .replace(/^\.\/+/, "")
      .replace(/\/+$/, "");
    if (!cleaned) continue;
    const segments = cleaned.split("/");
    if (segments.some((segment) => segment === "..")) {
      throw new AppError("CREW_INVALID_WRITE_SCOPE", {
        message: `写作用域路径不允许包含上级目录跳转（..）：${cleaned}`,
      });
    }
    if (!seen.has(cleaned)) {
      seen.add(cleaned);
      out.push(cleaned);
    }
  }
  return out;
}

/**
 * 在依赖有向图中检测环路，返回首个环路径（`[a, b, ..., a]`）；无环返回 `null`。
 */
function findDependencyCycle(
  stepIds: readonly string[],
  dependsOnMap: ReadonlyMap<string, readonly string[]>,
): string[] | null {
  const color = new Map<string, 1 | 2>();
  const stack: string[] = [];

  const visit = (node: string): string[] | null => {
    color.set(node, 1);
    stack.push(node);
    const deps = dependsOnMap.get(node) ?? [];
    for (const dep of deps) {
      const state = color.get(dep);
      if (state === 1) {
        const idx = stack.indexOf(dep);
        return [...stack.slice(idx), dep];
      }
      if (state === undefined) {
        const found = visit(dep);
        if (found) return found;
      }
    }
    stack.pop();
    color.set(node, 2);
    return null;
  };

  for (const stepId of stepIds) {
    if (color.has(stepId)) continue;
    const cycle = visit(stepId);
    if (cycle) return cycle;
  }
  return null;
}

/** 计算每个步骤在依赖 DAG 中的全部传递前置祖先集合。 */
function computeTransitiveAncestors(
  orderedIds: readonly string[],
  dependsOnMap: ReadonlyMap<string, readonly string[]>,
): Map<string, Set<string>> {
  const ancestors = new Map<string, Set<string>>();
  for (const stepId of orderedIds) {
    const set = new Set<string>();
    for (const dep of dependsOnMap.get(stepId) ?? []) {
      set.add(dep);
      const depAncestors = ancestors.get(dep);
      if (depAncestors) {
        for (const anc of depAncestors) {
          set.add(anc);
        }
      }
    }
    ancestors.set(stepId, set);
  }
  return ancestors;
}

/** 计算单步收紧后的允许工具白名单（只收紧、绝不放宽）。 */
function narrowStepAllowedTools(
  step: PlanChecklistStep,
  cardTightenedTools: readonly string[],
  hasExplicitCardTools: boolean,
  overrideAllowedTools?: readonly string[],
): string[] {
  const cardSet = new Set(cardTightenedTools);
  const stepRequired = normalizeUniqueStrings(step.requiredTools);

  let base: string[];
  if (stepRequired.length > 0) {
    base = stepRequired.filter((tool) => cardSet.has(tool));
  } else if (hasExplicitCardTools || cardTightenedTools.length > 0) {
    base = [...cardTightenedTools];
  } else {
    base = [];
  }

  if (overrideAllowedTools === undefined) {
    return base;
  }

  const overrideSet = new Set(normalizeUniqueStrings(overrideAllowedTools));
  return base.filter((tool) => overrideSet.has(tool));
}

/**
 * 构建计划卡的受控协作派发方案：
 *  1. 校验指派条目（未知/重复/已跳过/未批准 stepId 均抛 400）；
 *  2. 校验 `dependsOnStepIds` 合法性与 DAG 无环性（自依赖/未知依赖/成环抛 400）；
 *  3. 按依赖层级构造有序执行波次（waves），波次内保持原计划步骤顺序；
 *  4. 复用 `writeScopesOverlap` 扫描所有可能并发执行的步骤对（互非依赖祖先），输出冲突列表；
 *  5. 按步骤与计划卡授权范围收紧单步 `allowedTools`（绝不放宽）。
 */
export function buildCrewDispatchPlan(
  steps: readonly PlanChecklistStep[],
  assignments: readonly CrewStepAssignmentInput[] = [],
  options: BuildCrewDispatchPlanOptions = {},
): CrewDispatchPlan {
  const allStepsById = new Map<string, PlanChecklistStep>();
  const stepOrder = new Map<string, number>();
  steps.forEach((step, index) => {
    allStepsById.set(step.id, step);
    stepOrder.set(step.id, index);
  });

  const dispatchableSteps = steps.filter((step) =>
    isApprovedExecutableStatus(step.status),
  );
  const dispatchableSet = new Set(dispatchableSteps.map((step) => step.id));
  const skippedStepIds = steps
    .filter((step) => step.status === "skipped")
    .map((step) => step.id);

  const assignmentByStepId = new Map<string, CrewStepAssignmentInput>();
  for (const item of assignments ?? []) {
    const stepId = typeof item?.stepId === "string" ? item.stepId.trim() : "";
    if (!stepId) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "assignments 中存在空的 stepId",
      });
    }
    if (assignmentByStepId.has(stepId)) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `assignments 存在重复的 stepId：${stepId}`,
      });
    }
    const target = allStepsById.get(stepId);
    if (!target) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `计划卡中不存在步骤：${stepId}`,
      });
    }
    if (target.status === "skipped") {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `已跳过的步骤不允许派发执行：${stepId}`,
      });
    }
    if (!dispatchableSet.has(stepId)) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `未批准的步骤不允许派发执行：${stepId}（当前状态：${target.status}）`,
      });
    }
    assignmentByStepId.set(stepId, item);
  }

  if (dispatchableSteps.length === 0) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: "计划卡中没有已批准的可执行步骤",
    });
  }

  const dependsOnMap = new Map<string, string[]>();
  const writeScopesMap = new Map<string, string[]>();

  for (const step of dispatchableSteps) {
    const assignment = assignmentByStepId.get(step.id);
    const deps = normalizeUniqueStrings(assignment?.dependsOnStepIds);
    for (const depId of deps) {
      if (depId === step.id) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: `步骤 ${step.id} 不能依赖自身`,
        });
      }
      const depStep = allStepsById.get(depId);
      if (!depStep) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: `步骤 ${step.id} 依赖的前置步骤不存在：${depId}`,
        });
      }
      if (!dispatchableSet.has(depId)) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: `步骤 ${step.id} 依赖的前置步骤未批准或已跳过：${depId}`,
        });
      }
    }
    dependsOnMap.set(step.id, deps);
    writeScopesMap.set(
      step.id,
      normalizeCrewWriteScopes(assignment?.writeScopes),
    );
  }

  const dispatchableIds = dispatchableSteps.map((step) => step.id);
  const cycle = findDependencyCycle(dispatchableIds, dependsOnMap);
  if (cycle) {
    throw new AppError("CREW_DEPENDENCY_CYCLE", {
      message: `步骤依赖存在环路：${cycle.join(" -> ")}`,
      cycle,
    });
  }

  // Kahn 拓扑分层：逐波剥离入度为 0 的步骤，波内按原计划顺序排列
  const inDegree = new Map<string, number>();
  const dependents = new Map<string, string[]>();
  for (const stepId of dispatchableIds) {
    const deps = dependsOnMap.get(stepId) ?? [];
    inDegree.set(stepId, deps.length);
    for (const depId of deps) {
      const list = dependents.get(depId) ?? [];
      list.push(stepId);
      dependents.set(depId, list);
    }
  }

  const waveIndexByStep = new Map<string, number>();
  let frontier = dispatchableIds.filter((id) => (inDegree.get(id) ?? 0) === 0);
  let waveIdx = 0;
  const orderedIds: string[] = [];

  while (frontier.length > 0) {
    frontier.sort(
      (left, right) => (stepOrder.get(left) ?? 0) - (stepOrder.get(right) ?? 0),
    );
    const nextFrontier: string[] = [];
    for (const stepId of frontier) {
      waveIndexByStep.set(stepId, waveIdx);
      orderedIds.push(stepId);
      for (const childId of dependents.get(stepId) ?? []) {
        const nextDeg = (inDegree.get(childId) ?? 1) - 1;
        inDegree.set(childId, nextDeg);
        if (nextDeg === 0) {
          nextFrontier.push(childId);
        }
      }
    }
    frontier = nextFrontier;
    waveIdx += 1;
  }

  const { tightenedAllowedTools } = computeTightenedAllowedTools(
    steps,
    options.baseAllowedTools,
  );
  const hasExplicitCardTools = Array.isArray(options.baseAllowedTools);

  const plannedSteps: CrewDispatchStepPlan[] = orderedIds.map((stepId) => {
    const step = allStepsById.get(stepId)!;
    const assignment = assignmentByStepId.get(stepId);
    const waveIndex = waveIndexByStep.get(stepId) ?? 0;
    return {
      stepId: step.id,
      title: step.title,
      detail: step.detail,
      riskTier: step.riskTier ?? null,
      waveIndex,
      dependsOnStepIds: [...(dependsOnMap.get(stepId) ?? [])],
      assigneeEmployeeId: normalizeOptionalId(assignment?.assigneeEmployeeId),
      verifierEmployeeId: normalizeOptionalId(assignment?.verifierEmployeeId),
      writeScopes: [...(writeScopesMap.get(stepId) ?? [])],
      allowedTools: narrowStepAllowedTools(
        step,
        tightenedAllowedTools,
        hasExplicitCardTools,
        assignment?.allowedTools,
      ),
    };
  });

  const waveBuckets = new Map<number, CrewDispatchStepPlan[]>();
  for (const planned of plannedSteps) {
    const list = waveBuckets.get(planned.waveIndex) ?? [];
    list.push(planned);
    waveBuckets.set(planned.waveIndex, list);
  }
  const waves: CrewDispatchWave[] = [...waveBuckets.entries()]
    .sort(([a], [b]) => a - b)
    .map(([index, waveSteps]) => ({
      waveIndex: index,
      stepIds: waveSteps.map((s) => s.stepId),
      steps: waveSteps,
    }));

  // 并发步骤写作用域重叠检测：凡互不为传递依赖祖先的步骤对均可并发运行
  const ancestors = computeTransitiveAncestors(orderedIds, dependsOnMap);
  const collisions: CrewWriteScopeCollision[] = [];
  for (let i = 0; i < plannedSteps.length; i += 1) {
    const left = plannedSteps[i];
    if (left.writeScopes.length === 0) continue;
    for (let j = i + 1; j < plannedSteps.length; j += 1) {
      const right = plannedSteps[j];
      if (right.writeScopes.length === 0) continue;
      const rightDependsOnLeft = ancestors.get(right.stepId)?.has(left.stepId);
      const leftDependsOnRight = ancestors.get(left.stepId)?.has(right.stepId);
      if (rightDependsOnLeft || leftDependsOnRight) continue;

      for (const leftScope of left.writeScopes) {
        for (const rightScope of right.writeScopes) {
          if (!writeScopesOverlap(leftScope, rightScope)) continue;
          collisions.push({
            leftStepId: left.stepId,
            rightStepId: right.stepId,
            leftScope,
            rightScope,
            leftWaveIndex: left.waveIndex,
            rightWaveIndex: right.waveIndex,
            reason: `并发步骤 ${left.stepId}（${leftScope}）与 ${right.stepId}（${rightScope}）存在写作用域重叠`,
          });
        }
      }
    }
  }

  return {
    steps: plannedSteps,
    waves,
    collisions,
    hasCollisions: collisions.length > 0,
    tightenedAllowedTools,
    skippedStepIds,
  };
}

/**
 * 中英双语保守 token 估算器：
 *  - 中日韩表意字符按 1 token/字计数（避免中文长文本被 `/4` 严重低估）；
 *  - 其余 ASCII/拉丁字符按每 4 字符 1 token 向上取整。
 */
export function estimateTokenCount(text: string): number {
  if (!text) return 0;
  let cjk = 0;
  let other = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    if (
      (code >= 0x3400 && code <= 0x9fff) ||
      (code >= 0xf900 && code <= 0xfaff) ||
      (code >= 0x3040 && code <= 0x30ff) ||
      (code >= 0xac00 && code <= 0xd7af)
    ) {
      cjk += 1;
    } else {
      other += 1;
    }
  }
  return cjk + Math.ceil(other / 4);
}

/** 统计探索图节点各状态数量（自动排除保留目标节点 `__goal__`）。 */
export function computeMindMapStatusCounts(
  nodes: readonly MindMapFooterNodeInput[],
): MindMapStatusCounts {
  let open = 0;
  let verified = 0;
  let solved = 0;
  let refuted = 0;

  for (const node of nodes) {
    if (!node || node.nodeKey === MIND_MAP_GOAL_NODE_KEY) continue;
    if (node.status === "open") open += 1;
    else if (node.status === "verified") verified += 1;
    else if (node.status === "solved") solved += 1;
    else if (node.status === "refuted") refuted += 1;
  }

  return {
    total: open + verified + solved + refuted,
    open,
    verified,
    solved,
    refuted,
  };
}

function scrubInlineText(raw: string, maxChars: number): string {
  const scrubbed = sanitizeSecrets(raw, { maxLength: maxChars * 2 })
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (scrubbed.length <= maxChars) return scrubbed;
  return `${scrubbed.slice(0, Math.max(1, maxChars - 1))}…`;
}

function trimToTokenBudget(text: string, maxTokens: number): string {
  if (maxTokens <= 0) return "";
  if (estimateTokenCount(text) <= maxTokens) return text;

  const hasClosingBracket = text.endsWith("]");
  const suffix = hasClosingBracket ? "…]" : "…";
  const body = hasClosingBracket ? text.slice(0, -1) : text;

  const chars = [...body];
  let low = 0;
  let high = chars.length;
  let best = "";

  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    const candidate = `${chars.slice(0, mid).join("").trimEnd()}${suffix}`;
    if (estimateTokenCount(candidate) <= maxTokens) {
      best = candidate;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }

  if (best) return best;
  // 极小预算兜底：从前缀逐字裁切直至严格满足预算
  let fallback = "";
  for (const ch of text) {
    const next = fallback + ch;
    if (estimateTokenCount(next) > maxTokens) break;
    fallback = next;
  }
  return fallback;
}

function appendBoundedSection(
  current: string,
  sectionLabel: string,
  items: readonly string[],
  maxTokens: number,
): string {
  if (items.length === 0) return current;

  const prefix = `${current} | ${sectionLabel}: `;
  const chosen: string[] = [];

  for (let i = 0; i < items.length; i += 1) {
    const remaining = items.length - (i + 1);
    const candidateItems = [...chosen, items[i]];
    const moreTag = remaining > 0 ? `, +${remaining} more` : "";
    const candidate = `${prefix}${candidateItems.join(", ")}${moreTag}]`;
    if (estimateTokenCount(candidate) <= maxTokens) {
      chosen.push(items[i]);
      continue;
    }
    break;
  }

  if (chosen.length === 0) {
    const summaryOnly = `${prefix}+${items.length} more]`;
    if (estimateTokenCount(summaryOnly) <= maxTokens) {
      return `${prefix}+${items.length} more`;
    }
    return current;
  }

  const omitted = items.length - chosen.length;
  const tail = omitted > 0 ? `, +${omitted} more` : "";
  return `${prefix}${chosen.join(", ")}${tail}`;
}

/**
 * 渲染紧凑有界的探索图实时调查注脚，用于在上下文压缩后保留活跃假设与结论脉络。
 *
 * 格式：
 * `[Investigation Graph: N open, M verified, K solved, R refuted | Open: ...]`
 *
 * 严格保证 `estimateTokenCount(result) <= maxTokens`（默认 300 tokens）。
 */
export function renderMindMapLiveFooter(
  nodes: readonly MindMapFooterNodeInput[],
  edges: readonly MindMapFooterEdgeInput[],
  maxTokens = DEFAULT_MIND_MAP_FOOTER_MAX_TOKENS,
): string {
  const budget = Number.isFinite(maxTokens) ? Math.floor(maxTokens) : 0;
  if (budget <= 0) return "";

  const realNodes = (nodes ?? []).filter(
    (node): node is MindMapFooterNodeInput =>
      Boolean(node) && node.nodeKey !== MIND_MAP_GOAL_NODE_KEY,
  );
  const counts = computeMindMapStatusCounts(realNodes);

  let footer = `[Investigation Graph: ${counts.open} open, ${counts.verified} verified, ${counts.solved} solved, ${counts.refuted} refuted`;

  if (realNodes.length === 0) {
    return trimToTokenBudget(`${footer}]`, budget);
  }

  const formatNodeItem = (node: MindMapFooterNodeInput): string => {
    const safeTitle = scrubInlineText(node.title || node.nodeKey, 48);
    return `${node.nodeKey}(${safeTitle})`;
  };

  const buckets: ReadonlyArray<{ status: MindMapStatus; label: string }> = [
    { status: "open", label: "Open" },
    { status: "verified", label: "Verified" },
    { status: "solved", label: "Solved" },
    { status: "refuted", label: "Refuted" },
  ];

  for (const bucket of buckets) {
    const matching = realNodes
      .filter((node) => node.status === bucket.status)
      .sort((a, b) => a.nodeKey.localeCompare(b.nodeKey))
      .map(formatNodeItem);
    footer = appendBoundedSection(footer, bucket.label, matching, budget);
  }

  const realEdges = (edges ?? []).filter(
    (edge): edge is MindMapFooterEdgeInput =>
      Boolean(edge) && Boolean(edge.fromKey) && Boolean(edge.toKey),
  );
  if (realEdges.length > 0) {
    const formattedEdges = [...realEdges]
      .sort(
        (a, b) =>
          a.fromKey.localeCompare(b.fromKey) ||
          a.toKey.localeCompare(b.toKey) ||
          a.rel.localeCompare(b.rel),
      )
      .map((edge) => {
        const rel = scrubInlineText(edge.rel || "relates", 24);
        return `${edge.fromKey}-[${rel}]->${edge.toKey}`;
      });
    footer = appendBoundedSection(footer, "Links", formattedEdges, budget);
  }

  return trimToTokenBudget(`${footer}]`, budget);
}

/**
 * 裁剪并脱敏编辑分支会话标题，严格保证不超过 `maxLength`（默认 255 字符，匹配 DB varchar(255)）。
 */
export function clipForkedSessionTitle(params: {
  parentTitle?: string | null;
  fallbackKind: string;
  editStepSeq: number;
  customTitle?: string | null;
  maxLength?: number;
}): string {
  const maxLen = Math.max(
    1,
    Math.min(
      MAX_FORKED_SESSION_TITLE_LENGTH,
      params.maxLength ?? MAX_FORKED_SESSION_TITLE_LENGTH,
    ),
  );
  const custom =
    typeof params.customTitle === "string" ? params.customTitle.trim() : "";
  if (custom) {
    const scrubbed = sanitizeSecrets(custom, { maxLength: maxLen })
      .replace(/[\r\n\t]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    return scrubbed.slice(0, maxLen) || `fork @${params.editStepSeq}`;
  }

  const suffix = ` · fork @${params.editStepSeq}`;
  const rawBase =
    typeof params.parentTitle === "string" && params.parentTitle.trim()
      ? params.parentTitle.trim()
      : params.fallbackKind.trim() || "session";
  const scrubbedBase = sanitizeSecrets(rawBase, { maxLength: maxLen })
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  if (suffix.length >= maxLen) {
    return suffix.slice(0, maxLen);
  }
  const availableBase = maxLen - suffix.length;
  const clippedBase =
    scrubbedBase.length <= availableBase
      ? scrubbedBase
      : `${scrubbedBase.slice(0, Math.max(1, availableBase - 1))}…`;
  return `${clippedBase}${suffix}`;
}

/** 生成满足 `AgentTeamTask.subject`（1..200 字符）的脱敏任务标题。 */
export function clipTeamTaskSubject(
  stepId: string,
  title: string,
  maxLength = MAX_TEAM_TASK_SUBJECT_LENGTH,
): string {
  const prefix = `[${stepId}] `;
  const scrubbedTitle = sanitizeSecrets(title || stepId, {
    maxLength: maxLength * 2,
  })
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const combined = `${prefix}${scrubbedTitle}`.trim();
  if (combined.length <= maxLength) return combined;
  return `${combined.slice(0, Math.max(1, maxLength - 1))}…`;
}

/** 构造脱敏且有界的团队任务说明（携带计划卡/步骤/波次/指派/工具白名单元数据）。 */
export function buildCrewTaskDescription(
  cardId: string,
  step: CrewDispatchStepPlan,
): string {
  const metaLines: string[] = [
    `planCardId=${cardId}`,
    `stepId=${step.stepId}`,
    `wave=${step.waveIndex}`,
  ];
  if (step.riskTier) metaLines.push(`riskTier=${step.riskTier}`);
  if (step.assigneeEmployeeId) {
    metaLines.push(`assigneeEmployeeId=${step.assigneeEmployeeId}`);
  }
  if (step.verifierEmployeeId) {
    metaLines.push(`verifierEmployeeId=${step.verifierEmployeeId}`);
  }
  if (step.allowedTools.length > 0) {
    metaLines.push(`allowedTools=${step.allowedTools.join(",")}`);
  }
  const header = `[CrewDispatch ${metaLines.join(" | ")}]`;
  const detail = step.detail?.trim() ?? "";
  const raw = detail ? `${header}\n${detail}` : header;
  return sanitizeSecrets(raw, {
    maxLength: MAX_TEAM_TASK_DESCRIPTION_LENGTH,
  });
}
