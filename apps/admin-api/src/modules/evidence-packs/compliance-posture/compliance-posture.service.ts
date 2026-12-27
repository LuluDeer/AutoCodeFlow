// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1512 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { createHash } from "node:crypto";
import { Injectable, Logger } from "@nestjs/common";
import { InjectDataSource } from "@nestjs/typeorm";
import { DataSource } from "typeorm";

import { redactEvidenceText } from "../evidence-pack-redact.util";
import {
  ComplianceControlResultDto,
  CompliancePostureQueryDto,
  CompliancePostureReportDto,
  type ComplianceControlCategory,
  type ComplianceControlId,
  type ComplianceControlStatus,
  type ComplianceMetricValue,
  type CompliancePostureGrade,
  type CompliancePostureParametersDto,
} from "./dto/compliance-posture.dto";

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

const DEFAULT_EXPIRING_WITHIN_DAYS = 14;
const DEFAULT_STALE_APPROVAL_HOURS = 24;
const DEFAULT_MCP_STALE_PROBE_HOURS = 24;
const MIN_COMPLIANT_RETENTION_DAYS = 30;

const OUTBOUND_FAIL_OPEN_KEY = "guardrails.outbound.fail_open";
const AGENT_POLICY_CONFIG_KEYS = [
  "agent.policy.allowDangerous",
  "agent.policy.dangerousRequiresApproval",
  "agent.policy.executableSourceGate",
  "agent.policy.writeRequiresApproval",
] as const;

interface ControlMeta {
  id: ComplianceControlId;
  category: ComplianceControlCategory;
  title: string;
  weight: number;
  dataSources: string[];
}

const CONTROL_METAS: Readonly<Record<ComplianceControlId, ControlMeta>> = {
  sandbox_isolation_coverage: {
    id: "sandbox_isolation_coverage",
    category: "execution_isolation",
    title: "沙箱隔离策略覆盖",
    weight: 12,
    dataSources: ["sandbox_policies", "employee", "projects"],
  },
  outbound_guardrail_enabled: {
    id: "outbound_guardrail_enabled",
    category: "content_security",
    title: "出站护栏与内容安全启用",
    weight: 12,
    dataSources: ["guardrail_policies", "guardrail_hits", "system_configs"],
  },
  credential_hygiene: {
    id: "credential_hygiene",
    category: "identity_credentials",
    title: "临期/失效凭据清零",
    weight: 12,
    dataSources: ["user_credentials", "api_keys"],
  },
  mcp_probe_health: {
    id: "mcp_probe_health",
    category: "integration_security",
    title: "MCP 外部服务探活健康",
    weight: 10,
    dataSources: ["mcp_client_servers"],
  },
  budget_cap_and_alerts: {
    id: "budget_cap_and_alerts",
    category: "cost_governance",
    title: "预算帽与燃尽告警配置",
    weight: 10,
    dataSources: [
      "budget_alert_rules",
      "llm_gateway_key_policies",
      "budget_allocation",
      "api_keys",
    ],
  },
  approval_policy_coverage: {
    id: "approval_policy_coverage",
    category: "human_in_the_loop",
    title: "审批策略与 SLA 催办覆盖",
    weight: 10,
    dataSources: [
      "approval_sla_rules",
      "employee",
      "employee_version",
      "agent_approvals",
    ],
  },
  kill_switch_readiness: {
    id: "kill_switch_readiness",
    category: "emergency_control",
    title: "Kill-Switch 紧急停机闸就绪",
    weight: 8,
    dataSources: ["runtime_kill_switches"],
  },
  high_risk_tool_boundary_guard: {
    id: "high_risk_tool_boundary_guard",
    category: "execution_isolation",
    title: "高危工具边界守卫",
    weight: 12,
    dataSources: ["system_configs", "agent_tool_permission_rules"],
  },
  data_retention_governance: {
    id: "data_retention_governance",
    category: "audit_compliance",
    title: "数据保留策略与法律保全",
    weight: 7,
    dataSources: ["retention_policies", "legal_holds"],
  },
  audit_chain_and_evidence_readiness: {
    id: "audit_chain_and_evidence_readiness",
    category: "audit_compliance",
    title: "防篡改审计链与证据归档就绪",
    weight: 7,
    dataSources: ["audit_logs", "evidence_packs"],
  },
};

const CATEGORY_LABELS: Readonly<Record<ComplianceControlCategory, string>> = {
  execution_isolation: "执行隔离",
  content_security: "内容安全",
  identity_credentials: "凭据治理",
  integration_security: "外部集成安全",
  cost_governance: "成本与预算治理",
  human_in_the_loop: "人工审批防线",
  emergency_control: "应急熔断控制",
  audit_compliance: "审计与数据合规",
};

const STATUS_LABELS: Readonly<Record<ComplianceControlStatus, string>> = {
  pass: "✅ 达标 (PASS)",
  warn: "⚠️ 预警 (WARN)",
  fail: "❌ 未通过 (FAIL)",
  degraded: "🟠 降级 (DEGRADED)",
};

const GRADE_LABELS: Readonly<Record<CompliancePostureGrade, string>> = {
  A: "A 级（审计就绪）",
  B: "B 级（基本合规）",
  C: "C 级（存在缺口）",
  D: "D 级（高风险未就绪）",
};

export interface CompliancePostureMarkdownExport {
  filename: string;
  contentType: string;
  content: string;
  sha256: string;
  overallScore: number;
  grade: CompliancePostureGrade;
  auditReady: boolean;
}

function asInt(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) ? Math.trunc(n) : 0;
}

function clampInt(
  raw: unknown,
  fallback: number,
  min: number,
  max: number,
): number {
  const n = typeof raw === "number" && Number.isFinite(raw) ? raw : fallback;
  return Math.min(max, Math.max(min, Math.trunc(n)));
}

function clampRatio(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(100, Math.max(0, Math.round(value)));
}

function parseStrictBool(raw: unknown): boolean | null {
  if (typeof raw === "boolean") return raw;
  if (typeof raw === "string") {
    const normalized = raw.trim().toLowerCase();
    if (normalized === "true") return true;
    if (normalized === "false") return false;
  }
  return null;
}

function parseFlexibleBool(raw: unknown): boolean | null {
  const strict = parseStrictBool(raw);
  if (strict !== null) return strict;
  if (raw === 1 || raw === "1") return true;
  if (raw === 0 || raw === "0") return false;
  return null;
}

function asNullableIso(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString();
  }
  if (typeof value === "string" && value.trim()) {
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
  }
  return null;
}

function sanitizeErrorReason(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  return redactEvidenceText(raw, 220) ?? "query_failed";
}

function firstRow<T extends Record<string, unknown>>(raw: unknown): T | null {
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const row = raw[0];
  return row && typeof row === "object" ? (row as T) : null;
}

function rowsOf<T extends Record<string, unknown>>(raw: unknown): T[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (item): item is T => item !== null && typeof item === "object",
  );
}

function computeGrade(overallScore: number): CompliancePostureGrade {
  if (overallScore >= 90) return "A";
  if (overallScore >= 75) return "B";
  if (overallScore >= 60) return "C";
  return "D";
}

function buildControlResult(
  meta: ControlMeta,
  input: {
    status: ComplianceControlStatus;
    scoreRatio: number;
    summary: string;
    metrics: Record<string, ComplianceMetricValue>;
    recommendations: string[];
    degradedReason?: string | null;
  },
): ComplianceControlResultDto {
  const ratio = clampRatio(input.scoreRatio);
  const score = Math.round((meta.weight * ratio) / 100);
  return {
    id: meta.id,
    category: meta.category,
    title: meta.title,
    status: input.status,
    weight: meta.weight,
    score,
    scoreRatio: ratio,
    summary: input.summary,
    metrics: input.metrics,
    recommendations: input.recommendations,
    dataSources: [...meta.dataSources],
    degradedReason: input.degradedReason ?? null,
  };
}

function buildDegradedControl(
  meta: ControlMeta,
  err: unknown,
): ComplianceControlResultDto {
  const reason = sanitizeErrorReason(err);
  return buildControlResult(meta, {
    status: "degraded",
    scoreRatio: 0,
    summary: `底层治理数据源查询异常，已 fail-open 降级处理，暂无法确认「${meta.title}」达标状态`,
    metrics: { degraded: true },
    recommendations: [
      `检查数据表 ${meta.dataSources.join(" / ")} 的连通性与迁移完整性后重新触发合规体检`,
    ],
    degradedReason: reason,
  });
}

