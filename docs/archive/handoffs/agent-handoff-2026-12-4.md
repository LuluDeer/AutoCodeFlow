# AutoCodeFlow Agent Handoff（历史归档：2026-12）

> **本文件是历史快照，不再更新。** 本文件收录 9 段交接（2026-12-25 ~ 2026-12-26），由
> [`docs/AGENT_HANDOFF.md`](../../AGENT_HANDOFF.md) 滚动切分而来，保留用于追溯当时的决策与验证证据。
> 当前活跃交接请回 [AGENT_HANDOFF.md](../../AGENT_HANDOFF.md)。
>
> 归档理由：主文件长期 append-only 增长到读不动（2026-12 实测 1387KB / 7518 行），
> 而接手时真正需要的是近期上下文，更早的段落属于历史证据。

---

## 本次交接（2026-12-26 · R69 / Wave 32 会话事实与员工可见性）

| 项 | 内容 |
|---|---|
| 范围 | 73 个文件，+11,082 / -101：`apps/admin-api`（agent 读面 + spec）+ `apps/executor-desktop`（渲染层与主进程薄封装）+ `apps/admin-web`（手写类型与夹具）+ 生成物 + 文档。 |
| C1 契约补列 | `AgentSessionDto` 按实体补齐 8 列（titleSource/titleGeneratedAt/titleMessageSeqs/autoResumeCount/backlogReenqueueCount/contextFoldStreak/contextFoldLedger/subagentTimeoutAt），并加**契约对拍单测**（实体列 ⊆ DTO 声明列 ∪ {reviewKey}，未登记即红）。`reviewKey` 剥列逻辑保持（唯一防去重键出网闸）。 |
| C2 等待原因 | `classifyWaitingFor(raw)` 与 `WAITING_FOR_APPROVAL_PREFIX` 同源；服务端派生 `waitingKind`（approval/auto_resume/other）与 `resumeAt`（updatedAt+60s，不改表）；员工列表行加 `waitingFor`/`needsMe`；桌面按分类渲染（`auto_resume` 显示「N 秒后自动重试」，不再说「等待」），**客户端不准用正则猜前缀**。 |
| C3 折叠账本 | `GET agent/sessions/:id/context-folds` → `{streak, entries, truncated, converged}`，白名单投影 + 有界；`context_not_converging` 有可读归因。背景：快照行从不改写 ⇒ 客户端看到的上下文比模型多，「怎么忘了我刚说的」原本无解。 |
| C5 失败可读 | 失败步骤改受控前缀 `[模型调用失败·attempt=n/m·kind=…]`，自动续跑追加 `[自动续跑] 60s 后第 1 次重试（上次：kind）`；拼装与解析同源常量，客户端只解析这一个前缀。等价把「试了 3 次 502」与「401 密钥失效」分开。 |
| C10 队列成因 | 三个队列端点加方法级 `@Roles(ADMIN,USER)` 并**按 owner 收窄**（普通用户只拿到自己会话的交集，**不给全局 count**）；新增 `GET agent/sessions/:id/queue`（复用 `hasLiveJob` 判据 + `assertAgentSessionAccess`）；桌面 `session-queue-view` 显示四态成因，degraded ⇒ 「未知」不冒充 false/0。 |
| C16 交付物分组 | `GET agent/session-deliverables/:sessionId` → 按轮摘要（≤100 轮、`truncated`、空态空数组）+ 桌面 step 行徽标；`added`/`deleted` 在无 changed 记录时为 `null`（「没记录」≠「0 行」）。 |
| C8 审批时效 | pending 与历史投影下发**服务端算好的** `expiresAt`（`expired` 时加 `expiredAt`），管理面列仍不出域；桌面 `approval-expiry` 三态文案（还有 N 天/今天到期/系统已关闭），`approval-link` 把工具调用与审批单关联。 |
| 接线 | 新 `main/acf-console/employee-session-facts.ts`（三条只读通道：queue/contextFolds/deliverables + 7 组 selftest）→ `ipc.ts`、`preload/index.ts`、`electron-api.d.ts`；`package.json` 登记 1 main + 7 renderer selftest。 |
| 守卫链 | 全量 `npm run test:guards:chain` **12/157**，红名单与开工前存量**逐条相同**（零新增）；`check:source-text-contracts` 签约 3 条新条目（STC-156/157/158）后 **158 条已登记 / 扫描发现 161 个读源码 spec 全登记**；`check:size-caps` 按棘轮重签 `agent-runtime.service.ts`（1323→1362 / 最长函数 785→821，理由：失败步骤受控前缀与自动续跑说明的组装点，回滚值已写）。 |
| 验证 | `make check` **19/19**；admin-api `src/modules/agent` 全量 **125 套 / 1434 例**通过；桌面 7 套新渲染 selftest + 主进程 facts 7 组；admin-web `tsc -b` 0 错（补 10 列手写类型与夹具 `expiresAt`）；OpenAPI 链重跑（39 条英文 → x-i18n-en **5805**、response-schema **825/949**、API 参考 976 行）；接线守卫 137 main / 172 renderer；size 基线按棘轮重签两处并写理由；mutation 17 行豁免。 |
| 调研 | `notes/digital-employee-capability-gaps-r69.md`（457 行，16 候选 P0 6 / P1 7 / P2 3）——换轴到**员工能力面**：能力集→工具面投影、MCP 工具按 server/tool 粒度授权、知识库检索做成 agent 工具、检索主体抽象（员工无 AuthUser）、员工运行期写记忆、岗位/任务记忆进上下文、记忆召回打分与记账、能力调用闸接线、入站内容护栏、多知识库、委派链深度与回环。 |
| 边界 | **未做第 4 级**：真 502 续跑倒计时、真 Redis backlogged/stalled、分钟级 TTL 超时收敛、折叠账本与模型实际上下文对拍均未实测。C10 未做「部分可信」中间态；C5 历史旧格式失败步骤不回溯；admin-web 仅补类型未改页面。 |

