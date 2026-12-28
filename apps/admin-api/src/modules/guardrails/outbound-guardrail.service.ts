import { Injectable, Logger, Optional } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { ModuleRef } from "@nestjs/core";
import { InjectRepository } from "@nestjs/typeorm";
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Transform } from "class-transformer";
import {
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
} from "class-validator";
import { Repository } from "typeorm";

import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { SystemConfigService } from "../config/config.service";
import {
  DEFAULT_REDACTION,
  MAX_EVALUATE_TEXT_LENGTH,
  MAX_EXCERPT_LENGTH,
  type GuardrailAction,
} from "./constants";
import { GuardrailEvaluateHitDto } from "./dto/guardrail-view.dto";
import { GuardrailHit } from "./entities/guardrail-hit.entity";
import { GuardrailsService } from "./guardrails.service";

/** W44-2：出站护栏评估模式。 */
export const OUTBOUND_GUARDRAIL_MODES = [
  "final_reply",
  "external_notify",
] as const;
export type OutboundGuardrailMode = (typeof OUTBOUND_GUARDRAIL_MODES)[number];

/** W44-2：出站护栏归一化处置结论（block > redact > warn > allow）。 */
export const OUTBOUND_GUARDRAIL_ACTIONS = [
  "block",
  "redact",
  "warn",
  "allow",
] as const;
export type OutboundGuardrailAction =
  (typeof OUTBOUND_GUARDRAIL_ACTIONS)[number];

/** 系统配置键：出站护栏求值异常时是否 fail-open（默认 true）。 */
export const OUTBOUND_FAIL_OPEN_CONFIG_KEY = "guardrails.outbound.fail_open";
export const OUTBOUND_FAIL_OPEN_ENV_KEY = "GUARDRAILS_OUTBOUND_FAIL_OPEN";
export const DEFAULT_OUTBOUND_FAIL_OPEN = true;

/** 命中 block 时的默认安全替代文案（不含任何原文或敏感片段）。 */
export const DEFAULT_BLOCKED_FINAL_REPLY_TEXT =
  "该回复内容因触发企业出站合规策略已被拦截，请调整请求或联系管理员。";
export const DEFAULT_BLOCKED_EXTERNAL_NOTIFY_TEXT =
  "该外发通知内容因触发企业出站合规策略已被拦截，原始正文未对外发送。";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_SOURCE_LENGTH = 64;
const MAX_USER_ID_LENGTH = 64;
const MAX_POLICY_NAME_LENGTH = 120;
const MAX_RULE_LABEL_STORAGE_LENGTH = 200;
const MAX_LOG_LABELS = 10;

function transformOptionalBoolean({ value }: { value: unknown }): unknown {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value === "boolean") return value;
  if (value === "true" || value === "1") return true;
  if (value === "false" || value === "0") return false;
  return value;
}

function parseBooleanSetting(raw: unknown): boolean | null {
  if (typeof raw === "boolean") return raw;
  if (typeof raw === "number") {
    if (raw === 1) return true;
    if (raw === 0) return false;
    return null;
  }
  if (typeof raw !== "string") return null;
  const normalized = raw.trim().toLowerCase();
  if (normalized === "true" || normalized === "1") return true;
  if (normalized === "false" || normalized === "0") return false;
  return null;
}

function clampString(value: string, maxLen: number): string {
  return value.length > maxLen ? value.slice(0, maxLen) : value;
}

function normalizeOutboundAction(
  raw: unknown,
  blocked: boolean,
): OutboundGuardrailAction {
  if (blocked) return "block";
  const normalized = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  if (normalized === "block") return "block";
  if (normalized === "redact" || normalized === "mask") return "redact";
  if (
    normalized === "flag" ||
    normalized === "warn" ||
    normalized === "audit"
  ) {
    return "warn";
  }
  return "allow";
}

function normalizePersistedHitAction(raw: unknown): GuardrailAction {
  const normalized = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  if (normalized === "block") return "block";
  if (normalized === "redact" || normalized === "mask") return "redact";
  return "flag";
}

function normalizeHitSource(
  mode: OutboundGuardrailMode,
  source?: string | null,
): string {
  const prefix = `outbound:${mode}`;
  if (typeof source !== "string" || source.trim().length === 0) {
    return clampString(prefix, MAX_SOURCE_LENGTH);
  }
  const clean = source.trim();
  const combined = clean.startsWith("outbound:") ? clean : `${prefix}:${clean}`;
  return clampString(combined, MAX_SOURCE_LENGTH);
}

