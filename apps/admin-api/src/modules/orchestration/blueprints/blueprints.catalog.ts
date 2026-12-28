import type { CognitiveModelSlot } from "../../ai/cognitive-profiles/cognitive-profiles.types";
import type {
  JoinPolicy,
  OrchestrationNodeType,
} from "../entities/orchestration-node.entity";

/**
 * 编排蓝图领域分类封闭值域（聚焦生产运维、发布质检、合规评审、隐私数据治理，零 OA 漂移）。
 */
export const BLUEPRINT_CATEGORIES = [
  "incident_ops",
  "release_qa",
  "compliance_review",
  "data_pipeline",
] as const;

export type BlueprintCategory = (typeof BLUEPRINT_CATEGORIES)[number];

const BLUEPRINT_CATEGORY_SET = new Set<string>(BLUEPRINT_CATEGORIES);

export interface BlueprintRoleSlot {
  /** 蓝图内唯一角色槽位键（实例化时通过 roleBindings[slotKey] 绑定员工）。 */
  slotKey: string;
  /** 展示名称。 */
  displayName: string;
  /** 岗位职责描述。 */
  responsibility: string;
  /** 推荐认知模型槽位（对齐 ai/cognitive-profiles 闭集）。 */
  recommendedCognitiveSlot: CognitiveModelSlot;
  /** 缺省承载节点类型（对齐 orchestration_node.node_type 闭集）。 */
  defaultNodeType: OrchestrationNodeType;
  /** 该岗位执行所需的最小能力词清单。 */
  requiredCapabilities: readonly string[];
}

export interface BlueprintNodeTemplate {
  nodeKey: string;
  nodeType: OrchestrationNodeType;
  /** 关联的角色槽位键；为 null/undefined 表示由编排引擎或人工闸门托管的系统节点。 */
  roleSlotKey?: string | null;
  joinPolicy?: JoinPolicy | null;
  slaMs?: number | null;
  maxAttempts?: number;
  config: Record<string, unknown>;
}

export interface BlueprintEdgeTemplate {
  fromNodeKey: string;
  toNodeKey: string;
  branchKey?: string | null;
  condition?: Record<string, unknown>;
  inputMapping?: Record<string, unknown>;
}

export interface BlueprintReplanPolicy {
  maxReplans: number;
  escalateOnExhausted: boolean;
}

export interface OrchestrationBlueprintDefinition {
  id: string;
  slug: string;
  name: string;
  category: BlueprintCategory;
  description: string;
  replanPolicy: BlueprintReplanPolicy;
  roleSlots: readonly BlueprintRoleSlot[];
  nodes: readonly BlueprintNodeTemplate[];
  edges: readonly BlueprintEdgeTemplate[];
}

