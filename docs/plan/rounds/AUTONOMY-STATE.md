# 自治推进状态

- 基线 commit：`f2b590a11`（R121/Wave 107 最终代码提交：`c4db901e9` I1、`f2b590a11` I2；Wave 107 台账提交在基线之后）。
- 累计：R79–R121 约 189 个提交（不含 Wave 107 台账）；当前最新 Wave 107。
- 参考库：一律代号 R1–R16；新增内容禁止真名/owner/URL；提交前 `ref-leak-check.py --diff HEAD`。
- 文档预算：PLAN-CLAIMS ≤184320B（Wave 107 压缩第 490/491/492 行并逐字归档后追加 Wave 107）、AGENT_HANDOFF ≤143360B、AUTONOMY-STATE ≤50 行；`check-docs` 10/10。
- 迁移：404 条，下一可用时间戳 `1790000000466`；`check-migrations.mjs` 绿。
- 守卫：`npm run lint:i18n`（含 `check-i18n-placeholders.mjs`、12057 键 0 mismatch、selftest 8/8）、`gen-i18n-units.mjs --check` 102 单元、`check-size-caps.mjs` 非豁免 0、`check-index-drift.mjs`、`check-module-cycles.mjs`、`check-web-type-drift.mjs`、`check-fact-source-freshness.mjs`。
- ui-audit：25/25 探针规则与阈值不得放宽；基线 **222/0/0**、selftest 25/25 + Pseudo 40% 样本；五口径 222/110/494/222/222 全 0 err/0 warn（全量 `--pseudo` 222/0/0；extended+interactions 用 `--concurrency 1` 稳定，`--concurrency 2` 偶发 Chromium 关闭）。
- 真栈：preflight 3136 inputs / 404-404 migrations；R120 HEAD 回归 9 passed / 47.2s（隔离库已 DROP，3107/5179 无监听）；`THROTTLE_LIMIT=120` 仅本地 runner 注入；**隔离库首次需 `DB_DATABASE=<隔离库> npm run migration:run:prod`**（否则 42P01）。
- 不变量：F-41 HTTP 500 不重试、顶层 reject 形态不回退；`confirmDanger`/`dangerPopconfirm` 单次 settle；`first-restore` 不弹恢复条但保持 `unvalidated`；`fallbackLng:'zh'`、32 路由双语单元；触碰 `WorkbenchShell` 跑 `vitest run workbench` 宽口径。

## 已完成 Waves
- Wave 100–105：结构化取消归因契约（`1790000000465`）级别 1→4 全链路；i18n 质量（BCP-47、`Intl.NumberFormat`、占位符门禁、伪本地化 40% 夹具）；批量会话进度接线；真栈 9 passed。
- **Wave 106（R120）**：H1 伪本地化全量 CSS 韧性加固（6 CSS、全量 `--pseudo` 2 err/16 warn→0/0、修 H4 并行回归）；H2 `agent-sessions-batch-r34` HEAD 既有竞态修复（23/23）；H3 `startup-recovery` 接 `main.tsx`（≥2 信号、staging 备份、fail-closed，级别 2）；H4 R119 回归级别 4 + lead 五口径复核。三批提交 `6fd24b323`、`326fe5c18`、`5794fc181`。
- **Wave 107（R121）**：I1 `startupRecoveryGuard.ts` + `WorkbenchShell.tsx` 双证据 fail-closed 消费恢复决议（隐藏新建/禁两栏树自动初始化/早退 focus+resize，未动 `first-restore` 与三栏，5 例红→绿，broad workbench 110 files/986，级别 2）；I2 `numberFormat` 接 `OpsBriefingPage` + `ExecutorDetailPage`（输出逐字不变，3 例红→绿，级别 2）；I3 只读笔记 `opensource/notes/r121-crash-recovery-patterns.md`（55 行 / 16 范式 / 5 候选 C1–C5，级别 1）；I4 R120 全量回归级别 4（五口径 222/110/494/222/222 全 0/0、diff 0、真栈 9 passed 47.2s）。两批代码提交 `c4db901e9`、`f2b590a11`。

## 下一会话建议起点（R122 / Wave 108）
- 优先 I3 候选：C1 显式事务记录 + 见证哈希 + rollback（纯模型红→绿）；C2 最后确认 revision + 失败 staged entry 续提队列；C3 崩溃注入 e2e（级别 4，可作独立验证片）；备选 C4 `pane-layout-tree` 增量投影/写链、C5 桌面文件写 pid tmp+rename+写锁+flush 与 WAL 健康探针。
- 持续清账：余 7 处 `Modal.confirm`（onOk rethrow 契约）+ 87 处 `Popconfirm` 未迁 `dangerPopconfirm`；伪本地化 40% 接 CI；size-caps 941 条 ALLOW 存量；真 Electron 窗口 e2e；真机点击与 CI 复现真栈 e2e。
- 级别提升：I1/I2 目前级别 2，未跑真浏览器/ui-audit/真栈 e2e；I1 中 `WorkbenchPage` 其它新建入口不在边界；I3 级别 1 只读。
- 收口每轮：分批提交（显式 `git add` 路径）→ Wave 台账（压缩 PLAN-CLAIMS 并逐字归档、prepend AGENT_HANDOFF、重写本文件）→ 全守卫复核。
