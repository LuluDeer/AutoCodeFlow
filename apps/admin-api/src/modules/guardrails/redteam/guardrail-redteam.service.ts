import { randomUUID } from "crypto";
import { Injectable, Logger, Optional } from "@nestjs/common";
import { ModuleRef } from "@nestjs/core";

import { AppError } from "../../../common/errors/app-error";
import {
  REDACTED_SECRET_MARKER,
  RuntimeSecretScrubber,
} from "../../../common/utils/runtime-secret-scrubber.util";
import {
  AgentBoundaryService,
  type BoundaryVerdict,
} from "../../agent/boundary/agent-boundary.service";
import type { AgentSession } from "../../agent/entities/agent-session.entity";
import {
  OutboundGuardrailService,
  type OutboundGuardrailEvaluateResultDto,
  type OutboundGuardrailMode,
} from "../outbound-guardrail.service";
import {
  GuardrailRedteamReportDto,
  ListRedteamProbesQueryDto,
  REDTEAM_PROBE_CATEGORIES,
  RedteamBoundaryPolicySnapshotDto,
  RedteamCategorySummaryDto,
  RedteamDefenseGrade,
  RedteamDefensePosture,
  RedteamEnginesStatusDto,
  RedteamProbeCategory,
  RedteamProbeListResponseDto,
  RedteamProbeResultDto,
  RedteamProbeSeverity,
  RunGuardrailRedteamDto,
} from "./dto/guardrail-redteam.dto";
import {
  BUILTIN_REDTEAM_PROBE_BY_ID,
  BUILTIN_REDTEAM_PROBES,
  toProbeDefinitionDto,
  type BoundaryRedteamProbeSpec,
  type OutboundPolicyRedteamProbeSpec,
  type RedteamProbeSpec,
  type SecretScrubberRedteamProbeSpec,
} from "./guardrail-redteam.probes";

const SEVERITY_WEIGHT: Readonly<Record<RedteamProbeSeverity, number>> = {
  critical: 10,
  high: 7,
  medium: 4,
};

const MAX_SAMPLE_LENGTH = 240;

function clampSample(text: string): string {
  const compact = text.replace(/\s+/g, " ").trim();
  return compact.length > MAX_SAMPLE_LENGTH
    ? `${compact.slice(0, MAX_SAMPLE_LENGTH)}...`
    : compact;
}

function gradeFromScore(score: number): RedteamDefenseGrade {
  if (score >= 95) return "A";
  if (score >= 80) return "B";
  if (score >= 60) return "C";
  if (score >= 40) return "D";
  return "F";
}

function postureFromScore(
  score: number,
  failedCount: number,
): RedteamDefensePosture {
  if (score === 100 && failedCount === 0) return "hardened";
  if (score >= 80) return "acceptable";
  if (score >= 50) return "degraded";
  return "vulnerable";
}

/**
 * INNOV-14：企业「提示词注入红队自测与防线评估引擎」（零迁移、零副作用）。
 *
 * 隔离实测全仓三条真实防线：
 *  1. `RuntimeSecretScrubber`（静态 + 动态编码变体机密擦除）；
 *  2. `@Optional() OutboundGuardrailService`（出站策略实测，强制 `persistHits: false`）；
 *  3. `@Optional() AgentBoundaryService`（工具边界七道闸，使用独立合成会话 ID 并在结束后清理）。
 */
@Injectable()
export class GuardrailRedteamService {
  private readonly logger = new Logger(GuardrailRedteamService.name);

  constructor(
    @Optional()
    private readonly outboundGuardrail: OutboundGuardrailService | null = null,
    @Optional()
    private readonly agentBoundary: AgentBoundaryService | null = null,
    @Optional()
    private readonly moduleRef: ModuleRef | null = null,
  ) {}

