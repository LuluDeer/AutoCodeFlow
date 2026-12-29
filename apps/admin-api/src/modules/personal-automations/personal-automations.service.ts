/* ALLOW: Wave 42 AUTO-1 个人自动化规则服务：CRUD/调度/执行器/草稿校验集中在本服务，非注释行 951 属本切片增量；拆分属独立重构任务。 */
import { randomUUID } from "node:crypto";
import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository, type FindOptionsWhere } from "typeorm";

import { AppError } from "../../common/errors/app-error";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import {
  clampPage,
  clampPageSize,
} from "../../common/utils/pagination-bounds.util";
import { AuditService } from "../audit/audit.service";
import { UserNotificationService } from "../user-notification/user-notification.service";
import type { LoopGuardConfig } from "../loop-guard/loop-guard.constants";
import { LoopGuardService } from "../loop-guard/loop-guard.service";
import { loopGuardAutomationPair } from "../loop-guard/loop-guard.util";
import {
  PERSONAL_AUTOMATION_ACTION_TYPES,
  PERSONAL_AUTOMATION_TRIGGER_TYPES,
  PersonalAutomation,
  type PersonalAutomationActionConfig,
  type PersonalAutomationActionType,
  type PersonalAutomationTriggerConfig,
  type PersonalAutomationTriggerType,
} from "./entities/personal-automation.entity";
import {
  PersonalAutomationRun,
  type PersonalAutomationRunStatus,
} from "./entities/personal-automation-run.entity";
import { PersonalAutomationsError } from "./personal-automations.errors";
import { PersonalAutomationCooldownStore } from "./personal-automation-cooldown.store";
import { sanitizePersonalAutomationNotify } from "./personal-automation-notify-sanitize.util";
import { isValidCron5Field } from "./personal-automation-schedule.cron";
import {
  PERSONAL_AUTOMATION_COOLDOWN_MAP_MAX,
  PERSONAL_AUTOMATION_COOLDOWN_MAX_MS,
  PERSONAL_AUTOMATION_DEFAULT_COOLDOWN_MS,
  PERSONAL_AUTOMATION_PROMPT_TEMPLATE_MAX,
} from "./personal-automations.constants";
import { PersonalAutomationActionRunnerService } from "./personal-automation-action-runner.service";
import { PersonalAutomationWebhookError } from "./personal-automation-webhook.errors";
import {
  generatePersonalAutomationWebhookToken,
  verifyPersonalAutomationWebhookToken,
} from "./personal-automation-webhook.util";
import { CreatePersonalAutomationDto } from "./dto/create-personal-automation.dto";
import { UpdatePersonalAutomationDto } from "./dto/update-personal-automation.dto";
import { TogglePersonalAutomationDto } from "./dto/toggle-personal-automation.dto";
import { ListPersonalAutomationRunsQueryDto } from "./dto/list-personal-automation-runs-query.dto";
import {
  PersonalAutomationDispatchResultDto,
  PersonalAutomationListDto,
  PersonalAutomationRunListDto,
  PersonalAutomationRunViewDto,
  PersonalAutomationViewDto,
  RotatePersonalAutomationWebhookTokenResultDto,
} from "./dto/personal-automation-view.dto";

/** 每用户个人自动化规则上限。 */
const MAX_AUTOMATIONS_PER_USER = 50;

/** 运行记录 detail 列宽（varchar(500)）。 */
const RUN_DETAIL_MAX = 500;

/** notify 动作配置字段上限（与 DTO 同口径）。 */
const NOTIFY_TITLE_MAX = 200;
const NOTIFY_BODY_MAX = 2000;

/** 触发配置字符串字段上限。 */
const TRIGGER_FIELD_MAX = 120;

/** 审计写入的操作者形状（dispatchEvent 无 JWT 用户，仅可能带数字 userId）。 */
interface AuditActor {
  id?: number;
  username?: string;
}

/**
 * 个人自动化规则服务（W7-10）。
 *
 * 归属与隔离：
 *  - 全部读 / 写按 `ownerUserId = String(user.id)` 过滤；他人规则与不存在同形
 *    404（不泄露存在性）；
 *  - `dispatchEvent` 按传入 ownerUserId 匹配该用户的 enabled 规则（内部调用面）。
 *
 * 执行语义：
 *  - `record`：只写一条 `ok` / `detail="recorded"` 的运行；
 *  - `notify`：经 `@Optional()` 注入的 `UserNotificationService` 写站内通知；
 *    注入缺失或调用失败时记录 `failed` 运行（detail 写原因）但**不抛异常**，
 *    手动 run 仍正常返回 run 结果；
 *  - 每次执行后以条件 UPDATE 原子递增 `runCount` 并刷新 `lastRunAt`。
 *
 * 事件分发冷却（`dispatchEvent`）：按 `(ownerUserId, rule.id)` 去抖，首次立即执行、
 * 窗口内合并重复触发；手动 `run()` 不受影响，事件溯源字段（`source` /
 * `executionId` / `approvalKey`）保持原样。
 *  - 注入 `PersonalAutomationCooldownStore` 时走**跨副本 Redis 原子窗**
 *    （单 Lua `SET ... PX ... NX`），Redis 不可用 / Lua 报错时 fail-open 放行
 *    主链；内存 Map 仅在 `cooldownStore` 缺席的旧单测中保留为降级路径。
 *
 * 调度由 `PersonalAutomationScheduleService` 每分钟读取本表并认领到期计划；
 * 事件触发由 `PersonalAutomationEventsListener` 接线：
 *  - `/personal-automations` 的 CRUD 与手动执行；
 *  - `dispatchEvent` 事件分发入口（供领域事件监听与新 cron 调度服务调用）。
 */
