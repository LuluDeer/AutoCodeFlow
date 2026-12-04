# Round 20 · R1–R19 95 个提交的独立复核

> **受众**：准备 push 这批本地提交的 lead / 后续接手审计的人。
> **状态**：内部 · **最后核对**：2026-12-04
> 只读复核 `25f54384..36b54920` 的提交质量与「反证/守卫/基线」自述可信度；不重跑全量测试，不评价产品功能本身。

## 0. 复核范围与方法

- 范围：`git log --oneline 25f54384..HEAD` = **95 个提交**，线性历史（`--merges` 为 0），HEAD=`36b54920`。
- 方法：逐提交读 `git show` 的提交说明 + 实现 diff + 测试断言；对重构用花括号配对脚本按函数名比对搬迁前后源码；对基线用 `scripts/check-size-caps.mjs::measure()` 复算；对守卫用 `--selftest` 清单 + 在 `/tmp` 构造夹具做「扫描面塌方 / 判据静默」反证。
- 重要前提：复核时工作树有**其他 agent 的未提交改动**（`ProjectsPage.tsx` / `SopsPage.tsx` / `projects-page.test.tsx` + 一个未跟踪 spec）。凡「HEAD 是否绿」的结论都在 `git archive HEAD` 导出的干净副本上得出，不把脏工作树当成本批提交的问题。
- 四条守卫在干净 HEAD 上均 exit 0：`check-admin-web-e2e-wired`（29 spec / CI 24 / 手工 5）、`check-shared-lib-declarations`（3066 TS / 18 mjs / 2 引用）、`check-timestamp-caliber`、`check-pg-session-timezone-wiring`（24 创建点 / 生产 3）。

## 1. 「反证」是不是真的（抽查 8 个提交）

| # | 提交 | 测试证据 | 判定 |
|---|---|---|---|
| 1 | `8a6d93eb` F1 软链越界删除 | `task-template.log-cleanup-demo-root.spec.ts:91-162` 真子进程 + 独立 TMPDIR + victim 软链，断言 victim 三文件零删除、零写入、非零退出；`144-162` 还有「TMPDIR 自身软链仍正常」的防过度封堵控制组。无修复时删除分支必删 victim。 | **真反证** |
| 2 | `5fe5b91c` task.id 路径穿越 | `execute.task-id-traversal.spec.ts:244-246` 断言哨兵文件逐字节不变，`438-455` 断言 `taskWorkerManager.execute` 未被调用、`.node_modules/.venvs` 未创建。真实 express + 真实 fs，旧实现必写/删。 | **真反证** |
| 3 | `4b321ef3` 重定向 origin 鉴权 | `download.spec.ts:175-194` 起两个真实本地 HTTP server（换端口），断言第二跳 `Authorization` 为 `undefined`；`:148-168` 同 origin 正例控制组仍带 token。只比 hostname 的旧判据在 175 行必红。 | **真反证** |
| 4 | `838202bd` 实时日志单行截断 | `log-stream-pusher.spec.ts:674-752` 断言 512001→**恰好 512000**、marker 含 `original 512001`；`735-752` 断言「截断先于字节记账」：900k+200k 必须同片（旧逻辑按 900k 记账会分两片）。python `test_log_stream_pusher.py:626-729` 8 条同构。 | **真反证** |
| 5 | `263cfebb` Sops 深链关闭清 URL | `ux-r19-browser-findings.spec.ts:54-106` 真 Chromium 三条关闭路径 + reload，断言 URL 无 `sop/assignment` 且保留 `project/keep`、reload 后 drawer 不开；`109-126` 断言切 Tab 后 `project-switcher` 值不变。旧实现 URL 保留 `sop=` 必红。 | **真反证** |
| 6 | `e268027e` execute 切片 5 补的 3 处守卫 | `execute-task-report.spec.ts:125-176`：killed 终态文案必须等于 `abortTerminalMessage`、停机 drain 时 `gatherArtifacts` 不被调用、`durationMs>=20`。三处都是行为断言，不是「函数存在」。 | **真反证**（单元级） |
| 7 | `37dd51e6` pull 等待窗口契约 | `executor-pull-wait-contract.spec.ts:139-203` 断言区间关系（25s/55s/500ms、40/45/35s 落在 [27.5,50]）+ 源码常量单一来源；`test/executor-pull-wait-contract.e2e-spec.ts:103-139` 真 PG 实测 `elapsedMs>=1500` 且 <+3s。 | **真反证** |
| 8 | `ec748501` taskList scroll.x | `mobile-ui09.test.tsx:269-275` 期望值 = 渲染出的 colgroup 宽度和 + 196，与实现 `computeTaskListScrollX` 同源；只保留 `not.toBe('1428px')` 一条绝对红线。能抓「x 不是推导的」，抓不到「列宽整体漂了」。 | **弱反证** |

