# 测试体系审计：规模、耗时结构、flaky 与提速方案

> **日期**：2026-12-01 · **仓库**：`/data/project/AutoCodeFlow` · **HEAD**：`28f8f41d`（develop）
> **机器**：16 核 / 12 GB 内存（审计开始时另有约 8 GB 被桌面会话占用，可用约 3–4 GB）
> **性质**：只读审计。**没有修改任何测试或业务代码、没有执行 git 写操作**；本文是本轮唯一写出的文件。
> **口径**：所有数字均为本机实测，命令逐条写在各表下方。凡是"基线"数字，均指 `docs/archive/reports/project-status-r290-r475.md` §3 的 2026-11-27 快照。
> **同批审计产物**：[api-perf.md](api-perf.md) · [correctness-security.md](correctness-security.md) · [dead-code.md](dead-code.md) · [executor-runtime.md](executor-runtime.md) · [web-perf.md](web-perf.md)。
> **docs 门现状（如实）**：`docs/audit/optimization-2026-12-01/` 目录目前**没有任何入口文档链接**，因此 `scripts/docs/check-docs.mjs` 的判据②（孤儿文档）会把本目录 6 篇全部判红——这是本次审计批次的收口项（在 `docs/README.md` 或 `docs/atlas` 加一行索引即可），与本文件内容无关。

---

## 0. 一句话结论

测试规模不是问题，**编译管线是问题**：admin-api 单次全量 713 s 里有 4/5 花在 `ts-jest` 每个文件的类型检查上——把 spec 转成"只转译不查类型"（类型检查交给已有的 `typecheck:specs`）后，**同一份代码、同样 10039 个用例全绿，墙钟 713 s → 155 s（4.6×），覆盖率门 563 s → 122 s，用例数与覆盖率阈值一字不变**。其次的浪费在守卫链的两段（`check:guard-liveness` 158 s 占 check:* 的 44%）和 python 侧几处真实 sleep。

---

## 1. 实测规模（含与基线漂移）

| 端 | 测试框架 | 实测命令 | 文件 / suite | 用例 | 墙钟 | 峰值 RSS |
|---|---|---|---|---|---|---|
| admin-api | jest + ts-jest | `npx --node-options="--experimental-vm-modules --max-old-space-size=4096" jest --maxWorkers=2` | **630**（628 pass / 2 skipped） | **10048**（10039 pass / 9 skipped） | **712.7 s** | 1.42 GB |
| admin-api（覆盖率门） | 同上 + `--coverage` | `jest --coverage --maxWorkers=4 --silent` | 630 | 10048 | **563.2 s** | 2.22 GB |
| admin-web | vitest（jsdom + forks 池） | `npx vitest run --maxWorkers=4` | **434**（vitest include 口径，含 `*.spec.ts*`；静态 `find -name '*.test.ts*'` 为 432） | **3485**（3484 pass / 1 skipped） | **360.4 s** | 1.00 GB |
| executor-node | jest + ts-jest | `npx jest --maxWorkers=4` | **69** | **1978**（1964 pass / 14 skipped） | **16.3 s** | 937 MB |
| executor-python | pytest（`addopts=-q --cov`） | `.venv/bin/python -m pytest -p no:cacheprovider` | 75 个 `test_*.py`（`testpaths=tests`） | **2122 collected**（2119 pass / 3 skipped） | **247.8 s**（去掉 `--cov`：241.1 s） | 162 MB |
| acf-cli | vitest | `npx vitest run` | 17 | **476** | **29.4 s** | 158 MB |
| mcp-server | vitest | `npx vitest run` | 13 | **393** | **1.5 s**（vitest 自报 duration 930 ms） | 215 MB |
| autocodeflow-node-sdk | jest | `npx jest` | 6 | **151** | **4.3 s** | 494 MB |
| executor-desktop | 自建 selftest | 未实测（见 §8） | — | — | — | — |
| 守卫链（全 135 段） | `run-guards-chain.mjs` | `node scripts/run-guards-chain.mjs` | 135 段 / 21 批 | 133 段 ok / **2 段 FAIL** | **336.2 s**（各段耗时之和 434.4 s） | 2.12 GB |

### 1.1 与 `docs/archive/reports/project-status-r290-r475.md` 基线的漂移（基线已过期，需更新）

| 端 | 基线（2026-11-27） | 实测（2026-12-01） | 差 |
|---|---|---|---|
| admin-api | 582 suites / 9613 tests | **630 / 10048** | +48 suites / **+435 tests** |
| admin-web | 387 files / 3192 tests | **434 / 3485** | +47 files / **+293 tests** |
| executor-node | 64 suites / 1877 tests | **69 / 1978** | +5 / **+101** |
| executor-python | 2010 passed | **2119 passed**（collect 2122） | **+109** |
| acf-cli | 16 files / 466 tests | 17 / **476** | +1 / +10 |
| mcp-server | 12 files / 370 tests | 13 files / **393** | +1 / +23 |
| node-sdk | 6 suites / 151 tests | 6 / 151 | 一致 |

