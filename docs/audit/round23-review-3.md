# Round 23 · 第三次独立复核：R21/R22 守卫修复复验 + R22 四提交

> **受众**：准备 push 的 lead / 下一轮守卫 owner。
> **状态**：内部 · **最后核对**：2026-12-04 · 复核基线 HEAD=`d281f3f6`（develop；复核结束时另一 agent 的文档提交把 HEAD 推到 `9ec303a8`，与本报告结论无关）
> 只读复核 `check-admin-web-e2e-wired` / `check-mcp-admin-dto-reconcile` / `check-timestamp-caliber` / `check-shared-lib-declarations` 四条守卫，以及 R22 的 `f4dd72f1` / `94e63af3` / `25333c86` / `b0f940b9`。
> 不跑全量测试；所有「红/绿」都是自己在 `/tmp/r23*` 造夹具后的实测（守卫 CLI 子进程 `/tmp` 真跑），不采信提交自述与自带 selftest。

## 0. 方法与基线

- 四条守卫在真实仓均 exit 0：e2e-wired（32 spec / CI 27 / 非 push 0 / 手工 5）、MCP 对账（63 工具 / 239 参数 / 13 enum / 9 regex）、timestamp（608 个 `.ts`）、shared-lib（2 个引用文件）。
- 自带 selftest 复跑：e2e-wired **23/23**、MCP 对账 **18/18**。下面证明它们覆盖不到新通道。
- 夹具手法：`--root` 造最小树（e2e 32 spec + 4 份 config + ci.yml）、复制 `apps/admin-api/src` + `packages/mcp-server/src` 到 `/tmp` 后改源码/映射表、直接 import 守卫导出的 `scanTreeDetailed`。
- 环境注记：复核时工作树有**另一 agent 的未提交 R23 改动**（9 文件，含 `scripts/lib/mcp-admin-dto-reconcile.mjs` +444 行、`apps/executor-desktop/src/preload/index.ts` 的 switch-tab 缓冲）。本报告全部结论基于**已提交**代码；`npm run test:docs` 在含本报告的树上 exit 0。

## 1. 三条守卫的绕过复验

### 1.1 `check-admin-web-e2e-wired` — `CI-SKIP-NONPUSH` 不是「写一行就豁免」，但配置解析有一个更便宜的关灯键

**R22 的两处收紧成立（实测）**：

| 夹具 | 结果 |
|---|---|
| A 普通 push job 里的 spec（未被非 push 点执行）+ `CI-SKIP-NONPUSH: xxxxxxxxxxxx` | **红**（`not-wired` + 归属等式差 1）——「写一行头注豁免 push job 的 spec」**做不到** |
| B 同一 spec 挪进 `if: github.event_name == 'workflow_dispatch'` 的 job + 同一头注 | 绿（`非 push 跳过 1`），即豁免被 `nonPushCoverage` 门控，头注本身不构成豁免 |
| C 非 push job 但**不写**头注 | 红（`non-push-only`，按设计） |
| D 同一 spec 同时在 push job 与非 push job | 绿且计入 CI（push 覆盖优先，豁免不被咨询） |

**残余（本轮 P1-A，新发现）**：`readConfig` 只认**行首** `^\s*testMatch:`，解析不到就返回 `null`，而 `configCovers` 把 `testMatch === null` 判成「覆盖全部 spec」。实测三种一次格式化 / 一次重构就能永久全绿的形态：

| # | 形态 | 实测 |
|---|---|---|
| a | `export default defineConfig({ testDir: './e2e', testMatch: /e2e\/foo\.spec\.ts$/ });`（单行） | 只跑 `foo` 一个 spec，却报 **31/31 全部有归属** |
| b | `export default defineConfig({ ...base, testDir: './e2e' })`（组合式配置） | 同上，31/31 绿 |
| c | `testIgnore` 同样只认行首 ⇒ 不可解析时排除失效 | 被 `testIgnore` 排除的 spec 仍算「已覆盖」，31/31 绿 |

这不是「有人故意作弊」的通道，而是**一次 prettier 折叠/一次抽公共 base** 就把守卫变成恒绿，且输出还写着「全部有归属」。改法很小：`readConfig` 解析不到 `testMatch` 时判**结构红**（本仓 14 份 config 全部是多行且行首对齐，收紧零误伤），或至少要求 config 里出现 `testMatch:` 行数 ≥1。