## 本次交接（2026-12-26 · R68 / Wave 31 执行器健康与协议契约）

| 项 | 内容 |
|---|---|
| 范围 | 39 个文件，+5,566 / -166：`apps/executor-desktop` 26 + `apps/executor-node` 8 + `apps/executor-python` 3 + `packages/executor-protocol` 2 + scripts（size 基线、文本契约）。 |
| C1 冲突可见 | 执行器 `/health` 早就报 `registrationConflict`，但桌面 `applyAdminStatus` 只认 `heartbeatStatus==='ok'`，而 409 冲突恰恰是「心跳成功、令牌取不到」⇒ 托盘永远在线、任务永远不派。现在三态读取（true/false/键缺席=未上报，**缺席不得当 false**），健康面板加固定行，托盘 tooltip 冲突态追加一句；活性判定不动。 |
| C2 资源面 | 新只读 IPC `diagnostics:executor-health`（无入参，避免成为 SSRF 面）→ 白名单投影 cpu/mem/disk/running/max/workerStats/status/registrationConflict；面板加 CPU/内存/磁盘/worker 池四行，`null` 与 `degraded` 各有显式文案，**null 不渲染成 0%**；渲染层不自己发 HTTP。 |
| C3 权威口径 | 并发表与 StatusBelt 的 running/max 优先读 `/health`（`runningTasks`/`maxConcurrentTasks`），取不到才回落既有算法并标「近似」；over 判定保留，`history:get` 分页语义未改。 |
| C7 包推送相位 | `executor-node` 的 `GET /api/update-package/status` 扩成 `{inProgress,phase,packageId,version,error,startedAt}`（相位全来自既有分支，**没有新增 apply 实现**；保留 `inProgress` 兼容）；桌面 `executor-update-status.ts` 投影，坏形状/超时/非 200 ⇒ `unknown`（不冒充 idle），文案只写「已下载待重启/校验失败」，不写「已更新」。 |
| C11+C13 设备事实 | 「我的设备」行内加解释器池与死信：缺键/null = 未上报（不显示「空池」）、空数组 = 明确空池、有值 = 清单并显式标 `available:false`；`deadLetterCount` 同理。数据取自已在调的 `/executors/mine`，无新端点。 |
| C4+C5+C8 协议 | `protocol.json` 补 `/health`、`/health/admin-status` 形状与 `executorNodeOnly` 5 条端点（app-status/app-start/app-stop/app-uninstall/shutdown，含 503+retryable 只允许 true 或缺席）；executor-node 补 `/health/readiness`、executor-python 补 `/health/live`；新增对拍 spec：代码里 `/api/xxx` 字面量集合 ↔ 登记集合，删一条登记或多打一条即红。 |
| 接线 | `ipc-handlers.ts` 注册 health 通道；`preload/index.ts` 加 `getExecutorHealth`；`electron-api.d.ts` 同名声明；`package.json` 登记 2 条 main selftest。 |
| 验证 | `make check` exit 0（11 步）；三套 tsc 0 错；`test:main` / `test:renderer` exit 0；接线守卫 136 main / 165 renderer；executor-node 4 suites / 207 例；`check:i18n` 53 表 1751 键成对；`check:desktop-bundle-drift` 用 `npm run digest:regen` 回填 executor-node 源码摘要（82 输入文件）后通过（产物字节哈希仍由 CI 回填）；`check:size-caps` ipc-handlers 重签 1315→1320（唯一注册入口理由）；mutation/user-facing-language 通过。 全量 `test:guards:chain` 复跑 **12/157 段失败全部为既有存量**（bundle drift 已回填转绿）。 |
| 调研 | `notes/agent-runtime-client-gaps-r68.md`（316 行，16 候选 P1 6 / P2 10）——换轴到 admin-api agent 运行时对客户端可见面：会话读面漏登记 8 列、`waitingFor` 机器码直出且 60s 自动续跑被渲染成「卡住」、上下文折叠账本无读面、LLM 分类重试过程不可读、桌面丢 `approvalId` 导致审批单与工具调用无法关联、工具调用枚举直出、审批 TTL 无倒计时、预算命中原因只进指标、员工对「为什么还没开始跑」零读面、溢写零接线、hooks 从未接入运行路径、取证事件流无 REST、子代理树降级成一个数字、无费用读面、交付物只能单点读。 |
| 边界 | **未做第 4 级**：真 409、真负载资源数字、真热更收敛、真推包相位推进均未实测。C7 无真正 apply；C3 执行器没起时仍回落；协议以现状为准未强行统一历史漂移；python 未跑全量测试。 |

## 本次交接（2026-12-26 · R67 / Wave 30 会话面可用性与无障碍）

