# AutoCodeFlow Roadmap

> 面向开发者的开源路线图。最后核对：2026-12-16（校验：本行日期不得早于文内任一 YYYY-MM-DD 日期；当前发布 **v2.5.0**，与 `version.txt` 一致）。
> 目标不是「功能更多」，而是「**开发者 10 分钟内跑出第一个结果，并且愿意把第二件事交给它**」。

## 定位

**AutoCodeFlow 是开源的自动化调度中台，其上叠加数字员工层**：定时脚本、桌面操作、SOP 和受治理的 AI 员工共用同一套执行与审计底座。

- **自动化底座（稳定）**：Cron / 固定频率 / Webhook / DAG，JS / Python / Shell；Node / Python / 桌面执行器；SOP、MCP、产物与审计。
- **稳定的交给脚本**：任务调度、重试、超时、并发闸、告警、私有依赖。
- **长尾的交给 Agent**：SOP 描述目标与验收，执行器 Agent 在真实机器上完成（桌面 GUI / 浏览器 / 脚本），并留下证据。
- **数字员工层（Preview）**：岗位 / 不可变版本 / 按人授权（只能收窄）/ 类型化配额 / 私人 + 团队记忆；业务人员在工作台「我的员工」里实际使用。
- **跑在你的网里**：执行器 Pull 任务，不需要公网入站端口；私有 npm / PyPI 可用。
- **一切可审计**：`(员工, 主体, 能力)` 求值审计、试跑、审批、版本、日志、产物。

**不是**：只做数字员工、托管 SaaS、多租户员工市场、Spark/Flink 级大数据引擎、纯 RPA 商业套件。

## 当前阶段：2.x 稳定化（主叙事）+ 数字员工层 Preview（2026-12）

> 截至 2026-12-11，v2.5.0 已发布。数字员工 Phase 0 已交付，Phase 1 多数切片已在中台和 Web 工作台交付，包括工作台 v1–v3、授权、配额、记忆、定时运行与离职治理。Phase 2 部分交付，Phase 3 待启动。**客户端员工 C1、C2 与 C3 单文件问答 v1 已在 develop 完成，下一阶段为 C4 隔离验收。** 详见 [digital-employee-program.md](plan/digital-employee-program.md) 与 [ADR-046](adr/adr-046-digital-employee-identity.md) / [ADR-047](adr/adr-047-digital-employee-phase1-evaluation-and-grants.md)。

### 下一优先级：客户端员工 C1–C4

1. ~~**C1 — 设备绑定 + personal 节点**~~（R361 已交付：稳定指纹、幂等注册、心跳/退避、锁屏/退出/重启转 offline，中台 `POST /nodes/:id/offline` + 桌面「本机节点」卡 + 真栈 3 用例）。
2. ~~**C2 — 客户端员工列表**~~（R362：从桌面或浏览器选择已授权员工，员工深链可分享、可刷新，会话历史跨客户端一致。`/client-employees` 按角色查看个人工位）。
3. **C3 — 本地能力按会话申请**。R364 完成 [单个文本文件问答 v1](plan/client-employee-local-file-access-v1.md)，支持原生确认、单次许可与审计。目录和应用级授权继续演进。
4. **C4 — 隔离红队**：personal 节点拒绝他人任务派发（403）；同一设备 A/B 切换零跨用户会话与记忆泄漏。

验收口径：一个业务用户能在自己电脑上让员工读一个本地文件并拿到回答，有用户确认、有审计、跨用户零泄漏。不是“管理台又多了几个页面”。

### 客户端 UI/UX 优化（2026-12-11 第 365 轮）

