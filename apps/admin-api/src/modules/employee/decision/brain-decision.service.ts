import { Injectable, Logger } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository } from "typeorm";

import { AiService } from "../../ai/ai.service";
import { extractJsonObject } from "../../ai/ai-json";
import { Employee } from "../entities/employee.entity";
import { EmployeeVersion } from "../entities/employee-version.entity";
import { EmployeeDecision } from "../entities/employee-decision.entity";
import { normalizeDecisionPayload } from "./dto/employee-decision.dto";
import { EmployeeDecisionService } from "./employee-decision.service";

/** 主脑 JSON 的最低置信度（任务书 §5.3：低于 0.7 一律 fail-closed）。 */
export const BRAIN_MIN_CONFIDENCE = 0.7;

type TierRule = { action?: unknown; tier?: unknown };

function tierRulesOf(policy: unknown): TierRule[] {
  if (!policy || typeof policy !== "object") return [];
  const tiers = (policy as Record<string, unknown>).tiers;
  if (Array.isArray(tiers)) {
    return tiers.filter(
      (v): v is TierRule => Boolean(v) && typeof v === "object",
    );
  }
  if (tiers && typeof tiers === "object") {
    return Object.entries(tiers as Record<string, unknown>).map(
      ([action, tier]) => ({ action, tier }),
    );
  }
  return [];
}

/**
 * 红档判定（§5.1/§5.3）：`approval_policy.tiers` 中命中的 action 为 red 时，
 * 主脑不得成为最终批准人。action 与决策对象的对应按以下顺序收窄：
 *
 * 1. `decision.*` / `decision.resolve`（全局裁决红档）；
 * 2. `subjectType`（如 `customer`）、`${subjectType}.${kind}`、`${subjectType}.*`；
 * 3. `subjectId` 完全一致（具体业务对象被点名红档）。
 *
 * 未命中任何规则 ⇒ 不红档，沿用既有行为（不扩大禁用面）。
 */
export function isRedTier(
  policy: unknown,
  subject: { subjectType: string; subjectId: string; kind: string },
): boolean {
  const type = subject.subjectType.trim();
  const kind = subject.kind.trim();
  const candidates = new Set<string>([
    "decision",
    "decision.resolve",
    "decision.raise",
    type,
    `${type}.${kind}`,
    subject.subjectId.trim(),
  ]);
  return tierRulesOf(policy).some((rule) => {
    if (rule.tier !== "red" || typeof rule.action !== "string") return false;
    const action = rule.action.trim();
    if (candidates.has(action)) return true;
    return action.startsWith(`${type}.`);
  });
}

/**
 * P1 S2 · 主脑裁决（Brain）。
 *
 * 只读当前 published 版本的人格/审批策略 + 决策事实；AI 结果走
 * `extractJsonObject`（与 `ai-analysis.service.ts` 同款解析/失败处理 posture：
 * 失败记 warn、不抛给主链），任何不合法字段都经
 * `EmployeeDecisionService.markNeedsHuman` fail-closed 到人工。
 */
@Injectable()
export class BrainDecisionService {
  private readonly logger = new Logger(BrainDecisionService.name);

  constructor(
    @InjectRepository(EmployeeVersion)
    private readonly versions: Repository<EmployeeVersion>,
    @InjectRepository(Employee)
    private readonly employees: Repository<Employee>,
    private readonly ai: AiService,
    private readonly decisions: EmployeeDecisionService,
  ) {}

  async decide(id: string) {
    const row = await this.decisions.getEntity(id);
    if (row.status !== "proposed") return this.decisions.get(id);

    const version = await this.loadPublishedVersion(row);
    if (!version) {
      return this.decisions.markNeedsHuman(id, "NO_PUBLISHED_VERSION");
    }
    if (
      isRedTier(version.approvalPolicy, {
        subjectType: row.subjectType,
        subjectId: row.subjectId,
        kind: row.kind,
      })
    ) {
      return this.decisions.markNeedsHuman(id, "RED_TIER_HUMAN_ONLY");
    }

    const { options, evidence } = normalizeDecisionPayload(row.options);
    try {
      const response = await this.ai.chatMultimodal({
        purpose: "analysis",
        responseFormat: "json_object",
        maxTokens: 512,
        messages: [
          {
            role: "system",
            content:
              "你是数字员工的裁决主脑。只依据给定事实与政策裁决事实/策略冲突。" +
              "红档事项不得由你最终批准。只返回 JSON object：" +
              '{"chosen":"<options[].key>","rationale":"<非空理由>","confidence":0..1}',
          },
          {
            role: "user",
            content: JSON.stringify({
              persona: version.personaPrompt ?? "",
              policy: version.approvalPolicy ?? {},
              kind: row.kind,
              subjectType: row.subjectType,
              subjectId: row.subjectId,
              question: row.question,
              options,
              evidence,
            }),
          },
        ],
      });
      const parsed = extractJsonObject(response.content);
      if (!parsed) {
        return this.decisions.markNeedsHuman(id, "AI_JSON_INVALID");
      }
      const chosen =
        typeof parsed.chosen === "string" ? parsed.chosen.trim() : "";
      const rationale =
        typeof parsed.rationale === "string" ? parsed.rationale.trim() : "";
      const confidence =
        typeof parsed.confidence === "number" &&
        Number.isFinite(parsed.confidence)
          ? parsed.confidence
          : Number.NaN;
      if (!options.some((o) => o.key === chosen)) {
        return this.decisions.markNeedsHuman(id, "AI_CHOSEN_NOT_IN_OPTIONS");
      }
      if (!rationale) {
        return this.decisions.markNeedsHuman(id, "AI_RATIONALE_EMPTY");
      }
      if (!(confidence >= BRAIN_MIN_CONFIDENCE)) {
        return this.decisions.markNeedsHuman(id, "AI_LOW_CONFIDENCE");
      }
      const policyVersion = `v${version.version}`;
      return await this.decisions.applyBrain(id, {
        chosen,
        rationale,
        policyVersion,
        brainVersion: version.id,
      });
    } catch (err) {
      this.logger.warn(
        `BrainDecisionService.decide(${id}) failed (fail-closed): ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return this.decisions.markNeedsHuman(id, "AI_CALL_FAILED");
    }
  }

  private async loadPublishedVersion(
    row: EmployeeDecision,
  ): Promise<EmployeeVersion | null> {
    const employee = await this.employees.findOne({
      where: { id: row.employeeId },
    });
    const byId = employee?.currentVersionId
      ? await this.versions.findOne({
          where: {
            id: employee.currentVersionId,
            employeeId: row.employeeId,
            status: "published",
          },
        })
      : null;
    if (byId) return byId;
    // 当前版本指针缺失/未发布时退回最新 published 版本；仍无则 fail-closed。
    return this.versions.findOne({
      where: { employeeId: row.employeeId, status: "published" },
      order: { version: "DESC" },
    });
  }
}
