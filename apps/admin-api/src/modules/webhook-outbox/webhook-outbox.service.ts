// ALLOW: Wave 44–58 功能与测试集中本文件（非注释行 1225 > 900）；拆分属独立重构任务，先登记 ALLOW 豁免。
import { Inject, Injectable, Logger, Optional } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { InjectRepository } from "@nestjs/typeorm";
import { FindOptionsWhere, In, MoreThanOrEqual, Repository } from "typeorm";

import { AppError } from "../../common/errors/app-error";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { assertSafeHttpUrl } from "../../common/utils/safe-http.util";
import { AuditService } from "../audit/audit.service";
import {
  sanitizeEndpointUrl,
  sanitizeErrorMessage,
  sanitizePayloadPreview,
} from "../delivery-diagnostics/delivery-diagnostics.sanitize";
import type {
  BulkReplayWebhookDeliveriesDto,
  BulkReplayWebhookDeliveriesResponseDto,
  EnqueueWebhookDeliveryDto,
  EnqueueWebhookDeliveryResponseDto,
  GetWebhookOutboxSloQueryDto,
  ListWebhookDeliveriesQueryDto,
  ReplayWebhookDeliveryResponseDto,
  ResetWebhookCircuitResponseDto,
  WebhookEndpointCircuitViewDto,
  WebhookOutboxDeliveryListResponseDto,
  WebhookOutboxDeliveryViewDto,
  WebhookOutboxSloResponseDto,
} from "./dto/webhook-outbox.dto";
import {
  WEBHOOK_ENDPOINT_CIRCUIT_AUDIT_RESOURCE,
  WebhookEndpointCircuit,
  type WebhookCircuitState,
} from "./entities/webhook-endpoint-circuit.entity";
import {
  WEBHOOK_DELIVERY_STATUSES,
  WEBHOOK_OUTBOX_DELIVERY_AUDIT_RESOURCE,
  WEBHOOK_REPLAYABLE_STATUSES,
  WebhookOutboxDelivery,
  type WebhookDeliveryStatus,
  type WebhookReplayableStatus,
} from "./entities/webhook-outbox-delivery.entity";
import {
  WEBHOOK_DEFAULT_BACKOFF_BASE_MS,
  WEBHOOK_DEFAULT_BACKOFF_MAX_MS,
  WEBHOOK_DEFAULT_COOLDOWN_MS,
  WEBHOOK_DEFAULT_FAILURE_THRESHOLD,
  WEBHOOK_DEFAULT_MAX_ATTEMPTS,
  WEBHOOK_MAX_BULK_REPLAY_LIMIT,
  clampSloWindowHours,
  computeDeliverySlo,
  computePayloadSha256,
  computeRetryBackoffMs,
  isRetryableHttpStatus,
  maskSigningSecret,
  resolveEffectiveCircuitState,
} from "./webhook-outbox.util";

const MS_PER_HOUR = 3_600_000;
const MAX_ENDPOINT_KEY_LEN = 160;
const MAX_EVENT_TYPE_LEN = 120;
const MAX_TARGET_URL_LEN = 512;
const MAX_PAYLOAD_BYTES = 256 * 1024;
const DEFAULT_LIST_LIMIT = 50;
const MAX_LIST_LIMIT = 200;
const MIN_MAX_ATTEMPTS = 1;
const MAX_MAX_ATTEMPTS = 20;
const MIN_FAILURE_THRESHOLD = 1;
const MAX_FAILURE_THRESHOLD = 50;
const MAX_SLO_DELIVERY_SAMPLE = 10_000;
const MAX_SLO_CIRCUITS_LIMIT = 500;
const MAX_CIRCUIT_CAS_RETRIES = 4;
const CONTROL_CHARS_RE = /[\u0000-\u001F\u007F]/;

function isPgUniqueViolation(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const rec = err as { code?: unknown; driverError?: { code?: unknown } };
  return rec.code === "23505" || rec.driverError?.code === "23505";
}

/**
 * Optional DI token allowing unit tests to override the outbound URL validator
 * without bypassing SSRF defaults in production (defaults to `assertSafeHttpUrl`).
 */
export const WEBHOOK_OUTBOX_URL_VALIDATOR = Symbol(
  "WEBHOOK_OUTBOX_URL_VALIDATOR",
);

export type WebhookOutboxUrlValidator = (
  rawUrl: string,
  opts?: { allowPrivateNetwork?: boolean },
) => Promise<URL>;

export interface RecordDeliveryAttemptOutcomeInput {
  success: boolean;
  httpStatus?: number | null;
  latencyMs?: number | null;
  error?: string | null;
  cooldownMs?: number;
  backoffBaseMs?: number;
  backoffMaxMs?: number;
}

export interface RecordDeliveryAttemptOutcomeResult {
  delivery: WebhookOutboxDeliveryViewDto;
  circuit: WebhookEndpointCircuitViewDto;
}

const CIRCUIT_STATE_PRIORITY: Readonly<Record<WebhookCircuitState, number>> = {
  open: 0,
  half_open: 1,
  closed: 2,
};

function parsePositiveIntUserId(
  raw: string | number | null | undefined,
): number | null {
  if (typeof raw === "number") {
    return Number.isInteger(raw) && raw > 0 ? raw : null;
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!/^\d+$/.test(trimmed)) return null;
    const parsed = Number.parseInt(trimmed, 10);
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
  }
  return null;
}

function requireCleanIdentifier(
  raw: string | undefined,
  maxLen: number,
  fieldLabel: string,
): string {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: `${fieldLabel} must not be empty.`,
    });
  }
  if (trimmed.length > maxLen) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: `${fieldLabel} must not exceed ${maxLen} characters.`,
    });
  }
  if (CONTROL_CHARS_RE.test(trimmed)) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: `${fieldLabel} must not contain control characters.`,
    });
  }
  return trimmed;
}