function escMdCell(value: unknown, maxLen = 140): string {
  if (value === null || value === undefined) return "-";
  const safe =
    typeof value === "string"
      ? (redactEvidenceText(value, maxLen) ?? value)
      : String(value);
  const singleLine = safe.replace(/\r?\n/g, " ").replace(/\|/g, "\\|").trim();
  if (!singleLine) return "-";
  return singleLine.length > maxLen
    ? `${singleLine.slice(0, maxLen - 1)}…`
    : singleLine;
}

function formatMetricValue(value: ComplianceMetricValue): string {
  if (value === null) return "N/A";
  if (typeof value === "boolean") return value ? "是" : "否";
  return String(value);
}

/** 渲染一键可导出的企业治理合规就绪报告（Markdown）。 */
export function renderCompliancePostureMarkdown(
  report: Omit<CompliancePostureReportDto, "markdownReport" | "reportSha256">,
): string {
  const lines: string[] = [];

  lines.push("# 企业治理合规态势与审计就绪报告");
  lines.push("");
  lines.push("## 1. 总体合规态势摘要");
  lines.push("");
  lines.push("| 评估项 | 结果 |");
  lines.push("| --- | --- |");
  lines.push(`| 生成时间 (UTC) | \`${report.generatedAt}\` |`);
  lines.push(
    `| 综合合规总分 | **${report.overallScore} / ${report.summary.maxPossibleScore}** |`,
  );
  lines.push(`| 合规等级 | **${GRADE_LABELS[report.grade]}** |`);
  lines.push(
    `| 外部审计就绪判定 | ${report.auditReady ? "✅ 已就绪（满足总分 ≥ 80 且无未通过/降级项）" : "⚠️ 暂未就绪（存在未达标或降级项需先处置）"} |`,
  );
  lines.push(
    `| 控制点分布 | 共 ${report.summary.totalControls} 项：达标 ${report.summary.passCount} / 预警 ${report.summary.warnCount} / 未通过 ${report.summary.failCount} / 降级 ${report.summary.degradedCount} |`,
  );
  lines.push(
    `| 体检窗口参数 | 凭据临期 ≤ ${report.parameters.expiringWithinDays} 天 · 审批滞留 > ${report.parameters.staleApprovalHours} 小时 · MCP 探活 > ${report.parameters.mcpStaleProbeHours} 小时 |`,
  );
  lines.push("");

  lines.push("## 2. 优先风险与整改待办");
  lines.push("");
  if (report.summary.topRisks.length === 0) {
    lines.push("- ✅ 当前全部治理控制点均达标，未发现阻断性合规风险。");
  } else {
    for (const risk of report.summary.topRisks) {
      lines.push(`- ${escMdCell(risk, 240)}`);
    }
  }
  lines.push("");

  lines.push("## 3. 企业治理控制点全景评分矩阵");
  lines.push("");
  lines.push("| # | 控制域 | 控制项 | 状态 | 得分 / 权重 | 核查结论 |");
  lines.push("| ---: | --- | --- | --- | ---: | --- |");
  report.controls.forEach((ctrl, idx) => {
    lines.push(
      `| ${idx + 1} | ${CATEGORY_LABELS[ctrl.category]} | ${escMdCell(ctrl.title, 48)} | ${STATUS_LABELS[ctrl.status]} | ${ctrl.score} / ${ctrl.weight} (${ctrl.scoreRatio}%) | ${escMdCell(ctrl.summary, 140)} |`,
    );
  });
  lines.push("");

  lines.push("## 4. 分项核查证据与整改建议");
  lines.push("");
  report.controls.forEach((ctrl, idx) => {
    lines.push(
      `### 4.${idx + 1} ${ctrl.title}（${STATUS_LABELS[ctrl.status]} · ${ctrl.score}/${ctrl.weight}）`,
    );
    lines.push("");
    lines.push(`- **核查结论**：${escMdCell(ctrl.summary, 240)}`);
    lines.push(
      `- **只读数据源**：${ctrl.dataSources.map((s) => `\`${s}\``).join("、")}`,
    );
    if (ctrl.degradedReason) {
      lines.push(
        `- **降级原因（已脱敏）**：\`${escMdCell(ctrl.degradedReason, 220)}\``,
      );
    }
    const metricEntries = Object.entries(ctrl.metrics);
    if (metricEntries.length > 0) {
      const formatted = metricEntries
        .map(([k, v]) => `\`${k}=${formatMetricValue(v)}\``)
        .join(" · ");
      lines.push(`- **量化指标**：${formatted}`);
    }
    if (ctrl.recommendations.length > 0) {
      lines.push("- **整改建议**：");
      for (const rec of ctrl.recommendations) {
        lines.push(`  - ${escMdCell(rec, 240)}`);
      }
    }
    lines.push("");
  });

  lines.push("---");
  lines.push(
    "_注：本报告由平台参数化只读聚合引擎生成，全程不读取凭据密文与明文令牌，适用于安全内审与外部合规就绪自查。_",
  );
  lines.push("");

  return lines.join("\n");
}

/**
 * INNOV-18：企业治理合规态势一键体检与审计就绪报告服务（零迁移、纯只读聚合）。
 *
 * 10 项企业级治理控制点全部经由 `@InjectDataSource()` 参数化只读 SQL 执行，
 * 并通过 `Promise.allSettled` 实现 fail-open 容错隔离：单张底层表缺失或瞬时异常
 * 仅使对应控制点降级为 `degraded`，绝不中断整体体检与报告导出。
 */
@Injectable()
export class CompliancePostureService {
  private readonly logger = new Logger(CompliancePostureService.name);

  constructor(
    @InjectDataSource()
    private readonly dataSource: DataSource,
  ) {}

  /** 执行全平台 10 项企业治理控制点一键体检并生成审计就绪报告。 */
  async evaluatePosture(
    query: CompliancePostureQueryDto = {},
    now: Date = new Date(),
  ): Promise<CompliancePostureReportDto> {
    const parameters: CompliancePostureParametersDto = {
      expiringWithinDays: clampInt(
        query.expiringWithinDays,
        DEFAULT_EXPIRING_WITHIN_DAYS,
        1,
        90,
      ),
      staleApprovalHours: clampInt(
        query.staleApprovalHours,
        DEFAULT_STALE_APPROVAL_HOURS,
        1,
        720,
      ),
      mcpStaleProbeHours: clampInt(
        query.mcpStaleProbeHours,
        DEFAULT_MCP_STALE_PROBE_HOURS,
        1,
        720,
      ),
    };
    const includeMarkdown = query.includeMarkdown !== false;

    const evaluators: ReadonlyArray<{
      meta: ControlMeta;
      run: () => Promise<ComplianceControlResultDto>;
    }> = [
      {
        meta: CONTROL_METAS.sandbox_isolation_coverage,
        run: () => this.checkSandboxIsolationCoverage(),
      },
      {
        meta: CONTROL_METAS.outbound_guardrail_enabled,
        run: () => this.checkOutboundGuardrailEnabled(now),
      },
      {
        meta: CONTROL_METAS.credential_hygiene,
        run: () =>
          this.checkCredentialHygiene(now, parameters.expiringWithinDays),
      },
      {
        meta: CONTROL_METAS.mcp_probe_health,
        run: () => this.checkMcpProbeHealth(now, parameters.mcpStaleProbeHours),
      },
      {
        meta: CONTROL_METAS.budget_cap_and_alerts,
        run: () => this.checkBudgetCapAndAlerts(now),
      },
      {
        meta: CONTROL_METAS.approval_policy_coverage,
        run: () =>
          this.checkApprovalPolicyCoverage(now, parameters.staleApprovalHours),
      },
      {
        meta: CONTROL_METAS.kill_switch_readiness,
        run: () => this.checkKillSwitchReadiness(),
      },
      {
        meta: CONTROL_METAS.high_risk_tool_boundary_guard,
        run: () => this.checkHighRiskToolBoundaryGuard(),
      },
      {
        meta: CONTROL_METAS.data_retention_governance,
        run: () => this.checkDataRetentionGovernance(),
      },
      {
        meta: CONTROL_METAS.audit_chain_and_evidence_readiness,
        run: () => this.checkAuditChainAndEvidenceReadiness(now),
      },
    ];

    const settled = await Promise.allSettled(evaluators.map((e) => e.run()));
    const controls: ComplianceControlResultDto[] = settled.map((item, idx) => {
      const meta = evaluators[idx].meta;
      if (item.status === "fulfilled") {
        return item.value;
      }
      const degraded = buildDegradedControl(meta, item.reason);
      this.logger.warn(
        `[compliance-posture] control=${meta.id} degraded (fail-open): ${degraded.degradedReason}`,
      );
      return degraded;
    });

    const maxPossibleScore = controls.reduce((acc, c) => acc + c.weight, 0);
    const earnedScore = controls.reduce((acc, c) => acc + c.score, 0);
    const overallScore =
      maxPossibleScore > 0
        ? Math.min(
            100,
            Math.max(0, Math.round((earnedScore * 100) / maxPossibleScore)),
          )
        : 0;
    const grade = computeGrade(overallScore);

    let passCount = 0;
    let warnCount = 0;
    let failCount = 0;
    let degradedCount = 0;
    for (const ctrl of controls) {
      if (ctrl.status === "pass") passCount += 1;
      else if (ctrl.status === "warn") warnCount += 1;
      else if (ctrl.status === "fail") failCount += 1;
      else degradedCount += 1;
    }

    const riskPriority: Record<ComplianceControlStatus, number> = {
      fail: 0,
      degraded: 1,
      warn: 2,
      pass: 3,
    };
    const topRisks = controls
      .filter((c) => c.status !== "pass")
      .sort(
        (a, b) =>
          riskPriority[a.status] - riskPriority[b.status] ||
          b.weight - a.weight,
      )
      .slice(0, 6)
      .map((c) => `[${c.status.toUpperCase()}] ${c.title}：${c.summary}`);

    const auditReady =
      overallScore >= 80 && failCount === 0 && degradedCount === 0;

    const baseReport: Omit<
      CompliancePostureReportDto,
      "markdownReport" | "reportSha256"
    > = {
      generatedAt: now.toISOString(),
      overallScore,
      grade,
      auditReady,
      summary: {
        totalControls: controls.length,
        passCount,
        warnCount,
        failCount,
        degradedCount,
        maxPossibleScore,
        earnedScore,
        topRisks,
      },
      parameters,
      controls,
    };

    if (!includeMarkdown) {
      return {
        ...baseReport,
        markdownReport: null,
        reportSha256: null,
      };
    }

    const markdownReport = renderCompliancePostureMarkdown(baseReport);
    const reportSha256 = createHash("sha256")
      .update(markdownReport, "utf8")
      .digest("hex");

    return {
      ...baseReport,
      markdownReport,
      reportSha256,
    };
  }

