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

## 本次交接（2026-12-25 · R60 / Wave 23 客户端数字员工二期）

| 项 | 内容 |
|---|---|
| 范围 | 48 个文件（46 个 `apps/executor-desktop` + 2 个 `apps/admin-api` 为 C9 分页正确性的极小修复）；+10,555 / -71；无新错误码、无新迁移、无 OpenAPI 变化。 |
| W23-1 C5 本地文件问答 | `employee-local-file-access*.ts`（channel `acfConsole:employeeLocalFileAsk`：建票 → bind → 原生选文件/确认 → decision → 读文件 → answer，fail-closed）+ `employee-local-file-ask.tsx`/`local-file-ask-view.ts`，已挂 `SessionPane`（`SessionArtifactsSection` 之后）。7+11 selftest。**未跑真 Electron/真中台**。 |
| W23-2 C9 历史分页 | `api.listSessions` 透传 page/pageSize；`useEmployeeDesk` 加载更多（并发锁、切员工重置、seq 作废）；`EmployeeCenter` 加载更多 + 已加载摘要 + 仅已加载项过滤；`session-paging.ts` 纯函数。20 selftest。`admin-api employee-thread.service.ts`：`ORDER BY last_active_at DESC, id DESC` + total 计数同 `INNER JOIN agent_sessions`；既有 spec 18/18。 |
| W23-3 C11 常用语库 | `prompt-library.ts`（50 条上限、清洗、淘汰最旧、每员工 localStorage key、异常退化内存）+ `PromptLibraryMenu.tsx`（搜索/插入/保存当前输入/删除二次确认）+ `prompt-library-texts.ts`，挂 `SessionComposer`。22 selftest。 |
| W23-4 C13 离线缓存 | `employee-session-cache*.ts`（userData JSON、0600、原子 rename、条数/大小上限、清洗）；channel `employeeSessionCacheGet/Put/Clear`；`SessionPane` 首屏缓存、失败托底 + 「本机缓存」提示、成功回写（签名去重）。主进程 16 selftest。 |
| W23-5 C14 本机日志跳转 | `employee-local-execution.ts`（channel `employeeLocalExecutionLookup`：读本机 meta 历史查 executionId，命中返回原样 id/taskId；读不了返回 error 不冒充 not found）+ `LocalExecutionLink.tsx`/`local-execution-link.ts`，已挂产物行（found → `requestTabSwitch('history',{historyExecutionId})`；not found 明说）。16+15 selftest。 |
| W23-6 C15 macOS gui | `gui-capability.ts` 平台判据 + `gui-capability-driver.ts` 工厂（darwin 用 `UnsupportedGuiDriver`，不 probe）；`agent-host.ts` 两处入口接线；`agent-matrix.ts`/`agent-section-parts.tsx`/settings texts 显示「不可用（macOS）」与替代能力。本机 macOS 真进程内取证；`gui.selftest` 扩展反证。 |
| W23-7 C7 运行时归档 | `runtime-archive.ts`（纯 Node zip 解压：stored/deflate、路径逃逸/重复/符号链接/加密/ZIP64/方法/限额闸门、CRC32、权限位、逐文件 sha256 校验、暂存换入）；`runtime-downloader.ts` manifest `type:'archive'` 校验；`runtime-provisioner.ts` archive 分支（复用命中零网络 → 下载 → 解压 → 校验 → 换入 → 清 staging；归档违规归 integrity）。18 段 selftest；既有 provisioner 7 段 / downloader 43 条不回归。 |
| 验证（最高第 2 级） | `typecheck:renderer` / `tsc -p tsconfig.json --noEmit` / `tsc -p tsconfig.selftest.json --noEmit` exit 0；`npm run test:renderer` exit 0；`npm run test:main` exit 0；`check-desktop-selftests-wired` 通过（117/142）；新增 selftest **8 套 125 例**；`make check` **6/6**；`check:user-facing-language`、`check:mutation-residue` 通过；`check:size-caps` 本轮新增清零（缓存 selftest 拆三段、SessionPane 缓存提示条抽组件、useEmployeeDesk 头部 ALLOW）；admin-api `employee-thread.service.spec.ts` 18/18；`check:desktop-bundle-drift` 因 C15 改了 worker bundle 输入曾报源码摘要漂移 → 已 `build:agent-worker` 重打并回填 `agent-worker-bundle.sha256`（source-digest + 字节哈希，28 输入）；全量 `test:guards:chain` 复跑 **12/157 段失败全部为既有存量**，本轮无新增红。**未做**真 Electron / 真中台 / 真 PG / 真 CDN 第 4 级验收。 |
| 边界 | C5 未真机验证（静态认为 console 会话可建票，线上拒则 unavailable）；C13 无渲染层独立 selftest；C14 每次点击全量读 meta；C15 只做诚实边界（macOS 驱动未实现，未在打包后看设置页）；C7 未改 electron-builder.yml/release、未产 runtime-manifest.json、CDN archive 粒度未核实、ZIP64 明确拒绝、整包入内存；C9 未真 PG 验证两页不重不漏。 |
| 补位/异常 | `w23-offline` 收尾消息内容跑题，lead 已人工核验其落盘文件（缓存纯逻辑/IPC/桥/SessionPane 接线）并通过 typecheck + selftest 后才采信；其余切片回报正常。 |

## 本次交接（2026-12-25 · R59 / Wave 22 客户端个人节点优先）