**另一处（P3）**：`CI-SKIP-NONPUSH` 的理由只校验 `length >= 8`（`headerNonPushReason`），无内容质量、无逐 spec 唯一性。实测 12 个 `x` 通过。方向弱于 P1-A（仍要求真被非 push 点执行），但理由栏会退化成必须写的仪式。

### 1.2 `check-mcp-admin-dto-reconcile` — 枚举真的比内容，但 `kind:"local"` 是「改数据文件即关灯」

- **枚举（比内容，不比大小）**：把 `TASK_STATUS` 从 `["active","paused","deleted"]` 同长度换成 `["active","paused","stopped"]` ⇒ **3 处 `ENUM_DRIFT` 红**。比对是去重后排序集合相等，不是只比 size，这条立得住。
- **正则（只比「双方都有」，本轮 P2）**：实测删掉 `update_task.runtimeVersion` 的 `.regex(/^\d+\.\d+$/)`（DTO 侧 `@Matches(RUNTIME_VERSION_PATTERN)` 仍在）⇒ **守卫 exit 0**。即「schema 侧丢约束」这个方向无判据，9 对可比对也无棘轮（删 1 对静默变 8 对）。方向正是 R20 关心的「MCP 放行、后端 400」。
- **`kind:"local"`（本轮 P1-B）**：`why` 只判 truthy（`if (!e.why)`），无最小长度、无 `local` 数量棘轮（现 1 条）、无「该工具是否其实有后端路由」的核对。实测把 R20 的原 P1 原样复现：`send_agent_message` 的 `textWithin(4000)` 改成 `8000`（真跑报 `BOUND_DRIFT`）→ 把映射表该条改成 `{"kind":"local","why":"x"}`（1 个字符）⇒ **exit 0，输出「63 个工具……全部对齐」**。一行 JSON 就能关掉任意工具的全部对账，与 R21 删掉的「文件级自豁免」是同一族，只是粒度换成工具。
- 建议（约 30 行）：`why` ≥ 24 字 + `MAX_LOCAL_TOOLS=1` 冻结棘轮 + 登记 `min/enum/regex` 配对数下界（只许持平/上升）⇒ 删正则、挪 local、加 `@Matches` 缺口都会红。

### 1.3 `check-timestamp-caliber` — 行级窗口仍是行级，但模板插值有一条**未覆盖的等价写法**

- **R21 的两条确实关掉了（实测）**：文件头/远处的 `ALLOW(timestamp-caliber)` 不再整文件豁免（`|allowLine - violationLine| <= 8` 才生效）；字符串字面量里的标记不算（`collectAllows` 的 `inComment` 交叉确认）。
- **空洞理由（P3）**：单个 `// ALLOW(timestamp-caliber): xxxxxxxxxxxx`（12 个 `x`）⇒ 违规不报；一条标记还能覆盖窗口内的**多条**违规（夹具 2 条同免）。理由 ≥12 字只是长度，无内容校验。
- **新通道（P2，实测）**：把它写成模板插值内联 —— `` repo.query(`SELECT * FROM t WHERE "createdAt" >= ${new Date().toISOString()}`) `` —— 守卫**不报**。原因：`ISO_AS_PARAM` 只跑在 `maskTemplateLiterals` 之后的文本上，而 `${…}` 整段被抹平；`PARAM` 的 `${` 分支只能抓到「列比较谓词」，抓不到 ISO。同一夹具里参数写法（`$1` + `toISOString()`）照常判红，所以这是**判据面少了一种真实写法**，不是误判。它正是本守卫要禁的缺陷形态（naive 列 + ISO 文本），只是从「绑定参数」换成了「内联插值」。
- 块注释里的标记也生效（实测），与文档「必须位于注释里」一致。

### 1.4 `check-shared-lib-declarations` — 大小写严，命名空间只判「有一个导出」

| 夹具 | 实测 |
|---|---|
| ① 命名 import + 正确 `.d.mts` | 绿（控制组） |
| ② `import { Alpha }` vs `export declare function alpha` | **红**（`未导出 Alpha`，大小写严格） |
| ③ `import * as ns` + 声明里只有无关导出名 | **绿**（`ns.alpha()` 实际不存在，TS 侧仍会报 2339） |
| ④ 只有 `foo.d.ts`（无 `.d.mts`）+ 正确名字 | 绿 |
| ⑤ 跨 3 行的多行 import + 大小写不符 | 红（说明符与子句解析正常） |