- 四份真实 Electron 审计（首启 15 / 台账配置 27 / 外壳状态 9 / 工作台 15 条）已交付，7 个文件边界互斥的切片落地，最终产物上重拍 66 张亮/暗 × 四档视口截图（0 断言问题）。首屏不再承诺「无需配置」且缺项可操作；连接浮层首开状态与配置入口修复；历史失败行与「相关设置」直达分区；配置页分组/校验/窄屏满宽与内网地址诚实提示；应用页断点 1100 + 就地确认 + 跳转带线索；中台操作页概念解释与网络错误友好化。详见 [AGENT_HANDOFF.md](AGENT_HANDOFF.md) 顶部。
- ✅ **已完成（第 366 轮）**：未完成会话「空闲」误导（preload 补 `queued` + 界面接排队提示/可取消）、状态页右栏重排（失败/日志首屏可见 + 去重复地址 + 滚动提示）、工作台空态折叠左栏与四态形状区分、对话区失败根因前置 + 小窗审批可见 + 添加文件/撤销入口前置。最终产物真机 e2e 11/11 通过。
- ✅ **已完成（第 367 轮）**：托盘配置入口判据重构（保留 configured 安全语义，真机 3/3）、拒绝理由两段式、中台网页版入口改名并同步中台侧 e2e、顶栏视觉分组（不改 tab 文案/id，真机 83/83）。最终产物三套 e2e 14/14 通过。
- ✅ **已完成（第 368 轮）**：跨 Tab 角标信号（真机 1/1）、搜索空态与四档状态筛选、文件弹层键盘闭环（纯键盘 16/16）。为满足 99/99 体量基线硬上限做纯重构（MainWindow 385→300、SessionRail 347→249），真机 11/11 复跑无回归。最终产物三套 e2e 13/13 通过。
- ✅ **已完成（第 369 轮）**：GAP-04 错误恢复（四类错误均有可点下一步，真机全过）、本地会话待审批系统通知（点击回工作台，含 preload tab 白名单 4→6 修复）、英文 title 与历史空态文案；全量回归审计后轮内修复 REG-01（角标点击直达）及 REG-02~07。最终产物四套 e2e 23/23 通过。
- ✅ **已完成（第 370 轮）**：failed 跨 Tab 通知（真机主进程链路验证）、会话名两行 clamp（可见字符 21→39）、会话详情抽屉 800×600/375 修复（关闭按钮与焦点归还）。另产出客户端「首次成功」旅程审计（FV-01/02 两条高）与中台 admin-web 设计盘点。
- ✅ **已完成（第 371 轮）**：FV-01/02 两条高（失败分类落盘 + 类型化 CTA；产物/改动可见与文件树刷新）、FV-03/04/06/07/08/09 首启与模型配置收口；中台首批 S1（员工列表工具条 83→56px 同行）与 S2（仪表盘单轴，失败线 7.7→135.2px）。桌面四套 e2e 27/27，make check 6/6。
- ✅ **已完成（第 372 轮）**：FV-05 运行阶段进度（阶段 + 耗时，三采样点验证）；中台 S3 五类核心列表 1024 横滚归零（762/762）且 1440 列宽不变、S4 员工详情 3731→1517px 四 Tab 深链、S5 设置 9 Tab 1024 全可达。make check 6/6，中台 308+204+77 测试通过。
- ✅ **已完成（第 373 轮）**：客户端会话详情 8 段收敛为 3 Tab（焦点闭环、18 张多视口截图、e2e 21/21）；中台工作台空态新建入口 2→1、术语统一；双端回归审计（客户端 48 张基础 + 41/41 关键路径 PASS、中台 S1–S5 全 PASS）。
- ✅ **已完成（第 374 轮）**：客户端 CR-01/02/03/04 四项收口（800×600 配置字段 gap 57.3px、清单 23→28px、搜索零命中主区占位、新建文件「正在写入文件」）；中台 AR-01 五类列表 1200–1366 内部横滚全部归零（1440 逐列不变）、AR-02 设置表三档（1024 溢出 56→0、769/800→0）、S5 Tab 条滚轮从完全无效修到 0→155 可达；另出双端审计（客户端 78 组、中台 124 张），新增 1 条高（客户端离屏 rail 可聚焦）/2 条高（中台滚轮已修、工作台详情无限 spinner）。
- ✅ **已完成（第 375 轮）**：客户端 CR10-01/03（760 离屏 rail 19 站→0、1440 到输入框 32→18、会话行 12→1）、CR10-02（760/800 日志 top 1319/1340→451/437）、CR10-04（显式 English 生效）、CR10-06（角标基线 4→点击 3）、CR10-05（1024 英文 hint gap 17.1）；中台 R10-02（详情 500 错误块 100ms、25s 调用 15→4）、R10-05/06（版本 500 单错误块、375 整页横滑 216/74/384→0）、R10-08/09。探针 25+43+16 全 PASS，e2e 52/52。
- ✅ **已完成（第 376 轮）**：中台设置页二级导航 3 组×3 Tab（9 深链全保留、1024/375 零横滚、删 90 行补丁）、收件箱 375（页高 7828→812、<24 目标 24→0、分组+加载更多）；客户端历史页 roving（40 行到「加载更多」120+→2 站、行菜单键盘、三态/抽屉闭环）；另出对话区（2 高：长失败失败卡不可见、>2000 字符工具输出丢失）与配置页（10 中：深色禁用 CTA 1.19:1、健康面板误报等）两份审计。
- ✅ **已完成（第 377 轮）**：客户端 CV-01（长失败失败卡 0%→100% 首屏可见）+ CV-02（>2000 字符工具输出截断而非丢失）+ CV-03/04/06/07/08（回到最新、展开跟随、审批 composer 门禁、滚动区键盘、resize 审批卡）+ CV-05/09/10（审批记录、查看产物落文件 tab、改动/产物分计）；配置 CF-01/02/03（健康面板无法判定、行不截断、深色禁用 CTA 4.89:1）+ CF-04/05/06/11/12/13/14（模型表单焦点/aria/英文示例、确认条焦点、Alt+6、主题回显）。
- ✅ **已完成（第 378 轮）**：客户端 CV-11/12/13/14（消息分段渲染、空会话卡、拒绝 Esc、200 步折叠 DOM 6,660→1,992；验收中发现并修复 assistant 回执绕过分段渲染的路径缺陷）+ CF-07/08/09（端口钳制、搜索扩字段、网络右栏按分区）；另出状态页/应用控制台/中台详情三份审计。
- ✅ **已完成（第 379 轮）**：客户端 ST-01/ST-02/LV-01 三条高（offline 不再谎报进程存活、状态读取失败不误报停止、3000 行日志如实显示已载 500）；ST-03/05/06/LV-03/ST-04（日志工具 130+→4 站、5000 字符行 37,515→1,432）、AP-01（行菜单 Esc）、CN-02（1100/1024 双列，SOP 首屏）。
- ✅ **已完成（第 380 轮）**：客户端 LV-02 查看器本地导出 + ST-07~11（刷新状态、运行中无开始时间、异常色、超长预览行、重复入口降级）、CN-01 记住用户名（密码不落盘）、AP-02 页面说明、CF-10 关于页 IA（1830/1754→1035，诊断折叠）。
- ✅ **已完成（第 381 轮）**：客户端首启向导 WZ-01 高（重跑跳过不再清空已配置 URL/名称/token/端口等）+ WZ-03~11（内网首点、URL 内联校验、名称/跳过错误、步骤条 aria、Token 保持说明、回连地址口径、800×600 紧凑）；另出历史详情审计（7 中）与中台全站回归（0 高 0 中，6 低）。
- ✅ **已完成（第 382 轮）**：客户端 HD-01~07（历史详情失败/取消/超时语义、taskId 身份、筛选一致性、长错误折叠、命令/工作目录/产物/env、深链定位）与中台 AR-381-01~05（Switch 36×24、summary 24px、分页 24px、员工列表/事件订阅 375 移动卡片）。
- ✅ **已完成（第 383 轮）**：外部会话遗留 AD/导出桥切片已集成收口——中台 AD-03/04/06/09/10/11 全 PASS、AD-01 1024 内滚 237→0、AD-02 信息卡溢出→0；桌面 `file:export-text` 通用导出桥 + 全量 build/e2e 52/52；审计 decision 标签补齐。
- ✅ **已完成（第 384 轮）**：客户端 EN-01 语言切换高（保存后 12–23ms 即时切、保留 Tab/滚动）+ EN-02~04 错误态本地化；工作台 WB-02~06（菜单层级/删除恢复可点、760 审批卡 24px、760 错误主区、单会话导出契约）；中台 AR-381-06（820 五类列表内滚清零，独立 273/273）。
- ✅ **已完成（第 385 轮）**：工作台 WB-01 Inspector IA——5 Tab（概览/执行/文件与改动/产物/审批与回退），执行 Tab 复用 StepRow（工具输出/diff/失败徽标），产物 Tab 聚合 writtenFiles+定位；真机 83/83、独立 31/31、e2e 52/52。
- ✅ **已完成（第 386 轮）**：EN-05/06/07（全角冒号/部署时间 Intl/暗色边框 3.07:1、5.71:1）+ WB-07/09/10/11（二进制预览、截断提示、用量格式、去确认焦点）+ EN-09/10/11（空表头、loading 统计、无用量文案）+ WB-14/16（空态四态、工具输出复制）。
- ✅ **已完成（第 387 轮）**：工作台 WB-17 顶栏模型选择/会话 token 用量（无模型去配置、无 usage「—」）+ WB-08 改动/产物分列（running 不计）；中台 1200/1280/1366/1440 五列表 40/40 内滚 0 回归 PASS。
- ✅ **已完成（第 388 轮）**：PERF-01 日志搜索（4× 宽匹配 178–181ms longtask→**0**，首键 2.1–2.7ms）+ PERF-02/03/04/07（渐进渲染、LRU 50、memo）+ DK-01~06（760 暗色键盘焦点/抽屉圈闭/错误态/24px/对比）。
- ✅ **已完成（第 389 轮）**：PERF-05 历史窗口化（1,000 条总 DOM 28,184→8,935，搜索首键 34.2/7.2/8.6ms）+ PERF-06 SessionRail memo；中台 17 页全站抽查 136 组 0 高 0 中（5 条低 AR-389-01~05）。
- ✅ **已完成（第 390 轮）**：中台 AR-389-04/05（TaskDetail Tab URL 记忆、版本抽屉 Esc 焦点）+ AR-389-01/02/03（Settings 7 表与四页 1024/820 内滚 0、AgentGrants 375 移动卡片）；全量 vitest 570/570。
- ✅ **已完成（第 391 轮）**：工作台待审批会话入口（真实 count/99+/title 前 3/点击选中并聚焦审批区/删除恢复同步，独立 89/89）；产品决策：WB-18 不引入 OS 通用附件（工作区文件上下文为准）、PERF-05 窗口维持 300 行（总 DOM 8,935≤9,000）。
- ✅ **已完成（第 392 轮）**：托盘 TR-01 高（关闭工作台不再退出）+ TR-02/03/04（status 通知切状态页、开机自启 OS 真值、失败可见）；message-kinds/ctx-injected spec 接入 test:renderer（40 个 selftest 全接线）。
- ✅ **已完成（第 393 轮）**：托盘 TR-05~09（无更新终态、未配置中台入口、OS 关闭教育、通知不可用降级、心跳三面一致），R392 托盘审计 **10/10** 全部收口；e2e 适配后 52/52、独立 48/48。
- ✅ **已完成（第 394 轮）**：客户端最终全矩阵 56/56 PASS（0 高 0 中）；FM-01~04 低项收口（行内删除确认 Esc 焦点缺陷修复后独立 36/36、e2e 52/52）。
- ✅ **已完成（第 396 轮）**：客户端安全边界审计 0 高；数据生命周期两条高修复（provider apiKey 掩码与保留/加密迁移、历史 500→游标分页 1000/1500 全可达），含真机 S9 round-trip 缺陷修复；独立 49/49、e2e 52/52。
- ✅ **已完成（第 397 轮）**：日志诚实性 DL-11~16（末行交付、权限分类、估算总数、字节游标、轮转清理）+ 会话持久化 DL-06/07（损坏行、写序回滚），并修复真机 i18n 查表缺口；独立 74/74、e2e 52/52。
- ✅ **已完成（第 398 轮）**：DL-17/19/20 上下文预算恢复+码点截断+二进制标记、DL-18 工作区 200 上限提示与排序后截断、DL-21 工作台配置热更新（含 admin-web 桥最小扩界）；独立 17/17、e2e 52/52、admin 39 测试。
- ✅ **已完成（第 399 轮）**：DL-10 深链窗口外自动分页（1000/1500 可达、过期清 pending）+ SEC-03/04 IPC 错误与路径脱敏；真机发现并修复三处深链回归；独立 68/68、e2e 52/52。
- ✅ **已完成（2026-12-14 · 数字员工 P2 第一批 + C4）**：迁移 233/234 落地 `business_object` / `work_item` / `resource_lease`（乐观锁、dedupe_key、状态机、单调 fencing），ADMIN API 11 条；C4 红队补 local-file 越权审计缺口与 D-11 派发闸（trigger / rollback / scheduler enqueue / recovery retry 四入口 + dispatch/broadcast 候选过滤，403 `PERSONAL_NODE_TASK_FORBIDDEN` + `node.dispatch.denied`），并把 fencing token 落进 `update_task` 的同一 UPDATE 谓词；真 PG + HTTP 15/15、P2 真 PG 98/98、OpenAPI 361 路径、`make check` 6/6、`check:precommit` 4/4。详见 [P2 任务书](plan/employee-business-object-lease-p2-tasks.md) 与 [AGENT_HANDOFF](AGENT_HANDOFF.md) 顶部。
- ✅ **已完成（2026-12-14 第 2 轮 · P2-C + P3-A + P3-UI + P1.5）**：P2-C 租约冲突只在 `employee_chat` 生成 strategy ask（wait/take_over/cancel），真 PG 16/16；P3-A 迁移 235 落 `employee.manager_id/grade`、org-tree/reports API 与 8 个管理链错误码（自环/环/深度≤3/并发双改），真 PG 26/26；中台员工详情新增「工作项」「组织」只读 Tab（25/25）；P1.5 设计锁文档落盘。OpenAPI 363 路径、错误码 499、`make check` 7/7、`check:precommit` 4/4。
- ✅ **已完成（2026-12-14 第 3 轮 · P3-B 主管审批链）**：迁移 236/237 落 `uq_employee_decision_lease_proposed` 与 `decided_by=manager`；`resolveByManager` + `resolve_subordinate_decision` 工具（L2 直接主管、审计 manager_employee_id）；P2-C 4 路并发只 1 条 proposed；中台「主管裁决」文案；真 PG 30/30、`make check` 7/7、`check:precommit` 4/4。
- ✅ **已完成（2026-12-14 第 4 轮 · P3-C 预算链）**：迁移 238 `budget_allocation` 四层预算树 + 逐层预留（可用额含 childrenSum）、结算/释放、5 错误码、6 ADMIN 路由；真 PG 11/11（20 并发 10 成功/10 409、祖父层不足 layer='employee' 全回滚）、`make check` 6/6、`check:precommit` 4/4、`check:migrations` 194/194、错误码 506、OpenAPI 368 路径。
- ✅ **已完成（2026-12-14 第 5 轮 · Phase 2 三层配额）**：迁移 239 `employee_quota_layer`（user/employee/node）+ 每层独立求值取最小 + startSession 四层闸门（含 nodeId/personal owner 校验）；10 并发 dailyRuns=3 恰好 3 成功/7 429；quota 28/28、desk 11/11、employee e2e 28/159、`make check` 6/6、`check:precommit` 4/4、迁移 195/195、错误码 510、OpenAPI 370。
- ✅ **已完成（2026-12-14 第 6 轮 · Phase 2 配额收尾 + 工作项预算接线）**：`remainingDailyRuns` 纳入 user/employee 层、`EmployeeQuotaRuleFieldsDto` 显式化；迁移 240 `work_item.budget_reservation_id` + 绑定端点；真 PG 8 suites/83、`make check` 7/7、precommit 4/4、迁移 196/196、错误码 511、OpenAPI 371。
- ✅ **已完成（2026-12-14 第 7 轮 · 四域记忆 role/task）**：role 岗位共享只读 + ADMIN 写入、task 线程级 TTL + owner 过滤，先过滤后召回；零新表/码/审计动作；memory 真 PG 7 suites/145、`make check` 6/6、precommit 4/4、迁移 196/196、OpenAPI 373。
- ✅ **已完成（2026-12-14 第 8 轮 · P1.5 工作项读模型第一批）**：WorkItemResponseDto 三名称字段批量回填，前端工作项 Tab 用真实名称 + acceptanceCriteria 摘要；组件 13/13、work-item 真 PG 45/45、make check 7/7。
- ✅ **已完成（2026-12-14 第 9 批 · 五切片并发）**：配额层管理 UI（10/10）、会话归档迁移 241 + API（17/17）、桌面 personal nodeId 入口（12 组 selftest）、工作项预算自动 reserve/settle + 成本事件迁移 242（7/7 + 回滚反证）、P4 编排任务书（ADR-049~053 缺口）；`make check` 15/15、precommit 4/4、迁移 198/198、错误码 514、OpenAPI 377。
- ✅ **已完成（2026-12-14 第 9 批 · 五切片并发）**：ADR-049~053 Accepted；P4-A 迁移 243~246（11 表/21 索引）+ 图 CRUD/run 只读，真 PG 34/34；P1.5 驾驶舱四面板；员工详情 role 记忆/归档 Tab；桌面 renderer 入口收敛；`make check` 14/14、precommit 4/4、迁移 202/202、错误码 523、OpenAPI 385。
- ✅ **已完成（2026-12-14 第 10 批 · P4-B/C + L4）**：P4-B 检查点原子写/fencing/fail-closed（真 PG 20）+ 节点 claim/start/recover/complete（真 PG 206）；P4-C 图列表/DAG/trace 只读（组件 20/20）；L4 真 Chromium + 真栈 2/2 且反假绿转红；`make check` 7/7、precommit 4/4、迁移 202/202、错误码 529、OpenAPI 391。
- ✅ **已完成（2026-12-14 第 11 批 · fork/join/干预 + 韧性 + 浏览器）**：fork 四层快照/预算整批回滚 + all/any/brain join + pause/retry/reassign/takeover（真 PG 12/12）；P4-D 韧性 E2E 4/4（app 重建续跑、trace 全链路、跨 run 隔离）；编排图真浏览器 1/1、P1.5 四档视口修复后 5/5；`make check` 7/7、precommit 4/4、错误码 534、接口 51 前缀/67 controller。
- ✅ **已完成（2026-12-14 第 12 批 · P4 生产缺口补齐）**：brain 裁决 adapter（真 PG 14/14）、生产 trace 写者（graph.start/fork/decision/join/graph.end 幂等 + 脱敏）、resume/cancel 干预（fencing + 预算释放 + 幂等）、P4-C 干预动作 UI、桌面「与员工对话」入口；orchestration 36 suites/346、韧性 E2E 4/4、employee e2e 28/159、`make check` 14/14、错误码 534、OpenAPI 400。
- ✅ **已完成（2026-12-14 第 13 批 · 回收/韧性/真机）**：跨 run 预算回收 + 孤儿清扫 cron（真 PG 10 suites/74）、真 SIGKILL 韧性 3/3（事务回滚 vs 已提交可续跑）、干预动作真浏览器 1/1 + 51 断言、其它管理页四档视口 69/69 断言（修复内滚/卡片/触控）、桌面真 Electron 5/5；并修掉 L4 暴露的 3 个干预 UI 闭环缺陷；`make check` 13/13、错误码 534、OpenAPI 400。
- ✅ **已完成（2026-12-15 第 14 批 · P4 收尾）**：非根 node_run 建行 API（真 PG 8/8）、pause 定向与租约释放 + 整 run 回收 + sweep 手动触发（真 PG 10/10）、干预 UI 改打节点级 pause、真浏览器 pause→resume 全链（1 passed/47 断言 + 反假绿）、干预抽屉键盘/焦点/a11y（组件 60/60）；orchestration 28 suites/225 tests、make check 7/7、OpenAPI 404 路径、52 前缀/68 controller。
- ✅ **已完成（2026-12-15 第 15 批 · 编排闭环）**：run 级批量 resume（真 PG 9/9）、dispatch worker 消费 queued + `POST /orchestration-sweeps/dispatch` + `ORCH_NODE_TRANSPORT` 端口（真 PG 12/12，含 resume/retry/并发 start 幂等闭环）、非根 node_run 建行 UI（组件 80/80）、en/暗色/键盘真浏览器 77/77 断言 + 反假绿、多进程并发回收 2 suites/7 tests；orchestration 33 suites/273 tests、OpenAPI 405 路径、52 前缀/69 controller。
- ✅ **已完成（2026-12-15 第 16 批 · P4-D 真传输与运营读面）**：agent 节点真传输 T1（`employee_run` 会话 + thread 锚点 + 条件绑定 + 队列入队；完成/失败/审批等待幂等回写 + reconciler 兜底与续租）真 PG + 真 Nest + 真 Redis/BullMQ **8/8**；run 级 pause/resume/cancel UI（门控 7 态矩阵、组件 102/102）；成本只读报表 `GET /employee-cost-events(+ /summary)` + `/employee-cost-report` 页面（真 PG 8/8、前端 12/12、零迁移零新错误码）；锁序 AB/BA 死锁与 `employee_node` 唯一键并发**真复现并修**（lock-order e2e 3/3）；orchestration+agent+employee 真 PG **233 suites / 2707 tests**、OpenAPI 407 路径、53 前缀/70 controller。
- ✅ **已完成（2026-12-15 第 17 批 · P4-D 传输扩展与桌面瘦身侦察）**：script/sop 节点 Task 传输（复用既有 Task create+trigger，`input_snapshot.taskId` 幂等锚点、`triggerSource=system` + `triggerContext` 携带 runId/nodeRunId/attempt/traceId、终态映射复用 completion 的条件写与 fencing）真 PG + 真 Nest **3 suites / 24 tests**；节点 SLA（`start` 同事务写 `sla_at`、超时只 `escalated` + 确定性 span，不释租约不动预算）；L4 真浏览器 run 级动作与成本报表（**58/58 + 40/40 断言**，合法窗口 5 行 / 20.0000 RU 与真 PG 逐分一致，反假绿 tautology 仍 exit 1）暴露并当场修掉三个真实缺陷（日期筛选点开整页崩溃、错误条不随语言热切换重译、`toQueryBound` 的 `to` 取当天零点导致「结束=今天」漏记录）+ 回归单测；桌面安装包瘦身任务书实测（macOS dmg 123.1MB ⇒「首装 ≤100MB」被证伪，推荐 playwright 移出首装 226→~131MB）。orchestration 单测 **40 suites / 374 tests**、admin-web **586 files / 4852 passed**、守卫链 **149/149**。
- ✅ **已完成（2026-12-15 第 18 批 · 三类剩余节点与运营闭环）**：`human_approval`/`wait_event` 落 `employee_decision` 审批单 + `await_approval` 检查点（节点保持 running），`merge_decision` 按 all/any/brain 裁决 + fail-closed 转人工，三类节点不再 `unsupported_node_type`；SLA 升级后的人工处置闭环（待处置视图 + takeover/cancel/resume + 通知复用既有 NotificationService，零迁移）；闸门自愈对账、干预语义对齐（cancel 收口未决单 / resume 续期 sla_at）、join 与裁决的短路取消语义统一为「只取消 running/queued」；闸门人工面 + 机器面（复用既有 API Key）与前端操作面；节点预算按会话用量换算 RU 并 clamp 到预留、余量退回；桌面去 `.map` + 收 locale（dmg 129,092,909→123,571,878 B）+ 运行时按需下载编排 + 体积硬闸。真 PG + 真 Nest e2e **9 spec / 75 tests**、orchestration 单测 **50 suites / 529 tests**、L4 真浏览器 **3 passed/33 断言 + 5 passed/31 断言**（含反假绿）、OpenAPI **412 路径 / 477 操作**、`check:response-schema` 447/465、接口地图 54 前缀/72 controller。
- **下一优先级**：桌面 T3b（runtime-manifest 产物 + zip 解包，之后才能关闭随包 playwright）→ 全节点终态后编排 run 的终态收束 → 红档路由门控的产品裁决 → 图级取消判据（edge 前驱）→ 真模型 opt-in 复验（含 settle 口径）；SEC-01 继续并行。