| 项 | 内容 |
|---|---|
| 范围 | 41 个文件，+6,838 / -102，全部 `apps/executor-desktop`（含 1 处 size 基线重签）；无中台改动、无迁移、无 OpenAPI 变化。 |
| C3 草稿持久化 | `employee-draft.ts`（按员工+会话分键、4000 字上限、7 天 TTL、坏 JSON/storage 不可用降级不抛）+ SessionPane 恢复/防抖落盘/**发送成功或显式清空后删键**/空串不写/恢复一次可关提示；steerDraft 同样分键。12 例。 |
| C4 会话内查找 | `session-find.ts`（命中模型/环绕/大小写与全角空格归一）+ `SessionFindBar.tsx`；`Ctrl/Cmd+F` 会话内触发、Enter/Shift+Enter 上下条、Esc 关闭、命中行高亮并滚到可视；界面明确「仅搜索已加载内容」。11 例。 |
| C5 SSE 降级可见 | `employee-stream-connection-view.ts` + `SessionStreamStatus.tsx`：重连中「第 N 次重连，约 X 秒」、3 次失败「实时更新已暂停，正在定时刷新」、恢复后消失；SessionPane 存下此前被丢的 `delayMs`。**退避算法未重写**。10 例。 |
| C2 通知定位会话 | `notifier` 回调 `((payload?: {sessionId}) => void)`（无参老回调兼容），合并桶保留最新会话；`employee-focus-target.ts` 归一；`openEmployeeTab(sessionId?)` 在 switch-tab 后透传定位；`index.ts` 注入带参版本。断言并入 `main-index.selftest`（三处注入同一次装配自洽）。 |
| C6 覆盖层无障碍 | `overlays.tsx` Drawer：`role=dialog`/`aria-modal`/`aria-labelledby`（调用方传，缺省不编造）/打开聚焦首个可聚焦元素/Tab 循环/关闭归还焦点/统一 Esc；Popover/Menu 只补 role 与键盘、**不套陷阱**；三处消费者的 Esc 实现收拢到基元。10 组。 |
| C8 已读跨窗口 | 水位从各窗口 localStorage 收敛到主进程单一存储（`employee-notification-seen.ts`，坏文件/超限/写失败降级）+ get/set/changed 三通道（写入后广播全部窗口）+ 渲染层优先走桥、桥缺失回退本地并标注「本机」。主进程 19 例 + 渲染 16 例。 |
| 接线 | `ipc.ts` 注册 seen 三通道；`preload/index.ts` + `electron-api.d.ts` 加 `employeeNotificationSeenGet/Set` 与 `onEmployeeNotificationSeenChanged`；`package.json` 登记 1 条 main + 5 条 renderer selftest；`tsconfig.selftest.json` 新增 include。 |
| 验证 | `make check` exit 0（改动文件推断受影响包，6 步全过）；三套 tsc 0 错；`test:main` / `test:renderer` exit 0；接线守卫 134 main / 165 renderer；`check:size-caps` 新增清零（main-index.selftest 重签 521→560 并写理由；notifier-rules.selftest 加 ALLOW）；`check:mutation-residue`、`check:user-facing-language`、ui-design-system 均通过。 全量 `test:guards:chain` 复跑 **12/157 段失败全部为既有存量**，本轮无新增红。 |
| 调研 | `notes/客户端与执行器缺口-r67.md`（204 行，14 候选 P1 4 / P2 10）——**换轴到执行器健康与协议契约**：执行器 409 慢性冲突在三端各断一段、本地 `/health` 富状态零消费、『运行中』两套口径与权威 `runningCount` 无人读、`/health` 与 admin-status 未进协议且字段已漂移、探针路径两端不对称、停机排水窗口不可见、包推送在途/失败无归因、5 条 node-only 端点未进协议、热更字段一律 stop+start、产物保留期不可见、解释器池清单零展示、沙箱三态被压成二态、死信计数零展示、执行器列表截断信号无人消费。 |
| 边界 | **未做第 4 级验收**：真 Electron 的草稿重启恢复、`Cmd+F` 长会话定位、断网重连与降级提示、真通知点击、真双窗口已读同步、真读屏/纯键盘走查，均只到第 2 级。C3 无跨窗口冲突合并、TTL 用本机时钟；C4 只搜已加载窗口；C2 合并桶点旧通知落最新会话；C8 仍不做跨设备（属服务端已读 ADR）。 |

## 本次交接（2026-12-26 · R66 / Wave 29 幂等发送、@引用与多窗口）

