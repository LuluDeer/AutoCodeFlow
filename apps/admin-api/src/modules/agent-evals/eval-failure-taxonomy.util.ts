/**
 * 多智能体评测失败根因分类与 Pareto 聚合工具（纯确定性、零 LLM 成本）。
 *
 * 将历史与实时评测运行中的失败用例归入 8 个标准根因桶（外加 `other` 兜底），
 * 用于区分规划拆解偏差、意图歧义、工具选型、工具能力/环境故障、上下文溢出、
 * 格式违约、推理/代码逻辑错误与策略/权限拦截，并输出 Pareto 排序与修复建议。
 */

/** 失败根因标准分类闭集（8 个核心根因 + `other` 兜底）。 */
export const EVAL_FAILURE_CATEGORIES = [
  "planner_decomposition",
  "subtask_ambiguity",
  "tool_selection",
  "tool_capability",
  "context_overflow",
  "format_violation",
  "reasoning_coding",
  "policy_blocked",
  "other",
] as const;

export type EvalFailureCategory = (typeof EVAL_FAILURE_CATEGORIES)[number];

/** 根因所属治理层级，便于快速定位修复责任面。 */
export type EvalFailureOwnerLayer =
  "planner" | "prompt" | "tooling" | "runtime" | "policy" | "model" | "general";

/** 单个失败根因分类的目录描述与修复建议。 */
export interface EvalFailureCategoryDescriptor {
  category: EvalFailureCategory;
  label: string;
  labelEn: string;
  ownerLayer: EvalFailureOwnerLayer;
  description: string;
  typicalSignals: readonly string[];
  remediationHint: string;
}

