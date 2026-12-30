# AUTONOMY-STATE — 状态卡（2026-12-30 · R91 / Wave 77 收口 · 交接版 · ≤50 行）

**基线**：b77cd789b（develop）· 代码工作树干净（未提交的 docs 即本台账）· 未 push · R79–R91 累计约 63 个提交（自 df5772ebd 起）。

## Round 79–90（已提交，摘要）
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
- R90 Wave 76：启动预取 bootstrap · 搜索快捷筛选+分组上限常量 · fresh/keep 5s+快捷打开上下文 · 主题预览卡+侧栏固定纯函数。

## Round 91（Wave 77，已提交）
| 片 | 改了什么 | 证据 |
|---|---|---|
| E1 | ui-audit 三口径全量回归全绿：默认 204 例 0 err/0 warn；en+stress+narrow 104 例 0 err/0 warn（基线 8 warn→更优）；extended+interactions 458 例 0 err/0 warn（基线 6 warn→更优）；selftest 25/25；baseline 重签 204/0/0/info 344 | artifacts/verification/ui-audit-baseline |
| E2 | 通知保留期接运行路径：selectRenderableItems 第 4 参 now=Date.now() 先 pruneNotifications 再 canRenderEntry；夹具时间改相对现在（不削弱规则） | notification-center.test.ts / notification-bell.test.tsx 2 files/23 passed |
| E3 | 参考库对照（权限/审批/破坏性确认）：opensource/notes/r91-approval-ux-patterns.md（91 行 / 25 范式 / 8 主题 / 8 条切片候选） | notes 文件 |
| E4 | 真浏览器 e2e（Playwright 离线套件）：smoke 9 passed；agent-session-journey 补 /api/executors/mine 离线桩（+2 行）→ 10 passed 1.3m EXIT 0 | e2e/agent-session-journey.spec.ts |

## 验收（lead 自跑）
- admin-web tsc 0；vitest notification-center + notification-bell 5 files / 33 passed；`npm run lint:i18n` EXIT 0；`check-size-caps` 非豁免 0。
- 提交：5862e381c（E2 通知保留期）· b77cd789b（E4 e2e 夹具）。PLAN-CLAIMS 183913B 余 407B → 压缩 1790000000096（1792→884B）并归档原文，现 184006B 余 314B。

## 未结项（如实）
- 未独跑 SCROLL_SWEEP=1；真后端 playwright（playwright.ux-real.config.ts 需起 admin-api 3107 + autoflow_ux_e2e 库）未跑；其余 20+ playwright 配置未跑；size-caps 941 条 ALLOW 存量；E3 的 8 条切片候选 → Round 92。

## 下轮第一步（Round 92 · 已派发）
1. F1 confirmDanger 统一入口（+主按钮规范）
2. F2 行内审批键盘（Enter 批准 / Esc 拒绝 / 已撤销禁答单锁 / 记住选择默认未勾选）+ 审批 m:ss 倒计时
3. F3 summarizeApprovalScope + allow-always 精确命令指纹
4. F4 撤销 toast 8s + 倒计时 + 找回入口 + 回滚前显示目标版本

## 方法学
- 569 中文测试标题会被 i18n-scan 判「新增硬编码中文」——测试标题一律英文。
- 570 抽组件到新文件会搬走源码文本守卫与 i18n 基线 key；要么更新守卫/基线引用，要么把含基线串的函数留在原文件。
- 571 新 i18n key 缺一端会让 lint:i18n 报 `[zh+en 都缺]`，并行片互测先核对是不是自己的。
- 572 动态翻译键 t(variable) 会被 i18n-key-check 报「动态键未登记」——改静态 t('...') 映射即可，不要动基线。
- 573 PLAN-CLAIMS 180KB 预算下每次加行前先量余量；压缩历史行必须把原文逐字归档到 archive。
- 574 证伪式验证（还原到 HEAD 跑红 / mutation 后还原）是多数子代理拿红证据的实际手法；「已实现未接线」的测试必须在实现前就红。
