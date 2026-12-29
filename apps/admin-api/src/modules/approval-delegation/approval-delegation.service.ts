import { Injectable, Logger, Optional } from "@nestjs/common";
import { Cron } from "@nestjs/schedule";
import { InjectRepository } from "@nestjs/typeorm";
import { In, LessThan, LessThanOrEqual, MoreThan, Repository } from "typeorm";

import { guardedCron } from "../../common/utils/cron-guard.util";
import { LeaderGateService } from "../../common/leader-gate/leader-gate.service";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { AuditService } from "../audit/audit.service";
import type { NotificationSeverity } from "../notification-prefs/entities/notification-deferred-item.entity";
import { ProjectMember } from "../project/entities/project-member.entity";
import { UserNotificationService } from "../user-notification/user-notification.service";
import { User, UserRole } from "../users/entities/user.entity";
import { ApprovalDelegationError } from "./approval-delegation.errors";
import {
  assertNoDelegationAuthorityDowngrade,
  assertNoDelegationCycle,
  isDelegationEffectiveAt,
  type DelegationAuthoritySnapshot,
  type DelegationProjectRole,
} from "./reporting-line-guard.util";
import {
  ApprovalDelegation,
  type ApprovalDelegationSource,
  type ApprovalDelegationStatus,
} from "./entities/approval-delegation.entity";
import type {
  CreateApprovalDelegationDto,
  EffectiveApprovalDelegationQueryDto,
  UpdateApprovalDelegationDto,
} from "./dto/approval-delegation.dto";
import type {
  ApprovalDelegationMineDto,
  ApprovalDelegationViewDto,
  EffectiveApprovalDelegationDto,
  NotifyApprovalDelegationResultDto,
} from "./dto/approval-delegation-view.dto";

/** 审提醒扫描周期：每 10 分钟（6 段 cron，含秒位）。 */
const REMINDER_CRON = "0 */10 * * * *";

/**
 * 同一委托的自动提醒最小间隔。
 *
 * 扫描每 10 分钟一拍，若每拍都发等于每 10 分钟轰炸一次受托人；这里用
 * `lastNotifiedAt` 做节流锚点，6 小时内只自动提醒一次。手动 notify 端点
 * 不受该节流约束（用户显式点击）。
 */
const REMINDER_COOLDOWN_MS = 6 * 60 * 60 * 1000;

/** 单轮扫描拾取上限（防委托堆积时一拍打爆内存 / 通知渠道）。 */
const REMINDER_SCAN_LIMIT = 200;

/** 站内通知 kind（前端收件箱按它归类）。 */
export const APPROVAL_DELEGATION_NOTIFICATION_KIND =
  "approval_delegation.reminder";

/** 通知未送达原因（结构化，不进用户可见文案）。 */
export type DelegationNotifyFailureReason =
  "notifier_unavailable" | "delegate_user_invalid" | "notify_failed";

interface DeliveryOutcome {
  delivered: boolean;
  reason: DelegationNotifyFailureReason | null;
}

/** 单轮提醒扫描结果（供排障 / 单测断言）。 */
export interface ApprovalDelegationReminderResult {
  scanned: number;
  notified: number;
  skipped: number;
  failed: number;
}

/** 内部跨模块消费的生效委托记录（审批中心鉴权 / 催办收件人解析共用）。 */
export interface EffectiveDelegationRecord {
  id: string;
  delegatorUserId: string;
  delegatorUsername: string | null;
  delegatorRole: UserRole | null;
  delegateUserId: string;
  delegateUsername: string | null;
  sourceScope: ApprovalDelegationSource;
  startsAt: Date;
  endsAt: Date;
  reason: string | null;
  enabled: boolean;
}

/** 来源的中文标签（仅用于通知正文，前端另有 i18n 词条）。 */
const SOURCE_LABELS: Record<ApprovalDelegationSource, string> = {
  all: "全部审批",
  agent_approval: "Agent 审批",
  employee_grant_request: "员工授权申请",
  employee_decision: "员工裁决请示",
};

