// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1239 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { Injectable, Logger, Optional } from "@nestjs/common";
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { InjectRepository } from "@nestjs/typeorm";
import {
  IsBoolean,
  IsIn,
  IsObject,
  IsOptional,
  IsString,
  MaxLength,
  Validate,
  ValidatorConstraint,
  type ValidatorConstraintInterface,
} from "class-validator";
import { Repository } from "typeorm";

import { AppError } from "../../common/errors/app-error";
import { SecretsCryptoService } from "../../common/secrets/secrets-crypto.service";
import { RuntimeSecretScrubber } from "../../common/utils/runtime-secret-scrubber.util";
import { isEncryptedSecret } from "../../common/utils/secret-crypto.util";
import { InboundTriggerRuleEvalDto } from "./dto/inbound-trigger.dto";
import { InboundTriggerDelivery } from "./entities/inbound-trigger-delivery.entity";
import { InboundTrigger } from "./entities/inbound-trigger.entity";
import {
  buildPayloadSummary,
  evaluateMatchRules,
  readHeaderValue,
  renderTriggerPrompt,
  resolveDedupKey,
  verifyAndExtractInboundEvent,
} from "./inbound-trigger-adapters";
import {
  INBOUND_TRIGGER_ACTIVE_SESSION_LOOKBACK_MS,
  INBOUND_TRIGGER_MAX_PAYLOAD_BYTES,
  INBOUND_TRIGGER_SESSION_STRATEGIES,
  INBOUND_TRIGGER_SOURCE_TYPES,
  INBOUND_TRIGGER_TARGET_KINDS,
  type InboundTriggerSessionStrategy,
  type InboundTriggerSourceType,
  type InboundTriggerTargetKind,
} from "./inbound-trigger.types";

/**
 * 入站 Webhook 触发器离线签名模拟器（只读演练，零落库、零派发）。
 *
 * 复用 `inbound-trigger-adapters.ts` 全部现有纯函数（验签/提取、规则匹配、去重键解析、
 * 提示词渲染、载荷摘要），并复用 `RuntimeSecretScrubber` 对最终提示词及诊断明细做兜底脱敏。
 */

export const INBOUND_SIMULATION_STAGES = [
  "enabled_check",
  "signature_check",
  "filter_match",
  "dedupe_coalesce_preview",
  "prompt_render",
] as const;
export type InboundSimulationStage = (typeof INBOUND_SIMULATION_STAGES)[number];

export const INBOUND_SIMULATION_STAGE_STATUSES = [
  "pass",
  "warn",
  "fail",
  "skipped",
] as const;
export type InboundSimulationStageStatus =
  (typeof INBOUND_SIMULATION_STAGE_STATUSES)[number];

export const INBOUND_SIMULATION_CONFLICT_KINDS = [
  "none",
  "delivery_id_deduplicated",
  "coalesce_window",
  "active_session_steer",
] as const;
export type InboundSimulationConflictKind =
  (typeof INBOUND_SIMULATION_CONFLICT_KINDS)[number];

const MAX_SIMULATED_HEADER_COUNT = 64;
const MAX_SIMULATED_HEADER_KEY_LENGTH = 128;
const MAX_SIMULATED_HEADER_VALUE_LENGTH = 4096;

const FORBIDDEN_HEADER_KEYS: ReadonlySet<string> = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

/** 仅用于 skipSignatureCheck=true 时复用适配器元数据提取的哨兵值（绝不参与真实秘钥比对）。 */
const SKIP_SIGNATURE_SENTINEL = "__simulation_skip_signature__";

@ValidatorConstraint({ name: "isStringHeaderMap", async: false })
class IsStringHeaderMapConstraint implements ValidatorConstraintInterface {
  validate(value: unknown): boolean {
    if (value === undefined || value === null) return true;
    if (typeof value !== "object" || Array.isArray(value)) return false;
    const entries = Object.entries(value as Record<string, unknown>);
    if (entries.length > MAX_SIMULATED_HEADER_COUNT) return false;
    for (const [k, v] of entries) {
      if (
        !k ||
        k.length > MAX_SIMULATED_HEADER_KEY_LENGTH ||
        FORBIDDEN_HEADER_KEYS.has(k)
      ) {
        return false;
      }
      if (
        typeof v !== "string" ||
        v.length > MAX_SIMULATED_HEADER_VALUE_LENGTH
      ) {
        return false;
      }
    }
    return true;
  }

  defaultMessage(): string {
    return `headers 必须为键长 <= ${MAX_SIMULATED_HEADER_KEY_LENGTH}、值类型为字符串且不超过 ${MAX_SIMULATED_HEADER_COUNT} 项的键值对象`;
  }
}

// ── 请求 DTO ────────────────────────────────────────────────────────────────

export class SimulateInboundTriggerDto {
  @ApiProperty({
    type: Object,
    description: "模拟入站 Webhook JSON 正文载荷",
    example: {
      action: "opened",
      repository: { full_name: "acme/payments-service" },
      pull_request: { number: 418, title: "fix: harden webhook check" },
    },
  })
  @IsObject()
  payload: Record<string, unknown>;

  @ApiPropertyOptional({
    type: Object,
    description:
      "模拟 HTTP 请求头（大小写无关），如 x-github-event / x-gitlab-token / x-hub-signature-256 / x-acf-signature",
    example: {
      "x-github-event": "pull_request",
      "x-github-delivery": "sample-gh-pr-0001",
    },
  })
  @IsOptional()
  @IsObject()
  @Validate(IsStringHeaderMapConstraint)
  headers?: Record<string, string>;

  @ApiPropertyOptional({
    default: true,
    description:
      "是否跳过签名校验（默认 true，便于免手工算 HMAC 先验证路由与模板；传 false 时按触发器真实密钥恒时验签，绝不回传 secret 明文）",
  })
  @IsOptional()
  @IsBoolean()
  skipSignatureCheck?: boolean;

