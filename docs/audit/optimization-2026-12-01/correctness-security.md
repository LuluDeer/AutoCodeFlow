# 正确性 / 安全审计（2026-12-01）

- 仓库：`/data/project/AutoCodeFlow`，分支 `develop`，HEAD `28f8f41d`，工作区干净
- 审计面：认证/授权、审批四眼、Agent runtime、执行链路（dispatch/callback/stale sweep/token）、文件与网络、数据暴露、最近新增端点
- 判定标准（每条都必须同时满足）：**① 有真实触发路径；② 后果是数据不一致 / 越权 / 泄漏 / 静默 no-op / 不可恢复 / 双跑；③ 现有测试未正确覆盖（把 bug 钉成期望的优先报）**
- 方法：CodeGraph 优先（`codegraph explore|node|callers`），只在配置/迁移/全文检索时用 grep/read；全部为**只读静态探查**，未改业务代码、未跑测试、未起 PG/Redis
- 结论：**5 条达标准缺陷（P1×3、P2×2）**，其中 3 条带"现有测试把错误假设钉成期望/结构性覆盖不到"的证据
- 行号基准：全部 `file:line` 对应 **HEAD `28f8f41d`**（开工时工作区干净）。审计期间同一 workspace 有其他只读审计 agent 在改各自负责的文件（`apps/admin-web/*`、`agent.controller.ts` 等），若正文行号与当前工作区错位，以 `28f8f41d` 为准

---

## 摘要（按优先级）

| # | 级别 | 一句话 | 位置 |
|---|---|---|---|
| 1 | **P1**（含脚本/凭据参数时升 P0） | 已批准调用重放用**脱敏+截断后**的 `argsJson` 重建参数 ⇒ approvalKey 失配 ⇒ 新建第二张审批单、批准单永不被消费、最终以被改写参数执行 | `agent-runtime.service.ts:1368-1375` |
| 2 | **P1** | 审批 TTL 收口（`sweepStaleApprovals`）与 waiting_input 兜底清扫（`sweepAbandonedWaitingInput`）**没有任何生产调用点** ⇒ pending 单永不过期、会话永久 `waiting_input` 且 resume 被永久挡住 | `agent-session.service.ts:2265` / `:2226` |
| 3 | **P1** | 广播执行行从不落 `executorId/executorAddress` ⇒ stale sweep 的活性探测**直接跳过**广播行 ⇒ 机队仍在跑时被置 TIMEOUT/FAILED、kill 是 no-op、随后按默认预算再广播一次（真双跑） | `scheduler.service.ts:2157-2166` |
| 4 | P2 | stale sweep 的超时桶**不看 `tasks.timeoutAction`**：`notify_only`（"宁可跑完也别杀"）也会下发 kill，`kill`（缺省、"绝不重试"）也会被重排一次 | `scheduler.service.ts:1918-1955` |
| 5 | P2 | `POST /executors/pull` 先 RPOP 命令再按协议版本决定是否下发：协议降级后 pull 行上的 deploy/stop/kill 命令被**静默销毁** | `executor-pull.service.ts:508-521` + `executor.controller.ts:729-746` |

---

## 1. P1（含脚本/凭据参数时升 P0）：审批重放用脱敏后的台账参数重建入参 —— 四眼对账失效 + 以被改写参数执行

**级别**：P1；当被审批工具的参数含 `token/password/secret/apiKey…` 键名、≥32 位十六进制串、或任意字符串 >4000 字时升 **P0**（数据落库即被改写且不可恢复）。

**位置 / 关键代码**：`apps/admin-api/src/modules/agent/runtime/agent-runtime.service.ts:1368-1375`

```ts
const call: ToolCall = {
  id: row.toolCallId as string, type: "function",
  function: { name: row.toolName, arguments: JSON.stringify(row.argsJson ?? {}) },
};
await this.toolExecutor.execute(session, call, row.stepId, { replayDeclared: true });
```

而 `row.argsJson` 不是原始参数，是**脱敏 + 截断**后的副本：

- `apps/admin-api/src/modules/agent/tools/tool-executor.service.ts:579-585`
  ```ts
  const pending = awaitingRow(rowIds, spec.tier, this.sanitizeArgs(args), approvalKey, message);
  ```