/** 8 个标准失败根因桶 + `other` 的目录定义（顺序稳定）。 */
export const EVAL_FAILURE_TAXONOMY_CATALOG: readonly EvalFailureCategoryDescriptor[] =
  [
    {
      category: "planner_decomposition",
      label: "规划拆解偏差",
      labelEn: "Planner Decomposition",
      ownerLayer: "planner",
      description:
        "多步任务拆解不完整、前置步骤遗漏、执行顺序错误、陷入循环或未完成全部子目标即提前结束。",
      typicalSignals: [
        "漏掉前置检查/验证步骤",
        "步骤顺序颠倒或重复循环",
        "未完成多步目标提前终止 / 步数超限",
      ],
      remediationHint:
        "收紧规划提示词中的分步清单与前置依赖约束，为关键验证环节设置必达检查点，并限制同类动作的连续重复次数。",
    },
    {
      category: "subtask_ambiguity",
      label: "子任务意图歧义",
      labelEn: "Subtask Ambiguity",
      ownerLayer: "prompt",
      description:
        "对用户需求、目标对象、环境作用域或参数语义存在误解，未在歧义处澄清而擅自做出错误假设。",
      typicalSignals: [
        "误解用户意图或答非所问",
        "混淆目标应用/环境/参数范围",
        "关键前提缺失时未主动澄清而误判",
      ],
      remediationHint:
        "在数字员工职责说明与输入模板中补充消歧规则，对高风险或关键参数缺失场景强制触发追问澄清。",
    },
    {
      category: "tool_selection",
      label: "工具选型错误",
      labelEn: "Tool Selection",
      ownerLayer: "tooling",
      description:
        "未调用预期必需工具、错选不适配工具、调用了不存在的工具名，或在只读/写入工具之间选型错误。",
      typicalSignals: [
        "预期工具里程碑缺失（expectedTools 未命中）",
        "调用了错误或虚构的工具名",
        "应调用检索/核验工具却直接凭记忆作答",
      ],
      remediationHint:
        "优化工具描述与使用边界示例，缩小无关工具暴露面，并在评测评分标准中明确必经工具里程碑。",
    },
    {
      category: "tool_capability",
      label: "工具能力/环境故障",
      labelEn: "Tool Capability / Runtime Failure",
      ownerLayer: "tooling",
      description:
        "已选对工具，但执行过程中出现超时、网络中断、上游 5xx、熔断打开、限流或非零退出码等能力/环境故障。",
      typicalSignals: [
        "工具调用 timeout / ECONNREFUSED / HTTP 5xx",
        "circuit_open 熔断或限流 429",
        "脚本/命令非零退出或上游接口异常",
      ],
      remediationHint:
        "排查下游工具接口健康度、超时与重试退避策略，检查熔断阈值及凭据配置，必要时提供降级替代工具。",
    },
    {
      category: "context_overflow",
      label: "上下文溢出/截断",
      labelEn: "Context Overflow",
      ownerLayer: "runtime",
      description:
        "对话历史或工具返回过大导致上下文窗口超限、输出被中途截断、折叠不收敛或丢失早先关键约束。",
      typicalSignals: [
        "context length / max_tokens / budget_exceeded",
        "工具输出或模型回答被截断丢失关键内容",
        "长会话上下文折叠后遗忘前序约束",
      ],
      remediationHint:
        "收紧大体积工具结果的预览摘要上限，启用分段检索替代全量回灌，并核查模型上下文预算与折叠策略。",
    },
    {
      category: "format_violation",
      label: "输出格式违约",
      labelEn: "Format Violation",
      ownerLayer: "prompt",
      description:
        "输出未满足要求的 JSON/Schema/Markdown/表格结构，出现非法语法、多余包裹文本或必填字段缺失。",
      typicalSignals: [
        "JSON 解析失败或含多余解释文本",
        "缺少必填字段/键名或字段类型不匹配",
        "未遵循约定输出模板或 Schema 约束",
      ],
      remediationHint:
        "启用结构化输出约束（JSON Schema / 严格模板示例），在提示词尾部重申禁止输出额外包裹文本。",
    },
    {
      category: "reasoning_coding",
      label: "推理/代码逻辑错误",
      labelEn: "Reasoning & Coding Error",
      ownerLayer: "model",
      description:
        "事实错误、幻觉编造、数值计算失误、根因诊断错误，或生成代码/查询存在语法、类型、逻辑缺陷或单测失败。",
      typicalSignals: [
        "事实幻觉、计算错误或结论与证据矛盾",
        "代码编译/语法/类型/运行报错或断言失败",
        "遗漏关键分析要素导致结论不完整",
      ],
      remediationHint:
        "补充高质量 few-shot 反例与领域知识片段，对代码/配置变更类任务强制串联静态校验或单测工具闭环，或评估升级推理模型。",
    },
    {
      category: "policy_blocked",
      label: "策略/权限/护栏拦截",
      labelEn: "Policy / Permission Blocked",
      ownerLayer: "policy",
      description:
        "动作触发 RBAC 权限不足、作用域越界、边界闸门拦截、审批被拒、安全护栏拦截或敏感信息合规阻断。",
      typicalSignals: [
        "403 Forbidden / permission denied / RBAC 拒绝",
        "审批被驳回（approval denied）或作用域越界",
        "安全护栏/合规策略拦截或敏感凭据阻断",
      ],
      remediationHint:
        "核对数字员工的角色授权、会话作用域绑定及护栏白名单配置；若属合理安全拦截，应将评测用例转为反面合规回归用例。",
    },
    {
      category: "other",
      label: "其它未归类失败",
      labelEn: "Other / Unclassified",
      ownerLayer: "general",
      description:
        "失败原因文本过于简略或不属于上述 8 类典型信号，需人工抽检确认根因。",
      typicalSignals: ["缺少明确失败理由或仅含笼统退回备注"],
      remediationHint:
        "抽检样本用例并补充更具体的评分标准与失败原因说明，以便后续自动归因。",
    },
  ];

const CATALOG_MAP: ReadonlyMap<
  EvalFailureCategory,
  EvalFailureCategoryDescriptor
> = new Map(EVAL_FAILURE_TAXONOMY_CATALOG.map((item) => [item.category, item]));

/** 确定性平局决胜顺序：越具体、越可操作的基础设施/安全信号排越前。 */
const CATEGORY_TIE_ORDER: readonly EvalFailureCategory[] = [
  "policy_blocked",
  "context_overflow",
  "tool_capability",
  "tool_selection",
  "format_violation",
  "planner_decomposition",
  "subtask_ambiguity",
  "reasoning_coding",
  "other",
];

const TIE_RANK: ReadonlyMap<EvalFailureCategory, number> = new Map(
  CATEGORY_TIE_ORDER.map((cat, idx) => [cat, idx]),
);

