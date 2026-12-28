import { resolveToolCapability } from "../../employee/evaluation/tool-capability-map";
import type {
  PersonalAutomationActionType,
  PersonalAutomationTriggerType,
} from "../../personal-automations/entities/personal-automation.entity";
import { isValidCron5Field } from "../../personal-automations/personal-automation-schedule.cron";
import { PERSONAL_AUTOMATION_PROMPT_TEMPLATE_MAX } from "../../personal-automations/personal-automations.constants";
import {
  validateFrontMatter,
  type SopCapability,
  type SopFrontMatter,
} from "../../sop/sop-frontmatter";
import { extractSessionEmployeeId } from "../model-preference/model-catalog.util";
import { sanitizeArgs, sanitizeString } from "../tools/agent-sanitize.util";
import { ALL_AGENT_TOOL_SPECS } from "../tools/tool-registry";
import type {
  CrystallizeAutomationPreviewDto,
  CrystallizeDetectedToolDto,
  CrystallizeParamSchemaItemDto,
  CrystallizeParamType,
  CrystallizeSopDraftPreviewDto,
} from "./dto/session-crystallize.dto";

/** 传给蒸馏器的最小步骤投影（仅读取脱敏正文与角色序号）。 */
export interface CrystallizeStepInput {
  seq: number;
  role: string;
  content: string | null;
}

/** 传给蒸馏器的最小工具调用投影。 */
export interface CrystallizeToolCallInput {
  toolName: string;
  tier: string | null;
  argsJson: Record<string, unknown> | null;
  status: string;
}

/** 蒸馏器输入：一个会话的只读快照。 */
export interface CrystallizeSessionInput {
  sessionId: string;
  kind: string;
  title: string | null;
  summary: string | null;
  contextJson: Record<string, unknown> | null;
  steps: readonly CrystallizeStepInput[];
  toolCalls: readonly CrystallizeToolCallInput[];
}

/** 纯函数蒸馏产出。 */
export interface CrystallizeExtractionResult {
  suggestedTitle: string;
  goalSummary: string;
  promptTemplate: string;
  paramsSchema: CrystallizeParamSchemaItemDto[];
  detectedTools: CrystallizeDetectedToolDto[];
  suggestedCron: string;
  suggestedTriggerType: PersonalAutomationTriggerType;
  sopDraftPreview: CrystallizeSopDraftPreviewDto;
  automationPreview: CrystallizeAutomationPreviewDto;
}

const DEFAULT_CRON = "0 9 * * 1-5";
const MAX_EXTRACTED_PARAMS = 12;
const MAX_SAMPLE_ARG_STR = 160;
const NOTIFY_TITLE_MAX = 200;
const NOTIFY_BODY_MAX = 2000;
const GENERIC_TITLES = new Set([
  "新会话",
  "新建会话",
  "未命名会话",
  "untitled",
  "new session",
  "chat",
]);

const TOOL_SPEC_BY_NAME: ReadonlyMap<
  string,
  (typeof ALL_AGENT_TOOL_SPECS)[number]
> = new Map(ALL_AGENT_TOOL_SPECS.map((spec) => [spec.name, spec]));

interface ArgSlotRule {
  readonly keys: readonly string[];
  readonly name: string;
  readonly label: string;
  readonly type: CrystallizeParamType;
  readonly required: boolean;
}

const ARG_SLOT_RULES: readonly ArgSlotRule[] = [
  {
    keys: [
      "service",
      "serviceName",
      "app",
      "appName",
      "application",
      "applicationId",
    ],
    name: "service_name",
    label: "目标服务 / 应用",
    type: "string",
    required: true,
  },
  {
    keys: ["env", "environment", "stage", "namespace"],
    name: "env",
    label: "运行环境",
    type: "enum",
    required: true,
  },
  {
    keys: ["date", "day", "targetDate", "startDate", "fromDate"],
    name: "target_date",
    label: "目标日期",
    type: "date",
    required: false,
  },
  {
    keys: ["executor", "executorId", "executorName", "node", "nodeId", "host"],
    name: "executor_name",
    label: "目标执行器 / 节点",
    type: "string",
    required: false,
  },
  {
    keys: ["project", "projectId", "projectName"],
    name: "project_name",
    label: "所属项目",
    type: "string",
    required: false,
  },
  {
    keys: ["task", "taskId", "taskName"],
    name: "task_name",
    label: "目标任务",
    type: "string",
    required: false,
  },
  {
    keys: ["query", "keyword", "q", "search"],
    name: "search_keyword",
    label: "检索关键词",
    type: "string",
    required: false,
  },
];