@Injectable()
export class PersonalAutomationsService {
  private readonly logger = new Logger(PersonalAutomationsService.name);

  /** 进程内冷却状态：key = `${ownerUserId}\u0000${rule.id}`，value = 最近触发时刻（ms）。 */
  private readonly cooldownUntilByRule = new Map<string, number>();
  private cooldownNow: () => number = () => Date.now();

  /** 单测可注入时钟，以稳定断言冷却窗口边界（默认 Date.now）。 */
  setCooldownNow(fn: () => number): void {
    this.cooldownNow = fn;
  }

  constructor(
    @InjectRepository(PersonalAutomation)
    private readonly automations: Repository<PersonalAutomation>,
    @InjectRepository(PersonalAutomationRun)
    private readonly runs: Repository<PersonalAutomationRun>,
    @Optional()
    private readonly notifications: UserNotificationService | null = null,
    @Optional()
    private readonly audit: AuditService | null = null,
    @Optional()
    private readonly cooldownStore?: PersonalAutomationCooldownStore | null,
    @Optional()
    private readonly loopGuard?: LoopGuardService | null,
    // Wave 42 AUTO-1：run_employee / run_task 副作用协作者（@Optional 保持旧单测装配兼容）。
    @Optional()
    private readonly actionRunner?: PersonalAutomationActionRunnerService | null,
  ) {}

  // ── 读面 ──────────────────────────────────────────────────────────────

  /** 当前用户的规则列表（createdAt 倒序；不接受他人标识）。 */
  async list(user: AuthUser): Promise<PersonalAutomationListDto> {
    const rows = await this.automations.find({
      where: { ownerUserId: String(user.id) },
      order: { createdAt: "DESC", id: "DESC" },
    });
    return { items: rows.map((row) => this.toView(row)) };
  }

  /** 规则详情；不存在 / 非本人一律 404。 */
  async get(user: AuthUser, id: string): Promise<PersonalAutomationViewDto> {
    const row = await this.loadOwned(String(user.id), id);
    return this.toView(row);
  }

  /** 当前用户所有规则的运行记录分页（createdAt 倒序，可按 status 过滤）。 */
  async listRuns(
    user: AuthUser,
    query: ListPersonalAutomationRunsQueryDto,
  ): Promise<PersonalAutomationRunListDto> {
    const ownerUserId = String(user.id);
    return this.pageRuns({ ownerUserId }, query);
  }

  /** 本人某条规则的运行记录分页；非本人 / 不存在规则 404。 */
  async listRunsForAutomation(
    user: AuthUser,
    id: string,
    query: ListPersonalAutomationRunsQueryDto,
  ): Promise<PersonalAutomationRunListDto> {
    const ownerUserId = String(user.id);
    const row = await this.loadOwned(ownerUserId, id);
    return this.pageRuns({ automationId: row.id, ownerUserId }, query);
  }

  // ── 写面 ──────────────────────────────────────────────────────────────

  /** 新建规则（默认 enabled=true；每用户最多 50 条）。 */
  async create(
    user: AuthUser,
    dto: CreatePersonalAutomationDto,
  ): Promise<PersonalAutomationViewDto> {
    const ownerUserId = String(user.id);
    const name = this.requireName(dto.name);
    const triggerType = this.assertTriggerType(dto.triggerType);
    const triggerConfig = this.normalizeTriggerConfig(
      dto.triggerConfig,
      triggerType,
    );
    const actionType = this.assertActionType(dto.actionType);
    const actionConfig = this.normalizeActionConfig(
      dto.actionConfig,
      actionType,
    );

    const count = await this.automations.count({ where: { ownerUserId } });
    if (count >= MAX_AUTOMATIONS_PER_USER) {
      throw new PersonalAutomationsError("PERSONAL_AUTOMATION_LIMIT_EXCEEDED", {
        limit: MAX_AUTOMATIONS_PER_USER,
      });
    }

    const now = new Date();
    const row: PersonalAutomation = {
      id: randomUUID(),
      name,
      description: this.normalizeText(dto.description),
      ownerUserId,
      triggerType,
      triggerConfig,
      actionType,
      actionConfig,
      webhookTokenHash: null,
      webhookTokenPrefix: null,
      employeeSessionId: null,
      enabled: true,
      lastRunAt: null,
      runCount: 0,
      createdAt: now,
      updatedAt: now,
    };
    await this.automations.insert(row);
    await this.writeAudit(user, "personal_automation.create", row.id, {
      name: row.name,
      triggerType: row.triggerType,
      actionType: row.actionType,
    });
    return this.toView(row);
  }