| 项 | 内容 |
|---|---|
| 方向 | 用户指出前几轮全在中台（`apps/admin-api` / `admin-web`，`executor*` 0 文件）。本轮转向**客户端个人节点优先**：61 个文件全部在 `apps/executor-desktop`（34 新 / 27 改，+12,272 / -64），中台零改动；无新错误码、无新迁移、无 OpenAPI 变化。 |
| W22-1 C3 主动汇报 | `main/acf-console/employee-desk.ts` 新增 `getEmployeeProactiveReports` / `getEmployeeProactiveMute` / `setEmployeeProactiveMute`；`employee-ipc.ts` 新增 3 channel（`employeeProactiveReports` / `employeeProactiveMuteGet` / `employeeProactiveMuteSet`）；`EmployeeProactiveSection.tsx` + `proactive-view.ts` + `proactive-api.ts` + `proactive-texts.ts`，挂在 `EmployeeDrawer`；未读锚点按员工分键。 |
| W22-2 C1 角标+通知 | `employee-attention.ts`（纯函数 + service + IPC）、`employee-attention-wiring.ts`、`notifier.ts` 的 `notifyEmployeeAttention` / `onOpenEmployeeCallback`；`ModeSwitch.employeeBadge` 救活（`Sidebar` / `SessionRail` 读共享 store）；主进程 30s 轮询 inbox/counts + approvals/pending；`total=null` 未知隐藏不显示 0；通知只带员工名 + 通用动作；点击 `windowManager.openEmployeeTab()`（`switch-tab` 白名单含 `employee`）；`useEmployeeDesk` 水合目录。 |
| W22-3 C2 产物 | `employee-artifact-pure.ts` / `employee-artifact-ipc.ts`：`employeeArtifactPreview`（text/*，262144 字节上限）+ `employeeArtifactSave`（流式 → 临时文件 → 原生保存对话框 → 单次 rename，50MB 上限，取消不落盘）；`SessionPaneParts` 加「预览」「保存到本机」+ 预览对话框。 |
| W22-4 C4 SSE | `employee-stream.ts`（SseFrameParser / `subscribeEmployeeSession` / 注册表）+ `employee-stream-ipc.ts`（`employeeStreamStart` / `Stop` / `employeeStreamFrame` push）；`employee-stream-merge.ts` + `employee-stream-client.ts`；`SessionPane` 首帧 synced 停 3s 轮询，连续 3 次失败回退轮询，`fromSeq` 续传、45s 心跳超时、500ms→5s 退避、resync；logout 调 `stopAllEmployeeStreamSubscriptions()`。 |
| W22-5 C8 导出 | `employee-session-export.ts`（Markdown / JSON、默认脱敏路径/凭据/人设行、`employee-session-<id8>.md\|.json`）+ 按钮组件挂 `SessionPane` 头部；`texts.ts` 增 `employee.export.markdown` / `employee.export.json` 中英成对。 |
| W22-6 C10 任务板 | `taskboard-progress.ts` + `EmployeeTaskBoardProgress.tsx`，挂 `EmployeeCenter`（未打开会话时）；active 且存在非终态行才 5s 轮询。**边界**：`dispatch_to_my_node` 不写 `employee_task_board` 行，派活进度自动上板仍需后续切片。 |
| W22-7 C12 能力面板 | `node-capability-view.ts` + `NodeCapabilityCard.tsx` + `NodeCapabilitySection.tsx`，挂 `ConsoleReadyPanel`；`operations.ts` 新增 `listMyNodes`（`acfConsole:listMyNodes` 只读桥）；nodeId 前 8 位唯一前缀还原；`local.file.read` 无证据显示未知；`localCapabilities` / 授权证据暂传 null。 |
| 验证（最高第 2 级） | `typecheck:renderer`、`tsc -p tsconfig.json --noEmit`、`tsc -p tsconfig.selftest.json --noEmit` 均 exit 0；`npm run test:renderer` exit 0；`npm run test:main` exit 0；新增 selftest **11 套 149 例**；`make check` **6/6**；`check:user-facing-language` 通过；`check:mutation-residue` 通过（60 行同行 `mutation-residue-ok` 理由）；`check:size-caps` 本轮新增清零（余既有存量）；全量 `test:guards:chain` 12/157 段失败全部为既有存量（与 Wave 21 收尾同一名单），本轮无新增红。**未做**真 Electron / 真中台 / 真 PG 第 4 级验收。 |
| 补位记录 | 原 `w22-proactive`、`w22-export` 首派 PI_AI_ERROR 中途失败，分别由 `w22-proactive-b`、`w22-export-b` 补位收口；无其它 slice 越界。 |
| 边界 | 导出只传 `detail` + 待决审批（已决审批历史与产物列表未提升到 SessionPane，产物区可能为空）；C10 依赖既有 task-board 行字段；C12 本机能力/授权证据未接；全部行为未在真机点验。 |

## 本次交接（2026-12-25 · R58 / Wave 21 Agent 治理与指令九切片）

| 项 | 内容 |
|---|---|
| 分支 / 提交 | `integration/r39`，在 Wave 20（`8c2e316b1`）之上。9 新迁移 352–360（290 → **299**）；错误码 887 → **927**；9 新 Module。 |
| W21-1 工作区指令 | `modules/agent/workspace-instructions/**`（352）：workspace_instruction_docs、user→project 级联 64KB 预算、hash、loadForSession。 |
| W21-2 工具权限规则 | `modules/agent/tool-permission/**`（353）：agent_tool_permission_rules、scope 优先、deny>ask>allow、preview dry-run。 |
| W21-3 交付物摘要 | `modules/agent/deliverables/**`（354）：agent_turn_deliverables、present 声明、diff summary。 |
| W21-4 会话级目标 | `modules/agent/session-goal/**`（355）：agent_session_goals、revision CAS、状态机、admitRound。 |
| W21-5 溢写存储 | `modules/agent/spill/**`（356）：agent_spill_artifacts、0600 落盘、[SPILL:id]、分页/grep。 |
| W21-6 只读分享 | `modules/agent/liveshare/**`（357）：agent_session_shares、shareHash、@Public 只读、410。 |
| W21-7 工作时段窗 | `modules/employee/work-schedule/**`（358）：employee_work_schedules、withinWorkWindow、时区跨零点。 |
| W21-8 生命周期 Hooks | `modules/agent/hooks/**`（359）：agent_lifecycle_hooks + runs、7 事件、聚合裁决。 |
| W21-9 记忆血缘 | `modules/memory/provenance/**`（360）：memory_origins、forgetBySession、exclusions。 |
| 验收与接线 | `make check` 9/9；新增单测 **267 例**；api-i18n 5739、API 参考 972 行、response 821/945、REST 164 controller/134 prefix、audit 212 action/40 域；真 PG `autoflow_w21_verify` 9 迁移 + 11 新表。 |
| 方向校正 | 用户指出最近三轮全在中台、客户端 0 文件 → 下一轮起转客户端个人节点优先，中台只留支撑闭环的接线。 |

## 本次交接（2026-12-25 · R57 / Wave 20 会话体验六切片）

| 项 | 内容 |
|---|---|
| 分支 / 提交 | `integration/r39`，在 Wave 19（`fa88ed65c`）之上。6 新迁移 346–351（284 → **290**）；错误码 869 → **887**；6 新 Module。 |
| W20-1 跨会话检索 | `modules/agent/session-query/**`（346）：`agent_session_search_docs` + `GET /agent/session-query/search` + sync；LIKE 转义/snippet/cursor 分页。 |
| W20-2 会话自动标题 | `modules/agent/session-title/**`（347）：titleSource/titleGeneratedAt/titleMessageSeqs；auto/fallback/user pin；regenerate。 |
| W20-3 会话遥测 | `modules/agent/session-telemetry/**`（348）：session_telemetry_events；sharing 三态；sanitizeSecrets 深脱敏 fail-closed；4MB 预算；record/settings/preview。 |
| W20-4 隔离工作树 | `modules/agent/session-worktree/**`（349）：agent_session_worktrees；git worktree add/remove 可注入 runner；路径逃逸拒绝；软删。 |
| W20-5 跨会话引用 | `modules/agent/session-reference/**`（350）：agent_session_references；≤4000 快照/capturedThroughSeq/引用块/越权404。 |
| W20-6 思维导图 | `modules/agent/mind-map/**`（351）：agent_mind_map_nodes/edges；ops、环检测、200/400 上限；MIND_MAP_TOOL_SPECS 待接。 |
| 接线与验收 | `make check` 9/9；新增单测 **183 例**；api-i18n 5549 节点；API 参考 933 行；response 813/906；REST 154 controller/124 prefix；真 PG `autoflow_w20_verify` 303 迁移 + 6 新表。 |
| 未做 | 前端/浏览器未做；第3级仅迁移层；字段接线与 tool registry 留待后续。新调研 `企业功能缺口-r56.md`（15 候选）。 |

## 本次交接（2026-12-25 · R56 / Wave 19 Agent 运行时内核九切片）

| 项 | 内容 |
|---|---|
| 分支 / 提交 | `integration/r39`，在 Wave 18（`c9e7f0f4d`）之上。8 新迁移 338–345（276 → **284**）；错误码 844 → **869**；新 Module 6 个 + 既有 3 个扩展。 |
| W19-1 上下文压缩 | `modules/agent/compaction/**`（迁移 338）：`agent_session_compactions` 账本 + `planCompaction`（阈值 0.8/retainTail 8/不拆 tool-call）+ `runCompaction` dryRun/fallback；`GET/POST /agent/sessions/:id/compactions{,/run}`。 |
| W19-2 检查点回退/分叉 | `modules/agent/checkpoints/**`（339）：`agent_session_checkpoints`（≤200 步/≤1MB 快照）、create/list/detail/rewind/fork（新会话承载前缀，原会话零改动）。 |
| W19-3 团队任务板 | `modules/agent/team-task/**`（340）：`agent_team_tasks` blockedBy DAG + revision CAS claim/complete/release/reopen + writeScopes 告警；`/agent/team-tasks`。 |
| W19-4 记忆整合 | `memory` 加 vitality/accessCount/lastAccessedAt（341）；`memory-governance/memory-consolidate` 衰减/低 vitality 归档/近重复合并/GC/dryRun；`/memory-governance/consolidate/{run,status}`。 |
| W19-5 评测自动评分 | `agent-evals`（342）4 表 + `EVAL_RUN_MODES` 加 auto；EvalJudgeService（caller 可注入、passed=null 降级）、eval-schedules（cron+leader gate）、alert rules/alerts。 |
| W19-6 全局停机闸 | `modules/agent/kill-switch/**`（343）：runtime_kill_switches global/project、isPaused、ADMIN 写 / 登录读、`/agent/kill-switch`。 |
| W19-7 Token 计量 | `modules/agent/token-meter/**`（无迁移）：measureSessionTokens（usage 锚定+逐节点）、`GET /agent/sessions/:id/context-pressure`。 |
| W19-8 自动恢复 | `modules/agent/auto-resume/**`（344）：agent_session_resume_markers、policy resume\|ask\|off、settleMs/concurrency/selectionLimit、`/agent/session-auto-resume/*`。 |
| W19-9 能力安全扫描 | `capability` 扩展（345）：capability_versions.scanState/scanFindings、scanSkillContent/dir、publish blocked 409、`GET/POST /capabilities/:id/versions/:versionId/security-scan`。 |
| 验收 | `make check` 9/9；新增单测 ~165 例 + 相邻回归通过；api-i18n 5433 节点 / api-reference 915 行 / response-schema 801-888（90.2%） / audit 210 action-39 域 / REST 148 controller-118 prefix 全绿；真 PG `autoflow_w19_verify` 实跑 338–345，297 迁移 + 9 新表存在。 |
| 未做 | 9 切片均第 2 级单测级；未做前端页面与浏览器；未做逐切片真 PG 业务断言；compaction→context 消费、token 阈值、kill-switch runtime 检查、auto-resume 自动调用等既有文件接线留待后续轮。全量守卫链仍有 12 段上一轮既有存量欠账。 |

## 本次交接（2026-12-25 · R55 / Wave 18 子代理并发、超时与等待聚合）

| 项 | 内容 |
|---|---|
| 分支 / 提交 | `integration/r39`，在 Wave 17（`b28b8a2af`）之上叠加本轮。1 新迁移 `1790000000337-AddSubagentTimeoutAt`（275 → **276**），错误码 843 → **844**（`SUBAGENT_CODES`）。 |
| W18-1 子代理治理后端 | `modules/agent/autonomy/`：`subagent-policy.ts`（maxConcurrent 默认 5 / timeoutMs 默认 900000，env `AGENT_SUBAGENT_MAX_CONCURRENT`/`AGENT_SUBAGENT_TIMEOUT_MS`）+ `agent-subagent.service.ts` 并发闸门（同父会话非终态子代理 >= 上限 → `SUBAGENT_CONCURRENCY_LIMIT` 429）+ 超时字段 `agent_sessions.subagentTimeoutAt`（迁移 337）+ `agent-subagent-timeout.service.ts`（每分钟 @Cron + leader gate + guardedCron 扫过期 → aborted）+ wait 系列（`waitForResult`/`waitForAllChildren`，超时 30s/最大 120s）。 |
| W18-1 工具 / HTTP | `control_subagent` 新增 `wait`/`wait_all` + `timeoutMs`；新增 `POST /agent/subagents/:id/wait`、`POST /agent/sessions/:id/subagents/wait`、`GET /agent/subagent-policy`。 |
| W18-2 前端 | SubagentTab：并发用量「used / 上限 max · 默认超时 N 分钟」、时限列（formatDateTime + 过期 Tag）、活跃时 2s refetch、等待全部 Modal（done/total/pending/timedOut 计数 + 逐项状态）；11 个双语键；`agent-autonomy-panel.test.tsx` 6/6。 |
| 验收 | 第 2 级：autonomy 3 spec **32/32**、前端 6/6、`make check` 10/10、本轮相关跨面守卫全绿（全量 157 段守卫链仍有 12 段既有存量欠账）；第 3 级真 PG（w18 验证库，276 迁移）：`subagent-governance.real-pg.spec.ts` **3/3**（并发拒绝、超时终止、wait 聚合）。未做浏览器第 4 级；超时 cron 入口未在真实 Nest 进程 tick 实跑。 |
| R55 调研 | `/Users/zou/project/opensource/notes/企业功能缺口-r55.md` 新候选 12–15 条（只写 notes）。 |

## 本次交接（2026-12-25 · R54 / Wave 17 撤销非主线 OA 切片 + 治理候选收口）

| 项 | 内容 |
|---|---|
| 撤销 | 用户指出会议室/设备预定不属项目定位后，复核并撤销 Wave 6–7 的 9 个通用 OA 模块（announcements、shift-swap、onboarding、user-feedback、kb-comments、service-requests、meeting-notes、shift-handoff、prompt-library）+ Wave 9 的 kb-comment-annotations、compliance-evidence 延伸。删 13 个迁移（286→273）、12 个错误码分片（907→843）、9 模块目录、前端页面/API/locale、路由、审计标签、REST/Atlas 文档与 3 个 wave real-pg spec。W17-2 交接班 AI 摘要随 shift-handoff 一并停止，W17-5~9 五个 OA 切片 0 文件落盘。 |
| W17 保留 | W17-1 SoD 自批拦截（`common/authz/sod.util.ts`，3 处审批接入 + SelfApprovalNotice）；W17-3 loop-guard（迁移 335、`/settings/loop-guard`、A2A+personal-automations 接线）；W17-4 model routing A/B（迁移 336、`/llm-gateway/routing-variants`）。 |
| 验收/缺陷 | W17-10 真 PG 5 suite：初 2 PASS/3 FAIL → 抓出 7 缺陷（data-retention 4、scim 2、cost-attribution 1）→ 已修 → **28/28 全通过**。W17-11 第 4 级浏览器：3 PASS/3 FAIL → 修 3 P1（kb-shares 410 文案、incident list @Type、exec net allowHosts）→ 未复跑（单位测试过）。 |
| 门禁 | `make check` 10/10；admin-web 全量 vitest **673 文件 / 5581 passed + 1 skipped**；跨面守卫全绿；迁移 275（含新 335/336），error 843 码。 |

## 本次交接（2026-12-25 · Wave 16 / R53 参考库缺口 12 切片并行落地）

| 项 | 内容 |
|---|---|
| 分支 / 提交 | `integration/r39`，在 Wave 15 (`028399527`) 之上叠加本轮。13 新迁移 `1790000000322`–`0334`，总量 273 → **286**，全部登记 `docs/PLAN-CLAIMS.md`；下一可用时间戳 335。 |
| W16-1 数据保留 + 法律保留 | `modules/data-retention`、迁移 322/323：策略 CRUD、法律保留阻断清理、`POST /retention/sweep`（dryRun、每类每轮 500 行、按类/行跳过计数）、审计 4 动作；`/data-retention` 页面。 |
| W16-2 LLM 网关预算熔断 | `llm-gateway` 扩展、迁移 324：`model_prices` + Key 周期花费上限（day/month/total）+ 台账 `costMicroUsd`/`pricingVersion`；`BigInt` 估价、429 `LLM_BUDGET_EXCEEDED`；ADMIN 单价 / 花费端点；`SpendCapPanel`。 |
| W16-3 SCIM 2.0 | `modules/scim`、迁移 325/326：`/scim/v2` Users/Groups（`@Public` + `ScimTokenGuard`，只存 token SHA-256）、PATCH `active=false` 停用；`/scim/admin/tokens`；`/scim` 管理页。 |
| W16-4 审批会签 | `approval-center` 扩展、迁移 327：`agent_approval_decisions` + `requiredApprovers`/`cosignStatus`；首票 `pending_second`、第二人批准才放行、重复票 409、reject 即时 deny；`ApprovalCosignPanel` 挂审批中心 Tab。 |
| W16-5 事件订阅过滤 DSL | `event-subscriptions` 扩展、迁移 328：`filter` jsonb（clause AND / values OR，op eq/neq/in/nin/exists，白名单字段，≤8 clauses / ≤20 values）；未命中不投递、不进死信；`SubscriptionFilterEditor`。 |
| W16-6 执行器出网策略 | `modules/executors/network-policy`、迁移 329：全局基线 + 按执行器覆写（proxy/noProxy/CA/allowHosts/denyPrivateNetwork）；`buildExecutorProcessEnv` 白名单注入纯函数；`/executor-network-policies`。 |
| W16-7 知识库外部分享 | `modules/kb-shares`、迁移 330：不可变快照、token 只存 SHA-256、TTL 1–90 天、撤销/恢复/删除；公开读免 JWT，过期/撤销统一 410；`/kb-shares`。 |
| W16-8 知识库引用溯源 | `modules/kb-retrieval`、迁移 331：段落分块 + 精确偏移、ILIKE/关键词评分、只查可见文档；问答只拼命中片段并附 `[1]` 编号，无命中 `grounded=false`；`/kb-retrieval`。 |
| W16-9 服务台 SLA | `service-requests` 扩展、迁移 332：`dueAt`/`breachedAt`/`escalationNotifiedAt`；创建快照 SLA、每 5 分钟 `guardedCron` 扫描、条件写防重复、站内通知 fail-open、`POST /sla/sweep`；SLA 徽标。 |
| W16-10 成本分摊 | `modules/cost-attribution`（零迁移）：查询时归因 project/team/employee、`model_prices` 缺失降级、bigint 微美元、未计价覆盖率、CSV BOM + 公式注入转义；`/cost-attribution`。 |
| W16-11 事故复盘 | `modules/incident-postmortems`、迁移 333：结构化复盘 + 时间线/根因/护栏/关联任务 + 行动项状态流转；非 ADMIN 仅见已发布；`/incident-postmortems`。 |
| W16-12 评测候选池 | `agent-evals` 扩展、迁移 334：差评幂等生成候选（脱敏）、accept 入集、reject、来源分布；`/agent-evals/candidates`。 |
| 共享契约收口 | 12 个错误码分片并入（863 → **907** 码，78 分片）；`gen-error-i18n` 907 码 zh/en；`check-enum-drift` 12 条豁免；`JWT_ONLY_API_KEY_PATHS` +6；7 个新 Nest 模块 + 9 条前端路由 + 会签 Tab；i18n **104** 单元；`openapi.json` 重生成并注入 **5612** 处 `x-i18n-en`（新增 93 条映射）；响应 schema **866/937（92.4%）**；API 参考附录 964 行；`api-types.ts` 重生成；审计表 **343 action / 69 域** + 前端标签/resource 分组；REST 地图 **150 controller / 122 前缀** + Wave 16 新域；Atlas 模块索引 + 7 个模块页。 |
| 验收级别与实测 | **第 2 级（单测 + 静态守卫）**：`make check` **10/10**；admin-api spec typecheck / lint 0 错；新增与相邻 83 suites / 485 例通过；admin-web 全量 vitest **173 文件 / 1476 例**通过；30 项跨面守卫全绿；`check:size-caps` 仅既有历史文件红（本轮新增 0）。真 PG / 浏览器第 3/4 级未跑，不越级上报。 |
| 已知边界 | ① 各切片真 PG 迁移与业务断言、Nest 进程内装配未逐一切片跑；② 执行器出网策略仅控制面 + 环境注入纯函数，子进程代理/CA 生效待执行器侧接线；③ SCIM 未与真实 IdP 联调；④ 知识库检索为关键词/ILIKE 评分，非向量检索；⑤ 成本分摊为查询时估算，不与外部账单对账；⑥ 参考库仅借结构思路，不复制代码，新增内容一律代号制。 |

## 本次交接（2026-12-25 · Wave 15 / R52 数字员工授权复核、合规风险接受与通知脱敏）

| 项 | 内容 |
|---|---|
| 分支 / 提交 | `integration/r39`，在 Wave 14 (`b134557c5`) 之上叠加本轮（本地提交）。2 新迁移 `1790000000320`/`0321`，总量 271 → **273**，已登记 `docs/PLAN-CLAIMS.md`。 |
| W15-1/2 授权复核 | 新模块 `modules/access-review` + `/access-reviews` 页面：活动 draft→active 快照 `employee_grant` 生效授权，逐项 keep/revoke（revoke 同事务撤销源授权），complete/cancel；6 个 `ACCESS_REVIEW_*` 码，审计 `access_review.*`；前端创建/详情抽屉与裁决按钮。 |
| W15-3 合规风险接受 | `modules/compliance-checks` waiver 子域：`/api/compliance-checks/waivers` 申请/列表/批准/驳回/取消，有效期与 `effectiveStatus`，同结果单 pending/未过期 approved 约束；`RequestWaiverModal` + `WaiversTab`；6 个 `COMPLIANCE_WAIVER_*` 码。 |
| W15-4 通知脱敏与差评机器码 | `personal-automation-notify-sanitize.util.ts` 递归脱敏 `notify` 事件与标题正文，命中写 `personal_automation.payload_redacted` 审计（fail-open、不记原文）；差评原因补 `security`/`stability`/`cost` 机器码与中英标签。 |
| 共享契约收口 | 错误码 850 → **863**（+12 W15 码 +1 `AUDIT_RESOURCE_FORBIDDEN` 修复审计单资源读面裸 `ForbiddenException`）；登记表/中英 i18n 重生；canonical `swagger:export` + 35 条新英文映射注入 **5349** 处 `x-i18n-en`；response-schema 棘轮 811→**823/883（93.2%）**；API 参考附录 909 行；W15-5 参考库 15 个新候选记于 `opensource/notes/企业功能缺口-r52.md`（P0 3 / P1 7 / P2 5）。 |
| 验收级别与实测 | **第 2 级（单测 + 静态守卫）**：`make check` 10/10、`apps/admin-api` 定向 5 suites / 119 例全绿、跨面守卫 21/21 全绿。真 PG / 浏览器第 3/4 级未跑，不越级上报。 |
| 已知边界 | 授权复核首版只覆盖 `employee_grant` 且仅 ADMIN；合规风险接受不复用审批工作流、过期按读时计算；通知脱敏仅 JSON 可序列化结构；参考库仅借结构思路不复制代码，新增内容一律代号制。 |

## 本次交接（2026-12-25 · Wave 14 / R51 真 Redis 多拓扑多副本与调度计划页面）

| 项 | 内容 |
|---|---|
| 分支 / 提交 | `integration/r39`，在 Wave 13 (`e4befc0ee`) 之上叠加本轮（本地未提交）。0 新迁移，总量仍 **271**；真 PG `autoflow_r51_e2e` 与 `autoflow_r51_replica` 均实查 271 条已应用。 |
| W14-1 Redis Sentinel/Cluster 多容器验收 | `PersonalAutomationCooldownStore` 扩为三模式（cluster > sentinel > standalone，Cluster 强制 db=0），`configuration.ts` 新增 `REDIS_SENTINEL_HOSTS` / `REDIS_SENTINEL_NAME` / `REDIS_CLUSTER_NODES`（非法条目逐条丢弃）；新增 `scripts/verify-r51-redis-topologies.sh`：真 docker 起 Sentinel 1M+1R+3S 与 Cluster 3M+3R，4 个独立 `node:24-alpine` worker 进程跑编译后 store。最终 run 28s：Sentinel failover 前 **winners=1/losers=3**、PTTL 14482ms，stop master 后 **2977ms** 完成切主，换新 key 仍 **1/3**、PTTL 14457ms；Cluster 同 key **1/3**、PTTL 14495ms，3 个不同 key 并发 **3/0**（槽位 8082/2653/13612）。`hadFailOpen=false`，既有 `infra-redis-1` 前后 healthy、无 FLUSHALL、0 残留。 |
| W14-2 双 API 副本进程级去抖 | 新增 `scripts/verify-r51-multiprocess.sh`：DROP/CREATE `autoflow_r51_replica` + 271 迁移 + 构建，起两个独立 `node dist/main.js`（3186/3187）共享真 PG/Redis，**未关 cron**（LeaderGate 正常选主）。真 HTTP 并发同一 mention 事件：轮 1 两侧各 201、`personal_automation_runs` **恰 1 行** / `runCount=1`，Redis `SET NX` 竞争 **2 次（相隔 3ms）**、PTTL 1570ms；冷却过期后轮 2 **runs=2**；`SIGKILL` 副本 A 后向 B 单发 **runs=3**。整脚本 32.4s，无残留进程。 |
| W14-3 调度计划页面 + 即时物化 | 新增 `/personal-automation-schedules` 页面（`PersonalAutomationSchedulesPanel`：规则名关联、cron/下次/上次/状态、立即运行、分页、空/错态；30 个中英键，单测 5/5）与路由/侧栏/命令面板/i18n 单元接线。规则 create/update/toggle/remove 成功后 `syncByAutomationId` 即时 upsert/清理计划（best-effort，失败只 warn）。**实测抓修 `runNow` 真缺陷**：旧条件要求 `nextRunAt <= now()+1min`，`*/5` 计划 80% 时间手动运行 409；改为不要求到期 + PG `xmin` 行版本乐观锁（`updatedAt` 因微秒/毫秒精度不可作版本），并发双击只一方成功。schedule 单测 14/14、personal-automations **5 suites / 69 例**全绿。 |
| W14-4 浏览器真机（第 4 级） | 新增 `apps/admin-web/e2e/wave14-pages-real-stack.spec.ts` **2/2**（真 Chromium + Vite dev + 真 Nest + 真 PG/Redis，3.1s）：`/operation-quality` API 播种快照 → 汇总卡数值与 HTTP 一致 → 历史行 → 详情抽屉（`成功率/成功` 与详情 HTTP 一致）；`/personal-automation-schedules` 建 `*/5` 规则 → 10s 内物化 → 页面行含规则名/cron/下次时间 → 立即运行 HTTP 2xx 且 `lastStatus=ok`、DOM 刷新。证据 `artifacts/verification/wave14-browser/`（2 JSON + 4 PNG + 日志，gitignored）。 |
| 验收级别与实测 | **第 4 级**：W14-2 双真 API 进程 + 真 PG/Redis 32.4s、W14-4 真浏览器 2/2。**第 3 级**：W14-1 真 docker 多容器 + 4 进程 4 轮拓扑断言。**第 2 级**：personal-automations 69 例、cooldown store 14 例、schedule 14 例；`make check` **10/10**、web 全量 vitest **673/673 文件 / 5577 passed + 1 skipped**；跨面守卫全绿（`check:size-caps` 仅 5 个既有历史文件红，非本轮新增）；真名泄漏仅历史证据链（非新增）。 |
| 顺带修 | `check-user-facing-language` 自检 29/29：枚举字面量豁免改为大小写敏感，`Failed to 保存` 不再被 `failed` 误吞；事件目录 4 条不变量错误中文化；3 条 OpenAPI 描述中文化并重导 `openapi.json` + 英文映射（5313 节点全有英文）；Wave 7/11/14 三个真栈 spec 补 `CI-SKIP` 头注，`check:admin-web-e2e-wired` 75/75 有归属。 |
| 已知边界 | ① Sentinel/Cluster 支持仅覆盖个人自动化冷却窗，BullMQ 等其他 Redis 消费者仍单节点；② Sentinel 未测 TLS/`sentinelPassword`/多 replica，未测长连接客户端跨 failover 自动重连；③ Cluster 未测 slot 迁移与 master 故障；④ 多副本为同机多进程 + 独立容器端口，不覆盖跨主机网络分区；⑤ 浏览器用例为第 4 级本机真栈、CI 未跑（已按既有口径 CI-SKIP）；⑥ Redis 不可用期去抖仍 fail-open（有意取舍）。 |

## 本次交接（2026-12-25 · Wave 13 / R50 跨副本 Redis 去抖与执行器/LLM 真机链路）

| 项 | 内容 |
|---|---|
| 分支 / 提交 | `integration/r39`，在 Wave 12 (`d4f3414f0`) 之上叠加本轮（本地未提交）。0 新迁移，总量仍 **271**；真 PG `autoflow_r50_pg` / `autoflow_r50_chain` 均实查 271 条已应用。 |
| W13-1 跨副本 Redis 规则级去抖 | 新增 `PersonalAutomationCooldownStore`：键 `acf:pa:cooldown:<sha256(ownerUserId + '\0' + ruleId)>`，单 Lua `SET key <deadline> PX <cooldownMs> NX` 原子抢占；`1`=获得执行权、`0`=冷却跳过；`cooldownMs<=0` 不打 Redis；Redis 不可用/EVAL 抛错 **fail-open 返回 true**（有界 warn），内存 Map 仅在 ConfigService 缺席或显式 null client 时 fallback；`dispatchEvent` 接 `@Optional() cooldownStore`，跨副本不再共享进程内状态。单测 9 例 store + 2 例接线，personal-automations 4 suites / 59 例全绿。 |
| W13-2 真 PG/Redis 双实例并发断言 | 新增 `personal-automation-cooldown-real-pg-redis.spec.ts` **3/3**：两个独立 Service + 独立 ioredis 连接共享真 PG/Redis，同 `(owner,rule,'mention')` 并发 `dispatchEvent` 后 `personal_automation_runs` **恰 1 行**、返回值 `runs` 合计 1 / `skippedByCooldown` 合计 1，Redis `PTTL ∈ (0,2000]`；窗口过期后再触发新增第 2 行且 `runCount=2`；显式 DEL 自有键恢复抢占仍只落 1 行；不同规则并行互不阻塞。**实测抓修 `enableOfflineQueue:false` 冷启动 EVAL 报 Stream isn't writeable 导致 fail-open 双执行的真实缺陷**。 |
| W13-3 通知审计可靠写 | `notification.service.ts` / `notification-config.service.ts` 的脱敏审计从 fire-and-forget 改为 `await auditService.log(...)`（try/catch 仍 fail-open，payload 不变），`sendToChannels`/`sendWebhook`/`testChannel`/`sendTest`/模板副本全部等待；单测 375 例 + 真 PG `notification-redaction-audit-real-pg.spec.ts` **4/4**：方法返回后立即查 `audit_logs` 已落 `notification.payload_redacted` 行且 detail 无原文，无需 sleep/poll。 |
| W13-4 执行器/LLM 真机链路（第 4 级） | 新增 `scripts/verify-r50-executor-llm.sh` + `.mjs`：独立库 `autoflow_r50_chain` DROP/CREATE + 271 迁移 → 真 Nest admin-api + 真 `executor-node`（RFC1918 注册 online）+ 可控 LLM HTTP stub（OpenAI 兼容，绑定宿主私网 IP 绕 SSRF 契约）→ 真实 API 建 active 任务并触发，执行行 `status=success`、`executorAddress` 匹配、日志含 `R50_EXECUTOR_CHAIN_SIDE_EFFECT_OK`；agent 会话经真实 API steer，LLM stub 收到 3 轮 `/chat/completions`（含 61 tools 与 `role=tool` 回灌），工具结果 canary `sk-r50canary…` 被护栏脱敏为 `[REDACTED]`、模型输入无原文、`audit_logs.guardrail.tool_result_redacted` 落库。**26/26 断言通过，32–36s**，`bash scripts/verify-r50-executor-llm.sh` EXIT=0，无残留进程/端口。实测抓出并修复两处生产缺陷：① `ai-key-pool.service.ts:ensureRow` 新建实体未初始化 bigint 计数器 ⇒ `totalCalls="NaN"` PG 22P02，已显式置 `"0"`；② `ai-fallback.service.ts:getFallbacks` 空库缺键抛 `CONFIG_ITEM_NOT_FOUND` ⇒ `PUT /ai/fallbacks` 404，已容错为空链。 |
| 验收级别与实测 | **第 4 级（真构建产物 + 真 Nest + 真 PG/Redis + 真执行器 + 可控 LLM stub）**：W13-4 26/26。**第 3 级（真 PG/Redis 进程内）**：W13-2 双实例并发 3/3、W13-3 通知审计 4/4。**第 2 级**：personal-automations 59 例、AI 363 例、通知 375 例全绿；`make check` 7/7、web 全量 vitest 672/672 文件 / 5572 passed + 1 skipped；跨面守卫全绿；真名泄漏仅历史证据链 1 行（非新增）。 |
| 已知边界 | ① 去抖 Redis 不可用期间 fail-open（会放过突发重复触发）为不阻断主链的有意取舍；② 未覆盖 Redis Cluster/哨兵切换与真实多容器进程部署；③ 可控 LLM stub 非真实外部模型，执行器链为真进程；④ 浏览器真机沿用 Wave 11/12 证据（9 条），本轮未新增浏览器用例；⑤ `ai.fallbacks.*` 空键容错已修，但 `POST /ai/test` 在未配置 provider 时仍需真实配置。 |

## 本次交接（2026-12-24 · Wave 12 / R49 W11-2/3/4 真 PG 断言与生产构建浏览器验收）

| 项 | 内容 |
|---|---|
| 分支 / 提交 | `integration/r39`，在 Wave 11 (`542bc159a`) 之上叠加本轮（本地未提交）。0 新迁移，总量仍 **271**；真 PG `autoflow_r49_pg` 与 `autoflow_r49_browser` 均实查 271 条已应用。 |
| W12-1 W11-2/3 真 PG 断言 | 新增 `wave11-real-pg.spec.ts` **3/3**（真 PG + 真 TypeORM Repository + 生产 Service 直装 + 真 `AuditService`）：① `ApprovalPolicySnapshotService` 真插 `agent_sessions`/`agent_approvals`，`record` 落 64 位 hex 指纹 `policy_snapshot`、同指纹幂等、漂移追加 `policy_snapshot` + `drift_detected`（`policyJson` 仅 `{previousHash,currentHash}`），`verify` `matched=false`、`list` 3 行时间正序、越权 404/403；② `MeetingConclusionsService` 真插 `meeting_notes`，`generate` 落结构化结论（summary/decisions/risks/owners/nextSteps 一致、`degraded=false`）、重复 409、条件 UPDATE `upsert`、CAS `finalize` + 定稿后 409、无关键词纪要降级 `degraded=true` 不编造、真 `audit_logs` 落 3 类 action 且 detail 无正文原文。 |
| W12-2 W11-4 审计单资源真 PG 断言 | 新增 `audit-resource-read-real-pg.spec.ts` **6/6**（真 `AuditService` / `AuditController` / `RolesGuard` 直装）：真插 `tasks` / `project_members` / `employee` / `employee_grant` / `audit_logs`，断言 task owner 仅读本任务 2 条且非 owner 403 不触审计表、project admin 可读 viewer 403、active grant 可读 revoked 403、未知 resource 仅 ADMIN、分页与 action 过滤精确、全局 `findAll` 仍 ADMIN-only（真 supertest HTTP 403/200）。未发现 W11-4 生产缺陷。 |
| W12-3 生产静态构建第 4 级浏览器验收 | 新增 `apps/admin-web/e2e/wave11-production-build.spec.ts` **3/3**：真 `npm run build` hash chunk + `vite preview --host 127.0.0.1 --port 5176` + 真 Nest admin-api + 真 PG/Redis。断言静态产物无 `/@vite/client`；结构化护栏预览（`evaluate-structured` DOM 与 HTTP 200 一致）、公告草稿→发布闭环、`/operation-quality` + `/meeting-notes` + 命令面板入口渲染，全程 `pageerror === []`。证据 `artifacts/verification/wave11-prod-browser/`（3 JSON + 6 PNG，gitignored）。发现的部署配置注意：跨源静态预览需 `CORS_ALLOWED_ORIGINS=http://127.0.0.1:5176,http://localhost:5176`，macOS `vite preview --host localhost` 仅监听 IPv6 ⇒ 固定 `--host 127.0.0.1`；均非产品代码缺陷。 |
| 验收级别与实测 | **第 4 级（生产静态构建 + 真 Chromium）已实测**：3/3；连同 Wave 9/11 的 Vite dev 真机 6/6，浏览器路径累计 9 条全绿。**第 3 级（真 PG 进程内）**：`wave11-real-pg.spec.ts` 3/3、`audit-resource-read-real-pg.spec.ts` 6/6，连同 Wave 8/9/10/11 真 PG 断言共 17 例全绿；271 迁移全应用。**第 2 级**：`make check` 9/9 全绿；跨面守卫全绿；真名泄漏仅历史证据链 1 行（非新增）。 |
| 已知边界 | ① 规则级去抖仍为进程内内存态、多副本不共享；② 生产静态构建浏览器验收使用全新迁移库无执行/快照/纪要种子，质量卡与纪要列表为 0 值渲染；③ 未证明执行器/LLM 链路、公告跨用户已读回执与审批闭环；④ 通知审计为 fire-and-forget；⑤ W11-2 漂移证据链实际为 3 行（首次 1 + 漂移 2），与单测口径一致。 |