- `apps/admin-api/src/modules/agent/tools/agent-sanitize.util.ts:20-21, 56-62, 84-86`：键名命中 `token|password|passwd|secret|api[-_]?key|access[-_]?key|private[-_]?key|credential` 的值整段替换为 `"[REDACTED]"`；字符串过 `sanitizeSecrets(s, { maxLength: 4000 })`（`common/utils/sanitize-secrets.util.ts`：`[0-9a-fA-F]{32,}` → `[REDACTED_HEX]`，超长 `slice(0,4000)`）。
- 审批键由**原始**参数确定性派生：`agent-approvals.service.ts:302-310`
  ```ts
  const digest = createHash("sha256").update(`${toolName}|${canonicalJson(args)}`).digest("hex").slice(0,16);
  return `apr-${sessionId}-${digest}`;
  ```
  即 `args` 任一字节被改写 ⇒ 换一个 key。

**触发链（逐跳）**

1. 模型发起需审批的写调用（`tool-registry.ts` 中 `approvalRequired: true` 的工具，如 `create_task_from_template`，其 `overrides.glueSource` 允许任意脚本）→ `ToolExecutorService.execute`（`:396`）算出 `approvalKey = A`（原始 args 的 digest）→ `requestApproval` 落 `agent_approvals(approval_key=A, status=pending, args_digest=digest(原始 args))` + 台账行 `agent_tool_calls(status=awaiting_approval, approval_id=A, args_json=脱敏后)` + 会话 `markWaiting`。
2. 人工 `POST /api/agent/sessions/:id/approvals/A/grant` → `AgentApprovalsService.decide`（条件写 `status='pending'`）→ `applyApprovalDecisionEffects` → `enqueueResume`。
3. `AgentRuntimeService.run` → `markRunning`(CAS) → `replayApprovedToolCalls`：取 `status='awaiting_approval' && approvalId∈granted` 的行，**用 `row.argsJson`（已脱敏/截断）**重建 `arguments` → `execute`。
4. `execute` 用重建后的参数重算 `buildKey` ⇒ **得到 B ≠ A**；`findByKey(B)` 为空 ⇒ `boundary.check(approvedKey=null)` ⇒ `NEED_APPROVAL` ⇒ `requestApproval` 落**第二张 pending 单 B**、`markWaiting`。
5. `agent-session.service.ts:1984-2004` 的 `updateToolCallByToolCallId` 只写 `argsJson/status/...`，**不改 `approvalId`** ⇒ 台账行依旧指向 A。

**后果（具体到表/行）**

- `agent_approvals`：A 永远停在 `granted`、`consumed_at` 永远为 NULL ⇒ "批准了但从未执行"这条审计查询永久失真；每次 resume 还会在 B 上反复命中/追加 pending。
- 人工批 B 之后，`consume` 通过、工具**以被改写后的参数真正执行**：
  - `create_task_from_template.overrides.glueSource` 被切到 4000 字 ⇒ `tasks` 表落**半截脚本**并被定时执行（静默数据破坏 + 后续执行报错）。
  - 参数里的 `Bearer …` / 32+ 位十六进制（含常见 `sha256` 参数）变成 `[REDACTED]`/`[REDACTED_HEX]` ⇒ 落库值错误、不可恢复。
- `agent_tool_calls` 行长期停在 `awaiting_approval`，`error_message` 与实际审批事实不一致。
- `run()` 对 replay 返回的 `needsApproval` 不作处理（`:1378` 只 `await`），而 `requestApproval` 已把会话写成 `waiting_input` ⇒ 存在"状态说在等审批、循环仍在调 LLM"的窗口（B-8 双跑守卫正是按状态判的）。

**最小修法**

1. `awaitingRow` 落库时一并记 `argsDigest = computeApprovalArgsDigest(原始 args)`（新列或复用台账既有 digest 位）。
2. 重放前对账：`computeApprovalArgsDigest(JSON.parse(row.argsJson)) !== 台账 argsDigest` ⇒ **不重放、不新建审批单**，返回明确结果"已批准但参数不可复原，请用完全相同的原始参数重提"（原始 args 还在模型上下文里）。
3. `AgentApprovalsService.consume` 的谓词补 `argsDigest` 对照（现在只靠 16 位前缀键），把"批准的就是执行的"变成 DB 层原子判据。