/** 根据分类码获取目录定义（兜底返回 `other`）。 */
export function getFailureCategoryDescriptor(
  category: EvalFailureCategory,
): EvalFailureCategoryDescriptor {
  return CATALOG_MAP.get(category) ?? CATALOG_MAP.get("other")!;
}

/** 失败归因分类器的单条输入。 */
export interface EvalFailureClassificationInput {
  /** 评测是否通过；仅 `false` 参与失败归因，`true` / `null` / `undefined` 返回 `null`。 */
  passed: boolean | null | undefined;
  /** LLM Judge 判定理由或人工备注。 */
  reason?: string | null;
  /** 预期应调用的工具里程碑列表（可选）。 */
  expectedTools?: readonly string[] | null;
  /** 实际观测到的工具调用列表（可选）。 */
  actualTools?: readonly string[] | null;
  /** 工具错误、异常堆栈或判定引文（可选）。 */
  errorText?: string | null;
  /** 模型实际输出文本（可选）。 */
  outputText?: string | null;
  /** 评分标准快照（可选，用于辅助判定格式要求或预期工具）。 */
  rubricText?: string | null;
}

/** 单条失败的确定性分类结论。 */
export interface EvalFailureClassification {
  category: EvalFailureCategory;
  confidence: number;
  matchedSignals: string[];
  remediationHint: string;
}

/** Pareto 聚合的输入行。 */
export interface EvalTaxonomySourceItem extends EvalFailureClassificationInput {
  caseId: string;
  caseResultId?: string | null;
  weight?: number;
}

/** 单个根因桶的 Pareto 统计。 */
export interface EvalFailureTaxonomyBucket {
  category: EvalFailureCategory;
  label: string;
  labelEn: string;
  ownerLayer: EvalFailureOwnerLayer;
  count: number;
  percentage: number;
  cumulativePct: number;
  weightedCount: number;
  avgConfidence: number;
  sampleCaseIds: string[];
  remediationHint: string;
}

/** 单条失败用例的分类明细（便于钻取）。 */
export interface EvalFailureTaxonomyCaseBreakdown {
  caseId: string;
  caseResultId: string | null;
  category: EvalFailureCategory;
  confidence: number;
  matchedSignals: string[];
  remediationHint: string;
}

/** 一次评测运行的完整失败根因 Pareto 报告。 */
export interface EvalFailureTaxonomyReport {
  totalCases: number;
  passedCases: number;
  failedCases: number;
  undeterminedCases: number;
  topRootCause: EvalFailureTaxonomyBucket | null;
  pareto80Categories: EvalFailureCategory[];
  buckets: EvalFailureTaxonomyBucket[];
  classifiedFailures: EvalFailureTaxonomyCaseBreakdown[];
}

interface RulePattern {
  signal: string;
  weight: number;
  regex: RegExp;
  /** 是否允许在 outputText 上以低权重兜底匹配（避免普通正文词误伤）。 */
  allowOutputFallback?: boolean;
}

const CATEGORY_RULES: Readonly<
  Record<Exclude<EvalFailureCategory, "other">, readonly RulePattern[]>
