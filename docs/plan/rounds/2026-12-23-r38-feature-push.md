# R38 · 数字员工功能推进与分支收口

> 开始：2026-12-23 18:00（Asia/Shanghai）
> 基线：`develop@d25cc195e`（CI 绿）
> 目标（用户原话）：「自主推进项目开发，一切以功能先上为准，高效推，不要死磕测试……最好就是多维度多 agent 协作，调研参考库本项目缺少或者需要补充完善新增的点……数字员工 技能市场 agent 协作 应用授权 a2a 等等还有很多要做呢。另一个 agent muse 搞了几个分支但是 gh action 有问题，你接手它的内容……最后要回到 develop 分支上……阶段性搞可能快很多」
> 当前状态：**S1 分支收口进行中**（5 个 muse 功能分支已合并为单一集成分支，全量 typecheck/lint/adjacent test 20/20 绿）

## 1. 本轮目标与边界

1. **接手 muse 的 5 个功能分支**（PR #254~#258），修掉真实 CI 红灯，一次性合回 `develop`。
2. **阶段化验收**：不再「一个功能一次全量回归」，改为**一个阶段一次集成验证**。
3. **多维度功能推进**：技能市场、A2A / agent 协作、应用授权——先调研参考库与本仓现状，产出可实施清单，再按 P0 落地。
4. **约束**：不降守卫阈值/断言换绿；不改 `.env`；不提交 `artifacts/`；不新增依赖；不提交真实密钥；参考库一律写代号（R1~R6）。

## 2. 为什么要阶段化

原节奏：每个功能分支各自推 CI（63 个 job / 20+ 分钟），红了再修再推。5 个分支 = 5 轮全量 CI。
本轮改为：**5 个分支先本地合并成一个集成分支 → 一次 `make check` + 一次定向修 → 一次 push**。
实测 5 个分支互相**零代码冲突**（只有 `docs/AGENT_HANDOFF.md` 与 `docs/adr/README.md` 两个文档索引冲突，按并集解决），阶段化代价极低。

## 3. 分支收口实况（S1）

| PR | 分支 | 规模 | 内容 | 合入 |
|---|---|---|---|---|
| #254 | feat/client-employee-module | +4424/-151 | 客户端数字员工第三模式原生模块（ADR-054） | 已合入 |
| #255 | feat/employee-phase2-backend | +1185/-6 | desk 记忆只读面 + 会话产物列表（二期后端第一批） | 已合入 |
| #256 | feat/workbench-conversation-redesign | +1392/-441 | 工作台对话页信息层级重构第一批 | 已合入 |
| #257 | feat/cli-mcp-employee-surface | +1566/-67 | CLI employee 命令组 7 叶子 + MCP 4 工具 | 已合入 |
| #258 | feat/executor-local-capability | +529/-4 | dispatch_to_my_node 派活到 personal 执行器（ADR-055） | 已合入 |

集成验证（本机，单测/静态级，**未越级**）：
- `make check` **20/20 PASS**（admin-api / admin-web / executor-node / executor-desktop / acf-cli / mcp-server / node-sdk 全 typecheck + lint + 相邻测试），exit 0。
- 冲突仅 2 个索引类文档，代码零冲突。

## 4. CI 红灯归因

逐 job 用 GitHub API 核对 `conclusion` 与**失败步骤名**（`gh pr checks` 只给 "fail"，会把 cancelled 也显示成 fail，**不可作为归因依据**）：

| job | 出现在 | 真实归因 | 处置 |
|---|---|---|---|
| `desktop-macos-bundle` | #254/#256/#257 | **cancelled，不是 failure**——`gh api .../jobs/<id>` 返回 `conclusion=cancelled` 且 `steps=[]`（并发组取消，一步都没跑） | 无需修 |
| `desktop-uv-bundle-gate` | #255/#256 | 同上，cancelled | 无需修 |
| `check-migrations` → `static-g-28` | #257 | muse 分支基线早于 R37 的 `review_by` 续期提交，时间型判据过期。**当前 develop 上基线已续到 2026-12-30/2027-02-01/2027-03-31/2027-06-30，无过期条目** | 基线更新即自愈，**不需要改数据**；本地 `check-size-caps` 与 `--selftest 47/47` 均绿 |
| `admin-api-test (3)` | #257 | `Initialize containers` 步骤：Docker Hub `toomanyrequests: Data limit exceeded`，与代码无关 | 重跑即绿 |
| `admin-api-test (3)` | #254 | 真失败：`Unit tests (shard 3/4)`，`agent-runtime-control-crossreplica.spec.ts` 1 failed / 3308 passed | 已修（见 §4.1） |
| `e2e-full` | #254 | 真失败：`agent-resume-bullmq.spec.ts`「旧 completed 原样保留…」promise rejected | 已修（见 §4.1） |
| `admin-api-e2e-extra` | #254 | `Agent realtime cross-instance L3` 步骤：relay subscriber 建立时序 | 已修（见 §4.1） |
| `desktop-e2e-smoke` | #254 | Playwright _electron 冒烟：bridge 白名单未登记 ADR-054 的 14 个 employee 通道 | 已修（见 §4.1） |
| `selftests-misc` | #258 | 新增 `dispatch_to_my_node` 后内部工具按名登记清单未同步 | 已修（见 §4.1） |

