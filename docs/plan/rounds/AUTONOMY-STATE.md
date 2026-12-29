# AUTONOMY-STATE — 状态卡（2026-12-30 · R81 / Wave 67 收口 · 交接版 · ≤50 行）

**基线**：`e9ad15beb`（develop）· 工作树干净 · 未 push · R79–R81 共 19 个提交（R79 9 · R80 5 · R81 5）。

## Round 79（Wave 64+65，已提交）
主题「失败→降级→恢复」：3 路只读评估 → 8 实现片 + W-9。S1 群消息幂等（迁移 463）· S2 交付回执态 + 幂等重放（迁移 464，审计 `employee_delivery.notice_replay`）· S3 桌面 lost/resync · S4 Web lostReason/readCursor · G 队列真接线 + needsYou stale · H 流内鉴权复核 · I 群聊退避 + seq 缺口回捞 · J 草稿过期一键重生成 · W-9 ui-audit 22→25 页。

## Round 80（Wave 66，已提交）：可恢复性一公里
U1 分面搜索 `degradations{kind,reason,severity,repair}` + 可重试降级条 · U2 连接三态指示器（去抖 / 3 次封顶转 manualOnly / 手动重试）· U3 桌面 D-6 终态页 + D-7 审批裁决失败分流 · U4 员工的一天入口。

## Round 81（Wave 67，已提交）
| 片 | 改了什么 | 证据 |
|---|---|---|
| V1 | 桌面读游标 `readCursor:number|null`（缺失按未知）+ 单调 ack + 未读徽标（>99→99+）+ main/preload 桥 | desktop 全 0 · employee-desk.selftest 9 |
| V2 | 凭据保险库只读诊断面（uncertain/blocked 可见，无明文/无交付通道） | credential-vault.selftest 95 checks |
| V3 | 清 5 条基线红：listChatGroups `skipGlobalToast` + WorkbenchSessionRail 稳定 key（均产品缺陷，未削弱断言） | 定向连跑 3 次 70/70 · 扩面 649/649 |
| V4 | ui-audit 新页 interactions（新建群 / 成员抽屉 / 回执重放）+ 夹具 | 定向 INTERACTIONS=1 30 cases clean |
| V5 | 连接指示器窄容器适配（@container ≤700/≤500，重试 icon-only ≥24×24） | 全量 204 例 0 err / warn 18 · baseline 重签 |

## 验收（lead 自跑）
- desktop `typecheck:renderer` / main+preload tsc / test:main / test:renderer 全 0；admin-web tsc 0；vitest 定向第一次 1 failed / 639 passed、第二次 73 files / 640 passed（1 条 flaky，疑似既有 shell-layout Esc 焦点）。
- 守卫：migration-symmetry · index-drift · module-cycles(1) · web-type-drift · check-migrations(403，下一可用 1790000000465) · audit-doc(395/89) · i18n units(102) · web lint:i18n · check-docs 10/10。
- ui-audit：204 cases，err 0，warn 18（全为 desktop 既有 near-misalign 12 + tiny-target 6），selftest 25/25。

## 未结项（如实）
- 未跑真 Electron / 真浏览器 / 真 PG；openapi.json / api-types 待活体刷新。
- 凭据保险库无法枚举全部 uncertain/blocked（缺 listUses 只读 IPC）；群列表轮询未退避；mentions `degradedKinds` 未同型；group-chat DB 回读 replies 为空；U2 `lastSyncedAt` 未接线。
- `check-enum-drift` 既有红（EMPLOYEE_SESSION_SCHEDULER，builtin-app-manifest.ts:44）；1 条 flaky（shell-layout Esc）；ui-audit 未跑 LOCALE=en / NARROW=1 / STRESS / 全量 INTERACTIONS。

## 下轮第一步（Round 82 · 已派发）
1. X1 凭据保险库 listUses 只读 IPC + 渲染层枚举 uncertain/blocked
2. X2 群列表轮询退避（ChatGroupsPage 5s setInterval）
3. X3 workbench-mentions degradedKinds 同型 + group-chat DB 回读 replies
4. X4 flaky shell-layout Esc 定位修复 + U2 lastSyncedAt 接线
后续：openapi 活体刷新 · enum-drift 既有红 · size-caps 存量

## 方法学（R79–R81 新增）
- 537 服务端已下发 ≠ 客户端已消费（表 → 端点 → 类型 → 客户端读 四道闸）。
- 538 边界裁决给 file:line，lead 复核后精确扩圈。
- 539 台账贴近 180KB 预算时压缩最长历史行，原文逐字归档。
- 540 偏差按「用户看到什么」裁决（终态静默收尾而非 error 帧）。
- 541 自动恢复要有上限并转人工；「已失效」与「网络失败」必须分流。
- 542 PI_AI_ERROR 中断后原地 send_message 续跑。
- 543 基线红先判「测试写法 vs 产品缺陷」：本轮 5 条全是产品缺陷，未削弱断言。
- 544 修 UI 引入的几何告警必须修掉再重签 baseline，不许把已知回归签进去。
- 545 ui-audit baseline 要与当前例数一致，否则 diff 产生无关差异。
- 546 实际路径以 CodeGraph 定位为准（pages/employee-day、hooks/workbench、pages/employee-list）。