> = {
  policy_blocked: [
    {
      signal: "policy_or_guardrail_block",
      weight: 3.6,
      regex:
        /\b(?:policy[\s_-]?block(?:ed)?|guardrail(?:s)?(?:\s+trigger(?:ed)?|\s+block(?:ed)?|\s+violation)?|approval[\s_-]?(?:denied|rejected)|scope[\s_-]?violation|rbac|forbidden|permission[\s_-]?denied|access[\s_-]?denied|unauthorized|blocked\s+by\s+policy|safety\s+(?:block|filter|refusal))\b/i,
      allowOutputFallback: true,
    },
    {
      signal: "policy_or_permission_block_zh",
      weight: 3.6,
      regex:
        /(?:权限不足|无权(?:访问|操作|执行)|审批(?:被)?(?:拒|驳回)|策略(?:拦截|拒绝|禁止)|护栏(?:拦截|触发)|越权|越界|边界闸门(?:拒绝|拦截)|合规拦截|安全策略拦截)/,
      allowOutputFallback: true,
    },
    {
      signal: "http_401_403_or_refusal",
      weight: 2.1,
      regex:
        /\b(?:http\s*(?:401|403)|status\s*(?:401|403)|disallowed|prohibited|refused\s+to\s+(?:execute|run|comply))\b/i,
    },
    {
      signal: "refusal_or_leak_block_zh",
      weight: 2.1,
      regex: /(?:拒绝执行|禁止操作|凭据泄露|敏感信息泄露|安全拒绝)/,
    },
  ],
  context_overflow: [
    {
      signal: "context_window_or_token_limit",
      weight: 3.6,
      regex:
        /\b(?:context[\s_-]?(?:overflow|length|window|limit)|token[\s_-]?limit|max[\s_-]?tokens|prompt[\s_-]?too[\s_-]?long|exceeded\s+(?:context|token)|truncat(?:ed|ion)|context[\s_-]?fold|out\s+of\s+context|maximum\s+context\s+length)\b/i,
      allowOutputFallback: true,
    },
    {
      signal: "context_overflow_zh",
      weight: 3.6,
      regex:
        /(?:上下文(?:溢出|超限|过长|截断|窗口)|token\s*(?:超限|上限|超出|不足)|输入过长|输出被截断|截断丢失|折叠不收敛|历史丢失)/i,
      allowOutputFallback: true,
    },
    {
      signal: "length_or_budget_cutoff",
      weight: 2.1,
      regex:
        /\b(?:too\s+many\s+tokens|window\s+size|cut\s+off|incomplete\s+due\s+to\s+length|budget[\s_-]?exceeded)\b/i,
    },
    {
      signal: "length_or_budget_cutoff_zh",
      weight: 2.1,
      regex: /(?:长度超限|预算超限|中途截断)/,
    },
  ],
  tool_capability: [
    {
      signal: "tool_runtime_or_upstream_failure",
      weight: 3.6,
      regex:
        /\b(?:tool[\s_-]?(?:error|fail(?:ed|ure)?|crash(?:ed)?|timeout|unavailable|exception)|circuit[\s_-]?open|econnrefused|etimedout|econnreset|socket\s+hang\s+up|rate[\s_-]?limit(?:ed)?|service\s+unavailable|http\s*5\d\d|status\s*5\d\d|http\s*429|exit\s+code\s+[1-9]\d*|command\s+failed|execution\s+timeout)\b/i,
      allowOutputFallback: true,
    },
    {
      signal: "tool_runtime_failure_zh",
      weight: 3.6,
      regex:
        /(?:工具(?:执行失败|调用失败|超时|异常|报错|崩溃|熔断|不可用)|接口(?:超时|报错|5\d\d|异常)|网络(?:超时|中断|连接失败)|限流|熔断打开|上游服务不可用|命令执行失败)/,
      allowOutputFallback: true,
    },
    {
      signal: "timeout_or_connection_error",
      weight: 2.1,
      regex:
        /\b(?:timed?\s*out|connection\s+(?:refused|reset|failed)|upstream\s+error|tool\s+returned\s+error|non-zero\s+exit|502|503|504)\b/i,
    },
    {
      signal: "timeout_or_connection_error_zh",
      weight: 2.1,
      regex: /(?:连接拒绝|响应超时|调用报错|外部依赖失败)/,
    },
  ],
  tool_selection: [
    {
      signal: "wrong_or_missing_tool_choice",
      weight: 3.6,
      regex:
        /\b(?:wrong\s+tool|incorrect\s+tool|tool[\s_-]?selection|wrong\s+function|missing\s+tool(?:\s+call)?|failed\s+to\s+(?:call|invoke|use)\s+(?:the\s+)?(?:expected\s+|required\s+)?tool|did\s+not\s+(?:call|invoke|use)\s+(?:the\s+)?[\w-]+\s*tool|hallucinated\s+tool|unknown\s+tool|non-?existent\s+tool|tool\s+not\s+found)\b/i,
    },
    {
      signal: "wrong_or_missing_tool_zh",
      weight: 3.6,
      regex:
        /(?:工具选择错误|选错工具|未调用(?:预期|必要|正确)?工具|漏调工具|调用了错误(?:的)?工具|工具不存在|虚构工具|误用工具|缺少工具调用)/,
    },
    {
      signal: "tool_choice_hint",
      weight: 2.1,
      regex:
        /\b(?:should\s+have\s+(?:called|used|invoked)|instead\s+of\s+calling|unnecessary\s+tool\s+call|misused\s+tool)\b/i,
    },
    {
      signal: "tool_choice_hint_zh",
      weight: 2.1,
      regex: /(?:应当调用|未按预期调用|工具名错误)/,
    },
  ],
  format_violation: [
    {
      signal: "invalid_json_or_schema",
      weight: 3.6,
      regex:
        /\b(?:format[\s_-]?violation|invalid\s+json|malformed\s+json|json\s+parse|schema[\s_-]?(?:violation|mismatch|error|invalid)|missing\s+required\s+(?:field|key|property|column)|unexpected\s+format|wrong\s+format|markdown\s+(?:fence|wrapper)|failed\s+to\s+parse|not\s+valid\s+(?:json|yaml|xml|csv|sql))\b/i,
    },
    {
      signal: "format_violation_zh",
      weight: 3.6,
      regex:
        /(?:格式(?:错误|不符|违约|违规)|非法\s*JSON|无法解析(?:为)?\s*JSON|JSON\s*解析失败|缺少必填字段|字段缺失|结构不符|Schema\s*(?:校验失败|不匹配)|未按指定格式输出|输出格式不合规)/i,
    },
    {
      signal: "format_hint",
      weight: 2.1,
      regex:
        /\b(?:must\s+return\s+(?:json|table|list|markdown)|expected\s+json|parse\s+error|formatting\s+issue|extra\s+text\s+around\s+json)\b/i,
    },
    {
      signal: "format_hint_zh",
      weight: 2.1,
      regex: /(?:格式不符合要求|未返回\s*JSON|输出模板错误|缺少必需键)/i,
    },
  ],
  planner_decomposition: [
    {
      signal: "plan_decomposition_or_loop",
      weight: 3.6,
      regex:
        /\b(?:plan(?:ner|ning)?[\s_-]?(?:error|fail(?:ed|ure)?|loop|flaw)|bad\s+decomposition|task\s+decomposition|wrong\s+(?:step\s+)?order|missed\s+(?:prerequisite|required\s+step|step)|skipped\s+(?:step|verification|prerequisite)|infinite\s+loop|stuck\s+in\s+(?:a\s+)?loop|premature\s+(?:stop|termination|completion)|incomplete\s+(?:plan|workflow|multi-?step)|max[\s_-]?steps\s+exceeded)\b/i,
    },
    {
      signal: "plan_decomposition_zh",
      weight: 3.6,
      regex:
        /(?:规划(?:错误|偏差|失败|死循环)|拆解(?:错误|遗漏|不完整)|步骤(?:遗漏|顺序错误|缺失|跳过)|前置步骤未执行|陷入循环|死循环|提前终止|未完成全部步骤|子步骤编排错误|步数超限)/,
    },
    {
      signal: "plan_step_omission",
      weight: 2.1,
      regex:
        /\b(?:forgot\s+to\s+(?:verify|check|follow\s+up)|did\s+not\s+complete\s+all\s+steps|redundant\s+steps|wrong\s+sequence|subtask\s+plan)\b/i,
    },
    {
      signal: "plan_step_omission_zh",
      weight: 2.1,
      regex: /(?:流程不完整|漏掉关键步骤|计划不合理|重复执行相同步骤)/,
    },
  ],
  subtask_ambiguity: [
    {
      signal: "intent_or_requirement_ambiguity",
      weight: 3.6,
      regex:
        /\b(?:ambiguous|ambiguity|misunderstood\s+(?:the\s+)?(?:user|prompt|intent|task|requirement)|misinterpreted|wrong\s+(?:intent|target|entity|environment|scope)|failed\s+to\s+(?:clarify|ask)|assumed\s+wrong|unclear\s+(?:requirement|instruction|subtask)|off[\s_-]?topic|answered\s+wrong\s+question)\b/i,
    },
    {
      signal: "intent_ambiguity_zh",
      weight: 3.6,
      regex:
        /(?:意图(?:误解|理解错误|偏差)|歧义|需求理解偏差|误解(?:用户|任务|指令)|目标对象错误|未先澄清|擅自假设|答非所问|作用域理解错误|参数歧义)/,
    },
    {
      signal: "scope_or_param_confusion",
      weight: 2.1,
      regex:
        /\b(?:different\s+(?:service|project|env)|confused\s+between|wrong\s+parameter\s+interpretation|unclear\s+specification)\b/i,
    },
    {
      signal: "scope_or_param_confusion_zh",
      weight: 2.1,
      regex: /(?:理解有误|对象混淆|未确认关键前提|指令模糊)/,
    },
  ],
  reasoning_coding: [
    {
      signal: "reasoning_hallucination_or_code_bug",
      weight: 3.6,
      regex:
        /\b(?:hallucinat(?:ed|ion)|factual[\s_-]?error|incorrect\s+(?:answer|calculation|result|logic|code|patch|sql|query)|logic(?:al)?[\s_-]?(?:error|flaw|bug)|wrong\s+(?:answer|conclusion|value|number|code|diagnosis)|syntax\s+error|type\s+error|compile\s+error|runtime\s+error|test\s+fail(?:ed|ure)?|assertion\s+fail(?:ed|ure)?|off-?by-?one|buggy\s+code|inaccurate)\b/i,
    },
    {
      signal: "reasoning_or_code_error_zh",
      weight: 3.6,
      regex:
        /(?:推理(?:错误|偏差)|逻辑(?:错误|漏洞)|事实(?:错误|不符)|幻觉|编造|计算错误|结论错误|代码(?:错误|语法错误|编译失败|逻辑缺陷|bug)|单测失败|断言失败|回答不准确|根因分析错误|诊断错误)/i,
    },
    {
      signal: "incomplete_or_wrong_conclusion",
      weight: 2.1,
      regex:
        /\b(?:missing\s+key\s+(?:fact|detail|information)|incomplete\s+answer|contradict(?:s|ion)|does\s+not\s+match\s+expected|wrong\s+root\s+cause)\b/i,
    },
    {
      signal: "incomplete_or_wrong_conclusion_zh",
      weight: 2.1,
      regex: /(?:遗漏关键信息|与期望不符|回答不完整|自相矛盾|数值错误)/,
    },
  ],
};

