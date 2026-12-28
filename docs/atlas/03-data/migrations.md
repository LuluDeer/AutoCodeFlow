# 迁移机制（TypeORM Migrations）

> 所属: docs/atlas/03-data · 最后核对: 2026-12-28 · 对应代码: apps/admin-api/src/migrations/ · apps/admin-api/src/data-source.ts · apps/admin-api/src/main.ts · apps/admin-api/src/common/utils/migration-runner.util.ts

## 目录与命名

<!-- PK-25（DEEP_REVIEW 0ef3bbe）：数字与首尾迁移以代码库实际与守卫输出为准 -->
- 目录：`apps/admin-api/src/migrations/`，当前 **391 个迁移文件**，首个为 `1717473142678-InitialSchema`，末个为 `1790000000452-AddAutomationRules`（另有 `migrations.spec.ts` 与 `__tests__/`；数量与首尾由 `scripts/check-atlas-counts.mjs`、`scripts/check-migrations.mjs` 联合守护）。
- 命名：`<13位毫秒时间戳>-<PascalCase名称>.ts`，如 `1790000000008-AddTaskProjectId.ts`。TypeORM（`^1.1.4`）按类名末尾 13 位 timestamp 排序执行，类名必须形如 `AddTaskProjectId1790000000008`。
- 时间戳分两代：`17174731426xx` 系列（InitialSchema 时期，17 个）与 `178xx…/179xx…` 系列（后续演进），连续递增、无重复（由 `migrations.spec.ts` 与 `scripts/check-migrations.mjs` 双重拦阻）。

## 生成与执行（package.json scripts，已核实）

`apps/admin-api` 下：

```bash
npm run migration:run       # 带 pg_advisory_lock 执行未应用迁移（生产/本地开发用）
npm run migration:revert    # 带锁回滚最近一个迁移
npm run migration:generate src/migrations/MyName   # 从实体 diff 生成迁移
# 底层共用：
npm run typeorm             # ts-node -r tsconfig-paths/register ./node_modules/typeorm/cli
```

- **CLI 迁移路径**（`apps/admin-api/src/data-source.ts` + `apps/admin-api/src/migration-lock-cli.ts`）：连接参数经 `apps/admin-api/src/config/env.ts` 的 `getEnvVar()` 收口读取（不经 Nest DI/ConfigModule）：`DB_HOST`（默认 `localhost`）、`DB_PORT`（默认 `5432`）、`DB_USERNAME`（默认 `autoflow`）、`DB_PASSWORD`、`DB_DATABASE`（默认 `autoflow`）、`NODE_ENV`。实体 glob `src/modules/**/*.entity{.ts,.js}`；迁移 glob `src/migrations/*{.ts,.js}`；`synchronize: false`；`migrationsTransactionMode: "each"`（TypeORM 1.x 默认 `"all"` 不允许单个迁移声明 `transaction = false`，显式切回 `"each"` 以兼容 `CONCURRENTLY` 索引与事务外 DDL）。
- **运行面启动路径**（`apps/admin-api/src/config/configuration.ts` → `buildTypeOrmDataSourceOptions()` + `apps/admin-api/src/main.ts`）：
  - **`migrationsRun: false`（恒关闭）**：不再让 TypeORM 在 `TypeOrmModule` 初始化时无锁自动跑迁移（HA 多副本并发 boot 会引发 `migrations` 表竞窗与 DDL 冲突）。
  - **带锁自举**：非 `development` 环境下，`apps/admin-api/src/main.ts` 的 `runBootstrapMigrations()` 在 `NestFactory.create()` **之前**创建独立 bootstrap `DataSource`，调用 `runMigrationsWithAdvisoryLock()`（`apps/admin-api/src/common/utils/migration-runner.util.ts`）通过 PostgreSQL `pg_advisory_lock` 串行跑完 pending 迁移并释放锁，再释放临时连接进入应用启动；`development` 环境沿用不自动迁移策略，需显式运行 `npm run migration:run`（同键加锁）。
  - `synchronize` 恒为 `false`；`DB_READ_REPLICA_URL` 非空时启用读写分离（SELECT 走 replica，迁移恒走 master）。环境变量全表见 [06-infra/env-vars.md](../06-infra/env-vars.md)。

## 迁移守卫链（静态 + 单测 + 真库）

除 `apps/admin-api/src/migrations/migrations.spec.ts` 外，仓库已建立完整的离线与 CI 迁移守卫链（均已接入 `npm run test:guards` 与 `.github/workflows/ci.yml`）：

| 守卫 | 校验内容 |
|---|---|
| `apps/admin-api/src/migrations/migrations.spec.ts` | 无重复 timestamp、类名后缀与文件名严格一致、按文件名排序严格递增、代表性迁移可解析且幂等（内部做运行环境自检，避免 `migration:run` require 时误触发） |
| `scripts/check-migrations.mjs` | 校验迁移时间戳唯一性、`docs/PLAN-CLAIMS.md` 分配表注册状态，防多分支并发撞号 |
| `scripts/check-migration-symmetry.mjs` | `up()` / `down()` 对称性棘轮：`up()` 创建的可逆对象（表/索引/列/类型/函数/触发器）须在 `down()` 有对应 `DROP`、`CONCURRENTLY` 两边一致、纯数据迁移或不可逆 `down()` 显式登记，存量由 `scripts/migration-symmetry-baseline.json` 棘轮收紧 |
| `scripts/check-enum-drift.mjs` | TypeScript 枚举值 ⊆ PostgreSQL 迁移 DDL 枚举值，防实体加了枚举值却漏写 `ALTER TYPE ... ADD VALUE` |
| `scripts/check-index-drift.mjs` | 实体 `@Index` 声明 ⊆ 迁移 DDL 索引定义，防实体索引未落进迁移文件 |
| CI `admin-api-migrations` job | 真实 PostgreSQL 16 空库跑全链 **391 个迁移** + 二跑幂等断言 + `revert` 演练与副作用检查（`schedule` 轮追加实体/迁移全量漂移检查） |

