# 官方示例库

> **受众**：查找可直接运行任务示例的开发者 · **状态**：稳定 · **最后核对**：2026-12-17

仓库提供 **8 组**自包含的可运行官方示例（共 13 份任务配置模板），覆盖定时导出、内网巡检、桌面填报、双 SDK 主动回调、私有包仓库依赖安装与桌面/浏览器自动化。每个示例目录均附带独立 `README.md`、任务源码与可直接导入的 JSON 配置。

## 示例总览

| 目录 | 适用场景 | 语言 | 主要文件 |
|------|----------|------|----------|
| [daily-report/](daily-report/README.md) | 零依赖定时跑批导出 CSV 文件产物与告警占位 | Node.js | `daily_report.js` · `task.example.json` |
| [intranet-inspection/](intranet-inspection/README.md) | 零依赖批量 TCP 连通性巡检与结果汇总回调 | Node.js | `intranet_inspection.js` · `task.example.json` |
| [desktop-data-entry/](desktop-data-entry/README.md) | 桌面执行器标签路由与本地 CSV 校验、JSON 产物输出 | Node.js | `desktop_data_entry.js` · `task.example.json` |
| [callback-report/](callback-report/README.md) | `autoflow-sdk` 能力探测、主动回调与 `CallbackDisabledError` 降级 | Python | `callback_report.py` · `task.example.json` |
| [callback-report-node/](callback-report-node/README.md) | `@autocodeflow/sdk` 能力探测与 `reportSuccess` / `reportFailure` 主动回调 | Node.js | `callback_report.js` · `task.example.json` |
| [private-registry-deps/](private-registry-deps/README.md) | 基于 `requirements.txt` 与 `PYPI_REGISTRY_URL` 走私有 PyPI 隔离安装依赖 | Python | `private_dep_task.py` · `requirements.txt` · `task.example.json` |
| [private-registry-deps-node/](private-registry-deps-node/README.md) | 基于 `package.json` 与 `NPM_REGISTRY_URL` 走私有 npm 隔离安装依赖 | Node.js | `private_dep_task.js` · `package.json` · `task.example.json` |
| [desktop-automation/](desktop-automation/README.md) | 浏览器（Selenium / Puppeteer）、桌面 GUI、文件系统与系统集成 6 合集 | Python / Node.js | 6 个脚本入口 · 6 份 `task.<slug>.example.json` |

## 按场景快速选型

- **首次试跑（无需第三方依赖）**：从 `daily-report/` 或 `intranet-inspection/` 开始，直接导入即可验证定时调度、产物上传与日志查看。
- **验证双语言 SDK 回调**：分别对应 `callback-report/`（Python）与 `callback-report-node/`（Node.js），演示主动上报与无回调环境降级。
- **验证私有包仓库隔离安装**：使用 `private-registry-deps/` 或 `private-registry-deps-node/`，测试任务级依赖在隔离环境中按私服地址安装。
- **桌面执行器与 RPA 自动化**：轻量标签路由看 `desktop-data-entry/`；完整的浏览器、GUI、文件与系统操作见 `desktop-automation/`（含 `task.browser.example.json` 等 6 份模板）。

## 导入与运行约定

所有 `task.example.json` 与 `task.<slug>.example.json` 均对齐服务端 `CreateTaskDto` 契约，支持以下方式直接创建任务：

```bash
# 通过 CLI 导入（需先执行 acf login）
acf task create --file examples/daily-report/task.example.json

# 或直接将文件内容 POST 至 /api/tasks（详见 docs/api-reference.md）
```

> 运行注意事项：
> - **失败判定**：执行器按进程退出码判断成败，脚本失败须抛异常或非零退出，而非返回包含错误标志的对象后正常退出。
> - **产物上传**：需要可在控制台预览或下载的报表、截图文件，请写入执行器注入的 `AUTOFLOW_ARTIFACTS_DIR` 目录。
> - **参数与密钥**：各示例依赖的任务参数、密钥或执行器标签路由说明，见对应目录内的 `README.md`。

## 自动化契约与语法校验

仓库在 CI 与本地提供两条守卫，持续验证示例配置与脚本代码保持一致：

```bash
npm run check:task-examples   # 校验全部 13 份 JSON 载荷字段与必填项对齐 CreateTaskDto
npm run check:examples-code   # 校验 entrypoint 存在、runtime 匹配，且 .js / .py 语法通过
```

## 相关文档

- [快速上手指南](../docs/quickstart.md) — 一键 Demo、Docker 试跑与 CLI / MCP 接入
- [SDK 指南](../docs/sdk-guide.md) — Node.js / Python SDK 与私有包仓库详解
- [教程系列：从 0 到生产](../docs/tutorials/index.md) — 分步实战教程
