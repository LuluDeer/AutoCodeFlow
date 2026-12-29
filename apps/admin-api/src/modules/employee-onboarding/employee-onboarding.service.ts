import { Injectable, Logger, Optional } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { InjectRepository } from "@nestjs/typeorm";
import { In, Repository } from "typeorm";

import { AppError } from "../../common/errors/app-error";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { sanitizeSecrets } from "../../common/utils/sanitize-secrets.util";
import { AiService } from "../ai/ai.service";
import { AuditService } from "../audit/audit.service";
import { Capability } from "../capability/entities/capability.entity";
import { EmployeeService } from "../employee/employee.service";
import { EmployeeVersionService } from "../employee/employee-version.service";
import {
  ApplyOnboardingDraftDto,
  ApplyOnboardingDraftResponseDto,
  CreateOnboardingDraftDto,
  EmployeeOnboardingDraftDto,
  ONBOARDING_MAX_CAPABILITY_SET,
  ONBOARDING_MAX_DESCRIPTION_LENGTH,
  ONBOARDING_MAX_NAME_LENGTH,
} from "./dto/employee-onboarding.dto";
import {
  buildHeuristicOnboardingDraft,
  buildOnboardingDraftPayload,
  inspectOnboardingDraftToken,
  isOnboardingDraftTokenRejected,
  normalizeAiOnboardingDraft,
  signOnboardingDraftToken,
  type OnboardingCapabilityCandidate,
  type OnboardingDraftFields,
} from "./onboarding-draft.util";

export const EMPLOYEE_ONBOARDING_AUDIT_RESOURCE =
  "employee_onboarding" as const;

/** 送进 AI prompt 的候选能力上限（避免爆 token）。 */
const MAX_CAPABILITY_CANDIDATES = 200;
/** AI 草稿生成超时（超时/失败一律回落启发式，永不 500）。 */
const AI_DRAFT_TIMEOUT_MS = 8_000;

/**
 * Wave 63 · 一句话雇员工服务（合同 docs/plan/digital-employee-closeloop-v1.md §3）。
 *
 * - `createDraft`：读已启用能力候选（≤200）→ AI 生成草稿（可选，超时/非法/缺席
 *   一律确定性启发式兜底）→ 签出无状态 HMAC 草稿令牌（≤30 分钟）；
 * - `applyDraft`：验签 → 校验能力子集（未知 key 400 且零写入）→ 建 draft 员工 +
 *   draft 版本；不发布、不写 employee_grant_requests、不授全权。
 */
@Injectable()
export class EmployeeOnboardingService {
  private readonly logger = new Logger(EmployeeOnboardingService.name);

  constructor(
    @InjectRepository(Capability)
    private readonly capabilities: Repository<Capability>,
    private readonly employees: EmployeeService,
    private readonly versions: EmployeeVersionService,
    @Optional() private readonly config?: ConfigService | null,
    @Optional() private readonly ai?: AiService | null,
    @Optional() private readonly audit?: AuditService | null,
  ) {}

