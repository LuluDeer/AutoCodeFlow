# R35 并行冲刺 · 工作计划与进度台账

> 开始：2026-12-22 18:25（Asia/Shanghai）  
> 基线：`develop@ffad0b15f`（R34 已收口，工作区干净；未 push）  
> 用户目标（延续）：用 MD 做工作计划与进度登记，agent 数量不限，**agent 编排深度上限为 8**（不是必须凑满 8 层）；先并行大量落地，最后集中攻坚回归与潜在 bug，不逐功能 handoff。  
> 当前状态：**第一波并行（4 个 L2 域总指挥 + lead 集成）**

## 1. 编排规则

1. **L1 lead** 拥有 MD 台账、跨域裁决、最终 diff / 统一门禁 / 主题提交与总交接；L2 及以下只写各自互斥写域，不 commit / push / reset / checkout / stash。
2. **agent 深度上限 8**：从 L1 算起最多到 L8；不要求每支凑满，按需委派。全局并发 ≤30，总 agent 数量不限。
3. **先并行落地**：4 个 L2 域总指挥（security / platform / desktop / quality）同时推进；域内按写域并行。发现跨切片契约冲突由 lead 裁决。
4. **验收分级**：静态 < 单测/内存替身 < 真进程/真 PG < 真浏览器/真机；汇报必须注明最高级别，不用低级别冒充高级别。
5. **只改写域**：不回退 R34；不提交 `artifacts/`；不 push；不放宽既有守卫基线换绿；每个切片交付文件、行为、命令、exit、边界。

## 2. 任务板

| ID | 目标（用户可感知结果） | 写域 / 边界 | 验收口径 | 状态 | 证据 |
|---|---|---|---|---|---|
| P0 | R35 MD 计划、进度、裁决、验收 | 本文件 + `rounds/README.md` + `AGENT_HANDOFF.md` 顶部 R35 段 | 可追溯、docs 守卫绿 | 已验收 | 本文件 |
| S1 | N1 残余：zip 写盘 `lstat→write` 窗口收口 | `apps/executor-node/src/zip-safety.ts` + `zip-safety.spec.ts` | `O_NOFOLLOW` 或等价的原子打开：末级 symlink 始终拒绝、普通文件覆盖保留、无平台回归 | 已验收 | R34 §6 / N1 |
| S2 | N4 残余：logs `realpath→open` 窗口收口 | `apps/executor-node/src/routes/logs.ts` + `logs.spec.ts` | 用 fd/`O_NOFOLLOW` 等原子校验后再读，越界/符号链接 404；正常日志与 206 语义保持 | 已验收 | R34 §6 / N4 |
| S3 | N3 残余：acf-cli `--json` 参数/嵌套值深度脱敏 | `packages/acf-cli/src/**` + tests | 任何嵌套 params/query/headers 中 URL userinfo/已知凭据形态不再回显；人读/JSON 同口径、截断与测试 | 已验收 | R34 §6 / N3 |
| S4 | Python logs 读取防替换窗口（可选，与 S2 对齐） | `apps/executor-python/routers/logs.py` + `tests/test_logs.py` | 打开后用 fd/fstat 校验或在平台支持时 `O_NOFOLLOW`；Windows 兼容；越界 400/404 | 已验收 | R34 §5.4 |
| P1 | OTLP exporter 生产化：headers/压缩/采样与关闭 flush | `apps/admin-api/src/common/tracing/**`、`configuration.ts`/env docs、`package*.json` 仅必要时；对应 spec | 认证 headers、gzip/none、采样策略可配置且有测试；错误/日志绝不打印 header 值；既有默认零变化 | 已验收 | R34 §6 |
| D1 | R33 IA 改版后的跨 tab 未读/失败提醒：重新接入或清理死链 | `apps/executor-desktop/src/renderer/**` attention/header/sidebar、相关 selftest | 用户能在当前 IA 看到待处理提醒并点击直达；或证明旧链已无消费者后安全清理；不回归 R34 unread/bell | 已验收 | R34 §6 / quality 结论 |
| D2 | runtime downloader 重定向 / SSRF / 完整性复审与最小加固 | `apps/executor-desktop/src/main/runtime-downloader.ts` + selftest、必要时共享安全 helper | 禁止 file/data 及私网/loopback/metadata 重定向（或同源策略），限跳数；校验 sha256/size 仍先于落盘；真实 stub 单测 | 已验收 | R34 §6 / R33 A2 留项 |
| Q1 | 真 admin-api + PG 的 `ux:real` 回归尝试 | 仅运行环境/测试夹具；不改产品代码，需保持仓库/DB/端口整洁 | 建临时库+迁库+起 API+真浏览器；成功记 pass，不可则记精确 blocker | 已验收 | R34 §5.4 |
| Q2 | macOS 下 guard selftests 兼容：deploy-script / chaos-drill | `scripts/deploy-script.selftest.sh?` / `scripts/chaos-drill.selftest.sh?`（先定位） | 不降 Linux/真实断言：BSD sed 与 Bash 3.2 兼容；定向 selftest 通过 | 已验收 | R34 GUARDS-SELFTESTS |
| Q3 | 深层只读新审计：executor-node deploy/scheduler/pull、executor-python auth/commands/interpreters、mcp-server、registry-npm、acf-cli 余面 | 只写 `artifacts/verification/r35/AUDIT-DEEP.md` | 带行号/复现/级别/优先级/最小切片的 P1/P2；不改源码 | 已验收 | R34 §6 |
| Q4 | coverage-floor 可上调项复核与小步收紧 | `scripts/coverage-floor*` / baseline/docs（先定位） | 只上调真实有新证据的基线，不破坏 CI；复跑该守卫 | 已验收 | R34 §6 |
| V1 | Lead 集成验收：最终 diff、统一门禁、集中回归、主题提交 | 全仓（lead 独占收口） | 最高可跑级别证据 + 边界 + 主题提交不含 artifacts | 已验收 | — |