function normalizeUserId(userId?: string | number | null): string | null {
  if (userId === undefined || userId === null) return null;
  const text = String(userId).trim();
  return text.length > 0 ? clampString(text, MAX_USER_ID_LENGTH) : null;
}

function normalizeUuidOrNull(raw?: string | null): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  return UUID_RE.test(trimmed) ? trimmed : null;
}

function uniqueClamped(values: ReadonlyArray<string | undefined>): string[] {
  const seen = new Set<string>();
  for (const value of values) {
    if (typeof value === "string" && value.trim().length > 0) {
      seen.add(clampString(value.trim(), 80));
      if (seen.size >= MAX_LOG_LABELS) break;
    }
  }
  return [...seen];
}

/** HTTP 请求体：`POST /api/guardrails/evaluate-outbound`。 */
export class EvaluateOutboundGuardrailDto {
  @ApiProperty({
    maxLength: MAX_EVALUATE_TEXT_LENGTH,
    description: "待评估的出站文本（模型终稿或外发通知正文，≤20000 字符）",
  })
  @IsString()
  @MaxLength(MAX_EVALUATE_TEXT_LENGTH)
  text: string;

  @ApiPropertyOptional({
    enum: [...OUTBOUND_GUARDRAIL_MODES],
    default: "final_reply",
    description:
      "出站评估模式：final_reply（模型最终回复）/ external_notify（对外通知或 Webhook 消息）",
  })
  @IsOptional()
  @IsIn([...OUTBOUND_GUARDRAIL_MODES])
  mode?: OutboundGuardrailMode;

  @ApiPropertyOptional({
    default: false,
    description: "true 时把本次命中写入 guardrail_hits；默认只预览不落库",
  })
  @IsOptional()
  @Transform(transformOptionalBoolean)
  @IsBoolean()
  persist?: boolean;

  @ApiPropertyOptional({
    description:
      "可选覆盖 failOpen；未传时读取系统配置 guardrails.outbound.fail_open（默认 true）",
  })
  @IsOptional()
  @Transform(transformOptionalBoolean)
  @IsBoolean()
  failOpen?: boolean;
}

/** HTTP 与服务层统一的出站护栏评估结果。 */
export class OutboundGuardrailEvaluateResultDto {
  @ApiProperty({
    enum: [...OUTBOUND_GUARDRAIL_ACTIONS],
    description: "出站处置结论：block > redact > warn > allow",
  })
  action: OutboundGuardrailAction;

  @ApiProperty({
    enum: [...OUTBOUND_GUARDRAIL_MODES],
    description: "本次评估模式（final_reply / external_notify）",
  })
  mode: OutboundGuardrailMode;

  @ApiProperty({
    enum: ["outbound"],
    description: "评估方向（出站，对应策略表 output / both 规则）",
  })
  direction: "outbound";

  @ApiProperty({ description: "是否被阻断（命中 block 或 fail-closed 异常）" })
  blocked: boolean;

  @ApiProperty({ description: "是否经过脱敏替换（命中 redact / mask）" })
  redacted: boolean;

  @ApiProperty({
    description: "是否命中告警/审计类规则（flag / warn / audit）",
  })
  warned: boolean;

  @ApiProperty({
    description:
      "最终可安全输出的文本：block 时为安全替代文案，redact 时为脱敏文本，warn/allow 时为原文",
  })
  output: string;

  @ApiProperty({
    description: "出站护栏评估是否发生异常（便于可观测与降级追踪）",
  })
  evaluationFailed: boolean;

  @ApiProperty({ description: "本次生效的 failOpen 策略值" })
  failOpen: boolean;

  @ApiProperty({
    type: [GuardrailEvaluateHitDto],
    description: "命中规则明细（excerpt 已脱敏，不含原文）",
  })
  hits: GuardrailEvaluateHitDto[];

  @ApiProperty({ description: "本次评估写入 guardrail_hits 的条数" })
  persistedHitCount: number;

  @ApiPropertyOptional({
    nullable: true,
    description: "阻断 / 脱敏 / 降级原因摘要（不含原文）",
  })
  reason?: string | null;
}

/** 出站评估上下文参数。 */
export interface OutboundGuardrailContext {
  mode?: OutboundGuardrailMode;
  sessionId?: string | null;
  userId?: string | number | null;
  source?: string | null;
  /** 运行时默认 true（落 guardrail_hits）；预览接口默认 false。 */
  persistHits?: boolean;
  /** 显式覆盖 failOpen；缺省读取 guardrails.outbound.fail_open（默认 true）。 */
  failOpen?: boolean;
  /** 可选自定义 block 替代文案；缺省按 mode 返回企业出站合规拦截提示。 */
  blockedReplacement?: string;
}

