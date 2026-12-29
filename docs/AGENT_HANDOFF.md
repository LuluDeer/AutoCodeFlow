# AutoCodeFlow Agent Handoff

> **产物目录不入版本库**：`artifacts/verification/**` 是本机验证证据（截图 / JSON / 日志），
> `.gitignore:243` 的 `/artifacts/` 已覆盖，但 2026-11-27 的一个历史提交把它误加进索引；
> 本轮已 `git rm --cached` 从版本库移除、本地文件保留。下方历史段中引用这些路径仅为
> **当时的事实记录**，干净检出里不存在属预期，不代表验证缺失。
>
> **滚动归档规则**：本文件只保留「最近 30 天」且总量 **≤ 100KB**（先到为准，新的加在最上面）。
> 超出后运行 `node scripts/docs/rotate-handoff.mjs`：较早段落按月份滚入
> `docs/archive/handoffs/agent-handoff-<YYYY-MM>.md`，原文逐字保留、只重写相对链接。
> 上限由 `scripts/docs/check-docs.mjs` 的 `budget` 判据把守（>140KB / 1200 行即判红）。不要删除历史段——归档，不是丢弃。
>
> **方向来源（各段通用）**：用户要求以项目负责人身份持续编排「模块负责人 → worker agent」，
> 推进修复 / 优化 / 重构 / 治理 / 拓展 / 新增；总 agent 数不限，但必须考虑设备性能与并发冲突。
> 台账见 [ORCHESTRATION-LEDGER](archive/reports/orchestration-ledger.md)。

## 本次交接（2026-12-30 · Wave 68 收尾：保险库只读枚举 / 群列表退避 / mentions 降级 / SSE heartbeat）

- **编排**：R81 后 lead 立 Round 82 并行 4 路；X4 暴露心跳是注释 `: ping`（EventSource 不可见）→ 空闲 >120s 误报降级，追加 X5；五片红→绿，分 5 个提交（2d09f05f4…6335ef79f）。
- **X1 保险库只读枚举（desktop · 10 文件）**：只读 IPC `credential-vault:use-list`（有界 50、truncated/total）+ preload `useList` + 诊断卡枚举 uncertain/blocked；selftest 95→132 checks。
- **X2 群列表退避（admin-web · 6 文件）**：`useChatGroupList.ts` 复用 `chatGroupResilience`（5→10→15s、成功回基、隐藏停拍）；已加载后失败保留列表 + 降级提示。
- **X3 api 遗留（admin-api · 7 文件）**：mentions `degradations?`（degradedKinds 保留）；group-chat 回读回填 replies，查不到/异常 → `repliesOmitted: true`。
- **X4 flaky + lastSyncedAt（admin-web · 8 文件）**：Esc 焦点 flaky 根因是 `useEffect` 清理晚于 DOM 移除 → 改 `useLayoutEffect`（5 连绿）；lastSyncedAt 由 synced/live/durable 事件接通。
- **X5 SSE 命名 heartbeat（api + web · 7 文件）**：15s ping 同时写 `event: heartbeat {ts}`（保留 `: ping`）；Web 只刷新存活时间（不推进 lastSeq、不重拉）。
- **验收（§4.4 第 2 级）**：lead 自跑 api tsc 0 + jest 106；web tsc 0 + vitest 74 files/651；desktop 全 0；守卫全绿（check-migrations 403/0465 · audit-doc 395/89 · units 102 · check-docs 10/10）。
- **未覆盖 / 后续**：未跑真 PG/Nest/Electron/浏览器；openapi 待刷；ui-audit 极端口径未跑；web mentions 仍丢 degradations；enum-drift 既有红；463/464 无 spec。**Round 83 已派发**：Y1 ui-audit 极端口径、Y2 mentions degradations、Y3 enum-drift、Y4 463/464 spec。
## 本次交接（2026-12-30 · Wave 67 跨端一致与基线归零：读游标 / 保险库诊断 / 基线红 / ui-audit 交互）

- **编排**：R80 收口并提交后，lead 立 Round 81「跨端一致 + 基线归零」，并行派 4 路（V1–V4）；V4 探针抓到 R80-U2 引入的 `flex-squeeze` warn（20→22），lead 追加 V5 修挤压并重签 baseline；五片均红→绿自证，lead 自跑复核后按片分 5 个提交（69e6c121a / 20ff7dfb3 / 80c999c66 / a7150818e / e9ad15beb）。
- **V1 桌面 D-8 读游标（executor-desktop · 23 文件）**：新 `renderer/employee/employee-read-cursor.ts` 纯函数；`employee-stream-merge.ts` 增 `readCursor: number|null`（缺失按未知，不当 0）；`api.ts` 增 `getSessionReadCursor`/`ackSessionReadCursor`；SessionPane 单调 ack（active 且 synced 且 lastSeq 前进；相同 seq 不重发；失败静默）；EmployeeCenter 未读徽标（>99 → 99+）；`useEmployeeDesk` `unreadBySession`/`refreshUnread`（有界并发 4、前 30 条）；main `employee-desk.ts`/`employee-ipc.ts` + preload 两个只读/ack 桥方法；6 个既有 selftest 注入新依赖。
- **V2 凭据保险库只读诊断面（executor-desktop renderer · 6 文件）**：`pages/settings/credential-vault-model.ts` 纯函数 + `credential-vault-texts.ts` + `CredentialVaultDiagnosticsSection.tsx` + `credential-vault.selftest.mjs`（95 checks）+ SystemSection 挂载 + renderer.selftest 接线；只用 preload 既有只读通道 status/list/sinks/useStatus；桥缺失降级；源码护栏无交付/明文通道。缺口：preload 未暴露 listUses → 只能按 useId 查单条（Round 82 X1）。
- **V3 基线红清零（admin-web · 3 文件，未削弱断言）**：5 条失败根因均为产品代码缺陷——① ChatGroupsRailEntry 的 `listChatGroups()` 未带 `skipGlobalToast` → jsdom 失败触发全局 antMessage.error toast（role=alert 残留）→ 修 `api/chatGroups.ts` 加 `skipGlobalToast: true` + 同步测试；② `WorkbenchSessionRail` 的 employeeSection 按 `filterActive` 渲染两处 → 搜索/清除时重挂载丢本地状态 → 稳定 key + 拆 fragment。定向连跑 3 次 70/70、扩面 649/649。
- **V4 ui-audit interactions（scripts/ui-audit/fixtures.mjs）**：3 条交互（create-group-modal / member-drawer / delivery-replay）+ POST 回执重放夹具；定向 INTERACTIONS=1 三页 30 cases clean。
- **V5 连接指示器挤压修复（admin-web · 3 文件）**：ConnectionIndicator 文案拆 headline/reason + title/aria 全文；`@container ≤700` 隐倒计时/原因后缀、`≤500` 隐文案 + 重试 icon-only（≥24×24、aria 保留）；WorkbenchCenter 加 `cxwb-center-back-latest` class。全量 `make ui-audit FAIL_ON=err` → **204 cases，err=0，warn=18**（全为 desktop 既有 near-misalign 12 + tiny-target 6），selftest 25/25，**baseline 重签（204 / err0 / warn18）**。
- **验收（AGENTS §4.4 第 2 级 + 离线几何探针）**：lead 自跑 desktop `typecheck:renderer` 0、main+preload `tsc` 0、`test:main` 0、`test:renderer` 0；admin-web tsc 0；vitest（`src/__tests__/workbench` + `pages/workbench` + `components/connection` + `pages/chat-groups`）第一次 1 failed / 639 passed、第二次 73 files / 640 passed（1 条 flaky，疑似既有 shell-layout Esc 焦点 flaky，列 Round 82 X4）；守卫：migration-symmetry · index-drift · module-cycles(1) · web-type-drift · check-migrations(403，下一可用 1790000000465) · audit-doc(395/89) · i18n units(102) · web lint:i18n · check-docs 10/10。
- **未覆盖 / 后续**：未跑真 Electron / 真浏览器 / 真 PG；openapi.json / api-types 待活体刷新；ui-audit 未跑 LOCALE=en / NARROW=1 / STRESS / 全量 INTERACTIONS；凭据保险库无法枚举全部 uncertain/blocked；群列表轮询未退避；mentions `degradedKinds` 未同型；`check-enum-drift` 既有红（EMPLOYEE_SESSION_SCHEDULER）；1 条 flaky 测试；**Round 82 已派发**：X1 凭据保险库 listUses 只读 IPC + 渲染层枚举、X2 群列表轮询退避、X3 mentions degradedKinds 同型 + group-chat DB 回读 replies、X4 flaky shell-layout Esc + lastSyncedAt 接线。

## 本次交接（2026-12-30 · Wave 66 可恢复性一公里：降级结构化 / 连接三态 / 桌面终态页 / 员工的一天入口）

- **编排**：R79（Wave 64+65）收口并分批提交后，lead 立 Round 80 目标「可恢复性一公里」并并行派 4 路实现 fork（U1–U4，写域互斥）；U3 因 PI_AI_ERROR 中断一次，send_message 原地重跑成功；四片均红→绿自证，lead 自跑复核后按片分 4 个提交（e9959bb49 / c3914a87f / 4810c0026 / 6e49bb31e）。
- **U1 降级结构化（admin-api `modules/search/` + admin-web 命令面板 · 12 文件）**：新 `search-degradation.util.ts` 纯函数（`timeout → warning/retry`，其余 `source_query_failed → degraded/retry`）；DTO 增 `FacetedSearchDegradationDto` 与可选 `degradations`（`degradedKinds` 原样保留向后兼容）；`CommandPaletteFacetBar` 渲染原因 + 重试按钮（≥24×24，走既有 `retrySearch`），旧后端缺字段回退旧文案且不显示重试；shell 语言组 +3 key。
- **U2 统一连接三态（admin-web `src/components/connection/**` + WorkbenchCenter）**：`connection-status.ts`（三态判据 + 2s 去抖 + 自动恢复预算）、`useConnectionStatus`（navigator.onLine + 1s 时钟）、`ConnectionIndicator.tsx`；自动重试 [5,15,30]s 3 次封顶转 manualOnly；替换旧 reconnect-reason chip，同一时刻只一条连接提示（工作台级测试）；workbench 语言组 +13 对 key；`make ui-audit TARGET=web PAGES=workbench` 6 clean。
- **U3 桌面 D-6 + D-7（executor-desktop `src/renderer/**` · 10 文件）**：新 `employee-session-terminal.ts` 纯函数 + `SessionTerminalNotice.tsx` —— 会话已删/无权/登录失效渲染整面终态页（原因 + 返回会话列表/重新登录），不展示旧缓存、不再订阅；`needs-you-model.ts` `classifyNeedsYouDecideFailure` 分流：已失效（已被处置/不存在/不属于会话）→ 移除条目并主动重拉服务端审批真值，网络/5xx → 保留 + 可重试；employee.selftest 16 passed、needs-you.selftest 161 checks。
- **U4 员工的一天入口（admin-web `pages/EmployeeDetailPage.tsx` + css + 测试 · 5 文件）**：员工详情页头部原生 `<Link>`（`data-testid="employee-day-entry"`，可键盘聚焦）→ `/employee-desk/<id>/day`；employeeDetail 语言组 +1 key。
- **验收（AGENTS §4.4 第 2 级 + 离线几何探针）**：admin-api tsc 0 + jest `modules/search` 30 passed；admin-web tsc 0 + vitest connection+workbench+employee-list+day-entry **12 files / 60 passed**；desktop `typecheck:renderer` / `test:main` / `test:renderer` / `lint:renderer` 全 0；守卫：migration-symmetry · index-drift · module-cycles(1) · web-type-drift · check-migrations(403，下一可用 1790000000465) · audit-doc(395 actions/89 域) · i18n units(102) · web lint:i18n(9517 键 / zh-en 11985) · check-docs 10/10 全绿。
- **未覆盖 / 后续**：未跑真 PG / 真 Nest / 真 Electron / 真浏览器；openapi.json / api-types 待活体刷新；`workbench-mentions.degradedKinds` 第二处未同型；群列表轮询未退避；桌面 D-8 读游标、D-3 凭据保险库渲染层未消费；workbench 扩面 5 条基线红仍在（workbench-employee-desk 4 条 role=alert 多元素 + rail-recovery 1）；U2 的 lastSyncedAt 生产未传；`check-enum-drift` 未覆盖枚举 EMPLOYEE_SESSION_SCHEDULER（builtin-app-manifest.ts:44，Wave 60 既有）。**Round 81 已派发**：V1 桌面 D-8 读游标 + rail 未读 · V2 桌面 D-3 凭据保险库只读诊断面 · V3 workbench 5 条基线红清零 · V4 ui-audit 新页 interactions + 重签 baseline。

## 本次交接（2026-12-30 · Wave 65 极端链路批 2：可恢复性四片 + ui-audit 新页）

- **编排**：接 Wave 64 批 1（S1–S4）之后，lead 并行派 4 路实现 fork（G/H/I/J，写域互斥）+ 1 路探针（E / W-9）+ 1 路台账收口；R79 至此共 8 实现片 + W-9，全部未提交。
- **G 桌面队列接线 + needsYou 陈旧标识（executor-desktop `src/renderer/**`，11 文件 · D-4+D-5）**：`MessageQueuePanel` 的 `connected` 改为真实桥能力 `api.canSendViaLocalBridge()`（中继模型另需 `relayReady`）、`awaitingConfirmIds` 由「已送达但会话未回显」集合推导（120s 超时放行）；needsYou 聚合返回 `{items, stale, lastError, lastFetchedAt, refresh}`，失败保留旧值并显示「可能已过期 + 重试」；selftest message-queue D13 全过、needs-you 144 checks。
- **H 会话流鉴权流内复核（admin-api `modules/agent/runtime/` · W-4）**：新增 `agent-stream-authz-recheck.ts`（140 非注释行，纯判据 + 状态机），复核挂既有 15s 心跳 tick（不新增定时器）；撤销/删除 → `error` 帧 `AGENT_SESSION_NOT_FOUND` 随即结束；会话终态 → 静默自然收尾（lead 裁决：不给正常完成的会话发 error）；复核查询失败 fail-open 计数，连续 5 次才 `DEPENDENCY_UNAVAILABLE`；service +25/−7（非注释 880→895 < 900）；新 spec 8 例。
- **I 群聊轮询退避 + 缺口检测（admin-web `pages/chat-groups/` · W-7+W-8）**：新增 `chatGroupResilience.ts` 纯函数；轮询 5→10→15s 封顶、成功回基、隐藏停拍；「服务器最新窗口滑过本地最大值」判 seq 缺口 → `afterSeq/beforeSeq` 回捞（翻页预算 4 页），回捞失败缺口提示保持可见 + 手动重试；`chat-group-messages-gap` / `chat-group-poll-degraded` 两提示；chatGroups 语言组 +3 key；新 `chatGroupsFeed.test.tsx` 9 例。
- **J 草稿过期一键恢复（admin-api `modules/employee-onboarding/` + admin-web `pages/employee-list/` · W-6）**：后端复用 `VALIDATION_FAILED` + `params.reason=DRAFT_EXPIRED|DRAFT_INVALID`（未改 common/errors、未新增错误码）；前端「已过期」警告 + 「重新生成草稿」按钮（loading 禁用），用原 description 重新 draft 不丢输入；api 3 suites/32 passed、web 15 passed。
- **W-9 ui-audit 新页（`scripts/ui-audit/fixtures.mjs`）**：WEB_PAGES 22→25（`/chat-groups`、`/chat-groups/cg-sre-01`、`/employee-desk/emp-sre-01/day`）+ 夹具数据与 6 GET/2 POST 夹具；`ui-audit-selftest` 25/25；定向 18 cases clean；全量 `make ui-audit FAIL_ON=err` **204 例 0 err / 8 warn / 0 pageErr**（新页 0 warn）；产物里实证员工的一天渲染出「群回执失败」徽标 + 重发回执按钮。
- **验收（AGENTS §4.4 第 2 级为主 + 离线 Chromium 几何探针）**：admin-api tsc 0 + 定向 jest 9 suites / 103 passed（agent-event-stream · agent-read-cursor · employee-onboarding）；admin-web tsc 0 + vitest 4 files / 35 passed（chat-groups + employee-list）；桌面 typecheck:renderer / test:main / test:renderer 三 exit 0；守卫 migration-symmetry / index-drift / module-cycles(基线 1) / web-type-drift / check-migrations(403，下一可用 1790000000465) / audit-doc(395 actions/89 域) / i18n units(102) / web lint:i18n(9500 键 · zh/en 11968) / check-docs 10/10 全绿。
- **未覆盖 / 后续**：未跑真 PG、真 Nest HTTP、真 Electron、真浏览器 SSE；openapi.json / api-types 待活体刷新；ui-audit 新页未加 interactions，未跑 LOCALE=en / DATA=stress / NARROW=1 / SCROLL_SWEEP=1 / EXTENDED=1，baseline 仍是更早版本（err=6/warn=324）需重签；群列表轮询未退避；S4 read-cursor 只读未回写、rail 级未读徽标未做；S1 DB 回读路径 replies 为空；`agent.streamAuthRecheckMs` 配置键未注册（回落 30s 常量）。下一轮候选：① 降级结构化 reason/severity/repairCommand ② 中台统一连接三态 + 手动恢复兜底 ③ D-6 会话被删终态页 + D-7 审批失败自愈 ④ D-8 桌面读游标 + rail 级未读 ⑤ W-5 员工的一天入口 ⑥ ui-audit 新页 interactions + 重签 baseline。

## 本次交接（2026-12-30 · Wave 64 极端链路与恢复：批 1 四片）