/**
 * 审批外出委托服务（W6-1）。
 *
 * ## 归属与权限
 *
 *  - 读 `mine` 只认 JWT 当前用户；
 *  - `effective` 仅本人或 ADMIN 可查（越权 403，因为查询目标由参数显式给出，
 *    这里不是「隐藏他人数据」而是拒绝越权查看）；
 *  - 改 / 删 / 手动提醒：委托人本人或 ADMIN，越权与其他缺失一律 **404**
 *    （不暴露存在性）。
 *
 * ## 时间窗
 *
 * 空窗（`endsAt <= startsAt`）在 DTO 与库级 CHECK 双保险之外，服务层再校验一次
 * （内部直调 / 未来别的入口都走同一判定），返回 `WINDOW_INVALID`。
 *
 * 重叠判定：同一委托人、均启用、时间窗相交，且来源相同或任一方为 `all`
 * （`all` 覆盖所有来源，与具体来源重叠也是真冲突）→ 409 `OVERLAP`。
 * 首尾相接（`prev.endsAt === next.startsAt`）不算重叠。
 *
 * ## 提醒
 *
 * 逐用户投递走 `UserNotificationService`（站内收件箱，本仓唯一的「按用户寻址」
 * 通知面）。`NotificationService` 只能全渠道广播、没有用户路由，用它给某一位
 * 受托人发私人委托通知会把个人事务发到全公司渠道，故不采用。
 *
 * 待办摘要口径：当前仓内没有「按审批人过滤待办」的可用查询
 * （`agent_approvals` 无审批人列，`employee_grant_request` 的 `user_id` 是申请人），
 * 因此按任务书兜底分支只发一条「你有一笔委托生效」摘要，不臆造待办计数。
 */
@Injectable()
export class ApprovalDelegationService {
  private readonly logger = new Logger(ApprovalDelegationService.name);

  constructor(
    @InjectRepository(ApprovalDelegation)
    private readonly delegations: Repository<ApprovalDelegation>,
    // 只读实体：校验委托双方账号存在且启用，不做任何写入。
    @InjectRepository(User)
    private readonly users: Repository<User>,
    // 站内通知：@Optional 保证裁剪装配 / 单测直装时降级为「不投递但业务仍成功」。
    @Optional()
    private readonly notifications: UserNotificationService | null = null,
    // 审计旁路：装配缺席时为 null；失败不阻断业务写。
    @Optional()
    private readonly audit: AuditService | null = null,
    // ARCH-31 §5：多副本下仅 cron Leader 执行；@Global 恒提供，@Optional 兼容单测。
    @Optional()
    private readonly leaderGate: LeaderGateService | null = null,
    // 只读实体：项目角色比较（汇报线最小约束）。@Optional 置尾——既有单测 / 极简
    // 装配没有注册该仓储时跳过项目角色比较（结果按 incomparable 处理，不误伤）。
    @Optional()
    @InjectRepository(ProjectMember)
    private readonly projectMembers: Repository<ProjectMember> | null = null,
  ) {}

  // ── 读面 ──────────────────────────────────────────────────────────────────

  /** 当前用户给出与收到的委托（各按 startsAt 倒序）。 */
  async mine(user: AuthUser): Promise<ApprovalDelegationMineDto> {
    const userId = String(user.id);
    const [given, received] = await Promise.all([
      this.delegations.find({
        where: { delegatorUserId: userId },
        order: { startsAt: "DESC" },
      }),
      this.delegations.find({
        where: { delegateUserId: userId },
        order: { startsAt: "DESC" },
      }),
    ]);
    const now = new Date();
    const names = await this.resolveUsernames([...given, ...received]);
    return {
      given: given.map((row) => this.toView(row, now, names)),
      received: received.map((row) => this.toView(row, now, names)),
      now,
    };
  }