  /** 生成用于附件下载的 Markdown 合规就绪报告。 */
  async exportMarkdownReport(
    query: CompliancePostureQueryDto = {},
    now: Date = new Date(),
  ): Promise<CompliancePostureMarkdownExport> {
    const report = await this.evaluatePosture(
      { ...query, includeMarkdown: true },
      now,
    );
    const content = report.markdownReport ?? "";
    const sha256 =
      report.reportSha256 ??
      createHash("sha256").update(content, "utf8").digest("hex");
    const stamp = now
      .toISOString()
      .replace(/[-:]/g, "")
      .replace(/\.\d+Z$/, "Z");
    return {
      filename: `compliance-posture-${stamp}.md`,
      contentType: "text/markdown; charset=utf-8",
      content,
      sha256,
      overallScore: report.overallScore,
      grade: report.grade,
      auditReady: report.auditReady,
    };
  }

  // ── 1. 沙箱隔离策略覆盖 ────────────────────────────────────────────────────

  private async checkSandboxIsolationCoverage(): Promise<ComplianceControlResultDto> {
    const meta = CONTROL_METAS.sandbox_isolation_coverage;
    const [policyRes, empRes, projRes] = await Promise.allSettled([
      this.dataSource.query(
        `SELECT
           COUNT(*)::int AS "totalPolicies",
           COUNT(*) FILTER (WHERE "enabled" = true)::int AS "enabledPolicies",
           COUNT(*) FILTER (WHERE "enabled" = true AND "scope_type" = 'global' AND "mode" <> 'disabled')::int AS "globalActivePolicies",
           COUNT(*) FILTER (WHERE "enabled" = true AND "scope_type" = 'global' AND "mode" IN ('strict_confined', 'workspace_only'))::int AS "globalStrictPolicies",
           COUNT(*) FILTER (WHERE "enabled" = true AND "fail_closed_when_unavailable" = true)::int AS "failClosedPolicies",
           COUNT(*) FILTER (WHERE "enabled" = true AND "mode" = 'disabled')::int AS "disabledModePolicies",
           COUNT(*) FILTER (WHERE "enabled" = true AND "network_mode" = 'unrestricted')::int AS "unrestrictedNetPolicies",
           COUNT(DISTINCT "scope_id") FILTER (WHERE "enabled" = true AND "scope_type" = 'project' AND "mode" <> 'disabled' AND "scope_id" IS NOT NULL)::int AS "coveredProjects",
           COUNT(DISTINCT "scope_id") FILTER (WHERE "enabled" = true AND "scope_type" = 'employee' AND "mode" <> 'disabled' AND "scope_id" IS NOT NULL)::int AS "coveredEmployees"
         FROM "sandbox_policies"`,
      ),
      this.dataSource.query(
        `SELECT COUNT(*)::int AS "publishedEmployees"
           FROM "employee"
          WHERE "status" = $1`,
        ["published"],
      ),
      this.dataSource.query(
        `SELECT COUNT(*)::int AS "totalProjects" FROM "projects"`,
      ),
    ]);

    if (policyRes.status === "rejected") {
      throw policyRes.reason;
    }

    const row = firstRow(policyRes.value);
    const totalPolicies = asInt(row?.totalPolicies);
    const enabledPolicies = asInt(row?.enabledPolicies);
    const globalActivePolicies = asInt(row?.globalActivePolicies);
    const globalStrictPolicies = asInt(row?.globalStrictPolicies);
    const failClosedPolicies = asInt(row?.failClosedPolicies);
    const disabledModePolicies = asInt(row?.disabledModePolicies);
    const unrestrictedNetPolicies = asInt(row?.unrestrictedNetPolicies);
    const coveredProjects = asInt(row?.coveredProjects);
    const coveredEmployees = asInt(row?.coveredEmployees);

    const publishedEmployees =
      empRes.status === "fulfilled"
        ? asInt(firstRow(empRes.value)?.publishedEmployees)
        : 0;
    const totalProjects =
      projRes.status === "fulfilled"
        ? asInt(firstRow(projRes.value)?.totalProjects)
        : 0;

    const activeEnforcingPolicies = Math.max(
      0,
      enabledPolicies - disabledModePolicies,
    );
    const hasGlobalBaseline = globalActivePolicies > 0;
    const effectiveCoveragePct = hasGlobalBaseline
      ? 100
      : Math.round(
          100 *
            Math.max(
              totalProjects > 0
                ? Math.min(1, coveredProjects / totalProjects)
                : 0,
              publishedEmployees > 0
                ? Math.min(1, coveredEmployees / publishedEmployees)
                : 0,
              activeEnforcingPolicies > 0 &&
                totalProjects === 0 &&
                publishedEmployees === 0
                ? 1
                : 0,
            ),
        );

    const metrics: Record<string, ComplianceMetricValue> = {
      totalPolicies,
      enabledPolicies,
      globalActivePolicies,
      globalStrictPolicies,
      failClosedPolicies,
      disabledModePolicies,
      unrestrictedNetPolicies,
      coveredProjects,
      totalProjects,
      coveredEmployees,
      publishedEmployees,
      effectiveCoveragePct,
    };

    if (activeEnforcingPolicies === 0) {
      return buildControlResult(meta, {
        status: "fail",
        scoreRatio: 0,
        summary: `未启用有效沙箱隔离策略（共 ${totalPolicies} 条策略，有效拦截 0 条）`,
        metrics,
        recommendations: [
          "立即创建并启用全局（global）沙箱策略，建议设置 mode=workspace_only 或 strict_confined 且 fail_closed_when_unavailable=true",
        ],
      });
    }

    let ratio = hasGlobalBaseline ? 70 : Math.round(0.6 * effectiveCoveragePct);
    if (
      failClosedPolicies >= activeEnforcingPolicies &&
      failClosedPolicies > 0
    ) {
      ratio += 15;
    } else if (failClosedPolicies > 0) {
      ratio += 8;
    }
    if (globalStrictPolicies > 0) {
      ratio += 15;
    } else if (hasGlobalBaseline) {
      ratio += 8;
    }
    if (disabledModePolicies > 0) ratio -= 20;
    if (unrestrictedNetPolicies > 0) ratio -= 10;
    ratio = clampRatio(ratio);

    const recommendations: string[] = [];
    if (!hasGlobalBaseline) {
      recommendations.push(
        "补充全局（global）默认沙箱基线策略，消除新项目/新数字员工未显式绑定策略时的隔离盲区",
      );
    }
    if (failClosedPolicies < activeEnforcingPolicies) {
      recommendations.push(
        "对全部启用的沙箱策略开启 fail_closed_when_unavailable=true，防止沙箱不可用时静默裸跑",
      );
    }
    if (disabledModePolicies > 0) {
      recommendations.push(
        `停用或收敛 ${disabledModePolicies} 条 mode=disabled 的豁免沙箱策略，避免形成安全绕过面`,
      );
    }
    if (unrestrictedNetPolicies > 0) {
      recommendations.push(
        `将 ${unrestrictedNetPolicies} 条 network_mode=unrestricted 策略收敛为 none 或 allowlist 白名单`,
      );
    }

    let status: ComplianceControlStatus = "pass";
    if (ratio < 50) status = "fail";
    else if (ratio < 85 || disabledModePolicies > 0) status = "warn";

    const summary =
      status === "pass"
        ? `已启用 ${activeEnforcingPolicies} 条有效沙箱策略（覆盖率 ${effectiveCoveragePct}%，fail-closed ${failClosedPolicies} 条）`
        : `已启用 ${activeEnforcingPolicies} 条沙箱策略（覆盖率 ${effectiveCoveragePct}%），但存在未收口配置（disabled=${disabledModePolicies}、unrestricted网络=${unrestrictedNetPolicies}）`;

    return buildControlResult(meta, {
      status,
      scoreRatio: ratio,
      summary,
      metrics,
      recommendations,
    });
  }

