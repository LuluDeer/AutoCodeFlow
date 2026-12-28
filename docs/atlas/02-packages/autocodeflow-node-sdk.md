# autocodeflow-node-sdk — Node.js/TypeScript SDK

> 所属: docs/atlas/02-packages · 最后核对: 2026-12-28 · 对应代码: packages/autocodeflow-node-sdk

## 职责

npm 包 `@autocodeflow/sdk`（当前版本 **`2.8.0`**，scoped 公开发布，`publishConfig.access=public`，与 `autoflow-sdk`、`@autocodeflow/cli`、`autocodeflow-mcp-server` 四包 lockstep 同版本）：Node/TS 版任务运行时基础件，是 Python SDK（`autoflow-sdk`）的**镜像实现**（ECO-01 能力矩阵逐项对齐），为跑在 `executor-node` 上的任务脚本提供 `TaskContext`、结构化日志与 `admin-api` 回调客户端。

依赖（`packages/autocodeflow-node-sdk/package.json` 核实）：运行时仅 `axios ^1.21.1`；构建用 `tsup ^8.5.1`（`--format cjs,esm --dts`）；`typescript ^5.9.3`；engines `node>=20`。测试 Jest `^30.5.2`（根目录 `npm run test:node-sdk`，类型检查 `npm run typecheck:node-sdk`）。

## 目录结构与关键文件

```text
packages/autocodeflow-node-sdk/
├── package.json          name @autocodeflow/sdk (v2.8.0), main dist/index.js, module dist/index.mjs
├── src/
│   ├── index.ts          唯一出口（公开 API 面全部经此导出）
│   ├── context.ts        TaskContext + 字段上限常量（ECO-01）
│   ├── http-client.ts    HttpClient（axios 封装：Bearer/X-Trace-Id/信封拆包/executorAddress 盖章）
│   ├── logger.ts         TaskLogger（debug/info/warn/error/getLogs）
│   ├── types.ts          TaskEnv / TaskResult / LogEntry / LogLevel
│   └── __tests__/        9 个 *.test.ts（context / http-client / logger / contract 契约向量等）
```

## 公开 API 面（`src/index.ts` 核实）

```ts
export { TaskContext } from './context';
export type { ReportSuccessOptions, ReportFailureOptions } from './context';
export { ERROR_MESSAGE_MAX_LENGTH, LOGS_MAX_LENGTH } from './context';
export { TaskLogger } from './logger';
export { HttpClient } from './http-client';
export type { TaskEnv, TaskResult, LogEntry, LogLevel } from './types';
```

### `TaskContext`（`context.ts`）

- `TaskContext.fromEnv()`：必需 `EXECUTION_ID` / `TASK_ID` / `TASK_NAME`（缺则抛错）；支持按协议 v5 从 `AUTOFLOW_PARAMS_JSON` 还原参数类型；回调凭证优先级 legacy `ADMIN_API_URL`/`EXECUTOR_TOKEN` > 执行器注入 `AUTOFLOW_ADMIN_API_URL`/`AUTOFLOW_CALLBACK_TOKEN`，并读取 `AUTOFLOW_EXECUTOR_ADDRESS`、`AUTOFLOW_DEVICE_FINGERPRINT` 与 `TRACE_ID`。
- `TaskContext.create(env)`：显式构造（测试/非标注入用）。
- `success(message?, output?)` / `failure(message?, output?)` → `TaskResult`（自动携带 `logger.getLogs()`）。
- `reportSuccess({summary?, durationMs?})` / `reportFailure(error, {summary?, durationMs?, failureReason='script_error'})` → `POST /api/executions/callback`；错误截断至 `ERROR_MESSAGE_MAX_LENGTH = 4096`，摘要截断至 `LOGS_MAX_LENGTH = 512_000`。

### `HttpClient`（`http-client.ts`）与 `TaskLogger`

- **enabled 降级语义**（与 Python SDK 对齐）：`baseURL` 与 `token` 齐备才 `enabled`；禁用时请求抛出带 `disabledReason` 的错误（fail-closed 在请求期）。
- 自动注入 `Authorization: Bearer`、`X-Trace-Id`，自动剥离 `{code, message, data}` 响应信封，并对 `/api/executions/callback` 自动补齐缺失的 `executorAddress`。
- `TaskLogger`：`debug/info/warn/error(message, meta?)` 收集结构化日志并随 `TaskResult` 回传。

## 与 `autoflow-sdk` 的能力对齐

| 能力 | Node（`@autocodeflow/sdk`） | Python（`autoflow-sdk`） |
|---|---|---|
| 上下文构造 | `TaskContext.fromEnv()` / `create()` | `TaskContext.from_env()` / 构造器 |
| 成功/失败上报 | `reportSuccess` / `reportFailure` | `report_success` / `report_failure` |
| 错误/日志截断 | 4096 / 512000（同名常量） | 4096 / 512000（同值常量） |
| 客户端禁用降级 | `http.enabled` + `disabledReason` | `callback.enabled` + `disabled_reason` |
| `failureReason` 校验 | 客户端 12 项白名单早拒（非法值抛 `TypeError`） | 同源 12 项白名单早拒（非法值抛 `ValueError`） |
| `executorAddress` | 自动盖章 | 自动盖章 |

## 与其他组件的关系

- **被依赖**：`apps/executor-node` 运行的 Node 任务脚本与外部 Node 集成项目。
- **契约源头**：`admin-api` 的 [执行回调链路](../04-flows/execution-callback.md) 与 [契约夹具](contract-fixtures.md)。
- **发布**：四发布包 lockstep 之一（`2.8.0`），构建产物为 `dist/`（cjs + esm + dts）。

## 常见改动场景

先与 [autoflow-sdk](autoflow-sdk.md) 对齐镜像签名与语义（见 [扩展 SDK 能力](../08-workflows/add-new-sdk-capability.md)）→ 在 `src/` 实现并经 `src/index.ts` 导出 → 补 Jest 单测与 `contract-fixtures` 向量 → 四包 lockstep 同步发版。

## 相关文档

- [包生态总览](README.md) · [Python SDK 镜像](autoflow-sdk.md)
- [executor-node](../01-apps/executor-node/README.md) · [SDK 能力矩阵](../05-interfaces/sdks.md)
