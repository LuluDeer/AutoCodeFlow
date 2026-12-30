*基线**：a24406fd2（develop）· 代码工作树干净 · 未 push · R79–R119 累计 183 个提交（自 df5772ebd 起）。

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
- R111 Wave 97 状态映射接 ExecutionsTab（Agent 域不强合）/目标进度接真实 UI/看门狗接真实定时器与等待审批·真卡住诊断/R110 全量回归。
- R112 Wave 98 终态快照 4 秒保留 + `SessionDetailDrawer.tsx:428` 生产接线/批量恢复进度模型/取消重试语义对照/R111 全量回归。
- R113 Wave 99 retry-budget/half-cancel-state/userDenialFeedback（`[USER_DENIAL]` + 不要自动重试）/R112 全量回归。
- **R114 Wave 100**：B1 SSE 重连接 retry-budget（退避曲线不变/F-41 保住）；B2 审批取消接半取消态闸门与 15s 证据回读；**B3 `hand_back`** 核实中台无结构化取消归因链，需迁移 `1790000000465` → R115；B4 级别 4 全绿。
- **R115 Wave 101**：C1 迁移 `1790000000465`（404 条，下一可用 `1790000000466`）补 `cancelled_by`/`cancel_reason`/`cancel_reason_detail` + 写面收口 + 官方刷新契约；C2 前端消费「谁取消+原因+详情」fail-closed；C3 级联检查点纯模型；C4 级别 4 全绿 + **preflight 拦截旧 dist 实证**。
- **R116 Wave 102**：D1 真 PG 迁移与落库 e2e（级别 3，1 suite/4 passed）；D2 真栈取消归因 UI（级别 4，8 passed 42.4s，本地 runner 注入 `THROTTLE_LIMIT=120`）；D3 `cancellation-checkpoint` 接 `useAgentSessionDetail` 15s 轮询；D4 Popconfirm **102→87**（15 处/14 源码）+ lead 修 R88-B1 遗留两条过期源码守卫。
- **R117 Wave 103**：E1 真栈补 `cancelReasonDetail` 非空与周期检查点不臆造（**9 passed 49.2s**，级别 4，非空 detail 为隔离库夹具构造）；E2 `confirmDanger` opt-in 透传（单次 settle 不变）迁 8 处，**Modal.confirm 15→7**；E3 五口径 216/108/482/216 全 0/0 + 真栈 9 passed；E4 只读对照 `r117-i18n-quality-patterns.md`（16 范式/8 候选）。
- **R118 Wave 104**：F1 `utils/numberFormat.ts`（Intl.NumberFormat + currentLocale() 单一来源、fail-closed→—）接 TemplateStatsDrawer；F2 `scripts/check-i18n-placeholders.mjs`（12057 键 0 mismatch、8/8 selftest + 两 mutation）；F3 伪本地化 40% 膨胀夹具与 `--pseudo` 模式（25/25 探针规则未改，基线重签 **222/0/0**，extended 494/0/0 用 `--concurrency 2`）；F4 级别 4 五口径全 0/0 + 真栈 9 passed 并修弹层量测竞态。
- **R119 Wave 105**：G1 BCP-47 `normalizeLocale`/`intlLocaleFor` + `applyDocumentLocale` 同步 `lang`+`dir`（34 例单测，保留 `fallbackLng:'zh'`）；**lead 同批修 HEAD 既有 i18n 路由分包守卫缺口**（8 条 `appearancePreview.*` 从 settings 移至 rest 消除首帧 raw key、router gate 补 `taskDetail`/`execDetail`，`i18n-route-units` 24/24）；G2 占位符门禁接入 `lint:i18n` 一行（mutation 红→绿）；G3 `bulk-resume-progress` 接 `useSessionBatch` 与 `SessionBatchBar`（accepted/skipped 摘要+逐项进度）；G4 级别 4 五口径 222/110/494/222 全 0/0 + 真栈 9 passed 47.3s；**全量伪本地化压力测试暴露 CSS 韧性缺口 → R120-H1**，`agent-sessions-batch-r34` HEAD 既有 2 例失败 → R120-H2。三批提交 `fd5e33ef4`、`52c2b13fd`、`a24406fd2`；lead R6：vitest 3 files/60、lint:i18n 0、size-caps 0、check-migrations 404、check-docs 10/10、官方 build 0。
- PLAN-CLAIMS 压缩 Wave 81/76/80 三行逐字归档后 184290B；AGENT_HANDOFF 129210B / 383 行。
## 本轮目标 R120 / Wave 106（lead 立，见 artifacts/autonomy/R120/brief.md）
| 片 | 目标 |
|---|---|
| H1 | 全量 `--pseudo` 40% 伪本地化 CSS 韧性加固：`incident-war-room 390x844` 3 个 line-collision err（`.acf-war-room-card-summary` 文本盒高度 1.4px）、card-head flex-squeeze/text-bleed、`executors` 各 15 个 text-bleed warn、settings 390 unexpected-wrap；不改 25 类探针规则与阈值，目标全量伪本地化 0 err/0 warn |
| H2 | 修 `agent-sessions-batch-r34.test.tsx` HEAD 既有 2 例 antd 静态 Modal holder / 弹层竞态失败（不削弱断言、不绕过弹窗流程） |
| H3 | 余 7 处 `Modal.confirm`（onOk rethrow 契约）与 87 处 `Popconfirm` 逐处评估与有界收敛（确不可迁的列明原因） |
| H4 | R119 全量验收：五口径 ui-audit（222/110/494/222 + `--pseudo` 定向/全量）+ 真栈 Playwright 9 passed 回归 |

## 未结项（如实）
- 真栈 e2e：先 `cd apps/admin-api && npm run build`（旧 dist 造成 404/42P01，现由 `check-real-e2e-preflight.mjs` 拦截 3136 输入/404 迁移）；Playwright 从 `apps/admin-web` cwd 跑；隔离库 `UX_E2E_DB_NAME` + `node pg` 建/删库、`UX_E2E_PASSWORD` 取 `apps/admin-api/.env` 的 `INITIAL_ADMIN_PASSWORD`；8+ 条串联在默认 `THROTTLE_LIMIT=60` 下末条偶发 429（本地 runner 注入 120）。
- 全量伪本地化 CSS 韧性缺口→H1；`agent-sessions-batch-r34.test.tsx` HEAD 既有失败→H2；余 7 处 `Modal.confirm` + 87 处 `Popconfirm`；`employee-grants-panel.test.tsx` 历史测试语义债务；size-caps 941 条 ALLOW 存量；审计检查点与 `recovery-navigation.ts` 未接生产、monitor 节点因无真实 id 未接；G2 CI workflow 未单独改；真机点击/真 Electron/CI 复现未做。

## 方法学
- 测试标题一律英文；PLAN-CLAIMS 加行前量余量并逐字归档压缩行；证伪式验证（还原 HEAD / mutation）拿红证据；jsdom mock 必须与真实 axios 拦截器形态一致、关键契约升到级别 4；**F-41：HTTP 500 不重试**；R100-N4 顶层 reject 形态不得回退；确认类 helper 一律 `Promise<boolean>` 单次 settle、禁 `window.confirm`、opt-in `noDefaultButton`；`first-restore` 不弹恢复告警但保持 `unvalidated`；**触碰 `WorkbenchShell` 必须跑 `vitest run workbench` 宽口径**；25/25 ui-audit 探针规则与阈值不得放宽；`fallbackLng:'zh'` 与 32 路由双语单元契约；真栈后 DROP 隔离库并清 3107/5179。
