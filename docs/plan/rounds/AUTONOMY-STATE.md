# AUTONOMY-STATE — 状态卡（2026-12-30 · R114 / Wave 100 收口 · 交接版 · ≤50 行）

**基线**：4584cbc7c（develop）· 代码工作树干净 · 未 push · R79–R114 累计 168 个提交（自 df5772ebd 起）。

## Round 79–112（已提交，摘要）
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
- R109 Wave 95 noDefaultButton 精扩 10 处/formValidationA11y 扩 3 页/TaskFormPage 三态守卫/任务进度对照 · R110 Wave 96 统一任务状态键/进度展示模型/卡住看门狗可控时钟模型/R109 全量回归。
- R111 Wave 97 统一状态映射接 ExecutionsTab（Agent 域不强合）/目标进度接真实 UI（0 写回）/看门狗接真实定时器与等待审批·真卡住诊断/R110 全量回归。
- R112 Wave 98 终态快照 4 秒保留 + `SessionDetailDrawer.tsx:428` 生产接线/批量恢复进度模型/取消重试语义对照/R111 全量回归。
- R113 Wave 99 retry-budget（dispatched/counted 分离+有进展重置）/half-cancel-state（cancelRequested 单调闸门+三档引导）/userDenialFeedback（`[USER_DENIAL]` + 不要自动重试）/R112 全量回归。
- **R114 Wave 100**：B1 `useAgentSessionLiveSession.ts` SSE 自管重连接 `retry-budget`（opt-in 默认 6 次，退避曲线不变，F-41/顶层 reject 不回归，7 files/132）；B2 `halfCancelApprovalFeedback.ts` 经 `AgentSessionsPage.confirmGrant` 接 `half-cancel-state`（approvalKey 作 operationId、15s 详情轮询三档证据回读、绝不复活、0 次自动重试，5 files/40）；**B3 `status: hand_back`**（级别 1 静态核查，0 改动）：不存在贯穿执行器→账本/中台→UI 的结构化 `cancelled_by`/`cancelReason` 链，补齐需**新迁移 `1790000000465`** + `execution-terminal.ts:235` 收口 + 官方脚本刷新 DTO → R115-C1/C2；B4 级别 4 五口径 216/108/482/216 全 0/0、真栈 7 passed 37.7s。
- R114 lead R6：web tsc 0；vitest 4 files/18；lint:i18n 0（9583↔12049）；size-caps 非豁免 0；**官方 `npm --prefix apps/admin-web run build` EXIT 0**；check-docs 10/10；ref-leak-check 0；工作树干净。提交 `12edfec59`（B1）、`4584cbc7c`（B2）。
- PLAN-CLAIMS 压缩迁出第 484 行与第 238 行原文逐字归档并加 Wave 100 后 184312B；AGENT_HANDOFF 新增 Wave 100 段后 141990B / 386 行。

## 本轮目标 R115 / Wave 101（lead 立，见 artifacts/autonomy/R115/brief.md）
| 片 | 顺序 | 目标 |
|---|---|---|
| C1 | 第一批（核心契约） | 迁移 `1790000000465` 为 `TaskExecution`/`AgentSession` 补 `cancelled_by`/`cancel_reason`/`cancel_reason_detail`；`execution-terminal.ts:235 transitionToTerminal` 与 kill/cancel 写面统一收口；补 DTO 并按官方脚本刷新 openapi/api-types/response-schema 基线。**不做 UI** |
| C2 | 第二批（**依赖 C1 落定**） | 前端消费 C1 结构化取消归因，在 `TaskDetailPage`/`AgentSessionsPage` 展示「谁取消 + 原因」，保留 `[USER_DENIAL]` 与不自动重试语义 |
| C3 | 第一批（正交） | 周期取消检查点与协同级联取消纯函数模型（R11 `PeriodicCancellationChecker` + `TaskCancelEvent`）+ 单测，不接生产 |
| C4 | 第一批（正交） | R114 全量验收：五口径 ui-audit（216/108/482/216）+ 真栈 Playwright 7 passed 回归 |

## 未结项（如实）
- 真栈 e2e：先 `npm run build`（旧 dist 造成 404/42P01，现由 `check-real-e2e-preflight.mjs` 拦截 3133 输入/403 迁移）；Playwright 从 `apps/admin-web` cwd 跑；隔离库 `UX_E2E_DB_NAME` + `node pg` 建/删库、`UX_E2E_PASSWORD` 取 `apps/admin-api/.env` 的 `INITIAL_ADMIN_PASSWORD`。
- 余 16 处 `Modal.confirm` + 102 处 `Popconfirm`；size-caps 941 条 ALLOW 存量；审计检查点与 `recovery-navigation.ts` 未接生产；批量恢复模型未接运行路径；真机点击/真 Electron/CI 复现未做。

## 方法学
- 测试标题一律英文；PLAN-CLAIMS 加行前量余量并逐字归档压缩行；证伪式验证（还原 HEAD / mutation）拿红证据；jsdom mock 必须与真实 axios 拦截器形态一致、关键契约升到级别 4；**F-41：HTTP 500 不重试**；R100-N4 顶层 reject 形态不得回退；确认类 helper 一律 `Promise<boolean>` 单次 settle、禁 `window.confirm`、opt-in `noDefaultButton`；`first-restore` 不弹恢复告警但保持 `unvalidated`；**触碰 `WorkbenchShell` 必须跑 `vitest run workbench` 宽口径**；真栈后 DROP 隔离库并清 3107/5179。
