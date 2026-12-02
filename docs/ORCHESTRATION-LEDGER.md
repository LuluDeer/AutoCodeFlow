# 开发编排台账（Mac 主战场 · 持续轮次）

> 本文件是主 agent（lead）维护的**多模块开发编排台账**，不是产品文档。
> 目标：在 Mac Mini（12 核 / 32 GB）上持续编排模块负责人 → worker agent，推进
> 修复、优化、重构、治理、拓展、新增；每轮可追溯：谁、改了什么、验证到哪一级。

## 1. 常设角色（模块负责人）

| 角色 | 模块/职责 | 当前状态 |
|---|---|---|
| `owner-control` | admin-api 控制面：正确性、性能、数据层 | 活跃 |
| `owner-web` | admin-web 前端：页面、状态、性能、i18n | 活跃 |
| `owner-executor` | executor-node / executor-python / executor-desktop | 活跃 |
| `owner-quality` | 质量基线、守卫链、测试基础设施、失败归因 | 待命（每轮收口前启用） |
| `owner-verify` | 真实进程 / 真实浏览器验收，不写业务代码 | 活跃 |
| `owner-platform`（预留） | packages/**、CLI/SDK、infra、CI/发布治理 | 待启用 |
| `owner-docs`（预留） | docs/**、API 参考、README/文档站一致性 | 待启用 |

规则：
- 一个 slice 一个 owner；模块负责人可以派生 worker（默认 ≤2/人），worker 只做单一切片。
- 同一文件同一时间只允许一个 owner 写；跨模块契约由 lead 裁决。
- 模块负责人负责「改 + 定向验证 + 自证反证」，lead 负责集成 diff、跨模块回归、对外汇报。
- 每轮结束必须更新 `docs/AGENT_HANDOFF.md` 的「本次交接」段与本文档的 Round Log。

## 2. 设备与并发预算（硬约束）

- 本机：Mac Mini，12 核 / 32 GB，Node 26.14.0，Python 3.12.16，Docker Desktop。
- 同时活跃的**写代码 agent** ≤ 4；全量测试同一时刻只允许 1 个（定向测试 ≤2 个）。
- 重型命令限制：admin-api jest `--maxWorkers=4`；admin-web vitest `--maxWorkers=4`；
  executor-node jest `--runInBand`；executor-python pytest 串行。禁止在并行 slice 中跑全量。
- 全栈验收（`make dev` + 浏览器）与全量测试不并行，避免端口/CPU 争抢。

## 3. 当前任务板快照（Round 2）

| 任务 | 标题 | 负责人 | 状态 |
|---|---|---|---|
| task-10 | 迁移治理三连：注册表/对称性/文档计数（205 号迁移引入） | owner-control | 进行中 |
| task-11 | 守卫自检在 macOS + Node 26 的失败归因与修复（conditional-writes / response-schema / npm-audit / mcp-tool-surface / e2e-readiness） | owner-platform | 进行中 |
| task-12 | executor 三个 macOS/环境相关失败归因 + python RLIMIT_AS 测试口径 | owner-executor | 进行中 |
| task-13 | admin-web 运行时审计 R9（新一轮）取一个真实缺陷修掉 | owner-web | 进行中 |
| task-14 | Round 2 独立复核 + 全量基线 + 反证抽查 | owner-quality | 待命 |
| task-15 | 文档裸路径指针 / 桌面 bundle 漂移 / infra 计数收口 | owner-platform | 进行中 |

### Round 1 任务板（已收口）

| 任务 | 标题 | 负责人 | 状态 |
|---|---|---|---|
| task-1 | 修复 log_cleanup 模板 macOS realpath 前缀缺陷 | owner-control | ✅ 04c2df7c |
| task-2 | 修复 admin-web sop-from-video 会话恢复卡死 | owner-web | ✅ 2457bc36 |
| task-3 | 执行器 task.id 路径穿越 P0 加固（node+python） | owner-executor | ✅ 1468d77e |
| task-4 | executor-node 运行时加固（pull/心跳/flushLogs/日志权限） | owner-executor | ✅ ba9b4407 |
| task-5 | macOS 质量基线复核与守卫链取证 | owner-quality | ✅ 见 §4 Round 1 |
| task-6 | Mac 本地全栈真机验收 | owner-verify | ✅ 浏览器级 |
| task-7 | admin-api task count 并行化 + execution-read 解耦 | owner-control | ✅ fa577a28 |
| task-8 | P0 make dev（macOS bash 3.2）监工修复 | owner-platform | ✅ 81384a29 |
| task-9 | P1 dev proxy Origin / CORS 漂移修复 | owner-web | ✅ 2457bc36 |

### Round 1 附加：集成修复（lead 亲自，机械改动）

- `check-size-caps` 因 task-7 新增的 C2 观测点报 2 处 error（spec 非注释行 942>900、
  `makeTaskRepo` 340>300）。处理：把假仓库/行模型/排序与 where 语义抽到
  `apps/admin-api/src/modules/task/__tests__/helpers-task-keyset-fake-repo.ts`
  （命名避开 `*.spec.ts`，jest `testRegex` 不会误收），spec 回到 803 行。
  验证：`node scripts/check-size-caps.mjs` exit 0、`tsc -p tsconfig.spec.json` exit 0、
  `npm test -- --maxWorkers=2 tasks-keyset-pagination.spec.ts` 36 passed。

## 4. 轮次日志

### Round 1 — 2026-12-03（基线止血 + 安全 P0 + 全栈验收）

- 输入：交接记录确认主战场迁至 Mac；3 个 macOS 确定性失败（2 log_cleanup + 1 sop-from-video）；第十一轮待办含执行器 task.id 路径穿越 P0/P1。
- 策略：4 个模块负责人并行（control/web/executor/verify），文件边界互斥；质量负责人在代码收敛后跑全量基线 + 守卫链。
- 验收目标：
  - 3 个已知失败全部转绿（定向测试为证）；
  - task.id 路径穿越有真实文件系统反证；
  - Mac 全栈至少达到「真实进程内集成」，尽力到「真实浏览器」；
  - 全量基线记录在案，遗留失败有归因。
- 结果（Round 1 收口，2026-12-03）：
  - 3 个已知失败全部转绿：log_cleanup 2 套件 33 passed；sop-from-video 11 passed；executor task.id 双端 19 + 129 passed。
  - 路径穿越有真实文件系统反证（`..`/绝对路径/分隔符/空 id 回落四类用例）。
  - Mac 全栈达到浏览器级（见 `docs/audit/mac-fullstack-2026-12-03.md`），`make dev` 在 bash 3.2 下真进程修复。
  - 全量基线（本机真跑）：admin-api **641 suites / 10,277 passed（2 skipped，41.3s）**；admin-web **3,570 passed / 23 skipped（143.8s）**；executor-node **68 suites / 2,092 passed（3 failed，见 Round 2 task-12）**；executor-python **2,206 collected / 2,200 passed / 4 skipped / 2 failed（RLIMIT_AS，macOS 不支持，见 task-12）**。
  - 守卫链 **123/135 段**，12 段红；逐条归因见 Round 2 任务板（task-10/11/15），其中 205 号迁移引入 4 段（注册表/对称性/计数/文档），其余为 macOS/Node 26 环境适配与既有漂移。
  - 提交：04c2df7c / fa577a28 / 1468d77e / ba9b4407 / 2457bc36 / 81384a29（Round 2 的守卫修复另起提交）。

## 5. 模块后续队列（滚动维护）

由各模块负责人在每轮返回「后续 3–5 个切片建议」，lead 去重后入板。当前已知候选：
- executor：node pull 退避/抖动（task-4）、node 内存上限、日志目录 0700、python pull 吞吐复核。
- admin-api：审批重放参数保真（已修，需回归）、TTL 清扫接线复核、广播执行行身份（已根治，回归）。
- admin-web：首屏 i18n 分包已做，关注运行时轮询/缓存与新页面缺陷。
- 平台：CLI/SDK 文档真实性、release-please、CI 版本漂移（本地 Node 26 vs CI 11.19 提醒）。