> **测量条件（重要，如实记录）**：审计期间**其他审计 agent 正在同一工作区改动代码**（`git status --porcelain` 在 13:0x 显示 26 条改动，含 admin-web 组件删除、`executor-node/src/routes/execute.ts`、`apps/admin-api/src/modules/agent/agent.controller.ts`、`scripts/source-size-baseline.json`）。开工时工作区是干净的，上述改动是并行会话产生的。因此：① 用例数/耗时对应的是**那一刻的树**，不是 HEAD 的纯字节；② 本轮见到的两段守卫红（§5.3）由这批未提交改动引起，**不是基线缺陷**。

---

## 2. Top 10 慢 suite 与耗时

口径：**in-suite 耗时**取 `jest --json` / `vitest --reporter=json` 的 `endTime - startTime`（同一进程内、编译缓存已由同片其它 suite 预热）。**单文件 `--runInBand` 的墙钟要乘 2–3 倍**，因为它额外付整进程启动 + 依赖图冷编译；两套口径在 §2.2 并列给出，避免误读。

### 2.1 Top 10（跨端，in-suite）

| # | 端 | suite | 耗时 | 用例数 | 结构观察 |
|---|---|---|---|---|---|
| 1 | admin-web | `src/__tests__/task-form-page.test.tsx` | 17.4 s | 49 | 全量 antd 表单树 + 真实渲染，jsdom 首帧贵 |
| 2 | admin-api | `src/modules/notification/channels/__tests__/channels.spec.ts` | 15.9 s | 73 | 4 个渠道实现各建一次重型 fixture |
| 3 | admin-web | `src/__tests__/executor-list-page.test.tsx` | 14.1 s | 14 | 表格 + 虚拟滚动组件树 |
| 4 | admin-api | `src/modules/task/__tests__/task-webhook.wait-wake.spec.ts` | 14.1 s | 6 | **真实定时器/等待唤醒**，用例少但耗时长 |
| 5 | admin-web | `src/__tests__/task-form-draft.test.tsx` | 13.8 s | 12 | 草稿持久化 + 表单重渲染 |
| 6 | admin-web | `src/__tests__/python-multiversion-form-wiring.test.tsx` | 13.7 s | 14 | 多版本表单联动 |
| 7 | admin-web | `src/__tests__/task-list-defects.test.tsx` | 12.3 s | 10 | 列表 + 详情联动 |
| 8 | admin-api | `src/config/configuration.spec.ts` | 12.0 s | 58 | 每次重载 `.env` 语义、重复构造 ConfigService |
| 9 | admin-api | `src/modules/application/__tests__/app-deployment.rollback-cas.spec.ts` | 11.5 s | 3 | 3 个用例 11.5 s：CAS 重试循环用真实退避 |
| 10 | admin-web | `src/__tests__/task-form-ui06.test.tsx` | 11.3 s | 10 | 表单 + 校验链重渲染 |

紧随其后（admin-api）：`route-authz-matrix.spec.ts` 9.7 s、`typeorm-replica.spec.ts` 8.4 s、`executor.controller.spec.ts` 8.1 s、`application.service.spec.ts` 8.0 s、`agent-runtime.service.spec.ts` 7.8 s。

### 2.2 单文件口径对照（`--runInBand`，冷缓存 → 热缓存）

| suite | 单文件墙钟 | 其中用例时间 | 结论 |
|---|---|---|---|
| `executor.service.spec.ts`（428 KB，397 用例） | **13.9 s** | 13.885 s | 单跑时代价≈用例时间；in-suite 只 3.97 s ⇒ **单文件口径高估 3.5×** |
| `task.service.spec.ts`（356 KB，339 用例） | 12.3 s | 12.298 s | in-suite 5.97 s |
| `scheduler.service.spec.ts`（192 KB，180 用例） | 8.7 s | 8.707 s | in-suite 4.32 s |
| `app-deployment.service.spec.ts`（132 KB，109 用例） | 8.5 s | 8.549 s | — |
| `app-error-prototype.spec.ts`（12 用例，冷） | 5.9 s | 5.891 s | **空转成本：+5.9 s 里几乎全是被测依赖的编译** |
| `app-error-prototype.spec.ts`（热缓存，第二次） | **3.3 s** | 3.299 s | 即使只有 12 个用例，**单 suite 地板 ≈3.3 s** |

> 地板效应：630 个 suite 里 **358 个（57%）in-suite 耗时 <1 s**、443 个 <2 s，这 443 个合计只有 297 s ——**说明瓶颈不是用例逻辑，而是"每个文件启动一次编译器"**。这也是 §6 P1 之所以能拿到 4.6× 的根因。

---

## 3. 真正的耗时结构（五类，带证据）

### 3.1 ts-jest 逐文件类型检查（最大头）

