# capability 模块 — 能力注册、解析与治理

> 所属: docs/atlas/01-apps/admin-api/modules · 最后核对: 2026-12-22 · 对应代码: apps/admin-api/src/modules/capability

## 职责

维护「能力（capability）」的定义、作用域与来源策略，并在执行前把多方配置合并成一次可解释的解析结果（`POST /capabilities/resolve`）。同目录下还承载 SLA 计量与评估、可达性探测、背压保护、外部 Agent 旁路控制。

## 目录结构与关键文件

```text
modules/capability/
├── capability.module.ts               装配（含可选 SLA / 探测消费者）
├── capability.controller.ts           @Controller("capabilities")
├── capability.service.ts              CRUD / resolve / transfer / dump
├── source-policy.ts                   来源类型白名单与自动更新判定
├── scope/scope-engine.ts              作用域求值与多层配置合并
├── scope/merge-rules.ts               合并规则
├── capability-generation.registry.ts  能力代际注册（generation 切换）
├── capability-visibility.ts           目录读面可见性谓词（R38 / P0-1）
├── capability-content-hash.ts         内容指纹纯函数（R38 / P0-3）
├── generation-swap.ts                 代际切换的原子替换
├── inprocess-gate.ts / .service.ts    进程内调用闸
├── external-agent-bypass.ts / .service.ts  外部 Agent 旁路（含写面）
├── reachability.ts / reachability-probe.*  可达性判定与探测适配器
├── backpressure.ts                    背压
├── sla-meter.ts / sla-assessment.ts / sla-alert.*  SLA 计量、评估与告警消费
├── dto/                               create / resolve / transfer / view
└── entities/capability.entity.ts      capabilities 表
```

## HTTP 面

| 方法 | 路径 | 作用 |
|---|---|---|
| `GET` | `/capabilities` | 目录列表：按调用者可见性收窄 + `kind`/`visibility`/`sourceType`/`q` 过滤 + `page`/`pageSize` 分页（R38 / P0-1） |
| `GET` | `/capabilities/:key` | 目录详情（同一可见性约束；不可见与不存在同为 404） |
| `POST` | `/capabilities/resolve` | 解析能力的最终生效配置（多层合并 + 策略裁决）；响应附 `contentHash` |
| `GET` | `/capabilities/:key/dump` | 导出某能力的配置视图（三栏契约不变）；响应附 `contentHash` |
| `POST` | `/capabilities` | 新建（ADMIN；指纹由服务端派生） |
| `PATCH` | `/capabilities/:id` | 更新能力（ADMIN；内容三列变更时重算指纹） |
| `POST` | `/capabilities/:id/transfer` | 转移归属（ADMIN） |
| `DELETE` | `/capabilities/:id` | 删除（ADMIN） |

## 关键机制

- **多层合并**：`scope-engine.ts` + `merge-rules.ts` 把 managed 层与上层配置按键合并，`dumpConfig` 输出每层的来源，解析结果可解释。
- **来源策略**：`source-policy.ts` 决定某来源类型能否自动更新（`canAutoUpdate`）；不受支持的来源在写入时即拒绝。
- **能力启停**：`PATCH /capabilities/:id {enabled}` 是唯一启停写路径，对 builtin/folder 等所有合法来源有效；不存在 marketplace-only 启停资格 gate（R33 裁决；R34 删除未接线的旧资格判定与写口死代码，不新增后端资格字段）。
- **读面可见性（R38 / P0-1）**：`findAll()` 仍是**对账用全量**（`resolveFor`/`dumpFor`/inprocess-gate 复用），收窄只发生在入口——`capability-visibility.ts` 给出单行判定与列表 WHERE：`global` 任何登录主体可见、`private` 只有属主（`user:<id>|…` 前缀或历史裸 username）、`project` 在缺项目归属列时**仅 ADMIN**（fail-closed，等 P0-4 的安装行给出 scopeType/scopeId 再放开）；ADMIN 不收窄。`?visibility=` 是收窄而非放宽。
- **内容指纹（R38 / P0-3）**：`capability-content-hash.ts` 的 `capabilityContentHash({manifest, scope, source})` = `sha256(stableStringify(...))`，canonical 序列化复用 `sop-frontmatter.ts`（与任务模板清单同源，全仓只有一种规范化）。写入由服务端派生、客户端直传 400；`resolve`/`dump` 作为**附加字段**下发（ADR-040 §3 三栏契约不动）。
- **代际切换**：`generation-swap.ts` 保证新代际整体生效，不做半套替换。
- **SLA**：`sla-meter` 采集、`sla-assessment` 评估、`sla-alert.consumer` 消费告警；对应实体见 [capability](../../../03-data/entities/capability.md)。

## 近期新增文件（2026-11 ~ 12，本次核对补记）

| 文件 | 行数 | 职责 |
|---|---|---|
| `inprocess-gate.service.ts` | 487 | N24 进程内能力权限层的生产接线（P1/P2） |
| `reachability-probe.service.ts` | 100 | N9 能力可达性探测信号生产者 |
| `reachability-probe.adapter.ts` | 48 | 把 safe-http 的 SSRF 校验结果映射成探测信号 |
| `sla-alert.consumer.ts` | 319 | N22 SLA 告警消费：纯判定产物 → 受策略约束的告警 |
| `sla-alert.sink.ts` | 31 | SLA 告警的生产 sink 适配器（ADR-044） |
| `external-agent-bypass.service.ts` | 117 | N1 外部 agent 旁路配置的唯一 I/O 层 |
| `capability-visibility.ts` | 174 | R38 / P0-1 目录读面可见性谓词（单行判定 + 列表 WHERE，纯函数） |
| `capability-content-hash.ts` | 65 | R38 / P0-3 内容指纹纯函数（口径复用 SOP 的 stableStringify） |

## 相关文档

- 实体：[capability](../../../03-data/entities/capability.md)
- 相邻模块：[capability-activation](capability-activation.md)（配额与计量）、[sop](sop.md)（能力要求声明方）
- 应用总览：[admin-api](../README.md)
