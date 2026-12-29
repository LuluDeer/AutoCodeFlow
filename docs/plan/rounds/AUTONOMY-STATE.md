# AUTONOMY-STATE — 状态卡（2026-12-30 · R80 / Wave 66 收口 · 交接版 · ≤50 行）

**基线**：`6e49bb31e`（develop）· 工作树干净（R79+R80 共 13 个提交：R79 9 个 `ac67ea693`…`17cf29830`；R80 4 个 `e9959bb49` / `c3914a87f` / `4810c0026` / `6e49bb31e`）· 未 push。

## Round 79（Wave 64+65，已提交）
目标「失败 → 降级 → 恢复」横切面：3 路只读评估（`artifacts/autonomy/R79/assess-{web,desktop}.md` + 参考库 `notes/r79-recovery-patterns.md` 17 条范式）→ 8 实现片 + W-9。
- S1 群消息幂等 clientMessageId（迁移 463）· S2 交付回执态 + 幂等重放（迁移 464；审计 `employee_delivery.notice_replay`；`POST /api/employee-deliveries/:id/notice/replay`）
- S3 桌面消费 lost/resync 契约 + capabilities · S4 Web 工作台消费 lostReason/readCursor
- G 桌面队列真接线 + needsYou stale · H 会话流鉴权流内复核 · I 群聊轮询退避 + seq 缺口回捞 · J 草稿过期一键重生成
- W-9 ui-audit fixtures 22→25 页：全量 204 例 0 err / 8 warn（新页 0 warn）

## Round 80（Wave 66，已提交）：可恢复性一公里
| 片 | 改了什么 | 证据 |
|---|---|---|
| U1 | 分面搜索 `degradations{kind,reason,severity,repair}`（`degradedKinds` 保留）+ 可重试降级条 | api search 30 passed · web 28 |
| U2 | 连接三态指示器（2s 去抖 / [5,15,30]s 3 次封顶转 manualOnly / 手动重试）+ 替换旧 reconnect chip | 定向 16/16 · workbench 回归 53/53 · ui-audit workbench 6 clean |
| U3 | 桌面 D-6 会话终态页 + D-7 审批裁决失败分流（失效→重拉真值 / 网络→可重试） | employee.selftest 16 · needs-you 161 checks |
| U4 | 员工详情页「员工的一天」入口 Link（`employee-day-entry`） | 3 files/20 passed |

## 验收（lead 自跑）
- api tsc 0 + jest `modules/search` 30；web tsc 0 + vitest 12 files/60；desktop `typecheck:renderer` / `test:main` / `test:renderer` / `lint:renderer` 全 0。
- 守卫全绿：migration-symmetry · index-drift · module-cycles(1) · web-type-drift · check-migrations(403，下一可用 1790000000465) · audit-doc(395/89) · i18n units(102) · web lint:i18n(9517 键 / zh-en 11985) · check-docs 10/10。

## 未结项（如实）
- 未跑真 PG / 真 Nest / 真 Electron / 真浏览器；openapi.json / api-types 待活体刷新。
- workbench 扩面 5 条基线红（workbench-employee-desk 4 条 role=alert 多元素 + rail-recovery 1）；ui-audit baseline 仍是旧版（err=6/warn=324）。
- 群列表轮询未退避；mentions `degradedKinds` 第二处未同型；桌面 D-8 读游标 / D-3 凭据保险库渲染层未消费；U2 `lastSyncedAt` 生产未传；`agent.streamAuthRecheckMs` 未注册；S1 DB 回读 replies 为空。
- `check-enum-drift`：EMPLOYEE_SESSION_SCHEDULER 未覆盖（builtin-app-manifest.ts:44，Wave 60 既有）。

## 下轮第一步（Round 81 · 已派发 4 路）
1. V1 桌面 D-8 读游标消费 + rail 级未读徽标
2. V2 桌面 D-3 凭据保险库只读诊断面（uncertain/blocked 用户可见）
3. V3 workbench 5 条基线红清零
4. V4 ui-audit 新页 interactions + 用本轮结果重签 baseline
后续：群列表轮询退避 · mentions degradedKinds 同型 · openapi 刷新

## 方法学（R79/R80 新增）
- 537 服务端已下发 ≠ 客户端已消费：查同一事实 × 四道闸（表 → 端点 → 类型 → 客户端读）。
- 538 写域按目录写会翻车：边界裁决必须给 file:line，lead 复核后精确扩圈。
- 539 台账贴近 180KB 预算时压缩最长历史行，原文逐字归档（归档不是丢弃）。
- 540 偏差按「用户看到什么」裁决：终态会话静默收尾而非 error 帧。
- 541 自动恢复要有上限并转人工；「已失效」与「网络失败」必须分流，不能都当失效。
- 542 子代理 PI_AI_ERROR 中断后原地 send_message 续跑（无落盘改动时）比新开 fork 省。
