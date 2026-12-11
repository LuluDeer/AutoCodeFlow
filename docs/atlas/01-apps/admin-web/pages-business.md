# 业务线页面（工作台 / 待办 / 产物 / SOP / 项目）

> 所属: docs/atlas/01-apps/admin-web · 最后核对: 2026-12-04 · 对应代码: apps/admin-web/src/pages

面向业务人员与流程负责人的页面组：把目标送进 SOP 管线，看交付物、处理待办、维护项目。管理员也会用这些页面，但它们的**数据面按归属收窄**（后端按 `ownerUserId` / 项目角色过滤），不是靠前端藏按钮。

## 页面一览

| 路径 | 组件（行数） | 职责 | 主要 API 模块 |
|---|---|---|---|
| `/workbench` | WorkbenchPage | 通用助手、已授权员工及会话历史 | `api/employee-desk.ts`、`/workbench` 与 `/agent*` 端点 |
| `/client-employees` | ClientEmployeesPage | 查看个人工位归属与在线状态 | `api/nodes.ts` |
| `/inbox` | InboxPage（620） | 统一待办收件箱：批准/拒绝/接管恢复 | `api/inbox.ts` |
| `/artifacts` | ArtifactsPage（621） | 跨执行产物聚合与下载 | `api/artifacts.ts` + `queries` |
| `/sops` | SopsPage（1237） | SOP 定义、版本、发布、指派 | `api/sops.ts` |
| `/sops/from-video` | SopFromVideoPage（545） | 视频 → SOP 草稿（AI 辅助） | `api/ai.ts` + `api/sops.ts` |
| `/projects`、`/projects/:id` | ProjectsPage（1114）/ ProjectDetailPage（335） | 项目、成员角色、项目内统计 | `api/projects.ts` + `queries` + `users` |
| `/task-templates` | TaskTemplatesPage（425） | 模板栅格，一键生成任务草稿 | `queries` + `task-templates` |

## WorkbenchPage（`/workbench`）

单一流程：**自然语言输入 → 会话时间线 → 审批 / 工具调用处置 → 完成**。旧版「草稿 / 预览确认」双轨（LegacyFlow、planCard、draftCard、下部折叠区）已下线；后端 `convert` / `rewind` 能力仍在，但页面只暴露一种 UI。

- 版式由 `console-v5.css`（页面设计系统）+ `workbench-v5.css`（本页细节）承担，`workbench-v2.css` 只保留兼容钩子。
- `data-testid` 与 `wb-ux-*` 钩子**逐字保留**，E2E 直接依赖这些选择器。
- 登录后首屏就落这里（`homePathForRole()` 对两种角色都返回 `/workbench`），所以它必须能在无任何项目上下文时给出可用空态。
- 选择「我的员工」会生成 `/workbench#workbench?employeeId=<UUID>`。桌面「打开工作台」加载相同页面，员工聊天和本人历史使用中台同一套会话数据。

## ClientEmployeesPage（`/client-employees`）

普通用户通过 `/nodes/mine` 查看本人登记的个人工位，管理员通过 `/nodes` 查看企业范围的个人工位。页面按 `capabilityProfile='personal'` 显示归属、状态、心跳、版本及指纹末 8 位。进入「打开工作台」后可从授权列表选择员工。

## InboxPage（`/inbox`）

把原先散落在部署审批页、Agent 会话页、卡住徽标、积压徽标、队列停摆徽标里的待办**收成一个页面**：值班人一眼看到「现在有几件事在等我」，并能在本页直接批准 / 拒绝 / 接管恢复，或深链回原对象页。

- 每个小节**独立装载**：某小节失败只保留自己的 error 态并可重试，**不渲染成 0 条**（把「取不到」显示成「没有待办」是最危险的假绿）。
- 写动作（approve / deny / resume）仍是 ADMIN-only；`InboxPage.canWrite` 决定是否渲染按钮，权限判断在后端。

## ArtifactsPage（`/artifacts`）

跨执行的产物聚合视图（`GET /artifacts`）。后端支持 `page / pageSize / applicationId / taskId / q / from / to / ext` 八个查询参数，响应是 paginate 信封、`total` 是**过滤后**总数。

- 所有过滤器**下推到后端索引表**，不在前端做加载后的假全局过滤；分页与总数读真实 `total`，不靠本页行数猜。
- 数据面按 `ownerUserId` / 项目角色过滤，所以同一页面在不同账号下条数不同属预期。

## SopsPage（`/sops`）

SOP 声明式契约的界面：定义、版本快照、发布、指派、复核。整页 ADMIN-only（发布与指派会改生产行为）。

- 归档/恢复遇到 **409（有未结束指派）** 时要透出后端文案，并给「取消指派 → 重试归档」的二段确认，不能退化成通用失败提示。
- toast 走 `utils/toast` 出口（App 实例优先），不要直接用 antd `message`（暗色主题下样式错位，历史偏离已修）。

## SopFromVideoPage（`/sops/from-video`）

左「会话」右「对话面板」，把一段操作视频转成 SOP 草稿。V5 私有版式（`cdp-` 前缀），只消费 `--cx-*` / `--acf-*` 令牌。

- 模型列表三态（加载中 / 读取失败 / 真空）已外提到本目录独立文件——本页在 `source-size-baseline` 顶格，新逻辑不再往页面里加行。

## ProjectsPage / ProjectDetailPage

多租户项目与成员角色（viewer / editor / admin）。项目详情页（P1-2）给项目内执行统计。

- 常量走 `constants/project.ts`，**不从 `api/projects` 取**：该模块在 13 个单测文件里被整体 `vi.mock`，mock 不提供运行时常量，页面会拿到 `undefined` 并让默认项目的置灰逻辑静默失效。

## 相关文档

- 应用总览：[README.md](README.md)（路由总表与 IA-v2 侧栏）
- 相邻页面组：[pages-tasks.md](pages-tasks.md)（任务/模板）、[pages-governance.md](pages-governance.md)（能力/会话）、[pages-system.md](pages-system.md)（设置/用户/审计）
- 后端契约：[sop 模块](../admin-api/modules/sop.md)、[workbench](../admin-api/modules/workbench.md)、[artifacts](../admin-api/modules/artifacts.md)
