# AUTONOMY-STATE — 状态卡（2026-12-30 · R86 / Wave 72 收口 · 交接版 · ≤50 行）

**基线**：e9a6c8f05（develop）· 代码工作树干净（未提交的 4 个 docs 即本台账）· 未 push · R79–R86 共 42 个提交（自 df5772ebd 起）。

## Round 79–85（已提交，摘要）
- R79 Wave 64+65「失败→降级→恢复」：群消息幂等(迁移 463) · 交付回执(迁移 464) · 桌面 lost/resync · Web 游标 · 群聊退避+gap · 流内鉴权复核 · 草稿过期 · 队列接线+needsYou · ui-audit 22→25 页。
- R80 Wave 66 可恢复性一公里：搜索降级结构化 · 连接三态 · 桌面终态页+审批失败分流 · 员工的一天入口。
- R81 Wave 67 跨端一致：桌面读游标 · 保险库只读诊断 · 清 5 条基线红 · ui-audit interactions · 连接指示器窄容器。
- R82 Wave 68 收尾：保险库 use-list IPC+枚举 · 群列表退避 · mentions 降级+群回读 repliesOmitted · flaky Esc→useLayoutEffect+lastSyncedAt · SSE 命名 heartbeat。
- R83 Wave 69 极端口径验收：三口径基线（20+41 err）· 回到最新 24px · mentions 降级 web · enum-drift 登记 · 463/464 spec。
- R84 Wave 70 极端口径存量清零：320px 窄屏 18 err→0 · probe heuristic 正负样本 · desktop config-sections 41→0。
- R85 Wave 71 极端口径全绿 + 契约刷新：四口径 0 err（warn 18→0）· openapi/api-types 刷新 + 英文映射 + api-reference 附录。

## Round 86（Wave 72，已提交）
| 片 | 改了什么 | 证据 |
|---|---|---|
| V1 | 新 r86-migration-463-464-real-pg.e2e-spec.ts（2 例，真 PG）：463 同键 23505 / NULL 多行 / 空白 23514 / down 再 up；464 回填三分支 / NOT NULL / CHECK / down 再 up | npm run test:e2e → 1 suite 2 tests 2.399s |
| V2 | 新 r86-new-endpoints-http.e2e-spec.ts（552 行，4 例，真 Nest+PG）：群消息幂等+DB 回读 replies/repliesOmitted · 回执 replay 幂等 · 草稿过期 DRAFT_EXPIRED · read-cursor GREATEST+非属主 404；两处 mutation 反假绿 | 4 passed 2.881s；lead 自跑 2 suites/6 tests/3.266s |
| V3 | knowledge-base@320 分页 wrap + 触控 · roundtables Empty 插画自适应 · desktop history 行换行 · config-sections 两 label 等高（5 文件） | 窄屏 104 例 warn 8→0；extended 458 例 6→4；默认 204 例 0 err 0 warn |

## 验收（lead 自跑）
- npm run test:e2e -- r86- → 2 suites / 6 tests / 3.266s / exit 0；admin-web tsc 0；lint:i18n exit 0；vitest knowledge-base+roundtables 3 files/22 passed；build web exit 0；定向窄屏 audit（knowledge-base,roundtables）err=0 warn=0 exit 0。
- 提交：a3ff26060（e2e 两条）· e9a6c8f05（残留清理）。PLAN-CLAIMS 压 1790000000095 原文逐字归档（余 ~382B）。

## 未结项（如实）
- 极端口径仅剩：config-sections flex-squeeze×4（probe 规则 14 不看 computed flex-shrink:0，口径缺口）· probe 12a 不认 grid flow-end。mcp-servers@320 500 = fixtures stress 刻意 500（非缺陷）。
- 未跑真浏览器 / 真 Electron 端到端；size-caps 存量；onboarding 成功路径 e2e、read-cursor 并发 upsert、delivery 非 admin 分支、群聊唤醒回帖路径未覆盖（V2 自报）。

## 下轮第一步（Round 87 · 已派发）
1. A1 probe 口径缺口：flex-shrink:0 跳过 + grid flow-end 对齐，补正/负样本（scripts/ui-audit/probe + selftest）
2. A2 e2e 补测：onboarding 成功路径、read-cursor 并发 upsert、delivery 非 admin 可见分支、群聊唤醒回帖
3. A3 size-caps 存量盘点与分批清理

## 方法学（R86 新增）
- 561 真栈 e2e 用「随机 schema + 事务内 SET LOCAL search_path/回滚」隔离，并行片互不干扰，跑完零残留。
- 562 约束拒绝会让事务进入 aborted 状态——用 SAVEPOINT 包住并回滚到保存点，才能继续同一事务断言。
- 563 反假绿要做真 mutation（改源码 → 跑红 → 还原 → cmp 校验 → 复跑绿），光看「测试通过」不算。
- 564 夹具里的 500 不一定是缺陷：先看 fixtures 是否 stress 模式刻意模拟失败（mcp-servers@320 即如此）。
