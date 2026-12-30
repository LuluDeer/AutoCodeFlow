# AUTONOMY-STATE — 状态卡（2026-12-30 · R90 / Wave 76 收口 · 交接版 · ≤50 行）

**基线**：40754f769（develop）· 代码工作树干净（未提交的 docs 即本台账）· 未 push · R79–R90 累计约 59 个提交（自 df5772ebd 起）。

## Round 79–89（已提交，摘要）
- R79 Wave 64+65「失败→降级→恢复」：群消息幂等(迁移 463) · 交付回执(464) · 桌面 lost/resync · Web 游标 · 群聊退避+gap · 流内鉴权复核 · 草稿过期 · 队列接线+needsYou · ui-audit 22→25 页。
- R80 Wave 66 可恢复性一公里：搜索降级结构化 · 连接三态 · 桌面终态页+审批失败分流 · 员工的一天入口。
- R81 Wave 67：桌面读游标 · 保险库只读诊断 · 清 5 条基线红 · ui-audit interactions · 连接指示器窄容器。
- R82 Wave 68：保险库 use-list IPC+枚举 · 群列表退避 · mentions 降级+群回读 repliesOmitted · flaky Esc→useLayoutEffect+lastSyncedAt · SSE heartbeat。
- R83 Wave 69 极端口径验收：三口径基线 · 回到最新 24px · mentions 降级 web · enum-drift 登记 · 463/464 spec。
- R84 Wave 70：320px 窄屏 18 err→0 · probe heuristic 正负样本 · desktop config-sections 41→0。
- R85 Wave 71：四口径 0 err（warn 18→0）· openapi/api-types + 英文映射 + api-reference 附录。
- R86 Wave 72 真栈 e2e：真 PG 463/464 迁移 · 真 Nest HTTP 四端点 · 极端残留清理。
- R87 Wave 73：probe 口径（grid flow-*、flexShrink===0）· r87-a2 e2e 四分支 · size-caps 972→967。
- R88 Wave 74：size-caps 非豁免清零（A/B/C 三组）→ 941 全 ALLOW；B4 参考库信息架构对照。
- R89 Wave 75：命令面板 `>` 模式 · 快捷键速查键位搜索 · 页签三档+持久化契约 · 通知中心单一事实源。

## Round 90（Wave 76，已提交）
| 片 | 改了什么 | 证据 |
|---|---|---|
| D1 | 启动预取 bootstrap：createBootstrapPrefetch（take 一次消费即清 / TTL / in-flight / 失败不缓存）；main.tsx prefetchBootstrap；useShellProfileSync take ?? authApi.me | bootstrap-prefetch.test.ts 11 例 |
| D2 | 全局搜索快捷筛选枚举（Segmented，写回 URL types=）+ 分组上限命名常量 palette-limits | search-quick-filter.test.tsx 6 例 |
| D3 | 命令面板 fresh/keep 5s（shouldRequery）+ 快捷打开上下文可用性（nextQuickOpenAction，⌘K 两处同改） | command-palette-freshness.test.tsx 11 例 |
| D4 | 主题/密度预览卡（ThemePreviewCard）+ 侧栏固定纯函数 derivePinAction | r90-theme-preview-pin.test.tsx 12 例 |

## 验收（lead 自跑）
- admin-web tsc 0；vitest 8 files / 78 passed；扩面 41 files / 337 passed；`npm run lint:i18n` EXIT 0（静态键 9538 ↔ zh/en 12004）；`check-size-caps` 非豁免 0。
- 提交：558d92077（D1）· 1c5f3832c（D2）· 5b6a31600（D3）· 40754f769（D4）。PLAN-CLAIMS 183913B 余 407B（压缩 1790000000205 并归档原文）。

## 未结项（如实）
- 未跑真浏览器 / ui-audit 几何探针（R89–R90 改动未过探针）→ E1；C4 pruneNotifications 未接运行路径 → E2；D1 只预取 /auth/profile；D2 快捷筛选单选；D4 设置页无独立「外观」tab（挂 WorkspaceAppearancePopover）；size-caps 941 条 ALLOW 存量。

## 下轮第一步（Round 91 · 已派发）
1. E1 ui-audit 三口径回归
2. E2 pruneNotifications 接运行路径
3. E3 参考库对照（权限/审批/破坏性确认交互）
4. E4 真浏览器 e2e 尝试

## 方法学
- 569 中文测试标题会被 i18n-scan 判「新增硬编码中文」——测试标题一律英文。
- 570 抽组件到新文件会搬走源码文本守卫与 i18n 基线 key；要么更新守卫/基线引用，要么把含基线串的函数留在原文件。
- 571 新 i18n key 缺一端会让 lint:i18n 报 `[zh+en 都缺]`，并行片互测先核对是不是自己的。
- 572 动态翻译键 t(variable) 会被 i18n-key-check 报「动态键未登记」——改静态 t('...') 映射即可，不要动基线。
- 573 PLAN-CLAIMS 180KB 预算下每次加行前先量余量；压缩历史行必须把原文逐字归档到 archive。