### 2.1 R35 深审计追加：Q1–Q5（全部 P2）

| ID | 问题 | 修复 |
|---|---|---|
| Q1 next-q1-mcp-sentinel | mcp-server 的 `[redacted]` 哨兵只守 7 个写入口，5 个漏网会把字面量写进 params/env/manifest | `create_task_from_template.overrides`（GET 前 + 合并 body 后再判）、`create_application` args、deploy_application/deploy_app env/body、retry_execution body 全部 `rejectRedactionSentinel`；`******` 仍合法；5 入口拒绝 + 5 正常 payload 测试 |
| Q2 next-q2-tool-search-tags | `tool_search` access 用 `readOnlyHint===false`，31 个写工具全标 read；domain 是动词前缀 | access 改 `tierOf(name)==='readonly' ? 'read' : 'write'`；domain=tier，tags=[access,tier]；63 工具 31 write / 32 read 的计数用例 |
| Q3 next-q3-download-symlink | executor-node `download.ts` 的 `createWriteStream(dest)` 跟随预置末级 symlink 写穿 | POSIX `O_NOFOLLOW` 打开 fd 再建流，打开失败在任何 HTTP 前；Windows 用无 O_TRUNC 的 lstat+fstat 快照 fallback；真实 symlink 拒绝/普通覆盖/新建测试 |
| Q4 next-q4-deploy-symlink | `/api/deploy` 的 releases/tmp/extractDir 无 realpath containment，目录 symlink 可整体写穿 | `realpathForContainment`/`isRealPathInside`/`assertDeployWritePathsContained` 在停进程/mkdir/rename 等多处检查，悬空链接 fail-closed；真实路由 + 真实 FS 用例（releases/tmp/extract/version symlink 均 failed，正常首部署仍 running） |
| Q5 next-q5-python-command-id | Python `parse_control_command` 的 commandId 只判非空 str，Node/admin 用严格形状，畸形 id 被执行但回执 400 | 改用既有 `_COMMAND_ID_RE.fullmatch`（与 reject 路径同口径，不收紧为 UUID）；8 个畸形丢弃 + 3 个合法形状 test_commands 74 passed |

## 3. 进度登记（UTC+8）