  // ── 2. 出站护栏与内容安全启用 ──────────────────────────────────────────────

  private async checkOutboundGuardrailEnabled(
    now: Date,
  ): Promise<ComplianceControlResultDto> {
    const meta = CONTROL_METAS.outbound_guardrail_enabled;
    const thirtyDaysAgo = new Date(now.getTime() - 30 * DAY_MS);

    const [policyRes, cfgRes, hitsRes] = await Promise.allSettled([
      this.dataSource.query(
        `SELECT
           COUNT(*)::int AS "totalPolicies",
           COUNT(*) FILTER (WHERE "enabled" = true)::int AS "enabledPolicies",
           COUNT(*) FILTER (WHERE "enabled" = true AND "direction" IN ('output', 'both'))::int AS "outboundEnabledPolicies",
           COUNT(*) FILTER (WHERE "enabled" = true AND "direction" IN ('output', 'both') AND "action" IN ('block', 'redact'))::int AS "enforcingOutboundPolicies",
           COUNT(*) FILTER (WHERE "enabled" = true AND "direction" IN ('input', 'both'))::int AS "inboundEnabledPolicies",
           COUNT(*) FILTER (WHERE "builtin" = true AND "enabled" = true)::int AS "builtinEnabledPolicies"
         FROM "guardrail_policies"`,
      ),
      this.dataSource.query(
        `SELECT "value" FROM "system_configs" WHERE "key" = $1 LIMIT 1`,
        [OUTBOUND_FAIL_OPEN_KEY],
      ),
      this.dataSource.query(
        `SELECT
           COUNT(*)::int AS "hits30d",
           COUNT(*) FILTER (WHERE "direction" = 'output')::int AS "outboundHits30d",
           COUNT(*) FILTER (WHERE "action" = 'block')::int AS "blockedHits30d"
         FROM "guardrail_hits"
        WHERE "createdAt" >= $1`,
        [thirtyDaysAgo],
      ),
    ]);

    if (policyRes.status === "rejected") {
      throw policyRes.reason;
    }

    const pRow = firstRow(policyRes.value);
    const totalPolicies = asInt(pRow?.totalPolicies);
    const enabledPolicies = asInt(pRow?.enabledPolicies);
    const outboundEnabledPolicies = asInt(pRow?.outboundEnabledPolicies);
    const enforcingOutboundPolicies = asInt(pRow?.enforcingOutboundPolicies);
    const inboundEnabledPolicies = asInt(pRow?.inboundEnabledPolicies);
    const builtinEnabledPolicies = asInt(pRow?.builtinEnabledPolicies);

    const failOpenRaw =
      cfgRes.status === "fulfilled" ? firstRow(cfgRes.value)?.value : undefined;
    const outboundFailOpen = parseFlexibleBool(failOpenRaw) ?? true;

    const hRow =
      hitsRes.status === "fulfilled" ? firstRow(hitsRes.value) : null;
    const hits30d = asInt(hRow?.hits30d);
    const outboundHits30d = asInt(hRow?.outboundHits30d);
    const blockedHits30d = asInt(hRow?.blockedHits30d);

    const metrics: Record<string, ComplianceMetricValue> = {
      totalPolicies,
      enabledPolicies,
      outboundEnabledPolicies,
      enforcingOutboundPolicies,
      inboundEnabledPolicies,
      builtinEnabledPolicies,
      outboundFailOpen,
      hits30d,
      outboundHits30d,
      blockedHits30d,
    };

    if (outboundEnabledPolicies === 0) {
      return buildControlResult(meta, {
        status: "fail",
        scoreRatio: 0,
        summary: `未启用任何出站内容安全护栏（已启用策略 ${enabledPolicies} 条，出站方向 0 条）`,
        metrics,
        recommendations: [
          "至少启用 1 条作用于 output 或 both 方向的 block/redact 内容护栏策略，覆盖 PII 与密钥外泄拦截",
        ],
      });
    }

    if (enforcingOutboundPolicies === 0) {
      return buildControlResult(meta, {
        status: "warn",
        scoreRatio: 55,
        summary: `已启用 ${outboundEnabledPolicies} 条出站护栏但全部为 flag 观察模式，缺乏主动阻断/脱敏拦截`,
        metrics,
        recommendations: [
          "将核心密钥/PII 出站护栏动作由 flag 升级为 block 或 redact，确保敏感数据不外泄",
        ],
      });
    }

    const recommendations: string[] = [];
    let ratio = 75;
    if (inboundEnabledPolicies > 0) {
      ratio += 15;
    } else {
      recommendations.push(
        "建议同步启用 input 或 both 方向入站护栏策略，形成输入/输出双向内容安全闭环",
      );
    }
    if (!outboundFailOpen) {
      ratio += 10;
    } else {
      recommendations.push(
        `高敏合规环境建议将系统配置 ${OUTBOUND_FAIL_OPEN_KEY} 设为 false，保证护栏异常时 fail-closed 阻断`,
      );
    }
    ratio = clampRatio(ratio);

    const status: ComplianceControlStatus =
      inboundEnabledPolicies > 0 ? "pass" : "warn";
    const summary = `已启用 ${enforcingOutboundPolicies} 条强拦截/脱敏出站护栏（入站 ${inboundEnabledPolicies} 条，近 30 天拦截命中 ${outboundHits30d} 次）`;

    return buildControlResult(meta, {
      status,
      scoreRatio: ratio,
      summary,
      metrics,
      recommendations,
    });
  }

  // ── 3. 临期/失效凭据清零 ───────────────────────────────────────────────────