补充：`72f380fc` 的 512k e2e（`python-callback-logs-512k.e2e-spec.ts:150-235`）同时断言「合法夹具 → 401（已过 DTO）」与「旧公式 512039 → 400」，两者成对，401 不是假绿——此项可判**真反证**。

## 2. 「零改动语义」的重构是否真的零改动

- `e12c50ad`（切片 1）：新旧文件按函数名逐个比对，`mergeRequirements`/`parsePackageRequirements`/`readPackageRequirements`/`venvPythonBin`/`venvDirName`/`readPyvenvCfg`/`versionMatchesRequested`/`venvReuseProblem`/`clampCallbackResult`/`interpreterFailureSnapshot`/`ensureInterpreter`/`ensurePythonVenv`/`removeVenvQuietly`/`pypiIndexHint`/`interpreterFailureMessage`/`requirementKey` **16/16 逐字一致**；4 个搬走的常量数值一致，旧文件无重复定义。
- `89fd3db1`（deploy 日志/retention 外提）：`readAppLogTail`/`truncateStatusMessage`/`buildFailedExitMessage`/`readCurrentTarget`/`parseKeepVersionsEnv`/`pruneOldReleases` 逐字一致；`rotateAppLogIfNeeded` 唯一差异是 `removePathIfExists(dst)` 内联为 `if (fs.existsSync(dst)) fs.rmSync(dst,{recursive:true,force:true})`，与旧函数体（`89fd3db1^`（=9bedf7c1）的 `deploy.ts:1420-1424`）语义逐字等价。
- `e268027e`（切片 5）：`collectTerminalArtifacts` 逐字一致；`runTaskInner` 的 diff 只有闭包改上下文（`liveExecutions.get`→`ctx.getExecution`、`writeExecMeta`→`ctx.writeExecMeta`），`runTask` 在调用点按原样装配这三个字段。
- 唯一的**有意**行为变化是 `89fd3db1` 的 `registerAppProcess`：`child.pid === undefined`（spawn ENOENT）时不再登记，修「登记表有、进程没起」；提交说明已写明，属修复不是夹带。
- `7a4011cf` 的 SopsPage 外提：复算 SopsPage 999→935 非注释行、最长函数 1062→1000，与「1004→935 / 1070→1000」略有前值口径差，但方向与现值一致。
- 结论：抽查的 3 个外提面**未发现**默认值/顺序/错误分类被悄悄改动。

## 3. 守卫是不是在自说自话

| 守卫 | 判据与实测 | 判定 |
|---|---|---|
| `check-admin-web-e2e-wired` | 29 spec 全部有归属，`--selftest` 7/7 真子进程。但 `:57` `MIN_SPECS=5`（实际 29）：在 `/tmp` 夹具只留 6 个 spec（删掉 23 个已接 CI 的）仍 exit 0、无结构红。`jobBlocks`（`:72-82`）完全不解析 job 的 `if:`：给 `admin-web-browser-e2e` 加 `if: false` 后仍报 `ci:6`、全绿。 | **结构红会触发，但触发门槛远低于真实面；禁用的 CI job 仍算覆盖** → P1 |
| `check-shared-lib-declarations` | 3066 TS / 18 mjs，全仓只有 **2 处**引用（`apps/admin-web/src/__tests__/i18n-source-guard.test.ts:32`、`packages/mcp-server/src/__tests__/admin-hints.test.ts:5`，都是测试）。`:261` 以「N 处引用全部有声明」打印成功，没有引用数下限；`--selftest` 的 `:339` 把「0 处引用」当合法绿。实测 0 引用 exit 0。 | **可恒真（0 引用即绿）** → P1 |
| `check-timestamp-caliber` | 正常树 0 违规。`hasFileLevelAllow`（`:224-236`）把**前 60 行任何** `ALLOW:` 注释当作整文件豁免，不区分是哪条守卫的理由：仓库现有 3 个文件头部是 size-caps 的 `ALLOW:`（`agent.controller.ts:1`、`ai.service.ts:2`、`execution-callback.collaborator.ts:4`），整文件被跳过。用同一违规夹具实测：带头部 size-ALLOW → `scanTree=0`；去掉头注 → 1 条。另 `scanTree` `:346` `if (fs.existsSync(root))` 缺根目录则返回空，CLI `:488` 打 ✓ exit 0（实测删 `apps/admin-api/src` 即绿）。 | **可被无关 ALLOW 静默豁免；扫描面缺失变绿** → P1 |
| `check-pg-session-timezone-wiring` | 24 创建点、生产 3 条均要求直连/委托 `buildTypeOrmDataSourceOptions`，且 builder 内必须仍有 `options: buildPgSessionTimezoneOption()`；16 条豁免逐条 why≥12 且有腐烂检查；下界 10/2。 | **判据可信**（仅输出把 21 个豁免点写成「16 个文件」，`:430-431`，P2 展示瑕疵） |

