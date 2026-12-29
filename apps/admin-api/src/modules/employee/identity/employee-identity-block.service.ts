import { Injectable, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import type { Repository } from "typeorm";

import { ProjectMember } from "../../project/entities/project-member.entity";
import { Employee } from "../entities/employee.entity";
import { EmployeeGrant } from "../entities/employee-grant.entity";
import {
  buildEmployeeIdentityBlock,
  deriveEmployeeParticipantId,
  evaluateEmployeeIdentityAccess,
  failedEmployeeIdentityResult,
  normalizeOwnerUserId,
  type EmployeeIdentityOwnerContext,
  type EmployeeIdentityPromptResult,
} from "./employee-identity-block";

/**
 * R16 净室：员工会话 typed 身份块解析服务。
 *
 * 只读：不改 employee / employee_version 的既有 DDL 与字段语义；不引云端身份。
 * 按 owner 过滤：会话发起人（`user:<id>`）必须满足其一——员工创建者、有效的
 * 员工授权（employee_grant，active 且未过期）、所属项目成员；系统主体会话
 * （`system:*`，无人值守 employee_run）不需要 owner 过滤。跨 owner 或缺失
 * 返回显式 `forbidden` / `missing`，不静默空串。
 */
@Injectable()
export class EmployeeIdentityBlockService {
  constructor(
    @InjectRepository(Employee)
    private readonly employeeRepo: Repository<Employee>,
    @Optional()
    @InjectRepository(EmployeeGrant)
    private readonly grantRepo: Repository<EmployeeGrant> | null = null,
    @Optional()
    @InjectRepository(ProjectMember)
    private readonly projectMemberRepo: Repository<ProjectMember> | null = null,
  ) {}

  async resolveIdentityBlockForPrompt(
    employeeId: string,
    ctx?: EmployeeIdentityOwnerContext | null,
  ): Promise<EmployeeIdentityPromptResult> {
    const trimmedId = typeof employeeId === "string" ? employeeId.trim() : "";
    const participantId = deriveEmployeeParticipantId(trimmedId);
    if (!participantId) {
      return failedEmployeeIdentityResult("invalid_employee_id", trimmedId);
    }

    const employee = await this.employeeRepo.findOne({
      where: { id: trimmedId },
    });
    if (!employee) {
      return failedEmployeeIdentityResult("missing", trimmedId);
    }

    const ownerUserId = normalizeOwnerUserId(ctx);
    let hasActiveGrant = false;
    let isProjectMember = false;
    if (ownerUserId !== null && ctx?.isAdmin !== true) {
      hasActiveGrant = await this.hasActiveGrant(trimmedId, ownerUserId);
      isProjectMember = await this.isProjectMember(
        employee.projectId,
        ownerUserId,
      );
    }

    const access = evaluateEmployeeIdentityAccess({
      createdBy: employee.createdBy,
      ownerUserId,
      ownerUsername: ctx?.ownerUsername ?? null,
      isAdmin: ctx?.isAdmin === true,
      hasActiveGrant,
      isProjectMember,
    });
    if (access !== "ok") {
      return failedEmployeeIdentityResult("forbidden", trimmedId);
    }

    const identity = buildEmployeeIdentityBlock(employee);
    if (!identity) {
      return failedEmployeeIdentityResult("invalid_employee_id", trimmedId);
    }
    return {
      status: "ok",
      employeeId: trimmedId,
      participantId: identity.participantId,
      promptBlock: identity.promptBlock,
      identity,
    };
  }

  private async hasActiveGrant(
    employeeId: string,
    userId: number,
  ): Promise<boolean> {
    if (!this.grantRepo) return false;
    try {
      const grant = await this.grantRepo.findOne({
        where: {
          employeeId,
          userId,
          principalKind: "user",
          status: "active",
        },
      });
      if (!grant) return false;
      return grant.expiryAt === null || grant.expiryAt.getTime() > Date.now();
    } catch {
      return false;
    }
  }

  private async isProjectMember(
    projectId: string | null,
    userId: number,
  ): Promise<boolean> {
    if (!projectId || !this.projectMemberRepo) return false;
    try {
      const member = await this.projectMemberRepo.findOne({
        where: { projectId, userId },
      });
      return Boolean(member);
    } catch {
      return false;
    }
  }
}