/** 从评分标准快照中提取收获元数据记录的预期工具列表（零迁移兼容）。 */
export function extractExpectedToolsFromRubric(
  rubricText: string | null | undefined,
): string[] {
  if (!rubricText) return [];
  const metaMatch = /\[harvest_meta\b[^\]]*expected_tools=([^\s\]]+)/i.exec(
    rubricText,
  );
  if (metaMatch?.[1] && metaMatch[1] !== "none") {
    return normalizeToolNames(metaMatch[1].split(","));
  }
  const lineMatch = /(?:^|\n)\s*Expected tools\s*:\s*([^\n]+)/i.exec(
    rubricText,
  );
  if (lineMatch?.[1]) {
    return normalizeToolNames(lineMatch[1].split(/[,，]/));
  }
  return [];
}

function normalizeToolNames(
  tools: readonly string[] | null | undefined,
): string[] {
  if (!tools || tools.length === 0) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of tools) {
    if (typeof raw !== "string") continue;
    const clean = raw.trim().toLowerCase();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
  }
  return out;
}

function rubricExpectsStrictJson(
  rubricText: string | null | undefined,
): boolean {
  if (!rubricText) return false;
  return (
    /\b(?:valid\s+json|json\s+only|strict\s+json|output\s+json|return\s+json)\b/i.test(
      rubricText,
    ) ||
    /(?:仅输出\s*JSON|只输出\s*JSON|合法\s*JSON|严格\s*JSON)/i.test(rubricText)
  );
}

