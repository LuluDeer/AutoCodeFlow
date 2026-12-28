# 会话级免审授权治理手册

> **受众**：平台管理员、值班人员、审计与合规人员
> **状态**：稳定 · **最后核对**：2026-12-28
> 本手册覆盖会话级免审授权的查看、撤销、导出与审计，并串联平台级企业授权与审批治理体系。

- 相关页面：`/agent-grants`、`/agent-sessions`（详情抽屉）
- 相关契约：[api-reference.md](api-reference.md) 的 `/agent/grants*`、`/agent/sessions/:id/grants*`
- 交付报告：[agent-grant-governance-2026-12-10.md](archive/reports/agent-grant-governance-2026-12-10.md)

---

## 1. 这套东西解决什么问题

Agent 调用敏感工具（回滚版本、停止部署、升级部署）时，会生成待审批单。管理员批准时可以选择：

- **仅本次**：只放行当前这一次调用，不派生后续免审。
- **本会话**：在当前会话内，同一工具 + 同一参数再次调用时免审，直到授权过期、被撤销或策略变化。

「会话级免审授权」就是后一种派生出来的通行证。本手册覆盖它的查看、判断、撤销、导出与审计。

---

## 2. 四个状态先分清

| 字段 | 取值 | 含义 | 管理员动作 |
|---|---|---|---|
| `scope` | `once` / `session` | 一次性审批 / 会话级派生授权 | 只有 `session` 可撤销 |
| `status` | `pending` / `granted` / `denied` / `revoked` | 审批单状态 | `revoked` 是终态，不可恢复 |
| `policyState` | `current` / `stale` / `unknown` | 授权签发时的策略指纹与当前策略是否一致 | `stale` 应尽快收口；`unknown` 先查策略快照 |
| `usable` | `true` / `false` / `null` | 当前是否还能被消费 | `false` 不要继续依赖；`null` = 无法判断 |

判断口径：

- `current`：策略未变，授权仍可用。
- `stale`：策略已变（含旧数据无指纹），下次同参命中会被 `policy_changed` 拒绝，应撤销。
- `unknown`：策略快照服务不可用，系统不猜；先检查策略快照/配置，再决定是否撤销。
- `usable=false`：服务端已判定不可用（通常是 stale）；`usable=null` 与 unknown 同源。

---

## 3. 日常巡检（建议每班一次）

1. 打开 `/agent-grants`。
2. 看四张 KPI 卡：
   - **生效授权**：当前 active 总量；
   - **策略一致**：current；
   - **策略已失效**：stale，重点；
   - **24h 内到期**：即将自然过期，不可点（仅提示）。
3. 点「策略已失效」卡 → 表格只显示 stale 行 → 点「撤销全部已失效（N）」。
4. 二次确认框会明确「current 不动、正在执行的调用不受影响」；确认后列表刷新。
5. 需要追某个会话：点行内「查看会话」→ 跳到该会话的审批 tab，可看授权面板与撤销历史。

> `summary` 永远按发起人/工具名统计全集，**不会**因为点了策略态卡而变小；变的是表格与 `total`。这是有意设计，避免 KPI 数字随筛选跳变。

---

## 4. 单行撤销

入口：会话详情 → 审批 tab → 授权面板 → 行内「撤销」。

- 只对 `scope=session` 的 `aprs-` 派生行开放；`once` / 已终态返回 409。
- 可选填「撤销原因」（最多 200 字，勿填密钥/令牌；服务端会脱敏）。
- 撤销是**终态**：不提供恢复/重新授权；需要再授权就重新走审批。
- 撤销成功后授权面板与撤销历史都会自动刷新（不需要手工刷新页面）。

---

## 5. 导出与审计

### 5.1 导出 CSV

入口：`/agent-grants` 顶部「导出 CSV」。

