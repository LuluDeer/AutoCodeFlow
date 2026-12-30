# AUTONOMY-STATE — 状态卡（2026-12-30 · R94 / Wave 80 收口 · 交接版 · ≤50 行）

**基线**：a2543f353（develop）· 代码工作树干净 · 未 push · R79–R94 累计约 80 个提交（自 df5772ebd 起）。

## Round 79–93（已提交，摘要）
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

## Round 94（Wave 80，已提交）
| 片 | 改了什么 | 证据 |
|---|---|---|
| H1 | dev-mock 与 approval-scope.selftest 同步精确参数指纹；旧 tool 名规则读即丢弃；4 个 selftest 补依赖注入 | 红 RED_EXIT=1→绿 0；desktop 4 项 tsc/test 全 0 |
| H2 | 新 check-real-e2e-preflight.mjs（3132 构建输入 mtime ≤ dist、403 源↔dist 迁移）+ playwright.ux-real.config.ts 接前置 | 红旧 dist/缺迁移 1→绿 0；lead 实跑 exit 0 |
| H3 | UserManagementPage 禁用确认接 preferenceKey='users.disable'；删除重复 PermissionGrantCard.tsx | 新测 3 例红 2 failed→绿 3；vitest 4 files/31 + 1/29；全仓引用 0 |
| H4 | 工具风险三档事实核查：已有四级风险+安全不变量，按「已有等价不重造」0 改动 | evaluator.util.ts:699/480/937 等源码锚点 |
## 验收（lead 自跑）
- desktop main tsc / renderer typecheck / test:main / test:renderer 全 0；web tsc 0；vitest 4 files/31 + user-management-page 1/29；lint:i18n 0（9555 键）；size-caps 非豁免 0；preflight 0；leak-check 0；工作树干净。
- 提交：431e9697f（H1）· 2428a3942（H2）· a2543f353（H3）；H4 无代码。PLAN-CLAIMS 压缩 185/204 行（原文逐字归档）后 183482B。
## 未结项（如实）
- **真栈 e2e 前置必须先 `npm run build`**：旧 `apps/admin-api/dist` 造成 404/42P01 假失败；现由 check-real-e2e-preflight.mjs 在启动前拦截。
- H4 无新增测试；H3 仅接 1 个 confirmDanger 调用点；R94 未跑真浏览器/ui-audit/真栈 e2e；H2 可选 env 分支未实测；H1 未起真 Electron；~690 处 Modal.confirm 未迁；EmployeeGrantsPanel 未迁（测试假语义冲突）；size-caps 941 条 ALLOW 存量；其余 20+ real-stack playwright 配置未跑。
## 下轮第一步（Round 95 · 已派发）
1. I1 OpenAPI / api-types / 英文映射 / api-reference 附录 / 响应 schema 基线刷新（R79–R94 DTO 变更）。
2. I2 ui-audit 四口径几何回归（默认 204 / narrow 104 / extended 458 / SCROLL_SWEEP 204）。
3. I3 高危 Modal.confirm → confirmDanger 有界迁移（不削弱既有测试语义）。
4. I4 参考库对照（只读）：多窗格布局树 / 工作区状态持久化 / 启动恢复。

## 方法学
- 569 中文测试标题会被 i18n-scan 判「新增硬编码中文」——测试标题一律英文。
- 570 抽组件到新文件会搬走源码文本守卫与 i18n 基线 key；要么更新守卫/基线引用，要么把含基线串的函数留在原文件。
- 571 新 i18n key 缺一端会让 lint:i18n 报 `[zh+en 都缺]`，并行片互测先核对是不是自己的。
- 572 动态翻译键 t(variable) 会被 i18n-key-check 报「动态键未登记」——改静态 t('...') 映射即可，不要动基线。
- 573 PLAN-CLAIMS 180KB 预算下每次加行前先量余量；压缩历史行必须把原文逐字归档到 archive。
- 574 证伪式验证（还原到 HEAD 跑红 / mutation 后还原）是多数子代理拿红证据的实际手法；「已实现未接线」的测试必须在实现前就红。
- 575 既有测试若用「同一次 confirm 先 onCancel 再 onOk」的假语义，迁移到单次 settle 的真实 helper 前先回退该文件、别改测试语义。
- 576 真栈 e2e 前先重建 `apps/admin-api/dist` 并跑新迁移：dist 陈旧会造成 404（缺新模块）或 42P01（旧 migration-lock-cli）假失败。
- 577 权限规则从宽匹配收紧到精确指纹时，旧宽规则必须「读取即丢弃」，不得补默认指纹静默放大权限。