function normalizeOptionalFilter(
  raw: string | undefined,
  maxLen: number,
  fieldLabel: string,
): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (trimmed.length > maxLen) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: `${fieldLabel} must not exceed ${maxLen} characters.`,
    });
  }
  if (CONTROL_CHARS_RE.test(trimmed)) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: `${fieldLabel} must not contain control characters.`,
    });
  }
  return trimmed;
}

function validatePlainObjectPayload(raw: unknown): Record<string, unknown> {
  if (
    !raw ||
    typeof raw !== "object" ||
    Array.isArray(raw) ||
    raw instanceof Date
  ) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: "payload must be a plain JSON object.",
    });
  }
  return raw as Record<string, unknown>;
}

function validateBoundedInt(
  raw: number | undefined,
  fallback: number,
  min: number,
  max: number,
  fieldLabel: string,
): number {
  const value = raw ?? fallback;
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < min ||
    value > max
  ) {
    throw new AppError("STATUS_BAD_REQUEST", {
      detail: `${fieldLabel} must be an integer between ${min} and ${max}.`,
    });
  }
  return value;
}

function toIsoOrNull(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  const dt = value instanceof Date ? value : new Date(value);
  return Number.isNaN(dt.getTime()) ? null : dt.toISOString();
}

function toIso(
  value: Date | string | null | undefined,
  fallback: Date,
): string {
  return toIsoOrNull(value) ?? fallback.toISOString();
}

@Injectable()
export class WebhookOutboxService {
  private readonly logger = new Logger(WebhookOutboxService.name);

  constructor(
    @InjectRepository(WebhookOutboxDelivery)
    private readonly deliveryRepo: Repository<WebhookOutboxDelivery>,
    @InjectRepository(WebhookEndpointCircuit)
    private readonly circuitRepo: Repository<WebhookEndpointCircuit>,
    @Optional()
    private readonly config: ConfigService | null = null,
    @Optional()
    private readonly audit: AuditService | null = null,
    @Optional()
    @Inject(WEBHOOK_OUTBOX_URL_VALIDATOR)
    private readonly urlValidator?: WebhookOutboxUrlValidator,
  ) {}

  private ssrfOpts(): { allowPrivateNetwork: boolean } {
    return {
      allowPrivateNetwork:
        this.config?.get<boolean>("eventWebhook.allowPrivateNetwork") === true,
    };
  }