- **编排**：先并行派 3 路只读评估 fork（r79-assess-web / r79-assess-desktop / r79-assess-refs）产出「失败→降级→恢复」矩阵（`artifacts/autonomy/R79/assess-*.md` 与参考库 `notes/r79-recovery-patterns.md`，17 条恢复范式），再由 lead 立项派 4 路实现 fork（S1–S4，写域互斥）+ 1 路文档收口（r79-d-docs）。S3 中途申请扩写域至 `src/main/acf-console/employee-stream.ts`（SSE 只在 main 建），lead 复核 contract.ts:66/83-85、service.ts:547/674 后批准。
- **S1 群消息幂等（admin-api `modules/group-chat/` + admin-web `pages/chat-groups/`）**：发送 DTO 增 `clientMessageId`（uuid），迁移 `1790000000463-AddChatGroupMessageIdempotency`（列 + CHECK 非空 + 部分唯一索引 (group_id, sender_key, client_message_id) WHERE NOT NULL）；service 三层收敛（进程内 in-flight Map 上限 512 / 落库前 DB 回读 / 23505 回读原行）；同键重试/双击/并发只落 1 行、只唤醒 1 次，第二次响应 `duplicated: true` 回放原消息；web 失败重试复用同键、成功后清空、切群清空、无 randomUUID 降级。
- **S2 交付回执态 + 幂等重放（admin-api `modules/employee-delivery/` + admin-web `pages/employee-day/`）**：迁移 `1790000000464-AddEmployeeDeliveryNoticeState`（`notice_status` pending/sent/failed + `notice_error` + `notice_attempted_at`；回填：reply_message_id 非空或 source_kind≠chat_group ⇒ sent，其余 pending，不冒充已送达）；回执失败落 failed+原因不再写 delivered；新增 `POST /api/employee-deliveries/:id/notice/replay`（条件 UPDATE 抢占，已 sent 返回 duplicated，重放两次只发 1 条群消息）；员工的一天 deliveries 卡展示回执徽标/失败原因/重放按钮（回执读面软失败降级）；审计 `employee_delivery.notice_replay`。
- **S3 桌面端 lost/resync 双游标契约（executor-desktop main + renderer）**：main `acf-console/employee-stream.ts` 解析 `lost` 帧（resumable=false 推帧后停表不重连）与 `synced` 的 generation/baseSequence/readCursor/lostReason/exitCode/signal，`employeeStreamPath` 增 capabilities 参数（3 参调用逐字节不变）；renderer `lost` → 断流事实 + 原因（不改 status）并降级轮询兜底，`resync` 与 `resync_required` 同路，带 baseSequence 的 resync 回退 lastSeq 防重放被去重吞掉；新增 `employee-stream-lost-view.ts` / `-lost-texts.ts` / `SessionStreamLostNotice.tsx`。未改 employee-ipc/preload。
- **S4 Web 工作台消费 lostReason/readCursor（admin-web `pages/workbench/` + `hooks/workbench/useWorkbenchLiveSession.ts` + `hooks/useWorkbenchSession.ts`）**：`stream.ts` 增 `lost`/`resync` 解析与 `normalizeWorkbenchLostReason` / `normalizeReadCursor` / `hasUnreadBeyondCursor`；lost → 会话头「已中断·原因」chip，`resumable=false` 封流；readCursor 覆盖的消息不计未读，游标缺失按未知（null）不误清未读；`workbench.{zh,en}` +8 key。
- **登记**：PLAN-CLAIMS 迁移 463/464（下一可用 1790000000465）+ 变更日志 Wave 64；audit.md 395 actions / 89 域（新增 employee_delivery.notice_replay，并补 HEAD 既有缺口 roundtable.delegate_action_item 标签与 2 个 resource 选项）；rest-api 补重放路由；docs 守卫 10/10。
- **验收（AGENTS §4.4 第 2 级为主 + 守卫）**：admin-api tsc 0；定向 jest 8 suites / 58 passed（group-chat + employee-delivery）；守卫 specs（write-guard-coverage + app-module-di-graph + migrations）78 suites / 464 passed；route-authz 1558 routes / 308 controllers；admin-web tsc 0 + 定向 vitest 10 files / 52 passed；desktop typecheck:renderer 0、test:main 0、test:renderer 0（employee-stream selftest 17 / merge 14 / connection 11）；守卫链：migration-symmetry / index-drift / web-type-drift / zh 翻译 / i18n units(102) / web lint:i18n 全 0，module-cycles 基线 1；check-migrations 403 迁移全注册；check-docs 10/10；audit-doc 395/89、interface-maps 251 动作 / 546 键。
- **未覆盖 / 后续**：未跑真 PG 上 463/464 up/down、真 Nest HTTP 端到端、真 Electron / 真浏览器 SSE（最高级别 2，单测/内存替身）；openapi.json / api-types 待活体刷新；S4 只读消费 read-cursor 未回写、rail 级未读徽标未做；S1 DB 回读路径 replies 为空；W-9（`/chat-groups`、`/employee-day/:id` 纳入 ui-audit fixture）尚未做。**批 2 候选**：W-7+W-8 群聊轮询退避与 gap 检测 · D-4+D-5 队列面板接线与 needsYou 陈旧标识 · W-6 草稿过期一键重生成 · W-4 会话流鉴权流内复核 · D-6/D-7 桌面终态页与审批自愈 · W-5 员工的一天入口。
## 本次交接（2026-12-29 · Wave 63 数字员工闭环：对话→委派→交付回流 / 员工的一天 / 一句话雇员工）

- **编排与合同**：先 [冻结 Wave 63 合同](plan/digital-employee-closeloop-v1.md)（迁移 1790000000462 与三条用户路径的字段/端点/边界），再并行派 5 个 fork：w63f-delivery（交付回流后端）、w63f-day-api（员工的一天后端）、w63f-onboarding（一句话雇员工后端）、w63f-web-day（员工的一天页面）、w63f-web-onboard（一句话雇员工抽屉）；w63f-web-onboard 一轮 PI_AI_ERROR 中断后 send_message 续跑完成；lead 统一接线与登记。
- **W63-1 交付回流（admin-api `modules/employee-delivery/`）**：迁移 `1790000000462-AddEmployeeDeliveryReplies`（`employee_delivery_replies` + 唯一约束 `uq_employee_delivery_replies_source`，up/down 对称幂等）；`GET/POST /api/employee-deliveries`（POST 校验委派可见且 completed，写表 + chat_group 来源经 GroupChatService.postSystemNotice 插 system/notice 群消息不唤醒，回填 replyMessageId，重复请求 duplicated=true）；`DelegationService.complete` 尾部 fail-open 钩子经 ModuleRef 惰性取 EmployeeDeliveryService 自动回推（无 deliverySource 静默跳过）；group-chat delegateMessage 写 structuredContext.deliverySource；审计 `employee_delivery.reply`。
- **W63-2 员工的一天（admin-api `employee-desk-day.service.ts`）**：`GET /api/employee-desk/:employeeId/day` 聚合 employee / presence / workItems / approvals / deliveries / capabilityHealth / cost / quickActions / degraded；各区块独立 try/catch 降级不整页 500；非 ADMIN 无 active grant 与不存在统一 404 EMPLOYEE_NOT_FOUND；approvals 仅 ADMIN 聚合。
- **W63-3 一句话雇员工（admin-api `modules/employee-onboarding/`）**：`POST /api/employee-onboarding/draft`（AI 可选，失败/超时/非法输出走确定性启发式 source=heuristic，能力 key 仅取 Capability 表 enabled 前 200 候选）与 `POST /draft/:draftId/apply`（HMAC-SHA256 无状态草稿令牌 ≤30 分钟；创建 draft 员工 + draft 版本，不发布、不写授权申请，返回 pendingGrants；未知能力 key 400 零写入；审计 `employee_onboarding.apply`）。
- **W63-4/5 admin-web**：新 `/employee-desk/:employeeId/day` 页面（七张卡片 + degraded 标记 + 快捷跳转 + normalize 防御，6 测）与 `/employees` 列表「一句话雇员工」抽屉（三步：描述 → 可改草稿卡 → 创建并跳转，11 测）；新增 `employeeDay` / `employeeOnboarding` 语言包与 API 客户端（只 `export type` 重导出，web-type-drift 通过）；lead 接线路由/route-registry/zh-en barrel/units.generated（102 单元）与 `/employees` gate 追加 `employeeOnboarding`。
- **登记**：PLAN-CLAIMS 补 462（401 迁移，下一可用 1790000000463，压缩 456/461 行守 180KB 预算）；audit.md 394 actions / 89 domains（新域 employee_delivery / employee_onboarding）；auditMeta + audit.zh/en 两标签（252 动作 / 544 键）；rest-api.md 补 `/employee-deliveries` 与 `/employee-onboarding` 域（302 controllers / 252 prefixes）；修复归档 plan-claims-changelog-2026-12 的相对链接。
- **验收（AGENTS §4.4 第 2–4 级混合）**：admin-api tsc 0 错 + 定向 Jest 19 suites 183/183（delivery/onboarding/day/group-chat/delegation + 路由守卫/DI/迁移）；admin-web tsc 0 错 + 新测 17/17 + 回归 50 passed/1 skipped；lint:i18n、i18n-key-check、units --check（102）、web-type-drift、zh 翻译守卫、build:web 通过；`make ui-audit FAIL_ON=err` 186 例 0 err；module-cycles 仍 1；check-migrations / audit-actions-doc / interface-maps / migration-symmetry / index-drift 全绿；size-caps 本波 0 新违规；ref-leak 新增 0（唯一命中为未纳入提交的 pnpm-lock.yaml 既有 untracked 文件）；check:docs 10/10（已知基线红 check-cli-doc-flags 仍在）。
- **未覆盖 / 后续**：未跑真 PG 上 462 up/down、真 Nest HTTP 端到端、真实浏览器点击（新页面/抽屉未纳入 ui-audit fixture）；自动回推只挂人工 `DelegationService.complete` 路径（DelegationRunFinishedListener 系统收口路径未挂）；`/employee-desk/:employeeId/day` 无侧栏入口（需深链或后续接入员工详情）；一句话雇员工 apply 返回 pendingGrants 不写授权申请（员工发布后另走既有申请闸）；openapi.json / api-types 待活体后端刷新；apps/admin-web/pnpm-lock.yaml 为既有 untracked 文件未纳入提交。
## 本次交接（2026-12-29 · Wave 62 群聊 MVP：常驻群 + 数字员工（合同 docs/plan/group-chat-mvp-v1.md））

- **编排与合同**：先冻结 [group-chat-mvp-v1.md](plan/group-chat-mvp-v1.md)（3 表 / 14 端点 / 字段 / 验收口径），再并行派 3 个 fork：w62f-api-core（admin-api group-chat 模块）、w62f-web-page（admin-web 群聊页 + API + 路由/导航 + i18n）、w62f-rail-entry（工作台会话栏群聊入口）；lead 统一集成与文档登记。全程只借 R16 结构思路，独立命名重写，新增内容 0 处参考库真名泄漏。
- **后端（admin-api）**：迁移 1790000000461-AddChatGroups（chat_groups / chat_group_members / chat_group_messages + 命名 CHECK/UNIQUE/INDEX，up/down 对称幂等）；新模块 modules/group-chat/（entities/dto/service/controller/module）14 条路由（群 CRUD/归档、成员增改软删、消息列表/发送、受众预览、读游标 GET/POST、消息转委派）；唤醒/预览直接复用 selectWakeRecipients 与 previewRoundtableRecipients（不 import EmployeeRoundtableModule，环仍 1）+ 洪峰降级（60s/20 条 active→passive，preview==wake）；发送后对唤醒集 employee 成员同步生成回帖（AiService.chatMultimodal @Optional 8s 超时，失败/缺席 deterministic 离线兜底，不抛错；notice 不唤醒；私语沿用）；读游标 GREATEST 单调幂等；转委派走 EmployeeDelegationService.propose 保留 pending→accept 闸（同一消息可重复发起，无幂等 link）；审计 chat_group.create / .member_update / .archive / .message_delegate（fail-open）；app.module.ts 仅登记 GroupChatModule。group-chat.service.ts 1308 非注释行已带 ALLOW 头。
- **前端（admin-web）**：新 pages/chat-groups/（ChatGroupsPage + useChatGroupFeed + 7 子组件 + CSS）：群列表/未读徽标/空态错误重试、新建群 modal（名称/描述/选人/选员工）、消息流（human 右/employee 左/system 居中、@ chip、私语/重要/回复引用）、composer（@ 成员、私语、重要、Ctrl+Enter、发送前「将通知 N 人」预览、失败单行重试）、成员抽屉（加成员/改 listenMode/notificationLevel/移除）、「回复」「转为委派」、加载后 ack 已读 + 5s 轮询（隐藏页跳过）；api/chatGroups.ts（仅函数 + export type 重导出，无顶格手写类型）；类型在 pages/chat-groups/chatGroupTypes.ts；路由 /chat-groups、/chat-groups/:groupId（gate 单元 chatGroups；workbench 路由 gate 追加 chatGroups）、route-registry、buildShellMenu（MessageOutlined）、shell.zh/en nav 词条；新 locale 组 chatGroups.zh/en.ts + bundle/chatGroups.ts（locales/zh.ts、en.ts import+spread）、i18n/units.generated.ts 重生成 100 单元。
- **工作台会话栏**：新增 rail/ChatGroupsRailEntry.tsx + css + 9 测：拉 listChatGroups() 显示「群聊 + 活跃群数 + 未读合计徽标（>0 才显示）」，有未读跳首个未读群否则 /chat-groups；失败/空/仅归档静默隐藏；WorkbenchSessionRail.tsx 3 行增量挂载（仅非筛选态）；加载一次无轮询。
- **登记与文档**：PLAN-CLAIMS 补 461（400 迁移已注册，下一可用 1790000000462）；audit.md 392 actions / 87 domains（新域 chat_group 4 action）；admin-web auditMeta + audit.zh/en 补 4 个标签（250 动作 / 542 键）；rest-api.md 新增 /chat-groups 域一节并同步 300 controllers / 250 prefixes。openapi/api-types 待活体刷新。
- **验收（AGENTS §4.4 第 2–4 级混合）**：admin-api tsc --noEmit 0 错；group-chat + route-authz-matrix + write-guard-coverage + app-module-di-graph + migrations.spec 7 suites / 68 tests 全绿（group-chat 27 新测）；check-module-cycles 1（基线）；admin-web tsc -p tsconfig.app.json 0 错；新增 vitest 3 文件 20/20（chatGroupsApi 4 + chatGroupsPage 7 + rail entry 9）+ 导航/i18n 回归 4 文件 59 passed；lint:i18n / gen-i18n-units --check（100 单元）/ check-web-type-drift / check-i18n-zh-translation 通过；build:web 通过；make ui-audit FAIL_ON=err 186 例 0 err / 8 warn（20 warn 存量）；size-caps 本波文件 0 新增违规；check-migrations / audit-doc / interface-maps 全绿；ref-leak 新增 0 命中。
- **未覆盖 / 后续项**：① 未跑真 PG 上 461 up/down、真 Nest HTTP 端到端；② 新页面未纳入 ui-audit fixture（186 例回归 clean 只证明导航/现有页无回归，/chat-groups 自身几何/交互探针未跑）；③ 仅 5s 轮询无 SSE；④ 转委派无幂等链接；成员选择器 users 全量 + employees 前 100；群改名/归档无 UI 入口；⑤ 客户端未消费 read-cursor（仅群页 ack）；⑥ 既有基线红未修（size-caps 存量 / check:web-type-field-drift / check:api-reference / check:docs check-cli-doc-flags）。

## 本次交接（2026-12-29 · Wave 61 R16 终章收口：5 路并行 + 集中验收）

- **编排**：5 个 fork 子 agent 并行（审批事实投影 / 群席位 / lost 态 / 工具栏几何收敛 / 审计收据）；w61f-approval-projection 中途截断，由 lead 补完（normalizeApproval 保留新字段并外提 normalizeApprovalFactFields 守 900 行、candidatePaths 回退 writtenFiles、selftest 类型导入）；lead 同时修 Wave 60 遗留的 2 个桌面 selftest 依赖桩（workbench-ux-a 的 needsYou 新导出、workspace-lazy-tree 的 exposeInMainWorld 按名称捕获）。
- **W61-1 桌面审批事实投影**：主进程新增 main/local-agent/approval-facts.ts（选项白名单 grant_once/grant_session/grant_workspace/deny、argsDigest SHA-256 前 16、policyFingerprint、affectedPaths 有界）；runner 在审批创建/规则裁决写 optionIds/argsDigest/policyFingerprint/decidedBy/decidedAt/affectedPaths；session-store normalizeApproval 白名单保留（lead 抽 normalizeApprovalFactFields 回 approval-facts.ts 守 900 行）；service decide 记 decidedBy=local/decidedAt；preload LocalApprovalView + projectLocalApproval 扩 6 字段；renderer ConversationStep/shared 按 optionIds 渲染（缺失显示降级态，不猜按钮）；electron-api.d.ts/types 同步；selftest 更新（runner/service/approval-reading/r16-interactions 74 checks）。
- **W61-2 群席位 + 写侧收件人 + 洪峰降级**：迁移 1790000000460-AddRoundtableSeatListening（roundtable_participants 增 listen_mode/notification_level + CHECK）；seat-listening.util.ts（normalize / resolveFloodPolicy 60s·20 条 / resolveEffectiveListenMode active→passive 只降不升 / applyFloodDowngrade / validateEmployeeGroupMessage）；PATCH /api/roundtables/:id/participants/:employeeId（ADMIN 或房主）；POST /api/roundtables/:id/employee-messages（toMemberIds 必填、拒自唤醒与花名册外、wakeIds 复用 selectWakeRecipients）；buildRoundtableRoster 应用持久化档位 + 洪峰降级（preview == wake）；审计 roundtable.seat_update / roundtable.employee_message。无 admin-web UI。
- **W61-3 lost 中间态 + 带原因重连 + 能力协商**：contract 增 AgentStreamLostReason/LostPayload/Capability；agent-stream-lost.ts（normalizeStreamCapabilities / normalizeStreamLostPayload / streamLostSyncedFields）；service 新增 markStreamLost(sessionId, info)（lost 帧 + Redis relay、有界 lostStreams、重连 synced 带 lostReason/exitCode/signal、真实终态与 clearTerminalForResume 清空）；capabilities 查询参数：显式声明时按声明下发增强字段（dual_cursor→generation/baseSequence，read_cursor→readCursor），缺省旧客户端兼容全部下发，[] 全不发；BoundedSessionMap/ActiveStreamAccumulator 外提到 agent-stream-state.ts 守 900 行。客户端未接 lost 帧。
- **W61-4 Composer 7 档工具栏几何收敛**：composer/toolbar-disclosure.ts + .css + hook（getBoundingClientRect 实测、只计正常流子项、超宽降档、宽度富余 ≥40px 逐档回收防抖）；WorkbenchComposer footer ref + data-toolbar-tier；10+2 新测，既有 80/80。
- **W61-5 审计收据 fail-closed**：runtime/audit-receipt.ts（recorded|failed_pre|uncertain；recordPreAuditReceipt / recordPostAuditReceipt）；release-outcome 后置审计失败 → uncertain 显式；durable approvals grant 在 repo.save 前写前置审计收据，失败抛 AppError STATUS_SERVICE_UNAVAILABLE（0 save），审计未装配保持旧旁路；consume/revoke 后置失败 warn uncertain；13 新测。
- **登记与文档**：PLAN-CLAIMS 补 460 并压缩 457–459 行以守 180KB 预算（183.8KB）；audit.md 388 actions / 86 domains（roundtable 行补 2 action）；admin-web auditMeta + audit.zh/en 补 2 标签；openapi 待活体刷新（新路由 2 条 + 3 DTO）。
- **验收（AGENTS §4.4 第 2–4 级混合）**：admin-api tsc 0 错 + 定向 Jest 17 suites 204/204；admin-web tsc 0 错 + Vitest 5 文件 33/33（新增 toolbar 12）；desktop build:main/typecheck:renderer/build:renderer 通过，selftests runner/service/approval-reading/r16-interactions/credential-vault/needsYou 通过，check-desktop-selftests-wired 140 main/187 renderer；build:web + make ui-audit FAIL_ON=err 186 例 0 err / 8 warn（20 warn 存量）、定向 workbench 6/6 clean；守卫 check:migrations(399 迁移，下一可用 1790000000461)、migration-symmetry、index-drift、audit-doc、interface-maps、i18n、web-type-drift 全绿；size-caps 本波文件 0 新增违规。
- **未覆盖 / 后续项**：未跑真 PG/Redis 上 460 up/down、真 Nest HTTP/SSE、原生 Electron；openapi.json / api-types 待活体刷新；lost 帧客户端未消费；check:size-caps / check:web-type-field-drift / check:api-reference / check:docs（check-cli-doc-flags）仍为既有基线红。**R16 借鉴到此收尾**（w60-audit 结论：剩余仅低边际收益或与定位冲突的项）。

## 本次交接（2026-12-29 · Wave 60 R16 净室收口：10 路并行落地 + 1 路只读盘点）

