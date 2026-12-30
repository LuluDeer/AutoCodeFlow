# AUTONOMY-STATE — 状态卡（2026-12-30 · R88 / Wave 74 收口 · 交接版 · ≤50 行）

**基线**：ad3086bcc（develop）· 代码工作树干净（未提交的 4 个 docs 即本台账）· 未 push · R79–R88 共 48 个提交（自 df5772ebd 起）。

## Round 79–87（已提交，摘要）
- R79 Wave 64+65「失败→降级→恢复」：群消息幂等(迁移 463) · 交付回执(464) · 桌面 lost/resync · Web 游标 · 群聊退避+gap · 流内鉴权复核 · 草稿过期 · 队列接线+needsYou · ui-audit 22→25 页。
- R80 Wave 66 可恢复性一公里：搜索降级结构化 · 连接三态 · 桌面终态页+审批失败分流 · 员工的一天入口。
- R81 Wave 67 跨端一致：桌面读游标 · 保险库只读诊断 · 清 5 条基线红 · ui-audit interactions · 连接指示器窄容器。
- R82 Wave 68：保险库 use-list IPC+枚举 · 群列表退避 · mentions 降级+群回读 repliesOmitted · flaky Esc→useLayoutEffect+lastSyncedAt · SSE 命名 heartbeat。
- R83 Wave 69 极端口径验收：三口径基线 · 回到最新 24px · mentions 降级 web · enum-drift 登记 · 463/464 spec。
- R84 Wave 70 极端口径存量清零：320px 窄屏 18 err→0 · probe heuristic 正负样本 · desktop config-sections 41→0。
- R85 Wave 71 极端口径全绿 + 契约刷新：四口径 0 err（warn 18→0）· openapi/api-types + 英文映射 + api-reference 附录。
- R86 Wave 72 真栈 e2e：真 PG 463/464 迁移 · 真 Nest HTTP 四端点 · 极端残留清理。
- R87 Wave 73：probe 口径（grid flow-*、flexShrink===0）· r87-a2 e2e 四分支 · size-caps 972→967。

## Round 88（Wave 74，已提交）
| 片 | 改了什么 | 证据 |
|---|---|---|
| B1 | size-caps A 组（16 文件）：application.controller 1367→1241 · application.controller.spec 抽 version-actions spec · AppDeploymentPage 1374→718（5 模块，exports 4→1）· SopsPage 抽 SopsPageParts（SopsFilterToolbar 留页内保 i18n 基线） | 4 文件 size-caps 清零；web tsc 0；vitest sops+app-deploy 40 files/218 passed；lint:i18n 0 |
| B2 | size-caps B 组（4 改 + 7 新 util）：task.service / task.controller / executor.service / executor.controller | 定向 23 suites/1026 passed；扩面 161 passed/3 skipped；route-authz 1558/308 绿 |
| B3 | size-caps C 组（18 文件 ≤22）：application.service 1392→1307（ctorParams 10→4 + token）· app-deployment.service 2269→2167（exports 13→8）· 两个 spec 压回基线 | application 48 suites/815 passed；app-deployment 22 suites/398；DI 8 passed；eslint 0 |
| B4 | 参考库对照（只读）：opensource/notes/r88-workbench-ia-patterns.md（20 范式 / 8 主题 / 8 切片候选） | 主仓零改动；真名泄漏 0 |

## 验收（lead 自跑）
- size-caps 总违规行 967→**941（全部 ALLOW 豁免，非豁免 0）**；admin-api tsc 0；jest application+task+executor+app-module-di-graph+write-guard-coverage **309 suites / 5284 passed（3 skipped）**；admin-web tsc 0；vitest（sops app-deployment app-deploy raw-enum-labels）**40 files / 218 passed**；lint:i18n EXIT 0。
- 提交：90fdcbed1（A 组）· 83bde8e21（B 组）· ad3086bcc（C 组）。PLAN-CLAIMS 压 1790000000201 原文逐字归档（183516B，余 804B）。

## 未结项（如实）
- size-caps 仍有 941 条 ALLOW 豁免（存量已登记，未清）。
- 未跑真浏览器 / 真 Electron / 真 PG e2e；Round 87 遗留 A2 未覆盖项：真 JWT 桩、onboarding 仅成功路径、并发仅两路、grant 只测 from_employee、唤醒只测 active 普通消息。

## 下轮第一步（Round 89 · 已派发）
1. C1 命令面板 `>` 前缀切模式（R16 范式）
2. C2 快捷键速查可按操作名/别名/键位搜索（+录制）（R13）
3. C3 页签按实测宽度三档降级 full/compact/icon + 持久化契约 load+start→disposer（R16）
4. C4 通知中心单一事实源：条目不可变 / read 单向 / 7 天·已读 100 条 / 源不可读不画（R16）
（来源 opensource/notes/r88-workbench-ia-patterns.md）

## 方法学
- 565 探针 heuristic 改动必须正负样本成对 + 反证（关分支 → Negative control 必须红）。
- 566 size-caps 拆分要「真拆」：抽纯函数/子组件，re-export 保持调用方不变；拆出后若守卫按「文件+串」计 i18n 基线，注意别合并掉既有豁免点。
- 567 e2e 文件名必须匹配 testRegex（r87-a2.e2e-spec.ts；r87-a2-e2e-spec.ts 不匹配）。
- 568 改基线帽文件（spec 等）时要控制新增行数，否则会把文件顶出棘轮（本轮 application.service.spec.ts 2228>2193 由 lead 复核抓回）。
