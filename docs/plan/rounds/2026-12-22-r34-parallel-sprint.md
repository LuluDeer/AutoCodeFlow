# R34 并行冲刺 · 工作计划与进度台账

> 开始：2026-12-22 16:30（Asia/Shanghai）  
> 基线：`develop@dc0105638`（R33 已收口，工作区干净；未 push）  
> 用户目标：继续下一轮编排，agent 数量不限，**agent 编排深度上限为 8**（不是必须凑满 8 层）。用 MD 做工作计划与进度登记，先大量并行落地，最后集中攻坚回归与潜在 bug，不走逐功能 handoff。  
> 当前状态：**第一波并行（4 个 L2 域总指挥 + lead 集成）**

## 1. 编排规则

1. **L1 lead** 拥有计划、裁决、最终 diff、统一门禁、主题提交与交接；L2 及以下只写各自文件边界，不 commit/push。
2. **agent 深度上限 8**：L1 → L2 域总指挥 → L3 模块负责人 → L4/L5… 最多到 L8；能 2–4 层完成就不强行凑深度，总并发不超过 30，但不限制总 agent 数。
3. **MD 台账**：任务、状态、证据、裁决只记在本文件；不按功能写独立 handoff。结束时仅在 `docs/AGENT_HANDOFF.md` 顶部加 R34 总交接。
4. **先并行落地**：审计与实现同轮跑；发现跨切片契约冲突由 lead 裁决；最后集中全量回归/反证，不以单切片自述通过代替集成验收。
5. **验收分级**：静态 < 单测/内存替身 < 真进程/真 PG < 浏览器/真机；汇报必须注明最高级别。
6. **基线**：不回退 R33 改动；不提交 `artifacts/`；不 push；不通过放宽守卫基线来换绿。

## 2. 任务板（第一波）

