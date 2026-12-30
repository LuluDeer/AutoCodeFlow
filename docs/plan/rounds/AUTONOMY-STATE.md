# AUTONOMY-STATE — 状态卡（2026-12-30 · R89 / Wave 75 收口 · 交接版 · ≤50 行）

**基线**：f459e7722（develop）· 代码工作树干净（未提交的 docs 即本台账）· 未 push · R79–R89 累计约 55 个提交（自 df5772ebd 起）。

## Round 79–88（已提交，摘要）
- R79 Wave 64+65「失败→降级→恢复」：群消息幂等(迁移 463) · 交付回执(464) · 桌面 lost/resync · Web 游标 · 群聊退避+gap · 流内鉴权复核 · 草稿过期 · 队列接线+needsYou · ui-audit 22→25 页。
- R80 Wave 66 可恢复性一公里：搜索降级结构化 · 连接三态 · 桌面终态页+审批失败分流 · 员工的一天入口。
- R81 Wave 67：桌面读游标 · 保险库只读诊断 · 清 5 条基线红 · ui-audit interactions · 连接指示器窄容器。
- R82 Wave 68：保险库 use-list IPC+枚举 · 群列表退避 · mentions 降级+群回读 repliesOmitted · flaky Esc→useLayoutEffect+lastSyncedAt · SSE heartbeat。
- R83 Wave 69 极端口径验收：三口径基线 · 回到最新 24px · mentions 降级 web · enum-drift 登记 · 463/464 spec。
- R84 Wave 70：320px 窄屏 18 err→0 · probe heuristic 正负样本 · desktop config-sections 41→0。
- R85 Wave 71：四口径 0 err（warn 18→0）· openapi/api-types + 英文映射 + api-reference 附录。
- R86 Wave 72 真栈 e2e：真 PG 463/464 迁移 · 真 Nest HTTP 四端点 · 极端残留清理。
- R87 Wave 73：probe 口径（grid flow-*、flexShrink===0）· r87-a2 e2e 四分支 · size-caps 972→967。
- R88 Wave 74：size-caps 非豁免清零（B1 A 组 / B2 B 组 / B3 C 组）→ 941 全 ALLOW；B4 参考库信息架构对照（notes/r88-workbench-ia-patterns.md）。

## Round 89（Wave 75，已提交）
| 片 | 改了什么 | 证据 |
|---|---|---|
| C1 | 命令面板 `>` 前缀切命令模式（保留输入词、删 `>` 回搜索）；新 command-palette-mode.ts + shell 语言组 +2 key | command-palette-mode.test.tsx 8 例；套件 4 files/38 passed |
| C2 | 快捷键速查按操作名/别名/键位搜索（mod+/≡Ctrl+/≡⌘/）+ Mod+/ 单实例 | 新 shortcutSearch.ts；7 例；相邻 4 files/40 passed |
| C3 | 页签宽度三档 full/compact/icon + 持久化契约 load(fallback)/start→disposer（useWorkbenchTabs + WorkbenchShell） | 新 tab-density.ts / tab-persistence.ts + 3 测试文件 11 例；38 files/308 passed |
| C4 | 通知中心单一事实源：不可变 / read 单向 / 7 天·已读 100 条 / 源不可读不画 | 新 notification-center.ts + 10 例 |

## 验收（lead 自跑）
- admin-web tsc 0；vitest（command-palette / CommandPalette / notification-center / shortcut-search-r89 / components/workbench / pages/workbench）**44 files / 363 passed**；`npm run lint:i18n` EXIT 0（静态键 9526 ↔ zh/en 11992）；`check-size-caps` 非豁免 0。
- 提交：a65856472（C1）· d0a316644（C2）· 47e62d78e（C3）· f459e7722（C4）。PLAN-CLAIMS 183516B 余 804B，未需压缩。

## 未结项（如实）
- 未跑真浏览器 / ui-audit 几何探针（C3 三档实际几何未看）；C2 未做自定义录制/恢复快捷键与模糊匹配；C4 pruneNotifications 未接运行路径（既有夹具 createdAt=2026-12-10 会被 7 天窗口裁掉，待定）、后端仍单来源；size-caps 941 条 ALLOW 存量；Round 87 A2 未覆盖项照旧。

## 下轮第一步（Round 90 · 已派发）
1. D1 启动预取（R4 prefetchInitialBootstrap + takePrefetchedBootstrap）
2. D2 全局搜索快捷筛选固定枚举 + 分组上限命名常量（R16/R9）
3. D3 命令面板 fresh/keep 新鲜窗口 + 快捷打开上下文可用性（R16/R15）
4. D4 设置页主题预览卡 + 侧栏固定纯函数推导（R12/R16）

## 方法学
- 569 中文测试标题会被 i18n-scan 判「新增硬编码中文」——测试标题一律英文（本轮 C3 踩到并改）。
- 570 抽组件到新文件会搬走源码文本守卫（read src 断言）与 i18n 基线 key（按文件+串计）；要么更新守卫/基线引用，要么把含基线串的函数留在原文件。
- 571 新 i18n key 缺一端（zh 或 en）会让 lint:i18n 报 `[zh+en 都缺]`，并行片互测时先核对是不是自己的。