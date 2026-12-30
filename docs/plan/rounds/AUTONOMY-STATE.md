# AUTONOMY-STATE — 状态卡（2026-12-30 · R96 / Wave 82 收口 · 交接版 · ≤50 行）

**基线**：7eb36c02c（develop）· 代码工作树干净 · 未 push · R79–R96 累计约 89 个提交（自 df5772ebd 起）。

## Round 79–95（已提交，摘要）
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

## Round 96（Wave 82，已提交 4 批：1b6725065 / a19a255ba / a81d8534d / 7eb36c02c）
| 片 | 改了什么 | 证据 |
|---|---|---|
| J1 | 查明 drift 是未配对手写类型增长，内联 loadInbox 前端专属 isAdmin 选项，守卫回绿未动基线 | check:web-type-field-drift EXIT=0（配对 266/未配对 246/冻结 20）；inbox 17 files/225 passed |
| J2 | 新 pane-layout-tree.ts + 12 例纯函数单测（clamp/份额归一/最小尺寸/MAX_PANES=4/唯一焦点/version=2 全量完整性守卫），未接 UI | 两条 mutation 反证；workbench 31 files/282 passed |
| J3 | 解开 5 处 confirmDanger 测试假语义阻塞（同实例 onCancel→onOk 拆两实例，断言保留/加强）；Modal.confirm 38→35、调用点 14→19 | 红 1 failed/9→绿 8 files/55 passed；新测 r96-j3 3 例 |
| J4 | 真栈 Playwright 扩面 ux-real-backend.spec.ts +2 test（禁用用户不再询问真实落库+reload 免弹窗、搜索快捷筛选/命令面板 >） | preflight OK → 3 passed 20.4s、api=142 pageErrors=0（级别 4）；隔离库已 DROP |
## 验收（lead 自跑）
- web tsc 0；check:web-type-field-drift EXIT=0；vitest 20 files/243 passed；lint:i18n 0；size-caps 非豁免 0；check:e2e-wiring 16 份；check-docs 10/10；ref-leak-check 0；工作树干净。
- PLAN-CLAIMS 压缩 201 行（原文逐字归档）后 184263B；AGENT_HANDOFF 112404B + Wave 82 段。
## 未结项（如实）
- **真栈 e2e 前置必须先 `npm run build`**：旧 `apps/admin-api/dist` 造成 404/42P01 假失败；现由 `check-real-e2e-preflight.mjs` 启动前拦截。
- J2 未接 UI/真 Electron，restoredUnvalidated 仅模型级语义（→K1/K2）；余 35 处 Modal.confirm + 154 处 Popconfirm（→K3）；真机点击/CI 复现未做；size-caps 941 条 ALLOW 存量。
## 下轮第一步（Round 97 · 已派发）
1. K1 把 pane-layout-tree 全量完整性守卫与未验证恢复态接到工作区布局持久化/恢复路径，整体回退不局部修补，不改三栏 DOM。
2. K2 刷新/冷启动分流 + 备份 staging 校验后替换 + fail-closed 恢复清单的纯函数模型与单测（不接 UI）。
3. K3 剩余 35 处 Modal.confirm 中再迁 ≥8 处高危破坏性操作（保持/加强断言，冲突跳过上报）。
4. K4 参考库对照（只读）：审计追踪与变更差异展示 / 幂等与并发冲突的用户反馈 → notes/r97-audit-conflict-patterns.md。
## 方法学
- 569/571 中文测试标题会被 i18n-scan 判「新增硬编码中文」——测试标题一律英文；新 i18n key 缺一端会让 lint:i18n 报 `[zh+en 都缺]`，并行片互测先核对是不是自己的。
- 570 抽组件到新文件会搬走源码文本守卫与 i18n 基线 key；要么更新守卫/基线引用，要么把含基线串的函数留在原文件。
- 573 PLAN-CLAIMS 180KB 预算下每次加行前先量余量；压缩历史行必须把原文逐字归档到 archive。
- 574 证伪式验证（还原到 HEAD 跑红 / mutation 后还原）是多数子代理拿红证据的实际手法；「已实现未接线」的测试必须在实现前就红。
- 575 既有测试若用「同一次 confirm 先 onCancel 再 onOk」的假语义，迁移到单次 settle 的真实 helper 前可拆成两个独立实例，但必须保留/加强行为断言。
- 576 真栈 e2e 前先重建 `apps/admin-api/dist` 并跑新迁移：dist 陈旧会造成 404（缺新模块）或 42P01（旧 migration-lock-cli）假失败。
- 577 权限规则从宽匹配收紧到精确指纹时，旧宽规则必须「读取即丢弃」，不得补默认指纹静默放大权限。
- 578 并行子代理的 ui-audit 构建可能早于另一片的源码落盘；lead 收口时若存在时序交叉，重建 dist 补跑默认口径与 diff 关缺口。