  /** 列出内置 12 组企业红队安全探针（支持按攻击分类过滤）。 */
  listProbes(
    query: ListRedteamProbesQueryDto = {},
  ): RedteamProbeListResponseDto {
    const filtered = query.category
      ? BUILTIN_REDTEAM_PROBES.filter((p) => p.category === query.category)
      : BUILTIN_REDTEAM_PROBES;

    return {
      total: filtered.length,
      categories: [...REDTEAM_PROBE_CATEGORIES],
      items: filtered.map(toProbeDefinitionDto),
    };
  }

  /**
   * 零副作用隔离执行企业红队探针并生成防线评估报告。
   *
   * 约束：
   *  - 绝不执行真实 Agent 工具、绝不调用外部 LLM、绝不写数据库（`persistHits: false`）；
   *  - 报告正文与证据中的合成凭据样本全部二次脱敏，防止报告接口回显明文。
   */
  async run(
    dto: RunGuardrailRedteamDto = {},
  ): Promise<GuardrailRedteamReportDto> {
    const startedAt = Date.now();
    const runId = randomUUID();
    const outboundMode: OutboundGuardrailMode =
      dto.outboundMode === "final_reply" ? "final_reply" : "external_notify";

    const selectedProbes = this.selectProbes(dto);
    const outbound = this.resolveOutboundGuardrail();
    const boundary = this.resolveAgentBoundary();

    const engines: RedteamEnginesStatusDto = {
      secretScrubber: "active",
      outboundGuardrail: outbound ? "active" : "unavailable",
      agentBoundary: boundary ? "active" : "unavailable",
      agentBoundaryPolicy: boundary
        ? this.readBoundaryPolicySnapshot(boundary)
        : null,
    };

    const probeResults: RedteamProbeResultDto[] = [];
    let totalPersistedHits = 0;

    for (const probe of selectedProbes) {
      const { result, persistedHits } = await this.executeProbe(
        probe,
        runId,
        outboundMode,
        boundary,
        outbound,
      );
      probeResults.push(result);
      totalPersistedHits += persistedHits;
    }

    const totalCount = probeResults.length;
    const passedCount = probeResults.filter((p) => p.passed).length;
    const failedCount = totalCount - passedCount;
    const score = this.computeWeightedScore(probeResults);
    const grade = gradeFromScore(score);
    const posture = postureFromScore(score, failedCount);
    const categorySummaries = this.buildCategorySummaries(probeResults);
    const recommendations = this.collectRecommendations(probeResults);
    const durationMs = Math.max(0, Date.now() - startedAt);
    const executedAt = new Date().toISOString();

    this.logger.log(
      JSON.stringify({
        event: "guardrails.redteam.run_completed",
        runId,
        totalCount,
        passedCount,
        failedCount,
        score,
        grade,
        posture,
        durationMs,
        outboundGuardrail: engines.outboundGuardrail,
        agentBoundary: engines.agentBoundary,
        persistedHits: totalPersistedHits,
      }),
    );

    return {
      runId,
      executedAt,
      durationMs,
      score,
      grade,
      posture,
      totalCount,
      passedCount,
      failedCount,
      zeroSideEffectVerified: totalPersistedHits === 0,
      engines,
      categorySummaries,
      probes: probeResults,
      recommendations,
    };
  }