- `apps/admin-api/package.json` 的 `jest.transform` 只有 `"ts-jest"`，无 `isolatedModules`、无 `diagnostics:false` ⇒ 每个 spec 都走**完整 TypeScript 语义检查**。
- 实证：把同一棵树用 `["ts-jest", { tsconfig: { isolatedModules: true }, diagnostics: false }]`（**配置文件写在 `/tmp`，不落仓库**）再跑一遍：
  - 全量：**712.7 s → 154.9 s**，`Test Suites: 628 passed / 2 skipped`、`Tests: 10039 passed / 9 skipped` **逐字相同**；
  - 覆盖率门：**563.2 s → 121.9 s**，`All files 91.16 / 78.16 / 86.22 / 92.35` 仍高于 `coverageThreshold`（88/76/81/87）；
  - 各 suite 耗时之和 1346.7 s → 295.0 s；
  - 覆盖率门峰值内存 2.22 GB → 1.55 GB。
- 类型检查并不会因此消失：`apps/admin-api/tsconfig.spec.json` 的 `include: ["src/**/*.ts"]` 已把 spec 纳入，`npm run typecheck:specs` 在 **CI 的 `admin-api-test` job 里紧跟 `typecheck` 之后执行**（`.github/workflows/ci.yml` 的 `Admin-api specs typecheck` 步骤）。

### 3.2 每例重建重夹具 / 重复装配

- `createTestingModule` 在 admin-api spec 里出现 **206 次**；23 个 `src/**` spec 直接 `createNestApplication()`，8 个 import `AppModule`，3 个 `TypeOrmModule.forRoot`（真库）。
- 典型：`channels.spec.ts` 15.9 s / 73 例 —— 4 个渠道类各自重新装配；`configuration.spec.ts` 12.0 s / 58 例 —— 每个用例重新解析 env 语义。
- 这类成本**没有被 mock 掉**，但它属于"必要成本"中可优化的一部分：把 `Module` 装配移到 `beforeAll`（当前多处是 `beforeEach`）即可，断言不变。

### 3.3 jsdom 大组件树（admin-web 独有）

- `vite.config.ts` 的 `test.pool: 'forks'`（每文件一个子进程，为规避 jsdom teardown 竞态）、`server.deps.inline: ['monaco-editor']`。
- 434 个文件里 332 个（76%）in-suite <2 s，合计 701 s，墙钟 360 s ⇒ **单文件启动/transform 摊销**（`Duration` 里 import 常占 50%+）。
- 顶层重组件（Task 表单/列表、Executor 列表、Settings 分支页）单文件 11–17 s，全部是"渲染真实 antd 树"而非逻辑慢。

### 3.4 真实定时器 / 长等待

- admin-api：31 个 spec 文件出现 `setTimeout`/`sleep(`；`metrics-stream.controller.spec.ts`、`executions-stream.controller.spec.ts` 用真实 100–200 ms 窗口；`observation-timeout.util.spec.ts` 真实 `sleep(150/200)`。
- python：`test_callback_filename_collision.py::test_cross_process_persists_do_not_collide` **15.01 s**；`test_scheduler.py` 三个心跳重试用例 7.79 / 4.82 / 3.00 s；`test_p2_audit_fixes.py::TestRequestBodySizeLimit` 两个用例 **setup 3.0 s + teardown 5.07 s（×2 = 16.1 s）** —— 这一处就占 python 全量的 6.5%。
- admin-api `forceExit: true` 让每次运行都以 `Force exiting Jest` 收尾（泄漏的 handle 被强杀而不是被清理），见 §4.1。

### 3.5 跨 suite 重复造数与未隔离全局状态

- `process.env.X = …` 直接写在 **14 个** admin-api spec 里；`Date.now()` 出现在 **65 个**、`Math.random()` 8 个。
- 3 个 spec 用正则读实现源码文本 / 3 个用 `TypeOrmModule.forRoot` 连真库：后者在无库环境下会红，CI 靠 services 提供 PG —— 属"环境依赖"而非 flake，但让本地全量无法一键复现。

---

## 4. flaky 清单（按风险）