  private async checkCredentialHygiene(
    now: Date,
    expiringWithinDays: number,
  ): Promise<ComplianceControlResultDto> {
    const meta = CONTROL_METAS.credential_hygiene;
    const nowDate = now;
    const cutoffDate = new Date(now.getTime() + expiringWithinDays * DAY_MS);

    const [credRes, keyRes] = await Promise.allSettled([
      this.dataSource.query(
        `SELECT
           COUNT(*) FILTER (WHERE "revokedAt" IS NULL)::int AS "activeCredentials",
           COUNT(*) FILTER (WHERE "revokedAt" IS NULL AND "expiresAt" IS NOT NULL AND "expiresAt" <= $1)::int AS "expiredCredentials",
           COUNT(*) FILTER (WHERE "revokedAt" IS NULL AND "expiresAt" IS NOT NULL AND "expiresAt" > $1 AND "expiresAt" <= $2)::int AS "expiringCredentials",
           COUNT(*) FILTER (WHERE "revokedAt" IS NULL AND "refreshState" = 'failed')::int AS "refreshFailedCredentials"
         FROM "user_credentials"`,
        [nowDate, cutoffDate],
      ),
      this.dataSource.query(
        `SELECT
           COUNT(*) FILTER (WHERE "revokedAt" IS NULL)::int AS "activeApiKeys",
           COUNT(*) FILTER (WHERE "revokedAt" IS NULL AND "expiresAt" IS NOT NULL AND "expiresAt" <= $1)::int AS "expiredApiKeys",
           COUNT(*) FILTER (WHERE "revokedAt" IS NULL AND "expiresAt" IS NOT NULL AND "expiresAt" > $1 AND "expiresAt" <= $2)::int AS "expiringApiKeys"
         FROM "api_keys"`,
        [nowDate, cutoffDate],
      ),
    ]);

    if (credRes.status === "rejected" && keyRes.status === "rejected") {
      throw credRes.reason;
    }
    if (credRes.status === "rejected") {
      throw credRes.reason;
    }

    const cRow = firstRow(credRes.value);
    const activeCredentials = asInt(cRow?.activeCredentials);
    const expiredCredentials = asInt(cRow?.expiredCredentials);
    const expiringCredentials = asInt(cRow?.expiringCredentials);
    const refreshFailedCredentials = asInt(cRow?.refreshFailedCredentials);

    const kRow = keyRes.status === "fulfilled" ? firstRow(keyRes.value) : null;
    const activeApiKeys = asInt(kRow?.activeApiKeys);
    const expiredApiKeys = asInt(kRow?.expiredApiKeys);
    const expiringApiKeys = asInt(kRow?.expiringApiKeys);

    const staleCount =
      expiredCredentials + refreshFailedCredentials + expiredApiKeys;
    const expiringCount = expiringCredentials + expiringApiKeys;

    const metrics: Record<string, ComplianceMetricValue> = {
      activeCredentials,
      expiredCredentials,
      expiringCredentials,
      refreshFailedCredentials,
      activeApiKeys,
      expiredApiKeys,
      expiringApiKeys,
      expiringWithinDays,
    };

    if (staleCount === 0 && expiringCount === 0) {
      return buildControlResult(meta, {
        status: "pass",
        scoreRatio: 100,
        summary: `在用凭据 ${activeCredentials} 份、API Key ${activeApiKeys} 把均处于健康有效期内，失效/临期项已清零`,
        metrics,
        recommendations: [],
      });
    }

    const recommendations: string[] = [];
    if (refreshFailedCredentials > 0) {
      recommendations.push(
        `立即轮换或撤销 ${refreshFailedCredentials} 份 OAuth/刷新失败（refreshState=failed）的用户凭据`,
      );
    }
    if (expiredCredentials > 0 || expiredApiKeys > 0) {
      recommendations.push(
        `清理并撤销 ${expiredCredentials} 份已过期用户凭据与 ${expiredApiKeys} 把已过期 API Key`,
      );
    }
    if (expiringCount > 0) {
      recommendations.push(
        `提前安排轮换未来 ${expiringWithinDays} 天内到期的 ${expiringCount} 项临期凭据/API Key`,
      );
    }

    if (staleCount === 0) {
      const ratio = clampRatio(90 - expiringCount * 8);
      return buildControlResult(meta, {
        status: "warn",
        scoreRatio: Math.max(60, ratio),
        summary: `无已失效凭据，但存在 ${expiringCount} 项凭据/API Key 将在 ${expiringWithinDays} 天内到期`,
        metrics,
        recommendations,
      });
    }

    const isCritical = refreshFailedCredentials > 0 || staleCount >= 2;
    const ratio = clampRatio(
      (isCritical ? 45 : 60) - staleCount * 12 - expiringCount * 4,
    );

    return buildControlResult(meta, {
      status: isCritical ? "fail" : "warn",
      scoreRatio: ratio,
      summary: `存在未清理失效凭据 ${staleCount} 项（已过期凭据=${expiredCredentials}、刷新失败=${refreshFailedCredentials}、已过期Key=${expiredApiKeys}）及临期 ${expiringCount} 项`,
      metrics,
      recommendations,
    });
  }

  // ── 4. MCP 外部服务探活健康 ────────────────────────────────────────────────

  private async checkMcpProbeHealth(
    now: Date,
    mcpStaleProbeHours: number,
  ): Promise<ComplianceControlResultDto> {
    const meta = CONTROL_METAS.mcp_probe_health;
    const probeCutoffIso = new Date(
      now.getTime() - mcpStaleProbeHours * HOUR_MS,
    ).toISOString();

    const rows = await this.dataSource.query(
      `SELECT
         COUNT(*)::int AS "totalServers",
         COUNT(*) FILTER (WHERE "enabled" = true)::int AS "enabledServers",
         COUNT(*) FILTER (WHERE "enabled" = true AND "status" = 'connected')::int AS "connectedServers",
         COUNT(*) FILTER (WHERE "enabled" = true AND "status" = 'error')::int AS "errorServers",
         COUNT(*) FILTER (WHERE "enabled" = true AND "status" = 'disconnected')::int AS "disconnectedServers",
         COUNT(*) FILTER (WHERE "enabled" = true AND "authRequired" = true)::int AS "authRequiredServers",
         COUNT(*) FILTER (WHERE "enabled" = true AND ("lastProbeAt" IS NULL OR "lastProbeAt" < $1))::int AS "staleProbeServers",
         COUNT(*) FILTER (WHERE "enabled" = true AND COALESCE(("lastDriftSummary"->>'hasDrift') = 'true', false))::int AS "driftedServers",
         COUNT(*) FILTER (WHERE "enabled" = true AND "allowPrivateNetwork" = true)::int AS "privateNetworkServers"
       FROM "mcp_client_servers"`,
      [probeCutoffIso],
    );

    const row = firstRow(rows);
    const totalServers = asInt(row?.totalServers);
    const enabledServers = asInt(row?.enabledServers);
    const connectedServers = asInt(row?.connectedServers);
    const errorServers = asInt(row?.errorServers);
    const disconnectedServers = asInt(row?.disconnectedServers);
    const authRequiredServers = asInt(row?.authRequiredServers);
    const staleProbeServers = asInt(row?.staleProbeServers);
    const driftedServers = asInt(row?.driftedServers);
    const privateNetworkServers = asInt(row?.privateNetworkServers);

    const metrics: Record<string, ComplianceMetricValue> = {
      totalServers,
      enabledServers,
      connectedServers,
      errorServers,
      disconnectedServers,
      authRequiredServers,
      staleProbeServers,
      driftedServers,
      privateNetworkServers,
      mcpStaleProbeHours,
    };

    if (enabledServers === 0) {
      return buildControlResult(meta, {
        status: "pass",
        scoreRatio: 100,
        summary: `当前无已启用的外部 MCP 服务器（登记总数 ${totalServers}），外部 MCP 探活面健康`,
        metrics,
        recommendations: [],
      });
    }

    let ratio = Math.round((connectedServers / enabledServers) * 100);
    ratio -= authRequiredServers * 15;
    ratio -= driftedServers * 10;
    ratio -= staleProbeServers * 10;
    ratio = clampRatio(ratio);

    const recommendations: string[] = [];
    if (errorServers > 0 || disconnectedServers > 0) {
      recommendations.push(
        `排查并恢复 ${errorServers} 台异常（error）及 ${disconnectedServers} 台断开（disconnected）的外部 MCP 服务器`,
      );
    }
    if (authRequiredServers > 0) {
      recommendations.push(
        `为 ${authRequiredServers} 台标记 authRequired=true 的 MCP 服务器重新完成 OAuth/凭据授权`,
      );
    }
    if (staleProbeServers > 0) {
      recommendations.push(
        `对 ${staleProbeServers} 台超过 ${mcpStaleProbeHours} 小时未探活的 MCP 服务器触发健康探测与工具清单校验`,
      );
    }
    if (driftedServers > 0) {
      recommendations.push(
        `复核 ${driftedServers} 台存在工具清单漂移（hasDrift=true）的 MCP 服务器并确认风险范围`,
      );
    }

    let status: ComplianceControlStatus = "pass";
    if (
      authRequiredServers > 0 ||
      ratio < 55 ||
      errorServers >= Math.ceil(enabledServers / 2)
    ) {
      status = "fail";
    } else if (
      errorServers > 0 ||
      disconnectedServers > 0 ||
      staleProbeServers > 0 ||
      driftedServers > 0
    ) {
      status = "warn";
    }

    const summary =
      status === "pass"
        ? `已启用 ${enabledServers} 台 MCP 服务器全部在线健康且探活新鲜无漂移`
        : `已启用 ${enabledServers} 台 MCP 服务器中在线 ${connectedServers} 台（error=${errorServers}、鉴权失效=${authRequiredServers}、探活陈旧=${staleProbeServers}、漂移=${driftedServers}）`;

    return buildControlResult(meta, {
      status,
      scoreRatio: ratio,
      summary,
      metrics,
      recommendations,
    });
  }

  // ── 5. 预算帽与燃尽告警配置 ────────────────────────────────────────────────

