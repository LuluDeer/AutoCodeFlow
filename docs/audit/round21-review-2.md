# Round 21 · 第二次独立复核：三条 P1 修复复验 + R20 新增 4 提交

> **受众**：准备 push 的 lead / 下一轮守卫 owner。
> **状态**：内部 · **最后核对**：2026-12-04 · HEAD=`cca7d78c`（develop）
> 只读复核 `3991ad9b`（三条 P1 修复）与 `72c7a111` / `bbb2ff79` / `a7ee2328` / `cca7d78c`。
> 不跑全量测试；所有「红/绿」都是自己构造夹具后的实测，不采信提交自述与自带 selftest。

## 0. 方法与基线

- 三个守卫在真实仓均 exit 0：timestamp（608 个 `.ts`）、e2e-wired（30 spec / CI 25 / 手工 5，比例 0.83）、shared-lib（3068 TS / 18 mjs / 2 引用）。
- 反证方式：直接 import 守卫导出的 `scanTree` / `structureErrors` / `check` / `checkSharedLibDeclarations`，在 `/tmp/r21/*` 自建树；YAML 语义用 js-yaml 实测；MCP 用真 `dist/index.js` 走 stdio 握手。
- 自带 selftest 也复跑：**11/11、12/12、12/12**，与提交自述一致——但下面证明它们覆盖不到新漏洞。
- 环境注记：复核时工作树有**另一 agent 的未提交 R21/task-85 改动**（`scripts/check-examples-code.mjs` / `examples/*` 等），其新 `listJsonFiles` 会把 `examples/README.md` 当目录 scandir 而报 ENOTDIR。`npm run test:docs` 在「干净 HEAD + 本报告」副本上 **exit 0**；当前工作树的红与该改动有关，与本轮 4 个提交无关。

## 1. 三条 P1 的修复复验

### 1.1 `check-timestamp-caliber.mjs` — **部分堵住**

**已堵住（实测）**：文件头写裸 `ALLOW:`（size-caps 形态，理由 ≥12 字）→ 违规夹具 `hits=1`（修前 0）；`src` 缺失 → 结构红并打印查找路径；539 个 `.ts` → 结构红。跨守卫命名空间串豁免这条**真的关掉了**。

**仍漏的通道**：

| # | 通道 | 复现（夹具） | 实测 |
|---|---|---|---|
| a | 文件级自豁免仍在：前 60 行任意 `ALLOW(timestamp-caliber): <≥12 字>` ⇒ 整文件跳过，理由内容不校验 | L1 写一句无意义理由 + 违规体 | `hits=0` |
| b | `collectAllows` 不校验注释语法：**字符串字面量里的标记也算** | L61 `const NOTE = "ALLOW(timestamp-caliber): …"`，L63 违规 | `hits=0`（L100 违规才 `hits=1`） |
| c | 结构判据只数文件数，内容盲 | `src` 换成 540 个空 `.d.ts` | `scanned=540`、`structureErrors=[]` → 绿 |
| d | 棘轮松弛 | 实测 608 vs 下界 540 | 可静默删/桩掉 **68 个文件（11%）**仍绿 |

行级窗口边界实测：ALLOW 在 L61、`toISOString` 在 L69 → 绿；L70 → 红（即窗口 = 本行 + 向下 8 行，与文档一致）。判定：**部分堵住**——R20 的三条具体复现全部失效，残差是「设计内的文件级豁免」+「内容盲的结构判据」，不是一行改动的静默绕过。

### 1.2 `check-admin-web-e2e-wired.mjs` — **部分堵住（本轮唯一阻塞项）**

**已堵住（实测）**：`if: false` / `if: ${{ false }}` 的 job → 结构红且不计覆盖；`MIN_SPECS=5→27`；比例下界生效；删 CI 命令 → 红。

**仍漏**：

