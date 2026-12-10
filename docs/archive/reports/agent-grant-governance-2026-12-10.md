# 会话级免审授权治理 · 企业级交付报告

- 日期：2026-12-10
- 仓库：`/Users/zou/project/AutoCodeFlow`
- 分支：`develop`（本地领先 `origin/develop` 160 个提交，**未 push**）
- 本轮范围：R295–R315（2026-12-10 连续 21 轮）
- 交付形态：后端契约 + 管理端页面 + 迁移/索引 + 单测/真栈 e2e/浏览器验收 + 交接文档

---

## 1. 执行摘要

本轮把「会话级免审授权」从一个只能批准/拒绝的内部机制，补成了**可治理、可观察、可撤销、可审计、可导出**的企业级闭环：

1. **可选作用域**：批准时可选「仅本次」或「本会话」；缺省保持 session，兼容旧调用方。
2. **授权可见**：会话详情可查看当前生效的会话级授权；全局 `/agent-grants` 页面可盘点所有生效授权。
3. **策略可判断**：每行标记 `current / stale / unknown`，并给出 `usable`；策略快照缺席时显式 `unknown`，不伪装成正常。
4. **可撤销**：单行撤销 + 批量撤销所有 `stale` 授权；撤销是终态，重复撤销 409。
5. **撤销可解释**：可选 `reason`，经脱敏后只写审计，不落授权表、不回显。
6. **历史可查**：会话内撤销历史读面；撤销后自动刷新，不依赖手工刷新页面。
7. **失效可收口**：一键撤销全部 stale；current 不动，正在执行的调用不受影响。
8. **全局可盘点、可筛选**：发起人/工具名/策略态筛选 + 分页 + 四张 KPI 卡；`summary` 恒定为全集口径，不随筛选跳变。
9. **索引可证明**：真 PG `EXPLAIN` 证明部分索引被选中，不是“建了就算”。
10. **可导出**：当前筛选全量 CSV，11 列白名单、BOM、公式注入防护、10 000 行有痕截断。
11. **导出可审计**：每次导出写 append-only `audit_logs`（筛选/行数/上限/是否截断/导出人），截断事实通过 `X-Result-*` 响应头回传页面；审计动作可在 `/audit/actions` 发现，并在审计列表/动作过滤器显示 zh/en 标签（不再裸露 `agent.session_grant.*` 代码）。
12. **有运行手册**：状态判断、每班巡检、撤销、导出、审计查询与常见问题见 [`docs/agent-grant-governance.md`](../../agent-grant-governance.md)。

**结论：核心用户路径已打通并有分层证据；仍存在明确的非阻塞边界（见第 8 节），没有被包装成“全绿”。**

---

## 2. 交付时间线

| 轮次 | 主题 | 关键结果 |
|---|---|---|
| R295 | 批准作用域 | `scope: once \| session`，缺省 session；列表透出 `sessionGrantEligible` |
| R296 | 会话授权可见 | ADMIN-only `GET /agent/sessions/:id/grants`；前端授权面板 |
| R297 | 真栈 e2e | 审批 scope + 授权读面 HTTP e2e |
| R298 | 撤销闭环 | 迁移 218；`revoked/revokedAt/revokedBy`；单行撤销端点；二次确认 |
| R299 | 策略一致性 | `policyState current/stale/unknown` + `usable`；指纹不出域 |
| R300 | 撤销审计 | append-only `audit_logs`；`auditRecorded`；失败不回滚撤销 |
| R301 | 操作闭环 | 授权面板随审批处置自动刷新；稳定排序 stale→unknown→current |
| R302 | 撤销历史 | 会话内撤销历史读面；迁移 219 部分表达式索引 |
| R303 | 批量收口 | `revoke-stale`；仅撤 stale；逐行审计；409 归入 skipped |
| R304 | 索引证据 | 真 PG `EXPLAIN` 命中迁移 219 索引；零生产代码 |
| R305 | 浏览器验收 | 批量撤销 → 列表收口 → 历史留痕；暴露窄屏真实缺陷 |
| R306 | 信息层级修复 | 审批表在授权面板之前；Table 横向滚动；浏览器断言标题 y 序 |
| R307 | 撤销原因 | 可选 reason，脱敏 + 长度上限；只进审计；历史新增原因列 |
| R308 | 自动刷新 | 撤销后历史面板重拉；换 token abort 在途请求；删掉 `page.reload()` |
| R309 | 全局盘点读面 | ADMIN-only `GET /agent/grants`；白名单投影；分页/筛选 |
| R310 | 全局盘点页 | `/agent-grants` 独立页；KPI/筛选/分页/会话直达；路由/菜单/命令面板接线 |
| R311 | 策略态筛选 | `policyState` query；summary 恒定、items/total 收窄；KPI 卡可点 |
| R312 | 盘点索引 | 迁移 220 部分索引；真 PG 计划断言；down→up 演练 |
| R313 | 可访问性/窄屏 | aria-label、行链接可区分、390px 与纯键盘验收、工具列断词修复 |
| R314 | CSV 导出 | 11 列全量导出；BOM/公式注入防护/10k 截断；工具条排版修复 |
| R315 | 导出审计/截断可观测 | 导出写审计；`X-Result-Truncated/Limit`；页面截断 warning |

