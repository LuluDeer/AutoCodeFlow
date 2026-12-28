# 仓库脚本地图
> 所属: docs/atlas/06-infra · 最后核对: 2026-12-28 · 对应代码: Makefile（43 个目标）、dev.sh、start-dev.sh、init-db.sh、scripts/（根 344 个条目：239 个 `.mjs` + 57 个 `.sh` + 3 个 `.cjs` + 1 个 `.py` + 若干 json/md；另有 `api-i18n/`、`brand/`、`docs/`、`fixtures/`、`lib/`、`ui-audit/` 六个子目录）、package.json scripts

## 入口脚本（仓库根）

| 脚本 | 作用 | 关键点 |
|---|---|---|
| `dev.sh [start\|infra\|stop\|status\|clean]` | 薄转发壳（E-P2-P5 收口）：`start`→`make dev`、`infra`→`make infra-up`、`stop`→`make infra-down`、`status`→`make status`、`clean`→`make clean`；不再自维护第二套流程 | 行为一律以 Makefile 目标为准（真正的 infra compose → install → 迁移 → 并行起服务经 `scripts/dev-supervisor.sh` 监工完成）；`clean` 经 `make clean` 清理构建产物与缓存 |
| `start-dev.sh` | 较老的启动脚本：根 compose 起 `postgres redis` → 起本地 PG/Redis 自检 → install → 起 admin-api + admin-web（不起执行器） | 容器名硬编码 `autoflow-postgres-1/autoflow-redis-1` |
| `init-db.sh` | 初始化数据库：psql 连通检查 → `typeorm migration:run` → 检查并创建 admin 用户 | 连接参数经**环境变量前缀**传给 ts-node（防注入，勿改回内插写法）；密码取 `INITIAL_ADMIN_PASSWORD`（兜底 admin123） |
| `deploy.sh` | 生产/测试双模部署（source / docker，含失败自动回滚，见 [deployment-and-ci.md](deployment-and-ci.md)） | `--mode source\|docker`、`--env`、`--build`、`doctor`、`rollback` |
| `install.sh`（`scripts/install.sh`） | 执行器一键安装脚本 | 与 `apps/admin-api/src/modules/executor/install-script.content.ts` 单一事实源生成同步（经 `GET /api/executors/install.sh` 下发），改后跑 `gen-install-script-content.mjs` |

## Makefile（43 个目标）

| 分组 | 目标 | 说明 |
|---|---|---|
| 开发与基础设施 | `dev`、`install`、`infra-up`、`infra-down` | 一键拉起 PG/Redis、校验依赖、跑迁移并由 `scripts/dev-supervisor.sh` 监工并行拉起四应用 |
| 构建与生产启停 | `build`、`start`、`stop`、`restart` | Docker Compose 构建与启停 |
| 质量与增量验收门 | `test`、`lint`、`typecheck`、`check` | 前三项委托 `npm run test:unit` / `lint:all` / `typecheck:all`（ARCH-20）；`make check` 调 `scripts/check.mjs` 做改动文件收缩门（`codegraph sync` → 受影响包 `tsc --noEmit` → 改动文件 `eslint` → 相邻单测） |
| 语义与参考库检索 | `sem`、`sem-index`、`sem-sync`、`ref` | `sem*` 调 `scripts/sem-search.py` 做中文自然语言向量检索与增量索引刷新；`ref` 跨参考库代号检索（严格遵守代号制） |
| 前端几何/布局审计与 i18n | `ui-audit`、`ui-audit-selftest`、`ui-audit-diff`、`i18n-units`、`check-i18n-units` | `ui-audit*` 调 `scripts/ui-audit/` 做 25 维真 Chromium 跨端布局审计与基线差集比对；`i18n-units` / `check-i18n-units` 生成与校验 `apps/admin-web/src/i18n/units.generated.ts` |
| 数据库迁移 | `db-migrate`、`db-migrate-revert`、`db-migrate-gen` | 委托 `apps/admin-api` TypeORM 迁移命令 |
| 本地演示与场景演练 | `demo`、`demo-down`、`demo-reset`、`demo-desktop`、`demo-desktop-agent`、`demo-desktop-diagnose`、`demo-headless-agent`、`demo-ops-agent`、`demo-seed`、`demo-seed-selftest` | 隔离端口演示栈、桌面/Headless/Ops Agent 演示与演示数据种子 |
| 部署与体检 | `deploy`、`deploy-source`、`deploy-dry-run`、`doctor`、`selftest-deploy` | 委托 `./deploy.sh` 双模部署、干跑、环境体检与部署脚本自检 |
| 运维与清理 | `logs`、`status`、`clean`、`help` | 容器日志、健康检查端点提示、只清 `apps/* packages/*` 构建产物（保留根 `node_modules`） |