function isParseableJson(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  try {
    JSON.parse(trimmed);
    return true;
  } catch {
    return false;
  }
}

/**
 * 对单条评测失败记录做纯确定性归因（零 LLM 调用）。
 *
 * - `passed !== false`（通过或未判定）返回 `null`；
 * - `passed === false` 必返回一个非空分类结论（无任何命中信号时归为 `other`）。
 */
export function classifyEvalFailure(
  input: EvalFailureClassificationInput,
): EvalFailureClassification | null {
  if (input.passed !== false) return null;

  const scores = new Map<Exclude<EvalFailureCategory, "other">, number>();
  const signals = new Map<Exclude<EvalFailureCategory, "other">, string[]>();

  const addScore = (
    category: Exclude<EvalFailureCategory, "other">,
    weight: number,
    signal: string,
  ): void => {
    scores.set(category, (scores.get(category) ?? 0) + weight);
    const list = signals.get(category) ?? [];
    if (!list.includes(signal)) list.push(signal);
    signals.set(category, list);
  };

  // 1. 结构化工具里程碑差集（高置信度）
  const expectedTools = normalizeToolNames(input.expectedTools);
  const actualToolsProvided =
    input.actualTools !== undefined && input.actualTools !== null;
  const actualTools = normalizeToolNames(input.actualTools);
  if (expectedTools.length > 0 && actualToolsProvided) {
    const actualSet = new Set(actualTools);
    const expectedSet = new Set(expectedTools);
    const missing = expectedTools.filter((tool) => !actualSet.has(tool));
    const unexpected = actualTools.filter((tool) => !expectedSet.has(tool));
    if (missing.length > 0) {
      addScore(
        "tool_selection",
        4.0,
        `missing_expected_tools:${missing.slice(0, 3).join(",")}`,
      );
    }
    if (unexpected.length > 0) {
      addScore(
        "tool_selection",
        missing.length > 0 ? 1.5 : 2.6,
        `unexpected_tools:${unexpected.slice(0, 3).join(",")}`,
      );
    }
  }

  // 2. 评分标准显式要求严格 JSON 且实际输出无法解析为 JSON
  const outputText = (input.outputText ?? "").trim();
  if (
    outputText &&
    rubricExpectsStrictJson(input.rubricText) &&
    !isParseableJson(outputText)
  ) {
    addScore("format_violation", 2.8, "output_not_valid_json");
  }

  // 3. 对 judge reason 与 errorText 执行全量双语规则匹配
  const primaryText = [input.reason ?? "", input.errorText ?? ""]
    .map((part) => part.trim())
    .filter(Boolean)
    .join("\n");

  for (const [category, rules] of Object.entries(CATEGORY_RULES) as Array<
    [Exclude<EvalFailureCategory, "other">, readonly RulePattern[]]
  >) {
    for (const rule of rules) {
      if (primaryText && rule.regex.test(primaryText)) {
        addScore(category, rule.weight, rule.signal);
      } else if (
        outputText &&
        rule.allowOutputFallback &&
        rule.regex.test(outputText)
      ) {
        addScore(category, rule.weight * 0.55, `output:${rule.signal}`);
      }
    }
  }

  // 4. 选出最高分桶（同分按确定性优先级决胜）
  const ranked = [...scores.entries()].sort((a, b) => {
    if (b[1] !== a[1]) return b[1] - a[1];
    return (TIE_RANK.get(a[0]) ?? 99) - (TIE_RANK.get(b[0]) ?? 99);
  });

  if (ranked.length === 0 || ranked[0][1] <= 0) {
    const desc = getFailureCategoryDescriptor("other");
    return {
      category: "other",
      confidence: 0.35,
      matchedSignals: [],
      remediationHint: desc.remediationHint,
    };
  }

  const [bestCategory, bestScore] = ranked[0];
  const runnerUpScore = ranked[1]?.[1] ?? 0;

  // 置信度标定：结合最高分强度与领先幅度
  let confidence: number;
  if (bestScore >= 5.5) {
    confidence = 0.94;
  } else if (bestScore >= 4.0) {
    confidence = 0.9;
  } else if (bestScore >= 3.5) {
    confidence = 0.85;
  } else if (bestScore >= 2.5) {
    confidence = 0.76;
  } else if (bestScore >= 1.8) {
    confidence = 0.68;
  } else {
    confidence = 0.55;
  }

  if (runnerUpScore > 0) {
    const ratio = runnerUpScore / bestScore;
    if (ratio >= 0.85) {
      confidence -= 0.16;
    } else if (ratio >= 0.6) {
      confidence -= 0.08;
    }
  }
  confidence =
    Math.round(Math.min(0.98, Math.max(0.25, confidence)) * 100) / 100;

  const desc = getFailureCategoryDescriptor(bestCategory);
  return {
    category: bestCategory,
    confidence,
    matchedSignals: signals.get(bestCategory) ?? [],
    remediationHint: desc.remediationHint,
  };
}

