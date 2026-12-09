import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * R298-A · 会话级免审授权**撤销**闭环：`agent_approvals` 补撤销留痕两列。
 *
 * ## 背景：为什么 R296 只读可见性之后还需要撤销
 *
 * R296-A 只把生效中的 `aprs-` 会话级授权列出来（只读面）。但一旦被派生出来，
 * 此前只能等 `expiresAt` 自然过期——策略收紧、授权人误批、会话行为异常时，
 * 管理员**无法在窗口期内主动收回**这张「同参免审」通行证，这是安全缺口。
 * 本迁移为闭环补上落库半边：撤销 = 一行条件写把派生行翻到终态 + 记下谁、何时撤的。
 *
 * ## 方案：状态 + 时间/人**二元组**，不是新列族
 *
 * 撤销事实由三类列共同表达，刻意不拆成一组独立的「撤销列族」：
 *   · `status='revoked'` —— 撤销后的终态标记（与 granted/denied/consumed/
 *     expired 同列，是状态机的一个取值，而不是一张新表 / 一组新列）；
 *   · `revokedAt`  —— 撤销时刻（timestamptz，可空；NULL = 从未撤销）；
 *   · `revokedBy`  —— 撤销人（JWT sub / 用户名，varchar(64)，可空）。
 *
 * 为什么挂在既有 `status` 列而不是新增 `revoked: boolean` / `revokedBy` 独立列族：
 * 审批单的生命周期口径一直以 `status` 为唯一终态判据（consume / expire / 投影
 * 白名单都钉在 status 上）。撤销若另起布尔列，等于出现两个并行的「是否终态」
 * 口径——读面必须处处同时判 `status` 与 `revoked`，迟早漂移；放进既有状态机，
 * 既有「终态行不再命中 active 查询」的谓词自然覆盖 revoked 行。
 *
 * 值域约束**刻意不在数据库层做 CHECK**：`status` 列仍是 `varchar(16)`，本迁移
 * 不改列类型、不加状态 CHECK（既有迁移 217 的 CHECK 纪律只适用于需要封闭判别
 * 分支的场景；审批状态机的值域由 TypeORM 实体 `AGENT_APPROVAL_STATUSES` 单一
 * 事实源钉住，应用层是唯一写入方）。`"revoked"` 7 字符，现有长度放得下。
 *
 * 语义边界（与实体注释一致）：**只有 `scope='session'` 的派生授权行会被撤销**；
 * 源一次性单（`scope='once'`）经历 pending → granted/denied/consumed/expired，
 * 永远不会走到 `revoked`。撤销不改变已经发生的工具调用投影，也不补发
 * `approval_decided` 事件（服务层注释详述理由）。
 *
 * ## 为什么**不**建部分唯一索引
 *
 * 常见误区：给「每会话每工具每参数至多一张生效授权」建部分唯一索引
 * （`WHERE status='granted'`）。本迁移不做，理由：
 *   · 派生行的唯一性由既有 `approvalKey` 唯一约束兜底（`aprs-<sessionId>-
 *     <toolName|argsDigest>` 确定性指纹，同参重放命中同一行），不需要再按
 *     session+tool+digest 建一条重复语义的部分索引；
 *   · 撤销后 `status='revoked'` 的行是**审计留痕**，必须保留；部分唯一索引若
 *     把「生效」范围写成 `status IN ('granted','revoked')`，反而会挡住后续重新
 *     派生的同参授权；写成只覆盖 `granted` 又与既有 `approvalKey` 约束重复；
 *   · 撤销是条件写（钉住 `scope='session' AND status='granted' AND
 *     revokedAt IS NULL'`），并发竞争由条件写的 affected 行数仲裁，不需要
 *     索引层额外保证。
 *
 * ## 幂等与回滚
 *
 * up：`ADD COLUMN IF NOT EXISTS`（重复执行无副作用，列已存在时 PG 是 no-op）。
 * down：`DROP COLUMN IF EXISTS` 两列，可重复执行（第二次删 0 列不报错）。
 * 本迁移不回填任何存量行：既有 granted 派生行保持原样，撤销留痕只对之后的
 * 撤销动作落值。
 */
export class AddAgentApprovalRevocation1790000000218 implements MigrationInterface {
  name = "AddAgentApprovalRevocation1790000000218";

  public async up(queryRunner: QueryRunner): Promise<void> {
    // 撤销时刻；NULL = 从未撤销（存量行与未撤销行的既有事实，不回填）。
    await queryRunner.query(
      `ALTER TABLE "agent_approvals" ADD COLUMN IF NOT EXISTS "revokedAt" timestamptz NULL`,
    );
    // 撤销人（JWT sub / 用户名，与 decidedBy 同长度口径）；NULL = 系统或未记录。
    await queryRunner.query(
      `ALTER TABLE "agent_approvals" ADD COLUMN IF NOT EXISTS "revokedBy" varchar(64) NULL`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // 顺序无依赖：两列互不引用，逐列 DROP IF EXISTS，重复 down 不报错。
    await queryRunner.query(
      `ALTER TABLE "agent_approvals" DROP COLUMN IF EXISTS "revokedAt"`,
    );
    await queryRunner.query(
      `ALTER TABLE "agent_approvals" DROP COLUMN IF EXISTS "revokedBy"`,
    );
  }
}
