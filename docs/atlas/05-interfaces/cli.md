# CLI 命令地图（acf，145 个子命令）
> 所属: docs/atlas/05-interfaces · 最后核对: 2026-12-27 · 对应代码: packages/acf-cli/src（index.ts + commands/ 44+ 个文件；含 `check-cli-doc` 统计口径 145 个子命令与完整叶节点 161 可调用动作）

## 怎么连

- 包 `@autocodeflow/cli`，bin 名 **`acf`**（`packages/acf-cli`：`npm run build` 后全局 link 或 `npx` 调用）。
- 目标是 admin-api 的 REST（同 [rest-api.md](rest-api.md)），默认 `http://localhost:3105`。

## 配置与鉴权

| 方式 | 说明 |
|---|---|
| `acf login --url … --user … --password …` | 交互登录，access+refresh token 存本地 conf（projectName `acf-cli`），文件 0600（SEC-NEW-4）；TOTP 账号加 `--code <6位码>` |
| `acf config set-url <url>` / `set-token <token>` / `show` | 手工维护配置 |
| 环境变量 `ACF_API_URL` / `ACF_TOKEN` / `ACF_REFRESH_TOKEN` | 每次调用注入，**不落盘**——CI/cron 推荐方式 |
| 全局选项 `--api-url <url>` / `--token <token>` | 单次覆盖（preAction 写回 env） |

优先级：CLI 选项 > 环境变量 > conf 存储。CLI 不持有 executor token；执行器面操作不在命令范围内。

## 命令地图（按命令域分组，共 145 个子命令）

### login / config（6）

| 命令 | 作用 | 关键选项 |
|---|---|---|
| `acf login` | 登录并保存凭证 | `--url` `--user` `--password` `--code`（TOTP） |
| `acf whoami` | 打印当前凭据的身份与角色（开工前自检 ADMIN-only 面） | `--json` |
| `acf logout` | 服务端吊销会话 + 清本地凭据（**先吊销再清**，顺序见源码注释） | — |
| `acf config show` | 查看当前配置 | — |
| `acf config set-url <url>` | 设置 API 基地址 | — |
| `acf config set-token <token>` | 直接写入 token（提示优先 login/ACF_TOKEN） | — |

> **无人值守语义（2026-10-08 建立，2026-10-27 校正清单，2026-11-20 R289 补齐 `deploy stop`）**：以下命令的**破坏性动作**都有确认门 ——
> `app delete` / `app upgrade-all`(all) / `task delete` / `task batch delete` /
> `task kill` / `task webhook enable·rotate·disable` / `apikey revoke` /
> `deploy stop` / `deploy remove` / `executor rotate`；**stdin 非 TTY 时缺 `-y/--yes` 以退出码 2 拒绝**
> （既不静默放行也不静默取消）。
>
> 按后果分类、**刻意不加门**的（避免把自动化拖笨）：`task rollback`（每次写入都落版本
> 快照、可再回滚）、`executor offline`（不打断在跑任务，执行器下次心跳即自愈）、
> `task webhook status` 与 `app upgrade-all --strategy canary`（只读 / 小步放量）。
>
> `login` 在非交互下不会对地址/用户名/密码发问，缺 `--user` 或 `ACF_PASSWORD` 时
> 同样以 2 报可操作错误。

### task（23）— commands/tasks.ts

