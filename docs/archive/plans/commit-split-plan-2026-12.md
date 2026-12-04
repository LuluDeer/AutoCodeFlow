# 本地提交的分批交付计划（Round 24 · task-98）

> **数字口径**：本文所有计数是 `f6a258e0` 时点的快照（117 提交 / 23 轮 / 9 批）。
> 交付计划写完之后又追加了 R24 的对账与本文更新提交，因此**实际提交数与区间以命令为准**：
> `git log --oneline 25f54384..HEAD | wc -l`、`git log --oneline 36387072..HEAD`。
> 分批边界（Round 收口点）不受影响——新增的 R24 提交应并入 PR-9 或另开 PR-10（仅文档）。

> **受众**：准备把这批本地提交推向远端并开 PR 的 lead / 平台模块 owner。
> **状态**：内部 · **最后核对**：2026-12-04
> 只回答「怎么把 `25f54384..f6a258e0` 的 117 个提交分批交出去」；不改代码、不 push、不建分支。复核结论见 [Round 20 复核](../audits/2026-11-round20-commit-review.md) 与 [Round 21 复核](../audits/2026-11-round21-review-2.md)。

## 0. 结论先行

- 117 个提交是**单链线性历史**（`--merges` = 0），R1–R23 共 23 个 Round 收口点；跨 2 个以上 app/packages/examples 的提交 **22 个**，跨 9 个模块（含 scripts/docs）中 2 个以上的提交 **35 个**。
- **推荐方案 C′「分层分批」：9 个 PR**，每个 PR 的 tip 都落在某个 Round 收口点（历史上是绿的）。
- 硬约束的可执行定义：**PR tip（含其前置 PR）单独 `git worktree` 检出后全链绿**；退化成「把增量 patch 单独应用回基线」则无解——线性历史里 PR-2 至 PR-9 都依赖前序状态。
- 9 个 PR 逐段相加 **+57,974 / −5,999 行**（679 个文件改动，含同一行被后续提交再改的重复计）；相对基线一次性 `git diff --shortstat` 为 **526 files / +56,992 / −5,017**。

## 1. 拓扑分析

### 1.1 总量与口径

- `git log --oneline 25f54384..HEAD`：**117 个提交**，HEAD `f6a258e0`，无 merge commit、无空提交（逐提交比对 `^{tree}` 与父提交，0 命中）。
- 逐提交用 `git diff --name-only <sha>^ <sha>` 归模块；行数为 `git show --numstat` 的添加/删除行。
- 下表的「提交数」按提交归属累计：一个提交改两个模块会在两行各计一次，9 模块口径合计 **177 > 117**（不是互斥计数）。

### 1.2 每模块提交数与净增删行数

| 模块 | 提交数 | +行 | −行 | 净 |
|---|---:|---:|---:|---:|
| admin-api | 21 | 14,993 | 972 | +14,021 |
| admin-web | 22 | 8,126 | 920 | +7,206 |
| executor-node | 17 | 10,217 | 2,248 | +7,969 |
| executor-python | 12 | 4,583 | 100 | +4,483 |
| executor-desktop | 19 | 2,565 | 102 | +2,463 |
| packages | 5 | 317 | 54 | +263 |
| examples | 3 | 258 | 49 | +209 |
| scripts | 33 | 12,544 | 529 | +12,015 |
| docs | 45 | 3,238 | 30 | +3,208 |
| .github | 7 | 105 | 0 | +105 |
| （root 文件） | — | 46 | 13 | +33 |

> 行数按目录**最终** diff（`git diff --numstat 25f54384..HEAD -- <dir>`，同一行被后续提交再改只按最终状态计一次）；「提交数」按提交归属累计（`git rev-list --count <base>..HEAD -- <dir>`），一个提交可属多模块，合计 **177 > 117**，非互斥。

### 1.3 跨模块提交（22 个跨 2+ app/packages/examples；35 个跨 9 模块中 2+）