  @ApiPropertyOptional({
    maxLength: INBOUND_TRIGGER_MAX_PAYLOAD_BYTES,
    description:
      "可选原始请求体字符串；当 skipSignatureCheck=false 且外部签名基于特定格式 JSON 原始字节计算时可显式传入，省略时默认对 JSON.stringify(payload) 的 UTF-8 字节验签",
  })
  @IsOptional()
  @IsString()
  @MaxLength(INBOUND_TRIGGER_MAX_PAYLOAD_BYTES)
  rawBody?: string;
}

export class ListSamplePayloadsQueryDto {
  @ApiPropertyOptional({
    enum: INBOUND_TRIGGER_SOURCE_TYPES,
    description: "可选按事件源类型过滤模拟样例",
  })
  @IsOptional()
  @IsIn([...INBOUND_TRIGGER_SOURCE_TYPES])
  sourceType?: InboundTriggerSourceType;
}

// ── 响应 DTO ────────────────────────────────────────────────────────────────

export class SimulateTriggerSummaryDto {
  @ApiProperty({ format: "uuid" })
  id: string;

  @ApiProperty()
  name: string;

  @ApiProperty({ enum: INBOUND_TRIGGER_SOURCE_TYPES })
  sourceType: InboundTriggerSourceType;

  @ApiProperty()
  enabled: boolean;

  @ApiProperty({
    format: "uuid",
    nullable: true,
    description:
      "目标数字员工 UUID（当 targetKind=employee 时等于 targetId，targetKind=task 时为 null）",
  })
  targetEmployeeId: string | null;

  @ApiProperty({ enum: INBOUND_TRIGGER_TARGET_KINDS })
  targetKind: InboundTriggerTargetKind;

  @ApiProperty({ format: "uuid" })
  targetId: string;

  @ApiProperty({ enum: INBOUND_TRIGGER_SESSION_STRATEGIES })
  sessionStrategy: InboundTriggerSessionStrategy;

  @ApiProperty()
  coalesceWindowSec: number;
}

export class SimulateStageResultDto {
  @ApiProperty({ enum: INBOUND_SIMULATION_STAGES })
  stage: InboundSimulationStage;

  @ApiProperty({ enum: INBOUND_SIMULATION_STAGE_STATUSES })
  status: InboundSimulationStageStatus;

  @ApiProperty({ description: "当前模拟阶段的诊断明细（已脱敏，不含密钥）" })
  detail: string;
}

export class SimulateCoalesceConflictDto {
  @ApiProperty({
    description:
      "是否在近期窗口内命中重复投递 ID 或同 dedupKey 风暴合并抑制（为 true 时真实入站不会重新派发）",
  })
  hasConflict: boolean;

  @ApiProperty({
    enum: INBOUND_SIMULATION_CONFLICT_KINDS,
    description:
      "冲突或会话复用类型：none | delivery_id_deduplicated | coalesce_window | active_session_steer",
  })
  conflictKind: InboundSimulationConflictKind;

  @ApiProperty({
    format: "uuid",
    nullable: true,
    description: "命中的历史投递流水记录 UUID",
  })
  matchedDeliveryRecordId: string | null;

  @ApiProperty({
    format: "uuid",
    nullable: true,
    description: "可合并或可复用的近期活跃会话 UUID（只读查询）",
  })
  activeSessionId: string | null;

  @ApiProperty({
    format: "date-time",
    nullable: true,
    description: "命中历史投递记录的接收时间",
  })
  matchedReceivedAt: string | null;

  @ApiProperty({ description: "触发器当前配置的合并窗口时长（秒）" })
  windowSec: number;

  @ApiProperty({
    nullable: true,
    description: "合并窗口预计剩余冷却秒数（仅 coalesce_window 时返回）",
  })
  remainingWindowSec: number | null;
}

export class SimulateSideEffectsDto {
  @ApiProperty({ example: false, default: false })
  sessionCreated: false;

  @ApiProperty({ example: 0, default: 0 })
  databaseMutations: 0;
}

export class InboundTriggerSimulationResultDto {
  @ApiProperty({ type: SimulateTriggerSummaryDto })
  trigger: SimulateTriggerSummaryDto;

  @ApiProperty({
    description:
      "综合判定：在当前配置与模拟输入下，真实入站是否会进入最终派发阶段",
  })
  wouldDispatch: boolean;

  @ApiProperty({
    type: [SimulateStageResultDto],
    description:
      "五阶段离线模拟流水线结果：enabled_check → signature_check → filter_match → dedupe_coalesce_preview → prompt_render",
  })
  stages: SimulateStageResultDto[];

  @ApiProperty({
    description:
      "渲染后的最终提示词（经 RuntimeSecretScrubber 兜底擦除动态/静态敏感信息）",
  })
  renderedPrompt: string;

  @ApiProperty({
    nullable: true,
    description: "按触发器 dedupKeyPath 与适配器默认值解析出的去重键",
  })
  computedDedupeKey: string | null;

  @ApiProperty({ type: SimulateCoalesceConflictDto })
  coalesceConflict: SimulateCoalesceConflictDto;

  @ApiProperty({ type: SimulateSideEffectsDto })
  sideEffects: SimulateSideEffectsDto;

  @ApiProperty({
    nullable: true,
    description: "从模拟请求头中提取的投递幂等 ID",
  })
  deliveryId: string | null;

  @ApiProperty({
    nullable: true,
    description: "从模拟请求头或载荷中提取的事件类型",
  })
  eventType: string | null;

  @ApiProperty({
    type: [InboundTriggerRuleEvalDto],
    description: "逐条过滤规则评估明细",
  })
  ruleResults: InboundTriggerRuleEvalDto[];

  @ApiProperty({
    type: Object,
    description: "有界载荷摘要预览",
  })
  payloadSummary: Record<string, unknown>;
}

export class InboundTriggerSamplePayloadItemDto {
  @ApiProperty({ example: "github_pull_request" })
  id: string;

  @ApiProperty({ enum: INBOUND_TRIGGER_SOURCE_TYPES })
  sourceType: InboundTriggerSourceType;

  @ApiProperty({ example: "pull_request" })
  eventKey: string;