### 4.1 修复内容（已提交 `a7530beff`）

真正的代码级红因只有一个模式：**PR254 起的会话归属校验让老夹具失效**。

| 失败 | 根因 | 修法 |
|---|---|---|
| crossreplica spec「deny 后自动恢复」 | `decideApproval` 先过归属校验，夹具 session 缺 `createdBy` → 被判非本人，与「会话不存在」同形 404 | 夹具补 `createdBy: "user:admin"`（与生产同形），**断言未改** |
| bullmq 恢复契约 | 同上，fixture session 缺归属列 | 同上 |
| 跨副本 e2e「relay subscriber 未建立」 | `streamSession` 的 `ensureSubscriber` 现在落在归属校验**之后**，不再同步完成 | 改为 `waitFor` 等它出现（10s 上限，**等不到仍转红**），不是放宽断言 |
| 桌面冒烟 bridge 白名单 | ADR-054 的 14 个 `acfConsole.employee*` 通道已落地但白名单没登记 | 补进白名单，保持「新增即红」 |
| 工具面计数 | 新增 `dispatch_to_my_node` | 按名登记同步，MCP↔DTO 对账 67 条一致 |

## 5. 进度登记

| 时间 | 动作 | 证据 |
|---|---|---|
| 18:00 | 建集成分支 `integration/r38`，合并 5 分支 | `git log`：5 个 merge commit |
| 18:03 | `make check` 集成验证 | `artifacts/cache/make-check2.log`：20/20 PASS，EXIT=0 |
| 18:05 | 派发 6 个 agent（3 修 + 3 调研） | fix-sizecaps / fix-toolcount / fix-desktop-bundle / gap-skills / gap-a2a / gap-authz |
| 18:18 | S1 修复提交 `a7530beff` + 推 develop | `make check` 17/17；CI run 51307689818 |
| 19:05 | 三份缺口调研落盘并入 `docs/plan/r38/` | 技能市场 434 行 / A2A 333 行 / 应用授权 345 行 |
| 19:20 | S2 三条 P0 实现落地（四个主题提交） | `bcfb72fd3` capability、`addddf251` a2a、`c68a89fb3` app-clients、`ee8dcb3eb` 接线与生成物 |
| 19:30 | 守卫面逐条收口 | `eb5681350`（凭据列 / 枚举 / 类型棘轮 / 覆盖基线 462-480） |
| 20:10 | S3 两片并行功能落地（安装语义 / 主动汇报） | `241d86cfe` capability P0-4（迁移 0251 + 模块 21 例）、`e979d459a` employee 主动汇报（迁移 0252 + 32 例） |
| 20:27 | 修历史迁移 233 的 down（真 PG 才暴露） | `756df0b16`：drill 用例 7/7，对称守卫 208/0 |
| 20:46 | 接线 + 生成物 + 守卫同步 | `ef18ac3f1`：openapi 432 paths、覆盖基线 469/487、时区豁免 +1 |
| 21:20 | 整包回归定位（非代码红） | 20 个 real-pg 套件因缺 `DB_PASSWORD` 报认证失败；补齐后 934 个 suite 仅 2 个守卫 spec 红，判据已修正 |

## 6. S2 · 三条 P0 落地（本轮功能增量）

调研产出后按「不动他人写域、纯加性、依赖顺序」挑了三条 P0 并行实现，写域互斥、迁移号预分配（0248/0249/0250），lead 独占 `app.module.ts`、生成链与守卫面。