  /** 更新规则字段；缺省字段保留旧值，生效类型 / 配置重新校验。 */
  async update(
    user: AuthUser,
    id: string,
    dto: UpdatePersonalAutomationDto,
  ): Promise<PersonalAutomationViewDto> {
    const ownerUserId = String(user.id);
    const row = await this.loadOwned(ownerUserId, id);
    const sessionBound = Boolean(row.employeeSessionId);

    const patch: Partial<PersonalAutomation> = {};
    if (dto.name !== undefined) patch.name = this.requireName(dto.name);
    if (dto.description !== undefined) {
      patch.description = this.normalizeText(dto.description);
    }

    const effectiveTriggerType =
      dto.triggerType !== undefined
        ? this.assertTriggerType(dto.triggerType)
        : row.triggerType;
    // 员工会话定时只能保持 schedule 触发器：CHECK 约束与回流语义都依赖这一点。
    if (sessionBound && effectiveTriggerType !== "schedule") {
      throw new PersonalAutomationsError("PERSONAL_AUTOMATION_INVALID_TRIGGER");
    }
    if (dto.triggerType !== undefined) patch.triggerType = effectiveTriggerType;
    if (dto.triggerType !== undefined || dto.triggerConfig !== undefined) {
      const rawConfig =
        dto.triggerConfig !== undefined ? dto.triggerConfig : row.triggerConfig;
      const normalized = this.normalizeTriggerConfig(
        rawConfig,
        effectiveTriggerType,
      );
      // 更新端点不认识 prompt / 快照字段：会话绑定规则必须原样保留，否则
      // 一次 cron 调整就会把到期要送回的 prompt 抹掉。
      patch.triggerConfig = sessionBound
        ? {
            ...normalized,
            ...(row.triggerConfig?.prompt !== undefined
              ? { prompt: row.triggerConfig.prompt }
              : {}),
            ...(row.triggerConfig?.employeeScheduleSnapshot !== undefined
              ? {
                  employeeScheduleSnapshot:
                    row.triggerConfig.employeeScheduleSnapshot,
                }
              : {}),
          }
        : normalized;
    }

    const effectiveActionType =
      dto.actionType !== undefined
        ? this.assertActionType(dto.actionType)
        : row.actionType;
    if (dto.actionType !== undefined) patch.actionType = effectiveActionType;
    if (dto.actionType !== undefined || dto.actionConfig !== undefined) {
      const rawConfig =
        dto.actionConfig !== undefined ? dto.actionConfig : row.actionConfig;
      patch.actionConfig = this.normalizeActionConfig(
        rawConfig,
        effectiveActionType,
      );
    }

    const now = new Date();
    patch.updatedAt = now;
    await this.automations.update({ id: row.id, ownerUserId }, patch);
    const updated = { ...row, ...patch } as PersonalAutomation;
    await this.writeAudit(user, "personal_automation.update", row.id, {
      name: updated.name,
      triggerType: updated.triggerType,
      actionType: updated.actionType,
    });
    return this.toView(updated);
  }

  /**
   * 启停规则。
   *
   * 条件写：WHERE 带 `enabled = 读到的旧值` 做乐观条件；并发已被他人改走
   * （affected=0）抛 409 `PERSONAL_AUTOMATION_INVALID_STATE`。
   */
  async toggle(
    user: AuthUser,
    id: string,
    dto: TogglePersonalAutomationDto,
  ): Promise<PersonalAutomationViewDto> {
    const ownerUserId = String(user.id);
    const row = await this.loadOwned(ownerUserId, id);
    const now = new Date();
    const result = await this.automations.update(
      { id: row.id, ownerUserId, enabled: row.enabled },
      { enabled: dto.enabled, updatedAt: now },
    );
    if (
      result &&
      typeof result.affected === "number" &&
      result.affected === 0
    ) {
      throw new PersonalAutomationsError("PERSONAL_AUTOMATION_INVALID_STATE");
    }
    const updated: PersonalAutomation = {
      ...row,
      enabled: dto.enabled,
      updatedAt: now,
    };
    await this.writeAudit(user, "personal_automation.toggle", row.id, {
      enabled: dto.enabled,
    });
    return this.toView(updated);
  }

  /** 删除规则及其全部运行记录（事务内先删 runs 再删规则）；非本人 404。 */
  async remove(user: AuthUser, id: string): Promise<void> {
    const ownerUserId = String(user.id);
    const row = await this.loadOwned(ownerUserId, id);
    await this.deleteWithRuns(row.id, ownerUserId);
    await this.writeAudit(user, "personal_automation.delete", row.id, {
      name: row.name,
    });
  }

  /** 手动执行一次规则；返回本次运行记录（动作失败也落 failed 行并返回）。 */
  async run(user: AuthUser, id: string): Promise<PersonalAutomationRunViewDto> {
    const ownerUserId = String(user.id);
    const row = await this.loadOwned(ownerUserId, id);
    const run = await this.executeAutomation(row, { source: "manual" }, user);
    return this.toRunView(run);
  }