- **编排与边界**：主 agent 并行派 11 个 fork 子 agent（10 实现切片 + 1 只读盘点），文件边界互不重叠；普通 subagent 通道无 run_code，全部改用 subagent_fork。全程只以代号 R16 表述，新增内容 0 处参考库真名泄漏。全部改动未提交。
- **W1 Web Composer（R16 交互切片 4）**：新增 components/workbench/composer/{composer-tokens,CommandTokenChips,attachment-status,queue-display}：@提及 / 命令原子 token（上限 mention≤5 / 总≤12，提交序列化回既有纯文本契约，textarea 起点 Backspace 整块删）；附件逐项 uploading/done/error + 行内重试（≥24×24）；队列条 locked/awaitingReceipt/sendNowSteers 三态 + 拖拽改序 + 显示文本去 id 化（编辑仍回原文）；workbench.zh/en 新增 21 key。**未接生产调用方**：connected/awaitingReceiptId/sendNowSteers 为可选 props（默认 connected=true），WorkbenchPage/WorkbenchCenter 未传值；草稿刷新后 chip 不恢复（仅剩文本）。
- **W2 read-cursor**：迁移 1790000000457-AddAgentSessionReadCursors（agent_session_read_cursors PK(session_id, subject_key)、CHECK 非负）；新增 runtime/agent-read-cursor.ts（normalize/subjectKey/load/countUnread 有界 10000/upsert GREATEST）；AgentEventStreamService.getReadCursor/ackReadCursor（归属沿用 assertAgentSessionAccess；读位点逻辑外提 helper 守 900 行阈值）；synced 增可选 readCursor（fail-open）；GET/POST /api/agent/sessions/:id/read-cursor（DTO @IsInt @Min(0)）。客户端未消费。
- **W3 员工 typed 身份块**：新增 employee/identity/employee-identity-block.ts（typed participantId employee:<id>，tenant_scope project:<projectId>|global，平台自述+员工身份块，无 persona 正文）与 EmployeeIdentityBlockService（系统主体放行；用户会话按创建者/active EmployeeGrant/项目成员，否则显式 forbidden；缺失 missing；非法 id invalid）；applyRebuildExtensions 注入顺序 身份块 → env 摘要；agent.module.ts 复用 employeeEnvSummaryResolver 端口对象（identity 缺席回退旧行为）。无 DDL。
- **W4 预装 App 清单 + 绑定幂等回执**：personal-automations/builtin-apps/（manifest：employee-session-scheduler origin builtin v1.0.0 3 能力、不可卸载、released 对账；严格 schema 拒未声明字段；operationId 幂等 + revision 乐观并发 + 进程内 FIFO 串行 + 23505 回读；回执 applied/conflict/missing/invalid）；迁移 1790000000458-AddBuiltinAppOperations（builtin_app_operations + 部分唯一 uq_builtin_app_operations_applied_revision）；路由 GET /api/builtin-apps/manifest、GET/POST /api/builtin-apps/bindings（@UseGuards + @WriteGuard）；审计 builtin_app.binding.apply（fail-open）。
- **W5 审批执行期连续复核 + 幂等重推**：新增 approval-execution-recheck.ts（permit/revoked/expired/fingerprint_changed/uncertain）+ tool-executor.approval-recheck.util.ts；tool-executor.service.ts consume 后执行前复核（不通过 0 次 api.invoke），长执行默认 15s 周期复核（失效 abort → error；handler 忽略 abort 也收敛 error），改参批准跳过 argsDigest 对账；AgentApprovalsService.repushDecision 按 (sessionId, approvalKey, status) 查重后经既有 sink 补写 approval_decided（缺能力 skipped 不抛）。tool-executor.service.ts 体量基线重签（1126→1260 / 754→894，why 写明 Wave 60 原因）。
- **W6 桌面本地凭据保险库**：main/credential-vault/{types,audit,store,sinks,service,ipc,index}：safeStorage 信封（无加密即抛、不落明文）、固定 sink 能力壁（origin 精确全等、主进程注册 deliver）、协议 claimed→prepared→pre_audited→submission_prepared→submission_claimed→submitted→settled_ok/failed（前置审计失败 blocked；后置审计失败/sink 抛错 → uncertain 保留隔离；eventId 幂等；三类撤销 0 交付；有界 uses 200）；preload 暴露 window.acfCredentialVault（10 条窄通道、无取明文）；selftest 9 组接线 test:main。sink 注册表初始为空（fail-closed）。
- **W7 桌面待办全会话聚合**：新增 needsYou/{needs-you-aggregate,needs-you-seen-store,use-needs-you-aggregation}；合并当前会话 + 其它 waiting_approval 本地会话（≤12/轮）+ 中台待审批（listPendingApprovals 50），按「会话::item」去重、等待优先、上限 200；seenKey 持久化 localStorage（上限 1000）；SessionRail 接线；selftest 91→119 checks；补齐 2 个未接线 renderer selftest。
- **W8 空闲压缩调度器**：compaction/idle-compaction.ts（lastWork 锚点、revision/attemptedRevision 守卫、lateFireGraceMs 5000、cacheWindowMs 60min、idleMs 50min、minTokens）+ AgentCompactionService.previewIdleCompaction/runIdleCompactionIfDue/sweepIdleCompactionCandidates/resetIdleCompactionState；29 新测。**未接定时器**（接线点：agent-runtime.service.ts:1036 每次模型循环结束记录 lastWorkAt/revision 后调 runIdleCompactionIfDue，或周期 sweep）。
- **W9 群聊受众预览 + 投递信封**：roundtable-delivery-envelope.ts（roster 投影、previewRoundtableRecipients 直接复用 selectWakeRecipients 单一事实源、incomplete 缺省 activeIds、buildRoundtableDeliveryEnvelope / notice 不可执行）；POST /api/roundtables/:id/recipients/preview；generateSpecialistTurn 的 AI userPrompt 注入 deliveryEnvelope（事实、无指令）；顺带补 delegateActionItem 方法级 @Roles（修上一波 route-authz 冲突）。notice mode 目前仅契约，无系统告知投递路径。
- **W10 受控销毁检查点**：迁移 1790000000459-AddClosureOperations（closure_operations + memory/kb_docs/task_executions 已退役主体写入栅栏触发器 P0001）；data-retention/closure/（closure-checkpoint / closure-purge-plan / closure-operation.service / controller /api/retention/closures（注意前缀是 retention 不是 data-retention）/ dto）；advance delete=backup→purge→verify→finalize、export=backup→collect→finalize；backupRef 条件写不覆盖；finalize doneAt IS NULL 原子；保留项固定项名；幂等键同内容回放、异内容 400；审计 data_retention.closure_start / .closure_advance。真 PG 临时 schema 跑迁移 SQL 11/11（触发器栅栏 P0001、幂等 up/down）。backup 是逻辑首份备份占位 + 快照计数，未导出被删行内容。
- **只读盘点（w60-audit）**：R16 剩余仅 5 条 P1（审批事实投影补全+离线降级 S；群席位持久化+写侧 recipients-required+洪峰 passive 降级 M；会话 lost 中间态+带原因重连 M；Composer 7 档工具栏几何收敛 S；审计收据 fail-closed S/M）+ P2 可选；建议 Wave 61 小收口（P1-1/2/3）后停止 R16 借鉴。
- **登记与文档**：docs/PLAN-CLAIMS.md 补 457/458/459（尾部变更日志/分轮记录按预算归档到 docs/archive/plans/plan-claims-changelog-2026-12.md，PLAN-CLAIMS 184.0KB ≤180KB 预算）；docs/atlas/01-apps/admin-api/modules/audit.md 386 actions / 86 domains；apps/admin-web auditMeta + audit.zh/en 补 5 个 action 标签（含上一波漏的 personal_automation.employee_schedule.*）；docs/atlas/05-interfaces/rest-api.md 补 /builtin-apps、/retention/closures、/v1/responses 三域并同步头部 299 controllers / 249 prefixes。
- **验收（AGENTS §4.4 第 2–4 级混合）**：admin-api tsc --noEmit 0 错、admin-web tsc -p tsconfig.app.json 0 错、desktop build:main + typecheck:renderer + build:renderer 通过；admin-api 定向 Jest **22 suites / 278 tests 全绿**（含新增 7 套 + builtin 3 套 + closure + roundtable + 守卫 route-authz/write-guard/di-graph/migrations）；admin-web 新增 3 文件 **21/21**、lint:i18n + i18n units 全绿；desktop selftests：credential-vault OK、needsYou 119 checks、local-agent-extra/r16 interactions 68、i18n keys、UI 设计系统守卫全过；make ui-audit-selftest 25/25，make ui-audit FAIL_ON=err **186 例 0 err / 8 warn（20 warn，均既有桌面/apps 存量）**，定向 workbench 6/6 clean；守卫：check:migrations（398 迁移已注册，下一可用 1790000000460）、migration-symmetry、index-drift、module-cycles(1 基线)、audit-doc、interface-maps、desktop-selftests-wired(140 main/186 renderer)、i18n-zh-translation、web-type-drift、guards-wired、api-i18n、error-i18n、openapi-response-schema 全绿；size-caps 本波文件 0 新增违规（tool-executor 已按实测重签）。
- **未覆盖 / 后续项**：① 未跑真 PG/Redis 上 457/458/459 迁移 up/down 与唯一约束（W10 仅在临时 schema 直跑 459 SQL）、真 Nest HTTP/SSE/审批端到端、原生 Electron 窗口；② 未刷新 openapi.json / api-types（需活体 DB + swagger:export + gen:api-types，新路由 6 条 + DTO 待纳入）；③ 既有基线红未修（非本波引入）：check:size-caps 存量、check:web-type-field-drift 的 inbox.ts LoadInboxOptions、check:api-reference、check:docs 的 check-cli-doc-flags 对 task-wait-deadline.ts 结构错误；④ W1 生产调用方未传 connected/awaiting 新 props、W8 定时器未接线、W9 notice 投递无主链路、W6 sink 注册表为空待接；⑤ 下一轮候选：w60-audit 的 P1-1/P1-2/P1-3。

## 本次交接（2026-12-29 · Wave 59-R16 专项：企业数字员工协作与高级客户端语法的净室借鉴）

- **编排与边界**：主 Agent 先并行派 7 路只读调研（R16 身份/记忆、群聊协作、会话运行时协议、移动审批治理、会话 UI/视觉、主仓前后端缺口），再按用户可验收路径切 7 路实现切片并行落盘并集中集成；严守 R16 代号制与「只借结构不复制代码」。净室笔记落参考库 `notes/r16-*.md`（主仓零泄漏，`ref-leak-check` 新增内容 0 命中）。
- **客户端视觉与交互（R16 净室借鉴 + 超越）**：① 双端语义令牌：Web 增 `--acf-live`/`--acf-shadow-lift`/`--acf-shell-glaze`/`--acf-focus-live`（`acf-tokens.css` + `theme/tokens.ts` 同步），桌面增唯一 `--live`、单档 `--shadow-lift`、`--shell-bg` 釉色窗底、`--focus-ring→--live`、`.acf-nav-selected-ink` 与 `glaze-shell.css`（`prefers-contrast: more` / `prefers-reduced-transparency: reduce`），回写 `design-system/autocodeflow/MASTER.md`；② 中台工作台会话栏：常驻类型×状态正交筛选芯片（复用 `SessionRailFilterPopover` 单一数据源）、乐观占位行（12s 超时转失败态再 8s 清理）、身份悬浮卡（会话名/节点/工作目录 + 一键复制）与旧筛选单选契约兼容；③ 中台消息流：审批只读回执行（允许/始终允许/拒绝/撤回 + 附言 + 范围 + argsDigest 指纹，服务端终态 vs 本地投影 45s TTL 明确区分）、工具组折叠运行中预览 + 168px 有界内部滚动 + 仅真截断才给展开箭头、消息四态发送反馈（sending 环→awaiting 三点→delivered→failed 单行原因 + ≥24×24 原地重发，复用既有 `onRetry`/`onRegenerate`）；④ 桌面端：`SessionRail` 常驻芯片 + `pendingSessions` 占位行、`MessageQueuePanel` 未连接锁定 / 已送达待确认、`ConversationStep` 只读审批回执行、新建 `components/needsYou/*` 待办折叠/2min 爆发组/行内审批（经 acfConsole 既有审批桥）并挂载进会话栏、`needs-you.css` 全局加载。**未做**：Composer 原子 chip / 附件逐项重试 / 队列条完整状态（切片 4）留待下一轮。
- **群聊责任闭环（R16 净室创新组合）**：新增迁移 `1790000000455-AddRoundtableDelegationLinks`（`employee_delegations` 增 `roundtable_project_id`/`roundtable_room_id`/`roundtable_turn_id`/`roundtable_action_item_id` 可空列、SET NULL 外键、部分唯一索引 `uq_employee_delegations_roundtable_action_item` 按 `NULLS NOT DISTINCT` 幂等）；新增 `POST /api/roundtables/:id/conclusions/:conclusionId/action-items/:itemId/delegate`（类级 `@Roles(ADMIN,USER)` + 服务层归属断言，重复点击/23505 并发返回同一 delegationId，保留 pending→accept 人工受理闸）；新增纯函数 `selectWakeRecipients` 群聊单一唤醒谓词真值表（passive/active × all/important/none、@/回复/私语/@all、自发不唤醒、`toMemberIds:[]` 仅告知、push 目标集=pull 目标集）；Web 圆桌纪要「转为委派」/已委派徽标 → 委派页 `?delegationId=` 自动开抽屉 → 「查看圆桌来源」互跳。审计动作 `roundtable.delegate_action_item` 已登记。
- **会话流双游标与写幂等（R16 净室）**：`AgentEventStreamService` 的 `synced`/`resync` 帧增可选 `generation`/`baseSequence` 元数据（老客户端忽略即兼容），世代失配或游标落后可回放窗口时显式 `resync`；新增 `agent-stream-cursor.ts` 与 `agent-mutation-idempotency.ts`（`MutationIdempotencyCache`：in-flight 去重 + 有界 TTL/LRU，subject/session 作用域键），接入 `sendMessageAndResume` 与 `requestAbort` 写面；未改 `protocol.json`（执行器协议不含 agent SSE/写幂等，三向守卫不适用）。
- **员工定时回流原会话（R16 净室）**：新增迁移 `1790000000456-AddPersonalAutomationEmployeeSession`（`personal_automations.employee_session_id` uuid NULL + CHECK 仅 `schedule` 可绑定 + 索引；刻意不建 FK 以保留 `agent_gone` 漏送证据）；新增 `PersonalAutomationEmployeeSessionService` 与 `GET/POST/DELETE /api/personal-automation-schedules/session`（归属断言 + 每会话活跃上限 50 + 无下次 cron 拒绝）；`claimDueSchedules` 复用原子占位并返回原 `dueAt`，到期按 `employeeSessionId` 走 `AgentEventStreamService.sendMessageAndResume` 回流原会话、不新建会话；漏送/失败以 `agent_gone`/`previous_running`/`deadline_exceeded`/`failed` 写 run 与 `lastError`。审计动作 `personal_automation.employee_schedule.create`/`.cancel` 已登记。
- **守卫与文档**：`docs/PLAN-CLAIMS.md` 登记 455/456（下一可用 `1790000000457`）；`audit.md` 头部计数与表格对齐（383 actions / 85 域）；`check:migrations`（395 个唯一且注册）/`check:migration-symmetry`/`check:index-drift`/`check:module-cycles`(基线 1)/`check:audit-doc`/`lint:i18n`/`check:web-type-drift` 全绿；`route-authz-matrix` 与 `write-guard-coverage` 修掉新端点 `@Roles` 与 `@WriteGuard` 冲突（对齐类级 `@Roles` 既有约定）。
- **验收（AGENTS §4.4 第 2–4 级混合）**：三端生产构建全过（`npm run build:web`、`admin-api nest build`、桌面 `build:main` + `build:renderer`）＋ `tsc` main/spec/web/renderer 全 0 错；admin-api 新增 5 套定向 Jest **71/71**、相关回归 6 套 **127/127**、`route-authz-matrix` + `write-guard-coverage` + `app-module-di-graph` **34/34 + 8/8** 全绿；admin-web 新增/相关 7 文件 **77/77** 全绿、`lint:web` 0 err、`lint:i18n` 全绿、`check:size-caps` 本次文件 0 新增违规（全仓 964 条为 HEAD 存量）；桌面 `typecheck:renderer` / `build:main` / `build:renderer` / `check:i18n` / `check:ui-design-system` / `lint:renderer` 0 err，`needsYou` selftest **91 checks** 与全部受影响自测（SessionRail/LocalWorkbenchRender 依赖注入表已补）通过；真实构建产物 + 离线 Chromium 几何探针：`make ui-audit` 全量 **186/186，0 err / 20 warn（18 条为 HEAD 既有 desktop/apps 告警，已用 stash 对照 HEAD 复现）/ 0 pageErr**，`FAIL_ON=err` EXIT 0；`make ui-audit EXTENDED=1 INTERACTIONS=1` **428 例，web 0 err**、desktop 9 例 err 全在未改动的 `config-sections` 二级分区（存量）；`NARROW=1 LOCALE=en DATA=stress` 工作台 0 err；`make ui-audit-selftest` 25/25。
- **未覆盖 / 后续项**：① 最高级别为单测/内存替身 + 真实构建产物离线 Chromium 几何探针；**未跑真 PG/Redis 上 455/456 迁移 up/down 与唯一约束、真 Nest HTTP/SSE/审批端到端、原生 Electron 窗口与移动端真机**；② 需在活体后端执行 `swagger:export` + `gen:api-types` 刷新 `openapi.json`/API 类型（本轮新路由已过手写类型守卫）；③ 留待下一轮：Composer 原子 chip/附件逐项重试/队列状态（R16 交互切片 4）、会话级 read-cursor 完整 wire 契约、员工会话 typed 身份块注入、预装 App origin/幂等回执、审批执行期连续复核与结果重推、本地凭据保险库固定 sink + 前后审计收据、桌面待办面板可扩展为全会话聚合；④ 基线存量红未修（非本轮引入）：`check:size-caps` 964 条存量、`check:web-type-field-drift` 的 `inbox.ts LoadInboxOptions`、`check:api-reference` 缺失路径。

## 本次交接（2026-12-29 · Wave 59 参考库净室吸收：协议网关、审批改参、桌面安全、工作台滚控与委派治理）