| 项 | 内容 |
|---|---|
| 范围 | 59 个文件，+5,632 / -65：`apps/executor-desktop` 36 + `apps/admin-api`（幂等键 + 迁移 362 + spec）+ OpenAPI 生成物 + 文档（handoff 轮转、迁移登记表、infra 计数、size 基线重签）。 |
| C6 幂等发送 | `agent_steps.clientMessageId varchar(64) NULL` + **部分**唯一索引 `uq_agent_steps_client_message(sessionId, clientMessageId) WHERE clientMessageId IS NOT NULL`（迁移 `1790000000362`）。为什么用 DB 唯一：重试与首次可能落在两副本，读-写有窗口，唯一索引把「判定+写入」压成原子；撞 23505 且属于本索引 ⇒ 回读首次行按幂等成功返回 `deduplicated: true`，**别的冲突原样外抛**。幂等早退放在**终态判定之前**（首次可能已把会话跑到终态，按 `rejected_terminal` 回会让客户端永久重试）。客户端 `OutboxItem.id` 入队即生成、重试原样复用，直发也生成一个；字符集 `[A-Za-z0-9_-]{1,64}`。后端 3 suites / 35 tests。 |
| C8 @ 引用 | `employee-mention.ts` 纯函数（触发判据/过滤/分组/token/插入位置/IME）+ `EmployeeMentionPopover.tsx` + SessionComposer 接线；候选只由 props 派生（产物来自会话、步骤来自 `detail.steps`），插入纯文本 `@artifact:<name>` / `@step:<seq>`，**不新增后端、不改发送协议**；无候选不开空浮层。34 例。 |
| C11 托盘入口 | `main/tray-employee.ts` 把 attention 视图映射成「数字员工：待审批 N · 待生效 M」+「打开数字员工」；`degraded`/未知显示「—」**不显示 0**；只在数值变化时 rebuild。selftest 覆盖计数归一/信息行/菜单片段/重建判据/接线锚点。 |
| C12 独立窗口 | `main/employee-window.ts` 单例窗（复用 sharedWebPreferences + hardenWindow + 导航守卫，加载同一 renderer + `#employee`，did-finish-load 投白名单 `{sessionId, employeeId?}`）；窗口层经 `acf-console/deps.ts` 的注入缝交给 IPC（直接 import 会成环），未注入回 `rejected/create-failed`；channel `acfConsole:employeeSessionPopout`。主进程 13+4 例、渲染 14 例。 |
| C15 会话置顶 | `acf.employee.pinned.<employeeId>`（去重、上限 50、FIFO 淘汰）+ 星标切换 + 置顶排最前且保持组内原序 + 清空二次确认 + 损坏回退；不改后端。16 例。 |
| 接线 | `ipc.ts` 注册 popout（其余三个模块自注册或在既有处）；`preload/index.ts` + `electron-api.d.ts` 加 `employeeSessionPopout`；`package.json` 登记 3 条 main + 3 条 renderer selftest；`tsconfig.selftest.json` 加 4 个 include。 |
| 验证 | `make check` **18/18**；三套 tsc 0 错；`test:renderer` / `test:main` exit 0；接线守卫 133 main / 160 renderer；OpenAPI 链重跑（补 2 条英文 → x-i18n-en 5745、API 参考 973 行）；`check:migrations` 通过（301 个迁移全注册，下一可用 `1790000000363`）；`check:infra-doc-counts` 同步 301；`check:mutation-residue` 通过（12 行豁免）；`check:size-caps` 本轮新增清零（agent-session.service 按口径重签 1341→1348 并写明理由；SessionPaneParts/useEmployeeOutbox 加 ALLOW）。 全量 `test:guards:chain` 复跑 **12/157 段失败全部为既有存量**（首跑多出的 `check:atlas-counts` 已随迁移自述同步修绿）。 |
| 调研 | `notes/客户端与执行器缺口-r66.md`（200 行，14 候选 P1 7 / P2 7）：macOS 自更新签名判据死通道、原生通知点击不定位会话、员工会话草稿不持久化、会话内查找缺失、SSE 降级无可见状态、覆盖层缺 dialog 语义、运行时下载无操作面、通知已读多窗口不一致、产物不能批量保存、诊断包三件套、执行器能力键无漂移守卫、已下载包清单不可见、常用语不能改、长列表虚拟化剩余热点。 |
| 边界 | **未做第 4 级验收**：真 PG 并发压测（单测覆盖唯一冲突分支）、真托盘与 Linux 菜单分支、真多窗口/多显示器、@ 浮层真输入法、置顶重启持久化，均只到第 2 级。迁移未做 revert drill。`deduplicated` 为新增可选字段（旧客户端忽略）。C12 窗口尺寸不持久化、`setWindowOpenHandler` 仍一律 deny。C15 多窗口不同步（r66 C8）。本机真实 PG 的 2 套 employee quota spec 仍因 `column Capability.publishedVersionId does not exist` 红，与本轮无关。 |

## 本次交接（2026-12-25 · R65 / Wave 28 通知归属、会话标题与运行时清单）