/**
 * W44-2（r78 K4）：出站方向内容安全护栏服务。
 *
 * 复用 `GuardrailsService.evaluateText("output", text)`（覆盖策略表 `direction='output'`
 * 与 `direction='both'`），为模型终稿（`final_reply`）与对外通知（`external_notify`）
 * 提供统一的阻断替代、自动脱敏、告警留痕、hit 落库与可观测 failOpen 降级语义。
 */
@Injectable()
export class OutboundGuardrailService {
  private readonly logger = new Logger(OutboundGuardrailService.name);

  constructor(
    private readonly guardrails: GuardrailsService,
    @Optional()
    @InjectRepository(GuardrailHit)
    private readonly hits: Repository<GuardrailHit> | null = null,
    @Optional()
    private readonly configService: ConfigService | null = null,
    @Optional()
    private readonly moduleRef: ModuleRef | null = null,
  ) {}

  /** 评估单段出站文本（模型终稿或对外通知正文）。 */
  async evaluateOutbound(
    rawText: string,
    ctx: OutboundGuardrailContext = {},
  ): Promise<OutboundGuardrailEvaluateResultDto> {
    const mode: OutboundGuardrailMode =
      ctx.mode === "external_notify" ? "external_notify" : "final_reply";
    const original = typeof rawText === "string" ? rawText : "";
    const failOpen = await this.resolveFailOpen(ctx.failOpen);

    if (original.trim().length === 0) {
      return {
        action: "allow",
        mode,
        direction: "outbound",
        blocked: false,
        redacted: false,
        warned: false,
        output: original,
        evaluationFailed: false,
        failOpen,
        hits: [],
        persistedHitCount: 0,
        reason: null,
      };
    }

    let evaluated: Awaited<ReturnType<GuardrailsService["evaluateText"]>>;
    try {
      evaluated = await this.guardrails.evaluateText("output", original);
    } catch (err: unknown) {
      this.logger.warn(
        JSON.stringify({
          event: "guardrails.outbound.evaluation_failed",
          mode,
          direction: "outbound",
          sessionId: ctx.sessionId ?? null,
          source: normalizeHitSource(mode, ctx.source),
          failOpen,
          error: err instanceof Error ? err.message : String(err),
        }),
      );
      if (failOpen) {
        return {
          action: "allow",
          mode,
          direction: "outbound",
          blocked: false,
          redacted: false,
          warned: false,
          output: original,
          evaluationFailed: true,
          failOpen: true,
          hits: [],
          persistedHitCount: 0,
          reason: "outbound_evaluation_failed_fail_open",
        };
      }
      return {
        action: "block",
        mode,
        direction: "outbound",
        blocked: true,
        redacted: false,
        warned: false,
        output: this.blockedText(mode, ctx.blockedReplacement),
        evaluationFailed: true,
        failOpen: false,
        hits: [],
        persistedHitCount: 0,
        reason: "outbound_evaluation_failed_fail_closed",
      };
    }

    const hits = Array.isArray(evaluated?.hits) ? evaluated.hits : [];
    const action = normalizeOutboundAction(
      evaluated?.action,
      evaluated?.blocked === true,
    );
    const blocked = action === "block";
    const redacted = action === "redact";
    const warned = action === "warn";

    const shouldPersist = ctx.persistHits ?? true;
    const persistedHitCount =
      shouldPersist && hits.length > 0
        ? await this.persistHits(hits, mode, ctx)
        : 0;

    const ruleLabels = uniqueClamped(hits.map((h) => h.ruleLabel));
    const policyNames = uniqueClamped(hits.map((h) => h.policyName));

    if (blocked || redacted || warned) {
      this.logger.warn(
        JSON.stringify({
          event: blocked
            ? "guardrails.outbound.blocked"
            : redacted
              ? "guardrails.outbound.redacted"
              : "guardrails.outbound.warned",
          mode,
          direction: "outbound",
          action,
          sessionId: ctx.sessionId ?? null,
          source: normalizeHitSource(mode, ctx.source),
          hitCount: hits.length,
          persistedHitCount,
          policyNames,
          ruleLabels,
        }),
      );
    }

    const output = blocked
      ? this.blockedText(mode, ctx.blockedReplacement)
      : redacted
        ? typeof evaluated?.output === "string"
          ? evaluated.output
          : original
        : original;

    const reason = blocked
      ? `命中出站阻断策略（${ruleLabels.join("、") || "企业出站合规策略"}）`
      : redacted
        ? `命中出站脱敏策略，已自动脱敏（${ruleLabels.join("、") || "敏感内容脱敏"}）`
        : warned
          ? `命中出站告警/审计策略，已放行并留痕（${ruleLabels.join("、") || "合规告警"}）`
          : null;

    return {
      action,
      mode,
      direction: "outbound",
      blocked,
      redacted,
      warned,
      output,
      evaluationFailed: false,
      failOpen,
      hits,
      persistedHitCount,
      reason,
    };
  }