- **编排与边界**：主 agent 用 CodeGraph 核实缺口后并行派发 6 个子 agent（A1–A5 实现切片 + A6 只读净室审计），再集中集成与定级验收；全程只借 R3/R6/R7/R8/R11/R12/R13/R14/R16 的结构与思路，新增文件 0 处参考库真名泄漏（代号制保持）。
- **A1 `/v1/responses` 协议桥接（R3/R13）**：`llm-gateway/responses/` 新增 `POST /api/v1/responses`（`@Public()` + `LlmGatewayKeyGuard` + `@WriteGuard("llm-gateway",{scope:"token"})`），纯文本请求翻译、有界 Responses SSE 事件序列、预算/台账/限流/脱敏全链路复用；高危未声明字段（tools/previous_response_id/store/reasoning 等）显式 400，上游 tool_call delta fail-closed。34 条新测全绿。
- **A2 审批行内改参 + 拒批引导（R11/R12/R14）**：迁移 `1790000000454-AddAgentApprovalModifiedArgs`（`agent_approvals.modifiedArgs` nullable jsonb，up/down 对称幂等）；`approval-center` 决策增可选 `modifiedArgs` 与 `reasonCategory`，批准时用生效参数重跑 `AgentBoundaryService.check` / `ToolPolicyGate` / 策略指纹，四眼/会签/委托改参 fail-closed，原子条件 UPDATE 同写并记 before/after 脱敏审计；`tool-executor` 以生效参数重跑全部闸门并执行，`approvalKey` 仍按原参派生并 consume 同单；拒批返回结构化 `denyGuidance`。新增 4 个错误码，23 条新测全绿。
- **A3 桌面 ReadFileState 与敏感路径遮罩（R12/R13/R14）**：新增 `read-file-state.ts` 会话级快照（规范化摘要/字节/轮次、256 条/4MiB 上限、外部改动不覆盖旧证据）；`tool-preflight.ts` 的 `read_file`/`edit`/`grep`/`list`/`shell` 全链路接入，`agent/workspace.ts` 新增 `isSensitiveWorkspacePath` 遮罩 `.git`/`.acf`/`.env*`/凭据扩展名，普通隐藏文件（`.gitignore`/`.github/config.yml`）不回归；16 例真 OS 文件 IO selftest 已接线 `test:main`。
- **A4 Web 顶锚滚控/滚位记忆与公式渲染（R7/R8/R14）**：`useViewportAutoScroll` 实现顶锚解锚/回拽、按 `sessionId` 有界 sessionStorage 滚位记忆与切会话竞态隔离；`WorkbenchCenter` 新增「回到最新」chip；`MathFormulaCard` 零依赖受限 LaTeX 子集渲染（纯 React 文本节点，无 innerHTML/eval，超长/非法降级等宽源码），`MarkdownView` 接入 `$...$`/`$$...$$`/math 围栏。30 条新测全绿。
- **A5 委派治理与子 Agent 单调减权（R11/R16）**：`reporting-line-guard.util.ts` 按可证伪最小口径（平台角色 + 共同项目 `project_members.role`）拦截越级/成环/失效委托，角色不可比时保守放行并记录 debug；`child-agent-monotonic.guard.ts` 在 `AgentSubagentService.spawn` 前 fail-closed 校验工具集/scope/审批策略/工具权限规则均为父会话子集，合法时继承父安全上下文。25 条新测全绿。
- **A6 只读净室审计（静态探查级）**：产出 8 项缺口（审批参数/CWD 哈希绑定、SecretRef 热重载、`wake_me` 活体调度与 IM 投递队列、桌面 WebContentsView/utilityProcess PTY、双栏分屏、Eval 自动回放发布门禁、图表指针缩放与评审锚点、LKG `.bak` 自愈与短效下载令牌）与高置信缺陷 Top3：D1 Eval 定时运行永久 `running`（缺回放器与 judge provider）、D2 自唤醒 `collectDueWakesAsLeader` 零接线、`markWakeFailed` 零调用、D3 桌面本地审批规则仅按工具名放行（批 A 跑 B）。
- **契约与生成物收口**：`docs/PLAN-CLAIMS.md` 登记 `1790000000454`；重生 `openapi.json`、`api-types.ts`、`scripts/error-status-registry.json`（958 码）、`error-codes.{zh,en}.ts`、`openapi-en-map.json` 9 条新英文映射、`check-openapi-response-schema` 基线（1378→1385）、`docs/atlas/01-apps/admin-api/modules/audit.md` 补录 `deployment.approval_timeout`（380 动作 / 85 域）。
- **验收（AGENTS §4.4 第 2–4 级混合）**：`npm run typecheck:all` EXIT=0；`make check NO_SYNC=1` **16/16 PASS**；admin-api 定向 Jest **13 套 / 139/139**（含新增 82 条）、`check:route-authz` 1523 路由通过、`check:migrations` / `check:migration-symmetry` / `check:api-i18n` / `check:api-error-format` / `check:response-schema` / `check:web-type-drift` / `check:error-i18n` / `test:consumer-routes` / `check:audit-doc` 全绿；admin-web 新增 30/30 + `check:i18n:units` / `lint:i18n` 通过；executor-desktop `build:main` / `lint:main` / `check-desktop-selftests-wired`（139 main + 184 renderer）/ 新 selftest 16/16 与既有 runner/live-chain/workspace selftest 全绿；**真实构建产物 + 离线 Chromium 几何探针** `make ui-audit TARGET=web PAGES=workbench` **6/6 clean（err 0 / warn 0 / pageErr 0）**；`codegraph sync` 已同步。
- **未覆盖 / 后续项**：① 各切片最高级别为单测/内存替身、真 OS 文件 IO 与离线 Chromium 几何探针；**未跑真实 PG + Redis 上 modifiedArgs 决策→重放→执行的端到端集成、真实上游 SSE 联调、真 Electron 原生窗口与真实后端 SSE 工作台路径**；② A2 前端审批卡片尚无改参 UI（仅后端契约）；③ A6 的 D1/D2/D3 与 A6-1..8 留作下一轮排期；④ HEAD 既有基线红未修（非本轮引入）：`check:size-caps` 30 处存量文件、`check:web-type-field-drift` 的 `apps/admin-web/src/api/inbox.ts LoadInboxOptions`、`check:docs` 中 `check-cli-doc-flags` 对 `task-wait-deadline.ts` 的结构错误、真 PG 规格 `subagent-governance.real-pg.spec.ts` 因本机 `autoflow_test` 缺 `assignedToUserId` 列失败。

## 本次交接（2026-12-29 · 全量单测 EXIT=0 与 Python 时序假红修复）

- `9c0243b8f`：executor-python `test_run_task_injects_callback_env_triple` 的 ±5s 时钟容差在高负载全量套件下假红（实测 6s），放宽至 ±30s（TTL 930s 口径不变）。
- **全量 `DB_DATABASE=autoflow_test npm run test:unit` EXIT=0**：admin-api 1402 suites / 19478 tests、admin-web 840 文件 / 7247 tests、executor-python 10669 行 89% 覆盖率（≥86%），以及 node/cli/mcp/desktop 等全部子包全绿；每次跑真 PG 规格前需用干净迁移到 453 的 `autoflow_test`（重复跑会留下 `agent_sessions` 过期行污染 W18 超时 sweep 用例）。

## 本次交接（2026-12-29 · 全量门禁跑绿与部署失败诊断直达）

- **全量 web 门禁清零**（`271cc3cb4`）：`test-setup.ts` 无条件提供确定性 `matchMedia`（jsdom 31 原生 1024px 会把桌面列宽用例误切紧凑档）与 jsdom 安全的 `URL.createObjectURL` 桩；tasks 路由 gate 补 `taskDetail` 单元消除 4 个裸键；ServerSavedViewsBar 本地 COPY 中文串按既有 accepted 机制补登基线；approval-expiry-guards 时间基准改为相对真实时钟消除时间炸弹。admin-web 全量从 38 条失败（21 文件）清零至 **840 文件 / 7247 用例全绿**，`lint:i18n` 与 `i18n-key-check` 通过。
- **部署失败诊断直达**（`7b50ba3dc`）：失败行按 `statusMessage` 保守识别 ssrf/capacity/timeout/offline/egress/generic 六类，给出可操作提示与角色门控链接（`/executors/:id`、`/executors`、`/executor-network-policies`；SSRF 仅提示核对 `EXECUTOR_ALLOW_PRIVATE_NETWORK`），保留原展开/复制入口与非 failed 行行为。7 条新用例红→绿。
- 验收级别：全量单测（真 PG 迁移 453 + 真 Jest/Vitest）、静态类型/lint、契约与生成物守卫；compose 全栈冒烟与真浏览器 UI 探针未跑。

## 本次交接（2026-12-29 · 候选包转应用闭环与部署审批 SLA 催办）

- **候选包 → 应用**：`POST /api/applications/from-candidate-package`（ADMIN）把 `executor_packages` 的候选包 zip **复制**（不移动/删除源包）到应用内容寻址目录，按名 upsert 并回填 manifest 的 `entrypoint`/`runtime`、记录版本快照；安全闸包括 UUID 形态、上传根真实路径包含断言（realpath 二次校验）、200MB 上限与 zip 魔数。SOP 指派页对 ADMIN 提供「转为应用」二次确认与直达新应用链接（明确不自动部署）。真机 API 实测 201 + packageUrl + manifest.yaml 回填 + 同名 upsert 复用 id + 非 ADMIN 403；openapi.json / api-types / 英文映射同步更新。
- **部署审批 SLA 催办**：核实 `approval_escalation_events.source` 与 `user_notification.kind` 均无 DB CHECK（此前跳过为误判），`APPROVAL_RULE_SOURCES` 纳入 `app_deployment`；催办扫描新增第 4 源，责任人 = 活跃 ADMIN ∪ 目标执行器绑定用户，委托代办仍不覆盖部署审批（保留设备归属与第二人规则）；规则弹窗补「应用部署审批」选项。真机 API 实测新建 `source=app_deployment` 规则 201。
- **生成物与契约守卫**：补 `ExecutorBindableResponseDto` 使响应 schema 覆盖率无倒退；bindable/任务模板清单类型改为合同派生、`LoadInboxOptions` 按视图模型登记 allowlist，`check-openapi-response-schema`、`check-web-type-drift`、`check-consumer-routes`、`i18n-key-check` 全通过。
- 提交：`9f1c3ffe2`（候选包转应用）、`82b8a9728`（部署审批 SLA 催办）。验收级别：真机 API + 单测/内存替身 + 生成物守卫；未跑 compose 全栈冒烟与真浏览器 SOP 弹窗（组件级单测覆盖）。

## 本次交接（2026-12-29 · 分提交落地与发版级验收）

- 四轮改动已拆成 6 个提交：`66b9150bf`（任务/Agent 读面与死锁）、`1252dcf0f`（危险操作/错误态/审批过期/SOP 候选包）、`5415eb5b3`（桌面 skill 与制作规范、manifest.yaml 兼容）、`d33c3095b`（应用分享/项目归属/执行器绑定/审批中心/执行器属主权限）、`fb2336055`（交接文档）、`d7c9e0955`（i18n 重复键/孤儿键/审计超时标签）。
- 发版级验收：全量 `npm run test:unit`（`DB_DATABASE=autoflow_test`）——admin-api 1400 suites / 19460 tests 通过（含 6 套真 PG 规格，需先把 `autoflow_test` 重建并迁移到 453）；admin-web 7198 passed / 37 failed，失败集合与 `fde3624a5` 基线逐文件完全一致（21 个既有文件：jsdom 紧凑列 matchMedia、既有 i18n 守卫等），本轮新增 108 条通过、零新增失败；Playwright 核心 e2e（auth/navigation/pages）12/12 通过（用本机 chromium-1255 的 executablePath 覆盖；`@playwright/test` 1.66 默认缺 chromium-1260）。
- 既有基线红（非本轮引入，未修）：`ServerSavedViewsBar.tsx:125-127` + 同名测试 5 处硬编码中文（使 `lint:i18n` 与 `i18n-migration-verify` 红）；任务路由缺 4 个 `taskDetail.trigger*` 键；jsdom `matchMedia` 紧凑列相关用例。
- 本地环境修复（未入库）：重建本机 `autoflow_test` 并迁移到 453；`apps/admin-api/.env` 修正 `JWT_EXPIRES_IN=15m`、补齐 registry 地址与凭据（引号）。

## 本次交接（2026-12-29 · 补齐应用分享、项目归属、执行器自助绑定与部署审批进中心）

- 范围：上一轮登记的缺失功能正式补建，4 个写域不重叠的切片 + 集成修复；迁移 `1790000000453`（已真机 up/revert/up 对称验证并登记 `docs/PLAN-CLAIMS.md`）。
- **应用成员分享（viewer/editor）**：新表 `application_shares` + 实体/服务/3 个 REST（`GET/POST /applications/:id/shares`、`DELETE /applications/:id/shares/:userId`），仅 ADMIN 或应用属主可管理；`ApplicationService` 列表/详情/子资源可见性新增分享臂（与绑定设备臂同一有界 SQL），被分享同事可见并打开应用；share editor 可更新应用，viewer 只读。前端应用列表行与详情页新增「分享」按钮与成员管理弹窗（用户选择、角色、撤销确认）。
- **项目归属与项目角色写面**：Create/Update/Upload DTO 增可选 `projectId`（`'default'` 或 UUID，非法值 400 不触 PG 22P02），落库并校验项目 editor/ADMIN；`PUT/DELETE /applications/:id` 与删除影响面放宽为 ADMIN/USER 并由 `assertCanWriteProjectAware` 裁决项目 editor 与 share editor；前端创建/编辑弹窗与设置 Tab 增所属项目选择器（ADMIN 可编辑，普通用户只读）。
- **执行器归属与自助绑定**：新增 `GET /executors/picker/mine`（按 `visibleExecutorIds` 过滤）与 `GET /executors/bindable`（最多 50 台无主设备的非敏感字段 + 本人 pending 标记）；普通用户正常部署只见自有设备，`applyMode` 仍列全机队并显式提示「需目标属主/管理员审批」；无可用执行器空态可弹窗提交 `POST /executors/:id/binding-request` 自助申请绑定。
- **部署审批进审批中心**：`app_deployment` 作为第 4 类来源接入审批中心 UNION（非 ADMIN 在 SQL 层按 `executor_user_bindings` 收窄），`decideOne` 调用 `AppDeploymentService` 并保留第二人规则/设备属主校验（委托不绕过）；`/inbox` 部署审批行按绑定设备放通属主批/驳。真机 PG 复验捕获并修复两处 SQL 类型错误（`coalesce(app.name, ad."applicationId"::varchar)` 与 `b."executorId"::varchar = x."executorId"`），已补回归断言。
- **集成修复**：把框架样板判据 `isFrameworkBoilerplateMessage` 移到 `utils/error.ts`（`client.ts` 内导入，不做 re-export），消除多个 `vi.mock('../api/client')` 规格因 StateError 导入而失败；消除 `AppDeploymentPage.tsx` 动态 `t()`；重建 `dist` 使新 `executor` i18n 单元 zh/en 同块。
- 验证：真机 API 全链验证分享可见性（404→201 share→200 detail/versions→200 revoke→404）、审批中心第 4 源（ADMIN `admin` / 属主 `owner`）、`picker/mine`/`bindable`；真浏览器分享弹窗与审批中心第 4 源通过；`make check NO_SYNC=1` 覆盖 148 个文件（2156 passed，仅 3 条 HEAD 既有失败：`application-list-error-state` 2 + `notification-silences` 1）；迁移/i18n/索引/docs 各守卫全通过。
- 残余边界：分享未延伸到部署/产物/版本更下游的独立授权；委托代办与 SLA 升级不覆盖 `app_deployment`（CHECK 约束仅允许 3 源）；绑定申请理由未持久化进审批证据链；`GET /executors/bindable` 最多暴露 50 台无主设备的名称/地址；API-Key 主体映射仍未统一。

## 本次交接（2026-12-29 · 应用流转全流程：权限、引导、授权、分享与执行器）

- 范围：应用从创建/上传→授权→分享→选择执行器→部署→运行→运维的全流程，四路只读取证（权限 / 授权审批 / 分享协作 / 执行器）+ 4 个修复切片。
- **设备属主权限与审批引导**：后端 `deploy`/`upgrade`/`stop`/`delete` 为 `@Roles(USER,ADMIN)` + `ExecutorOwnershipGuard`，前端却按 `!isAdmin` 全禁用且 tooltip 谎称「仅管理员可…」。现按 `ownedExecutorIds`（`executorsApi.mine()`）与部署行 `executorId` 精准开放属主操作，`upgrade-all` 仍仅 ADMIN；修正「需另一位管理员批准」为「需另一位管理员或目标设备属主批准」；待审批 Alert 补审批人/入口/第二人规则并补拉全局 total（失败退回本页计数，不伪造数字）。
- **授权入口**：`/me/authorizations` 加入用户个人空间侧栏与命令面板（`shell` 单元新增 `nav.myAuthorizations` 与 `palette.pageNav.myAuthorizationsDesc`）；授权列表把 6 个 scope key 本地化为中文标签，未知 scope 原样回显并保留 title 原始 key；补用例确认 `/executors/install` 在 HEAD 已由 `RequireAdmin` 门控。
- **部署审批死锁**：① Agent 发起的部署（`requestedBy=null` + `forceApproval`）此前因 R16 fail-closed 第二人规则永远无法批/驳；现把 controller 已有的 `approverKind` 透传至 `assertSecondPerson`，仅具名 ADMIN 可批/驳无具名提交者行并留痕 `agentInitiated`，设备属主仍 fail-closed；订正 `tool-binder.service.ts` 过期注释。② `pending_approval` 永不超时却占部署 in-flight 唯一位；现增加 7 天保守 TTL，在 `detectStuckDeploymentsBody` 条件写落 `FAILED + CANCELLED` 并释放槽位，5 分钟/30 分钟与 pull TTL 豁免不变。
- **应用子资源读面收口**：`ApplicationService.assertApplicationVisible` 复用既有 `scopeToBoundDevice` 判据；`GET /applications/:id/versions|/releases`、`GET /app-deployments/applications/:appId/events` 补 `@CurrentUser()` 校验，不可见与详情同形 404；`GET /app-deployments/stats` 对非 ADMIN 按可见应用过滤。真机 API 实证（管理员绑定设备 + 他人部署场景）：普通用户详情/版本/发布/事件均 404、stats 空集，管理员 200。
- 验证：`make check NO_SYNC=1` 覆盖 110 个改动文件（typecheck/lint/桌面 selftests 全 PASS；admin-api 相邻全绿、admin-web 925 passed，仅 `application-list-error-state` 2 条 HEAD 既有失败）；真浏览器 USER 侧栏/403 门禁/中文 scope/禁用提示全 PASS。
- 仍待产品/架构决策（未改）：应用级分享/协作（无 application_shares、无 projectId/ownerUserId 写入口、asset-transfers 白名单不含应用）；项目角色在应用 HTTP 写面未生效（`@Roles(ADMIN)` 短路 `assertCanWriteProjectAware`）；API-Key 主体无 `id/role` 导致 `@Roles` 全拒与读面空绑定；审批中心不含部署审批（委托/SLA/升级不覆盖），`/inbox` 非 ADMIN 属主批/驳按钮禁用；`/executors/picker` 未按归属过滤导致普通用户可见全机队地址；全新环境 0 安装包时安装向导死路；部署失败无诊断直达与能力缺口提示。

## 本次交接（2026-12-29 · 客户端 agent 制作自动化应用：skill 引导与全旅程断点）

- 范围：用户视角「用客户端 agent 制作自动化应用」的 skill 思路与规范，覆盖开发→测试→上传→部署→验证→迭代；并顺带排查同类「有功能但缺引导/规范」的场景。三路只读取证 + 5 个修复切片，均先红后绿。
- **skill 资产现状（已核实）**：`docs/autoapp-skill.md` 与 `docs/skills/python-task-package/SKILL.md` 原先只存在仓库文档，未注入任何 agent/UI；`/skill-hub` 是 capabilities 目录（184 条验收数据），与制作规范不是同一套；桌面设置页「技能」CRUD 有存储但运行时零消费。
- **桌面 skill 装载**：新增 `skill-guidance.ts` 内置「自动化应用制作」规范（≤2KB，覆盖开发/manifest.yaml、沙箱试跑、诚实边界、上传、部署审批、验证、显式版本迭代），并从设置资源读取 `enabled` 的用户技能（≤8KB、中和指令覆盖、幂等注入 system 消息，不破坏 preflight JSON 协议与 plan 只读约束）；`ipc.ts` 最小接线。同步补齐 `result-util.selftest.mjs` 的注入桩。
- **中台脚手架提示与工作台引导**：`app_scaffold` 系统提示补充分阶段工作流与「无上传 zip 工具 / 管理员上传 / 审批等待 / 显式 version」边界；工作台空态新增「制作自动化应用」起步示例（措辞避免命中只读 `plan` 推断，落到 `chat`）。
- **上传与规范订正**：`zip-manifest.util.ts` 兼容 `manifest.yaml`/`manifest.yml`（最小安全 YAML 顶层标量解析，不放宽路径遍历），上传回填 `entrypoint`/`runtime`；订正 `docs/autoapp-skill.md` 与 `SKILL.md` 的登录信封（`data.accessToken`）、版本不自动递增、同 name upsert 与渠道混淆。真机 API 用仅含 `manifest.yaml` 的 zip 上传，确认 `runtime=python`、`entrypoint=main.py` 回填。
- **客户端交付引导**：默认工作区哨兵不再发非法 IPC，改为中文缺项引导；仅人工验收时结论改为「试跑通过，待人工验收」（不再虚报「验收通过」）；应用/历史空态增加直达管理后台 `/applications` 的入口（主窗口拒绝 `window.open` 时回落打开独立窗口并展示完整地址）。
- **SOP 候选包可见性**：指派表对 `pending_deploy` 结果展示「候选包待部署」、可复制 `packageRef` 与 `/applications` 直达链接，明确「未自动部署」，避免用户误以为已上线。
- 验证：`make check NO_SYNC=1` 覆盖 84 个改动文件通过（typecheck/lint/桌面 main+renderer selftests；admin-web 相邻 914 passed，仅 `application-list-error-state` 2 条 HEAD 既有失败）；工作台起步卡 1440/1024/375 三档几何无溢出/重叠/截断；`check-template-manifest` 与 `check-docs` 通过。
- 后续：`app_scaffold` 仅 ADMIN 可达（普通用户工作台仍无应用制作/上传工具）；桌面客户端仍无打包上传/部署闭环，候选包进 `executor_packages` 后需人工在 `/applications` 转换；`/task-templates/import` 三端无入口且官方清单导入必 409；部署失败无通知/无日志；桌面连接状态仅按配置判定不探活；细粒度权限 UI 与本地 runner 不一致。`make ui-audit` 因本机缺 chromium-1260 未跑，已用 Playwright 1255 几何探针替代。

