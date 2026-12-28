# admin-api 测试

> 所属: docs/atlas/07-testing · 最后核对: 2026-12-28 · 对应代码: apps/admin-api/package.json（jest 内联配置）、apps/admin-api/tsconfig.jest.json、apps/admin-api/src/**/__tests__/、apps/admin-api/test/

## 怎么跑

```bash
cd apps/admin-api
npm test                        # 全量单测（jest，rootDir=src，转译模式）
npm run test:cov                # 带 coverage（输出到 ../coverage/）
npm run test:watch              # watch 模式
npm run typecheck:specs         # spec 层类型门（tsc -p tsconfig.spec.json --noEmit）
npm run test:full               # typecheck:specs && test（本地一键全绿）
npm run test:e2e -- --runInBand # 集成 e2e（需真 PG + Redis，必须 --runInBand）
npm run test:e2e -- -t "OpenAPI export"   # 等价根目录 npm run swagger:export
```

根目录快捷方式：`npm run test:api`、`make check`（改动增量门：受影响包 typecheck → 改动文件 eslint → 相邻单测）。CI 侧形态见 [deployment-and-ci](../06-infra/deployment-and-ci.md) 的 `admin-api-test` / `admin-api-coverage` / `admin-api-migrations` / `admin-api-e2e` job。

### e2e 需要的环境变量（ci.yml admin-api-test env 块核实）

`DB_HOST/DB_PORT/DB_USERNAME/DB_PASSWORD/DB_DATABASE`、`REDIS_HOST/REDIS_PORT`、`JWT_SECRET/JWT_REFRESH_SECRET/EXECUTOR_SECRET`、`INITIAL_ADMIN_USERNAME/INITIAL_ADMIN_PASSWORD`（admin seed 依赖，e2e 登录用 admin/admin123）、`AI_PROVIDER=disabled`。

## Jest 配置（在 package.json 的 "jest" 键内，无独立配置文件）

- `rootDir: "src"`，`testRegex: ".*\\.spec\\.ts$"`，testEnvironment=node。
- `transform`：`ts-jest` 指向 `tsconfig.jest.json`（`isolatedModules: true` 的**转译模式**，jest 不再逐文件查类型）；类型门由 `npm run typecheck:specs` 在 CI 中排在 jest 分片之前独立承担，完整分工与反证见 [07-testing/README.md](README.md)。
- `coverageDirectory: "../coverage"`；CI 的 `admin-api-coverage` job 跑 `npm test -- --coverage` 触发门槛校验。
- `collectCoverageFrom` 排除（装配/生灭层，靠 e2e 兜底而非单测）：`main.ts`、`app.module.ts`、`data-source.ts`、`config/configuration.ts`、`common/filters/http-exception.filter.ts`、`common/utils/shutdown-guard.util.ts`、`migrations/**`。
- `coverageThreshold.global`：**branches 70 / functions 76 / lines 87 / statements 86**（%）——低于即红，防倒退地板。
- e2e 用独立配置 `test/jest-e2e.json`：`testRegex: ".e2e-spec.ts$"`、`testTimeout: 30000`、`moduleNameMapper` 把 `src/*` 映射回源码。

## 组织结构

`src/` 下 `__tests__/` 共 **1387 个 `*.spec.ts`**（含少量源码同目录 spec 合计 **1420 个**），按模块就近放在 `src/**/__tests__/`。规模分布（2026-12-28 find 核实，取前 16 个模块目录）：

| 目录 | 数量 | 目录 | 数量 |
|---|---|---|---|
| modules/agent | 297 | modules/application | 41 |
| modules/employee | 103 | modules/ai | 39 |
| modules/task | 99 | modules/sop | 31 |
| common（utils/guards/services/tracing） | 96 | modules/capability | 28 |
| modules/orchestration | 79 | modules/workbench | 25 |
| src/migrations | 74 | modules/notification | 21 |
| modules/executor | 71 | modules/llm-gateway | 18 |
| modules/metrics、modules/memory | 17、16 | modules/executor-package、modules/artifacts | 15、15 |

集成 e2e 在 `test/` 下 **127 个** `*.e2e-spec.ts`（2026-12-28 核实），按主题分：

| 主题 | 代表 spec |
|---|---|
| 认证与身份 | `auth` · `artifacts-ownership` · `executor-pull-wait-contract` |
| 任务与执行 | `tasks` · `task-paused` · `timeout-policy` · `attemptseq-http` / `attemptseq-pg` · `python-callback-logs-512k` |
| 依赖扇出（真 PG） | `dependency-fanout-real-pg` · `-cross-instance-` · `-claim-gap-` · `-duplicate-cost` · `-fast-dependency-` |
| Agent / 审批 | `agent-approval-journey` · `-lost-wakeup` · `-realtime-cross-instance` · `-tool-call-approval-key` · `failed-approval-loop` · `publish-approval-inbox` · `approval-concurrency` · `aborted-approval-cleanup-real-pg` |
| 发布 / 应用部署 | `release-approval` · `release-cross-instance` · `release-restart-recovery` · `release-retry` · `commit-approval-status` |
| 数字员工 / 个人节点 | `digital-employee-phase1-real-pg` · `employee-ask-approval-real-pg` · `employee-chat-governance-real-pg` · `employee-desk-real-pg` · `personal-node-isolation-real-pg`（含 `.dispatch` 变体） |
| 工作台 | `workbench-fullchain` · `workbench-session` · `ttfv-journey` · `fork-budget-claim-race` |
| 成本与计量口径 | `cost-attribution` · `cost-conversion` · `cost-window` · `metrics-bucket-timezone-contract` · `timestamp-caliber-real-pg` · `quota-observability` |
| 审计与迁移真库 | `audit-actions-real-pg` · `orchestration-intervention-audit` · `employee-grant-system-principal-migration-real-pg` · `node-owner-profile-check-migration-real-pg` |
| 对外契约 | `openapi-export` · `executor-numeric-contract` · `price-endpoint` · `provider-use-deny` |
| 其他 | `batch-write-real-pg` · `business-confirmed` · `funnel-listener` · `sql-plan-pushdown` · `l2-bullmq-namespace` |

