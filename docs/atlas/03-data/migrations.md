# 迁移机制（TypeORM Migrations）

> 所属: docs/atlas/03-data · 最后核对: 2026-09-14 · 对应代码: apps/admin-api/src/migrations/ · apps/admin-api/src/data-source.ts

## 目录与命名

<!-- PK-25（DEEP_REVIEW 0ef3bbe）：数字与"当前最新"标记以代码库实际为准，不写死硬编码版本号 -->
- 目录：`apps/admin-api/src/migrations/`，当前 **305 个迁移文件**，末个为 `1790000000366-AddEmployeeDecisionApprovalDelegationSource`（另有 `migrations.spec.ts` 与 `__tests__/`；数量与首尾由 `scripts/check-atlas-counts.mjs` 守护）。
- 命名：`<13位毫秒时间戳>-<PascalCase名称>.ts`，如 `1790000000008-AddTaskProjectId.ts`。TypeORM（0.3.x）按类名末尾 13 位 timestamp 排序执行，类名必须形如 `AddTaskProjectId1790000000008`。
- 时间戳分两代：`17174731426xx` 系列（InitialSchema 时期，17 个）与 `178xx…/179xx…` 系列（后续演进），连续编号，无重复（有 spec 守卫，见下）。

## 生成与执行（package.json scripts，已核实）

apps/admin-api 下：

```bash
npm run migration:run       # 执行未应用迁移（生产部署用）
npm run migration:revert    # 回滚最近一个迁移
npm run migration:generate src/migrations/MyName   # 从实体 diff 生成迁移
# 底层共用：
npm run typeorm             # ts-node -r tsconfig-paths/register ./node_modules/typeorm/cli
```

三条 migration 命令均带 `-d src/data-source.ts`，走 **CLI 专用 DataSource**（`src/data-source.ts`）：

- 连接参数经 `src/config/env.ts` 的 `getEnvVar()` 收口读取（不经 Nest DI/ConfigModule）：`DB_HOST`（默认 localhost）、`DB_PORT`（默认 5432）、`DB_USERNAME`（默认 autoflow）、`DB_PASSWORD`、`DB_DATABASE`（默认 autoflow）、`NODE_ENV`（控制日志级别）。
- 实体 glob `src/modules/**/*.entity{.ts,.js}`（**模块根直放的实体也能加载**，如 `project/project.entity.ts`、`executor-package/executor-package.entity.ts`）；迁移 glob `src/migrations/*{.ts,.js}`。
- `synchronize: false`——schema 只能靠迁移演进。

运行面（App 启动）另有一套 `TypeOrmModule.forRootAsync` → `buildTypeOrmDataSourceOptions()`（`src/config/configuration.ts`）：`migrationsRun: NODE_ENV !== "development"`（**非 dev 启动时自动执行迁移**）、`synchronize` 由显式开关 `DB_SYNCHRONIZE` 收口（默认关闭）、`DB_READ_REPLICA_URL` 非空时启用读写分离（SELECT 走 replica，迁移恒走 master）。环境变量全表见 [06-infra](../06-infra/README.md)。

## migrations.spec.ts 的作用（DB-005 回归防护）

`src/migrations/migrations.spec.ts` 在单测中守护迁移目录的健全性：

1. 不存在重复 timestamp（重复时 TypeORM 退化为文件名字母序，跨平台不可靠）；
2. 每个迁移类名后缀 timestamp 与文件名一致；
3. timestamp 按文件名排序严格递增（执行顺序确定）；
4. 抽查代表性迁移（`AddTaskExecutorId`、`AddExecutionExitCode`、`AddAppDeploymentsInFlightUniqueIndex`、`AddExecutionLogLineLevel` 等）可被 TypeORM 解析且幂等（up `IF NOT EXISTS` / down `IF EXISTS`）。

该文件被迁移 glob 一并 require，因此内部做了环境自检（仅当自身是被执行的测试文件时才注册用例），避免 `migration:run` / e2e worker 误触发。

## 数量与关键节点（分期代表）