| 时间 | 动作 | 下一步 / 证据 |
|---|---|---|
| 18:23 | R35 启动：基线 `ffad0b15f` 干净；新 tree `tree-585d3510c6081a54`；计划落盘并挂 README | 4 个 L2 域总指挥待派发 |
| 18:30 | 4 个 L2 派发：security 3 L3（zip/logs/cli，Python 可做则做）、platform OTLP 二阶段、desktop（attention badge + runtime downloader）、quality（真后端 e2e / macOS guards / deep audit / coverage floor） | 全局并发≤30 |
| 18:47 | 真全栈 ux:real PASS：临时库 autoflow_ux_e2e_r35 + 203 migrations + 真 admin-api dist + 隔离 Redis DB13 + 真 Chromium，exit0 / 1 passed / 11.65s；额外 9 路径深探 0 console error、0 非 2xx（除无种子任务 400），已清库/清进程 | `REAL-BACKEND-E2E.md` <!-- metric-docs:ignore-unknown 临时 e2e 数据库名，非指标 --> |
| 18:56 | macOS guard 兼容：deploy.sh/chaos-drill BSD sed + Bash3.2 修复，`test:deploy-script` 92/0、chaos 33 例、rollback 37/0；不降断言 | `MACOS-GUARDS.md` |
| 19:00 | 深审计 5 条 P2（Q1–Q5）落盘；安全 4 切片、桌面 2 切片均完成；coverage:api 92.85 < 92.89、executor-node floor 先升 92.0 后 91.99 的边缘问题转入补测 | 派 two nextfix owner |
| 19:20 | OTLP options 完成：headers 脱敏、gzip/none、timeout、shutdown 有界；admin-api 补测后 coverage:api **92.91%** ≥ floor 92.89；env-drift 251 键绿 | `platform-otlp-options/REPORT.md` |
| 19:35 | Q1/Q2/Q5 与 Q3/Q4 修复完成；coverage:node 91.99→**92.11%**（新增 10 行有意义测试覆盖，未下调 floor）；bundle digest 回填 2ad467b8… | `AUDIT-DEEP.md` 深审计结果已修 |
| 19:45 | 最终 `make check` 21/21、coverage-floor exit0、executor-python 全量 exit0、mcp-server 509、acf-cli 563、desktop main/renderer exit0；准备最终 guard chain + 主题提交 | — |

## 4. 裁决记录

- 2026-12-22：R35 继续沿用“深度上限 8、不凑层、并发≤30、总 agent 不限”；第一波 4 个 L2 域直接向 lead 汇报。
- 2026-12-22：R35 主攻安全残余（N1/N3/N4 TOCTOU/脱敏）与可验证的平台/桌面/质量项；不以“加功能”为由放松安全断言，也不以“TOCTOU 难测”为由跳过回归。
- 2026-12-22：OTLP 新配置只加在现有懒加载路径，默认保持 R34 行为；认证 header 属于秘密，任何错误/测试输出都必须打码。
- 2026-12-22：runtime downloader 若改重定向策略，必须保留合法 CDN 跳转可用性（按 URL 协议/私网/跳数做条件验证，不能简单一刀 `redirect:error` 导致生产下载全挂；要测）。
- 2026-12-22：macOS guard 兼容只能处理 BSD/GNU 与 Bash 版本差异，不能降低并发/断言阈值来换绿；若 `somaxconn` 属内核硬限，保持标准红并记录环境边界。
- 2026-12-22：覆盖率棘轮只升不降：admin-api 92.85→补测 92.91（floor 92.89）；executor-node floor 升 92.0 后实测 91.99→补测 92.11。所有 floor 改动保留真实证据；未获评审不动 floor 下调。
- 2026-12-22：D1 最小方案=把 attention badge 重新挂到当前 IA 的 ModeSwitch「工作台」入口（展开+折叠），保留点击直达+markSeen；不新增第二个铃铛，删除旧 Sidebar 死分支与 ShellChromeValue.workbenchBadge 无消费者字段。
- 2026-12-22：D2 redirect 策略：manual 逐跳、最多 5 跳、仅 http(s)、拒内嵌凭据；同源放行（保 127.0.0.1 测试/自托管同源），跨域默认必须公网并做 DNS all 检查；显式 `redirectPolicy` 才放宽。初始 URL SSRF、DNS rebinding、同源私网、https→http 降级仍是已记录残余。
- 2026-12-22：R35 deep audit Q1–Q5 全部 P2，同轮派 `r35-nextfix-mcp` / `r35-nextfix-exec` 修完；Q2 domain 用 `TOOL_TIERS` 的 tier（readonly/mutating/destructive），不再造易漂移的资源词表，`task` 资源标签仍不在本轮。

## 5. 集成验收记录

### 5.1 提交与变更面

