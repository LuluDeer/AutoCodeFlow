// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1090 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { Inject, Injectable, Logger, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { FindOptionsWhere, In, Repository } from "typeorm";

import { AppError } from "../../common/errors/app-error";
import {
  isApiKeyUser,
  type RequestUser,
} from "../../common/interfaces/auth-user.interface";
import { AuditService, type AuditLogPayload } from "../audit/audit.service";
import { UserRole } from "../users/entities/user.entity";
import {
  CreateInboundEmailTriggerDto,
  DEFAULT_DELIVERIES_LIMIT,
  DeleteInboundEmailTriggerResponseDto,
  emptyDeliveryStats,
  InboundEmailDeliveryListResponseDto,
  InboundEmailDeliveryStatsDto,
  InboundEmailTriggerListResponseDto,
  InboundEmailTriggerViewDto,
  ListInboundEmailDeliveriesQueryDto,
  ListInboundEmailTriggersQueryDto,
  MAX_DELIVERIES_LIMIT,
  MAX_MAILBOX_NAME_LENGTH,
  MAX_TRIGGER_NAME_LENGTH,
  SimulateInboundEmailIntakeDto,
  SimulateInboundEmailIntakeResponseDto,
  toInboundEmailDeliveryView,
  toInboundEmailTriggerView,
  UpdateInboundEmailTriggerDto,
} from "./dto/inbound-email.dto";
import {
  INBOUND_EMAIL_DELIVERY_OUTCOMES,
  InboundEmailDelivery,
  type InboundEmailDeliveryOutcome,
} from "./entities/inbound-email-delivery.entity";
import {
  DEFAULT_EMAIL_COOLDOWN_SECONDS,
  DEFAULT_IMAP_MAILBOX,
  DEFAULT_IMAP_PORT,
  INBOUND_EMAIL_TARGET_KINDS,
  InboundEmailTrigger,
  MAX_EMAIL_COOLDOWN_SECONDS,
  type InboundEmailTargetKind,
} from "./entities/inbound-email-trigger.entity";
import {
  assertImapHostWithOptionalDns,
  evaluateInboundEmailMessage,
  isImapHostValidationSuccess,
  MAX_SENDER_ALLOWLIST_ITEMS,
  MAX_SUBJECT_CONTAINS_LENGTH,
  normalizeSenderAllowlistRule,
  RESTRICTED_EMAIL_READER_POLICY,
  type ImapDnsLookupFn,
  type InboundEmailEvaluationResult,
  type InboundEmailMessageInput,
  type RestrictedEmailReaderPolicy,
} from "./inbound-email.util";

export const INBOUND_EMAIL_AUDIT_RESOURCE = "inbound_email_trigger";

export const INBOUND_EMAIL_AUDIT_ACTIONS = {
  create: "inbound_email.create",
  update: "inbound_email.update",
  delete: "inbound_email.delete",
} as const;

/**
 * 可选 DI 令牌：为 IMAP 主机校验注入异步 DNS 解析器（生产连接前防 DNS 重绑定；
 * 单测可注入确定性替身验证元数据和内网解析拦截，不依赖外部网络）。
 */
export const INBOUND_EMAIL_DNS_LOOKUP = Symbol("INBOUND_EMAIL_DNS_LOOKUP");

const CONTROL_CHAR_RE = /[\u0000-\u001F\u007F]/;
const UUID_SHAPE_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const SQL_CHECK_PROJECT_MEMBERSHIP = `
SELECT 1
FROM "project_members"
WHERE "projectId" = $1
  AND "userId" = $2
LIMIT 1
`.trim();

const SQL_LIST_USER_MEMBER_PROJECTS = `
SELECT "projectId"
FROM "project_members"
WHERE "userId" = $1
  AND "projectId" = ANY($2::uuid[])
`.trim();

const SQL_ADVANCE_LAST_SEEN_UID = `
UPDATE "inbound_email_triggers"
SET "last_seen_uid" = GREATEST("last_seen_uid", $1::bigint),
    "updated_at" = NOW()
WHERE "id" = $2
  AND "last_seen_uid" < $1::bigint
`.trim();

function resolveCaller(user?: RequestUser | null): {
  isAdmin: boolean;
  userId: number | null;
} {
  if (!user) return { isAdmin: false, userId: null };
  if (isApiKeyUser(user)) {
    const id = Number(user.userId);
    return {
      isAdmin: false,
      userId: Number.isInteger(id) && id > 0 ? id : null,
    };
  }
  const id = Number(user.id);
  return {
    isAdmin: user.role === UserRole.ADMIN,
    userId: Number.isInteger(id) && id > 0 ? id : null,
  };
}

export interface InboundEmailDispatchContext {
  trigger: InboundEmailTrigger;
  evaluation: InboundEmailEvaluationResult;
  fencedPrompt: string;
  policy: RestrictedEmailReaderPolicy;
}

export type InboundEmailDispatchFn = (
  ctx: InboundEmailDispatchContext,
) => Promise<{ sessionId?: string | null }>;