- 导出的是**当前已应用筛选**下的全部 active 授权，不是当前页。
- 不带 `page/pageSize`；带分页参数会被后端 400。
- 最多 10 000 行；超过时文件末尾追加 `# truncated at 10000 rows`，页面同时弹 warning「仅包含前 10000 行」。
- 列（11 列）：`sessionId,sessionTitle,sessionCreatedBy,approvalKey,toolName,decidedBy,decidedAt,expiresAt,createdAt,policyState,usable`
- 文件为 UTF-8 BOM + `\n`；Excel 打开中文不乱码；公式注入前缀已加单引号。
- 不含指纹、预览、参数摘要、撤销原因。

### 5.2 导出审计

每次导出成功都会写一条 append-only `audit_logs`：

- `action=agent.session_grant.export`
- `resource=agent_session_grant`
- `detail.filters`：`username / toolName / policyState`（已脱敏）
- `detail.rowCount / limit / truncated / exportedBy`

审计失败不阻塞下载；响应头 `X-Audit-Recorded: 0`，服务端 `logger.warn` 留痕。

### 5.3 在审计页查导出/撤销

- `/audit` 页的 action 过滤器是 DB 侧 DISTINCT 清单，导出动作会自动出现。
- 查撤销：`agent.session_grant.revoke`；查导出：`agent.session_grant.export`。
- 撤销读面只认 `action=agent.session_grant.revoke + resource=agent_session_grant`，导出事件不会混进撤销时间线。

### 5.4 只读 SQL 核对（谨慎）

```sql
-- 最近 20 条导出
SELECT id, username, "createdAt", detail
FROM audit_logs
WHERE action = 'agent.session_grant.export'
ORDER BY "createdAt" DESC, id DESC
LIMIT 20;

-- 某会话的撤销历史
SELECT id, username, "createdAt", detail
FROM audit_logs
WHERE action = 'agent.session_grant.revoke'
  AND detail->>'sessionId' = '<session-id>'
ORDER BY "createdAt" DESC, id DESC
LIMIT 50;
```

`audit_logs` 是 append-only；不要手工 UPDATE/DELETE，保留期由既有 180 天清理任务负责。

---

## 6. 常见问题

**Q：为什么 `stale` 撤销按钮是灰色的/没有？**
A：先确认该行 `scope=session` 且 `status=granted`；`once`、已撤销、已过期都不在可撤集合。

**Q：批量撤销返回 `skipped` 是什么？**
A：撤销瞬间该行已被别人撤销、已过期或不再满足条件；不是失败，按 skipped 计数，可刷新再看。

**Q：`unknown` 能不能一键撤？**
A：不能。unknown 表示读不到策略，系统不把“读不到”当成“全部要撤”；先恢复策略快照，再按 stale 处理。

**Q：导出提示截断了怎么办？**
A：缩小 `username` / `toolName` / `policyState` 筛选，分批导出；当前不支持超过 10 000 行的单文件或异步导出。

**Q：撤销后能恢复吗？**
A：不能。撤销是终态；重新授权需重新走审批。

**Q：审计里为什么有导出记录但没有文件内容？**
A：合规只记录“谁在何时导出了哪些筛选、多少行、是否截断”，不复制文件内容，避免审计库二次扩散敏感数据。

---

## 7. 权限与安全边界

- 所有 `/agent/grants*`、撤销、撤销历史端点均为 **ADMIN-only**；无 token 401，低权 USER 403。
- 列表/导出使用白名单投影；`preview / argsDigest / reason / policyFingerprint` 不出域。
- 撤销原因先 `sanitizeSecrets(maxLength:200)` 再 trim；空串不写 reason 键。
- CSV 全单元格走共享转义；公式前缀 `= + - @ \t \r` 加单引号。
- 导出响应 `Cache-Control: no-store`；文件名固定 `agent-session-grants.csv`。
- 生产大表索引使用 `CREATE INDEX CONCURRENTLY`；上线需按表体积排窗口，测试库演练不能替代生产观测。

---

## 8. 已知限制

