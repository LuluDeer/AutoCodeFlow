# AUTONOMY-STATE — 状态卡（2026-12-30 · R109 / Wave 95 收口 · 交接版 · ≤50 行）

**基线**：8b314e068（develop）· 代码工作树干净 · 未 push · R79–R109 累计 134 个提交（自 df5772ebd 起）。

## Round 79–108（已提交，摘要）
- R79 Wave 64+65「失败→降级→恢复」：群消息幂等(463) · 交付回执(464) · 桌面 lost/resync · Web 游标 · 群聊退避+gap · 流内鉴权复核 · 草稿过期 · 队列接线+needsYou · ui-audit 22→25 页。
- R80 Wave 66 可恢复性一公里：搜索降级结构化 · 连接三态 · 桌面终态页+审批失败分流 · 员工的一天入口。
- R81 Wave 67：桌面读游标 · 保险库只读诊断 · 清 5 条基线红 · ui-audit interactions · 连接指示器窄容器。
- R82 Wave 68：保险库 use-list IPC+枚举 · 群列表退避 · mentions 降级+群回读 repliesOmitted · flaky Esc→useLayoutEffect+lastSyncedAt · SSE heartbeat。
- R83 Wave 69 极端口径验收：三口径基线 · 回到最新 24px · mentions 降级 web · enum-drift 登记 · 463/464 spec。
- R84 Wave 70：320px 窄屏 18 err→0 · probe heuristic 正负样本 · desktop config-sections 41→0。
- R85 Wave 71：四口径 0 err（warn 18→0）· openapi/api-types + 英文映射 + api-reference 附录。
- R86 Wave 72 真栈 e2e：真 PG 463/464 迁移 · 真 Nest HTTP 四端点 · 极端残留清理。
- R87 Wave 73：probe 口径（grid flow-*、flexShrink===0）· r87-a2 e2e 四分支 · size-caps 972→967。
- R88 Wave 74：size-caps 非豁免清零 → 941 全 ALLOW；B4 参考库信息架构对照。
- R89 Wave 75：命令面板 `>` 模式 · 快捷键速查键位搜索 · 页签三档+持久化契约 · 通知中心单一事实源。
- R90 Wave 76：启动预取 bootstrap · 搜索快捷筛选+分组上限常量 · fresh/keep 5s+快捷打开上下文 · 主题预览卡+侧栏固定纯函数。
- R91 Wave 77：ui-audit 三口径全绿（baseline 204/0/0）· 通知保留期接运行路径 · 审批交互参考库对照 · 离线 Playwright 10 passed。
- R92 Wave 78：confirmDanger 统一入口 · 行内审批键盘+禁答单锁+m:ss 倒计时 · summarizeApprovalScope+精确指纹 spec · 撤销 toast 8s+找回入口。
- R93 Wave 79：桌面 approvalRules 精确指纹+旧宽规则读即丢弃 · RollbackModal 目标版本+单飞锁 · GrantScope+reach+不再询问偏好 · 真后端 Playwright 1 passed（暴露旧 dist 假失败）。
- R94 Wave 80：dev-mock 指纹同步 · 真栈 e2e preflight 脚本（3133 输入/403 迁移）· 禁用用户确认接偏好+删重复 PermissionGrantCard · 工具风险四级已有等价不重造。
- R95 Wave 81：OpenAPI 契约零漂移（查出 LoadInboxOptions 类型增长）· ui-audit 五口径 0/0 · confirmDanger 11 处 · 工作台布局持久化对照。
- R96 Wave 82：LoadInboxOptions 内联回绿 · 纯函数 pane 树模型 · 解开 5 处测试语义阻塞并迁 confirmDanger · 真栈 3 passed（偏好落库+搜索/命令面板）。
- R97 Wave 83：pane 恢复全量守卫+未验证态接运行路径 · 刷新/冷启动分流与 staging 模型 · 再迁 9 处高危确认 · 审计/冲突反馈对照。
- R98 Wave 84：DiffFieldsTable 双预算+码点截断 · 回滚 409 冲突摘要 · 审计检查点纯模型 · 五口径+真栈 3 passed 回归全绿。
- R99 Wave 85：恢复态可见 Alert+显式对账 · PaneTreeView 组件 · 409 安全元数据 params 富化 · 异步状态只读对照。
- R100 Wave 86：ui-audit 恢复态两夹具（banner 12 OK 12，基线重签 216/0/0）· 瞬态重试延迟模型 · 离线/恢复通知成对替换 · **真栈抓到并修复 409 摘要顶层 reject 缺陷（4 passed）**。
- R101 Wave 87：幂等 GET 429/502-504 有界重试（保留 F-41 500 不重试）· 工作区可切换两栏 pane 树模式 · 多工作区/隔离对照 · 真栈恢复态 fail-closed 5 passed。
- R102 Wave 88：稳定上下文键+切换单飞模型 · 未保存草稿切换护栏 `assertUnchanged` fail-closed · `dangerPopconfirm` 统一入口+9 处（154→145）· 五口径+真栈 5 passed 回归。
- R103 Wave 89：页签按项目隔离（`/projects/<id>`）· **lead 修 first-restore 告警条回归（5 例既有测试；workbench 108/971）** · 不可变 WorkspaceScope 模型 · Popconfirm 16 处（145→129）· 真栈 7 passed（37.7s）。
- R104 Wave 90：WorkspaceScope 接会话切换/恢复 · Popconfirm 第三批 13 处（129→116）· 五口径全 0/0 + 真栈 7 passed（40.2s）· 大列表/键盘无障碍对照（17 范式）。
- R105 Wave 91：滚动锚点接 EmployeeListPage（查询变化 fail-closed）· `list-selection.ts` Shift/across/混选收窄纯模型 · `WorkbenchTabStrip` aria-orientation+typeahead+焦点来源（workbench 110/986）· 剩余 8 处 Modal.confirm（23→16）。
- R106 Wave 92：`list-selection.ts` 接 TaskListPage（Shift/additive/across 全选筛选集）· 表格行键盘导航 · 删除后焦点就近回落模型接 EmployeeListPage · 五口径全 0/0 + 真栈 7 passed（39.5s）。
- R107 Wave 93：滚动锚点接 TaskListPage（+3/−1 行保留 T1/T2）· 行键盘导航扩到 EmployeeListPage（未加 checkbox 保持几何）· Popconfirm 第四批 14 处（116→102，调用点 37→51）· 表单校验/脏态对照（17 范式）。
- R108 Wave 94：confirmDanger/dangerPopconfirm opt-in noDefaultButton（Enter 不删）迁 3 处永久删除 · **V2 纠正 brief 前提（已有 useBlocker，不重造）并补三态「保存并离开」+assertUnchanged fail-closed** · 共享 formValidationA11y 接 TaskFormPage · 五口径全 0/0 + 真栈 7 passed (37.5s)。
- R109 Wave 95：noDefaultButton 精确扩 10 处不可撤销确认（9 files/100 passed）· formValidationA11y 扩 3 页并自修懒挂载 observer/异步聚焦两 bug（6 files/81）· TaskFormPage 三态未保存守卫+自修 blocker.proceed 竞态（7 files/76）· 任务进度/可观测性只读对照（16 范式）。
- R109 lead R6：web tsc 0；vitest 5 files/31 passed；lint:i18n 0（9576↔12042）；size-caps 非豁免 0；**官方 `npm --prefix apps/admin-web run build` EXIT 0**；check-docs 10/10；ref-leak-check 0；工作树干净。
- PLAN-CLAIMS 压缩迁移 1790000000204/1790000000092（原文逐字归档）并加 Wave 95 后 183907B；AGENT_HANDOFF rotate 归档 12 段到 agent-handoff-2026-12-18.md + 新增 Wave 95 段后 109079B / 280 行。
## 未结项（如实）
- **真栈 e2e**：先 `npm run build`（旧 dist 造成 404/42P01，现由 `check-real-e2e-preflight.mjs` 拦截 3133 输入/403 迁移）；Playwright 从 `apps/admin-web` cwd 跑；隔离库 `UX_E2E_DB_NAME` + `node pg` 建/删、`UX_E2E_PASSWORD` 取 admin-api/.env 的 INITIAL_ADMIN_PASSWORD；`opensource/tools/refsearch.py` 已补 `os.chdir(d)`；ui-audit 基线默认口径 216/0/0。
- W1–W3 级别 2 未跑真浏览器/ui-audit/真栈 e2e；其余 14 个 useForm 未接 formValidationA11y、announcement 未加独立 aria-live；余 16 处 Modal.confirm + 102 处 Popconfirm；size-caps 941 条 ALLOW 存量；审计检查点与 recovery-navigation.ts 未接生产；真机点击/真 Electron/其余 20+ real-stack/CI 复现未做。
## 下轮第一步（Round 110 · 已立项 X1–X4）
| 片 | 目标 |
|---|---|
| X1 | 统一任务状态映射与轮询判据：`toUnifiedTaskStatus` + `taskDetailNeedsStatusPoll` 纯函数模型 + 单测，并接 1 处真实状态映射 |
| X2 | 进度展示模型：`clampProgress` + `softDisplayProgress`（展示永不写回、未完成 <100、终态成功 100/失败保留 stored）+ `formatProgress` |
| X3 | 卡住看门狗模型：`createArmableStallWatchdog`（arm/touch/disarm/stop、executionId 拒旧执行迟到事件、等待审批 vs 真卡住），可控时钟单测 |
| X4 | R109 全量验收：五口径 ui-audit（216/108/482/216）+ 真栈 Playwright 7 passed 回归 |
## 方法学
- 测试标题一律英文；PLAN-CLAIMS 加行前量余量并逐字归档压缩行；证伪式验证（还原 HEAD / mutation）拿红证据；jsdom mock 必须与真实 axios 拦截器形态一致、关键契约升到级别 4；**F-41：HTTP 500 不重试**；R100-N4 顶层 reject 形态不得回退；确认类 helper 一律 `Promise<boolean>` 单次 settle、禁 `window.confirm`；`first-restore` 不弹恢复告警但保持 `unvalidated`；**触碰 `WorkbenchShell` 必须跑 `vitest run workbench` 宽口径**；真栈后 DROP 隔离库并清 3107/5179。