  /** HTTP 预览入口：默认不落库（`persist=true` 才写 guardrail_hits）。 */
  evaluatePreview(
    user: AuthUser | null | undefined,
    dto: EvaluateOutboundGuardrailDto,
  ): Promise<OutboundGuardrailEvaluateResultDto> {
    return this.evaluateOutbound(dto.text, {
      mode: dto.mode ?? "final_reply",
      userId: user?.id ?? null,
      source: "evaluate_preview",
      persistHits: dto.persist === true,
      failOpen: dto.failOpen,
    });
  }

  /** 解析当前生效的 failOpen 策略（调用方覆写 > SystemConfig > ConfigService > 默认 true）。 */
  async resolveFailOpen(override?: boolean): Promise<boolean> {
    if (typeof override === "boolean") return override;

    const systemConfig = this.resolveSystemConfig();
    if (systemConfig) {
      try {
        const row = await systemConfig.findOne(OUTBOUND_FAIL_OPEN_CONFIG_KEY);
        const parsed = parseBooleanSetting(row?.value);
        if (parsed !== null) return parsed;
      } catch {
        // 缺键（CONFIG_ITEM_NOT_FOUND）或配置库抖动时回退本地配置与默认值。
      }
    }

    const fromConfig =
      parseBooleanSetting(
        this.configService?.get<unknown>(OUTBOUND_FAIL_OPEN_CONFIG_KEY),
      ) ??
      parseBooleanSetting(
        this.configService?.get<unknown>(OUTBOUND_FAIL_OPEN_ENV_KEY),
      );
    if (fromConfig !== null) return fromConfig;

    return DEFAULT_OUTBOUND_FAIL_OPEN;
  }

  private resolveSystemConfig(): SystemConfigService | null {
    if (!this.moduleRef) return null;
    try {
      return this.moduleRef.get(SystemConfigService, { strict: false }) ?? null;
    } catch {
      return null;
    }
  }

  private blockedText(
    mode: OutboundGuardrailMode,
    customReplacement?: string,
  ): string {
    if (
      typeof customReplacement === "string" &&
      customReplacement.trim().length > 0
    ) {
      return customReplacement.trim();
    }
    return mode === "external_notify"
      ? DEFAULT_BLOCKED_EXTERNAL_NOTIFY_TEXT
      : DEFAULT_BLOCKED_FINAL_REPLY_TEXT;
  }

  private async persistHits(
    hits: ReadonlyArray<GuardrailEvaluateHitDto>,
    mode: OutboundGuardrailMode,
    ctx: OutboundGuardrailContext,
  ): Promise<number> {
    if (!this.hits) return 0;
    try {
      const createdAt = new Date();
      const source = normalizeHitSource(mode, ctx.source);
      const userId = normalizeUserId(ctx.userId);
      const entities = hits.map((hit) =>
        this.hits!.create({
          policyId: normalizeUuidOrNull(hit.policyId),
          policyName: clampString(
            hit.policyName || "unknown",
            MAX_POLICY_NAME_LENGTH,
          ),
          // 落库遵循 chk_guardrail_hits_direction CHECK ('input','output','both')
          direction: "output",
          // 落库遵循 chk_guardrail_hits_action CHECK ('block','redact','flag')
          action: normalizePersistedHitAction(hit.action),
          ruleLabel: clampString(
            hit.ruleLabel || "outbound_rule",
            MAX_RULE_LABEL_STORAGE_LENGTH,
          ),
          excerpt: clampString(
            hit.excerpt || DEFAULT_REDACTION,
            MAX_EXCERPT_LENGTH,
          ),
          userId,
          source,
          createdAt,
        }),
      );
      await this.hits.save(entities);
      return entities.length;
    } catch (err: unknown) {
      this.logger.warn(
        JSON.stringify({
          event: "guardrails.outbound.hit_persist_failed",
          mode,
          direction: "outbound",
          sessionId: ctx.sessionId ?? null,
          hitCount: hits.length,
          error: err instanceof Error ? err.message : String(err),
        }),
      );
      return 0;
    }
  }
}
