# memory 模块 — 私人记忆（Phase 1 切片 5）

> 所属: docs/atlas/01-apps/admin-api/modules · 最后核对: 2026-12-09 · 对应代码: apps/admin-api/src/modules/memory

## 职责

员工 × 使用者四域记忆（role / team / private / task）中，Phase 1 只开放 **private 域**读写：当前用户在指定员工下写入、列表、关键词搜索与删除自己的私人记忆。没有 ADMIN 旁路——`owner_user_id` 一律取自当前 JWT。

## 目录结构与关键文件

```text
modules/memory/
├── memory.module.ts        装配（entity / service / controller；stand-alone 可测）
├── memory.controller.ts   @Controller()：/employees/:id/memories + /memories/:id
├── memory.service.ts      私域 SQL（列表/搜索/count/写入/删除均走隔离谓词）
├── entities/memory.entity.ts Memory（scope / ownerUserId / sensitivity）
└── dto/memory.dto.ts      CreateMemoryDto / ListMemoriesQueryDto / MemoryPageDto
```

## 路由（controller 无类级前缀，按资源路径挂载）

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| GET | `/employees/:id/memories` | JWT | 当前用户在某员工下的私人记忆（可选 `q` 搜索、`page/pageSize`） |
| POST | `/employees/:id/memories` | JWT | 写一条仅当前用户可见的私人记忆（owner 由服务端注入，DTO 不接受） |
| DELETE | `/memories/:id` | JWT | 删除自己的私人记忆（非本人统一 404，不泄露存在性） |

## 关键机制

- **D-41 隔离谓词**：所有读/搜索/count/删除 SQL 的 WHERE **必须同时**出现 `employee_id`、`owner_user_id` 与 `scope='private'`（`PRIVATE_MEMORY_PREDICATE` 唯一入口）；禁止「先按员工召回、再在内存里按 owner 过滤」的泄漏形态。
- **写入字面量**：INSERT 的 `scope='private'`、`team_id/thread_id=NULL` 是 SQL 字面量而非调用方参数，DB `chk_memory_owner_by_scope` 是第二道闸。
- **搜索转义**：`content ILIKE` 对 `%` / `_` / `\` 显式 `ESCAPE '\'` 转义；排序 `created_at DESC, id DESC` 保证同时间戳稳定翻页。
- **Phase 2 推迟**：`memory.embedding` 因运行库 `postgres:16-alpine` 无 pgvector 未建（ADR-047 §2.4）。