## package.json scripts（根，统一入口）

- 测试族 `test:*`：api / node / python / web / cli / mcp / pypi / sdk-py / node-sdk / lib-http / lib-ai / lib-notify / lib-db / desktop / registry-npm / private-registry(:live,:dispatch) / arch31-multi-instance / arch31-rollout / arch31-outbox / arch31-outbox-dup / pull-dispatch / control-plane-pull / oidc-sso / nginx-sse / ha-compose / compose-sandbox / qa05-callback-tier / env-drift / alerts / qwen / agent / sop / docs / guards(:repo,:selftests,:chain) / unit。
- `typecheck:*`：api / node / cli / mcp / node-sdk / desktop / web / all。
- `lint:*`：api / web / **node（已接入 ESLint：`cd apps/executor-node && npx eslint src --ext .ts`）** / all。`build:*`：web / node / node-sdk / cli / mcp / desktop / docs-site / `bundle:executor`。
- OpenAPI 链：`openapi:export`、`gen:api-types`（见 [../05-interfaces/README.md](../05-interfaces/README.md)）。
- 聚合与工具：`ci:preflight`（`run-guards-chain.mjs` 157 步 + `typecheck:all`）、`check:precommit`、`demo:seed(:selftest)`、`demo:failure:seed(:selftest)`、`load-test`、`bench:micro(:selftest)`。

## scripts/ 目录（根 344 个条目 + 6 个子目录，分类清单）

> 下表按职责分类，**不是全量清单**（仅列有文档价值的代表项）。要确认某个脚本是否存在、被谁调用，直接 `ls scripts/<名>*` 并在 `package.json` / `.github/workflows/ci.yml` 里搜。

### 开发辅助、增量门与前端视觉布局审计（`scripts/ui-audit/`）

| 脚本 / 目录 | 说明 |
|---|---|
| `scripts/check.mjs` | `make check` 背后实现：按未提交改动（或 `--files`）收缩执行 `codegraph sync` → 受影响包 `tsc --noEmit`（跨 3+ 包转全量）→ 改动文件 `eslint` → 同目录/`__tests__` 相邻测试（改桌面渲染层补跑 `test:renderer`） |
| `scripts/sem-search.py` | `make sem` / `make sem-sync` 实现：基于 `.codegraph/codegraph.db` 符号表调用本地 embedding 模型做中文自然语言候选文件检索，查询前自动增量刷新 |
| `scripts/ui-audit/` | **跨端 25 维前端几何/遮挡/排版/对比度/暗色漏白/吸顶碰撞真 Chromium 审计体系**：`run-ui-audit.mjs`（双端 186 例基线 + `--extended`/`--interactions`/`--locale en`/`--data stress`/`--narrow`/`--scroll-sweep`/`--fail-on err`，输出 `audit-report.json`、`audit-summary.md`、`review.html` 与叠层标注图 `shots/*.png`）、`probe.mjs`（零依赖纯 DOM 探针与叠层渲染）、`probe.selftest.mjs`（正负样本真 Chromium 25/25 自检）、`fixtures.mjs`、`compare-audits.mjs`（`make ui-audit-diff` 差集门禁） |
| `scripts/run-guards-chain.mjs` + `scripts/guards-chain-steps.json` | 离线静态守卫链统一编排器（当前 **157 步**），由 `scripts/ci-chain-parity-guard.mjs` 保证每一步在 CI workflow 均有对应调用者 |

### 全链编排（起真实栈）

| 脚本 | 说明 |
|---|---|
| `e2e-full.sh` | 根级 **52 例** Playwright e2e 编排（legacy 四份 spec，CI 与本地同一入口）；PG+Redis→admin-api→executor-node 注册在线→vite；`SKIP_DOCKER=1` 复用外部依赖（CI 用） |
| `load-test-stack.sh` | QA-05/BUG-19 容量压测编排（同栈形态，末段驱动 `load-test.mjs`；含 RSS/CPU/DB 池/事件循环水位采样） |
| `chaos-drill.sh`（+ `.selftest.sh`） | QA-06 混沌注入演练：注入→断言→恢复→二次断言 |
| `ci-local.sh` | 本地一条命令复刻 `ci.yml` 的主要测试 job（静态守卫族/selftests/docs 等见 `npm run ci:preflight` 与 `npm run test:guards`） |
| `start-isolated.sh` / `stop-isolated.sh` | 隔离启动/停止（不干扰本机已有服务） |
| `nginx-sse-selftest.mjs` | BUG-17 反代 SSE 真机门禁，详见 [nginx-and-reverse-proxy.md](nginx-and-reverse-proxy.md) |
| `dev-supervisor.sh`（+ `.selftest.sh`） | `make dev` 多服务进程组监工（兼容 macOS bash 3.2，任一退出或 Ctrl-C 整组回收无孤儿进程） |

