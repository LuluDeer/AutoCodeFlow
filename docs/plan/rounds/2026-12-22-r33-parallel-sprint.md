# R33 并行开发冲刺 · 工作计划与进度台账

> 开始：2026-12-22 13:55（Asia/Shanghai）  
> 基线：`develop@d10b61054`（工作区干净；R32 已提交，未 push）  
> 用户目标：不按「审查 → 开发 → 测试 → 验收」逐功能串行、不写交接；用本 MD 做作战计划与进度登记，多 agent 并行把能推进的功能与修复尽快落地，最后集中攻坚回归和潜在 bug。  
> 当前状态：**第一波并行中**（3 路只读审计 + 10 条互斥写域实现/修复切片）

## 1. 节奏与规则

1. **并行优先**：互不冲突的切片同时开工；审计与实现同轮启动，不等审计收口再开发。
2. **写域互斥**：每个 worker 只改自己任务书写明的文件；跨切片契约由 lead 裁决，禁止顺手改他人文件。
3. **不写交接**：worker 直接在结果里报「改了什么、怎么验证、边界是什么」；进度统一登记在本文件，不再为每个功能单独写交接。
4. **验收分级**：静态 / 单测内存替身 / 真进程集成 / 浏览器真机，结论不得越级。
5. **收口顺序**：先让各切片独立落地并自测 → lead 审阅合并后的最终 diff → 跑统一门禁 → 集中修回归与高置信 bug → 主题提交。
6. **基线原则**：不重置/回退他人改动；不提交 `artifacts/`（本机证据目录）；不 push。

## 2. 任务板（第一波）

状态图例：`待启动` / `进行中` / `已落地待集成` / `已验收` / `阻塞` / `退回`