  /**
   * 查询某受托人在 `at` 时刻命中的有效委托。
   *
   * 多命中（历史重叠数据）取 `startsAt` 最新的一条；`matchedCount` 如实给出
   * 命中条数，便于排障与验收（不静默隐藏脏数据）。
   */
  async effective(
    user: AuthUser,
    query: EffectiveApprovalDelegationQueryDto,
  ): Promise<EffectiveApprovalDelegationDto> {
    const targetUserId = (query.userId ?? String(user.id)).trim();
    if (targetUserId === "") {
      throw new ApprovalDelegationError("APPROVAL_DELEGATION_USER_INVALID");
    }
    if (targetUserId !== String(user.id) && user.role !== UserRole.ADMIN) {
      throw new ApprovalDelegationError("APPROVAL_DELEGATION_FORBIDDEN");
    }

    const at = query.at ? new Date(query.at) : new Date();
    if (Number.isNaN(at.getTime())) {
      throw new ApprovalDelegationError("APPROVAL_DELEGATION_WINDOW_INVALID");
    }

    const rows = await this.delegations.find({
      where: {
        delegateUserId: targetUserId,
        enabled: true,
        startsAt: LessThanOrEqual(at),
        endsAt: MoreThan(at),
      },
    });

    const source = query.source;
    const matched = rows.filter(
      (row) =>
        isDelegationEffectiveAt(row, at) &&
        (!source ||
          source === "all" ||
          row.sourceScope === source ||
          row.sourceScope === "all"),
    );
    matched.sort(
      (a, b) =>
        b.startsAt.getTime() - a.startsAt.getTime() ||
        b.createdAt.getTime() - a.createdAt.getTime(),
    );

    const names = await this.resolveUsernames(matched);
    return {
      delegation: matched.length ? this.toView(matched[0], at, names) : null,
      matchedCount: matched.length,
    };
  }

  /**
   * 内部服务接口（W41 A-2）：返回受托人 `userId` 在 `at` 时刻全部生效委托
   * （`enabled = true && startsAt <= at < endsAt`），按 `startsAt DESC` 排序。
   */
  async effectiveFor(
    userId: number | string,
    at: Date = new Date(),
  ): Promise<EffectiveDelegationRecord[]> {
    const delegateUserId = String(userId).trim();
    if (!delegateUserId) return [];
    const queried = await this.delegations.find({
      where: {
        delegateUserId,
        enabled: true,
        startsAt: LessThanOrEqual(at),
        endsAt: MoreThan(at),
      },
    });
    // 防御性二次过滤：过期 / 未开始 / 已停用的行绝不进入 EffectiveDelegationRecord
    // （DB 谓词之外的仓储替身 / 未来其它读路径同样被收口）。
    const rows = queried.filter((row) => isDelegationEffectiveAt(row, at));
    if (rows.length === 0) return [];
    rows.sort(
      (a, b) =>
        b.startsAt.getTime() - a.startsAt.getTime() ||
        b.createdAt.getTime() - a.createdAt.getTime(),
    );
    const meta = await this.resolveUserMeta(rows);
    // 已知停用的任一方不进入生效委托；meta 缺席（查询失败 / 不可解析 id）保持原样。
    return rows
      .filter(
        (row) =>
          meta.get(row.delegatorUserId)?.isActive !== false &&
          meta.get(row.delegateUserId)?.isActive !== false,
      )
      .map((row) => this.toEffectiveRecord(row, meta));
  }

  /**
   * 内部服务接口（W41 A-3）：返回在 `at` 时刻覆盖指定审批来源的全部生效委托
   * （`sourceScope = 'all' OR sourceScope = source`），用于待办创建 / 催办收件人解析。
   */
  async findActiveForSource(
    source: ApprovalDelegationSource,
    at: Date = new Date(),
  ): Promise<EffectiveDelegationRecord[]> {
    const rows = await this.delegations.find({
      where: {
        enabled: true,
        startsAt: LessThanOrEqual(at),
        endsAt: MoreThan(at),
      },
      order: { startsAt: "DESC" },
      take: REMINDER_SCAN_LIMIT,
    });
    const matched = rows.filter(
      (row) =>
        isDelegationEffectiveAt(row, at) &&
        (source === "all" ||
          row.sourceScope === "all" ||
          row.sourceScope === source),
    );
    if (matched.length === 0) return [];
    const meta = await this.resolveUserMeta(matched);
    return matched
      .filter(
        (row) =>
          meta.get(row.delegatorUserId)?.isActive !== false &&
          meta.get(row.delegateUserId)?.isActive !== false,
      )
      .map((row) => this.toEffectiveRecord(row, meta));
  }

  // ── 写面 ──────────────────────────────────────────────────────────────────