- 基线 `develop@ffad0b15f`；R35 改动按主题提交到 `develop`（未 push），包含 54 个 tracked 修改 + 7 个新增文件（`otel-tracing.options.ts`、其 spec、config spec、attention badge selftest / attention-tab-selector、logs.safe-open.spec、R35 计划）。不提交 `artifacts/`；无新增依赖（沿用 R34 OTel 包）、无根 lock 变更。
- 覆盖：安全 TOCTOU/N3 深脱敏（executor-node zip/logs、executor-python logs、acf-cli）、OTLP exporter 配置化/关闭超时、desktop attention badge + runtime downloader redirect 安全、真后端 e2e、macOS guard 兼容、coverage 收紧、deep audit Q1–Q5 急修。

### 5.2 最终门禁（最终工作区）

| 命令 / 范围 | 结果 |
|---|---|
| `make check` | **21/21 PASS**（最终代码；两次复跑均绿） |
| `npm run coverage:api` | exit 0；admin-api lines **92.91%** ≥ floor 92.89%（153s，platform 真跑；health-baseline admin-api step 更新） |
| `npm run coverage:node` | exit 0；100 suites PASS / 2 skipped；2573 passed / 14 skipped；lines **92.11%** ≥ floor 92.0（+10 行有意义补测，floor 未下调） |
| `npm run check:coverage-floor` | exit 0（33/33 selftest；4 端比较过） |
| executor-python 全量 pytest | exit 0；coverage 89.70% ≥86% |
| mcp-server vitest | 19 files / **509 passed** |
| acf-cli vitest | 21 files / **563 passed** |
| executor-desktop | `test:main` exit 0；`test:renderer` exit 0（attention badge 12 条、runtime downloader 37 条） |
| 安全/定点 | zip-safety 89、node logs 62、python logs 40、redaction 19、download/deploy 51+6 skipped、Q1–Q5 mcp-server 69 等；`test:deploy-script` 92/0、chaos 33、deploy-rollback 37/0 |
| 真全栈 e2e | **真 Chromium + 真 admin-api dist + 真 PG 临时库 + 隔离 Redis DB13**：`test:e2e:ux:real` exit0 / 1 passed / 11.65s（203 migrations/96 表）；额外 9 路径深探 280 响应：200×198/201×3/304×79、0 console error、0 非 2xx（无种子任务 400 已注明）；清理临时库/端口/Redis |
| 真 Electron | attention badge 真机 5 步 PASS（展开 1→折叠 1→点击直达 waiting_approval→切回消失）+ 2 张截图（45.8.2，`build:renderer`） |
| 其它真环境 | 真 OTLP/HTTP loopback collector headers/gzip/时间戳断言；真 `test:deploy-script`/chaos 进程；`coverage:node` 真 json-summary；仓库静态守卫探测全过（docs/atlas/user-facing/bundle-drift/script-main/desktop-wired/source-contracts/env-drift/size-caps/mutation/constant-time/timezone） |
| 最终 `npm run test:guards:repo` | **157/157 段 / 20 批 / 424.6s exit0**（首跑 155/157：metric-docs 误把 e2e 库名当指标 + infra-doc-counts deploy.sh 行数 2280→2290；修文档后重跑全绿） |

### 5.3 集中攻坚（本轮暴露并修掉）

1. **admin-api 覆盖率跌破**：quality 真跑 92.85% < floor 92.89（疑 R34 tracing/OTel 新文件）→ 转 platform，补有意义单测后 92.91% >= 92.89；未下调 floor。
2. **executor-node 覆盖率边缘**：floor 从 88.83 升 92.0 后真跑 92.18→S1/S2 后 92.07→Q3/Q4 后 **91.99 < 92.0** → nextfix-exec 只补 10 行真实断言测试（悬空 releases symlink + Windows fallback），92.11，floor 不动。
3. **desktop-bundle-drift**：R35 改 executor-node 源 → source digest c5e4→2ad467b88651；`npm run digest:regen` 回填，未动字节哈希。
4. **真后端 e2e 首跑**：本地 admin-api `.env` 的 JWT_EXPIRES_IN=7d 触发 ≤24h 校验；仅 env 覆盖 15m，不改文件，复跑绿（非产品 bug）。
5. **macOS guard 兼容**：deploy.sh mapfile→while read、BSD sed 降级、chaos-drill Bash 3.2; 都是真进程 selftest 绿，不降低断言/并发。nginx-sse 的 somaxconn 仍是环境硬限。
6. **Q1–Q5**：mcp 哨兵 5 漏网 + tool_search 标签 + download/deploy symlink 写穿 + Python commandId 形状全部修；测试/全量 mcp 509、exec-python 全量绿。
7. **D1/R34 IA 死角标**：重新挂到 ModeSwitch 工作台入口并删旧死分支/字段；真 Electron 5 步验证，不新增第二铃铛。
8. **最终 guard chain 首跑 155/157**：`check:metric-docs` 将 `autoflow_ux_e2e*` 临时库名误判为未注册指标（R35/R34 计划+handoff 4 行加带理由的行内豁免）；`check:infra-doc-counts` 因 deploy.sh +10 行需把 atlas 2280→2290。两处修正后单独复跑绿，再全量重跑 **157/157 段 / 20 批 / 424.6s exit0**。 <!-- metric-docs:ignore-unknown 临时 e2e 数据库名，非指标 -->