## 4. 基线重签是否有据（抽查 3 处上调）

- `2793bc8b`：`execute.ts@3085316d` 用旧 `scrubForDensity` 实测 **288 判定点 / 17.10**，用新 scrubber 实测 **445 / 26.40**；`quoteShellArgForPlatform` 的 ` /[\s"&^|<>()]/ ` 确实在 `execute.ts@3085316d:197`，正则里的裸引号确实会让旧状态机失步。**「17.1 是假值」有据**。
- `249ebe81`：`deploy.ts` 实测 **1441 非注释行 / exports 33**，新增的 `cleanupDeployTmpArtifacts`/`describeDeployFailure`/`throwIfDeployAborted`/`resetDeployAbortForTest` 均在文件中；与「1399→1441 / 29→33」相符。**有据**。
- `96b0a6ec`：`interpreters.spec.ts` 基线 **1110→1114**，但该提交里文件实测 **1110**，`foreignPlatformTriple` 出现次数为 **0**；该辅助函数在**下一个提交** `7fb5f7c6` 才出现（实测 1114）。同提交 `execute.spec.ts` **2683→2686**，实测 2683，2686 同样到 `7fb5f7c6` 才成立。两条 why 均描述「未来代码」；且「新增 4 行注释」不可能抬高 nonCommentLines（注释不计）。**提前签字，无据**（P2）。

## 5. 有没有「为了让测试绿而改测试」

- `i18n-source-guard.test.ts`（`c0c1ffdd`）：`stripComments` 只剥注释、保留字符串，`t('key')` 仍会被抽取，改动本身合理；但 `:61-62` 只断言「扫到 >50 个文件」，没有「抽到 >N 个 key」的下限——`strip-comments` 一旦过度吞代码，两个 key 用例会零 key 变绿。P2。
- `mobile-ui09.test.tsx`（`ec748501`）：956 绝对断言改成 colgroup 推导（见 §1 #8）；`task-list-deep.test.tsx:594-595` 同款。断言跟随实现演进，但失去列宽绝对锚点。P2。
- `executor-numeric-contract.spec.ts`（`a65b5c2f`/`72f380fc`）：从「断言 pusher 没有截断（缺陷证据）」翻成「两 pusher 声明 512000 + `addLine` 先 `clipLogLine` 再 `utf8Len`」，并追加 31d clamp 用例；属**缺陷修复后的证据翻面**，不是放宽。合理。
- `activation-stats`：`.ant-statistic` → `stat-total`/`stat-capabilities`/`stat-projects`；页面 `ActivationStatsPage.tsx:344-354` 确实直接渲染 `data.total`/数组长度，空态 total=0 也断言，**合理且更强**。
- `onboarding-guide`：删除 `onboarding-step-1..3`/`onboarding-complete-banner` 两组断言；`DashboardPage.tsx:445` 已改用 `DashboardQuickLinks`，`DashboardEmptyGuide` 未被挂载（`onboarding-step-*` 只在旧组件 `OnboardingGuideCard.tsx:146-148` 内），删的是死 DOM，**合理**；新增 `completedAt` 落盘 poll 防「不存在永真」。
- 另抽查 `3197df44`（`audit.log`→`audit.logBatch`、`IN`→`ANY`）与 `3085316d`（把记录旧行序缺陷的 `cFirst not.toBeNull` 翻成两序一致）：都是行为演进后的断言更新，未见「放宽到不再能发现问题」。