| ID | 目标（用户可感知结果） | 写域 / 边界 | 验收口径 | 状态 | 证据 |
|---|---|---|---|---|---|
| P0 | R34 计划、进度、裁决与验收登记 | 本文件 + `rounds/README.md` + `AGENT_HANDOFF.md` 顶部 R34 段 | 任务可追溯、docs 守卫绿 | 已验收 | 本文件 |
| A1 | Tracing 父子链路：AsyncLocalStorage 串起父子，修注释/实现矛盾 | `apps/admin-api/src/common/tracing/**`、对应 spec；不改调用点 | 嵌套 span parent=外层、独立 span=null | 已验收 | R33 AUDIT-PLATFORM F3a |
| A2 | traceId 日志字段贯通（HTTP 请求上下文 → JSON logger） | `apps/admin-api/src/common/{tracing,middleware,filters}/**`、logger 相关、对应 spec；避开 alert/compose 写域 | 单测 JSON 含 traceId；错误有同一 trace | 已验收 | F4 |
| A3 | OTLP/Jaeger 外发或明确可落地的最小 exporter 方案 | `apps/admin-api/src/common/tracing/**`、`package.json`/lock（独立提交）、config；需与 A1/A2 互斥协商 | InMemory exporter 单测 + collector stub 真进程 | 已验收 | F3b（先可做 InMemory 层） |
| A4 | Python `autocodeflow-db` 会话时区对齐 Node 口径 | `packages/autocodeflow-db/**` + tests | `_connect_args` 含时区；真 PG 同值 | 已验收 | F6 |
| A5 | 多副本 `AUTOFLOW_METRICS_TARGET_DOWN` per-instance 检测 | `config/monitoring/**`、告警守卫/测试、`docs/observability/**` | promtool test 或守卫断言；保留全失联 critical | 已验收 | F7 |
| A6 | executor JSON 日志 + promtail JSON pipeline | `apps/executor-node/src/logger.ts`、`.env.example`、`docker-compose.yml` 日志段、`config/monitoring/promtail.yml` | compose config/单测；JSON 行可按 level/traceId 解析 | 已验收 | F8 |
| A7 | 同步 `HttpClient` 连接池复用与生命周期 | `packages/autoflow-sdk/autoflow_sdk/http.py` + tests/README | 同实例多次 get 只构造一次 client；close 幂等 | 已验收 | F10 |
| B1 | `searchSessions` 不再每次全库同步读 | `apps/executor-desktop/src/main/local-agent/{service,session-store,session-search}.ts` + selftest | 200 会话只读 ≤K 候选或索引；结果等价、事件循环让出 | 已验收 | R33 DESKTOP P2-7 |
| B2 | 自定义 slash 命令真正接入 composer，模板不误用 hint | `apps/executor-desktop/src/renderer/local-agent/**` composer/工作台、selftest | 假桥 listCommands → 面板出现 `/deploy`，选中注入真模板 | 已验收 | P2-10 |
| B3 | `unreadAt` 写入链（新增 assistant 输出/待审批/终态且未选中） | main service/session-store/app 事件、renderer rail；与 B1 文件重叠需协商（顺序或共享 helper） | 未选中新输出产生 unreadAt，选中即清；排序/徽标亮 | 已验收 | P2-11 |
| B4 | 工作区目录/文件列表重复解析与 string 旧契约 | `ipc.ts`、preload、`electron-api.d.ts`、workspace selftest | getSession 一次；string 输入要么兼容要么清晰 invalid，不先 walk 后抛 | 已验收 | P2-8 |
| B5 | rewind 信任根 TOCTOU 收口（入口闸与 service 二次读统一） | `ipc.ts`、`service.ts` 相关 rewind 路径、selftest | 边界内外两次核验一致，失败无写入 | 已验收 | R33 §5.4 残余 |
| C1 | AgentGrants 批量选择 + 批量治理（前端） | `apps/admin-web/src/pages/**` grants 页面、tests/locale | 全选/反选/逐项失败提示/不假乐观更新 | 已验收 | R33 ADMIN P2 #9 |
| C2 | AgentSessions 批量选择 + 批量治理（前端） | admin-web agent-sessions 页面、tests/locale | 批量状态/卡住操作有 selection + 确认 + 部分失败 | 已验收 | R33 ADMIN P2 #9 |
| C3 | 审批附言前端输入/校验/回显 | admin-web workbench 审批组件 + locale + tests；不要改 admin-api DTO | 500 上限、trim、空不写审计、E2E/组件断言 | 已验收 | R33 ADMIN P1 #3 后续 |
| C4 | `canToggleMarketplace` 死路由产品决策落纸/收口 | admin-web capabilities 相关文件 + 文档 | 不再存在“看起来会拦截实际不生效”的假 gate；与 R33 裁决一致 | 已验收 | R33 ADMIN P1 #4 |
| Q1 | 真实浏览器 Playwright + 真 Electron 批后回归 | 只读运行 / 只改必要 e2e 夹具 | 记录实跑命令与 pass/fail；不冒充静态 | 已验收 | R33 §5.4 |
| Q2 | `npm run test:guards:selftests` 重跑 / nginx-sse 环境取证 | 环境脚本或只读日志；不改产品代码 | 能跑则全绿；不能则记录具体就绪失败与复现条件 | 已验收 | R33 §5.4 |
| Q3 | 未覆盖领域只读审计（executor-node/py、acf-cli、mcp-server、registry-npm） | 只写 `artifacts/verification/r34/AUDIT-*.md` | 带行号/证据/优先级；不改源码 | 已验收 | R34 新审计 |
| V1 | Lead 集成验收：最终 diff、统一门禁、集中攻坚、主题提交 | 全仓（lead 独占收口） | 最高可跑级别证据 + 未覆盖边界 + 提交不含 artifacts | 已验收 | — |

### 2.1 新审计急修追加（R34 中段发现的 N1–N5）

