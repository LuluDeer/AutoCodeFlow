import { sanitizeSecrets } from "../../../common/utils/sanitize-secrets.util";

export const GOAL_CONTROLLER_VERDICTS = [
  "achieved",
  "continue",
  "wait_user",
  "blocked",
] as const;
export type GoalTurnVerdictKind = (typeof GOAL_CONTROLLER_VERDICTS)[number];

export const GOAL_VERDICT_REASONS = [
  "wall_clock_exceeded",
  "max_rounds_reached",
  "auto_continue_disabled",
  "goal_not_active",
  "human_input_required",
  "approval_required",
  "objective_achieved",
  "progress_in_flight",
  "nudge_injected",
] as const;
export type GoalVerdictReason = (typeof GOAL_VERDICT_REASONS)[number];

export const GOAL_CONTROLLER_MIN_ROUNDS = 1;
export const GOAL_CONTROLLER_MAX_ROUNDS = 20;
export const GOAL_CONTROLLER_MIN_WALL_CLOCK_MINUTES = 5;
export const GOAL_CONTROLLER_MAX_WALL_CLOCK_MINUTES = 240;
export const GOAL_CONTROLLER_MAX_NUDGE_LENGTH = 1500;
export const GOAL_CONTROLLER_MAX_OBJECTIVE_LENGTH = 20_000;
export const GOAL_CONTROLLER_MAX_STOP_REASON_LENGTH = 500;
export const GOAL_CONTROLLER_MAX_SUMMARY_LENGTH = 400;
const OBJECTIVE_PROMPT_PREVIEW_MAX_LENGTH = 600;
const CONTINUATION_PROMPT_MAX_LENGTH = 3200;

export interface EvaluateGoalTurnVerdictInput {
  objective: string;
  assistantReply: string;
  toolCallCount: number;
  failedToolCount: number;
  roundsStarted: number;
  maxGoalRounds: number;
  nowMs: number;
  wallClockDeadlineMs?: number | null;
  pendingNudge?: string | null;
}

export interface EvaluateGoalTurnVerdictOutput {
  verdict: GoalTurnVerdictKind;
  reason: GoalVerdictReason;
  summary: string;
  shouldEnqueueNextTurn: boolean;
  nextContinuationPrompt?: string;
  nudgeConsumed: boolean;
  remainingRounds: number;
  remainingMinutes: number | null;
  evidenceSignals: string[];
}

export interface WallClockBudgetSnapshot {
  remainingMs: number | null;
  remainingMinutes: number | null;
  exceeded: boolean;
}

/**
 * 明确否定“需要等待人工/审批”的表述，在匹配 wait_user 前先剔除，
 * 避免如“无需审批，已全部验证通过”被误判为 wait_user。
 */
const NEGATED_WAIT_ASSURANCE_PATTERNS: readonly RegExp[] = [
  /\bno\s+(?:further\s+)?(?:human\s+|user\s+)?(?:approval|confirmation|input|intervention)\s+(?:is\s+)?(?:required|needed)\b/gi,
  /\bwithout\s+(?:requiring|needing)\s+(?:human\s+|user\s+)?(?:approval|confirmation|input|intervention)\b/gi,
  /\balready\s+(?:approved|confirmed)\b/gi,
  /(?:无需|不需要|不必)(?:人工|用户|再次)?(?:审批|确认|介入|输入|提供)/g,
  /已(?:获|通过)(?:得)?(?:人工)?(?:审批|确认)/g,
];

/** 显式审批等待信号（中英文）。 */
const APPROVAL_WAIT_PATTERNS: readonly RegExp[] = [
  /\b(?:awaiting|waiting\s+for|pending)\s+(?:human\s+|user\s+|your\s+)?approval\b/i,
  /\b(?:requires?|needs?)\s+(?:your\s+|human\s+|explicit\s+)?approval\b/i,
  /\bapproval[\s_-]required\b/i,
  /\bawaiting[\s_-]approval\b/i,
  /\bplease\s+(?:approve|confirm\s+whether|confirm\s+before)\b/i,
  /\b(?:needs?|requires?)\s+(?:your\s+|explicit\s+|human\s+)?confirmation\b/i,
  /等待(?:人工|管理员|您|你)?审批/,
  /待(?:人工)?审批/,
  /(?:需要|请)(?:您|你|人工|管理员)?(?:审批|批准|确认后继续|确认是否|人工确认)/,
  /等待(?:人工|用户)?确认/,
];

