/**
 * P0-1 · 编排节点「这次 run 该干什么」的提示词解析（纯函数：零 DI、零 IO、无 Nest 依赖）。
 *
 * ## 它修的是什么
 *
 * 既有 `OrchestrationNodeTransportAdapter.resolveInstruction` 只读
 * `input_snapshot.instruction|goal` 与 `input_snapshot.nodeConfig`：而真实 run 里
 * `startRun` 给根节点写的是 `inputSnapshot: {}`、run 的 `context_snapshot` 只被投
 * 影成 `graph.start` span 的**键名**，于是节点拿到的永远是
 * `DEFAULT_INSTRUCTION + nodeId` 这句兜底文案——执行侧不知道这一单要干什么。
 *
 * ## 分层（优先级从高到低，只取**第一层命中**）
 *
 * 1. `nodeConfig.instruction|goal` —— 节点定义里写死的部署态指令；
 * 2. `nodeInputSnapshot.instruction|goal` —— 节点实例快照显式声明的本次指令
 *    （fork / 委派 / 既有 e2e 都从这里带 `instruction`，故**保留在配置层之后**，
 *    不并进 run 层，免得 `sources` 说错话）；
 * 3. `runContextSnapshot.instruction|goal` —— 委派 dispatch / a2a 写进
 *    `orchestration_run.context_snapshot` 的本次 run 上下文；这两个键缺席时退回
 *    同一层的 `handoffNote` / `expectedOutcome`（委派正文约定的键名，见
 *    `gate-inventory.ts` 的 `effectBound: persisted` 说明）与 `title`；
 * 4. 直接前驱节点的结果摘要（见下）；
 * 5. `DEFAULT_INSTRUCTION` 兜底（保留 nodeId，排障时能认出是哪颗节点）。
 *
 * `sources` 逐条回填「这段话来自哪一层」：值是 `层名.键名` 或 `upstream:<节点>`，
 * 兜底为 `default`。消费方（transport adapter）把它写进会话快照，trace 与排障可
 * 直接看出这次提示是配置来的、委派手记来的，还是又一次落回了兜底。
 *
 * ## 上游摘要的三条硬边界
 *
 * - **只取直接前驱**：前驱集由调用方从 `orchestration_edge.to_node_id = 本节点`
 *   （同 run、每前驱最新 attempt）查出来传进来；本函数不再扩图——隔层/旁支文本
 *   不是本节点的输入。
 * - **只取结论字段**：`result.summary` / `result.conclusion` / `result.output`
 *   里的字符串（或 `result` 本身是字符串时）。**绝不做 `JSON.stringify(result)`**
 *   ——那是把别人的整个自由文本 dump 进提示。
 * - **每条 ≤400 字符、总预算 ≤2000 字符，溢出按整条停止**：不写半条、不留
 *   「- 【x】前半」这种半截条目。
 *
 * ## 安全取舍（刻意不做内容过滤）
 *
 * `contextSnapshot` 与 `node_run.result` 都是**别人写的自由文本**，本函数只做
 * 长度截断与层级来源标注，**不做内容过滤/脱敏**：注入护栏不在这里（在会话/工具
 * 面），在这里做半吊子的关键词过滤只会给出「已净化」的错觉，还会误删正常业务
 * 正文。截断本身也按句读边界收口：超出上限时退到最近的句号/换行/分号再补 `…`，
 * 避免把结论切成「……因此需要先回滚」→「……因此需要先回」这种歧义半句；找不到
 * 合格断点就贴着上限硬断并同样补 `…`（尾部标记始终说明「后面还有」）。
 */
import { asText } from "./transport-support.util";

/** 节点没有拿到任何可用指令时的兜底目标（与 employee_run 的 DEFAULT_GOAL 同风格）。 */
export const DEFAULT_INSTRUCTION = "按节点职责执行本次编排任务";

/** 配置/上下文层单条指令的长度上限（UTF-16 码元，含尾部 `…`）。 */
export const MAX_INSTRUCTION_CHARS = 4000;

/** 上游单条摘要（含 `- 【节点】` 前缀）的字符上限。 */
export const UPSTREAM_RESULT_ENTRY_MAX_CHARS = 400;

/** 上游摘要段落的总预算（含段首说明行；溢出即整条停止）。 */
export const UPSTREAM_RESULT_TOTAL_MAX_CHARS = 2000;