  @ApiProperty({ example: "GitHub Pull Request (opened)" })
  label: string;

  @ApiProperty({
    example: "GitHub PR 创建事件，适用于自动代码评审、变更风险分析触发器",
  })
  description: string;

  @ApiProperty({
    example: "x-hub-signature-256 (sha256=<HMAC-SHA256>)",
    description: "正式入站验签使用的请求头及格式提示",
  })
  signatureHeader: string;

  @ApiProperty({
    type: Object,
    description: "建议填充的模拟 HTTP 请求头",
  })
  headers: Record<string, string>;

  @ApiProperty({
    type: Object,
    description: "标准 Webhook JSON 模拟载荷",
  })
  payload: Record<string, unknown>;
}

export class InboundTriggerSamplePayloadsResponseDto {
  @ApiProperty({ type: [InboundTriggerSamplePayloadItemDto] })
  items: InboundTriggerSamplePayloadItemDto[];

  @ApiProperty({
    type: Object,
    description:
      "按 sourceType 分组的标准样例映射（github / gitlab / alertmanager / hmac_generic）",
  })
  bySourceType: Record<
    InboundTriggerSourceType,
    InboundTriggerSamplePayloadItemDto[]
  >;
}

// ── 标准模拟样例目录（4 类事件源、7 组预设，纯只读数据） ─────────────────────

const SAMPLE_PAYLOAD_CATALOG: readonly InboundTriggerSamplePayloadItemDto[] = [
  {
    id: "github_push",
    sourceType: "github",
    eventKey: "push",
    label: "GitHub Push (main)",
    description: "GitHub 主分支代码推送事件，适用于发布前检查或变更巡检触发器",
    signatureHeader: "x-hub-signature-256 (sha256=<HMAC-SHA256>)",
    headers: {
      "content-type": "application/json",
      "x-github-event": "push",
      "x-github-delivery": "sample-gh-push-0001",
      "x-hub-signature-256": "sha256=<HMAC-SHA256-HEX-OF-RAW-BODY>",
    },
    payload: {
      ref: "refs/heads/main",
      before: "9f3c10a8b2",
      after: "c7d4e91f03",
      repository: {
        full_name: "acme/payments-service",
        default_branch: "main",
        html_url: "https://github.com/acme/payments-service",
      },
      pusher: {
        name: "release-bot",
        email: "release-bot@acme.example",
      },
      sender: {
        login: "release-bot",
      },
      head_commit: {
        id: "c7d4e91f03",
        message: "fix(checkout): guard against duplicate idempotency keys",
        url: "https://github.com/acme/payments-service/commit/c7d4e91f03",
        author: {
          name: "Alice Chen",
          username: "alice-chen",
        },
      },
      commits: [
        {
          id: "c7d4e91f03",
          message: "fix(checkout): guard against duplicate idempotency keys",
          modified: ["src/checkout/idempotency.ts"],
        },
      ],
    },
  },
  {
    id: "github_pull_request",
    sourceType: "github",
    eventKey: "pull_request",
    label: "GitHub Pull Request (opened)",
    description: "GitHub PR 创建事件，适用于自动代码评审与安全基线检查触发器",
    signatureHeader: "x-hub-signature-256 (sha256=<HMAC-SHA256>)",
    headers: {
      "content-type": "application/json",
      "x-github-event": "pull_request",
      "x-github-delivery": "sample-gh-pr-0001",
      "x-hub-signature-256": "sha256=<HMAC-SHA256-HEX-OF-RAW-BODY>",
    },
    payload: {
      action: "opened",
      number: 418,
      repository: {
        full_name: "acme/payments-service",
        default_branch: "main",
        html_url: "https://github.com/acme/payments-service",
      },
      pull_request: {
        number: 418,
        title: "fix: harden webhook signature verification",
        state: "open",
        draft: false,
        html_url: "https://github.com/acme/payments-service/pull/418",
        head: { ref: "fix/webhook-signature" },
        base: { ref: "main" },
        user: { login: "alice-chen" },
      },
      sender: {
        login: "alice-chen",
      },
    },
  },
  {
    id: "github_issues",
    sourceType: "github",
    eventKey: "issues",
    label: "GitHub Issues (opened)",
    description: "GitHub Issue 新建事件，适用于缺陷分诊、根因初判与自动建单",
    signatureHeader: "x-hub-signature-256 (sha256=<HMAC-SHA256>)",
    headers: {
      "content-type": "application/json",
      "x-github-event": "issues",
      "x-github-delivery": "sample-gh-issue-0001",
      "x-hub-signature-256": "sha256=<HMAC-SHA256-HEX-OF-RAW-BODY>",
    },
    payload: {
      action: "opened",
      repository: {
        full_name: "acme/payments-service",
        default_branch: "main",
      },
      issue: {
        number: 1092,
        title: "Settlement job retries stall after Redis failover",
        state: "open",
        html_url: "https://github.com/acme/payments-service/issues/1092",
        labels: [{ name: "bug" }, { name: "priority:high" }],
        body: "Observed retry queue stalling for 12 minutes right after sentinel failover.",
        user: { login: "oncall-engineer" },
      },
      sender: {
        login: "oncall-engineer",
      },
    },
  },
  {
    id: "gitlab_merge_request",
    sourceType: "gitlab",
    eventKey: "merge_request",
    label: "GitLab Merge Request (open)",
    description: "GitLab MR 打开/更新事件，适用于代码规范审核与回归影响分析",
    signatureHeader: "x-gitlab-token (<TRIGGER_SIGNING_SECRET>)",
    headers: {
      "content-type": "application/json",
      "x-gitlab-event": "Merge Request Hook",
      "x-gitlab-event-uuid": "sample-gl-mr-0001",
      "x-gitlab-token": "<YOUR_TRIGGER_SIGNING_SECRET>",
    },
    payload: {
      object_kind: "merge_request",
      event_type: "merge_request",
      user: {
        username: "bob-li",
        name: "Bob Li",
      },
      project: {
        path_with_namespace: "platform/billing-api",
        web_url: "https://gitlab.example.com/platform/billing-api",
        default_branch: "main",
      },
      object_attributes: {
        iid: 274,
        title: "feat(invoice): add currency rounding guard",
        action: "open",
        state: "opened",
        source_branch: "feat/currency-rounding",
        target_branch: "main",
        url: "https://gitlab.example.com/platform/billing-api/-/merge_requests/274",
      },
    },
  },
  {
    id: "gitlab_pipeline",
    sourceType: "gitlab",
    eventKey: "pipeline",
    label: "GitLab Pipeline (failed)",
    description:
      "GitLab CI 流水线失败事件，适用于自动拉取日志与定位编译/单测根因",
    signatureHeader: "x-gitlab-token (<TRIGGER_SIGNING_SECRET>)",
    headers: {
      "content-type": "application/json",
      "x-gitlab-event": "Pipeline Hook",
      "x-gitlab-event-uuid": "sample-gl-pipeline-0001",
      "x-gitlab-token": "<YOUR_TRIGGER_SIGNING_SECRET>",
    },
    payload: {
      object_kind: "pipeline",
      project: {
        path_with_namespace: "platform/billing-api",
        web_url: "https://gitlab.example.com/platform/billing-api",
      },
      object_attributes: {
        id: 90215,
        ref: "main",
        status: "failed",
        stages: ["build", "test", "deploy"],
        duration: 142,
      },
      commit: {
        id: "c8f1a20e4d",
        message: "chore: bump dependency lockfile",
        url: "https://gitlab.example.com/platform/billing-api/-/commit/c8f1a20e4d",
      },
    },
  },
  {
    id: "alertmanager_firing",
    sourceType: "alertmanager",
    eventKey: "firing",
    label: "Alertmanager Firing (critical)",
    description:
      "Prometheus Alertmanager v4 触发中告警，默认优先按 groupKey 进行风暴合并",
    signatureHeader:
      "x-acf-signature (sha256=<HMAC-SHA256>) 或 authorization (Bearer <SECRET>)",
    headers: {
      "content-type": "application/json",
      "x-acf-delivery-id": "sample-am-firing-0001",
      "x-acf-signature": "sha256=<HMAC-SHA256-HEX-OF-RAW-BODY>",
    },
    payload: {
      version: "4",
      groupKey: '{}:{alertname="HighErrorRate",service="checkout-api"}',
      status: "firing",
      receiver: "autocodeflow-sre",
      externalURL: "https://alertmanager.example.com",
      commonLabels: {
        alertname: "HighErrorRate",
        severity: "critical",
        service: "checkout-api",
        env: "prod",
      },
      commonAnnotations: {
        summary: "5xx error rate exceeded 5% for 5m on checkout-api",
        description:
          "HTTP 5xx ratio reached 7.8% across checkout-api pods in prod-cn-east.",
      },
      alerts: [
        {
          status: "firing",
          labels: {
            alertname: "HighErrorRate",
            severity: "critical",
            service: "checkout-api",
            instance: "checkout-api-7d9c",
          },
          annotations: {
            summary: "5xx error rate exceeded 5% for 5m on checkout-api",
          },
        },
      ],
    },
  },
  {
    id: "hmac_generic_deployment_failed",
    sourceType: "hmac_generic",
    eventKey: "deployment.failed",
    label: "Generic HMAC (deployment.failed)",
    description:
      "通用 HMAC-SHA256 业务事件样例，适用于内部发布平台、工单系统或自定义 Webhook",
    signatureHeader: "x-acf-signature (sha256=<HMAC-SHA256>)",
    headers: {
      "content-type": "application/json",
      "x-acf-event-type": "deployment.failed",
      "x-acf-delivery-id": "sample-hmac-0001",
      "x-acf-signature": "sha256=<HMAC-SHA256-HEX-OF-RAW-BODY>",
    },
    payload: {
      event: "deployment.failed",
      environment: "production",
      service: "order-worker",
      releaseId: "rel-20261226-04",
      severity: "high",
      summary: "Canary health check timed out after 120s",
      timestamp: "2026-12-26T18:30:00Z",
    },
  },
];