| ID | 目标（用户可感知结果） | 写域 / 边界 | 验收口径 | 状态 | 证据 |
|---|---|---|---|---|---|
| P0 | 用 MD 维护计划、进度、决策与验收 | 本文件 + `docs/AGENT_HANDOFF.md` 顶部 R33 段 | 任务/进度/证据可追溯 | 进行中 | 本文件 |
| A1 | 只读审计 admin-api / admin-web 当前 HEAD，找仍存在的高价值缺陷/缺口 | 只写 `artifacts/verification/r33/AUDIT-ADMIN.md` | 带文件行号、复现/验证证据、优先级 | 已验收（只读） | 9 条（P1 5 / P2 4）；DAG 纯函数实测，余静态 |
| A2 | 只读审计 executor-desktop 当前 HEAD，复核 R31 余项与新回归 | 只写 `artifacts/verification/r33/AUDIT-DESKTOP.md` | 同上；不得改源码 | 已验收（只读） | 12 条主发现 + 18 项核实矩阵；静态 |
| A3 | 只读审计 executor-node / python / packages / SDK / 部署，找可立即推进的缺口 | 只写 `artifacts/verification/r33/AUDIT-PLATFORM.md` | 同上 | 已验收（只读） | top 10 + 候补；静态 + 轻量演算 |
| I1 | 工作台 P2 收口：ContextUsage 0=未知、审批 scope fail-closed 与诚实文案、已加载页排序提示、共享状态点接入 | `apps/admin-web/src/components/workbench/**`、`pages/workbench/**`、`__tests__/workbench-*`、`workbench.*` locale；必要时 `packages/workbench-ui/**`；不碰 admin-api | 定向 vitest + typecheck；断言真实渲染/文案/属性 | 已落地待集成 | 17 文件 vitest 206 passed，scoped tsc/eslint 绿；全仓 tsc 因其它切片在途仍未绿 |
| I2 | 项目最后管理员不变式补齐旁路：删用户 / 离职不得抽走项目唯一有效 admin | `apps/admin-api/src/modules/users/**`、用户相关测试；授权补 project-access | 单测 + 真 PG 并发/旁路测试（能起 PG 则跑） | 已落地待集成 | 单测 3 suites/122 passed；真 PG 4 suites/43 passed（含 20 条新旁路/并发）；typecheck 绿 |
| I3 | 工作台审批附言不丢：note 落库/事件可回读；拒绝/撤回补员工评估回填 | `apps/admin-api/src/modules/workbench/**` 交互 port/adapter/controller/dto 与测试；不碰 admin-web | 定向 jest + typecheck；副作用断言 | 已落地待集成 | 定向 jest 48 passed；全 workbench 24 suites/255 passed；tsc/eslint/check:audit-doc exit 0 |
| I4 | 能力治理 UX：启停真实 pending/失败可见、移交前后值差异预览（不做 source gate） | `apps/admin-web/src/pages/capabilities-page/**`、`CapabilitiesPage.tsx`、`capabilities.*` locale、相关测试 | 定向 vitest + typecheck；真实按钮禁用/确认路径 | 已落地待集成 | 11 new tests；相关 6 suites/88 passed；i18n 5 guards green；`tsc -b` 0 |
| I5 | 编排图收口：多 attempt 节点状态聚合（running 优先/失败结算）、空图 CTA、同图重复 nodeKey 前置校验 | `apps/admin-web/src/pages/orchestration/**`、components/tests/locale | 纯聚合单测 + 组件测试 + typecheck | 已落地待集成 | 20 files / 220 tests passed；eslint/i18n 域内绿 |
| I6 | 桌面主进程 IPC 安全余项：reveal/openPath 不启动 `.app`、信任根三处绕闸、testProvider SSRF 复核 | `apps/executor-desktop/src/main/local-agent/ipc.ts`、`workspace-open-external.ts`、`workspace-root-policy.ts`、相关 selftest；不碰 runner/session-store | selftest + `tsc -p tsconfig.json --noEmit` + lint | 已落地待集成 | `test:main` 109 selftests 绿；result-util 233 checks；tsc/eslint 0 |
| I7 | 桌面主进程数据安全：通知标题/失败原因敏感闸、认证 header 拒绝名单、baseUrl 凭据读面脱敏、settings resources 符号链接写穿 | `notifier*.ts`、`r23-provider-fields.ts`、`config-read-projection.ts`、`config-store.ts`、`export-flows.ts`、`provider.ts`、`settings-resources.ts`、相关 selftest；不碰 ipc.ts | selftest + tsc + lint | 已落地待集成 | 补回归 + 修 config-read-projection 残留；`test:main` 109 绿 |
| I8 | 桌面会话持久化性能：每一步整份读/写/索引/IPC 广播的 O(N²) 改为可证明的增量/合并写 | `runner.ts`、`session-store.ts`、对应 selftest；不碰 service.ts/ipc.ts | 行为等价 + 性能/写入次数断言 + tsc/lint | 已落地待集成 | compareAndMutate 单次读/写、index 去重、step 事件 50ms 合并；100 次追加 readBytes −50%、indexWrites 100→0；`test:main` 绿 |
| I9 | 桌面渲染性能：controller 顶层 draft 触发全树重渲染、派生数组/分组重算、localStorage 每键写、命令中心本地检索每键全扫 | `useLocalWorkbenchController.ts`、command-center 组件/data、相关 selftest；不碰 pages 其它区域 | 定向 selftest/性能断言 + tsc/lint | 已落地待集成 | draft 外部 store、派生 memo、300ms 写盘、120ms 检索防抖 + LRU；perf-typing 46、cc-perf 98、cc 275 checks 绿 |
| I10 | 桌面页面韧性：Overview/Logs/Apps 读失败不伪装空态、资源管理切 scope 草稿串写、预览竞态、保存/删除失败 tone、历史加载丢事件 | 对应 renderer pages/hooks/parts 与 selftest；不碰 controller/command-center | selftest + tsc + lint | 已落地待集成 | resource scope reset/预览 seq/Logs 当帧旧行修复 + 行为级 selftest；renderer 聚合 exit 0 |
| I11 | 桌面列表与消息渲染性能：attention 新对象广播、SessionRail O(S²)、文件树重复计算、滚动全量查询、反馈 localStorage 每渲染解析 | useWorkbenchAttention.ts、SessionRail.tsx、WorkspaceFileTreeView.tsx、ConversationPane.tsx、ConversationStep.tsx 及 selftest；不碰 I9/I10 写域 | 定向 selftest + tsc | 已落地待集成 | 13 new checks；rail-archive 132、lazy-tree 147、message-feedback 99、rAF 断言；local-agent 聚合 exit 0 |
| I12 | 中止会话幽灵审批收口：aborted 后 pending 审批不再可操作/假成功 | agent runtime + workbench adapter/controller/module 与测试 | 单测（竞态/幂等/读面）+ tsc | 进行中 | audit-admin §2 P1 |
| I13 | AgentSessions 积压视图筛选假生效：切 status/卡住徽标应退出 backlog | `useAgentListUrlState.ts` + AgentSessions 测试 | URL patch + 渲染路径断言 | 已落地待集成 | 2 files / 10 tests passed；同域回归 20 files/131；`tsc -b` 0 |
| I14 | SDK 回调日志 UTF-16 预算 + Python report 0/>100 校验（纠偏：原 F1「必 400」未复现） | Node/Python SDK callback 与测试 | 两端单测 | 已落地待集成 | Node 全包 189 passed / 定向 53；Python 全包 189 / 定向 66；tsc/eslint 绿 |
| I15 | registry-pypi 拒绝发货样例弱口令、样例改空 | `apps/registry-pypi/**`、`.env.example` 两行 + 最小 docs | 定向 pytest | 已落地待集成 | 全量 320 passed（+24 新）；compose 空样例 fail-closed |
| I16 | `autocodeflow-http` Retry-After 默认上限 | `packages/autocodeflow-http/**` | 定向 pytest | 已落地待集成 | 默认 300s；全量 95 passed（+18） |
| I17 | Provider 测试禁用 redirect 跟随（SSRF 残留） | `provider.ts` 的 testLocalProvider + selftest | selftest + tsc | 已落地待集成 | `redirect:'error'`；headless test 11 cases / `test:main` 绿 |
| V1 | Lead 集成验收：审阅最终 diff、统一门禁、集中回归、主题提交 | 全仓（lead 独占收口） | 最高可跑级别证据；未覆盖边界明确记录 | 待启动 | — |