| ID | 优先级 | 写域 | 结果 / 证据 |
|---|---|---|---|
| N1 next-n1-zip | P1 | `apps/executor-node/src/zip-safety.ts` + `zip-safety.spec.ts` | `safeExtractZip` 末级已存在 symlink 写穿实测 PWNED2；修后 lstat 拒绝任何末级 symlink、正常普通文件覆盖保留；zip-safety 83 passed（+真实复现改后绿），关联 97 / 91 passed |
| N2 next-n2-docker-git | P1 | 两个 executor Dockerfile、`docs/deployment.md` | 镜像实际 `docker build` 成功；容器内 git 2.54.1/2.47.3、npm/bash/bwrap/Python 可用；未跑完整 gitRepo 容器任务 |
| N3 next-n3-cli-redact | P2 | `packages/acf-cli/src/{client,config,ui,index,commands/login,redact}.ts` + tests | URL userinfo 打码、错误文本控制字符/换行清理；`--json` 保留机读 message 但 URL 凭据也打码；acf-cli 21 files / 553 passed |
| N4 next-n4-node-logs | P2 | `apps/executor-node/src/routes/logs.ts` + spec | dateDir/pinned/flat 候选全部 realpath 包含性检查，越出 logsBase → 404；logs 相关 47 passed |
| N5 next-n5-python-logs | P2 | `apps/executor-python/routers/logs.py` + `tests/test_logs.py` | `is_relative_to(base)` 封堵 `/tasks-evil` 前缀旁路；真实 tmp_path 软链测试 12 passed |

## 3. 进度登记（UTC+8）

| 时间 | 动作 | 下一步 / 证据 |
|---|---|---|
| 16:30 | 用户纠正：**编排深度上限为 8**，不是要凑 8 层任务层级。goal 已更新并 resume，新 tree 建立。 | 4 个 L2 域总指挥并行；深度上限 8、数量不限 |
| 16:36 | 4 个 L2 域总指挥派发；platform 5 owner（tracing/db-tz/alerts/logs/http）、desktop 3 L3（search/slash/ipc2）、admin 4 L3（grants/sessions/note/capability）、quality 3 L3（e2e/guards/audit）启动 | tree=`tree-3fdda905fcc63b1e` |
| 16:54 | quality-e2e 完成：真 Chromium 5 套 74 passed；真 Electron desktop-smoke 8 passed（e2e 夹具补 1 行 `--no-sandbox` 解决 macOS sandbox init 阻塞，已授权）；追加 Electron true-journey 1 + workbench-ux 21 passed，r4-cross-tab 2 failed（R33 IA 改版后的过期夹具） | 证据 `artifacts/verification/r34/E2E-REPORT.md`；最高浏览器/真机（API route-mock） |
| 17:05 | quality 新审计 N1/N2 已证：N1 executor-node `safeExtractZip` 末级已存在 symlink 写穿（lead 复现 PWNED2），N2 两 executor Dockerfile 缺 git；另派 r34-nextfix 修 P1 | 新任务 next-n1-zip / next-n2-docker-git；审查报告 `AUDIT-NEXT.md` 进行中 |
| 17:15 | desktop 追加 r34-unread / r34-rewind 并提醒共享文件串行；platform 部分 owner 已 inactive 待 L2 汇总；admin capability 死 gate 删除方案已裁决 | 等 L2 回报后集中门禁 |
| 17:30 | platform 7 项全部完成自测：tracing/OTLP collector、DB TZ 真 PG、alerts promtool、logs promtail→Loki、HttpClient；admin 4 切片 + finisher 独立复核通过（grant/sessions 批量、审批附言、capability 死 gate 清理） | `platform-summary.md`、`admin-finisher-r34.md` |
| 17:50 | desktop 5 项全部完成（searchSessions 预热后 readSessionFile=0、slash 真模板、unreadAt 写链、ipc2 单次解析、rewind TOCTOU）；r34-nextfix 完成 N1/N2（Docker 实测）；r34-nextfix2 完成 N3–N5 | desktop 域 26 文件；单测/进程内集成 |
| 18:03 | Lead 全量收口：`make check` 21/21；admin-api 872/12965、admin-web 638/5411、executor-node 99 套 2542、executor-python 2877、db 112、sdk 199、acf-cli 553、desktop main/renderer exit0 | 首轮 guard chain 154/157，3 项待修 |
| 18:08 | 集中修 guard：user-facing-language 的 TS 泛型误报（sessionBatch 类型别名）、OTel 报错中文化、desktop-bundle source-digest 回填、script-main-guard 新 selftest 豁免；三项定向复跑绿；make check 21/21 再绿 | 等最终 guard chain 复跑 |
| 18:17 | 最终 `npm run test:guards:repo` **157/157 段 / 20 批 / 452.0s exit0**；admin-api 最终复跑 872/12965；docs + handoff 收口 | 主题提交（未 push） |