  private async checkBudgetCapAndAlerts(
    now: Date,
  ): Promise<ComplianceControlResultDto> {
    const meta = CONTROL_METAS.budget_cap_and_alerts;
    const nowIso = now.toISOString();

    const [alertRes, keyCapRes, allocRes] = await Promise.allSettled([
      this.dataSource.query(
        `SELECT
           COUNT(*)::int AS "totalAlertRules",
           COUNT(*) FILTER (WHERE "enabled" = true)::int AS "enabledAlertRules",
           COUNT(*) FILTER (WHERE "enabled" = true AND "scope" = 'global')::int AS "globalAlertRules"
         FROM "budget_alert_rules"`,
      ),
      this.dataSource.query(
        `SELECT
           COUNT(*) FILTER (WHERE k."revokedAt" IS NULL AND (k."expiresAt" IS NULL OR k."expiresAt" > $1))::int AS "activeApiKeys",
           COUNT(*) FILTER (
             WHERE k."revokedAt" IS NULL
               AND (k."expiresAt" IS NULL OR k."expiresAt" > $1)
               AND p."enabled" = true
               AND p."spendCapPeriod" IS NOT NULL
               AND p."spendCapMicroUsd" IS NOT NULL
               AND p."spendCapMicroUsd" > 0
           )::int AS "cappedApiKeys"
         FROM "api_keys" k
         LEFT JOIN "llm_gateway_key_policies" p ON p."apiKeyId" = k."id"`,
        [nowIso],
      ),
      this.dataSource.query(
        `SELECT
           COUNT(*) FILTER (WHERE "amount_ru" > 0 AND "period" @> $1::timestamptz)::int AS "activeAllocations"
         FROM "budget_allocation"`,
        [nowIso],
      ),
    ]);

    if (alertRes.status === "rejected") {
      throw alertRes.reason;
    }

    const aRow = firstRow(alertRes.value);
    const totalAlertRules = asInt(aRow?.totalAlertRules);
    const enabledAlertRules = asInt(aRow?.enabledAlertRules);
    const globalAlertRules = asInt(aRow?.globalAlertRules);

    const kRow =
      keyCapRes.status === "fulfilled" ? firstRow(keyCapRes.value) : null;
    const activeApiKeys = asInt(kRow?.activeApiKeys);
    const cappedApiKeys = asInt(kRow?.cappedApiKeys);

    const alRow =
      allocRes.status === "fulfilled" ? firstRow(allocRes.value) : null;
    const activeAllocations = asInt(alRow?.activeAllocations);

    const keyCapCoveragePct =
      activeApiKeys > 0
        ? Math.round((cappedApiKeys / activeApiKeys) * 100)
        : 100;

    let capsPoints = 0;
    if (activeApiKeys > 0) {
      capsPoints =
        Math.round((cappedApiKeys / activeApiKeys) * 40) +
        (activeAllocations > 0 ? 10 : cappedApiKeys === activeApiKeys ? 10 : 0); // constant-time-exempt: API Key 数量计数比较，非凭据值
    } else {
      capsPoints = activeAllocations > 0 ? 50 : 35;
    }

    const alertsPoints =
      globalAlertRules > 0 ? 50 : enabledAlertRules > 0 ? 35 : 0;
    const ratio = clampRatio(capsPoints + alertsPoints);

    const recommendations: string[] = [];
    if (enabledAlertRules === 0) {
      recommendations.push(
        "配置并启用至少 1 条 global 级预算燃尽率预警规则（budget_alert_rules），防止模型费用静默超支",
      );
    } else if (globalAlertRules === 0) {
      recommendations.push(
        "补充 global 作用域兜底预算预警规则，避免未单独纳管的预算池漏报",
      );
    }
    if (activeApiKeys > 0 && cappedApiKeys < activeApiKeys) {
      recommendations.push(
        `为其余 ${activeApiKeys - cappedApiKeys} 把有效 API Key 在 llm_gateway_key_policies 中配置 spendCapPeriod 与 spendCapMicroUsd 消费上限`,
      );
    }
    if (activeApiKeys === 0 && activeAllocations === 0) {
      recommendations.push(
        "为关键项目或数字员工建立当期预算配额（budget_allocation），实现事前成本约束",
      );
    }

    let status: ComplianceControlStatus = "pass";
    if (
      ratio < 45 ||
      (enabledAlertRules === 0 &&
        cappedApiKeys === 0 &&
        activeAllocations === 0)
    ) {
      status = "fail";
    } else if (ratio < 80 || enabledAlertRules === 0) {
      status = "warn";
    }

    const metrics: Record<string, ComplianceMetricValue> = {
      totalAlertRules,
      enabledAlertRules,
      globalAlertRules,
      activeApiKeys,
      cappedApiKeys,
      keyCapCoveragePct,
      activeAllocations,
    };

    const summary =
      status === "pass"
        ? `已启用 ${enabledAlertRules} 条预算告警规则（全局 ${globalAlertRules} 条），API Key 预算帽覆盖率 ${keyCapCoveragePct}%，在期配额 ${activeAllocations} 个`
        : `预算告警启用 ${enabledAlertRules} 条、API Key 预算帽覆盖 ${cappedApiKeys}/${activeApiKeys}（${keyCapCoveragePct}%）、在期配额 ${activeAllocations} 个，存在成本失控缺口`;

    return buildControlResult(meta, {
      status,
      scoreRatio: ratio,
      summary,
      metrics,
      recommendations,
    });
  }

  // ── 6. 审批策略与 SLA 催办覆盖 ─────────────────────────────────────────────

  private async checkApprovalPolicyCoverage(
    now: Date,
    staleApprovalHours: number,
  ): Promise<ComplianceControlResultDto> {
    const meta = CONTROL_METAS.approval_policy_coverage;
    const staleCutoffIso = new Date(
      now.getTime() - staleApprovalHours * HOUR_MS,
    ).toISOString();

    const [slaRes, empPolicyRes, pendingRes] = await Promise.allSettled([
      this.dataSource.query(
        `SELECT
           COUNT(*)::int AS "totalSlaRules",
           COUNT(*) FILTER (WHERE "enabled" = true)::int AS "enabledSlaRules",
           COUNT(*) FILTER (WHERE "enabled" = true AND "source" = 'all')::int AS "allSourceSlaRules"
         FROM "approval_sla_rules"`,
      ),
      this.dataSource.query(
        `SELECT
           COUNT(*)::int AS "publishedEmployees",
           COUNT(*) FILTER (
             WHERE v."approval_policy" IS NOT NULL
               AND jsonb_typeof(v."approval_policy") = 'object'
               AND v."approval_policy" <> '{}'::jsonb
           )::int AS "employeesWithApprovalPolicy"
         FROM "employee" e
         LEFT JOIN "employee_version" v ON v."id" = e."current_version_id"
        WHERE e."status" = $1`,
        ["published"],
      ),
      this.dataSource.query(
        `SELECT
           COUNT(*) FILTER (WHERE "status" = 'pending')::int AS "pendingApprovals",
           COUNT(*) FILTER (WHERE "status" = 'pending' AND "createdAt" < $1)::int AS "stalePendingApprovals"
         FROM "agent_approvals"`,
        [staleCutoffIso],
      ),
    ]);

    if (slaRes.status === "rejected") {
      throw slaRes.reason;
    }

    const sRow = firstRow(slaRes.value);
    const totalSlaRules = asInt(sRow?.totalSlaRules);
    const enabledSlaRules = asInt(sRow?.enabledSlaRules);
    const allSourceSlaRules = asInt(sRow?.allSourceSlaRules);

    const eRow =
      empPolicyRes.status === "fulfilled" ? firstRow(empPolicyRes.value) : null;
    const publishedEmployees = asInt(eRow?.publishedEmployees);
    const employeesWithApprovalPolicy = asInt(
      eRow?.employeesWithApprovalPolicy,
    );

    const pRow =
      pendingRes.status === "fulfilled" ? firstRow(pendingRes.value) : null;
    const pendingApprovals = asInt(pRow?.pendingApprovals);
    const stalePendingApprovals = asInt(pRow?.stalePendingApprovals);

    const employeeCoveragePct =
      publishedEmployees > 0
        ? Math.round((employeesWithApprovalPolicy / publishedEmployees) * 100)
        : 100;

    const slaPoints = allSourceSlaRules > 0 ? 45 : enabledSlaRules > 0 ? 30 : 0;
    const empPoints = Math.round((employeeCoveragePct * 35) / 100);
    const queuePoints =
      stalePendingApprovals === 0 ? 20 : stalePendingApprovals <= 3 ? 10 : 0;
    const ratio = clampRatio(slaPoints + empPoints + queuePoints);

    const recommendations: string[] = [];
    if (enabledSlaRules === 0) {
      recommendations.push(
        "在审批中心配置并启用至少 1 条 source=all 的审批 SLA 催办规则，防止高危审批单长期无人处置",
      );
    } else if (allSourceSlaRules === 0) {
      recommendations.push(
        "建议配置 source=all 的全局兜底审批 SLA 规则，覆盖全部审批来源",
      );
    }
    if (
      publishedEmployees > 0 &&
      employeesWithApprovalPolicy < publishedEmployees
    ) {
      recommendations.push(
        `为其余 ${publishedEmployees - employeesWithApprovalPolicy} 名已发布数字员工版本补充显式 approval_policy 审批策略`,
      );
    }
    if (stalePendingApprovals > 0) {
      recommendations.push(
        `及时清理或裁决 ${stalePendingApprovals} 条滞留超过 ${staleApprovalHours} 小时的 pending 审批单`,
      );
    }

    let status: ComplianceControlStatus = "pass";
    if (ratio < 45) status = "fail";
    else if (ratio < 80 || enabledSlaRules === 0 || stalePendingApprovals > 0) {
      status = "warn";
    }

    const metrics: Record<string, ComplianceMetricValue> = {
      totalSlaRules,
      enabledSlaRules,
      allSourceSlaRules,
      publishedEmployees,
      employeesWithApprovalPolicy,
      employeeCoveragePct,
      pendingApprovals,
      stalePendingApprovals,
      staleApprovalHours,
    };

    const summary =
      status === "pass"
        ? `已启用 ${enabledSlaRules} 条审批 SLA 规则，已发布数字员工审批策略覆盖率 ${employeeCoveragePct}%，无超时滞留审批单`
        : `审批 SLA 规则启用 ${enabledSlaRules} 条，数字员工策略覆盖 ${employeesWithApprovalPolicy}/${publishedEmployees}（${employeeCoveragePct}%），滞留待审 ${stalePendingApprovals} 条`;

    return buildControlResult(meta, {
      status,
      scoreRatio: ratio,
      summary,
      metrics,
      recommendations,
    });
  }

