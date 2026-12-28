import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import {
  DataSource,
  EntityManager,
  Repository,
  FindOptionsWhere,
  In,
  Not,
} from "typeorm";
import {
  Employee,
  EmployeeGrade,
  EmployeeStatus,
} from "./entities/employee.entity";
import { EmployeeVersion } from "./entities/employee-version.entity";
import { EmployeeTrigger } from "./entities/employee-trigger.entity";
import { AuditService } from "../audit/audit.service";
import { AuthUser } from "../../common/interfaces/auth-user.interface";
import { AppError } from "../../common/errors/app-error";
import { ErrorCode } from "../../common/errors/error-codes";
import { CreateEmployeeDto, UpdateEmployeeDto } from "./dto/employee.dto";
import {
  MAX_ORG_DEPTH,
  MAX_ORG_WALK_STEPS,
  OrgTreeRuleError,
  assertNoCycle,
  buildOrgTree,
  depthOf,
  type OrgTree,
} from "./org-tree.util";
import {
  clampPage,
  clampPageSize,
} from "../../common/utils/pagination-bounds.util";
import { EmployeeOffboardingService } from "./offboarding/employee-offboarding.service";

/**
 * 组织结构写串行化锁（事务级 advisory lock）。
 *
 * manager/grade 变更频率低，但环/深度校验要读「别人家的链」：仅锁被更新员工
 * 行无法阻止 `A.manager=B` 与 `B.manager=A` 两个事务各自通过校验后同时提交。
 * 全局同一把锁让所有组织变更串行，跨员工环检测因此无竞态；
 * `pg_advisory_xact_lock` 随事务提交/回滚自动释放。
 */
export const EMPLOYEE_ORG_ADVISORY_LOCK_SQL =
  "SELECT pg_advisory_xact_lock(hashtext($1)::bigint)";

/** 与 {@link EMPLOYEE_ORG_ADVISORY_LOCK_SQL} 配对的锁键。 */
const EMPLOYEE_ORG_LOCK_KEY = "employee.org.mutation";

/** 列表行内嵌的轻量当前版本引用（与详情全量快照区分）。 */
interface CurrentVersionRef {
  id: string;
  version: number;
  status: string;
}

type EmployeeWithRef = Employee & { currentVersion?: CurrentVersionRef | null };

/**
 * 切片 A：员工实体 CRUD。版本发布流程在 EmployeeVersionService。
 *
 * 审计走 @Optional 注入（既有 service 先例）：单测装配缺席时降级为仅日志，
 * 主链不因审计故障中断。
 */
@Injectable()
export class EmployeeService {
  private readonly logger = new Logger(EmployeeService.name);

  constructor(
    @InjectRepository(Employee)
    private readonly repo: Repository<Employee>,
    @InjectRepository(EmployeeVersion)
    private readonly versionRepo: Repository<EmployeeVersion>,
    @InjectRepository(EmployeeTrigger)
    private readonly triggerRepo: Repository<EmployeeTrigger>,
    /** P3-A：组织写事务（advisory lock + 行锁）必须与校验同事务。 */
    private readonly dataSource: DataSource,
    @Optional()
    private readonly audit: AuditService | null = null,
    /**
     * 归档停机（值守章程 / 未决请示 / 未收尾委派）的跨域副作用收口。
     *
     * `@Optional`：既有单测直装与裁剪装配缺席时降级为 warn + 跳过，归档主链
     * 不因停机面缺席而中断；生产装配点在 EmployeeModule.providers（lead 收口）。
     * 参数放在末位且带默认值——既有 4 参构造调用点因此不用改。
     */
    @Optional()
    private readonly offboarding: EmployeeOffboardingService | null = null,
  ) {}

  /**
   * 员工分页列表。
   *
   * 本方法不做角色判定：ADMIN / 非 ADMIN 的字段投影选择在 controller
   * （`EmployeePickerItemDto` 窄投影），避免 service 出现第二份鉴权真源。
   */
  async findAll(opts: {
    projectId?: string;
    status?: string;
    page?: number;
    pageSize?: number;
  }): Promise<{
    data: EmployeeWithRef[];
    total: number;
    page: number;
    pageSize: number;
  }> {
    const page = clampPage(opts.page);
    const pageSize = clampPageSize(opts.pageSize);
    const where: FindOptionsWhere<Employee> = {};
    if (opts.projectId) where.projectId = opts.projectId;
    if (opts.status) where.status = opts.status as EmployeeStatus;

    const [rows, total] = await this.repo.findAndCount({
      where,
      order: { createdAt: "DESC" },
      skip: (page - 1) * pageSize,
      take: pageSize,
    });
    await this.attachCurrentVersion(rows);
    return { data: rows, total, page, pageSize };
  }