/** 唯一允许进入提示的上游结果字段（结论性字符串）。 */
const CONCLUSION_FIELDS = ["summary", "conclusion", "output"] as const;

/** 上游摘要的段首说明：让读到这段提示的模型知道「这是别人给我的上下文」。 */
const UPSTREAM_HEADER =
  "以下内容来自本次 run 的直接前驱节点产出（只取结论字段，已按长度截断）：";

/** 断句标记：句号/问叹/换行/分号（中英各一份）。 */
const SENTENCE_MARKS: readonly string[] = [
  "。",
  "！",
  "？",
  "\n",
  "；",
  ". ",
  "! ",
  "? ",
  "; ",
];

/** 显式指定 `nodeConfig` 层的键名（层名会被原样写进 `sources`）。 */
const CONFIG_LAYER = "nodeConfig";
const SNAPSHOT_LAYER = "nodeInputSnapshot";
const RUN_LAYER = "runContextSnapshot";

/** 一条上游节点结果（DB 行投影：`nodeId` / `nodeKey` / `result`）。 */
export interface UpstreamNodeResult {
  nodeId: string;
  nodeKey?: string | null;
  result: unknown;
}

/** 解析入参（四层来源 + nodeId，全部宽松：畸形值按「缺席」处理，绝不抛）。 */
export interface ResolveNodeInstructionInput {
  /** 节点定义配置（部署态指令来源）。 */
  nodeConfig?: unknown;
  /** 节点实例快照（`orchestration_node_run.input_snapshot`，fork/委派带出的显式指令）。 */
  nodeInputSnapshot?: unknown;
  /** 本次 run 的上下文快照（`orchestration_run.context_snapshot`）。 */
  runContextSnapshot?: unknown;
  /** 直接前驱结果（调用方已按入边筛选，本函数只做摘要与预算）。 */
  upstreamResults?: readonly UpstreamNodeResult[] | null;
  nodeId?: string | null;
}

/** 解析结果：指令正文 + 逐层来源标注。 */
export interface ResolvedNodeInstruction {
  instruction: string;
  sources: string[];
}

/**
 * 按句读边界把文本压到 `maxChars` 以内（含尾部 `…`）。
 *
 * 只有断点落在后半段才算「完整的一句」；否则宁可贴着上限硬断——两种路径都会补
 * `…`，读的人不会把截断当成全文。
 */
export function truncateAtBreath(text: string, maxChars: number): string {
  const value = text.trim();
  if (value.length <= maxChars) return value;
  if (maxChars <= 1) return "…";
  const window = value.slice(0, maxChars - 1);
  let cut = 0;
  for (const mark of SENTENCE_MARKS) {
    const idx = window.lastIndexOf(mark);
    if (idx >= 0) cut = Math.max(cut, idx + mark.length);
  }
  if (cut >= Math.ceil(window.length / 2)) {
    return `${value.slice(0, cut).trimEnd()}…`;
  }
  return `${window.trimEnd()}…`;
}

