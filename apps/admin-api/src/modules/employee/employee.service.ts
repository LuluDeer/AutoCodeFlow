import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository, FindOptionsWhere, In, Not } from "typeorm";
import { Employee, EmployeeStatus } from "./entities/employee.entity";
import { EmployeeVersion } from "./entities/employee-version.entity";
import { EmployeeTrigger } from "./entities/employee-trigger.entity";
import { AuditService } from "../audit/audit.service";
import { AuthUser } from "../../common/interfaces/auth-user.interface";
import { AppError } from "../../common/errors/app-error";
import { ErrorCode } from "../../common/errors/error-codes";
import { CreateEmployeeDto, UpdateEmployeeDto } from "./dto/employee.dto";
import {
  clampPage,
  clampPageSize,
} from "../../common/utils/pagination-bounds.util";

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
    @Optional()
    private readonly audit: AuditService | null = null,
  ) {}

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

  async create(
    dto: CreateEmployeeDto,
    user?: AuthUser | null,
  ): Promise<Employee> {
    const employee = this.repo.create({
      name: dto.name,
      title: dto.title ?? null,
      avatar: dto.avatar ?? null,
      projectId: dto.projectId ?? null,
      status: "draft",
      createdBy: user?.username ?? null,
    });
    const saved = await this.repo.save(employee);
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
    const employee = await this.findById(id);
    const patch: Partial<Employee> = {};
    if (dto.name !== undefined) patch.name = dto.name;
    if (dto.title !== undefined) patch.title = dto.title ?? null;
    if (dto.avatar !== undefined) patch.avatar = dto.avatar ?? null;
    if (dto.projectId !== undefined) patch.projectId = dto.projectId ?? null;
    // ADR-026：把读取时刻的状态带进 WHERE，避免并发归档/状态切换被旧快照覆盖。
    const result = await this.repo.update(
      { id, status: employee.status },
      patch,
    );
    if (!result.affected) {
      this.logger.warn(
        `employee ${id} update skipped: status changed concurrently ` +
          `(expected ${employee.status})`,
      );
    }
    return this.findById(id);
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
    await this.writeAudit({
      userId: user?.id,
      username: user?.username,
      action: "employee.archive",
      resourceId: id,
      detail: { status: "archived" },
    });
    return this.findById(id);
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
