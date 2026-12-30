# 自治推进状态

- 基线 commit：`5794fc181`（R120/Wave 106 最终代码提交；Wave 106 台账提交在基线之后）。
- 累计：R79–R120 共 186 个提交；当前最新 Wave 106。
- 参考库：一律代号 R1–R16；新增内容禁止真名/owner/URL；提交前 `ref-leak-check.py --diff HEAD`。
- 文档预算：PLAN-CLAIMS ≤184320B（Wave 105 第 491 行压缩并逐字归档后追加 Wave 106）、AGENT_HANDOFF ≤143360B、AUTONOMY-STATE ≤50 行；`check-docs` 10/10。
- 迁移：404 条，下一可用时间戳 `1790000000466`；`check-migrations.mjs` 绿。
- 守卫：`npm run lint:i18n`（含 `check-i18n-placeholders.mjs`、12057 键 0 mismatch、selftest 8/8）、`gen-i18n-units.mjs --check` 102 单元、`check-size-caps.mjs` 非豁免 0、`check-index-drift.mjs`、`check-module-cycles.mjs`、`check-web-type-drift.mjs`、`check-fact-source-freshness.mjs`。
- ui-audit：25/25 探针规则与阈值不得放宽；基线 **222/0/0**、selftest 25/25 + Pseudo 40% 样本；五口径 222/110/494/222/222 全 0 err/0 warn（`--pseudo` 全量 222/0/0；extended+interactions 用 `--concurrency 1` 稳定）。
- 真栈：preflight 3136 inputs / 404-404 migrations；R119 HEAD 回归 9 passed / 47.2s（隔离库已 DROP，3107/5179 无监听）；`THROTTLE_LIMIT=120` 仅本地 runner 注入。
- 不变量：F-41 HTTP 500 不重试、顶层 reject 形态不回退；`confirmDanger`/`dangerPopconfirm` 单次 settle；`first-restore` 不弹恢复条但保持 `unvalidated`；`fallbackLng:'zh'`、32 路由双语单元；触碰 `WorkbenchShell` 跑 `vitest run workbench`。

## 已完成 Waves
- Wave 100–105：结构化取消归因契约（`1790000000465`）级别 1→4 全链路；i18n 质量（BCP-47、`Intl.NumberFormat`、占位符门禁、伪本地化 40% 夹具）；批量会话进度接线；真栈 9 passed。
- **Wave 106（R120）**：H1 伪本地化全量 CSS 韧性加固（6 CSS、全量 `--pseudo` 2 err/16 warn→0/0、修 H4 并行回归）；H2 `agent-sessions-batch-r34` HEAD 既有竞态修复（23/23）；H3 `startup-recovery` 接 `main.tsx`（≥2 信号、staging 备份、fail-closed，级别 2）；H4 R119 回归级别 4 + lead 五口径复核。三批提交 `6fd24b323`、`326fe5c18`、`5794fc181`。

## 下一轮 R121 / Wave 107
- I1 审计写路径检查点接 1 处真实路径（CodeGraph 核实模型，否则 hand_back）；I2 `numberFormat` 扩接 ≥2 统计页；I3 只读对照「恢复与写入原子性」；I4 R120 五口径 + 真栈 9 passed 回归。
- 明确后续：余 7 处 `Modal.confirm` + 87 处 `Popconfirm`；伪本地化接 CI；size-caps 941 ALLOW 存量；真 Electron 窗口 e2e；真机点击/CI 复现；H3 真浏览器级验证。
