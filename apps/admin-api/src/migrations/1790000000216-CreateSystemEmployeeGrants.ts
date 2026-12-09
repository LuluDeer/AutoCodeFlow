import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * R287-B · Phase 1 3b-3（data-only）：为存量「已发布且有当前发布版本」的员工补一条
 * `system:schedule` 主体授权行，替代 `evaluateSystemEmployeeRun` 此前的内存隐式
 * grant = E 过渡语义（结构列由 1790000000215 添加）。
 *
 * ## 为什么只回填 published + current_version_id
 *
 * 系统主体授权是「这个员工的岗位当前能做什么」的可管理快照。只有已经发布、有当前
 * 能力集指针的员工才会被无人值守会话调用；草稿 / 归档 / 没有当前版本的员工回填一条
 * 空 grant 没有求值意义（求值侧仍会因 EMPLOYEE_NOT_ACTIVE fail-closed）。
 *
 * ## 口径
 *
 * `principal_kind='system'`、`principal_ref='system:schedule'`、`user_id=NULL`、
 * `capability_subset='[]'::jsonb`（空子集 = 不额外收窄 ⇒ G = E，等价于被替换的隐式
 * 语义，零行为增量）、`scope_json='{}'::jsonb`（不额外限制资源）、`status='active'`、
 * `quota='{}'::jsonb`、`device_binding='[]'::jsonb`。
 *
 * D-42 触发器（迁移 211）对每行写入校验 `capability_subset ⊆ E`：空子集直接放行，
 * 即使员工当前版本缺失也不会拒绝（fail-closed 只针对非空子集）。故本回填安全。
 *
 * ## 幂等与回滚
 *
 * up：`INSERT ... SELECT ... ON CONFLICT DO NOTHING`——部分唯一索引
 * `uq_employee_grant_active (employee_id, principal_kind, COALESCE(principal_ref, user_id::text))`
 * 保证同一员工同一 system 主体只有一条 active 行；重复执行不产生新行、不覆盖管理员
 * 后续写入的收窄子集（保护运维/管理员的决策）。
 * down：`DELETE ... WHERE principal_kind='system' AND principal_ref='system:schedule'`
 * 只删本迁移口径的行，user 主体行与其它 system 主体行不动；重复 revert 安全。
 */
export class CreateSystemEmployeeGrants1790000000216 implements MigrationInterface {
  name = "CreateSystemEmployeeGrants1790000000216";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      INSERT INTO "employee_grant"
        ("employee_id", "principal_kind", "principal_ref", "user_id",
         "capability_subset", "scope_json", "quota", "device_binding",
         "status", "granted_by")
      SELECT e."id", 'system', 'system:schedule', NULL,
             '[]'::jsonb, '{}'::jsonb, '{}'::jsonb, '[]'::jsonb,
             'active', 'migration:1790000000216'
        FROM "employee" e
       WHERE e."status" = 'published'
         AND e."current_version_id" IS NOT NULL
      ON CONFLICT DO NOTHING
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DELETE FROM "employee_grant"
       WHERE "principal_kind" = 'system'
         AND "principal_ref" = 'system:schedule'
    `);
  }
}