  /** 创建委托；普通用户只能以自己为委托人，ADMIN 可代建。 */
  async create(
    user: AuthUser,
    dto: CreateApprovalDelegationDto,
  ): Promise<ApprovalDelegationViewDto> {
    const selfId = String(user.id);
    const requested = dto.delegatorUserId?.trim();
    const delegatorUserId = requested && requested !== "" ? requested : selfId;
    if (delegatorUserId !== selfId && user.role !== UserRole.ADMIN) {
      throw new ApprovalDelegationError("APPROVAL_DELEGATION_FORBIDDEN");
    }

    const delegateUserId = dto.delegateUserId.trim();
    const sourceScope: ApprovalDelegationSource = dto.sourceScope ?? "all";
    const window = this.parseWindow(dto.startsAt, dto.endsAt);
    this.assertDistinctUsers(delegatorUserId, delegateUserId);
    const { delegator, delegate } = await this.assertActiveUsers(
      delegatorUserId,
      delegateUserId,
    );
    await this.assertReportingLineGuard({
      delegator,
      delegate,
      delegatorUserId,
      delegateUserId,
      sourceScope,
      startsAt: window.startsAt,
      endsAt: window.endsAt,
      checkCycle: true,
    });
    await this.assertNoOverlap({
      delegatorUserId,
      sourceScope,
      startsAt: window.startsAt,
      endsAt: window.endsAt,
    });

    const entity = this.delegations.create({
      delegatorUserId,
      delegateUserId,
      sourceScope,
      startsAt: window.startsAt,
      endsAt: window.endsAt,
      reason: dto.reason?.trim() || null,
      enabled: dto.enabled ?? true,
      lastNotifiedAt: null,
      createdByUserId: selfId,
    });
    await this.delegations.insert(entity);
    const saved = await this.delegations.findOneOrFail({
      where: { id: entity.id },
    });

    await this.writeAudit(user, "approval_delegation.create", saved.id, {
      delegatorUserId: saved.delegatorUserId,
      delegateUserId: saved.delegateUserId,
      sourceScope: saved.sourceScope,
      startsAt: saved.startsAt.toISOString(),
      endsAt: saved.endsAt.toISOString(),
    });

    const names = await this.resolveUsernames([saved]);
    return this.toView(saved, new Date(), names);
  }

  /** 局部更新；仅委托人本人或 ADMIN，越权 / 缺失一律 404。 */
  async update(
    user: AuthUser,
    id: string,
    dto: UpdateApprovalDelegationDto,
  ): Promise<ApprovalDelegationViewDto> {
    const row = await this.getManageable(user, id);

    const delegateUserId =
      dto.delegateUserId !== undefined
        ? dto.delegateUserId.trim()
        : row.delegateUserId;
    const sourceScope: ApprovalDelegationSource =
      dto.sourceScope ?? row.sourceScope;
    const window = this.parseWindow(
      dto.startsAt ?? row.startsAt.toISOString(),
      dto.endsAt ?? row.endsAt.toISOString(),
    );

    this.assertDistinctUsers(row.delegatorUserId, delegateUserId);
    const { delegator, delegate } = await this.assertActiveUsers(
      row.delegatorUserId,
      delegateUserId,
    );
    const nextEnabled = dto.enabled ?? row.enabled;
    await this.assertReportingLineGuard({
      delegator,
      delegate,
      delegatorUserId: row.delegatorUserId,
      delegateUserId,
      sourceScope,
      startsAt: window.startsAt,
      endsAt: window.endsAt,
      excludeId: row.id,
      // 停用态更新不可能让新边生效；只有更新后仍启用才做环检测。
      checkCycle: nextEnabled === true,
    });
    await this.assertNoOverlap({
      delegatorUserId: row.delegatorUserId,
      sourceScope,
      startsAt: window.startsAt,
      endsAt: window.endsAt,
      excludeId: row.id,
    });

    const patch: Partial<ApprovalDelegation> = {
      delegateUserId,
      sourceScope,
      startsAt: window.startsAt,
      endsAt: window.endsAt,
    };
    if (dto.reason !== undefined) {
      patch.reason = dto.reason.trim() || null;
    }
    if (dto.enabled !== undefined) {
      patch.enabled = dto.enabled;
    }

    // adr-026-exempt: patch 只含 reason / enabled / 时间窗这类可编辑字段，无状态机列；
    // 时间窗重叠由写前的窗口查询拦下，并发两个编辑各自覆盖自己的字段属预期。
    await this.delegations.update({ id: row.id }, patch);
    const updated =
      (await this.delegations.findOne({ where: { id: row.id } })) ?? row;

    await this.writeAudit(user, "approval_delegation.update", updated.id, {
      fields: Object.keys(dto),
      sourceScope: updated.sourceScope,
      enabled: updated.enabled,
    });

    const names = await this.resolveUsernames([updated]);
    return this.toView(updated, new Date(), names);
  }

