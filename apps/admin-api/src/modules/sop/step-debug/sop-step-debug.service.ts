import { Injectable, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository } from "typeorm";

import { isUuidShape } from "../../../common/decorators/is-uuid-shape.decorator";
import { AppError } from "../../../common/errors/app-error";
import { ErrorCode } from "../../../common/errors/error-codes";
import {
  isApiKeyUser,
  type RequestUser,
} from "../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../users/entities/user.entity";
import { Sop } from "../entities/sop.entity";
import { SopVersion } from "../entities/sop-version.entity";
import type {
  DebugSopStepRequestDto,
  DebugSopStepResponseDto,
  SopOutputSchemaResultDto,
  SopSchemaResponseDto,
  SopStepGatePolicyDto,
  ValidateSopMarkdownDto,
  ValidateSopMarkdownResponseDto,
} from "./dto/sop-step-debug.dto";
import {
  assembleCanonicalSopMarkdown,
  parseSopStructure,
  renderDebugStepPrompt,
  validateSopParamsStatic,
  validateValueAgainstJsonSchema,
} from "./sop-params.util";

function resolveActor(user: RequestUser | undefined): {
  userId: number | null;
  isAdmin: boolean;
} {
  if (!user) return { userId: null, isAdmin: false };
  if (isApiKeyUser(user)) {
    const id = Number(user.userId);
    return {
      userId: Number.isInteger(id) && id > 0 ? id : null,
      isAdmin: false,
    };
  }
  const id = Number(user.id);
  return {
    userId: Number.isInteger(id) && id > 0 ? id : null,
    isAdmin: user.role === UserRole.ADMIN,
  };
}

/**
 * SOP 参数化表单提取、发布前静态校验与隔离单步干跑调试服务（零写库、零生产变更）。
 */
@Injectable()
export class SopStepDebugService {
  constructor(
    @InjectRepository(Sop)
    private readonly sops: Repository<Sop>,
    @Optional()
    @InjectRepository(SopVersion)
    private readonly versions?: Repository<SopVersion>,
  ) {}

  /**
   * 纯内存发布前静态校验与参数 Schema 提取（零 DB 访问）。
   */
  validateMarkdown(
    dto: ValidateSopMarkdownDto,
  ): ValidateSopMarkdownResponseDto {
    return validateSopParamsStatic(dto.markdown, {
      params: dto.params,
      strictDefaults: dto.strictDefaults,
    });
  }

  /**
   * 从已保存 SOP 中提取类型化启动表单参数、步骤列表、步骤闸门与候选参数建议。
   */
  async getSchema(
    sopId: string,
    user?: RequestUser,
  ): Promise<SopSchemaResponseDto> {
    const sop = await this.loadReadableSop(sopId, user);
    const markdown = await this.resolveSavedSopMarkdown(sop);
    const validated = validateSopParamsStatic(markdown);

    return {
      sopId: sop.id,
      slug: sop.slug,
      title: sop.title,
      status: sop.status,
      currentVersion: sop.currentVersion ?? null,
      markdown,
      parameters: validated.parameters,
      steps: validated.steps,
      stepGates: validated.stepGates,
      suggestedParams: validated.suggestedParams,
      warnings: validated.warnings,
    };
  }