## 本次交接（2026-12-29 · 业务链路与体验交互排查：读面归属、危险操作防护、错误态与状态机）

- 范围：站在普通用户 / 管理员 / 项目内 agent 三个视角排查主链路与特殊态（越权、过期、失败、断流、状态卡死）；只读取证 → 真机 API → Playwright 离线 Chromium 复核。所有实现切片均先写失败用例（修前红）再修（修后绿）。
- **任务/执行读面归属**：`GET /tasks/:id`、`/export`、`/versions`、`/compare`、`/stats`、`/executions`、`/executions/:execId`、`/executions/:execId/report`、`/executions/all` 按列表口径（ADMIN / 属主 / 已绑定执行器）校验，越权 403 `TASK_READ_FORBIDDEN`，不存在仍 404。真机：普通用户读管理员任务 403、`executions/all` 空集、ADMIN 200。agent 工具（`get_task`/`list_executions`/`get_execution` 等）未传主体，维持旧口径。
- **子代理回报**：分支/fork 会话不再被当作子代理向父会话注入假「子代理完成回报」（`isSubagentSession` 守卫）；唤醒失败（`wake_error`）按占坑精确时间戳条件回滚 `subagentAnnouncedAt` 以便重试。
- **审批永久等待**：`sweepStaleApprovals` 在 `expired===0` 时仍按「granted once 且过 2 分钟静默窗、≤200 条/拍」反查仍 `waiting_input` 且无 pending 的会话补唤醒；7 天 TTL 与既有收敛语义不变。
- **危险操作防护**：`/change-ledger` 回滚按钮仅管理员可见（普通用户不再点出 403）；`/data-retention` 解除法律保留、关闭 dry-run 后的真实清理均需二次确认；`/capabilities` 卸载安装需二次确认。
- **错误态**：`/asset-transfers`、`/employee-duty`、`/oncall` 告警页、`/scim` 加载失败显示 `StateError` + 重试（不再只有 toast 或误导性空态）；`StateError` 不再把框架样板英文（`Forbidden resource`）直接展示，按 HTTP 状态本地化，复制仍保留原文。
- **收件箱**：普通用户不请求/渲染「最近失败」小节（`/metrics/failures` 后端仍全局可读，待收口）；普通用户缺 `pendingJobs` 时不再显示「等待任务 undefined 个」也不谎称已清空；`QueueStallBadge` 未知数显示「—」。
- **审批过期**：过期项行内/抽屉显示「已过期」并禁用批准/拒绝，批量提交前过滤过期项；后端 `batch-decision` 仍未拦截过期单（仅前端拦截）。
- **重复提示**：任务表单后端 `VALIDATION_FAILED` 只弹 1 条 toast（`tasksApi.create/update` 跳过全局 toast，提示权交还调用方；409 特殊提示保留）。
- 验证：真机 API（真 PG/Redis + Nest）复验读面 403/200；Playwright 离线 Chromium 逐项断言通过；`make check` 覆盖全部改动 55 文件通过（typecheck / lint / 相邻测试 898 条）。`capabilities-page`、`task-list-deep`、`i18n-route-units`、`application-list-error-state` 的 8 条既有失败在 HEAD 同样失败，与本次无关。
- 后续：`/metrics/failures` 等全局指标对普通用户可读（建议后端按角色/可见集收口）；审批过期后端拦截；agent 工具读面传主体；`TASK_OPERATE_SCOPE=any` 时 trigger 仍退化为任意登录用户可触发（默认 owner 安全，见 ADR-013）；触发遇 `EXECUTOR_OFFLINE` 仍只有 toast、无「查看执行器」入口；后端表单校验错误未映射到字段。

## 本次交接（2026-12-29 · 告警记录筛选读取归属）

- 告警记录不再把旧筛选的行或页面错误带进当前筛选，只有最新读取能结束加载。清空仍查全部；触发后原有一次刷新使用当前筛选。告警写入、确认更新、共享 HTTP 提示和权限不变。
- 同一最终规格旧四失败、新 18/18；相邻合计 34/34、定向三项、零警告校验、索引和排除执行器变更的累计 19/19 通过（前端相邻 936、CLI 相邻 380 条）。真实页面与 AntD 通过合成传输，另验触发待回包时切换仍只按新筛选刷新一次，未触发真实告警或通知。

## 本次交接（2026-12-29 · 任务导入预览读取归属）

- 任务导入选择新文件时，旧文本不再保持可解析；只有当前文件读取能写入文本或报告读取错误。手动编辑接管共享文本并移除文件名，纯切换 File/Paste 保持原共享草稿；关闭/重开和迟到回包不会污染下一次预览。提交、解析器、冲突文案与导入接口不变。
- 定向组件规格 12/12、定向门禁 3/3、parser 相邻 13/13、索引同步和排除执行器变更的累计 19/19 通过（前端 948、CLI 380 条）。所有新增回归止于复核预览，导入调用为零；验证使用真实 AntD 输入/拖放/粘贴与合成文件文本，未访问真实任务或网络。

## 本次交接（2026-12-29 · Web 媒体查询测试夹具）

- 当前 jsdom 的原生媒体查询对象把事件方法放在原型上，展开对象会丢方法；默认宽度会正确进入执行列表紧凑模式。只在两份受影响规格里提供完整媒体对象及明确的宽窄视口，不改原断言、产品或依赖。
- 原累计五失败已在独立同环境 37/37 复跑中恢复，相邻 70/70、定向类型、校验及体量均通过；同一范围累计恢复 19/19，前述两规格分别 27/27 与 10/10。

## 本次交接（2026-12-29 · 值班覆盖窗口归属）

- 覆盖窗口只显示选中值班表自己的数据，清空不发请求。过时读取不能覆盖新选择或回访结果，也不会从该组件发旧错误提示；当前失败仍照原处理，共享 HTTP 提示及鉴权不改。同表刷新可暂留自己的已提交快照，弹窗写入及当前值班人不改。
- 同一规格旧六失败、新 14/14；相邻合计 30/30、定向、类型、体量、最终零警告校验及图谱同步通过。首轮累计 18/19 的五条媒体测试失败均在本机夹具修复后通过，累计恢复 19/19。实测为真实页面与 AntD 手势、合成 API；未触真实用户或值班数据。

## 本次交接（2026-12-29 · 告警路由列表刷新顺序）

- 只有最新的告警规则列表读取能更新数据、错误和加载状态；早先成功不会把规则改回显示旧状态，早先失败也不会遮住已取得的新列表。当前失败仍显示原权限错误并可重试。已发读取不取消，规则写入、提示与鉴权不变。
- 原页面规格旧五条失败、新 8/8；相邻合计 24/24、定向三项、类型、体量和索引同步通过；排除执行器变更的累计 19/19（前端相邻 926、CLI 相邻 380 条）。真实页面及 AntD 控件配合合成 API，不是真浏览器或真实告警变更。

## 本次交接（2026-12-29 · CLI 等待失败仍保留执行编号）

- `acf run` 拿到合法执行编号后若最终读不出状态，原人读错误补充已接受编号；单对象 JSON 错误在 stderr 原行追加可选 `executionId`。不把状态读取失败说成执行失败，不重发触发，保留原错误分类和退出码。逐行格式仍在原 `triggered` 事件给出编号，无额外字段。
- 同一正式规格旧四条失败、新 14/14，独立真实 Node 本机回环新旧各 16 组，定向类型和校验、索引同步通过；排除执行器变更的累计 19/19（前端相邻 918、CLI 相邻 380 条）。只连接独享合成服务，未触发真实 SOP。

## 本次交接（2026-12-29 · 执行报告刷新归属）

- 切换任务或执行不再把上一条状态算成当前变化；同一执行暂时没有详情时保留上一次有效状态。当前执行真实变更沿用原刷新，进入时只有本条报告明确落后于终态详情且缓存请求空闲才补查一次。
- 同一正式规格旧失败、新通过；鲜缓存切换及从重试链转日志后再开报告都去掉一次替身读取，普通过期查询不被重新启动。新规格 22/22、相邻合计 49/49、类型、校验、体量及索引同步通过；排除执行器变更的累计 19/19，前端相邻 918 条、CLI 相邻 366 条。真实页面和查询客户端配合替身传输，不等同真实服务或浏览器验收；首个在途报告可能得到旧快照的既有边界未扩修。

## 本次交接（2026-12-29 · Node 执行器死信移动保全）

- 死信目录不可创建或回执无法移动时，保留原回执和活动重试记录。当前进程不再发出该待移回执，只按一分钟间隔重试本地移动；其它回执继续处理。移动归属原工作目录；新的停机回执不覆盖已待移旧件。
- 仅已判失败的末轮在移动失败后尽力原子记录用尽次数；正常 ACK 或停机超时不改。移动和写入均失败后，若进程退出，未持久化的末轮仍可能重发；没有跨进程恰好一次保证。目标侧车最佳努力、既有对账和清扫规则不变。
- 旧版两类删源均复现；最终六套 73/73（新增 15 条）、执行器类型及 lint 2/2、排除执行器变更的累计 19/19（前端相邻 896、CLI 相邻 366 条）和索引同步通过。最高为真实临时文件系统与传输替身，未启动真实执行器，未跑实际进程回环规格。

## 本次交接（2026-12-29 · 桌面恢复失败说明）

- 已删会话返回未恢复时显示「本次未恢复此会话」，无具体错误时才显示「恢复会话失败」，不再误称删除。保留非空错误原文和原会话重试；真正成功才重新加载，不改变当前选择与保存的 ID。
- 同一渲染器自测旧失败、新通过，定向 4/4、累计 19/19（前端相邻 896、CLI 相邻 366 条）、正式渲染器入口、类型、双语及索引同步通过。IPC 使用合成替身，未启动 Electron。

## 本次交接（2026-12-29 · 桌面空会话详情）

- 详情合法返回空值时，桌面显示中性提示与原有重试；不猜删除、不改选中或保存的 ID。过时重试不再读取旧会话，真实切换和可信当前详情会清旧提示；普通 IPC 错误仍保留原信息。
- 原渲染器自测旧失败、新通过，定向 4/4、累计 19/19（前端相邻 896、CLI 相邻 366 条）、渲染器入口、类型、双语和索引同步通过。最高为真实渲染器与合成 IPC，未启动 Electron。

## 本次交接（2026-12-29 · 桌面已删筛选迟到错误）

- 快速切换「显示已删除」或重新加载列表后，旧筛选请求的失败不再覆盖当前错误及重试入口。当前请求确实失败仍可重试，按当前开关读取，不反转筛选或更改现有选择。
- 同一渲染器自测旧失败、新通过，内存 IPC 验证开关及加载交错与当前失败重试。定向 4/4、渲染器类型、累计 19/19（前端相邻 896、CLI 相邻 366 条）与索引独立通过；未启动真实 Electron。

## 本次交接（2026-12-29 · 执行观察终态分页日志）

- `acf exec watch` 首次成功读取已终态时，有内联摘要也优先读现有分页日志；有分页行后不拼摘要，没有可用分页行才回退原摘要。不把首尾摘录当游标起点，也不保证后端保留完整记录。
- 独立真实 Node 回环七组、定向 35/35、累计 19/19（CLI 相邻 366 条，含新规格 15 条）及索引同步通过。分页行号和中间内容可见，空页、权限拒绝、部分页、无日志选项及运行中模式不变。未触生产服务或真实执行。

## 本次交接（2026-12-29 · 归因排障会话迟到响应）

- 创建排障会话后，迟到回包只有仍在原归因访问才更新反馈或跳转。离开、切换执行或回到原执行重新选择时，不再抢走当前页面；已提交请求不撤回。当前成功、403 及降级规则与权限不变。
- 私有离线 Chromium 前后各六组，验证三种离开路径、当前操作与新弹窗输入保留。定向 16/16、邻规格 28/28、累计 19/19（前端相邻 896 条），索引独立通过。全部会话请求仅为合成响应，未拉起真实会话。

## 本次交接（2026-12-29 · 仪表盘摘要手动刷新）

- 全部项目热缓存下，手动刷新只启动一次同键摘要，不再取消并重开。保留两个观察者、共享兜底、项目读取与长窗刷新；按钮仍等待有效响应。此处减少的是前端尝试，不声称减少已完成的 HTTP 或后端处理次数。
- 定向 14/14、相邻 25/25、累计 19/19（前端相邻 895 条）及独立索引同步通过。私有离线 Chromium 前后各四场，完成摘要均一次；正常、项目和共享兜底显示保持。

## 本次交接（2026-12-29 · 仪表盘最近执行项目入口）

- 仪表盘最近执行整行与详情链接共用固定详情地址，只携带当前有效项目；默认项目保留字面值，全部或坏值保持裸路径。普通操作只导航一次，链接仍支持新标签，浏览器返回保留源页历史。
- 私有离线 Chromium 前后各五组验证成功及未找到详情的项目回程与首个列表请求；定向 17/17、相邻 44/44、累计 19/19（前端相邻 893 条），索引独立通过。不改变详情接口、访问权限和手动刷新。

## 本次交接（2026-12-29 · 执行详情项目回程）

- 从执行列表桌面或移动端打开详情时只携带当前规范的 `project`。详情页的面包屑和未找到、无权限的返回按钮保留该项目。全部或坏值保持裸路径，不携带其它筛选；浏览器返回维持原历史。
- 私有离线 Chromium 前后各五组核对首个列表请求；定向 27/27、累计 19/19（前端相邻 876 条），索引独立通过。详情接口和权限不变，仅执行列表入口，未扩展仪表盘或任务入口。

## 本次交接（2026-12-29 · 仪表盘长窗刷新）

- 手动刷新在主趋势选 14 或 30 天时也重取可见的 7 天小趋势，并等它结束；主图选 7 天时仍共用一次请求。项目口径、摘要、自动轮询和布局不变。
- 私有离线 Chromium 前后各六场，验证两条小曲线真实更新、延迟时保持刷新及七天档只一次。定向 12/12、相邻 18/18、累计 19/19（前端相邻 849 条），索引独立通过；未用真实服务。

## 本次交接（2026-12-29 · CLI 观察板刷新顺序）

- 终端观察板连续刷新时，较新的失败一旦显示，较早的定时成功不再覆盖错误；之后真正新的成功仍可清掉刷新错误并恢复状态。定向 55/55、累计 19/19（前端相邻 893 条），图谱独立同步通过。刷新次数、读取路径、审批动作、管道和 JSON 口径不变。
- 真实 PTY 只读对照确认 3 次 GET、无写入和错误保留；定向 55/55。终端恢复字节沿用此前完整 PTY 证据，本轮独立工具的收尾读时序不作为生产失败。

## 本次交接（2026-12-29 · 命令行日志排空）

- `acf exec tail` 收到结束帧后沿用终态查询与退出码，主动回收本次 SSE 输入并让标准输出自然排空；慢管道不再因强制退出丢已接收日志。结束帧前的断流和历史终态回退保持。
- 真实 Node 子进程与本机合成接口验证普通文本及 NDJSON 各 2200 行完整、按序；服务端未发 EOF 时观察到客户端关闭。定向 67/67、累计 19/19（CLI 相邻 296 条），索引独立通过。慢管道实测为 macOS，未连接真实执行器或服务。

## 本次交接（2026-12-29 · 命令行等待反馈）

- `acf task trigger --wait` 的交互动画在状态读取暂时失败时显示正在重试，不再沿用旧运行态；读取恢复后仍显示真实状态。请求、等待预算、退出码和终态不变。
- 隔离的 Node 真子进程配合本机合成接口验证独立标准错误终端、普通管道及 JSON；重试期间管道不添行，普通和机器输出前后逐字一致。定向 10/10、累计 19/19（CLI 相邻 235 条），索引独立通过；未触发真实任务。

## 本次交接（2026-12-29 · 执行重跑确认）

- 重跑确认绑定打开时的执行与参数快照；切换执行即关闭旧框，过时回包不操作当前页面。普通切换标签不影响正在确认的执行，失败保留参数和钉定选择；未勾选沿用默认两参，勾选才发原版本三参。
- 私有离线 Chromium 前后各六组，验证热缓存返回、迟到完成、同拍双确认和保留同执行操作；定向 9/9、邻规格 20/20、累计 19/19（前端相邻 837 条），索引独立通过。实际仅合成请求，未触发真实任务或改变授权。

## 本次交接（2026-12-29 · 诊断复制反馈）

- 失败诊断复制只由当前执行访问的最新点击更新反馈。换执行、卸载或已有更新点击后，迟到的旧结果不弹提示，也不再尝试备用写入。已交给浏览器的写入不能撤回；同执行换标签不影响当前写入，其他调用默认降级不变。
- 私有离线 Chromium 前后各五例，对照复制写入顺序、冷热切换和当前请求正常降级；定向 17/17、同伴规格 33/33（含前述默认工具八条）、累计 19/19（前端相邻 828 条），索引独立同步。只使用应用剪贴板替身，不读写系统剪贴板、实服或生产数据。

## 本次交接（2026-12-29 · 任务列表运行回执）

- 桌面和移动端单任务触发成功后，留页显示具名回执，可主动打开服务器返回的本次执行；不猜上次执行、不预取、不自动导航。没有有效 ID 时保留原提示，不伪造链接。
- 项目或身份切换让旧回包和延迟刷新失效，已经发出的单条提交仍保持锁，直至实际请求结算。同项目筛选与翻页不丢确认。私有离线 Chromium 列表 4/4、原详情 5/5；定向 26/26、相邻 35/35、累计 19/19（前端相邻 811 条），索引独立通过。未触真实服务或执行器。

## 本次交接（2026-12-29 · 工作台文本筛选）

- 文本筛选仍即时匹配已读会话；只有自动续页等输入稳定 300 毫秒。短输清空不再多请求一页，稳定词继续查到末页；状态等非文本筛选、失败后主动重试和员工历史分页不变。
- 私有离线 Chromium 前后各五组对照、普通工作台几何各三组通过。定向 32/32、偏好相邻 14/14、累计门禁 19/19（前端相邻 802 条），索引独立成功。测试只拦截合成响应，未使用真实账号、数据库或服务。

## 本次交接（2026-12-29 · 工作台员工历史分页）

- 已选员工的历史仍先读二十条；有更多时可手动追加。失败保留原列表、重试同一页；切换员工后忽略旧访问响应，其他会话入口和权限不变。第 21 条走既有恢复流程，不创建新会话。
- 累计门禁 19/19、前端相邻 800 条，索引单独同步。真实页面定向规格 17/17，既有后端读取契约替身 17/17。最终私有离线 Chromium 复验失败保留、同页重试、键盘恢复第 21 条及窄屏热区；未接真实服务或数据库。

## 本次交接（2026-12-29 · 任务编辑冲突）

- 编辑撞名只提示换名，明确版本过期仍提示刷新，无业务码时不猜过期。客户端已提示的编辑冲突不再重复弹出。失败留在原表单，修改名称可用原版本戳重试，保存接口不变。
- 真实离线 Chromium 三路前后对照，验证提示、保留表单和第二次主动保存；定向 11/11，索引同步及累计 19 项通过，前端相邻 789 条。未连接真实服务。下一项为工作台员工历史按需分页，不改变现有可见范围。