  // ── 7. Kill-Switch 紧急停机闸就绪 ──────────────────────────────────────────

  private async checkKillSwitchReadiness(): Promise<ComplianceControlResultDto> {
    const meta = CONTROL_METAS.kill_switch_readiness;
    const rows = await this.dataSource.query(
      `SELECT
         COUNT(*)::int AS "totalRows",
         COUNT(*) FILTER (WHERE "scope" = 'global')::int AS "globalRows",
         COUNT(*) FILTER (WHERE "scope" = 'global' AND "paused" = true)::int AS "globalPausedCount",
         COUNT(*) FILTER (WHERE "scope" = 'project' AND "paused" = true)::int AS "projectPausedCount",
         MAX("updatedAt") AS "lastUpdatedAt"
       FROM "runtime_kill_switches"`,
    );

    const row = firstRow(rows);
    const totalRows = asInt(row?.totalRows);
    const globalRows = asInt(row?.globalRows);
    const globalPausedCount = asInt(row?.globalPausedCount);
    const projectPausedCount = asInt(row?.projectPausedCount);
    const lastUpdatedAt = asNullableIso(row?.lastUpdatedAt);

    const metrics: Record<string, ComplianceMetricValue> = {
      ledgerReachable: true,
      totalRows,
      globalRows,
      globalPausedCount,
      projectPausedCount,
      lastUpdatedAt,
    };

    if (globalPausedCount > 0) {
      return buildControlResult(meta, {
        status: "warn",
        scoreRatio: 50,
        summary:
          "全局 Kill-Switch 当前处于全量停机熔断态，需核实应急事件/演练处置并在恢复后重新复检",
        metrics,
        recommendations: [
          "确认全局紧急停机闸开启原因；故障排除或演练结束后及时执行恢复操作以解除全量阻断",
        ],
      });
    }

    if (projectPausedCount > 0) {
      return buildControlResult(meta, {
        status: "warn",
        scoreRatio: 75,
        summary: `Kill-Switch 控制面就绪，但当前有 ${projectPausedCount} 个项目级停机闸处于暂停熔断态`,
        metrics,
        recommendations: [
          `核查 ${projectPausedCount} 个暂停中的项目级 Kill-Switch，确认是否仍需隔离并在处置完毕后解除`,
        ],
      });
    }

    return buildControlResult(meta, {
      status: "pass",
      scoreRatio: 100,
      summary:
        "Kill-Switch 紧急停机闸账本可达且无滞留熔断锁，支持秒级全局/项目级一键急停",
      metrics,
      recommendations: [],
    });
  }

  // ── 8. 高危工具边界守卫 ────────────────────────────────────────────────────

  private async checkHighRiskToolBoundaryGuard(): Promise<ComplianceControlResultDto> {
    const meta = CONTROL_METAS.high_risk_tool_boundary_guard;

    const [cfgRes, permRes] = await Promise.allSettled([
      this.dataSource.query(
        `SELECT "key", "value"
           FROM "system_configs"
          WHERE "key" = ANY($1::text[])`,
        [[...AGENT_POLICY_CONFIG_KEYS]],
      ),
      this.dataSource.query(
        `SELECT
           COUNT(*) FILTER (WHERE "enabled" = true)::int AS "enabledRules",
           COUNT(*) FILTER (WHERE "enabled" = true AND "behavior" = 'deny')::int AS "denyRules",
           COUNT(*) FILTER (WHERE "enabled" = true AND "behavior" = 'ask')::int AS "askRules",
           COUNT(*) FILTER (WHERE "enabled" = true AND "behavior" = 'allow')::int AS "allowRules",
           COUNT(*) FILTER (
             WHERE "enabled" = true
               AND "scopeType" = 'global'
               AND "behavior" = 'allow'
               AND TRIM("toolPattern") IN ('*', '**')
           )::int AS "globalWildcardAllowRules"
         FROM "agent_tool_permission_rules"`,
      ),
    ]);

    if (cfgRes.status === "rejected" && permRes.status === "rejected") {
      throw cfgRes.reason;
    }

    const configMap = new Map<string, string>();
    if (cfgRes.status === "fulfilled") {
      for (const r of rowsOf<{ key?: unknown; value?: unknown }>(
        cfgRes.value,
      )) {
        if (typeof r.key === "string" && typeof r.value === "string") {
          configMap.set(r.key, r.value);
        }
      }
    }

    // 与 AgentPolicySnapshotService 的 fail-closed 默认口径严格一致
    const allowDangerous =
      parseStrictBool(configMap.get("agent.policy.allowDangerous")) ?? false;
    const dangerousRequiresApproval =
      parseStrictBool(
        configMap.get("agent.policy.dangerousRequiresApproval"),
      ) ?? true;
    const executableSourceGate =
      parseStrictBool(configMap.get("agent.policy.executableSourceGate")) ??
      true;
    const writeRequiresApproval =
      parseStrictBool(configMap.get("agent.policy.writeRequiresApproval")) ??
      false;

    const pRow =
      permRes.status === "fulfilled" ? firstRow(permRes.value) : null;
    const enabledRules = asInt(pRow?.enabledRules);
    const denyRules = asInt(pRow?.denyRules);
    const askRules = asInt(pRow?.askRules);
    const allowRules = asInt(pRow?.allowRules);
    const globalWildcardAllowRules = asInt(pRow?.globalWildcardAllowRules);

    const metrics: Record<string, ComplianceMetricValue> = {
      allowDangerous,
      dangerousRequiresApproval,
      executableSourceGate,
      writeRequiresApproval,
      enabledRules,
      denyRules,
      askRules,
      allowRules,
      globalWildcardAllowRules,
    };

    const recommendations: string[] = [];
    const criticalViolations: string[] = [];

    if (allowDangerous && !dangerousRequiresApproval) {
      criticalViolations.push("已开启高危工具且关闭人工审批");
      recommendations.push(
        "立即开启 agent.policy.dangerousRequiresApproval=true 或关闭 agent.policy.allowDangerous=false",
      );
    }
    if (!executableSourceGate) {
      criticalViolations.push("自动化可执行代码源闸门已关闭");
      recommendations.push(
        "立即将 agent.policy.executableSourceGate 恢复为 true，防止自动化会话经参数注入代码源",
      );
    }
    if (globalWildcardAllowRules > 0) {
      criticalViolations.push(
        `存在 ${globalWildcardAllowRules} 条全局通配符（*）无条件放行规则`,
      );
      recommendations.push(
        "删除或禁用 scopeType=global 且 toolPattern=* 的 allow 规则，按最小权限逐工具授权",
      );
    }

    if (criticalViolations.length > 0) {
      const ratio =
        allowDangerous && !dangerousRequiresApproval
          ? 0
          : clampRatio(30 - (criticalViolations.length - 1) * 15);
      return buildControlResult(meta, {
        status: "fail",
        scoreRatio: ratio,
        summary: `高危工具边界存在严重失守风险：${criticalViolations.join("；")}`,
        metrics,
        recommendations,
      });
    }

    if (allowDangerous) {
      recommendations.push(
        "当前已开启 allowDangerous=true（受审批闸保护），建议生产环境按最小权限关闭或仅临时开启",
      );
      return buildControlResult(meta, {
        status: "warn",
        scoreRatio: 75,
        summary: `高危工具处于受审批放行态（dangerousRequiresApproval=true、代码源闸门开启、生效规则 ${enabledRules} 条）`,
        metrics,
        recommendations,
      });
    }

    const hasExplicitGuardRules =
      denyRules + askRules > 0 || writeRequiresApproval;
    const ratio = hasExplicitGuardRules ? 100 : 95;
    return buildControlResult(meta, {
      status: "pass",
      scoreRatio: ratio,
      summary: `高危工具默认关闭且代码源闸门生效，无全局通配放行规则（deny=${denyRules}、ask=${askRules}）`,
      metrics,
      recommendations: [],
    });
  }

