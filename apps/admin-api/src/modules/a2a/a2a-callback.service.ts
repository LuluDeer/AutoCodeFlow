import { createHmac, randomBytes } from "crypto";
import { Injectable, Logger, Optional } from "@nestjs/common";
import { Interval } from "@nestjs/schedule";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository } from "typeorm";
import axios from "axios";

import { AppError } from "../../common/errors/app-error";
import { ErrorCode } from "../../common/errors/error-codes";
import { getEnvVar } from "../../config/env";
import {
  assertAndPinHttpUrl,
  pinnedAxiosConfig,
} from "../../common/utils/safe-http.util";
import { SecretsCryptoService } from "../../common/secrets/secrets-crypto.service";
import { LeaderGateService } from "../../common/leader-gate/leader-gate.service";
import { AgentSessionService } from "../agent/runtime/agent-session.service";
import { WorkItemService } from "../employee/objects/work-item.service";
import { A2aTask } from "./entities/a2a-task.entity";
import { A2aTaskCallback } from "./entities/a2a-task-callback.entity";
import { A2aCallbackDelivery } from "./entities/a2a-callback-delivery.entity";
import { deriveA2aState } from "./a2a-state.util";
import {
  A2A_CALLBACK_EVENTS,
  type A2aCallbackEvent,
} from "./dto/a2a-callback.dto";

/**
 * A2A 出站回调服务（R40-W2）：订阅登记 + 账本投递 + 退避重试 + 连通性测试。
 *
 * ## 与既有出站底座的关系
 *
 * 事件订阅（`event-subscriptions`）服务的是内部事件总线；本服务只服务 A2A 对外
 * 承诺的任务终态回调，两者不共享队列。本服务自己的调度器是一个 15s 间隔的
 * 内存扫描 + DB 账本，不引入新的队列/消费者引擎（ADR-050 红线在出站方向的落地）。
 *
 * ## 可靠性口径
 *
 * · 触发钩子失败只 warn，绝不阻断 A2A 主流程（任务受理/取消/派发不能因回调配置
 *   出错而回滚）；
 * · 多副本并发：账本行靠条件 UPDATE 原子 claim（affected=1 才允许发请求），
 *   不会双发；
 * · 密钥：HMAC secret 加密落库，明文仅创建/轮换响应一次性返回；读面不下发；
 * · SSRF：登记与出站前各过一次闸；云元数据地址恒拒；内网目标由
 *   `A2A_CALLBACK_ALLOW_PRIVATE=true` 显式放开（默认关）。
 */
@Injectable()
export class A2aCallbackService {
  private readonly logger = new Logger(A2aCallbackService.name);

  /** 最大投递尝试次数（第 5 次仍失败置 dead）。 */
  static readonly MAX_ATTEMPTS = 5;
  /** 每轮调度扫描的账本批大小。 */
  static readonly BATCH_LIMIT = 20;
  /** 出站请求超时 10s。 */
  static readonly TIMEOUT_MS = 10_000;
  /** 退避基数 30s：30s / 60s / 120s / 240s。 */
  static readonly BASE_BACKOFF_MS = 30_000;

  constructor(
    @InjectRepository(A2aTaskCallback)
    private readonly callbacks: Repository<A2aTaskCallback>,
    @InjectRepository(A2aCallbackDelivery)
    private readonly deliveries: Repository<A2aCallbackDelivery>,
    @InjectRepository(A2aTask)
    private readonly tasks: Repository<A2aTask>,
    private readonly secrets: SecretsCryptoService,
    @Optional() private readonly workItems?: WorkItemService,
    @Optional() private readonly agentSessions?: AgentSessionService,
    @Optional() private readonly leaderGate?: LeaderGateService,
  ) {}

  // ── 登记 ──────────────────────────────────────────────────────────────

  /** 内网目标是否放行（env 显式开关，默认关；与既有 webhook 闸同口径）。 */
  private allowPrivateNetwork(): boolean {
    return getEnvVar("A2A_CALLBACK_ALLOW_PRIVATE") === "true";
  }