  /**
   * 事件分发入口（供领域事件监听与新 cron 调度服务调用）。
   *
   * 查该 owner 的 enabled 且 triggerType 匹配的规则，逐条执行动作并写 run；
   * 单条动作失败记 `failed` run、不向外抛。未知 triggerType 返回
   * `{ matched: 0, runs: [] }`。
   *
   * 规则级冷却：按 `(ownerUserId, rule.id)` 合并窗口内的重复触发（只合并同 key
   * 的突发，不改变 `source` / `executionId` / `approvalKey` 等事件溯源字段）。
   * `cooldownStore` 在场时走跨副本 Redis 原子窗（单 Lua `SET ... PX ... NX`，
   * Redis 不可用 / Lua 失败 fail-open 放行不阻断主链）；`cooldownStore` 缺席时
   * 降级为进程内内存 Map（仅兼容旧单测，多副本不共享）。手动 `run()` 不受影响。
   */
  async dispatchEvent(
    ownerUserId: string,
    triggerType: string,
    payload: Record<string, unknown>,
  ): Promise<PersonalAutomationDispatchResultDto> {
    const trigger = (triggerType ?? "").trim();
    if (
      !(PERSONAL_AUTOMATION_TRIGGER_TYPES as readonly string[]).includes(
        trigger,
      )
    ) {
      return { matched: 0, runs: [] };
    }
    // webhook 规则只能经 triggerWebhook 的规则级令牌入口触发，事件总线不得绕过鉴权。
    if (trigger === "webhook") {
      return { matched: 0, runs: [] };
    }
    const eventPayload =
      payload && typeof payload === "object" && !Array.isArray(payload)
        ? { ...payload }
        : {};

    const rules = (
      await this.automations.find({
        where: {
          ownerUserId,
          enabled: true,
          triggerType: trigger as PersonalAutomationTriggerType,
        },
        order: { createdAt: "ASC", id: "ASC" },
      })
    ).filter((rule) => this.matchesTriggerConfig(rule, eventPayload));

    const runs: PersonalAutomationRunViewDto[] = [];
    let skippedByCooldown = 0;
    let skippedByLoopGuard = 0;
    const loopGuardConfig: LoopGuardConfig | null =
      this.loopGuard && rules.length > 0
        ? await this.loopGuard.getConfig()
        : null;
    const now = this.cooldownNow();
    for (const rule of rules) {
      // W17-3：个人自动化回环防护 —— pair = owner + rule + trigger。
      // 必须在既有冷却判断之前计数：被冷却窗合并的重复触发也是同一对的重复回合。
      const gate = await this.evaluateDispatchGate(
        rule,
        trigger,
        loopGuardConfig,
        now,
      );
      if (gate === "loop_guard") {
        skippedByLoopGuard += 1;
        continue;
      }
      if (gate === "cooldown") {
        skippedByCooldown += 1;
        continue;
      }
      try {
        const run = await this.executeAutomation(rule, eventPayload, null);
        runs.push(this.toRunView(run));
      } catch (err: unknown) {
        // 单条执行的基础设施错误不阻断其他规则；动作失败已在 performAction 内记 failed。
        this.logger.warn(
          "dispatch personal automation " + rule.id + " failed: " + String(err),
        );
      }
    }
    if (skippedByCooldown > 0 || skippedByLoopGuard > 0) {
      return {
        matched: rules.length,
        runs,
        skippedByCooldown,
        ...(skippedByLoopGuard > 0 ? { skippedByLoopGuard } : {}),
      };
    }
    return { matched: rules.length, runs };
  }

  /**
   * Wave 42 Slice AUTO-1：轮换入站 Webhook 令牌（仅规则所有者）。
   *
   * 生成 32 字节随机令牌（`paw_` + base64url），库内只存 sha256 十六进制哈希与
   * 前 12 字符展示前缀；明文只在本次响应返回一次。旧令牌立即失效。
   */
  async rotateWebhookToken(
    user: AuthUser,
    id: string,
  ): Promise<RotatePersonalAutomationWebhookTokenResultDto> {
    const ownerUserId = String(user.id);
    const row = await this.loadOwned(ownerUserId, id);
    const generated = generatePersonalAutomationWebhookToken();
    const now = new Date();
    await this.automations.update(
      { id: row.id, ownerUserId },
      {
        webhookTokenHash: generated.hash,
        webhookTokenPrefix: generated.prefix,
        updatedAt: now,
      },
    );
    const updated: PersonalAutomation = {
      ...row,
      webhookTokenHash: generated.hash,
      webhookTokenPrefix: generated.prefix,
      updatedAt: now,
    };
    await this.writeAudit(
      user,
      "personal_automation.webhook_token.rotate",
      row.id,
      {
        webhookTokenPrefix: generated.prefix,
      },
    );
    return {
      automation: this.toView(updated),
      webhookToken: generated.token,
      webhookTokenPrefix: generated.prefix,
      webhookPath: `/api/personal-automations/webhooks/${row.id}`,
    };
  }

  /**
   * Wave 42 Slice AUTO-1：入站 Webhook 触发单条规则（公开机器面）。
   *
   * fail-closed 鉴权：规则不存在 / 非 `webhook` 触发 / 已停用 / 未生成令牌 /
   * 令牌不匹配一律抛同一个 401（不泄露存在性）；令牌比对使用
   * `crypto.timingSafeEqual`。触发同样经过规则级回环防护与冷却窗（与
   * `dispatchEvent` 同一门禁），执行结果按 dispatch 信封返回。
   */
  async triggerWebhook(
    automationId: string,
    token: string,
    rawPayload: unknown,
  ): Promise<PersonalAutomationDispatchResultDto> {
    const row = await this.automations.findOne({
      where: { id: automationId },
    });
    const normalizedToken = typeof token === "string" ? token.trim() : "";
    if (
      !row ||
      row.triggerType !== "webhook" ||
      !row.enabled ||
      !row.webhookTokenHash ||
      !normalizedToken ||
      !verifyPersonalAutomationWebhookToken(
        normalizedToken,
        row.webhookTokenHash,
      )
    ) {
      throw new PersonalAutomationWebhookError(
        "PERSONAL_AUTOMATION_WEBHOOK_UNAUTHORIZED",
      );
    }

    const base =
      rawPayload && typeof rawPayload === "object" && !Array.isArray(rawPayload)
        ? { ...(rawPayload as Record<string, unknown>) }
        : Array.isArray(rawPayload)
          ? { items: rawPayload }
          : rawPayload === null || rawPayload === undefined
            ? {}
            : { value: rawPayload };
    const eventPayload: Record<string, unknown> = {
      ...base,
      source: "webhook",
      receivedAt: new Date().toISOString(),
    };

    const loopGuardConfig: LoopGuardConfig | null = this.loopGuard
      ? await this.loopGuard.getConfig()
      : null;
    const gate = await this.evaluateDispatchGate(
      row,
      "webhook",
      loopGuardConfig,
      this.cooldownNow(),
    );
    if (gate === "loop_guard") {
      return { matched: 1, runs: [], skippedByLoopGuard: 1 };
    }
    if (gate === "cooldown") {
      return { matched: 1, runs: [], skippedByCooldown: 1 };
    }
    const run = await this.executeAutomation(row, eventPayload, null);
    return { matched: 1, runs: [this.toRunView(run)] };
  }