**验证（先红后绿）**

- 新增 `__tests__/approved-replay-sanitized-args.spec.ts`（admin-api agent/runtime 下）：台账行 `argsJson={glueSource:"A".repeat(4000)+"TAIL"}`（或含 `[REDACTED_HEX]`）、审批 A=granted → 断言 ①红：当前实现会 `approvals.request` 一次（新单 B）且 `toolExecutor.execute` 收到被截断的参数；②绿：修复后 `approvals.request` 0 次、`execute` 0 次、A 仍 `granted`、返回文案含"参数不可复原"。
- **现有测试把错误假设钉成期望**：`agent-runtime.service.spec.ts:2129`（用例参数 `argsJson:{taskId:"t-1"}`，既无脱敏也无截断）+ `:2163` 注释「参数从台账 `argsJson` 还原，保证审批键与当初一致」——这条断言把"台账参数 == 原始参数"当成事实，恰是本缺陷的前提。

**回归风险**：中。改动触及重放主路径与 `consume` 谓词；存量 `awaiting_approval` 行没有 `argsDigest`，必须显式按"不可对账 ⇒ 不重放"处理（否则上线瞬间所有在途审批单变成不可执行），并给运维一条可见日志。

---

## 2. P1：审批 TTL 与 waiting_input 兜底清扫从未被调度 —— pending 单永不过期、会话永久卡死

**级别**：P1（可用性 + 审计承诺失效，非越权）。

**位置 / 关键代码**：`apps/admin-api/src/modules/agent/runtime/agent-session.service.ts:601-615`

```ts
@Cron("0 */10 * * * *")
async handleStaleRunningSweep(): Promise<void> {
  if (this.leaderGate && !this.leaderGate.isLeader) return;
  try { await this.sweepStaleRunning(); } catch (err) { ... }
}
```

全仓（排除 `__tests__`/`*.spec.ts`/`dist`）检索结果：`sweepStaleApprovals()`（`:2265`，内部唯一调用 `approvals.expireStalePending`）与 `sweepAbandonedWaitingInput()`（`:2226`）**只有定义、没有任何调用点**；`expireStalePending`（`agent-approvals.service.ts:811`）的唯一调用者就是前者。

**触发链**

1. 工具命中审批 → `tool-executor.service.ts:1319-1335` 落 `agent_approvals(status='pending')` + `markWaiting`（会话 `waiting_input`）。
2. 无人处置 → 唯一的 10 分钟 cron 只扫 `status='running'`（`sweepStaleRunning:2298`）⇒ 这张 pending 单**永远不会**被标 `expired`。
3. `POST /api/agent/sessions/:id/resume`（`agent.controller.ts:661`）被 `hasPendingForSession` 永久挡成 `AGENT_SESSION_PENDING_APPROVAL`。
4. `sweepAbandonedWaitingInput` 又显式跳过挂审批的会话（`:2235-2239`）⇒ 两套兜底同时不存在。

**后果**

- `agent_approvals` 行超过 `AGENT_APPROVAL_TTL_MS`（7 天）仍是 `pending`，`:2285` 注释承诺的"7 天内无人工处置则过期"是空话。
- `agent_sessions.status` 永久 `waiting_input`，只能靠人工批准/拒绝解锁；夜间无人值守场景整条自动化链停摆。
- `agent_approvals.service.ts:385-417` 的「expired 单可复活」分支在生产**不可达**（没有代码能把行写成 `expired`），属死代码 + 死测试。

**最小修法**：在 `handleStaleRunningSweep` 内按文档顺序串联三者，各自独立 try/catch：`sweepStaleRunning()` → `sweepStaleApprovals()` → `sweepAbandonedWaitingInput()`（`docs/AGENT_HANDOFF.md` 与 2ebe3da3 commit body 都写的是"复用既有 10 分钟 Leader cron"）。

**验证（先红后绿）**：新增 `__tests__/approval-sweep-cron-wiring.spec.ts`（admin-api agent/runtime 下）：注入假 approvals 端口（`expireStalePending` spy）+ `leaderGate.isLeader = true`，调 `handleStaleRunningSweep()`，断言 `expireStalePending` 被调 1 次（当前 0 次，必红）。
**现有测试结构上覆盖不到**：`agent-session.service.spec.ts:579-613` 的"cron 入口"用例只断言 `sessions.find` 被调（只证明 `sweepStaleRunning` 跑过），无法发现另两个 sweep 没接线。

