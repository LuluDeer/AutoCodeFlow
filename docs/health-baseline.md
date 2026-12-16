# 测试与覆盖率基线（文件名 `health-baseline.md`，与 `/api/health` 服务健康阈值无关）

> 最后更新：2026-12-05（由 `npm run health:snapshot` 生成，**不要手改数字**）
>
> **命名说明（OBS-06，2026-12-16）**：本文件历史文件名沿用 `health-baseline.md`，
> 但内容实际是**测试 / 覆盖率 / 静态度量基线**（四端全量 + 全链 + 度量，每一步记录真实
> exit code），**不是**服务健康阈值基线。服务端 `/api/health/*` 的阈值口径与告警规则见文末
> 「服务健康阈值对照」段，事实源在 `apps/admin-api/src/modules/health/health.service.ts`
> 与 `config/monitoring/alerts.yml`，勿在本文件手填健康阈值数字。

本文件是**可重复**的全仓测试基线：四端全量 + 全链 + 度量，**每一步都记录真实 exit code**。
判据是「与上一次基线相比没有退步」，而不是「某个数字好看」。

## 用法

```bash
npm run health:snapshot            # 全量重建（约 30–40 分钟）
npm run health:snapshot -- --skip-heavy   # 只重建度量段（秒级）
npm run health:snapshot -- --only=admin-api   # 只重跑命中 step（其余沿用上次基线）
```

## 全量结果

| 检查项 | exit | 关键数字 | 耗时 |
|---|---|---|---|
| admin-api 全量（默认环境，`npx jest --coverage`；完整 args 见 `scripts/coverage-snapshot.mjs` 的 `ENDS["admin-api"]`） | **0** | suitesPassed=473 / suitesTotal=473 / testsPassed=8077 / testsFailed=0 / testsSkipped=0 / testsTotal=8077 / coveragePct=93.04 | 164s |
| admin-api 全量（`SELFTEST_SKIP_ENV_FILE=1`，夹具干净态） | **0** | suitesPassed=473 / suitesTotal=473 / testsPassed=8077 / testsFailed=0 / testsSkipped=0 / testsTotal=8077 | 120s |
| admin-web 全量（`npx vitest run`） | **0** | passed=2394 / failed=0 / skipped=1 / total=2395 / coveragePct=84.91 | 774s |
| executor-node 全量（`npm test -- --coverage`） | **0** | testsPassed=1866 / testsFailed=0 / testsSkipped=13 / testsTotal=1879 / coveragePct=92.15 | 18s |
| executor-python 全量（`python3 -m pytest`） | **0** | passed=2552 / failed=0 / errors=0 / skipped=5 / total=2557 / coveragePct=89.27 | 163s |
| 全链 `npm run test:guards:repo` | **0** | parsed=100 / executed=100 / diff=空 | 147s |

> ⚠️ **本次只重跑「executor-python」**（`--only`）：其余 step **沿用上次基线**（`2026-12-05`）、未重跑，其 `coveragePct` 一并保留（不是被擦掉）。全量重建请跑 `npm run health:snapshot`。

> **python 项的 `errors` 语义（R56 实测）**：`fixture` 抛异常与 **collection error**（模块级 raise）在 XML 里**都是 `<error …>`**，计入 `<testsuite errors="N">` ⇒ `passed` 不含它们；**collection error 时 pytest 退出码为 2，但 junitxml 仍会被写出**（实测 1 例 ⇒ `errors=1 / failed=0 / passed=0`），因此 python 行仍可读。
> **python 项的 `skipped` 语义（R55 实测）**：`@pytest.mark.skip` 在 XML 里是 `<skipped type="pytest.skip"/>`；**`@pytest.mark.xfail` 也表现为 `<skipped type="pytest.xfail"/>`** ⇒ **xfail 计入 `skipped`，不计入 `passed`**（实测：加 1 skip + 1 xfail ⇒ `tests=1694 / skipped=2 / passed=1692`）。
> **python 项的 `collected` 是「收集数」，不是通过数**：本仓 pytest 配置下不打印 `N passed` 汇总行（末尾是 coverage 表），所以「是否全过」以 `exit` 为权威、规模用 `--collect-only` 的收集数表示。**不要**把它当通过数用于对比（那会让 +N 看起来像新增通过用例）。

## 度量（静态，不跑测试）

| 指标 | 值 | 说明 |
|---|---|---|
| 守卫链段数（`test:guards:chain`：指针 `scripts/run-guards-chain.mjs` ⇒ 读 `scripts/guards-chain-steps.json` 的 `steps.length`） | **146** | 链的每一段都会被执行，矩阵入口逐条报告；**不要手改这个数**（它由链的事实源机械得出） |
| `scripts/env-switch-known-gaps.json` 条目数 | **0** | 约定缺口；**应为 0**（非 0 即有登记的技术债） |
| blocked 条目数（PLAYBOOK 内「记 blocked」） | **0** | 已正式登记为阻塞的立项数 |
| `source-size-baseline.json` 登记条目 | **98** | 体量棘轮逐文件登记数（`entries` 键下的条目，与 `check-size-caps.mjs` 同一个键） |
| 迁移文件数（`apps/admin-api/src/migrations/*.ts`，不含 spec） | **161** | 由 `check:migrations` 守着注册表 |

