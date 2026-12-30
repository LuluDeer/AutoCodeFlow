# AUTONOMY-STATE — 状态卡（2026-12-30 · R97 / Wave 83 收口 · 交接版 · ≤50 行）

**基线**：3b6fb03f2（develop）· 代码工作树干净 · 未 push · R79–R97 累计约 92 个提交（自 df5772ebd 起）。

## Round 79–96（已提交，摘要）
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

## Round 97（Wave 83，已提交 3 批：685decf4b / c70adc0c8 / 3b6fb03f2）
| 片 | 改了什么 | 证据 |
|---|---|---|
| K1 | pane 恢复全量守卫接运行路径（WorkbenchPage +1 行 livePaneSessionIds 透传；version=2 全量校验整体回退默认单窗格树、unvalidated 只记基线不回写、未知 sessionRef 保持 flagged） | mutation 绕过守卫 4 failed/6→还原 10 passed；workbench 42 files/358 passed |
| K2 | 新 recovery-navigation.ts + 19 例（≥2 独立信号分流 reload/cold start、staging 二次校验替换、fail-closed 恢复清单） | mutation fail-open 5 failed/14→还原 19 passed；相邻 2 files/30 passed |
| K3 | 再迁 9 处高危确认至 confirmDanger（生产 Modal.confirm 32→23、调用点 19→28） | 红 1 failed/2→还原 1 file/3 passed；vitest 9 files/61 passed |
| K4 | 只读对照审计追踪/并发冲突反馈 → notes/r97-audit-conflict-patterns.md（16 范式/8 候选，真名 0） | 级别 1 静态；主仓零改动 |
## 验收（lead 自跑）
- web tsc 0；vitest 13 files/125 passed；lint:i18n 0；size-caps 非豁免 0；check-docs 10/10；ref-leak-check 仅既有标识符子串误报（0 真名泄漏）；工作树干净。
- PLAN-CLAIMS 压缩 121/116 行（原文逐字归档）后 184234B；AGENT_HANDOFF 新增 Wave 83 段。
## 未结项（如实）
- **真栈 e2e 前置必须先 `npm run build`**：旧 `apps/admin-api/dist` 造成 404/42P01 假失败；现由 `check-real-e2e-preflight.mjs` 启动前拦截。
- **工具坑**：`opensource/tools/refsearch.py` 的 `cmd_code` 未 chdir 到参考库目录；绕法是把执行 `workdir` 指向参考库目录再跑 `codegraph explore`。
- K1 恢复态仅 data-* 无 UI 提示条/多窗格 UI 未接；K2 未接 UI；余 23 处 Modal.confirm + 154 处 Popconfirm；真机点击/真 Electron/CI 复现未做；size-caps 941 条 ALLOW 存量。
## 下轮第一步（Round 98 · 待派发）
1. L1 `DiffFieldsTable.tsx:11-75` 长值首尾截断 + 4000 行/2MB 双预算 + CRLF 归一（R3 范式），正负样本单测 + ui-audit 几何复核。
2. L2 `RollbackModal.tsx:42-100` 409 漂移冲突反馈升级：`role="alert"` + 当前差异摘要 +「重载最新 / 覆盖」双显式动作（R15 范式），保持后端幂等语义。
3. L3 审计源迁移不可变检查点与备份快照（R6/R16 范式），先核实我方 audit chain / CSV 导出增量边界，不重复造轮子。
4. L4 ui-audit 五口径回归 + 真栈 e2e 复验 R97（K1 恢复态 data-*、K3 9 处确认迁移），有真缺陷则修或上报。
## 方法学
- 测试标题一律英文（569 条中文标题会被 i18n-scan 判新增硬编码中文）；新 i18n key 缺一端会报 `[zh+en 都缺]`。
- 570 抽组件到新文件会搬走源码文本守卫与 i18n 基线 key；要么更新引用，要么把含基线串的函数留在原文件。
- 573 PLAN-CLAIMS 180KB 预算下每次加行前先量余量；压缩历史行必须把原文逐字归档到 archive。
- 574 证伪式验证（还原到 HEAD 跑红 / mutation 后还原）是多数子代理拿红证据的实际手法；「已实现未接线」的测试必须在实现前就红。
- 575 既有测试若用「同一次 confirm 先 onCancel 再 onOk」的假语义，迁移前拆成两个独立实例，但必须保留/加强行为断言。
- 576 真栈 e2e 前先重建 `apps/admin-api/dist`（preflight 会校验 3132 输入与 403 迁移）；隔离库跑完 DROP 并清理 3107/5179。