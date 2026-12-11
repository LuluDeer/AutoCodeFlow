import { Injectable, Logger, Optional } from "@nestjs/common";
import { createHmac } from "node:crypto";
import { InjectRepository } from "@nestjs/typeorm";
import { ConfigService } from "@nestjs/config";
import { randomBytes } from "crypto";
import { Repository } from "typeorm";
// LANG-ERR-01：用户可见失败抛稳定码 + 参数（文案由前端按用户语言翻译）。
import { AppError } from "../../common/errors/app-error";
import { Task, TaskStatus } from "./entities/task.entity";
import {
  ExecutionStatus,
  TaskExecution,
} from "./entities/task-execution.entity";
import { UserRole } from "../users/entities/user.entity";
import { TASK_PARAMS_MAX_BYTES, TaskService } from "./task.service";
import { buildWebhookTriggerContext } from "./execution-trigger.util";
import { SecretsCryptoService } from "../../common/utils/secret-crypto.util.service";
import { isEncryptedSecret } from "../../common/utils/secret-crypto.util";
import {
  verifyWebhookSignature,
  type WebhookSignatureFailure,
} from "../../common/utils/webhook-hmac.util";
import { AuditService } from "../audit/audit.service";
// FIX-4.2: webhook wait 的终态唤醒通道（Redis pub/sub；发布侧 task.service /
// task.processor，见 execution-wake.service.ts）。@Optional——缺席时等待
// 退化为纯退避轮询，行为与引入前等价。
import { ExecutionWakeService } from "./execution-wake.service";
import { RedisLockService } from "../../common/services/redis-lock.service";

/** 任务 webhook 密钥前缀（acf 前缀族；w=webhook，泄漏扫描可识别）。 */
const WEBHOOK_SECRET_PREFIX = "acfw_";

/** 密钥熵：32 随机字节 hex（256-bit），与前缀合计 69 字符。 */
const WEBHOOK_SECRET_RANDOM_BYTES = 32;

/**
 * FIX-4.2: 同步等待模式（?wait=1）的兜底轮询间隔——1s 基线、指数退避至 5s。
 * 唤醒事件到达时立即复查 DB（不等下一轮），轮询只兜「无事件」场景（等待方
 * 首轮进入前终态已写、CANCELLED 等不发事件的路径、跨实例 pub/sub 抖动），
 * 因此退避节流是安全的：有唤醒信号就不受间隔约束。
 * （原实现固定 500ms 盲轮 DB：单个 300s 挂起请求最多打 ~600 次点查。）
 */
const WAIT_POLL_BASE_INTERVAL_MS = 1000;
const WAIT_POLL_MAX_INTERVAL_MS = 5000;

/** 同步等待模式允许的 timeout 上限（秒）——长任务必须走出站订阅回调，
 *  HTTP 连接与上游调用方（飞书自动化等）的超时都撑不住分钟级以上挂起。 */
export const WEBHOOK_WAIT_MAX_SECONDS = 300;

/** 同步等待模式缺省 timeout（秒）。 */
export const WEBHOOK_WAIT_DEFAULT_SECONDS = 60;

/** 终态集合：wait 模式与「执行结束」判定的单一事实源。 */
const TERMINAL_EXECUTION_STATUSES: ReadonlySet<string> = new Set([
  ExecutionStatus.SUCCESS,
  ExecutionStatus.FAILED,
  ExecutionStatus.TIMEOUT,
  ExecutionStatus.KILLED,
  ExecutionStatus.CANCELLED,
]);

/** wait 模式响应里的执行视图（显式白名单——logs/result 大对象按需，绝不带 secrets）。 */
export interface TaskWebhookExecutionView {
  id: string;
  taskId: string | null;
  taskName: string;
  status: string;
  result: Record<string, unknown> | null;
  errorMessage: string | null;
  failureReason: string | null;
  startTime: Date | null;
  endTime: Date | null;
  duration: number | null;
  executorAddress: string | null;
  exitCode: number | null;
}

export interface TaskWebhookStatus {
  enabled: boolean;
  url: string;
}