| SHA | 模块 | 提交主题（截断） | +/− |
|---|---|---|---|
| `5fe5b91c` | node/python | task.id 路径穿越加固（双端） | +903/−8 |
| `7fb5f7c6` | node/python | 软链逃逸闸 + 日志 0600 + 平台测试口径 | +426/−27 |
| `4b321ef3` | desktop/node/python | 重定向鉴权按 origin 比较（同批） | +407/−46 |
| `30477979` | desktop/node/python | 日志分页 + python 日志权限对齐 | +1,759/−69 |
| `249ebe81` | desktop/node/python | 部署中断的孤儿进程/临时产物/归因 | +1,311/−39 |
| `89fd3db1` | desktop/node | runProcess abort 闸 + startApp spawn 窗口 | +1,174/−274 |
| `51c52c46` | desktop/node | 停机语义收敛到 abortExecution | +707/−98 |
| `e12c50ad` | desktop/node | execute.ts 切片 1（解释器面） | +984/−639 |
| `671bfefe` | desktop/node | execute.ts 切片 2（git+包渠道） | +748/−256 |
| `496cd6b7` | desktop/node | execute.ts 切片 3（依赖安装面） | +919/−399 |
| `7c26d653` | node/python | execute.ts 切片 4 + python 三处无守卫 | +934/−487 |
| `6bbf906f` | web/packages | 裸入口判定基线 4→0（跨 owner 四脚本） | +424/−99 |
| `9cf91af3` | desktop/node/python | 三处跨端超时漂移统一到 node 值 | +359/−51 |
| `c28ea173` | desktop/node/python | 上传超时扩成三方闸 | +320/−52 |
| `e268027e` | desktop/node | execute.ts 切片 5 + 补 3 处守卫 | +430/−153 |
| `838202bd` | desktop/node/python | 实时日志单行截断 + python pull deadline | +905/−52 |
| `72f380fc` | api/desktop | 死信 TTL 上界 + 512k 跨语言端到端 | +481/−38 |
| `41700f40` | node/python | 函数内提取（最长函数 639→240）+ TTL 钳制 | +733/−31 |
| `62a03d1c` | api/web | 分页越界自愈 + 项目切换器炸壳 + P1 残留 | +397/−64 |
| `bbb2ff79` | examples/packages | MCP agent 工具 ↔ admin DTO 契约漂移（两处真错） | +232/−37 |
| `136288e5` | examples/packages | MCP↔DTO 自动对账（+15 处缺上限） | +3,081/−203 |
| `41a45c86` | desktop/packages | MCP 对账扩字节上限/嵌套/query + 桌面深链 | +1,340/−77 |

> 这 22 个提交没有一个能按「一个提交只属于一个模块」放进 7 个模块 PR；`e12c50ad`/`671bfefe`/`496cd6b7`/`e268027e` 四个提交同时改 `apps/executor-node/src/**` 与 `apps/executor-desktop/executor-node-bundle.sha256`，`7c26d653`→`7fda75c4` 是第五组跨提交重签，强行拆文件即触发 `check:desktop-bundle-drift`。

### 1.4 关键依赖（按提交证据）