**回归风险**：低-中。要确认 `sweepAbandonedWaitingInput` 对"挂非审批类 waiting（澄清等）"的会话不误杀；建议先只接 `sweepStaleApprovals`，再单独评估第三条。

---

## 3. P1：广播执行行没有执行器身份 ⇒ stale sweep 活性探测失效 ⇒ 机队仍在跑却被判 TIMEOUT/FAILED、kill 空转、再广播一次（真双跑）

**级别**：P1（双跑 + 状态数据不一致；`executeMode=broadcast` 的任务都会命中）。

**位置 / 关键代码**：`apps/admin-api/src/modules/scheduler/scheduler.service.ts:2157-2166`

```ts
const rowId = c.exec.executorId;
if (rowId) { ex = byId.get(rowId); resolvedBy = `executorId=${rowId}`; }
else {
  const addr = c.exec.executorAddress;
  if (!addr) continue;              // ← 广播行两者皆空，在此被跳过
  ex = byAddress.get(addr); resolvedBy = `address=${addr}`;
}
```

配套事实（均已读源码确认）：

- `executor.service.ts:5905-5931` `dispatchBroadcast` 全程**不写** `execution.executorAddress/executorId`（注释明写"单执行行的占用标记 executorAddress 只能落一个地址"）；`task.processor.ts:350-370` 只写 `exec.result = {broadcast:true, acceptedResults}`。
- `scheduler.service.ts:1752-1760`：未进 `deferredIds` 即落入 `timedOut` / `recovered` 桶；`:1834-1852` 写 `status=TIMEOUT, failureReason=TIMEOUT` 或 `FAILED, failureReason=STALE_RECOVERED`。
- `:1920-1955`：`notifyExecutorKill(exec.id, exec.executorAddress, exec.executorId)` → `executor.service.ts:2013` `if (!executorAddress) return;` **零 kill**；随后 `scheduleRetryAfterRecovery`。

**触发链**

`POST /tasks/:id/run`（或 cron 触发）→ `TaskService.triggerExecution` 建 PENDING 行 → `TaskProcessor.handle`（`task.processor.ts:213-245` 原子 claim，`isBroadcast=true`）→ `ExecutorService.dispatchBroadcast` 扇出 N 台 → 行 `status=running, executorId=NULL, executorAddress=NULL` → `@Cron("0 */2 * * * *")` `recoverStaleExecutions`（leader）→ `collectRunningLiveness` 对该行 `continue` → 超出 `staleThresholdMs(timeout) = max(2×timeout, 60s) * 1000`（`scheduler.service.ts:136-138`；无任务级 timeout 则 `STALE_SCAN_FALLBACK_MS = 1h`，`:177`）即被判超时/失效 → 写 TIMEOUT/FAILED → kill no-op → `scheduleRetryAfterRecovery` → 新 PENDING 行 → 再次 `dispatchBroadcast`。

**后果（具体到表/列）**

- `task_executions`：广播行在 N 台仍真实执行（heartbeat 的 `executors.runningExecutionIds` 明确含该 id，`:2172-2174` 的判据本来就能判，只是走不到）时被置 `TIMEOUT`/`FAILED(stale_recovered)`。`timeout` 不限时（`timeout=0` 合法）的广播任务只要跑过 1h 必然命中；`timeout=300s` 的广播任务跑到 10 分钟即命中。
- `Task.maxRetry` 默认 **3**（`task.entity.ts:203`），`hasRetryBudget` 用 `retryCount+1 < maxAttempts` ⇒ **默认就会重试** ⇒ 全机队出现同一任务的第二副本并发执行；第一副本的回调因 `attemptSeq` 相同、行已终态而进 duplicate 分支（`execution-callback.collaborator.ts:600-640`），结果被丢弃，且 `staleRound` 判据（同文件 616-624）因 sweep 不改 `attemptSeq` 而不成立 ⇒ 连"迟到回合被拒"的证据都不留。
- `executors.broadcastReservedCount`：sweep 只调 `releaseExecutorSlot`（`apps/admin-api/src/modules/task/block-strategy-gate.ts:243` 对 `address=null` 直接 return），广播占坑的递减只发生在回调路径（`execution-callback.collaborator.ts:635/728`）⇒ 原进程被杀或永不回调时，N 格容量一直扣到执行器重启（`executor.service.ts:2977-2990` 才清零）。
- **同一根因的第二个可观测后果（本次独立确认）**：广播执行行 `executorAddress` 为空 ⇒ `artifacts.service.ts:705-716` `verifyUploadAuth` 走 `executor_address_unbound` 分支恒 403 ⇒ **广播任务永远无法上传产物**（执行器侧静默失败，产物丢失）。
- 同类盲区：`failRunningExecutionsAfterRestart`（`executor.service.ts:2122-2132`）按 `executorId/executorAddress` 选行，广播行同样选不中，重启恢复也只剩 1h sweep 一条路。