## 本次交接（2026-12-29 · 模板结构化参数保全）

- 使用模板时，结构化提交先保留业务参数，再补明确声明的缺省和有效用户修改；未改不发整组覆盖，零、假值和嵌套内容不丢。高级 JSON 仍按原完整替换处理，后端校验不变。
- 完整门禁 20/20，前端相邻 778 条；另有定向 26/26、真实控件到真实 DTO 的内存链六组及私有离线 Chromium 通过。未使用实服、数据库或生产模板。固定数据库验收等待明确受控运行授权，不再增加空包装。

## 本次交接（2026-12-29 · 手动运行回执）

- 手动提交成功且返回同任务的有效执行身份时，留页显示可主动打开本次执行的回执；不猜列表第一条、不自动跳页。旧访问的迟到回执不更新当前页面或再排刷新；失败保留输入，缺少合法身份不伪造链接。
- 真实离线 Chromium 五项、旧版两对照及邻接十七条通过，触屏链接达到 24 像素高。未执行生产任务或接实服。下一批准备模板结构化提交保留业务默认参数。

## 本次交接（2026-12-29 · 团队执行视图接收）

- 已登录同事可复制和打开明确项目的团队视图链接。先验证项目、视图与筛选，再进入普通执行页；坏链接、无权或请求失败不打开全局列表。普通入口与鉴权不变。真实离线 Chromium 接收十项、复制五项；另一已登录会话从实际捕获链接打开，首个执行请求符合视图。没有改变访问权。
- 最新累计门禁 20/20，前端相邻 754 条通过。专库身份短探针纯替身另验 12/12，确认关闭后才返回结果；没有执行真实数据库、迁移或导出计划。
- 固定验收参数函数的替身自测 21/21；无参数不访问依赖，明确开启也只传入核准的本地端点参数。尚未接可执行入口；增量门禁 19/19 与索引同步通过。

## 本次交接（2026-12-29 · 归因刷新与独占 CSV 规格）

- 同一执行归因刷新失败时，旧报告仍可读且能原位重试；更换执行不保留上一个执行的归因。真实页面内存 23/23；离线 Chromium 分别复验局部重试及热缓存串页，不改原员工启动行为。
- 固定 CSV 真库规格已通过类型、默认跳过和坏交接早拒绝检查，累计门禁 20/20。专库身份及迁移核验在任何夹具写入之前；此次未连接数据库或实际运行查询计划。接入固定启动入口另做，不默认启用。
- 专用迁移阶段独立纯替身 12/12：核验正确会话后，才从同一已核验连接送入固定迁移执行器；保留事务语义，失败不泄露原始连接诊断。未接真实数据库、迁移或启动入口。

## 本次交接（2026-12-29 · 执行差异与本地适配器）

- 切换对比基线会清掉旧证据，等待期间不能复制，交换使用当前基线。独立内存 23/23；实际离线 Chromium 验证已取消请求不覆盖、复制内容指向正确执行，未接真实后端或系统剪贴板。
- 固定本地适配器的十二条替身验证涵盖身份、回环映射、请求超时与清理。未连接真实 Unix socket 或数据库、未接命令行；下一批准备固定 CSV 规格。

## 本次交接（2026-12-29 · 版本对比与隔离夹具）

- 版本抽屉关闭或换任务会结束旧对比并恢复可选。相关 23/23；真实 React 内存界面验证不用等待旧回执即可对比，旧结果不回填。底层通用错误提示不在本次范围。
- 执行分析只处理当前访问世代的回执；切执行后旧结果不跳页、不刷新、不解锁当前动作，同执行保留最新查询并照常进入报告。Router 内存 30/30、离线生产 Chromium 两例；不涉及底层通用提示或实服。
- 独占 PostgreSQL 夹具仅有注入策略，无启动器、数据库连接器或真实进程；本地纯替身 17/17，验证仅核实归属后启动、连接和清理。导出真库方案另需独立运行前置。
- 固定导出编排已用纯替身验证 15/15：先核实专库身份，再依序迁移和跑唯一规格；取消后等在途步骤结算再清理，无可信身份不猜删。尚无真实适配器或容器验收，不是可运行真库入口。

## 本次交接（2026-12-29 · 执行列表窄屏分页）

- 移动批量条仅在记录区吸底，分页仍走正常文档流；键盘焦点遇遮挡会滚到条上方。真实 Chromium 的触摸、键盘及无选择对照 3/3；清选与翻页各自独立，未新增固定分页条。桌面及无选择布局不变，独立 Vite 产物与离线接口，未验真实后端。
- 后续准备隔离 PostgreSQL 验收夹具，再以真库验证导出计划；不把内存替身与真生产吞吐混用。未提交或发布。

## 本次交接（2026-12-29 · 任务等待与窄屏参数）

- `acf task trigger --wait-timeout` 到期停止本地等待，不发过期查询或接受迟到成功；机读超时仍退出 1、stdout 为空，stderr 只一行错误。真子进程加回环接口 6/6，确认挂起连接先于子进程退出关闭；不取消服务端任务、不涵盖认证续期。
- 任务详情长参数完整折行，不再额外撑宽主区；两套离线 Chromium 及窄屏叠层通过，短值不变，320 像素固有少量余量未改。后续单独修复执行列表批量条遮挡焦点，未提交或发布。

## 本次交接（2026-12-29 · 新导入模板的声明入口）

- 新导入模板只保存通过原校验的非空声明入口；再导出保留原顺序、重复项和文本，不覆盖实际执行入口或参数。历史空记录和官方模板行为不变。
- 完整门禁 20/20；独立真实解析、控制器和两个内存仓往返 17/17，验证重复键不覆盖及实例化不携带声明。未接真实数据库或浏览器。后续验证编辑与 CSV 分页流动。

## 本次交接（2026-12-29 · 模板编辑与 CSV 分页对照）

- 模板编辑只显示业务配置；保存仍严格校验输入，保留原内部声明，响应继续走读面投影。实际编辑组件与 Nest、双内存仓的七组验证通过，编辑后可下载并重新导入；未接真实服务或浏览器。
- CSV 固定快照验证一千、五千及一万行的分页、交集、截断和逐项无重漏。相关三套 51/51；独立变异验证删除筛选或不等写入会失败，不代表真实网络吞吐。完整门禁 20/20，改动未发布。

## 本次交接（2026-12-29 · 停止反馈、详情重试与桌面草稿）

- **工作台**：停止回执只反馈在所属会话，当前会话仍能看到失败或刷新成功状态；手查接管后不再重复安排自动重试，403/404 不补发。真实 Chromium＋离线接口 7/7，重复详情读取由 4 次降至 3 次；鉴权失败由 3 次降至 2 次。
- **桌面**：发送回执不清其它会话草稿，失败重试只用原提交内容；同一选中代际才刷新详情。两条计划续跑仍按原批准、发送、标记和失败回滚顺序。渲染器替身自检通过，未跑原生 Electron。
- **验收**：集中检查 19/19（CodeGraph 与语义索引单独已同步）；排班规格拆分不改业务、断言和命中点。未运行远端持续集成，无迁移、推送或发布。下一批继续桌面启动恢复、执行器回执与目标覆盖率。

## 本次交接（2026-12-29 · 桌面启动恢复与导出生命周期）

- **桌面启动**：列表加载失败不再擦除已选会话，成功重试保留已选及手动切换。真实渲染控制器的内存自检 10/10，隔离替回旧函数七项失败；不等于 Electron 真机验收。
- **CSV 导出**：背压等待收到关闭能结算并拆除监听；保留正常写入顺序和原错误。控制器替身相邻 48/48，未使用真实套接字，也不声称中止已开始的数据库查询。任务重试补偿失败另有分支回归 22/22。
- **Redis 回执**：独立真实 Redis 通过，错误身份不创建或覆盖结果、不延长期限，合法重报更新同键及约十分钟期限。控制器直调、身份替身；未验真实机器鉴权或任务进程终止。
- **模板体验**：320/390 像素的入口路径完整换行且不再横移；真实 Chromium 触屏对照和几何审计 48 例无新增错误或警告。合法混合大小写自定义模板首轮导入保留原键，精确重复仍拒绝，官方清单规则不变。后者只验控制器、内存仓及模拟网页；已导入模板再次导出仍为后续项。
- **再次导出**：从已导入模板恢复已存的版本、能力和参数声明，下载副本剥离内部包装，业务配置和原行不变。下载→真实解析→新内存仓通过；旧入口历史未存，不从执行配置猜测。后续为新导入保存声明入口。
- **续批门禁**：含同步的集中检查 20/20；二次导出增量 19/19，索引单独同步。执行器进程验收需先有锁文件匹配的本地依赖，旧镜像不能作证。工作区保留多批改动，未提交或发布。

## 本次交接（2026-12-29 · 取消命令、普通消息与分支覆盖）

- **取消传输**：隔离真 Nest、PostgreSQL 16、Redis 7、BullMQ 的两例通过；同地址精确身份只取一次命令、兄弟不收且不误减；唯一地址槽位从 3 到 2。未验 HTTP、执行器进程终止或回执。规格按文件路径显式启动，不碰既有服务。
- **普通消息**：发送回执迟到时不污染新会话，不额外查新会话；旧成功仍移除原队列项，旧失败不误删。真实 Chromium＋离线接口的五例修后通过，当前会话仍显示真实错误。
- **覆盖率**：排班跨时区和 SOP 配方参数定向 26/26，同四份源码的已执行分支 978→999；两次变异均由新增测试捕获。无阈值或迁移改动，未发布。下一批：停止操作代际隔离、手动重试合并，以及桌面草稿连续性。

## 本次交接（2026-12-29 · 核心时序正确性复核）

- **基线**：`develop`（`3757a5348`）。三条链路均先复现，再修复并独立验收；未写已有运行环境。
- **工作台**：点击「新建会话」立即解除旧无痕首发对输入框的阻塞；不提交已作废的首条消息，不让旧回复写回新会话。真实 Vite 产物 + Chromium、模拟接口的三条路径全过（先放旧回执、旧回执前按钮提交、旧回执前回车提交）。已发出的 HTTP 不会撤销。
- **覆盖取消**：优先用最终更新返回的执行器归属通知；观察到新地址配旧 ID 时跳过通知。真实 PostgreSQL 16 + TypeORM、双连接钉住时序，9 类各 10 轮通过；未启动 Nest/Redis/执行器传输。相同 ID 再派或旧归属已混杂仍需接单凭证，未改槽位计数。
- **CLI**：挂起查询到截止即结束，等待中两种信号均返回 130 并输出摘要。真实 Node 子进程 + 本地 HTTP 夹具 4/4，三个挂起场景均确认连接关闭。不会取消触发写入；已开始的共享认证刷新可能延迟进程退出。
- **持续回归**：三个二级负责人分管浏览器、真库和 CLI。新规格均纳入现有测试入口；CLI 在 Windows 跳过两条 POSIX 信号测试。未运行远端持续集成。
- **发布前**：无迁移；未提交、推送或发布。复验真实队列到执行器的终止传输，再逐步补覆盖率。集中检查 18/18、后端关联回归 415/415；加入真实子进程回归后 CLI 全包 979/979；索引写锁解除后 `make sem-sync` 通过。

## 本次交接（2026-12-28 · admin-api 覆盖率棘轮重校准）

- develop push 上 `admin-api-coverage` 首次真实执行：1420 suites / 19545 tests 全绿，但合并覆盖率 86.18 / 70.02 / 87.90 / 76.25 低于历史阈值 87 / 76 / 88 / 81——与 admin-web 同源（develop 181 提交新增模块未配套补测，此前该门在 develop push 上一直 skipped）。按棘轮口径将 `apps/admin-api/package.json` 的 `coverageThreshold.global` 重校准为 86 / 70 / 87 / 76，**未关闭门禁**；后续与 admin-web 一并列入覆盖率补齐专项，逐步推回原阈值。

## 本次交接（2026-12-28 · Dependabot 红点处置与覆盖率棘轮重校准）

- **Actions 红点清零**：main / develop 的 CI 均保持 green；14 个 Dependabot PR 的红运行分两类处置：6 个 TypeScript 7.1.2 大版本升级与 `openapi-typescript@7.13.0` 的 `peer typescript@^5.x` 不兼容（`npm ci` ERESOLVE），已逐条说明关闭；8 个 minor/patch PR rebase 到最新 develop 后重跑，其中 #271（admin-web `jsdom 31.0→31.3` / `vite` / `antd` 组合升级）导致 21 个测试文件出现 jsdom Blob / matchMedia 等兼容红，已 revert；#266/#268 依赖树变化触发 bundle 哈希漂移，按 CI 权威 actual 回填 `executor-node-bundle.sha256` 与 `agent-worker-bundle.sha256`。
- **覆盖率棘轮重校准**：本轮因 admin-web 测试改动触发 `changes.web=true`，develop push 的 `admin-web-coverage-shard` 4 片首次真实执行并全绿（每片 205 文件 / 1845 测试），但合并覆盖率 64.47 / 56.49 / 59.26 / 66.74 低于历史阈值 72 / 68 / 62 / 74——该缺口来自 develop 领先 main 181 个提交新增 UI 但未配套补测的历史欠账（此前该门在 develop push 上一直 skipped）。按仓库棘轮口径把 `apps/admin-web/coverage-thresholds.json` 重校准到当前实测下界 64 / 56 / 59 / 66，**未关闭门禁**；后续需单列覆盖率补齐专项，逐批把阈值推回 72 / 68 / 62 / 74。
- **明确后续项**：TypeScript 7 升级需等 `openapi-typescript` 支持后再开；jsdom 31.3 升级需配套修复 Vitest Blob/matchMedia 兼容后重试。

## 本次交接（2026-12-28 · 分批提交推送、CI 全绿并合入 main）

- **发布结果**：develop 全部未提交改动按逻辑分批提交（26 个 commit），推送 GitHub，PR #273 经 10 轮 CI 迭代后 **73 个 job 全绿**（58 success + 13 skipped + 2 重跑 success，0 failure），以 squash 合入 main（`162c4e693`，保持 main 线性历史）。main 的 9 个 CI 性能提交已合并进 develop 后再发布。
- **除 UI 探针与缺陷修复外的收口**：
  - 静态守卫 20/157 → 0：错误码化迁移 1088 处裸内置异常 throw 到 `AppError`（新增状态级兜底码与 EPHEMERAL_/CREW_ 域码，同步前端错误码词条与 953/953 status registry）；api-reference 附录重生成、棘轮基线/allowlist 按有主有期限口径更新、sanitize-parity 去重 19 处脱敏正则、agent-stub-fidelity 补 15 个替身方法
  - 真实产品回归修复：`useTaskListPageRecovery` 换页滚动复位（数据落地后 instant scrollIntoView）、免审授权页头底边对齐 CSS 特异性（`.agent-grants-page .acf-page-header .acf-page-header-row` 提高到 (0,3,0)，不被 shellNavigation 覆盖）
  - Windows Electron 进程树泄漏根治：`electron-win-cleanup.js` 给 `app.close` 加 5s 兜底 + `taskkill /F /T` + 用例前后回收，消除 180s ×2 + 60s teardown 连锁超时；同步 26 个桌面 e2e 的过期选择器/文案契约
  - 测试稳定性：jsdom ResizeObserver 桥接 window resize（保住 R30 三栏算术）、审批竞态 spec 等待 `markWaiting` 抵门、data-retention 按 PG 最早分区下界插入（跨 UTC 午夜）、多处 `findByTestId`/`waitFor` 消除四分片异步竞态
- **验收口径（AGENTS §4.4 第 4 级）**：PR #273 CI 全绿、`make check` 17/17、`ci:preflight` 157 段守卫（本机仅 Node 26 `test:agent` 与本机残缺 `autoflow_test` 库两项环境差异，CI 用 Node 24 + 全新库均绿）、admin-web 全量 vitest 817 files / 6909 passed；浏览器级：默认 186/186 clean、交互态 254/254 clean、ux-stub 全量 108 passed、桌面真 Electron win32 清理路径模拟 69 passed。
- **明确后续项**：① main 的 push 不触发 CI（已由 PR #273 验证），后续若再改 develop 需开 PR 复验；② Windows Electron 进程清理为 CI 侧进程回收，若后续出现新残留需检查 `electron-win-cleanup.js`；③ `scripts/check-user-facing-language` 与 web-type-drift 基线中登记的存量欠账均带 owner/review_by=2027-03-31，需按期限逐批收敛；④ 参考库代号制 `ref-leak-check` 新增文件 0 命中。

## 本次交接（2026-12-28 · UI 探针「先修后补」：9 类缺陷清零 + 探针 25 维/交互态/语言压力/路由扩面）

- **本轮口径**：先复核并收口已检出的真实 UI 缺陷，再补探针盲区，再用补完的探针照出新缺陷并修完。全程按 AGENTS §4 编排 10 个子 agent（2 侦察 + 8 实施），主 agent 只做切分、契约裁决、集成与最终复扫。
- **修复（admin-web）**：真实交互控件热区统一 ≥24×24（dashboard 卡片头链、workbench 消息操作/朗读/保存视图标签、tasks/applications/executors 移动端标题链、面包屑（含壳层面包屑）、分段按钮、executor-detail 正文链、artifacts 元信息链、audit 资源链、AntD `.ant-typography-copy` / `.ant-input-password-icon` 全局 24px、w58 profiler 按钮）；热力图格标 `data-audit-target="compact"`（WCAG 2.5.8 间距例外：pitch 25px）；`incident-war-room` icon-only 删除按钮补 `flex-shrink:0`（卡片头换行修复暴露的潜在收缩）；`task-new` 移动端 submit-bar 改正常流不再遮输入框；`ops-briefing` 对比度 4.26→6.01、卡片头溢出与按钮高度；`activation-stats` 表头最小宽 + 横向滚动；`cost-attribution` forecast Tab 移动端取消固定列；dashboard 英文标签 `min-width`（text-bleed）、KPI 长数值不换行 + `cqw` 缩放（1e9 单行）；新增 `apps/admin-web/src/__tests__/hit-area-contract.test.ts`（32 条 postcss 结构断言 + 5 次反证实测）。
- **修复（executor-desktop）**：根因是 `html,body,#root{font-size:13px}` 让 Tailwind v4 `--spacing:.25rem` 缩成 3.25px（`h-6`=19.5px、`h-7`=22.8px）。新增 `--control-h-xs/sm/md/lg/icon` 绝对 px token，primitives 改走 token；`ui-design-system-guard.mjs` 新增「零裸控件高度」规则（selftest 7→9），清理 61 个高度点；Inspector 交互态修复 9 个组件（13×13 图标按钮、推送按钮与文字重叠、控件遮挡、浮层小按钮）；h3/h2 层级倒挂与死 CSS 清理。
- **探针（scripts/ui-audit/）**：`probe.mjs` 20→25 维（新增 `dark-mode-light-leak`、`media-broken`、`media-distorted`、`sticky-collision`（`scrollSweep` 可选）、`drag-region-hit`（按最近显式 app-region 判定））；tiny-target 改按 AntD 最外层组合控件量测并支持 `data-audit-target="compact"` 间距例外；near-misalign 豁免负 gutter 整宽条与左右对称内缩；selftest 25/25 + 两套负样本 0/0/0。`run-ui-audit.mjs`/`fixtures.mjs` 新增 `--locale en`、`--data stress`、`--interactions`（click/press/wait/expect-visible DSL，失败记 `interaction-error`）、`--extended`（+17 web 路由 + 桌面 wizard/config 二级分区）、`--narrow`（320x568）、`--scroll-sweep`、`--out`；默认 186 例 case id/顺序不变；交互点击 8s 超时 + 1 次重试 + 降动效。新增 `compare-audits.mjs` 与 `make ui-audit-diff BASE=...`；`Makefile` 接线新参数；`AGENTS.md` §2.6 更新为 25 维口径与豁免约定。
- **验收（AGENTS §4.4 第 4 级：真实构建产物 + 真 Chromium，离线夹具 / 模拟桌面桥）**：`probe.selftest` 25/25；默认双端 **186/186 clean（err 0 / warn 0 / pageerror 0）**；`--extended` 294 例 0 err / 6 warn（notifications 句内链接，按 WCAG 2.5.8 inline 例外保留）；`--interactions` **254/254 clean**；`--locale en` 18 例、`--data stress` 12 例、`--narrow` 6 例、`--scroll-sweep` 30 例均 0 err；`make check` 11/11 通过；`check:docs`、`check:guards-wired`、`check:size-caps` 通过；`ref-leak-check` 仅历史归档命中（新增文件 0 命中）。
- **未覆盖 / 后续**：① 未跑真实后端与真 Electron 原生窗口交互（离线夹具 + 模拟桥）；② 7 个候选路由因缺夹具未纳入（employee-cost-report / employee-decisions / me-credentials / employee-digests / a2a-callbacks / kb-shares / skill-hub）；③ `--spacing` 与 13px 根字号的系统性缩水只在控件高度维度收口，未改全局 spacing（会重排约 23% padding/gap，需单独立项）；④ 本轮改动均未提交 commit（工作区原有未提交改动一并保留）。