---

## 3. 架构与数据模型

```text
┌──────────────────────────── admin-web ────────────────────────────┐
│ /agent-grants  AgentGrantsPage                                     │
│   ├─ GrantKpiCards（summary/筛选入口）                              │
│   ├─ GrantFilters（发起人/工具/策略态）                              │
│   ├─ GrantColumns（表格列）                                         │
│   └─ 导出 CSV（blob + X-Result-Truncated/Limit）                     │
│ /agent-sessions  详情抽屉                                           │
│   ├─ SessionGrantsPanel（active grants / 撤销 / 批量撤销）           │
│   └─ SessionGrantRevocationsPanel（撤销历史 / 刷新 token）           │
└──────────────────────────────┬─────────────────────────────────────┘
                               │ JWT + ADMIN
┌──────────────────────────────▼─────────────────────────────────────┐
│ admin-api                                                           │
│ AgentGrantInventoryController  GET /agent/grants                    │
│                                GET /agent/grants/export             │
│ AgentController                POST .../grants/:key/revoke          │
│                                POST .../grants/revoke-stale         │
│                                GET  .../grant-revocations           │
│                                                                    │
│ AgentGrantInventoryService  ── 共享 buildBaseQuery/投影/策略态谓词   │
│ AgentApprovalsService       ── 条件更新/撤销/批量 stale             │
│ AuditService                ── append-only 审计 + 撤销历史读面       │
└──────────────────────────────┬─────────────────────────────────────┘
                               │
        ┌──────────────────────┼──────────────────────┐
        ▼                      ▼                      ▼
  agent_approvals         agent_sessions          audit_logs
  scope/status/expiresAt  innerJoin（孤儿不展示）   append-only 事实源
  revokedAt/revokedBy     标题/发起人              撤销/导出事件
```

### 数据与索引

- **迁移 218**：`agent_approvals` 增加 `revokedAt` / `revokedBy`，状态增加终态 `revoked`。
- **迁移 219**：撤销历史读面部分表达式索引
  `idx_audit_logs_agent_grant_revoke_session ON audit_logs ((detail->>'sessionId')) WHERE action='agent.session_grant.revoke'`
- **迁移 220**：全局 active 授权部分索引
  `idx_agent_approvals_active_session_grants ON agent_approvals ("expiresAt","approvalKey") WHERE scope='session' AND status='granted' AND "revokedAt" IS NULL`
- 三个迁移均已在 `autoflow_test` 应用，并登记 `docs/PLAN-CLAIMS.md`。
- 迁移 219/220 均采用 `CONCURRENTLY` + `transaction=false` + 会话级 `statement_timeout=0` + `finally RESET`；220 的 up/down 两侧对称。

---

## 4. 接口契约

### 4.1 全局 active 授权

`GET /agent/grants`（ADMIN-only）

- Query：`page 1..10000`（默认 1）、`pageSize 1..100`（默认 20）、`username 1..64`、`toolName 1..128`、`policyState current|stale|unknown`
- 谓词：`scope='session' AND status='granted' AND expiresAt>now AND revokedAt IS NULL`
- 排序：`expiresAt ASC, approvalKey ASC`；`offset/limit` 分页
- 响应：`items[]`（11 字段白名单）、`total`（过滤后）、`page`、`pageSize`、`summary{total,current,stale,unknown,expiringSoon}`
- **summary 恒定**按 username/toolName 统计全集，**不吃 policyState**；items/total 吃过滤。
- 快照缺席：全部 `unknown/usable=null`，仍 200，不伪造 current。

### 4.2 CSV 导出

`GET /agent/grants/export`（ADMIN-only）

