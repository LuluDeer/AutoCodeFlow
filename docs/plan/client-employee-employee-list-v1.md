# 客户端员工 C2：员工列表与会话深链 v1（设计稿）

> 状态：**设计冻结，未开工**（R361 落盘）。上游 C1 设备绑定见
> `docs/plan/client-employee-device-binding-v1.md`；本文件只定义 C2 的读面、
> 交互与验收口径，不改 C1 已交付的注册/心跳/下线语义。

## 1. 问题

C1 之后，桌面端已能把本机注册成 `capability_profile=personal` 的节点并维持
在线状态；但**人和节点还没有在界面上连起来**：

- 管理端（admin-web）只能看到执行器列表与节点原始行，没有「这台电脑是谁的
  员工工位、现在在不在线、最近心跳」的统一视图；
- `WorkbenchPage.tsx` 的 `activeEmployeeId` 只来自 `desk.draft?.employeeId`，
  **没有 URL 深链**——从列表点进某个员工的工作台做不到可分享、可刷新；
- 桌面端「本机节点」卡只讲自己，不展示同一账号下的其他工位。

## 2. 已有能力（复用，不重写）

| 能力 | 位置 | 现状 |
|---|---|---|
| 节点读面 | `GET /api/nodes/mine`（JWT） | 已存在，返回本人全部节点（含 offline/orphaned/revoked） |
| 管理员读面 | `GET /api/nodes`（JWT+ADMIN） | 已存在，全量节点 |
| 员工会话 | `GET /api/employee-desk`、`POST/GET /api/employee-desk/:employeeId/sessions` | 已存在（`apps/admin-api/src/modules/employee/employee-desk.controller.ts`） |
| 前端封装 | `apps/admin-web/src/api/employee-desk.ts` | 已存在 |
| 桌面本机状态 | `window.electronAPI.personalNode.getStatus()`（C1） | 已存在（脱敏六字段） |

结论：C2 **不需要新后端端点、不需要迁移**，只做读面聚合与前端深链。

## 3. 设计

### 3.1 管理端「客户端员工」视图（admin-web）

- 数据源：`GET /api/nodes`（管理员）或 `/api/nodes/mine`（普通用户），按
  `capabilityProfile==='personal'` 过滤；行内展示
  `ownerUsername`、`status`、`lastHeartbeatAt`、`deviceFingerprint` 尾 8 位、
  `clientVersion`。
- **只展示尾段**：列表接口返回全量指纹，前端一律 `slice(-8)`；不提供复制全量
  指纹的入口（与 C1 桌面卡片同口径）。
- 状态词表复用 `online/offline/orphaned/revoked`，不做二次发明；orphaned /
  revoked 必须显示「不可派发」而不是「离线」。
- 空态：普通用户无 personal 节点时引导「在桌面端登录即自动注册」；管理员空态
  显示「暂无客户端员工」。

### 3.2 会话深链（WorkbenchPage）

- 路由：`#workbench?employeeId=<id>`（沿用现有 hash 页签机制，不进 react-router）。
- 进入页面时：`employeeId` 合法则直接作为 `activeEmployeeId`；非法/无权限一律
  回落 `desk.draft?.employeeId`，并在原位显示一次「员工不存在或无权限」提示，
  **不静默换人**。
- 列表点击员工 = 写 hash + 设 active；刷新/分享同一 URL 必须复现同一员工。
- 切换员工前若当前会话有未发送草稿，沿用现有 `desk` 的离开确认，不新增拦截。

### 3.3 桌面端

- 不新增页面。C1 的「本机节点」卡已覆盖本机身份；如后续需要「同账号其他工位」，
  以只读列表追加在该卡下方（复用 `/api/nodes/mine`），本轮不做。

## 4. 文件边界（下一轮开工时）

| 切片 | 拥有文件 | 禁止触碰 |
|---|---|---|
| W1 读面与列表 | 新建 `nodes.ts`（api 层）与 `ClientEmployeesPage.tsx`（页面），挂在 admin-web 现有页面目录；路由注册文件 | admin-api、executor-desktop |
| W2 深链 | `apps/admin-web/src/pages/WorkbenchPage.tsx`、`apps/admin-web/src/pages/workbench/*` | 上述 W1 文件 |
| W3 验收 | 新建 client-employees 浏览器 spec（admin-web e2e 目录） | 实现文件 |

## 5. 验收分级

| 级别 | 断言 |
|---|---|
| 单测 | 行映射纯函数（尾段、状态词、空态）；`parseEmployeeIdFromHash` 合法/非法/无权限三分支 |
| 真实进程集成 | 真 PG + 真 admin-api：`/api/nodes/mine` 只回本人；管理员 `/api/nodes` 含他人行 |
| 浏览器 | 登录 → 列表出现 personal 行 → 点击进入工作台 → URL 含 `employeeId` → 刷新仍停在该员工；反假绿：把 `employeeId` 解析短路成常量，刷新用例必须转红 |

## 6. 明确不做（本轮之后另行立项）

- 不做跨用户节点转让/解绑 UI（涉及 owner 变更与审计）。
- 不做节点能力画像编辑（capabilityProfile 仍由注册面钉死）。
- 不做 mobile / 远程桌面接管。