const RAW_BUILTIN_BLUEPRINTS: readonly OrchestrationBlueprintDefinition[] = [
  {
    id: "bp-incident-triage-squad",
    slug: "incident-triage-squad",
    name: "生产故障联合排查与止损编队",
    category: "incident_ops",
    description:
      "面向 P0/P1 生产故障的多员工协同排障编队：先采集日志与指标快照，再并行开展根因分析与变更差异调查，经共识汇合与风险核验闸门并由人工审批放行后执行止损 SOP；若风险核验或止损失败，自动经 on_failure 边触发兜底应急升级。",
    replanPolicy: {
      maxReplans: 2,
      escalateOnExhausted: true,
    },
    roleSlots: [
      {
        slotKey: "log_metric_collector",
        displayName: "日志与指标采集员",
        responsibility:
          "拉取故障时间窗内的错误日志、关键接口延迟与资源饱和度指标，产出结构化证据包供并行分析消费。",
        recommendedCognitiveSlot: "executor",
        defaultNodeType: "employee_node",
        requiredCapabilities: [
          "observability.logs.read",
          "observability.metrics.query",
        ],
      },
      {
        slotKey: "root_cause_analyst",
        displayName: "根因分析专家",
        responsibility:
          "结合日志与指标证据包定位异常调用链与瓶颈组件，输出主根因假设、支撑证据与置信度评估。",
        recommendedCognitiveSlot: "reasoning_coding",
        defaultNodeType: "employee_node",
        requiredCapabilities: [
          "observability.traces.read",
          "incident.rca.analyze",
        ],
      },
      {
        slotKey: "change_diff_investigator",
        displayName: "变更差异调查员",
        responsibility:
          "比对故障窗口前后的代码提交、配置变更与依赖版本发布记录，识别高嫌疑变更及可回滚锚点。",
        recommendedCognitiveSlot: "reasoning_coding",
        defaultNodeType: "employee_node",
        requiredCapabilities: ["git.diff.read", "release.history.read"],
      },
      {
        slotKey: "risk_verifier",
        displayName: "风险核验官",
        responsibility:
          "核验共识根因与止损方案的影响范围、回滚安全性及潜在副作用，输出放行或阻断建议。",
        recommendedCognitiveSlot: "verifier",
        defaultNodeType: "employee_node",
        requiredCapabilities: ["incident.risk.verify", "runbook.validate"],
      },
      {
        slotKey: "remediation_operator",
        displayName: "止损 SOP 执行员",
        responsibility:
          "在人工审批通过后执行标准化止损/回滚 SOP，并采集恢复后的健康探针与错误率指标。",
        recommendedCognitiveSlot: "executor",
        defaultNodeType: "sop",
        requiredCapabilities: ["sop.execute", "ops.remediation.run"],
      },
    ],
    nodes: [
      {
        nodeKey: "log_metric_collector",
        nodeType: "employee_node",
        roleSlotKey: "log_metric_collector",
        slaMs: 180_000,
        maxAttempts: 2,
        config: {
          displayName: "日志与指标采集",
          instruction:
            "收集当前故障时间窗内的核心服务错误日志、P99 延迟与资源利用率指标，整理为结构化证据摘要（包含 summary、affectedServices、errorSignatures）。",
        },
      },
      {
        nodeKey: "root_cause_analyst",
        nodeType: "employee_node",
        roleSlotKey: "root_cause_analyst",
        slaMs: 300_000,
        maxAttempts: 2,
        config: {
          displayName: "根因分析",
          instruction:
            "基于上游日志与指标证据包定位故障根因，输出结构化 verdict、summary、rootCause 及拟采取止损建议。",
        },
      },
      {
        nodeKey: "change_diff_investigator",
        nodeType: "employee_node",
        roleSlotKey: "change_diff_investigator",
        slaMs: 300_000,
        maxAttempts: 2,
        config: {
          displayName: "变更差异调查",
          instruction:
            "核查故障前最近的代码发布、配置推送与基础设施变更差异，输出结构化 verdict、summary、suspectChanges 及回滚候选版本。",
        },
      },
      {
        nodeKey: "consensus_merge",
        nodeType: "merge_decision",
        joinPolicy: "all",
        slaMs: 120_000,
        maxAttempts: 1,
        config: {
          displayName: "排障共识汇合",
          mergeMode: "synthesize_consensus",
          escalateOnConflict: true,
        },
      },
      {
        nodeKey: "risk_verification_gate",
        nodeType: "employee_node",
        roleSlotKey: "risk_verifier",
        slaMs: 240_000,
        maxAttempts: 2,
        config: {
          displayName: "风险与核验闸门",
          instruction:
            "复核共识排障结论与建议止损动作的爆炸半径与回滚安全性；如存在未消解冲突或高危副作用，明确标出风险等级与阻断原因。",
        },
      },
      {
        nodeKey: "human_remediation_approval",
        nodeType: "human_approval",
        slaMs: 900_000,
        maxAttempts: 1,
        config: {
          displayName: "止损执行人工审批",
          riskGrade: "red",
          question:
            "已完成故障根因共识汇合与风险核验，是否批准执行生产止损 SOP？",
        },
      },
      {
        nodeKey: "remediation_sop",
        nodeType: "sop",
        roleSlotKey: "remediation_operator",
        slaMs: 600_000,
        maxAttempts: 2,
        config: {
          displayName: "执行止损 SOP",
          instruction:
            "按已批准的止损方案执行标准化回滚/限流/切换 SOP，并回传恢复后核心指标校验结果。",
        },
      },
      {
        nodeKey: "remediation_failure_replan",
        nodeType: "human_approval",
        slaMs: 900_000,
        maxAttempts: 1,
        config: {
          displayName: "失败兜底重规划升级",
          riskGrade: "red",
          triggerReason: "on_failure_replan",
          question:
            "故障核验或止损 SOP 执行失败，是否启用应急降级预案或交由值班负责人接管？",
        },
      },
    ],
    edges: [
      {
        fromNodeKey: "log_metric_collector",
        toNodeKey: "root_cause_analyst",
        branchKey: "parallel_rca",
        condition: { triggerOn: "succeeded" },
        inputMapping: {
          evidenceSummary: "result.summary",
        },
      },
      {
        fromNodeKey: "log_metric_collector",
        toNodeKey: "change_diff_investigator",
        branchKey: "parallel_change_diff",
        condition: { triggerOn: "succeeded" },
        inputMapping: {
          evidenceSummary: "result.summary",
        },
      },
      {
        fromNodeKey: "root_cause_analyst",
        toNodeKey: "consensus_merge",
        branchKey: "rca_branch",
        condition: { triggerOn: "succeeded" },
      },
      {
        fromNodeKey: "change_diff_investigator",
        toNodeKey: "consensus_merge",
        branchKey: "change_diff_branch",
        condition: { triggerOn: "succeeded" },
      },
      {
        fromNodeKey: "consensus_merge",
        toNodeKey: "risk_verification_gate",
        branchKey: "consensus_ready",
        condition: { triggerOn: "succeeded" },
        inputMapping: {
          synthesizedSummary: "result.synthesizedSummary",
        },
      },
      {
        fromNodeKey: "risk_verification_gate",
        toNodeKey: "human_remediation_approval",
        branchKey: "risk_verified",
        condition: { triggerOn: "succeeded" },
        inputMapping: {
          riskAssessment: "result.summary",
        },
      },
      {
        fromNodeKey: "risk_verification_gate",
        toNodeKey: "remediation_failure_replan",
        branchKey: "on_failure_risk_gate",
        condition: { triggerOn: "failed" },
      },
      {
        fromNodeKey: "human_remediation_approval",
        toNodeKey: "remediation_sop",
        branchKey: "approved",
        condition: { triggerOn: "succeeded" },
      },
      {
        fromNodeKey: "remediation_sop",
        toNodeKey: "remediation_failure_replan",
        branchKey: "on_failure_replan",
        condition: { triggerOn: "failed" },
      },
    ],
  },
  {
    id: "bp-release-verification-crew",
    slug: "release-verification-crew",
    name: "发布前金丝雀与配置漂移核验编队",
    category: "release_qa",
    description:
      "面向生产版本发布的自动化质量门禁编队：执行发布预检脚本后，并行推进金丝雀冒烟 SOP 与配置漂移分析，汇合至质量核验官闸门，最后由人工签核放行；任一关键步骤失败均经 on_failure 边转入回滚处置闸门。",
    replanPolicy: {
      maxReplans: 2,
      escalateOnExhausted: true,
    },
    roleSlots: [
      {
        slotKey: "preflight_runner",
        displayName: "发布预检执行员",
        responsibility:
          "执行制品校验、数据库迁移兼容性检查与下游依赖健康探测脚本，确保发布前提就绪。",
        recommendedCognitiveSlot: "executor",
        defaultNodeType: "script",
        requiredCapabilities: ["release.preflight.run", "artifact.verify"],
      },
      {
        slotKey: "canary_smoke_operator",
        displayName: "金丝雀冒烟执行员",
        responsibility:
          "在金丝雀环境运行核心业务路径冒烟 SOP，验证关键接口成功率、延迟与错误预算达标。",
        recommendedCognitiveSlot: "executor",
        defaultNodeType: "sop",
        requiredCapabilities: ["sop.execute", "canary.smoke.run"],
      },
      {
        slotKey: "config_drift_analyst",
        displayName: "配置漂移分析员",
        responsibility:
          "比对目标发布环境与基线声明式配置、密钥引用与特性开关差异，标注潜在漂移风险。",
        recommendedCognitiveSlot: "reasoning_coding",
        defaultNodeType: "employee_node",
        requiredCapabilities: ["config.diff.read", "release.manifest.read"],
      },
      {
        slotKey: "release_verifier",
        displayName: "发布质量核验官",
        responsibility:
          "汇合金丝雀冒烟结果与配置漂移报告，输出发布就绪综合评估与阻断项清单。",
        recommendedCognitiveSlot: "verifier",
        defaultNodeType: "employee_node",
        requiredCapabilities: [
          "release.gate.verify",
          "observability.metrics.query",
        ],
      },
    ],
    nodes: [
      {
        nodeKey: "preflight_script",
        nodeType: "script",
        roleSlotKey: "preflight_runner",
        slaMs: 180_000,
        maxAttempts: 2,
        config: {
          displayName: "发布前预检脚本",
          instruction:
            "执行制品完整性校验、迁移前向兼容性检查及关键依赖探活，输出预检通过摘要。",
        },
      },
      {
        nodeKey: "canary_smoke_sop",
        nodeType: "sop",
        roleSlotKey: "canary_smoke_operator",
        slaMs: 420_000,
        maxAttempts: 2,
        config: {
          displayName: "金丝雀冒烟 SOP",
          instruction:
            "针对金丝雀实例运行标准冒烟回归套件，输出接口成功率、延迟分位及异常摘要。",
        },
      },
      {
        nodeKey: "config_drift_analyst",
        nodeType: "employee_node",
        roleSlotKey: "config_drift_analyst",
        slaMs: 240_000,
        maxAttempts: 2,
        config: {
          displayName: "配置漂移分析",
          instruction:
            "比对本次发布目标环境与基线配置清单，识别未登记的环境变量、开关或限流参数漂移并评估风险。",
        },
      },
      {
        nodeKey: "verifier_gate",
        nodeType: "employee_node",
        roleSlotKey: "release_verifier",
        joinPolicy: "all",
        slaMs: 240_000,
        maxAttempts: 2,
        config: {
          displayName: "发布质量核验闸门",
          instruction:
            "综合金丝雀冒烟结果与配置漂移分析结论，核验是否满足全量发布门禁标准并生成签核摘要。",
        },
      },
      {
        nodeKey: "release_signoff",
        nodeType: "human_approval",
        slaMs: 1_800_000,
        maxAttempts: 1,
        config: {
          displayName: "发布人工签核",
          riskGrade: "red",
          question:
            "预检、金丝雀冒烟与配置漂移核验均已通过，是否签核放行本次版本发布？",
        },
      },
      {
        nodeKey: "rollback_replan_gate",
        nodeType: "human_approval",
        slaMs: 900_000,
        maxAttempts: 1,
        config: {
          displayName: "失败回滚评估闸门",
          riskGrade: "red",
          triggerReason: "on_failure_replan",
          question:
            "发布核验链路出现失败，是否中止全量发布并立即执行金丝雀回滚？",
        },
      },
    ],
    edges: [
      {
        fromNodeKey: "preflight_script",
        toNodeKey: "canary_smoke_sop",
        branchKey: "parallel_canary_smoke",
        condition: { triggerOn: "succeeded" },
        inputMapping: {
          preflightSummary: "result.summary",
        },
      },
      {
        fromNodeKey: "preflight_script",
        toNodeKey: "config_drift_analyst",
        branchKey: "parallel_config_drift",
        condition: { triggerOn: "succeeded" },
        inputMapping: {
          preflightSummary: "result.summary",
        },
      },
      {
        fromNodeKey: "preflight_script",
        toNodeKey: "rollback_replan_gate",
        branchKey: "on_failure_preflight",
        condition: { triggerOn: "failed" },
      },
      {
        fromNodeKey: "canary_smoke_sop",
        toNodeKey: "verifier_gate",
        branchKey: "canary_result",
        condition: { triggerOn: "succeeded" },
      },
      {
        fromNodeKey: "canary_smoke_sop",
        toNodeKey: "rollback_replan_gate",
        branchKey: "on_failure_canary",
        condition: { triggerOn: "failed" },
      },
      {
        fromNodeKey: "config_drift_analyst",
        toNodeKey: "verifier_gate",
        branchKey: "drift_report",
        condition: { triggerOn: "succeeded" },
      },
      {
        fromNodeKey: "verifier_gate",
        toNodeKey: "release_signoff",
        branchKey: "verified_go",
        condition: { triggerOn: "succeeded" },
        inputMapping: {
          gateConclusion: "result.summary",
        },
      },
      {
        fromNodeKey: "verifier_gate",
        toNodeKey: "rollback_replan_gate",
        branchKey: "on_failure_verifier",
        condition: { triggerOn: "failed" },
      },
    ],
  },
  {
    id: "bp-sop-change-review-trio",
    slug: "sop-change-review-trio",
    name: "SOP 变更对抗式双审与签核编队",
    category: "compliance_review",
    description:
      "面向高风险 SOP 修订的对抗式合规评审编队：先固化变更差异包并并行派发策略审计员与对抗安全评审员独立审查，由 adversarial_review 模式汇合裁决识别高危阻断性分歧，最终进入人工签核；任一审查节点失败则经 on_failure 边 fail-closed 升级人工处置。",
    replanPolicy: {
      maxReplans: 1,
      escalateOnExhausted: true,
    },
    roleSlots: [
      {
        slotKey: "policy_auditor",
        displayName: "策略合规审计员",
        responsibility:
          "依据组织安全基线、变更管理制度与最小权限原则审查 SOP 修订内容，输出合规裁决与违规条目。",
        recommendedCognitiveSlot: "auto_review",
        defaultNodeType: "employee_node",
        requiredCapabilities: ["sop.diff.read", "policy.compliance.audit"],
      },
      {
        slotKey: "adversarial_security_reviewer",
        displayName: "对抗式安全评审员",
        responsibility:
          "以红队对抗视角排查 SOP 变更中的提权路径、凭据暴露、绕过审批与命令注入面，标注高危阻断项。",
        recommendedCognitiveSlot: "auto_review",
        defaultNodeType: "employee_node",
        requiredCapabilities: ["sop.diff.read", "security.adversarial.review"],
      },
    ],
    nodes: [
      {
        nodeKey: "change_bundle_intake",
        nodeType: "script",
        roleSlotKey: null,
        slaMs: 60_000,
        maxAttempts: 2,
        config: {
          displayName: "SOP 变更快照固化",
          builtinStep: "sop_change_bundle_snapshot",
          instruction:
            "提取待审 SOP 版本差异与关联权限声明快照，作为并行双审的不可变输入基线。",
        },
      },
      {
        nodeKey: "policy_auditor",
        nodeType: "employee_node",
        roleSlotKey: "policy_auditor",
        slaMs: 300_000,
        maxAttempts: 2,
        config: {
          displayName: "策略合规审计",
          instruction:
            "逐条比对 SOP 变更与组织治理策略，输出结构化 verdict（approve/reject/caution）、riskLevel、blocking 与审计要点。",
        },
      },
      {
        nodeKey: "adversarial_security_reviewer",
        nodeType: "employee_node",
        roleSlotKey: "adversarial_security_reviewer",
        slaMs: 300_000,
        maxAttempts: 2,
        config: {
          displayName: "对抗式安全评审",
          instruction:
            "从攻击者与失误放大视角挑战本次 SOP 修订，识别凭据泄漏、破坏性命令或绕过护栏路径，输出 verdict、riskLevel、blocking 及发现清单。",
        },
      },
      {
        nodeKey: "adversarial_merge",
        nodeType: "merge_decision",
        joinPolicy: "all",
        slaMs: 120_000,
        maxAttempts: 1,
        config: {
          displayName: "对抗式评审汇合裁决",
          mergeMode: "adversarial_review",
          escalateOnConflict: true,
        },
      },
      {
        nodeKey: "human_signoff",
        nodeType: "human_approval",
        slaMs: 1_800_000,
        maxAttempts: 1,
        config: {
          displayName: "合规与安全人工签核",
          riskGrade: "red",
          question:
            "已完成策略合规审计与对抗式安全评审汇合，请结合阻断冲突清单决定是否批准本次 SOP 变更发布。",
        },
      },
    ],
    edges: [
      {
        fromNodeKey: "change_bundle_intake",
        toNodeKey: "policy_auditor",
        branchKey: "parallel_policy_audit",
        condition: { triggerOn: "succeeded" },
        inputMapping: {
          changeSnapshot: "result.summary",
        },
      },
      {
        fromNodeKey: "change_bundle_intake",
        toNodeKey: "adversarial_security_reviewer",
        branchKey: "parallel_security_review",
        condition: { triggerOn: "succeeded" },
        inputMapping: {
          changeSnapshot: "result.summary",
        },
      },
      {
        fromNodeKey: "policy_auditor",
        toNodeKey: "adversarial_merge",
        branchKey: "policy_branch",
        condition: { triggerOn: "succeeded" },
      },
      {
        fromNodeKey: "adversarial_security_reviewer",
        toNodeKey: "adversarial_merge",
        branchKey: "security_branch",
        condition: { triggerOn: "succeeded" },
      },
      {
        fromNodeKey: "policy_auditor",
        toNodeKey: "human_signoff",
        branchKey: "on_failure_policy_audit",
        condition: { triggerOn: "failed" },
      },
      {
        fromNodeKey: "adversarial_security_reviewer",
        toNodeKey: "human_signoff",
        branchKey: "on_failure_security_review",
        condition: { triggerOn: "failed" },
      },
      {
        fromNodeKey: "adversarial_merge",
        toNodeKey: "human_signoff",
        branchKey: "adversarial_verdict",
        condition: { triggerOn: "succeeded" },
        inputMapping: {
          mergeSummary: "result.synthesizedSummary",
          requiresHumanEscalation: "result.requiresHumanEscalation",
        },
      },
    ],
  },
  {
    id: "bp-pii-safe-data-briefing",
    slug: "pii-safe-data-briefing",
    name: "隐私脱敏数据分析与简报生成流水线",
    category: "data_pipeline",
    description:
      "面向受控业务指标数据的隐私安全分析流水线：先由脱敏清洗节点剥离 PII 与凭据字段，再由数据分析专家深度计算与归因，经独立核验官交叉验证口径准确性与零 PII 残留后交由简报撰写员输出正式简报；脱敏或核验失败自动触发 on_failure 隔离复核。",
    replanPolicy: {
      maxReplans: 1,
      escalateOnExhausted: true,
    },
    roleSlots: [
      {
        slotKey: "pii_scrubber",
        displayName: "PII 脱敏清洗员",
        responsibility:
          "识别并脱敏数据集中的个人敏感信息与凭据片段，输出脱敏证明清单与脱敏后数据引用。",
        recommendedCognitiveSlot: "executor",
        defaultNodeType: "script",
        requiredCapabilities: ["data.pii.scrub", "dataset.read"],
      },
      {
        slotKey: "data_analyst",
        displayName: "数据分析专家",
        responsibility:
          "基于脱敏数据集执行聚合分析、异常波动拆解与可复现计算，输出结构化指标洞见。",
        recommendedCognitiveSlot: "reasoning_coding",
        defaultNodeType: "employee_node",
        requiredCapabilities: ["data.analytics.run", "code.sandbox.execute"],
      },
      {
        slotKey: "briefing_verifier",
        displayName: "口径与隐私核验官",
        responsibility:
          "交叉复核分析指标口径与统计一致性，并二次扫描确保产物中零 PII 敏感信息泄露。",
        recommendedCognitiveSlot: "verifier",
        defaultNodeType: "employee_node",
        requiredCapabilities: ["data.pii.verify", "metrics.reconcile"],
      },
      {
        slotKey: "briefing_writer",
        displayName: "结构化简报撰写员",
        responsibility:
          "将核验通过的指标结论整理为高可读、带数据证据引用的受控业务简报产物。",
        recommendedCognitiveSlot: "timeline_summary",
        defaultNodeType: "employee_node",
        requiredCapabilities: ["briefing.compose", "artifact.publish"],
      },
    ],
    nodes: [
      {
        nodeKey: "pii_scrubber",
        nodeType: "script",
        roleSlotKey: "pii_scrubber",
        slaMs: 180_000,
        maxAttempts: 2,
        config: {
          displayName: "PII 脱敏清洗",
          instruction:
            "扫描输入数据集并移除/替换手机号、邮箱、证件号与访问密钥，输出脱敏统计报告与清洗后引用。",
        },
      },
      {
        nodeKey: "data_analyst",
        nodeType: "employee_node",
        roleSlotKey: "data_analyst",
        slaMs: 360_000,
        maxAttempts: 2,
        config: {
          displayName: "脱敏数据分析",
          instruction:
            "在已脱敏数据上开展核心指标趋势分析、同比/环比拆解与异常归因，输出结构化分析草稿。",
        },
      },
      {
        nodeKey: "briefing_verifier",
        nodeType: "employee_node",
        roleSlotKey: "briefing_verifier",
        slaMs: 240_000,
        maxAttempts: 2,
        config: {
          displayName: "口径与隐私核验",
          instruction:
            "核对分析草稿中的数据计算口径与可溯源性，并执行 PII 残留扫描；若发现口径误差或隐私残留立即失败阻断。",
        },
      },
      {
        nodeKey: "briefing_writer",
        nodeType: "employee_node",
        roleSlotKey: "briefing_writer",
        slaMs: 240_000,
        maxAttempts: 2,
        config: {
          displayName: "业务简报撰写",
          instruction:
            "基于核验通过的指标结论生成结构化简报，包含核心结论、关键变化趋势与行动建议。",
        },
      },
      {
        nodeKey: "pii_quarantine_escalation",
        nodeType: "human_approval",
        slaMs: 900_000,
        maxAttempts: 1,
        config: {
          displayName: "隐私隔离人工复核",
          riskGrade: "red",
          triggerReason: "on_failure_replan",
          question:
            "数据脱敏清洗或合规核验失败，是否隔离本批输入数据并由数据安全负责人人工介入？",
        },
      },
    ],
    edges: [
      {
        fromNodeKey: "pii_scrubber",
        toNodeKey: "data_analyst",
        branchKey: "scrubbed_dataset",
        condition: { triggerOn: "succeeded" },
        inputMapping: {
          scrubbedSummary: "result.summary",
        },
      },
      {
        fromNodeKey: "pii_scrubber",
        toNodeKey: "pii_quarantine_escalation",
        branchKey: "on_failure_scrub",
        condition: { triggerOn: "failed" },
      },
      {
        fromNodeKey: "data_analyst",
        toNodeKey: "briefing_verifier",
        branchKey: "analysis_draft",
        condition: { triggerOn: "succeeded" },
        inputMapping: {
          analysisSummary: "result.summary",
        },
      },
      {
        fromNodeKey: "briefing_verifier",
        toNodeKey: "briefing_writer",
        branchKey: "verified_findings",
        condition: { triggerOn: "succeeded" },
        inputMapping: {
          verifiedSummary: "result.summary",
        },
      },
      {
        fromNodeKey: "briefing_verifier",
        toNodeKey: "pii_quarantine_escalation",
        branchKey: "on_failure_verify",
        condition: { triggerOn: "failed" },
      },
    ],
  },
];