**最小修法**：把扇出目标落到行上（新增 `broadcastTargetIds jsonb`，或复用 `executorId` 语义域存"目标集合"），三处消费：① `collectRunningLiveness` 对任意目标满足 `ONLINE && runningExecutionIds.has(id)` 即 defer；② 恢复时按目标逐个释放占坑 + `notifyExecutorKill` 扇出到每个目标；③ 广播行进入 retry 前先确认所有目标已被 kill 或已回调（否则宁可不重试）。产物面同步放开：以 `broadcastTargetIds` 判定上传执行器是否属于本次广播目标，替代 `executorAddress` 绑定。

**验证（先红后绿）**

- `scheduler/__tests__/scheduler.service.spec.ts` 新增 `it("defers a broadcast row whose target executor reports it as running")`：行 `isBroadcast=true, executorAddress=null`，执行器 E `ONLINE` 且 `runningExecutionIds=[id]` → 断言 `timedOut/recovered` 为空、`transitionToTerminal` 未被调用（当前必红）。
- 再补 `it("kills every broadcast target before retry")`：断言 `notifyExecutorKill` 被调 N 次（当前 0 次）。
- **现有测试零覆盖**：该 spec 的 CONSISTENCY-02 用例（`:3152-3370`）全部候选行都带 `executorAddress`；全文件无 `isBroadcast`/`broadcast` 字样。

**回归风险**：中-高（涉及派发契约与 sweep 收尾）。建议先只做"广播行不参与 stale 自动恢复"（最小止血：`baseWhere` 排除 `isBroadcast` 且 `executorAddress IS NULL`），再迭代修占坑/产物面。

---

## 4. P2：stale sweep 的超时桶绕过 `tasks.timeoutAction` —— `notify_only` 也被下发 kill，`kill`（缺省）也被重排

**级别**：P2（与文档契约直接冲突 + 可造成双跑）。

**位置 / 关键代码**：`apps/admin-api/src/modules/scheduler/scheduler.service.ts:1918-1955`

```ts
for (const row of recoveredRows) {          // ← 含 timedOut 桶（:1834 起写 status=TIMEOUT）
  ...
  if (!this.executorService.hasRetryBudget(task, exec)) continue;
  retryables.push({ id: row.id, exec, task });
}
await this.executorService.notifyExecutorKill(exec.id, exec.executorAddress, exec.executorId);
await this.executorService.scheduleRetryAfterRecovery(task, exec, "stale_recovery");
```

契约原文 `apps/admin-api/src/modules/task/timeout-policy.util.ts:14-22`：`notify_only`「**不向执行器下发任何终止指令**……适用'宁可跑完也别杀'的批任务」；`kill`（缺省/null）「admin 侧把执行置 TIMEOUT 且**绝不重试**」。该文件的唯一生产消费点在回调侧（`execution-callback.collaborator.ts:769-793`，且只放行 `kill_retry`）；`scheduler.service.ts` 全文无 `timeoutAction` / `normalizeTimeoutAction`（grep 为空）。

**触发链**：执行器侧到点树杀 + 回调 → 回调彻底丢失（token 轮换 401 / Redis 抖动 / 中台重启丢批）→ 行滞留 RUNNING → sweep 超阈值 → `timedOut` 桶写 `TIMEOUT` → `:1918-1955` **不看策略**：`notifyExecutorKill` + `scheduleRetryAfterRecovery`。