- ①②⑤ 说明「导出名逐字比对、区分大小写」这条是真的。
- ③ 是文档承认的边界（`* as ns` 无法静态列名），但要注意它的实际后果：**命名空间 import 的声明可以完全空壳**（只要有一个无关导出），守卫不会红。
- ④ `declarationCandidates` 把 `.d.ts` 与 `.d.mts` 等价；`apps/admin-web` 是 `moduleResolution: Bundler`，`.mjs` 说明符的声明应落在 `.d.mts`，`.d.ts` 很可能仍是 TS7016 ⇒ 方向是**假绿**（当前仓里 0 处使用，属潜在通道）。

## 2. R22 四提交复核

### 2.1 `f4dd72f1`（web 假空态 + 任务列表超时）— **站得住，作用域正确**

- `assertTaskPageShape` 是 `apps/admin-web/src/api/tasks.ts` 的**模块私有**函数（未导出），只被 `list` / `executions` / `allExecutions` 三处调用；其它 api 模块不受影响，也没有被外溢成全局拦截器。
- `TASK_LIST_TIMEOUT_MS=10_000` 只进 `taskListRequestConfig`，该方法只有 `list`/`listAll` 分页链一条调用路径；`executions` 仍是默认 30s，`client.ts:32` 全局 `timeout: 30000` 未动。**「只作用于任务列表」成立**。
- 残余与提交自述一致：`items ?? []` 同型缺口 8 模块 32 处未修（本轮只抽验了 tasks 一处）。风险等级 P2，不影响 push。

### 2.2 `94e63af3`（对账扩维 + 枚举漂移修复）— **抽查 4 个枚举字段全部一致**

| 字段 | 后端 | MCP schema | 结论 |
|---|---|---|---|
| `update_application.status` | `ApplicationStatus` = active/deploying/failed | `z.enum(["active","deploying","failed"])` | 一致（本修复正确） |
| `list_tasks.status` | `TaskStatus` = active/paused/deleted | `TASK_STATUS` 同值 | 一致 |
| `list_executions.status` | `ExecutionStatus`（8 值） | `EXECUTION_STATUS` 同 8 值 | 一致 |
| `deploy.runMode` | `RunMode` = once/daemon/scheduled | `z.enum(["once","daemon","scheduled"])` | 一致 |

- 「还有没有同类 `@IsEnum` vs `z.string()`」：全仓 MCP schema 已无 `status: z.string()` 形态；同类**方向**的剩余缺口不是枚举，而是上一节的两条（schema 丢 `.regex` 无判据、`local` 可关灯），以及 `app-deployment.dto.ts:156` 那类 `@IsEnum([...])` 内联数组端点目前没有被任何 MCP 工具映射（未来接入时无判据）。

### 2.3 `25333c86`（桌面托盘/白屏/抽屉）— **拒绝路径与断言拆分都做对了**

- 「所有 sender 闸拒绝分支都写了吗」：闸的实现只有**一个** `on` 拒绝分支（`ipc-sender-guard.ts:199-220`，wrapper 内统一实现，所有 `ipcMain.on` 通道共用），`handle` 分支用 `throw`（invoke 语义本就无需 `returnValue`）。所以修一处即覆盖全部单向通道；且 `theme:boot-snapshot` 确实注册在 `const ipcMain = createGuardedIpcMain(electronIpcMain, …)`（`ipc-handlers.ts:186`）上，没有走裸 `electronIpcMain`。
- 托盘断言**没有**掩盖真问题：白屏回归被拆成 `①`「不需要托盘」的用例（用 `windowManager.openStatusTab()`，与托盘「查看状态」同一入口），只有 `①b` 的托盘菜单点击在无托盘宿主时 `test.skip`。核心回归在任何环境都跑。
- 交付说明瑕疵（P3，已被后续修正）：`25333c86` 的 commit message 写「preload 缓冲早到的 switch-tab」，但该提交未改 `preload/index.ts`；`d281f3f6` 已改文档为「入口 hash + `App.readInitialTab`，preload 无缓存」。当前工作树正在补真正的 preload 缓冲（R23 WIP，未提交）。