// ── 纯辅助函数 ──────────────────────────────────────────────────────────────

function sanitizeSimulatedHeaders(
  rawHeaders: Record<string, string> | undefined,
): Record<string, string> {
  const out: Record<string, string> = {};
  if (!rawHeaders || typeof rawHeaders !== "object") return out;
  let count = 0;
  for (const [key, value] of Object.entries(rawHeaders)) {
    if (count >= MAX_SIMULATED_HEADER_COUNT) break;
    if (!key || FORBIDDEN_HEADER_KEYS.has(key)) continue;
    if (typeof value !== "string") continue;
    out[key.slice(0, MAX_SIMULATED_HEADER_KEY_LENGTH)] = value.slice(
      0,
      MAX_SIMULATED_HEADER_VALUE_LENGTH,
    );
    count += 1;
  }
  return out;
}

function buildSimulationRawBody(
  payload: Record<string, unknown>,
  explicitRawBody?: string,
): Buffer {
  if (typeof explicitRawBody === "string") {
    return Buffer.from(explicitRawBody, "utf8");
  }
  return Buffer.from(JSON.stringify(payload ?? {}), "utf8");
}

function expectedSignatureHint(sourceType: InboundTriggerSourceType): string {
  switch (sourceType) {
    case "github":
      return "X-Hub-Signature-256 (sha256=<64-hex>)";
    case "gitlab":
      return "X-Gitlab-Token";
    case "alertmanager":
      return "X-ACF-Signature (sha256=<64-hex>) 或 Authorization: Bearer <secret>";
    case "hmac_generic":
      return "X-ACF-Signature (sha256=<64-hex>)";
  }
}