## 本次交接（2026-12-24 · Wave 11 / R48 通知脱敏审计与参考库候选 #4/#7/#8/#9 落地）

| 项 | 内容 |
|---|---|
| 分支 / 提交 | `integration/r39`，在 Wave 10 (`bc887f2da`) 之上叠加本轮（本地未提交）。迁移 `1790000000318`–`0319` 共 2 个新建，总量 269 → **271**；真 PG `autoflow_r48_pg` 实查 271 条已应用、最新 `CreateMeetingConclusions1790000000319`。 |
| W11-1 通知侧脱敏命中入审计（候选 #4 剩余部分） | `sanitize-notification-text.util.ts` 新增 `sanitizeNotificationPayloadWithSignals` / `detectNotificationRedaction`（规则本体仍唯一在 `sanitize-secrets.util.ts`，`check-sanitize-parity.mjs` 全绿）；`NotificationService.sanitizeOutbound` / `applyChannelTemplates` 与 `NotificationConfigService.sendTest` 在发生实际脱敏时写 `notification.payload_redacted`（resource `notification_channel`），detail 严格白名单 `channel`/`redactedFields`/`matchCount`/`payloadKind`，绝不含原文与正文，fail-open。通知单测 371 例 + 真 PG `notification-redaction-audit-real-pg.spec.ts` 3/3。 |
| W11-2 审批策略指纹与漂移复查（候选 #8） | 迁移 318 `approval_policy_snapshots`；canonical sha256 指纹（身份四元组不含 args 原文）；`POST /approval-policy-snapshots/:approvalKey/record`（同 hash 幂等、异 hash 追加 `drift_detected`）、`GET /:approvalKey`、`GET /verify`（ADMIN）；审批中心页「策略指纹」抽屉；`decideOne` 可选调用、fail-open。**OpenAPI 导出抓出并修复 DI 装配缺陷**：`ApprovalCenterModule` 补注册 `AgentApproval` / `AgentSession` 仓储（仍不 imports AgentModule，无新环）；22 例单测全绿。 |
| W11-3 会议结论结构化（候选 #9） | 迁移 319 `meeting_conclusions`；`POST /meeting-conclusions/notes/:noteId/generate`（纯规则提取，识别「决议/风险/待办/下一步」→ 回退 decisions+actionItems → 降级不编造）、`PUT`、`GET`、`POST /finalize`（`finalized=false` CAS）；`ConclusionPanel` 编辑/定稿与降级提示；12 例单测全绿；upsert 已改为带 `finalized=false` 谓词的条件 UPDATE（无整行回写）。 |
| W11-4 审计单资源受控读（候选 #7） | `GET /audit/resource/:resource/:resourceId`：按 `tasks.ownerUserId` / `project_members.role` / `employee_grant.status='active'` 归属放行，其它 resource fail-closed 仅 ADMIN；无权与不存在同形 403 固定文案、不触审计表；全局列表与导出仍 ADMIN-only；13 例单测、审计域 190 例全绿。 |
| W11-5 第 4 级浏览器真机复验 | `wave7-pages-real-stack.spec.ts` 扩至 **6/6 通过**：追加 `POST /guardrails/evaluate-structured` 前端结构化预览（真实 DOM 脱敏 JSON + `redactedKeys` + HTTP 200 一致）与全新库内置策略种子（2 条 `builtin=true`）两条用例，证据 `artifacts/verification/wave7-browser/chromium-05-*` 与 `chromium-06-*`。 |
| 共享契约收口 | `ERROR_CATALOG` 841 → **850**（+9：`APPROVAL_POLICY_SNAPSHOT_CODES` 4 + `MEETING_CONCLUSION_CODES` 5），登记表 850/850、zh/en 各 850 码；审计 310 → **316 action / 67 域**（+6 action、+3 域）；`check-enum-drift` ALLOWLIST +2；`JWT_ONLY_API_KEY_PATHS` +2；REST 地图 139 controller / 111 前缀；Atlas 271 迁移自述；OpenAPI 英文映射 +32 条、注入 **5313** 处 `x-i18n-en`，响应 schema 覆盖 **811/871（93.1%）**，`api-types.ts` 与 `docs/api-reference.md` 附录（723 路径）重生成；ADR-026 基线 49→51（2 处纯 INSERT）。 |
| 验收级别与实测 | **第 4 级浏览器真机**：6/6。**第 3 级真 PG**：271 迁移全应用；`notification-redaction-audit-real-pg.spec.ts` 3/3 真落 `audit_logs` 且 detail 无原文。**第 2 级单测**：通知 371、审批 22、会议结论 22、审计 190 例全绿；`make check` 10/10、web 全量 vitest 672/672 文件 / 5572 passed + 1 skipped；跨面守卫（审计/接口图/Atlas/条件写/enum drift/错误格式与 i18n/cron/模块环/事件目录/OpenAPI 英文注入/API 参考/sanitize parity）全绿。 |
| 已知边界 | ① 通知脱敏审计为 fire-and-forget（进程异常退出可能丢最后一条）；② W11-2/3 业务未做逐切片真 PG 进程内断言（仅迁移应用）；③ 审计单资源读面 `employee*` 走「存在任一 active grant」而非精确 resourceId 核对，detail 未逐字段脱敏；④ 浏览器为 Vite dev 产物而非生产静态构建，未覆盖执行器/LLM 链路；⑤ 规则级去抖仍为进程内内存态，多副本不共享。 |

