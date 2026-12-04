# 离线本地 Agent 工作台（local-agent/）

> 所属: docs/atlas/01-apps/executor-desktop · 最后核对: 2026-12-04 · 对应代码: `apps/executor-desktop/src/main/local-agent/`
> IPC 契约: `artifacts/overhaul/contracts/local-workbench-ipc.md`（形状以 `types.ts` 为准，与契约 §1 严格对齐）

## 一句话定位

桌面端自带的**不依赖中台的本地 Agent**：用户在窗口里写个目标（goal），本机选个模型（或连上中台借中台 LLM），Agent 直接读本地工作区、改文件、跑试跑、出结论。它复用平台 Agent 的循环骨架与硬闸门，但**不触碰任何中台实体**——没有 SOP、没有指派、没有回调。

与两套相邻能力的边界：

| | 本地工作台（本文） | 执行器 Agent（[agent.md](agent.md)） | 中台 Workbench 页面 |
|---|---|---|---|
| 触发 | 用户在窗口里手写 goal | 中台派发 SOP 指派 | 用户在 admin-web 提问 |
| 目标来源 | 用户 goal 现构的本地 SOP | 中台 SOP 版本（钉版本） | 会话 |
| 需要中台 | 不需要（可选用中台 LLM） | 必须 | 必须 |
| 产物归宿 | 本地工作区文件 + 会话记录 | 候选应用包 / 候选方案 | 产物库 |

## 目录结构

```text
src/main/local-agent/
├── service.ts          ★ 门面（1012 行）：IPC 桥只调它，返回 data 本体；{ok,error} 包络由桥统一包
├── runner.ts           ★ 循环（833 行）：复用 agent/runtime buildLoopHandlers + agent/loop 闸门
├── provider.ts         本地 provider：ConfigStore 白名单读写 + OpenAI 兼容 /chat/completions 直连
├── relay-llm.ts        C-RELAY：连上中台后直接用中台 LLM（无需本地 key）
├── connection.ts       中台连接真实状态：探活 / 断连原因归一 / 本机程序只读列举
├── session-store.ts    会话持久化：每会话一 JSON + index.json（支持软删/恢复/彻底删）
├── revert.ts           「撤销这次改动」的落盘门禁（纯逻辑，不接 IPC）
├── tool-preflight.ts   首轮预检回合：先 list/read_file/grep 看清工作区，允许精确片段修改
├── workspace.ts        C-FILES：本地文件上下文（列举/读/定位）
├── conclusion.ts       终态结论：从 steps 与错误事实归纳一句用户能读懂的汇报
├── ipc.ts              L-BRIDGE：28 个 localAgent:* 通道注册 + localAgent:event 单向广播
├── types.ts            共享类型（形状对齐契约 §1）
└── *.selftest.ts       自检
```

## 会话生命周期

```text
createSession(goal, workspacePath, provider?)
  └─ preflight（只读：list / read_file / grep）→ 允许精确片段修改
      └─ plan → trial（每次试跑前请求 LocalApproval）
          ├─ decide('grant') → 恢复试跑
          ├─ decide('deny')  → 收敛 failed
          └─ cancel          → AbortSignal 中断
              └─ diagnose → 循环（闸门同执行器 Agent）
                  └─ conclusion（一句人话结论 + 改动文件清单）
```

- **审批语义**：默认每次试跑前都要审批（`LocalApprovalGate`）。pending 时循环的 `trialRun` handler 挂起，不是轮询等结果——`grant` 恢复、`deny` 收敛为 failed。
- **权限档位**：取本机**最保守可执行档**（`resolveLocalPermissions`），不读中台策略；用户显式改也只在本地档位空间内。
- **模型来源两选一**：本地 provider（用户自己填 baseURL/key，直连 OpenAI 兼容端点，**不经中台 relay**，错误统一收敛为 `{ok:false,error,content:''}`，key 不进日志）；或连上中台后经 `relay-llm.ts` 用中台 LLM——此时本地不需要任何 key。
- **撤销与回溯**：`revertFile` 按会话记录的原始快照写回；`rewindToCheckpoint` 回到某步之前的文件状态；`forkSession` 从既有会话分叉（不复制在飞状态）。

## IPC 面（28 个通道，`local-agent/ipc.ts`）

| 组 | 通道 |
|---|---|
| 会话 | `listSessions` `listSessionsWithDeleted` `getSession` `createSession` `renameSession` `deleteSession` `softDeleteSession` `restoreSession` `purgeSession` `exportSession` `forkSession` |
| 执行 | `sendMessage` `cancel` `decideApproval` |
| 模型 | `getProviders` `saveProvider` `refreshRelay` |
| 工作区 | `pickWorkspace` `readRecentWorkspaces` `listWorkspaceFiles` `readWorkspaceFile` `revealWorkspacePath` `revertFile` `rewindToCheckpoint` |
| 连接 | `getConnectionStatus` `probeConnection` `listLocalPrograms` `probeLocalProviders` |

单向广播：`localAgent:event`（状态变更/步进/审批请求）。

## 隔离纪律

- **不写中台**：本模块所有网络调用只有两类——本地 provider 的 `/chat/completions`、中台连接探活；不存在指派回调、SOP 拉取。
- **凭据面最小**：本地 provider 的 key 只在 ConfigStore 白名单字段与请求头之间流动；`sanitizeText` 在错误串里剥掉 Bearer/JWT 原文。
- **与执行器通道互斥**：`localAgent:*` 走独立 wrapper，sender 校验同源（renderer file:/dev-server）；执行器配置/子进程/卸载/更新通道在这里**根本没有注册**。

## 常见改动

- 加通道：`types.ts` 加类型 → `service.ts` 加方法 → `ipc.ts` 注册（保持 `{ok,error}` 包络）→ selftest → 本文与契约文档同步。
- 改循环行为：优先改 `agent/loop.ts`（共享骨架），本地差异放 `runner.ts` 的 handler 注入处；不要在 `local-agent` 里复制一份闸门。
- 新增 provider 形态：`provider.ts` 的白名单字段 + `relay-llm.ts` 的来源判定要一起改，`getProviders` 的返回形状必须能表达「本地 / relay」两态。

## 相关文档

- [执行器 Agent](agent.md)（共享 `agent/loop` 与 `agent/runtime`）
- [桌面总览](README.md) · [IPC 与安全](ipc-and-security.md)
- [中台 Workbench / Agent 会话](../../01-apps/admin-web/pages-business.md)
