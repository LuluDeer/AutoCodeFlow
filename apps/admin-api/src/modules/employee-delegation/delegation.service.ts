import { Injectable, Logger } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { DataSource, In, Repository } from "typeorm";

import { AppError } from "../../common/errors/app-error";
import { ErrorCode } from "../../common/errors/error-codes";
import {
  isApiKeyUser,
  type AuthUser,
} from "../../common/interfaces/auth-user.interface";
import { UserRole } from "../users/entities/user.entity";
import { User } from "../users/entities/user.entity";
import { WorkItemService } from "../employee/objects/work-item.service";
import { AuditService } from "../audit/audit.service";
import { Employee } from "../employee/entities/employee.entity";
import { EmployeeGrant } from "../employee/entities/employee-grant.entity";
import { EmployeeDelegation } from "./entities/employee-delegation.entity";
import { EmployeeDelegationEvent } from "./entities/employee-delegation-event.entity";
import type { DelegationEventAction } from "./entities/employee-delegation-event.entity";
import {
  CreateDelegationDto,
  DelegationDetailDto,
  DelegationListDto,
  DelegationResponseDto,
  ListDelegationQueryDto,
} from "./dto/delegation.dto";

/** 详情接口返回的事件条数上限。 */
const DETAIL_EVENT_LIMIT = 50;

const AUDIT_RESOURCE = "employee-delegation";
const AUDIT_ACTIONS = {
  propose: "employee-delegation.propose",
  accept: "employee-delegation.accept",
  reject: "employee-delegation.reject",
  complete: "employee-delegation.complete",
  cancel: "employee-delegation.cancel",
} as const;

/**
 * R40-S4 内部委派服务：租户内员工间委派的状态机与可见性收口。
 *
 * 权限口径：
 *  - 发起：ADMIN，或对 `fromEmployeeId` 持有效（active、未过期、user 主体）grant；
 *  - 接收（accept/reject）：ADMIN，或对 `toEmployeeId` 持有效 grant；
 *  - 完成（complete）：ADMIN，或对委派任一端员工持有效 grant；
 *  - 撤回（cancel）：ADMIN，或委派发起人本人。
 *
 * 委派不放大权限：所有裁决仍走既有 grant 判据，不读取新的能力域。
 */
@Injectable()
export class EmployeeDelegationService {
  private readonly logger = new Logger(EmployeeDelegationService.name);

  constructor(
    @InjectRepository(EmployeeDelegation)
    private readonly delegations: Repository<EmployeeDelegation>,
    @InjectRepository(EmployeeDelegationEvent)
    private readonly events: Repository<EmployeeDelegationEvent>,
    @InjectRepository(Employee)
    private readonly employees: Repository<Employee>,
    @InjectRepository(EmployeeGrant)
    private readonly grants: Repository<EmployeeGrant>,
    private readonly workItems: WorkItemService,
    private readonly audit: AuditService,
    private readonly dataSource: DataSource,
  ) {}

  // ── 发起 ──────────────────────────────────────────────────────────────