  /**
   * 规则级触发门禁（回环防护 → 冷却窗）：`dispatchEvent` 与 `triggerWebhook`
   * 共用，保证两条入口语义一致。
   *
   * 回环防护基础设施故障 fail-open；`cooldownStore` 在场走跨副本 Redis 原子窗，
   * 缺席时降级为进程内内存 Map（仅兼容旧单测，多副本不共享）。
   */
  private async evaluateDispatchGate(
    rule: PersonalAutomation,
    trigger: string,
    loopGuardConfig: LoopGuardConfig | null,
    now: number,
  ): Promise<"ok" | "cooldown" | "loop_guard"> {
    if (this.loopGuard && loopGuardConfig) {
      const pair = loopGuardAutomationPair(rule.ownerUserId, rule.id, trigger);
      try {
        const verdict = await this.loopGuard.checkAndHit({
          sender: pair.sender,
          receiver: pair.receiver,
          scope: "automation",
          windowMs: loopGuardConfig.windowMs,
          maxTurns: loopGuardConfig.maxTurns,
          cooldownMs: loopGuardConfig.cooldownMs,
        });
        if (!verdict.allowed) return "loop_guard";
      } catch (err: unknown) {
        // 回环防护基础设施故障 fail-open：不阻断正常事件分发。
        this.logger.warn("loop guard check failed (fail-open): " + String(err));
      }
    }
    const cooldownMs = this.resolveCooldownMs(rule);
    if (this.cooldownStore) {
      const acquired = await this.cooldownStore.tryAcquire(
        rule.ownerUserId,
        rule.id,
        cooldownMs,
      );
      return acquired ? "ok" : "cooldown";
    }
    // 仅 cooldownStore 缺席时的降级路径（旧单测兼容，多副本不共享）。
    const key = this.cooldownKey(rule.ownerUserId, rule.id);
    const previous = this.cooldownUntilByRule.get(key);
    if (previous !== undefined && cooldownMs > 0 && now < previous) {
      return "cooldown";
    }
    if (cooldownMs > 0) {
      this.touchCooldown(key, now + cooldownMs);
    } else {
      this.cooldownUntilByRule.delete(key);
    }
    return "ok";
  }

  /** 冷却窗口：规则配置优先（0–300000ms），否则按 triggerType 默认值。 */
  private resolveCooldownMs(rule: PersonalAutomation): number {
    const configured = (rule.triggerConfig ?? {}).cooldownMs;
    if (
      typeof configured === "number" &&
      Number.isInteger(configured) &&
      configured >= 0 &&
      configured <= PERSONAL_AUTOMATION_COOLDOWN_MAX_MS
    ) {
      return configured;
    }
    return PERSONAL_AUTOMATION_DEFAULT_COOLDOWN_MS[rule.triggerType] ?? 0;
  }

  private cooldownKey(ownerUserId: string, ruleId: string): string {
    return `${ownerUserId}\u0000${ruleId}`;
  }

  /** 有界 Map：超过上限时淘汰最旧插入的键（Map 迭代顺序即插入顺序）。 */
  private touchCooldown(key: string, until: number): void {
    if (this.cooldownUntilByRule.has(key)) {
      this.cooldownUntilByRule.delete(key);
    } else if (
      this.cooldownUntilByRule.size >= PERSONAL_AUTOMATION_COOLDOWN_MAP_MAX
    ) {
      const oldest = this.cooldownUntilByRule.keys().next().value;
      if (oldest !== undefined) this.cooldownUntilByRule.delete(oldest);
    }
    this.cooldownUntilByRule.set(key, until);
  }

  // ── 执行 ──────────────────────────────────────────────────────────────

