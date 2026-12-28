import {
  forwardRef,
  Inject,
  Injectable,
  Logger,
  Optional,
  UnauthorizedException,
} from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { randomBytes } from "crypto";
import { Repository } from "typeorm";

import { AppError } from "../../common/errors/app-error";
import { SecretsCryptoService } from "../../common/secrets/secrets-crypto.service";
import {
  clampPage,
  clampPageSize,
} from "../../common/utils/pagination-bounds.util";
import { isEncryptedSecret } from "../../common/utils/secret-crypto.util";
import type {
  CreateInboundTriggerDto,
  InboundTriggerDeliveryListDto,
  InboundTriggerDeliveryViewDto,
  InboundTriggerIngestResponseDto,
  InboundTriggerListDto,
  InboundTriggerTestResultDto,
  InboundTriggerViewDto,
  InboundTriggerWithSecretDto,
  ListInboundTriggerDeliveriesQueryDto,
  ListInboundTriggersQueryDto,
  TestInboundTriggerDto,
  UpdateInboundTriggerDto,
} from "./dto/inbound-trigger.dto";
import { InboundTriggerDelivery } from "./entities/inbound-trigger-delivery.entity";
import { InboundTrigger } from "./entities/inbound-trigger.entity";
import {
  buildPayloadSummary,
  evaluateMatchRules,
  extractAlertmanagerDefaultDedupKey,
  renderTriggerPrompt,
  resolveDedupKey,
  validateRegexPattern,
  validateSafePath,
  verifyAndExtractInboundEvent,
} from "./inbound-trigger-adapters";
import type { InboundTriggerLiveService } from "./inbound-trigger-live.service";
import {
  INBOUND_TRIGGER_ACTIVE_SESSION_LOOKBACK_MS,
  INBOUND_TRIGGER_DISPATCH_PORT,
  INBOUND_TRIGGER_FIRST_DELIVERY_INDEX,
  INBOUND_TRIGGER_SECRET_PREFIX,
  INBOUND_TRIGGER_SECRET_RANDOM_BYTES,
  type InboundTriggerDeliveryStatus,
  type InboundTriggerDispatchPort,
  type InboundTriggerMatchRule,
} from "./inbound-trigger.types";

export interface InboundIngestInput {
  rawBody?: Buffer;
  headers: Record<string, string | string[] | undefined>;
  payload: unknown;
}

const MASKED_SECRET_PLACEHOLDER = `${INBOUND_TRIGGER_SECRET_PREFIX}********`;

/**
 * 惰性加载 `inbound-trigger-live.service`：
 * `InboundTriggerLiveService` 静态导入了 `InboundTriggersService`（用于读取共享 dispatchPort），
 * 这里通过惰性 `require` 彻底消除 CJS 循环初始化对 `design:paramtypes` 的破坏。
 */
function loadInboundTriggerLiveModule(): typeof import("./inbound-trigger-live.service") {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return require("./inbound-trigger-live.service") as typeof import("./inbound-trigger-live.service");
}

/** 统一验签失败出口：不区分触发器不存在 / 已停用 / 签名无效，防止 ID 枚举。 */
function authFailed(): UnauthorizedException {
  return new UnauthorizedException("Inbound trigger authentication failed");
}

function isFirstDeliveryUniqueConflict(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const obj = err as {
    code?: unknown;
    constraint?: unknown;
    driverError?: { code?: unknown; constraint?: unknown };
  };
  const code = obj.driverError?.code ?? obj.code;
  if (code !== "23505") return false;
  const constraint = obj.driverError?.constraint ?? obj.constraint;
  return (
    constraint === undefined ||
    constraint === INBOUND_TRIGGER_FIRST_DELIVERY_INDEX
  );
}

/**
 * W45-6（F6）：企业级签名入站事件路由服务。
 *
 * 管线顺序（`ingest`）：
 *  1. 加载触发器（显式 `addSelect("t.secretEncrypted")`）并检查启用态；
 *  2. 适配器恒时验签（`crypto.timingSafeEqual`），任意失败统一 401；
 *  3. 投递 ID 幂等去重（查库 + 部分唯一索引防并发竞态）；
 *  4. 规则引擎 `evaluateMatchRules` 过滤；
 *  5. 告警风暴合并窗口检查（`coalesce_window_sec` 内按 `(triggerId, dedupKey)` 合并，杜绝打爆预算）；
 *  6. 持久化流水行，并通过可注入 `InboundTriggerDispatchPort` 唤醒目标（支持 `reuse_active_steer` 活跃会话线索）；
 *     未挂接外部派发器时保留 `accepted` 状态并立即返回 202。
 */