## 本次交接（2026-12-24 · Wave 10 / R47 最小可验收闭环）

| 项 | 内容 |
|---|---|
| 分支 / 提交 | `integration/r39`，在 Wave 9 (`f3c041256`) 之上叠加本轮（本地未提交）。迁移 `1790000000317` 共 1 个新建，总量 268 → **269**；真 PG `autoflow_r47_pg` 实查 269 条已应用、最新 `CreatePersonalAutomationSchedules1790000000317`。 |
| W10-1 结构化护栏 HTTP 闭环 | `POST /guardrails/evaluate-structured`（`@WriteGuard("guardrails", { scope: "authenticated" })`、`@HttpCode(200)`、`EvaluateStructuredGuardrailDto` 完整校验 + `GuardrailStructuredEvaluateResultDto` 响应 schema）委托 `GuardrailsService.evaluateStructured`；前端 `GuardrailPreview` 新增「文本 / 结构化容器」Segmented 切换（kind/方向/JSON 示例、非法 JSON 提示、`redactedKeys` 与脱敏 JSON 展示），zh/en 词条同步；真 PG `guardrails-structured-real-pg.spec.ts` 2/2 断言 env/headers/DSN 真实脱敏落库且预览不写 `guardrail_hits`。 |
| W10-2 个人自动化 `schedule` 真调度 | 迁移 317 `personal_automation_schedules`（FK CASCADE + `(enabled,nextRunAt)` 索引）；严格 5 字段 cron 解析器 + `computeNextCronRun`（自写逐字段校验 + `node-cron.validate` 兜底不可能日期，拒绝昵称/6 段/倒序越界）；每分钟 `@Cron` → `@Optional()` LeaderGate → `guardedCron` → `syncAll` 收敛计划 → `runDue` 单条 `UPDATE ... FOR UPDATE SKIP LOCKED RETURNING s.*` 原子认领（取 `result[0]` 兼容 `[rows, rowCount]` 元组），逐条 `dispatchEvent(ownerUserId, "schedule", ...)` 并写 `lastRunAt/lastStatus/lastError`；`GET /personal-automation-schedules` 与 `POST /:id/run` 本人隔离 404；48/48 单测全绿（新增 schedule 12 例）。 |
| W10-3 W9-6/7/8 真 PG 断言 | 新增 `wave9-real-pg.spec.ts` 3/3（88 处 expect）：W9-6 真插 7 条 `task_executions` 聚合落快照（successRate 42.86 / avg 400 / Top3 原因）与重复 409；W9-7 锚点复核条件写、未解决优先与健康度统计；W9-8 策略指纹幂等、漂移追加、备注与 4 条证据链。**抓出并修复 W9-6 真实生产缺陷**：`scope='all'` 时 `scopeId=null` 进 `findOne({where})` 触发 TypeORM 1.1.4 默认 `null: "throw"` 恒失败，已改为原生 `IS NOT DISTINCT FROM` 查重并升级真 PG 断言为生产 DataSource 直跑。 |
| 共享契约收口 | `ERROR_CATALOG` 837 → **841**（+4，`PERSONAL_AUTOMATION_SCHEDULE_CODES`），登记表 841/841、zh/en 各 841 码；`check-enum-drift` ALLOWLIST +1；`JWT_ONLY_API_KEY_PATHS` +1；REST 地图 +`/personal-automation-schedules`（136 controller / 108 前缀）；Atlas 269 迁移自述同步；OpenAPI 英文映射 +12 条、注入 **5268** 处 `x-i18n-en`，响应 schema 覆盖 **803/863（93.0%）**，`api-types.ts` 与 `docs/api-reference.md` 附录（716 路径）重生成；ADR-026 5 处按 `adr-026-exempt` 逐条说明理由。 |
| 验收级别与实测 | **第 3 级（真 PG 进程内）**：`guardrails-structured-real-pg.spec.ts` 2/2、`wave9-real-pg.spec.ts` 3/3，均在生产 DataSource + 真 Service 下断言实际落库副作用；269 迁移全应用。**第 2 级（单测/内存替身）**：护栏 55 例、个人自动化 48 例、质量 20 例全绿；`make check` 全绿、web 全量 vitest **672/672 文件 / 5572 passed + 1 skipped（5573）**；跨面守卫（审计/接口图/Atlas/条件写/enum drift/错误格式与 i18n/cron/模块环/事件目录/OpenAPI 英文注入/API 参考）全绿。 |
| 已知边界 | ① 定时调度多副本由 Redis `cron:leader` 门禁 + DB `SKIP LOCKED` 双保险（Redis 全不可用时多 Leader 并存但认领仍不重复）；② 规则级去抖为进程内内存态，多副本不共享；③ 认领占位与精确 `nextRunAt` 写回为两条语句，崩溃时下一拍最多补跑一次（受冷却合并）；④ 本轮第 3 级为进程内真 PG + 真 Service，未起 Nest HTTP 管道或真浏览器复验 `evaluate-structured`；⑤ 浏览器真机仍为 Vite dev 产物，未覆盖执行器/LLM 链路。 |