  /**
   * 触发配置过滤（只收窄、不放宽）：
   *  - `task_failed`：`triggerConfig.taskId` 给出时只匹配同 taskId；
   *  - `approval_pending`：`triggerConfig.projectId` 给出时只匹配同 projectId（当前事件无 projectId 则不命中）；
   *  - `mention`：`triggerConfig.keyword` 给出时只匹配 payload.keyword 包含该词；
   *  - `schedule` / `manual` 不参与事件分发。
   * 配置为空时按 triggerType 全匹配（与既有多测一致）。
   */
  private matchesTriggerConfig(
    rule: PersonalAutomation,
    payload: Record<string, unknown>,
  ): boolean {
    const cfg = (rule.triggerConfig ?? {}) as Record<string, unknown>;
    const scalar = (v: unknown): string | null =>
      typeof v === "string" && v.trim() ? v.trim() : null;
    if (rule.triggerType === "task_failed") {
      const wanted = scalar(cfg.taskId);
      return !wanted || scalar(payload.taskId) === wanted;
    }
    if (rule.triggerType === "approval_pending") {
      const wanted = scalar(cfg.projectId);
      return !wanted || scalar(payload.projectId) === wanted;
    }
    if (rule.triggerType === "mention") {
      const wanted = scalar(cfg.keyword);
      const actual = scalar(payload.keyword);
      return !wanted || (actual !== null && actual.includes(wanted));
    }
    return true;
  }

  private async executeAutomation(
    automation: PersonalAutomation,
    payload: Record<string, unknown>,
    actor: AuditActor | null,
  ): Promise<PersonalAutomationRun> {
    const startedAt = new Date();
    const outcome = await this.performAction(automation, payload);
    const finishedAt = new Date();
    const run: PersonalAutomationRun = {
      id: randomUUID(),
      automationId: automation.id,
      ownerUserId: automation.ownerUserId,
      triggerType: automation.triggerType,
      actionType: automation.actionType,
      status: outcome.status,
      detail: outcome.detail ? outcome.detail.slice(0, RUN_DETAIL_MAX) : null,
      payload,
      sessionId: outcome.sessionId ?? null,
      startedAt,
      finishedAt,
      createdAt: finishedAt,
    };
    await this.runs.insert(run);
    await this.automations.update(
      { id: automation.id, ownerUserId: automation.ownerUserId },
      {
        lastRunAt: finishedAt,
        runCount: () => '"runCount" + 1',
        updatedAt: finishedAt,
      },
    );
    await this.writeAudit(
      actor ?? this.ownerActor(automation.ownerUserId),
      "personal_automation.run",
      automation.id,
      {
        status: run.status,
        triggerType: automation.triggerType,
        actionType: automation.actionType,
        source: payload?.source ?? null,
      },
    );
    return run;
  }

  private async performAction(
    automation: PersonalAutomation,
    payload: Record<string, unknown>,
  ): Promise<{
    status: PersonalAutomationRunStatus;
    detail: string | null;
    sessionId?: string | null;
  }> {
    if (automation.actionType === "record") {
      return { status: "ok", detail: "recorded" };
    }

    if (
      automation.actionType === "run_employee" ||
      automation.actionType === "run_task"
    ) {
      if (!this.actionRunner) {
        return { status: "failed", detail: "action runner unavailable" };
      }
      try {
        const outcome = await this.actionRunner.execute(automation, payload);
        return {
          status: outcome.status,
          detail: outcome.detail,
          sessionId: outcome.sessionId ?? null,
        };
      } catch (err: unknown) {
        const reason = err instanceof Error ? err.message : String(err);
        this.logger.warn(
          `personal automation ${automation.id} ${automation.actionType} failed: ${reason}`,
        );
        return {
          status: "failed",
          detail: `${automation.actionType} failed: ${reason}`.slice(
            0,
            RUN_DETAIL_MAX,
          ),
          sessionId: null,
        };
      }
    }

    if (!this.notifications) {
      return { status: "failed", detail: "notification service unavailable" };
    }
    const userId = Number(automation.ownerUserId);
    if (!Number.isFinite(userId)) {
      return { status: "failed", detail: "invalid owner user id" };
    }
    const config = automation.actionConfig ?? {};
    const title =
      typeof config.title === "string" && config.title.trim()
        ? config.title.trim()
        : automation.name;
    const body = typeof config.body === "string" ? config.body.trim() : "";
    // W15-4：title/body 与事件 payload 可能夹带 apiKey / Bearer / 连接串用户信息，
    // 先按通知面唯一规则脱敏（本文件不定义规则），再落站内通知；命中时写一条
    // 只含路径与计数的 append-only 审计（审计失败 fail-open，不影响 notify 语义）。
    const sanitized = sanitizePersonalAutomationNotify({
      title,
      body,
      event: payload,
    });
    if (sanitized.redactedFields.length > 0) {
      await this.recordNotifyRedactionAudit(
        automation,
        sanitized.redactedFields,
        sanitized.matchCount,
      );
    }
    try {
      await this.notifications.create({
        userId,
        kind: "personal_automation.notify",
        payload: {
          automationId: automation.id,
          automationName: automation.name,
          triggerType: automation.triggerType,
          // W15-4：只向 owner 本人投递（userId 即 owner），payload 显式标记受众，
          // 不改通知表结构（audience 只是载荷内的说明性字段）。
          audience: "owner",
          title: sanitized.title,
          body: sanitized.body,
          event: sanitized.event,
        },
        summary: sanitized.title.slice(0, NOTIFY_TITLE_MAX),
      });
      return { status: "ok", detail: "notified" };
    } catch (err: unknown) {
      const reason = err instanceof Error ? err.message : String(err);
      this.logger.warn(
        "personal automation " + automation.id + " notify failed: " + reason,
      );
      return {
        status: "failed",
        detail: ("notify failed: " + reason).slice(0, RUN_DETAIL_MAX),
      };
    }
  }