/** 只认结论字段：`summary`/`conclusion`/`output` 的字符串值，或 `result` 本身是字符串。 */
function conclusionOf(result: unknown): string | null {
  if (typeof result === "string") return asText(result);
  if (!isPlainObject(result)) return null;
  for (const field of CONCLUSION_FIELDS) {
    const text = asText(result[field]);
    if (text) return text;
  }
  return null;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * 前驱结果 → 提示段落。返回 `null` = 一条可用摘要都没有（交由下一层兜底）。
 *
 * 预算是「整条」口径：某条 `line.length + 1`（含换行）会超出剩余预算就停，不再
 * 尝试更短的后续条目——后面的条目可能更短，但拼进去会让顺序变成「长条之后接
 * 碎条」，读起来像随手截断；整条停止 + 段首说明里的「已按长度截断」更诚实。
 */
export function summarizeUpstreamResults(
  rows: readonly UpstreamNodeResult[] | null | undefined,
): ResolvedNodeInstruction | null {
  if (!rows || rows.length === 0) return null;
  const lines: string[] = [];
  const sources: string[] = [];
  let used = UPSTREAM_HEADER.length + 1;
  for (const row of rows) {
    const nodeId = asText(row?.nodeId);
    if (!nodeId) continue;
    const conclusion = conclusionOf(row.result);
    if (!conclusion) continue;
    const label = asText(row.nodeKey) ?? nodeId;
    const prefix = `- 【${label}】`;
    const body = truncateAtBreath(
      conclusion,
      Math.max(24, UPSTREAM_RESULT_ENTRY_MAX_CHARS - prefix.length),
    );
    const line = `${prefix}${body}`;
    if (used + line.length + 1 > UPSTREAM_RESULT_TOTAL_MAX_CHARS) break;
    lines.push(line);
    sources.push(`upstream:${label}`);
    used += line.length + 1;
  }
  if (lines.length === 0) return null;
  return {
    instruction: `${UPSTREAM_HEADER}\n${lines.join("\n")}`,
    sources,
  };
}

/** 同层键名扫描：`instruction` > `goal`。 */
function pickByKeys(
  snapshot: Record<string, unknown>,
  layer: string,
): ResolvedNodeInstruction | null {
  for (const field of ["instruction", "goal"]) {
    const text = asText(snapshot[field]);
    if (text) {
      return {
        instruction: truncateAtBreath(text, MAX_INSTRUCTION_CHARS),
        sources: [`${layer}.${field}`],
      };
    }
  }
  return null;
}

/**
 * run 上下文层：先 `instruction`/`goal`（调用方显式指令），再委派正文
 * `handoffNote`/`expectedOutcome`（可同层合并，`sources` 逐键回填），最后 `title`。
 *
 * 为什么收 handoffNote：委派 dispatch 写进 `contextSnapshot` 的正是这三件文本
 * （没有 `instruction` 键），而这三件按 `delegate-tool.ts` 的契约就是「接收方无人
 * 值守执行时的指令依据」；只认 `instruction|goal` 会让委派节点继续落回兜底文案。
 */
function fromRunContextSnapshot(
  snapshot: Record<string, unknown>,
): ResolvedNodeInstruction | null {
  const explicit = pickByKeys(snapshot, RUN_LAYER);
  if (explicit) return explicit;
  const handoff = asText(snapshot.handoffNote);
  const outcome = asText(snapshot.expectedOutcome);
  if (handoff || outcome) {
    const parts: string[] = [];
    const sources: string[] = [];
    if (handoff) {
      parts.push(`交接说明：${handoff}`);
      sources.push(`${RUN_LAYER}.handoffNote`);
    }
    if (outcome) {
      parts.push(`期望产出：${outcome}`);
      sources.push(`${RUN_LAYER}.expectedOutcome`);
    }
    return {
      instruction: truncateAtBreath(parts.join("\n"), MAX_INSTRUCTION_CHARS),
      sources,
    };
  }
  const title = asText(snapshot.title);
  if (title) {
    return {
      instruction: truncateAtBreath(title, MAX_INSTRUCTION_CHARS),
      sources: [`${RUN_LAYER}.title`],
    };
  }
  return null;
}

/**
 * 解析本节点这次该干什么。纯函数：同一入参永远得到同一结果，不读时钟、不读库。
 *
 * 四层之外**不做猜测**：一层都命中不了就明确落兜底并在 `sources` 里写 `default`
 * ——「不许凭空编指令」比「看起来有指令」重要。
 */
export function resolveNodeInstruction(
  input: ResolveNodeInstructionInput,
): ResolvedNodeInstruction {
  const nodeId = asText(input?.nodeId) ?? "";
  const nodeConfig = isPlainObject(input?.nodeConfig) ? input.nodeConfig : null;
  const nodeSnapshot = isPlainObject(input?.nodeInputSnapshot)
    ? input.nodeInputSnapshot
    : null;
  const runContext = isPlainObject(input?.runContextSnapshot)
    ? input.runContextSnapshot
    : null;

  for (const [layer, snapshot] of [
    [CONFIG_LAYER, nodeConfig],
    [SNAPSHOT_LAYER, nodeSnapshot],
  ] as const) {
    if (!snapshot) continue;
    const hit = pickByKeys(snapshot, layer);
    if (hit) return hit;
  }

  if (runContext) {
    const hit = fromRunContextSnapshot(runContext);
    if (hit) return hit;
  }

  const upstream = summarizeUpstreamResults(input?.upstreamResults);
  if (upstream) return upstream;

  return {
    instruction: nodeId
      ? `${DEFAULT_INSTRUCTION}（node=${nodeId}）`
      : DEFAULT_INSTRUCTION,
    sources: ["default"],
  };
}
