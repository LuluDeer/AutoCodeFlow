import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 数字员工 Phase 1 · 切片 3b-1（R285-A）：`agent_thread` 会话级授予持久化。
 *
 * ## 为什么是加列而不是新表
 *
 * ADR-047 §3 的 S（session 层）此前只存在于 `EmployeeEvaluationService` 的
 * 入参里：每次求值都要调用方把 `sessionCapabilities` / `sessionResourceScope`
 * 重新传一遍，进程重启或跨 pod 就丢；也没有任何一行数据能回答「这个会话被授过
 * 什么」。S 的天然归属就是已有的 `agent_thread`（一行 = 员工 × 使用者 × 锁定
 * 版本的会话锚点），故按 ADR-047 §2.3 的扩展位补两列，不新建表：
 *
 *  - `session_capabilities jsonb NOT NULL DEFAULT '[]'::jsonb`：会话级授予的
 *    能力 key 数组（元素 = `Capability.key`，与 `employee_version.capability_set`
 *    同口径）。**空数组 = 会话未授予任何能力**（fail-closed：请求能力会得到
 *    `NOT_IN_SESSION`），不是「不额外限制」——与 grant 的空子集语义刻意不同。
 *  - `session_resource_scope varchar(256) NULL`：会话资源区间，形如 `global` /
 *    `project:<id>` / `resource:<type>:<id>`；`NULL` / 空串 = 会话未声明额外
 *    资源限制（求值侧 `isWithinSessionScope` 视为不限制）。256 是 ADR 预留
 *    宽度，够放 type + id 的常见组合。
 *
 * ## 为什么 NOT NULL 默认值可直接加
 *
 * PG 11+ 的 `ADD COLUMN ... NOT NULL DEFAULT <常量>` 只在 catalog 记一份
 * missing value，不重写表；存量 `agent_thread` 行读到 `[]`，即「旧会话没有
 * 会话级授予」——与迁移前的求值行为一致（旧路径本来就是把 S 当空数组处理的
 * fail-closed 语义，不会凭空放大能力）。因此没有回填 SQL。
 *
 * ## 幂等与回滚
 *
 * up：两条独立 `ALTER TABLE ... ADD COLUMN IF NOT EXISTS`（一条语句只加一列，
 * 与仓内「对称性守卫按单列抽取」的口径一致），重复执行不报错。
 * down：按 up 的逆序 `DROP COLUMN IF EXISTS`（先 resource scope 后 capabilities），
 * 可重复 revert。下线这两列等于丢弃会话级授予事实，最坏退回「S 只能由调用方
 * 显式参数提供」的切片 3a 行为，不涉及其他表。
 */
export class AddThreadSessionCapabilities1790000000213 implements MigrationInterface {
  name = "AddThreadSessionCapabilities1790000000213";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "agent_thread" ADD COLUMN IF NOT EXISTS "session_capabilities" jsonb NOT NULL DEFAULT '[]'::jsonb`,
    );
    await queryRunner.query(
      `ALTER TABLE "agent_thread" ADD COLUMN IF NOT EXISTS "session_resource_scope" varchar(256) NULL`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // 与 up 逆序：先拆后加的资源区间列，再拆会话能力列。
    await queryRunner.query(
      `ALTER TABLE "agent_thread" DROP COLUMN IF EXISTS "session_resource_scope"`,
    );
    await queryRunner.query(
      `ALTER TABLE "agent_thread" DROP COLUMN IF EXISTS "session_capabilities"`,
    );
  }
}