  async propose(
    dto: CreateDelegationDto,
    user: AuthUser,
  ): Promise<DelegationDetailDto> {
    const from = await this.employees.findOne({
      where: { id: dto.fromEmployeeId },
    });
    if (!from)
      throw new AppError(ErrorCode.EMPLOYEE_NOT_FOUND, {
        employeeId: dto.fromEmployeeId,
      });
    const to = await this.employees.findOne({
      where: { id: dto.toEmployeeId },
    });
    if (!to)
      throw new AppError(ErrorCode.EMPLOYEE_NOT_FOUND, {
        employeeId: dto.toEmployeeId,
      });
    if (from.status === "archived" || to.status === "archived") {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: "已归档的员工不能作为委派方或接收方",
      });
    }
    if (from.id === to.id) {
      throw new AppError(ErrorCode.DELEGATION_SAME_EMPLOYEE);
    }
    await this.assertCanPropose(user, from.id);

    const handoffNote = dto.handoffNote.trim();
    const title = dto.title.trim();
    const delegation = this.delegations.create({
      fromEmployeeId: from.id,
      toEmployeeId: to.id,
      fromUserId: user.id,
      title,
      handoffNote,
      expectedOutcome: dto.expectedOutcome?.trim() ?? null,
      status: "pending",
      workItemId: null,
      decidedByUserId: null,
      decidedAt: null,
      rejectReason: null,
      returnReason: null,
      dueAt: dto.dueAt ? new Date(dto.dueAt) : null,
      version: 1,
    });
    const saved = await this.delegations.save(delegation);
    await this.recordEvent(saved.id, user.id, "propose", null, "pending", null);
    await this.writeAudit(AUDIT_ACTIONS.propose, saved.id, user, {
      fromEmployeeId: saved.fromEmployeeId,
      toEmployeeId: saved.toEmployeeId,
      title: saved.title,
    });
    return this.getDetail(saved.id, user);
  }

  // ── 查询 ──────────────────────────────────────────────────────────────

  async list(
    query: ListDelegationQueryDto,
    user: AuthUser,
  ): Promise<DelegationListDto> {
    const page = Math.max(1, query.page ?? 1);
    const pageSize = Math.min(100, Math.max(1, query.pageSize ?? 20));
    const qb = this.delegations.createQueryBuilder("d");

    if (query.fromEmployeeId)
      qb.andWhere("d.fromEmployeeId = :fromEmployeeId", {
        fromEmployeeId: query.fromEmployeeId,
      });
    if (query.toEmployeeId)
      qb.andWhere("d.toEmployeeId = :toEmployeeId", {
        toEmployeeId: query.toEmployeeId,
      });
    if (query.status)
      qb.andWhere("d.status = :status", { status: query.status });

    if (!this.isAdmin(user)) {
      const granted = await this.grantedEmployeeIds(user.id);
      const box = query.box ?? "all";
      if (box === "received") {
        // 收件箱：无 grant 员工时直接返回空页，不发 `IN ()` SQL。
        if (granted.size === 0) return { data: [], total: 0, page, pageSize };
        qb.andWhere("d.toEmployeeId IN (:...granted)", {
          granted: [...granted],
        });
      } else if (box === "sent") {
        if (granted.size === 0) {
          qb.andWhere("d.fromUserId = :userId", { userId: user.id });
        } else {
          qb.andWhere(
            "(d.fromEmployeeId IN (:...granted) OR d.fromUserId = :userId)",
            { granted: [...granted], userId: user.id },
          );
        }
      } else {
        if (granted.size === 0) {
          qb.andWhere("d.fromUserId = :userId", { userId: user.id });
        } else {
          qb.andWhere(
            "(d.fromEmployeeId IN (:...granted) OR d.toEmployeeId IN (:...granted) OR d.fromUserId = :userId)",
            { granted: [...granted], userId: user.id },
          );
        }
      }
    }

    qb.orderBy("d.createdAt", "DESC").addOrderBy("d.id", "DESC");
    qb.skip((page - 1) * pageSize).take(pageSize);

    const [rows, total] = await qb.getManyAndCount();
    const enriched = await this.enrich(rows, user);
    return { data: enriched, total, page, pageSize };
  }

  async getDetail(id: string, user: AuthUser): Promise<DelegationDetailDto> {
    const row = await this.delegations.findOne({ where: { id } });
    if (!row || !(await this.isVisible(row, user))) {
      throw new AppError(ErrorCode.DELEGATION_NOT_FOUND, { delegationId: id });
    }
    const [events] = await Promise.all([
      this.events.find({
        where: { delegationId: id },
        order: { createdAt: "ASC", id: "ASC" },
        take: DETAIL_EVENT_LIMIT,
      }),
    ]);
    const [item] = await this.enrich([row], user);
    return { ...item, events: events.map((e) => this.toEventDto(e)) };
  }

  // ── 裁决动作 ──────────────────────────────────────────────────────────

  async accept(id: string, user: AuthUser): Promise<DelegationDetailDto> {
    const row = await this.requireVisible(id, user);
    await this.assertCanReceive(row, user);
    if (row.status !== "pending") {
      throw new AppError(ErrorCode.DELEGATION_INVALID_STATE, {
        status: row.status,
      });
    }

    // CAS 抢占：只有一个赢家能把 pending → accepted；并发 0 行受影响 → 409。
    const cas = await this.delegations.update(
      { id, status: "pending", version: row.version },
      {
        status: "accepted",
        decidedByUserId: user.id,
        decidedAt: new Date(),
        version: () => "version + 1",
      },
    );
    if ((cas.affected ?? 0) === 0) {
      throw new AppError(ErrorCode.DELEGATION_INVALID_STATE, {
        status: row.status,
      });
    }

    // 复用既有 WorkItemService 落工作项（source=peer，归属接收方员工）。
    // 注意：接受后工作项处于 `created` 状态，不会被现有派发链自动拉起——
    // 仅入库可见，后续如需执行要再走既有会话派发链路（见验收报告）。
    const work = await this.workItems.create({
      employeeId: row.toEmployeeId,
      source: "peer",
      objectType: "internal",
      externalRef: `delegation:${row.id}`,
      dedupeKey: `delegation:${row.id}`,
      acceptanceCriteria: {
        delegationId: row.id,
        title: row.title,
        handoffNote: row.handoffNote,
        expectedOutcome: row.expectedOutcome,
      },
      dueAt: row.dueAt ? row.dueAt.toISOString() : null,
    });
    await this.delegations.update(id, { workItemId: work.row.id });
    await this.recordEvent(id, user.id, "accept", "pending", "accepted", null);
    await this.writeAudit(AUDIT_ACTIONS.accept, id, user, {
      workItemId: work.row.id,
    });
    return this.getDetail(id, user);
  }

  async reject(
    id: string,
    user: AuthUser,
    reason: string | undefined,
  ): Promise<DelegationDetailDto> {
    const row = await this.requireVisible(id, user);
    await this.assertCanReceive(row, user);
    if (row.status !== "pending") {
      throw new AppError(ErrorCode.DELEGATION_INVALID_STATE, {
        status: row.status,
      });
    }
    const trimmed = (reason ?? "").trim();
    if (!trimmed) throw new AppError(ErrorCode.DELEGATION_REASON_REQUIRED);

    const cas = await this.delegations.update(
      { id, status: "pending", version: row.version },
      {
        status: "rejected",
        rejectReason: trimmed,
        decidedByUserId: user.id,
        decidedAt: new Date(),
        version: () => "version + 1",
      },
    );
    if ((cas.affected ?? 0) === 0) {
      throw new AppError(ErrorCode.DELEGATION_INVALID_STATE, {
        status: row.status,
      });
    }
    await this.recordEvent(
      id,
      user.id,
      "reject",
      "pending",
      "rejected",
      trimmed,
    );
    await this.writeAudit(AUDIT_ACTIONS.reject, id, user, {});
    return this.getDetail(id, user);
  }

  async complete(
    id: string,
    user: AuthUser,
    note: string | undefined,
  ): Promise<DelegationDetailDto> {
    const row = await this.requireVisible(id, user);
    await this.assertCanComplete(row, user);
    if (row.status !== "accepted") {
      throw new AppError(ErrorCode.DELEGATION_INVALID_STATE, {
        status: row.status,
      });
    }
    const trimmed = note?.trim() ?? null;

    const cas = await this.delegations.update(
      { id, status: "accepted", version: row.version },
      {
        status: "completed",
        decidedByUserId: user.id,
        decidedAt: new Date(),
        version: () => "version + 1",
      },
    );
    if ((cas.affected ?? 0) === 0) {
      throw new AppError(ErrorCode.DELEGATION_INVALID_STATE, {
        status: row.status,
      });
    }
    // 不回写 work_item 状态：既有冻结状态机是否允许 done 迁移由工作项自身链路收口。
    await this.recordEvent(
      id,
      user.id,
      "complete",
      "accepted",
      "completed",
      trimmed,
    );
    await this.writeAudit(AUDIT_ACTIONS.complete, id, user, { note: trimmed });
    return this.getDetail(id, user);
  }

  async cancel(id: string, user: AuthUser): Promise<DelegationDetailDto> {
    const row = await this.requireVisible(id, user);
    this.assertCanCancel(row, user);
    if (row.status !== "pending") {
      throw new AppError(ErrorCode.DELEGATION_INVALID_STATE, {
        status: row.status,
      });
    }
    const cas = await this.delegations.update(
      { id, status: "pending", version: row.version },
      {
        status: "cancelled",
        decidedByUserId: user.id,
        decidedAt: new Date(),
        version: () => "version + 1",
      },
    );
    if ((cas.affected ?? 0) === 0) {
      throw new AppError(ErrorCode.DELEGATION_INVALID_STATE, {
        status: row.status,
      });
    }
    await this.recordEvent(id, user.id, "cancel", "pending", "cancelled", null);
    await this.writeAudit(AUDIT_ACTIONS.cancel, id, user, {});
    return this.getDetail(id, user);
  }

  // ── 授权与可见性 ──────────────────────────────────────────────────────

  private isAdmin(user: AuthUser): boolean {
    return user.role === UserRole.ADMIN;
  }

  private async grantedEmployeeIds(userId: number): Promise<Set<string>> {
    const grants = await this.grants.find({
      where: { userId, principalKind: "user", status: "active" },
    });
    const now = Date.now();
    return new Set(
      grants
        .filter((g) => !g.expiryAt || g.expiryAt.getTime() > now)
        .map((g) => g.employeeId),
    );
  }

  private async isVisible(
    row: EmployeeDelegation,
    user: AuthUser,
  ): Promise<boolean> {
    if (this.isAdmin(user)) return true;
    const granted = await this.grantedEmployeeIds(user.id);
    return (
      row.fromUserId === user.id ||
      granted.has(row.fromEmployeeId) ||
      granted.has(row.toEmployeeId)
    );
  }

  private async requireVisible(
    id: string,
    user: AuthUser,
  ): Promise<EmployeeDelegation> {
    const row = await this.delegations.findOne({ where: { id } });
    if (!row || !(await this.isVisible(row, user))) {
      throw new AppError(ErrorCode.DELEGATION_NOT_FOUND, { delegationId: id });
    }
    return row;
  }

  private async assertCanPropose(
    user: AuthUser,
    fromEmployeeId: string,
  ): Promise<void> {
    if (this.isAdmin(user)) return;
    const granted = await this.grantedEmployeeIds(user.id);
    if (!granted.has(fromEmployeeId))
      throw new AppError(ErrorCode.DELEGATION_FORBIDDEN);
  }

  async assertCanReceive(
    row: EmployeeDelegation,
    user: AuthUser,
  ): Promise<void> {
    if (this.isAdmin(user)) return;
    const granted = await this.grantedEmployeeIds(user.id);
    if (!granted.has(row.toEmployeeId))
      throw new AppError(ErrorCode.DELEGATION_FORBIDDEN);
  }

  async assertCanComplete(
    row: EmployeeDelegation,
    user: AuthUser,
  ): Promise<void> {
    if (this.isAdmin(user)) return;
    const granted = await this.grantedEmployeeIds(user.id);
    if (!granted.has(row.fromEmployeeId) && !granted.has(row.toEmployeeId)) {
      throw new AppError(ErrorCode.DELEGATION_FORBIDDEN);
    }
  }

  private assertCanCancel(row: EmployeeDelegation, user: AuthUser): void {
    if (this.isAdmin(user)) return;
    if (row.fromUserId === user.id) return;
    throw new AppError(ErrorCode.DELEGATION_FORBIDDEN);
  }

  // ── 组装与留痕 ────────────────────────────────────────────────────────

  private async enrich(
    rows: EmployeeDelegation[],
    _user: AuthUser,
  ): Promise<DelegationResponseDto[]> {
    const employeeIds = [
      ...new Set(rows.flatMap((r) => [r.fromEmployeeId, r.toEmployeeId])),
    ];
    const userIds = [...new Set(rows.map((r) => r.fromUserId))];

    const [employees, users] = await Promise.all([
      employeeIds.length > 0
        ? this.employees.find({ where: { id: In(employeeIds) } })
        : Promise.resolve([]),
      userIds.length > 0
        ? this.dataSource.getRepository(User).find({
            where: { id: In(userIds) },
            select: { id: true, username: true },
          })
        : Promise.resolve([]),
    ]);
    const empName = new Map(employees.map((e) => [e.id, e.name]));
    const userName = new Map(users.map((u) => [u.id, u.username]));

    return rows.map((r) => ({
      id: r.id,
      fromEmployeeId: r.fromEmployeeId,
      fromEmployeeName: empName.get(r.fromEmployeeId) ?? null,
      toEmployeeId: r.toEmployeeId,
      toEmployeeName: empName.get(r.toEmployeeId) ?? null,
      fromUserId: r.fromUserId,
      fromUsername: userName.get(r.fromUserId) ?? null,
      title: r.title,
      handoffNote: r.handoffNote,
      expectedOutcome: r.expectedOutcome,
      status: r.status,
      workItemId: r.workItemId,
      decidedByUserId: r.decidedByUserId,
      decidedAt: r.decidedAt,
      rejectReason: r.rejectReason,
      returnReason: r.returnReason,
      dueAt: r.dueAt,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
    }));
  }

  private toEventDto(e: EmployeeDelegationEvent) {
    return {
      id: e.id,
      action: e.action,
      actorUserId: e.actorUserId,
      fromStatus: e.fromStatus,
      toStatus: e.toStatus,
      note: e.note,
      createdAt: e.createdAt,
    };
  }

  private async recordEvent(
    delegationId: string,
    actorUserId: number | null,
    action: DelegationEventAction,
    fromStatus: string | null,
    toStatus: string | null,
    note: string | null,
  ): Promise<void> {
    await this.events.save(
      this.events.create({
        delegationId,
        actorUserId,
        action,
        fromStatus,
        toStatus,
        note,
      }),
    );
  }

  private async writeAudit(
    action: string,
    delegationId: string,
    user: AuthUser,
    detail: Record<string, unknown>,
  ): Promise<void> {
    try {
      await this.audit.log({
        userId: user.id,
        username: user.username,
        action,
        resource: AUDIT_RESOURCE,
        resourceId: delegationId,
        detail,
        result: "success",
      });
    } catch (err) {
      this.logger.warn(
        `audit ${action} ${delegationId} failed: ${String((err as Error)?.message ?? err)}`,
      );
    }
  }

  /** 机器主体（API Key）不开放委派面：控制器层先拦截。 */
  static requireHuman(user: AuthUser): AuthUser {
    if (isApiKeyUser(user)) {
      throw new AppError(ErrorCode.INVALID_CREDENTIALS);
    }
    return user;
  }
}