## 本次交接（2026-12-24 · Wave 9 / R46 P0/P1 补强、新切片与浏览器真机验收）

| 项 | 内容 |
|---|---|
| 分支 / 提交 | `integration/r39`，在 Wave 8 (`6b4a0bf60`) 之上叠加本轮（本地未提交）。迁移 `1790000000314`–`0316` 共 3 个新建，总量 265 → **268**；真 PG `autoflow_r46` 实查 268 条已应用、最新 `CreateComplianceEvidence1790000000316`。 |
| P0/P1 补强（借鉴记录落地） | **W9-1 事件目录契约与启动自检**：`personal-automation-event-catalog.ts` 显式映射 `DOMAIN_EVENTS` 全部 22 个事件（4 绑定 + 18 显式 `null` 写明理由），`assertAutomationEventCatalog()` 启动 fail-closed 校验双向一致/无重复/triggerType 合法，listener 按表订阅成为唯一事实源（13 例通过）；**W9-2 护栏结构化容器 fail-closed 脱敏**：`GuardrailsService.evaluateStructured(kind, record, direction?)` + `structured-redaction.util.ts`，对 env/headers/args/DSN 敏感键全量 `[REDACTED]`、DSN 只替换密码段、复用既有 `BUILTIN_SECRET_RULES`/`BUILTIN_PII_RULES` 标签体系，有界深度/键数/字节上限（+8 例，共 35）；**W9-3 规则级去抖/冷却**：按 `(ownerUserId, rule.id)` 有界 Map（上限 10000），默认 `mention`=1000ms、`task_failed`/`approval_pending`=0ms，`triggerConfig.cooldownMs` 可覆盖 0–300000ms，不依赖 Redis、同进程生效（+9 例，service 29 + listener 13）；**W9-4 护栏脱敏信号入审计**：`AgentRuntimeService.setAuditPort` 由 `AgentModule.onModuleInit` 接线，`guardrail.tool_result_redacted` 只记 `toolName`/`action`/`policyLabels`/`hitCount`/`sessionId` 白名单，绝不记原文/excerpt（+5 例，共 10）。 |
| 3 个新企业场景切片 | **W9-6 客观运行质量汇总**（`operation-quality`，迁移 314，`/operation-quality` 4 端点 + 页面）：从 `task_executions` / `agent_tool_calls` 真表聚合快照与 30 天摘要（成功率/平均时长/Top5 失败/降级工具），空数据返 0/空结构，20/20 单测；**W9-7 文档批注锚点与未解决优先排序**（`kb-comments` 扩展，迁移 315，`/kb-comment-annotations` 3 端点 + 面板健康度条）：锚点 sha256 有效性校验、未解决优先排序与 `needsAttention`，10/10 单测；**W9-8 合规巡检策略指纹与证据链**（`compliance-checks` 扩展，迁移 316，`/compliance-evidence` 4 端点 + 证据抽屉）：canonical sha256 指纹快照、漂移检测与证据链备注，11/11 单测。 |
| 第 4 级浏览器真机验收 | **W9-5 已实际跑通**：`apps/admin-web/e2e/wave7-pages-real-stack.spec.ts` 在真 Chromium + 真 Vite dev + 真 Nest admin-api + 真 PG/Redis 下 **4/4 通过**（15.8s），真实用户路径：公告草稿→发布、护栏策略列表+密钥脱敏预览、评测集与用例创建、服务台/个人自动化页面与命令面板入口；全部断言真实 DOM + 真实 HTTP + `pageerror === []`；证据 `artifacts/verification/wave7-browser/`（10 张 PNG + 4 份 JSON，gitignored）。**真机抓出真实产品缺口并已修**：全新库 `guardrail_policies` 0 条 builtin ⇒ 补 `GuardrailsService.onModuleInit` 幂等内置策略种子（密钥脱敏 + PII 脱敏）。 |
| 共享契约收口 | `ERROR_CATALOG` 825 → **837**（+12，3 新分片），登记表 837/837、zh/en 各 837 码；审计 304 → **310 action / 64 域**（+6 action、+4 域），`audit.md` / `auditMeta` / `audit.zh` / `audit.en` / `resourceOptions` 同步；`check-enum-drift` ALLOWLIST +3；`JWT_ONLY_API_KEY_PATHS` +4；前端新路由 `/operation-quality` 与 i18n 单元 `operationQuality`（共 **90** 单元），动态键基线 +2；OpenAPI 英文映射 +55 条、注入 **5255** 处 `x-i18n-en`，响应 schema 覆盖 **800/860（93.0%）**，`api-types.ts` 与 `docs/api-reference.md` 附录（713 路径）重生成。 |
| 验收级别与实测 | **第 4 级（浏览器真机）已实测**：见 W9-5 4/4。**第 3 级（真 PG）**：268 迁移全应用。**第 2 级（单测/内存替身）**：本轮新增 76 例全绿（事件目录 13 / 护栏 8 / 冷却 9 / 脱敏审计 5 / 质量 20 / 批注 10 / 证据链 11）。`make check` **10/10**；跨面守卫（审计/接口图/Atlas/条件写/enum drift/错误格式与 i18n/cron/模块环/事件目录/OpenAPI 英文注入/API 参考）全绿。 |
| 已知边界 | ① 规则级去抖为单进程内存态，多副本不共享；② `evaluateStructured` 仅服务层入口，未接 HTTP 端点；③ 个人自动化 `schedule` 仍只存 cron 不调度；④ W9-6/7/8 业务未做逐切片真 PG 进程内断言（仅迁移应用）；⑤ 浏览器验收为 Vite dev 产物而非生产静态构建，未覆盖执行器/LLM 链路与跨用户已读回执；⑥ 内置策略种子用 `ON CONFLICT DO NOTHING`，已存在的同名管理员策略不被覆盖。 |