### 2.4 `b0f940b9`（交付计划）— **数字可复现，缺口是「计划滞后」不是「算错」**

- 可复现：`25f54384..36387072` = **103** 提交、`--merges` = **0**、`git diff --shortstat 25f54384..36387072` = **469 files / +52,143 / −4,809**（与 §6 声明逐字一致）；PR-1 列的 12 个 SHA 正好是该 range 的**前 12 个**；PR-8 tip = `36387072`、段数 143/143。
- 缺口：现在 `36387072..HEAD` = **7** 个提交（`f4dd72f1` / `94e63af3` / `25333c86` / `b0f940b9` / `1ea0a07e` / `d281f3f6` / `9ec303a8`），计划只到 PR-8。严重度：**不严重，但不能直接照搬**——按计划 push 会少交 4 个修复（其中 `f4dd72f1` 是用户可见的假空态、`25333c86` 是桌面白屏），且「8/8 tip 全绿」的证据链不覆盖 R22。push 前补一个 PR-9（或把 R22 并入 PR-8）并重算段数即可；`9ec303a8` 已留「push 前以 `git log 36387072..HEAD` 重新评估」的提示，方向对。

## 3. 结论：**仍有阻塞，暂不 push**

阻塞项（都是**守卫自身可被静默关灯**，不是 R22 产品代码的缺陷）：

1. **P1-A e2e 守卫配置解析**：`readConfig` 的行首假设 + `testMatch === null ⇒ 覆盖全部`。单行 `defineConfig`、组合式 `...base`、不可解析的 `testIgnore` 三种形态实测全绿（31/31）。修复面：`scripts/check-admin-web-e2e-wired.mjs` 的 `readConfig`/`configCovers`（解析不到 ⇒ 结构红），约 15 行 + 2 条 selftest。
2. **P1-B MCP 对账 `local` 关灯**：`why` 无最小长度、无 `local` 棘轮、不核对工具是否真有后端路由；实测「一行 JSON 换 `local` + 12 字符 why」让 `textWithin(8000)` vs `@MaxLength(4000)` 全绿。修复面：`scripts/lib/mcp-admin-dto-reconcile.mjs` 的 map 校验 + 配对计数棘轮，约 30 行 + 1 条 selftest。

同批建议（P2，可与上面一起修）：`update_task.runtimeVersion` 这类「schema 删 `.regex`」无判据（加配对数下界即覆盖）；timestamp 守卫的 `${new Date().toISOString()}` 模板内联写法未被判据覆盖。

不阻塞、但 push 前必须处理的交付面：

- 工作树有未提交的 R23 WIP（9 文件，含 `scripts/lib/mcp-admin-dto-reconcile.mjs` +444 行、`preload/index.ts` switch-tab 缓冲、`round22-desktop-findings.spec.js`），push 前要么提交要么 stash，否则推出去的树与任何复核基线都不一致。
- `commit-split-plan.md` 需补 R22 的 7 个提交（见 2.4），并重算 PR-8/PR-9 的行数与段数。

**放行条件**：P1-A、P1-B 修完并各自带一条「反证会红」的 selftest；R22 的 4 个修复本身可直接推（无新增 P0/P1）。

## 4. 本文核对

- 四条守卫基线：`node scripts/check-admin-web-e2e-wired.mjs`（32/27/0/5，exit 0）、`node scripts/check-mcp-admin-dto-reconcile.mjs`（63 工具，exit 0）、`node apps/admin-api/scripts/check-timestamp-caliber.mjs`（608 `.ts`，exit 0）、`node scripts/check-shared-lib-declarations.mjs`（2 引用文件，exit 0）。
- 绕过复现全部在 `/tmp` 夹具：e2e 7 例（A/B/C/D + E/F/G）、MCP 4 例（drift 红 / local 绿 / 枚举换值红 / 正则删除绿）、timestamp 4 例、shared-lib 5 例。
- 计划数字：`git rev-list --count`、`git diff --shortstat`、`git log --format=%h --reverse` 三条命令直接复核，未采信文档自述。
- `npm run test:docs`：本机 exit 0（含本报告与 `docs/README.md` 索引行）。