function describeVerifiedMechanism(
  sourceType: InboundTriggerSourceType,
  headers: Record<string, string>,
): string {
  switch (sourceType) {
    case "github":
      return "GitHub HMAC-SHA256（X-Hub-Signature-256）恒时校验通过";
    case "gitlab":
      return "GitLab 共享令牌（X-Gitlab-Token）恒时校验通过";
    case "alertmanager":
      return readHeaderValue(headers, "x-acf-signature")
        ? "Alertmanager HMAC-SHA256（X-ACF-Signature）恒时校验通过"
        : "Alertmanager Bearer Token（Authorization）恒时校验通过";
    case "hmac_generic":
      return "Generic HMAC-SHA256（X-ACF-Signature）恒时校验通过";
  }
}

function describeSignatureFailure(
  sourceType: InboundTriggerSourceType,
  failureReason: string | undefined,
): string {
  const hint = expectedSignatureHint(sourceType);
  switch (failureReason) {
    case "missing_signature":
      return `签名校验失败（missing_signature）：缺少签名头，请提供 ${hint}`;
    case "malformed_signature":
      return `签名校验失败（malformed_signature）：签名格式须为 sha256=<64位十六进制>（${hint}）`;
    case "signature_mismatch":
      return `签名校验失败（signature_mismatch）：HMAC-SHA256 摘要不匹配，请确认请求体字节与触发器签名密钥一致`;
    case "no_raw_body":
      return "签名校验失败（no_raw_body）：无法构造原始请求体字节";
    case "missing_gitlab_token":
      return "签名校验失败（missing_gitlab_token）：缺少 X-Gitlab-Token 请求头";
    case "token_mismatch":
      return "签名校验失败（token_mismatch）：X-Gitlab-Token 与触发器密钥不匹配";
    case "missing_auth":
      return `签名校验失败（missing_auth）：缺少鉴权头，请提供 ${hint}`;
    case "bearer_mismatch":
      return "签名校验失败（bearer_mismatch）：Authorization Bearer 令牌与触发器密钥不匹配";
    case "empty_secret":
      return "签名校验失败（empty_secret）：触发器密钥为空";
    default:
      return `签名校验失败（${failureReason ?? "invalid"}）：请核对 ${hint}`;
  }
}

function registerSensitiveHeadersInScrubber(
  scrubber: RuntimeSecretScrubber,
  headers: Record<string, string>,
): void {
  const gitlabToken = readHeaderValue(headers, "x-gitlab-token");
  if (gitlabToken) {
    scrubber.remember(gitlabToken);
  }
  const auth = readHeaderValue(headers, "authorization");
  if (auth) {
    const bearerMatch = /^Bearer\s+(.+)$/i.exec(auth);
    if (bearerMatch?.[1]) {
      scrubber.remember(bearerMatch[1].trim());
    }
  }
}

function cloneSampleItem(
  item: InboundTriggerSamplePayloadItemDto,
): InboundTriggerSamplePayloadItemDto {
  return {
    ...item,
    headers: { ...item.headers },
    payload: JSON.parse(JSON.stringify(item.payload)) as Record<
      string,
      unknown
    >,
  };
}

function scrubUnknownStrings(
  value: unknown,
  scrubber: RuntimeSecretScrubber,
): unknown {
  if (typeof value === "string") {
    return scrubber.scrub(value);
  }
  if (Array.isArray(value)) {
    return value.map((item) => scrubUnknownStrings(item, scrubber));
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = scrubUnknownStrings(v, scrubber);
    }
    return out;
  }
  return value;
}

// ── 服务实现 ────────────────────────────────────────────────────────────────

@Injectable()
export class InboundTriggerSimulatorService {
  private readonly logger = new Logger(InboundTriggerSimulatorService.name);

  constructor(
    @InjectRepository(InboundTrigger)
    private readonly triggerRepo: Repository<InboundTrigger>,
    @InjectRepository(InboundTriggerDelivery)
    private readonly deliveryRepo: Repository<InboundTriggerDelivery>,
    @Optional()
    private readonly secretsCrypto?: SecretsCryptoService,
  ) {}

  /**
   * 返回 4 类标准 Webhook 模拟样例（含建议 headers 与 payload），支持按 `sourceType` 过滤。
   */
  getSamplePayloads(
    sourceType?: InboundTriggerSourceType,
  ): InboundTriggerSamplePayloadsResponseDto {
    const filtered = sourceType
      ? SAMPLE_PAYLOAD_CATALOG.filter((item) => item.sourceType === sourceType)
      : SAMPLE_PAYLOAD_CATALOG;

    const items = filtered.map(cloneSampleItem);
    const bySourceType: Record<
      InboundTriggerSourceType,
      InboundTriggerSamplePayloadItemDto[]
    > = {
      github: [],
      gitlab: [],
      alertmanager: [],
      hmac_generic: [],
    };
    for (const item of items) {
      bySourceType[item.sourceType].push(item);
    }

    return { items, bySourceType };
  }

