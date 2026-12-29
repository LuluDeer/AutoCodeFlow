# AUTONOMY-STATE — 状态卡（2026-12-30 · R83 / Wave 69 收口 · 交接版 · ≤50 行）

**基线**：`069abc5e7`（develop）· 代码工作树干净（未提交的 docs 文件即本台账）· 未 push · R79–R83 共 31 个提交。

## Round 79–82（已提交，摘要）
- R79 Wave 64+65「失败→降级→恢复」：群消息幂等(迁移463) · 交付回执(迁移464) · 桌面 lost/resync · Web 游标 · 群聊退避+gap · 流内鉴权复核 · 草稿过期 · 队列接线+needsYou · ui-audit 22→25 页。
- R80 Wave 66 可恢复性一公里：U1 搜索降级结构化 · U2 连接三态 · U3 桌面终态页+审批失败分流 · U4 员工的一天入口。
- R81 Wave 67 跨端一致+基线归零：V1 桌面读游标 · V2 保险库只读诊断 · V3 清 5 条基线红 · V4 ui-audit interactions · V5 连接指示器窄容器（204 例 0 err / warn 18，baseline 重签）。
- R82 Wave 68 收尾：X1 保险库 use-list IPC+枚举 · X2 群列表退避 · X3 mentions 降级+群回读 repliesOmitted · X4 flaky Esc→useLayoutEffect + lastSyncedAt · X5 SSE 命名 heartbeat。

## Round 83（Wave 69，已提交）
| 片 | 改了什么 | 证据 |
|---|---|---|
| Y1 | ui-audit 三口径全跑 + 修「回到最新」按钮 24px 可点区 | en+stress+narrow 104 例 20 err（写域外页）；scroll-sweep 0 err；extended+interactions 458 例 41 err（desktop 存量）；workbench 定向 18 clean |
| Y2 | @ 提及弹窗消费 mentions `degradations` 并可重试 | 2 新测 5 例；components/workbench 28 files/261 passed |
| Y3 | check-enum-drift 三条既有未覆盖枚举登记（非 PG enum） | EXIT=0（195 枚举 16 映射/177 豁免）；selftest 27/27 |
| Y4 | 迁移 463/464 spec（对称 + 回填口径） | 2 新文件 8 例；migrations 78 suites/453 passed |

## 验收（lead 自跑，§4.4 第 2 级为主 + 离线 Chromium 几何探针）
- check-enum-drift selftest 27/27 + 主跑 exit 0；admin-api tsc 0 + migrations 78 suites/453 passed；admin-web tsc 0 + 定向 9 files/41 passed；lint:i18n EXIT=0（静态键 9522 ↔ zh/en 11990）；check-docs 10/10；check-migrations 403/下一可用 1790000000465。
- 提交：`65db165ee` · `9e8cd5942` · `16e180f2b` · `433861924` · `069abc5e7`（+ 台账 docs 提交）。

## 未结项（如实）
- 未跑真 PG / 真 Nest / 真 Electron / 真浏览器；openapi.json / api-types 待活体刷新。
- 窄屏 320 的 20 条 err（agent-sessions / tasks / cost-attribution）与 notifications tiny-target 6 条、desktop config-sections 41 条仍红；workbench suggest 卡 probe 口径误报待裁决；size-caps 存量。

## 下轮第一步（Round 84 · 已派发）
1. Z1 web/agent-sessions + web/tasks 窄屏 320 修复（line-collision / text-overlap / viewport-spill / doc-overflow）
2. Z2 web/cost-attribution control-overlap + notifications tiny-target 6 + workbench suggest 卡 probe 口径裁决（修 heuristic 须带正负样本 selftest，或产品显式声明）
3. Z3 desktop config-sections 存量 41 err 清零（occluded-control 14 / tiny-target 12 / low-contrast 9 / control-overlap 6）
后续：openapi 活体刷新 · size-caps 存量 · 真 PG/Electron 端到端

## 方法学（R83 新增）
- 551 守卫退出码要直接取 `npm run ... ; echo EXIT=$?`：`( ... | tail ); echo ${PIPESTATUS[0]}` 拿到的是 tail 的 0，会漏报红。
- 552 测试标题也是界面串：中文 `it('…')` 会被 lint:i18n 当硬编码中文，写英文标题。
- 553 极端口径（en+stress+320）是独立验收面：默认口径 0 err 不代表窄屏/英文下不破版。