| 命令 | 作用 | 关键选项 |
|---|---|---|
| `task list` | 任务列表 | `-s/--status` `-k/--keyword`（仅 name）`--search <kw>`（name OR description，走 `q` 参数）`-p/-n` 分页 `--json` |
| `task get <id>` | 任务详情 | `--json` |
| `task create` | 创建任务（JSON 体） | `--body <json>`/`--file`；`--executor <id>` 钉扎（与 broadcast 互斥）。**后端 `CreateTaskDto` 无 `version` 字段**（要版本用 `currentVersion`），示例 payload 已按此修正——`forbidNonWhitelisted` 下多一个 `version` 必 400。`body.params` 注入为 `AUTOFLOW_<KEY>` 环境变量（字符串**裸值**，数字/布尔/容器为 JSON 字面量；需要精确类型读 `AUTOFLOW_PARAMS_JSON`，协议 v5 起） |
| `task update <id>` | 更新任务 | `--body`/`--file`；`--executor <id>`；`--body {"executorId":null}` 清除钉扎 |
| `task delete <id>` | 删除（强杀运行中执行） | `-y/--yes` 跳过确认（**非交互必传**，否则码 2） |
| `task trigger <id>` | 触发执行（立即返回 execution id；`--wait` 轮询到终态，失败终态/超时退出码 1） | `--wait` `--wait-timeout <s>` `--params <json>`（按 run 覆盖任务默认参数）`--json`。**`--json --wait` 下 stdout 只出最终 execution 对象**（失败详情走 stderr），保证可解析 |
| `task executions <id>` | 近期执行列表 | `-n/--limit` `--json` |
| `task logs <execId>` | 日志行分页 | `-f/--from-line` `-n/--limit`(≤2000) `--tail <n>` `--json` |
| `task analyze <taskId> <execId>` | AI 失败分析 | — |
| `task suggest-schedule <id>` | AI 建议 cron | — |
| `task stats <id>` | 执行统计 | `--json` |
| `task versions <id>` | 版本历史 | `--json` |
| `task rollback <id>` | 版本回滚 | `--version <versionId>`（根命令不注册 --version，该选项不被劫持） |
| `task compare <id> <v1> <v2>` | 版本 diff | `--json` |
| `task pause <id>` / `resume <id>` | 暂停/恢复调度 | — |
| `task kill <taskId> <execId>` | 强杀执行（KILLED 是终态，无法恢复） | `-y, --yes`（非交互缺则码 2） |
| `task export <id>` / `import <file>` | 定义导出/导入（`-`=stdin；导入后默认 paused） | `-o <file>` |
| `task batch trigger\|pause\|resume\|delete` | 批量动作（≤500 个） | `--ids id1,id2` 或 positional；**`delete` 需 `-y/--yes`**（非交互缺则码 2），其余 action 无门 |
| `task webhook enable\|rotate\|disable\|status <id>` | 入站 webhook（HMAC；secret 只回显一次） | `-y, --yes`（仅 enable/rotate/disable；`status` 只读无门） |
| `task glue <id>` | 在线更新 GLUE 脚本 | `-f <file>`/`--stdin` `--language python\|javascript\|shell` |
| `task lint <file>` | 本地语法检查 glue 脚本（js/mjs/cjs/py/sh，不执行） | `--language <lang>` 覆盖自动识别；源码经 **stdin** 传给解释器（Windows 路径反斜杠不再被 bash/python 吃掉）；解释器缺失 → 码 2（环境问题，区别于语法错的码 1） |

### app（14）— commands/apps.ts

| 命令 | 作用 | 关键选项 |
|---|---|---|
| `app list` / `get <id>` | 列表/详情 | `--json` |
| `app create` / `update <id>` | 创建/更新（JSON 体；必填 name/version/runtime；不支持改名） | `--body <json>`/`--file`（`--json <body>` 是过渡期弃用别名） |
| `app delete <id>` | 删除 | `-y` |
| `app analyze <id>` | AI 健康分析 | — |
| `app deploy <id>` | 部署到执行器（`--executor` 缺省=自动选最低负载）。**缺省 `-m scheduled`（仅部署、中台/定时触发）**；显式 `once`/`daemon` 会立刻启动入口脚本（CLI 发请求前黄色预警）；`deploy-only` 是 scheduled 的自解释别名 | `-e/--executor` `-m/--run-mode once\|daemon\|scheduled\|deploy-only` `--env '{"K":"v"}'` `--start-command <cmd>` |
| `app deployments [appId]` | 部署列表 | `-p/-n` `--json` |
| `app versions <id>` | 应用版本历史（过渡期 legacy alias） | `--json` |
| `app releases <appId>` | **DEP-01 统一发布追溯**：版本 × 最近部署（状态/次数/执行器/runMode/触发方式）；后端信封的 `truncated=true`（synthetic 聚合到 5000 行上限被截）时表格后打截断 warn，并列出「被截但仍有设备保留」的版本号（超 10 个折叠计数，与前端同口径） | `-p/-n`（上限 200）`--json`（信封原样透传 `truncated`/`retainedButTruncated`） |
| `app upload <zip>` | multipart 上传应用包（按名称 upsert；`.zip` 校验在服务端） | `--name`（必填）`--runtime` `--version <v>`（**不被根 --version 劫持**）`--json` |
| `app upgrade-all <appId>` | 全量/灰度滚动升级（受理≠完成，异步推进） | `--strategy all\|canary` `--percentage <n>` `--version <v>`（定向灰度/渐进回滚）；**`all`（缺省）需 `-y/--yes`**（动全量，非交互缺则码 2），canary 无门 |
| `app set-current-version <appId> <versionId>` | **R1/4.2 回滚拆分·动作一**：只切中台当前版本指针，不碰任何设备（可对 stopped/离线版本执行；幂等） | `--json` |
| `app deploy-version <appId> <versionId>` | **R1/4.2 回滚拆分·动作二**：按执行器点名下发指定版本（缺省=全部 RUNNING 行；无部署行/不可下发执行器进 skipped 明细不报错） | `--executors <id1,id2>`（逗号分隔；**没有** `-e/--executor`，重复传只取最后一个值）`--json` |
| `app deploy <id>` | 部署到执行器 | `--env <json>` 坏 JSON → 码 2（本地 payload，请求不发出） |

