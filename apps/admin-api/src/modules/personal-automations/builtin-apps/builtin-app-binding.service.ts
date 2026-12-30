import { Injectable, Logger, Optional, type Type } from "@nestjs/common";
import { ModuleRef } from "@nestjs/core";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository } from "typeorm";

import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { isUniqueViolation } from "../../../common/utils/pg-unique-violation.util";
import { AuditService } from "../../audit/audit.service";
import { PersonalAutomationEmployeeSessionService } from "../personal-automation-employee-session.service";
import {
  digestBuiltinAppBindingRequest,
  echoBuiltinAppBindingRequest,
  parseBuiltinAppBindingRequest,
  type BuiltinAppBindingRequest,
} from "./builtin-app-binding.schema";
import {
  BUILTIN_APP_MANIFEST,
  BUILTIN_APP_MANIFEST_VERSION,
  type BuiltinAppDefinition,
} from "./builtin-app-manifest";
import type {
  BuiltinAppBindingListDto,
  BuiltinAppBindingReceiptDto,
  BuiltinAppBindingStatus,
  BuiltinAppBindingViewDto,
  BuiltinAppManifestDto,
  BuiltinAppManifestItemDto,
} from "./dto/builtin-app.dto";
import { BuiltinAppOperation } from "./entities/builtin-app-operation.entity";

interface ReceiptInput {
  status: BuiltinAppBindingStatus;
  operationId?: string | null;
  appId?: string | null;
  sessionId?: string | null;
  capabilities?: string[];
  revision?: number | null;
  currentRevision?: number | null;
  reasonCode?: string | null;
  detail?: string | null;
  replayed?: boolean;
  appliedAt?: string | null;
  activeScheduleCount?: number | null;
}

/**
 * Wave 60（R16 净室借鉴）：内置 App 的宿主侧绑定控制面。
 *
 * 语义：
 *  - **绑定对象**是「当前用户名下的一条员工会话」；服务复用上一波
 *    `PersonalAutomationEmployeeSessionService.listForSession` 做会话归属/存在性
 *    校验（跨用户或不存在一律 `missing`，不泄露存在性），不重复实现归属判据；
 *  - **能力授权**逐项落在 `capabilities`（必须是 manifest 声明过的 id），
 *    绑定本身不改动既有调度器，只记录「该会话被授权使用该内置 App 的哪些能力」；
 *  - **幂等**：`operationId` + 归一化内容摘要。同 id 同内容回放既有回执（`replayed`
 *    为 true，不产生第二次变更）；同 id 异内容回 `invalid/operation_id_conflict`；
 *  - **乐观并发**：`revision` 必须等于当前生效 revision；过期或超前一律
 *    `conflict` 并回吐 `currentRevision`；`applied` 行的 `(subjectKey, appId,
 *    revision)` 由部分唯一索引兜底，撞 23505 按「并发先提交者获胜」翻译成 conflict；
 *  - **串行执行**：同一 `subjectKey` 的绑定请求在进程内按 FIFO 串行，跨副本由
 *    DB 唯一索引仲裁（结果仍是 applied / conflict 两态之一）。
 */
@Injectable()
export class BuiltinAppBindingService {
  private readonly logger = new Logger(BuiltinAppBindingService.name);
  /** subjectKey -> 队尾 promise；进程内串行，避免同用户并发请求互相踩 revision。 */
  private readonly serialLocks = new Map<string, Promise<unknown>>();

  constructor(
    @InjectRepository(BuiltinAppOperation)
    private readonly operations: Repository<BuiltinAppOperation>,
    private readonly employeeSessions: PersonalAutomationEmployeeSessionService,
    @Optional()
    private readonly moduleRef?: ModuleRef | null,
  ) {}

  /** 只读清单投影（manifest 端点）。 */
  getManifest(): BuiltinAppManifestDto {
    return {
      manifestVersion: BUILTIN_APP_MANIFEST_VERSION,
      apps: BUILTIN_APP_MANIFEST.map((app) => this.toManifestItem(app)),
    };
  }

  /** 当前用户每个内置 App 的最新生效绑定（按 appId 取最高 applied revision）。 */
  async listBindings(user: AuthUser): Promise<BuiltinAppBindingListDto> {
    const subjectKey = this.subjectKey(user);
    const rows = await this.operations.find({
      where: { subjectKey, resultStatus: "applied" },
      order: { revision: "DESC", createdAt: "DESC" },
    });
    const seen = new Set<string>();
    const items: BuiltinAppBindingViewDto[] = [];
    for (const row of rows) {
      if (seen.has(row.appId)) continue;
      seen.add(row.appId);
      const receipt = (row.receipt ??
        {}) as Partial<BuiltinAppBindingReceiptDto>;
      items.push({
        appId: row.appId,
        sessionId: row.sessionId,
        capabilities: Array.isArray(receipt.capabilities)
          ? receipt.capabilities
          : [],
        revision: row.revision,
        appliedAt:
          typeof receipt.appliedAt === "string"
            ? receipt.appliedAt
            : new Date(row.createdAt).toISOString(),
      });
    }
    return { items, total: items.length };
  }