function cleanText(raw: string | null | undefined, maxLen = 4000): string {
  if (typeof raw !== "string") return "";
  const safe = sanitizeString(raw).replace(/\r\n?/g, "\n").trim();
  return safe.length > maxLen ? `${safe.slice(0, maxLen - 1)}…` : safe;
}

function singleLine(raw: string, maxLen: number): string {
  const flat = raw.replace(/\s+/g, " ").trim();
  if (flat.length <= maxLen) return flat;
  return `${flat.slice(0, Math.max(1, maxLen - 1))}…`;
}

function compactSampleArgs(
  args: Record<string, unknown> | null,
): Record<string, unknown> | null {
  const safe = sanitizeArgs(args);
  if (!safe) return null;
  const entries = Object.entries(safe).slice(0, 8);
  if (entries.length === 0) return null;
  const out: Record<string, unknown> = {};
  for (const [k, v] of entries) {
    if (typeof v === "string") {
      out[k] =
        v.length > MAX_SAMPLE_ARG_STR
          ? `${v.slice(0, MAX_SAMPLE_ARG_STR - 1)}…`
          : v;
    } else if (typeof v === "number" || typeof v === "boolean" || v === null) {
      out[k] = v;
    } else if (Array.isArray(v)) {
      out[k] = v.slice(0, 4);
    } else {
      out[k] = "[object]";
    }
  }
  return out;
}

/** 提炼会话中实际调用过的工具序列与能力键。 */
export function extractDetectedTools(
  toolCalls: readonly CrystallizeToolCallInput[],
): CrystallizeDetectedToolDto[] {
  const map = new Map<string, CrystallizeDetectedToolDto>();

  for (const call of toolCalls) {
    const toolName = cleanText(call.toolName, 64);
    if (!toolName) continue;

    const spec = TOOL_SPEC_BY_NAME.get(toolName);
    const tier =
      (typeof call.tier === "string" && call.tier.trim()) ||
      spec?.tier ||
      "unknown";
    const capRes = resolveToolCapability(toolName, tier);
    const capabilityKey =
      capRes.status === "mapped" ? capRes.capabilityKey : null;
    const isOk = call.status === "ok";

    let entry = map.get(toolName);
    if (!entry) {
      entry = {
        toolName,
        tier,
        capabilityKey,
        callCount: 0,
        okCount: 0,
        sampleArgs: null,
      };
      map.set(toolName, entry);
    }
    entry.callCount += 1;
    if (isOk) entry.okCount += 1;
    if (entry.sampleArgs === null && call.argsJson) {
      if (isOk) {
        entry.sampleArgs = compactSampleArgs(call.argsJson);
      }
    }
  }

  // 若某工具全程无 ok 样本，则回退首条非空脱敏参数供预览参考。
  for (const call of toolCalls) {
    const toolName = cleanText(call.toolName, 64);
    const entry = map.get(toolName);
    if (entry && entry.sampleArgs === null && call.argsJson) {
      entry.sampleArgs = compactSampleArgs(call.argsJson);
    }
  }

  return [...map.values()];
}

function addSlot(
  slots: Map<string, CrystallizeParamSchemaItemDto>,
  slot: CrystallizeParamSchemaItemDto,
): void {
  if (slots.size >= MAX_EXTRACTED_PARAMS) return;
  if (slots.has(slot.name)) return;
  const example = cleanText(slot.example, 160);
  if (!example || example === "[REDACTED]") return;
  slots.set(slot.name, {
    ...slot,
    defaultValue:
      slot.defaultValue !== null ? cleanText(slot.defaultValue, 160) : null,
    example,
  });
}