> 截至 2026-12-04，2.x 稳定化已推进到 **v2.4.0**：P1 的 TTFV 首次成功漏斗与北极星可运营体系（埋点 / 判据 / 数据 API / 看板 / 生产启用 / 四级验收 / CI 防复发）均已交付，完整证据见 [PROJECT-STATUS.md](archive/reports/project-status-r290-r475.md)。第4轮真机补验（中台 Chrome + 桌面 Electron 双端真机、P1 焦点归还返修、白屏量化归因）与 ADR 状态回写见 [AGENT_HANDOFF.md](AGENT_HANDOFF.md) 头部及 [ADR 索引](adr/README.md)。v2.4.0 新交付聚焦 CI 收敛（真机 e2e 接线守卫、develop 12 个失败 job 收口）、安全告警清零（glob/tar 19→0、Dependabot 可修项）、Windows 真机 e2e 与离线工作台基线，详见根 [CHANGELOG.md](../CHANGELOG.md) 的 [2.4.0] 段。

**v2.0.0（2026-10-30）交付了第一批「平台级」能力**：

- [x] **AI 接入注册表 + 按用途路由**：一个全局 provider 换成「注册表 + 按用途选模型」，视频理解独立路由；配套「录屏 → SOP 草稿」的交互式会话闭环。
- [x] **审批四眼原则**：Agent 会话发起人落库，可开关「申请人与审批人不得同一人」；审批单携带 `argsDigest`/`preview`，治「盲批」。
- [x] **产物上传/下载鉴权收口（SEC-1/2）**：上传默认只认 per-executor 令牌，下载默认拒 `?token=`；两个过渡开关默认关，用完即关。
- [x] **S3 日志存储服务端 MinIO → RustFS**（Apache-2.0），真实 put/get 已跑通。
- [x] **桌面执行器 1.10.x**：配置工作台 / 应用台账 / 历史执行台账三页改版 + 量化巡检工具。
- [x] **文档守卫成体系**：死链/孤儿/根目录洁癖、README 三语切片、指标名 ↔ 运行时注册表、SDK 文档真实性等进入 CI。