  /**
   * 应用一次绑定请求（严格 schema -> 幂等回放 / revision 校验 -> 会话归属 ->
   * 落账本 -> 审计）。返回稳定四态回执，不向调用方抛业务 4xx。
   */
  async applyBinding(
    user: AuthUser,
    rawBody: unknown,
    now: Date = new Date(),
  ): Promise<BuiltinAppBindingReceiptDto> {
    const parsed = parseBuiltinAppBindingRequest(rawBody);
    if (!parsed.ok || !parsed.value) {
      const echo = echoBuiltinAppBindingRequest(rawBody);
      return this.receipt({
        status: "invalid",
        operationId: echo.operationId,
        appId: echo.appId,
        sessionId: echo.sessionId,
        capabilities: echo.capabilities,
        revision: echo.revision,
        reasonCode: parsed.reasonCode ?? "invalid_request",
        detail: parsed.field ? `field:${parsed.field}` : null,
      });
    }
    const request = parsed.value;
    const subjectKey = this.subjectKey(user);
    const digest = digestBuiltinAppBindingRequest(request);
    return this.runSerial(subjectKey, () =>
      this.applySerialized(user, subjectKey, request, digest, now),
    );
  }

  private async applySerialized(
    user: AuthUser,
    subjectKey: string,
    request: BuiltinAppBindingRequest,
    digest: string,
    now: Date,
  ): Promise<BuiltinAppBindingReceiptDto> {
    const existing = await this.operations.findOne({
      where: { operationId: request.operationId, subjectKey },
    });
    if (existing) {
      // constant-time-exempt: 同源服务端计算的请求内容摘要比对（幂等重放识别），非秘密
      if (existing.requestDigest === digest) {
        return { ...this.asReceipt(existing.receipt), replayed: true };
      }
      return this.receipt({
        status: "invalid",
        operationId: request.operationId,
        appId: request.appId,
        sessionId: request.sessionId,
        capabilities: request.capabilities,
        revision: request.revision,
        reasonCode: "operation_id_conflict",
        detail: "operationId already used with different content",
      });
    }

    const latest = await this.operations.findOne({
      where: { subjectKey, appId: request.appId, resultStatus: "applied" },
      order: { revision: "DESC" },
    });
    const currentRevision = latest?.revision ?? 0;
    if (request.revision !== currentRevision) {
      const conflict = this.receipt({
        status: "conflict",
        operationId: request.operationId,
        appId: request.appId,
        sessionId: request.sessionId,
        capabilities: request.capabilities,
        revision: request.revision,
        currentRevision,
        reasonCode: "revision_conflict",
      });
      await this.recordBestEffort(conflict, subjectKey, user, digest, now);
      return conflict;
    }

    let activeScheduleCount: number | null = null;
    try {
      const schedules = await this.employeeSessions.listForSession({
        sessionId: request.sessionId,
        user,
      });
      activeScheduleCount = schedules.total;
    } catch {
      const missing = this.receipt({
        status: "missing",
        operationId: request.operationId,
        appId: request.appId,
        sessionId: request.sessionId,
        capabilities: request.capabilities,
        revision: request.revision,
        currentRevision,
        reasonCode: "session_not_found",
      });
      await this.recordBestEffort(missing, subjectKey, user, digest, now);
      return missing;
    }

    const applied = this.receipt({
      status: "applied",
      operationId: request.operationId,
      appId: request.appId,
      sessionId: request.sessionId,
      capabilities: request.capabilities,
      revision: currentRevision + 1,
      currentRevision,
      appliedAt: now.toISOString(),
      activeScheduleCount,
    });
    try {
      await this.record(applied, subjectKey, user, digest, now);
    } catch (err: unknown) {
      const recovered = await this.recoverRace(
        subjectKey,
        request,
        digest,
        err,
      );
      if (recovered) return recovered;
      throw err;
    }
    await this.auditApplied(user, applied);
    return applied;
  }

  /**
   * 并发撞唯一索引时的恢复：
   *  - 撞 `operation_id` 主键：同内容 -> 回放既有回执；异内容 -> invalid；
   *  - 撞 `(subjectKey, appId, applied revision)` 部分唯一索引：并发先提交者获胜
   *    -> conflict（回吐最新 currentRevision）。
   */
  private async recoverRace(
    subjectKey: string,
    request: BuiltinAppBindingRequest,
    digest: string,
    err: unknown,
  ): Promise<BuiltinAppBindingReceiptDto | null> {
    if (!isUniqueViolation(err)) return null;
    const raced = await this.operations.findOne({
      where: { operationId: request.operationId, subjectKey },
    });
    if (raced) {
      // constant-time-exempt: 同源服务端计算的请求内容摘要比对（并发幂等回读），非秘密
      if (raced.requestDigest === digest) {
        return { ...this.asReceipt(raced.receipt), replayed: true };
      }
      return this.receipt({
        status: "invalid",
        operationId: request.operationId,
        appId: request.appId,
        sessionId: request.sessionId,
        capabilities: request.capabilities,
        revision: request.revision,
        reasonCode: "operation_id_conflict",
        detail: "operationId already used with different content",
      });
    }
    const fresh = await this.operations.findOne({
      where: { subjectKey, appId: request.appId, resultStatus: "applied" },
      order: { revision: "DESC" },
    });
    return this.receipt({
      status: "conflict",
      operationId: request.operationId,
      appId: request.appId,
      sessionId: request.sessionId,
      capabilities: request.capabilities,
      revision: request.revision,
      currentRevision: fresh?.revision ?? null,
      reasonCode: "revision_conflict",
    });
  }