## 数量与关键节点（分期代表）

当前全量 **391 个迁移**（以 `ls apps/admin-api/src/migrations/*.ts | grep -v '\.spec\.ts$' | wc -l` 与 `node scripts/check-atlas-counts.mjs` 为准），关键演进节点：

| 时期 | 代表迁移 | 内容 |
|---|---|---|
| 初始 | `1717473142678-InitialSchema` | 建 7 张核心表：`users`、`tasks`、`task_executions`、`execution_log_lines`、`executors`、`audit_logs`、`system_configs` |
| 早期补强 | `1717473142679-TaskExecutionForeignKey` ～ `1717473142700` | `task_executions → tasks` 级联 FK、executor token hash、`executor_packages`、`tasks.deletedAt` 软删 |
| 中期与可观测 | `1788274394054` ～ `1789800000000` | `app_deployments`、`tasks.executorId` pinning、exitCode / deadLetterCount / 日志 `level`、维护窗口、任务级 secrets、`task_templates` |
| 分区与事件 | `1789900000000` ～ `1790000000015` | `execution_log_lines` 按日 RANGE 分区、事件订阅与 outbox 租约/死信、`audit_logs` append-only 触发器、`projects` 多租户 |
| 身份与协议基础 | `1790000000016` ～ `1790000000023` | OIDC `oidcSub`、`sessionVersion` 会话撤销、`config_history` 元数据、pull 派发、`task_versions` 唯一索引、`config_history.userId` 整型对齐 |
| SOP / Agent / 能力 | `1790000000024` ～ `1790000000205` | SOP 版本/指派/澄清、Agent 会话/步骤/事件/工具调用/审批、能力与激活台账、执行器-用户绑定、广播与列表性能索引 |
| 数字员工与外部集成 | `1790000000206` ～ `1790000000384` | 数字员工工位/目标/委派/圆桌、个人节点配对、A2A 任务句柄与回调（`a2a_task` 等）、用户加密凭据库、OAuth `app_authorizations`、SCIM 2.0、部署灰度 `deployment_rollouts` |
| 审批治理与企业安全 | `1790000000385` ～ `1790000000444` | 统一审批中心/自动放行/SLA 升级/委托/IM 审批卡片、声明式权限规则引擎、沙箱策略、双向护栏与证据包 |
| 自治与多渠道闭环 | `1790000000445` ～ `1790000000452-AddAutomationRules` | 外部源自动排查与漂移对账（445）、自主目标续航（446）、IMAP 认证邮件触发（447）、IM 战情室绑定与审批卡片（448）、员工 24×7 排班交接（449）、LLM 凭据池（450）、SOP 配方模板（451）、声明式事件自动化规则（452，当前最新） |

## 常见改动场景：怎么加一个迁移

以「给 `tasks` 加一列」为例：

1. **登记时间戳**：查看当前最大号（`node scripts/check-migrations.mjs`），在 `docs/PLAN-CLAIMS.md` 的迁移时间戳分配表登记下一个连续号（当前最大 `452`）。
2. **改实体**：在对应 `*.entity.ts` 加 `@Column(...)`（若涉及新枚举或索引，同步遵循 `check-enum-drift` / `check-index-drift` 约束）。
3. **写迁移**：新建 `apps/admin-api/src/migrations/<13位时间戳>-AddTaskXxx.ts`：
   - 类名 = `AddTaskXxx<timestamp>`，同时实现对称的 `up()` / `down()`（满足 `scripts/check-migration-symmetry.mjs`）；
   - **建议幂等**：`ADD COLUMN IF NOT EXISTS` / `DROP COLUMN IF EXISTS` / `CREATE INDEX IF NOT EXISTS`；使用 `CONCURRENTLY` 时须在类上声明 `transaction = false` 且 `up`/`down` 保持一致；
   - `created_by` / `userId` 等外键列类型须严格对齐 `users.id`（`integer`，绝不用 `uuid`）。
4. **验证**：
   - 本地 `make check` + `npm run check:migrations && npm run check:migration-symmetry && npm run check:enum-drift && npm run check:index-drift`；
   - 本地库执行 `npm run migration:run`（二跑验证幂等）后 `npm run migration:revert` 验证 `down()`。
5. **同步文档**：更新 [03-data/README.md](README.md) 迁移演进表与 [01-apps/admin-api/README.md](../01-apps/admin-api/README.md) 的迁移数与末个迁移名（受 `scripts/check-atlas-counts.mjs` 守护）。

注意：切勿用 `synchronize: true` 代替迁移；迁移文件中不得 import Nest 业务 service（CLI 与 bootstrap 路径无 IoC 容器）。