| 缺口 | 本轮落地 | 关键设计 |
|---|---|---|
| 技能市场 P0-1：目录读面无可见性过滤（**任何登录用户都能列全部能力**） | `GET /capabilities` 服务端过滤+分页（kind/visibility/sourceType/q）、新增 `GET /capabilities/:key`；列表与详情同一判据 | `findAll()` 的**全量对账语义保留**给 `resolveFor`/`dumpFor`（改的是控制器层，不是内部服务），避免把对账面收窄；`project` 可见性当前 fail-closed 仅 ADMIN（`capabilities` 无项目归属列，放行即泄露） |
| 技能市场 P0-3：清单无可校验指纹 | `contentHash` 纯函数 + 列 + 迁移回填；create/update 服务端派生，请求体带该字段一律 400 | 规范化**复用** `sop-frontmatter` 的 `stableStringify`（不自创第二种 canonical 化）；`resolve`/`dump` 只作附加字段，ADR-040 的 dump 三栏契约一字未动 |
| A2A：对外无协议面（只有一堆工具） | Agent Card 发现（公开常量卡）+ `POST /a2a/tasks`（202 句柄）/ 查 / 取消 | ADR-050 红线：派发复用 `EmployeeDeskService.startSession`、状态复用 `work_item` 状态机、取消复用 `requestAbort`；`a2a_task` 只是映射行、**无 state 列**（状态读时派生，杜绝两处漂移） |
| 应用授权 P0-1：平台能答「你是谁」但答不了「你让谁代表你做什么」 | `app_clients` 注册表：client_id + secret 哈希 + 精确回调白名单 + 撤销终态 | 回调白名单**逐字节精确匹配**且两侧都要求 WHATWG 规范形态（挡 `../`、大写主机、默认端口、userinfo、fragment、通配）；secret 前缀 `acfcs_` 与 `acf_` 分流标记互不为前缀 |

命名口径：第三方接入方统一叫「接入客户端 / `app_client`」，避免与既有「应用（application，被部署的业务应用）」撞名（调研 §4.3 P2-3）。

## 7. 验收（分级，不越级）

| 级别 | 证据 | 覆盖 |
|---|---|---|
| 静态守卫 | `npm run test:guards:repo` 157/157 段 | 迁移注册/对称、索引漂移、枚举漂移、凭据列、类型棘轮、响应 schema 覆盖（462/480）、API 错误格式（542/542）、审计动作、atlas 计数、docs 9/9 |
| 单测 | `make check` 8/8 PASS；新模块 **47 suites / 647 tests**（其中 a2a 7 suites 61 例、app-clients 5 suites 66 例、capability 读面/指纹 53 例） | 分支逻辑、反证用例（他项目能力 404、改一字段指纹必变、回调变形全拒、撤销恒 false） |
| 真进程内集成（真 PG） | 本机 `autoflow` 库执行 `migration:run`：**206 条台账**；`capabilities` **184 行全部回填 contentHash**；`a2a_task`/`app_clients` 建表 + 7 个索引（含 `uq_a2a_task_caller_idempotency`、`uq_app_clients_clientId`、`uq_app_clients_name`）；`autoflow_test` 台账 206=206，e2e 就绪守卫绿 | 三张新表的 DDL、回填幂等、唯一约束真实存在 |
| **未做** | 浏览器/真机：市场页签「浏览→详情→指纹」真实点击、A2A 拿卡→建任务→轮询→取消的真进程链路、接入客户端注册页 | 这三条留待下一阶段 |

## 8. 已知边界

- `make check` 只到「单测/静态」级，**不证明**真实进程集成与浏览器路径。
- 迁移的 **down（revert drill）** 只过了静态对称守卫（`check:migration-symmetry` 206/0），本机未逐个执行 down/up；CI 的 `admin-api-migrations` job 会做 revert drill。
- `capabilities.contentHash` 保持 **NULLABLE**：仓库里十余处裸 SQL 种子（e2e/real-pg）直接 INSERT，加 NOT NULL 会整片转红，而给默认值等于伪造指纹。写入路径强制派生、读路径现算兜底，等种子统一走 service 后再收紧。
- `project` 可见性 = 仅 ADMIN 是**临时 fail-closed**：等 P0-4 的 `capability_installations` 带来归属维度后再开。
- A2A 的 `callerApiKeyId` 仍借 Key 属主身份（P0-4 未做），卡片显式声明 `delivery.webhook=false`（P0-2 未做）。
- 桌面端 `desktop-macos-bundle` / `desktop-uv-bundle-gate` 的「failure」实为 **cancelled**（并发组取消、steps 为空），非代码问题；本机 drift 校验 exit 0。
- 调研文档里标注的 R1/R6 未核实项、R5 索引库不可读等边界保留在各自文档的「残余」节。

## 9. S3 · 第四条与第五条功能（安装语义 + 主动汇报最小闭环）