## 6. 问题清单

**P0（会让功能坏）：0 条。** 未发现产品逻辑/P0 级回归；但按纪律未跑全量测试，此结论只到「静态 + 针对性反证」级。

**P1（会让守卫失效）：3 条**

1. `apps/admin-api/scripts/check-timestamp-caliber.mjs` 整条守卫可被静默绕过：① `:224-236` 文件头任意 `ALLOW:` 即成整文件豁免，任何 size-caps 的 `ALLOW:` 会顺带关掉时间戳判据（已用夹具证明：同一违规文件加一条 size-ALLOW，`scanTree` 从 1 变 0）；② `:346` `scanTree` 在 `apps/admin-api/src` 不存在时返回空、`:488` CLI exit 0（实测删掉 src 即打 ✓）。建议：ALLOW 命名空间化（只认 `ALLOW(timestamp-caliber):`）+ 扫描文件数下界/根目录缺失结构红。
2. `scripts/check-admin-web-e2e-wired.mjs:57/72-82`：`MIN_SPECS=5` 对 29 个 spec 形同虚设（只留 6 个、删掉 23 个已接 CI 的 spec 仍 exit 0，实测）；`jobBlocks` 不读 job 的 `if:`/`continue-on-error`，给 `admin-web-browser-e2e` 加 `if: false` 仍报 `ci:6` 全绿（实测）。建议：下界提到当前覆盖数并随棘轮收紧；显式 `if: false`/`never` 判红。
3. `scripts/check-shared-lib-declarations.mjs:261`：引用数 0 也 exit 0，而全仓只有 **2 处**引用且都在测试里（`i18n-source-guard.test.ts:32`、`admin-hints.test.ts:5`）；`--selftest:339` 还把「0 处引用」当合法绿。删改这两个测试后守卫即成名义判据。建议：`references < 2` 判结构红（或做棘轮）。

**P2（治理瑕疵）：5 条**

1. `96b0a6ec` 的两条基线（`scripts/source-size-baseline.json:1597` interpreters 1110→1114、`:1687` execute.spec 2683→2686）是在**其它 agent 未提交改动**的工作树上提前签的字：提交内文件实测 1110/2683，目标值到 `7fb5f7c6` 才出现。建议：基线重签必须附「本提交内实测」命令输出，禁止跨提交预签。
2. `i18n-source-guard.test.ts:61-62` 只守文件数不守 key 数；引入 `stripComments` 后缺 `keys.length > N` 的下限。建议补 key 数下限（如 300）。
3. `mobile-ui09.test.tsx:269-275` / `task-list-deep.test.tsx:594-595` scroll.x 期望值完全由 DOM colgroup 推导，列宽整体缩小也会绿；建议保留一条 1024 视口绝对断言或断言 `scrollWidth > clientWidth`。
4. `apps/executor-node/src/routes/execute-process-run.ts:303` 的 `lookupAbortTarget?:` 是可选参数：未来任何调用方漏传就静默失去 abort 闸（当前唯一生产调用 `execute-task-report.ts:141` 传了）。建议改为必填，或未传时抛错。
5. `check-pg-session-timezone-wiring.mjs:430-431` 输出「24 个创建点（生产 3 / 豁免 16 个文件）」把点数和文件数混排（实际 21 个豁免点 / 16 文件）；数字对但读起来像 3+16≠24，建议改文案。

## 7. 结论

**暂不 push。** 95 个提交的产品代码未发现 P0，反证抽查 8 条中 7 条为真、1 条偏弱；重构抽查未发现语义漂移；基线 3 处上调中 2 处有据。但 3 条 P1 全部是「守卫自身可以被静默绕过」——本批的核心价值主张正是「用守卫把风险变成 CI 红灯」，带着这 3 条 push，等于把已失效的守卫当证据。P1 修复面很小（命名空间化 ALLOW、扫描面下界、job `if` 解析、引用数下界），修完并重跑对应 selftest 后可推；P2 可进下一轮治理，不阻塞。