/** 显式人工输入 / 澄清 / 决策等待信号（中英文）。 */
const HUMAN_INPUT_WAIT_PATTERNS: readonly RegExp[] = [
  /\b(?:waiting\s+for|awaiting)\s+(?:your|user|human)\s+(?:input|reply|response|decision|clarification)\b/i,
  /\bwaiting[\s_-]input\b/i,
  /\b(?:need|needs|require|requires)\s+(?:your|user|human)\s+(?:input|clarification|decision|intervention)\b/i,
  /\b(?:human\s+intervention|manual\s+action)\s+(?:is\s+)?required\b/i,
  /\bplease\s+(?:provide|clarify|specify|choose|supply|confirm\s+which)\b/i,
  /\bcould\s+you\s+(?:clarify|provide|specify|confirm)\b/i,
  /\bwhich\s+option\s+would\s+you\s+prefer\b/i,
  /等待(?:用户|人工)(?:输入|回复|介入|决策|澄清)/,
  /需要(?:您|你|人工)(?:提供|补充|澄清|介入|处理|决定|选择|确认)/,
  /请(?:您|你)?(?:确认|提供|补充|告知|澄清|选择|决定|回复|告诉我)/,
];

/**
 * 明确否定“存在阻塞/失败”的表述，在匹配阻塞信号前先从副本文本中剔除，
 * 避免“0 unresolved blockers / 无未解决阻塞”被误判为阻塞。
 */
const NEGATED_BLOCKER_ASSURANCE_PATTERNS: readonly RegExp[] = [
  /\b(?:zero|no|0|without\s+any)\s+(?:unresolved\s+|remaining\s+|open\s+)?(?:blockers?|failures?|errors?|remaining\s+tasks?|issues?)\b/gi,
  /\b(?:all|0)\s+failed\s*(?:tests?|checks?|tools?)?\s*(?:=|:)\s*0\b/gi,
  /\b0\s+failed\b/gi,
  /\bfailed\s*:\s*0\b/gi,
  /(?:无|零|没有|0\s*个)(?:任何)?(?:未解决|遗留|残留)?(?:阻塞|失败|报错|异常|待办|遗留问题)/g,
];

/** 未解决阻塞 / 仍在进行中信号（出现则不允许判 achieved）。 */
const UNRESOLVED_BLOCKER_PATTERNS: readonly RegExp[] = [
  /\bunresolved\s+blockers?\b/i,
  /\bblocked\s+by\b/i,
  /\bstill\s+(?:failing|broken|blocked|pending|investigating|working)\b/i,
  /\bnot\s+yet\s+(?:complete|completed|done|finished|verified|resolved)\b/i,
  /\bpartially\s+(?:complete|completed|done)\b/i,
  /\b(?:unable|failed)\s+to\s+(?:complete|finish|resolve|verify|pass)\b/i,
  /\bcannot\s+(?:proceed|complete|finish)\b/i,
  /\bremaining\s+(?:tasks?|steps?|work|items?)\b/i,
  /\bnext\s+steps?\s*:/i,
  /\bstill\s+need\s+to\b/i,
  /\bwill\s+continue\b/i,
  /\b(?:todo|fixme)\s*:/i,
  /(?:尚未|还未|仍未)(?:完成|解决|通过|验证)/,
  /仍(?:然)?(?:存在阻塞|在失败|未解决|需处理)/,
  /(?:部分完成|无法完成|阻塞于|待解决|待完成)/,
  /(?:下一步|接下来将|继续处理)\s*[:：]/,
];

/** 显式目标完成声明信号（中英文）。 */
const COMPLETION_MARKER_PATTERNS: readonly RegExp[] = [
  /\[GOAL_ACHIEVED\]/i,
  /\bGOAL_ACHIEVED\b/,
  /\b(?:status|verdict)\s*:\s*(?:complete|completed|achieved)\b/i,
  /\b(?:objective|goal)\s+(?:is\s+)?(?:achieved|complete|completed|fulfilled|met)\b/i,
  /\b(?:task|work|implementation)\s+(?:is\s+)?(?:successfully\s+)?(?:complete|completed|finished)\b/i,
  /\bsuccessfully\s+completed\b/i,
  /\ball\s+(?:requirements|acceptance\s+criteria|goals|tasks|checks|tests)\s+(?:are\s+|have\s+been\s+)?(?:met|satisfied|completed|passed|passing|verified)\b/i,
  /\bready\s+for\s+(?:review|handover|release|merge)\b/i,
  /目标(?:已)?(?:完成|达成)/,
  /任务(?:已)?(?:全部)?完成/,
  /(?:已|全部)(?:交付|完成全部|验收通过)/,
  /(?:所有|全部)(?:检查|测试|验收项)(?:均)?已通过/,
];