### executor（4）— commands/executors.ts

| 命令 | 作用 | 关键选项 |
|---|---|---|
| `executor list` | 执行器列表 | `--json` |
| `executor get <id>` | 详情（配置/状态/指标） | `--json` |
| `executor rotate <nameOrId>` | 轮换 token（ADMIN；新 token 只显示一次） | `--reason`（≤200 字符入审计）；**需 `-y/--yes`**（不可逆且 token 只回显一次） |
| `executor offline <nameOrId>` | 标记离线（ADMIN；不打断运行中任务，用于崩溃残留） | — |

### deploy（4）— commands/deploy.ts

| 命令 | 作用 |
|---|---|
| `deploy list [appId]` | 部署列表（与 `acf app deployments` 同源同契约；部署列表挂 app 组下，此处补可发现入口） |
| `deploy upgrade <deploymentId>` | overlay 升级拉最新应用版本 |
| `deploy stop <deploymentId> -y` | 停止运行中的部署（非交互必传 `-y/--yes`，否则退出码 2） |
| `deploy remove <deploymentId> -y` | 删除**已终结**的部署记录（failed/stopped；在途/运行/待审批 409——先 stop，或走 approval reject/cancel）；非交互必传 `-y` |

### approval（4）— commands/approval.ts

| 命令 | 作用 | 关键选项 |
|---|---|---|
| `approval list` | 待审批待办队列（ADMIN） | `--status pending\|approved\|rejected\|cancelled` `--application <id>` `--json` |
| `approval approve <deploymentId>` | 批准并派发（第二人规则：审批者≠提交者） | `--note`（≤200，映射 reason） |
| `approval reject <deploymentId>` | 拒绝（行落 FAILED，不派发） | `--note` |
| `approval cancel <deploymentId>` | 提交者撤回自己的请求 | — |

### apikey（3）— commands/apikeys.ts

| 命令 | 作用 | 关键选项 |
|---|---|---|
| `apikey create` | 创建限权 API Key（明文只回显一次） | `--name` `--scope readonly\|trigger\|manage` `--expires <days>` |
| `apikey list` | 脱敏列表 | `--json` |
| `apikey revoke <id>` | 吊销 | — |

### project（2）与 sop（4）与 agent（7）

| 命令 | 作用 | 关键选项 |
|---|---|---|
| `project list` / `project members <id>` | 项目列表 / 成员 | — |
| `sop list` / `sop show <sopId>` | SOP 列表 / 详情 | `--status` `-p/-n` `--json` |
| `sop validate <file>` / `sop pull <slug>` | 本地校验声明式 SOP / 拉取 SOP 定义到本地 | `--slug` `--expected-hash` `-o/--output` `--json` |
| `agent sessions` | Agent 会话列表 | `--kind` `--status` `-p/-n` `--json` |
| `agent export <sessionId>` / `agent open <sessionId>` | 导出会话 Markdown 或在浏览器打开 | `-f/--format` `-o/--output` `--json` |
| `agent kill-switch status\|pause\|resume` | 紧急熔断开关状态查询、立即触发与恢复（ADMIN） | `--project` `--json` |

