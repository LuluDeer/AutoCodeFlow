# 客户端员工 C1 · 设备绑定 + personal 节点（R361 切片任务书）

> 状态：契约冻结（2026-12-11）· 目标分支 `develop` · 上游：
> [digital-employee-program.md](digital-employee-program.md) §4「客户端员工 C1–C4」、
> ADR-047（数字员工 Phase 1 权限）、迁移 211（`node` 表）、迁移 214（owner 约束）
> **本文件由主会话（lead）冻结。子 agent 不得自行改契约；冲突先回报再由 lead 裁决。**

---

## 0. 本程目标（C1）

**员工层目前只在 `admin-api` + `admin-web` 交付：`apps/executor-desktop` 无任何 `employee` 引用，`POST /api/nodes/register` 没有客户端调用方。C1 要把「业务用户在自己电脑上长期登录 → 本机注册为 personal 节点 → 在线心跳 / 锁屏与退出转离线」做成真实可用的闭环，为 C2（客户端员工列表）与 C4（隔离红队）打地基。**

一句话验收：
**① 用户登录桌面端 → 本机以稳定设备指纹幂等注册为 `personal` 节点，重启/重登不产生重复行；**
**② 登录态下心跳持续续命（`online` + `last_heartbeat_at` 前进）；**
**③ 锁屏 / 退出登录 / 退出应用后节点转 `offline`（不删除、不改归属）；**
**④ 同一设备换另一个账号登录：不抢设备、不跨用户复用节点，界面显式提示「设备已绑定其他账号」；**
**⑤ 真 PG（第 3 级）+ 桌面真栈（第 4 级）证据；反假绿可转红。**

---

## 1. 现状与差距

已存在（**不要重写**）：

- 迁移 211/214：`node` 表（`device_fingerprint` 全局唯一、`capability_profile` personal/shared、状态机 online/offline/orphaned/revoked、`machine_token_hash`）。
- `NodeService.registerPersonal`：同 owner 幂等复用并轮换设备令牌、跨 owner `RESOURCE_EXISTS`（fail-closed）、`revoked/orphaned` 不可复活。
- `NodeService.heartbeat`：仅 owner、仅 online/offline 可续命；0 行统一 422 `RELATED_RESOURCE_NOT_FOUND`。
- `NodeService.markOffline`：**仅 service 方法，未开放 HTTP 面**（注释明确「本轮只提供 service 方法」）。
- 桌面端已有 A-CORE 用户 JWT 会话：`src/main/acf-console/auth.ts`（safeStorage 信封落盘、401 单飞刷新、`getActiveContext()` 仅供 main 内部用），`operations.ts` 是管理面门面。
- 桌面端已有 `powerMonitor` resume 处理（执行器心跳），但**没有** lock-screen / unlock-screen 语义。
- 员工派发的 personal 节点隔离已在 `employee-scope-evaluator.ts` 实现（C4 的核心校验不在本轮）。

本轮缺口（本契约只做这些）：

1. 后端缺「客户端主动下线」HTTP 面（锁屏/退出需要）。
2. 桌面端无设备指纹、无节点注册/心跳/下线生命周期、无加密的设备令牌持久化。
3. 桌面端无「本机节点」可见状态面（用户无法知道本机是否已绑定、是否在线）。

**非目标（本轮不做）**：C2 员工列表/会话、C3 本地能力按会话申请、C4 红队、共享工位、节点资源限额、`machine_token` 的客户端侧二次校验（服务端目前只存摘要、不校验，本轮不扩）。

---

## 2. 冻结契约

### 2.1 后端：`POST /api/nodes/:id/offline`（切片 A）

- 路由：`@Controller("nodes")` 下 `@Post(":id/offline")`，全局前缀 `/api` ⇒ `POST /api/nodes/:id/offline`。
- 鉴权：类级 `JwtAuthGuard`；`@WriteGuard("node", { scope: "authenticated" })`（与 register/heartbeat 同口径，owner 校验在 service 条件写里）；`@HttpCode(200)`；响应 `NodeResponseDto`。
- 语义（**幂等**）：
  - `status='online'` → `offline`，返回更新后行；
  - `status='offline'` → 直接返回当前行（**不写审计、不改 `lastHeartbeatAt`**）；
  - 节点不存在 / 不属于当前用户 → 422 `RELATED_RESOURCE_NOT_FOUND`（与 heartbeat 一致，不泄露归属）；
  - `orphaned` / `revoked` → 400 `VALIDATION_FAILED`（detail 含当前状态，复用 `throwTransitionFailure` 口径）。
