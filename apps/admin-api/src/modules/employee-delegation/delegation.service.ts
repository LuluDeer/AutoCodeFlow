import { randomUUID } from "node:crypto";

import { Injectable, Logger, Optional } from "@nestjs/common";
import { ModuleRef } from "@nestjs/core";
import { ConfigService } from "@nestjs/config";
import { InjectRepository } from "@nestjs/typeorm";
import { DataSource, In, type EntityManager, type Repository } from "typeorm";

import { AppError } from "../../common/errors/app-error";
import { ErrorCode } from "../../common/errors/error-codes";
import {
  isApiKeyUser,
  type AuthUser,
} from "../../common/interfaces/auth-user.interface";
import { getEnvVar } from "../../config/env";
import { UserRole } from "../users/entities/user.entity";
import { User } from "../users/entities/user.entity";
import { WorkItemService } from "../employee/objects/work-item.service";
import { AuditService } from "../audit/audit.service";
import { OrchestrationService } from "../orchestration/orchestration.service";
import { Employee } from "../employee/entities/employee.entity";
import { EmployeeGrant } from "../employee/entities/employee-grant.entity";
import {
  EmployeeDelegation,
  OPEN_DELEGATION_STATUSES,
  type DelegationStatus,
} from "./entities/employee-delegation.entity";
import { EmployeeDelegationEvent } from "./entities/employee-delegation-event.entity";
import type { DelegationEventAction } from "./entities/employee-delegation-event.entity";
import {
  CreateDelegationDto,
  DelegationDetailDto,
  DelegationListDto,
  DelegationResponseDto,
  ListDelegationQueryDto,
} from "./dto/delegation.dto";
import {
  computeDelegationChain,
  DelegationChainRuleError,
  delegationPairKey,
  MAX_DELEGATION_DEPTH,
  MAX_DELEGATION_WALK_STEPS,
  type DelegationChainNode,
  type DelegationChainPosition,
} from "./delegation-chain.util";
import {
  attachChildSummaries,
  emptyDelegationSummary,
  summarizeList,
} from "./delegation-summary.util";
import {
  buildProposeContextColumns,
  normalizeRoundtableLink,
  type ProposeDelegationOptions,
} from "./roundtable-delegation.util";
import {
  recordProposeEvent,
  writeDelegationAudit,
} from "./delegation-persist.util";
import { notifyDelegationCompleted } from "../employee-delivery/delegation-complete-hook";

/** 详情接口返回的事件条数上限。 */
const DETAIL_EVENT_LIMIT = 50;

/** 派发失败摘要落库长度上限（与迁移列 varchar(500) 同口径）。 */
const DISPATCH_ERROR_MAX_LENGTH = 500;

/**
 * 交接正文 / 期望产出落进编排 `contextSnapshot` 的长度上限（2KB 量级，按 UTF-16
 * 码元计）。
 *
 * 为什么不整段搬：`contextSnapshot` 是 jsonb，编排每个 node 运行取上下文都要反序列化
 * 一次；而 `handoff_note` 单行上限 4000 字符（全中文在 UTF-8 下约 12KB）。链深最多 3
 * 层，整段搬等于每次派发往里塞一份几 KB 到十几 KB 的文本，快照体积随链深和节点数
 * 相乘放大。而快照的用途是让执行侧**判断这是什么活、要不要继续往下派**，不是读完整
 * 简报——正文仍在 `employee_delegations.handoff_note`，凭 `delegationId` 可回查。
 *
 * 截断一律在尾部补 `…`：读到的人能立刻知道后面还有内容，不会把半句话当成全文。
 */
const HANDOFF_CONTEXT_MAX_LENGTH = 2048;

/** 归档联动写事件 / 决策备注的长度上限（与 DTO 的 2000 字符同口径）。 */
const CANCEL_NOTE_MAX_LENGTH = 2000;

/**
 * 在办委派背压上限默认值（X-7）：同一发起方在办（pending / accepted）委派数
 * 达到即拒。可由环境变量 `DELEGATION_BACKLOG_LIMIT` 或配置键 `delegation.backlogLimit`
 * 覆盖；非正整数回落默认值。
 */
const DEFAULT_DELEGATION_BACKLOG_LIMIT = 20;