### audit（1）与 exec（1）

| 命令 | 作用 | 关键选项 |
|---|---|---|
| `audit list` | 审计日志（倒序） | `--action` `--resource` `--user-id` `--username` `--start-time/--end-time`(ISO) `-p/-n`(≤100) |
| `exec tail <execId>` | **SSE 实时跟随日志**（终态执行则打印日志退出） | `--json` 输出原始行 JSON |

### mutex（4）— commands/mutex.ts

| 命令 | 作用 | 关键选项 |
|---|---|---|
| `mutex list` | 互斥组列表（控制台应用表单下拉同源） | `--json` |
| `mutex create` | 建互斥组（ADMIN） | `--name`（唯一，≤64）`--max-concurrent` `--scope device\|global` `--description` |
| `mutex update <id>` | 改互斥组（ADMIN） | 同 create 的四个可选项 |
| `mutex delete <id>` | 删互斥组（ADMIN）；挂着的应用会变「未分组」，仍有应用挂载时 409，需 `--force` | `--force` |

> **曾漏记**：`acf mutex` 自命令注册起（`index.ts` 的 `program.addCommand(mutexCommand())`）就一直存在于 CLI，
> 但命令地图里**没有这一节** —— 文档读者会以为没有互斥组的管理入口。R69 补入。

### artifact（3）— commands/artifact.ts

| 命令 | 作用 | 关键选项 |
|---|---|---|
| `acf artifact list` | 列出产物（可按执行过滤） | `--execution` |
| `acf artifact preview <execId> <name>` | 通过有界 preview 端点读取文本预览（图片/二进制仅元信息） | `--max-bytes` |
| `acf artifact download <execId> <name>` | 下载产物原文件（保留 SHA-256 校验头） | `-o/--output` |

### template（2）— commands/template.ts

| 命令 | 作用 | 关键选项 |
|---|---|---|
| `acf template list` | 列出任务模板 | `--json` |
| `acf template use <id>` | 用模板实例化任务 | `--name` `--body '<json>'` |

### employee（8）— commands/employee.ts

| 命令 | 作用 | 关键选项 |
|---|---|---|
| `acf employee list` | 我的可用数字员工（grant 门控）；`--directory` 改列已发布目录 | `--directory` `-q/--query`（仅目录，≤100）`-p/-n` 分页 `--json` |
| `acf employee chat <employeeId> <message...>` | 向已授权员工开新会话派活 | `--title`（≤120）`--json` |
| `acf employee ask <employeeId> [message...]` | 派活并（可选）经 SSE 实时流式收回复；无消息时读管道 stdin | `--stream` `--session <id>` `--file <path>`（可重复 ≤32KB）`--plan` `--json` |
| `acf employee sessions <employeeId>` | 与该员工的会话历史（新→旧） | `-p/-n` 分页 `--json` |
| `acf employee board <employeeId>` | 员工任务板工作事实（只读） | `-p/-n` 分页 `--json` |
| `acf employee approvals` | 待审批工具调用队列（服务端当前 ADMIN-only） | `--limit` `--json` |
| `acf employee approve <sessionId> <approvalKey>` | 批准一条待审批工具调用 | 见 `acf employee approve --help` |
| `acf employee deny <sessionId> <approvalKey>` | 拒绝一条待审批工具调用 | 见 `acf employee deny --help` |

### mcp-hub（2）— commands/mcp-hub.ts（Wave 57）

| 命令 | 作用 | 关键选项 |
|---|---|---|
| `acf mcp-hub list` | 列出工作区托管虚拟 MCP Hub 端点与聚合工具计数 | `--project` `--enabled` `--disabled` `--json` |
| `acf mcp-hub inspect <slug>` | 查看指定虚拟 MCP Hub 端点的聚合工具清单（支持关键词过滤） | `-q/--query` `--json` |

### roundtable（3）— commands/roundtable.ts（Wave 57）

| 命令 | 作用 | 关键选项 |
|---|---|---|
| `acf roundtable list` | 列出多智能体圆桌讨论会话 | `--status` `--project` `--mode` `--limit` `--json` |
| `acf roundtable show <id>` | 查看圆桌讨论详情、参与者与发言轮次 | `--json` |
| `acf roundtable conclude <id>` | 结束指定圆桌讨论并输出/导出最终纪要 | `-o/--out` `--note` `--json` |