  private async record(
    receipt: BuiltinAppBindingReceiptDto,
    subjectKey: string,
    user: AuthUser,
    digest: string,
    now: Date,
  ): Promise<void> {
    if (!receipt.operationId || !receipt.appId) {
      throw new Error(
        "builtin app operation receipt missing operationId/appId",
      );
    }
    await this.operations.insert({
      operationId: receipt.operationId,
      subjectKey,
      actorUserId: user.id,
      appId: receipt.appId,
      sessionId: receipt.sessionId,
      requestDigest: digest,
      resultStatus: receipt.status,
      receipt,
      revision: receipt.revision ?? 0,
      createdAt: now,
    });
  }

  /** 拒绝类回执的落库是 best-effort：失败只 warn，不改变对外回执语义。 */
  private async recordBestEffort(
    receipt: BuiltinAppBindingReceiptDto,
    subjectKey: string,
    user: AuthUser,
    digest: string,
    now: Date,
  ): Promise<void> {
    try {
      await this.record(receipt, subjectKey, user, digest, now);
    } catch (err: unknown) {
      this.logger.warn(
        `record builtin app ${receipt.status} receipt failed (best-effort): ${this.errorText(err)}`,
      );
    }
  }

  /** 同一 subjectKey 的绑定请求按 FIFO 串行（前一个失败不阻断后一个）。 */
  private runSerial<T>(key: string, task: () => Promise<T>): Promise<T> {
    const previous = this.serialLocks.get(key) ?? Promise.resolve();
    const current = previous.then(task, task);
    const settled = current.then(
      (): void => undefined,
      (): void => undefined,
    );
    this.serialLocks.set(key, settled);
    void settled.then(() => {
      if (this.serialLocks.get(key) === settled) {
        this.serialLocks.delete(key);
      }
    });
    return current;
  }

  private subjectKey(user: AuthUser): string {
    return `user:${String(user.id)}`;
  }

  private toManifestItem(app: BuiltinAppDefinition): BuiltinAppManifestItemDto {
    return {
      id: app.id,
      name: app.name,
      origin: app.origin,
      version: app.version,
      uninstallable: app.uninstallable,
      capabilities: app.capabilities.map((capability) => ({
        id: capability.id,
        title: capability.title,
        description: capability.description,
        requiresSessionBinding: capability.requiresSessionBinding,
      })),
    };
  }

  private receipt(input: ReceiptInput): BuiltinAppBindingReceiptDto {
    return {
      status: input.status,
      operationId: input.operationId ?? null,
      appId: input.appId ?? null,
      sessionId: input.sessionId ?? null,
      capabilities: input.capabilities ?? [],
      revision: input.revision ?? null,
      currentRevision: input.currentRevision ?? null,
      reasonCode: input.reasonCode ?? null,
      detail: input.detail ?? null,
      replayed: input.replayed ?? false,
      appliedAt: input.appliedAt ?? null,
      activeScheduleCount: input.activeScheduleCount ?? null,
    };
  }

  private asReceipt(value: unknown): BuiltinAppBindingReceiptDto {
    const record = (value ?? {}) as Partial<BuiltinAppBindingReceiptDto>;
    return {
      ...this.receipt({ status: record.status ?? "invalid" }),
      ...record,
      capabilities: Array.isArray(record.capabilities)
        ? record.capabilities
        : [],
      replayed: false,
    };
  }

  private async auditApplied(
    user: AuthUser,
    receipt: BuiltinAppBindingReceiptDto,
  ): Promise<void> {
    const audit = this.resolveService(AuditService);
    if (!audit) return;
    try {
      await audit.log({
        action: "builtin_app.binding.apply",
        resource: "builtin_app_binding",
        resourceId: receipt.operationId ?? "unknown",
        userId: user.id,
        username: user.username,
        detail: {
          appId: receipt.appId,
          sessionId: receipt.sessionId,
          revision: receipt.revision,
          capabilities: receipt.capabilities,
        },
      });
    } catch (err: unknown) {
      this.logger.warn(
        `audit builtin_app.binding.apply failed (fail-open): ${this.errorText(err)}`,
      );
    }
  }

  private resolveService<T>(token: Type<T>): T | null {
    try {
      return this.moduleRef?.get(token, { strict: false }) ?? null;
    } catch {
      return null;
    }
  }

  private errorText(err: unknown): string {
    return err instanceof Error ? err.message || err.name : String(err);
  }
}