function deepFreeze<T>(value: T): T {
  if (value === null || typeof value !== "object") {
    return value;
  }
  Object.freeze(value);
  for (const child of Object.values(value as Record<string, unknown>)) {
    deepFreeze(child);
  }
  return value;
}

function cloneJsonObject(
  value: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  if (!value) return undefined;
  return JSON.parse(JSON.stringify(value)) as Record<string, unknown>;
}

function cloneBlueprint(
  blueprint: OrchestrationBlueprintDefinition,
): OrchestrationBlueprintDefinition {
  return {
    id: blueprint.id,
    slug: blueprint.slug,
    name: blueprint.name,
    category: blueprint.category,
    description: blueprint.description,
    replanPolicy: { ...blueprint.replanPolicy },
    roleSlots: blueprint.roleSlots.map((slot) => ({
      ...slot,
      requiredCapabilities: [...slot.requiredCapabilities],
    })),
    nodes: blueprint.nodes.map((node) => ({
      ...node,
      config: cloneJsonObject(node.config) ?? {},
    })),
    edges: blueprint.edges.map((edge) => ({
      ...edge,
      ...(edge.condition ? { condition: cloneJsonObject(edge.condition) } : {}),
      ...(edge.inputMapping
        ? { inputMapping: cloneJsonObject(edge.inputMapping) }
        : {}),
    })),
  };
}