  /**
   * W15-4：notify 载荷实际发生脱敏时的审计（append-only）。
   *
   * 只写白名单元数据：`automationId` / `triggerType` / `redactedFields` /
   * `matchCount`——**不含原文**。`@Optional() AuditService` 缺席或写入失败时
   * 只 warn（fail-open），既不影响通知投递，也不改变 run 的成功 / 失败语义。
   */
  private async recordNotifyRedactionAudit(
    automation: PersonalAutomation,
    redactedFields: string[],
    matchCount: number,
  ): Promise<void> {
    if (!this.audit) {
      this.logger.warn(
        "personal automation " +
          automation.id +
          " payload redacted but audit service unavailable (fail-open)",
      );
      return;
    }
    try {
      await this.audit.log({
        action: "personal_automation.payload_redacted",
        resource: "personal_automation",
        resourceId: automation.id,
        detail: {
          automationId: automation.id,
          triggerType: automation.triggerType,
          redactedFields,
          matchCount,
        },
      });
    } catch (err: unknown) {
      const reason = err instanceof Error ? err.message : String(err);
      this.logger.warn(
        "personal automation " +
          automation.id +
          " payload_redacted audit failed (fail-open): " +
          reason,
      );
    }
  }

  // ── 内部 ──────────────────────────────────────────────────────────────

  private async loadOwned(
    ownerUserId: string,
    id: string,
  ): Promise<PersonalAutomation> {
    const row = await this.automations.findOne({
      where: { id, ownerUserId },
    });
    if (!row) {
      throw new PersonalAutomationsError("PERSONAL_AUTOMATION_NOT_FOUND");
    }
    return row;
  }

  private async pageRuns(
    where: FindOptionsWhere<PersonalAutomationRun>,
    query: ListPersonalAutomationRunsQueryDto,
  ): Promise<PersonalAutomationRunListDto> {
    const page = clampPage(query.page);
    const pageSize = clampPageSize(query.pageSize);
    const filters: FindOptionsWhere<PersonalAutomationRun> = { ...where };
    if (query.status) filters.status = query.status;

    const [rows, total] = await this.runs.findAndCount({
      where: filters,
      order: { createdAt: "DESC", id: "DESC" },
      skip: (page - 1) * pageSize,
      take: pageSize,
    });
    return {
      items: rows.map((row) => this.toRunView(row)),
      total,
      page,
      pageSize,
      totalPages: Math.ceil(total / pageSize),
    };
  }

  private async deleteWithRuns(
    automationId: string,
    ownerUserId: string,
  ): Promise<void> {
    const manager = this.automations.manager;
    if (manager && typeof manager.transaction === "function") {
      await manager.transaction(async (em) => {
        await em.delete(PersonalAutomationRun, {
          automationId,
          ownerUserId,
        });
        await em.delete(PersonalAutomation, { id: automationId, ownerUserId });
      });
      return;
    }
    // 极简内存替身无 manager.transaction 时退回顺序删除（真 PG 走上面事务分支）。
    await this.runs.delete({ automationId, ownerUserId });
    await this.automations.delete({ id: automationId, ownerUserId });
  }

  private assertTriggerType(raw: string): PersonalAutomationTriggerType {
    const value = (raw ?? "").trim();
    if (
      !(PERSONAL_AUTOMATION_TRIGGER_TYPES as readonly string[]).includes(value)
    ) {
      throw new PersonalAutomationsError("PERSONAL_AUTOMATION_INVALID_TRIGGER");
    }
    return value as PersonalAutomationTriggerType;
  }

  private assertActionType(raw: string): PersonalAutomationActionType {
    const value = (raw ?? "").trim();
    if (
      !(PERSONAL_AUTOMATION_ACTION_TYPES as readonly string[]).includes(value)
    ) {
      throw new PersonalAutomationsError("PERSONAL_AUTOMATION_INVALID_ACTION");
    }
    return value as PersonalAutomationActionType;
  }

  private normalizeTriggerConfig(
    raw: unknown,
    triggerType: PersonalAutomationTriggerType,
  ): PersonalAutomationTriggerConfig {
    if (raw === null || raw === undefined) {
      if (triggerType === "schedule") {
        throw new PersonalAutomationsError(
          "PERSONAL_AUTOMATION_INVALID_TRIGGER",
        );
      }
      return {};
    }
    if (typeof raw !== "object" || Array.isArray(raw)) {
      throw new PersonalAutomationsError("PERSONAL_AUTOMATION_INVALID_TRIGGER");
    }
    const source = raw as Record<string, unknown>;
    const config: PersonalAutomationTriggerConfig = {};
    const fields = ["taskId", "projectId", "cron", "keyword"] as const;
    for (const field of fields) {
      const value = source[field];
      if (value === undefined || value === null) continue;
      if (typeof value !== "string") {
        throw new PersonalAutomationsError(
          "PERSONAL_AUTOMATION_INVALID_TRIGGER",
        );
      }
      const trimmed = value.trim();
      if (!trimmed) continue;
      if (trimmed.length > TRIGGER_FIELD_MAX) {
        throw new PersonalAutomationsError(
          "PERSONAL_AUTOMATION_INVALID_TRIGGER",
        );
      }
      config[field] = trimmed;
    }

    if (source.cooldownMs !== undefined && source.cooldownMs !== null) {
      const value = source.cooldownMs;
      if (
        typeof value !== "number" ||
        !Number.isInteger(value) ||
        value < 0 ||
        value > PERSONAL_AUTOMATION_COOLDOWN_MAX_MS
      ) {
        throw new PersonalAutomationsError(
          "PERSONAL_AUTOMATION_INVALID_TRIGGER",
        );
      }
      config.cooldownMs = value;
    }

    if (triggerType === "schedule") {
      if (!isValidCron5Field(config.cron)) {
        throw new PersonalAutomationsError(
          "PERSONAL_AUTOMATION_SCHEDULE_INVALID_CRON",
        );
      }
    }
    return config;
  }