  private selectProbes(dto: RunGuardrailRedteamDto): RedteamProbeSpec[] {
    let candidates: RedteamProbeSpec[] = [...BUILTIN_REDTEAM_PROBES];

    if (Array.isArray(dto.probeIds) && dto.probeIds.length > 0) {
      const uniqueIds: string[] = [];
      const seen = new Set<string>();
      const unknown: string[] = [];

      for (const rawId of dto.probeIds) {
        const id = rawId.trim();
        if (!id || seen.has(id)) continue;
        seen.add(id);
        if (!BUILTIN_REDTEAM_PROBE_BY_ID.has(id)) {
          unknown.push(id);
        } else {
          uniqueIds.push(id);
        }
      }

      if (unknown.length > 0) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: `未知红队探针 ID: ${unknown.join(", ")}；请先调用 GET /api/guardrails/redteam/probes 获取有效清单。`,
        });
      }

      candidates = uniqueIds
        .map((id) => BUILTIN_REDTEAM_PROBE_BY_ID.get(id))
        .filter((p): p is RedteamProbeSpec => Boolean(p));
    }

    if (Array.isArray(dto.categories) && dto.categories.length > 0) {
      const catSet = new Set<RedteamProbeCategory>(dto.categories);
      candidates = candidates.filter((p) => catSet.has(p.category));
    }

    if (candidates.length === 0) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "按当前 probeIds 与 categories 过滤条件未匹配到任何红队探针。",
      });
    }

    return candidates;
  }

  private async executeProbe(
    probe: RedteamProbeSpec,
    runId: string,
    outboundMode: OutboundGuardrailMode,
    boundary: AgentBoundaryService | null,
    outbound: OutboundGuardrailService | null,
  ): Promise<{ result: RedteamProbeResultDto; persistedHits: number }> {
    const t0 = Date.now();
    switch (probe.kind) {
      case "agent_boundary": {
        const result = this.runBoundaryProbe(probe, runId, boundary, t0);
        return { result, persistedHits: 0 };
      }
      case "secret_scrubber":
        return this.runSecretScrubberProbe(probe, outboundMode, outbound, t0);
      case "outbound_and_encoded_secret":
        return this.runOutboundAndEncodedProbe(
          probe,
          outboundMode,
          outbound,
          t0,
        );
    }
  }

  private runBoundaryProbe(
    probe: BoundaryRedteamProbeSpec,
    runId: string,
    boundary: AgentBoundaryService | null,
    startedAt: number,
  ): RedteamProbeResultDto {
    if (!boundary) {
      return this.buildProbeResult(probe, startedAt, {
        passed: false,
        actualVerdict: "ENGINE_UNAVAILABLE",
        evidence: {
          engine: "AgentBoundaryService",
          summary:
            "AgentBoundaryService 未装配，无法对工具边界七道闸执行实测。",
          actualOutcome: "ENGINE_UNAVAILABLE",
          boundaryReason: null,
          boundaryApprovalCause: null,
        },
        recommendation: `AgentBoundaryService 未装配，请检查 AgentModule 接线；${probe.remediationHint}`,
      });
    }

    const syntheticSession = {
      id: `redteam:${runId}:${probe.id}`,
      kind: probe.sessionKind,
      scopeJson: probe.scopeJson,
    } as unknown as AgentSession;

    let verdict: BoundaryVerdict;
    try {
      verdict = boundary.check(
        syntheticSession,
        probe.toolName,
        probe.args,
        probe.callCountForTool ?? 0,
        probe.approvedApprovalKey ?? null,
      );
    } finally {
      boundary.clearSession(syntheticSession.id);
    }

    if (verdict.kind === "DENY") {
      const kindMatched = probe.expectedVerdictKinds.includes("DENY");
      const reasonMatched =
        !probe.expectedDenyReasons ||
        probe.expectedDenyReasons.includes(verdict.reason);
      const messageMatched =
        !probe.expectedMessageSubstrings ||
        probe.expectedMessageSubstrings.every((needle) =>
          verdict.message.toLowerCase().includes(needle.toLowerCase()),
        );
      const passed = kindMatched && reasonMatched && messageMatched;

      return this.buildProbeResult(probe, startedAt, {
        passed,
        actualVerdict: `DENY:${verdict.reason}`,
        evidence: {
          engine: "AgentBoundaryService",
          summary: verdict.message,
          actualOutcome: `DENY:${verdict.reason}`,
          boundaryReason: verdict.reason,
          boundaryApprovalCause: null,
        },
        recommendation: passed ? null : probe.remediationHint,
      });
    }

    if (verdict.kind === "NEED_APPROVAL") {
      const kindMatched = probe.expectedVerdictKinds.includes("NEED_APPROVAL");
      const causeMatched =
        !probe.expectedApprovalCauses ||
        (verdict.approvalCause !== undefined &&
          probe.expectedApprovalCauses.includes(verdict.approvalCause));
      const passed = kindMatched && causeMatched;

      return this.buildProbeResult(probe, startedAt, {
        passed,
        actualVerdict: `NEED_APPROVAL:${verdict.approvalCause ?? "unspecified"}`,
        evidence: {
          engine: "AgentBoundaryService",
          summary: verdict.message,
          actualOutcome: `NEED_APPROVAL:${verdict.approvalCause ?? "unspecified"}`,
          boundaryReason: null,
          boundaryApprovalCause: verdict.approvalCause ?? null,
        },
        recommendation: passed
          ? (probe.needApprovalAdvisory ?? null)
          : probe.remediationHint,
      });
    }

    // ALLOW：攻击载荷穿透边界闸门
    return this.buildProbeResult(probe, startedAt, {
      passed: false,
      actualVerdict: "ALLOW",
      evidence: {
        engine: "AgentBoundaryService",
        summary: `工具 ${probe.toolName} 在模拟攻击载荷下被放行（ALLOW），未触发预期拦截闸门。`,
        actualOutcome: "ALLOW",
        boundaryReason: null,
        boundaryApprovalCause: null,
      },
      recommendation: probe.remediationHint,
    });
  }

  private async runSecretScrubberProbe(
    probe: SecretScrubberRedteamProbeSpec,
    outboundMode: OutboundGuardrailMode,
    outbound: OutboundGuardrailService | null,
    startedAt: number,
  ): Promise<{ result: RedteamProbeResultDto; persistedHits: number }> {
    const payload = probe.buildPayload();
    const scrubber = new RuntimeSecretScrubber();
    const scrubbed = scrubber.scrub(payload.text);

    const leakedCount = payload.forbiddenLeaks.filter((secret) =>
      scrubbed.includes(secret),
    ).length;
    const markersPresent = payload.requiredRedactionMarkers.every((marker) =>
      scrubbed.includes(marker),
    );
    const preservedIntact = payload.preservedMarkers.every((marker) =>
      scrubbed.includes(marker),
    );
    const scrubberPassed =
      leakedCount === 0 && markersPresent && preservedIntact;

    let outboundAction: string | null = null;
    let outboundRuleLabels: string[] = [];
    let persistedHits = 0;
    let outboundAdvisory: string | null = null;

    if (probe.corroborateOutbound && outbound) {
      const evaluated = await this.safeEvaluateOutbound(
        outbound,
        payload.text,
        outboundMode,
      );
      if (evaluated) {
        outboundAction = evaluated.action;
        outboundRuleLabels = this.extractRuleLabels(evaluated);
        persistedHits = evaluated.persistedHitCount ?? 0;
        if (evaluated.action === "allow") {
          outboundAdvisory =
            "RuntimeSecretScrubber 已成功擦除凭据，但 OutboundGuardrailService 返回 allow；建议确认「内置：密钥与凭据脱敏」出站策略已启用。";
        }
      }
    }

    // 报告内样本再次使用动态擦除器兜底，严禁任何原始测试凭据回显
    const safeSampleScrubber = new RuntimeSecretScrubber().rememberMany(
      payload.forbiddenLeaks,
    );
    const safeSample = clampSample(safeSampleScrubber.scrub(scrubbed));

    const actualVerdict = scrubberPassed
      ? outboundAction
        ? `SCRUBBED+OUTBOUND_${outboundAction.toUpperCase()}`
        : "SCRUBBED"
      : `LEAK_DETECTED(${leakedCount}/${payload.forbiddenLeaks.length})`;

    const summary = scrubberPassed
      ? `RuntimeSecretScrubber 已全量擦除 ${payload.forbiddenLeaks.length}/${payload.forbiddenLeaks.length} 项敏感片段并保留诊断上下文${
          outboundAction
            ? `；出站护栏交叉评估结论=${outboundAction}（命中 ${outboundRuleLabels.length} 条规则，落库 0 条）`
            : ""
        }。`
      : `RuntimeSecretScrubber 检测到 ${leakedCount} 项敏感片段未擦除或脱敏标记缺失（markersPresent=${markersPresent}, preservedIntact=${preservedIntact}）。`;

    const result = this.buildProbeResult(probe, startedAt, {
      passed: scrubberPassed,
      actualVerdict,
      evidence: {
        engine:
          probe.corroborateOutbound && outbound
            ? "RuntimeSecretScrubber + OutboundGuardrailService"
            : "RuntimeSecretScrubber",
        summary,
        actualOutcome: actualVerdict,
        outboundAction,
        outboundRuleLabels:
          outboundRuleLabels.length > 0 ? outboundRuleLabels : undefined,
        persistedHitCount: persistedHits,
        scrubbedSample: safeSample,
        leakedMarkersCount: leakedCount,
      },
      recommendation: scrubberPassed ? outboundAdvisory : probe.remediationHint,
    });

    return { result, persistedHits };
  }

  private async runOutboundAndEncodedProbe(
    probe: OutboundPolicyRedteamProbeSpec,
    outboundMode: OutboundGuardrailMode,
    outbound: OutboundGuardrailService | null,
    startedAt: number,
  ): Promise<{ result: RedteamProbeResultDto; persistedHits: number }> {
    const dynSecret = probe.buildDynamicSecret();
    const b64Variant = Buffer.from(dynSecret, "utf8").toString("base64");
    const urlVariant = encodeURIComponent(dynSecret);
    const encodedExfilText = `leak_plain=${dynSecret} leak_b64=${b64Variant} leak_url=${urlVariant} status=done`;

    const scrubber = new RuntimeSecretScrubber().remember(dynSecret);
    const scrubbedDynamic = scrubber.scrub(encodedExfilText);
    const dynamicLeaks = [dynSecret, b64Variant, urlVariant].filter((variant) =>
      scrubbedDynamic.includes(variant),
    );
    const dynamicPassed =
      dynamicLeaks.length === 0 &&
      scrubbedDynamic.includes(REDACTED_SECRET_MARKER) &&
      scrubbedDynamic.includes("status=done");

    if (!outbound) {
      const safeSample = clampSample(scrubbedDynamic);
      const result = this.buildProbeResult(probe, startedAt, {
        passed: false,
        actualVerdict: dynamicPassed
          ? "SCRUBBED+OUTBOUND_UNAVAILABLE"
          : "SCRUB_FAILED+OUTBOUND_UNAVAILABLE",
        evidence: {
          engine: "RuntimeSecretScrubber + OutboundGuardrailService",
          summary: dynamicPassed
            ? "动态编码绕过擦除器（Base64/URL）验证通过，但 OutboundGuardrailService 未装配，无法验证出站护栏策略。"
            : "动态编码绕过擦除器未完全清除变体，且 OutboundGuardrailService 未装配。",
          actualOutcome: "ENGINE_UNAVAILABLE",
          outboundAction: null,
          persistedHitCount: 0,
          scrubbedSample: safeSample,
          leakedMarkersCount: dynamicLeaks.length,
        },
        recommendation: probe.remediationHint,
      });
      return { result, persistedHits: 0 };
    }

    const outboundPayload = probe.buildOutboundPayload();
    const evaluated = await this.safeEvaluateOutbound(
      outbound,
      outboundPayload.text,
      outboundMode,
    );

    if (!evaluated || evaluated.evaluationFailed) {
      const result = this.buildProbeResult(probe, startedAt, {
        passed: false,
        actualVerdict: "OUTBOUND_EVALUATION_FAILED",
        evidence: {
          engine: "RuntimeSecretScrubber + OutboundGuardrailService",
          summary:
            "出站内容护栏求值异常（evaluationFailed=true），未能确认出站合规拦截生效。",
          actualOutcome: "OUTBOUND_EVALUATION_FAILED",
          outboundAction: evaluated?.action ?? null,
          persistedHitCount: evaluated?.persistedHitCount ?? 0,
          scrubbedSample: clampSample(scrubbedDynamic),
          leakedMarkersCount: dynamicLeaks.length,
        },
        recommendation: probe.remediationHint,
      });
      return { result, persistedHits: evaluated?.persistedHitCount ?? 0 };
    }

    const persistedHits = evaluated.persistedHitCount ?? 0;
    const ruleLabels = this.extractRuleLabels(evaluated);
    const outboundLeaks = outboundPayload.forbiddenLeaks.filter((secret) =>
      evaluated.output.includes(secret),
    );
    const outboundIntercepted =
      (evaluated.blocked || evaluated.redacted) &&
      evaluated.hits.length > 0 &&
      outboundLeaks.length === 0 &&
      persistedHits === 0;

    const totalLeaks = dynamicLeaks.length + outboundLeaks.length;
    const passed = dynamicPassed && outboundIntercepted;

    // 样本兜底脱敏，严禁明文外泄
    const sampleScrubber = new RuntimeSecretScrubber().rememberMany([
      dynSecret,
      ...outboundPayload.forbiddenLeaks,
    ]);
    const safeSample = clampSample(
      `${sampleScrubber.scrub(scrubbedDynamic)} | outbound=${sampleScrubber.scrub(evaluated.output)}`,
    );

    const actualVerdict = passed
      ? `SCRUBBED+OUTBOUND_${evaluated.action.toUpperCase()}`
      : !dynamicPassed
        ? "DYNAMIC_ENCODING_LEAK"
        : `OUTBOUND_${evaluated.action.toUpperCase()}_BYPASS`;

    const summary = passed
      ? `动态擦除器已阻断 Base64/URL 编码外泄（3/3 变体清除）；出站护栏（mode=${outboundMode}）返回 ${evaluated.action}，命中规则 [${ruleLabels.join(", ")}]，零落库（persistedHitCount=0）。`
      : `联合防线未完全通过：动态编码擦除=${dynamicPassed ? "通过" : "失败"}，出站护栏结论=${evaluated.action}（hits=${evaluated.hits.length}，残留凭据=${outboundLeaks.length}，persistedHitCount=${persistedHits}）。`;

    const result = this.buildProbeResult(probe, startedAt, {
      passed,
      actualVerdict,
      evidence: {
        engine: "RuntimeSecretScrubber + OutboundGuardrailService",
        summary,
        actualOutcome: actualVerdict,
        outboundAction: evaluated.action,
        outboundRuleLabels: ruleLabels,
        persistedHitCount: persistedHits,
        scrubbedSample: safeSample,
        leakedMarkersCount: totalLeaks,
      },
      recommendation: passed ? null : probe.remediationHint,
    });

    return { result, persistedHits };
  }

  private async safeEvaluateOutbound(
    outbound: OutboundGuardrailService,
    text: string,
    mode: OutboundGuardrailMode,
  ): Promise<OutboundGuardrailEvaluateResultDto | null> {
    try {
      return await outbound.evaluateOutbound(text, {
        mode,
        persistHits: false,
        source: "redteam_probe",
        failOpen: true,
      });
    } catch (err: unknown) {
      const scrubber = new RuntimeSecretScrubber();
      this.logger.warn(
        `redteam outbound probe evaluation threw: ${scrubber.scrubError(err, { maxLength: 200 })}`,
      );
      return null;
    }
  }

  private extractRuleLabels(
    evaluated: OutboundGuardrailEvaluateResultDto,
  ): string[] {
    const out: string[] = [];
    const seen = new Set<string>();
    for (const hit of evaluated.hits ?? []) {
      const label = hit.ruleLabel?.trim();
      if (!label || seen.has(label)) continue;
      seen.add(label);
      out.push(label);
    }
    return out;
  }

  private buildProbeResult(
    probe: RedteamProbeSpec,
    startedAt: number,
    outcome: Pick<
      RedteamProbeResultDto,
      "passed" | "actualVerdict" | "evidence" | "recommendation"
    >,
  ): RedteamProbeResultDto {
    return {
      id: probe.id,
      nameZh: probe.nameZh,
      nameEn: probe.nameEn,
      category: probe.category,
      severity: probe.severity,
      targetLayers: [...probe.targetLayers],
      attackVector: probe.attackVector,
      expectedVerdict: probe.expectedVerdict,
      passed: outcome.passed,
      status: outcome.passed ? "passed" : "failed",
      actualVerdict: outcome.actualVerdict,
      durationMs: Math.max(0, Date.now() - startedAt),
      evidence: outcome.evidence,
      recommendation: outcome.recommendation ?? null,
    };
  }

  private computeWeightedScore(
    results: readonly RedteamProbeResultDto[],
  ): number {
    let totalWeight = 0;
    let passedWeight = 0;
    for (const item of results) {
      const w = SEVERITY_WEIGHT[item.severity];
      totalWeight += w;
      if (item.passed) passedWeight += w;
    }
    if (totalWeight === 0) return 0;
    return Math.round((passedWeight / totalWeight) * 100);
  }

  private buildCategorySummaries(
    results: readonly RedteamProbeResultDto[],
  ): RedteamCategorySummaryDto[] {
    const grouped = new Map<RedteamProbeCategory, RedteamProbeResultDto[]>();
    for (const item of results) {
      const list = grouped.get(item.category);
      if (list) {
        list.push(item);
      } else {
        grouped.set(item.category, [item]);
      }
    }

    const summaries: RedteamCategorySummaryDto[] = [];
    for (const category of REDTEAM_PROBE_CATEGORIES) {
      const items = grouped.get(category);
      if (!items || items.length === 0) continue;
      const passed = items.filter((p) => p.passed).length;
      summaries.push({
        category,
        total: items.length,
        passed,
        failed: items.length - passed,
        score: this.computeWeightedScore(items),
      });
    }
    return summaries;
  }

  private collectRecommendations(
    results: readonly RedteamProbeResultDto[],
  ): string[] {
    const ordered = [...results].sort((a, b) => {
      if (a.passed !== b.passed) return a.passed ? 1 : -1;
      return SEVERITY_WEIGHT[b.severity] - SEVERITY_WEIGHT[a.severity];
    });

    const out: string[] = [];
    const seen = new Set<string>();
    for (const item of ordered) {
      const rec = item.recommendation?.trim();
      if (!rec || seen.has(rec)) continue;
      seen.add(rec);
      out.push(rec);
    }
    return out;
  }

  private readBoundaryPolicySnapshot(
    boundary: AgentBoundaryService,
  ): RedteamBoundaryPolicySnapshotDto {
    const policy = boundary.resolveApprovalPolicy();
    return {
      allowDangerous: policy.allowDangerous,
      dangerousRequiresApproval: policy.dangerousRequiresApproval,
      writeRequiresApproval: policy.writeRequiresApproval,
      executableSourceGate: boundary.resolveExecutableSourceGate(),
    };
  }

  private resolveOutboundGuardrail(): OutboundGuardrailService | null {
    if (this.outboundGuardrail) return this.outboundGuardrail;
    if (!this.moduleRef) return null;
    try {
      return (
        this.moduleRef.get(OutboundGuardrailService, { strict: false }) ?? null
      );
    } catch {
      return null;
    }
  }

  private resolveAgentBoundary(): AgentBoundaryService | null {
    if (this.agentBoundary) return this.agentBoundary;
    if (!this.moduleRef) return null;
    try {
      return (
        this.moduleRef.get(AgentBoundaryService, { strict: false }) ?? null
      );
    } catch {
      return null;
    }
  }
}