  /**
   * 列表批量回填当前版本轻量快照（D1，避免 N+1）：
   * 先收集当页非空 currentVersionId 集合，一次 `IN` 查询版本表再回填；
   * 未发布（currentVersionId 为空）或版本已被删/查不到时降级为 null，不抛。
   */
  private async attachCurrentVersion(employees: Employee[]): Promise<void> {
    const refs = employees as EmployeeWithRef[];
    const ids = [
      ...new Set(
        refs.map((e) => e.currentVersionId).filter((x): x is string => !!x),
      ),
    ];
    if (ids.length === 0) {
      for (const e of refs) e.currentVersion = null;
      return;
    }

    const versions = await this.versionRepo.find({
      where: { id: In(ids) },
    });
    const byId = new Map<string, CurrentVersionRef>(
      versions.map((v) => [
        v.id,
        { id: v.id, version: v.version, status: v.status },
      ]),
    );
    for (const e of refs) {
      e.currentVersion = e.currentVersionId
        ? (byId.get(e.currentVersionId) ?? null)
        : null;
    }
  }

  async findById(id: string): Promise<Employee> {
    const employee = await this.repo.findOne({ where: { id } });
    if (!employee)
      throw new AppError(ErrorCode.EMPLOYEE_NOT_FOUND, { employeeId: id });
    return employee;
  }

  /**
   * 全量组织树（只读）：扁平节点 + 根节点 id。
   *
   * 不做权限裁剪——收窄在路由层：`GET /employees/org-tree` 是 `@Roles(ADMIN)`（P0，
   * r72 §6.2 第 2 条）。本方法的消费者只有 ADMIN 页面（`EmployeeOrgTab`、
   * `CockpitPage` 的 `OrgPanel`），因此这里保持「全量」语义，不引入第二套裁剪口径。
   */
  async getOrgTree(): Promise<OrgTree> {
    const employees = await this.repo.find({
      order: { grade: "DESC", name: "ASC", id: "ASC" },
    });
    return buildOrgTree(employees);
  }

  /**
   * 某员工的直接下级（`managerId = :id`）；员工不存在仍 404。
   *
   * 收窄同样在路由层：`GET /employees/:id/reports` 是 `@Roles(ADMIN)`（P0）。
   */
  async listReports(employeeId: string): Promise<Employee[]> {
    await this.findById(employeeId);
    return this.repo.find({
      where: { managerId: employeeId },
      order: { grade: "DESC", name: "ASC", id: "ASC" },
    });
  }

  async create(
    dto: CreateEmployeeDto,
    user?: AuthUser | null,
  ): Promise<Employee> {
    const grade = this.assertGrade(dto.grade ?? "L1");
    const managerId = dto.managerId ?? null;
    const saved = await this.dataSource.transaction(async (manager) => {
      await this.acquireOrgLock(manager);
      if (managerId !== null) {
        await this.validateManagerAssignment(manager, null, managerId);
      }
      const employees = manager.getRepository(Employee);
      const employee = employees.create({
        name: dto.name,
        title: dto.title ?? null,
        avatar: dto.avatar ?? null,
        projectId: dto.projectId ?? null,
        managerId,
        grade,
        status: "draft",
        createdBy: user?.username ?? null,
      });
      return employees.save(employee);
    });
    await this.writeAudit({
      userId: user?.id,
      username: user?.username,
      action: "employee.create",
      resourceId: saved.id,
      detail: { name: saved.name },
    });
    return saved;
  }