| 时期 | 代表迁移 | 内容 |
|---|---|---|
| 初始 | `1717473142678-InitialSchema` | 建 7 张核心表：`users`、`tasks`、`task_executions`、`execution_log_lines`、`executors`、`audit_logs`、`system_configs`（无 FK） |
| 早期补强 | `1717473142679-TaskExecutionForeignKey` | task 域唯一 DB FK：`task_executions.taskId → tasks.id` ON DELETE CASCADE（taskId varchar→uuid） |
| 早期补强 | `1717473142682/2683/2684/2691/2694` | executor token hash、性能索引、application 字段与 task_versions 索引、缺失唯一/复合索引、`executor_packages` 建表 |
| 软删 | `1717473142700-AddTaskSoftDelete` | `tasks.deletedAt`（DB-001） |
| 中期 | `1788274394054/4055`、`1788369816718`、`1788581485026` | executor 版本列重命名、`app_deployments` 建表、`tasks.executorId` pinning（R6） |
| 可观测 | `1788800000000`、`1788900000000`、`1789300000000` | `task_executions.exitCode`、`executors.deadLetterCount`、日志行 `level` 列 |
| 任务能力 | `1789200000000`、`1789400000000`、`1789500000000/0001`、`1789800000000` | 维护窗口、runbook、超时策略、任务级 secrets（SEC-02）、`task_templates` 建表+官方 seed |
| 架构级 | `1789900000002-PartitionExecutionLogLines` | **日志表按日 RANGE 分区**：PK 改 `(id, createdAt)`、存量在线搬迁、legacy 表保留回退 |
| 事件/审批 | `1789900000000`、`1790000000003/0012/0013` | 事件订阅、event outbox + 租约 + 死信 |
| 多租户 AUTH-01 | `1790000000007` ~ `1790000000015` | `projects`、task/executor/package 加 `projectId`、`project_members` |
| 审计加固 | `1790000000006-AuditLogsAppendOnlyGuard` | `audit_logs` append-only 触发器（SEC-10） |
| OIDC SSO | `1790000000016-AddUsersOidcSub`（AUTH-04，已随 v1.3.0 发布） | `users` 加 `oidcSub` 可空列 + 唯一部分索引——IdP sub 稳定身份绑定；存量行不回填，本地登录路径零变化 |
| 会话撤销 | `1790000000017-AddUserSessionVersion` | `users` 加 `sessionVersion` INTEGER NOT NULL DEFAULT 0（WIKI-AUTH-REVOC）——用户级会话版本，logout/改密原子 +1，access token 的 `ver` claim 失配即在途令牌 401；存量旧行取 0、无 ver 的旧令牌兼容放行 |
| 配置历史强化 | `1790000000018-AddConfigHistoryMetadata`（原登记 1790000000016，因与已发布的 AUTH-04 迁移撞号于 2026-09-13 重编号，内容零变化） | `config_history` 加 `valueType`/`isSecret` 两可空列（WIKI-OPT-2）——历史行元数据快照，回滚恢复类型/敏感标记 + 读面行级掩码；NULL=元数据不可知零破坏升级 |
| 执行器 pull 派发 | `1790000000019-AddExecutorDispatchMode`（ARCH-32） | `executors` 加 `dispatchMode` varchar(16) NOT NULL DEFAULT 'push'（幂等 IF [NOT] EXISTS）——pull 模式执行器 register 上报时写 'pull' |
| enum 补值 | `1790000000020-AddCoverEarlyAndCancelledEnumValues`（PK-01/DR-FIX-ALL） | PG enum 与 TS 枚举对齐：`task_blockstrategy_enum` 补 `cover_early`、`execution_status_enum` 补 `cancelled`（均 `ADD VALUE IF NOT EXISTS` 幂等）；PG 不支持删 enum 值，down 为 no-op |
| task_versions 唯一约束 | `1790000000021-AddTaskVersionsUniqueIndex`（PK-11/DR-FIX-ALL） | `task_versions` 补 (taskId, version) 唯一索引 `ux_task_versions_taskId_version`——并发 saveVersion 的 MAX+1 竞态可产生重复版本行；存量重复行先按 (createdAt, id) 确定性去重（ROW_NUMBER 先例 1789000000000，无重复时 no-op），顺带回收被唯一索引覆盖的旧非唯一索引 `idx_task_versions_taskId_version` |
| audit/refresh 查询面索引 | `1790000000022-AddAuditAndRefreshTokenQueryIndexes`（PK-16/DR-FIX-ALL） | `audit_logs(action, createdAt)` 复合索引（过滤+排序一索两用）+ `refresh_tokens(userId)`、`refresh_tokens(expiresAt)` 两个普通索引（会话列表查询与过期清理免全表扫）；幂等 `CREATE/DROP INDEX IF [NOT] EXISTS` |
| config_history.userId 类型对齐 | `1790000000023-AlterConfigHistoryUserIdToInteger`（**当前最新**；PK-21/DR-FIX-ALL） | `config_history."userId"` 由 VARCHAR `ALTER` 为 INTEGER（`USING "userId"::integer`），对齐全库其余 userId（users.id/audit_logs/project_members/api_keys/refresh_tokens 均 integer）；写面自始即 `String(user.id)` 数字串/NULL，可安全转换；实体 `userId: number \| null` 同步；down 回退 VARCHAR `::text` |

完整清单以 `ls apps/admin-api/src/migrations` 为准（68 个）。

## 常见改动场景：怎么加一个迁移

以"给 tasks 加一列"为例：

1. **改实体**：`task.entity.ts` 加 `@Column(...)`。
2. **写迁移**：新建 `src/migrations/<当前毫秒时间戳>-AddTaskXxx.ts`：
   - 类名 = `AddTaskXxx<timestamp>`，实现 `up/down`（generate 生成的骨架已满足命名）；
   - **建议幂等**：`ADD COLUMN IF NOT EXISTS` / `DROP COLUMN IF EXISTS` / `CREATE INDEX IF NOT EXISTS`（存量脏数据先去重再建唯一索引，参考 `1789000000000` 在途部署唯一索引的 `ROW_NUMBER()` 去重先例）；
   - timestamp 取"当前毫秒"，**不得与现有重复、必须严格递增**（`migrations.spec.ts` 会拦）。
3. **验证**：`npm run typecheck` + `npm run test`（含 migrations.spec）；本地库 `npm run migration:run` 后 `npm run migration:revert` 验证 down。
4. **同步文档**：更新 [03-data/README.md](README.md) 索引与对应实体篇的"最后核对"日期。

注意：不要用 `DB_SYNCHRONIZE=true` 代替迁移（那是运行面逃生口，schema 漂移会让 generate 失真）；迁移里不要 import 业务 service（CLI 引导路径无 IoC 容器）。