## 3. 进度登记（追加，不改写历史）

| 时间 | 事项 | 结果 / 证据 |
|---|---|---|
| 13:55 | 建立 R33 计划与任务板；确认 `develop@d10b61054` 工作区干净，CodeGraph 1.6.7 可用 | 本文件；`git status` 空 |
| 13:55 | 第一波派发：A1–A3 审计 + I1–I10 实现切片 | 见上表；worker 回报后在此追加 |
| 14:01 | I3 `approval-note` checkpoint：确认 R32 未修 note 丢弃/deny 回填；采用最小审计 detail（不扩 DTO）+ ModuleRef best-effort 回填 | 授权补 `docs/atlas/01-apps/admin-api/modules/audit.md` 登记；定向测试进行中 |
| 14:02 | 追加 I11 `desktop-perf-renderer2`（与 I9/I10 互斥的列表/消息渲染热点） | 14 条实现/审计 agent 并行中 |
| 14:20 | I7 `desktop-sec-data` 完成：复核四项 R31 安全项已在 HEAD 修复，补回归；修复 `config-read-projection` baseUrl 读面残留；`npm run test:main` 109 selftest 全绿 | 单测/内存替身 + 真 fs；未真 Electron |
| 14:23 | 多路 worker 遭平台 PI_AI_ERROR 中断（audit×3 + users/approval/capability/orchestration/sec-ipc/perf-core），已保留落盘改动并逐路 resume | 12 agent 继续，不丢已有产出 |
| 14:27 | I1 `workbench-p2` 完成：ContextUsage 0=未知、诚实 scope 文案、已加载页排序旁注、StatusDot 接入；定向 17 文件 206 passed | 待 lead 集成：e2e 旧文案/契约文档同步，整仓 tsc 待其它切片收口 |
| 14:36 | A1/A2/A3 审计全部落盘（9 / 12 / 10 条）；确认上轮已完成项与仍存在的 P1，作为第二轮派发依据 | `artifacts/verification/r33/AUDIT-{ADMIN,DESKTOP,PLATFORM}.md` |
| 14:37 | I5 orchestration 完成：多 attempt 聚合（running/escalated/blocked 优先、pending、failed 结算）、空图 CTA、重复 nodeKey 校验；20 files / 220 tests passed | 待 lead 整仓集成；i18n/tsc 受 capability 在途影响稍后复验 |
| 14:37 | I10 desktop-ux 完成：修 resource scope 草稿串写/新增打不开、预览竞态、Logs 当帧旧行；R32 已修项补行为级 selftest；renderer 聚合器 exit 0；local-agent 聚合器被并发命令中心切片暂时阻塞 | 待 lead 集成复跑 |
| 14:37 | I3 approval-note 完成：note 审计落库可回读（最小四字段）+ deny/withdraw 评估回填；Jest 48 passed，workbench 24 suites/255 passed，tsc/eslint/audit-doc 绿 | 待 lead 集成 |
| 14:40 | 第二轮派发：I12 中止会话幽灵审批、I13 积压筛选、I14 SDK 长度、I15 registry 弱口令、I16 Retry-After、I17 provider redirect；同时补 I2/I4 finisher | 6 条新实现 + 2 条续作并行 |
| 14:52 | I9 desktop-perf-renderer 完成：draft 外部 store（每键仅空↔非空翻转重渲染）、派生 memo、300ms 写盘 + flush、CommandCenter 本地检索 120ms 防抖 + LRU、MarkdownProse 缓存；perf-typing 46 / cc-perf 98 / cc 275 checks | tsc 被 I11 并发瞬时 TS 红，lead 集成复跑 |
| 14:55 | I8 desktop-perf-core 完成：compareAndMutate 单次读/写、index 仅在语义变化时写、step 广播 50ms 合并；100 次追加 readBytes 89.0MB→44.5MB（−50%），indexWrites 100→0，并补回并发丢 file step | 单测级真 fs 计数；`test:main` 109 绿 |
| 14:57 | I11 desktop-perf-renderer2 完成：attention 引用守卫、SessionRail Map 索引、文件树展开索引/effect 依赖收敛、滚动 rAF 合并、反馈缓存；13 new checks + rail/feedback/lazy-tree 断言 | 未真 Electron；WorkspaceFileTreeView 900→916 行已加 ALLOW 说明，待 lead 复核 |
| 14:58 | I6 desktop-sec-ipc 完成：reveal 改 showItemInFolder、`.app` openPath 后缀拒、reveal/revert/rewind 信任根统一闸；新增/扩展 selftest；`test:main` 109 绿、result-util 233 checks | 未真 Electron；service 内二次读 session root 的 TOCTOU 记为边界 |
| 14:59 | I4 capability-ux 完成：启停逐行 pending/同步防重/失败 role=alert、移交 owner/backer 现值→新值差异预览；11 new tests / 6 suites 88 passed；i18n 5 guards 绿 | 未浏览器；不做 source gate，契约未变 |
| 15:00 | I15 registry、I16 http-retry、I17 ssrf-redirect 均完成并各自验证；I14 SDK 完成（Node 189 / Python 189）；I13 积压筛选完成（10 tests） | 待 lead 统一门禁 |
| 15:07 | I2 users-admin finisher 完成：补 project-access 有效 admin 口径（join User isActive）+ 并发锁，单测 3 suites/122，真 PG 4 suites/43（含 20 条旁路/并发） | 最高真 PG 进程内集成；未浏览器/Electron |
| 15:08 | 口径纠偏：审计 F1 所称「emoji 512k 必 400」经实测不成立（class-validator/validator 把代理对折算为一个字符）；I14 仍以更保守的 UTF-16 `.length≤512000` 预算做防御性收口 | `AUDIT-PLATFORM.md` 需补此纠偏说明 |