/**
 * 把一段人写文本压到 `maxLength` 以内（含尾部 `…`）。
 *
 * 空白（含只有空格的串）归一为 `null` —— 调用方据此在快照里落 null 而不是 `""`，
 * 前端渲染"未填写"时不必再判空串。非空且未超长时按原样（已 trim）返回。
 */
export function truncateHandoff(
  text: string | null | undefined,
  maxLength = HANDOFF_CONTEXT_MAX_LENGTH,
): string | null {
  const value = (text ?? "").trim();
  if (value === "") return null;
  if (value.length <= maxLength) return value;
  return `${value.slice(0, Math.max(0, maxLength - 1))}…`;
}

/** 编排服务 / 运行时服务的跨模块令牌（惰性解析，避免静态 imports 成环）。 */
type OrchestrationServiceLike = {
  getGraph(id: string): Promise<{ version: number }>;
  startRun(
    graphId: string,
    dto: {
      graphVersion: number;
      rootWorkItemId: string;
      idempotencyKey: string;
      contextSnapshot?: Record<string, unknown>;
    },
  ): Promise<{ id: string; nodeRuns?: Array<{ id: string }> }>;
};

/**
 * 员工会话主体（`proposeAsEmployee` 的入参）。
 *
 * 形状刻意与 `agent/tools/delegate-tool.ts` 的 `DelegateSessionSubject` 同构，
 * 但本模块**不 import agent 模块**（方向相反：agent 侧依赖业务模块）：两边各自
 * 声明结构类型，靠结构兼容对接，避免 util/service 之间成环。
 */
export interface EmployeeDelegationSubject {
  /** 发起委派的员工（取自会话快照，不是模型参数）。 */
  employeeId: string;
  /** 会话背后的真人主键（审计 fromUserId / 撤回归属）。 */
  actorUserId: number;
}

