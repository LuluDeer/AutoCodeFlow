# AUTONOMY-STATE — 状态卡（2026-12-30 · R99 / Wave 85 收口 · 交接版 · ≤50 行）

**基线**：38ec54c91（develop）· 代码工作树干净 · 未 push · R79–R99 累计约 106 个提交（自 df5772ebd 起）。

## Round 79–98（已提交，摘要）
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
- R91 Wave 77：ui-audit 三口径全绿（baseline 重签 204/0/0）· 通知保留期接运行路径 · 审批交互参考库对照 · Playwright 离线套件 10 passed。
- R92 Wave 78：confirmDanger 统一入口 · 行内审批键盘+禁答单锁+m:ss 倒计时 · summarizeApprovalScope+精确指纹 spec · 撤销 toast 8s+找回入口。
- R93 Wave 79：桌面 approvalRules 精确指纹+旧宽规则读即丢弃 · RollbackModal 目标版本+单飞锁 · GrantScope+reach+不再询问偏好 · 真后端 Playwright 1 passed 10.8s（级别 4）。
- R94 Wave 80：dev-mock+selftest 同步精确指纹 · 真栈 e2e 前置 preflight · 禁用用户确认接「不再询问」+删 PermissionGrantCard · 工具风险三档核查（已有四级，0 改动）。
- R95 Wave 81：OpenAPI 契约基线零 diff、查出 LoadInboxOptions 漂移 · ui-audit 五口径全 0/0 · confirmDanger 11 处（49→38）· 工作区布局/持久化参考库对照。
- R96 Wave 82：LoadInboxOptions 内联守卫回绿 · 纯函数 pane 树模型 · 5 处测试语义阻塞解开+confirmDanger（38→35）· 真栈扩面 3 passed（禁用用户不再询问真实落库+reload 免弹窗）。
- R97 Wave 83：pane 恢复全量守卫接运行路径（WorkbenchPage +1 行透传）· recovery-navigation ≥2 信号分流/staging 备份/fail-closed 清单 · 再迁 9 处确认（32→23）· 审计与冲突反馈参考库对照。
- R98 Wave 84：diffDisplayBudget 4000 行/2MB 双预算+码点首尾截断 · RollbackModal 409 冲突 role=alert+重载最新 · audit-checkpoint 纯模型（已有等价不重造）· 五口径 ui-audit + 真栈 Playwright 3 passed 回归。

## Round 99（Wave 85，已提交 3 批：1087dea5f / 32da6d037 / 38ec54c91）
| 片 | 改了什么 | 证据 |
|---|---|---|
| M1 | WorkbenchShell 在 unvalidated 时渲染非阻塞 Alert（role=alert/data-testid/data-reason），「确认当前布局」走 confirmPaneTreeSessions 且未知 sessionRef flagged，「忽略」不清除 fail-closed；workbenchPrefs +11 key×2 | 红 4 failed/1 → 还原 5 passed；workbench 42 files/342 passed；定向 ui-audit 6 cases/0 err/0 warn |
| M2 | 新 PaneTreeView.tsx + pane-tree-view-model.ts：递归 split/唯一焦点/clamp [0.25,0.75]+最小尺寸/拖拽键盘/非法 snapshot fail-closed；不替换三栏 | 两条 mutation 各 2 failed/5 → 还原 2 files/19 passed |
| M3 | change-ledger.service.ts:216 409 附安全元数据 params（无正文/diff/reason）+ RollbackModal 当前 vs 目标版本 role=alert 摘要与「重载最新」，保留 409 保护/单飞锁 | 双端红→绿；jest change-ledger 3 suites/56 passed；vitest 4 files/20 passed |
| M4 | 只读笔记 r99-async-state-patterns.md（14 范式/8 候选，真名 0）；核实已有连接三态/预取/通知中心/ErrorState 不重造 | 级别 1 静态对照；主仓零改动 |
## 验收（lead 自跑）
- web/api tsc 0；vitest 4 files/24 passed；jest change-ledger 3 suites/56 passed；lint:i18n 0（9570 键↔12036）；check:error-i18n-drift 0（958 码）；check-openapi-response-schema 0；size-caps 非豁免 0；check-docs 10/10；ref-leak-check 0；工作树干净。
- PLAN-CLAIMS 压缩 202/136 行（1485/1490B 原文逐字归档）后 184015B，AGENT_HANDOFF 新增 Wave 85 段 127248B / 327 行。
## 未结项（如实）
- **真栈 e2e**：必须先 `npm run build`（旧 dist 造成 404/42P01，现由 `check-real-e2e-preflight.mjs` 拦截 3133 输入/403 迁移）；Playwright 必须从 `apps/admin-web` cwd 跑，隔离库用 `UX_E2E_DB_NAME` + `node pg` 建/删、`UX_E2E_PASSWORD` 取 admin-api/.env 的 INITIAL_ADMIN_PASSWORD；外部工具 `opensource/tools/refsearch.py` 已补 `os.chdir(d)` 修复。
- M1 默认 ui-audit 夹具未注入损坏 pane tree（→N1）；M2 未接三栏；M3 级别 2 未跑真 PG/HTTP e2e、真浏览器/ui-audit（→N4）；余 23 处 Modal.confirm + 154 处 Popconfirm；真机点击/真 Electron/CI 复现未做；size-caps 941 条 ALLOW 存量。
## 下轮第一步（Round 100 · 待派发）
| 片 | 目标 |
|---|---|
| N1 | ui-audit 夹具注入损坏 pane tree，让 M1 恢复态 Alert 在五口径几何探针中实际渲染并验收占位 |
| N2 | 按 R6 resolveTransientRetryDelayMs 落瞬态重试延迟纯函数（Retry-After+指数抖动+限流上限+总时长预算）+ 正/负样本单测 |
| N3 | 按 R15 browser-load-failure-auto-retry / R1 OfflineAlerts 落稳定 failureKey 与离线/恢复成对通知模型（不削弱连接三态） |
| N4 | M3 409 漂移 params 升到真 PG/HTTP e2e（级别 3/4）+ 真浏览器 RollbackModal 冲突摘要回归 |
## 方法学
- 测试标题一律英文；570 抽组件会搬走源码文本守卫与 i18n 基线 key；PLAN-CLAIMS 加行前量余量并逐字归档压缩行；真栈 e2e 后 DROP 隔离库并清 3107/5179；证伪式验证（还原 HEAD / mutation）拿红证据，不削弱既有断言。
