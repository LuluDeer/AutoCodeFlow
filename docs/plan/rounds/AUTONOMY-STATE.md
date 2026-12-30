# AUTONOMY-STATE — 状态卡（2026-12-30 · R98 / Wave 84 收口 · 交接版 · ≤50 行）

**基线**：497228e73（develop）· 代码工作树干净 · 未 push · R79–R98 累计约 103 个提交（自 df5772ebd 起）。

## Round 79–97（已提交，摘要）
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
- R94 Wave 80：dev-mock+selftest 同步精确指纹 · 真栈 e2e 前置 preflight（3132 输入/403 迁移）· 禁用用户确认接「不再询问」+删 PermissionGrantCard · 工具风险三档核查（已有四级，0 改动）。
- R95 Wave 81：OpenAPI 契约基线零 diff、查出 LoadInboxOptions 漂移 · ui-audit 五口径全 0/0 · confirmDanger 11 处（49→38）· 工作区布局/持久化参考库对照。
- R96 Wave 82：LoadInboxOptions 内联守卫回绿 · 纯函数 pane 树模型 · 5 处测试语义阻塞解开+confirmDanger（38→35）· 真栈扩面 3 passed（禁用用户不再询问真实落库+reload 免弹窗）。
- R97 Wave 83：pane 恢复全量守卫接运行路径（WorkbenchPage +1 行透传）· recovery-navigation ≥2 信号分流/staging 备份/fail-closed 清单 · 再迁 9 处确认（32→23）· 审计与冲突反馈参考库对照。

## Round 98（Wave 84，已提交 3 批：823d49cac / 483ce2a7c / 497228e73）
| 片 | 改了什么 | 证据 |
|---|---|---|
| L1 | 新 diffDisplayBudget.ts + DiffFieldsTable.tsx 接入：4000 行/2MB UTF-8 双预算 + 单行 400 码点（280 头/120 尾）首尾截断 + CRLF 归一，Unicode 码点切片 | 两条 mutation 反证（3 failed/5、2 failed/5）→ 还原 3 files/12 passed；扩面 4 files/20 passed |
| L2 | RollbackModal 409 漂移冲突：核实后端 409 不含当前差异，只展示已知条目事实 + role="alert" + 显式「重载最新」，不臆造/不绕过 409 | 红 3 failed/1 → 还原 4 passed；回归 3 files/16 passed |
| L3 | 核实已有哈希链/脱敏 diff/10000 行有痕截断/advisory lock 不重造；仅补 audit-checkpoint.util.ts 深冻结检查点 + staging 校验 + prepare/existing/persist(check) 三态 | mutation 2 failed/9 → 还原 11 passed；jest audit 34/406 passed |
| L4 | R96–R97 五口径 ui-audit + 真栈 Playwright 回归（0 源码改动） | 五口径全 0/0、diff 0；真栈 3 passed 20.3s、隔离库已 DROP |
## 验收（lead 自跑）
- web/api tsc 0；vitest 4 files/20 passed；jest audit-checkpoint 11 passed；lint:i18n 0；size-caps 非豁免 0；check-docs 10/10；ref-leak-check 0；工作树干净；PLAN-CLAIMS 压缩 462/466 行（原文逐字归档）后 183798B，AGENT_HANDOFF 新增 Wave 84 段 121623B。
## 未结项（如实）
- **真栈 e2e**：必须先 `npm run build`（旧 dist 造成 404/42P01，现由 `check-real-e2e-preflight.mjs` 拦截 3133 输入/403 迁移）；Playwright 必须从 `apps/admin-web` cwd 跑，隔离库用 `UX_E2E_DB_NAME` + `node pg` 建/删、`UX_E2E_PASSWORD` 取 admin-api/.env 的 INITIAL_ADMIN_PASSWORD。
- **外部工具已修**：`opensource/tools/refsearch.py` 的 `cmd_code` 补 `os.chdir(d)`，Wave 83 的 workdir 绕法已不需要。L2 409 响应不含当前差异摘要（→R99-M3）；L3 纯模型未接生产写路径；余 23 处 Modal.confirm + 154 处 Popconfirm；真机点击/真 Electron/CI 复现未做；size-caps 941 条 ALLOW 存量。
## 下轮第一步（Round 99 · 待派发）
| 片 | 目标 |
|---|---|
| M1 | pane 树接多窗格 UI + 恢复态 UI 提示条（K1/K2 模型接线，保持 fail-closed 与 data-* 可观测） |
| M2 | 154 处 Popconfirm 危险操作有界收敛（先核实统一 helper 与测试语义，不削弱断言） |
| M3 | 后端 409 漂移响应补当前版本/差异摘要（change-ledger.service.ts:217 AppError params）+ RollbackModal 消费，闭环 L2 冲突反馈 |
| M4 | 参考库对照（只读）：审批队列语义与多级审批 UI（R91 notes 候选 + 现有 agent/approval 面核查）→ 下轮切片候选 |
## 方法学
- 测试标题一律英文（中文标题会被 i18n-scan 判新增硬编码中文）；新 i18n key 缺一端会报 `[zh+en 都缺]`。
- 570 抽组件到新文件会搬走源码文本守卫与 i18n 基线 key；要么更新引用，要么把含基线串的函数留在原文件。
- 573/576 PLAN-CLAIMS 180KB 预算下加行前先量余量，压缩历史行必须把原文逐字归档；真栈 e2e 前重建 `apps/admin-api/dist`，隔离库跑完 DROP 并清理 3107/5179。
- 574/575 证伪式验证（还原到 HEAD 跑红 / mutation 后还原）是拿红证据的实际手法，「已实现未接线」的测试须在实现前就红；既有测试若用「同一次 confirm 先 onCancel 再 onOk」的假语义，迁移前拆成两个独立实例，必须保留/加强行为断言。