- Query：只收 `username` / `toolName` / `policyState`；传 `page/pageSize` 在 whitelist 下 400。
- 全量当前筛选 active 授权，最多 10 000 行；超限截断并追加 `# truncated at 10000 rows`。
- CSV 11 列：`sessionId,sessionTitle,sessionCreatedBy,approvalKey,toolName,decidedBy,decidedAt,expiresAt,createdAt,policyState,usable`
- UTF-8 BOM + `\n`；日期 ISO-8601 UTC；null 日期空串；`usable` 三态 true/false/空串。
- 所有单元格走共享 `toCsvRow/escapeCsvCell`：公式前缀 `= + - @ \t \r` 先加单引号，再按 RFC 4180 转义。
- 响应头：
  - `Content-Type: text/csv; charset=utf-8`
  - `Content-Disposition: attachment; filename="agent-session-grants.csv"`
  - `Cache-Control: no-store`
  - `X-Result-Truncated: 0|1`
  - `X-Result-Limit: 10000`
  - `X-Audit-Recorded: 0|1`
- 不导出 `policyFingerprint / preview / argsDigest / reason / 原始参数`。

### 4.3 撤销

`POST /agent/sessions/:id/grants/:approvalKey/revoke`（ADMIN-only，可选 body `{reason?}`）

- 仅 `scope=session` 的 `aprs-` 派生授权可撤销；`once`/已终态 409。
- 条件 UPDATE 撤销；重复撤销 409。
- 响应 `{ok, grant{approvalKey,status,revokedBy,revokedAt}, auditRecorded}`。

`POST /agent/sessions/:id/grants/revoke-stale`（ADMIN-only，可选 body `{reason?}`）

- 只撤 `policyState='stale'`；current 不动；unknown 不撤。
- 逐行条件更新 + 逐行审计；409/不可撤归入 `skipped`。
- 响应 6 键：`revokedCount, skippedCount, revoked[], skipped[], auditRecorded, auditFailures[]`。

### 4.4 撤销历史

`GET /agent/sessions/:id/grant-revocations?limit=`（ADMIN-only）

- 事实源 `audit_logs`；按 `createdAt DESC,id DESC`；limit 1..50 默认 20。
- 返回 8 键：`auditId, approvalKey, toolName, originalDecidedBy, revokedBy, revokedAt, recordedAt, reason`。
- audit 服务缺席/失败返回 503 `DEPENDENCY_UNAVAILABLE`，不返回空数组伪装“无撤销”。

### 4.5 审计事件

| action | resource | 写入时机 | detail |
|---|---|---|---|
| `agent.session_grant.revoke` | `agent_session_grant` | 单行/批量撤销 | sessionId/toolName/approvalKey/originalDecidedBy/revokedBy/revokedAt/可选 reason |
| `agent.session_grant.export` | `agent_session_grant` | CSV 导出成功后 best-effort | filters{username,toolName,policyState}/rowCount/limit/truncated/exportedBy |

导出 detail 的筛选值统一过 `sanitizeSecrets`；不写 CSV 内容、不写指纹/原始参数。审计失败不回滚下载，响应头 `X-Audit-Recorded: 0` + `logger.warn`。

---

## 5. 安全与合规设计

- **权限**：所有读面/写面类级 `JwtAuthGuard` + `@Roles(ADMIN)`；真栈 e2e 覆盖无 token 401、低权 USER 403。
- **白名单投影**：列表/导出只 `select` 必要字段；`preview/argsDigest/reason` 连读都不读；`policyFingerprint` 只内存派生，不出域。
- **撤销原因**：`normalizeRevokeReason` 先 `sanitizeSecrets(maxLength:200)` 再 trim；空串不写 reason 键；历史读面宽松回落不抛、不二次脱敏。
- **导出安全**：BOM + 固定表头 + 全单元格转义；公式注入前缀防护；`Cache-Control: no-store`；`Content-Disposition` 固定文件名；无敏感字段。
- **审计**：append-only `audit_logs`；撤销/导出均留痕；导出审计不含文件内容；审计失败可观测（`X-Audit-Recorded` + logger）。
- **失效收口**：批量只撤 stale，unknown 不撤；current 不动；正在执行的调用不受影响。
- **索引**：部分索引与谓词/排序逐字对齐；真 PG `EXPLAIN` 证明命中，不是只看 `pg_indexes`。

---

## 6. 验证证据（按级别，不越级）