1. **基线重签先于源文件增长**：`96b0a6ec` 把 `scripts/source-size-baseline.json` 的 `interpreters.spec.ts` 1110→1114、`execute.spec.ts` 2683→2686，而实际值到下一提交 `7fb5f7c6` 才出现（R20 复核 §4；`3991ad9b` 复核回复确认属实并在两条 `why` 留痕）。模块切法会把基线放 scripts PR、源码放 executor PR ⇒ executor PR 单检 `check:size-caps` 红。
2. **守卫归零必须与四脚本迁移同批**：`6bbf906f` 同一提交改 `scripts/check-script-main-guard.mjs`（`$ratchet.maxEntries=0`）、删 `scripts/script-main-guard-baseline.json` 四个 `max:1` 条目，并迁移 `apps/admin-web/scripts/*`（2 个）、`packages/docs-site/scripts/sync-check.mjs`、`examples/scripts/check-task-examples.mjs`。拆开任一侧，ratchet 语义都会报「实测低于 max」或「新增裸比较」。
3. **每次 execute.ts 切片都同步重签桌面 bundle 摘要**：`e12c50ad`、`671bfefe`、`496cd6b7`、`e268027e` 各自同提交更新 `executor-node-bundle.sha256` 的 `source-digest`；`7c26d653` 的 node 源码变更由下一提交 `7fda75c4` 重打并回填摘要。另 `96b0a6ec` 补做了 Round 1 遗漏的 bundle 重打（清单追加一条新摘要）。
4. **守卫命名空间化与合法豁免同批**：`3991ad9b` 把 timestamp 守卫的 `ALLOW:` 改成只认 `ALLOW(timestamp-caliber):`，同提交把 `apps/admin-api/src/modules/capability/capability-activation.service.ts:501` 的注释标记改名（零代码变更）；只合守卫会误报合法 timestamptz。
5. **e2e spec 与登记表/配置同批**：`263cfebb` 新增 `ux-r19-browser-findings.spec.ts`，同时改 `scripts/admin-web-e2e-manual.json`、`scripts/playwright.stub-suite.config.cjs`；`72c7a111` 新增 `ux-r20-browser-findings.spec.ts` 并删 `DashboardEmptyGuide`/`OnboardingGuideCard`，同时删 `scripts/check-brand-drift.mjs` 的 `FOX_PAGES` 行与 `scripts/guard-source-text-contracts.json` 的 STC-043 `reads`。
6. **MCP 对账守卫与被对账代码同批**：`136288e5` 新建 `scripts/check-mcp-admin-dto-reconcile.mjs` + `scripts/mcp-admin-dto-map.json`，同提交修 `packages/mcp-server/src/tools.ts` 的 15 处缺上限；只合 scripts 侧，守卫会对旧 tools.ts 报 15 条 `BOUND_DRIFT`。
7. **CI e2e 接线三面同一事实源**：`91ec0fd7` 新增 `admin-web-browser-e2e` job、`check-admin-web-e2e-wired.mjs`、`scripts/admin-web-e2e-manual.json`；`fc596d68` 把 11 份 spec 接进 `scripts/playwright.stub-suite.config.cjs` 并同步 manual 表。守卫按「specs == CI + 头注 + 手工登记」精确对账，任何一面单独变更都会红。
8. **Round 收口文档跟在代码后**：每轮 `docs: Round N 收口` 是事实快照，不入代码 PR 的同一提交；本计划把每轮文档与当轮代码放在同一 PR，保证 `check:atlas-counts` 等文档计数守卫有对应状态。
9. **web-type-drift 的两个基线必须与新增手写类型同批**（R23 新增）：`7127b8cc` 新建 `apps/admin-web/src/api/pagination.ts` 的 6 个前端包络类型，同提交把 `scripts/web-type-drift-baseline.json` 的 allowlist 与 `scripts/web-type-field-drift-baseline.json` 的 notPairs 各加 6 条（并删已消失的 `PendingDeploymentsResponse` 死豁免）。把基线放 scripts PR、类型放 admin-web PR ⇒ 两侧各红一次（`WEB-TYPE-DRIFT`「新增手写类型 6 处」/ `WEB-TYPE-FIELD-DRIFT`「未配对手写类型增长 6 处」）。
10. **守卫判据与它要抓的代码必须同批**（R22/R23 两例）：`94e63af3` 给 `check-admin-web-e2e-wired.mjs` 加非 push 条件识别，同提交改 `scripts/admin-web-e2e-manual.json`；`10c1b59f` 给 `check-mcp-admin-dto-reconcile.mjs` 加 local 豁免四判据，同提交要求 `scripts/mcp-admin-dto-map.json` 的 `why` 达 24 字——只合守卫侧会对旧映射表报 `MAP_KIND_INVALID`。