@Injectable()
export class InboundTriggersService {
  private readonly logger = new Logger(InboundTriggersService.name);
  private dispatchPort: InboundTriggerDispatchPort | null;

  constructor(
    @InjectRepository(InboundTrigger)
    private readonly triggerRepo: Repository<InboundTrigger>,
    @InjectRepository(InboundTriggerDelivery)
    private readonly deliveryRepo: Repository<InboundTriggerDelivery>,
    @Optional()
    private readonly secretsCrypto?: SecretsCryptoService,
    @Optional()
    @Inject(INBOUND_TRIGGER_DISPATCH_PORT)
    dispatchPort?: InboundTriggerDispatchPort,
    @Optional()
    @Inject(
      forwardRef(
        () => loadInboundTriggerLiveModule().InboundTriggerLiveService,
      ),
    )
    private readonly liveService?: Pick<
      InboundTriggerLiveService,
      "publishDeliveryEvent"
    >,
  ) {
    this.dispatchPort = dispatchPort ?? null;
  }

  /** 运行时挂接/替换外部派发端口（如接通 `AgentEventStreamService` + 员工/任务执行器）。 */
  setDispatchPort(port: InboundTriggerDispatchPort | null): void {
    this.dispatchPort = port;
  }

  getDispatchPort(): InboundTriggerDispatchPort | null {
    return this.dispatchPort;
  }

  // ── 密钥管理 ────────────────────────────────────────────────────────────

  private generateSigningSecret(): string {
    return `${INBOUND_TRIGGER_SECRET_PREFIX}${randomBytes(INBOUND_TRIGGER_SECRET_RANDOM_BYTES).toString("hex")}`;
  }

