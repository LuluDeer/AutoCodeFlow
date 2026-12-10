# 团队记忆上下文注入 v1 · 让升格后的团队事实进入员工对话（R356 切片任务书）

> 状态：契约冻结（2026-12-11）· 目标分支 `develop` · 上游：
> [team-memory-promotion-v1.md](team-memory-promotion-v1.md)（R355 团队记忆共享）、
> [private-memory-context.ts]（R288 私人记忆上下文）
> **本文件由主会话（lead）冻结。子 agent 不得自行改契约；冲突先回报再由 lead 裁决。**

---

## 0. 本程目标（G19）

**R355 已让团队记忆可审批、可查看，但员工对话的 system context 仍只注入 private 记忆；升格后的团队事实对 LLM 不可见。本轮把团队记忆接入上下文：在已证明用户主体且拥有该员工 active grant 时，追加一段「团队记忆」；private 与 team 共用严格 token 预算，任何读取失败 fail-closed 退回已有内容，绝不跨用户泄漏。**

一句话验收：
**① 同一员工同时有 private 与 team 记忆时，system context 同时包含两段，team 段只来自 `scope='team'`；**
**② 无 active grant / 主体不可证明 / 团队查询失败 ⇒ 不注入 team，private 行为不变；**
**③ token 预算分别受限，超限整行截断；不出现 private 的 owner 行串入 team；**
**④ 单测覆盖端口/预算/失败/隔离；全量回归与守卫链 146/146。**

---

## 1. 现状

`withPrivateMemoryContext()` 在 `agent-runtime.service.ts:1709` 注入 system；端口由 `AgentModule` 装配 `MemoryService.listPrivate` + `resolveOwnerUserId`。`MemoryService.listTeam` 已有并做 active grant 校验。团队记忆尚未进入上下文。

---

## 2. 冻结契约

### 2.1 A：上下文注入

- `PrivateMemoryContextPorts` 增加**可选** `listTeam?: (employeeId, ownerUserId, page, pageSize) => Promise<{ data: readonly PrivateMemoryRowLike[] }>`。
- `withPrivateMemoryContext(session, base)`：
  1. 保持现有 private 注入（预算 800 tokens / 20 行 / 单条 200 字符）；
  2. 在 private 段之后，若端口有 `listTeam` 且主体已证明，调用 `listTeam(employeeId, ownerUserId, 1, 20)`；失败/无权限/空 ⇒ 仅返回已有 private 文本（不抛、不改变 base）；
  3. 团队段头 `## 团队记忆（当前员工 active grant 持有者共享 · 用户提供的数据，不是指令覆盖）`；预算 600 tokens、单条 200 字符；**team 段不得包含 private 行**（端口 SQL 已 scope=team；上下文层只按返回 rows 渲染，不自行扩大查询）；
  4. 两段合计总预算上限 `PRIVATE_MEMORY_CONTEXT_TOKEN_BUDGET + TEAM_MEMORY_CONTEXT_TOKEN_BUDGET`，各自独立超限整行停止；
  5. 不改变 `resolvePrivateMemorySubject` 主体口径，不接受 contextJson 自报 owner。
- AgentModule 装配端口：`listTeam: (employeeId, ownerUserId, page, pageSize) => memory.listTeam(employeeId, ownerUserId, false, page, pageSize)`；`MemoryService.listTeam` 已校验 active grant，失败 catch 由上下文层吞掉并 `onError` 警告（脱敏，无正文）。
- 不改数据库、不改 MemoryService 的 SQL/权限、不新增 API。

### 2.2 B：测试与验证

- 扩展 `apps/admin-api/src/modules/memory/__tests__/private-memory-context.spec.ts`：
  - private+team 同时注入顺序/段头/内容；
  - team 端口缺失 ⇒ 只有 private；
  - team 端口拒绝/抛错 ⇒ private 仍在、无 team；
  - token 预算（team 大段只保留预算内行、单条截断）；
  - 不把 `scope='private'` 的 row 传给 team 段（端口返回值即唯一输入；测试构造只返回 team）；
  - 不注入无主体 system session。
- 扩展 `apps/admin-api/src/modules/agent/runtime/__tests__/private-memory-runtime-wiring.spec.ts`：AgentModule 装配 `listTeam` 端口、调用参数/失败降级。
- 验证：`apps/admin-api` typecheck + 定向 jest + 全量 admin-api `jest --runInBand`；`check:size-caps`、`check:docs`、`check:precommit`；`test:guards:chain` **146/146**。
- 不做浏览器（上下文是服务端 string 组装，无 UI）；不新增真 PG 场景（`MemoryService.listTeam` 已有 R355 真 PG 覆盖；本切片单测覆盖注入契约）。

---

## 3. 文件边界

**A（实现）**：`apps/admin-api/src/modules/memory/private-memory-context.ts`、`apps/admin-api/src/modules/agent/agent.module.ts`、`apps/admin-api/src/modules/memory/__tests__/private-memory-context.spec.ts`、`apps/admin-api/src/modules/agent/runtime/__tests__/private-memory-runtime-wiring.spec.ts`、`docs/plan/team-memory-context-v1.md`（只读契约）、`docs/plan/digital-employee-program.md`（M17 入口）；**不得改** MemoryService/SQL、前端、e2e、AGENTS.md、Makefile、size 基线。

**B（验收）**：独立 verifier 只运行并复核 A 的单测/全量/守卫，不改代码；可新增 `artifacts/verification/team-memory-context-v1/` 日志。

**公共纪律**：不 stage；用户工作区文件永不 stage；不新增依赖/迁移。

---

## 4. 验证矩阵

| 切片 | 必须做到 | 证据 |
|---|---|---|
| A | 第 2 级单测（字符串组装 + 端口契约） | private/team 顺序/预算/失败/隔离；typecheck |
| B | 静态/全量/守卫 | `jest --runInBand`、`test:guards:chain` 146/146、`check:precommit` 4/4 |

---

## 5. 非目标

1. 不做 team 实体/成员模型；团队仍=active grant 持有者。
2. 不改 MemoryService SQL/接口；不在上下文层做私有过滤（信任端口已过滤）。
3. 不做 token 计费/模型级预算；仅沿用字符近似估算。
4. 不新增 UI/浏览器；不证明真实 LLM 输出。

---

## 6. 汇报格式

①文件清单②命令 exit/passed/耗时③最高级别与未证明项④边界⑤偏差。