**后果**：`notify_only` 批任务被下发终止指令（用户显式选了"宁可跑完也别杀"，进程被树杀、产出丢失）；`kill` 缺省策略被重排一次新执行（`maxRetry` 默认 3 ⇒ 默认就重排），原进程因 kill 是 best-effort（`notifyExecutorKill` 全程 try/catch 吞错）可能仍在跑 ⇒ 同任务两条并发执行。

**最小修法**：在 `retryables` 收集处按 `normalizeTimeoutAction(taskById.get(exec.taskId)?.timeoutAction)` 分流：`notify_only` → 既不 kill 也不 retry（只记日志 + 告警）；`kill` → 保留 kill、跳过 retry；`kill_retry` → 现状。判定抽进 `timeout-policy.util.ts`（`shouldKillOnRecovery/shouldRetryOnRecovery`）与回调侧共用，避免第三份口径。

**验证（先红后绿）**：`it("does not send kill for a notify_only task recovered by the timeout bucket")` 断言 `notifyExecutorKill` 与 `scheduleRetryAfterRecovery` 均未调用（当前两者都调用）；再补 `it("does not retry a kill-policy timeout recovery")`。
**现有测试未覆盖**：`scheduler.service.spec.ts` 无 `timeoutAction` 用例（grep 为空）；`:2832` 的 per-task timeout 用例只断言写 TIMEOUT，不断言 kill/retry 与策略的关系。

**回归风险**：低（收敛行为，不新增路径）。注意别影响 `kill_retry` 的既有语义与预算判定顺序。

---

## 5. P2：`POST /executors/pull` 先 RPOP 命令再判协议 —— 协议降级后 pull 行的控制命令被静默销毁

**级别**：P2（静默 no-op，业务侧已记"入队成功"）。

**位置 / 关键代码**：`apps/admin-api/src/modules/executor/executor-pull.service.ts:508-521`（命令在**任何** `wantCommands` 判断之前就 `rpop` 并出队）

```ts
while (commands.length < ExecutorPullService.MAX_COMMANDS_PER_PULL) {
  raw = await client.rpop(cmdKey);          // 命令已离开 Redis
  const parsed = await this.parseCommand(client, raw, executorId);
  if (parsed) commands.push(parsed);
}
```

`apps/admin-api/src/modules/executor/executor.controller.ts:729-746`

```ts
const wantCommands = isPull && supportsControlPlane(executor.protocolVersion);
const { task: payload, commands } = isPull
  ? await this.pullService.pullWork(executor.id, waitMs, { wantTask, isConnected: isClientConnected })
  : { task: null, commands: [] };
... ...(wantCommands ? { commands } : {}),
```

**触发链**：`notifyExecutorKill` / `pushDeployToExecutor` / `app-stop` → `deliverControlCommand`（`executor.service.ts:2389-2405`，仅当 `resolveExecutorTransport` 判 pull 且 `supportsControlPlane` 才入队）→ 命令进 `acf:cmd:{executorId}`（TTL 30min）→ 该行重新注册后 `protocolVersion` 降到 `<2` 或 null（`executor.service.ts:2536/2802` 白名单写入，执行器版本回滚即发生）→ 执行器继续长轮询 `POST /executors/pull` → `pullWork` 把残留命令全部出队 → 控制器因 `wantCommands=false` 整段**不放进响应** → 命令永久消失。

**后果**：`app_deployments` 侧按"入队成功"记 OK，实际 `app-stop`/`app-uninstall`/`kill-execution` 从未执行 ⇒ NAT 内执行器 daemon 继续跑（uninstall 后目录仍在、kill 后孤儿进程继续产生副作用），中台无失败记录。与本仓自己的守卫理由冲突：`executor.service.ts:2312-2322` 明确拒绝为 protocol<2 的 pull 执行器入队，理由是"静默把命令丢进执行器不认识的字段才是真正的事故"。

**最小修法**：把 `wantCommands` 下沉进 `pullWork(executorId, waitMs, { wantTask, wantCommands, isConnected })`，`wantCommands === false` 时**整段跳过**命令出队（任务侧逻辑不变）；或丢弃前 `LPUSH` 回原位并记 warn。同时让该分支 `recordRuntime("pull_commands_skipped")` 可观测。