export interface ProcessInboundEmailResult {
  delivery: InboundEmailDelivery;
  evaluation: InboundEmailEvaluationResult;
  dispatched: boolean;
  sessionId: string | null;
}

function resolveActorUserId(user?: RequestUser | null): number | null {
  if (!user) return null;
  if (isApiKeyUser(user)) {
    return typeof user.userId === "number" &&
      Number.isInteger(user.userId) &&
      user.userId > 0
      ? user.userId
      : null;
  }
  return typeof user.id === "number" && Number.isInteger(user.id) && user.id > 0
    ? user.id
    : null;
}

function resolveAuditActor(user?: RequestUser | null): {
  userId?: number;
  username?: string;
} {
  if (!user) return {};
  if (isApiKeyUser(user)) {
    return {
      userId: user.userId,
      username: `apikey:${user.keyPrefix}`,
    };
  }
  return {
    userId: user.id,
    username: user.username,
  };
}

function normalizeRequiredString(
  raw: unknown,
  fieldName: string,
  maxLength: number,
): string {
  if (typeof raw !== "string") {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: `${fieldName} must be a non-empty string.`,
    });
  }
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > maxLength) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: `${fieldName} must be between 1 and ${maxLength} characters.`,
    });
  }
  if (CONTROL_CHAR_RE.test(trimmed)) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: `${fieldName} must not contain control characters.`,
    });
  }
  return trimmed;
}

function normalizeOptionalString(
  raw: unknown,
  fieldName: string,
  maxLength: number,
): string | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== "string") {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: `${fieldName} must be a string or null.`,
    });
  }
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.length > maxLength) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: `${fieldName} must be at most ${maxLength} characters.`,
    });
  }
  if (CONTROL_CHAR_RE.test(trimmed)) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: `${fieldName} must not contain control characters.`,
    });
  }
  return trimmed;
}

function validateUuid(raw: unknown, fieldName: string): string {
  if (typeof raw !== "string" || !UUID_SHAPE_RE.test(raw.trim())) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: `${fieldName} must be a valid UUID.`,
    });
  }
  return raw.trim().toLowerCase();
}

function validateOptionalUuid(raw: unknown, fieldName: string): string | null {
  if (raw === undefined || raw === null || raw === "") return null;
  return validateUuid(raw, fieldName);
}

function validatePort(raw: unknown): number {
  if (raw === undefined || raw === null) return DEFAULT_IMAP_PORT;
  if (
    typeof raw !== "number" ||
    !Number.isInteger(raw) ||
    raw < 1 ||
    raw > 65535
  ) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: "imapPort must be an integer between 1 and 65535.",
    });
  }
  return raw;
}

function validateCooldownSeconds(raw: unknown): number {
  if (raw === undefined || raw === null) return DEFAULT_EMAIL_COOLDOWN_SECONDS;
  if (
    typeof raw !== "number" ||
    !Number.isInteger(raw) ||
    raw < 0 ||
    raw > MAX_EMAIL_COOLDOWN_SECONDS
  ) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: `cooldownSeconds must be an integer between 0 and ${MAX_EMAIL_COOLDOWN_SECONDS}.`,
    });
  }
  return raw;
}

function validateTargetKind(raw: unknown): InboundEmailTargetKind {
  if (
    typeof raw !== "string" ||
    !(INBOUND_EMAIL_TARGET_KINDS as readonly string[]).includes(raw)
  ) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: `targetKind must be one of: ${INBOUND_EMAIL_TARGET_KINDS.join(", ")}.`,
    });
  }
  return raw as InboundEmailTargetKind;
}

function validateSenderAllowlist(raw: unknown): string[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail:
        "senderAllowlist must be an array of email addresses or @domain rules.",
    });
  }
  if (raw.length > MAX_SENDER_ALLOWLIST_ITEMS) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: `senderAllowlist supports at most ${MAX_SENDER_ALLOWLIST_ITEMS} rules.`,
    });
  }
  const seen = new Set<string>();
  const normalized: string[] = [];
  for (const item of raw) {
    const rule = normalizeSenderAllowlistRule(String(item ?? ""));
    if (!rule) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `Invalid senderAllowlist entry "${String(item ?? "").slice(0, 64)}": expected exact email (user@domain.com) or domain (@domain.com).`,
      });
    }
    if (!seen.has(rule)) {
      seen.add(rule);
      normalized.push(rule);
    }
  }
  return normalized;
}

function isUniqueConstraintError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const code = (err as { code?: unknown; driverError?: { code?: unknown } })
    .code;
  const driverCode = (err as { driverError?: { code?: unknown } }).driverError
    ?.code;
  return code === "23505" || driverCode === "23505";
}

/**
 * 入站认证邮件（IMAP）触发器与受限读取接入服务。
 *
 * 安全不变量：
 *  - 新建触发器默认 `enabled: false`；
 *  - 全部 IMAP 主机（新建与更新时）必须通过 SSRF 校验：云元数据与链路本地恒拒，
 *    回环与 RFC1918 仅在显式 `allowPrivateNetwork: true` 时放行；
 *  - `simulateIntake` 为严格零写入干跑，绝不推进 `lastSeenUid`、不落投递表、不发会话；
 *  - 所有响应视图与审计详情绝不暴露明文凭据。
 */