### 压测/基准

| 脚本 | 说明 |
|---|---|
| `load-test.mjs`（+ `load-test.README.md` + `.selftest.mjs`） | 零依赖压测工具；场景 `tasks` / `sse` / `callback`（详见 README） |
| `micro-benchmark.mjs`（+ `.selftest.mjs`） | 微基准 |
| `qa05-callback-tier-selftest.mjs` | QA-05 回调 10k/分钟档：探针执行器造 1000 个 RUNNING 执行 → 100×100 批量回调（`npm run test:qa05-callback-tier`） |

### 种子/演示数据

`demo-seed.mjs`（`demo-` 前缀任务 + `demo-sop-` 前缀 SOP + `demo-app` 演示应用，幂等按 name/slug 复用；应用走上传端点落版本快照）、`demo-failure-seed.mjs`、各自 `.selftest.mjs`——需 admin-api 已启动。

### 校验/门禁（零依赖或只读）

| 脚本 | 说明 |
|---|---|
| `check-migrations.mjs`（+ `--selftest`） | ARCH-29 迁移时间戳唯一 + 分配表注册校验（CI job） |
| `check-migration-symmetry.mjs`（+ `--selftest` + `migration-symmetry-baseline.json`） | 迁移 `up()`/`down()` 可逆对象对称性与 `CONCURRENTLY` 一致性棘轮（CI） |
| `audit-verify.mjs`（+ `audit-verify.lib.mjs` + `.selftest`） | SEC-10 审计防篡改验证：append-only 触发器存在性 + 只读校验 |
| `bug18-private-registry-selftest.mjs`（+ `-dispatch-`） | 私服 npm/PyPI 契约闸（CI 跑 `--dry-run`） |
| `registry-npm-config.selftest.mjs` | Verdaccio 配置自检 |
| `check-consumer-routes.mjs`（+ `--selftest`） | A4 消费方路由快照守卫：mcp/CLI 硬编码路由 ⊆ `openapi.json`（CI） |
| `check-openapi-response-schema.mjs`（+ `--selftest` + 基线/白名单 json） | ARCH-23/N-12 响应体 schema 覆盖率棘轮（CI） |
| `check-enum-drift.mjs` / `check-index-drift.mjs` / `check-failure-reasons.mjs` | TS 枚举 ⊆ PG 枚举 / 实体索引 ⊆ 迁移 DDL / `failureReason` 四方对齐（均 CI 门禁，秒级） |
| `check-env-drift.mjs` / `check-alerts-rules.mjs`（+ `--selftest`） | `.env.example` ↔ 三端 configuration 漂移 / 告警规则（含 Grafana dashboard 同源）结构守卫（均 CI） |
| `check-lint-gates.mjs` / `check-no-hoisting.mjs`（+ `--selftest`） | lint 门禁覆盖守卫 / ARCH-28b 禁 hoisting 安装模型守卫（均 CI） |
| `check-dependency-review.mjs`（+ `--selftest`） | SEC-06 豁免清单复查机制：到期 fail-closed + CI 豁免 ↔ 注册表双向对账 |
| `check-desktop-bundle-drift.mjs` / `check-desktop-update-chain.mjs` / `check-desktop-rollback-path.mjs` | bundle 语义漂移闸 / 桌面更新链元数据守卫 / 桌面端旧包回退路径守卫 |
| `check-compose-sandbox.mjs` / `check-sandbox-limit-order.mjs` | SEC-07 沙箱 compose 守卫 / 任务内存上限严格小于容器 `mem_limit` 次序守卫 |
| `check-release-config.mjs` / `check-release-hygiene.mjs`（+ 同名 `.md` 手册） | 发版配置一致性（release-please ↔ `release.yml`）/ 发布卫生守卫 |
| `check-shell-multibyte-var.mjs` | shell 变量名吞多字节字符守卫（macOS bash 3.2 回归，CI） |
| `check-web-type-drift.mjs` / `check-web-type-field-drift.mjs` | `admin-web` 手写 API 类型名与字段级漂移棘轮守卫 |
| `generate-executor-protocol.mjs` | A3 协议双生成器：`protocol.json` → zod + pydantic（CI `gen:protocol` diff 闸） |