  /** 删除；仅委托人本人或 ADMIN，越权 / 缺失一律 404。 */
  async remove(user: AuthUser, id: string): Promise<void> {
    const row = await this.getManageable(user, id);
    await this.delegations.delete({ id: row.id });
    await this.writeAudit(user, "approval_delegation.delete", row.id, {
      delegatorUserId: row.delegatorUserId,
      delegateUserId: row.delegateUserId,
    });
  }

  /**
   * 手动把当前委托摘要发给受托人（不受自动提醒节流约束）。
   *
   * 投递失败不抛错：委托人拿到的仍是「已尝试」的明确结果，`delivered` /
   * `reason` 如实回传；只有投递成功才刷新 `lastNotifiedAt`。
   */
  async notifyDelegate(
    user: AuthUser,
    id: string,
  ): Promise<NotifyApprovalDelegationResultDto> {
    const row = await this.getManageable(user, id);
    const outcome = await this.deliver(row);
    const now = new Date();
    if (outcome.delivered) {
      // adr-026-exempt: lastNotifiedAt 是提醒节流时间戳，不是状态列；并发提醒最多
      // 让时间戳更晚，不会覆盖任何状态迁移。
      await this.delegations.update({ id: row.id }, { lastNotifiedAt: now });
    }
    await this.writeAudit(user, "approval_delegation.notify", row.id, {
      delivered: outcome.delivered,
      reason: outcome.reason,
    });

    const fresh =
      (await this.delegations.findOne({ where: { id: row.id } })) ?? row;
    const names = await this.resolveUsernames([fresh]);
    return {
      delegation: this.toView(fresh, now, names),
      delivered: outcome.delivered,
      reason: outcome.reason,
    };
  }

  // ── 定时提醒 ──────────────────────────────────────────────────────────────

  /** 每 10 分钟：给当前生效委托的受托人发一条摘要提醒（Leader 门禁 + 异常闸）。 */
  @Cron(REMINDER_CRON)
  async remindEffectiveDelegations(): Promise<void> {
    if (this.leaderGate && !this.leaderGate.isLeader) {
      this.logger.debug("approval delegation reminder skipped: not the leader");
      return;
    }
    await guardedCron("approvalDelegation.remindEffective", this.logger, () =>
      this.remindBody(),
    );
  }

  /** `@Cron` 的函数体（与装饰器方法分开：可测 + 被异常闸包裹）。 */
  async remindBody(
    now: Date = new Date(),
  ): Promise<ApprovalDelegationReminderResult> {
    const result: ApprovalDelegationReminderResult = {
      scanned: 0,
      notified: 0,
      skipped: 0,
      failed: 0,
    };
    if (!this.notifications) {
      this.logger.warn(
        "UserNotificationService unavailable; approval delegation reminder skipped",
      );
      return result;
    }

    const active = await this.delegations.find({
      where: {
        enabled: true,
        startsAt: LessThanOrEqual(now),
        endsAt: MoreThan(now),
      },
      order: { startsAt: "ASC" },
      take: REMINDER_SCAN_LIMIT,
    });
    result.scanned = active.length;

    for (const row of active) {
      if (
        row.lastNotifiedAt &&
        now.getTime() - row.lastNotifiedAt.getTime() < REMINDER_COOLDOWN_MS
      ) {
        result.skipped += 1;
        continue;
      }
      const outcome = await this.deliver(row);
      if (!outcome.delivered) {
        result.failed += 1;
        this.logger.warn(
          `approval delegation reminder failed (fail-open): id=${row.id} ` +
            `delegate=${row.delegateUserId} reason=${outcome.reason ?? "unknown"}`,
        );
        continue;
      }
      // adr-026-exempt: 仅刷新提醒节流时间戳，不是状态列。
      await this.delegations.update({ id: row.id }, { lastNotifiedAt: now });
      result.notified += 1;
    }
    return result;
  }