export interface TaskWebhookSecretIssued {
  url: string;
  /** 明文密钥——仅本响应返回一次，服务端只存加密信封。 */
  secret: string;
}

/**
 * FEAT-21: 任务级 webhook 入站触发。
 *
 * 复刻 applications 发版 webhook 的既有安全姿态（per-record secret +
 * HMAC-SHA256 over `${timestamp}.${rawBody}`，校验收敛在
 * common/utils/webhook-hmac.util），触发内核直接复用
 * TaskService.trigger(..., "webhook")——入队/补偿/互斥组快照/审计全继承。
 *
 * 反枚举：任务不存在 / 未启用 / 签名失败 → 同一条 401 消息，使
 * "taskId 是否存在" 不可探测（APP-001 先例）；具体原因只进日志。
 */
@Injectable()
export class TaskWebhookService {
  private readonly logger = new Logger(TaskWebhookService.name);

  constructor(
    @InjectRepository(Task) private readonly taskRepo: Repository<Task>,
    @InjectRepository(TaskExecution)
    private readonly execRepo: Repository<TaskExecution>,
    private readonly taskService: TaskService,
    private readonly secretsCrypto: SecretsCryptoService,
    private readonly config: ConfigService,
    private readonly audit: AuditService,
    @Optional()
    private readonly wake?: ExecutionWakeService | null,
    // SEC-R3-4：入站 webhook 的幂等去重（@Optional——单测/极简装配缺席即
    // 跳过去重，行为与改动前一致；生产由 TaskModule 提供同一 Redis 实例）。
    @Optional()
    private readonly replayGuard?: RedisLockService | null,
  ) {}

  /** 任务 webhook 的展示 URL（apiBaseUrl 未配置时退化为站内绝对路径）。 */
  webhookUrl(taskId: string): string {
    const base = (this.config.get<string>("app.apiBaseUrl") ?? "").replace(
      /\/+$/,
      "",
    );
    return `${base}/api/webhooks/tasks/${taskId}`;
  }

  /** 管理面取数：默认全列 + 显式带出 select:false 的 webhookSecret。 */
  private async loadTaskWithSecret(id: string): Promise<Task | null> {
    return this.taskRepo
      .createQueryBuilder("task")
      .addSelect("task.webhookSecret")
      .where("task.id = :id", { id })
      .andWhere("task.status != :deleted", { deleted: TaskStatus.DELETED })
      .getOne();
  }

  /**
   * 读侧解封：明文（SEC_SECRETS_KEY 未配置期写入）原样返回；enc:v1 信封在
   * key 缺席/轮换漏配时必须显式报错——不能让 null key 流进 decryptValue →
   * createDecipheriv 的裸 TypeError（500 且无 key 提示，还破坏 authFail 的
   * 反枚举口径）。与 ai.service.resolveProviderKey 同口径（SEC-02）。
   */
  private resolveSecret(stored: string): string {
    if (!isEncryptedSecret(stored)) return stored;
    if (!this.secretsCrypto.encryptionEnabled) {
      throw new Error(
        "SEC-02：webhookSecret 已加密落库，但当前未配置 SEC_SECRETS_KEY",
      );
    }
    return this.secretsCrypto.decryptValue(stored);
  }

  /**
   * 写侧与 secrets 列同生命周期：key 未配置（encryptionEnabled=false）时存
   * 明文并沿用 SecretsCryptoService 的一次性降级告警——encryptValue 本体在
   * 降级态抛错，这里按 encryptionEnabled 显式分流。
   */
  private encryptSecret(plain: string): string {
    return this.secretsCrypto.encryptionEnabled
      ? this.secretsCrypto.encryptValue(plain)
      : plain;
  }