function extractSlotsFromText(
  text: string,
  slots: Map<string, CrystallizeParamSchemaItemDto>,
): void {
  const isoDate = text.match(
    /\b(20\d{2}[-/](?:0?[1-9]|1[0-2])[-/](?:0?[1-9]|[12]\d|3[01]))\b/,
  );
  if (isoDate?.[1]) {
    addSlot(slots, {
      name: "target_date",
      label: "目标日期",
      type: "date",
      required: false,
      defaultValue: "{{today}}",
      example: isoDate[1],
    });
  } else {
    const cnDate = text.match(
      /(20\d{2}年(?:0?[1-9]|1[0-2])月(?:0?[1-9]|[12]\d|3[01])日)/,
    );
    if (cnDate?.[1]) {
      addSlot(slots, {
        name: "target_date",
        label: "目标日期",
        type: "date",
        required: false,
        defaultValue: "{{today}}",
        example: cnDate[1],
      });
    }
  }

  const timeWindow = text.match(
    /(最近\s*\d+\s*(?:分钟|小时|天|周|个月)|过去\s*\d+\s*(?:分钟|小时|天|周)|近\s*\d+\s*(?:小时|天)|last\s+\d+\s*(?:m|min|mins|h|hr|hours|d|days))/i,
  );
  if (timeWindow?.[1]) {
    addSlot(slots, {
      name: "time_window",
      label: "时间窗口",
      type: "string",
      required: false,
      defaultValue: timeWindow[1],
      example: timeWindow[1],
    });
  }

  const envMatch = text.match(
    /(生产环境|预发环境|测试环境|开发环境|\b(?:production|prod|staging|preprod|uat|dev)\b)/i,
  );
  if (envMatch?.[1]) {
    addSlot(slots, {
      name: "env",
      label: "运行环境",
      type: "enum",
      required: true,
      defaultValue: envMatch[1],
      example: envMatch[1],
    });
  }

  const executorMatch = text.match(
    /\b((?:executor|runner|worker|node)[-_][a-z0-9][a-z0-9_-]{0,31})\b/i,
  );
  if (executorMatch?.[1]) {
    addSlot(slots, {
      name: "executor_name",
      label: "目标执行器 / 节点",
      type: "string",
      required: false,
      defaultValue: executorMatch[1],
      example: executorMatch[1],
    });
  }

  const serviceMatch =
    text.match(
      /\b([a-z][a-z0-9]*(?:[-_][a-z0-9]+)*[-_](?:service|svc|api|gateway|web|app|job|daemon|sync))\b/i,
    ) ??
    text.match(
      /(?:服务|应用|模块|系统)\s*[「『"'\[]?\s*([a-zA-Z0-9][a-zA-Z0-9._-]{1,48})\s*[」』"'\]]?/,
    );
  if (serviceMatch?.[1]) {
    addSlot(slots, {
      name: "service_name",
      label: "目标服务 / 应用",
      type: "string",
      required: true,
      defaultValue: serviceMatch[1],
      example: serviceMatch[1],
    });
  }

  const emailMatch = text.match(
    /\b([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})\b/,
  );
  if (emailMatch?.[1]) {
    addSlot(slots, {
      name: "recipient_email",
      label: "通知邮箱",
      type: "string",
      required: false,
      defaultValue: emailMatch[1],
      example: emailMatch[1],
    });
  }

  const thresholdMatch = text.match(
    /(?:阈值|超过|大于|top|limit)\s*[:：]?\s*(\d{1,5}%?)/i,
  );
  if (thresholdMatch?.[1]) {
    const rawNum = thresholdMatch[1].replace(/%$/, "");
    addSlot(slots, {
      name: "threshold",
      label: "阈值 / 数量上限",
      type: "number",
      required: false,
      defaultValue: rawNum,
      example: thresholdMatch[1],
    });
  }
}

function extractSlotsFromTools(
  toolCalls: readonly CrystallizeToolCallInput[],
  slots: Map<string, CrystallizeParamSchemaItemDto>,
): void {
  const okFirst = [
    ...toolCalls.filter((c) => c.status === "ok"),
    ...toolCalls.filter((c) => c.status !== "ok"),
  ];
  for (const call of okFirst) {
    const safeArgs = sanitizeArgs(call.argsJson);
    if (!safeArgs) continue;
    for (const rule of ARG_SLOT_RULES) {
      if (slots.has(rule.name)) continue;
      for (const key of rule.keys) {
        const val = safeArgs[key];
        if (typeof val === "string") {
          const trimmed = val.trim();
          if (trimmed && trimmed.length <= 120 && trimmed !== "[REDACTED]") {
            addSlot(slots, {
              name: rule.name,
              label: rule.label,
              type: rule.type,
              required: rule.required,
              defaultValue: rule.type === "date" ? "{{today}}" : trimmed,
              example: trimmed,
            });
            break;
          }
        }
      }
    }
  }
}

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function parameterizeText(
  text: string,
  paramsSchema: readonly CrystallizeParamSchemaItemDto[],
): string {
  if (!text || paramsSchema.length === 0) return text;
  // 按示例长度降序替换，防止短词误切长词内部子串。
  const ordered = [...paramsSchema]
    .filter((p) => p.example.length >= 2)
    .sort((a, b) => b.example.length - a.example.length);

  let result = text;
  for (const param of ordered) {
    const pattern = new RegExp(escapeRegExp(param.example), "g");
    result = result.replace(pattern, `{{${param.name}}}`);
  }
  return result;
}

/** 根据对话语境推荐触发类型与合法 5 字段 cron。 */
export function inferScheduleSuggestion(
  combinedText: string,
  sessionKind: string,
): {
  suggestedTriggerType: PersonalAutomationTriggerType;
  suggestedCron: string;
} {
  const lower = combinedText.toLowerCase();

  let suggestedTriggerType: PersonalAutomationTriggerType = "schedule";
  if (/webhook|回调|外部触发|事件推送|告警推送/.test(lower)) {
    suggestedTriggerType = "webhook";
  } else if (
    sessionKind === "incident" ||
    /任务失败|失败时|报错触发|异常触发|on\s+failure/.test(lower)
  ) {
    suggestedTriggerType = "task_failed";
  } else if (/待审批|审批提醒|approval\s*pending/.test(lower)) {
    suggestedTriggerType = "approval_pending";
  }

  let suggestedCron = DEFAULT_CRON;
  const dailyClock = combinedText.match(
    /(?:每天|每日|daily)[^\d\n]{0,8}(\d{1,2})\s*(?:[:：点时])\s*(\d{1,2})?/i,
  );
  if (dailyClock?.[1]) {
    const hour = Number.parseInt(dailyClock[1], 10);
    const minute = dailyClock[2] ? Number.parseInt(dailyClock[2], 10) : 0;
    if (hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59) {
      suggestedCron = `${minute} ${hour} * * *`;
    }
  } else if (/每\s*5\s*分钟|every\s+5\s*min/i.test(lower)) {
    suggestedCron = "*/5 * * * *";
  } else if (/每\s*15\s*分钟|every\s+15\s*min/i.test(lower)) {
    suggestedCron = "*/15 * * * *";
  } else if (/每\s*(?:30\s*分钟|半小时)|every\s+30\s*min/i.test(lower)) {
    suggestedCron = "*/30 * * * *";
  } else if (/每小时|hourly/i.test(lower)) {
    suggestedCron = "0 * * * *";
  } else if (/每周五|周五.*周报|friday/i.test(lower)) {
    suggestedCron = "0 17 * * 5";
  } else if (/每周|周报|weekly/i.test(lower)) {
    suggestedCron = "0 9 * * 1";
  } else if (/每月|月报|monthly/i.test(lower)) {
    suggestedCron = "0 9 1 * *";
  } else if (/每天|每日|日报|早报|晚报|daily/i.test(lower)) {
    suggestedCron = "0 9 * * *";
  }

  if (!isValidCron5Field(suggestedCron)) {
    suggestedCron = DEFAULT_CRON;
  }

  return { suggestedTriggerType, suggestedCron };
}

/** 构造符合 `/^[a-z0-9][a-z0-9-]{0,127}$/` 的可读 SOP slug。 */
export function buildCrystallizeSlug(title: string, sessionId: string): string {
  const ascii = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 72);
  const shortId =
    sessionId
      .replace(/[^a-f0-9]/gi, "")
      .toLowerCase()
      .slice(0, 8) || "draft";
  const candidate = ascii ? `${ascii}-${shortId}` : `sop-session-${shortId}`;
  return candidate
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 100);
}