  /**
   * 5 阶段入站触发器离线签名模拟演练：
   * `enabled_check` → `signature_check` → `filter_match` → `dedupe_coalesce_preview` → `prompt_render`
   *
   * 强约束：
   *  - 严格只读：绝不向任何表写入，绝不创建会话，绝不调用真实派发端口；
   *  - 绝不回传触发器密钥明文；`skipSignatureCheck=true` 时甚至不读取 `secret_encrypted` 列；
   *  - 最终渲染提示词与诊断明细均经 `RuntimeSecretScrubber` 兜底脱敏。
   */
  async simulate(
    triggerId: string,
    dto: SimulateInboundTriggerDto,
  ): Promise<InboundTriggerSimulationResultDto> {
    const skipSignatureCheck = dto.skipSignatureCheck ?? true;
    const trigger = await this.loadTriggerReadOnly(
      triggerId,
      !skipSignatureCheck,
    );
    if (!trigger) {
      throw new AppError("STATUS_NOT_FOUND", {
        detail: `Inbound trigger ${triggerId} not found`,
      });
    }

    const scrubber = new RuntimeSecretScrubber();
    const headers = sanitizeSimulatedHeaders(dto.headers);
    const payload = dto.payload ?? {};
    const rawBody = buildSimulationRawBody(payload, dto.rawBody);

    // ── Stage 1: enabled_check ──────────────────────────────────────────────
    const enabledPassed = Boolean(trigger.enabled);
    const enabledStage: SimulateStageResultDto = {
      stage: "enabled_check",
      status: enabledPassed ? "pass" : "fail",
      detail: enabledPassed
        ? "触发器已启用，允许接收外部入站事件"
        : "触发器当前处于停用状态，真实入站请求会被 401 拒绝",
    };

    // ── Stage 2: signature_check（复用 verifyAndExtractInboundEvent） ───────
    let signaturePassedOrSkipped = false;
    let signatureStage: SimulateStageResultDto;
    let adapterDeliveryId: string | null = null;
    let adapterDefaultDedupKey: string | null = null;
    let adapterEventType: string | null = null;
    let decryptedSecretForGuard: string | null = null;

    if (skipSignatureCheck) {
      const metadataOnly = verifyAndExtractInboundEvent(trigger.sourceType, {
        rawBody,
        headers,
        payload,
        secret: SKIP_SIGNATURE_SENTINEL,
      });
      adapterDeliveryId = metadataOnly.deliveryId;
      adapterDefaultDedupKey = metadataOnly.defaultDedupKey;
      adapterEventType = metadataOnly.eventType;
      signaturePassedOrSkipped = true;
      signatureStage = {
        stage: "signature_check",
        status: "skipped",
        detail: `已跳过签名校验（skipSignatureCheck=true）；正式投递将校验 ${expectedSignatureHint(trigger.sourceType)}`,
      };
    } else {
      registerSensitiveHeadersInScrubber(scrubber, headers);
      const secretResult = this.resolveTriggerSecretForVerify(trigger);
      if (secretResult.secret === null) {
        // 即使密钥不可用，仍复用适配器抽取 deliveryId / eventType / defaultDedupKey，保证后续诊断完整
        const metadataFallback = verifyAndExtractInboundEvent(
          trigger.sourceType,
          {
            rawBody,
            headers,
            payload,
            secret: SKIP_SIGNATURE_SENTINEL,
          },
        );
        adapterDeliveryId = metadataFallback.deliveryId;
        adapterDefaultDedupKey = metadataFallback.defaultDedupKey;
        adapterEventType = metadataFallback.eventType;
        signaturePassedOrSkipped = false;
        signatureStage = {
          stage: "signature_check",
          status: "fail",
          detail: secretResult.errorDetail,
        };
      } else {
        decryptedSecretForGuard = secretResult.secret;
        scrubber.remember(secretResult.secret);
        const verifiedResult = verifyAndExtractInboundEvent(
          trigger.sourceType,
          {
            rawBody,
            headers,
            payload,
            secret: secretResult.secret,
          },
        );
        adapterDeliveryId = verifiedResult.deliveryId;
        adapterDefaultDedupKey = verifiedResult.defaultDedupKey;
        adapterEventType = verifiedResult.eventType;
        signaturePassedOrSkipped = verifiedResult.verified;
        signatureStage = {
          stage: "signature_check",
          status: verifiedResult.verified ? "pass" : "fail",
          detail: verifiedResult.verified
            ? describeVerifiedMechanism(trigger.sourceType, headers)
            : describeSignatureFailure(
                trigger.sourceType,
                verifiedResult.failureReason,
              ),
        };
      }
    }

    // ── Stage 3: filter_match（复用 evaluateMatchRules） ────────────────────
    const rules = Array.isArray(trigger.matchRules) ? trigger.matchRules : [];
    const evalResult = evaluateMatchRules(payload, rules);
    const ruleResults: InboundTriggerRuleEvalDto[] = evalResult.results.map(
      (item) => ({
        path: item.rule.path,
        op: item.rule.op,
        ...(item.rule.value !== undefined ? { value: item.rule.value } : {}),
        matched: item.matched,
        actualPreview:
          item.actualPreview !== null
            ? scrubber.scrub(item.actualPreview)
            : null,
      }),
    );

    let filterStage: SimulateStageResultDto;
    if (rules.length === 0) {
      filterStage = {
        stage: "filter_match",
        status: "pass",
        detail: "未配置过滤规则，默认放行全部入站载荷",
      };
    } else if (evalResult.matched) {
      filterStage = {
        stage: "filter_match",
        status: "pass",
        detail: `全部 ${rules.length} 条过滤规则匹配通过`,
      };
    } else {
      const failedDesc = evalResult.results
        .filter((item) => !item.matched)
        .slice(0, 5)
        .map((item) => `${item.rule.path} (${item.rule.op})`)
        .join("、");
      const failedCount = evalResult.results.filter(
        (item) => !item.matched,
      ).length;
      filterStage = {
        stage: "filter_match",
        status: "fail",
        detail: `共 ${rules.length} 条过滤规则，${failedCount} 条未命中：${failedDesc}`,
      };
    }

    // ── Stage 4: dedupe_coalesce_preview（复用 resolveDedupKey + 只读查库） ──
    const rawComputedDedupeKey = resolveDedupKey(
      payload,
      trigger.dedupKeyPath,
      adapterDefaultDedupKey,
    );
    const { coalesceConflict, stage: dedupeStage } =
      await this.evaluateDedupeAndCoalescePreview(
        trigger,
        adapterDeliveryId,
        rawComputedDedupeKey,
      );

    // 仅在去重键意外包含当前触发器明文密钥时做定向替换，保留常规 SHA/groupKey 可读性
    const computedDedupeKey =
      rawComputedDedupeKey &&
      decryptedSecretForGuard &&
      rawComputedDedupeKey.includes(decryptedSecretForGuard)
        ? rawComputedDedupeKey.replaceAll(
            decryptedSecretForGuard,
            "[REDACTED_SECRET]",
          )
        : rawComputedDedupeKey;

    // ── Stage 5: prompt_render（复用 renderTriggerPrompt + RuntimeSecretScrubber） ──
    const rawRenderedPrompt = renderTriggerPrompt(
      trigger.promptTemplate,
      payload,
    );
    const renderedPrompt = scrubber.scrub(rawRenderedPrompt);
    const promptNonEmpty = renderedPrompt.trim().length > 0;
    const promptWasScrubbed = renderedPrompt !== rawRenderedPrompt;

    let promptStage: SimulateStageResultDto;
    if (!promptNonEmpty) {
      promptStage = {
        stage: "prompt_render",
        status: "fail",
        detail:
          "模板渲染结果为空，请检查 promptTemplate 占位符路径与模拟载荷字段",
      };
    } else if (promptWasScrubbed) {
      promptStage = {
        stage: "prompt_render",
        status: "warn",
        detail: `提示词渲染完成（${renderedPrompt.length} 字符），RuntimeSecretScrubber 已兜底脱敏疑似敏感片段`,
      };
    } else {
      promptStage = {
        stage: "prompt_render",
        status: "pass",
        detail: `提示词渲染成功（${renderedPrompt.length} 字符），已通过 RuntimeSecretScrubber 敏感信息检查`,
      };
    }

    const stages: SimulateStageResultDto[] = [
      enabledStage,
      signatureStage,
      filterStage,
      dedupeStage,
      promptStage,
    ].map((stageItem) => ({
      ...stageItem,
      detail: scrubber.scrub(stageItem.detail),
    }));

    const wouldDispatch =
      enabledPassed &&
      signaturePassedOrSkipped &&
      evalResult.matched &&
      !coalesceConflict.hasConflict &&
      promptNonEmpty;

    const rawSummary = buildPayloadSummary(
      trigger.sourceType,
      payload,
      adapterEventType,
      rawBody.length,
    );
    const payloadSummary = scrubUnknownStrings(rawSummary, scrubber) as Record<
      string,
      unknown
    >;

    return {
      trigger: {
        id: trigger.id,
        name: trigger.name,
        sourceType: trigger.sourceType,
        enabled: trigger.enabled,
        targetEmployeeId:
          trigger.targetKind === "employee" ? trigger.targetId : null,
        targetKind: trigger.targetKind,
        targetId: trigger.targetId,
        sessionStrategy: trigger.sessionStrategy,
        coalesceWindowSec: trigger.coalesceWindowSec,
      },
      wouldDispatch,
      stages,
      renderedPrompt,
      computedDedupeKey,
      coalesceConflict,
      sideEffects: {
        sessionCreated: false,
        databaseMutations: 0,
      },
      deliveryId: adapterDeliveryId,
      eventType: adapterEventType,
      ruleResults,
      payloadSummary,
    };
  }