### 5.4 验收级别与边界

- 最高：**真 Chromium + 真 admin-api dist + 真 PG 临时库 + 隔离 Redis 的全栈 ux:real**（1 条权威 spec；auth spec 断言浅，额外 9 路径深探才是真实内容证据）；真 Electron 45.8.2 attention badge 5 步；真 OTLP HTTP loopback collector；真 coverage JSON；真 macOS selftest。
- **未全绿/未做**：未重跑整个 `npm run test:guards:selftests`（R34 30 段为 27/30；本轮修了 deploy/chaos 两项定向，nginx-sse 标准 500 并发仍受 macOS somaxconn=128 硬限，未改阈值，仍不是标准绿）；未跑完整 admin-web/desktop 老 e2e；未真 Windows。
- **安全残余**：父目录 realpath→open 竞态仍在（O_NOFOLLOW 只护末级，要 openat/dirfd）；Windows O_NOFOLLOW fallback 为 lstat+fstat best-effort（未真 Windows）；hardlink 不拦；logs 索引缓存按路径 key；CLI 敏感键词干匹配可能多剥/漏剥，非敏感键裸 Bearer/JWT 不脱敏；runtime downloader 初始 URL SSRF、DNS rebinding/lookup→fetch TOCTOU、同源私网不查、https→http 降级未禁、默认拦自托管跨域私网跳转需显式 policy；download 父目录 symlink 不在 downloadFile 层拦，deploy containment 检查→写入仍有 TOCTOU，多次检查仅缩小窗口。
- 其它边界：OTLP 仅 HTTP（无 gRPC/TLS 独立配置）；shutdown 超时后底层请求可能继续至 exporter timeout；SIGKILL 丢未 flush span；Q2 domain 用 tier 而非资源词表，`task` 标签仍无；coverage floor 余量小（node 0.11pt）；真全栈权威 e2e 断言浅（9 路径深探为真证据，非全部页面）；executor-node 100 suites/2 skipped（14 tests skipped）。

## 6. 下轮候选

- **安全深化**：父目录 `openat`/dirfd 原子路径（Node/Python）；Windows 无 O_NOFOLLOW 的安全替补；hardlink / 初始 URL SSRF / DNS pinning（runtime downloader）与同源私网政策；CLI 值级凭据识别。
- **测试/回归**：全栈权威 `ux:real` 扩展断言（当前 1 passed 浅）、更多 admin-web/desktop e2e（含 R35 新功能）；真 Windows/Linux runner 全量 `test:guards:selftests`（nginx somaxconn 平台分支或容器内跑 500）；coverage 可上调 8 处继续收紧（需实跑）。
- **可观测性/平台**：OTLP TLS auth、gRPC、SIGKILL 前 flush 不可能但可加队列容量/重试可观察；F7 DNS SD removed target、F8 非 JSON 行；`docs/health-baseline.md` 与 JSON 同步（HEAD 既有生成物不一致）。
- **管理端**：批量治理原子/大数据量后端端点（idempotency/partial-failure/权限）；审批附言真 audit_logs 实测、无障碍细节；R35 真审计 Q4 的部署目录 TOCTOU 与路径边界。
- **新审计深水**：executor-node execute.ts 主体、mcp-server 63 工具全参、acf-cli 其余命令、registry-npm live；本轮 deep audit 未覆盖边界见 `artifacts/verification/r35/AUDIT-DEEP.md` §未覆盖。