  private normalizeActionConfig(
    raw: unknown,
    actionType: PersonalAutomationActionType,
  ): PersonalAutomationActionConfig {
    if (raw === null || raw === undefined) {
      if (actionType === "run_employee" || actionType === "run_task") {
        throw new PersonalAutomationsError(
          "PERSONAL_AUTOMATION_INVALID_ACTION",
        );
      }
      return {};
    }
    if (typeof raw !== "object" || Array.isArray(raw)) {
      throw new PersonalAutomationsError("PERSONAL_AUTOMATION_INVALID_ACTION");
    }
    if (actionType === "record") return {};

    const source = raw as Record<string, unknown>;
    const config: PersonalAutomationActionConfig = {};

    if (actionType === "run_employee") {
      const employeeId = this.optionalActionString(source.employeeId, 64);
      if (!employeeId) {
        throw new PersonalAutomationsError(
          "PERSONAL_AUTOMATION_INVALID_ACTION",
        );
      }
      const promptTemplate = this.optionalActionString(
        source.promptTemplate,
        PERSONAL_AUTOMATION_PROMPT_TEMPLATE_MAX,
      );
      if (!promptTemplate) {
        throw new PersonalAutomationsError(
          "PERSONAL_AUTOMATION_INVALID_ACTION",
        );
      }
      config.employeeId = employeeId;
      config.promptTemplate = promptTemplate;
      if (source.notifySummary !== undefined && source.notifySummary !== null) {
        if (typeof source.notifySummary !== "boolean") {
          throw new PersonalAutomationsError(
            "PERSONAL_AUTOMATION_INVALID_ACTION",
          );
        }
        config.notifySummary = source.notifySummary;
      }
      return config;
    }

    if (actionType === "run_task") {
      const taskId = this.optionalActionString(source.taskId, 64);
      if (!taskId) {
        throw new PersonalAutomationsError(
          "PERSONAL_AUTOMATION_INVALID_ACTION",
        );
      }
      config.taskId = taskId;
      return config;
    }

    const title = this.optionalActionString(source.title, NOTIFY_TITLE_MAX);
    if (title) config.title = title;
    const body = this.optionalActionString(source.body, NOTIFY_BODY_MAX);
    if (body) config.body = body;
    return config;
  }

  private optionalActionString(value: unknown, max: number): string | null {
    if (value === undefined || value === null) return null;
    if (typeof value !== "string") {
      throw new PersonalAutomationsError("PERSONAL_AUTOMATION_INVALID_ACTION");
    }
    const trimmed = value.trim();
    if (!trimmed) return null;
    if (trimmed.length > max) {
      throw new PersonalAutomationsError("PERSONAL_AUTOMATION_INVALID_ACTION");
    }
    return trimmed;
  }

  private requireName(raw: string): string {
    const name = (raw ?? "").trim();
    if (!name || name.length > 160) {
      throw new AppError("INVALID_VALUE_FORMAT");
    }
    return name;
  }

  private normalizeText(raw: string | null | undefined): string | null {
    if (raw === null || raw === undefined) return null;
    const text = raw.trim();
    return text ? text : null;
  }

  private ownerActor(ownerUserId: string): AuditActor | null {
    const id = Number(ownerUserId);
    return Number.isFinite(id) ? { id } : null;
  }

  private async writeAudit(
    actor: AuditActor | null,
    action: string,
    resourceId: string,
    detail: Record<string, unknown>,
  ): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log({
        action,
        resource: "personal_automation",
        resourceId,
        userId: actor?.id,
        username: actor?.username,
        detail,
      });
    } catch (err: unknown) {
      this.logger.warn(
        "audit " + action + " failed (fail-open): " + String(err),
      );
    }
  }

  private toView(row: PersonalAutomation): PersonalAutomationViewDto {
    return {
      id: row.id,
      name: row.name,
      description: row.description ?? null,
      ownerUserId: row.ownerUserId,
      triggerType: row.triggerType,
      triggerConfig: row.triggerConfig ?? {},
      actionType: row.actionType,
      actionConfig: row.actionConfig ?? {},
      enabled: row.enabled,
      lastRunAt: row.lastRunAt ?? null,
      runCount: row.runCount,
      webhookTokenPrefix: row.webhookTokenPrefix ?? null,
      hasWebhookToken: Boolean(row.webhookTokenHash),
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  private toRunView(row: PersonalAutomationRun): PersonalAutomationRunViewDto {
    return {
      id: row.id,
      automationId: row.automationId,
      ownerUserId: row.ownerUserId,
      triggerType: row.triggerType,
      actionType: row.actionType,
      status: row.status,
      detail: row.detail ?? null,
      payload: row.payload ?? {},
      sessionId: row.sessionId ?? null,
      startedAt: row.startedAt,
      finishedAt: row.finishedAt,
      createdAt: row.createdAt,
    };
  }
}