## 本次交接（2026-12-24 · Wave 8 / R45 接线闭环与真 PG 业务断言）

| 项 | 内容 |
|---|---|
| 分支 / 提交 | `integration/r39`，在 Wave 7 (`47afb2ea3`) 之上叠加本轮接线闭环（本地未提交）。0 新迁移，迁移总量仍 **265**。 |
| 接线闭环 | ① **护栏接入 Agent Runtime**：`AgentRuntimeService.setGuardrails(port)` 在工具结果回灌前调用 `GuardrailsService.evaluateText("output", content)`；`redact` 走脱敏后文本再过既有不可信定界，`block` 以说明性文本替代原文（工具已真实执行，不伪装未执行），端口缺席/异常 fail-open；`AgentModule.onModuleInit` 经 `ModuleRef` 惰性解析，无新模块环。② **个人自动化接入领域事件**：`DOMAIN_EVENTS` 新增 `approval.decided` / `agent.approval.requested` / `kb.comment.mentioned`（连同现有 `execution.failed` 共 4 条事件触发源）；`PersonalAutomationEventsListener` 经 `DomainEventBus` 订阅，按 `tasks.ownerUserId` / `session.createdBy` / `mentionUserIds` 归属收口后调 `dispatchEvent`，`dispatchEvent` 新增 `matchesTriggerConfig` 收窄过滤，`viaRelay` 跳过、双重 fail-open。事件载荷只带标识与状态，不带评论正文/审批理由/参数预览；内部触发事件不进外部 webhook 可订阅目录。 |
| 真 PG 缺陷修复（第 3 级实测抓出） | 真 PG 断言暴露 W7-2 生产缺陷：`KbIngestScheduleService.claimDueSchedules` 把 TypeORM `Repository.query` 对 `UPDATE ... RETURNING` 返回的 `[rows, rowCount]` 元组当 `KbSourceSchedule[]` 用，导致 cron 认领推进 `nextRunAt` 却写不出运行记录；已修为取首元素并在真 PG 断言 `runDueSchedules` 真实落 `kb_source_schedule_runs` 行。另修复 `PersonalAutomationEventsListener` 的 `void dispatchEvent` 未捕获 Promise rejection（补 `safeDispatch`，避免 unhandledRejection），并把 `owner` 补进 `ApprovalDecidedEventPayload` 类型、DataSource 注入标 `@Optional()`。 |
| 验收级别与实测 | **第 3 级（真实进程内集成，真 PG + 真 TypeORM Repository + 真生产 Service）**：`wave7-real-pg（已随撤销清理删除）` 在专属库 `autoflow_r45_pg` **3/3 通过**，覆盖 Wave 7 全部 10 个切片的真实落库副作用（条件写、事务、唯一约束、聚合计数、时间线与运行记录）；不带 `DB_HOST` 时整组 skip，不污染常规单测。**第 2 级（单测/内存替身）**：新增 `personal-automation-events.listener.spec.ts` 8 例、`agent-runtime-guardrail.spec.ts` 5 例、追加 `matchesTriggerConfig` 3 例，合计 16 例全绿；受影响既有 116 例回归全绿。 |
| 参考库调研 | 在 `/Users/zou/project/opensource/notes/` 新增 4 篇借鉴记录（`内容护栏与凭据脱敏-r45.md`、`事件驱动个人自动化-r45.md`、`企业治理审计与质量度量-r45.md`、`文档协作与多端通知-r45.md`），覆盖 13 个查询角度、R2/R4/R6/R8/R9/R11/R12/R13/R14 的 18 处源码/文档定位，收敛出 9 条下一轮候选（P0 三条：审批裁决 owner 补齐[本轮已完成]、事件目录与启动自检、护栏结构化容器 fail-closed 脱敏）。主仓库新增内容 0 真名泄漏。 |
| 已知边界 | ① 个人自动化 `schedule` 仍只存 cron 不调度；② 事件触发无规则级去抖/冷却（突发失败可能产生重复 run，见借鉴记录）；③ 护栏未对结构化容器（env/headers/args/DSN）做 fail-closed 脱敏，仅串级文本；④ 真 PG 断言为第 3 级专属库，未达第 4 级浏览器真机；⑤ 新增 4 个内部领域事件未进 `SUBSCRIBABLE_EVENTS` 外部 webhook 目录（刻意隔离）。 |

## 本次交接（2026-12-24 · Wave 7 / R44 企业场景与员工需求十切片第二辑）

| 项 | 内容 |
|---|---|
| 分支 / 提交 | `integration/r39`，在 Wave 6 之上叠加 Wave 7（本地未提交）。迁移 `1790000000304`–`1790000000313` 共 10 个新建，总量 255 → **265**；`check-migrations` / `check-migration-symmetry` / `check-index-drift` 全绿。 |
| 十切片交付 | **W7-1 公司公告与已读回执**（`announcements`，9 端点 + 304）：all/role/project 定向发布、未读计数、已读幂等回执；**W7-2 采集定时同步**（`knowledge-base/ingest/schedules`，6 端点 + 305）：`@Cron` + LeaderGate + `FOR UPDATE SKIP LOCKED` 原子认领、手动 run-now 与运行记录；**W7-3 内容安全护栏**（`guardrails`，7 端点 + 306）：关键词/正则/PII/密钥策略、block/redact/flag 测试预览、脱敏命中记录；**W7-4 员工评测集与回归**（`agent-evals`，15 端点 + 307）：数据集/用例/手动运行、加权通过率与趋势；**W7-5 换班申请与审批**（`shift-swap`，7 端点 + 308）：员工发起→同事同意→管理员批准并事务落 `oncall_overrides`；**W7-6 员工建议与问题反馈箱**（`user-feedback`，8 端点 + 309）：匿名裁剪、投票 toggle、管理员分诊；**W7-7 知识库文档评论**（`kb-comments`，8 端点 + 310）：一层回复、@提及、解决/重开、按文档统计；**W7-8 服务台申请单**（`service-requests`，13 端点 + 311）：动态表单模板、表单校验、审批/处理/完成时间线；**W7-9 合规巡检**（`compliance-checks`，11 端点 + 312）：巡检模板、快照结果行、逐项填写与聚合收口；**W7-10 个人自动化**（`personal-automations`，9 端点 + 313）：「当…则…」规则、启停、手动运行、`dispatchEvent` 与运行日志。 |
| 错误码与契约收口 | `ERROR_CATALOG` 760 → **825**（+65，10 个新分片），`error-status-registry.json` 825/825 覆盖、changes 仅追加 65 条新码理由；`gen:error-i18n` zh/en 各 825 码；`check-enum-drift` ALLOWLIST +10。审计 **304 action / 60 域**（+44 action、+10 域）：`audit.zh`/`audit.en` +44 动作词条 +10 资源词条、`auditMeta` +58 映射、`resourceOptions` +10 资源、`audit.md` 头部与表格同步。OpenAPI 重导：**702 路径 / 849 响应（789 有 schema，92.9%）**，英文映射 +297 条、注入 **5195** 处 `x-i18n-en`；`api-types.ts` 与 `docs/api-reference.md` 附录已重生成。 |
| 共享接线 | 9 个新 Nest 模块挂 `app.module.ts`（采集定时同步并入既有 `KnowledgeBaseModule`），`check-module-cycles` 环数 1 ≤ 基线；`JWT_ONLY_API_KEY_PATHS` 加 10 个新前缀；10 条前端路由进 `router.tsx` / `route-registry.ts` / shell 导航与命令面板，10 个 i18n 单元（共 **89** 单元）全进 barrel/bundle/`units.generated.ts`，`i18n-orphans` 新增 0、动态键基线 +14 文件；Atlas 模块索引与迁移自述、`docs/atlas/05-interfaces/rest-api.md`（132 controller / 104 前缀）已同步。 |
| 最高验收级别与实测 | **第 3 级仅限 schema 层**：真 PG `autoflow_r44` 实查 **265 条迁移已应用**、最新 `CreatePersonalAutomations1790000000313`，22 张新表全部存在。业务逻辑为**第 2 级（单测 / 内存替身）**：10 个新模块 service spec 共 **176 例全绿**（公告 17 / 采集调度 22 / 护栏 27 / 评测 14 / 换班 20 / 反馈 10 / 评论 11 / 服务台 21 / 巡检 13 / 自动化 13）+ 公告页面 3 例。`make check` **10/10 通过**；web 全量 vitest **672/672 文件 / 5572 passed + 1 skipped（5573）**；跨面守卫（审计动作 / 接口地图 / Atlas / 条件写 / enum drift / 错误格式与 i18n / API 参考 / OpenAPI 英文注入 / cron / 模块环）全绿；前端 `npm run build` 通过。 |
| 已知边界（诚实声明） | ① 本轮业务逻辑仅到「单测 / 内存替身」，未逐切片做真 PG 进程内业务断言、未达第 4 级浏览器真机；② W7-2 cron 精度 1 分钟、进程内串行抓取，同实例批量超过 1 分钟可能与下一拍重叠；③ W7-3 护栏未接 agent runtime 实时拦截，只提供 `evaluateText` 与测试预览；④ W7-4 仅 `manual` 评测模式，未接真实模型自动执行；⑤ W7-5 未校验覆盖窗口重叠、无通知投递；⑥ W7-6 反馈箱团队公开、投票无防刷；⑦ W7-7 未复制 KB 文档 ACL，@提及只存 id 不推送；⑧ W7-8 动态表单为同步静态校验、无附件与 SLA 提醒；⑨ W7-9 检查项人工填写、未自动对接系统指标；⑩ W7-10 `schedule` 仅存 cron 不调度、`dispatchEvent` 未接入其他模块、50 条上限为服务层计数；⑪ 条件写基线 `wholeRowSaves` 46→48（公告创建与已读插入两处纯 INSERT）。 |

