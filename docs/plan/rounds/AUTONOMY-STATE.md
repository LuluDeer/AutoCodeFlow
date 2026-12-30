# AUTONOMY-STATE — 状态卡（2026-12-30 · R95 / Wave 81 收口 · 交接版 · ≤50 行）

**基线**：761350e05（develop）· 代码工作树干净 · 未 push · R79–R95 累计约 85 个提交（自 df5772ebd 起）。

## Round 79–94（已提交，摘要）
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

## Round 95（Wave 81，已提交 761350e05；I1/I2/I4 零主仓改动）
| 片 | 改了什么 | 证据 |
|---|---|---|
| I1 | 四条官方脚本核对 OpenAPI/api-types/附录/响应 schema：与 HEAD 字节一致（R85-W3 已覆盖 R86–R94），不制造 churn | 1285 paths / 2511 schemas / 1420 coveredKeys / 6522 x-i18n-en；相关守卫全绿 |
| I2 | ui-audit 五口径几何回归（无缺陷、基线未重签） | selftest 25/25；204/0/0、narrow 104/0/0、extended 458/0/0、scroll 204/0/0，diff 0 上升；lead 重建 dist 补跑 I3 后仍 204/0/0 |
| I3 | 11 处高危确认迁至 confirmDanger（Modal.confirm 49→38、调用点 3→14）；5 处测试假语义阻塞按纪律跳过 | 红 1 failed/2 passed→绿 3 passed；r95-i3 新测 + 相邻回归 33 files/259 passed |
| I4 | 只读参考库对照 opensource/notes/r95-workspace-layout-recovery.md（86 行/16 范式/8 候选） | 真名自检 0；主仓 0 改动；级别 1 静态 |
## 验收（lead 自跑）
- web tsc 0；vitest r95-i3-confirm-migration + employee-list-page 1 file/3 passed；lint:i18n 0；size-caps 非豁免 0；ref-leak-check 0；重建 dist 后 ui-audit 204/0/0 diff 0 上升；工作树干净。
- 提交仅 761350e05（I3）；I1/I2/I4 无主仓改动。PLAN-CLAIMS 压缩 207 行（原文逐字归档）后 183698B；AGENT_HANDOFF 旋转 44 段后 107018B + Wave 81 段。
## 未结项（如实）
- **真栈 e2e 前置必须先 `npm run build`**：旧 `apps/admin-api/dist` 造成 404/42P01 假失败；现由 `check-real-e2e-preflight.mjs` 在启动前拦截。
- `check:web-type-field-drift` 仍红（LoadInboxOptions missing 15/extra 5 → J1）；I3 跳过 5 处（→ J3），余 38 处 Modal.confirm + 154 处 Popconfirm；I4 仅静态对照；未真机点击/真 Electron；size-caps 941 条 ALLOW 存量；其余 20+ real-stack playwright 配置未跑。
## 下轮第一步（Round 96 · 已派发）
1. J1 修 LoadInboxOptions 类型漂移（不削弱守卫、不加白名单）。
2. J2 纯函数 pane 布局树模型 + 单测（份额归一化/最小尺寸/clamp 0.25–0.75/MAX_PANES=4/唯一焦点/全量完整性守卫/版本键），不接 UI。
3. J3 解开 5 处 confirmDanger 迁移的测试语义阻塞，保持/加强行为断言后迁移。
4. J4 真栈 Playwright 扩面（playwright.ux-real.config.ts 下增 1–2 条真实后端路径，带 preflight、隔离库、跑完清理）。
## 方法学
- 569 中文测试标题会被 i18n-scan 判「新增硬编码中文」——测试标题一律英文。
- 570 抽组件到新文件会搬走源码文本守卫与 i18n 基线 key；要么更新守卫/基线引用，要么把含基线串的函数留在原文件。
- 571 新 i18n key 缺一端会让 lint:i18n 报 `[zh+en 都缺]`，并行片互测先核对是不是自己的。
- 573 PLAN-CLAIMS 180KB 预算下每次加行前先量余量；压缩历史行必须把原文逐字归档到 archive。
- 574 证伪式验证（还原到 HEAD 跑红 / mutation 后还原）是多数子代理拿红证据的实际手法；「已实现未接线」的测试必须在实现前就红。
- 575 既有测试若用「同一次 confirm 先 onCancel 再 onOk」的假语义，迁移到单次 settle 的真实 helper 前先回退该文件、别改测试语义。
- 576 真栈 e2e 前先重建 `apps/admin-api/dist` 并跑新迁移：dist 陈旧会造成 404（缺新模块）或 42P01（旧 migration-lock-cli）假失败。
- 577 权限规则从宽匹配收紧到精确指纹时，旧宽规则必须「读取即丢弃」，不得补默认指纹静默放大权限。
- 578 并行子代理的 ui-audit 构建可能早于另一片的源码落盘；lead 收口时若存在时序交叉，重建 dist 补跑默认口径与 diff 关缺口。