| 项 | 内容 |
|---|---|
| 范围 | 52 个文件（16 新 / 36 改），+8,184 / -201：`apps/executor-desktop` 41 + `apps/admin-api`（审批投影 + titleSource 投影 + spec）+ 发布链（release-desktop.yml / electron-builder.yml / .gitignore）+ OpenAPI 生成物 + docs。 |
| C1+C2 通知中心 | 新增 `source:'stalled'`（key 用 `stalled:<approvalKey>`，与 `approval:<key>` 不撞；`decidedAt` 作时间、`consumeFailure` 出人话原因、有会话可跳）；`stalledTotal` 缺失/null/坏值 ⇒ null 未知**不冒充 0**。给 `employeeId` 时多取一次 `GET /api/employee-desk/:employeeId/sessions`（≤5 页/500 条）按 `sessionId` 过滤审批与卡点行；集合读取失败/形状不可信/超上限 ⇒ `degraded` 并隐藏这两类行；`counts` 与 `stalledTotal` 仍全平台口径，`scope`（global/employee）如实回传由渲染层标注。主进程 29 + 渲染 25 例。 |
| C3 会话标题 | 新 channel `acfConsole:employeeSessionTitleSet`（PATCH `/api/agent/session-title/:sessionId`）与 `...Regenerate`（POST `.../regenerate`）；客户端先 trim + 1..255 + UUID 校验，非法入参零请求；`EmployeeCenter` 行内编辑、`titleSource === 'user'` 显示「已手动命名」并隐藏「重新生成」。中台 `EmployeeDeskSessionItemDto` 补 `titleSource`（`employee-thread.service` 的会话历史 SQL 多选一列）。主进程 17 + 渲染 37 例。 |
| C9+C14 审批历史 | `listApprovals` 加方法级 `@Roles(ADMIN,USER)` + `assertAgentSessionAccess`（非本人与不存在**同形** 404）+ **白名单投影**（`policyFingerprint`/`expiresAt`/`revokedAt`/`revokedBy`/`requiredApprovers`/`cosignStatus` 出域；`preview`/`argsDigest` 保留，理由：admin-web 审批「入参」列依赖且 pending 面已对 USER 透出同一份脱敏截断）；投影抽到 `approval-history-projection.util.ts` 让控制器回 size-caps 基线。桌面新 channel `acfConsole:employeeSessionApprovals` + `SessionApprovalHistory` 小节；导出补产物清单与已决审批（`expired` 与 `pending` 刻意分开、带处置人）。后端 3 suites/38 tests、主进程 14 + 渲染 15 例。 |
| C5 崩溃闸门 | `main/renderer-crash-recovery.ts`：30s 内最多自动恢复 2 次，第 3 次改载**静态 fallback 页**（原因 + 手动「重新载入」）并 warn 一次；`did-finish-load` 后 30s 无崩溃才清计数；`dispose()` 清定时器空转。`retryUrl` 经属性转义落进 `data-retry`，内联脚本只读数据集，**不拼未转义文本**（有反证）；fallback 页无远程资源。`window-manager` 两处注册（向导窗/主窗）都生效。19 组断言。 |
| C4 运行时清单 | `apps/executor-desktop/scripts/gen-runtime-manifest.cjs`（staged `resources/playwright` → store-only zip → `sha256`/`sizeBytes`/`contents`；`--require-revision-match` 校对 `playwright-core/browsers.json`；`--optional` 只在未配置 CDN 时跳过）+ 16 项 selftest；`apps/executor-desktop/electron-builder.yml` extraResources 带上它；发布链改「build → 生成清单 → electron-builder」三步并在安装包里断言存在，**只在 `ACF_RUNTIME_CDN_BASE` 配置时生效**（未配置则删掉陈旧文件，删仓库 variable 即回退）；清单是构建期产物，`.gitignore` 不入库。 |
| 接线 | `ipc.ts` 注册三个新模块；`preload/index.ts` + `electron-api.d.ts` 加 `employeeSessionApprovals` / `employeeSessionTitleSet` / `employeeSessionTitleRegenerate`；`package.json` 登记 5 条 selftest 与 `gen:runtime-manifest`/`test:runtime-manifest`；`tsconfig.selftest.json` 加 4 个 include。 |
| 验证 | `make check` **18/18**；三套 tsc 0 错；`test:renderer` / `test:main` exit 0；接线守卫 130 main / 157 renderer；OpenAPI 链重跑（补 3 条英文映射 → x-i18n-en 5743、response-schema 822/946、API 参考 973 行）；跨面守卫 sweep 全过；`check:mutation-residue` 通过（14 行豁免）；`check:size-caps` 本轮新增清零（控制器投影抽 util；EmployeeCenter/SessionPane/notification-center.selftest 三处既有文件加 ALLOW）。handoff 已轮转（24 段留存 / 10 段归档，135.4KB → 96.2KB）；全量 `test:guards:chain` 复跑 **12/157 段失败全部为既有存量**，本轮无新增红。 |
| 边界 | **未做第 4 级验收**：真 `render-process-gone`、fallback 页真渲染、真 PATCH 重命名、真审批历史/导出、清单在真 electron-builder 与安装包断言里，均只到第 2 级（纯函数 + 内存替身 + 源码静态守卫）。C4 仍无生产 CDN 基址与远端 zip（未配置 ⇒ `reason=config` 与今日一致，发布者须自行上传同一份 zip）。C1/C2 归属上限 500 条、超限显示「归属不可知」。本机真实 PG 下 `src/modules/employee` 2 套 spec 因 `column Capability.publishedVersionId does not exist`（本地库未迁移）红，与本轮改动无关。 |

## 本次交接（2026-12-25 · R64 / Wave 27 附件摘录与归档撤销）