## 本次交接（2026-12-24 · Wave 6 / R43 企业场景与员工需求十切片）

| 项 | 内容 |
|---|---|
| 分支 / 提交 | `integration/r39`，在 Wave 5 之上叠加 Wave 6（本地提交，未 push；`main` / `develop` 未动）。迁移 `1790000000295`–`1790000000303` 共 9 个新建（295 委托、296 交接班、297 入职、298 反馈、299 提示词库、300 采集源、301 复审、302 隐私、303 纪要），总量 246 → **255**；`check-migrations` / `check-migration-symmetry` / `check-index-drift` 全绿。 |
| 十切片交付（67 端点） | **W6-1 审批外出委托**（`approval-delegation`，6 端点 + 迁移 295）：外出窗口内把待审批人自动改派给委托人，`lastNotifiedAt` 条件写做提醒节流，通知服务缺席不抛错；**W6-2 班次交接**（`shift-handoff`，8 端点 + 296）：交接快照（未结事项 / 待审批 / 当前值班人）+ 草稿→发布→确认接收三态；**W6-3 入职清单**（`onboarding`，11 端点 + 297）：模板与运行双表，事项勾选走 `status="active"` 条件写、非 active 抛 `ONBOARDING_INVALID_STATE`；**W6-4 回答反馈与质量分析**（`agent-feedback`，5 端点 + 298）：赞/踩 + 原因，按日聚合趋势，页面挂 `RequireAdmin`；**W6-5 全局搜索**（`search`，2 端点，0 迁移）：任务 / SOP / 员工 / 知识库 / 会话 / 技能 / 项目七类并行查询，按 JWT 用户收口；**W6-6 团队提示词库**（`prompt-library`，10 端点 + 299）：版本 CAS（`{ id, version }`）与归档 `archivedAt IS NULL` 条件写，变量提取 + 渲染预览 + 使用计数；**W6-7 知识库网页导入**（`knowledge-base/ingest`，4 端点 + 300）：URL 入库 / 重同步 / 清空，SSRF 钉闸；**W6-8 文档复审**（`doc-review`，6 端点 + 301）：到期复审 + 延后 + 管理员批量补建，逾期看板；**W6-9 数据合规导出与匿名化删除**（`privacy`，7 端点 + 302）：export 走白名单字段 JSON 快照（单条截断 / 总量 5MB），erasure 单事务匿名化，**必须另一名管理员审批**；**W6-10 会议纪要与行动项**（`meeting-notes`，8 端点 + 303）：决议 / 行动项 + 定稿锁内容 + 行动项一键转任务并回填 `taskId`。 |
| 错误码与契约收口 | `ERROR_CATALOG` 700 → **760**（+60，10 个新分片：委托 6 / 交接 6 / 入职 10 / 反馈 6 / 搜索 3 / 提示词 5 / 采集 6 / 复审 5 / 隐私 8 / 纪要 5），`error-status-registry.json` 760/760 覆盖，`gen:error-i18n` zh/en 各 760 码；`check-enum-drift` 按 `as const satisfies` 先例登记 10 个新分片。审计 **260 action / 50 域**（+44 action、+9 域）：`auditMeta` +44 映射、`resourceOptions` +8 资源并新增 `audit.group.knowledge` 分组、`audit.zh`/`audit.en` 各 +44 动作词条 +8 资源词条、`audit.md` 表格与头部同步。OpenAPI 重导：**640 路径 / 769 操作**，注入 **4652** 处 `x-i18n-en`；响应 schema 覆盖 **696/756（92.1%）**；`api-types.ts` 与 `docs/api-reference.md` 附录已重生成。 |
| 共享接线 | 9 个新 Nest 模块挂 `app.module.ts`（知识库采集并入既有 `KnowledgeBaseModule`，不另立模块），`check-module-cycles` 环数 1 ≤ 基线；`JWT_ONLY_API_KEY_PATHS` 加 11 个前缀；`write-guard-coverage` 11/11（新控制器写端点全部登记 `@WriteGuard` + 归属断言）；`route-authz-matrix` 把 `LlmGatewayKeyGuard` 登记为补偿守卫。前端 10 条路由（`/me/approval-delegations`、`/shift-handoffs`、`/onboarding`、`/agent-quality`（ADMIN）、`/search`、`/prompt-library`、`/kb-ingest`、`/doc-review`、`/privacy`、`/meeting-notes`）进 router / route-registry / 菜单 / 命令面板，10 个 i18n 单元（共 **79** 单元）全进 barrel / bundle / `units.generated.ts`，`i18n-orphans` 新增孤儿 **0**、`i18n-key-baseline` 登记 11 个动态键文件。 |
| 最高验收级别与实测 | **第 3 级仅限 schema 层**：真 PG `autoflow_r40` 实查 **255 条迁移已应用**、最新为 `CreateMeetingNotes1790000000303`，10 张新表全部存在。业务逻辑为**第 2 级（单测 / 内存替身）**：新模块 service / controller 单测共 17 套全绿；web 侧 5 个新页面测试（交接 / 入职 / 采集 / 复审 / 纪要）通过。`make check` **10/10 通过**（codegraph sync、双端 typecheck 4 项、双端 lint、后端相邻 17 套件、web 相邻 181 文件 / 1534 用例、docs 守卫含 budget），web **全量 vitest 671/671 文件 / 5569 用例通过**（+1 skipped）；`check-audit-actions-doc`（260 action / 50 域）、`check-atlas-counts`、`check-interface-maps`（REST 122 controller / 94 前缀）单跑全绿；前端 `npm run build` 通过。全量 vitest 额外抓出一条相邻测试未覆盖的缺陷：`pages/privacy/PrivacyPage.tsx` 的 `<Drawer width={640}>` 属 antd v6 已弃用 prop，已改 `size={640}` 并复跑 `antd-deprecation-clean` 11/11。**未做**逐切片真 PG 业务断言，**未达**第 4 级浏览器真机。 |
| 已知边界（诚实声明） | ① W6-1 提醒的 `lastNotifiedAt` 是条件写但无分布式锁，多副本下可能重复提醒一次；② W6-5 全局搜索是各域 `ILIKE` 并列查询，未接 `tsvector` 全文索引，数据量上来需替换；③ W6-7 采集为单次抓取入库，无定时重抓调度，需手动重同步；④ W6-8 复审到期靠查询时判 `dueAt`，无主动推送提醒；⑤ W6-9 **erasure 不可逆**：单事务匿名化目标用户，执行前必须二次确认，隔离库之外不得执行；⑥ W6-10 行动项转任务只落 `tasks` 行并回填 `taskId`，不自动触发执行；⑦ 10 个切片的写路径均已按 ADR-026 处理——状态机迁移用真谓词条件写（隐私 3 处、提示词库 2 处、入职 1 处），字段编辑/节流时间戳用 `adr-026-exempt` 注明，8 处创建路径整行 save 进 `conditional-writes-baseline.json`（38 → 46，附逐点理由）。 |

## 本次交接（2026-12-24 · Wave 5 / R42 七切片深化与持续落地）

