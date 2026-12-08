import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
  Optional,
} from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository, Not } from "typeorm";
import { Employee } from "./entities/employee.entity";
import {
  EmployeeVersion,
  EmployeeVersionStatus,
} from "./entities/employee-version.entity";
import { AuditService } from "../audit/audit.service";
import { AuthUser } from "../../common/interfaces/auth-user.interface";
import { EmployeeTriggerService } from "./trigger/employee-trigger.service";
import {
  CreateEmployeeVersionDto,
  UpdateEmployeeVersionDto,
} from "./dto/employee.dto";

/**
 * 切片 A：员工版本 CRUD + 发布流程。
 *
 * 发布语义（任务书 §2.4，固定）：
 *  1. 只有 `draft` 可发布；发布后该版本 `published`；
 *  2. 同员工旧的 `published` 版本置 `deprecated`；
 *  3. 员工 `current_version_id` 指向新版本、`status='published'`；
 *  4. 写审计 `employee.version.publish`。
 *
 * 切片 B 之后只在本服务的 publish 分支插入「触发器同步」：发布私有方法
 * `publishVersion` 按 ① 版本状态 → ② 旧版本 deprecated → ③ 员工指针/状态
 * → ④ 审计 分步落地，触发器同步插在状态切换之后（见方法内 SLICE-B HOOK 标注）。
 */
@Injectable()
export class EmployeeVersionService {
  private readonly logger = new Logger(EmployeeVersionService.name);

  constructor(
    @InjectRepository(EmployeeVersion)
    private readonly versionRepo: Repository<EmployeeVersion>,
    @InjectRepository(Employee)
    private readonly employeeRepo: Repository<Employee>,
    @Optional()
    private readonly audit: AuditService | null = null,
    // 必填：触发器同步是发布流程的业务副作用，漏接线必须在装配期报错，
    // 不允许静默 no-op（与审计这种 best-effort 日志依赖区分开）。
    private readonly triggerSync: EmployeeTriggerService,
  ) {}

  /** 版本列表（版本号倒序）。 */
  async listVersions(employeeId: string): Promise<EmployeeVersion[]> {
    await this.requireEmployee(employeeId);
    return this.versionRepo.find({
      where: { employeeId },
      order: { version: "DESC" },
    });
  }

  async findVersion(employeeId: string, vid: string): Promise<EmployeeVersion> {
    const version = await this.versionRepo.findOne({
      where: { id: vid, employeeId },
    });
    if (!version) throw new NotFoundException(`版本 ${vid} 不存在`);
    return version;
  }

  /** 创建草稿版本，version 自动 +1；归档员工不可再建版本。 */
  async createDraft(
    employeeId: string,
    dto: CreateEmployeeVersionDto,
    user?: AuthUser | null,
  ): Promise<EmployeeVersion> {
    const employee = await this.requireEmployee(employeeId);
    if (employee.status === "archived") {
      throw new BadRequestException("已归档的员工不可再创建版本");
    }

    const maxVersion = await this.versionRepo.maximum("version", {
      employeeId,
    });
    const version = (maxVersion ?? 0) + 1;

    const draft = this.versionRepo.create({
      employeeId,
      version,
      personaPrompt: dto.personaPrompt ?? null,
      capabilitySet: dto.capabilitySet ?? [],
      memoryPolicy: dto.memoryPolicy ?? {},
      triggerConfig: dto.triggerConfig ?? [],
      approvalPolicy: dto.approvalPolicy ?? {},
      changelog: dto.changelog ?? null,
      status: "draft",
      createdBy: user?.username ?? null,
    });
    return this.versionRepo.save(draft);
  }

  /** 仅 draft 版本可改；非 draft PATCH 返回业务错误。 */
  async updateDraft(
    employeeId: string,
    vid: string,
    dto: UpdateEmployeeVersionDto,
  ): Promise<EmployeeVersion> {
    const version = await this.findVersion(employeeId, vid);
    if (version.status !== "draft") {
      throw new BadRequestException("仅草稿版本可编辑");
    }

    const patch: Partial<EmployeeVersion> = {};
    if (dto.personaPrompt !== undefined)
      patch.personaPrompt = dto.personaPrompt ?? null;
    if (dto.capabilitySet !== undefined)
      patch.capabilitySet = dto.capabilitySet ?? [];
    if (dto.memoryPolicy !== undefined)
      patch.memoryPolicy = dto.memoryPolicy ?? {};
    if (dto.triggerConfig !== undefined)
      patch.triggerConfig = dto.triggerConfig ?? [];
    if (dto.approvalPolicy !== undefined)
      patch.approvalPolicy = dto.approvalPolicy ?? {};
    if (dto.changelog !== undefined) patch.changelog = dto.changelog ?? null;

    await this.versionRepo.update({ id: vid }, patch);
    return this.findVersion(employeeId, vid);
  }

  /** 发布草稿版本。 */
  async publish(
    employeeId: string,
    vid: string,
    user?: AuthUser | null,
  ): Promise<EmployeeVersion> {
    const employee = await this.requireEmployee(employeeId);
    const version = await this.findVersion(employeeId, vid);
    if (version.status !== "draft") {
      throw new BadRequestException("仅草稿版本可发布");
    }
    await this.publishVersion(employee, version, user);
    return this.findVersion(employeeId, vid);
  }

  /**
   * 发布落地步骤（切片 B 插桩边界）。
   *
   * 顺序：
   *  ① 新版本置 `published`（记录操作人 / 发布时刻）；
   *  ② 同员工其余 `published` 版本置 `deprecated`（排除新版本自身）；
   *  ③ 员工 `current_version_id` 指向新版本、`status='published'`；
   *  ④ 写审计 `employee.version.publish`。
   *
   * SLICE-B HOOK：触发器同步（停用旧触发器 → 按新版本 `trigger_config` 插入
   * 新行）插在 ②/③ 之后、④ 审计之前；切片 B 只在本方法内追加调用，不改
   * ①②③ 的状态语义。
   */
  private async publishVersion(
    employee: Employee,
    version: EmployeeVersion,
    user?: AuthUser | null,
  ): Promise<void> {
    const now = new Date();

    // ① 新版本置 published
    await this.versionRepo.update(
      { id: version.id },
      {
        status: "published",
        publishedBy: user?.username ?? null,
        publishedAt: now,
      },
    );

    // ② 旧 published 版本置 deprecated（排除刚发布的新版本）
    await this.versionRepo.update(
      { employeeId: employee.id, status: "published", id: Not(version.id) },
      { status: "deprecated" as EmployeeVersionStatus },
    );

    // ③ 员工指针与状态
    await this.employeeRepo.update(
      { id: employee.id },
      {
        currentVersionId: version.id,
        status: "published",
        publishedBy: user?.username ?? null,
        publishedAt: now,
      },
    );

    // SLICE-B HOOK：触发器同步（停用旧触发器 → 按新版本 trigger_config 插入
    // 新行）。位置在 ②/③ 状态切换之后、④ 审计之前；不改 ①②③ 的状态语义。
    await this.triggerSync.syncTriggers(employee, version);

    // ④ 审计
    await this.writeAudit({
      userId: user?.id,
      username: user?.username,
      action: "employee.version.publish",
      resourceId: version.id,
      detail: { employeeId: employee.id, version: version.version },
    });
  }

  private async requireEmployee(employeeId: string): Promise<Employee> {
    const employee = await this.employeeRepo.findOne({
      where: { id: employeeId },
    });
    if (!employee) throw new NotFoundException(`员工 ${employeeId} 不存在`);
    return employee;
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