function inferSopCapabilities(
  detectedTools: readonly CrystallizeDetectedToolDto[],
): SopCapability[] {
  const caps = new Set<SopCapability>();
  for (const tool of detectedTools) {
    const name = tool.toolName.toLowerCase();
    if (name.includes("browser")) caps.add("browser");
    if (
      name.includes("file") ||
      name.includes("artifact") ||
      name.includes("present")
    ) {
      caps.add("filesystem");
    }
    if (
      name.includes("http") ||
      name.includes("web") ||
      name.includes("webhook") ||
      name.includes("fetch") ||
      name.includes("search")
    ) {
      caps.add("http");
    }
  }
  return [...caps];
}

function serializeFrontMatterYaml(fm: SopFrontMatter): string {
  const lines: string[] = ["sop:"];
  if (fm.capabilities && fm.capabilities.length > 0) {
    lines.push("  capabilities:");
    for (const cap of fm.capabilities) {
      lines.push(`    - ${cap}`);
    }
  }
  lines.push("  acceptance:");
  for (const item of fm.acceptance) {
    lines.push(`    - kind: ${item.kind}`);
    if (item.check) lines.push(`      check: ${item.check}`);
    if (item.expect) lines.push(`      expect: ${JSON.stringify(item.expect)}`);
  }
  if (fm.constraints?.maxDurationSec) {
    lines.push("  constraints:");
    lines.push(`    maxDurationSec: ${fm.constraints.maxDurationSec}`);
  }
  if (fm.clarification) {
    lines.push("  clarification:");
    if (fm.clarification.owner) {
      lines.push(`    owner: ${fm.clarification.owner}`);
    }
    if (fm.clarification.maxRounds !== undefined) {
      lines.push(`    maxRounds: ${fm.clarification.maxRounds}`);
    }
  }
  return lines.join("\n");
}

