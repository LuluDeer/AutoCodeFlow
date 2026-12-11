# node 模块 — 设备 / 工位节点（Phase 1 切片 4a）

> 所属: docs/atlas/01-apps/admin-api/modules · 最后核对: 2026-12-09 · 对应代码: apps/admin-api/src/modules/node

## 职责

personal 节点（设备 / 工位）注册与生命周期状态机：设备指纹幂等注册（同一设备全局单行、重装轮换设备令牌）、心跳续命、本人/管理员列表、管理员标记 orphaned 与吊销（revoked 不可恢复）。`offline` 只是心跳超时标记、不改归属；`orphaned` 立即停止派发新任务。

## 目录结构与关键文件

```text
modules/node/
├── node.module.ts          装配（entity / service / controller；stand-alone 可测）
├── node.controller.ts     @Controller("nodes")：注册 / 心跳 / 下线 / 列表 / orphaned / revoke
├── node.service.ts        设备指纹幂等注册 + 条件写状态机
├── entities/node.entity.ts Node（capabilityProfile / assetOwnership / status）
└── dto/                    RegisterPersonalNodeDto / NodeHeartbeatDto / NodeResponseDto
```

## 路由（controller 前缀 `nodes`）

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| POST | `/nodes/register` | JWT | 注册 personal 节点（设备指纹幂等；同 owner 复用并轮换设备令牌；跨 owner 409） |
| POST | `/nodes/:id/heartbeat` | JWT | 心跳（仅 owner；online/offline 可续命；非本人/非法态统一 422，不泄露归属） |
| POST | `/nodes/:id/offline` | JWT | 主动下线（仅 owner；online→offline，offline 幂等直返；不改归属/凭据/心跳时间；orphaned/revoked 400） |
| GET | `/nodes/mine` | JWT | 当前用户的节点列表（含历史状态） |
| GET | `/nodes` | JWT+ADMIN | 全部节点列表 |
| POST | `/nodes/:id/orphaned` | JWT+ADMIN | 标记 orphaned（停止派发新任务） |
| POST | `/nodes/:id/revoke` | JWT+ADMIN | 吊销节点（revoked 不可恢复） |

## 关键机制

- **状态机（ADR-047 §3.3）**：`online ↔ offline`；`online/offline → orphaned → revoked`。所有状态写均为条件化 UPDATE（ADR-026），0 行先读回真实状态再给可解释错误（不存在 422 / 状态不允许 400），不用整行 `save()` 回写旧快照。
- **注册幂等（D-15）**：`uq_node_fingerprint` 全局唯一索引；并发重复注册撞 23505 时按约束名精确识别后重读，同 owner 走复用、跨 owner `RESOURCE_EXISTS`(409) fail-closed。
- **凭据最小暴露**：`machine_token_hash` 只由服务端对明文 token 做 sha256，DTO 不接受客户端传入的 hash，响应 DTO 不含该列。
- **资产归属**：迁移 `1790000000228-WidenNodeAssetOwnership` 将 `asset_ownership` 扩为 `varchar(32)`，可以写入 CHECK 已允许的 `shared_workstation`。缩回 16 字符前会在同一锁内检查现有值。发现超长值时，回滚以 `22001` 终止，列宽和数据均保留。