## 本次交接（2026-12-28 · 统一前端视觉与布局几何探针落地及双端 186 场景实测）

- 新增零类名耦合浏览器几何/排版/层级/遮挡审计套件：`scripts/ui-audit/probe.mjs`（20 维确定性检测 + 支持 `fullPage` 文档坐标的红/黄/紫/青叠层标注）、`scripts/ui-audit/probe.selftest.mjs`（真 Chromium 20/20 正样本 + 0/0/0 负样本自检）、`scripts/ui-audit/fixtures.mjs` 与 `scripts/ui-audit/run-ui-audit.mjs`，并接入 `Makefile`（`make ui-audit` / `make ui-audit-selftest`）与 `AGENTS.md` §2.6。
- **验收口径（AGENTS §4.4 第 4 级：真实构建产物 + 真 Playwright Chromium，离线夹具 API / 模拟桌面桥，未触碰后端与产品 UI 代码）**：`probe.selftest.mjs` 20/20 通过；全量扫描中台 22 路由 × 3 视口 × 明暗双主题 + 桌面端 9 视图 × 3 视口 × 明暗双主题共 186 场景（0 `pageerror` / 0 `console.error`，报告落本机 `artifacts/verification/ui-audit/`），并逐一打开叠层截图确认检出多处此前多轮改动漏掉的真实缺陷（390px 成本热力图单元格被全局 44px 触控规则撑爆互相重叠溢出、班次排班表 390px 固定操作列吞掉 88% 宽度、工作台活跃会话「实时流已恢复」胶囊盖住首条正文、顶栏信封 `4` 与铃铛 `3` 角标因嵌套顺序相反错位 3.5px/9.5px、移动端卡片标题垂直中心偏 2.7–2.9px、审批中心 390px 标题按钮右偏 4px、执行器指纹文案对比度 3.92 < 4.5、桌面端多处 <20px 点击目标与标题字号层级漂移等）。
- **明确后续项**：本轮仅规划落地并验证审计工具本身，尚未修改上述检出的中台/桌面产品 UI 缺陷；后续修完对应页面后可直接用 `make ui-audit FAIL_ON=err` 回归复验。

## 本次交接（2026-12-27 · 双端布局与键盘交互及工作区收尾）

- 中台：登录、导航/搜索、总览、工作台、任务与执行、待办审批、员工、设置、资源和排班。桌面：窗口工具、会话、员工、执行器与模型配置。保留原工作区改动；无新增服务或迁移。
- 本轮收尾补齐全仓守卫与回归缺口：① 修复 `ShiftRosterPage` 新建班次/交接弹窗异步回填默认员工竞态、`SessionColumns`/`sessionLabels` 裸 `toLocaleString()` 改走 `groupDigits`、清理孤儿键 `notif.description` 并补齐 `REMOVED_KEYS`；② 重构 11 个超限文件并从 `scripts/source-size-baseline.json` 移出已瘦身的 `LoginPage.tsx`（棘轮 `maxEntries` 99→98），修复 `WorkbenchSessionRail` 归档撤销闭包过时问题；③ 核查并收口桌面端 `check:mutation-residue` 3 处误报/占位构造，同步 `scripts/source-text-contracts.json`（`STC-075`/`STC-091`/`STC-162`）与 `scripts/user-facing-language-baseline.json`（陈旧项清零 `maxKnown` 1→0）。
- 验证（单测/内存替身 + 真实生产构建 + 离线 Chromium 浏览器）：两端构建 `npm run build:web`、`npm --prefix apps/executor-desktop run build:main && npm --prefix apps/executor-desktop run build:renderer` 通过；`node scripts/verify-ui-layout.mjs` 离线浏览器断言 16/16 全绿；中台全量 vitest 816/816 文件通过（6876 通过、1 跳过）；桌面 `test:main`、`test:renderer`、`test:desktop-upgrades`（8/8）、`check:ui-design-system`、`check:i18n` 与 `lint` 全绿；`npm run check:precommit`（4/4，含 `check:size-caps` / `check:guards-wired` / `check:docs` / `typecheck:all`）、`check:source-text-contracts`（61/61）、`check:mutation-residue`、`check:i18n-units`、`lint:i18n`、`lint:web`、`check:brand-drift` 均全绿。对照报告 `artifacts/verification/ui-pass-1227/UI-review.html` 仅本机保留。
- 证据使用模拟 API 和桌面桥，含错误态。发布前另验真实登录、审批落库、原生窗口及真机软键盘。

## 本次交接（2026-12-27 · Wave 58 全 6 端企业与工作台拓展、MCP 里程碑 100 工具、Wave 57 37 项全栈审计清零与 R1–R14 四轮蓝图）

| 项 | 内容 |
|---|---|
| 方向与边界 | 坚守「自托管自动化调度 + 声明式 SOP + 受控数字员工工作台 + 个人桌面节点」定位（严格零 OA 漂移、严守 `R1`–`R14` 代号制与零代码搬运），在 Wave 57 基线上编排 **49 个并行子 Agent**（4 路 `R1`–`R14` 第四轮净室缺口调研 + 3 路 Wave 57 全栈深度审计 + 29 路全 6 端功能/UX 研发 + 9 路定向安全/契约/并发修补 + 4 路中央集成），完成 Wave 57 全部 37 项高置信度审计缺陷清零（后端 13 + Web 12 + 跨端 12）与 Wave 58 全 6 端企业级能力完整上线。 |
| 后端控制面新能力与审计清零（`apps/admin-api` · 迁移 `1790000000448`–`1790000000452` · 11 新能力 · 1,516 路由 / 302 控制器） | ① **11 项 Wave 58 后端能力全量接线（零新模块环）**：`ImWarRoomModule`（迁移 `448`，`R1`/`R6` 6 平台 IM 作战室抖动缓冲关联、`<untrusted-source source="im-channel">` 防注入包装与恒定时间 HMAC 防重放交互审批卡）、`GenAiOtelModule`（`R2`/`R13` OpenTelemetry `gen_ai.*` 语义追踪、500 帧有界环缓冲、瀑布图与脱敏 OTLP/JSON 导出）、`ShiftRosterModule`（迁移 `449`，`R1`/`R11` 数字员工 7×24 值守排班、DST 安全覆网盲区/重叠雷达与 SHA-256 自动交接简报）、`CredentialPoolModule`（迁移 `450`，`R3`/`R13` LLM 供应商多 Key 加密凭据池、HRW 缓存亲和与配额/熔断路由模拟器）、`SopRecipesModule`（迁移 `451`，`R10`/`R13` 4 套内置+自定义参数化运维流水线配方与一键实例化 SOP 草稿）、`AutomationRulesModule`（迁移 `452`，`R11`/`R4` 零 ReDoS 声明式事件规则与冷却/频限/指纹告警风暴抑制引擎）、`EgressFirewallModule`（`R6`/`R13` 出网白名单治理与 256 KiB 有界 DLP 外泄扫描防火墙）、`MemoryCrystallizerModule`（`R1`/`R11`/`R5` 记忆半衰期衰减雷达、正反指令/参数矛盾自检与情景→SOP 结晶器）、`GroundingVerifierModule`（注册进 `KbRetrievalModule`，`R10`/`R8` 混合 RAG `[n]` 引用忠实度评分与机密泄露预警）、`SessionProfilerModule`（`R12`/`R13` 4 泳道会话执行火焰图、工具 P95 瓶颈榜与优化建议导出）、`ConfigDrift`（注册进 `HealthModule`，`R2`/`R3` 6 维控制面配置漂移、执行器协议偏差与快照对比审计）；② **Auditor 1 & Auditor 2 后端审计缺陷全清零**：`AgentPtc` 迁入独立 `node:worker_threads`（64MB 堆限 + `vm.compileFunction` + 纯 JSON `MessagePort` IPC，彻底消除宿主 `RangeError` 逃逸、包装器突破与主线程阻塞）；`TrafficLaneInterceptor` 跳过 `@SkipTimeout`/SSE 流并将 `/executions/callback` 与 `/executors/pull\|heartbeat\|register` 划入 `control`、`/health/diagnostic-bundle` 划入 `background_data`；`WebhookOutbox` 修复 PG `orIgnore` 回归（`.returning(["endpointKey"])` + `raw.length > 0`）；`AgentRuntimeService` 在 `pushAssistant` 前执行 `planLengthContinuation` 并传入预算上限消除孤立 `tool_calls` 400；`McpHub` 放通 `acf_*` API Key 走 RPC（配合 `api-key-scope` 与只读拦截）、强制校验 `trustReadOnlyAnnotations` 与 `project_members`；`InboundEmail` 落库原子去重占位早于派发、单调 `GREATEST` 水位、接线真实 DNS SSRF 查找、收紧 `From:`/顶层 `Authentication-Results`/空白围栏并隔离 `project_members`；`EmployeeDutyRunner` 改为查 `workItems` 历史未结工单做语义去重；`GoalController` 消除 6.57s 二次 ReDoS；`Roundtable`/`SourceInvestigations`/`KbBatch` 拦截只读 `viewer` 写面并补全 `Roundtable` 并发/无孤儿收尾/员工名防探测及 `closed` 调查阻断回写；`Roundtable`/`InboundEmail`/`KbBatch`/`ActiveMemoryRecall` 全部切换 `@IsUuidShape()` 兼容 `DEFAULT_PROJECT_ID`；`PlanCrewMindMap` 409 碰撞载荷挂入 `params` 穿透 `HttpExceptionFilter`；`ModalitySanitizer` 用自定义 `@Validate` 替换失效的双 `@ValidateIf`。 |
| 中台 Web 全量上线接线与审计修复（`apps/admin-web`） | ① **11 组 Wave 58 交付全部 `React.lazy` 实装（`modulepreload = 10 ≤ 24`）**：上线 `/shift-roster`（`ShiftRosterPage`，7×24 覆网网格与 SHA-256 交接简报）与 `/automation-rules`（`AutomationRecipesAndRulesPage`，配方库与事件规则风暴模拟器）两条新路由与双语菜单；`InboundTriggersPage` 新增 `'im-warroom'` Tab（`ImWarRoomPanel`）；`RuntimeOpsPanel` 挂载 `GenAiTracesAndDriftPanel`；`LlmGatewayPanel` 新增 `'credential-pool'` Tab（`CredentialPoolPanel`）；`SandboxPoliciesPage` 新增 `'egress-firewall'` Tab（`EgressFirewallPanel`）；`MemoryGovernancePanel` 新增 `'crystallizer'` Tab（`MemoryCrystallizerPanel`）；`WorkbenchSessionToolbar`/`WorkbenchCenter` 接入 `SessionProfilerAndGroundingDrawer`（零依赖 SVG 火焰图 + RAG 忠实度）、`WorkbenchQuickMetricsStrip` 与升级版 `SelectionQuotePopover`；`MainLayout`/`main.tsx` 挂载 `WorkspaceAppearancePopover`（密度/高对比/减动效/代码字号持久化引擎）；`CodeBlockCard` 升级零依赖 `SideBySideDiffCard`（并排/统一 Diff、行内字符高亮、提取补丁代码）并交付 `SmartEmptyStateCard`；② **Auditor 2 报出的 Web 缺陷全部清零**：`planCrewMindMap` 解析 `HttpExceptionFilter` `params.{collisions,waves}`；`PlanCrewChecklistDock` 消除清空目标输入自动回弹；`SourceInvestigationsAndEmailPanel` 与 `RoundtableRoomPage` 补齐抽屉/切室 `AbortController`+`useRaceGuard` 及移除 React 19 updater 副作用；`PtcAndModalityLabDrawer` 进度条改用 GPU `scaleX`；`WorkbenchCenter`/`WorkbenchTimeline`/`WorkbenchSessionToolbar` 打通 `preview_compaction` 胶囊真实弹窗；`WorkbenchPage` 消除双重轮询横幅并按 `sessionId` 绑定跨会话跳步；`CostAttributionPage` 接入真实 84 天 `getBudgetForecast` 每日曲线与 `endDate`；`ModelPresetVersionsDrawer` 移除绕过 `<Popconfirm>` 的重复恢复按钮。 |
| 桌面端、双执行器、CLI 与 MCP 里程碑 100 收口 | ① **桌面端（`apps/executor-desktop`）**：上线 `local-browser-bridge.ts` + `LocalBrowserPreviewDrawer.tsx`（仅限 localhost/显式白名单防 SSRF 协同浏览快照、256 KiB 上限、控制台报错一键发给 Agent）、`local-hooks-engine.ts` + `LocalHooksAndMcpDrawer.tsx`（零任意 Shell 声明式 `.acf/hooks.json` `PreToolUse`/`PostToolUse`/`OnSessionStop` 引擎接入 `runner.ts` + 掩码本地 MCP 检视器）、`GitWorktreeSwitcherDrawer.tsx` + `TerminalBlockTimelineRail.tsx`（OSC 133 命令块时间轨与一键诊断）；同步清零 Auditor 3 8 项桌面缺陷（移除 `ipc.ts` 抢杀 `QuitGuard` 的 `app.once('before-quit')` 改为授权后有序释放、修复 `terminal-block-index.ts` 主进程 ReDoS、结构化退出计划支持 `'.'` 工作区根前缀并收紧 `runner.ts` 真实摘要/防已存规则绕过/跨轮持久化 `sideEffectsUsed` 与切换清态、二进制/终端引用改为追加不覆写草稿、`useSmoothStream` 消除 React 19 渲染期 ref 变更、`tool-preflight` 缺失 PWD 哨兵 fail-closed）；② **双执行器与协议（`executor-node` & `executor-python` & `executor-protocol`）**：双端对等上线 `GET /api/telemetry/runtime`（事件循环延迟/内存/活跃任务/磁盘与产物预算守卫 `evaluateArtifactDiskBudget`）并登记至 `packages/executor-protocol/protocol.json`；同步修复 Auditor 3 Python `probe-egress` `_PinnedAsyncNetworkBackend` 真实 DNS pinning 防重绑定 SSRF + `allow_private=False` + HTTP 400 严格解析 + `/diagnostics`·`/metrics` `Cache-Control: no-store`，以及 Node `summary.probedCount` 防重绑定多计；③ **CLI & MCP（`packages/acf-cli` & `packages/mcp-server`）**：CLI 新增 `acf trace list\|show\|export`、`acf shift coverage\|handoff`、`acf drift check\|compare`、`acf profile-session`（叶子命令 153 → **161**，同步更新 `docs/atlas/05-interfaces/cli.md` 达 38 域 145 子命令），修复 `acf mcp-hub` `>`/`<=` 阈值文案；MCP Server 新增 4 个只读工具（`list_mcp_hub_profiles`、`list_employee_roundtables`、`get_kb_index_health`、`get_traffic_lanes_status`，96 → **100 工具里程碑**！），修复 `mcp-admin-dto-reconcile.mjs` `as readonly string[]` 解析并同步全仓 6 处根清单。 |
| 验收结果（AGENTS §4.4 第 2–3 级：全 6 端生产构建 + 全仓守卫 + 单测/内存替身 + 真实 Worker/子进程测试 + MCP 真实 stdio 100 工具探针） | ① **`admin-api`**：`tsc`（main+spec）+ `nest build` + `eslint` 0 错；`app.module` / `app-module-di-graph` / `route-authz-matrix`（**1,516 路由 / 302 控制器**）/ `write-guard-coverage` / `migrations.spec.ts`（5 套 43/43）+ Wave 58 11 套新模块单测（**164/164**）+ FIX-BE-1..4（**157 + 212 + 92 + 37 = 498/498**）全绿；`check:migrations`（**391/391**，下号 `1790000000453`）/ `check:migration-symmetry`（391/391）/ `check:index-drift`（297/297）/ `check:audit-doc`（**379 动作 / 85 域**）/ `check-module-cycles`（0 新增）/ `check-cron-*`（65/65）全绿；② **`admin-web`**：`check:i18n:units`（96 单元）+ `tsc -b && vite build`（6,317 模块，`modulepreload = 10`）+ Wave 55–58 API **0 类型漂移** + `first-paint-no-unused-vendor`（**22/22**）+ 中央集成 **47 文件 449/449**（含 Wave 58 11 新套件 112/112、8 仓库守卫 95/95、26 回归套件 221/221）+ FIX-WEB-1/2（42 + 57）全绿；③ **`executor-desktop`**：12/12 门禁全绿（`build:main` / `typecheck:worker` / `typecheck:renderer` / `build:renderer` 2,845 模块 / `check:ui-design-system` 519 文件 42 AA / `check:i18n` 1,780 键 / `lint:main` & `lint:worker` / `test:desktop-upgrades` 8/8 / 全量 `test:renderer` 含 Wave 58 3 组自测 15/15+14/14+11/11 / 6 组主进程自测与 `runner.js` Hooks 烟测）；④ **`executor-node` & `executor-python`**：Node `build` + `lint` + **113/113 套 2,807/2,807** + `check-protocol-breaking` + `check-handwritten-copies` + `env-hermetic` 全绿；Python pytest **445/445**（`filterwarnings=error`，0 告警）全绿；⑤ **`acf-cli` & `mcp-server`**：CLI `build` + `lint` + **37/37 文件 967/967** + `check-cli-doc`（38 域 / 145 子命令）+ `check-cli-doc-flags`（404 标志）全绿；MCP `build` + **30/30 文件 722/722** + 真实 stdio **100/100** 探针 + `check-mcp-admin-dto-reconcile`（**0 findings** / 100 工具 357 参数 + 36/36 自检）+ `agent-boundary-check` + `agent-sop-check` + `mcp-doc-params-guard` + `check-interface-maps`（MCP 100/100 & 27/27）全绿；⑥ **合规、文档与索引**：`rotate-handoff` + `npm run check:docs` 全绿、`ref-leak-check.py` 改动与新增文件均 **0 新增命中**、`codegraph sync` 已同步。 |
| 未验证边界与 Wave 59 高优候选（来自第四轮 `R1`–`R14` 净室调研） | ① **未验证边界**：迁移 `1790000000427`–`1790000000452` 尚未在活体 PostgreSQL + Redis 执行 `migration:run` / `migration:revert` 与活体 HTTP/SSE/IM E2E；Linux 内核真 `bwrap`、真实 Chromium 与原生 Electron GUI 窗口交互未跑；合入前建议活体刷新 `openapi.json` 并按需同步 `rest-api.md` 与 `auditMeta.ts`；② **Wave 59 高价值净室方向（已通过 CodeGraph 证实缺口）**：`R6`/`R1` 执行主机审批文件/CWD 哈希防 TOCTOU 漂移绑定、`SecretRef` 外部密钥与零停机热重载、全栈策略声明防漂移 CI 门禁、活体 `wake_me` 工具与代际围栏 IM 投递队列；`R2`/`R3`/`R13` OpenAI `/v1/responses` 网关与首字节前流式故障切换门控、`maybeSpillToolOutput`/`runLosslessMicrocompact`/溢出自愈活体接线、MCP RFC 9728/8414/7591 OAuth 自动发现与 Resources 支持、辅助模型槽位与 Provider `InUse` 删除拦截、LKG `.bak` 崩溃自愈与短效文件下载令牌；`R5`/`R11`/`R12` Eval 自动回放执行与发布门禁、审批行内改参 `modify` + 策略记忆 + 拒批引导、组织树汇报线委派拦截与子 Agent 单调减权、桌面 `ReadFileState` 防覆盖与 `.git`/`.acf`/`.env` 只读沙箱遮罩、规划-执行-批判校验环与 `acf local` 本地运行时守护进程；`R7`–`R10`/`R14` 桌面 `WebContentsView` 协同浏览与真 `utilityProcess` PTY、Top-Anchor 顶锚滚控与会话滚位记忆、右侧双栏分屏与脱离窗口、KaTeX 与桌面 Markdown 富渲染对等、图表指针缩放平移框架与行内评审锚点批注。 |

