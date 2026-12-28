# ADR-054: 客户端数字员工原生模块（第三模式）

状态：Accepted
- 日期：2026-12-23

## 背景

客户端（`apps/executor-desktop`）信息架构只有两个模式：工作台（本地 agent 对话，`renderer/local-agent/`）与执行器（状态/日志/历史/应用/console/配置）。数字员工在客户端的实际形态是两处残缺入口：

1. 执行器模式 console Tab 内的 `EmployeeSessionPanel`：手填 employeeId UUID + prompt 发起会话，只显示回执 sessionId 与最近派发记录，没有员工列表、选人、会话对话、历史与状态跟进——「能发一枪、看不到结果」。
2. 独立工作台窗口（`main/workbench-window.ts`）：加载中台 Web `/workbench`，独立 session partition 与主窗口登录态不互通，员工列表/会话实际可用入口在这里，但它是隔离的外窗，不是客户端的功能模块。

后端并不缺：`employee-desk` 接口面（我的员工、目录、收藏、授权申请、开会话、会话历史、task-board）与 agent 会话接口（多轮消息、SSE、取消、steer、审批 grant/deny/phrase）均已交付，桌面 acf-console 登录态与这些接口同源（同一中台 JWT）。C1 设备绑定、C2 员工列表（Web 落位）、C3 单文件问答、C4 隔离红队已交付，但业务人员在客户端内没有一个能进入、能使用的数字员工功能区。本决策解决落位问题。

与既有 ADR 的关系：ADR-042 定「桌面壳只做窗口与凭证、不把 Workbench 塞进 executor-desktop」，其针对的是通用业务工作台（意图采集→方案卡→审批→产物）的桌面复刻与桌面 V2 重写。本模块不是通用工作台的复刻，而是业务人员使用数字员工的原生使用面；数据与治理全在中台，客户端只做呈现与本地确认。ADR-044 的治理边界（硬边界引擎级 deny、客户端自主限白名单、policy 只收紧）不因本决策放宽。

## 决策

1. **第三模式落位**：`ModeSwitch` 从双段扩为三段「工作台 | 数字员工 | 执行器」。数字员工是与工作台、执行器并列的一等模块，原生渲染，数据全走中台 employee-desk / agent 接口，复用 acf-console 登录态与请求通道，不新开登录态。
2. **不混排会话体系**：员工会话（中台 `employee_chat`）不进入本地 agent 工作台的会话栏。两套会话的权限、记忆、工具语义不同，混排会让用户误判本地能力边界。
3. **console 回归管理面**：`EmployeeSessionPanel` 的发起能力与 personal 节点状态迁入数字员工模块；console Tab 保留连接中台的高级操作（审批总览、SOP、设备绑定、只读总览）。
4. **独立 Web 工作台窗口保留为过渡入口**，不扶正为员工模块，不在本决策内删除；其登录态与主窗口不互通的问题不因本模块扩大。
5. **一期范围（打通使用面，零新后端）**：员工列表（desk）、发现员工与授权申请（directory/access-requests）、收藏、会话历史、原生会话对话（多轮消息 + SSE 状态跟进）、审批卡（grant/deny/phrase）、本机 personal 节点状态。未登录/未绑定/无授权/断网均有明确引导态，fail-closed，不静默降级（沿用 `employee-session.ts` 判据：节点 conflict/error 拒绝发起，online 才带 nodeId 走配额）。
6. **二期范围（打通干活面，另行设计裁决）**：本地能力进入员工会话工具循环（目录/应用级授权，C3 残余）与派活到本机 personal 执行器、产物回流会话（artifacts 现只挂 execution）。二期通道选型（本地能力票据扩展 vs pinned 任务派发）不在本 ADR 内定死，但必须过既有审批/配额/审计链，跨用户派发保持 D-11 闸（403 + 审计）。
7. **治理红线不变**：员工可见性 = 已发布版本 + 有效 grant + 有效能力非空，空集隐藏/403；授权只能收窄；客户端不自带 policy 实现；管理面（员工创建、授权与配额治理）不进客户端模块。
8. **视觉与接缝纪律**：消费 `packages/workbench-ui` 共享原语与 DESIGN.md，不另起视觉体系；新 IPC channel 走字面量注册 + sender guard 的独立 wrapper（仿 `acf-console/ipc.ts`），不碰 `ipc-handlers.ts` 棘轮；面板常驻挂载、非 active 不发请求沿用既有纪律。