  /**
   * 为任务登记/更新回调配置（幂等 upsert：同 taskId 一行）。
   *
   * @returns 回调实体 + 一次性明文 secret（新生成或轮换时给；保留旧密钥时为 null）。
   */
  async registerForTask(input: {
    taskId: string;
    callbackUrl: string;
    secret?: string;
    events?: readonly string[];
    enabled?: boolean;
    createdByApiKeyId?: number | null;
    createdByUserId?: number | null;
  }): Promise<{ callback: A2aTaskCallback; plaintextSecret: string | null }> {
    const task = await this.tasks.findOne({ where: { id: input.taskId } });
    if (!task) {
      throw new AppError(ErrorCode.A2A_CALLBACK_TASK_NOT_FOUND, {
        taskId: input.taskId,
      });
    }

    const events = this.normalizeEvents(input.events);
    await this.assertAllowedUrl(input.callbackUrl);

    const existing = await this.callbacks.findOne({
      where: { taskId: input.taskId },
    });

    let plaintextSecret: string | null = null;
    let secretCiphertext: string | null;

    if (existing) {
      // 既有配置：更新 URL/事件/启用态；secret 仅在显式给了新值时轮换。
      const rotate = input.secret !== undefined && input.secret.length > 0;
      plaintextSecret = rotate ? input.secret! : null;
      secretCiphertext = rotate
        ? this.encryptSecret(input.secret!)
        : existing.secretCiphertext;
      existing.callbackUrl = input.callbackUrl;
      existing.events = [...events];
      existing.enabled = input.enabled ?? existing.enabled;
      existing.secretCiphertext = secretCiphertext;
      if (input.createdByApiKeyId !== undefined) {
        existing.createdByApiKeyId = input.createdByApiKeyId ?? null;
      }
      if (input.createdByUserId !== undefined) {
        existing.createdByUserId = input.createdByUserId ?? null;
      }
      // adr-026-exempt: 回调订阅配置字段（url/events/密钥等）编辑覆盖，无状态机并发迁移谓词
      await this.callbacks.save(existing);
      return { callback: existing, plaintextSecret };
    }

    // 新配置：给了明文就用明文，否则平台生成随机 24 字节 base64url。
    plaintextSecret =
      input.secret !== undefined && input.secret.length > 0
        ? input.secret
        : randomBytes(24).toString("base64url");
    secretCiphertext = this.encryptSecret(plaintextSecret);

    const row = this.callbacks.create({
      taskId: input.taskId,
      callbackUrl: input.callbackUrl,
      secretCiphertext,
      events: [...events],
      enabled: input.enabled ?? true,
      createdByApiKeyId: input.createdByApiKeyId ?? null,
      createdByUserId: input.createdByUserId ?? null,
    });
    // adr-026-exempt: 新建实体首次落库插入（非读取既有行后回写），不覆盖并发写入的既有状态
    const saved = await this.callbacks.save(row);
    return { callback: saved, plaintextSecret };
  }

  // ── 触发钩子（A2A 主流程内 fire-and-forget） ──────────────────────────