  private encryptSecret(plaintext: string): string {
    if (this.secretsCrypto?.encryptionEnabled) {
      return this.secretsCrypto.encryptValue(plaintext);
    }
    return plaintext;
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

  // ── 配置校验 ────────────────────────────────────────────────────────────

  private validateMatchRulesOrThrow(
    rules: readonly InboundTriggerMatchRule[] | undefined,
  ): InboundTriggerMatchRule[] {
    if (!rules || rules.length === 0) return [];
    const normalized: InboundTriggerMatchRule[] = [];
    for (let i = 0; i < rules.length; i += 1) {
      const rule = rules[i];
      const pathErr = validateSafePath(rule.path);
      if (pathErr) {
        throw new AppError("STATUS_BAD_REQUEST", {
          detail: `matchRules[${i}].path 非法：${pathErr}`,
        });
      }
      if (rule.op === "regex") {
        const regexErr = validateRegexPattern(rule.value);
        if (regexErr) {
          throw new AppError("STATUS_BAD_REQUEST", {
            detail: `matchRules[${i}].value 非法：${regexErr}`,
          });
        }
      } else if (rule.op === "eq" || rule.op === "contains") {
        if (typeof rule.value !== "string") {
          throw new AppError("STATUS_BAD_REQUEST", {
            detail: `matchRules[${i}].value 在 op=${rule.op} 时必须为字符串`,
          });
        }
      }
      normalized.push({
        path: rule.path.trim(),
        op: rule.op,
        ...(rule.value !== undefined ? { value: rule.value } : {}),
      });
    }
    return normalized;
  }

  private validateDedupKeyPathOrThrow(
    dedupKeyPath: string | null | undefined,
  ): string | null {
    if (dedupKeyPath === undefined || dedupKeyPath === null) return null;
    const trimmed = dedupKeyPath.trim();
    if (!trimmed) return null;
    const err = validateSafePath(trimmed);
    if (err) {
      throw new AppError("STATUS_BAD_REQUEST", {
        detail: `dedupKeyPath 非法：${err}`,
      });
    }
    return trimmed;
  }

  // ── 视图映射 ────────────────────────────────────────────────────────────

  private toView(entity: InboundTrigger): InboundTriggerViewDto {
    return {
      id: entity.id,
      projectId: entity.projectId ?? null,
      name: entity.name,
      sourceType: entity.sourceType,
      secretMasked: MASKED_SECRET_PLACEHOLDER,
      ingestPath: `/api/inbound-triggers/${entity.id}/ingest`,
      matchRules: Array.isArray(entity.matchRules) ? entity.matchRules : [],
      dedupKeyPath: entity.dedupKeyPath ?? null,
      coalesceWindowSec: entity.coalesceWindowSec,
      targetKind: entity.targetKind,
      targetId: entity.targetId,
      sessionStrategy: entity.sessionStrategy,
      promptTemplate: entity.promptTemplate,
      enabled: entity.enabled,
      createdBy: entity.createdBy,
      createdAt:
        entity.createdAt instanceof Date
          ? entity.createdAt.toISOString()
          : String(entity.createdAt),
      updatedAt:
        entity.updatedAt instanceof Date
          ? entity.updatedAt.toISOString()
          : String(entity.updatedAt),
    };
  }

  private toDeliveryView(
    entity: InboundTriggerDelivery,
  ): InboundTriggerDeliveryViewDto {
    return {
      id: entity.id,
      triggerId: entity.triggerId,
      deliveryId: entity.deliveryId ?? null,
      dedupKey: entity.dedupKey ?? null,
      status: entity.status,
      payloadSummary: entity.payloadSummary ?? {},
      sessionId: entity.sessionId ?? null,
      errorMessage: entity.errorMessage ?? null,
      receivedAt:
        entity.receivedAt instanceof Date
          ? entity.receivedAt.toISOString()
          : String(entity.receivedAt),
    };
  }

  // ── 管理面 CRUD ─────────────────────────────────────────────────────────

  async list(
    query: ListInboundTriggersQueryDto = {},
  ): Promise<InboundTriggerListDto> {
    const page = clampPage(query.page, 1);
    const pageSize = clampPageSize(query.pageSize, 20);
    const qb = this.triggerRepo
      .createQueryBuilder("t")
      .orderBy("t.createdAt", "DESC")
      .skip((page - 1) * pageSize)
      .take(pageSize);

    if (query.projectId) {
      qb.andWhere("t.projectId = :projectId", { projectId: query.projectId });
    }
    if (query.sourceType) {
      qb.andWhere("t.sourceType = :sourceType", {
        sourceType: query.sourceType,
      });
    }
    if (query.targetKind) {
      qb.andWhere("t.targetKind = :targetKind", {
        targetKind: query.targetKind,
      });
    }
    if (typeof query.enabled === "boolean") {
      qb.andWhere("t.enabled = :enabled", { enabled: query.enabled });
    }

    const [rows, total] = await qb.getManyAndCount();
    return {
      items: rows.map((row) => this.toView(row)),
      total,
      page,
      pageSize,
    };
  }

  async findOne(id: string): Promise<InboundTriggerViewDto> {
    const entity = await this.triggerRepo.findOne({ where: { id } });
    if (!entity) {
      throw new AppError("STATUS_NOT_FOUND", {
        detail: `Inbound trigger ${id} not found`,
      });
    }
    return this.toView(entity);
  }

  async create(
    dto: CreateInboundTriggerDto,
    actorUserId: number,
  ): Promise<InboundTriggerWithSecretDto> {
    const matchRules = this.validateMatchRulesOrThrow(dto.matchRules);
    const dedupKeyPath = this.validateDedupKeyPathOrThrow(dto.dedupKeyPath);
    const plaintextSecret = this.generateSigningSecret();

    const entity = this.triggerRepo.create({
      projectId: dto.projectId ?? null,
      name: dto.name.trim(),
      sourceType: dto.sourceType,
      secretEncrypted: this.encryptSecret(plaintextSecret),
      matchRules,
      dedupKeyPath,
      coalesceWindowSec: dto.coalesceWindowSec ?? 60,
      targetKind: dto.targetKind,
      targetId: dto.targetId,
      sessionStrategy: dto.sessionStrategy ?? "isolated",
      promptTemplate: dto.promptTemplate,
      enabled: dto.enabled ?? true,
      createdBy: actorUserId,
    });

    const saved = await this.triggerRepo.save(entity);
    return {
      ...this.toView(saved),
      signingSecret: plaintextSecret,
    };
  }

  async update(
    id: string,
    dto: UpdateInboundTriggerDto,
  ): Promise<InboundTriggerViewDto> {
    const entity = await this.triggerRepo.findOne({ where: { id } });
    if (!entity) {
      throw new AppError("STATUS_NOT_FOUND", {
        detail: `Inbound trigger ${id} not found`,
      });
    }

    const patch: Partial<InboundTrigger> = {};
    if (dto.projectId !== undefined) {
      patch.projectId = dto.projectId ?? null;
    }
    if (dto.name !== undefined) {
      patch.name = dto.name.trim();
    }
    if (dto.sourceType !== undefined) {
      patch.sourceType = dto.sourceType;
    }
    if (dto.matchRules !== undefined) {
      patch.matchRules = this.validateMatchRulesOrThrow(dto.matchRules);
    }
    if (dto.dedupKeyPath !== undefined) {
      patch.dedupKeyPath = this.validateDedupKeyPathOrThrow(dto.dedupKeyPath);
    }
    if (dto.coalesceWindowSec !== undefined) {
      patch.coalesceWindowSec = dto.coalesceWindowSec;
    }
    if (dto.targetKind !== undefined) {
      patch.targetKind = dto.targetKind;
    }
    if (dto.targetId !== undefined) {
      patch.targetId = dto.targetId;
    }
    if (dto.sessionStrategy !== undefined) {
      patch.sessionStrategy = dto.sessionStrategy;
    }
    if (dto.promptTemplate !== undefined) {
      patch.promptTemplate = dto.promptTemplate;
    }
    if (dto.enabled !== undefined) {
      patch.enabled = dto.enabled;
    }

    if (Object.keys(patch).length > 0) {
      await this.triggerRepo.update({ id }, patch);
    }
    const refreshed =
      (await this.triggerRepo.findOne({ where: { id } })) ??
      ({ ...entity, ...patch } as InboundTrigger);
    return this.toView(refreshed);
  }

  async remove(id: string): Promise<void> {
    const result = await this.triggerRepo.delete({ id });
    if (!result.affected) {
      throw new AppError("STATUS_NOT_FOUND", {
        detail: `Inbound trigger ${id} not found`,
      });
    }
  }

  async rotateSecret(id: string): Promise<InboundTriggerWithSecretDto> {
    const entity = await this.triggerRepo.findOne({ where: { id } });
    if (!entity) {
      throw new AppError("STATUS_NOT_FOUND", {
        detail: `Inbound trigger ${id} not found`,
      });
    }
    const plaintextSecret = this.generateSigningSecret();
    await this.triggerRepo.update(
      { id },
      { secretEncrypted: this.encryptSecret(plaintextSecret) },
    );
    const refreshed =
      (await this.triggerRepo.findOne({ where: { id } })) ?? entity;
    return {
      ...this.toView(refreshed),
      signingSecret: plaintextSecret,
    };
  }

  async listDeliveries(
    triggerId: string,
    query: ListInboundTriggerDeliveriesQueryDto = {},
  ): Promise<InboundTriggerDeliveryListDto> {
    const exists = await this.triggerRepo.exists({ where: { id: triggerId } });
    if (!exists) {
      throw new AppError("STATUS_NOT_FOUND", {
        detail: `Inbound trigger ${triggerId} not found`,
      });
    }

    const page = clampPage(query.page, 1);
    const pageSize = clampPageSize(query.pageSize, 20);
    const qb = this.deliveryRepo
      .createQueryBuilder("d")
      .where("d.triggerId = :triggerId", { triggerId })
      .orderBy("d.receivedAt", "DESC")
      .skip((page - 1) * pageSize)
      .take(pageSize);

    if (query.status) {
      qb.andWhere("d.status = :status", { status: query.status });
    }
    if (query.dedupKey) {
      qb.andWhere("d.dedupKey = :dedupKey", { dedupKey: query.dedupKey });
    }

    const [rows, total] = await qb.getManyAndCount();
    return {
      items: rows.map((row) => this.toDeliveryView(row)),
      total,
      page,
      pageSize,
    };
  }

  async testTrigger(
    triggerId: string,
    dto: TestInboundTriggerDto,
  ): Promise<InboundTriggerTestResultDto> {
    const entity = await this.triggerRepo.findOne({ where: { id: triggerId } });
    if (!entity) {
      throw new AppError("STATUS_NOT_FOUND", {
        detail: `Inbound trigger ${triggerId} not found`,
      });
    }

    const evalResult = evaluateMatchRules(dto.payload, entity.matchRules ?? []);
    const defaultDedupKey =
      entity.sourceType === "alertmanager"
        ? extractAlertmanagerDefaultDedupKey(dto.payload)
        : null;
    const extractedDedupKey = resolveDedupKey(
      dto.payload,
      entity.dedupKeyPath,
      defaultDedupKey,
    );
    const renderedPrompt = renderTriggerPrompt(
      entity.promptTemplate,
      dto.payload,
    );
    const payloadSummary = buildPayloadSummary(
      entity.sourceType,
      dto.payload,
      null,
    );

    return {
      triggerId: entity.id,
      matched: evalResult.matched,
      ruleResults: evalResult.results.map((item) => ({
        path: item.rule.path,
        op: item.rule.op,
        ...(item.rule.value !== undefined ? { value: item.rule.value } : {}),
        matched: item.matched,
        actualPreview: item.actualPreview,
      })),
      extractedDedupKey,
      renderedPrompt,
      payloadSummary,
    };
  }

  // ── 公开入站管线 ────────────────────────────────────────────────────────

  async ingest(
    triggerId: string,
    input: InboundIngestInput,
  ): Promise<InboundTriggerIngestResponseDto> {
    // ① 加载触发器与加密密钥（窄路径显式 addSelect）
    const trigger = await this.triggerRepo
      .createQueryBuilder("t")
      .addSelect("t.secretEncrypted")
      .where("t.id = :id", { id: triggerId })
      .getOne();

    if (!trigger || !trigger.enabled || !trigger.secretEncrypted) {
      this.logger.warn(
        `Inbound trigger ingest rejected (missing/disabled): triggerId=${triggerId}`,
      );
      throw authFailed();
    }

    let secret: string;
    try {
      secret = this.decryptSecret(trigger.secretEncrypted);
    } catch (err: unknown) {
      this.logger.error(
        `Inbound trigger secret decrypt failed: triggerId=${triggerId} — ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      throw authFailed();
    }

    // ② 适配器恒时验签（timingSafeEqual）
    const adapter = verifyAndExtractInboundEvent(trigger.sourceType, {
      rawBody: input.rawBody,
      headers: input.headers,
      payload: input.payload,
      secret,
    });
    if (!adapter.verified) {
      this.logger.warn(
        `Inbound trigger signature verification failed (${adapter.failureReason ?? "invalid"}): triggerId=${trigger.id} source=${trigger.sourceType}`,
      );
      throw authFailed();
    }

    const deliveryId = adapter.deliveryId;
    const dedupKey = resolveDedupKey(
      input.payload,
      trigger.dedupKeyPath,
      adapter.defaultDedupKey,
    );
    const payloadSummary = buildPayloadSummary(
      trigger.sourceType,
      input.payload,
      adapter.eventType,
      input.rawBody?.length,
    );
    const { redactPayload, redactHeaders } = loadInboundTriggerLiveModule();
    const rawPayloadRedacted = redactPayload(input.payload);
    const headersRedacted = redactHeaders(input.headers);
    const signatureVerified = true;

    // ③ 投递 ID 幂等去重
    if (deliveryId) {
      const existing = await this.findFirstDeliveryByDeliveryId(
        trigger.id,
        deliveryId,
      );
      if (existing) {
        const dupRow = await this.recordDelivery({
          triggerId: trigger.id,
          deliveryId,
          dedupKey,
          status: "deduplicated",
          payloadSummary,
          rawPayloadRedacted,
          headersRedacted,
          signatureVerified,
          sessionId: existing.sessionId ?? null,
        });
        this.publishIngestLiveEvent(
          trigger,
          dupRow,
          rawPayloadRedacted,
          headersRedacted,
        );
        return this.buildIngestResponse(dupRow, false);
      }
    }

    // ④ 匹配规则过滤
    const evalResult = evaluateMatchRules(
      input.payload,
      trigger.matchRules ?? [],
    );
    if (!evalResult.matched) {
      const filteredRow = await this.recordPrimaryOrDeduplicated({
        triggerId: trigger.id,
        deliveryId,
        dedupKey,
        status: "filtered",
        payloadSummary,
        rawPayloadRedacted,
        headersRedacted,
        signatureVerified,
        sessionId: null,
      });
      this.publishIngestLiveEvent(
        trigger,
        filteredRow,
        rawPayloadRedacted,
        headersRedacted,
      );
      return this.buildIngestResponse(filteredRow, false);
    }

    // ⑤ 风暴合并窗口检查（coalesce_window_sec 内按 (triggerId, dedupKey) 合并）
    if (trigger.coalesceWindowSec > 0 && dedupKey) {
      const recent = await this.findRecentCoalesceHit(
        trigger.id,
        dedupKey,
        trigger.coalesceWindowSec,
      );
      if (recent) {
        const coalescedRow = await this.recordPrimaryOrDeduplicated({
          triggerId: trigger.id,
          deliveryId,
          dedupKey,
          status: "coalesced",
          payloadSummary,
          rawPayloadRedacted,
          headersRedacted,
          signatureVerified,
          sessionId: recent.sessionId ?? null,
        });
        this.publishIngestLiveEvent(
          trigger,
          coalescedRow,
          rawPayloadRedacted,
          headersRedacted,
        );
        return this.buildIngestResponse(coalescedRow, false);
      }
    }

    // ⑥ 活跃会话 Steer 线索查找（仅 reuse_active_steer 策略）
    const activeSessionIdHint =
      trigger.sessionStrategy === "reuse_active_steer"
        ? await this.findActiveSessionIdHint(trigger.id, dedupKey)
        : null;

    // ⑦ 落盘 accepted 流水行（捕获并发 deliveryId 唯一键冲突退化为 deduplicated）
    const acceptedRow = await this.recordPrimaryOrDeduplicated({
      triggerId: trigger.id,
      deliveryId,
      dedupKey,
      status: "accepted",
      payloadSummary,
      rawPayloadRedacted,
      headersRedacted,
      signatureVerified,
      sessionId: null,
    });
    if (acceptedRow.status === "deduplicated") {
      this.publishIngestLiveEvent(
        trigger,
        acceptedRow,
        rawPayloadRedacted,
        headersRedacted,
      );
      return this.buildIngestResponse(acceptedRow, false);
    }

    // ⑧ 模板渲染 + 可注入外部派发端口
    const renderedPrompt = renderTriggerPrompt(
      trigger.promptTemplate,
      input.payload,
    );

    if (!this.dispatchPort) {
      this.publishIngestLiveEvent(
        trigger,
        acceptedRow,
        rawPayloadRedacted,
        headersRedacted,
      );
      return this.buildIngestResponse(acceptedRow, false);
    }

    try {
      const result = await this.dispatchPort.dispatch({
        triggerId: trigger.id,
        triggerName: trigger.name,
        projectId: trigger.projectId ?? null,
        sourceType: trigger.sourceType,
        targetKind: trigger.targetKind,
        targetId: trigger.targetId,
        sessionStrategy: trigger.sessionStrategy,
        deliveryRecordId: acceptedRow.id,
        deliveryId,
        dedupKey,
        activeSessionIdHint,
        renderedPrompt,
        payloadSummary,
        payload: input.payload,
        createdBy: trigger.createdBy,
      });

      const resolvedSessionId = result?.sessionId ?? null;
      await this.deliveryRepo.update(
        { id: acceptedRow.id },
        {
          status: "dispatched",
          sessionId: resolvedSessionId,
          errorMessage: null,
        },
      );
      acceptedRow.status = "dispatched";
      acceptedRow.sessionId = resolvedSessionId;
      this.publishIngestLiveEvent(
        trigger,
        acceptedRow,
        rawPayloadRedacted,
        headersRedacted,
      );
      return this.buildIngestResponse(acceptedRow, Boolean(result?.steered));
    } catch (err: unknown) {
      const errorMessage = (
        err instanceof Error ? err.message : String(err)
      ).slice(0, 500);
      this.logger.warn(
        `Inbound trigger dispatch failed: triggerId=${trigger.id} deliveryRecordId=${acceptedRow.id} — ${errorMessage}`,
      );
      await this.deliveryRepo.update(
        { id: acceptedRow.id },
        {
          status: "failed",
          errorMessage,
        },
      );
      acceptedRow.status = "failed";
      acceptedRow.errorMessage = errorMessage;
      this.publishIngestLiveEvent(
        trigger,
        acceptedRow,
        rawPayloadRedacted,
        headersRedacted,
      );
      return this.buildIngestResponse(acceptedRow, false);
    }
  }

  // ── 内部查询与写盘辅助 ──────────────────────────────────────────────────

  private async findFirstDeliveryByDeliveryId(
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

  private async findRecentCoalesceHit(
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

  private async findActiveSessionIdHint(
    triggerId: string,
    dedupKey: string | null,
  ): Promise<string | null> {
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

    const row = await qb.getOne();
    return row?.sessionId ?? null;
  }

  private async recordDelivery(input: {
    triggerId: string;
    deliveryId: string | null;
    dedupKey: string | null;
    status: InboundTriggerDeliveryStatus;
    payloadSummary: Record<string, unknown>;
    rawPayloadRedacted?: unknown | null;
    headersRedacted?: Record<string, string> | null;
    signatureVerified?: boolean | null;
    sessionId: string | null;
    errorMessage?: string | null;
  }): Promise<InboundTriggerDelivery> {
    const row = this.deliveryRepo.create({
      triggerId: input.triggerId,
      deliveryId: input.deliveryId,
      dedupKey: input.dedupKey,
      status: input.status,
      payloadSummary: input.payloadSummary,
      rawPayloadRedacted: input.rawPayloadRedacted ?? null,
      headersRedacted: input.headersRedacted ?? null,
      signatureVerified: input.signatureVerified ?? null,
      sessionId: input.sessionId,
      errorMessage: input.errorMessage ?? null,
    });
    return this.deliveryRepo.save(row);
  }

  private async recordPrimaryOrDeduplicated(input: {
    triggerId: string;
    deliveryId: string | null;
    dedupKey: string | null;
    status: InboundTriggerDeliveryStatus;
    payloadSummary: Record<string, unknown>;
    rawPayloadRedacted?: unknown | null;
    headersRedacted?: Record<string, string> | null;
    signatureVerified?: boolean | null;
    sessionId: string | null;
  }): Promise<InboundTriggerDelivery> {
    try {
      return await this.recordDelivery(input);
    } catch (err: unknown) {
      if (input.deliveryId && isFirstDeliveryUniqueConflict(err)) {
        const winner = await this.findFirstDeliveryByDeliveryId(
          input.triggerId,
          input.deliveryId,
        );
        return this.recordDelivery({
          triggerId: input.triggerId,
          deliveryId: input.deliveryId,
          dedupKey: input.dedupKey,
          status: "deduplicated",
          payloadSummary: input.payloadSummary,
          rawPayloadRedacted: input.rawPayloadRedacted ?? null,
          headersRedacted: input.headersRedacted ?? null,
          signatureVerified: input.signatureVerified ?? null,
          sessionId: winner?.sessionId ?? null,
        });
      }
      throw err;
    }
  }

  private publishIngestLiveEvent(
    trigger: InboundTrigger,
    row: InboundTriggerDelivery,
    rawPayloadRedacted: unknown | null,
    headersRedacted: Record<string, string> | null,
  ): void {
    if (!this.liveService) return;
    try {
      this.liveService.publishDeliveryEvent({
        eventType: "delivery",
        deliveryRecordId: row.id,
        triggerId: trigger.id,
        triggerName: trigger.name,
        sourceType: trigger.sourceType,
        deliveryId: row.deliveryId ?? null,
        dedupKey: row.dedupKey ?? null,
        status: row.status,
        signatureVerified: row.signatureVerified ?? true,
        replayedFromDeliveryId: null,
        payloadSummary: row.payloadSummary ?? {},
        rawPayload: rawPayloadRedacted,
        headers: headersRedacted,
        sessionId: row.sessionId ?? null,
        errorMessage: row.errorMessage ?? null,
        receivedAt: row.receivedAt,
      });
    } catch (err: unknown) {
      this.logger.warn(
        `Inbound trigger live event publish failed: triggerId=${trigger.id} deliveryRecordId=${row.id} — ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  private buildIngestResponse(
    row: InboundTriggerDelivery,
    steered: boolean,
  ): InboundTriggerIngestResponseDto {
    return {
      deliveryRecordId: row.id,
      triggerId: row.triggerId,
      status: row.status,
      deliveryId: row.deliveryId ?? null,
      dedupKey: row.dedupKey ?? null,
      sessionId: row.sessionId ?? null,
      steered,
      deduplicated: row.status === "deduplicated",
      coalesced: row.status === "coalesced",
      filtered: row.status === "filtered",
    };
  }
}