| 项 | 内容 |
|---|---|
| 范围 | 38 个文件（7 新 / 31 改），+4,126 / -94；`apps/executor-desktop` 29 + `apps/admin-api`（归档 DELETE）+ OpenAPI 生成物（openapi/api-types/api-reference/baseline）+ docs。 |
| C5-A 附件文本摘录 | 新 channel `acfConsole:employeeLocalFileExcerpt`（`{sessionId}`）：建票 → bind → 原生选文件/确认（「将把该文件前 2000 字符附入发给员工的消息」）→ decision → 仅 approved 后读文本 → 返回 `{status:'excerpt',name,text,truncated}`；**不调 `/answer`（无模型调用）**，票据留 approved 至过期；2000 字符码点安全截断；`employee-local-attachment.ts` 引用块 `【附件：…】…【附件结束】` 拼进 draft（≤4000 预算、剩余 <40 拒绝、不自动发送）；SessionComposer 加 Paperclip 按钮；`employee-local-file-access.ts` 最小导出 helper。主进程 19 + 渲染 18。 |
| C2 归档撤销 | `DELETE /api/employee-session-archives/:id` → 200 被删归档行；404 同形（不存在/他人/重复删除）；`remove(id,user)` 同 findOne 归属口径（ADMIN 可越过属主；条件删除 affected=0 → 404）；删除后可重新归档。后端 2 suites / 28 tests（含真 PG 9）。桌面 channel `acfConsole:employeeSessionArchiveDelete`；`useEmployeeDesk.unarchiveSession` 本地移除 + 清理 archivedThreadIds/archivedSessionIds + 刷新；`EmployeeArchiveDrawer` 行内二次确认「取消归档」、失败可重试；旧桥缺方法禁用并提示。主进程 9 + 渲染 11。 |
| C11 能力 join | `my-devices-view.ts` 接受 `executors`（listMyExecutors 的 data），按 node.executorId 大小写不敏感 join capabilities（node 自带优先；空数组=empty、未匹配=missing 未回传）；`MyDevicesCard` 并行拉 listMyNodes + listMyExecutors，后者失败不升级整卡错误。54 例 selftest（+12）。未改中台 DTO。 |
| C14 预览定位 | `artifact-preview.tsx` 保存成功（tone=success 且属当前产物）显示「在本机定位」→ `revealSavedArtifact`；取消/失败不显示、busy 禁用、关闭/换产物清提示。`artifact-reveal.selftest` 18→22。 |
| 调研 r63 | `/Users/zou/project/opensource/notes/客户端与执行器缺口-r63.md`（216 行，15 候选 P0 3 / P1 6 / P2 6）。P0：C1 通知中心补 stalled 源、C3 员工会话重命名/重新生成标题（后端 session-title 已就绪）、C4 runtime-manifest.json 无生成方/未进 extraResources。推荐下一批：①C4 runtime-manifest → ②C3 重命名 → ③C1+C2 通知中心 → ④C5 渲染进程崩溃恢复次数闸门 → ⑤C9 会话审批历史只读 → ⑥C8 @引用 → ⑦C6 发送幂等键 clientMessageId → ⑧C7 二进制附件 ADR。 |
| 接线/生成物 | ipc.ts 注册 excerpt handler；preload 加 `employeeLocalFileExcerpt`、`employeeSessionArchiveDelete`；electron-api.d.ts 同步；package.json 登记 attachment/excerpt selftest；OpenAPI 导出后补 1 条英文映射 → x-i18n-en 5741；response-schema 822/946；API 参考 973 行；api-types 重生；跨面守卫全通过；`check-desktop-selftests-wired` 127/155。 |
| 验证（最高第 2 级 + 后端真 PG） | `make check` **18/18**；desktop typecheck renderer/main/selftest 0 错；`test:renderer`、`test:main` exit 0；新 selftest 19/9/18/22/54/11；后端 session-archive 2 suites 28 tests（含真 PG 9）；`check:user-facing-language`、`check:mutation-residue` 通过（14 行同行豁免）；`check:size-caps` 本轮新增清零（excerpt selftest 压回 300、my-devices selftest 与 EmployeeArchiveDrawer 头部 ALLOW）；全量 `test:guards:chain` 复跑 **12/157 段失败全部为既有存量**，本轮无新增红。**未做**真 Electron 第 4 级验收。 |
| 边界 | C5-A 未真机（原生对话框/bind/decision），postTicket 镜像实现，票据留 approved 至过期，摘录含「【附件结束】」边界歧义（观感）；C2 客户端未真机、并发删除未真 PG 压测；C11 能力真值未实测、悬空 executorId 落 missing；C14 仅内存替身。 |

## 本次交接（2026-12-25 · R63 / Wave 26 会话性能与客户端体验）

| 项 | 内容 |
|---|---|
| 范围 | 51 个文件（27 新 / 24 改），+10,052 / -110，全部 `apps/executor-desktop`；无中台改动、无迁移、无错误码、无 OpenAPI 变化。 |
| C7 长会话窗口化 | `session-windowing.ts`（窗口边界/实测行距/上下 spacer 守恒/贴底/锚点）+ `session-windowing-view.ts` hook；`SessionMessageList` 改真窗口化（≤60 行仍全量）；`focusSeq` 3s pin 不跟随底部；「显示更早的消息」每次 +40 行。**边界**：Cmd+F/全选只覆盖已渲染步骤（全文走导出）；打开长会话默认落最新。21 例 selftest。 |
| C14 产物定位 | `acfConsole:employeeArtifactReveal`（只传 `{sessionId?,executionId,name}`，无 path）；内存白名单仅登记本进程 rename 成功后的绝对路径（200 FIFO）→ `shell.showItemInFolder`；未命中 `not_saved`。产物提示条加「在本机定位」。18 例 selftest（含真 fs）。 |
| C6 通知中心 | `acfConsole:employeeNotificationFeed` 三源聚合（approvals/pending、inbox/counts、主动汇报）；每源独立 degraded、失败不当 0；本地已读水位 `acf.employee.notifications.seen.<employeeId>`；`EmployeeNotificationCenter` 挂 `EmployeeDrawer`；审批行可 `onOpenSession`（已接 `desk.openSession`），汇报行只展示。主进程 16 + 渲染 21。 |
| C9 任务板就地更新 | `acfConsole:employeeTaskBoardUpsert`（PUT + `expectedVersion` 必填 ≥1；patch 仅 state/expectedVersion；state ≤64KiB）；行内「完成/打回/备注」、乐观更新、失败回滚、409 冲突提示「任务已被更新，请刷新后重试」；`state.status` completed/pending；一次一行在飞。主进程 15 + 渲染 13 + 既有 7。 |
| C11 我的设备 | `my-devices-view.ts` + `MyDevicesCard.tsx` 挂 ConsoleReadyPanel；`node/mine` 多设备只读（在线/离线/孤立/吊销/未知明确区分；本机前 8 位唯一前缀；能力 missing≠empty；无写按钮）。42 例 selftest。**缺口**：node/mine DTO 不回传 capabilities → 远端设备显示「中台未回传能力清单」。 |
| C10 快捷键 + 系统热键 | `SHORTCUT_ACTIONS` 13→16：`employee-inbox=i`/`employee-last=l`/`employee-new-session=o`（与既有默认无冲突；输入框保护）；App 分发 `acf:employee-shortcut` DOM 事件 → EmployeeModule `resolveEmployeeShortcutEffect`；上次目标本地键 `acf:employee:last-target`。系统热键默认关闭、`CommandOrControl+Shift+E` 只唤起主窗、失败 reason invalid/unsupported/conflict 如实回滚；`config-store` 新增 GlobalShortcutConfig；设置页 `GlobalShortcutToggle`。122 assertions + 主进程 selftest。 |
| 接线 | ipc.ts 注册 notification-feed/taskboard-write/global-shortcut 三组；preload 加 6 个方法（artifactReveal/taskBoardUpsert/notificationFeed/globalShortcutStatus/globalShortcutSet + 既有 status 透传）；electron-api.d.ts 同步；EmployeeModule `onOpenSession`；ConsoleReadyPanel `MyDevicesCard`；package.json 登记 9 个新 selftest；`check-desktop-selftests-wired` 126/154 通过。 |
| 验证（最高第 2 级） | `make check` **6/6**；typecheck renderer/main/selftest 0 错；`test:renderer`、`test:main` exit 0；新增 selftest 主进程 3 套（16/15/global-shortcut）+ 渲染 6 套（21/18/21/13/42/122 assertions）；`check:user-facing-language`、`check:mutation-residue` 通过；`check:size-caps` 本轮新增清零（EmployeeCenter/SessionPane 压回 300、taskboard-progress selftest 头部 ALLOW）；`employee-artifact.selftest` 期望 channel 2→3 已同步；全量 `test:guards:chain` 复跑 **12/157 段失败全部为既有存量**，本轮无新增红。**未做**真 Electron / 真中台 / 真 PG 第 4 级验收。 |
| 边界 | 窗口化未真机测滚动/测量（±1 行抖动）；C14 预览对话框无定位按钮、白名单重启清空；C6 汇报行无 sessionId 不跳、stalled 不在本切片；C9 未真栈验证 version/409；C11 远端能力列缺口；C10 globalShortcut 跨平台/输入法未测、冷启动竞态只切页签。 |

