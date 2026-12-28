# 如何新增一个后端模块（admin-api）

> 所属: docs/atlas/08-workflows · 最后核对: 2026-12-28 · 对应代码: apps/admin-api/src/modules/、apps/admin-api/src/app.module.ts、scripts/check-migrations.mjs、scripts/check-migration-symmetry.mjs、scripts/check-enum-drift.mjs、scripts/check-index-drift.mjs

本文以**真实的 project 模块**（AUTH-01 落地的多租户模块）为参照范例，每一步都在其源码上核对过。全文路径均相对仓库根目录。探查既有实现时先按 AGENTS.md §1 用 CodeGraph（`codegraph explore` / `codegraph node`），中文需求可先 `make sem Q="..." EN="..."` 拿候选文件再精确定位。

## 前置条件

- 本地能跑 admin-api：PostgreSQL + Redis 可用（`docker-compose.yml` 提供），`apps/admin-api/.env` 已配置（模板见 `apps/admin-api/.env.example`）
- 已读：[../01-apps/admin-api/README.md](../01-apps/admin-api/README.md)、[../03-data/README.md](../03-data/README.md)
- 若任务来自认领板：已在 `docs/PLAN-CLAIMS.md` 认领并声明文件足迹（见 [task-board/README.md](task-board/README.md)）

## 步骤

### 1. 建目录骨架

在 `apps/admin-api/src/modules/<name>/` 下建（参照 `src/modules/project/` 真实结构）：

```text
modules/<name>/
├── <name>.module.ts        # 参照 project/projects.module.ts
├── <name>s.controller.ts   # 参照 project/projects.controller.ts
├── <name>s.service.ts      # 参照 project/projects.service.ts
├── <name>.dto.ts           # 参照 project/project.dto.ts（或建 dto/ 子目录，见 auth 模块）
├── <name>.entity.ts        # 主实体可放模块根（project.entity.ts 即如此）
├── entities/               # 次级实体放这里（project/entities/project-member.entity.ts）
└── __tests__/              # spec 就近放（project/__tests__/*.spec.ts）
```

两种真实范式并存，选一即可：**project 式**（DTO/主实体放模块根、次级实体放 `entities/`）与 **auth 式**（DTO 全放 `dto/`、实体放 `entities/`、策略放 `strategies/`）。

### 2. 定义实体与迁移

- 实体文件名必须能被 `src/data-source.ts` 的 glob 命中：`entities: [__dirname + "/modules/**/*.entity{.ts,.js}"]`——所以实体文件必须以 `.entity.ts` 结尾（模块根直放或子目录均可，project.entity.ts 即模块根直放的先例）。
- **新表/新列必须走迁移**（`DB_SYNCHRONIZE` 默认 false，生产强制 false）。迁移前**先登记时间戳**：`docs/PLAN-CLAIMS.md`「迁移时间戳分配表」常设段，规则 = 在盘最大 +1（当前在盘最大 `1790000000452-AddAutomationRules`，下一可用 `1790000000453`；当前在盘共 391 个迁移，以 `node scripts/check-migrations.mjs` 的输出为准），撞号由 CI `check-migrations` job（`scripts/check-migrations.mjs`）拦截。
- 迁移守卫链（同批跑）：`node scripts/check-migrations.mjs`（编号/命名/首尾/对称）、`node scripts/check-migration-symmetry.mjs`（up/down 对称）、`node scripts/check-enum-drift.mjs`（枚举漂移）、`node scripts/check-index-drift.mjs`（索引漂移）；本地启动靠 `main.ts` 的 `runBootstrapMigrations()` 经 `pg_advisory_lock` 加锁执行（`migrationsRun: false`，细节见 [../03-data/migrations.md](../03-data/migrations.md)）。
- 生成/执行：

```bash
cd apps/admin-api
npm run migration:generate -- src/migrations/<Timestamp>-<Name>   # 从实体 diff 生成
npm run migration:run                                             # 应用
npm run migration:revert                                          # 回滚（演练用）
```

迁移机制详解见 [../03-data/migrations.md](../03-data/migrations.md)。

### 3. 写 service / controller（含 RBAC）

参照 `project/projects.controller.ts` 的真实形态：

- **认证**：`JwtAuthGuard` 已通过 `app.module.ts` 的 `APP_GUARD` 全局挂载（`{ provide: APP_GUARD, useClass: JwtAuthGuard }`），controller 类上再显式 `@UseGuards(JwtAuthGuard)` 是 project 模块的写法；公开路由用 `@Public()` 豁免。
- **授权**：写面方法上加 `@UseGuards(RolesGuard)` + `@Roles(UserRole.ADMIN)`（project 的 POST/PATCH/DELETE 即此形态；读面 `@Get()` 无角色元数据 = 任何登录用户可用）。角色枚举来自 `../users/entities/user.entity.ts` 的 `UserRole`。

### 4. DTO 与 Swagger

- DTO 用 `class-validator` 装饰器 + `@nestjs/swagger` 的 `@ApiProperty`（真实范例：`src/modules/auth/dto/login.dto.ts`，`@ApiProperty({ example: "admin" })` + `@MaxLength(128)`）。
- Swagger UI 仅非生产环境暴露（`src/main.ts` SEC-06，路径 `/api/docs`）。

### 5. 注册进 app.module

在 `src/app.module.ts`：import 模块类，加入 `@Module({ imports: [...] })` 数组末尾（真实先例：`ProjectsModule`、`ApiKeysModule`、`RuntimeModule` 都带一行来源注释）。需要新 env 的话**三处同批**：`src/config/configuration.ts` + `app.module.ts` 的 Joi `validationSchema` + `apps/admin-api/.env.example`（SEC-09/FEAT-19 等多轮先例，Joi 漏注册会被 ARCH-27 审计口径盯上）。