/** 交付物 / 实证支撑信号（用于防止空口“完成”误判）。 */
const DELIVERABLE_EVIDENCE_PATTERNS: readonly RegExp[] = [
  /\b(?:deliverables?|artifacts?|summary\s+of\s+changes|files?\s+(?:created|modified|updated)|verification|evidence|test\s+results?|output|report)\s*[:：]/i,
  /```[\s\S]*?```/,
  /(?:^|\n)\s*(?:[-*+]|\d+\.)\s+\S+/,
  /(?:^|\n)\s*\|.+\|\s*(?:\n|$)/,
  /`[A-Za-z0-9_./-]+\.[A-Za-z0-9]+`/,
  /(?:交付物|产出物|产出清单|改动文件|新建文件|验证结果|执行结果|测试结果|验收结论)\s*[:：]/,
];

function stripPatterns(text: string, patterns: readonly RegExp[]): string {
  let out = text;
  for (const re of patterns) {
    out = out.replace(re, " ");
  }
  return out;
}

function matchesAny(text: string, patterns: readonly RegExp[]): boolean {
  return patterns.some((re) => re.test(text));
}

function normalizeNonNegInt(value: unknown, fallback = 0): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.max(0, Math.floor(value));
}

/**
 * 脱敏并裁剪运行中人工微调指令（nudge），上限 1500 字符；空串返回 null。
 */
export function scrubGoalNudge(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const scrubbed = sanitizeSecrets(trimmed, {
    maxLength: GOAL_CONTROLLER_MAX_NUDGE_LENGTH,
  }).trim();
  return scrubbed.length > 0 ? scrubbed : null;
}

/**
 * 脱敏并裁剪目标说明（objective），上限 20000 字符。
 */
export function scrubGoalObjective(raw: unknown): string {
  if (typeof raw !== "string") return "";
  const trimmed = raw.trim();
  if (!trimmed) return "";
  return sanitizeSecrets(trimmed, {
    maxLength: GOAL_CONTROLLER_MAX_OBJECTIVE_LENGTH,
  }).trim();
}

/**
 * 脱敏并裁剪短文本原因/摘要。
 */
export function scrubGoalText(
  raw: unknown,
  maxLength: number = GOAL_CONTROLLER_MAX_SUMMARY_LENGTH,
): string {
  if (typeof raw !== "string") return "";
  const trimmed = raw.trim();
  if (!trimmed) return "";
  return sanitizeSecrets(trimmed, { maxLength }).trim();
}

/**
 * 计算剩余墙钟预算（毫秒 / 向上取整分钟 / 是否已超限）。
 */
export function computeWallClockBudget(
  wallClockDeadlineMs: number | null | undefined,
  nowMs: number,
): WallClockBudgetSnapshot {
  if (
    typeof wallClockDeadlineMs !== "number" ||
    !Number.isFinite(wallClockDeadlineMs)
  ) {
    return { remainingMs: null, remainingMinutes: null, exceeded: false };
  }
  const safeNow = Number.isFinite(nowMs) ? nowMs : Date.now();
  const delta = wallClockDeadlineMs - safeNow;
  if (delta <= 0) {
    return { remainingMs: 0, remainingMinutes: 0, exceeded: true };
  }
  return {
    remainingMs: delta,
    remainingMinutes: Math.ceil(delta / 60_000),
    exceeded: false,
  };
}

/**
 * 组装非破坏性续推提示词：
 *  - 明确要求保留已有进度与产出物，不推倒重来；
 *  - 注入剩余轮次与墙钟预算约束；
 *  - 如有待消费 `pendingNudge`，已脱敏且 <= 1500 字，单独用边界块注入。
 */