  /** best-effort 审计落证（fail-open——审计故障绝不吞掉已入队的执行结果）。 */
  private async safeAudit(payload: {
    user?: { id: number; username?: string | null } | null;
    action: string;
    resourceId?: string;
    detail?: Record<string, unknown>;
    ip?: string | null;
  }): Promise<void> {
    try {
      await this.audit.log({
        userId: payload.user?.id,
        username: payload.user?.username ?? undefined,
        action: payload.action,
        resource: "task",
        resourceId: payload.resourceId,
        detail: payload.detail,
        ip: payload.ip ?? undefined,
      });
    } catch (err: unknown) {
      this.logger.warn(
        `Task webhook audit write failed (${payload.action}): ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  async getStatus(
    id: string,
    user: { id: number; role: UserRole },
  ): Promise<TaskWebhookStatus> {
    const task = await this.loadTaskWithSecret(id);
    if (!task) throw new AppError("TASK_NOT_FOUND", { taskId: id });
    await this.taskService.assertCanOperate(task, user);
    return { enabled: !!task.webhookSecret, url: this.webhookUrl(task.id) };
  }

  async enable(
    id: string,
    user: { id: number; username?: string | null; role: UserRole } | null,
    ip?: string | null,
  ): Promise<TaskWebhookSecretIssued> {
    return this.issueSecret(id, user, ip, "task.webhook_enable");
  }

  async rotate(
    id: string,
    user: { id: number; username?: string | null; role: UserRole } | null,
    ip?: string | null,
  ): Promise<TaskWebhookSecretIssued> {
    return this.issueSecret(id, user, ip, "task.webhook_rotate");
  }

  /** enable 与 rotate 共用：生成新密钥并覆盖（对已启用任务 enable 等价 rotate）。 */
  private async issueSecret(
    id: string,
    user: { id: number; username?: string | null; role: UserRole } | null,
    ip: string | null | undefined,
    action: string,
  ): Promise<TaskWebhookSecretIssued> {
    const task = await this.loadTaskWithSecret(id);
    if (!task) throw new AppError("TASK_NOT_FOUND", { taskId: id });
    await this.taskService.assertCanOperate(task, user);
    const secret =
      WEBHOOK_SECRET_PREFIX +
      randomBytes(WEBHOOK_SECRET_RANDOM_BYTES).toString("hex");
    await this.taskRepo.update(task.id, {
      webhookSecret: this.encryptSecret(secret),
    });
    await this.safeAudit({
      user,
      action,
      resourceId: task.id,
      detail: { webhook: true, wasEnabled: !!task.webhookSecret },
      ip,
    });
    return { url: this.webhookUrl(task.id), secret };
  }

  async disable(
    id: string,
    user: { id: number; username?: string | null; role: UserRole } | null,
    ip?: string | null,
  ): Promise<{ enabled: false }> {
    const task = await this.loadTaskWithSecret(id);
    if (!task) throw new AppError("TASK_NOT_FOUND", { taskId: id });
    await this.taskService.assertCanOperate(task, user);
    await this.taskRepo.update(task.id, { webhookSecret: null });
    await this.safeAudit({
      user,
      action: "task.webhook_disable",
      resourceId: task.id,
      detail: { webhook: true },
      ip,
    });
    return { enabled: false };
  }

  /**
   * 入站触发：HMAC 校验 →（可选）params 体积门 → TaskService.trigger
   * （triggerType="webhook"）→（可选）同步等待终态。
   */
  async triggerFromWebhook(
    taskId: string,
    dto: { params?: Record<string, unknown> },
    opts: {
      rawBody?: Buffer;
      signature?: string;
      timestamp?: string;
      /** SEC-R3-4：可选的投递幂等键（GitHub 惯例 X-GitHub-Delivery）。 */
      delivery?: string;
      wait?: boolean;
      timeoutSeconds?: number;
      ip?: string | null;
      userAgent?: string | null;
    },
  ): Promise<
    | TaskExecution
    | { completed: boolean; execution: TaskWebhookExecutionView | null }
    | { deduplicated: true }
  > {
    // 反枚举：任务不存在 / 未启用 / 签名无效 / 时间戳过期**共用同一个码**——
    // 只要按原因分码，攻击者就能用响应差异探测 taskId 是否存在。
    const authFail = () => new AppError("TASK_WEBHOOK_AUTH_FAILED");
    const task = await this.loadTaskWithSecret(taskId);
    if (!task || !task.webhookSecret) {
      // 与签名失败同消息：taskId 枚举探测与未启用任务不可区分。
      this.logger.warn(
        `Task webhook: reject taskId=${taskId} (${
          task ? "webhook not enabled" : "unknown task"
        })`,
      );
      throw authFail();
    }
    const failure: WebhookSignatureFailure | null = verifyWebhookSignature(
      {
        rawBody: opts.rawBody,
        signature: opts.signature,
        timestamp: opts.timestamp,
      },
      this.resolveSecret(task.webhookSecret),
    );
    if (failure) {
      this.logger.warn(
        `Task webhook: signature verification failed (${failure}) taskId=${taskId}`,
      );
      throw authFail();
    }

    // SEC-R3-4（P2）：**幂等去重**——请求签名校验覆盖 `${timestamp}.${rawBody}`，
    // 同一 rawBody 换个时间戳重新签名就会得到新签名；若拿请求签名做 SETNX 键，
    // 窗内重签即可绕过去重，再建一条 execution（清理/发布/对账任务被重复执行）。
    // 因此键改用**服务端 secret 对 rawBody 本身**的 HMAC-SHA256 短前缀：
    //   · secret 只在服务端，外部无法为同一 body 造出第二个键；
    //   · timestamp / delivery 都不入键，同一业务投递怎么换头都落同一键；
    //   · 不同 body 落不同键，不误杀合法的不同投递。
    // 仍用 10 分钟 SETNX：首次触发、命中 200 `{deduplicated:true}`；Redis
    // 不可达 warn 后 fail-open（去重是加固，不是可用性前提）。opts.rawBody
    // 缺失时（签名校验已先 throw）退化为 empty buffer，绝不回退到 opts.signature。
    let replayKey: string | null = null;
    if (this.replayGuard) {
      const dedupeKey = `webhook:task:${task.id}:${createHmac(
        "sha256",
        this.resolveSecret(task.webhookSecret),
      )
        .update(opts.rawBody ?? Buffer.alloc(0))
        .digest("hex")
        .slice(0, 32)}`;
      try {
        const firstDelivery = await this.replayGuard.setIfAbsent(
          dedupeKey,
          10 * 60_000,
        );
        if (firstDelivery) replayKey = dedupeKey;
        if (!firstDelivery) {
          this.logger.warn(
            `Task webhook: duplicate delivery suppressed (taskId=${taskId}, ` +
              `delivery=${opts.delivery ?? "n/a"})`,
          );
          return { deduplicated: true };
        }
      } catch (err: unknown) {
        this.logger.warn(
          `Task webhook: dedupe unavailable, proceeding without replay guard: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
    }

    // 参数体积门（auth 通过之后才校验，避免用 400 消息反推密钥有效性）
    if (dto.params !== undefined) {
      let size = 0;
      try {
        size = Buffer.byteLength(JSON.stringify(dto.params) ?? "", "utf8");
      } catch {
        throw new AppError("TASK_WEBHOOK_PARAMS_NOT_OBJECT");
      }
      if (size > TASK_PARAMS_MAX_BYTES) {
        throw new AppError("TASK_WEBHOOK_PARAMS_TOO_LARGE", {
          max: TASK_PARAMS_MAX_BYTES,
        });
      }
    }

    let exec: TaskExecution;
    try {
      exec = await this.taskService.trigger(
        task.id,
        dto.params !== undefined ? { params: dto.params } : {},
        null,
        "webhook",
        // ADR-048：source=webhook、actorId=webhook:<taskId>、client=webhook。
        buildWebhookTriggerContext(task.id),
      );
    } catch (err: unknown) {
      // 触发失败必须释放幂等键：否则上游按签名重投同一请求会被判成
      // deduplicated（200）而任务永不执行——一次可重试的故障变成永久丢失。
      if (replayKey && this.replayGuard) {
        try {
          await this.replayGuard.deleteKey(replayKey);
        } catch (releaseErr: unknown) {
          this.logger.warn(
            `Task webhook: failed to release idempotency key after trigger error: ${
              releaseErr instanceof Error
                ? releaseErr.message
                : String(releaseErr)
            }`,
          );
        }
      }
      throw err;
    }

    await this.safeAudit({
      action: "task.trigger_webhook",
      resourceId: task.id,
      detail: {
        taskId: task.id,
        executionId: exec.id,
        webhook: true,
        withParams: dto.params !== undefined,
        userAgent: opts.userAgent ?? undefined,
      },
      ip: opts.ip,
    });

    if (!opts.wait) return exec;
    return this.waitForTerminal(
      exec.id,
      opts.timeoutSeconds ?? WEBHOOK_WAIT_DEFAULT_SECONDS,
    );
  }

  /**
   * 同步等待执行到终态（或超时）。超时**不视为错误**：completed=false +
   * 最新快照，调用方改走 GET /tasks/:id/executions 轮询或出站订阅。
   *
   * FIX-4.2: 等待事件化——每轮挂起在 ExecutionWakeService.waitWakeup
   * （Redis pub/sub 终态唤醒；发布点在终态落库之后，唤醒即意味着复查 DB
   * 必可见终态）至多 waitMs：收到唤醒立即复查；超时未唤醒则按 1s→5s 退避
   * 轮询兜底（覆盖 CANCELLED/KILLED 等不发唤醒的路径、pub/sub 抖动与
   * 唤醒服务缺席）。wait 上限（WEBHOOK_WAIT_MAX_SECONDS）与安全防护
   * （超时不视为错误、白名单视图）保持不变。
   */
  async waitForTerminal(
    executionId: string,
    timeoutSeconds: number,
  ): Promise<{
    completed: boolean;
    execution: TaskWebhookExecutionView | null;
  }> {
    const deadline =
      Date.now() +
      Math.min(Math.max(timeoutSeconds, 1), WEBHOOK_WAIT_MAX_SECONDS) * 1000;
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
    let pollWait = WAIT_POLL_BASE_INTERVAL_MS;
    let exec: TaskExecution | null = await this.pollView(executionId);
    while (
      exec &&
      !TERMINAL_EXECUTION_STATUSES.has(exec.status) &&
      Date.now() < deadline
    ) {
      // 挂起等待唤醒至多 waitMs（不超过 deadline）；唤醒服务缺席或超时
      // 返回 false → 按退避节奏轮询兜底。
      const waitMs = Math.max(1, Math.min(pollWait, deadline - Date.now()));
      const woken = this.wake
        ? await this.wake.waitWakeup(executionId, waitMs)
        : await sleep(waitMs).then(() => false);
      pollWait = woken
        ? WAIT_POLL_BASE_INTERVAL_MS
        : Math.min(pollWait * 2, WAIT_POLL_MAX_INTERVAL_MS);
      exec = await this.pollView(executionId);
    }
    const completed = !!exec && TERMINAL_EXECUTION_STATUSES.has(exec.status);
    return { completed, execution: exec ? this.toView(exec) : null };
  }

  /** 只取 wait 视图需要的列（logs 等大字段不进轮询路径）。 */
  private async pollView(id: string): Promise<TaskExecution | null> {
    return this.execRepo.findOne({
      where: { id },
      select: {
        id: true,
        taskId: true,
        taskName: true,
        status: true,
        result: true,
        errorMessage: true,
        failureReason: true,
        startTime: true,
        endTime: true,
        duration: true,
        executorAddress: true,
        exitCode: true,
      },
    });
  }

  private toView(exec: TaskExecution): TaskWebhookExecutionView {
    return {
      id: exec.id,
      taskId: exec.taskId,
      taskName: exec.taskName,
      status: exec.status,
      result: exec.result ?? null,
      errorMessage: exec.errorMessage ?? null,
      failureReason: exec.failureReason ?? null,
      startTime: exec.startTime ?? null,
      endTime: exec.endTime ?? null,
      duration: exec.duration ?? null,
      executorAddress: exec.executorAddress ?? null,
      exitCode: exec.exitCode ?? null,
    };
  }
}
