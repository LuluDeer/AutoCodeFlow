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