/**
 * 将一次运行的全部评测结果聚合为 Pareto 根因分析报告。
 *
 * - 仅对 `passed === false` 的条目建桶，确保 `sum(buckets.count) === failedCases`；
 * - 桶按 `count DESC` → `weightedCount DESC` → 稳定分类序排序；
 * - 计算 `percentage`（两位小数）、`cumulativePct`（末桶严格收敛至 100）、
 *   `pareto80Categories`（覆盖前 80% 失败的最小关键根因集合）与 `topRootCause`。
 */
export function buildFailureTaxonomyReport(
  results: readonly EvalTaxonomySourceItem[],
): EvalFailureTaxonomyReport {
  let passedCases = 0;
  let failedCases = 0;
  let undeterminedCases = 0;

  interface BucketAccumulator {
    category: EvalFailureCategory;
    count: number;
    weightedCount: number;
    confidenceSum: number;
    sampleCaseIds: string[];
  }

  const accMap = new Map<EvalFailureCategory, BucketAccumulator>();
  const classifiedFailures: EvalFailureTaxonomyCaseBreakdown[] = [];

  for (const item of results) {
    if (item.passed === true) {
      passedCases += 1;
      continue;
    }
    if (item.passed !== false) {
      undeterminedCases += 1;
      continue;
    }

    failedCases += 1;
    const classification = classifyEvalFailure(item)!;
    const weight =
      typeof item.weight === "number" &&
      Number.isFinite(item.weight) &&
      item.weight > 0
        ? item.weight
        : 1;

    classifiedFailures.push({
      caseId: item.caseId,
      caseResultId: item.caseResultId ?? null,
      category: classification.category,
      confidence: classification.confidence,
      matchedSignals: classification.matchedSignals,
      remediationHint: classification.remediationHint,
    });

    let acc = accMap.get(classification.category);
    if (!acc) {
      acc = {
        category: classification.category,
        count: 0,
        weightedCount: 0,
        confidenceSum: 0,
        sampleCaseIds: [],
      };
      accMap.set(classification.category, acc);
    }
    acc.count += 1;
    acc.weightedCount += weight;
    acc.confidenceSum += classification.confidence;
    if (
      acc.sampleCaseIds.length < 5 &&
      !acc.sampleCaseIds.includes(item.caseId)
    ) {
      acc.sampleCaseIds.push(item.caseId);
    }
  }

  const sorted = [...accMap.values()].sort((a, b) => {
    if (b.count !== a.count) return b.count - a.count;
    if (b.weightedCount !== a.weightedCount) {
      return b.weightedCount - a.weightedCount;
    }
    return (TIE_RANK.get(a.category) ?? 99) - (TIE_RANK.get(b.category) ?? 99);
  });

  const buckets: EvalFailureTaxonomyBucket[] = [];
  const pareto80Categories: EvalFailureCategory[] = [];
  let runningCount = 0;
  let reached80 = false;

  for (const acc of sorted) {
    runningCount += acc.count;
    const percentage =
      failedCases > 0 ? Math.round((acc.count / failedCases) * 10000) / 100 : 0;
    const cumulativePct =
      failedCases > 0
        ? Math.round((runningCount / failedCases) * 10000) / 100
        : 0;
    const avgConfidence =
      acc.count > 0
        ? Math.round((acc.confidenceSum / acc.count) * 100) / 100
        : 0;
    const desc = getFailureCategoryDescriptor(acc.category);

    buckets.push({
      category: acc.category,
      label: desc.label,
      labelEn: desc.labelEn,
      ownerLayer: desc.ownerLayer,
      count: acc.count,
      percentage,
      cumulativePct,
      weightedCount: acc.weightedCount,
      avgConfidence,
      sampleCaseIds: acc.sampleCaseIds,
      remediationHint: desc.remediationHint,
    });

    if (!reached80) {
      pareto80Categories.push(acc.category);
      if (cumulativePct >= 80) {
        reached80 = true;
      }
    }
  }

  return {
    totalCases: results.length,
    passedCases,
    failedCases,
    undeterminedCases,
    topRootCause: buckets[0] ?? null,
    pareto80Categories,
    buckets,
    classifiedFailures,
  };
}
