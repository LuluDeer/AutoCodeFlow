# AutoCodeFlow Agent Handoff（历史归档：2026-12）

> **本文件是历史快照，不再更新。** 本文件收录 4 段交接（2026-12-25 ~ 2026-12-25），由
> [`docs/AGENT_HANDOFF.md`](../../AGENT_HANDOFF.md) 滚动切分而来，保留用于追溯当时的决策与验证证据。
> 当前活跃交接请回 [AGENT_HANDOFF.md](../../AGENT_HANDOFF.md)。
>
> 归档理由：主文件长期 append-only 增长到读不动（2026-12 实测 1387KB / 7518 行），
> 而接手时真正需要的是近期上下文，更早的段落属于历史证据。

---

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