## 2. 三种切分方案与对比

### 方案 A：按 Round 切（23 个 PR）

- 每个 Round 一个 PR（3–7 个提交，单 PR 约 1,900–5,139 行改动）。
- **致命点**：R1 收口实测守卫链 **123/135 段（12 段红）**，到 R2 才 **136/136**（见 [ORCHESTRATION-LEDGER](../reports/orchestration-ledger.md) Round 1/2）。R1 单独 PR 必红，实际只能从 R2 起切。
- 优点：边界天然、每 PR 历史状态真实；缺点：23 次全链 CI 与 23 次 review 上下文切换，reviewer 负担最高。

### 方案 B：按模块切（7 个 PR）

- 名义 7 个：admin-api / admin-web / executor-node / executor-python / executor-desktop / packages / scripts+docs。
- **结构上不可行**：35/117 个提交跨 9 模块中 2 个以上、22 个跨 2 个以上 app/packages/examples；不存在「按提交完整分配」的 7 桶方案，必须拆提交或把混合提交硬塞进某个模块。
- **具体红点（已用 git 验证）**：
  - `e12c50ad`/`671bfefe`/`496cd6b7`/`e268027e` 的 node 源码与 desktop `executor-node-bundle.sha256` 同提交：node PR 单检 `check:desktop-bundle-drift` 摘要不符；desktop PR 单检清单指向不存在的源码。
  - `6bbf906f` 把 `packages/docs-site/scripts/sync-check.mjs` 从 `max:1` 降到 0：packages PR 单检时旧基线仍写 `max:1` ⇒ ratchet「低于 max」红；scripts PR 单检时基线已归零但 packages 脚本仍有裸比较 ⇒ 红。
  - `96b0a6ec` 的基线放 scripts PR、`7fb5f7c6` 的源码放 executor-node PR：executor PR 单检 `check:size-caps` 红。
  - `136288e5` 的 `check:mcp-admin-dto-reconcile` 放 scripts PR、`packages/mcp-server/src/tools.ts` 放 packages PR：scripts PR 单检报 15 条 `BOUND_DRIFT`。
  - `72c7a111` 的组件删除放 admin-web PR、`check-brand-drift.mjs`/STC-043 放 scripts PR：admin-web PR 单检 `check:brand-drift` 报「缺少狐狸形象位」。
- 结论：reviewer 虽只看 7 次，但每个 PR 都红/不可合并；CI 省下的次数换来反复返工，**否决**。

### 方案 C：纯分层（基础设施/守卫 → 各端代码 → 文档）

- 29 个 scripts 提交、39 个 docs 提交与代码逐轮交错（19 个提交同时碰 scripts/docs 与 app/package），把全部守卫前置需要重排约 40 个提交；`91ec0fd7` 的 e2e 守卫依赖 R16 的 spec，`136288e5` 的 MCP 对账依赖 R20/R21 的 packages 变更，`3991ad9b` 的守卫依赖 admin-api 注释改名——纯分层不是历史状态，且 PR 巨大（scripts+docs 约 1.5 万行改动）。
- 优点：依赖方向最清晰；缺点：无法保证单 PR 绿，review 面过大，**否决纯形态**。

### 2.4 对比与推荐

| 维度 | A 按 Round（23） | B 按模块（7） | C 纯分层（3） | **C′ 分层分批（9，推荐）** |
|---|---|---|---|---|
| 提交完整性 | 完整 | 必须拆提交 | 需重排/挑拣 | **完整、连续** |
| 单 PR tip 绿 | R2–R23 绿；R1 红 | 多数红 | 不成立 | **9/9 有收口绿证据** |
| reviewer 负担 | 高（23 次） | 低次数、高返工 | 极高（巨型 PR） | **中（9 次，单 PR 3.7–11k 行）** |
| CI 成本 | 23×全链 | 7×但多数白跑 | 3×巨型 | **9×全链** |
| 结论 | 可用但重 | 否决 | 否决 | **推荐** |