### doctor（1）— commands/doctor.ts（Wave 55/57）

| 命令 | 作用 | 关键选项 |
|---|---|---|
| `acf doctor` | 零 LLM 消耗只读控制面 7 域自检（支持 `--fix` 自愈清理） | `--checks` `--fix` `--actions` `--ttl-hours` `--dry-run` `-y/--yes` `--json` |
| `acf doctor bundle` | 导出一致别名脱敏诊断归档包并校验 SHA-256（Wave 57） | `--checks` `--limit` `-o/--out` `--json` |

### chaos（1）— commands/chaos.ts

| 命令 | 作用 | 关键选项 |
|---|---|---|
| `acf chaos llm-failover` | 多 Provider LLM 故障演练只读容灾模拟（ADMIN） | `--disable-provider` `--rate-limit-model` `--fail-on-outage` `--json` |

### delivery（4）— commands/delivery.ts

| 命令 | 作用 | 关键选项 |
|---|---|---|
| `acf delivery summary` | 出站投递健康汇总（Webhook/Outbox/通知/IM/A2A） | `--hours` `--json` |
| `acf delivery failures` | 投递失败与死信明细分页查询 | `--source` `--channel` `--endpoint` `--status-code` `--hours` `-p/-n` `--json` |
| `acf delivery endpoints` | 按目标端点聚合的投递健康度与熔断状态 | `--hours` `--json` |
| `acf delivery replay <ids...>` | 批量重放指定失败投递记录 | `--json` |

### evidence（3）— commands/evidence.ts

| 命令 | 作用 | 关键选项 |
|---|---|---|
| `acf evidence list` | 列出合规证据包 | `--scope` `--scope-id` `--status` `-q/--keyword` `-p/-n` `--json` |
| `acf evidence create` | 打包生成不可篡改合规证据包 | `--retention-days` `--retention-until` `--json` |
| `acf evidence verify <id>` | 只读校验合规证据包 SHA-256 完整性 | `--json` |

### gateway（1）— commands/gateway.ts

| 命令 | 作用 | 关键选项 |
|---|---|---|
| `acf gateway dry-run` | LLM 网关路由与凭据池干跑预检 | `--key-id` `--tokens` `--max-tokens` `--vision` `--tools` `--sticky-key` `--json` |

### incident（3）— commands/incident.ts

| 命令 | 作用 | 关键选项 |
|---|---|---|
| `acf incident list` | 列出事件战情室记录 | `--status` `--severity` `--project` `--limit` `--json` |
| `acf incident create` | 新建事件战情室工单 | `--severity` `--execution` `--summary` `--project` `--json` |
| `acf incident postmortem <id>` | 导出事件复盘报告 | `-o/--out` `--json` |

### maintenance（3）— commands/maintenance.ts

| 命令 | 作用 | 关键选项 |
|---|---|---|
| `acf maintenance list` | 列出维护窗口与发布冻结策略 | `--project` `--mode` `--schedule-type` `--enabled` `--disabled` `-q/--search` `-p/-n` `--json` |
| `acf maintenance active` | 评估当前时刻生效的维护窗口 | `--project` `--tags` `--json` |
| `acf maintenance calendar` | 未来维护窗口日历视图 | `--project` `--json` |

### mcp（5）— commands/mcp.ts

| 命令 | 作用 | 关键选项 |
|---|---|---|
| `acf mcp probe [serverId]` | 主动探测托管外部 MCP 服务器健康与工具漂移 | `--json` |
| `acf mcp tools` | 检索外部 MCP 服务器缓存工具清单 | `-q/--query` `--server` `--limit` `--read-only` `--json` |
| `acf mcp oauth-status <id>` | 查询外部 MCP 服务器 OAuth 授权状态 | `--json` |
| `acf mcp oauth-start <id>` | 启动外部 MCP 服务器 OAuth 授权流程 | `--redirect-uri` `--scopes` `--resource` `--json` |
| `acf mcp oauth-revoke <id>` | 吊销外部 MCP 服务器 OAuth 令牌 | `-y/--yes` `--json` |

### orch（4）— commands/orchestration.ts