  // ── 内部只读查询与安全解密辅助 ──────────────────────────────────────────

  private async loadTriggerReadOnly(
    triggerId: string,
    includeSecret: boolean,
  ): Promise<InboundTrigger | null> {
    if (!includeSecret) {
      return this.triggerRepo.findOne({ where: { id: triggerId } });
    }
    return this.triggerRepo
      .createQueryBuilder("t")
      .addSelect("t.secretEncrypted")
      .where("t.id = :id", { id: triggerId })
      .getOne();
  }

  private resolveTriggerSecretForVerify(
    trigger: InboundTrigger,
  ):
    | { secret: string; errorDetail: null }
    | { secret: null; errorDetail: string } {
    if (!trigger.secretEncrypted) {
      this.logger.warn(
        `Inbound trigger simulate: missing secretEncrypted for triggerId=${trigger.id}`,
      );
      return {
        secret: null,
        errorDetail:
          "触发器签名密钥缺失，无法执行真实验签（真实入站会被 401 拒绝）",
      };
    }
    try {
      const secret = this.decryptSecret(trigger.secretEncrypted);
      if (!secret) {
        return {
          secret: null,
          errorDetail: "触发器签名密钥为空，无法执行真实验签",
        };
      }
      return { secret, errorDetail: null };
    } catch (err: unknown) {
      this.logger.warn(
        `Inbound trigger simulate: secret decrypt failed for triggerId=${trigger.id} — ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return {
        secret: null,
        errorDetail:
          "触发器密钥解密失败或服务端 SEC_SECRETS_KEY 未配置，真实入站会被 401 拒绝",
      };
    }
  }

  private decryptSecret(stored: string): string {
    if (isEncryptedSecret(stored)) {
      if (!this.secretsCrypto?.encryptionEnabled) {
        throw new Error(
          "Inbound trigger secret is encrypted but SEC_SECRETS_KEY is not configured",
        );
      }
      return this.secretsCrypto.decryptValue(stored);
    }
    return stored;
  }

  private async evaluateDedupeAndCoalescePreview(
    trigger: InboundTrigger,
    deliveryId: string | null,
    dedupKey: string | null,
  ): Promise<{
    coalesceConflict: SimulateCoalesceConflictDto;
    stage: SimulateStageResultDto;
  }> {
    const windowSec = Math.max(0, Number(trigger.coalesceWindowSec) || 0);

    // 1. 投递幂等 ID 检查（与 InboundTriggersService.findFirstDeliveryByDeliveryId 同口径）
    if (deliveryId) {
      const existingDelivery = await this.findFirstDeliveryByDeliveryIdReadOnly(
        trigger.id,
        deliveryId,
      );
      if (existingDelivery) {
        return {
          coalesceConflict: {
            hasConflict: true,
            conflictKind: "delivery_id_deduplicated",
            matchedDeliveryRecordId: existingDelivery.id,
            activeSessionId: existingDelivery.sessionId ?? null,
            matchedReceivedAt: existingDelivery.receivedAt
              ? existingDelivery.receivedAt.toISOString()
              : null,
            windowSec,
            remainingWindowSec: null,
          },
          stage: {
            stage: "dedupe_coalesce_preview",
            status: "warn",
            detail: `命中投递幂等去重：deliveryId=${deliveryId} 已存在历史投递 ${existingDelivery.id}，真实入站将被标记为 deduplicated 且不会再次派发`,
          },
        };
      }
    }

    // 2. 风暴合并窗口检查（与 InboundTriggersService.findRecentCoalesceHit 同口径）
    if (windowSec > 0 && dedupKey) {
      const recentCoalesce = await this.findRecentCoalesceHitReadOnly(
        trigger.id,
        dedupKey,
        windowSec,
      );
      if (recentCoalesce) {
        const receivedMs = recentCoalesce.receivedAt
          ? recentCoalesce.receivedAt.getTime()
          : Date.now();
        const elapsedSec = Math.max(
          0,
          Math.floor((Date.now() - receivedMs) / 1000),
        );
        const remainingWindowSec = Math.max(0, windowSec - elapsedSec);
        const sessionHint = recentCoalesce.sessionId
          ? `（关联会话 ${recentCoalesce.sessionId}）`
          : "";
        return {
          coalesceConflict: {
            hasConflict: true,
            conflictKind: "coalesce_window",
            matchedDeliveryRecordId: recentCoalesce.id,
            activeSessionId: recentCoalesce.sessionId ?? null,
            matchedReceivedAt: recentCoalesce.receivedAt
              ? recentCoalesce.receivedAt.toISOString()
              : null,
            windowSec,
            remainingWindowSec,
          },
          stage: {
            stage: "dedupe_coalesce_preview",
            status: "warn",
            detail: `命中 ${windowSec}s 风暴合并窗口（剩余约 ${remainingWindowSec}s）：dedupKey=${dedupKey} 已存在近期投递 ${recentCoalesce.id}${sessionHint}，真实入站将被合并（coalesced）而不重复派发`,
          },
        };
      }
    }

    // 3. reuse_active_steer 活跃会话复用预览（与 InboundTriggersService.findActiveSessionIdHint 同口径）
    if (trigger.sessionStrategy === "reuse_active_steer") {
      const activeDelivery = await this.findActiveSessionDeliveryReadOnly(
        trigger.id,
        dedupKey,
      );
      if (activeDelivery?.sessionId) {
        return {
          coalesceConflict: {
            hasConflict: false,
            conflictKind: "active_session_steer",
            matchedDeliveryRecordId: activeDelivery.id,
            activeSessionId: activeDelivery.sessionId,
            matchedReceivedAt: activeDelivery.receivedAt
              ? activeDelivery.receivedAt.toISOString()
              : null,
            windowSec,
            remainingWindowSec: null,
          },
          stage: {
            stage: "dedupe_coalesce_preview",
            status: "pass",
            detail: `未命中去重/风暴抑制；按 reuse_active_steer 策略将复用近期活跃会话 ${activeDelivery.sessionId} 并执行 Steer 注入`,
          },
        };
      }
    }

    const noConflict: SimulateCoalesceConflictDto = {
      hasConflict: false,
      conflictKind: "none",
      matchedDeliveryRecordId: null,
      activeSessionId: null,
      matchedReceivedAt: null,
      windowSec,
      remainingWindowSec: null,
    };

    if (windowSec === 0 && !deliveryId && !dedupKey) {
      return {
        coalesceConflict: noConflict,
        stage: {
          stage: "dedupe_coalesce_preview",
          status: "skipped",
          detail:
            "合并窗口为 0 秒且未提取到投递幂等 ID 或去重键，跳过去重与风暴合并检查",
        },
      };
    }

    if (windowSec > 0 && !dedupKey) {
      return {
        coalesceConflict: noConflict,
        stage: {
          stage: "dedupe_coalesce_preview",
          status: "warn",
          detail: `已配置 ${windowSec}s 风暴合并窗口，但未能从载荷提取到去重键（dedupKeyPath=${trigger.dedupKeyPath ?? "默认"}），风暴合并不会生效`,
        },
      };
    }

    return {
      coalesceConflict: noConflict,
      stage: {
        stage: "dedupe_coalesce_preview",
        status: "pass",
        detail: `未命中重复投递或 ${windowSec}s 风暴合并冲突（dedupKey=${dedupKey ?? "无"}），允许进入派发`,
      },
    };
  }

  private async findFirstDeliveryByDeliveryIdReadOnly(
    triggerId: string,
    deliveryId: string,
  ): Promise<InboundTriggerDelivery | null> {
    return this.deliveryRepo
      .createQueryBuilder("d")
      .where("d.triggerId = :triggerId", { triggerId })
      .andWhere("d.deliveryId = :deliveryId", { deliveryId })
      .andWhere("d.status <> :dupStatus", { dupStatus: "deduplicated" })
      .orderBy("d.receivedAt", "ASC")
      .limit(1)
      .getOne();
  }

  private async findRecentCoalesceHitReadOnly(
    triggerId: string,
    dedupKey: string,
    windowSec: number,
  ): Promise<InboundTriggerDelivery | null> {
    const cutoff = new Date(Date.now() - windowSec * 1000);
    return this.deliveryRepo
      .createQueryBuilder("d")
      .where("d.triggerId = :triggerId", { triggerId })
      .andWhere("d.dedupKey = :dedupKey", { dedupKey })
      .andWhere("d.receivedAt >= :cutoff", { cutoff })
      .andWhere("d.status IN (:...statuses)", {
        statuses: ["accepted", "dispatched", "coalesced"],
      })
      .orderBy("d.receivedAt", "DESC")
      .limit(1)
      .getOne();
  }

  private async findActiveSessionDeliveryReadOnly(
    triggerId: string,
    dedupKey: string | null,
  ): Promise<InboundTriggerDelivery | null> {
    const cutoff = new Date(
      Date.now() - INBOUND_TRIGGER_ACTIVE_SESSION_LOOKBACK_MS,
    );
    const qb = this.deliveryRepo
      .createQueryBuilder("d")
      .where("d.triggerId = :triggerId", { triggerId })
      .andWhere("d.sessionId IS NOT NULL")
      .andWhere("d.receivedAt >= :cutoff", { cutoff })
      .andWhere("d.status IN (:...statuses)", {
        statuses: ["dispatched", "accepted"],
      })
      .orderBy("d.receivedAt", "DESC")
      .limit(1);

    if (dedupKey) {
      qb.andWhere("d.dedupKey = :dedupKey", { dedupKey });
    }

    return qb.getOne();
  }
}