## 4. 裁决记录

- 2026-12-22：**agent 编排深度上限 = 8**；不要求每个分支凑满 8 层。L1 lead 直属 4 个 L2 域总指挥；L2 可自行按需委派 L3–L8，禁止超过 L8，总并发 ≤30，不限制总 agent 数。
- 2026-12-22：Tracing 先做**不改调用点**的进程内父子 + traceId 日志（低风险）；OTLP exporter 若要新增依赖/lock，则单独主题提交并做 InMemory exporter 单测 + collector stub，不让依赖变更污染其它切片。
- 2026-12-22：告警调整保留原有全局 `absent()` critical，再补 per-instance 规则，避免滚动升级误报；不改抓取拓扑。
- 2026-12-22：本轮不改 admin-api DTO/迁移；批量治理先做前端（不新增后端端点），必须诚实展示部分失败，不支持批量时明确范围。
- 2026-12-22：searchSessions 与 unreadAt 同触 `service.ts`/`session-store.ts`，L2 域总指挥须按文件名/时间串行或共享 helper，不能并写同一段；不牺牲功能换性能。
- 2026-12-22：`canToggleMarketplace` 不变成通用启停 gate；要么删未用假 gate，要么明确只用于 marketplace 且确保真实调用。R33 的“不加后端资格字段”裁决继续有效。
- 2026-12-22：C4 按「删未用假 gate」落地：删除 `canToggleMarketplace` / `CapabilityService.toggleMarketplace` 及死测；保留 PATCH `:id {enabled}` 语义与 R33 UX；历史 auditMeta/locale 映射保留用于旧审计行展示。
- 2026-12-22：F3b 仅 `apps/admin-api` 新增 3 个 OTel 包（sdk-trace/exporter-trace-otlp-http/resources），仅 `OTEL_ENABLED=true` 且配 endpoint 时懒加载；`OTEL_ENABLED=false` 零行为变化；独立 OTLP collector stub 子进程单测。
- 2026-12-22：F6 Python 时区默认对齐 Node 口径（TZ → /etc/localtime → /etc/timezone），无线索时不注入；显式 `session_timezone=""` opt-out；错误 IANA 由 PG 报错。
- 2026-12-22：F7 保留原 `absent()` 全局 critical，外加 `AUTOFLOW_METRICS_INSTANCE_DOWN` per-instance（for 5m）；不改抓取拓扑。F8 promtail 只给 `level` 打 label，traceId 不作 label（避免高基数），用 `| json | traceId=` 过滤。
- 2026-12-22：quality e2e 的 `--no-sandbox` 只允许在 e2e 夹具（macOS Electron 本机已复现 sandbox init 失败）；r4-cross-tab 过期断言改为当前工作台的 pending-approval bell（2 例），旧的 Sidebar 跨 tab 徽标语义当前 UI 已无出口并记入下轮（清理/重设计 workbenchBadge）。
- 2026-12-22：新审计 N1–N5 由 r34-nextfix / r34-nextfix2 直接修：N1 末级 symlink fail-closed、N2 Dockerfile 补 git（Docker 实测）、N3 CLI redact、N4/N5 logs realpath/`is_relative_to`。N1/N4 的检查→使用窗口 TOCTOU 及 N3 `--json` params 深打码作为残余项记录，不冒充已消。

## 5. 集成验收记录

### 5.1 提交与变更面