已完成（激活闭环阶段）：

- [x] 一条命令的隔离 demo：`./scripts/demo.sh`（自动 `.env.demo`、随机口令、Node + Python 执行器、seed、首跑校验）。
- [x] 5 个官方任务模板开箱即跑（内联 `glueSource` + 幂等迁移）。
- [x] 控制台「使用模板」直接实例化，不再卡在 entrypoint 必填。
- [x] 管理员密码重置脚本（pgcrypto bcrypt + 吊销会话），替换会锁死账号的旧文档。
- [x] 开发者叙事：README 首屏、竞品对比、适用/不适用、桌面 Agent 演示。
- [x] Linux X11 GUI 驱动 demo（`./scripts/demo-desktop-gui.sh`，Xvfb，无需 Docker/LLM）。
- [x] 桌面 Agent 端到端 demo（`./scripts/demo-desktop-agent.sh`：SOP → plan → GUI → 试跑 → acceptance → delivered）；默认 mock-plan，`ACF_LLM_*` 可接真实 provider，已用 `deepseek-v4.1-flash-1017` 跑通。
- [x] Headless 执行器 Agent 闭环（`scripts/demo-headless-agent.mjs`：真实 SOP 指派 → `AgentHost` → 中台 LLM relay → 试跑 → 验收 → completed）；真机暴露并修复了 agent-collab DTO 校验 400 与响应信封未拆两个阻断缺陷。
- [x] 多模态 relay：`/agent-collab/llm` 接受 text + `image_url`（http 或 inline `data:image/png;base64`）；runtime 默认把 GUI 截图 inline 附到下一轮（>1.5MB 才回落 `mediaBaseUrl`）。真模型已直接读出截图中的 `gui-demo-ok`。
- [x] 截图诊断闭环：`demo-desktop-agent-diagnose.sh` 先输入 wrong-token，真实模型看截图后清空并修正，2 轮/2 次试跑达到 delivered。
- [x] 中台 ops Agent：`demo-ops-agent.mjs` 在 `ops_watch` 会话里真实调用 `get_execution_stats` / `list_executions` / `get_execution` / `get_execution_logs` / `get_task`，给出可执行的失败归因与建议。
- [x] 瞬态 LLM 失败重试：中台 Agent 与执行器 `chatJson` 各重试一次（仅 transport/`ok:false`，无工具副作用）；selftest 覆盖“失败一次→成功”和“连续失败→如实报错”。
- [x] 中台 Agent 会话上下文注入 + `list_tasks` 紧凑投影：真模型实测 1 次工具调用完成 3 个任务统计（此前 context 被忽略、工具结果截断导致 7 次重复调用）。
- [x] 修复 GUI 截图格式：临时文件保留 `.png` 并校验 PNG 签名，不再把 PostScript 当 PNG。
- [x] **demo 启动回归修复**：compose P1-1 把执行器对外地址改为 `${VAR:?}` 必填后，
  `scripts/demo.sh` 没同步生成这两键 —— 干净机器上第一步就死在插值错误。
  现已补齐生成 + 旧 `.env.demo` 复用时就地回填，并加「compose 必填变量 ↔ demo 生成」
  通用守卫（`scripts/demo.selftest.sh`，覆盖 `docker-compose.yml` 里全部 `${VAR:?}`）。