**推荐 C′**：以 23 个 Round 收口点为不可拆边界，按依赖阶段合并为 9 个连续区间；每个 PR 的 tip 都是历史收口状态（R2 136/136、R3–R20 136→142/142、R21–R23 143/143），review 量从 23 次降到 9 次，且不牺牲提交原子性。硬约束不是「每个 patch 从基线独立可绿」（无解），而是「按序合并时每个 PR tip 全链绿」——这也是 merge queue 能验证的口径。

## 3. 推荐方案 C′ 落地清单

### 3.1 9 个 PR（标题 / 提交 SHA / 行数 / 测试）

> 每行都先跑 `node scripts/run-guards-chain.mjs`；各 tip 的段数按该提交的 `scripts/guards-chain-steps.json`（PR-1→PR-9 依次 136/136/136/137/139/142/142/143/143 段），均含 `test:docs`。下表「追加测试」为对应 app 单测。

| PR | 标题（Round） | 包含提交（按序，8 位） | diff（相对上一 PR） | 追加测试 |
|---|---|---|---|---|
| PR-1 | 地基：平台/dev + 守卫入口假绿 + R1–R2 收口 | `5b506758 71d44574 5fe5b91c 34fb40bc 30b5d3f2 bd6dad21 9bf38ebc 6890a176 96b0a6ec 7fb5f7c6 7f7c9ba0 c608659b` | 72 文件 +6,133/−639 | `test:api` `test:web` `test:node` `test:python` |
| PR-2 | 守卫入口体系 + 执行器安全加固（R3–R5） | `8a6d93eb 28e20845 4b321ef3 bc42a849 e1773299 30477979 85fbba41 69e71667 77cae005 019381a2 249ebe81 b69fb236 f56f4d77` | 131 文件 +8,167/−534 | `test:api` `test:web` `test:node` `test:python` |
| PR-3 | execute.ts 切片 1 + 批量性能/文本守卫（R6–R8） | `9bedf7c1 89fd3db1 f8a402e6 14f53a13 75152f2d 51c52c46 4800eeaf 55b31d4b 114eb395 3197df44 e12c50ad fe381dcc 5b54aaa4` | 65 文件 +9,178/−1,473 | `test:api` `test:web` `test:node` |
| PR-4 | 执行器切片 2–4 + 桌面 retryable + 基线治理（R9–R11） | `a4c53290 671bfefe 3786c911 a2e1c90a 28b3b7de 3085316d 496cd6b7 6d5cc5c9 5fa26a90 9825f115 2793bc8b 04a18b2c 7c26d653 7fda75c4 bbac7b80` | 61 文件 +7,726/−1,289 | `test:api` `test:web` `test:node` `test:python` `test:desktop` |
| PR-5 | 守卫归零 + 时区/跨端契约 + Python 变异（R12–R14） | `2b47d21a 13720aef 4e8ade6f de871a75 2c00df79 18f75910 05e67a30 7a4011cf 59835f6a a27a59d7 6bbf906f 69920887 9cf91af3 c0c1ffdd 66666b6e` | 90 文件 +7,760/−434 | `test:api` `test:web` `test:node` `test:python` |
| PR-6 | 共享守卫件 + Web P0 + CI 真机验收 + 切片 5（R15–R17） | `e2b5d76a 6c2304fa cee8e825 195ca682 2cb1c169 3eeddec3 f4f7fafc 531a68e4 c28ea173 236009fe 3443e144 1fb6f652 91ec0fd7 37dd51e6 e268027e ec748501 4ca028d1` | 62 文件 +5,591/−460 | `test:api` `test:web` `test:node` `test:python` |
| PR-7 | 日志截断/死信 TTL + e2e 扩面 + Web 深链（R18–R19） | `a65b5c2f 838202bd fc596d68 8092825d 64a555b2 dd07a734 72f380fc 41700f40 263cfebb 36b54920` | 54 文件 +3,720/−241 | `test:api` `test:web` `test:node` `test:python` |
| PR-8 | P1 守卫收口 + MCP↔DTO 对账 + 最终复核（R20–R21） | `3991ad9b 72c7a111 bbb2ff79 a7ee2328 cca7d78c 136288e5 62a03d1c 36387072` | 66 文件 +4,739/−610 | `test:api` `test:web` `test:mcp` |
| PR-9 | 统一分页解析器 + 第三次复核 + 数据量/错误态桌面真机（R22–R23） | `f4dd72f1 94e63af3 25333c86 b0f940b9 1ea0a07e d281f3f6 9ec303a8 7127b8cc 41a45c86 91ad6341 a2783185 f7277c3d 10c1b59f f6a258e0` | 78 文件 +4,960/−319 | `test:api` `test:web` `test:mcp` `test:desktop` |