### 6. 导出 openapi.json 并同步前端类型

`openapi.json` 的**唯一写入方**是 e2e spec `test/openapi-export.e2e-spec.ts`（ARCH-23 裁定，勿用其他路径导出，需 DB+Redis）：

```bash
cd apps/admin-api && npm run swagger:export   # 重新导出 openapi.json（需 DB+Redis）
cd ../../apps/admin-web && npm run gen:api-types   # 重新生成 src/types/generated/api-types.ts
```

两者产物必须同 commit 提交，否则 CI `api-types-drift` job（`.github/workflows/ci.yml`）双红。

### 7. 测试

- 单测放 `modules/<name>/__tests__/*.spec.ts`（jest，`testRegex: .*\.spec\.ts$`）。当前全仓 `src/` 下 `__tests__` 有 1387 个 `*.spec.ts`，集成 e2e 在 `test/` 有 127 个 `*.e2e-spec.ts`。
- 覆盖率门槛（`apps/admin-api/package.json` 的 `jest.coverageThreshold.global`）：**branches 70 / functions 76 / lines 87 / statements 86**（%），**只增不减**是多轮纪律。
- 日常改动后首选增量验收门 `make check`（按工作区改动收缩：`codegraph sync` → 受影响包 typecheck → 改动文件 eslint → 相邻单测）；改完迁移再手动补 `node scripts/check-migration-symmetry.mjs`。

```bash
make check                                       # 增量验收门（仓库根）
cd apps/admin-api
npm run test:full                                # typecheck:specs + 全量 jest
npm run test:cov                                 # 带覆盖率门槛校验
npm run test:e2e -- --runInBand -t "<新模块 e2e>" # 如新增了 e2e spec
npm run lint && npm run typecheck
```

### 8. 文档与地图同步（漏了会在守卫里红）

新增模块会改变多个被机检的数字/清单，必须同批更新：

- `docs/atlas/05-interfaces/rest-api.md`：路由前缀数、controller 文件数（当前 296 个 controller / 246 个路由前缀；`node scripts/check-interface-maps.mjs` 实测值与文档不一致即红）。
- `docs/atlas/01-apps/admin-api/modules/<name>.md`：新模块一篇 + `admin-api/README.md` 模块表补一行（`check-atlas-counts.mjs` 校验模块规模 113——当前 `src/modules/` 下 113 个业务模块 + `DomainEventModule`/`TracingModule` 两个 @Global 支撑模块）。
- 若产生新的审计动作：`audit` 动作清单当前 379 个动作 / 85 个域（`node scripts/check-audit-actions-doc.mjs` 校验与代码一致）；动作标签在 zh/en 两份词条里都要有（`check-interface-maps` 校验 246 个有标签动作全覆盖，530 个键双语齐全）。

## 验收清单

- [ ] 模块注册进 `app.module.ts`，启动无 DI 报错（`npm run start:dev` 冒烟）
- [ ] `node scripts/check-interface-maps.mjs` 与 `node scripts/check-atlas-counts.mjs` 绿（路由前缀/controller/模块数已同步）
- [ ] 新模块有 atlas 文档，且进了 `docs/atlas/01-apps/admin-api/README.md` 的模块表（该表是模块索引的单一位置）
- [ ] 实体文件名匹配 `*.entity.ts`，`npm run migration:run` 成功；迁移时间戳已在认领板分配表登记；`node scripts/check-migrations.mjs` 与 `node scripts/check-migration-symmetry.mjs` 绿
- [ ] 写面有 `@Roles(...)` 收口，读面/写面策略与 project 模块同形态
- [ ] DTO 有 `@ApiProperty`，`npm run swagger:export` 后 `openapi.json` 含新端点
- [ ] `apps/admin-web` 已 `npm run gen:api-types`，CI `api-types-drift` 绿
- [ ] `__tests__/` 有 spec，`make check` / `npm run test:full`（含 70/76/87/86 覆盖率门）全绿
- [ ] 新 env（如有）三处同批登记（`configuration.ts` + Joi schema + `.env.example`）
- [ ] 认领板对应行改 `done` + commit hash

## 常见坑

- **迁移撞号**：不登记分配表直接建文件，CI `check-migrations` 拦截；并行会话同时领任务时先查板。
- **openapi 双写入路径**：曾因 `apps/admin-api/scripts/export-openapi.ts`（ts-node）与 Jest 路径枚举反射不一致导致 drift 双红——只用 `npm run swagger:export`（委托 Jest spec），ts-node 路径仅留档勿运行。
- **新 env 只改 configuration.ts**：Joi schema 未注册时测试/生产校验口径漂移，务必三处同批。
- **实体放错位置**：不放 `modules/**` 下或文件名不以 `.entity.ts` 结尾，CLI 迁移路径加载不到元数据（`data-source.ts` 头注的 AUTH-01 教训）。

## 相关文档

- [../01-apps/admin-api/modules/project.md](../01-apps/admin-api/modules/project.md) · [../01-apps/admin-api/modules/auth.md](../01-apps/admin-api/modules/auth.md)
- [../03-data/migrations.md](../03-data/migrations.md) · [../05-interfaces/rest-api.md](../05-interfaces/rest-api.md)
- [add-new-web-page.md](add-new-web-page.md)（消费端）· [task-board/README.md](task-board/README.md)
- 仓库根 `docs/feature-dev-workflow.md`（既有流程文档）