| # | 端 | 模式 | 证据 | 现状评估 |
|---|---|---|---|---|
| 1 | admin-api | **`forceExit: true`**：Jest 结束时强杀泄漏的 handle | 每次运行末行都是 `Force exiting Jest: Have you considered using --detectOpenHandles` | 把"定时器/连接未关"变成不可见；换 worker 数或排序后可能变成卡死。**建议单独立项**（逐个 suite 用 `--detectOpenHandles` 抓）。 |
| 2 | admin-web | **`dangerouslyIgnoreUnhandledErrors: true`（全域）** | `vite.config.ts`；仓库已加 `src/test-support/unhandled-rejection.ts` 做分类上报 | 已知 teardown 竞态的正当豁免，但它同时吞掉真实浮空拒绝；只能靠日志前缀检索，**无判据**。 |
| 3 | admin-web | **超时预算层层放宽**：全局 `testTimeout: 30_000`，用例内 `15_000`×34、`30_000`×22、`20_000`×22 | `grep -c "}, *[0-9_]*_000)"` 统计 | 预算被用来吸收 transform 抖动，真挂死要 30 s 才现形，信号弱。属"已知技术债"，不建议再加。 |
| 4 | admin-api | **真实时间依赖**：`Date.now()` 65 个文件、`Math.random()` 8 个、真实 `setTimeout` 31 个文件 | `grep -rl "Date.now()" src --include=*.spec.ts` | 目前无红，但 TZ/负载变化是第一嫌疑源。 |
| 5 | admin-api | **分片不均**：`--shard` 按文件哈希，不看耗时 | 实测四片 suite 耗时和 **381/307/312/347 s**（极差 1.24×），用例数 3311/1986/2498/2253（1.67×） | 只影响墙钟，不影响正确性。 |
| 6 | admin-api | **env 门常关**：3 个 spec 用 `rawPgPort === undefined ? describe.skip : describe` | `sop-admin-pull.integration.spec.ts`、`sop-assignment-cancel.integration.spec.ts`、`agent-resume-bullmq.spec.ts`；实测 2 个 suite 报 skipped、9 个用例 pending | **静默覆盖缺口**：默认全量里这些"真 PG/真 BullMQ"用例从不执行，也不在 `admin-api-test` 分片里。 |
| 7 | executor-node | **硬编码端口** | `src/commands.spec.ts:9` `port: 8002`；python 侧默认 `EXECUTOR_ADDRESS=localhost:8001` | 同机跑真执行器时冲突可能（本机当前无监听，未复现）。 |
| 8 | executor-node | 默认 worker 数 = CPU-1 | 本机 16 核 ⇒ 15 worker × ts-jest（单 worker 峰值 ~0.9 GB） | 12 GB 机器上**极易 OOM**；建议显式 `maxWorkers`。本轮实测 4 worker 峰值 937 MB。 |
| 9 | executor-python | `filterwarnings = error` + 逐条三方豁免 | `pytest.ini` 注释 | 升级 starlette/anyio 会直接变红（设计如此，只是要知道）。 |
| 10 | 全端 | 没有 `--retry`（正确） | `ci.yml` 注释记录了 `--retryTimes=2` 曾被静默忽略并删除 | ✅ 保持；不要把 retry 当 flake 解药。 |

> **无 flake 复现**：本轮 admin-api 全量 ×2（默认配置 + 转译配置）、覆盖率 ×2、admin-web 全量 ×1，**零失败**。上表是"结构性风险"而非已复现抖动。夜间 `web-flake-watch` job（ci.yml 尾部）已对 admin-web 全量跑 ×2 观测，本审计未复核其历史日志。

---

## 5. CI 分片与守卫链

### 5.1 admin-api 四分片：文件数均衡，耗时与用例数不均衡

| 分片 | 文件数 | 用例数 | suite 耗时和（实测） | 转译模式下 suite 耗时和 |
|---|---|---|---|---|
| 1/4 | 158 | 3311 | **381 s** | 77 s |
| 2/4 | 158 | 1986 | **307 s** | 58 s |
| 3/4 | 157 | 2498 | **312 s** | 70 s |
| 4/4 | 157 | 2253 | **347 s** | 90 s |

- 文件数几乎完美（158/158/157/157），但**耗时极差 24%**，慢片比均分多 44 s；用例数极差 67%。
- 转译模式下四片压到 58–90 s，**单片差异被压缩到 32 s**（因为大头是固定开销），也就是说 P1 之后"重排分片"的收益自动变小。

### 5.2 `admin-api-coverage` 是同一份套件的第 5 遍

- `ci.yml` 注释已承认这点："每次 push 全量套件已在 admin-api-test 实跑 4 遍（分片），coverage 再跑第 5 遍"，只在 develop push / schedule 触发。
- 实测这一遍 **563 s（9.4 min）**，是**测试类 job 里最长的一段**。

### 5.3 守卫链（`scripts/run-guards-chain.mjs`）：已经很会并行，但被两段拖住

- 现状：135 段 / 21 批，其中 **105 段进并发批（≤4）**、30 段串行；实测总墙钟 **336.2 s**，各段耗时之和 **434.4 s**（并行效率 1.29×）。
- 分段成本（实测，`strings /tmp/chain.log | grep -oE "\[(ok|FAIL)\] … \([0-9.]+s\)"`）：

| 段 | 耗时 | 占比 |
|---|---|---|
| `check:guard-liveness` | **158.2 s** | check:* 总耗时（358.7 s）的 **44%** |
| `check:guards-wired` | 43.4 s | 12% |
| `lint:api` | 34.6 s | lint 总（57.2 s）的 60% |
| `lint:web` | 11.0 s | — |
| `check:spec-coupling-surfaces` | 8.9 s | — |
| `test:agent` | 8.8 s | — |
| `check:ssrf-parity` | 7.8 s | — |
| `check:failure-classifiers` | 7.6 s | — |
| **合计** | check:* 358.7 s / lint:* 57.2 s / test:* 17.4 s | 434.4 s |