共享 `test/helpers/app.helper.ts` 的 `createTestApp()`——**bootstrap 完整 AppModule**（真 PG/Redis、真迁移建表），属集成层而非 mock 单测。`--runInBand` 的原因：多个 e2e suite 并行时 admin seed 存在 `users_email_key` 竞态（ci.yml 注释原文）。

## 关键 spec 清单（守护什么）

| spec | 守护点 |
|---|---|
| `modules/task/__tests__/task.processor.spec.ts` | BullMQ 消费→派发→回调状态机核心（配合 [task-lifecycle](../04-flows/task-lifecycle.md)） |
| `modules/task/__tests__/execution-callback.controller.spec.ts` + `execution-callback-token.util.spec.ts` | 回调入口鉴权 token、幂等落库（[execution-callback](../04-flows/execution-callback.md)） |
| `modules/task/__tests__/task-owner-guard.spec.ts` | 任务属主守卫（普通用户只能改/删自己的任务，NF-03） |
| `modules/task/__tests__/task.controller.trigger-api.spec.ts` | 触发 API 语义（pinned/广播等模式入参） |
| `modules/task/__tests__/log-partition.util.spec.ts` + `log-retention-cleanup.service.spec.ts` + `s3-log-object-retention.service.spec.ts` | 日志分区与保留清理 + S3 日志对象回收（防日志表/对象存储无限膨胀） |
| `modules/executor/__tests__/executor.controller.security.spec.ts` + `executor.service.security.spec.ts` | 执行器身份/密钥面：rotate-token、reload-config 等写面防线 |
| `modules/api-keys/__tests__/api-key-auth.spec.ts` + `api-key-task-trigger.spec.ts` | API Key 认证链与 scope 限定（只能触发任务，不能进管理面） |
| `modules/application/__tests__/app-deployment.approval.spec.ts` | DEP-04 审批流：pending_approval、第二人规则、原子认领（[approval-flow](../04-flows/approval-flow.md)） |
| `modules/application/__tests__/app-deployment.rollout-multi-instance.spec.ts` | 多实例灰度批次一致性（ARCH-31 的单测面） |
| `modules/auth/__tests__/auth.service.spec.ts` + `totp.util.spec.ts` | 登录/刷新 token + TOTP 两步验证 |
| `modules/metrics/__tests__/prometheus-metrics.service.spec.ts` | `/metrics` Prometheus 指标面 |
| `src/migrations/__tests__/`（74 个 spec） | 迁移链本身可回放、幂等、枚举/索引/对称性（配合 CI `admin-api-migrations` job，见 [migrations](../03-data/migrations.md)） |
| `common/guards/__tests__/`（10 个 spec） | 全局守卫（JWT/RBAC 等）语义 |

另：`modules/application/__tests__/deploy-fixture/` 内含 `manifest.json`，是部署链路 spec 的夹具目录。

## 失败时先看什么

1. **单测红**：先看报错 spec 所在模块文档（[01-apps/admin-api](../01-apps/admin-api/README.md)），确认是业务逻辑改动还是 DTO/装饰器改动牵动断言；同模块多个 spec 同时红通常是 service 层签名变了。
2. **coverage 红**：`npm run test:cov` 看哪类指标跌破 **70/76/87/86**（branches / functions / lines / statements）地板——新增条件分支最容易触线；通常是新代码没带测试而非旧代码回退。
3. **类型红**：`npm run typecheck:specs` 单独拦 spec 层类型错误（jest 转译模式不再做逐文件类型检查）。
4. **e2e 红**：确认 PG/Redis 在跑、`INITIAL_ADMIN_PASSWORD` 环境变量在（UsersService.onModuleInit 仅当它存在且 users 表为空时 seed admin）、用了 `--runInBand`；e2e 是全 AppModule，报错点可能离被改代码很远。
5. **契约红**：改了 DTO/控制器装饰器但没重新导出——`npm run swagger:export` + 前端 `npm run gen:api-types` 并提交两份生成物，CI `api-types-drift` job 会拦（见 [rest-api](../05-interfaces/rest-api.md)）。
6. **迁移相关红**：本地先复刻 `admin-api-migrations` 形态：空库 `npm run migration:run` 两次（第二次必须 no-op），并跑迁移守卫链（`check-migrations.mjs` / `check-migration-symmetry.mjs` / `check-enum-drift.mjs` / `check-index-drift.mjs`）。