/** 构造结构化 SOP草稿 Markdown 正文。 */
export function buildSopDraftMarkdown(input: {
  sessionId: string;
  title: string;
  goalSummary: string;
  promptTemplate: string;
  paramsSchema: readonly CrystallizeParamSchemaItemDto[];
  detectedTools: readonly CrystallizeDetectedToolDto[];
  userTurns: readonly string[];
}): string {
  const lines: string[] = [
    `# ${input.title}`,
    "",
    `> 来源会话：\`${input.sessionId}\`（由数字员工会话一键蒸馏生成的草稿，需人工复核并通过正式审批流程发布后方可生效）`,
    "",
    "## 目标",
    "",
    input.goalSummary,
    "",
    "## 参数清单",
    "",
  ];

  if (input.paramsSchema.length === 0) {
    lines.push("当前未识别到可变槽位，可按固定指令直接复用，或按需补充参数。");
  } else {
    lines.push("| 参数名 | 说明 | 类型 | 必填 | 默认值 | 示例 |");
    lines.push("| --- | --- | --- | --- | --- | --- |");
    for (const p of input.paramsSchema) {
      const safeCell = (s: string) =>
        s.replace(/\|/g, "\\|").replace(/\n/g, " ");
      lines.push(
        `| \`{{${safeCell(p.name)}}}\` | ${safeCell(p.label)} | ${p.type} | ${p.required ? "是" : "否"} | ${safeCell(p.defaultValue ?? "-")} | ${safeCell(p.example)} |`,
      );
    }
  }

  lines.push(
    "",
    "## 参数化执行指令",
    "",
    "```text",
    input.promptTemplate,
    "```",
  );
  lines.push("", "## 步骤清单", "");

  let stepNum = 1;
  lines.push(
    `${stepNum++}. 确认输入参数${input.paramsSchema.length > 0 ? `（${input.paramsSchema.map((p) => `\`{{${p.name}}}\``).join("、")}）` : ""}并校验目标范围。`,
  );

  for (const tool of input.detectedTools) {
    const capNote = tool.capabilityKey
      ? `（能力：\`${tool.capabilityKey}\`）`
      : "";
    const argsHint = tool.sampleArgs
      ? `，参考参数：\`${parameterizeText(JSON.stringify(tool.sampleArgs), input.paramsSchema)}\``
      : "";
    lines.push(
      `${stepNum++}. 调用工具 \`${tool.toolName}\` [${tool.tier}]${capNote} 采集或核对状态${argsHint}。`,
    );
  }

  if (input.detectedTools.length === 0 && input.userTurns.length > 0) {
    for (const turn of input.userTurns.slice(0, 4)) {
      lines.push(
        `${stepNum++}. ${singleLine(parameterizeText(turn, input.paramsSchema), 160)}`,
      );
    }
  }

  lines.push(
    `${stepNum++}. 汇总核查发现、异常根因与处置建议，输出结构化结论。`,
  );

  lines.push("", "## 允许工具与能力清单", "");
  if (input.detectedTools.length === 0) {
    lines.push("- 仅需基础只读对话能力（本源会话未调用外部工具）。");
  } else {
    for (const tool of input.detectedTools) {
      const cap = tool.capabilityKey
        ? `，能力键 \`${tool.capabilityKey}\``
        : "，基础只读";
      lines.push(
        `- \`${tool.toolName}\`（tier: \`${tool.tier}\`${cap}，源会话成功 ${tool.okCount}/${tool.callCount} 次）`,
      );
    }
  }

  lines.push(
    "",
    "## 验收标准",
    "",
    "- [ ] 所有必填参数已显式传入且在结果摘要中可追溯。",
    "- [ ] 所列步骤均顺利执行，未出现未捕获异常或越权写操作。",
    "- [ ] 输出包含明确的核查结论、关键证据数据与后续建议动作。",
  );

  return lines.join("\n");
}