> selftest（`.selftest.mjs` / `.selftest.sh` / `--selftest`）模式：不连真库，用临时沙箱验证判据本身——CI 与本地都跑，改判据时先改 selftest。

### 文档与图谱守卫（`npm run test:docs` 族 + CI）

| 脚本 | 说明 |
|---|---|
| `scripts/docs/check-docs.mjs`（+ `.selftest.mjs`，61 例） | 10 判据：死链 / 孤儿 / 根目录洁癖 / 正文裸路径 / 文件:行号锚点 / README 三语切片 / ADR 结构 / 发版公告五节 / 部署迁移顺序 / 交接文件·PLAN-CLAIMS 体积预算 |
| `scripts/docs/rotate-handoff.mjs` | `docs/AGENT_HANDOFF.md` 滚动归档：超预算后把较早交接段按月份滚入 `docs/archive/handoffs/`（逐字保留、只重写相对链接） |
| `scripts/docs/check-doc-style.mjs`（+ `.selftest.mjs`，38 例） | 单 H1 / 层级 / 空表格行 / 新鲜度标记 / 代码围栏语言 / 表格对齐 |
| `check-atlas-counts.mjs` | atlas 数字断言守卫：113 模块 / 391 迁移（首尾校验）/ 7 应用 / 52 e2e 例 / `07-testing` 12 项测试计数与复核命令 / 47 selftest 算式 |
| `check-interface-maps.mjs` + `check-audit-actions-doc.mjs` + `mcp-doc-params-guard.mjs` + `check-cli-doc.mjs` | REST 246 前缀与 296 controller / MCP 100 工具（27 分域 + 参数列）/ CLI 145 子命令 / SDK `2.8.0` / 审计动作标签映射（246 动作与 530 双语键）及 `audit.md` 全量 379 个 action 对账 |
| `check-metric-docs.mjs`（+ baseline/allowlist json） | Prometheus 指标文档双向覆盖棘轮（65 个已注册指标） |
| `check-size-caps.mjs` | 单文件行数棘轮（`source-size-baseline` 只减不增） |
| `check-brand-drift.mjs`（+ `.selftest.mjs`） | 品牌资产源头与落地副本一致性守卫 |
| `check-infra-doc-counts.mjs` / `check-sdk-docs-truthfulness.mjs` | 基础设施文档计数（10 workflow / 52 job / 2290 行 `deploy.sh` / 391 迁移 / 20 compose 服务与 8 常驻服务）/ SDK 文档真实性守卫 |
| `check-guards-wired.mjs` / `ci-chain-parity-guard.mjs` / `check-selftests-wired.mjs` | 守卫两面接线与覆盖计数哨兵 / `guards-chain-steps.json` CI 对等校验 / selftest 接线守卫 |

### 文档截图（`docs/assets/screenshots` 的生成器）

`capture-docs-screenshots.mjs`（Playwright）——起好真栈（PG/Redis + admin-api + admin-web + 演示数据）后一条命令重拍中台 **24 页** × 中英双语（含审批中心、知识库、值守排班与运维作战室等）：登录走真实 API、token 注入 `autoflow-auth`、语言切 `autoflow-lang`、详情页 id 从 API 现取、隐藏 dev-only 的 TanStack Query 调试浮球。参数：`--base-url/--api-url/--username/--password/--only/--lang/--out`。拍完照例 `pngquant --quality=78-96` 压缩。

### 桌面端文档截图

`capture-desktop-screenshots.mjs`（Playwright `_electron`）——`cd apps/executor-desktop && npm run build` 后，用 `ELECTRON_USER_DATA_DIR` 指向临时目录（不碰真实 `~/Library/Application Support`）拉起打包产物，按语种写入浅色主题与 `uiLanguage` 后截 **8 视图 × 2 语种**（1440×900；向导 660×780）：首启向导（`ACF_FORCE_WIZARD=1`）、状态监控、执行历史、本地应用详情、本地 AI 工作台、数字员工个人节点、模型提供商设置与 7 维 Local Doctor 抽屉。注册默认走 pull 模式并固定 RFC 5737 文档网段 `192.0.2.10`（不调用 `os.networkInterfaces()` 读取真实内网 IP，`--lan-address` 仅接受 `192.0.2.0/24`）；凭据与演示数据只写入临时目录、退出即删。参数：`--api-url/--secret/--username/--password/--lang/--only/--out/--lan-address`。