- **不改** `owner_user_id`、`machine_token_hash`、`capability_profile`；无迁移、无新错误码、无审计（下线是心跳语义，不是治理动作）。
- 单测：online→offline、offline 幂等、跨用户 422、orphaned/revoked 400、响应不含 `machineTokenHash`。
- 真 PG（第 3 级）：独立 schema，覆盖「注册 → 心跳 → 下线 → 再心跳回 online」「他人下线 422 且行状态不变」「offline 重复调用幂等」。
- 生成链：`swagger:export` → `gen:api-types` → `gen:api-reference`；`openapi-en-map` 补齐新增 summary/description 的英文（以中文原文为键）。
- 守卫：`check:route-authz`、`check:api-reference`、`check:api-i18n`、`check:interface-maps`、`check:response-schema`、`check:api-error-format`、`check:size-caps`。

### 2.2 桌面主进程：设备身份与节点生命周期（切片 B）

**新增目录 `apps/executor-desktop/src/main/personal-node/`**（纯逻辑可注入，便于 selftest 裸 Node 驱动）：

| 文件 | 职责 |
|---|---|
| `device-identity.ts` | 采集平台机器标识 → `sha256` 指纹；失败回退到持久化的随机 `installId` |
| `node-store.ts` | `ConfigStore` 新键 `personalNode` 的读写与加密（machineToken 只存 safeStorage 信封） |
| `node-client.ts` | `register` / `heartbeat` / `offline` 三个请求（复用 `acf-console` 的 `getActiveContext()` + `acfFetch`，401 走既有单飞刷新） |
| `lifecycle.ts` | 状态机 + 心跳定时 + 退避 + 暂停/恢复 + 登录/登出/退出钩子 |
| `ipc.ts` | `personalNode:getStatus` / `personalNode:reconnect` / 变更事件 |
| `*.selftest.ts` | 纯逻辑自检（指纹稳定性、状态机、退避、加密往返、脱敏） |

**指纹（D1）**：`deviceFingerprint = "desk-" + sha256(rawMachineId).slice(0, 32)`（≤128 字符）。
- darwin：`ioreg -rd1 -c IOPlatformExpertDevice` 的 `IOPlatformUUID`；
- linux：`/etc/machine-id`（回退 `/var/lib/dbus/machine-id`）；
- win32：`reg query HKLM\SOFTWARE\Microsoft\Cryptography /v MachineGuid`；
- 都取不到 → `installId`（首次生成 32 hex，写入 `personalNode.installId`，跨重启稳定）。
- **绝不**把原始硬件标识发到中台或写日志；IPC/日志只允许出现指纹末 8 位（`fingerprintTail`）。

**设备令牌（D2）**：32 字节随机 → 64 hex；首次生成后用 safeStorage 加密落盘（`machineTokenEnc`）；每次注册复用同一明文令牌；**任何** IPC / 日志 / 错误串不得出现明文或信封。

**生命周期（D3，冻结）**：

| 触发 | 动作 |
|---|---|
| 应用 ready（会话可从 safeStorage 恢复） | `sync()`：确保注册 → 立即心跳一次 → 启动 60s 定时 |
| A-CORE 登录成功 | 同上（`sync()`） |
| 心跳成功 | 状态 `online`，更新 `lastHeartbeatAt`，清退避 |
| 心跳失败 | 退避重试 15s → 30s → 60s → 120s → 180s 封顶；401 且刷新失败 ⇒ 状态 `unauthenticated` 并停止 |
| 422（节点被 orphaned/revoked 或归属变化） | 停止定时，状态 `error`，需手动 `reconnect` |
| `lock-screen` / `suspend` | 立即 `offline`（best-effort），暂停定时 |
| `unlock-screen` / `resume` | 若已登录：立即心跳，恢复定时 |
| 退出登录 | `offline` → 停止定时 → 保留 `fingerprint/installId/machineToken`，清 `nodeId/userId` |
| `before-quit` | best-effort `offline`，最多等 3s，失败只 warn（不阻塞退出） |

