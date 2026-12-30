# AUTONOMY-STATE — 状态卡（2026-12-30 · R87 / Wave 73 收口 · 交接版 · ≤50 行）

**基线**：dcaed689c（develop）· 代码工作树干净（未提交的 4 个 docs 即本台账）· 未 push · R79–R87 共 45 个提交（自 df5772ebd 起）。

## Round 79–86（已提交，摘要）
- R79 Wave 64+65「失败→降级→恢复」：群消息幂等(迁移 463) · 交付回执(464) · 桌面 lost/resync · Web 游标 · 群聊退避+gap · 流内鉴权复核 · 草稿过期 · 队列接线+needsYou · ui-audit 22→25 页。
- R80 Wave 66 可恢复性一公里：搜索降级结构化 · 连接三态 · 桌面终态页+审批失败分流 · 员工的一天入口。
- R81 Wave 67 跨端一致：桌面读游标 · 保险库只读诊断 · 清 5 条基线红 · ui-audit interactions · 连接指示器窄容器。
- R82 Wave 68：保险库 use-list IPC+枚举 · 群列表退避 · mentions 降级+群回读 repliesOmitted · flaky Esc→useLayoutEffect+lastSyncedAt · SSE 命名 heartbeat。
- R83 Wave 69 极端口径验收：三口径基线 · 回到最新 24px · mentions 降级 web · enum-drift 登记 · 463/464 spec。
- R84 Wave 70 极端口径存量清零：320px 窄屏 18 err→0 · probe heuristic 正负样本 · desktop config-sections 41→0。
- R85 Wave 71 极端口径全绿 + 契约刷新：四口径 0 err（warn 18→0）· openapi/api-types + 英文映射 + api-reference 附录。
- R86 Wave 72 真栈 e2e：真 PG 463/464 迁移 · 真 Nest HTTP 四端点 · 极端残留清理。

## Round 87（Wave 73，已提交）
| 片 | 改了什么 | 证据 |
|---|---|---|
| A1 | probe 口径：12a 认 grid flow-start/flow-end；14 跳过 flexShrink===0；selftest 补正负样本；关分支反证 FAIL | selftest PASS 25/25；desktop extended 102 例 0/0；默认 204 例 0 err 0 warn |
| A2 | 新 r87-a2.e2e-spec.ts（4 例，真栈）：onboarding 成功 · 读游标并发 GREATEST · 交付非 admin 可见 · 群聊唤醒 offline 回帖；两处 mutation 反证 | 1 suite/4 passed/3.504s；lead 自跑 3.491s |
| A3 | size-caps 拆分 5 个 web 文件（11 文件改动）；未加 ALLOW、未改基线 | 972→967（941 ALLOW + 非豁免 16→11） |

## 验收（lead 自跑）
- make ui-audit-selftest PASS；npm run test:e2e -- r87-a2 → 1 suite/4 tests/3.491s；check-size-caps 967 条 EXIT=1（存量基线红）；admin-web tsc 0；lint:i18n EXIT 0；vitest（inbox/approval-center/employee-duty/workbench）122 files/1170 passed。
- 提交：85a7f7c7c（e2e）· a18fcce68（probe）· dcaed689c（size-caps 拆分）。PLAN-CLAIMS 压 0444/0445 原文逐字归档。

## 未结项（如实）
- size-caps 剩余非豁免 11 条：SopsPage 1096>1001、AppDeploymentPage 1152>919、task.service 3268>3208、task.controller 1514>1491、executor.service 5109>5058、executor.controller 1404>1323、application.service 1392>1309、app-deployment.service 2269>2186、application.controller.spec 1194>1140、app-deployment.service.spec 2776>2762、application.controller 959>900。
- 未跑真浏览器 / 真 Electron 端到端；A2 未覆盖：真 JWT（x-test-user 桩）、onboarding 仅成功主路径、并发仅两路、grant 只测 from_employee、唤醒只测 active 普通消息、多 employee 同时唤醒。

## 下轮第一步（Round 88 · 已派发）
1. B1/B2/B3：size-caps 剩余 11 条非豁免分三组清零
2. B4：参考库对照（工作台信息架构）

## 方法学（R87 新增）
- 565 探针 heuristic 改动必须正负样本成对 + 反证（关分支 → Negative control 必须红）。
- 566 size-caps 拆分要「真拆」：抽纯函数/子组件，re-export 保持调用方不变；拆出后若守卫按「文件+串」计 i18n 基线，注意别合并掉既有豁免点。
- 567 e2e 文件名必须匹配 testRegex（r87-a2.e2e-spec.ts；r87-a2-e2e-spec.ts 不匹配）。