### 执行器协议链（A3）

`generate-executor-protocol.mjs`（`protocol.json` → zod + pydantic 双生成）、`check-protocol-three-way.mjs`（真跑两侧实现比对）、`check-protocol-breaking.mjs`（破坏性变更闸 + baseline/ack，另有 `protocol-four-way-allowlist.json`）、`executor-protocol-layer-race-selftest.mjs`（真 HTTP × 真 PG，不进离线链）、`mcp-tools-probe.cjs`（MCP 工具面 stdio 握手断言，**100 工具**）。

### ARCH-31 多实例

`arch31-multi-instance-selftest.mjs`（同实例第 3 条流 503/另一实例可建）、`arch31-outbox-claim-selftest.mjs`（outbox 认领）、`arch31-outbox-duplication-selftest.mjs`（outbox 投递去重）、`arch31-rollout-cross-instance-selftest.mjs`（跨实例发布）。

### 文档/安装同步链（生成物 ↔ 源头，CI diff 闸）

`gen-install-script-content.mjs`（`install.sh` → `install-script.content.ts` 单一事实源生成器，E-38）、`install-artifact-sha256.selftest.sh`（`install.sh` 的 X-SHA256 校验块回归自检，CI）。跨目录同类：`packages/docs-site/scripts/sync-check.mjs`（DOC-09 站点 ↔ 源头文档九面机检，含四包 lockstep 版本标记锁）。

### 行为自检族（有 docker 真跑全链，无则显式 skip 退 0）

`oidc-sso-selftest.mjs`、`pull-dispatch-selftest.mjs`（ARCH-32 任务派发零入站依赖）、`control-plane-pull-selftest.mjs`（ARCH-33 控制面 pull 命令队列，`unreachable-nat-host.invalid` 对照证明）、`ha-compose-selftest.mjs`、`bug07-windows-selftest.mjs`（Windows detached/信号深验，windows CI job 专跑）——除 bug07 外均接入 `ci.yml` `selftests` 分组清单。

### Agent / Qwen 源码级检查

`agent-runtime-check.mjs` / `agent-boundary-check.mjs` / `agent-trigger-check.mjs` / `agent-context-token-audit.mjs` / `agent-event-projection-audit.mjs`（`test:agent`）、`agent-sop-check.mjs`（`test:sop`）、`qwen-runtime-check.mjs` + `ai-qwen-structural-check.mjs`（`test:qwen`）——零依赖源码契约守卫。

### 运维/杂项

`pg-backup.sh`（+ `-entrypoint.sh`，PG 定时备份容器入口）、`pg-provision.lib.mjs`、`warm-interpreters.sh`（预热解释器 venv）、`gui-x11-s2-verify.mjs` / `gui-x11-s2-xvfb-verify.mjs`（GUI X11 一次性验收）、`verify-config.cjs`、`merge-admin-web-coverage.mjs`（4 分片 Istanbul 覆盖率并集合并门）。

### 打包

`bundle-executor-artifact.sh` — 生成 `executor-node.tar.gz` 安装 artifact（dist+package.json+生产 node_modules），供 `GET /api/executors/artifact/executor-node.tar.gz` 下发（N24 根治）。

## 常见坑

1. `dev.sh` 与 `start-dev.sh` 行为不同（后者不起执行器、容器名硬编码）；新环境一律用 `dev.sh` 或 `make dev`。
2. 多数 selftest 脚本起真实容器/端口，**并行跑会撞端口**；CI 已隔离，本地逐个跑。
3. `e2e-full.sh` 每次全新库（时间戳库名）消除种子残留；别在共享库上跑。
4. `install.sh` 改动后需跑 `gen-install-script-content.mjs` 同步后端内嵌副本，否则下发脚本与仓库漂移。

## 相关文档

- [../07-testing/README.md](../07-testing/README.md) — 测试策略、前端 `ui-audit` 审计与自测脚本细目
- [deployment-and-ci.md](deployment-and-ci.md) — CI job 与脚本的对应
- [nginx-and-reverse-proxy.md](nginx-and-reverse-proxy.md) — `nginx-sse-selftest` 细节