## 本次交接（2026-12-25 · R62 / Wave 25 会话检索归档与离线发送）

| 项 | 内容 |
|---|---|
| 范围 | 49 个文件（32 新 / 17 改），+11,068 / -59；`apps/executor-desktop`（46）+ `apps/executor-python`（3）；无中台改动、无迁移、无错误码、无 OpenAPI 变化。 |
| C1 会话全文检索 | 新 channel `acfConsole:employeeSessionSearch` → `GET /api/agent/session-query/search`（q 1..100、limit 1..50、cursor 原样）；`EmployeeSearchDrawer`（片段仅文本渲染、分页、ESC、错误态）；命中解析 `session.contextJson.employeeId` 后打开会话并 `focusSeq` 滚动高亮（`SessionPaneParts` 加 `data-step-seq`）；`EmployeeSessionItemView` 保留可选 `threadId`。主进程 10 + 渲染 10 例。 |
| C2 会话归档 | 新 channels `employeeSessionArchiveCreate/List/Get`；历史行归档（二次确认、已归档徽标按 threadId）+ `EmployeeArchiveDrawer` 归档视图；**无撤销端点，不做撤销**；404 同形不区分。主进程 7 + 渲染 7 例。 |
| C3 审计时间线 | 新 channel `acfConsole:employeeAuditResource`（resource 白名单 employee/employee_grant/employee_grant_request）→ `GET /api/audit/resource/:resource/:resourceId`；403 独立态（`AcfConsoleResult` 加可选 `status`，preload 透传）；`EmployeeAuditSection` 分页 20 + 加载更多，文案「员工与授权的活动记录（不含会话审计）」。主进程 11 + 渲染 17 例。 |
| C8 在岗时段 | 新 channel `acfConsole:employeeWorkScheduleGet` → `GET /api/employees/:id/work-schedule`；`work-schedule-view.ts` 纯函数（时区/跨日/周末/边界秒/非法时区），`WorkScheduleLine` 一行只读（null/disabled 按全时；注明时区与「在岗≠算力」）。主进程 4 + 渲染 20 例。 |
| C4 离线发送队列 | `employee-outbox.ts`（每会话 20、TTL 24h、4000 字、四字段落盘、steer 拒绝、FIFO）+ `useEmployeeOutbox.ts`（FIFO 补发、busy 锁、online/15s 重试、切会话 generation）+ `OutboxPanel.tsx`；lead 接入 `SessionPane`（`useEmployeeSendDirect` 不经 busy 闭包闸）与 `SessionComposer`（`trySendNow` → 失败 `enqueue`，入队成功才清草稿）。28 例 selftest。**无 exactly-once**（响应丢失可能重发一次）。 |
| C12 诊断包 | 新 channel `acfConsole:diagnosticsExportBundle`：固定 3 个 zip 条目 `health.json`/`logs.txt`/`config.json`（store-only zip + `extractZipArchive` roundtrip 自测）；逐值脱敏反证；日志尾 500 行/512KB；`config.json` 投影 + 逐值脱敏；零网络请求（探针行 unknown，`networkProbes:'skipped'`）；HealthPanelCard 加「导出诊断包」按钮（桥缺失隐藏）。 |
| C13 python 状态面 | `apps/executor-python/routers/health.py` 新增 `GET /health/admin-status`，10 字段与 node 同形；未注册 `unknown` 不当 offline；`record_registration`/`record_heartbeat` 接入 `main.py`；`registrationConflict` 同源；pytest 12 passed（既有 47+35 回归通过）。 |
| 接线 | ipc.ts 注册 5 组新 handler；preload 加 7 个方法 + `AcfConsoleResult.status` 透传；electron-api.d.ts 同步；package.json test:main/test:renderer 登记 10 个新 selftest；`check-desktop-selftests-wired` 通过（123/148）。 |
| 验证（最高第 2 级） | `make check` **6/6**；typecheck renderer/main/selftest 0 错；`test:renderer`、`test:main` exit 0；新增主进程 5 套 + 渲染层 5 套 selftest（10/7/11/4/diag + 10/7/17/20/28）；pytest 12 passed；`check:user-facing-language`、`check:mutation-residue` 通过；`check:size-caps` 本轮新增清零（`sendDirect` 抽 hook、SessionPane 压回 300 行、outbox selftest 头部 ALLOW）；全量 `test:guards:chain` 复跑 **12/157 段失败全部为既有存量**，本轮无新增红。**未做**真 Electron / 真中台 / 真 PG 第 4 级验收。 |
| 边界 | 搜索/归档/审计/在岗时段/滚动高亮未真栈验证；C4 无 exactly-once、无跨标签页锁；审计仅 3 种资源（不含 agent session）；归档只取前 100 条做徽标；诊断包零网络探测、仅当天主日志；python `adminApiReachable` 首个心跳前为 null。 |