## 与上次基线对比

上次基线生成于 `2026-12-05`（读 `docs/health-baseline.json`）。

| 指标 | 上次 | 本次 | 差值 |
|---|---|---|---|
| admin-api 全量（默认环境，`npx jest --coverage`；完整 args 见 `scripts/coverage-snapshot.mjs` 的 `ENDS["admin-api"]`） · testsPassed | 8077 | 8077 | — |
| admin-api 全量（默认环境，`npx jest --coverage`；完整 args 见 `scripts/coverage-snapshot.mjs` 的 `ENDS["admin-api"]`） · suitesTotal | 473 | 473 | — |
| admin-api 全量（默认环境，`npx jest --coverage`；完整 args 见 `scripts/coverage-snapshot.mjs` 的 `ENDS["admin-api"]`） · exit | 0 | 0 | — |
| admin-api 全量（`SELFTEST_SKIP_ENV_FILE=1`，夹具干净态） · testsPassed | 8077 | 8077 | — |
| admin-api 全量（`SELFTEST_SKIP_ENV_FILE=1`，夹具干净态） · suitesTotal | 473 | 473 | — |
| admin-api 全量（`SELFTEST_SKIP_ENV_FILE=1`，夹具干净态） · exit | 0 | 0 | — |
| admin-web 全量（`npx vitest run`） · passed | 2394 | 2394 | — |
| admin-web 全量（`npx vitest run`） · exit | 0 | 0 | — |
| executor-node 全量（`npm test -- --coverage`） · testsPassed | 1866 | 1866 | — |
| executor-node 全量（`npm test -- --coverage`） · exit | 0 | 0 | — |
| executor-python 全量（`python3 -m pytest`） · passed | 2538 | 2552 | +14 |
| executor-python 全量（`python3 -m pytest`） · exit | 1 | 0 | −1 |
| 全链 `npm run test:guards:repo` · parsed | 100 | 100 | — |
| 全链 `npm run test:guards:repo` · exit | 0 | 0 | — |
| 度量 · segments | 146 | 146 | — |
| 度量 · gaps | 0 | 0 | — |
| 度量 · blocked | 0 | 0 | — |
| 度量 · sizeEntries | 98 | 98 | — |
| 度量 · migrations | 161 | 161 | — |

## 已知限制

- **admin-api 全量必须 `--maxWorkers=2`**：默认按 CPU 核数起 worker（本机 12），swap 已满时会被 SIGTERM（R28 实测）；
- 本脚本**不在** `test:guards:chain` 里：全量 30–40 分钟，接进链会让「提交前跑一遍」不可用（链 13 分钟用途不同）；
- 跑不动的一端写「未测」+ 原因，**不许**用历史数字冒充满血当前（R27 教训㊽）。

## 服务健康阈值对照（2026-12-16 核实；事实源 `health.service.ts` / `alerts.yml`）

> 本段是补登的服务健康口径，与上面的测试基线分开维护。阈值均可用配置键覆盖（未设置取默认值）；
> 告警规则事实源为 `config/monitoring/alerts.yml`。

### 健康端点（`apps/admin-api/src/modules/health/health.controller.ts`）

| 端点 | 语义 |
|---|---|
| `GET /api/health` | 公开拨测（简化摘要，带拨测缓存窗口） |
| `GET /api/health/live` | 存活探针（容器健康check 使用） |
| `GET /api/health/ready` | 就绪探针 |
| `GET /api/health/detailed` / `/services` / `/metrics` | 详细健康、分服务状态、度量视图 |

### 阈值 ↔ 判定（`health.service.ts` 构造函数默认值）

| 检查项 | 配置键 | 默认值 | 判定 |
|---|---|---|---|
| 执行器在线率 | `health.executorOnlineRatioMin` | `0.5` | 在线 / 注册总数 < 0.5 判不健康 |
| 磁盘占用 | `health.diskUsageDegradedPercent` / `health.diskUsageUnhealthyPercent` | `85` / `95` | ≥85 degraded，≥95 unhealthy |
| 堆占用 | `health.heapUsedDegradedPercent` / `health.heapUsedUnhealthyPercent` | `85` / `95` | ≥85 degraded，≥95 unhealthy |
| 队列延迟 / 等待 | `health.queueDelayedMax` / `health.queueWaitingMax` | `500` / `1000` | 超过即告警级 |

### 告警规则（`config/monitoring/alerts.yml`，Prometheus 规则）

| 规则 | 触发条件 | 级别 | 持续 |
|---|---|---|---|
| `InstanceDown` | `up{job="autocodeflow-admin-api"} == 0` | warning | 5m |
| `AUTOFLOW_METRICS_TARGET_DOWN` | `up{job=...}` 缺失（absent） | critical | 5m |
| `AUTOFLOW_SCHEDULER_DOWN` | 调度器处理速率 `sum(rate(...)) == 0` | warning | 5m |

> 残余缺口（OBS-02）：磁盘 / 堆 / 执行器满载三态目前没有机器可读的导出面；上表规则与阈值
> 的完整对齐需在补齐导出面后复核。