| # | 通道 | 夹具 | 实测 |
|---|---|---|---|
| a | **step 级 `if:` 完全不解析**：`- if: false` + `run: npm run test:e2e:foo` | job 仍启用 | **GREEN，ci=27** |
| b | job 级 YAML 等价写法绕过正则 | `if : false` / `"if": false` / `if: &never false` | 三者均 **GREEN**（js-yaml 实测 key 都是 `if`、值 boolean false） |
| c | 真实条件但实际不跑 | `if: github.event_name == 'workflow_dispatch'` | GREEN（提交已披露） |
| d | 比例分母 = **实际 spec 数**（readdir），不是登记数 | 实测 30/25/5，下界 24 | +1 个已登记未接线 spec 仍绿；+2 才红；删 3 个 spec 仍 ≥27 |
| e | 误红 | 无关 job（docs）写 `if: false` | **RED**（它不跑 e2e 也被判「永不执行」） |

a 不是理论漏洞：真实 `ci.yml` 的 e2e job 本来就用 step 级 `if: matrix.mode == …`（`:2894` / `:2898`），把该条件改成 `if: false` 或追加 `&& false` 即可关掉 Playwright 而守卫仍报「全部接线」。判定：**部分堵住，P1 未收口**——漏洞从 job 级挪到了 step 级。

### 1.3 `check-shared-lib-declarations.mjs` — **部分堵住**

**已堵住（实测）**：0 引用 → 结构红（修前绿）；5 处引用、3 处无声明 → 红（逐引用判，不是只看总数）。

**仍漏**：
- 声明**只判存在**（`existsSync`）：`export {}` 空壳、或导出名全错 → **GREEN**。
- 下界可重装：同一 TS 文件里 `import` 同一 `.mjs` 两次 ⇒ `refs=2`，删掉真实消费端仍绿（实测 GREEN）。

判定：**部分堵住**。空声明属「有对象但内容为空」，比 R20 的「0 引用即绿」轻一档；且 `tsc -b` 会在类型层兜住错误导出名，故列 P2。

## 2. R20 新增 4 个提交复核

### 2.1 `72c7a111`（web 收尾 + 删死代码）— 干净，附 1 条 P2

- **零引用属实**：生产 `src` 无 import；全仓剩余命中只在 docs（atlas 组件清单、dashboard-contract、pages-system）与 `check-brand-drift.selftest.mjs` 的夹具路径。新守卫钉「文件不存在 + 生产 src 无 import」，还原组件会红。`dashboard-empty-guide` 这个 testid 仍由 `DashboardQuickLinks.tsx:76` 提供，删的只是未挂载的适配层。
- **i18n 不是放宽断言**：6 条键从 zh/en 真删、零引用；`REMOVED_BY_R20_DEAD_GUIDE` 进 `i18n-route-units` 许可清单，且有反向断言（键回到单元里就红）；`i18n-orphans-baseline.json` 无 stale/phantom。P2：该许可清单**没有条数上限**，未来「删键 + 加清单」不会被单独拦。
- A/B：`projects-page.test.tsx` 断言回写保留 `project`/`keep`/`page`；`sops-deeplink-failure-url-cleanup.test.tsx` 断言失败后 `sop/assignment` 清空、`project/keep` 保留、重试第二发成功。react-router 7.18.5 支持函数式 `setSearchParams`。
- `FOX_PAGES` 3→2（该守卫无条数下界；剩 2 页仍断言 `BrandFox`），GSTC-043 `reads` 同步删——是登记表过期，不是关守卫。
- 遗留：docs/atlas 三处文档漂移未修（提交已声明）。

### 2.2 `bbb2ff79`（MCP↔DTO 两处真错）— 两处都真堵住，附 1 条已披露残差