## 本次交接（2026-12-25 · R61 / Wave 24 客户端目录级本地授权）

| 项 | 内容 |
|---|---|
| 范围 | 29 个文件（12 新 / 17 改），+3,139 / -9；`apps/executor-desktop` + `apps/admin-api`（1 迁移 361、4 源文件、4 spec）+ `apps/admin-web`（api-types 生成物）+ docs。 |
| ADR-056 | `docs/adr/adr-056-client-employee-directory-access.md`（107 行，Accepted）：复用 `local.file.read` 与既有票据状态机，不新增 capability key / 审计 action；`scope` 非权限位；会话内一次性、原生目录选择 + 原生确认；顶层普通文件、扩展名白名单、20 文件 / 64 KiB 单文件 / 聚合 UTF-8 ≤15360 字节；超限单标记；审计不记文件名；`docs/adr/README.md` 已加行。 |
| C6 中台 | 迁移 `1790000000361-AddEmployeeLocalFileAccessScope.ts`：`scope varchar(16) NOT NULL DEFAULT 'file'`（无 CHECK，DTO `@IsIn` + 服务层校验，非法 400 既有码）；`POST .../sessions/:sessionId` 可选 body `{scope}`，缺省 file（旧无 body 兼容）；Bind/decision/answer 形状不变、不回显 scope。local-file-access 5 suites / 19 tests（新增 13）；`check:migrations` 15/15、`check:migration-symmetry` 21/21。 |
| C6 桌面主进程 | `employee-local-directory-access{,-pure}.ts`：channel `acfConsole:employeeLocalDirectoryAsk`（入参 `{sessionId, question}`，结果同单文件形状）；建票 `{scope:'directory'}` → bind → `showOpenDialog(openDirectory+noResolveAliases)` → 原生确认（员工名 + `<目录名>（N 个文本文件，约 M KiB）`）→ decision → 仅批准后读取 → answer；复用 `createEmployeeFileAccessHandler().run` 独立实例 + 既有 isCurrent facts；聚合 **UTF-8 字节 ≤15360**（按码点安全切，6000 汉字反证）、单文件 64 KiB 前缀、20 文件上限、符号链接/二进制跳过、批准后整单复核 dev/ino/size/mtime/ctime 任一变动 fail-closed 零上传。12 组 selftest。 |
| C6 UI | `employee-local-directory-ask.tsx` + `local-directory-ask-view.ts`（12 tests），SessionPane 在「询问本地文件」旁挂「询问本地目录」；状态中文文案、切会话清空、在途序号失效、缺桥不崩、不展示路径/文件名、不落盘。 |
| 接线 | `ipc.ts` 注册目录 handler；preload 加 `employeeLocalDirectoryAsk`；`electron-api.d.ts` 加声明；`package.json` test:main/test:renderer 登记新 selftest。 |
| OpenAPI/文档 | 导出后补 1 条英文映射（`本地访问范围：file=单个文件（缺省），directory=整个目录`）→ x-i18n-en 5740；response-schema 821/945；API 参考 972 行；api-types 重生；`PLAN-CLAIMS` 361；atlas admin-api README 迁移 299→300 + 末迁移名；infra `deployment-and-ci.md` 迁移数 299→300。 |
| 调研 | `/Users/zou/project/opensource/notes/客户端与执行器缺口-r60.md`（243 行，15 候选 P0 3 / P1 5 / P2 7）：P0 C1 员工会话全文检索、C2 会话归档、C3 审计时间线（后端已就绪、客户端零接线）；推荐下一批 C1→C2→C3→C4 离线发送队列→C5-A 附件文本摘录→C7 长会话窗口化→C12 诊断包导出（另 C13 executor-python 缺 `/health/admin-status`）。全部静态探查级。 |
| 验证（最高第 2 级） | `make check` **18/18**；desktop `typecheck:renderer`/`tsc tsconfig.json`/`tsc tsconfig.selftest.json` exit 0；`test:renderer`、`test:main` exit 0；新增主进程 12 组 + 渲染层 12 例；admin-api local-file-access 5 suites/19 tests；跨面守卫全通过；`check:mutation-residue` 通过；`check:size-caps` 本轮无新增红；全量 `test:guards:chain` 复跑 **12/157 段失败全部为既有存量**，本轮无新增红。**未做**真 Electron / 真中台 / 真 PG 第 4 级验收。 |
| 边界 | 仅员工模块通道接 scope（工作台仍单文件；目录链路为镜像实现，已登记已知债）；超预算单一总截断标记不逐文件列名；`scope` 不进审计（票据行过期 1 小时内清理）；Windows 无 O_NOFOLLOW 返回 unsupported 未实测；原生目录选择/确认与端到端未真机验证。 |