S2 收口后按用户「阶段性推进、不要单点全量验收」的口径再切两片并行的纯加性功能，迁移号预分配 0251/0252，写域互斥（`capability-installation/**` 与 `employee/proactive/**`），lead 独占 `app.module.ts`/员工模块接线、生成链、错误码登记表、守卫面。

| 缺口 | 本轮落地 | 关键设计 |
|---|---|---|
| 技能市场 P0-4：「装」与「用」没有区分，只有全局启停 | 新表 `capability_installations`（0251）+ 模块 `capability-installation`：`POST /capabilities/:key/install`、`GET /installations`、`DELETE /installations/:id`（软删）、`GET /me/installations` | 核心是**部分唯一索引** `(capabilityId, scopeType, scopeId) WHERE uninstalledAt IS NULL`：重复安装幂等、卸载后可重装、版本落后**就地升级同一行**。表里没有任何参与授权判定的列——安装只授使用权，managed 仍只认 `hasManagedAuthorization`（ADR-040 §2），单测里有「安装前 deny / 安装后仍 deny」的钉住断言 |
| 数字员工 Phase 3：只有被动响应，没有主动汇报 | 新表 `employee_proactive_report` + `employee_proactive_mute`（0252）+ `GET/PUT /employee-proactive/:employeeId/mute`、`GET /employee-proactive/:employeeId/reports`；`@Cron` 经 `guardedCron` + leader 门禁 + 异常闸 | **不做第二套事件引擎**：信号从既有表事实（`work_item` / `agent_sessions ⨝ agent_thread` / `employee_decision`）推导，通知复用既有站内收件箱；4 个 env 键默认 24h 窗口 / 每员工每用户 1 次 / urgent bypass 关；部分唯一索引让扫描器反复推导同一批失败工作项不重复落行 |
| 历史迁移缺陷（真 PG 才暴露） | 修 `1790000000233` 的 down | 隔离 schema 用例走 `search_path=<temp>,public`，第一次 down 已删掉 temp 的 `work_item`，第二次 down 的 unqualified `DROP` 会沿 search_path 落 public 同名表，被 0249 的 `a2a_task.workItemId` 外键挡成 "other objects depend on it"。改法：先按 `current_schema()` + `to_regclass(format('%I.%I', current_schema(), $1::text))` 判存在，再执行**字面量** DROP（`EXECUTE format` 动态 SQL 会被 `check-migration-symmetry` 的文本扫描判成 6 条 missing-drop，此处不能用） |

### 9.1 守卫面同步（本轮真实改动）

- `apps/admin-api/scripts/pg-session-timezone-wiring-exemptions.json` +1 条：新真 PG 夹具 `employee-proactive.real-pg.spec.ts`（只连 `*_test` 库、独立 schema、不依赖会话时区）。
- `scripts/openapi-response-schema-baseline.json`：`--update` 上探 **462/480 → 469/487（96.3%）**，新增端点全部带 response schema；棘轮方向不变（仍只拦倒退与新增缺口）。
- 两个守卫 spec 的**判据修正**（不是放宽）：`write-guard-coverage` / `route-authz-matrix` 原本钉 `控制器类数 == 控制器文件数`，而 `capability-installation.controller.ts` 合法地在同一文件声明 `/installations` 与 `/me` 两个控制器。改为「每个 `*.controller.ts` **至少**贡献一个控制器类」（`filesWithController` 反查为空即红），比等号更贴近原意（防静默少扫），且不会把合法新增误判成扫描器失效。
- `docs/atlas/06-infra/deployment-and-ci.md` 空库全链迁移数 206 → **208**；`docs/atlas/03-data/entities/employee-proactive-report.md` 的 troubleshooting 死链改指 `08-workflows/troubleshooting/README.md`。

### 9.2 验收（分级，不越级）

