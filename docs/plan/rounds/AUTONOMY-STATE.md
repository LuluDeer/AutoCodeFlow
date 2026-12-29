# AUTONOMY-STATE — 状态卡（2026-12-30 · R82 / Wave 68 收口 · 交接版 · ≤50 行）

**基线**：`6335ef79f`（develop）· 代码工作树干净（未提交的 4 个 docs 文件即本台账；其余在途文件属并行 Round 83 片）· 未 push · R79–R82 共 26 个提交。

## Round 79–81（已提交，摘要）
- R79 Wave 64+65「失败→降级→恢复」：3 路只读评估 → 8 实现片 + W-9（群消息幂等 迁移463、交付回执 迁移464、桌面 lost/resync、Web 游标、群聊退避+gap、流内鉴权复核、草稿过期、队列接线+needsYou、ui-audit 22→25 页）。
- R80 Wave 66 可恢复性一公里：U1 搜索降级结构化 · U2 连接三态 · U3 桌面终态页+审批失败分流 · U4 员工的一天入口。
- R81 Wave 67 跨端一致+基线归零：V1 桌面读游标 · V2 保险库只读诊断 · V3 清 5 条基线红 · V4 ui-audit interactions · V5 连接指示器窄容器（204 例 0 err / warn 18，baseline 重签）。

## Round 82（Wave 68，已提交）
| 片 | 改了什么 | 证据 |
|---|---|---|
| X1 | 保险库只读 IPC `credential-vault:use-list`（有界 50、truncated/total）+ preload useList + 诊断卡枚举 uncertain/blocked | selftest 95→132 checks |
| X2 | 群列表轮询退避（复用 chatGroupResilience；已加载后失败保留列表 + 降级提示） | chat-groups 4 files/25 passed |
| X3 | mentions 降级结构化 degradations? + group-chat 回读回填 replies / repliesOmitted | 5 suites/45 passed · workbench 26 suites/290 |
| X4 | shell-layout Esc 焦点 flaky → useLayoutEffect（5 连绿）+ lastSyncedAt 接线 | vitest 四目录 648 passed |
| X5 | 服务端 SSE 命名 heartbeat（保留 : ping）+ Web 只刷新存活时间 | api 5 suites/61 · web 3 files/16 |

## 验收（lead 自跑，§4.4 第 2 级）
- api tsc 0；jest agent-event-stream|workbench-mentions|group-chat 106 passed；web tsc 0；vitest 74 files/651 passed；desktop typecheck:renderer / main+preload tsc / test:main / test:renderer 全 0。
- 守卫全绿：migration-symmetry · index-drift · module-cycles(1) · web-type-drift · check-migrations(403，下一可用 1790000000465) · audit-doc(395/89) · i18n units(102) · web lint:i18n(9519 键) · check-docs 10/10。
- 提交：2d09f05f4 · c001692dd · 7fe719cfd · b5bbc164a · 6335ef79f（+ 台账 docs 提交）。

## 未结项（如实）
- 未跑真 PG / 真 Nest / 真 Electron / 真浏览器；openapi.json / api-types 待活体刷新。
- ui-audit 极端口径（LOCALE=en / DATA=stress / NARROW=1 / SCROLL_SWEEP=1 / EXTENDED=1 / 全量 INTERACTIONS）未跑；baseline 为 204 例 0 err / 18 warn。
- web `workbenchMentions.ts` 仍丢 degradations；`check-enum-drift` 既有红（EMPLOYEE_SESSION_SCHEDULER）；463/464 无 migration spec；size-caps 存量。

## 下轮第一步（Round 83 · 已派发）
1. Y1 ui-audit 极端口径全跑（英文 / 压力 / 320 窄屏 / 滚动扫 / 扩展路由 + 交互），真缺陷按写域修，口径问题不改阈值
2. Y2 web 消费 mentions degradations（api/workbenchMentions.ts 不再丢字段）
3. Y3 `check-enum-drift` 既有红清零（EMPLOYEE_SESSION_SCHEDULER：TS_TO_PG 或 ALLOWLIST + 理由）
4. Y4 迁移 463/464 migration spec（对称 + 回填口径断言）
后续：openapi 活体刷新 · size-caps 存量 · 真 PG/Electron 端到端

## 方法学（R82 新增）
- 547 接线会放大既有缺陷：lastSyncedAt 一接上就暴露 `: ping` 是注释（EventSource 不可见）→ 补命名 heartbeat，而不是调大阈值。
- 548 修 flaky 要找到根因（useEffect 清理晚于 DOM 移除）并留确定性回归用例；复现不出不等于没坏。
- 549 leak-check 子串误报（readCursorCalls 含 orca）改名规避，不削弱检查。
- 550 ui-audit baseline 与例数/告警一起重签，且不许把已知回归签进去。