  async update(id: string, dto: UpdateEmployeeDto): Promise<Employee> {
    const requestedGrade =
      dto.grade === undefined ? undefined : this.assertGrade(dto.grade);
    const updated = await this.dataSource.transaction(async (manager) => {
      await this.acquireOrgLock(manager);
      const employees = manager.getRepository(Employee);
      // 同员工并发写串行化：锁行后再读，环/深度校验都基于锁内快照。
      const employee = await employees.findOne({
        where: { id },
        lock: { mode: "pessimistic_write" },
      });
      if (!employee) {
        throw new AppError(ErrorCode.EMPLOYEE_NOT_FOUND, { employeeId: id });
      }

      // 规则 6：L2 → L1 且仍有直接下级 → 409（必须在本事务内数行）。
      if (
        requestedGrade === "L1" &&
        employee.grade === "L2" &&
        (await employees.count({ where: { managerId: id } })) > 0
      ) {
        throw new AppError(ErrorCode.EMPLOYEE_GRADE_HAS_REPORTS, {
          employeeId: id,
        });
      }

      // 规则 1/2/3/4/5：只在显式改主管时校验（managerId: null = 清空主管）。
      if (dto.managerId !== undefined) {
        const nextManagerId = dto.managerId ?? null;
        if (nextManagerId === id) {
          throw new AppError(ErrorCode.EMPLOYEE_MANAGER_SELF, {
            employeeId: id,
          });
        }
        if (nextManagerId !== null) {
          await this.validateManagerAssignment(manager, id, nextManagerId);
        }
      }

      const patch: Partial<Employee> = {};
      if (dto.name !== undefined) patch.name = dto.name;
      if (dto.title !== undefined) patch.title = dto.title ?? null;
      if (dto.avatar !== undefined) patch.avatar = dto.avatar ?? null;
      if (dto.projectId !== undefined) patch.projectId = dto.projectId ?? null;
      if (dto.managerId !== undefined) patch.managerId = dto.managerId ?? null;
      if (requestedGrade !== undefined) patch.grade = requestedGrade;
      // ADR-026：把读取时刻的状态带进 WHERE，避免并发归档/状态切换被旧快照覆盖。
      const result = await employees.update(
        { id, status: employee.status },
        patch,
      );
      if (!result.affected) {
        this.logger.warn(
          `employee ${id} update skipped: status changed concurrently ` +
            `(expected ${employee.status})`,
        );
      }
      return employees.findOne({ where: { id } });
    });
    if (!updated) {
      throw new AppError(ErrorCode.EMPLOYEE_NOT_FOUND, { employeeId: id });
    }
    return updated;
  }

  /** 级别值域兜底（DTO `@IsIn` 之外的内部调用面 fail-closed）。 */
  private assertGrade(grade: unknown): EmployeeGrade {
    if (grade === "L1" || grade === "L2") return grade;
    throw new AppError(ErrorCode.EMPLOYEE_GRADE_INVALID, {
      grade: typeof grade === "string" ? grade : String(grade),
    });
  }

  /** 组织写事务统一入口：先拿全局 advisory 锁，再执行校验/写入。 */
  private async acquireOrgLock(manager: EntityManager): Promise<void> {
    await manager.query(EMPLOYEE_ORG_ADVISORY_LOCK_SQL, [
      EMPLOYEE_ORG_LOCK_KEY,
    ]);
  }

  /**
   * 校验「把 selfId 的 manager 设为 managerId」：
   * 主管存在（404 EMPLOYEE_NOT_FOUND，参数 managerId）→ 未归档 →
   * L2 主管 → 无环 → 深度 ≤3。逐级 `FOR UPDATE` 锁住链上员工行，配合全局
   * advisory 锁保证校验与写入同一快照。
   */
  private async validateManagerAssignment(
    manager: EntityManager,
    selfId: string | null,
    managerId: string,
  ): Promise<void> {
    const employees = manager.getRepository(Employee);
    /** 已锁定节点 → manager_id；null 表示链顶。 */
    const chain = new Map<string, string | null>();
    let current: string | null = managerId;
    let steps = 0;
    while (current !== null && steps < MAX_ORG_WALK_STEPS) {
      if (chain.has(current)) break; // 脏数据环：交给 assertNoCycle 判定
      const row = await employees.findOne({
        where: { id: current },
        lock: { mode: "pessimistic_write" },
      });
      if (!row) {
        throw new AppError(ErrorCode.EMPLOYEE_MANAGER_NOT_FOUND, {
          managerId: current,
        });
      }
      if (steps === 0) {
        if (row.status === "archived") {
          throw new AppError(ErrorCode.EMPLOYEE_MANAGER_ARCHIVED, {
            managerId: current,
          });
        }
        if (row.grade !== "L2") {
          throw new AppError(ErrorCode.EMPLOYEE_MANAGER_NOT_SUPERVISOR, {
            managerId: current,
          });
        }
      }
      chain.set(current, row.managerId);
      current = row.managerId;
      steps += 1;
    }

    const lookup = (nodeId: string): string | null => chain.get(nodeId) ?? null;
    const subjectId = selfId ?? "__new_employee__";
    try {
      assertNoCycle(subjectId, managerId, lookup);
      depthOf(subjectId, managerId, lookup, MAX_ORG_DEPTH, MAX_ORG_WALK_STEPS);
    } catch (err) {
      if (!(err instanceof OrgTreeRuleError)) throw err;
      if (err.code === "EMPLOYEE_MANAGER_CYCLE") {
        throw new AppError(ErrorCode.EMPLOYEE_MANAGER_CYCLE, { managerId });
      }
      throw new AppError(ErrorCode.EMPLOYEE_ORG_DEPTH_EXCEEDED, {
        managerId,
        maxDepth: MAX_ORG_DEPTH,
      });
    }
  }