/** 冻结的内置企业级多员工编排蓝图目录（单一事实源）。 */
export const BUILTIN_ORCHESTRATION_BLUEPRINTS: readonly OrchestrationBlueprintDefinition[] =
  deepFreeze(RAW_BUILTIN_BLUEPRINTS.map(cloneBlueprint));

const BLUEPRINT_BY_SLUG = new Map<string, OrchestrationBlueprintDefinition>(
  BUILTIN_ORCHESTRATION_BLUEPRINTS.map((bp) => [bp.slug, bp]),
);

export function isBlueprintCategory(
  value: unknown,
): value is BlueprintCategory {
  return typeof value === "string" && BLUEPRINT_CATEGORY_SET.has(value);
}

/** 按可选分类列出内置蓝图（返回深拷贝，避免外部误改目录）。 */
export function listBuiltinBlueprints(
  category?: BlueprintCategory,
): OrchestrationBlueprintDefinition[] {
  const matched = category
    ? BUILTIN_ORCHESTRATION_BLUEPRINTS.filter((bp) => bp.category === category)
    : BUILTIN_ORCHESTRATION_BLUEPRINTS;
  return matched.map(cloneBlueprint);
}

/** 按 slug 查找内置蓝图（不存在返回 null；命中返回深拷贝）。 */
export function findBuiltinBlueprintBySlug(
  slug: string,
): OrchestrationBlueprintDefinition | null {
  const normalized = typeof slug === "string" ? slug.trim().toLowerCase() : "";
  if (!normalized) return null;
  const hit = BLUEPRINT_BY_SLUG.get(normalized);
  return hit ? cloneBlueprint(hit) : null;
}