**跨账号冲突（D4）**：`personalNode.userId` 与当前登录用户不同时，**不发注册**，状态 `conflict`，`lastError` 提示「该设备已绑定其他账号」；不得清掉原绑定、不得抢设备。原账号重新登录后自动恢复心跳。

**状态形状（IPC 冻结）**：

```ts
type PersonalNodeState =
  | 'unauthenticated' | 'idle' | 'registering' | 'online'
  | 'offline' | 'conflict' | 'error';

interface PersonalNodeStatus {
  state: PersonalNodeState;
  nodeId: string | null;
  fingerprintTail: string;      // 末 8 位，永不给全量
  lastHeartbeatAt: string | null; // ISO
  lastError: string | null;       // 已脱敏（无 token / 无全量指纹 / 无 URL 凭据）
  clientVersion: string;          // app.getVersion()
}
```

**IPC 通道（冻结）**：
- `personalNode:getStatus` → `{ok:true,data:PersonalNodeStatus} | {ok:false,error}`；
- `personalNode:reconnect` → 同上（清退避并立即 sync）；
- 主进程状态变化时向所有窗口广播 `personalNode:changed`，payload 为 `PersonalNodeStatus`（无包络）。
- Preload 暴露：`window.electronAPI.personalNode.{getStatus, reconnect, onChanged}`；发送方闸沿用 `createGuardedIpcMain` 与既有 preload 守卫。
- **不得**新增可写 token / 可改指纹 / 可指定 nodeId 的通道。

**配置存储（D5）**：`AppConfig.personalNode?: { installId, fingerprint, nodeId?, userId?, machineTokenEnc, registeredAt? }`；必须走专用 setter（`setPersonalNode` / `clearPersonalNodeBinding`），加入 `setRaw` 保护名单与消毒层；不进入任何 export/诊断输出的明文面。

### 2.3 桌面渲染层：本机节点状态面（切片 C）

- 在「连接中台」操作台（`AcfConsole`）新增「本机节点」区块（放在「我的设备」之前），四类状态：
  - 未登录：提示先登录，不请求；
  - 已登录未注册：显示注册中/失败 + 重试；
  - `online`：状态徽标 + 最近心跳（相对时间）+ 指纹末 8 位；
  - `conflict` / `error`：红/黄提示 + 明确文案（冲突时说明「需原账号登录或联系管理员」）+ 重连按钮。
- 只在页面 active 时订阅/拉取；组件卸载取消订阅；错误原位显示、可重试。
- 文案 zh/en 成对，走既有 `acf-console` 文案机制；不新增全局 i18n 命名空间。
- 不显示 `nodeId` 全量？——可显示短 id（前 8）作为排障锚点；**不显示**指纹全量、令牌、URL。

### 2.4 真栈验收（第 4 级，切片 D）

`apps/executor-desktop/e2e/personal-node-real-stack.e2e.js` + 独立 config（端口与 API 端口避开既有 3124/3125）：
- 真 admin-api（dist）+ 真 PG/Redis；`ELECTRON_USER_DATA_DIR` 隔离；预置 `adminApiUrl`；UI 登录（真实用户，由测试通过 API 预置）。
- 断言：登录后真 PG `node` 行 `capability_profile='personal'`、`status='online'`、`owner_user_id`=该用户；UI 显示在线 + 最近心跳。
- 退出登录：真 PG 行转 `offline`（`last_heartbeat_at` 不再前进），UI 回到未登录/未绑定。
- 重启应用（同一 userData）：**同一 node id**（不新增行），重新登录后回到 `online`。
- 反假绿：把「登录后 sync」短路 ⇒ 在线断言转红；把「退出登录 offline」删掉 ⇒ offline 断言转红；逐字还原后复跑绿。
- 双视口不适用（Electron 单窗口）；截图 ≥4 张；`pageErrors=[]`。

---

## 3. 文件边界（并行写者不得越界）