### 3.2 交付命令模板（按序；上一 PR 合并后再取下一条 tip）

```bash
# 前提：origin/develop == 25f54384；禁止 squash/rebase（会改写审计 SHA）
git switch develop && git pull --ff-only
git switch -c delivery/pr-1 c608659b && git push -u origin delivery/pr-1
# PR-1 合并后重复：
# git switch develop && git pull --ff-only
# git switch -c delivery/pr-2 f56f4d77 && git push -u origin delivery/pr-2
# 其余 PR-3..PR-9 同型，tip 见上表
# PR-9：git switch -c delivery/pr-9 f6a258e0 && git push -u origin delivery/pr-9
```

### 3.3 逐 PR 单独 checkout 验证脚本（**只写，不执行**）

```bash
#!/usr/bin/env bash
# 用法: 保存为 verify-prs.sh 后 bash verify-prs.sh [PR-1 ...]；默认全跑。
# 前提：干净工作树；脚本只读 git（worktree add/remove），不改当前分支。
set -euo pipefail
ROOT="$(git rev-parse --show-toplevel)"
PRS=(
  "PR-1|c608659b|test:api test:web test:node test:python"
  "PR-2|f56f4d77|test:api test:web test:node test:python"
  "PR-3|5b54aaa4|test:api test:web test:node"
  "PR-4|bbac7b80|test:api test:web test:node test:python test:desktop"
  "PR-5|66666b6e|test:api test:web test:node test:python"
  "PR-6|4ca028d1|test:api test:web test:node test:python"
  "PR-7|36b54920|test:api test:web test:node test:python"
  "PR-8|36387072|test:api test:web test:mcp"
  "PR-9|f6a258e0|test:api test:web test:mcp test:desktop"
)
WORK="$(mktemp -d "${TMPDIR:-/tmp}/acf-pr-verify.XXXXXX")"
CUR=""
cleanup() {
  if [ -n "$CUR" ]; then git -C "$ROOT" worktree remove --force "$CUR" >/dev/null 2>&1 || true; fi
  rm -rf "$WORK"
}
trap cleanup EXIT INT TERM
for row in "${PRS[@]}"; do
  IFS='|' read -r name tip tests <<<"$row"
  CUR="$WORK/$name"
  echo "== $name @ $tip"
  git -C "$ROOT" worktree add --detach "$CUR" "$tip" >/dev/null
  [ "$(git -C "$CUR" rev-parse --short=8 HEAD)" = "$tip" ] || { echo "tip mismatch: $name"; exit 1; }
  ( cd "$CUR" && node scripts/run-guards-chain.mjs )
  for t in $tests; do
    ( cd "$CUR" && npm run "$t" )
  done
  git -C "$ROOT" worktree remove --force "$CUR"
  CUR=""
done
echo "all ${#PRS[@]} PR tips green"
```

> 该脚本验证的是**PR tip（自带前置提交）**；不要改成「把 `git diff 上一 tip..本 tip` 应用到 `25f54384`」——那会因上下文缺失直接冲突，且会重现方案 B 的依赖红。