1. 撤销历史面板最多 50 行，无游标翻页；长期历史走 `/audit`。
2. 批量撤销采用有界 keyset 分页串行逐行撤销 + 逐行审计：每页最多 100 行、最多扫描 10 页，单次调用硬上限 **1000 行**（`SESSION_GRANT_REVOKE_PAGE_SIZE=100`、`SESSION_GRANT_REVOKE_MAX_PAGES=10`，见 `apps/admin-api/src/modules/agent/runtime/agent-approvals.service.ts`）；达到上限时 HTTP 仍返回 200 并在响应中标记 `truncated: true`（提示管理员可继续触发下一轮收口），无后台 job。
3. 审计保留 180 天，不是永久归档。
4. 导出每次 1 行审计，无采样/去重。
5. 导出上限 10 000 行，只截断不分段。
6. 仅 Chromium 做过浏览器验收；真实读屏软件、Safari/Firefox 未测。

后续路线见交付报告第 8 节。

---

## 9. 关联企业授权与审批治理体系

除本手册聚焦的「单会话派生免审授权（`/api/agent/grants*`）」之外，平台已落地完整的企业级授权、审批编排与策略溯源体系，与会话级免审共享策略指纹与审计留痕机制：

| 能力域 | 核心接口 | 职责与安全边界 |
|---|---|---|
| **持久化审批票据** | `/api/agent/durable-approvals` | 面向跨会话可复用审批场景，按作用域类型与目标 UUID、工具名、归一化参数 SHA-256 摘要（`patternDigest`）和策略指纹签发；支持最大消费次数上限（`1..100`）、到期时间、四眼/共签校验，状态覆盖 `active` / `revoked` / `expired` / `exhausted` |
| **审批自动策略与熔断** | `/api/approval-auto-policy/*` | 提供原子权限预设（`/presets`：`read-only` / `workspace-standard` / `elevated-change`）、按优先级求值的条件式自动放行规则（`/rules`）、历史审批回放模拟，以及速率与异常熔断护栏；**硬红线：高危（dangerous）工具严禁配置自动放行** |
| **审批 SLA 与升级阶梯** | `/api/approval-escalation/*` | 为待审批单配置多级超时 SLA 阶梯，逾期自动逐级升级通知处理人并记录升级轨迹，防止高优先级审批长时间挂起 |
| **审批代理与 IM 审批卡** | `/api/approval-delegations*`、`/api/approval-im/*` | 支持值班轮换或休假期间配置限时审批代理（可查询有效代理链并发送代理通知），并通过钉钉/飞书原生交互式审批卡在 IM 侧完成审批闭环（其余渠道降级为 Markdown 通知） |
| **声明式权限规则与模拟** | `/api/permission-rules*` | 按优先级（`POST /api/permission-rules/reorder`）编排 Agent 工具与命令级权限规则，自动诊断同作用域高优先级规则遮蔽低优先级冲突规则；提供零副作用只读模拟（`POST /api/permission-rules/test`），系统级破坏性命令硬防线不可被 `allow` 规则覆盖 |
| **策略溯源解释** | `/api/governance/policy-explain*` | 只读跨 7 层治理防线（Kill-Switch、硬边界、工具权限与员工审批策略、沙箱策略交集、执行器出站网络策略、内容护栏、持久化审批）追踪某次拟执行动作的最终裁决、决定层与修复建议，零副作用且不消费审批 |
| **用户凭据台账与临期预警** | `/api/user-credentials/ledger`、`/api/user-credentials/expiring`、`/api/user-credentials/:id/impact` | 严格 **JWT-only**（拒绝 API Key 访问）；提供按员工/状态/到期窗筛选的脱敏授权台账、临期凭据与超 90 天未轮换预警（`withinDays` 默认 14 天）、一键按 `grantId` 撤销（`POST /api/user-credentials/grants/:grantId/revoke-by-id`），以及轮换/撤销前全平台依赖影响面预检 |

上述模块的审计事件与权限规则均汇入 `audit_logs`（按 `action` 过滤检索），并与职责分离开关 `SOD_SELF_APPROVAL`（默认 `enforce`）协同生效。