- R34 改动在 `develop@dc0105638` 之上按主题提交（未 push）；共享工作区 120 个状态项（含新增文件），不提交 `artifacts/`。本计划/现象证据在本轮结束时与代码同批提交。
- 覆盖：admin-api tracing/OTel + capability 死 gate 清理；admin-web 批量治理、审批附言、i18n；desktop search/unread/rewind/IPC/slash；executor-node logger/logs/zip；executor-python logs；autocodeflow-db 时区；autoflow-sdk HttpClient；acf-cli redact；monitoring/compose/promtail；e2e 夹具与 nginx selftest 平台分支。
- 依赖仅 `apps/admin-api/package.json` + `package-lock.json` 新增 3 个 OTel 包（lock +145/-0，新 9 包/0 升级）；根 package 未动。

### 5.2 最终门禁（最终工作区）

| 命令 / 范围 | 结果（exit 0） |
|---|---|
| `make check` | **21/21 PASS**（最终代码；含 codegraph sync、全受影响包 typecheck、lint、相邻测试、renderer selftests） |
| `npm run test:guards:repo` | **157/157 段 / 20 批**，452.0s（修 3 项后最终复跑） |
| admin-api 全量 jest（`--maxWorkers=2`） | **872 passed suites / 27 skipped**；12965 tests passed / 216 skipped；111.2s |
| admin-web 全量 vitest（`--maxWorkers=4`） | **638 files passed；5411 passed / 1 skipped**；239.5s（最终类型别名校验后 targeted session-batch 21 passed + `make check` 21/21） |
| executor-node 全量 jest | 99 suites passed / 2 skipped；2542 tests passed / 14 skipped；72.4s |
| executor-python 全量 pytest | exit 0；coverage **89.70%** ≥ 86%（2877 collected，1 skipped） |
| packages/autocodeflow-db pytest | 112 passed；`platform-db-tz` 真 PG 16 场景通过（current_setting / TZ / opt-out） |
| packages/autoflow-sdk pytest | 199 passed |
| packages/acf-cli vitest | 21 files / 553 passed（含 9 条 redact） |
| executor-desktop | `test:main` 109 selftest exit 0；`test:renderer` exit 0（含 unread-write 6 组、use-command-catalog 10 组等） |
| 其它真实环境证据 | OTLP collector 独立子进程收到 POST /v1/traces；promtool 2.53 54 rules / 8 multi-target 场景；真 promtail 3.0.0→Loki 3.0.0 JSON label 冒烟；两个 Dockerfile 实际 docker build + `git --version`；真 Chrome/Electron `106 passed / 0 failed`（route-mock API，见 E2E-REPORT/QUALITY-SUMMARY） |
| 静态守卫 | docs、i18n（zh/en 6792 键；desktop 36 表 1461 键）、api-i18n、web type/field drift、enum drift、api-reference、audit-doc、atlas-counts（47 selftest）、source-text-contracts、desktop-selftests-wired、size-caps 0 error、mutation-residue、constant-time、pg timezone、env-drift、compose-service-env、test:alerts、docs observability 均绿 |

### 5.3 集中攻坚（集成后暴露并修掉）

1. `check:user-facing-language`：新增 2 处英语误报（OTel 报错、admin-web `sessionBatch.ts` 的 TS 泛型假 JSX）→ 报错改中文；count/planBatch 签名使用 `SessionIdSet`/`SessionIdIterable` 别名后守卫通过（不放松基线）。
2. `check:desktop-bundle-drift`：executor-node 源摘要因 logger/routes 改动漂移 → `npm run digest:regen` 回填 `executor-node-bundle.sha256`（source-digest c5e4b564e2b2…）；字节哈希按说明留 CI。
3. `check:script-main-guard`：新增 `scripts/platform-logs-config.selftest.mjs` 未登记 → `script-main-guard-exempt.json` 补理由；守卫 269 脚本通过。
4. `check:atlas-counts`：新增 config selftest 导致 46→47 自述过期 → 更新 `docs/atlas/07-testing/contract-and-selftest.md` 的计数/算式/清单。
5. `check:size-caps`：tracing 改动曾使 `main.ts` 函数体 439>437 → 抽 `resolveLogLevels()` 回基线，未动 baseline；最终 0 error（4656 文件）。
6. `r4-cross-tab` 旧断言 → 按 R33 当前 IA 改 pending-approval bell 2 例（+21/-60），真实 Electron 最终 106 passed；旧 sidebar 跨 tab 语义已死并记下轮。
7. 新审计 N1–N5 全部修复、验证与边界登记（见 §2.1/§6）；Docker 实测、CLI 复现、Node/Python logs 回归。
8. L2 中途 PI_AI_ERROR：admin 域由原 L2 恢复 + r34-admin-finisher 独立复核接管（最终零代码改动）；desktop slash/ipc2 中断后由 L2 补验证。