## 后果

- 正向：业务人员在客户端内完成「登录 → 选员工 → 对话/派活 → 审批 → 看结果」全程原生，不再依赖 Web 外窗与手填 UUID；双登录态问题在员工路径上消除；后端零改动，一期纯桌面接线。
- 代价：ModeSwitch 三段化触及折叠态切换、角标语义、快捷键与深链，须与刚收口的双模式 IA（R33–R35）协调；桌面壳职责从「窗口与凭证」扩为「窗口、凭证与员工使用面」，后续须防止管理面功能借道进入客户端。
- 发布：模块随 desktop-v1.13.0 出货（develop 桌面目录已积压大量未发版变更），不单独发版。
- 验收：一期以真 Electron 用户路径为准（登录→选员工→对话→审批→结果，无授权员工不可见，断网/未登录引导态正确），单测与静态守卫不代替真机级；二期验收另定，须断言实际副作用（审计行、产物挂载、跨用户 403）。

## 替代方案（被否）

- 工作台内子区（local-agent 会话栏加「我的员工」）：入口自然，但两套会话体系混在一个对话面，权限/记忆/本地能力边界易误判；且 local-agent 是改动最密集、selftest 最厚的区域，侵入成本高。
- 升级独立工作台窗口为员工模块：改动最小、今天可跑通，但本质仍是加载中台 Web，离线不可用、双登录态、体验割裂，不构成客户端新功能模块。
- 维持现状只补 EmployeeSessionPanel（加列表下拉）：治标不治本，员工仍埋在执行器 console 里，业务人员不可发现，会话对话面仍缺失。

## 动机

业务人员是数字员工的主要使用者，但客户端内没有员工功能区：选员工、对话、审批、看结果被迫在 Web 外窗与 console 手填 UUID 之间拼凑，且普通 USER 在会话面被 ADMIN-only 接口挡住（403）。中台治理资产（grant、审批、配额、审计）已齐备，缺的只是客户端原生使用面与会话归属级放行——不补，数字员工在客户端就是「零件都有、主链未通」。

## 影响面

- 桌面 IA：`AppMode` 扩为三模式（`apps/executor-desktop/src/renderer/components/shell/ModeSwitch.tsx:18`），ModeSwitch 改展开式胶囊，employee Tab/快捷键/命令面板/深链随行。
- 桌面数据层：新增 employee-desk 操作与字面量 IPC 注册（`apps/executor-desktop/src/main/acf-console/employee-ipc.ts:64`），复用 acf-console 登录态，不新开凭证面。
- 中台接口：复用既有 employee-desk 控制器（`apps/admin-api/src/modules/employee/employee-desk.controller.ts:72`）；agent 会话面新增归属级 USER 放行，非本人与不存在同形 404（`apps/admin-api/src/modules/agent/runtime/agent-session-ownership.ts:61`）。
- 不影响：executor-node/python 执行协议、SOP/编排内核、本地 agent 会话体系。

## 回滚

一期为纯增量：回滚即下线第三模式入口与 employee IPC 注册，后端归属放行可独立保留（对 ADMIN 行为无变化、对 USER 只放宽本人会话）。无 schema 变更、无数据迁移，回滚不涉及数据修复；已开员工会话仍可在 Web 工作台继续。

## 分步计划

1. 一期（本 ADR）：第三模式原生使用面 + 会话归属 USER 放行，随 desktop-v1.13.0 出货。
2. 二期后端：记忆只读面、会话产物列表、主动汇报触发器。
3. 二期干活面：本地能力分级进会话工具循环、派活到 personal 执行器与产物回流，另行 ADR 裁决通道。
4. 对外互操作（A2A 入站适配）在员工链路打通后另行立项。

## 明确不做

- 不把通用业务工作台（ADR-042 所指）复刻进桌面壳；不做员工管理面（创建/授权/配额治理）进客户端。
- 不混排本地 agent 与员工会话；不扶正独立 Web 外窗为员工模块。
- 一期不做本地执行与产物回流，不新开登录态，不放宽 ADR-044 治理边界。

## 关联

- 计划项：digital-employee-program C1–C4 后续；client-employee-*-v1 契约
- 相关 ADR：ADR-042（三端职责与纵向切片）、ADR-044（企业管控 + 客户端自主）、ADR-046/047（数字员工身份与授权）
