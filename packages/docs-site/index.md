---
layout: home

hero:
  name: AutoCodeFlow SDK
  text: 双语言任务开发工具包
  tagline: 自托管自动化与数字员工平台的双语言 SDK——Node.js 与 Python 共用同一套回调契约、能力矩阵与发布节奏（lockstep 2.7.0）  # x-release-please-version
  actions:
    - theme: brand
      text: 快速开始（5 分钟）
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
  - icon: 🧩
    title: 双 SDK 能力对齐
    details: 回调契约（CallbackItemDto）、单次执行令牌鉴权链与 fail-closed 降级语义逐项对齐，两侧实现差异在能力矩阵中逐条留档。
    link: /capability-matrix
    linkText: 查看 21 项逐项对照
  - icon: 📦
    title: Node.js / Python 双参考
    details: Node.js（@autocodeflow/sdk，npm）与 Python（autoflow-sdk，PyPI）各自提供完整的安装要求、注入变量、HTTP、日志与回调 API 参考。
    link: /sdk-node
    linkText: Node.js 参考
  - icon: 🗂️
    title: 8 组可运行官方示例
    details: 覆盖每日报表导出、内网巡检、桌面填报、双 SDK 回调上报、私服依赖安装与桌面自动化脚本，复制即可运行。
    link: /examples
    linkText: 浏览示例库
  - icon: 🔒
    title: 四客户端统一契约
    details: acf CLI（74 命令）、MCP Server（63 工具）与双语言 SDK 共享同一份 contract.json 契约向量，统一响应信封与错误体解析行为。
    link: /contract
    linkText: 阅读契约
---