@Injectable()
export class InboundEmailService {
  private readonly logger = new Logger(InboundEmailService.name);

  constructor(
    @InjectRepository(InboundEmailTrigger)
    private readonly triggerRepo: Repository<InboundEmailTrigger>,
    @InjectRepository(InboundEmailDelivery)
    private readonly deliveryRepo: Repository<InboundEmailDelivery>,
    @Optional()
    private readonly audit: AuditService | null = null,
    @Optional()
    @Inject(INBOUND_EMAIL_DNS_LOOKUP)
    private readonly dnsLookup?: ImapDnsLookupFn,
  ) {}

  async listTriggers(
    query: ListInboundEmailTriggersQueryDto = {},
    user?: RequestUser | null,
  ): Promise<InboundEmailTriggerListResponseDto> {
    const where: FindOptionsWhere<InboundEmailTrigger> = {};
    if (typeof query.enabled === "boolean") {
      where.enabled = query.enabled;
    }
    if (query.projectId) {
      where.projectId = validateUuid(query.projectId, "projectId");
    }
    if (query.targetKind) {
      where.targetKind = validateTargetKind(query.targetKind);
    }

    const rows = await this.triggerRepo.find({
      where,
      order: { createdAt: "DESC" },
    });

    const accessibleRows = await this.filterTriggersByProjectAccess(rows, user);

    const search = query.search?.trim().toLowerCase() ?? "";
    const filtered = search
      ? accessibleRows.filter(
          (row) =>
            row.name.toLowerCase().includes(search) ||
            row.imapHost.toLowerCase().includes(search) ||
            row.mailbox.toLowerCase().includes(search),
        )
      : accessibleRows;

    const statsByTriggerId = await this.loadDeliveryStatsMap(
      filtered.map((row) => row.id),
    );

    const items = filtered.map((row) =>
      toInboundEmailTriggerView(row, statsByTriggerId.get(row.id)),
    );

    return {
      items,
      total: items.length,
      policy: RESTRICTED_EMAIL_READER_POLICY,
    };
  }

  async getTrigger(
    id: string,
    user?: RequestUser | null,
  ): Promise<InboundEmailTriggerViewDto> {
    const entity = await this.requireTrigger(id);
    await this.assertTriggerAccess(entity, user);
    const statsMap = await this.loadDeliveryStatsMap([entity.id]);
    return toInboundEmailTriggerView(entity, statsMap.get(entity.id));
  }

  async createTrigger(
    dto: CreateInboundEmailTriggerDto,
    user?: RequestUser | null,
  ): Promise<InboundEmailTriggerViewDto> {
    const name = normalizeRequiredString(
      dto.name,
      "name",
      MAX_TRIGGER_NAME_LENGTH,
    );
    const allowPrivateNetwork = dto.allowPrivateNetwork === true;
    const imapHost = await this.validateAndNormalizeImapHost(
      dto.imapHost,
      allowPrivateNetwork,
    );
    const imapPort = validatePort(dto.imapPort);
    const useTls = dto.useTls !== false;
    const enabled = dto.enabled === true;
    const mailbox = normalizeRequiredString(
      dto.mailbox ?? DEFAULT_IMAP_MAILBOX,
      "mailbox",
      MAX_MAILBOX_NAME_LENGTH,
    );
    const credentialId = validateOptionalUuid(dto.credentialId, "credentialId");
    const senderAllowlist = validateSenderAllowlist(dto.senderAllowlist);
    const requireSpfDkimPass = dto.requireSpfDkimPass !== false;
    const subjectContains = normalizeOptionalString(
      dto.subjectContains,
      "subjectContains",
      MAX_SUBJECT_CONTAINS_LENGTH,
    );
    const targetKind = validateTargetKind(dto.targetKind);
    const targetId = validateUuid(dto.targetId, "targetId");
    const cooldownSeconds = validateCooldownSeconds(dto.cooldownSeconds);
    const projectId = validateOptionalUuid(dto.projectId, "projectId");
    const createdBy = resolveActorUserId(user);

    const entity = this.triggerRepo.create({
      name,
      enabled,
      imapHost,
      imapPort,
      useTls,
      allowPrivateNetwork,
      mailbox,
      credentialId,
      senderAllowlist,
      requireSpfDkimPass,
      subjectContains,
      lastSeenUid: 0,
      targetKind,
      targetId,
      cooldownSeconds,
      projectId,
      createdBy,
    });

    const saved = await this.triggerRepo.save(entity);
    const actor = resolveAuditActor(user);

    await this.writeAudit({
      ...actor,
      action: "inbound_email.create",
      resource: INBOUND_EMAIL_AUDIT_RESOURCE,
      resourceId: saved.id,
      detail: {
        name: saved.name,
        enabled: saved.enabled,
        imapHost: saved.imapHost,
        imapPort: saved.imapPort,
        useTls: saved.useTls,
        allowPrivateNetwork: saved.allowPrivateNetwork,
        mailbox: saved.mailbox,
        hasCredential: Boolean(saved.credentialId),
        allowlistCount: saved.senderAllowlist.length,
        requireSpfDkimPass: saved.requireSpfDkimPass,
        targetKind: saved.targetKind,
        targetId: saved.targetId,
        cooldownSeconds: saved.cooldownSeconds,
        projectId: saved.projectId,
      },
      result: "success",
    });

    return toInboundEmailTriggerView(saved, emptyDeliveryStats());
  }