  async createDraft(
    dto: CreateOnboardingDraftDto,
  ): Promise<EmployeeOnboardingDraftDto> {
    const description =
      typeof dto?.description === "string" ? dto.description.trim() : "";
    if (
      description.length === 0 ||
      description.length > ONBOARDING_MAX_DESCRIPTION_LENGTH
    ) {
      throw new AppError("VALIDATION_FAILED", {
        detail: `description must be 1..${ONBOARDING_MAX_DESCRIPTION_LENGTH} chars`,
      });
    }
    if (
      dto?.projectId !== undefined &&
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        dto.projectId,
      )
    ) {
      throw new AppError("VALIDATION_FAILED", {
        detail: "projectId must be a uuid",
      });
    }
    const candidates = await this.loadCapabilityCandidates();
    const fallback = buildHeuristicOnboardingDraft(description, candidates);
    const aiFields = await this.tryAiDraft(description, candidates, fallback);
    const fields = aiFields ?? fallback;
    const payload = buildOnboardingDraftPayload({
      fields,
      projectId: dto.projectId ?? null,
    });
    const draftId = signOnboardingDraftToken(payload, this.requireSecret());
    return { draftId, ...fields };
  }

  async applyDraft(
    draftId: string,
    dto: ApplyOnboardingDraftDto,
    user: AuthUser,
  ): Promise<ApplyOnboardingDraftResponseDto> {
    const checked = inspectOnboardingDraftToken(draftId, this.requireSecret());
    if (isOnboardingDraftTokenRejected(checked)) {
      // 过期与无效分开：前端按 params.reason === "DRAFT_EXPIRED" 提供「重新生成草稿」的恢复路径。
      throw new AppError("VALIDATION_FAILED", {
        detail:
          checked.reason === "DRAFT_EXPIRED"
            ? "draftId 已过期，请重新生成草稿"
            : "draftId 无效，请重新生成草稿",
        reason: checked.reason,
      });
    }
    const payload = checked.payload;
    const accepted = this.resolveAcceptedCapabilities(
      payload.capabilitySet,
      dto?.acceptCapabilityKeys,
    );
    // 零写入前置校验：所有被接受的能力 key 必须仍存在于能力表。
    await this.assertCapabilitiesExist(accepted);
    const confirmName =
      typeof dto?.confirmName === "string" ? dto.confirmName.trim() : "";
    if (confirmName.length > ONBOARDING_MAX_NAME_LENGTH) {
      throw new AppError("VALIDATION_FAILED", {
        detail: `confirmName must be <= ${ONBOARDING_MAX_NAME_LENGTH} chars`,
      });
    }
    const name = confirmName || payload.name;
    const employee = await this.employees.create(
      {
        name,
        title: payload.title || undefined,
        projectId: payload.projectId ?? undefined,
      },
      user,
    );
    let versionId: string;
    try {
      const version = await this.versions.createDraft(
        employee.id,
        {
          personaPrompt: payload.personaPrompt,
          capabilitySet: accepted,
          triggerConfig: payload.triggerConfig,
          memoryPolicy: payload.memoryPolicy,
          approvalPolicy: payload.approvalPolicy,
          changelog: "一句话雇员工（草稿）",
        },
        user,
      );
      versionId = version.id;
    } catch (err) {
      // 补偿：员工已建但版本创建失败时归档该草稿，避免留下无版本孤儿草稿。
      try {
        await this.employees.archive(employee.id, user);
      } catch (archiveErr: unknown) {
        this.logger.warn(
          `employee onboarding compensation archive failed (${employee.id}): ${sanitizeSecrets(
            archiveErr instanceof Error
              ? archiveErr.message
              : String(archiveErr),
            { maxLength: 200 },
          )}`,
        );
      }
      throw err;
    }
    await this.writeAuditApply(user, employee.id, {
      versionId,
      capabilitySet: accepted,
      source: payload.source,
      projectId: payload.projectId,
    });
    return {
      employeeId: employee.id,
      versionId,
      pendingGrants: accepted,
    };
  }

  // ─── internals ─────────────────────────────────────────────────────────────

  private requireSecret(): string {
    const secret = this.config?.get<string>("jwt.refreshSecret") ?? "";
    if (!secret) {
      throw new AppError("INTERNAL_ERROR");
    }
    return secret;
  }

  private async loadCapabilityCandidates(): Promise<
    OnboardingCapabilityCandidate[]
  > {
    const rows = await this.capabilities.find({
      where: { enabled: true },
      order: { key: "ASC" },
      take: MAX_CAPABILITY_CANDIDATES,
      select: { key: true, label: true, description: true },
    });
    return rows.map((row) => ({
      key: row.key,
      label: row.label ?? "",
      description: row.description ?? "",
    }));
  }

  private async tryAiDraft(
    description: string,
    candidates: readonly OnboardingCapabilityCandidate[],
    fallback: OnboardingDraftFields,
  ): Promise<OnboardingDraftFields | null> {
    if (!this.ai || typeof this.ai.chatMultimodal !== "function") return null;
    const candidateKeys = new Set(candidates.map((c) => c.key));
    const systemPrompt = [
      "你是 AutoCodeFlow 的数字员工岗位设计师。根据用户的一句话岗位描述，生成员工草稿卡。",
      "只输出一个 JSON 对象，字段：name（岗位名，≤32 字）、title（岗位头衔，≤32 字）、personaPrompt（人格与职责说明，≤500 字）、capabilitySet（字符串数组，只能从候选能力 key 里选择，最多 8 个）、triggerConfig（数组，元素 {kind:cron, expression:5 段 cron, timezone:Asia/Shanghai, params?:{goal?:string}}，最多 3 个）、memoryPolicy（对象）、approvalPolicy（对象）、grantRequests（[{capabilityKey, reason}]）、risks（字符串数组，最多 6 条）。",
      "不得编造候选列表之外的能力 key；没有合适的能力就返回空数组。",
    ].join("");
    try {
      const result = await this.withTimeout(
        this.ai.chatMultimodal({
          purpose: "agent",
          messages: [
            { role: "system", content: systemPrompt },
            {
              role: "user",
              content: JSON.stringify({
                description,
                candidateCapabilities: candidates.map((c) => ({
                  key: c.key,
                  label: c.label ?? "",
                  description: (c.description ?? "").slice(0, 80),
                })),
              }),
            },
          ],
          responseFormat: "json_object",
          maxTokens: 900,
        }),
        AI_DRAFT_TIMEOUT_MS,
      );
      return normalizeAiOnboardingDraft(
        result?.content,
        candidateKeys,
        fallback,
      );
    } catch (err: unknown) {
      this.logger.warn(
        `employee onboarding AI draft failed, falling back to heuristic: ${sanitizeSecrets(
          err instanceof Error ? err.message : String(err),
          { maxLength: 200 },
        )}`,
      );
      return null;
    }
  }

  private async withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        promise,
        new Promise<T>((_, reject) => {
          timer = setTimeout(() => reject(new Error("AI timeout")), ms);
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private resolveAcceptedCapabilities(
    draftSet: readonly string[],
    requested: readonly string[] | undefined,
  ): string[] {
    if (requested === undefined) return [...draftSet];
    const unknown = requested.filter((key) => !draftSet.includes(key));
    if (unknown.length > 0) {
      throw new AppError("VALIDATION_FAILED", {
        detail: `acceptCapabilityKeys 含草稿能力集之外的 key: ${unknown.join(", ")}`,
      });
    }
    const out: string[] = [];
    for (const key of requested) {
      if (!out.includes(key)) out.push(key);
    }
    return out.slice(0, ONBOARDING_MAX_CAPABILITY_SET);
  }

  private async assertCapabilitiesExist(
    keys: readonly string[],
  ): Promise<void> {
    if (keys.length === 0) return;
    const rows = await this.capabilities.find({
      where: { key: In([...keys]) },
    });
    const known = new Set(rows.map((row) => row.key));
    const missing = keys.filter((key) => !known.has(key));
    if (missing.length > 0) {
      throw new AppError("EMPLOYEE_CAPABILITY_NOT_FOUND", {
        keys: missing.join(", "),
      });
    }
  }

  private async writeAuditApply(
    user: AuthUser,
    employeeId: string,
    detail: Record<string, unknown>,
  ): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log({
        userId: user?.id,
        username: user?.username,
        action: "employee_onboarding.apply",
        resource: EMPLOYEE_ONBOARDING_AUDIT_RESOURCE,
        resourceId: employeeId,
        detail,
        result: "success",
      });
    } catch (err: unknown) {
      this.logger.warn(
        `employee onboarding audit write failed (fail-open): ${sanitizeSecrets(
          err instanceof Error ? err.message : String(err),
          { maxLength: 200 },
        )}`,
      );
    }
  }
}
