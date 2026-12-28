# 教程索引 — 从 0 到生产

> [查看仓库教程索引](https://github.com/LuluDeer/AutoCodeFlow/blob/main/docs/tutorials/index.md)
> 第一次使用请先完成[快速上手](https://github.com/LuluDeer/AutoCodeFlow/blob/main/docs/quickstart.md)，再做教程 01。已有运行环境时可按目标选读。

| 篇 | 主题 | 你将学会 |
|----|------|---------|
| [01 · 第一个定时任务](tutorial-01-first-task) | Node.js 内联脚本 | 创建任务、保存脚本，对照手动与 Cron 两次执行的日志，最后暂停任务。 |
| [02 · 私服依赖](tutorial-02-private-registry-deps) | npm / PyPI 私服 | 发布内部包，在打包任务中声明依赖，由执行器安装。 |
| [03 · 多执行器扩容](tutorial-03-multi-executor-scaling) | 节点与调度 | 注册第二台执行器，观察负载分配，逐步灰度发布。 |
| [04 · 告警接入值班](tutorial-04-alerting-oncall) | 通知与告警 | 配置通知渠道、静默窗口和 Alertmanager 路由。 |
| [05 · SOP 生态演示](tutorial-05-sop-agent-demo) | Agent 协作 | 指派演示 SOP，核对执行结果，了解 GUI 演示的额外前提。 |

## 阅读前提

- 教程 01 需要管理界面、API 和支持 Node.js 的在线执行器。隔离演示栈请用终端打印的 `UI` 地址和管理员初始口令，不要沿用其他环境的 `.env`。
- 建议在隔离环境用管理员账号练习。后续各篇可能需要额外节点、私服、通知渠道或模型配置，先检查对应教程的前提。

## 与参考文档的关系

教程讲「操作路径」，参考文档讲「完整契约」：

- [API 参考](https://github.com/LuluDeer/AutoCodeFlow/blob/main/docs/api-reference.md) — 所有端点的请求/响应契约
- [部署指南](https://github.com/LuluDeer/AutoCodeFlow/blob/main/docs/deployment.md) — 生产环境部署、HTTPS、安全加固
- [应用开发指南](https://github.com/LuluDeer/AutoCodeFlow/blob/main/docs/app-development-guide.md) — 自定义执行器与任务脚本开发
- [可观测性指南](https://github.com/LuluDeer/AutoCodeFlow/blob/main/docs/observability/README.md) — Prometheus 抓取/Grafana/告警规则细节
- [SDK 指南](https://github.com/LuluDeer/AutoCodeFlow/blob/main/docs/sdk-guide.md) — 双 SDK 能力矩阵与发布流程