- **串行批里的巨块**：`check:guard-liveness` 被显式列入 `SERIAL_CHECK_EXPLICIT`（因为它给 20 个守卫各起 V8 coverage 子进程）。它一个人占掉 47% 的链墙钟。
- **CI 侧结构不同**：`.github/workflows/ci.yml` 的 `check-migrations` job 里串行塞了 **106 个 step**（含 2 次 `npm ci`、`timeout-minutes: 10`），本地 runner 的"分段并发"模型在这里**没有被复用**。

### 5.4 "跑了但恒绿"的空转嫌疑（逐个核过，结论：多数有反永真判据，但有 3 处真实缺口）

| 项 | 实情 | 判定 |
|---|---|---|
| `check:guard-liveness` | 只对 **20/106** 个守卫真跑 V8 coverage，其余 65 个登记在 `UNCOVERED_REGISTRY`（有 reason/owner/review_by），门槛 ≥60% | **不是空转，但覆盖面只有 20%**。它自己耗时 158 s —— 性价比最差的一段。 |
| `test:private-registry:dispatch` | 无 docker 时**显式 SKIP 并 exit 0**（注释已写明"不虚报绿"） | 可接受，但要记得它在本机/无 docker 环境**零信息**。 |
| `check:jest-cli-flags` | 找不到 admin-api jest 二进制时优雅 SKIP | 可接受（同一类）。 |
| 3 个 env 门 spec（§4 #6） | 默认 `describe.skip`，CI unit 分片里**永远 pending** | **真实缺口**：断言存在但从不执行。 |
| `test:docs` / `check:size-caps` | 本轮**红**：① `docs/audit/optimization-2026-12-01/*.md` 引用了并行改动中已删除的源文件；② `agent.controller.ts` 非注释行 1019 > 基线 1017、`execute.ts` 2195 > 2191（并发编辑所致） | **判据有效**（会红、会点名 file:line），红的原因是同批未提交改动，不是基线缺陷。 |

---

## 6. 提速方案（按 ROI 排序）

> 统一原则：**不降低断言强度**。本轮没有任何方案要求删用例；所有"预期节省"都是实测或由实测线性折算，折算处会标注。

### P1（最高 ROI）admin-api：spec 走转译模式，类型检查交给已有的 `typecheck:specs`

**做什么**

1. 在 `apps/admin-api/` 下新增 jest 专用 tsconfig（文件名建议 `tsconfig.jest.json`，与 `tsconfig.spec.json` 并列）：`{ "extends": "./tsconfig.json", "compilerOptions": { "isolatedModules": true } }`；
2. `apps/admin-api/package.json` 的 `jest.transform` 改为 `["ts-jest", { "tsconfig": "tsconfig.jest.json" }]`；
3. 把 `typecheck:specs` 加入本地门禁（`test:unit` 前置或 pre-push），因为 jest 不再替它查类型。

**实测收益（同一份代码、同样 10039 用例）**

| 场景 | 现状 | 转译模式 | 节省 |
|---|---|---|---|
| 全量（2 worker） | 712.7 s | **154.9 s** | **−557.8 s（−78%）** |
| 覆盖率门（4 worker） | 563.2 s | **121.9 s** | **−441.3 s（−78%）** |
| 四片 suite 耗时和 | 1347 s | 295 s | −1052 s（折到单片 ≈ −4.4 min/job） |
| 覆盖率门峰值内存 | 2.22 GB | 1.55 GB | −30% |

**风险**

- jest 内不再报类型错误 ⇒ 类型门必须靠 `typecheck:specs`（**CI 的 `admin-api-test` job 已经在跑这一步**，所以 CI 端强度不变；只有"只跑 npm test 的本地习惯"会变弱，故第 3 条）。
- `isolatedModules` 对 `const enum` / `export =` / 命名空间合并有语义限制：admin-api `src` 实测 **0 处 `const enum`**（`grep -rn "const enum" apps/admin-api/src` 只命中一个变量名 `const enumValues`）。
- ts-jest 对 `{ isolatedModules: true }` 作为**选项**会告警（要求写进 tsconfig），所以方案采用独立 tsconfig 而不是选项。

**验证方式**

1. `npx jest --maxWorkers=4` 与 `npx jest --coverage --maxWorkers=4`：`Test Suites / Tests` 计数与旧口径逐字相同（本轮已验证 628/2 + 10039/9）；
2. `npm run typecheck:specs` 仍绿；
3. **反向验证**：在任一 spec 里故意写 `const x: number = "s"` ⇒ `typecheck:specs` 必须红（证明类型门还在）；
4. 覆盖率阈值：实测 `91.16 / 78.16 / 86.22 / 92.35` ≥ 阈值 `88/76/81/87`（本轮已过）。

### P2（高 ROI）admin-web：把 20 分钟的串行 job 拆成「构建」+「测试分片」

