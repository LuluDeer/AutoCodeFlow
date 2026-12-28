# 新人上手路径（第 1 小时 / 第 1 天 / 第 1 周）

> 所属: docs/atlas/08-workflows · 最后核对: 2026-12-28 · 对应代码: AGENTS.md、Makefile、scripts/check.mjs、scripts/sem-search.py、scripts/ui-audit/、docs/atlas/（全部）、docs/quickstart.md、AGENT_HANDOFF.md

所有链接都指向 atlas 树内真实存在的文档；docs/ 根文档用仓库名给出。按顺序走，不必跳读。开工前先通读仓库根 `AGENTS.md` 与 `docs/DOCS-STYLE.md`——本页把它们落成可执行的上手顺序。

## 第 1 小时：知道这是什么项目

1. 读仓库根 `README.md` 与 `docs/quickstart.md`——项目一句话与快速起跑。
2. 读 [../00-overview/01-product-overview.md](../00-overview/01-product-overview.md)——产品定位、能力地图、术语表。
3. 读 [../00-overview/02-system-architecture.md](../00-overview/02-system-architecture.md)——总体架构与数据流。
4. 读 [README.md](../README.md) 的「文档树总览」+「推荐阅读路线」——知道整棵树长什么样、以后去哪查。

产出自检：能用自己的话讲清两条主线——

1. **任务主线**：管理台建任务 → Cron/手动触发 → 执行器跑脚本 → 回收日志产物。
2. **SOP 主线**（当前产品重心）：起草 SOP → 四眼发布 → 指派 → 执行器 Agent 领取并执行 → 澄清 ↔ 修订 → 机器验收（见 [../04-flows/sop-lifecycle.md](../04-flows/sop-lifecycle.md)）。

两条线共用执行器与回调链路，但 SOP 线多了版本钉住、澄清通道与验收判据。

## 第 1 天：概念闭环 + 环境跑起来 + 标准工具链

1. 读 [../00-overview/05-core-concepts.md](../00-overview/05-core-concepts.md)——Task/Execution/Executor 等领域核心概念。
2. 读 [../00-overview/03-repo-layout.md](../00-overview/03-repo-layout.md) 与 [../00-overview/04-tech-stack.md](../00-overview/04-tech-stack.md)——目录职责与技术栈。
3. **把环境起起来**：按 `docs/quickstart.md` / 仓库根 `docker-compose.yml` 启动栈（或 `make dev` / `make demo`）；后端单跑用 `cd apps/admin-api && npm run start:dev`，前端 `cd apps/admin-web && npm run dev`。
4. 读 [../04-flows/task-lifecycle.md](../04-flows/task-lifecycle.md)——任务从创建到执行完成的全链路（最能串起所有组件的一篇）。
5. 在管理台里：登录 → 建一个任务 → 手动触发 → 看执行详情与日志。对照 [../04-flows/execution-callback.md](../04-flows/execution-callback.md) 理解日志/产物怎么回来的。
6. 读 [../07-testing/README.md](../07-testing/README.md) 与 [../07-testing/testing-conventions.md](../07-testing/testing-conventions.md)——知道各端测试怎么跑（根目录 `make check`、`npm run test:api` / `test:web` / `test:python` 等）。
7. **装好并试跑标准工具链**（见下节）：CodeGraph / `make sem` / `make check` / `make ui-audit` / `make i18n-units` / `make ref`。

## 标准开发工具链（每天都会用到）

| 场景 | 命令 / 做法 | 关键点 |
|---|---|---|
| 理解、定位、追踪或修改代码 | 先查 CodeGraph：MCP `codegraph_explore`；CLI 兜底 `codegraph explore "<符号/问题>"`、`codegraph node <符号>`、`codegraph callers/callees`、`codegraph impact` | **硬规则**：不先 grep / find / 逐文件 Read；默认不传 `projectPath`；改完代码 `codegraph sync` |
| 中文需求语义检索 | `make sem Q="任务超时之后怎么重试和退避" EN="retry backoff timeout jitter"`；改完代码先 `make sem-sync` | 本地 `Qwen3-Embedding-0.6b`（LM Studio，`lms server start` 后可用）；只给候选文件，拿到路径仍要用 CodeGraph/Read 确认 |
| 改动后的验收 | `make check`（`FILES="a.ts,b.ts"` 指定文件；`NO_SYNC=1` 跳过索引同步） | 按改动收缩：sync → 受影响包 typecheck → 改动文件 eslint → 相邻单测；只到「单测」这一级，不证明真进程集成与浏览器路径（AGENTS.md §4.4） |
| 前端视觉与布局验收 | `make ui-audit-selftest` → `make ui-audit`（或 `TARGET=web PAGES=... FAIL_ON=err`）；改样式后与基线比对 `make ui-audit-diff BASE=<旧 json>` | 25 维真 Chromium 几何/遮挡/排版/对比度/暗色漏白/吸顶碰撞探针，双端 186 例基线；先读 `audit-summary.md` 与叠层图再人工复核，禁止只看裸截图下结论 |
| 改 i18n 词条 | 改 `apps/admin-web/src/locales/groups/<unit>.{zh,en}.ts` → `make i18n-units` 重新生成 `units.generated.ts`；`make check-i18n-units` 校验无漂移 | 词条单一事实源是 `locales/groups/` 单元文件，不写回 barrel；`units.generated.ts` 勿手改 |
| 参考库对照 | `make ref Q="<中文需求>" EN="<english keywords>"` | 只用代号 R1–R14 引用，主仓不得出现参考库真名/仓库地址，不复制代码（AGENTS.md §6） |