| 命令 | 作用 | 关键选项 |
|---|---|---|
| `acf orch list` | 列出多智能体编排图 | `-p/-n` `--json` |
| `acf orch export <graphId>` | 导出编排图定义 | `-o/--output` `--json` |
| `acf orch validate <file>` | 离线校验本地编排图定义文件 | `--json` |
| `acf orch status <runId>` | 查询编排运行实例状态 | `--json` |

### pack（2）— commands/pack.ts

| 命令 | 作用 | 关键选项 |
|---|---|---|
| `acf pack list` | 列出可安装 Runbook 模板包目录 | `--category` `-q/--search` `--json` |
| `acf pack install <slug>` | 安装（或 `--dry-run` 预演）Runbook 模板包 | `--dry-run` `--project` `--acknowledge-risk` `--collision-strategy` `--slug-prefix` `-P/--param` `--json` |

### policy（1）— commands/policy.ts

| 命令 | 作用 | 关键选项 |
|---|---|---|
| `acf policy explain` | 7 层治理策略只读溯源解释（ADMIN） | `--tool` `--command` `--path` `--host` `--employee` `--project` `--session` `--executor` `--mcp-server` `--file-mode` `--capability` `--sample-text` |

### profile（5）— commands/profile.ts

| 命令 | 作用 | 关键选项 |
|---|---|---|
| `acf profile list` | 列出本地 CLI 多环境配置档案 | `--json` |
| `acf profile add <name>` | 新增或导入环境配置档案 | `-u/--url` `--auth-mode` `--token-hint` `--api-key` `--token` `--project` `--from-current` `--use` `--json` |
| `acf profile use <name>` | 切换当前活动配置档案 | `--json` |
| `acf profile show [name]` | 查看脱敏配置档案详情 | `--json` |
| `acf profile remove <name>` | 删除本地配置档案 | `--json` |

### replay（2）— commands/replay.ts

| 命令 | 作用 | 关键选项 |
|---|---|---|
| `acf replay export <executionId>` | 导出执行回放夹具包 | `-o/--out` `--json` |
| `acf replay verify <fixtureFile>` | 在本地离线/在线策略下校验回放夹具 | `--offline` `--deny-tool` `--approval-tool` `--json` |

### snippets（2）— commands/snippets.ts

| 命令 | 作用 | 关键选项 |
|---|---|---|
| `acf snippets list` | 分页检索企业提示词片段库 | `--scope` `-q/--query` `--category` `--slash` `-p/-n` `--json` |
| `acf snippets render <id>` | 渲染参数化提示词片段 | `--var` `--json` |

### subscriptions（2）— commands/subscriptions.ts

| 命令 | 作用 | 关键选项 |
|---|---|---|
| `acf subscriptions health [id]` | 查看事件订阅投递健康度与 24h 成功率 | `--status` `--event-type` `--json` |
| `acf subscriptions replay-all <id>` | 批量重放指定事件订阅失败投递 | `--json` |

### trigger（1）— commands/trigger.ts

| 命令 | 作用 | 关键选项 |
|---|---|---|
| `acf trigger` | 投递签名入站触发器事件（支持本地 spool 离线暂存） | `--idempotency-key` `--source` `--event-type` `--secret` `--spool` `--queue-only` `--spool-dir` `--json` |
| `acf trigger flush` | 刷新并重投本地离线 spool 队列中的触发事件 | `--spool-dir` `--retry-failed` `--limit` `--max-attempts` |

### briefing（3）— commands/wave48-ops.ts

| 命令 | 作用 | 关键选项 |
|---|---|---|
| `acf briefing` | 获取管理员运营值班简报（同文件亦导出 `exec-diff`、`arena`、`employee-preflight`） | `--hours` `--markdown` `--lang` `--json` |
| `acf session-share create\|list\|revoke <id>` | 创建、列出或立即吊销 Agent 会话脱敏快照分享链接（3 个子命令） | `--json` |

### drift（2）— commands/drift.ts（Wave 58）

| 命令 | 作用 | 关键选项 |
|---|---|---|
| `acf drift check` | 运行 6 维控制面配置漂移与执行器偏斜实时审计（支持保存基线文件与 CI 门禁） | `-o/--out` `--fail-on-drift` `--json` |
| `acf drift compare` | 对比已保存的基线漂移快照与当前在线控制面或另一份快照，识别回归与配置形状差异 | `--baseline` `--current` `--baseline-label` `--current-label` `--fail-on-regression` `--json` |