  // ── 内部：校验 ────────────────────────────────────────────────────────────

  /** 解析并校验时间窗；非法 / 反向一律 400。 */
  private parseWindow(
    startsAt: string,
    endsAt: string,
  ): { startsAt: Date; endsAt: Date } {
    const start = new Date(startsAt);
    const end = new Date(endsAt);
    if (
      Number.isNaN(start.getTime()) ||
      Number.isNaN(end.getTime()) ||
      end.getTime() <= start.getTime()
    ) {
      throw new ApprovalDelegationError("APPROVAL_DELEGATION_WINDOW_INVALID");
    }
    return { startsAt: start, endsAt: end };
  }

  /** 委托人 == 受托人 → 400。 */
  private assertDistinctUsers(
    delegatorUserId: string,
    delegateUserId: string,
  ): void {
    if (delegatorUserId === delegateUserId) {
      throw new ApprovalDelegationError("APPROVAL_DELEGATION_SELF_DELEGATION");
    }
  }

  /** 双方账号必须存在且启用（避免委托给不存在 / 已停用账号）。 */
  private async assertActiveUsers(
    delegatorUserId: string,
    delegateUserId: string,
  ): Promise<{ delegator: User; delegate: User }> {
    const delegator = await this.findActiveUser(delegatorUserId);
    const delegate = await this.findActiveUser(delegateUserId);
    if (!delegator || !delegate) {
      throw new ApprovalDelegationError("APPROVAL_DELEGATION_USER_INVALID");
    }
    return { delegator, delegate };
  }

  /**
   * 汇报线 / 越级 / 成环最小约束（可证伪口径）：
   *  - 平台角色（ADMIN > USER）或共同项目角色（viewer < editor < admin）
   *    确定更高时，拒绝向下级委托；角色不可比时不拦截；
   *  - 新增边若在「启用 + 时间窗相交 + 来源相交」的既有委托里形成回环则拒绝。
   * 拒绝只发生在写前，被拒的委托不会落库。
   */
  private async assertReportingLineGuard(input: {
    delegator: User;
    delegate: User;
    delegatorUserId: string;
    delegateUserId: string;
    sourceScope: ApprovalDelegationSource;
    startsAt: Date;
    endsAt: Date;
    excludeId?: string;
    checkCycle: boolean;
  }): Promise<void> {
    const projectRoles = await this.loadProjectRoles([
      input.delegator,
      input.delegate,
    ]);
    const delegatorSnapshot: DelegationAuthoritySnapshot = {
      userId: input.delegatorUserId,
      role: input.delegator.role,
      projectRoles: projectRoles.get(input.delegator.id) ?? [],
    };
    const delegateSnapshot: DelegationAuthoritySnapshot = {
      userId: input.delegateUserId,
      role: input.delegate.role,
      projectRoles: projectRoles.get(input.delegate.id) ?? [],
    };
    const relation = assertNoDelegationAuthorityDowngrade({
      delegator: delegatorSnapshot,
      delegate: delegateSnapshot,
    });
    if (relation === "incomparable") {
      this.logger.debug(
        `approval delegation authority incomparable (allowed): delegator=${input.delegatorUserId} delegate=${input.delegateUserId}`,
      );
    }

    if (!input.checkCycle) return;
    const edges = await this.delegations.find({
      where: {
        enabled: true,
        startsAt: LessThan(input.endsAt),
        endsAt: MoreThan(input.startsAt),
      },
    });
    assertNoDelegationCycle({
      delegatorUserId: input.delegatorUserId,
      delegateUserId: input.delegateUserId,
      sourceScope: input.sourceScope,
      startsAt: input.startsAt,
      endsAt: input.endsAt,
      edges,
      excludeId: input.excludeId,
    });
  }