## 4. 风险清单（推荐方案内）

| PR | 单独基于 `25f54384` 应用 | 关键依赖 / 原因 | 缓解 |
|---|---|---|---|
| PR-1 | 仅 tip `c608659b` 绿；**R1 单拆 123/135，12 段红** | R1 遗留守卫红由 R2 `96b0a6ec` 等修 | 禁止把 R1 再拆小；PR-1 固定为 12 提交 |
| PR-2 | 否 | 缺 PR-1 的 `96b0a6ec` 基线（1110/2683）与 `script-entry` 入口工具；`bc42a849` 60 个脚本迁移依赖 | 按序 merge / merge queue |
| PR-3 | 否 | 缺 PR-2 的 `bc42a849`/`69e71667` 入口迁移；`e12c50ad` 的 desktop `source-digest` 依赖 PR-1 基线 | 按序 |
| PR-4 | 否 | `7c26d653` 源码 → `7fda75c4` 重打 bundle（PR-4 内成对，不可再拆）；`5fa26a90` i18n 守卫需要 root/scripts 三面接线 | 按序；`check:desktop-bundle-drift` 作为门 |
| PR-5 | 否 | `6bbf906f` 的 `maxEntries=0` 与四脚本迁移跨 apps/packages/examples/scripts；依赖 PR-1 的 `96b0a6ec`/`7fb5f7c6` 基线状态 | 按序；禁止单拆 `6bbf906f` |
| PR-6 | 否 | `91ec0fd7` e2e 守卫依赖 R16 spec；`e268027e` 是切片 5，依赖 PR-3/4 的切片链 | 按序；首跑 CI 时盯 `admin-web-browser-e2e` |
| PR-7 | 否 | `fc596d68`/`263cfebb` 依赖 PR-6 的 e2e 守卫与 manual 计数；`72f380fc` 死信 TTL 与 executor 常量同源 | 按序 |
| PR-8 | 否 | `136288e5` 扩展 PR-6 的 `check-shared-lib-declarations` 并依赖同 PR 的 packages 修复；`62a03d1c` 的 timestamp 守卫依赖同 PR 的 `3991ad9b` | 按序 |
| PR-9 | 否 | `7127b8cc` 的 6 个新前端类型必须与 `web-type-drift` / `web-type-field-drift` 两个基线同批；`a2783185` 是 `7127b8cc` 的**契约回滚**（`lenientItems` 例外），两者不可拆、且必须保持「先加严后恢复」的顺序；`10c1b59f` 的 local 判据要求同提交的映射表 `why` 达 24 字 | 按序；最后合入 |

**已知风险**：R1 的 12 段红是**历史事实**（Round 1 收口 123/135），不是本计划引入；PR-1 必须包含 R2 的 5 个提交（`6890a176`/`96b0a6ec`/`7fb5f7c6`/`7f7c9ba0`/`c608659b`）才能达到 136/136。上表「否」指把该 PR 的增量 patch 单独应用回基线；按本计划**按序合并**时，每个 PR tip 都绿（见 §0 的硬约束口径）。冻结棘轮（`MIN_SPECS=30`、`MIN_SCANNED_TS=608`、`MAX_MANUAL_SPECS=5`）若在合并期间有人改动 spec/源码，需同批更新常量，否则 PR 会红。

## 5. push 前最终 checklist

### 5.1 分支保护

- [ ] `develop` 与 `main` 均：禁止直接 push / force push / 删除；要求 PR、1–2 名 module owner 审批、stale approval dismiss、conversation resolution。
- [ ] Required checks：`branch-topology-guard`、`selftests`、`admin-api-test`、`admin-web-test`、`admin-web-browser-e2e`、`executor-node-test`、`executor-python-test`、`desktop-bundle-drift`、`desktop-selftests`、`docs-site-build`、`lockfile-integrity`。
- [ ] 开启 merge queue；**只允许 merge commit，禁止 squash/rebase**（保留 117 个审计 SHA）；若仓库强制 linear history，需先关闭，否则 queue 会重写 SHA。
- [ ] 确认 `develop` 的 `delete_branch_on_merge` 已被 `branch-topology-guard` 覆盖（该 job 会防 develop 被误删）。