### shift（2）— commands/shift.ts（Wave 58）

| 命令 | 作用 | 关键选项 |
|---|---|---|
| `acf shift coverage` | 查看 7×24 周值班覆盖矩阵、空窗期、重叠段与员工周工时负载 | `--project` `--timezone` `--role-slot` `--json` |
| `acf shift handoff` | 生成值班交接简报并在落盘/输出前使用常时 `timingSafeEqual` 校验 `contentSha256` | `--incoming` `--outgoing` `--project` `--hours` `--role-slot` `--note` `-o/--out` `--persist` `--json` |

### trace（3）— commands/trace.ts（Wave 58）

| 命令 | 作用 | 关键选项 |
|---|---|---|
| `acf trace list` | 列出控制面遥测环形缓冲区中记录的 GenAI OpenTelemetry Trace | `--model` `--system` `--operation` `--status` `--session` `--limit` `--json` |
| `acf trace show <traceId>` | 查看指定 GenAI Trace 的 Span 瀑布图、关键路径、Token 明细与费用 | `--json` |
| `acf trace export` | 导出 OTLP/JSON Trace 并使用常时 `timingSafeEqual` 校验规范化 `payloadSha256` | `-o/--out` `--trace` `--limit` `--include-sample` `--json` |

### profile-session — commands/profile-session.ts（Wave 58，单叶根命令）

| 命令 | 作用 | 关键选项 |
|---|---|---|
| `acf profile-session <sessionId>` | 剖析 Agent 会话执行火焰图、工具耗时瓶颈、Token 曲线与优化建议（支持导出脱敏 Markdown 并常时校验 `profileSha256` / `markdownSha256`） | `--export` `-o/--out` `--json` |

## 常见坑

1. `task trigger` 默认**不**等待（立即返回执行 id）；需要等终态并拿退出码时加 `--wait`（失败终态/超时退出码 1），超时上限 `--wait-timeout <s>`。
2. `task logs` 单次 ≤2000 行，超大输出用 `--from-line` 分页；实时场景用 `exec tail`（走 `/logs/stream` SSE）。
3. `executor rotate` 结果只显示一次，丢失只能再 rotate。
4. `app deploy` 缺省 `scheduled`（仅部署、中台触发）；显式 `once`/`daemon` 会**立刻启动入口脚本**（CLI 发请求前打预警）——批处理脚本请用 scheduled，避免部署即跑与后续 trigger 双跑。
5. `task create` 的 `body.params` 注入为 `AUTOFLOW_<KEY>` 环境变量：**字符串是裸值**（`"nightly"` → `AUTOFLOW_TARGET=nightly`，不加引号），数字/布尔/容器为 JSON 字面量（`3`/`true`/`["a",1]`）。需要精确类型时读 `AUTOFLOW_PARAMS_JSON`（协议 v5 起注入）。⚠️ 2026-10-02~10-14 的 A-11 执行器会给字符串加首尾引号，该行为已在 v5 修复。
6. CI 中用 `ACF_TOKEN` 注入凭据而非 `set-token` 落盘。API Key（`acf_…`）**可以直接给 `acf` 用**：`ACF_API_URL=… ACF_TOKEN=acf_… acf task list`（scope 决定能跑哪些子命令：readonly=只读、trigger=+单任务触发、manage=+其余写面）。两条边界：① `/api-keys`、`auth`、`users`、`config` 是 **JWT-only 面**——`acf login`、`acf apikey …`、`acf config …` 用 API Key 会 401（`API_KEY_JWT_ONLY_SURFACE`）；② CLI 在 401 时会尝试用 refresh token 续期，纯 API Key 场景没有 refresh token，失败会清掉**本地已保存**的登录态（env 注入的 `ACF_TOKEN` 不受影响）。

## 相关文档

- [../02-packages/acf-cli.md](../02-packages/acf-cli.md) — 包实现与测试
- [rest-api.md](rest-api.md) — 命令背后的端点 · [README.md](README.md) — 鉴权速查
- [../01-apps/admin-api/modules/audit.md](../01-apps/admin-api/modules/audit.md) — 审计查询白名单语义