- [x] **SDK 文档真实性守卫**（原 P0-2）：`scripts/check-sdk-docs-truthfulness.mjs` ——
  README / `docs/sdk-guide.md` 里任何用到 `ctx.` 的示例必须显式引入 SDK
  （`@autocodeflow/sdk` / `autoflow_sdk`），且必须写明「Glue 脚本不安装 requirements」；
  带 5 组负向夹具（无引入 / 无口径 / 错误口径会被抓，纯 Glue 脚本不误伤），已接 CI。
- [x] **SEC-07 沙箱真机验收（本机）**：默认 compose 的 Python glue 任务实测 `success`；
  secure overlay 实测 `TASK_SANDBOX=bwrap` + `seccomp:unconfined` 下 **bwrap 起不来时任务
  fail-closed（不降级）**。顺带补口运行期可诊断性：`executor-python` 现在把
  `bwrap: setting up uid map: Permission denied` 翻成「沙箱不可用…已 fail-closed」并归
  `sandbox_unavailable`（此前只报 `script_error` / 「退出码 1」，用户会去查脚本）。
  证据：[verify-2026-10-23-sec07-sandbox-failclosed.md](archive/verifies/verify-2026-10-23-sec07-sandbox-failclosed.md)。

## P0（正确性优先）

| 任务 | 为什么 | 验收 |
|---|---|---|
| **bwrap 文档口径收窄（✅ done，2026-10）** | 原「overlay 的文档前置条件目前是乐观口径」已不成立：`docs/deployment.md` bwrap 段已改成 opt-in（`docker-compose.secure.yml` 才置 `TASK_SANDBOX=bwrap`）+ 明确前置（宿主内核允许非特权 user namespaces，先跑 `bwrap-ok` 探针）+ 失败 fail-closed（`failureReason=sandbox_unavailable`，绝不静默降级） | 文档口径与 `docker-compose.secure.yml` 的 opt-in 现状一致（本轮已逐行核对 `deployment.md` bwrap 段） |
| **宿主 `bwrap-ok` 探针（⏳ 阻塞：需一台允许容器内 userns/mount 的宿主）** | 本机只验证了 fail-closed 一侧；且实测**放 seccomp:unconfined 不够**——默认、`+apparmor:unconfined`、`--privileged` 全都失败（`Failed to make / slave` / `setting up uid map`） | 找一台允许容器内 userns/mount 的宿主跑通 `bwrap-ok` 探针 + 一条 Python 任务成功 |
| **桌面 Agent 中台闭环（✅ 平台闭环已完成，剩 Windows 真机）** | 真实 provider 的 plan→GUI→trial→acceptance 已跑通；**中台 SOP 指派与 Agent 审批闭环均已落地**（指派：`apps/admin-api/src/modules/sop/sop.controller.ts` `@Post(":id/assign")` + `assignable-executors` 端点 + `SopsPage` 指派 Tab；审批：`OPEN-DECISIONS.md` 已结案首条，6 个提交）；**剩余**只有 Windows 真机〔2026-10-31 事实核查更正：原写「还缺中台 SOP 指派/审批」与代码相反；2026-11-22 复核：平台侧闭环已完成，无新增缺口〕 | 平台侧指派 → 澄清 → 审批 → 执行 → 验收全链已可用；待补 Windows 真机逐项验证；无 provider 时 mock-plan demo 仍可回归 |
| **Windows GUI 真机清单** | Windows 是桌面主战场；当前为 beta | focus/click/type/screenshot + 应用白名单在真实交互桌面逐项通过；锁屏/RDP 断开的边界写清楚 |