const AUDIT_ACTIONS = {
  propose: "employee-delegation.propose",
  accept: "employee-delegation.accept",
  reject: "employee-delegation.reject",
  complete: "employee-delegation.complete",
  cancel: "employee-delegation.cancel",
  dispatch: "employee-delegation.dispatch",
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
    @Optional()
    private readonly config?: ConfigService | null,
    private readonly moduleRef?: ModuleRef,
  ) {}

  // ── 发起 ──────────────────────────────────────────────────────────────

  async propose(
    dto: CreateDelegationDto,
    user: AuthUser,
    options?: ProposeDelegationOptions,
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

    // ── 链路：root / depth / 链内回环（R71）───────────────────────────────
    // 先在本进程生成委派单 id：链根的 `rootId` 必须等于**自身 id**，而
    // `@PrimaryGeneratedColumn` 的值要等 INSERT 返回才知道；事后补一条 UPDATE
    // 既多一次往返，也会让 root_id 有一小段可见的 NULL 窗口（链内判重正读它）。
    const selfId = randomUUID();
    const parentDelegationId = this.normalizeOptionalId(dto.parentDelegationId);
    const ancestors = await this.loadChainAncestors(parentDelegationId);
    const parent = parentDelegationId
      ? (ancestors.get(parentDelegationId) ?? null)
      : null;
    if (parentDelegationId && !parent) {
      // 指定了一条不存在的父委派：fail-closed。静默退化成「自成一链」会让
      // parent_delegation_id 悬空、链根也跟着错。
      throw new AppError(ErrorCode.DELEGATION_NOT_FOUND, {
        delegationId: parentDelegationId,
      });
    }
    // 报错文案里的链根：链位置还没算出来，直接用父行的（父行可能是脏数据，故回落父自身）。
    const chainRootHint = parent ? (parent.rootId ?? parent.id) : selfId;
    let chain: DelegationChainPosition;
    try {
      chain = computeDelegationChain(
        selfId,
        parent,
        (id) => ancestors.get(id)?.parentDelegationId ?? null,
      );
    } catch (err: unknown) {
      if (err instanceof DelegationChainRuleError) {
        throw new AppError(err.code, {
          chainRootId: chainRootHint,
          depth: (parent?.depth ?? 0) + 1,
          maxDepth: MAX_DELEGATION_DEPTH,
        });
      }
      throw err;
    }
    // 链内回环：同一条链里同一 (from,to) 只允许出现一次。
    // 判重**排除 rejected / cancelled**——它们代表「这段交接没有发生」，不该永久
    // 占用链内位置，否则一次误发起就把同一条交接路永久锁死。
    if (parent) {
      const chainRows = await this.delegations.find({
        where: { rootId: chain.rootId },
      });
      const pairKey = delegationPairKey(chain.rootId, from.id, to.id);
      const duplicated = chainRows.some(
        (row) =>
          row.id !== selfId &&
          row.status !== "rejected" &&
          row.status !== "cancelled" &&
          delegationPairKey(
            row.rootId ?? row.id,
            row.fromEmployeeId,
            row.toEmployeeId,
          ) === pairKey,
      );
      if (duplicated) {
        throw new AppError(ErrorCode.DELEGATION_CHAIN_CYCLE, {
          chainRootId: chain.rootId,
        });
      }
    }

    const handoffNote = dto.handoffNote.trim();
    const title = dto.title.trim();
    // 在办背压闸（X-7）：计数与 INSERT 放进同一事务，避免两个并发请求同时读到
    // 未超限的存量、各自落库把在办数击穿上限；事务内 count 读的是本事务可见
    // 快照，CAS 之外的并发写在提交前不被计入。
    const backlogLimit = this.resolveBacklogLimit();
    let saved: EmployeeDelegation;
    await this.dataSource.transaction(async (m) => {
      const repo = m.getRepository(EmployeeDelegation);
      const openCount = await repo.count({
        where: {
          fromEmployeeId: from.id,
          status: In([...OPEN_DELEGATION_STATUSES]),
        },
      });
      if (openCount >= backlogLimit) {
        throw new AppError(ErrorCode.DELEGATION_BACKLOG_FULL, {
          limit: backlogLimit,
          count: openCount,
        });
      }
      // adr-026-exempt: 新建实体 INSERT（新主键首次落库），不覆盖任何既有行状态
      saved = repo.create({
        id: selfId,
        fromEmployeeId: from.id,
        toEmployeeId: to.id,
        fromUserId: user.id,
        // 链路位置：链根行 rootId === id、depth === 1。
        rootId: chain.rootId,
        depth: chain.depth,
        parentDelegationId: parent ? parent.id : null,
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
        ...buildProposeContextColumns(
          options,
          normalizeRoundtableLink(options?.roundtable),
        ),
      });
      saved = await repo.save(saved);
    });
    await recordProposeEvent(this.events, saved.id, user.id);
    await this.writeAudit(AUDIT_ACTIONS.propose, saved.id, user, {
      fromEmployeeId: saved.fromEmployeeId,
      toEmployeeId: saved.toEmployeeId,
      title: saved.title,
    });
    return this.getDetail(saved.id, user);
  }

  // ── 员工侧发起（Wave 34 · W34-3）───────────────────────────────────────

  /**
   * 员工会话发起的委派（`delegate_to_employee` 工具的唯一落库路径）。
   *
   * ## 与 `propose` 的关系：**不是**第二条路径
   *
   * 本方法只是一层薄壳：把 `fromEmployeeId` 换成**会话快照**里的员工，从库里取
   * 发起人的真身构造 `AuthUser`，然后原样调用 `propose`。链深上限、链内
   * `(from,to)` 回环、归档员工禁用、`assertCanPropose` 的 grant 判据全部沿用——
   * 复制一份校验等于给自己造第二个真相源，两份口径迟早漂移。
   *
   * ## 为什么从库里取真身，而不是构造一个 `role: USER` 的壳
   *
   * 员工会话里的用户就是**真实登录的那个用户**：`assertCanPropose` 对 ADMIN
   * 短路、`getDetail` 的可见性也看 role。若这里把 role 硬压成 USER，管理员在
   * 员工会话里发起委派会拿到「详情不可见」的错，而 REST 路径同样的人做同样的
   * 事是通的——同一个主体两套判定，是比越权更难查的 bug。
   *
   * 所以口径只有一条：**同一个真人，同一套判据**。工具不新增授权通道，也不削弱它。
   *
   * ## 身份来源不可协商
   *
   * `employeeId` 由调用方从 `session.contextJson` 取（`delegate-tool.ts` 里
   * `loadSessionEmployeeId`），模型参数里的任何员工 id 都不参与「谁在派」的判定。
   * 这里再挡一次空值：漏传时 fail-closed，绝不回落到 dto 里可能被塞进来的字段。
   */
  async proposeAsEmployee(
    dto: Omit<CreateDelegationDto, "fromEmployeeId">,
    subject: EmployeeDelegationSubject,
  ): Promise<DelegationDetailDto> {
    const fromEmployeeId = this.normalizeOptionalId(subject?.employeeId);
    if (!fromEmployeeId) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: "缺少员工主体，无法确定委派发起方",
      });
    }
    const actorUserId = Number(subject?.actorUserId);
    const actor =
      Number.isSafeInteger(actorUserId) && actorUserId > 0
        ? await this.dataSource.getRepository(User).findOne({
            where: { id: actorUserId },
          })
        : null;
    if (!actor || !actor.isActive) {
      // 会话主体指向不存在/已停用的账号：这不是模型能修的参数错，直接拒。
      throw new AppError(ErrorCode.INVALID_CREDENTIALS);
    }
    return this.propose(
      { ...dto, fromEmployeeId },
      {
        id: actor.id,
        username: actor.username,
        email: actor.email,
        role: actor.role,
        isActive: actor.isActive,
      },
    );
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
    if (query.parentDelegationId)
      qb.andWhere("d.parentDelegationId = :parentDelegationId", {
        parentDelegationId: query.parentDelegationId,
      });
    if (!this.isAdmin(user)) {
      const granted = await this.grantedEmployeeIds(user.id);
      const box = query.box ?? "all";
      if (box === "received") {
        // 收件箱：无 grant 员工时直接返回空页，不发 `IN ()` SQL。
        if (granted.size === 0) {
          return {
            data: [],
            total: 0,
            page,
            pageSize,
            summary: emptyDelegationSummary(),
          };
        }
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

    // 顶层汇总：同一过滤 + 可见性口径下的全量聚合，不随分页截断。
    const summary = await summarizeList(qb);

    qb.orderBy("d.createdAt", "DESC").addOrderBy("d.id", "DESC");
    qb.skip((page - 1) * pageSize).take(pageSize);

    const [rows, total] = await qb.getManyAndCount();
    const enriched = await this.enrich(rows, user);
    await attachChildSummaries(this.delegations, enriched);
    return { data: enriched, total, page, pageSize, summary };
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

    // 同事务原子性（W3-4）：CAS 抢占 → 建工作项 → 回写 workItemId → 状态事件，
    // 全部在同一 DB 事务内落库；任一步失败整体回滚，绝不留下 accepted 但无
    // workItem 的半截行。审计日志是旁路，提交后 fail-open 写。
    let workItemId: string;
    await this.dataSource.transaction(async (m: EntityManager) => {
      const cas = await m.getRepository(EmployeeDelegation).update(
        { id, status: "pending", version: row.version },
        {
          status: "accepted",
          decidedByUserId: user.id,
          decidedAt: new Date(),
          version: () => "version + 1",
          dispatchStatus: "pending_dispatch",
        },
      );
      if ((cas.affected ?? 0) === 0) {
        throw new AppError(ErrorCode.DELEGATION_INVALID_STATE, {
          status: row.status,
        });
      }

      const work = await this.workItems.create(
        {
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
        },
        m,
      );
      workItemId = work.row.id;

      await m
        .getRepository(EmployeeDelegation)
        // adr-026-exempt: 外层 accept 事务已用 status CAS 锁定委派行并刚创建工作项，回写 workItemId 一对一外键无并发抢写
        .update({ id }, { workItemId: workItemId });
      await this.recordEvent(
        m,
        id,
        user.id,
        "accept",
        "pending",
        "accepted",
        null,
      );
    });

    await this.writeAudit(AUDIT_ACTIONS.accept, id, user, { workItemId });
    // 事务提交后显式派发编排运行；失败如实落 dispatch_failed，不把 200 打成 500。
    await this.dispatch(id, user);
    return this.getDetail(id, user);
  }

  /**
   * 显式派发闭环（W3-4）：为已 accepted 的委派工作项在编排图上启动 run + 根
   * node_run，并把关联 id 回写到委派单。
   *
   * 幂等：CAS 只允许 `pending_dispatch` / `dispatch_failed` → `dispatching`；
   * 抢不到锁（正在派发 / 已派发）直接返回当前详情，不重复派发。
   *
   * 失败边界：编排服务缺席 / 目标图未配置 / startRun 抛错 → 落 `dispatch_failed`
   * + 脱敏摘要，可由 `POST :id/dispatch` 重试；不抛 500，DB 状态与返回详情一致。
   */
  async dispatch(id: string, user: AuthUser): Promise<DelegationDetailDto> {
    const row = await this.requireVisible(id, user);
    if (row.status !== "accepted") {
      throw new AppError(ErrorCode.DELEGATION_INVALID_STATE, {
        status: row.status,
      });
    }
    if (!row.workItemId) {
      // adr-026-exempt: 前置已校验 accepted 且缺少 workItemId 的确定性失败分支，写失败原因供重试，无并发状态机迁移
      await this.delegations.update(
        { id },
        {
          dispatchStatus: "dispatch_failed",
          dispatchLastError: "accepted 委派单缺少关联工作项，无法派发",
        },
      );
      return this.getDetail(id, user);
    }

    const claim = await this.delegations.update(
      {
        id,
        dispatchStatus: In(["pending_dispatch", "dispatch_failed"]),
      },
      { dispatchStatus: "dispatching" },
    );
    if ((claim.affected ?? 0) === 0) {
      // 已在派发或已派发：幂等返回当前详情，不抢占、不重复启动 run。
      return this.getDetail(id, user);
    }

    const orchestration = this.resolveOrchestration();
    const graphId = this.resolveDefaultGraphId();

    try {
      if (!orchestration) {
        throw new Error("编排服务未装配（OrchestrationService 不可用）");
      }
      if (!graphId) {
        throw new Error("未配置派发目标编排图（DELEGATION_DEFAULT_GRAPH_ID）");
      }
      const graph = await orchestration.getGraph(graphId);
      const run = await orchestration.startRun(graphId, {
        graphVersion: graph.version,
        rootWorkItemId: row.workItemId,
        idempotencyKey: `delegation:${row.id}`,
        contextSnapshot: {
          delegationId: row.id,
          employeeId: row.toEmployeeId,
          title: row.title,
          source: "delegation",
          // 链路位置：执行侧据此知道这一单在链里的深度，不再无脑往下派。
          chainRootId: row.rootId,
          chainDepth: row.depth,
          // 交接正文 / 期望产出按 2KB 截断（原因见 HANDOFF_CONTEXT_MAX_LENGTH）；
          // 正文全量仍留在 employee_delegations，凭 delegationId 回查。
          handoffNote: truncateHandoff(row.handoffNote),
          expectedOutcome: truncateHandoff(row.expectedOutcome),
        },
      });
      const nodeRunId = run.nodeRuns?.[0]?.id ?? null;
      // adr-026-exempt: 前置已完成 pending_dispatch/dispatch_failed→dispatching 条件 CAS 独占派发权，此处回写派发成功 runId
      await this.delegations.update(
        { id },
        {
          dispatchStatus: "dispatched",
          orchestrationRunId: run.id,
          nodeRunId,
          dispatchedAt: new Date(),
          dispatchLastError: null,
        },
      );
    } catch (err: unknown) {
      // P0：预算类拒绝必须说人话——「额度不够」不能被写成「系统出错」。
      // startRun 的 run 级闸 / fork 预留前的预算闸都抛既有
      // EMPLOYEE_BUDGET_EXHAUSTED(409)，params.reason 是稳定 code；其余异常沿用
      // 原来的脱敏摘要。
      const failure = err as {
        errorCode?: unknown;
        params?: Record<string, unknown> | null;
      } | null;
      const budgetReason =
        typeof failure?.params?.reason === "string"
          ? failure.params.reason
          : null;
      const message = this.truncateDispatchError(
        failure?.errorCode === ErrorCode.EMPLOYEE_BUDGET_EXHAUSTED
          ? `预算不足，本次派发未启动编排运行${budgetReason ? `（原因 ${budgetReason}）` : ""}：run 级额度不可用，请补充预算额度或调高上限后重试`
          : err instanceof Error
            ? err.message
            : String(err),
      );
      // adr-026-exempt: 前置 dispatching CAS 已独占派发权的 catch 分支，回写本次派发失败摘要，失败态可安全覆盖
      await this.delegations.update(
        { id },
        { dispatchStatus: "dispatch_failed", dispatchLastError: message },
      );
      this.logger.warn(`delegation dispatch failed id=${id}: ${message}`);
    }

    await this.writeAudit(AUDIT_ACTIONS.dispatch, id, user, {
      workItemId: row.workItemId,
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
      null,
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
      null,
      id,
      user.id,
      "complete",
      "accepted",
      "completed",
      trimmed,
    );
    await this.writeAudit(AUDIT_ACTIONS.complete, id, user, { note: trimmed });
    await notifyDelegationCompleted(this.moduleRef, id, this.logger);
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
    await this.recordEvent(
      null,
      id,
      user.id,
      "cancel",
      "pending",
      "cancelled",
      null,
    );
    await this.writeAudit(AUDIT_ACTIONS.cancel, id, user, {});
    return this.getDetail(id, user);
  }

  /**
   * 归档联动（供员工归档切片直接调用，**签名不要改**）：把该员工 pending /
   * accepted 的委派全部置 `cancelled`，返回**实际迁移**的行数。
   *
   * 口径与取舍：
   *  - **双向收口**：既是接收方（to：收件箱里没人干了）也是发起方（from：人已走，
   *    无法再为结果负责）。只收一侧会留下一半「挂在一具尸体上」的委派；
   *  - **handoffNote / expectedOutcome 原样保留**：归档要收掉的是「还会不会被执行」，
   *    不是「当时交代了什么」。正文是事后复盘与交接审计的唯一凭据，抹掉等于把历史
   *    改成没发生过；这里从不写这两列，故无需任何"备份"动作；
   *  - 每行写一条 `cancel` 事件（note = 原因），**不写审计**：本方法没有真人
   *    actor，`audit_logs` 的发起人字段无处安放（归档动作自身的审计由调用侧负责）；
   *  - **幂等**：只挑 pending/accepted，重复调用第二次命中 0 行、返回 0；逐行 CAS
   *    带 `version`，与并发的 accept/cancel 只有一方能改成功（另一方 affected=0，
   *    不计入返回值）。
   */
  async cancelForArchivedEmployee(
    employeeId: string,
    reason: string,
  ): Promise<number> {
    const target = this.normalizeOptionalId(employeeId);
    if (!target) return 0;

    const [inbound, outbound] = await Promise.all([
      this.delegations.find({
        where: {
          toEmployeeId: target,
          status: In<DelegationStatus>(["pending", "accepted"]),
        },
      }),
      this.delegations.find({
        where: {
          fromEmployeeId: target,
          status: In<DelegationStatus>(["pending", "accepted"]),
        },
      }),
    ]);
    // 按 id 去重：DB CHECK 已禁止 from = to，这里只是防御脏数据，避免同一行被写两次事件。
    const rows = new Map<string, EmployeeDelegation>();
    for (const row of [...inbound, ...outbound]) rows.set(row.id, row);
    if (rows.size === 0) return 0;

    const note =
      truncateHandoff(reason, CANCEL_NOTE_MAX_LENGTH) ??
      "员工已归档，委派自动撤回";

    let cancelled = 0;
    for (const row of rows.values()) {
      const cas = await this.delegations.update(
        { id: row.id, status: row.status, version: row.version },
        {
          status: "cancelled",
          decidedAt: new Date(),
          version: () => "version + 1",
        },
      );
      if ((cas.affected ?? 0) === 0) continue;
      await this.recordEvent(
        null,
        row.id,
        null,
        "cancel",
        row.status,
        "cancelled",
        note,
      );
      cancelled += 1;
    }
    return cancelled;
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

    return rows.map((r): DelegationResponseDto => ({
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
      dispatchStatus: r.dispatchStatus,
      orchestrationRunId: r.orchestrationRunId,
      nodeRunId: r.nodeRunId,
      dispatchedAt: r.dispatchedAt,
      dispatchLastError: r.dispatchLastError,
      decidedByUserId: r.decidedByUserId,
      decidedAt: r.decidedAt,
      rejectReason: r.rejectReason,
      returnReason: r.returnReason,
      dueAt: r.dueAt,
      // 链路三列：链根/层级/父单，客户端据此渲染链路与判断可否继续下派。
      rootId: r.rootId,
      depth: r.depth,
      parentDelegationId: r.parentDelegationId,
      // W59：圆桌来源（普通委派为 null）；委派端据此跳回圆桌。
      roundtableProjectId: r.roundtableProjectId ?? null,
      roundtableRoomId: r.roundtableRoomId ?? null,
      roundtableTurnId: r.roundtableTurnId ?? null,
      roundtableActionItemId: r.roundtableActionItemId ?? null,
      // 子单汇总仅在列表读面挂载（attachChildSummaries）；详情路径默认 null。
      childSummary: null,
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
    manager: EntityManager | null,
    delegationId: string,
    actorUserId: number | null,
    action: DelegationEventAction,
    fromStatus: string | null,
    toStatus: string | null,
    note: string | null,
  ): Promise<void> {
    const repo = manager?.getRepository(EmployeeDelegationEvent) ?? this.events;
    await repo.save(
      repo.create({
        delegationId,
        actorUserId,
        action,
        fromStatus,
        toStatus,
        note,
      }),
    );
  }

  /** 跨模块惰性解析编排服务（ModuleRef 严格关闭，缺席返回 null，不静态 imports 成环）。 */
  private resolveOrchestration(): OrchestrationServiceLike | null {
    if (!this.moduleRef) return null;
    try {
      return (
        this.moduleRef.get<OrchestrationServiceLike>(OrchestrationService, {
          strict: false,
        }) ?? null
      );
    } catch {
      return null;
    }
  }

  /** 委派派发目标编排图 id：配置键 `delegation.defaultGraphId`，回退 env `DELEGATION_DEFAULT_GRAPH_ID`。 */
  private resolveDefaultGraphId(): string | null {
    const configured =
      this.config?.get<string>("delegation.defaultGraphId") ??
      getEnvVar("DELEGATION_DEFAULT_GRAPH_ID");
    return typeof configured === "string" && configured.trim() !== ""
      ? configured.trim()
      : null;
  }

  /**
   * 在办委派背压上限：配置键 `delegation.backlogLimit`，回退 env
   * `DELEGATION_BACKLOG_LIMIT`；非正整数回落默认值 `DEFAULT_DELEGATION_BACKLOG_LIMIT`。
   */
  private resolveBacklogLimit(): number {
    const configured =
      this.config?.get<number | string>("delegation.backlogLimit") ??
      getEnvVar("DELEGATION_BACKLOG_LIMIT");
    const parsed = Number(configured);
    return Number.isSafeInteger(parsed) && parsed > 0
      ? parsed
      : DEFAULT_DELEGATION_BACKLOG_LIMIT;
  }

  /**
   * 向上加载父链（最多 `MAX_DELEGATION_WALK_STEPS` 跳），返回 id → 链节点。
   *
   * 一次发起派生的实际查询数 = 链深（≤ `MAX_DELEGATION_DEPTH`），因为到了业务
   * 上限就没人会再往深处发起；`ancestors.has` 提前 break 让脏数据成环不至于真的
   * 走满 64 跳——环的判定交给 `computeDelegationChain` 的 `assertNoChainCycle`，
   * 那里会因为"已访问节点再次出现"抛 `DELEGATION_CHAIN_CYCLE`。
   */
  private async loadChainAncestors(
    parentDelegationId: string | null,
  ): Promise<Map<string, DelegationChainNode>> {
    const ancestors = new Map<string, DelegationChainNode>();
    let cursor = parentDelegationId;
    let steps = 0;
    while (cursor && steps < MAX_DELEGATION_WALK_STEPS) {
      if (ancestors.has(cursor)) break;
      const row = await this.delegations.findOne({ where: { id: cursor } });
      if (!row) break;
      ancestors.set(row.id, {
        id: row.id,
        parentDelegationId: row.parentDelegationId,
        rootId: row.rootId,
        depth: row.depth,
        status: row.status,
      });
      cursor = row.parentDelegationId;
      steps += 1;
    }
    return ancestors;
  }

  /** 可选 id 入参归一：`null` / `undefined` / 空白串一律视为「没传」。 */
  private normalizeOptionalId(value: string | null | undefined): string | null {
    if (typeof value !== "string") return null;
    const trimmed = value.trim();
    return trimmed === "" ? null : trimmed;
  }

  private truncateDispatchError(message: string): string {
    return message.length > DISPATCH_ERROR_MAX_LENGTH
      ? `${message.slice(0, DISPATCH_ERROR_MAX_LENGTH - 1)}…`
      : message;
  }

  private async writeAudit(
    action: string,
    delegationId: string,
    user: AuthUser,
    detail: Record<string, unknown>,
  ): Promise<void> {
    await writeDelegationAudit(
      this.audit,
      this.logger,
      action,
      delegationId,
      user,
      detail,
    );
  }

  /** 机器主体（API Key）不开放委派面：控制器层先拦截。 */
  static requireHuman(user: AuthUser): AuthUser {
    if (isApiKeyUser(user)) {
      throw new AppError(ErrorCode.INVALID_CREDENTIALS);
    }
    return user;
  }
}