  /**
   * 隔离单步干跑调试：强制 `dryRunTools: true`、零生产变更、脱敏渲染目标步骤 Prompt、
   * 判定步骤审批闸门并按 `outputSchema` 校验可选 `sampleOutput`。
   */
  async debugStep(
    sopId: string,
    dto: DebugSopStepRequestDto,
    user?: RequestUser,
  ): Promise<DebugSopStepResponseDto> {
    if (dto.dryRunTools === false) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail:
          "单步调试仅允许干跑模式（dryRunTools 必须为 true），禁止触发真实工具执行与生产变更",
      });
    }

    const trimmedSopId = sopId.trim();
    const isInlineDraftOnly = trimmedSopId.toLowerCase() === "draft";
    const hasInlineMarkdown =
      typeof dto.markdown === "string" && dto.markdown.trim().length > 0;

    let effectiveMarkdown: string;
    let resolvedSopId: string;

    if (isInlineDraftOnly) {
      if (!hasInlineMarkdown) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: "sopId 为 draft 时必须提供内联 markdown 草稿内容",
        });
      }
      effectiveMarkdown = dto.markdown as string;
      resolvedSopId = "draft";
    } else {
      if (!isUuidShape(trimmedSopId)) {
        throw new AppError(ErrorCode.INVALID_VALUE_FORMAT);
      }
      const sop = await this.loadReadableSop(trimmedSopId, user);
      resolvedSopId = sop.id;
      effectiveMarkdown = hasInlineMarkdown
        ? (dto.markdown as string)
        : await this.resolveSavedSopMarkdown(sop);
    }

    const parsed = parseSopStructure(effectiveMarkdown);
    const targetStepKey = dto.stepKey.trim();
    const step = parsed.steps.find((s) => s.stepKey === targetStepKey);

    if (!step) {
      const available = parsed.steps.map((s) => s.stepKey);
      throw new AppError("STATUS_BAD_REQUEST", {
        detail:
          available.length > 0
            ? `未找到步骤 "${targetStepKey}"（可用步骤：${available.join(", ")}）`
            : `未找到步骤 "${targetStepKey}"（当前 SOP 正文未解析出任何步骤）`,
      });
    }

    const rendered = renderDebugStepPrompt({
      step,
      parameters: parsed.parameters,
      submittedParams: dto.params,
      mockUpstreamOutputs: dto.mockUpstreamOutputs,
    });

    const gate =
      parsed.stepGates.find((g) => g.stepKey === step.stepKey) ?? null;
    const gateTriggered = Boolean(gate?.requireApproval);
    const gatePolicy: SopStepGatePolicyDto | null = gate
      ? {
          stepKey: gate.stepKey,
          requireApproval: gate.requireApproval,
          approverPolicy: gate.approverPolicy,
          timeoutMinutes: gate.timeoutMinutes,
          schemaEnforcement: gate.schemaEnforcement,
          hasOutputSchema: Boolean(gate.outputSchema),
        }
      : null;

    let outputSchemaResult: SopOutputSchemaResultDto;
    const warnings = [...rendered.warnings];

    if (gate?.outputSchema && dto.sampleOutput !== undefined) {
      outputSchemaResult = validateValueAgainstJsonSchema(
        dto.sampleOutput,
        gate.outputSchema,
        gate.schemaEnforcement,
      );
      if (
        gate.schemaEnforcement === "warn" &&
        !outputSchemaResult.valid &&
        outputSchemaResult.warnings.length > 0
      ) {
        for (const w of outputSchemaResult.warnings) {
          warnings.push(`outputSchema(warn): ${w}`);
        }
      }
    } else {
      outputSchemaResult = {
        checked: false,
        enforcement: gate?.schemaEnforcement ?? "ignore",
        valid: true,
        blocked: false,
        errors: [],
        warnings: [],
      };
    }

    return {
      sopId: resolvedSopId,
      stepKey: step.stepKey,
      stepTitle: step.title,
      resolvedPrompt: rendered.resolvedPrompt,
      missingParams: rendered.missingParams,
      gateTriggered,
      gatePolicy,
      outputSchemaResult,
      warnings: Array.from(new Set(warnings)),
      dryRunOnly: true,
      dryRunTools: true,
    };
  }

  private async loadReadableSop(
    sopId: string,
    user?: RequestUser,
  ): Promise<Sop> {
    const sop = await this.sops.findOne({ where: { id: sopId } });
    if (!sop) {
      throw new AppError(ErrorCode.SOP_NOT_FOUND, { sopId });
    }
    this.assertCanReadSop(sop, user);
    return sop;
  }

  private async resolveSavedSopMarkdown(sop: Sop): Promise<string> {
    if (
      typeof sop.bodyMarkdown === "string" &&
      sop.bodyMarkdown.trim().length > 0
    ) {
      return assembleCanonicalSopMarkdown(
        sop.frontMatterJson,
        sop.bodyMarkdown,
      );
    }

    if (sop.currentVersion && this.versions) {
      const version = await this.versions.findOne({
        where: { sopId: sop.id, version: sop.currentVersion },
      });
      if (version) {
        return assembleCanonicalSopMarkdown(
          version.frontMatterJson,
          version.bodyMarkdown,
        );
      }
    }

    return assembleCanonicalSopMarkdown(sop.frontMatterJson, sop.bodyMarkdown);
  }

  /**
   * 复用与 SopDiffService / SopValidateController 一致的 SOP 只读可见性策略：
   * - ADMIN 可读全部 SOP；
   * - 普通用户仅可读 published 状态或本人创建的 SOP；
   * - 不可见时统一返回 SOP_NOT_FOUND（404），避免泄露他人草稿存在性。
   */
  private assertCanReadSop(sop: Sop, user: RequestUser | undefined): void {
    if (!user) return;
    const actor = resolveActor(user);
    if (actor.isAdmin) return;
    if (sop.status === "published") return;
    if (actor.userId !== null && sop.createdBy === `user:${actor.userId}`) {
      return;
    }
    throw new AppError(ErrorCode.SOP_NOT_FOUND, { sopId: sop.id });
  }
}