**验证（先红后绿）**：`executor-pull.service.spec.ts` 新增 `it("does not consume commands when the executor cannot receive them")`：`protocolVersion: 1` + 队列 1 条命令 → 断言 `llen === 1` 且响应无 `commands`（当前 `llen === 0`）。
**现有测试把出队当期望**：该 spec `:342-443` 的每条 `pullWork` 用例都断言命令被弹出（`commands.map(c => c.commandId)`），没有"协议不支持时不得消费"的用例。

**回归风险**：低。注意 `pullWork` 的 `waitMs` 空转语义（无任务、无命令时应立刻返回），别把跳过命令误做成阻塞到窗口耗尽。

---

## 已验证（读了哪些调用链 / 跑了什么）

全部为**只读静态探查**（AGENTS.md 验收分级：静态探查）。未跑单测、未起 PG/Redis、未构造故障注入。

- **审批四眼核心**：`agent-approvals.service.ts`（全文，含 `buildKey:302-310`、`request:314-422`、`decide:449-520`、`consume:913-964`、`expireStalePending:811-835`、`findActiveSessionGrant:768-800`）；确认 `consume` 是单条条件 UPDATE（`{approvalKey, status:'granted', scope:'once', policyFingerprint}`）、二次 consume 必 0 行、事件只在 `affected>0` 后写 ⇒ **不存在二次副作用**；`decide` 钉 `status='pending'` ⇒ **不存在双 grant**。
- **self-approval**：`agent-approval-wakeup.service.ts:33-57` + `agent.controller.ts:844-851 / 1031-1038`（grant 与 phrase 双入口都拦；phrase 另禁 `sop_publish`）。
- **发现 1 的机制**：`agent-runtime.service.ts:1352-1390`、`tool-executor.service.ts:396/579-585`、`tool-call-row.util.ts:79-99`、`agent-sanitize.util.ts:20-21/56-62/84-86`、`agent-session.service.ts:1984-2004`、`agent-runtime.service.spec.ts:2100-2185`。
- **发现 2 的死代码**：`agent-session.service.ts:601-615/2226-2270/2298`，全仓 grep（排除 `__tests__`/`*.spec.ts`）确认 `sweepStaleApprovals` / `sweepAbandonedWaitingInput` 无调用点，`expireStalePending` 唯一调用者在 `sweepStaleApprovals` 内；`agent-session.service.spec.ts:575-615` 只看 `sessions.find`。
- **发现 3 的链路**：`scheduler.service.ts:136-138/177/1643-1690/1680-1760/1770-1900/1909-1960/2140-2180`、`executor.service.ts:1990-2030（notifyExecutorKill 的 address 空早退）/5905-5960（dispatchBroadcast）/2122-2132`、`task.processor.ts:233/258/335-370`、`execution-callback.collaborator.ts:600-640`、`artifacts.service.ts:700-726`（`executor_address_unbound`）。
- **发现 4**：`timeout-policy.util.ts` 全文（契约原文）、`execution-callback.collaborator.ts:752-800`（唯一生产消费点）、`scheduler.service.ts:1909-1955`。
- **发现 5**：`executor-pull.service.ts:495-530`、`executor.controller.ts:700-760`、`executor.service.ts:2312-2322/2389-2405`。
- **批复审查过、确认无缺陷（避免重复劳动）**：
  - **per-execution HMAC token**：`execution-callback-token.util.ts`（`timingSafeEqual` + 长度前置、`expiresAtSec <= nowSec` fail-closed）、`execution-callback.controller.ts:161-178/319-346`（逐项校验 `item.executionId === claims.executionId`，A 的 token 回调不了 B）、`:372-393`（per-executor 候选逐个完整验签）。
  - **共享令牌 fail-closed**：`verify-executor-token.util.ts:48-50` 未配置时**抛错**而非放行；`/uploads` 静态中间件 `upload-auth.middleware.ts` 先 JWT 后共享令牌，最后 401（`PUBLIC_UPLOAD_PREFIXES` 为空）。
  - **产物面**：`artifacts.service.ts:119-130`（UUID + 裸名 + `basename` + 目录内断言）、`assertArtifactReadable:393-426`（ADMIN / 属主 / editor+ 项目，无主恒 403）、`verifyUploadAuth:649-726`（SEC-1：共享令牌默认拒绝、per-executor 校验绑 `executorAddress`）、`artifacts.controller.ts:284-329`（三个读端点均传已认证主体）。
  - **审计/执行 CSV 注入**：`csv-export.util.ts:41-78`（`= + - @ \t \r` 前缀加单引号，且**先**防注入**后** RFC 4180 包裹）、`audit.service.ts:222-260` 同款、导出有痕截断标记。
  - **配置脱敏**：`config.controller.ts:250-262`（明文仅 ADMIN）、`:299-312`（`isSecret` ⇒ `***`）、`config.service.ts:280-341`（`***` 哨兵解析回真值，绝不写库）。
  - **API Key 越权面**：`jwt-auth.guard.ts:45-90`（`JWT_ONLY_API_KEY_PATHS` 含 `config`，路径归一化小写）、`api-key-scope.util.ts:42-81`（`manage` 放行所有非排除写）。`RolesGuard` 对 `ApiKeyUser`（无 `role` 字段，`auth-user.interface.ts:29-36`）恒拒 —— 因此 `@Roles` 覆盖面（`/ai/*`、`/agent/*`、`/config/*`、`/sop/*`、`/workbench/*`）不受 API Key 影响；本次未发现"新端点遗漏 `@Roles`/`@WriteGuard`"（抽查 commit `3d939596` 的 `PUT /agent/trigger-config` 与 `POST /agent/telemetry/consent`，两者都在类级 `@Roles(ADMIN)` 之下）。
  - **释放审批一键重试**：`release-approval.service.ts:351-457` + `release-retry.controller.ts:190-260`；`consume` 把 `policyFingerprint` 放进 WHERE、`publish` 只在 `consume` 成功后发生 ⇒ 客户端自报的 `expectedReason` 不构成"重复发布"的入口（服务层是真正的闸）。
  - **SSRF**：`common/utils/safe-http.util.ts`（`localhost` 先于 DNS 拒绝、解析后逐地址判内网、link-local/云元数据恒拒、`assertAndPinHttpUrl` 钉 IP）；`event-subscriptions` 的 DTO 用 `@IsUrl` + service 侧 `assertSafeHttpUrl` 深校验；admin-api 内除 `task-template.constants.ts` 的内置模板脚本外**没有**裸 `fetch()` 消费用户可控 URL。

