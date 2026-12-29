# AUTONOMY-STATE — 状态卡（2026-12-30 · R79 / Wave 64+65 收口 · 交接版 · ≤50 行）

**基线**：`df5772ebd`（develop）+ 未提交工作树（83 文件：71 M / 12 新；+2882 −216）· R79 两批共 8 实现片 + W-9 探针 + 评估 3 路，全部未 commit（由 lead 决定是否提交）。

## 本轮（R79 / Wave 64 批 1 + Wave 65 批 2 + W-9）

目标：把「失败 → 降级 → 恢复」做成确定性横切面——先 3 路只读矩阵（`artifacts/autonomy/R79/assess-{web,desktop}.md` + 参考库 `notes/r79-recovery-patterns.md` 17 条范式），再 8 路实现。

| 片 | 改了什么 | 关键证据 |
|---|---|---|
| S1 | 群消息幂等 clientMessageId + 迁移 463（部分唯一索引） | api 8 suites/58 · web 52 |
| S2 | 交付回执态 notice_status/error/attempted_at（迁移 464）+ POST /api/employee-deliveries/:id/notice/replay 幂等重放 + 审计 notice_replay | 4 suites/26 · web 9 |
| S3 | 桌面消费 lost / synced.lostReason / resync 双游标 + capabilities（main + renderer） | typecheck:renderer / test:main / test:renderer 全 0 |
| S4 | Web 工作台消费 lostReason / readCursor（游标缺失按未知 null） | vitest 10 files/52 |
| G | 桌面队列 connected/awaitingConfirmIds 真接线 + needsYou stale/lastError/refresh | message-queue D13 · needs-you 144 checks |
| H | 会话流鉴权流内复核（挂 15s 心跳 tick；撤销/删除 → error 帧 AGENT_SESSION_NOT_FOUND；终态静默收尾） | 新 spec 8 · 相邻 6 suites/71 + 7 套 118 |
| I | 群聊轮询退避 5→10→15s + seq 缺口检测与回捞（chatGroupResilience.ts） | chat-groups 3 files/20 |
| J | 草稿过期 VALIDATION_FAILED+params.reason + 前端「重新生成草稿」 | api 3 suites/32 · web 15 |
| W-9 | ui-audit fixtures 22→25 页（/chat-groups、群详情、/employee-desk/:id/day） | 全量 204 例 0 err / 8 warn（新页 0 warn） |

## 验收（lead 自跑，AGENTS §4.4 第 2 级为主 + 离线 Chromium 几何探针）

- 批 1：api tsc 0 + jest 8 suites/58；守卫 specs 78 suites/464；route-authz 1558 routes/308 controllers；web tsc 0 + vitest 10 files/52；desktop 三 exit 0。
- 批 2：api tsc 0 + jest 9 suites/103（agent-event-stream · agent-read-cursor · employee-onboarding）；web tsc 0 + vitest 4 files/35；desktop 三 exit 0。
- 守卫链全绿：migration-symmetry · index-drift · web-type-drift · zh 翻译 · i18n units(102) · web lint:i18n(9500 静态键 / zh-en 11968) · check-migrations(403，下一可用 1790000000465) · audit-doc(395 actions/89 域) · check-docs 10/10 · module-cycles 基线 1。
- 迁移 463/464 已登记；被压缩的历史行原文逐字归档 `docs/archive/plans/plan-claims-changelog-2026-12.md`。

## 未结项（如实）

- 未跑真 PG 上 463/464 up/down、真 Nest HTTP 端到端、真 Electron / 真浏览器 SSE（最高级别 2）。
- openapi.json / api-types 待活体刷新；ui-audit 新页未加 interactions、未跑 LOCALE=en / DATA=stress / NARROW=1 / SCROLL_SWEEP=1 / EXTENDED=1；baseline 仍是更早版本（err=6/warn=324）待重签。
- 群列表轮询未退避；S4 read-cursor 只读未回写、rail 级未读徽标未做；S1 DB 回读路径 replies 为空；agent.streamAuthRecheckMs 未注册（回落 30s 常量）。

## 下轮第一步（Round 80 候选，按价值排序，取 4 片）

1. **降级结构化 reason/severity/repairCommand**（现 degradedKinds 只是字符串数组，前端无法给修复动作）——参考范式 R6。
2. **中台统一连接三态指示器 + 手动恢复兜底**（三态 / 断线去抖 / 自动恢复封顶转人工）——R13/R4/R15 范式。
3. **D-6 会话被他端删除终态页 + D-7 审批裁决失败自愈**。
4. **D-8 桌面读游标消费 + rail 级未读徽标**。
5. 其余候选：W-5 员工的一天入口 · ui-audit 新页 interactions + 重签 baseline · 群列表轮询退避。

## 方法学（R79 新增）

- **537** 「服务端已下发/已实现」≠「客户端已消费」：先查同一事实 × 四道闸（表 → 端点 → 类型 → 客户端读）。
- **538** 写域边界按目录写会在跨进程事实上翻车：边界裁决必须给 file:line，lead 复核后精确扩圈（S3）。
- **539** 台账贴近 180KB 预算时压缩最长历史行，并把原文逐字归档（归档不是丢弃）。
- **540** 偏差按「用户看到什么」裁决：终态会话静默收尾而不发 error 帧（H），否则成功会被显示成失败。