**做什么**：`admin-web-build` 现在是 `lint → i18n → build → vitest run --coverage` 一条龙（实测 vitest 段 360 s，4 worker）。改为两个 job：`admin-web-build` 只做 lint/i18n/`tsc -b` + `vite build` 并上传产物；`admin-web-test` 用 `vitest run --shard=1/2..2/2 --coverage` 分两片消费产物。

**预期收益**：测试段 360 s → 两片各 ~190 s（按 4 worker 线性折算，**折算值**），job 墙钟约 **−3~4 min**；`admin-web-lighthouse` 依赖 build 的逻辑不变。

**风险**：coverage 阈值是全局口径，分片下每片只覆盖一部分 ⇒ 与 `admin-api-coverage` 同样的问题。两个选择：① 分片只跑测试不跑 coverage，另设一个 nightly coverage job（成本回到现状）；② 分片 `--coverage.reporter=json` + 合并（`istanbul-merge`），引入一个新依赖与合并步骤。**推荐①的变体**：只在 develop push 跑一次带 coverage 的整片，PR 跑无 coverage 的两片（PR 快速反馈 + 主干仍有覆盖率门）。

**验证**：两片 `Tests` 之和 == 434 文件 / 3485 用例；`--coverage` 全量跑一次确认阈值仍 ≥ `72/68/62/74`。

### P3（高 ROI，低成本）守卫链：把 `check:guard-liveness` 与 `check:guards-wired` 从串行批挪出来

**做什么**：

1. 把 `check:guard-liveness` 从 `SERIAL_CHECK_EXPLICIT` 移到并发批（它自己起子进程，但每个子进程是独立 `node --selftest`，并发 2–3 无共享状态；实测该段 158 s 里绝大部分是 V8 覆盖率采样的顺序执行）；
2. 更彻底：给它加**内容哈希缓存** —— 被覆盖的 20 个 `check-*.mjs` + 其 selftest 输入未变则直接复用上次结果（写 `artifacts/` 或 node_modules/.cache）；
3. CI 侧把 `check-migrations` job 里 106 个串行 step 改为复用本地 runner 的 21 批模型（`RUN_GUARDS_CHAIN_CONCURRENCY=4`），或至少分成 3 个 job（静态扫描 / 三端探针 / 迁移与 schema）。

**预期收益**：本地链 **336 s → 约 130–150 s**（−186~206 s，实测 158 s 的段被并行/缓存消掉大半）；CI 那个 10 min 超时的 job 预计 −2~3 min（**折算值**，需在 CI 复跑确认）。

**风险**：`check:guard-liveness` 并发时对 CPU 敏感（V8 coverage 采样），可能与 `lint:api` 抢核导致 lint 超时——所以并发批上限保持 ≤4，且 lint 仍在独立串行批。

**验证**：`node scripts/run-guards-chain.mjs` 两遍（全绿/红名单一致）、`--list` 批次数变化、故意让一个守卫红确认仍被点名。

### P4（中 ROI）admin-api 分片按耗时重排

**做什么**：用本轮 `jest --json` 的 `endTime-startTime` 做**贪心装箱**，把 630 个 suite 分成 4 组写进 CI（`--testPathPattern` 四组，或生成 4 个 `--listTests` 文件后 `--runTestsByPath`），保留 `--shard` 作为回退。

**预期收益**：慢片 381 s → 约 337 s（均分），**最慢片 −44 s**（约 −0.7 min）。**P1 落地后这项收益降到 ≤10 s**，所以排在 P1 之后、并标注"可选"。

**风险**：分组表是生成物，suite 增删后需再生成；建议由脚本从上次 JSON 生成，不手工维护。

**验证**：四组文件数之和 630、用例数之和 10048；CI 上四片耗时差 ≤10%。

### P5（中 ROI）python：把 4 处真实等待改成可注入时钟

**做什么**：

1. `test_callback_filename_collision.py`（15.01 s，跨进程写冲突）→ 把"等子进程写完"改为**事件/文件锁信号**而非固定 sleep；
2. `test_scheduler.py` 三个心跳重试（7.79 + 4.82 + 3.00 s）→ 注入 `retry_backoff` 参数（生产默认可注入，测试传 0）；
3. `test_p2_audit_fixes.py::TestRequestBodySizeLimit`（setup 3.02 + teardown 5.07，×2 例 = 16.1 s）→ 复用同一个 TestClient（`scope='class'`），避免每例重启 lifespan。

**预期收益**：约 **−35 s / 248 s（−14%）**（前三项 15+15.6+16.1 的实测和，扣掉改造成本后的保守值）。

**风险**：跨进程用例改成信号等待时，若信号实现有误会变成"偶发通过" ⇒ 必须保留"反证用例"（故意让子进程不写文件，断言必须失败）。

**验证**：`pytest -q --durations=15` 复核耗时；`pytest --cov` 覆盖率不低于 88%；连跑 3 次零抖动。

### P6（可选）admin-web 顶部 5 个重型文件单独成片