export function assembleContinuationPrompt(params: {
  objective: string;
  remainingRounds: number;
  maxGoalRounds: number;
  remainingMinutes: number | null;
  failedToolCount: number;
  scrubbedNudge: string | null;
}): string {
  const objectivePreview = sanitizeSecrets((params.objective || "").trim(), {
    maxLength: OBJECTIVE_PROMPT_PREVIEW_MAX_LENGTH,
  });

  const budgetParts: string[] = [
    `remaining_rounds=${params.remainingRounds}/${params.maxGoalRounds}`,
  ];
  if (params.remainingMinutes !== null) {
    budgetParts.push(`remaining_wall_clock_minutes=${params.remainingMinutes}`);
  }

  const lines: string[] = [
    "[Autonomous Goal Continuation — Non-Destructive Resume]",
    `Objective: ${objectivePreview || "(see active session goal)"}`,
    `Budget: ${budgetParts.join(", ")}`,
    "Instructions: Preserve all completed progress and verified artifacts from prior turns; do not discard or redo already verified work. Continue directly with the next concrete step toward the objective.",
  ];

  if (params.failedToolCount > 0) {
    lines.push(
      `Recovery Note: ${params.failedToolCount} tool call(s) failed in the previous turn. Diagnose and resolve those failures with verified evidence before concluding.`,
    );
  }

  if (params.scrubbedNudge) {
    lines.push(
      "[Mid-Flight Operator Guidance]",
      params.scrubbedNudge,
      "[/Mid-Flight Operator Guidance]",
    );
  }

  lines.push(
    "Exit Criteria: Once all acceptance criteria are verified with zero unresolved blockers, provide concrete deliverable evidence and mark [GOAL_ACHIEVED]. If human approval or clarification is strictly required, state the exact question/approval request clearly and stop.",
  );

  const joined = lines.join("\n");
  return sanitizeSecrets(joined, {
    maxLength: CONTINUATION_PROMPT_MAX_LENGTH,
  });
}

/**
 * 纯函数回复判定器与续推提示词组装器（零 I/O、零 LLM 调用、确定性可单测）。
 *
 * 严格判定优先级：
 *  1. 硬停闸门优先：
 *     - 墙钟到期（`nowMs >= wallClockDeadlineMs`）→ `'blocked'` (`reason: 'wall_clock_exceeded'`)
 *     - 轮次耗尽（`roundsStarted >= maxGoalRounds`）→ `'blocked'` (`reason: 'max_rounds_reached'`)
 *  2. 显式人工审批 / 输入等待 → `'wait_user'` (`'approval_required'` | `'human_input_required'`)
 *  3. 有实证支撑且无未解决阻塞的目标达成 → `'achieved'` (`reason: 'objective_achieved'`)
 *  4. 其余情况 → `'continue'`，生成非破坏性续推提示词并消费脱敏后的 `pendingNudge`（<= 1500 字）
 */