  async updateTrigger(
    id: string,
    dto: UpdateInboundEmailTriggerDto,
    user?: RequestUser | null,
  ): Promise<InboundEmailTriggerViewDto> {
    const existing = await this.requireTrigger(id);

    const nextAllowPrivateNetwork =
      dto.allowPrivateNetwork !== undefined
        ? dto.allowPrivateNetwork === true
        : existing.allowPrivateNetwork;

    const rawNextImapHost =
      dto.imapHost !== undefined ? dto.imapHost : existing.imapHost;

    // 始终对生效的 (imapHost, allowPrivateNetwork) 组合重做 SSRF 校验：
    // 若管理员关闭 allowPrivateNetwork 但保留内网/回环主机，立即拒绝。
    const nextImapHost = await this.validateAndNormalizeImapHost(
      rawNextImapHost,
      nextAllowPrivateNetwork,
    );

    const nextName =
      dto.name !== undefined
        ? normalizeRequiredString(dto.name, "name", MAX_TRIGGER_NAME_LENGTH)
        : existing.name;
    const nextEnabled =
      dto.enabled !== undefined ? dto.enabled === true : existing.enabled;
    const nextImapPort =
      dto.imapPort !== undefined
        ? validatePort(dto.imapPort)
        : existing.imapPort;
    const nextUseTls =
      dto.useTls !== undefined ? dto.useTls === true : existing.useTls;
    const nextMailbox =
      dto.mailbox !== undefined
        ? normalizeRequiredString(
            dto.mailbox,
            "mailbox",
            MAX_MAILBOX_NAME_LENGTH,
          )
        : existing.mailbox;
    const nextCredentialId =
      dto.credentialId !== undefined
        ? validateOptionalUuid(dto.credentialId, "credentialId")
        : existing.credentialId;
    const nextSenderAllowlist =
      dto.senderAllowlist !== undefined
        ? validateSenderAllowlist(dto.senderAllowlist)
        : existing.senderAllowlist;
    const nextRequireSpfDkimPass =
      dto.requireSpfDkimPass !== undefined
        ? dto.requireSpfDkimPass === true
        : existing.requireSpfDkimPass;
    const nextSubjectContains =
      dto.subjectContains !== undefined
        ? normalizeOptionalString(
            dto.subjectContains,
            "subjectContains",
            MAX_SUBJECT_CONTAINS_LENGTH,
          )
        : existing.subjectContains;
    const nextTargetKind =
      dto.targetKind !== undefined
        ? validateTargetKind(dto.targetKind)
        : existing.targetKind;
    const nextTargetId =
      dto.targetId !== undefined
        ? validateUuid(dto.targetId, "targetId")
        : existing.targetId;
    const nextCooldownSeconds =
      dto.cooldownSeconds !== undefined
        ? validateCooldownSeconds(dto.cooldownSeconds)
        : existing.cooldownSeconds;
    const nextProjectId =
      dto.projectId !== undefined
        ? validateOptionalUuid(dto.projectId, "projectId")
        : existing.projectId;

    const patch: Partial<InboundEmailTrigger> = {
      name: nextName,
      enabled: nextEnabled,
      imapHost: nextImapHost,
      imapPort: nextImapPort,
      useTls: nextUseTls,
      allowPrivateNetwork: nextAllowPrivateNetwork,
      mailbox: nextMailbox,
      credentialId: nextCredentialId,
      senderAllowlist: nextSenderAllowlist,
      requireSpfDkimPass: nextRequireSpfDkimPass,
      subjectContains: nextSubjectContains,
      targetKind: nextTargetKind,
      targetId: nextTargetId,
      cooldownSeconds: nextCooldownSeconds,
      projectId: nextProjectId,
    };

    await this.triggerRepo.update({ id: existing.id }, patch);
    const refreshed =
      (await this.triggerRepo.findOne({ where: { id: existing.id } })) ??
      Object.assign({}, existing, patch);

    const changedFields = (Object.keys(dto) as string[]).filter(
      (key) => (dto as Record<string, unknown>)[key] !== undefined,
    );

    const actor = resolveAuditActor(user);
    await this.writeAudit({
      ...actor,
      action: "inbound_email.update",
      resource: INBOUND_EMAIL_AUDIT_RESOURCE,
      resourceId: existing.id,
      detail: {
        changedFields,
        enabled: refreshed.enabled,
        imapHost: refreshed.imapHost,
        imapPort: refreshed.imapPort,
        allowPrivateNetwork: refreshed.allowPrivateNetwork,
        hasCredential: Boolean(refreshed.credentialId),
        allowlistCount: refreshed.senderAllowlist.length,
        requireSpfDkimPass: refreshed.requireSpfDkimPass,
      },
      result: "success",
    });

    const statsMap = await this.loadDeliveryStatsMap([refreshed.id]);
    return toInboundEmailTriggerView(refreshed, statsMap.get(refreshed.id));
  }

