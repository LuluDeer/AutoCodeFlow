# AUTONOMY-STATE — 状态卡（2026-12-30 · R85 / Wave 71 收口 · 交接版 · ≤50 行）

**基线**：d7e963e9f（develop）· 代码工作树干净（未提交 docs 文件即本台账）· 未 push · R79–R85 共 44 个提交。

## Round 79–84（已提交，摘要）
- R79 Wave 64+65「失败→降级→恢复」：群消息幂等(迁移 463) · 交付回执(迁移 464) · 桌面 lost/resync · Web 游标 · 群聊退避+gap · 流内鉴权复核 · 草稿过期 · 队列接线+needsYou · ui-audit 22→25 页。
- R80 Wave 66 可恢复性一公里：搜索降级结构化 · 连接三态 · 桌面终态页+审批失败分流 · 员工的一天入口。
- R81 Wave 67 跨端一致：桌面读游标 · 保险库只读诊断 · 清 5 条基线红 · ui-audit interactions · 连接指示器窄容器。
- R82 Wave 68 收尾：保险库 use-list IPC+枚举 · 群列表退避 · mentions 降级+群回读 repliesOmitted · flaky Esc→useLayoutEffect+lastSyncedAt · SSE 命名 heartbeat。
- R83 Wave 69 极端口径验收：三口径基线（20+41 err）· 回到最新 24px · mentions 降级 web · enum-drift 登记 · 463/464 spec。
- R84 Wave 70 极端口径存量清零：Z1 320px 窄屏 18 err→0 · Z2 分页重叠/notifications/probe heuristic · Z3 desktop config-sections 41→0。

## Round 85（Wave 71，已提交）
| 片 | 改了什么 | 证据 |
|---|---|---|
| W1 | 三口径全量回归（未改源码） | ① en+stress+narrow 104 例 0 err/8 warn（原 20/40）；② scroll-sweep 204 例 0 err/0 warn；③ extended+interactions 458 例 0 err/6 warn（原 41/84）；④ 默认 204 例 0 err/0 warn（warn 18→0）；selftest 25/25 |
| W2 | apps-parts release 行拆层 + admin-apps-link compact 链接 24px（2 文件） | desktop 54 cases 0 err 0 warn；全量 204 cases 0 err 0 warn；typecheck:renderer 0；apps.selftest 57 checks |
| W3 | openapi/api-types 刷新 + 184 条英文映射 + response-schema baseline 上探 + api-reference 附录 1575 行 | 1285 paths；x-i18n-en 6522；api-types +2422；schema 2511；api-i18n / api-reference --check 过 |

## 验收（lead 自跑）
- 全量 make ui-audit FAIL_ON=err → 204 cases 204 clean 0 err 0 warn 0 pageErr EXIT 0；baseline 重签 204/0/0。
- ui-audit-selftest 25/25；check-web-type-drift 过（schema 2511）；api-i18n --check 过；api-reference --check 过；check-docs 10/10；check-migrations 403 迁移 / 下一可用 1790000000465；admin-web tsc 0。
- leak-check --diff 20 行命中均为既有 errorCategory 含子串 orca（误报）；提交：96efcd8e4 · d7e963e9f。

## 未结项（如实）
- 极端口径残留 warn：narrow 8（knowledge-base text-bleed×2 + flex-squeeze×2、roundtables media-distorted×2、desktop history flex-squeeze×2）+ consoleErr×2（web mcp-servers@320 的 500）；extended config-sections 6 warn（flex-squeeze 4 + near-misalign 2）。
- 未跑真 PG / 真 Nest / 真 Electron / 真浏览器端到端；size-caps 存量；未做真人点击。

## 下轮第一步（Round 86 · 已派发）
1. V1 真 PG 上 463/464 迁移 up/down + 部分唯一索引行为 + 回填口径
2. V2 真 Nest HTTP 新端点 e2e（群聊幂等 / 交付回执重放 / 草稿过期 / read-cursor）
3. V3 极端口径残留 warn/consoleErr 清零（含 mcp-servers@320 的 500）

## 方法学（R85 新增）
- 557 构建命令要用根 `npm run build:web`（`npm --prefix apps/admin-web run build:web` 无效）——旧 dist 会让 ui-audit 报旧数字。
- 558 判「ui-audit 是否真绿」要全量四口径 + selftest 一起看；warn 改善也要重签 baseline。
- 559 leak-check 的子串匹配会把 errorCategory / vectorCandidates 的 orca 子串当命中——先看命中行确认误报，不加豁免也不改既有标识符。
- 560 swagger:export 依赖活体 PG/Redis；新 DTO 的中文 description 会立刻触发 api-i18n 缺英文，需同步 openapi-en-map.json。