## 4. 本轮重点依据（现状证据）

- R32 收尾后工作区干净，`docs/AGENT_HANDOFF.md` 记录：真 PG 并发用例与 Playwright 未在本机复跑；成本导出/最后管理员/审批 scope 已进 R32 提交。
- R31 桌面只读审计留存的未收口项：性能 10 条（每步整份读写、controller 每键重渲染、命令中心本地检索等）、UX/i18n 12 条（Overview/Logs/Apps 假空态、scope 串写、预览竞态等）、安全余项（reveal `.app`、信任根绕闸、通知敏感闸、header 名单、baseUrl 脱敏、settings resources 符号链接）、refs 9 条候选（自定义 slash 命令、未读写入链、审批规则查看撤销等）。
- R32 审计留存的低风险 P2：`ContextUsage total=0` 显示「已用 0 tokens」、scope 入口缺省 `!== false` 不够 fail-closed、会话栏排序只覆盖已加载页却无提示、共享状态点未接入。
- R31 中台审计遗留：项目最后 admin 的用户删除/离职旁路（R32 只修了 ProjectAccessService 直写入口）、审批 note 静默丢弃、workbench deny 缺评估回填、能力启停资格与移交差异预览、编排多 attempt 状态聚合/空图 CTA。

## 5. 集成验收记录

（待第一波回报后填写：分支/提交、门禁命令与 exit code、真 PG / 浏览器 / Electron 实测结果、未覆盖边界、遗留后续项。）

## 6. 决策记录

- 2026-12-22：保留 `docs/AGENT_HANDOFF.md` 作为跨会话交接入口，但本轮不再按功能写独立 handoff；计划、任务和进度只维护本文件，结束时仅在 `AGENT_HANDOFF.md` 顶部补一段 R33 总交接。
- 2026-12-22：先启动「已知高置信缺口」实现切片，同时用只读审计发现新候选；不等待审计全部结束再开发。
- 2026-12-22：写域严格互斥；发现跨切片契约冲突时由 lead 裁决，worker 不擅自改他人文件。
- 2026-12-22：能力启停资格裁决——**不**把未接路由的 `canToggleMarketplace` 当通用启停 gate；现有 PATCH /capabilities/:id {enabled} 对 builtin/folder 合法，前端只做真实 pending/失败可见；本轮不加后端资格字段，避免回归与契约漂移。
- 2026-12-22：审批附言口径——不扩 DTO/迁移；trim 后非空 note（≤500）写 `audit_logs` `workbench.approval_decided` 最小四字段（approvalKey/sessionId/decision/note），经现有 ADMIN 审计查询回读；deny/withdraw best-effort 回填员工评估 rejected。
- 2026-12-22：SDK 审计 F1 纠偏——原「emoji 512k 必 400」在当前 class-validator/validator 下未复现；仍将两端 logs 做更保守的 UTF-16 `.length≤512000` 防御性封顶（不拆代理对），Python report 0/>100 条本地 ValueError 属契约前置校验。