  private async validateOutboundTargetUrl(rawUrl: string): Promise<string> {
    const trimmed = requireCleanIdentifier(
      rawUrl,
      MAX_TARGET_URL_LEN,
      "targetUrl",
    );
    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "targetUrl must be a valid http(s) URL.",
      });
    }
    if (parsed.username || parsed.password) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: "targetUrl must not embed URL credentials.",
      });
    }
    const validator = this.urlValidator ?? assertSafeHttpUrl;
    await validator(trimmed, this.ssrfOpts());
    return trimmed;
  }

  private toDeliveryView(
    row: WebhookOutboxDelivery,
    fallbackNow: Date = new Date(),
  ): WebhookOutboxDeliveryViewDto {
    return {
      id: row.id,
      endpointKey: row.endpointKey,
      targetUrl: sanitizeEndpointUrl(row.targetUrl),
      eventType: row.eventType,
      payloadPreview: sanitizePayloadPreview(row.payloadJson),
      payloadSha256: row.payloadSha256,
      status: row.status,
      attemptCount: row.attemptCount,
      maxAttempts: row.maxAttempts,
      nextAttemptAt: toIsoOrNull(row.nextAttemptAt),
      lastHttpStatus: row.lastHttpStatus ?? null,
      lastLatencyMs: row.lastLatencyMs ?? null,
      lastError: sanitizeErrorMessage(row.lastError),
      hasSigningSecret: Boolean(row.hasSigningSecret),
      signingSecretPrefix: row.hasSigningSecret
        ? (row.signingSecretPrefix ?? "***")
        : null,
      createdBy: row.createdBy ?? null,
      deliveredAt: toIsoOrNull(row.deliveredAt),
      createdAt: toIso(row.createdAt, fallbackNow),
      updatedAt: toIso(row.updatedAt, fallbackNow),
    };
  }

  private toCircuitView(
    circuit: WebhookEndpointCircuit,
    now: Date = new Date(),
  ): WebhookEndpointCircuitViewDto {
    const { effectiveState, cooldownRemainingMs } =
      resolveEffectiveCircuitState(circuit, now);
    return {
      endpointKey: circuit.endpointKey,
      targetUrl: sanitizeEndpointUrl(circuit.targetUrl),
      state: circuit.state,
      effectiveState,
      consecutiveFailures: circuit.consecutiveFailures,
      failureThreshold: circuit.failureThreshold,
      openedAt: toIsoOrNull(circuit.openedAt),
      cooldownUntil: toIsoOrNull(circuit.cooldownUntil),
      cooldownRemainingMs,
      lastError: sanitizeErrorMessage(circuit.lastError),
      hasSigningSecret: Boolean(circuit.hasSigningSecret),
      signingSecretPrefix: circuit.hasSigningSecret
        ? (circuit.signingSecretPrefix ?? "***")
        : null,
      updatedAt: toIso(circuit.updatedAt, now),
    };
  }

  private async writeAudit(payload: {
    user?: AuthUser | null;
    action: string;
    resource: string;
    resourceId: string;
    detail?: Record<string, unknown>;
  }): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log({
        userId: parsePositiveIntUserId(payload.user?.id) ?? undefined,
        username: payload.user?.username,
        action: payload.action,
        resource: payload.resource,
        resourceId: payload.resourceId,
        detail: payload.detail,
      });
    } catch (err: unknown) {
      this.logger.warn(
        `Audit write failed for ${payload.action}: ` +
          (err instanceof Error ? err.message : String(err)),
      );
    }
  }

  /**
   * Ensures a circuit row exists for `endpointKey` without failing on concurrent
   * duplicate-PK (`23505`) inserts.
   */
  private async ensureCircuitRow(
    initial: Partial<WebhookEndpointCircuit> & { endpointKey: string },
  ): Promise<{ circuit: WebhookEndpointCircuit; inserted: boolean }> {
    if (typeof this.circuitRepo.createQueryBuilder === "function") {
      const insertResult = await this.circuitRepo
        .createQueryBuilder()
        .insert()
        .into(WebhookEndpointCircuit)
        .values(initial)
        .orIgnore()
        .returning(["endpointKey"])
        .execute();
      const fetched = await this.circuitRepo.findOne({
        where: { endpointKey: initial.endpointKey },
      });
      if (fetched) {
        // PostgreSQL + TypeORM ALWAYS populates `insertResult.identifiers` for
        // manual `@PrimaryColumn` entities even on 0-row `ON CONFLICT DO NOTHING`
        // conflicts; only `RETURNING` rows in `insertResult.raw` prove insertion.
        const inserted =
          Array.isArray(insertResult?.raw) && insertResult.raw.length > 0;
        return { circuit: fetched, inserted };
      }
    }

    const existing = await this.circuitRepo.findOne({
      where: { endpointKey: initial.endpointKey },
    });
    if (existing) {
      return { circuit: existing, inserted: false };
    }

    try {
      const created = await this.circuitRepo.save(
        this.circuitRepo.create(initial),
      );
      return { circuit: created, inserted: true };
    } catch (err: unknown) {
      if (isPgUniqueViolation(err)) {
        const raced = await this.circuitRepo.findOne({
          where: { endpointKey: initial.endpointKey },
        });
        if (raced) {
          return { circuit: raced, inserted: false };
        }
      }
      throw err;
    }
  }

  /**
   * Conditionally transitions an `open` circuit whose cooldown has elapsed to `half_open`,
   * without clobbering concurrent `resetCircuit()` or failure updates.
   */
  private async transitionOpenCircuitToHalfOpen(
    endpointKey: string,
    now: Date,
  ): Promise<void> {
    if (typeof this.circuitRepo.createQueryBuilder === "function") {
      await this.circuitRepo
        .createQueryBuilder()
        .update(WebhookEndpointCircuit)
        .set({ state: "half_open", updatedAt: now })
        .where('"endpoint_key" = :endpointKey', { endpointKey })
        .andWhere('"state" = :openState', { openState: "open" })
        .andWhere('("cooldown_until" IS NULL OR "cooldown_until" <= :now)', {
          now,
        })
        .execute();
      return;
    }

    if (typeof this.circuitRepo.update === "function") {
      await this.circuitRepo.update(
        { endpointKey, state: "open" },
        { state: "half_open", updatedAt: now },
      );
    }
  }

  /**
   * Applies a delivery-attempt failure to the endpoint circuit atomically:
   *  - Never loses concurrent failure increments (`consecutive_failures + 1`);
   *  - Never clobbers a concurrent `resetCircuit()` (`state = 'closed' AND consecutive_failures = 0`)
   *    when the caller observed a previously open or failing circuit;
   *  - Never overwrites metadata columns (`targetUrl`, `failureThreshold`, `signingSecretPrefix`).
   */
  private async recordCircuitFailureOutcome(
    initialCircuit: WebhookEndpointCircuit,
    sanitizedErr: string,
    cooldownUntil: Date,
    now: Date,
  ): Promise<WebhookEndpointCircuit> {
    const endpointKey = initialCircuit.endpointKey;
    const hadPriorFailuresOrOpen =
      initialCircuit.state !== "closed" ||
      initialCircuit.consecutiveFailures > 0;

    if (typeof this.circuitRepo.createQueryBuilder === "function") {
      const tripCondition =
        `"state" = 'half_open' ` +
        `OR ("state" = 'open' AND ("cooldown_until" IS NULL OR "cooldown_until" <= CAST(:nowIso AS timestamptz))) ` +
        `OR ("consecutive_failures" + 1) >= "failure_threshold"`;
      const qb = this.circuitRepo
        .createQueryBuilder()
        .update(WebhookEndpointCircuit)
        .set({
          consecutiveFailures: () => '"consecutive_failures" + 1',
          lastError: sanitizedErr,
          state: () =>
            `CASE WHEN ${tripCondition} THEN 'open' ELSE "state" END`,
          openedAt: () =>
            `CASE WHEN ${tripCondition} THEN CAST(:nowIso AS timestamptz) ELSE "opened_at" END`,
          cooldownUntil: () =>
            `CASE WHEN ${tripCondition} THEN CAST(:cooldownUntilIso AS timestamptz) ELSE "cooldown_until" END`,
          updatedAt: () =>
            `GREATEST("updated_at", CAST(:nowIso AS timestamptz))`,
        })
        .where('"endpoint_key" = :endpointKey', { endpointKey })
        .setParameters({
          nowIso: now.toISOString(),
          cooldownUntilIso: cooldownUntil.toISOString(),
        });

      if (hadPriorFailuresOrOpen) {
        qb.andWhere(
          'NOT ("state" = :closedState AND "consecutive_failures" = 0)',
          { closedState: "closed" },
        );
      }

      await qb.execute();
      const reloaded = await this.circuitRepo.findOne({
        where: { endpointKey },
      });
      if (reloaded) return reloaded;
    }

    if (typeof this.circuitRepo.update === "function") {
      let current: WebhookEndpointCircuit = initialCircuit;
      for (let attempt = 0; attempt < MAX_CIRCUIT_CAS_RETRIES; attempt += 1) {
        if (attempt > 0) {
          const fresh = await this.circuitRepo.findOne({
            where: { endpointKey },
          });
          if (!fresh) break;
          current = fresh;
        }

        if (
          hadPriorFailuresOrOpen &&
          current.state === "closed" &&
          current.consecutiveFailures === 0
        ) {
          return current;
        }

        const effectiveBefore = resolveEffectiveCircuitState(
          current,
          now,
        ).effectiveState;
        const nextFailures = current.consecutiveFailures + 1;
        const shouldTrip =
          effectiveBefore === "half_open" ||
          nextFailures >= current.failureThreshold;

        const patch: Partial<WebhookEndpointCircuit> = {
          consecutiveFailures: nextFailures,
          lastError: sanitizedErr,
          updatedAt:
            current.updatedAt.getTime() > now.getTime()
              ? current.updatedAt
              : now,
        };
        if (shouldTrip) {
          patch.state = "open";
          patch.openedAt = now;
          patch.cooldownUntil = cooldownUntil;
        }

        const res = await this.circuitRepo.update(
          {
            endpointKey,
            state: current.state,
            consecutiveFailures: current.consecutiveFailures,
          },
          patch,
        );
        if (res.affected && res.affected > 0) {
          const reloaded = await this.circuitRepo.findOne({
            where: { endpointKey },
          });
          return reloaded ?? { ...current, ...patch };
        }
      }

      const finalRow = await this.circuitRepo.findOne({
        where: { endpointKey },
      });
      if (finalRow) return finalRow;
    }

    // Minimal repository double fallback (no createQueryBuilder / update).
    const effectiveBefore = resolveEffectiveCircuitState(
      initialCircuit,
      now,
    ).effectiveState;
    initialCircuit.consecutiveFailures += 1;
    initialCircuit.lastError = sanitizedErr;
    initialCircuit.updatedAt = now;
    if (
      effectiveBefore === "half_open" ||
      initialCircuit.consecutiveFailures >= initialCircuit.failureThreshold
    ) {
      initialCircuit.state = "open";
      initialCircuit.openedAt = now;
      initialCircuit.cooldownUntil = cooldownUntil;
    }
    return this.circuitRepo.save(initialCircuit);
  }

  /**
   * GET /webhook-outbox/slo?windowHours=24
   * Returns Delivery SLO KPIs + per-endpoint circuit-breaker health list.
   */
  async getDeliverySlo(
    query: GetWebhookOutboxSloQueryDto = {},
    now: Date = new Date(),
  ): Promise<WebhookOutboxSloResponseDto> {
    const windowHours = clampSloWindowHours(query?.windowHours);
    const windowStart = new Date(now.getTime() - windowHours * MS_PER_HOUR);

    const [windowDeliveries, rawCircuits] = await Promise.all([
      this.deliveryRepo.find({
        select: {
          status: true,
          lastLatencyMs: true,
        },
        where: { createdAt: MoreThanOrEqual(windowStart) },
        order: { createdAt: "DESC" },
        take: MAX_SLO_DELIVERY_SAMPLE,
      }),
      this.circuitRepo.find({
        order: { updatedAt: "DESC" },
        take: MAX_SLO_CIRCUITS_LIMIT,
      }),
    ]);

    const slo = computeDeliverySlo(windowDeliveries, windowHours);
    const circuits = rawCircuits
      .map((circuit) => this.toCircuitView(circuit, now))
      .sort((a, b) => {
        const stateDiff =
          CIRCUIT_STATE_PRIORITY[a.effectiveState] -
          CIRCUIT_STATE_PRIORITY[b.effectiveState];
        if (stateDiff !== 0) return stateDiff;
        return b.updatedAt.localeCompare(a.updatedAt);
      });

    let openBreakersCount = 0;
    let halfOpenBreakersCount = 0;
    for (const c of circuits) {
      if (c.effectiveState === "open") openBreakersCount += 1;
      else if (c.effectiveState === "half_open") halfOpenBreakersCount += 1;
    }

    return {
      windowHours,
      windowStart: windowStart.toISOString(),
      windowEnd: now.toISOString(),
      slo,
      openBreakersCount,
      halfOpenBreakersCount,
      circuits,
    };
  }

  /**
   * GET /webhook-outbox/deliveries
   * Lists deliveries filtered by status, endpointKey, eventType, and limit with sanitized previews.
   */
  async listDeliveries(
    query: ListWebhookDeliveriesQueryDto = {},
  ): Promise<WebhookOutboxDeliveryListResponseDto> {
    const limit = validateBoundedInt(
      query?.limit,
      DEFAULT_LIST_LIMIT,
      1,
      MAX_LIST_LIMIT,
      "limit",
    );

    const where: FindOptionsWhere<WebhookOutboxDelivery> = {};
    if (query?.status !== undefined && query.status !== null) {
      const normalizedStatus = String(
        query.status,
      ).trim() as WebhookDeliveryStatus;
      if (
        !(WEBHOOK_DELIVERY_STATUSES as readonly string[]).includes(
          normalizedStatus,
        )
      ) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: `status must be one of: ${WEBHOOK_DELIVERY_STATUSES.join(", ")}.`,
        });
      }
      where.status = normalizedStatus;
    }

    const endpointKey = normalizeOptionalFilter(
      query?.endpointKey,
      MAX_ENDPOINT_KEY_LEN,
      "endpointKey",
    );
    if (endpointKey) {
      where.endpointKey = endpointKey;
    }

    const eventType = normalizeOptionalFilter(
      query?.eventType,
      MAX_EVENT_TYPE_LEN,
      "eventType",
    );
    if (eventType) {
      where.eventType = eventType;
    }

    const [rows, total] = await this.deliveryRepo.findAndCount({
      where,
      order: { createdAt: "DESC" },
      take: limit,
    });

    return {
      items: rows.map((row) => this.toDeliveryView(row)),
      total,
      limit,
    };
  }

  /**
   * POST /webhook-outbox/enqueue
   * SSRF-validates targetUrl, scrubs secret display metadata, computes payloadSha256,
   * enforces open circuit breaker state, persists delivery, and writes audit log.
   */
  async enqueueDelivery(
    dto: EnqueueWebhookDeliveryDto,
    actor: AuthUser,
    now: Date = new Date(),
  ): Promise<EnqueueWebhookDeliveryResponseDto> {
    const endpointKey = requireCleanIdentifier(
      dto?.endpointKey,
      MAX_ENDPOINT_KEY_LEN,
      "endpointKey",
    );
    const eventType = requireCleanIdentifier(
      dto?.eventType,
      MAX_EVENT_TYPE_LEN,
      "eventType",
    );
    const targetUrl = await this.validateOutboundTargetUrl(dto?.targetUrl);
    const payload = validatePlainObjectPayload(dto?.payload);
    const maxAttempts = validateBoundedInt(
      dto?.maxAttempts,
      WEBHOOK_DEFAULT_MAX_ATTEMPTS,
      MIN_MAX_ATTEMPTS,
      MAX_MAX_ATTEMPTS,
      "maxAttempts",
    );
    const requestedThreshold =
      dto?.failureThreshold !== undefined
        ? validateBoundedInt(
            dto.failureThreshold,
            WEBHOOK_DEFAULT_FAILURE_THRESHOLD,
            MIN_FAILURE_THRESHOLD,
            MAX_FAILURE_THRESHOLD,
            "failureThreshold",
          )
        : undefined;

    const { canonicalJson, sha256: payloadSha256 } =
      computePayloadSha256(payload);
    if (Buffer.byteLength(canonicalJson, "utf8") > MAX_PAYLOAD_BYTES) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `payload serialized size must not exceed ${MAX_PAYLOAD_BYTES} bytes.`,
      });
    }

    const secretMeta = maskSigningSecret(dto?.signingSecret);

    const { circuit: ensuredCircuit, inserted: circuitInserted } =
      await this.ensureCircuitRow({
        endpointKey,
        targetUrl,
        state: "closed",
        consecutiveFailures: 0,
        failureThreshold:
          requestedThreshold ?? WEBHOOK_DEFAULT_FAILURE_THRESHOLD,
        openedAt: null,
        cooldownUntil: null,
        lastError: null,
        hasSigningSecret: secretMeta.hasSigningSecret,
        signingSecretPrefix: secretMeta.signingSecretPrefix,
        updatedAt: now,
      });

    let circuit = ensuredCircuit;
    let deliveryStatus: WebhookDeliveryStatus = "pending";
    let nextAttemptAt: Date | null = now;
    let initialError: string | null = null;
    let enqueuedAsCircuitOpen = false;

    if (!circuitInserted) {
      const resolved = resolveEffectiveCircuitState(circuit, now);
      let transitionedToHalfOpen = false;
      if (circuit.state === "open" && resolved.effectiveState === "open") {
        deliveryStatus = "circuit_open";
        nextAttemptAt = circuit.cooldownUntil ?? now;
        initialError = sanitizeErrorMessage(
          circuit.lastError ?? "Circuit breaker is open for endpoint.",
        );
        enqueuedAsCircuitOpen = true;
      } else if (
        circuit.state === "open" &&
        resolved.effectiveState === "half_open"
      ) {
        transitionedToHalfOpen = true;
      }

      const metadataPatch: Partial<WebhookEndpointCircuit> = {
        targetUrl,
        updatedAt: now,
      };
      if (requestedThreshold !== undefined) {
        metadataPatch.failureThreshold = requestedThreshold;
      }
      if (secretMeta.hasSigningSecret) {
        metadataPatch.hasSigningSecret = true;
        metadataPatch.signingSecretPrefix = secretMeta.signingSecretPrefix;
      }

      const canTargetedUpdate =
        typeof this.circuitRepo.createQueryBuilder === "function" ||
        typeof this.circuitRepo.update === "function";

      if (canTargetedUpdate) {
        if (transitionedToHalfOpen) {
          await this.transitionOpenCircuitToHalfOpen(endpointKey, now);
        }
        const metadataChanged =
          circuit.targetUrl !== targetUrl ||
          (requestedThreshold !== undefined &&
            circuit.failureThreshold !== requestedThreshold) ||
          (secretMeta.hasSigningSecret &&
            (!circuit.hasSigningSecret ||
              circuit.signingSecretPrefix !== secretMeta.signingSecretPrefix));
        if (metadataChanged && typeof this.circuitRepo.update === "function") {
          await this.circuitRepo.update({ endpointKey }, metadataPatch);
        } else if (
          metadataChanged &&
          typeof this.circuitRepo.createQueryBuilder === "function"
        ) {
          await this.circuitRepo
            .createQueryBuilder()
            .update(WebhookEndpointCircuit)
            .set(metadataPatch)
            .where('"endpoint_key" = :endpointKey', { endpointKey })
            .execute();
        }
        const refreshed = await this.circuitRepo.findOne({
          where: { endpointKey },
        });
        if (refreshed) {
          circuit = refreshed;
        }
      } else {
        Object.assign(circuit, metadataPatch);
        if (transitionedToHalfOpen) {
          circuit.state = "half_open";
        }
        circuit = await this.circuitRepo.save(circuit);
      }
    }

    const effectiveHasSecret =
      secretMeta.hasSigningSecret || Boolean(circuit.hasSigningSecret);
    const effectiveSecretPrefix = secretMeta.hasSigningSecret
      ? secretMeta.signingSecretPrefix
      : circuit.signingSecretPrefix;

    const saved = await this.deliveryRepo.save(
      this.deliveryRepo.create({
        endpointKey,
        targetUrl,
        eventType,
        payloadJson: payload,
        payloadSha256,
        status: deliveryStatus,
        attemptCount: 0,
        maxAttempts,
        nextAttemptAt,
        lastHttpStatus: null,
        lastLatencyMs: null,
        lastError: initialError,
        hasSigningSecret: effectiveHasSecret,
        signingSecretPrefix: effectiveSecretPrefix,
        createdBy: parsePositiveIntUserId(actor?.id),
        deliveredAt: null,
      }),
    );

    await this.writeAudit({
      user: actor,
      action: "webhook_outbox.enqueue",
      resource: WEBHOOK_OUTBOX_DELIVERY_AUDIT_RESOURCE,
      resourceId: saved.id,
      detail: {
        endpointKey,
        eventType,
        targetUrl: sanitizeEndpointUrl(targetUrl),
        payloadSha256,
        status: saved.status,
        circuitState: circuit.state,
        enqueuedAsCircuitOpen,
        hasSigningSecret: effectiveHasSecret,
        signingSecretPrefix: effectiveSecretPrefix,
      },
    });

    return {
      delivery: this.toDeliveryView(saved, now),
      circuitState: circuit.state,
      enqueuedAsCircuitOpen,
    };
  }

  /**
   * POST /webhook-outbox/deliveries/:id/replay
   * Re-arms a `dead_letter` or `circuit_open` delivery back to `pending` with `nextAttemptAt = now`.
   */
  async replayDelivery(
    id: string,
    actor: AuthUser,
    now: Date = new Date(),
  ): Promise<ReplayWebhookDeliveryResponseDto> {
    const existing = await this.deliveryRepo.findOne({ where: { id } });
    if (!existing) {
      throw new AppError("STATUS_NOT_FOUND", {
        detail: `Webhook outbox delivery ${id} not found.`,
      });
    }

    if (
      existing.status !== "dead_letter" &&
      existing.status !== "circuit_open"
    ) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `Only dead_letter or circuit_open deliveries can be replayed (current status: ${existing.status}).`,
      });
    }

    const previousStatus: WebhookReplayableStatus = existing.status;
    const replayPatch: Partial<WebhookOutboxDelivery> = {
      status: "pending",
      attemptCount: 0,
      nextAttemptAt: now,
      lastError: null,
      deliveredAt: null,
      updatedAt: now,
    };

    let saved: WebhookOutboxDelivery;
    if (typeof this.deliveryRepo.createQueryBuilder === "function") {
      const updateResult = await this.deliveryRepo
        .createQueryBuilder()
        .update(WebhookOutboxDelivery)
        .set(replayPatch)
        .where('"id" = :id', { id })
        .andWhere('"status" IN (:...replayable)', {
          replayable: [...WEBHOOK_REPLAYABLE_STATUSES],
        })
        .execute();

      if (!updateResult.affected || updateResult.affected === 0) {
        const current = await this.deliveryRepo.findOne({ where: { id } });
        if (!current) {
          throw new AppError("STATUS_NOT_FOUND", {
            detail: `Webhook outbox delivery ${id} not found.`,
          });
        }
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: `Only dead_letter or circuit_open deliveries can be replayed (current status: ${current.status}).`,
        });
      }

      saved =
        (await this.deliveryRepo.findOne({ where: { id } })) ??
        Object.assign(existing, replayPatch);
    } else if (typeof this.deliveryRepo.update === "function") {
      const updateResult = await this.deliveryRepo.update(
        { id, status: In([...WEBHOOK_REPLAYABLE_STATUSES]) },
        replayPatch,
      );

      if (!updateResult.affected || updateResult.affected === 0) {
        const current = await this.deliveryRepo.findOne({ where: { id } });
        if (!current) {
          throw new AppError("STATUS_NOT_FOUND", {
            detail: `Webhook outbox delivery ${id} not found.`,
          });
        }
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: `Only dead_letter or circuit_open deliveries can be replayed (current status: ${current.status}).`,
        });
      }

      saved =
        (await this.deliveryRepo.findOne({ where: { id } })) ??
        Object.assign(existing, replayPatch);
    } else {
      Object.assign(existing, replayPatch);
      saved = await this.deliveryRepo.save(existing);
    }

    await this.writeAudit({
      user: actor,
      action: "webhook_outbox.replay",
      resource: WEBHOOK_OUTBOX_DELIVERY_AUDIT_RESOURCE,
      resourceId: saved.id,
      detail: {
        endpointKey: saved.endpointKey,
        eventType: saved.eventType,
        previousStatus,
        newStatus: saved.status,
      },
    });

    return {
      delivery: this.toDeliveryView(saved, now),
      previousStatus,
    };
  }

  /**
   * POST /webhook-outbox/deliveries/bulk-replay
   * Replays up to 50 `dead_letter` deliveries matching optional `endpointKey` and `eventType`.
   */
  async bulkReplayDeliveries(
    dto: BulkReplayWebhookDeliveriesDto = {},
    actor: AuthUser,
    now: Date = new Date(),
  ): Promise<BulkReplayWebhookDeliveriesResponseDto> {
    const limit = validateBoundedInt(
      dto?.limit,
      WEBHOOK_MAX_BULK_REPLAY_LIMIT,
      1,
      WEBHOOK_MAX_BULK_REPLAY_LIMIT,
      "limit",
    );

    const endpointKey = normalizeOptionalFilter(
      dto?.endpointKey,
      MAX_ENDPOINT_KEY_LEN,
      "endpointKey",
    );
    const eventType = normalizeOptionalFilter(
      dto?.eventType,
      MAX_EVENT_TYPE_LEN,
      "eventType",
    );

    const where: FindOptionsWhere<WebhookOutboxDelivery> = {
      status: "dead_letter",
    };
    if (endpointKey) where.endpointKey = endpointKey;
    if (eventType) where.eventType = eventType;

    const canConditionalUpdate =
      typeof this.deliveryRepo.createQueryBuilder === "function" ||
      typeof this.deliveryRepo.update === "function";

    const candidates = await this.deliveryRepo.find({
      ...(canConditionalUpdate ? { select: { id: true } } : {}),
      where,
      order: { createdAt: "ASC" },
      take: limit,
    });

    const replayPatch: Partial<WebhookOutboxDelivery> = {
      status: "pending",
      attemptCount: 0,
      nextAttemptAt: now,
      lastError: null,
      deliveredAt: null,
      updatedAt: now,
    };

    const replayedIds: string[] = [];
    if (candidates.length > 0) {
      if (typeof this.deliveryRepo.createQueryBuilder === "function") {
        const candidateIds = candidates.map((row) => row.id);
        const updateResult = await this.deliveryRepo
          .createQueryBuilder()
          .update(WebhookOutboxDelivery)
          .set(replayPatch)
          .where('"id" IN (:...ids)', { ids: candidateIds })
          .andWhere('"status" = :deadLetterStatus', {
            deadLetterStatus: "dead_letter",
          })
          .returning(["id"])
          .execute();

        const rawRows = Array.isArray(updateResult.raw)
          ? (updateResult.raw as Array<{ id?: unknown }>)
          : [];
        const transitioned = new Set<string>(
          rawRows
            .map((r) => (typeof r?.id === "string" ? r.id : ""))
            .filter((val) => val.length > 0),
        );
        for (const candidateId of candidateIds) {
          if (transitioned.has(candidateId)) {
            replayedIds.push(candidateId);
          }
        }
      } else if (typeof this.deliveryRepo.update === "function") {
        for (const row of candidates) {
          const updateResult = await this.deliveryRepo.update(
            { id: row.id, status: "dead_letter" },
            replayPatch,
          );
          if (updateResult.affected && updateResult.affected > 0) {
            replayedIds.push(row.id);
          }
        }
      } else {
        for (const row of candidates) {
          Object.assign(row, replayPatch);
          const saved = await this.deliveryRepo.save(row);
          replayedIds.push(saved.id);
        }
      }
    }

    await this.writeAudit({
      user: actor,
      action: "webhook_outbox.bulk_replay",
      resource: WEBHOOK_OUTBOX_DELIVERY_AUDIT_RESOURCE,
      resourceId: endpointKey ?? "bulk",
      detail: {
        endpointKey: endpointKey ?? null,
        eventType: eventType ?? null,
        requestedLimit: limit,
        replayedCount: replayedIds.length,
        sampleIds: replayedIds.slice(0, 10),
      },
    });

    return {
      replayedCount: replayedIds.length,
      replayedIds,
      maxBatchLimit: WEBHOOK_MAX_BULK_REPLAY_LIMIT,
    };
  }

  /**
   * POST /webhook-outbox/circuits/:endpointKey/reset
   * Manually closes a circuit breaker, resetting consecutive failures and cooldown state.
   */
  async resetCircuit(
    rawEndpointKey: string,
    actor: AuthUser,
    now: Date = new Date(),
  ): Promise<ResetWebhookCircuitResponseDto> {
    const endpointKey = requireCleanIdentifier(
      rawEndpointKey,
      MAX_ENDPOINT_KEY_LEN,
      "endpointKey",
    );

    const circuit = await this.circuitRepo.findOne({ where: { endpointKey } });
    if (!circuit) {
      throw new AppError("STATUS_NOT_FOUND", {
        detail: `Webhook endpoint circuit '${endpointKey}' not found.`,
      });
    }

    const previousState: WebhookCircuitState = circuit.state;
    const resetPatch: Partial<WebhookEndpointCircuit> = {
      state: "closed",
      consecutiveFailures: 0,
      openedAt: null,
      cooldownUntil: null,
      lastError: null,
      updatedAt: now,
    };

    let saved: WebhookEndpointCircuit;
    if (typeof this.circuitRepo.update === "function") {
      await this.circuitRepo.update({ endpointKey }, resetPatch);
      saved =
        (await this.circuitRepo.findOne({ where: { endpointKey } })) ??
        Object.assign(circuit, resetPatch);
    } else {
      Object.assign(circuit, resetPatch);
      saved = await this.circuitRepo.save(circuit);
    }

    await this.writeAudit({
      user: actor,
      action: "webhook_outbox.circuit_reset",
      resource: WEBHOOK_ENDPOINT_CIRCUIT_AUDIT_RESOURCE,
      resourceId: saved.endpointKey,
      detail: {
        endpointKey: saved.endpointKey,
        targetUrl: sanitizeEndpointUrl(saved.targetUrl),
        previousState,
        newState: saved.state,
      },
    });

    return {
      circuit: this.toCircuitView(saved, now),
      previousState,
    };
  }

  /**
   * Reliability state machine transition when a worker completes an outbound delivery attempt.
   *
   * - Success: marks delivery `delivered` and closes the endpoint circuit breaker.
   * - Failure: increments failure counters, trips circuit breaker to `open` (or re-opens
   *   immediately if a `half_open` probe fails), and transitions delivery to `dead_letter`,
   *   `circuit_open`, or `retrying` with deterministic exponential backoff + jitter.
   */
  async recordDeliveryAttemptOutcome(
    deliveryId: string,
    outcome: RecordDeliveryAttemptOutcomeInput,
    now: Date = new Date(),
  ): Promise<RecordDeliveryAttemptOutcomeResult> {
    const delivery = await this.deliveryRepo.findOne({
      where: { id: deliveryId },
    });
    if (!delivery) {
      throw new AppError("STATUS_NOT_FOUND", {
        detail: `Webhook outbox delivery ${deliveryId} not found.`,
      });
    }

    const { circuit } = await this.ensureCircuitRow({
      endpointKey: delivery.endpointKey,
      targetUrl: delivery.targetUrl,
      state: "closed",
      consecutiveFailures: 0,
      failureThreshold: WEBHOOK_DEFAULT_FAILURE_THRESHOLD,
      openedAt: null,
      cooldownUntil: null,
      lastError: null,
      hasSigningSecret: delivery.hasSigningSecret,
      signingSecretPrefix: delivery.signingSecretPrefix,
      updatedAt: now,
    });

    const normalizedLatency =
      typeof outcome.latencyMs === "number" &&
      Number.isFinite(outcome.latencyMs) &&
      outcome.latencyMs >= 0
        ? Math.round(outcome.latencyMs)
        : null;
    const normalizedHttpStatus =
      typeof outcome.httpStatus === "number" &&
      Number.isInteger(outcome.httpStatus)
        ? outcome.httpStatus
        : null;

    const nextAttemptCount = delivery.attemptCount + 1;

    if (outcome.success) {
      const deliveryPatch: Partial<WebhookOutboxDelivery> = {
        attemptCount: nextAttemptCount,
        lastHttpStatus: normalizedHttpStatus,
        lastLatencyMs: normalizedLatency,
        status: "delivered",
        lastError: null,
        nextAttemptAt: null,
        deliveredAt: now,
        updatedAt: now,
      };
      const circuitClosePatch: Partial<WebhookEndpointCircuit> = {
        state: "closed",
        consecutiveFailures: 0,
        openedAt: null,
        cooldownUntil: null,
        lastError: null,
        updatedAt: now,
      };

      let savedDelivery: WebhookOutboxDelivery;
      let savedCircuit: WebhookEndpointCircuit;

      if (typeof this.deliveryRepo.update === "function") {
        await this.deliveryRepo.update({ id: delivery.id }, deliveryPatch);
        savedDelivery =
          (await this.deliveryRepo.findOne({ where: { id: delivery.id } })) ??
          Object.assign(delivery, deliveryPatch);
      } else {
        Object.assign(delivery, deliveryPatch);
        savedDelivery = await this.deliveryRepo.save(delivery);
      }

      if (typeof this.circuitRepo.update === "function") {
        await this.circuitRepo.update(
          { endpointKey: delivery.endpointKey },
          circuitClosePatch,
        );
        savedCircuit =
          (await this.circuitRepo.findOne({
            where: { endpointKey: delivery.endpointKey },
          })) ?? Object.assign(circuit, circuitClosePatch);
      } else {
        Object.assign(circuit, circuitClosePatch);
        savedCircuit = await this.circuitRepo.save(circuit);
      }

      return {
        delivery: this.toDeliveryView(savedDelivery, now),
        circuit: this.toCircuitView(savedCircuit, now),
      };
    }

    const sanitizedErr = sanitizeErrorMessage(
      outcome.error ??
        (normalizedHttpStatus !== null
          ? `Webhook target returned HTTP ${normalizedHttpStatus}`
          : "Webhook delivery attempt failed"),
    );
    const cooldownMs = Math.max(
      1_000,
      Math.trunc(outcome.cooldownMs ?? WEBHOOK_DEFAULT_COOLDOWN_MS),
    );
    const cooldownUntil = new Date(now.getTime() + cooldownMs);

    const savedCircuit = await this.recordCircuitFailureOutcome(
      circuit,
      sanitizedErr,
      cooldownUntil,
      now,
    );

    const retryable = isRetryableHttpStatus(normalizedHttpStatus);
    let nextStatus: WebhookDeliveryStatus;
    let nextAttemptAt: Date | null;

    if (!retryable || nextAttemptCount >= delivery.maxAttempts) {
      nextStatus = "dead_letter";
      nextAttemptAt = null;
    } else if (savedCircuit.state === "open") {
      nextStatus = "circuit_open";
      nextAttemptAt = savedCircuit.cooldownUntil;
    } else {
      const backoffMs = computeRetryBackoffMs(
        nextAttemptCount,
        outcome.backoffBaseMs ?? WEBHOOK_DEFAULT_BACKOFF_BASE_MS,
        outcome.backoffMaxMs ?? WEBHOOK_DEFAULT_BACKOFF_MAX_MS,
        delivery.id,
      );
      nextStatus = "retrying";
      nextAttemptAt = new Date(now.getTime() + backoffMs);
    }

    const deliveryPatch: Partial<WebhookOutboxDelivery> = {
      attemptCount: nextAttemptCount,
      lastHttpStatus: normalizedHttpStatus,
      lastLatencyMs: normalizedLatency,
      status: nextStatus,
      lastError: sanitizedErr,
      nextAttemptAt,
      deliveredAt: null,
      updatedAt: now,
    };

    let savedDelivery: WebhookOutboxDelivery;
    if (typeof this.deliveryRepo.update === "function") {
      await this.deliveryRepo.update({ id: delivery.id }, deliveryPatch);
      savedDelivery =
        (await this.deliveryRepo.findOne({ where: { id: delivery.id } })) ??
        Object.assign(delivery, deliveryPatch);
    } else {
      Object.assign(delivery, deliveryPatch);
      savedDelivery = await this.deliveryRepo.save(delivery);
    }

    return {
      delivery: this.toDeliveryView(savedDelivery, now),
      circuit: this.toCircuitView(savedCircuit, now),
    };
  }

  /**
   * Transitions an `open` endpoint circuit to `half_open` once its cooldown has elapsed.
   */
  async evaluateCircuitTransition(
    endpointKey: string,
    now: Date = new Date(),
  ): Promise<WebhookEndpointCircuitViewDto> {
    const cleanKey = requireCleanIdentifier(
      endpointKey,
      MAX_ENDPOINT_KEY_LEN,
      "endpointKey",
    );
    const circuit = await this.circuitRepo.findOne({
      where: { endpointKey: cleanKey },
    });
    if (!circuit) {
      throw new AppError("STATUS_NOT_FOUND", {
        detail: `Webhook endpoint circuit '${cleanKey}' not found.`,
      });
    }
    const resolved = resolveEffectiveCircuitState(circuit, now);
    if (circuit.state === "open" && resolved.effectiveState === "half_open") {
      const canConditionalUpdate =
        typeof this.circuitRepo.createQueryBuilder === "function" ||
        typeof this.circuitRepo.update === "function";
      if (canConditionalUpdate) {
        await this.transitionOpenCircuitToHalfOpen(cleanKey, now);
        const refreshed = await this.circuitRepo.findOne({
          where: { endpointKey: cleanKey },
        });
        return this.toCircuitView(refreshed ?? circuit, now);
      }
      circuit.state = "half_open";
      circuit.updatedAt = now;
      const saved = await this.circuitRepo.save(circuit);
      return this.toCircuitView(saved, now);
    }
    return this.toCircuitView(circuit, now);
  }
}
