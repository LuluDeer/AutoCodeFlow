# 跨服务流程（04-flows）

> **最后更新**：2026-12-04（新增 SOP 生命周期链；其余各篇按当前端点/状态机复核）

单个应用内部讲不清、必须跨组件才说得通的关键链路，均带时序图。

| 文档 | 内容 |
|---|---|
| [task-lifecycle.md](task-lifecycle.md) | 脚本任务从创建到执行完成的全链路 |
| [sop-lifecycle.md](sop-lifecycle.md) | SOP 草稿 → 四眼发布 → 指派 → 执行器拉取 → 执行 → 澄清 → 机器验收 → 修订 |
| [executor-registration.md](executor-registration.md) | 执行器注册 / 心跳 / 身份 |
| [execution-callback.md](execution-callback.md) | 回调 / 日志 / 产物上报 |
| [approval-flow.md](approval-flow.md) | MCP 审批流（DEP-04） |
| [notification-flow.md](notification-flow.md) | 通知链路 |
| [security-model.md](security-model.md) | 认证与信任链 |