### 对照调研批次（2026-10-31 起 · 10 个开源项目）

> 调研与论证的全部产物在 `open_sourse/agent_talk/`（含每条候选的来源 `file:line`、
> 我方现状、明确不做、可机械验证的验收）。**这一批的价值一半在「推翻了什么」**：
> 对抗式复核排掉 6 条假缺口（Node 无沙箱 / 缺执行期 claim / 无 token 预算 /
> 缺 `X-Accel-Buffering` / 无批内并发 / 无能力收窄），反方论证另否决 2 条
> （命令前缀 DSL 在我方没有 argv 载体；审计「入队 vs 落盘」我们本就无队列）。

| 任务 | 为什么 | 状态 |
|---|---|---|
| **可执行代码源准入门** | 自动化会话可经 `create_task_from_template.overrides` 零审批把 `glueSource` 送到执行器——沙箱默认关闭的部署里等于执行器权限上的任意代码执行 | ✅ `db125558`（第⑦道闸，开关默认开） |
| **沙箱内存上限次序守卫** | 任务上限（2048MB）> 容器 `mem_limit`（1G）⇒ 任务级上限永不先触发，由内核 cgroup OOM 挑受害者（邻任务陪葬 + 归因丢失）；守卫上工即抓出 4 处真实反转 | ✅ `db125558`（守卫 + compose 768/512） |
| **SOP 正文供应链扫描** | 「发布权 = 间接指令注入权」此前只有人员权限层防守，内容层是空的 | ✅ `db125558`（默认 warn，block 需显式开） |
| **Agent 折叠摘要可回读** | 摘要不含 `toolCallId`，`get_tool_call_result` 存在但不可调用 ⇒ 模型只能重跑工具（副作用工具即重复执行） | ✅ `db125558`（并硬化「截断不切半截 id」） |
| **环境类失败不烧重试预算** | `sandbox_unavailable` 落 UNKNOWN ⇒ 默认「全部可重试」把预算烧在结构性不可能成功的失败上 | ✅ `db125558`（判据只在派发路径可达，已如实收窄） |
| **`recoverStaleExecutions` 的「不得覆盖更新工作」护栏** | 僵尸清扫是批量置态，缺「先证明没有更新的执行存在」这道护栏 ⇒ 可能覆盖新 run 的成果（**数据丢失档**） | ✅ `0084` 建 `execution_finalizations`（租约 + 收尾证据），清扫前先判定 |
| **provider 密钥走 SEC-02 信封** | ADR-028 已接受的「明文落 `system_configs`」，窄口径收窄的成本远低于将来做全量数据结构变更 | ✅ `ai.service.ts` 的 `enc:v1:` 信封（写时加密 / 读时双读，存量不回填） |
| **部署验证失败自动回滚** | 健康门失败只 `die`；而脚本自己记录过「回滚走错 mode 报假成功」的事故 | ✅ `deploy.sh` 的 `auto_rollback_on_verify_failure` + `scripts/deploy-rollback.selftest.sh`（37 条断言） |
| **依赖发布冷却 `min-release-age`** | 供应链：防止「刚发布的（可能被投毒的）版本」被立即采纳进锁文件 | ✅ `.npmrc` 设 `min-release-age=7`（只影响锁文件写入；`npm ci` 不受影响） |