  async archive(id: string, user?: AuthUser | null): Promise<Employee> {
    await this.findById(id);
    // ADR-026：条件写只对「尚未归档」的行生效；重复归档命中 0 行属幂等成功。
    const result = await this.repo.update(
      { id, status: Not("archived") },
      { status: "archived" },
    );
    if (!result.affected) {
      this.logger.debug(
        `employee ${id} already archived; archive update skipped`,
      );
    }
    // D2：归档即停用该员工全部启用中的触发器（不删行，保留审计痕迹；幂等，
    // 重复归档时 enabled=true 条件不命中任何行，不报错）。
    await this.triggerRepo.update(
      { employeeId: id, enabled: true },
      { enabled: false },
    );
    // 归档停机（本切片）：值守章程 / 未决请示 / 未收尾委派。放在条件写之后，
    // 「重复归档」时三步谓词都命中 0 行，不会重复写委派事件。
    await this.stopEmployeeSurfaces(id);
    await this.writeAudit({
      userId: user?.id,
      username: user?.username,
      action: "employee.archive",
      resourceId: id,
      detail: { status: "archived" },
    });
    return this.findById(id);
  }

  /**
   * 归档停机串联：把「停机面」委派给 EmployeeOffboardingService。
   *
   * 失败只 warn 不抛：`status = 'archived'` 与触发器停用已经落库，此刻抛错会让
   * 调用方看到 500 却实际归档成功，误判成「可重试」而覆盖真实错误。停机事务
   * 回滚时的兜底是 EmployeeDutyRunnerService 的 `e.status = 'published'` 过滤
   * （防御性双保险）——归档员工照样不会被扫到。
   */
  private async stopEmployeeSurfaces(id: string): Promise<void> {
    if (!this.offboarding) {
      this.logger.warn(
        `EmployeeOffboardingService not wired: employee ${id} archived without ` +
          "duty/decision/delegation stop (charters stay enabled until manual cleanup)",
      );
      return;
    }
    try {
      const result = await this.offboarding.onArchive(id);
      this.logger.debug(
        `employee ${id} offboarding applied: charters=${result.chartersDisabled} ` +
          `decisions=${result.decisionsMarkedNeedsHuman} ` +
          `delegations=${result.delegationsCancelled} ` +
          `events=${result.delegationEventsAppended}`,
      );
    } catch (err: unknown) {
      this.logger.warn(
        `employee ${id} offboarding failed (main chain keeps archived): ` +
          (err instanceof Error ? err.message : String(err)),
      );
    }
  }

  private async writeAudit(payload: {
    userId?: number;
    username?: string;
    action: string;
    resourceId: string;
    detail?: Record<string, unknown>;
  }): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log({
        userId: payload.userId,
        username: payload.username,
        action: payload.action,
        resource: "employee",
        resourceId: payload.resourceId,
        detail: payload.detail as Record<string, any>,
      });
    } catch (err: unknown) {
      this.logger.warn(
        `Audit write failed for ${payload.action}: ` +
          (err instanceof Error ? err.message : String(err)),
      );
    }
  }
}