  /**
   * 主流程钩子：为任务登记一个待投事件。
   *
   * 刻意不抛：回调链路任何失败都只 warn，不影响任务受理/取消/派发的主结论。
   */
  reportTaskEvent(
    taskId: string,
    event: string,
    outputs?: Record<string, unknown> | null,
  ): void {
    void this.enqueueForTask(taskId, event, outputs).catch((err: unknown) => {
      this.logger.warn(
        `a2a callback enqueue skipped for task ${taskId}/${event}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    });
  }

  /**
   * 为任务事件落一条 pending 账本（同回调 + 同事件已有非终态行时复用，不重复落）。
   */
  async enqueueForTask(
    taskId: string,
    event: string,
    outputs?: Record<string, unknown> | null,
  ): Promise<A2aCallbackDelivery | null> {
    const callback = await this.callbacks.findOne({ where: { taskId } });
    if (!callback || !callback.enabled) return null;
    if (!callback.events.includes(event)) return null;

    const existing = await this.deliveries.findOne({
      where: { callbackId: callback.id, event },
      order: { createdAt: "DESC" },
    });
    if (
      existing &&
      (existing.status === "pending" ||
        existing.status === "delivering" ||
        existing.status === "succeeded")
    ) {
      return existing;
    }

    const task = await this.tasks.findOne({ where: { id: taskId } });
    const payload = this.buildPayload(callback, event, task, outputs ?? null);
    const row = this.deliveries.create({
      callbackId: callback.id,
      taskId,
      event,
      payloadJson: payload,
      status: "pending",
      attemptCount: 0,
      nextAttemptAt: null,
    });
    // adr-026-exempt: 新建实体首次落库插入（非读取既有行后回写），不覆盖并发写入的既有状态
    return this.deliveries.save(row);
  }

  // ── 调度：扫描 + 投递 ────────────────────────────────────────────────

  /** 15s 间隔：多副本下仅 leader 执行；先补齐终态事件，再投递到期账本。 */
  @Interval(15_000)
  async sweep(): Promise<void> {
    if (this.leaderGate && !this.leaderGate.isLeader) return;
    try {
      await this.reconcileTerminalEvents();
    } catch (err: unknown) {
      this.logger.warn(
        `a2a callback reconcile failed: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
    await this.claimAndDeliver();
  }

  /**
   * 终态补齐：扫描启用中的回调，任务已到终态但该事件还没投递的，补一条 pending。
   *
   * 覆盖内部编排路径（done/failed 由 work_item / agent_session 收敛）触达的终态——
   * 这些路径不在本模块内，主流程钩子够不到，由本 reconciler 兜底。
   */
  private async reconcileTerminalEvents(): Promise<void> {
    const all = await this.callbacks.find({ where: { enabled: true } });
    for (const callback of all) {
      try {
        const task = await this.tasks.findOne({
          where: { id: callback.taskId },
        });
        if (!task) continue;
        const view = await this.deriveView(task);
        if (!view.terminal) continue;
        if (!callback.events.includes(view.state)) continue;
        const existing = await this.deliveries.findOne({
          where: { callbackId: callback.id, event: view.state },
          order: { createdAt: "DESC" },
        });
        if (
          existing &&
          (existing.status === "pending" ||
            existing.status === "delivering" ||
            existing.status === "succeeded")
        ) {
          continue;
        }
        const outputs = await this.terminalOutputs(task);
        await this.enqueueForTask(task.id, view.state, outputs);
      } catch (err: unknown) {
        this.logger.warn(
          `a2a reconcile callback ${callback.id} skipped: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
    }
  }

  /** 取一批到期 pending 行，原子 claim 后逐条投递。 */
  private async claimAndDeliver(): Promise<void> {
    const due = await this.deliveries.find({
      where: { status: "pending" },
      order: { nextAttemptAt: "ASC" },
      take: A2aCallbackService.BATCH_LIMIT,
    });
    const now = new Date();
    for (const row of due) {
      if (row.nextAttemptAt && row.nextAttemptAt.getTime() > now.getTime())
        continue;

      // 原子 claim：只有 pending 且未被别人抢走的行才进入 delivering。
      const claim = await this.deliveries.update(
        { id: row.id, status: "pending" },
        { status: "delivering", nextAttemptAt: null },
      );
      if ((claim.affected ?? 0) !== 1) continue;
      await this.deliveries.update(row.id, {
        attemptCount: row.attemptCount + 1,
      });

      await this.deliverOne(row.id);
    }
  }

  /** 投递单条账本（claim 已由调用方完成）。 */
  private async deliverOne(deliveryId: string): Promise<void> {
    const delivery = await this.deliveries.findOne({
      where: { id: deliveryId },
    });
    if (!delivery || delivery.status !== "delivering") return;
    const callback = await this.callbacks.findOne({
      where: { id: delivery.callbackId },
    });
    if (!callback || !callback.enabled) {
      // 配置被删/停用：不重试，留在 delivering 也无意义——置回 pending 等待配置恢复会反复扫，直接置 dead。
      await this.markDead(delivery, "callback_disabled", null);
      return;
    }

    let secret: string;
    try {
      secret = this.decryptSecret(callback.secretCiphertext);
    } catch (err: unknown) {
      await this.markDead(
        delivery,
        `secret_decrypt_failed: ${err instanceof Error ? err.message : String(err)}`,
        null,
      );
      return;
    }

    const rawBody = JSON.stringify(delivery.payloadJson);
    let pinned;
    try {
      pinned = await assertAndPinHttpUrl(callback.callbackUrl, {
        allowPrivateNetwork: this.allowPrivateNetwork(),
      });
    } catch (err: unknown) {
      // SSRF 拒绝是确定性失败：重试无意义，直接 dead。
      await this.markDead(
        delivery,
        `ssrf_rejected: ${err instanceof Error ? err.message : String(err)}`,
        null,
      );
      return;
    }

    const timestamp = Math.floor(Date.now() / 1000).toString();
    const signature =
      "sha256=" +
      createHmac("sha256", secret)
        .update(`${timestamp}.${rawBody}`)
        .digest("hex");

    const started = Date.now();
    try {
      const res = await axios.post(callback.callbackUrl, rawBody, {
        timeout: A2aCallbackService.TIMEOUT_MS,
        maxRedirects: 0,
        headers: {
          "Content-Type": "application/json",
          "X-ACF-Task-Id": delivery.taskId,
          "X-ACF-Event": delivery.event,
          "X-ACF-Timestamp": timestamp,
          "X-ACF-Signature": signature,
        },
        ...pinnedAxiosConfig(pinned),
        transformRequest: [(data) => data],
      });
      const durationMs = Date.now() - started;
      const status = res.status;
      if (status >= 200 && status < 300) {
        await this.deliveries.update(delivery.id, {
          status: "succeeded",
          lastStatusCode: status,
          lastDurationMs: durationMs,
          lastError: null,
          succeededAt: new Date(),
        });
      } else {
        await this.recordFailure(
          delivery,
          status,
          `HTTP ${status}`,
          durationMs,
        );
      }
    } catch (err: unknown) {
      const durationMs = Date.now() - started;
      const statusCode = axios.isAxiosError(err)
        ? (err.response?.status ?? null)
        : null;
      const message = axios.isAxiosError(err)
        ? err.message
        : err instanceof Error
          ? err.message
          : String(err);
      await this.recordFailure(delivery, statusCode, message, durationMs);
    }
  }

  // ── 管理面 ────────────────────────────────────────────────────────────

  async listCallbacks(query: {
    taskId?: string;
    page: number;
    pageSize: number;
  }) {
    const where = query.taskId ? { taskId: query.taskId } : {};
    const [rows, total] = await this.callbacks.findAndCount({
      where,
      order: { createdAt: "DESC" },
      skip: (query.page - 1) * query.pageSize,
      take: query.pageSize,
    });
    return { rows, total };
  }

  async listDeliveries(query: {
    taskId?: string;
    status?: string;
    page: number;
    pageSize: number;
  }) {
    const where: Record<string, unknown> = {};
    if (query.taskId) where.taskId = query.taskId;
    if (query.status) where.status = query.status;
    const [rows, total] = await this.deliveries.findAndCount({
      where,
      order: { createdAt: "DESC" },
      skip: (query.page - 1) * query.pageSize,
      take: query.pageSize,
    });
    return { rows, total };
  }

  /**
   * 手动重投：把 dead/succeeded/pending 行重置回 pending 并立即异步投一次。
   *
   * 并发双发由 claim 条件写兜底（affected=1 才发）；这里只负责复位与唤醒。
   */
  async redeliver(deliveryId: string): Promise<A2aCallbackDelivery> {
    const delivery = await this.deliveries.findOne({
      where: { id: deliveryId },
    });
    if (!delivery) {
      throw new AppError(ErrorCode.A2A_CALLBACK_DELIVERY_NOT_FOUND, {
        deliveryId,
      });
    }
    await this.deliveries.update(delivery.id, {
      status: "pending",
      nextAttemptAt: new Date(),
      succeededAt: null,
      lastError: null,
    });
    void this.deliverById(delivery.id).catch((err: unknown) => {
      this.logger.warn(
        `a2a manual redeliver ${delivery.id} failed: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    });
    return delivery;
  }

  /** 连通性测试：发一条 `test.ping`，返回状态码与耗时（不落账本）。 */
  async testUrl(body: {
    callbackUrl: string;
    secret?: string;
  }): Promise<{ statusCode: number; durationMs: number; ok: boolean }> {
    await this.assertAllowedUrl(body.callbackUrl);
    const secret = body.secret ?? randomBytes(24).toString("base64url");
    const payload: Record<string, unknown> = {
      taskId: null,
      event: "test.ping",
      status: "test.ping",
      stateReason: null,
      outputs: null,
      timestamp: new Date().toISOString(),
    };
    const rawBody = JSON.stringify(payload);
    const pinned = await assertAndPinHttpUrl(body.callbackUrl, {
      allowPrivateNetwork: this.allowPrivateNetwork(),
    });
    const timestamp = Math.floor(Date.now() / 1000).toString();
    const signature =
      "sha256=" +
      createHmac("sha256", secret)
        .update(`${timestamp}.${rawBody}`)
        .digest("hex");
    const started = Date.now();
    try {
      const res = await axios.post(body.callbackUrl, rawBody, {
        timeout: A2aCallbackService.TIMEOUT_MS,
        maxRedirects: 0,
        headers: {
          "Content-Type": "application/json",
          "X-ACF-Task-Id": "",
          "X-ACF-Event": "test.ping",
          "X-ACF-Timestamp": timestamp,
          "X-ACF-Signature": signature,
        },
        ...pinnedAxiosConfig(pinned),
        transformRequest: [(data) => data],
      });
      return {
        statusCode: res.status,
        durationMs: Date.now() - started,
        ok: res.status >= 200 && res.status < 300,
      };
    } catch (err: unknown) {
      const statusCode = axios.isAxiosError(err)
        ? (err.response?.status ?? 0)
        : 0;
      return {
        statusCode,
        durationMs: Date.now() - started,
        ok: false,
      };
    }
  }

  // ── 内部 ──────────────────────────────────────────────────────────────

  private async deliverById(deliveryId: string): Promise<void> {
    const delivery = await this.deliveries.findOne({
      where: { id: deliveryId },
    });
    if (!delivery) return;
    const claim = await this.deliveries.update(
      { id: delivery.id, status: "pending" },
      { status: "delivering", nextAttemptAt: null },
    );
    if ((claim.affected ?? 0) !== 1) return;
    await this.deliveries.update(delivery.id, {
      attemptCount: delivery.attemptCount + 1,
    });
    await this.deliverOne(delivery.id);
  }

  private async recordFailure(
    delivery: A2aCallbackDelivery,
    statusCode: number | null,
    message: string,
    durationMs: number,
  ): Promise<void> {
    const truncated = message.slice(0, 500);
    if (delivery.attemptCount >= A2aCallbackService.MAX_ATTEMPTS) {
      await this.deliveries.update(delivery.id, {
        status: "dead",
        lastStatusCode: statusCode,
        lastError: truncated,
        lastDurationMs: durationMs,
      });
      return;
    }
    const backoffMs =
      A2aCallbackService.BASE_BACKOFF_MS * 2 ** (delivery.attemptCount - 1);
    await this.deliveries.update(delivery.id, {
      status: "pending",
      nextAttemptAt: new Date(Date.now() + backoffMs),
      lastStatusCode: statusCode,
      lastError: truncated,
      lastDurationMs: durationMs,
    });
  }

  private async markDead(
    delivery: A2aCallbackDelivery,
    reason: string,
    statusCode: number | null,
  ): Promise<void> {
    await this.deliveries.update(delivery.id, {
      status: "dead",
      lastStatusCode: statusCode,
      lastError: reason.slice(0, 500),
      succeededAt: null,
    });
  }

  private normalizeEvents(events?: readonly string[]): string[] {
    if (!events || events.length === 0) return [...A2A_CALLBACK_EVENTS];
    const invalid = events.filter(
      (e) => !A2A_CALLBACK_EVENTS.includes(e as A2aCallbackEvent),
    );
    if (invalid.length > 0) {
      throw new AppError(ErrorCode.A2A_CALLBACK_EVENTS_INVALID, {
        events: [...events],
      });
    }
    return [...events];
  }

  /** 登记/测试前：形状预检 + 完整 SSRF 闸（网段/元数据/回环，复用 safe-http 咽喉）。 */
  private async assertAllowedUrl(rawUrl: string): Promise<void> {
    this.assertSafeCallbackUrl(rawUrl);
    try {
      await assertAndPinHttpUrl(rawUrl, {
        allowPrivateNetwork: this.allowPrivateNetwork(),
      });
    } catch (err: unknown) {
      throw new AppError(ErrorCode.A2A_CALLBACK_URL_REJECTED, {
        reason: err instanceof AppError ? err.errorCode : String(err),
      });
    }
  }

  /** 纯同步的形状/协议预检；完整 DNS + 网段判定在出站前的 assertAndPinHttpUrl。 */
  private assertSafeCallbackUrl(rawUrl: string): void {
    let url: URL;
    try {
      url = new URL(rawUrl);
    } catch {
      throw new AppError(ErrorCode.A2A_CALLBACK_URL_REJECTED, {
        reason: "invalid_url",
      });
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      throw new AppError(ErrorCode.A2A_CALLBACK_URL_REJECTED, {
        reason: "protocol_not_http",
      });
    }
    if (url.username || url.password) {
      throw new AppError(ErrorCode.A2A_CALLBACK_URL_REJECTED, {
        reason: "credentials_in_url",
      });
    }
  }

  private encryptSecret(plaintext: string): string {
    if (this.secrets.encryptionEnabled) {
      return this.secrets.encryptValue(plaintext);
    }
    // SEC-02 降级模式（未配置 SEC_SECRETS_KEY）：与既有 secrets 消费方同口径，
    // 明文落库并在启动期告警；生产必须配置密钥启用静态加密。
    return plaintext;
  }

  private decryptSecret(ciphertext: string | null): string {
    if (!ciphertext) {
      // 无密钥：不可能出现（新配置必生成）；防御性兜底用空串签名。
      return "";
    }
    if (this.secrets.encryptionEnabled) {
      return this.secrets.decryptValue(ciphertext);
    }
    return ciphertext;
  }

  private buildPayload(
    callback: A2aTaskCallback,
    event: string,
    task: A2aTask | null,
    outputs: Record<string, unknown> | null,
  ): Record<string, unknown> {
    const view = task ? this.deriveViewSync(task) : null;
    return {
      taskId: callback.taskId,
      event,
      status: view?.state ?? event,
      stateReason: view?.stateReason ?? null,
      outputs: outputs ?? null,
      timestamp: new Date().toISOString(),
    };
  }

  private async deriveView(task: A2aTask) {
    const workItemState =
      (await this.currentWorkItemState(task.workItemId)) ?? "created";
    const session = task.agentSessionId
      ? ((await this.agentSessions?.findById(task.agentSessionId)) ?? null)
      : null;
    return deriveA2aState({
      workItemState,
      sessionStatus: session?.status ?? null,
      failureCode: task.failureCode,
    });
  }

  private deriveViewSync(task: A2aTask) {
    return deriveA2aState({
      workItemState: "created",
      sessionStatus: null,
      failureCode: task.failureCode,
    });
  }

  private async currentWorkItemState(workItemId: string) {
    try {
      const workItem = await this.workItems?.getEntity(workItemId);
      return workItem?.state ?? null;
    } catch {
      return null;
    }
  }

  /** 终态产物摘要（只暴露 summary + result，不带内部步骤/凭证）。 */
  private async terminalOutputs(
    task: A2aTask,
  ): Promise<Record<string, unknown> | null> {
    if (!task.agentSessionId || !this.agentSessions) return null;
    const session = await this.agentSessions.findById(task.agentSessionId);
    if (!session) return null;
    const out: Record<string, unknown> = {};
    if (session.summary) out.summary = session.summary;
    if (session.resultJson) out.result = session.resultJson;
    return Object.keys(out).length === 0 ? null : out;
  }
}