- `content` 4000 vs DTO `@MaxLength(4000)`：真对齐；测试对 4000/4001 是行为断言，不是「常量存在」。
- `note` 删除：SDK 1.32.2 走 `z.object(shape).safeParseAsync` ⇒ **strip**；advertised JSON Schema **无 `additionalProperties: false`** ⇒ 旧客户端传 `note` 不报错，handler 不发 body。两层都实测，zod strip **真的生效**。
- 抽查 6 处数值上限对 DTO：`startCommand` 2000/2000、task `name` 255/255、task `description` 2000/后端无约束（已注明客户端保护）、approve/reject `reason` 200/200、`timeoutWarnRatio` 90/90、`maxRetry` 10/10、`estimatedDurationSec` 604800/604800——**未见同类漂移**。
- 残差（已披露）：`textWithin` 数**码点**、class-validator 数 **UTF-16** ⇒ 2001 个 emoji（4002 单元）MCP 放行、后端 400；且 `textWithin` 的 maxLength 不进 JSON Schema（只有描述），客户端无法预校验。建议下一轮统一口径 + 让 probe 对账 DTO。
- examples `.py`：实跑 7 js + 6 py 全过，`MIN_PY=6` 有牙。

### 2.3 `a7ee2328`（复核报告本身）— 引用真实，「全部修掉」的说法不成立

- 抽查 **27 处**行号（7 条守卫 / 11 条测试 / 9 条其它）在 `36b54920` 上**全部命中**：如 `MIN_SPECS=5`（:57）、`jobBlocks`（:72）、`hasFileLevelAllow`（:224）、`existsSync(root)`（:346）、`0 处引用`（:339）、`textWithin(8000)`（:404）、`@MaxLength(4000)`（:56）。SHA 与文件路径均真实。
- 「P0 0 条」与我的复核一致：4 个提交未发现产品 P0。
- 瑕疵（P2）：commit message 称三条 P1「**全部修掉**」，与事实不符（§1.2 的 step 级绕过仍在）；且 `3991ad9b` 在它**之前**，不是「下一批提交」。报告正文是 `36b54920` 的快照，§3 的数字已被 `3991ad9b` 改写，作为快照可接受。

### 2.4 `cca7d78c`（收口记录 + 任务板）— 数字一致，漏登一条

- 收口记录里的 selftest 计数（11/11、12/12、12/12）与实测一致；多条残差（`workflow_dispatch`、冻结棘轮、码点/UTF-16、MCP 无对账）如实登记。
- 漏登：step 级 `if:` 与 YAML 等价写法（本轮新增发现），导致「P1 当场修掉」的表述偏乐观。

## 3. 结论：**仍有阻塞（1 条 P1）**

**阻塞项**：`check-admin-web-e2e-wired` 的 `if:` 判据只覆盖 job 级字面量。`step` 级 `if: false`（真实 CI 已有 step 级 `if:` 的先例）与 `if : false` / `"if": false` / `if: &x false` 都能让 Playwright 不跑而守卫全绿——与 R20 P1 同一类「禁用的执行点仍算覆盖」，一行改动即可静默绕过。

**修复面（很小）**：`runCommands` 同时取每条 `run:` 的 step 级 `if:`（2/4/6 空格）并排除常量假值；`jobCondition` 兼容 `if :` / 引号键 / 锚点前缀；补 3 条 selftest（step `if: false`、`if : false`、`if: &x false`）。约 30 行 + 3 用例。

**不阻塞、进下一轮（P2）**：timestamp 的文件级自豁免（当前 0 处使用）与字符串内 ALLOW、结构判据只数文件；shared-lib 空声明与「两次 import 重装下界」；e2e 无关 job 误红 + 1 个 spec 的比例松弛；i18n 许可清单无上限。

修掉上面 1 条 P1 并重跑对应 selftest 后：**可推**。

## 附：关键复现（夹具均 20 行内，按守卫自带 selftest 的 `fixtureTree` 同构；`/tmp/r21/*` 是本轮探针脚本）

```bash
# 1.1 文件级自豁免：L1 写 ALLOW(timestamp-caliber): <12 字废话> + 违规体 → hits=0
node /tmp/r21/ts/probe2.mjs
# 1.2 step 级 if：steps 里给 run 加 `- if: false` → GREEN, ci=27
node /tmp/r21/e2e/probe.mjs
# 1.3 空声明：util.d.mts = "export {};" → GREEN, refs=2
node /tmp/r21/shared/probe.mjs
```