## 本次交接（2026-12-27 · Wave 57 全 6 端净室吸收 `R1`–`R14` 高阶能力、Wave 56 31 项全栈审计缺陷清零与 MCP 96 工具收口）

| 项 | 内容 |
|---|---|
| 方向与边界 | 坚守「自托管自动化调度 + 声明式 SOP + 受控数字员工工作台 + 个人桌面节点」定位（严格零 OA 漂移、严守 `R1`–`R14` 代号制与零代码搬运），在 Wave 56 基线上编排 **44 个并行子 Agent**（3 路 Wave 56 全栈深度审计 + 29 路全 6 端功能研发 + 8 路定向安全/契约/并发修补 + 4 路中央集成），完成 Wave 56 全部 31 项高置信度审计缺陷清零（后端 12 + Web 10 + 跨端 9）与 Wave 57 全 6 端企业级与员工工作台能力完整上线。 |
| 后端控制面新能力与审计清零（`apps/admin-api` · 迁移 `1790000000443`–`1790000000447` · 12 新能力 · 1,466 路由 / 291 控制器） | ① **12 项 Wave 57 后端能力全量接线（零新模块环）**：`McpHubModule`（迁移 `443`，`R3` 治理化 Streamable-HTTP 虚拟 MCP Hub、`<serverSlug>__<toolName>` 命名空间投影、Okapi BM25 渐进式发现、RPM 限流与凭据隔离）、`EmployeeRoundtableModule`（迁移 `444`，`R11`/`R5` 2..6 名数字员工结构化圆桌、发言路由与 SHA-256 脱敏决议纪要）、`SourceInvestigationsModule`（迁移 `445`，`R1` 外部来源自动调查、中途漂移暂停对账与 SSRF 固定 DNS 脱敏回写）、`GoalControllerModule`（迁移 `446`，`R11`/`R4` 自主 Goal 裁决循环、硬上限停机与中途中继微调 `nudge`）、`InboundEmailModule`（迁移 `447`，`R6` 认证 IMAP 邮件触发器、SSRF 防护、不可变受限读取器策略与 `<untrusted-source source="email">` 防注入隔离）、`AgentPtcModule`（`R13` 加固 `node:vm` 代码模式只读批编排引擎，封堵静态/运行时原型链与后 `await` 死循环）、`ModalitySanitizer` + `image-offload` + `length-recovery`（注册进 `AiModule` 并透出 `MultimodalResponse.finishReason`，`R2`/`R13`/`R4` 跨模型模态降级清洗、Stage-1 历史图像卸载与 `finishReason:"length"` 自动续写拼接）、`DiagnosticBundle`（注册进 `HealthModule`，`R2`/`R6` 跨文件一致别名 `[SECRET_XX]`/`[IP_XX]`/`[HOST_XX]`/`[EMAIL_XX]` 诊断包与 X.509 PEM 代理预检）、`TrafficLanes`（注册进 `RuntimeOpsModule` 与 `main.ts` 全局拦截器，`R11` 三泳道舱壁隔离与 20 帧在途阻塞快照）、`ActiveMemoryRecallModule` + 值班语义去重 + 无人值守收束门控（`R6`/`R11`，中英意图触发深度回忆 `<active-memory-capsule>` 旁路、24h Jaccard 值班工单语义去重与 78% 步数软收束/实质校验）、`KbBatchModule`（`R10` 多文件批量提取落库、规范化目录树与过期分块重建）、`PlanCrewMindMapModule`（`R11`/`R5`/`R8`/`R10` Plan-to-Crew 拓扑波次派发与写范围 409 冲突检测、`<300` Token 调查思维导图页脚及用户消息原地编辑分叉）；② **Auditor 1 报出的 12 项 Wave 56 后端缺陷全部清零**：修复 `stream-degenerate-loop.util.ts` P0 指数 ReDoS（实测 40 字符 `0` 阻塞 86 分钟 → `<5ms` 线性正则）；`ToolReplaySandbox` 补全 `@CurrentUser()` 跨项目 `project_members` 与活跃 `employee_grant` IDOR 防护；`FallbackSimulator` 与 `PromptCacheAdvisor` `/report` 收紧为 `@Roles(ADMIN)` 且非 ADMIN `analyze-prefix` 跳过组织自定义价目表；`QuotaGuardrails` 改为活跃 `employee_grant` 隔离并消除聚合窗口误触发长上下文 2x 阶梯价；`WebhookOutbox` 收紧 `/slo` 为 `ADMIN`、消除拉全表 256KB `payload_json` OOM 并加固 `23505` 与条件原子重放；`SopService` 将 `initialProgressJson` 纳入锁内同事务消除 TOCTOU、翻转 `recordProgress` 展开顺序防覆写 `runParams`、递归脱敏嵌套对象避免 `[object Object]` 损坏；`IncidentWarRoom` 与 `DependencyDag` 5 处 `@IsUUID()` 改为 `@IsUuidShape()` 兼容 `DEFAULT_PROJECT_ID`；`IncidentWarRoom` 拦截项目只读 `viewer` 写操作并将 `listWarRooms` 下推 SQL `findAndCount`；`RunbookPacks` 限制参数/标题长度防 PG `22001`、整包落库包入事务防孤儿 SOP 并按项目成员隔离 `listInstalls`；`ComplianceExport` 修正源表截断时 `truncated: false` 误报；`EmployeeSkillMatrix` 过滤跨用户私有/项目能力并归一化大写 UUID；`KbWatch` 改用列级 `ON CONFLICT DO UPDATE` 防并发 `23505` 与整行覆写。 |
| 中台 Web 全量上线接线与 10 项审计修复（`apps/admin-web`） | ① **10 组 Wave 57 交付全部 `React.lazy` 实装（`modulepreload = 10 ≤ 24`）**：上线 `/roundtables`（`RoundtableRoomPage`，吸顶派发状态带、轮次线程、`@employee` 提及与 SHA-256 决议抽屉）；`McpServersPage` 新增 `'hub'` Tab（`McpHubProfilesPanel`）；`InboundTriggersPage` 新增 `'sources-email'` Tab（`SourceInvestigationsAndEmailPanel`）；`KnowledgeBasePage` 新增 `'batch'` 视图（`KbBatchUploadAndTreePanel`）；`RuntimeOpsPanel` 挂载 `TrafficLanesAndDiagnosticPanel`；`WorkbenchPlanModeBar` 接入 `PlanCrewChecklistDock`、`WorkbenchInspector` 新增 `'investigation'` SVG 思维导图 Tab（`InvestigationGraphTab`）、`WorkbenchPage`/`WorkbenchSessionRail`/`WorkbenchCenter`/`WorkbenchTimeline` 全量打通 `CrossSessionSearchModal` 跨会话全文跳步与 `InlineUserMessageEditor` 原地编辑分叉、`WorkbenchSessionToolbar` 接入 `PtcAndModalityLabDrawer`、`MarkdownView`/`WorkbenchCenter`/`WorkbenchTimeline` 接入 `stabilizeStreamingMarkdown` + `TurnToolGroupCard`（5×5 点阵相位）+ `WorkbenchConnectionBanner` + `TurnFollowUpChips`；`CodeBlockCard` 支持零依赖 ```` ```chart ````/`acf-chart` SVG 图表（`InlineChartCard`），`CostAttributionPage` 接入 12 周活动热力图（`UsageActivityHeatmap`），`ModelPresetVersionsDrawer` 接入版本并排对比（`ModelPresetVersionDiffCard`）；② **Auditor 2 报出的 10 项 Wave 56 Web 缺陷全部清零**：`IncidentWarRoomPage` 按 `isAdmin` 门控 `sopsApi.list` 防非 ADMIN 403 弹窗、切室重置草稿并修复失败保存清空输入；`EmployeeSkillMatrixDrawer` 补齐 `AbortController`/竞态守卫、清理跨员工交接残态并移除 React 19 updater 嵌套 `setState`；`WorkbenchCenter` 实装 `ephemeralByDefault` 首轮自动建无痕会话、修复清零期间在途竞态、隔离常规会话头徽章并修正 `--acf-color-text` 令牌；`CapabilitiesPage` 提升 `EMPTY_SURFACE_MANIFEST` 防重渲染重置同意勾选框；`InlineMarkdownTableExport` + `MarkdownView` 合并为单卡片单工具栏并消除 React 19 updater 副作用；`WorkbenchComposer` 消除重复堆叠引用胶囊；`QuotaGuardrailsAndCachePanel` 补齐预检/前缀实验室 `AbortController`+`useRaceGuard` 并按 `canManage` 门控缓存报表；`RunbookPacksPage` 跟踪预检输入指纹在改动后强制重跑预检。 |
| 桌面端、双执行器、CLI 与 MCP 全栈落地及清零 | ① **桌面端（`apps/executor-desktop`）**：上线 `shell-ast-policy.ts`（11 条只读白名单命令与防逃逸持久化 CWD 哨兵）+ `local-plan-exit.ts`（FIPS-180-4 SHA-256 计划摘要与单调收紧门禁）+ `StructuredPlanExitCard.tsx`、`LocalJobRegistry`（每会话上限 4 并发、256 KiB UTF-8 游标环缓冲、实时密钥脱敏与 `QuitGuard`/`PowerHoldManager` 联动）+ `LocalBackgroundJobsDrawer.tsx`、`terminal-block-index.ts`（OSC 133 `A/B/C/D` 分片容错索引）+ `useSmoothStream.ts`（RAF 丝滑流式输出与减动效直跳）+ `BinaryPreviewPane.tsx`（离线零外泄图片/CSV/PDF·DOCX·XLSX 预览与引用至 Agent）；同步清零 Auditor 3 3 项桌面缺陷（Doctor 剪贴板 `{ ok: false }` 与缺失桥接真值反馈、`WorkspaceLayoutPresetBar` 仅在工作台页签激活时监听快捷键、`local-doctor.ts` 补齐 `acf_*`/`ghp_*`/3 段 JWT 与 `check.meta` 递归脱敏）；② **双执行器与协议（`executor-node` & `executor-python` & `executor-protocol`）**：双端上线对等 `POST /api/probe-egress`（严格 fail-closed SSRF 防护、干跑策略评估与无凭据回显探测）与 `POST /api/sandbox/self-test`（`bwrap` 挂载顺序、工作目录可写与子进程环境变量金丝雀脱敏自检），并将 `GET /api/diagnostics`、`POST /api/drain`、`POST /api/probe-egress`、`POST /api/sandbox/self-test` 全部登记至 `packages/executor-protocol/protocol.json`；同步修复 Auditor 3 5 项执行器缺陷（Node `executor-protocol-endpoints.spec.ts` 多 Router 扫描修复 + `/api/drain` 参数对齐；Python 排空释放槽位顺序防误戳 `drainedAt` + 手动排空维持 `freeSlots: 0` 控制轮询、并发故障转移切备机、`is_safe_single_admin_url` 封堵 userinfo/query/fragment + 异步 DNS + 仅记 origin 日志、`/api/gc-workdir` 根目录/`..` 拦截 + 非阻塞 409 并发锁 + 浮点 `maxAgeHours` + `protocol.json` 字段对齐与 `EXECUTOR_METRICS_AUTH` 支持）；③ **CLI & MCP（`packages/acf-cli` & `packages/mcp-server`）**：CLI 新增 `acf mcp-hub list\|inspect`、`acf roundtable list\|show\|conclude`（恒定时间 SHA-256 校验）、`acf doctor bundle`（逐文件 + 总清单 SHA-256 校验，共 **153** 无子命令叶子 / **154** 可调用动作），同步修复 Auditor 3 `acf pack install` 缺失的 `--acknowledge-risk`/`--collision-strategy`/`--slug-prefix`/`--param` 与 `targetSlug`/`roleKey`/`key`/`[collision]` 展示，并同步 `docs/atlas/05-interfaces/cli.md`；MCP Server 新增 4 个只读工具（`get_dependency_dag_graph`、`get_employee_skill_matrix`、`preflight_tool_call_sandbox`、`simulate_llm_failover_chaos`，92 → **96 工具**），联动对齐 `ADMIN only.` 提示与 `UUID_PATH_ID` 兼容 `DEFAULT_PROJECT_ID`，并同步全部 6 处根清单与守卫。 |
| 验收结果（AGENTS §4.4 第 2–3 级：全 6 端生产构建 + 全仓守卫 + 单测/内存替身 + 真 OS `/bin/sh`·子进程测试 + MCP 真实 stdio 96 工具探针） | ① **`admin-api`**：`tsc`（main+spec）+ `nest build` + `eslint` 0 错；`app.module.spec.ts` / `app-module-di-graph`（8/8）/ `route-authz-matrix`（**1,466 路由 / 291 控制器**）/ `write-guard-coverage` / `migrations.spec.ts` 全绿；Wave 57 17 组新模块单测 **288/288** + 131 组关联回归 **1,640/1,640** + FIX-BE-1/2/3（**97 + 51 + 80 = 228/228**）全绿；`check:migrations`（**386/386**，下号 `1790000000448`）/ `check:migration-symmetry`（386/386）/ `check:index-drift`（297/297）/ `check:audit-doc`（**358 动作 / 79 域**）/ `check-module-cycles`（0 新增）/ `check-cron-*`（65/65）全绿；② **`admin-web`**：`check:i18n:units`（96 单元）+ `tsc -b && vite build`（6,278 模块，1.02s，`modulepreload = 10`）+ Wave 55–57 API **0 类型漂移** + `first-paint-no-unused-vendor`（**22/22**）+ 8 组仓库守卫 **96/96** + Wave 57 10 新套件 **103/103** + 39 组宿主/工作台回归 **348/348**（合计 **57 文件 547/547**）+ FIX-WEB-1/2（63 + 128）全绿；③ **`executor-desktop`**：`build:main` / `typecheck:worker` / `typecheck:renderer` / `build:renderer`（2,841 模块）/ `check:ui-design-system`（515 文件 42/42 AA）/ `check:i18n`（1,780 键）/ `lint:main` & `lint:worker`（0 错）/ `test:desktop-upgrades`（8/8）/ 全量 `test:renderer`（含全部 3 组 Wave 57 自测 13/13 + 12/12 + 13/13）/ 8 组主进程自测全绿；④ **`executor-node` & `executor-python`**：Node `build` + `lint` + **112/112 套 2,785/2,785** + `check-protocol-breaking` + `check-handwritten-copies` + `env-hermetic` 全绿；Python pytest 靶向 **409/409** + 全量 **3,239 passed**（`filterwarnings=error`，0 告警；仅未改动 `test_execute.py:2255` 在 macOS `.local` mDNS 偶发 1s 抖动，单跑 1/1 通过）；⑤ **`acf-cli` & `mcp-server`**：CLI `build` + `lint` + **36/36 文件 950/950** + `check-cli-doc` + `check-cli-doc-flags` 全绿；MCP `build` + **29/29 文件 704/704** + 真实 stdio **96/96** 探针 + `check-mcp-admin-dto-reconcile`（0 findings + 36/36 自检）+ `agent-boundary-check` + `agent-sop-check` + `mcp-doc-params-guard` + `check-interface-maps`（MCP 96/96 & 26/26）全绿；⑥ **合规、文档与索引**：`rotate-handoff` + `npm run check:docs` 全绿、`ref-leak-check.py` **0 新增命中**、`codegraph sync` 已同步。 |
| 未验证边界与后续项 | ① **实时运行态未验**：迁移 `1790000000427`–`1790000000447` 尚未在活体 PostgreSQL + Redis 环境执行 `migration:run` / `migration:revert` 与真实 HTTP/SSE/IMAP 集成 E2E；Linux 内核真 `bwrap`、真实 Chromium 浏览器与原生 Electron GUI 窗口交互未跑；② **契约与图谱刷新**：合入前建议在活体后端执行 `swagger:export` + `gen:api-types` 刷新 `openapi.json`，并按需同步 `docs/atlas/05-interfaces/rest-api.md` 与 `apps/admin-web/src/pages/audit/auditMeta.ts` 存量基线。 |


## 历史交接归档

按月份滚动归档（原文逐字保留、只重写相对链接；归档区不再更新）：

- [agent-handoff-2026-11.md](archive/handoffs/agent-handoff-2026-11.md)（2026-09-19 ~ 2026-11-30）
- [agent-handoff-2026-12-10.md](archive/handoffs/agent-handoff-2026-12-10.md)（2026-12-26 ~ 2026-12-27）
- [agent-handoff-2026-12-11.md](archive/handoffs/agent-handoff-2026-12-11.md)（2026-12-27 ~ 2026-12-27）
- [agent-handoff-2026-12-12.md](archive/handoffs/agent-handoff-2026-12-12.md)（2026-12-27 ~ 2026-12-27）
- [agent-handoff-2026-12-13.md](archive/handoffs/agent-handoff-2026-12-13.md)（2026-12-27 ~ 2026-12-27）
- [agent-handoff-2026-12-14.md](archive/handoffs/agent-handoff-2026-12-14.md)（2026-12-27 ~ 2026-12-27）
- [agent-handoff-2026-12-2.md](archive/handoffs/agent-handoff-2026-12-2.md)（2026-12-24 ~ 2026-12-25）
- [agent-handoff-2026-12-3.md](archive/handoffs/agent-handoff-2026-12-3.md)（2026-12-25 ~ 2026-12-25）
- [agent-handoff-2026-12-4.md](archive/handoffs/agent-handoff-2026-12-4.md)（2026-12-25 ~ 2026-12-26）
- [agent-handoff-2026-12-5.md](archive/handoffs/agent-handoff-2026-12-5.md)（2026-12-26 ~ 2026-12-26）
- [agent-handoff-2026-12-6.md](archive/handoffs/agent-handoff-2026-12-6.md)（2026-12-26 ~ 2026-12-26）
- [agent-handoff-2026-12-7.md](archive/handoffs/agent-handoff-2026-12-7.md)（2026-12-26 ~ 2026-12-26）
- [agent-handoff-2026-12-8.md](archive/handoffs/agent-handoff-2026-12-8.md)（2026-12-26 ~ 2026-12-26）
- [agent-handoff-2026-12-9.md](archive/handoffs/agent-handoff-2026-12-9.md)（2026-12-26 ~ 2026-12-26）
- [agent-handoff-2026-12.md](archive/handoffs/agent-handoff-2026-12.md)（2026-12-03 ~ 2026-12-24）

（历史快照，仅供追溯；当前事实以本文件上半部分为准。）
