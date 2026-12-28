---
layout: home

hero:
  name: AutoCodeFlow SDK
  text: 用 Node.js 或 Python 编写任务
  tagline: 读取执行器传入的参数，记录日志，把结果上报给 AutoCodeFlow。两种 SDK 使用同一份回调契约，版本同步发布（lockstep 2.7.0）。  # x-release-please-version
  actions:
    - theme: brand
      text: 在本地运行第一个脚本
      link: /getting-started
    - theme: alt
      text: 能力矩阵
      link: /capability-matrix
    - theme: alt
      text: 官方示例库
      link: /examples
    - theme: alt
      text: 平台文档中心 ↗
      link: https://github.com/LuluDeer/AutoCodeFlow/blob/main/docs/README.md

features:
  - icon: 📦
    title: Node.js 与 TypeScript
    details: 从 npm 安装 @autocodeflow/sdk，使用 TaskContext.fromEnv() 读取执行上下文和触发参数。
    link: /sdk-node
    linkText: 查看 Node.js API
  - icon: 🐍
    title: Python
    details: 从 PyPI 安装 autoflow-sdk，在脚本中导入 autoflow_sdk，使用 TaskContext.from_env() 读取执行上下文。
    link: /sdk-python
    linkText: 查看 Python API
  - icon: 🧩
    title: 两种 SDK 有什么不同？
    details: 对照参数缺失、日志收集、重试与异常处理的差异，移植任务前先确认预期行为。
    link: /capability-matrix
    linkText: 对照 21 项能力
  - icon: 🔒
    title: 回调与错误处理
    details: 核对回调字段、失败原因与日志长度限制，了解 SDK、CLI 和 MCP Server 如何解析响应。
    link: /contract
    linkText: 查看回调契约
---
