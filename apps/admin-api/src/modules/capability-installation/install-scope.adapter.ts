/**
 * R38 / P0-4：`InstallScopePort` 的生产装配（DataSource + 复用 ProjectAccessService）。
 *
 * ## 为什么不在本模块重写项目角色判据
 *
 * `ProjectAccessService.hasProjectRole` 是仓内项目角色的唯一口径（`project_member`
 * 表 + 角色排序）。安装动作只要"能看见这个项目"就够，故取 `viewer` 档——比
 * capability-activation 写面取的 `editor` 更宽是刻意的：激活会把用量/账单记到项目上，
 * 安装只是把能力订阅到自己名下，两者风险不同。
 *
 * ## 为什么员工行用裸 SQL
 *
 * 员工实体归 employee 模块所有（并行切片正在改它）：这里只需要 `created_by` 与
 * `project_id` 两列，用一条定点查询比 import 实体再建 repo 依赖更稳，也不会因为
 * 对方调整实体而连带编译失败。标识形态非法（非 UUID）不进查询，直接判不可见。
 *
 * ## 失败一律不可见
 *
 * 查询异常 → `false` / `null` → 上层 404。权限表抖动不该变成"放行"。
 */
import type { DataSource } from "typeorm";
import { ProjectAccessService } from "../project/project-access.service";
import { ProjectMember } from "../project/entities/project-member.entity";
import {
  isUuidShape,
  type EmployeeScopeRow,
  type InstallScopePort,
} from "./install-scope";

export function createInstallScopePort(ds: DataSource): InstallScopePort {
  return {
    canAccessProject: async (userId, projectId) => {
      if (!isUuidShape(projectId)) return false;
      try {
        // 延迟取仓储：裁剪部署未注册 ProjectMember 时不让模块启动崩掉，
        // 而是按 fail-closed（false → 404）处理。
        const access = new ProjectAccessService(
          ds.getRepository(ProjectMember),
        );
        return await access.hasProjectRole(userId, projectId, "viewer");
      } catch {
        return false;
      }
    },
    findEmployee: async (employeeId) => {
      if (!isUuidShape(employeeId)) return null;
      try {
        const rows: EmployeeScopeRow[] = await ds.query(
          'SELECT "created_by" AS "createdBy", "project_id" AS "projectId" FROM "employee" WHERE id = $1 LIMIT 1',
          [employeeId],
        );
        return rows.length > 0 ? rows[0] : null;
      } catch {
        return null;
      }
    },
  };
}
