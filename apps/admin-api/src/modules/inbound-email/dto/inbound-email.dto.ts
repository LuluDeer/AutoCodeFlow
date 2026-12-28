import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Transform, Type } from "class-transformer";
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from "class-validator";

import { IsUuidShape } from "../../../common/decorators/is-uuid-shape.decorator";

import {
  INBOUND_EMAIL_DELIVERY_OUTCOMES,
  type InboundEmailDelivery,
  type InboundEmailDeliveryOutcome,
} from "../entities/inbound-email-delivery.entity";
import {
  DEFAULT_EMAIL_COOLDOWN_SECONDS,
  DEFAULT_IMAP_MAILBOX,
  DEFAULT_IMAP_PORT,
  INBOUND_EMAIL_TARGET_KINDS,
  MAX_EMAIL_COOLDOWN_SECONDS,
  type InboundEmailTargetKind,
  type InboundEmailTrigger,
} from "../entities/inbound-email-trigger.entity";
import {
  MAX_IMAP_HOST_LENGTH,
  MAX_SENDER_ALLOWLIST_ITEMS,
  MAX_SENDER_ALLOWLIST_RULE_LENGTH,
  MAX_SUBJECT_CONTAINS_LENGTH,
  type InboundEmailGateDecision,
  type RestrictedEmailDeniedCategory,
  type RestrictedEmailReaderPolicy,
} from "../inbound-email.util";

export const MAX_TRIGGER_NAME_LENGTH = 160;
export const MAX_MAILBOX_NAME_LENGTH = 120;
export const DEFAULT_DELIVERIES_LIMIT = 50;
export const MAX_DELIVERIES_LIMIT = 200;

function transformOptionalBoolean({ value }: { value: unknown }): unknown {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value === "boolean") return value;
  if (value === "true" || value === "1") return true;
  if (value === "false" || value === "0") return false;
  return value;
}

function toIso(value: Date | string | null | undefined): string {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "string" && value.length > 0) return value;
  return new Date().toISOString();
}

function toSafeNonNegInt(value: number | string | null | undefined): number {
  if (typeof value === "number" && Number.isFinite(value)) {
    return Math.max(0, Math.trunc(value));
  }
  if (typeof value === "string") {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return Math.max(0, Math.trunc(parsed));
  }
  return 0;
}

// ─── Query & Mutation DTOs ───────────────────────────────────────────────────

export class ListInboundEmailTriggersQueryDto {
  @ApiPropertyOptional({ description: "按启停状态过滤（true | false）" })
  @IsOptional()
  @Transform(transformOptionalBoolean)
  @IsBoolean()
  enabled?: boolean;

  @ApiPropertyOptional({ format: "uuid", description: "按项目 UUID 过滤" })
  @IsOptional()
  @IsUuidShape()
  projectId?: string;

  @ApiPropertyOptional({
    enum: INBOUND_EMAIL_TARGET_KINDS,
    description: "按触发目标类型过滤（employee | sop）",
  })
  @IsOptional()
  @IsIn(INBOUND_EMAIL_TARGET_KINDS)
  targetKind?: InboundEmailTargetKind;

  @ApiPropertyOptional({
    maxLength: MAX_TRIGGER_NAME_LENGTH,
    description: "按触发器名称或 IMAP 主机名模糊检索",
  })
  @IsOptional()
  @IsString()
  @MaxLength(MAX_TRIGGER_NAME_LENGTH)
  search?: string;
}