| 级别 | 证据 |
|---|---|
| 静态守卫 | `npm run test:guards:repo`（`artifacts/cache/guards6.log`）；迁移 208 唯一且已注册、对称 208/0、枚举漂移 0、凭据列 36 全有 `select:false` 或豁免、响应 schema 469/487、API 错误格式 545/545、审计动作 136/144、atlas 计数、docs 9/9、会话时区接线 267 点（生产 3 / 豁免 264） |
| 生成链 | `swagger:export`（`JWT_EXPIRES_IN=15m NODE_ENV=test`）→ `inject-openapi-en`（3551 节点全覆盖）→ `gen:api-types` → `gen-api-reference-appendix`；`openapi.json` **432 paths**（新增 `/installations`、`/installations/{id}`、`/me/installations`、`/capabilities/{key}/install`、`/employee-proactive/*`），导出可复现（重跑后与提交内容逐字节一致） |
| 单测 | `make check`（`--files` 收窄）**7/7 PASS**；`capability-installation` 21 例、`employee/proactive` 32 例、admin-web `capabilities-*` 与主动汇报面板 13/13；**admin-api 整包 934 个 suite / 13.6k 例**（见 §9.3） |
| 真进程内集成（真 PG） | `autoflow_test` 台账 **208**；`capability_installations` / `employee_proactive_report` / `employee_proactive_mute` 三表与部分唯一索引真实建成；迁移 233 的 up×2 / down×2 drill（`business-object-work-item.real-pg.spec.ts`）**7/7 通过** |
| **未做** | 浏览器级：市场「安装 → 我装的 → 升级/卸载」真实点击、员工详情主动汇报面板的真实交互；CI 上的 Docker/ECR 拉取限流不属于代码级 |

### 9.3 整包回归口径的坑（记下来避免重犯）

`DB_DATABASE=autoflow` 会让 real-pg spec 的「只允许连 `*_test` 库」自检直接拒跑；而只给 `DB_HOST`、不给 `DB_PASSWORD` 时，spec 内的 `FILE_ENV` 回落取到的是 jest 注入的 `test-db-password`，于是 **20 个 real-pg 套件**一律报 `password authentication failed for user "autoflow"`——看起来像代码级红，实际是环境变量缺口。正确跑法：

```bash
cd apps/admin-api && DB_HOST=127.0.0.1 DB_DATABASE=autoflow_test \
  DB_PASSWORD=<infra 密码> npx --node-options='--experimental-vm-modules' jest --maxWorkers=2
```


## 10. 收口（最后一轮实测数字）

| 门 | 命令 / 对象 | 结果 |
|---|---|---|
| 静态守卫全量 | `npm run test:guards:repo` | **157/157 段 ok、0 fail、EXIT=0**（`/tmp/guards8.log`） |
| 单测整包 | `apps/admin-api`（`DB_DATABASE=autoflow_test`，见 §9.3） | **934 suites / 13611 tests 通过**，2 skipped suites / 9 skipped，两次复现一致 |
| 收窄门 | `node scripts/check.mjs --files …` | 每次改动 **PASS**（typecheck + lint + 相邻测试） |
| CI | run [51350052198](https://github.com/LuluDeer/AutoCodeFlow/actions/runs/51350052198)（head `a48b90c9d`） | `admin-web-build`（i18n 动态键）与 `check-migrations`（ADR-026 守卫）**转绿**；仅剩 `admin-web-coverage-shard (3)` 红 |

### 10.1 最后三处红与改法

1. **i18n 动态键**（`admin-web-build`）：`CapabilitiesInstallsSection` 的 `t(SCOPE_LABEL_KEY[value])`、`CapabilitiesMarketTab` 的 `t(\`…\${state}\`)` 静态不可抽取 → 改为三/三条**字面量键**函数（`scopeLabel` / `installStateLabel`），语义不变。
2. **ADR-026 无条件状态写**（`check-migrations` 的 static guard 汇总项）：安装服务的「卸载」与「版本快照升级」原本是「读行 → 整行 save」。改为带前置状态的 `update`：卸载 `WHERE id AND uninstalledAt IS NULL`，升级 `WHERE id AND version=读到的版本 AND uninstalledAt IS NULL`；命中 0 行按 **ADR-026 决策 3 warn 让位**（卸载幂等返回、升级返回最新行），不抛 500。创建路径仍是 `create` 后的纯 INSERT，基线 `wholeRowSaves` 41→42 并在 `$comment` 写明理由（沿用 `signoffs.wholeRowSaves`）。
3. **审计资源筛选清单**（`admin-web-coverage-shard (3)`）：`audit-action-labels` 守卫拿「后端源码写入的 resource 集合」与 `resourceOptions` 选项求差，新模块写入 `capability-installation` 而清单没跟上（37 vs 36）→ 补进 `audit.group.configExecutor`。

### 10.2 新增坑位：跨端全局扫描型守卫不听 `--files` 的相邻关系

`audit-action-labels` 是**后端树 vs 前端清单**的跨端求差，与改动的后端 service 不构成「相邻」，所以 `make check --files apps/admin-api/…/capability-installation.service.ts` 全绿也照样会在 CI 红。**凡是新增「会写审计的 service」，必须显式跑 `apps/admin-web` 的 `src/__tests__/audit-*.test.ts`**，别只信 `--files` 的那几项。