  async deleteTrigger(
    id: string,
    user?: RequestUser | null,
  ): Promise<DeleteInboundEmailTriggerResponseDto> {
    const existing = await this.requireTrigger(id);
    await this.triggerRepo.delete({ id: existing.id });

    const actor = resolveAuditActor(user);
    await this.writeAudit({
      ...actor,
      action: "inbound_email.delete",
      resource: INBOUND_EMAIL_AUDIT_RESOURCE,
      resourceId: existing.id,
      detail: {
        name: existing.name,
        imapHost: existing.imapHost,
        mailbox: existing.mailbox,
      },
      result: "success",
    });

    return { deleted: true, id: existing.id };
  }

  async listDeliveries(
    triggerId: string,
    query: ListInboundEmailDeliveriesQueryDto = {},
    user?: RequestUser | null,
  ): Promise<InboundEmailDeliveryListResponseDto> {
    const trigger = await this.requireTrigger(triggerId);
    await this.assertTriggerAccess(trigger, user);

    const rawLimit = query.limit ?? DEFAULT_DELIVERIES_LIMIT;
    const limit = Math.min(
      MAX_DELIVERIES_LIMIT,
      Math.max(
        1,
        Number.isFinite(rawLimit)
          ? Math.trunc(rawLimit)
          : DEFAULT_DELIVERIES_LIMIT,
      ),
    );

    const where: FindOptionsWhere<InboundEmailDelivery> = {
      triggerId: trigger.id,
    };
    if (query.outcome) {
      if (
        !(INBOUND_EMAIL_DELIVERY_OUTCOMES as readonly string[]).includes(
          query.outcome,
        )
      ) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: `outcome must be one of: ${INBOUND_EMAIL_DELIVERY_OUTCOMES.join(", ")}.`,
        });
      }
      where.outcome = query.outcome;
    }

    const rows = await this.deliveryRepo.find({
      where,
      order: { createdAt: "DESC" },
      take: limit,
    });

    const items = rows.map(toInboundEmailDeliveryView);
    return {
      triggerId: trigger.id,
      items,
      total: items.length,
    };
  }

  /**
   * 干跑模拟入站邮件评估（HTTP 200，零数据库写入、零水位推进、零外部派发）。
   */
  async simulateIntake(
    triggerId: string,
    dto: SimulateInboundEmailIntakeDto,
    user?: RequestUser | null,
  ): Promise<SimulateInboundEmailIntakeResponseDto> {
    const trigger = await this.requireTrigger(triggerId);
    await this.assertTriggerAccess(trigger, user);

    const effectiveUid =
      dto.imapUid !== undefined && dto.imapUid !== null
        ? dto.imapUid
        : trigger.lastSeenUid + 1;

    const evaluation = evaluateInboundEmailMessage(
      {
        senderAllowlist: trigger.senderAllowlist ?? [],
        requireSpfDkimPass: trigger.requireSpfDkimPass,
        subjectContains: trigger.subjectContains,
        lastSeenUid: trigger.lastSeenUid,
      },
      {
        messageId: dto.messageId ?? "<dry-run-sample@inbound-email.local>",
        imapUid: effectiveUid,
        from: dto.from,
        subject: dto.subject,
        body: dto.body,
        spfPass: dto.spfPass,
        dkimPass: dto.dkimPass,
        authenticationResults: dto.authenticationResults,
      },
    );

    const dryRunOutcome: SimulateInboundEmailIntakeResponseDto["outcome"] =
      evaluation.wouldDispatch
        ? "dry_run"
        : (evaluation.outcome as
            | "deduped"
            | "rejected_sender"
            | "rejected_auth"
            | "rejected_filter");

    return {
      triggerId: trigger.id,
      dryRun: true,
      wouldDispatch: evaluation.wouldDispatch,
      outcome: dryRunOutcome,
      gateDecision: evaluation.gateDecision,
      rejectionReason: evaluation.rejectionReason,
      checks: evaluation.checks,
      senderRedacted: evaluation.senderRedacted,
      subjectRedacted: evaluation.subjectRedacted,
      secretsRedacted: evaluation.secretsRedacted,
      promptInjectionDetected: evaluation.promptInjectionDetected,
      promptInjectionAlerts: evaluation.promptInjectionAlerts,
      fencedPrompt: evaluation.fencedPrompt,
      policy: evaluation.policy,
    };
  }

  /**
   * 运行时 IMAP 轮询接入入口：
   *  - 校验触发器处于启用状态；
   *  - 按 `(trigger_id, message_id)` 去重；
   *  - 通过 `evaluateInboundEmailMessage` 校验单调 UID 水位、白名单、SPF/DKIM 与主题过滤；
   *  - 检查冷却窗口；
   *  - 仅持久化脱敏投递流水，单调推进 `last_seen_uid`，并以 `RESTRICTED_EMAIL_READER_POLICY` 派发。
   */
  async processInboundEmail(
    triggerId: string,
    email: InboundEmailMessageInput & { messageId: string },
    dispatchFn?: InboundEmailDispatchFn,
    now: Date = new Date(),
  ): Promise<ProcessInboundEmailResult> {
    const trigger = await this.requireTrigger(triggerId);
    if (!trigger.enabled) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `Inbound email trigger ${trigger.id} is disabled.`,
      });
    }

    const messageId = normalizeRequiredString(
      email.messageId,
      "messageId",
      255,
    );

    const evaluation = evaluateInboundEmailMessage(
      {
        senderAllowlist: trigger.senderAllowlist ?? [],
        requireSpfDkimPass: trigger.requireSpfDkimPass,
        subjectContains: trigger.subjectContains,
        lastSeenUid: trigger.lastSeenUid,
      },
      { ...email, messageId },
    );

    const existingDelivery = await this.deliveryRepo.findOne({
      where: { triggerId: trigger.id, messageId },
    });
    if (existingDelivery) {
      return {
        delivery: existingDelivery,
        evaluation: {
          ...evaluation,
          wouldDispatch: false,
          outcome: "deduped",
          gateDecision: "deduped",
          rejectionReason: "Duplicate (triggerId, messageId) delivery.",
        },
        dispatched: false,
        sessionId: existingDelivery.sessionId ?? null,
      };
    }

    let finalOutcome: InboundEmailDeliveryOutcome = evaluation.outcome;
    let sessionId: string | null = null;
    let dispatched = false;

    // 冷却窗防风暴：在 cooldownSeconds 内已存在成功派发则降级为 deduped
    if (evaluation.wouldDispatch && trigger.cooldownSeconds > 0) {
      const latestDispatched = await this.deliveryRepo.findOne({
        where: { triggerId: trigger.id, outcome: "dispatched" },
        order: { createdAt: "DESC" },
      });
      if (latestDispatched?.createdAt) {
        const elapsedSec =
          (now.getTime() - new Date(latestDispatched.createdAt).getTime()) /
          1000;
        if (elapsedSec >= 0 && elapsedSec < trigger.cooldownSeconds) {
          finalOutcome = "deduped";
        }
      }
    }

    const imapUidNum =
      typeof email.imapUid === "bigint"
        ? Number(email.imapUid)
        : typeof email.imapUid === "number" && Number.isFinite(email.imapUid)
          ? Math.max(0, Math.trunc(email.imapUid))
          : null;

    const deliveryEntity = this.deliveryRepo.create({
      triggerId: trigger.id,
      messageId,
      imapUid: imapUidNum,
      senderRedacted: evaluation.senderRedacted,
      subjectRedacted: evaluation.subjectRedacted,
      spfDkimOk: evaluation.checks.spfDkimOk,
      outcome: finalOutcome,
      sessionId: null,
    });

    // 并发幂等核心不变量：先原子预占 `(trigger_id, message_id)`（ON CONFLICT DO NOTHING
    // 或唯一键 23505 拦截），获胜者才可调用 `dispatchFn`，杜绝并发双派发。
    const reservation = await this.reserveInboundDelivery(deliveryEntity);
    if (!reservation.reserved || !reservation.delivery) {
      const dup = reservation.existing ?? deliveryEntity;
      return {
        delivery: dup,
        evaluation: {
          ...evaluation,
          wouldDispatch: false,
          outcome: "deduped",
          gateDecision: "deduped",
          rejectionReason: "Concurrent duplicate (triggerId, messageId).",
        },
        dispatched: false,
        sessionId: dup.sessionId ?? null,
      };
    }

    const savedDelivery = reservation.delivery;

    if (evaluation.wouldDispatch && finalOutcome === "dispatched") {
      if (dispatchFn) {
        const result = await dispatchFn({
          trigger,
          evaluation,
          fencedPrompt: evaluation.fencedPrompt,
          policy: RESTRICTED_EMAIL_READER_POLICY,
        });
        sessionId = result?.sessionId ?? null;
      }
      dispatched = true;

      if (sessionId) {
        savedDelivery.sessionId = sessionId;
        if (typeof this.deliveryRepo.update === "function") {
          await this.deliveryRepo.update(
            { id: savedDelivery.id },
            { sessionId },
          );
        }
      }
    }

    // 单调推进高水位游标（数据库级 GREATEST + 条件 WHERE，乱序并发绝不倒退）
    if (imapUidNum !== null && imapUidNum > trigger.lastSeenUid) {
      await this.advanceLastSeenUidMonotonically(trigger.id, imapUidNum);
    }

    return {
      delivery: savedDelivery,
      evaluation: {
        ...evaluation,
        wouldDispatch: dispatched,
        outcome: finalOutcome,
      },
      dispatched,
      sessionId,
    };
  }

  // ─── Internal Helpers ──────────────────────────────────────────────────────

  private async reserveInboundDelivery(
    deliveryEntity: InboundEmailDelivery,
  ): Promise<{
    reserved: boolean;
    delivery?: InboundEmailDelivery;
    existing?: InboundEmailDelivery | null;
  }> {
    if (typeof this.deliveryRepo.createQueryBuilder === "function") {
      const qb = this.deliveryRepo.createQueryBuilder();
      if (qb && typeof qb.insert === "function") {
        const insertResult = await qb
          .insert()
          .into(InboundEmailDelivery)
          .values({
            triggerId: deliveryEntity.triggerId,
            messageId: deliveryEntity.messageId,
            imapUid: deliveryEntity.imapUid,
            senderRedacted: deliveryEntity.senderRedacted,
            subjectRedacted: deliveryEntity.subjectRedacted,
            spfDkimOk: deliveryEntity.spfDkimOk,
            outcome: deliveryEntity.outcome,
            sessionId: null,
          })
          .orIgnore()
          .returning(["id", "created_at"])
          .execute();

        const rawRow = Array.isArray(insertResult?.raw)
          ? (insertResult.raw[0] as
              { id?: string; created_at?: Date | string } | undefined)
          : undefined;
        const insertedId =
          rawRow?.id ??
          (insertResult?.identifiers?.[0]?.id as string | undefined) ??
          null;

        if (!insertedId) {
          const existing = await this.deliveryRepo.findOne({
            where: {
              triggerId: deliveryEntity.triggerId,
              messageId: deliveryEntity.messageId,
            },
          });
          return { reserved: false, existing };
        }

        const saved = Object.assign(deliveryEntity, {
          id: insertedId,
          createdAt: rawRow?.created_at
            ? new Date(rawRow.created_at)
            : (deliveryEntity.createdAt ?? new Date()),
        });
        return { reserved: true, delivery: saved };
      }
    }

    try {
      const saved = await this.deliveryRepo.save(deliveryEntity);
      return { reserved: true, delivery: saved };
    } catch (err) {
      if (isUniqueConstraintError(err)) {
        const existing = await this.deliveryRepo.findOne({
          where: {
            triggerId: deliveryEntity.triggerId,
            messageId: deliveryEntity.messageId,
          },
        });
        return { reserved: false, existing };
      }
      throw err;
    }
  }

  private async advanceLastSeenUidMonotonically(
    triggerId: string,
    imapUid: number,
  ): Promise<void> {
    const queryFn = this.triggerRepo?.manager?.query;
    if (typeof queryFn === "function") {
      await this.triggerRepo.manager.query(SQL_ADVANCE_LAST_SEEN_UID, [
        String(imapUid),
        triggerId,
      ]);
      return;
    }

    // 精简单测替身无 manager.query 时回读最新值再更新，同样保证单调不倒退
    const latest = await this.triggerRepo.findOne({ where: { id: triggerId } });
    if (!latest || imapUid > latest.lastSeenUid) {
      await this.triggerRepo.update(
        { id: triggerId },
        { lastSeenUid: imapUid },
      );
    }
  }

  private async canAccessProject(
    projectId: string | null | undefined,
    user?: RequestUser | null,
  ): Promise<boolean> {
    if (!projectId) return true;
    const caller = resolveCaller(user);
    if (caller.isAdmin) return true;
    if (caller.userId === null) return false;

    const queryFn = this.triggerRepo?.manager?.query;
    if (typeof queryFn !== "function") {
      this.logger.warn(
        `[inbound-email] project_members lookup unavailable (fail-closed) for project=${projectId}`,
      );
      return false;
    }

    try {
      const rows = (await this.triggerRepo.manager.query(
        SQL_CHECK_PROJECT_MEMBERSHIP,
        [projectId, caller.userId],
      )) as unknown[];
      return Array.isArray(rows) && rows.length > 0;
    } catch (err) {
      this.logger.warn(
        `[inbound-email] project_members membership check failed (fail-closed) for project=${projectId}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return false;
    }
  }

  private async assertTriggerAccess(
    trigger: InboundEmailTrigger,
    user?: RequestUser | null,
  ): Promise<void> {
    const allowed = await this.canAccessProject(trigger.projectId, user);
    if (!allowed) {
      throw new AppError("STATUS_NOT_FOUND", {
        detail: `Inbound email trigger ${trigger.id} not found.`,
      });
    }
  }

  private async filterTriggersByProjectAccess(
    triggers: InboundEmailTrigger[],
    user?: RequestUser | null,
  ): Promise<InboundEmailTrigger[]> {
    const caller = resolveCaller(user);
    if (caller.isAdmin) return triggers;

    const scopedIds = Array.from(
      new Set(
        triggers
          .map((t) => t.projectId?.trim().toLowerCase() ?? "")
          .filter((id) => id.length > 0),
      ),
    );
    if (scopedIds.length === 0) return triggers;
    if (caller.userId === null) {
      return triggers.filter((t) => !t.projectId);
    }

    const queryFn = this.triggerRepo?.manager?.query;
    if (typeof queryFn !== "function") {
      this.logger.warn(
        "[inbound-email] project_members batch lookup unavailable (fail-closed)",
      );
      return triggers.filter((t) => !t.projectId);
    }

    try {
      const rows = (await this.triggerRepo.manager.query(
        SQL_LIST_USER_MEMBER_PROJECTS,
        [caller.userId, scopedIds],
      )) as Array<{ projectId?: unknown; project_id?: unknown }>;
      const allowedProjects = new Set<string>();
      if (Array.isArray(rows)) {
        for (const row of rows) {
          const pid =
            typeof row?.projectId === "string"
              ? row.projectId
              : typeof row?.project_id === "string"
                ? row.project_id
                : "";
          if (pid) allowedProjects.add(pid.trim().toLowerCase());
        }
      }
      return triggers.filter(
        (t) =>
          !t.projectId || allowedProjects.has(t.projectId.trim().toLowerCase()),
      );
    } catch (err) {
      this.logger.warn(
        `[inbound-email] project_members batch lookup failed (fail-closed): ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return triggers.filter((t) => !t.projectId);
    }
  }

  private async requireTrigger(id: string): Promise<InboundEmailTrigger> {
    const validId = validateUuid(id, "id");
    const entity = await this.triggerRepo.findOne({ where: { id: validId } });
    if (!entity) {
      throw new AppError("STATUS_NOT_FOUND", {
        detail: `Inbound email trigger ${validId} not found.`,
      });
    }
    return entity;
  }

  private async validateAndNormalizeImapHost(
    rawHost: string,
    allowPrivateNetwork: boolean,
  ): Promise<string> {
    const result = await assertImapHostWithOptionalDns(rawHost, {
      allowPrivateNetwork,
      dnsLookup: this.dnsLookup,
    });
    if (!isImapHostValidationSuccess(result)) {
      throw new AppError("STATUS_BAD_REQUEST", { detail: result.reason });
    }
    return result.normalizedHost;
  }

  private async loadDeliveryStatsMap(
    triggerIds: string[],
  ): Promise<Map<string, InboundEmailDeliveryStatsDto>> {
    const statsMap = new Map<string, InboundEmailDeliveryStatsDto>();
    if (triggerIds.length === 0) return statsMap;

    for (const id of triggerIds) {
      statsMap.set(id, emptyDeliveryStats());
    }

    // 优先用数据库端分组聚合，避免大量历史投递行全量拉取到内存；
    // 单测精简替身未实现 createQueryBuilder 时回退到 repo.find。
    if (typeof this.deliveryRepo.createQueryBuilder === "function") {
      try {
        const rawRows = await this.deliveryRepo
          .createQueryBuilder("d")
          .select("d.triggerId", "triggerId")
          .addSelect("d.outcome", "outcome")
          .addSelect("COUNT(*)", "cnt")
          .addSelect("MAX(d.createdAt)", "lastAt")
          .where("d.triggerId IN (:...ids)", { ids: triggerIds })
          .groupBy("d.triggerId")
          .addGroupBy("d.outcome")
          .getRawMany<{
            triggerId?: string;
            outcome?: string;
            cnt?: string | number;
            lastAt?: Date | string | null;
          }>();

        for (const row of rawRows) {
          const id = row.triggerId;
          if (!id) continue;
          const stats = statsMap.get(id) ?? emptyDeliveryStats();
          const count = Number(row.cnt ?? 0);
          if (Number.isFinite(count) && count > 0) {
            stats.total += count;
            applyOutcomeCount(stats, row.outcome, count);
          }
          if (row.lastAt) {
            const iso =
              row.lastAt instanceof Date
                ? row.lastAt.toISOString()
                : String(row.lastAt);
            if (!stats.lastDeliveryAt || iso > stats.lastDeliveryAt) {
              stats.lastDeliveryAt = iso;
            }
          }
          statsMap.set(id, stats);
        }
        return statsMap;
      } catch (err) {
        this.logger.warn(
          `Delivery stats aggregation query failed, falling back to repo.find: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
    }

    const rows = await this.deliveryRepo.find({
      where: { triggerId: In(triggerIds) },
    });
    for (const row of rows) {
      const stats = statsMap.get(row.triggerId) ?? emptyDeliveryStats();
      stats.total += 1;
      applyOutcomeCount(stats, row.outcome, 1);
      const iso =
        row.createdAt instanceof Date
          ? row.createdAt.toISOString()
          : String(row.createdAt);
      if (!stats.lastDeliveryAt || iso > stats.lastDeliveryAt) {
        stats.lastDeliveryAt = iso;
      }
      statsMap.set(row.triggerId, stats);
    }
    return statsMap;
  }

  private async writeAudit(payload: AuditLogPayload): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log(payload);
    } catch (err) {
      this.logger.warn(
        `Failed to write inbound email audit log (${payload.action}): ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }
}

function applyOutcomeCount(
  stats: InboundEmailDeliveryStatsDto,
  outcome: string | undefined,
  count: number,
): void {
  switch (outcome) {
    case "dispatched":
      stats.dispatched += count;
      break;
    case "deduped":
      stats.deduped += count;
      break;
    case "rejected_sender":
      stats.rejectedSender += count;
      break;
    case "rejected_auth":
      stats.rejectedAuth += count;
      break;
    case "rejected_filter":
      stats.rejectedFilter += count;
      break;
    default:
      break;
  }
}
