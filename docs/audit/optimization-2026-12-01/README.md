# 全仓优化审计（2026-12-01）

> 本目录是 2026-12-01 一轮「只读并发审计 → 主控复核 → 修复+反证」的完整留档。
> 审计基线：`develop` / HEAD `28f8f41d`；十篇报告全部由独立只读 agent 产出，
> 每条发现带 `file:line`、触发路径、影响量级、最小修法与验证命令。
> 维护规则：报告只记录当轮证据，不随代码更新；落地状态以「已落地修复」表为准。

---

## 1. 十篇报告

| 报告 | 范围 | 最高优先级发现 |
|---|---|---|
| [api-perf.md](api-perf.md) | admin-api 热路径、回调、分页、日志、SSE、通知 | C1 回调鉴权每请求两次 bcrypt（cost 12）打满线程池 |
| [web-perf.md](web-perf.md) | admin-web 首屏/运行时、构建产物、部署面 | F1 i18n 全量进首屏 195.3 KB gz；F2 `/login` 下载整壳层 |
| [web-runtime-round2.md](./web-runtime-round2.md) | admin-web 运行时数据获取与渲染（二轮） | R1 项目筛选态 KPI 停更 / R2 任务表单 6 路裸 fetch |
| [api-runtime-round2.md](./api-runtime-round2.md) | admin-api 运行时数据层（二轮） | R1 /applications 无界全表读 / R2 executor-packages total 被游标污染 / R3 审批收件箱逐行 findOne |
| [executor-runtime-round2.md](./executor-runtime-round2.md) | executor-node/python 运行时（二轮） | R6 task.id 路径穿越进删除路径（P0/P1） / R1 pull 无退避 / R2 node 无内存上限 |
| [executor-runtime.md](executor-runtime.md) | executor-node / python / desktop | P0 完整 git 缓存上 `--unshallow` 硬失败，同仓后续执行全挂 |
| [dead-code.md](dead-code.md) | 死文件、重复实现、死配置 | A 档 7 项可安全删除；e2e 仍在驱动已下线 UI |
| [correctness-security.md](correctness-security.md) | 认证/RBAC、审批四眼、回调、产物、SSRF | 审批重放用脱敏台账参数重建入参，四眼对账失效 |
| [test-suite.md](test-suite.md) | 测试规模、耗时结构、flaky、CI 分片 | admin-api 713s 中约 78% 是 ts-jest 逐文件类型检查 |

## 2. 已落地修复（本轮，未提交）

| 项 | 来源 | 效果（实测） | 验证 |
|---|---|---|---|
| 死代码 A 档删除 | dead-code A-1..A-7 | 8 文件 / 781 行 + 23 个 i18n 键删除 | `tsc -b`、定向 vitest 61 例、`lint:i18n`、`i18n-orphans` 全绿 |
| `/login` 壳层分包（F2） | web-perf F2 | 首屏 33→24 资源、JS gz 588.4→524.3 KB（−64.1 KB），请求 34→25 | `build` + first-paint 新增 5 条断言（含反证） |
| executor-node git 缓存 P0 | executor-runtime 发现 1 | 同一 repoUrl 连续 4 次执行 4/4 成功（修复前第 3 次起必失败） | 5 条先红后绿 jest；真实 git file:// 复现；全量 1969 通过 |
| 回调鉴权单次 bcrypt（C1） | api-perf C1 | 同一请求 bcrypt 2→1，TTL 内重复请求 0 次 | 定向 jest + tsc + eslint（见交接数字） |
| admin-api 测试转译模式 | test-suite P1 | 全量 713s→约 155s，用例数不变 | 同代码同 10039 用例；`typecheck:specs` 仍为类型门 |
| 守卫链四红灯修复 | 本轮开工基线 | lint:api / test:docs / desktop-selftests / atlas-counts 全绿 | 各守卫 exit 0（docs 索引即本目录） |

## 3. 复查命令

```bash
# 首屏（需先 build）
cd apps/admin-web && npm run build
cd apps/admin-web && npx vitest run src/__tests__/first-paint-no-unused-vendor.test.ts

# 回调鉴权 / 执行器 git
cd apps/admin-api && npx jest src/modules/executor/__tests__ --runInBand
cd apps/executor-node && npx jest src/routes/execute.spec.ts --runInBand

# 文档与守卫
cd /data/project/AutoCodeFlow
node scripts/docs/check-docs.mjs && node scripts/docs/check-doc-style.mjs
node scripts/check-size-caps.mjs
```

## 4. 未落地（下一轮候选）

- **F1 i18n 按 key-group 分包**：首屏再降约 155 KB gz，改动面 68 个 group，需路由 loader 配合。
- **审批重放参数保真**（correctness-security 发现 1）：应在审批单上存规范化后的原始参数或可复原引用，禁止用脱敏台账 `argsJson` 重建；含脚本/凭据参数时升 P0。
- **审批 TTL / waiting_input 清扫接线**（发现 2）：两个 sweep 已有实现但无生产调用点。
- **广播执行行身份**（发现 3）：`dispatchBroadcast` 不写 executor 身份，stale sweep 与产物归属均失效。
- **python 调度吞吐**（executor-runtime 发现 4/5）：pull 循环顶部 `sleep(1)` 与排队即占槽位。
- **日志背填 O(P²)**（api-perf C3）与 **Dashboard 双轮询**（web-perf F7-d）。
- **e2e legacy helper**（dead-code B-10）：`LegacyFlow` 已删，三份 spec 仍在驱动旧 UI，需按现行工作台重写或明确下线。