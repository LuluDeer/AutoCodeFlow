/**
 * W16-11 内置事故复盘模板（借 R13 的结构口径，仅借思路、不复制原文）。
 *
 * 执行摘要先行，随后「机制 / 安全网为何失效 / 新增护栏 / 时间线 / 行动项」；
 * 每个 section 的 `field` 与 `fields` 直接对应 `incident_postmortems` 的列名与
 * jsonb 内字段名，前端详情抽屉按此渲染结构提示。
 */
export interface IncidentPostmortemTemplateSection {
  key:
    | "summary"
    | "mechanism"
    | "whyGuardrailsFailed"
    | "guardrails"
    | "timeline"
    | "actionItems";
  field: string;
  title: string;
  titleEn: string;
  fields: string[];
  prompt: string;
}

export interface IncidentPostmortemTemplate {
  version: number;
  referenceCode: "R13";
  sections: IncidentPostmortemTemplateSection[];
  fieldNames: {
    summary: string;
    mechanism: string;
    whyGuardrailsFailed: string;
    guardrails: string;
    timeline: string;
    actionItems: string;
    linkedTaskIds: string;
  };
  timelineFields: string[];
  rootCauseFields: string[];
  guardrailFields: string[];
  actionItemFields: string[];
}

export const INCIDENT_POSTMORTEM_TEMPLATE: IncidentPostmortemTemplate = {
  version: 1,
  referenceCode: "R13",
  sections: [
    {
      key: "summary",
      field: "summary",
      title: "执行摘要",
      titleEn: "Executive summary",
      fields: ["summary"],
      prompt:
        "什么坏了、直白根因、为什么逃逸、可长期沿用的教训（三十秒可读完）",
    },
    {
      key: "mechanism",
      field: "rootCauses",
      title: "机制",
      titleEn: "Mechanism",
      fields: ["mechanism", "category"],
      prompt: "缺陷出现在哪个环节，为什么即使细心的工程师也难以重新推导",
    },
    {
      key: "whyGuardrailsFailed",
      field: "rootCauses",
      title: "安全网为何失效",
      titleEn: "Why guardrails failed",
      fields: ["whyGuardrailsFailed"],
      prompt: "测试、工具、约定或流程中哪一道检查放过了它，而不是一次性笔误",
    },
    {
      key: "guardrails",
      field: "guardrails",
      title: "新增护栏",
      titleEn: "New guardrails",
      fields: ["title", "detail", "kind"],
      prompt: "新增的具体防护措施，使同类问题下次明确报错或被拦截",
    },
    {
      key: "timeline",
      field: "timeline",
      title: "时间线",
      titleEn: "Timeline",
      fields: ["at", "event", "evidence"],
      prompt: "按时间顺序记录证据与关键节点",
    },
    {
      key: "actionItems",
      field: "actionItems",
      title: "行动项",
      titleEn: "Action items",
      fields: ["itemId", "title", "owner", "dueAt", "status", "linkedTaskId"],
      prompt: "可跟踪的后续动作；仅在复盘内流转，可挂既有任务 id",
    },
  ],
  fieldNames: {
    summary: "summary",
    mechanism: "mechanism",
    whyGuardrailsFailed: "whyGuardrailsFailed",
    guardrails: "guardrails",
    timeline: "timeline",
    actionItems: "actionItems",
    linkedTaskIds: "linkedTaskIds",
  },
  timelineFields: ["at", "event", "evidence"],
  rootCauseFields: ["mechanism", "whyGuardrailsFailed", "category"],
  guardrailFields: ["title", "detail", "kind"],
  actionItemFields: [
    "itemId",
    "title",
    "owner",
    "dueAt",
    "status",
    "linkedTaskId",
  ],
};