  /** 读取双方在 project_members 的角色（只读；缺席 / 失败 → 空 Map = 不可比）。 */
  private async loadProjectRoles(
    users: readonly User[],
  ): Promise<Map<number, DelegationProjectRole[]>> {
    const out = new Map<number, DelegationProjectRole[]>();
    if (!this.projectMembers) return out;
    const ids = [...new Set(users.map((u) => u.id))].filter(
      (id) => Number.isInteger(id) && id > 0,
    );
    if (ids.length === 0) return out;
    try {
      const rows = await this.projectMembers.find({
        where: { userId: In(ids) },
      });
      for (const row of rows) {
        const list = out.get(row.userId) ?? [];
        list.push({ projectId: row.projectId, role: row.role });
        out.set(row.userId, list);
      }
    } catch (err: unknown) {
      this.logger.warn(
        `load project roles for delegation guard failed (incomparable): ${String(err)}`,
      );
      return new Map();
    }
    return out;
  }

  private async findActiveUser(userId: string): Promise<User | null> {
    const numeric = Number(userId);
    if (!Number.isInteger(numeric) || numeric <= 0) return null;
    const found = await this.users.findOne({ where: { id: numeric } });
    return found && found.isActive ? found : null;
  }

  /**
   * 同一委托人、均启用、时间窗相交，且来源相同或任一方为 `all` → 409。
   * 首尾相接（`prev.endsAt === next.startsAt`）不算重叠。
   */
  private async assertNoOverlap(input: {
    delegatorUserId: string;
    sourceScope: ApprovalDelegationSource;
    startsAt: Date;
    endsAt: Date;
    excludeId?: string;
  }): Promise<void> {
    const overlapping = await this.delegations.find({
      where: {
        delegatorUserId: input.delegatorUserId,
        enabled: true,
        startsAt: LessThan(input.endsAt),
        endsAt: MoreThan(input.startsAt),
      },
    });
    const conflict = overlapping.find(
      (row) =>
        row.id !== input.excludeId &&
        (row.sourceScope === input.sourceScope ||
          row.sourceScope === "all" ||
          input.sourceScope === "all"),
    );
    if (conflict) {
      throw new ApprovalDelegationError("APPROVAL_DELEGATION_OVERLAP", {
        conflictId: conflict.id,
      });
    }
  }

  /** 取可管理的委托：委托人本人或 ADMIN；其余（含不存在）一律 404。 */
  private async getManageable(
    user: AuthUser,
    id: string,
  ): Promise<ApprovalDelegation> {
    const row = await this.delegations.findOne({ where: { id } });
    if (!row) {
      throw new ApprovalDelegationError("APPROVAL_DELEGATION_NOT_FOUND");
    }
    const isOwner = row.delegatorUserId === String(user.id);
    if (!isOwner && user.role !== UserRole.ADMIN) {
      throw new ApprovalDelegationError("APPROVAL_DELEGATION_NOT_FOUND");
    }
    return row;
  }

  // ── 内部：通知 / 审计 / 视图 ──────────────────────────────────────────────

  /** 向受托人写一条站内通知；失败只 warn，绝不抛错给调用方。 */
  private async deliver(row: ApprovalDelegation): Promise<DeliveryOutcome> {
    const notifier = this.notifications;
    if (!notifier) {
      return { delivered: false, reason: "notifier_unavailable" };
    }
    const delegateUserId = Number(row.delegateUserId);
    if (!Number.isInteger(delegateUserId) || delegateUserId <= 0) {
      return { delivered: false, reason: "delegate_user_invalid" };
    }

    const sourceLabel = SOURCE_LABELS[row.sourceScope] ?? row.sourceScope;
    const summary =
      `待办委派生效：${row.delegatorUserId} 的${sourceLabel}待办在 ` +
      `${row.startsAt.toISOString()} ~ ${row.endsAt.toISOString()} 期间委托给你` +
      (row.reason ? `（事由：${row.reason}）` : "");
    const severity: NotificationSeverity = "info";

    try {
      await notifier.create({
        userId: delegateUserId,
        kind: APPROVAL_DELEGATION_NOTIFICATION_KIND,
        severity,
        summary,
        payload: {
          delegationId: row.id,
          delegatorUserId: row.delegatorUserId,
          delegateUserId: row.delegateUserId,
          sourceScope: row.sourceScope,
          startsAt: row.startsAt.toISOString(),
          endsAt: row.endsAt.toISOString(),
          reason: row.reason,
        },
      });
      return { delivered: true, reason: null };
    } catch (err: unknown) {
      this.logger.warn(
        `approval delegation notify failed (fail-open): id=${row.id} ` +
          `err=${err instanceof Error ? err.message : String(err)}`,
      );
      return { delivered: false, reason: "notify_failed" };
    }
  }