  // ── 9. 数据保留策略与法律保全 ──────────────────────────────────────────────

  private async checkDataRetentionGovernance(): Promise<ComplianceControlResultDto> {
    const meta = CONTROL_METAS.data_retention_governance;

    const [retRes, holdRes] = await Promise.allSettled([
      this.dataSource.query(
        `SELECT
           COUNT(*)::int AS "totalPolicies",
           COUNT(*) FILTER (WHERE "enabled" = true)::int AS "enabledPolicies",
           COUNT(*) FILTER (WHERE "enabled" = true AND "retentionDays" >= $1)::int AS "compliantRetentionPolicies",
           COALESCE(MIN("retentionDays") FILTER (WHERE "enabled" = true), 0)::int AS "minRetentionDays"
         FROM "retention_policies"`,
        [MIN_COMPLIANT_RETENTION_DAYS],
      ),
      this.dataSource.query(
        `SELECT COUNT(*) FILTER (WHERE "status" = 'active')::int AS "activeLegalHolds"
           FROM "legal_holds"`,
      ),
    ]);

    if (retRes.status === "rejected") {
      throw retRes.reason;
    }

    const rRow = firstRow(retRes.value);
    const totalPolicies = asInt(rRow?.totalPolicies);
    const enabledPolicies = asInt(rRow?.enabledPolicies);
    const compliantRetentionPolicies = asInt(rRow?.compliantRetentionPolicies);
    const minRetentionDays = asInt(rRow?.minRetentionDays);
    const activeLegalHolds =
      holdRes.status === "fulfilled"
        ? asInt(firstRow(holdRes.value)?.activeLegalHolds)
        : 0;

    const metrics: Record<string, ComplianceMetricValue> = {
      totalPolicies,
      enabledPolicies,
      compliantRetentionPolicies,
      minRetentionDays,
      activeLegalHolds,
    };

    if (enabledPolicies === 0) {
      return buildControlResult(meta, {
        status: "fail",
        scoreRatio: 0,
        summary: `未启用任何数据保留期策略（总策略 ${totalPolicies} 条，生效 0 条）`,
        metrics,
        recommendations: [
          `为核心审计日志、会话与交付物配置保留期 ≥ ${MIN_COMPLIANT_RETENTION_DAYS} 天的数据保留策略`,
        ],
      });
    }

    const recommendations: string[] = [];
    if (compliantRetentionPolicies < enabledPolicies) {
      recommendations.push(
        `存在保留期不足 ${MIN_COMPLIANT_RETENTION_DAYS} 天的数据保留策略（最短 ${minRetentionDays} 天），建议延长以满足合规追溯周期`,
      );
    }
    if (enabledPolicies < 2) {
      recommendations.push(
        "建议为核心数据类（会话、审计日志、证据归档等）补齐分级数据保留策略",
      );
    }

    let ratio = 100;
    let status: ComplianceControlStatus = "pass";
    if (compliantRetentionPolicies < enabledPolicies) {
      ratio = 60;
      status = "warn";
    } else if (enabledPolicies === 1) {
      ratio = 75;
      status = "warn";
    } else if (enabledPolicies === 2) {
      ratio = 90;
      status = "pass";
    }

    const summary =
      status === "pass"
        ? `已启用 ${enabledPolicies} 条合规数据保留策略（最短保留 ${minRetentionDays} 天，在生效法律保全 ${activeLegalHolds} 项）`
        : `已启用 ${enabledPolicies} 条数据保留策略（最短 ${minRetentionDays} 天，满足 ≥${MIN_COMPLIANT_RETENTION_DAYS} 天共 ${compliantRetentionPolicies} 条）`;

    return buildControlResult(meta, {
      status,
      scoreRatio: ratio,
      summary,
      metrics,
      recommendations,
    });
  }

  // ── 10. 防篡改审计链与证据归档就绪 ─────────────────────────────────────────

  private async checkAuditChainAndEvidenceReadiness(
    now: Date,
  ): Promise<ComplianceControlResultDto> {
    const meta = CONTROL_METAS.audit_chain_and_evidence_readiness;
    const thirtyDaysAgoDate = new Date(now.getTime() - 30 * DAY_MS);
    const ninetyDaysAgoDate = new Date(now.getTime() - 90 * DAY_MS);

    const [auditRes, packRes] = await Promise.allSettled([
      this.dataSource.query(
        `SELECT
           COUNT(*)::int AS "auditLogs30d",
           COUNT(*) FILTER (WHERE "rowHash" IS NOT NULL)::int AS "hashedAuditLogs30d"
         FROM "audit_logs"
        WHERE "createdAt" >= $1`,
        [thirtyDaysAgoDate],
      ),
      this.dataSource.query(
        `SELECT
           COUNT(*)::int AS "totalPacks",
           COUNT(*) FILTER (WHERE "status" = 'sealed')::int AS "sealedPacks",
           COUNT(*) FILTER (WHERE "created_at" >= $1)::int AS "recentPacks90d"
         FROM "evidence_packs"`,
        [ninetyDaysAgoDate],
      ),
    ]);

    if (auditRes.status === "rejected" && packRes.status === "rejected") {
      throw auditRes.reason;
    }
    if (auditRes.status === "rejected") {
      throw auditRes.reason;
    }

    const aRow = firstRow(auditRes.value);
    const auditLogs30d = asInt(aRow?.auditLogs30d);
    const hashedAuditLogs30d = asInt(aRow?.hashedAuditLogs30d);
    const hashCoveragePct =
      auditLogs30d > 0
        ? Math.round((hashedAuditLogs30d / auditLogs30d) * 100)
        : 0;

    const pRow =
      packRes.status === "fulfilled" ? firstRow(packRes.value) : null;
    const totalPacks = asInt(pRow?.totalPacks);
    const sealedPacks = asInt(pRow?.sealedPacks);
    const recentPacks90d = asInt(pRow?.recentPacks90d);

    const hashPoints =
      auditLogs30d > 0
        ? Math.round((hashedAuditLogs30d / auditLogs30d) * 70)
        : 35;
    const archivePoints =
      sealedPacks > 0 ? 30 : recentPacks90d > 0 ? 20 : totalPacks > 0 ? 15 : 0;
    const ratio = clampRatio(hashPoints + archivePoints);

    const recommendations: string[] = [];
    if (auditLogs30d === 0) {
      recommendations.push(
        "近 30 天未检测到审计日志写入，请核查审计链路采集与关键操作埋点状态",
      );
    } else if (hashedAuditLogs30d < auditLogs30d) {
      recommendations.push(
        `近 30 天有 ${auditLogs30d - hashedAuditLogs30d} 条审计日志缺少防篡改哈希（rowHash），请核查审计链写入完整性`,
      );
    }
    if (sealedPacks === 0) {
      recommendations.push(
        "定期为关键项目/数字员工生成并封存（seal）合规证据包，形成可独立验签的审计留证档案",
      );
    }

    let status: ComplianceControlStatus = "pass";
    if (ratio < 50) {
      status = "fail";
    } else if (
      auditLogs30d === 0 ||
      hashedAuditLogs30d < auditLogs30d ||
      (sealedPacks === 0 && recentPacks90d === 0)
    ) {
      status = "warn";
    }

    const metrics: Record<string, ComplianceMetricValue> = {
      auditLogs30d,
      hashedAuditLogs30d,
      hashCoveragePct,
      totalPacks,
      sealedPacks,
      recentPacks90d,
    };

    const summary =
      status === "pass"
        ? `近 30 天 ${auditLogs30d} 条审计日志哈希链覆盖率 ${hashCoveragePct}%，已归档证据包 ${totalPacks} 份（已封存 ${sealedPacks} 份）`
        : `近 30 天审计日志 ${auditLogs30d} 条（哈希覆盖 ${hashCoveragePct}%），已封存证据包 ${sealedPacks} 份（近 90 天归档 ${recentPacks90d} 份）`;

    return buildControlResult(meta, {
      status,
      scoreRatio: ratio,
      summary,
      metrics,
      recommendations,
    });
  }
}