export function evaluateGoalTurnVerdict(
  input: EvaluateGoalTurnVerdictInput,
): EvaluateGoalTurnVerdictOutput {
  const roundsStarted = normalizeNonNegInt(input.roundsStarted, 0);
  const maxGoalRounds = Math.max(1, normalizeNonNegInt(input.maxGoalRounds, 1));
  const toolCallCount = normalizeNonNegInt(input.toolCallCount, 0);
  const failedToolCount = normalizeNonNegInt(input.failedToolCount, 0);
  const nowMs = Number.isFinite(input.nowMs) ? input.nowMs : Date.now();
  const remainingRounds = Math.max(0, maxGoalRounds - roundsStarted);
  const wallClock = computeWallClockBudget(input.wallClockDeadlineMs, nowMs);

  // 1a. 硬停闸门 #1：墙钟截止时间已到（最高优先级，先于任何回复文本判定）。
  if (wallClock.exceeded) {
    return {
      verdict: "blocked",
      reason: "wall_clock_exceeded",
      summary:
        "Autonomous goal execution reached the wall-clock deadline and has been stopped.",
      shouldEnqueueNextTurn: false,
      nudgeConsumed: false,
      remainingRounds,
      remainingMinutes: 0,
      evidenceSignals: ["hard_stop:wall_clock_exceeded"],
    };
  }

  // 1b. 硬停闸门 #2：轮次上限已达。
  if (roundsStarted >= maxGoalRounds) {
    return {
      verdict: "blocked",
      reason: "max_rounds_reached",
      summary: `Autonomous goal execution reached the maximum round budget (${roundsStarted}/${maxGoalRounds}).`,
      shouldEnqueueNextTurn: false,
      nudgeConsumed: false,
      remainingRounds: 0,
      remainingMinutes: wallClock.remainingMinutes,
      evidenceSignals: ["hard_stop:max_rounds_reached"],
    };
  }

  const reply =
    typeof input.assistantReply === "string" ? input.assistantReply.trim() : "";

  // 2. 显式人工审批或用户输入等待检测（先剔除“无需审批/无需输入”等显式否定）。
  if (reply.length > 0) {
    const waitProbe = stripPatterns(reply, NEGATED_WAIT_ASSURANCE_PATTERNS);
    const awaitingApproval = matchesAny(waitProbe, APPROVAL_WAIT_PATTERNS);
    const awaitingHumanInput = matchesAny(waitProbe, HUMAN_INPUT_WAIT_PATTERNS);

    if (awaitingApproval || awaitingHumanInput) {
      const signals: string[] = [];
      if (awaitingApproval) signals.push("wait_user:approval_marker");
      if (awaitingHumanInput) signals.push("wait_user:human_input_marker");
      return {
        verdict: "wait_user",
        reason: awaitingApproval ? "approval_required" : "human_input_required",
        summary: awaitingApproval
          ? "Assistant reply explicitly requested human approval before continuing."
          : "Assistant reply explicitly requested human input or clarification before continuing.",
        shouldEnqueueNextTurn: false,
        nudgeConsumed: false,
        remainingRounds,
        remainingMinutes: wallClock.remainingMinutes,
        evidenceSignals: signals,
      };
    }
  }

  // 3. 有实证支撑且零未解决阻塞的目标达成检测。
  const evidenceSignals: string[] = [];
  if (reply.length > 0) {
    const blockerProbe = stripPatterns(
      reply,
      NEGATED_BLOCKER_ASSURANCE_PATTERNS,
    );
    const hasReplyBlocker = matchesAny(
      blockerProbe,
      UNRESOLVED_BLOCKER_PATTERNS,
    );
    const hasToolFailure = failedToolCount > 0;
    const hasCompletionMarker = matchesAny(reply, COMPLETION_MARKER_PATTERNS);
    const hasDeliverableEvidence = matchesAny(
      reply,
      DELIVERABLE_EVIDENCE_PATTERNS,
    );
    const hasSuccessfulToolEvidence =
      toolCallCount > 0 && failedToolCount === 0;

    if (
      hasCompletionMarker &&
      !hasReplyBlocker &&
      !hasToolFailure &&
      (hasDeliverableEvidence || hasSuccessfulToolEvidence)
    ) {
      evidenceSignals.push("completion:explicit_marker");
      if (hasDeliverableEvidence) {
        evidenceSignals.push("evidence:deliverable_content");
      }
      if (hasSuccessfulToolEvidence) {
        evidenceSignals.push(`evidence:tool_calls_ok:${toolCallCount}`);
      }
      return {
        verdict: "achieved",
        reason: "objective_achieved",
        summary:
          "Objective marked achieved with evidence-backed deliverables and zero unresolved blockers.",
        shouldEnqueueNextTurn: false,
        nudgeConsumed: false,
        remainingRounds,
        remainingMinutes: wallClock.remainingMinutes,
        evidenceSignals,
      };
    }

    if (hasToolFailure) {
      evidenceSignals.push(`blocker:failed_tools:${failedToolCount}`);
    }
    if (hasReplyBlocker) {
      evidenceSignals.push("blocker:unresolved_in_reply");
    }
    if (
      hasCompletionMarker &&
      !hasDeliverableEvidence &&
      !hasSuccessfulToolEvidence
    ) {
      evidenceSignals.push("missing_evidence:deliverable_required");
    }
  } else {
    evidenceSignals.push("reply:empty");
  }

  // 4. 默认续推：组装非破坏性续推提示词，并脱敏消费 pendingNudge（<= 1500 字）。
  const scrubbedNudge = scrubGoalNudge(input.pendingNudge);
  const nudgeConsumed = scrubbedNudge !== null;
  if (nudgeConsumed) {
    evidenceSignals.push("nudge:injected");
  }
  const nextContinuationPrompt = assembleContinuationPrompt({
    objective: input.objective,
    remainingRounds,
    maxGoalRounds,
    remainingMinutes: wallClock.remainingMinutes,
    failedToolCount,
    scrubbedNudge,
  });

  return {
    verdict: "continue",
    reason: nudgeConsumed ? "nudge_injected" : "progress_in_flight",
    summary: nudgeConsumed
      ? "Goal remains in flight; enqueuing non-destructive continuation turn with operator mid-flight guidance."
      : "Goal remains in flight; enqueuing non-destructive continuation turn.",
    shouldEnqueueNextTurn: true,
    nextContinuationPrompt,
    nudgeConsumed,
    remainingRounds,
    remainingMinutes: wallClock.remainingMinutes,
    evidenceSignals,
  };
}
