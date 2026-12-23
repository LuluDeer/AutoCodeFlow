# 契约测试与自测脚本
> 所属: docs/atlas/07-testing · 最后核对: 2026-12-22 · 对应代码: packages/contract-fixtures/、scripts/*selftest*（47 个）、docs/VERIFY-MATRIX.md、docs/archive/plans/windows-testing-plan.md

## 契约测试：contract-fixtures 的四个消费测试

`packages/contract-fixtures/`（QA-07）= `contract.json` + `README.md`，是四个客户端包共享的**语言无关契约向量**——单一事实源。固化的信封语义（源头 `apps/admin-api/src/common/interceptors/response.interceptor.ts`）：

1. **envelope**：成功响应一律 `{ code, message: "success", data }`；客户端必须拆出 `data`，`data: null` 拆包结果为 `null`。
2. **passthrough**：非信封形态的 body 原样返回（数组永远不是信封）。
3. **2xx 区间**：200..299 一律按成功处理。
4. **错误体 detail 提取顺序**：`message`(string) → `message`(string[], `"; "` 连接) → `error`(string) → 空串（不得吞原始状态码/文本）。

四端测试加载**同一份文件**断言，杜绝"信封拆包缺陷四端各修各的、测试向量各自漂移"再发生（第八轮教训）：

| 消费测试 | 语言/框架 | 运行命令 |
|---|---|---|
| `packages/acf-cli/src/__tests__/client.test.ts` | TS / vitest | `npm run test:cli` |
| `packages/mcp-server/src/__tests__/api.test.ts` | TS / vitest | `npm run test:mcp` |
| `packages/autocodeflow-node-sdk/src/__tests__/contract.test.ts` | TS / jest | `npm run test:node-sdk` |
| `packages/autoflow-sdk/tests/test_contract.py` | Python / pytest | `npm run test:sdk-py` |

第五个消费方是文档侧：`packages/docs-site/scripts/sync-check.mjs`（DOC-09，CI `docs-site-build` job 连跑其 selftest）把契约面七项机检进站点文档（版本号/截断常量/failureReason 枚举/env 注入表/能力矩阵等，改源头没同步站点时 CI 变红）。契约细节与向量结构见 [contract-fixtures](../02-packages/contract-fixtures.md)。

另一条契约防漂移链（生成物入库 + CI diff，ARCH-23）：改 DTO/装饰器后必须 `npm run openapi:export`（admin-api）+ `npm run gen:api-types`（admin-web）并提交产物，CI `api-types-drift` job 对两份生成物做 `git diff --exit-code`。

## 何时要动 contract.json

- admin-api 改了 `ResponseInterceptor` 信封语义、错误体形状、2xx 判定边界 → 四端语义实质变化，更新向量后四端测试必须全绿。
- 新增客户端包 → 消费同一份 `contract.json`，不要另造样例（见 [testing-conventions](testing-conventions.md)）。
- 仅改某端内部实现、向量全绿 → 不动 fixture。

## scripts/ 下 *selftest* 清单（47 个，`ls scripts/*selftest* | wc -l` 核实）

> **2026-12-22 实跑**口径：`ls scripts/*selftest* | wc -l` = **47**（上一版 46 是 **2026-12-10** 的快照；本轮 R34 新增 1 个 glob 成员 `platform-logs-config.selftest.mjs`——compose 两个 executor 的 `LOG_FORMAT=json` 与 promtail JSON pipeline 的离线配置断言）。
> 组成（逐一对应，合计 47）：**43 个自测脚本** ＋ **3 个守卫本体**
> （`check-desktop-selftests-wired.mjs` / `check-race-selftests-wired.mjs` / `check-selftests-wired.mjs`
> ——名字含 `selftests` 才落进这个 glob）＋ **1 个非脚本**（`race-selftests-parent-exempt.json`，父脚本豁免表）。
> 43 + 3 + 1 = 47。
> 下面两张表按「门禁级 / 工具自检」列 **18 个** glob 成员（另 `check-migrations.mjs --selftest` 靠标志触发、文件名不含 selftest，不是 glob 成员，不计入 47）；其余 **14 个**见本节末尾「其余工具自检（14 个）」；剩下 **15 个**（3 守卫本体 + 1 json + 11 个 R11–R18 真机回归）见下方提示。18 + 14 + 15 = 47。
>
> ⚠️ **下面三张表之外还有 15 个 glob 成员**（逐类列全，不再遗漏）：
> - **3 个守卫本体**：`check-desktop-selftests-wired.mjs`（`npm run check:desktop-selftests-wired`）、`check-race-selftests-wired.mjs`（`npm run check:race-selftests-wired`）、`check-selftests-wired.mjs`（`npm run check:selftests-wired`，R251「`.selftest.` 命名即接线契约」）。
> - **1 个非脚本**：`race-selftests-parent-exempt.json`（父脚本豁免表）。
> - **11 个未入表自测**（多数是 R11–R18 新增的**真机并发/幂等**回归，需 docker + 真 PG，分钟级）：`check-brand-drift.selftest.mjs`、
>   `deploy-rollback.selftest.sh`、`executor-protocol-layer-race-selftest.mjs`、`executor-register-race-selftest.mjs`、
>   `executor-token-cross-instance-selftest.mjs`、`executor-token-idempotency-selftest.mjs`、`health-snapshot.selftest.mjs`、
>   `heartbeat-dispatch-race-selftest.mjs`、`run-heartbeat-race-selftest.mjs`、`run-pg-race-selftests.mjs`、
>   `verify-smoke-selftest.sh`。
>   其中 `executor-protocol-layer-race` **有 npm script（`test:executor-protocol-layer-race`）但没进任何链** ⇒ **「存在但永不执行」**（这正是 `check-race-selftests-wired` 守的那类腐烂）；`heartbeat-dispatch-race` **在 `test:guards:selftests` 链内**，但**整个 `test:guards:selftests` 本身不进 `test:guards:chain`**（`check-race-selftests-wired.mjs` 的输出已明写「父脚本接线：test:guards:selftests 未进链，**显式豁免**：含 heartbeat-dispatch-race 恒红项（R18-B 活缺陷，20/20 轮违反 oversell）；修复属 apps/** 写域」）；`health-snapshot.selftest.mjs` / `verify-smoke-selftest.sh` 连 npm script 都没有。

### 独立真机/契约门禁（跑真实进程或真实配置）

| 脚本 | 一句话 | 运行命令 |
|---|---|---|
| `nginx-sse-selftest.mjs` | BUG-17：真 nginx 反代下 SSE 长流语义（缓冲/读取超时/连接复用），部署前代理层门禁 | `npm run test:nginx-sse` |
| `qa05-callback-tier-selftest.mjs` | QA-05 第四档：回调入口 10k 条/分钟真机验收（真实 execution fixture，非 load-test 幂等分支充数） | `npm run test:qa05-callback-tier` |
| `registry-npm-config.selftest.mjs` | 校验 `apps/registry-npm/config.yaml` ↔ `docker-compose.yml` ↔ README 三处配置一致 | `npm run test:registry-npm` |
| `bug18-private-registry-selftest.mjs` | BUG-18 私服 npm/PyPI 契约；默认 `--dry-run` 源码断言（CI 只跑此形态），live 起临时 PyPI uvicorn + 一次性 Verdaccio 容器 | `npm run test:private-registry`（dry）/ `npm run test:private-registry:live` |
| `bug18-private-registry-dispatch-selftest.mjs` | executor 侧互补：拉起**真实 executor-node 进程**走私服依赖安装链路，凭据不落任务树 | `npm run test:private-registry:dispatch` |
| `arch31-multi-instance-selftest.mjs` | ARCH-31：两个**真实 admin-api 进程**共享 PG+Redis（迁移链真跑）的多实例一致性 + 调度 Leader 单点性 | `npm run test:arch31-multi-instance` |
| `arch31-rollout-cross-instance-selftest.mjs` | 真实 canary 灰度 + 心跳落在非属主实例 | `npm run test:arch31-rollout` |
| `arch31-outbox-claim-selftest.mjs` | outbox 行级 claim 的双实例 DB 级并发竞争（SSRF 纪律禁回环，故不走 HTTP 回调面） | `npm run test:arch31-outbox` |

### 脚本自检（验证 scripts/ 工具自身的纯函数判据，零外部依赖，秒级）

| 脚本 | 一句话 | 运行命令 |
|---|---|---|
| `check-migrations.mjs --selftest` | check-migrations.mjs 判据自检（临时目录构造迁移/注册表矩阵；**靠 `--selftest` 标志触发、文件名不含 selftest，不是 `scripts/*selftest*` glob 成员，不计入 47**） | `node scripts/check-migrations.mjs --selftest`（CI `check-migrations` job 内先跑自检再跑判据） |
| `audit-verify.selftest.mjs` | audit-verify.mjs 纯函数自检（零 DB），CI 私服审计链的判据侧 | `node scripts/audit-verify.selftest.mjs` |
| `chaos-drill.selftest.sh` | chaos-drill.sh 纯函数自检 + `bash -n` 语法检查（QA-06 混沌演练的判据侧） | `bash scripts/chaos-drill.selftest.sh` |
| `demo-seed.selftest.mjs` | demo-seed.mjs 纯函数自检 | `npm run demo:seed:selftest` |
| `demo-failure-seed.selftest.mjs` | demo-failure-seed.mjs 纯函数自检 | `npm run demo:failure:seed:selftest` |
| `load-test.selftest.mjs` | 压测工具判据自检（百分位/终态重复判定/429 退避/错误分类/envelope/参数边界） | `node scripts/load-test.selftest.mjs` |
| `micro-benchmark.selftest.mjs` | 微基准脚本自检 | `npm run bench:micro:selftest` |
| `check-live-probes-intact.selftest.mjs` | `check-live-probes-intact.mjs` 的真子进程 CLI 黑盒自检（只 spawn 真 CLI 断言退出码，补进程内 `--selftest` 漏掉的 main 退出码分支） | `npm run check:live-probes-intact`（或 `node scripts/check-live-probes-intact.selftest.mjs`） |
| `demo-headless-agent.selftest.mjs` | `demo:headless-agent` 的 workDir 清理契约自检（零依赖静态文本锚点，删清理即转红；R251 新接线） | `npm run check:demo-headless-agent-selftest` |
| `dev-supervisor.selftest.sh` | `make dev` 监工的多服务并行 / 整组回收 / 信号转发 15 条断言（防 bash 3.2 `wait -n` 回归） | `npm run test:dev-supervisor` |
| `verify-e2e-migration-readiness.selftest.sh` | E2E 迁移就绪守卫的「有牙」自检（假 pg stub + 可控迁移数，4 例断言退出码/文本，不连真库） | `npm run check:e2e-migration-readiness` |

### 其余工具自检（14 个，补齐上面的清单；命令已对根 `package.json` / ci.yml 核实）
| `demo-employee-desk-seed.selftest.mjs` | 员工工位演示种子（`scripts/demo-employee-desk-seed.mjs`）的幂等/回滚自检：纯函数摘要 + 参数解析断言，不连库 | `node scripts/demo-employee-desk-seed.selftest.mjs`（秒级，无 docker 依赖） |
| `platform-logs-config.selftest.mjs` | R34 F8：compose 两 executor 的 `LOG_FORMAT=json` 默认、promtail 仅 executor JSON pipeline（`level` label、`traceId` 不进 label）与 `.env.example` 的离线断言 | `node scripts/platform-logs-config.selftest.mjs`（12 条，秒级无 docker） |

| 脚本 | 一句话 | 运行命令 |
|---|---|---|
| `alertmanager-hmac-proxy.selftest.mjs` | 告警代理的 HMAC 签名判据 | `npm run test:alert-proxy`（ci.yml `check-migrations` job 直接跑脚本） |
| `arch31-outbox-duplication-selftest.mjs` | outbox 重复消费的幂等判据（与 claim 版互补） | `npm run test:arch31-outbox-dup` |
| `bug07-windows-selftest.mjs` | Windows 路径/编码兼容判据（仅 windows runner 有意义） | `node scripts/bug07-windows-selftest.mjs`（ci.yml `windows-node-tests`） |
| `control-plane-pull-selftest.mjs` | 控制面反向拉取（pull 派发的控制面侧） | `npm run test:control-plane-pull` |
| `demo.selftest.sh` | `demo.sh` 的纯逻辑自检（端口/`.env.demo`/预检） | `npm run demo:selftest` |
| `deploy.selftest.sh` | `deploy.sh` 双模 8 阶段纯逻辑自检（**87 项**，2026-11-07 实跑 `bash scripts/deploy.selftest.sh` 的「结果: N 通过」；上一版写 69 项是 **2026-10-30** 的快照） | `npm run test:deploy-script`（ci.yml `selftests`） |
| `ha-compose-selftest.mjs` | HA compose 拓扑与健康检查判据 | `npm run test:ha-compose` |
| `install-artifact-sha256.selftest.sh` | 安装产物摘要校验判据（依赖打包产物） | `bash scripts/install-artifact-sha256.selftest.sh`（ci.yml `check-migrations` job） |
| `oidc-sso-selftest.mjs` | OIDC 单点登录判据（jwks/issuer/映射） | `npm run test:oidc-sso` |
| `pg-restore.selftest.sh` | 备份可恢复性演练自检 | `npm run test:pg-restore` |
| `pull-dispatch-selftest.mjs` | 执行器 pull 派发判据（executor 侧） | `npm run test:pull-dispatch` |
| `reset-admin-password.selftest.sh` | 重置口令脚本的 dry-run 路径判据（不碰 DB） | `bash scripts/reset-admin-password.selftest.sh`（无 npm 入口，手动跑） |

> 规律：凡"自检"后缀 = 验证**工具脚本自身**的判据（改 `load-test.mjs` 跑 `load-test.selftest.mjs`）；凡无后缀直挂 selftest 名（nginx-sse/arch31/bug18/qa05）= 本身就是**真机门禁**（改被验证的链路时跑它）。

## CI 与本地的分工（ci.yml 核实）

| 类别 | CI 是否跑 | 形态 |
|---|---|---|
| 判据型 `check-*.mjs --selftest` | 是 | `check:*` = `--selftest && 主跑`；本地 `test:guards:repo` 与 CI `check-migrations` job **两面接线**，`check:guards-wired` 管这条（**91 接线 / 89 有自检 / 88 两面都跑**，2026-11-07 实跑；上一版写「45 接线 / 46 有自检」是 **2026-10-30** 的快照） |
| 真机/行为型自测（`nginx-sse` / `qa05-callback-tier` / `arch31-*` / `oidc-sso` / `ha-compose` / `pull-dispatch` / `control-plane-pull` / `registry-npm` / `bug18-*` / `chaos-drill` / `deploy` / `pg-restore`） | 是（`selftests` job 各 step，或各自 job） | 串行真机门禁；只有 `:live` 形态（需 docker + 一次性 Verdaccio）留给本地/真机轮 |
| 工具自检（`audit-verify` / `load-test` / `alertmanager-hmac-proxy` / `install-artifact-sha256` / `bug07-windows` / `demo-seed` / `demo-employee-desk-seed` / `demo-failure-seed` / `micro-benchmark` / `reset-admin-password`） | 部分 | 前五个在 ci.yml（`selftests` / `check-migrations` / `windows-node-tests`）；`demo-seed` / `demo-failure-seed` / `micro-benchmark` / `reset-admin-password` 不在 ci.yml，随对应工具改动手动跑，秒级 |

## 真机矩阵（既有文档，直接链接）

- [docs/VERIFY-MATRIX.md](../../VERIFY-MATRIX.md) — QA-04 真机验证矩阵 Checklist：把十五轮真机验证（V 系列）"单测全绿 ≠ 能跑"的教训固化为**按改动类型必跑**的清单。
- [docs/archive/plans/windows-testing-plan.md](../../archive/plans/windows-testing-plan.md) — Windows 深度测试任务书（R13–R16 路线）：逐轮任务、验收标准、已知风险点（附源码位置）与问题回传格式。

## 失败时先看什么

1. **契约四端红**：基本是信封/错误体语义在 admin-api 侧变了——先看 `apps/admin-api/src/common/interceptors/response.interceptor.ts` 的最近改动；四端同时红属**预期联动**，改完 `contract.json` 需四端同步过并更新 [contract-fixtures 文档](../02-packages/contract-fixtures.md)。
2. **`--dry-run` 与 live 形态**：CI 只跑 dry-run 源码断言；live 需 docker + verdaccio/uvicorn，失败先看容器/端口而非代码。
3. **arch31 / nginx-sse / qa05 真机门禁红**：这类脚本断言真实进程行为，先确认 PG/Redis/admin-api 健康、端口无占用，再查业务回归；nginx-sse 依赖 `infra/nginx/default.conf`，改反代配置后必跑（见 [nginx-and-reverse-proxy](../06-infra/nginx-and-reverse-proxy.md)）。
4. **自检类红**：只可能是对应 scripts 工具本身被改坏，直接对照被自检脚本的 diff。
5. 全部脚本头注都写明"为什么必须真机跑/为什么用 DB 级并发"等裁定依据，排查前先读头注，别按猜的语义改断言。