**切片 A（后端）**：
`apps/admin-api/src/modules/node/{node.controller.ts,node.service.ts,dto/node.dto.ts?,__tests__/node.service.spec.ts,__tests__/node.controller.spec.ts?}`、`apps/admin-api/test/node-offline-real-pg.e2e-spec.ts`（新，可复用 `node-registration-real-pg` 的 helper）、`docs/atlas/01-apps/admin-api/README.md`（端点计数）、`docs/atlas/05-interfaces/rest-api.md`、`docs/PLAN-CLAIMS.md`（本行）、`scripts/api-i18n/data/openapi-en-map.json`、生成物（`apps/admin-api/openapi.json`、`apps/admin-web/src/types/generated/api-types.ts`、`docs/api-reference.md`、`scripts/openapi-response-schema-baseline.json` 如需）。
**不得改**：桌面端任何文件、`docs/plan/**`、`AGENTS.md`、`Makefile`、迁移、前端页面。

**切片 B（桌面主进程）**：
`apps/executor-desktop/src/main/personal-node/**`（新）、`src/main/index.ts`（仅接线）、`src/main/ipc-handlers.ts`（仅一行注册）、`src/main/config-store.ts`、`src/main/acf-console/ipc.ts`（仅登录/登出钩子）、`src/preload/index.ts`、`apps/executor-desktop/package.json`（test:main 追加自检）。
**不得改**：渲染层任何文件、`electron-api.d.ts`、`docs/**`、`apps/admin-api/**`。

**切片 C（桌面渲染层）**：
`apps/executor-desktop/src/renderer/acf-console/{components/PersonalNodeCard.tsx（新）,api.ts,types.ts,view-model.ts,personal-node-texts.ts（新）}`、`src/renderer/pages/AcfConsole.tsx`、`src/renderer/electron-api.d.ts`、`src/renderer/acf-console/personal-node-ui.selftest.mjs`（新）+ `src/renderer/renderer.selftest.mjs`（仅一行 import）、`src/renderer/styles/acf-console.css`（仅新增样式块）。
**不得改**：main/preload/package.json、`apps/admin-api/**`、`docs/**`。

**切片 D（验收）**：`apps/executor-desktop/e2e/personal-node-real-stack.e2e.js`（新）+ `apps/executor-desktop/e2e/playwright.personal-node.config.js`（新）+ `artifacts/verification/client-node-v1/**`（gitignore）。只读其余代码；发现缺陷回报 lead，由对应写者修。

---

## 4. 验收分级与命令

- **L2 单测/类型**：`apps/admin-api` `npm run typecheck`、`typecheck:specs`、定向 jest；`apps/executor-desktop` `npm run typecheck:renderer`、`npx tsc -p tsconfig.json --noEmit`（main）、`npm run test:main`（含新增 selftest）、`npm run test:renderer`、`npm run lint` 定向文件。
- **L3 真 PG**：`apps/admin-api` e2e 定向跑新 spec（真 PG + Redis）。
- **L4 真栈**：桌面 Playwright 新 spec（真 admin-api + 真 PG）。
- 汇报必须写清最高级别与未覆盖项；低级别不得替代高级别结论。

## 5. 反假绿要求

每个切片至少一条能转红的证据：
- A：把 `offline` service 的 owner 条件去掉 ⇒ 跨用户用例转红；
- B：把「登录后 sync」短路或把心跳定时停掉 ⇒ 对应 selftest / L4 转红；
- C：把冲突状态映射成 online ⇒ 组件断言转红；
- D：按 §2.4 做两条注入式反证。

## 6. 风险与已知边界

- 桌面端 selftest 链很长（`test:main` 60+ 项），新增项必须自己可控、不得依赖网络。
- Electron 45 / macOS 的 `powerMonitor` 事件在 selftest 不可用，只做接线锚点断言（源码包含 + 纯函数测试），真机行为由 L4 覆盖（锁屏事件 L4 不模拟，列为未证明项）。
- 中台不可达时不得阻塞应用启动与本地 Agent 使用（fail-open 到本地功能，节点状态显示错误）。
- `machine_token` 目前服务端不校验：本轮只保证「不明文落盘/不出 IPC」，不声称设备令牌已具备认证力。