**明确推迟（附前置条件）**：跨员工 / 跨租户的记忆分桶——private / role / team / task 四域
已交付（见上文「2026-12-14 第 7 轮 · 四域记忆 role/task」），未做的只剩跨员工、跨租户
分桶（需先解决多租户边界 + 跨会话注入不可撤销 + 与 append-only 审计对撞）；子 agent 委派
（`toolsForSessionKind` 派生会话即权限提升，且预算按会话维度会被摊薄）、命令前缀规则 DSL
（**我方 63 个工具全是 JSON 工具、无 argv 载体**，无落地表面）、上下文窗口由模型推导
（需先有真实 provider 的 token 实测样本——N5 实测本机 139 行 `tokensIn` 全为 0，零样本上建
「模型→窗口」表等于把猜测写进配置）、400 溢出后一次性重建（需先采样各 provider 的 400
响应体，误判会把确定性失败当可重建）。

**这一批的方法论**（值得后续沿用）：每个结论都配了红队——R2 复核首轮调研、R3.5 复核候选
建议、主会话复核实施结果。于是本批**最值钱的产出是「推翻了什么」**：R2 与 R3.5 一共排掉
**8 条假缺口**（Node 无沙箱 / 缺执行期 claim / 无 token 预算 / 缺 `X-Accel-Buffering` /
工具调用无批内并发 / 缺能力收窄 / 命令前缀 DSL / 审计「入队 vs 落盘」）——照首轮调研
直接实施会是 8 处重复造轮子。实施过程中另有 **6 处规格被证据推翻**（如「部署回滚会一次退
两版」「回调路径本就终态不重试」「加列被机械不变量否决」），全部回写进调研文档。

## P1（可运营 / 可分发）

- [x] ✅ **首次成功漏斗（已交付）**：记录 opt-in 的 TTFV（安装 → 首个成功执行），目标中位数 ≤10 分钟；demo 完成率。已落地迁移 0101/0102、opt-in 双闸 + HMAC 匿名 ID、三类 listener、真实口径脚本、北极星判据、数据 API、双口径看板、生产启用 runbook、四级验收（真浏览器 + 真后端）与 CI 防复发；证据见 [TTFV 埋点方案](plan/ttfv-funnel-instrumentation.md)、[北极星判据](plan/north-star-business-confirmed.md)、[生产启用 runbook](plan/north-star-enablement.md)、[PROJECT-STATUS.md](archive/reports/project-status-r290-r475.md)。
- [x] ✅ **3 个真实场景示例（已交付）**：每日报表导出、内网巡检、桌面数据填报；每个含代码、依赖、凭据占位、告警。已落地 [daily-report](../examples/daily-report/README.md)、[intranet-inspection](../examples/intranet-inspection/README.md)、[desktop-data-entry](../examples/desktop-data-entry/README.md)（各含代码 / `task.example.json` / README），有 `check:task-examples` 守卫 + 真跑验收。
- [x] ✅ **CLI / MCP 一行接入（已交付）**：`acf` 与 MCP 配置的复制即用片段；MCP 工具面实测 **63** 个（`test:mcp-tool-surface` 守卫对账，annotations 63/63），上手入口聚焦高频集合以减少 LLM 选择成本。已落地 [quickstart「一行接入」](quickstart.md)（展示 8 个高频工具）+ [sdk-guide](sdk-guide.md) 对齐 + `mcpServers.autocodeflow` JSON 片段。
- [x] ✅ **异常队列（已落地：统一队列 + 深链；收件箱处置按钮待产品裁决）**：stalled / escalated 已汇总进统一收件队列并给徽标与判据；escalated 小节在收件箱为**只读**（`READONLY_SECTIONS`，只给详情深链，无接管动作按钮）。节点级接管/暂停/改派只存在于编排干预面（intervention），与收件箱不是同一条路径；是否在收件箱补处置动作属产品口径，**待产品裁决**（OPEN-DECISIONS 暂无对应条目，需后续立项登记）。已落地 [AgentSessionsPage](../apps/admin-web/src/pages/AgentSessionsPage.tsx) / [InboxPage](../apps/admin-web/src/pages/InboxPage.tsx)。
- [ ] **安装包瘦身（部分兑现，详见 S4-2 与 `docs/plan/desktop-package-slimming.md`）**：桌面 locale 裁剪与 `.map` 不出包已落地（待提交），运行时按需下载编排的内核已写、接线未做；首装体积目标以实测基线为准（体积硬闸见 `check-desktop-installer-size.mjs`），旧「≤100MB」口径已被自家实测证伪。

## P2（三态：已交付 / 部分交付 / 未开始）

> 状态口径：**已交付** = 代码与守卫可对账；**部分交付** = 有组件、缺端点/接线；**未开始** = 仓内无实现。证据级别除注明外均为静态探查（读源码/守卫脚本，未跑真进程集成）。