| 级别 | 证据 | 结果 |
|---|---|---|
| 第 2 级：单测/内存替身 | `agent-grant-inventory-csv.spec.ts` + `agent-grant-inventory.service.spec.ts` + `agent-grant-inventory-endpoint.spec.ts` | **3 suites / 25 passed / 0.686s** |
| 第 3 级：真栈 HTTP | `test/agent-grants-inventory-http.e2e-spec.ts`（真 AppModule + 真 PG `autoflow_test` + 真 Redis + supertest） | **17 passed / 3.629s** |
| 第 3 级：真 PG 计划 | `test/agent-grant-inventory-index.e2e-spec.ts` + `test/agent-grant-revocation-index.e2e-spec.ts` | 索引存在 + `EXPLAIN` 命中；down→up 演练 |
| 第 2 级：前端页面 | `src/__tests__/agent-grants-page.test.tsx` | **22 passed / 1.193s** |
| 第 4 级：浏览器 | `apps/admin-web` Playwright（真实 `vite build` + `vite preview` 4176） | **10 passed / 25.5s** |
| 全量前端 | `admin-web` vitest | **538 files / 4352 passed / 1 skipped / 104.21s** |
| 门禁 | `make check`、size-caps、api-reference、api-i18n、web-type-drift、lint:i18n、check:docs、typecheck api/web/specs | **全部通过** |

### 关键断言

- 全局盘点：active 集合、孤儿不展示、summary 五数、三态过滤、AND 组合、分页稳定、白名单无敏感键、401/403。
- 导出：BOM、逐字表头、数据行=筛选命中数（非分页数）、三过滤与列表对齐、`page=2` 400、公式注入转义、白名单。
- 导出审计：按 `audit_logs.id > before` 精确取本轮新行，断言 filters/rowCount/limit/truncated/exportedBy；并断言导出未混入撤销读面，且 `/audit/actions` 能发现 `agent.session_grant.export`（审计页可筛）。
- 撤销：单行/批量、409、审计同 reason、脱敏、空 reason 不写键、二次批量 0/0 且审计不新增、400 不回显入参。
- 浏览器：批量撤销→列表收口→历史留痕；导出下载字节；截断响应头 warning；390×844 无页面横滚；键盘 KPI/筛选可达。

### 复跑命令（本机）

```bash
# 后端单测
cd apps/admin-api
PATH=/opt/homebrew/bin:$PATH npx --node-options="--experimental-vm-modules --max-old-space-size=4096" \
  jest src/modules/agent/runtime/__tests__/agent-grant-inventory-csv.spec.ts \
       src/modules/agent/runtime/__tests__/agent-grant-inventory.service.spec.ts \
       src/modules/agent/__tests__/agent-grant-inventory-endpoint.spec.ts --runInBand

# 真栈 e2e
set -a; . ../../.env; set +a
DB_HOST=127.0.0.1 REDIS_HOST=127.0.0.1 DB_DATABASE=autoflow_test \
ADMIN_TEST_PASS="$INITIAL_ADMIN_PASSWORD" \
npm run test:e2e -- --runTestsByPath test/agent-grants-inventory-http.e2e-spec.ts --runInBand

# 浏览器
cd apps/admin-web
PATH=/opt/homebrew/bin:$PATH npx playwright test -c playwright.agent.config.ts --reporter=line

# 门禁
cd /Users/zou/project/AutoCodeFlow
PATH=/opt/homebrew/bin:$PATH make check FILES="..."
PATH=/opt/homebrew/bin:$PATH npm run check:size-caps
PATH=/opt/homebrew/bin:$PATH npm run check:api-reference
PATH=/opt/homebrew/bin:$PATH npm run check:api-i18n
PATH=/opt/homebrew/bin:$PATH npm run check:web-type-drift
PATH=/opt/homebrew/bin:$PATH npm run lint:i18n
PATH=/opt/homebrew/bin:$PATH npm run check:docs
PATH=/opt/homebrew/bin:$PATH npm run typecheck:api
PATH=/opt/homebrew/bin:$PATH npm run typecheck:web
PATH=/opt/homebrew/bin:$PATH npm run typecheck:specs
```

---

## 7. 运维与发布

> 值班/审计操作口径见 [`docs/agent-grant-governance.md`](../../agent-grant-governance.md)；本节只讲迁移、环境与 Git。

### 迁移