| 项 | 内容 |
|---|---|
| 基线与分支 | 分支 `integration/r39`，在 Wave 4 提交 `b3b13c82a` 之上叠加 Wave 5（本地 commit 见 git log）。`main` / `develop` 未动，**未 push**。迁移：本轮新建 4 个（`290` LLM 并发列、`291` memory `pending_review` 四态 CHECK、`293` `workbench_pins`、`294` `run_preset_schedules`）；**预留号 `292` 已退还**（W5-4 用现有列原子认领完成去重，未建文件），迁移总数 **246** 全注册、symmetry 0 违规。 |
| 7 切片交付 | **W5-1 LLM 网关**（模型能力 `system_configs` 前置视觉/超窗筛选、粘性键路由 `x-llm-session`/`user`/Key 主体 TTL 1800s、Key `expiresAt` 401、`maxConcurrentRequests` 条件 UPDATE 原子并发闸 finally 释放、新增 `GET/PUT /ai/llm-gateway/capabilities` 与前端能力 Tab）；**W5-2 记忆审阅门与 6 码收编**（`MEMORY_GOVERNANCE_*` 全局 `AppError`，`pending_review` 不被普通召回命中，审阅 submit/approve/reject + `GET pending` 全 200，前端待审 Tab）；**W5-3 账本 8 码收编与真 HTTP 闭环**（`CHANGE_LEDGER_*` `AppError`；KB 回滚白名单补 `visibility`/`projectId`/`aclUserIds`；supertest 真打 `KbDocController`/`ConfigController` 验证落账、4xx 不记、回滚恢复、二次 409 与并发单赢家）；**W5-4 `run_skill` 与去重**（技能查 `capabilities` 后落真实 `ops_watch` `agent_sessions` 行 + 投 `AGENT_QUEUE_NAME` BullMQ，`ModuleRef` 惰性取 `AgentSessionService` 不成环；冷却原子 UPDATE + `dedupeKey` 唯一索引；前端开放 `run_skill`）；**W5-5 工具超时 / 重复 advisory / checkpoint**（`ToolGuardHooks`：逻辑墙钟超时 race 落 `status="error"`（errorMessage 标超时原因）终态后迟到回填只留一行、真实 tier 取自工具集；同 `(sessionId, toolName, argsDigest)` 成功重复按阈值整数倍 user 提醒不阻断；摘要首行 `[context-checkpoint digest=... constraints=...]` 二次折叠识别不叠加；总闸关闭回退）；**W5-6 `workbench-pins`**（新模块 `WorkbenchPinsModule` 已挂 `app.module.ts`，4 端点全类型化 DTO，表 `workbench_pins` 上限 30 + 唯一防重 + 站内 URL 白名单 + 本人隔离 404，5 错误码进 `WORKBENCH_PINS_CODES` 分片并补审计 `workbench_pin.create/delete/reorder`；前端新页 `/workbench-pins` + i18n unit `workbenchPins` 已挂 barrel/units/router/route-registry/shell 词条）；**W5-7 预设定时计划**（子控制器 `run-presets/schedules` CRUD/toggle，表 `run_preset_schedules`；`@Cron` LeaderGate + `guardedCron` + SQL 区间谓词 `"nextRunAt" <= now()` 原子认领，lead 回炉修复了原 `id+enabled` 谓词并发双触发缺陷；失败推进 `nextRunAt` 不死循环）。 |
| 错误码与契约收口 | 全局错误码 **681 → 700**（+19：8 `CHANGE_LEDGER_*` + 6 `MEMORY_GOVERNANCE_*` + 5 `WORKBENCH_PIN_*`；**注意破坏性字符串变更**：原 `memory_governance.*` 6 码、`change_ledger.*` 8 码的响应 `errorCode` 已替换为新 UPPER_SNAKE 码，HTTP status 不变；审计 action 字符串未变）。`error-status-registry.json` 700/700 覆盖并补 19 条 `changes`（status 原值 from=to 首次登记），`gen:error-i18n` 已跑（zh/en 700 码）。新增审计 action 共 10 个已补 `auditMeta`/`audit.zh`/`audit.en`/`resourceOptions`/`audit.md`（216 action / 41 域）。OpenAPI 重导：**587 路径 / 702 操作**，注入 **4557** 处 `x-i18n-en`；响应 schema 覆盖棘轮 **614 → 629/689（91.3%）**；controller 112 / 路由前缀 85，`rest-api.md` 已同步。 |
| 守卫与脚本修复 | lead 修 `scripts/check.mjs` `changedFiles()` 增加 `fs.existsSync` 过滤（删除的 `change-ledger.errors.ts`/`memory-governance.errors.ts` 喂给 eslint 会报 No files matching 假红），`NEW_MD_BUDGET` 9→10（新增第 10 个结构页 `modules/workbench-pins.md`）。顺手清掉全量 vitest 暴露的 Wave 4 遗留 5 个文件共 6 行源码守卫欠账（2 处 `join('、')` 改 `common.listSep.comma`、1 处紧邻全角冒号并进词条值、3 处裸 `toLocaleString`/`toLocaleDateString` 改 `utils/timeFormat` 的 `formatDateTime`）。`check-enum-drift.mjs` ALLOWLIST 按 `MY_TODO_CODES` 先例登记 `WORKBENCH_PINS_CODES`（`as const satisfies` 形态）。`.env.example` 增 `AGENT_TOOL_CALL_TIMEOUT_MS=120000` 与 `AGENT_REPEAT_TOOL_ADVISORY_THRESHOLD=3`。 |
| 最高验收级别与实测 | **第 3 级（真实进程内集成，真 PG + 真 Nest/supertest + 本地 HTTP stub）**；**未达第 4 级**（未做浏览器真机、未接外部真实付费模型供应商端到端）。lead 独立串行复跑 7 隔离库（`autoflow_w4_llm`/`_mem`/`_change`/`_duty`/`_harden`、`autoflow_w5_pins`、`autoflow_w4_preset`）`verify-w5-*.spec.ts`：**39/39 通过**（llm 7、mem 4、change 8、duty 3、harden 5、pins 7、preset 5），含迁移 up/down/up、0291 有 pending_review 行 revert、并发不超卖/不重复触发/账本单行等 DB 副作用断言。静态守卫：13 项契约/语言/迁移/cron/Atlas 守卫全绿、响应 schema 629/689、`typecheck:all`（含 web `tsc -b`）0 error、`make check` **10/10 通过**、前端 `npm run build` 通过、`test:docs` 通过。 |
| 已知边界（诚实声明） | ① LLM `temperature`/`top_p` 未透传：下游 `MultimodalRequest` 无对应字段（只透传 `max_tokens`→`maxTokens`），未改 `modules/ai/`；② 粘性绑定与能力表存 `system_configs` JSONB 整体 upsert，多副本存在 last-write-wins 窗口，粘性路由内存外多副本语义受限于 JSONB 覆盖；③ `run_skill` 投递 BullMQ 后真实 Agent 模型执行结果未在 standalone PG harness 内等待（验证到真实 `agent_sessions` 落行与队列投递）；④ W5-5 工具超时是 `Promise.race` 逻辑超时（执行器接口不收 `AbortSignal`，底层不可取消），超时后若底层迟到成功，账本行被条件回填为 `ok` 而终态仍只 1 行，模型侧已收到 timeout 提示；重复 advisory 计数为单进程内存态（1000 键有界，多副本不共享）；⑤ 预设定时计划按服务器默认时区、错过窗口只补当前一轮不回放；⑥ `WORKBENCH_PIN_DUPLICATE` 码已登记但当前重复 pin 走幂等返回不抛；审计写入统一 `@Optional` fail-open；⑦ KB 回滚不覆盖 `archivedAt` 与 `archive`/`restore/:version` 采集，配置回滚不还原 `isSecret`；⑧ `WORKBENCH_PIN` / 审阅 / 账本等权限与并发均经 service/真 PG 验证，浏览器点击链未做第 4 级验收。 |

## 本次交接（2026-12-24 · Wave 4 / R41 企业扩容 10 切片落地与收口）

| 项 | 内容 |
|---|---|
| 分支 / 提交 | `integration/r39`（Wave 4 本地提交，未 push；父提交 Wave 3 `4dc4c2790`；`main`/`develop` 未动） |
| 最高验收级别 | **第 3 级（真实 PG + 真 Nest 进程内集成）**：lead 在 10 个独立隔离库 `autoflow_w4_*` 串行复跑 10 份 `verify-w4-*.spec.ts` **49/49 用例全过**；`role-task-memory.real-pg.spec.ts` 在临时隔离库 `autoflow_r40_z`（用后已删库）**9/9 全过**；全量 `AppModule` 真 PG 隔离库 `autoflow_r40`（242 迁移全部应用）OpenAPI e2e 导出成功（576 路径）。未达第 4 级浏览器真机验收，未接外部真实模型供应商端到端联调 |
| 十片范围 | W4-1 OpenAI 兼容 LLM 网关（`modules/llm-gateway/`，`acf_` API Key 鉴权 `POST /api/v1/chat/completions` 非流式/SSE 与 `GET /api/v1/models` + `ai/llm-gateway` 管理面，PG 原子配额桶，迁移 281）；W4-2 我的待办聚合（`me/todo` 6 源聚合 + 凭据临期扫描去重账本，迁移 283）；W4-3 运行预设（`run-presets` 8 端点，SOP/模板参数模式扫描与共享运行，迁移 284）；W4-4 资产移交（`asset-transfers` 7 端点，盘点快照、confirm/reject/cancel CAS 与逐项过户，迁移 285）；W4-5 Plan 计划卡（`agent-plan` 6 端点，审批后签发带 `allowedScope` 与 HMAC 的 grant 并挂进 `tool-executor`，迁移 286）；W4-6 上下文分级修剪 / 工具结果脱敏与不可信定界包裹 / 周期 2–3 震荡检测（`modules/agent/context-guard/` 纯函数 + `agent-runtime` / doom-loop 挂钩，0 迁移）；W4-7 值守职责 charter（`employee-duty` 8 端点，版本 CAS、冷却与执行账本 `employee_duty_runs`，迁移 287）；W4-8 记忆治理（`memory-governance` 7 端点 + `memory` 加 `importance`/`status`/`supersededById` 列，召回默认过滤非 active 并按重要性同分决胜，迁移 288）；W4-9 变更账本与回滚（`change-ledger` 4 端点 + 模块内 `APP_INTERCEPTOR` 全局采集 kb-docs/config 写操作、防二次回滚唯一索引，迁移 289）；W4-10 批量操作与命令面板（`bulk-ops` 3 POST 端点逐项 ACL 允许部分成功 + `dryRun`，前端批量工具栏/对话框/命令面板补充入口/编辑器草稿 hook，0 迁移） |
| 共享接线与契约收口 | 9 个新 Nest 模块挂入 `app.module.ts`（`check-module-cycles` 环数 1 ≤ 基线 1）；`JWT_ONLY_API_KEY_PATHS` 加 9 个 JWT-only 前缀（刻意不加 `v1` 以免拦截 `acf_` Key）；`ERROR_CATALOG` 681 码（7 个分片 spread，`error-status-registry.json` 633→681 纯新增 48 码、0 存量 status 变更）；审计标签/文档/资源分组补齐（`audit.md` 206 action / 40 域）；i18n 68 单元（67 懒加载，zh/en 各 8617 键）全进 barrel/bundle，0 新增孤儿；9 条主路由 + 深链 `/agent-sessions/:sessionId/plan` 进 router/route-registry/菜单图标；Atlas 新增 9 篇模块页（56 模块索引，242 迁移自述，`NEW_MD_BUDGET` 6→9 系 Atlas 一模块一页结构页）；REST 地图 110 controller / 83 前缀；OpenAPI 响应 schema 覆盖 614/674（91.1%，基线已更新至 614 覆盖键）；`asset-transfers` 原 Swagger 误标数组的 preview/list 修正为真实信封响应 DTO，`api/assetTransfers.ts` 全部改为 `components['schemas']` 合同派生（字段/名字双漂移守卫全绿）；`write-guard-coverage` 11/11 通过 |
| 已跑验证 | `make check` **10/10 全过**（codegraph sync、api/web 4 项 typecheck、双端 lint、后端相邻 24 套件 402 例与前端全量 vitest、docs 守卫/样式/新增 md 预算）；额外全量 `tsc -p tsconfig.spec.json` / `tsconfig.e2e.json` 与 `npm run typecheck:all` 0 error；`npm run lint:i18n`、`i18n-orphans`、响应 schema、web-type-drift / field-drift、面向用户语言（欠账 1 ≤ 基线 1）、错误格式（681/681）与 `--selftest`、enum-drift、迁移四守卫、条件写、体量上限、Atlas/REST 地图、事件 parity、OpenAPI 英文注入 `--check` 与附录 `--check` 全绿；前端 `npm run build` 通过 |
| 已知边界 / 生产前置 | ① **`AGENT_PLAN_GRANT_SECRET` 生产必须配置强随机值**（未配置回落弱常量，仅够本地联调）；② 上下文守卫默认开启（`AGENT_CONTEXT_GUARD_ENABLED=1`，设 `0` 原样回退），默认预算 32000 字符、保留最近 6 个用户轮 / 2 个工具结果轮、周期重复阈值 3；开启后工具结果消息带 `<untrusted_tool_result>` 定界包裹（`agent-runtime.service.spec.ts` 已同步断言包裹+原文内容）；③ W4-7 `run_skill` 动作未开放（记 `failed` 不假成功，仅支持已开放执行类型），9 个 UPPER_SNAKE 码已入全局目录；④ W4-3 SOP 指派已接 `SopService.assign` 但隔离库无执行器未跑端到端完成态（任务模板实例化落 `tasks` 行已实测）；⑤ W4-9 全局采集拦截器随模块挂载即生效（采集 kb-docs/config 指定写路由、跳过 `/change-ledger`、异常只 warn），未做 HTTP 级并发回滚 e2e；⑥ W4-8 `memory_governance.*`（6 码）与 W4-9 `change_ledger.*`（8 码）走本地自包含异常字面量未入 `ERROR_CATALOG`，前端按本地 message 展示（后续可收编目录）；⑦ W4-10 `BULK_OPS_*` 6 码是逐项 `results[].errorCode` 而非 HTTP 异常码；⑧ LLM 网关 `/v1/chat/completions` `temperature` 接收未下传 `MultimodalRequest`，OpenAPI 200 schema 描述非流式 JSON 形态（SSE 流式帧不另建 schema），`chatCompletions` 以 `@WriteGuard(scope:"token")` + `@Public()` 登记在 `openIds` |


## 历史交接归档

按月份滚动归档（原文逐字保留、只重写相对链接；归档区不再更新）：

- [agent-handoff-2026-11.md](archive/handoffs/agent-handoff-2026-11.md)（2026-09-19 ~ 2026-11-30）
- [agent-handoff-2026-12.md](archive/handoffs/agent-handoff-2026-12.md)（2026-12-03 ~ 2026-12-23）

（历史快照，仅供追溯；当前事实以本文件上半部分为准。）