产出自检：本地栈健康（`curl http://localhost:3105/api/health/live`），能完整跑通一次任务执行，并能用 `make check` 验证一处小改动。

## 第 1 周：选定方向 + 领第一个任务

1. **选定地盘**，精读对应子树（按 [task-board/README.md](task-board/README.md) 第二节的"分工边界表"）：
   - 后端 → [../01-apps/admin-api/README.md](../01-apps/admin-api/README.md) + 你要改的 `modules/<模块>.md`
   - 前端 → [../01-apps/admin-web/README.md](../01-apps/admin-web/README.md) + `api-layer.md` / `routing-and-auth.md`
   - 执行器 → [../01-apps/executors-comparison.md](../01-apps/executors-comparison.md) + 对应执行器篇
   - 生态包 → [../02-packages/README.md](../02-packages/README.md) + 对应包篇
2. **过一遍流程文档**：数据层 [../03-data/README.md](../03-data/README.md)（改表结构前必读）+ [../05-interfaces/README.md](../05-interfaces/README.md)（对外接口地图）。
3. **领任务**：读 `docs/PLAN-CLAIMS.md` 文件头规则与 [task-board/README.md](task-board/README.md)，从 `unclaimed` 行认领第一个任务（当前遗留见 [troubleshooting/known-issues.md](troubleshooting/known-issues.md)），建卡用 [task-board/TEMPLATE.md](task-board/TEMPLATE.md)。
4. **照手册做**：后端任务走 [add-new-api-module.md](add-new-api-module.md)，前端任务走 [add-new-web-page.md](add-new-web-page.md)，SDK 任务走 [add-new-sdk-capability.md](add-new-sdk-capability.md)。
5. **知道发布怎么走**：通读 [release-process.md](release-process.md)（不必实操，知道 `version.txt` 事实源 → release-please → version-guard → 审批闸 → npm/PyPI 的链路即可）。
6. **排障姿势**：遇到环境/时序问题，先查 [../07-testing/README.md](../07-testing/README.md) 与 `docs/` 根既有 VERIFY 文档；解决后按 [troubleshooting/README.md](troubleshooting/README.md) 沉淀。

产出自检：第一个任务 `done` 上板（状态 + commit hash + `AGENT_HANDOFF.md` 快照），且你改动过的模块在 atlas 里的文档"最后核对"日期被你刷新过。

## 三条贯穿性纪律（从第一天起遵守）

- **认领板是唯一防撞车事实源**：开工前 `git pull --rebase` + `git status`，未提交改动勿动；不越界改他人文件。
- **测试与验收分级**：改动先 `make check`，涉及页面布局/样式必跑 `make ui-audit`，所有回归全绿才收工，并按 AGENTS.md §4.4 如实标注验收级别（见 [../07-testing/testing-conventions.md](../07-testing/testing-conventions.md)）。
- **文档与代码同批**：改了模块行为，同 commit 更新 atlas 对应篇目（[README.md](../README.md) 维护规则第 2 条）；文档路径与数字按 `docs/DOCS-STYLE.md` 与守卫可复跑核对。

## 常见首周疑问速答

| 疑问 | 去哪找答案 |
|---|---|
| 这个 env 变量是干嘛的 | [../06-infra/env-vars.md](../06-infra/env-vars.md)，源头在 `apps/admin-api/src/app.module.ts` 的 Joi schema 与根 `.env.example` |
| 这张表/字段是谁的 | [../03-data/README.md](../03-data/README.md) 与 `entities/` 逐表篇目 |
| 端点/CLI/MCP 工具有哪些 | [../05-interfaces/README.md](../05-interfaces/README.md) 分篇 |
| 部署与 CI 长什么样 | [../06-infra/deployment-and-ci.md](../06-infra/deployment-and-ci.md) |
| 日常用什么命令验收/检索 | 本页「标准开发工具链」表 + 仓库根 `AGENTS.md` + [../06-infra/scripts.md](../06-infra/scripts.md) |
| 排错从哪下手 | [../07-testing/README.md](../07-testing/README.md) + `docs/` 根 VERIFY 文档，沉淀规则见 [troubleshooting/README.md](troubleshooting/README.md) |
| 发版/上线怎么走 | [release-process.md](release-process.md) + 仓库根 `docs/release-checklist.md` |
| 我改的模块还有谁在改 | `docs/PLAN-CLAIMS.md` 认领板的"文件足迹"列（[task-board/README.md](task-board/README.md)） |
| 怎么查参考库、有什么代号 | `make ref Q="..." EN="..."`；代号制见 AGENTS.md §6（本 atlas 仅以 R1–R14 代号提及） |
| 私有 npm/PyPI 仓库是怎么回事 | [../01-apps/registry-npm.md](../01-apps/registry-npm.md) 与 [../01-apps/registry-pypi/README.md](../01-apps/registry-pypi/README.md) |
| 任务怎么从创建到派发到执行器 | [../04-flows/task-lifecycle.md](../04-flows/task-lifecycle.md)（主链）+ [../04-flows/executor-registration.md](../04-flows/executor-registration.md)（执行器身份） |