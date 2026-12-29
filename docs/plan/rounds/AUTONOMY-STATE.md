# AUTONOMY-STATE — 状态卡（2026-12-30 · R84 / Wave 70 收口 · 交接版 · ≤50 行）

**基线**：67d65617a（develop）· 代码工作树干净（未提交的 docs 文件即本台账）· 未 push · R79–R84 共 36 个提交。

## Round 79–83（已提交，摘要）
- R79 Wave 64+65「失败→降级→恢复」：群消息幂等(迁移463) · 交付回执(迁移464) · 桌面 lost/resync · Web 游标 · 群聊退避+gap · 流内鉴权复核 · 草稿过期 · 队列接线+needsYou · ui-audit 22→25 页。
- R80 Wave 66 可恢复性一公里：U1 搜索降级结构化 · U2 连接三态 · U3 桌面终态页+审批失败分流 · U4 员工的一天入口。
- R81 Wave 67 跨端一致+基线归零：V1 桌面读游标 · V2 保险库只读诊断 · V3 清 5 条基线红 · V4 ui-audit interactions · V5 连接指示器窄容器（204 例 0 err / warn 18，baseline 重签）。
- R82 Wave 68 收尾：X1 保险库 use-list IPC+枚举 · X2 群列表退避 · X3 mentions 降级+群回读 repliesOmitted · X4 flaky Esc→useLayoutEffect + lastSyncedAt · X5 SSE 命名 heartbeat。
- R83 Wave 69 极端口径验收：Y1 ui-audit 三口径 + 回到最新 24px · Y2 mentions 降级 web · Y3 enum-drift 三条登记 · Y4 463/464 spec。

## Round 84（Wave 70，已提交）
| 片 | 改了什么 | 证据 |
|---|---|---|
| Z1 | 320px 窄屏：agent-sessions 行截断移 `> strong` + 计数格纵向堆叠；tasks 分页换行 + 触控 24px | 修前 4 cases err=18 warn=6 → 修后 clean 0/0；默认 12 cases 0/0；vitest 33 files/259 |
| Z2 | cost-attribution 分页重叠（新 css）、notifications 链接 24px + Tab nowrap、probe `isIntentionalMultilineCard` 新分支 + 正负样本 | 定向 6 cases clean；全量 204 例 0 err/18 warn；selftest 25/25 |
| Z3 | desktop config-sections 41 err → 0（去 sticky / 去 absolute / 24px token / 去 opacity） | 18 cases err=0 warn=6（58→6） |

## 验收（lead 自跑，§4.4 第 2 级为主 + 离线 Chromium 几何探针）
- diff 11 文件 +135/−33（无格式噪声）；make ui-audit-selftest 25/25；admin-web tsc 0；vitest agent-sessions+task-list 33 files/259 passed；桌面 typecheck:renderer / test:renderer / test:main 全 0。
- leak-check --diff 18 行命中均为既有标识符 `vectorCandidates` 含 `orca` 子串（误报，未改名）；提交：e39f1b58f · 2e8442656 · 58c700682 · 67d65617a。

## 未结项（如实）
- 三口径全量回归未跑（20+41 err 只做了分页定向验证）；desktop 剩 18 warn（near-misalign 12 + tiny-target 6）；openapi.json / api-types 待刷新；size-caps 存量；真 PG / 真 Nest / 真 Electron / 真浏览器未跑；未做真人点击。

## 下轮第一步（Round 85 · 已派发）
1. W1 三口径全量回归（en+stress+narrow / scroll-sweep / extended+interactions），确认 20+41 err 归零，新 err 按写域修
2. W2 desktop 剩余 18 warn（near-misalign 12 + tiny-target 6）
3. W3 openapi.json / api-types 刷新尝试（先查是否需活体后端；需则报告阻塞与离线方案）

## 方法学（R84 新增）
- 554 行截断的 `-webkit-line-clamp` 不继承：必须写在直接承载文本的元素上，否则探针/浏览器给出双矩形被判定 line-collision。
- 555 全局触控规则（≤768 把 a 撑到 44px）会压到未同步抬高的 li 兄弟：修一处要连看同一容器内所有交互元素的可点区。
- 556 探针 heuristic 修完必须补正负样本并用「把阈值改坏」反证 selftest 真能红。