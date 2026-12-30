# AUTONOMY-STATE — 状态卡（2026-12-30 · R112 / Wave 98 收口 · 交接版 · ≤50 行）

**基线**：cf9468cd2（develop）· 代码工作树干净 · 未 push · R79–R112 累计 158 个提交（自 df5772ebd 起）。

## Round 79–111（已提交，摘要）
- R79 Wave 64+65「失败→降级→恢复」：群消息幂等(463) · 交付回执(464) · 桌面 lost/resync · Web 游标 · 群聊退避+gap · 流内鉴权复核 · 草稿过期 · 队列接线；R80 Wave 66 搜索降级结构化/连接三态/桌面终态页；R81 Wave 67 桌面读游标/保险库诊断/清 5 条基线红。
- R82 Wave 68 保险库 use-list IPC/群列表退避/mentions 降级/SSE heartbeat · R83 Wave 69 三口径极端口径验收 · R84 Wave 70 320px 窄屏与探针正负样本 · R85 Wave 71 四口径 0 err + OpenAPI 刷新。
- R86 Wave 72 真 PG 463/464 迁移与真 Nest HTTP 四端点 · R87 Wave 73 probe 口径/r87-a2 e2e · R88 Wave 74 **size-caps 非豁免清零 → 941 全 ALLOW** + 信息架构对照。
- R89 Wave 75 命令面板 `>` 模式/快捷键速查/页签三档/通知中心 · R90 Wave 76 启动预取/搜索快捷筛选/fresh-keep/主题预览卡 · R91 Wave 77 ui-audit 三口径全绿 + 审批交互对照 + 离线 Playwright。
- R92 Wave 78 confirmDanger/行内审批键盘/m:ss 倒计时/撤销 toast 8s · R93 Wave 79 桌面精确指纹/回滚单飞/GrantScope/真后端 Playwright 1 passed · R94 Wave 80 dev-mock 指纹/真栈 preflight/确认偏好接线。
- R95 Wave 81 OpenAPI 零漂移/五口径 0/0/confirmDanger 11 处 · R96 Wave 82 LoadInboxOptions 回绿/pane 纯函数树/解开 5 处测试语义阻塞/真栈 3 passed · R97 Wave 83 pane 恢复守卫接运行路径/刷新分流模型/9 处确认迁移。
- R98 Wave 84 DiffFieldsTable 双预算/409 冲突摘要/审计检查点模型 · R99 Wave 85 恢复态可见 Alert/PaneTreeView/409 params 富化 · R100 Wave 86 恢复态夹具 12 OK 12（基线重签 216/0/0）/重试延迟模型/离线成对通知/**真栈抓到并修复 409 顶层 reject 缺陷（4 passed）**。
- R101 Wave 87 幂等 GET 429/502-504 有界重试（保留 F-41 500 不重试）/两栏 pane 树模式/真栈恢复态 5 passed · R102 Wave 88 上下文键与切换单飞模型/未保存护栏/dangerPopconfirm 统一入口。
- R103 Wave 89 页签按项目隔离/**lead 修 first-restore 告警条回归（5 例既有测试）**/WorkspaceScope 模型/真栈 7 passed · R104 Wave 90 WorkspaceScope 接会话切换/Popconfirm 第三批/大列表与无障碍对照。
- R105 Wave 91 滚动锚点接员工列表/Shift-across 选择模型/TabStrip 无障碍/剩余 8 处 Modal.confirm · R106 Wave 92 选择模型接 TaskListPage/行键盘导航/删除焦点回落/五口径与真栈回归。
- R107 Wave 93 滚动锚点第二页/行键盘第二页/Popconfirm 第四批（116→102）/表单校验对照 · R108 Wave 94 noDefaultButton 防误触/**V2 纠正 brief 前提不重造 useBlocker 并补三态「保存并离开」**/formValidationA11y/五口径与真栈回归。
- R109 Wave 95 noDefaultButton 精扩 10 处/formValidationA11y 扩 3 页并自修两 helper bug/TaskFormPage 三态守卫/任务进度对照。
- R110 Wave 96 统一任务状态键（12 态 fail-closed + 终态停轮询，接 TaskListPage）· 进度展示纯函数模型（展示不写回、未完成 <100、失败保留 stored）· 卡住看门狗可控时钟模型（审批豁免、旧执行拒收）· R109 全量回归。
- R111 Wave 97 统一状态映射接 ExecutionsTab（Agent 域不强合）· 目标进度接真实 UI（EmployeeGoalsPage 展示不写回，active <100）· 卡住看门狗接真实定时器与等待审批/真卡住诊断（自修 prevRef 首拍漏判）· R110 全量回归。
- **R112 Wave 98**：Z1 终态快照 4 秒保留模型（`lib/terminal-snapshot.ts`）+ `AgentStepProgress` + `SessionDetailDrawer.tsx:428` 生产接线（3999ms 仍在/4000ms 消失，三 mutation 反证）；Z2 `lib/bulk-resume-progress.ts` operationId 作用域与幂等补写模型（14 例、两 mutation）；Z3 只读笔记 `r112-cancel-retry-semantics.md`（17 范式/10 候选，真名 0）；Z4 级别 4 五口径全 0/0、真栈 7 passed 39.9s。
- R112 lead R6：web tsc 0；vitest 3 files/30 passed；lint:i18n 0（9576↔12042）；size-caps 非豁免 0；**官方 `npm --prefix apps/admin-web run build` EXIT 0**；check-docs 10/10；ref-leak-check 0；工作树干净。
- PLAN-CLAIMS 压缩迁出 Wave 97 原文逐字归档并加 Wave 98 后 184247B；AGENT_HANDOFF 新增 Wave 98 段后 128426B / 340 行。
## 未结项（如实）
- **真栈 e2e**：先 `npm run build`（旧 dist 造成 404/42P01，现由 `check-real-e2e-preflight.mjs` 拦截 3133 输入/403 迁移）；Playwright 从 `apps/admin-web` cwd 跑；隔离库 `UX_E2E_DB_NAME` + `node pg` 建/删、`UX_E2E_PASSWORD` 取 admin-api/.env 的 INITIAL_ADMIN_PASSWORD；`opensource/tools/refsearch.py` 已补 `os.chdir(d)`；ui-audit 基线默认口径 216/0/0。
- Z1 级别 2 未跑真浏览器/ui-audit/真栈；Z2 按任务书未接生产 UI；Z3 级别 1 静态；Z4 真机/真 Electron/20+ real-stack/CI 未做；余 16 处 Modal.confirm + 102 处 Popconfirm；size-caps 941 条 ALLOW 存量；审计检查点与 `recovery-navigation.ts` 未接生产。
## 下轮第一步（Round 113 · 待 lead 立项 A1–A4）
| 片 | 目标 |
|---|---|
| A1 | 结构化 `cancelled_by`/`reason` 证据链（执行器→账本→UI）纯函数模型 + 单测，先不破裂后端契约 |
| A2 | 会话级「有进展续跑不耗尽预算」重试预算模型（分离 attemptsDispatched/attemptsCounted）+ 单测 |
| A3 | 周期取消检查点与用户拒绝固定归因语（「不要自动重试」）纯函数模型 + 单测 |
| A4 | R112 五口径 ui-audit（216/108/482/216）+ 真栈 Playwright 7 passed 回归，有真缺陷则修或 hand_back |
## 方法学
- 测试标题一律英文；PLAN-CLAIMS 加行前量余量并逐字归档压缩行；证伪式验证（还原 HEAD / mutation）拿红证据；jsdom mock 必须与真实 axios 拦截器形态一致、关键契约升到级别 4；**F-41：HTTP 500 不重试**；R100-N4 顶层 reject 形态不得回退；确认类 helper 一律 `Promise<boolean>` 单次 settle、禁 `window.confirm`、opt-in `noDefaultButton`；`first-restore` 不弹恢复告警但保持 `unvalidated`；**触碰 `WorkbenchShell` 必须跑 `vitest run workbench` 宽口径**；真栈后 DROP 隔离库并清 3107/5179。