### 5.2 CI 首跑要盯什么

- [ ] **R17 新增 job（任务书称两个；实际 `.github` diff 只有 1 个）**：`admin-web-browser-e2e`（`91ec0fd7`，job 数 51→52）；R18 `fc596d68` 把它扩到 12 spec/96 例、timeout 35min。首次 ubuntu 跑要盯 `npx playwright install --with-deps chromium`（apt 源/`google-chrome.list` 清理）、cache key `runner.os-playwright-<version>` 命中、96 例（尤其 dark-parity 52 例截图）、`test-results` artifact 上传。
- [ ] `desktop-bundle-drift`：6 个 bundle 清单变更（`96b0a6ec` + `e12c50ad`/`671bfefe`/`496cd6b7`/`e268027e`/`7fda75c4`）首次在 ubuntu 真跑；语义闸看 `source-digest`，字节闸看 `index.js`（ncc 路径相关，本地不可复算）。
- [ ] `selftests` job：R21 新增 `check:mcp-admin-dto-reconcile` step（`136288e5`），R22/R23 又扩到 `@Min`/枚举/正则/UTF-8 字节/嵌套/query 幽灵参数与 local 四判据（`94e63af3`/`41a45c86`/`10c1b59f`）；失败先看 `BOUND_DRIFT`、`ENUM_DRIFT`、`PAIR_FLOOR` 还是映射表过期。
- [ ] 四端基线：R23 记录 admin-api 657 suites/10,417、admin-web 479 files/3,701、executor-node 87 suites/2,244、executor-python 2,474 collected/2,469 passed、mcp-server 14 files/399；ubuntu 首跑若少/多几个多为平台 skip，需逐项对账而非直接放宽。
- [ ] `branch-topology-guard`：确认 origin/develop 存在且未被删；CI 的 push 触发只监听 develop。

### 5.3 回滚方案

- [ ] push 前在本地给基线打标签（例如 `pre-r22-delivery` 指向 `25f54384`），保留 `backup/pre-author-fix` 作为双保险。
- [ ] 单个 PR 未合就红：在 PR 分支修 forward，重跑 `node scripts/run-guards-chain.mjs` + 该 PR 追加测试；不要跳过 red check。
- [ ] 已合入 develop 后红：按 PR 逆序 revert（`git revert -m 1 <merge_sha>`），先回滚最新 PR；涉及跨提交基线+源码的成对提交（`96b0a6ec`↔`7fb5f7c6`、`7c26d653`↔`7fda75c4`）必须成对回滚，否则 `check:size-caps`/`check:desktop-bundle-drift` 会继续红。
- [ ] main 红：若已从 develop 合 main，先在 develop 上 revert 并重跑全链，再以 revert PR 合 main；不要在 main 直接 force push。回滚后重跑 `git diff --shortstat <tag>..HEAD` 与 `node scripts/run-guards-chain.mjs` 留证。

## 6. 本文核对

- 提交总数 117：`git log --oneline 25f54384..HEAD | wc -l` = 117（HEAD `f6a258e0`）；跨模块 22 / 35 由逐提交 `git diff --name-only` 统计。
- 每 PR 行数：`git diff --shortstat <上一 tip>..<本 tip>`；逐 PR 相加 +57,974/−5,999，最终 `git diff --shortstat 25f54384..f6a258e0` = 526 files/+56,992/−5,017。
- 验证脚本仅做 `bash -n` 语法检查，未执行；`npm run test:docs` 本机实测 **exit 0**（6 项文档守卫 + 各自 selftest 全过）。