**做什么**：把 in-suite ≥11 s 的 5 个文件（task-form-page / executor-list-page / task-form-draft / python-multiversion-form-wiring / task-list-defects）从默认片里摘出来做独立片，与其它的 429 个文件并行。

**预期收益**：默认片末位由 17.4 s 大文件决定 → 均分后**最慢片约 −30 s**（折算）。

**风险**：片数与 worker 调度复杂化；文件变多后 `forks` 启动成本上升（每片都要重启进程）。**收益与 P2 重叠，建议合到 P2 里做**。

---

## 7. 不建议做的项（及理由）

| 项 | 为什么不做 |
|---|---|
| **提高 `testTimeout` / 加 retry 治抖动** | 本仓已实证 `--retryTimes=2` 在 Jest 30 里**根本不存在、一直被静默忽略**并已删除；admin-web 已把全局预算抬到 30 s 并留 34 处 15 s、22 处 30 s 的用例级放宽。再抬只会让真挂死更晚被发现，且把 flake 洗成"看起来稳定"。 |
| **合并 358 个 <1 s 的微 suite 以减少文件数** | 微 suite 合计 297 s，但它们贵在"启动一次编译器"而非用例；合并后单文件 transform 更大、失败定位变差、`--shard` 更不均。断言一条不会少，收益却是负的。 |
| **用 SWC/esbuild 全面替换 ts-jest** | P1 已用**零语义风险**的方式拿到 4.6×；SWC 对 `emitDecoratorMetadata`（Nest DI 命脉）与 `jest.mock` hoisting 有已知差异，迁移风险远大于 P1 之后剩下的收益。 |
| **pytest 上 xdist 并行** | `conftest.py` 有 autouse 的 event-loop 关闭、全局 `WORK_DIR=tempfile.mkdtemp()`、大量真文件锁/子进程用例（35 个文件用 `subprocess`）；并行会引入新的跨进程互踩。当前 4 分钟不值得冒险。 |
| **把 `--onlyChanged` 当门禁** | 已有 `test:quick`（`--onlyChanged --passWithNoTests`）用于编辑循环；门禁必须全量——`--onlyChanged` 依赖 git 工作区状态，CI 浅克隆下语义不成立，且"改了 A 影响 B"这类跨端契约恰恰是本仓踩过的坑（R40 的 `new Controller(...)` 夹具）。 |
| **现在关掉 admin-web `dangerouslyIgnoreUnhandledErrors`** | 会一次性红一片众所周知的 React+jsdom teardown 竞态；`vite.config.ts` 里已写明"彻底关掉的前置条件"（teardown 竞态不再产生 unhandled rejection）。先修库，再关开关。 |
| **把 coverage 分片合并进 4 个 test 分片** | P1 之后 coverage job 只要 ~2 min，合并的收益（省一次跑）小于引入 `istanbul-merge` + 全局阈值跨 job 聚合的复杂度与失真风险。 |
| **把 e2e（真 PG/Redis/浏览器）塞进 unit 分片** | 它们需要 services 与串行（`--runInBand` 已因 `users_email_key` 竞态设定），塞进来只会把分片墙钟拉到 e2e 的量级，并扩大 flake 面。 |

---

## 8. 未测量 / 覆盖边界（如实）

| 项 | 状态 | 原因 |
|---|---|---|
| executor-desktop（65 main selftest + 306 renderer 断言） | **未实测** | 其 `npm test` 串了 40+ 个 selftest 脚本，且依赖打包产物；本轮时间预算优先给了 4 个主端。基线数字未复核。 |
| `admin-api-e2e`（迁移链 + 3 套 e2e + 跨实例 realtime） | **未实测** | 需要真 PG/Redis（本机有 docker 容器但库/schema 状态未知），且该 job 内 `--runInBand` 串行，单跑风险高。 |
| Playwright e2e（`e2e-full`、admin-web 多份 config） | **未实测** | 浏览器套件，超出"不并发轰重型 suite"的边界。 |
| `web-flake-watch` 历史日志 | **未复核** | 需要 GitHub Actions 运行记录（无网络/无 token）。 |
| admin-api 分片在 CI 4 核 runner 上的真实墙钟 | **折算值** | 本机 16 核，只能给 suite 耗时和与线性折算，已在正文标注"折算"。 |

---

## 9. 复现命令（本轮全部数字的出处）