| 条目 | 状态 | 事实与证据 | 备注 / 缺口 |
|---|---|---|---|
| 漏跑监控（misfire 落点对账） | **已交付** | `auditMissedFirePoints` 每 5 分钟扫描落点存在性对账（`scheduler.service.ts:1540`）；错失落点经 `recordCronSlotMissed` 落库计数（`:1608`、`:4311`） | — |
| 节点 SLA（写 / 扫 / 升级三段链） | **已交付** | 派发同事务写 `sla_at` → `orchestration/transport/sla-scan.util.ts` 扫描 → 超时只置 `escalated` 并确定性升级；证据见 2026-12-15 第 17/18 批记录 | 未跑真 PG e2e 复核三段时序 |
| 环境隔离（dev/staging/prod）与一键 promote | **部分交付** | 已有 staging compose override（`docker-compose.staging.yml`，资源减半 + debug 日志）；全仓 `promote` 命中仅记忆升格（`memory-promotion`）与部署 rollout，**无环境 promote 端点** | 多实例环境隔离、一键 promote 路由与接线未做 |
| 调度日历（calendar 排期 / 视图） | **未开始** | 全仓无调度日历功能命中；仅 `is-calendar-date` 日期校验装饰器（入参校验，非排期能力） | 待需求触发 |
| K8s / 容器执行器 | **未开始**（按需） | 仓内无 K8s 执行器实现 | 仅在有明确 design partner 需求时评估 |
| macOS GUI（桌面端 GUI 形态） | **未开始 / 待评估** | 桌面执行器当前即 macOS 形态；Windows 主线真机验证后再评估 GUI 扩展 | 跨平台 GUI 清单待 Windows 真机收口 |

## 明确不做（当前阶段）

- MCP 工具按准入判据新增，不按数量堆叠：每个新工具须回答「谁不用它会怎样 / 高频集合收益是什么」，当前实测 63 个（`test:mcp-tool-surface` 守卫对账）；端点数量同理，不为堆面而加端点。
- 把企业 SSO/HA 当开源卖点（保留能力，不做叙事主线）。
- 桌面 V2 渲染层重写（已回退过一次）。
- 覆盖率棘轮、i18n 全量迁移、微基准作为路线图主项——归入维护预算。

## 指标

**北极星**：每周产生「业务结果」的自动化运行数（有产物 / 有证据 / 被业务确认），按活跃实例统计。（判据与 TTFV 漏斗已落地，口径定义不变，见 [北极星判据](plan/north-star-business-confirmed.md) 与 [TTFV 埋点方案](plan/ttfv-funnel-instrumentation.md)。）

**先行指标**（接入状态如实标注；「未接入」= 仓内无采集脚本或未进 `metrics-health-collect`，不代表达标）：

| 先行指标 | 目标 | 采集接入现状 | 证据级别 / 缺口 |
|---|---|---|---|
| TTFV 中位数 | ≤10 分钟 | 脚本 `ttfv-real-metrics.mjs`（输出 `ttfv_minutes`）已存在；**未接入** `metrics-health-collect`，健康度判定也未纳入该口径 | 静态探查：脚本存在；未连库取数，真实中位数未复核 |
| 每周被指派到真实执行器并通过验收的 SOP 版本数 | SOP 主线先行动作指标 | **未接入**：无周版本计数脚本；`sop-success-rate.mjs` 只算成功率/接管率，复用同一 `sop_assignments` 数据源的版本口径尚未落地 | 静态探查；零新增埋点的口径待补 |
| 24h 激活率 | ≥60% | 本轮接入 `metrics-health-collect`：取 `ttfv-real-metrics.mjs` 输出的 `activation_24h`；无库 / 缺表记 `no_data`（met=false，不伪造达标） | 静态 + 脚本自检；真库样本未跑 |
| 模板 → 成功转化率 | ≥80% | **未接入**：`funnel_events`（迁移 0101）无模板归属字段（无 `template_id` / 来源模板列），任务实体也不回链模板；模板实例化未埋点漏斗，当前无法归因到模板 | 静态探查（表结构 + 任务实体）；需先补埋点再谈转化口径 |
| W4 实例留存 | ≥40% | 已接入 `w4-retention.mjs` → `metrics-health-collect` | 静态探查；真库样本未跑 |
| 桌面 SOP 成功率 / 人工接管率 | 成功率 ≥90% / 接管率 ≤10% | 已接入 `sop-success-rate.mjs` → `metrics-health-collect`；**CI 产数待接**（采集脚本在，CI 调度 / 看板未挂） | 静态探查 |
| 社区：star / fork / 外部 contributor / issue 响应时间 | — | **未接入**：外部数据，非本仓采集面；需外部来源（平台 API）另行汇总 | 静态探查 |

## 参考实现（只借鉴语义，不引入依赖）

这些项目的 loop / 终止 / 结构化输出实现被用来校准本仓的语义，但**没有**把它们的
运行时依赖引入执行器或 admin-api：

- [Vercel AI SDK `stopWhen` / `maxSteps`](https://github.com/vercel/ai/blob/main/packages/ai/src/generate-text/stop-condition.ts)：
  工具循环必须有可组合的停止条件；本仓对应 `gates.ts` 的迭代/试跑/墙钟闸门。
- [OpenAI Agents SDK](https://github.com/openai/openai-agents-python)：`MaxTurnsExceeded`
  与协议错误分类；本仓对应 `AgentRuntimeService` 的预算终态、`AgentLoopResult.stopReason`。
- [LangGraph `recursion_limit`](https://langchain-ai.github.io/langgraph/)：图执行的硬上限；
  本仓对应 `maxIterations` + 墙钟，不允许无限自我续跑。
- [LangChain `AgentExecutor`](https://python.langchain.com/docs/modules/agents/)：
  `max_iterations` / `early_stopping_method`；本仓对应澄清/升级终态，不静默重试。
- Vercel AI SDK `generateObject` 的 schema 失败处理：本仓 `runtime.ts` 的 `chatJson`
  在首次非 JSON 时带修复指令重试一次，仍失败则如实 `error`，不猜测语义。

结论：**保留自有的 DB 状态机、审批、审计与执行闸门；只借鉴终止条件、结构化输出
修复、重试与上下文压缩的语义。**

## 贡献

- 先跑 `./scripts/demo.sh`，再挑一个 P0/P1 任务开 issue。
- 每个 PR 必须说明：**用户证据、成功指标、不做的后果**。
- 代码规范、测试与提交约定见 [CONTRIBUTING.md](../CONTRIBUTING.md) 与 [development.md](development.md)。