```bash
cd apps/admin-api
DB_DATABASE=autoflow_test npx ts-node -r tsconfig-paths/register src/migration-lock-cli.ts show
DB_DATABASE=autoflow_test npx ts-node -r tsconfig-paths/register src/migration-lock-cli.ts up
```

- `npm run migration:show` 经 typeorm CLI 不透传 `.env` 连接参数，本机不要用它。
- 迁移 219/220 在测试库已应用；生产大表 `CONCURRENTLY` 的构建时长/锁行为**未实测**，上线需按表体积排窗口。

### 运行前置

- Node：`/opt/homebrew/bin/node` v26.14.0
- PG/Redis：`127.0.0.1:5432 / 6379`，测试库 `autoflow_test`
- 真栈 e2e 必须设 `ADMIN_TEST_PASS="$INITIAL_ADMIN_PASSWORD"`（来自 `.env`），`admin/admin123` 仅 CI 成立。
- `.env` 加载时会打印 `profile: command not found` / `2: command not found`，无害。

### Git

- 分支 `develop`，**未 push**；`main` 保持与 `origin/main` 一致。
- 用户自己的 `AGENTS.md` / `Makefile` 工作区改动**未纳入**本报告涉及的提交。
- 最近提交：
  - `0260b3797 feat(agent): R315 导出写审计并回传截断信号`
  - `2bf5646d5 docs(handoff): R315 导出审计交接与台账 Round 334`
  - `3b0d47bcb feat(agent): R314 导出授权清单 CSV 并修复工具条排版`
  - `73e0f5b78 docs(handoff): R314 CSV 导出交接与台账 Round 333`

---

## 8. 已知边界与后续路线

### 已知边界（不阻塞本轮验收）

1. **撤销历史最多 50 行**，无游标翻页；当前靠会话内面板，长期历史可走通用 `/audit` 页。
2. **批量撤销串行**：逐行条件更新 + 逐行审计，最多 100 行；无后台 job/并发。
3. **审计保留期 180 天**：沿用通用 `audit_logs` 清理，不另建永久归档。
4. **导出审计无采样/去重**：每次导出 1 行；高频导出会产生审计行。
5. **导出上限 10 000 行**：超限只截断，不提供分段下载；页面已提示。
6. **GET 导出有审计副作用**：语义不纯，但为合规保留，已在注释说明。
7. **生产大表索引构建未实测**：测试库行数少；上线需排窗口。
8. **浏览器只验 Chromium**：Safari/Firefox、真实读屏软件（NVDA/VoiceOver）、完整 Tab 序未测。
9. **`X-Audit-Recorded` 未 expose**：前端不读，仅服务端/测试可观测。
10. **`URL.revokeObjectURL` 紧接 click**：Chromium 通过，旧 Firefox/Safari 需验证。

### 后续 3–5 个切片建议

- **P1：撤销历史游标分页**：`(createdAt,id)` keyset + 前端“加载更多”，替代固定 50 行。
- **P1：批量撤销后台化**：大批量 stale 收口改 BullMQ job，前端轮询进度；当前 100 行串行足够小场景。
- **P2：全局撤销时间线**：在 `/agent-grants` 增加“撤销记录”tab，复用 `/audit` 的 keyset 能力。
- **P2：导出分段/异步**：超过 10 000 行时生成后台导出任务，邮件/下载中心取件，避免“截断即终点”。
- **P3：真实读屏与跨浏览器**：NVDA/VoiceOver + Safari/Firefox 的键盘/窄屏回归。

---

## 9. 截图

- 桌面：`artifacts/verification/r313-agent-grants-desktop.png`（1280px，KPI 3/2/1/1、三行授权、工具条左右分列、导出/刷新右侧）
- 窄屏：`artifacts/verification/r313-agent-grants-narrow.png`（390×844，KPI 单列、筛选两行、表格容器内横滚，页面无横向溢出）

截图由 R315 的 Playwright 全量运行重新生成，`artifacts/` 已 gitignore，不进版本库。

---

## 10. 结论

R295–R315 把会话级免审授权从“能批准”推进到“能治理、能收口、能追溯、能导出、能审计”的完整链路。核心路径在**真栈 HTTP（第 3 级）**和**真实浏览器（第 4 级）**均有证据，单测/真 PG 计划证据/全量门禁齐全；同时明确保留了 10 条边界，没有把未测项写成已验收。

下一步优先做**撤销历史游标分页**与**批量撤销后台化**，这两项直接决定授权规模上来后的可用性；全局撤销时间线与异步导出可作为治理体验的增强。
