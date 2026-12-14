# orchestration 模块 — P4 编排图模型（P4-A）

> 所属: docs/atlas/01-apps/admin-api/modules · 最后核对: 2026-12-14 · 对应代码: apps/admin-api/src/modules/orchestration

## 职责

P4 编排上图的基础图模型：图 / 节点 / 显式边 / run / node_run / 检查点 / 汇合裁决 / 人工接管 / 跨 run trace。**P4-A 只落图定义与 run 实例，不执行节点**；节点运行时（派发、检查点、租约、预算、队列）属 P4-B，且必须先过 [ADR-049](../../../../adr/adr-049-agent-checkpoint.md) 门禁。

## 目录结构与关键文件

```text
modules/orchestration/
├── orchestration.module.ts        装配 service / 两个 controller / entities
├── orchestration-graph.controller.ts  POST graphs/nodes/edges · GET graph（ADMIN 写）
├── orchestration-run.controller.ts    POST runs · GET run/trace（JWT 读）
├── orchestration.service.ts       图 CRUD、环检测、run 与 node_run 落库、trace 查询
├── dto/orchestration.dto.ts       请求/响应 DTO（生成 schema 来源）
└── entities/                      11 张表的 entity（索引只在迁移 DDL 声明）
```

## 路由

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| POST | `/orchestration-graphs` | JWT+ADMIN | 创建图（dedupeKey 命中原样返回既有图） |
| POST | `/orchestration-graphs/:id/nodes` | JWT+ADMIN | 追加节点（七类闭集） |
| POST | `/orchestration-graphs/:id/edges` | JWT+ADMIN | 追加显式边；成环 → 409 `ORCH_GRAPH_CYCLE` |
| GET | `/orchestration-graphs/:id` | JWT | 图定义 + 节点/边（可视化读模型） |
| POST | `/orchestration-graphs/:id/runs` | JWT+ADMIN | 启动 run；仅落 root `node_run`（state=`created`），不执行 |
| POST | `/orchestration-runs` | JWT+ADMIN | 兼容别名（graphId 在 body） |
| GET | `/orchestration-runs/:id` | JWT | run 状态 + 全部 node_run |
| GET | `/orchestration-runs/:id/trace` | JWT | 按 traceId 查 span（P4-A 只读不写） |

## 关键机制

- **与既有 Task DAG 解耦**（ADR-050）：不改 `Task.dependencies`（显示名 → 上游 id）与 `params._dagRunId`（同批匹配）语义；复用调度器的派发/重试/审计底座，显式边只存 `orchestration_edge`。
- **成环拒绝**：加边前用事务内检查，命中环返回 409 `ORCH_GRAPH_CYCLE`，不落边。
- **run 不执行**：P4-A 的 `POST /runs` 只创建 `orchestration_run` + 根节点 `orchestration_node_run`（`state='created'`），不写 `agent_run` / `agent_checkpoint` / trace span，不入 agent 队列。
- **trace 对齐**（ADR-052）：`trace_id` 与 ADR-048 `correlation_id` 对齐，span 不写敏感 payload；P4-A 只提供只读查询。

## 迁移与门禁

- 迁移 **243~246**：11 表 / 21 索引 / 3 内联 UNIQUE，零回填、零 ALTER、up/down 幂等。
- 真 PG 验收：`orchestration.real-pg.spec.ts` 覆盖建表/成环/run 落库/无执行副作用/trace 只读；`check:migrations` 202/202。