## 未验证假设（必须在修复前提升验证级别）

1. **发现 1**：未跑测试、未起 PG。结论基于源码推演（`buildKey` 对 `canonicalJson(args)` 取 sha256；脱敏/截断必然改变 args ⇒ 键必然不同）。**建议用真实 Nest + 真 PG 复现一次**（单测替身足够，但要断言 `agent_approvals` 行数变化）。
2. **发现 1 的可达频率**：未统计线上参数分布。含 `sha256`/`token`/长脚本的参数很常见，但"是否常见到每次审批都触发"未经数据验证。
3. **发现 2**：未验证是否另有部署侧 cron/外部脚本调用这两个 sweep 方法（例如运维 sidecar 通过内部接口触发）；若存在，本条应降级。
4. **发现 3**：未在真 PG + 真执行器上复现"广播行被 sweep 回收而机队仍在跑"。触发条件为 `executeMode=broadcast` +（`timeout=0` 且运行 >1h）或（回调丢失且年龄 > `max(2×timeout,60s)`）；`agents` 侧的 fleet 规模与广播使用频率未统计。
5. **发现 3 的产物后果**：广播行上传产物 403 是源码确定性结论（`verifyUploadAuth` 对 `!exec.executorAddress` 恒抛），但"广播任务是否本来就依赖产物上传"未验证。
6. **发现 4**：把"执行器超时回调彻底丢失"当作可达场景（未做故障注入）；也未确认 `docs/` 是否另有"stale sweep 例外于 timeoutAction"的声明。
7. **发现 5**：可达性依赖"pull 行的 `protocolVersion` 在执行器版本回滚/降级后被重新注册为 `<2` 或 null"，属登记面 + 部署面组合，未确认线上发生过该组合。