  private async writeAudit(
    user: AuthUser,
    action: string,
    resourceId: string,
    detail: Record<string, unknown>,
  ): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log({
        action,
        resource: "approval_delegation",
        resourceId,
        userId: user.id,
        username: user.username,
        detail,
      });
    } catch (err) {
      this.logger.warn(`audit ${action} failed (fail-open): ${String(err)}`);
    }
  }

  /**
   * 批量解析用户元信息（用户名 / 角色 / 启用态；解析失败回落空 Map）。
   * 只用于调用方已有权看到的那批行，不做任何越权枚举。
   */
  private async resolveUserMeta(
    rows: ApprovalDelegation[],
  ): Promise<
    Map<string, { username: string; role: UserRole | null; isActive: boolean }>
  > {
    const ids = new Set<string>();
    for (const row of rows) {
      ids.add(row.delegatorUserId);
      ids.add(row.delegateUserId);
    }
    const numeric = [...ids]
      .filter((id) => /^[1-9]\d*$/.test(id))
      .map((id) => Number(id));
    if (numeric.length === 0) return new Map();
    try {
      const users = await this.users.find({ where: { id: In(numeric) } });
      return new Map(
        users.map((u) => [
          String(u.id),
          {
            username: u.username,
            role: u.role ?? null,
            isActive: u.isActive !== false,
          },
        ]),
      );
    } catch (err: unknown) {
      this.logger.warn(
        `resolve delegation usernames failed (fail-open): ${String(err)}`,
      );
      return new Map();
    }
  }

  private async resolveUsernames(
    rows: ApprovalDelegation[],
  ): Promise<Map<string, string>> {
    const meta = await this.resolveUserMeta(rows);
    return new Map(
      [...meta.entries()].map(([id, entry]) => [id, entry.username]),
    );
  }

  private toEffectiveRecord(
    row: ApprovalDelegation,
    meta: Map<
      string,
      { username: string; role: UserRole | null; isActive: boolean }
    >,
  ): EffectiveDelegationRecord {
    const delegator = meta.get(row.delegatorUserId);
    const delegate = meta.get(row.delegateUserId);
    return {
      id: row.id,
      delegatorUserId: row.delegatorUserId,
      delegatorUsername: delegator?.username ?? null,
      delegatorRole: delegator?.role ?? null,
      delegateUserId: row.delegateUserId,
      delegateUsername: delegate?.username ?? null,
      sourceScope: row.sourceScope,
      startsAt: row.startsAt,
      endsAt: row.endsAt,
      reason: row.reason,
      enabled: row.enabled,
    };
  }

  private toView(
    row: ApprovalDelegation,
    now: Date,
    names: Map<string, string>,
  ): ApprovalDelegationViewDto {
    return {
      id: row.id,
      delegatorUserId: row.delegatorUserId,
      delegateUserId: row.delegateUserId,
      delegatorUsername: names.get(row.delegatorUserId) ?? null,
      delegateUsername: names.get(row.delegateUserId) ?? null,
      sourceScope: row.sourceScope,
      startsAt: row.startsAt,
      endsAt: row.endsAt,
      reason: row.reason,
      enabled: row.enabled,
      lastNotifiedAt: row.lastNotifiedAt,
      createdByUserId: row.createdByUserId,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      status: this.statusOf(row, now),
    };
  }

  private statusOf(
    row: ApprovalDelegation,
    now: Date,
  ): ApprovalDelegationStatus {
    if (!row.enabled) return "disabled";
    if (now.getTime() < row.startsAt.getTime()) return "scheduled";
    if (now.getTime() >= row.endsAt.getTime()) return "expired";
    return "active";
  }
}