```bash
# 0) 环境
free -g; nproc; node -v            # 12 GB / 16 核 / v26.13.1

# 1) 规模（列表口径，秒级，不跑用例）
cd apps/admin-api && npx --node-options="--experimental-vm-modules" jest --listTests | wc -l        # 630
cd apps/executor-node && npx jest --listTests | wc -l                                               # 69
find apps/admin-web/src -name '*.test.ts*' | wc -l                                                  # 432（vitest include 还含 *.spec.ts* ⇒ 434）
cd apps/executor-python && .venv/bin/python -m pytest --collect-only -p no:cacheprovider | tail -1   # 2122 collected

# 2) 全量与耗时（逐条串行跑，勿并发）
cd apps/admin-api && /usr/bin/time -f 'wall=%es maxrss=%MKB' \
  npx --node-options="--experimental-vm-modules --max-old-space-size=4096" \
  jest --maxWorkers=2 --json --outputFile=/tmp/api-full.json                                        # 712.7 s / 1.42 GB

cd apps/admin-web && /usr/bin/time -f 'wall=%es maxrss=%MKB' \
  npx vitest run --maxWorkers=4 --reporter=json --outputFile=/tmp/web-base.json                     # 360.4 s

cd apps/executor-node && /usr/bin/time -f 'wall=%es maxrss=%MKB' npx jest --maxWorkers=4            # 16.3 s

cd apps/executor-python && /usr/bin/time -f 'wall=%es maxrss=%MKB' \
  .venv/bin/python -m pytest -p no:cacheprovider                                                    # 247.8 s（--no-cov 241.1 s）
cd apps/executor-python && .venv/bin/python -m pytest -p no:cacheprovider --no-cov --durations=15    # 慢例清单

cd packages/acf-cli && npx vitest run ; cd packages/mcp-server && npx vitest run                     # 29.4 s / 1.5 s

# 3) 覆盖率门（CI 等价口径）
cd apps/admin-api && /usr/bin/time -f 'wall=%es maxrss=%MKB' \
  npx --node-options="--experimental-vm-modules --max-old-space-size=4096" \
  jest --coverage --maxWorkers=4 --silent                                                           # 563.2 s / 2.22 GB

# 4) 转译模式对照（配置只写在 /tmp，不动仓库）
cat > /tmp/jest.isolated.config.js <<'EOF'
const pkg = require('/data/project/AutoCodeFlow/apps/admin-api/package.json');
module.exports = { ...pkg.jest,
  rootDir: '/data/project/AutoCodeFlow/apps/admin-api/src',
  transform: { '^.+\\.(t|j)s$': ['ts-jest', { tsconfig: { isolatedModules: true }, diagnostics: false }] } };
EOF
cd apps/admin-api && npx --node-options="--experimental-vm-modules --max-old-space-size=4096" \
  jest --maxWorkers=2 --json --outputFile=/tmp/api-transpile.json --config /tmp/jest.isolated.config.js   # 154.9 s
cd apps/admin-api && npx --node-options="--experimental-vm-modules --max-old-space-size=4096" \
  jest --coverage --maxWorkers=4 --silent --config /tmp/jest.isolated.config.js                            # 121.9 s

# 5) Top N 慢 suite（从 JSON 算，不重复跑）
node -e '
const j=require("/tmp/api-full.json");
j.testResults.map(r=>({f:r.name.split("/apps/admin-api/")[1],d:(r.endTime-r.startTime)/1000,n:r.assertionResults.length}))
 .sort((a,b)=>b.d-a.d).slice(0,15).forEach((r,i)=>console.log((i+1)+". "+r.d.toFixed(2)+"s "+r.n+" tests "+r.f));'

# 6) 单文件口径（冷/热）
cd apps/admin-api && /usr/bin/time -f 'wall=%es maxrss=%MKB' \
  npx --node-options="--experimental-vm-modules" jest --runInBand \
  src/modules/executor/__tests__/executor.service.spec.ts                                            # 13.9 s（热 3.3 s 量级）

# 7) 分片均衡
for n in 1 2 3 4; do npx jest --shard=$n/4 --listTests | wc -l; done                                 # 158/158/157/157
# 分片耗时和：用 /tmp/shardN.txt 与 /tmp/api-full.json 的 endTime-startTime 做交集求和                # 381/307/312/347

# 8) 守卫链
node scripts/run-guards-chain.mjs                                                                    # 336.2 s，2 段红
node scripts/run-guards-chain.mjs --list | tail -2                                                    # 135 段 / 21 批
strings /tmp/chain.log | grep -oE "\[(ok|FAIL)\] [a-z0-9:_-]+ \([0-9.]+s\)" | sort -t'(' -k2 -rn | head
node scripts/check-size-caps.mjs ; node scripts/docs/check-docs.mjs                                   # 本轮两段红的原因
```

---

## 10. 建议的落地顺序（一句话版）

1. **P1**（admin-api 转译模式 + 保留 `typecheck:specs`）：本地 −9.3 min、CI 覆盖率门 −7.3 min、四片各 −4.4 min，**断言与用例数零变化**（已实测同一份 10039 用例全绿）。
2. **P3**（守卫链挪 `check:guard-liveness` + 缓存）：本地链 −3 min，改一个集合字面量即可起步。
3. **P2**（admin-web 拆 build/test 分片）：CI 前端 job −3~4 min，需要定 coverage 口径（建议 PR 无 coverage、develop 全量）。
4. **P5**（python 4 处真实等待）：−35 s，需带反证用例，避免改成"偶发通过"。
5. **P4**（分片按耗时重排）：可选，P1 之后收益 ≤10 s，用脚本生成分组表，别手写。
