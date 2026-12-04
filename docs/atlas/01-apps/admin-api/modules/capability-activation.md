# capability-activation 模块 — 能力激活、配额与计量

> 所属: docs/atlas/01-apps/admin-api/modules · 最后核对: 2026-12-04 · 对应代码: apps/admin-api/src/modules/capability-activation

## 职责

记录并约束「谁在什么范围内激活了哪个能力」：配额硬闸、价格换算、双口径计量与 token 采样，以及激活日志的查询与统计。

## 目录结构与关键文件

```text
modules/capability-activation/
├── capability-activation.module.ts
├── capability-activation.controller.ts   @Controller("capability-activation")
├── capability-activation.service.ts      激活落库 / 查询 / 统计
├── quota.service.ts / quota-limit.ts / quota-limit.gate.ts   配额与硬闸
├── price.service.ts / price.dto.ts       价格读取与换算
├── dual-meter.ts                         双口径计量
├── token-sample.port.ts                  token 采样端口
├── capability-scope.gate.ts              激活前的作用域闸
├── dto/                                  create-activation / activation-query / quota / token-sample / view
└── entities/activation-log.entity.ts     capability_activation_log 表
```

## HTTP 面

| 方法 | 路径 | 作用 |
|---|---|---|
| `GET` | `/capability-activation/:id` | 单条激活日志 |
| `GET` | `/capability-activation/stats` | 激活统计 |
| `PUT` / `GET` | `/capability-activation/price` | 写入 / 读取价格 |
| `GET` | `/capability-activation/token-sample` | token 采样 |
| `PUT` / `GET` | `/capability-activation/quota` | 写入 / 读取配额 |
| `GET` | `/capability-activation/quota-status` | 配额余量状态 |

## 关键机制

- **两道闸**：`capability-scope.gate.ts` 校验激活范围；`quota-limit.gate.ts` 做硬上限拒绝，二者都在写激活日志之前执行。
- **计量口径**：`dual-meter.ts` 同时产出两种计量基准，`token-sample.port.ts` 把采样来源抽象成端口，便于替换。
- 实体字段与索引见 [capability-activation-log](../../../03-data/entities/capability-activation-log.md)。

## 相关文档

- 实体：[capability-activation-log](../../../03-data/entities/capability-activation-log.md)
- 相邻模块：[capability](capability.md)（能力定义）、[agent](agent.md)（会话消耗方）
- 应用总览：[admin-api](../README.md)