function extractTaskIdHint(
  contextJson: Record<string, unknown> | null,
  toolCalls: readonly CrystallizeToolCallInput[],
): string | null {
  if (contextJson && typeof contextJson.taskId === "string") {
    const trimmed = contextJson.taskId.trim();
    if (trimmed && trimmed.length <= 64) return trimmed;
  }
  for (const call of toolCalls) {
    const raw = call.argsJson?.taskId;
    if (typeof raw === "string") {
      const trimmed = raw.trim();
      if (trimmed && trimmed.length <= 64) return trimmed;
    }
  }
  return null;
}

/**
 * 纯函数蒸馏入口：从单个数字员工/Agent 会话的脱敏步骤与工具调用序列中，
 * 确定性提炼参数化 SOP 草稿与默认禁用态的个人自动化规则预览。
 */
export function extractSessionCrystallize(
  input: CrystallizeSessionInput,
): CrystallizeExtractionResult {
  const sortedSteps = [...input.steps].sort((a, b) => a.seq - b.seq);
  const userTurns = sortedSteps
    .filter((s) => s.role === "user")
    .map((s) => cleanText(s.content, 2000))
    .filter((t) => t.length > 0);
  const assistantTurns = sortedSteps
    .filter((s) => s.role === "assistant")
    .map((s) => cleanText(s.content, 1200))
    .filter((t) => t.length > 0);

  const rawTitle = cleanText(input.title, 160);
  const hasMeaningfulTitle =
    rawTitle.length > 0 && !GENERIC_TITLES.has(rawTitle.toLowerCase());
  const firstUserTurn = userTurns[0] ?? "";
  const sessionSummary = cleanText(input.summary, 500);

  const suggestedTitle = singleLine(
    hasMeaningfulTitle
      ? rawTitle
      : firstUserTurn || sessionSummary || "数字员工会话沉淀流程",
    80,
  );

  const goalParts: string[] = [];
  if (firstUserTurn) {
    goalParts.push(singleLine(firstUserTurn, 240));
  }
  if (userTurns.length > 1) {
    const followups = userTurns
      .slice(1, 3)
      .map((t) => singleLine(t, 100))
      .join("；");
    if (followups) goalParts.push(`补充要求：${followups}`);
  }
  if (
    sessionSummary &&
    !goalParts.join(" ").includes(sessionSummary.slice(0, 30))
  ) {
    goalParts.push(`会话结论参考：${singleLine(sessionSummary, 160)}`);
  }
  const goalSummary = singleLine(goalParts.join("。") || suggestedTitle, 480);

  const detectedTools = extractDetectedTools(input.toolCalls);

  // 从用户输入与成功工具调用参数中识别可变参数槽位。
  const slotsMap = new Map<string, CrystallizeParamSchemaItemDto>();
  const combinedUserText = [rawTitle, ...userTurns].filter(Boolean).join("\n");
  extractSlotsFromText(combinedUserText, slotsMap);
  extractSlotsFromTools(input.toolCalls, slotsMap);
  const paramsSchema = [...slotsMap.values()];

  // 构造参数化执行指令模板。
  const templateLines: string[] = [];
  if (userTurns.length > 0) {
    templateLines.push(
      parameterizeText(
        userTurns
          .slice(0, 3)
          .map((t) => singleLine(t, 500))
          .join("\n"),
        paramsSchema,
      ),
    );
  } else {
    templateLines.push(parameterizeText(goalSummary, paramsSchema));
  }
  if (detectedTools.length > 0) {
    templateLines.push(
      `按顺序优先复用已验证工具：${detectedTools.map((t) => t.toolName).join(" -> ")}。`,
    );
  }
  if (assistantTurns.length > 0) {
    templateLines.push("最后以结构化清单汇总关键指标、异常项与建议动作。");
  }
  const promptTemplate = cleanText(
    templateLines.join("\n\n"),
    PERSONAL_AUTOMATION_PROMPT_TEMPLATE_MAX - 100,
  );

  // 推荐触发类型与 cron。
  const { suggestedTriggerType, suggestedCron } = inferScheduleSuggestion(
    [rawTitle, ...userTurns, sessionSummary].filter(Boolean).join("\n"),
    input.kind,
  );

  // 构造并通过草稿校验的声明式 front-matter。
  const capabilities = inferSopCapabilities(detectedTools);
  const rawFrontMatter: Record<string, unknown> = {
    ...(capabilities.length > 0 ? { capabilities } : {}),
    acceptance: [
      {
        kind: "platform",
        check: "execution_succeeded",
        expect: "按参数化步骤完成核查并输出结构化结论",
      },
    ],
    constraints: {
      maxDurationSec: 600,
    },
    clarification: {
      owner: "human",
      maxRounds: 3,
    },
  };
  const validatedFm = validateFrontMatter(rawFrontMatter, { strict: false });
  const frontMatterYaml = serializeFrontMatterYaml(validatedFm);
  const slug = buildCrystallizeSlug(suggestedTitle, input.sessionId);
  const bodyMarkdown = buildSopDraftMarkdown({
    sessionId: input.sessionId,
    title: suggestedTitle,
    goalSummary,
    promptTemplate,
    paramsSchema,
    detectedTools,
    userTurns,
  });

  const sopDraftPreview: CrystallizeSopDraftPreviewDto = {
    slug,
    title: suggestedTitle,
    status: "draft",
    frontMatterYaml,
    frontMatterJson: validatedFm as unknown as Record<string, unknown>,
    bodyMarkdown,
    paramsSchema,
    sourceSessionId: input.sessionId,
  };

  // 构造默认禁用态的个人自动化规则预览。
  const employeeId = extractSessionEmployeeId(input.contextJson);
  const taskIdHint = extractTaskIdHint(input.contextJson, input.toolCalls);

  const triggerConfig: Record<string, unknown> =
    suggestedTriggerType === "schedule"
      ? { cron: suggestedCron }
      : suggestedTriggerType === "task_failed" && taskIdHint
        ? { taskId: taskIdHint }
        : {};

  let actionType: PersonalAutomationActionType;
  let actionConfig: Record<string, unknown>;
  if (employeeId) {
    actionType = "run_employee";
    actionConfig = {
      employeeId,
      promptTemplate: cleanText(
        promptTemplate,
        PERSONAL_AUTOMATION_PROMPT_TEMPLATE_MAX,
      ),
      notifySummary: true,
    };
  } else {
    actionType = "notify";
    actionConfig = {
      title: singleLine(suggestedTitle, NOTIFY_TITLE_MAX),
      body: cleanText(promptTemplate, NOTIFY_BODY_MAX),
    };
  }

  const automationPreview: CrystallizeAutomationPreviewDto = {
    name: singleLine(suggestedTitle, 160),
    description: singleLine(
      `来源会话 ${input.sessionId} 一键蒸馏：${goalSummary}`,
      500,
    ),
    triggerType: suggestedTriggerType,
    triggerConfig,
    actionType,
    actionConfig,
    enabled: false,
    sourceSessionId: input.sessionId,
  };

  return {
    suggestedTitle,
    goalSummary,
    promptTemplate,
    paramsSchema,
    detectedTools,
    suggestedCron,
    suggestedTriggerType,
    sopDraftPreview,
    automationPreview,
  };
}