export class CreateInboundEmailTriggerDto {
  @ApiProperty({
    maxLength: MAX_TRIGGER_NAME_LENGTH,
    example: "SOC Security Alerts Inbox",
    description: "触发器名称",
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(MAX_TRIGGER_NAME_LENGTH)
  name: string;

  @ApiPropertyOptional({
    default: false,
    description: "是否立即启用（缺省 false，安全优先）",
  })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @ApiProperty({
    maxLength: MAX_IMAP_HOST_LENGTH,
    example: "imap.corp-mail.example.com",
    description: "IMAP 服务器主机名或 IP（强制经过 SSRF 安全校验）",
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(MAX_IMAP_HOST_LENGTH)
  imapHost: string;

  @ApiPropertyOptional({
    default: DEFAULT_IMAP_PORT,
    minimum: 1,
    maximum: 65535,
    description: "IMAP 端口（默认 993 IMAPS）",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(65535)
  imapPort?: number;

  @ApiPropertyOptional({
    default: true,
    description: "是否启用 TLS/IMAPS（默认 true）",
  })
  @IsOptional()
  @IsBoolean()
  useTls?: boolean;

  @ApiPropertyOptional({
    default: false,
    description:
      "是否显式允许连接企业内网 Exchange/Dovecot（RFC1918/回环）；云元数据与链路本地地址始终恒拒",
  })
  @IsOptional()
  @IsBoolean()
  allowPrivateNetwork?: boolean;

  @ApiPropertyOptional({
    default: DEFAULT_IMAP_MAILBOX,
    maxLength: MAX_MAILBOX_NAME_LENGTH,
    description: "监听的 IMAP 邮箱文件夹（默认 INBOX）",
  })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(MAX_MAILBOX_NAME_LENGTH)
  mailbox?: string;

  @ApiPropertyOptional({
    format: "uuid",
    nullable: true,
    description: "关联凭据库 UUID（仅存引用，绝不回传明文口令）",
  })
  @IsOptional()
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @IsUuidShape()
  credentialId?: string | null;

  @ApiPropertyOptional({
    type: [String],
    default: [],
    example: ["alerts@example.com", "@security.example.com"],
    description: "发件人白名单（支持精确邮箱或 @domain.com，空白名单默认拒绝）",
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_SENDER_ALLOWLIST_ITEMS)
  @IsString({ each: true })
  @MaxLength(MAX_SENDER_ALLOWLIST_RULE_LENGTH, { each: true })
  senderAllowlist?: string[];

  @ApiPropertyOptional({
    default: true,
    description: "是否强制要求邮件通过 SPF 与 DKIM 校验（默认 true）",
  })
  @IsOptional()
  @IsBoolean()
  requireSpfDkimPass?: boolean;

  @ApiPropertyOptional({
    maxLength: MAX_SUBJECT_CONTAINS_LENGTH,
    nullable: true,
    description: "可选主题包含关键字过滤（大小写不敏感）",
  })
  @IsOptional()
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @IsString()
  @MaxLength(MAX_SUBJECT_CONTAINS_LENGTH)
  subjectContains?: string | null;

  @ApiProperty({
    enum: INBOUND_EMAIL_TARGET_KINDS,
    description: "触发目标类型（employee | sop）",
  })
  @IsIn(INBOUND_EMAIL_TARGET_KINDS)
  targetKind: InboundEmailTargetKind;

  @ApiProperty({
    format: "uuid",
    description: "触发目标 UUID（数字员工或 SOP 模板）",
  })
  @IsUuidShape()
  targetId: string;

  @ApiPropertyOptional({
    default: DEFAULT_EMAIL_COOLDOWN_SECONDS,
    minimum: 0,
    maximum: MAX_EMAIL_COOLDOWN_SECONDS,
    description: "触发冷却秒数（0..86400，默认 60）",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(MAX_EMAIL_COOLDOWN_SECONDS)
  cooldownSeconds?: number;

  @ApiPropertyOptional({
    format: "uuid",
    nullable: true,
    description: "可选归属项目 UUID",
  })
  @IsOptional()
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @IsUuidShape()
  projectId?: string | null;
}

export class UpdateInboundEmailTriggerDto {
  @ApiPropertyOptional({ maxLength: MAX_TRIGGER_NAME_LENGTH })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(MAX_TRIGGER_NAME_LENGTH)
  name?: string;

  @ApiPropertyOptional({ description: "启用或停用触发器" })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @ApiPropertyOptional({ maxLength: MAX_IMAP_HOST_LENGTH })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(MAX_IMAP_HOST_LENGTH)
  imapHost?: string;

  @ApiPropertyOptional({ minimum: 1, maximum: 65535 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(65535)
  imapPort?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  useTls?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  allowPrivateNetwork?: boolean;

  @ApiPropertyOptional({ maxLength: MAX_MAILBOX_NAME_LENGTH })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(MAX_MAILBOX_NAME_LENGTH)
  mailbox?: string;

  @ApiPropertyOptional({ format: "uuid", nullable: true })
  @IsOptional()
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @IsUuidShape()
  credentialId?: string | null;

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_SENDER_ALLOWLIST_ITEMS)
  @IsString({ each: true })
  @MaxLength(MAX_SENDER_ALLOWLIST_RULE_LENGTH, { each: true })
  senderAllowlist?: string[];

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  requireSpfDkimPass?: boolean;

  @ApiPropertyOptional({
    maxLength: MAX_SUBJECT_CONTAINS_LENGTH,
    nullable: true,
  })
  @IsOptional()
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @IsString()
  @MaxLength(MAX_SUBJECT_CONTAINS_LENGTH)
  subjectContains?: string | null;

  @ApiPropertyOptional({ enum: INBOUND_EMAIL_TARGET_KINDS })
  @IsOptional()
  @IsIn(INBOUND_EMAIL_TARGET_KINDS)
  targetKind?: InboundEmailTargetKind;

  @ApiPropertyOptional({ format: "uuid" })
  @IsOptional()
  @IsUuidShape()
  targetId?: string;

  @ApiPropertyOptional({ minimum: 0, maximum: MAX_EMAIL_COOLDOWN_SECONDS })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(MAX_EMAIL_COOLDOWN_SECONDS)
  cooldownSeconds?: number;

  @ApiPropertyOptional({ format: "uuid", nullable: true })
  @IsOptional()
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @IsUuidShape()
  projectId?: string | null;
}

export class ListInboundEmailDeliveriesQueryDto {
  @ApiPropertyOptional({
    default: DEFAULT_DELIVERIES_LIMIT,
    minimum: 1,
    maximum: MAX_DELIVERIES_LIMIT,
    description: "返回投递流水条数上限（1..200，默认 50）",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_DELIVERIES_LIMIT)
  limit?: number;

  @ApiPropertyOptional({
    enum: INBOUND_EMAIL_DELIVERY_OUTCOMES,
    description: "按投递处置结果过滤",
  })
  @IsOptional()
  @IsIn(INBOUND_EMAIL_DELIVERY_OUTCOMES)
  outcome?: InboundEmailDeliveryOutcome;
}

export class SimulateInboundEmailIntakeDto {
  @ApiPropertyOptional({
    maxLength: 255,
    example: "<alert-2026-001@corp.example.com>",
    description: "样本邮件 Message-ID（可选）",
  })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  messageId?: string;

  @ApiPropertyOptional({
    minimum: 0,
    description:
      "样本 IMAP UID；省略时默认以 trigger.lastSeenUid + 1 演练，传入 <= lastSeenUid 可验证防回填门禁",
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  imapUid?: number;

  @ApiProperty({
    maxLength: 512,
    example: "SOC Alerts <alerts@example.com>",
    description: "样本发件人 From 头",
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(512)
  from: string;

  @ApiProperty({
    maxLength: 1000,
    example: "[SEV-1] Unusual login spike detected",
    description: "样本邮件主题",
  })
  @IsString()
  @MaxLength(1000)
  subject: string;

  @ApiProperty({
    maxLength: 100_000,
    example: "Please triage alert ID 4812.",
    description: "样本邮件正文",
  })
  @IsString()
  @MaxLength(100_000)
  body: string;

  @ApiPropertyOptional({
    description:
      "SPF 校验是否通过（缺省由 authenticationResults 解析或 false）",
  })
  @IsOptional()
  @IsBoolean()
  spfPass?: boolean;

  @ApiPropertyOptional({
    description:
      "DKIM 校验是否通过（缺省由 authenticationResults 解析或 false）",
  })
  @IsOptional()
  @IsBoolean()
  dkimPass?: boolean;

  @ApiPropertyOptional({
    maxLength: 4000,
    description: "可选 RFC 8601 Authentication-Results 头",
  })
  @IsOptional()
  @IsString()
  @MaxLength(4000)
  authenticationResults?: string;
}

// ─── Response DTOs ───────────────────────────────────────────────────────────

export class InboundEmailDeliveryStatsDto {
  @ApiProperty() total: number;
  @ApiProperty() dispatched: number;
  @ApiProperty() deduped: number;
  @ApiProperty() rejectedSender: number;
  @ApiProperty() rejectedAuth: number;
  @ApiProperty() rejectedFilter: number;
  @ApiPropertyOptional({ nullable: true }) lastDeliveryAt: string | null;
}

export class RestrictedEmailReaderPolicyDto implements RestrictedEmailReaderPolicy {
  @ApiProperty({ example: "restricted-email-reader-v1" })
  policyId: "restricted-email-reader-v1";

  @ApiProperty({ example: "read_only_untrusted_intake" })
  mode: "read_only_untrusted_intake";

  @ApiProperty({ example: "untrusted-source" })
  untrustedSourceTag: "untrusted-source";

  @ApiProperty({ example: 'source="email"' })
  untrustedSourceAttr: 'source="email"';

  @ApiProperty({ example: false })
  allowShell: false;

  @ApiProperty({ example: false })
  allowFilesystemWrite: false;

  @ApiProperty({ example: false })
  allowCodeExec: false;

  @ApiProperty({ example: false })
  allowOutboundMail: false;

  @ApiProperty({ example: false })
  allowOutboundWebhook: false;

  @ApiProperty({ example: true })
  requireHumanApprovalForSideEffects: true;

  @ApiProperty({ example: 8000 })
  maxPromptBodyChars: number;

  @ApiProperty({ type: [String] })
  deniedToolCategories: readonly RestrictedEmailDeniedCategory[];

  @ApiProperty({ type: [String] })
  deniedTools: readonly string[];
}

export class InboundEmailTriggerViewDto {
  @ApiProperty({ format: "uuid" }) id: string;
  @ApiProperty() name: string;
  @ApiProperty() enabled: boolean;
  @ApiProperty() imapHost: string;
  @ApiProperty() imapPort: number;
  @ApiProperty() useTls: boolean;
  @ApiProperty() allowPrivateNetwork: boolean;
  @ApiProperty() mailbox: string;
  @ApiPropertyOptional({ format: "uuid", nullable: true })
  credentialId: string | null;
  @ApiProperty() hasCredential: boolean;
  @ApiProperty({ type: [String] }) senderAllowlist: string[];
  @ApiProperty() requireSpfDkimPass: boolean;
  @ApiPropertyOptional({ nullable: true }) subjectContains: string | null;
  @ApiProperty() lastSeenUid: number;
  @ApiProperty({ enum: INBOUND_EMAIL_TARGET_KINDS })
  targetKind: InboundEmailTargetKind;
  @ApiProperty({ format: "uuid" }) targetId: string;
  @ApiProperty() cooldownSeconds: number;
  @ApiPropertyOptional({ format: "uuid", nullable: true })
  projectId: string | null;
  @ApiPropertyOptional({ nullable: true }) createdBy: number | null;
  @ApiProperty() createdAt: string;
  @ApiProperty() updatedAt: string;
  @ApiProperty({ type: InboundEmailDeliveryStatsDto })
  deliveryStats: InboundEmailDeliveryStatsDto;
}

export class InboundEmailTriggerListResponseDto {
  @ApiProperty({ type: [InboundEmailTriggerViewDto] })
  items: InboundEmailTriggerViewDto[];

  @ApiProperty() total: number;

  @ApiProperty({ type: RestrictedEmailReaderPolicyDto })
  policy: RestrictedEmailReaderPolicy;
}

export class DeleteInboundEmailTriggerResponseDto {
  @ApiProperty({ example: true }) deleted: true;
  @ApiProperty({ format: "uuid" }) id: string;
}

export class InboundEmailDeliveryViewDto {
  @ApiProperty({ format: "uuid" }) id: string;
  @ApiProperty({ format: "uuid" }) triggerId: string;
  @ApiProperty() messageId: string;
  @ApiPropertyOptional({ nullable: true }) imapUid: number | null;
  @ApiProperty() senderRedacted: string;
  @ApiProperty() subjectRedacted: string;
  @ApiProperty() spfDkimOk: boolean;
  @ApiProperty({ enum: INBOUND_EMAIL_DELIVERY_OUTCOMES })
  outcome: InboundEmailDeliveryOutcome;
  @ApiPropertyOptional({ format: "uuid", nullable: true })
  sessionId: string | null;
  @ApiProperty() createdAt: string;
}

export class InboundEmailDeliveryListResponseDto {
  @ApiProperty({ format: "uuid" }) triggerId: string;
  @ApiProperty({ type: [InboundEmailDeliveryViewDto] })
  items: InboundEmailDeliveryViewDto[];
  @ApiProperty() total: number;
}

export class PromptInjectionAlertDto {
  @ApiProperty() ruleId: string;
  @ApiProperty({ enum: ["high", "medium"] }) severity: "high" | "medium";
  @ApiProperty() matchedPhrase: string;
  @ApiProperty({ enum: ["subject", "body"] }) field: "subject" | "body";
  @ApiProperty() snippet: string;
}

export class InboundEmailEvaluationChecksDto {
  @ApiProperty() watermarkOk: boolean;
  @ApiProperty() senderAllowed: boolean;
  @ApiPropertyOptional({ nullable: true }) matchedAllowlistRule: string | null;
  @ApiProperty() spfDkimOk: boolean;
  @ApiProperty() subjectMatched: boolean;
}

export class SimulateInboundEmailIntakeResponseDto {
  @ApiProperty({ format: "uuid" }) triggerId: string;
  @ApiProperty({ example: true }) dryRun: true;
  @ApiProperty() wouldDispatch: boolean;
  @ApiProperty({
    enum: [
      "dry_run",
      "deduped",
      "rejected_sender",
      "rejected_auth",
      "rejected_filter",
    ],
  })
  outcome:
    | "dry_run"
    | "deduped"
    | "rejected_sender"
    | "rejected_auth"
    | "rejected_filter";
  @ApiProperty({
    enum: [
      "pass",
      "deduped",
      "rejected_sender",
      "rejected_auth",
      "rejected_filter",
    ],
  })
  gateDecision: InboundEmailGateDecision;
  @ApiPropertyOptional({ nullable: true }) rejectionReason: string | null;
  @ApiProperty({ type: InboundEmailEvaluationChecksDto })
  checks: InboundEmailEvaluationChecksDto;
  @ApiProperty() senderRedacted: string;
  @ApiProperty() subjectRedacted: string;
  @ApiProperty() secretsRedacted: boolean;
  @ApiProperty() promptInjectionDetected: boolean;
  @ApiProperty({ type: [PromptInjectionAlertDto] })
  promptInjectionAlerts: PromptInjectionAlertDto[];
  @ApiProperty() fencedPrompt: string;
  @ApiProperty({ type: RestrictedEmailReaderPolicyDto })
  policy: RestrictedEmailReaderPolicy;
}

// ─── View Mappers ────────────────────────────────────────────────────────────

export function emptyDeliveryStats(): InboundEmailDeliveryStatsDto {
  return {
    total: 0,
    dispatched: 0,
    deduped: 0,
    rejectedSender: 0,
    rejectedAuth: 0,
    rejectedFilter: 0,
    lastDeliveryAt: null,
  };
}

export function toInboundEmailTriggerView(
  entity: InboundEmailTrigger,
  deliveryStats?: InboundEmailDeliveryStatsDto,
): InboundEmailTriggerViewDto {
  return {
    id: entity.id,
    name: entity.name,
    enabled: Boolean(entity.enabled),
    imapHost: entity.imapHost,
    imapPort: toSafeNonNegInt(entity.imapPort) || DEFAULT_IMAP_PORT,
    useTls: entity.useTls !== false,
    allowPrivateNetwork: Boolean(entity.allowPrivateNetwork),
    mailbox: entity.mailbox || DEFAULT_IMAP_MAILBOX,
    credentialId: entity.credentialId ?? null,
    hasCredential: Boolean(entity.credentialId),
    senderAllowlist: Array.isArray(entity.senderAllowlist)
      ? [...entity.senderAllowlist]
      : [],
    requireSpfDkimPass: entity.requireSpfDkimPass !== false,
    subjectContains: entity.subjectContains ?? null,
    lastSeenUid: toSafeNonNegInt(entity.lastSeenUid),
    targetKind: entity.targetKind,
    targetId: entity.targetId,
    cooldownSeconds: toSafeNonNegInt(entity.cooldownSeconds),
    projectId: entity.projectId ?? null,
    createdBy:
      typeof entity.createdBy === "number" && Number.isFinite(entity.createdBy)
        ? Math.trunc(entity.createdBy)
        : null,
    createdAt: toIso(entity.createdAt),
    updatedAt: toIso(entity.updatedAt),
    deliveryStats: deliveryStats ?? emptyDeliveryStats(),
  };
}

export function toInboundEmailDeliveryView(
  entity: InboundEmailDelivery,
): InboundEmailDeliveryViewDto {
  return {
    id: entity.id,
    triggerId: entity.triggerId,
    messageId: entity.messageId,
    imapUid:
      entity.imapUid === null || entity.imapUid === undefined
        ? null
        : toSafeNonNegInt(entity.imapUid),
    senderRedacted: entity.senderRedacted,
    subjectRedacted: entity.subjectRedacted,
    spfDkimOk: Boolean(entity.spfDkimOk),
    outcome: entity.outcome,
    sessionId: entity.sessionId ?? null,
    createdAt: toIso(entity.createdAt),
  };
}