### 5.4 验收级别与边界

- 最高：**真实浏览器 + 真 Electron**（106 passed，admin-web 当前源码构建 + route-mock API；desktop-smoke 真 Electron 45.8.2）、**真 PG**（db-tz 16 场景）、**真 promtail/Loki、promtool、跨进程 OTLP collector**、**真实 Docker build/run**。无真后端全栈浏览器（autoflow_ux_e2e DB 不存在、admin-api 未起）、未跑其余 80+ admin-web e2e / 20+ desktop spec。 <!-- metric-docs:ignore-unknown R34 当轮 e2e 数据库名，非指标 -->
- `npm run test:guards:selftests` **未全绿**：30 段 = 27 exit0 / 3 exit1；nginx-sse 标准 500 并发受 macOS kern.ipc.somaxconn=128 限制（补丁修了 host 网络段后 100 并发过、500 溢出；`NGINX_SSE_CONNS=0` 诊断 20 过，不是标准 green）；deploy-script（BSD sed / Bash3.2 mapfile）、chaos-drill（Bash3.2 `${raw,,}`）为 macOS 工具链兼容，未修。这些不冒充已绿。
- 残余 TOCTOU：N1 `lstat→writeFileSync`、N4 `realpath→createReadStream`、rewind service 二次读与闸之间仍属最佳努力；F3b 异常退出可能丢 Batch；F6 无时区线索时不注入；F7 DNS SD 移除 target 不告警（全局 absent 兜底）；F8 非 JSON 行 level 不可靠；F10 close 不能与在飞请求并发。
- `--no-sandbox` 仅 e2e 夹具适配 macOS；workbenchBadge/useWorkbenchAttention 在 R33 IA 后可能无 UI 出口（下轮清理）；审批附言 note 的 admin-api 真审计落库已由 R33 测，R34 仅前端/单测；批量治理为前端 best-effort，无原子性/无新后端端点。
- 未 commit/push 的发布前置：真实全栈 e2e、Linux runner 重跑 nginx-sse、同 UID TOCTOU/沙箱深化、批量后端端点与权限审计。

## 6. 下轮候选（R34 新发现 + R33 余项）

- **安全**：N1/N4 TOCTOU（O_NOFOLLOW/openat）、N3 `--json` params 值级深打码、desktop runtime downloader redirect/SSRF 复审、e2e `--no-sandbox` 收进公共 helper 并说明长期策略。
- **观测/可靠**：OTLP headers/TLS/压缩与采样策略；F7 DNS SD 移除 target 的告警；F8 非 JSON 行；Linux runner 重跑 30 段 guard selftests + nginx-sse；deploy-script/chaos-drill macOS 兼容修；approval note 无障碍/键盘细节。
- **Desktop**：清理 R33 IA 后死亡的 workbenchBadge/useWorkbenchAttention 接线或重设计跨 tab 提醒；真实 IPC preload 往返；slash 真设置页→工作台路径；unread 未选/回 tab 真机；e2e 其余 20+ spec 与 --no-sandbox 长期方案；runtime downloader 安全审视。
- **Admin/平台**：批量治理若需原子/大数据量另立后端端点（idempotency/partial-failure 契约）；审批附言 UI 真实 admin-api/audit_logs 实测；F6 unknown IANA/无线索行为定型；F10 生命周期与真实连接复用；coverage-floor 可上调基线。
- **新审计**：executor-node 其他 route（deploy/scheduler/pull）、executor-python auth/commands/interpreters、mcp-server 63 工具全参、acf-cli 16 命令全量——N1–N5 只挖了未覆盖面的第一层。
