/**
 * 工作台 UX 自检已按体量拆分为两个文件：
 *  - workbench-ux-a.selftest.mjs：文案双语表 / CR-03 主区占位 / 会话列表 roving
 *  - workbench-ux-b.selftest.mjs：滚动锚点 / 消息分段 / 日志查看器 / Inspector IA
 * 本文件仅保留转发，兼容旧引用；链路由 local-agent.selftest.mjs 直接接入 a/b。
 */
await import('./workbench-ux-a.selftest.mjs');
await import('./workbench-ux-b.selftest.mjs');
